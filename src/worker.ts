import { DurableObject } from "cloudflare:workers";
import {
  PUBLISHER_DOCS,
  buildTextFragmentUrl,
  decodeQuoteReceipt,
  mintQuoteReceipt,
  simulatePublisherEconomics,
  verifyQuoteReceipt,
  type QuoteReceiptPayload
} from "./metering.ts";

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*"
].join("; ") + ";";

export interface LedgerEventRow {
  id: number;
  eventType: string;
  docId: string;
  receiptId: string | null;
  spanHash: string | null;
  fragmentUrl: string | null;
  statusCode: number;
  detail: string;
  createdAt: number;
}

export interface LedgerSnapshot {
  sessionId: string;
  keyFingerprint: string;
  transclusionReads: number;
  clickThroughs: number;
  rejectedClicks: number;
  duplicateClicks: number;
  clickThroughRate: number;
  readToClickRatio: number | null;
  createdAt: number;
  updatedAt: number;
  events: LedgerEventRow[];
}

interface LedgerMetaRow {
  [key: string]: SqlStorageValue;
  id: number;
  session_id: string;
  hmac_secret: string;
  key_fingerprint: string;
  transclusion_reads: number;
  click_throughs: number;
  rejected_clicks: number;
  duplicate_clicks: number;
  created_at: number;
  updated_at: number;
}

interface LedgerEventSqlRow {
  [key: string]: SqlStorageValue;
  id: number;
  event_type: string;
  doc_id: string;
  receipt_id: string | null;
  span_hash: string | null;
  fragment_url: string | null;
  status_code: number;
  detail: string;
  created_at: number;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function generateSessionSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

async function computeKeyFingerprint(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return `hmac-sha256:${bytesToHex(new Uint8Array(digest)).slice(0, 12)}`;
}

function normalizeSessionId(raw: string | null | undefined): string {
  const trimmed = (raw ?? "default").trim();
  const cleaned = trimmed.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
  return cleaned.length > 0 ? cleaned : "default";
}

function getLedgerStub(
  env: Env,
  sessionId: string
): DurableObjectStub<AttributionLedger> {
  const id = env.ATTRIBUTION_LEDGER.idFromName(sessionId);
  return env.ATTRIBUTION_LEDGER.get(id);
}

const NO_CACHE_STATIC_PATHS = new Set([
  "/",
  "/index.html",
  "/styles.css",
  "/app.js"
]);

function withSecurityHeaders(
  response: Response,
  extraHeaders: Record<string, string> = {}
): Response {
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.delete("X-Frame-Options");
  for (const [key, value] of Object.entries(extraHeaders)) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return withSecurityHeaders(
    Response.json(body, {
      status,
      headers: {
        "Cache-Control": "no-store"
      }
    }),
    extraHeaders
  );
}

export class AttributionLedger extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS ledger_meta (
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

        CREATE TABLE IF NOT EXISTS ledger_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_type TEXT NOT NULL,
          doc_id TEXT NOT NULL,
          receipt_id TEXT,
          span_hash TEXT,
          fragment_url TEXT,
          status_code INTEGER NOT NULL,
          detail TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_ledger_events_id_desc
          ON ledger_events (id DESC);

        CREATE TABLE IF NOT EXISTS redeemed_receipts (
          receipt_id TEXT PRIMARY KEY,
          doc_id TEXT NOT NULL,
          redeemed_at INTEGER NOT NULL
        );
      `);
    });
  }

  private async ensureMeta(sessionId: string): Promise<LedgerMetaRow> {
    const existing = this.ctx.storage.sql
      .exec<LedgerMetaRow>("SELECT * FROM ledger_meta WHERE id = 1")
      .toArray();
    if (existing.length > 0) {
      return existing[0];
    }

    const secret = generateSessionSecret();
    const fingerprint = await computeKeyFingerprint(secret);
    const nowSec = Math.floor(Date.now() / 1000);

    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO ledger_meta (
        id, session_id, hmac_secret, key_fingerprint,
        transclusion_reads, click_throughs, rejected_clicks, duplicate_clicks,
        created_at, updated_at
      ) VALUES (1, ?, ?, ?, 0, 0, 0, 0, ?, ?)`,
      sessionId,
      secret,
      fingerprint,
      nowSec,
      nowSec
    );

    const created = this.ctx.storage.sql
      .exec<LedgerMetaRow>("SELECT * FROM ledger_meta WHERE id = 1")
      .one();
    return created;
  }

  private readSnapshotSync(): LedgerSnapshot {
    const meta = this.ctx.storage.sql
      .exec<LedgerMetaRow>("SELECT * FROM ledger_meta WHERE id = 1")
      .one();

    const rawEvents = this.ctx.storage.sql
      .exec<LedgerEventSqlRow>(
        `SELECT id, event_type, doc_id, receipt_id, span_hash, fragment_url, status_code, detail, created_at
         FROM ledger_events
         ORDER BY id DESC
         LIMIT 25`
      )
      .toArray();

    const reads = meta.transclusion_reads;
    const clicks = meta.click_throughs;
    const clickThroughRate = reads > 0 ? Number((clicks / reads).toFixed(4)) : 0;
    const readToClickRatio = clicks > 0 ? Number((reads / clicks).toFixed(2)) : null;

    return {
      sessionId: meta.session_id,
      keyFingerprint: meta.key_fingerprint,
      transclusionReads: reads,
      clickThroughs: clicks,
      rejectedClicks: meta.rejected_clicks,
      duplicateClicks: meta.duplicate_clicks,
      clickThroughRate,
      readToClickRatio,
      createdAt: meta.created_at,
      updatedAt: meta.updated_at,
      events: rawEvents.map((row) => ({
        id: row.id,
        eventType: row.event_type,
        docId: row.doc_id,
        receiptId: row.receipt_id,
        spanHash: row.span_hash,
        fragmentUrl: row.fragment_url,
        statusCode: row.status_code,
        detail: row.detail,
        createdAt: row.created_at
      }))
    };
  }

  private insertEventSync(params: {
    eventType: string;
    docId: string;
    receiptId: string | null;
    spanHash: string | null;
    fragmentUrl: string | null;
    statusCode: number;
    detail: string;
    createdAt: number;
  }): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO ledger_events (
        event_type, doc_id, receipt_id, span_hash, fragment_url, status_code, detail, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      params.eventType,
      params.docId,
      params.receiptId,
      params.spanHash,
      params.fragmentUrl,
      params.statusCode,
      params.detail,
      params.createdAt
    );

    this.ctx.storage.sql.exec(
      `DELETE FROM ledger_events
       WHERE id NOT IN (SELECT id FROM ledger_events ORDER BY id DESC LIMIT 100)`
    );
  }

  async issueQuote(params: {
    sessionId: string;
    docId: string;
    spanId: string;
    spanText: string;
    fragmentUrl: string;
    origin: string;
  }): Promise<{
    receipt: string;
    payload: QuoteReceiptPayload;
    snapshot: LedgerSnapshot;
  }> {
    const meta = await this.ensureMeta(params.sessionId);
    const nowSec = Math.floor(Date.now() / 1000);
    const receipt = await mintQuoteReceipt({
      docId: params.docId,
      spanText: params.spanText,
      origin: params.origin,
      issuedAt: nowSec,
      sessionId: meta.session_id,
      keySecret: meta.hmac_secret
    });
    const payload = decodeQuoteReceipt(receipt);
    if (!payload) {
      throw new Error("Failed to decode newly minted receipt");
    }

    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        "UPDATE ledger_meta SET transclusion_reads = transclusion_reads + 1, updated_at = ? WHERE id = 1",
        nowSec
      );
      this.insertEventSync({
        eventType: "quote_issued",
        docId: params.docId,
        receiptId: payload.jti,
        spanHash: payload.spanHash,
        fragmentUrl: params.fragmentUrl,
        statusCode: 200,
        detail: `Issued signed quote for ${params.spanId}`,
        createdAt: nowSec
      });
    });

    return {
      receipt,
      payload,
      snapshot: this.readSnapshotSync()
    };
  }

  async verifyAndRecordClick(params: {
    sessionId: string;
    receipt: string;
  }): Promise<{
    accepted: boolean;
    deduplicated: boolean;
    status: number;
    reason?: string;
    payload?: QuoteReceiptPayload;
    snapshot: LedgerSnapshot;
  }> {
    const meta = await this.ensureMeta(params.sessionId);
    const nowSec = Math.floor(Date.now() / 1000);
    const verification = await verifyQuoteReceipt({
      receipt: params.receipt,
      keySecret: meta.hmac_secret,
      nowSec
    });
    const decoded = verification.payload ?? decodeQuoteReceipt(params.receipt);

    const outcome = this.ctx.storage.transactionSync(() => {
      if (!verification.valid || !verification.payload) {
        const reason = verification.reason ?? "invalid_signature";
        this.ctx.storage.sql.exec(
          "UPDATE ledger_meta SET rejected_clicks = rejected_clicks + 1, updated_at = ? WHERE id = 1",
          nowSec
        );
        this.insertEventSync({
          eventType: "click_rejected",
          docId: decoded?.docId ?? "unknown",
          receiptId: decoded?.jti ?? null,
          spanHash: decoded?.spanHash ?? null,
          fragmentUrl: null,
          statusCode: 401,
          detail: `Rejected receipt: ${reason}`,
          createdAt: nowSec
        });
        return {
          accepted: false,
          deduplicated: false,
          status: 401,
          reason
        };
      }

      const payload = verification.payload;
      if (payload.sessionId && payload.sessionId !== meta.session_id) {
        this.ctx.storage.sql.exec(
          "UPDATE ledger_meta SET rejected_clicks = rejected_clicks + 1, updated_at = ? WHERE id = 1",
          nowSec
        );
        this.insertEventSync({
          eventType: "click_rejected",
          docId: payload.docId,
          receiptId: payload.jti,
          spanHash: payload.spanHash,
          fragmentUrl: null,
          statusCode: 401,
          detail: "Rejected receipt: session_mismatch",
          createdAt: nowSec
        });
        return {
          accepted: false,
          deduplicated: false,
          status: 401,
          reason: "session_mismatch"
        };
      }

      const existing = this.ctx.storage.sql
        .exec<{ receipt_id: string }>(
          "SELECT receipt_id FROM redeemed_receipts WHERE receipt_id = ?",
          payload.jti
        )
        .toArray();

      if (existing.length > 0) {
        this.ctx.storage.sql.exec(
          "UPDATE ledger_meta SET duplicate_clicks = duplicate_clicks + 1, updated_at = ? WHERE id = 1",
          nowSec
        );
        this.insertEventSync({
          eventType: "click_deduplicated",
          docId: payload.docId,
          receiptId: payload.jti,
          spanHash: payload.spanHash,
          fragmentUrl: null,
          statusCode: 200,
          detail: "Duplicate receipt ignored; click_throughs unchanged",
          createdAt: nowSec
        });
        return {
          accepted: true,
          deduplicated: true,
          status: 200,
          payload
        };
      }

      this.ctx.storage.sql.exec(
        "INSERT INTO redeemed_receipts (receipt_id, doc_id, redeemed_at) VALUES (?, ?, ?)",
        payload.jti,
        payload.docId,
        nowSec
      );
      this.ctx.storage.sql.exec(
        "UPDATE ledger_meta SET click_throughs = click_throughs + 1, updated_at = ? WHERE id = 1",
        nowSec
      );
      this.insertEventSync({
        eventType: "click_verified",
        docId: payload.docId,
        receiptId: payload.jti,
        spanHash: payload.spanHash,
        fragmentUrl: null,
        statusCode: 200,
        detail: "Verified signed receipt and incremented click_throughs",
        createdAt: nowSec
      });
      return {
        accepted: true,
        deduplicated: false,
        status: 200,
        payload
      };
    });

    return {
      ...outcome,
      snapshot: this.readSnapshotSync()
    };
  }

  async recordStripOnCopyLoss(params: {
    sessionId: string;
    docId: string;
    strippedUrl: string;
  }): Promise<{
    accepted: false;
    status: number;
    reason: string;
    snapshot: LedgerSnapshot;
  }> {
    await this.ensureMeta(params.sessionId);
    const nowSec = Math.floor(Date.now() / 1000);
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        "UPDATE ledger_meta SET rejected_clicks = rejected_clicks + 1, updated_at = ? WHERE id = 1",
        nowSec
      );
      this.insertEventSync({
        eventType: "strip_on_copy_unattributed",
        docId: params.docId || "unknown",
        receiptId: null,
        spanHash: null,
        fragmentUrl: params.strippedUrl || null,
        statusCode: 400,
        detail: "Strip-on-copy discarded #:~:text= fragment and X-Attribution-Receipt; visit cannot be attributed",
        createdAt: nowSec
      });
    });

    return {
      accepted: false,
      status: 400,
      reason: "receipt_and_fragment_stripped",
      snapshot: this.readSnapshotSync()
    };
  }

  async getSnapshot(sessionId: string): Promise<LedgerSnapshot> {
    await this.ensureMeta(sessionId);
    return this.readSnapshotSync();
  }

  async resetLedger(sessionId: string): Promise<LedgerSnapshot> {
    const secret = generateSessionSecret();
    const fingerprint = await computeKeyFingerprint(secret);
    const nowSec = Math.floor(Date.now() / 1000);

    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM ledger_events");
      this.ctx.storage.sql.exec("DELETE FROM redeemed_receipts");
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO ledger_meta (
          id, session_id, hmac_secret, key_fingerprint,
          transclusion_reads, click_throughs, rejected_clicks, duplicate_clicks,
          created_at, updated_at
        ) VALUES (1, ?, ?, ?, 0, 0, 0, 0, ?, ?)`,
        sessionId,
        secret,
        fingerprint,
        nowSec,
        nowSec
      );
    });

    return this.readSnapshotSync();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const url = new URL(request.url);
      const path = url.pathname;

      if (path === "/api/docs" && request.method === "GET") {
        return jsonResponse({
          docs: PUBLISHER_DOCS,
          count: PUBLISHER_DOCS.length
        });
      }

      if (path === "/api/simulate" && request.method === "GET") {
        const result = simulatePublisherEconomics({
          monthlyQueries: Number(url.searchParams.get("monthlyQueries") ?? 1_000_000),
          originCrawlRate: Number(url.searchParams.get("originCrawlRate") ?? 2.5),
          referralCtr: Number(url.searchParams.get("referralCtr") ?? 0.04),
          crawlCostPer1k: Number(url.searchParams.get("crawlCostPer1k") ?? 0.5),
          referralValueUsd: Number(url.searchParams.get("referralValueUsd") ?? 0.08)
        });
        return jsonResponse(result);
      }

      if (path.startsWith("/api/quote/") && request.method === "GET") {
        const docId = decodeURIComponent(path.slice("/api/quote/".length)).replace(/\/+$/, "");
        const doc = PUBLISHER_DOCS.find((entry) => entry.id === docId);
        if (!doc) {
          return jsonResponse({ error: "Document not found", docId }, 404);
        }

        const spanParam = url.searchParams.get("span");
        let selectedSpan = doc.spans[0];
        if (spanParam) {
          const byId = doc.spans.find((s) => s.spanId === spanParam);
          if (byId) {
            selectedSpan = byId;
          } else if (/^\d+$/.test(spanParam) && doc.spans[Number(spanParam)]) {
            selectedSpan = doc.spans[Number(spanParam)];
          } else {
            return jsonResponse(
              { error: "Unknown span identifier for document", docId, span: spanParam },
              400
            );
          }
        }

        const sessionId = normalizeSessionId(url.searchParams.get("session"));
        const fragmentUrl = buildTextFragmentUrl(doc.url, selectedSpan.text, {
          prefix: selectedSpan.prefix,
          suffix: selectedSpan.suffix
        });

        const stub = getLedgerStub(env, sessionId);
        const issued = await stub.issueQuote({
          sessionId,
          docId: doc.id,
          spanId: selectedSpan.spanId,
          spanText: selectedSpan.text,
          fragmentUrl,
          origin: url.origin
        });

        console.log(
          JSON.stringify({
            event: "quote_issued",
            docId: doc.id,
            spanId: selectedSpan.spanId,
            sessionId,
            receiptId: issued.payload.jti
          })
        );

        return jsonResponse(
          {
            docId: doc.id,
            title: doc.title,
            canonicalUrl: doc.url,
            spanId: selectedSpan.spanId,
            spanHeading: selectedSpan.heading,
            spanText: selectedSpan.text,
            fragmentUrl,
            receipt: issued.receipt,
            payload: issued.payload,
            ledger: issued.snapshot
          },
          200,
          {
            "X-Attribution-Receipt": issued.receipt,
            "X-Attribution-Policy": "metered-transclusion; v=1",
            "X-Text-Fragment": fragmentUrl,
            "Access-Control-Expose-Headers":
              "X-Attribution-Receipt, X-Attribution-Policy, X-Text-Fragment"
          }
        );
      }

      if (path === "/api/click-receipt" && request.method === "POST") {
        let body: {
          sessionId?: string;
          session?: string;
          receipt?: string;
          strippedFragment?: boolean;
          docId?: string;
          strippedUrl?: string;
        } | null = null;
        try {
          body = (await request.json()) as {
            sessionId?: string;
            session?: string;
            receipt?: string;
            strippedFragment?: boolean;
            docId?: string;
            strippedUrl?: string;
          };
        } catch {
          return jsonResponse({ verified: false, error: "Invalid JSON request body" }, 400);
        }

        const rawSession = body?.sessionId ?? body?.session;
        const receipt = typeof body?.receipt === "string" ? body.receipt.trim() : "";

        if (rawSession && typeof rawSession === "string" && body?.strippedFragment && !receipt) {
          const sessionId = normalizeSessionId(rawSession);
          const stub = getLedgerStub(env, sessionId);
          const lost = await stub.recordStripOnCopyLoss({
            sessionId,
            docId: typeof body.docId === "string" ? body.docId.slice(0, 64) : "unknown",
            strippedUrl: typeof body.strippedUrl === "string" ? body.strippedUrl.slice(0, 256) : ""
          });
          return jsonResponse(
            {
              verified: false,
              error: "Receipt and #:~:text= fragment were stripped before reaching origin",
              reason: lost.reason,
              ledger: lost.snapshot
            },
            400
          );
        }

        if (!rawSession || typeof rawSession !== "string" || !receipt) {
          return jsonResponse(
            { verified: false, error: "Both sessionId and receipt are required" },
            400
          );
        }

        const sessionId = normalizeSessionId(rawSession);
        const stub = getLedgerStub(env, sessionId);
        const result = await stub.verifyAndRecordClick({
          sessionId,
          receipt
        });

        console.log(
          JSON.stringify({
            event: result.accepted ? "click_verified" : "click_rejected",
            sessionId,
            accepted: result.accepted,
            deduplicated: result.deduplicated,
            reason: result.reason ?? null
          })
        );

        if (!result.accepted) {
          return jsonResponse(
            {
              verified: false,
              error: "Invalid attribution receipt",
              reason: result.reason ?? "invalid_signature",
              ledger: result.snapshot
            },
            401
          );
        }

        return jsonResponse(
          {
            verified: true,
            deduplicated: result.deduplicated,
            payload: result.payload,
            ledger: result.snapshot
          },
          200
        );
      }

      if (path.startsWith("/api/ledger/")) {
        const rawSessionId = decodeURIComponent(path.slice("/api/ledger/".length)).replace(/\/+$/, "");
        if (!rawSessionId) {
          return jsonResponse({ error: "Session ID is required" }, 400);
        }
        const sessionId = normalizeSessionId(rawSessionId);
        const stub = getLedgerStub(env, sessionId);

        if (request.method === "GET") {
          const snapshot = await stub.getSnapshot(sessionId);
          return jsonResponse({ ledger: snapshot }, 200);
        }
        if (request.method === "DELETE") {
          const snapshot = await stub.resetLedger(sessionId);
          return jsonResponse({ reset: true, ledger: snapshot }, 200);
        }
        return jsonResponse({ error: "Method not allowed" }, 405);
      }

      if (path.startsWith("/api/")) {
        return jsonResponse({ error: "API route not found", path }, 404);
      }

      const assetResponse = await env.ASSETS.fetch(request);
      const cacheHeaders: Record<string, string> =
        NO_CACHE_STATIC_PATHS.has(path) || path.startsWith("/lib/")
          ? { "Cache-Control": "no-cache" }
          : {};
      return withSecurityHeaders(assetResponse, cacheHeaders);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: "unhandled_error", error: message }));
      return jsonResponse({ error: "Internal server error" }, 500);
    }
  }
} satisfies ExportedHandler<Env>;
