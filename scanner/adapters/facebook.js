import { DEFAULT_RATES, parsePriceFromText } from '../../docs/shared/currency.js';
import { buildFacebookMarketplaceUrl } from '../../docs/shared/fbLinks.js';

const DEFAULT_ACTOR_ID = 'apify~facebook-marketplace-scraper';

export class FacebookMarketplaceAdapter {
  constructor(options = {}) {
    this.fetch = options.fetch || globalThis.fetch;
    this.token = options.token ?? process.env.APIFY_TOKEN ?? '';
    this.actorId = options.actorId ?? process.env.APIFY_ACTOR_ID ?? DEFAULT_ACTOR_ID;
    this.city = options.city || 'prague';
  }

  hasCredentials() {
    return Boolean(this.token);
  }

  normalizeApifyItem(raw, rates = DEFAULT_RATES) {
    const title = raw.marketplace_listing_title || raw.title || raw.name || '';
    const description = raw.redacted_description?.text || raw.description || raw.subtitle || '';
    const url = raw.listingUrl || raw.url || (raw.id ? `https://www.facebook.com/marketplace/item/${raw.id}/` : '');
    const externalId = String(raw.id || url.match(/\/item\/(\d+)/)?.[1] || `${title.slice(0, 24)}-${url.length}`);

    let priceCzk = null;
    let currency = 'CZK';
    let priceText = '';

    if (raw.listing_price?.amount !== undefined) {
      const amount = Number.parseFloat(raw.listing_price.amount);
      currency = raw.listing_price.currency || 'CZK';
      priceText = raw.listing_price.formatted_amount || `${amount} ${currency}`;
      priceCzk = parsePriceFromText(`${amount} ${currency}`, currency, rates).amountCzk;
    } else if (raw.price !== undefined) {
      priceText = String(raw.price);
      const parsed = parsePriceFromText(priceText, 'CZK', rates);
      priceCzk = parsed.amountCzk;
      currency = parsed.currency;
    }

    const location =
      raw.location?.reverse_geocode?.city_page?.display_name ||
      raw.location?.reverse_geocode?.city ||
      (typeof raw.location === 'string' ? raw.location : '') ||
      'ČR';

    const imageUrl = raw.primary_listing_photo?.image?.uri || raw.imageUrl || raw.images?.[0] || null;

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
      postedDateText: raw.creation_time ? new Date(raw.creation_time * 1000).toISOString().slice(0, 10) : '',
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
    const endpoint = `https://api.apify.com/v2/actors/${encodeURIComponent(this.actorId)}/run-sync-get-dataset-items?token=${encodeURIComponent(this.token)}`;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 14_000);
      const res = await this.fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startUrls: prefilledUrls.map((url) => ({ url })),
          resultsLimit: 20
        })
      });
      clearTimeout(timer);

      if (!res.ok) {
        throw new Error(`Apify HTTP ${res.status}`);
      }
      const dataset = await res.json();
      const rows = Array.isArray(dataset) ? dataset : [];
      const collected = new Map();
      for (const row of rows) {
        const normalized = this.normalizeApifyItem(row, rates);
        if (normalized.title && !collected.has(normalized.id)) {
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
