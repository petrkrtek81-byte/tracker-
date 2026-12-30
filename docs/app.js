import { DEFAULT_RATES, formatCzk, parsePriceFromText } from './shared/currency.js';
import {
  evaluateListing,
  evaluateSaleDifficulty,
  extractMotoSpecs,
  extractPcComponents,
  mergeSeasonalAiEstimate
} from './shared/valuation.js';
import {
  filterMotoCrossListing,
  filterPcFlipListing,
  isSoldOrUnavailable,
  isWtbListing
} from './shared/filters.js';
import { classifyGeneralSubject } from './shared/marketComps.js';
import { analyzeListingAge, formatAgeText } from './shared/listingAge.js';
import {
  cleanOcrListingText,
  extractListingFromHtml,
  extractListingFromJinaText,
  extractListingFromSbazarApi,
  parseBazosSearchHtml,
  parseListingUrl,
  parseSbazarSearchResponse
} from './shared/urlParser.js';
import { FB_CITIES, generateFacebookSearchLinks } from './shared/fbLinks.js';

const LOCAL_DEALS_KEY = 'dealradar_local_deals_v1';
const WATCHLISTS_OVERRIDE_KEY = 'dealradar_watchlists_override_v1';
const GH_SETTINGS_KEY = 'dealradar_gh_settings_v1';
const NOTIFY_PREFS_KEY = 'dealradar_notify_prefs_v1';
const MONITOR_PREFS_KEY = 'dealradar_monitor_prefs_v1';
const GEMINI_KEY_STORAGE = 'dealradar_az_gemini_v1';
const DISMISSED_DEALS_KEY = 'dealradar_dismissed_deals_v1';

const MODE_LABELS = {
  pc_flip: 'Levné PC',
  moto_cross: 'Cross KTM',
  general: 'Obecné'
};

const SOURCE_LABELS = {
  bazos: 'Bazoš',
  sbazar: 'Sbazar',
  ebay: 'eBay',
  facebook: 'Facebook',
  manual: 'Ruční nález'
};

function loadJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJsonStorage(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // Ignorovat v případě plného úložiště
  }
}

function loadMonitorPrefs() {
  const saved = loadJsonStorage(MONITOR_PREFS_KEY, null);
  return {
    active: true,
    clearedAfterIso: null,
    intervalMinutes: 10,
    ...(saved && typeof saved === 'object' ? saved : {})
  };
}

function saveMonitorPrefs(prefs) {
  saveJsonStorage(MONITOR_PREFS_KEY, prefs);
}

const state = {
  deals: [],
  otherDeals: [],
  localDeals: loadJsonStorage(LOCAL_DEALS_KEY, []),
  dismissedIds: new Set(loadJsonStorage(DISMISSED_DEALS_KEY, [])),
  status: null,
  marketComps: null,
  seenListingsData: null,
  seenCategory: 'all',
  seenSearchQuery: '',
  seenSortBy: 'tier',
  watchlistsConfig: null,
  activeTab: 'feed',
  modeFilter: 'all',
  sourceFilter: 'all',
  showOtherCheap: false,
  searchQuery: '',
  maxPriceFilter: '',
  sortBy: 'score',
  motoDistanceMaxKm: 'all',
  onlyGood: false,
  fbCity: 'prague',
  monitorPrefs: loadMonitorPrefs(),
  supabaseLive: null,
  ghLiveRun: null,
  edgeGeminiAvailable: null,
  edgeGeminiChecked: false,
  edgeFetchUnavailable: false,
  activeGeminiModel: null,
  deadGeminiModels: new Set(),
  analyzerPhotos: [],
  analyzerPhotoNote: '',
  analyzerFetchedImageUrl: null,
  analyzerPostedDateText: '',
  analyzerViewsCount: null,
  lastAutoFetchedUrl: '',
  lastOcrText: '',
  lastAutoOcrPrice: '',
  analyzerAiResult: null,
  deferredInstallPrompt: null,
  lastAnalyzerResult: null,
  liveCompCache: new Map(),
  liveCompsNote: '',
  analyzerDirty: false,
  analyzerRunSeq: 0
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeExternalUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '#';
  } catch {
    return '#';
  }
}

function openListingInAppOrWeb(rawUrl) {
  const safe = safeExternalUrl(rawUrl);
  if (!safe || safe === '#') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  if (!isIos && !isAndroid) return false;

  let u;
  try {
    u = new URL(safe);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();

  const openWithFallback = (appUrl, webFallbackUrl) => {
    let appOpened = false;
    const onHide = () => {
      if (document.hidden) appOpened = true;
    };
    document.addEventListener('visibilitychange', onHide, { once: true });
    window.addEventListener('pagehide', onHide, { once: true });
    window.location.href = appUrl;
    setTimeout(() => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
      if (!appOpened && !document.hidden) {
        window.open(webFallbackUrl, '_blank', 'noopener,noreferrer');
      }
    }, 850);
    return true;
  };

  if (/(?:^|\.)(?:facebook\.com|fb\.com)$/i.test(host)) {
    const fbAppUrl = `fb://facewebmodal/f?href=${encodeURIComponent(safe)}`;
    return openWithFallback(fbAppUrl, safe);
  }

  if (/(?:^|\.)bazos\.cz$/i.test(host)) {
    if (isAndroid) {
      const intentUrl = `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=cz.bazos;S.browser_fallback_url=${encodeURIComponent(safe)};end`;
      window.location.href = intentUrl;
      return true;
    }
    // Na iOS v PWA target="_blank" otevírá SFSafariViewController místo aplikace Bazoš;
    // přímá navigace spustí iOS Universal Link do nainstalované aplikace Bazoš.
    window.location.href = safe;
    return true;
  }

  if (/(?:^|\.)ebay\./i.test(host)) {
    const itm = u.pathname.match(/\/itm\/(?:[^/]+\/)?(\d{8,15})/);
    if (itm) {
      return openWithFallback(`ebay://item/view?id=${itm[1]}`, safe);
    }
  }

  return false;
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const anchor = e.target?.closest?.('a[href][target="_blank"]');
    if (!anchor) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (openListingInAppOrWeb(anchor.href)) {
      e.preventDefault();
    }
  });
}

function safeImageUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (/^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[a-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const u = new URL(trimmed);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

function renderDealPhotoInner(deal) {
  const imgUrl = safeImageUrl(deal?.imageUrl);
  const mode = deal?.mode;
  const fallbackIcon = mode === 'moto_cross'
    ? '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="18.5" cy="17.5" r="3.5"/><path d="M5.5 17.5L10 10h4l3 7.5M9 10l-1.5-3H11M14 10l2-2h2.5"/></svg>'
    : mode === 'pc_flip'
      ? '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="4" y="4" width="16" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>'
      : '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10.5" r="1.5"/><path d="M21 15l-5-4-6 6"/></svg>';

  if (!imgUrl) {
    return `<div class="deal-photo-fallback">${fallbackIcon}<span>Bez fotky</span></div>`;
  }

  return `
    <img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(deal.title || 'Fotka inzerátu')}" class="deal-photo-img" loading="lazy" referrerpolicy="no-referrer" onerror="this.classList.add('hidden');if(this.nextElementSibling)this.nextElementSibling.classList.remove('hidden');">
    <div class="deal-photo-fallback hidden">${fallbackIcon}<span>Bez fotky</span></div>
  `;
}

function formatRelativeTime(iso) {
  if (!iso) return 'zatím neproběhl';
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return iso;
  const diffMin = Math.round((Date.now() - ts) / 60000);
  if (diffMin < 1) return 'právě teď';
  if (diffMin < 60) return `před ${diffMin} min`;
  const diffHrs = Math.round(diffMin / 60);
  if (diffHrs < 24) return `před ${diffHrs} h`;
  return new Date(ts).toLocaleString('cs-CZ');
}

function inferRepoFromLocation() {
  const host = window.location.hostname;
  const pathParts = window.location.pathname.split('/').filter(Boolean);
  if (host.endsWith('.github.io')) {
    const owner = host.replace('.github.io', '');
    const repo = pathParts[0] || `${owner}.github.io`;
    return `${owner}/${repo}`;
  }
  return '';
}

function getRates() {
  return state.status?.exchangeRates?.rates || DEFAULT_RATES;
}

async function fetchInitialData() {
  const ts = Date.now();
  const opts = { cache: 'no-store' };
  const [dealsRes, statusRes, wlRes, compsRes] = await Promise.allSettled([
    fetch(`./data/deals.json?t=${ts}`, opts).then((r) => (r.ok ? r.json() : null)),
    fetch(`./data/status.json?t=${ts}`, opts).then((r) => (r.ok ? r.json() : null)),
    fetch(`./data/watchlists.json?t=${ts}`, opts).then((r) => (r.ok ? r.json() : null)),
    fetch(`./data/market_comps.json?t=${ts}`, opts).then((r) => (r.ok ? r.json() : null))
  ]);

  if (dealsRes.status === 'fulfilled' && dealsRes.value) {
    state.deals = dealsRes.value.deals || [];
    state.otherDeals = dealsRes.value.otherDeals || [];
    state.seenListingsData = null;
  }
  if (statusRes.status === 'fulfilled' && statusRes.value) {
    state.status = statusRes.value;
    state.fbCity = statusRes.value.exchangeRates ? (state.watchlistsConfig?.settings?.defaultCityFb || state.fbCity) : state.fbCity;
  }
  if (compsRes.status === 'fulfilled' && compsRes.value) {
    state.marketComps = compsRes.value;
  }

  const localOverride = loadJsonStorage(WATCHLISTS_OVERRIDE_KEY, null);
  if (localOverride) {
    state.watchlistsConfig = localOverride;
  } else if (wlRes.status === 'fulfilled' && wlRes.value) {
    state.watchlistsConfig = wlRes.value;
  }

  if (state.watchlistsConfig?.settings?.defaultCityFb) {
    state.fbCity = state.watchlistsConfig.settings.defaultCityFb;
  }

  renderAll();
  updateNotificationUi();
  checkNewDealsAndNotify(getCombinedDeals({ includeOther: false }).filter((d) => !d.isManual));

  Promise.allSettled([probeSupabaseLiveStatus(), probeGitHubLiveRun(), probeGeminiEdgeAvailability()]).then(() => {
    renderHeaderMeta();
    renderMonitorControlBar();
    renderStatusTab();
    updateAnalyzerGeminiStatusUi();
  });
}

function getLocalGeminiKey() {
  return (document.getElementById('az-gemini-key')?.value.trim() || localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim();
}

function updateAnalyzerGeminiStatusUi() {
  const localKey = getLocalGeminiKey();
  const hasEdge = state.edgeGeminiAvailable === true;
  const active = Boolean(localKey || hasEdge);
  const pill = document.getElementById('az-gemini-pill');
  const st = document.getElementById('az-gemini-status');
  if (pill) {
    pill.textContent = localKey
      ? 'Aktivní ✓'
      : hasEdge
        ? 'Aktivní ✓ (Supabase)'
        : 'Nepřipojeno';
    pill.className = `badge ${active ? 'badge-ai' : 'badge-mode'}`;
  }
  if (st) {
    if (localKey) {
      if (!st.textContent || st.textContent.includes('Supabase') || st.textContent.includes('Edge Function') || st.textContent.includes('404')) {
        st.textContent = state.activeGeminiModel
          ? `✓ Gemini AI aktivní (${state.activeGeminiModel}).`
          : '✓ Gemini klíč uložen lokálně — aktivuje se při kliknutí na Analyzovat inzerát.';
      }
    } else if (hasEdge) {
      st.textContent = '✓ Napojeno automaticky přes Supabase Edge Function (využívá GEMINI_API_KEY ze Secrets).';
    } else if (state.edgeGeminiChecked) {
      st.textContent = 'Supabase funkce „gemini-analyze“ zatím není nasazená (404 — chybí SUPABASE_ACCESS_TOKEN v GitHub Secrets). Vlož svůj klíč AIza… níže pro okamžitou aktivaci Gemini AI v prohlížeči.';
    }
  }
}

async function probeGeminiEdgeAvailability() {
  const settings = state.watchlistsConfig?.settings || {};
  const url = String(settings.supabaseUrl || '').replace(/\/+$/, '');
  const pubKey = String(settings.supabasePublishableKey || '').trim();
  if (!url || !pubKey) {
    state.edgeGeminiAvailable = false;
    state.edgeGeminiChecked = true;
    return false;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3500);
  try {
    const res = await fetch(`${url}/functions/v1/gemini-analyze`, {
      method: 'GET',
      headers: { apikey: pubKey },
      signal: ctrl.signal,
      cache: 'no-store'
    });
    state.edgeGeminiChecked = true;
    if (!res.ok) {
      state.edgeGeminiAvailable = false;
      return false;
    }
    const data = await res.json().catch(() => ({}));
    state.edgeGeminiAvailable = Boolean(data?.configured ?? data?.ok);
    return state.edgeGeminiAvailable;
  } catch {
    state.edgeGeminiChecked = true;
    state.edgeGeminiAvailable = false;
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function probeGitHubLiveRun() {
  const ghSaved = loadJsonStorage(GH_SETTINGS_KEY, {});
  const repo = String(document.getElementById('gh-repo')?.value.trim() || ghSaved.repo || inferRepoFromLocation() || state.status?.repository || '').trim();
  if (!repo || !repo.includes('/')) {
    state.ghLiveRun = null;
    return null;
  }
  const token = String(document.getElementById('gh-token')?.value.trim() || ghSaved.token || '').trim();
  const headers = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/scan.yml/runs?per_page=1`, {
      headers,
      cache: 'no-store'
    });
    if (!res.ok) return state.ghLiveRun;
    const data = await res.json();
    const run = Array.isArray(data?.workflow_runs) ? data.workflow_runs[0] : null;
    if (run) {
      state.ghLiveRun = {
        id: run.id,
        status: run.status,
        conclusion: run.conclusion,
        createdAt: run.created_at,
        updatedAt: run.updated_at,
        htmlUrl: run.html_url
      };
    }
    return state.ghLiveRun;
  } catch {
    return state.ghLiveRun;
  }
}

async function probeSupabaseLiveStatus() {
  const settings = state.watchlistsConfig?.settings || {};
  const url = String(settings.supabaseUrl || '').replace(/\/+$/, '');
  const pubKey = String(settings.supabasePublishableKey || '').trim();
  if (!url || !pubKey) {
    state.supabaseLive = null;
    return null;
  }
  try {
    const res = await fetch(`${url}/rest/v1/dealradar_scan_runs?select=ran_at,total_stored,new_deals&order=ran_at.desc&limit=1`, {
      headers: { apikey: pubKey },
      cache: 'no-cache'
    });
    if (res.ok) {
      const rows = await res.json().catch(() => []);
      state.supabaseLive = {
        url,
        connected: true,
        tablesReady: true,
        latestRun: Array.isArray(rows) && rows[0] ? rows[0] : null,
        error: null
      };
      return state.supabaseLive;
    }
    const txt = await res.text().catch(() => '');
    const missingTable = res.status === 404 || txt.includes('PGRST205');
    state.supabaseLive = {
      url,
      connected: missingTable,
      tablesReady: false,
      latestRun: null,
      error: missingTable ? 'missing_schema' : `HTTP ${res.status}`
    };
    return state.supabaseLive;
  } catch (err) {
    state.supabaseLive = {
      url,
      connected: false,
      tablesReady: false,
      latestRun: null,
      error: err.message
    };
    return state.supabaseLive;
  }
}

function passesWatchlistAndFeedLimits(deal) {
  if (!deal) return false;
  const rawPrice = deal.evaluation?.buyPriceCzk ?? deal.priceCzk;
  const price = rawPrice === null || rawPrice === undefined || rawPrice === '' ? NaN : Number(rawPrice);

  if (state.maxPriceFilter !== '' && state.maxPriceFilter !== null && state.maxPriceFilter !== undefined) {
    const userMax = Number(state.maxPriceFilter);
    if (Number.isFinite(userMax) && userMax > 0 && Number.isFinite(price) && price > userMax) {
      return false;
    }
  }

  if (deal.isManual) return true;
  const wls = state.watchlistsConfig?.watchlists || [];
  const sameModeWls = wls.filter((w) => w.mode === deal.mode);
  const enabledSameModeWls = sameModeWls.filter((w) => w.enabled !== false);
  if (sameModeWls.length > 0 && enabledSameModeWls.length === 0) {
    return false;
  }

  const matchedWl = deal.watchlistId ? wls.find((w) => w.id === deal.watchlistId) : null;
  const activeWls = matchedWl ? (matchedWl.enabled === false ? [] : [matchedWl]) : enabledSameModeWls;
  if (activeWls.length > 0 && Number.isFinite(price) && price > 0) {
    const fitsAny = activeWls.some((w) => {
      const minNum = w.minPriceCzk === null || w.minPriceCzk === undefined || w.minPriceCzk === '' ? NaN : Number(w.minPriceCzk);
      const maxNum = w.maxPriceCzk === null || w.maxPriceCzk === undefined || w.maxPriceCzk === '' ? NaN : Number(w.maxPriceCzk);
      const minOk = !Number.isFinite(minNum) || minNum <= 0 || price >= minNum;
      const maxOk = !Number.isFinite(maxNum) || maxNum <= 0 || price <= maxNum;
      return minOk && maxOk;
    });
    if (!fitsAny) return false;
  }
  return true;
}

function getCombinedDeals({ includeOther = state.showOtherCheap } = {}) {
  const clearedAfterTs = state.monitorPrefs?.clearedAfterIso
    ? new Date(state.monitorPrefs.clearedAfterIso).getTime()
    : 0;
  const strictDeals = (state.deals || []).map((d) => ({ ...d, _tier: 'fakt_cheap' }));
  const otherDeals = includeOther
    ? (state.otherDeals || []).map((d) => ({ ...d, _tier: 'other_cheap' }))
    : [];
  const merged = [
    ...(state.localDeals || []).map((d) => ({ ...d, _tier: 'manual' })),
    ...strictDeals,
    ...otherDeals
  ];
  const seen = new Set();
  return merged.filter((d) => {
    if (!d || seen.has(d.id)) return false;
    seen.add(d.id);
    if (!d.isManual && state.dismissedIds?.has(d.id)) return false;
    if (clearedAfterTs > 0 && !d.isManual) {
      const ts = new Date(d.lastSeenAt || d.firstSeenAt || state.status?.lastRunAt || 0).getTime();
      if (Number.isFinite(ts) && ts > 0 && ts <= clearedAfterTs) return false;
    }
    return passesWatchlistAndFeedLimits(d);
  });
}

function getDealGainMetric(deal) {
  const e = deal.evaluation || {};
  if (deal.mode === 'pc_flip') return Number.isFinite(e.quickSaleProfitCzk) ? e.quickSaleProfitCzk : -999999;
  if (Number.isFinite(e.quickSaleSavingsCzk)) return e.quickSaleSavingsCzk;
  return -999999;
}

function getSupabaseBackupSummaryText(st) {
  const live = state.supabaseLive;
  const supa = st?.backup?.supabase;
  const bestAt = live?.latestRun?.ran_at || (supa?.ok ? supa.backedUpAt : null);
  if (bestAt) {
    return `Supabase ✓ (${formatRelativeTime(bestAt)})`;
  }
  if (supa?.status === 'error') {
    return 'Supabase ⚠️ chyba zálohy';
  }
  if (live?.connected && !live?.tablesReady) {
    return 'Supabase napojen · čeká na schema.sql';
  }
  if (live?.tablesReady || supa?.enabled) {
    return 'Supabase připraven (čeká na secret klíč)';
  }
  return 'Supabase čeká na nastavení';
}

function getEffectiveLastRunIso() {
  const candidates = [
    state.status?.lastRunAt,
    state.supabaseLive?.latestRun?.ran_at
  ].filter(Boolean);
  let bestIso = null;
  let bestTs = 0;
  for (const iso of candidates) {
    const ts = new Date(iso).getTime();
    if (Number.isFinite(ts) && ts > bestTs) {
      bestTs = ts;
      bestIso = iso;
    }
  }
  return bestIso;
}

function setMonitorFeedback(message = '', { showPatInput = false, showPatToggle = false } = {}) {
  const row = document.getElementById('monitor-feedback-row');
  const txt = document.getElementById('monitor-feedback-text');
  const patInput = document.getElementById('monitor-pat-input');
  const patBtn = document.getElementById('monitor-pat-save-btn');
  const patShowBtn = document.getElementById('monitor-pat-show-btn');
  if (!row || !txt) return;
  if (!message) {
    row.classList.add('hidden');
    return;
  }
  txt.textContent = message;
  if (patInput) patInput.classList.toggle('hidden', !showPatInput);
  if (patBtn) patBtn.classList.toggle('hidden', !showPatInput);
  if (patShowBtn) patShowBtn.classList.toggle('hidden', !showPatToggle || showPatInput);
  row.classList.remove('hidden');
}

function renderMonitorControlBar() {
  const st = state.status;
  const active = state.monitorPrefs?.active !== false && st?.paused !== true;
  const intervalMin = st?.scanIntervalMinutes || state.watchlistsConfig?.settings?.scanIntervalMinutes || 10;
  const lastRunIso = getEffectiveLastRunIso();
  const staleMin = lastRunIso ? Math.round((Date.now() - new Date(lastRunIso).getTime()) / 60000) : null;
  const ghRunning = state.ghLiveRun?.status === 'queued' || state.ghLiveRun?.status === 'in_progress';
  const hasPat = Boolean(document.getElementById('gh-token')?.value.trim() || loadJsonStorage(GH_SETTINGS_KEY, {}).token);

  const badgeEl = document.getElementById('monitor-state-badge');
  const toggleBtn = document.getElementById('monitor-toggle-btn');
  const lastCheckEl = document.getElementById('monitor-last-check-text');
  const nextCheckEl = document.getElementById('monitor-next-check-text');
  const backupEl = document.getElementById('monitor-backup-text');

  if (badgeEl) {
    if (ghRunning) {
      badgeEl.className = 'monitor-pill monitor-pill-on';
      badgeEl.textContent = '● Probíhá sken na GitHubu…';
    } else if (!active) {
      badgeEl.className = 'monitor-pill monitor-pill-off';
      badgeEl.textContent = '○ Hlídání POZASTAVENO';
    } else if (staleMin !== null && staleMin >= 22) {
      badgeEl.className = 'monitor-pill monitor-pill-off';
      badgeEl.textContent = `○ Cron zpožděn (${formatRelativeTime(lastRunIso)})`;
    } else {
      badgeEl.className = 'monitor-pill monitor-pill-on';
      badgeEl.textContent = `● Hlídání AKTIVNÍ (${intervalMin} min)`;
    }
  }

  if (toggleBtn) {
    toggleBtn.textContent = active ? 'Pozastavit hlídání' : `Zapnout hlídání (${intervalMin} min)`;
    toggleBtn.className = `btn btn-sm ${active ? 'btn-secondary' : 'btn-primary'}`;
  }

  if (lastCheckEl) {
    if (lastRunIso) {
      const hm = new Date(lastRunIso).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' });
      lastCheckEl.textContent = `Poslední kontrola: ${formatRelativeTime(lastRunIso)} (${hm})`;
    } else if (st?.clearedAt) {
      lastCheckEl.textContent = `Smazáno (${formatRelativeTime(st.clearedAt)}) — čeká na další sken`;
    } else {
      lastCheckEl.textContent = 'Poslední kontrola: zatím neproběhla';
    }
  }

  if (nextCheckEl) {
    if (ghRunning) {
      nextCheckEl.textContent = 'Stahuji Bazoš & ověřuji ceny (~20 s)…';
    } else if (!active) {
      nextCheckEl.textContent = 'Automatická kontrola pozastavena';
    } else if (staleMin !== null && staleMin >= 22) {
      nextCheckEl.textContent = hasPat
        ? 'GitHub free cron pozdržel spuštění · klikni „Zkontrolovat teď“'
        : 'GitHub free cron čeká ve frontě · běží sám bez klíče';
    } else if (lastRunIso) {
      const nextTs = new Date(lastRunIso).getTime() + intervalMin * 60000;
      const remMin = Math.ceil((nextTs - Date.now()) / 60000);
      nextCheckEl.textContent = remMin > 0
        ? `Interval: každých ${intervalMin} min (další za ~${remMin} min)`
        : `Interval: každých ${intervalMin} min (další běh za chvíli)`;
    } else {
      nextCheckEl.textContent = `Interval: každých ${intervalMin} min`;
    }
  }

  if (backupEl) {
    const ghIso = st?.backup?.githubSyncedAt || lastRunIso || st?.clearedAt;
    const ghText = ghIso ? `GitHub ${formatRelativeTime(ghIso)}` : 'GitHub připraven';
    const supaText = getSupabaseBackupSummaryText(st);
    backupEl.textContent = `Záloha: ${ghText} · ${supaText}`;
  }

  if (Date.now() < (state.manualFeedbackUntil || 0)) {
    return;
  }

  if (!ghRunning && active && staleMin !== null && staleMin >= 22) {
    setMonitorFeedback(
      hasPat
        ? 'GitHub free cron tento interval opozdil. Kliknutím na „Zkontrolovat teď“ spustíš sken hned.'
        : 'GitHub free cron tento interval mírně pozdržel — automat běží sám na pozadí i bez klíče.',
      { showPatInput: false, showPatToggle: !hasPat }
    );
  } else if (!ghRunning) {
    setMonitorFeedback('');
  }
}

function renderHeaderMeta() {
  const el = document.getElementById('header-scan-meta');
  const lastRunIso = getEffectiveLastRunIso();
  const poolSize = state.status?.stats?.marketCompsPoolSize || state.marketComps?.poolCount || 0;
  const poolBtnHtml = poolSize
    ? ` · <button type="button" class="link-inline" id="header-seen-btn" title="Rozkliknout všech ${poolSize} viděných inzerátů">porovnáno ${poolSize.toLocaleString('cs-CZ')} cen ↗</button>`
    : '';
  const shownCount = getCombinedDeals().length;
  if (lastRunIso) {
    el.innerHTML = `Kontrola: ${escapeHtml(formatRelativeTime(lastRunIso))} · ${shownCount} nabídek${poolBtnHtml}`;
  } else {
    el.innerHTML = `${shownCount} nabídek${poolBtnHtml}`;
  }
}

function getDealAgeMeta(deal) {
  const stored = deal?.evaluation?.listingAge;
  if (stored && (stored.badgeText || stored.note || Number.isFinite(stored.ageDays))) {
    return stored;
  }
  return analyzeListingAge(deal, deal?.evaluation || {});
}

function renderFeed() {
  const strictDeals = getCombinedDeals({ includeOther: false });
  const allWithOther = getCombinedDeals({ includeOther: true });
  const otherOnlyCount = Math.max(0, allWithOther.length - strictDeals.length);
  const allDeals = state.showOtherCheap ? allWithOther : strictDeals;

  const faktBtn = document.getElementById('tier-fakt-cheap-btn');
  const otherBtn = document.getElementById('tier-other-cheap-btn');
  const faktCountEl = document.getElementById('tier-fakt-count');
  const otherCountEl = document.getElementById('tier-other-count');
  if (faktCountEl) faktCountEl.textContent = String(strictDeals.length);
  if (otherCountEl) otherCountEl.textContent = String(otherOnlyCount);
  if (faktBtn) faktBtn.classList.toggle('active', !state.showOtherCheap);
  if (otherBtn) otherBtn.classList.toggle('active', Boolean(state.showOtherCheap));

  const goodDeals = strictDeals.filter((d) => (d.evaluation?.score ?? 0) >= 70);
  const topPcProfit = allDeals
    .filter((d) => d.mode === 'pc_flip' && Number.isFinite(d.evaluation?.quickSaleProfitCzk))
    .reduce((max, d) => Math.max(max, d.evaluation.quickSaleProfitCzk), 0);

  const totalReported = state.status?.stats?.marketTotalReported || state.marketComps?.totalMarketReported || 0;
  const poolChecked = state.status?.stats?.marketCompsPoolSize || state.marketComps?.poolCount || allWithOther.length;

  document.getElementById('feed-kpis').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Fakt cheap nabídky (≥70 b.)</div>
      <div class="kpi-val">${goodDeals.length} <span class="muted small">/ +${otherOnlyCount} levných</span></div>
      <div class="kpi-sub">Po odfiltrování šumu &amp; kontrole -20%</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Nejvyšší zisk (prodá se hned)</div>
      <div class="kpi-val" style="color:var(--highlight)">${topPcProfit > 0 ? `+${formatCzk(topPcProfit)}` : '—'}</div>
      <div class="kpi-sub">Po -20% slevě oproti trhu</div>
    </div>
    <button type="button" class="kpi-card kpi-card-clickable" id="open-seen-listings-kpi" title="Zobrazit seznam všech viděných a porovnaných inzerátů">
      <div class="kpi-label">Porovnání ostatních cen <span class="kpi-action-hint">Zobrazit vše ↗</span></div>
      <div class="kpi-val">${poolChecked.toLocaleString('cs-CZ')} inzerátů</div>
      <div class="kpi-sub">${totalReported ? `Z ${totalReported.toLocaleString('cs-CZ')} na trhu` : 'Bazoš + Sbazar'} · klikni pro detail všech</div>
    </button>
  `;

  const q = state.searchQuery.trim().toLowerCase();
  const maxDistKm = state.motoDistanceMaxKm !== 'all' ? Number(state.motoDistanceMaxKm) : null;
  const filtered = allDeals.filter((deal) => {
    if (state.modeFilter !== 'all' && deal.mode !== state.modeFilter) return false;
    if (state.sourceFilter !== 'all' && deal.source !== state.sourceFilter) return false;
    if (state.onlyGood && (deal.evaluation?.score ?? 0) < 70) return false;
    if (maxDistKm !== null && deal.mode === 'moto_cross') {
      const dist = deal.distanceKm ?? deal.evaluation?.distanceKm;
      if (!Number.isFinite(dist) || dist > maxDistKm) return false;
    }
    if (q) {
      const hay = `${deal.title} ${deal.description} ${deal.location} ${deal.evaluation?.model || ''} ${deal.evaluation?.subjectLabel || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (state.sortBy === 'profit') return getDealGainMetric(b) - getDealGainMetric(a);
    if (state.sortBy === 'price_asc') return (a.evaluation?.buyPriceCzk ?? 9e9) - (b.evaluation?.buyPriceCzk ?? 9e9);
    if (state.sortBy === 'distance_asc') {
      const da = Number.isFinite(a.distanceKm ?? a.evaluation?.distanceKm) ? (a.distanceKm ?? a.evaluation?.distanceKm) : 9e9;
      const db = Number.isFinite(b.distanceKm ?? b.evaluation?.distanceKm) ? (b.distanceKm ?? b.evaluation?.distanceKm) : 9e9;
      return da - db;
    }
    if (state.sortBy === 'newest') return String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || ''));
    return (b.evaluation?.score ?? 0) - (a.evaluation?.score ?? 0);
  });

  const grid = document.getElementById('deals-grid');
  const teaser = document.getElementById('feed-other-teaser');
  if (filtered.length === 0) {
    const fbStatus = state.status?.sources?.facebook?.status;
    if (state.sourceFilter === 'facebook') {
      const fbLinks = generateFacebookSearchLinks(state.watchlistsConfig?.watchlists || [], state.fbCity);
      const cityLabel = FB_CITIES.find((c) => c.id === state.fbCity)?.label || state.fbCity;
      const isMissingToken = !fbStatus || fbStatus === 'skipped_no_token';
      const reasonText = isMissingToken
        ? 'Automatický sken Facebook Marketplace je přeskočený, protože v GitHub Secrets repozitáře chybí <code>APIFY_TOKEN</code> (Facebook bez scraperu/přihlášení server přesměruje na login).'
        : fbStatus === 'error'
          ? `Napojení na Apify vrátilo chybu (${escapeHtml((state.status?.sources?.facebook?.warnings || [])[0] || 'zkontroluj APIFY_TOKEN a kredit')}).`
          : 'Žádný stažený FB inzerát teď neodpovídá zvoleným filtrům (zkus „+ Ostatní levné“ nebo upravit limit ceny/vzdálenosti).';
      grid.innerHTML = `
        <div class="empty-state">
          <h3>Facebook Marketplace: 0 automatických nabídek</h3>
          <p class="muted">${reasonText}</p>
          <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:12px">
            <button type="button" class="btn btn-primary btn-sm" id="empty-open-analyzer-btn">Analyzovat FB odkaz / screenshot →</button>
            <button type="button" class="btn btn-secondary btn-sm" id="empty-open-status-btn">Nastavit APIFY_TOKEN / lokalitu →</button>
            ${!state.showOtherCheap && otherOnlyCount > 0 ? `<button type="button" class="btn btn-secondary btn-sm" id="feed-empty-show-other-btn">+ Zobrazit i ostatní levné (${otherOnlyCount})</button>` : ''}
          </div>
          ${fbLinks.length ? `
            <div style="margin-top:16px;text-align:left">
              <div class="muted small" style="margin-bottom:8px;text-align:center">Otevřít rovnou předvyplněné hledání na FB Marketplace (${escapeHtml(cityLabel)}):</div>
              <div class="fb-links-grid">
                ${fbLinks.slice(0, 6).map((lnk) => `
                  <a href="${escapeHtml(lnk.url)}" target="_blank" rel="noopener noreferrer" class="fb-link-card">
                    <div>
                      <strong>${escapeHtml(lnk.query)}</strong>
                      <div class="muted small">${escapeHtml(lnk.watchlistName)}</div>
                    </div>
                    <span class="badge badge-facebook">Otevřít FB ↗</span>
                  </a>
                `).join('')}
              </div>
            </div>
          ` : ''}
        </div>
      `;
    } else {
      grid.innerHTML = `
        <div class="empty-state">
          <h3>${allDeals.length === 0 ? 'Seznam nabídek je vyčištěný (0 inzerátů)' : 'Žádné nabídky neodpovídají filtru'}</h3>
          <p class="muted">${allDeals.length === 0
            ? 'Zapni hlídání nahoře nebo vyčkej na 10minutovou kontrolu — zobrazí se jen fakt cheap celá PC a crossky v ČR.'
            : 'Zkus změnit filtry, zapnout <strong>+ I ostatní levné</strong>, nebo vlož inzerát do <strong>Rychlého analyzátoru</strong>.'}</p>
          ${!state.showOtherCheap && otherOnlyCount > 0 ? `<button type="button" class="btn btn-primary btn-sm" id="feed-empty-show-other-btn" style="margin-top:10px">+ Zobrazit i ostatní levné (${otherOnlyCount})</button>` : ''}
        </div>
      `;
    }
  } else {
    grid.innerHTML = filtered.map(renderDealCard).join('');
  }

  if (teaser) {
    if (!state.showOtherCheap && otherOnlyCount > 0) {
      teaser.classList.remove('hidden');
      teaser.innerHTML = `
        <div>
          <strong>Chceš vidět i ostatní levné / smlouvatelné inzeráty?</strong>
          <div class="muted small">Dalších ${otherOnlyCount} celých PC a motorek těsně pod přísným „Fakt cheap“ limitem čeká v záloze.</div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="feed-show-other-btn">+ Zobrazit ostatní levné (${otherOnlyCount})</button>
      `;
    } else if (state.showOtherCheap) {
      teaser.classList.remove('hidden');
      teaser.innerHTML = `
        <span class="muted small">Zobrazuji „Fakt cheap“ (${strictDeals.length}) i ostatní levné (${otherOnlyCount}).</span>
        <button type="button" class="btn btn-ghost btn-xs" id="feed-hide-other-btn">Zpět jen na Fakt cheap</button>
      `;
    } else {
      teaser.classList.add('hidden');
      teaser.innerHTML = '';
    }
  }
}

function renderDealCard(deal) {
  const e = deal.evaluation || {};
  const score = e.score ?? 0;
  const scoreClass = score >= 75 ? 'score-high' : score >= 55 ? 'score-mid' : 'score-low';
  const sourceBadge = `<span class="badge badge-${escapeHtml(deal.source)}">${escapeHtml(SOURCE_LABELS[deal.source] || deal.source)}</span>`;
  const modeBadge = `<span class="badge badge-mode">${escapeHtml(MODE_LABELS[deal.mode] || deal.mode)}</span>`;
  const tierBadge = deal._tier === 'other_cheap'
    ? `<span class="badge badge-other-cheap">Ostatní levná</span>`
    : state.showOtherCheap && deal._tier === 'fakt_cheap'
      ? `<span class="badge badge-fakt-cheap">Fakt cheap</span>`
      : '';
  const aiBadge = e.analysisProvider === 'gemini'
    ? `<span class="badge badge-ai">Gemini AI</span>`
    : e.analysisProvider === 'openai'
      ? `<span class="badge badge-ai">OpenAI</span>`
      : '';
  const manualBadge = deal.isManual ? `<span class="badge badge-manual">Ruční</span>` : '';

  const ageMeta = getDealAgeMeta(deal);
  const agePillHtml = ageMeta?.badgeText
    ? `<span class="age-pill ${escapeHtml(ageMeta.badgeVariant || 'neutral')}">${escapeHtml(ageMeta.badgeText)}</span>`
    : '';
  const ageBannerHtml = ageMeta?.note && (ageMeta.isStaleMegaRedFlag || ageMeta.isNegotiable)
    ? `<div class="deal-age-banner ${escapeHtml(ageMeta.badgeVariant)}"><strong>${ageMeta.isStaleMegaRedFlag ? 'Pozor na stáří:' : 'Tip na smlouvání:'}</strong> ${escapeHtml(ageMeta.note)}</div>`
    : '';

  const buyPriceStr = e.buyPriceCzk !== null && e.buyPriceCzk !== undefined ? formatCzk(e.buyPriceCzk) : 'Cena v textu';
  const foreignHint = deal.currency && deal.currency !== 'CZK' && deal.originalAmount
    ? `<span class="price-foreign">${escapeHtml(deal.originalAmount)} ${escapeHtml(deal.currency)}${deal.shippingCzk ? ` (+${formatCzk(deal.shippingCzk)} doprava)` : ''}</span>`
    : '';
  const compsChip = e.marketComps?.compsCount
    ? `<span class="spec-chip"><strong>Porovnáno:</strong> ${e.marketComps.compsCount} ${e.marketComps.matchTier === 'peer_class_year' ? 'podobných r.v.' : 'stejných'} (${formatCzk(e.marketComps.minCzk)}–${formatCzk(e.marketComps.maxCzk)})</span>`
    : '';
  const liq = e.resaleLiquidity || (typeof evaluateSaleDifficulty === 'function' ? evaluateSaleDifficulty(e) : null);
  const liqChip = liq
    ? `<span class="spec-chip liquidity-chip liquidity-${escapeHtml(liq.level)}" title="${escapeHtml(liq.reasonCs || '')}"><strong>Prodej:</strong> ${escapeHtml(liq.badgeLabel)} (${escapeHtml(liq.estimatedDaysText)})</span>`
    : '';

  let verdictHtml = '';
  let bodyHtml = '';

  if (deal.mode === 'pc_flip') {
    const cpu = e.partsBreakdown?.find((p) => p.key === 'cpu')?.detectedName || '—';
    const gpu = e.partsBreakdown?.find((p) => p.key === 'gpu')?.detectedName || '—';
    const ram = e.partsBreakdown?.find((p) => p.key === 'ram')?.detectedName || '—';
    const ssd = e.partsBreakdown?.find((p) => p.key === 'storage')?.detectedName || '—';

    const recClass = e.recommendation === 'Nevýhodné' ? 'bad' : e.recommendation === 'Ověřit cenu' ? 'warn' : 'good';
    const profitText = Number.isFinite(e.quickSaleProfitCzk)
      ? `Zisk prodá se hned: ${e.quickSaleProfitCzk >= 0 ? '+' : ''}${formatCzk(e.quickSaleProfitCzk)}`
      : 'Doplnit cenu';

    verdictHtml = `
      <div class="verdict-box ${recClass}">
        <span class="verdict-label">${escapeHtml(e.recommendation || '—')}</span>
        <span class="verdict-profit">${escapeHtml(profitText)}</span>
      </div>
    `;

    bodyHtml = `
      <div class="specs-chips">
        <span class="spec-chip"><strong>Stáří PC:</strong> ${escapeHtml(e.ageLabel || 'neznámé')}</span>
        <span class="spec-chip"><strong>CPU:</strong> ${escapeHtml(cpu)}</span>
        <span class="spec-chip"><strong>GPU:</strong> ${escapeHtml(gpu)}</span>
        <span class="spec-chip"><strong>RAM:</strong> ${escapeHtml(ram)}</span>
        <span class="spec-chip"><strong>Disk:</strong> ${escapeHtml(ssd)}</span>
        ${liqChip}
        ${compsChip}
      </div>
      <div class="pc-compare-mini">
        <div class="pc-compare-cell">
          <span>Trh (celkem / díly)</span>
          <strong>${formatCzk(e.wholePcEstimateCzk)} / ${formatCzk(e.partsSumCzk)}</strong>
        </div>
        <div class="pc-compare-cell">
          <span>Prodá se hned (-20 %)</span>
          <strong style="color:var(--highlight)">${formatCzk(e.quickSalePriceCzk)}</strong>
        </div>
      </div>
    `;
  } else if (deal.mode === 'moto_cross') {
    const recClass = e.isNonRunning || e.recommendation === 'Předražené'
      ? 'bad'
      : e.recommendation === 'Výhodná koupě' || e.recommendation === 'Dobrá cena'
        ? 'good'
        : 'warn';
    const diffStr = e.isNonRunning
      ? `Oprava ~${formatCzk(e.estimatedRepairCostCzk || 25000)}`
      : e.staleQuickSaleCapped
        ? `Visí ${e.listingAge?.ageDays || '21+'} dní · nutno smlouvat`
        : Number.isFinite(e.quickSaleSavingsCzk)
          ? (e.quickSaleSavingsCzk >= 0
            ? `Zisk prodá se hned: +${formatCzk(e.quickSaleSavingsCzk)}`
            : `Nad „prodá se hned“ o ${formatCzk(Math.abs(e.quickSaleSavingsCzk))}`)
          : '—';

    const visualCls = e.visualTier === 'excellent' ? 'good' : e.visualTier === 'worn' ? 'bad' : '';
    const mechCls = e.isNonRunning ? 'bad' : '';

    verdictHtml = `
      <div class="verdict-box ${recClass}">
        <span class="verdict-label">${escapeHtml(e.recommendation || '—')}</span>
        <span class="verdict-profit">${escapeHtml(diffStr)}</span>
      </div>
    `;

    bodyHtml = `
      <div class="specs-chips">
        <span class="spec-chip"><strong>Model:</strong> ${escapeHtml(e.model || deal.brand || 'Cross/Enduro')}</span>
        <span class="spec-chip"><strong>Objem:</strong> ${e.displacementCc ? `${e.displacementCc} ccm` : '—'}</span>
        <span class="spec-chip"><strong>Ročník:</strong> ${e.year || '—'}</span>
        <span class="spec-chip"><strong>Nájezd:</strong> ${e.mth ? `${e.mth} mth` : 'neuvedeno'}</span>
        <span class="spec-chip ${visualCls}"><strong>Vzhled:</strong> ${escapeHtml(e.visualCondition || 'neuveden')}</span>
        <span class="spec-chip ${mechCls}"><strong>Stav:</strong> ${escapeHtml(e.mechanicalCondition || 'neuveden')}</span>
        ${liqChip}
        ${compsChip}
      </div>
      <div class="pc-compare-mini">
        <div class="pc-compare-cell">
          <span>Tržní medián ČR</span>
          <strong>${formatCzk(e.marketAvgCzk)}</strong>
        </div>
        <div class="pc-compare-cell">
          <span>Prodá se hned (-20 %)</span>
          <strong style="color:var(--highlight)">${formatCzk(e.quickSalePriceCzk)}</strong>
        </div>
      </div>
      ${e.seasonalPricing?.winterPriceCzk && e.seasonalPricing?.springPriceCzk ? `
        <div class="seasonal-mini-bar">
          <span>Zima vs. Jaro:</span>
          <span>❄️ <strong>~${formatCzk(e.seasonalPricing.winterPriceCzk)}</strong> → 🌱 <strong>~${formatCzk(e.seasonalPricing.springPriceCzk)}</strong> (${e.seasonalPricing.winterVsSpringDiffPct >= 0 ? '+' : ''}${e.seasonalPricing.winterVsSpringDiffPct} %)</span>
        </div>
      ` : ''}
    `;
  } else {
    const recClass = score >= 75 ? 'good' : score >= 55 ? 'warn' : 'bad';
    const hasBench = Number.isFinite(e.marketMedianCzk) || Number.isFinite(e.targetPriceCzk);
    const medVal = e.marketMedianCzk || e.targetPriceCzk;
    const diffLabel = e.staleQuickSaleCapped
      ? `Visí ${e.listingAge?.ageDays || '21+'} dní · nutno smlouvat`
      : Number.isFinite(e.quickSaleSavingsCzk)
        ? (e.quickSaleSavingsCzk >= 0
          ? `Zisk prodá se hned: +${formatCzk(e.quickSaleSavingsCzk)}`
          : `Nad „prodá se hned“ o ${formatCzk(Math.abs(e.quickSaleSavingsCzk))}`)
        : '';

    verdictHtml = `
      <div class="verdict-box ${recClass}">
        <span class="verdict-label">${escapeHtml(e.recommendation || 'Obecný nález')}</span>
        <span class="verdict-profit">${escapeHtml(diffLabel)}</span>
      </div>
    `;

    bodyHtml = `
      <div class="specs-chips">
        ${e.subjectLabel ? `<span class="spec-chip"><strong>Produkt:</strong> ${escapeHtml(e.subjectLabel)}</span>` : ''}
        ${liqChip}
        ${compsChip}
      </div>
      ${hasBench ? `
        <div class="pc-compare-mini">
          <div class="pc-compare-cell">
            <span>Tržní medián${e.marketComps?.compsCount ? ` (${e.marketComps.compsCount})` : ''}</span>
            <strong>${formatCzk(medVal)}</strong>
          </div>
          <div class="pc-compare-cell">
            <span>Prodá se hned (-20 %)</span>
            <strong style="color:var(--highlight)">${formatCzk(e.quickSalePriceCzk)}</strong>
          </div>
        </div>
      ` : `<p class="muted small" style="margin:0">${escapeHtml(e.summaryReason || deal.description?.slice(0, 140) || '')}</p>`}
    `;
  }

  const linkBtn = deal.url && deal.url !== '#'
    ? `<a href="${escapeHtml(safeExternalUrl(deal.url))}" target="_blank" rel="noopener noreferrer" class="deal-ext-link" title="Otevřít inzerát" aria-label="Otevřít inzerát">↗</a>`
    : '';
  const distKm = deal.distanceKm ?? e.distanceKm;
  const distStr = Number.isFinite(distKm) ? ` (~${Math.round(distKm)} km)` : '';
  const ageStr = ageMeta?.badgeText
    ? ageMeta.badgeText.replace(/^⚡\s*/, '')
    : deal.postedDateText || '';
  const srcLabel = SOURCE_LABELS[deal.source] || deal.source || '';

  let gainPillText = e.recommendation || 'Detail';
  let gainPillCls = 'neutral';
  if (deal.mode === 'pc_flip') {
    if (e.staleQuickSaleCapped) {
      gainPillText = `Visí ${e.listingAge?.ageDays || '21+'} d · smlouvat`;
      gainPillCls = 'warn';
    } else if (Number.isFinite(e.quickSaleProfitCzk)) {
      gainPillText = e.quickSaleProfitCzk >= 0
        ? `+${formatCzk(e.quickSaleProfitCzk)} hned`
        : `${formatCzk(e.quickSaleProfitCzk)} hned`;
      gainPillCls = e.quickSaleProfitCzk > 0 ? 'good' : 'bad';
    }
  } else if (deal.mode === 'moto_cross') {
    if (e.isNonRunning) {
      gainPillText = `Nepojízdná · oprava ~${formatCzk(e.estimatedRepairCostCzk || 25000)}`;
      gainPillCls = 'bad';
    } else if (e.staleQuickSaleCapped) {
      gainPillText = `Visí ${e.listingAge?.ageDays || '21+'} d · smlouvat`;
      gainPillCls = 'warn';
    } else if (Number.isFinite(e.quickSaleSavingsCzk)) {
      gainPillText = e.quickSaleSavingsCzk >= 0
        ? `+${formatCzk(e.quickSaleSavingsCzk)} hned`
        : `Trh ~${formatCzk(e.marketAvgCzk)}`;
      gainPillCls = e.quickSaleSavingsCzk > 0 ? 'good' : 'neutral';
    }
  } else if (e.staleQuickSaleCapped) {
    gainPillText = `Visí ${e.listingAge?.ageDays || '21+'} d · smlouvat`;
    gainPillCls = 'warn';
  } else if (Number.isFinite(e.quickSaleSavingsCzk) && e.quickSaleSavingsCzk > 0) {
    gainPillText = `+${formatCzk(e.quickSaleSavingsCzk)} hned`;
    gainPillCls = 'good';
  }

  const metaParts = [ageStr, `${deal.location || 'ČR'}${distStr}`, srcLabel].filter(Boolean);

  return `
    <article class="deal-card deal-row-card" data-deal-id="${escapeHtml(deal.id)}">
      <button type="button" class="deal-photo-wrap open-detail-btn" data-deal-id="${escapeHtml(deal.id)}" aria-label="Zobrazit detail: ${escapeHtml(deal.title)}">
        ${renderDealPhotoInner(deal)}
      </button>
      <div class="deal-row-body">
        <div class="deal-row-head">
          <h3 class="deal-title">${escapeHtml(deal.title)}</h3>
          <div class="deal-top-right">
            <span class="score-pill ${scoreClass}">${score}</span>
            <button type="button" class="deal-dismiss-btn" data-deal-id="${escapeHtml(deal.id)}" title="Smazat / dát pryč" aria-label="Smazat inzerát: ${escapeHtml(deal.title)}">✕</button>
          </div>
        </div>
        <div class="deal-row-meta">${escapeHtml(metaParts.join(' · '))}</div>
        <div class="deal-row-foot">
          <div class="deal-row-price-wrap">
            <span class="price-main">${escapeHtml(buyPriceStr)}</span>
            ${foreignHint}
          </div>
          <div class="deal-row-right">
            <span class="deal-gain-pill ${gainPillCls}">${escapeHtml(gainPillText)}</span>
            ${linkBtn}
          </div>
        </div>
      </div>
    </article>
  `;
}

function renderSeasonalComparisonBox(e) {
  const sp = e?.seasonalPricing;
  if (!sp || !Number.isFinite(sp.winterPriceCzk) || !Number.isFinite(sp.springPriceCzk)) return '';
  const springIsHigher = sp.springPriceCzk >= sp.winterPriceCzk;
  const diffAbs = Math.abs(sp.winterVsSpringDiffCzk || (sp.springPriceCzk - sp.winterPriceCzk));
  const diffPctAbs = Math.abs(sp.winterVsSpringDiffPct || 0);
  const diffBadge = sp.winterVsSpringDiffCzk >= 0
    ? `+${formatCzk(diffAbs)} (+${diffPctAbs} % oproti zimě)`
    : `-${formatCzk(diffAbs)} (-${diffPctAbs} % oproti zimě)`;
  const providerTag = sp.provider === 'gemini' ? '<span class="badge badge-ai">Gemini AI odhad</span>' : '<span class="badge badge-mode">Sezónní trh ČR</span>';

  const winterProfitLine = Number.isFinite(sp.winterProfitCzk)
    ? `<div class="seasonal-card-sub">Rozdíl vs. nákup: <strong>${sp.winterProfitCzk >= 0 ? '+' : ''}${formatCzk(sp.winterProfitCzk)}</strong></div>`
    : '';
  const springProfitLine = Number.isFinite(sp.springProfitCzk)
    ? `<div class="seasonal-card-sub">Rozdíl vs. nákup: <strong>${sp.springProfitCzk >= 0 ? '+' : ''}${formatCzk(sp.springProfitCzk)}</strong></div>`
    : '';

  return `
    <div class="seasonal-box">
      <div class="seasonal-box-head">
        <strong class="small">Sezónní prodej: Zima vs. Jaro</strong>
        ${providerTag}
      </div>
      <div class="seasonal-grid">
        <div class="seasonal-card ${!springIsHigher ? 'seasonal-card--peak' : ''}">
          <span class="seasonal-card-label">❄️ V zimě (XI–II)</span>
          <span class="seasonal-card-price">~${formatCzk(sp.winterPriceCzk)}</span>
          <div class="seasonal-card-sub">Rychlý prodej (-15 %): ${formatCzk(sp.winterQuickSaleCzk)}</div>
          ${winterProfitLine}
        </div>
        <div class="seasonal-card ${springIsHigher ? 'seasonal-card--peak' : ''}">
          <span class="seasonal-card-label">🌱 Na jaře (III–VI)</span>
          <span class="seasonal-card-price">~${formatCzk(sp.springPriceCzk)}</span>
          <span class="seasonal-diff-pill">${escapeHtml(diffBadge)}</span>
          <div class="seasonal-card-sub">Rychlý prodej (-15 %): ${formatCzk(sp.springQuickSaleCzk)}</div>
          ${springProfitLine}
        </div>
      </div>
      ${sp.noteCs ? `<p class="seasonal-note">${escapeHtml(sp.noteCs)}</p>` : ''}
    </div>
  `;
}

function getLiquidityMeta(e) {
  if (!e) return null;
  return e.resaleLiquidity || (typeof evaluateSaleDifficulty === 'function' ? evaluateSaleDifficulty(e) : null);
}

function renderLiquidityBox(e) {
  const liq = getLiquidityMeta(e);
  if (!liq) return '';
  return `
    <div class="liquidity-box liquidity-${escapeHtml(liq.level)}">
      <div class="liquidity-box-head">
        <strong class="small">Jak těžké bude prodat</strong>
        <span class="spec-chip liquidity-chip liquidity-${escapeHtml(liq.level)}">${escapeHtml(liq.badgeLabel)} · ${escapeHtml(liq.estimatedDaysText)}</span>
      </div>
      <div class="muted small">${escapeHtml(liq.reasonCs)}</div>
    </div>
  `;
}

function renderMarketCompsBox(e) {
  const mc = e?.marketComps;
  if (!mc || !mc.compsCount) {
    if (e?.mode === 'moto_cross') {
      return `
        <div class="deal-ai-note" style="margin-top:12px">
          <strong>Srovnání ostatních cen na trhu:</strong> V databázi ani online se nenašlo dost podobných kusů stejné třídy (jediný kus se proti sobě neporovnává). Výpočet vychází z ČR katalogové křivky pro daný ročník.
        </div>
      `;
    }
    return '';
  }
  const countWord = mc.matchTier === 'wide_years_any_age'
    ? 'z jiných r.v. (přepočet)'
    : mc.matchTier === 'peer_class_year'
      ? 'podobných r.v.'
      : 'stejných';
  const sampleRows = (mc.samples || []).map((s) => {
    const rawHint = Number.isFinite(s.rawPriceCzk) && s.rawPriceCzk !== s.priceCzk
      ? `<span class="comp-raw-price">inzerováno ${formatCzk(s.rawPriceCzk)} → přepočet</span>`
      : '';
    const thumbSafe = safeImageUrl(s.imageUrl);
    const thumbHtml = thumbSafe
      ? `<img src="${escapeHtml(thumbSafe)}" alt="" class="comp-thumb" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'">`
      : `<span class="comp-thumb comp-thumb-empty" aria-hidden="true">📷</span>`;
    const titleHtml = s.url
      ? `<a href="${escapeHtml(safeExternalUrl(s.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.title)}</a>`
      : escapeHtml(s.title);
    return `
      <tr>
        <td>
          <div class="comp-row-main">
            ${s.url ? `<a href="${escapeHtml(safeExternalUrl(s.url))}" target="_blank" rel="noopener noreferrer" class="comp-thumb-link">${thumbHtml}</a>` : thumbHtml}
            <div>
              ${titleHtml}
              ${s.year ? `<span class="muted small"> (r.v. ${s.year})</span>` : ''}
            </div>
          </div>
        </td>
        <td>${escapeHtml(SOURCE_LABELS[s.source] || s.source || 'trh')}</td>
        <td class="num"><strong>${formatCzk(s.priceCzk)}</strong>${rawHint}</td>
      </tr>
    `;
  }).join('');

  return `
    <div style="margin-top:14px">
      <strong class="small">Srovnání ostatních cen na trhu (${escapeHtml(mc.matchScopeLabel || 'stejné nabídky')}):</strong>
      <div class="specs-chips" style="margin:6px 0 8px">
        <span class="spec-chip"><strong>Porovnáno:</strong> ${mc.compsCount} ${countWord}</span>
        <span class="spec-chip"><strong>Rozpětí:</strong> ${formatCzk(mc.minCzk)} – ${formatCzk(mc.maxCzk)}</span>
        <span class="spec-chip"><strong>Medián trhu:</strong> ${formatCzk(mc.medianCzk)}</span>
        <span class="spec-chip"><strong>100% prodej (-20 %):</strong> ${formatCzk(mc.quickSalePriceCzk)}</span>
      </div>
      ${sampleRows ? `
        <div class="parts-table-wrap">
          <table class="parts-table">
            <thead><tr><th>Konkurenční inzerát</th><th>Zdroj</th><th class="num">Cena (na r.v.)</th></tr></thead>
            <tbody>${sampleRows}</tbody>
          </table>
        </div>
      ` : ''}
    </div>
  `;
}

function renderPcBreakdownHtml(e) {
  const rows = (e.partsBreakdown || []).map((part) => `
    <tr>
      <td><strong>${escapeHtml(part.label)}</strong></td>
      <td>
        ${escapeHtml(part.detectedName)}
        ${part.inferred ? '<span class="inferred-tag">odhad</span>' : ''}
      </td>
      <td class="num">${part.releaseYear || '—'}</td>
      <td class="num">${formatCzk(part.estimatedCzk)}</td>
    </tr>
  `).join('');

  return `
    <div class="specs-chips">
      <span class="spec-chip"><strong>Stáří PC:</strong> ${escapeHtml(e.ageLabel || 'neuvedeno')}</span>
      <span class="spec-chip"><strong>Doporučení:</strong> ${escapeHtml(e.recommendation || '—')}</span>
      <span class="spec-chip"><strong>ROI:</strong> ${Number.isFinite(e.roiPct) ? `${e.roiPct} %` : '—'}</span>
    </div>
    <div class="parts-table-wrap">
      <table class="parts-table">
        <thead>
          <tr>
            <th>Součástka</th>
            <th>Detekovaný model</th>
            <th class="num">Rok</th>
            <th class="num">Bazarová cena</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
        <tfoot>
          <tr>
            <td colspan="3"><strong>Součet jednotlivých dílů (trh)</strong></td>
            <td class="num"><strong>${formatCzk(e.partsSumCzk)}</strong></td>
          </tr>
          <tr>
            <td colspan="3">Odhad prodejní ceny v celku (trh)</td>
            <td class="num">${formatCzk(e.wholePcEstimateCzk)}</td>
          </tr>
          <tr>
            <td colspan="3"><strong>Prodá se hned (-20 % v celku / díly)</strong></td>
            <td class="num"><strong style="color:var(--highlight)">${formatCzk(e.quickSaleWholeCzk)} / ${formatCzk(e.quickSalePartsCzk)}</strong></td>
          </tr>
          <tr>
            <td colspan="3">Odhadované poplatky / doprava (v celku vs. po dílech)</td>
            <td class="num">${formatCzk(e.wholeFeesCzk)} / ${formatCzk(e.partsFeesCzk)}</td>
          </tr>
          <tr>
            <td colspan="3"><strong>Zisk prodá se hned (i po -20% slevě)</strong></td>
            <td class="num"><strong>${Number.isFinite(e.quickSaleProfitCzk) ? `${e.quickSaleProfitCzk >= 0 ? '+' : ''}${formatCzk(e.quickSaleProfitCzk)}` : '—'}</strong></td>
          </tr>
        </tfoot>
      </table>
    </div>
    ${renderLiquidityBox(e)}
    ${renderSeasonalComparisonBox(e)}
    ${renderMarketCompsBox(e)}
  `;
}

function openDealModal(dealId) {
  const deal = getCombinedDeals().find((d) => d.id === dealId);
  if (!deal) return;
  const e = deal.evaluation || {};
  const isAi = e.analysisProvider === 'gemini' || e.analysisProvider === 'openai';

  document.getElementById('modal-badges').innerHTML = `
    <span class="badge badge-${escapeHtml(deal.source)}">${escapeHtml(SOURCE_LABELS[deal.source] || deal.source)}</span>
    <span class="badge badge-mode">${escapeHtml(MODE_LABELS[deal.mode] || deal.mode)}</span>
    ${isAi ? `<span class="badge badge-ai">${e.analysisProvider === 'gemini' ? 'Gemini AI' : 'OpenAI'}</span>` : ''}
    <span class="score-pill ${e.score >= 75 ? 'score-high' : e.score >= 55 ? 'score-mid' : 'score-low'}">${e.score ?? 0}/100</span>
  `;
  document.getElementById('modal-title').textContent = deal.title;

  const liq = getLiquidityMeta(e);
  let evalBlock = '';
  if (deal.mode === 'pc_flip') {
    evalBlock = renderPcBreakdownHtml(e);
  } else if (deal.mode === 'moto_cross') {
    evalBlock = `
      <div class="parts-table-wrap">
        <table class="parts-table">
          <tbody>
            <tr><td>Značka / Model</td><td class="num"><strong>${escapeHtml(e.model || e.brand || '—')}</strong></td></tr>
            <tr><td>Kubatura</td><td class="num">${e.displacementCc ? `${e.displacementCc} ccm` : '—'}</td></tr>
            <tr><td>Ročník</td><td class="num">${e.year || '—'}</td></tr>
            <tr><td>Motohodiny</td><td class="num">${e.mth ? `${e.mth} mth` : 'neuvedeno'}${e.rebuiltMthAgo ? ` (GO před ${e.rebuiltMthAgo} mth)` : ''}</td></tr>
            <tr><td>Vzhledový stav</td><td class="num"><strong>${escapeHtml(e.visualCondition || 'Neuvedeno')}</strong></td></tr>
            <tr><td>Technický stav</td><td class="num"><strong>${escapeHtml(e.mechanicalCondition || 'Neuvedeno')}</strong></td></tr>
            <tr><td>Cena v inzerátu</td><td class="num"><strong>${formatCzk(e.buyPriceCzk)}</strong></td></tr>
            <tr><td>Tržní medián ČR</td><td class="num">${formatCzk(e.marketAvgCzk)}</td></tr>
            <tr><td><strong>Prodá se hned (-20 %)</strong></td><td class="num"><strong style="color:var(--highlight)">${formatCzk(e.quickSalePriceCzk)}</strong></td></tr>
            ${liq ? `<tr><td>Obtížnost prodeje</td><td class="num"><strong>${escapeHtml(liq.badgeLabel)} (${escapeHtml(liq.estimatedDaysText)})</strong></td></tr>` : ''}
            <tr><td>Verdikt</td><td class="num"><strong>${escapeHtml(e.recommendation || '—')}</strong></td></tr>
          </tbody>
        </table>
      </div>
      ${renderLiquidityBox(e)}
      ${renderSeasonalComparisonBox(e)}
      ${renderMarketCompsBox(e)}
    `;
  } else {
    evalBlock = `
      <div class="parts-table-wrap">
        <table class="parts-table">
          <tbody>
            ${e.subjectLabel ? `<tr><td>Rozpoznaný produkt</td><td class="num"><strong>${escapeHtml(e.subjectLabel)}</strong></td></tr>` : ''}
            <tr><td>Cena v inzerátu</td><td class="num"><strong>${formatCzk(e.buyPriceCzk)}</strong></td></tr>
            ${e.marketMedianCzk ? `<tr><td>Tržní medián v ČR</td><td class="num">${formatCzk(e.marketMedianCzk)}</td></tr>` : ''}
            ${e.quickSalePriceCzk ? `<tr><td><strong>Prodá se hned (-20 %)</strong></td><td class="num"><strong style="color:var(--highlight)">${formatCzk(e.quickSalePriceCzk)}</strong></td></tr>` : ''}
            ${liq ? `<tr><td>Obtížnost prodeje</td><td class="num"><strong>${escapeHtml(liq.badgeLabel)} (${escapeHtml(liq.estimatedDaysText)})</strong></td></tr>` : ''}
            <tr><td>Verdikt</td><td class="num"><strong>${escapeHtml(e.recommendation || '—')}</strong></td></tr>
          </tbody>
        </table>
      </div>
      ${renderLiquidityBox(e)}
      ${renderSeasonalComparisonBox(e)}
      ${renderMarketCompsBox(e)}
    `;
  }

  const modalDistKm = deal.distanceKm ?? e.distanceKm;
  const modalDistLabel = Number.isFinite(modalDistKm) ? ` (~${Math.round(modalDistKm)} km od 417 12)` : '';
  const modalImgHtml = renderDealPhotoInner(deal);
  const modalProviderLabel = e.analysisProvider === 'gemini' ? 'Gemini 3.5 Flash' : (e.analysisProvider || 'offline');
  const ageMeta = getDealAgeMeta(deal);
  const modalAgeMeta = ageMeta?.ageText
    ? ` · V inzerci: ${ageMeta.ageText}${ageMeta.postedDateText ? ` (${ageMeta.postedDateText})` : ''}`
    : '';
  const modalAgeBanner = ageMeta?.note
    ? `<div class="deal-age-banner ${escapeHtml(ageMeta.badgeVariant || 'neutral')}"><strong>${ageMeta.isStaleMegaRedFlag ? 'Pozor na stáří inzerátu:' : ageMeta.isNegotiable ? 'Prostor pro smlouvání:' : 'Stáří inzerátu:'}</strong> ${escapeHtml(ageMeta.note)}</div>`
    : '';

  const modalProfitVal = deal.mode === 'pc_flip' ? e.quickSaleProfitCzk : e.quickSaleSavingsCzk;
  const modalVerdictProfit = e.isNonRunning
    ? `Oprava ~${formatCzk(e.estimatedRepairCostCzk || 25000)}`
    : Number.isFinite(modalProfitVal)
      ? (modalProfitVal >= 0
        ? `Zisk prodá se hned: +${formatCzk(modalProfitVal)}`
        : `Nad „prodá se hned“ o ${formatCzk(Math.abs(modalProfitVal))}`)
      : (e.quickSalePriceCzk ? `Prodá se hned: ${formatCzk(e.quickSalePriceCzk)}` : `${e.score ?? 0}/100`);

  document.getElementById('modal-body').innerHTML = `
    <div class="modal-hero">
      <div class="modal-hero-photo">${modalImgHtml}</div>
      <div class="modal-hero-side">
        <div class="price-row">
          <span class="price-main">${e.buyPriceCzk ? formatCzk(e.buyPriceCzk) : 'Cena neuvedena'}</span>
          <span class="muted small">${escapeHtml(deal.location || 'ČR')}${escapeHtml(modalDistLabel)}${escapeHtml(modalAgeMeta)} · ${escapeHtml(modalProviderLabel)}</span>
        </div>
        <div class="verdict-box ${e.score >= 70 ? 'good' : e.score >= 50 ? 'warn' : 'bad'}">
          <span class="verdict-label">${escapeHtml(e.recommendation || '—')}</span>
          <span class="verdict-profit">${escapeHtml(modalVerdictProfit)}</span>
        </div>
        <p class="small" style="margin:0;color:var(--text-sec)">${escapeHtml(e.summaryReason || '')}</p>
      </div>
    </div>
    ${modalAgeBanner}
    ${e.aiNote ? `<div class="deal-ai-note"><strong>Gemini AI poznámka:</strong> ${escapeHtml(e.aiNote)}</div>` : ''}
    ${evalBlock}
    <div>
      <strong class="small">Text inzerátu:</strong>
      <div class="modal-desc">${escapeHtml(deal.description || 'Bez podrobného popisu.')}</div>
    </div>
  `;

  const foot = document.getElementById('modal-foot');
  foot.innerHTML = `
    <button type="button" class="btn btn-danger btn-sm" id="modal-dismiss-deal">${deal.isManual ? 'Smazat nález' : 'Dát pryč'}</button>
    <button type="button" class="btn btn-secondary btn-sm" id="modal-to-analyzer">Upravit v analyzátoru</button>
    ${deal.url && deal.url !== '#' ? `<a href="${escapeHtml(safeExternalUrl(deal.url))}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">Otevřít inzerát ↗</a>` : ''}
  `;

  document.getElementById('modal-to-analyzer').onclick = () => {
    closeModal();
    const urlInput = document.getElementById('az-url');
    if (urlInput && deal.url && deal.url !== '#') {
      urlInput.value = deal.url;
      handleAnalyzeUrl({ tryRemoteFetch: false });
    }
    state.analyzerFetchedImageUrl = safeImageUrl(deal.imageUrl) || null;
    state.analyzerPostedDateText = deal.postedDateText || ageMeta?.postedDateText || '';
    state.analyzerViewsCount = Number.isFinite(deal.viewsCount) ? deal.viewsCount : null;
    document.getElementById('az-mode').value = deal.mode;
    document.getElementById('az-price').value = deal.originalAmount || e.buyPriceCzk || '';
    document.getElementById('az-currency').value = deal.currency || 'CZK';
    document.getElementById('az-text').value = `${deal.title}\n${deal.description || ''}`.trim();
    switchTab('analyzer');
    markAnalyzerReady('Inzerát přenesen z přehledu — můžeš upravit údaje a kliknout na „Analyzovat inzerát“.');
  };

  const delBtn = document.getElementById('modal-dismiss-deal');
  if (delBtn) {
    delBtn.onclick = () => {
      closeModal();
      dismissDealById(deal.id, deal);
    };
  }

  document.getElementById('deal-modal').classList.remove('hidden');
}

let undoToastTimer = null;
function showUndoDismissToast(dealId, dealObj) {
  let toast = document.getElementById('deal-undo-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'deal-undo-toast';
    toast.className = 'undo-toast';
    document.body.appendChild(toast);
  }
  const shortTitle = String(dealObj?.title || 'Inzerát').slice(0, 38);
  toast.innerHTML = `
    <span class="undo-toast-text">Dáno pryč: <strong>${escapeHtml(shortTitle)}</strong></span>
    <button type="button" class="btn btn-secondary btn-xs" id="undo-dismiss-btn">Vrátit</button>
  `;
  toast.classList.remove('hidden');
  clearTimeout(undoToastTimer);
  const undoBtn = document.getElementById('undo-dismiss-btn');
  if (undoBtn) {
    undoBtn.onclick = () => {
      clearTimeout(undoToastTimer);
      toast.classList.add('hidden');
      if (dealObj?.isManual) {
        if (!state.localDeals.some((d) => d.id === dealId)) {
          state.localDeals.unshift(dealObj);
          saveJsonStorage(LOCAL_DEALS_KEY, state.localDeals);
        }
      } else {
        state.dismissedIds.delete(dealId);
        saveJsonStorage(DISMISSED_DEALS_KEY, Array.from(state.dismissedIds).slice(-500));
      }
      renderFeed();
      renderHeaderMeta();
    };
  }
  undoToastTimer = setTimeout(() => {
    toast.classList.add('hidden');
  }, 6000);
}

function dismissDealById(dealId, dealSnapshot = null) {
  if (!dealId) return;
  const localItem = state.localDeals.find((d) => d.id === dealId);
  const snapshot = dealSnapshot || localItem || getCombinedDeals({ includeOther: true }).find((d) => d.id === dealId) || null;
  if (localItem) {
    state.localDeals = state.localDeals.filter((d) => d.id !== dealId);
    saveJsonStorage(LOCAL_DEALS_KEY, state.localDeals);
  } else {
    state.dismissedIds.add(dealId);
    saveJsonStorage(DISMISSED_DEALS_KEY, Array.from(state.dismissedIds).slice(-500));
  }
  renderFeed();
  renderHeaderMeta();
  showUndoDismissToast(dealId, snapshot);
}

function closeModal() {
  document.getElementById('deal-modal').classList.add('hidden');
}

// ---------- WATCHLISTS TAB ----------
function saveWatchlistsLocally() {
  saveJsonStorage(WATCHLISTS_OVERRIDE_KEY, state.watchlistsConfig);
}

function renderWatchlists() {
  const container = document.getElementById('watchlists-container');
  const wls = state.watchlistsConfig?.watchlists || [];

  if (wls.length === 0) {
    container.innerHTML = `<div class="empty-state"><h3>Zatím nemáš žádného hlídacího psa</h3></div>`;
    return;
  }

  container.innerHTML = wls.map((wl) => {
    const isMoto = wl.mode === 'moto_cross';
    const sources = Array.isArray(wl.sources) ? wl.sources : [];
    const queries = Array.isArray(wl.queries) ? wl.queries : [];
    const excludes = Array.isArray(wl.excludeKeywords) ? wl.excludeKeywords : [];

    return `
      <div class="wl-card ${wl.enabled === false ? 'paused' : ''}" data-wl-id="${escapeHtml(wl.id)}">
        <div class="wl-head">
          <div>
            <div class="badges-row" style="margin-bottom:6px">
              <span class="badge badge-mode">${escapeHtml(MODE_LABELS[wl.mode] || wl.mode)}</span>
              ${wl.enabled === false ? '<span class="badge badge-paused">Pozastaveno</span>' : '<span class="badge badge-manual">Aktivní</span>'}
            </div>
            <h3 class="wl-title">${escapeHtml(wl.name)}</h3>
          </div>
          <div class="wl-controls">
            <button type="button" class="btn btn-ghost btn-xs wl-toggle-btn" data-id="${escapeHtml(wl.id)}">${wl.enabled === false ? 'Zapnout' : 'Pozastavit'}</button>
            <button type="button" class="btn btn-secondary btn-xs wl-edit-btn" data-id="${escapeHtml(wl.id)}">Upravit</button>
            <button type="button" class="btn btn-danger btn-xs wl-del-btn" data-id="${escapeHtml(wl.id)}">Smazat</button>
          </div>
        </div>

        <div>
          <div class="muted small" style="margin-bottom:6px"><strong>Co hledat</strong> (klikni na × pro odebrání):</div>
          <div class="specs-chips">
            ${queries.map((q) => `
              <span class="spec-chip">
                <span><strong>${escapeHtml(q)}</strong></span>
                <button type="button" class="chip-remove-btn wl-remove-query-btn" data-id="${escapeHtml(wl.id)}" data-query="${escapeHtml(q)}" title="Odebrat výraz">×</button>
              </span>
            `).join('')}
            ${wl.maxPriceCzk ? `<span class="spec-chip">Max: <strong>${formatCzk(wl.maxPriceCzk)}</strong></span>` : ''}
            <span class="spec-chip">Notifikace od: <strong>${wl.notifyMinScore ?? 72} b.</strong></span>
          </div>
          <form class="inline-add-row wl-add-query-form" data-id="${escapeHtml(wl.id)}" style="margin-top:8px">
            <input type="text" class="input wl-new-query-input" placeholder="Přidat výraz (např. ${isMoto ? 'yamaha yz 250' : wl.mode === 'pc_flip' ? 'herní pc rtx 3070' : 'macbook air m2'})…">
            <button type="submit" class="btn btn-secondary btn-xs">+ Přidat</button>
          </form>
        </div>

        <div class="checkbox-row">
          <label class="check-pill">
            <input type="checkbox" class="wl-quick-src" data-id="${escapeHtml(wl.id)}" data-src="bazos" ${sources.includes('bazos') ? 'checked' : ''}> Bazoš
          </label>
          <label class="check-pill ${isMoto ? 'disabled' : ''}" title="${isMoto ? 'Cross motorky nikdy neprohledávají eBay' : ''}">
            <input type="checkbox" class="wl-quick-src" data-id="${escapeHtml(wl.id)}" data-src="ebay" ${!isMoto && sources.includes('ebay') ? 'checked' : ''} ${isMoto ? 'disabled' : ''}> eBay ${isMoto ? '(zakázáno)' : ''}
          </label>
          <label class="check-pill">
            <input type="checkbox" class="wl-quick-src" data-id="${escapeHtml(wl.id)}" data-src="facebook" ${sources.includes('facebook') ? 'checked' : ''}> Facebook
          </label>
        </div>

        ${excludes.length ? `
          <div class="specs-chips">
            <span class="muted small">Vyloučeno:</span>
            ${excludes.slice(0, 10).map((kw) => `
              <span class="spec-chip">${escapeHtml(kw)} <button type="button" class="chip-remove-btn wl-remove-exclude-btn" data-id="${escapeHtml(wl.id)}" data-kw="${escapeHtml(kw)}" title="Odebrat vyloučené slovo">×</button></span>
            `).join('')}
            ${excludes.length > 10 ? `<span class="muted small">+${excludes.length - 10} dalších (v Upravit)</span>` : ''}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

function updateEditorModeConstraints() {
  const mode = document.getElementById('wl-mode').value;
  const ebayCb = document.getElementById('wl-src-ebay');
  const ebayLabel = document.getElementById('wl-src-ebay-label');
  const motoNote = document.getElementById('wl-moto-ebay-note');
  const targetWrap = document.getElementById('wl-target-wrap');

  if (mode === 'moto_cross') {
    ebayCb.checked = false;
    ebayCb.disabled = true;
    ebayLabel.classList.add('disabled');
    motoNote.classList.remove('hidden');
  } else {
    ebayCb.disabled = false;
    ebayLabel.classList.remove('disabled');
    motoNote.classList.add('hidden');
  }

  targetWrap.classList.toggle('hidden', mode !== 'general');
}

function openWatchlistEditor(wl = null) {
  const card = document.getElementById('watchlist-editor-card');
  card.classList.remove('hidden');
  document.getElementById('editor-title').textContent = wl ? `Upravit: ${wl.name}` : 'Nový hlídací pes';
  document.getElementById('wl-edit-id').value = wl?.id || '';
  document.getElementById('wl-name').value = wl?.name || '';
  document.getElementById('wl-mode').value = wl?.mode || 'general';
  document.getElementById('wl-queries').value = (wl?.queries || []).join(', ');
  document.getElementById('wl-exclude').value = (wl?.excludeKeywords || []).join(', ');
  document.getElementById('wl-min-price').value = wl?.minPriceCzk || '';
  document.getElementById('wl-max-price').value = wl?.maxPriceCzk || '';
  document.getElementById('wl-target-price').value = wl?.targetPriceCzk || '';
  document.getElementById('wl-notify-score').value = wl?.notifyMinScore ?? 72;

  const sources = wl?.sources || ['bazos', 'facebook'];
  document.getElementById('wl-src-bazos').checked = sources.includes('bazos');
  document.getElementById('wl-src-ebay').checked = wl?.mode !== 'moto_cross' && sources.includes('ebay');
  document.getElementById('wl-src-facebook').checked = sources.includes('facebook');

  const subs = wl?.bazosSubdomains || (wl?.mode === 'moto_cross' ? ['motorky'] : ['pc']);
  document.querySelectorAll('.wl-bazos-sub').forEach((cb) => {
    cb.checked = subs.includes(cb.value);
  });

  updateEditorModeConstraints();
  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// GitHub API atomic commit for config/watchlists.json + docs/data/watchlists.json
async function saveWatchlistsToGitHub() {
  const statusEl = document.getElementById('gh-sync-status');
  const repo = document.getElementById('gh-repo').value.trim();
  const branch = document.getElementById('gh-branch').value.trim() || 'main';
  const token = document.getElementById('gh-token').value.trim();

  if (!repo || !repo.includes('/') || !token) {
    statusEl.className = 'status-msg small error';
    statusEl.textContent = 'Vyplň repozitář (owner/repo) i GitHub PAT token.';
    return;
  }

  statusEl.className = 'status-msg small';
  statusEl.textContent = 'Ukládám watchlists.json na GitHub…';

  const contentStr = `${JSON.stringify(state.watchlistsConfig, null, 2)}\n`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json'
  };
  const apiBase = `https://api.github.com/repos/${repo}`;

  try {
    const refRes = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(branch)}`, { headers });
    if (!refRes.ok) {
      const refErr = new Error(refRes.status === 401 || refRes.status === 403 ? `HTTP ${refRes.status}` : `Větev "${branch}" nenalezena (HTTP ${refRes.status})`);
      refErr.httpStatus = refRes.status;
      throw refErr;
    }
    const refData = await refRes.json();
    const headSha = refData.object.sha;

    const commitRes = await fetch(`${apiBase}/git/commits/${headSha}`, { headers });
    const commitData = await commitRes.json();
    const baseTreeSha = commitData.tree.sha;

    const treeRes = await fetch(`${apiBase}/git/trees`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        base_tree: baseTreeSha,
        tree: [
          { path: 'config/watchlists.json', mode: '100644', type: 'blob', content: contentStr },
          { path: 'docs/data/watchlists.json', mode: '100644', type: 'blob', content: contentStr }
        ]
      })
    });
    if (!treeRes.ok) {
      const treeErr = new Error(`Chyba tvorby Git tree (${treeRes.status})`);
      treeErr.httpStatus = treeRes.status;
      throw treeErr;
    }
    const treeData = await treeRes.json();

    const newCommitRes = await fetch(`${apiBase}/git/commits`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        message: 'chore(config): aktualizace watchlists z PWA [skip ci]',
        tree: treeData.sha,
        parents: [headSha]
      })
    });
    if (!newCommitRes.ok) {
      const commitErr = new Error(`Chyba commitu (${newCommitRes.status})`);
      commitErr.httpStatus = newCommitRes.status;
      throw commitErr;
    }
    const newCommit = await newCommitRes.json();

    const updateRefRes = await fetch(`${apiBase}/git/refs/heads/${encodeURIComponent(branch)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ sha: newCommit.sha })
    });
    if (!updateRefRes.ok) {
      const patchErr = new Error(`Chyba aktualizace větve (${updateRefRes.status})`);
      patchErr.httpStatus = updateRefRes.status;
      throw patchErr;
    }

    saveJsonStorage(GH_SETTINGS_KEY, { repo, branch, token });
    localStorage.removeItem(WATCHLISTS_OVERRIDE_KEY);
    statusEl.className = 'status-msg small';
    statusEl.textContent = `Uloženo do ${repo} (${newCommit.sha.slice(0, 7)}).`;
  } catch (err) {
    statusEl.className = 'status-msg small error';
    if (err?.httpStatus === 403) {
      statusEl.textContent = 'Chyba GitHub API (HTTP 403): Tokenu chybí právo „Contents: Read and write“ (v Repository permissions).';
    } else if (err?.httpStatus === 401) {
      statusEl.textContent = 'Chyba GitHub API (HTTP 401): Token je neplatný nebo byl na GitHubu zrušen.';
    } else {
      statusEl.textContent = `Chyba GitHub API: ${err.message}`;
    }
  }
}

let activeScanPollTimer = null;

async function pollGitHubScanUntilDone() {
  if (activeScanPollTimer) clearInterval(activeScanPollTimer);
  let attempts = 0;
  activeScanPollTimer = setInterval(async () => {
    attempts++;
    const run = await probeGitHubLiveRun();
    renderMonitorControlBar();
    if ((run && run.status === 'completed') || attempts >= 18) {
      clearInterval(activeScanPollTimer);
      activeScanPollTimer = null;
      await fetchInitialData();
      setMonitorFeedback(run?.conclusion === 'success' ? 'Kontrola dokončena a data aktualizována.' : '', { showPatInput: false });
    }
  }, 4000);
}

async function triggerGitHubScan({ silent = false, tokenOverride = '', persistOnSuccess = false } = {}) {
  const statusEl = document.getElementById('gh-sync-status');
  const ghSaved = loadJsonStorage(GH_SETTINGS_KEY, {});
  const repo = String(document.getElementById('gh-repo')?.value.trim() || ghSaved.repo || inferRepoFromLocation() || '').trim();
  const branch = String(document.getElementById('gh-branch')?.value.trim() || ghSaved.branch || 'main').trim();
  const token = String(
    tokenOverride ||
    document.getElementById('gh-token')?.value.trim() ||
    document.getElementById('monitor-pat-input')?.value.trim() ||
    ghSaved.token ||
    ''
  ).trim();

  if (!repo || !token) {
    if (!silent && statusEl) {
      statusEl.className = 'status-msg small error';
      statusEl.textContent = 'Pro spuštění skenu vyplň repozitář a GitHub PAT token.';
    }
    return { ok: false, error: 'missing_pat' };
  }

  if (!silent && statusEl) {
    statusEl.className = 'status-msg small';
    statusEl.textContent = 'Spouštím GitHub Actions workflow…';
  }
  state.manualFeedbackUntil = Date.now() + 30000;
  setMonitorFeedback('Spouštím kontrolu na GitHub Actions…', { showPatInput: false });

  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/scan.yml/dispatches`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ref: branch })
    });
    if (res.status !== 204) {
      const apiErr = new Error(`HTTP ${res.status}`);
      apiErr.httpStatus = res.status;
      throw apiErr;
    }

    if (persistOnSuccess || tokenOverride) {
      saveJsonStorage(GH_SETTINGS_KEY, { repo, branch, token });
      const ghTokenEl = document.getElementById('gh-token');
      if (ghTokenEl) ghTokenEl.value = token;
    }
    state.manualFeedbackUntil = 0;

    if (!silent && statusEl) {
      statusEl.className = 'status-msg small';
      statusEl.textContent = 'Sken spuštěn! Výsledky se za ~25 s načtou automaticky.';
    }
    state.ghLiveRun = { status: 'queued', createdAt: new Date().toISOString() };
    renderMonitorControlBar();
    setMonitorFeedback('Sken běží na GitHub Actions (~25 s), výsledky se pak načtou samy…', { showPatInput: false });
    pollGitHubScanUntilDone();
    return { ok: true };
  } catch (err) {
    const status = err?.httpStatus || 0;
    const msg = status === 403
      ? '✗ Token nemá oprávnění zápisu (HTTP 403). V GitHubu u tokenu otevři „Repository permissions“ a zapni Actions: Read and write + Contents: Read and write.'
      : status === 401
        ? '✗ Neplatný nebo zrušený GitHub token (HTTP 401). Zkontroluj ho nebo vygeneruj nový.'
        : `Nepodařilo se spustit sken (${err.message}). Zkontroluj oprávnění GitHub PAT (Actions: Read & write).`;

    if (status === 401 || status === 403) {
      if (ghSaved.token === token) {
        saveJsonStorage(GH_SETTINGS_KEY, { repo: ghSaved.repo || repo, branch: ghSaved.branch || branch, token: '' });
      }
      const ghTokenEl = document.getElementById('gh-token');
      if (ghTokenEl && ghTokenEl.value.trim() === token) ghTokenEl.value = '';
    }

    state.manualFeedbackUntil = Date.now() + 45000;
    if (!silent && statusEl) {
      statusEl.className = 'status-msg small error';
      statusEl.textContent = msg;
    }
    setMonitorFeedback(msg, { showPatInput: true, showPatToggle: false });
    return { ok: false, status, error: err.message };
  }
}

// ---------- QUICK ANALYZER TAB (URL + FOTO + TEXT) ----------
let tesseractLoaderPromise = null;

function loadTesseractGlobal() {
  if (typeof window !== 'undefined' && window.Tesseract) return Promise.resolve(window.Tesseract);
  if (tesseractLoaderPromise) return tesseractLoaderPromise;
  tesseractLoaderPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    script.async = true;
    script.onload = () => {
      if (window.Tesseract) resolve(window.Tesseract);
      else reject(new Error('Tesseract se nenačetl'));
    };
    script.onerror = () => reject(new Error('Nepodařilo se stáhnout modul OCR'));
    document.head.appendChild(script);
  });
  return tesseractLoaderPromise;
}

function normalizeOcrCanvasFromSource(srcCanvas, sx, sy, sw, sh, dstW, dstH, isDarkMode, txtFloor, bgCeil) {
  const pad = 24;
  const out = document.createElement('canvas');
  out.width = dstW + pad * 2;
  out.height = dstH + pad * 2;
  const octx = out.getContext('2d');
  octx.fillStyle = '#ffffff';
  octx.fillRect(0, 0, out.width, out.height);
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(srcCanvas, sx, sy, sw, sh, pad, pad, dstW, dstH);

  const imgData = octx.getImageData(pad, pad, dstW, dstH);
  const px = imgData.data;
  const span = Math.max(36, bgCeil - txtFloor);
  const gamma = isDarkMode ? 1.45 : 1.25;
  for (let i = 0; i < px.length; i += 4) {
    let lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    if (isDarkMode) lum = 255 - lum;
    const norm = Math.max(0, Math.min(1, (lum - txtFloor) / span));
    const c = Math.round(Math.pow(norm, gamma) * 255);
    px[i] = c;
    px[i + 1] = c;
    px[i + 2] = c;
  }
  octx.putImageData(imgData, pad, pad);
  return out.toDataURL('image/png');
}

function fileToResizedPhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Chyba čtení souboru'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Neplatný formát obrázku'));
      img.onload = () => {
        const maxSide = 2200;
        const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
        const width = Math.max(1, Math.round((img.width || 1) * scale));
        const height = Math.max(1, Math.round((img.height || 1) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        const thumbScale = Math.min(1, 320 / Math.max(img.width || 1, img.height || 1));
        const thumbW = Math.max(1, Math.round((img.width || 1) * thumbScale));
        const thumbH = Math.max(1, Math.round((img.height || 1) * thumbScale));
        const thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = thumbW;
        thumbCanvas.height = thumbH;
        const thumbCtx = thumbCanvas.getContext('2d');
        thumbCtx.drawImage(img, 0, 0, thumbW, thumbH);

        let avgLuma = 128;
        let darkRatio = 0;
        let p02 = 10;
        let p35 = 220;
        let p75 = 60;
        let p98 = 240;
        try {
          const yStart = thumbH >= 80 ? Math.floor(thumbH * 0.30) : 0;
          const sample = thumbCtx.getImageData(0, yStart, thumbW, thumbH - yStart).data;
          const hist = new Uint32Array(256);
          let sum = 0;
          let darkPixels = 0;
          const totalPixels = Math.max(1, sample.length / 4);
          for (let i = 0; i < sample.length; i += 4) {
            const lum = Math.max(0, Math.min(255, Math.round(0.299 * sample[i] + 0.587 * sample[i + 1] + 0.114 * sample[i + 2])));
            sum += lum;
            hist[lum]++;
            if (lum < 95) darkPixels++;
          }
          avgLuma = Math.round(sum / totalPixels);
          darkRatio = darkPixels / totalPixels;

          let acc = 0;
          for (let b = 0; b < 256; b++) {
            acc += hist[b];
            if (acc <= totalPixels * 0.02) p02 = b;
            if (acc <= totalPixels * 0.35) p35 = b;
            if (acc <= totalPixels * 0.75) p75 = b;
            if (acc <= totalPixels * 0.98) p98 = b;
          }
        } catch {
          // ignore
        }

        const isDarkMode = avgLuma < 108 || darkRatio > 0.54;
        const darkBgCutoff = Math.min(115, Math.max(58, p75 + 22));
        const darkTextTop = Math.max(175, p98 - 10);
        const txtFloor = isDarkMode
          ? Math.max(0, 255 - darkTextTop)
          : Math.min(95, Math.max(20, p02 + 25));
        const bgCeil = isDarkMode
          ? Math.min(245, 255 - darkBgCutoff)
          : Math.max(185, Math.min(245, p35 - 15));

        let ocrDataUrl = null;
        let ocrBottomDataUrl = null;
        try {
          const ocrUpscale = width < 950 ? Math.min(1.4, 1200 / Math.max(1, width)) : 1;
          const ocrW = Math.round(width * ocrUpscale);
          const ocrH = Math.round(height * ocrUpscale);
          ocrDataUrl = normalizeOcrCanvasFromSource(canvas, 0, 0, width, height, ocrW, ocrH, isDarkMode, txtFloor, bgCeil);

          if (height >= width * 1.28 && height >= 750) {
            const cropY = Math.floor(height * 0.25);
            const cropH = height - cropY;
            const bottomScale = width < 1100 ? Math.min(1.5, 1300 / Math.max(1, width)) : 1;
            ocrBottomDataUrl = normalizeOcrCanvasFromSource(
              canvas,
              0,
              cropY,
              width,
              cropH,
              Math.round(width * bottomScale),
              Math.round(cropH * bottomScale),
              isDarkMode,
              txtFloor,
              bgCeil
            );
          }
        } catch {
          ocrDataUrl = null;
          ocrBottomDataUrl = null;
        }

        let mimeType = 'image/jpeg';
        let dataUrl = '';
        if (/png/i.test(file.type || '')) {
          const pngUrl = canvas.toDataURL('image/png');
          if (pngUrl.length <= 2_400_000) {
            dataUrl = pngUrl;
            mimeType = 'image/png';
          }
        }
        if (!dataUrl) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.95);
        }
        resolve({
          name: file.name || 'screenshot.jpg',
          width: img.width || width,
          height: img.height || height,
          avgLuma,
          isDarkMode,
          mimeType,
          dataUrl,
          ocrDataUrl: ocrDataUrl || dataUrl,
          ocrBottomDataUrl,
          thumbDataUrl: thumbCanvas.toDataURL('image/jpeg', 0.72)
        });
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function setAnalyzerUrlStatus(msg = '', isError = false) {
  const el = document.getElementById('az-url-status');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.classList.remove('hidden');
  el.style.color = isError ? '#d4d4d8' : '';
  el.textContent = msg;
}

function setAnalyzerPhotoStatus(msg = '') {
  const el = document.getElementById('az-photo-status');
  if (el) el.textContent = msg;
}

function renderAnalyzerPhotoThumbs() {
  const emptyEl = document.getElementById('az-photo-empty');
  const previewsEl = document.getElementById('az-photo-previews');
  const toolbarEl = document.getElementById('az-photo-toolbar');
  if (!emptyEl || !previewsEl || !toolbarEl) return;

  if (!state.analyzerPhotos.length) {
    emptyEl.classList.remove('hidden');
    previewsEl.classList.add('hidden');
    previewsEl.innerHTML = '';
    toolbarEl.classList.add('hidden');
    setAnalyzerPhotoStatus('');
    return;
  }

  emptyEl.classList.add('hidden');
  previewsEl.classList.remove('hidden');
  toolbarEl.classList.remove('hidden');
  previewsEl.innerHTML = state.analyzerPhotos.map((p, idx) => `
    <div class="az-photo-thumb" title="${escapeHtml(p.name)} (${p.width}×${p.height})">
      <img src="${p.dataUrl}" alt="Fotka inzerátu ${idx + 1}">
    </div>
  `).join('');
}

function normalizeUrlKey(raw = '') {
  try {
    const u = new URL(String(raw));
    return `${u.hostname.replace(/^www\./i, '').toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return String(raw || '').trim().toLowerCase();
  }
}

async function fetchTextWithTimeout(url, timeoutMs = 6500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function findLocalCachedListingByUrl(parsed) {
  if (!parsed) return null;
  const targetKey = normalizeUrlKey(parsed.url);
  const allKnown = [
    ...(state.deals || []),
    ...(state.otherDeals || []),
    ...(state.localDeals || [])
  ];
  const fullMatch = allKnown.find((d) => {
    if (!d) return false;
    if (parsed.externalId && String(d.externalId || '') === String(parsed.externalId) && (!d.source || d.source === parsed.source)) {
      return true;
    }
    return d.url && d.url !== '#' && normalizeUrlKey(d.url) === targetKey;
  });
  if (fullMatch) {
    return {
      title: fullMatch.title || parsed.slugTitle || '',
      description: fullMatch.description || fullMatch.title || '',
      priceText: fullMatch.priceText || (Number.isFinite(fullMatch.priceCzk) ? `${fullMatch.priceCzk} Kč` : ''),
      imageUrl: fullMatch.imageUrl || null,
      postedDateText: fullMatch.postedDateText || '',
      viewsCount: Number.isFinite(fullMatch.viewsCount) ? fullMatch.viewsCount : null,
      source: fullMatch.source || parsed.source,
      cachedFromLocal: true,
      hasFullDesc: true
    };
  }

  if (!state.seenListingsData) {
    try {
      const res = await fetch(`./data/seen_listings.json?t=${Date.now()}`, { cache: 'no-store' });
      if (res.ok) state.seenListingsData = await res.json();
    } catch {
      // ignore
    }
  }
  const seenItems = state.seenListingsData?.items || [];
  const seenMatch = seenItems.find((it) => {
    if (!it) return false;
    if (parsed.externalId && (
      String(it.id || '').endsWith(`:${parsed.externalId}`) ||
      (it.url && it.url.includes(parsed.externalId) && (!it.source || it.source === parsed.source))
    )) {
      return true;
    }
    return it.url && normalizeUrlKey(it.url) === targetKey;
  });
  if (seenMatch) {
    return {
      title: seenMatch.title || '',
      description: seenMatch.reason ? `${seenMatch.title}\n(${seenMatch.reason})` : seenMatch.title,
      priceText: Number.isFinite(seenMatch.priceCzk) ? `${seenMatch.priceCzk} Kč` : '',
      imageUrl: seenMatch.imageUrl || null,
      postedDateText: seenMatch.posted || '',
      viewsCount: Number.isFinite(seenMatch.viewsCount) ? seenMatch.viewsCount : null,
      source: seenMatch.source || parsed.source,
      cachedFromLocal: true,
      hasFullDesc: parsed.source === 'facebook'
    };
  }
  return null;
}

async function fetchListingViaBrowserCors(parsed) {
  if (!parsed || parsed.source === 'facebook') return null;

  const attempt = async (fn) => {
    const res = await fn();
    if (res && (res.title || res.description)) return res;
    throw new Error('empty');
  };

  if (parsed.source === 'sbazar' && parsed.externalId) {
    const apiUrl = `https://www.sbazar.cz/api/v1/items/${parsed.externalId}`;
    const apiAttempts = [
      'https://allorigins.hexlet.app/get?url=',
      'https://api.allorigins.win/get?url='
    ].map((aoBase) => attempt(async () => {
      const raw = await fetchTextWithTimeout(`${aoBase}${encodeURIComponent(apiUrl)}`, 6500);
      if (!raw) return null;
      const wrapper = JSON.parse(raw);
      return wrapper?.contents ? extractListingFromSbazarApi(JSON.parse(wrapper.contents), parsed.url) : null;
    }));
    apiAttempts.push(attempt(async () => {
      const raw = await fetchTextWithTimeout(`https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(apiUrl)}`, 6500);
      return raw ? extractListingFromSbazarApi(JSON.parse(raw), parsed.url) : null;
    }));
    const sbazarRes = await Promise.any(apiAttempts).catch(() => null);
    if (sbazarRes) return sbazarRes;
  }

  const attempts = [];
  if (parsed.source === 'web') {
    attempts.push(attempt(async () => {
      const html = await fetchTextWithTimeout(parsed.url, 4500);
      return html ? extractListingFromHtml(html, parsed.url) : null;
    }));
  }

  for (const aoBase of ['https://allorigins.hexlet.app/get?url=', 'https://api.allorigins.win/get?url=']) {
    attempts.push(attempt(async () => {
      const raw = await fetchTextWithTimeout(`${aoBase}${encodeURIComponent(parsed.url)}`, 7500);
      if (!raw) return null;
      const wrapper = JSON.parse(raw);
      return wrapper?.contents ? extractListingFromHtml(wrapper.contents, parsed.url) : null;
    }));
  }

  attempts.push(attempt(async () => {
    const jinaText = await fetchTextWithTimeout(`https://r.jina.ai/${parsed.url}`, 7000);
    return jinaText ? extractListingFromJinaText(jinaText, parsed.url) : null;
  }));

  attempts.push(attempt(async () => {
    const ctHtml = await fetchTextWithTimeout(`https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(parsed.url)}`, 7000);
    return ctHtml ? extractListingFromHtml(ctHtml, parsed.url) : null;
  }));

  return Promise.any(attempts).catch(() => null);
}

async function fetchRemoteTextViaCors(targetUrl, timeoutMs = 6500) {
  const attempt = async (fn) => {
    const out = await fn();
    if (out && String(out).trim().length > 20) return String(out);
    throw new Error('empty');
  };

  const candidates = [
    attempt(async () => {
      const raw = await fetchTextWithTimeout(`https://allorigins.hexlet.app/get?url=${encodeURIComponent(targetUrl)}`, timeoutMs);
      if (!raw) return null;
      const wrapper = JSON.parse(raw);
      return wrapper?.contents || null;
    }),
    attempt(async () => {
      const raw = await fetchTextWithTimeout(`https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`, timeoutMs);
      if (!raw) return null;
      const wrapper = JSON.parse(raw);
      return wrapper?.contents || null;
    }),
    attempt(async () => fetchTextWithTimeout(`https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`, timeoutMs))
  ];

  return Promise.any(candidates).catch(() => null);
}

async function fetchLiveMarketCompsForAnalyzer(listing, mode) {
  const fullText = `${listing?.title || ''}\n${listing?.description || ''}`.trim();
  if (!fullText) return null;

  let queryList = [];
  let bazosSub = 'www';
  let minPriceParam = '';
  let motoSpecs = null;
  let pcSpecs = null;
  let generalSubj = null;

  if (mode === 'moto_cross') {
    bazosSub = 'motorky';
    minPriceParam = '18000';
    motoSpecs = extractMotoSpecs(fullText);
    if (motoSpecs?.brand && motoSpecs?.displacementCc) {
      queryList.push(`${motoSpecs.brand} ${motoSpecs.displacementCc}`);
      queryList.push(`${motoSpecs.bikeType === 'enduro' ? 'enduro' : 'cross'} ${motoSpecs.displacementCc}`);
    } else if (motoSpecs?.brand) {
      queryList.push(motoSpecs.brand);
    } else if (motoSpecs?.displacementCc) {
      queryList.push(`cross ${motoSpecs.displacementCc}`);
    } else {
      queryList.push('KTM SX');
    }
  } else if (mode === 'pc_flip') {
    bazosSub = 'pc';
    minPriceParam = '2500';
    pcSpecs = extractPcComponents(fullText);
    if (pcSpecs?.gpu?.detectedName) {
      queryList.push(`PC ${pcSpecs.gpu.detectedName}`);
    } else {
      const cleanTokens = String(listing?.title || '').replace(/[^\p{L}\p{N}\s]+/gu, ' ').trim().split(/\s+/).slice(0, 3).join(' ');
      queryList.push(cleanTokens || 'herni pc');
    }
  } else {
    bazosSub = 'www';
    generalSubj = classifyGeneralSubject(listing);
    if (generalSubj?.modelSku) queryList.push(generalSubj.modelSku);
    else if (generalSubj?.gpuId) queryList.push(generalSubj.label);
    else if (generalSubj?.tokens?.length) queryList.push(generalSubj.tokens.slice(0, 3).join(' '));
    else queryList.push(String(listing?.title || '').trim().slice(0, 40));
  }

  queryList = [...new Set(queryList.map((q) => q.trim()).filter((q) => q.length >= 2))];
  if (!queryList.length) return null;

  const primaryQuery = queryList[0];
  const cacheKey = `${mode}:${primaryQuery.toLowerCase()}`;
  const cachedBase = state.marketComps || {};
  if (state.liveCompCache.has(cacheKey)) {
    return state.liveCompCache.get(cacheKey);
  }

  const runSearchPair = async (phrase) => {
    const bazosUrl = bazosSub === 'www'
      ? `https://www.bazos.cz/search.php?hledat=${encodeURIComponent(phrase)}&rubriky=www&hlokalita=&humkreis=25&cenaod=${minPriceParam}&cenado=&Submit=Hledat&order=`
      : `https://${bazosSub}.bazos.cz/?hledat=${encodeURIComponent(phrase)}&hlokalita=&humkreis=25&cenaod=${minPriceParam}&cenado=&Submit=Hledat&order=`;
    const sbazarUrl = `https://www.sbazar.cz/api/v1/items/search?limit=35&phrase=${encodeURIComponent(phrase)}`;

    const [bazosRes, sbazarRes] = await Promise.allSettled([
      fetchRemoteTextViaCors(bazosUrl, 6800).then((html) => (html ? parseBazosSearchHtml(html, `https://${bazosSub}.bazos.cz`) : [])),
      fetchRemoteTextViaCors(sbazarUrl, 6800).then((raw) => {
        if (!raw) return [];
        try {
          return parseSbazarSearchResponse(JSON.parse(raw));
        } catch {
          return [];
        }
      })
    ]);

    const bazosItems = bazosRes.status === 'fulfilled' && Array.isArray(bazosRes.value) ? bazosRes.value : [];
    const sbazarItems = sbazarRes.status === 'fulfilled' && Array.isArray(sbazarRes.value) ? sbazarRes.value : [];
    return [...bazosItems, ...sbazarItems];
  };

  let rawFetched = await runSearchPair(primaryQuery);
  if (mode === 'moto_cross' && queryList[1]) {
    const primaryMatching = rawFetched.filter((it) => filterMotoCrossListing(it, { mode: 'moto_cross', countryFilter: 'CZ' }).accepted);
    if (primaryMatching.length < 3) {
      const secondary = await runSearchPair(queryList[1]);
      rawFetched = [...rawFetched, ...secondary];
    }
  }

  const dedupMap = new Map();
  for (const it of rawFetched) {
    if (it && it.id && !dedupMap.has(it.id)) dedupMap.set(it.id, it);
  }
  const uniqueRaw = [...dedupMap.values()];
  const sourceSet = new Set();

  if (mode === 'moto_cross') {
    const liveMotoEntries = [];
    for (const it of uniqueRaw) {
      if (!filterMotoCrossListing(it, { mode: 'moto_cross', countryFilter: 'CZ' }).accepted) continue;
      const s = extractMotoSpecs(`${it.title}\n${it.description || ''}`);
      if (!s?.brand || !Number.isFinite(it.priceCzk) || it.priceCzk < 18000 || s.isNonRunning) continue;
      sourceSet.add(it.source);
      liveMotoEntries.push({
        id: it.id,
        title: it.title,
        priceCzk: Math.round(it.priceCzk),
        source: it.source,
        url: it.url || null,
        mode: 'moto_cross',
        brand: s.brand,
        modelLine: s.modelLine,
        bikeType: s.bikeType,
        displacementCc: s.displacementCc,
        year: s.year,
        mth: s.mth,
        isNonRunning: s.isNonRunning
      });
    }

    const baseEntries = Array.isArray(cachedBase.motoEntries) ? cachedBase.motoEntries : [];
    const mergedMap = new Map();
    for (const entry of [...liveMotoEntries, ...baseEntries]) {
      const k = entry?.url || entry?.id || `${entry?.source}:${entry?.title}:${entry?.priceCzk}`;
      if (!mergedMap.has(k)) mergedMap.set(k, entry);
    }

    const result = {
      compIndex: { ...cachedBase, motoEntries: [...mergedMap.values()] },
      compPool: liveMotoEntries,
      onlineCount: liveMotoEntries.length,
      sources: [...sourceSet],
      queryLabel: primaryQuery
    };
    state.liveCompCache.set(cacheKey, result);
    return result;
  }

  if (mode === 'pc_flip') {
    const livePcEntries = [];
    for (const it of uniqueRaw) {
      if (!filterPcFlipListing(it, { mode: 'pc_flip' }).accepted) continue;
      const p = extractPcComponents(`${it.title}\n${it.description || ''}`);
      if (!p?.gpu?.id || !Number.isFinite(it.priceCzk) || it.priceCzk < 2500) continue;
      sourceSet.add(it.source);
      livePcEntries.push({
        id: it.id,
        subjectType: 'pc_whole',
        gpuId: p.gpu.id,
        cpuReleaseYear: p.cpuReleaseYear || null,
        title: it.title,
        priceCzk: Math.round(it.priceCzk),
        source: it.source,
        url: it.url || null
      });
    }

    const gpuId = pcSpecs?.gpu?.id;
    const sameGpu = gpuId ? livePcEntries.filter((x) => x.gpuId === gpuId) : [];
    const cachedBucket = gpuId ? cachedBase.pcWhole?.[gpuId] : null;
    let mergedIndex = cachedBase;
    if (gpuId && sameGpu.length >= 2 && (!cachedBucket || (!Array.isArray(cachedBucket) && (cachedBucket.compsCount || 0) < sameGpu.length))) {
      mergedIndex = {
        ...cachedBase,
        pcWhole: {
          ...(cachedBase.pcWhole || {}),
          [gpuId]: sameGpu
        }
      };
    }

    const result = {
      compIndex: mergedIndex,
      compPool: livePcEntries,
      onlineCount: sameGpu.length || livePcEntries.length,
      sources: [...sourceSet],
      queryLabel: primaryQuery
    };
    state.liveCompCache.set(cacheKey, result);
    return result;
  }

  const liveGenEntries = [];
  for (const it of uniqueRaw) {
    if (!it.title || !Number.isFinite(it.priceCzk) || it.priceCzk < 300) continue;
    if (isWtbListing(it.title, it.description) || isSoldOrUnavailable(it.title)) continue;
    const itemSubj = classifyGeneralSubject(it);
    if (!itemSubj) continue;
    sourceSet.add(it.source);
    liveGenEntries.push({
      id: it.id,
      subjectType: itemSubj.type,
      gpuId: itemSubj.gpuId || null,
      modelSku: itemSubj.modelSku || null,
      tierId: itemSubj.tierId || null,
      title: it.title,
      priceCzk: Math.round(it.priceCzk),
      source: it.source,
      url: it.url || null
    });
  }

  const baseGeneric = Array.isArray(cachedBase.generic) ? cachedBase.generic : [];
  const mergedGenMap = new Map();
  for (const entry of [...liveGenEntries, ...baseGeneric]) {
    const k = entry?.url || entry?.id || `${entry?.source}:${entry?.title}:${entry?.priceCzk}`;
    if (!mergedGenMap.has(k)) mergedGenMap.set(k, entry);
  }
  let mergedIndex = { ...cachedBase, generic: [...mergedGenMap.values()] };
  if (generalSubj?.type === 'gpu') {
    const liveGpus = liveGenEntries.filter((x) => x.subjectType === 'gpu' && x.gpuId === generalSubj.gpuId);
    if (liveGpus.length >= 2 && !cachedBase.gpu?.[generalSubj.gpuId]) {
      mergedIndex = { ...mergedIndex, gpu: { ...(cachedBase.gpu || {}), [generalSubj.gpuId]: liveGpus } };
    }
  } else if (generalSubj?.type === 'monitor') {
    const liveMons = liveGenEntries.filter((x) => x.subjectType === 'monitor' && (x.tierId === generalSubj.tierId || (generalSubj.modelSku && x.modelSku === generalSubj.modelSku)));
    if (liveMons.length >= 2 && !cachedBase.monitor?.[`tier:${generalSubj.tierId}`]) {
      mergedIndex = { ...mergedIndex, monitor: { ...(cachedBase.monitor || {}), [`tier:${generalSubj.tierId}`]: liveMons } };
    }
  }

  const result = {
    compIndex: mergedIndex,
    compPool: liveGenEntries,
    onlineCount: liveGenEntries.length,
    sources: [...sourceSet],
    queryLabel: primaryQuery
  };
  state.liveCompCache.set(cacheKey, result);
  return result;
}

async function handleAnalyzeUrl({ tryRemoteFetch = true } = {}) {
  const urlInput = document.getElementById('az-url');
  const openBtn = document.getElementById('az-open-url-btn');
  const rawUrl = urlInput?.value.trim() || '';
  if (!rawUrl) {
    state.analyzerFetchedImageUrl = null;
    state.lastAutoFetchedUrl = '';
    if (openBtn) openBtn.classList.add('hidden');
    setAnalyzerUrlStatus('');
    return;
  }

  const parsed = parseListingUrl(rawUrl);
  if (!parsed) {
    state.analyzerFetchedImageUrl = null;
    if (openBtn) openBtn.classList.add('hidden');
    setAnalyzerUrlStatus('Zadej prosím platný odkaz začínající https://…', true);
    return;
  }

  if (openBtn) {
    openBtn.href = safeExternalUrl(parsed.url);
    openBtn.classList.remove('hidden');
  }

  const modeEl = document.getElementById('az-mode');
  const curEl = document.getElementById('az-currency');
  const textEl = document.getElementById('az-text');
  const priceEl = document.getElementById('az-price');
  const ageDaysEl = document.getElementById('az-age-days');

  if (parsed.suggestedMode && modeEl) modeEl.value = parsed.suggestedMode;
  if (parsed.suggestedCurrency && curEl) curEl.value = parsed.suggestedCurrency;

  if (parsed.slugTitle && textEl && !textEl.value.trim()) {
    textEl.value = parsed.slugTitle;
    markAnalyzerReady('Odkaz rozpoznán — můžeš upravit údaje a kliknout na „Analyzovat inzerát“.');
  }

  if (!tryRemoteFetch) {
    setAnalyzerUrlStatus(`Rozpoznán odkaz (${parsed.sourceLabel}).`);
    return;
  }

  const prevUrl = state.lastAutoFetchedUrl;
  const isNewUrl = Boolean(prevUrl && prevUrl !== parsed.url);
  state.lastAutoFetchedUrl = parsed.url;

  const fetchBtn = document.getElementById('az-fetch-url-btn');
  if (fetchBtn) {
    fetchBtn.disabled = true;
    fetchBtn.textContent = 'Načítám…';
  }
  setAnalyzerUrlStatus(`Načítám detail inzerátu z ${parsed.sourceLabel}…`);

  let fetchedListing = null;
  let edgeBlockedReason = '';
  try {
    const localCached = await findLocalCachedListingByUrl(parsed);
    if (localCached?.hasFullDesc) {
      fetchedListing = localCached;
    }

    if (!fetchedListing) {
      const supaUrl = String(state.watchlistsConfig?.settings?.supabaseUrl || '').replace(/\/+$/, '');
      const supaKey = String(state.watchlistsConfig?.settings?.supabasePublishableKey || '').trim();
      if (supaUrl && supaKey && !state.edgeFetchUnavailable) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 6500);
        try {
          const edgeRes = await fetch(`${supaUrl}/functions/v1/fetch-listing`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: supaKey },
            body: JSON.stringify({ url: parsed.url }),
            signal: ctrl.signal
          });
          if (edgeRes.status === 404) {
            state.edgeFetchUnavailable = true;
          } else {
            const data = await edgeRes.json().catch(() => null);
            if (edgeRes.ok && (data?.title || data?.description)) {
              fetchedListing = data;
            } else if (data?.blockedReason) {
              edgeBlockedReason = data.blockedReason;
            }
          }
        } catch {
          // Edge Function volitelně nenasazena -> CORS fallback
        } finally {
          clearTimeout(timer);
        }
      }
    }

    if (!fetchedListing) {
      fetchedListing = await fetchListingViaBrowserCors(parsed);
    }

    if (!fetchedListing && localCached) {
      fetchedListing = localCached;
    }
  } finally {
    if (fetchBtn) {
      fetchBtn.disabled = false;
      fetchBtn.textContent = 'Načíst odkaz';
    }
  }

  if (fetchedListing) {
    state.analyzerAiResult = null;
    state.analyzerFetchedImageUrl = safeImageUrl(fetchedListing.imageUrl) || null;
    state.analyzerPostedDateText = fetchedListing.postedDateText || '';
    state.analyzerViewsCount = Number.isFinite(fetchedListing.viewsCount) ? fetchedListing.viewsCount : null;
    if (ageDaysEl) ageDaysEl.value = '';
    const combined = [
      fetchedListing.title,
      fetchedListing.description && fetchedListing.description !== fetchedListing.title ? fetchedListing.description : ''
    ].filter(Boolean).join('\n');
    if (combined && textEl) {
      textEl.value = combined;
      state.lastOcrText = combined;
    }
    if (priceEl) {
      let appliedPrice = false;
      if (fetchedListing.priceText) {
        const p = parsePriceFromText(fetchedListing.priceText, parsed.suggestedCurrency || 'CZK', getRates());
        if (Number.isFinite(p.amount) && p.amount > 0) {
          const rounded = String(Math.round(p.amount));
          priceEl.value = rounded;
          state.lastAutoOcrPrice = rounded;
          if (p.currency && curEl) curEl.value = p.currency;
          appliedPrice = true;
        }
      }
      if (!appliedPrice && isNewUrl && priceEl.value.trim() === state.lastAutoOcrPrice) {
        priceEl.value = '';
      }
    }
    const viaLabel = fetchedListing.cachedFromLocal
      ? 'z databáze skeneru'
      : `přímo z ${parsed.sourceLabel}`;
    state.analyzerPhotoNote = `Text, cena i parametry načteny (${viaLabel}).`;
    setAnalyzerUrlStatus(`✓ Načteno ${viaLabel}. Zkontroluj údaje a klikni na „Analyzovat inzerát“.`);
    markAnalyzerReady(`✓ Načteno ${viaLabel}. Klikni na „Analyzovat inzerát“ pro spuštění výpočtu, online cen a AI.`);
  } else {
    const fbMsg = parsed.source === 'facebook' || edgeBlockedReason === 'facebook_login_wall'
      ? `Facebook Marketplace blokuje anonymní stažení odkazu (vyžaduje přihlášení). Řešení: udělej screenshot a vlož fotku výše (Ctrl+V / Nahrát fotku) — nebo v GitHub Secrets přidej SUPABASE_ACCESS_TOKEN pro aktivaci serverového fetch-listing.`
      : `Nepodařilo se stáhnout detail z ${parsed.sourceLabel} (smazaný inzerát nebo dočasná blokace). Udělej screenshot a vlož fotku výše, nebo zkopíruj text inzerátu.`;
    setAnalyzerUrlStatus(fbMsg, true);
    if (textEl?.value.trim()) {
      markAnalyzerReady('Odkaz načten částečně — doplň text/cenu a klikni na „Analyzovat inzerát“.');
    }
  }
}

function parseGeminiCandidateJson(payload) {
  const respParts = payload?.candidates?.[0]?.content?.parts || [];
  const rawJson = (
    respParts.find((p) => !p.thought && typeof p.text === 'string')?.text
    || respParts.find((p) => typeof p.text === 'string')?.text
    || ''
  )
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  const parsed = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Gemini neplatný JSON výstup');
  }
  return parsed;
}

async function postGeminiJson(parts, apiKey) {
  const cleanKey = String(apiKey || '').trim();
  const models = [...new Set([
    state.activeGeminiModel,
    'gemini-2.5-flash',
    'gemini-3.5-flash',
    'gemini-2.0-flash',
    'gemini-2.5-flash-lite',
    'gemini-3.5-flash-lite',
    'gemini-flash-latest',
    'gemini-flash-lite-latest'
  ])].filter((m) => m && !state.deadGeminiModels.has(m));

  let lastErr = null;
  if (cleanKey) {
    for (const model of models) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 22_000);
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cleanKey)}`, {
          method: 'POST',
          signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }
          })
        });
        if (!res.ok) {
          const errPayload = await res.json().catch(() => ({}));
          const apiMsg = String(errPayload?.error?.message || '').trim();
          const isKeyError = res.status === 401 || res.status === 403 || (res.status === 400 && /api[\s_-]?key|expired|invalid|permission/i.test(apiMsg));
          if (isKeyError) {
            throw Object.assign(
              new Error(`Neplatný nebo zamítnutý Gemini API klíč (${apiMsg || `HTTP ${res.status}`}). Vlož prosím správný klíč z Google AI Studio.`),
              { fatalKeyError: true }
            );
          }
          if (res.status === 404) {
            state.deadGeminiModels.add(model);
          }
          lastErr = new Error(`Gemini ${model} HTTP ${res.status}${apiMsg ? ` (${apiMsg})` : ''}`);
          continue;
        }
        const payload = await res.json();
        const parsed = parseGeminiCandidateJson(payload);
        state.activeGeminiModel = model;
        updateAnalyzerGeminiStatusUi();
        return parsed;
      } catch (err) {
        if (err?.fatalKeyError) throw err;
        lastErr = err;
        continue;
      } finally {
        clearTimeout(timer);
      }
    }
  }

  const settings = state.watchlistsConfig?.settings || {};
  const supaUrl = String(settings.supabaseUrl || '').replace(/\/+$/, '');
  const supaKey = String(settings.supabasePublishableKey || '').trim();
  if (supaUrl && supaKey && state.edgeGeminiAvailable !== false) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 38_000);
    try {
      const edgeRes = await fetch(`${supaUrl}/functions/v1/gemini-analyze`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          apikey: supaKey
        },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }
        })
      });
      if (edgeRes.status === 404) {
        state.edgeGeminiAvailable = false;
        state.edgeGeminiChecked = true;
        updateAnalyzerGeminiStatusUi();
        throw new Error('Supabase Edge Function gemini-analyze není nasazená');
      }
      const payload = await edgeRes.json().catch(() => ({}));
      if (!edgeRes.ok) {
        throw new Error(payload?.error || `Supabase Gemini HTTP ${edgeRes.status}`);
      }
      state.edgeGeminiAvailable = true;
      state.edgeGeminiChecked = true;
      updateAnalyzerGeminiStatusUi();
      return parseGeminiCandidateJson(payload);
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastErr || new Error('Gemini API nedostupné');
}

async function callGeminiVisionForPhotos(photos, apiKey) {
  const parts = photos.slice(0, 3).map((p) => ({
    inline_data: {
      mime_type: p.mimeType || 'image/jpeg',
      data: p.dataUrl.split(',')[1]
    }
  }));
  parts.push({
    text: `Jsi expert na české bazarové inzeráty PC a cross motorek. Pečlivě přečti přiložené obrázky (fotku motorky/PC nebo mobilní screenshot z Facebook Marketplace, Bazoše či Sbazaru).
DŮLEŽITÁ PRAVIDLA ČTENÍ:
- Přepisuj PŘESNĚ to, co je na obrázku skutečně napsané (značka, model, ročník, kubatura ccm, mth, cena, lokalita, popis závad/servisu). Nikdy si nevymýšlej ani nedohaduj nečitelná slova či města.
- Pokud jde o screenshot telefonu (včetně tmavého režimu nebo náhledu), IGNORUJ stavovou lištu (hodiny, 5G, Wi-Fi, baterii), tlačítka ("Poslat zprávu", "Uložit", "Sdílet", "Copy", "Share") a případné pozadí aplikace.
- IGNORUJ sekce typu "podobné:", "similar:", "další inzeráty" nebo seznam cizích značek/modelů na konci popisu (např. "Yamaha yz 125, yz 250..."), aby nezkreslily skutečný model inzerátu.
Vrať POUZE čistý JSON:
{
  "title": "přesný nadpis inzerátu nebo značka + model + ročník",
  "mode": "pc_flip | moto_cross | general",
  "price": číslo nebo null,
  "currency": "CZK | EUR | USD",
  "listedDaysAgo": číslo (odhad stáří inzerátu ve dnech, pokud je na fotce např. 'před 3 týdny' nebo datum) nebo null,
  "description": "přesně přepsané parametry a popis hlavního inzerátu bez sekce podobné/tagů (CPU, GPU, RAM, SSD, zdroj, nebo značka, model, ročník, ccm, mth, servis) + popis stavu z fotky",
  "winterPriceCzk": reálná prodejní cena v zimě (XI-II) v Kč nebo null,
  "springPriceCzk": reálná prodejní cena na jaře (III-VI) v Kč nebo null,
  "seasonalNoteCs": "stručně zima vs. jaro pro tuto položku (max 140 znaků) nebo null",
  "visualConditionNote": "stručné zhodnocení vzhledu a kompletnosti z fotky česky (např. zda je na fotce opravdu celé PC nebo jen grafika, stav plastů/kol/motoru u motorky, případná opotřebení)"
}`
  });

  return postGeminiJson(parts, apiKey);
}

function mapAgeDaysToBucket(days) {
  if (!Number.isFinite(days) || days < 0) return '';
  if (days <= 3) return '0';
  if (days <= 12) return '7';
  if (days <= 32) return '21';
  if (days <= 65) return '45';
  if (days <= 135) return '90';
  return '180';
}

function extractRelativeAgeDaysFromOcr(text = '') {
  const s = String(text || '').toLowerCase();
  let m = s.match(/p[rř]ed\s+(\d+|v[čc]era|dnes)\s*(dn[ůuyi]|dny|t[yý]dn[yůu]|t[yý]dnem|m[eě]s[ií]c[ůuyi]|m[eě]s[ií]cem)?/i);
  if (m) {
    if (/dnes/i.test(m[1])) return 0;
    if (/v[čc]era/i.test(m[1])) return 1;
    const n = Number.parseInt(m[1], 10);
    if (Number.isFinite(n)) {
      const unit = m[2] || '';
      if (/m[eě]s/i.test(unit)) return n * 30;
      if (/t[yý]d/i.test(unit)) return n * 7;
      return n;
    }
  }
  m = s.match(/\b(\d+)\s*(weeks?|months?|days?)\s+ago\b/i);
  if (m) {
    const n = Number.parseInt(m[1], 10);
    if (Number.isFinite(n)) {
      if (/month/i.test(m[2])) return n * 30;
      if (/week/i.test(m[2])) return n * 7;
      return n;
    }
  }
  return null;
}

async function analyzeAttachedPhotos() {
  if (!state.analyzerPhotos.length) return;
  const textEl = document.getElementById('az-text');
  const priceEl = document.getElementById('az-price');
  const curEl = document.getElementById('az-currency');
  const modeEl = document.getElementById('az-mode');
  const ageDaysEl = document.getElementById('az-age-days');
  state.analyzerAiResult = null;
  const geminiKey = getLocalGeminiKey();
  if (!geminiKey && !state.edgeGeminiChecked) {
    await probeGeminiEdgeAvailability();
    updateAnalyzerGeminiStatusUi();
  }

  if (geminiKey || state.edgeGeminiAvailable === true) {
    setAnalyzerPhotoStatus('Gemini AI analyzuje fotku (text + vzhled + sezóna)…');
    try {
      const vision = await callGeminiVisionForPhotos(state.analyzerPhotos, geminiKey);
      if (vision.mode && ['pc_flip', 'moto_cross', 'general'].includes(vision.mode) && modeEl) {
        modeEl.value = vision.mode;
      }
      if (Number.isFinite(Number(vision.price)) && Number(vision.price) > 0 && priceEl) {
        const rounded = String(Math.round(Number(vision.price)));
        priceEl.value = rounded;
        state.lastAutoOcrPrice = rounded;
        if (vision.currency && curEl) curEl.value = vision.currency;
      }
      if (Number.isFinite(Number(vision.listedDaysAgo)) && ageDaysEl) {
        ageDaysEl.value = mapAgeDaysToBucket(Number(vision.listedDaysAgo));
      }
      const nextText = [vision.title, vision.description].filter(Boolean).join('\n').trim();
      const hasPrice = Number.isFinite(Number(vision.price)) && Number(vision.price) > 0;
      if (nextText.length < 12 && !hasPrice) {
        throw new Error('Gemini nevrátilo dostatečný text z fotky');
      }
      if (nextText && textEl) {
        textEl.value = nextText;
        state.lastOcrText = nextText;
      }
      state.analyzerPhotoNote = vision.visualConditionNote || 'Fotka vyhodnocena přes Gemini Vision.';
      const activeMode = modeEl?.value || 'pc_flip';
      const activePrice = Number.parseFloat(priceEl?.value || '') || null;
      const sig = `${activeMode}|${activePrice}|${ageDaysEl?.value ?? ''}|${(textEl?.value || '').trim().slice(0, 200)}|${state.analyzerPhotos.length}`;
      state.analyzerAiResult = {
        sig,
        data: {
          isRedFlag: false,
          visualAssessment: 'Neuvedeno',
          verdictHint: null,
          winterPriceCzk: vision.winterPriceCzk ?? null,
          springPriceCzk: vision.springPriceCzk ?? null,
          seasonalNoteCs: vision.seasonalNoteCs ?? null,
          noteCs: vision.visualConditionNote || 'Zkontrolováno přes Gemini Vision.'
        }
      };
      setAnalyzerPhotoStatus(`✓ Gemini AI přečetlo fotku (${state.analyzerPhotos[0].width}×${state.analyzerPhotos[0].height}) — zkontroluj údaje a klikni na Analyzovat inzerát.`);
      markAnalyzerReady('✓ Údaje z fotky vyplněny přes Gemini AI — zkontroluj je a klikni na „Analyzovat inzerát“.');
      return;
    } catch (err) {
      setAnalyzerPhotoStatus(`Gemini AI Vision selhalo (${err.message}), zkouším OCR…`);
    }
  }

  try {
    setAnalyzerPhotoStatus('Spouštím vylepšené OCR (úprava kontrastu / tmavého režimu)…');
    const Tesseract = await loadTesseractGlobal();
    const recognizedChunks = [];
    const rawOcrChunks = [];
    const alnumLen = (s) => (String(s || '').match(/[a-zA-Z0-9áčďéěíňóřšťúůýžÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ]/g) || []).length;

    for (let i = 0; i < state.analyzerPhotos.length; i++) {
      const photo = state.analyzerPhotos[i];
      const candidates = [
        photo.ocrDataUrl,
        photo.ocrBottomDataUrl,
        photo.dataUrl
      ].filter((src, idx, arr) => Boolean(src) && arr.indexOf(src) === idx);

      let bestRaw = '';
      let cleanOcr = '';
      let bestScore = -1;

      for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
        const src = candidates[cIdx];
        const passLabel = cIdx === 0 ? `Čtu text z fotky ${i + 1}/${state.analyzerPhotos.length}` : `Zpřesňuji čtení (${cIdx + 1}. průchod) ${i + 1}/${state.analyzerPhotos.length}`;
        if (cIdx > 0) setAnalyzerPhotoStatus(`${passLabel}…`);
        const out = await Tesseract.recognize(src, 'ces+eng', {
          logger: (m) => {
            if (m.status === 'recognizing text' && Number.isFinite(m.progress)) {
              setAnalyzerPhotoStatus(`${passLabel}… ${Math.round(m.progress * 100)} %`);
            }
          }
        });
        const rawCandidate = String(out?.data?.text || '');
        const cleanCandidate = cleanOcrListingText(rawCandidate);
        const priceBonus = /\d[\d \t.\u00a0]{0,10}\d[ \t]*(?:Kč|Kc|CZK|€|EUR)/i.test(cleanCandidate) ? 25 : 0;
        const score = alnumLen(cleanCandidate) + priceBonus;
        if (score > bestScore) {
          bestScore = score;
          bestRaw = rawCandidate;
          cleanOcr = cleanCandidate;
        }
        // Pokud celý snímek dal rovnou bohatý text s cenou, další průchody přeskočíme
        if (cIdx === 0 && alnumLen(cleanOcr) >= 65 && priceBonus > 0) break;
      }

      if (bestRaw) rawOcrChunks.push(bestRaw);
      if (cleanOcr) recognizedChunks.push(cleanOcr);
    }

    const combinedRawOcr = rawOcrChunks.join('\n').trim();
    const ocrText = cleanOcrListingText(recognizedChunks.join('\n'));
    const first = state.analyzerPhotos[0];
    const lightHint = first.isDarkMode
      ? 'tmavý režim (adaptivní inverze + kontrast)'
      : first.avgLuma > 215
        ? 'světlý screenshot (+kontrast)'
        : 'optimalizovaný kontrast';

    if (ocrText) {
      if (textEl) {
        const currentVal = textEl.value.trim();
        const urlSlug = parseListingUrl(document.getElementById('az-url')?.value.trim() || '')?.slugTitle || '';
        const shouldReplace = !currentVal || currentVal === state.lastOcrText || (urlSlug && currentVal === urlSlug);
        textEl.value = shouldReplace ? ocrText : `${currentVal}\n${ocrText}`;
        state.lastOcrText = textEl.value.trim();
      }
      if (priceEl && (!priceEl.value.trim() || priceEl.value.trim() === state.lastAutoOcrPrice)) {
        for (const line of ocrText.split(/\r?\n/)) {
          const m = line.match(/(\d[\d \t.\u00a0]{0,12}\d|\d{3,7})[ \t.\u00a0]*(?:Kč|Kc|CZK|€|EUR)/i)
            || line.match(/(?:€|EUR)[ \t]*(\d[\d \t.,]{1,10})/i);
          if (!m) continue;
          const p = parsePriceFromText(m[0], 'CZK', getRates());
          if (Number.isFinite(p.amount) && p.amount >= 500 && p.amount <= 5000000) {
            const rounded = String(Math.round(p.amount));
            priceEl.value = rounded;
            state.lastAutoOcrPrice = rounded;
            if (p.currency && curEl) curEl.value = p.currency;
            break;
          }
        }
      }
      const dateMatch = combinedRawOcr.match(/(\d{1,2}\.\s*\d{1,2}\.\s*\d{4})/);
      if (dateMatch) {
        state.analyzerPostedDateText = dateMatch[1].replace(/\s+/g, '');
        if (ageDaysEl) ageDaysEl.value = '';
      } else if (extractRelativeAgeDaysFromOcr(ocrText) !== null) {
        if (ageDaysEl) ageDaysEl.value = '';
      } else {
        const relDays = extractRelativeAgeDaysFromOcr(combinedRawOcr);
        if (relDays !== null && ageDaysEl) {
          ageDaysEl.value = mapAgeDaysToBucket(relDays);
        }
      }
      if (modeEl) {
        if (/\b(?:ktm|sx|sxf|exc|husqvarna|gasgas|crf|yz|fantic|mth|enduro)\b/i.test(ocrText)) {
          modeEl.value = 'moto_cross';
        } else if (/\b(?:ryzen|rtx|gtx|i[3579][\s\-]?\d{4}|ddr[45]|nvme|hern[ií]\s*pc)\b/i.test(ocrText)) {
          modeEl.value = 'pc_flip';
        }
      }
      state.analyzerPhotoNote = `Text přečten přes lokální OCR (${first.width}×${first.height} px · ${lightHint}). Pro přesné čtení hůře čitelných fotek a zhodnocení stavu motorky z fotky vlož níže svůj Gemini klíč nebo nasaď Edge Function.`;
      setAnalyzerPhotoStatus(`✓ Lokální OCR hotové (${first.width}×${first.height} · ${first.isDarkMode ? 'dark mode opraven' : 'OK'})`);
      markAnalyzerReady('✓ Text z fotky přepsán do formuláře — zkontroluj údaje a klikni na „Analyzovat inzerát“.');
    } else {
      state.analyzerPhotoNote = `Fotka nahrána (${first.width}×${first.height} px · ${lightHint}), ale lokální OCR nenašlo čitelný text — pokud jde o samotnou fotku stroje, zapni Gemini AI níže nebo dopiš název a cenu ručně.`;
      setAnalyzerPhotoStatus(`Fotka nahrána (${first.width}×${first.height}) · bez čitelného textu`);
      markAnalyzerReady('Fotka připravena — dopiš název/cenu vlevo a klikni na „Analyzovat inzerát“.');
    }
  } catch (err) {
    setAnalyzerPhotoStatus(`OCR nedostupné (${err.message}). Doplň popis ručně.`);
  }
}

async function handleAnalyzerPhotoFiles(fileList) {
  const files = [...(fileList || [])].filter((f) => f && f.type && f.type.startsWith('image/'));
  if (!files.length) return;
  try {
    const processed = await Promise.all(files.slice(0, 3).map(fileToResizedPhoto));
    state.analyzerPhotos = processed;
    state.analyzerPhotoNote = '';
    renderAnalyzerPhotoThumbs();
    await analyzeAttachedPhotos();
  } catch (err) {
    setAnalyzerPhotoStatus(`Chyba načtení fotky: ${err.message}`);
  }
}

async function callGeminiAnalyzerCheck(listing, mode, evalRes, apiKey, photos = []) {
  const parts = photos.slice(0, 3).map((p) => ({
    inline_data: {
      mime_type: p.mimeType || 'image/jpeg',
      data: p.dataUrl.split(',')[1]
    }
  }));
  const ageMeta = evalRes?.listingAge;
  const ageLine = ageMeta && Number.isFinite(ageMeta.ageDays)
    ? `\nStáří inzerátu: ${ageMeta.ageText}${ageMeta.isStaleMegaRedFlag ? ' — POZOR: vychází extrémně levně, přesto visí dlouho bez kupce!' : ageMeta.isNegotiable ? ' — leží déle, lze smlouvat.' : ''}`
    : '';
  parts.push({
    text: `Jsi český expert na bazarové PC a cross/enduro motorky v ČR. Zkontroluj inzerát (text, cenu, stáří i případnou fotku) v režimu "${mode}". Zvlášť uveď reálnou prodejní cenu v zimě (XI–II) oproti jaru/sezóně (III–VI), protože u motorek i sezónního zboží se ceny mezi zimou a jarem výrazně liší. Pokud je inzerát podezřele levný a visí týdny či měsíce (skrytá vada/podvod/záloha), nastav isRedFlag: true.
Titulek: ${listing.title}
Cena: ${evalRes.buyPriceCzk ?? 'neuvedena'} Kč${ageLine}
Popis: ${(listing.description || '').slice(0, 1200)}
Dosavadní odhad: ${evalRes.recommendation || ''} · ${evalRes.summaryReason || ''}

Vrať POUZE čistý JSON:
{
  "isRedFlag": boolean,
  "visualAssessment": "Výborný / zachovalý" | "Běžné opotřebení" | "Horší vzhled / kosmetika" | "Neuvedeno",
  "verdictHint": "stručné doporučení max 40 znaků nebo null",
  "winterPriceCzk": reálná prodejní cena v zimě (XI-II) v Kč nebo null,
  "springPriceCzk": reálná prodejní cena na jaře (III-VI) v Kč nebo null,
  "seasonalNoteCs": "za kolik a proč se liší prodej v zimě vs. na jaře (max 160 znaků)",
  "noteCs": "stručná kontrola rizik, stavu z fotky a reálnosti ceny česky (max 220 znaků)"
}`
  });

  return postGeminiJson(parts, apiKey);
}

function markAnalyzerReady(statusHint = '') {
  state.analyzerDirty = true;
  state.analyzerRunSeq += 1;
  state.liveCompInFlightSeq = 0;
  state.aiInFlightSeq = 0;
  state.liveCompsNote = '';

  const textEl = document.getElementById('az-text');
  const priceEl = document.getElementById('az-price');
  const curEl = document.getElementById('az-currency');
  const modeEl = document.getElementById('az-mode');
  const resultBox = document.getElementById('az-result-box');
  const saveBtn = document.getElementById('az-save-local-btn');
  if (!resultBox) return;

  if (saveBtn) saveBtn.classList.add('hidden');
  const text = textEl?.value.trim() || '';
  const rawPrice = priceEl?.value.trim() || '';
  const currency = curEl?.value || 'CZK';
  const modeLabel = MODE_LABELS[modeEl?.value] || 'Analýza';
  const previewImg = state.analyzerPhotos[0]?.dataUrl || safeImageUrl(state.analyzerFetchedImageUrl) || null;

  if (!text && !rawPrice && !state.analyzerPhotoNote && !previewImg) {
    resultBox.innerHTML = `<div class="empty-state"><h3>Výsledek analýzy</h3><p class="muted">Vlož odkaz, fotku nebo text inzerátu vlevo a klikni na <strong>Analyzovat inzerát</strong> — pak vyhledám online ceny na Bazoši/Sbazaru, zkontroluji Gemini AI a sjedu sem k výsledku.</p></div>`;
    return;
  }

  const firstLine = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || '';
  const hintMsg = statusHint || state.analyzerPhotoNote || 'Údaje připraveny. Zkontroluj je vlevo a klikni na „Analyzovat inzerát“.';
  const summaryParts = [
    modeLabel,
    rawPrice ? `${rawPrice} ${currency}` : 'cena neuvedena',
    firstLine ? firstLine.slice(0, 56) : ''
  ].filter(Boolean);

  resultBox.innerHTML = `
    <div class="az-ready-state">
      ${previewImg ? `
        <div class="az-verdict-hero">
          <div class="az-verdict-photo"><img src="${escapeHtml(previewImg)}" alt="Náhled inzerátu" referrerpolicy="no-referrer"></div>
          <div class="az-verdict-side">
            <h3 style="margin:0">Připraveno ke spuštění analýzy</h3>
            <p class="muted small" style="margin:4px 0 8px">${escapeHtml(summaryParts.join(' · '))}</p>
            <p class="muted small" style="margin:0 0 12px">${escapeHtml(hintMsg)}</p>
            <div><button type="button" class="btn btn-primary btn-sm" id="az-inline-run-btn">Analyzovat inzerát →</button></div>
          </div>
        </div>
      ` : `
        <div class="empty-state" style="padding:18px 8px">
          <h3>Připraveno ke spuštění analýzy</h3>
          <p class="muted small">${escapeHtml(summaryParts.join(' · '))}</p>
          <p class="muted small">${escapeHtml(hintMsg)}</p>
          <button type="button" class="btn btn-primary btn-sm" id="az-inline-run-btn" style="margin-top:8px">Analyzovat inzerát →</button>
        </div>
      `}
    </div>
  `;
  document.getElementById('az-inline-run-btn')?.addEventListener('click', () => {
    runQuickAnalyzer({ withAi: true, fetchLiveComps: true, scrollToResult: true });
  });
}

function runQuickAnalyzer({
  withAi = true,
  fetchLiveComps = true,
  scrollToResult = true,
  runSeq = null
} = {}) {
  const mode = document.getElementById('az-mode').value;
  const rawPrice = document.getElementById('az-price').value.trim();
  const currency = document.getElementById('az-currency').value;
  const shippingRaw = Number.parseFloat(document.getElementById('az-shipping').value) || 0;
  const azAgeDaysRaw = document.getElementById('az-age-days')?.value ?? '';
  const text = document.getElementById('az-text').value.trim();
  const azUrlRaw = document.getElementById('az-url')?.value.trim() || '';
  const parsedUrl = azUrlRaw ? parseListingUrl(azUrlRaw) : null;
  const resultBox = document.getElementById('az-result-box');
  const saveBtn = document.getElementById('az-save-local-btn');

  if (!text) {
    saveBtn.classList.add('hidden');
    if (state.analyzerPhotoNote) {
      resultBox.innerHTML = `
        <div class="empty-state">
          <h3>Fotka připravena</h3>
          <p class="muted">${escapeHtml(state.analyzerPhotoNote)} Doplň prosím název/parametry do pole Text inzerátu vlevo a klikni znovu na <strong>Analyzovat inzerát</strong>.</p>
        </div>
      `;
    } else {
      resultBox.innerHTML = `<div class="empty-state"><h3>Výsledek analýzy</h3><p class="muted">Nejprve vlož odkaz, fotku nebo text inzerátu vlevo a pak klikni na <strong>Analyzovat inzerát</strong>.</p></div>`;
    }
    if (scrollToResult && resultBox) {
      requestAnimationFrame(() => resultBox.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
    return;
  }

  const activeSeq = runSeq ?? ++state.analyzerRunSeq;
  if (runSeq !== null && activeSeq !== state.analyzerRunSeq) {
    return;
  }
  state.analyzerDirty = false;

  if (scrollToResult && resultBox) {
    requestAnimationFrame(() => resultBox.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const title = lines[0] || parsedUrl?.slugTitle || 'Ruční analýza inzerátu';
  const description = lines.slice(1).join('\n') || text;
  const rates = getRates();

  let priceCzk = null;
  let originalAmount = null;
  if (rawPrice !== '') {
    const parsed = parsePriceFromText(`${rawPrice} ${currency}`, currency, rates);
    priceCzk = parsed.amountCzk;
    originalAmount = parsed.amount;
  }

  const explicitAgeDays = azAgeDaysRaw !== '' && Number.isFinite(Number(azAgeDaysRaw))
    ? Number(azAgeDaysRaw)
    : null;
  const manualListedAt = explicitAgeDays !== null
    ? new Date(Date.now() - explicitAgeDays * 86400000).toISOString()
    : null;

  const previewImg = state.analyzerPhotos[0]?.dataUrl || safeImageUrl(state.analyzerFetchedImageUrl) || null;
  const listing = {
    id: `manual:${activeSeq}`,
    externalId: parsedUrl?.externalId || String(activeSeq),
    source: parsedUrl?.source || 'manual',
    isManual: true,
    title,
    description,
    priceText: rawPrice ? `${rawPrice} ${currency}` : '',
    priceCzk,
    currency,
    originalAmount,
    shippingCzk: shippingRaw,
    location: parsedUrl?.sourceLabel || 'Ruční vstup / Foto',
    listedAt: manualListedAt,
    postedDateText: explicitAgeDays !== null ? '' : (state.analyzerPostedDateText || ''),
    viewsCount: state.analyzerViewsCount ?? null,
    imageUrl: previewImg,
    url: parsedUrl?.url || '#'
  };

  const liveResult = state.liveCompLastResult?.seq === activeSeq ? state.liveCompLastResult.res : null;
  const activeCompIndex = liveResult?.compIndex || state.marketComps || null;
  const activeCompPool = liveResult?.compPool || [];

  let evalRes = evaluateListing(listing, { mode, strictQueryMatch: false }, {
    rates,
    pcFlipConfig: state.watchlistsConfig?.settings?.pcFlipConfig,
    compPool: activeCompPool,
    compIndex: activeCompIndex
  });

  const aiSig = `${mode}|${priceCzk}|${azAgeDaysRaw}|${text.slice(0, 200)}|${state.analyzerPhotos.length}`;
  if (state.analyzerAiResult && state.analyzerAiResult.sig === aiSig) {
    const ai = state.analyzerAiResult.data;
    evalRes = {
      ...evalRes,
      analysisProvider: 'gemini',
      aiNote: ai.noteCs || null,
      seasonalPricing: mergeSeasonalAiEstimate(
        evalRes.seasonalPricing,
        ai.winterPriceCzk,
        ai.springPriceCzk,
        ai.seasonalNoteCs,
        evalRes.buyPriceCzk,
        'gemini'
      ),
      score: ai.isRedFlag ? Math.min(evalRes.score ?? 50, 35) : evalRes.score,
      recommendation: ai.isRedFlag ? 'Nevýhodné / Riziko' : (ai.verdictHint || evalRes.recommendation),
      visualCondition: (mode === 'moto_cross' && ai.visualAssessment && !/neuvedeno/i.test(ai.visualAssessment))
        ? `${ai.visualAssessment} (AI)`
        : evalRes.visualCondition
    };
  }

  state.lastAnalyzerResult = { listing, evalRes, mode };
  saveBtn.classList.toggle('hidden', Boolean(evalRes.filteredOut));

  const geminiKey = getLocalGeminiKey();
  const canTryAi = Boolean(geminiKey || state.edgeGeminiAvailable !== false);
  const needsAiRun = withAi && (!state.analyzerAiResult || state.analyzerAiResult.sig !== aiSig);
  const aiPending = (needsAiRun && canTryAi) || (state.aiInFlightSeq === activeSeq && (!state.analyzerAiResult || state.analyzerAiResult.sig !== aiSig));
  const needsLiveComps = fetchLiveComps && !evalRes.filteredOut && state.liveCompLastResult?.seq !== activeSeq && state.liveCompInFlightSeq !== activeSeq;
  const livePending = needsLiveComps || state.liveCompInFlightSeq === activeSeq;

  const ageMeta = evalRes.listingAge;
  const ageBanner = ageMeta && (ageMeta.note || Number.isFinite(ageMeta.ageDays))
    ? `<div class="deal-age-banner ${escapeHtml(ageMeta.badgeVariant || 'neutral')}" style="margin-top:10px"><strong>${ageMeta.isStaleMegaRedFlag ? 'Pozor na stáří inzerátu:' : ageMeta.isNegotiable ? 'Prostor pro smlouvání:' : `Stáří (${escapeHtml(ageMeta.ageText)}):`}</strong> ${escapeHtml(ageMeta.note || ageMeta.badgeText || ageMeta.ageText)}</div>`
    : '';
  const photoNoteBanner = state.analyzerPhotoNote
    ? `<div class="az-photo-note"><strong>Kontext fotky / odkazu:</strong> ${escapeHtml(state.analyzerPhotoNote)}</div>`
    : '';

  let onlineBanner = '';
  if (livePending) {
    onlineBanner = `<div class="deal-ai-note" id="az-online-pending" style="margin-top:10px"><strong>Online vyhledávání trhu:</strong> Hledám srovnatelné inzeráty online na Bazoši &amp; Sbazaru…</div>`;
  } else if (liveResult) {
    const srcText = (liveResult.sources || []).map((s) => SOURCE_LABELS[s] || s).join(' + ') || 'Bazoš + Sbazar';
    onlineBanner = liveResult.onlineCount > 0
      ? `<div class="deal-ai-note" style="margin-top:10px"><strong>Online srovnání (${escapeHtml(srcText)}):</strong> Staženo <strong>${liveResult.onlineCount}</strong> živých inzerátů pro „${escapeHtml(liveResult.queryLabel)}“ (sloučeno s ČR databází).</div>`
      : `<div class="deal-ai-note" style="margin-top:10px"><strong>Online kontrola (Bazoš + Sbazar):</strong> Žádné nové kusy navíc se teď online nenašly — porovnávám s uloženou ČR databází (vč. přepočtu starších/novějších ročníků).</div>`;
  } else if (state.liveCompsNote) {
    onlineBanner = `<div class="deal-ai-note" style="margin-top:10px"><strong>Online kontrola:</strong> ${escapeHtml(state.liveCompsNote)}</div>`;
  }

  const aiNoteBanner = evalRes.aiNote
    ? `<div class="deal-ai-note" style="margin-top:10px"><strong>Gemini AI kontrola:</strong> ${escapeHtml(evalRes.aiNote)}</div>`
    : (aiPending
      ? `<div class="deal-ai-note" id="az-ai-pending" style="margin-top:10px"><strong>Gemini AI:</strong> Prověřuji text, fotku i sezónní cenu (zima vs. jaro)…</div>`
      : (withAi && !canTryAi
        ? `<div class="deal-ai-note" id="az-ai-pending" style="margin-top:10px"><strong>Gemini AI nepřipojeno v prohlížeči:</strong> Zobrazený zimní/jarní výpočet níže vychází z ČR sezónního modelu. Pro živou AI kontrolu vlož bezplatný klíč <code>AIza…</code> vlevo nebo přidej <code>SUPABASE_ACCESS_TOKEN</code> do GitHub Secrets pro nasazení funkce <code>gemini-analyze</code>.</div>`
        : ''));

  const photoBesideVerdict = previewImg
    ? `<div class="az-verdict-photo"><img src="${escapeHtml(previewImg)}" alt="${escapeHtml(title)}" referrerpolicy="no-referrer"></div>`
    : '';

  if (evalRes.filteredOut) {
    resultBox.innerHTML = `
      ${previewImg ? `
        <div class="az-verdict-hero">
          ${photoBesideVerdict}
          <div class="az-verdict-side">
            <div class="verdict-box bad">
              <span class="verdict-label">Vyřazeno filtrem</span>
              <span class="verdict-profit">0/100</span>
            </div>
            <p style="margin:0"><strong>Důvod:</strong> ${escapeHtml(evalRes.filterReason)}</p>
          </div>
        </div>
      ` : `
        <div class="verdict-box bad">
          <span class="verdict-label">Vyřazeno filtrem</span>
          <span class="verdict-profit">0/100</span>
        </div>
        <p style="margin-top:12px"><strong>Důvod:</strong> ${escapeHtml(evalRes.filterReason)}</p>
      `}
      ${photoNoteBanner}
    `;
    return;
  }

  const scoreCls = evalRes.score >= 75 ? 'score-high' : evalRes.score >= 55 ? 'score-mid' : 'score-low';
  const aiBadge = evalRes.analysisProvider === 'gemini' ? '<span class="badge badge-ai">Gemini AI</span>' : '';
  const ageBadge = ageMeta?.badgeText
    ? `<span class="age-pill ${escapeHtml(ageMeta.badgeVariant || 'neutral')}">${escapeHtml(ageMeta.badgeText)}</span>`
    : '';

  const renderVerdictHeader = (heading, verdictHtml) => {
    const headBlock = `
      <div class="card-head-row" style="margin-bottom:4px">
        <div style="min-width:0;flex:1">
          <div class="badges-row" style="margin-bottom:6px">${aiBadge}${ageBadge}</div>
          <h3>${heading}</h3>
          <p class="muted small" style="margin:4px 0 0">${escapeHtml(evalRes.summaryReason)}</p>
        </div>
        <span class="score-pill ${scoreCls}">${evalRes.score}/100</span>
      </div>
      ${verdictHtml}
    `;
    if (previewImg) {
      return `
        <div class="az-verdict-hero">
          ${photoBesideVerdict}
          <div class="az-verdict-side">${headBlock}</div>
        </div>
      `;
    }
    return headBlock;
  };

  if (mode === 'pc_flip') {
    const recCls = evalRes.recommendation === 'Nevýhodné' || evalRes.recommendation === 'Nevýhodné / Riziko' ? 'bad' : evalRes.recommendation === 'Ověřit cenu' ? 'warn' : 'good';
    const profitLine = Number.isFinite(evalRes.quickSaleProfitCzk)
      ? `Zisk prodá se hned: ${evalRes.quickSaleProfitCzk >= 0 ? '+' : ''}${formatCzk(evalRes.quickSaleProfitCzk)}`
      : 'Doplň nákupní cenu';

    resultBox.innerHTML = `
      ${renderVerdictHeader('Verdikt pro PC Flip', `
        <div class="verdict-box ${recCls}">
          <span class="verdict-label">${escapeHtml(evalRes.recommendation)}</span>
          <span class="verdict-profit">${escapeHtml(profitLine)}</span>
        </div>
      `)}
      ${ageBanner}
      ${onlineBanner}
      ${aiNoteBanner}
      ${photoNoteBanner}
      <div style="margin-top:12px">${renderPcBreakdownHtml(evalRes)}</div>
    `;
  } else if (mode === 'moto_cross') {
    const liq = getLiquidityMeta(evalRes);
    const recCls = evalRes.isNonRunning || evalRes.recommendation === 'Předražené' || evalRes.recommendation === 'Nevýhodné / Riziko'
      ? 'bad'
      : evalRes.recommendation === 'Výhodná koupě' || evalRes.recommendation === 'Dobrá cena'
        ? 'good'
        : 'warn';
    const motoDelta = evalRes.isNonRunning
      ? `Oprava ~${formatCzk(evalRes.estimatedRepairCostCzk || 25000)}`
      : Number.isFinite(evalRes.quickSaleSavingsCzk)
        ? (evalRes.quickSaleSavingsCzk >= 0
          ? `Zisk prodá se hned: +${formatCzk(evalRes.quickSaleSavingsCzk)}`
          : `Nad „prodá se hned“ o ${formatCzk(Math.abs(evalRes.quickSaleSavingsCzk))}`)
        : '—';

    resultBox.innerHTML = `
      ${renderVerdictHeader('Verdikt pro Cross Motorku', `
        <div class="verdict-box ${recCls}">
          <span class="verdict-label">${escapeHtml(evalRes.recommendation)}</span>
          <span class="verdict-profit">${escapeHtml(motoDelta)}</span>
        </div>
      `)}
      ${ageBanner}
      ${onlineBanner}
      ${aiNoteBanner}
      ${photoNoteBanner}
      <div class="parts-table-wrap">
        <table class="parts-table">
          <tbody>
            <tr><td>Značka / Model</td><td class="num"><strong>${escapeHtml(evalRes.model || evalRes.brand || '—')}</strong></td></tr>
            <tr><td>Kubatura</td><td class="num">${evalRes.displacementCc ? `${evalRes.displacementCc} ccm` : '—'}</td></tr>
            <tr><td>Ročník</td><td class="num">${evalRes.year || '—'}</td></tr>
            <tr><td>Motohodiny</td><td class="num">${evalRes.mth ? `${evalRes.mth} mth` : 'neuvedeno'}</td></tr>
            <tr><td>Vzhledový stav</td><td class="num"><strong>${escapeHtml(evalRes.visualCondition || 'Neuvedeno')}</strong></td></tr>
            <tr><td>Technický stav</td><td class="num"><strong>${escapeHtml(evalRes.mechanicalCondition || 'Neuvedeno')}</strong></td></tr>
            <tr><td>Cena v inzerátu</td><td class="num"><strong>${formatCzk(evalRes.buyPriceCzk)}</strong></td></tr>
            <tr><td>Tržní medián ČR</td><td class="num">${formatCzk(evalRes.marketAvgCzk)}</td></tr>
            <tr><td><strong>Prodá se hned (-20 %)</strong></td><td class="num"><strong style="color:var(--highlight)">${formatCzk(evalRes.quickSalePriceCzk)}</strong></td></tr>
            ${liq ? `<tr><td>Obtížnost prodeje</td><td class="num"><strong>${escapeHtml(liq.badgeLabel)} (${escapeHtml(liq.estimatedDaysText)})</strong></td></tr>` : ''}
          </tbody>
        </table>
      </div>
      ${renderLiquidityBox(evalRes)}
      ${renderSeasonalComparisonBox(evalRes)}
      ${renderMarketCompsBox(evalRes)}
    `;
  } else {
    const liq = getLiquidityMeta(evalRes);
    const recCls = evalRes.score >= 75 ? 'good' : evalRes.score >= 55 ? 'warn' : 'bad';
    const genProfit = Number.isFinite(evalRes.quickSaleSavingsCzk)
      ? (evalRes.quickSaleSavingsCzk >= 0
        ? `Zisk prodá se hned: +${formatCzk(evalRes.quickSaleSavingsCzk)}`
        : `Nad „prodá se hned“ o ${formatCzk(Math.abs(evalRes.quickSaleSavingsCzk))}`)
      : (evalRes.quickSalePriceCzk ? `Prodá se hned: ${formatCzk(evalRes.quickSalePriceCzk)}` : '');
    resultBox.innerHTML = `
      ${renderVerdictHeader('Obecné vyhodnocení', `
        <div class="verdict-box ${recCls}">
          <span class="verdict-label">${escapeHtml(evalRes.recommendation || 'Vyhodnoceno')}</span>
          <span class="verdict-profit">${escapeHtml(genProfit)}</span>
        </div>
      `)}
      ${ageBanner}
      ${onlineBanner}
      ${aiNoteBanner}
      ${photoNoteBanner}
      <div class="parts-table-wrap">
        <table class="parts-table">
          <tbody>
            ${evalRes.subjectLabel ? `<tr><td>Rozpoznaný produkt</td><td class="num"><strong>${escapeHtml(evalRes.subjectLabel)}</strong></td></tr>` : ''}
            <tr><td>Cena v inzerátu</td><td class="num"><strong>${formatCzk(evalRes.buyPriceCzk)}</strong></td></tr>
            ${evalRes.marketMedianCzk ? `<tr><td>Tržní medián ČR</td><td class="num">${formatCzk(evalRes.marketMedianCzk)}</td></tr>` : ''}
            ${evalRes.quickSalePriceCzk ? `<tr><td><strong>Prodá se hned (-20 %)</strong></td><td class="num"><strong style="color:var(--highlight)">${formatCzk(evalRes.quickSalePriceCzk)}</strong></td></tr>` : ''}
            ${liq ? `<tr><td>Obtížnost prodeje</td><td class="num"><strong>${escapeHtml(liq.badgeLabel)} (${escapeHtml(liq.estimatedDaysText)})</strong></td></tr>` : ''}
            <tr><td>Verdikt</td><td class="num"><strong>${escapeHtml(evalRes.recommendation)}</strong></td></tr>
          </tbody>
        </table>
      </div>
      ${renderLiquidityBox(evalRes)}
      ${renderSeasonalComparisonBox(evalRes)}
      ${renderMarketCompsBox(evalRes)}
    `;
  }

  if (needsLiveComps) {
    state.liveCompInFlightSeq = activeSeq;
    fetchLiveMarketCompsForAnalyzer(listing, mode)
      .then((liveRes) => {
        if (state.analyzerRunSeq !== activeSeq) return;
        state.liveCompInFlightSeq = 0;
        if (liveRes) {
          state.liveCompLastResult = { seq: activeSeq, res: liveRes };
        } else {
          state.liveCompsNote = 'Online vyhledání nedalo dost dat — ponecháno srovnání s ČR databází.';
        }
        runQuickAnalyzer({ withAi: false, fetchLiveComps: false, scrollToResult: false, runSeq: activeSeq });
      })
      .catch(() => {
        if (state.analyzerRunSeq !== activeSeq) return;
        state.liveCompInFlightSeq = 0;
        state.liveCompsNote = 'Online dotaz na Bazoš/Sbazar vypršel — ponecháno srovnání s ČR databází.';
        runQuickAnalyzer({ withAi: false, fetchLiveComps: false, scrollToResult: false, runSeq: activeSeq });
      });
  }

  if (needsAiRun && canTryAi) {
    state.aiInFlightSeq = activeSeq;
    callGeminiAnalyzerCheck(listing, mode, evalRes, geminiKey, state.analyzerPhotos)
      .then((aiData) => {
        if (state.analyzerRunSeq !== activeSeq) return;
        state.aiInFlightSeq = 0;
        state.analyzerAiResult = { sig: aiSig, data: aiData };
        runQuickAnalyzer({ withAi: false, fetchLiveComps: false, scrollToResult: false, runSeq: activeSeq });
      })
      .catch((err) => {
        if (state.analyzerRunSeq !== activeSeq) return;
        state.aiInFlightSeq = 0;
        const pend = document.getElementById('az-ai-pending');
        if (pend) {
          pend.innerHTML = `<strong>Gemini AI:</strong> ${escapeHtml(err.message)}. Sezónní výpočet výše zůstává platný z ČR katalogu.`;
        }
      });
  }
}

// ---------- STATUS & FB LINKS TAB ----------
function renderStatusTab() {
  const st = state.status;
  const stats = st?.stats || {};
  const rates = getRates();

  const sourceCards = [
    { key: 'bazos', label: 'Bazoš.cz (PC, Motorky, Vše)' },
    { key: 'ebay', label: 'eBay Browse API (EBAY_DE)' },
    { key: 'facebook', label: 'Facebook Marketplace (Apify)' }
  ].map(({ key, label }) => {
    const src = st?.sources?.[key] || { status: 'unknown', fetched: 0 };
    const statusMap = {
      ok: 'Aktivní ✓',
      ready: 'Připraveno',
      partial: 'Částečný výsledek',
      cached_cooldown: 'Aktivní ✓ (úsporný interval)',
      skipped_no_credentials: 'Přeskočeno (chybí EBAY klíče)',
      skipped_no_token: 'Přeskočeno (chybí APIFY_TOKEN → použij odkazy níže)',
      error: 'Chyba spojení'
    };
    const extraMeta = src.lastFetchedAt ? ` · FB kontrola: ${formatRelativeTime(src.lastFetchedAt)}` : '';
    const tokenMeta = key === 'facebook' && src.tokenCount > 1
      ? ` · Rotace: ${src.tokenCount} tokeny (slot ${src.usedTokenSlot || 1}/${src.tokenCount})`
      : '';
    const warnLine = src.warnings?.[0] ? ` · ${src.warnings[0].slice(0, 70)}` : '';
    return `
      <div class="surface-card">
        <div class="kpi-label">${escapeHtml(label)}</div>
        <div class="kpi-val" style="font-size:1.05rem">${escapeHtml(statusMap[src.status] || src.status)}</div>
        <div class="kpi-sub">Staženo v běhu: ${src.fetched ?? 0} inzerátů${escapeHtml(extraMeta)}${escapeHtml(tokenMeta)}${escapeHtml(warnLine)}</div>
      </div>
    `;
  }).join('');

  const aiActive = st?.aiProvider === 'gemini' || st?.aiProvider === 'openai';
  const aiLabel = st?.aiProvider === 'gemini'
    ? 'Gemini 3.5 Flash ✓'
    : st?.aiProvider === 'openai'
      ? 'OpenAI ✓'
      : 'Čeká na první AI běh';

  document.getElementById('status-cards').innerHTML = `
    <div class="surface-card">
      <div class="kpi-label">Poslední GitHub Actions sken</div>
      <div class="kpi-val" style="font-size:1.05rem">${st?.lastRunAt ? escapeHtml(formatRelativeTime(st.lastRunAt)) : (st?.clearedAt ? 'Vyčištěno' : 'Zatím nespuštěno')}</div>
      <div class="kpi-sub">${st?.lastRunAt ? `${escapeHtml(new Date(st.lastRunAt).toLocaleString('cs-CZ'))} · ` : ''}Interval: ${st?.scanIntervalMinutes || 10} min · Doba: ${st?.durationMs ?? 0} ms</div>
    </div>
    <div class="surface-card">
      <div class="kpi-label">Statistika posledního běhu</div>
      <div class="kpi-val" style="font-size:1.05rem">${stats.newDeals ?? 0} nových · ${stats.filteredOut ?? 0} odfiltrováno</div>
      <div class="kpi-sub">Domovské PSČ: ${escapeHtml(st?.homePostalCode || '41712')} · <button type="button" class="link-inline" id="status-seen-btn">Porovnáno: ${(stats.marketCompsPoolSize ?? 0).toLocaleString('cs-CZ')} cen ↗</button></div>
    </div>
    <div class="surface-card">
      <div class="kpi-label">AI Kontrola (Gemini) &amp; Kurzy</div>
      <div class="kpi-val" style="font-size:1.05rem">${escapeHtml(aiLabel)}</div>
      <div class="kpi-sub">${aiActive ? `AI prověřeno v běhu: ${stats.aiEvaluationsUsed ?? 0}× · ` : 'Přidej GEMINI_API_KEY do Secrets · '}1€=${rates.EUR} Kč · 1$=${rates.USD} Kč</div>
    </div>
    ${sourceCards}
  `;

  const supa = st?.backup?.supabase;
  const live = state.supabaseLive;
  const supaBadge = document.getElementById('supabase-status-badge');
  const supaSummary = document.getElementById('supabase-status-summary');
  if (supaBadge && supaSummary) {
    const backedAt = live?.latestRun?.ran_at || (supa?.ok ? supa.backedUpAt : null);
    if (backedAt) {
      supaBadge.className = 'badge badge-bazos';
      supaBadge.textContent = 'Zálohováno ✓';
      const storedCount = live?.latestRun?.total_stored ?? supa?.dealsUpserted ?? 0;
      supaSummary.textContent = `Poslední záloha do Supabase (${live?.url || 'připojeno'}) proběhla ${formatRelativeTime(backedAt)} (${storedCount} nabídek).`;
    } else if (supa?.status === 'error') {
      supaBadge.className = 'badge badge-facebook';
      supaBadge.textContent = 'Chyba zálohy';
      supaSummary.textContent = `Chyba při záloze do Supabase: ${supa.error || 'zkontroluj SUPABASE_URL a SUPABASE_SERVICE_ROLE_KEY'}.`;
    } else if (live?.connected && !live?.tablesReady) {
      supaBadge.className = 'badge badge-mode';
      supaBadge.textContent = 'Napojeno · chybí tabulky';
      supaSummary.textContent = `Projekt ${live.url} je dostupný a publishable klíč funguje. Ještě spusť jednou supabase/schema.sql v SQL Editoru a vlož secret klíč (SUPABASE_SERVICE_ROLE_KEY) do GitHub Secrets.`;
    } else if (live?.tablesReady) {
      supaBadge.className = 'badge badge-bazos';
      supaBadge.textContent = 'Tabulky připravené ✓';
      supaSummary.textContent = `Tabulky v ${live.url} existují — čeká se na první zápis (ujisti se, že je v GitHub Secrets uložený SUPABASE_SERVICE_ROLE_KEY).`;
    } else {
      supaBadge.className = 'badge badge-mode';
      supaBadge.textContent = supa?.enabled ? 'Připraveno' : 'Čeká na klíč v GitHub Secrets';
      supaSummary.textContent = 'SUPABASE_URL je připraveno. Pro zálohu každých 10 minut spusť supabase/schema.sql a přidej SUPABASE_SERVICE_ROLE_KEY do GitHub Secrets.';
    }
  }

  const citySelect = document.getElementById('fb-city-select');
  if (!citySelect.options.length) {
    citySelect.innerHTML = FB_CITIES.map((c) => `<option value="${c.id}">${escapeHtml(c.label)}</option>`).join('');
  }
  citySelect.value = state.fbCity;

  const links = generateFacebookSearchLinks(state.watchlistsConfig?.watchlists || [], state.fbCity);
  const linksGrid = document.getElementById('fb-links-grid');
  if (links.length === 0) {
    linksGrid.innerHTML = `<p class="muted small">Žádný aktivní hlídací pes nemá povolený zdroj Facebook.</p>`;
  } else {
    linksGrid.innerHTML = links.map((lnk) => `
      <a href="${escapeHtml(lnk.url)}" target="_blank" rel="noopener noreferrer" class="fb-link-card">
        <div>
          <strong>${escapeHtml(lnk.query)}</strong>
          <div class="muted small">${escapeHtml(lnk.watchlistName)}</div>
        </div>
        <span class="badge badge-facebook">Otevřít FB ↗</span>
      </a>
    `).join('');
  }
}

function renderAll() {
  renderHeaderMeta();
  renderMonitorControlBar();
  renderFeed();
  renderWatchlists();
  renderStatusTab();
}

function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
  document.querySelectorAll('.nav-btn, .mnav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
  window.scrollTo({ top: 0, behavior: 'auto' });
}

async function handleToggleMonitor() {
  const nextActive = !(state.monitorPrefs?.active !== false);
  state.monitorPrefs = {
    ...(state.monitorPrefs || {}),
    active: nextActive
  };
  saveMonitorPrefs(state.monitorPrefs);
  renderMonitorControlBar();

  if (nextActive) {
    if (hasNotificationApi() && Notification.permission === 'default') {
      await requestBrowserNotifications();
    }
    await fetchInitialData();
    const token = document.getElementById('gh-token')?.value.trim();
    if (token) {
      await triggerGitHubScan();
    }
  }
}

async function handleScanNowClick() {
  const btn = document.getElementById('monitor-scan-now-btn');
  const prevText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = '↻ Kontroluji…';
  }
  try {
    state.manualFeedbackUntil = Date.now() + 15000;
    await fetchInitialData();
    const ghSaved = loadJsonStorage(GH_SETTINGS_KEY, {});
    const token = String(document.getElementById('gh-token')?.value.trim() || ghSaved.token || '').trim();
    if (token) {
      await triggerGitHubScan();
    } else {
      state.manualFeedbackUntil = Date.now() + 15000;
      setMonitorFeedback(
        '✓ Data načtena. Automat běží sám na pozadí bez klíče — pokud chceš pouštět ruční sken tlačítkem:',
        { showPatInput: false, showPatToggle: true }
      );
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevText || '↻ Zkontrolovat teď';
    }
  }
}

async function handleSaveMonitorPat() {
  const patInput = document.getElementById('monitor-pat-input');
  const token = patInput?.value.trim() || '';
  if (!token) {
    state.manualFeedbackUntil = Date.now() + 60000;
    setMonitorFeedback('Vlož prosím GitHub PAT token (Actions + Contents: Read & write).', { showPatInput: true });
    return;
  }
  state.manualFeedbackUntil = Date.now() + 30000;
  const result = await triggerGitHubScan({ tokenOverride: token, persistOnSuccess: true });
  if (result?.ok && patInput) {
    patInput.value = '';
  }
}

function buildSeenFallbackItems() {
  const map = new Map();
  const pushRow = (row) => {
    if (!row || !row.id || map.has(row.id)) return;
    map.set(row.id, row);
  };

  for (const d of [...(state.deals || []), ...(state.otherDeals || [])]) {
    const age = getDealAgeMeta(d);
    pushRow({
      id: d.id,
      title: d.title,
      priceCzk: d.evaluation?.buyPriceCzk ?? null,
      source: d.source || 'bazos',
      category: d.mode === 'moto_cross' ? 'moto' : d.mode === 'pc_flip' ? 'pc' : 'other',
      tier: d.evaluation?.isFaktCheap ? 'fakt_cheap' : d.evaluation?.isOtherCheap ? 'other_cheap' : 'checked',
      url: d.url || null,
      loc: d.location || '',
      posted: age?.postedDateText || d.postedDateText || '',
      ageDays: Number.isFinite(age?.ageDays) ? age.ageDays : null,
      rec: d.evaluation?.recommendation || '',
      redFlag: Boolean(age?.isStaleMegaRedFlag),
      negotiable: Boolean(age?.isNegotiable)
    });
  }

  const comps = state.marketComps || {};
  for (const [groupKey, cat] of [['moto', 'moto'], ['pcWhole', 'pc'], ['gpu', 'gpu'], ['monitor', 'monitor']]) {
    for (const bucket of Object.values(comps[groupKey] || {})) {
      for (const s of bucket.samples || []) {
        const sid = s.url || `${cat}:${s.title}:${s.priceCzk}`;
        pushRow({
          id: sid,
          title: s.title,
          priceCzk: s.priceCzk ?? null,
          source: s.source || 'bazos',
          category: cat,
          tier: 'market_comp',
          url: s.url || null,
          posted: s.postedDateText || ''
        });
      }
    }
  }
  return [...map.values()];
}

function getSeenTierLabel(item) {
  if (item.tier === 'fakt_cheap') return { label: 'Fakt cheap', cls: 'badge-fakt-cheap' };
  if (item.tier === 'other_cheap') return { label: 'Ostatní levná', cls: 'badge-other-cheap' };
  if (item.tier === 'filtered_out') return { label: 'Vyřazeno', cls: 'badge-paused' };
  if (item.tier === 'checked') return { label: 'Prověřeno', cls: 'badge-mode' };
  return { label: 'Tržní srovnání', cls: 'badge-mode' };
}

function renderSeenListingsModal() {
  const listEl = document.getElementById('seen-list');
  const subEl = document.getElementById('seen-modal-subtitle');
  if (!listEl) return;

  const payload = state.seenListingsData;
  const items = Array.isArray(payload?.items) ? payload.items : buildSeenFallbackItems();
  const totalPool = state.status?.stats?.marketCompsPoolSize || payload?.poolCount || items.length;
  const reported = state.status?.stats?.marketTotalReported || payload?.totalMarketReported || 0;

  const cat = state.seenCategory || 'all';
  const q = String(state.seenSearchQuery || '').trim().toLowerCase();
  const sort = state.seenSortBy || 'tier';

  const filtered = items.filter((it) => {
    if (cat === 'filtered_out' && it.tier !== 'filtered_out') return false;
    if (cat === 'gpu' && it.category !== 'gpu' && it.category !== 'monitor') return false;
    if (cat !== 'all' && cat !== 'filtered_out' && cat !== 'gpu' && it.category !== cat) return false;
    if (q) {
      const hay = `${it.title || ''} ${it.loc || ''} ${it.rec || ''} ${it.reason || ''} ${it.source || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const tierOrder = { fakt_cheap: 0, other_cheap: 1, checked: 2, market_comp: 3, filtered_out: 4 };
  filtered.sort((a, b) => {
    if (sort === 'price_asc') return (a.priceCzk ?? 9e9) - (b.priceCzk ?? 9e9);
    if (sort === 'price_desc') return (b.priceCzk ?? -1) - (a.priceCzk ?? -1);
    if (sort === 'age_desc') return (b.ageDays ?? -1) - (a.ageDays ?? -1);
    if (sort === 'age_asc') return (a.ageDays ?? 9e9) - (b.ageDays ?? 9e9);
    const td = (tierOrder[a.tier] ?? 9) - (tierOrder[b.tier] ?? 9);
    if (td !== 0) return td;
    return (a.priceCzk ?? 9e9) - (b.priceCzk ?? 9e9);
  });

  if (subEl) {
    subEl.textContent = `Zobrazeno ${filtered.length} z ${items.length} uložených položek (vzorek ${totalPool.toLocaleString('cs-CZ')} cen${reported ? ` z ${reported.toLocaleString('cs-CZ')} na trhu` : ''})`;
  }

  if (!filtered.length) {
    listEl.innerHTML = `<div class="empty-state"><h3>Žádné položky neodpovídají filtru</h3></div>`;
    return;
  }

  listEl.innerHTML = filtered.slice(0, 350).map((item) => {
    const tMeta = getSeenTierLabel(item);
    const ageLabel = Number.isFinite(item.ageDays)
      ? (item.redFlag
        ? `<span class="age-pill redflag">🚩 ${escapeHtml(formatAgeText(item.ageDays))} · prověřit</span>`
        : item.negotiable
          ? `<span class="age-pill negotiable">💬 ${escapeHtml(formatAgeText(item.ageDays))} · smlouvat</span>`
          : `<span class="age-pill">${escapeHtml(formatAgeText(item.ageDays))}</span>`)
      : (item.posted ? `<span class="age-pill">${escapeHtml(item.posted)}</span>` : '');

    return `
      <div class="seen-row">
        <div class="seen-row-main">
          <div class="seen-row-title">
            ${item.url ? `<a href="${escapeHtml(safeExternalUrl(item.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a>` : escapeHtml(item.title)}
          </div>
          <div class="seen-row-meta">
            <span class="badge badge-${escapeHtml(item.source || 'bazos')}">${escapeHtml(SOURCE_LABELS[item.source] || item.source || 'trh')}</span>
            <span class="badge ${tMeta.cls}">${escapeHtml(tMeta.label)}</span>
            ${ageLabel}
            ${item.loc ? `<span>${escapeHtml(item.loc)}</span>` : ''}
            ${item.reason ? `<span class="muted">(${escapeHtml(item.reason)})</span>` : item.rec ? `<span class="muted">· ${escapeHtml(item.rec)}</span>` : ''}
          </div>
        </div>
        <div class="seen-row-right">
          <span class="seen-row-price">${Number.isFinite(item.priceCzk) ? formatCzk(item.priceCzk) : '—'}</span>
          ${item.url ? `<a href="${escapeHtml(safeExternalUrl(item.url))}" target="_blank" rel="noopener noreferrer" class="btn btn-ghost btn-xs">Inzerát ↗</a>` : ''}
        </div>
      </div>
    `;
  }).join('') + (filtered.length > 350 ? `<p class="muted small" style="text-align:center;margin:8px 0 0">Zobrazeno prvních 350 z ${filtered.length} — zpřesni vyhledáváním nahoře.</p>` : '');
}

async function openSeenListingsModal() {
  const modal = document.getElementById('seen-modal');
  const listEl = document.getElementById('seen-list');
  const subEl = document.getElementById('seen-modal-subtitle');
  if (!modal) return;
  modal.classList.remove('hidden');

  if (!state.seenListingsData) {
    if (subEl) subEl.textContent = 'Načítám seznam všech viděných inzerátů…';
    if (listEl) listEl.innerHTML = `<div class="empty-state"><p class="muted">Načítání dat…</p></div>`;
    try {
      const res = await fetch(`./data/seen_listings.json?t=${Date.now()}`, { cache: 'no-store' });
      if (res.ok) {
        state.seenListingsData = await res.json();
      }
    } catch {
      // Záložně zobrazí data ze state.marketComps + state.deals
    }
  }
  renderSeenListingsModal();
}

function closeSeenModal() {
  document.getElementById('seen-modal')?.classList.add('hidden');
}

function handleClearAllDeals() {
  state.localDeals = [];
  saveJsonStorage(LOCAL_DEALS_KEY, []);
  state.deals = [];
  state.otherDeals = [];
  state.monitorPrefs = {
    ...(state.monitorPrefs || {}),
    clearedAfterIso: new Date().toISOString()
  };
  saveMonitorPrefs(state.monitorPrefs);
  renderAll();
}

function setupEventListeners() {
  // Tab navigation
  document.querySelectorAll('.nav-btn, .mnav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Refresh data & Monitor controls
  document.getElementById('refresh-data-btn').addEventListener('click', fetchInitialData);
  document.getElementById('monitor-toggle-btn')?.addEventListener('click', handleToggleMonitor);
  document.getElementById('monitor-scan-now-btn')?.addEventListener('click', handleScanNowClick);
  document.getElementById('monitor-pat-save-btn')?.addEventListener('click', handleSaveMonitorPat);
  document.getElementById('monitor-pat-show-btn')?.addEventListener('click', () => {
    state.manualFeedbackUntil = Date.now() + 60000;
    setMonitorFeedback('Vlož GitHub PAT (github_pat_...) pro ruční spouštění skenů z apky:', { showPatInput: true, showPatToggle: false });
    document.getElementById('monitor-pat-input')?.focus();
  });
  document.getElementById('clear-all-deals-btn')?.addEventListener('click', handleClearAllDeals);

  // Feed filters & tier switch
  document.getElementById('mode-filter-group').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mode]');
    if (!btn) return;
    state.modeFilter = btn.dataset.mode;
    document.querySelectorAll('#mode-filter-group .chip').forEach((c) => c.classList.toggle('active', c === btn));
    renderFeed();
  });

  document.getElementById('source-filter-group').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-source]');
    if (!btn) return;
    state.sourceFilter = btn.dataset.source;
    document.querySelectorAll('#source-filter-group .chip').forEach((c) => c.classList.toggle('active', c === btn));
    renderFeed();
  });

  document.getElementById('cheap-tier-group')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tier]');
    if (!btn) return;
    state.showOtherCheap = btn.dataset.tier === 'all_cheap';
    if (state.showOtherCheap) {
      state.onlyGood = false;
      const onlyGoodEl = document.getElementById('feed-only-good');
      if (onlyGoodEl) onlyGoodEl.checked = false;
    }
    renderFeed();
    renderHeaderMeta();
  });

  document.getElementById('feed-other-teaser')?.addEventListener('click', (e) => {
    if (e.target.closest('#feed-show-other-btn')) {
      state.showOtherCheap = true;
      state.onlyGood = false;
      const onlyGoodEl = document.getElementById('feed-only-good');
      if (onlyGoodEl) onlyGoodEl.checked = false;
      renderFeed();
      renderHeaderMeta();
    } else if (e.target.closest('#feed-hide-other-btn')) {
      state.showOtherCheap = false;
      renderFeed();
      renderHeaderMeta();
    }
  });

  document.getElementById('feed-search').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderFeed();
  });

  document.getElementById('feed-max-price')?.addEventListener('input', (e) => {
    const raw = String(e.target.value || '').trim();
    const num = Number.parseInt(raw, 10);
    state.maxPriceFilter = raw && Number.isFinite(num) && num > 0 ? num : '';
    renderFeed();
    renderHeaderMeta();
  });

  document.getElementById('feed-sort').addEventListener('change', (e) => {
    state.sortBy = e.target.value;
    renderFeed();
  });

  document.getElementById('moto-distance-filter')?.addEventListener('change', (e) => {
    state.motoDistanceMaxKm = e.target.value;
    renderFeed();
  });

  document.getElementById('feed-only-good').addEventListener('change', (e) => {
    state.onlyGood = e.target.checked;
    renderFeed();
  });

  const dealsGrid = document.getElementById('deals-grid');
  let holdTimer = null;
  let holdVisualTimer = null;
  let holdCard = null;
  let holdStartX = 0;
  let holdStartY = 0;
  let suppressNextClickUntil = 0;

  const cancelCardHold = () => {
    clearTimeout(holdTimer);
    clearTimeout(holdVisualTimer);
    if (holdCard) holdCard.classList.remove('is-holding');
    holdTimer = null;
    holdVisualTimer = null;
    holdCard = null;
  };

  dealsGrid.addEventListener('pointerdown', (e) => {
    if (e.button && e.button !== 0) return;
    if (e.target.closest('.deal-dismiss-btn')) return;
    const card = e.target.closest('.deal-card[data-deal-id]');
    if (!card) return;
    cancelCardHold();
    holdCard = card;
    holdStartX = e.clientX;
    holdStartY = e.clientY;
    holdVisualTimer = setTimeout(() => {
      if (holdCard) holdCard.classList.add('is-holding');
    }, 140);
    holdTimer = setTimeout(() => {
      const targetCard = holdCard;
      const dealId = targetCard?.dataset?.dealId;
      cancelCardHold();
      if (!dealId) return;
      suppressNextClickUntil = Date.now() + 700;
      try {
        navigator.vibrate?.(20);
      } catch {
        // ignore
      }
      targetCard.classList.add('is-removing');
      setTimeout(() => dismissDealById(dealId), 150);
    }, 550);
  });

  dealsGrid.addEventListener('pointermove', (e) => {
    if (!holdTimer) return;
    if (Math.hypot(e.clientX - holdStartX, e.clientY - holdStartY) > 10) {
      cancelCardHold();
    }
  });
  dealsGrid.addEventListener('pointerup', cancelCardHold);
  dealsGrid.addEventListener('pointercancel', cancelCardHold);
  dealsGrid.addEventListener('contextmenu', (e) => {
    if (Date.now() < suppressNextClickUntil || holdCard) {
      e.preventDefault();
    }
  });

  dealsGrid.addEventListener('click', (e) => {
    const dismissBtn = e.target.closest('.deal-dismiss-btn');
    if (dismissBtn) {
      e.preventDefault();
      e.stopPropagation();
      const dealId = dismissBtn.dataset.dealId;
      const card = dismissBtn.closest('.deal-card');
      if (card) {
        card.classList.add('is-removing');
        setTimeout(() => dismissDealById(dealId), 140);
      } else {
        dismissDealById(dealId);
      }
      return;
    }
    if (Date.now() < suppressNextClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.target.closest('#empty-open-analyzer-btn')) {
      switchTab('analyzer');
      return;
    }
    if (e.target.closest('#empty-open-status-btn')) {
      switchTab('status');
      return;
    }
    if (e.target.closest('#feed-empty-show-other-btn')) {
      state.showOtherCheap = true;
      state.onlyGood = false;
      const onlyGoodEl = document.getElementById('feed-only-good');
      if (onlyGoodEl) onlyGoodEl.checked = false;
      renderFeed();
      renderHeaderMeta();
      return;
    }
    const btn = e.target.closest('.open-detail-btn');
    if (btn) {
      openDealModal(btn.dataset.dealId);
      return;
    }
    if (e.target.closest('a')) return;
    const card = e.target.closest('.deal-card[data-deal-id]');
    if (card) openDealModal(card.dataset.dealId);
  });

  document.getElementById('feed-more-filters-btn')?.addEventListener('click', (e) => {
    const extra = document.getElementById('feed-extra-filters');
    if (!extra) return;
    const willShow = extra.classList.contains('hidden');
    extra.classList.toggle('hidden', !willShow);
    e.currentTarget.setAttribute('aria-expanded', String(willShow));
    e.currentTarget.textContent = willShow ? 'Filtry ▴' : 'Filtry ▾';
  });

  // Seen listings modal triggers
  document.getElementById('header-scan-meta')?.addEventListener('click', (e) => {
    if (e.target.closest('#header-seen-btn')) openSeenListingsModal();
  });
  document.getElementById('feed-kpis')?.addEventListener('click', (e) => {
    if (e.target.closest('#open-seen-listings-kpi')) openSeenListingsModal();
  });
  document.getElementById('status-cards')?.addEventListener('click', (e) => {
    if (e.target.closest('#status-seen-btn')) openSeenListingsModal();
  });
  document.getElementById('seen-cat-group')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-seen-cat]');
    if (!btn) return;
    state.seenCategory = btn.dataset.seenCat;
    document.querySelectorAll('#seen-cat-group .chip').forEach((c) => c.classList.toggle('active', c === btn));
    renderSeenListingsModal();
  });
  document.getElementById('seen-search')?.addEventListener('input', (e) => {
    state.seenSearchQuery = e.target.value;
    renderSeenListingsModal();
  });
  document.getElementById('seen-sort')?.addEventListener('change', (e) => {
    state.seenSortBy = e.target.value;
    renderSeenListingsModal();
  });
  document.getElementById('seen-modal-close-btn')?.addEventListener('click', closeSeenModal);
  document.getElementById('seen-modal-done-btn')?.addEventListener('click', closeSeenModal);
  document.getElementById('seen-modal-backdrop')?.addEventListener('click', closeSeenModal);

  // Modal close
  document.getElementById('modal-close-btn').addEventListener('click', closeModal);
  document.getElementById('modal-backdrop').addEventListener('click', closeModal);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
      closeSeenModal();
    }
  });

  // Watchlists handlers
  document.getElementById('new-watchlist-btn').addEventListener('click', () => openWatchlistEditor(null));
  document.getElementById('close-editor-btn').addEventListener('click', () => document.getElementById('watchlist-editor-card').classList.add('hidden'));
  document.getElementById('cancel-editor-btn').addEventListener('click', () => document.getElementById('watchlist-editor-card').classList.add('hidden'));
  document.getElementById('wl-mode').addEventListener('change', updateEditorModeConstraints);

  document.getElementById('watchlists-container').addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('.wl-toggle-btn');
    const editBtn = e.target.closest('.wl-edit-btn');
    const delBtn = e.target.closest('.wl-del-btn');
    const removeQueryBtn = e.target.closest('.wl-remove-query-btn');
    const removeExcludeBtn = e.target.closest('.wl-remove-exclude-btn');
    const wls = state.watchlistsConfig?.watchlists || [];

    if (toggleBtn) {
      const wl = wls.find((w) => w.id === toggleBtn.dataset.id);
      if (wl) {
        wl.enabled = wl.enabled === false;
        saveWatchlistsLocally();
        renderWatchlists();
        renderStatusTab();
        renderFeed();
        renderHeaderMeta();
      }
    } else if (editBtn) {
      const wl = wls.find((w) => w.id === editBtn.dataset.id);
      if (wl) openWatchlistEditor(wl);
    } else if (delBtn) {
      state.watchlistsConfig.watchlists = wls.filter((w) => w.id !== delBtn.dataset.id);
      saveWatchlistsLocally();
      renderWatchlists();
      renderStatusTab();
      renderFeed();
      renderHeaderMeta();
    } else if (removeQueryBtn) {
      const wl = wls.find((w) => w.id === removeQueryBtn.dataset.id);
      const qVal = removeQueryBtn.dataset.query;
      if (wl && Array.isArray(wl.queries)) {
        wl.queries = wl.queries.filter((q) => q !== qVal);
        saveWatchlistsLocally();
        renderWatchlists();
        renderStatusTab();
      }
    } else if (removeExcludeBtn) {
      const wl = wls.find((w) => w.id === removeExcludeBtn.dataset.id);
      const kwVal = removeExcludeBtn.dataset.kw;
      if (wl && Array.isArray(wl.excludeKeywords)) {
        wl.excludeKeywords = wl.excludeKeywords.filter((k) => k !== kwVal);
        saveWatchlistsLocally();
        renderWatchlists();
        renderStatusTab();
      }
    }
  });

  document.getElementById('watchlists-container').addEventListener('submit', (e) => {
    const form = e.target.closest('.wl-add-query-form');
    if (!form) return;
    e.preventDefault();
    const input = form.querySelector('.wl-new-query-input');
    const val = input?.value.trim();
    if (!val) return;
    const wl = (state.watchlistsConfig?.watchlists || []).find((w) => w.id === form.dataset.id);
    if (!wl) return;
    if (!Array.isArray(wl.queries)) wl.queries = [];
    if (!wl.queries.includes(val)) {
      wl.queries.push(val);
      saveWatchlistsLocally();
      renderWatchlists();
      renderStatusTab();
    }
  });

  document.getElementById('watchlists-container').addEventListener('change', (e) => {
    const cb = e.target.closest('.wl-quick-src');
    if (!cb) return;
    const wl = (state.watchlistsConfig?.watchlists || []).find((w) => w.id === cb.dataset.id);
    if (!wl) return;
    const src = cb.dataset.src;
    if (wl.mode === 'moto_cross' && src === 'ebay') {
      cb.checked = false;
      return;
    }
    const next = new Set(wl.sources || []);
    if (cb.checked) next.add(src);
    else next.delete(src);
    wl.sources = [...next];
    saveWatchlistsLocally();
    renderStatusTab();
  });

  document.getElementById('watchlist-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const editId = document.getElementById('wl-edit-id').value.trim();
    const mode = document.getElementById('wl-mode').value;
    const queries = document.getElementById('wl-queries').value.split(',').map((s) => s.trim()).filter(Boolean);
    const excludeKeywords = document.getElementById('wl-exclude').value.split(',').map((s) => s.trim()).filter(Boolean);
    const minPriceCzk = Number.parseInt(document.getElementById('wl-min-price').value, 10) || null;
    const maxPriceCzk = Number.parseInt(document.getElementById('wl-max-price').value, 10) || null;
    const targetPriceCzk = Number.parseInt(document.getElementById('wl-target-price').value, 10) || null;
    const notifyMinScore = Number.parseInt(document.getElementById('wl-notify-score').value, 10) || 72;

    const sources = [];
    if (document.getElementById('wl-src-bazos').checked) sources.push('bazos');
    if (mode !== 'moto_cross' && document.getElementById('wl-src-ebay').checked) sources.push('ebay');
    if (document.getElementById('wl-src-facebook').checked) sources.push('facebook');

    const bazosSubdomains = [...document.querySelectorAll('.wl-bazos-sub:checked')].map((el) => el.value);

    const payload = {
      id: editId || `${mode.replace('_', '-')}-${Date.now()}`,
      name: document.getElementById('wl-name').value.trim(),
      mode,
      enabled: true,
      sources: sources.length ? sources : ['bazos'],
      queries,
      bazosSubdomains: bazosSubdomains.length ? bazosSubdomains : [mode === 'moto_cross' ? 'motorky' : 'pc'],
      ebayMarketplace: mode === 'moto_cross' ? null : 'EBAY_DE',
      minPriceCzk,
      maxPriceCzk,
      ...(mode === 'general' && targetPriceCzk ? { targetPriceCzk } : {}),
      excludeKeywords,
      notifyMinScore
    };

    if (!state.watchlistsConfig) state.watchlistsConfig = { version: 1, settings: {}, watchlists: [] };
    const idx = state.watchlistsConfig.watchlists.findIndex((w) => w.id === editId);
    if (idx >= 0) {
      state.watchlistsConfig.watchlists[idx] = { ...state.watchlistsConfig.watchlists[idx], ...payload };
    } else {
      state.watchlistsConfig.watchlists.push(payload);
    }

    saveWatchlistsLocally();
    document.getElementById('watchlist-editor-card').classList.add('hidden');
    renderWatchlists();
    renderStatusTab();
    renderFeed();
    renderHeaderMeta();
  });

  document.getElementById('download-watchlists-btn').addEventListener('click', () => {
    const blob = new Blob([`${JSON.stringify(state.watchlistsConfig, null, 2)}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'watchlists.json';
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById('copy-watchlists-btn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(`${JSON.stringify(state.watchlistsConfig, null, 2)}\n`);
      const st = document.getElementById('gh-sync-status');
      st.className = 'status-msg small';
      st.textContent = 'JSON zkopírován do schránky.';
    } catch {
      // ignore
    }
  });

  // Restore saved GitHub settings
  const ghSaved = loadJsonStorage(GH_SETTINGS_KEY, {});
  document.getElementById('gh-repo').value = ghSaved.repo || inferRepoFromLocation();
  document.getElementById('gh-branch').value = ghSaved.branch || 'main';
  document.getElementById('gh-token').value = ghSaved.token || '';
  document.getElementById('gh-save-btn').addEventListener('click', saveWatchlistsToGitHub);
  document.getElementById('gh-trigger-scan-btn').addEventListener('click', () => triggerGitHubScan({ persistOnSuccess: true }));

  // Quick Analyzer (URL + Foto + Text + Gemini)
  document.getElementById('az-run-btn').addEventListener('click', () => runQuickAnalyzer({ withAi: true, fetchLiveComps: true, scrollToResult: true }));
  document.getElementById('az-text').addEventListener('input', () => markAnalyzerReady());
  document.getElementById('az-mode').addEventListener('change', () => markAnalyzerReady());
  document.getElementById('az-price').addEventListener('input', () => markAnalyzerReady());
  document.getElementById('az-currency').addEventListener('change', () => markAnalyzerReady());
  document.getElementById('az-shipping').addEventListener('input', () => markAnalyzerReady());
  document.getElementById('az-age-days')?.addEventListener('change', () => markAnalyzerReady());

  let azUrlDebounce = null;
  let azJustPasted = false;
  document.getElementById('az-fetch-url-btn')?.addEventListener('click', () => {
    clearTimeout(azUrlDebounce);
    handleAnalyzeUrl({ tryRemoteFetch: true });
  });
  const azUrlEl = document.getElementById('az-url');
  if (azUrlEl) {
    azUrlEl.addEventListener('paste', () => {
      azJustPasted = true;
      clearTimeout(azUrlDebounce);
      azUrlDebounce = setTimeout(() => {
        azJustPasted = false;
        handleAnalyzeUrl({ tryRemoteFetch: true });
      }, 40);
    });
    azUrlEl.addEventListener('input', () => {
      handleAnalyzeUrl({ tryRemoteFetch: false });
      if (azJustPasted) return;
      clearTimeout(azUrlDebounce);
      const raw = azUrlEl.value.trim();
      const parsed = parseListingUrl(raw);
      if (parsed && (parsed.externalId || (/^https?:\/\//i.test(raw) && raw.length > 18)) && parsed.url !== state.lastAutoFetchedUrl) {
        azUrlDebounce = setTimeout(() => handleAnalyzeUrl({ tryRemoteFetch: true }), 450);
      }
    });
    azUrlEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        azJustPasted = false;
        clearTimeout(azUrlDebounce);
        handleAnalyzeUrl({ tryRemoteFetch: true });
      }
    });
  }

  const dropzone = document.getElementById('az-photo-dropzone');
  const photoInput = document.getElementById('az-photo-input');
  if (dropzone && photoInput) {
    dropzone.addEventListener('click', () => photoInput.click());
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        photoInput.click();
      }
    });
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer?.files?.length) handleAnalyzerPhotoFiles(e.dataTransfer.files);
    });
    photoInput.addEventListener('change', (e) => {
      if (e.target.files?.length) handleAnalyzerPhotoFiles(e.target.files);
      photoInput.value = '';
    });
  }

  document.getElementById('az-rescan-photo-btn')?.addEventListener('click', analyzeAttachedPhotos);
  document.getElementById('az-clear-photo-btn')?.addEventListener('click', () => {
    state.analyzerPhotos = [];
    state.analyzerPhotoNote = '';
    state.analyzerAiResult = null;
    renderAnalyzerPhotoThumbs();
    markAnalyzerReady();
  });

  document.addEventListener('paste', (e) => {
    if (state.activeTab !== 'analyzer') return;
    const items = [...(e.clipboardData?.items || [])];
    const imageFiles = items
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter(Boolean);
    if (imageFiles.length) {
      e.preventDefault();
      handleAnalyzerPhotoFiles(imageFiles);
    }
  });

  const updateGeminiUi = () => {
    updateAnalyzerGeminiStatusUi();
  };

  const azGeminiEl = document.getElementById('az-gemini-key');
  const azGeminiStatusEl = document.getElementById('az-gemini-status');
  if (azGeminiEl) {
    try {
      const savedKey = localStorage.getItem(GEMINI_KEY_STORAGE) || '';
      azGeminiEl.value = savedKey;
      updateGeminiUi();
    } catch {
      // ignore
    }
  }
  const azSaveGeminiBtn = document.getElementById('az-save-gemini-btn');
  azSaveGeminiBtn?.addEventListener('click', async () => {
    const val = azGeminiEl?.value.trim() || '';
    try {
      if (val) localStorage.setItem(GEMINI_KEY_STORAGE, val);
      else localStorage.removeItem(GEMINI_KEY_STORAGE);
      state.analyzerAiResult = null;
      state.deadGeminiModels.clear();
      state.activeGeminiModel = null;
      updateGeminiUi();

      if (val) {
        azSaveGeminiBtn.disabled = true;
        azSaveGeminiBtn.textContent = 'Ověřuji…';
        if (azGeminiStatusEl) azGeminiStatusEl.textContent = 'Ověřuji Gemini API klíč…';
        try {
          await postGeminiJson([{ text: 'Vrať pouze čistý JSON {"ok":true}' }], val);
          updateGeminiUi();
          if (azGeminiStatusEl) {
            azGeminiStatusEl.textContent = `✓ Klíč ověřen a aktivní (${state.activeGeminiModel || 'Gemini'}). Nyní klikni na „Analyzovat inzerát“.`;
          }
        } catch (err) {
          if (azGeminiStatusEl) {
            azGeminiStatusEl.textContent = `✗ Ověření klíče selhalo: ${err.message}`;
          }
          const pill = document.getElementById('az-gemini-pill');
          if (pill) {
            pill.textContent = 'Chyba klíče';
            pill.className = 'badge badge-mode';
          }
        } finally {
          azSaveGeminiBtn.disabled = false;
          azSaveGeminiBtn.textContent = 'Uložit & ověřit';
        }
      } else {
        await probeGeminiEdgeAvailability();
        updateGeminiUi();
        if (azGeminiStatusEl) {
          azGeminiStatusEl.textContent = state.edgeGeminiAvailable
            ? 'Lokální klíč odstraněn — používá se automatické napojení přes Supabase.'
            : 'Klíč odstraněn — Supabase funkce „gemini-analyze“ není nasazená (404). Funguje lokální OCR & online srovnání z Bazoše/Sbazaru.';
        }
      }
    } catch {
      if (azSaveGeminiBtn) {
        azSaveGeminiBtn.disabled = false;
        azSaveGeminiBtn.textContent = 'Uložit & ověřit';
      }
    }
  });

  document.getElementById('az-clear-btn').addEventListener('click', () => {
    if (azUrlEl) azUrlEl.value = '';
    document.getElementById('az-open-url-btn')?.classList.add('hidden');
    setAnalyzerUrlStatus('');
    state.analyzerPhotos = [];
    state.analyzerPhotoNote = '';
    state.analyzerFetchedImageUrl = null;
    state.analyzerPostedDateText = '';
    state.analyzerViewsCount = null;
    state.analyzerAiResult = null;
    state.liveCompLastResult = null;
    renderAnalyzerPhotoThumbs();
    document.getElementById('az-text').value = '';
    document.getElementById('az-price').value = '';
    document.getElementById('az-shipping').value = '';
    const ageSel = document.getElementById('az-age-days');
    if (ageSel) ageSel.value = '';
    markAnalyzerReady();
  });

  document.getElementById('az-save-local-btn').addEventListener('click', () => {
    if (!state.lastAnalyzerResult || state.lastAnalyzerResult.evalRes.filteredOut) return;
    const { listing, evalRes, mode } = state.lastAnalyzerResult;
    const savedThumb = state.analyzerPhotos[0]?.thumbDataUrl || safeImageUrl(listing.imageUrl) || null;
    const savedDeal = {
      ...listing,
      imageUrl: savedThumb,
      mode,
      watchlistName: 'Rychlý analyzátor',
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      evaluation: {
        ...evalRes,
        analysisProvider: evalRes.analysisProvider || (state.analyzerPhotos.length ? 'pwa-photo-ocr' : 'pwa-offline')
      }
    };
    state.localDeals.unshift(savedDeal);
    saveJsonStorage(LOCAL_DEALS_KEY, state.localDeals.slice(0, 40));
    renderFeed();
    switchTab('feed');
  });

  // FB City selector
  document.getElementById('fb-city-select').addEventListener('change', (e) => {
    state.fbCity = e.target.value;
    renderStatusTab();
  });

  // Offline indicator
  const updateOnlineState = () => {
    document.getElementById('offline-indicator').classList.toggle('hidden', navigator.onLine);
  };
  window.addEventListener('online', updateOnlineState);
  window.addEventListener('offline', updateOnlineState);
  updateOnlineState();

  // PWA install prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    document.getElementById('install-pwa-btn').classList.remove('hidden');
  });

  document.getElementById('install-pwa-btn').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    document.getElementById('install-pwa-btn').classList.add('hidden');
  });
}

function isIosDevice() {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isStandalonePwa() {
  return window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
}

function hasNotificationApi() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

function getNotificationPermission() {
  return hasNotificationApi() ? Notification.permission : 'unsupported';
}

function generateNtfyTopic() {
  const rand = Math.random().toString(36).slice(2, 10);
  return `dealradar-cz-${rand}`;
}

function loadNotifyPrefs() {
  const defaults = {
    enabled: false,
    minScore: 72,
    dismissedBanner: false,
    ntfyTopic: '',
    notifiedIds: [],
  };
  try {
    const raw = localStorage.getItem(NOTIFY_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const merged = { ...defaults, ...parsed };
      if (!merged.ntfyTopic) {
        merged.ntfyTopic = generateNtfyTopic();
        localStorage.setItem(NOTIFY_PREFS_KEY, JSON.stringify(merged));
      }
      return merged;
    }
  } catch {
    // ignore storage errors
  }
  defaults.ntfyTopic = generateNtfyTopic();
  try {
    localStorage.setItem(NOTIFY_PREFS_KEY, JSON.stringify(defaults));
  } catch {
    // ignore storage errors
  }
  return defaults;
}

function saveNotifyPrefs(prefs) {
  try {
    localStorage.setItem(NOTIFY_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

async function showSystemNotification(title, options = {}) {
  if (!hasNotificationApi() || Notification.permission !== 'granted') return false;
  const payload = {
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    ...options,
  };
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, payload);
        return true;
      }
    }
    const notif = new Notification(title, payload);
    notif.onclick = () => {
      window.focus();
      if (payload.data?.url) window.open(payload.data.url, '_blank', 'noopener');
      notif.close();
    };
    return true;
  } catch {
    return false;
  }
}

function openNotifyModal() {
  updateNotificationUi();
  const modal = document.getElementById('notify-modal');
  if (modal) modal.classList.remove('hidden');
}

function closeNotifyModal() {
  const modal = document.getElementById('notify-modal');
  if (modal) modal.classList.add('hidden');
}

function updateNotificationUi() {
  const prefs = loadNotifyPrefs();
  const perm = getNotificationPermission();
  const ios = isIosDevice();
  const standalone = isStandalonePwa();
  const active = Boolean(prefs.enabled && perm === 'granted');

  const navBtn = document.getElementById('notify-nav-btn');
  if (navBtn) {
    navBtn.classList.toggle('btn-notify-on', active);
    navBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (active) {
      navBtn.textContent = '● Oznámení zapnuta';
    } else if (perm === 'denied') {
      navBtn.textContent = '○ Oznámení blokována';
    } else {
      navBtn.textContent = 'Oznámení';
    }
  }

  const banner = document.getElementById('notify-prompt-banner');
  if (banner) {
    const shouldHide = Boolean(prefs.dismissedBanner || active);
    banner.classList.toggle('hidden', shouldHide);

    const textContainer = document.getElementById('notify-banner-text');
    const enableBtn = document.getElementById('notify-banner-enable-btn');

    if (ios && !standalone) {
      if (textContainer) {
        textContainer.innerHTML = '<strong>Zapni si oznámení na iPhonu (iOS)</strong> — v Safari klepni na <em>Sdílet → Přidat na plochu</em>, otevři apku z plochy a povol oznámení.';
      }
      if (enableBtn) enableBtn.textContent = 'Nastavit pro iOS';
    } else if (perm === 'denied') {
      if (textContainer) {
        textContainer.innerHTML = '<strong>Oznámení v prohlížeči jsou zablokovaná</strong> — povol je v nastavení iOS/prohlížeče, nebo nastav push přes ntfy.';
      }
      if (enableBtn) enableBtn.textContent = 'Otevřít návod';
    } else {
      if (textContainer) {
        textContainer.innerHTML = '<strong>Chceš dostávat upozornění na top nabídky?</strong> Zapni oznámení v apce nebo okamžitý push na iPhone přes ntfy.';
      }
      if (enableBtn) enableBtn.textContent = 'Zapnout oznámení';
    }
  }

  const statusBox = document.getElementById('notify-modal-status');
  if (statusBox) {
    if (ios && !standalone) {
      statusBox.innerHTML = '<strong>Režim: iOS Safari (v prohlížeči)</strong><br>Apple povoluje webová oznámení na iPhonu až po přidání na plochu: klepni v Safari na <strong>Sdílet (□↑) → Přidat na plochu</strong> a otevři apku z plochy. Pro okamžitý push i při zavřené apce můžeš rovnou použít <strong>ntfy</strong> níže.';
    } else if (!hasNotificationApi()) {
      statusBox.innerHTML = '<strong>Webová oznámení nejsou v tomto prohlížeči podporována.</strong><br>Pro push na mobil i při zavřené apce využij <strong>ntfy</strong> níže.';
    } else if (active) {
      statusBox.innerHTML = `<strong>● Oznámení v apce jsou aktivní</strong>${ios ? ' (iOS apka na ploše)' : ''}. Sledujeme nabídky se skóre ≥ ${prefs.minScore}.`;
    } else if (perm === 'denied') {
      statusBox.innerHTML = '<strong>Oznámení jsou v prohlížeči nebo iOS zablokovaná.</strong><br>Povol je v Nastavení systému / webu, nebo použij spolehlivý push na pozadí přes <strong>ntfy</strong> níže.';
    } else {
      const lead = ios && standalone
        ? 'iOS apka je spuštěna z plochy a připravena na oznámení.'
        : 'Oznámení jsou připravena k zapnutí.';
      statusBox.innerHTML = `<strong>${lead}</strong><br>Klepni níže na <em>Povolit oznámení v apce</em> a potvrď systémový dialog.`;
    }
  }

  const modalEnableBtn = document.getElementById('notify-modal-enable-btn');
  if (modalEnableBtn) {
    if (active) {
      modalEnableBtn.textContent = '● Oznámení aktivní';
      modalEnableBtn.disabled = true;
    } else if (ios && !standalone && !hasNotificationApi()) {
      modalEnableBtn.textContent = 'Nejprve přidej apku na plochu v Safari';
      modalEnableBtn.disabled = true;
    } else {
      modalEnableBtn.textContent = 'Povolit oznámení v apce';
      modalEnableBtn.disabled = false;
    }
  }

  const modalTestBtn = document.getElementById('notify-modal-test-btn');
  if (modalTestBtn) {
    modalTestBtn.disabled = perm !== 'granted';
  }

  const minScoreInput = document.getElementById('notify-min-score');
  if (minScoreInput && document.activeElement !== minScoreInput) {
    minScoreInput.value = String(prefs.minScore ?? 72);
  }

  const topicInput = document.getElementById('notify-ntfy-topic');
  if (topicInput && document.activeElement !== topicInput) {
    topicInput.value = prefs.ntfyTopic || '';
  }

  const openNtfyLink = document.getElementById('notify-open-ntfy-link');
  if (openNtfyLink) {
    const cleanTopic = encodeURIComponent((prefs.ntfyTopic || '').trim());
    openNtfyLink.href = `ntfy://ntfy.sh/${cleanTopic}`;
  }
}

async function requestBrowserNotifications() {
  if (!hasNotificationApi()) {
    openNotifyModal();
    return;
  }
  if (Notification.permission === 'denied') {
    updateNotificationUi();
    openNotifyModal();
    return;
  }
  try {
    const result = Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
    if (result === 'granted') {
      const prefs = loadNotifyPrefs();
      prefs.enabled = true;
      prefs.initialized = true;
      prefs.dismissedBanner = true;
      const existingIds = (state.deals || []).map((d) => d.id).filter(Boolean);
      prefs.notifiedIds = Array.from(new Set([...(prefs.notifiedIds || []), ...existingIds])).slice(-300);
      saveNotifyPrefs(prefs);
      updateNotificationUi();
      await showSystemNotification('DealRadar CZ: Oznámení aktivní 🔔', {
        body: `Budeme hlásit nové výhodné nabídky každých 10 min (skóre ≥ ${prefs.minScore}).`,
        tag: 'dealradar-welcome',
        data: { url: './' },
      });
    } else {
      updateNotificationUi();
      openNotifyModal();
    }
  } catch {
    updateNotificationUi();
    openNotifyModal();
  }
}

async function checkNewDealsAndNotify(dealsList) {
  const prefs = loadNotifyPrefs();
  if (!prefs.enabled || getNotificationPermission() !== 'granted') return;
  const list = Array.isArray(dealsList) ? dealsList : [];
  const seen = new Set(prefs.notifiedIds || []);

  if (!prefs.initialized && seen.size === 0 && list.length > 2) {
    prefs.initialized = true;
    prefs.notifiedIds = list.map((d) => d.id).filter(Boolean).slice(-300);
    saveNotifyPrefs(prefs);
    return;
  }
  prefs.initialized = true;

  const getScore = (d) => Number(d?.evaluation?.score ?? d?.score ?? 0);
  const getPrice = (d) => d?.evaluation?.buyPriceCzk ?? d?.priceCzk ?? null;
  const minScore = Number(prefs.minScore || 70);

  const freshDeals = list
    .filter((d) => d && d.id && !seen.has(d.id) && getScore(d) >= minScore)
    .sort((a, b) => getScore(b) - getScore(a));

  for (const d of list) {
    if (d?.id) seen.add(d.id);
  }
  prefs.notifiedIds = Array.from(seen).slice(-300);
  saveNotifyPrefs(prefs);

  if (freshDeals.length === 0) return;

  if (freshDeals.length === 1) {
    const deal = freshDeals[0];
    const p = getPrice(deal);
    const priceText = Number.isFinite(p) ? `${Math.round(p).toLocaleString('cs-CZ')} Kč` : '';
    await showSystemNotification(`🔥 ${deal.title || 'Nová výhodná nabídka'}`, {
      body: `Skóre ${Math.round(getScore(deal))}/100${priceText ? ` • ${priceText}` : ''}`,
      tag: `deal-${deal.id}`,
      data: { url: deal.url || './' },
    });
  } else {
    const top = freshDeals[0];
    await showSystemNotification(`🔥 ${freshDeals.length} nových fakt cheap nabídek`, {
      body: `Top: ${top.title} (skóre ${Math.round(getScore(top))}/100)`,
      tag: 'dealradar-batch',
      data: { url: './' },
    });
  }
}

function setupNotificationFeature() {
  document.getElementById('notify-nav-btn')?.addEventListener('click', openNotifyModal);

  document.getElementById('notify-banner-enable-btn')?.addEventListener('click', () => {
    if ((isIosDevice() && !isStandalonePwa()) || !hasNotificationApi() || Notification.permission === 'denied') {
      openNotifyModal();
    } else {
      requestBrowserNotifications();
    }
  });

  document.getElementById('notify-banner-guide-btn')?.addEventListener('click', openNotifyModal);

  document.getElementById('notify-banner-dismiss-btn')?.addEventListener('click', () => {
    const prefs = loadNotifyPrefs();
    prefs.dismissedBanner = true;
    saveNotifyPrefs(prefs);
    updateNotificationUi();
  });

  document.getElementById('notify-modal-backdrop')?.addEventListener('click', closeNotifyModal);
  document.getElementById('notify-modal-close-btn')?.addEventListener('click', closeNotifyModal);
  document.getElementById('notify-modal-done-btn')?.addEventListener('click', closeNotifyModal);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeNotifyModal();
  });

  document.getElementById('notify-modal-enable-btn')?.addEventListener('click', () => {
    requestBrowserNotifications();
  });

  document.getElementById('notify-modal-test-btn')?.addEventListener('click', async () => {
    const sent = await showSystemNotification('DealRadar CZ: Testovací oznámení ✅', {
      body: 'Oznámení fungují! Nové top nabídky se ti zobrazí přesně takhle.',
      tag: 'dealradar-test',
      data: { url: './' },
    });
    if (!sent) openNotifyModal();
  });

  document.getElementById('notify-min-score')?.addEventListener('change', (e) => {
    const val = Math.min(100, Math.max(0, Number(e.target.value) || 72));
    e.target.value = String(val);
    const prefs = loadNotifyPrefs();
    prefs.minScore = val;
    saveNotifyPrefs(prefs);
    updateNotificationUi();
  });

  document.getElementById('notify-ntfy-topic')?.addEventListener('input', (e) => {
    const topic = String(e.target.value || '').trim().replace(/\s+/g, '-');
    const prefs = loadNotifyPrefs();
    prefs.ntfyTopic = topic;
    saveNotifyPrefs(prefs);
    const openNtfyLink = document.getElementById('notify-open-ntfy-link');
    if (openNtfyLink) openNtfyLink.href = `ntfy://ntfy.sh/${encodeURIComponent(topic)}`;
  });

  document.getElementById('notify-copy-topic-btn')?.addEventListener('click', async (e) => {
    const prefs = loadNotifyPrefs();
    const topic = (prefs.ntfyTopic || '').trim();
    if (!topic) return;
    try {
      await navigator.clipboard.writeText(topic);
      const btn = e.currentTarget;
      const prev = btn.textContent;
      btn.textContent = '✅ Zkopírováno';
      setTimeout(() => { btn.textContent = prev; }, 2000);
    } catch {
      // Fallback: vyber input pro ruční zkopírování
      const input = document.getElementById('notify-ntfy-topic');
      input?.select();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      renderHeaderMeta();
      renderMonitorControlBar();
      if (state.monitorPrefs?.active !== false && navigator.onLine) {
        fetchInitialData();
      }
    }
  });

  setInterval(async () => {
    if (state.monitorPrefs?.active !== false && !document.hidden && navigator.onLine) {
      await fetchInitialData();
      const ghSaved = loadJsonStorage(GH_SETTINGS_KEY, {});
      const hasPat = Boolean(document.getElementById('gh-token')?.value.trim() || ghSaved.token);
      const lastIso = getEffectiveLastRunIso();
      const ageMin = lastIso ? (Date.now() - new Date(lastIso).getTime()) / 60000 : 999;
      const running = state.ghLiveRun?.status === 'queued' || state.ghLiveRun?.status === 'in_progress';
      if (hasPat && ageMin >= 11 && !running) {
        triggerGitHubScan({ silent: true });
      }
    }
  }, 10 * 60 * 1000);

  setInterval(() => {
    if (!document.hidden) {
      renderHeaderMeta();
      renderMonitorControlBar();
    }
  }, 15 * 1000);

  updateNotificationUi();
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
      // Service worker registrace selhala (např. file://)
    });
  }
}

function initIntroSplash() {
  const splash = document.getElementById('intro-splash');
  if (!splash) return;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  let dismissed = false;

  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    splash.classList.add('intro-splash--done');
    document.body.classList.add('app-ready');
    setTimeout(() => {
      splash.remove();
    }, 650);
  };

  splash.addEventListener('click', dismiss);
  setTimeout(dismiss, reducedMotion ? 160 : 1280);
}

initIntroSplash();
setupEventListeners();
setupNotificationFeature();
registerServiceWorker();
fetchInitialData();
