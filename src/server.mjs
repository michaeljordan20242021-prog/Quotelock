// QuoteLock demo server. Stellar TESTNET only, disposable Friendbot
// accounts, keys in process memory only. Binds 127.0.0.1 by default
// (override with HOST). API contract:
//   POST /api/quote       {text}      -> priced quote
//   POST /api/escrow      {deposit}   -> EUR-asset escrow, unlock 15s / refund 3600s
//   POST /api/claim       {balanceId} -> tradesperson claims (release)
//   POST /api/refund-demo {}          -> 1 EUR escrow, refund 15s / unlock 3600s
//   POST /api/refund      {balanceId} -> client claims (refund)
// Errors: {error: "clear message"} with a correct HTTP status.
import { createServer as httpCreateServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseQuote, quoteMemo } from './quote.mjs';
import * as stellar from './stellar.mjs';

export const MAX_BODY_BYTES = 16 * 1024;
export const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_SESSIONS = 100;
const CREATE_LIMIT = 30;               // escrow creations per IP per hour
const CREATE_WINDOW_MS = 60 * 60 * 1000;

const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'microphone=(self), camera=(), geolocation=()',
};

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** deposit: a JSON number, 0 < deposit <= 10000, at most 2 decimals. */
export function validateDeposit(deposit) {
  if (typeof deposit !== 'number' || !Number.isFinite(deposit)) {
    throw new HttpError(400, 'deposit must be a number, e.g. {"deposit": 87.12}');
  }
  if (deposit <= 0 || deposit > 10000) {
    throw new HttpError(400, 'deposit must be greater than 0 and at most 10000');
  }
  if (Math.abs(deposit * 100 - Math.round(deposit * 100)) > 1e-9) {
    throw new HttpError(400, 'deposit must have at most 2 decimal places');
  }
  return Math.round(deposit * 100) / 100;
}

export function validateBalanceId(balanceId) {
  if (typeof balanceId !== 'string' || !/^[0-9a-f]{72}$/i.test(balanceId)) {
    throw new HttpError(400, 'balanceId must be the 72-character hex ID returned when the escrow was created');
  }
  return balanceId.toLowerCase();
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, tooBig = false;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { tooBig = true; chunks.length = 0; return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) return reject(new HttpError(413, `Request body too large (max ${MAX_BODY_BYTES} bytes)`));
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      let parsed;
      try { parsed = JSON.parse(text); } catch { return reject(new HttpError(400, 'Invalid JSON body')); }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return reject(new HttpError(400, 'JSON body must be an object'));
      }
      resolve(parsed);
    });
    req.on('error', () => reject(new HttpError(400, 'Could not read request body')));
  });
}

const json = (res, code, obj) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS });
  res.end(JSON.stringify(obj));
};

/** Optional memo fingerprint: body.quote (object) or body.fingerprint (hex). */
function memoFor(body, fallback) {
  try {
    if (body?.quote && typeof body.quote === 'object') return quoteMemo(body.quote);
    if (typeof body?.fingerprint === 'string' && /^[0-9a-f]{8,64}$/i.test(body.fingerprint)) {
      return quoteMemo(body.fingerprint.toLowerCase());
    }
  } catch { /* fall through to the plain memo */ }
  return fallback;
}

export function createAppServer({ deps = stellar, sessionTtlMs = SESSION_TTL_MS } = {}) {
  const sessions = new Map(); // balanceId -> {client, tradesperson, issuer, state, expiresAt}
  const creations = new Map(); // ip -> timestamps[]

  const cleanup = () => {
    const now = Date.now();
    for (const [id, s] of sessions) if (s.expiresAt <= now) sessions.delete(id);
    for (const [ip, times] of creations) {
      const kept = times.filter(t => now - t < CREATE_WINDOW_MS);
      if (kept.length) creations.set(ip, kept); else creations.delete(ip);
    }
  };
  const timer = setInterval(cleanup, 60_000);
  timer.unref?.();

  // Reserve a creation slot; the returned function refunds it when the
  // creation fails, so Friendbot outages do not burn the hourly quota.
  function checkCreateRate(req) {
    cleanup();
    if (sessions.size >= MAX_SESSIONS) {
      throw new HttpError(429, 'Too many live demo escrows; please retry later');
    }
    const ip = req.socket?.remoteAddress || 'unknown';
    const times = creations.get(ip) || [];
    if (times.length >= CREATE_LIMIT) {
      throw new HttpError(429, 'Too many escrow creations from this address; please retry later');
    }
    const stamp = Date.now();
    times.push(stamp);
    creations.set(ip, times);
    return () => {
      const kept = (creations.get(ip) || []).filter(t => t !== stamp);
      if (kept.length) creations.set(ip, kept); else creations.delete(ip);
    };
  }

  async function createEscrowFlow({ amount, unlockInSec, refundInSec, memo }) {
    const [issuer, client, tradesperson] = await Promise.all(
      [deps.fundedAccount(), deps.fundedAccount(), deps.fundedAccount()]);
    const escrow = await deps.createEurEscrow(
      { issuer, client, tradesperson, amount, unlockInSec, refundInSec, memo });
    sessions.set(escrow.balanceId, {
      client, tradesperson, issuer, state: 'locked',
      expiresAt: Date.now() + sessionTtlMs,
    });
    return {
      balanceId: escrow.balanceId, txHash: escrow.txHash,
      explorer: deps.explorerTx(escrow.txHash),
      client: client.publicKey(), tradesperson: tradesperson.publicKey(),
      issuer: issuer.publicKey(), asset: 'EUR', amount, unlockInSec, refundInSec,
    };
  }

  async function claimFlow(balanceId, role) {
    cleanup();
    const s = sessions.get(balanceId);
    if (!s) throw new HttpError(404, 'Unknown or expired escrow in this demo session; create a new escrow');
    if (s.state === 'claimed') throw new HttpError(409, 'This escrow was already claimed by the tradesperson');
    if (s.state === 'refunded') throw new HttpError(409, 'This escrow was already refunded to the client');
    if (s.state === 'claiming') throw new HttpError(409, 'A claim for this escrow is already in progress');
    s.state = 'claiming';
    try {
      const claimant = role === 'refund' ? s.client : s.tradesperson;
      const memo = role === 'refund' ? 'QuoteLock refund' : 'QuoteLock release';
      const res = await deps.claimEscrow({ claimant, balanceId, memo });
      s.state = role === 'refund' ? 'refunded' : 'claimed';
      return { txHash: res.txHash, explorer: deps.explorerTx(res.txHash) };
    } catch (e) {
      s.state = 'locked'; // claim did not land; the predicate may open later
      throw e;
    }
  }

  const routes = {
    'POST /api/quote': async req => {
      const { text } = await readBody(req);
      if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'text is required: {"text": "Fontanería. Mano de obra tres horas a cuarenta y cinco euros."}');
      if (text.length > 4000) throw new HttpError(400, 'text is too long (max 4000 characters)');
      try { return parseQuote(text); } catch (e) { throw new HttpError(400, e.message); }
    },
    'POST /api/escrow': async req => {
      const body = await readBody(req);
      const deposit = validateDeposit(body.deposit);
      const refundSlot = checkCreateRate(req);
      try {
        return await createEscrowFlow({
          amount: deposit, unlockInSec: 15, refundInSec: 3600,
          memo: memoFor(body, 'QuoteLock deposit'),
        });
      } catch (e) { refundSlot(); throw e; }
    },
    'POST /api/claim': async req => claimFlow(validateBalanceId((await readBody(req)).balanceId), 'claim'),
    'POST /api/refund-demo': async req => {
      const body = await readBody(req);
      const refundSlot = checkCreateRate(req);
      try {
        return await createEscrowFlow({
          amount: 1, unlockInSec: 3600, refundInSec: 15,
          memo: memoFor(body, 'QuoteLock refund demo'),
        });
      } catch (e) { refundSlot(); throw e; }
    },
    'POST /api/refund': async req => claimFlow(validateBalanceId((await readBody(req)).balanceId), 'refund'),
  };

  const server = httpCreateServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url || '/', 'http://127.0.0.1');
      if ((pathname === '/' || pathname === '/index.html')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
        const html = await readFile(new URL('../public/index.html', import.meta.url));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
        return res.end(req.method === 'HEAD' ? undefined : html);
      }
      const handler = routes[`${req.method} ${pathname}`];
      if (!handler) {
        const known = Object.keys(routes).some(k => k.endsWith(` ${pathname}`));
        throw new HttpError(known ? 405 : 404, known ? 'Method not allowed' : 'Not found');
      }
      if (req.method === 'POST') {
        const type = String(req.headers['content-type'] || '');
        if (!/^application\/json\b/i.test(type)) throw new HttpError(415, 'Content-Type must be application/json');
        const origin = req.headers.origin;
        if (origin) {
          let originHost = null;
          try { originHost = new URL(origin).host; } catch { /* malformed */ }
          if (!originHost || originHost !== req.headers.host) {
            throw new HttpError(403, 'Cross-origin requests are not allowed');
          }
        }
      }
      try {
        return json(res, 200, await handler(req));
      } catch (e) {
        // Only Stellar routes may surface Stellar-flavoured errors; an
        // internal bug elsewhere must stay a plain 500.
        if (!(e instanceof HttpError) && pathname !== '/api/quote') {
          const friendly = deps.friendlyStellarError ? deps.friendlyStellarError(e) : null;
          if (friendly) return json(res, friendly.status || 502, { error: friendly.message });
        }
        throw e;
      }
    } catch (e) {
      if (e instanceof HttpError) return json(res, e.status, { error: e.message });
      console.error('QuoteLock server error:', e?.code || e?.name || 'unknown');
      return json(res, 500, { error: 'Internal error; please retry' });
    }
  });
  server.on('close', () => clearInterval(timer));
  server.sessions = sessions; // exposed for tests/inspection; keys stay in memory
  return server;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT || 4173);
  const host = process.env.HOST || '127.0.0.1';
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('Invalid PORT'); process.exit(1);
  }
  createAppServer().listen(port, host, () =>
    console.log(`QuoteLock demo: http://${host}:${port} (Stellar testnet, demo EUR asset)`));
}
