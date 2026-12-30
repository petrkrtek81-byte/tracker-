/**
 * Zero-dependency URL parser, HTML/Markdown extractor & OCR cleaner pro Rychlý analyzátor.
 * Rozpozná odkaz (Bazoš, eBay, Sbazar, Facebook Marketplace), vytáhne data ze staženého HTML,
 * JSON API nebo Markdown výstupu a čistí šum ze screenshot OCR.
 */

import { parsePriceFromText } from './currency.js';

export function parseListingUrl(rawUrl) {
  let input = String(rawUrl || '').trim();
  if (!input) return null;

  let parsed;
  try {
    parsed = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return null;
  }

  // Rozbal FB redirect wrapper (l.facebook.com/l.php?u=...)
  if (/^(?:l|lm)\.facebook\.com$/i.test(parsed.hostname) && parsed.searchParams.get('u')) {
    try {
      parsed = new URL(parsed.searchParams.get('u'));
    } catch {
      // ignore
    }
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname || '';
  let source = 'web';
  let sourceLabel = host.replace(/^(?:www|m|lm)\./, '');
  let externalId = null;
  let suggestedCurrency = 'CZK';
  let suggestedMode = null;
  let slugText = '';

  if (host.includes('bazos.')) {
    source = 'bazos';
    sourceLabel = host;
    const m = path.match(/\/inzerat\/(\d+)\/([^/?#]+?)(?:\.php)?\/?$/i) || path.match(/\/inzerat\/(\d+)/i);
    if (m) {
      externalId = m[1];
      slugText = (m[2] || '').replace(/[-_+]+/g, ' ').trim();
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
    const m = path.match(/\/marketplace\/item\/(\d+)/i) || parsed.searchParams.get('id')?.match(/^(\d+)$/);
    if (m) externalId = m[1];
  } else if (host.includes('sbazar.cz')) {
    source = 'sbazar';
    sourceLabel = 'Sbazar.cz';
    const m = path.match(/\/(?:inzerat|detail)\/(\d+)(?:[-/]([^/?#]+))?/i);
    if (m) {
      externalId = m[1];
      slugText = (m[2] || '').replace(/[-_+]+/g, ' ').trim();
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
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number.parseInt(n, 10)));
}

function stripTags(html = '') {
  return decodeHtmlEntities(String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function isBlockedOrLoginWall(text = '') {
  const s = String(text || '').toLowerCase();
  if (!s.trim()) return true;
  if (
    s.includes('pardon our interruption') ||
    s.includes('attention required! | cloudflare') ||
    s.includes('web server is down') ||
    s.includes('error code 521') ||
    s.includes('authenticationrequirederror') ||
    s.includes('api_key_required') ||
    s.includes('just a moment...') ||
    s.includes('verify you are human') ||
    s.includes('checking your browser')
  ) {
    return true;
  }
  if (
    (s.includes('log in to facebook') || s.includes('přihlaste se k facebooku') || s.includes('log into facebook')) &&
    !s.includes('marketplace/item') &&
    s.length < 18000
  ) {
    return true;
  }
  return false;
}

function extractJsonLdProduct(html = '') {
  const blocks = [...String(html || '').matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const m of blocks) {
    try {
      const data = JSON.parse(m[1].trim());
      const list = Array.isArray(data) ? data : data?.['@graph'] ? data['@graph'] : [data];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const t = String(item['@type'] || '');
        if (/Product|Offer|Vehicle|Motorcycle|IndividualProduct/i.test(t) || item.offers) {
          const offer = Array.isArray(item.offers) ? item.offers[0] : item.offers;
          const priceVal = offer?.price ?? offer?.lowPrice ?? item.price;
          const curVal = offer?.priceCurrency || item.priceCurrency || '';
          const img = Array.isArray(item.image) ? item.image[0] : (item.image?.url || item.image || null);
          return {
            title: item.name ? decodeHtmlEntities(String(item.name)).trim() : '',
            description: item.description ? decodeHtmlEntities(String(item.description)).trim() : '',
            priceText: priceVal ? `${priceVal} ${curVal}`.trim() : '',
            imageUrl: typeof img === 'string' ? img : null
          };
        }
      }
    } catch {
      // ignore invalid JSON-LD
    }
  }
  return null;
}

/**
 * Vytáhne titulek, popis, cenu a fotku ze staženého HTML stránky inzerátu (Bazoš, eBay, OG tagy, JSON-LD).
 */
export function extractListingFromHtml(html = '', url = '') {
  const raw = String(html || '');
  if (!raw.trim() || isBlockedOrLoginWall(raw)) return null;

  const meta = (prop) => {
    const rx = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i');
    const rxRev = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, 'i');
    const m = raw.match(rx) || raw.match(rxRev);
    return m ? decodeHtmlEntities(m[1]).trim() : '';
  };

  const ld = extractJsonLdProduct(raw);

  let title = '';
  const h1Match = raw.match(/<h1[^>]*class=["'][^"']*nadpisdetail[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i)
    || raw.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1Match) title = stripTags(h1Match[1]);
  if (!title && ld?.title) title = ld.title;
  if (!title) title = meta('og:title');
  if (!title) {
    const titleTag = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleTag) title = stripTags(titleTag[1]);
  }
  title = title.replace(/\s*[-|–]\s*(?:Bazo[sš]\.cz|Sbazar\.cz|eBay(?:\.[a-z.]+)?|Facebook).*$/i, '').trim();

  let description = '';
  const descDiv = raw.match(/<div[^>]*class=["'][^"']*popisdetail[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  if (descDiv) description = stripTags(descDiv[1].replace(/<br\s*\/?>/gi, '\n'));
  if (!description && ld?.description) description = ld.description;
  if (!description) description = meta('og:description') || meta('description');

  let priceText = '';
  const bazosPrice = raw.match(/Cena:\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
  if (bazosPrice) priceText = stripTags(bazosPrice[1]);
  if (!priceText && ld?.priceText) priceText = ld.priceText;
  if (!priceText) {
    const curMeta = meta('product:price:currency') || meta('og:price:currency') || '';
    const amtMeta = meta('product:price:amount') || meta('og:price:amount') || '';
    if (amtMeta) priceText = `${amtMeta} ${curMeta}`.trim();
  }
  if (!priceText) {
    const inlinePrice = `${title} ${description}`.match(/(\d[\d\s.]{1,12}\s*(?:Kč|Kc|CZK|€|EUR|\$|USD))/i);
    if (inlinePrice) priceText = inlinePrice[1];
  }

  let imageUrl = meta('og:image') || ld?.imageUrl || null;
  if (!imageUrl) {
    const bazosImg = raw.match(/<img[^>]+src=["'](https?:\/\/[^"']*bazos\.(?:cz|sk)\/img\/[^"']+)["']/i);
    if (bazosImg) imageUrl = bazosImg[1];
  }

  const parsedUrl = parseListingUrl(url);
  const dateMatch = raw.match(/\[(\d{1,2}\.\s*\d{1,2}\.\s*\d{4})\]/);
  const postedDateText = dateMatch ? dateMatch[1].replace(/\s+/g, '') : '';
  const viewsMatch = raw.match(/class=["']?inzeratyview["']?[^>]*>([\d\s\u00a0]+)\s*x/i);
  const viewsCount = viewsMatch ? Number.parseInt(viewsMatch[1].replace(/[^\d]/g, ''), 10) : null;

  if (!title && !description) return null;
  if (/^(?:Přihlásit|Log in|Error|404|403|Robot Check)/i.test(title)) return null;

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

/**
 * Vyparsuje text/markdown ze služby r.jina.ai pro Bazoš, Sbazar, eBay nebo web inzerát.
 */
export function extractListingFromJinaText(markdown = '', url = '') {
  const raw = String(markdown || '');
  if (!raw.trim() || isBlockedOrLoginWall(raw)) return null;

  const titleMatch = raw.match(/^Title:\s*(.+)$/m);
  let title = titleMatch ? titleMatch[1].trim() : '';
  title = title.replace(/\s*[-|–]\s*(?:Bazo[sš]\.cz|Sbazar\.cz|eBay(?:\.[a-z.]+)?|Facebook).*$/i, '').trim();

  const bodySplit = raw.split(/^Markdown Content:\s*$/m);
  const body = (bodySplit[1] || raw).trim();
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !/^\[(?:Přihlásit|Registrace|Vložit inzerát|Moje inzeráty|Oblíbené|Topovat|Vytisknout|Sdílet|Nahlásit|Zpět|Hledat)\]/i.test(l))
    .filter((l) => !/^(?:Menu|Kategorie|Bazoš\.cz|©\s*\d{4})/i.test(l));

  if (!title) {
    const h1 = lines.find((l) => /^#{1,2}\s+/.test(l));
    if (h1) title = h1.replace(/^#+\s*/, '').trim();
  }

  let priceText = '';
  const cenaLine = body.match(/Cena:\s*\*?\*?([^\n|]{2,40})/i);
  if (cenaLine) {
    priceText = cenaLine[1].replace(/[*_]/g, '').trim();
  }
  if (!priceText) {
    const mPrice = body.match(/(\d[\d\s.\u00a0]{1,12}\s*(?:Kč|Kc|CZK|€|EUR|\$|USD))/i);
    if (mPrice) priceText = mPrice[1].trim();
  }

  const dateMatch = body.match(/\[(\d{1,2}\.\s*\d{1,2}\.\s*\d{4})\]/);
  const postedDateText = dateMatch ? dateMatch[1].replace(/\s+/g, '') : '';
  const viewsMatch = body.match(/(\d[\d\s\u00a0]{0,6})\s*x\b/);
  const viewsCount = viewsMatch ? Number.parseInt(viewsMatch[1].replace(/[^\d]/g, ''), 10) : null;

  const imgMatch = body.match(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/);
  const imageUrl = imgMatch ? imgMatch[1] : null;

  const cleanLines = lines
    .map((l) => l.replace(/!\[[^\]]*\]\([^)]+\)/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/^#+\s*/, '').trim())
    .filter((l) => l.length >= 3)
    .filter((l) => !/^(?:Obnovit|Smazat|Upravit|Všechny rubriky|Podobné inzeráty)/i.test(l));

  const description = cleanLines.slice(0, 30).join('\n').slice(0, 2000);
  if (!title && !description) return null;

  const parsedUrl = parseListingUrl(url);
  return {
    title: title || cleanLines[0] || '',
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

/**
 * Vytáhne data z odpovědi oficiálního Sbazar JSON API (/api/v1/items/<id>).
 */
export function extractListingFromSbazarApi(data = null, url = '') {
  if (!data || typeof data !== 'object' || !data.name) return null;
  const priceCzk = Number(data.price);
  const priceText = Number.isFinite(priceCzk) && priceCzk > 0 ? `${Math.round(priceCzk)} Kč` : '';
  const rawImg = data.images?.[0]?.url || data.images?.[0] || null;
  const imageUrl = typeof rawImg === 'string' && rawImg.startsWith('//') ? `https:${rawImg}` : rawImg;
  const rawDate = data.create_date || data.edit_date || '';
  const dMatch = String(rawDate).match(/(\d{4})-(\d{2})-(\d{2})/);
  const postedDateText = dMatch ? `${Number(dMatch[3])}.${Number(dMatch[2])}.${dMatch[1]}` : '';
  const parsedUrl = parseListingUrl(url);

  return {
    title: String(data.name).trim(),
    description: String(data.description || '').trim(),
    priceText,
    imageUrl: typeof imageUrl === 'string' ? imageUrl : null,
    postedDateText,
    viewsCount: Number.isFinite(Number(data.views)) ? Number(data.views) : null,
    source: 'sbazar',
    suggestedMode: parsedUrl?.suggestedMode || null,
    suggestedCurrency: 'CZK'
  };
}

/**
 * Vyčistí text z mobilního screenshotu (OCR) od stavové lišty iPhonu, tlačítek Facebooku/Bazoše
 * a rozsypaných znaků tmavého režimu; zachová název, cenu a technické parametry.
 */
export function cleanOcrListingText(rawText = '') {
  const uiPhraseRx = /\b(?:poslat\s+zpr[aá]vu(?:\s+prodejci)?|je\s+tento\s+p[rř]edm[eě]t\s+st[aá]le\s+dostupn[yý]\??|odeslat|ulo[zž]it|sd[ií]let|nahl[aá]sit|podro\s*[b]?\s*nosti(?:\s+o\s+inzer[aá]tu)?|informace\s+o\s+prodejci|sledovat|marketplace|hledat(?:\s+na\s+marketplace)?|v[sš]echny\s+kategorie|zobrazit\s+v[ií]ce|zobrazit\s+v[sš]e|sponzorov[aá]no|odpov[eě]d[eě]t|topovat|smazat|upravit|koupit\s+te[dď]|p[rř]idat\s+do\s+ko[sš][ií]ku|zp[eě]t|hotovo|send\s+message|save|share|report|see\s+more|is\s+this\s+still\s+available\??|details|seller\s+information|bazos\.cz|facebook\.com|safari)\b/gi;
  const fullStatusBarLineRx = /^\s*\d{1,2}[:.]\d{2}(?:\s+(?:[345]G|56|46|LTE|EDGE|H\+|Wi-?Fi))?(?:\s+\d{1,3}\s*%)?\s*$/i;
  const statusSignalPctRx = /^\s*(?:\d{1,2}[:.]\d{2}\b.*)?(?:[345]G|56|46|LTE|EDGE|Wi-?Fi)\b.*\b\d{1,3}\s*%\s*$/i;
  const alnumCountOf = (s) => (s.match(/[a-zA-Z0-9áčďéěíňóřšťúůýžÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ]/g) || []).length;

  const lines = String(rawText || '')
    .replace(/\u00a0/g, ' ')
    .split(/\r?\n/)
    .map((line) => line.replace(/[|_~`]{2,}/g, ' ').replace(/\s{2,}/g, ' ').trim())
    .map((line) => line.replace(/\bNa\s+jeto\b/gi, 'Najeto'))
    .map((line) => line.replace(/(\d)[ \t]*[.,]?[ \t]*(\d{3})[ \t]*(?:K[ěe]|Kc|CZK)\b/gi, '$1 $2 Kč'))
    .map((line) => line.replace(/(\d)[ \t]*(?:K[ěe]|Ke)\b/gi, '$1 Kč'))
    .filter((line) => {
      if (!line) return false;
      if (fullStatusBarLineRx.test(line) || statusSignalPctRx.test(line)) return false;
      if (/^(?:[345]G|LTE|EDGE|Wi-?Fi|\d{1,3}\s*%)$/i.test(line)) return false;
      // Pokud celý řádek tvoří pouze tlačítka/UI prvky (např. "Poslat zprávu Uložit Sdílet"), zahoď ho
      const withoutUi = line.replace(uiPhraseRx, ' ').trim();
      if (alnumCountOf(withoutUi) < 3) return false;
      if (alnumCountOf(line) < 3) return false;
      if (/^\d{1,2}\s*\/\s*\d{1,2}$/.test(line)) return false;
      return true;
    });

  const deduped = [];
  for (const line of lines) {
    if (deduped[deduped.length - 1] !== line) {
      deduped.push(line);
    }
  }
  return deduped.join('\n').trim();
}

/**
 * Vyparsuje karty inzerátů ze stránky výsledků vyhledávání Bazoš.cz (čistý ESM pro prohlížeč i testy).
 */
export function parseBazosSearchHtml(html = '', baseUrl = 'https://motorky.bazos.cz') {
  const raw = String(html || '');
  if (!raw.trim() || isBlockedOrLoginWall(raw)) return [];
  let origin = 'https://motorky.bazos.cz';
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    // fallback default
  }

  const blocks = raw.split(/<div\s+class=(?:"|')?inzeraty\b[^"'>]*(?:"|')?[^>]*>/i).slice(1);
  const results = [];
  const seen = new Set();

  for (const rawBlock of blocks) {
    const block = rawBlock.split(/<div\s+class=(?:"|')?(?:strankovani|paticka)\b/i)[0];
    const nadpisMatch = block.match(/<h2\s+class=(?:"|')?nadpis(?:"|')?[^>]*>([\s\S]*?)<\/h2>/i);
    if (!nadpisMatch) continue;
    const linkMatch = nadpisMatch[1].match(/<a[^>]+href=["']?([^"'\s>]+)["']?[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;

    const href = decodeHtmlEntities(linkMatch[1]);
    const idMatch = href.match(/\/inzerat\/(\d+)/i);
    if (!idMatch) continue;

    const externalId = idMatch[1];
    if (seen.has(externalId)) continue;
    seen.add(externalId);

    const url = href.startsWith('http') ? href : `${origin}${href.startsWith('/') ? '' : '/'}${href}`;
    const title = stripTags(linkMatch[2]);
    if (!title) continue;

    const popisMatch = block.match(/<div\s+class=(?:"|')?popis(?:"|')?[^>]*>([\s\S]*?)<\/div>/i);
    const description = popisMatch ? stripTags(popisMatch[1]) : '';

    const cenaMatch = block.match(/<div\s+class=(?:"|')?inzeratycena(?:"|')?[^>]*>([\s\S]*?)<\/div>/i);
    const priceText = cenaMatch ? stripTags(cenaMatch[1]) : '';
    const parsedPrice = parsePriceFromText(priceText, 'CZK');
    if (!Number.isFinite(parsedPrice?.amountCzk) || parsedPrice.amountCzk <= 0) continue;

    const lokMatch = block.match(/<div\s+class=(?:"|')?inzeratylok(?:"|')?[^>]*>([\s\S]*?)<\/div>/i);
    const location = lokMatch ? stripTags(lokMatch[1]) : '';

    const dateMatch = block.match(/\[(\d{1,2}\.\d{1,2}\.\s*\d{4})\]/);
    const postedDateText = dateMatch ? dateMatch[1].replace(/\s+/g, '') : '';

    const imgMatch =
      block.match(/<img[^>]+class=(?:"|')?obrazek(?:"|')?[^>]+src=["']?([^"'\s>]+)["']?/i) ||
      block.match(/<img[^>]+src=["']?([^"'\s>]+)["']?/i);
    let imageUrl = imgMatch ? decodeHtmlEntities(imgMatch[1]) : null;
    if (imageUrl && /noimg|blank/i.test(imageUrl)) imageUrl = null;
    if (imageUrl && !/^https?:\/\//i.test(imageUrl)) {
      imageUrl = imageUrl.startsWith('//') ? `https:${imageUrl}` : `${origin}${imageUrl.startsWith('/') ? '' : '/'}${imageUrl}`;
    }

    results.push({
      id: `bazos:${externalId}`,
      externalId,
      source: 'bazos',
      title,
      description,
      priceText,
      priceCzk: Math.round(parsedPrice.amountCzk),
      location,
      postedDateText,
      imageUrl,
      url
    });
  }

  return results;
}

const SBAZAR_EXCLUDED_CATEGORIES = [
  'náhradní díly na motorky',
  'moto příslušenství',
  'moto oblečení',
  'auto-moto díly'
];

/**
 * Vyparsuje položky ze Sbazar vyhledávacího JSON API (/api/v1/items/search).
 */
export function parseSbazarSearchResponse(data = null) {
  if (!data || !Array.isArray(data.results)) return [];
  const items = [];
  for (const r of data.results) {
    if (!r || !r.name || r.price_by_agreement || r.is_reserved) continue;
    const priceCzk = Number(r.price);
    if (!Number.isFinite(priceCzk) || priceCzk <= 0) continue;
    const catName = String(r.category?.name || '').toLowerCase();
    if (SBAZAR_EXCLUDED_CATEGORIES.some((ex) => catName.includes(ex))) continue;

    const seo = r.category?.seo_name || 'ostatni';
    const rawDate = r.create_date || r.edit_date || '';
    const dMatch = String(rawDate).match(/(\d{4})-(\d{2})-(\d{2})/);
    const postedDateText = dMatch ? `${Number(dMatch[3])}.${Number(dMatch[2])}.${dMatch[1]}` : '';
    const location = [r.locality?.municipality, r.locality?.district].filter(Boolean)[0] || '';
    const rawImg = r.images?.[0]?.url || null;
    const imageUrl = rawImg
      ? (rawImg.startsWith('//') ? `https:${rawImg}` : rawImg)
      : null;

    items.push({
      id: `sbazar:${r.id}`,
      externalId: String(r.id),
      source: 'sbazar',
      title: String(r.name).trim(),
      description: '',
      priceCzk: Math.round(priceCzk),
      location,
      postedDateText,
      imageUrl,
      url: `https://www.sbazar.cz/${seo}/detail/${r.id}`
    });
  }
  return items;
}
