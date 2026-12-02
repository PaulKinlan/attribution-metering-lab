import {
  decodeQuoteReceipt,
  mintQuoteReceipt,
  verifyQuoteReceipt,
  type QuoteReceiptPayload
} from "./metering.ts";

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
  unattributedVisits: number;
  rejectedClicks: number;
  duplicateClicks: number;
  clickThroughRate: number;
  readToClickRatio: number | null;
  attributionSurvivalRate: number | null;
  createdAt: number;
  updatedAt: number;
  events: LedgerEventRow[];
}

export interface LedgerSqlCursor<T extends Record<string, unknown>> {
  toArray(): T[];
  one(): T;
}

export interface LedgerStorageAdapter {
  exec<T extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...bindings: unknown[]
  ): LedgerSqlCursor<T>;
  transactionSync<T>(fn: () => T): T;
}

interface LedgerMetaRow extends Record<string, unknown> {
  id: number;
  session_id: string;
  hmac_secret: string;
  key_fingerprint: string;
  transclusion_reads: number;
  click_throughs: number;
  unattributed_visits: number;
  rejected_clicks: number;
  duplicate_clicks: number;
  created_at: number;
  updated_at: number;
}

interface LedgerEventSqlRow extends Record<string, unknown> {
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

export function normalizeSessionId(raw: string | null | undefined): string {
  const trimmed = (raw ?? "default").trim();
  const cleaned = trimmed.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
  return cleaned.length > 0 ? cleaned : "default";
}

export interface IssueQuoteResult {
  receipt: string;
  payload: QuoteReceiptPayload;
  snapshot: LedgerSnapshot;
}

export interface VerifyClickResult {
  accepted: boolean;
  deduplicated: boolean;
  status: number;
  reason?: string;
  payload?: QuoteReceiptPayload;
  snapshot: LedgerSnapshot;
}

export interface UnattributedVisitResult {
  recorded: boolean;
  attributed: false;
  status: number;
  reason: string;
  snapshot: LedgerSnapshot;
}

export class AttributionLedgerCore {
  private readonly storage: LedgerStorageAdapter;
  private readonly nowSeconds: () => number;

  constructor(storage: LedgerStorageAdapter, nowSeconds?: () => number) {
    this.storage = storage;
    this.nowSeconds = nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  }

  initSchema(): void {
    this.storage.exec(`
      CREATE TABLE IF NOT EXISTS ledger_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        session_id TEXT NOT NULL,
        hmac_secret TEXT NOT NULL,
        key_fingerprint TEXT NOT NULL,
        transclusion_reads INTEGER NOT NULL DEFAULT 0,
        click_throughs INTEGER NOT NULL DEFAULT 0,
        unattributed_visits INTEGER NOT NULL DEFAULT 0,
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

    const cols = this.storage
      .exec<{ name: string }>("PRAGMA table_info(ledger_meta)")
      .toArray();
    if (!cols.some((col) => col.name === "unattributed_visits")) {
      this.storage.exec(
        "ALTER TABLE ledger_meta ADD COLUMN unattributed_visits INTEGER NOT NULL DEFAULT 0"
      );
    }
  }

  private async ensureMeta(sessionId: string): Promise<LedgerMetaRow> {
    const existing = this.storage
      .exec<LedgerMetaRow>("SELECT * FROM ledger_meta WHERE id = 1")
      .toArray();
    if (existing.length > 0) {
      return existing[0];
    }

    const secret = generateSessionSecret();
    const fingerprint = await computeKeyFingerprint(secret);
    const nowSec = this.nowSeconds();

    this.storage.exec(
      `INSERT OR IGNORE INTO ledger_meta (
        id, session_id, hmac_secret, key_fingerprint,
        transclusion_reads, click_throughs, unattributed_visits, rejected_clicks, duplicate_clicks,
        created_at, updated_at
      ) VALUES (1, ?, ?, ?, 0, 0, 0, 0, 0, ?, ?)`,
      sessionId,
      secret,
      fingerprint,
      nowSec,
      nowSec
    );

    return this.storage
      .exec<LedgerMetaRow>("SELECT * FROM ledger_meta WHERE id = 1")
      .one();
  }

  private readSnapshotSync(): LedgerSnapshot {
    const meta = this.storage
      .exec<LedgerMetaRow>("SELECT * FROM ledger_meta WHERE id = 1")
      .one();

    const rawEvents = this.storage
      .exec<LedgerEventSqlRow>(
        `SELECT id, event_type, doc_id, receipt_id, span_hash, fragment_url, status_code, detail, created_at
         FROM ledger_events
         ORDER BY id DESC
         LIMIT 25`
      )
      .toArray();

    const reads = Number(meta.transclusion_reads);
    const clicks = Number(meta.click_throughs);
    const unattributed = Number(meta.unattributed_visits ?? 0);
    const totalVisits = clicks + unattributed;
    const clickThroughRate = reads > 0 ? Number((clicks / reads).toFixed(4)) : 0;
    const readToClickRatio = clicks > 0 ? Number((reads / clicks).toFixed(2)) : null;
    const attributionSurvivalRate =
      totalVisits > 0 ? Number((clicks / totalVisits).toFixed(4)) : null;

    return {
      sessionId: meta.session_id,
      keyFingerprint: meta.key_fingerprint,
      transclusionReads: reads,
      clickThroughs: clicks,
      unattributedVisits: unattributed,
      rejectedClicks: Number(meta.rejected_clicks),
      duplicateClicks: Number(meta.duplicate_clicks),
      clickThroughRate,
      readToClickRatio,
      attributionSurvivalRate,
      createdAt: Number(meta.created_at),
      updatedAt: Number(meta.updated_at),
      events: rawEvents.map((row) => ({
        id: Number(row.id),
        eventType: row.event_type,
        docId: row.doc_id,
        receiptId: row.receipt_id,
        spanHash: row.span_hash,
        fragmentUrl: row.fragment_url,
        statusCode: Number(row.status_code),
        detail: row.detail,
        createdAt: Number(row.created_at)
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
    this.storage.exec(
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

    this.storage.exec(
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
    ttlSec?: number;
  }): Promise<IssueQuoteResult> {
    const meta = await this.ensureMeta(params.sessionId);
    const nowSec = this.nowSeconds();
    const receipt = await mintQuoteReceipt({
      docId: params.docId,
      spanText: params.spanText,
      origin: params.origin,
      issuedAt: nowSec,
      ttlSec: params.ttlSec,
      sessionId: meta.session_id,
      keySecret: meta.hmac_secret
    });
    const payload = decodeQuoteReceipt(receipt);
    if (!payload) {
      throw new Error("Failed to decode newly minted receipt");
    }

    this.storage.transactionSync(() => {
      this.storage.exec(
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
    transport?: string;
  }): Promise<VerifyClickResult> {
    const meta = await this.ensureMeta(params.sessionId);
    const nowSec = this.nowSeconds();
    const verification = await verifyQuoteReceipt({
      receipt: params.receipt,
      keySecret: meta.hmac_secret,
      nowSec
    });
    const decoded = verification.payload ?? decodeQuoteReceipt(params.receipt);

    const outcome = this.storage.transactionSync(() => {
      if (!verification.valid || !verification.payload) {
        const reason = verification.reason ?? "invalid_signature";
        this.storage.exec(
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
        this.storage.exec(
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

      const existing = this.storage
        .exec<{ receipt_id: string }>(
          "SELECT receipt_id FROM redeemed_receipts WHERE receipt_id = ?",
          payload.jti
        )
        .toArray();

      if (existing.length > 0) {
        this.storage.exec(
          "UPDATE ledger_meta SET duplicate_clicks = duplicate_clicks + 1, updated_at = ? WHERE id = 1",
          nowSec
        );
        this.insertEventSync({
          eventType: "click_deduplicated",
          docId: payload.docId,
          receiptId: payload.jti,
          spanHash: payload.spanHash,
          fragmentUrl: null,
          statusCode: 409,
          detail: "Replay receipt rejected (409 Conflict); click_throughs unchanged",
          createdAt: nowSec
        });
        return {
          accepted: false,
          deduplicated: true,
          status: 409,
          reason: "already_redeemed",
          payload
        };
      }

      this.storage.exec(
        "INSERT INTO redeemed_receipts (receipt_id, doc_id, redeemed_at) VALUES (?, ?, ?)",
        payload.jti,
        payload.docId,
        nowSec
      );
      this.storage.exec(
        "UPDATE ledger_meta SET click_throughs = click_throughs + 1, updated_at = ? WHERE id = 1",
        nowSec
      );
      const via = params.transport === "sendBeacon" ? " via navigator.sendBeacon" : "";
      this.insertEventSync({
        eventType: "click_verified",
        docId: payload.docId,
        receiptId: payload.jti,
        spanHash: payload.spanHash,
        fragmentUrl: null,
        statusCode: 200,
        detail: `Verified signed receipt${via} and incremented click_throughs`,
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

  async recordUnattributedVisit(params: {
    sessionId: string;
    docId: string;
    pathname: string;
  }): Promise<UnattributedVisitResult> {
    await this.ensureMeta(params.sessionId);
    const nowSec = this.nowSeconds();
    const safeDocId = params.docId ? params.docId.slice(0, 64) : "unknown";
    const safePath = params.pathname ? params.pathname.slice(0, 256) : null;

    this.storage.transactionSync(() => {
      this.storage.exec(
        "UPDATE ledger_meta SET unattributed_visits = unattributed_visits + 1, updated_at = ? WHERE id = 1",
        nowSec
      );
      this.insertEventSync({
        eventType: "unattributed_visit",
        docId: safeDocId,
        receiptId: null,
        spanHash: null,
        fragmentUrl: safePath,
        statusCode: 200,
        detail:
          "Organic page load without ?receipt= or #:~:text= fragment (silent attribution loss / dark traffic)",
        createdAt: nowSec
      });
    });

    return {
      recorded: true,
      attributed: false,
      status: 200,
      reason: "no_receipt_organic_visit",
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
    const nowSec = this.nowSeconds();

    this.storage.transactionSync(() => {
      this.storage.exec("DELETE FROM ledger_events");
      this.storage.exec("DELETE FROM redeemed_receipts");
      this.storage.exec(
        `INSERT OR REPLACE INTO ledger_meta (
          id, session_id, hmac_secret, key_fingerprint,
          transclusion_reads, click_throughs, unattributed_visits, rejected_clicks, duplicate_clicks,
          created_at, updated_at
        ) VALUES (1, ?, ?, ?, 0, 0, 0, 0, 0, ?, ?)`,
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
