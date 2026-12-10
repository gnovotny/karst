import { canonicalJsonEqual } from "@karst/crypto";
import type { ShapeProjection } from "@karst/db/shape";
import type { QueryVersionId } from "@karst/server-operation/query";

import { journalTableNamesOf } from "./physical-database.js";
import type { QueryRefreshBindingRecord } from "./query-refresh-binding.js";

/**
 * Why a switch fences a binding instead of carrying it, checked in this order (the first that
 * applies is counted):
 * - `session`: the binding is not under the session requests presented to the image it leaves
 *   (one an earlier release advanced from), or the session id changes; a release's own advance of
 *   the incarnation moves a binding under the session it advanced from (`from.session` to
 *   `to.session`) and fences none;
 * - `execution`: another Worker generation, interpreter instance or execution image answers (a
 *   re-import or schema revision): its read union may start empty, and package or module code
 *   outside the query version may differ;
 * - `query`: the successor serves no query of this version and reference, or under another program
 *   or activation;
 * - `unknown`: the read dependency is unknown and the declarations or journal tables differ;
 * - `view`: a preview's temporary view presents a read table, on either side;
 * - `entity`: an entity declaration behind a read table differs, or the table has no entity;
 * - `server-code`, at every switch but a preview's apply and its replacement by the next step:
 *   the successor's interpreted server record is not the one the binding's answer was read under
 *   (`readUnderRecord`; none on both sides is the same). A query version covers only the
 *   declarations its source reaches, and code it does not reach can still change its answer
 *   through state an in-place update keeps (a module-level object, a function's own property, a
 *   schema table object), so a save, or a preview's end, carries no answer other code computed.
 *   A preview's apply and replacement do not compare records: while a preview is applied, a
 *   binding the edit can change only through such state is carried and holds its pre-edit answer
 *   until the save or the preview's end fences it (an accepted preview limit, for preview
 *   latency). Checked last, so a binding another check fences reports that check's reason; a
 *   query body edit reports `query`.
 * `shape` (a committed `shape` fact already fenced it) is checked first; `no-successor` (the image
 * requests pin next has no tables to take them) is decided by the caller.
 */
export type QueryBindingFenceReason =
  | "session"
  | "execution"
  | "query"
  | "server-code"
  | "entity"
  | "unknown"
  | "view"
  | "shape"
  | "no-successor";

/** What one image answers a carried binding with, read when a switch decides. */
export interface QueryBindingImageFacts {
  /**
   * The session requests present to this image (`bindingMatchesRequest`): for the image a switch
   * leaves, until the switch; for its successor, after it. Undefined: none.
   */
  readonly session: { readonly sessionId: string; readonly incarnation: number } | undefined;
  /**
   * `ModuleExecutor.executionIdentityFor`: instance, interpreter instance, server execution image
   * and re-import revision; undefined: none serves.
   */
  readonly instance: string | undefined;
  /** The operation pins' program id; attach does not compare it. */
  readonly programId: string;
  /** The activation id a request attaches under (`bindingMatchesRequest`). */
  readonly activationId: string;
  /**
   * The interpreted server record the image runs (`VersionArtifact.serverRecordId`); undefined:
   * none. The same record runs the same interpreted server code. A save compares the successor's
   * with each binding's `readUnderRecord`.
   */
  readonly serverRecord: string | undefined;
  /** Each served query version's source server reference. */
  readonly queries: ReadonlyMap<QueryVersionId, string>;
  readonly projection: ShapeProjection;
  /** The journal table of an entity whose rows are journaled under another table (a preview's rename). */
  readonly journalTable: (entity: string) => string | undefined;
  /** Journal tables a preview's temporary views present; empty for a release image. */
  readonly presented: ReadonlySet<string>;
}

/** Journal table to entity, as `readDependencyOf` names tables under this image. */
function entityByTable(image: QueryBindingImageFacts): ReadonlyMap<string, string> {
  const tables = new Map<string, string>();
  for (const [entity, table] of journalTableNamesOf(image.projection))
    tables.set(image.journalTable(entity) ?? table, entity);
  return tables;
}

/**
 * One switch's decision for each binding of `from` moving to `to`. A binding is carried only when
 * every check passes; anything it cannot show the same fences. A carried binding moves to
 * `to.session` (the caller rewrites it when a release advanced the incarnation). Per-table
 * comparisons are made once per switch. `preview`: the switch is a preview's apply, or its
 * replacement by the same epoch's next candidate, which compares no server records.
 */
export function queryBindingCarryDecision(
  from: QueryBindingImageFacts,
  to: QueryBindingImageFacts,
  preview: boolean,
): (record: QueryRefreshBindingRecord) => QueryBindingFenceReason | undefined {
  const sameInstance = from.instance !== undefined && from.instance === to.instance;
  const serverCode = (record: QueryRefreshBindingRecord): "server-code" | undefined =>
    preview || record.readUnderRecord === to.serverRecord ? undefined : "server-code";
  let fromTables: ReadonlyMap<string, string> | undefined;
  let toTables: ReadonlyMap<string, string> | undefined;
  const sameTable = new Map<string, boolean>();
  let sameShape: boolean | undefined;
  const tableUnchanged = (table: string): boolean => {
    let same = sameTable.get(table);
    if (same === undefined) {
      fromTables ??= entityByTable(from);
      toTables ??= entityByTable(to);
      const before = fromTables.get(table);
      const after = toTables.get(table);
      same =
        before !== undefined &&
        after !== undefined &&
        equalDeclarations(from.projection.validators[before], to.projection.validators[after]);
      sameTable.set(table, same);
    }
    return same;
  };
  const shapeUnchanged = (): boolean => {
    if (sameShape === undefined) {
      fromTables ??= entityByTable(from);
      toTables ??= entityByTable(to);
      sameShape =
        equalDeclarations(from.projection.validators, to.projection.validators) &&
        equalDeclarations([...fromTables], [...toTables]);
    }
    return sameShape;
  };
  return (record) => {
    if (record.fenced === true) return "shape";
    if (
      from.session === undefined ||
      to.session === undefined ||
      from.session.sessionId !== to.session.sessionId ||
      record.identity.sessionId !== from.session.sessionId ||
      record.identity.sessionIncarnation !== from.session.incarnation
    )
      return "session";
    if (!sameInstance) return "execution";
    const { versionId } = record.identity.query;
    const reference = from.queries.get(versionId);
    if (
      from.programId !== to.programId ||
      to.activationId !== record.identity.activationId ||
      reference === undefined ||
      to.queries.get(versionId) !== reference
    )
      return "query";
    const { dependency } = record;
    if (dependency.kind === "unknown") {
      if (!shapeUnchanged()) return "unknown";
      if (from.presented.size > 0 || to.presented.size > 0) return "view";
      return serverCode(record);
    }
    for (const table of dependency.tables) {
      if (from.presented.has(table) || to.presented.has(table)) return "view";
      if (!tableUnchanged(table)) return "entity";
    }
    return serverCode(record);
  };
}

/** Declarations canonical JSON refuses are taken as different. */
function equalDeclarations(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  try {
    return canonicalJsonEqual(left, right);
  } catch {
    return false;
  }
}
