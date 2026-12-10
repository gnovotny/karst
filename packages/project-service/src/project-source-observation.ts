/** Complete source observation over one exact accepted history occurrence. */
import type {
  AcceptedProjectHistory,
  AcceptedProjectHistoryWorkReport,
  ProjectSnapshotV3,
} from "@karst/authoring/project-session";
import type {
  AcceptedSourceFileSnapshotV1,
  AcceptedSourceSnapshotV1,
} from "@karst/authoring/project-authoring-wire";
import { sourceContentHash } from "@karst/nf-transform";
import {
  decodeProjectSnapshotV3,
  encodeProjectSnapshotV3,
  validateProjectSnapshotV3,
} from "@karst/authoring/project-session";
import { isPatchObservedSourcePathV1 } from "@karst/authoring-surface/patch-source-observation";
import type { ProjectAuthoringHostV2 } from "./project-authoring-host.js";

export interface ProjectSourceObservationWorkV1 {
  readonly history: AcceptedProjectHistoryWorkReport;
  readonly sourceFilesHashed: number;
  readonly sourceBytesHashed: number;
}

export function createProjectSourceObservation(input: {
  readonly host: Pick<ProjectAuthoringHostV2, "acceptedSnapshot">;
  readonly history: Pick<AcceptedProjectHistory, "loadAcceptedRevision">;
  readonly observeWork?: (work: ProjectSourceObservationWorkV1) => void;
}): (selector?: ProjectSnapshotV3) => Promise<AcceptedSourceSnapshotV1 | null> {
  return async (selector) => {
    const current = selector ?? input.host.acceptedSnapshot();
    if (current === null) return null;
    const snapshot = decodeProjectSnapshotV3(encodeProjectSnapshotV3(current));
    const loaded = await input.history.loadAcceptedRevision(snapshot.accepted);
    let sourceFilesHashed = 0;
    let sourceBytesHashed = 0;
    try {
      if (loaded.kind !== "loaded") return null;
      const accepted = loaded.value;
      validateProjectSnapshotV3(snapshot, accepted);
      const files: AcceptedSourceFileSnapshotV1[] = [];
      // Observation deliberately traverses the complete source population. It
      // does not share the bounded source-read work claim used by mutation.
      for (const file of loaded.material.source.files) {
        if (!isPatchObservedSourcePathV1(file.path)) continue;
        const bytes = Uint8Array.from(file.bytes);
        const contentHash = await sourceContentHash(bytes);
        sourceFilesHashed += 1;
        sourceBytesHashed += bytes.byteLength;
        files.push(Object.freeze({ path: file.path, bytes, contentHash }));
      }
      if (selector === undefined) {
        const latest = input.host.acceptedSnapshot();
        if (latest === null) return null;
        validateProjectSnapshotV3(latest, accepted);
      }
      return Object.freeze({ revision: 1, snapshot, files: Object.freeze(files) });
    } finally {
      input.observeWork?.(
        Object.freeze({ history: loaded.work, sourceFilesHashed, sourceBytesHashed }),
      );
    }
  };
}
