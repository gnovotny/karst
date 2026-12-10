import { inspect } from "node:util";
import { ed25519Generate, ed25519Sign, formatEd25519Key } from "@karst/crypto";
import { describe, expect, it } from "vitest";
import {
  createUserAssertionKey,
  createUserAssertionSigner,
  createUserAssertionVerifier,
  userAssertionSignerFromKey,
  USER_ASSERTION_LIFETIME_SEC,
} from "../src/user-assertion.js";

const NOW = 1_800_000_000_000;
const claims = {
  sub: "user-1",
  sid: "session-1",
  name: "User-1",
  email: "user-1@example.test",
  platformRole: null,
  roles: [],
};
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

describe("user assertion", () => {
  const signer = createUserAssertionSigner("project-a");
  const verify = createUserAssertionVerifier(signer.verification);

  it("round-trips the user and session", () => {
    expect(verify(signer.mint(claims, NOW), NOW)).toEqual(claims);
  });

  it("round-trips an empty name and a name past ASCII", () => {
    for (const name of ["", "Zoë 李"]) {
      expect(verify(signer.mint({ ...claims, name }, NOW), NOW)).toEqual({ ...claims, name });
    }
  });

  it("round-trips both platform roles, raw, and app roles", () => {
    for (const platformRole of ["author", "admin", null] as const) {
      const held = { ...claims, platformRole, roles: ["accountant", "staff"] };
      expect(verify(signer.mint(held, NOW), NOW)).toEqual(held);
    }
    const verified = verify(signer.mint({ ...claims, roles: ["staff"] }, NOW), NOW)!;
    expect(Object.isFrozen(verified.roles)).toBe(true);
  });

  it("signs alike on both sides of one key, crossed as cloned data", () => {
    // Authoring generates the key and serving receives a structured clone of it; each builds its
    // own signer, and one verifier accepts both sides' tokens.
    const key = createUserAssertionKey("project-a");
    const authoring = userAssertionSignerFromKey(key);
    const serving = userAssertionSignerFromKey(structuredClone(key));
    expect(serving.verification).toEqual(authoring.verification);
    const check = createUserAssertionVerifier(authoring.verification);
    const fromAuthoring = authoring.mint(claims, NOW);
    const fromServing = serving.mint(claims, NOW);
    expect(fromServing).toBe(fromAuthoring);
    expect(check(fromAuthoring, NOW)).toEqual(claims);
    expect(check(fromServing, NOW)).toEqual(claims);
    // Another key and another audience still fail the same verifier.
    const otherKey = userAssertionSignerFromKey(createUserAssertionKey("project-a"));
    expect(check(otherKey.mint(claims, NOW), NOW)).toBeNull();
    const otherAudience = userAssertionSignerFromKey({ ...key, audience: "project-b" });
    expect(check(otherAudience.mint(claims, NOW), NOW)).toBeNull();
    // A signer keeps its own copy of the seed.
    key.secretKey.fill(0);
    expect(authoring.mint(claims, NOW)).toBe(fromAuthoring);
  });

  it("never prints the seed, and a clone carries only its 32 bytes", () => {
    const key = createUserAssertionKey("project-a");
    const seed = Buffer.from(key.secretKey);
    const printed = [JSON.stringify(key), JSON.stringify({ key }), inspect(key), inspect({ key })];
    for (const text of printed) {
      expect(text).toContain("[user assertion key]");
      for (const encoding of ["hex", "base64", "base64url"] as const)
        expect(text).not.toContain(seed.toString(encoding));
      expect(text).not.toContain(String(key.secretKey[0]) + "," + String(key.secretKey[1]));
    }
    const cloned = structuredClone(key);
    expect(cloned.secretKey.buffer.byteLength).toBe(32);
    expect(Buffer.from(cloned.secretKey).equals(seed)).toBe(true);
    expect(Object.keys(cloned).sort()).toEqual(["audience", "secretKey"]);
  });

  it("refuses a signature from another key", () => {
    const other = createUserAssertionSigner("project-a");
    expect(verify(other.mint(claims, NOW), NOW)).toBeNull();
  });

  it("refuses another project's assertion, key and audience alike", () => {
    const other = createUserAssertionSigner("project-b");
    expect(verify(other.mint(claims, NOW), NOW)).toBeNull();
    const sameKeyOtherAudience = createUserAssertionVerifier({
      ...signer.verification,
      audience: "project-b",
    });
    expect(sameKeyOtherAudience(signer.mint(claims, NOW), NOW)).toBeNull();
  });

  it("refuses at expiry and before its issue time", () => {
    const token = signer.mint(claims, NOW);
    const expiry = NOW + USER_ASSERTION_LIFETIME_SEC * 1000;
    expect(verify(token, expiry - 1000)).toEqual(claims);
    expect(verify(token, expiry)).toBeNull();
    expect(verify(token, NOW - 1000)).toBeNull();
  });

  it("refuses alg none with an empty or a copied signature", () => {
    const token = signer.mint(claims, NOW);
    const [, payload, signature] = token.split(".") as [string, string, string];
    const none = encode({ alg: "none" });
    expect(verify(`${none}.${payload}.`, NOW)).toBeNull();
    expect(verify(`${none}.${payload}.${signature}`, NOW)).toBeNull();
  });

  it("refuses a changed payload and malformed tokens", () => {
    const token = signer.mint(claims, NOW);
    const [header, , signature] = token.split(".") as [string, string, string];
    const forged = encode({ ...claims, sub: "user-2", aud: "project-a", iat: 0, exp: 9e9 });
    expect(verify(`${header}.${forged}.${signature}`, NOW)).toBeNull();
    const promoted = encode({
      ...claims,
      platformRole: "admin",
      roles: ["accountant"],
      aud: "project-a",
      iat: Math.floor(NOW / 1000),
      exp: Math.floor(NOW / 1000) + USER_ASSERTION_LIFETIME_SEC,
    });
    expect(verify(`${header}.${promoted}.${signature}`, NOW)).toBeNull();
    for (const bad of ["", "a", "a.b", "a.b.c", `${header}..`, `${token}.x`]) {
      expect(verify(bad, NOW)).toBeNull();
    }
  });

  it("refuses a validly signed assertion that outlives the bound or lacks a field", () => {
    // The checks past the signature, which only a holder of the private key can reach.
    const { publicKey, secretKey } = ed25519Generate();
    const check = createUserAssertionVerifier({
      publicKey: formatEd25519Key(publicKey),
      audience: "project-a",
    });
    const header = signer.mint(claims, NOW).split(".")[0]!;
    const token = (payload: unknown) => {
      const signed = `${header}.${encode(payload)}`;
      const signature = ed25519Sign(secretKey, Buffer.from(signed));
      return `${signed}.${Buffer.from(signature).toString("base64url")}`;
    };
    const iat = Math.floor(NOW / 1000);
    const valid = { ...claims, aud: "project-a", iat, exp: iat + USER_ASSERTION_LIFETIME_SEC };
    expect(check(token(valid), NOW)).toEqual(claims);
    expect(check(token({ ...valid, exp: iat + USER_ASSERTION_LIFETIME_SEC + 1 }), NOW)).toBeNull();
    expect(check(token({ ...valid, sub: "" }), NOW)).toBeNull();
    // A role claim is never defaulted: a key holder's token that omits it, or malforms it, states nothing.
    const { platformRole: _platformRole, roles: _roles, ...withoutRoles } = valid;
    expect(check(token({ ...withoutRoles, roles: [] }), NOW)).toBeNull();
    expect(check(token({ ...withoutRoles, platformRole: null }), NOW)).toBeNull();
    for (const platformRole of ["owner", "member", "", 1, ["admin"], {}])
      expect(check(token({ ...valid, platformRole }), NOW)).toBeNull();
    for (const roles of ["admin", null, [1], [""], [null], { 0: "admin", length: 1 }])
      expect(check(token({ ...valid, roles }), NOW)).toBeNull();
    expect(check(token({ ...valid, sid: 7 }), NOW)).toBeNull();
    // A name may be empty and an email may not; neither may be missing or another type.
    const { name: _name, email: _email, ...withoutIdentity } = valid;
    expect(check(token({ ...withoutIdentity, email: valid.email }), NOW)).toBeNull();
    expect(check(token({ ...withoutIdentity, name: valid.name }), NOW)).toBeNull();
    for (const name of [null, 1, {}]) expect(check(token({ ...valid, name }), NOW)).toBeNull();
    for (const email of ["", null, 1]) expect(check(token({ ...valid, email }), NOW)).toBeNull();
    expect(check(token(null), NOW)).toBeNull();
  });
});
