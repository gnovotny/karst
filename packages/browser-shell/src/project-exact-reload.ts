import {
  decodeExactReloadRecord,
  digestExactReloadRecord,
  encodeExactReloadRecord,
  type ClientExactReloadPort,
  type ClientReloadStateCarry,
  type ClientRevisionBootDiagnostic,
  type EncodedExactReloadRecord,
  type ExactReloadIntent,
  type ExactReloadPreparationId,
  type PatchManifest,
  type ReloadScopeId,
} from "@karst/atlas";

import {
  ProjectUiRecoveryUnavailableErrorV1,
  uiRecoveryUnavailableDiagnosticV1,
} from "./project-browser-transport";

/** Reload-target refusals that mean a later release took the target's place. */
const SUPERSEDED: ReadonlySet<string> = new Set(["selection-moved", "missing"]);

export const PROJECT_EXACT_RELOAD_KEY = "karst.project-exact-reload.v1";
/** The release version the host reserved for the pending record; written with it. */
export const PROJECT_EXACT_RELOAD_TARGET_KEY = "karst.project-exact-reload.v1.target";
/**
 * A record its reload document could not use (served another release, or a successor the record
 * does not name), or one `begin` accepted until its boot completes; kept, never re-applied, so it
 * no longer occupies the record slot.
 */
export const PROJECT_EXACT_RELOAD_DISPLACED_KEY = "karst.project-exact-reload.v1.displaced";

/**
 * The reload scope of a project document: its origin. The path is excluded because client-side
 * navigation moves it between the document that writes a record and the one that reloads.
 */
export function projectReloadScope(location: Pick<Location, "origin">): ReloadScopeId {
  return `project-document:${location.origin}` as ReloadScopeId;
}

/** A host-authorized reload target reserved for one preparation. */
export interface ProjectReloadTargetReservation {
  /** The exact release version the next document request is served. */
  readonly versionId: string;
  /** Best-effort release of an unclaimed target after failed preparation. */
  cancel(): void;
}

/** Upper bound on waiting for a report before this module replaces the document. */
export const PROJECT_EXACT_RELOAD_REPORT_SETTLE_MS = 1_500;

/** Wait for a report to settle, bounded; its failure is tolerated. */
async function settleReport(post: () => Promise<unknown> | undefined): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.resolve()
      .then(post)
      .catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PROJECT_EXACT_RELOAD_REPORT_SETTLE_MS);
    }),
  ]);
  clearTimeout(timer);
}

function refusal(reason: string): ClientRevisionBootDiagnostic {
  return Object.freeze({
    code: "KST_RELOAD_STATE_REFUSED",
    fault: "system",
    repairId: "report-system-fault",
    message: `KST_RELOAD_STATE_REFUSED: project exact reload refused (${reason})`,
    params: Object.freeze({ reason }),
  });
}

function inapplicableSuccessor(
  intent: ExactReloadIntent,
  found: string | null,
): ClientRevisionBootDiagnostic {
  return Object.freeze({
    code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
    fault: "system",
    repairId: "report-system-fault",
    message:
      "KST_CLIENT_REVISION_DELIVERY_REFUSED: the successor does not follow this document's image; reloading without state",
    params: Object.freeze({
      kind: "inapplicable",
      imageId: intent.successorImageId,
      fault: "client",
      expected: intent.predecessorImageId,
      found: found ?? "",
    }),
  });
}

/**
 * The admitted publication remains the authority. This tab's storage carries only
 * predecessor identity across document replacement, using the shared closed codec.
 * Both sides verify the exact target; an intervening publication cannot consume it.
 */
export function createProjectExactReload(
  input: Readonly<{
    scope: ReloadScopeId;
    storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
    verifyTarget: (intent: ExactReloadIntent) => Promise<boolean>;
    /**
     * Reserve and verify the host-authorized successor target before the record is written.
     * `undefined` refuses the preparation; a rejection with `ProjectUiRecoveryUnavailableErrorV1`
     * carries the host's reason. Without it, preparation verifies like resolution.
     */
    reserveTarget?: (
      intent: ExactReloadIntent,
    ) => Promise<ProjectReloadTargetReservation | undefined>;
    /**
     * The predecessor image of the successor being prepared when it is the intent's successor
     * (`null` for a predecessor-less image); `undefined` when no such successor is known.
     */
    targetPredecessor?: (intent: ExactReloadIntent) => string | null | undefined;
    replaceDocument: () => void;
    /**
     * Reports a diagnostic this module raises before it replaces the document itself. The reload
     * waits for it to settle (bounded), since a reload started first cancels the report.
     */
    postDiagnostic?: (diagnostic: ClientRevisionBootDiagnostic) => Promise<unknown>;
    preparationId: () => ExactReloadPreparationId;
  }>,
) {
  let issued: EncodedExactReloadRecord | undefined;
  /** Moves the pending record to the displaced slot and frees the record slot and its target. */
  const displace = (encoded: string): void => {
    input.storage.setItem(PROJECT_EXACT_RELOAD_DISPLACED_KEY, encoded);
    if (input.storage.getItem(PROJECT_EXACT_RELOAD_DISPLACED_KEY) !== encoded) {
      throw new TypeError(
        "KST_RELOAD_STATE_REFUSED: project exact reload record could not be displaced; record retained",
      );
    }
    input.storage.removeItem(PROJECT_EXACT_RELOAD_KEY);
    input.storage.removeItem(PROJECT_EXACT_RELOAD_TARGET_KEY);
  };
  let successorRecord: EncodedExactReloadRecord | undefined;
  const port: ClientExactReloadPort = Object.freeze({
    reloadScopeId: input.scope,
    async resolveExactReload(intent: ExactReloadIntent) {
      const found =
        intent.reloadScopeId === input.scope ? input.targetPredecessor?.(intent) : undefined;
      if (found !== undefined && found !== intent.predecessorImageId) {
        // The document missed an intermediate release (e.g. B and C promoted before its feed
        // joined): no state corresponds to the successor, so no record is written and the document
        // is replaced plainly; the gateway serves the active release.
        const diagnostic = inapplicableSuccessor(intent, found);
        await settleReport(() => input.postDiagnostic?.(diagnostic));
        input.replaceDocument();
        return Object.freeze({ ok: false as const, diagnostic });
      }
      return intent.reloadScopeId === input.scope && (await input.verifyTarget(intent))
        ? Object.freeze({ ok: true as const })
        : Object.freeze({ ok: false as const, diagnostic: refusal("preparation-mismatch") });
    },
    async prepareExactReload({
      intent,
      capsule,
    }: Parameters<ClientExactReloadPort["prepareExactReload"]>[0]) {
      if (intent.reloadScopeId !== input.scope) {
        return Object.freeze({ ok: false as const, diagnostic: refusal("preparation-mismatch") });
      }
      try {
        if (input.storage.getItem(PROJECT_EXACT_RELOAD_KEY) !== null) {
          return Object.freeze({ ok: false as const, diagnostic: refusal("slot-occupied") });
        }
      } catch {
        return Object.freeze({ ok: false as const, diagnostic: refusal("storage-refused") });
      }
      let reservation: ProjectReloadTargetReservation | undefined;
      if (input.reserveTarget === undefined) {
        if (!(await input.verifyTarget(intent))) {
          return Object.freeze({ ok: false as const, diagnostic: refusal("preparation-mismatch") });
        }
      } else {
        let refused: unknown;
        reservation = await input.reserveTarget(intent).catch((error: unknown) => {
          refused = error;
          return undefined;
        });
        // A later release took the target's place: nothing failed, and its delivery decides.
        if (
          refused instanceof ProjectUiRecoveryUnavailableErrorV1 &&
          SUPERSEDED.has(refused.reason)
        ) {
          return Object.freeze({
            ok: false as const,
            superseded: true as const,
            diagnostic: uiRecoveryUnavailableDiagnosticV1(refused),
          });
        }
        if (reservation === undefined) {
          return Object.freeze({ ok: false as const, diagnostic: refusal("preparation-mismatch") });
        }
      }
      try {
        if (input.storage.getItem(PROJECT_EXACT_RELOAD_KEY) !== null)
          throw new RangeError("slot-occupied");
        const preparationId = input.preparationId();
        const encoded = encodeExactReloadRecord({ version: 1, preparationId, intent, capsule });
        input.storage.setItem(PROJECT_EXACT_RELOAD_KEY, encoded);
        if (input.storage.getItem(PROJECT_EXACT_RELOAD_KEY) !== encoded)
          throw new Error("storage refused");
        if (reservation === undefined) input.storage.removeItem(PROJECT_EXACT_RELOAD_TARGET_KEY);
        else {
          input.storage.setItem(PROJECT_EXACT_RELOAD_TARGET_KEY, reservation.versionId);
          if (input.storage.getItem(PROJECT_EXACT_RELOAD_TARGET_KEY) !== reservation.versionId) {
            input.storage.removeItem(PROJECT_EXACT_RELOAD_KEY);
            throw new Error("storage refused");
          }
        }
        issued = encoded;
        return Object.freeze({
          ok: true as const,
          preparation: Object.freeze({
            preparationId,
            intent,
            recordDigest: digestExactReloadRecord(encoded),
          }),
        });
      } catch (error) {
        reservation?.cancel();
        return Object.freeze({
          ok: false as const,
          diagnostic: refusal(error instanceof RangeError ? "slot-occupied" : "storage-refused"),
        });
      }
    },
    replaceDocument(preparation: Parameters<ClientExactReloadPort["replaceDocument"]>[0]) {
      const decoded = issued === undefined ? undefined : decodeExactReloadRecord(issued);
      if (
        issued === undefined ||
        !decoded?.ok ||
        input.storage.getItem(PROJECT_EXACT_RELOAD_KEY) !== issued ||
        decoded.record.preparationId !== preparation.preparationId ||
        decoded.record.intent.reloadScopeId !== preparation.intent.reloadScopeId ||
        decoded.record.intent.predecessorImageId !== preparation.intent.predecessorImageId ||
        decoded.record.intent.successorImageId !== preparation.intent.successorImageId ||
        digestExactReloadRecord(issued) !== preparation.recordDigest
      ) {
        throw new TypeError("KST_RELOAD_STATE_REFUSED: project exact reload preparation mismatch");
      }
      input.replaceDocument();
    },
  });
  return Object.freeze({
    port,
    /**
     * Before `begin`: a pending record whose reserved target is not the release this document was
     * served cannot correspond (the per-port target cookie was consumed by another tab, or no
     * target reached this document). The record moves to the displaced slot — kept, never
     * applied — and the served release boots clean with a coded note instead of a dead page.
     */
    reconcileServed(servedVersionId: string): ClientRevisionBootDiagnostic | undefined {
      const encoded = input.storage.getItem(PROJECT_EXACT_RELOAD_KEY);
      const expected = input.storage.getItem(PROJECT_EXACT_RELOAD_TARGET_KEY);
      if (encoded === null || expected === null || expected === servedVersionId) return undefined;
      displace(encoded);
      return Object.freeze({
        code: "KST_RELOAD_RELEASE_MISMATCH",
        fault: "system",
        repairId: "report-system-fault",
        message:
          "KST_RELOAD_RELEASE_MISMATCH: the reload document was served another release than its reserved target",
        params: Object.freeze({
          reason: "served-another-release",
          expectedVersionId: expected,
          servedVersionId,
        }),
      });
    },
    /**
     * Takes the pending record for this document's successor out of the record slot. It is
     * displaced whether accepted or refused, so neither a refused record nor an accepted one whose
     * boot then fails occupies the slot and refuses every later preparation in the tab. A refusal
     * (undecodable, another scope, or another predecessor/successor pair) is thrown after the move.
     */
    begin(manifest: PatchManifest): ClientReloadStateCarry | undefined {
      successorRecord = undefined;
      const encoded = input.storage.getItem(PROJECT_EXACT_RELOAD_KEY);
      if (encoded === null) return undefined;
      const decoded = decodeExactReloadRecord(encoded);
      if (
        !decoded.ok ||
        decoded.record.intent.reloadScopeId !== input.scope ||
        decoded.record.intent.successorImageId !== manifest.imageId ||
        decoded.record.intent.predecessorImageId !== manifest.predecessorImageId
      ) {
        displace(encoded);
        throw new TypeError(
          "KST_RELOAD_STATE_REFUSED: project exact reload successor mismatch; record displaced",
        );
      }
      displace(encoded);
      successorRecord = encoded as EncodedExactReloadRecord;
      const capsule = decoded.record.capsule;
      return Object.freeze({
        port: Object.freeze({
          projectId: input.scope,
          inspect: () => Object.freeze({ outcome: "capsule" as const, capsule }),
          clear: (expected: typeof capsule) =>
            Object.freeze(
              expected === capsule
                ? { outcome: "cleared" as const }
                : { outcome: "refused" as const, reason: "stale-clear" as const },
            ),
        }),
      });
    },
    /** The accepted record's boot committed: its displaced copy is dropped. */
    complete() {
      if (successorRecord === undefined) return;
      if (input.storage.getItem(PROJECT_EXACT_RELOAD_DISPLACED_KEY) === successorRecord) {
        input.storage.removeItem(PROJECT_EXACT_RELOAD_DISPLACED_KEY);
      }
      successorRecord = undefined;
    },
  });
}
