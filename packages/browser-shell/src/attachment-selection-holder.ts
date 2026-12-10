/**
 * Page-side holder of the installable Attachment Execution Selection.
 *
 * The page records its running base and host incarnation from the selection delivered with the
 * release it installed, and installs every other delivered selection only through
 * `installAttachmentSelectionV1`: same host incarnation, same base, newer epoch. Anything else
 * refuses (KST_PAGE_REFUSED_ATTACHMENT_SELECTION) and the caller refetches the current snapshot. A selection for another base
 * never drops the installed one: the host checks a base when a page asks,
 * so a page still installing that base, or one whose
 * native reveal of it failed and restored its predecessor, keeps running what it has. Nothing here
 * renders or activates attachments; live placement consumes `installed`.
 */
import {
  AttachmentSelectionErrorV1,
  installAttachmentSelectionV1,
  type AttachmentSelectionBaseV1,
  type InstallableAttachmentSelectionV1,
} from "@karst/atlas";

import type { ProjectBrowserAttachmentsV1 } from "./project-browser-protocol.js";

interface AttachmentSelectionPageBasisV1 {
  readonly hostIncarnation: string;
  /** The accepted base of the release this page runs. */
  readonly base: AttachmentSelectionBaseV1;
}

type AttachmentSelectionOfferResultV1 =
  | { readonly kind: "installed"; readonly selection: InstallableAttachmentSelectionV1 }
  /** Refused (KST_PAGE_REFUSED_ATTACHMENT_SELECTION) or no running basis: refetch the current snapshot. */
  | { readonly kind: "refetch"; readonly error?: AttachmentSelectionErrorV1 };

export interface AttachmentSelectionHolderV1 {
  /** The running basis, or null while the installed release carried no selection. */
  readonly basis: AttachmentSelectionPageBasisV1 | null;
  readonly installed: InstallableAttachmentSelectionV1 | null;
  /**
   * True from an in-place release that committed without a selection (`requalify`) until a
   * selection for the release, or none, is adopted: `installed` is still the predecessor's, and
   * the page's programs hold (no settlement, no new environment) until then.
   */
  readonly requalifying: boolean;
  /**
   * The last change dropped the installed selection because the release the page runs has none
   * for it (`adoptRelease(undefined, true)`): its programs close with their state, reported.
   */
  readonly closedByRelease: boolean;
  /**
   * The release this page now runs committed with `attachments` (undefined: none; `closed`: the
   * release's base has none, so the drop is reported). Called in the same synchronous continuation
   * as the release's native reveal (inside an in-place patch's reveal), so a refused reveal never
   * adopts it. Answers the undo a failed reveal runs: it restores the predecessor basis and
   * selection, and notifies when the selection changes back. It ends `requalifying`, notifying.
   */
  adoptRelease(attachments: ProjectBrowserAttachmentsV1 | undefined, closed?: boolean): () => void;
  /**
   * An in-place release committed without its selection: keep `installed` and hold its programs
   * (`requalifying`) until the selection read for the release answers. Answers the undo a failed
   * reveal runs.
   */
  requalify(): () => void;
  /** A selection delivered for the running release (event or snapshot). */
  offer(attachments: ProjectBrowserAttachmentsV1): AttachmentSelectionOfferResultV1;
  /** Called after each change of `installed`; a listener's failure is ignored. */
  subscribe(listener: (installed: InstallableAttachmentSelectionV1 | null) => void): () => void;
}

export function createAttachmentSelectionHolderV1(): AttachmentSelectionHolderV1 {
  let basis: AttachmentSelectionPageBasisV1 | null = null;
  let installed: InstallableAttachmentSelectionV1 | null = null;
  let requalifying = false;
  let closedByRelease = false;
  const listeners = new Set<(installed: InstallableAttachmentSelectionV1 | null) => void>();
  const changed = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener(installed);
      } catch {
        /* an observer cannot affect installation */
      }
    }
  };
  const install = (
    attachments: ProjectBrowserAttachmentsV1,
    page: AttachmentSelectionPageBasisV1,
  ): AttachmentSelectionOfferResultV1 => {
    if (
      installed !== null &&
      installed.selection.selectionId === attachments.selection.selectionId
    ) {
      return Object.freeze({ kind: "installed", selection: installed });
    }
    try {
      const next = installAttachmentSelectionV1(attachments.selection, { ...page, installed });
      installed = next;
      changed();
      return Object.freeze({ kind: "installed", selection: next });
    } catch (error) {
      if (error instanceof AttachmentSelectionErrorV1)
        return Object.freeze({ kind: "refetch", error });
      throw error;
    }
  };
  return Object.freeze({
    get basis() {
      return basis;
    },
    get installed() {
      return installed;
    },
    get requalifying() {
      return requalifying;
    },
    get closedByRelease() {
      return closedByRelease;
    },
    adoptRelease(attachments: ProjectBrowserAttachmentsV1 | undefined, closed = false) {
      const predecessor = { basis, installed, requalifying };
      const undo = (): void => {
        const moved =
          installed !== predecessor.installed || requalifying !== predecessor.requalifying;
        basis = predecessor.basis;
        installed = predecessor.installed;
        requalifying = predecessor.requalifying;
        closedByRelease = false;
        if (moved) changed();
      };
      // A requalification ends with any adoption: the page's programs resume from it.
      const ended = requalifying;
      requalifying = false;
      if (attachments === undefined) {
        const had = installed !== null;
        basis = null;
        installed = null;
        if (had) closedByRelease = closed;
        if (had || ended) changed();
        return undo;
      }
      closedByRelease = false;
      const page = Object.freeze({
        hostIncarnation: attachments.hostIncarnation,
        base: attachments.selection.composition.base,
      });
      const sameBasis =
        basis !== null &&
        basis.hostIncarnation === page.hostIncarnation &&
        JSON.stringify(basis.base) === JSON.stringify(page.base);
      basis = page;
      if (!sameBasis && installed !== null) installed = null;
      // The release's own selection is built for its base, so it installs unless an equal or newer
      // epoch is already installed for that same base (a re-delivered release).
      const before = installed;
      if (install(attachments, page).kind === "refetch" && !sameBasis) changed();
      else if (ended && installed === before) changed();
      return undo;
    },
    requalify() {
      const before = requalifying;
      requalifying = installed !== null;
      closedByRelease = false;
      return () => {
        requalifying = before;
      };
    },
    offer(attachments: ProjectBrowserAttachmentsV1) {
      if (basis === null) return Object.freeze({ kind: "refetch" });
      return install(attachments, basis);
    },
    subscribe(listener: (installed: InstallableAttachmentSelectionV1 | null) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
}
