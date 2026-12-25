import { parsePriceFromText } from '../../docs/shared/currency.js';
import { filterListingByMode } from '../../docs/shared/filters.js';
import { parseDateStringToIso } from '../../docs/shared/listingAge.js';

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'cs-CZ,cs;q=0.9,en;q=0.5'
};

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  euro: '€'
};

export function decodeHtmlEntities(input) {
  if (!input) return '';
  return String(input)
    .replace(/&([a-zA-Z]+);/g, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? m)
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number.parseInt(code, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

export function stripHtml(html) {
  if (!html) return '';
  return decodeHtmlEntities(
    String(html)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|tr|h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function buildBazosSearchUrl(subdomain = 'pc', query = '', options = {}) {
  const sub = ['pc', 'motorky', 'auto', 'elektro', 'mobil', 'sport', 'www'].includes(subdomain)
    ? subdomain
    : 'www';
  const offset = Number.isFinite(options.offset) && options.offset > 0 ? Math.round(options.offset) : 0;
  const params = new URLSearchParams();
  if (query) params.set('hledat', query);
  if (sub === 'www') params.set('rubriky', 'www');
  params.set('hlokalita', '');
  params.set('humkreis', '25');
  params.set('cenaod', options.minPriceCzk ? String(Math.round(options.minPriceCzk)) : '');
  params.set('cenado', options.maxPriceCzk ? String(Math.round(options.maxPriceCzk)) : '');
  params.set('Submit', 'Hledat');
  params.set('order', '');
  if (sub === 'www' && offset > 0) params.set('crz', String(offset));
  const path = sub === 'www' ? '/search.php' : (offset > 0 ? `/${offset}/` : '/');
  return `https://${sub}.bazos.cz${path}?${params.toString()}`;
}

/**
 * Vyparsuje celkový počet inzerátů nahlášený Bazošem ("Zobrazeno 1-40 inzerátů z 1 536").
 */
export function parseBazosTotalCount(html) {
  if (!html) return null;
  const m = String(html).match(/Zobrazeno\s+\d+\s*-\s*\d+\s+inzer[aá]t[uů]\s+z\s+([\d\s\u00a0]+)/i);
  if (!m) return null;
  const num = Number.parseInt(m[1].replace(/[^\d]/g, ''), 10);
  return Number.isFinite(num) ? num : null;
}

/**
 * Vyparsuje seznam inzerátů ze stránky Bazoš.cz.
 */
export function parseBazosListHtml(html, baseUrl = 'https://pc.bazos.cz') {
  if (!html) return [];
  const origin = new URL(baseUrl).origin;
  const blocks = String(html).split(/<div\s+class=(?:"|')?inzeraty\b[^"'>]*(?:"|')?[^>]*>/i).slice(1);
  const results = [];
  const seen = new Set();

  for (const rawBlock of blocks) {
    // Ořízni konec před stránkováním nebo patičkou
    const block = rawBlock.split(/<div\s+class=(?:"|')?(?:strankovani|paticka)\b/i)[0];

    const nadpisMatch = block.match(/<h2\s+class=(?:"|')?nadpis(?:"|')?[^>]*>([\s\S]*?)<\/h2>/i);
    if (!nadpisMatch) continue;

    const linkMatch = nadpisMatch[1].match(/<a[^>]+href=["']?([^"'\s>]+)["']?[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;

    const href = decodeHtmlEntities(linkMatch[1]);
    const idMatch = href.match(/\/inzerat\/(\d+)\//i);
    if (!idMatch) continue;

    const externalId = idMatch[1];
    if (seen.has(externalId)) continue;
    seen.add(externalId);

    const url = href.startsWith('http') ? href : `${origin}${href.startsWith('/') ? '' : '/'}${href}`;
    const title = stripHtml(linkMatch[2]);

    const popisMatch = block.match(/<div\s+class=(?:"|')?popis(?:"|')?[^>]*>([\s\S]*?)<\/div>/i);
    const description = popisMatch ? stripHtml(popisMatch[1]) : '';

    const cenaMatch = block.match(/<div\s+class=(?:"|')?inzeratycena(?:"|')?[^>]*>([\s\S]*?)<\/div>/i);
    const priceText = cenaMatch ? stripHtml(cenaMatch[1]) : '';
    const parsedPrice = parsePriceFromText(priceText, 'CZK');

    const lokMatch = block.match(/<div\s+class=(?:"|')?inzeratylok(?:"|')?[^>]*>([\s\S]*?)<\/div>/i);
    const location = lokMatch ? stripHtml(lokMatch[1]).replace(/\n+/g, ', ') : '';

    const dateMatch = block.match(/\[(\d{1,2}\.\d{1,2}\.\s*\d{4})\]/);
    const postedDateText = dateMatch ? dateMatch[1].replace(/\s+/g, '') : '';
    const parsedDate = parseDateStringToIso(postedDateText);

    const viewsMatch = block.match(/<div\s+class=(?:"|')?inzeratyview(?:"|')?[^>]*>([\d\s\u00a0]+)\s*x/i);
    const viewsCount = viewsMatch ? Number.parseInt(viewsMatch[1].replace(/[^\d]/g, ''), 10) : null;

    const imgMatch = block.match(/<img[^>]+class=(?:"|')?obrazek(?:"|')?[^>]+src=["']?([^"'\s>]+)["']?/i) ||
      block.match(/<img[^>]+src=["']?(https?:\/\/[^"'\s>]*bazos\.cz\/img\/[^"'\s>]+)["']?/i);
    const imageUrl = imgMatch && !/noimg|blank/i.test(imgMatch[1]) ? imgMatch[1] : null;

    const isTop = /class=(?:"|')?ztop(?:"|')?|>TOP</i.test(block);

    results.push({
      id: `bazos:${externalId}`,
      externalId,
      source: 'bazos',
      subdomain: new URL(origin).hostname.split('.')[0],
      title,
      description,
      url,
      priceText,
      priceCzk: parsedPrice.amountCzk,
      currency: 'CZK',
      originalAmount: parsedPrice.amountCzk,
      location,
      postedDateText,
      listedAt: parsedDate?.iso || null,
      viewsCount: Number.isFinite(viewsCount) ? viewsCount : null,
      imageUrl,
      isTop,
      hasFullDetail: false
    });
  }

  return results;
}

/**
 * Vyparsuje detailovou stránku jednoho inzerátu na Bazoši.
 */
export function parseBazosDetailHtml(html) {
  if (!html) return {};
  const titleMatch = html.match(/<h1\s+class=(?:"|')?nadpisdetail(?:"|')?[^>]*>([\s\S]*?)<\/h1>/i);
  const descMatch = html.match(/<div\s+class=(?:"|')?popisdetail(?:"|')?[^>]*>([\s\S]*?)<\/div>/i);
  const imgMatches = [...html.matchAll(/<img[^>]+src=["']?(https?:\/\/[^"'\s>]*bazos\.cz\/img\/[^"'\s>]+)["']?/gi)];
  const priceMatch = html.match(/Cena:\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
  const dateMatch = html.match(/\[(\d{1,2}\.\d{1,2}\.\s*\d{4})\]/);
  const postedDateText = dateMatch ? dateMatch[1].replace(/\s+/g, '') : null;
  const parsedDate = postedDateText ? parseDateStringToIso(postedDateText) : null;
  const viewsMatch = html.match(/Vidělo:\s*<\/td>\s*<td[^>]*>\s*([\d\s\u00a0]+)/i);
  const viewsCount = viewsMatch ? Number.parseInt(viewsMatch[1].replace(/[^\d]/g, ''), 10) : null;

  return {
    title: titleMatch ? stripHtml(titleMatch[1]) : null,
    description: descMatch ? stripHtml(descMatch[1]) : null,
    imageUrl: imgMatches[0]?.[1] || null,
    priceText: priceMatch ? stripHtml(priceMatch[1]) : null,
    postedDateText,
    listedAt: parsedDate?.iso || null,
    viewsCount: Number.isFinite(viewsCount) ? viewsCount : null
  };
}

export class BazosAdapter {
  constructor(options = {}) {
    this.fetch = options.fetch || globalThis.fetch;
    this.delayMs = Number.isFinite(options.delayMs) ? options.delayMs : 750;
    this.maxDetailFetchesPerRun = Number.isFinite(options.maxDetailFetchesPerRun) ? options.maxDetailFetchesPerRun : 12;
    this.maxPagesPerQuery = Number.isFinite(options.maxPagesPerQuery) ? options.maxPagesPerQuery : 2;
    this.sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.detailFetchesUsed = 0;
  }

  async fetchHtml(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await this.fetch(url, {
        signal: controller.signal,
        headers: DEFAULT_HEADERS
      });
      if (!res.ok) {
        throw new Error(`Bazoš HTTP ${res.status} pro ${url}`);
      }
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  async politePause() {
    if (this.delayMs > 0) {
      const jitter = Math.round(this.delayMs * 0.25 * Math.random());
      await this.sleep(this.delayMs + jitter);
    }
  }

  async searchWatchlist(watchlist, context = {}) {
    const seenIds = context.seenIds || new Set();
    const queries = Array.isArray(watchlist.queries) && watchlist.queries.length ? watchlist.queries : [''];
    const subdomains = Array.isArray(watchlist.bazosSubdomains) && watchlist.bazosSubdomains.length
      ? watchlist.bazosSubdomains
      : ['pc'];
    const maxPages = Math.max(1, Math.min(4, watchlist.bazosPages || this.maxPagesPerQuery || 2));

    const collected = new Map();
    const rawListings = new Map();
    const warnings = [];
    let requestsMade = 0;
    let totalMarketReported = 0;

    for (const sub of subdomains) {
      for (const query of queries) {
        for (let page = 0; page < maxPages; page++) {
          if (requestsMade > 0) await this.politePause();
          const searchUrl = buildBazosSearchUrl(sub, query, {
            minPriceCzk: watchlist.minPriceCzk,
            maxPriceCzk: watchlist.maxPriceCzk,
            offset: page * 40
          });

          try {
            requestsMade++;
            const html = await this.fetchHtml(searchUrl);
            if (page === 0) {
              const reported = parseBazosTotalCount(html);
              if (reported) totalMarketReported += reported;
            }
            const listings = parseBazosListHtml(html, `https://${sub}.bazos.cz`);

            for (const item of listings) {
              if (!rawListings.has(item.id)) rawListings.set(item.id, item);
              if (collected.has(item.id)) continue;

              // Předběžný rychlý filtr už nad titulkem/úryvkem, abychom zbytečně nestahovali detaily šumu
              const precheck = filterListingByMode(item, watchlist);
              if (!precheck.accepted) {
                collected.set(item.id, { ...item, _preFilteredOut: true, _preFilterReason: precheck.reason });
                continue;
              }

              // Detail stáhneme pouze pro dosud neznámé inzeráty a v rámci bezpečného limitu na běh
              const isNew = !seenIds.has(item.id);
              if (isNew && this.detailFetchesUsed < this.maxDetailFetchesPerRun) {
                await this.politePause();
                try {
                  this.detailFetchesUsed++;
                  const detailHtml = await this.fetchHtml(item.url);
                  const detail = parseBazosDetailHtml(detailHtml);
                  if (detail.title) item.title = detail.title;
                  if (detail.description) item.description = detail.description;
                  if (detail.imageUrl) item.imageUrl = detail.imageUrl;
                  if (detail.postedDateText && !item.postedDateText) item.postedDateText = detail.postedDateText;
                  if (detail.listedAt && !item.listedAt) item.listedAt = detail.listedAt;
                  if (Number.isFinite(detail.viewsCount) && !Number.isFinite(item.viewsCount)) item.viewsCount = detail.viewsCount;
                  if (detail.priceText && (item.priceCzk === null || item.priceCzk === undefined)) {
                    const parsed = parsePriceFromText(detail.priceText, 'CZK');
                    if (parsed.amountCzk !== null) {
                      item.priceCzk = parsed.amountCzk;
                      item.priceText = detail.priceText;
                    }
                  }
                  item.hasFullDetail = true;
                  rawListings.set(item.id, item);
                } catch (detailErr) {
                  warnings.push(`Detail ${item.externalId}: ${detailErr.message}`);
                }
              }

              collected.set(item.id, item);
            }

            if (listings.length < 35) break;
          } catch (err) {
            warnings.push(`Bazoš (${sub}.bazos.cz, "${query}"): ${err.message}`);
            break;
          }
        }
      }
    }

    const items = [...collected.values()].filter((it) => !it._preFilteredOut);
    return {
      source: 'bazos',
      status: warnings.length && items.length === 0 ? 'error' : warnings.length ? 'partial' : 'ok',
      items,
      rawListings: [...rawListings.values()],
      totalRaw: collected.size,
      totalMarketReported,
      detailFetchesUsed: this.detailFetchesUsed,
      warnings
    };
  }
}
