import { describe, expect, it } from "vitest";
import { importJWK, jwtVerify, SignJWT } from "jose";
import {
  generateKeyRow,
  importPrivateKey,
  latestKey,
  MemorySigningKeyStore,
  openPrivateKey,
  sealPrivateKey,
} from "../../src/storage/signing-key.js";

const secret = "test-master-secret-do-not-use-in-prod";

describe("the signing key", () => {
  it("mints a key whose private half is sealed and whose public half has no private member", async () => {
    const row = await generateKeyRow("EdDSA", secret, 1_000, null);
    expect(row.privateKey).toMatch(/^\$trl\$1\$/);
    const pub = JSON.parse(row.publicKey);
    expect(pub).toMatchObject({ kty: "OKP", crv: "Ed25519" });
    expect(pub.d).toBeUndefined();
  });

  it("a minted key signs, and its public half verifies", async () => {
    const row = await generateKeyRow("EdDSA", secret, 1_000, null);
    const jwt = await new SignJWT({ hi: "there" })
      .setProtectedHeader({ alg: "EdDSA", kid: row.id })
      .sign(await importPrivateKey(row, secret));
    const { payload } = await jwtVerify(jwt, await importJWK(JSON.parse(row.publicKey), "EdDSA"));
    expect(payload.hi).toBe("there");
  });

  it("the wrong secret cannot import the private half", async () => {
    const row = await generateKeyRow("EdDSA", secret, 1_000, null);
    expect(() => importPrivateKey(row, "another-secret")).toThrow();
  });

  it("ES256 mints a P-256 key", async () => {
    const row = await generateKeyRow("ES256", secret, 1_000, null);
    expect(JSON.parse(row.publicKey).crv).toBe("P-256");
  });

  it("latestKey takes the newest unexpired key, and none when all have expired", async () => {
    const older = await generateKeyRow("EdDSA", secret, 100, null);
    const newer = await generateKeyRow("EdDSA", secret, 200, null);
    expect(latestKey([older, newer], 300)?.id).toBe(newer.id);
    const expired = await generateKeyRow("EdDSA", secret, 300, 400);
    expect(latestKey([older, expired], 500)?.id).toBe(older.id);
    expect(latestKey([expired], 500)).toBeNull();
  });
});

describe("the private key envelope", () => {
  it("round-trips, with a new nonce each time", () => {
    const first = sealPrivateKey(secret, "x");
    const second = sealPrivateKey(secret, "x");
    expect(first).not.toBe(second);
    expect(openPrivateKey(secret, first)).toBe("x");
    expect(openPrivateKey(secret, second)).toBe("x");
  });

  it("refuses the wrong secret, a changed ciphertext and an unknown version", () => {
    const sealed = sealPrivateKey(secret, "hello");
    expect(() => openPrivateKey("wrong-secret", sealed)).toThrow();
    expect(() =>
      openPrivateKey(secret, sealed.slice(0, -2) + (sealed.endsWith("00") ? "11" : "00")),
    ).toThrow();
    expect(() => openPrivateKey(secret, sealed.replace("$trl$1$", "$trl$2$"))).toThrow(/version/);
  });

  it("opens a fixed envelope, so the format of stored keys cannot drift unnoticed", () => {
    const sealed =
      "$trl$1$000102030405060708090a0b0c0d0e0f1011121314151617" +
      "024d9b24b71ca5d8a1f1eb4a15ef101e3ee579b609926f05c57ad8b30e16ee78b72d2dc7ded92734116653775b4f31daa3ec8" +
      "4298ecb620d48a92a1d5fb21a5bc523";
    expect(openPrivateKey(secret, sealed)).toBe(
      JSON.stringify({ kty: "OKP", crv: "Ed25519", d: "priv", x: "pub" }),
    );
  });
});

describe("the memory key store", () => {
  it("lists oldest first and leaves an id already present as it is", async () => {
    const store = new MemorySigningKeyStore();
    const newer = await generateKeyRow("EdDSA", secret, 200, null);
    const older = await generateKeyRow("EdDSA", secret, 100, null);
    await store.insertJwk(newer);
    await store.insertJwk(older);
    await store.insertJwk({ ...older, createdAt: 999 });
    expect(await store.allJwks()).toEqual([older, newer]);
  });
});
