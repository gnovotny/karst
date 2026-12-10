import { randomToken } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";

import type { ReleaseImageId } from "@karst/atlas";
import type { QueryScopeId, QueryVersionId } from "@karst/server-operation/query";
import {
  shapeScopeTable,
  type ChangeCursor,
  type ChangeFactGroup,
  type ChangeRead,
} from "@karst/server-operation/query";

import type { QueryBindingCloseRequestV1 } from "./user-assertion-protocol.js";

/** Opaque host-minted refresh correlation. It is not a cursor or capability. */
export type QueryRefreshBindingHandle = string;

export const QUERY_REFRESH_BINDING_HEADER = "x-karst-query-binding";

/**
 * Host-owned snapshot identity. Query identity uses the existing
 * version/arguments/scope contracts; generation and H live on the binding.
 * Session identity is the pair `(sessionId, sessionIncarnation)`; `userId` is the user the
 * query read as, null signed out, `userSessionId` the login session it read under, and `callerRoles`
 * the roles its rows were read under.
 */
export interface QueryRefreshBindingIdentity {
  readonly sessionId: string;
  /** Host-owned anonymous session incarnation. Distinct from `sessionId`. */
  readonly sessionIncarnation: number;
  readonly userId: string | null;
  /** The verified assertion's `sid`. Selects a close; attach does not compare it. */
  readonly userSessionId: string | null;
  /**
   * `assertedRolesOf`. A binding minted after its user's role-change close would otherwise outlive it,
   * so attach compares this too: another value refuses, and the client refetches under current roles.
   */
  readonly callerRoles: string | null;
  readonly releaseImageId: ReleaseImageId;
  readonly activationId: string;
  readonly query: {
    readonly versionId: QueryVersionId;
    readonly encodedArguments: string;
    readonly scope: QueryScopeId;
  };
  readonly generation: number;
}

export interface QueryRefreshBinding {
  readonly handle: QueryRefreshBindingHandle;
  readonly identity: QueryRefreshBindingIdentity;
  readonly head: ChangeCursor;
}

/**
 * Journal table names the binding's query has read, or unknown. Host-derived
 * from the query's read union at mint; never part of identity or browser metadata.
 */
export type QueryReadDependency =
  | { readonly kind: "unknown" }
  | { readonly kind: "tables"; readonly tables: ReadonlySet<string> };

export interface QueryRefreshBindingRecord extends QueryRefreshBinding {
  readonly dependency: QueryReadDependency;
  /**
   * Journal position through which every group has been inspected. Starts at
   * `head`, only moves forward, and is separate from the value's head.
   */
  readonly scanned: ChangeCursor;
  /**
   * Latest relevant change after `head`, or the scan position `markAllDirty` found the binding at;
   * never cleared.
   */
  readonly dirtyHead?: ChangeCursor;
  /** A committed shape fact was scanned; the binding never attaches again. */
  readonly fenced?: true;
  /**
   * The interpreted server record (`VersionArtifact.serverRecordId`) whose code produced the answer
   * the page holds; absent: none. Set at mint by the registry of the image that read (a run pinned
   * to an image runs its record: from a preview's apply hold the executor refuses calls under the
   * saved image); a carry keeps it, and every new answer is a new binding.
   */
  readonly readUnderRecord?: string;
}

/** A carried binding's session after a release advanced it (`QueryRefreshBindingRegistry.adopt`). */
export interface QueryRefreshBindingSessionMove {
  readonly session: { readonly sessionId: string; readonly incarnation: number };
  readonly scope: QueryScopeId;
}

/** `fenced` retires the binding; `refresh` asks the client to refetch. */
export type QueryRefreshScanOutcome = "fenced" | "refresh" | "current";

export interface QueryRefreshScan {
  readonly record: QueryRefreshBindingRecord;
  readonly outcome: QueryRefreshScanOutcome;
}

export interface QueryRefreshBindingRegistry {
  readonly mint: (
    identity: QueryRefreshBindingIdentity,
    head: ChangeCursor,
    dependency: QueryReadDependency,
  ) => QueryRefreshBinding;
  readonly lookup: (handle: QueryRefreshBindingHandle) => QueryRefreshBindingRecord | undefined;
  /** The bindings a close names. A scan: a close is rare and adds nothing per binding. */
  readonly selected: (request: QueryBindingCloseRequestV1) => readonly QueryRefreshBindingRecord[];
  /**
   * Merge one journal read taken after `record.scanned` into the binding in a
   * single record write. Undefined when the binding was disposed meanwhile.
   */
  readonly applyScan: (
    handle: QueryRefreshBindingHandle,
    read: ChangeRead,
  ) => QueryRefreshScan | undefined;
  /**
   * Mark every binding dirty for a change the journal does not record (an environment apply): its
   * value may be stale though no relevant fact follows its head. A dirty or fenced binding is left
   * as it is. A read still running holds no binding yet, so a binding minted later whose
   * `identity.generation` is at or below `throughGeneration`, the last generation issued before the
   * mark, is minted dirty. The generations compared are one producer's.
   */
  readonly markAllDirty: (throughGeneration: number) => void;
  /**
   * Take a binding another image's registry held, whole: handle, generation, head, scan position,
   * dirtiness and dependency. `releaseImageId` is the image it now attaches under; `session`, the
   * incarnation a release advanced its session to, with its query scope under it.
   */
  readonly adopt: (
    record: QueryRefreshBindingRecord,
    releaseImageId: ReleaseImageId,
    session?: QueryRefreshBindingSessionMove,
  ) => void;
  readonly dispose: (handle: QueryRefreshBindingHandle) => void;
  readonly disposeAll: () => void;
}

/** Work counters only: the net change of a host's live bindings, summed over a run. */
const LIVE_COUNTER = "server-host.query-binding.live";

function mintHandle(): QueryRefreshBindingHandle {
  return randomToken(32, "base64url");
}

function laterCursor(left: ChangeCursor, right: ChangeCursor): ChangeCursor {
  return BigInt(left.position) >= BigInt(right.position) ? left : right;
}

function freezeBinding(
  handle: QueryRefreshBindingHandle,
  identity: QueryRefreshBindingIdentity,
  head: ChangeCursor,
  dependency: QueryReadDependency,
  dirty: boolean,
  readUnderRecord: string | undefined,
): QueryRefreshBindingRecord {
  const frozenHead = Object.freeze({ ...head });
  return Object.freeze({
    handle,
    identity: Object.freeze({
      sessionId: identity.sessionId,
      sessionIncarnation: identity.sessionIncarnation,
      userId: identity.userId,
      userSessionId: identity.userSessionId,
      callerRoles: identity.callerRoles,
      releaseImageId: identity.releaseImageId,
      activationId: identity.activationId,
      query: Object.freeze({
        versionId: identity.query.versionId,
        encodedArguments: identity.query.encodedArguments,
        scope: identity.query.scope,
      }),
      generation: identity.generation,
    }),
    head: frozenHead,
    // Frozen at mint: a later run of the same query mints its own binding with the grown union.
    dependency,
    scanned: frozenHead,
    ...(dirty ? { dirtyHead: frozenHead } : {}),
    ...(readUnderRecord === undefined ? {} : { readUnderRecord }),
  });
}

function namedByClose(
  { userId, userSessionId }: QueryRefreshBindingIdentity,
  request: QueryBindingCloseRequestV1,
): boolean {
  if (userId !== request.userId) return false;
  const { sessions } = request;
  if (sessions === "all") return true;
  return "only" in sessions ? userSessionId === sessions.only : userSessionId !== sessions.except;
}

function relevantGroup(dependency: QueryReadDependency, facts: ChangeFactGroup["facts"]): boolean {
  return (
    dependency.kind === "unknown" ||
    facts.some(
      (fact) =>
        fact.kind === "scope-unknown" || (fact.kind === "row" && dependency.tables.has(fact.table)),
    )
  );
}

/** A `shape` fact fences a binding whose dependency is unknown or holds the fact's table. */
function fencingGroup(dependency: QueryReadDependency, facts: ChangeFactGroup["facts"]): boolean {
  return facts.some((fact) => {
    if (fact.kind !== "shape") return false;
    const table = shapeScopeTable(fact.scope);
    return table === undefined || dependency.kind === "unknown" || dependency.tables.has(table);
  });
}

/**
 * Pure merge of one read. A shape fact on the dependency fences; a relevant group raises
 * `dirtyHead`; an incremental read advances `scanned` over the groups it fully
 * inspected. Any other read (a full snapshot) carries no fence evidence and
 * never advances `scanned`, so it yields `refresh`. Every merge is monotonic,
 * so overlapping scans of one binding compose in any order.
 */
function mergeScan(current: QueryRefreshBindingRecord, read: ChangeRead): QueryRefreshScan {
  const stream = current.head.streamId;
  let dirtyHead = current.dirtyHead;
  let scanned = current.scanned;
  let fenced = current.fenced === true;
  let inspected = false;
  const raise = (cursor: ChangeCursor): void => {
    dirtyHead = dirtyHead === undefined ? cursor : laterCursor(dirtyHead, cursor);
  };
  if (!fenced && read.type === "incremental" && read.head.streamId === stream) {
    inspected = true;
    for (const group of read.groups) {
      if (group.cursor.streamId !== stream) continue;
      if (fencingGroup(current.dependency, group.facts)) {
        fenced = true;
        break;
      }
      if (relevantGroup(current.dependency, group.facts)) raise(group.cursor);
    }
    scanned = laterCursor(scanned, read.head);
  } else if (!fenced && read.head.streamId === stream) {
    raise(read.head);
  }
  const record: QueryRefreshBindingRecord =
    dirtyHead === current.dirtyHead &&
    scanned === current.scanned &&
    fenced === (current.fenced === true)
      ? current
      : Object.freeze({
          ...current,
          scanned: Object.freeze({ ...scanned }),
          ...(dirtyHead === undefined ? {} : { dirtyHead: Object.freeze({ ...dirtyHead }) }),
          ...(fenced ? { fenced: true as const } : {}),
        });
  return Object.freeze({
    record,
    outcome: fenced ? "fenced" : !inspected || dirtyHead !== undefined ? "refresh" : "current",
  });
}

/**
 * Host-owned refresh bindings. Presenting a handle can only attach an already
 * minted snapshot; it cannot execute a query or supply a database cursor.
 * Every returned snapshot has its own binding. One browser cannot invalidate
 * another browser's identical query by opening or closing its own stream.
 * `readUnderRecord`: the interpreted server record of the image whose runs mint here
 * (`QueryRefreshBindingRecord.readUnderRecord`).
 */
export function createQueryRefreshBindingRegistry(
  readUnderRecord?: string,
): QueryRefreshBindingRegistry {
  const byHandle = new Map<QueryRefreshBindingHandle, QueryRefreshBindingRecord>();
  /** The highest `throughGeneration` of a `markAllDirty`; no generation is at or below the start. */
  let dirtyThroughGeneration = Number.NEGATIVE_INFINITY;

  const lookup = (handle: QueryRefreshBindingHandle): QueryRefreshBindingRecord | undefined =>
    byHandle.get(handle);

  const registry: QueryRefreshBindingRegistry = {
    mint(
      identity: QueryRefreshBindingIdentity,
      head: ChangeCursor,
      dependency: QueryReadDependency,
    ) {
      const binding = freezeBinding(
        mintHandle(),
        identity,
        head,
        dependency,
        identity.generation <= dirtyThroughGeneration,
        readUnderRecord,
      );
      byHandle.set(binding.handle, binding);
      workCount(LIVE_COUNTER);
      return binding;
    },

    adopt(
      record: QueryRefreshBindingRecord,
      releaseImageId: ReleaseImageId,
      session?: QueryRefreshBindingSessionMove,
    ) {
      if (!byHandle.has(record.handle)) workCount(LIVE_COUNTER);
      byHandle.set(
        record.handle,
        Object.freeze({
          ...record,
          identity: Object.freeze({
            ...record.identity,
            releaseImageId,
            ...(session === undefined
              ? {}
              : {
                  sessionId: session.session.sessionId,
                  sessionIncarnation: session.session.incarnation,
                  query: Object.freeze({ ...record.identity.query, scope: session.scope }),
                }),
          }),
        }),
      );
    },

    lookup,

    selected: (request) =>
      [...byHandle.values()].filter((record) => namedByClose(record.identity, request)),

    applyScan(handle: QueryRefreshBindingHandle, read: ChangeRead) {
      const current = byHandle.get(handle);
      if (current === undefined) return undefined;
      const scan = mergeScan(current, read);
      if (scan.record !== current) byHandle.set(handle, scan.record);
      return scan;
    },

    markAllDirty(throughGeneration: number) {
      dirtyThroughGeneration = Math.max(dirtyThroughGeneration, throughGeneration);
      for (const [handle, record] of byHandle) {
        if (record.dirtyHead !== undefined || record.fenced === true) continue;
        // Replacing a present key's value during iteration visits no entry twice.
        byHandle.set(handle, Object.freeze({ ...record, dirtyHead: record.scanned }));
      }
    },

    dispose(handle: QueryRefreshBindingHandle) {
      if (byHandle.delete(handle)) workCount(LIVE_COUNTER, -1);
    },

    disposeAll() {
      if (byHandle.size > 0) workCount(LIVE_COUNTER, -byHandle.size);
      byHandle.clear();
    },
  };
  return Object.freeze(registry);
}

/** Response-local metadata. The handle is the only field a client may present. */
export function queryRefreshBindingMetadata(
  binding: QueryRefreshBinding,
): Readonly<{ readonly handle: QueryRefreshBindingHandle }> {
  return Object.freeze({ handle: binding.handle });
}
