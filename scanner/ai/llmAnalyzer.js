/**
 * Volitelný AI analyzátor přes Gemini (GEMINI_API_KEY) nebo OpenAI (OPENAI_API_KEY).
 * Vrací striktní JSON a bezpečně obohacuje deterministické vyhodnocení z katalogu.
 */

const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const OPENAI_ENDPOINT = 'https://api.openai.com/v1/chat/completions';

function buildPrompt(listing, mode, deterministicEval) {
  const baseInfo = `Titulek: ${listing.title}\nCena v Kč: ${deterministicEval.buyPriceCzk ?? 'neuvedena'}\nPopis:\n${(listing.description || '').slice(0, 1400)}`;

  if (mode === 'pc_flip') {
    return `Jsi český expert na bazarový PC hardware. Oceňuj přísně konzervativně dle reálných prodejních cen (žádné přepálené odhady, ignoruj marketing typu "podobná RTX"). Vrať POUZE validní JSON objekt bez markdownu.
${baseInfo}

Vrať JSON přesně s těmito klíči:
{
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
  "recommendation": "Prodat v celku" | "Rozprodat na díly" | "Nevýhodné",
  "isRedFlag": boolean,
  "noteCs": "stručný český komentář max 180 znaků"
}`;
  }

  if (mode === 'moto_cross') {
    return `Jsi český expert na motocross a enduro motorky (KTM, Husqvarna, GasGas, Honda CRF, Yamaha YZ). Ignoruj spam slova ("podobné...") na konci popisu, oceňuj realisticky dle ČR bazarů včetně vzhledu a nepojízdného stavu, a vrať POUZE validní JSON objekt.
${baseInfo}

Vrať JSON přesně s těmito klíči:
{
  "isCompleteCrossBike": boolean,
  "rejectReason": "string nebo null pokud jde o díly, výfuk, plasty, helmu, boty, pitbike, skútr nebo silniční moto",
  "brand": "string nebo null",
  "model": "string nebo null",
  "displacementCc": number nebo null,
  "year": number nebo null,
  "mth": number nebo null,
  "isNonRunning": boolean,
  "visualCondition": "Výborný / zachovalý" | "Běžné opotřebení" | "Horší vzhled / kosmetika" | "Neuvedeno",
  "marketAvgCzk": number,
  "noteCs": "stručný český komentář max 180 znaků"
}`;
  }

  return `Oceňuj přísně realisticky dle běžných českých bazarových cen (Bazoš/Sbazar) pro rychlý prodej a vrať POUZE validní JSON:
${baseInfo}
{
  "estimatedMarketValueCzk": number,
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
    this.geminiModel = options.geminiModel || process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    this.openaiModel = options.openaiModel || process.env.OPENAI_MODEL || 'gpt-4o-mini';
  }

  getProviderName() {
    if (this.geminiKey) return 'gemini';
    if (this.openaiKey) return 'openai';
    return 'catalog-offline';
  }

  async callGemini(prompt) {
    const url = `${GEMINI_ENDPOINT}/${encodeURIComponent(this.geminiModel)}:generateContent?key=${encodeURIComponent(this.geminiKey)}`;
    const res = await this.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json'
        }
      })
    });
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    return extractJsonFromLlmText(rawText);
  }

  async callOpenAI(prompt) {
    const res = await this.fetch(OPENAI_ENDPOINT, {
      method: 'POST',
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
  }

  async analyze(listing, mode, deterministicEval) {
    const provider = this.getProviderName();
    if (provider === 'catalog-offline') {
      return { ...deterministicEval, analysisProvider: 'catalog-offline' };
    }

    try {
      const prompt = buildPrompt(listing, mode, deterministicEval);
      const ai = provider === 'gemini' ? await this.callGemini(prompt) : await this.callOpenAI(prompt);
      if (!ai || typeof ai !== 'object') {
        return { ...deterministicEval, analysisProvider: 'catalog-offline' };
      }

      if (mode === 'pc_flip') {
        // Doplň názvy dílů z AI tam, kde regex nic nenašel, a přidej AI komentář
        const enrichedParts = (deterministicEval.partsBreakdown || []).map((part) => {
          const aiVal = ai[part.key];
          if (part.inferred && typeof aiVal === 'string' && aiVal.trim() && !/null|neuveden/i.test(aiVal)) {
            return { ...part, detectedName: `${aiVal.trim()} (AI)` };
          }
          return part;
        });

        const merged = {
          ...deterministicEval,
          partsBreakdown: enrichedParts,
          aiNote: typeof ai.noteCs === 'string' ? ai.noteCs : null,
          aiRecommendation: ai.recommendation || null,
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
            analysisProvider: provider
          };
        }
        return {
          ...deterministicEval,
          brand: deterministicEval.brand || ai.brand || null,
          model: deterministicEval.model || ai.model || null,
          displacementCc: deterministicEval.displacementCc || (Number.isFinite(ai.displacementCc) ? ai.displacementCc : null),
          year: deterministicEval.year || (Number.isFinite(ai.year) ? ai.year : null),
          mth: deterministicEval.mth ?? (Number.isFinite(ai.mth) ? ai.mth : null),
          aiNote: typeof ai.noteCs === 'string' ? ai.noteCs : null,
          analysisProvider: provider
        };
      }

      return {
        ...deterministicEval,
        aiNote: typeof ai.noteCs === 'string' ? ai.noteCs : null,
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
