import { test } from 'node:test';
import assert from 'node:assert';
import { parseQuote, wordsToNumbers, quoteFingerprint, quoteMemo } from '../src/quote.mjs';

const ACCEPTANCE = 'Fontanería, cambio de grifo de cocina. Mano de obra tres horas a cuarenta y cinco euros. Materiales ochenta euros. Desplazamiento veinticinco euros.';

test('acceptance dictation ES: 240 base, 50.40 VAT, 290.40 total, 87.12 deposit', () => {
  const q = parseQuote(ACCEPTANCE);
  assert.equal(q.title, 'Fontanería, cambio de grifo de cocina'); // accents preserved
  assert.deepEqual(q.lines.map(l => [l.concept, l.qty, l.unit, l.unitPrice, l.amount]), [
    ['Mano de obra', 3, 'h', 45, 135],
    ['Materiales', 1, 'ud', 80, 80],
    ['Desplazamiento', 1, 'ud', 25, 25],
  ]);
  assert.equal(q.base, 240); assert.equal(q.vatRate, 0.21); assert.equal(q.vat, 50.4);
  assert.equal(q.total, 290.4); assert.equal(q.depositPct, 30); assert.equal(q.deposit, 87.12);
  assert.equal(q.currency, 'EUR');
});

test('commas separate lines (ES, digits)', () => {
  const q = parseQuote('Fontanería, tres horas a 45 euros, materiales 80 euros, desplazamiento 25 euros');
  assert.equal(q.title, 'Fontanería');
  assert.equal(q.base, 240); assert.equal(q.total, 290.4); assert.equal(q.deposit, 87.12);
});

test('English number words, materials and travel', () => {
  const q = parseQuote('Kitchen tap replacement. Labor two hours at forty euros, materials fifty euros, travel twenty-five euros.');
  assert.equal(q.title, 'Kitchen tap replacement');
  assert.deepEqual(q.lines.map(l => [l.concept, l.amount]),
    [['Labor', 80], ['Materials', 50], ['Travel', 25]]);
  assert.equal(q.base, 155); assert.equal(q.vat, 32.55); assert.equal(q.total, 187.55);
});

test('English digits: "2 hours at 40 euros"', () => {
  const q = parseQuote('Bathroom. 2 hours at 40 euros, materials 50 euros');
  assert.equal(q.base, 130); assert.equal(q.total, 157.3);
  assert.equal(q.lines[0].concept, 'Labor'); assert.equal(q.lines[0].unit, 'h');
});

test('mil / thousand and hundreds, both languages', () => {
  assert.equal(parseQuote('Reforma. Materiales mil doscientos euros. Mano de obra diez horas a treinta euros.').base, 1500);
  assert.equal(parseQuote('Job. Materials one thousand two hundred euros, labor ten hours at thirty euros').base, 1500);
  assert.equal(parseQuote('Fontanería. Materiales cien euros, desplazamiento quince euros').base, 115);
  assert.equal(parseQuote('Job. Materials one hundred and twenty euros, travel fifteen euros').base, 135);
  assert.equal(parseQuote('Job. Materials a thousand euros').base, 1000);
  assert.equal(wordsToNumbers('dos mil quinientos'), '2500');
  assert.equal(wordsToNumbers('two thousand five hundred'), '2500');
  assert.equal(wordsToNumbers('ciento veinticinco'), '125');
  assert.equal(wordsToNumbers('one hundred and twenty-five'), '125');
});

test('decimals: comma, point and spoken, both languages', () => {
  const es = parseQuote('Electricidad. Mano de obra 2,5 horas a 40,50 euros. Materiales 33,33 euros.');
  assert.equal(es.base, 134.58); assert.equal(es.lines[0].qty, 2.5); assert.equal(es.lines[0].unitPrice, 40.5);
  const en = parseQuote('Plumbing. Labor 2.5 hours at 40.50 euros. Materials 33.33 euros.');
  assert.equal(en.base, 134.58);
  assert.equal(parseQuote('Fontanería. Mano de obra tres horas a cuarenta coma cinco euros').base, 121.5);
  assert.equal(parseQuote('Plumbing. Labor three hours at forty point five euros').base, 121.5);
  assert.equal(parseQuote('Reforma. Materiales 1.200 euros').base, 1200); // ES thousands dot
  assert.equal(parseQuote('Job. Materials 1,200 euros').base, 1200);      // EN thousands comma
});

test('quantity x unit price, rate-first, half hours', () => {
  assert.equal(parseQuote('Fontanería. 2 grifos a 30 euros, materiales 10 euros').base, 70);
  assert.equal(parseQuote('Plumbing. 2 taps at 30 euros each, materials 10 euros').base, 70);
  assert.equal(parseQuote('Fontanería. Cuarenta euros la hora durante tres horas. Materiales ochenta euros.').base, 200);
  assert.equal(parseQuote('Plumbing. Forty euros per hour for three hours. Materials eighty euros.').base, 200);
  assert.equal(parseQuote('Fontanería. Una hora a cincuenta euros, media hora a cincuenta euros').base, 75);
  assert.equal(parseQuote('Plumbing. An hour at fifty euros, half an hour at fifty euros').base, 75);
});

test('edges: empty, unpriced, zero and oversized input throw clearly', () => {
  assert.throws(() => parseQuote(''), /Empty dictation/);
  assert.throws(() => parseQuote('   '), /Empty dictation/);
  assert.throws(() => parseQuote(null), /Empty dictation/);
  assert.throws(() => parseQuote('hola que tal'), /No priced lines/);
  assert.throws(() => parseQuote('Fontanería. Materiales cero euros.'), /No priced lines/);
  assert.throws(() => parseQuote('x'.repeat(4001)), /too long/);
});

test('title keeps original accents; default title when none dictated', () => {
  assert.equal(parseQuote('Reparación de tubería. Materiales 10 euros.').title, 'Reparación de tubería');
  assert.equal(parseQuote('Materiales 10 euros.').title, 'Trabajo');
  assert.equal(parseQuote('Materials 10 euros.').title, 'Job');
});

test('quote fingerprint and <=28-byte memo', () => {
  const q = parseQuote(ACCEPTANCE);
  assert.match(quoteFingerprint(q), /^[0-9a-f]{64}$/);
  assert.equal(quoteFingerprint(q), quoteFingerprint(parseQuote(ACCEPTANCE))); // deterministic
  const memo = quoteMemo(q);
  assert.ok(Buffer.byteLength(memo) <= 28);
  assert.ok(memo.startsWith('QL1:'));
  assert.ok(Buffer.byteLength(quoteMemo(q, ':R')) <= 28);
});

test('unpunctuated dictation keeps every line (y/and + concept, euros + concept)', () => {
  const q = parseQuote('Materiales ochenta euros y mano de obra tres horas a cuarenta y cinco euros');
  assert.equal(q.base, 215);
  const full = parseQuote('Fontanería mano de obra tres horas a cuarenta y cinco euros materiales ochenta euros desplazamiento veinticinco euros');
  assert.equal(full.total, 290.4);
  assert.equal(full.deposit, 87.12);
  assert.equal(parseQuote('Materials eighty euros and labor three hours at forty-five euros').base, 215);
});

test('spoken decimals digit by digit and cada uno', () => {
  assert.equal(parseQuote('Materiales cuarenta coma cero cinco euros').base, 40.05);
  assert.equal(parseQuote('2 grifos a 30 euros cada uno').base, 60);
});

test('zero hours, negatives and discounts are never silently priced', () => {
  assert.throws(() => parseQuote('0 horas a 45 euros'), /No priced lines/);
  assert.throws(() => parseQuote('materiales -80 euros'), /No priced lines/);
  assert.throws(() => parseQuote('materiales 80 euros descuento 10 euros'), /No priced lines/);
});

test('deposit ceiling matches the escrow limit with a clear error', () => {
  assert.throws(() => parseQuote('Reforma. Materiales 40000 euros.'), /Demo limit/);
});
