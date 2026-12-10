// The signed identity the project gateway passes its host child. The gateway reads the session from
// the account store, which the child cannot reach, and states the result here: one compact JWS
// `{sub, sid, name, email, platformRole, roles, aud, iat, exp}`, signed with Ed25519 under a key that lives only in the service process
// and is generated per opening. The child verifies with the public half from its launch payload.
import {
  ed25519Generate,
  ed25519PublicKey,
  ed25519Sign,
  ed25519Verify,
  formatEd25519Key,
  parseEd25519Key,
} from "@karst/crypto";

/** Seconds. Long enough for one forwarded request to reach the child and no longer. */
export const USER_ASSERTION_LIFETIME_SEC = 30;

/** Only this exact header verifies, so `alg: none` and every other algorithm fail before the key. */
const ASSERTION_HEADER_SEGMENT = Buffer.from('{"alg":"EdDSA","typ":"karst-user"}').toString(
  "base64url",
);

export interface UserAssertionClaims {
  /** The account id. */
  readonly sub: string;
  /** The session id. */
  readonly sid: string;
  /** The account's name as stored at creation; empty when created with none. */
  readonly name: string;
  /** The account's address. */
  readonly email: string;
  /** Raw, as stored: an admin is not also stated as an author. */
  readonly platformRole: "author" | "admin" | null;
  /** The account's app roles. */
  readonly roles: readonly string[];
}

/** What the launch payload carries. */
export interface UserAssertionVerification {
  /** The raw public key, `ed25519:<base64url>`. */
  readonly publicKey: string;
  /** The project instance id. */
  readonly audience: string;
}

export interface UserAssertionSigner {
  readonly verification: UserAssertionVerification;
  mint(claims: UserAssertionClaims, nowMs: number): string;
}

/**
 * The key material a signer is built from: plain data, so the side that generates it can hand it to
 * another side, which builds its own signer. The public half is derived, never carried, so it always
 * matches the seed. Held in memory only; never logged, written or sent over HTTP.
 */
export interface UserAssertionKey {
  /** The 32-byte RFC 8032 seed. */
  readonly secretKey: Uint8Array;
  /** The project instance id. */
  readonly audience: string;
}

export type UserAssertionVerifier = (token: string, nowMs: number) => UserAssertionClaims | null;

const REDACTED_KEY = "[user assertion key]";

/**
 * Generates the key of one opening of the service. Called only with auth enabled. The seed is
 * copied into its own 32-byte buffer, so a structured clone carries those bytes and nothing
 * beside them. `JSON.stringify` and `util.inspect` print the key redacted; both methods are
 * non-enumerable, so a clone drops them and its receiver builds a signer and drops the clone.
 */
export function createUserAssertionKey(audience: string): UserAssertionKey {
  const key = { secretKey: Uint8Array.from(ed25519Generate().secretKey), audience };
  for (const name of ["toJSON", Symbol.for("nodejs.util.inspect.custom")])
    Object.defineProperty(key, name, { value: () => REDACTED_KEY, enumerable: false });
  return Object.freeze(key);
}

/**
 * A signer over `key`. It keeps its own copy of the seed, so a later change to `key.secretKey`
 * cannot reach it. Signers built from one key mint identical tokens (Ed25519 is deterministic).
 */
export function userAssertionSignerFromKey(key: UserAssertionKey): UserAssertionSigner {
  const secretKey = Uint8Array.from(key.secretKey);
  const { audience } = key;
  const verification: UserAssertionVerification = Object.freeze({
    publicKey: formatEd25519Key(ed25519PublicKey(secretKey)),
    audience,
  });
  return Object.freeze({
    verification,
    mint(
      { sub, sid, name, email, platformRole, roles }: UserAssertionClaims,
      nowMs: number,
    ): string {
      const iat = Math.floor(nowMs / 1000);
      const payload = Buffer.from(
        JSON.stringify({
          sub,
          sid,
          name,
          email,
          platformRole,
          roles,
          aud: audience,
          iat,
          exp: iat + USER_ASSERTION_LIFETIME_SEC,
        }),
      ).toString("base64url");
      const signed = `${ASSERTION_HEADER_SEGMENT}.${payload}`;
      const signature = Buffer.from(ed25519Sign(secretKey, Buffer.from(signed))).toString(
        "base64url",
      );
      return `${signed}.${signature}`;
    },
  });
}

/** A signer over a fresh key. */
export function createUserAssertionSigner(audience: string): UserAssertionSigner {
  return userAssertionSignerFromKey(createUserAssertionKey(audience));
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * Parses the key once, for the child's lifetime. The verifier answers null for every failure: the
 * caller's one refusal (KST_USER_ASSERTION_INVALID) names none of them. Liveness is the gateway's: it reads the session
 * on every request, so the child checks the signature, the audience and the time, and nothing else.
 * Roles are a claim's, so they are as fresh as that read and exist nowhere else in the child.
 */
export function createUserAssertionVerifier({
  publicKey,
  audience,
}: UserAssertionVerification): UserAssertionVerifier {
  const key = parseEd25519Key(publicKey);
  return (token, nowMs) => {
    const segments = token.split(".");
    if (segments.length !== 3 || segments[0] !== ASSERTION_HEADER_SEGMENT) return null;
    const [header, payload, signature] = segments as [string, string, string];
    const signed = Buffer.from(`${header}.${payload}`);
    if (!ed25519Verify(key, signed, Buffer.from(signature, "base64url"))) return null;
    let claims: unknown;
    try {
      claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    if (typeof claims !== "object" || claims === null) return null;
    const { sub, sid, name, email, platformRole, roles, aud, iat, exp } = claims as Record<
      string,
      unknown
    >;
    const nowSec = Math.floor(nowMs / 1000);
    if (
      !nonEmptyString(sub) ||
      !nonEmptyString(sid) ||
      typeof name !== "string" ||
      !nonEmptyString(email) ||
      (platformRole !== "author" && platformRole !== "admin" && platformRole !== null) ||
      !Array.isArray(roles) ||
      !roles.every(nonEmptyString) ||
      aud !== audience ||
      typeof iat !== "number" ||
      typeof exp !== "number" ||
      iat > nowSec ||
      exp <= nowSec ||
      exp - iat > USER_ASSERTION_LIFETIME_SEC
    ) {
      return null;
    }
    return Object.freeze({ sub, sid, name, email, platformRole, roles: Object.freeze(roles) });
  };
}
