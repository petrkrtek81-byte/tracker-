import { DEFAULT_RATES, convertToCzk, parsePriceFromText } from '../../docs/shared/currency.js';
import { buildFacebookMarketplaceUrl } from '../../docs/shared/fbLinks.js';
import { isWtbListing, normalizeText } from '../../docs/shared/filters.js';

const DEFAULT_ACTOR_ID = 'apify~facebook-marketplace-scraper';

export function parseApifyTokens(...inputs) {
  const flat = [];
  const pushItem = (val) => {
    if (Array.isArray(val)) {
      for (const x of val) pushItem(x);
      return;
    }
    if (typeof val !== 'string') return;
    for (const part of val.split(/[\s,;]+/)) {
      const clean = part.trim();
      if (clean && !flat.includes(clean)) flat.push(clean);
    }
  };
  for (const inp of inputs) pushItem(inp);
  return flat;
}

export class FacebookMarketplaceAdapter {
  constructor(options = {}) {
    this.fetch = options.fetch || globalThis.fetch;
    const hasExplicitTokens = options.token !== undefined || options.tokens !== undefined;
    this.tokens = hasExplicitTokens
      ? parseApifyTokens(options.tokens, options.token)
      : parseApifyTokens(process.env.APIFY_TOKENS, process.env.APIFY_TOKEN);
    const total = this.tokens.length;
    const startIdx = Math.max(0, Number.parseInt(options.tokenStartIndex ?? 0, 10) || 0);
    this.tokenIndex = total > 0 ? (startIdx % total) : 0;
    this.token = this.tokens[this.tokenIndex] || '';
    this.nextTokenIndex = total > 0 ? ((this.tokenIndex + 1) % total) : 0;
    this.exhaustedSlots = new Set();
    this.actorId = String(options.actorId || process.env.APIFY_ACTOR_ID || DEFAULT_ACTOR_ID).trim() || DEFAULT_ACTOR_ID;
    this.city = options.city || 'prague';
    this.timeoutMs = options.timeoutMs ?? 65_000;
    this.resultsLimit = options.resultsLimit ?? 4;
    this.includeListingDetails = options.includeListingDetails ?? true;
    this.maxDetailFetchesPerRun = options.maxDetailFetchesPerRun ?? 6;
    this.daysSinceListed = options.daysSinceListed ?? 7;
  }

  hasCredentials() {
    return this.tokens.length > 0;
  }

  getTokenRotationMeta() {
    return {
      totalTokens: this.tokens.length,
      usedSlot: this.tokens.length > 0 ? (this.tokenIndex + 1) : 0,
      nextTokenIndex: this.nextTokenIndex,
      exhaustedSlots: [...this.exhaustedSlots].map((i) => i + 1)
    };
  }

  normalizeApifyItem(raw, rates = DEFAULT_RATES) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.is_sold === true || raw.isSold === true || raw.is_live === false || raw.isLive === false) return null;

    const title = String(raw.listingTitle || raw.marketplace_listing_title || raw.custom_title || raw.title || raw.name || '').trim();
    const description = String(
      (typeof raw.description === 'string' ? raw.description : raw.description?.text) ||
      raw.redacted_description?.text ||
      raw.subtitle ||
      ''
    ).trim();
    const url = raw.itemUrl || raw.listingUrl || raw.share_uri || raw.url || (raw.id ? `https://www.facebook.com/marketplace/item/${raw.id}/` : '');
    const externalId = String(raw.id || url.match(/\/item\/(\d+)/)?.[1] || `${title.slice(0, 24)}-${url.length}`);

    let priceCzk = null;
    let currency = 'CZK';
    let priceText = '';

    const priceObj = raw.listing_price || raw.listingPrice;
    if (priceObj?.amount !== undefined && priceObj?.amount !== null && priceObj?.amount !== '') {
      const amount = Number.parseFloat(String(priceObj.amount).replace(/,/g, '.'));
      currency = priceObj.currency || 'CZK';
      priceText = priceObj.formatted_amount || raw.formatted_price || `${amount} ${currency}`;
      priceCzk = Number.isFinite(amount)
        ? convertToCzk(amount, currency, rates)
        : parsePriceFromText(priceText, currency, rates).amountCzk;
    } else if (raw.priceAmount !== undefined && raw.priceAmount !== null) {
      const amount = Number(raw.priceAmount);
      priceText = `${amount} CZK`;
      priceCzk = Number.isFinite(amount) ? convertToCzk(amount, 'CZK', rates) : null;
    } else if (raw.formatted_price || raw.price !== undefined) {
      priceText = String(raw.formatted_price || raw.price);
      const parsed = parsePriceFromText(priceText, 'CZK', rates);
      priceCzk = parsed.amountCzk;
      currency = parsed.currency;
    }

    const baseLocation =
      raw.locationText?.text ||
      (typeof raw.locationText === 'string' ? raw.locationText : '') ||
      raw.location_text ||
      raw.city ||
      raw.location?.reverse_geocode?.city_page?.display_name ||
      raw.location?.reverse_geocode?.city ||
      raw.location?.city ||
      (typeof raw.location === 'string' ? raw.location : '') ||
      'ČR';
    const postalTrimmed = raw.location?.reverse_geocode_detailed?.postal_code_trimmed || '';
    const location = postalTrimmed && !String(baseLocation).includes(postalTrimmed)
      ? `${baseLocation}, ${postalTrimmed}`
      : baseLocation;

    const imageUrl =
      raw.primary_listing_photo?.image?.uri ||
      raw.primary_listing_photo?.photo_image_url ||
      raw.primaryListingPhoto?.image?.uri ||
      raw.primaryListingPhoto?.photo_image_url ||
      raw.listingPhotos?.[0]?.image?.uri ||
      raw.listing_photos?.[0]?.image?.uri ||
      raw.imageUrl ||
      (typeof raw.images?.[0] === 'string' ? raw.images[0] : raw.images?.[0]?.url) ||
      null;

    let postedDateText = '';
    let listedAt = null;
    const rawTime = raw.timestamp || raw.creationTime || raw.creation_time;
    if (rawTime) {
      if (typeof rawTime === 'number' || /^\d+$/.test(String(rawTime))) {
        const num = Number(rawTime);
        const ms = num > 1e12 ? num : num * 1000;
        const d = new Date(ms);
        if (Number.isFinite(d.getTime())) {
          listedAt = d.toISOString();
          postedDateText = listedAt.slice(0, 10);
        }
      } else {
        const d = new Date(rawTime);
        if (Number.isFinite(d.getTime())) {
          listedAt = d.toISOString();
          postedDateText = listedAt.slice(0, 10);
        }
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
      listedAt,
      imageUrl
    };
  }

  isObviousTitleNoise(item, watchlist = {}) {
    const title = String(item?.title || '');
    if (!title) return true;
    if (isWtbListing(title, item?.description || '')) return true;
    const titleNorm = normalizeText(title);
    if ((watchlist.excludeKeywords || []).some((kw) => {
      const k = normalizeText(kw);
      return k && titleNorm.includes(k);
    })) return true;

    const price = item?.priceCzk;
    if (Number.isFinite(price)) {
      if (Number.isFinite(watchlist.minPriceCzk) && watchlist.minPriceCzk > 0 && price < watchlist.minPriceCzk) return true;
      if (Number.isFinite(watchlist.maxPriceCzk) && watchlist.maxPriceCzk > 0 && price > watchlist.maxPriceCzk) return true;
    }

    if (watchlist.mode === 'moto_cross') {
      if (/^(?:motor|agregát|válec|převodovka|výfuk|vyfuk|plasty|sada plastů|helma|přilba|boty|chrániče|koleno|kola|ráfky|sedlo|nádrž)\b/i.test(title)) {
        return true;
      }
      if (/\b(?:50\s*sx|sx\s*50|tc\s*50|mc\s*50|minicross|pitbike|dirtbike|dětská|detska|jawa\s*mustang|pionýr|simson|babetta|skútr|skutr)\b/i.test(title)) {
        return true;
      }
    }
    return false;
  }

  async runApifyDataset(startUrls, { resultsLimit = 4, includeListingDetails = false, rates = DEFAULT_RATES } = {}) {
    const apifyTimeoutSec = Math.max(25, Math.min(120, Math.floor((this.timeoutMs - 5000) / 1000)));
    const totalTokens = this.tokens.length;
    if (totalTokens === 0) {
      throw new Error('Chybí APIFY_TOKEN');
    }

    let lastError = null;
    for (let attempt = 0; attempt < totalTokens; attempt++) {
      const slotIdx = (this.tokenIndex + attempt) % totalTokens;
      const activeToken = this.tokens[slotIdx];
      const endpoint = `https://api.apify.com/v2/acts/${encodeURIComponent(this.actorId)}/run-sync-get-dataset-items?token=${encodeURIComponent(activeToken)}&timeout=${apifyTimeoutSec}`;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      let res;
      try {
        res = await this.fetch(endpoint, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            startUrls: startUrls.map((url) => ({ url })),
            resultsLimit,
            includeListingDetails: Boolean(includeListingDetails)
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
        const errMsg = `Apify HTTP ${res.status}${errDetail}`;
        lastError = new Error(errMsg);

        const isTokenOrQuotaError = [401, 402, 403, 429].includes(res.status) ||
          /(?:credit|limit|exceeded|insufficient|usage|token|quota)/i.test(errDetail);
        if (isTokenOrQuotaError && attempt + 1 < totalTokens) {
          this.exhaustedSlots.add(slotIdx);
          continue;
        }
        throw lastError;
      }

      this.tokenIndex = slotIdx;
      this.token = activeToken;
      this.nextTokenIndex = (slotIdx + 1) % totalTokens;

      const dataset = await res.json();
      const rows = Array.isArray(dataset) ? dataset : [];
      const collected = new Map();
      for (const row of rows) {
        const normalized = this.normalizeApifyItem(row, rates);
        if (normalized && normalized.title && !collected.has(normalized.id)) {
          collected.set(normalized.id, normalized);
        }
      }
      return [...collected.values()];
    }

    throw lastError || new Error('Všechny Apify tokeny selhaly');
  }

  async searchWatchlist(watchlist, context = {}) {
    const city = context.city || this.city || 'prague';
    const queries = Array.isArray(watchlist.queries) && watchlist.queries.length ? watchlist.queries : [];
    const daysSinceListed = watchlist.facebookDaysSinceListed ?? context.daysSinceListed ?? this.daysSinceListed;
    const prefilledUrls = queries.map((q) =>
      buildFacebookMarketplaceUrl(q, {
        city,
        minPriceCzk: watchlist.minPriceCzk,
        maxPriceCzk: watchlist.maxPriceCzk,
        daysSinceListed
      })
    );

    if (!this.hasCredentials()) {
      return {
        source: 'facebook',
        status: 'skipped_no_token',
        items: [],
        prefilledUrls,
        checkedIds: [],
        tokenMeta: this.getTokenRotationMeta(),
        warnings: []
      };
    }

    if (prefilledUrls.length === 0) {
      return {
        source: 'facebook',
        status: 'ok',
        items: [],
        prefilledUrls: [],
        checkedIds: [],
        tokenMeta: this.getTokenRotationMeta(),
        warnings: []
      };
    }

    const rates = context.rates || DEFAULT_RATES;
    const resultsLimit = Number(context.resultsLimit ?? this.resultsLimit ?? 4);
    const includeListingDetails = context.includeListingDetails ?? this.includeListingDetails;
    const seenIds = context.seenIds instanceof Set ? context.seenIds : null;
    const hasSeenFb = Boolean(seenIds && [...seenIds].some((id) => String(id).startsWith('facebook:')));

    try {
      if (includeListingDetails && hasSeenFb) {
        const cards = await this.runApifyDataset(prefilledUrls, {
          resultsLimit,
          includeListingDetails: false,
          rates
        });
        const checkedIds = cards.map((c) => c.id);
        const newCards = cards.filter((c) => !seenIds.has(c.id));
        const detailTargets = newCards
          .filter((c) => !this.isObviousTitleNoise(c, watchlist) && c.url)
          .slice(0, this.maxDetailFetchesPerRun);

        let detailedById = new Map();
        if (detailTargets.length > 0) {
          const detailed = await this.runApifyDataset(
            detailTargets.map((c) => c.url),
            {
              resultsLimit: detailTargets.length,
              includeListingDetails: true,
              rates
            }
          );
          detailedById = new Map(detailed.map((d) => [d.id, d]));
        }

        const newItems = newCards.map((c) => detailedById.get(c.id) || c);
        return {
          source: 'facebook',
          status: 'ok',
          items: newItems,
          rawListings: cards.filter((c) => !this.isObviousTitleNoise(c, watchlist)),
          checkedIds,
          skippedSeenCount: cards.length - newCards.length,
          prefilledUrls,
          tokenMeta: this.getTokenRotationMeta(),
          warnings: []
        };
      }

      const items = await this.runApifyDataset(prefilledUrls, {
        resultsLimit,
        includeListingDetails: Boolean(includeListingDetails),
        rates
      });
      const filteredItems = seenIds ? items.filter((item) => !seenIds.has(item.id)) : items;
      return {
        source: 'facebook',
        status: 'ok',
        items: filteredItems,
        rawListings: items.filter((c) => !this.isObviousTitleNoise(c, watchlist)),
        checkedIds: items.map((i) => i.id),
        skippedSeenCount: items.length - filteredItems.length,
        prefilledUrls,
        tokenMeta: this.getTokenRotationMeta(),
        warnings: []
      };
    } catch (err) {
      return {
        source: 'facebook',
        status: 'error',
        items: [],
        checkedIds: [],
        prefilledUrls,
        tokenMeta: this.getTokenRotationMeta(),
        warnings: [`Facebook/Apify: ${err.message}`]
      };
    }
  }
}
