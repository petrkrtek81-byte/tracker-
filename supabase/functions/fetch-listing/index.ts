// Supabase Edge Function pro stažení odkazu inzerátu (řeší CORS, Bazoš, Sbazar API, eBay JSON-LD i Facebook přes Apify).
// Nasazení: supabase functions deploy fetch-listing --no-verify-jwt

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
};

function decodeEntities(str = '') {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number.parseInt(n, 10)));
}

function stripTags(html = '') {
  return decodeEntities(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function extractJsonLdProduct(html = '') {
  const blocks = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const m of blocks) {
    try {
      const data = JSON.parse(m[1].trim());
      const list = Array.isArray(data) ? data : data?.['@graph'] ? data['@graph'] : [data];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const t = String(item['@type'] || '');
        if (/Product|Offer|Vehicle|Motorcycle/i.test(t) || item.offers) {
          const offer = Array.isArray(item.offers) ? item.offers[0] : item.offers;
          const priceVal = offer?.price ?? offer?.lowPrice ?? item.price;
          const curVal = offer?.priceCurrency || item.priceCurrency || '';
          const img = Array.isArray(item.image) ? item.image[0] : (item.image?.url || item.image || null);
          return {
            title: item.name ? decodeEntities(String(item.name)).trim() : '',
            description: item.description ? decodeEntities(String(item.description)).trim() : '',
            priceText: priceVal ? `${priceVal} ${curVal}`.trim() : '',
            imageUrl: typeof img === 'string' ? img : null
          };
        }
      }
    } catch {
      // ignore
    }
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method === 'GET') {
    return new Response(
      JSON.stringify({ ok: true, apifyConfigured: Boolean((Deno.env.get('APIFY_TOKEN') || '').trim()) }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  try {
    const { url } = await req.json();
    const target = new URL(String(url || '').trim());
    if (target.protocol !== 'https:' && target.protocol !== 'http:') {
      return new Response(JSON.stringify({ error: 'Neplatná URL adresa' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const host = target.hostname.toLowerCase();

    // 1) Sbazar.cz oficiální JSON API
    if (host.includes('sbazar.cz')) {
      const m = target.pathname.match(/\/(?:inzerat|detail)\/(\d+)/i);
      if (m) {
        const apiRes = await fetch(`https://www.sbazar.cz/api/v1/items/${m[1]}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'DealRadarCZ/1.0' }
        });
        if (apiRes.ok) {
          const item = await apiRes.json();
          const priceCzk = Number(item?.price);
          const rawImg = item?.images?.[0]?.url || item?.images?.[0] || null;
          const imageUrl = typeof rawImg === 'string' && rawImg.startsWith('//') ? `https:${rawImg}` : rawImg;
          return new Response(JSON.stringify({
            title: String(item?.name || '').trim(),
            description: String(item?.description || '').trim(),
            priceText: Number.isFinite(priceCzk) && priceCzk > 0 ? `${Math.round(priceCzk)} Kč` : '',
            imageUrl: typeof imageUrl === 'string' ? imageUrl : null,
            postedDateText: item?.create_date ? String(item.create_date).slice(0, 10) : ''
          }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
      }
    }

    // 2) Facebook Marketplace přes Apify (1 detail dotaz, jen pokud je APIFY_TOKEN v Supabase Secrets)
    if (host.includes('facebook.com') || host.includes('fb.com')) {
      const apifyToken = (Deno.env.get('APIFY_TOKEN') || '').trim();
      if (!apifyToken) {
        return new Response(
          JSON.stringify({ error: 'Facebook vyžaduje APIFY_TOKEN v Supabase Secrets.', blockedReason: 'facebook_login_wall' }),
          { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      const apifyRes = await fetch(
        `https://api.apify.com/v2/acts/apify~facebook-marketplace-scraper/run-sync-get-dataset-items?token=${encodeURIComponent(apifyToken)}&timeout=35`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            startUrls: [{ url: target.href }],
            resultsLimit: 1,
            includeListingDetails: true
          })
        }
      );
      if (!apifyRes.ok) {
        return new Response(JSON.stringify({ error: `Apify HTTP ${apifyRes.status}` }), {
          status: 502,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
      const rows = await apifyRes.json();
      const row = Array.isArray(rows) ? rows[0] : null;
      if (!row) {
        return new Response(JSON.stringify({ error: 'Inzerát se na FB nepodařilo načíst.' }), {
          status: 404,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
      const priceObj = row.listing_price || row.listingPrice;
      const priceText = priceObj?.formatted_amount || (priceObj?.amount ? `${priceObj.amount} ${priceObj.currency || 'CZK'}` : '');
      const imageUrl = row.listingPhotos?.[0]?.image?.uri || row.primary_listing_photo?.image?.uri || null;
      const description = typeof row.description === 'string'
        ? row.description
        : (row.description?.text || row.redacted_description?.text || '');
      return new Response(JSON.stringify({
        title: String(row.listingTitle || row.marketplace_listing_title || row.title || '').trim(),
        description: String(description || '').trim(),
        priceText,
        imageUrl,
        postedDateText: row.timestamp ? String(row.timestamp).slice(0, 10) : ''
      }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 3) Bazoš, eBay a běžné HTML inzeráty
    const res = await fetch(target.href, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'cs-CZ,cs;q=0.9,en;q=0.8'
      }
    });

    if (!res.ok) {
      return new Response(JSON.stringify({ error: `HTTP ${res.status}` }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const html = await res.text();
    const meta = (prop: string) => {
      const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i'))
        || html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, 'i'));
      return m ? decodeEntities(m[1]).trim() : '';
    };

    const ld = extractJsonLdProduct(html);
    const h1 = html.match(/<h1[^>]*class=["'][^"']*nadpisdetail[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i)
      || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const title = (h1 ? stripTags(h1[1]) : (ld?.title || meta('og:title')))
      .replace(/\s*[-|–]\s*(?:Bazo[sš]\.cz|Sbazar\.cz|eBay(?:\.[a-z.]+)?).*$/i, '')
      .trim();

    const desc = html.match(/<div[^>]*class=["'][^"']*popisdetail[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    const description = desc
      ? stripTags(desc[1].replace(/<br\s*\/?>/gi, '\n'))
      : (ld?.description || meta('og:description') || meta('description'));

    const priceCell = html.match(/Cena:\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
    const priceText = priceCell ? stripTags(priceCell[1]) : (ld?.priceText || meta('product:price:amount') || '');
    const imageUrl = meta('og:image') || ld?.imageUrl || null;
    const dateMatch = html.match(/\[(\d{1,2}\.\s*\d{1,2}\.\s*\d{4})\]/);
    const postedDateText = dateMatch ? dateMatch[1].replace(/\s+/g, '') : '';
    const viewsMatch = html.match(/class=["']?inzeratyview["']?[^>]*>([\d\s\u00a0]+)\s*x/i);
    const viewsCount = viewsMatch ? Number.parseInt(viewsMatch[1].replace(/[^\d]/g, ''), 10) : null;

    return new Response(JSON.stringify({ title, description, priceText, imageUrl, postedDateText, viewsCount }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err?.message || 'Chyba načtení odkazu' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
