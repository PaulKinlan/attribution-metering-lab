import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectLanguage, tokenizeCode } from "../public/lib/syntax-highlight.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

describe("CSP-safe syntax highlighter", () => {
  it("tokenizes JS + HTML setup snippets losslessly without misreading comparisons", () => {
    const sample = [
      "// Mint signed quote receipt",
      'const receipt = await mintQuoteReceipt({ docId: "hypermedia", ttlSec: 3600 });',
      "const healthy = ctr >= breakEven && reads < 5000;",
    ].join("\n");

    assert.equal(detectLanguage(sample), "js");
    const tokens = tokenizeCode(sample, "js");
    assert.equal(tokens.map((t) => t.value).join(""), sample);
    const types = new Set(tokens.map((t) => t.type));
    assert.ok(types.has("cm"));
    assert.ok(types.has("kw"));
    assert.ok(types.has("fn"));
    assert.ok(types.has("str"));
    assert.ok(types.has("num"));
  });

  it("tokenizes JSON receipts and error payloads losslessly", () => {
    const sample = JSON.stringify(
      {
        verified: false,
        reason: "receipt_and_fragment_stripped",
        status: "minted_at_origin",
        reads: 3,
      },
      null,
      2
    );

    assert.equal(detectLanguage(sample), "json");
    const tokens = tokenizeCode(sample, "json");
    assert.equal(tokens.map((t) => t.value).join(""), sample);
    assert.ok(tokens.some((t) => t.type === "key" && t.value === '"verified"'));
    assert.ok(tokens.some((t) => t.type === "kw" && t.value === "false"));
    assert.ok(tokens.some((t) => t.type === "deny" && t.value === '"receipt_and_fragment_stripped"'));
    assert.ok(tokens.some((t) => t.type === "ok" && t.value === '"minted_at_origin"'));
  });

  it("tokenizes HTTP wire headers and Durable Object ledger logs losslessly", () => {
    const sample = [
      "GET /api/quote/hypermedia?session=demo&span=span-1 HTTP/1.1",
      "x-attribution-receipt: v1.eyJ2IjoxfQ.abcdef123456",
      "#1 [2026-12-01 23:00:00Z] HTTP 200 quote_issued doc=hypermedia — Issued signed quote",
      "#2 [2026-12-01 23:00:05Z] HTTP 400 strip_on_copy_unattributed doc=hypermedia — Stripped",
    ].join("\n");

    assert.equal(detectLanguage(sample), "wire");
    const tokens = tokenizeCode(sample, "wire");
    assert.equal(tokens.map((t) => t.value).join(""), sample);
    assert.ok(tokens.some((t) => t.type === "hdr" && t.value === "x-attribution-receipt"));
    assert.ok(tokens.some((t) => t.type === "str" && t.value.startsWith("v1.")));
    assert.ok(tokens.some((t) => t.type === "ok" && t.value === "quote_issued"));
    assert.ok(tokens.some((t) => t.type === "deny" && t.value === "strip_on_copy_unattributed"));
  });

  it("keeps client JS and HTML free of unsafe sinks and inline handlers/scripts", () => {
    const jsFiles = [
      "public/lib/syntax-highlight.js",
      "public/lib/economics.js",
      "public/app.js",
    ];
    const jsSinkRe =
      /\b(innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|createContextualFragment|document\.write|eval)\b|\bnew\s+Function\b|\bsrcdoc\b/;

    for (const rel of jsFiles) {
      const src = fs.readFileSync(path.join(root, rel), "utf8");
      assert.equal(jsSinkRe.test(src), false, `${rel} must not contain unsafe sinks`);
    }

    const htmlSrc = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
    assert.equal(/\son[a-z]+\s*=/i.test(htmlSrc), false, "index.html must not contain on* handlers");
    const scriptTags = [...htmlSrc.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    for (const match of scriptTags) {
      assert.ok(/\bsrc\s*=/.test(match[1]), "index.html scripts must use external src");
      assert.equal(match[2].trim(), "", "index.html must not contain inline scripts");
    }
  });

  it("enforces frame-ancestors CSP, no X-Frame-Options, and no-cache headers for static assets", () => {
    const workerSrc = fs.readFileSync(path.join(root, "src/worker.ts"), "utf8");
    const headersSrc = fs.readFileSync(path.join(root, "public/_headers"), "utf8");
    const wranglerSrc = fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8");

    const requiredFrameAncestors =
      "frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*";
    assert.ok(workerSrc.includes(requiredFrameAncestors), "worker.ts must allow aifoc.us and localhost frame-ancestors");
    assert.ok(headersSrc.includes(requiredFrameAncestors), "_headers must allow aifoc.us and localhost frame-ancestors");
    assert.equal(/X-Frame-Options:\s*(DENY|SAMEORIGIN)/i.test(workerSrc), false);
    assert.equal(/X-Frame-Options:\s*(DENY|SAMEORIGIN)/i.test(headersSrc), false);
    assert.ok(workerSrc.includes('"Cache-Control": "no-cache"'));
    assert.ok(headersSrc.includes("Cache-Control: no-cache"));
    assert.ok(wranglerSrc.includes('"/styles.css"'));
    assert.ok(wranglerSrc.includes('"/app.js"'));
    assert.ok(wranglerSrc.includes('"/lib/*"'));
  });
});
