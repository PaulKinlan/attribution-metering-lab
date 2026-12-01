# attribution-metering-lab

Interactive Cloudflare Worker and SQLite Durable Object prototype demonstrating verifiable quote receipts, URL Text Fragments (`#:~:text=`), edge click-through reconciliation, and 3-model publisher economics simulation.

Motivating essays:
- [A Link Is All You Need](https://aifoc.us/a-link-is-all-you-need/)
- [Hypermedia](https://aifoc.us/hypermedia/)
- [Hyper Content Negotiation](https://aifoc.us/hyper-content-negotiation/)

Primary specifications:
- [MDN URL Text Fragments (`#:~:text=`)](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment/Text_fragments)
- [MDN `SubtleCrypto.sign()`](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign)

## Architecture

- [`public/lib/economics.js`](public/lib/economics.js) & [`src/metering.ts`](src/metering.ts): Pure Web-standard catalog (`PUBLISHER_DOCS`), `buildTextFragmentUrl`, Base64URL HMAC-SHA256 `mintQuoteReceipt` / `verifyQuoteReceipt`, and `simulatePublisherEconomics` across Zero-Click Scraping, Hard Crawl Block / Paywall, and Metered Receipt Attribution.
- [`src/worker.ts`](src/worker.ts): Edge Worker router + SQLite-backed `AttributionLedger` Durable Object storing per-session HMAC secrets, `transclusion_reads`, `click_throughs`, `redeemed_receipts`, and audit events.
- [`public/`](public/): Zero-build static assets with strict CSP (`frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*;`), zero `innerHTML`, interactive workbench, and HTTP Wire / DO SQLite inspector.

## HTTP Endpoints

- `GET /api/docs` — Returns curated `PUBLISHER_DOCS` metadata and spans.
- `GET /api/quote/:docId?session=...&span=...` — Emits a `#:~:text=` fragment URL, sets the HTTP `X-Attribution-Receipt` header, and increments `transclusion_reads` in the session Durable Object.
- `POST /api/click-receipt` — Accepts `{ sessionId, receipt }`, verifies the HMAC-SHA256 signature and expiry, deduplicates replays, increments `click_throughs`, or returns HTTP `401` for tampered tokens.
- `GET /api/ledger/:sessionId` / `DELETE /api/ledger/:sessionId` — Reads or resets the session Durable Object ledger and rotates its per-session HMAC key.

## Local Development & Verification

```sh
npm install
npm run types
npm run check
npm run dev
```
