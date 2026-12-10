/**
 * Lifetime records of ephemeral programs.
 *
 * One record per live ephemeral program, held in memory by the project service; mounts and
 * browsers only observe it. A program ends through Helm's Discard (`discarded`),
 * the application provider's `release` (`released`), its program grace (`closed`) or a restart.
 * Ending one program never ends another, and a program ends at most once: a repeated end reports
 * KST_PROGRAM_ENDED and emits nothing.
 *
 * References. A program the application created (`start` with origin `application`) counts its
 * references (`reference`): each live client activation of it, each Helm view of it a client holds
 * open, and each client that requested or joined its running run. While it has none, the program
 * grace runs; a new reference cancels it, and at expiry the program ends `closed`, unless a page
 * opened it while that end waited for a save. An expiry whose end did not end the program starts
 * the grace again. It starts with none, so a program nothing opens ends a grace after its start.
 * Programs Helm or an attached agent created count nothing and end only through Discard,
 * `release` or a restart. Saving and ending drop the count with the record.
 *
 * Restart is not an event. The records are memory-only, so a new service process starts with
 * none; every program that was live is then ended. Its durable marker (`marked`, the ID registry
 * in `program-ids.ts`) tells such an ID apart from one that never existed: it reports
 * KST_PROGRAM_ENDED `restart`, not KST_PROGRAM_HEAD_CONFLICT `missing`.
 *
 * Teardown is not observation. Each owner of program-held state registers a
 * `teardown` step: the generation run, previews, server activations, the in-memory program and
 * its authoring state, and the change event that stops mounts. `end` removes the record, then
 * starts every step at once and answers without waiting for them (server activations drain under
 * their own deadlines); `teardown` in the result settles when they all have and lists the
 * failures, each also reported to `teardownFailed`. A step's failure, thrown or rejected, never
 * stops another step and never escapes as an unhandled rejection.
 *
 * Observers (`subscribe`) hear `ended` after the steps started; an observer's failure is
 * swallowed.
 *
 * Saving drops a record without ending it (`saved`): no teardown, no event. A save runs
 * through `saving`, a per-program gate: an `end` arriving meanwhile waits for every gate of the
 * program before its lookup and removal, then asks `resolveSave` to settle a save whose durable
 * write stayed uncertain, so it never ends a program whose durable head may already exist. An end
 * is recorded as in flight from its call, and a save arriving meanwhile waits for it before it
 * starts: it then finds the program ended (or saved by `resolveSave`), never a record the end is
 * about to remove. Ends of one program run one after another, so a program ends once.
 */
import type { ProgramDiagnosticV1 } from "@karst/authoring-surface/program-contract";

import type { ProgramId } from "@karst/authoring-surface/program-id";
import type { ProgramRunOrigin } from "./program-generation-store.js";
import { PROGRAM_HEAD_CONFLICT, ProgramStoreError, type ProgramStore } from "./program-store.js";
import {
  systemProjectBootstrapClock,
  type ProjectBootstrapClock,
} from "./project-bootstrap-lifetime.js";

/** KST_PROGRAM_ENDED: the named ephemeral program no longer exists. */
const PROGRAM_ENDED = "KST_PROGRAM_ENDED" as const;

/** How long an application-created program lives with no reference: 10 minutes. */
export const PROGRAM_GRACE_MS = 600_000;

/** How a live ephemeral program is ended in this process; `closed`: its program grace ran out. */
type ProgramEndCause = "discarded" | "released" | "closed";
/** KST_PROGRAM_ENDED `reason`: an end cause, or a restart that ended every unsaved program. */
export type ProgramEndedReason = ProgramEndCause | "restart";

export type ProgramLifetimeChange = {
  readonly kind: "ended";
  readonly programId: ProgramId;
  readonly cause: ProgramEndCause;
  /** The KST_PROGRAM_ENDED every later reference to the program reports. */
  readonly diagnostic: ProgramDiagnosticV1;
};

/** One owner's failed teardown step of an ended program. */
interface ProgramTeardownFailure {
  readonly programId: ProgramId;
  /** The owner that registered the step. */
  readonly owner: string;
  readonly error: unknown;
}

/** One owner's teardown of an ended program; it may finish asynchronously. */
type ProgramTeardownStep = (change: ProgramLifetimeChange) => void | Promise<void>;

/**
 * `ephemeral`: this call ended the program; its record is gone and every teardown step started.
 * `teardown` settles (never rejects) when all have, with their failures. `durable`: the program is
 * saved, so nothing changed. Refusals: KST_PROGRAM_ENDED (already ended), KST_PROGRAM_HEAD_CONFLICT `missing` (no such
 * program), or the durable store's fault while reading the head.
 */
type ProgramEndResult =
  | {
      readonly ok: true;
      readonly programId: ProgramId;
      readonly persistence: "ephemeral";
      readonly teardown: Promise<readonly ProgramTeardownFailure[]>;
    }
  | { readonly ok: true; readonly programId: ProgramId; readonly persistence: "durable" }
  | {
      readonly ok: false;
      readonly programId: ProgramId;
      readonly diagnostic: ProgramDiagnosticV1;
    };

export interface ProgramLifetimesPorts {
  /** The durable store; a program with a head there is saved, which overrides any end. */
  readonly durable: Pick<ProgramStore<unknown>, "open">;
  /** The ID carries an ephemeral marker; late-bound, because the ID registry reads these records. */
  readonly marked?: (programId: ProgramId) => boolean;
  /** Reports each failed teardown step as it fails (the runtime records it for status). */
  readonly teardownFailed?: (failure: ProgramTeardownFailure) => void;
  /**
   * Late-bound: settle a save of the program whose durable write stayed uncertain,
   * after the gates passed and before `end` decides. Throwing the store's error refuses the end.
   */
  readonly resolveSave?: (programId: ProgramId) => Promise<void>;
  /** Schedules the program grace; the system clock when absent. */
  readonly clock?: ProjectBootstrapClock;
  /** The program grace; {@link PROGRAM_GRACE_MS} when absent. */
  readonly programGraceMs?: number;
}

export interface ProgramLifetimes {
  /**
   * Opens the record of a newly created ephemeral program; with origin `application` it counts
   * references, and its program grace starts now. Throws when the ID is already live or ended in
   * this process: an ephemeral ID is never reused or revived.
   */
  start(programId: ProgramId, origin?: ProgramRunOrigin): void;
  /**
   * Take one reference to the program; the answer releases it (again: nothing). A program that
   * counts no references, or has no live record, holds nothing.
   */
  reference(programId: ProgramId): () => void;
  /** The program has a live record. */
  has(programId: ProgramId): boolean;
  /** KST_PROGRAM_ENDED for a program ended in this process, else null (a restart's ends are the ID registry's). */
  ended(programId: ProgramId): ProgramDiagnosticV1 | null;
  /** Discard (`discarded`), `release` (`released`) or the program grace (`closed`); see {@link ProgramEndResult}. */
  end(programId: ProgramId, cause: ProgramEndCause): Promise<ProgramEndResult>;
  /**
   * Discard a refused fresh create synchronously. The caller holds its target queue and ID write
   * lock and has proved no settled/durable head, dirty draft, pending mutation or uncertain save.
   * Never waits for saving gates: a save queued behind that target turn must observe the end.
   */
  discardUnsettled(programId: ProgramId): boolean;
  /**
   * Run a save of the program behind its gate: an `end` arriving meanwhile waits for
   * it to settle.
   */
  saving<T>(programId: ProgramId, save: () => Promise<T>): Promise<T>;
  /**
   * The program was saved: drop its live record without ending it. No teardown runs and
   * no event is emitted; it is a durable program from now on. False when it was not live.
   */
  saved(programId: ProgramId): boolean;
  /** Register `owner`'s teardown step, run by every later end. Returns its removal. */
  teardown(owner: string, step: ProgramTeardownStep): () => void;
  subscribe(listener: (change: ProgramLifetimeChange) => void): () => void;
}

export function programEndedDiagnostic(
  programId: ProgramId,
  reason: ProgramEndedReason,
): ProgramDiagnosticV1 {
  const how =
    reason === "restart"
      ? "the service restarted before it was saved"
      : reason === "discarded"
        ? "it was discarded"
        : reason === "closed"
          ? "no page had it open for 10 minutes"
          : "it was released";
  return Object.freeze({
    code: PROGRAM_ENDED,
    fault: "user" as const,
    message: `Program ${programId} has ended because ${how}; generate a fresh program`,
    repair: Object.freeze({
      id: "generate-fresh-program",
      params: Object.freeze({ reason, programId }),
    }),
  });
}

function programMissing(programId: ProgramId): ProgramDiagnosticV1 {
  return Object.freeze({
    code: PROGRAM_HEAD_CONFLICT,
    fault: "user" as const,
    message: `Program ${programId} does not exist`,
    repair: Object.freeze({
      id: "refresh-program-head",
      params: Object.freeze({ reason: "missing", programId, currentHead: null }),
    }),
  });
}

export function createProgramLifetimes(ports: ProgramLifetimesPorts): ProgramLifetimes {
  /** Programs with a live record. */
  const live = new Set<ProgramId>();
  /** Programs ended in this process, with the KST_PROGRAM_ENDED they report. */
  const ended = new Map<ProgramId, ProgramDiagnosticV1>();
  const listeners = new Set<(change: ProgramLifetimeChange) => void>();
  const steps = new Set<{ readonly owner: string; readonly step: ProgramTeardownStep }>();
  /** Saves in flight per program. */
  const gates = new Map<ProgramId, Set<Promise<unknown>>>();
  /** The latest end in flight per program; it settles after every earlier one. */
  const ending = new Map<ProgramId, Promise<unknown>>();
  /** Live application-created programs: their reference count and running grace. */
  const counted = new Map<ProgramId, { references: number; cancel: (() => void) | undefined }>();
  const clock = ports.clock ?? systemProjectBootstrapClock;
  const graceMs = ports.programGraceMs ?? PROGRAM_GRACE_MS;

  /** Start the program grace of an unreferenced program. */
  function idle(
    programId: ProgramId,
    count: { references: number; cancel: (() => void) | undefined },
  ): void {
    count.cancel = clock.schedule(graceMs, () => {
      count.cancel = undefined;
      if (counted.get(programId) !== count) return;
      // An end that did not end the program (a refused save settlement, a throw) leaves it
      // unreferenced: its grace starts again. A reference taken while the end waited keeps the
      // program, also one already released: its release started a fresh grace. Teardown
      // failures reach `teardownFailed`.
      const again = () => {
        if (
          counted.get(programId) === count &&
          count.references === 0 &&
          count.cancel === undefined
        )
          idle(programId, count);
      };
      void queueEnd(
        programId,
        "closed",
        () => count.references > 0 || count.cancel !== undefined,
      ).then(again, again);
    });
  }

  /** Saving or ending: the count and its grace go with the record. */
  function uncount(programId: ProgramId): void {
    counted.get(programId)?.cancel?.();
    counted.delete(programId);
  }

  function emit(change: ProgramLifetimeChange): void {
    for (const listener of [...listeners]) {
      try {
        listener(change);
      } catch {
        /* An observer cannot affect the record or another observer. */
      }
    }
  }

  /** Start every step; the answer settles when all have, with their failures, and never rejects. */
  function tearDown(change: ProgramLifetimeChange): Promise<readonly ProgramTeardownFailure[]> {
    const failures: ProgramTeardownFailure[] = [];
    const failed = (owner: string, error: unknown): void => {
      const failure = Object.freeze({ programId: change.programId, owner, error });
      failures.push(failure);
      try {
        ports.teardownFailed?.(failure);
      } catch {
        /* The failure stays in the result. */
      }
    };
    const running: Promise<void>[] = [];
    for (const { owner, step } of [...steps]) {
      try {
        const done = step(change);
        if (done !== undefined)
          running.push(
            Promise.resolve(done).then(
              () => undefined,
              (error: unknown) => failed(owner, error),
            ),
          );
      } catch (error) {
        failed(owner, error);
      }
    }
    return Promise.all(running).then(() => Object.freeze([...failures]));
  }

  function endLive(programId: ProgramId, cause: ProgramEndCause) {
    if (!live.delete(programId)) return null;
    uncount(programId);
    const diagnostic = programEndedDiagnostic(programId, cause);
    ended.set(programId, diagnostic);
    const change: ProgramLifetimeChange = Object.freeze({
      kind: "ended",
      programId,
      cause,
      diagnostic,
    });
    const teardown = tearDown(change);
    emit(change);
    return Object.freeze({
      ok: true as const,
      programId,
      persistence: "ephemeral" as const,
      teardown,
    });
  }

  /**
   * One end, after any earlier end of the program answered. `opened`: a grace's end, kept when a
   * page opened the program while it waited.
   */
  async function endAfter(
    prior: Promise<unknown> | undefined,
    programId: ProgramId,
    cause: ProgramEndCause,
    opened?: () => boolean,
  ): Promise<ProgramEndResult | "kept"> {
    await prior;
    // A save in flight settles first; a later one queues behind this end's answer.
    for (let held = gates.get(programId); held !== undefined; held = gates.get(programId))
      await Promise.all([...held]);
    try {
      await ports.resolveSave?.(programId);
    } catch (error) {
      if (error instanceof ProgramStoreError)
        return Object.freeze({ ok: false as const, programId, diagnostic: error.diagnostic });
      throw error;
    }
    if (opened?.() === true) return "kept";
    // Synchronous from lookup to removal, so concurrent ends of one program end it once.
    const removed = endLive(programId, cause);
    if (removed !== null) return removed;
    let durable: boolean;
    try {
      durable = (await ports.durable.open(programId)) !== null;
    } catch (error) {
      if (error instanceof ProgramStoreError)
        return Object.freeze({ ok: false as const, programId, diagnostic: error.diagnostic });
      throw error;
    }
    if (durable)
      return Object.freeze({ ok: true as const, programId, persistence: "durable" as const });
    const diagnostic =
      ended.get(programId) ??
      (ports.marked?.(programId) === true
        ? programEndedDiagnostic(programId, "restart")
        : programMissing(programId));
    return Object.freeze({ ok: false as const, programId, diagnostic });
  }

  function queueEnd(
    programId: ProgramId,
    cause: ProgramEndCause,
    opened?: () => boolean,
  ): Promise<ProgramEndResult | "kept"> {
    // Recorded before anything yields, so a save arriving from now on waits for this answer.
    const prior = ending.get(programId);
    const answer = endAfter(prior, programId, cause, opened);
    const done = answer.then(
      () => undefined,
      () => undefined,
    );
    ending.set(programId, done);
    void done.then(() => {
      if (ending.get(programId) === done) ending.delete(programId);
    });
    return answer;
  }

  return {
    start(programId, origin) {
      if (live.has(programId) || ended.has(programId)) {
        throw new Error(
          `Program ${programId} already has a lifetime record; ephemeral IDs are never reused`,
        );
      }
      live.add(programId);
      if (origin !== "application") return;
      const count = { references: 0, cancel: undefined };
      counted.set(programId, count);
      idle(programId, count);
    },
    reference(programId) {
      const count = counted.get(programId);
      if (count === undefined) return () => undefined;
      count.references += 1;
      count.cancel?.();
      count.cancel = undefined;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        if (counted.get(programId) !== count) return;
        count.references -= 1;
        if (count.references === 0) idle(programId, count);
      };
    },
    has(programId) {
      return live.has(programId);
    },
    ended(programId) {
      return ended.get(programId) ?? null;
    },
    discardUnsettled: (programId) => endLive(programId, "discarded") !== null,
    async saving(programId, save) {
      // An end in flight decides first; from the last check to the gate nothing yields.
      for (let end = ending.get(programId); end !== undefined; end = ending.get(programId))
        await end;
      const running = save();
      const held = gates.get(programId) ?? new Set<Promise<unknown>>();
      gates.set(programId, held);
      const gate = running.then(
        () => undefined,
        () => undefined,
      );
      held.add(gate);
      try {
        return await running;
      } finally {
        held.delete(gate);
        if (held.size === 0 && gates.get(programId) === held) gates.delete(programId);
      }
    },
    saved(programId) {
      uncount(programId);
      return live.delete(programId);
    },
    // Without `opened` an end is never kept.
    end: (programId, cause) => queueEnd(programId, cause) as Promise<ProgramEndResult>,
    teardown(owner, step) {
      const entry = Object.freeze({ owner, step });
      steps.add(entry);
      return () => {
        steps.delete(entry);
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
