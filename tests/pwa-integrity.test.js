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
      'docs/data/deals.json',
      'docs/data/status.json',
      'docs/data/watchlists.json',
      'config/watchlists.json',
      '.github/workflows/scan.yml',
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

  it('config/watchlists.json je synchronizován do docs/data/watchlists.json a moto_cross neobsahuje ebay', async () => {
    const cfg = JSON.parse(await readFile(resolve(ROOT, 'config/watchlists.json'), 'utf8'));
    const docsCfg = JSON.parse(await readFile(resolve(ROOT, 'docs/data/watchlists.json'), 'utf8'));
    assert.deepEqual(cfg, docsCfg);

    const moto = cfg.watchlists.find((w) => w.mode === 'moto_cross');
    assert.ok(moto, 'Chybí přednastavený režim moto_cross');
    assert.equal(moto.sources.includes('ebay'), false);
    assert.ok(cfg.watchlists.some((w) => w.mode === 'pc_flip'));
    assert.ok(cfg.watchlists.some((w) => w.mode === 'general'));
  });

  it('PWA obsahuje kompletní podporu oznámení pro iOS (banner, modal, SW notificationclick)', async () => {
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
    ]) {
      assert.ok(html.includes(`id="${id}"`), `Chybí element #${id} v docs/index.html`);
    }

    assert.match(css, /\.notify-banner\b/);
    assert.match(css, /\.btn-notify-on\b/);

    for (const symbol of [
      'NOTIFY_PREFS_KEY',
      'isIosDevice',
      'isStandalonePwa',
      'showSystemNotification',
      'requestBrowserNotifications',
      'checkNewDealsAndNotify',
      'setupNotificationFeature',
    ]) {
      assert.ok(app.includes(symbol), `Chybí symbol ${symbol} v docs/app.js`);
    }
  });
});
