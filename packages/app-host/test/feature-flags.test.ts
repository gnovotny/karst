import { expect, test } from "vitest";

import {
  AUTH_SIGNUP_MODES,
  FEATURE_FLAG_DEFAULTS,
  FEATURE_FLAG_DOMAINS,
  flagEnabled,
  resolveFeatureFlags,
} from "../src/feature-flags";

// ── absent is off ─────────────────────────────────────────────────────────────

test("absent flags read as disabled, and the absent signup mode is the closed one", () => {
  expect(resolveFeatureFlags()).toEqual({
    authEnabled: false,
    storageEnabled: false,
    authSignup: "invite",
  });
  expect(resolveFeatureFlags({})).toEqual(FEATURE_FLAG_DEFAULTS);
  expect(FEATURE_FLAG_DEFAULTS.authSignup).toBe("invite");
});

test("only the exact literal enables a flag; absent and near-misses are off", () => {
  expect(flagEnabled("1")).toBe(true);
  for (const raw of [undefined, "", "0", "true", "yes", " 1", "1 "]) {
    expect(flagEnabled(raw)).toBe(false);
  }
});

// ── the runtime value domain (what a generator validates against) ─────────────

test("the domain map covers exactly the fields FEATURE_FLAG_DEFAULTS gives values for", () => {
  // The compile-time pin is the mapped type over `keyof FeatureFlags`; this is
  // its runtime twin, tied to the OTHER derived-from-the-config value in the
  // module. A field added to the config with no domain cannot pass both.
  expect(Object.keys(FEATURE_FLAG_DOMAINS).sort()).toEqual(
    Object.keys(FEATURE_FLAG_DEFAULTS).sort(),
  );
});

test("every default is a member of its own field's domain", () => {
  for (const [field, domain] of Object.entries(FEATURE_FLAG_DOMAINS)) {
    const fallback = FEATURE_FLAG_DEFAULTS[field as keyof typeof FEATURE_FLAG_DEFAULTS];
    expect(domain as readonly unknown[], field).toContain(fallback);
  }
});

test("a boolean field's domain enumerates both values, not just the default", () => {
  expect([...FEATURE_FLAG_DOMAINS.authEnabled].sort()).toEqual([false, true]);
  expect([...FEATURE_FLAG_DOMAINS.storageEnabled].sort()).toEqual([false, true]);
});

test("the signup domain IS the source AuthSignupMode is built from", () => {
  expect(FEATURE_FLAG_DOMAINS.authSignup).toBe(AUTH_SIGNUP_MODES);
  expect([...AUTH_SIGNUP_MODES]).toEqual(["open", "invite"]);
});

test("the domain map and its entries are frozen", () => {
  expect(Object.isFrozen(FEATURE_FLAG_DOMAINS)).toBe(true);
  for (const domain of Object.values(FEATURE_FLAG_DOMAINS)) {
    expect(Object.isFrozen(domain)).toBe(true);
  }
});
