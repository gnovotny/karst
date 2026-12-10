/**
 * Project activity events. Owners emit after a transition is durable or
 * settled; subscribers stamp and format. Events are small plain data: no timestamps, no
 * presentation text, and never an agent credential.
 */
import type { ConversationPresetId } from "./conversation-policy.js";

/**
 * Where `karst start` appends every event, under the project root. The service reads its tail for
 * Helm's Logs tab; the application's own output is not in it.
 */
export const PROJECT_ACTIVITY_LOG_RELATIVE_PATH = ".karst/logs/activity.log";

export interface ProjectActivityDiagnosticV1 {
  readonly code: string;
  readonly fault?: "user" | "system";
  readonly message: string;
  readonly repair?: Readonly<{ id: string; params?: unknown }>;
}

/** The accepted revision a delivery event is about; `revision` is the accepted head `seq`. */
export interface ProjectActivityRevisionV1 {
  readonly revision: number;
  readonly acceptedRecordId: string;
}

/** A UI plan region: the declaration slot and its site occurrence. */
export interface ProjectActivityUiBoundaryV1 {
  readonly declarationSlot: string;
  readonly siteId: string;
}

export type ProjectActivityDeliveryStageV1 =
  | "source-synchronizing"
  | "publication-pending"
  | "lifecycle-pending"
  | "promotion-pending";

export type ProjectActivityConfirmationSourceV1 =
  | "workspace"
  | "agent-working-draft"
  | "database-cleanup"
  | "dependency-change";

export type ProjectActivityEventV1 =
  | (ProjectActivityRevisionV1 & {
      readonly kind: "delivery-started";
      readonly acceptedRevisionId: string;
      /** History's short hash length once this revision is accepted (`shortRevisionId`). */
      readonly shortLength: number;
    })
  | (ProjectActivityRevisionV1 & {
      readonly kind: "delivery-step";
      readonly step: "source-synchronized" | "published" | "application-active";
      readonly elapsedMs: number;
    })
  | (ProjectActivityRevisionV1 & {
      readonly kind: "serving";
      readonly acceptedRevisionId: string;
      readonly acceptedHead: Readonly<{
        sessionId: string;
        walEpoch: string;
        seq: number;
        projectId: string;
      }>;
      readonly publicationRef: string;
      readonly versionId: string;
      /** The promotion record's cursor: a restart re-serves the revision under a new one. */
      readonly promotionCursor: Readonly<{ epoch: string; seq: number }>;
    })
  | (ProjectActivityRevisionV1 & {
      readonly kind: "delivery-held";
      readonly stage: ProjectActivityDeliveryStageV1;
      readonly diagnostic: ProjectActivityDiagnosticV1;
      /**
       * Serving refused this promotion and kept the release before it: the hold outlives a
       * `serving` for this cursor and projects over a `served` status for its record.
       */
      readonly refusedPromotion?: Readonly<{ epoch: string; seq: number }>;
      /** The accepted record current when this one was held: a newer one took its place. */
      readonly supersededBy?: string;
    })
  | {
      readonly kind: "workspace-status";
      readonly phase: string;
      readonly diagnostics: readonly ProjectActivityDiagnosticV1[];
    }
  | {
      readonly kind: "authoring-refused";
      readonly outcome: "refused" | "stale" | "reconciling";
      readonly operationId?: string;
      readonly diagnostics: readonly ProjectActivityDiagnosticV1[];
    }
  | {
      readonly kind: "history-metadata-settled";
      readonly operationId: string;
      readonly operation:
        | "create-milestone"
        | "edit-milestone"
        | "complete-milestone"
        | "reopen-milestone"
        | "delete-milestone"
        | "set-default-milestone"
        | "annotate-revision";
      readonly observationVersion: number;
    }
  | {
      readonly kind: "confirmation-required";
      readonly source: ProjectActivityConfirmationSourceV1;
      /** The id `karst confirm` takes. */
      readonly operationId: string;
      readonly reasons?: readonly string[];
      /** Misfits the person answers with one choice each; absent when none are listed. */
      readonly misfits?: number;
      /** Rename questions answered with one answer each; absent when none are listed. */
      readonly renameQuestions?: number;
    }
  | {
      readonly kind: "confirmation-resolved";
      readonly source: ProjectActivityConfirmationSourceV1;
      readonly operationId: string;
      /** `confirmed`: `karst confirm` was accepted. `cleared`: the hold ended another way. */
      readonly resolution: "confirmed" | "cleared";
    }
  | {
      /** Every attachment, terminal or service conversation. */
      readonly kind: "agent-attached";
      readonly attachmentId: string;
      /** The service conversation the grant serves; absent for a terminal attachment. */
      readonly conversation?: string;
      readonly preset: ConversationPresetId;
      /** The instruction options the grant's prompt composed with, sorted; `[]` the default prompt. */
      readonly instructionSet: readonly string[];
      /** The grant's prompt digest; `logs/agent-prompts/<hex>.md` holds those bytes. */
      readonly promptDigest: `sha256:${string}`;
    }
  | {
      readonly kind: "agent-detached";
      readonly attachmentId: string;
      readonly conversation?: string;
      readonly preset: ConversationPresetId;
      readonly reason: "detached" | "disconnected";
    }
  | {
      /** A service conversation's turn or run began or stopped holding the agent writer: Helm's edit lock. */
      readonly kind: "agent-editing";
      readonly editing: boolean;
    }
  | {
      readonly kind: "host-process";
      readonly disposition: "created" | "reused";
      readonly processId?: number;
    }
  | { readonly kind: "browser-release-broadcast"; readonly browsers: number }
  | {
      /** A report accepted from one browser; publication may name a different release. */
      readonly kind: "browser-client-state";
      readonly browserClientId: string;
      readonly projectId: string;
      readonly candidateVersionId: string;
      readonly cursor: Readonly<{ epoch: string; seq: number }>;
      /**
       * `held` is final for that candidate. `reloading` is transient: the document is being
       * replaced to install the candidate, and the replacement reports `installed` with
       * `reloadedFrom` naming this browser.
       */
      readonly outcome: "installed" | "held" | "reloading";
      /** Installed candidate, or the predecessor the held browser says is still mounted. */
      readonly runningVersionId?: string;
      /** `reloading` only: why the candidate did not install in place. */
      readonly reason?: string;
      /** `reloading` only: a stop during an unsaved agent preview step caused it. */
      readonly preview?: true;
      /** `installed` only: the browser whose reload this document is. */
      readonly reloadedFrom?: string;
      /** `installed` only: this browser's first install; later installs update it in place. */
      readonly attached?: true;
      /**
       * `installed` only: whole milliseconds from the gateway first issuing the cursor to this
       * client to its `installed` post arriving; absent when the client holds no issue time.
       */
      readonly issuedToInstalledMs?: number;
      /**
       * `installed` only, as the page posted them: the time from its code taking the cursor to
       * having applied it (the install's fetches included), and its visibility then.
       */
      readonly receivedToAppliedMs?: number;
      readonly visibility?: "visible" | "hidden";
      /**
       * `installed` only, as the page posted it: the longest long animation frame running when
       * its code took the cursor, or ended within the second before; 0 when none.
       */
      readonly blockedBeforeReceivedMs?: number;
    }
  | {
      /**
       * `delivery.ssr` is enabled but the active image has no bound UI plan (e.g. just
       * flipped on, or restarted before a revision recompiled with SSR).
       * Document requests serve CSR; this observation is emitted once per
       * activation/promotion transition while it applies and stops once an
       * active image carries a bound UI plan, never per request.
       */
      readonly kind: "ssr-pending-activation";
      readonly diagnostic: ProjectActivityDiagnosticV1;
    }
  | {
      /**
       * An issued SSR bootstrap did not deliver server-rendered UI
       * (`docs/specs/client-delivery.md#server-rendering`).
       * `failure-document`: the HTTP 500 failure document (authority refusal, invalid binding,
       * deadline, ineligible failure); `csr-fallback`: an eligible failure outside every
       * recoverable boundary served the exact-image client render; `refused-after-shell`: the
       * refused bootstrap, KST_SSR_REFUSED_AFTER_SHELL with the refusing code as its `cause`, emitted once;
       * `incomplete`: a streamed document ended without its terminal carrier (the host's answer
       * broke off, its byte bound, the render deadline's backstop for a slow reader), so the browser
       * classifies it incomplete. `boundary` is the refused section when one is known.
       */
      readonly kind: "ui-bootstrap-failed";
      readonly attemptId: string;
      readonly outcome: "failure-document" | "csr-fallback" | "refused-after-shell" | "incomplete";
      readonly boundary: ProjectActivityUiBoundaryV1 | null;
      readonly diagnostic: ProjectActivityDiagnosticV1;
    }
  | {
      /**
       * One async section failed during SSR and the document carries its failed-fragment
       * marker. Emitted at document completion with the original server failure; a later browser
       * recovery never retracts it. `fragmentId` is the Solid hydration id the recovery report names.
       */
      readonly kind: "ui-bootstrap-fragment-failed";
      readonly attemptId: string;
      readonly boundary: ProjectActivityUiBoundaryV1;
      readonly fragmentId: string;
      readonly diagnostic: ProjectActivityDiagnosticV1;
    }
  | {
      /** An authored error owner rendered its fallback during SSR; reported, never recovered. */
      readonly kind: "ui-bootstrap-handled-error";
      readonly attemptId: string;
      readonly boundary: ProjectActivityUiBoundaryV1 | null;
      readonly diagnostic: ProjectActivityDiagnosticV1;
    }
  | {
      /**
       * The recovery outcome of one failed fragment, emitted at most once per fragment.
       * `recovered` follows only an accepted browser report; `unconfirmed`: the recovery window
       * closed (60 s after document completion, a terminal attempt or a gateway reset) without a
       * report.
       */
      readonly kind: "ui-bootstrap-recovery";
      readonly attemptId: string;
      readonly boundary: ProjectActivityUiBoundaryV1;
      readonly fragmentId: string;
      readonly outcome: "recovered" | "unconfirmed";
    }
  | {
      /**
       * A coded diagnostic the browser reported and the gateway accepted (hydration KST_HYDRATION_FAILED,
       * bootstrap acceptance KST_SSR_DOCUMENT_NOT_ACCEPTED, client boot/patch faults). `attemptId` names the issued
       * bootstrap when the report was attempt-scoped; `params` are the diagnostic's closed params.
       * `page` is the reporting document's pathname, without query or fragment. Any caller can
       * write a report, so the gateway cleans the fields Karst quotes (`page`, the message, the
       * repair id, the `slot`, `declaration`, `causeMessage` and `detail` params) and cuts each
       * (`quotedDiagnosticText` in `gateway/feed.ts`); `causeCode` is a `KST_` code.
       */
      readonly kind: "browser-diagnostic";
      readonly browserClientId: string;
      readonly projectId: string;
      readonly versionId: string;
      readonly publicationRef: string;
      readonly attemptId?: string;
      readonly fault: "user" | "system";
      readonly page?: string;
      readonly params: Readonly<Record<string, unknown>>;
      readonly diagnostic: ProjectActivityDiagnosticV1;
      /** The page reported it of an unsaved agent preview step, not of its release. */
      readonly preview?: true;
    }
  | {
      /**
       * A dependency change: an operation, a change observed on disk, or a
       * restore. `started` when its transaction begins; then `accepted` once the service serves
       * `dependencyIdentity` (the revision recording the files is accepted), `unchanged` when the
       * files already held the change, `refused` with the diagnostic after the kept files were
       * written back, `declined` or `superseded` for a held change that never installed, and
       * `held` with the diagnostic of a change that could not run (a failed install, a historical
       * view) and is tried again.
       */
      readonly kind: "dependency-change";
      readonly outcome:
        | "started"
        | "accepted"
        | "unchanged"
        | "refused"
        | "declined"
        | "superseded"
        | "held";
      readonly changeId: string;
      readonly origin: "add" | "remove" | "update" | "observed" | "restore" | "vendor";
      readonly dependencyIdentity?: string;
      readonly diagnostic?: ProjectActivityDiagnosticV1;
      /** Coded warnings of an accepted change (KST_INSTALL_SCRIPT_SKIPPED skipped install script, KST_PEER_EXCLUDES_RELEASE_VERSION peer range, KST_RELEASE_PIN_OUTSIDE_RANGE closure pin outside a range). */
      readonly warnings?: readonly ProjectActivityDiagnosticV1[];
    }
  | {
      readonly kind: "note";
      readonly component: string;
      readonly level: "info" | "warn" | "error";
      readonly message: string;
      readonly detail?: unknown;
    };

export type ProjectActivityEmit = (event: ProjectActivityEventV1) => void;

export interface ProjectActivityBus {
  readonly emit: ProjectActivityEmit;
  subscribe(listener: ProjectActivityEmit): () => void;
}

export function createProjectActivityBus(): ProjectActivityBus {
  const listeners = new Set<ProjectActivityEmit>();
  return Object.freeze({
    emit(event: ProjectActivityEventV1): void {
      const frozen = Object.freeze(event);
      for (const listener of [...listeners]) {
        try {
          listener(frozen);
        } catch {
          // A listener cannot affect the emitting owner or another listener.
        }
      }
    },
    subscribe(listener: ProjectActivityEmit): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
}
