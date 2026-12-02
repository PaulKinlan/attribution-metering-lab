import {
  DEFAULT_CACHE_SAVINGS_RATE,
  DEFAULT_PAYWALL_CONVERSION_RATE,
  DEFAULT_STRIP_LOSS_RATE,
  DEFAULT_SUBSCRIPTION_ARPU_USD,
  PUBLISHER_DOCS,
  simulatePublisherEconomics
} from "./lib/economics.js";
import { highlightElement } from "./lib/syntax-highlight.js";

/**
 * @typedef {object} LedgerEventRow
 * @property {number} id
 * @property {string} eventType
 * @property {string} docId
 * @property {string | null} receiptId
 * @property {string | null} spanHash
 * @property {string | null} fragmentUrl
 * @property {number} statusCode
 * @property {string} detail
 * @property {number} createdAt
 */

/**
 * @typedef {object} LedgerSnapshot
 * @property {string} sessionId
 * @property {string} keyFingerprint
 * @property {number} transclusionReads
 * @property {number} clickThroughs
 * @property {number} unattributedVisits
 * @property {number} rejectedClicks
 * @property {number} duplicateClicks
 * @property {number} clickThroughRate
 * @property {number | null} readToClickRatio
 * @property {number | null} attributionSurvivalRate
 * @property {number} createdAt
 * @property {number} updatedAt
 * @property {LedgerEventRow[]} events
 */

/**
 * @typedef {object} EconomicsPreset
 * @property {number} monthlyQueries
 * @property {number} originCrawlRate
 * @property {number} referralCtrPct
 * @property {number} crawlCostPer1k
 * @property {number} referralValueUsd
 * @property {number} cacheSavingsPct
 * @property {number} stripLossPct
 * @property {number} paywallConvPct
 * @property {number} paywallArpuUsd
 */

/** @type {EconomicsPreset} */
const DEFAULT_ECON = {
  monthlyQueries: 1_000_000,
  originCrawlRate: 2.5,
  referralCtrPct: 4.0,
  crawlCostPer1k: 0.5,
  referralValueUsd: 0.08,
  cacheSavingsPct: Math.round(DEFAULT_CACHE_SAVINGS_RATE * 100),
  stripLossPct: Math.round(DEFAULT_STRIP_LOSS_RATE * 100),
  paywallConvPct: Number((DEFAULT_PAYWALL_CONVERSION_RATE * 100).toFixed(2)),
  paywallArpuUsd: DEFAULT_SUBSCRIPTION_ARPU_USD
};

const state = {
  docs: [...PUBLISHER_DOCS],
  sessionId: "",
  lastDocId: "",
  lastDocTitle: "",
  lastCanonicalUrl: "",
  lastArticlePath: "",
  lastArticleUrl: "",
  lastReceipt: "",
  lastFragmentUrl: "",
  /** @type {Record<string, unknown> | null} */
  lastPayload: null,
  /** @type {LedgerSnapshot | null} */
  lastSnapshot: null
};

function setupEmbedBridge() {
  const params = new URLSearchParams(window.location.search);
  const isEmbedded = params.get("embed") === "1" || window.self !== window.top;
  if (!isEmbedded) {
    return;
  }

  document.documentElement.dataset.embed = "1";

  let rafId = 0;
  let lastHeight = 0;

  const postHeight = () => {
    rafId = 0;
    const height = Math.ceil(document.documentElement.scrollHeight);
    if (height > 0 && height !== lastHeight) {
      lastHeight = height;
      window.parent.postMessage({ type: "aifocus:lab-height", height }, "*");
    }
  };

  const schedulePost = () => {
    if (!rafId) {
      rafId = window.requestAnimationFrame(postHeight);
    }
  };

  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(schedulePost);
    observer.observe(document.documentElement);
    if (document.body) {
      observer.observe(document.body);
    }
  }
  window.addEventListener("load", schedulePost);
  schedulePost();
}

/**
 * @returns {string}
 */
function createSessionId() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `lab-${suffix}`;
}

/**
 * @param {string | null | undefined} raw
 * @returns {string}
 */
function sanitizeSessionId(raw) {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 64);
  return cleaned || createSessionId();
}

/**
 * @returns {string}
 */
function resolveInitialSessionId() {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get("session");
  if (fromQuery) {
    return sanitizeSessionId(fromQuery);
  }
  try {
    const stored = window.sessionStorage.getItem("attribution-metering-session");
    if (stored) {
      return sanitizeSessionId(stored);
    }
  } catch {
    // Ignore storage errors in sandboxed iframes
  }
  return createSessionId();
}

/**
 * @param {string} sessionId
 */
function persistSessionId(sessionId) {
  try {
    window.sessionStorage.setItem("attribution-metering-session", sessionId);
  } catch {
    // Ignore storage errors
  }
}

/**
 * @param {string} id
 * @returns {HTMLElement}
 */
function el(id) {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`Missing DOM element #${id}`);
  }
  return node;
}

/**
 * @param {string} id
 * @returns {HTMLInputElement}
 */
function inputEl(id) {
  const node = el(id);
  if (!(node instanceof HTMLInputElement)) {
    throw new Error(`Expected HTMLInputElement #${id}`);
  }
  return node;
}

/**
 * @param {string} id
 * @returns {HTMLSelectElement}
 */
function selectEl(id) {
  const node = el(id);
  if (!(node instanceof HTMLSelectElement)) {
    throw new Error(`Expected HTMLSelectElement #${id}`);
  }
  return node;
}

/**
 * @param {string} id
 * @returns {HTMLButtonElement}
 */
function buttonEl(id) {
  const node = el(id);
  if (!(node instanceof HTMLButtonElement)) {
    throw new Error(`Expected HTMLButtonElement #${id}`);
  }
  return node;
}

/**
 * @param {string} id
 * @returns {HTMLAnchorElement}
 */
function anchorEl(id) {
  const node = el(id);
  if (!(node instanceof HTMLAnchorElement)) {
    throw new Error(`Expected HTMLAnchorElement #${id}`);
  }
  return node;
}

/**
 * @param {string} id
 * @returns {HTMLIFrameElement}
 */
function iframeEl(id) {
  const node = el(id);
  if (!(node instanceof HTMLIFrameElement)) {
    throw new Error(`Expected HTMLIFrameElement #${id}`);
  }
  return node;
}

/**
 * @param {number} n
 * @returns {string}
 */
function formatNumber(n) {
  return new Intl.NumberFormat("en-US").format(Math.round(n));
}

/**
 * @param {number} amount
 * @returns {string}
 */
function formatUsd(amount) {
  const abs = Math.abs(amount);
  const formatted = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(abs);
  return amount < 0 ? `-${formatted}` : formatted;
}

/**
 * @param {number | null | undefined} epochSec
 * @returns {string}
 */
function formatTimestamp(epochSec) {
  if (!epochSec) return "—";
  return new Date(epochSec * 1000).toISOString().replace("T", " ").slice(0, 19) + "Z";
}

/**
 * @param {string} segment
 * @returns {Record<string, unknown> | null}
 */
function decodeBase64UrlJson(segment) {
  try {
    const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalized.length % 4;
    const padded = pad === 0 ? normalized : normalized + "=".repeat(4 - pad);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    /** @type {unknown} */
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return /** @type {Record<string, unknown>} */ (parsed);
  } catch {
    return null;
  }
}

/**
 * @param {string} receipt
 * @returns {string}
 */
function mutateReceiptForTamperTest(receipt) {
  const parts = receipt.split(".");
  if (parts.length !== 3) {
    return `${receipt}X`;
  }
  const sig = parts[2];
  if (sig.length < 4) {
    return `${parts[0]}.${parts[1]}.tampered`;
  }
  const idx = 3;
  const replacement = sig[idx] === "A" ? "B" : "A";
  const tamperedSig = sig.slice(0, idx) + replacement + sig.slice(idx + 1);
  return `${parts[0]}.${parts[1]}.${tamperedSig}`;
}

/**
 * @param {string} label
 * @param {"neutral" | "ok" | "warn" | "danger"} [tone]
 */
function setActionStatus(label, tone = "neutral") {
  const badge = el("action-status");
  badge.textContent = label;
  badge.classList.remove("is-ok", "is-warn", "is-danger");
  if (tone === "ok") badge.classList.add("is-ok");
  if (tone === "warn") badge.classList.add("is-warn");
  if (tone === "danger") badge.classList.add("is-danger");
}

/**
 * @param {string} label
 * @param {"neutral" | "ok" | "warn"} [tone]
 */
function setPreviewBadge(label, tone = "neutral") {
  const badge = el("preview-mode-badge");
  badge.textContent = label;
  badge.classList.remove("is-ok", "is-warn");
  if (tone === "ok") badge.classList.add("is-ok");
  if (tone === "warn") badge.classList.add("is-warn");
}

/**
 * @param {{ method: string, path: string, status: number, headers: Headers, body: unknown }} params
 */
function renderWireExchange({ method, path, status, headers, body }) {
  el("wire-request-line").textContent = `${method} ${path}`;
  el("wire-summary-status").textContent = `${method} ${path} -> HTTP ${status}`;

  const statusBadge = el("wire-status-badge");
  statusBadge.textContent = `HTTP ${status}`;
  statusBadge.classList.remove("is-ok", "is-err");
  statusBadge.classList.add(status >= 200 && status < 300 ? "is-ok" : "is-err");

  /** @type {string[]} */
  const headerLines = [];
  const inspectedNames = [
    "content-type",
    "cache-control",
    "access-control-allow-origin",
    "access-control-expose-headers",
    "x-attribution-receipt",
    "x-attribution-policy",
    "x-text-fragment",
    "content-security-policy"
  ];
  for (const name of inspectedNames) {
    const val = headers.get(name);
    if (val) {
      headerLines.push(`${name}: ${val}`);
    }
  }
  const headersText =
    headerLines.length > 0 ? headerLines.join("\n") : "(no inspected headers returned)";
  highlightElement(el("wire-headers-pre"), headersText, "wire");
  highlightElement(el("wire-body-pre"), JSON.stringify(body, null, 2), "json");
}

/**
 * @param {string} receipt
 * @param {Record<string, unknown> | null} [verificationMeta]
 */
function renderReceiptTrace(receipt, verificationMeta = null) {
  if (!receipt) {
    highlightElement(
      el("wire-trace-pre"),
      verificationMeta
        ? JSON.stringify({ receipt: null, edgeVerification: verificationMeta }, null, 2)
        : "Issue or verify a quote receipt to inspect decoded Base64URL fields.",
      verificationMeta ? "json" : "plain"
    );
    const reasonText =
      verificationMeta && typeof verificationMeta.reason === "string"
        ? verificationMeta.reason
        : "HMAC-SHA256";
    el("trace-summary-meta").textContent = reasonText;
    return;
  }

  const parts = receipt.split(".");
  const decoded = parts.length === 3 ? decodeBase64UrlJson(parts[1]) : null;
  const iat = decoded && typeof decoded.iat === "number" ? decoded.iat : null;
  const exp = decoded && typeof decoded.exp === "number" ? decoded.exp : null;
  const jti = decoded && typeof decoded.jti === "string" ? decoded.jti : null;

  const trace = {
    format: parts.length === 3 ? `${parts[0]}.<payloadB64>.<sigB64>` : "malformed",
    tokenLengthBytes: receipt.length,
    segments: {
      version: parts[0] ?? null,
      payloadChars: parts[1]?.length ?? 0,
      signatureChars: parts[2]?.length ?? 0
    },
    decodedPayload: decoded,
    issuedAtIso: iat ? formatTimestamp(iat) : null,
    expiresAtIso: exp ? formatTimestamp(exp) : null,
    edgeVerification: verificationMeta
  };
  el("trace-summary-meta").textContent = jti ? `jti:${jti}` : "HMAC-SHA256";
  highlightElement(el("wire-trace-pre"), JSON.stringify(trace, null, 2), "json");
}

/**
 * @param {LedgerSnapshot | null | undefined} snapshot
 */
function renderLedgerSnapshot(snapshot) {
  state.lastSnapshot = snapshot ?? null;
  if (!snapshot) return;

  el("stat-reads").textContent = formatNumber(snapshot.transclusionReads);
  el("stat-clicks").textContent = formatNumber(snapshot.clickThroughs);
  el("stat-unattributed").textContent = formatNumber(snapshot.unattributedVisits ?? 0);
  el("stat-ctr").textContent = `${(snapshot.clickThroughRate * 100).toFixed(1)}%`;
  el("stat-survival").textContent =
    snapshot.attributionSurvivalRate === null || snapshot.attributionSurvivalRate === undefined
      ? "—"
      : `${(snapshot.attributionSurvivalRate * 100).toFixed(1)}%`;
  el("stat-rejected").textContent = `${snapshot.rejectedClicks} / ${snapshot.duplicateClicks}`;
  el("stat-fingerprint").textContent = snapshot.keyFingerprint || "uninitialized";

  buttonEl("sync-ctr-btn").disabled = snapshot.transclusionReads === 0;

  const events = Array.isArray(snapshot.events) ? snapshot.events : [];
  el("ledger-events-count").textContent = `${events.length} event${events.length === 1 ? "" : "s"}`;

  if (events.length === 0) {
    highlightElement(
      el("wire-ledger-pre"),
      `Session "${snapshot.sessionId}" initialized (${snapshot.keyFingerprint}).\nNo quote, click, or dark-traffic events recorded yet.`,
      "plain"
    );
    return;
  }

  const lines = events.map((ev) => {
    const ts = formatTimestamp(ev.createdAt);
    const jti = ev.receiptId ? ` jti=${ev.receiptId}` : "";
    return `#${ev.id} [${ts}] HTTP ${ev.statusCode} ${ev.eventType} doc=${ev.docId}${jti} — ${ev.detail}`;
  });
  highlightElement(el("wire-ledger-pre"), lines.join("\n"), "wire");
}

function updateCitationButtons() {
  const hasReceipt = Boolean(state.lastReceipt);
  buttonEl("verify-click-btn").disabled = !hasReceipt;
  buttonEl("dedupe-click-btn").disabled = !hasReceipt;
  buttonEl("tamper-click-btn").disabled = !hasReceipt;
  buttonEl("copy-sanitized-btn").disabled = !state.lastArticlePath;
  buttonEl("copy-fragment-btn").disabled = !state.lastFragmentUrl;

  const directLink = anchorEl("citation-direct-link");
  const sanitizedLink = anchorEl("citation-sanitized-link");
  directLink.classList.toggle("is-disabled", !state.lastArticleUrl);
  sanitizedLink.classList.toggle("is-disabled", !state.lastArticlePath);
}

/**
 * @param {Record<string, unknown>} data
 */
function renderIssuedCitation(data) {
  state.lastDocId = typeof data.docId === "string" ? data.docId : "";
  state.lastDocTitle = typeof data.title === "string" ? data.title : state.lastDocId;
  state.lastCanonicalUrl = typeof data.canonicalUrl === "string" ? data.canonicalUrl : "";
  state.lastArticlePath =
    typeof data.articlePath === "string"
      ? data.articlePath
      : state.lastDocId
        ? `/articles/${encodeURIComponent(state.lastDocId)}`
        : "";
  state.lastArticleUrl = typeof data.articleUrl === "string" ? data.articleUrl : "";
  state.lastReceipt = typeof data.receipt === "string" ? data.receipt : "";
  state.lastFragmentUrl = typeof data.fragmentUrl === "string" ? data.fragmentUrl : "";
  state.lastPayload =
    data.payload && typeof data.payload === "object" && !Array.isArray(data.payload)
      ? /** @type {Record<string, unknown>} */ (data.payload)
      : null;

  el("issued-span-text").textContent = typeof data.spanText === "string" ? data.spanText : "";
  el("issued-receipt-token").textContent = state.lastReceipt || "—";

  const directLink = anchorEl("citation-direct-link");
  if (state.lastArticleUrl) {
    directLink.href = state.lastArticleUrl;
    el("citation-direct-url-preview").textContent = state.lastArticleUrl;
  } else {
    directLink.href = "#referral-bench";
    el("citation-direct-url-preview").textContent = "—";
  }

  const sanitizedLink = anchorEl("citation-sanitized-link");
  if (state.lastArticlePath) {
    sanitizedLink.href = state.lastArticlePath;
    el("sanitized-markdown-preview").textContent = `[${state.lastDocTitle}](${state.lastArticlePath})`;
  } else {
    sanitizedLink.href = "#referral-bench";
    el("sanitized-markdown-preview").textContent = "[Article title](/articles/...)";
  }

  const externalLink = anchorEl("issued-fragment-link");
  if (state.lastFragmentUrl) {
    try {
      const parsed = new URL(state.lastFragmentUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        externalLink.href = parsed.toString();
        externalLink.textContent = parsed.toString();
        externalLink.classList.remove("is-empty");
      }
    } catch {
      externalLink.href = "#referral-bench";
      externalLink.textContent = "—";
      externalLink.classList.add("is-empty");
    }
  } else {
    externalLink.href = "#referral-bench";
    externalLink.textContent = "—";
    externalLink.classList.add("is-empty");
  }

  updateCitationButtons();
  renderReceiptTrace(state.lastReceipt, { status: "minted_at_origin" });
}

function clearIssuedCitation() {
  state.lastDocId = "";
  state.lastDocTitle = "";
  state.lastCanonicalUrl = "";
  state.lastArticlePath = "";
  state.lastArticleUrl = "";
  state.lastReceipt = "";
  state.lastFragmentUrl = "";
  state.lastPayload = null;

  el("issued-span-text").textContent =
    "Issue a quote below or in Quick Experiments to populate a verbatim aifoc.us citation card and signed receipt.";
  el("issued-receipt-token").textContent = "—";
  el("citation-direct-url-preview").textContent = "—";
  el("sanitized-markdown-preview").textContent = "[Article title](/articles/...)";

  const directLink = anchorEl("citation-direct-link");
  directLink.href = "#referral-bench";
  const sanitizedLink = anchorEl("citation-sanitized-link");
  sanitizedLink.href = "#referral-bench";

  const externalLink = anchorEl("issued-fragment-link");
  externalLink.href = "#referral-bench";
  externalLink.textContent = "—";
  externalLink.classList.add("is-empty");

  updateCitationButtons();
  renderReceiptTrace("");
}

function populateDocSelectors() {
  const docSelect = selectEl("doc-select");
  const docOptions = state.docs.map((doc) => {
    const opt = document.createElement("option");
    opt.value = doc.id;
    opt.textContent = doc.title;
    return opt;
  });
  docSelect.replaceChildren(...docOptions);
  populateSpanSelector();
}

function populateSpanSelector() {
  const docId = selectEl("doc-select").value;
  const doc = state.docs.find((d) => d.id === docId) ?? state.docs[0];
  if (!doc) return;

  el("doc-summary").textContent = doc.summary;

  const spanSelect = selectEl("span-select");
  const spanOptions = doc.spans.map((span) => {
    const opt = document.createElement("option");
    opt.value = span.spanId;
    opt.textContent = `${span.spanId}: ${span.heading}`;
    return opt;
  });
  spanSelect.replaceChildren(...spanOptions);
}

/**
 * Safely parse JSON responses from the Worker without throwing on non-JSON errors.
 * @param {string} path
 * @param {RequestInit} [options]
 * @returns {Promise<{ res: Response, body: Record<string, unknown> }>}
 */
async function apiJson(path, options = {}) {
  const method = options.method || "GET";
  const res = await fetch(path, options);
  const rawText = await res.text();
  /** @type {Record<string, unknown>} */
  let body = {};
  if (rawText.trim().length > 0) {
    try {
      /** @type {unknown} */
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = /** @type {Record<string, unknown>} */ (parsed);
      } else {
        body = { data: parsed };
      }
    } catch {
      body = {
        error: "Non-JSON response from edge Worker",
        status: res.status,
        rawText: rawText.slice(0, 400)
      };
    }
  }

  renderWireExchange({
    method,
    path,
    status: res.status,
    headers: res.headers,
    body
  });
  return { res, body };
}

/**
 * @param {string} sessionId
 */
async function loadLedger(sessionId) {
  const cleaned = sanitizeSessionId(sessionId);
  state.sessionId = cleaned;
  inputEl("session-id-input").value = cleaned;
  persistSessionId(cleaned);

  const { res, body } = await apiJson(`/api/ledger/${encodeURIComponent(cleaned)}`);
  if (res.ok && body.ledger) {
    renderLedgerSnapshot(/** @type {LedgerSnapshot} */ (body.ledger));
  }
}

/**
 * Refresh the DO ledger after an iframe sendBeacon write settles.
 * @param {number} previousEventId
 */
async function refreshLedgerAfterBeacon(previousEventId) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 120 + attempt * 100));
    const { res, body } = await apiJson(`/api/ledger/${encodeURIComponent(state.sessionId)}`);
    if (res.ok && body.ledger) {
      const snapshot = /** @type {LedgerSnapshot} */ (body.ledger);
      renderLedgerSnapshot(snapshot);
      const newestId = snapshot.events[0]?.id ?? 0;
      if (newestId > previousEventId) {
        return snapshot;
      }
    }
  }
  return state.lastSnapshot;
}

/**
 * @returns {Promise<boolean>}
 */
async function issueQuote() {
  const docId = selectEl("doc-select").value;
  const spanId = selectEl("span-select").value;
  const path = `/api/quote/${encodeURIComponent(docId)}?session=${encodeURIComponent(
    state.sessionId
  )}&span=${encodeURIComponent(spanId)}`;

  setActionStatus("Issuing quote...", "warn");
  const { res, body } = await apiJson(path);
  if (res.ok) {
    renderIssuedCitation(body);
    if (body.ledger) {
      renderLedgerSnapshot(/** @type {LedgerSnapshot} */ (body.ledger));
    }
    setActionStatus("200 Quote Issued", "ok");
  } else {
    setActionStatus(`HTTP ${res.status} Error`, "danger");
  }
  return res.ok;
}

/**
 * @param {string} receiptToSend
 * @param {string} modeLabel
 */
async function submitClickReceipt(receiptToSend, modeLabel) {
  if (!receiptToSend) return;
  setActionStatus(`Submitting (${modeLabel})...`, "warn");

  const { res, body } = await apiJson("/api/click-receipt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionId: state.sessionId,
      receipt: receiptToSend,
      transport: "direct_post"
    })
  });

  if (body.ledger) {
    renderLedgerSnapshot(/** @type {LedgerSnapshot} */ (body.ledger));
  }

  renderReceiptTrace(receiptToSend, {
    httpStatus: res.status,
    verified: Boolean(body.verified),
    deduplicated: Boolean(body.deduplicated),
    reason: typeof body.reason === "string" ? body.reason : null
  });

  if (res.status === 409) {
    setActionStatus("409 Replay Rejected", "warn");
  } else if (res.status === 200 && body.verified) {
    setActionStatus("200 Click Verified", "ok");
  } else {
    const reason = typeof body.reason === "string" ? body.reason : "invalid";
    setActionStatus(`401 Rejected (${reason})`, "danger");
  }
}

/**
 * Navigate Pane 2 iframe to the attributed citation URL (triggers real sendBeacon settlement).
 */
async function navigateAttributedPreview() {
  if (!state.lastArticleUrl) {
    const ok = await issueQuote();
    if (!ok) return;
  }
  if (!state.lastArticleUrl) return;
  el("preview-url-bar").textContent = state.lastArticleUrl;
  setPreviewBadge("Loading attributed link...", "ok");
  setActionStatus("Navigating Preview (Attributed)...", "warn");
  iframeEl("publisher-preview-frame").src = state.lastArticleUrl;
}

/**
 * Strip query + fragment via sanitized Markdown copy and navigate Pane 2 to bare /articles/:docId.
 */
async function copySanitizedAndNavigatePreview() {
  if (!state.lastArticlePath) {
    const ok = await issueQuote();
    if (!ok) return;
  }
  if (!state.lastArticlePath) return;

  const sanitizedMd = `[${state.lastDocTitle}](${state.lastArticlePath})`;
  try {
    await navigator.clipboard.writeText(sanitizedMd);
  } catch {
    // Clipboard access can be restricted inside cross-origin embeds
  }

  el("preview-url-bar").textContent = `${window.location.origin}${state.lastArticlePath}`;
  setPreviewBadge("Loading stripped URL...", "warn");
  setActionStatus("Navigating Preview (Stripped / Dark Traffic)...", "warn");
  iframeEl("publisher-preview-frame").src = state.lastArticlePath;
}

async function resetCurrentLedger() {
  setActionStatus("Resetting ledger...", "warn");
  const { res, body } = await apiJson(
    `/api/ledger/${encodeURIComponent(state.sessionId)}`,
    { method: "DELETE" }
  );
  if (res.ok && body.ledger) {
    renderLedgerSnapshot(/** @type {LedgerSnapshot} */ (body.ledger));
    clearIssuedCitation();
    iframeEl("publisher-preview-frame").src = "about:blank";
    el("preview-url-bar").textContent =
      "Click an attributed or stripped link in Pane 1 to navigate /articles/:docId";
    setPreviewBadge("Idle", "neutral");
    setActionStatus("Ledger Reset", "neutral");
  }
}

function readEconomicsInputs() {
  return {
    monthlyQueries: Number(inputEl("slider-queries").value),
    originCrawlRate: Number(inputEl("slider-crawl-rate").value),
    referralCtr: Number(inputEl("slider-ctr").value) / 100,
    crawlCostPer1k: Number(inputEl("slider-crawl-cost").value),
    referralValueUsd: Number(inputEl("slider-referral-val").value),
    cacheSavingsRate: Number(inputEl("slider-cache-savings").value) / 100,
    stripLossRate: Number(inputEl("slider-strip-loss").value) / 100,
    paywallConversionRate: Number(inputEl("slider-paywall-conv").value) / 100,
    subscriptionArpuUsd: Number(inputEl("slider-paywall-arpu").value)
  };
}

/**
 * @param {string} labelText
 * @param {string} valueText
 * @returns {HTMLDivElement}
 */
function buildStatCell(labelText, valueText) {
  const wrap = document.createElement("div");
  wrap.className = "model-stat";

  const label = document.createElement("span");
  label.className = "model-stat-label";
  label.textContent = labelText;

  const val = document.createElement("span");
  val.className = "model-stat-val";
  val.textContent = valueText;

  wrap.replaceChildren(label, val);
  return wrap;
}

function renderEconomics() {
  const inputs = readEconomicsInputs();
  const sim = simulatePublisherEconomics(inputs);

  el("out-queries").textContent = formatNumber(inputs.monthlyQueries);
  el("out-crawl-rate").textContent = `${inputs.originCrawlRate.toFixed(1)}x`;
  el("out-ctr").textContent = `${(inputs.referralCtr * 100).toFixed(1)}%`;
  el("out-crawl-cost").textContent = `$${inputs.crawlCostPer1k.toFixed(2)}`;
  el("out-referral-val").textContent = `$${inputs.referralValueUsd.toFixed(2)}`;
  el("out-cache-savings").textContent = `${Math.round(inputs.cacheSavingsRate * 100)}%`;
  el("out-strip-loss").textContent = `${Math.round(inputs.stripLossRate * 100)}%`;
  const subs = sim.byId["hard-block"].paywallSubscribers;
  el("out-paywall-conv").textContent = `${(inputs.paywallConversionRate * 100).toFixed(2)}% (${formatNumber(subs)} subs)`;
  el("out-paywall-arpu").textContent = `$${inputs.subscriptionArpuUsd.toFixed(2)}`;

  const breakEvenNode = el("breakeven-ctr-value");
  breakEvenNode.textContent =
    sim.breakEvenCtr === null ? "N/A" : `${(sim.breakEvenCtr * 100).toFixed(2)}%`;

  const maxMagnitude = Math.max(
    1,
    ...sim.models.map((m) => Math.abs(m.netSustainabilityUsd))
  );

  const cards = sim.models.map((model) => {
    const card = document.createElement("article");
    card.className =
      model.id === "metered-attribution" ? "model-card is-featured" : "model-card";

    const head = document.createElement("div");
    head.className = "model-head";

    const title = document.createElement("h3");
    title.className = "model-title";
    title.textContent = model.label;

    const net = document.createElement("span");
    const isPositive = model.netSustainabilityUsd >= 0;
    net.className = `model-net ${isPositive ? "is-positive" : "is-negative"}`;
    net.textContent = `${formatUsd(model.netSustainabilityUsd)} / mo`;

    head.replaceChildren(title, net);

    const desc = document.createElement("p");
    desc.className = "model-desc";
    desc.textContent = model.description;

    const track = document.createElement("div");
    track.className = "bar-track";
    const fill = document.createElement("div");
    fill.className = `bar-fill ${isPositive ? "is-positive" : "is-negative"}`;
    const pct = Math.max(
      4,
      Math.round((Math.abs(model.netSustainabilityUsd) / maxMagnitude) * 100)
    );
    fill.style.setProperty("--bar-pct", `${pct}%`);
    track.replaceChildren(fill);

    const stats = document.createElement("div");
    stats.className = "model-stats";
    if (model.id === "hard-block") {
      stats.replaceChildren(
        buildStatCell("Subscribers", formatNumber(model.paywallSubscribers)),
        buildStatCell("Blocked Crawls", formatNumber(model.crawlRequests)),
        buildStatCell("Edge Cost", formatUsd(model.crawlCostUsd)),
        buildStatCell("Sub. Revenue", formatUsd(model.subscriptionRevenueUsd))
      );
    } else {
      stats.replaceChildren(
        buildStatCell("Attributed Reads", formatNumber(model.attributedReads)),
        buildStatCell("Dark Traffic", formatNumber(model.unattributedReads)),
        buildStatCell("Crawl Cost", formatUsd(model.crawlCostUsd)),
        buildStatCell("Referral Rev.", formatUsd(model.referralRevenueUsd))
      );
    }

    card.replaceChildren(head, desc, track, stats);
    return card;
  });

  el("models-container").replaceChildren(...cards);
}

/**
 * @param {EconomicsPreset} preset
 */
function applyEconomicsPreset(preset) {
  inputEl("slider-queries").value = String(preset.monthlyQueries);
  inputEl("slider-crawl-rate").value = String(preset.originCrawlRate);
  inputEl("slider-ctr").value = String(preset.referralCtrPct);
  inputEl("slider-crawl-cost").value = String(preset.crawlCostPer1k);
  inputEl("slider-referral-val").value = String(preset.referralValueUsd);
  inputEl("slider-cache-savings").value = String(preset.cacheSavingsPct);
  inputEl("slider-strip-loss").value = String(preset.stripLossPct);
  inputEl("slider-paywall-conv").value = String(preset.paywallConvPct);
  inputEl("slider-paywall-arpu").value = String(preset.paywallArpuUsd);
  renderEconomics();
}

function installPopoverFallbackIfNeeded() {
  if ("popover" in HTMLElement.prototype) {
    return;
  }
  const btn = el("grammar-popover-btn");
  const pop = el("receipt-grammar-popover");
  btn.addEventListener("click", () => {
    pop.classList.toggle(":popover-open");
  });
}

function highlightStaticCodeBlocks() {
  document.querySelectorAll("pre.blueprint-code code").forEach((codeEl) => {
    if (codeEl instanceof HTMLElement) {
      highlightElement(codeEl);
    }
  });
}

/**
 * Handle same-origin notifications from /articles/:docId receiver script.
 * @param {MessageEvent<unknown>} event
 */
function handleArticleVisitMessage(event) {
  if (event.origin !== window.location.origin) {
    return;
  }
  if (!event.data || typeof event.data !== "object") {
    return;
  }
  const msg = /** @type {Record<string, unknown>} */ (event.data);
  if (msg.type !== "aifocus:article-visit") {
    return;
  }

  const visitedUrl = typeof msg.url === "string" ? msg.url : "";
  if (visitedUrl) {
    el("preview-url-bar").textContent = visitedUrl;
  }

  const prevEventId = state.lastSnapshot?.events?.[0]?.id ?? 0;
  const attributed = Boolean(msg.attributed);

  if (attributed) {
    setPreviewBadge("Attributed · sendBeacon", "ok");
    const receipt = typeof msg.receipt === "string" ? msg.receipt : state.lastReceipt;
    renderReceiptTrace(receipt, {
      transport: "navigator.sendBeacon",
      beaconQueued: Boolean(msg.beaconQueued),
      highlightedSpanId: msg.highlightedSpanId ?? null,
      hasTextFragment: Boolean(msg.hasTextFragment),
      url: visitedUrl
    });
    void refreshLedgerAfterBeacon(prevEventId).then((snapshot) => {
      const latest = snapshot?.events?.[0];
      if (latest?.eventType === "click_deduplicated") {
        setActionStatus("409 Replay (sendBeacon)", "warn");
      } else if (latest?.eventType === "click_rejected") {
        setActionStatus("401 Rejected (sendBeacon)", "danger");
      } else {
        setActionStatus("200 Click Settled (sendBeacon)", "ok");
      }
    });
  } else {
    setPreviewBadge("Unattributed · Dark Traffic", "warn");
    renderReceiptTrace("", {
      transport: "navigator.sendBeacon",
      endpoint: "/api/unattributed-visit",
      attributed: false,
      reason: "no_receipt_organic_visit",
      hasTextFragment: Boolean(msg.hasTextFragment),
      strippedUrl: visitedUrl
    });
    void refreshLedgerAfterBeacon(prevEventId).then(() => {
      setActionStatus("200 Unattributed Visit (Dark Traffic)", "warn");
    });
  }
}

async function init() {
  setupEmbedBridge();
  highlightStaticCodeBlocks();
  installPopoverFallbackIfNeeded();

  state.sessionId = resolveInitialSessionId();
  inputEl("session-id-input").value = state.sessionId;
  persistSessionId(state.sessionId);

  populateDocSelectors();
  renderEconomics();
  updateCitationButtons();

  window.addEventListener("message", handleArticleVisitMessage);

  selectEl("doc-select").addEventListener("change", populateSpanSelector);

  el("quote-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void issueQuote();
  });

  el("try-quote-btn").addEventListener("click", () => {
    void issueQuote();
  });

  el("try-direct-nav-btn").addEventListener("click", () => {
    void navigateAttributedPreview();
  });

  el("try-strip-nav-btn").addEventListener("click", () => {
    void copySanitizedAndNavigatePreview();
  });

  el("try-tamper-btn").addEventListener("click", async () => {
    if (!state.lastReceipt) {
      const ok = await issueQuote();
      if (!ok) return;
    }
    await submitClickReceipt(mutateReceiptForTamperTest(state.lastReceipt), "tampered");
  });

  el("try-replay-btn").addEventListener("click", async () => {
    if (!state.lastReceipt) {
      const ok = await issueQuote();
      if (!ok) return;
      await submitClickReceipt(state.lastReceipt, "initial");
    }
    await submitClickReceipt(state.lastReceipt, "replay");
  });

  el("citation-direct-link").addEventListener("click", () => {
    if (!state.lastArticleUrl) return;
    el("preview-url-bar").textContent = state.lastArticleUrl;
    setPreviewBadge("Loading attributed link...", "ok");
    setActionStatus("Navigating Preview (Attributed)...", "warn");
  });

  el("citation-sanitized-link").addEventListener("click", () => {
    if (!state.lastArticlePath) return;
    el("preview-url-bar").textContent = `${window.location.origin}${state.lastArticlePath}`;
    setPreviewBadge("Loading stripped URL...", "warn");
    setActionStatus("Navigating Preview (Stripped / Dark Traffic)...", "warn");
  });

  el("copy-sanitized-btn").addEventListener("click", () => {
    void copySanitizedAndNavigatePreview();
  });

  el("verify-click-btn").addEventListener("click", () => {
    void submitClickReceipt(state.lastReceipt, "valid");
  });

  el("dedupe-click-btn").addEventListener("click", () => {
    void submitClickReceipt(state.lastReceipt, "replay");
  });

  el("tamper-click-btn").addEventListener("click", () => {
    void submitClickReceipt(mutateReceiptForTamperTest(state.lastReceipt), "tampered");
  });

  el("copy-fragment-btn").addEventListener("click", async () => {
    if (!state.lastFragmentUrl) return;
    try {
      await navigator.clipboard.writeText(state.lastFragmentUrl);
      setActionStatus("Fragment URL Copied", "ok");
    } catch {
      setActionStatus("Copy Unavailable", "warn");
    }
  });

  el("load-session-btn").addEventListener("click", () => {
    clearIssuedCitation();
    void loadLedger(inputEl("session-id-input").value);
  });

  el("new-session-btn").addEventListener("click", () => {
    clearIssuedCitation();
    void loadLedger(createSessionId());
  });

  el("reset-ledger-btn").addEventListener("click", () => {
    void resetCurrentLedger();
  });

  const sliderIds = [
    "slider-queries",
    "slider-crawl-rate",
    "slider-ctr",
    "slider-crawl-cost",
    "slider-referral-val",
    "slider-cache-savings",
    "slider-strip-loss",
    "slider-paywall-conv",
    "slider-paywall-arpu"
  ];
  for (const id of sliderIds) {
    el(id).addEventListener("input", renderEconomics);
  }

  el("sync-ctr-btn").addEventListener("click", () => {
    if (!state.lastSnapshot || state.lastSnapshot.transclusionReads === 0) return;
    const pct = Math.min(15, Number((state.lastSnapshot.clickThroughRate * 100).toFixed(1)));
    inputEl("slider-ctr").value = String(pct);
    if (
      state.lastSnapshot.attributionSurvivalRate !== null &&
      state.lastSnapshot.attributionSurvivalRate !== undefined
    ) {
      const observedLossPct = Math.min(
        90,
        Math.max(0, Math.round(((1 - state.lastSnapshot.attributionSurvivalRate) * 100) / 5) * 5)
      );
      inputEl("slider-strip-loss").value = String(observedLossPct);
    }
    renderEconomics();
  });

  el("reset-econ-btn").addEventListener("click", () => {
    applyEconomicsPreset(DEFAULT_ECON);
  });

  el("preset-collapse-btn").addEventListener("click", () => {
    applyEconomicsPreset({
      monthlyQueries: 1_000_000,
      originCrawlRate: 3.0,
      referralCtrPct: 0.4,
      crawlCostPer1k: 0.6,
      referralValueUsd: 0.05,
      cacheSavingsPct: 40,
      stripLossPct: 50,
      paywallConvPct: 0.03,
      paywallArpuUsd: 9
    });
  });

  el("preset-healthy-btn").addEventListener("click", () => {
    applyEconomicsPreset({
      monthlyQueries: 1_000_000,
      originCrawlRate: 2.5,
      referralCtrPct: 4.5,
      crawlCostPer1k: 0.5,
      referralValueUsd: 0.08,
      cacheSavingsPct: 60,
      stripLossPct: 15,
      paywallConvPct: 0.02,
      paywallArpuUsd: 8
    });
  });

  await loadLedger(state.sessionId);
}

void init();
