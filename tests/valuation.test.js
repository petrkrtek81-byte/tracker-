import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSeasonalPricing,
  evaluateListing,
  evaluateMotoCross,
  evaluatePcFlip,
  extractMotoSpecs,
  extractPcComponents,
  isFaktCheapDeal,
  isOtherCheapDeal,
  mergeSeasonalAiEstimate
} from '../docs/shared/valuation.js';
import { analyzeListingAge } from '../docs/shared/listingAge.js';
import { filterMotoCrossListing } from '../docs/shared/filters.js';
import { buildMarketCompIndex } from '../scanner/marketComps.js';
import { parsePriceFromText, convertToCzk, DEFAULT_RATES } from '../docs/shared/currency.js';

describe('Currency parsing & CZK conversion', () => {
  it('parsuje CZK, EUR, USD a GBP a správně přepočítává na Kč', () => {
    const cz = parsePriceFromText('12 500 Kč');
    assert.equal(cz.amountCzk, 12500);
    assert.equal(cz.currency, 'CZK');

    const eur = parsePriceFromText('€ 400,50', 'EUR', { ...DEFAULT_RATES, EUR: 25.0 });
    assert.equal(eur.currency, 'EUR');
    assert.equal(eur.amountCzk, 10013);

    const gbp = convertToCzk(200, 'GBP', { ...DEFAULT_RATES, GBP: 30.0 });
    assert.equal(gbp, 6000);

    const usd = convertToCzk(100, 'USD', { ...DEFAULT_RATES, USD: 23.5 });
    assert.equal(usd, 2350);

    const vTextu = parsePriceFromText('V textu');
    assert.equal(vTextu.isUnknown, true);
    assert.equal(vTextu.amountCzk, null);
  });
});

describe('PC Flip valuation (extractPcComponents & evaluatePcFlip)', () => {
  it('vytáhne všech 7 komponent bez záměny VRAM za RAM a určí stáří PC', () => {
    const text = `
      Herní PC Ryzen 5 5600 / RTX 3060 Ti 8GB / 16GB RAM / 1TB NVMe
      CPU: AMD Ryzen 5 5600
      GPU: NVIDIA RTX 3060 Ti 8GB
      RAM: 16GB DDR4 3200MHz
      SSD: 1TB NVMe M.2 + 2TB HDD
      Základní deska: MSI B550 Tomahawk
      Zdroj: Seasonic 650W 80+ Gold
      Skříň: SilentiumPC Ventum VT4V
    `;
    const comp = extractPcComponents(text, { currentYear: 2026 });
    assert.equal(comp.cpu?.detectedName, 'AMD Ryzen 5 5600');
    assert.equal(comp.gpu?.detectedName, 'NVIDIA RTX 3060 Ti');
    assert.equal(comp.ram?.gb, 16);
    assert.equal(comp.ram?.ddrGen, 'DDR4');
    assert.match(comp.storage?.detectedName || '', /1TB NVMe SSD/);
    assert.match(comp.storage?.detectedName || '', /2TB HDD/);
    assert.equal(comp.motherboard?.chipset, 'B550');
    assert.equal(comp.psu?.watts, 650);
    assert.ok(comp.case);
    assert.equal(comp.releaseYear, 2022);
    assert.equal(comp.ageYears, 4);
    assert.match(comp.ageLabel, /4 roky/);

    const comp2 = extractPcComponents('Gaming PC i7-8700K, 1TB SSD\nASUS Z370, GTX 1080 Ti, 32GB DDR4, 1TB NVMe SSD + 2TB HDD, Corsair 750W Gold, Fractal Design Meshify C. Vše plně funkční.', { currentYear: 2026 });
    assert.equal(comp2.motherboard?.detectedName, 'ASUS Z370');
    assert.equal(comp2.psu?.detectedName, 'Corsair 750W 80+ Gold');
    assert.equal(comp2.case?.detectedName, 'Fractal Design Meshify C');
    assert.equal(comp2.storage?.detectedName, '1TB NVMe SSD + 2TB HDD');
  });

  it('doporučí "Prodat v celku" pro levně koupenou moderní vyváženou sestavu', () => {
    const res = evaluatePcFlip({
      title: 'Herní PC Ryzen 5 5600 / RTX 3060 Ti',
      description: 'AMD Ryzen 5 5600, NVIDIA RTX 3060 Ti, 16GB DDR4, 1TB NVMe SSD, MSI B550, Seasonic 650W Gold, SilentiumPC',
      priceCzk: 9500
    }, { currentYear: 2026 });

    assert.equal(res.partsBreakdown.length, 7);
    assert.equal(res.recommendation, 'Prodat v celku');
    assert.ok(res.wholePcEstimateCzk > res.partsSumCzk);
    assert.ok(res.netProfitCzk > 3000);
    assert.ok(res.score >= 75);
  });

  it('doporučí "Rozprodat na díly" u starší nevyvážené sestavy s hodnotnou GPU', () => {
    const res = evaluatePcFlip({
      title: 'Starší PC i7-7700K / GTX 1080 Ti / 32GB DDR4',
      description: 'Intel Core i7-7700K, ASUS Z270, GTX 1080 Ti 11GB, 32GB DDR4, 1TB NVMe SSD, Corsair 750W Gold, Fractal Design',
      priceCzk: 6200
    }, { currentYear: 2026 });

    assert.equal(res.recommendation, 'Rozprodat na díly');
    assert.ok(res.partsSumCzk > res.wholePcEstimateCzk);
    assert.ok(res.profitPartsCzk > res.profitWholeCzk);
    assert.ok(res.netProfitCzk > 2000);
  });

  it('doporučí "Nevýhodné" u předražené sestavy', () => {
    const res = evaluatePcFlip({
      title: 'Herní PC i5-9400F GTX 1660 Super',
      description: 'Intel i5-9400F, GTX 1660 Super, 16GB DDR4, 512GB SSD',
      priceCzk: 15900
    }, { currentYear: 2026 });

    assert.equal(res.recommendation, 'Nevýhodné');
    assert.ok(res.netProfitCzk < 0);
  });

  it('odmítne samostatnou grafickou kartu nebo samostatný procesor v režimu pc_flip', () => {
    const standaloneGpu = evaluateListing({
      title: 'Gainward GeForce RTX 3060 Ti Ghost 8GB',
      description: 'Prodám grafickou kartu Gainward GeForce rtx 3060 Ti Ghost s 8 GB paměti GDDR6. Podporuje NVIDIA DLSS.',
      priceCzk: 6000
    }, { mode: 'pc_flip' });
    assert.equal(standaloneGpu.filteredOut, true);

    const standaloneCpu = evaluateListing({
      title: 'Nový AMD Ryzen 5 5500GT s herní grafikou (lepší než 5600G)',
      description: 'Nabízím nový výkonný herní dvanácti vláknový procesor AMD Ryzen 5 5500GT určenou pro socket AM4 a DDR4 paměť. Je ideální volbou pro levné herní PC (stačí k němu levná základní deska a nějaká RAM).',
      priceCzk: 2900
    }, { mode: 'pc_flip' });
    assert.equal(standaloneCpu.filteredOut, true);
  });
});

describe('Moto Cross filter & valuation', () => {
  it('zachová reálnou motorku KTM EXC 300 i když popis zmiňuje výfuk FMF a náhradní plasty', () => {
    const listing = {
      title: 'KTM EXC 300 TPI 2020 TP SPZ',
      description: 'Prodám enduro KTM EXC 300 r.v. 2020, najeto 92 mth. Píst měněn před 18 mth. Výfuk FMF, přidám náhradní plasty a nové pneu.',
      priceCzk: 114000
    };
    const res = evaluateMotoCross(listing);
    assert.equal(res.filteredOut, false);
    assert.equal(res.brand, 'KTM');
    assert.equal(res.modelLine, 'EXC');
    assert.equal(res.displacementCc, 300);
    assert.equal(res.year, 2020);
    assert.equal(res.mth, 92);
    assert.equal(res.rebuiltMthAgo, 18);
    assert.ok(res.marketAvgCzk > 125000);
    assert.ok(res.savingsCzk > 10000);
    assert.ok(res.score >= 70);
  });

  it('odhalí nepojízdnou/potkanou motorku a zohlední vzhledový stav i veterány', () => {
    const brokenBike = evaluateMotoCross({
      title: 'Husqvarna FC 450',
      description: 'Prodám Husqvarnu FC 450 rok 2015. Je potkaná, vršek na výměnu. Vidlice netečou.',
      priceCzk: 35000
    });
    assert.equal(brokenBike.filteredOut, false);
    assert.equal(brokenBike.isNonRunning, true);
    assert.equal(brokenBike.recommendation, 'Nepojízdná / nutná oprava');
    assert.ok(brokenBike.score <= 38);

    const mintBike = evaluateMotoCross({
      title: 'KTM SX-F 250 2021',
      description: 'Top stav, garážovaná leštěnka, nové plasty i polepy, najeto 65 mth.',
      priceCzk: 105000
    });
    const wornBike = evaluateMotoCross({
      title: 'KTM SX-F 250 2021',
      description: 'Popraskané plasty, promáčklé koleno, orezlá, najeto 65 mth.',
      priceCzk: 105000
    });
    assert.equal(mintBike.visualTier, 'excellent');
    assert.equal(wornBike.visualTier, 'worn');
    assert.ok(mintBike.score > wornBike.score);

    const vintage = extractMotoSpecs('Prodám ktm 125 LC, rok 1981 pojízdná');
    assert.equal(vintage.year, 1981);
  });

  it('přísně vyřadí díly, výfuky, plasty, helmy, boty, pitbiky, čínské dětské, skútry a silniční motorky', () => {
    const noiseAds = [
      { title: 'Výfuk Akrapovič KTM EXC 300', description: 'Koncovka výfuku.', priceCzk: 9500 },
      { title: 'Sada plastů KTM SX-F 250', description: 'Nové plasty a polepy.', priceCzk: 2200 },
      { title: 'Náhradní díly KTM SX 125 rozprodám', description: 'Rozprodám na díly.', priceCzk: null },
      { title: 'Helma Fox + boty Alpinestars Tech 7', description: 'Výbava na motokros KTM.', priceCzk: 6500 },
      { title: 'Pitbike Kayo 140 cross', description: 'Čínská motorka.', priceCzk: 18500 },
      { title: 'Čínská dětská crosska 49cc', description: 'Minicross pro děti.', priceCzk: 6900 },
      { title: 'Skútr Honda PCX 125', description: 'Skútr do města.', priceCzk: 52000 },
      { title: 'KTM Duke 390 2021', description: 'Silniční naked motorka.', priceCzk: 95000 },
      { title: 'Koupím KTM EXC 300', description: 'Sháním enduro KTM.', priceCzk: 120000 },
      { title: 'Enduro kola KTM EXC', description: 'Prodám sadu enduro kol včetně kotoučů.', priceCzk: 25000 },
      { title: 'Kola na KTM SX-F 250', description: 'Přední a zadní kolo.', priceCzk: 14500 }
    ];

    for (const ad of noiseAds) {
      const check = filterMotoCrossListing(ad);
      assert.equal(check.accepted, false, `Inzerát "${ad.title}" měl být vyřazen, ale prošel!`);
    }
  });

  it('extrahuje kubaturu, ročník a mth pro Yamaha YZ 250F a Honda CRF 450R', () => {
    const specs = extractMotoSpecs('Honda CRF 450R ročník 2021, najeto 65 mth, top stav');
    assert.equal(specs.brand, 'Honda');
    assert.equal(specs.displacementCc, 450);
    assert.equal(specs.year, 2021);
    assert.equal(specs.mth, 65);
  });
});

describe('General mode evaluation', () => {
  it('vyhodnotí shodu dotazu a cenový rozdíl vůči cílové ceně', () => {
    const res = evaluateListing(
      { title: 'MSI GeForce RTX 3080 10GB', description: 'Plně funkční karta.', priceCzk: 8200 },
      { mode: 'general', queries: ['rtx 3080'], maxPriceCzk: 18000, targetPriceCzk: 10500, excludeKeywords: ['krabice'] }
    );
    assert.equal(res.filteredOut, false);
    assert.equal(res.recommendation, 'Výhodná cena');
    assert.ok(res.score >= 80);

    const rejected = evaluateListing(
      { title: 'Prázdná krabice RTX 3080', description: 'Jen krabice.', priceCzk: 500 },
      { mode: 'general', queries: ['rtx 3080'], excludeKeywords: ['krabice'] }
    );
    assert.equal(rejected.filteredOut, true);
  });

  it('ignoruje marketing typu "podobná RTX 3060", tag-spam u motorek, monitor držáky a neukazuje 10 500 Kč pro obyčejné monitory', async () => {
    const { computeCompStats, lookupMarketCompsForGeneral } = await import('../docs/shared/marketComps.js');
    const { collectMarketComps, buildMarketCompIndex } = await import('../scanner/marketComps.js');

    // 1) PC nesmí chytit RTX 3060 z marketingového srovnání
    const vegaPc = extractPcComponents('Herní PC, 6600K 3.9 GHz, AMD RX Vega 56 8GB (podobná RTX 3060)', { currentYear: 2026 });
    assert.equal(vegaPc.cpu?.detectedName, 'Intel Core i5-6600K');
    assert.equal(vegaPc.gpu?.detectedName, 'AMD Radeon RX Vega 56');

    const rx570Pc = extractPcComponents('Herní PC Intel i5, AMD RX 570 8GB (podobná RTX3050)', { currentYear: 2026 });
    assert.equal(rx570Pc.gpu?.detectedName, 'AMD Radeon RX 570');

    // 2) Motorka bere přednostně titulek a zahazuje "podobné:" spam
    const ktmSx = extractMotoSpecs('KTM SX 125\nPravidelný servis 2024 165mth.\npodobné: exc exc-f 300 crf');
    assert.equal(ktmSx.brand, 'KTM');
    assert.equal(ktmSx.modelLine, 'SX');

    const gasGas = extractMotoSpecs('Gas gas MC 50 2025\nTop stav\npodobné: ktm sx 50 husqvarna');
    assert.equal(gasGas.brand, 'GasGas');
    assert.equal(gasGas.modelLine, 'MC');
    assert.equal(gasGas.displacementCc, 50);

    // 3) Přísný obecný filtr nepustí držáky, LCD do OLED ani celé PC do RTX 3080
    const wlGeneral = { mode: 'general', queries: ['rtx 3080', 'oled monitor'], maxPriceCzk: 22000 };
    assert.equal(evaluateListing({ title: 'Držák na lcd monitor AlzaErgo Arm', description: 'Monitor rameno', priceCzk: 1999 }, wlGeneral).filteredOut, true);
    assert.equal(evaluateListing({ title: 'Herní monitor 240hz IPS Samsung G40B', description: 'přechod na oled monitor', priceCzk: 3500 }, wlGeneral).filteredOut, true);
    assert.equal(evaluateListing({ title: 'Herní PC Ryzen 7 5800X + RTX 3080 10GB + 32GB RAM + 1TB SSD', description: 'Kompletní pc sestava', priceCzk: 21000 }, wlGeneral).filteredOut, true);

    // 4) Živé porovnání ostatních cen + -20 % jistý prodej bez přepálených 10 500 Kč
    const samplePool = [
      { id: 'c1', source: 'bazos', title: 'MSI MAG 27" QD-OLED monitor 240Hz', priceCzk: 7800 },
      { id: 'c2', source: 'sbazar', title: 'Gigabyte 27" OLED QHD 240Hz', priceCzk: 8000 },
      { id: 'c3', source: 'bazos', title: 'LG UltraGear 27" OLED 240Hz', priceCzk: 8200 },
      { id: 'c4', source: 'bazos', title: 'Samsung Odyssey G6 27" OLED QHD', priceCzk: 8600 },
      { id: 'c5', source: 'sbazar', title: 'Asus ROG 27" OLED monitor', priceCzk: 9000 },
      { id: 'c6', source: 'bazos', title: 'Vadný OLED kus za pár stovek', priceCzk: 90000 }
    ];
    const index = buildMarketCompIndex(samplePool);
    const oledEval = evaluateListing(
      { id: 'target1', title: 'MSI MAG 27" QD-OLED herní monitor - JAKO NOVÝ', description: '27 palců QHD OLED', priceCzk: 7000 },
      wlGeneral,
      { compPool: samplePool, compIndex: index }
    );
    assert.equal(oledEval.filteredOut, false);
    assert.ok(oledEval.marketMedianCzk >= 7500 && oledEval.marketMedianCzk <= 9000);
    assert.equal(oledEval.quickSalePriceCzk, Math.round(oledEval.marketMedianCzk * 0.80 / 50) * 50);
    assert.ok(oledEval.score < 85, `Monitor za 7000 vs medián ${oledEval.marketMedianCzk} nesmí mít falešných 98 bodů (má ${oledEval.score})`);

    const cheapOled = evaluateListing(
      { id: 'target2', title: 'LG 27" OLED 240Hz monitor', description: 'Plně funkční', priceCzk: 5500 },
      wlGeneral,
      { compPool: samplePool, compIndex: index }
    );
    assert.equal(cheapOled.recommendation, 'Výhodná cena');
    assert.ok(cheapOled.quickSaleSavingsCzk > 0);
    assert.ok(cheapOled.score >= 78);

    // Ověř computeCompStats -20% slevu
    const stats = computeCompStats(samplePool.slice(0, 5), { step: 100 });
    assert.equal(stats.compsCount, 5);
    assert.equal(stats.quickSalePriceCzk, Math.round(stats.medianCzk * 0.80 / 100) * 100);
    assert.ok(collectMarketComps && lookupMarketCompsForGeneral);
  });

  it('filtruje fakt cheap nabídky, zamítá SK motorky, počítá km od 417 12 a rozpozná Fantic', () => {
    const pcWl = { mode: 'pc_flip', onlyCheap: true, notifyMinScore: 70 };
    const cheapPc = evaluateListing(
      {
        title: 'Herní PC Ryzen 5 5600, RTX 3060 Ti 8GB, 16GB DDR4, 1TB NVMe SSD',
        description: 'Kompletní sestava B550 Seasonic 650W.',
        priceCzk: 7900,
        location: 'Praha, 110 00'
      },
      pcWl,
      { currentYear: 2026 }
    );
    assert.equal(cheapPc.filteredOut, false);
    assert.equal(isFaktCheapDeal(cheapPc, pcWl).accepted, true);

    const priceyPc = evaluateListing(
      {
        title: 'Herní PC Ryzen 5 5600, RTX 3060 Ti 8GB, 16GB DDR4, 1TB NVMe SSD',
        description: 'Kompletní sestava B550 Seasonic 650W.',
        priceCzk: 17500,
        location: 'Praha, 110 00'
      },
      pcWl,
      { currentYear: 2026 }
    );
    assert.equal(isFaktCheapDeal(priceyPc, pcWl).accepted, false);

    const standaloneCpu = evaluateListing(
      {
        title: 'Intel Core i5-13600KF – 14 jader, 20 vláken, LGA 1700',
        description: 'Výkonný procesor vhodný do herního PC.',
        priceCzk: 3500,
        location: 'Praha 9, 190 00'
      },
      pcWl,
      { currentYear: 2026 }
    );
    assert.equal(standaloneCpu.filteredOut, true);

    const motoWl = { mode: 'moto_cross', countryFilter: 'CZ', homePostalCode: '41712', onlyCheap: true };
    const czMoto = evaluateListing(
      {
        title: 'KTM EXC 300 2021 Top stav',
        description: 'Najeto 85 mth, pravidelný servis, super stav.',
        priceCzk: 85000,
        location: 'Teplice, 415 01',
        url: 'https://motorky.bazos.cz/inzerat/999001/ktm.php'
      },
      motoWl,
      { currentYear: 2026 }
    );
    assert.equal(czMoto.filteredOut, false);
    assert.equal(czMoto.country, 'CZ');
    assert.ok(Number.isFinite(czMoto.distanceKm) && czMoto.distanceKm <= 20);
    assert.equal(isFaktCheapDeal(czMoto, motoWl).accepted, true);

    const skMoto = evaluateListing(
      {
        title: 'KTM EXC 300 2021',
        description: 'Top stav, 80 mth.',
        priceCzk: 75000,
        location: 'Bratislava, SK',
        url: 'https://motocykle.bazos.sk/inzerat/123/ktm.php'
      },
      motoWl,
      { currentYear: 2026 }
    );
    assert.equal(skMoto.filteredOut, true);
    assert.equal(skMoto.country, 'SK/EU');

    const nonRunningMoto = evaluateListing(
      {
        title: 'KTM SX-F 250 2021 zadřený motor',
        description: 'Motor ko, nepojízdná motorka.',
        priceCzk: 45000,
        location: 'Praha, 110 00'
      },
      motoWl,
      { currentYear: 2026 }
    );
    assert.equal(isFaktCheapDeal(nonRunningMoto, motoWl).accepted, false);

    const fantic = evaluateListing(
      {
        title: 'Fantic XX 125 2022',
        description: 'Najeto 75 mth, hezký stav.',
        priceCzk: 79000,
        location: 'Ústí nad Labem, 400 01'
      },
      motoWl,
      { currentYear: 2026 }
    );
    assert.equal(fantic.filteredOut, false);
    assert.equal(fantic.brand, 'Fantic');
    assert.equal(fantic.modelLine, 'XX');
    assert.equal(fantic.displacementCc, 125);
    assert.ok(Number.isFinite(fantic.distanceKm) && fantic.distanceKm <= 30);
  });

  it('analyzuje stáří inzerátu (smlouvání po týdnech vs. červená vlajka u půlročního mega cheap) a isOtherCheapDeal', () => {
    const nowMs = Date.UTC(2026, 11, 25, 18, 0, 0);
    const motoWl = { mode: 'moto_cross', countryFilter: 'CZ', onlyCheap: true };

    // Běžná dobrá motorka visí 32 dní -> jde smlouvat
    const staleNormal = evaluateListing(
      {
        title: 'KTM SX-F 250 2021',
        description: 'Najeto 110 mth, běžné kosmetické oděrky.',
        priceCzk: 99000,
        postedDateText: '23.11.2026',
        location: 'Praha, 110 00'
      },
      motoWl,
      { currentYear: 2026, nowMs }
    );
    assert.equal(staleNormal.listingAge.status, 'negotiable');
    assert.equal(staleNormal.listingAge.isNegotiable, true);
    assert.equal(staleNormal.listingAge.isStaleMegaRedFlag, false);
    assert.ok(staleNormal.listingAge.suggestedOfferCzk < 99000);
    assert.equal(isOtherCheapDeal(staleNormal, motoWl).accepted, true);

    // Mega cheap motorka visí půl roku (185 dní) -> červená vlajka & penalizace skóre
    const zombieMega = evaluateListing(
      {
        title: 'KTM EXC 300 2022',
        description: 'Super cena.',
        priceCzk: 79000,
        postedDateText: '23.06.2026',
        location: 'Brno, 602 00'
      },
      motoWl,
      { currentYear: 2026, nowMs }
    );
    assert.equal(zombieMega.listingAge.isMegaCheap, true);
    assert.equal(zombieMega.listingAge.isStaleMegaRedFlag, true);
    assert.equal(zombieMega.listingAge.status, 'stale_mega_redflag');
    assert.ok(zombieMega.listingAge.scoreDelta <= -15);
    assert.match(zombieMega.listingAge.note, /POZOR|Proč/i);

    // Relativní text z FB Marketplace ("před půl rokem")
    const fbRel = analyzeListingAge(
      { title: 'Herní PC', description: 'Zveřejněno před půl rokem, ihned k odběru.' },
      { buyPriceCzk: 6500, discountPct: 35, quickSaleProfitCzk: 2500, roiPct: 40 },
      nowMs
    );
    assert.equal(fbRel.ageDays, 180);
    assert.equal(fbRel.isStaleMegaRedFlag, true);
  });

  it('striktně vyřadí motorky nad limit 100 000 Kč a inzerát < 20 dní pod prodá se hned nijak nepenalizuje', () => {
    const nowMs = Date.UTC(2026, 11, 25, 18, 0, 0);
    const motoWl = { mode: 'moto_cross', countryFilter: 'CZ', onlyCheap: true, maxPriceCzk: 100000, minPriceCzk: 35000 };

    const overCapDirect = evaluateListing(
      {
        title: 'KTM SX-F 450 2023',
        description: 'Top stav, 65 mth, Praha.',
        priceCzk: 104999,
        location: 'Praha, 110 00'
      },
      motoWl,
      { currentYear: 2026, nowMs }
    );
    assert.equal(overCapDirect.filteredOut, true);
    assert.match(overCapDirect.filterReason || '', /100/);

    const overCapFromText = evaluateListing(
      {
        title: 'Husqvarna FC 450 2022',
        description: 'Najeto 80 mth, cena pevná 107 000 Kč, Brno.',
        priceCzk: null,
        location: 'Brno, 602 00'
      },
      motoWl,
      { currentYear: 2026, nowMs }
    );
    assert.equal(overCapFromText.filteredOut, true);

    // Motorka za 82 000 Kč (pod prodá se hned) a v inzerci jen 10 dní (< 20 dní) i s vyšším počtem zobrazení (TOP): nesmí dostat red flag ani -8 bodů
    const under20Days = evaluateListing(
      {
        title: 'KTM EXC 300 2022',
        description: 'Plně funkční, najeto 95 mth.',
        priceCzk: 82000,
        postedDateText: '15.12.2026',
        viewsCount: 480,
        location: 'Teplice, 415 01'
      },
      motoWl,
      { currentYear: 2026, nowMs }
    );
    assert.equal(under20Days.filteredOut, false);
    assert.equal(under20Days.listingAge.ageDays, 10);
    assert.equal(under20Days.listingAge.isStaleMegaRedFlag, false);
    assert.equal(under20Days.listingAge.scoreDelta, 0);
    assert.doesNotMatch(under20Days.listingAge.note || '', /Proč/i);

    const pcRes = evaluatePcFlip(
      {
        title: 'Herní PC Ryzen 5 5600 / RTX 3060 Ti',
        description: '16GB DDR4, 1TB NVMe SSD, B550, 650W',
        priceCzk: 9500
      },
      { currentYear: 2026 }
    );
    assert.match(pcRes.summaryReason, /prodá se hned/i);
    assert.doesNotMatch(pcRes.summaryReason, /trh \+/i);
  });

  it('vypočítá sezónní prodej v zimě vs. na jaře pro motorky, PC i AI přepis', () => {
    const winterMs = Date.UTC(2026, 11, 26, 12, 0, 0);
    const springMs = Date.UTC(2026, 3, 15, 12, 0, 0);

    const motoWinter = evaluateMotoCross(
      {
        title: 'KTM EXC 300 2021',
        description: 'Najeto 95 mth, pěkný stav.',
        priceCzk: 89000
      },
      { currentYear: 2026, nowMs: winterMs }
    );
    assert.ok(motoWinter.seasonalPricing);
    assert.ok(motoWinter.seasonalPricing.springPriceCzk > motoWinter.seasonalPricing.winterPriceCzk);
    assert.ok(motoWinter.seasonalPricing.winterVsSpringDiffPct >= 15);
    assert.equal(
      motoWinter.seasonalPricing.springProfitCzk,
      motoWinter.seasonalPricing.springPriceCzk - 89000
    );

    const motoInSpring = evaluateListing(
      {
        title: 'KTM EXC 300 2021',
        description: 'Najeto 95 mth.',
        priceCzk: 99000,
        location: 'Teplice, 415 01'
      },
      { mode: 'moto_cross', countryFilter: 'CZ' },
      { currentYear: 2026, nowMs: springMs }
    );
    assert.equal(motoInSpring.seasonalPricing.currentSeason, 'spring');
    assert.ok(motoInSpring.seasonalPricing.winterPriceCzk < motoInSpring.seasonalPricing.springPriceCzk);

    const pcSeasonal = computeSeasonalPricing({
      mode: 'pc_flip',
      baseMarketCzk: 15000,
      buyPriceCzk: 12000,
      title: 'Herní PC RTX 3070',
      nowMs: winterMs
    });
    assert.ok(pcSeasonal.winterPriceCzk > pcSeasonal.springPriceCzk);
    assert.equal(pcSeasonal.winterProfitCzk, pcSeasonal.winterPriceCzk - 12000);

    const aiMerged = mergeSeasonalAiEstimate(
      motoWinter.seasonalPricing,
      92000,
      115000,
      'Na jaře bývá poptávka po 2T enduru nejvyšší.',
      89000,
      'gemini'
    );
    assert.equal(aiMerged.provider, 'gemini');
    assert.equal(aiMerged.winterPriceCzk, 92000);
    assert.equal(aiMerged.springPriceCzk, 115000);
    assert.equal(aiMerged.winterVsSpringDiffCzk, 23000);
    assert.equal(aiMerged.springProfitCzk, 26000);
  });

  it('vyřadí kola/supermoto díly, vyloučí jedinou motorku proti sobě, rozšíří podobné ročníky a určí obtížnost prodeje', () => {
    const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);
    const springMs = Date.UTC(2026, 3, 15, 12, 0, 0);

    // 1) "Originál KTM SMC R 690 kola" musí být vyřazeno jako díly/supermoto
    const smcWheels = evaluateListing(
      {
        title: 'Originál KTM SMC R 690 kola',
        description: 'Prodám sadu originálních kol z KTM 690 SMC-R.',
        priceCzk: 26000,
        location: 'Praha, 110 00'
      },
      { mode: 'moto_cross', countryFilter: 'CZ' },
      { currentYear: 2026, nowMs }
    );
    assert.equal(smcWheels.filteredOut, true);

    // 2) Pokud je na trhu jediná motorka (ona sama v prebuilt indexu), nesmí vrátit medián z 1 stejného
    const singleMotoIndex = {
      motoEntries: [
        {
          id: 'bazos:999888',
          title: 'Fantic XEF 125 2020',
          priceCzk: 52000,
          brand: 'Fantic',
          modelLine: 'XEF',
          bikeType: 'enduro',
          displacementCc: 125,
          year: 2020,
          url: 'https://motorky.bazos.cz/inzerat/999888/fantic.php'
        }
      ],
      moto: {
        'Fantic|XEF|125': { compsCount: 1, medianCzk: 52000, minCzk: 52000, maxCzk: 52000, samples: [] }
      }
    };
    const lonelyMoto = evaluateListing(
      {
        id: 'manual:1',
        title: 'Fantic XEF 125 2020',
        description: 'Najeto 80 mth.',
        priceCzk: 52000,
        url: 'https://motorky.bazos.cz/inzerat/999888/fantic.php',
        location: 'Teplice, 415 01'
      },
      { mode: 'moto_cross', countryFilter: 'CZ' },
      { currentYear: 2026, nowMs, compIndex: singleMotoIndex }
    );
    assert.equal(lonelyMoto.filteredOut, false);
    assert.equal(lonelyMoto.marketComps, null);

    // 3) Chybí přesný model v daném ročníku -> rozšíří na podobné modely stejné třídy a ročníku ±2 roky
    const peerPoolIndex = {
      motoEntries: [
        { id: 'c1', title: 'KTM SX-F 250 2021', priceCzk: 105000, brand: 'KTM', modelLine: 'SX-F', bikeType: 'mx', displacementCc: 250, year: 2021, source: 'bazos' },
        { id: 'c2', title: 'Yamaha YZ 250F 2020', priceCzk: 98000, brand: 'Yamaha', modelLine: 'YZ-F', bikeType: 'mx', displacementCc: 250, year: 2020, source: 'bazos' },
        { id: 'c3', title: 'Honda CRF 250 2022', priceCzk: 112000, brand: 'Honda', modelLine: 'CRF', bikeType: 'mx', displacementCc: 250, year: 2022, source: 'sbazar' },
        // Motorka úplně jiného roku (2006) se do 2021 přimíchat nesmí!
        { id: 'c_old', title: 'Kawasaki KX 250F 2006', priceCzk: 46000, brand: 'Kawasaki', modelLine: 'KX-F', bikeType: 'mx', displacementCc: 250, year: 2006, source: 'bazos' }
      ]
    };
    const peerMatched = evaluateListing(
      {
        title: 'Husqvarna FC 250 2021',
        description: 'Najeto 65 mth, pěkný stav.',
        priceCzk: 96000,
        location: 'Teplice, 415 01'
      },
      { mode: 'moto_cross', countryFilter: 'CZ' },
      { currentYear: 2026, nowMs: springMs, compIndex: peerPoolIndex }
    );
    assert.equal(peerMatched.marketComps.matchTier, 'peer_class_year');
    assert.equal(peerMatched.marketComps.compsCount, 3);
    assert.ok(!peerMatched.marketComps.samples.some((s) => s.year === 2006));
    assert.ok(peerMatched.resaleLiquidity);
    assert.equal(peerMatched.resaleLiquidity.level, 'easy');

    // 4) Nepojízdná / starý veterán musí mít Těžký prodej
    const brokenMoto = evaluateListing(
      {
        title: 'Suzuki RM 125 1998 zadřený motor',
        description: 'Motor ko, nepojízdná, prasklý válec.',
        priceCzk: 35000,
        location: 'Praha, 110 00'
      },
      { mode: 'moto_cross', countryFilter: 'CZ' },
      { currentYear: 2026, nowMs }
    );
    assert.equal(brokenMoto.resaleLiquidity.level, 'hard');
    assert.match(brokenMoto.resaleLiquidity.badgeLabel, /Těžký prodej/);

    // 5) Starší model (2006) nesmí padat na dno 35 000 Kč a srovná se i s o hodně novějšími/staršími ročníky (wide_years_any_age)
    const wideYearsIndex = {
      motoEntries: [
        { id: 'w1', title: 'KTM SX 125 2021', priceCzk: 102000, brand: 'KTM', modelLine: 'SX', bikeType: 'mx', displacementCc: 125, year: 2021, source: 'bazos' },
        { id: 'w2', title: 'KTM SX 125 2022', priceCzk: 108000, brand: 'KTM', modelLine: 'SX', bikeType: 'mx', displacementCc: 125, year: 2022, source: 'sbazar' },
        { id: 'w3', title: 'KTM SX 125 2019', priceCzk: 89000, brand: 'KTM', modelLine: 'SX', bikeType: 'mx', displacementCc: 125, year: 2019, source: 'bazos' }
      ]
    };
    const oldKtm = evaluateListing(
      {
        isManual: true,
        title: 'KTM SX 125 2006',
        description: 'Pojízdná crosska, dobrý stav.',
        priceCzk: 46000,
        location: 'Ruční vstup'
      },
      { mode: 'moto_cross', countryFilter: 'CZ' },
      { currentYear: 2026, nowMs, compIndex: wideYearsIndex }
    );
    assert.equal(oldKtm.filteredOut, false);
    assert.ok(oldKtm.marketAvgCzk >= 45000, `KTM SX 125 2006 nesmí padat na 35 000 Kč (bylo ${oldKtm.marketAvgCzk})`);
    assert.equal(oldKtm.marketComps.matchTier, 'wide_years_any_age');
    assert.equal(oldKtm.marketComps.compsCount, 3);
    assert.ok(oldKtm.marketComps.samples.some((s) => Number.isFinite(s.rawPriceCzk) && s.rawPriceCzk > s.priceCzk));

    // 6) Ruční zadání pouze značky + kubatury ("KTM 250 2012") a oprava pomlčkových modelů ("Suzuki RM-Z 250 2009")
    const brandCcOnly = evaluateListing(
      {
        isManual: true,
        title: 'KTM 250 2012',
        description: 'Dobře jede, po výměně oleje.',
        priceCzk: 68000,
        location: 'Ruční vstup'
      },
      { mode: 'moto_cross', countryFilter: 'CZ' },
      { currentYear: 2026, nowMs }
    );
    assert.equal(brandCcOnly.filteredOut, false);
    assert.equal(brandCcOnly.brand, 'KTM');
    assert.equal(brandCcOnly.displacementCc, 250);
    assert.equal(brandCcOnly.year, 2012);
    assert.ok(brandCcOnly.marketAvgCzk >= 55000);

    const rmzSpecs = extractMotoSpecs('Suzuki RM-Z 250 2009');
    assert.equal(rmzSpecs.brand, 'Suzuki');
    assert.equal(rmzSpecs.modelLine, 'RM-Z');
    assert.equal(rmzSpecs.displacementCc, 250);
    assert.equal(rmzSpecs.year, 2009);
  });

  it('nehlásí nereálný zisk „prodá se hned“ u motorky co visí měsíc a zachová fotky v marketComps samples', () => {
    const nowMs = Date.UTC(2026, 11, 30, 12, 0, 0);
    const compIndex = buildMarketCompIndex([
      {
        id: 'bazos:101',
        title: 'KTM SX 125 2016',
        description: 'Top stav.',
        priceCzk: 89000,
        source: 'bazos',
        imageUrl: 'https://www.bazos.cz/img/1/101/test101.jpg',
        url: 'https://motorky.bazos.cz/inzerat/101/ktm-sx-125.php'
      },
      {
        id: 'bazos:102',
        title: 'KTM SX 125 2016',
        description: 'Po servisu.',
        priceCzk: 93000,
        source: 'bazos',
        imageUrl: 'https://www.bazos.cz/img/1/102/test102.jpg',
        url: 'https://motorky.bazos.cz/inzerat/102/ktm-sx-125.php'
      }
    ]);

    const monthOldMoto = evaluateListing(
      {
        id: 'bazos:999',
        title: 'KTM SX 125 2016',
        description: 'Pojízdná.',
        priceCzk: 52000,
        postedDateText: '28.11.2026',
        location: 'Teplice, 415 01'
      },
      { mode: 'moto_cross', countryFilter: 'CZ' },
      { currentYear: 2026, nowMs, compIndex }
    );

    assert.equal(monthOldMoto.staleQuickSaleCapped, true);
    assert.equal(monthOldMoto.quickSaleSavingsCzk, 0);
    assert.ok(monthOldMoto.quickSalePriceCzk <= 52000);
    assert.match(monthOldMoto.summaryReason, /visí/i);
    assert.ok(monthOldMoto.marketComps?.samples?.some((s) => s.imageUrl && s.imageUrl.includes('test101.jpg')));
  });
});
