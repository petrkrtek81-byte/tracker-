/**
 * Filtry pro odstranění šumu a nechtěných inzerátů (Cross Motorky, Levné PC, Obecné).
 */

export function normalizeText(value) {
  if (!value) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function isWtbListing(title = '', description = '') {
  const titleNorm = normalizeText(title);
  const descHead = normalizeText(description).slice(0, 140);
  const wtbRegex = /^(?:koupim|shanim|poptavam|hledam\s+ke\s+koupi)\b|\b(?:koupim\s+(?:pc|herni|pocitac|ktm|motorku|cross|enduro|grafickou|rtx|gtx)|shanim\s+(?:pc|ktm|motorku|enduro))/;
  return wtbRegex.test(titleNorm) || /^(?:koupim|shanim|poptavam)\b/.test(descHead);
}

function matchesAnyKeyword(textNorm, keywords = []) {
  for (const kw of keywords) {
    const kwNorm = normalizeText(kw);
    if (!kwNorm) continue;
    if (textNorm.includes(kwNorm)) return kw;
  }
  return null;
}

const MOTO_HARD_DISQUALIFIERS = [
  // Pitbikes a čínské/dětské stroje
  'pitbike', 'pit bike', 'pit-bike', 'minicross', 'mini cross', 'pocket bike', 'minibike',
  'ctyrkolka', 'ctyrkolku', 'atv', 'kayo', 'stomp', 'wpb', 'apollo', 'x-moto', 'xmoto', 'xmotos',
  'loncin', 'lifan', 'zongshen', 'bashan', 'shineray', 'leramotors', 'bemi', 'nitro motors',
  'hengjian', 'rfz', 'minirocket', 'kove',
  'cinska cross', 'cinsky cross', 'cinska detska', 'detska elektro', 'detska ctyrkolka',
  // Skútry a mopedy
  'skutr', 'scooter', 'babetta', 'babeta', 'pionyr', 'simson', 'vespa', 'piaggio',
  'burgman', 'pcx', 'nmax', 'aerox', 'malaguti', 'keeway', 'stadion', 'mustang',
  // Silniční a cestovní motorky (vč. silničních KTM Duke / RC / Adventure)
  'silnicni', 'naked', 'supersport', 'chopper', 'cruiser', 'cafe racer', 'cestovni',
  'duke 125', 'duke 200', 'duke 390', 'duke 690', 'duke 790', 'duke 890', 'super duke', 'superduke',
  'rc 125', 'rc 390', 'rc8', 'adventure', 'cbr', 'cb500', 'cb650', 'hornet', 'bandit',
  'fazer', 'mt-07', 'mt07', 'mt-09', 'mt09', 'gsx-r', 'gsxr', 'yzf-r1', 'yzf-r6',
  'ninja', 'z750', 'z900', 'sv650', 'panigale', 'harley', 'jawa 350', 'jawa 50'
];

const MOTO_TITLE_PART_OR_GEAR_PATTERNS = [
  /\b(?:nahradni\s*dily|dily\s+na|dily\s+z|na\s*dily|rozprodam)\b/,
  /^(?:vyfuk|koncovka|svod|plasty|blatnik|kapotaz|sada\s+plastu|kolo|kola|rafek|rafky|pneu|pneumatika|plast|duse|motor|valec|pist|klikovka|ojnice|prevodovka|spojka|karburator|vidlice|tlumic|tlumice|chladic|sedlo|nadrz|polepy|riditka|stator|rotor|zapalovani|cdi|starter|packa|packy|stupacky|kotouc|brzdic|kryt|stojan|retez|rozeta|helma|prilba|boty|motoboty|kalhoty|dres|kombineza|rukavice|bryle|chranic|chranice|krunyr|obleceni|vozik|nosic)\b/,
  /\b(?:helma|prilba|motoboty|boty\s+na\s+moto|kombineza|dres|chranic\s+patere|krunyr|obleceni\s+na\s+moto)\b/,
  /\b(?:vyfuk\s+(?:akrapovic|fmf|hgs|pro\s*circuit)|koncovka\s+vyfuku|sada\s+plastu|predni\s+vidlice|zadni\s+tlumic|laděny\s+vyfuk|ladeny\s+vyfuk)\b/
];

const MOTO_DESC_PART_ONLY_PATTERNS = [
  /\b(?:rozprodam\s+(?:na\s+)?dily|prodam\s+(?:nahradni\s+)?dily|pouze\s+dily|cena\s+za\s+kus|prodam\s+vyfuk|prodam\s+plasty|prodam\s+helmu|prodam\s+boty)\b/
];

const MOTO_POSITIVE_SIGNAL = /\b(?:ktm\s*(?:sx|sxf|sx-f|exc|excf|exc-f|xc|xc-w|xcw|freeride)|husqvarna\s*(?:tc|fc|te|fe)|gas\s*gas\s*(?:mc|ec)|honda\s*(?:crf|cr\s*\d)|yamaha\s*(?:yz|yzf|wr\s*\d)|kawasaki\s*(?:kx|kxf)|suzuki\s*(?:rm|rmz|rm-z)|beta\s*rr|sherco\s*se|tm\s*racing|fantic|motokros|motocross|enduro)\b/;

/**
 * Přísný filtr pro režim Cross Motorky (odstraní díly, výfuky, plasty, helmy, boty, pitbiky, skútry, silniční moto).
 */
export function filterMotoCrossListing(listing, watchlist = {}) {
  const titleNorm = normalizeText(listing.title);
  const descNorm = normalizeText(listing.description);
  const fullNorm = `${titleNorm} ${descNorm}`.trim();

  if (isWtbListing(listing.title, listing.description)) {
    return { accepted: false, reason: 'Poptávkový inzerát (Koupím/Sháním)' };
  }

  for (const kw of MOTO_HARD_DISQUALIFIERS) {
    if (fullNorm.includes(kw)) {
      return { accepted: false, reason: `Vyloučená kategorie (${kw})` };
    }
  }

  for (const rx of MOTO_TITLE_PART_OR_GEAR_PATTERNS) {
    if (rx.test(titleNorm)) {
      return { accepted: false, reason: 'Samostatný díl, výfuk, plasty nebo výbava/oblečení' };
    }
  }

  for (const rx of MOTO_DESC_PART_ONLY_PATTERNS) {
    if (rx.test(descNorm)) {
      return { accepted: false, reason: 'Rozprodej na díly nebo samostatné příslušenství' };
    }
  }

  // Příliš nízká cena u inzerátu bez jasného kontextu celé motorky (typicky díly/oblečení/1 Kč)
  if (Number.isFinite(listing.priceCzk) && listing.priceCzk > 0 && listing.priceCzk < 15000) {
    return { accepted: false, reason: `Podezřele nízká cena (${listing.priceCzk} Kč – pravděpodobně díl nebo výbava)` };
  }

  if (!MOTO_POSITIVE_SIGNAL.test(fullNorm)) {
    return { accepted: false, reason: 'Chybí potvrzený cross/enduro model (KTM, Husqvarna, GasGas, CRF, YZ, apod.)' };
  }

  const excludedKw = matchesAnyKeyword(fullNorm, watchlist.excludeKeywords);
  if (excludedKw) {
    return { accepted: false, reason: `Vyloučené klíčové slovo (${excludedKw})` };
  }

  if (Number.isFinite(listing.priceCzk) && listing.priceCzk > 0) {
    if (watchlist.minPriceCzk && listing.priceCzk < watchlist.minPriceCzk) {
      return { accepted: false, reason: `Cena pod limitem (${listing.priceCzk} < ${watchlist.minPriceCzk} Kč)` };
    }
    if (watchlist.maxPriceCzk && listing.priceCzk > watchlist.maxPriceCzk) {
      return { accepted: false, reason: `Cena nad stropem (${listing.priceCzk} > ${watchlist.maxPriceCzk} Kč)` };
    }
  }

  return { accepted: true, reason: null };
}

export function filterPcFlipListing(listing, watchlist = {}) {
  const titleNorm = normalizeText(listing.title);
  const fullNorm = `${titleNorm} ${normalizeText(listing.description)}`.trim();

  if (isWtbListing(listing.title, listing.description)) {
    return { accepted: false, reason: 'Poptávkový inzerát (Koupím/Sháním)' };
  }

  const laptopOrStandalone = [
    'notebook', 'macbook', 'ultrabook', 'thinkpad', 'elitebook', 'probook',
    'ipad', 'tablet', 'prazdna skrin', 'prazdna krabice', 'jen skrin',
    'samotna skrin', 'nabijeci adapter', 'klavesnice a mys'
  ];
  for (const kw of laptopOrStandalone) {
    if (titleNorm.includes(kw)) {
      return { accepted: false, reason: `Mimo stolní PC (${kw})` };
    }
  }

  const excludedKw = matchesAnyKeyword(fullNorm, watchlist.excludeKeywords);
  if (excludedKw) {
    return { accepted: false, reason: `Vyloučené klíčové slovo (${excludedKw})` };
  }

  if (Number.isFinite(listing.priceCzk) && listing.priceCzk > 0) {
    if (watchlist.minPriceCzk && listing.priceCzk < watchlist.minPriceCzk) {
      return { accepted: false, reason: `Cena pod limitem (${listing.priceCzk} < ${watchlist.minPriceCzk} Kč)` };
    }
    if (watchlist.maxPriceCzk && listing.priceCzk > watchlist.maxPriceCzk) {
      return { accepted: false, reason: `Cena nad stropem (${listing.priceCzk} > ${watchlist.maxPriceCzk} Kč)` };
    }
  }

  return { accepted: true, reason: null };
}

export function filterGeneralListing(listing, watchlist = {}) {
  const fullNorm = `${normalizeText(listing.title)} ${normalizeText(listing.description)}`.trim();

  if (isWtbListing(listing.title, listing.description)) {
    return { accepted: false, reason: 'Poptávkový inzerát (Koupím/Sháním)' };
  }

  const excludedKw = matchesAnyKeyword(fullNorm, watchlist.excludeKeywords);
  if (excludedKw) {
    return { accepted: false, reason: `Vyloučené klíčové slovo (${excludedKw})` };
  }

  if (Number.isFinite(listing.priceCzk) && listing.priceCzk > 0) {
    if (watchlist.minPriceCzk && listing.priceCzk < watchlist.minPriceCzk) {
      return { accepted: false, reason: `Cena pod limitem (${listing.priceCzk} < ${watchlist.minPriceCzk} Kč)` };
    }
    if (watchlist.maxPriceCzk && listing.priceCzk > watchlist.maxPriceCzk) {
      return { accepted: false, reason: `Cena nad stropem (${listing.priceCzk} > ${watchlist.maxPriceCzk} Kč)` };
    }
  }

  return { accepted: true, reason: null };
}

export function filterListingByMode(listing, watchlist = {}) {
  if (watchlist.mode === 'moto_cross') {
    return filterMotoCrossListing(listing, watchlist);
  }
  if (watchlist.mode === 'pc_flip') {
    return filterPcFlipListing(listing, watchlist);
  }
  return filterGeneralListing(listing, watchlist);
}
