/**
 * The editing page's local preview port (visual editor Stage 4, plan §9.4): how Helm, which shares
 * the document with the running application but owns no install channel, previews a literal edit.
 *
 * Problem: the person types "Quarterly results" into an `h1`'s text field. Helm has the slot the
 * element facts offered and each value, but the store, the agent preview controller and the style
 * registry belong to the browser shell. The shell installs this port on
 * `globalThis[Symbol.for("karst.local-preview.v1")]`, as the page observation is installed, and
 * only while its page runs interpreted application code. Helm reads it with
 * {@link installedLocalPreviewPortV1}; this module holds the contract and no runtime code.
 *
 * Example: `open(slot, "src/App.tsx")`, then `value({kind: "text", text: "Q"})`,
 * `value({kind: "text", text: "Qu"})` in one frame install one candidate showing "Qu" (`installed`).
 * Enter: `commit(value)`, the write, then `outcome(reply)`. The saved release aborts the candidate
 * (`ended` `release`) and, once the reply names that release, the port compares its unit's
 * `moduleId` with the committed candidate's: `reconciled`, or `mismatch` and the port is off.
 */
import type {
  AuthoredSiteRef,
  ClientRevisionBootDiagnostic,
  ObservationProjectReleaseV1,
} from "@karst/atlas";
import type { LocalLiteralSlotV1, LocalLiteralValueV1 } from "@karst/nf-core";

/** Why the runtime refused to install a value; nothing is installed and the saved page shows. */
export interface LocalPreviewRefusalV1 {
  /**
   * `not-running`: the page runs no saved interpreted record; `agent-preview`: an agent preview is
   * open; `stale-unit`: the running unit at the module path is not the slot's; `builder`: the
   * value cannot be a literal of the slot (empty text, a lone surrogate in text, a non-finite number).
   */
  readonly reason: "not-running" | "agent-preview" | "stale-unit" | "builder";
  readonly detail: string;
}

/**
 * Why a candidate ended; the saved page shows. `ended`: `end()`; `no-value`: `value(null)`;
 * `refused`: the next value was refused (`refusal`); `outcome`: the write did not save;
 * `agent-preview`: an agent preview replaced it; `release`: a release installed; `environment`: the
 * page replaced its public environment under the release it runs; `disposed`: the page left.
 */
export type LocalPreviewEndReasonV1 =
  | "ended"
  | "no-value"
  | "refused"
  | "outcome"
  | "agent-preview"
  | "release"
  | "environment"
  | "disposed";

export type LocalPreviewEventV1 =
  /** A candidate renders the latest value; `moduleId` is its unit's. */
  | { readonly kind: "installed"; readonly moduleId: string }
  /**
   * The value could not run in place (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE) or its install threw: the saved page shows, the
   * session stays open for the next value. Not a mismatch.
   */
  | { readonly kind: "failed"; readonly diagnostic: ClientRevisionBootDiagnostic }
  /** The candidate ended; `refusal` only for `refused`, which is also sent when none was open. */
  | {
      readonly kind: "ended";
      readonly reason: LocalPreviewEndReasonV1;
      readonly refusal?: LocalPreviewRefusalV1;
    }
  /** The saved release's unit has the committed candidate's `moduleId`. */
  | { readonly kind: "reconciled"; readonly moduleId: string }
  /** It has another (KST_LOCAL_PREVIEW_MISMATCH): the page shows the release and the port is off for the session. */
  | { readonly kind: "mismatch"; readonly diagnostic: ClientRevisionBootDiagnostic };

/**
 * A write's outcome as the gesture session received it. Helm's served write and refusal replies
 * fit the non-saved arms as they are (`stale` and `locked` are refusals). `saved` names the
 * release that serves the saved revision, as the Stage 1 join resolves the reply's `basis`
 * against history status (`served`): the port keeps no accepted revision ids.
 */
export type LocalPreviewOutcomeV1 =
  | { readonly outcome: "saved"; readonly release: ObservationProjectReleaseV1 }
  | { readonly outcome: "unchanged" | "confirmation-required" | "refused" | "uncertain" };

export type LocalPreviewOpenV1 =
  | { readonly opened: true }
  /** The port is off for the session after a mismatch (KST_LOCAL_PREVIEW_MISMATCH). */
  | { readonly opened: false; readonly diagnostic: ClientRevisionBootDiagnostic };

export interface LocalPreviewPortV1 {
  /**
   * Start previewing `slot` (an element facts slot) of the unit at `modulePath`, ending any
   * candidate of an earlier slot; waiting comparisons stay. Installs nothing until the first value.
   */
  open(slot: LocalLiteralSlotV1, modulePath: string): LocalPreviewOpenV1;
  /**
   * The field's value, or null when it holds none (empty text, `-` in a number field). Values are
   * coalesced to one install per animation frame, the latest winning; null ends the candidate.
   */
  value(value: LocalLiteralValueV1 | null): void;
  /**
   * The person committed `value`: it is installed now if the candidate does not already show it,
   * and its `moduleId` is kept for comparison with the saved release. Every commit is answered by
   * exactly one `outcome`, sent in commit order (one write at a time).
   */
  commit(value: LocalLiteralValueV1): void;
  /**
   * The outcome of the oldest commit not yet answered: `saved` compares once its release installs,
   * whatever was committed since; any other drops that comparison and ends its candidate at once.
   */
  outcome(outcome: LocalPreviewOutcomeV1): void;
  /** End the candidate and the slot (Esc, blur without a change). Waiting comparisons stay. */
  end(): void;
  /** The candidate's rendered elements of `site` (the selected element); empty with no candidate. */
  nodes(site: AuthoredSiteRef): readonly Node[];
  /** Called with each event; returns the unsubscribe. A listener's failure stays its own. */
  subscribe(listener: (event: LocalPreviewEventV1) => void): () => void;
}

/** The global slot the browser shell installs the port on. */
export const LOCAL_PREVIEW_PORT_KEY: unique symbol = Symbol.for("karst.local-preview.v1");

/** The page's local preview port; undefined unless the page runs interpreted application code. */
export function installedLocalPreviewPortV1(): LocalPreviewPortV1 | undefined {
  return (globalThis as Record<symbol, unknown>)[LOCAL_PREVIEW_PORT_KEY] as
    | LocalPreviewPortV1
    | undefined;
}
