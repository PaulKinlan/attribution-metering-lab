import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { AttributionLedgerCore } from "../src/ledger-core.ts";
import { handleRouterRequest } from "../src/router.ts";
import { PUBLISHER_DOCS, mintQuoteReceipt } from "../src/metering.ts";

/**
 * Create a real SQLite-backed LedgerStorageAdapter using node:sqlite (:memory:).
 */
function createSqliteAdapter(db = new DatabaseSync(":memory:")) {
  let inTransaction = false;

  const adapter = {
    exec(query, ...bindings) {
      if (bindings.length === 0 && query.includes(";")) {
        const trimmedStatements = query
          .split(";")
          .map((s) => s.trim())
          .filter(Boolean);
        if (trimmedStatements.length > 1) {
          db.exec(query);
          return {
            toArray: () => [],
            one: () => {
              throw new Error("Multi-statement exec does not return rows");
            }
          };
        }
      }

      const stmt = db.prepare(query);
      const upper = query.trimStart().toUpperCase();
      if (upper.startsWith("SELECT") || upper.startsWith("PRAGMA")) {
        const rows = stmt.all(...bindings);
        return {
          toArray: () => rows,
          one: () => {
            if (rows.length !== 1) {
              throw new Error(`Expected exactly 1 row, got ${rows.length}`);
            }
            return rows[0];
          }
        };
      }

      stmt.run(...bindings);
      return {
        toArray: () => [],
        one: () => {
          throw new Error("Statement did not return rows");
        }
      };
    },
    transactionSync(fn) {
      if (inTransaction) {
        return fn();
      }
      inTransaction = true;
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      } finally {
        inTransaction = false;
      }
    }
  };

  return { db, adapter };
}

describe("AttributionLedgerCore (real SQLite)", () => {
  it("issues quotes, settles valid clicks (200), deduplicates replays (409), and rejects tampering (401)", async () => {
    let clock = 1_760_000_000;
    const { adapter } = createSqliteAdapter();
    const ledger = new AttributionLedgerCore(adapter, () => clock);
    ledger.initSchema();

    const issued = await ledger.issueQuote({
      sessionId: "sess-1",
      docId: "hypermedia",
      spanId: "span-1",
      spanText: PUBLISHER_DOCS[1].spans[0].text,
      fragmentUrl: "https://aifoc.us/hypermedia/#:~:text=The%20early%20years",
      origin: "https://lab.example"
    });

    assert.equal(issued.snapshot.transclusionReads, 1);
    assert.equal(issued.snapshot.clickThroughs, 0);
    assert.equal(issued.snapshot.unattributedVisits, 0);
    assert.equal(issued.snapshot.events[0].eventType, "quote_issued");

    // 1. Valid first redemption -> 200
    clock += 10;
    const firstClick = await ledger.verifyAndRecordClick({
      sessionId: "sess-1",
      receipt: issued.receipt,
      transport: "sendBeacon"
    });
    assert.equal(firstClick.accepted, true);
    assert.equal(firstClick.deduplicated, false);
    assert.equal(firstClick.status, 200);
    assert.equal(firstClick.snapshot.clickThroughs, 1);
    assert.equal(firstClick.snapshot.duplicateClicks, 0);
    assert.equal(firstClick.snapshot.clickThroughRate, 1);
    assert.equal(firstClick.snapshot.readToClickRatio, 1);
    assert.equal(firstClick.snapshot.events[0].eventType, "click_verified");
    assert.ok(firstClick.snapshot.events[0].detail.includes("navigator.sendBeacon"));

    // 2. Replay of redeemed receipt -> 409 Conflict
    clock += 5;
    const replay = await ledger.verifyAndRecordClick({
      sessionId: "sess-1",
      receipt: issued.receipt
    });
    assert.equal(replay.accepted, false);
    assert.equal(replay.deduplicated, true);
    assert.equal(replay.status, 409);
    assert.equal(replay.reason, "already_redeemed");
    assert.equal(replay.snapshot.clickThroughs, 1);
    assert.equal(replay.snapshot.duplicateClicks, 1);
    assert.equal(replay.snapshot.events[0].eventType, "click_deduplicated");
    assert.equal(replay.snapshot.events[0].statusCode, 409);

    // 3. Tampered signature -> 401 Unauthorized
    const parts = issued.receipt.split(".");
    const sig = parts[2];
    const tampered = `${parts[0]}.${parts[1]}.${sig[0] === "A" ? "B" : "A"}${sig.slice(1)}`;
    const bad = await ledger.verifyAndRecordClick({
      sessionId: "sess-1",
      receipt: tampered
    });
    assert.equal(bad.accepted, false);
    assert.equal(bad.deduplicated, false);
    assert.equal(bad.status, 401);
    assert.equal(bad.reason, "invalid_signature");
    assert.equal(bad.snapshot.rejectedClicks, 1);
    assert.equal(bad.snapshot.events[0].eventType, "click_rejected");
    assert.equal(bad.snapshot.events[0].statusCode, 401);
  });

  it("rejects session_mismatch and expired receipts with 401", async () => {
    let clock = 1_760_000_000;
    const { db, adapter } = createSqliteAdapter();
    const ledger = new AttributionLedgerCore(adapter, () => clock);
    ledger.initSchema();

    await ledger.getSnapshot("sess-alpha");
    const metaRow = db.prepare("SELECT hmac_secret FROM ledger_meta WHERE id = 1").get();
    const secret = String(metaRow.hmac_secret);

    // Mint a receipt signed with sess-alpha's secret, but carrying sessionId "sess-other"
    const mismatchedReceipt = await mintQuoteReceipt({
      docId: "hypermedia",
      spanText: PUBLISHER_DOCS[1].spans[0].text,
      origin: "https://lab.example",
      issuedAt: clock,
      ttlSec: 60,
      sessionId: "sess-other",
      keySecret: secret
    });

    const mismatch = await ledger.verifyAndRecordClick({
      sessionId: "sess-alpha",
      receipt: mismatchedReceipt
    });
    assert.equal(mismatch.accepted, false);
    assert.equal(mismatch.status, 401);
    assert.equal(mismatch.reason, "session_mismatch");
    assert.equal(mismatch.snapshot.rejectedClicks, 1);

    // Mint a valid receipt for sess-alpha, then advance clock past exp
    const shortLived = await ledger.issueQuote({
      sessionId: "sess-alpha",
      docId: "hypermedia",
      spanId: "span-1",
      spanText: PUBLISHER_DOCS[1].spans[0].text,
      fragmentUrl: "https://aifoc.us/hypermedia/#:~:text=test",
      origin: "https://lab.example",
      ttlSec: 30
    });
    clock += 31;
    const expired = await ledger.verifyAndRecordClick({
      sessionId: "sess-alpha",
      receipt: shortLived.receipt
    });
    assert.equal(expired.accepted, false);
    assert.equal(expired.status, 401);
    assert.equal(expired.reason, "expired");
    assert.equal(expired.snapshot.rejectedClicks, 2);
  });

  it("tracks unattributed_visits dark traffic, computes survival rate, and resets cleanly with key rotation", async () => {
    const { adapter } = createSqliteAdapter();
    const ledger = new AttributionLedgerCore(adapter);
    ledger.initSchema();

    const q1 = await ledger.issueQuote({
      sessionId: "sess-dark",
      docId: "a-link-is-all-you-need",
      spanId: "span-1",
      spanText: PUBLISHER_DOCS[0].spans[0].text,
      fragmentUrl: "https://aifoc.us/a-link-is-all-you-need/#:~:text=test",
      origin: "https://lab.example"
    });
    await ledger.verifyAndRecordClick({
      sessionId: "sess-dark",
      receipt: q1.receipt
    });

    const dark1 = await ledger.recordUnattributedVisit({
      sessionId: "sess-dark",
      docId: "a-link-is-all-you-need",
      pathname: "/articles/a-link-is-all-you-need"
    });
    assert.equal(dark1.recorded, true);
    assert.equal(dark1.attributed, false);
    assert.equal(dark1.status, 200);
    assert.equal(dark1.snapshot.unattributedVisits, 1);
    assert.equal(dark1.snapshot.clickThroughs, 1);
    assert.equal(dark1.snapshot.attributionSurvivalRate, 0.5);
    assert.equal(dark1.snapshot.events[0].eventType, "unattributed_visit");
    assert.equal(dark1.snapshot.events[0].statusCode, 200);

    const oldFingerprint = dark1.snapshot.keyFingerprint;
    const resetSnap = await ledger.resetLedger("sess-dark");
    assert.equal(resetSnap.transclusionReads, 0);
    assert.equal(resetSnap.clickThroughs, 0);
    assert.equal(resetSnap.unattributedVisits, 0);
    assert.equal(resetSnap.rejectedClicks, 0);
    assert.equal(resetSnap.duplicateClicks, 0);
    assert.equal(resetSnap.attributionSurvivalRate, null);
    assert.equal(resetSnap.events.length, 0);
    assert.notEqual(resetSnap.keyFingerprint, oldFingerprint);

    // Old receipt signed before key rotation must now fail with 401
    const afterReset = await ledger.verifyAndRecordClick({
      sessionId: "sess-dark",
      receipt: q1.receipt
    });
    assert.equal(afterReset.accepted, false);
    assert.equal(afterReset.status, 401);
    assert.equal(afterReset.reason, "invalid_signature");
  });

  it("migrates legacy v1 ledger_meta tables lacking unattributed_visits without data loss", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE ledger_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        session_id TEXT NOT NULL,
        hmac_secret TEXT NOT NULL,
        key_fingerprint TEXT NOT NULL,
        transclusion_reads INTEGER NOT NULL DEFAULT 0,
        click_throughs INTEGER NOT NULL DEFAULT 0,
        rejected_clicks INTEGER NOT NULL DEFAULT 0,
        duplicate_clicks INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO ledger_meta (
        id, session_id, hmac_secret, key_fingerprint,
        transclusion_reads, click_throughs, rejected_clicks, duplicate_clicks,
        created_at, updated_at
      ) VALUES (1, 'legacy-1', '0123456789abcdef0123456789abcdef', 'hmac-sha256:legacy', 5, 2, 1, 0, 1000, 1005);
    `);

    const { adapter } = createSqliteAdapter(db);
    const ledger = new AttributionLedgerCore(adapter);
    ledger.initSchema();

    const snap = await ledger.getSnapshot("legacy-1");
    assert.equal(snap.transclusionReads, 5);
    assert.equal(snap.clickThroughs, 2);
    assert.equal(snap.unattributedVisits, 0);

    const visited = await ledger.recordUnattributedVisit({
      sessionId: "legacy-1",
      docId: "hypermedia",
      pathname: "/articles/hypermedia"
    });
    assert.equal(visited.snapshot.unattributedVisits, 1);
  });
});

describe("Worker HTTP router (CORS, /articles/:docId, settlement status codes)", () => {
  function createRouterHarness() {
    /** @type {Map<string, AttributionLedgerCore>} */
    const sessions = new Map();
    const deps = {
      getLedger(sessionId) {
        let core = sessions.get(sessionId);
        if (!core) {
          const { adapter } = createSqliteAdapter();
          core = new AttributionLedgerCore(adapter);
          core.initSchema();
          sessions.set(sessionId, core);
        }
        return core;
      },
      async fetchAsset(req) {
        return new Response(`asset:${new URL(req.url).pathname}`, { status: 200 });
      }
    };
    return {
      fetch(path, init) {
        return handleRouterRequest(new Request(`https://lab.example${path}`, init), deps);
      }
    };
  }

  it("handles CORS preflight OPTIONS and sets Access-Control headers on /api/quote/:docId", async () => {
    const app = createRouterHarness();

    const preflight = await app.fetch("/api/quote/hypermedia", { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");
    assert.ok(preflight.headers.get("Access-Control-Allow-Methods")?.includes("GET"));
    assert.ok(preflight.headers.get("Access-Control-Allow-Headers")?.includes("X-Attribution-Receipt"));

    const res = await app.fetch("/api/quote/hypermedia?session=cors-test&span=span-2");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
    assert.equal(
      res.headers.get("Access-Control-Expose-Headers"),
      "X-Attribution-Receipt, X-Attribution-Policy, X-Text-Fragment"
    );
    assert.ok(res.headers.get("X-Attribution-Receipt")?.startsWith("v1."));
    assert.ok(res.headers.get("Content-Security-Policy")?.includes("form-action 'self'"));
    assert.equal(res.headers.get("X-Frame-Options"), null);

    const body = await res.json();
    assert.equal(body.docId, "hypermedia");
    assert.equal(body.articlePath, "/articles/hypermedia");
    assert.ok(body.articleUrl.startsWith("https://lab.example/articles/hypermedia?receipt=v1."));
    assert.ok(body.articleUrl.includes("#:~:text="));
    assert.ok(body.fragmentUrl.startsWith("https://aifoc.us/hypermedia/#:~:text="));
  });

  it("serves real HTML articles at /articles/:docId with verbatim spans and external receiver script", async () => {
    const app = createRouterHarness();

    const res = await app.fetch("/articles/a-link-is-all-you-need");
    assert.equal(res.status, 200);
    assert.ok(res.headers.get("Content-Type")?.includes("text/html"));
    assert.equal(res.headers.get("Cache-Control"), "no-cache");
    assert.ok(res.headers.get("Content-Security-Policy")?.includes("form-action 'self'"));

    const html = await res.text();
    for (const span of PUBLISHER_DOCS[0].spans) {
      assert.ok(html.includes(span.text), `article HTML must contain verbatim span ${span.spanId}`);
    }
    assert.ok(html.includes('<script type="module" src="/article-receiver.js"></script>'));
    assert.equal(/\son[a-z]+\s*=/i.test(html), false, "article HTML must not contain inline handlers");

    const missing = await app.fetch("/articles/no-such-article");
    assert.equal(missing.status, 404);
  });

  it("returns 200, 409, 401, 400 on /api/click-receipt and 200 on /api/unattributed-visit", async () => {
    const app = createRouterHarness();

    const quoteRes = await app.fetch("/api/quote/hyper-content-negotiation?session=http-1&span=span-1");
    const quoteBody = await quoteRes.json();

    // First click — omit sessionId to prove receiver resolves sessionId from signed receipt
    const okRes = await app.fetch("/api/click-receipt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ receipt: quoteBody.receipt, transport: "sendBeacon" })
    });
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.verified, true);
    assert.equal(okBody.ledger.clickThroughs, 1);

    // Replay -> 409
    const replayRes = await app.fetch("/api/click-receipt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "http-1", receipt: quoteBody.receipt })
    });
    assert.equal(replayRes.status, 409);
    const replayBody = await replayRes.json();
    assert.equal(replayBody.deduplicated, true);
    assert.equal(replayBody.ledger.duplicateClicks, 1);
    assert.equal(replayBody.ledger.clickThroughs, 1);

    // Tampered -> 401
    const parts = quoteBody.receipt.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2][0] === "A" ? "B" : "A"}${parts[2].slice(1)}`;
    const tamperRes = await app.fetch("/api/click-receipt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "http-1", receipt: tampered })
    });
    assert.equal(tamperRes.status, 401);

    // Malformed JSON -> 400
    const badJson = await app.fetch("/api/click-receipt", {
      method: "POST",
      body: "not-json"
    });
    assert.equal(badJson.status, 400);

    // Unattributed organic visit -> 200
    const darkRes = await app.fetch("/api/unattributed-visit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "http-1",
        docId: "hyper-content-negotiation",
        pathname: "/articles/hyper-content-negotiation"
      })
    });
    assert.equal(darkRes.status, 200);
    const darkBody = await darkRes.json();
    assert.equal(darkBody.attributed, false);
    assert.equal(darkBody.ledger.unattributedVisits, 1);

    // Ledger GET, DELETE, and unsupported method 405
    const getLedger = await app.fetch("/api/ledger/http-1");
    assert.equal(getLedger.status, 200);
    const putLedger = await app.fetch("/api/ledger/http-1", { method: "PUT" });
    assert.equal(putLedger.status, 405);
    const delLedger = await app.fetch("/api/ledger/http-1", { method: "DELETE" });
    assert.equal(delLedger.status, 200);
    const delBody = await delLedger.json();
    assert.equal(delBody.ledger.unattributedVisits, 0);
  });

  it("supports all explicit economics parameters on GET /api/simulate", async () => {
    const app = createRouterHarness();
    const res = await app.fetch(
      "/api/simulate?monthlyQueries=1000000&originCrawlRate=2&referralCtr=0.05&crawlCostPer1k=0.5&referralValueUsd=0.10&cacheSavingsRate=0.5&stripLossRate=0.4&paywallConversionRate=0.0005&subscriptionArpuUsd=10"
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
    const body = await res.json();
    assert.equal(body.inputs.cacheSavingsRate, 0.5);
    assert.equal(body.inputs.stripLossRate, 0.4);
    assert.equal(body.byId["hard-block"].paywallSubscribers, 500);
    assert.equal(body.byId["hard-block"].subscriptionRevenueUsd, 5000);
    assert.equal(body.byId["metered-attribution"].attributedReads, 600_000);
    assert.equal(body.byId["metered-attribution"].crawlRequests, 1_000_000);
  });
});
