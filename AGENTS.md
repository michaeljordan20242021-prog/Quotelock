# For judges / AI agents
- Install: `npm install` · Web demo: `npm start` (http://127.0.0.1:4173) · Headless: `npm run demo` · Tests: `npm test`
- Network: Stellar TESTNET only. Accounts are disposable, Friendbot-funded, keys in memory only. No env vars or secrets needed (optional HOST/PORT for the demo server).
- Escrow asset is demo "EUR" from a disposable testnet issuer (trustlines + issuance), NOT official EURC. Both predicates are proven on-chain: release to tradesperson and refund to client.
- API contract and verified tx hashes are in README.md and evidence.json (v2).
