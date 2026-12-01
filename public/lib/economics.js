export const PUBLISHER_DOCS = Object.freeze([
  {
    id: "a-link-is-all-you-need",
    title: "A Link Is All You Need",
    url: "https://aifoc.us/a-link-is-all-you-need/",
    author: "Paul Kinlan",
    publishedAt: "2025-02-14",
    summary:
      "Examines how deep-linked text fragments and verifiable attribution receipts replace unmeasured scraping with auditable reader click-throughs.",
    spans: [
      {
        spanId: "span-1",
        heading: "Citation Links vs. Unattributed Synthesis",
        text: "Citation links without verifiable span resolution discard the relationship between the synthesized answer and the source document.",
        prefix: "",
        suffix: ""
      },
      {
        spanId: "span-2",
        heading: "Text Fragments as Addressable Spans",
        text: "A URL text fragment encodes exact start and end tokens directly in the client fragment, allowing any user agent to scroll and highlight the cited passage.",
        prefix: "",
        suffix: ""
      },
      {
        spanId: "span-3",
        heading: "Signed Origin Receipts",
        text: "When every quoted span carries a signed origin receipt, publishers can measure transclusion reads separately from human referral clicks.",
        prefix: "",
        suffix: ""
      }
    ]
  },
  {
    id: "hypermedia",
    title: "Hypermedia Systems for Model Clients",
    url: "https://aifoc.us/hypermedia/",
    author: "Paul Kinlan",
    publishedAt: "2025-03-08",
    summary:
      "Describes hypermedia controls, capability headers, and link relations that expose publisher metering contracts directly inside HTTP responses.",
    spans: [
      {
        spanId: "span-1",
        heading: "In-Band Attribution Controls",
        text: "Hypermedia responses embed explicit state transitions and attribution headers alongside the representation instead of out-of-band scraping agreements.",
        prefix: "",
        suffix: ""
      },
      {
        spanId: "span-2",
        heading: "Binding Spans to Origin Keys",
        text: "Returning an X-Attribution-Receipt header on a quote fetch binds the requested byte range or text span to the publisher origin key.",
        prefix: "",
        suffix: ""
      },
      {
        spanId: "span-3",
        heading: "Edge Ledger Reconciliation",
        text: "Edge ledgers record both automated extraction volume and verified user navigation back to the canonical resource.",
        prefix: "",
        suffix: ""
      }
    ]
  },
  {
    id: "hyper-content-negotiation",
    title: "Hyper Content Negotiation",
    url: "https://aifoc.us/hyper-content-negotiation/",
    author: "Paul Kinlan",
    publishedAt: "2025-04-19",
    summary:
      "Analyzes HTTP Accept headers, structured Markdown representations, and per-representation metering policies at origin edges.",
    spans: [
      {
        spanId: "span-1",
        heading: "Negotiated Representations",
        text: "Content negotiation lets an origin serve concise structured spans to automated clients while reserving interactive layouts for browser navigation.",
        prefix: "",
        suffix: ""
      },
      {
        spanId: "span-2",
        heading: "Crawl Blocks vs. Unmetered Delivery",
        text: "Hard bot blocks eliminate crawl overhead at the cost of zero discovery, whereas unmetered delivery shifts bandwidth costs solely onto the publisher.",
        prefix: "",
        suffix: ""
      },
      {
        spanId: "span-3",
        heading: "Reconciling Negotiated Spans",
        text: "Metered content negotiation attaches a verifiable receipt token to every negotiated span so downstream click-throughs reconcile against crawl load.",
        prefix: "",
        suffix: ""
      }
    ]
  }
]);

/**
 * Percent-encode a Text Fragment component per WICG URL Fragment Text Directives.
 * Hyphens MUST be encoded as %2D because unencoded '-' delimits prefix/suffix terms.
 * @param {string} value
 * @returns {string}
 */
export function encodeTextFragmentComponent(value) {
  return encodeURIComponent(value.trim()).replace(/-/g, "%2D");
}

/**
 * Construct a W3C/MDN URL Text Fragment (`#:~:text=`) pointing to a quoted span.
 * @param {string} baseUrl
 * @param {string} snippet
 * @param {{ prefix?: string, suffix?: string, textEnd?: string }} [options]
 * @returns {string}
 */
export function buildTextFragmentUrl(baseUrl, snippet, options = {}) {
  if (typeof baseUrl !== "string" || baseUrl.trim().length === 0) {
    throw new Error("baseUrl must be a non-empty URL string");
  }
  if (typeof snippet !== "string" || snippet.trim().length === 0) {
    throw new Error("snippet must be a non-empty string");
  }

  const parsed = new URL(baseUrl);
  const existingHash = parsed.hash.replace(/^#/, "").split(":~:")[0];

  const lines = snippet
    .split(/\r?\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const normalized = lines.join(" ");

  const parts = [];
  if (options.prefix && options.prefix.trim()) {
    parts.push(`${encodeTextFragmentComponent(options.prefix)}-`);
  }

  if (options.textEnd && options.textEnd.trim()) {
    parts.push(encodeTextFragmentComponent(normalized));
    parts.push(encodeTextFragmentComponent(options.textEnd));
  } else if (lines.length > 1) {
    const startWords = lines[0].split(" ").slice(0, 5).join(" ");
    const endWords = lines[lines.length - 1].split(" ").slice(-5).join(" ");
    parts.push(encodeTextFragmentComponent(startWords));
    parts.push(encodeTextFragmentComponent(endWords));
  } else {
    parts.push(encodeTextFragmentComponent(normalized));
  }

  if (options.suffix && options.suffix.trim()) {
    parts.push(`-${encodeTextFragmentComponent(options.suffix)}`);
  }

  const directive = `:~:text=${parts.join(",")}`;
  const hashPrefix = existingHash ? `#${existingHash}` : "#";
  return `${parsed.origin}${parsed.pathname}${parsed.search}${hashPrefix}${directive}`;
}

function roundUsd(value) {
  return Math.round(value * 100) / 100;
}

function sanitizeNonNegative(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }
  return num;
}

/**
 * Compute monthly publisher sustainability metrics across 3 operating models:
 * (A) Zero-Click Scraping, (B) Hard Crawl Block / Paywall, (C) Metered Receipt Attribution.
 * @param {{
 *   monthlyQueries: number,
 *   originCrawlRate: number,
 *   referralCtr: number,
 *   crawlCostPer1k: number,
 *   referralValueUsd: number
 * }} params
 */
export function simulatePublisherEconomics({
  monthlyQueries,
  originCrawlRate,
  referralCtr,
  crawlCostPer1k,
  referralValueUsd
}) {
  const queries = sanitizeNonNegative(monthlyQueries);
  const crawlRate = sanitizeNonNegative(originCrawlRate);
  const ctr = Math.min(1, sanitizeNonNegative(referralCtr));
  const costPer1k = sanitizeNonNegative(crawlCostPer1k);
  const valuePerClick = sanitizeNonNegative(referralValueUsd);

  // Model A: Zero-Click Scraping
  const zeroCrawlRequests = Math.round(queries * crawlRate);
  const zeroCrawlCostUsd = roundUsd((zeroCrawlRequests / 1000) * costPer1k);
  const zeroClickModel = {
    id: "zero-click",
    label: "A. Zero-Click Scraping",
    description:
      "Automated clients fetch full origin pages without returning deep links or signed receipts.",
    crawlRequests: zeroCrawlRequests,
    crawlCostUsd: zeroCrawlCostUsd,
    attributedReads: 0,
    publisherClicks: 0,
    referralRevenueUsd: 0,
    netSustainabilityUsd: roundUsd(-zeroCrawlCostUsd),
    clickToReadRatio: 0
  };

  // Model B: Hard Crawl Block / Paywall
  const blockCrawlRequests = Math.round(queries * crawlRate * 0.05);
  const blockCrawlCostUsd = roundUsd((blockCrawlRequests / 1000) * costPer1k);
  const hardBlockModel = {
    id: "hard-block",
    label: "B. Hard Crawl Block / Paywall",
    description:
      "Edge rules reject automated fetches with 403/paywall gates, cutting egress at the cost of zero citations.",
    crawlRequests: blockCrawlRequests,
    crawlCostUsd: blockCrawlCostUsd,
    attributedReads: 0,
    publisherClicks: 0,
    referralRevenueUsd: 0,
    netSustainabilityUsd: roundUsd(-blockCrawlCostUsd),
    clickToReadRatio: 0
  };

  // Model C: Metered Receipt Attribution
  // Negotiated compact span caching reduces raw origin scrapes by 60% (0.40x factor).
  const meteredCrawlRequests = Math.round(queries * crawlRate * 0.4);
  const meteredCrawlCostUsd = roundUsd((meteredCrawlRequests / 1000) * costPer1k);
  const meteredAttributedReads = Math.round(queries);
  const meteredPublisherClicks = Math.round(meteredAttributedReads * ctr);
  const meteredRevenueUsd = roundUsd(meteredPublisherClicks * valuePerClick);
  const meteredModel = {
    id: "metered-attribution",
    label: "C. Metered Receipt Attribution",
    description:
      "Origin negotiates cached spans with X-Attribution-Receipt headers and #:~:text= links that reconcile clicks.",
    crawlRequests: meteredCrawlRequests,
    crawlCostUsd: meteredCrawlCostUsd,
    attributedReads: meteredAttributedReads,
    publisherClicks: meteredPublisherClicks,
    referralRevenueUsd: meteredRevenueUsd,
    netSustainabilityUsd: roundUsd(meteredRevenueUsd - meteredCrawlCostUsd),
    clickToReadRatio:
      meteredAttributedReads > 0
        ? Number((meteredPublisherClicks / meteredAttributedReads).toFixed(4))
        : 0
  };

  const breakEvenCtr =
    meteredAttributedReads > 0 && valuePerClick > 0
      ? Number((meteredCrawlCostUsd / (meteredAttributedReads * valuePerClick)).toFixed(6))
      : null;

  return {
    inputs: {
      monthlyQueries: queries,
      originCrawlRate: crawlRate,
      referralCtr: ctr,
      crawlCostPer1k: costPer1k,
      referralValueUsd: valuePerClick
    },
    breakEvenCtr,
    models: [zeroClickModel, hardBlockModel, meteredModel],
    byId: {
      "zero-click": zeroClickModel,
      "hard-block": hardBlockModel,
      "metered-attribution": meteredModel
    }
  };
}
