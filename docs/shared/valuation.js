/**
 * Sdílený vyhodnocovací modul (PC Flip, Cross Motorky, Obecné hledání).
 * Čistý ESM bez Node závislostí -> běží v backendu i offline v PWA.
 */

import {
  CPU_CATALOG,
  GPU_CATALOG,
  MOTHERBOARD_CATALOG,
  SOCKET_BASELINE_MB_CZK,
  MOTO_CATALOG
} from './catalog.js';
import { DEFAULT_RATES, extractPriceFromDescription, formatCzk, parsePriceFromText } from './currency.js';
import { filterListingByMode, normalizeText, stripTagSpam } from './filters.js';
import {
  DEFAULT_HOME_POSTAL_CODE,
  estimateDistanceKmFromHome,
  extractPostalCode,
  isSlovakOrForeignLocation
} from './czGeo.js';
import {
  classifyGeneralSubject,
  computeQuickSalePrice,
  getMotoYearValueFactor,
  lookupMarketCompsForGeneral,
  lookupMarketCompsForMoto,
  lookupMarketCompsForPc,
  stripComparisonFluff
} from './marketComps.js';
import { analyzeListingAge } from './listingAge.js';

const DEFAULT_PC_CONFIG = {
  wholeFeeRate: 0.03,
  wholeMinFeeCzk: 200,
  partsFeeRate: 0.075,
  partsMinFeeCzk: 350,
  minProfitCzk: 800,
  minRoiPct: 8
};

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function getCurrentYear(options) {
  return Number(options?.currentYear) || new Date().getFullYear();
}

function roundStep(val, step = 500) {
  if (!Number.isFinite(val) || val <= 0) return null;
  return Math.round(val / step) * step;
}

export function getSeasonKeyFromTime(nowMs = Date.now()) {
  const month = new Date(nowMs).getUTCMonth() + 1;
  if (month === 11 || month === 12 || month === 1 || month === 2) return 'winter';
  if (month >= 3 && month <= 6) return 'spring';
  if (month === 7 || month === 8) return 'summer';
  return 'autumn';
}

/**
 * Odhadne sezónní prodejní cenu v zimě (XI–II) vs. na jaře (III–VI),
 * protože zvlášť u cross/enduro motorek se ceny mezi zimou a jarem výrazně liší.
 */
export function computeSeasonalPricing({
  mode = 'general',
  baseMarketCzk = null,
  buyPriceCzk = null,
  specs = null,
  subjectType = null,
  title = '',
  nowMs = Date.now()
} = {}) {
  if (!Number.isFinite(baseMarketCzk) || baseMarketCzk <= 0) return null;

  const currentSeason = getSeasonKeyFromTime(nowMs);
  const seasonLabels = {
    winter: 'Zima (XI–II)',
    spring: 'Jaro (III–VI)',
    summer: 'Léto (VII–VIII)',
    autumn: 'Podzim (IX–X)'
  };

  let winterPriceCzk;
  let springPriceCzk;
  let step = mode === 'moto_cross' ? 500 : mode === 'pc_flip' ? 100 : 100;
  let noteCs = '';
  let bestBuySeason = 'Zima (XI–II)';
  let bestSellSeason = 'Jaro (III–VI)';

  const normTitle = normalizeText(title || '');
  const looksOutdoorVehicle = /\b(?:motork|moto\b|enduro|cross|skutr|ctyrkol|pitbike|kolo|elektrokolo|ebike|bicykl|sekack|ktm|husqvarna|yamaha|honda|gasgas|crf|yz|exc|sx)\b/.test(normTitle);
  const looksWinterTech = ['gpu', 'console', 'monitor'].includes(subjectType) || /\b(?:pc|herni|rtx|radeon|ryzen|playstation|ps5|xbox|lyze|snowboard|sjezdov)\b/.test(normTitle);

  if (mode === 'moto_cross' || (mode === 'general' && looksOutdoorVehicle)) {
    step = 500;
    let spread = mode === 'moto_cross' ? 0.18 : 0.15;
    if (mode === 'moto_cross') {
      if (specs?.isNonRunning) {
        spread = 0.11;
      } else if (specs?.year && specs.year < 2005) {
        spread = 0.15;
      } else if (specs?.bikeType === 'enduro' || (specs?.year && specs.year >= 2016) || specs?.isPreferredBrand) {
        spread = 0.21;
      }
    }

    if (currentSeason === 'winter') {
      winterPriceCzk = Math.max(12000, roundStep(baseMarketCzk * 0.97, step));
      springPriceCzk = Math.max(winterPriceCzk, roundStep(winterPriceCzk * (1 + spread), step));
    } else if (currentSeason === 'spring') {
      springPriceCzk = Math.max(12000, roundStep(baseMarketCzk * 1.01, step));
      winterPriceCzk = Math.max(10000, roundStep(springPriceCzk / (1 + spread), step));
    } else if (currentSeason === 'autumn') {
      winterPriceCzk = Math.max(10000, roundStep(baseMarketCzk * 0.92, step));
      springPriceCzk = Math.max(winterPriceCzk, roundStep(winterPriceCzk * (1 + spread), step));
    } else {
      winterPriceCzk = Math.max(10000, roundStep(baseMarketCzk * 0.90, step));
      springPriceCzk = Math.max(winterPriceCzk, roundStep(winterPriceCzk * (1 + spread), step));
    }

    const diffCzkTemp = springPriceCzk - winterPriceCzk;
    const pctTemp = Math.round((diffCzkTemp / Math.max(1, winterPriceCzk)) * 100);
    if (specs?.isNonRunning) {
      noteCs = `Nepojízdná motorka: v zimě nejnižší zájem; po opravě se na jaře prodává výrazně lépe (+${pctTemp} % jen sezónním posunem).`;
    } else if (currentSeason === 'winter') {
      noteCs = `V zimě (XI–II) bývá u cross/enduro motorek nejnižší poptávka – na jaře (III–VI) se stejný stroj prodává zhruba o ${pctTemp} % dráž (+${formatCzk(diffCzkTemp)}).`;
    } else if (currentSeason === 'spring') {
      noteCs = `Jaro (III–VI) je hlavní cenová špička sezóny. V zimě mimo sezónu stejná motorka chodí zhruba o ${Math.round((diffCzkTemp / Math.max(1, springPriceCzk)) * 100)} % levněji.`;
    } else {
      noteCs = `Na jaře (III–VI) se tyto motorky v ČR prodávají zhruba o ${pctTemp} % dráž než v zimě (+${formatCzk(diffCzkTemp)}).`;
    }
  } else if (mode === 'pc_flip' || (mode === 'general' && looksWinterTech)) {
    step = 100;
    bestBuySeason = 'Jaro / Léto (IV–VIII)';
    bestSellSeason = 'Zima (XI–II)';
    if (currentSeason === 'winter') {
      winterPriceCzk = roundStep(baseMarketCzk * 1.01, step);
    } else if (currentSeason === 'spring') {
      winterPriceCzk = roundStep(baseMarketCzk * 1.07, step);
    } else {
      winterPriceCzk = roundStep(baseMarketCzk * 1.03, step);
    }
    springPriceCzk = roundStep(winterPriceCzk * 0.93, step);
    noteCs = 'U PC hardware / elektroniky je poptávka nejsilnější v zimě (XI–II); na jaře zájem a ceny mírně klesají (~7 %).';
  } else {
    step = 50;
    winterPriceCzk = roundStep(baseMarketCzk * 0.98, step);
    springPriceCzk = roundStep(baseMarketCzk * 1.02, step);
    noteCs = 'Běžné spotřební zboží mívá jen malý sezónní výkyv mezi zimou a jarem (~4 %).';
  }

  const winterQuickSaleCzk = roundStep(winterPriceCzk * 0.85, step);
  const springQuickSaleCzk = roundStep(springPriceCzk * 0.85, step);
  const winterVsSpringDiffCzk = springPriceCzk - winterPriceCzk;
  const winterVsSpringDiffPct = Math.round((winterVsSpringDiffCzk / Math.max(1, winterPriceCzk)) * 100);
  const hasBuy = Number.isFinite(buyPriceCzk) && buyPriceCzk > 0;

  return {
    winterPriceCzk,
    winterQuickSaleCzk,
    springPriceCzk,
    springQuickSaleCzk,
    winterVsSpringDiffCzk,
    winterVsSpringDiffPct,
    winterProfitCzk: hasBuy ? winterPriceCzk - buyPriceCzk : null,
    springProfitCzk: hasBuy ? springPriceCzk - buyPriceCzk : null,
    currentSeason,
    currentSeasonLabel: seasonLabels[currentSeason],
    bestBuySeason,
    bestSellSeason,
    noteCs,
    provider: 'catalog-offline'
  };
}

export function mergeSeasonalAiEstimate(baseSeasonal, aiWinterCzk, aiSpringCzk, aiSeasonalNote, buyPriceCzk = null, provider = 'gemini') {
  const wNum = Number(aiWinterCzk);
  const sNum = Number(aiSpringCzk);
  const hasValidPrices = Number.isFinite(wNum) && wNum >= 500 && Number.isFinite(sNum) && sNum >= 500;
  if (!hasValidPrices && !aiSeasonalNote) return baseSeasonal || null;
  if (!hasValidPrices && baseSeasonal) {
    return {
      ...baseSeasonal,
      noteCs: String(aiSeasonalNote).trim(),
      provider
    };
  }

  const winterPriceCzk = Math.round(wNum / 100) * 100;
  const springPriceCzk = Math.round(sNum / 100) * 100;
  const step = Math.max(winterPriceCzk, springPriceCzk) >= 25000 ? 500 : 100;
  const winterQuickSaleCzk = roundStep(winterPriceCzk * 0.85, step);
  const springQuickSaleCzk = roundStep(springPriceCzk * 0.85, step);
  const winterVsSpringDiffCzk = springPriceCzk - winterPriceCzk;
  const winterVsSpringDiffPct = Math.round((winterVsSpringDiffCzk / Math.max(1, winterPriceCzk)) * 100);
  const hasBuy = Number.isFinite(buyPriceCzk) && buyPriceCzk > 0;

  return {
    ...(baseSeasonal || {
      currentSeason: getSeasonKeyFromTime(),
      currentSeasonLabel: 'Aktuální sezóna',
      bestBuySeason: springPriceCzk >= winterPriceCzk ? 'Zima (XI–II)' : 'Jaro / Léto',
      bestSellSeason: springPriceCzk >= winterPriceCzk ? 'Jaro (III–VI)' : 'Zima (XI–II)'
    }),
    winterPriceCzk,
    winterQuickSaleCzk,
    springPriceCzk,
    springQuickSaleCzk,
    winterVsSpringDiffCzk,
    winterVsSpringDiffPct,
    winterProfitCzk: hasBuy ? winterPriceCzk - buyPriceCzk : null,
    springProfitCzk: hasBuy ? springPriceCzk - buyPriceCzk : null,
    bestBuySeason: springPriceCzk >= winterPriceCzk ? 'Zima (XI–II)' : 'Jaro / Léto',
    bestSellSeason: springPriceCzk >= winterPriceCzk ? 'Jaro (III–VI)' : 'Zima (XI–II)',
    noteCs: (typeof aiSeasonalNote === 'string' && aiSeasonalNote.trim()) ? aiSeasonalNote.trim() : (baseSeasonal?.noteCs || ''),
    provider
  };
}

function extractRam(textWithoutGpu, cpuEntry, mbEntry) {
  // Rozpoznej kapacitu a DDR generaci, vyhni se záměně s VRAM / GDDR
  const cleaned = textWithoutGpu
    .replace(/\b\d+\s*gb\s*(?:pam[eě]t[ií]\s*)?gddr[3456]x?\b/gi, ' ')
    .replace(/\b(?:grafick[aáeéou]\s*kart[auy]|gpu|vram|gddr[3456]x?)\b[^.\n;]{0,45}/gi, ' ');
  const explicitRam =
    cleaned.match(/\b(128|64|32|24|16|12|8|4)\s*gb\s*(?:ram|ddr[345]|opera[cč]n[ií]|pam[eě][tť])[^\n,;/]*/i) ||
    cleaned.match(/(?:ram|pam[eě][tť][ií]?|ddr[345])\s*[:\-]?\s*(128|64|32|24|16|12|8|4)\s*gb/i) ||
    cleaned.match(/\b(64|32|16|8)\s*gb\b(?!\s*(?:ssd|hdd|nvme|m\.2|sata|disk))/i);

  if (!explicitRam) {
    return null;
  }

  const gb = Number.parseInt(explicitRam[1], 10);
  const ddrMatch = cleaned.match(/\b(ddr[345])\b/i);
  let ddrGen = ddrMatch ? ddrMatch[1].toUpperCase() : null;
  if (!ddrGen) {
    ddrGen = cpuEntry?.ddrGen || (mbEntry?.socket === 'AM5' ? 'DDR5' : 'DDR4');
  }

  const table = {
    DDR5: { 8: 550, 16: 1050, 24: 1450, 32: 1950, 64: 3800, 128: 7200 },
    DDR4: { 4: 150, 8: 280, 12: 430, 16: 620, 24: 880, 32: 1180, 64: 2250, 128: 4200 },
    DDR3: { 4: 90, 8: 160, 16: 320, 32: 650 }
  };

  const genTable = table[ddrGen] || table.DDR4;
  const estimatedCzk = genTable[gb] ?? Math.round(gb * (ddrGen === 'DDR5' ? 60 : 38));

  return {
    detectedName: `${gb}GB ${ddrGen}`,
    gb,
    ddrGen,
    estimatedCzk,
    inferred: false,
    sourceText: explicitRam[0].trim()
  };
}

function extractStorage(text) {
  const matches = [];
  const lines = String(text || '').split(/\r?\n/);
  const seenKeys = new Set();

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    // Rozděl řádek podle oddělovačů mezi disky (+, /, ,, ;)
    const clauses = lines[lineIdx].split(/[+,/;]/);
    for (const clause of clauses) {
      const cleanClause = clause.trim();
      if (!cleanClause) continue;

      // Vyluč RAM a GPU VRAM klauzule
      if (/\b(?:ram|ddr[345]|vram|gddr|rtx|gtx|radeon|\brx\b)\b/i.test(cleanClause) &&
          !/\b(?:ssd|nvme|m\.?2|hdd|disk)\b/i.test(cleanClause)) {
        continue;
      }

      const rx = /(?:(\d+)\s*x\s*)?(?:(\d+)\s*(tb|gb)\s*(?:m\.?2(?:\s*nvme)?|nvme(?:\s*ssd)?|ssd|hdd|sata|disk)?|\b(?:ssd|hdd|nvme|m\.?2)\s*[:\-]?\s*(\d+)\s*(tb|gb))/gi;
      let m;
      while ((m = rx.exec(cleanClause)) !== null) {
        const multiplier = m[1] ? Math.min(4, Math.max(1, Number.parseInt(m[1], 10))) : 1;
        const rawNum = m[2] || m[4];
        const unit = (m[3] || m[5] || '').toUpperCase();
        const snippet = m[0];

        const hasStorageWord = /\b(?:ssd|nvme|m\.?2|hdd|disk|úložiště|uložiště|sata)\b/i.test(cleanClause);
        if (!hasStorageWord) continue;

        const num = Number.parseInt(rawNum, 10);
        if (!Number.isFinite(num) || num <= 0) continue;

        const gb = unit === 'TB' ? num * 1000 : num;
        if (gb < 120 || gb > 16000) continue;

        // Urči typ primárně z bezprostředního okolí shody nebo z celé dílčí klauzule (ne z předchozího disku)
        const localWin = cleanClause.slice(Math.max(0, m.index - 10), Math.min(cleanClause.length, m.index + snippet.length + 14));
        const isHdd = /\bhdd\b|pevný\s*disk|plotnov/i.test(localWin) ||
          (/\bhdd\b/i.test(cleanClause) && !/\b(?:ssd|nvme|m\.?2)\b/i.test(localWin));
        const isNvme = !isHdd && (/\b(?:nvme|m\.?2)\b/i.test(localWin) || /\b(?:nvme|m\.?2)\b/i.test(cleanClause));

        let unitPrice = 350;
        if (isHdd) {
          unitPrice = gb >= 4000 ? 1200 : gb >= 2000 ? 650 : gb >= 1000 ? 350 : 180;
        } else {
          unitPrice = gb >= 4000 ? 3800 : gb >= 2000 ? 2000 : gb >= 1000 ? 1050 : gb >= 480 ? 550 : 340;
          if (isNvme && gb >= 500) unitPrice += 100;
        }

        const dedupKey = `${gb}:${isHdd ? 'HDD' : 'SSD'}`;
        // Pokud titulek i popis opakují stejný disk (bez explicitního 2x), nepočítej ho dvakrát;
        // případně povyš typ na NVMe, pokud je v popisu přesnější údaj
        if (seenKeys.has(dedupKey) && multiplier === 1) {
          if (isNvme) {
            const existing = matches.find((x) => !x.isHdd && x.gb === gb);
            if (existing && !existing.label.includes('NVMe')) {
              const labelCap = gb >= 1000 ? `${gb / 1000}TB` : `${gb}GB`;
              existing.label = `${labelCap} NVMe SSD`;
              existing.price = unitPrice;
            }
          }
          continue;
        }
        seenKeys.add(dedupKey);

        const labelCap = gb >= 1000 ? `${gb / 1000}TB` : `${gb}GB`;
        const typeLabel = isHdd ? 'HDD' : isNvme ? 'NVMe SSD' : 'SSD';
        const label = multiplier > 1 ? `${multiplier}x ${labelCap} ${typeLabel}` : `${labelCap} ${typeLabel}`;
        matches.push({ label, price: unitPrice * multiplier, gb: gb * multiplier, isHdd });
      }
    }
  }

  if (matches.length === 0) return null;

  const totalCzk = matches.reduce((sum, item) => sum + item.price, 0);
  return {
    detectedName: matches.map((x) => x.label).join(' + '),
    estimatedCzk: totalCzk,
    inferred: false,
    sourceText: matches.map((x) => x.label).join(' + ')
  };
}

function extractMotherboard(text, cpuEntry) {
  for (const mb of MOTHERBOARD_CATALOG) {
    if (mb.regex.test(text)) {
      const brandMatch = text.match(/\b(asus\s*(?:rog|tuf|prime)?|msi\s*(?:mag|mpg|pro|tomahawk)?|gigabyte\s*(?:aorus|eagle|gaming)?|asrock\s*(?:steel|pro|phantom)?)\b[^\n,;.]{0,22}/i);
      let label = `Deska ${mb.chipset} (${mb.socket})`;
      if (brandMatch) {
        const cleanBrand = brandMatch[0].trim();
        label = new RegExp(mb.chipset, 'i').test(cleanBrand)
          ? cleanBrand
          : `${cleanBrand} (${mb.chipset})`;
      }
      return {
        detectedName: label,
        chipset: mb.chipset,
        socket: mb.socket,
        estimatedCzk: mb.usedCzk,
        inferred: false,
        sourceText: mb.chipset
      };
    }
  }

  const explicitMb = text.match(/(?:z[aá]kladn[ií]\s*deska|deska|mb)\s*[:\-]?\s*([a-z0-9\s\-+]{4,40})/i);
  if (explicitMb) {
    const baseline = cpuEntry?.socket ? (SOCKET_BASELINE_MB_CZK[cpuEntry.socket] ?? 950) : 950;
    return {
      detectedName: explicitMb[1].trim(),
      chipset: null,
      socket: cpuEntry?.socket || null,
      estimatedCzk: baseline,
      inferred: false,
      sourceText: explicitMb[0].trim()
    };
  }

  return null;
}

function extractPsu(text) {
  const psuClauseMatch = text.match(/(?:zdroj|psu)\s*[:\-]?\s*([^\n,;.]{3,45})/i);
  const psuWin = psuClauseMatch ? psuClauseMatch[0] : text;

  const psuWattMatch = psuWin.match(/\b([3-9]\d{2}|1[0-6]\d{2})\s*w(?:att)?\b/i) ||
    text.match(/\b([3-9]\d{2}|1[0-6]\d{2})\s*w(?:att)?\b/i);
  const psuBrandMatch = psuWin.match(/\b(seasonic|corsair|be\s*quiet!?|evga|endorfy|silentiumpc|fortron|fsp|cooler\s*master|thermaltake|gigabyte|msi|zalman|silverstone)\b/i) ||
    text.match(/\b(seasonic|evga|fortron|fsp|endorfy|silentiumpc|corsair|be\s*quiet!?)\b(?=[^\n,;.]{0,20}\b\d{3,4}\s*w\b)/i);
  const hasExplicitPsuWord = /(?:zdroj|psu|80\+\s*(?:gold|platinum|bronze|white))/i.test(text);

  if (!psuWattMatch && !hasExplicitPsuWord) return null;

  const watts = psuWattMatch ? Number.parseInt(psuWattMatch[1], 10) : 550;
  const isGold = /gold|platinum|titanium/i.test(psuWin);
  const isGoodBrand = Boolean(psuBrandMatch);

  let price = 450;
  if (watts >= 1000) price = 1900;
  else if (watts >= 850) price = 1450;
  else if (watts >= 750) price = 1150;
  else if (watts >= 650) price = 850;
  else if (watts >= 550) price = 600;
  else price = 420;

  if (isGold) price += 200;
  if (isGoodBrand) price += 100;

  const brandName = psuBrandMatch ? psuBrandMatch[1].trim() : 'Zdroj';
  return {
    detectedName: `${brandName} ${watts}W${isGold ? ' 80+ Gold' : ''}`.trim(),
    watts,
    estimatedCzk: price,
    inferred: false,
    sourceText: psuWattMatch?.[0] || brandName
  };
}

function extractCase(text) {
  const caseLine = text.match(/(?:sk[rř][ií][nň]|case|bedna)\s*[:\-]?\s*([^\n,;.]{3,42})/i);
  const caseModelBrand = text.match(/\b(fractal\s*design(?:\s+[a-z0-9\-]+){0,2}|nzxt(?:\s+h\d[a-z0-9\-]*)?|lian\s*li(?:\s+[a-z0-9\-]+){0,2}|endorfy(?:\s+(?:ventum|signum|regnum|arx)[a-z0-9\s\-]*)?|silentiumpc(?:\s+(?:ventum|signum|regnum|armis)[a-z0-9\s\-]*)?|montech(?:\s+[a-z0-9\-]+){0,2}|phanteks(?:\s+[a-z0-9\-]+){0,2}|deepcool(?:\s+[a-z0-9\-]+){0,2}|corsair\s+(?:4000d|5000d|3000d|icue|carbide|airflow)|be\s*quiet!?\s+(?:pure|shadow|silent)\s*base(?:\s*\d+)?)/i);

  if (!caseModelBrand && !caseLine) {
    if (/(?:rgb\s*sk[rř][ií][nň]|pr[uů]hledn[aá]\s*bo[cč]nice|tempered\s*glass)/i.test(text)) {
      return {
        detectedName: 'Herní skříň s RGB / prosklenou bočnicí',
        estimatedCzk: 700,
        inferred: false,
        sourceText: 'RGB / bočnice'
      };
    }
    return null;
  }

  const label = (caseLine ? caseLine[1] : caseModelBrand[0]).replace(/\s+/g, ' ').trim();
  const isPremium = /fractal|nzxt|lian\s*li|be\s*quiet|phanteks|corsair/i.test(label);
  const isMid = /endorfy|silentiumpc|montech|deepcool/i.test(label);
  const price = isPremium ? 1150 : isMid ? 750 : 500;

  return {
    detectedName: label,
    estimatedCzk: price,
    inferred: false,
    sourceText: label
  };
}

/**
 * Vytáhne všechny klíčové komponenty PC a odhadne stáří počítače.
 */
export function extractPcComponents(text, options = {}) {
  const raw = stripComparisonFluff(String(text || ''));
  const currentYear = getCurrentYear(options);

  let cpu = null;
  for (const entry of CPU_CATALOG) {
    if (entry.regex.test(raw)) {
      cpu = {
        id: entry.id,
        detectedName: entry.name,
        brand: entry.brand,
        releaseYear: entry.releaseYear,
        socket: entry.socket,
        ddrGen: entry.ddrGen,
        estimatedCzk: entry.usedCzk,
        inferred: false,
        sourceText: entry.name
      };
      break;
    }
  }

  let gpu = null;
  let gpuMatchedSpan = '';
  for (const entry of GPU_CATALOG) {
    const m = raw.match(entry.regex);
    if (m) {
      gpu = {
        id: entry.id,
        detectedName: entry.name,
        brand: entry.brand,
        releaseYear: entry.releaseYear,
        estimatedCzk: entry.usedCzk,
        inferred: false,
        sourceText: m[0]
      };
      gpuMatchedSpan = m[0];
      break;
    }
  }

  if (!gpu && /\b(?:integrovan[aá]\s*grafika|igpu|uhd\s*graphics|vega\s*[78]|bez\s*grafick[eé]\s*karty)\b/i.test(raw)) {
    gpu = {
      id: 'igpu',
      detectedName: 'Integrovaná grafika (iGPU)',
      brand: 'iGPU',
      releaseYear: cpu?.releaseYear || null,
      estimatedCzk: 0,
      inferred: false,
      sourceText: 'iGPU'
    };
  }

  // Pokud máme živý tržní index samostatných GPU z Bazoše/Sbazaru (min. 4 inzeráty), zpřesni bazarovou cenu GPU
  const liveGpuStats = gpu?.id && options.compIndex
    ? lookupMarketCompsForGeneral({ type: 'gpu', gpuId: gpu.id, label: gpu.detectedName }, null, options.compPool || [], options.compIndex)
    : null;
  if (gpu && liveGpuStats && liveGpuStats.compsCount >= 4) {
    gpu.estimatedCzk = Math.round(((gpu.estimatedCzk * 0.35) + (liveGpuStats.medianCzk * 0.65)) / 50) * 50;
    gpu.liveCompsCount = liveGpuStats.compsCount;
  }

  const textWithoutGpu = gpuMatchedSpan ? raw.replace(gpuMatchedSpan, ' ') : raw;
  const motherboard = extractMotherboard(raw, cpu);
  const ram = extractRam(textWithoutGpu, cpu, motherboard);
  const storage = extractStorage(raw);
  const psu = extractPsu(raw);
  const pcCase = extractCase(raw);

  // Odhad stáří PC dle roku uvedení CPU a GPU
  const years = [cpu?.releaseYear, gpu?.releaseYear].filter((y) => Number.isFinite(y));
  const platformYear = cpu?.releaseYear || gpu?.releaseYear || null;
  const newestYear = years.length ? Math.max(...years) : null;
  const oldestYear = years.length ? Math.min(...years) : null;
  const ageYears = platformYear ? Math.max(0, currentYear - platformYear) : null;

  let ageLabel = 'Stáří nelze určit';
  if (ageYears !== null) {
    const yearWord = ageYears === 1 ? 'rok' : ageYears >= 2 && ageYears <= 4 ? 'roky' : 'let';
    if (cpu?.releaseYear && gpu?.releaseYear && cpu.releaseYear !== gpu.releaseYear) {
      ageLabel = `cca ${ageYears} ${yearWord} (CPU ${cpu.releaseYear}, GPU ${gpu.releaseYear})`;
    } else {
      ageLabel = ageYears === 0 ? `Méně než rok (${platformYear})` : `cca ${ageYears} ${yearWord} (${platformYear})`;
    }
  }

  return {
    cpu,
    gpu,
    ram,
    storage,
    motherboard,
    psu,
    case: pcCase,
    releaseYear: platformYear,
    cpuReleaseYear: cpu?.releaseYear || null,
    gpuReleaseYear: gpu?.releaseYear || null,
    newestReleaseYear: newestYear,
    oldestReleaseYear: oldestYear,
    ageYears,
    ageLabel
  };
}

/**
 * Vyhodnocení pro režim "Levné PC / Hardware" (pc_flip).
 */
export function evaluatePcFlip(listing, options = {}) {
  const pcConfig = { ...DEFAULT_PC_CONFIG, ...(options.pcFlipConfig || {}) };
  const rates = options.rates || DEFAULT_RATES;
  const fullText = `${listing.title || ''}\n${listing.description || ''}`;
  const extracted = extractPcComponents(fullText, options);

  // Zjištění nákupní ceny (z priceCzk nebo z textu)
  let buyPriceCzk = Number.isFinite(listing.priceCzk) ? listing.priceCzk : null;
  if (buyPriceCzk === null && listing.priceText) {
    const parsed = parsePriceFromText(listing.priceText, listing.currency || 'CZK', rates);
    buyPriceCzk = parsed.amountCzk;
  }
  if (buyPriceCzk === null) {
    const fromDesc = extractPriceFromDescription(listing.description || fullText, listing.currency || 'CZK', rates);
    if (fromDesc) buyPriceCzk = fromDesc.amountCzk;
  }
  if (Number.isFinite(listing.shippingCzk) && listing.shippingCzk > 0 && buyPriceCzk !== null) {
    buyPriceCzk += listing.shippingCzk;
  }

  const looksLikeCompletePc = Boolean(
    (extracted.cpu && (extracted.ram || extracted.gpu || extracted.storage)) ||
    (extracted.gpu && extracted.ram) ||
    /\b(?:hern[ií]\s*pc|stoln[ií]\s*po[cč][ií]ta[cč]|po[cč][ií]ta[cč]\s+sestava|pc\s*sestava|prod[aá]m\s+pc)\b/i.test(fullText)
  );

  // Doplnění konzervativních odhadů chybějících základních částí u kompletního PC
  const cpuPart = extracted.cpu || {
    detectedName: 'Neidentifikovaný procesor',
    releaseYear: extracted.gpu?.releaseYear || null,
    estimatedCzk: 0,
    inferred: true,
    note: 'CPU není přesně specifikováno'
  };

  const gpuPart = extracted.gpu || {
    detectedName: 'Bez uvedené dedikované GPU',
    releaseYear: extracted.cpu?.releaseYear || null,
    estimatedCzk: 0,
    inferred: true,
    note: 'Grafika neuvedena'
  };

  const ramPart = extracted.ram || (looksLikeCompletePc
    ? {
        detectedName: 'Neuvedená RAM (odhad 16GB)',
        estimatedCzk: 500,
        inferred: true,
        note: 'Konzervativní odhad pro kompletní sestavu'
      }
    : { detectedName: 'Neuvedeno', estimatedCzk: 0, inferred: true });

  const storagePart = extracted.storage || (looksLikeCompletePc
    ? {
        detectedName: 'Neuvedený disk (odhad 500GB SSD)',
        estimatedCzk: 450,
        inferred: true,
        note: 'Konzervativní odhad pro kompletní sestavu'
      }
    : { detectedName: 'Neuvedeno', estimatedCzk: 0, inferred: true });

  const mbPart = extracted.motherboard || (looksLikeCompletePc
    ? {
        detectedName: extracted.cpu?.socket ? `Základní deska (${extracted.cpu.socket} odhad)` : 'Základní deska (běžná)',
        estimatedCzk: extracted.cpu?.socket ? (SOCKET_BASELINE_MB_CZK[extracted.cpu.socket] ?? 850) : 700,
        inferred: true,
        note: 'Odhad dle patice CPU'
      }
    : { detectedName: 'Neuvedeno', estimatedCzk: 0, inferred: true });

  const psuPart = extracted.psu || (looksLikeCompletePc
    ? {
        detectedName: 'Zdroj (běžný 500W odhad)',
        estimatedCzk: 380,
        inferred: true,
        note: 'Konzervativní odhad pro funkční PC'
      }
    : { detectedName: 'Neuvedeno', estimatedCzk: 0, inferred: true });

  const casePart = extracted.case || (looksLikeCompletePc
    ? {
        detectedName: 'PC skříň (standardní odhad)',
        estimatedCzk: 350,
        inferred: true,
        note: 'Konzervativní odhad'
      }
    : { detectedName: 'Neuvedeno', estimatedCzk: 0, inferred: true });

  const partsBreakdown = [
    { key: 'cpu', label: 'Procesor (CPU)', detectedName: cpuPart.detectedName, releaseYear: cpuPart.releaseYear || null, estimatedCzk: cpuPart.estimatedCzk, inferred: Boolean(cpuPart.inferred) },
    { key: 'gpu', label: 'Grafická karta (GPU)', detectedName: gpuPart.detectedName, releaseYear: gpuPart.releaseYear || null, estimatedCzk: gpuPart.estimatedCzk, inferred: Boolean(gpuPart.inferred) },
    { key: 'ram', label: 'Operační paměť (RAM)', detectedName: ramPart.detectedName, releaseYear: null, estimatedCzk: ramPart.estimatedCzk, inferred: Boolean(ramPart.inferred) },
    { key: 'storage', label: 'Úložiště (SSD / HDD)', detectedName: storagePart.detectedName, releaseYear: null, estimatedCzk: storagePart.estimatedCzk, inferred: Boolean(storagePart.inferred) },
    { key: 'motherboard', label: 'Základní deska', detectedName: mbPart.detectedName, releaseYear: null, estimatedCzk: mbPart.estimatedCzk, inferred: Boolean(mbPart.inferred) },
    { key: 'psu', label: 'Zdroj (PSU)', detectedName: psuPart.detectedName, releaseYear: null, estimatedCzk: psuPart.estimatedCzk, inferred: Boolean(psuPart.inferred) },
    { key: 'case', label: 'PC skříň', detectedName: casePart.detectedName, releaseYear: null, estimatedCzk: casePart.estimatedCzk, inferred: Boolean(casePart.inferred) }
  ];

  const partsSumCzk = partsBreakdown.reduce((sum, p) => sum + (p.estimatedCzk || 0), 0);

  // Odhad prodejní ceny v celku na českém trhu
  let wholeMultiplier = 0.90;
  const hasDedicatedModernGpu = Boolean(extracted.gpu && extracted.gpu.estimatedCzk >= 2400);
  const age = extracted.ageYears ?? 5;
  const cpuYear = extracted.cpuReleaseYear || 2020;
  const gpuYear = extracted.gpuReleaseYear || cpuYear;
  const platformGap = Math.abs(cpuYear - gpuYear);

  if (!looksLikeCompletePc) {
    wholeMultiplier = 0.95;
  } else if (hasDedicatedModernGpu && age <= 4 && platformGap <= 3 && (extracted.ram?.gb ?? 16) >= 16) {
    // Moderní vyvážená herní sestava připravená k hraní se často prodá v celku lehce dráž než součet bazarových dílů
    wholeMultiplier = 1.04;
  } else if (hasDedicatedModernGpu && age <= 6 && platformGap <= 4) {
    wholeMultiplier = 0.96;
  } else if (platformGap >= 5 || age >= 7) {
    // Nevyvážená nebo starší sestava (např. stará deska + novější GPU) se lépe zpeněží na díly
    wholeMultiplier = 0.82;
  } else {
    wholeMultiplier = 0.88;
  }

  let wholePcEstimateCzk = Math.round((partsSumCzk * wholeMultiplier) / 50) * 50;

  // Živé srovnání s ostatními podobnými PC v ČR (pokud máme dostatek srovnatelných PC sestav se stejnou GPU)
  const marketComps = (options.compPool || options.compIndex)
    ? lookupMarketCompsForPc(extracted, listing.id, options.compPool || [], options.compIndex || null)
    : null;
  if (marketComps && marketComps.compsCount >= 4 && wholePcEstimateCzk > 0) {
    // Konzervativní kombinace ceny dle dílů a reálného mediánu podobných PC (zamezí úletům nahoru)
    const conservativeCompCap = Math.min(marketComps.medianCzk, Math.round(partsSumCzk * 1.15));
    wholePcEstimateCzk = Math.round(((wholePcEstimateCzk * 0.65) + (conservativeCompCap * 0.35)) / 50) * 50;
  }

  // Konzervativní 100% jistá prodejní cena (-20 % oproti běžným inzerátům na trhu)
  const quickSaleWholeCzk = computeQuickSalePrice(wholePcEstimateCzk, 50) || 0;
  const quickSalePartsCzk = computeQuickSalePrice(partsSumCzk, 50) || 0;
  const quickSalePriceCzk = Math.max(quickSaleWholeCzk, quickSalePartsCzk);

  const wholeFeesCzk = partsSumCzk > 0
    ? Math.max(pcConfig.wholeMinFeeCzk, Math.round(wholePcEstimateCzk * pcConfig.wholeFeeRate))
    : 0;
  const partsFeesCzk = partsSumCzk > 0
    ? Math.max(pcConfig.partsMinFeeCzk, Math.round(partsSumCzk * pcConfig.partsFeeRate))
    : 0;

  const explicitCount = partsBreakdown.filter((p) => !p.inferred && p.estimatedCzk > 0).length;

  let profitWholeCzk = null;
  let profitPartsCzk = null;
  let netProfitCzk = null;
  let quickSaleProfitWholeCzk = null;
  let quickSaleProfitPartsCzk = null;
  let quickSaleProfitCzk = null;
  let roiPct = null;
  let recommendation = 'Nevýhodné';
  let score = 20;

  if (partsSumCzk === 0 || (!extracted.cpu && !extracted.gpu)) {
    recommendation = 'Nedostatek dat';
    score = 5;
  } else if (buyPriceCzk === null || buyPriceCzk <= 0) {
    recommendation = 'Ověřit cenu';
    score = 52;
  } else {
    profitWholeCzk = wholePcEstimateCzk - buyPriceCzk - wholeFeesCzk;
    profitPartsCzk = partsSumCzk - buyPriceCzk - partsFeesCzk;
    netProfitCzk = Math.max(profitWholeCzk, profitPartsCzk);
    quickSaleProfitWholeCzk = quickSaleWholeCzk - buyPriceCzk - wholeFeesCzk;
    quickSaleProfitPartsCzk = quickSalePartsCzk - buyPriceCzk - partsFeesCzk;
    quickSaleProfitCzk = Math.max(quickSaleProfitWholeCzk, quickSaleProfitPartsCzk);
    roiPct = Math.round((netProfitCzk / buyPriceCzk) * 100);

    if (netProfitCzk < pcConfig.minProfitCzk || roiPct < pcConfig.minRoiPct) {
      recommendation = 'Nevýhodné';
    } else if (profitWholeCzk >= profitPartsCzk) {
      recommendation = 'Prodat v celku';
    } else {
      recommendation = 'Rozprodat na díly';
    }

    const profitScore = clamp((netProfitCzk / 6000) * 40, -25, 42);
    const quickSaleBonus = quickSaleProfitCzk > 0 ? clamp((quickSaleProfitCzk / 3000) * 14, 2, 16) : -10;
    const roiScore = clamp(roiPct * 0.80, 0, 32);
    const clarityBonus = clamp(explicitCount * 3, 0, 15);
    const agePenalty = age >= 8 ? -8 : 0;
    score = Math.round(clamp(20 + profitScore + quickSaleBonus + roiScore + clarityBonus + agePenalty, 14, 99));
  }

  let summaryReason = '';
  if (recommendation === 'Prodat v celku') {
    summaryReason = `Prodá se hned v celku (-20 %): ${formatCzk(quickSaleWholeCzk)} (běžný trh ~${formatCzk(wholePcEstimateCzk)}). Zisk prodá se hned: ${quickSaleProfitWholeCzk >= 0 ? `+${formatCzk(quickSaleProfitWholeCzk)}` : formatCzk(quickSaleProfitWholeCzk)}.`;
  } else if (recommendation === 'Rozprodat na díly') {
    summaryReason = `Prodá se hned na díly (-20 %): ${formatCzk(quickSalePartsCzk)} (běžný trh ~${formatCzk(partsSumCzk)}). Zisk prodá se hned: ${quickSaleProfitPartsCzk >= 0 ? `+${formatCzk(quickSaleProfitPartsCzk)}` : formatCzk(quickSaleProfitPartsCzk)}.`;
  } else if (recommendation === 'Nevýhodné') {
    summaryReason = `Nevýhodné při ceně ${formatCzk(buyPriceCzk)}: prodá se hned (-20 %) za cca ${formatCzk(quickSalePriceCzk)} (zisk ihned ${quickSaleProfitCzk >= 0 ? '+' : ''}${formatCzk(quickSaleProfitCzk)}).`;
  } else if (recommendation === 'Ověřit cenu') {
    summaryReason = `Cena neuvedena. Pro zisk při prodeji hned (-20 %) cílit na nákup pod ${formatCzk(quickSalePriceCzk)}.`;
  } else {
    summaryReason = 'V textu chybí konkrétní označení CPU a GPU pro spolehlivé nacenění.';
  }

  const seasonalPricing = wholePcEstimateCzk > 0
    ? computeSeasonalPricing({
        mode: 'pc_flip',
        baseMarketCzk: wholePcEstimateCzk,
        buyPriceCzk,
        title: listing.title || '',
        nowMs: options.nowMs ?? Date.now()
      })
    : null;

  return {
    mode: 'pc_flip',
    buyPriceCzk,
    ageYears: extracted.ageYears,
    releaseYear: extracted.releaseYear,
    cpuReleaseYear: extracted.cpuReleaseYear,
    gpuReleaseYear: extracted.gpuReleaseYear,
    ageLabel: extracted.ageLabel,
    looksLikeCompletePc,
    explicitPartsCount: explicitCount,
    wholePcEstimateCzk,
    wholeFeesCzk,
    profitWholeCzk,
    partsBreakdown,
    partsSumCzk,
    partsFeesCzk,
    profitPartsCzk,
    netProfitCzk,
    quickSaleWholeCzk,
    quickSalePartsCzk,
    quickSalePriceCzk,
    quickSaleProfitWholeCzk,
    quickSaleProfitPartsCzk,
    quickSaleProfitCzk,
    marketComps,
    seasonalPricing,
    roiPct,
    recommendation,
    score,
    summaryReason
  };
}

/**
 * Extrakce údajů o cross / enduro motorce (nejprve titulek bez tag-spamu, pak čistý popis).
 */
export function extractMotoSpecs(text) {
  const rawClean = stripTagSpam(String(text || ''));
  const lines = rawClean.split(/\r?\n/);
  const titleClean = lines[0] || '';
  const titleNorm = normalizeText(titleClean);
  const fullNorm = normalizeText(rawClean);

  let detectedBrand = null;
  let detectedModel = null;
  let modelLine = null;
  let bikeType = 'mx';
  let baseTable = null;
  let isPreferredBrand = false;

  const tryMatchCatalog = (sourceRaw, sourceNorm) => {
    for (const brandEntry of MOTO_CATALOG) {
      const brandRx = new RegExp(`\\b${brandEntry.brand.toLowerCase()}\\b`, 'i');
      const hasBrandWord = brandRx.test(sourceNorm);

      for (const model of brandEntry.models) {
        if (model.regex.test(sourceRaw) && (hasBrandWord || brandEntry.brand === 'KTM' || /^(?:crf|yz|kx|rm|tc|fc|te|fe|ec|mc|xef)/i.test(model.code))) {
          return { brandEntry, model };
        }
      }
    }
    return null;
  };

  const hit = tryMatchCatalog(titleClean, titleNorm) || tryMatchCatalog(rawClean, fullNorm);
  if (hit) {
    detectedBrand = hit.brandEntry.brand;
    modelLine = hit.model.code;
    bikeType = hit.model.type;
    baseTable = hit.model.base2024;
    isPreferredBrand = hit.brandEntry.priority;
  } else {
    for (const brandEntry of MOTO_CATALOG) {
      const bName = brandEntry.brand.toLowerCase();
      const bPattern = bName === 'gasgas' ? '\\bgas\\s*gas\\b|\\bgasgas\\b' : `\\b${bName}\\b`;
      const brandRx = new RegExp(bPattern, 'i');
      if (brandRx.test(titleNorm) || brandRx.test(fullNorm)) {
        detectedBrand = brandEntry.brand;
        isPreferredBrand = brandEntry.priority;
        const prefersEnduro = /\b(?:enduro|spz|tp|tp\s*a\s*spz|homologac|svetlo)\b/i.test(fullNorm);
        const preferredModel = brandEntry.models.find((m) => m.type === (prefersEnduro ? 'enduro' : 'mx')) || brandEntry.models[0];
        if (preferredModel) {
          bikeType = preferredModel.type;
          baseTable = preferredModel.base2024;
        }
        break;
      }
    }
  }

  // Kubatura (ccm) – rozpozná "SXF 250", "RM-Z 250", "KTM 150 EXC", "KTM 250", "Fantic XX 125" i "300 ccm"
  let displacementCc = null;
  const ccPatterns = [
    /\b(?:sx[\s\-]?f|sxf|exc[\s\-]?f|excf|xc[\s\-]?f[\s\-]?w|xcf[\s\-]?w|xc[\s\-]?w|xcw|xc[\s\-]?f|xcf|yz[\s\-]?f|yzf|kx[\s\-]?f|kxf|rm[\s\-]?z|rmz|sx|exc|tc|fc|te|fe|ec|mc|crf|cr|yz|wr|kx|rm|rr|xef|xe|xx)\s*[\-]?\s*(50|65|85|125|150|200|250|300|350|390|400|430|450|480|500|501|520|525|530)\s*[frx]?\b/i,
    /\b(?:ktm|husqvarna|gas\s*gas|gasgas|fantic|beta|yamaha|honda|kawasaki|suzuki)\s+(?:[a-z\-]{1,7}\s+)?(50|65|85|125|150|200|250|300|350|390|400|430|450|480|500|501|520|525|530)\b/i,
    /\b(50|65|85|125|150|200|250|300|350|390|400|430|450|480|500|501|520|525|530)\s*(?:ccm|cc|cm3|kubik)/i
  ];
  for (const src of [titleClean, rawClean]) {
    for (const rx of ccPatterns) {
      const m = src.match(rx);
      if (m) {
        displacementCc = Number.parseInt(m[1], 10);
        break;
      }
    }
    if (displacementCc) break;
  }

  if (detectedBrand && modelLine) {
    detectedModel = displacementCc ? `${detectedBrand} ${modelLine} ${displacementCc}` : `${detectedBrand} ${modelLine}`;
  } else if (detectedBrand) {
    detectedModel = displacementCc ? `${detectedBrand} ${displacementCc}` : detectedBrand;
  }

  // Ročník (1970–2027)
  let year = null;
  const yearMatch =
    rawClean.match(/(?:ro[čc]n[ií]k|r\.?\s*v\.?|rok|model|mod\.?)\s*[:\-]?\s*(19[7-9]\d|20[0-2]\d)\b/i) ||
    titleClean.match(/\b(19[7-9]\d|20[0-2]\d)\b/) ||
    rawClean.match(/\b(19[7-9]\d|20[0-2]\d)\b/);
  if (yearMatch) {
    const parsedYear = Number.parseInt(yearMatch[1], 10);
    if (parsedYear >= 1970 && parsedYear <= 2027) {
      year = parsedYear;
    }
  }

  // Motohodiny (odlišit celkový nájezd od "před 15 mth po GO")
  let mth = null;
  let rebuiltMthAgo = null;
  const rebuiltMatch = rawClean.match(/(?:p[rř]ed|po\s*go\s*p[rř]ed|najeto\s*po\s*go)\s*(\d{1,3})\s*(?:mth|mh|h)\b/i);
  if (rebuiltMatch) {
    rebuiltMthAgo = Number.parseInt(rebuiltMatch[1], 10);
  }

  const mthRegex = /(?:celkem|n[aá]jezd|najeto|m[aá])?\s*(\d{1,4})\s*(?:mth|mh|motohodin(?:y)?)\b/gi;
  let mm;
  while ((mm = mthRegex.exec(rawClean)) !== null) {
    const prefix = rawClean.slice(Math.max(0, mm.index - 18), mm.index);
    if (/(?:p[rř]ed|po\s*go|výměna|olej)/i.test(prefix)) continue;
    const val = Number.parseInt(mm[1], 10);
    if (val > 0 && val <= 1500) {
      mth = val;
      break;
    }
  }

  // Mechanický a vzhledový stav motorky
  const nonRunningRx = /\b(?:nepoj[ií]zdn[áaéýy]|potkan[áaéýy]|zad[rř]en[áaéýy]|zape[cč]en[áaéýy]|vr[sš]ek\s+na\s+v[yý]m[eě]nu|motor\s+ko\b|motor\s+na\s+opravu|klepe\s+v\s+motoru|klepe\b|bez\s+komprese|praskl[yý]\s+(?:blok|karter)|rozebran[áaéýy]|v\s+krabic[ií]ch|nutn[áa]\s+oprava|na\s+opravu|havarovan[áaéýy]|bouran[áaéýy]|nestartuje|nejede|z[aá]vada\s+motoru)\b/;
  const isNonRunning = nonRunningRx.test(fullNorm);

  const wornVisualRx = /\b(?:hor[sš][ií]\s+plasty|popraskan[ée]\s+plasty|praskl[ée]\s+plasty|zlomen[ée]\s+plasty|bez\s+plast[uů]|orezl[áaéýy]|rezav[áaéýy]|prom[aá][cč]kl[ée]\s+koleno|ohl[áaéýy]\s+[rř][ií]d[ií]tka|zanedban[áaéýy]|ol[aá]man[áaéýy])\b/;
  const normalVisualRx = /\b(?:b[eě][zž]n[ée]\s+op[o]t[rř]eben[ií]|zn[aá]mky\s+pou[zž][ií]v[aá]n[ií]|[sš]kr[aá]bance|do[sš]krkan[ée]|od[eě]rk[ya]|od[rř]en[áaéýy]|kosmetick[ée]\s+vady|kosmetika|hobby\s+jet[áa])\b/;
  const excellentVisualRx = /\b(?:top\s+stav|jako\s+nov[áaéýy]|z[aá]novn[ií]|kr[aá]sn[yýáa]\s+stav|moc\s+p[eě]kn[yýáa]\s+stav|p[eě]kn[yýáa]\s+stav|velice\s+p[eě]kn[áa]|super\s+stav|udr[zž]ovan[áaéýy]|le[sš]t[eě]nka|gar[aá][zž]ovan[áa]|nov[ée]\s+plasty|nov[ée]\s+polepy|bez\s+[sš]kr[aá]banc[uů]|100%\s*stav)\b/;

  let visualTier = 'unspecified';
  let visualCondition = 'Vzhled neuveden (ověřit foto)';
  if (wornVisualRx.test(fullNorm)) {
    visualTier = 'worn';
    visualCondition = 'Horší vzhled / kosmetické vady';
  } else if (normalVisualRx.test(fullNorm)) {
    visualTier = 'normal';
    visualCondition = 'Běžné opotřebení / kosmetika';
  } else if (excellentVisualRx.test(fullNorm)) {
    visualTier = 'excellent';
    visualCondition = 'Výborný / zachovalý vzhled';
  }

  let mechanicalCondition = 'Pojízdná (neuvedeny závady)';
  if (isNonRunning) {
    mechanicalCondition = 'Nepojízdná / nutná oprava motoru';
  } else if (/\b(?:po\s+go|po\s+gener[aá]lce|v[yý]m[eě]na\s+p[ií]stu|nov[yý]\s+p[ií]st|p[rř]ipraven[áa]\s+na\s+(?:j[ií]zdu|sez[oó]nu)|bez\s+investic)\b/.test(fullNorm)) {
    mechanicalCondition = 'Po servisu / připravená k jízdě';
  }

  return {
    brand: detectedBrand,
    model: detectedModel,
    modelLine,
    bikeType,
    displacementCc,
    year,
    mth,
    rebuiltMthAgo,
    isPreferredBrand,
    baseTable,
    isNonRunning,
    visualTier,
    visualCondition,
    mechanicalCondition
  };
}

export function evaluateMotoCross(listing, options = {}) {
  const watchlist = options.watchlist || {};
  const filterResult = filterListingByMode(listing, { ...watchlist, mode: 'moto_cross' });
  if (!filterResult.accepted) {
    return {
      mode: 'moto_cross',
      filteredOut: true,
      filterReason: filterResult.reason,
      score: 0,
      recommendation: 'Vyřazeno filtrem'
    };
  }

  const rates = options.rates || DEFAULT_RATES;
  const fullText = `${listing.title || ''}\n${listing.description || ''}`;
  const specs = extractMotoSpecs(fullText);

  let buyPriceCzk = Number.isFinite(listing.priceCzk) ? listing.priceCzk : null;
  if (buyPriceCzk === null && listing.priceText) {
    buyPriceCzk = parsePriceFromText(listing.priceText, listing.currency || 'CZK', rates).amountCzk;
  }
  if (buyPriceCzk === null) {
    buyPriceCzk = extractPriceFromDescription(fullText, listing.currency || 'CZK', rates)?.amountCzk ?? null;
  }

  // Výpočet referenční tržní ceny v ČR (realistický ceník + živé tržní srovnání ostatních stejných motorek)
  let base2024 = 128000;
  if (specs.baseTable) {
    if (specs.displacementCc && specs.baseTable[specs.displacementCc]) {
      base2024 = specs.baseTable[specs.displacementCc];
    } else {
      const vals = Object.values(specs.baseTable);
      base2024 = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
    }
  } else if (specs.displacementCc) {
    base2024 = specs.displacementCc >= 300 ? 152000 : specs.displacementCc >= 200 ? 132000 : 112000;
  }

  // Staré karburátorové generace (520/525/530) nebo inzerát bez roku výroby oceňuj konzervativněji
  const inferredLegacyYear = (specs.displacementCc === 520 || specs.displacementCc === 525) ? 2006 : specs.displacementCc === 530 ? 2009 : 2015;
  const refYear = specs.year || inferredLegacyYear;
  let catalogAvgCzk = Math.round(base2024 * getMotoYearValueFactor(refYear));
  const minFloor = refYear < 2000 ? 22000 : 35000;
  catalogAvgCzk = Math.max(minFloor, Math.round(catalogAvgCzk / 1000) * 1000);

  // Kontrola ostatních stejných nebo příbuzných motorek v podobném či vzdálenějším ročníku (Bazoš + Sbazar)
  const marketComps = (options.compPool || options.compIndex)
    ? lookupMarketCompsForMoto(
        specs,
        listing.id,
        options.compPool || [],
        options.compIndex || null,
        { url: listing.url || null, title: listing.title || '', buyPriceCzk }
      )
    : null;

  let marketAvgCzk = catalogAvgCzk;
  if (marketComps && marketComps.compsCount >= 3) {
    const tierWeight = marketComps.matchTier === 'wide_years_any_age'
      ? 0.35
      : marketComps.matchTier === 'peer_class_year'
        ? 0.50
        : marketComps.matchTier === 'exact_wide_years'
          ? 0.65
          : 0.75;
    marketAvgCzk = Math.round(((catalogAvgCzk * (1 - tierWeight)) + (marketComps.medianCzk * tierWeight)) / 500) * 500;
  } else if (marketComps && marketComps.compsCount >= 2) {
    const weight2 = marketComps.matchTier === 'wide_years_any_age' ? 0.28 : 0.30;
    marketAvgCzk = Math.round(((catalogAvgCzk * (1 - weight2)) + (marketComps.medianCzk * weight2)) / 500) * 500;
  }

  if (specs.mth !== null) {
    if (specs.mth <= 60) marketAvgCzk = Math.round(marketAvgCzk * 1.04);
    else if (specs.mth >= 180) marketAvgCzk = Math.round(marketAvgCzk * 0.90);
    else if (specs.mth >= 130) marketAvgCzk = Math.round(marketAvgCzk * 0.95);
  }

  // Úprava podle vzhledu a mechanického stavu
  if (specs.visualTier === 'excellent') {
    marketAvgCzk = Math.round(marketAvgCzk * 1.04);
  } else if (specs.visualTier === 'normal') {
    marketAvgCzk = Math.round(marketAvgCzk * 0.97);
  } else if (specs.visualTier === 'worn') {
    marketAvgCzk = Math.round(marketAvgCzk * 0.90);
  }

  let estimatedRepairCostCzk = 0;
  if (specs.isNonRunning) {
    estimatedRepairCostCzk = Math.max(25000, Math.round(marketAvgCzk * 0.42 / 1000) * 1000);
    marketAvgCzk = Math.max(15000, marketAvgCzk - estimatedRepairCostCzk);
  }

  marketAvgCzk = Math.max(15000, Math.round(marketAvgCzk / 500) * 500);
  const quickSalePriceCzk = computeQuickSalePrice(marketAvgCzk, 500);

  let savingsCzk = null;
  let quickSaleSavingsCzk = null;
  let discountPct = null;
  let recommendation = 'Ověřit cenu';
  let score = 50;

  if (buyPriceCzk !== null && buyPriceCzk > 0) {
    savingsCzk = marketAvgCzk - buyPriceCzk;
    quickSaleSavingsCzk = quickSalePriceCzk - buyPriceCzk;
    discountPct = Math.round((savingsCzk / Math.max(1, marketAvgCzk)) * 100);

    if (specs.isNonRunning) {
      recommendation = 'Nepojízdná / nutná oprava';
      score = Math.round(clamp(28 + (discountPct * 0.25), 10, 38));
    } else if (specs.year && specs.year < 2003) {
      recommendation = 'Starší ročník / veterán';
      score = Math.round(clamp(45 + discountPct * 0.4, 15, 65));
    } else {
      if (discountPct >= 20) recommendation = 'Výhodná koupě';
      else if (discountPct >= 10) recommendation = 'Dobrá cena';
      else if (discountPct >= -8) recommendation = 'Běžná cena';
      else recommendation = 'Předražené';

      const ktmBonus = specs.brand === 'KTM' ? 6 : specs.isPreferredBrand ? 3 : 0;
      const mthBonus = specs.mth !== null && specs.mth <= 95 ? 4 : 0;
      const unknownYearPenalty = specs.year ? 0 : -10;
      const visualBonus = specs.visualTier === 'excellent' ? 4 : specs.visualTier === 'worn' ? -10 : specs.visualTier === 'normal' ? -2 : 0;
      const priceScore = clamp(discountPct * 1.45, -32, 42);
      score = Math.round(clamp(48 + priceScore + ktmBonus + mthBonus + visualBonus + unknownYearPenalty, 10, 99));
    }
  }

  const stateNote = specs.isNonRunning
    ? ` ⚠️ ${specs.mechanicalCondition} (odhad opravy ~${formatCzk(estimatedRepairCostCzk)}).`
    : ` Vzhled: ${specs.visualCondition}.`;

  const compsNote = marketComps?.compsCount
    ? (marketComps.matchTier === 'wide_years_any_age'
      ? ` (přepočteno z ${marketComps.compsCount} inzerátů jiných r.v.)`
      : marketComps.matchTier === 'peer_class_year'
        ? ` (srovnáno ${marketComps.compsCount} podobných r.v.)`
        : ` (z ${marketComps.compsCount} stejných inzerátů)`)
    : ' (málo kusů na trhu – ČR ceník dle r.v.)';

  const quickNote = Number.isFinite(quickSaleSavingsCzk)
    ? (quickSaleSavingsCzk >= 0
      ? ` (zisk prodá se hned: +${formatCzk(quickSaleSavingsCzk)})`
      : ` (nad „prodá se hned“ o ${formatCzk(Math.abs(quickSaleSavingsCzk))})`)
    : '';

  const summaryReason = buyPriceCzk
    ? `${specs.model || 'Cross/Enduro'} (${specs.year || 'neznámý r.v.'}${specs.mth ? `, ${specs.mth} mth` : ''}) – prodá se hned (-20 %): ${formatCzk(quickSalePriceCzk)}${quickNote}, trh ~${formatCzk(marketAvgCzk)}${compsNote}.${stateNote}`
    : `${specs.model || 'Cross/Enduro'} – cena neuvedena, prodá se hned (-20 %): ${formatCzk(quickSalePriceCzk)}, trh ~${formatCzk(marketAvgCzk)}${compsNote}.${stateNote}`;

  const seasonalPricing = computeSeasonalPricing({
    mode: 'moto_cross',
    baseMarketCzk: marketAvgCzk,
    buyPriceCzk,
    specs,
    title: listing.title || '',
    nowMs: options.nowMs ?? Date.now()
  });

  return {
    mode: 'moto_cross',
    filteredOut: false,
    filterReason: null,
    buyPriceCzk,
    brand: specs.brand,
    model: specs.model,
    modelLine: specs.modelLine,
    bikeType: specs.bikeType,
    displacementCc: specs.displacementCc,
    year: specs.year,
    mth: specs.mth,
    rebuiltMthAgo: specs.rebuiltMthAgo,
    isPreferredBrand: specs.isPreferredBrand,
    isNonRunning: specs.isNonRunning,
    estimatedRepairCostCzk,
    visualTier: specs.visualTier,
    visualCondition: specs.visualCondition,
    mechanicalCondition: specs.mechanicalCondition,
    marketAvgCzk,
    marketMedianCzk: marketAvgCzk,
    quickSalePriceCzk,
    quickSaleSavingsCzk,
    marketComps,
    seasonalPricing,
    savingsCzk,
    discountPct,
    recommendation,
    score,
    summaryReason
  };
}

export function evaluateGeneralDeal(listing, watchlist = {}, options = {}) {
  const filterResult = filterListingByMode(listing, { ...watchlist, mode: 'general' });
  if (!filterResult.accepted) {
    return {
      mode: 'general',
      filteredOut: true,
      filterReason: filterResult.reason,
      score: 0,
      recommendation: 'Vyřazeno filtrem'
    };
  }

  const rates = options.rates || DEFAULT_RATES;
  const fullText = `${listing.title || ''}\n${listing.description || ''}`;
  const norm = normalizeText(fullText);

  let buyPriceCzk = Number.isFinite(listing.priceCzk) ? listing.priceCzk : null;
  if (buyPriceCzk === null && listing.priceText) {
    buyPriceCzk = parsePriceFromText(listing.priceText, listing.currency || 'CZK', rates).amountCzk;
  }
  if (buyPriceCzk === null) {
    buyPriceCzk = extractPriceFromDescription(fullText, listing.currency || 'CZK', rates)?.amountCzk ?? null;
  }
  if (Number.isFinite(listing.shippingCzk) && listing.shippingCzk > 0 && buyPriceCzk !== null) {
    buyPriceCzk += listing.shippingCzk;
  }

  const queries = Array.isArray(watchlist.queries) ? watchlist.queries : watchlist.query ? [watchlist.query] : [];
  const matchedQuery = queries.find((q) => {
    const tokens = normalizeText(q).split(' ').filter(Boolean);
    return tokens.length > 0 && tokens.every((t) => norm.includes(t));
  }) || null;

  const subject = classifyGeneralSubject(listing);
  const marketComps = (options.compPool || options.compIndex)
    ? lookupMarketCompsForGeneral(subject, listing.id, options.compPool || [], options.compIndex || null)
    : null;

  // Nikdy nevymýšlej falešnou tržní cenu z obecného maxPriceCzk! Použij reálné srovnání trhu nebo katalog produktu.
  let marketMedianCzk = null;
  if (marketComps && marketComps.compsCount >= 3) {
    marketMedianCzk = marketComps.medianCzk;
  } else if (marketComps && marketComps.compsCount >= 1 && subject?.catalogCzk) {
    marketMedianCzk = Math.round(((marketComps.medianCzk * 0.65) + (subject.catalogCzk * 0.35)) / 100) * 100;
  } else if (subject?.catalogCzk) {
    marketMedianCzk = subject.catalogCzk;
  } else if (marketComps?.medianCzk) {
    marketMedianCzk = marketComps.medianCzk;
  }

  const explicitTarget = Number.isFinite(watchlist.targetPriceCzk) && watchlist.targetPriceCzk > 0
    ? watchlist.targetPriceCzk
    : null;
  const referenceBenchmarkCzk = marketMedianCzk || explicitTarget;
  const quickSalePriceCzk = marketMedianCzk
    ? computeQuickSalePrice(marketMedianCzk, 50)
    : (explicitTarget ? computeQuickSalePrice(explicitTarget, 50) : null);

  let savingsCzk = null;
  let quickSaleSavingsCzk = null;
  let discountPct = null;
  let recommendation = 'Bez srovnání trhu';
  let score = matchedQuery ? 52 : 45;

  if (buyPriceCzk !== null && buyPriceCzk > 0 && referenceBenchmarkCzk) {
    savingsCzk = referenceBenchmarkCzk - buyPriceCzk;
    quickSaleSavingsCzk = quickSalePriceCzk ? (quickSalePriceCzk - buyPriceCzk) : null;
    discountPct = Math.round((savingsCzk / Math.max(1, referenceBenchmarkCzk)) * 100);

    if (quickSalePriceCzk && buyPriceCzk <= quickSalePriceCzk) {
      recommendation = 'Výhodná cena';
    } else if (discountPct >= 8 || (explicitTarget && buyPriceCzk <= explicitTarget * 0.85)) {
      recommendation = 'Dobrá cena';
    } else if (discountPct >= -8) {
      recommendation = 'Běžná cena';
    } else {
      recommendation = 'Nad trhem';
    }

    score = Math.round(clamp(50 + discountPct * 1.45 + (matchedQuery ? 6 : 0), 12, 98));
  } else if (buyPriceCzk === null) {
    recommendation = 'Ověřit cenu';
  }

  const compsLabel = marketComps?.compsCount
    ? ` (z ${marketComps.compsCount} stejných inzerátů)`
    : subject?.label
      ? ` (${subject.label})`
      : '';

  let summaryReason = '';
  if (marketMedianCzk && buyPriceCzk) {
    summaryReason = `Prodá se hned (-20 %): ${formatCzk(quickSalePriceCzk)} (trh ~${formatCzk(marketMedianCzk)}${compsLabel}). ${quickSaleSavingsCzk >= 0 ? `Zisk prodá se hned: +${formatCzk(quickSaleSavingsCzk)}` : `Nad „prodá se hned“ o ${formatCzk(Math.abs(quickSaleSavingsCzk))}`}.`;
  } else if (explicitTarget && buyPriceCzk) {
    summaryReason = `Cena ${formatCzk(buyPriceCzk)} vs zadaný strop ${formatCzk(explicitTarget)} (prodá se hned -20 %: ${formatCzk(quickSalePriceCzk)}).`;
  } else {
    summaryReason = `Nalezeno pro „${matchedQuery || listing.title}“ – zatím bez dostatku stejných inzerátů pro tržní medián.`;
  }

  const seasonalBase = marketMedianCzk || explicitTarget || buyPriceCzk || null;
  const seasonalPricing = seasonalBase
    ? computeSeasonalPricing({
        mode: 'general',
        baseMarketCzk: seasonalBase,
        buyPriceCzk,
        subjectType: subject?.type || null,
        title: `${listing.title || ''} ${subject?.label || ''}`.trim(),
        nowMs: options.nowMs ?? Date.now()
      })
    : null;

  return {
    mode: 'general',
    filteredOut: false,
    filterReason: null,
    buyPriceCzk,
    targetPriceCzk: explicitTarget,
    subjectType: subject?.type || null,
    subjectLabel: subject?.label || null,
    marketMedianCzk,
    quickSalePriceCzk,
    quickSaleSavingsCzk,
    marketComps,
    seasonalPricing,
    matchedQuery,
    savingsCzk,
    discountPct,
    recommendation,
    score,
    summaryReason
  };
}

/**
 * Přísný filtr „fakt cheap“: propustí jen inzeráty pod hranicí 100% rychlého prodeje (-20 %)
 * nebo s opravdu výrazným čistým ziskem / slevou.
 */
export function isFaktCheapDeal(evaluation, watchlist = {}) {
  if (!evaluation || evaluation.filteredOut) {
    return { accepted: false, reason: evaluation?.filterReason || 'Vyřazeno filtrem' };
  }

  const minScore = Number.isFinite(Number(watchlist.notifyMinScore))
    ? Math.max(65, Number(watchlist.notifyMinScore))
    : (evaluation.mode === 'moto_cross' ? 72 : evaluation.mode === 'general' ? 75 : 70);

  if (evaluation.mode === 'pc_flip') {
    if (!evaluation.looksLikeCompletePc || (evaluation.explicitPartsCount ?? 0) < 2) {
      return { accepted: false, reason: 'Chybí více komponent kompletního PC (pravděpodobně samostatný díl)' };
    }
    if (!evaluation.buyPriceCzk || evaluation.buyPriceCzk <= 0) {
      return { accepted: false, reason: 'Chybí pevná cena (nelze ověřit, že je PC fakt cheap)' };
    }
    if (evaluation.recommendation === 'Nedostatek dat' || evaluation.recommendation === 'Nevýhodné') {
      return { accepted: false, reason: `Není fakt cheap (${evaluation.recommendation})` };
    }
    const quickProfit = Number(evaluation.quickSaleProfitCzk ?? -999999);
    const netProfit = Number(evaluation.netProfitCzk ?? 0);
    const roiPct = Number(evaluation.roiPct ?? 0);
    const scoreOk = (evaluation.score ?? 0) >= minScore;
    const bargainOk = quickProfit >= 350 || (netProfit >= 1800 && roiPct >= 22);
    if (!scoreOk || !bargainOk) {
      return {
        accepted: false,
        reason: `Malý zisk pro 100% prodej (${quickProfit} Kč při -20 %, skóre ${evaluation.score})`
      };
    }
    return { accepted: true, reason: null };
  }

  if (evaluation.mode === 'moto_cross') {
    if (evaluation.isNonRunning) {
      return { accepted: false, reason: 'Nepojízdná nebo zadřená motorka' };
    }
    if (!evaluation.year) {
      return { accepted: false, reason: 'Chybí ročník (nelze spolehlivě určit tržní cenu)' };
    }
    if (!evaluation.buyPriceCzk || evaluation.buyPriceCzk <= 0) {
      return { accepted: false, reason: 'Chybí cena motorky' };
    }
    const quickSavings = Number(evaluation.quickSaleSavingsCzk ?? -999999);
    const discountPct = Number(evaluation.discountPct ?? 0);
    const savingsCzk = Number(evaluation.savingsCzk ?? 0);
    const scoreOk = (evaluation.score ?? 0) >= minScore;
    const bargainOk = quickSavings >= 0 || (discountPct >= 16 && savingsCzk >= 14000);
    if (!scoreOk || !bargainOk) {
      return {
        accepted: false,
        reason: `Cena není výrazně pod trhem (sleva ${discountPct} %, skóre ${evaluation.score})`
      };
    }
    return { accepted: true, reason: null };
  }

  if (!evaluation.buyPriceCzk || evaluation.buyPriceCzk <= 0) {
    return { accepted: false, reason: 'Chybí cena' };
  }
  const quickSavings = Number(evaluation.quickSaleSavingsCzk ?? -999999);
  if ((evaluation.score ?? 0) < minScore || quickSavings < 0) {
    return { accepted: false, reason: `Nedosahuje hranice fakt cheap (skóre ${evaluation.score})` };
  }
  return { accepted: true, reason: null };
}

export function isOtherCheapDeal(evaluation, watchlist = {}) {
  if (!evaluation || evaluation.filteredOut) {
    return { accepted: false, reason: evaluation?.filterReason || 'Vyřazeno filtrem' };
  }
  if (!evaluation.buyPriceCzk || evaluation.buyPriceCzk <= 0) {
    return { accepted: false, reason: 'Chybí cena' };
  }
  if (evaluation.recommendation === 'Nedostatek dat') {
    return { accepted: false, reason: 'Nedostatek dat' };
  }

  if (evaluation.mode === 'pc_flip') {
    if (!evaluation.looksLikeCompletePc || (evaluation.explicitPartsCount ?? 0) < 2) {
      return { accepted: false, reason: 'Chybí více komponent kompletního PC' };
    }
    const netProfit = Number(evaluation.netProfitCzk ?? -999999);
    const quickProfit = Number(evaluation.quickSaleProfitCzk ?? -999999);
    const roiPct = Number(evaluation.roiPct ?? -999);
    const score = Number(evaluation.score ?? 0);
    if (score >= 45 || netProfit >= -600 || quickProfit >= -2200 || roiPct >= -3) {
      return { accepted: true, reason: null };
    }
    return { accepted: false, reason: `Vyšší cena PC (zisk ${netProfit} Kč, skóre ${score})` };
  }

  if (evaluation.mode === 'moto_cross') {
    if (evaluation.isNonRunning) {
      return { accepted: false, reason: 'Nepojízdná nebo zadřená motorka' };
    }
    const discountPct = Number(evaluation.discountPct ?? -999);
    const savingsCzk = Number(evaluation.savingsCzk ?? -999999);
    const score = Number(evaluation.score ?? 0);
    if ((score >= 46 && discountPct >= -4) || savingsCzk >= -4500 || discountPct >= 0) {
      return { accepted: true, reason: null };
    }
    return { accepted: false, reason: `Vyšší cena motorky (sleva ${discountPct} %, skóre ${score})` };
  }

  const discountPct = Number(evaluation.discountPct ?? -999);
  const score = Number(evaluation.score ?? 0);
  if (score >= 48 || discountPct >= -2) {
    return { accepted: true, reason: null };
  }
  return { accepted: false, reason: `Nedosahuje dobré ceny (skóre ${score})` };
}

export function evaluateListing(listing, watchlist = {}, options = {}) {
  const mode = watchlist.mode || options.mode || 'general';
  const homePostalCode = options.homePostalCode || watchlist.homePostalCode || DEFAULT_HOME_POSTAL_CODE;
  const postalCode = extractPostalCode(listing?.location || '');
  const foreign = isSlovakOrForeignLocation(listing?.location || '', listing?.url || '');
  const country = foreign ? 'SK/EU' : 'CZ';
  const distanceKm = foreign ? null : estimateDistanceKmFromHome(listing?.location || '', homePostalCode);
  const geoMeta = { postalCode, country, distanceKm };
  const nowMs = options.nowMs ?? Date.now();

  let baseEval;
  if (mode === 'pc_flip') {
    const filterResult = filterListingByMode(listing, { ...watchlist, mode: 'pc_flip' });
    if (!filterResult.accepted) {
      return {
        mode: 'pc_flip',
        filteredOut: true,
        filterReason: filterResult.reason,
        score: 0,
        recommendation: 'Vyřazeno filtrem',
        isFaktCheap: false,
        isOtherCheap: false,
        ...geoMeta
      };
    }
    baseEval = { filteredOut: false, filterReason: null, ...evaluatePcFlip(listing, { ...options, nowMs, watchlist }), ...geoMeta };
  } else if (mode === 'moto_cross') {
    baseEval = { ...evaluateMotoCross(listing, { ...options, nowMs, watchlist }), ...geoMeta };
  } else {
    baseEval = { ...evaluateGeneralDeal(listing, watchlist, { ...options, nowMs }), ...geoMeta };
  }

  if (baseEval.filteredOut) {
    return { ...baseEval, isFaktCheap: false, isOtherCheap: false };
  }

  const maxAllowed = Number(watchlist.maxPriceCzk);
  const minAllowed = Number(watchlist.minPriceCzk);
  if (Number.isFinite(baseEval.buyPriceCzk) && baseEval.buyPriceCzk > 0) {
    if (Number.isFinite(maxAllowed) && maxAllowed > 0 && baseEval.buyPriceCzk > maxAllowed) {
      return {
        ...baseEval,
        filteredOut: true,
        filterReason: `Cena nad limitem (${Math.round(baseEval.buyPriceCzk)} > ${Math.round(maxAllowed)} Kč)`,
        score: 0,
        recommendation: 'Vyřazeno filtrem',
        isFaktCheap: false,
        isOtherCheap: false
      };
    }
    if (Number.isFinite(minAllowed) && minAllowed > 0 && baseEval.buyPriceCzk < minAllowed) {
      return {
        ...baseEval,
        filteredOut: true,
        filterReason: `Cena pod limitem (${Math.round(baseEval.buyPriceCzk)} < ${Math.round(minAllowed)} Kč)`,
        score: 0,
        recommendation: 'Vyřazeno filtrem',
        isFaktCheap: false,
        isOtherCheap: false
      };
    }
  }

  const listingAge = analyzeListingAge(listing, baseEval, nowMs);
  const adjustedScore = listingAge.scoreDelta
    ? Math.round(clamp((baseEval.score ?? 50) + listingAge.scoreDelta, 8, 99))
    : baseEval.score;

  let staleQuickSaleCapped = false;
  let adjustedQuickSalePriceCzk = baseEval.quickSalePriceCzk;
  let adjustedQuickSaleSavingsCzk = baseEval.quickSaleSavingsCzk;
  let adjustedQuickSaleProfitCzk = baseEval.quickSaleProfitCzk;
  let adjustedSummaryReason = baseEval.summaryReason;

  if (
    Number.isFinite(listingAge?.ageDays) &&
    listingAge.ageDays >= 21 &&
    Number.isFinite(baseEval.buyPriceCzk) &&
    baseEval.buyPriceCzk > 0 &&
    ((Number.isFinite(baseEval.quickSaleSavingsCzk) && baseEval.quickSaleSavingsCzk > 0) ||
      (Number.isFinite(baseEval.quickSaleProfitCzk) && baseEval.quickSaleProfitCzk > 0))
  ) {
    staleQuickSaleCapped = true;
    adjustedQuickSalePriceCzk = Math.min(baseEval.quickSalePriceCzk ?? baseEval.buyPriceCzk, baseEval.buyPriceCzk);
    if (Number.isFinite(baseEval.quickSaleSavingsCzk)) adjustedQuickSaleSavingsCzk = 0;
    if (Number.isFinite(baseEval.quickSaleProfitCzk)) adjustedQuickSaleProfitCzk = 0;
    adjustedSummaryReason = `${baseEval.summaryReason || ''} ⚠️ Inzerát už visí ${listingAge.ageDays} dní bez kupce — za vyšší cenu se ‚hned‘ neprodá (spíš nutno smlouvat).`.trim();
  }

  const enriched = {
    ...baseEval,
    score: adjustedScore,
    listingAge,
    staleQuickSaleCapped,
    quickSalePriceCzk: adjustedQuickSalePriceCzk,
    quickSaleSavingsCzk: adjustedQuickSaleSavingsCzk,
    quickSaleProfitCzk: adjustedQuickSaleProfitCzk,
    summaryReason: adjustedSummaryReason
  };
  const resaleLiquidity = evaluateSaleDifficulty(enriched, listing, { nowMs });
  enriched.resaleLiquidity = resaleLiquidity;
  const faktCheap = isFaktCheapDeal(enriched, watchlist).accepted;
  const otherCheap = !faktCheap && isOtherCheapDeal(enriched, watchlist).accepted;

  return {
    ...enriched,
    isFaktCheap: faktCheap,
    isOtherCheap: otherCheap
  };
}

/**
 * Odhadne, jak těžké bude položku dále prodat (likvidita, očekávaná doba prodeje a důvody).
 */
export function evaluateSaleDifficulty(evalRes, listing = null, options = {}) {
  if (!evalRes || evalRes.filteredOut) return null;

  const nowMs = options.nowMs ?? Date.now();
  const season = getSeasonKeyFromTime(nowMs);
  const ageDays = evalRes.listingAge?.ageDays ?? null;
  const reasons = [];
  let score = 56;

  if (evalRes.mode === 'moto_cross') {
    score = 60;
    if (evalRes.isNonRunning) {
      score = 18;
      reasons.push('nepojízdnou/zadřenou koupí jen mechanik s velkou slevou');
    } else {
      if (evalRes.isPreferredBrand) {
        score += 8;
      } else if (evalRes.brand) {
        score -= 5;
        reasons.push(`užší okruh kupců pro ${evalRes.brand}`);
      }

      const cc = evalRes.displacementCc;
      if (cc && (cc <= 65 || cc >= 500)) {
        score -= 9;
        reasons.push(cc <= 65 ? 'dětská kubatura má užší cílovku' : 'velkoobjemové 500+ cc se prodává pomaleji');
      } else if (cc && cc >= 125 && cc <= 350) {
        score += 5;
      }

      if (!evalRes.year) {
        score -= 10;
        reasons.push('neuvedený ročník budí nedůvěru');
      } else if (evalRes.year < 2005) {
        score -= 22;
        reasons.push(`starší ročník (${evalRes.year}) se prodává pomaleji`);
      } else if (evalRes.year >= 2018) {
        score += 7;
      }

      if (evalRes.mth >= 170) {
        score -= 10;
        reasons.push(`vyšší nájezd (${evalRes.mth} mth)`);
      } else if (evalRes.mth && evalRes.mth <= 80) {
        score += 5;
      }

      if (evalRes.visualTier === 'worn') {
        score -= 10;
        reasons.push('horší plasty/kosmetika snižují zájem');
      }

      if (season === 'spring') {
        score += 10;
        reasons.push('jarní špička poptávky');
      } else if (season === 'winter') {
        score -= 12;
        reasons.push('zimní sezóna (méně kupců, leda pod cenou)');
      }

      if (Number.isFinite(evalRes.quickSaleSavingsCzk) && evalRes.quickSaleSavingsCzk >= 0) {
        score += 16;
        reasons.push('cena pod „prodá se hned (-20 %)“ láká ihned');
      } else if (Number.isFinite(evalRes.savingsCzk) && evalRes.savingsCzk < 0) {
        score -= 14;
        reasons.push('cena nad trhem bez slevy brzdí prodej');
      }

      if ((evalRes.marketComps?.compsCount ?? 0) >= 10) {
        score -= 6;
        reasons.push(`větší konkurence (${evalRes.marketComps.compsCount} podobných v inzerci)`);
      }
      if (Number.isFinite(ageDays) && ageDays >= 30) {
        score -= 12;
        reasons.push(`už visí ${ageDays} dní bez kupce`);
      }
    }
  } else if (evalRes.mode === 'pc_flip') {
    score = 58;
    const gpuName = String(evalRes.partsBreakdown?.find((p) => p.key === 'gpu')?.detectedName || '');
    const isModernGpu = /\b(?:rtx|rx\s*[67]\d{3}|gtx\s*16\d{2})\b/i.test(gpuName);
    const hasGpu = !/integrovan/i.test(gpuName) && gpuName && gpuName !== '—';
    const pcAge = evalRes.releaseYear ? (2026 - evalRes.releaseYear) : null;

    if (!hasGpu || (pcAge !== null && pcAge >= 9)) {
      score -= 20;
      reasons.push('starší/kancelářská sestava bez silné herní GPU leží déle');
    } else if (isModernGpu) {
      score += 12;
      reasons.push('žádaná herní GPU pro rychlý odprodej');
    }

    if (Number.isFinite(evalRes.quickSaleProfitCzk) && evalRes.quickSaleProfitCzk >= 500) {
      score += 15;
      reasons.push('prostor pro slevu „prodá se hned (-20 %)“');
    } else if (Number.isFinite(evalRes.netProfitCzk) && evalRes.netProfitCzk < 0) {
      score -= 15;
      reasons.push('vysoká nákupní cena bez marže');
    }

    if (season === 'winter') score += 5;
    else if (season === 'summer') score -= 6;

    if (Number.isFinite(ageDays) && ageDays >= 30) {
      score -= 10;
      reasons.push(`inzerát už visí ${ageDays} dní`);
    }
  } else {
    score = 56;
    if (Number.isFinite(evalRes.quickSaleSavingsCzk) && evalRes.quickSaleSavingsCzk >= 0) {
      score += 18;
      reasons.push('výhodně pod „prodá se hned (-20 %)“');
    } else if (Number.isFinite(evalRes.discountPct) && evalRes.discountPct < -5) {
      score -= 14;
      reasons.push('cena nad tržním průměrem');
    }
    if ((evalRes.marketComps?.compsCount ?? 0) >= 8) {
      score -= 6;
    }
    if (Number.isFinite(ageDays) && ageDays >= 30) {
      score -= 10;
      reasons.push(`leží na bazaru už ${ageDays} dní`);
    }
  }

  score = Math.round(clamp(score, 5, 99));
  let level = 'medium';
  let badgeLabel = 'Střední prodej';
  let estimatedDaysText = 'obvykle 2–5 týdnů';
  if (score >= 68) {
    level = 'easy';
    badgeLabel = 'Snadný prodej';
    estimatedDaysText = 'obvykle 3–14 dní';
  } else if (score < 44) {
    level = 'hard';
    badgeLabel = 'Těžký prodej';
    estimatedDaysText = 'obvykle 1–3+ měsíce';
  }

  const picked = reasons.slice(0, 2);
  const reasonCs = picked.length ? picked.join('; ') : 'standardní poptávka v této kategorii';
  return {
    level,
    badgeLabel,
    estimatedDaysText,
    score,
    reasonCs,
    summaryCs: `${badgeLabel} (${estimatedDaysText}) — ${reasonCs}`
  };
}
