/**
 * Sdílený modul pro analýzu stáří inzerátu (jak dlouho visí na bazaru).
 * Rozlišuje dvě zásadní situace:
 *  1) Běžná / lehce výhodná nabídka visí dlouho (≥ 14 dní) -> velký prostor smlouvat cenu dolů.
 *  2) "Mega cheap" nabídka visí podezřele dlouho (≥ 21–45+ dní / půl roku) -> varovný signál
 *     (skrytá vada, záloha/splátky, neaktuální inzerát nebo podvod).
 */

function formatCzkSimple(num) {
  if (!Number.isFinite(num)) return '';
  return `${Math.round(num).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} Kč`;
}

function roundOfferPrice(buyPriceCzk, ageDays) {
  if (!Number.isFinite(buyPriceCzk) || buyPriceCzk <= 0) return null;
  const discountRate = ageDays >= 45 ? 0.17 : ageDays >= 25 ? 0.14 : 0.10;
  const raw = buyPriceCzk * (1 - discountRate);
  const step = buyPriceCzk >= 30000 ? 500 : 100;
  return Math.max(step, Math.round(raw / step) * step);
}

export function formatAgeText(ageDays) {
  if (!Number.isFinite(ageDays) || ageDays < 0) return 'stáří neuvedeno';
  const d = Math.round(ageDays);
  if (d === 0) return 'dnes (0 dní)';
  if (d === 1) return 'včera (1 den)';
  if (d >= 2 && d <= 4) return `${d} dny`;
  if (d < 14) return `${d} dní`;
  if (d < 30) {
    const w = Math.max(2, Math.round(d / 7));
    return `${d} dní (~${w} týd.)`;
  }
  if (d >= 150 && d <= 215) return `${d} dní (~půl roku)`;
  if (d < 365) {
    const m = Math.max(1, Math.round(d / 30));
    return `${d} dní (~${m} měs.)`;
  }
  return `${d} dní (~${(d / 365).toFixed(1)} roku)`;
}

export function parseDateStringToIso(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1) Český formát D.M.YYYY nebo DD.MM. YYYY
  const cz = trimmed.match(/^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})$/);
  if (cz) {
    const day = Number.parseInt(cz[1], 10);
    const month = Number.parseInt(cz[2], 10);
    const year = Number.parseInt(cz[3], 10);
    if (year >= 2015 && year <= 2035 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const ts = Date.UTC(year, month - 1, day, 12, 0, 0);
      if (Number.isFinite(ts)) {
        return {
          iso: new Date(ts).toISOString(),
          ts,
          dateText: `${day}.${month}.${year}`
        };
      }
    }
    return null;
  }

  // 2) ISO datum / timestamp (Sbazar create_date nebo eBay itemCreationDate)
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    const parsedTs = Date.parse(trimmed);
    if (Number.isFinite(parsedTs)) {
      const d = new Date(parsedTs);
      return {
        iso: d.toISOString(),
        ts: parsedTs,
        dateText: `${d.getUTCDate()}.${d.getUTCMonth() + 1}.${d.getUTCFullYear()}`
      };
    }
  }

  return null;
}

export function extractAgeFromText(text = '', nowMs = Date.now()) {
  const str = String(text || '');
  if (!str) return null;

  // Hledej explicitní Bazoš/bazarové datum v textu: [18.12.2026], Vloženo: 18.12.2026 apod.
  const explicitDateMatch =
    str.match(/(?:vloženo|přidáno|zveřejněno|publikováno|ze\s+dne)\s*[:\-]?\s*(\d{1,2}\.\s*\d{1,2}\.\s*\d{4})/i) ||
    str.match(/[\[(](\d{1,2}\.\s*\d{1,2}\.\s*\d{4})[\])]/);
  if (explicitDateMatch) {
    const parsed = parseDateStringToIso(explicitDateMatch[1]);
    if (parsed) {
      const ageDays = Math.max(0, Math.floor((nowMs - parsed.ts) / 86400000));
      return {
        listedAt: parsed.iso,
        postedDateText: parsed.dateText,
        ageDays,
        ageSource: 'text_date'
      };
    }
  }

  // Relativní české formulace z FB Marketplace nebo ručního popisu
  const relDaysRules = [
    { rx: /\b(?:před\s+půl\s+rokem|půl\s+roku\s+(?:starý|v\s+inzerci|vystaveno)|6\s+měsíců)\b/i, days: 180 },
    { rx: /\bpřed\s+(?:rokem|jedním\s+rokem)\b/i, days: 365 },
    { rx: /\b(?:zveřejněno|vloženo|přidáno)?\s*(?:dnes|před\s+\d{1,2}\s*(?:hod(?:inou|inami)?|min(?:utou|utami)?|h))\b/i, days: 0 },
    { rx: /\bvčera\b/i, days: 1 }
  ];
  for (const rule of relDaysRules) {
    if (rule.rx.test(str)) {
      const listedAt = new Date(nowMs - rule.days * 86400000).toISOString();
      return {
        listedAt,
        postedDateText: '',
        ageDays: rule.days,
        ageSource: 'text_relative'
      };
    }
  }

  const numRel = str.match(/(?:před|visí(?:\s+už)?|v\s+inzerci(?:\s+už)?)\s+(\d{1,3})\s+(dnem|dny|dní|týdnem|týdny|týdnů|měsícem|měsíci|měsíců|rokem|lety|let)\b/i);
  if (numRel) {
    const qty = Number.parseInt(numRel[1], 10);
    const unit = numRel[2].toLowerCase();
    let mult = 1;
    if (unit.startsWith('týd')) mult = 7;
    else if (unit.startsWith('měs')) mult = 30;
    else if (unit.startsWith('r') || unit.startsWith('l')) mult = 365;
    const ageDays = Math.min(1825, Math.max(0, qty * mult));
    const listedAt = new Date(nowMs - ageDays * 86400000).toISOString();
    return {
      listedAt,
      postedDateText: '',
      ageDays,
      ageSource: 'text_relative'
    };
  }

  return null;
}

export function parseListingDateInfo(listing = {}, nowMs = Date.now()) {
  if (!listing || typeof listing !== 'object') {
    return { listedAt: null, postedDateText: '', ageDays: null, ageText: 'stáří neuvedeno', ageSource: 'none' };
  }

  // 1) Explicitní ISO datum (Sbazar create_date / eBay itemCreationDate / uložené listedAt)
  if (listing.listedAt) {
    const parsed = parseDateStringToIso(String(listing.listedAt));
    if (parsed) {
      const ageDays = Math.max(0, Math.floor((nowMs - parsed.ts) / 86400000));
      return {
        listedAt: parsed.iso,
        postedDateText: listing.postedDateText || parsed.dateText,
        ageDays,
        ageText: formatAgeText(ageDays),
        ageSource: 'listed_at'
      };
    }
  }

  // 2) Bazoš / eBay postedDateText
  if (listing.postedDateText) {
    const parsed = parseDateStringToIso(String(listing.postedDateText));
    if (parsed) {
      const ageDays = Math.max(0, Math.floor((nowMs - parsed.ts) / 86400000));
      return {
        listedAt: parsed.iso,
        postedDateText: parsed.dateText,
        ageDays,
        ageText: formatAgeText(ageDays),
        ageSource: 'posted_date'
      };
    }
  }

  // 3) Datum nebo relativní čas přímo v textu inzerátu
  const fromText = extractAgeFromText(`${listing.title || ''}\n${listing.description || ''}`, nowMs);
  if (fromText) {
    return {
      ...fromText,
      ageText: formatAgeText(fromText.ageDays)
    };
  }

  // 4) Záložně kdy skener inzerát poprvé spatřil (pokud není stejný den bez data z zdroje)
  if (listing.firstSeenAt) {
    const ts = Date.parse(listing.firstSeenAt);
    if (Number.isFinite(ts)) {
      const ageDays = Math.max(0, Math.floor((nowMs - ts) / 86400000));
      return {
        listedAt: new Date(ts).toISOString(),
        postedDateText: '',
        ageDays,
        ageText: formatAgeText(ageDays),
        ageSource: 'first_seen'
      };
    }
  }

  return { listedAt: null, postedDateText: '', ageDays: null, ageText: 'stáří neuvedeno', ageSource: 'none' };
}

export function analyzeListingAge(listing = {}, evaluation = {}, nowMs = Date.now()) {
  const dateInfo = parseListingDateInfo(listing, nowMs);
  const ageDays = dateInfo.ageDays;
  const viewsCount = Number.isFinite(listing?.viewsCount) ? listing.viewsCount : null;
  const isTop = Boolean(listing?.isTop);

  const buyPriceCzk = evaluation?.buyPriceCzk ?? listing?.priceCzk ?? null;
  const discountPct = Number(evaluation?.discountPct ?? NaN);
  const quickSaleSavingsCzk = Number(evaluation?.quickSaleSavingsCzk ?? NaN);
  const quickSaleProfitCzk = Number(evaluation?.quickSaleProfitCzk ?? NaN);
  const roiPct = Number(evaluation?.roiPct ?? NaN);

  const isMegaCheap = Boolean(
    (Number.isFinite(quickSaleSavingsCzk) && quickSaleSavingsCzk >= 1500) ||
    (Number.isFinite(quickSaleProfitCzk) && quickSaleProfitCzk >= 1200) ||
    (Number.isFinite(discountPct) && discountPct >= 22) ||
    (Number.isFinite(roiPct) && roiPct >= 28)
  );
  const isExtremeSteal = Boolean(
    (Number.isFinite(discountPct) && discountPct >= 30) ||
    (Number.isFinite(quickSaleProfitCzk) && quickSaleProfitCzk >= 4000) ||
    (Number.isFinite(roiPct) && roiPct >= 45)
  );

  let status = 'unknown';
  let badgeVariant = 'neutral';
  let badgeText = '';
  let shortLabel = dateInfo.ageText;
  let note = '';
  let isStaleMegaRedFlag = false;
  let isNegotiable = false;
  let suggestedOfferCzk = null;
  let scoreDelta = 0;

  if (ageDays !== null) {
    // Pokud je inzerát na Bazoši obnovený TOPem a má přes 1000 zhlédnutí přestože je mega cheap, upozorni na to i dříve
    const toppedZombie = Boolean(isTop && viewsCount !== null && viewsCount >= 1000 && isMegaCheap);

    if ((isMegaCheap && ageDays >= 45) || (isExtremeSteal && ageDays >= 21) || (toppedZombie && ageDays >= 7)) {
      status = 'stale_mega_redflag';
      badgeVariant = 'redflag';
      isStaleMegaRedFlag = true;
      isNegotiable = true;
      badgeText = ageDays >= 150
        ? `🚩 Visí ${dateInfo.ageText} i přes obří slevu!`
        : `🚩 Visí ${dateInfo.ageText} přestože je mega cheap`;
      shortLabel = `🚩 ${dateInfo.ageText} (prověřit!)`;
      suggestedOfferCzk = roundOfferPrice(buyPriceCzk, Math.max(ageDays, 25));

      if (ageDays >= 120) {
        scoreDelta = -22;
        note = `POZOR (červená vlajka): Cena vychází extrémně levně (100% prodej / velký zisk), ale inzerát visí už ${dateInfo.ageText}. Proč by ho za tu dobu nikdo nekoupil? Prověř skrytou vadu, neaktuálnost, zálohu/splátky nebo podvod.`;
      } else if (ageDays >= 45) {
        scoreDelta = -15;
        note = `POZOR: Nabídka vychází výrazně pod trhem (mega cheap), ale visí už ${dateInfo.ageText}${viewsCount ? ` (${viewsCount}× zobrazeno)` : ''}. Ověř technický stav a proč se neprodala.`;
      } else {
        scoreDelta = -8;
        note = `Extrémně výhodná cena a v inzerci už ${dateInfo.ageText}${viewsCount ? ` (${viewsCount}× zobrazeno)` : ''} — raději pečlivě ověř stav a důvod prodeje.`;
      }
    } else if (ageDays >= 14) {
      status = 'negotiable';
      badgeVariant = 'negotiable';
      isNegotiable = true;
      suggestedOfferCzk = roundOfferPrice(buyPriceCzk, ageDays);
      badgeText = `💬 Visí ${dateInfo.ageText} · jde smlouvat`;
      shortLabel = `💬 ${dateInfo.ageText} (smlouva)`;
      scoreDelta = ageDays >= 30 ? 3 : 2;
      note = suggestedOfferCzk
        ? `V inzerci už ${dateInfo.ageText} — prodejce čeká na kupce déle a pravděpodobně sleví. Můžeš zkusit nabídnout cca ${formatCzkSimple(suggestedOfferCzk)}.`
        : `V inzerci už ${dateInfo.ageText} — velká šance domluvit slevu oproti původní ceně.`;
    } else if (ageDays <= 2) {
      status = 'fresh';
      badgeVariant = 'fresh';
      badgeText = ageDays === 0 ? '⚡ Čerstvé (dnes)' : ageDays === 1 ? '⚡ Včera (1 den)' : '⚡ Čerstvé (2 dny)';
      shortLabel = dateInfo.ageText;
      note = isMegaCheap ? 'Čerstvý levný nález — pokud sedí stav a fotky, vyplatí se jednat rychle.' : '';
    } else {
      status = 'recent';
      badgeVariant = 'neutral';
      badgeText = `📅 V inzerci ${dateInfo.ageText}`;
      shortLabel = dateInfo.ageText;
      isNegotiable = ageDays >= 10;
      if (isMegaCheap && ageDays >= 7) {
        note = `V inzerci ${dateInfo.ageText} a výrazně pod trhem — při kontaktu ověř dostupnost a stav.`;
      }
    }
  } else if (isTop && viewsCount !== null && viewsCount >= 1000 && isMegaCheap) {
    status = 'stale_mega_redflag';
    badgeVariant = 'redflag';
    isStaleMegaRedFlag = true;
    badgeText = `🚩 TOP · ${viewsCount}× zobrazeno přestože mega cheap`;
    shortLabel = `🚩 ${viewsCount}× zobrazeno`;
    note = `Inzerát je TOPovaný a vidělo ho už ${viewsCount} lidí přestože vychází extrémně levně — pečlivě ověř možný háček.`;
    scoreDelta = -12;
  }

  return {
    listedAt: dateInfo.listedAt,
    postedDateText: dateInfo.postedDateText,
    ageDays,
    ageText: dateInfo.ageText,
    ageSource: dateInfo.ageSource,
    viewsCount,
    isTop,
    isMegaCheap,
    isNegotiable,
    isStaleMegaRedFlag,
    suggestedOfferCzk,
    status,
    badgeVariant,
    badgeText,
    shortLabel,
    note,
    scoreDelta
  };
}
