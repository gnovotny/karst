/**
 * Composition-root helpers. Pins `ensureSigningKey` and the
 * `configFromEnv` knobs. Importing `main.ts` here starts no host (`import.meta.url` guard).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MemorySigningKeyStore, generateKeyRow } from "../src/storage/signing-key.js";

import { configFromEnv, ensureSigningKey } from "../src/main.js";

// An obviously-fake envelope/HMAC secret — never a real credential (ENVIRONMENT.md).
const FAKE_SECRET = "unit-test-fake-secret-do-not-use-0000";

describe("ensureSigningKey (mint-if-absent, idempotent across boots)", () => {
  it("mints exactly one EdDSA row on an empty store, then mints none on the second call", async () => {
    const store = new MemorySigningKeyStore();
    const nowMs = 1_000_000;

    const first = await ensureSigningKey(store, FAKE_SECRET, nowMs);
    expect(first).toBe(true);
    const afterFirst = await store.allJwks();
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0]!.alg).toBe("EdDSA");
    expect(afterFirst[0]!.expiresAt).toBeNull();

    const second = await ensureSigningKey(store, FAKE_SECRET, nowMs);
    expect(second).toBe(false);
    expect(await store.allJwks()).toHaveLength(1);
  });

  it("mints a fresh key when the store holds only an EXPIRED key (latestKey filters dead keys)", async () => {
    const store = new MemorySigningKeyStore();
    const nowMs = 10_000_000;
    // A dead key (expired before now) — latestKey() ignores it, so a fresh one is owed.
    const expired = await generateKeyRow("EdDSA", FAKE_SECRET, nowMs - 1000, nowMs - 1);
    await store.insertJwk(expired);

    const minted = await ensureSigningKey(store, FAKE_SECRET, nowMs);
    expect(minted).toBe(true);
    const rows = await store.allJwks();
    expect(rows).toHaveLength(2);
    // The fresh key is live (null expiry).
    expect(rows.some((r) => r.expiresAt === null)).toBe(true);
  });
});

describe("configFromEnv — PREVIEW_ENABLED", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";
    process.env.TENANT_ID = "acme";
    process.env.SERVER_HOST_AUTH_TOKEN = "unit-test-fake-bearer-0000";
    delete process.env.PREVIEW_ENABLED;
  });
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  it("defaults previewEnabled to false", () => {
    expect(configFromEnv().previewEnabled).toBe(false);
  });

  it("PREVIEW_ENABLED=1 yields previewEnabled true", () => {
    process.env.PREVIEW_ENABLED = "1";
    expect(configFromEnv().previewEnabled).toBe(true);
  });
});

describe("configFromEnv — KARST_QUERY_REFRESH_POLL_MS", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";
    process.env.TENANT_ID = "acme";
    process.env.SERVER_HOST_AUTH_TOKEN = "unit-test-fake-bearer-0000";
    delete process.env.KARST_QUERY_REFRESH_POLL_MS;
  });
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  it("leaves the host's interval when unset, takes a positive integer, refuses anything else", () => {
    expect(configFromEnv()).not.toHaveProperty("queryRefreshPollIntervalMs");
    process.env.KARST_QUERY_REFRESH_POLL_MS = "100";
    expect(configFromEnv().queryRefreshPollIntervalMs).toBe(100);
    for (const raw of ["0", "-5", "1.5", "fast"]) {
      process.env.KARST_QUERY_REFRESH_POLL_MS = raw;
      expect(() => configFromEnv(), raw).toThrow(/KARST_QUERY_REFRESH_POLL_MS/u);
    }
  });
});

describe("configFromEnv — PIN_POLICY_ENABLED + LIVE_PIN_WIDTH", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";
    process.env.TENANT_ID = "acme";
    process.env.SERVER_HOST_AUTH_TOKEN = "unit-test-fake-bearer-0000";
    delete process.env.PIN_POLICY_ENABLED;
    delete process.env.LIVE_PIN_WIDTH;
  });
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  it("defaults pinPolicyEnabled false and livePinWidth 4 when the knobs are unset (built-not-enabled)", () => {
    const cfg = configFromEnv();
    expect(cfg.pinPolicyEnabled).toBe(false);
    expect(cfg.livePinWidth).toBe(4);
  });

  it("PIN_POLICY_ENABLED=1 + LIVE_PIN_WIDTH=6 surface on config", () => {
    process.env.PIN_POLICY_ENABLED = "1";
    process.env.LIVE_PIN_WIDTH = "6";
    const cfg = configFromEnv();
    expect(cfg.pinPolicyEnabled).toBe(true);
    expect(cfg.livePinWidth).toBe(6);
  });

  it("non-integer LIVE_PIN_WIDTH is refused at config parse (never a silently-disabled width)", () => {
    process.env.LIVE_PIN_WIDTH = "lots";
    expect(() => configFromEnv()).toThrow(/LIVE_PIN_WIDTH/);
  });

  it("existing knobs stay lenient (parseInt): 10junk / negatives accepted", () => {
    // Built-not-enabled: executor-off ports/budgets must not change parse posture.
    process.env.SERVER_HOST_PORT = "10junk";
    process.env.LIVE_PIN_WIDTH = "-1";
    const cfg = configFromEnv();
    expect(cfg.port).toBe(10); // parseInt("10junk") === 10
    expect(cfg.livePinWidth).toBe(-1); // parseInt("-1") === -1
  });
});
