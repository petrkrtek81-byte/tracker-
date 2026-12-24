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
import { filterListingByMode, normalizeText } from './filters.js';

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
  const raw = String(text || '');
  const currentYear = getCurrentYear(options);

  let cpu = null;
  for (const entry of CPU_CATALOG) {
    if (entry.regex.test(raw)) {
      cpu = {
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
      detectedName: 'Integrovaná grafika (iGPU)',
      brand: 'iGPU',
      releaseYear: cpu?.releaseYear || null,
      estimatedCzk: 0,
      inferred: false,
      sourceText: 'iGPU'
    };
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

  const wholePcEstimateCzk = Math.round((partsSumCzk * wholeMultiplier) / 50) * 50;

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
  let roiPct = null;
  let recommendation = 'Nevýhodné';
  let score = 20;

  if (partsSumCzk === 0 || (!extracted.cpu && !extracted.gpu)) {
    recommendation = 'Nedostatek dat';
    score = 25;
  } else if (buyPriceCzk === null || buyPriceCzk <= 0) {
    recommendation = 'Ověřit cenu';
    score = 52;
  } else {
    profitWholeCzk = wholePcEstimateCzk - buyPriceCzk - wholeFeesCzk;
    profitPartsCzk = partsSumCzk - buyPriceCzk - partsFeesCzk;
    netProfitCzk = Math.max(profitWholeCzk, profitPartsCzk);
    roiPct = Math.round((netProfitCzk / buyPriceCzk) * 100);

    if (netProfitCzk < pcConfig.minProfitCzk || roiPct < pcConfig.minRoiPct) {
      recommendation = 'Nevýhodné';
    } else if (profitWholeCzk >= profitPartsCzk) {
      recommendation = 'Prodat v celku';
    } else {
      recommendation = 'Rozprodat na díly';
    }

    const profitScore = clamp((netProfitCzk / 6000) * 45, -20, 48);
    const roiScore = clamp(roiPct * 0.85, 0, 34);
    const clarityBonus = clamp(explicitCount * 3, 0, 18);
    const agePenalty = age >= 8 ? -8 : 0;
    score = Math.round(clamp(20 + profitScore + roiScore + clarityBonus + agePenalty, 5, 99));
  }

  let summaryReason = '';
  if (recommendation === 'Prodat v celku') {
    summaryReason = `Výhodnější prodat v celku: odhad ${formatCzk(wholePcEstimateCzk)}, čistý zisk cca +${formatCzk(profitWholeCzk)} (ROI ${roiPct}%).`;
  } else if (recommendation === 'Rozprodat na díly') {
    summaryReason = `Výhodnější rozprodat na díly: součet dílů ${formatCzk(partsSumCzk)} vs. v celku ${formatCzk(wholePcEstimateCzk)}, čistý zisk cca +${formatCzk(profitPartsCzk)}.`;
  } else if (recommendation === 'Nevýhodné') {
    summaryReason = `Nízký nebo záporný zisk (${netProfitCzk >= 0 ? '+' : ''}${formatCzk(netProfitCzk)} při ceně ${formatCzk(buyPriceCzk)}).`;
  } else if (recommendation === 'Ověřit cenu') {
    const targetBuy = Math.round(Math.max(wholePcEstimateCzk, partsSumCzk) * 0.72 / 100) * 100;
    summaryReason = `Cena není uvedena. Pro dobrý flip cílit na nákup do ${formatCzk(targetBuy)}.`;
  } else {
    summaryReason = 'V textu chybí konkrétní označení CPU a GPU pro spolehlivé nacenění.';
  }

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
    roiPct,
    recommendation,
    score,
    summaryReason
  };
}

/**
 * Extrakce údajů o cross / enduro motorce.
 */
export function extractMotoSpecs(text) {
  const raw = String(text || '');
  const norm = normalizeText(raw);

  let detectedBrand = null;
  let detectedModel = null;
  let modelLine = null;
  let bikeType = 'mx';
  let baseTable = null;
  let isPreferredBrand = false;

  for (const brandEntry of MOTO_CATALOG) {
    const brandRx = new RegExp(`\\b${brandEntry.brand.toLowerCase()}\\b`, 'i');
    const hasBrandWord = brandRx.test(norm);

    for (const model of brandEntry.models) {
      if (model.regex.test(raw) && (hasBrandWord || brandEntry.brand === 'KTM' || /^(?:crf|yz|kx|rm|tc|fc|te|fe|ec|mc)/i.test(model.code))) {
        detectedBrand = brandEntry.brand;
        modelLine = model.code;
        bikeType = model.type;
        baseTable = model.base2024;
        isPreferredBrand = brandEntry.priority;
        break;
      }
    }
    if (detectedBrand) break;
  }

  // Kubatura (ccm)
  let displacementCc = null;
  const ccPatterns = [
    /\b(?:sx|sx-f|sxf|exc|exc-f|excf|xc-w|tc|fc|te|fe|ec|mc|crf|cr|yz|yzf|wr|kx|kxf|rm|rmz|rr)\s*[\-]?\s*(50|65|85|125|150|200|250|300|350|390|400|430|450|480|500|501)\s*[frx]?\b/i,
    /\b(50|65|85|125|150|200|250|300|350|390|400|430|450|480|500|501)\s*(?:ccm|cc|cm3|kubik)/i
  ];
  for (const rx of ccPatterns) {
    const m = raw.match(rx);
    if (m) {
      displacementCc = Number.parseInt(m[1], 10);
      break;
    }
  }

  if (detectedBrand && modelLine) {
    detectedModel = displacementCc ? `${detectedBrand} ${modelLine} ${displacementCc}` : `${detectedBrand} ${modelLine}`;
  } else if (detectedBrand) {
    detectedModel = displacementCc ? `${detectedBrand} ${displacementCc}` : detectedBrand;
  }

  // Ročník (1970–2027)
  let year = null;
  const yearMatch =
    raw.match(/(?:ro[čc]n[ií]k|r\.?\s*v\.?|rok|model|mod\.?)\s*[:\-]?\s*(19[7-9]\d|20[0-2]\d)\b/i) ||
    raw.match(/\b(19[7-9]\d|20[0-2]\d)\b/);
  if (yearMatch) {
    const parsedYear = Number.parseInt(yearMatch[1], 10);
    if (parsedYear >= 1970 && parsedYear <= 2027) {
      year = parsedYear;
    }
  }

  // Motohodiny (odlišit celkový nájezd od "před 15 mth po GO")
  let mth = null;
  let rebuiltMthAgo = null;
  const rebuiltMatch = raw.match(/(?:p[rř]ed|po\s*go\s*p[rř]ed|najeto\s*po\s*go)\s*(\d{1,3})\s*(?:mth|mh|h)\b/i);
  if (rebuiltMatch) {
    rebuiltMthAgo = Number.parseInt(rebuiltMatch[1], 10);
  }

  const mthRegex = /(?:celkem|n[aá]jezd|najeto|m[aá])?\s*(\d{1,4})\s*(?:mth|mh|motohodin(?:y)?)\b/gi;
  let mm;
  while ((mm = mthRegex.exec(raw)) !== null) {
    const prefix = raw.slice(Math.max(0, mm.index - 18), mm.index);
    if (/(?:p[rř]ed|po\s*go|výměna|olej)/i.test(prefix)) continue;
    const val = Number.parseInt(mm[1], 10);
    if (val > 0 && val <= 1500) {
      mth = val;
      break;
    }
  }

  // Mechanický a vzhledový stav motorky
  const nonRunningRx = /\b(?:nepoj[ií]zdn[áaéýy]|potkan[áaéýy]|zad[rř]en[áaéýy]|zape[cč]en[áaéýy]|vr[sš]ek\s+na\s+v[yý]m[eě]nu|motor\s+ko\b|motor\s+na\s+opravu|klepe\s+v\s+motoru|klepe\b|bez\s+komprese|praskl[yý]\s+(?:blok|karter)|rozebran[áaéýy]|v\s+krabic[ií]ch|nutn[áa]\s+oprava|na\s+opravu|havarovan[áaéýy]|bouran[áaéýy]|nestartuje|nejede|z[aá]vada\s+motoru)\b/;
  const isNonRunning = nonRunningRx.test(norm);

  const wornVisualRx = /\b(?:hor[sš][ií]\s+plasty|popraskan[ée]\s+plasty|praskl[ée]\s+plasty|zlomen[ée]\s+plasty|bez\s+plast[uů]|orezl[áaéýy]|rezav[áaéýy]|prom[aá][cč]kl[ée]\s+koleno|ohl[áaéýy]\s+[rř][ií]d[ií]tka|zanedban[áaéýy]|ol[aá]man[áaéýy])\b/;
  const normalVisualRx = /\b(?:b[eě][zž]n[ée]\s+op[o]t[rř]eben[ií]|zn[aá]mky\s+pou[zž][ií]v[aá]n[ií]|[sš]kr[aá]bance|do[sš]krkan[ée]|od[eě]rk[ya]|od[rř]en[áaéýy]|kosmetick[ée]\s+vady|kosmetika|hobby\s+jet[áa])\b/;
  const excellentVisualRx = /\b(?:top\s+stav|jako\s+nov[áaéýy]|z[aá]novn[ií]|kr[aá]sn[yýáa]\s+stav|moc\s+p[eě]kn[yýáa]\s+stav|p[eě]kn[yýáa]\s+stav|velice\s+p[eě]kn[áa]|super\s+stav|udr[zž]ovan[áaéýy]|le[sš]t[eě]nka|gar[aá][zž]ovan[áa]|nov[ée]\s+plasty|nov[ée]\s+polepy|bez\s+[sš]kr[aá]banc[uů]|100%\s*stav)\b/;

  let visualTier = 'unspecified';
  let visualCondition = 'Vzhled neuveden (ověřit foto)';
  if (wornVisualRx.test(norm)) {
    visualTier = 'worn';
    visualCondition = 'Horší vzhled / kosmetické vady';
  } else if (normalVisualRx.test(norm)) {
    visualTier = 'normal';
    visualCondition = 'Běžné opotřebení / kosmetika';
  } else if (excellentVisualRx.test(norm)) {
    visualTier = 'excellent';
    visualCondition = 'Výborný / zachovalý vzhled';
  }

  let mechanicalCondition = 'Pojízdná (neuvedeny závady)';
  if (isNonRunning) {
    mechanicalCondition = 'Nepojízdná / nutná oprava motoru';
  } else if (/\b(?:po\s+go|po\s+gener[aá]lce|v[yý]m[eě]na\s+p[ií]stu|nov[yý]\s+p[ií]st|p[rř]ipraven[áa]\s+na\s+(?:j[ií]zdu|sez[oó]nu)|bez\s+investic)\b/.test(norm)) {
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

  // Výpočet referenční tržní ceny v ČR
  let base2024 = 155000;
  if (specs.baseTable) {
    if (specs.displacementCc && specs.baseTable[specs.displacementCc]) {
      base2024 = specs.baseTable[specs.displacementCc];
    } else {
      const vals = Object.values(specs.baseTable);
      base2024 = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
    }
  } else if (specs.displacementCc) {
    base2024 = specs.displacementCc >= 300 ? 175000 : specs.displacementCc >= 200 ? 158000 : 135000;
  }

  const refYear = specs.year || 2019;
  const yearDiff = 2024 - refYear;
  let marketAvgCzk;
  if (yearDiff <= 0) {
    marketAvgCzk = Math.round(base2024 * Math.pow(1.07, Math.abs(yearDiff)));
  } else {
    marketAvgCzk = Math.round(base2024 * Math.pow(0.905, Math.min(yearDiff, 20)));
  }
  const minFloor = refYear < 2000 ? 22000 : 38000;
  marketAvgCzk = Math.max(minFloor, Math.round(marketAvgCzk / 1000) * 1000);

  if (specs.mth !== null) {
    if (specs.mth <= 60) marketAvgCzk = Math.round(marketAvgCzk * 1.06);
    else if (specs.mth >= 180) marketAvgCzk = Math.round(marketAvgCzk * 0.90);
    else if (specs.mth >= 130) marketAvgCzk = Math.round(marketAvgCzk * 0.95);
  }

  // Úprava odhadované tržní hodnoty podle vzhledu a mechanického stavu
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

  let savingsCzk = null;
  let discountPct = null;
  let recommendation = 'Ověřit cenu';
  let score = 50;

  if (buyPriceCzk !== null && buyPriceCzk > 0) {
    savingsCzk = marketAvgCzk - buyPriceCzk;
    discountPct = Math.round((savingsCzk / Math.max(1, marketAvgCzk)) * 100);

    if (specs.isNonRunning) {
      recommendation = 'Nepojízdná / nutná oprava';
      score = Math.round(clamp(28 + (discountPct * 0.25), 10, 38));
    } else if (specs.year && specs.year < 2003) {
      recommendation = 'Starší ročník / veterán';
      score = Math.round(clamp(45 + discountPct * 0.4, 15, 65));
    } else {
      if (discountPct >= 14) recommendation = 'Výhodná koupě';
      else if (discountPct >= 4) recommendation = 'Dobrá cena';
      else if (discountPct >= -10) recommendation = 'Běžná cena';
      else recommendation = 'Předražené';

      const ktmBonus = specs.brand === 'KTM' ? 10 : specs.isPreferredBrand ? 5 : 0;
      const mthBonus = specs.mth !== null && specs.mth <= 95 ? 6 : 0;
      const visualBonus = specs.visualTier === 'excellent' ? 5 : specs.visualTier === 'worn' ? -10 : specs.visualTier === 'normal' ? -2 : 0;
      const priceScore = clamp(discountPct * 1.8, -30, 40);
      score = Math.round(clamp(50 + priceScore + ktmBonus + mthBonus + visualBonus, 10, 99));
    }
  }

  const stateNote = specs.isNonRunning
    ? ` ⚠️ ${specs.mechanicalCondition} (odhad opravy ~${formatCzk(estimatedRepairCostCzk)}).`
    : ` Vzhled: ${specs.visualCondition}.`;

  const summaryReason = buyPriceCzk
    ? `${specs.model || 'Cross/Enduro'} (${specs.year || 'neznámý r.v.'}${specs.mth ? `, ${specs.mth} mth` : ''}) – odhad hodnoty ${formatCzk(marketAvgCzk)}, rozdíl ${savingsCzk >= 0 ? `+${formatCzk(savingsCzk)}` : formatCzk(savingsCzk)}.${stateNote}`
    : `${specs.model || 'Cross/Enduro'} – cena neuvedena, odhadovaná hodnota cca ${formatCzk(marketAvgCzk)}.${stateNote}`;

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

  const targetPrice = watchlist.targetPriceCzk || (watchlist.maxPriceCzk ? Math.round(watchlist.maxPriceCzk * 0.75) : null);

  let savingsCzk = null;
  let discountPct = null;
  let recommendation = 'Shoda dotazu';
  let score = matchedQuery ? 60 : 45;

  if (buyPriceCzk !== null && buyPriceCzk > 0 && targetPrice) {
    savingsCzk = targetPrice - buyPriceCzk;
    discountPct = Math.round((savingsCzk / targetPrice) * 100);
    if (discountPct >= 15) recommendation = 'Výhodná cena';
    else if (discountPct >= 0) recommendation = 'Dobrá cena';
    else recommendation = 'Nad cílovou cenou';

    score = Math.round(clamp(58 + discountPct * 1.1 + (matchedQuery ? 12 : 0), 15, 98));
  } else if (buyPriceCzk === null) {
    recommendation = 'Ověřit cenu';
  }

  const summaryReason = targetPrice && buyPriceCzk
    ? `Cena ${formatCzk(buyPriceCzk)} vs cílová hladina ${formatCzk(targetPrice)} (${discountPct >= 0 ? `pod cílem o ${discountPct}%` : `nad cílem o ${Math.abs(discountPct)}%`}).`
    : `Nalezeno pro obecný dotaz${matchedQuery ? ` „${matchedQuery}“` : ''}.`;

  return {
    mode: 'general',
    filteredOut: false,
    filterReason: null,
    buyPriceCzk,
    targetPriceCzk: targetPrice,
    matchedQuery,
    savingsCzk,
    discountPct,
    recommendation,
    score,
    summaryReason
  };
}

export function evaluateListing(listing, watchlist = {}, options = {}) {
  const mode = watchlist.mode || options.mode || 'general';
  if (mode === 'pc_flip') {
    const filterResult = filterListingByMode(listing, { ...watchlist, mode: 'pc_flip' });
    if (!filterResult.accepted) {
      return {
        mode: 'pc_flip',
        filteredOut: true,
        filterReason: filterResult.reason,
        score: 0,
        recommendation: 'Vyřazeno filtrem'
      };
    }
    return { filteredOut: false, filterReason: null, ...evaluatePcFlip(listing, { ...options, watchlist }) };
  }
  if (mode === 'moto_cross') {
    return evaluateMotoCross(listing, { ...options, watchlist });
  }
  return evaluateGeneralDeal(listing, watchlist, options);
}
