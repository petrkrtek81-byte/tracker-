/**
 * Sdílený modul pro parsování a přepočet měn do CZK.
 * Funguje v Node.js 22 i přímo v prohlížeči (PWA offline).
 */

export const DEFAULT_RATES = {
  CZK: 1,
  EUR: 25.2,
  USD: 23.5,
  GBP: 29.8,
  PLN: 5.9,
  CHF: 26.6
};

export function normalizeCurrencyCode(raw) {
  if (!raw) return 'CZK';
  const s = String(raw).trim().toUpperCase();
  if (s === 'KČ' || s === 'KC' || s === 'CZK') return 'CZK';
  if (s === '€' || s === 'EUR') return 'EUR';
  if (s === '$' || s === 'USD' || s === 'US$') return 'USD';
  if (s === '£' || s === 'GBP') return 'GBP';
  if (s === 'ZŁ' || s === 'ZL' || s === 'PLN') return 'PLN';
  if (s === 'CHF') return 'CHF';
  return DEFAULT_RATES[s] ? s : 'CZK';
}

export function convertToCzk(amount, currency = 'CZK', rates = DEFAULT_RATES) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num < 0) return null;
  const code = normalizeCurrencyCode(currency);
  const rate = Number(rates?.[code] ?? DEFAULT_RATES[code] ?? 1);
  return Math.round(num * rate);
}

export function parseLocaleNumber(numStr) {
  if (typeof numStr === 'number') {
    return Number.isFinite(numStr) ? numStr : null;
  }
  if (!numStr) return null;
  let clean = String(numStr)
    .replace(/[\u00a0\u202f\s]/g, '')
    .replace(/,-$/g, '')
    .trim();

  if (!clean) return null;

  // Pokud obsahuje tečku i čárku, poslední oddělovač s 1-2 číslicemi na konci je desetinný
  if (clean.includes('.') && clean.includes(',')) {
    const lastDot = clean.lastIndexOf('.');
    const lastComma = clean.lastIndexOf(',');
    if (lastComma > lastDot) {
      clean = clean.replace(/\./g, '').replace(',', '.');
    } else {
      clean = clean.replace(/,/g, '');
    }
  } else if (clean.includes(',')) {
    const parts = clean.split(',');
    if (parts.length === 2 && parts[1].length <= 2) {
      clean = `${parts[0]}.${parts[1]}`;
    } else {
      clean = clean.replace(/,/g, '');
    }
  } else if (clean.includes('.')) {
    const parts = clean.split('.');
    if (parts.length === 2 && parts[1].length <= 2) {
      // desetinná tečka (např. 450.50)
    } else {
      clean = clean.replace(/\./g, '');
    }
  }

  const parsed = Number.parseFloat(clean);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Vyparsuje cenu z hlavičky inzerátu nebo z textu (CZK, EUR, USD, GBP).
 */
export function parsePriceFromText(rawText, defaultCurrency = 'CZK', rates = DEFAULT_RATES) {
  if (rawText === null || rawText === undefined) {
    return { amount: null, currency: defaultCurrency, amountCzk: null, rawText: '', isNegotiable: false, isUnknown: true };
  }

  if (typeof rawText === 'number') {
    const amountCzk = convertToCzk(rawText, defaultCurrency, rates);
    return {
      amount: rawText,
      currency: normalizeCurrencyCode(defaultCurrency),
      amountCzk,
      rawText: String(rawText),
      isNegotiable: false,
      isUnknown: amountCzk === null
    };
  }

  const text = String(rawText).trim();
  const lower = text.toLowerCase();

  if (!text) {
    return { amount: null, currency: defaultCurrency, amountCzk: null, rawText: text, isNegotiable: false, isUnknown: true };
  }

  if (/^(v\s*textu|dohodou|nabídněte|nabidnete|cena\s*v\s*textu|neuvedena)$/i.test(lower)) {
    return {
      amount: null,
      currency: normalizeCurrencyCode(defaultCurrency),
      amountCzk: null,
      rawText: text,
      isNegotiable: /dohodou|nabídněte|nabidnete/i.test(lower),
      isUnknown: true
    };
  }

  if (/^zdarma$/i.test(lower)) {
    return { amount: 0, currency: 'CZK', amountCzk: 0, rawText: text, isNegotiable: false, isUnknown: false };
  }

  // Hledání explicitní měny s číslem
  const patterns = [
    // Prefixové symboly / kódy: € 450, EUR 450.00, $399, GBP 250, £ 299
    { regex: /(EUR|USD|GBP|PLN|CHF|€|\$|£)\s*([0-9][0-9\s\u00a0.,]*)/i, groupCur: 1, groupNum: 2 },
    // Suffixové měny: 12 500 Kč, 12.500,-, 450 €, 450 EUR
    { regex: /([0-9][0-9\s\u00a0.,]*)\s*(Kč|Kc|CZK|EUR|USD|GBP|PLN|CHF|€|\$|£|,-)/i, groupNum: 1, groupCur: 2 }
  ];

  for (const { regex, groupNum, groupCur } of patterns) {
    const m = text.match(regex);
    if (m) {
      const amount = parseLocaleNumber(m[groupNum]);
      if (amount !== null) {
        const curRaw = m[groupCur] === ',-' ? 'CZK' : m[groupCur];
        const currency = normalizeCurrencyCode(curRaw);
        return {
          amount,
          currency,
          amountCzk: convertToCzk(amount, currency, rates),
          rawText: text,
          isNegotiable: /dohod|sleva|možná/i.test(lower),
          isUnknown: false
        };
      }
    }
  }

  // Čisté číslo bez měny
  const bareNumMatch = text.match(/^([0-9][0-9\s\u00a0.,]*)$/);
  if (bareNumMatch) {
    const amount = parseLocaleNumber(bareNumMatch[1]);
    if (amount !== null) {
      const currency = normalizeCurrencyCode(defaultCurrency);
      return {
        amount,
        currency,
        amountCzk: convertToCzk(amount, currency, rates),
        rawText: text,
        isNegotiable: false,
        isUnknown: false
      };
    }
  }

  return {
    amount: null,
    currency: normalizeCurrencyCode(defaultCurrency),
    amountCzk: null,
    rawText: text,
    isNegotiable: /dohod/i.test(lower),
    isUnknown: true
  };
}

/**
 * Zkusí vytáhnout cenu z popisu inzerátu (užitečné když Bazoš hlavička má "V textu" nebo FB má text v popisu).
 */
export function extractPriceFromDescription(text, defaultCurrency = 'CZK', rates = DEFAULT_RATES) {
  if (!text) return null;
  const str = String(text);

  // Hledej explicitní kontext "cena", "prodám za", "za X Kč"
  const contextualPatterns = [
    /(?:cena|prod[áa]m\s+za|nech[áa]m\s+za|představa|predstava|za\s+celek)\s*[:\-]?\s*([0-9][0-9\s\u00a0.,]{1,12})\s*(Kč|Kc|CZK|EUR|USD|GBP|€|\$|£|,-|tis\.?|tisíc)/i,
    /([0-9][0-9\s\u00a0.,]{2,12})\s*(Kč|Kc|CZK|€|EUR|GBP|£|USD|\$)/i,
    /(EUR|€|\$|£)\s*([0-9][0-9\s\u00a0.,]{1,10})/i
  ];

  for (let i = 0; i < contextualPatterns.length; i++) {
    const m = str.match(contextualPatterns[i]);
    if (!m) continue;
    let rawNum = i === 2 ? m[2] : m[1];
    let rawCur = i === 2 ? m[1] : m[2];
    let num = parseLocaleNumber(rawNum);
    if (num === null) continue;

    if (/tis/i.test(rawCur)) {
      num = num * 1000;
      rawCur = 'CZK';
    }
    if (rawCur === ',-') rawCur = 'CZK';

    const currency = normalizeCurrencyCode(rawCur || defaultCurrency);
    const amountCzk = convertToCzk(num, currency, rates);
    if (amountCzk !== null && amountCzk >= 100 && amountCzk <= 2_000_000) {
      return {
        amount: num,
        currency,
        amountCzk,
        rawText: m[0].trim(),
        isNegotiable: false,
        isUnknown: false
      };
    }
  }

  return null;
}

export function formatCzk(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return 'Neuvedeno';
  return `${new Intl.NumberFormat('cs-CZ').format(Math.round(Number(value)))} Kč`;
}
