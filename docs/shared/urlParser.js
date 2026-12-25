/**
 * Zero-dependency URL parser & HTML metadata extractor pro Rychlý analyzátor.
 * Rozpozná odkaz (Bazoš, eBay, Sbazar, Facebook Marketplace), určí režim, měnu
 * a vytáhne klíčová slova ze slugu i bez nutnosti backendu.
 */

export function parseListingUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) return null;

  let parsed;
  try {
    parsed = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname || '';
  let source = 'web';
  let sourceLabel = host.replace(/^www\./, '');
  let externalId = null;
  let suggestedCurrency = 'CZK';
  let suggestedMode = null;
  let slugText = '';

  if (host.includes('bazos.')) {
    source = 'bazos';
    sourceLabel = host;
    const m = path.match(/\/inzerat\/(\d+)\/([^/]+?)(?:\.php)?$/i);
    if (m) {
      externalId = m[1];
      slugText = m[2].replace(/[-_+]+/g, ' ').trim();
    }
    if (host.startsWith('motorky.') || host.startsWith('motocykle.')) {
      suggestedMode = 'moto_cross';
    } else if (host.startsWith('pc.')) {
      suggestedMode = 'pc_flip';
    }
    if (host.endsWith('.sk')) {
      suggestedCurrency = 'EUR';
    }
  } else if (host.includes('ebay.')) {
    source = 'ebay';
    sourceLabel = host.replace(/^www\./, '');
    const m = path.match(/\/itm\/(?:([^/]+)\/)?(\d+)/i);
    if (m) {
      slugText = m[1] ? decodeURIComponent(m[1]).replace(/[-_+]+/g, ' ').trim() : '';
      externalId = m[2];
    }
    if (host.endsWith('.de') || host.endsWith('.fr') || host.endsWith('.it') || host.endsWith('.es') || host.endsWith('.at')) {
      suggestedCurrency = 'EUR';
    } else if (host.endsWith('.co.uk')) {
      suggestedCurrency = 'GBP';
    } else if (host.endsWith('.com')) {
      suggestedCurrency = 'USD';
    }
  } else if (host.includes('facebook.') || host.includes('fb.com')) {
    source = 'facebook';
    sourceLabel = 'Facebook Marketplace';
    const m = path.match(/\/marketplace\/item\/(\d+)/i);
    if (m) externalId = m[1];
  } else if (host.includes('sbazar.cz')) {
    source = 'sbazar';
    sourceLabel = 'Sbazar.cz';
    const m = path.match(/\/inzerat\/(\d+)-([^/?#]+)/i);
    if (m) {
      externalId = m[1];
      slugText = m[2].replace(/[-_+]+/g, ' ').trim();
    }
  } else {
    const lastSeg = path.split('/').filter(Boolean).pop() || '';
    slugText = lastSeg.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[-_+]+/g, ' ').trim();
  }

  const combinedHint = `${slugText} ${parsed.search}`.toLowerCase();
  if (!suggestedMode) {
    if (/\b(?:ktm|sx|sxf|exc|excf|husqvarna|gasgas|crf|yzf?|kxf?|rmz?|fantic|enduro|motocross|cross)\b/i.test(combinedHint)) {
      suggestedMode = 'moto_cross';
    } else if (/\b(?:pc|pocitac|sestava|ryzen|intel|core\s*i[3579]|rtx|gtx|radeon)\b/i.test(combinedHint)) {
      suggestedMode = 'pc_flip';
    }
  }

  return {
    url: parsed.href,
    source,
    sourceLabel,
    externalId,
    suggestedMode,
    suggestedCurrency,
    slugTitle: slugText ? slugText.replace(/\b\w/g, (c) => c.toUpperCase()) : ''
  };
}

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

function stripTags(html = '') {
  return decodeHtmlEntities(String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

/**
 * Vytáhne titulek, popis, cenu a fotku ze staženého HTML stránky inzerátu (Bazoš, eBay, OG tagy).
 */
export function extractListingFromHtml(html = '', url = '') {
  const raw = String(html || '');
  if (!raw.trim()) return null;

  const meta = (prop) => {
    const rx = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i');
    const rxRev = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, 'i');
    const m = raw.match(rx) || raw.match(rxRev);
    return m ? decodeHtmlEntities(m[1]).trim() : '';
  };

  let title = '';
  const h1Match = raw.match(/<h1[^>]*class=["'][^"']*nadpisdetail[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i)
    || raw.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1Match) title = stripTags(h1Match[1]);
  if (!title) title = meta('og:title');
  if (!title) {
    const titleTag = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleTag) title = stripTags(titleTag[1]);
  }

  let description = '';
  const descDiv = raw.match(/<div[^>]*class=["'][^"']*popisdetail[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  if (descDiv) description = stripTags(descDiv[1].replace(/<br\s*\/?>/gi, '\n'));
  if (!description) description = meta('og:description') || meta('description');

  let priceText = '';
  const bazosPrice = raw.match(/Cena:\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
  if (bazosPrice) priceText = stripTags(bazosPrice[1]);
  if (!priceText) priceText = meta('product:price:amount') || meta('og:price:amount');
  if (!priceText) {
    const inlinePrice = `${title} ${description}`.match(/(\d[\d\s.]{1,12}\s*(?:Kč|Kc|CZK|€|EUR|\$|USD))/i);
    if (inlinePrice) priceText = inlinePrice[1];
  }

  const imageUrl = meta('og:image') || null;
  const parsedUrl = parseListingUrl(url);

  const dateMatch = raw.match(/\[(\d{1,2}\.\s*\d{1,2}\.\s*\d{4})\]/);
  const postedDateText = dateMatch ? dateMatch[1].replace(/\s+/g, '') : '';
  const viewsMatch = raw.match(/class=["']?inzeratyview["']?[^>]*>([\d\s\u00a0]+)\s*x/i);
  const viewsCount = viewsMatch ? Number.parseInt(viewsMatch[1].replace(/[^\d]/g, ''), 10) : null;

  if (!title && !description) return null;

  return {
    title,
    description,
    priceText,
    imageUrl,
    postedDateText,
    viewsCount: Number.isFinite(viewsCount) ? viewsCount : null,
    source: parsedUrl?.source || 'web',
    suggestedMode: parsedUrl?.suggestedMode || null,
    suggestedCurrency: parsedUrl?.suggestedCurrency || 'CZK'
  };
}
