/**
 * The per-execution server identity cell. Compiled client code names server callables, managed
 * actions and native queries only by source keys (`callableKey`, `actionProjectionId`,
 * `queryId`); the release's table (`NativeServerIdentitiesV1`) maps them to the reference ids and
 * query versions a request carries. Every binder reads the cell when a request is sent, so a
 * successor release swaps one value and no compiled byte.
 */
import type {
  NativeServerIdentitiesV1,
  NativeServerIdentityActionV1,
  NativeServerIdentityQueryV1,
} from "@karst/atlas";

import { ClientExecutionError } from "../execution-error";

/** Registered KST_SERVER_TRANSPORT_UNAVAILABLE pre-accept message (`docs/specs/diagnostics.md`). */
export const MSG_PRE_ACCEPT_KST_SERVER_TRANSPORT_UNAVAILABLE =
  "pre-accept transport/session infrastructure refusal";

export function admittedServerOperationPreAcceptError(): ClientExecutionError {
  return new ClientExecutionError(
    "KST_SERVER_TRANSPORT_UNAVAILABLE",
    MSG_PRE_ACCEPT_KST_SERVER_TRANSPORT_UNAVAILABLE,
    "system",
    Object.freeze({ phase: "pre-accept" }),
    "retry-after",
  );
}

/**
 * A release without its server identity table: a delivery defect, never the authored code's
 * (KST_CLIENT_REVISION_DELIVERY_REFUSED `shape`, a system fault). Compiled code meets it at its first stub bind.
 */
function missingServerIdentitiesError(): ClientExecutionError {
  return new ClientExecutionError(
    "KST_CLIENT_REVISION_DELIVERY_REFUSED",
    "server identities refused: the release carries no server identities",
    "system",
    Object.freeze({ kind: "shape" }),
  );
}

type IdentityIndex = Readonly<{
  callables: ReadonlyMap<string, string>;
  callableKeys: ReadonlyMap<string, string>;
  actions: ReadonlyMap<string, NativeServerIdentityActionV1>;
  queries: ReadonlyMap<string, NativeServerIdentityQueryV1>;
}>;

/** Lookups of each table, built once: a table is immutable and replaced whole. */
const indexes = new WeakMap<NativeServerIdentitiesV1, IdentityIndex>();

function indexOf(table: NativeServerIdentitiesV1): IdentityIndex {
  let index = indexes.get(table);
  if (index === undefined) {
    index = Object.freeze({
      callables: new Map(table.callables.map((row) => [row.callableKey, row.serverReferenceId])),
      callableKeys: new Map(table.callables.map((row) => [row.serverReferenceId, row.callableKey])),
      actions: new Map(table.actions.map((row) => [row.actionProjectionId, row])),
      queries: new Map(table.queries.map((row) => [row.queryId, row])),
    });
    indexes.set(table, index);
  }
  return index;
}

/** `table`'s reference id for `callableKey`, or undefined. */
export function serverReferenceOf(
  table: NativeServerIdentitiesV1 | undefined,
  callableKey: string,
): string | undefined {
  return table === undefined ? undefined : indexOf(table).callables.get(callableKey);
}

/** The source key `table` serves `serverReferenceId` under, or undefined. */
export function callableKeyOf(
  table: NativeServerIdentitiesV1 | undefined,
  serverReferenceId: string,
): string | undefined {
  return table === undefined ? undefined : indexOf(table).callableKeys.get(serverReferenceId);
}

/** `table`'s row for `actionProjectionId`, or undefined. */
export function actionIdentityOf(
  table: NativeServerIdentitiesV1,
  actionProjectionId: string,
): NativeServerIdentityActionV1 | undefined {
  return indexOf(table).actions.get(actionProjectionId);
}

/** `table`'s row for `queryId`, or undefined. */
export function queryIdentityOf(
  table: NativeServerIdentitiesV1,
  queryId: string,
): NativeServerIdentityQueryV1 | undefined {
  return indexOf(table).queries.get(queryId);
}

export interface ServerIdentityCell {
  /** The current release's table; undefined when the release carries none. */
  readonly peek: () => NativeServerIdentitiesV1 | undefined;
  /** The current release's table; KST_CLIENT_REVISION_DELIVERY_REFUSED `shape` when the release carries none. */
  readonly current: () => NativeServerIdentitiesV1;
  /** Make `next` current; returns the restore of the table it replaced. */
  readonly replace: (next: NativeServerIdentitiesV1 | undefined) => () => void;
}

export function createServerIdentityCell(
  initial: NativeServerIdentitiesV1 | undefined,
): ServerIdentityCell {
  let table = initial;
  return Object.freeze({
    peek: () => table,
    current: () => {
      if (table === undefined) throw missingServerIdentitiesError();
      return table;
    },
    replace: (next: NativeServerIdentitiesV1 | undefined) => {
      const prior = table;
      table = next;
      return () => {
        table = prior;
      };
    },
  });
}
