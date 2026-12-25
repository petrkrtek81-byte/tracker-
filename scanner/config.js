import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = resolve(__dirname, '..');
export const CONFIG_PATH = resolve(ROOT_DIR, 'config/watchlists.json');
export const DOCS_WATCHLISTS_PATH = resolve(ROOT_DIR, 'docs/data/watchlists.json');

export function sanitizeWatchlist(wl) {
  const mode = ['pc_flip', 'moto_cross', 'general'].includes(wl.mode) ? wl.mode : 'general';
  let sources = Array.isArray(wl.sources) ? [...new Set(wl.sources.map((s) => String(s).toLowerCase()))] : ['bazos'];

  // Tvrdé pravidlo: Režim Cross Motorky NIKDY nesmí prohledávat eBay
  if (mode === 'moto_cross') {
    sources = sources.filter((s) => s === 'bazos' || s === 'facebook');
    if (sources.length === 0) sources = ['bazos'];
  } else {
    sources = sources.filter((s) => ['bazos', 'ebay', 'facebook'].includes(s));
  }

  const queries = Array.isArray(wl.queries)
    ? wl.queries.map((q) => String(q).trim()).filter(Boolean)
    : wl.query
      ? [String(wl.query).trim()]
      : [];

  const defaultSubdomains = mode === 'moto_cross'
    ? ['motorky']
    : mode === 'pc_flip'
      ? ['pc']
      : ['pc', 'www'];

  const bazosSubdomains = Array.isArray(wl.bazosSubdomains) && wl.bazosSubdomains.length
    ? wl.bazosSubdomains.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    : defaultSubdomains;

  const cleaned = {
    ...wl,
    id: String(wl.id || `wl-${Date.now()}`),
    name: String(wl.name || 'Bez názvu'),
    mode,
    enabled: wl.enabled !== false,
    sources,
    queries,
    bazosSubdomains,
    excludeKeywords: Array.isArray(wl.excludeKeywords) ? wl.excludeKeywords.map(String) : [],
    notifyMinScore: Number.isFinite(Number(wl.notifyMinScore)) ? Number(wl.notifyMinScore) : 72
  };

  if (wl.countryFilter) {
    cleaned.countryFilter = String(wl.countryFilter);
  } else if (mode === 'moto_cross') {
    cleaned.countryFilter = 'CZ';
  }

  if (wl.homePostalCode) {
    cleaned.homePostalCode = String(wl.homePostalCode).replace(/\s+/g, '');
  }

  if (typeof wl.onlyCheap === 'boolean') {
    cleaned.onlyCheap = wl.onlyCheap;
  }

  if (wl.maxDistanceKm !== null && wl.maxDistanceKm !== undefined && wl.maxDistanceKm !== '' && Number.isFinite(Number(wl.maxDistanceKm)) && Number(wl.maxDistanceKm) > 0) {
    cleaned.maxDistanceKm = Number(wl.maxDistanceKm);
  } else if (wl.maxDistanceKm === null) {
    cleaned.maxDistanceKm = null;
  } else {
    delete cleaned.maxDistanceKm;
  }

  if (mode === 'moto_cross') {
    delete cleaned.ebayMarketplace;
    delete cleaned.ebayCategoryIds;
  } else if (wl.ebayMarketplace || sources.includes('ebay')) {
    cleaned.ebayMarketplace = wl.ebayMarketplace || 'EBAY_DE';
  }

  if (Number.isFinite(Number(wl.minPriceCzk)) && wl.minPriceCzk !== null) {
    cleaned.minPriceCzk = Number(wl.minPriceCzk);
  } else {
    delete cleaned.minPriceCzk;
  }

  if (Number.isFinite(Number(wl.maxPriceCzk)) && wl.maxPriceCzk !== null) {
    cleaned.maxPriceCzk = Number(wl.maxPriceCzk);
  } else {
    delete cleaned.maxPriceCzk;
  }

  if (Number.isFinite(Number(wl.targetPriceCzk)) && wl.targetPriceCzk !== null) {
    cleaned.targetPriceCzk = Number(wl.targetPriceCzk);
  } else {
    delete cleaned.targetPriceCzk;
  }

  return cleaned;
}

export async function loadConfig(configPath = CONFIG_PATH) {
  const raw = await readFile(configPath, 'utf8');
  const parsed = JSON.parse(raw);
  const watchlists = (parsed.watchlists || []).map(sanitizeWatchlist);
  return {
    version: parsed.version || 1,
    settings: {
      currency: 'CZK',
      defaultCityFb: 'prague',
      homePostalCode: '41712',
      scanIntervalMinutes: 10,
      scannerEnabled: true,
      onlyFaktCheap: false,
      defaultNotifyMinScore: 70,
      maxDealsRetained: 120,
      bazosDelayMs: 750,
      bazosMaxDetailFetchesPerRun: 12,
      maxAiEvaluationsPerRun: 8,
      ...(parsed.settings || {})
    },
    watchlists
  };
}

export async function syncWatchlistsToDocs(config, targetPath = DOCS_WATCHLISTS_PATH) {
  await mkdir(dirname(targetPath), { recursive: true });
  await writeFile(targetPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  return targetPath;
}

if (process.argv.includes('--sync')) {
  const cfg = await loadConfig();
  await syncWatchlistsToDocs(cfg);
  console.log(`Synced ${cfg.watchlists.length} watchlists to ${DOCS_WATCHLISTS_PATH}`);
}
