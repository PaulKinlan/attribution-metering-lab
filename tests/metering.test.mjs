import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CACHE_SAVINGS_RATE,
  DEFAULT_PAYWALL_CONVERSION_RATE,
  DEFAULT_STRIP_LOSS_RATE,
  DEFAULT_SUBSCRIPTION_ARPU_USD,
  PUBLISHER_DOCS,
  buildTextFragmentUrl,
  decodeQuoteReceipt,
  encodeTextFragmentComponent,
  mintQuoteReceipt,
  simulatePublisherEconomics,
  verifyQuoteReceipt
} from "../src/metering.ts";

describe("PUBLISHER_DOCS catalog", () => {
  it("exposes three curated aifoc.us essays with verbatim spans", () => {
    assert.equal(PUBLISHER_DOCS.length, 3);
    const ids = PUBLISHER_DOCS.map((d) => d.id);
    assert.deepEqual(ids, [
      "a-link-is-all-you-need",
      "hypermedia",
      "hyper-content-negotiation"
    ]);
    for (const doc of PUBLISHER_DOCS) {
      assert.ok(doc.url.startsWith("https://aifoc.us/"));
      assert.ok(doc.spans.length >= 3);
      for (const span of doc.spans) {
        assert.ok(span.spanId.length > 0);
        assert.ok(span.text.length > 20);
      }
    }

    assert.equal(
      PUBLISHER_DOCS[0].spans[0].text,
      "In computer science, transclusion is the inclusion of part or all of an electronic document into one or more other documents by reference via hypertext."
    );
    assert.equal(
      PUBLISHER_DOCS[1].spans[0].text,
      "The early years of hypertext research focused on the opportunities that digital text offered over the print medium."
    );
    assert.equal(
      PUBLISHER_DOCS[2].spans[0].text,
      "We have 30 years of being able to negotiate the content type and we have the technology via LLMs, having the two combined might be a powerful concept for the future of the web."
    );
  });
});

describe("buildTextFragmentUrl", () => {
  it("builds valid #:~:text= fragment URLs and percent-encodes hyphens", () => {
    const snippet = "Returning an X-Attribution-Receipt header binds click-throughs.";
    const result = buildTextFragmentUrl("https://aifoc.us/hypermedia/", snippet);

    assert.ok(result.startsWith("https://aifoc.us/hypermedia/#:~:text="));
    const fragmentPart = result.split("#:~:text=")[1];
    assert.equal(fragmentPart.includes("-"), false, "literal hyphens must be %2D encoded");
    assert.ok(fragmentPart.includes("%2D"));
    assert.equal(decodeURIComponent(fragmentPart), snippet);
  });

  it("supports prefix, suffix, and multi-line textStart,textEnd ranges", () => {
    const multiLine =
      "First line starts the quoted block here.\nSecond line concludes the cited passage cleanly.";
    const result = buildTextFragmentUrl("https://aifoc.us/hypermedia/?v=1", multiLine, {
      prefix: "Context before",
      suffix: "Context after"
    });

    assert.ok(result.includes("?v=1#:~:text="));
    const directive = result.split("#:~:text=")[1];
    const segments = directive.split(",");
    assert.equal(segments.length, 4);
    assert.equal(segments[0], `${encodeTextFragmentComponent("Context before")}-`);
    assert.equal(segments[3], `-${encodeTextFragmentComponent("Context after")}`);
  });

  it("rejects empty baseUrl or snippet", () => {
    assert.throws(() => buildTextFragmentUrl("", "some text"));
    assert.throws(() => buildTextFragmentUrl("https://aifoc.us/", "   "));
  });
});

describe("WebCrypto Quote Receipts", () => {
  const secret = "test-session-secret-0123456789abcdef";

  it("mints compact Base64URL tokens and verifies them within validity window", async () => {
    const spanText = PUBLISHER_DOCS[1].spans[1].text;
    const issuedAt = 1_760_000_000;
    const receipt = await mintQuoteReceipt({
      docId: "hypermedia",
      spanText,
      origin: "https://attribution-metering-lab.kinlan-test.workers.dev",
      issuedAt,
      ttlSec: 300,
      sessionId: "smoke-1",
      keySecret: secret
    });

    const parts = receipt.split(".");
    assert.equal(parts.length, 3);
    assert.equal(parts[0], "v1");
    assert.match(receipt, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

    const decoded = decodeQuoteReceipt(receipt);
    assert.ok(decoded);
    assert.equal(decoded.docId, "hypermedia");
    assert.equal(decoded.sessionId, "smoke-1");
    assert.equal(decoded.iat, issuedAt);
    assert.equal(decoded.exp, issuedAt + 300);

    const verified = await verifyQuoteReceipt({
      receipt,
      keySecret: secret,
      nowSec: issuedAt + 60,
      expectedSpanText: spanText
    });
    assert.equal(verified.valid, true);
    assert.equal(verified.payload?.jti, decoded.jti);
  });

  it("rejects tampered signatures, modified payloads, and wrong secrets", async () => {
    const issuedAt = 1_760_000_000;
    const receipt = await mintQuoteReceipt({
      docId: "a-link-is-all-you-need",
      spanText: PUBLISHER_DOCS[0].spans[0].text,
      origin: "https://example.workers.dev",
      issuedAt,
      keySecret: secret
    });

    const parts = receipt.split(".");
    const sig = parts[2];
    const tamperedSig = `${sig.slice(0, 4)}${sig[4] === "A" ? "B" : "A"}${sig.slice(5)}`;
    const sigTamperedReceipt = `${parts[0]}.${parts[1]}.${tamperedSig}`;

    const badSig = await verifyQuoteReceipt({
      receipt: sigTamperedReceipt,
      keySecret: secret,
      nowSec: issuedAt + 10
    });
    assert.equal(badSig.valid, false);
    assert.equal(badSig.reason, "invalid_signature");

    const payloadBytes = Buffer.from(parts[1], "base64url").toString("utf8");
    const forgedPayload = payloadBytes.replace("a-link-is-all-you-need", "forged-doc-identifier");
    const forgedB64 = Buffer.from(forgedPayload, "utf8").toString("base64url");
    const payloadTamperedReceipt = `${parts[0]}.${forgedB64}.${parts[2]}`;

    const badPayload = await verifyQuoteReceipt({
      receipt: payloadTamperedReceipt,
      keySecret: secret,
      nowSec: issuedAt + 10
    });
    assert.equal(badPayload.valid, false);
    assert.equal(badPayload.reason, "invalid_signature");

    const wrongKey = await verifyQuoteReceipt({
      receipt,
      keySecret: "different-secret-0123456789abcdef",
      nowSec: issuedAt + 10
    });
    assert.equal(wrongKey.valid, false);
    assert.equal(wrongKey.reason, "invalid_signature");
  });

  it("rejects expired receipts, mismatched spans, and malformed versions", async () => {
    const issuedAt = 1_760_000_000;
    const receipt = await mintQuoteReceipt({
      docId: "hyper-content-negotiation",
      spanText: PUBLISHER_DOCS[2].spans[0].text,
      origin: "https://example.workers.dev",
      issuedAt,
      ttlSec: 120,
      keySecret: secret
    });

    const expired = await verifyQuoteReceipt({
      receipt,
      keySecret: secret,
      nowSec: issuedAt + 121
    });
    assert.equal(expired.valid, false);
    assert.equal(expired.reason, "expired");

    const mismatch = await verifyQuoteReceipt({
      receipt,
      keySecret: secret,
      nowSec: issuedAt + 10,
      expectedSpanText: "Different unrelated text"
    });
    assert.equal(mismatch.valid, false);
    assert.equal(mismatch.reason, "span_mismatch");

    const badVersion = await verifyQuoteReceipt({
      receipt: receipt.replace(/^v1\./, "v2."),
      keySecret: secret,
      nowSec: issuedAt + 10
    });
    assert.equal(badVersion.valid, false);
    assert.equal(badVersion.reason, "unsupported_version");
  });
});

describe("simulatePublisherEconomics", () => {
  it("computes explicit monthly numbers with cache savings, strip loss, and Model B subscription revenue", () => {
    const result = simulatePublisherEconomics({
      monthlyQueries: 1_000_000,
      originCrawlRate: 2.5,
      referralCtr: 0.04,
      crawlCostPer1k: 0.5,
      referralValueUsd: 0.08,
      cacheSavingsRate: DEFAULT_CACHE_SAVINGS_RATE,
      stripLossRate: DEFAULT_STRIP_LOSS_RATE,
      paywallConversionRate: DEFAULT_PAYWALL_CONVERSION_RATE,
      subscriptionArpuUsd: DEFAULT_SUBSCRIPTION_ARPU_USD
    });

    assert.equal(result.models.length, 3);

    // Model A: Zero-Click Scraping
    const zeroClick = result.byId["zero-click"];
    assert.equal(zeroClick.crawlRequests, 2_500_000);
    assert.equal(zeroClick.crawlCostUsd, 1250);
    assert.equal(zeroClick.attributedReads, 0);
    assert.equal(zeroClick.unattributedReads, 1_000_000);
    assert.equal(zeroClick.netSustainabilityUsd, -1250);

    // Model B: Hard Crawl Block / Paywall with real subscriber revenue
    const hardBlock = result.byId["hard-block"];
    assert.equal(hardBlock.crawlRequests, 125_000);
    assert.equal(hardBlock.crawlCostUsd, 62.5);
    assert.equal(hardBlock.paywallSubscribers, 200);
    assert.equal(hardBlock.subscriptionRevenueUsd, 1600);
    assert.equal(hardBlock.netSustainabilityUsd, 1537.5);

    // Model C: Metered Receipt Attribution (60% cache savings -> 0.4x crawl; 35% strip loss -> 650k reads)
    const metered = result.byId["metered-attribution"];
    assert.equal(metered.crawlRequests, 1_000_000);
    assert.equal(metered.crawlCostUsd, 500);
    assert.equal(metered.attributedReads, 650_000);
    assert.equal(metered.unattributedReads, 350_000);
    assert.equal(metered.publisherClicks, 26_000);
    assert.equal(metered.referralRevenueUsd, 2080);
    assert.equal(metered.netSustainabilityUsd, 1580);
    assert.equal(metered.clickToReadRatio, 0.04);

    // Break-even CTR: $500 / (650,000 * $0.08) = 0.009615
    assert.equal(result.breakEvenCtr, 0.009615);
  });

  it("exposes cacheSavingsRate and stripLossRate directly so high strip loss lets Model B beat Model C", () => {
    const highStrip = simulatePublisherEconomics({
      monthlyQueries: 1_000_000,
      originCrawlRate: 2.5,
      referralCtr: 0.04,
      crawlCostPer1k: 0.5,
      referralValueUsd: 0.08,
      cacheSavingsRate: 0,
      stripLossRate: 0.7,
      paywallConversionRate: 0.0003,
      subscriptionArpuUsd: 10
    });

    const metered = highStrip.byId["metered-attribution"];
    const paywall = highStrip.byId["hard-block"];

    // 0% cache savings -> full 2,500,000 crawl requests ($1,250 crawl cost)
    assert.equal(metered.crawlRequests, 2_500_000);
    assert.equal(metered.crawlCostUsd, 1250);
    // 70% strip loss -> 300,000 attributed reads, 700,000 dark traffic
    assert.equal(metered.attributedReads, 300_000);
    assert.equal(metered.unattributedReads, 700_000);
    assert.equal(metered.publisherClicks, 12_000);
    assert.equal(metered.referralRevenueUsd, 960);
    assert.equal(metered.netSustainabilityUsd, -290);

    // Paywall with 300 subs at $10 ARPU -> $3,000 - $62.50 = +$2,937.50
    assert.equal(paywall.paywallSubscribers, 300);
    assert.equal(paywall.netSustainabilityUsd, 2937.5);
    assert.ok(paywall.netSustainabilityUsd > metered.netSustainabilityUsd);
  });

  it("guards zero inputs and supports zero paywall conversion cleanly", () => {
    const zeroed = simulatePublisherEconomics({
      monthlyQueries: 0,
      originCrawlRate: 2.0,
      referralCtr: 0.05,
      crawlCostPer1k: 0.5,
      referralValueUsd: 0,
      cacheSavingsRate: 0.5,
      stripLossRate: 0.35,
      paywallConversionRate: 0,
      subscriptionArpuUsd: 0
    });
    assert.equal(zeroed.breakEvenCtr, null);
    assert.equal(zeroed.byId["metered-attribution"].netSustainabilityUsd, 0);
    assert.equal(zeroed.byId["metered-attribution"].clickToReadRatio, 0);
    assert.equal(zeroed.byId["hard-block"].netSustainabilityUsd, 0);
  });
});
