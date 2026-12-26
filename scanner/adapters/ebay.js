import { convertToCzk, DEFAULT_RATES } from '../../docs/shared/currency.js';

const EBAY_OAUTH_URL = 'https://api.ebay.com/identity/v1/oauth2/token';
const EBAY_BROWSE_SEARCH_URL = 'https://api.ebay.com/buy/browse/v1/item_summary/search';

const MARKETPLACE_CURRENCY = {
  EBAY_DE: 'EUR',
  EBAY_AT: 'EUR',
  EBAY_FR: 'EUR',
  EBAY_IT: 'EUR',
  EBAY_ES: 'EUR',
  EBAY_GB: 'GBP',
  EBAY_US: 'USD'
};

export class EbayAdapter {
  constructor(options = {}) {
    this.fetch = options.fetch || globalThis.fetch;
    this.clientId = options.clientId ?? process.env.EBAY_CLIENT_ID ?? '';
    this.clientSecret = options.clientSecret ?? process.env.EBAY_CLIENT_SECRET ?? '';
    this.oauthUrl = options.oauthUrl || EBAY_OAUTH_URL;
    this.searchUrl = options.searchUrl || EBAY_BROWSE_SEARCH_URL;
    this._token = null;
    this._tokenExpiresAt = 0;
  }

  hasCredentials() {
    return Boolean(this.clientId && this.clientSecret);
  }

  async fetchWithTimeout(url, init = {}, timeoutMs = 10_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await this.fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async getAccessToken() {
    if (this._token && Date.now() < this._tokenExpiresAt - 30_000) {
      return this._token;
    }
    const basicAuth = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      scope: 'https://api.ebay.com/oauth/api_scope'
    });

    const res = await this.fetchWithTimeout(this.oauthUrl, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: body.toString()
    });

    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`eBay OAuth HTTP ${res.status}: ${txt.slice(0, 160)}`);
    }

    const data = await res.json();
    this._token = data.access_token;
    this._tokenExpiresAt = Date.now() + (Number(data.expires_in) || 7200) * 1000;
    return this._token;
  }

  normalizeItem(raw, marketplace, rates) {
    const itemPrice = Number.parseFloat(raw.price?.value ?? '');
    const itemCurrency = raw.price?.currency || MARKETPLACE_CURRENCY[marketplace] || 'EUR';
    const shippingOpt = Array.isArray(raw.shippingOptions) ? raw.shippingOptions[0] : null;
    const shipVal = Number.parseFloat(shippingOpt?.shippingCost?.value ?? '0');
    const shipCur = shippingOpt?.shippingCost?.currency || itemCurrency;

    const baseCzk = Number.isFinite(itemPrice) ? convertToCzk(itemPrice, itemCurrency, rates) : null;
    const shippingCzk = Number.isFinite(shipVal) && shipVal > 0 ? convertToCzk(shipVal, shipCur, rates) : 0;
    const totalPriceCzk = baseCzk !== null ? baseCzk + shippingCzk : null;

    const itemId = raw.itemId || raw.legacyItemId || raw.itemWebUrl;
    const locationParts = [raw.itemLocation?.city, raw.itemLocation?.country].filter(Boolean);

    return {
      id: `ebay:${itemId}`,
      externalId: String(itemId),
      source: 'ebay',
      marketplace,
      title: raw.title || '',
      description: [
        raw.shortDescription || '',
        raw.condition ? `Stav: ${raw.condition}` : '',
        raw.seller?.username ? `Prodejce: ${raw.seller.username} (${raw.seller.feedbackPercentage ?? '?'}%)` : ''
      ].filter(Boolean).join('\n'),
      url: raw.itemWebUrl || '',
      priceText: Number.isFinite(itemPrice) ? `${itemPrice} ${itemCurrency}` : '',
      priceCzk: baseCzk,
      shippingCzk,
      totalBuyCzk: totalPriceCzk,
      currency: itemCurrency,
      originalAmount: Number.isFinite(itemPrice) ? itemPrice : null,
      originalShippingAmount: Number.isFinite(shipVal) ? shipVal : 0,
      location: locationParts.join(', ') || marketplace.replace('EBAY_', ''),
      listedAt: raw.itemCreationDate || null,
      postedDateText: raw.itemCreationDate ? raw.itemCreationDate.slice(0, 10) : '',
      imageUrl: raw.thumbnailImages?.[0]?.imageUrl || raw.image?.imageUrl || null,
      buyingOptions: raw.buyingOptions || []
    };
  }

  async searchWatchlist(watchlist, context = {}) {
    // Bezpečnostní pojistka: Cross motorky nikdy neprohledávají eBay
    if (watchlist.mode === 'moto_cross') {
      return {
        source: 'ebay',
        status: 'blocked_by_mode',
        items: [],
        warnings: ['Režim moto_cross má eBay natvrdo zakázán.']
      };
    }

    if (!this.hasCredentials()) {
      return {
        source: 'ebay',
        status: 'skipped_no_credentials',
        items: [],
        warnings: []
      };
    }

    const rates = context.rates || DEFAULT_RATES;
    const marketplace = watchlist.ebayMarketplace || 'EBAY_DE';
    const targetCur = MARKETPLACE_CURRENCY[marketplace] || 'EUR';
    const curRate = rates[targetCur] || DEFAULT_RATES[targetCur] || 25.2;
    const queries = Array.isArray(watchlist.queries) && watchlist.queries.length ? watchlist.queries : [];

    const collected = new Map();
    const warnings = [];

    let token;
    try {
      token = await this.getAccessToken();
    } catch (err) {
      return {
        source: 'ebay',
        status: 'error',
        items: [],
        warnings: [err.message]
      };
    }

    for (const query of queries) {
      const params = new URLSearchParams({
        q: query,
        limit: '25',
        sort: 'newlyListed'
      });

      if (Array.isArray(watchlist.ebayCategoryIds) && watchlist.ebayCategoryIds.length) {
        params.set('category_ids', watchlist.ebayCategoryIds.join(','));
      }

      const filters = [];
      if (watchlist.minPriceCzk || watchlist.maxPriceCzk) {
        const minForeign = watchlist.minPriceCzk ? Math.floor(watchlist.minPriceCzk / curRate) : '';
        const maxForeign = watchlist.maxPriceCzk ? Math.ceil(watchlist.maxPriceCzk / curRate) : '';
        filters.push(`price:[${minForeign}..${maxForeign}]`);
        filters.push(`priceCurrency:${targetCur}`);
      }
      if (filters.length) {
        params.set('filter', filters.join(','));
      }

      try {
        const res = await this.fetchWithTimeout(`${this.searchUrl}?${params.toString()}`, {
          headers: {
            Authorization: `Bearer ${token}`,
            'X-EBAY-C-MARKETPLACE-ID': marketplace,
            'Accept-Language': marketplace === 'EBAY_DE' ? 'de-DE' : 'en-US'
          }
        });
        if (!res.ok) {
          throw new Error(`eBay Browse HTTP ${res.status}`);
        }
        const json = await res.json();
        const summaries = Array.isArray(json.itemSummaries) ? json.itemSummaries : [];
        for (const raw of summaries) {
          const normalized = this.normalizeItem(raw, marketplace, rates);
          if (!collected.has(normalized.id)) {
            collected.set(normalized.id, normalized);
          }
        }
      } catch (err) {
        warnings.push(`eBay (${marketplace}, "${query}"): ${err.message}`);
      }
    }

    return {
      source: 'ebay',
      status: warnings.length && collected.size === 0 ? 'error' : warnings.length ? 'partial' : 'ok',
      items: [...collected.values()],
      warnings
    };
  }
}
