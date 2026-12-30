/**
 * Backendový sběrač srovnatelných tržních cen ("ostatní stejné inzeráty")
 * napříč Bazošem.cz (více stránek + celkové počty v kategorii) a Sbazar.cz JSON API.
 */

import { buildBazosSearchUrl, parseBazosListHtml, parseBazosTotalCount } from './adapters/bazos.js';
import { filterMotoCrossListing, filterPcFlipListing, isSoldOrUnavailable, isWtbListing, normalizeText } from '../docs/shared/filters.js';
import { classifyGeneralSubject, computeCompStats } from '../docs/shared/marketComps.js';
import { extractMotoSpecs, extractPcComponents } from '../docs/shared/valuation.js';
import { parseDateStringToIso, parseListingDateInfo } from '../docs/shared/listingAge.js';

const SBAZAR_API = 'https://www.sbazar.cz/api/v1/items/search';

const SBAZAR_EXCLUDED_CATEGORIES = [
  'náhradní díly na motorky',
  'moto příslušenství',
  'moto oblečení',
  'auto-moto díly'
];

export async function fetchSbazarComps(phrase, fetchImpl = globalThis.fetch, limit = 100) {
  if (!phrase) return { items: [], totalReported: 0 };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const url = `${SBAZAR_API}?limit=${limit}&phrase=${encodeURIComponent(phrase)}`;
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36'
      }
    });
    if (!res.ok) return { items: [], totalReported: 0 };
    const data = await res.json();
    const totalReported = Number(data?.pagination?.total || 0);
    const items = [];
    for (const r of data?.results || []) {
      if (!r || !r.name || r.price_by_agreement) continue;
      const priceCzk = Number(r.price);
      if (!Number.isFinite(priceCzk) || priceCzk <= 0) continue;
      const catName = String(r.category?.name || '').toLowerCase();
      if (SBAZAR_EXCLUDED_CATEGORIES.some((ex) => catName.includes(ex))) continue;
      if (r.is_reserved) continue;

      const seo = r.category?.seo_name || 'ostatni';
      const rawDate = r.create_date || r.edit_date || null;
      const parsedDate = rawDate ? parseDateStringToIso(String(rawDate)) : null;
      const location = [r.locality?.municipality, r.locality?.district].filter(Boolean)[0] || '';
      const rawImg = r.images?.[0]?.url || null;
      const imageUrl = rawImg
        ? (rawImg.startsWith('//') ? `https:${rawImg}` : rawImg)
        : null;
      items.push({
        id: `sbazar:${r.id}`,
        externalId: String(r.id),
        source: 'sbazar',
        categoryName: r.category?.name || '',
        title: String(r.name),
        description: '',
        priceCzk,
        location,
        listedAt: parsedDate?.iso || null,
        postedDateText: parsedDate?.dateText || '',
        imageUrl,
        url: `https://www.sbazar.cz/${seo}/detail/${r.id}`
      });
    }
    return { items, totalReported };
  } catch {
    return { items: [], totalReported: 0 };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Získá rozšířený vzorek konkurenčních inzerátů pro tržní benchmarking.
 */
export async function collectMarketComps({
  watchlists = [],
  baseListings = [],
  initialBazosReported = 0,
  bazosAdapter = null,
  fetch = globalThis.fetch,
  maxSbazarQueries = 12,
  maxExtraBazosSweeps = 6
}) {
  const poolMap = new Map();
  let totalMarketReported = Number(initialBazosReported || 0);

  const addListing = (item) => {
    if (!item || !item.id || !Number.isFinite(item.priceCzk) || item.priceCzk <= 0) return;
    if (!poolMap.has(item.id)) poolMap.set(item.id, item);
  };

  for (const item of baseListings) {
    addListing(item);
  }

  // Sestav seznam chytrých tržních dotazů pro Sbazar & hloubkové srovnání
  const sbazarQueue = [];
  const seenPhrases = new Set();
  const pushPhrase = (phrase) => {
    const clean = String(phrase || '').trim();
    const key = normalizeText(clean);
    if (!clean || !key || seenPhrases.has(key)) return;
    seenPhrases.add(key);
    sbazarQueue.push(clean);
  };

  for (const wl of watchlists) {
    for (const q of wl.queries || []) pushPhrase(q);
  }

  // Přidej nejčastější modely/produkty z nalezených položek, abychom ověřili konkrétní konkurenční ceny
  const motoCountMap = new Map();
  const gpuCountMap = new Map();
  let sawMonitor = false;
  for (const it of baseListings) {
    const full = `${it.title || ''}\n${it.description || ''}`;
    if (it.mode === 'moto_cross' || /\b(?:ktm|husqvarna|crf|yz|sxf|exc)\b/i.test(it.title || '')) {
      const sp = extractMotoSpecs(full);
      if (sp.brand && sp.modelLine && sp.displacementCc) {
        const label = `${sp.brand} ${sp.modelLine.replace('-', '')} ${sp.displacementCc}`;
        motoCountMap.set(label, (motoCountMap.get(label) || 0) + 1);
      }
    }
    const subj = classifyGeneralSubject(it);
    if (subj?.type === 'gpu') {
      const q = subj.label.replace(/^NVIDIA\s+|AMD\s+Radeon\s+|Intel\s+Arc\s+/i, '').trim();
      gpuCountMap.set(q, (gpuCountMap.get(q) || 0) + 1);
    } else if (subj?.type === 'monitor') {
      sawMonitor = true;
    }
  }

  for (const [m] of [...motoCountMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)) {
    pushPhrase(m);
  }
  for (const [g] of [...gpuCountMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)) {
    pushPhrase(g);
  }
  if (sawMonitor) {
    pushPhrase('oled monitor');
    pushPhrase('monitor 240hz');
  }
  pushPhrase('herni pc rtx');

  // Paralelně dotazuj Sbazar API v dávkách po 4 (rychlé a spolehlivé)
  const limitedSbazar = sbazarQueue.slice(0, maxSbazarQueries);
  for (let i = 0; i < limitedSbazar.length; i += 4) {
    const batch = limitedSbazar.slice(i, i + 4);
    const results = await Promise.all(batch.map((q) => fetchSbazarComps(q, fetch, 100)));
    for (const r of results) {
      totalMarketReported += r.totalReported || 0;
      for (const it of r.items) addListing(it);
    }
  }

  // Hloubkové Bazoš dotazy pro klíčové kategorie (stránky navíc pro bohatší medián)
  if (bazosAdapter && maxExtraBazosSweeps > 0) {
    const bazosSweeps = [];
    const hasMoto = watchlists.some((w) => w.mode === 'moto_cross' && w.enabled !== false);
    const hasPc = watchlists.some((w) => w.mode === 'pc_flip' && w.enabled !== false);
    const hasGeneral = watchlists.some((w) => w.mode === 'general' && w.enabled !== false);

    if (hasMoto) {
      bazosSweeps.push({ sub: 'motorky', q: 'ktm', offset: 0, minPrice: 25000 });
      bazosSweeps.push({ sub: 'motorky', q: 'crf yz', offset: 0, minPrice: 25000 });
    }
    if (hasPc) {
      bazosSweeps.push({ sub: 'pc', q: 'herní pc', offset: 80, minPrice: 2500 });
    }
    if (hasGeneral) {
      bazosSweeps.push({ sub: 'pc', q: 'monitor 240hz', offset: 0, minPrice: 1500 });
      bazosSweeps.push({ sub: 'pc', q: 'oled monitor', offset: 80, minPrice: 3000 });
      bazosSweeps.push({ sub: 'pc', q: 'rtx 3080', offset: 80, minPrice: 4000 });
    }

    for (const sw of bazosSweeps.slice(0, maxExtraBazosSweeps)) {
      await bazosAdapter.politePause();
      try {
        const url = buildBazosSearchUrl(sw.sub, sw.q, { minPriceCzk: sw.minPrice, offset: sw.offset });
        const html = await bazosAdapter.fetchHtml(url);
        if (sw.offset === 0) {
          const rep = parseBazosTotalCount(html);
          if (rep) totalMarketReported += rep;
        }
        const items = parseBazosListHtml(html, `https://${sw.sub}.bazos.cz`);
        for (const it of items) addListing(it);
      } catch {
        // Neúspěch extra tržního dotazu neblokuje hlavní sken
      }
    }
  }

  return {
    compPool: [...poolMap.values()],
    totalMarketReported: Math.max(poolMap.size, totalMarketReported),
    poolCount: poolMap.size
  };
}

/**
 * Sestaví index čistých srovnatelných položek po kategoriích/modelech pro rychlé vyhodnocení.
 */
export function buildMarketCompIndex(compPool = []) {
  const index = {
    moto: {},
    motoEntries: [],
    gpu: {},
    monitor: {},
    pcWhole: {},
    generic: []
  };
  const seenMotoEntryIds = new Set();

  const pushBucket = (map, key, val) => {
    if (!key) return;
    if (!map[key]) map[key] = [];
    map[key].push(val);
  };

  for (const item of compPool) {
    if (!item || !Number.isFinite(item.priceCzk) || item.priceCzk <= 0) continue;
    if (isWtbListing(item.title, item.description) || isSoldOrUnavailable(item.title)) continue;

    // 1) Cross / Enduro motorky
    const motoCheck = filterMotoCrossListing(item, { minPriceCzk: 18000, maxPriceCzk: 450000 });
    if (motoCheck.accepted) {
      const specs = extractMotoSpecs(`${item.title || ''}\n${item.description || ''}`);
      if (!specs.isNonRunning && specs.brand) {
        const entry = {
          id: item.id,
          title: item.title,
          priceCzk: item.priceCzk,
          brand: specs.brand,
          modelLine: specs.modelLine || null,
          bikeType: specs.bikeType || 'mx',
          displacementCc: specs.displacementCc || null,
          year: specs.year || null,
          mth: specs.mth || null,
          postedDateText: item.postedDateText || '',
          source: item.source || 'bazos',
          imageUrl: item.imageUrl || null,
          url: item.url || null
        };
        if (!seenMotoEntryIds.has(entry.id)) {
          seenMotoEntryIds.add(entry.id);
          index.motoEntries.push(entry);
        }
        if (specs.modelLine && specs.displacementCc) {
          pushBucket(index.moto, `${specs.brand}|${specs.modelLine}|${specs.displacementCc}`, entry);
        }
        if (specs.modelLine) {
          pushBucket(index.moto, `${specs.brand}|${specs.modelLine}`, entry);
        }
        pushBucket(index.moto, specs.brand, entry);
      }
      continue;
    }

    // 2) Celé stolní PC sestavy
    const pcCheck = filterPcFlipListing(item, { minPriceCzk: 2000, maxPriceCzk: 120000 });
    if (pcCheck.accepted) {
      const comps = extractPcComponents(`${item.title || ''}\n${item.description || ''}`);
      if (comps.gpu?.id && comps.gpu.id !== 'igpu') {
        pushBucket(index.pcWhole, comps.gpu.id, {
          id: item.id,
          title: item.title,
          priceCzk: item.priceCzk,
          cpuReleaseYear: comps.cpuReleaseYear,
          postedDateText: item.postedDateText || '',
          source: item.source || 'bazos',
          imageUrl: item.imageUrl || null,
          url: item.url || null
        });
      }
    }

    // 3) Samostatné GPU, Monitory a ostatní produkty
    const subj = classifyGeneralSubject(item);
    if (subj?.type === 'gpu' && item.priceCzk >= 500 && item.priceCzk <= 75000) {
      pushBucket(index.gpu, subj.gpuId, {
        id: item.id,
        title: item.title,
        priceCzk: item.priceCzk,
        source: item.source || 'bazos',
        imageUrl: item.imageUrl || null,
        url: item.url || null
      });
    } else if (subj?.type === 'monitor' && item.priceCzk >= 600 && item.priceCzk <= 65000) {
      if (subj.modelSku) {
        pushBucket(index.monitor, `sku:${subj.modelSku}`, {
          id: item.id,
          title: item.title,
          priceCzk: item.priceCzk,
          source: item.source || 'bazos',
          imageUrl: item.imageUrl || null,
          url: item.url || null
        });
      }
      pushBucket(index.monitor, `tier:${subj.tierId}`, {
        id: item.id,
        title: item.title,
        priceCzk: item.priceCzk,
        source: item.source || 'bazos',
        imageUrl: item.imageUrl || null,
        url: item.url || null
      });
    }

    index.generic.push({
      id: item.id,
      title: item.title,
      priceCzk: item.priceCzk,
      source: item.source || 'bazos',
      imageUrl: item.imageUrl || null,
      url: item.url || null
    });
  }

  return index;
}

/**
 * Vytvoří kompaktní JSON souhrn tržních benchmarků pro offline Rychlý analyzátor v PWA.
 */
export function serializeCompIndexSummary(compIndex, meta = {}) {
  const summarizeGroup = (group, step = 100, minCount = 1) => {
    const out = {};
    for (const [k, items] of Object.entries(group || {})) {
      if (!items || items.length < minCount) continue;
      const stats = computeCompStats(items, { step });
      if (stats && stats.compsCount >= minCount) out[k] = stats;
    }
    return out;
  };

  const motoEntries = Array.isArray(compIndex?.motoEntries)
    ? compIndex.motoEntries.slice(0, 350).map((e) => ({
        id: e.id,
        title: String(e.title || '').slice(0, 100),
        priceCzk: Math.round(e.priceCzk),
        brand: e.brand,
        modelLine: e.modelLine || null,
        bikeType: e.bikeType || 'mx',
        displacementCc: e.displacementCc || null,
        year: e.year || null,
        mth: e.mth || null,
        source: e.source || 'bazos',
        url: e.url || null
      }))
    : [];

  return {
    generatedAt: meta.generatedAt || new Date().toISOString(),
    poolCount: meta.poolCount || 0,
    totalMarketReported: meta.totalMarketReported || 0,
    motoEntries,
    moto: summarizeGroup(compIndex.moto, 500, 3),
    gpu: summarizeGroup(compIndex.gpu, 100, 1),
    monitor: summarizeGroup(compIndex.monitor, 100, 1),
    pcWhole: summarizeGroup(compIndex.pcWhole, 100, 2)
  };
}

/**
 * Uloží seznam všech viděných a porovnaných inzerátů z posledního běhu (pro rozkliknutí "747 inzerátů" v PWA).
 */
export function serializeSeenListings(compPool = [], evaluatedEntries = [], meta = {}) {
  const nowMs = meta.nowMs || Date.now();
  const evalMap = new Map();
  for (const entry of evaluatedEntries) {
    if (!entry?.id || evalMap.has(entry.id)) continue;
    evalMap.set(entry.id, entry);
  }

  const seenMap = new Map();
  const upsertItem = (raw) => {
    if (!raw || !raw.id) return;
    const prev = seenMap.get(raw.id);
    if (!prev) {
      seenMap.set(raw.id, raw);
      return;
    }
    if (!prev.url && raw.url) prev.url = raw.url;
    if (!prev.location && raw.location) prev.location = raw.location;
    if (!prev.postedDateText && raw.postedDateText) prev.postedDateText = raw.postedDateText;
    if (!prev.listedAt && raw.listedAt) prev.listedAt = raw.listedAt;
    if (!Number.isFinite(prev.priceCzk) && Number.isFinite(raw.priceCzk)) prev.priceCzk = raw.priceCzk;
  };

  for (const entry of evaluatedEntries) upsertItem(entry);
  for (const item of compPool) upsertItem(item);

  const items = [];
  for (const raw of seenMap.values()) {
    const evalInfo = evalMap.get(raw.id);
    const ev = evalInfo?.evaluation || null;

    let category = 'other';
    if (evalInfo?.mode === 'moto_cross' || raw.mode === 'moto_cross' || raw.subdomain === 'motorky' || /motocykl/i.test(raw.categoryName || '')) {
      category = 'moto';
    } else if (evalInfo?.mode === 'pc_flip' || raw.mode === 'pc_flip' || /pc sestav/i.test(raw.categoryName || '')) {
      category = 'pc';
    } else {
      const subj = classifyGeneralSubject(raw);
      if (subj?.type === 'gpu') category = 'gpu';
      else if (subj?.type === 'monitor') category = 'monitor';
      else if (filterPcFlipListing(raw, { minPriceCzk: 2000, maxPriceCzk: 150000 }).accepted) category = 'pc';
      else if (filterMotoCrossListing(raw, { minPriceCzk: 15000, maxPriceCzk: 450000 }).accepted) category = 'moto';
    }

    const dateInfo = parseListingDateInfo(raw, nowMs);
    const tier = ev?.filteredOut
      ? 'filtered_out'
      : ev?.isFaktCheap
        ? 'fakt_cheap'
        : ev?.isOtherCheap
          ? 'other_cheap'
          : evalInfo
            ? 'checked'
            : 'market_comp';

    const row = {
      id: raw.id,
      title: String(raw.title || '').slice(0, 120),
      priceCzk: Number.isFinite(ev?.buyPriceCzk) ? Math.round(ev.buyPriceCzk) : (Number.isFinite(raw.priceCzk) ? Math.round(raw.priceCzk) : null),
      source: raw.source || 'bazos',
      category,
      tier,
      url: raw.url || null
    };
    if (raw.location) row.loc = String(raw.location).slice(0, 48);
    if (dateInfo.postedDateText) row.posted = dateInfo.postedDateText;
    if (Number.isFinite(dateInfo.ageDays)) row.ageDays = dateInfo.ageDays;
    if (Number.isFinite(raw.viewsCount)) row.views = raw.viewsCount;
    if (ev?.recommendation) row.rec = ev.recommendation;
    if (ev?.filterReason) row.reason = String(ev.filterReason).slice(0, 80);
    if (ev?.listingAge?.isStaleMegaRedFlag) row.redFlag = true;
    else if (ev?.listingAge?.isNegotiable) row.negotiable = true;

    items.push(row);
  }

  // Omez rozumně na 900 položek, preferuj nejdříve hodnocené (fakt_cheap / other_cheap) a pak nejčerstvější/trh
  const tierRank = { fakt_cheap: 0, other_cheap: 1, checked: 2, market_comp: 3, filtered_out: 4 };
  items.sort((a, b) => {
    const td = (tierRank[a.tier] ?? 9) - (tierRank[b.tier] ?? 9);
    if (td !== 0) return td;
    return (a.priceCzk ?? 9e9) - (b.priceCzk ?? 9e9);
  });

  const sliced = items.slice(0, 900);
  return {
    generatedAt: meta.generatedAt || new Date().toISOString(),
    poolCount: meta.poolCount || sliced.length,
    totalMarketReported: meta.totalMarketReported || sliced.length,
    count: sliced.length,
    items: sliced
  };
}
