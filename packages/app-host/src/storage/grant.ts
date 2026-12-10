/**
 * One-time upload grants: JWT mint and verify over the signing key in signing-key.ts.
 * Verify pins `algorithms: [row.alg]` from the kid'd key row — never trust
 * the token's own `alg` header. Keys, key-lookup, and nowMs/nowSec are all
 * injected. Pure crypto: no DB, no jti burn.
 */

import { jwtVerify, SignJWT } from "jose";
import {
  importPrivateKey,
  importPublicKey,
  latestKey,
  type JwkRow,
  type KeyAlg,
} from "./signing-key.js";

// ── Claim shape (matches test/fixtures/grant-tokens.ts GrantClaims) ─────────

export type GrantClaims = {
  readonly tenant: string;
  readonly principal: string | null;
  readonly allowedTypes: readonly string[];
  readonly maxBytes: number;
  /** Unix seconds. */
  readonly exp: number;
  readonly jti: string;
};

// ── Typed fail-closed errors (no diagnostic minted) ──────────────────────────────────

export type GrantErrorReason =
  | "unknown-kid"
  | "bad-alg"
  | "signature"
  | "expired"
  | "wrong-tenant"
  | "wrong-principal"
  | "stripped-claim"
  | "disallowed-type"
  | "over-max"
  | "unparseable"
  | "replayed-jti"
  | "bad-clock"
  | "lookup-failed";

/** Value-free message; distinguishing detail is only in `reason`. */
const GRANT_ERROR_MESSAGE = "grant verification failed";

export class GrantError extends Error {
  readonly reason: GrantErrorReason;
  constructor(reason: GrantErrorReason) {
    super(GRANT_ERROR_MESSAGE);
    this.name = "GrantError";
    this.reason = reason;
  }
}

// ── Mint ────────────────────────────────────────────────────────────────────

/** Already-imported private key + kid/alg (test path with raw JWK via importJWK). */
export type GrantSigningKey = {
  readonly kid: string;
  readonly alg: KeyAlg;
  /** CryptoKey / KeyLike from jose importJWK or importPrivateKey. */
  readonly key: Parameters<InstanceType<typeof SignJWT>["sign"]>[0];
};

/**
 * Mint a grant JWT. Signing material is injected — no ambient key reads.
 * `nowSec` is injected (no ambient Date.now).
 */
export async function mintGrant(
  claims: GrantClaims,
  signing: GrantSigningKey,
  nowSec: number,
): Promise<string> {
  return new SignJWT({
    tenant: claims.tenant,
    ...(claims.principal === null ? {} : { principal: claims.principal }),
    allowedTypes: [...claims.allowedTypes],
    maxBytes: claims.maxBytes,
    jti: claims.jti,
  })
    .setProtectedHeader({ alg: signing.alg, kid: signing.kid })
    .setIssuedAt(nowSec)
    .setExpirationTime(claims.exp)
    .sign(signing.key);
}

/**
 * Explicit-row mint path (tests / callers that already selected a row).
 * Decrypts the private key from a `JwkRow` envelope via `importPrivateKey`. Secret is injected.
 */
export async function mintGrantWithRow(
  claims: GrantClaims,
  row: JwkRow,
  secret: string,
  nowSec: number,
): Promise<string> {
  const key = await importPrivateKey(row, secret);
  return mintGrant(claims, { kid: row.id, alg: row.alg, key }, nowSec);
}

/**
 * Production mint path: select the signing key via `latestKey(rows, nowMs)`.
 * Refuses (typed) when no live/non-expired key is available.
 * Hosts should call this rather than preselecting an arbitrary row.
 *
 * `nowMs` is injected (same clock domain as `latestKey` / verify). Secret is injected.
 */
/** ECMA-262 Date time value range (±100_000_000 days from epoch), in ms. */
const MAX_DATE_MS = 8_640_000_000_000_000;

/**
 * Injected clock must be a real Date time value. Finite-but-out-of-range
 * values (e.g. 1e16) produce Invalid Date / NaN epoch and would bypass expiry.
 */
function assertValidClockMs(nowMs: number): void {
  if (!Number.isFinite(nowMs) || Math.abs(nowMs) > MAX_DATE_MS) {
    throw new GrantError("bad-clock");
  }
}

export async function mintGrantLatest(
  claims: GrantClaims,
  rows: readonly JwkRow[],
  secret: string,
  nowMs: number,
): Promise<string> {
  assertValidClockMs(nowMs);
  const row = latestKey(rows, nowMs);
  if (row === null) throw new GrantError("lookup-failed");
  return mintGrantWithRow(claims, row, secret, Math.floor(nowMs / 1000));
}

// ── Verify ──────────────────────────────────────────────────────────────────

export type GrantVerifyCtx = {
  readonly tenant: string;
  readonly principal: string | null;
  /** Injected wall clock (ms). Passed to jose as `currentDate` — no ambient Date.now. */
  readonly nowMs: number;
};

export type GrantKeyLookup = (kid: string) => JwkRow | undefined | Promise<JwkRow | undefined>;

function resolveLookup(keyLookup: GrantKeyLookup | readonly JwkRow[]): GrantKeyLookup {
  if (typeof keyLookup === "function") return keyLookup;
  const rows = keyLookup;
  return (kid) => rows.find((r) => r.id === kid);
}

function parseKid(token: string): string {
  const headerB64 = token.split(".")[0];
  if (headerB64 === undefined || headerB64 === "") {
    throw new GrantError("unparseable");
  }
  try {
    const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")) as {
      kid?: unknown;
    };
    if (typeof header.kid !== "string" || header.kid.length === 0) {
      throw new GrantError("unknown-kid");
    }
    return header.kid;
  } catch (e) {
    if (e instanceof GrantError) throw e;
    throw new GrantError("unparseable");
  }
}

/** Non-empty strings only — empty type tokens are stripped/malformed claims. */
function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && x.length > 0);
}

/** Positive integer maxBytes (not zero, not float, not negative). */
function isPositiveIntMaxBytes(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

/**
 * RFC 2045 / MIME token: type and subtype must be TOKEN grammar only.
 * `^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$` — rejects tab, space, params (`;…`), etc.
 * Params are rejected (not stripped): `image/png;charset=utf-8` is not well-formed.
 */
const MIME_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/;

/**
 * HTML `accept` type/subtype: exactly one `/`, both sides valid MIME tokens.
 * Bare `image` / `image/private/x` / `image/\tbogus` are not well-formed.
 */
function isWellFormedMime(s: string): boolean {
  const slash = s.indexOf("/");
  if (slash <= 0) return false;
  if (s.indexOf("/", slash + 1) !== -1) return false;
  const type = s.slice(0, slash);
  const subtype = s.slice(slash + 1);
  return MIME_TOKEN_RE.test(type) && MIME_TOKEN_RE.test(subtype);
}

/** `type/*` where type is a valid MIME token (no extra slash, no junk chars). */
function isTypeWildcard(t: string): t is `${string}/*` {
  if (!t.endsWith("/*")) return false;
  const type = t.slice(0, -2);
  return MIME_TOKEN_RE.test(type);
}

/**
 * Verify a grant JWT. Pins `algorithms: [row.alg]` from the kid'd row —
 * refuses alg:none, HS256 alg-confusion, and any alg mismatch.
 * Does NOT burn jti (upload txn's job).
 */
export async function verifyGrant(
  token: string,
  keyLookup: GrantKeyLookup | readonly JwkRow[],
  ctx: GrantVerifyCtx,
): Promise<GrantClaims> {
  // Invalid / out-of-Date-range clock must not bypass expiry
  assertValidClockMs(ctx.nowMs);

  const kid = parseKid(token);
  const lookup = resolveLookup(keyLookup);

  let row: JwkRow | undefined;
  try {
    row = await lookup(kid);
  } catch {
    // Hook is infra; ALL exceptions (including GrantError) → lookup-failed
    throw new GrantError("lookup-failed");
  }
  if (!row) throw new GrantError("unknown-kid");

  let pub: Awaited<ReturnType<typeof importPublicKey>>;
  try {
    pub = await importPublicKey(row);
  } catch {
    // Corrupt / alg-mismatched stored public JWK — fail closed as bad-alg
    throw new GrantError("bad-alg");
  }

  let payload: Record<string, unknown>;
  try {
    const result = await jwtVerify(token, pub, {
      algorithms: [row.alg], // pin from kid'd row — security crux
      currentDate: new Date(ctx.nowMs),
    });
    payload = result.payload as Record<string, unknown>;
  } catch (e) {
    if (e instanceof GrantError) throw e;
    // Do not classify from UNVERIFIED payload — jose failure
    // is signature/expired/bad-alg only; wrong-typed exp on a verified token
    // is caught by the local claim gate below.
    const name = e instanceof Error ? e.name : "";
    const msg = e instanceof Error ? e.message : String(e);
    if (name === "JWTExpired" || (/exp/i.test(msg) && /timestamp|expir/i.test(msg))) {
      throw new GrantError("expired");
    }
    if (/algorithm|alg|not allowed|unsupported/i.test(msg)) {
      throw new GrantError("bad-alg");
    }
    throw new GrantError("signature");
  }

  // Required claims — stripped/missing/empty/malformed → reject (fail closed).
  if (typeof payload["tenant"] !== "string" || payload["tenant"].length === 0) {
    throw new GrantError("stripped-claim");
  }
  if (
    (payload["principal"] !== undefined || ctx.principal !== null) &&
    (typeof payload["principal"] !== "string" || payload["principal"].length === 0)
  ) {
    throw new GrantError("stripped-claim");
  }
  if (!isStringArray(payload["allowedTypes"])) {
    throw new GrantError("stripped-claim");
  }
  if (!isPositiveIntMaxBytes(payload["maxBytes"])) {
    throw new GrantError("stripped-claim");
  }
  if (typeof payload["jti"] !== "string" || payload["jti"].length === 0) {
    throw new GrantError("stripped-claim");
  }
  // Local claim gate: exp must be a finite number (wrong-typed → stripped-claim)
  if (typeof payload["exp"] !== "number" || !Number.isFinite(payload["exp"])) {
    throw new GrantError("stripped-claim");
  }

  const claims: GrantClaims = {
    tenant: payload["tenant"],
    principal: typeof payload["principal"] === "string" ? payload["principal"] : null,
    allowedTypes: payload["allowedTypes"],
    maxBytes: payload["maxBytes"],
    exp: payload["exp"],
    jti: payload["jti"],
  };

  if (claims.tenant !== ctx.tenant) throw new GrantError("wrong-tenant");
  if (claims.principal !== ctx.principal) throw new GrantError("wrong-principal");

  return claims;
}

// ── Constraint helpers (upload gate; pure) ──────────────────────────────────

/**
 * HTML `accept`-attribute semantics:
 * - exact well-formed `type/subtype` (RFC MIME TOKEN grammar on both sides)
 * - `type/*` where type is a valid MIME token — matches declared type's token
 * - `.ext` extension match against optional filename
 *
 * Declared content type must be well-formed `type/subtype` for mime entries
 * (bare `image`, `image/\tbogus`, params never match). Malformed accept entries
 * never over-admit. Clean-room — not imported from catalog.
 */
export function matchesAccept(
  contentType: string,
  allowedTypes: readonly string[],
  filename?: string,
): boolean {
  if (allowedTypes.length === 0) return false;
  // Do NOT trim the client-declared type: leading/trailing whitespace/tabs keep it
  // malformed, and MIME_TOKEN_RE (via isWellFormedMime) then rejects it — so
  // `" image/png "` / `"image/png\t"` never over-admit under `image/*`. Lowercasing
  // is legitimate (MIME types are case-insensitive); only the trim was the leak.
  const mime = contentType.toLowerCase();
  const name = (filename ?? "").toLowerCase();

  return allowedTypes.some((raw) => {
    const t = raw.trim().toLowerCase();
    if (t.length === 0) return false;
    if (t.charAt(0) === ".") {
      return name.length > 0 && name.endsWith(t);
    }
    // Strict type/* — valid type token only (image/private/* does NOT match)
    if (isTypeWildcard(t)) {
      if (!isWellFormedMime(mime)) return false;
      const acceptType = t.slice(0, -2);
      const declaredType = mime.slice(0, mime.indexOf("/"));
      return declaredType === acceptType;
    }
    // Exact type/subtype only when both sides well-formed tokens
    if (isWellFormedMime(t)) {
      return isWellFormedMime(mime) && mime === t;
    }
    // Malformed accept entry — never matches
    return false;
  });
}

/** Refuse when declared/upload content-type is outside the grant's allowedTypes. */
export function assertGrantAllowsType(
  claims: Pick<GrantClaims, "allowedTypes">,
  contentType: string,
  filename?: string,
): void {
  if (!matchesAccept(contentType, claims.allowedTypes, filename)) {
    throw new GrantError("disallowed-type");
  }
}

/** Refuse when body size exceeds grant maxBytes. */
export function assertGrantAllowsSize(
  claims: Pick<GrantClaims, "maxBytes">,
  sizeBytes: number,
): void {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0 || sizeBytes > claims.maxBytes) {
    throw new GrantError("over-max");
  }
}
