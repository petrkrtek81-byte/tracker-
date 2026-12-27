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

    // Reálné HTML Bazoše bez uvozovek u class=nadpis / class=popis / <H1 class=nadpisdetail>
    const unquotedHtml = `
      <div class="inzeraty inzeratyflex">
        <div class="inzeratynadpis"><a href="/inzerat/228117997/pc.php"><img src="https://www.bazos.cz/img/1t/997/228117997.jpg" class="obrazek"></a>
        <h2 class=nadpis><a href="/inzerat/228117997/pc.php">Herní PC Ryzen 7 5700X</a></h2><span class=velikost10> - [24.12. 2026]</span><br>
        <div class=popis>CPU: <b>ryzen</b> 7 5700X</div></div>
        <div class="inzeratycena"><b><span translate="no"> 20 990 Kč</span></b></div>
        <div class="inzeratylok">Praha 5<br>150 00</div>
      </div>`;
    const realItems = parseBazosListHtml(unquotedHtml, 'https://pc.bazos.cz');
    assert.equal(realItems.length, 1);
    assert.equal(realItems[0].id, 'bazos:228117997');
    assert.equal(realItems[0].priceCzk, 20990);
    assert.equal(realItems[0].description, 'CPU: ryzen 7 5700X');

    const realDetail = parseBazosDetailHtml('<H1 class=nadpisdetail>Herní PC</H1><div class=popisdetail>1 TB Samsung 990 NVMe<br>Corsair 750W</div>');
    assert.equal(realDetail.title, 'Herní PC');
    assert.match(realDetail.description, /Samsung 990 NVMe/);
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
    assert.match(res.prefilledUrls[0], /exact=true/);
    assert.doesNotMatch(res.prefilledUrls[0], /sortBy=creation_time_descend/);
  });

  it('parsuje položky z Apify datasetu (camelCase i snake_case) a vyřadí prodané položky', async () => {
    const fbJson = await fixture('apify-fb.json');
    const parsedFixture = JSON.parse(fbJson);
    const dataset = [
      ...parsedFixture,
      {
        id: '9911223345',
        marketplace_listing_title: 'KTM EXC 300 2022',
        formatted_price: '85 000 Kč',
        is_sold: true,
        location_text: 'Teplice'
      },
      {
        id: '2323417531946159',
        listingTitle: 'KTM sx 150',
        description: { text: 'Prodám KTM sx 150 Rok výroby 2018, 36mth na pist C' },
        itemUrl: 'https://www.facebook.com/marketplace/item/2323417531946159/',
        listingPrice: { amount: '85000.00', currency: 'CZK' },
        locationText: { text: 'Odolena Voda, Praha-východ' },
        location: { reverse_geocode_detailed: { postal_code_trimmed: '250 70' } },
        primaryListingPhoto: { photo_image_url: 'https://scontent.xx.fbcdn.net/photo.jpg' },
        timestamp: '2026-12-19T09:50:39.000Z',
        isSold: false,
        isLive: true
      }
    ];
    let seenEndpoint = '';
    const adapter = new FacebookMarketplaceAdapter({
      token: 'apify_test_token',
      resultsLimit: 5,
      fetch: async (url) => {
        seenEndpoint = url;
        return { ok: true, json: async () => dataset };
      }
    });
    const res = await adapter.searchWatchlist({ mode: 'pc_flip', queries: ['herni pc'] });
    assert.equal(res.status, 'ok');
    assert.match(seenEndpoint, /\/v2\/acts\//);
    assert.match(seenEndpoint, /timeout=60/);
    assert.equal(res.items.length, 2);
    assert.equal(res.items[0].priceCzk, 11500);
    assert.equal(res.items[0].location, 'Praha');
    assert.equal(res.items[1].title, 'KTM sx 150');
    assert.match(res.items[1].description, /36mth/);
    assert.equal(res.items[1].priceCzk, 85000);
    assert.equal(res.items[1].location, 'Odolena Voda, Praha-východ, 250 70');
    assert.equal(res.items[1].imageUrl, 'https://scontent.xx.fbcdn.net/photo.jpg');
    assert.equal(res.items[1].postedDateText, '2026-12-19');
    assert.equal(res.items[1].listedAt, '2026-12-19T09:50:39.000Z');
  });

  it('vrátí čitelnou chybu pokud Apify odpoví HTTP 401/402', async () => {
    const adapter = new FacebookMarketplaceAdapter({
      token: 'bad_token',
      fetch: async () => ({
        ok: false,
        status: 401,
        text: async () => '{"error":{"message":"Invalid Apify token"}}'
      })
    });
    const res = await adapter.searchWatchlist({ mode: 'moto_cross', queries: ['ktm sx'] });
    assert.equal(res.status, 'error');
    assert.equal(res.items.length, 0);
    assert.match(res.warnings[0], /Apify HTTP 401.*Invalid Apify token/);
  });

  it('spadne zpět na výchozí actor ID i když je APIFY_ACTOR_ID v env prázdný řetězec', async () => {
    const prevActorEnv = process.env.APIFY_ACTOR_ID;
    process.env.APIFY_ACTOR_ID = '';
    try {
      let seenUrl = '';
      const adapter = new FacebookMarketplaceAdapter({
        token: 'apify_test_token',
        fetch: async (url) => {
          seenUrl = url;
          return { ok: true, json: async () => [] };
        }
      });
      await adapter.searchWatchlist({ mode: 'moto_cross', queries: ['ktm sx'] });
      assert.match(seenUrl, /\/v2\/acts\/apify~facebook-marketplace-scraper\/run-sync-get-dataset-items/);
    } finally {
      if (prevActorEnv === undefined) delete process.env.APIFY_ACTOR_ID;
      else process.env.APIFY_ACTOR_ID = prevActorEnv;
    }
  });

  it('ve dvoufázovém režimu stahuje detaily a vrací POUZE nové inzeráty mimo seenIds a šum', async () => {
    const calls = [];
    const adapter = new FacebookMarketplaceAdapter({
      token: 'apify_test_token',
      resultsLimit: 4,
      daysSinceListed: 7,
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        calls.push(body);
        if (!body.includeListingDetails) {
          return {
            ok: true,
            json: async () => [
              {
                id: '111',
                marketplace_listing_title: 'KTM EXC 300 2021',
                listing_price: { amount: '89000', currency: 'CZK' },
                listingUrl: 'https://www.facebook.com/marketplace/item/111/'
              },
              {
                id: '222',
                marketplace_listing_title: 'KTM SX 125 2022',
                listing_price: { amount: '82000', currency: 'CZK' },
                listingUrl: 'https://www.facebook.com/marketplace/item/222/'
              },
              {
                id: '333',
                marketplace_listing_title: 'Koupim KTM EXC 300',
                listing_price: { amount: '85000', currency: 'CZK' },
                listingUrl: 'https://www.facebook.com/marketplace/item/333/'
              },
              {
                id: '444',
                marketplace_listing_title: 'KTM 50 SX',
                listing_price: { amount: '29000', currency: 'CZK' },
                listingUrl: 'https://www.facebook.com/marketplace/item/444/'
              }
            ]
          };
        }
        return {
          ok: true,
          json: async () => [
            {
              id: '222',
              listingTitle: 'KTM SX 125 2022',
              description: { text: 'Najeto 55 mth, TOP stav' },
              itemUrl: 'https://www.facebook.com/marketplace/item/222/',
              listingPrice: { amount: '82000.00', currency: 'CZK' },
              locationText: { text: 'Teplice, Ústecký kraj' },
              timestamp: '2026-12-25T10:00:00.000Z'
            }
          ]
        };
      }
    });

    const res = await adapter.searchWatchlist(
      { mode: 'moto_cross', queries: ['ktm sx'], minPriceCzk: 25000, maxPriceCzk: 100000 },
      { seenIds: new Set(['facebook:111']) }
    );

    assert.equal(calls.length, 2);
    assert.equal(calls[0].includeListingDetails, false);
    assert.match(calls[0].startUrls[0].url, /daysSinceListed=7/);
    // Do 2. fáze (detail) smí jen '222' (111 už byla viděná, 333 je koupím, 444 je 50 SX)
    assert.equal(calls[1].includeListingDetails, true);
    assert.deepEqual(calls[1].startUrls, [{ url: 'https://www.facebook.com/marketplace/item/222/' }]);
    assert.equal(res.skippedSeenCount, 1);
    assert.equal(res.items.length, 3); // nové karty 222, 333, 444 (333 a 444 pak standardně odfiltruje filterMotoCrossListing, ale detail zůstal ušetřený!)
    assert.equal(res.items.some((x) => x.id === 'facebook:111'), false);
    const detailed = res.items.find((x) => x.id === 'facebook:222');
    assert.match(detailed.description, /55 mth/);
    assert.deepEqual(res.checkedIds, ['facebook:111', 'facebook:222', 'facebook:333', 'facebook:444']);
  });

  it('střídá více Apify tokenů a při vyčerpání kreditu (HTTP 402) automaticky přepne na další', async () => {
    const usedTokens = [];
    const adapter = new FacebookMarketplaceAdapter({
      token: 'apify_token_1, apify_token_2\napify_token_3',
      tokenStartIndex: 1,
      includeListingDetails: false,
      fetch: async (url) => {
        const tok = new URL(url).searchParams.get('token');
        usedTokens.push(tok);
        if (tok === 'apify_token_2') {
          return {
            ok: false,
            status: 402,
            text: async () => '{"error":{"message":"Monthly usage limit exceeded"}}'
          };
        }
        return {
          ok: true,
          json: async () => [
            {
              id: '555',
              listingTitle: 'KTM SX-F 250 2022',
              listingPrice: { amount: '92000', currency: 'CZK' },
              itemUrl: 'https://www.facebook.com/marketplace/item/555/'
            }
          ]
        };
      }
    });

    assert.equal(adapter.tokens.length, 3);
    const res = await adapter.searchWatchlist({ mode: 'moto_cross', queries: ['ktm sxf'] });
    assert.equal(res.status, 'ok');
    assert.deepEqual(usedTokens, ['apify_token_2', 'apify_token_3']);
    assert.equal(res.tokenMeta.totalTokens, 3);
    assert.equal(res.tokenMeta.usedSlot, 3);
    assert.equal(res.tokenMeta.nextTokenIndex, 0);
    assert.deepEqual(res.tokenMeta.exhaustedSlots, [2]);
    assert.equal(res.items.length, 1);
  });
});
