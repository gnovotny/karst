// Fork support for the project conversation store. Pi owns session parsing; paths stay
// service-private and browser selection uses the persisted session id.
import { conversationStoreDirectory, type HelmSessionCatalogEntry } from "./conversation-store.js";
import { piService } from "./pi-service.js";

export type { HelmSessionCatalogEntry } from "./conversation-store.js";

/** Pi's branch writer creates the fork in the project store without touching the parent. */
export async function branchHelmSession(input: {
  readonly projectRoot: string;
  readonly karstDirectory: string;
  readonly parent: HelmSessionCatalogEntry;
  readonly entryId: string;
}): Promise<{ readonly id: string; readonly path: string; readonly editorText: string }> {
  return piService.call("sessions.branch", {
    projectRoot: input.projectRoot,
    directory: conversationStoreDirectory(input.karstDirectory),
    parent: { id: input.parent.id, path: input.parent.path },
    entryId: input.entryId,
  });
}
