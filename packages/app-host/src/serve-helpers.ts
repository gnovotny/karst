/**
 * Shared leaf helpers for HTTP requests: `pinsOf`, the KST_DATABASE_ADAPTER_MISSING
 * fetch-row default; the request `NowPin`; the `INTERP_FAULT` table; `entityMapFromArtifact`.
 */
import type { EntityStatement } from "@karst/nf-core";
import { INTERP_CODE_FAULT } from "@karst/nf-interpreter/evaluator";

import type { VersionArtifact } from "./artifact.js";
import type { RequestRecord } from "./record.js";

/**
 * A once-per-request `now` sample ("sampled ⇔ recorded"; docs/specs/data.md#request-records-and-pins). `pinNow` samples
 * the wrapped `source` on FIRST call and returns that same value forever after
 * (so every request stage observes ONE clock read); `sampled()` reports
 * the pinned value (or `undefined` if `now` was never materialized) so the host
 * can record EXACTLY what was sampled — and record nothing when nothing was.
 */
export interface NowPin {
  readonly pinNow: () => number;
  /** The pinned value, or `undefined` if `now` was never materialized this request. */
  sampled(): number | undefined;
}

export function makeNowPin(source: () => number): NowPin {
  let value: number | undefined;
  return {
    pinNow: (): number => (value ??= source()),
    sampled: (): number | undefined => value,
  };
}

/** Fault axis for authored-runtime interpreter fault codes, which arrive with a code but no fault.
 * nf-interpreter's `INTERP_CODE_FAULT` covers the `InterpError` codes; KST_ALLOCATION_EXHAUSTED (allocation
 * exhausted) and KST_CALLABLE_HANDLE_INVALID (callable handle) are minted elsewhere in the family. Kept at the
 * request boundary. */
export const INTERP_FAULT: Readonly<Record<string, "user" | "system">> = {
  ...INTERP_CODE_FAULT,
  KST_ALLOCATION_EXHAUSTED: "user",
  KST_CALLABLE_HANDLE_INVALID: "user",
};

/**
 * Convert `artifact.entities` (array, optional/absence-preserving) into the
 * by-name {@link ReadonlyMap} the internal write/auth plumbing already takes.
 * Call once per version and cache — not per request.
 */
export function entityMapFromArtifact(
  artifact: VersionArtifact,
): ReadonlyMap<string, EntityStatement> {
  const m = new Map<string, EntityStatement>();
  if (artifact.entities !== undefined) {
    for (const e of artifact.entities) m.set(e.name, e);
  }
  return m;
}

/**
 * The authorization `fetchRow` fallback for a host with no application
 * database: a route that materializes a `row` there needs the seam injected.
 * A system fault, never a user "row missing".
 *
 * KST_DATABASE_ADAPTER_MISSING is minted for exactly this — a host with no injected row-read where a
 * route requires one (host misconfiguration, system fault). NOT KST_VERSION_NOT_FOUND, whose
 * registered meaning is "unknown or retired version".
 */
export const DEFAULT_AUTHZ_FETCH_ROW = (
  entity: string,
  id: string,
): Promise<Record<string, unknown> | null> => {
  throw Object.assign(
    new Error(
      `KST_DATABASE_ADAPTER_MISSING: authz row read (${entity}#${id}) — no application database`,
    ),
    {
      code: "KST_DATABASE_ADAPTER_MISSING",
      fault: "system",
    },
  );
};

/** The recorded `pins` for a request, or `undefined` when nothing was sampled —
 *  "sampled ⇔ recorded" is symmetric: an unsampled `now` is NOT recorded. */
export function pinsOf(pin: NowPin): RequestRecord["pins"] | undefined {
  const now = pin.sampled();
  return now === undefined ? undefined : { now };
}
