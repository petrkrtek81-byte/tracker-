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

      assert.equal(run1.dealsOutput.isDemoSeed, false);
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
  it('LlmAnalyzer používá Gemini / OpenAI striktní JSON a správně padá do offline režimu při chybě', async () => {
    const geminiMock = async () => ({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ psu: 'Seasonic 650W', isRedFlag: true, noteCs: 'Podezřele levný podvodný popis' }) }] } }]
      })
    });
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

    const brokenOpenAI = new LlmAnalyzer({
      fetch: async () => ({ ok: false, status: 500 }),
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
});

