import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

async function exists(relPath) {
  await access(resolve(ROOT, relPath));
}

describe('PWA, GitHub Pages & Config Integrity', () => {
  it('má všechny povinné soubory pro GitHub Pages a GitHub Actions', async () => {
    const required = [
      'docs/.nojekyll',
      'docs/index.html',
      'docs/styles.css',
      'docs/app.js',
      'docs/sw.js',
      'docs/manifest.json',
      'docs/icons/icon.svg',
      'docs/icons/icon-192.png',
      'docs/icons/icon-512.png',
      'docs/icons/apple-touch-icon.png',
      'docs/shared/czGeo.js',
      'docs/shared/listingAge.js',
      'docs/shared/urlParser.js',
      'docs/data/deals.json',
      'docs/data/status.json',
      'docs/data/watchlists.json',
      'config/watchlists.json',
      'supabase/schema.sql',
      'supabase/functions/fetch-listing/index.ts',
      'supabase/functions/gemini-analyze/index.ts',
      'scanner/storage/supabase.js',
      '.github/workflows/scan.yml',
      '.github/workflows/deploy-supabase.yml',
      '.github/workflows/test.yml',
      'README.md'
    ];
    for (const file of required) {
      await exists(file);
    }
  });

  it('všechny ikony v manifest.json a soubory v sw.js APP_SHELL_ASSETS existují v docs/', async () => {
    const manifest = JSON.parse(await readFile(resolve(ROOT, 'docs/manifest.json'), 'utf8'));
    assert.equal(manifest.start_url, './');
    for (const icon of manifest.icons) {
      await exists(`docs/${icon.src.replace(/^\.\//, '')}`);
    }

    const swText = await readFile(resolve(ROOT, 'docs/sw.js'), 'utf8');
    const match = swText.match(/APP_SHELL_ASSETS\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(match, 'APP_SHELL_ASSETS nenalezeno v sw.js');
    const entries = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    for (const entry of entries) {
      if (entry === './') continue;
      await exists(`docs/${entry.replace(/^\.\//, '')}`);
    }
  });

  it('config/watchlists.json je synchronizován do docs/data/watchlists.json, ctí PSČ 41712, ČR moto a bez eBay', async () => {
    const cfg = JSON.parse(await readFile(resolve(ROOT, 'config/watchlists.json'), 'utf8'));
    const docsCfg = JSON.parse(await readFile(resolve(ROOT, 'docs/data/watchlists.json'), 'utf8'));
    assert.deepEqual(cfg, docsCfg);

    assert.equal(cfg.settings.homePostalCode, '41712');
    assert.equal(cfg.settings.scanIntervalMinutes, 10);
    assert.equal(cfg.settings.onlyFaktCheap, true);

    const moto = cfg.watchlists.find((w) => w.mode === 'moto_cross');
    assert.ok(moto, 'Chybí přednastavený režim moto_cross');
    assert.equal(moto.sources.includes('ebay'), false);
    assert.equal(moto.sources.includes('facebook'), true);
    assert.equal(moto.countryFilter, 'CZ');
    assert.equal(moto.onlyCheap, true);
    assert.equal(moto.maxPriceCzk, 100000);

    const pc = cfg.watchlists.find((w) => w.mode === 'pc_flip');
    assert.ok(pc);
    assert.equal(pc.onlyCheap, true);
    assert.equal(pc.sources.includes('facebook'), false);

    const general = cfg.watchlists.find((w) => w.mode === 'general');
    assert.ok(general);
    assert.equal(general.enabled, false);
  });

  it('scan.yml běží každých 10 minut a předává Supabase secrets', async () => {
    const yml = await readFile(resolve(ROOT, '.github/workflows/scan.yml'), 'utf8');
    assert.match(yml, /(?:6,16,26,36,46,56|\*\/10) \* \* \* \*/);
    assert.match(yml, /SUPABASE_URL/);
    assert.match(yml, /SUPABASE_SERVICE_ROLE_KEY/);
  });

  it('PWA obsahuje kompletní podporu oznámení pro iOS, ovládací lištu hlídání, filtr vzdálenosti a Supabase stav', async () => {
    const [sw, html, css, app] = await Promise.all([
      readFile(resolve(ROOT, 'docs/sw.js'), 'utf8'),
      readFile(resolve(ROOT, 'docs/index.html'), 'utf8'),
      readFile(resolve(ROOT, 'docs/styles.css'), 'utf8'),
      readFile(resolve(ROOT, 'docs/app.js'), 'utf8'),
    ]);

    assert.match(sw, /addEventListener\(\s*'notificationclick'/);
    assert.match(sw, /event\.notification\.close\(\)/);
    assert.match(sw, /clients\.openWindow/);

    for (const id of [
      'notify-nav-btn',
      'notify-prompt-banner',
      'notify-banner-enable-btn',
      'notify-banner-guide-btn',
      'notify-banner-dismiss-btn',
      'notify-modal',
      'notify-modal-status',
      'notify-modal-enable-btn',
      'notify-modal-test-btn',
      'notify-min-score',
      'notify-ntfy-topic',
      'notify-copy-topic-btn',
      'notify-open-ntfy-link',
      'monitor-control-bar',
      'monitor-state-badge',
      'monitor-last-check-text',
      'monitor-next-check-text',
      'monitor-backup-text',
      'monitor-toggle-btn',
      'monitor-scan-now-btn',
      'monitor-feedback-row',
      'monitor-pat-input',
      'clear-all-deals-btn',
      'feed-max-price',
      'moto-distance-filter',
      'supabase-status-card',
      'supabase-status-summary',
      'supabase-status-badge',
      'az-url',
      'az-fetch-url-btn',
      'az-photo-dropzone',
      'az-photo-input',
      'az-gemini-key',
      'az-gemini-pill',
      'az-age-days',
      'cheap-tier-group',
      'tier-fakt-cheap-btn',
      'tier-other-cheap-btn',
      'feed-other-teaser',
      'seen-modal',
      'seen-cat-group',
      'seen-search',
      'seen-sort',
      'seen-list',
      'intro-splash',
    ]) {
      assert.ok(html.includes(`id="${id}"`), `Chybí element #${id} v docs/index.html`);
    }

    assert.match(html, /maximum-scale=1\.0,\s*user-scalable=no/);
    assert.match(css, /\.notify-banner\b/);
    assert.match(css, /\.btn-notify-on\b/);
    assert.match(css, /\.monitor-bar\b/);
    assert.match(css, /\.intro-splash\b/);
    assert.match(css, /\.az-photo-dropzone\b/);
    assert.match(css, /\.deal-hero\b/);
    assert.match(css, /\.deal-photo-wrap\b/);
    assert.match(css, /\.deal-age-banner\b/);
    assert.match(css, /\.seen-row\b/);
    assert.match(css, /\.seasonal-box\b/);

    for (const symbol of [
      'NOTIFY_PREFS_KEY',
      'MONITOR_PREFS_KEY',
      'isIosDevice',
      'isStandalonePwa',
      'showSystemNotification',
      'requestBrowserNotifications',
      'checkNewDealsAndNotify',
      'setupNotificationFeature',
      'renderMonitorControlBar',
      'handleToggleMonitor',
      'handleClearAllDeals',
      'handleAnalyzeUrl',
      'handleAnalyzerPhotoFiles',
      'safeImageUrl',
      'renderDealPhotoInner',
      'getDealAgeMeta',
      'passesWatchlistAndFeedLimits',
      'openSeenListingsModal',
      'renderSeenListingsModal',
      'callGeminiAnalyzerCheck',
      'probeGeminiEdgeAvailability',
      'renderSeasonalComparisonBox',
      'mergeSeasonalAiEstimate',
      'probeGitHubLiveRun',
      'initIntroSplash',
      'cleanOcrListingText',
      'extractListingFromJinaText',
      'extractListingFromSbazarApi',
      'fetchListingViaBrowserCors',
      'fetchLiveMarketCompsForAnalyzer',
      'findLocalCachedListingByUrl',
      'evaluateSaleDifficulty',
      'renderLiquidityBox',
      'normalizeOcrCanvasFromSource',
      'markAnalyzerReady',
      'parseBazosSearchHtml',
      'parseSbazarSearchResponse',
    ]) {
      assert.ok(app.includes(symbol), `Chybí symbol ${symbol} v docs/app.js`);
    }

    assert.equal(app.includes('Čistý zisk za běžnou cenu'), false);
    assert.equal(app.includes('(trh ${'), false);
  });
});
