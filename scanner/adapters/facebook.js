import { DEFAULT_RATES, convertToCzk, parsePriceFromText } from '../../docs/shared/currency.js';
import { buildFacebookMarketplaceUrl } from '../../docs/shared/fbLinks.js';

const DEFAULT_ACTOR_ID = 'apify~facebook-marketplace-scraper';

export class FacebookMarketplaceAdapter {
  constructor(options = {}) {
    this.fetch = options.fetch || globalThis.fetch;
    this.token = options.token ?? process.env.APIFY_TOKEN ?? '';
    this.actorId = options.actorId ?? process.env.APIFY_ACTOR_ID ?? DEFAULT_ACTOR_ID;
    this.city = options.city || 'prague';
    this.timeoutMs = options.timeoutMs ?? 55_000;
    this.resultsLimit = options.resultsLimit ?? 8;
  }

  hasCredentials() {
    return Boolean(this.token);
  }

  normalizeApifyItem(raw, rates = DEFAULT_RATES) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.is_sold === true || raw.is_live === false) return null;

    const title = String(raw.marketplace_listing_title || raw.custom_title || raw.title || raw.name || '').trim();
    const description = String(raw.redacted_description?.text || raw.description || raw.subtitle || '').trim();
    const url = raw.listingUrl || raw.share_uri || raw.url || (raw.id ? `https://www.facebook.com/marketplace/item/${raw.id}/` : '');
    const externalId = String(raw.id || url.match(/\/item\/(\d+)/)?.[1] || `${title.slice(0, 24)}-${url.length}`);

    let priceCzk = null;
    let currency = 'CZK';
    let priceText = '';

    if (raw.listing_price?.amount !== undefined && raw.listing_price?.amount !== null && raw.listing_price?.amount !== '') {
      const amount = Number.parseFloat(String(raw.listing_price.amount).replace(/,/g, '.'));
      currency = raw.listing_price.currency || 'CZK';
      priceText = raw.listing_price.formatted_amount || raw.formatted_price || `${amount} ${currency}`;
      priceCzk = Number.isFinite(amount)
        ? convertToCzk(amount, currency, rates)
        : parsePriceFromText(priceText, currency, rates).amountCzk;
    } else if (raw.formatted_price || raw.price !== undefined) {
      priceText = String(raw.formatted_price || raw.price);
      const parsed = parsePriceFromText(priceText, 'CZK', rates);
      priceCzk = parsed.amountCzk;
      currency = parsed.currency;
    }

    const location =
      raw.location_text ||
      raw.location?.reverse_geocode?.city_page?.display_name ||
      raw.location?.reverse_geocode?.city ||
      raw.location?.city ||
      (typeof raw.location === 'string' ? raw.location : '') ||
      'ČR';

    const imageUrl =
      raw.primary_listing_photo?.image?.uri ||
      raw.primary_listing_photo?.photo_image_url ||
      raw.listing_photos?.[0]?.image?.uri ||
      raw.imageUrl ||
      (typeof raw.images?.[0] === 'string' ? raw.images[0] : raw.images?.[0]?.url) ||
      null;

    let postedDateText = '';
    if (raw.creation_time) {
      if (typeof raw.creation_time === 'number' || /^\d+$/.test(String(raw.creation_time))) {
        const num = Number(raw.creation_time);
        const ms = num > 1e12 ? num : num * 1000;
        const d = new Date(ms);
        if (Number.isFinite(d.getTime())) postedDateText = d.toISOString().slice(0, 10);
      } else {
        const d = new Date(raw.creation_time);
        if (Number.isFinite(d.getTime())) postedDateText = d.toISOString().slice(0, 10);
      }
    }

    return {
      id: `facebook:${externalId}`,
      externalId,
      source: 'facebook',
      title,
      description,
      url,
      priceText,
      priceCzk,
      currency,
      originalAmount: priceCzk,
      location,
      postedDateText,
      imageUrl
    };
  }

  async searchWatchlist(watchlist, context = {}) {
    const city = context.city || this.city || 'prague';
    const queries = Array.isArray(watchlist.queries) && watchlist.queries.length ? watchlist.queries : [];
    const prefilledUrls = queries.map((q) =>
      buildFacebookMarketplaceUrl(q, {
        city,
        minPriceCzk: watchlist.minPriceCzk,
        maxPriceCzk: watchlist.maxPriceCzk
      })
    );

    if (!this.hasCredentials()) {
      return {
        source: 'facebook',
        status: 'skipped_no_token',
        items: [],
        prefilledUrls,
        warnings: []
      };
    }

    if (prefilledUrls.length === 0) {
      return {
        source: 'facebook',
        status: 'ok',
        items: [],
        prefilledUrls: [],
        warnings: []
      };
    }

    const rates = context.rates || DEFAULT_RATES;
    const resultsLimit = Number(context.resultsLimit ?? this.resultsLimit ?? 8);
    const apifyTimeoutSec = Math.max(20, Math.min(120, Math.floor((this.timeoutMs - 5000) / 1000)));
    const endpoint = `https://api.apify.com/v2/actors/${encodeURIComponent(this.actorId)}/run-sync-get-dataset-items?token=${encodeURIComponent(this.token)}&timeout=${apifyTimeoutSec}`;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      let res;
      try {
        res = await this.fetch(endpoint, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            startUrls: prefilledUrls.map((url) => ({ url })),
            resultsLimit
          })
        });
      } finally {
        clearTimeout(timer);
      }

      if (!res.ok) {
        let errDetail = '';
        try {
          const bodyText = typeof res.text === 'function' ? await res.text() : '';
          errDetail = bodyText ? ` (${bodyText.slice(0, 140).replace(/\s+/g, ' ')})` : '';
        } catch {
          // ignore
        }
        throw new Error(`Apify HTTP ${res.status}${errDetail}`);
      }
      const dataset = await res.json();
      const rows = Array.isArray(dataset) ? dataset : [];
      const collected = new Map();
      for (const row of rows) {
        const normalized = this.normalizeApifyItem(row, rates);
        if (normalized && normalized.title && !collected.has(normalized.id)) {
          collected.set(normalized.id, normalized);
        }
      }

      return {
        source: 'facebook',
        status: 'ok',
        items: [...collected.values()],
        prefilledUrls,
        warnings: []
      };
    } catch (err) {
      return {
        source: 'facebook',
        status: 'error',
        items: [],
        prefilledUrls,
        warnings: [`Facebook/Apify: ${err.message}`]
      };
    }
  }
}
