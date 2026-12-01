const JS_KEYWORDS = new Set([
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "else",
  "export",
  "extends",
  "false",
  "for",
  "from",
  "function",
  "if",
  "import",
  "in",
  "let",
  "new",
  "null",
  "of",
  "return",
  "switch",
  "throw",
  "true",
  "try",
  "typeof",
  "undefined",
  "var",
  "while",
]);

function pushToken(tokens, type, value) {
  if (!value) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === type) {
    last.value += value;
  } else {
    tokens.push({ type, value });
  }
}

function readQuoted(src, start, quoteChar) {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += Math.min(2, src.length - i);
      continue;
    }
    if (ch === quoteChar) return i + 1;
    if (quoteChar !== "`" && ch === "\n") return i;
    i += 1;
  }
  return src.length;
}

function tryTokenizeHtmlTag(src, start) {
  if (src[start] !== "<") return null;
  let i = start + 1;
  const isClosing = src[i] === "/";
  if (isClosing) i += 1;

  if (i >= src.length || !/[A-Za-z]/.test(src[i])) return null;
  while (i < src.length && /[A-Za-z0-9-]/.test(src[i])) i += 1;
  if (start > 0 && /[A-Za-z0-9_$]/.test(src[start - 1])) return null;

  const out = [{ type: "tag", value: src.slice(start, i) }];

  while (i < src.length) {
    const ch = src[i];
    if (ch === "\n" || ch === "\r") return null;
    if (ch === " " || ch === "\t") {
      const wsStart = i;
      while (i < src.length && (src[i] === " " || src[i] === "\t")) i += 1;
      out.push({ type: "plain", value: src.slice(wsStart, i) });
      continue;
    }
    if (ch === ">") {
      out.push({ type: "tag", value: ">" });
      return { end: i + 1, tokens: out };
    }
    if (ch === "/" && src[i + 1] === ">") {
      out.push({ type: "tag", value: "/>" });
      return { end: i + 2, tokens: out };
    }
    if (!isClosing && /[A-Za-z_:]/.test(ch)) {
      const attrStart = i;
      while (i < src.length && /[A-Za-z0-9_.:-]/.test(src[i])) i += 1;
      out.push({ type: "attr", value: src.slice(attrStart, i) });
      while (i < src.length && (src[i] === " " || src[i] === "\t")) {
        out.push({ type: "plain", value: src[i] });
        i += 1;
      }
      if (src[i] === "=") {
        out.push({ type: "plain", value: "=" });
        i += 1;
        while (i < src.length && (src[i] === " " || src[i] === "\t")) {
          out.push({ type: "plain", value: src[i] });
          i += 1;
        }
        const valCh = src[i];
        if (valCh === '"' || valCh === "'") {
          const endStr = readQuoted(src, i, valCh);
          out.push({ type: "str", value: src.slice(i, endStr) });
          i = endStr;
        } else {
          const valStart = i;
          while (i < src.length && /[A-Za-z0-9_.:/-]/.test(src[i])) i += 1;
          if (i === valStart) return null;
          out.push({ type: "str", value: src.slice(valStart, i) });
        }
      }
      continue;
    }
    return null;
  }
  return null;
}

function tokenizeJsAndMarkup(src) {
  const tokens = [];
  let i = 0;

  while (i < src.length) {
    if (src.startsWith("<!--", i)) {
      const close = src.indexOf("-->", i + 4);
      const end = close === -1 ? src.length : close + 3;
      pushToken(tokens, "cm", src.slice(i, end));
      i = end;
      continue;
    }
    if (src[i] === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i + 2);
      const end = nl === -1 ? src.length : nl;
      pushToken(tokens, "cm", src.slice(i, end));
      i = end;
      continue;
    }
    if (src[i] === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      const end = close === -1 ? src.length : close + 2;
      pushToken(tokens, "cm", src.slice(i, end));
      i = end;
      continue;
    }
    if (src[i] === '"' || src[i] === "'" || src[i] === "`") {
      const end = readQuoted(src, i, src[i]);
      pushToken(tokens, "str", src.slice(i, end));
      i = end;
      continue;
    }
    if (src[i] === "<") {
      const parsedTag = tryTokenizeHtmlTag(src, i);
      if (parsedTag) {
        for (const t of parsedTag.tokens) pushToken(tokens, t.type, t.value);
        i = parsedTag.end;
        continue;
      }
      pushToken(tokens, "plain", "<");
      i += 1;
      continue;
    }
    if (/[0-9]/.test(src[i]) && (i === 0 || !/[A-Za-z0-9_$]/.test(src[i - 1]))) {
      const numMatch = src.slice(i).match(/^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)/);
      if (numMatch) {
        pushToken(tokens, "num", numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(src[i])) {
      const idMatch = src.slice(i).match(/^[A-Za-z_$][A-Za-z0-9_$]*/);
      if (idMatch) {
        const word = idMatch[0];
        const nextChar = src[i + word.length];
        if (JS_KEYWORDS.has(word)) pushToken(tokens, "kw", word);
        else if (nextChar === "(") pushToken(tokens, "fn", word);
        else pushToken(tokens, "plain", word);
        i += word.length;
        continue;
      }
    }
    pushToken(tokens, "plain", src[i]);
    i += 1;
  }

  return tokens;
}

const DENY_JSON_STRINGS = new Set([
  "invalid_signature",
  "expired",
  "not_yet_valid",
  "span_mismatch",
  "session_mismatch",
  "malformed_format",
  "unsupported_version",
  "receipt_and_fragment_stripped",
]);

function tokenizeJson(src) {
  const tokens = [];
  let i = 0;

  while (i < src.length) {
    if (src[i] === '"') {
      const end = readQuoted(src, i, '"');
      const raw = src.slice(i, end);
      let j = end;
      while (j < src.length && (src[j] === " " || src[j] === "\t")) j += 1;
      if (src[j] === ":") {
        pushToken(tokens, "key", raw);
      } else {
        const inner = raw.slice(1, -1);
        if (inner === "minted_at_origin" || inner === "click_verified" || inner === "quote_issued") {
          pushToken(tokens, "ok", raw);
        } else if (DENY_JSON_STRINGS.has(inner) || inner === "click_rejected") {
          pushToken(tokens, "deny", raw);
        } else {
          pushToken(tokens, "str", raw);
        }
      }
      i = end;
      continue;
    }
    if ((src[i] === "-" && /[0-9]/.test(src[i + 1] || "")) || /[0-9]/.test(src[i])) {
      const numMatch = src.slice(i).match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/);
      if (numMatch) {
        pushToken(tokens, "num", numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }
    if (/[a-z]/.test(src[i]) && (i === 0 || !/[A-Za-z0-9_]/.test(src[i - 1]))) {
      const kwMatch = src.slice(i).match(/^(?:true|false|null)\b/);
      if (kwMatch) {
        pushToken(tokens, "kw", kwMatch[0]);
        i += kwMatch[0].length;
        continue;
      }
    }
    pushToken(tokens, "plain", src[i]);
    i += 1;
  }

  return tokens;
}

const WIRE_INLINE_PATTERN =
  /(\[[^\n\]]+\]|v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|https?:\/\/[^\s"'<>]+|\/api\/[^\s"'<>]+|\b(?:GET|POST|DELETE|HEAD|OPTIONS)\b|\bHTTP(?:\/1\.[01]|\/2)?\s+[1-5]\d{2}(?:\s+(?:OK|Created|No Content|Bad Request|Unauthorized|Forbidden|Not Found))?\b|\b(?:quote_issued|click_verified)\b|\b(?:click_deduplicated)\b|\b(?:click_rejected|strip_on_copy_unattributed|receipt_and_fragment_stripped|invalid_signature|session_mismatch)\b)/g;

function classifyWireToken(text) {
  if (text.startsWith("[")) return "cm";
  if (text.startsWith("v1.") || text.startsWith("http://") || text.startsWith("https://") || text.startsWith("/api/")) {
    return "str";
  }
  if (text === "GET" || text === "POST" || text === "DELETE" || text === "HEAD" || text === "OPTIONS") {
    return "kw";
  }
  if (text.startsWith("HTTP")) {
    return /\b[45]\d{2}\b/.test(text) ? "deny" : "ok";
  }
  if (text === "quote_issued" || text === "click_verified") return "ok";
  if (text === "click_deduplicated") return "num";
  return "deny";
}

function tokenizeWire(src) {
  const tokens = [];
  const lines = src.split("\n");

  for (let idx = 0; idx < lines.length; idx += 1) {
    if (idx > 0) pushToken(tokens, "plain", "\n");
    const line = lines[idx];

    if (line.trim().startsWith("<!--") || line.trim().startsWith("//")) {
      pushToken(tokens, "cm", line);
      continue;
    }

    let cursor = 0;
    const headerMatch = line.match(/^([A-Za-z0-9-]+)(:\s*)/);
    if (headerMatch) {
      pushToken(tokens, "hdr", headerMatch[1]);
      pushToken(tokens, "plain", headerMatch[2]);
      cursor = headerMatch[0].length;
    }

    const rest = line.slice(cursor);
    WIRE_INLINE_PATTERN.lastIndex = 0;
    let last = 0;
    let match;
    while ((match = WIRE_INLINE_PATTERN.exec(rest)) !== null) {
      if (match.index > last) {
        pushToken(tokens, "plain", rest.slice(last, match.index));
      }
      pushToken(tokens, classifyWireToken(match[0]), match[0]);
      last = match.index + match[0].length;
    }
    if (last < rest.length) {
      pushToken(tokens, "plain", rest.slice(last));
    }
  }

  return tokens;
}

export function detectLanguage(source) {
  const src = String(source ?? "");
  const trimmed = src.trim();
  if (!trimmed) return "plain";

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      JSON.parse(trimmed);
      return "json";
    } catch {
      if (/^\{\s*(?:"[^"]+"\s*:|\})/.test(trimmed)) return "json";
    }
  }

  if (
    /^(?:GET|POST|DELETE)\s+\//m.test(trimmed) ||
    /^(?:x-attribution-receipt|content-type|cache-control):/im.test(trimmed) ||
    /^#\d+\s+\[/m.test(trimmed)
  ) {
    return "wire";
  }

  if (
    /(?:^|\n)\s*(?:export\s|import\s|const\s|let\s|async\s|function\s|await\s|\/\/|<!--|<[A-Za-z][A-Za-z0-9-]*[\s>])/.test(
      src
    )
  ) {
    return "js";
  }

  return "plain";
}

export function tokenizeCode(source, language = "auto") {
  const src = String(source ?? "");
  if (!src) return [];
  const lang = language === "auto" ? detectLanguage(src) : language;
  if (lang === "json") return tokenizeJson(src);
  if (lang === "wire") return tokenizeWire(src);
  if (lang === "js") return tokenizeJsAndMarkup(src);
  return [{ type: "plain", value: src }];
}

export function highlightElement(codeEl, sourceText, language = "auto") {
  if (!codeEl) return;
  const text =
    sourceText === undefined || sourceText === null
      ? codeEl.textContent ?? ""
      : String(sourceText);
  const effectiveLang =
    language === "auto"
      ? codeEl.dataset?.lang || "auto"
      : language;
  const tokens = tokenizeCode(text, effectiveLang);
  const doc = codeEl.ownerDocument;
  const fragment = doc.createDocumentFragment();

  for (const token of tokens) {
    if (token.type === "plain") {
      fragment.appendChild(doc.createTextNode(token.value));
    } else {
      const span = doc.createElement("span");
      span.className = `hl-${token.type}`;
      span.textContent = token.value;
      fragment.appendChild(span);
    }
  }

  codeEl.replaceChildren(fragment);
  if (codeEl.dataset) {
    codeEl.dataset.highlighted = "true";
  }
}
