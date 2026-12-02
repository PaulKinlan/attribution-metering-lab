import {
  DEFAULT_CACHE_SAVINGS_RATE,
  DEFAULT_PAYWALL_CONVERSION_RATE,
  DEFAULT_STRIP_LOSS_RATE,
  DEFAULT_SUBSCRIPTION_ARPU_USD,
  PUBLISHER_DOCS,
  buildTextFragmentUrl,
  encodeTextFragmentComponent,
  simulatePublisherEconomics,
  type EconomicsInputs,
  type EconomicsModelId,
  type EconomicsModelResult,
  type PublisherDoc,
  type PublisherEconomicsSimulation,
  type PublisherSpan,
  type ResolvedEconomicsInputs,
  type TextFragmentOptions
} from "../public/lib/economics.js";

export {
  DEFAULT_CACHE_SAVINGS_RATE,
  DEFAULT_PAYWALL_CONVERSION_RATE,
  DEFAULT_STRIP_LOSS_RATE,
  DEFAULT_SUBSCRIPTION_ARPU_USD,
  PUBLISHER_DOCS,
  buildTextFragmentUrl,
  encodeTextFragmentComponent,
  simulatePublisherEconomics
};

export type {
  EconomicsInputs,
  EconomicsModelId,
  EconomicsModelResult,
  PublisherDoc,
  PublisherEconomicsSimulation,
  PublisherSpan,
  ResolvedEconomicsInputs,
  TextFragmentOptions
};

export const RECEIPT_VERSION = "v1";
export const DEFAULT_RECEIPT_TTL_SEC = 3600;

export interface QuoteReceiptPayload {
  v: 1;
  jti: string;
  docId: string;
  spanHash: string;
  spanChars: number;
  origin: string;
  sessionId?: string;
  iat: number;
  exp: number;
}

export interface MintQuoteReceiptParams {
  docId: string;
  spanText: string;
  origin: string;
  issuedAt?: number;
  ttlSec?: number;
  sessionId?: string;
  keySecret: string;
  receiptId?: string;
}

export interface VerifyQuoteReceiptParams {
  receipt: string;
  keySecret: string;
  nowSec?: number;
  expectedSpanText?: string;
}

export type ReceiptFailureReason =
  | "malformed_format"
  | "unsupported_version"
  | "invalid_payload"
  | "invalid_signature"
  | "expired"
  | "not_yet_valid"
  | "span_mismatch";

export interface VerifyQuoteReceiptResult {
  valid: boolean;
  reason?: ReceiptFailureReason;
  payload?: QuoteReceiptPayload;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    return null;
  }
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  if (mod === 1) {
    return null;
  }
  const withPadding = mod === 0 ? padded : padded + "=".repeat(4 - mod);
  try {
    const binary = atob(withPadding);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function normalizeSpanText(spanText: string): string {
  return spanText.replace(/\s+/g, " ").trim();
}

export async function hashSpanText(spanText: string): Promise<string> {
  const normalized = normalizeSpanText(spanText);
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(normalized));
  return bytesToBase64Url(new Uint8Array(digest));
}

async function importHmacKey(
  keySecret: string,
  usages: ("sign" | "verify")[]
): Promise<CryptoKey> {
  if (typeof keySecret !== "string" || keySecret.length < 8) {
    throw new Error("keySecret must be a string of at least 8 characters");
  }
  return crypto.subtle.importKey(
    "raw",
    textEncoder.encode(keySecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages
  );
}

function createReceiptId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/**
 * Decode a compact `v1.<payloadB64>.<sigB64>` receipt without verifying its signature.
 */
export function decodeQuoteReceipt(receipt: string): QuoteReceiptPayload | null {
  if (typeof receipt !== "string") {
    return null;
  }
  const parts = receipt.trim().split(".");
  if (parts.length !== 3 || parts[0] !== RECEIPT_VERSION) {
    return null;
  }
  const payloadBytes = base64UrlToBytes(parts[1]);
  if (!payloadBytes) {
    return null;
  }
  try {
    const parsed = JSON.parse(textDecoder.decode(payloadBytes)) as Partial<QuoteReceiptPayload>;
    if (
      parsed.v !== 1 ||
      typeof parsed.jti !== "string" ||
      typeof parsed.docId !== "string" ||
      typeof parsed.spanHash !== "string" ||
      typeof parsed.spanChars !== "number" ||
      typeof parsed.origin !== "string" ||
      typeof parsed.iat !== "number" ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }
    return parsed as QuoteReceiptPayload;
  } catch {
    return null;
  }
}

/**
 * Mint a compact Base64URL-signed `X-Attribution-Receipt` token using WebCrypto HMAC-SHA256.
 */
export async function mintQuoteReceipt({
  docId,
  spanText,
  origin,
  issuedAt,
  ttlSec = DEFAULT_RECEIPT_TTL_SEC,
  sessionId,
  keySecret,
  receiptId
}: MintQuoteReceiptParams): Promise<string> {
  if (!docId || !spanText || !origin) {
    throw new Error("docId, spanText, and origin are required to mint a quote receipt");
  }
  const normalizedSpan = normalizeSpanText(spanText);
  const iat = typeof issuedAt === "number" && Number.isFinite(issuedAt)
    ? Math.floor(issuedAt)
    : Math.floor(Date.now() / 1000);
  const safeTtl = Number.isFinite(ttlSec) && ttlSec > 0 ? Math.floor(ttlSec) : DEFAULT_RECEIPT_TTL_SEC;

  const payload: QuoteReceiptPayload = {
    v: 1,
    jti: receiptId ?? createReceiptId(),
    docId,
    spanHash: await hashSpanText(normalizedSpan),
    spanChars: normalizedSpan.length,
    origin,
    ...(sessionId ? { sessionId } : {}),
    iat,
    exp: iat + safeTtl
  };

  const payloadB64 = bytesToBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const signingInput = `${RECEIPT_VERSION}.${payloadB64}`;
  const key = await importHmacKey(keySecret, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, textEncoder.encode(signingInput));
  const sigB64 = bytesToBase64Url(new Uint8Array(signature));

  return `${signingInput}.${sigB64}`;
}

/**
 * Verify a compact Base64URL-signed `X-Attribution-Receipt` token with WebCrypto HMAC-SHA256.
 */
export async function verifyQuoteReceipt({
  receipt,
  keySecret,
  nowSec,
  expectedSpanText
}: VerifyQuoteReceiptParams): Promise<VerifyQuoteReceiptResult> {
  if (typeof receipt !== "string") {
    return { valid: false, reason: "malformed_format" };
  }
  const trimmed = receipt.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3) {
    return { valid: false, reason: "malformed_format" };
  }
  const [version, payloadB64, sigB64] = parts;
  if (version !== RECEIPT_VERSION) {
    return { valid: false, reason: "unsupported_version" };
  }

  const sigBytes = base64UrlToBytes(sigB64);
  if (!sigBytes) {
    return { valid: false, reason: "malformed_format" };
  }

  const key = await importHmacKey(keySecret, ["verify"]);
  const signingInput = `${version}.${payloadB64}`;
  const signatureValid = await crypto.subtle.verify(
    "HMAC",
    key,
    new Uint8Array(sigBytes),
    textEncoder.encode(signingInput)
  );
  if (!signatureValid) {
    return { valid: false, reason: "invalid_signature" };
  }

  const payload = decodeQuoteReceipt(trimmed);
  if (!payload) {
    return { valid: false, reason: "invalid_payload" };
  }

  const currentSec = typeof nowSec === "number" && Number.isFinite(nowSec)
    ? Math.floor(nowSec)
    : Math.floor(Date.now() / 1000);

  if (payload.iat > currentSec + 60) {
    return { valid: false, reason: "not_yet_valid", payload };
  }
  if (currentSec > payload.exp) {
    return { valid: false, reason: "expired", payload };
  }

  if (typeof expectedSpanText === "string") {
    const expectedHash = await hashSpanText(expectedSpanText);
    if (expectedHash !== payload.spanHash) {
      return { valid: false, reason: "span_mismatch", payload };
    }
  }

  return { valid: true, payload };
}
