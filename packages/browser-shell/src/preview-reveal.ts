/**
 * Reveal: while a streamed call writes inside a catalog dialog (a `Dialog`, `Sheet`, `Drawer` or
 * `AlertDialog` root) of a component this page mounts, the page holds that dialog open, and closes
 * it when the stream moves on.
 *
 * The host names the elements: `focus.site.reveal`, the disclosure sites enclosing the element the
 * step's newest bytes render, in the focus file's component. This module decides which of them
 * are held and writes them to the runtime's hold record (`@karst/client-runtime` `preview-hold.ts`),
 * which the catalog components read for their own site; it writes no app state.
 *
 * Rules:
 * - Nothing is held unless the page follows the call (`preview-follow.ts`: not after the person
 *   navigated, pressed Stay here or edited a form control on this page; the follower's `stopped`
 *   releases at once), nor while an app request uses the page (its frame is shown): an observation
 *   never sees an element a hold opened.
 * - Every hold ends before a candidate installs and is set again after it: a candidate's own render
 *   never runs inside held content, whose failure would refuse the candidate.
 * - Every hold ends on every revert and before a release installs, so a save renders, and reports
 *   what it rendered, as if no hold had been. A revert also takes down a bar shown for a hold: a
 *   refused paint has no later event that would.
 * - A held element that throws when shown is released for the rest of the call (the record keeps
 *   the call's failed sites).
 * - While an element of this page is held, the follower shows its bar (`shown`), so the person can
 *   press Stay here: the page is fenced under a partial preview and offers no other way out.
 */
import { previewHoldSiteV1, type PreviewHoldRecordV1 } from "@karst/client-runtime/preview-hold";

import type { PreviewFocusV1 } from "./preview-focus";

/** What the preview controller tells the reveal. */
export interface PreviewRevealV1 {
  /** A candidate is about to install: hold nothing; the paint after it says what is held. */
  release(): void;
  /** The preview reverted, or its library left: hold nothing, and no element is held any more. */
  reverted(): void;
  /** Call `callId`'s candidate is installed and the follower knows it; `focus` is what it wrote. */
  painted(callId: string | undefined, focus: PreviewFocusV1 | undefined): void;
}

export function createPreviewReveal(input: {
  readonly holds: Pick<PreviewHoldRecordV1, "set" | "release">;
  /** Whether the page follows the call last painted (`createPreviewFollower` `following`). */
  readonly following: () => boolean;
  /**
   * Whether an element of this page is held after a paint, and false at a revert and when an app
   * request takes the page (`createPreviewFollower` `revealing`). The release before an install
   * tells nothing: the paint after it does.
   */
  readonly shown?: (held: boolean) => void;
}): PreviewRevealV1 & {
  /** An app request's frame was shown (true) or hidden: nothing is held while one is shown. */
  observing(shown: boolean): void;
} {
  let observed = false;
  return Object.freeze({
    release(): void {
      input.holds.release();
    },
    reverted(): void {
      input.holds.release();
      input.shown?.(false);
    },
    painted(callId: string | undefined, focus: PreviewFocusV1 | undefined): void {
      const site = focus?.site;
      if (
        callId === undefined ||
        focus === undefined ||
        site?.reveal === undefined ||
        observed ||
        !input.following()
      ) {
        input.holds.release();
        input.shown?.(false);
        return;
      }
      input.shown?.(
        input.holds.set(
          callId,
          site.reveal.map((id) => previewHoldSiteV1(focus.path, site.component, id)),
        ),
      );
    },
    observing(shown: boolean): void {
      observed = shown;
      if (!shown) return;
      input.holds.release();
      input.shown?.(false);
    },
  });
}
