export const KIND_FS = 0;
export const KIND_STDIO = 2;
export const KIND_CHAN = 3;
export const KIND_CONTROL = 4;
export const KIND_NET = 7;

export type Kind =
  | typeof KIND_FS
  | typeof KIND_STDIO
  | typeof KIND_CHAN
  | typeof KIND_CONTROL
  | typeof KIND_NET;

/** Diagnostics only — the network panel, and the text of a routing failure. */
const KIND_NAMES: Record<number, string> = {
  [KIND_FS]: "fs",
  [KIND_STDIO]: "io",
  [KIND_CHAN]: "chan",
  [KIND_CONTROL]: "ctl",
  [KIND_NET]: "net",
};

/**
 * Which kinds may be asked over the blocking transport.
 *
 * `CONTROL` is absent because nothing in it is worth blocking for: `execute` runs a
 * whole program, and the rest are notifications. `CHAN` and `NET` are absent because their replies can carry
 * handles, which bytes cannot express.
 */
const SYNC_CAPABLE: ReadonlySet<number> = new Set([KIND_FS, KIND_STDIO]);

export function isSyncCapable(kind: number): boolean {
  return SYNC_CAPABLE.has(kind);
}

/**
 * Ops that are async-only even though their kind is not.
 *
 * A kind is sync-capable when *most* of it is, and these are the exceptions: each answers
 * with a handle rather than a value, and a handle cannot travel over the blocking transport. Declared
 * here beside the kind table so the two facts about "can this block" live together.
 */
const ASYNC_ONLY_OPS: ReadonlySet<string> = new Set(["fs.openRead"]);

export function isAsyncOnlyOp(op: string): boolean {
  return ASYNC_ONLY_OPS.has(op);
}

export function kindName(kind: number): string {
  return KIND_NAMES[kind] ?? `kind${kind}`;
}
