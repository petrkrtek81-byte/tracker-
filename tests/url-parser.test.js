import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractListingFromHtml, parseListingUrl } from '../docs/shared/urlParser.js';

describe('URL Parser & HTML Metadata Extractor', () => {
  it('rozpozná Bazoš motorku, Bazoš PC, eBay DE i Facebook Marketplace z odkazu', () => {
    const moto = parseListingUrl('https://motorky.bazos.cz/inzerat/226275847/ktm-sxf-450-rv2024.php');
    assert.equal(moto.source, 'bazos');
    assert.equal(moto.externalId, '226275847');
    assert.equal(moto.suggestedMode, 'moto_cross');
    assert.equal(moto.suggestedCurrency, 'CZK');
    assert.match(moto.slugTitle, /Ktm Sxf 450 Rv2024/i);

    const pc = parseListingUrl('https://pc.bazos.cz/inzerat/123456/herni-pc-ryzen-5-5600-rtx-3060.php');
    assert.equal(pc.source, 'bazos');
    assert.equal(pc.suggestedMode, 'pc_flip');

    const ebayDe = parseListingUrl('https://www.ebay.de/itm/Gaming-PC-RTX-3070/386000111222');
    assert.equal(ebayDe.source, 'ebay');
    assert.equal(ebayDe.suggestedCurrency, 'EUR');
    assert.equal(ebayDe.suggestedMode, 'pc_flip');
    assert.equal(ebayDe.externalId, '386000111222');

    const fb = parseListingUrl('https://www.facebook.com/marketplace/item/987654321012/');
    assert.equal(fb.source, 'facebook');
    assert.equal(fb.externalId, '987654321012');
  });

  it('vytáhne titulek, popis, cenu a obrázek ze staženého HTML inzerátu', () => {
    const sampleHtml = `
      <html>
        <head>
          <meta property="og:image" content="https://www.bazos.cz/img/1/123.jpg">
        </head>
        <body>
          <h1 class="nadpisdetail">KTM SX-F 250 2022</h1>
          <div class="popisdetail">Najeto 65 mth, top stav.<br>Pravidelný servis.</div>
          <table><tr><td>Cena:</td><td><b>99 000 Kč</b></td></tr></table>
        </body>
      </html>
    `;
    const parsed = extractListingFromHtml(sampleHtml, 'https://motorky.bazos.cz/inzerat/123/ktm.php');
    assert.equal(parsed.title, 'KTM SX-F 250 2022');
    assert.match(parsed.description, /Najeto 65 mth/);
    assert.equal(parsed.priceText, '99 000 Kč');
    assert.equal(parsed.imageUrl, 'https://www.bazos.cz/img/1/123.jpg');
    assert.equal(parsed.suggestedMode, 'moto_cross');
  });
});
