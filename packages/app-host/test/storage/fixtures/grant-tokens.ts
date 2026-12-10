/** Grant-token claims and a fixed test JWK. This module only authors claims. */

/** Wire claim shape bound into the one-time upload grant. */
export type GrantClaims = {
  readonly tenant: string;
  readonly principal: string;
  readonly allowedTypes: readonly string[];
  readonly maxBytes: number;
  /** Unix seconds; past ⇒ expired. */
  readonly exp: number;
  /** One-time burn id; ledger-recorded in karst.storage_grant_jti. */
  readonly jti: string;
};

// ── Fixed clock anchors (deterministic; not Date.now) ───────────────────────

/** "Now" for descriptor math — 2026-07-01T00:00:00Z. */
export const FIXTURE_NOW_UNIX = 1_782_864_000;

/** Valid grants expire one hour after FIXTURE_NOW_UNIX. */
export const VALID_EXP = FIXTURE_NOW_UNIX + 3600;

/** Expired grants expired one hour before FIXTURE_NOW_UNIX. */
export const EXPIRED_EXP = FIXTURE_NOW_UNIX - 3600;

// ── Canonical happy-path claim fields ───────────────────────────────────────

export const CANONICAL_CLAIMS: GrantClaims = {
  tenant: "tenant-a",
  principal: "user:alice",
  allowedTypes: ["image/png", "image/jpeg", "application/pdf"],
  maxBytes: 1_048_576,
  exp: VALID_EXP,
  jti: "jti-valid-0001",
};

// ── Test JWK (EC P-256) — clean-room fixed keypair for fixture signing ──────
// Public+private material is TEST-ONLY. Never reuse outside fixtures.
// Generated as a stable fixture; kid binds alg pin on verify (ES256).

export const TEST_GRANT_JWK = {
  kid: "storage-test-key-1",
  alg: "ES256" as const,
  // JWK EC P-256 — private key material for fixture signing only
  kty: "EC" as const,
  crv: "P-256" as const,
  x: "MKBCTNIcKUSDii11ySs3526iDZ8AiTo7Tu6KPAqv7D4",
  y: "4Etl6SRW2YiLUrN5vfvVHuhp7x8PxltmWWlbbM4IFyM",
  d: "870MB6gfuTJ4HtUnUvYMyJpr5eUZNP4Bk43bVdj3eAE",
} as const;

/**
 * Public JWK coordinates (base64url) — the material a faithful RS/ES→HS
 * alg-confusion attack uses as the HMAC secret (NOT an unrelated random key).
 * TEST-ONLY.
 */
export const TEST_GRANT_PUBLIC_XY = {
  x: TEST_GRANT_JWK.x,
  y: TEST_GRANT_JWK.y,
} as const;

/**
 * HS256 alg-confusion secret = raw public EC point bytes (x || y).
 * Classic attack: sign HS256 using the verifier's public key material as the
 * symmetric secret, defeating a verifier that trusts the token's `alg` header.
 * Must be rejected when the kid row pins ES256. TEST-ONLY — never use in prod.
 */
export const TEST_HS256_CONFUSION_KEY: Uint8Array = (() => {
  const x = Buffer.from(TEST_GRANT_JWK.x, "base64url");
  const y = Buffer.from(TEST_GRANT_JWK.y, "base64url");
  const out = new Uint8Array(x.length + y.length);
  out.set(x, 0);
  out.set(y, x.length);
  return out;
})();

// ── Claim builders (objects only — no jose SignJWT here) ────────────────────

export function buildClaims(overrides: Partial<GrantClaims> = {}): GrantClaims {
  return { ...CANONICAL_CLAIMS, ...overrides };
}

/** Strip named claim keys for stripped-claim adversarial descriptors. */
export function stripClaims(
  base: GrantClaims,
  keys: readonly (keyof GrantClaims)[],
): Partial<GrantClaims> {
  const out: Partial<GrantClaims> = { ...base };
  for (const k of keys) delete out[k];
  return out;
}
