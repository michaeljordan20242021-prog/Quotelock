// Stellar TESTNET escrow via claimable balances, denominated in a demo
// "EUR" asset issued by a disposable testnet account. This is NOT official
// EURC and has no monetary value; production would use EURC/USDC on mainnet.
// Disposable keys are generated in memory only and never written to disk,
// logs, or the repo.
import * as StellarSdk from '@stellar/stellar-sdk';

export const HORIZON = 'https://horizon-testnet.stellar.org';
export const server = new StellarSdk.Horizon.Server(HORIZON);
const PASS = StellarSdk.Networks.TESTNET;
export const ASSET_CODE = 'EUR';
export const ASSET_NOTE =
  'Demo EUR asset issued by a disposable Stellar testnet account; not official EURC, no monetary value.';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const statusOf = e => e?.response?.status ?? e?.status ?? null;
const resultCodes = e => e?.response?.data?.extras?.result_codes ?? null;

/**
 * Translate Friendbot/Horizon failures into a clear, safe message.
 * Never echoes raw error payloads (and never any key material).
 * Returns an Error with .status (HTTP) and .code (machine-readable).
 */
export function friendlyStellarError(e) {
  if (e?.friendly) return e;
  const codes = resultCodes(e);
  const op = codes?.operations?.find(c => typeof c === 'string' && /^[a-z_]+$/.test(c));
  const tx = typeof codes?.transaction === 'string' && /^[a-z_]+$/.test(codes.transaction)
    ? codes.transaction : null;
  const msg = String(e?.message || '');
  const make = (message, status, code) => Object.assign(new Error(message), { status, code, friendly: true });
  if (/friendbot/i.test(msg)) {
    return make('Testnet account funding (Friendbot) is unavailable right now; please retry in a minute. Meanwhile, the verified lock, release and refund transactions linked on this page (and in evidence.json) prove both escrow paths on-chain.', 503, 'friendbot_unavailable');
  }
  if (op === 'op_cannot_claim' || op === 'op_no_claimant') {
    return make('This escrow cannot be claimed yet: its time-lock has not opened, or this party is not its claimant for this step. Wait for the unlock time and retry.', 409, op);
  }
  if (op === 'op_does_not_exist' || op === 'op_claimable_balance_does_not_exist') {
    return make('This escrow no longer exists on testnet (already claimed or refunded).', 409, op);
  }
  if (op === 'op_no_trust' || op === 'op_trustline_missing') {
    return make('Missing EUR trustline for one of the demo accounts; please create a new escrow.', 502, op);
  }
  if (op === 'op_underfunded' || op === 'op_insufficient_balance' || tx === 'tx_insufficient_balance') {
    return make('Insufficient testnet balance to complete this step; please create a new escrow.', 502, op || tx);
  }
  if (op === 'op_line_full') {
    return make('The receiving EUR trustline limit would be exceeded; please create a new escrow.', 502, op);
  }
  if (tx === 'tx_bad_seq') return make('Testnet sequence conflict; please retry.', 502, tx);
  if (tx === 'tx_insufficient_fee') return make('Testnet fee too low right now; please retry.', 502, tx);
  if (statusOf(e) === 429) return make('Stellar testnet is rate-limiting requests; please retry in a minute.', 503, 'rate_limited');
  if (/timeout|timed out|network|fetch failed|ECONN|ENOTFOUND|socket/i.test(msg) || statusOf(e) >= 500) {
    return make('Stellar testnet (Horizon) is unreachable right now; please retry in a minute.', 503, 'horizon_unavailable');
  }
  if (op || tx) return make(`Stellar testnet rejected the transaction (${op || tx}); please retry with a new escrow.`, 502, op || tx);
  return make('Stellar testnet operation failed; please retry.', 502, 'stellar_failed');
}

async function withRetry(fn, { tries = 4, baseMs = 800, retryable = () => true } = {}) {
  let last;
  for (let attempt = 0; attempt < tries; attempt++) {
    try { return await fn(attempt); } catch (e) {
      last = e;
      if (attempt === tries - 1 || !retryable(e)) break;
      await sleep(baseMs * 2 ** attempt + Math.floor(Math.random() * 250));
    }
  }
  throw last;
}
const transient = e => {
  const s = statusOf(e);
  return s === 429 || s >= 500 || s === 404 ||
    /timeout|network|fetch failed|ECONN|ENOTFOUND|socket/i.test(String(e?.message || ''));
};

/** Disposable Friendbot-funded testnet account; key stays in memory. */
export async function fundedAccount() {
  const kp = StellarSdk.Keypair.random();
  await withRetry(async () => {
    let res;
    try {
      res = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(kp.publicKey())}`,
        { signal: AbortSignal.timeout(20_000) });
    } catch (e) { throw new Error(`Friendbot request failed: ${e.name || 'network'}`); }
    if (res.ok) { await res.json().catch(() => {}); return; }
    const err = new Error(`Friendbot failed: ${res.status}`);
    err.status = res.status;
    throw err;
  }, { tries: 5, baseMs: 1000, retryable: e => transient(e) || /friendbot/i.test(e.message) });
  // Make sure Horizon can see the account before anyone builds on it.
  await loadAccount(kp.publicKey());
  return kp;
}

export function loadAccount(publicKey) {
  return withRetry(() => server.loadAccount(publicKey), { tries: 5, baseMs: 700, retryable: transient });
}

async function submit(kp, ops, memo) {
  // Retry only failures where the tx provably did not land (bad sequence /
  // fee), reloading the sequence number each time. Never blind-retry a
  // submission whose outcome is unknown.
  return withRetry(async attempt => {
    const account = await loadAccount(kp.publicKey());
    const fee = String(Number(StellarSdk.BASE_FEE) * (attempt + 1));
    const builder = new StellarSdk.TransactionBuilder(account, { fee, networkPassphrase: PASS });
    for (const op of ops) builder.addOperation(op);
    if (memo) builder.addMemo(StellarSdk.Memo.text(Buffer.from(memo).subarray(0, 28).toString()));
    const tx = builder.setTimeout(120).build();
    tx.sign(kp);
    return server.submitTransaction(tx);
  }, {
    tries: 3, baseMs: 900,
    retryable: e => ['tx_bad_seq', 'tx_insufficient_fee'].includes(resultCodes(e)?.transaction),
  });
}

export function eurAsset(issuerPublicKey) {
  if (!StellarSdk.StrKey.isValidEd25519PublicKey(issuerPublicKey)) {
    throw Object.assign(new Error('Invalid EUR asset issuer.'), { status: 400, code: 'invalid_issuer', friendly: true });
  }
  return new StellarSdk.Asset(ASSET_CODE, issuerPublicKey);
}

function checkAmount(amount) {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 100_000) {
    throw Object.assign(new Error('Amount must be a number greater than 0.'), { status: 400, code: 'invalid_amount', friendly: true });
  }
  return amount.toFixed(7);
}

/** Add an EUR trustline to each account that does not have one yet. */
export async function ensureEurTrustlines({ issuer, accounts, limit = '10000' }) {
  const asset = eurAsset(issuer.publicKey());
  await Promise.all(accounts.map(async kp => {
    const acc = await loadAccount(kp.publicKey());
    const has = acc.balances.some(b => b.asset_code === ASSET_CODE && b.asset_issuer === issuer.publicKey());
    if (!has) await submit(kp, [StellarSdk.Operation.changeTrust({ asset, limit })], 'QuoteLock EUR trust');
  }));
  return asset;
}

/** Issue demo EUR from the disposable issuer to an account (a payment). */
export async function issueEur({ issuer, to, amount, memo = 'QuoteLock EUR issue' }) {
  const res = await submit(issuer, [StellarSdk.Operation.payment({
    destination: to.publicKey(), asset: eurAsset(issuer.publicKey()), amount: checkAmount(amount),
  })], memo);
  return { txHash: res.hash, ledger: res.ledger };
}

const notBefore = sec =>
  StellarSdk.Claimant.predicateNot(StellarSdk.Claimant.predicateBeforeRelativeTime(String(sec)));

/**
 * Lock `amount` of `asset` (held by the client) in a claimable balance:
 * tradesperson may claim after `unlockInSec`; client may reclaim after
 * `refundInSec` if it was never claimed. Both predicates are on-chain.
 */
export async function createEscrow({ client, tradesperson, asset, amount, unlockInSec = 15, refundInSec = 3600, memo = 'QuoteLock deposit' }) {
  for (const sec of [unlockInSec, refundInSec]) {
    if (!Number.isInteger(sec) || sec < 0 || sec > 31_536_000) {
      throw Object.assign(new Error('Invalid escrow time-lock.'), { status: 400, code: 'invalid_timelock', friendly: true });
    }
  }
  const op = StellarSdk.Operation.createClaimableBalance({
    asset, amount: checkAmount(amount),
    claimants: [
      new StellarSdk.Claimant(tradesperson.publicKey(), notBefore(unlockInSec)),
      new StellarSdk.Claimant(client.publicKey(), notBefore(refundInSec)),
    ],
  });
  const res = await submit(client, [op], memo);
  const balanceId = await balanceIdForTx(res.hash, tradesperson.publicKey(), client.publicKey());
  if (!balanceId) {
    throw Object.assign(new Error('Escrow was created but its balance ID could not be read from Horizon; check the transaction on the explorer.'),
      { status: 502, code: 'balance_id_missing', friendly: true, txHash: res.hash });
  }
  return { txHash: res.hash, balanceId, ledger: res.ledger };
}

/** Exact balance ID from the tx effects; falls back to a claimant query. */
async function balanceIdForTx(txHash, claimantPub, sponsorPub) {
  try {
    const effects = await withRetry(
      () => server.effects().forTransaction(txHash).limit(50).call(),
      { tries: 4, baseMs: 700, retryable: transient });
    const created = effects.records.find(r => r.type === 'claimable_balance_created');
    if (created?.balance_id) return created.balance_id;
  } catch { /* fall through to claimant query */ }
  try {
    const balances = await server.claimableBalances().claimant(claimantPub).limit(50).call();
    return balances.records.find(b => b.sponsor === sponsorPub)?.id ?? null;
  } catch { return null; }
}

/**
 * Full single-escrow flow: trustlines for client + tradesperson, issuer
 * issues `amount` demo EUR to the client, client locks it in escrow.
 */
export async function createEurEscrow({ issuer, client, tradesperson, amount, unlockInSec = 15, refundInSec = 3600, memo }) {
  const asset = await ensureEurTrustlines({ issuer, accounts: [client, tradesperson] });
  await issueEur({ issuer, to: client, amount });
  const escrow = await createEscrow({ client, tradesperson, asset, amount, unlockInSec, refundInSec, memo });
  return { ...escrow, asset: ASSET_CODE, issuer: issuer.publicKey(), amount };
}

export async function claimEscrow({ claimant, balanceId, memo = 'QuoteLock release' }) {
  const res = await submit(claimant,
    [StellarSdk.Operation.claimClaimableBalance({ balanceId })], memo);
  return { txHash: res.hash, ledger: res.ledger };
}

export async function assetBalance(publicKey, issuerPublicKey) {
  const acc = await loadAccount(publicKey);
  return acc.balances.find(b => b.asset_code === ASSET_CODE && b.asset_issuer === issuerPublicKey)?.balance ?? '0';
}
export async function xlmBalance(publicKey) {
  const acc = await loadAccount(publicKey);
  return acc.balances.find(b => b.asset_type === 'native')?.balance ?? '0';
}

/** Verify a tx hash on Horizon: exists and succeeded. */
export async function verifyTx(txHash) {
  const tx = await withRetry(() => server.transactions().transaction(txHash).call(),
    { tries: 4, baseMs: 700, retryable: transient });
  return { hash: tx.hash, successful: tx.successful === true, ledger: tx.ledger_attr ?? null, memo: tx.memo ?? null };
}
export const explorerTx = hash => `https://stellar.expert/explorer/testnet/tx/${hash}`;
