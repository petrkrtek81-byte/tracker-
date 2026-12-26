/**
 * Volitelný AI analyzátor přes Gemini (GEMINI_API_KEY) nebo OpenAI (OPENAI_API_KEY).
 * Vrací striktní JSON a bezpečně obohacuje deterministické vyhodnocení z katalogu.
 */

import { mergeSeasonalAiEstimate } from '../../docs/shared/valuation.js';

const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const OPENAI_ENDPOINT = 'https://api.openai.com/v1/chat/completions';

function buildPrompt(listing, mode, deterministicEval, hasImage = false) {
  const imageInstruction = hasImage
    ? '\nMáš k dispozici i přiloženou fotku inzerátu — ověř z ní vizuální stav, kompletnost a případné vady.'
    : '';
  const ageMeta = deterministicEval?.listingAge;
  const ageLine = ageMeta && Number.isFinite(ageMeta.ageDays)
    ? `\nStáří inzerátu: ${ageMeta.ageText}${ageMeta.postedDateText ? ` (datum ${ageMeta.postedDateText})` : ''}${Number.isFinite(ageMeta.viewsCount) ? `, zhlédnutí: ${ageMeta.viewsCount}×` : ''}${ageMeta.isStaleMegaRedFlag ? ' — POZOR: vychází extrémně levně, přesto dlouho leží bez kupce!' : ageMeta.isNegotiable ? ' — leží déle, prodejce může slevit.' : ''}`
    : '';
  const baseInfo = `Titulek: ${listing.title}\nCena v Kč: ${deterministicEval.buyPriceCzk ?? 'neuvedena'}${ageLine}\nPopis:\n${(listing.description || '').slice(0, 1400)}${imageInstruction}`;

  if (mode === 'pc_flip') {
    return `Jsi český expert na bazarový PC hardware. Oceňuj přísně konzervativně dle reálných prodejních cen (žádné přepálené odhady, ignoruj marketing typu "podobná RTX") a uveď rozdíl prodejní ceny v zimě vs. na jaře. Pokud jde pouze o samotný díl, prázdnou skříň, krabici, zálohovou cenu nebo pokud je mega levné PC v inzerci podezřele dlouho bez kupce (skrytá vada/podvod), nastav isRedFlag: true (nebo isCompletePc: false u nekompletního dílu). Vrať POUZE validní JSON objekt bez markdownu.
${baseInfo}

Vrať JSON přesně s těmito klíči:
{
  "isCompletePc": boolean,
  "cpu": "string nebo null",
  "gpu": "string nebo null",
  "ram": "string nebo null",
  "storage": "string nebo null",
  "motherboard": "string nebo null",
  "psu": "string nebo null",
  "case": "string nebo null",
  "estimatedReleaseYear": number nebo null,
  "wholePcEstimateCzk": number,
  "partsSumEstimateCzk": number,
  "winterPriceCzk": number,
  "springPriceCzk": number,
  "seasonalNoteCs": "stručně zima vs. jaro pro toto PC max 140 znaků",
  "recommendation": "Prodat v celku" | "Rozprodat na díly" | "Nevýhodné",
  "isRedFlag": boolean,
  "noteCs": "stručný český komentář (vč. stáří inzerátu/rizika) max 180 znaků"
}`;
  }

  if (mode === 'moto_cross') {
    return `Jsi český expert na motocross a enduro motorky (KTM, Husqvarna, GasGas, Honda CRF, Yamaha YZ). Ignoruj spam slova ("podobné...") na konci popisu, zkontroluj fotku, text i stáří inzerátu (pokud je motorka nápadně levná a visí týdny či měsíce, ověř skrytou závadu, splátky nebo podezřelý popis), oceňuj realisticky dle ČR bazarů a zvlášť uveď za kolik se tento stroj prodává v zimě (mimo sezónu XI–II) oproti jaru (III–VI, kdy ceny výrazně rostou). Vrať POUZE validní JSON objekt.
${baseInfo}

Vrať JSON přesně s těmito klíči:
{
  "isCompleteCrossBike": boolean,
  "rejectReason": "string nebo null pokud jde o díly, výfuk, plasty, helmy, boty, pitbike, skútr nebo silniční moto",
  "brand": "string nebo null",
  "model": "string nebo null",
  "displacementCc": number nebo null,
  "year": number nebo null,
  "mth": number nebo null,
  "isNonRunning": boolean,
  "visualCondition": "Výborný / zachovalý" | "Běžné opotřebení" | "Horší vzhled / kosmetika" | "Neuvedeno",
  "marketAvgCzk": number,
  "winterPriceCzk": number,
  "springPriceCzk": number,
  "seasonalNoteCs": "za kolik a proč se liší prodej v zimě vs. na jaře max 160 znaků",
  "noteCs": "stručný český komentář vč. stavu z fotky a stáří max 180 znaků"
}`;
  }

  return `Oceňuj přísně realisticky dle běžných českých bazarových cen (Bazoš/Sbazar) pro rychlý prodej, zkontroluj fotku, text, jak dlouho inzerát visí i rozdíl prodejní ceny v zimě vs. na jaře, a vrať POUZE validní JSON:
${baseInfo}
{
  "estimatedMarketValueCzk": number,
  "winterPriceCzk": number,
  "springPriceCzk": number,
  "seasonalNoteCs": "stručně zima vs. jaro max 150 znaků",
  "isGoodDeal": boolean,
  "noteCs": "stručný český komentář max 180 znaků"
}`;
}

export function extractJsonFromLlmText(text) {
  if (!text) return null;
  const cleaned = String(text)
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

export class LlmAnalyzer {
  constructor(options = {}) {
    this.fetch = options.fetch || globalThis.fetch;
    this.geminiKey = options.geminiKey ?? process.env.GEMINI_API_KEY ?? '';
    this.openaiKey = options.openaiKey ?? process.env.OPENAI_API_KEY ?? '';
    this.geminiModel = options.geminiModel || process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    this.openaiModel = options.openaiModel || process.env.OPENAI_MODEL || 'gpt-4o-mini';
    this.includeImage = options.includeImage !== false;
    this.timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 12_000;
    this.totalCallBudgetMs = Number.isFinite(options.totalCallBudgetMs) ? options.totalCallBudgetMs : 28_000;
    this.activeGeminiModel = null;
    this.deadGeminiModels = new Set();
  }

  getProviderName() {
    if (this.geminiKey) return 'gemini';
    if (this.openaiKey) return 'openai';
    return 'catalog-offline';
  }

  async fetchImageAsInlinePart(imageUrl) {
    if (!this.includeImage || !imageUrl || typeof imageUrl !== 'string') return null;
    if (imageUrl.startsWith('data:image/')) {
      const m = imageUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
      if (m && !m[1].includes('svg')) {
        return { inline_data: { mime_type: m[1], data: m[2] } };
      }
      return null;
    }
    if (!/^https?:\/\//i.test(imageUrl)) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await this.fetch(imageUrl, {
        signal: controller.signal,
        headers: { Accept: 'image/jpeg,image/png,image/webp,image/*' }
      });
      if (!res?.ok || typeof res.arrayBuffer !== 'function') return null;
      const mime = String(res.headers?.get?.('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
      if (!mime.startsWith('image/') || mime.includes('svg')) return null;
      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength === 0 || buf.byteLength > 1_800_000) return null;
      return {
        inline_data: {
          mime_type: mime,
          data: Buffer.from(buf).toString('base64')
        }
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async callGemini(prompt, imagePart = null) {
    const parts = imagePart ? [imagePart, { text: prompt }] : [{ text: prompt }];
    const candidates = [...new Set([
      this.activeGeminiModel,
      this.geminiModel,
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash',
      'gemini-3.6-flash',
      'gemini-3.7-flash',
      'gemini-3.8-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.5-flash',
      'gemini-flash-lite-latest',
      'gemini-flash-latest'
    ])].filter((m) => m && !this.deadGeminiModels.has(m));

    const startedCallAt = Date.now();
    let lastErr = null;
    for (const model of candidates) {
      if (Date.now() - startedCallAt > this.totalCallBudgetMs) {
        lastErr = lastErr || new Error('Gemini časový limit vyčerpán');
        break;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const url = `${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(this.geminiKey)}`;
        const res = await this.fetch(url, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: 'application/json'
            }
          })
        });
        if (!res.ok) {
          if (res.status === 404 || res.status === 400) {
            this.deadGeminiModels.add(model);
          }
          lastErr = new Error(`Gemini ${model} HTTP ${res.status}`);
          continue;
        }
        const data = await res.json();
        const respParts = data?.candidates?.[0]?.content?.parts || [];
        const rawText = respParts.find((p) => !p.thought && typeof p.text === 'string')?.text
          || respParts.find((p) => typeof p.text === 'string')?.text
          || '';
        const parsed = extractJsonFromLlmText(rawText);
        if (!parsed || typeof parsed !== 'object') {
          lastErr = new Error(`Gemini ${model} prázdný výstup`);
          continue;
        }
        this.activeGeminiModel = model;
        return parsed;
      } catch (err) {
        lastErr = err;
        continue;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr || new Error('Gemini API nedostupné');
  }

  async callOpenAI(prompt) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetch(OPENAI_ENDPOINT, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${this.openaiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: this.openaiModel,
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: 'Odpovídej výhradně jako validní JSON objekt v češtině.' },
            { role: 'user', content: prompt }
          ]
        })
      });
      if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}`);
      const data = await res.json();
      const rawText = data?.choices?.[0]?.message?.content || '';
      return extractJsonFromLlmText(rawText);
    } finally {
      clearTimeout(timer);
    }
  }

  async analyze(listing, mode, deterministicEval) {
    const provider = this.getProviderName();
    if (provider === 'catalog-offline') {
      return { ...deterministicEval, analysisProvider: 'catalog-offline' };
    }

    try {
      const imagePart = provider === 'gemini' ? await this.fetchImageAsInlinePart(listing.imageUrl) : null;
      const prompt = buildPrompt(listing, mode, deterministicEval, Boolean(imagePart));
      const ai = provider === 'gemini'
        ? await this.callGemini(prompt, imagePart)
        : await this.callOpenAI(prompt);
      if (!ai || typeof ai !== 'object') {
        return { ...deterministicEval, analysisProvider: 'catalog-offline' };
      }

      if (mode === 'pc_flip') {
        if (ai.isCompletePc === false) {
          return {
            ...deterministicEval,
            filteredOut: true,
            filterReason: ai.noteCs || 'Gemini AI vyřadila inzerát — nejde o kompletní PC',
            score: 0,
            aiNote: typeof ai.noteCs === 'string' ? ai.noteCs : null,
            analysisProvider: provider
          };
        }

        // Doplň názvy dílů z AI tam, kde regex nic nenašel, a přidej AI komentář
        const enrichedParts = (deterministicEval.partsBreakdown || []).map((part) => {
          const aiVal = ai[part.key];
          if (part.inferred && typeof aiVal === 'string' && aiVal.trim() && !/null|neuveden/i.test(aiVal)) {
            return { ...part, detectedName: `${aiVal.trim()} (AI)` };
          }
          return part;
        });

        const mergedSeasonal = mergeSeasonalAiEstimate(
          deterministicEval.seasonalPricing,
          ai.winterPriceCzk,
          ai.springPriceCzk,
          ai.seasonalNoteCs,
          deterministicEval.buyPriceCzk,
          provider
        );

        const merged = {
          ...deterministicEval,
          partsBreakdown: enrichedParts,
          seasonalPricing: mergedSeasonal,
          aiNote: typeof ai.noteCs === 'string' ? ai.noteCs : null,
          aiRecommendation: ai.recommendation || null,
          aiPhotoChecked: Boolean(imagePart),
          analysisProvider: provider
        };

        if (ai.isRedFlag) {
          merged.score = Math.min(merged.score, 35);
          merged.recommendation = 'Nevýhodné';
          merged.summaryReason = ai.noteCs || merged.summaryReason;
        } else if (ai.noteCs) {
          merged.summaryReason = `${merged.summaryReason} AI: ${ai.noteCs}`;
        }
        return merged;
      }

      if (mode === 'moto_cross') {
        if (ai.isCompleteCrossBike === false) {
          return {
            ...deterministicEval,
            filteredOut: true,
            filterReason: ai.rejectReason || 'AI označila inzerát jako díl/výbavu mimo cross motorku',
            score: 0,
            aiNote: typeof ai.noteCs === 'string' ? ai.noteCs : null,
            analysisProvider: provider
          };
        }

        let visualCondition = deterministicEval.visualCondition;
        let visualTier = deterministicEval.visualTier;
        if (typeof ai.visualCondition === 'string' && !/neuvedeno/i.test(ai.visualCondition)) {
          const vc = ai.visualCondition.trim();
          const aiTier = /výborn/i.test(vc) ? 'excellent' : /horší|kosmet/i.test(vc) ? 'worn' : 'normal';
          if (!visualTier || visualTier === 'unspecified' || aiTier === 'worn') {
            visualCondition = imagePart ? `${vc} (AI z fotky)` : `${vc} (AI)`;
            visualTier = aiTier;
          }
        }

        const aiNonRunning = ai.isNonRunning === true && !deterministicEval.isNonRunning;
        const nextScore = aiNonRunning
          ? Math.min(deterministicEval.score ?? 50, 38)
          : (deterministicEval.score ?? 50);

        const mergedSeasonal = mergeSeasonalAiEstimate(
          deterministicEval.seasonalPricing,
          ai.winterPriceCzk,
          ai.springPriceCzk,
          ai.seasonalNoteCs,
          deterministicEval.buyPriceCzk,
          provider
        );

        return {
          ...deterministicEval,
          brand: deterministicEval.brand || ai.brand || null,
          model: deterministicEval.model || ai.model || null,
          displacementCc: deterministicEval.displacementCc || (Number.isFinite(ai.displacementCc) ? ai.displacementCc : null),
          year: deterministicEval.year || (Number.isFinite(ai.year) ? ai.year : null),
          mth: deterministicEval.mth ?? (Number.isFinite(ai.mth) ? ai.mth : null),
          visualCondition,
          visualTier,
          isNonRunning: deterministicEval.isNonRunning || Boolean(ai.isNonRunning),
          mechanicalCondition: aiNonRunning ? 'AI odhalila nepojízdnost / nutnou opravu' : deterministicEval.mechanicalCondition,
          recommendation: aiNonRunning ? 'Nepojízdná / nutná oprava' : deterministicEval.recommendation,
          seasonalPricing: mergedSeasonal,
          score: nextScore,
          aiNote: typeof ai.noteCs === 'string' ? ai.noteCs : null,
          aiPhotoChecked: Boolean(imagePart),
          summaryReason: ai.noteCs ? `${deterministicEval.summaryReason} AI: ${ai.noteCs}` : deterministicEval.summaryReason,
          analysisProvider: provider
        };
      }

      const mergedSeasonal = mergeSeasonalAiEstimate(
        deterministicEval.seasonalPricing,
        ai.winterPriceCzk,
        ai.springPriceCzk,
        ai.seasonalNoteCs,
        deterministicEval.buyPriceCzk,
        provider
      );

      return {
        ...deterministicEval,
        seasonalPricing: mergedSeasonal,
        aiNote: typeof ai.noteCs === 'string' ? ai.noteCs : null,
        aiPhotoChecked: Boolean(imagePart),
        analysisProvider: provider
      };
    } catch (err) {
      return {
        ...deterministicEval,
        analysisProvider: 'catalog-offline',
        aiWarning: err.message
      };
    }
  }
}
