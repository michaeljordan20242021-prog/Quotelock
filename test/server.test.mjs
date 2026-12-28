// Server tests with injected fake Stellar deps: no network, no Friendbot.
import { test, before, after } from 'node:test';
import assert from 'node:assert';
import { createAppServer, validateDeposit, validateBalanceId } from '../src/server.mjs';
import { friendlyStellarError, eurAsset, ASSET_CODE } from '../src/stellar.mjs';

const BALANCE_ID = '00000000' + 'ab'.repeat(32);
let seq = 0;
const fakeDeps = {
  calls: { funded: 0, escrow: [], claim: [] },
  async fundedAccount() {
    const id = ++seq;
    fakeDeps.calls.funded++;
    return { publicKey: () => `GFAKE${id}`.padEnd(56, 'A') };
  },
  async createEurEscrow(args) {
    fakeDeps.calls.escrow.push(args);
    return { balanceId: BALANCE_ID, txHash: 'f'.repeat(64), asset: 'EUR', issuer: args.issuer.publicKey(), amount: args.amount };
  },
  async claimEscrow(args) {
    fakeDeps.calls.claim.push(args);
    return { txHash: 'e'.repeat(64) };
  },
  explorerTx: h => `https://stellar.expert/explorer/testnet/tx/${h}`,
  friendlyStellarError,
};

let server, base;
before(async () => {
  server = createAppServer({ deps: fakeDeps });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (path, body, raw) => fetch(base + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: raw !== undefined ? raw : JSON.stringify(body),
});

test('validateDeposit: number, range and 2 decimals', () => {
  assert.equal(validateDeposit(87.12), 87.12);
  assert.equal(validateDeposit(10000), 10000);
  assert.equal(validateDeposit(0.01), 0.01);
  for (const bad of ['87.12', 0, -1, 10000.01, 1.234, NaN, Infinity, null, undefined, {}, []]) {
    assert.throws(() => validateDeposit(bad), e => e.status === 400, String(bad));
  }
  assert.throws(() => validateBalanceId('xyz'), e => e.status === 400);
  assert.equal(validateBalanceId(BALANCE_ID.toUpperCase()), BALANCE_ID);
});

test('POST /api/quote returns the contract shape', async () => {
  const res = await post('/api/quote', { text: 'Fontanería, cambio de grifo de cocina. Mano de obra tres horas a cuarenta y cinco euros. Materiales ochenta euros. Desplazamiento veinticinco euros.' });
  assert.equal(res.status, 200);
  const q = await res.json();
  assert.equal(q.base, 240); assert.equal(q.vat, 50.4); assert.equal(q.total, 290.4); assert.equal(q.deposit, 87.12);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
});

test('invalid JSON, empty text, bad deposit and oversized body are clean 4xx', async () => {
  let res = await post('/api/quote', null, '{not json');
  assert.equal(res.status, 400); assert.match((await res.json()).error, /Invalid JSON/);
  res = await post('/api/quote', {});
  assert.equal(res.status, 400); assert.match((await res.json()).error, /text is required/);
  res = await post('/api/quote', { text: 'hola' });
  assert.equal(res.status, 400); assert.match((await res.json()).error, /No priced lines/);
  const fundedBefore = fakeDeps.calls.funded;
  for (const deposit of ['87.12', 0, -5, 10001, 1.999]) {
    res = await post('/api/escrow', { deposit });
    assert.equal(res.status, 400, String(deposit));
    assert.ok((await res.json()).error);
  }
  assert.equal(fakeDeps.calls.funded, fundedBefore); // validation happens before any Stellar call
  res = await post('/api/quote', null, JSON.stringify({ text: 'x'.repeat(20000) }));
  assert.equal(res.status, 413);
  res = await fetch(base + '/api/quote');
  assert.equal(res.status, 405);
  res = await fetch(base + '/nope');
  assert.equal(res.status, 404);
});

test('escrow -> claim is idempotent-safe: second claim is a clear 409', async () => {
  let res = await post('/api/escrow', { deposit: 87.12 });
  assert.equal(res.status, 200);
  const escrow = await res.json();
  assert.equal(escrow.balanceId, BALANCE_ID);
  assert.equal(escrow.asset, 'EUR'); assert.equal(escrow.amount, 87.12);
  assert.equal(escrow.unlockInSec, 15); assert.equal(escrow.refundInSec, 3600);
  assert.ok(escrow.issuer && escrow.client && escrow.tradesperson && escrow.explorer.includes(escrow.txHash));
  assert.equal(fakeDeps.calls.escrow.at(-1).amount, 87.12);

  res = await post('/api/claim', { balanceId: BALANCE_ID });
  assert.equal(res.status, 200);
  assert.ok((await res.json()).txHash);
  res = await post('/api/claim', { balanceId: BALANCE_ID });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /already claimed/);
  res = await post('/api/refund', { balanceId: BALANCE_ID });
  assert.equal(res.status, 409);
  res = await post('/api/claim', { balanceId: '00000000' + 'cd'.repeat(32) });
  assert.equal(res.status, 404);
  res = await post('/api/claim', { balanceId: 'nope' });
  assert.equal(res.status, 400);
});

test('refund-demo creates a 1 EUR escrow refundable in 15s, refund idempotent-safe', async () => {
  // Fresh server so the fixed fake balanceId is not the claimed one above.
  const s2 = createAppServer({ deps: fakeDeps });
  await new Promise(r => s2.listen(0, '127.0.0.1', r));
  const b2 = `http://127.0.0.1:${s2.address().port}`;
  try {
    let res = await fetch(b2 + '/api/refund-demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 200);
    const demo = await res.json();
    assert.equal(demo.amount, 1); assert.equal(demo.asset, 'EUR'); assert.equal(demo.refundInSec, 15);
    const args = fakeDeps.calls.escrow.at(-1);
    assert.equal(args.amount, 1); assert.equal(args.unlockInSec, 3600); assert.equal(args.refundInSec, 15);
    res = await fetch(b2 + '/api/refund', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ balanceId: demo.balanceId }) });
    assert.equal(res.status, 200);
    res = await fetch(b2 + '/api/refund', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ balanceId: demo.balanceId }) });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /already refunded/);
  } finally { s2.close(); }
});

test('stellar helpers: EUR asset and friendly errors without leaks', () => {
  assert.equal(ASSET_CODE, 'EUR');
  const asset = eurAsset('GCNGJDGVM3ADWMEZEKNXEN77HPNUJQCQLCGMXHSHYVFWHU2LEQTIRNUZ');
  assert.equal(asset.getCode(), 'EUR');
  assert.throws(() => eurAsset('not-a-key'), /Invalid EUR asset issuer/);
  const horizonErr = { response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_cannot_claim'] } } } }, message: 'secret-ish payload' };
  const friendly = friendlyStellarError(horizonErr);
  assert.equal(friendly.status, 409);
  assert.match(friendly.message, /time-lock/);
  assert.doesNotMatch(friendly.message, /secret-ish/);
  assert.equal(friendlyStellarError(new Error('Friendbot failed: 500')).status, 503);
  assert.equal(friendlyStellarError(new Error('fetch failed')).status, 503);
});
