import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runScanner } from '../scanner/run.js';
import { BazosAdapter } from '../scanner/adapters/bazos.js';
import { EbayAdapter } from '../scanner/adapters/ebay.js';
import { FacebookMarketplaceAdapter } from '../scanner/adapters/facebook.js';
import { LlmAnalyzer } from '../scanner/ai/llmAnalyzer.js';
import { Notifier } from '../scanner/notify/notifier.js';
import { SupabaseBackupClient } from '../scanner/storage/supabase.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixture = (name) => readFile(resolve(__dirname, 'fixtures', name), 'utf8');

describe('Scanner end-to-end integration', () => {
  it('proběhne celý sken, odfiltruje moto šum, nikdy nevolá eBay na moto_cross, uloží JSON a notifikuje jednou', async () => {
    const workDir = await mkdtemp(resolve(tmpdir(), 'dealradar-test-'));
    try {
      const configPath = resolve(workDir, 'watchlists.json');
      const docsWatchlistsPath = resolve(workDir, 'docs-watchlists.json');
      const dealsPath = resolve(workDir, 'deals.json');
      const statusPath = resolve(workDir, 'status.json');

      // Záměrně vložíme 'ebay' do moto_cross, abychom ověřili že sanitizer + scanner ho zablokují
      await writeFile(configPath, JSON.stringify({
        version: 1,
        settings: { bazosDelayMs: 0, bazosMaxDetailFetchesPerRun: 5, defaultNotifyMinScore: 70 },
        watchlists: [
          {
            id: 'pc-test',
            name: 'Test PC',
            mode: 'pc_flip',
            enabled: true,
            sources: ['bazos', 'ebay'],
            queries: ['herni pc'],
            bazosSubdomains: ['pc'],
            ebayMarketplace: 'EBAY_DE',
            maxPriceCzk: 22000,
            excludeKeywords: ['notebook'],
            notifyMinScore: 70
          },
          {
            id: 'moto-test',
            name: 'Test Moto',
            mode: 'moto_cross',
            enabled: true,
            sources: ['bazos', 'ebay', 'facebook'],
            queries: ['ktm exc'],
            bazosSubdomains: ['motorky'],
            maxPriceCzk: 165000,
            notifyMinScore: 70
          }
        ]
      }));

      const pcList = await fixture('bazos-pc-list.html');
      const pcDetail = await fixture('bazos-pc-detail.html');
      const motoList = await fixture('bazos-moto-list.html');
      const ebayJson = await fixture('ebay-search.json');

      const ebayQueriesSeen = [];
      const notificationsSent = [];

      const mockFetch = async (url) => {
        if (url.includes('cnb.cz')) {
          return { ok: true, text: async () => 'EMU|euro|1|EUR|25,000\nVelká Británie|libra|1|GBP|30,000' };
        }
        if (url.includes('pc.bazos.cz/inzerat/')) {
          return { ok: true, text: async () => pcDetail };
        }
        if (url.includes('pc.bazos.cz')) {
          return { ok: true, text: async () => pcList };
        }
        if (url.includes('motorky.bazos.cz')) {
          return { ok: true, text: async () => motoList };
        }
        if (url.includes('oauth2/token')) {
          return { ok: true, json: async () => ({ access_token: 'tok', expires_in: 3600 }) };
        }
        if (url.includes('api.ebay.com/buy/browse')) {
          ebayQueriesSeen.push(url);
          return { ok: true, json: async () => JSON.parse(ebayJson) };
        }
        if (url.includes('ntfy.sh')) {
          notificationsSent.push(url);
          return { ok: true, text: async () => 'ok' };
        }
        return { ok: false, status: 404, text: async () => '' };
      };

      const run1 = await runScanner({
        configPath,
        docsWatchlistsPath,
        dealsPath,
        statusPath,
        fetch: mockFetch,
        currentYear: 2026,
        bazosAdapter: new BazosAdapter({ fetch: mockFetch, delayMs: 0, maxDetailFetchesPerRun: 5 }),
        ebayAdapter: new EbayAdapter({ fetch: mockFetch, clientId: 'cid', clientSecret: 'csec' }),
        fbAdapter: new FacebookMarketplaceAdapter({ token: '' }),
        llmAnalyzer: new LlmAnalyzer({ geminiKey: '', openaiKey: '' }),
        notifier: new Notifier({ fetch: mockFetch, ntfyTopic: 'test-topic' })
      });

      assert.ok(Array.isArray(run1.dealsOutput.deals));
      assert.ok(run1.dealsOutput.deals.length >= 3);
      // eBay nesmí dostat dotaz pro moto_cross!
      assert.equal(ebayQueriesSeen.length, 1);
      assert.doesNotMatch(ebayQueriesSeen[0], /ktm/);
      // FB bez tokenu nezpůsobí pád a vygeneruje linky
      assert.equal(run1.statusOutput.sources.facebook.status, 'skipped_no_token');
      assert.ok(run1.statusOutput.facebookSearchLinks.length >= 1);
      // Notifikace byly odeslány
      assert.ok(notificationsSent.length >= 2);

      // Ověř sync configu do docsWatchlistsPath bez ebay v moto_cross
      const syncedCfg = JSON.parse(await readFile(docsWatchlistsPath, 'utf8'));
      const syncedMoto = syncedCfg.watchlists.find((w) => w.id === 'moto-test');
      assert.deepEqual(syncedMoto.sources, ['bazos', 'facebook']);

      // Druhý běh nesmí znovu notifikovat stejné inzeráty
      const countBeforeSecondRun = notificationsSent.length;
      const run2 = await runScanner({
        configPath,
        docsWatchlistsPath,
        dealsPath,
        statusPath,
        fetch: mockFetch,
        currentYear: 2026,
        bazosAdapter: new BazosAdapter({ fetch: mockFetch, delayMs: 0, maxDetailFetchesPerRun: 5 }),
        ebayAdapter: new EbayAdapter({ fetch: mockFetch, clientId: 'cid', clientSecret: 'csec' }),
        fbAdapter: new FacebookMarketplaceAdapter({ token: '' }),
        llmAnalyzer: new LlmAnalyzer({ geminiKey: '', openaiKey: '' }),
        notifier: new Notifier({ fetch: mockFetch, ntfyTopic: 'test-topic' })
      });
      assert.equal(run2.statusOutput.stats.newDeals, 0);
      assert.equal(notificationsSent.length, countBeforeSecondRun);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });
});

describe('LlmAnalyzer & Notifier', () => {
  it('LlmAnalyzer používá Gemini / OpenAI striktní JSON (vč. fotky) a správně padá do offline režimu při chybě', async () => {
    let seenParts = null;
    const geminiMock = async (url, init) => {
      if (String(url).includes('img-test.jpg')) {
        return {
          ok: true,
          headers: { get: () => 'image/jpeg' },
          arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer
        };
      }
      const body = JSON.parse(init.body);
      seenParts = body?.contents?.[0]?.parts || [];
      if (JSON.stringify(seenParts).includes('KTM EXC 300')) {
        return {
          ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ isCompleteCrossBike: true, visualCondition: 'Výborný / zachovalý', isNonRunning: false, winterPriceCzk: 89000, springPriceCzk: 112000, seasonalNoteCs: 'V zimě pomalejší prodej kolem 89 tis., na jaře start sezóny ~112 tis.', noteCs: 'Čisté plasty i svody, vypadá zachovale' }) }] } }]
          })
        };
      }
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ isCompletePc: true, psu: 'Seasonic 650W', isRedFlag: true, noteCs: 'Podezřele levný podvodný popis' }) }] } }]
        })
      };
    };
    const analyzer = new LlmAnalyzer({ fetch: geminiMock, geminiKey: 'gk-test' });
    assert.equal(analyzer.getProviderName(), 'gemini');
    const res = await analyzer.analyze(
      { title: 'Herní PC RTX 4080', description: 'Pouze platba předem' },
      'pc_flip',
      { score: 90, recommendation: 'Prodat v celku', partsBreakdown: [{ key: 'psu', inferred: true, detectedName: 'Zdroj' }] }
    );
    assert.equal(res.analysisProvider, 'gemini');
    assert.equal(res.recommendation, 'Nevýhodné');
    assert.ok(res.score <= 35);

    const motoRes = await analyzer.analyze(
      { title: 'KTM EXC 300 2023', description: 'Pěkný stav', imageUrl: 'https://www.bazos.cz/img/img-test.jpg' },
      'moto_cross',
      { score: 85, buyPriceCzk: 79000, visualTier: 'unspecified', visualCondition: 'Vzhled neuveden (ověřit foto)', summaryReason: 'KTM EXC 300' }
    );
    assert.equal(motoRes.analysisProvider, 'gemini');
    assert.equal(motoRes.aiPhotoChecked, true);
    assert.equal(seenParts.length, 2);
    assert.equal(seenParts[0].inline_data.mime_type, 'image/jpeg');
    assert.equal(motoRes.visualTier, 'excellent');
    assert.match(motoRes.visualCondition, /AI z fotky/);
    assert.equal(motoRes.seasonalPricing.winterPriceCzk, 89000);
    assert.equal(motoRes.seasonalPricing.springPriceCzk, 112000);
    assert.equal(motoRes.seasonalPricing.winterVsSpringDiffCzk, 23000);
    assert.equal(motoRes.seasonalPricing.springProfitCzk, 33000);
    assert.equal(motoRes.seasonalPricing.provider, 'gemini');

    const fallbackCalls = [];
    const fallbackAnalyzer = new LlmAnalyzer({
      geminiKey: 'gk-test',
      geminiModel: 'gemini-3.5-flash-lite',
      fetch: async (url) => {
        fallbackCalls.push(String(url));
        if (String(url).includes('gemini-3.5-flash-lite')) return { ok: false, status: 500 };
        if (String(url).includes('gemini-3.5-flash:')) {
          return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'INVALID_JSON' }] } }] }) };
        }
        return {
          ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ thought: true, text: 'interni uvaha' }, { text: JSON.stringify({ estimatedMarketValueCzk: 5000, isGoodDeal: true, noteCs: 'Fallback 3.6 ok' }) }] } }]
          })
        };
      }
    });
    const fbRes = await fallbackAnalyzer.analyze({ title: 'Test PC', description: '' }, 'general', { score: 80, recommendation: 'Výhodná cena' });
    assert.equal(fbRes.analysisProvider, 'gemini');
    assert.equal(fbRes.aiNote, 'Fallback 3.6 ok');
    assert.ok(fallbackCalls.some((u) => u.includes('gemini-3.6-flash')));

    const brokenOpenAI = new LlmAnalyzer({
      fetch: async () => ({ ok: false, status: 500 }),
      geminiKey: '',
      openaiKey: 'ok-test'
    });
    assert.equal(brokenOpenAI.getProviderName(), 'openai');
    const fallback = await brokenOpenAI.analyze(
      { title: 'Test', description: '' },
      'general',
      { score: 75, recommendation: 'Dobrá cena' }
    );
    assert.equal(fallback.analysisProvider, 'catalog-offline');
    assert.equal(fallback.score, 75);

    const calledModels = [];
    const cachedAndTimeoutAnalyzer = new LlmAnalyzer({
      geminiKey: 'gk-test',
      timeoutMs: 40,
      totalCallBudgetMs: 300,
      fetch: (url, init) => {
        calledModels.push(String(url).match(/models\/([^:]+):/)?.[1] || 'unknown');
        if (String(url).includes('gemini-3.5-flash-lite')) {
          return Promise.resolve({ ok: false, status: 404 });
        }
        if (String(url).includes('gemini-3.5-flash:')) {
          return new Promise((_, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('Aborted by timeout')), { once: true });
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ estimatedMarketValueCzk: 9000, isGoodDeal: true, noteCs: 'Model cached' }) }] } }]
          })
        });
      }
    });
    const firstTimeoutRes = await cachedAndTimeoutAnalyzer.analyze({ title: 'Item 1', description: '' }, 'general', { score: 80 });
    assert.equal(firstTimeoutRes.analysisProvider, 'gemini');
    assert.equal(firstTimeoutRes.aiNote, 'Model cached');
    const lenAfterFirst = calledModels.length;
    const secondCachedRes = await cachedAndTimeoutAnalyzer.analyze({ title: 'Item 2', description: '' }, 'general', { score: 80 });
    assert.equal(secondCachedRes.analysisProvider, 'gemini');
    assert.equal(calledModels.length - lenAfterFirst, 1);
  });

  it('Notifier odešle na ntfy, Telegram i Discord pokud jsou nakonfigurovány', async () => {
    const hitUrls = [];
    const notifier = new Notifier({
      ntfyTopic: 'radar-test',
      telegramToken: 'tg-tok',
      telegramChatId: '12345',
      discordWebhook: 'https://discord.com/api/webhooks/1/a',
      fetch: async (url) => {
        hitUrls.push(url);
        return { ok: true };
      }
    });
    assert.deepEqual(notifier.getConfiguredChannels(), ['ntfy', 'telegram', 'discord']);
    const out = await notifier.notifyDeal({
      title: 'KTM EXC 300 2020',
      mode: 'moto_cross',
      source: 'bazos',
      location: 'Zlín',
      url: 'https://motorky.bazos.cz/inzerat/1/ktm.php',
      evaluation: { score: 88, buyPriceCzk: 115000, marketAvgCzk: 145000, savingsCzk: 30000, year: 2020, mth: 90, model: 'KTM EXC 300' }
    });
    assert.deepEqual(out.sent, ['ntfy', 'telegram', 'discord']);
    assert.equal(out.errors.length, 0);
    assert.equal(hitUrls.length, 3);
  });

  it('vynutí filtr fakt cheap, uloží PSČ vzdálenost, zálohuje do Supabase a respektuje pozastavení', async () => {
    const workDir = await mkdtemp(resolve(tmpdir(), 'dealradar-cheap-'));
    try {
      const configPath = resolve(workDir, 'watchlists.json');
      const docsWatchlistsPath = resolve(workDir, 'docs-watchlists.json');
      const dealsPath = resolve(workDir, 'deals.json');
      const statusPath = resolve(workDir, 'status.json');

      await writeFile(configPath, JSON.stringify({
        version: 1,
        settings: {
          currency: 'CZK',
          homePostalCode: '41712',
          scanIntervalMinutes: 10,
          scannerEnabled: true,
          onlyFaktCheap: true,
          bazosDelayMs: 0
        },
        watchlists: [
          {
            id: 'pc-cheap',
            name: 'PC Celá',
            mode: 'pc_flip',
            enabled: true,
            onlyCheap: true,
            sources: ['bazos'],
            queries: ['herní pc'],
            notifyMinScore: 70
          },
          {
            id: 'moto-cz',
            name: 'Moto ČR',
            mode: 'moto_cross',
            enabled: true,
            onlyCheap: true,
            countryFilter: 'CZ',
            homePostalCode: '41712',
            sources: ['bazos'],
            queries: ['ktm exc'],
            notifyMinScore: 72
          }
        ]
      }));

      const supaCalls = [];
      const mockFetch = async (url, init = {}) => {
        if (String(url).startsWith('https://demo.supabase.co/rest/v1/')) {
          supaCalls.push({ url: String(url), method: init.method || 'GET', body: JSON.parse(init.body || '[]') });
          return { ok: true, text: async () => '' };
        }
        return { ok: false, status: 404, text: async () => '' };
      };

      const fakeBazosAdapter = {
        delayMs: 0,
        detailFetchesUsed: 0,
        async politePause() {},
        async searchWatchlist(wl) {
          if (wl.mode === 'pc_flip') {
            return {
              status: 'ok',
              totalMarketReported: 20,
              rawListings: [],
              items: [
                {
                  id: 'bazos:pc-cheap-1',
                  externalId: 'pc-cheap-1',
                  source: 'bazos',
                  title: 'Herní PC Ryzen 5 5600 RTX 3060 Ti 16GB 1TB SSD',
                  description: 'Kompletní herní pc sestava B550 Seasonic 650W',
                  priceCzk: 7800,
                  currency: 'CZK',
                  location: 'Brno, 602 00',
                  url: 'https://pc.bazos.cz/inzerat/pc1/pc.php'
                },
                {
                  id: 'bazos:pc-expensive-2',
                  externalId: 'pc-expensive-2',
                  source: 'bazos',
                  title: 'Herní PC Ryzen 5 5600 RTX 3060 Ti 16GB 1TB SSD',
                  description: 'Kompletní herní pc sestava B550 Seasonic 650W',
                  priceCzk: 19500,
                  currency: 'CZK',
                  location: 'Praha, 110 00',
                  url: 'https://pc.bazos.cz/inzerat/pc2/pc.php'
                }
              ]
            };
          }
          return {
            status: 'ok',
            totalMarketReported: 15,
            rawListings: [],
            items: [
              {
                id: 'bazos:moto-sk-1',
                externalId: 'moto-sk-1',
                source: 'bazos',
                title: 'KTM EXC 300 2021',
                description: 'Top stav 75 mth',
                priceCzk: 75000,
                currency: 'CZK',
                location: 'Bratislava, SK',
                url: 'https://motocykle.bazos.sk/inzerat/m1/ktm.php'
              },
              {
                id: 'bazos:moto-cz-2',
                externalId: 'moto-cz-2',
                source: 'bazos',
                title: 'KTM EXC 300 2021 Top stav',
                description: 'Najeto 80 mth, výborný stav',
                priceCzk: 82000,
                currency: 'CZK',
                location: 'Teplice, 415 01',
                url: 'https://motorky.bazos.cz/inzerat/m2/ktm.php'
              }
            ]
          };
        }
      };

      const notifiedDeals = [];
      const mockNotifier = {
        getConfiguredChannels: () => ['ntfy'],
        async notifyDeal(d) {
          notifiedDeals.push(d.id);
          return { sent: ['ntfy'], errors: [] };
        }
      };

      const aiCheckedIds = [];
      const spyAnalyzer = {
        getProviderName: () => 'gemini',
        async analyze(listing, _mode, ev) {
          aiCheckedIds.push(listing.id);
          return { ...ev, analysisProvider: 'gemini', aiNote: 'OK' };
        }
      };

      const res = await runScanner({
        configPath,
        docsWatchlistsPath,
        dealsPath,
        statusPath,
        fetch: mockFetch,
        currentYear: 2026,
        ratesResult: { rates: { CZK: 1, EUR: 25, USD: 23, GBP: 29 }, source: 'test' },
        bazosAdapter: fakeBazosAdapter,
        ebayAdapter: { hasCredentials: () => false },
        fbAdapter: { hasCredentials: () => false },
        llmAnalyzer: spyAnalyzer,
        notifier: mockNotifier,
        supabaseClient: new SupabaseBackupClient({
          url: 'https://demo.supabase.co',
          apiKey: 'srv-role-secret',
          fetch: mockFetch
        })
      });

      assert.equal(res.dealsOutput.count, 2);
      assert.deepEqual(res.dealsOutput.deals.map((d) => d.id).sort(), ['bazos:moto-cz-2', 'bazos:pc-cheap-1']);
      assert.deepEqual(aiCheckedIds.sort(), ['bazos:moto-cz-2', 'bazos:pc-cheap-1']);
      assert.equal(res.statusOutput.stats.aiEvaluationsUsed, 2);
      assert.deepEqual(notifiedDeals.sort(), ['bazos:moto-cz-2', 'bazos:pc-cheap-1']);
      assert.equal(res.statusOutput.stats.filteredNotCheap, 1);
      assert.equal(res.statusOutput.backup.supabase.ok, true);
      assert.equal(res.statusOutput.backup.supabase.dealsUpserted, 2);
      assert.equal(supaCalls.length, 4);
      const motoSaved = res.dealsOutput.deals.find((d) => d.id === 'bazos:moto-cz-2');
      assert.equal(motoSaved.postalCode, '41501');
      assert.ok(Number.isFinite(motoSaved.distanceKm) && motoSaved.distanceKm <= 20);
      assert.equal(res.statusOutput.recentCheckedIds.length, 4);

      // Bez klíčů Supabase nespadne
      const noSupa = new SupabaseBackupClient({ url: '', apiKey: '' });
      const noSupaRes = await noSupa.backupScanSnapshot({ deals: [] });
      assert.equal(noSupaRes.status, 'not_configured');

      // Nový sb_secret_ klíč se posílá jen v apikey (ne v Authorization: Bearer)
      const seenHeaders = [];
      const sbSecretClient = new SupabaseBackupClient({
        url: 'https://demo.supabase.co',
        apiKey: 'sb_secret_test_key_123',
        fetch: async (_url, init) => {
          seenHeaders.push(init.headers);
          return { ok: true, text: async () => '' };
        }
      });
      await sbSecretClient.request('dealradar_scan_runs?limit=1');
      assert.equal(seenHeaders[0].apikey, 'sb_secret_test_key_123');
      assert.equal(seenHeaders[0].Authorization, undefined);

      // Pozastavený skener nezmění existující deals.json a zapíše status 'paused'
      const rawCfg = JSON.parse(await readFile(configPath, 'utf8'));
      rawCfg.settings.scannerEnabled = false;
      await writeFile(configPath, JSON.stringify(rawCfg));
      const pausedRes = await runScanner({
        configPath,
        docsWatchlistsPath,
        dealsPath,
        statusPath,
        fetch: mockFetch,
        ratesResult: { rates: { CZK: 1, EUR: 25, USD: 23, GBP: 29 }, source: 'test' }
      });
      assert.equal(pausedRes.statusOutput.status, 'paused');
      assert.equal(pausedRes.dealsOutput.count, 2);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('ukládá ostatní levné nabídky do otherDeals, vytváří seen_listings.json a označuje půlroční mega cheap červenou vlajkou', async () => {
    const workDir = await mkdtemp(resolve(tmpdir(), 'dealradar-seen-'));
    try {
      const configPath = resolve(workDir, 'watchlists.json');
      const docsWatchlistsPath = resolve(workDir, 'docs-watchlists.json');
      const dealsPath = resolve(workDir, 'deals.json');
      const statusPath = resolve(workDir, 'status.json');
      const seenPath = resolve(workDir, 'seen_listings.json');

      await writeFile(configPath, JSON.stringify({
        version: 1,
        settings: { currency: 'CZK', homePostalCode: '41712', onlyFaktCheap: true, bazosDelayMs: 0 },
        watchlists: [
          {
            id: 'pc-wl',
            name: 'PC Sestavy',
            mode: 'pc_flip',
            enabled: true,
            onlyCheap: true,
            sources: ['bazos'],
            queries: ['herní pc'],
            notifyMinScore: 70
          }
        ]
      }));

      const bazosAdapter = {
        delayMs: 0,
        detailFetchesUsed: 0,
        async politePause() {},
        async searchWatchlist() {
          return {
            status: 'ok',
            totalMarketReported: 120,
            rawListings: [],
            items: [
              {
                id: 'bazos:fresh-steal',
                externalId: 'fresh-steal',
                source: 'bazos',
                title: 'Herní PC Ryzen 5 5600 RTX 3060 Ti 16GB 1TB SSD',
                description: 'Kompletní sestava B550 Seasonic 650W',
                priceCzk: 7500,
                currency: 'CZK',
                location: 'Teplice, 415 01',
                postedDateText: '24.12.2026',
                viewsCount: 45,
                url: 'https://pc.bazos.cz/inzerat/1001/fresh.php'
              },
              {
                id: 'bazos:other-cheap',
                externalId: 'other-cheap',
                source: 'bazos',
                title: 'Herní PC Ryzen 5 5600 RTX 3060 Ti 16GB 1TB SSD',
                description: 'Kompletní sestava B550 Seasonic 650W',
                priceCzk: 11200,
                currency: 'CZK',
                location: 'Most, 434 01',
                postedDateText: '25.11.2026',
                viewsCount: 310,
                url: 'https://pc.bazos.cz/inzerat/1002/other.php'
              },
              {
                id: 'bazos:halfyear-zombie',
                externalId: 'halfyear-zombie',
                source: 'bazos',
                title: 'Herní PC Ryzen 5 5600 RTX 3060 Ti 16GB 1TB SSD',
                description: 'Kompletní sestava B550 Seasonic 650W',
                priceCzk: 6900,
                currency: 'CZK',
                location: 'Brno, 602 00',
                postedDateText: '20.06.2026',
                viewsCount: 1850,
                url: 'https://pc.bazos.cz/inzerat/1003/zombie.php'
              }
            ]
          };
        }
      };

      const offlineMockFetch = async () => ({ ok: false, status: 404, text: async () => '', json: async () => ({}) });
      const res = await runScanner({
        configPath,
        docsWatchlistsPath,
        dealsPath,
        statusPath,
        seenListingsPath: seenPath,
        fetch: offlineMockFetch,
        currentYear: 2026,
        nowMs: Date.UTC(2026, 11, 25, 18, 0, 0),
        ratesResult: { rates: { CZK: 1, EUR: 25, USD: 23, GBP: 29 }, source: 'test' },
        bazosAdapter,
        ebayAdapter: { hasCredentials: () => false },
        fbAdapter: { hasCredentials: () => false },
        llmAnalyzer: new LlmAnalyzer({ geminiKey: '', openaiKey: '' }),
        notifier: { getConfiguredChannels: () => [], notifyDeal: async () => ({ sent: [], errors: [] }) }
      });

      assert.ok(res.dealsOutput.deals.some((d) => d.id === 'bazos:fresh-steal'));
      assert.ok(res.dealsOutput.otherDeals.some((d) => d.id === 'bazos:other-cheap'));
      const otherDeal = res.dealsOutput.otherDeals.find((d) => d.id === 'bazos:other-cheap');
      assert.equal(otherDeal.evaluation.listingAge.isNegotiable, true);
      assert.equal(otherDeal.evaluation.listingAge.status, 'negotiable');

      const zombie = [...res.dealsOutput.deals, ...res.dealsOutput.otherDeals].find((d) => d.id === 'bazos:halfyear-zombie');
      assert.ok(zombie, 'Půlroční mega cheap musí zůstat k nahlédnutí s varováním');
      assert.equal(zombie.evaluation.listingAge.isStaleMegaRedFlag, true);
      assert.equal(zombie.evaluation.listingAge.status, 'stale_mega_redflag');
      assert.ok(zombie.evaluation.score < res.dealsOutput.deals.find((d) => d.id === 'bazos:fresh-steal').evaluation.score);

      const savedSeen = JSON.parse(await readFile(seenPath, 'utf8'));
      assert.equal(savedSeen.count, 3);
      assert.ok(savedSeen.items.some((x) => x.id === 'bazos:other-cheap' && x.tier === 'other_cheap' && x.negotiable === true));
      assert.ok(savedSeen.items.some((x) => x.id === 'bazos:halfyear-zombie' && x.redFlag === true));
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('šetří Apify kredit přes facebookMinIntervalMinutes a drží předchozí FB nabídky přes cached_cooldown', async () => {
    const workDir = await mkdtemp(resolve(tmpdir(), 'dealradar-fb-cd-'));
    try {
      const configPath = resolve(workDir, 'watchlists.json');
      const docsWatchlistsPath = resolve(workDir, 'docs-watchlists.json');
      const dealsPath = resolve(workDir, 'deals.json');
      const statusPath = resolve(workDir, 'status.json');

      await writeFile(configPath, JSON.stringify({
        version: 1,
        settings: { bazosDelayMs: 0, bazosMaxDetailFetchesPerRun: 0, facebookMinIntervalMinutes: 120, facebookResultsLimit: 8 },
        watchlists: [
          {
            id: 'moto-fb',
            name: 'Cross FB Test',
            mode: 'moto_cross',
            enabled: true,
            onlyCheap: true,
            countryFilter: 'CZ',
            sources: ['facebook'],
            queries: ['ktm sx'],
            minPriceCzk: 25000,
            maxPriceCzk: 100000
          }
        ]
      }));

      let fbCalls = 0;
      const fbAdapter = {
        hasCredentials: () => true,
        searchWatchlist: async (_wl, ctx) => {
          fbCalls++;
          assert.equal(ctx.resultsLimit, 8);
          return {
            source: 'facebook',
            status: 'ok',
            items: [
              {
                id: 'facebook:777888',
                externalId: '777888',
                source: 'facebook',
                title: 'KTM SX-F 250 2022',
                description: 'Najeto 85 mth, top stav',
                url: 'https://www.facebook.com/marketplace/item/777888/',
                priceCzk: 78000,
                currency: 'CZK',
                location: 'Teplice, 415 01',
                postedDateText: '24.12.2026'
              }
            ],
            prefilledUrls: [],
            warnings: []
          };
        }
      };

      const offlineFetch = async () => ({ ok: false, status: 404, text: async () => '', json: async () => ({}) });
      const run1 = await runScanner({
        configPath,
        docsWatchlistsPath,
        dealsPath,
        statusPath,
        fetch: offlineFetch,
        currentYear: 2026,
        nowMs: Date.UTC(2026, 11, 25, 18, 0, 0),
        ratesResult: { rates: { CZK: 1, EUR: 25, USD: 23, GBP: 29 }, source: 'test' },
        bazosAdapter: new BazosAdapter({ fetch: offlineFetch, delayMs: 0, maxDetailFetchesPerRun: 0 }),
        ebayAdapter: { hasCredentials: () => false },
        fbAdapter,
        llmAnalyzer: new LlmAnalyzer({ geminiKey: '', openaiKey: '' }),
        notifier: { getConfiguredChannels: () => [], notifyDeal: async () => ({ sent: [], errors: [] }) }
      });

      assert.equal(fbCalls, 1);
      assert.equal(run1.statusOutput.sources.facebook.status, 'ok');
      assert.ok(run1.statusOutput.sources.facebook.lastFetchedAt);
      assert.ok(run1.statusOutput.facebookCheckedIds.includes('facebook:777888'));
      assert.ok(run1.dealsOutput.deals.some((d) => d.id === 'facebook:777888'));

      // Druhý běh za 10 minut nesmí volat Apify, ale FB deal i facebookCheckedIds musí zůstat zachované
      const run2 = await runScanner({
        configPath,
        docsWatchlistsPath,
        dealsPath,
        statusPath,
        fetch: offlineFetch,
        currentYear: 2026,
        nowMs: Date.UTC(2026, 11, 25, 18, 10, 0),
        ratesResult: { rates: { CZK: 1, EUR: 25, USD: 23, GBP: 29 }, source: 'test' },
        bazosAdapter: new BazosAdapter({ fetch: offlineFetch, delayMs: 0, maxDetailFetchesPerRun: 0 }),
        ebayAdapter: { hasCredentials: () => false },
        fbAdapter,
        llmAnalyzer: new LlmAnalyzer({ geminiKey: '', openaiKey: '' }),
        notifier: { getConfiguredChannels: () => [], notifyDeal: async () => ({ sent: [], errors: [] }) }
      });

      assert.equal(fbCalls, 1);
      assert.equal(run2.statusOutput.sources.facebook.status, 'cached_cooldown');
      assert.ok(run2.statusOutput.facebookCheckedIds.includes('facebook:777888'));
      assert.ok(run2.dealsOutput.deals.some((d) => d.id === 'facebook:777888'));

      // Třetí běh po uplynutí cooldownu už zná facebook:777888 v seenIds a přeskočí jej jako už viděný
      let seenInRun3 = null;
      const run3 = await runScanner({
        configPath,
        docsWatchlistsPath,
        dealsPath,
        statusPath,
        fetch: offlineFetch,
        currentYear: 2026,
        forceFacebook: true,
        nowMs: Date.UTC(2026, 11, 25, 20, 30, 0),
        ratesResult: { rates: { CZK: 1, EUR: 25, USD: 23, GBP: 29 }, source: 'test' },
        bazosAdapter: new BazosAdapter({ fetch: offlineFetch, delayMs: 0, maxDetailFetchesPerRun: 0 }),
        ebayAdapter: { hasCredentials: () => false },
        fbAdapter: {
          hasCredentials: () => true,
          searchWatchlist: async (_wl, ctx) => {
            seenInRun3 = ctx.seenIds;
            return { source: 'facebook', status: 'ok', items: [], checkedIds: ['facebook:777888'], skippedSeenCount: 1, prefilledUrls: [], warnings: [] };
          }
        },
        llmAnalyzer: new LlmAnalyzer({ geminiKey: '', openaiKey: '' }),
        notifier: { getConfiguredChannels: () => [], notifyDeal: async () => ({ sent: [], errors: [] }) }
      });
      assert.equal(seenInRun3.has('facebook:777888'), true);
      assert.equal(run3.statusOutput.sources.facebook.skippedSeen, 1);
      assert.ok(run3.dealsOutput.deals.some((d) => d.id === 'facebook:777888'));
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });
});

