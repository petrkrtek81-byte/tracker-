/**
 * Lehký zero-dependency Supabase PostgREST klient pro automatické zálohy
 * výsledků, historie kontrol a konfigurace z GitHub Actions každých 10 minut.
 */

export class SupabaseBackupClient {
  constructor(options = {}) {
    this.fetch = options.fetch || globalThis.fetch;
    this.url = String(options.url ?? process.env.SUPABASE_URL ?? '').replace(/\/+$/, '');
    this.apiKey = String(
      options.apiKey ??
      process.env.SUPABASE_SERVICE_ROLE_KEY ??
      process.env.SUPABASE_SECRET_KEY ??
      process.env.SUPABASE_KEY ??
      ''
    ).trim();
  }

  hasCredentials() {
    return Boolean(this.url && this.apiKey && /^https?:\/\//.test(this.url));
  }

  async request(path, init = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const headers = {
        apikey: this.apiKey,
        'Content-Type': 'application/json',
        ...(init.headers || {})
      };
      if (!this.apiKey.startsWith('sb_')) {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }

      const res = await this.fetch(`${this.url}/rest/v1/${path}`, {
        ...init,
        signal: controller.signal,
        headers
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Supabase HTTP ${res.status}: ${body.slice(0, 180)}`);
      }
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    } finally {
      clearTimeout(timer);
    }
  }

  async backupScanSnapshot({ watchlists = [], deals = [], statusOutput = {}, marketCompsSummary = {} }) {
    if (!this.hasCredentials()) {
      return {
        enabled: false,
        ok: false,
        status: 'not_configured',
        backedUpAt: null,
        dealsUpserted: 0,
        error: null
      };
    }

    const backedUpAt = new Date().toISOString();
    try {
      // 1) Watchlists
      if (watchlists.length > 0) {
        const wlRows = watchlists.map((w) => ({
          id: w.id,
          name: w.name || w.id,
          mode: w.mode || 'general',
          enabled: w.enabled !== false,
          config: w,
          updated_at: backedUpAt
        }));
        await this.request('dealradar_watchlists?on_conflict=id', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(wlRows)
        });
      }

      // 2) Výhodné nabídky
      if (deals.length > 0) {
        const dealRows = deals.map((d) => ({
          id: d.id,
          external_id: d.externalId || null,
          source: d.source || 'bazos',
          watchlist_id: d.watchlistId || null,
          watchlist_name: d.watchlistName || null,
          mode: d.mode || 'general',
          title: d.title || '',
          price_czk: Number.isFinite(d.evaluation?.buyPriceCzk) ? Math.round(d.evaluation.buyPriceCzk) : null,
          quick_sale_price_czk: Number.isFinite(d.evaluation?.quickSalePriceCzk) ? Math.round(d.evaluation.quickSalePriceCzk) : null,
          score: Number.isFinite(d.evaluation?.score) ? Math.round(d.evaluation.score) : null,
          location: d.location || null,
          postal_code: d.postalCode || null,
          distance_km: Number.isFinite(d.distanceKm) ? Math.round(d.distanceKm) : null,
          url: d.url || null,
          evaluation: d.evaluation || {},
          raw: {
            description: d.description || '',
            imageUrl: d.imageUrl || null,
            postedDateText: d.postedDateText || '',
            priceText: d.priceText || ''
          },
          first_seen_at: d.firstSeenAt || backedUpAt,
          last_seen_at: d.lastSeenAt || backedUpAt,
          notified_at: d.notifiedAt || null,
          is_active: true
        }));
        await this.request('dealradar_deals?on_conflict=id', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(dealRows)
        });
      }

      // 3) Tržní benchmarky
      await this.request('dealradar_market_comps?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify([{
          id: 'latest',
          updated_at: backedUpAt,
          pool_count: marketCompsSummary.poolCount || 0,
          total_market_reported: marketCompsSummary.totalMarketReported || 0,
          summary: marketCompsSummary
        }])
      });

      // 4) Záznam o běhu kontroly
      const stats = statusOutput.stats || {};
      await this.request('dealradar_scan_runs', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify([{
          ran_at: statusOutput.lastRunAt || backedUpAt,
          duration_ms: statusOutput.durationMs || 0,
          trigger: statusOutput.trigger || 'local',
          raw_fetched: stats.rawFetched || 0,
          filtered_out: stats.filteredOut || 0,
          filtered_not_cheap: stats.filteredNotCheap || 0,
          new_deals: stats.newDeals || 0,
          total_stored: stats.totalStored || deals.length,
          notified: stats.notified || 0,
          market_comps_pool_size: stats.marketCompsPoolSize || 0,
          market_total_reported: stats.marketTotalReported || 0,
          status: statusOutput
        }])
      });

      return {
        enabled: true,
        ok: true,
        status: 'ok',
        backedUpAt,
        dealsUpserted: deals.length,
        error: null
      };
    } catch (err) {
      return {
        enabled: true,
        ok: false,
        status: 'error',
        backedUpAt: null,
        dealsUpserted: 0,
        error: err.message
      };
    }
  }
}
