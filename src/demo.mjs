// One-command judge demo (Stellar TESTNET only):
//   dictated quote -> demo EUR asset (disposable issuer, trustlines,
//   issuance) -> claimable-balance escrow -> timed release to the
//   tradesperson AND a second small escrow refunded to the client,
//   proving both time predicates on-chain.
//   npm run demo
// Prints tx hashes; writes evidence.json only with WRITE_EVIDENCE=1 so a
// judge run never overwrites the verified proof shipped in the repo.
import { writeFileSync } from 'node:fs';
import { parseQuote, quoteFingerprint, quoteMemo } from './quote.mjs';
import {
  fundedAccount, ensureEurTrustlines, issueEur, createEscrow, claimEscrow,
  assetBalance, verifyTx, explorerTx, friendlyStellarError, ASSET_CODE, ASSET_NOTE,
} from './stellar.mjs';

const DICTATION = 'Fontanería, cambio de grifo de cocina. Mano de obra tres horas a cuarenta y cinco euros. Materiales ochenta euros. Desplazamiento veinticinco euros.';
const REFUND_DEMO_EUR = 1;
const sleep = ms => new Promise(r => setTimeout(r, ms));

try {
  const quote = parseQuote(DICTATION);
  const fingerprint = quoteFingerprint(quote);
  console.log('QUOTE', JSON.stringify(quote, null, 2));
  console.log(`Quote fingerprint (sha256): ${fingerprint}`);
  console.log(`Deposit (${quote.depositPct}%): ${quote.deposit} EUR -> locking ${quote.deposit} demo EUR on testnet`);
  console.log(`Asset note: ${ASSET_NOTE}`);

  const [issuer, client, tradesperson] = await Promise.all(
    [fundedAccount(), fundedAccount(), fundedAccount()]);
  console.log('EUR issuer (testnet, disposable):', issuer.publicKey());
  console.log('Client (testnet):', client.publicKey());
  console.log('Tradesperson (testnet):', tradesperson.publicKey());

  const asset = await ensureEurTrustlines({ issuer, accounts: [client, tradesperson] });
  console.log('EUR trustlines set for client and tradesperson.');
  const issued = quote.deposit + REFUND_DEMO_EUR;
  const issuance = await issueEur({ issuer, to: client, amount: issued });
  console.log(`Issued ${issued} demo EUR to client. Tx:`, issuance.txHash, explorerTx(issuance.txHash));

  // Main escrow: tradesperson unlocks at T+15s, client refund at T+1h.
  const escrow = await createEscrow({
    client, tradesperson, asset, amount: quote.deposit,
    unlockInSec: 15, refundInSec: 3600, memo: quoteMemo(quote),
  });
  console.log(`Escrow locked (${quote.deposit} EUR, memo "${quoteMemo(quote)}"). Tx:`,
    escrow.txHash, explorerTx(escrow.txHash));
  console.log('Claimable balance ID:', escrow.balanceId);

  // Refund demo escrow: client refund unlocks at T+15s, tradesperson at T+1h.
  const refundEscrow = await createEscrow({
    client, tradesperson, asset, amount: REFUND_DEMO_EUR,
    unlockInSec: 3600, refundInSec: 15, memo: quoteMemo(quote, ':R'),
  });
  console.log(`Refund-demo escrow locked (${REFUND_DEMO_EUR} EUR). Tx:`,
    refundEscrow.txHash, explorerTx(refundEscrow.txHash));
  console.log('Refund claimable balance ID:', refundEscrow.balanceId);

  console.log('Waiting 17s for both 15s predicates to open (in production: job-completion / dispute dates)...');
  await sleep(17_000);

  const [release, refund] = await Promise.all([
    claimEscrow({ claimant: tradesperson, balanceId: escrow.balanceId, memo: 'QuoteLock release' }),
    claimEscrow({ claimant: client, balanceId: refundEscrow.balanceId, memo: 'QuoteLock refund' }),
  ]);
  console.log('Deposit released to tradesperson. Tx:', release.txHash, explorerTx(release.txHash));
  console.log('Refund-demo returned to client. Tx:', refund.txHash, explorerTx(refund.txHash));

  const [tradespersonEur, clientEur] = await Promise.all([
    assetBalance(tradesperson.publicKey(), issuer.publicKey()),
    assetBalance(client.publicKey(), issuer.publicKey()),
  ]);
  console.log(`Tradesperson demo-EUR balance: ${tradespersonEur} (expected ${quote.deposit.toFixed(7)})`);
  console.log(`Client demo-EUR balance: ${clientEur} (expected ${REFUND_DEMO_EUR.toFixed(7)})`);
  if (Number(tradespersonEur) !== quote.deposit || Number(clientEur) !== REFUND_DEMO_EUR) {
    throw new Error('Final EUR balances do not match the escrow amounts');
  }

  const hashes = {
    issuanceTx: issuance.txHash, escrowTx: escrow.txHash, releaseTx: release.txHash,
    refundEscrowTx: refundEscrow.txHash, refundTx: refund.txHash,
  };
  for (const [name, hash] of Object.entries(hashes)) {
    const v = await verifyTx(hash);
    console.log(`Verified ${name}: ${hash} successful=${v.successful} ledger=${v.ledger}`);
    if (!v.successful) throw new Error(`${name} did not succeed on testnet`);
  }

  const evidence = {
    version: 2,
    network: 'stellar-testnet',
    asset: { code: ASSET_CODE, issuer: issuer.publicKey(), note: ASSET_NOTE },
    quote, quoteFingerprint: fingerprint,
    client: client.publicKey(), tradesperson: tradesperson.publicKey(),
    issuer: issuer.publicKey(),
    ...hashes,
    balanceId: escrow.balanceId,
    refundBalanceId: refundEscrow.balanceId,
    refundDemoAmount: REFUND_DEMO_EUR,
    predicates: {
      escrow: { tradespersonUnlockInSec: 15, clientRefundInSec: 3600 },
      refundDemo: { tradespersonUnlockInSec: 3600, clientRefundInSec: 15 },
    },
    finalBalancesEur: { tradesperson: tradespersonEur, client: clientEur },
    at: new Date().toISOString(),
  };
  if (process.env.WRITE_EVIDENCE === '1') {
    writeFileSync(new URL('../evidence.json', import.meta.url), JSON.stringify(evidence, null, 2) + '\n');
    console.log('Evidence v2 (public keys + tx hashes only) written to evidence.json');
  } else {
    console.log('Evidence not written (set WRITE_EVIDENCE=1 to overwrite evidence.json); hashes above are this run.'); 
  }
} catch (e) {
  console.error('Demo failed:', e?.message || friendlyStellarError(e).message);
  console.error('Already-verified proof (2026-12-23, see evidence.json):');
  console.error('  Lock    https://stellar.expert/explorer/testnet/tx/3a38e2259738fd1b25f3519009bc5d40a3e310cb873360715c04500ef5c76ed3');
  console.error('  Release https://stellar.expert/explorer/testnet/tx/f683a40e50bc277737b72b49d42d82f45aa848738425f8665a83b458af5b9bfd');
  console.error('  Refund  https://stellar.expert/explorer/testnet/tx/0988dc1db79a3c397dfc9dc97664af7e7a5f8f4f527835876ab6bb58a4b56a48');
  process.exit(1);
}
