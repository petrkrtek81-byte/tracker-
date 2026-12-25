// Volitelná Supabase Edge Function pro stažení odkazu inzerátu (řeší CORS omezení prohlížeče).
// Nasazení: supabase functions deploy fetch-listing --no-verify-jwt

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function decodeEntities(str = '') {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function stripTags(html = '') {
  return decodeEntities(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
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

    const res = await fetch(target.href, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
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

    const h1 = html.match(/<h1[^>]*class=["'][^"']*nadpisdetail[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i)
      || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const title = h1 ? stripTags(h1[1]) : meta('og:title');

    const desc = html.match(/<div[^>]*class=["'][^"']*popisdetail[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    const description = desc
      ? stripTags(desc[1].replace(/<br\s*\/?>/gi, '\n'))
      : (meta('og:description') || meta('description'));

    const priceCell = html.match(/Cena:\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
    const priceText = priceCell ? stripTags(priceCell[1]) : (meta('product:price:amount') || '');
    const imageUrl = meta('og:image') || null;

    return new Response(JSON.stringify({ title, description, priceText, imageUrl }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err?.message || 'Chyba načtení odkazu' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
