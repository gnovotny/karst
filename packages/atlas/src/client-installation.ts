import type { AuthoredSiteAddress } from "./authored-site-roster";
import type { PatchManifest } from "./client-manifest";
import type { ClientRevealParticipant } from "./client-boot";
import type { ReleaseImageId } from "./release-image";
import type { SlotId } from "./site-table";

/**
 * `LoaderDiagnostic` lives in `@karst/client-compiler`
 * (`packages/client-runtime/src/image/patch-loader.ts`), which this package
 * must not import. The diagnostic type is generic so `@karst/atlas` can
 * own the shape without owning the diagnostic vocabulary.
 */

export const SIGNAL_CONTINUITY_MAX_RESETS = 64;
export const MANAGED_RECOVERY_MAX_REMAINING = 64;

export interface ClientInstallationRequestV1 {
  readonly revision: 1;
  readonly manifest: PatchManifest; // carries sourceTarget, applicationPlan and signalPlan
}

export interface SignalContinuityReportV1 {
  // the continuity-reset diagnostic payload
  readonly transferred: number;
  readonly resets: readonly {
    readonly declaration: AuthoredSiteAddress;
    readonly reason: string;
  }[]; // canonical order, at most 64
  readonly totalResets: number;
  readonly truncated: boolean;
  readonly contradictions: number; // KST_SIGNAL_INSTALLATION_INCONSISTENT `single-shot-contradicted`, each also a contradiction diagnostic
}

export type ClientInstallationResultV1<Diagnostic> =
  | {
      readonly kind: "installed";
      readonly imageId: ReleaseImageId;
      readonly landed: readonly SlotId[];
      readonly continuity: SignalContinuityReportV1;
    }
  | {
      readonly kind: "refused"; // preparation; nothing executed, predecessor untouched
      readonly diagnostics: readonly Diagnostic[];
    }
  | {
      readonly kind: "failed"; // a genuine reveal failure
      readonly diagnostics: readonly Diagnostic[];
      readonly recovery: ManagedRecoveryReport;
    };

/** Modules and bindings are prepared; only commit may execute the successor. */
export interface PreparedClientInstallationV1<Diagnostic> {
  /** `participant` joins the reveal (`ClientPatchHandle.commit`). */
  commit(participant?: ClientRevealParticipant): ClientInstallationResultV1<Diagnostic>;
  abort(): void;
}

export interface ManagedRecoveryReport {
  readonly revision: 1;
  readonly sourceImageId: ReleaseImageId; // what was running
  readonly failedTargetImageId: ReleaseImageId; // what failed to install
  readonly outcome:
    | { readonly kind: "restored" } // managed runtime verified consistent; source activation resumed
    | {
        readonly kind: "halted";
        readonly reason: "restoration-not-built" | "restoration-failed";
        readonly haltCode: string; // the existing terminal-halt diagnostic, unchanged
      };
  readonly remaining: {
    readonly entries: readonly RemainingEffect[]; // canonical order, at most 64
    readonly totalKnown: number;
    readonly totalPossible: number;
    readonly truncated: boolean;
  };
}

export interface RemainingEffect {
  readonly certainty: "known" | "possible";
  readonly class:
    | "managed-apply-irreversible" // known: a managed operation ran with no undo
    | "unjournaled-write" // known: an observed signal/store-family write had no journal
    | "unknown-effect"; // possible: an `unknown` effect fact in a body that executed
  readonly module: string;
  readonly site: AuthoredSiteAddress | null;
}
