import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectLanguage, tokenizeCode } from "../public/lib/syntax-highlight.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

describe("CSP-safe syntax highlighter & security/platform invariants", () => {
  it("tokenizes JS + HTML setup snippets losslessly without misreading comparisons", () => {
    const sample = [
      "// Mint signed quote receipt",
      'const receipt = await mintQuoteReceipt({ docId: "hypermedia", ttlSec: 3600 });',
      "const healthy = ctr >= breakEven && reads < 5000;"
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
        reason: "already_redeemed",
        status: "minted_at_origin",
        reads: 3
      },
      null,
      2
    );

    assert.equal(detectLanguage(sample), "json");
    const tokens = tokenizeCode(sample, "json");
    assert.equal(tokens.map((t) => t.value).join(""), sample);
    assert.ok(tokens.some((t) => t.type === "key" && t.value === '"verified"'));
    assert.ok(tokens.some((t) => t.type === "kw" && t.value === "false"));
    assert.ok(tokens.some((t) => t.type === "ok" && t.value === '"minted_at_origin"'));
  });

  it("tokenizes HTTP wire headers and Durable Object ledger logs losslessly", () => {
    const sample = [
      "GET /api/quote/hypermedia?session=demo&span=span-1 HTTP/1.1",
      "x-attribution-receipt: v1.eyJ2IjoxfQ.abcdef123456",
      "#1 [2026-12-01 23:00:00Z] HTTP 200 quote_issued doc=hypermedia — Issued signed quote",
      "#2 [2026-12-01 23:00:05Z] HTTP 401 click_rejected doc=hypermedia — Rejected"
    ].join("\n");

    assert.equal(detectLanguage(sample), "wire");
    const tokens = tokenizeCode(sample, "wire");
    assert.equal(tokens.map((t) => t.value).join(""), sample);
    assert.ok(tokens.some((t) => t.type === "hdr" && t.value === "x-attribution-receipt"));
    assert.ok(tokens.some((t) => t.type === "str" && t.value.startsWith("v1.")));
    assert.ok(tokens.some((t) => t.type === "ok" && t.value === "quote_issued"));
    assert.ok(tokens.some((t) => t.type === "deny" && t.value === "click_rejected"));
  });

  it("keeps client JS and HTML free of unsafe sinks, inline handlers/scripts, and <svg><text>", () => {
    const jsFiles = [
      "public/lib/syntax-highlight.js",
      "public/lib/economics.js",
      "public/app.js",
      "public/article-receiver.js"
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

    // Responsive @container arch-diagram must have zero <text> inside <svg>
    const svgBlocks = [...htmlSrc.matchAll(/<svg\b[\s\S]*?<\/svg>/gi)];
    for (const [svg] of svgBlocks) {
      assert.equal(/<text\b/i.test(svg), false, "index.html <svg> elements must not contain <text>");
    }

    // All target="_blank" links must include rel="noopener noreferrer"
    const blankLinks = [...htmlSrc.matchAll(/<a\b[^>]*target=["']_blank["'][^>]*>/gi)];
    assert.ok(blankLinks.length > 0);
    for (const [tag] of blankLinks) {
      assert.ok(
        /rel=["'][^"']*noopener[^"']*noreferrer[^"']*["']/i.test(tag),
        `External link missing rel="noopener noreferrer": ${tag}`
      );
    }

    // Zero anthropomorphism in UI copy
    const anthroRe = /\b(thinks|believes|knows|understands|wants|learns|remembers|brain)\b/i;
    assert.equal(anthroRe.test(htmlSrc), false, "index.html must not contain anthropomorphic terms");
  });

  it("enforces CSP (frame-ancestors + form-action), dark mode, @container diagram, no X-Frame-Options, and SQLite DO migration", () => {
    const routerSrc = fs.readFileSync(path.join(root, "src/router.ts"), "utf8");
    const headersSrc = fs.readFileSync(path.join(root, "public/_headers"), "utf8");
    const wranglerSrc = fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8");
    const cssSrc = fs.readFileSync(path.join(root, "public/styles.css"), "utf8");

    const requiredFrameAncestors =
      "frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*";
    assert.ok(routerSrc.includes(requiredFrameAncestors), "router.ts must allow aifoc.us and localhost frame-ancestors");
    assert.ok(headersSrc.includes(requiredFrameAncestors), "_headers must allow aifoc.us and localhost frame-ancestors");
    assert.ok(routerSrc.includes("form-action 'self'"), "router.ts CSP must include form-action 'self'");
    assert.ok(headersSrc.includes("form-action 'self'"), "_headers CSP must include form-action 'self'");
    assert.equal(/X-Frame-Options:\s*(DENY|SAMEORIGIN)/i.test(routerSrc), false);
    assert.equal(/X-Frame-Options:\s*(DENY|SAMEORIGIN)/i.test(headersSrc), false);
    assert.ok(routerSrc.includes('"Cache-Control": "no-cache"'));
    assert.ok(headersSrc.includes("Cache-Control: no-cache"));

    assert.ok(cssSrc.includes("color-scheme: light dark"), "styles.css must enable light/dark color-scheme");
    assert.ok(cssSrc.includes("#1c1a17"), "styles.css dark mode must align to #1c1a17");
    assert.ok(cssSrc.includes("container: arch-diagram / inline-size"), "styles.css must define @container arch-diagram");
    assert.ok(cssSrc.includes(':root[data-embed="1"]'), "styles.css must support embed mode");

    assert.ok(wranglerSrc.includes('"new_sqlite_classes"'), "wrangler.jsonc must preserve new_sqlite_classes migration");
    assert.ok(wranglerSrc.includes('"/styles.css"'));
    assert.ok(wranglerSrc.includes('"/app.js"'));
    assert.ok(wranglerSrc.includes('"/article-receiver.js"'));
    assert.ok(wranglerSrc.includes('"/articles/*"'));
    assert.ok(wranglerSrc.includes('"/lib/*"'));
  });
});
