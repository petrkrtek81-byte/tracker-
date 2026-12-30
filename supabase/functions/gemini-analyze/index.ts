// Supabase Edge Function proxy pro bezpečné volání Gemini AI z PWA prohlížeče
// bez zveřejnění GEMINI_API_KEY na GitHub Pages.
// Nasazení: supabase functions deploy gemini-analyze --no-verify-jwt
// Tajný klíč: supabase secrets set GEMINI_API_KEY=...

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
};

const MODELS = [
  'gemini-2.5-flash',
  'gemini-3.5-flash',
  'gemini-2.0-flash',
  'gemini-2.5-flash-lite',
  'gemini-3.5-flash-lite',
  'gemini-flash-latest',
  'gemini-flash-lite-latest'
];

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const apiKey = (Deno.env.get('GEMINI_API_KEY') || '').trim();

  if (req.method === 'GET') {
    return new Response(
      JSON.stringify({ ok: Boolean(apiKey), configured: Boolean(apiKey), service: 'gemini-analyze' }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  if (!apiKey) {
    return new Response(
      JSON.stringify({ error: 'GEMINI_API_KEY není nastaven v Supabase Secrets.' }),
      { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  try {
    const body = await req.json();
    const contents = Array.isArray(body?.contents)
      ? body.contents
      : Array.isArray(body?.parts)
        ? [{ parts: body.parts }]
        : null;

    if (!contents) {
      return new Response(
        JSON.stringify({ error: 'Chybí contents nebo parts v těle požadavku.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const generationConfig = body?.generationConfig || {
      responseMimeType: 'application/json',
      temperature: 0.1
    };

    let lastErr = 'Gemini API nedostupné';
    for (const model of MODELS) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 22_000);
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents, generationConfig })
          }
        );
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          lastErr = `Gemini ${model} HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`;
          continue;
        }
        const payload = await res.json();
        return new Response(JSON.stringify({ ...payload, model }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      } catch (err) {
        lastErr = err?.message || 'Chyba spojení s Gemini';
      } finally {
        clearTimeout(timer);
      }
    }

    return new Response(JSON.stringify({ error: lastErr }), {
      status: 502,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err?.message || 'Neplatný požadavek' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
