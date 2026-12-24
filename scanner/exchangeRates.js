import { DEFAULT_RATES } from '../docs/shared/currency.js';

const CNB_DAILY_URL = 'https://www.cnb.cz/cs/financni-trhy/devizovy-trh/kurzy-devizoveho-trhu/kurzy-devizoveho-trhu/denni_kurz.txt';

export function parseCnbRatesText(text) {
  const rates = { ...DEFAULT_RATES };
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const parts = line.split('|');
    if (parts.length !== 5) continue;
    const amount = Number.parseFloat(parts[2].replace(',', '.'));
    const code = parts[3].trim().toUpperCase();
    const rate = Number.parseFloat(parts[4].replace(',', '.'));
    if (Number.isFinite(amount) && amount > 0 && Number.isFinite(rate) && rate > 0) {
      rates[code] = Number((rate / amount).toFixed(4));
    }
  }
  return rates;
}

export async function fetchExchangeRates(fetchImpl = fetch) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetchImpl(CNB_DAILY_URL, {
      signal: controller.signal,
      headers: { 'User-Agent': 'DealRadarCZ/1.0' }
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.text();
    const rates = parseCnbRatesText(body);
    return { rates, source: 'cnb', fetchedAt: new Date().toISOString() };
  } catch {
    return { rates: { ...DEFAULT_RATES }, source: 'fallback', fetchedAt: new Date().toISOString() };
  }
}
