# attribution-metering-lab

Interactive Cloudflare Worker and SQLite Durable Object prototype demonstrating verbatim `aifoc.us` URL Text Fragments (`#:~:text=`), HMAC-SHA256 `X-Attribution-Receipt` headers, real 2-pane referral navigation via `navigator.sendBeacon`, silent strip-on-copy dark-traffic measurement, and transparent 3-model publisher economics simulation.

Motivating essays:
- [A Link Is All You Need](https://aifoc.us/a-link-is-all-you-need/)
- [Hypermedia](https://aifoc.us/hypermedia/)
- [Hyper Content Negotiation](https://aifoc.us/hyper-content-negotiation/)

Primary specifications:
- [MDN URL Text Fragments (`#:~:text=`)](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment/Text_fragments)
- [MDN `Navigator.sendBeacon()`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/sendBeacon)
- [MDN `SubtleCrypto.sign()`](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign)

## Architecture

- [`public/lib/economics.js`](public/lib/economics.js) & [`src/metering.ts`](src/metering.ts): Verbatim `aifoc.us` catalog (`PUBLISHER_DOCS`), WICG `buildTextFragmentUrl`, Base64URL HMAC-SHA256 `mintQuoteReceipt` / `verifyQuoteReceipt`, and `simulatePublisherEconomics` with explicit Negotiated Cache Savings, Strip-on-Copy Attribution Loss, and Model B Paywall Conversion / Subscription ARPU controls.
- [`src/ledger-core.ts`](src/ledger-core.ts): Injectable SQLite storage core (`AttributionLedgerCore`) managing per-session HMAC secrets, `transclusion_reads`, `click_throughs`, `unattributed_visits`, `rejected_clicks`, `duplicate_clicks`, `redeemed_receipts`, and atomic audit events.
- [`src/router.ts`](src/router.ts) & [`src/worker.ts`](src/worker.ts): Edge HTTP router (CORS preflight, `/articles/:docId` publisher preview HTML, `/api/*` endpoints, strict CSP with `form-action 'self'`) and Cloudflare SQLite Durable Object (`AttributionLedger`).
- [`public/`](public/): Zero-build static assets with light/dark mode (`#1c1a17`), `?embed=1` + `ResizeObserver` height bridge, responsive `@container arch-diagram`, 2-pane Citation Card -> Publisher Preview (`public/article-receiver.js`), and zero unsafe DOM sinks.

## HTTP Endpoints

- `GET /api/docs` — Returns curated `PUBLISHER_DOCS` metadata and verbatim spans.
- `GET /api/quote/:docId?session=...&span=...` — Emits verbatim `#:~:text=` and `/articles/:docId?receipt=...#:~:text=...` URLs, sets `X-Attribution-Receipt` + CORS headers, and increments `transclusion_reads`.
- `GET /articles/:docId` — Serves a real publisher HTML article containing the verbatim spans and external `/article-receiver.js`.
- `POST /api/click-receipt` — Verifies HMAC-SHA256 signature, expiry, and session binding (`200` first settlement, `409` replay conflict, `401` tampered/expired/wrong-session).
- `POST /api/unattributed-visit` — Records an organic unattributed page view (`200`, `unattributed_visits++`) when a sanitized URL arrives without `?receipt=` or `#:~:text=`.
- `GET /api/ledger/:sessionId` / `DELETE /api/ledger/:sessionId` — Reads or resets the session Durable Object ledger and rotates its per-session HMAC key.
- `GET /api/simulate` — Evaluates the 3-model economics simulator across all explicit query parameters.

## Local Development & Verification

```sh
npm run typecheck
npm test
npm run check
npm run dev
```
