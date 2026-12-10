// Playing a cut-off replay turn again (D27): a reload or restart that kills turn N's Pi leaves the
// chat with prompt N and part of its answer, and the next recorded prompt would diverge. Helm
// rewinds the chat to before prompt N with Rewind's project restore (`conversation-versions.ts`):
// the project goes back to the revision its `karst-revision` record names (no restore when nothing
// was accepted since), then `navigate_tree` to the prompt's entry, then the route forgets the turn's
// checks (`uncheck`), so prompt N is offered again and its results are compared anew. App rows the
// cut-off part wrote stay; a difference they cause stops by D4. Any step that fails (no record, a
// history that does not list it, a restore that is refused or asks the person, a refused rewind)
// stops the replay instead (`REPLAY_INTERRUPTED_NOTICE`). A stop that comes meanwhile (`stopped`:
// a check posted before the repair began, an unanswerable question, the person's Stop; no result
// is checked while it runs) ends the repair before its next step. Plain TS.
import type { HistoryCommandResult } from "./history-channel";
import {
  restoreOffer,
  restoreThenMove,
  type MoveResult,
  type RestoreOffer,
} from "./conversation-versions";

type Listed = Parameters<typeof restoreOffer>[0];

export interface ReplayRepairPorts {
  /** History's revisions, newest first, read until they list the revision; null when not. */
  readonly revisions: (revisionId: string) => Promise<Listed | null>;
  /** Restores `offer`; null when it was cancelled (a restore that asks the person is). */
  readonly restore: (offer: RestoreOffer) => Promise<HistoryCommandResult | null>;
  /** `navigate_tree` to the cut-off prompt's entry. */
  readonly rewind: () => Promise<MoveResult>;
  /** Posts `uncheck` for the turn's first call; true once the route acknowledged it. */
  readonly uncheck: () => Promise<boolean>;
  /** The replay stopped: no further step runs. */
  readonly stopped: () => boolean;
}

/** Whether the cut-off turn is offered again; `revision` is the prompt's record (`rewindRevision`). */
export async function repairCutOffTurn(
  revision: string | null,
  ports: ReplayRepairPorts,
): Promise<boolean> {
  if (revision === null || ports.stopped()) return false;
  const listed = await ports.revisions(revision);
  if (listed === null || ports.stopped()) return false;
  const offer = restoreOffer(listed, revision);
  const result = await restoreThenMove(
    offer === null
      ? null
      : async () => {
          const outcome = await ports.restore(offer);
          // A stop during the restore: no rewind follows.
          return ports.stopped() ? null : outcome;
        },
    ports.rewind,
  );
  return result.move?.ok === true && !ports.stopped() && (await ports.uncheck());
}
