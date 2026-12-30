/**
 * Filtry pro odstranění šumu a nechtěných inzerátů (Cross Motorky, Levné PC, Obecné).
 */

import { DEFAULT_HOME_POSTAL_CODE, estimateDistanceKmFromHome, isSlovakOrForeignLocation } from './czGeo.js';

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

export function isSoldOrUnavailable(title = '') {
  const titleNorm = normalizeText(title);
  return /(?:^|[\s\-–/(\[])(?:prodano|prodan[ao]|rezervovano|rezervace|smazano|neaktualni)(?:$|[\s\-\])])/i.test(titleNorm);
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
  // Silniční a cestovní motorky (vč. silničních KTM Duke / RC / Adventure / SMC Supermoto)
  'silnicni', 'naked', 'supersport', 'chopper', 'cruiser', 'cafe racer', 'cestovni',
  'duke 125', 'duke 200', 'duke 390', 'duke 690', 'duke 790', 'duke 890', 'super duke', 'superduke',
  'smc 690', 'smc-r', 'smcr', 'smc r', 'supermoto', 'motard',
  'rc 125', 'rc 390', 'rc8', 'adventure', 'cbr', 'cb500', 'cb650', 'hornet', 'bandit',
  'fazer', 'mt-07', 'mt07', 'mt-09', 'mt09', 'gsx-r', 'gsxr', 'yzf-r1', 'yzf-r6',
  'ninja', 'z750', 'z900', 'sv650', 'panigale', 'harley', 'jawa 350', 'jawa 50'
];

const MOTO_TITLE_PART_OR_GEAR_PATTERNS = [
  /\b(?:nahradni\s*dily|dily\s+na|dily\s+z|na\s*dily|rozprodam)\b/,
  /^(?:vyfuk|koncovka|svod|plasty|blatnik|kapotaz|sada\s+plastu|kolo|kola|rafek|rafky|pneu|pneumatika|plast|duse|motor|valec|pist|klikovka|ojnice|prevodovka|spojka|karburator|vidlice|vidlica|tlumic|tlumice|tlmic|tlmice|predne\s+tlmice|zadny\s+tlmic|snezny\s+pas|chladic|sedlo|nadrz|polepy|riditka|stator|rotor|zapalovani|cdi|starter|packa|packy|stupacky|kotouc|brzdic|kryt|stojan|retez|rozeta|helma|prilba|boty|motoboty|kalhoty|dres|kombineza|rukavice|bryle|chranic|chranice|krunyr|obleceni|vozik|nosic)\b/,
  /\b(?:helma|prilba|motoboty|boty\s+na\s+moto|kombineza|dres|chranic\s+patere|krunyr|obleceni\s+na\s+moto|snezny\s+pas|wp\s+xact\s+pro)\b/,
  /\b(?:vyfuk\s+(?:akrapovic|fmf|hgs|pro\s*circuit)|koncovka\s+vyfuku|sada\s+plastu|predni\s+vidlice|predne\s+tlmice|zadni\s+tlumic|ladeny\s+vyfuk)\b/,
  /\b(?:sada\s+kol|zadni\s+kolo|predni\s+kolo|motokola|supermoto\s+kola|enduro\s+kola|cross\s+kola|motokrosov[ae]\s+kola|mx\s+kola|kompletni\s+kola|nahradni\s+kola)\b/,
  /\bkol[ao]?\s+(?:na|pro|z|do)?\s*(?:ktm|husqvarna|gas\s*gas|yamaha|honda|kawasaki|suzuki|beta|sherco|fantic|exc|sx|sxf|crf|yz|yzf)\b/,
  /\b(?:kola|kolo|rafek|rafky|plasty|vyfuk|tlumice|vidlice|sedlo|nadrz|riditka|chladic|pneu)\s*$/
];

const MOTO_DESC_PART_ONLY_PATTERNS = [
  /\b(?:rozprodam\s+(?:na\s+)?dily|prodam\s+(?:nahradni\s+)?dily|pouze\s+dily|cena\s+za\s+kus|prodam\s+vyfuk|prodam\s+plasty|prodam\s+helmu|prodam\s+boty|prodam\s+(?:sadu\s+)?kol|prodam\s+enduro\s+kola|sada\s+enduro\s+kol|pouze\s+kola)\b/
];

const MOTO_POSITIVE_SIGNAL = /\b(?:ktm\s*(?:sx|sxf|sx-f|exc|excf|exc-f|xc|xc-w|xcw|freeride)|husqvarna\s*(?:tc|fc|te|fe)|gas\s*gas\s*(?:mc|ec)|honda\s*(?:crf|cr\s*\d)|yamaha\s*(?:yz|yzf|wr\s*\d)|kawasaki\s*(?:kx|kxf)|suzuki\s*(?:rm|rmz|rm-z)|beta\s*rr|fantic\s*(?:xef|xe|xx)|sherco\s*se|tm\s*racing|motokros|motocross|enduro)\b/;

/**
 * Přísný filtr pro režim Cross Motorky (odstraní díly, výfuky, plasty, helmy, boty, pitbiky, skútry, silniční moto).
 */
export function stripTagSpam(text = '') {
  return String(text || '')
    .replace(/(?:^|\n|\r)\s*(?:podobn[eé]\s*(?:jako|stroje|motorky|inzer[aá]ty)?|tagy|vyhled[aá]v[aá]n[ií]|slova\s+pro\s+vyhled[aá]v[aá]n[ií])\s*[:\-][\s\S]*$/i, '')
    .replace(/\b(?:tagy|keywords)\s*[:\-][^\n]*/gi, '')
    .trim();
}

export function filterMotoCrossListing(listing, watchlist = {}) {
  const titleNorm = normalizeText(listing.title);
  const descClean = stripTagSpam(listing.description);
  const descNorm = normalizeText(descClean);
  const fullNorm = `${titleNorm} ${descNorm}`.trim();

  if (isWtbListing(listing.title, listing.description)) {
    return { accepted: false, reason: 'Poptávkový inzerát (Koupím/Sháním)' };
  }
  if (isSoldOrUnavailable(listing.title)) {
    return { accepted: false, reason: 'Inzerát je již prodán nebo rezervován' };
  }

  if (watchlist.countryFilter === 'CZ' && isSlovakOrForeignLocation(listing.location, listing.url)) {
    return { accepted: false, reason: `Mimo ČR (${listing.location || 'Slovensko / zahraničí'})` };
  }

  if (Number.isFinite(watchlist.maxDistanceKm) && watchlist.maxDistanceKm > 0) {
    const dist = estimateDistanceKmFromHome(listing.location, watchlist.homePostalCode || DEFAULT_HOME_POSTAL_CODE);
    if (dist !== null && dist > watchlist.maxDistanceKm) {
      return { accepted: false, reason: `Příliš daleko (${dist} km > ${watchlist.maxDistanceKm} km od ${watchlist.homePostalCode || DEFAULT_HOME_POSTAL_CODE})` };
    }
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

  const hasManualMotoBrand = Boolean(listing.isManual) && /\b(?:ktm|husqvarna|gas\s*gas|gasgas|honda|yamaha|kawasaki|suzuki|beta|fantic|sherco|tm)\b/.test(fullNorm);
  if (!MOTO_POSITIVE_SIGNAL.test(fullNorm) && !hasManualMotoBrand) {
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
  const descNorm = normalizeText(stripTagSpam(listing.description));
  const fullNorm = `${titleNorm} ${descNorm}`.trim();

  if (isWtbListing(listing.title, listing.description)) {
    return { accepted: false, reason: 'Poptávkový inzerát (Koupím/Sháním)' };
  }
  if (isSoldOrUnavailable(listing.title)) {
    return { accepted: false, reason: 'Inzerát je již prodán nebo rezervován' };
  }

  const laptopOrStandalone = [
    'notebook', 'macbook', 'ultrabook', 'thinkpad', 'elitebook', 'probook',
    'ipad', 'tablet', 'kapesni', 'sharp pc-', 'prazdna skrin', 'prazdna krabice', 'jen skrin',
    'samotna skrin', 'nabijeci adapter', 'klavesnice a mys'
  ];
  for (const kw of laptopOrStandalone) {
    if (titleNorm.includes(kw)) {
      return { accepted: false, reason: `Mimo stolní PC (${kw})` };
    }
  }

  // Odmítni samostatné komponenty (prodám pouze grafickou kartu / procesor / desku / RAM / zdroj / SSD / monitor)
  const descHead = descNorm.slice(0, 260);
  const hasTitleWholeWord = /\b(?:pc|pocitac|sestava|sestavu|sestavy|desktop|workstation|bedna)\b/.test(titleNorm);
  const standaloneAdOpener = /^(?:prodam|nabizim|prodavam)\s+[^\n.!]{0,55}\b(?:grafickou\s+kartu|grafiku|procesor|cpu|zakladni\s+desku|operacni\s+pamet|ram\b|ssd\s+disk|pevny\s+disk|zdroj\b|psu\b|chladic|monitor\b)/;
  const standalonePhrases = /\b(?:jedna\s+se\s+o\s+(?:novy\s+|pouzity\s+)?(?:procesor|grafickou\s+kartu|desku|zdroj)|procesor\s+vyndany\s+z|staci\s+k\s+nemu\s+[^\n.]{0,30}(?:deska|ram)|prodavam\s+pouze\s+(?:grafiku|procesor|desku))\b/;
  const wholePcSignal = /\b(?:herni\s*pc|stolni\s*pc|stolni\s*pocitac|pc\s*sestav|pocitacov[aá]\s*sestav|kompletni\s*pc|prodam\s*pc|prodam\s*pocitac|bedna|skrin\s*:|case\s*:|zdroj\s*:|deska\s*:|zakladni\s*deska)\b/;
  const titleStandaloneStorageOrPart = /\b(?:ssd|nvme|m\.2|hdd|ddr[345]\s+\d+gb|zakladni\s+deska|graficka\s+karta|procesor)\b/.test(titleNorm) && !hasTitleWholeWord;
  const titleStandaloneCpuOrMb = /\b(?:lga\s*\d{4}|socket\s*(?:am[45]|1[127]00|1851)|\d+\s*jader\b.*?\d+\s*vlaken|jader\s*\/\s*\d+\s*vlaken)\b/.test(titleNorm) && !hasTitleWholeWord;

  if (standaloneAdOpener.test(titleNorm) || standalonePhrases.test(fullNorm) || titleStandaloneStorageOrPart || titleStandaloneCpuOrMb || (standaloneAdOpener.test(descHead) && !wholePcSignal.test(titleNorm))) {
    return { accepted: false, reason: 'Samostatná komponenta (hledáme pouze celé PC)' };
  }

  // Pokud titulek nezmiňuje celé PC/sestavu, musí být zmíněno alespoň 3 typy komponent pohromadě
  const hasWholeWord = /\b(?:pc|pocitac|sestava|sestavu|desktop|workstation)\b/.test(fullNorm);
  const componentGroupHits = [
    /\b(?:ryzen|core\s*i[3579]|i[3579][\s\-]?\d{4,5}|intel\s*core)\b/.test(fullNorm),
    /\b(?:rtx|gtx|radeon\s*rx|rx\s*\d{3,4})\b/.test(fullNorm),
    /\b(?:ram|ddr[345])\b/.test(fullNorm),
    /\b(?:ssd|nvme|hdd|m\.2)\b/.test(fullNorm),
    /\b(?:zdroj|psu|skrin|case|deska|zakladni\s*deska|b450|b550|b650|z370|z490|z590|z690|b660|b760|h610)\b/.test(fullNorm)
  ].filter(Boolean).length;

  if ((!hasTitleWholeWord && componentGroupHits < 3) || (!hasWholeWord && componentGroupHits < 3)) {
    return { accepted: false, reason: 'Není potvrzeno jako kompletní PC sestava' };
  }

  if (componentGroupHits < 2) {
    return { accepted: false, reason: 'V inzerátu chybí více komponent kompletního PC' };
  }

  if (hasWholeWord && componentGroupHits < 2 && /\b(?:grafick[aáou]\s*kart|procesor\s+[a-z0-9\-]+)\b/.test(descHead) && !/\b(?:pc\s+je|pocitac\s+je|sestava\s+je|cpu\s*:|ram\s*:|disk\s*:)\b/.test(fullNorm)) {
    return { accepted: false, reason: 'Pravděpodobně samostatný díl s klíčovým slovem PC' };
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

const GENERAL_ACCESSORY_RX = /\b(?:drzak|rameno|stojan|podstavec|prazdna\s+krabice|jen\s+krabice|pouze\s+krabice|vodni\s+blok|waterblock|pouze\s+chladic|redukce|prodluzovaci\s+kabel|obal|pouzdro|ochranne\s+sklo|folie)\b/;

export function doesListingMatchGeneralQuery(listing, query) {
  const titleNorm = normalizeText(listing.title);
  const descHead = normalizeText(stripTagSpam(listing.description)).slice(0, 320);
  const qNorm = normalizeText(query);
  if (!qNorm) return true;

  // Samostatná grafická karta (nesmí být celé PC ani zdroj ani notebook)
  const gpuMatch = qNorm.match(/\b((?:rtx|gtx)\s*\d{3,4}(?:\s*(?:ti|super))?|rx\s*\d{4}(?:\s*xt)?)\b/);
  if (gpuMatch && !/\b(?:pc|sestava|notebook|laptop)\b/.test(qNorm)) {
    const exactGpuRx = new RegExp(gpuMatch[1].replace(/\s+/g, '\\s*'), 'i');
    if (!exactGpuRx.test(titleNorm) && !exactGpuRx.test(descHead)) return false;
    if (/\b(?:herni\s*pc|pc\s*sestava|pocitacov[aá]\s*sestava|notebook|laptop|zdroj\b|psu\b|seasonic\s+\d{3,4}|simracing)\b/.test(titleNorm)) return false;
    if (/^(?:prod[aá]m\s+)?(?:nov[yý]\s+(?:itx|amd|her)|pc\b|hern[ií]\s+pc|po[cč][ií]ta[cč]\b|itx\b)/.test(titleNorm)) return false;
    if (/\b(?:ryzen|r[3579]\s*\d{4}[a-z0-9]*|core\s*i[3579]|i[3579][\s\-]*\d{4,5}[a-z]*|intel\s*ultra|ultra\s*\d+)\b/.test(titleNorm)) return false;
    if (/\b(?:ddr[45]|b[4568]50|z[5678]90|x[68]70|a[56]20)\b/.test(titleNorm) && /\b(?:ssd|nvme|ram|tb|\d{2,3}\s*gb)\b/.test(titleNorm)) return false;
    return true;
  }

  // Monitor (nesmí být PC sestava, držák, televize, Steam Deck, Switch OLED ani chytré hodinky)
  if (/\bmonitor\b/.test(qNorm)) {
    if (/\b(?:herni\s*pc|pc\s*sestava|pocitac|steam\s*deck|nintendo\s*switch|switch\s+oled|televiz|smart\s*tv|oled\s*tv|\btv\s*\d{2}\b|notebook|laptop|macbook|simracing|playstation|xbox|ps5|hodinky|watch|bryle|klavesnice|drzak|rameno|stojan|iphone|galaxy\s+s\d)\b/.test(titleNorm)) {
      return false;
    }
    const wantsOled = /\boled\b/.test(qNorm);
    if (wantsOled) {
      const hasOledInTitle = /\b(?:oled|qd[\s\-]?oled|woled)\b/.test(titleNorm);
      const isClearlyLcdMonitor = /\b(?:ips|tn\b|va\b|mini[\s\-]?led|fast\s*ips)\b/.test(titleNorm) && !hasOledInTitle;
      if (!hasOledInTitle || isClearlyLcdMonitor) return false;
    } else if (!/\b(?:monitor|display|displej|ultragear|odyssey|alienware|zowie|qd[\s\-]?oled|oled)\b/.test(titleNorm)) {
      return false;
    }
    return true;
  }

  // Obecný dotaz: klíčová slova musí sedět v titulku (vč. složených tvarů) nebo úvodu bez toho, aby šlo o příslušenství/PC
  const tokens = qNorm.split(' ').filter((t) => t.length >= 2);
  if (tokens.length === 0) return true;
  const titleHits = tokens.filter((t) => titleNorm.includes(t)).length;
  const fullHits = tokens.filter((t) => `${titleNorm} ${descHead}`.includes(t)).length;
  return titleHits >= Math.max(1, Math.ceil(tokens.length * 0.6)) || fullHits === tokens.length;
}

export function filterGeneralListing(listing, watchlist = {}) {
  const titleNorm = normalizeText(listing.title);
  const fullNorm = `${titleNorm} ${normalizeText(stripTagSpam(listing.description))}`.trim();

  if (isWtbListing(listing.title, listing.description)) {
    return { accepted: false, reason: 'Poptávkový inzerát (Koupím/Sháním)' };
  }
  if (isSoldOrUnavailable(listing.title)) {
    return { accepted: false, reason: 'Inzerát je již prodán nebo rezervován' };
  }

  const queries = Array.isArray(watchlist.queries) ? watchlist.queries : watchlist.query ? [watchlist.query] : [];
  const queryNormJoined = normalizeText(queries.join(' '));
  if (GENERAL_ACCESSORY_RX.test(titleNorm) && !GENERAL_ACCESSORY_RX.test(queryNormJoined)) {
    return { accepted: false, reason: 'Příslušenství, držák nebo prázdná krabice mimo hlavní produkt' };
  }

  if (watchlist.strictQueryMatch !== false && queries.length > 0) {
    const anyMatches = queries.some((q) => doesListingMatchGeneralQuery(listing, q));
    if (!anyMatches) {
      return { accepted: false, reason: 'Nesouvisí přímo s hledaným produktem (shoda jen v popisu nebo jiná kategorie)' };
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

export function filterListingByMode(listing, watchlist = {}) {
  if (watchlist.mode === 'moto_cross') {
    return filterMotoCrossListing(listing, watchlist);
  }
  if (watchlist.mode === 'pc_flip') {
    return filterPcFlipListing(listing, watchlist);
  }
  return filterGeneralListing(listing, watchlist);
}
