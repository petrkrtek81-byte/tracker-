/**
 * Generátor předvyplněných vyhledávacích odkazů pro Facebook Marketplace (ČR).
 * Používá se v PWA i ve stavových výstupech, když není k dispozici APIFY_TOKEN.
 */

export const FB_CITIES = [
  { id: 'prague', label: 'Praha + okolí' },
  { id: 'usti-nad-labem', label: 'Ústí n. L. / Teplice (u 417 12)' },
  { id: 'teplice', label: 'Teplice + okolí' },
  { id: 'liberec', label: 'Liberec + okolí' },
  { id: 'hradec-kralove', label: 'Hradec Králové + okolí' },
  { id: 'plzen', label: 'Plzeň + okolí' },
  { id: 'brno', label: 'Brno + okolí' },
  { id: 'olomouc', label: 'Olomouc + okolí' },
  { id: 'ostrava', label: 'Ostrava + okolí' },
  { id: 'ceske-budejovice', label: 'České Budějovice' }
];

export function buildFacebookMarketplaceUrl(query, options = {}) {
  const city = options.city || 'prague';
  const params = new URLSearchParams();
  if (query) params.set('query', query);
  if (Number.isFinite(options.minPriceCzk) && options.minPriceCzk > 0) {
    params.set('minPrice', String(Math.round(options.minPriceCzk)));
  }
  if (Number.isFinite(options.maxPriceCzk) && options.maxPriceCzk > 0) {
    params.set('maxPrice', String(Math.round(options.maxPriceCzk)));
  }
  if (Number.isFinite(options.daysSinceListed) && options.daysSinceListed > 0) {
    params.set('daysSinceListed', String(Math.round(options.daysSinceListed)));
  }
  params.set('exact', 'true');
  return `https://www.facebook.com/marketplace/${encodeURIComponent(city)}/search/?${params.toString()}`;
}

export function generateFacebookSearchLinks(watchlists = [], city = 'prague') {
  const links = [];
  for (const wl of watchlists) {
    if (wl.enabled === false) continue;
    const sources = Array.isArray(wl.sources) ? wl.sources : [];
    if (!sources.includes('facebook')) continue;

    const queries = Array.isArray(wl.queries) && wl.queries.length
      ? wl.queries
      : wl.query ? [wl.query] : [];

    for (const q of queries) {
      links.push({
        watchlistId: wl.id,
        watchlistName: wl.name,
        mode: wl.mode,
        query: q,
        city,
        url: buildFacebookMarketplaceUrl(q, {
          city,
          minPriceCzk: wl.minPriceCzk,
          maxPriceCzk: wl.maxPriceCzk
        })
      });
    }
  }
  return links;
}
