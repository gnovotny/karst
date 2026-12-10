/**
 * Per-request capability root for a committed `fn`: `{ me, now }` plus the narrowed
 * `storage`. `now` is the request-memoized clock.
 * Crossing (freeze + taint) happens at the executor, never here.
 * Database reach is not an ambient `ctx` field; native compiled Drizzle is the
 * named `db.query` capability port.
 */
import type { EntityStatement } from "@karst/nf-core";
import type { Signature } from "@karst/nf-effects";

import type { RequestCtx } from "./pipeline.js";
import type { TapeEntry } from "./record.js";
import type { WriteSet } from "./write-set.js";

/**
 * Host-injected dependencies. NONE is placed in the ctx: they are consumed by the
 * factory to build the confined surface. (The write set is a separate positional
 * parameter — the executor drains it after the body returns.)
 */
export interface ServerCtxDeps {
  /** The artifact's entity map, keyed by canonical name (`EntityStatement.name`). */
  readonly entities: ReadonlyMap<string, EntityStatement>;
  /** `now`, pinned ONCE per request and recorded. Memoized by the caller;
   *  shared by every stage of the request so all observe one sample. */
  pinNow(): number;
  /** The row allocator seed; its private ordinal advances per successful insert
   *  within the request, so client and server agree on optimistic ids. */
  readonly mutationId: string;
  /**
   * The host's row reader. On full-capture requests the serve-runner wraps this
   * with {@link createTapedFetchRow} so every substrate read lands on the
   * request tape in call order.
   */
  fetchRow(entity: string, id: string): Promise<Record<string, unknown> | null>;
  /** `Storage`, already narrowed to the route. Absent on a host without storage. */
  readonly storage?: unknown;
}

/**
 * A10 full-capture tape producer: wrap the host's `fetchRow` so each
 * substrate read lands a {@link TapeEntry} at its **call-order** index (0-based
 * `n`). The ordinal is reserved at CALL time (before `await`) so concurrent /
 * out-of-order resolution never reorders the tape; the completed entry is stored
 * at that reserved slot. Null misses are taped as `result: null`. The serve-
 * runner installs this wrap for {@link buildServerCtx}, so every read shares one
 * ordered tape.
 */
export function createTapedFetchRow(
  fetchRow: (entity: string, id: string) => Promise<Record<string, unknown> | null>,
  tape: TapeEntry[],
): (entity: string, id: string) => Promise<Record<string, unknown> | null> {
  let nextN = 0;
  return async (entity, id) => {
    // Reserve call-order ordinal before the await (completion order must not
    // become `n` / array position under concurrent resolution).
    const n = nextN++;
    const result = await fetchRow(entity, id);
    tape[n] = {
      n,
      kind: "substrate-read",
      entity,
      id,
      result,
    };
    return result;
  };
}

/**
 * Build the confined mutator ctx for one request. See the module header for the
 * surface contract. The returned object is a null-proto `{ me, now }` plus what `deps` supplies.
 */
export function buildServerCtx(
  rc: RequestCtx,
  envelope: Signature,
  _writeSet: WriteSet,
  deps: ServerCtxDeps,
): unknown {
  void envelope;
  void deps.entities;
  void deps.fetchRow;
  void deps.mutationId;

  const ctx = Object.create(null) as Record<string, unknown>;
  ctx.me = rc.me;
  ctx.now = (): number => deps.pinNow();
  if (deps.storage !== undefined) ctx.storage = deps.storage;
  return ctx;
}
