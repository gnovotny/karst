// Copy details: the full ids and counters the History tab does not show (generation, promotion
// cursor, build versions, client image, annotation version), as JSON for the clipboard. The panel
// only writes what these return.

import type {
  BrowserHistoryStatusV1,
  BrowserHistoryValueV1,
} from "@karst/authoring-surface/project-history-browser";
import type { HistoryInstallation } from "./history-status";

type Revision = Extract<BrowserHistoryValueV1, { kind: "revision" }>["revision"];

/** Status's details: the history status as served and what this browser installed. */
export function historyStatusDetails(
  status: BrowserHistoryStatusV1,
  installed: HistoryInstallation,
): string {
  return JSON.stringify({ status, thisBrowser: installed }, null, 2);
}

/**
 * A revision's details: its sequence, both ids, when and how it was accepted, its annotation
 * version and restore source.
 */
export function revisionDetails(revision: Revision): string {
  return JSON.stringify(
    {
      sequence: revision.sequence,
      acceptedRevisionId: revision.accepted.acceptedRevisionId,
      acceptedRecordId: revision.accepted.acceptedRecordId,
      acceptedAt: new Date(revision.acceptedAt).toISOString(),
      origin: revision.origin,
      annotationVersion: revision.version,
      titleSource: revision.titleSource,
      milestoneId: revision.milestoneId,
      restoreProvenance: revision.restoreProvenance,
    },
    null,
    2,
  );
}
