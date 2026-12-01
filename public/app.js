import { PUBLISHER_DOCS, simulatePublisherEconomics } from "/lib/economics.js";
import { highlightElement } from "/lib/syntax-highlight.js";

const DEFAULT_ECON = {
  monthlyQueries: 1_000_000,
  originCrawlRate: 2.5,
  referralCtrPct: 4.0,
  crawlCostPer1k: 0.5,
  referralValueUsd: 0.08
};

const state = {
  docs: [...PUBLISHER_DOCS],
  sessionId: "",
  lastDocId: "",
  lastCanonicalUrl: "",
  lastReceipt: "",
  lastFragmentUrl: "",
  lastPayload: null,
  lastSnapshot: null
};

function createSessionId() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `lab-${suffix}`;
}

function sanitizeSessionId(raw) {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 64);
  return cleaned || createSessionId();
}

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

function persistSessionId(sessionId) {
  try {
    window.sessionStorage.setItem("attribution-metering-session", sessionId);
  } catch {
    // Ignore storage errors
  }
}

function el(id) {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`Missing DOM element #${id}`);
  }
  return node;
}

function formatNumber(n) {
  return new Intl.NumberFormat("en-US").format(Math.round(n));
}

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

function formatTimestamp(epochSec) {
  if (!epochSec) return "—";
  return new Date(epochSec * 1000).toISOString().replace("T", " ").slice(0, 19) + "Z";
}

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
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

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

function setActionStatus(label, tone = "neutral") {
  const badge = el("action-status");
  badge.textContent = label;
  badge.classList.remove("is-ok", "is-warn", "is-danger");
  if (tone === "ok") badge.classList.add("is-ok");
  if (tone === "warn") badge.classList.add("is-warn");
  if (tone === "danger") badge.classList.add("is-danger");
}

function renderWireExchange({ method, path, status, headers, body }) {
  el("wire-request-line").textContent = `${method} ${path}`;
  el("wire-summary-status").textContent = `${method} ${path} -> HTTP ${status}`;

  const statusBadge = el("wire-status-badge");
  statusBadge.textContent = `HTTP ${status}`;
  statusBadge.classList.remove("is-ok", "is-err");
  statusBadge.classList.add(status >= 200 && status < 300 ? "is-ok" : "is-err");

  const headerLines = [];
  const inspectedNames = [
    "content-type",
    "cache-control",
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

function renderReceiptTrace(receipt, verificationMeta = null) {
  if (!receipt) {
    highlightElement(
      el("wire-trace-pre"),
      verificationMeta
        ? JSON.stringify({ receipt: null, edgeVerification: verificationMeta }, null, 2)
        : "Issue or verify a quote receipt to inspect decoded Base64URL fields.",
      verificationMeta ? "json" : "plain"
    );
    el("trace-summary-meta").textContent = verificationMeta?.reason || "HMAC-SHA256";
    return;
  }

  const parts = receipt.split(".");
  const decoded = parts.length === 3 ? decodeBase64UrlJson(parts[1]) : null;
  const trace = {
    format: parts.length === 3 ? `${parts[0]}.<payloadB64>.<sigB64>` : "malformed",
    tokenLengthBytes: receipt.length,
    segments: {
      version: parts[0] ?? null,
      payloadChars: parts[1]?.length ?? 0,
      signatureChars: parts[2]?.length ?? 0
    },
    decodedPayload: decoded,
    issuedAtIso: decoded?.iat ? formatTimestamp(decoded.iat) : null,
    expiresAtIso: decoded?.exp ? formatTimestamp(decoded.exp) : null,
    edgeVerification: verificationMeta
  };
  el("trace-summary-meta").textContent = decoded?.jti
    ? `jti:${decoded.jti}`
    : "HMAC-SHA256";
  highlightElement(el("wire-trace-pre"), JSON.stringify(trace, null, 2), "json");
}

function renderLedgerSnapshot(snapshot) {
  state.lastSnapshot = snapshot;
  if (!snapshot) return;

  el("stat-reads").textContent = formatNumber(snapshot.transclusionReads);
  el("stat-clicks").textContent = formatNumber(snapshot.clickThroughs);
  el("stat-ctr").textContent = `${(snapshot.clickThroughRate * 100).toFixed(1)}%`;
  el("stat-rejected").textContent = `${snapshot.rejectedClicks} / ${snapshot.duplicateClicks}`;
  el("stat-fingerprint").textContent = snapshot.keyFingerprint || "uninitialized";

  const syncBtn = el("sync-ctr-btn");
  syncBtn.disabled = snapshot.transclusionReads === 0;

  const events = Array.isArray(snapshot.events) ? snapshot.events : [];
  el("ledger-events-count").textContent = `${events.length} event${events.length === 1 ? "" : "s"}`;

  if (events.length === 0) {
    highlightElement(
      el("wire-ledger-pre"),
      `Session "${snapshot.sessionId}" initialized (${snapshot.keyFingerprint}).\nNo quote or click events recorded yet.`,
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
  el("verify-click-btn").disabled = !hasReceipt;
  el("dedupe-click-btn").disabled = !hasReceipt;
  el("tamper-click-btn").disabled = !hasReceipt;
  el("strip-copy-btn").disabled = !hasReceipt;
  el("copy-fragment-btn").disabled = !state.lastFragmentUrl;
}

function renderIssuedCitation(data) {
  state.lastDocId = data.docId || "";
  state.lastCanonicalUrl = data.canonicalUrl || "";
  state.lastReceipt = data.receipt || "";
  state.lastFragmentUrl = data.fragmentUrl || "";
  state.lastPayload = data.payload || null;

  el("issued-span-text").textContent = data.spanText || "";
  el("issued-receipt-token").textContent = state.lastReceipt || "—";

  const link = el("issued-fragment-link");
  if (state.lastFragmentUrl) {
    try {
      const parsed = new URL(state.lastFragmentUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        link.href = parsed.toString();
        link.textContent = parsed.toString();
        link.classList.remove("is-empty");
      }
    } catch {
      link.href = "#protocol-heading";
      link.textContent = "—";
      link.classList.add("is-empty");
    }
  } else {
    link.href = "#protocol-heading";
    link.textContent = "—";
    link.classList.add("is-empty");
  }

  updateCitationButtons();
  renderReceiptTrace(state.lastReceipt, { status: "minted_at_origin" });
}

function clearIssuedCitation() {
  state.lastDocId = "";
  state.lastCanonicalUrl = "";
  state.lastReceipt = "";
  state.lastFragmentUrl = "";
  state.lastPayload = null;
  el("issued-span-text").textContent =
    "Issue a quote to generate a deep-linked #:~:text= fragment URL and X-Attribution-Receipt token.";
  el("issued-receipt-token").textContent = "—";
  const link = el("issued-fragment-link");
  link.href = "#protocol-heading";
  link.textContent = "—";
  link.classList.add("is-empty");
  updateCitationButtons();
  renderReceiptTrace("");
}

function populateDocSelectors() {
  const docSelect = el("doc-select");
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
  const docId = el("doc-select").value;
  const doc = state.docs.find((d) => d.id === docId) ?? state.docs[0];
  if (!doc) return;

  el("doc-summary").textContent = doc.summary;

  const spanSelect = el("span-select");
  const spanOptions = doc.spans.map((span) => {
    const opt = document.createElement("option");
    opt.value = span.spanId;
    opt.textContent = `${span.spanId}: ${span.heading}`;
    return opt;
  });
  spanSelect.replaceChildren(...spanOptions);
}

async function apiJson(path, options = {}) {
  const method = options.method || "GET";
  const res = await fetch(path, options);
  const body = await res.json();
  renderWireExchange({
    method,
    path,
    status: res.status,
    headers: res.headers,
    body
  });
  return { res, body };
}

async function loadLedger(sessionId) {
  const cleaned = sanitizeSessionId(sessionId);
  state.sessionId = cleaned;
  el("session-id-input").value = cleaned;
  persistSessionId(cleaned);

  const { res, body } = await apiJson(`/api/ledger/${encodeURIComponent(cleaned)}`);
  if (res.ok && body.ledger) {
    renderLedgerSnapshot(body.ledger);
  }
}

async function issueQuote() {
  const docId = el("doc-select").value;
  const spanId = el("span-select").value;
  const path = `/api/quote/${encodeURIComponent(docId)}?session=${encodeURIComponent(
    state.sessionId
  )}&span=${encodeURIComponent(spanId)}`;

  setActionStatus("Issuing quote...", "warn");
  const { res, body } = await apiJson(path);
  if (res.ok) {
    renderIssuedCitation(body);
    renderLedgerSnapshot(body.ledger);
    setActionStatus("200 Quote Issued", "ok");
  } else {
    setActionStatus(`HTTP ${res.status} Error`, "danger");
  }
  return res.ok;
}

async function submitClickReceipt(receiptToSend, modeLabel) {
  if (!receiptToSend) return;
  setActionStatus(`Submitting (${modeLabel})...`, "warn");

  const { res, body } = await apiJson("/api/click-receipt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionId: state.sessionId,
      receipt: receiptToSend
    })
  });

  if (body.ledger) {
    renderLedgerSnapshot(body.ledger);
  }

  renderReceiptTrace(receiptToSend, {
    httpStatus: res.status,
    verified: Boolean(body.verified),
    deduplicated: Boolean(body.deduplicated),
    reason: body.reason ?? null
  });

  if (res.status === 200 && body.deduplicated) {
    setActionStatus("200 Deduplicated", "warn");
  } else if (res.status === 200 && body.verified) {
    setActionStatus("200 Click Verified", "ok");
  } else {
    setActionStatus(`401 Rejected (${body.reason || "invalid"})`, "danger");
  }
}

async function simulateStripOnCopy() {
  if (!state.lastReceipt) {
    const ok = await issueQuote();
    if (!ok) return;
  }
  setActionStatus("Simulating strip-on-copy...", "warn");
  const strippedUrl = state.lastCanonicalUrl || state.lastFragmentUrl.split("#")[0];

  const { res, body } = await apiJson("/api/click-receipt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionId: state.sessionId,
      receipt: "",
      strippedFragment: true,
      docId: state.lastDocId,
      strippedUrl
    })
  });

  if (body.ledger) {
    renderLedgerSnapshot(body.ledger);
  }

  renderReceiptTrace("", {
    httpStatus: res.status,
    verified: false,
    reason: body.reason ?? "receipt_and_fragment_stripped",
    originalFragmentUrl: state.lastFragmentUrl,
    strippedUrl
  });
  setActionStatus("400 Unattributed (Strip-on-Copy)", "danger");
}

async function resetCurrentLedger() {
  setActionStatus("Resetting ledger...", "warn");
  const { res, body } = await apiJson(
    `/api/ledger/${encodeURIComponent(state.sessionId)}`,
    { method: "DELETE" }
  );
  if (res.ok && body.ledger) {
    renderLedgerSnapshot(body.ledger);
    clearIssuedCitation();
    setActionStatus("Ledger Reset", "neutral");
  }
}

function readEconomicsInputs() {
  return {
    monthlyQueries: Number(el("slider-queries").value),
    originCrawlRate: Number(el("slider-crawl-rate").value),
    referralCtr: Number(el("slider-ctr").value) / 100,
    crawlCostPer1k: Number(el("slider-crawl-cost").value),
    referralValueUsd: Number(el("slider-referral-val").value)
  };
}

function buildStatCell(labelText, valueText) {
  const wrap = document.createElement("div");
  wrap.className = "model-stat";

  const label = document.createElement("span");
  label.className = "model-stat-label";
  label.textContent = labelText;

  const val = document.createElement("span");
  val.className = "model-stat-val";
  val.textContent = valueText;

  wrap.append(label, val);
  return wrap;
}

function renderEconomics() {
  const inputs = readEconomicsInputs();

  el("out-queries").textContent = formatNumber(inputs.monthlyQueries);
  el("out-crawl-rate").textContent = `${inputs.originCrawlRate.toFixed(1)}x`;
  el("out-ctr").textContent = `${(inputs.referralCtr * 100).toFixed(1)}%`;
  el("out-crawl-cost").textContent = `$${inputs.crawlCostPer1k.toFixed(2)}`;
  el("out-referral-val").textContent = `$${inputs.referralValueUsd.toFixed(2)}`;

  const sim = simulatePublisherEconomics(inputs);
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

    head.append(title, net);

    const desc = document.createElement("p");
    desc.className = "model-desc";
    desc.textContent = model.description;

    const track = document.createElement("div");
    track.className = "bar-track";
    const fill = document.createElement("div");
    fill.className = `bar-fill ${isPositive ? "is-positive" : "is-negative"}`;
    const pct = Math.max(4, Math.round((Math.abs(model.netSustainabilityUsd) / maxMagnitude) * 100));
    fill.style.setProperty("--bar-pct", `${pct}%`);
    track.append(fill);

    const stats = document.createElement("div");
    stats.className = "model-stats";
    stats.append(
      buildStatCell("Attributed Reads", formatNumber(model.attributedReads)),
      buildStatCell("Publisher Clicks", formatNumber(model.publisherClicks)),
      buildStatCell("Crawl Cost", formatUsd(model.crawlCostUsd)),
      buildStatCell("Referral Rev.", formatUsd(model.referralRevenueUsd))
    );

    card.append(head, desc, track, stats);
    return card;
  });

  el("models-container").replaceChildren(...cards);
}

function applyEconomicsPreset(preset) {
  el("slider-queries").value = String(preset.monthlyQueries);
  el("slider-crawl-rate").value = String(preset.originCrawlRate);
  el("slider-ctr").value = String(preset.referralCtrPct);
  el("slider-crawl-cost").value = String(preset.crawlCostPer1k);
  el("slider-referral-val").value = String(preset.referralValueUsd);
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
    highlightElement(codeEl);
  });
}

async function init() {
  highlightStaticCodeBlocks();
  installPopoverFallbackIfNeeded();
  state.sessionId = resolveInitialSessionId();
  el("session-id-input").value = state.sessionId;
  persistSessionId(state.sessionId);

  populateDocSelectors();
  renderEconomics();
  updateCitationButtons();

  el("doc-select").addEventListener("change", populateSpanSelector);

  el("quote-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void issueQuote();
  });

  el("try-quote-btn").addEventListener("click", () => {
    void issueQuote();
  });

  el("try-verify-btn").addEventListener("click", async () => {
    if (!state.lastReceipt) {
      const ok = await issueQuote();
      if (!ok) return;
    }
    await submitClickReceipt(state.lastReceipt, "valid");
  });

  el("try-tamper-btn").addEventListener("click", async () => {
    if (!state.lastReceipt) {
      const ok = await issueQuote();
      if (!ok) return;
    }
    await submitClickReceipt(mutateReceiptForTamperTest(state.lastReceipt), "tampered");
  });

  el("try-strip-btn").addEventListener("click", () => {
    void simulateStripOnCopy();
  });

  el("verify-click-btn").addEventListener("click", () => {
    void submitClickReceipt(state.lastReceipt, "valid");
  });

  el("dedupe-click-btn").addEventListener("click", () => {
    void submitClickReceipt(state.lastReceipt, "duplicate");
  });

  el("tamper-click-btn").addEventListener("click", () => {
    void submitClickReceipt(mutateReceiptForTamperTest(state.lastReceipt), "tampered");
  });

  el("strip-copy-btn").addEventListener("click", () => {
    void simulateStripOnCopy();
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
    void loadLedger(el("session-id-input").value);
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
    "slider-referral-val"
  ];
  for (const id of sliderIds) {
    el(id).addEventListener("input", renderEconomics);
  }

  el("sync-ctr-btn").addEventListener("click", () => {
    if (!state.lastSnapshot || state.lastSnapshot.transclusionReads === 0) return;
    const pct = Math.min(15, Number((state.lastSnapshot.clickThroughRate * 100).toFixed(1)));
    el("slider-ctr").value = String(pct);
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
      referralValueUsd: 0.05
    });
  });

  el("preset-healthy-btn").addEventListener("click", () => {
    applyEconomicsPreset({
      monthlyQueries: 1_000_000,
      originCrawlRate: 2.5,
      referralCtrPct: 4.5,
      crawlCostPer1k: 0.5,
      referralValueUsd: 0.08
    });
  });

  try {
    const { res, body } = await apiJson("/api/docs");
    if (res.ok && Array.isArray(body.docs) && body.docs.length > 0) {
      state.docs = body.docs;
      populateDocSelectors();
    }
  } catch {
    // Fallback to static PUBLISHER_DOCS module
  }

  await loadLedger(state.sessionId);
}

void init();
