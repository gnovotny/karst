/**
 * Karstbox's in-place replay load (`docs/specs/project.md`, In-place replay load): the page posts
 * `{load: {file, confirmed}}` on the replay control route, and the service, in serving's exclusive
 * section (`serving-exclusion.ts`), checks the project, resets it to its opening and serves the new
 * replay, with no reboot.
 *
 * 1. Checks, changing nothing, each refusal `KST_REPLAY_IN_PLACE_REFUSED` with its reason, in this
 *    order: unless `confirmed`, more than replays touched the project: a `.env` key, or a
 *    conversation that is not a replay's (`edited`, first, so the page asks before any refusal
 *    reboots; a load that waited past its bound for changes in flight answers it too); a program
 *    or application conversation (`program`); a conversation other than the served replay's own
 *    at work, a terminal or queued sends, or latest's delivery not complete (`busy`); a dirty draft
 *    (`draft`); a held source or data confirmation (`confirmation-held`); a configuration other
 *    than the opening's (`configuration`); an app account (`accounts`); a `.env` name only a
 *    restart applies (`env-restart`); a retained app database that is not SQLite (`database-kind`).
 * 2. Stops the served replay (as `stop`) and ends its own conversation's turn as Helm's Stop does,
 *    within `TURN_END_MS`; past it the load refuses `busy`, with the replay stopped. Then the
 *    authoring checks run again, a failure refusing with its reason, the replay stopped.
 * 3. Deletes every conversation; 4. empties `.env` through the Secrets path; 5. with an app
 *    database retained, stops the app server and empties the database in place
 *    (`docs/specs/data.md`, Emptying in place); 6. restores the opening revision (origin `karst`,
 *    "Reset for a replay"), whose delivery starts the app server again; a restore that changed
 *    nothing (the source already the opening's) delivers nothing, so after step 5 latest is served
 *    again; 7. loads the slot. A failure in 3-7 answers `KST_REPLAY_IN_PLACE_FAILED` with its step;
 *    what the steps before it did stays, and the page's replace and reboot clears it.
 *
 * Example: a Kanban replay ended with five cards; the next pick empties the database, restores the
 * opening, and the new replay's collections start at ordinal 0 with no rows. History gains "Reset
 * for a replay" above the replay's revisions.
 */
import { readFile } from "node:fs/promises";

import type { ProjectConversationsV1 } from "@karst/helm/project-protocol";
import type {
  ReplayLoadFailedStepV1,
  ReplayLoadRefusalReasonV1,
  ReplayLoadReplyV1,
} from "@karst/chat/replay";

import { replayInPlaceFailed, replayInPlaceRefused } from "./diagnostics.js";
import { parseProjectEnvBytes, projectEnvNameNeedsRestart } from "./project-env.js";
import type { ReplayLoadRequest, ProjectReplaySlot } from "./replay-route.js";
import type { ServingExclusionV1 } from "./serving-exclusion.js";

/** How long the served replay's own turn has to end once stopped, and in-flight mutations to settle. */
export const TURN_END_MS = 10_000;

/** Authoring's half of the reset (`HelmAuthoringPortsV1.replayReset`). */
export interface ReplayResetPortV1 {
  /**
   * The authoring checks, changing nothing: latest's delivery not complete (`busy`), a dirty
   * draft, a held source or data confirmation, a configuration other than the opening's
   * (`karst.config.json` changed since the start, or the latest revision's admission configuration
   * is not the opening's); null when none fails.
   */
  check(): Promise<"busy" | "draft" | "confirmation-held" | "configuration" | null>;
  /** Removes every `.env` entry through the Secrets commands; null, or why it failed. */
  emptyEnvironment(): Promise<string | null>;
  /**
   * Stops the app server and empties the SQLite app database in place, removing a settled data
   * confirmation's file; null, or why it failed.
   */
  emptyDatabase(): Promise<string | null>;
  /** Delivers latest again, which starts a stopped app server; null, or why it failed. */
  serveLatest(): Promise<string | null>;

  /**
   * Restores the opening revision (`#0`) as Helm's Rewind does, origin `karst`, titled "Reset for
   * a replay"; `unchanged` when latest already has the opening's content.
   */
  restoreOpening(): Promise<
    { readonly outcome: "accepted" | "unchanged" } | { readonly failed: string }
  >;
}

/** Helm's half (`HelmSessionSet`). */
export interface ReplayLoadConversationsV1 {
  replayLoadRefusal(replay: string | null): Promise<"program" | "busy" | undefined>;
  endReplayTurn(replay: string, deadlineMs: number): Promise<boolean>;
  deleteConversations(): Promise<string | undefined>;
}

export interface ProjectReplayLoadPortsV1 {
  readonly slot: ProjectReplaySlot;
  readonly exclusion: ServingExclusionV1;
  /** The status route's reading: `appDatabase`, `envKeys`, `conversations`. */
  readonly status: () => Promise<{
    readonly appDatabase: boolean;
    readonly envKeys: number;
    readonly conversations: ProjectConversationsV1;
  }>;
  /** The running configuration's `data.database.kind`: only SQLite is emptied in place. */
  readonly databaseKind: string;
  /** Whether `.env` holds a name only a restart applies (`projectEnvNameNeedsRestart`). */
  readonly envRestartOnly: () => Promise<boolean>;
  /** Whether the project holds an app account; false with auth disabled. */
  readonly accounts: () => Promise<boolean>;
  /** Helm, once it started; before, a load refuses `busy`. */
  readonly conversations: () => ReplayLoadConversationsV1 | undefined;
  /** Authoring's reset port, once Helm started. */
  readonly reset: () => ReplayResetPortV1 | undefined;
  readonly turnEndMs?: number;
}

/** Whether the environment file at `path` has an entry only a restart applies; none without it. */
export async function environmentHoldsRestartOnlyName(path: string): Promise<boolean> {
  let bytes: Uint8Array;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  return parseProjectEnvBytes(bytes).some(
    (line) => line.kind === "entry" && projectEnvNameNeedsRestart(line.name),
  );
}

const refused = (reason: ReplayLoadRefusalReasonV1): ReplayLoadReplyV1 => {
  const error = replayInPlaceRefused(reason);
  return {
    revision: 1,
    outcome: "refused",
    code: "KST_REPLAY_IN_PLACE_REFUSED",
    reason,
    message: error.message,
  };
};
const failed = (step: ReplayLoadFailedStepV1, detail: string): ReplayLoadReplyV1 => {
  const error = replayInPlaceFailed(step, detail);
  return {
    revision: 1,
    outcome: "failed",
    code: "KST_REPLAY_IN_PLACE_FAILED",
    step,
    message: error.message,
  };
};
/** More than replays touched the project: a `.env` key, or a conversation not a replay's. */
const touched = (status: { readonly envKeys: number; readonly conversations: string }) =>
  status.envKeys > 0 || status.conversations === "other";
const detailOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The `load` behind the replay control route (`handleProjectReplay`). */
export function createProjectReplayLoad(
  ports: ProjectReplayLoadPortsV1,
): (request: ReplayLoadRequest) => Promise<ReplayLoadReplyV1> {
  const turnEndMs = ports.turnEndMs ?? TURN_END_MS;
  const check = async (
    helm: ReplayLoadConversationsV1,
    reset: ReplayResetPortV1,
    replay: string | null,
    confirmed: boolean,
  ): Promise<
    { readonly refused: ReplayLoadRefusalReasonV1 } | { readonly appDatabase: boolean }
  > => {
    const status = await ports.status();
    if (!confirmed && touched(status)) return { refused: "edited" };
    const conversations = await helm.replayLoadRefusal(replay);
    if (conversations !== undefined) return { refused: conversations };
    const authoring = await reset.check();
    if (authoring !== null) return { refused: authoring };
    if (await ports.accounts()) return { refused: "accounts" };
    if (await ports.envRestartOnly()) return { refused: "env-restart" };
    if (status.appDatabase && ports.databaseKind !== "sqlite") return { refused: "database-kind" };
    return { appDatabase: status.appDatabase };
  };
  return (request) =>
    ports.exclusion.exclusive(
      async (): Promise<ReplayLoadReplyV1> => {
        const helm = ports.conversations();
        const reset = ports.reset();
        if (helm === undefined || reset === undefined) return refused("busy");
        const served = ports.slot.current();
        const replay = served?.view().state.conversation ?? null;
        const checked = await check(helm, reset, replay, request.confirmed);
        if ("refused" in checked) return refused(checked.refused);
        if (served !== undefined) {
          const view = served.view();
          if (!view.state.stopped) served.command({ loadId: view.loadId, stop: true });
        }
        if (replay !== null) {
          if (!(await helm.endReplayTurn(replay, turnEndMs))) return refused("busy");
          // The turn's end can save or hold a confirmation: checked again before anything goes.
          const after = await reset.check();
          if (after !== null) return refused(after);
        }
        let step: ReplayLoadFailedStepV1 = "conversations";
        try {
          const kept = await helm.deleteConversations();
          if (kept !== undefined) return failed(step, kept);
          step = "env";
          const env = await reset.emptyEnvironment();
          if (env !== null) return failed(step, env);
          if (checked.appDatabase) {
            step = "database";
            const emptied = await reset.emptyDatabase();
            if (emptied !== null) return failed(step, emptied);
          }
          step = "restore";
          const restored = await reset.restoreOpening();
          if ("failed" in restored) return failed(step, restored.failed);
          // Nothing was delivered, so the app server the emptying stopped is started here.
          if (checked.appDatabase && restored.outcome === "unchanged") {
            const served = await reset.serveLatest();
            if (served !== null) return failed(step, served);
          }
          step = "replay";
          const opened = await ports.slot.load(request.file);
          if ("fault" in opened) return failed(step, opened.fault);
        } catch (error) {
          return failed(step, detailOf(error));
        }
        return { revision: 1, outcome: "loaded" };
      },
      {
        ms: turnEndMs,
        // A reboot on `busy` would delete what the person did not agree to lose.
        answer: async () =>
          !request.confirmed && touched(await ports.status()) ? refused("edited") : refused("busy"),
      },
    );
}
