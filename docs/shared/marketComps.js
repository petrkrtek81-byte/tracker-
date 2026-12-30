/**
 * Sdílený modul pro klasifikaci produktů, párování ostatních stejných inzerátů
 * a výpočet konzervativní 100% prodejní ceny (-20 % likviditní sleva).
 * Čistý ESM bez Node závislostí -> běží v scanneru i offline v PWA.
 */

import { GPU_CATALOG, MONITOR_CATALOG } from './catalog.js';
import { isSoldOrUnavailable, isWtbListing, normalizeText, stripTagSpam } from './filters.js';

export const QUICK_SALE_DISCOUNT_RATIO = 0.80; // -20 % oproti běžnému mediánu trhu

/**
 * Realistický koeficient hodnoty cross/enduro motorky podle roku výroby (kotva 2024 = 1.0).
 * Křivka má 2 fáze: novější stroje ztrácejí rychleji (~6,5 %/rok), starší ročníky (>8 let) pozvolněji (~2,8 %/rok),
 * aby starší 2T/4T stroje (např. 2005–2012) nepadaly nereálně na spodní hranici 35 000 Kč.
 */
export function getMotoYearValueFactor(year, anchorYear = 2024) {
  const y = Number(year);
  if (!Number.isFinite(y) || y < 1970 || y > 2030) return 1;
  const yearsOld = anchorYear - y;
  if (yearsOld <= 0) {
    return Math.pow(1.045, Math.min(4, Math.abs(yearsOld)));
  }
  const recentYears = Math.min(yearsOld, 8);
  const olderYears = Math.min(Math.max(0, yearsOld - 8), 20);
  return Math.pow(0.935, recentYears) * Math.pow(0.972, olderYears);
}

export function roundToStep(value, step = 100) {
  if (!Number.isFinite(value)) return null;
  return Math.max(step, Math.round(value / step) * step);
}

export function computeQuickSalePrice(marketPriceCzk, step = 100) {
  if (!Number.isFinite(marketPriceCzk) || marketPriceCzk <= 0) return null;
  return roundToStep(marketPriceCzk * QUICK_SALE_DISCOUNT_RATIO, step);
}

/**
 * Spočítá očištěnou statistiku srovnatelných cen (IQR filtr odlehlých extrémů + medián + -20 % rychlý prodej).
 */
export function computeCompStats(items = [], options = {}) {
  const step = options.step || 100;
  const excludeId = options.excludeId || null;
  const seen = new Set();

  const valid = [];
  for (const item of items) {
    if (!item || !Number.isFinite(item.priceCzk) || item.priceCzk <= 0) continue;
    if (excludeId && item.id === excludeId) continue;
    const dedupKey = item.id || `${item.source || 'src'}:${item.title}:${item.priceCzk}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    valid.push(item);
  }

  if (valid.length === 0) return null;

  const sorted = [...valid].sort((a, b) => a.priceCzk - b.priceCzk);

  // Odstraň extrémní úlety (např. překlep ceny, "100 Kč záloha" nebo nereálné pálky) pomocí IQR plotu
  let cleaned = sorted;
  if (sorted.length >= 6) {
    const q1 = sorted[Math.floor((sorted.length - 1) * 0.25)].priceCzk;
    const q3 = sorted[Math.floor((sorted.length - 1) * 0.75)].priceCzk;
    const iqr = Math.max(500, q3 - q1);
    const lowFence = Math.max(100, q1 - iqr * 1.25);
    const highFence = q3 + iqr * 1.25;
    const trimmed = sorted.filter((x) => x.priceCzk >= lowFence && x.priceCzk <= highFence);
    if (trimmed.length >= 3) {
      cleaned = trimmed;
    }
  }

  const prices = cleaned.map((x) => x.priceCzk);
  const midIdx = Math.floor(prices.length / 2);
  const rawMedian = prices.length % 2 === 1
    ? prices[midIdx]
    : (prices[midIdx - 1] + prices[midIdx]) / 2;

  // Mírně konzervativní vážený střed (mezi P45 a P50), aby nastřelené ceny netahaly střed nahoru
  const p45 = prices[Math.floor((prices.length - 1) * 0.45)];
  const p25 = prices[Math.floor((prices.length - 1) * 0.25)];
  const marketMedianCzk = roundToStep((rawMedian * 0.65) + (p45 * 0.35), step);
  const quickSalePriceCzk = computeQuickSalePrice(marketMedianCzk, step);

  // Vyber reprezentativní ukázku okolních inzerátů kolem tržního středu pro zobrazení v detailu
  const midSampleStart = Math.max(0, Math.floor(cleaned.length / 2) - 2);
  const samples = [
    cleaned[0],
    ...cleaned.slice(midSampleStart, midSampleStart + 3),
    cleaned[cleaned.length - 1]
  ]
    .filter(Boolean)
    .filter((item, idx, arr) => arr.findIndex((x) => (x.url || x.title) === (item.url || item.title) && x.priceCzk === item.priceCzk) === idx)
    .slice(0, 5)
    .map((x) => ({
      title: x.title,
      priceCzk: Math.round(x.priceCzk),
      ...(Number.isFinite(x.rawPriceCzk) && Math.round(x.rawPriceCzk) !== Math.round(x.priceCzk)
        ? { rawPriceCzk: Math.round(x.rawPriceCzk) }
        : {}),
      source: x.source || 'bazos',
      url: x.url || null,
      imageUrl: x.imageUrl || null,
      year: x.year || null,
      mth: x.mth || null
    }));

  const sourceCounts = {};
  for (const c of cleaned) {
    const src = c.source || 'bazos';
    sourceCounts[src] = (sourceCounts[src] || 0) + 1;
  }

  return {
    compsCount: cleaned.length,
    rawCount: valid.length,
    medianCzk: marketMedianCzk,
    p25Czk: roundToStep(p25, step),
    minCzk: Math.round(prices[0]),
    maxCzk: Math.round(prices[prices.length - 1]),
    quickSalePriceCzk,
    discountPolicyPct: 20,
    sourceCounts,
    samples
  };
}

/**
 * Odstraní z textu porovnávací formulace typu "(podobná RTX 3060)" nebo "výkonem jako RTX 4060".
 */
export function stripComparisonFluff(text = '') {
  return stripTagSpam(text)
    .replace(/\(\s*(?:podobn[áaéeý]|jako|v[yý]kon(?:em)?\s+jako|srovnateln|ekvivalent|alternativ|lep[sš][ií]\s+ne[zž]|siln[eě]j[sš][ií]\s+ne[zž])[^)\n]{0,70}\)/gi, ' ')
    .replace(/\[\s*(?:podobn[áaéeý]|jako|v[yý]kon(?:em)?\s+jako|srovnateln|ekvivalent|alternativ)[^\]\n]{0,70}\]/gi, ' ')
    .replace(/\b(?:podobn[áaéeý]|v[yý]kon(?:em)?\s+(?:stejn[yý]\s+)?jako|srovnateln[áaéeý]\s+s|ekvivalent(?:em)?\s+(?:karty|gpu)?)\s+[^\n,;.)\]]{0,45}/gi, ' ')
    .trim();
}

/**
 * Rozezná typ monitoru (úhlopříčka, OLED vs LCD, rozlišení, Hz, případně přesný SKU kód).
 */
export function classifyMonitor(title = '', description = '') {
  const titleClean = String(title || '').trim();
  const titleNorm = normalizeText(titleClean);
  const fullClean = `${titleClean}\n${stripTagSpam(description)}`;
  const fullNorm = normalizeText(fullClean);

  if (/\b(?:herni\s*pc|pc\s*sestava|stolni\s*pocitac|steam\s*deck|nintendo\s*switch|televiz|smart\s*tv|\btv\s*\d{2}\b|notebook|macbook|drzak|rameno|stojan|hodinky|watch|playstation|xbox)\b/.test(titleNorm)) {
    return null;
  }

  const isMonitor = /\b(?:monitor|display|displej|ultragear|odyssey|alienware|zowie|proart|evnia)\b/.test(titleNorm) ||
    (/\b(?:qd[\s\-]?oled|woled|oled)\b/.test(titleNorm) && /\b(?:27|32|34|38|42|45|48|49|qhd|4k|hz|gaming|herni)\b/.test(fullNorm));

  if (!isMonitor) return null;

  const isOled = /\b(?:oled|qd[\s\-]?oled|woled)\b/i.test(fullNorm) &&
    !/\b(?:prechod\s+na\s+oled|vymena\s+za\s+oled|neni\s+oled)\b/.test(fullNorm);

  const sizeMatch = fullClean.match(/\b(23\.8|24\.5|24|25|27|28|29|31\.5|32|34|38|42|45|47\.5|48|49)\s*(?:"|″|''|palc[ůu]?)/i) ||
    fullClean.match(/\b(?:monitor|odyssey|oled|qd-oled|qhd|uhd)\b[^\n]{0,25}\b(24|25|27|32|34|42|45|49)\b/i);
  const sizeInches = sizeMatch ? Number.parseFloat(sizeMatch[1]) : null;

  const is4k = /\b(?:4k|uhd|3840\s*[x×]\s*2160|2160p|32[12]urx|fo32u|32m2n8800|s32fg810|ls32fg810|pg42uq|pg48uq|328e1ca)\b/i.test(fullClean);
  const isUltrawide = (sizeInches && sizeInches >= 34 && sizeInches !== 42 && sizeInches !== 47.5 && sizeInches !== 48) ||
    /\b(?:3440\s*[x×]\s*1440|5120\s*[x×]\s*1440|uwqhd|21:9|32:9|aw3423|aw3425|341cqp|491cqp|g85sd|s34dg|g93sc|45gs95)\b/i.test(fullClean);
  const isQhd = /\b(?:qhd|wqhd|1440p|2560\s*[x×]\s*1440|xg27aq|fo27q|27gs95|mo27q|g61sd|273qp|274qf|aw2723|q27g)\b/i.test(fullClean);

  const hzMatch = fullClean.match(/\b(60|75|100|120|144|160|165|170|175|180|240|280|360|380|480)\s*hz\b/i);
  const refreshHz = hzMatch ? Number.parseInt(hzMatch[1], 10) : null;

  // Extrahuj konkrétní modelový kód (např. AW3423DWF, XL2546K, XG27AQDMG, FO32U2P)
  const skuMatch = fullClean.toUpperCase().match(/\b([A-Z]{1,4}\d{2,4}[A-Z]{1,6}(?:-[A-Z0-9]+)?|\d{3}[A-Z]{2,4}X?)\b/);
  const modelSku = skuMatch && skuMatch[1].length >= 5 && !/^(?:1440P|2160P|1080P|DDR\d|RTX\d|GTX\d|HDMI\d|USB\d|WIN11)$/i.test(skuMatch[1])
    ? skuMatch[1]
    : null;

  let tierId = 'lcd-fhd-office';
  if (isOled) {
    if (sizeInches && sizeInches >= 42) tierId = 'oled-42-plus';
    else if (is4k || (sizeInches && sizeInches >= 31 && !isUltrawide)) tierId = 'oled-32-4k';
    else if (isUltrawide || (sizeInches && sizeInches >= 34)) tierId = 'oled-34-uw';
    else tierId = 'oled-27-qhd';
  } else {
    if (is4k && refreshHz && refreshHz >= 120) tierId = 'lcd-27-32-4k-high';
    else if (isUltrawide) tierId = 'lcd-34-uw';
    else if (refreshHz && refreshHz >= 220) tierId = 'lcd-240plus';
    else if (is4k) tierId = 'lcd-basic-4k';
    else if (isQhd || (sizeInches && sizeInches >= 27 && refreshHz && refreshHz >= 120)) tierId = 'lcd-27-qhd';
    else tierId = 'lcd-fhd-office';
  }

  const entry = MONITOR_CATALOG.find((m) => m.id === tierId) || MONITOR_CATALOG[MONITOR_CATALOG.length - 1];
  return {
    type: 'monitor',
    tierId: entry.id,
    label: entry.name,
    modelSku,
    sizeInches,
    refreshHz,
    isOled,
    catalogCzk: entry.usedCzk
  };
}

/**
 * Určí produktový typ a klíč pro srovnání s ostatními inzeráty v režimu `general`.
 */
export function classifyGeneralSubject(listing) {
  const title = String(listing?.title || '').trim();
  const titleClean = stripComparisonFluff(title);
  const fullClean = stripComparisonFluff(`${title}\n${listing?.description || ''}`);
  const titleNorm = normalizeText(titleClean);

  if (isWtbListing(title, listing?.description) || isSoldOrUnavailable(title)) {
    return null;
  }
  if (/\b(?:prazdna\s+krabice|jen\s+krabice|drzak|rameno|stojan|vodni\s+blok|waterblock)\b/.test(titleNorm)) {
    return null;
  }

  // 1) Monitor
  const mon = classifyMonitor(title, listing?.description || '');
  if (mon) return mon;

  // 2) Samostatná GPU (nesmí jít o celé PC ani zdroj ani notebook)
  const looksLikePc = /\b(?:herni\s*pc|stolni\s*pc|pc\s*sestava|pocitacov[aá]\s*sestava|notebook|laptop|zdroj\b|psu\b|seasonic\s+\d{3,4}|simracing)\b/.test(titleNorm) ||
    /^(?:prod[aá]m\s+)?(?:nov[yý]\s+(?:itx|amd|her)|pc\b|hern[ií]\s+pc|po[cč][ií]ta[cč]\b|itx\b)/.test(titleNorm) ||
    /\b(?:ryzen|r[3579]\s*\d{4}[a-z0-9]*|core\s*i[3579]|i[3579][\s\-]*\d{4,5}[a-z]*|intel\s*ultra|ultra\s*\d+)\b/.test(titleNorm) ||
    (/\b(?:ddr[45]|b[4568]50|z[5678]90|x[68]70|a[56]20)\b/.test(titleNorm) && /\b(?:ssd|nvme|ram|tb|\d{2,3}\s*gb)\b/.test(titleNorm));

  if (!looksLikePc) {
    for (const gpu of GPU_CATALOG) {
      if (gpu.regex.test(titleClean) || gpu.regex.test(fullClean.slice(0, 260))) {
        return {
          type: 'gpu',
          gpuId: gpu.id,
          label: gpu.name,
          catalogCzk: gpu.usedCzk
        };
      }
    }
  }

  // 3) Obecný produkt dle klíčových tokenů v titulku
  const stopWords = new Set([
    'prodam', 'nabizim', 'novy', 'nova', 'nove', 'pouzity', 'top', 'stav', 'zaruka', 'vymena',
    'sleva', 'herni', 'levne', 'super', 'cena', 'komplet', 'origo', 'original', 'cist', 'popis',
    'jako', 'velmi', 'pekny', 'dobry', 'pro', 'bez', 'vcetne', 'baleni', 'krabice'
  ]);
  const tokens = titleNorm
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !stopWords.has(t) && !/^\d+$/.test(t));

  return {
    type: 'generic',
    tokens: tokens.slice(0, 6),
    label: title.slice(0, 60)
  };
}

function getMotoDisplacementClass(cc) {
  if (!Number.isFinite(cc)) return null;
  if (cc <= 85) return 'junior';
  if (cc <= 150) return '125_150';
  if (cc <= 250) return '250';
  if (cc <= 350) return '300_350';
  return '450_plus';
}

function isSelfMotoCandidate(candidate, listingId, listingContext) {
  if (!candidate) return true;
  if (listingId && candidate.id && candidate.id === listingId) return true;
  if (listingContext?.url && listingContext.url !== '#' && candidate.url && candidate.url === listingContext.url) {
    return true;
  }
  if (listingContext?.title && Number.isFinite(listingContext?.buyPriceCzk)) {
    const tA = normalizeText(candidate.title || '');
    const tB = normalizeText(listingContext.title || '');
    if (tA && tB && (tA === tB || tA.includes(tB) || tB.includes(tA))) {
      if (Math.abs((candidate.priceCzk || 0) - listingContext.buyPriceCzk) <= Math.max(1500, listingContext.buyPriceCzk * 0.03)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Vyhodnotí shodu ostatních srovnatelných inzerátů proti konkrétní motorce:
 * 1) Vyloučí sebe sama (aby jediný inzerát nesrovnával sám se sebou),
 * 2) Hledá přesný model+objem v ±2 letech, pak ±4 letech s přepočtem ceny za rok,
 * 3) Pokud je kusů málo (<3), rozšíří na srovnatelné modely stejné kategorie a ročníku (±2–3 roky).
 */
export function lookupMarketCompsForMoto(specs, listingId, compPool = [], prebuiltIndex = null, listingContext = null) {
  if (!specs?.brand) return null;

  const targetYear = specs.year;
  const isAustrianTop = (b) => b === 'KTM' || b === 'Husqvarna';

  const adjustYearAndBrand = (list, { includeBrandScale = false, allowWideScaling = false } = {}) => {
    const targetFactor = targetYear ? getMotoYearValueFactor(targetYear) : 1;
    return list.map((c) => {
      let mult = 1;
      if (targetYear && Number.isFinite(c.year) && c.year !== targetYear) {
        const compFactor = getMotoYearValueFactor(c.year);
        const rawRatio = targetFactor / Math.max(0.15, compFactor);
        const minRatio = allowWideScaling ? 0.38 : 0.72;
        const maxRatio = allowWideScaling ? 2.35 : 1.38;
        mult *= Math.max(minRatio, Math.min(maxRatio, rawRatio));
      }
      if (includeBrandScale && c.brand) {
        if (isAustrianTop(specs.brand) && !isAustrianTop(c.brand)) mult *= 1.05;
        else if (!isAustrianTop(specs.brand) && isAustrianTop(c.brand)) mult *= 0.95;
      }
      if (Math.abs(mult - 1) < 0.005) return c;
      return {
        ...c,
        rawPriceCzk: c.rawPriceCzk ?? c.priceCzk,
        priceCzk: Math.round((c.priceCzk * mult) / 500) * 500
      };
    });
  };

  // Sestav kandidáty z prebuilt motoEntries (PWA offline) nebo z compPool (backend / testy)
  let rawEntries = [];
  if (Array.isArray(prebuiltIndex?.motoEntries) && prebuiltIndex.motoEntries.length > 0) {
    rawEntries = prebuiltIndex.motoEntries;
  } else if (Array.isArray(compPool) && compPool.length > 0) {
    rawEntries = compPool;
  }

  if (rawEntries.length > 0) {
    const pool = rawEntries.filter((c) => {
      if (!c || (c.mode && c.mode !== 'moto_cross')) return false;
      if (!Number.isFinite(c.priceCzk) || c.priceCzk < 18000 || c.isNonRunning) return false;
      if (isSelfMotoCandidate(c, listingId, listingContext)) return false;
      return true;
    });

    const exactModelPool = pool.filter((c) => {
      if (c.brand !== specs.brand) return false;
      if (specs.modelLine && c.modelLine && c.modelLine !== specs.modelLine) return false;
      if (specs.displacementCc && c.displacementCc !== specs.displacementCc) return false;
      return true;
    });

    const targetClass = getMotoDisplacementClass(specs.displacementCc);
    const typeLabel = specs.bikeType === 'enduro' ? 'enduro' : 'cross';

    if (targetYear) {
      // Krok 1: Stejný model + kubatura v rozpětí ±2 roky
      const exactTight = exactModelPool.filter((c) => Number.isFinite(c.year) && Math.abs(c.year - targetYear) <= 2);
      if (exactTight.length >= 3) {
        const stats = computeCompStats(adjustYearAndBrand(exactTight), { excludeId: listingId, step: 500 });
        if (stats && stats.compsCount >= 3) {
          return {
            ...stats,
            matchTier: 'exact_year',
            matchScopeLabel: `${specs.model || specs.brand} (${targetYear - 2}–${targetYear + 2})`
          };
        }
      }

      // Krok 2: Stejný model + kubatura v širším rozpětí ±4 roky s přepočtem dle ročníku
      const exactWide = exactModelPool.filter((c) => Number.isFinite(c.year) && Math.abs(c.year - targetYear) <= 4);
      if (exactWide.length >= 3) {
        const stats = computeCompStats(adjustYearAndBrand(exactWide), { excludeId: listingId, step: 500 });
        if (stats && stats.compsCount >= 3) {
          return {
            ...stats,
            matchTier: 'exact_wide_years',
            matchScopeLabel: `${specs.model || specs.brand} (podobné r.v. ${targetYear - 4}–${targetYear + 4})`
          };
        }
      }

      // Krok 3: Příbuzné stroje stejné třídy objemu & typu (cross vs enduro) v podobném ročníku (±2 až ±3 roky)
      const makePeerFilter = (yrTol) => pool.filter((c) => {
        if (!Number.isFinite(c.year) || Math.abs(c.year - targetYear) > yrTol) return false;
        if (specs.bikeType && c.bikeType && c.bikeType !== specs.bikeType) return false;
        if (targetClass && c.displacementCc && getMotoDisplacementClass(c.displacementCc) !== targetClass) return false;
        return true;
      });

      const peerTight = makePeerFilter(2);
      const peerSet = peerTight.length >= 3 ? peerTight : makePeerFilter(3);
      if (peerSet.length >= 2) {
        const yrSpan = peerSet.length >= 3 && peerTight.length >= 3 ? 2 : 3;
        const stats = computeCompStats(adjustYearAndBrand(peerSet, { includeBrandScale: true }), { excludeId: listingId, step: 500 });
        if (stats && stats.compsCount >= 2) {
          return {
            ...stats,
            matchTier: 'peer_class_year',
            matchScopeLabel: `Podobné ${specs.displacementCc ? `${specs.displacementCc}cc ` : ''}${typeLabel} (${targetYear - yrSpan}–${targetYear + yrSpan})`
          };
        }
      }

      // Krok 4: Širší srovnání napříč výrazně staršími či novějšími ročníky (s přepočtem dle věku)
      const exactAnyAge = exactModelPool
        .filter((c) => Number.isFinite(c.year))
        .sort((a, b) => Math.abs(a.year - targetYear) - Math.abs(b.year - targetYear))
        .slice(0, 12);
      if (exactAnyAge.length >= 2) {
        const stats = computeCompStats(adjustYearAndBrand(exactAnyAge, { allowWideScaling: true }), { excludeId: listingId, step: 500 });
        if (stats && stats.compsCount >= 2) {
          const years = exactAnyAge.map((c) => c.year);
          const minYr = Math.min(...years);
          const maxYr = Math.max(...years);
          return {
            ...stats,
            matchTier: 'wide_years_any_age',
            matchScopeLabel: `${specs.model || specs.brand} (přepočteno z jiných r.v. ${minYr === maxYr ? minYr : `${minYr}–${maxYr}`})`
          };
        }
      }

      const peerAnyAge = pool
        .filter((c) => {
          if (!Number.isFinite(c.year)) return false;
          if (specs.bikeType && c.bikeType && c.bikeType !== specs.bikeType) return false;
          if (targetClass && c.displacementCc && getMotoDisplacementClass(c.displacementCc) !== targetClass) return false;
          return true;
        })
        .sort((a, b) => Math.abs(a.year - targetYear) - Math.abs(b.year - targetYear))
        .slice(0, 12);
      if (peerAnyAge.length >= 2) {
        const stats = computeCompStats(adjustYearAndBrand(peerAnyAge, { includeBrandScale: true, allowWideScaling: true }), { excludeId: listingId, step: 500 });
        if (stats && stats.compsCount >= 2) {
          const years = peerAnyAge.map((c) => c.year);
          const minYr = Math.min(...years);
          const maxYr = Math.max(...years);
          return {
            ...stats,
            matchTier: 'wide_years_any_age',
            matchScopeLabel: `Podobné ${specs.displacementCc ? `${specs.displacementCc}cc ` : ''}${typeLabel} (přepočteno z jiných r.v. ${minYr === maxYr ? minYr : `${minYr}–${maxYr}`})`
          };
        }
      }

      return null;
    }

    // Bez zadaného ročníku v inzerátu dovol srovnání při >= 3 stejných strojích nebo >= 3 příbuzných strojích stejné kubatury
    if (exactModelPool.length >= 3) {
      const stats = computeCompStats(exactModelPool, { excludeId: listingId, step: 500 });
      if (stats && stats.compsCount >= 3) {
        return {
          ...stats,
          matchTier: 'model_no_year',
          matchScopeLabel: `${specs.model || specs.brand} (všechny ročníky)`
        };
      }
    }

    const peerNoYear = pool.filter((c) => {
      if (specs.bikeType && c.bikeType && c.bikeType !== specs.bikeType) return false;
      if (targetClass && c.displacementCc && getMotoDisplacementClass(c.displacementCc) !== targetClass) return false;
      return true;
    });
    if (peerNoYear.length >= 3) {
      const stats = computeCompStats(adjustYearAndBrand(peerNoYear.slice(0, 12), { includeBrandScale: true }), { excludeId: listingId, step: 500 });
      if (stats && stats.compsCount >= 3) {
        return {
          ...stats,
          matchTier: 'peer_class_year',
          matchScopeLabel: `Podobné ${specs.displacementCc ? `${specs.displacementCc}cc ` : ''}${typeLabel} (všechny ročníky)`
        };
      }
    }
    return null;
  }

  // Fallback pro historické mocky s agregáty bez motoEntries (nikdy nevracet vzorek < 3)
  if (prebuiltIndex?.moto) {
    const bucketKeyExact = specs.modelLine && specs.displacementCc
      ? `${specs.brand}|${specs.modelLine}|${specs.displacementCc}`
      : null;
    const bucketKeyLine = specs.modelLine
      ? `${specs.brand}|${specs.modelLine}`
      : specs.brand;
    const rawBucket = (bucketKeyExact && prebuiltIndex.moto[bucketKeyExact]) ||
      prebuiltIndex.moto[bucketKeyLine] ||
      prebuiltIndex.moto[specs.brand] ||
      null;
    if (rawBucket && !Array.isArray(rawBucket) && rawBucket.compsCount >= 3) {
      return {
        ...rawBucket,
        matchTier: 'summary_bucket',
        matchScopeLabel: `${specs.model || specs.brand}`
      };
    }
  }

  return null;
}

export function lookupMarketCompsForGeneral(subject, listingId, compPool = [], prebuiltIndex = null) {
  if (!subject) return null;

  if (subject.type === 'gpu') {
    const rawBucket = prebuiltIndex?.gpu?.[subject.gpuId];
    if (rawBucket && !Array.isArray(rawBucket) && rawBucket.compsCount) {
      return {
        ...rawBucket,
        matchScopeLabel: `Samostatná GPU ${subject.label}`
      };
    }
    const candidates = Array.isArray(rawBucket)
      ? rawBucket
      : compPool.filter((c) => c.subjectType === 'gpu' && c.gpuId === subject.gpuId);
    const stats = computeCompStats(candidates, { excludeId: listingId, step: 100 });
    if (!stats) return null;
    return {
      ...stats,
      matchScopeLabel: `Samostatná GPU ${subject.label}`
    };
  }

  if (subject.type === 'monitor') {
    let skuCandidates = [];
    let tierCandidates = [];
    if (prebuiltIndex?.monitor) {
      const skuBucket = subject.modelSku ? prebuiltIndex.monitor[`sku:${subject.modelSku}`] : null;
      const tierBucket = prebuiltIndex.monitor[`tier:${subject.tierId}`] || null;
      if (skuBucket && !Array.isArray(skuBucket) && skuBucket.compsCount >= 3) {
        return { ...skuBucket, matchScopeLabel: `Model monitoru ${subject.modelSku}` };
      }
      if (tierBucket && !Array.isArray(tierBucket) && tierBucket.compsCount) {
        return { ...tierBucket, matchScopeLabel: subject.label };
      }
      if (Array.isArray(skuBucket)) skuCandidates = skuBucket;
      if (Array.isArray(tierBucket)) tierCandidates = tierBucket;
    } else {
      const allMon = compPool.filter((c) => c.subjectType === 'monitor');
      if (subject.modelSku) {
        skuCandidates = allMon.filter((c) => c.modelSku === subject.modelSku);
      }
      tierCandidates = allMon.filter((c) => c.tierId === subject.tierId);
    }

    const useSku = skuCandidates.length >= 3;
    const stats = computeCompStats(useSku ? skuCandidates : tierCandidates, { excludeId: listingId, step: 100 });
    if (!stats) return null;
    return {
      ...stats,
      matchScopeLabel: useSku ? `Model monitoru ${subject.modelSku}` : subject.label
    };
  }

  if (subject.type === 'generic' && subject.tokens?.length >= 2) {
    const candidates = (Array.isArray(prebuiltIndex?.generic) ? prebuiltIndex.generic : compPool).filter((c) => {
      if (!c || !Number.isFinite(c.priceCzk) || c.priceCzk < 300) return false;
      if (c.id === listingId) return false;
      const titleNorm = normalizeText(c.title);
      const hits = subject.tokens.filter((t) => titleNorm.includes(t)).length;
      return hits >= Math.min(subject.tokens.length, Math.max(2, subject.tokens.length - 1));
    });
    const stats = computeCompStats(candidates, { excludeId: listingId, step: 100 });
    if (!stats || stats.compsCount < 2) return null;
    return {
      ...stats,
      matchScopeLabel: `Podobné nabídky „${subject.tokens.slice(0, 3).join(' ')}“`
    };
  }

  return null;
}

export function lookupMarketCompsForPc(extracted, listingId, compPool = [], prebuiltIndex = null) {
  if (!extracted) return null;
  const gpuId = extracted.gpu?.id || null;
  if (!gpuId) return null;

  const rawBucket = prebuiltIndex?.pcWhole?.[gpuId];
  if (rawBucket && !Array.isArray(rawBucket) && rawBucket.compsCount) {
    return {
      ...rawBucket,
      matchScopeLabel: `Podobné herní PC s ${extracted.gpu.detectedName}`
    };
  }

  let candidates = Array.isArray(rawBucket)
    ? rawBucket
    : compPool.filter((c) => c.subjectType === 'pc_whole' && c.gpuId === gpuId);

  // Zpřesni podle generace CPU (±3 roky) pokud máme dost vzorků
  if (extracted.cpuReleaseYear && candidates.length >= 6) {
    const yearMatched = candidates.filter((c) => !c.cpuReleaseYear || Math.abs(c.cpuReleaseYear - extracted.cpuReleaseYear) <= 3);
    if (yearMatched.length >= 3) candidates = yearMatched;
  }

  const stats = computeCompStats(candidates, { excludeId: listingId, step: 100 });
  if (!stats || stats.compsCount < 2) return null;

  return {
    ...stats,
    matchScopeLabel: `Podobné herní PC s ${extracted.gpu.detectedName}`
  };
}
