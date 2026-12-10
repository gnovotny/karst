/**
 * storage-grant — one-time jti, expiry, constraint + signature + alg-pinning.
 * Fixtures: test/storage/fixtures/grant-tokens.ts
 */
import { generateKeyRow, type JwkRow } from "../../src/storage/signing-key.js";
import { exportJWK, generateKeyPair, importJWK, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import {
  assertGrantAllowsSize,
  assertGrantAllowsType,
  GrantError,
  matchesAccept,
  mintGrant,
  mintGrantLatest,
  verifyGrant,
  type GrantClaims,
} from "../../src/storage/grant.js";
import {
  CANONICAL_CLAIMS,
  EXPIRED_EXP,
  FIXTURE_NOW_UNIX,
  TEST_GRANT_JWK,
  TEST_HS256_CONFUSION_KEY,
  VALID_EXP,
  buildClaims,
  stripClaims,
} from "./fixtures/grant-tokens.js";

// ── Test key material (raw JWK → CryptoKey + synthetic JwkRow for verify) ───

const NOW_SEC = FIXTURE_NOW_UNIX;
const NOW_MS = NOW_SEC * 1000;

async function testSigningKey() {
  const key = await importJWK(
    {
      kty: TEST_GRANT_JWK.kty,
      crv: TEST_GRANT_JWK.crv,
      x: TEST_GRANT_JWK.x,
      y: TEST_GRANT_JWK.y,
      d: TEST_GRANT_JWK.d,
    },
    TEST_GRANT_JWK.alg,
  );
  return {
    kid: TEST_GRANT_JWK.kid,
    alg: TEST_GRANT_JWK.alg,
    key,
  } as const;
}

/** Public-only JwkRow so verifyGrant → importPublicKey works offline. */
function testKeyRow(overrides: Partial<JwkRow> = {}): JwkRow {
  return {
    id: TEST_GRANT_JWK.kid,
    alg: TEST_GRANT_JWK.alg,
    publicKey: JSON.stringify({
      kty: TEST_GRANT_JWK.kty,
      crv: TEST_GRANT_JWK.crv,
      x: TEST_GRANT_JWK.x,
      y: TEST_GRANT_JWK.y,
    }),
    privateKey: "unused-for-verify",
    createdAt: 0,
    expiresAt: null,
    ...overrides,
  };
}

const DEFAULT_CTX = {
  tenant: CANONICAL_CLAIMS.tenant,
  principal: CANONICAL_CLAIMS.principal,
  nowMs: NOW_MS,
} as const;

async function mint(claims: GrantClaims, nowSec = NOW_SEC): Promise<string> {
  const signing = await testSigningKey();
  return mintGrant(claims, signing, nowSec);
}

/** Sign partial/stripped claim bodies (no setExpirationTime when exp stripped). */
async function mintPartial(
  partial: Partial<GrantClaims>,
  opts: { omitExp?: boolean } = {},
): Promise<string> {
  const signing = await testSigningKey();
  const body: Record<string, unknown> = { ...partial };
  for (const k of Object.keys(body)) {
    if (body[k] === undefined) delete body[k];
  }
  let builder = new SignJWT(body)
    .setProtectedHeader({
      alg: signing.alg,
      kid: signing.kid,
    })
    .setIssuedAt(NOW_SEC);
  if (!opts.omitExp && typeof partial.exp === "number") {
    builder = builder.setExpirationTime(partial.exp);
  } else if (!opts.omitExp && partial.exp === undefined) {
    // stripped exp: do not set exp claim
  } else if (!opts.omitExp) {
    builder = builder.setExpirationTime(VALID_EXP);
  }
  return builder.sign(signing.key);
}

describe("storage-grant", () => {
  describe("valid grant accept", () => {
    it("accepts a valid private grant within exp with full claims", async () => {
      const tok = await mint(CANONICAL_CLAIMS);
      const claims = await verifyGrant(tok, [testKeyRow()], DEFAULT_CTX);
      expect(claims).toEqual(CANONICAL_CLAIMS);
    });

    it("pins alg from the kid'd JWK row on verify (ES256)", async () => {
      const tok = await mint(CANONICAL_CLAIMS);
      const header = JSON.parse(Buffer.from(tok.split(".")[0]!, "base64url").toString()) as {
        alg: string;
        kid: string;
      };
      expect(header.alg).toBe("ES256");
      expect(header.kid).toBe(TEST_GRANT_JWK.kid);
      await expect(verifyGrant(tok, [testKeyRow()], DEFAULT_CTX)).resolves.toMatchObject({
        jti: CANONICAL_CLAIMS.jti,
      });
    });
  });

  describe("expiry", () => {
    it("rejects expired exp in the past", async () => {
      const claims = buildClaims({ exp: EXPIRED_EXP, jti: "jti-expired-0003" });
      const tok = await mint(claims, EXPIRED_EXP - 60);
      await expect(
        verifyGrant(tok, [testKeyRow()], { ...DEFAULT_CTX, nowMs: NOW_MS }),
      ).rejects.toMatchObject({ reason: "expired" });
    });

    it("rejects at the exact exp boundary (exp === now is not valid)", async () => {
      const claims = buildClaims({ exp: NOW_SEC, jti: "jti-exp-boundary" });
      const tok = await mint(claims, NOW_SEC - 60);
      await expect(
        verifyGrant(tok, [testKeyRow()], {
          ...DEFAULT_CTX,
          nowMs: NOW_SEC * 1000,
        }),
      ).rejects.toMatchObject({ reason: "expired" });
    });

    it("rejects nowMs NaN (invalid clock) even with an expired token", async () => {
      const claims = buildClaims({ exp: EXPIRED_EXP, jti: "jti-bad-clock-nan" });
      const tok = await mint(claims, EXPIRED_EXP - 60);
      await expect(
        verifyGrant(tok, [testKeyRow()], { ...DEFAULT_CTX, nowMs: NaN }),
      ).rejects.toMatchObject({ reason: "bad-clock" });
    });

    it("rejects nowMs Infinity (invalid clock)", async () => {
      const claims = buildClaims({
        exp: EXPIRED_EXP,
        jti: "jti-bad-clock-inf",
      });
      const tok = await mint(claims, EXPIRED_EXP - 60);
      await expect(
        verifyGrant(tok, [testKeyRow()], {
          ...DEFAULT_CTX,
          nowMs: Number.POSITIVE_INFINITY,
        }),
      ).rejects.toMatchObject({ reason: "bad-clock" });
    });

    it("I1 fix wave 2: rejects nowMs 1e16 (finite but outside Date range) with expired token", async () => {
      // Number.isFinite(1e16) is true, but new Date(1e16) is Invalid Date
      // (JS Date range ±8.64e15 ms) → jose NaN epoch would skip expiry.
      const claims = buildClaims({
        exp: EXPIRED_EXP,
        jti: "jti-bad-clock-1e16",
      });
      const tok = await mint(claims, EXPIRED_EXP - 60);
      await expect(
        verifyGrant(tok, [testKeyRow()], {
          ...DEFAULT_CTX,
          nowMs: 1e16,
        }),
      ).rejects.toMatchObject({ reason: "bad-clock" });
    });

    it("mintGrantLatest rejects out-of-range nowMs", async () => {
      const SECRET = "storage-test-secret-32chars-min!!";
      const row = await generateKeyRow("ES256", SECRET, NOW_MS, null);
      await expect(mintGrantLatest(CANONICAL_CLAIMS, [row], SECRET, 1e16)).rejects.toMatchObject({
        reason: "bad-clock",
      });
    });
  });

  describe("signature + forged tokens", () => {
    it("rejects forged signature — payload tampered after sign", async () => {
      const tok = await mint(buildClaims({ jti: "jti-forged-0004", maxBytes: 64 }));
      const parts = tok.split(".");
      const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString()) as Record<
        string,
        unknown
      >;
      payload["maxBytes"] = 999_999;
      parts[1] = Buffer.from(JSON.stringify(payload)).toString("base64url");
      const forged = parts.join(".");
      await expect(verifyGrant(forged, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "signature",
      });
    });

    it("rejects a token signed by an unknown kid", async () => {
      const tok = await mint(CANONICAL_CLAIMS);
      await expect(
        verifyGrant(tok, [testKeyRow({ id: "other-kid" })], DEFAULT_CTX),
      ).rejects.toMatchObject({ reason: "unknown-kid" });
    });

    it("rejects a token with a malformed JWT envelope", async () => {
      await expect(verifyGrant("not-a-jwt", [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "unparseable",
      });
      await expect(verifyGrant("a.b", [testKeyRow()], DEFAULT_CTX)).rejects.toBeInstanceOf(
        GrantError,
      );
    });
  });

  describe("stripped claims", () => {
    it("rejects stripped claim — missing jti", async () => {
      const partial = stripClaims(CANONICAL_CLAIMS, ["jti"]);
      const tok = await mintPartial(partial as Partial<GrantClaims>);
      await expect(verifyGrant(tok, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "stripped-claim",
      });
    });

    it("rejects stripped claim — missing allowedTypes", async () => {
      const partial = stripClaims(buildClaims({ jti: "jti-strip-types-0005" }), ["allowedTypes"]);
      const tok = await mintPartial(partial as Partial<GrantClaims>);
      await expect(verifyGrant(tok, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "stripped-claim",
      });
    });

    it("rejects stripped claim — missing maxBytes", async () => {
      const partial = stripClaims(buildClaims({ jti: "jti-strip-max-0006" }), ["maxBytes"]);
      const tok = await mintPartial(partial as Partial<GrantClaims>);
      await expect(verifyGrant(tok, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "stripped-claim",
      });
    });

    it("rejects stripped claim — missing tenant", async () => {
      const partial = stripClaims(buildClaims({ jti: "jti-strip-tenant-0014" }), ["tenant"]);
      const tok = await mintPartial(partial as Partial<GrantClaims>);
      await expect(verifyGrant(tok, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "stripped-claim",
      });
    });

    it("rejects stripped claim — missing principal", async () => {
      const partial = stripClaims(buildClaims({ jti: "jti-strip-principal-0015" }), ["principal"]);
      const tok = await mintPartial(partial as Partial<GrantClaims>);
      await expect(verifyGrant(tok, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "stripped-claim",
      });
    });

    it("rejects stripped claim — missing exp", async () => {
      const partial = stripClaims(buildClaims({ jti: "jti-strip-exp-0016" }), ["exp"]);
      const tok = await mintPartial(partial as Partial<GrantClaims>, {
        omitExp: true,
      });
      await expect(verifyGrant(tok, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "stripped-claim",
      });
    });

    it("Minor wave 2: wrong-typed exp refuses fail-closed (jose/signature, not unverified payload)", async () => {
      const signing = await testSigningKey();
      // Put exp as a string in the payload; do not use setExpirationTime.
      // Do not classify from UNVERIFIED payload — jose failure →
      // signature (still refuse). Authenticated wrong-typed exp would hit
      // the local claim gate as stripped-claim after a successful verify.
      const tok = await new SignJWT({
        tenant: CANONICAL_CLAIMS.tenant,
        principal: CANONICAL_CLAIMS.principal,
        allowedTypes: [...CANONICAL_CLAIMS.allowedTypes],
        maxBytes: CANONICAL_CLAIMS.maxBytes,
        jti: "jti-wrong-typed-exp",
        exp: "1782867600" as unknown as number,
      })
        .setProtectedHeader({ alg: signing.alg, kid: signing.kid })
        .setIssuedAt(NOW_SEC)
        .sign(signing.key);
      await expect(verifyGrant(tok, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "signature",
      });
    });

    it("Minor: empty tenant/principal strings are stripped-claim", async () => {
      const emptyTenant = await mintPartial({
        ...CANONICAL_CLAIMS,
        tenant: "",
        jti: "jti-empty-tenant",
      });
      await expect(verifyGrant(emptyTenant, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "stripped-claim",
      });

      const emptyPrincipal = await mintPartial({
        ...CANONICAL_CLAIMS,
        principal: "",
        jti: "jti-empty-principal",
      });
      await expect(verifyGrant(emptyPrincipal, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "stripped-claim",
      });
    });

    it("Minor: empty type strings and non-positive maxBytes are stripped-claim", async () => {
      const emptyType = await mintPartial({
        ...CANONICAL_CLAIMS,
        allowedTypes: [""],
        jti: "jti-empty-type",
      });
      await expect(verifyGrant(emptyType, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "stripped-claim",
      });

      const zeroMax = await mintPartial({
        ...CANONICAL_CLAIMS,
        maxBytes: 0,
        jti: "jti-zero-max",
      });
      await expect(verifyGrant(zeroMax, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "stripped-claim",
      });

      const negMax = await mintPartial({
        ...CANONICAL_CLAIMS,
        maxBytes: -1,
        jti: "jti-neg-max",
      });
      await expect(verifyGrant(negMax, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "stripped-claim",
      });

      const floatMax = await mintPartial({
        ...CANONICAL_CLAIMS,
        maxBytes: 1.5,
        jti: "jti-float-max",
      });
      await expect(verifyGrant(floatMax, [testKeyRow()], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "stripped-claim",
      });
    });
  });

  describe("alg pinning / alg confusion", () => {
    it("rejects alg-swapped to none (alg:none / unsecured JWT)", async () => {
      const header = Buffer.from(JSON.stringify({ alg: "none", kid: TEST_GRANT_JWK.kid })).toString(
        "base64url",
      );
      const body = Buffer.from(
        JSON.stringify({
          ...CANONICAL_CLAIMS,
          jti: "jti-alg-none-0007",
          iat: NOW_SEC,
          exp: VALID_EXP,
        }),
      ).toString("base64url");
      const tok = `${header}.${body}.`;
      await expect(verifyGrant(tok, [testKeyRow()], DEFAULT_CTX)).rejects.toBeInstanceOf(
        GrantError,
      );
    });

    it("rejects alg-swapped to HS256 where asymmetric ES256 key is expected (alg-confusion)", async () => {
      const tok = await new SignJWT({
        tenant: CANONICAL_CLAIMS.tenant,
        principal: CANONICAL_CLAIMS.principal,
        allowedTypes: [...CANONICAL_CLAIMS.allowedTypes],
        maxBytes: CANONICAL_CLAIMS.maxBytes,
        jti: "jti-alg-hs256-0008",
      })
        .setProtectedHeader({
          alg: "HS256",
          kid: TEST_GRANT_JWK.kid,
        })
        .setIssuedAt(NOW_SEC)
        .setExpirationTime(VALID_EXP)
        .sign(TEST_HS256_CONFUSION_KEY);

      await expect(verifyGrant(tok, [testKeyRow()], DEFAULT_CTX)).rejects.toBeInstanceOf(
        GrantError,
      );
    });

    it("I6: rejects alg mismatch at jwtVerify pin (importPublicKey succeeds; algorithms pin refuses)", async () => {
      // Token header alg=ES256 (valid ES256 signature). Row pins EdDSA with a
      // real Ed25519 public JWK so importPublicKey ACCEPTS — then jwtVerify
      // algorithms:[EdDSA] is what rejects (not key-import failure).
      const tok = await mint(CANONICAL_CLAIMS);
      const { publicKey } = await generateKeyPair("EdDSA", {
        crv: "Ed25519",
        extractable: true,
      });
      const pubJwk = await exportJWK(publicKey);
      const edRow = testKeyRow({
        alg: "EdDSA",
        publicKey: JSON.stringify({
          kty: "OKP",
          crv: "Ed25519",
          x: pubJwk.x,
        }),
      });
      // importPublicKey must succeed for this row (proves we reach jwtVerify)
      const { importPublicKey } = await import("../../src/storage/signing-key.js");
      await expect(importPublicKey(edRow)).resolves.toBeTruthy();

      await expect(verifyGrant(tok, [edRow], DEFAULT_CTX)).rejects.toMatchObject({
        reason: "bad-alg",
      });
    });
  });

  describe("typed lookup-failed for hook exceptions", () => {
    it("throwing keyLookup → typed GrantError lookup-failed, no raw message", async () => {
      const tok = await mint(CANONICAL_CLAIMS);
      const rawMsg = "ECONNREFUSED postgres://secret@db/storage";
      await expect(
        verifyGrant(
          tok,
          async () => {
            throw new Error(rawMsg);
          },
          DEFAULT_CTX,
        ),
      ).rejects.toMatchObject({
        name: "GrantError",
        reason: "lookup-failed",
        message: "grant verification failed",
      });
      try {
        await verifyGrant(
          tok,
          async () => {
            throw new Error(rawMsg);
          },
          DEFAULT_CTX,
        );
      } catch (e) {
        expect(String(e)).not.toContain("postgres");
        expect(String(e)).not.toContain("ECONNREFUSED");
        expect((e as Error).message).toBe("grant verification failed");
      }
    });

    it("I5 fix wave 2: keyLookup that throws GrantError('signature') normalizes to lookup-failed", async () => {
      // Hooks are infra — any exception including GrantError must become
      // lookup-failed (no reason/message pass-through).
      const tok = await mint(CANONICAL_CLAIMS);
      await expect(
        verifyGrant(
          tok,
          async () => {
            throw new GrantError("signature");
          },
          DEFAULT_CTX,
        ),
      ).rejects.toMatchObject({
        name: "GrantError",
        reason: "lookup-failed",
        message: "grant verification failed",
      });
    });
  });

  describe("mintGrantLatest via identity latestKey", () => {
    const SECRET = "storage-test-secret-32chars-min!!";

    it("mints with the latest live key and verifies", async () => {
      const row = await generateKeyRow("ES256", SECRET, NOW_MS, null);
      const tok = await mintGrantLatest(CANONICAL_CLAIMS, [row], SECRET, NOW_MS);
      const header = JSON.parse(Buffer.from(tok.split(".")[0]!, "base64url").toString()) as {
        kid: string;
        alg: string;
      };
      expect(header.kid).toBe(row.id);
      expect(header.alg).toBe("ES256");
      const claims = await verifyGrant(tok, [row], DEFAULT_CTX);
      expect(claims.jti).toBe(CANONICAL_CLAIMS.jti);
    });

    it("refuses when latest key is expired / none live", async () => {
      const dead = await generateKeyRow("ES256", SECRET, NOW_MS - 10_000, NOW_MS - 1);
      await expect(mintGrantLatest(CANONICAL_CLAIMS, [dead], SECRET, NOW_MS)).rejects.toMatchObject(
        { reason: "lookup-failed" },
      );
    });
  });

  describe("constraint enforcement", () => {
    it("rejects wrong tenant — claims.tenant ≠ request tenant", async () => {
      const claims = buildClaims({
        tenant: "tenant-b",
        jti: "jti-wrong-tenant-0009",
      });
      const tok = await mint(claims);
      await expect(
        verifyGrant(tok, [testKeyRow()], {
          ...DEFAULT_CTX,
          tenant: "tenant-a",
        }),
      ).rejects.toMatchObject({ reason: "wrong-tenant" });
    });

    it("rejects wrong principal — claims.principal ≠ session principal", async () => {
      const claims = buildClaims({
        principal: "user:mallory",
        jti: "jti-wrong-principal-0010",
      });
      const tok = await mint(claims);
      await expect(
        verifyGrant(tok, [testKeyRow()], {
          ...DEFAULT_CTX,
          principal: "user:alice",
        }),
      ).rejects.toMatchObject({ reason: "wrong-principal" });
    });

    it("rejects upload content-type outside allowedTypes", () => {
      const claims = buildClaims({
        allowedTypes: ["image/png"],
        jti: "jti-disallow-type-0011",
      });
      expect(() => assertGrantAllowsType(claims, "application/pdf")).toThrow(GrantError);
      try {
        assertGrantAllowsType(claims, "application/pdf");
      } catch (e) {
        expect(e).toMatchObject({ reason: "disallowed-type" });
      }
      expect(() => assertGrantAllowsType(claims, "image/png")).not.toThrow();
    });

    it("rejects upload body that exceeds maxBytes constraint", () => {
      const claims = buildClaims({ maxBytes: 16, jti: "jti-over-max-0012" });
      expect(() => assertGrantAllowsSize(claims, 17)).toThrow(GrantError);
      try {
        assertGrantAllowsSize(claims, 17);
      } catch (e) {
        expect(e).toMatchObject({ reason: "over-max" });
      }
      expect(() => assertGrantAllowsSize(claims, 16)).not.toThrow();
    });

    it("allowedTypes uses HTML accept semantics: type/subtype, type/*, .ext", () => {
      expect(matchesAccept("image/png", ["image/png"])).toBe(true);
      expect(matchesAccept("image/png", ["image/*"])).toBe(true);
      expect(matchesAccept("image/png", [".png"], "photo.png")).toBe(true);
      expect(matchesAccept("image/png", [".png"], "photo.jpg")).toBe(false);
      expect(matchesAccept("application/pdf", ["image/*"])).toBe(false);
      expect(matchesAccept("text/html", ["image/*"])).toBe(false);
      expect(matchesAccept("image", ["image/*"])).toBe(false);
      expect(matchesAccept("image/png", ["image"])).toBe(false);
    });

    it("allowedTypes image/* admits image/png and rejects text/html (HTML accept wildcard)", () => {
      const claims = buildClaims({
        allowedTypes: ["image/*"],
        jti: "jti-wildcard-png-0018",
      });
      expect(() => assertGrantAllowsType(claims, "image/png")).not.toThrow();
      expect(() => assertGrantAllowsType(claims, "image/jpeg")).not.toThrow();
      expect(() => assertGrantAllowsType(claims, "text/html")).toThrow(GrantError);
    });

    it("image/private/* does not over-admit image/png", () => {
      expect(matchesAccept("image/png", ["image/private/*"])).toBe(false);
      expect(matchesAccept("image/private/x", ["image/private/*"])).toBe(false);
    });

    it("malformed accept entries never over-admit", () => {
      expect(matchesAccept("image/png", ["*/*"])).toBe(false);
      expect(matchesAccept("image/png", ["image/png/extra"])).toBe(false);
      expect(matchesAccept("image/png", [""])).toBe(false);
    });

    it("whitespace-padded declared type is NOT trim-repaired", () => {
      // Client-declared type is not trimmed — surrounding whitespace/tabs keep it
      // malformed, so it never over-admits under image/* or an exact match.
      expect(matchesAccept(" image/png ", ["image/*"])).toBe(false);
      expect(matchesAccept("image/png\t", ["image/*"])).toBe(false);
      expect(matchesAccept(" image/png", ["image/png"])).toBe(false);
      expect(matchesAccept("image/png ", ["image/png"])).toBe(false);
      // sanity: the clean value still admits
      expect(matchesAccept("image/png", ["image/*"])).toBe(true);
    });

    it("I4 fix wave 2: image/* rejects malformed MIME tokens (tab, params, empty subtype)", () => {
      // Strict RFC token grammar — type/subtype must match token chars only
      expect(matchesAccept("image/\tbogus", ["image/*"])).toBe(false);
      expect(matchesAccept("image/png;charset=utf-8", ["image/*"])).toBe(false);
      expect(matchesAccept("image/ png", ["image/*"])).toBe(false);
      expect(matchesAccept("image/", ["image/*"])).toBe(false);
      expect(matchesAccept("/png", ["image/*"])).toBe(false);
      // Legit image/png still admitted under image/*
      expect(matchesAccept("image/png", ["image/*"])).toBe(true);
      expect(() =>
        assertGrantAllowsType(buildClaims({ allowedTypes: ["image/*"] }), "image/png"),
      ).not.toThrow();
      expect(() =>
        assertGrantAllowsType(buildClaims({ allowedTypes: ["image/*"] }), "image/\tbogus"),
      ).toThrow(GrantError);
    });
  });
});
