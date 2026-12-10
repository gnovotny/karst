/**
 * Pin-policy artifact and deterministic weighted routing.
 * `policyRef` = blake3 of canonical JSON. Admission is all-or-nothing
 * (KST_PIN_POLICY_INVALID, fault `system`: operator input no authoring tool reaches). Bucket = blake3(requestId ":" policyRef) mod 100;
 * no `Math.random`. `policyRefOf` / `resolvePinTarget` remain async (#436).
 */
import { encodeCanonicalDigest, hashCanonical } from "@karst/crypto";

import { ArtifactAdmissionError } from "./artifact.js";
import type { PinRefusal } from "./pin-floor.js";
import type { PinSource } from "./record.js";
import type { VersionResolver } from "./resolver.js";

export interface PinPolicy {
  /** Weighted routings — integer percent points, Σ ≤ 100; remainder → default. */
  readonly pins: readonly { readonly v: string; readonly weight: number }[];
  /** Warm-only slots: kept live in the set, no traffic routed (canary/rollback). */
  readonly holds?: readonly string[];
}

export interface PinPolicyFailure {
  readonly code: "KST_PIN_POLICY_INVALID";
  readonly fault: "system";
  readonly detail:
    | "malformed-shape"
    | "unknown-version"
    | "inadmissible-version"
    | "malformed-weight"
    | "weight-sum-exceeded"
    | "duplicate-version"
    | "canpin-refused";
  readonly v?: string;
}

const isPlain = (x: unknown): x is Record<string, unknown> => {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const proto: unknown = Object.getPrototypeOf(x);
  return proto === Object.prototype || proto === null; // no class instances / proxied exotica
};

/** Version refs interpolate into store paths — same rules as assertPathSegment. */
const isSafeVersionRef = (v: unknown): v is string =>
  typeof v === "string" &&
  v !== "" &&
  v !== "." &&
  !v.includes("..") &&
  !v.includes("/") &&
  !v.includes("\\");

/**
 * Strict structural parse of an UNTRUSTED policy body (the platform mount's
 * boundary — TypeScript types are erased there). Exactly the keys `pins`
 * (+optional `holds`), pins are `{ v: string, weight: number }` with no extra
 * keys, holds are strings. Returns a deep-frozen REBUILT copy — caller mutation
 * and prototype games cannot reach it — or `null` when malformed (the caller
 * maps that to a `malformed-shape` refusal). Weight RANGE checks stay in
 * {@link admitPinPolicy} (they are policy rules, not shape).
 */
export function parsePinPolicy(x: unknown): PinPolicy | null {
  if (!isPlain(x)) return null;
  const keys = Object.keys(x);
  if (keys.some((k) => k !== "pins" && k !== "holds")) return null;
  if (!Array.isArray(x.pins)) return null;
  const pins: { v: string; weight: number }[] = [];
  for (const pin of x.pins) {
    if (!isPlain(pin) || Object.keys(pin).some((k) => k !== "v" && k !== "weight")) return null;
    if (!isSafeVersionRef(pin.v) || typeof pin.weight !== "number") return null;
    pins.push({ v: pin.v, weight: pin.weight });
  }
  let holds: string[] | undefined;
  if ("holds" in x) {
    if (!Array.isArray(x.holds) || x.holds.some((h) => !isSafeVersionRef(h))) return null;
    holds = [...(x.holds as string[])];
  }
  const policy: PinPolicy = {
    pins: pins.map((p) => Object.freeze(p)),
    ...(holds !== undefined ? { holds: Object.freeze(holds) } : {}),
  };
  Object.freeze(policy.pins);
  return Object.freeze(policy);
}

export interface PinTarget {
  readonly v: string;
  readonly source: PinSource;
  readonly policyRef?: string;
}

// hash-wasm's `update(string)` UTF-8 encoded its argument; the encoding is done
// explicitly here so the bytes being hashed are visible at the call site.
const pinPolicyUtf8 = new TextEncoder();
async function blake3Hex(input: string): Promise<string> {
  return encodeCanonicalDigest(hashCanonical(pinPolicyUtf8.encode(input)));
}

/**
 * Recursively key-sort plain objects so JSON bytes are insertion-order-free.
 * The rebuilt object is NULL-PROTOTYPE: an own `__proto__` key becomes an
 * ordinary serialized property instead of silently mutating the prototype and
 * vanishing from the bytes (which would collide two distinct policies).
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const k of Object.keys(value).sort()) {
      out[k] = canonicalize((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

/** The canonical byte form — key-sorted JSON. The store persists exactly this. */
export function canonicalPolicyJson(p: PinPolicy): string {
  return JSON.stringify(canonicalize(p));
}

/**
 * Content id over ALREADY-canonical bytes. The store uses this so it hashes
 * and writes ONE snapshot — serializing twice would let a mutating input split
 * the ref from the persisted bytes.
 */
export function policyRefOfJson(canonicalJson: string): Promise<string> {
  return blake3Hex(canonicalJson);
}

/** Content id of a policy: blake3 hex over {@link canonicalPolicyJson} bytes. */
export function policyRefOf(p: PinPolicy): Promise<string> {
  return policyRefOfJson(canonicalPolicyJson(p));
}

/**
 * All-or-nothing admission. Returns the failures — empty means
 * admitted. First failure wins per category sweep; the caller refuses the
 * WHOLE artifact on any.
 */
export async function admitPinPolicy(
  raw: unknown,
  deps: {
    readonly resolver: VersionResolver;
    readonly canPin: (v: string) => Promise<PinRefusal | null>;
  },
): Promise<readonly PinPolicyFailure[]> {
  // Shape first — the input is untrusted at the platform boundary (types erase).
  const p = parsePinPolicy(raw);
  if (p === null)
    return [{ code: "KST_PIN_POLICY_INVALID", fault: "system", detail: "malformed-shape" }];

  const seen = new Set<string>();
  for (const pin of p.pins) {
    if (seen.has(pin.v))
      return [
        { code: "KST_PIN_POLICY_INVALID", fault: "system", detail: "duplicate-version", v: pin.v },
      ];
    seen.add(pin.v);
    if (!Number.isInteger(pin.weight) || pin.weight < 1 || pin.weight > 100) {
      return [
        { code: "KST_PIN_POLICY_INVALID", fault: "system", detail: "malformed-weight", v: pin.v },
      ];
    }
  }
  const sum = p.pins.reduce((acc, pin) => acc + pin.weight, 0);
  if (sum > 100)
    return [{ code: "KST_PIN_POLICY_INVALID", fault: "system", detail: "weight-sum-exceeded" }];

  // Every named version — pins and holds alike — must resolve ADMITTED (holds
  // become warm slots) and pass canPin. Only the coded operator-input refusals map to
  // KST_PIN_POLICY_INVALID details; a store fault (EACCES, corrupt store, …) PROPAGATES — it is
  // not the operator's error.
  const members = [...p.pins.map((pin) => pin.v), ...(p.holds ?? [])];
  for (const v of members) {
    try {
      await deps.resolver.resolve(v);
    } catch (err) {
      if (err instanceof ArtifactAdmissionError) {
        return [
          { code: "KST_PIN_POLICY_INVALID", fault: "system", detail: "inadmissible-version", v },
        ];
      }
      if ((err as { code?: string }).code === "KST_VERSION_NOT_FOUND") {
        return [{ code: "KST_PIN_POLICY_INVALID", fault: "system", detail: "unknown-version", v }];
      }
      throw err;
    }
    if ((await deps.canPin(v)) !== null) {
      return [{ code: "KST_PIN_POLICY_INVALID", fault: "system", detail: "canpin-refused", v }];
    }
  }
  return [];
}

// Ref-of-policy cache so per-request resolution does not re-canonicalize.
const refCache = new WeakMap<PinPolicy, Promise<string>>();
function cachedRefOf(p: PinPolicy): Promise<string> {
  let ref = refCache.get(p);
  if (ref === undefined) {
    ref = policyRefOf(p);
    refCache.set(p, ref);
  }
  return ref;
}

/**
 * The [pin]-stage resolution: policy pin → default. Deterministic
 * per (requestId, policyRef); `null` policy — or the remainder bucket — is the
 * default pin: current at entry, no policyRef (source stays in the closed
 * vocabulary; the policy simply did not claim this request).
 *
 * The policyRef is COMPUTED from the policy (WeakMap-cached) — a caller cannot
 * mispair a policy with some other policy's ref and record a false identity.
 *
 * Bucketing: first 32 digest bits mod 100 — buckets 0–95 carry one extra
 * preimage in 2^32 (≈2.3e-8 skew). Accepted: "percent" here prices rollout
 * fractions, not an exact uniform guarantee.
 */
export async function resolvePinTarget(
  requestId: string,
  policy: PinPolicy | null,
  currentV: string,
): Promise<PinTarget> {
  if (policy === null) return { v: currentV, source: "default" };
  // SELF-CONSISTENT SNAPSHOT: ref and routing derive from one
  // synchronous read. A mutable caller object re-snapshots per call, so the
  // recorded ref is always the ref of what actually routed; the ref cache is
  // used only for deep-frozen policies (the parsePinPolicy product), which
  // cannot change under it. Malformed input fails closed — parse at the
  // boundary (KST_PIN_POLICY_INVALID malformed-shape) before ever calling this.
  const snap = parsePinPolicy(policy);
  if (snap === null) {
    throw new Error("resolvePinTarget: malformed policy — parse/admit at the boundary first");
  }
  const deepFrozen = Object.isFrozen(policy) && Object.isFrozen(policy.pins);
  const policyRef = deepFrozen ? await cachedRefOf(policy) : await policyRefOf(snap);
  const digest = await blake3Hex(`${requestId}:${policyRef}`);
  const bucket = Number.parseInt(digest.slice(0, 8), 16) % 100;
  let cumulative = 0;
  for (const pin of snap.pins) {
    cumulative += pin.weight;
    if (bucket < cumulative) {
      return { v: pin.v, source: "policy", policyRef };
    }
  }
  return { v: currentV, source: "default" };
}
