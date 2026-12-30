import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanOcrListingText,
  extractListingFromHtml,
  extractListingFromJinaText,
  extractListingFromSbazarApi,
  parseBazosSearchHtml,
  parseListingUrl,
  parseSbazarSearchResponse
} from '../docs/shared/urlParser.js';

describe('URL Parser & HTML Metadata Extractor', () => {
  it('rozpozná Bazoš motorku, Bazoš PC, eBay DE, Sbazar i Facebook Marketplace z odkazu včetně FB redirectu', () => {
    const moto = parseListingUrl('https://motorky.bazos.cz/inzerat/226275847/ktm-sxf-450-rv2024.php');
    assert.equal(moto.source, 'bazos');
    assert.equal(moto.externalId, '226275847');
    assert.equal(moto.suggestedMode, 'moto_cross');
    assert.equal(moto.suggestedCurrency, 'CZK');
    assert.match(moto.slugTitle, /Ktm Sxf 450 Rv2024/i);

    const pc = parseListingUrl('https://pc.bazos.cz/inzerat/123456/herni-pc-ryzen-5-5600-rtx-3060.php');
    assert.equal(pc.source, 'bazos');
    assert.equal(pc.suggestedMode, 'pc_flip');

    const sbazar = parseListingUrl('https://www.sbazar.cz/inzerat/215987654-ktm-exc-300-tpi');
    assert.equal(sbazar.source, 'sbazar');
    assert.equal(sbazar.externalId, '215987654');
    assert.equal(sbazar.suggestedMode, 'moto_cross');

    const ebayDe = parseListingUrl('https://www.ebay.de/itm/Gaming-PC-RTX-3070/386000111222');
    assert.equal(ebayDe.source, 'ebay');
    assert.equal(ebayDe.suggestedCurrency, 'EUR');
    assert.equal(ebayDe.suggestedMode, 'pc_flip');
    assert.equal(ebayDe.externalId, '386000111222');

    const fbWrapped = parseListingUrl('https://l.facebook.com/l.php?u=https%3A%2F%2Fwww.facebook.com%2Fmarketplace%2Fitem%2F987654321012%2F');
    assert.equal(fbWrapped.source, 'facebook');
    assert.equal(fbWrapped.externalId, '987654321012');
  });

  it('vytáhne titulek, popis, cenu, obrázek, datum i zhlédnutí ze staženého HTML inzerátu', () => {
    const sampleHtml = `
      <html>
        <head>
          <meta property="og:image" content="https://www.bazos.cz/img/1/123.jpg">
        </head>
        <body>
          <h1 class="nadpisdetail">KTM SX-F 250 2022</h1>
          <span class="velikost10">[14.12.2026]</span>
          <div class="popisdetail">Najeto 65 mth, top stav.<br>Pravidelný servis.</div>
          <table><tr><td>Cena:</td><td><b>99 000 Kč</b></td></tr><tr><td>Vidělo:</td><td class="inzeratyview">312 x</td></tr></table>
        </body>
      </html>
    `;
    const parsed = extractListingFromHtml(sampleHtml, 'https://motorky.bazos.cz/inzerat/123/ktm.php');
    assert.equal(parsed.title, 'KTM SX-F 250 2022');
    assert.match(parsed.description, /Najeto 65 mth/);
    assert.equal(parsed.priceText, '99 000 Kč');
    assert.equal(parsed.imageUrl, 'https://www.bazos.cz/img/1/123.jpg');
    assert.equal(parsed.postedDateText, '14.12.2026');
    assert.equal(parsed.viewsCount, 312);
    assert.equal(parsed.suggestedMode, 'moto_cross');
  });

  it('vytáhne inzerát z markdown odpovědi r.jina.ai a zahodí přihlašovací stěnu', () => {
    const jinaMarkdown = `Title: Herní PC Ryzen 5 5600 RTX 3070 - Bazoš.cz

Markdown Content:
# Herní PC Ryzen 5 5600 RTX 3070
Cena: **16 500 Kč**
Prodám kompletní herní PC Ryzen 5 5600, RTX 3070 8GB, 32GB DDR4, NVMe 1TB.
![pc](https://pc.bazos.cz/img/1/555.jpg)
[22.12.2026] · 184 x`;
    const parsed = extractListingFromJinaText(jinaMarkdown, 'https://pc.bazos.cz/inzerat/555/herni-pc.php');
    assert.equal(parsed.title, 'Herní PC Ryzen 5 5600 RTX 3070');
    assert.equal(parsed.priceText, '16 500 Kč');
    assert.equal(parsed.postedDateText, '22.12.2026');
    assert.equal(parsed.viewsCount, 184);
    assert.equal(parsed.imageUrl, 'https://pc.bazos.cz/img/1/555.jpg');
    assert.match(parsed.description, /Ryzen 5 5600/);

    const fbWall = extractListingFromHtml('<html><title>Přihlaste se k Facebooku</title><body>Log into Facebook</body></html>', 'https://www.facebook.com/marketplace/item/123/');
    assert.equal(fbWall, null);
  });

  it('vytáhne data ze Sbazar JSON API a vyčistí mobilní screenshot OCR od šumu', () => {
    const sbazar = extractListingFromSbazarApi({
      name: 'Yamaha YZ 250F 2021',
      description: 'Najeto 58 mth, po GO tlumičů.',
      price: 108000,
      images: [{ url: '//d18-a.sdn.cz/d_18/c_img/123.jpg' }],
      create_date: '2026-12-10T10:00:00Z',
      views: 420
    }, 'https://www.sbazar.cz/inzerat/215987654-yamaha-yz250f');
    assert.equal(sbazar.title, 'Yamaha YZ 250F 2021');
    assert.equal(sbazar.priceText, '108000 Kč');
    assert.equal(sbazar.imageUrl, 'https://d18-a.sdn.cz/d_18/c_img/123.jpg');
    assert.equal(sbazar.postedDateText, '10.12.2026');
    assert.equal(sbazar.viewsCount, 420);

    const dirtyOcr = `
      14:32 56 84%
      | |
      KTM SX-F 250 2021
      98 000 Kč
      Poslat zprávu Uložit Sdílet
      Podro nosti
      Je tento předmět stále dostupný?
      Na jeto 68 mth, nový píst před 10 mth.
      @@
      1/5
    `;
    const cleaned = cleanOcrListingText(dirtyOcr);
    assert.match(cleaned, /KTM SX-F 250 2021/);
    assert.match(cleaned, /98 000 Kč/);
    assert.match(cleaned, /Najeto 68 mth/);
    assert.doesNotMatch(cleaned, /Poslat zprávu|Uložit|Sdílet|Podro\s*nosti|14:32|84%/);
  });

  it('vyparsuje seznam výsledků vyhledávání z Bazoš HTML a Sbazar JSON API', () => {
    const bazosSearchHtml = `
      <div class="inzeraty inzeratyflex">
        <div class="inzeratynadpis">
          <h2 class="nadpis"><a href="/inzerat/226275847/ktm-sx-125-2021.php">KTM SX 125 2021</a></h2>
          <span class="velikost10">[22.12.2026]</span>
        </div>
        <div class="popis">Najeto 75 mth, pěkný stav.</div>
        <div class="inzeratycena"><b>105 000 Kč</b></div>
        <div class="inzeratylok">Plzeň<br>301 00</div>
      </div>
      <div class="inzeraty inzeratyflex">
        <div class="inzeratynadpis">
          <h2 class="nadpis"><a href="/inzerat/226275999/dohodou.php">Honda CRF 250</a></h2>
        </div>
        <div class="inzeratycena"><b>Dohodou</b></div>
      </div>
    `;
    const bazosItems = parseBazosSearchHtml(bazosSearchHtml, 'https://motorky.bazos.cz');
    assert.equal(bazosItems.length, 1);
    assert.equal(bazosItems[0].externalId, '226275847');
    assert.equal(bazosItems[0].priceCzk, 105000);
    assert.equal(bazosItems[0].source, 'bazos');
    assert.equal(bazosItems[0].postedDateText, '22.12.2026');

    const sbazarItems = parseSbazarSearchResponse({
      results: [
        {
          id: 98765,
          name: 'KTM SX 125 2019',
          price: 92000,
          price_by_agreement: false,
          is_reserved: false,
          category: { name: 'Motocykly', seo_name: 'motocykly' },
          locality: { municipality: 'Brno' },
          create_date: '2026-12-20T09:00:00'
        },
        {
          id: 98766,
          name: 'Plasty KTM SX 125',
          price: 2500,
          category: { name: 'Náhradní díly na motorky', seo_name: 'dily' }
        }
      ]
    });
    assert.equal(sbazarItems.length, 1);
    assert.equal(sbazarItems[0].id, 'sbazar:98765');
    assert.equal(sbazarItems[0].priceCzk, 92000);
    assert.equal(sbazarItems[0].source, 'sbazar');
    assert.equal(sbazarItems[0].location, 'Brno');
  });
});

