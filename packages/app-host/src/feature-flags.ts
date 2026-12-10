/**
 * Feature flags that gate what the product agent is taught. Fail-closed:
 *   1. ABSENT IS OFF — unset flags are disabled; signup defaults to `"invite"`.
 *   2. NO AMBIENT READS — never `process.env`; callers pass values in.
 * A requirement is a predicate over the whole flag set: `(config: FeatureFlags) => boolean`.
 */

/**
 * The values `authSignup` may take, AS A RUNTIME VALUE.
 *
 * This array is the source and {@link AuthSignupMode} is derived from it, never
 * the reverse. A type is erased, so a generator reading an authored declaration
 * has nothing to check `authSignup = invited` against; it would compile to a
 * predicate that is always false and the artifact would be SILENTLY WITHHELD.
 * Deriving the type from the array means the domain a generator validates against
 * and the domain the compiler enforces are the same object — they cannot drift,
 * because there is only one of them.
 *
 * `"invite"` is the closed value and the default: a deployment that says nothing
 * gets the mode that grants less.
 */
export const AUTH_SIGNUP_MODES = Object.freeze(["open", "invite"] as const);

/** How a deployment admits new principals. Derived from {@link AUTH_SIGNUP_MODES}. */
export type AuthSignupMode = (typeof AUTH_SIGNUP_MODES)[number];

/**
 * The environment-variable name of the one read flag that gates teaching, so the repo spells it
 * in exactly one place. This module never reads it. The other `*_ENABLED` names
 * (`PREVIEW_ENABLED`, `PIN_POLICY_ENABLED`, `ANONYMOUS_PERIMETER_ENABLED`, `RPC_SHELL_ENABLED`)
 * gate serving surfaces, not teaching.
 */
export const STORAGE_ENABLED = "STORAGE_ENABLED";

/** The feature flags, fully resolved: every field present. */
export interface FeatureFlags {
  /** The product agent is taught end-user auth. */
  readonly authEnabled: boolean;
  /** Blob storage lane composed (`STORAGE_ENABLED=1`). */
  readonly storageEnabled: boolean;
  /** How the auth seam admits principals. Meaningful only when `authEnabled`. */
  readonly authSignup: AuthSignupMode;
}

/**
 * The feature flags as a caller knows them — every field optional,
 * because absent is off. {@link resolveFeatureFlags} fills the gaps.
 */
export interface PartialFeatureFlags {
  readonly authEnabled?: boolean;
  readonly storageEnabled?: boolean;
  readonly authSignup?: AuthSignupMode;
}

/**
 * The flags of a deployment that has set nothing at all.
 *
 * Frozen: `resolveFeatureFlags` reads it on every call, so a stray write here
 * would silently move what "absent" means for every caller in the process.
 */
export const FEATURE_FLAG_DEFAULTS: FeatureFlags = Object.freeze({
  authEnabled: false,
  storageEnabled: false,
  authSignup: "invite",
});

/** The values every feature flag may take, keyed by field name. */
export type FeatureFlagDomains = {
  readonly [K in keyof FeatureFlags]: readonly FeatureFlags[K][];
};

/** Both values of a boolean field, so a validator can enumerate rather than assume. */
const BOOLEAN_DOMAIN = Object.freeze([false, true] as const);

/**
 * THE RUNTIME VALUE DOMAIN — what a generator validates an authored declaration
 * against.
 *
 * A requirement is a predicate over this configuration, and a predicate built
 * from a mistyped value (`authSignup = Invite`) is not a syntax error: it is a
 * predicate that is always false, so the artifact it guards vanishes from what
 * the product agent is taught and nothing reports why. Publishing the domain at
 * runtime is what lets a generator refuse the typo instead.
 *
 * DRIFT IS A COMPILE ERROR, in both directions that matter:
 *   · the key set is `keyof FeatureFlags` — the same three fields
 *     {@link FEATURE_FLAG_DEFAULTS} gives values for — so adding a config field
 *     without a domain fails to typecheck, and naming a field that does not
 *     exist fails the `satisfies` excess check;
 *   · each domain is `readonly FeatureFlags[K][]`, so a domain of the wrong
 *     type for its field fails;
 *   · a new `authSignup` member cannot be added to the TYPE at all without going
 *     through {@link AUTH_SIGNUP_MODES}, which is this map's own entry.
 *
 * Frozen, entries included.
 */
export const FEATURE_FLAG_DOMAINS: FeatureFlagDomains = Object.freeze({
  authEnabled: BOOLEAN_DOMAIN,
  storageEnabled: BOOLEAN_DOMAIN,
  authSignup: AUTH_SIGNUP_MODES,
} satisfies FeatureFlagDomains);

/** Exact opt-in: only the literal `"1"` enables. Absent — or anything else — is off. */
export function flagEnabled(raw: string | undefined): boolean {
  return raw === "1";
}

/** Fill in what the caller did not say, with the disabled/closed value for each field. */
export function resolveFeatureFlags(input: PartialFeatureFlags = {}): FeatureFlags {
  return {
    authEnabled: input.authEnabled ?? FEATURE_FLAG_DEFAULTS.authEnabled,
    storageEnabled: input.storageEnabled ?? FEATURE_FLAG_DEFAULTS.storageEnabled,
    authSignup: input.authSignup ?? FEATURE_FLAG_DEFAULTS.authSignup,
  };
}
