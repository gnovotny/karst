/**
 * Callable/version identity and host-minted InvocationId.
 * App code cannot mint InvocationId — minting lives on the `./host` subpath.
 * No process-global mint registry. `isInvocationId` is a nominal helper, not
 * a trust boundary, and is not re-exported from the public `.` barrel.
 */

declare const invocationIdBrand: unique symbol;

/** Host-minted invocation identity. Opaque brand; not app-constructible. */
export type InvocationId = string & { readonly [invocationIdBrand]: true };

export interface CallableIdentity {
  readonly callableId: string;
  readonly version: string;
}

/**
 * Host-only brand. Production hosts use a secure generator; the fake host uses
 * a deterministic sequence. App code must not call this (exported from `./host`
 * only). Does **not** consult or mutate any process-global registry.
 */
export function mintInvocationId(raw: string): InvocationId {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new Error("mintInvocationId: non-empty string required");
  }
  return raw as InvocationId;
}

/**
 * Nominal/dev helper — not a trust boundary. Any non-empty string brands as an
 * id at the type level; do not use this for authorization.
 */
export function isInvocationId(value: unknown): value is InvocationId {
  return typeof value === "string" && value.length > 0;
}

/**
 * Domain-separated catalog key so a `callableId` containing `@` stays unambiguous.
 * Format: length-prefixed segments joined by `\u001f` (unit separator).
 */
export function callableIdentityKey(id: CallableIdentity): string {
  const a = id.callableId;
  const b = id.version;
  return `${a.length}:${a}\u001f${b.length}:${b}`;
}
