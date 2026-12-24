import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BazosAdapter, buildBazosSearchUrl, parseBazosDetailHtml, parseBazosListHtml } from '../scanner/adapters/bazos.js';
import { EbayAdapter } from '../scanner/adapters/ebay.js';
import { FacebookMarketplaceAdapter } from '../scanner/adapters/facebook.js';
import { sanitizeWatchlist } from '../scanner/config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixture = (name) => readFile(resolve(__dirname, 'fixtures', name), 'utf8');

describe('BazosAdapter', () => {
  it('parsuje seznam inzerátů z pc.bazos.cz a deduplikuje podle ID', async () => {
    const html = await fixture('bazos-pc-list.html');
    const items = parseBazosListHtml(html, 'https://pc.bazos.cz');
    assert.equal(items.length, 3);
    assert.equal(items[0].id, 'bazos:219001111');
    assert.equal(items[0].priceCzk, 10500);
    assert.equal(items[0].isTop, true);
    assert.equal(items[1].location, 'Praha 5, 150 00');
  });

  it('stahuje detail jen pro nové inzeráty s šetrnou pauzou a limitem', async () => {
    const listHtml = await fixture('bazos-pc-list.html');
    const detailHtml = await fixture('bazos-pc-detail.html');
    const detailParsed = parseBazosDetailHtml(detailHtml);
    assert.match(detailParsed.description, /Seasonic 650W/);

    let fetchCalls = 0;
    const sleepCalls = [];
    const mockFetch = async (url) => {
      fetchCalls++;
      if (url.includes('/inzerat/219001111/')) {
        return { ok: true, text: async () => detailHtml };
      }
      if (url.includes('/inzerat/219002222/')) {
        return { ok: true, text: async () => detailHtml };
      }
      return { ok: true, text: async () => listHtml };
    };

    const adapter = new BazosAdapter({
      fetch: mockFetch,
      delayMs: 100,
      maxDetailFetchesPerRun: 1,
      sleep: async (ms) => { sleepCalls.push(ms); }
    });

    const seenIds = new Set(['bazos:219002222']);
    const result = await adapter.searchWatchlist(
      {
        mode: 'pc_flip',
        queries: ['herni pc'],
        bazosSubdomains: ['pc'],
        excludeKeywords: ['notebook']
      },
      { seenIds }
    );

    assert.equal(result.status, 'ok');
    // Notebook vyřazen předběžným filtrem, 219002222 byl v seenIds -> detail se stáhl jen pro 219001111
    assert.equal(result.detailFetchesUsed, 1);
    assert.equal(fetchCalls, 2);
    assert.ok(sleepCalls.length >= 1);
    const first = result.items.find((i) => i.id === 'bazos:219001111');
    assert.equal(first.hasFullDetail, true);
    assert.match(first.description, /MSI B550 Tomahawk/);
  });

  it('filtruje motorky z motorky.bazos.cz proti dílům a pitbikům', async () => {
    const motoHtml = await fixture('bazos-moto-list.html');
    const adapter = new BazosAdapter({
      fetch: async () => ({ ok: true, text: async () => motoHtml }),
      delayMs: 0,
      maxDetailFetchesPerRun: 0
    });

    const res = await adapter.searchWatchlist({
      mode: 'moto_cross',
      queries: ['ktm'],
      bazosSubdomains: ['motorky']
    });

    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].id, 'bazos:319001111');
  });

  it('sestaví správné vyhledávací URL pro pc, motorky a www.bazos.cz', () => {
    assert.match(buildBazosSearchUrl('pc', 'rtx 3060', { minPriceCzk: 2000, maxPriceCzk: 18000 }), /^https:\/\/pc\.bazos\.cz\/\?/);
    assert.match(buildBazosSearchUrl('motorky', 'ktm exc', {}), /^https:\/\/motorky\.bazos\.cz\/\?/);
    assert.match(buildBazosSearchUrl('www', 'oled monitor', {}), /^https:\/\/www\.bazos\.cz\/search\.php\?/);
  });
});

describe('EbayAdapter', () => {
  it('přepočítá ceny z EUR a GBP včetně dopravy do CZK přes OAuth2 Browse API', async () => {
    const ebayJson = await fixture('ebay-search.json');
    const calls = [];
    const mockFetch = async (url, init) => {
      calls.push({ url, init });
      if (url.includes('oauth2/token')) {
        return { ok: true, json: async () => ({ access_token: 'mock-token', expires_in: 3600 }) };
      }
      return { ok: true, json: async () => JSON.parse(ebayJson) };
    };

    const adapter = new EbayAdapter({
      fetch: mockFetch,
      clientId: 'id-123',
      clientSecret: 'sec-456'
    });

    const res = await adapter.searchWatchlist(
      { mode: 'pc_flip', queries: ['gaming pc'], ebayMarketplace: 'EBAY_DE', maxPriceCzk: 20000 },
      { rates: { EUR: 25.0, GBP: 30.0, USD: 23.0 } }
    );

    assert.equal(res.status, 'ok');
    assert.equal(res.items.length, 2);
    // 410 EUR * 25 = 10250 + 25 EUR * 25 = 625 => 10875 Kč
    assert.equal(res.items[0].priceCzk, 10250);
    assert.equal(res.items[0].shippingCzk, 625);
    assert.equal(res.items[0].totalBuyCzk, 10875);
    // 270 GBP * 30 = 8100 + 15 GBP * 30 = 450 => 8550 Kč
    assert.equal(res.items[1].priceCzk, 8100);
    assert.equal(res.items[1].shippingCzk, 450);
    assert.equal(calls.some((c) => c.init?.headers?.['X-EBAY-C-MARKETPLACE-ID'] === 'EBAY_DE'), true);
  });

  it('nikdy neprohledává eBay v režimu moto_cross', async () => {
    let called = false;
    const adapter = new EbayAdapter({
      fetch: async () => { called = true; return { ok: true }; },
      clientId: 'id',
      clientSecret: 'sec'
    });

    const res = await adapter.searchWatchlist({ mode: 'moto_cross', queries: ['ktm sx'] });
    assert.equal(res.status, 'blocked_by_mode');
    assert.equal(res.items.length, 0);
    assert.equal(called, false);

    const sanitized = sanitizeWatchlist({ id: 'm1', name: 'Moto', mode: 'moto_cross', sources: ['bazos', 'ebay', 'facebook'], queries: ['ktm'] });
    assert.deepEqual(sanitized.sources, ['bazos', 'facebook']);
  });
});

describe('FacebookMarketplaceAdapter', () => {
  it('nespadne bez APIFY_TOKEN a vrátí předvyplněné odkazy na FB Marketplace', async () => {
    const adapter = new FacebookMarketplaceAdapter({ token: '' });
    const res = await adapter.searchWatchlist({
      mode: 'moto_cross',
      queries: ['ktm exc'],
      minPriceCzk: 30000,
      maxPriceCzk: 150000
    });
    assert.equal(res.status, 'skipped_no_token');
    assert.equal(res.items.length, 0);
    assert.equal(res.prefilledUrls.length, 1);
    assert.match(res.prefilledUrls[0], /facebook\.com\/marketplace\/prague\/search\/\?query=ktm\+exc/);
  });

  it('parsuje položky z Apify datasetu pokud je APIFY_TOKEN nastaven', async () => {
    const fbJson = await fixture('apify-fb.json');
    const adapter = new FacebookMarketplaceAdapter({
      token: 'apify_test_token',
      fetch: async () => ({ ok: true, json: async () => JSON.parse(fbJson) })
    });
    const res = await adapter.searchWatchlist({ mode: 'pc_flip', queries: ['herni pc'] });
    assert.equal(res.status, 'ok');
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].priceCzk, 11500);
    assert.equal(res.items[0].location, 'Praha');
  });
});
