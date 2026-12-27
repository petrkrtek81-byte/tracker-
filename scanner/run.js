import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONFIG_PATH, DOCS_WATCHLISTS_PATH, ROOT_DIR, loadConfig, syncWatchlistsToDocs } from './config.js';
import { fetchExchangeRates } from './exchangeRates.js';
import { BazosAdapter } from './adapters/bazos.js';
import { EbayAdapter } from './adapters/ebay.js';
import { FacebookMarketplaceAdapter } from './adapters/facebook.js';
import { LlmAnalyzer } from './ai/llmAnalyzer.js';
import { Notifier } from './notify/notifier.js';
import { buildMarketCompIndex, collectMarketComps, serializeCompIndexSummary, serializeSeenListings } from './marketComps.js';
import { SupabaseBackupClient } from './storage/supabase.js';
import { evaluateListing, isFaktCheapDeal, isOtherCheapDeal } from '../docs/shared/valuation.js';
import { generateFacebookSearchLinks } from '../docs/shared/fbLinks.js';

export const DEALS_PATH = resolve(ROOT_DIR, 'docs/data/deals.json');
export const STATUS_PATH = resolve(ROOT_DIR, 'docs/data/status.json');
export const MARKET_COMPS_PATH = resolve(ROOT_DIR, 'docs/data/market_comps.json');
export const SEEN_LISTINGS_PATH = resolve(ROOT_DIR, 'docs/data/seen_listings.json');

async function readJsonSafe(filePath, fallback) {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function selectBalancedDeals(deals = [], maxRetained = 120) {
  const byScoreDesc = (a, b) => {
    const scoreDiff = (b.evaluation?.score ?? 0) - (a.evaluation?.score ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    return String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || ''));
  };

  const modes = ['pc_flip', 'moto_cross', 'general'];
  const perModeQuota = Math.max(25, Math.floor(maxRetained / modes.length));
  const selected = new Map();

  for (const mode of modes) {
    const slice = deals
      .filter((d) => d.mode === mode)
      .sort(byScoreDesc)
      .slice(0, perModeQuota);
    for (const d of slice) selected.set(d.id, d);
  }

  for (const d of [...deals].sort(byScoreDesc)) {
    if (selected.size >= maxRetained) break;
    if (!selected.has(d.id)) selected.set(d.id, d);
  }

  return [...selected.values()].sort(byScoreDesc).slice(0, maxRetained);
}

export async function runScanner(options = {}) {
  const startedAt = Date.now();
  const nowIso = new Date(startedAt).toISOString();
  const ageNowMs = options.nowMs ?? (options.currentYear ? Date.UTC(options.currentYear, 11, 25, 18, 0, 0) : startedAt);

  const configPath = options.configPath || CONFIG_PATH;
  const docsWatchlistsPath = options.docsWatchlistsPath || DOCS_WATCHLISTS_PATH;
  const dealsPath = options.dealsPath || DEALS_PATH;
  const statusPath = options.statusPath || STATUS_PATH;
  const marketCompsPath = options.marketCompsPath || resolve(dirname(dealsPath), 'market_comps.json');
  const seenListingsPath = options.seenListingsPath || resolve(dirname(dealsPath), 'seen_listings.json');
  const dryRun = options.dryRun ?? process.env.DRY_RUN === '1';
  const forceNotify = options.forceNotify ?? process.env.FORCE_NOTIFY === '1';
  const onlyWatchlistId = options.watchlistId ?? (process.env.WATCHLIST_ID || null);

  const config = await loadConfig(configPath);
  await syncWatchlistsToDocs(config, docsWatchlistsPath);

  const existingDealsPayload = await readJsonSafe(dealsPath, { deals: [], otherDeals: [] });
  const existingStatus = await readJsonSafe(statusPath, {});
  const existingRealDeals = existingDealsPayload.deals || [];
  const existingOtherDeals = existingDealsPayload.otherDeals || [];
  const existingById = new Map(existingRealDeals.map((d) => [d.id, d]));
  const existingOtherById = new Map(existingOtherDeals.map((d) => [d.id, d]));
  const priorRecentIds = Array.isArray(existingStatus.recentCheckedIds) ? existingStatus.recentCheckedIds : [];
  const priorFbCheckedIds = Array.isArray(existingStatus.facebookCheckedIds) ? existingStatus.facebookCheckedIds : [];
  const existingSeenPayload = await readJsonSafe(seenListingsPath, { items: [] });
  const priorSeenFbIds = (existingSeenPayload.items || [])
    .map((x) => x?.id)
    .filter((id) => typeof id === 'string' && id.startsWith('facebook:'));
  const seenIds = new Set([
    ...existingRealDeals.map((d) => d.id),
    ...existingOtherDeals.filter((d) => d.source === 'facebook').map((d) => d.id),
    ...priorRecentIds,
    ...priorFbCheckedIds,
    ...priorSeenFbIds
  ]);

  const fetchImpl = options.fetch || globalThis.fetch;
  const fx = options.ratesResult || await fetchExchangeRates(fetchImpl);
  const notifier = options.notifier || new Notifier({ fetch: fetchImpl });
  const llmAnalyzer = options.llmAnalyzer || new LlmAnalyzer({ fetch: fetchImpl });
  const supabaseClient = options.supabaseClient || new SupabaseBackupClient({ fetch: fetchImpl });

  if (config.settings.scannerEnabled === false && !options.ignorePause) {
    const fbSearchLinks = generateFacebookSearchLinks(config.watchlists, config.settings.defaultCityFb);
    const pausedStatus = {
      ...existingStatus,
      status: 'paused',
      paused: true,
      lastAttemptAt: nowIso,
      lastRunAt: existingStatus.lastRunAt || null,
      scanIntervalMinutes: config.settings.scanIntervalMinutes || 10,
      homePostalCode: config.settings.homePostalCode || '41712',
      trigger: process.env.GITHUB_EVENT_NAME || (dryRun ? 'dry_run' : 'local'),
      repository: process.env.GITHUB_REPOSITORY || existingStatus.repository || null,
      aiProvider: llmAnalyzer.getProviderName(),
      notificationChannels: notifier.getConfiguredChannels(),
      exchangeRates: fx,
      stats: {
        ...(existingStatus.stats || {}),
        activeWatchlists: config.watchlists.filter((w) => w.enabled).length,
        totalStored: existingRealDeals.length,
        otherDealsStored: existingOtherDeals.length
      },
      facebookSearchLinks: fbSearchLinks,
      recentCheckedIds: priorRecentIds.slice(0, 400)
    };
    await mkdir(dirname(statusPath), { recursive: true });
    await writeFile(statusPath, `${JSON.stringify(pausedStatus, null, 2)}\n`, 'utf8');
    return { dealsOutput: existingDealsPayload, statusOutput: pausedStatus, marketCompsSummary: null, seenListings: null };
  }

  const bazosAdapter = options.bazosAdapter || new BazosAdapter({
    fetch: fetchImpl,
    delayMs: config.settings.bazosDelayMs,
    maxDetailFetchesPerRun: config.settings.bazosMaxDetailFetchesPerRun
  });
  const ebayAdapter = options.ebayAdapter || new EbayAdapter({ fetch: fetchImpl });
  const fbAdapter = options.fbAdapter || new FacebookMarketplaceAdapter({
    fetch: fetchImpl,
    city: config.settings.defaultCityFb,
    tokenStartIndex: existingStatus?.sources?.facebook?.nextTokenIndex ?? 0
  });

  const adaptersBySource = {
    bazos: bazosAdapter,
    ebay: ebayAdapter,
    facebook: fbAdapter
  };

  const prevFbLastFetchedAt = existingStatus?.sources?.facebook?.lastFetchedAt || null;
  const prevFbLastFetchedMs = prevFbLastFetchedAt ? new Date(prevFbLastFetchedAt).getTime() : 0;
  const fbMinIntervalMin = Number(config.settings.facebookMinIntervalMinutes ?? 120);
  const fbResultsLimit = Number(config.settings.facebookResultsLimit ?? 8);
  const forceFacebook = options.forceFacebook ?? (
    process.env.FORCE_FACEBOOK === '1'
    || process.env.GITHUB_EVENT_NAME === 'workflow_dispatch'
  );
  const fbOnCooldown = Boolean(
    fbAdapter.hasCredentials()
    && !forceFacebook
    && fbMinIntervalMin > 0
    && Number.isFinite(prevFbLastFetchedMs)
    && prevFbLastFetchedMs > 0
    && (startedAt - prevFbLastFetchedMs) < fbMinIntervalMin * 60_000
  );

  const initialFbMeta = typeof fbAdapter.getTokenRotationMeta === 'function'
    ? fbAdapter.getTokenRotationMeta()
    : null;
  const sourceStats = {
    bazos: { status: 'idle', fetched: 0, warnings: [] },
    ebay: { status: ebayAdapter.hasCredentials() ? 'idle' : 'skipped_no_credentials', fetched: 0, warnings: [] },
    facebook: {
      status: fbAdapter.hasCredentials() ? (fbOnCooldown ? 'cached_cooldown' : 'idle') : 'skipped_no_token',
      fetched: 0,
      lastFetchedAt: prevFbLastFetchedAt,
      tokenCount: initialFbMeta?.totalTokens ?? 0,
      usedTokenSlot: existingStatus?.sources?.facebook?.usedTokenSlot ?? (initialFbMeta?.totalTokens ? 1 : 0),
      nextTokenIndex: existingStatus?.sources?.facebook?.nextTokenIndex ?? 0,
      exhaustedTokenSlots: [],
      warnings: []
    }
  };

  let rawFetchedCount = 0;
  let filteredOutCount = 0;
  let filteredNotCheapCount = 0;
  let newDealsCount = 0;
  let notifiedCount = 0;
  let aiEvaluationsUsed = 0;
  const runWarnings = [];
  const checkedIdsThisRun = [];
  const processedDealsMap = new Map();
  const otherDealsMap = new Map();
  const evaluatedEntriesForSeen = [];

  const activeWatchlists = config.watchlists.filter((wl) => {
    if (!wl.enabled) return false;
    if (onlyWatchlistId && wl.id !== onlyWatchlistId) return false;
    return true;
  });

  const buildDealRecord = (rawItem, wl, evaluation, prevDeal) => ({
    id: rawItem.id,
    externalId: rawItem.externalId,
    source: rawItem.source,
    watchlistId: wl.id,
    watchlistName: wl.name,
    mode: wl.mode,
    title: rawItem.title,
    description: rawItem.description || '',
    url: rawItem.url,
    location: rawItem.location || 'ČR',
    postalCode: evaluation.postalCode ?? null,
    distanceKm: evaluation.distanceKm ?? null,
    imageUrl: rawItem.imageUrl || prevDeal?.imageUrl || null,
    postedDateText: rawItem.postedDateText || evaluation.listingAge?.postedDateText || prevDeal?.postedDateText || '',
    listedAt: rawItem.listedAt || evaluation.listingAge?.listedAt || prevDeal?.listedAt || null,
    viewsCount: rawItem.viewsCount ?? prevDeal?.viewsCount ?? null,
    isTop: Boolean(rawItem.isTop || prevDeal?.isTop),
    priceText: rawItem.priceText || '',
    currency: rawItem.currency || 'CZK',
    originalAmount: rawItem.originalAmount ?? null,
    shippingCzk: rawItem.shippingCzk ?? 0,
    firstSeenAt: prevDeal?.firstSeenAt || nowIso,
    lastSeenAt: nowIso,
    notifiedAt: prevDeal?.notifiedAt || null,
    evaluation
  });

  // 1) Stáhni všechny zdroje + surové tržní inzeráty pro porovnání cen
  const sourcesStartedAt = Date.now();
  const rawEntries = [];
  const baseListingsForComps = [];
  const checkedFbIdsThisRun = [];
  let initialBazosReported = 0;

  for (const wl of activeWatchlists) {
    for (const sourceName of wl.sources) {
      const adapter = adaptersBySource[sourceName];
      if (!adapter) continue;
      if (sourceName === 'facebook' && fbOnCooldown) continue;

      const res = await adapter.searchWatchlist(wl, {
        seenIds,
        rates: fx.rates,
        city: config.settings.defaultCityFb,
        resultsLimit: sourceName === 'facebook' ? fbResultsLimit : undefined
      });

      if (sourceStats[sourceName].fetched > 0 && res.status === 'error') {
        sourceStats[sourceName].status = 'partial';
      } else {
        sourceStats[sourceName].status = res.status;
      }
      sourceStats[sourceName].fetched += res.items.length;
      if (sourceName === 'facebook') {
        if (res.status === 'ok') sourceStats.facebook.lastFetchedAt = nowIso;
        if (Number.isFinite(res.skippedSeenCount)) {
          sourceStats.facebook.skippedSeen = (sourceStats.facebook.skippedSeen || 0) + res.skippedSeenCount;
        }
        if (res.tokenMeta) {
          sourceStats.facebook.tokenCount = res.tokenMeta.totalTokens;
          sourceStats.facebook.usedTokenSlot = res.tokenMeta.usedSlot;
          sourceStats.facebook.nextTokenIndex = res.tokenMeta.nextTokenIndex;
          sourceStats.facebook.exhaustedTokenSlots = res.tokenMeta.exhaustedSlots;
        }
        for (const id of res.checkedIds || []) checkedFbIdsThisRun.push(id);
        for (const item of res.items || []) {
          if (item?.id) checkedFbIdsThisRun.push(item.id);
        }
      }
      if (res.totalMarketReported) initialBazosReported += res.totalMarketReported;
      if (res.warnings?.length) {
        sourceStats[sourceName].warnings.push(...res.warnings);
        runWarnings.push(...res.warnings);
      }

      if (Array.isArray(res.rawListings)) {
        baseListingsForComps.push(...res.rawListings);
      } else {
        baseListingsForComps.push(...res.items);
      }

      for (const rawItem of res.items) {
        rawEntries.push({ rawItem, wl });
      }
    }
  }
  const fetchSourcesMs = Date.now() - sourcesStartedAt;

  // 2) Nasbírej široký tržní vzorek ze Sbazar.cz + Bazoše a vytvoř cenový index
  const compsStartedAt = Date.now();
  const compCollection = await collectMarketComps({
    watchlists: activeWatchlists,
    baseListings: [...baseListingsForComps, ...existingRealDeals],
    initialBazosReported,
    bazosAdapter,
    fetch: fetchImpl,
    maxExtraBazosSweeps: bazosAdapter.delayMs === 0 ? 0 : 6
  });
  const compIndex = buildMarketCompIndex(compCollection.compPool);
  const marketCompsMs = Date.now() - compsStartedAt;

  // 3) Vyhodnoť všechny stažené položky proti živému tržnímu indexu
  const aiMaxWallMs = Number(options.aiMaxWallMs ?? 150_000);
  let aiDurationMs = 0;
  const homePostalCode = config.settings.homePostalCode || '41712';
  for (const { rawItem, wl } of rawEntries) {
    rawFetchedCount++;
    checkedIdsThisRun.push(rawItem.id);
    const prevDeal = existingById.get(rawItem.id) || existingOtherById.get(rawItem.id);

    let evaluation = evaluateListing(
      { ...rawItem, firstSeenAt: prevDeal?.firstSeenAt || rawItem.firstSeenAt },
      wl,
      {
        rates: fx.rates,
        pcFlipConfig: config.settings.pcFlipConfig,
        currentYear: options.currentYear,
        nowMs: ageNowMs,
        homePostalCode: wl.homePostalCode || homePostalCode,
        compPool: compCollection.compPool,
        compIndex
      }
    );

    if (evaluation.filteredOut) {
      filteredOutCount++;
      evaluatedEntriesForSeen.push({ ...rawItem, mode: wl.mode, evaluation });
      continue;
    }

    const isNew = !existingById.has(rawItem.id);
    const enforceCheap = wl.onlyCheap === true || config.settings.onlyFaktCheap === true;
    if (enforceCheap) {
      const preCheapCheck = isFaktCheapDeal(evaluation, wl);
      if (!preCheapCheck.accepted) {
        filteredOutCount++;
        filteredNotCheapCount++;
        if (isOtherCheapDeal(evaluation, wl).accepted) {
          evaluation.analysisProvider = evaluation.analysisProvider || 'catalog-offline';
          const otherRec = buildDealRecord(rawItem, wl, evaluation, prevDeal);
          const curOther = otherDealsMap.get(otherRec.id);
          if (!curOther || (evaluation.score ?? 0) > (curOther.evaluation?.score ?? 0)) {
            otherDealsMap.set(otherRec.id, otherRec);
          }
        }
        evaluatedEntriesForSeen.push({ ...rawItem, mode: wl.mode, evaluation });
        continue;
      }
    }

    const prevFaktDeal = existingById.get(rawItem.id);
    const prevWasOffline = !prevFaktDeal || (prevFaktDeal.evaluation?.analysisProvider || 'catalog-offline') === 'catalog-offline';
    const maxAi = config.settings.maxAiEvaluationsPerRun ?? 12;
    if (prevWasOffline && llmAnalyzer.getProviderName() !== 'catalog-offline' && evaluation.score >= 55 && aiEvaluationsUsed < maxAi && (Date.now() - startedAt) < aiMaxWallMs) {
      aiEvaluationsUsed++;
      const aiStarted = Date.now();
      evaluation = await llmAnalyzer.analyze(rawItem, wl.mode, evaluation);
      aiDurationMs += Date.now() - aiStarted;
      if (evaluation.filteredOut) {
        filteredOutCount++;
        evaluatedEntriesForSeen.push({ ...rawItem, mode: wl.mode, evaluation });
        continue;
      }
      if (enforceCheap) {
        const postCheapCheck = isFaktCheapDeal(evaluation, wl);
        if (!postCheapCheck.accepted) {
          filteredOutCount++;
          filteredNotCheapCount++;
          evaluation.isFaktCheap = false;
          if (isOtherCheapDeal(evaluation, wl).accepted) {
            evaluation.isOtherCheap = true;
            const otherRec = buildDealRecord(rawItem, wl, evaluation, prevDeal);
            otherDealsMap.set(otherRec.id, otherRec);
          }
          evaluatedEntriesForSeen.push({ ...rawItem, mode: wl.mode, evaluation });
          continue;
        }
      }
    } else if (!isNew && prevFaktDeal?.evaluation?.analysisProvider && prevFaktDeal.evaluation.analysisProvider !== 'catalog-offline') {
      evaluation.aiNote = prevFaktDeal.evaluation.aiNote ?? null;
      evaluation.aiPhotoChecked = prevFaktDeal.evaluation.aiPhotoChecked ?? false;
      evaluation.analysisProvider = prevFaktDeal.evaluation.analysisProvider;
      if (prevFaktDeal.evaluation.visualCondition && evaluation.visualTier === 'unspecified') {
        evaluation.visualCondition = prevFaktDeal.evaluation.visualCondition;
        evaluation.visualTier = prevFaktDeal.evaluation.visualTier;
      }
    } else {
      evaluation.analysisProvider = evaluation.analysisProvider || 'catalog-offline';
    }

    const dealRecord = buildDealRecord(rawItem, wl, evaluation, prevFaktDeal || prevDeal);
    evaluatedEntriesForSeen.push({ ...rawItem, mode: wl.mode, evaluation });

    const minScore = wl.notifyMinScore ?? config.settings.defaultNotifyMinScore ?? 70;
    if ((isNew || forceNotify) && !dealRecord.notifiedAt && evaluation.score >= minScore) {
      if (!dryRun) {
        const notifyRes = await notifier.notifyDeal(dealRecord);
        if (notifyRes.sent.length > 0) {
          dealRecord.notifiedAt = nowIso;
          notifiedCount++;
        }
        if (notifyRes.errors.length > 0) {
          runWarnings.push(...notifyRes.errors);
        }
      }
    }

    if (isNew) newDealsCount++;

    const existingInRun = processedDealsMap.get(dealRecord.id);
    if (!existingInRun || (dealRecord.evaluation?.score ?? 0) > (existingInRun.evaluation?.score ?? 0)) {
      processedDealsMap.set(dealRecord.id, dealRecord);
    }
  }

  // 4) Přepočítej dříve uložené inzeráty dle aktuálního tržního indexu a filtrů
  const wlById = new Map(config.watchlists.map((w) => [w.id, w]));
  for (const prev of existingRealDeals) {
    if (processedDealsMap.has(prev.id)) continue;
    const prevWl = wlById.get(prev.watchlistId) || { mode: prev.mode };
    if (prevWl.enabled === false) continue;
    let reEval = evaluateListing(
      {
        ...prev,
        priceCzk: prev.evaluation?.buyPriceCzk ?? null
      },
      prevWl,
      {
        rates: fx.rates,
        pcFlipConfig: config.settings.pcFlipConfig,
        currentYear: options.currentYear,
        nowMs: ageNowMs,
        homePostalCode: prevWl.homePostalCode || homePostalCode,
        compPool: compCollection.compPool,
        compIndex
      }
    );
    if (reEval.filteredOut) continue;
    const prevEnforceCheap = prevWl.onlyCheap === true || config.settings.onlyFaktCheap === true;
    if (prevEnforceCheap && !isFaktCheapDeal(reEval, prevWl).accepted) {
      if (isOtherCheapDeal(reEval, prevWl).accepted && !otherDealsMap.has(prev.id)) {
        reEval.isFaktCheap = false;
        reEval.isOtherCheap = true;
        otherDealsMap.set(prev.id, { ...prev, evaluation: reEval });
      }
      continue;
    }

    const maxAi = config.settings.maxAiEvaluationsPerRun ?? 12;
    if ((prev.evaluation?.analysisProvider || 'catalog-offline') === 'catalog-offline' && llmAnalyzer.getProviderName() !== 'catalog-offline' && reEval.score >= 55 && aiEvaluationsUsed < maxAi && (Date.now() - startedAt) < aiMaxWallMs) {
      aiEvaluationsUsed++;
      const aiStarted = Date.now();
      reEval = await llmAnalyzer.analyze(prev, prevWl.mode, reEval);
      aiDurationMs += Date.now() - aiStarted;
      if (reEval.filteredOut) continue;
      if (prevEnforceCheap && !isFaktCheapDeal(reEval, prevWl).accepted) continue;
    } else {
      reEval = {
        ...reEval,
        aiNote: prev.evaluation?.aiNote ?? null,
        aiPhotoChecked: prev.evaluation?.aiPhotoChecked ?? false,
        visualCondition: prev.evaluation?.visualCondition && reEval.visualTier === 'unspecified'
          ? prev.evaluation.visualCondition
          : reEval.visualCondition,
        visualTier: prev.evaluation?.visualCondition && reEval.visualTier === 'unspecified'
          ? prev.evaluation.visualTier
          : reEval.visualTier,
        analysisProvider: prev.evaluation?.analysisProvider || 'catalog-offline'
      };
    }
    processedDealsMap.set(prev.id, {
      ...prev,
      postalCode: reEval.postalCode ?? prev.postalCode ?? null,
      distanceKm: reEval.distanceKm ?? prev.distanceKm ?? null,
      listedAt: prev.listedAt || reEval.listingAge?.listedAt || null,
      evaluation: reEval
    });
  }

  for (const prevOther of existingOtherDeals) {
    if (processedDealsMap.has(prevOther.id) || otherDealsMap.has(prevOther.id)) continue;
    const prevWl = wlById.get(prevOther.watchlistId) || { mode: prevOther.mode };
    if (prevWl.enabled === false) continue;
    const reEval = evaluateListing(
      { ...prevOther, priceCzk: prevOther.evaluation?.buyPriceCzk ?? null },
      prevWl,
      {
        rates: fx.rates,
        pcFlipConfig: config.settings.pcFlipConfig,
        currentYear: options.currentYear,
        nowMs: ageNowMs,
        homePostalCode: prevWl.homePostalCode || homePostalCode,
        compPool: compCollection.compPool,
        compIndex
      }
    );
    if (!reEval.filteredOut && isOtherCheapDeal(reEval, prevWl).accepted) {
      reEval.analysisProvider = prevOther.evaluation?.analysisProvider || 'catalog-offline';
      otherDealsMap.set(prevOther.id, { ...prevOther, evaluation: reEval });
    }
  }

  const maxRetained = config.settings.maxDealsRetained || 120;
  const finalDeals = selectBalancedDeals([...processedDealsMap.values()], maxRetained);
  const finalIds = new Set(finalDeals.map((d) => d.id));
  const finalOtherDeals = selectBalancedDeals(
    [...otherDealsMap.values()].filter((d) => !finalIds.has(d.id)),
    80
  );

  const durationMs = Date.now() - startedAt;
  const fbSearchLinks = generateFacebookSearchLinks(config.watchlists, config.settings.defaultCityFb);

  const dealsOutput = {
    generatedAt: nowIso,
    marketCompsPoolSize: compCollection.poolCount,
    marketTotalReported: compCollection.totalMarketReported,
    count: finalDeals.length,
    otherCount: finalOtherDeals.length,
    deals: finalDeals,
    otherDeals: finalOtherDeals
  };

  const marketCompsSummary = serializeCompIndexSummary(compIndex, {
    generatedAt: nowIso,
    poolCount: compCollection.poolCount,
    totalMarketReported: compCollection.totalMarketReported
  });

  const seenListings = serializeSeenListings(compCollection.compPool, evaluatedEntriesForSeen, {
    generatedAt: nowIso,
    poolCount: compCollection.poolCount,
    totalMarketReported: compCollection.totalMarketReported,
    nowMs: ageNowMs
  });

  const nextRecentCheckedIds = [...new Set([...checkedIdsThisRun, ...priorRecentIds])].slice(0, 400);
  const nextFacebookCheckedIds = [...new Set([
    ...checkedFbIdsThisRun,
    ...checkedIdsThisRun.filter((id) => String(id).startsWith('facebook:')),
    ...priorFbCheckedIds,
    ...priorSeenFbIds
  ])].slice(0, 2000);

  const statusOutput = {
    status: 'ok',
    paused: false,
    lastRunAt: nowIso,
    durationMs,
    timingsMs: {
      fetchSources: fetchSourcesMs,
      marketComps: marketCompsMs,
      ai: aiDurationMs,
      supabase: 0
    },
    scanIntervalMinutes: config.settings.scanIntervalMinutes || 10,
    homePostalCode,
    trigger: process.env.GITHUB_EVENT_NAME || (dryRun ? 'dry_run' : 'local'),
    repository: process.env.GITHUB_REPOSITORY || null,
    aiProvider: llmAnalyzer.getProviderName(),
    activeGeminiModel: llmAnalyzer.activeGeminiModel || null,
    notificationChannels: notifier.getConfiguredChannels(),
    exchangeRates: fx,
    stats: {
      activeWatchlists: activeWatchlists.length,
      rawFetched: rawFetchedCount,
      filteredOut: filteredOutCount,
      filteredNotCheap: filteredNotCheapCount,
      newDeals: newDealsCount,
      totalStored: finalDeals.length,
      otherDealsStored: finalOtherDeals.length,
      seenListingsStored: seenListings.count,
      notified: notifiedCount,
      aiEvaluationsUsed,
      bazosDetailFetches: bazosAdapter.detailFetchesUsed ?? 0,
      marketCompsPoolSize: compCollection.poolCount,
      marketTotalReported: compCollection.totalMarketReported
    },
    sources: sourceStats,
    facebookSearchLinks: fbSearchLinks,
    recentCheckedIds: nextRecentCheckedIds,
    facebookCheckedIds: nextFacebookCheckedIds,
    backup: {
      githubSyncedAt: nowIso,
      supabase: existingStatus.backup?.supabase || {
        enabled: supabaseClient.hasCredentials(),
        ok: false,
        status: supabaseClient.hasCredentials() ? 'pending' : 'not_configured',
        backedUpAt: null,
        dealsUpserted: 0,
        error: null
      }
    },
    warnings: runWarnings
  };

  await mkdir(dirname(dealsPath), { recursive: true });
  await mkdir(dirname(statusPath), { recursive: true });
  await mkdir(dirname(marketCompsPath), { recursive: true });
  await mkdir(dirname(seenListingsPath), { recursive: true });
  await writeFile(dealsPath, `${JSON.stringify(dealsOutput, null, 2)}\n`, 'utf8');
  await writeFile(marketCompsPath, `${JSON.stringify(marketCompsSummary, null, 2)}\n`, 'utf8');
  await writeFile(seenListingsPath, `${JSON.stringify(seenListings)}\n`, 'utf8');

  const supaStarted = Date.now();
  const backupRes = dryRun
    ? {
        enabled: supabaseClient.hasCredentials(),
        ok: false,
        status: 'skipped_dry_run',
        backedUpAt: null,
        dealsUpserted: 0,
        error: null
      }
    : await supabaseClient.backupScanSnapshot({
        watchlists: config.watchlists,
        deals: finalDeals,
        statusOutput,
        marketCompsSummary
      });
  statusOutput.timingsMs.supabase = Date.now() - supaStarted;
  statusOutput.durationMs = Date.now() - startedAt;

  statusOutput.backup.supabase = backupRes;
  if (backupRes.enabled && !backupRes.ok && backupRes.error) {
    runWarnings.push(`Supabase záloha selhala: ${backupRes.error}`);
  }

  await writeFile(statusPath, `${JSON.stringify(statusOutput, null, 2)}\n`, 'utf8');

  return { dealsOutput, statusOutput, marketCompsSummary, seenListings };
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  const { statusOutput } = await runScanner();
  const t = statusOutput.timingsMs || {};
  console.log(
    `[DealRadar] Dokončeno za ${statusOutput.durationMs} ms (zdroje ${t.fetchSources ?? '?'}ms, comps ${t.marketComps ?? '?'}ms, AI ${t.ai ?? '?'}ms, DB ${t.supabase ?? '?'}ms) | Nalezeno nových: ${statusOutput.stats.newDeals} | Vyřazeno filtrem: ${statusOutput.stats.filteredOut} | Uloženo: ${statusOutput.stats.totalStored} (+${statusOutput.stats.otherDealsStored} ostatních levných) | Viděno: ${statusOutput.stats.seenListingsStored} | Notifikací: ${statusOutput.stats.notified}`
  );
  if (statusOutput.warnings.length) {
    console.warn('[DealRadar] Varování:', statusOutput.warnings.join(' | '));
  }
}
