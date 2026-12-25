/**
 * Lehká offline geolokace podle českých PSČ (bez externího API) + detekce ČR vs Slovensko.
 */

export const DEFAULT_HOME_POSTAL_CODE = '41712';

function normalizeLoc(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// Souřadnice hlavních českých poštovních obvodů (2místné i vybrané 3místné prefixy PSČ)
const CZ_PSC_PREFIX_COORDS = {
  // Praha
  '10': [50.075, 14.438], '11': [50.087, 14.421], '12': [50.073, 14.430], '13': [50.084, 14.455],
  '14': [50.032, 14.450], '15': [50.068, 14.375], '16': [50.095, 14.365], '17': [50.105, 14.435],
  '18': [50.120, 14.460], '19': [50.115, 14.550],
  // Středočeský kraj
  '25': [49.99, 14.52], '26': [49.84, 14.04], '27': [50.19, 14.23], '28': [50.01, 15.20], '29': [50.41, 14.90],
  // Plzeňský a Karlovarský kraj
  '30': [49.74, 13.38], '31': [49.75, 13.39], '32': [49.73, 13.40], '33': [49.68, 13.30], '34': [49.40, 13.29],
  '35': [50.08, 12.37], '36': [50.23, 12.87],
  // Jihočeský kraj
  '37': [48.97, 14.47], '38': [49.15, 14.00], '39': [49.41, 14.66],
  // Ústecký a Liberecký kraj (417 12 = Krupka / Teplice)
  '400': [50.66, 14.04], '401': [50.66, 14.04], '405': [50.78, 14.21], '407': [50.91, 14.47],
  '410': [50.42, 14.07], '412': [50.53, 14.13], '415': [50.64, 13.82], '417': [50.68, 13.85], '418': [50.55, 13.78],
  '430': [50.46, 13.41], '431': [50.49, 13.43], '434': [50.50, 13.64], '435': [50.54, 13.61],
  '438': [50.33, 13.55], '440': [50.36, 13.80],
  '40': [50.72, 14.15], '41': [50.60, 13.90], '43': [50.48, 13.55], '44': [50.35, 13.70],
  '46': [50.77, 15.05], '47': [50.68, 14.54],
  // Královéhradecký, Pardubický a Vysočina
  '50': [50.21, 15.83], '51': [50.56, 15.40], '53': [50.03, 15.78], '54': [50.50, 16.05],
  '56': [49.94, 16.40], '57': [49.76, 16.47], '58': [49.40, 15.59], '59': [49.56, 15.94],
  // Jihomoravský a Zlínský
  '60': [49.19, 16.61], '61': [49.20, 16.62], '62': [49.18, 16.63], '63': [49.21, 16.58],
  '64': [49.17, 16.57], '65': [49.19, 16.60], '66': [49.12, 16.45], '67': [48.95, 15.90],
  '68': [49.18, 17.30], '69': [48.84, 17.05],
  // Moravskoslezský a Olomoucký
  '70': [49.82, 18.26], '71': [49.81, 18.29], '72': [49.83, 18.22], '73': [49.68, 18.42],
  '74': [49.94, 17.90], '75': [49.45, 17.75], '76': [49.22, 17.66], '77': [49.59, 17.25],
  '78': [49.78, 17.02], '79': [49.86, 17.46]
};

const EXACT_PSC_COORDS = {
  '41712': [50.684, 13.858], // Krupka / Bohosudov / Teplice
  '41501': [50.640, 13.825],
  '40001': [50.661, 14.032],
  '43401': [50.503, 13.636],
  '11000': [50.087, 14.421],
  '60200': [49.195, 16.608],
  '70200': [49.835, 18.292],
  '30100': [49.738, 13.374]
};

export function extractPostalCode(location = '') {
  const m = String(location || '').match(/\b(\d{3})\s?(\d{2})\b/);
  return m ? `${m[1]}${m[2]}` : null;
}

export function isSlovakOrForeignLocation(location = '', url = '') {
  const locNorm = normalizeLoc(location);
  const urlStr = String(url || '').toLowerCase();

  if (urlStr.includes('.bazos.sk') || urlStr.includes('ebay.')) return true;
  if (/\b(?:slovensko|slovakia|slovak|bratislava|kosice|zilina|trnava|trencin|nitra|presov|banska\s*bystrica|poprad|martin|zvolen|prievidza|michalovce|nove\s*zamky|komarno|dunajska\s*streda|spisska|piestany|ruzinov|petrzalka)\b/.test(locNorm)) {
    return true;
  }

  // Česká PSČ vždy začínají číslicemi 1–7, slovenská 8, 9 nebo 0
  const psc = extractPostalCode(location);
  if (psc && /^[089]/.test(psc)) {
    return true;
  }
  return false;
}

export function getCoordsForPostalCode(psc) {
  const clean = String(psc || '').replace(/\s+/g, '');
  if (!/^[1-7]\d{4}$/.test(clean)) return null;
  if (EXACT_PSC_COORDS[clean]) return EXACT_PSC_COORDS[clean];
  if (CZ_PSC_PREFIX_COORDS[clean.slice(0, 3)]) return CZ_PSC_PREFIX_COORDS[clean.slice(0, 3)];
  if (CZ_PSC_PREFIX_COORDS[clean.slice(0, 2)]) return CZ_PSC_PREFIX_COORDS[clean.slice(0, 2)];
  return null;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function estimateDistanceKmFromHome(location = '', homePostalCode = DEFAULT_HOME_POSTAL_CODE) {
  if (isSlovakOrForeignLocation(location)) return null;
  const targetPsc = extractPostalCode(location);
  if (!targetPsc) return null;
  const homeCoords = getCoordsForPostalCode(homePostalCode);
  const targetCoords = getCoordsForPostalCode(targetPsc);
  if (!homeCoords || !targetCoords) return null;
  if (targetPsc === String(homePostalCode).replace(/\s+/g, '')) return 0;
  return Math.max(1, Math.round(haversineKm(homeCoords[0], homeCoords[1], targetCoords[0], targetCoords[1])));
}
