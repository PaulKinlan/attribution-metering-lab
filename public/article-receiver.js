/**
 * @typedef {object} DecodedReceipt
 * @property {number} [v]
 * @property {string} [jti]
 * @property {string} [docId]
 * @property {string} [spanHash]
 * @property {string} [sessionId]
 */

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * @param {string} segment
 * @returns {DecodedReceipt | null}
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
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    return /** @type {DecodedReceipt} */ (parsed);
  } catch {
    return null;
  }
}

/**
 * @param {string} text
 * @returns {Promise<string>}
 */
async function hashSpanText(text) {
  const normalized = text.replace(/\s+/g, " ").trim();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));
  return bytesToBase64Url(new Uint8Array(digest));
}

/**
 * @returns {string}
 */
function readStoredSessionId() {
  try {
    const stored = window.sessionStorage.getItem("attribution-metering-session");
    if (stored && stored.trim()) {
      return stored.trim();
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return "default";
}

/**
 * @param {string} endpoint
 * @param {Record<string, unknown>} payload
 * @returns {boolean}
 */
function dispatchBeacon(endpoint, payload) {
  const json = JSON.stringify(payload);
  if (typeof navigator.sendBeacon === "function") {
    const blob = new Blob([json], { type: "application/json" });
    return navigator.sendBeacon(endpoint, blob);
  }
  void fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: json,
    keepalive: true
  });
  return true;
}

/**
 * @param {string} spanHash
 * @param {string} hashFragment
 * @returns {Promise<HTMLElement | null>}
 */
async function highlightMatchingSpan(spanHash, hashFragment) {
  const spans = Array.from(document.querySelectorAll(".article-span"));
  let matched = /** @type {HTMLElement | null} */ (null);

  if (spanHash) {
    for (const node of spans) {
      if (!(node instanceof HTMLElement)) continue;
      const digest = await hashSpanText(node.textContent || "");
      if (digest === spanHash) {
        matched = node;
        break;
      }
    }
  }

  if (!matched && hashFragment.includes(":~:text=")) {
    try {
      const directive = hashFragment.split(":~:text=")[1]?.split("&")[0] ?? "";
      const decoded = decodeURIComponent(directive).toLowerCase();
      for (const node of spans) {
        if (!(node instanceof HTMLElement)) continue;
        const text = (node.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
        if (decoded && text.includes(decoded)) {
          matched = node;
          break;
        }
      }
    } catch {
      // Ignore malformed fragment encoding
    }
  }

  if (matched) {
    matched.classList.add("is-highlighted");
    const section = matched.closest(".article-section");
    if (section instanceof HTMLElement) {
      section.classList.add("is-highlighted-section");
    }
    matched.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  return matched;
}

/**
 * @param {string} message
 * @param {"ok" | "warn" | "danger"} tone
 */
function setBanner(message, tone) {
  const banner = document.getElementById("receiver-status-banner");
  if (!banner) return;
  banner.textContent = message;
  banner.classList.remove("is-ok", "is-warn", "is-danger");
  banner.classList.add(`is-${tone}`);
}

async function runReceiver() {
  const docId = document.body.dataset.docId || "";
  const params = new URLSearchParams(window.location.search);
  const receipt = (params.get("receipt") || "").trim();
  const hasTextFragment = window.location.hash.includes(":~:text=");

  if (receipt) {
    const parts = receipt.split(".");
    const decoded = parts.length === 3 ? decodeBase64UrlJson(parts[1]) : null;
    const sessionId =
      (decoded && typeof decoded.sessionId === "string" && decoded.sessionId) ||
      readStoredSessionId();

    const highlighted = await highlightMatchingSpan(
      decoded && typeof decoded.spanHash === "string" ? decoded.spanHash : "",
      window.location.hash
    );

    const beaconQueued = dispatchBeacon("/api/click-receipt", {
      sessionId,
      receipt,
      docId,
      transport: "sendBeacon"
    });

    const spanNote = highlighted
      ? `Highlighted cited span (${highlighted.dataset.spanId || "matched"}).`
      : "No matching span highlighted.";
    const jtiLabel = decoded?.jti ? `jti=${decoded.jti}` : "unparsed token";
    setBanner(
      `Attributed Click · Dispatched navigator.sendBeacon("/api/click-receipt") (${jtiLabel}). ${spanNote}`,
      "ok"
    );

    if (window.parent && window.parent !== window) {
      window.parent.postMessage(
        {
          type: "aifocus:article-visit",
          attributed: true,
          transport: "sendBeacon",
          beaconQueued,
          docId,
          sessionId,
          receipt,
          jti: decoded?.jti ?? null,
          hasTextFragment,
          highlightedSpanId: highlighted?.dataset.spanId ?? null,
          url: window.location.href
        },
        window.location.origin
      );
    }
    return;
  }

  const sessionId = readStoredSessionId();
  const beaconQueued = dispatchBeacon("/api/unattributed-visit", {
    sessionId,
    docId,
    pathname: window.location.pathname
  });

  setBanner(
    `Unattributed Organic Read (Dark Traffic) · URL arrived without ?receipt= or #:~:text= fragment. Logged unattributed_visits++ via navigator.sendBeacon("/api/unattributed-visit").`,
    "warn"
  );

  if (window.parent && window.parent !== window) {
    window.parent.postMessage(
      {
        type: "aifocus:article-visit",
        attributed: false,
        transport: "sendBeacon",
        beaconQueued,
        docId,
        sessionId,
        receipt: null,
        jti: null,
        hasTextFragment,
        highlightedSpanId: null,
        url: window.location.href
      },
      window.location.origin
    );
  }
}

void runReceiver();
