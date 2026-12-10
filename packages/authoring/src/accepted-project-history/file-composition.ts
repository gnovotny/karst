import type { AcceptedHistoryDatabase } from "@karst/os";
import { probeSelectedAcceptedHistoryFormat, SqliteAcceptedHistoryStore } from "./sqlite-store.js";
import {
  createAcceptedProjectHistory,
  type AcceptedProjectProgressEventV1,
  type NativeAcceptedProjectHistory,
} from "./history.js";
import type { AcceptedHistoryCreateIdentity } from "./sqlite-store.js";

export interface FileAcceptedProjectHistory {
  readonly history: NativeAcceptedProjectHistory;
  readonly identity: {
    readonly revision: 1;
    readonly sessionId: string;
    readonly walEpoch: string;
  };
}

/** Identify the selected physical format, or why a database is not it, without opening it. */
export { probeSelectedAcceptedHistoryFormat };
export type { AcceptedHistoryFormatProbe } from "./sqlite-store.js";

/**
 * History over `store`. Each acceptance COMMITs on the store's own connection, on the calling
 * thread (the service thread on Node, the service process in the browser), before `commit` returns.
 */
function compose(
  store: SqliteAcceptedHistoryStore,
  options: Readonly<{
    observeProgress?: (event: AcceptedProjectProgressEventV1) => void;
  }> = {},
): FileAcceptedProjectHistory {
  return Object.freeze({
    history: createAcceptedProjectHistory({
      store,
      ...(options.observeProgress === undefined
        ? {}
        : { observeProgress: options.observeProgress }),
    }),
    identity: Object.freeze({ ...store.identity }),
  });
}

export function createFileAcceptedProjectHistory(
  root: string,
  identity: AcceptedHistoryCreateIdentity,
  options?: Readonly<{
    observeProgress?: (event: AcceptedProjectProgressEventV1) => void;
    database?: AcceptedHistoryDatabase;
    /** Store every row raw, for a history the browser opens (`AcceptedHistoryCreateOptions`). */
    rawRows?: boolean;
  }>,
): FileAcceptedProjectHistory {
  return compose(
    SqliteAcceptedHistoryStore.create(root, identity, options?.database, {
      rawRows: options?.rawRows === true,
    }),
    options,
  );
}

export function openFileAcceptedProjectHistory(
  root: string,
  options?: Readonly<{
    observeProgress?: (event: AcceptedProjectProgressEventV1) => void;
    database?: AcceptedHistoryDatabase;
  }>,
): FileAcceptedProjectHistory {
  return compose(SqliteAcceptedHistoryStore.open(root, undefined, options?.database), options);
}
