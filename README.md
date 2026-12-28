# 🔒 QuoteLock — Say the job. Lock the deposit. Get paid.

**For tradespeople who lose money to no-shows and late payers.**
Dictate a job on site → get a priced quote with VAT in seconds → the client's
deposit is locked in a **Stellar claimable-balance escrow** with two time
predicates: the tradesperson can claim it when the time-lock opens, and the
client can reclaim it later if it was never claimed. Nobody — not even
QuoteLock — holds the money in between.

Built for **Stellar Hacks: Full Orbit** (DoraHacks, Dec 2026). Runs on
**Stellar testnet** with disposable Friendbot accounts. No real money, no
secrets in the repo, keys exist only in process memory.

> **Demo EUR asset:** the escrow is denominated in an asset with code `EUR`
> issued by a disposable testnet account created per demo run (trustlines for
> client and tradesperson, then issuance to the client). It is **not official
> EURC** and has no monetary value. Production path: EURC/USDC on mainnet with
> the parties' own wallets.


## Why this is not another invoice link

Full Orbit already has polished freelance invoicing and payment links.
QuoteLock attacks the moment **before** the invoice: the spoken quote on site,
priced with VAT, with a **30% deposit locked in escrow before work starts** —
so a no-show or a vanishing client no longer costs the tradesperson the day.
Spain alone has ~3.5 million self-employed workers, and late or unpaid
invoices are a structural problem across Europe; deposits are how trades
protect themselves, and Stellar claimable balances make that deposit
trustless, timed, and refundable without a middleman.

## The demo

```bash
npm install
npm start          # http://127.0.0.1:4173 (HOST env to override bind address)
```

1. Click **🎤 Speak** (or keep the pre-filled Spanish dictation; English works too).
2. **Price it** → lines, subtotal 240.00 €, VAT 50.40 €, total **290.40 €**, deposit 87.12 €.
3. **Lock deposit on Stellar** → demo EUR is issued and locked in a real
   testnet claimable balance, link to Stellar Expert. (Creating the three
   disposable accounts + trustlines + issuance + lock takes ~30 s.)
4. Wait 15 s for the time-lock, **Release** → second real transaction.
5. **Refund demo** → a separate 1 EUR escrow whose client-refund predicate
   opens after 15 s, proving the refund path on-chain too.

Headless version (what judges can run in CI):

```bash
npm run demo       # quote -> EUR asset -> lock -> release + refund, prints tx hashes
npm test           # parser + server tests (no network)
```

## Verified on Stellar testnet (2026-12-23)

Demo EUR issuer: `GCNGJDGVM3ADWMEZEKNXEN77HPNUJQCQLCGMXHSHYVFWHU2LEQTIRNUZ`
Client: `GCK6IA53Z7CZBUJNVABUXTPYIFJKAHKJIOOKE4QC3NOGDGLFCBQZ7XBI` ·
Tradesperson: `GARKMSHL44EF5U4LZQZEXXBM3ZJ4MCTMAQHWZQPQ6GLOZWFBKCQEFZ52`

| Step | Transaction |
|---|---|
| Issued 88.12 demo EUR to client | [`d5db226e…448f`](https://stellar.expert/explorer/testnet/tx/d5db226e16d96545839f0d158a1bbb82161295fd0cb2fb8482226374c9de448f) |
| Escrow locked (87.12 EUR, unlock 15 s / refund 1 h, memo = quote fingerprint) | [`3a38e225…ed3`](https://stellar.expert/explorer/testnet/tx/3a38e2259738fd1b25f3519009bc5d40a3e310cb873360715c04500ef5c76ed3) |
| Deposit released to tradesperson | [`f683a40e…bfd`](https://stellar.expert/explorer/testnet/tx/f683a40e50bc277737b72b49d42d82f45aa848738425f8665a83b458af5b9bfd) |
| Refund-demo escrow locked (1 EUR, refund 15 s / unlock 1 h) | [`d1e3e067…78b`](https://stellar.expert/explorer/testnet/tx/d1e3e06767ee08cdc305d627235a36697f3e7a476029797319ae3f035b54678b) |
| Refund-demo returned to client | [`0988dc1d…a48`](https://stellar.expert/explorer/testnet/tx/0988dc1db79a3c397dfc9dc97664af7e7a5f8f4f527835876ab6bb58a4b56a48) |

Claimable balance IDs: `00000000f788b549cf4d6c33264dce414da2b1d907f4ec9d157cf19fb23dc1168213c6cb`
(release) and `0000000048c8acbd0cc047c5fe21abda79cb501f62ccf3a9d8135915696cb013ea9d0670` (refund).
Final balances verified on Horizon: tradesperson 87.1200000 EUR, client 1.0000000 EUR.
Full machine-readable evidence: [`evidence.json`](evidence.json) (v2, public keys + hashes only).

## API

| Endpoint | Body | Returns |
|---|---|---|
| `POST /api/quote` | `{text}` | `{title, lines[{concept,qty,unit,unitPrice,amount}], base, vatRate, vat, total, depositPct, deposit, currency}` |
| `POST /api/escrow` | `{deposit}` (+ optional `quote`/`fingerprint` for the memo) | `{balanceId, txHash, explorer, client, tradesperson, issuer, asset:"EUR", amount, unlockInSec:15, refundInSec:3600}` |
| `POST /api/claim` | `{balanceId}` | `{txHash, explorer}` — release to tradesperson |
| `POST /api/refund-demo` | `{}` | 1 EUR escrow, `refundInSec:15` (same shape as `/api/escrow`) |
| `POST /api/refund` | `{balanceId}` | `{txHash, explorer}` — refund to client |

Errors are `{error: "clear message"}` with a correct HTTP status (400 invalid
input/JSON, 404 unknown escrow, 409 already claimed/refunded or time-lock not
open, 413 body too large, 429 too many creations, 502/503 testnet trouble).
`deposit` must be a JSON number, `0 < deposit <= 10000`, max 2 decimals.

## How it works

- **Deterministic bilingual quote parser** (`src/quote.mjs`) — Spanish and
  English number words ("cuarenta y cinco", "forty-five", "mil",
  "one thousand"), hourly rates ("2 hours at 40 euros"), materials/travel,
  comma-separated lines, decimal commas/points, 21% VAT, 30% deposit, title
  keeps its original accents. No AI API key: the same dictation always prices
  identically, so judges can verify it. Voice input uses the browser's Web
  Speech API.
- **EUR asset + escrow** (`src/stellar.mjs`) — disposable issuer, EUR
  trustlines, issuance, then `createClaimableBalance` with
  `predicateNot(predicateBeforeRelativeTime(...))` for both claimants:
  tradesperson unlocks at T+15 s in the demo (job-completion date in
  production), client refund unlocks at T+1 h in the demo (dispute window in
  production); the refund demo swaps the two. The escrow transaction memo
  carries a truncated sha256 fingerprint of the priced quote (`QL1:…`, ≤28
  bytes). Friendbot/Horizon calls retry transient failures with backoff and
  surface clear errors, never key material.
- **Hardened demo server** (`src/server.mjs`) — binds `127.0.0.1` by default,
  16 KiB body limit, strict deposit/balanceId validation, security headers
  (CSP, `nosniff`, `no-store`), expiring in-memory sessions, idempotent-safe
  claims (second claim → 409), per-IP creation rate limit.

## Honest status

Working: dictation/typing (ES/EN) → quote → demo-EUR issuance → testnet
escrow lock → timed release **and** timed refund → explorer verification,
web UI + CLI + tests.
Mocked for the demo: account funding (Friendbot), disposable EUR issuer
(not EURC), 15-second unlocks, in-memory sessions/keys.
Not built yet: mainnet stablecoin flow, wallet connect, PDF/WhatsApp quote
delivery, dispute UI.

## Stack

Node ≥ 20, `@stellar/stellar-sdk`, zero build step, zero frontend framework.
MIT licensed.
