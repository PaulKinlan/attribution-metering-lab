/**
 * @typedef {object} PublisherSpan
 * @property {string} spanId
 * @property {string} heading
 * @property {string} text
 * @property {string} prefix
 * @property {string} suffix
 */

/**
 * @typedef {object} PublisherDoc
 * @property {string} id
 * @property {string} title
 * @property {string} url
 * @property {string} author
 * @property {string} publishedAt
 * @property {string} summary
 * @property {readonly PublisherSpan[]} spans
 */

/** @type {readonly PublisherDoc[]} */
export const PUBLISHER_DOCS = Object.freeze([
  {
    id: "a-link-is-all-you-need",
    title: "A link is all you need",
    url: "https://aifoc.us/a-link-is-all-you-need/",
    author: "Paul Kinlan",
    publishedAt: "2025-05-17",
    summary:
      "Examines hyperlinks, transclusion, and why open-web publishing depends on direct navigation links rather than unattributed synthesis.",
    spans: [
      {
        spanId: "span-1",
        heading: "Transclusion Definition",
        text: "In computer science, transclusion is the inclusion of part or all of an electronic document into one or more other documents by reference via hypertext.",
        prefix: "",
        suffix: ""
      },
      {
        spanId: "span-2",
        heading: "Directed Graph Structure",
        text: "This directed graph nature of the web has been fundamental to how we experience the web.",
        prefix: "",
        suffix: ""
      },
      {
        spanId: "span-3",
        heading: "Open Web Incentives",
        text: "Maybe we need to create more incentives for putting content on the open web and linking to it directly.",
        prefix: "",
        suffix: ""
      }
    ]
  },
  {
    id: "hypermedia",
    title: "hypermedia was always the point",
    url: "https://aifoc.us/hypermedia/",
    author: "Paul Kinlan",
    publishedAt: "2025-08-18",
    summary:
      "Traces hypertext research from early trails to Text Fragments and transcluded islands of web functionality.",
    spans: [
      {
        spanId: "span-1",
        heading: "Early Hypertext Research",
        text: "The early years of hypertext research focused on the opportunities that digital text offered over the print medium.",
        prefix: "",
        suffix: ""
      },
      {
        spanId: "span-2",
        heading: "Transcluded Islands",
        text: "We need to explore the idea of securely running islands of functionality from the target page directly in the host.",
        prefix: "",
        suffix: ""
      },
      {
        spanId: "span-3",
        heading: "Differentiating the Web via Links",
        text: "The link is what makes the web, and the link is what will keep the web strong and differentiated from all other platforms.",
        prefix: "",
        suffix: ""
      }
    ]
  },
  {
    id: "hyper-content-negotiation",
    title: "hyper content negotiation",
    url: "https://aifoc.us/hyper-content-negotiation/",
    author: "Paul Kinlan",
    publishedAt: "2025-11-27",
    summary:
      "Explores HTTP Accept negotiation, server-driven representation formats, and multimodal hypermedia delivery.",
    spans: [
      {
        spanId: "span-1",
        heading: "Negotiating Content Types",
        text: "We have 30 years of being able to negotiate the content type and we have the technology via LLMs, having the two combined might be a powerful concept for the future of the web.",
        prefix: "",
        suffix: ""
      },
      {
        spanId: "span-2",
        heading: "Server-Driven Representations",
        text: "What if we introduce the ability for servers to determine the best way to return the content?",
        prefix: "",
        suffix: ""
      },
      {
        spanId: "span-3",
        heading: "Flexible Hypermedia Platform",
        text: "The thing is, the web is a hypermedia platform and it can be far more flexible than we treat it today.",
        prefix: "",
        suffix: ""
      }
    ]
  }
]);

export const DEFAULT_CACHE_SAVINGS_RATE = 0.6;
export const DEFAULT_STRIP_LOSS_RATE = 0.35;
export const DEFAULT_PAYWALL_CONVERSION_RATE = 0.0002;
export const DEFAULT_SUBSCRIPTION_ARPU_USD = 8.0;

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

  /** @type {string[]} */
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

/**
 * @param {number} value
 * @returns {number}
 */
function roundUsd(value) {
  return Math.round(value * 100) / 100;
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function sanitizeNonNegative(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }
  return num;
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} max
 * @returns {number}
 */
function sanitizeRate(value, fallback, max = 1) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(0, num));
}

/**
 * Compute monthly publisher sustainability metrics across 3 operating models:
 * (A) Zero-Click Scraping, (B) Hard Crawl Block / Paywall, (C) Metered Receipt Attribution.
 * Every multiplier (cache savings, strip-on-copy loss, paywall conversion, subscription ARPU)
 * is explicit and configurable rather than hardcoded.
 *
 * @param {{
 *   monthlyQueries: number,
 *   originCrawlRate: number,
 *   referralCtr: number,
 *   crawlCostPer1k: number,
 *   referralValueUsd: number,
 *   cacheSavingsRate?: number,
 *   stripLossRate?: number,
 *   paywallConversionRate?: number,
 *   subscriptionArpuUsd?: number
 * }} params
 */
export function simulatePublisherEconomics({
  monthlyQueries,
  originCrawlRate,
  referralCtr,
  crawlCostPer1k,
  referralValueUsd,
  cacheSavingsRate = DEFAULT_CACHE_SAVINGS_RATE,
  stripLossRate = DEFAULT_STRIP_LOSS_RATE,
  paywallConversionRate = DEFAULT_PAYWALL_CONVERSION_RATE,
  subscriptionArpuUsd = DEFAULT_SUBSCRIPTION_ARPU_USD
}) {
  const queries = sanitizeNonNegative(monthlyQueries);
  const crawlRate = sanitizeNonNegative(originCrawlRate);
  const ctr = Math.min(1, sanitizeNonNegative(referralCtr));
  const costPer1k = sanitizeNonNegative(crawlCostPer1k);
  const valuePerClick = sanitizeNonNegative(referralValueUsd);
  const cacheSavings = sanitizeRate(cacheSavingsRate, DEFAULT_CACHE_SAVINGS_RATE, 0.95);
  const stripLoss = sanitizeRate(stripLossRate, DEFAULT_STRIP_LOSS_RATE, 0.95);
  const paywallConversion = sanitizeRate(
    paywallConversionRate,
    DEFAULT_PAYWALL_CONVERSION_RATE,
    0.25
  );
  const arpu =
    subscriptionArpuUsd === undefined || subscriptionArpuUsd === null
      ? DEFAULT_SUBSCRIPTION_ARPU_USD
      : sanitizeNonNegative(subscriptionArpuUsd);

  // Model A: Zero-Click Scraping
  const zeroCrawlRequests = Math.round(queries * crawlRate);
  const zeroCrawlCostUsd = roundUsd((zeroCrawlRequests / 1000) * costPer1k);
  const zeroClickModel = {
    id: /** @type {const} */ ("zero-click"),
    label: "A. Zero-Click Scraping",
    description:
      "Automated clients fetch full origin pages without returning deep links or signed receipts.",
    crawlRequests: zeroCrawlRequests,
    crawlCostUsd: zeroCrawlCostUsd,
    attributedReads: 0,
    unattributedReads: Math.round(queries),
    publisherClicks: 0,
    paywallSubscribers: 0,
    referralRevenueUsd: 0,
    subscriptionRevenueUsd: 0,
    totalRevenueUsd: 0,
    netSustainabilityUsd: roundUsd(-zeroCrawlCostUsd),
    clickToReadRatio: 0
  };

  // Model B: Hard Crawl Block / Paywall
  const blockCrawlRequests = Math.round(queries * crawlRate * 0.05);
  const blockCrawlCostUsd = roundUsd((blockCrawlRequests / 1000) * costPer1k);
  const paywallSubscribers = Math.round(queries * paywallConversion);
  const subscriptionRevenueUsd = roundUsd(paywallSubscribers * arpu);
  const hardBlockModel = {
    id: /** @type {const} */ ("hard-block"),
    label: "B. Hard Crawl Block / Paywall",
    description:
      "Edge rules reject automated fetches with 403/paywall gates, cutting egress while monetizing direct subscribers.",
    crawlRequests: blockCrawlRequests,
    crawlCostUsd: blockCrawlCostUsd,
    attributedReads: 0,
    unattributedReads: 0,
    publisherClicks: 0,
    paywallSubscribers,
    referralRevenueUsd: 0,
    subscriptionRevenueUsd,
    totalRevenueUsd: subscriptionRevenueUsd,
    netSustainabilityUsd: roundUsd(subscriptionRevenueUsd - blockCrawlCostUsd),
    clickToReadRatio: 0
  };

  // Model C: Metered Receipt Attribution
  const crawlFactor = 1 - cacheSavings;
  const meteredCrawlRequests = Math.round(queries * crawlRate * crawlFactor);
  const meteredCrawlCostUsd = roundUsd((meteredCrawlRequests / 1000) * costPer1k);
  const meteredAttributedReads = Math.round(queries * (1 - stripLoss));
  const meteredUnattributedReads = Math.max(0, Math.round(queries) - meteredAttributedReads);
  const meteredPublisherClicks = Math.round(meteredAttributedReads * ctr);
  const meteredRevenueUsd = roundUsd(meteredPublisherClicks * valuePerClick);
  const meteredModel = {
    id: /** @type {const} */ ("metered-attribution"),
    label: "C. Metered Receipt Attribution",
    description:
      "Origin negotiates cached spans with X-Attribution-Receipt headers and #:~:text= links, discounted by strip-on-copy loss.",
    crawlRequests: meteredCrawlRequests,
    crawlCostUsd: meteredCrawlCostUsd,
    attributedReads: meteredAttributedReads,
    unattributedReads: meteredUnattributedReads,
    publisherClicks: meteredPublisherClicks,
    paywallSubscribers: 0,
    referralRevenueUsd: meteredRevenueUsd,
    subscriptionRevenueUsd: 0,
    totalRevenueUsd: meteredRevenueUsd,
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
      referralValueUsd: valuePerClick,
      cacheSavingsRate: cacheSavings,
      stripLossRate: stripLoss,
      paywallConversionRate: paywallConversion,
      subscriptionArpuUsd: arpu
    },
    breakEvenCtr,
    models: /** @type {[typeof zeroClickModel, typeof hardBlockModel, typeof meteredModel]} */ ([
      zeroClickModel,
      hardBlockModel,
      meteredModel
    ]),
    byId: {
      "zero-click": zeroClickModel,
      "hard-block": hardBlockModel,
      "metered-attribution": meteredModel
    }
  };
}
