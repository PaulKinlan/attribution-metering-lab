import {
  DEFAULT_CACHE_SAVINGS_RATE,
  DEFAULT_PAYWALL_CONVERSION_RATE,
  DEFAULT_STRIP_LOSS_RATE,
  DEFAULT_SUBSCRIPTION_ARPU_USD,
  PUBLISHER_DOCS,
  buildTextFragmentUrl,
  decodeQuoteReceipt,
  simulatePublisherEconomics,
  type PublisherDoc
} from "./metering.ts";
import {
  normalizeSessionId,
  type IssueQuoteResult,
  type LedgerSnapshot,
  type UnattributedVisitResult,
  type VerifyClickResult
} from "./ledger-core.ts";

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*"
].join("; ") + ";";

export const NO_CACHE_STATIC_PATHS = new Set([
  "/",
  "/index.html",
  "/styles.css",
  "/app.js",
  "/article-receiver.js"
]);

export const API_CORS_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Attribution-Receipt"
});

export interface LedgerClient {
  issueQuote(params: {
    sessionId: string;
    docId: string;
    spanId: string;
    spanText: string;
    fragmentUrl: string;
    origin: string;
  }): Promise<IssueQuoteResult>;
  verifyAndRecordClick(params: {
    sessionId: string;
    receipt: string;
    transport?: string;
  }): Promise<VerifyClickResult>;
  recordUnattributedVisit(params: {
    sessionId: string;
    docId: string;
    pathname: string;
  }): Promise<UnattributedVisitResult>;
  getSnapshot(sessionId: string): Promise<LedgerSnapshot>;
  resetLedger(sessionId: string): Promise<LedgerSnapshot>;
}

export interface RouterDependencies {
  getLedger(sessionId: string): LedgerClient;
  fetchAsset(request: Request): Promise<Response>;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function withSecurityHeaders(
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
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*"
      }
    }),
    extraHeaders
  );
}

function parseOptionalNumber(raw: string | null, fallback: number): number {
  if (raw === null || raw.trim() === "") {
    return fallback;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : fallback;
}

export function renderArticleHtml(doc: PublisherDoc): string {
  const sectionsHtml = doc.spans
    .map(
      (span) => `      <section class="article-section" data-span-id="${escapeHtml(span.spanId)}">
        <h2>${escapeHtml(span.heading)}</h2>
        <p class="article-span" data-span-id="${escapeHtml(span.spanId)}">${escapeHtml(span.text)}</p>
      </section>`
    )
    .join("\n");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(doc.title)} — Publisher Origin Preview</title>
    <link rel="stylesheet" href="/styles.css" />
    <script type="module" src="/article-receiver.js"></script>
  </head>
  <body class="article-body" data-doc-id="${escapeHtml(doc.id)}">
    <main class="article-page">
      <div id="receiver-status-banner" class="receiver-banner" role="status" aria-live="polite">
        Inspecting arrival URL for signed receipt and #:~:text= fragment...
      </div>

      <header class="article-header">
        <p class="eyebrow">Publisher Origin Document &middot; /articles/${escapeHtml(doc.id)}</p>
        <h1>${escapeHtml(doc.title)}</h1>
        <p class="article-meta">
          By ${escapeHtml(doc.author)} &middot; Published ${escapeHtml(doc.publishedAt)} &middot;
          <a href="${escapeHtml(doc.url)}" target="_blank" rel="noopener noreferrer">Canonical post on aifoc.us &#8599;</a>
        </p>
        <p class="article-summary">${escapeHtml(doc.summary)}</p>
      </header>

      <article class="article-content">
${sectionsHtml}
      </article>

      <footer class="article-footer">
        <p>
          Receiver script (<code>/article-receiver.js</code>) checks <code>location.search</code> for
          <code>?receipt=</code>. Present receipts dispatch <code>navigator.sendBeacon("/api/click-receipt")</code>;
          sanitized URLs lacking a receipt log an organic unattributed read to <code>/api/unattributed-visit</code>.
        </p>
      </footer>
    </main>
  </body>
</html>`;
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const raw = await request.text();
    if (!raw.trim()) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function handleRouterRequest(
  request: Request,
  deps: RouterDependencies
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path.startsWith("/api/") && request.method === "OPTIONS") {
      return withSecurityHeaders(new Response(null, { status: 204 }), {
        ...API_CORS_HEADERS,
        "Access-Control-Max-Age": "86400"
      });
    }

    if (path === "/api/docs" && request.method === "GET") {
      return jsonResponse({
        docs: PUBLISHER_DOCS,
        count: PUBLISHER_DOCS.length
      });
    }

    if (path === "/api/simulate" && request.method === "GET") {
      const result = simulatePublisherEconomics({
        monthlyQueries: parseOptionalNumber(url.searchParams.get("monthlyQueries"), 1_000_000),
        originCrawlRate: parseOptionalNumber(url.searchParams.get("originCrawlRate"), 2.5),
        referralCtr: parseOptionalNumber(url.searchParams.get("referralCtr"), 0.04),
        crawlCostPer1k: parseOptionalNumber(url.searchParams.get("crawlCostPer1k"), 0.5),
        referralValueUsd: parseOptionalNumber(url.searchParams.get("referralValueUsd"), 0.08),
        cacheSavingsRate: parseOptionalNumber(
          url.searchParams.get("cacheSavingsRate"),
          DEFAULT_CACHE_SAVINGS_RATE
        ),
        stripLossRate: parseOptionalNumber(
          url.searchParams.get("stripLossRate"),
          DEFAULT_STRIP_LOSS_RATE
        ),
        paywallConversionRate: parseOptionalNumber(
          url.searchParams.get("paywallConversionRate"),
          DEFAULT_PAYWALL_CONVERSION_RATE
        ),
        subscriptionArpuUsd: parseOptionalNumber(
          url.searchParams.get("subscriptionArpuUsd"),
          DEFAULT_SUBSCRIPTION_ARPU_USD
        )
      });
      return jsonResponse(result);
    }

    if (path.startsWith("/articles/") && request.method === "GET") {
      const docId = decodeURIComponent(path.slice("/articles/".length)).replace(/\/+$/, "");
      const doc = PUBLISHER_DOCS.find((entry) => entry.id === docId);
      if (!doc) {
        return withSecurityHeaders(
          new Response("Article not found", {
            status: 404,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "no-store"
            }
          })
        );
      }

      return withSecurityHeaders(
        new Response(renderArticleHtml(doc), {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-cache"
          }
        })
      );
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

      const ledger = deps.getLedger(sessionId);
      const issued = await ledger.issueQuote({
        sessionId,
        docId: doc.id,
        spanId: selectedSpan.spanId,
        spanText: selectedSpan.text,
        fragmentUrl,
        origin: url.origin
      });

      const articlePath = `/articles/${encodeURIComponent(doc.id)}`;
      const articleBaseUrl = `${url.origin}${articlePath}?receipt=${encodeURIComponent(
        issued.receipt
      )}`;
      const articleUrl = buildTextFragmentUrl(articleBaseUrl, selectedSpan.text, {
        prefix: selectedSpan.prefix,
        suffix: selectedSpan.suffix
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
          articlePath,
          articleUrl,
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
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Expose-Headers":
            "X-Attribution-Receipt, X-Attribution-Policy, X-Text-Fragment"
        }
      );
    }

    if (path === "/api/click-receipt" && request.method === "POST") {
      const body = await readJsonBody(request);
      if (!body) {
        return jsonResponse({ verified: false, error: "Invalid JSON request body" }, 400);
      }

      const receipt = typeof body.receipt === "string" ? body.receipt.trim() : "";
      const decoded = receipt ? decodeQuoteReceipt(receipt) : null;
      const rawSession =
        typeof body.sessionId === "string"
          ? body.sessionId
          : typeof body.session === "string"
            ? body.session
            : decoded?.sessionId;

      if (!rawSession || !receipt) {
        return jsonResponse(
          { verified: false, error: "Both sessionId and receipt are required" },
          400
        );
      }

      const sessionId = normalizeSessionId(rawSession);
      const transport = typeof body.transport === "string" ? body.transport.slice(0, 32) : undefined;
      const ledger = deps.getLedger(sessionId);
      const result = await ledger.verifyAndRecordClick({
        sessionId,
        receipt,
        transport
      });

      console.log(
        JSON.stringify({
          event: result.accepted
            ? "click_verified"
            : result.deduplicated
              ? "click_deduplicated"
              : "click_rejected",
          sessionId,
          accepted: result.accepted,
          deduplicated: result.deduplicated,
          status: result.status,
          reason: result.reason ?? null
        })
      );

      if (result.status === 409) {
        return jsonResponse(
          {
            verified: false,
            deduplicated: true,
            error: "Receipt already redeemed",
            reason: result.reason ?? "already_redeemed",
            payload: result.payload,
            ledger: result.snapshot
          },
          409
        );
      }

      if (!result.accepted) {
        return jsonResponse(
          {
            verified: false,
            deduplicated: false,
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
          deduplicated: false,
          payload: result.payload,
          ledger: result.snapshot
        },
        200
      );
    }

    if (path === "/api/unattributed-visit" && request.method === "POST") {
      const body = await readJsonBody(request);
      if (!body) {
        return jsonResponse({ recorded: false, error: "Invalid JSON request body" }, 400);
      }

      const rawSession =
        typeof body.sessionId === "string"
          ? body.sessionId
          : typeof body.session === "string"
            ? body.session
            : "default";
      const sessionId = normalizeSessionId(rawSession);
      const docId = typeof body.docId === "string" ? body.docId.slice(0, 64) : "unknown";
      const pathname =
        typeof body.pathname === "string"
          ? body.pathname.slice(0, 256)
          : `/articles/${docId}`;

      const ledger = deps.getLedger(sessionId);
      const result = await ledger.recordUnattributedVisit({
        sessionId,
        docId,
        pathname
      });

      console.log(
        JSON.stringify({
          event: "unattributed_visit",
          sessionId,
          docId,
          pathname
        })
      );

      return jsonResponse(
        {
          recorded: true,
          attributed: false,
          reason: result.reason,
          ledger: result.snapshot
        },
        200
      );
    }

    if (path.startsWith("/api/ledger/")) {
      const rawSessionId = decodeURIComponent(path.slice("/api/ledger/".length)).replace(
        /\/+$/,
        ""
      );
      if (!rawSessionId) {
        return jsonResponse({ error: "Session ID is required" }, 400);
      }
      const sessionId = normalizeSessionId(rawSessionId);
      const ledger = deps.getLedger(sessionId);

      if (request.method === "GET") {
        const snapshot = await ledger.getSnapshot(sessionId);
        return jsonResponse({ ledger: snapshot }, 200);
      }
      if (request.method === "DELETE") {
        const snapshot = await ledger.resetLedger(sessionId);
        return jsonResponse({ reset: true, ledger: snapshot }, 200);
      }
      return jsonResponse({ error: "Method not allowed" }, 405);
    }

    if (path.startsWith("/api/")) {
      return jsonResponse({ error: "API route not found", path }, 404);
    }

    const assetResponse = await deps.fetchAsset(request);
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
