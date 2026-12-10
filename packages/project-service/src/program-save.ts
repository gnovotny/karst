/**
 * Saving an ephemeral program.
 *
 * One save holds, outermost first:
 * - the lifetimes gate (`lifetimes.saving`), so a Discard or `release` arriving meanwhile waits for
 *   it and then finds a durable program (or, after a refused save, the live one it ends);
 * - the program's target queue turn, so an edit queued from another conversation runs afterwards
 *   against the saved head, through the durable path; the save itself uses no queued operation;
 * - the program's write lock in the program service (`saveEphemeral`), which every other write
 *   takes too, so no write lands in the memory store while its chain is copied and dropped.
 *
 * Under all three the service requalifies the head, writes the chain, then calls `moveAuthoring`
 * to move the cached target owner's drafts, bases, evidence and invocation results to the durable
 * backings, then drops the lifetime record without ending the program.
 *
 * Then, still holding the gate and the queue turn but no longer the write lock, `saved` makes the
 * program's attachment entry durable. It runs after every attempt, since a
 * retry can complete an earlier uncertain save whatever it answers, and acts only once the pointer
 * committed and the program's store is the durable one, so the attachment facts never name a
 * program whose head is not durable: a crash before it loses only the entry (the program is saved,
 * unattached at restart), never the reverse. It runs after the write lock because the store that holds the
 * program changes only when the lock's last step drops the live record, and so that no attachment
 * succession queued ahead of it waits on a lock the save holds.
 *
 * `settle` is the lifetimes `resolveSave` port: an end of a program whose save ended uncertain
 * first resolves it from the durable store under the same queue turn and lock.
 */
import type { SourceTargetQueueV1 } from "./source-target-authoring.js";
import type { ProgramLifetimes } from "./program-lifetimes.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import type { ProgramRevisionId } from "./program-records.js";
import type { ProgramService, ProgramSubmissionResult } from "./program-service.js";

export interface ProgramSaverPorts {
  readonly queue: SourceTargetQueueV1;
  readonly lifetimes: Pick<ProgramLifetimes, "saving">;
  readonly service: Pick<ProgramService, "saveEphemeral" | "saveUncertain" | "settleSave">;
  /**
   * Move the program's cached authoring state to the durable backings and swap its cached target
   * owner to them. Runs holding the queue turn and the write lock, after the pointer committed;
   * it reports its own failures (the save stands either way) and never queues a target operation.
   */
  readonly moveAuthoring: (programId: ProgramId) => Promise<void>;
  /**
   * Called after every save attempt and settlement: when the program is durable now (its save
   * committed, possibly by an earlier attempt), make its attachment entry durable; otherwise it
   * changes nothing. Reports its own failures; the save stands either way.
   */
  readonly saved: (programId: ProgramId) => Promise<void>;
}

export interface ProgramSaver {
  /** `save_program`, the panel's Save and the provider's `save`; see `saveEphemeral`. */
  save(request: {
    readonly programId: ProgramId;
    readonly expectedHead: ProgramRevisionId;
  }): Promise<ProgramSubmissionResult>;
  /** Resolve an uncertain save of the program before it ends; a store fault is thrown. */
  settle(programId: ProgramId): Promise<void>;
}

export function createProgramSaver(ports: ProgramSaverPorts): ProgramSaver {
  const turn = <T>(programId: ProgramId, action: () => Promise<T>) =>
    ports.queue.run({ kind: "program", programId }, action);
  const move = (programId: ProgramId) => () => ports.moveAuthoring(programId);
  return Object.freeze({
    save(request: { readonly programId: ProgramId; readonly expectedHead: ProgramRevisionId }) {
      return ports.lifetimes.saving(request.programId, () =>
        turn(request.programId, async () => {
          const result = await ports.service.saveEphemeral(request, move(request.programId));
          // Whatever it answers: a retry naming another head can complete an earlier uncertain save
          // and answer `already-durable`. `saved` acts only when the program's store is durable.
          await ports.saved(request.programId);
          return result;
        }),
      );
    },
    async settle(programId: ProgramId) {
      if (!ports.service.saveUncertain(programId)) return;
      await turn(programId, async () => {
        await ports.service.settleSave(programId, move(programId));
        await ports.saved(programId);
      });
    },
  });
}
