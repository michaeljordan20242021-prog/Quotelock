// Deterministic bilingual (ES/EN) quote parser: dictated job -> priced
// lines + VAT. No AI key needed; the same input always produces the same
// quote, so judges can verify it. Title keeps the original accents/case.
import { createHash } from 'node:crypto';

const SMALL = {
  cero: 0, uno: 1, una: 1, un: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5,
  seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
  trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17,
  dieciocho: 18, diecinueve: 19, veinte: 20, veintiuno: 21, veintiuna: 21,
  veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25,
  veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29,
  treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70,
  ochenta: 80, noventa: 90,
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90,
};
const HUNDREDS = {
  cien: 100, ciento: 100, doscientos: 200, doscientas: 200,
  trescientos: 300, trescientas: 300, cuatrocientos: 400,
  cuatrocientas: 400, quinientos: 500, quinientas: 500, seiscientos: 600,
  seiscientas: 600, setecientos: 700, setecientas: 700, ochocientos: 800,
  ochocientas: 800, novecientos: 900, novecientas: 900,
};
const isNumWord = t => t in SMALL || t in HUNDREDS ||
  t === 'hundred' || t === 'mil' || t === 'thousand' || t === 'millon' || t === 'million';

function phraseValue(tokens) {
  let total = 0, current = 0, seen = false;
  for (const t of tokens) {
    if (t === 'y' || t === 'and') continue;
    seen = true;
    if (t in SMALL) current += SMALL[t];
    else if (t === 'hundred') current = (current || 1) * 100;
    else if (t in HUNDREDS) current += HUNDREDS[t];
    else if (t === 'mil' || t === 'thousand') { total += (current || 1) * 1000; current = 0; }
    else if (t === 'millon' || t === 'million') { total += (current || 1) * 1_000_000; current = 0; }
  }
  return seen ? total + current : null;
}

const norm = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/**
 * Replace ES/EN number words with digits: "cuarenta y cinco", "forty-five",
 * "dos mil quinientos", "two thousand five hundred", "one hundred and
 * twenty", spoken decimals ("cuarenta coma cinco", "forty point five").
 * Input is accent-folded; callers keep the original text for the title.
 */
export function wordsToNumbers(text) {
  const tokens = norm(text).replace(/-/g, ' ')
    .replace(/\b(?:a|an) (hundred|thousand|million)\b/g, '1 $1')
    .split(/(\s+)/);
  const out = [];
  const wordAt = i => (tokens[i] || '').replace(/[^a-z]/g, '');
  for (let i = 0; i < tokens.length;) {
    const word = wordAt(i);
    // "un/una" is 1 only right before hora/hour, else it is an article.
    const articleOne = (word === 'un' || word === 'una') && !/^(horas?|mil)$/.test(wordAt(i + 2));
    if (!isNumWord(word) || articleOne) { out.push(tokens[i]); i++; continue; }
    const phrase = [word];
    let j = i;
    for (;;) {
      const nxt = wordAt(j + 2);
      if (!nxt) break;
      if (isNumWord(nxt) && nxt !== 'un' && nxt !== 'una') { phrase.push(nxt); j += 2; continue; }
      const after = wordAt(j + 4);
      if ((nxt === 'y' || nxt === 'and') && isNumWord(after)) { phrase.push(nxt, after); j += 4; continue; }
      break;
    }
    let value = phraseValue(phrase);
    const decWord = wordAt(j + 2), decNum = wordAt(j + 4);
    if ((decWord === 'coma' || decWord === 'punto' || decWord === 'point') &&
        decNum in SMALL && SMALL[decNum] < 100) {
      // Digit-by-digit decimals: "cuarenta coma cero cinco" -> 40.05.
      let digits = '', k = j + 4;
      while (wordAt(k) in SMALL && SMALL[wordAt(k)] < 10) { digits += SMALL[wordAt(k)]; k += 2; }
      if (digits.length > 1) { value = Number(`${value}.${digits}`); j = k - 2; }
      else { value = Number(`${value}.${SMALL[decNum]}`); j += 4; }
    }
    out.push(String(value));
    i = j + 1;
  }
  return out.join('');
}

/** Protect decimal/thousands commas, then split lines on , . ; and newlines. */
function splitSegments(raw) {
  const protectedText = String(raw)
    .replace(/(\d),(?=\d{3}\b)/g, '$1')       // 1,000 -> 1000 (thousands)
    .replace(/(\d)\.(?=\d{3}\b)/g, '$1')       // 1.200 -> 1200 (thousands)
    .replace(/(\d),(\d{1,2})\b/g, '$1.$2')     // 40,50 -> 40.50 (decimal)
    .replace(/(\d)\.(\d)/g, '$1\u0001$2');     // protect decimal point from split
  const CONCEPT_START = '(?:materiales?|materials?|mano de obra|labor|labour|desplazamiento|viaje|travel|trip)';
  return protectedText
    .replace(new RegExp(`\\s+(?:y|and)\\s+(?=${CONCEPT_START}\\b)`, 'gi'), ',')
    .replace(new RegExp(`(?<=euros?|€)\\s+(?=${CONCEPT_START}\\b)`, 'gi'), ',')
    .split(/[,.;\n]+/)
    .map(s => s.replace(/\u0001/g, '.').trim()).filter(Boolean);
}

const CONCEPTS = [
  [/^(materiales?|materials?)\b/i, { es: 'Materiales', en: 'Materials' }],
  [/^(desplazamiento|viaje|travel|trip|callout|call-out)\b/i, { es: 'Desplazamiento', en: 'Travel' }],
  [/^(mano de obra|labor|labour)\b/i, { es: 'Mano de obra', en: 'Labor' }],
];
const EN_HINT = /\b(hours?|materials?|travel|labou?r|per hour|kitchen|bathroom)\b/i;

function tidyConcept(raw, lang) {
  const clean = raw.replace(/[:\-–—]+$/g, '').replace(/\s+/g, ' ').trim();
  for (const [re, names] of CONCEPTS) if (re.test(norm(clean))) return names[lang];
  return clean ? clean[0].toUpperCase() + clean.slice(1) : (lang === 'en' ? 'Work' : 'Trabajo');
}

const num = s => parseFloat(String(s).replace(',', '.'));
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const AMOUNT = String.raw`(\d+(?:\.\d+)?)`;

function parseSegment(seg, lang) {
  if (/descuento|discount/i.test(seg)) return null; // never guess discounts
  if (/-\s*\d/.test(seg)) return null; // negative amounts are not prices
  const s = wordsToNumbers(seg.replace(/\bcada (uno|una)\b/gi, 'cadauno'))
    .replace(/\bhora y media\b/g, '1.5 horas').replace(/\bmedia hora\b/g, '0.5 horas')
    .replace(/\ban hour and a half\b/g, '1.5 hours').replace(/\bhalf an hour\b/g, '0.5 hours')
    .replace(/\b(?:a|an) (hours?)\b/g, '1 $1');
  const unit = lang === 'en' ? 'unit' : 'ud';
  const labor = lang === 'en' ? 'Labor' : 'Mano de obra';
  // Hourly: "3 horas a 45 euros", "2 hours at 40 euros (per hour)", "2 hrs @ 40"
  let m = s.match(new RegExp(String.raw`${AMOUNT}\s*(?:horas?|hours?|hrs?)\b\s*(?:a|at|@|x)?\s*${AMOUNT}\s*(?:euros?|eur|€)?(?:\s*(?:la hora|por hora|per hour|\/ ?h))?`));
  if (m) {
    const qty = num(m[1]), rate = num(m[2]);
    if (qty > 0 && rate > 0) return { concept: labor, qty, unit: 'h', unitPrice: rate, amount: round2(qty * rate) };
    return null; // "0 horas a 45 euros" must not fall through to a flat 45
  }
  // Rate first: "45 euros la hora durante 3 horas" / "40 euros per hour for 2 hours"
  m = s.match(new RegExp(String.raw`${AMOUNT}\s*(?:euros?|eur|€)\s*(?:la hora|por hora|per hour|\/ ?h)\b.*?${AMOUNT}\s*(?:horas?|hours?|hrs?)\b`));
  if (m) {
    const rate = num(m[1]), qty = num(m[2]);
    if (qty > 0 && rate > 0) return { concept: labor, qty, unit: 'h', unitPrice: rate, amount: round2(qty * rate) };
  }
  // Quantity x unit price: "2 grifos a 30 euros", "2 taps at 30 euros each"
  m = s.match(new RegExp(String.raw`^${AMOUNT}\s+(.+?)\s+(?:a|at|@)\s*${AMOUNT}\s*(?:euros?|eur|€)(?:\s*(?:cadauno|cada uno|cada una|each))?$`));
  if (m) {
    const qty = num(m[1]), price = num(m[3]);
    if (qty > 0 && price > 0 && !/(horas?|hours?)/.test(m[2])) {
      return { concept: tidyConcept(m[2], lang), qty, unit, unitPrice: price, amount: round2(qty * price) };
    }
  }
  // Flat with currency: "materiales 80 euros", "materials: 80 euros"
  m = s.match(new RegExp(String.raw`^(.+?)[\s:]*${AMOUNT}\s*(?:euros?|eur|€)\s*$`));
  if (m && num(m[2]) > 0) {
    const amount = num(m[2]);
    return { concept: tidyConcept(m[1], lang), qty: 1, unit, unitPrice: amount, amount: round2(amount) };
  }
  // Amount first: "80 euros de materiales" / "80 euros for materials"
  m = s.match(new RegExp(String.raw`^${AMOUNT}\s*(?:euros?|eur|€)\s+(?:de|para|for|of)\s+(.+)$`));
  if (m && num(m[1]) > 0) {
    const amount = num(m[1]);
    return { concept: tidyConcept(m[2], lang), qty: 1, unit, unitPrice: amount, amount: round2(amount) };
  }
  // Known concept without currency: "materials 80" / "desplazamiento 25"
  m = s.match(new RegExp(String.raw`^(materiales?|materials?|desplazamiento|viaje|travel|trip|mano de obra|labor|labour)[\s:]*${AMOUNT}\s*$`));
  if (m && num(m[2]) > 0) {
    const amount = num(m[2]);
    return { concept: tidyConcept(m[1], lang), qty: 1, unit, unitPrice: amount, amount: round2(amount) };
  }
  return null;
}

export function parseQuote(rawText, { vatRate = 0.21, depositPct = 30 } = {}) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('Empty dictation. Try: "Fontanería. Mano de obra tres horas a cuarenta y cinco euros, materiales ochenta euros."');
  }
  if (rawText.length > 4000) throw new Error('Dictation too long (max 4000 characters).');
  const segments = splitSegments(rawText);
  const folded = norm(rawText);
  const lang = EN_HINT.test(folded) && !/\b(horas?|materiales|desplazamiento|mano de obra)\b/.test(folded) ? 'en' : 'es';
  const parsed = segments.map(seg => parseSegment(seg, lang));
  const lines = parsed.filter(Boolean);
  if (!lines.length) {
    throw new Error(lang === 'en'
      ? 'No priced lines found. Try: "Kitchen tap. Labor 2 hours at 40 euros, materials 50 euros."'
      : 'No priced lines found. Try: "Fontanería. Mano de obra tres horas a cuarenta y cinco euros, materiales ochenta euros."');
  }
  // Title: original (accented) unpriced segments before the first priced
  // line, joined back with commas; otherwise the first unpriced segment.
  const firstPriced = parsed.findIndex(Boolean);
  const leading = segments.slice(0, firstPriced).filter((_, i) => !parsed[i]);
  const anyTitle = segments.find((seg, i) => !parsed[i] && !CONCEPTS.some(([re]) => re.test(norm(seg))));
  const rawTitle = (leading.length ? leading.join(', ') : anyTitle || (lang === 'en' ? 'Job' : 'Trabajo')).trim();
  const title = rawTitle.replace(/^\w/, c => c.toUpperCase());
  const base = round2(lines.reduce((a, l) => a + l.amount, 0));
  if (!(base > 0) || base > 1_000_000) throw new Error('Quote total out of range.');
  const vat = round2(base * vatRate), total = round2(base + vat);
  const deposit = round2(total * depositPct / 100);
  if (deposit > 10000) {
    throw new Error('Demo limit: the deposit to lock is at most 10000 EUR (quote total up to about 33333 EUR). Split the job into smaller quotes.');
  }
  return { title, lines, base, vatRate, vat, total, depositPct, deposit, currency: 'EUR' };
}

/** sha256 fingerprint of the priced quote (canonical fields only). */
export function quoteFingerprint(quote) {
  const canonical = JSON.stringify({
    title: quote.title, lines: quote.lines, base: quote.base,
    vat: quote.vat, total: quote.total, deposit: quote.deposit,
    currency: quote.currency || 'EUR',
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/** <=28-byte Stellar text memo carrying the truncated quote fingerprint. */
export function quoteMemo(quote, suffix = '') {
  const fp = typeof quote === 'string' ? quote : quoteFingerprint(quote);
  return `QL1:${fp.slice(0, 20 - suffix.length)}${suffix}`.slice(0, 28);
}
