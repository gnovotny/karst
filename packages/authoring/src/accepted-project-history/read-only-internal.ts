import { BrowserStorageQuotaError, type AcceptedHistoryDatabase } from "@karst/os";
import type { BrowserAcceptedHistoryDatabase } from "@karst/os/browser-sqlite";
import type { AcceptedProjectRevisionSelectorV2 } from "../project-revision-values.js";
import { createAcceptedProjectHistory, type NativeAcceptedProjectHistory } from "./history.js";
import { AcceptedHistoryEvidenceCaptureError, captureAcceptedHistoryEvidence } from "./evidence.js";
import { SqliteAcceptedHistoryStore } from "./sqlite-store.js";
import {
  AcceptedProjectHistoryRecoveryError,
  type AcceptedProjectHistoryReadOnly,
  type AcceptedProjectHistoryReadOnlySelector,
} from "./read-only.js";

const integrityRefusal = (
  reason: "corrupt-closure" | AcceptedHistoryEvidenceCaptureError["reason"],
): AcceptedProjectHistoryRecoveryError =>
  new AcceptedProjectHistoryRecoveryError([
    {
      code: "KST_HISTORY_INTEGRITY_FAILED",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: { component: "accepted-history-integrity", reason },
      },
    },
  ]);
const corruptClosure = () => integrityRefusal("corrupt-closure");

/** The browser adapter's KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT refusals (a busy pool, or a write without its lock). */
const isBrowserHistoryBusy = (error: unknown): boolean =>
  error instanceof Error && error.name === "BrowserAcceptedHistoryBusyError";

/**
 * Browser profile only, before `openAcceptedProjectHistoryReadOnlyInternal`: checkpoint and delete
 * a WAL a crash left in the OPFS pool with the writer open and close the service process runs on
 * restart (`SqliteAcceptedHistoryStore.checkpointBrowserWal`). The caller holds the pool's
 * exclusive writer lock. A quota refusal stays KST_BROWSER_STORAGE_QUOTA_EXCEEDED and an adapter
 * refusal stays KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT; any other failure of the writer open
 * is the failure the read-only open reports. Returns whether a writer open ran.
 */
export function checkpointBrowserAcceptedHistoryWalInternal(
  root: string,
  database: BrowserAcceptedHistoryDatabase,
): boolean {
  try {
    return SqliteAcceptedHistoryStore.checkpointBrowserWal(root, database);
  } catch (error) {
    if (error instanceof BrowserStorageQuotaError || isBrowserHistoryBusy(error)) throw error;
    throw corruptClosure();
  }
}

/**
 * Internal SQLite opener. It is intentionally absent from service package
 * exports: the project-service mutation-lease owner is its sole production
 * caller.
 */
export async function openAcceptedProjectHistoryReadOnlyInternal(
  root: string,
  /** The browser profile's OPFS database; omitted reads the Node file. */
  database?: AcceptedHistoryDatabase,
): Promise<AcceptedProjectHistoryReadOnly> {
  let store: SqliteAcceptedHistoryStore;
  try {
    store = SqliteAcceptedHistoryStore.openReadOnly(root, database);
  } catch (error) {
    if (isBrowserHistoryBusy(error)) throw error;
    throw corruptClosure();
  }
  const history: NativeAcceptedProjectHistory = createAcceptedProjectHistory({ store });
  let recovered: Awaited<ReturnType<typeof history.recover>>;
  try {
    recovered = await history.recover();
  } catch (error) {
    await history.close();
    throw error;
  }
  if (recovered.kind === "held") {
    await history.close();
    throw new AcceptedProjectHistoryRecoveryError(recovered.diagnostics);
  }
  const current =
    recovered.accepted === null
      ? null
      : Object.freeze({
          head: recovered.accepted.head,
          acceptedRevisionId: recovered.accepted.acceptedRevisionId,
          acceptedRecordId: recovered.accepted.acceptedRecordId,
        });
  let closed = false;
  // Export reads the stored closure as written; the importing verifier checks it. An
  // absent record or object, or one that does not decode, is a coded integrity refusal; browser
  // pool refusals keep their own codes, as on open.
  const loadEvidence = async (selector: AcceptedProjectHistoryReadOnlySelector) => {
    try {
      return captureAcceptedHistoryEvidence(store, selector);
    } catch (error) {
      if (error instanceof BrowserStorageQuotaError || isBrowserHistoryBusy(error)) throw error;
      throw integrityRefusal(
        error instanceof AcceptedHistoryEvidenceCaptureError ? error.reason : "corrupt-closure",
      );
    }
  };
  return Object.freeze({
    nativeFilesystem: history.nativeFilesystem,
    currentSelector: () => current,
    readHistoryPage: (input: Parameters<AcceptedProjectHistoryReadOnly["readHistoryPage"]>[0]) =>
      history.readHistoryPage(input),
    readMilestonesPage: (
      input: Parameters<AcceptedProjectHistoryReadOnly["readMilestonesPage"]>[0],
    ) => history.readMilestonesPage(input),
    readMilestoneMembersPage: (
      input: Parameters<AcceptedProjectHistoryReadOnly["readMilestoneMembersPage"]>[0],
    ) => history.readMilestoneMembersPage(input),
    readRevisionAnnotation: (selector: AcceptedProjectRevisionSelectorV2) =>
      history.readRevisionAnnotation(selector),
    readMilestone: (id: string) => history.readMilestone(id),
    readDefaultMilestoneId: () => history.readDefaultMilestoneId(),
    readViewSelection: () => history.readViewSelection(),
    loadAcceptedRevision: async (selector: AcceptedProjectRevisionSelectorV2) => {
      const loaded = await history.loadAcceptedRevision(selector);
      if (loaded.kind === "held") {
        throw new AcceptedProjectHistoryRecoveryError(loaded.diagnostics);
      }
      return loaded.value;
    },
    loadAcceptedRevisionMaterial: async (selector: AcceptedProjectRevisionSelectorV2) => {
      const loaded = await history.loadAcceptedRevision(selector);
      if (loaded.kind === "held") {
        throw new AcceptedProjectHistoryRecoveryError(loaded.diagnostics);
      }
      return Object.freeze({ accepted: loaded.value, material: loaded.material });
    },
    loadEvidence,
    loadUserHistoryEvidence: async (selector: AcceptedProjectHistoryReadOnlySelector) => {
      if (
        current === null ||
        current.acceptedRevisionId !== selector.acceptedRevisionId ||
        current.acceptedRecordId !== selector.acceptedRecordId ||
        current.head.seq !== selector.head.seq
      )
        throw new Error("user-history export requires the current accepted selector");
      const execution = await loadEvidence(selector);
      return Object.freeze({
        revision: 1 as const,
        execution,
        annotations: store.annotations.exportSnapshot(),
      });
    },
    deliveryStatus: () => history.deliveryStatus(),
    newestDeliveredSelector: () => history.newestDeliveredSelector(),
    readCatalogRecords: (digests: readonly string[]) => history.readCatalogRecords(digests),
    close: async () => {
      if (closed) return;
      closed = true;
      await history.close();
    },
  });
}
