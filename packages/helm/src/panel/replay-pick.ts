// Picking a replay on karstbox's replays screen (D2, D6, D15, R3), pure: a fresh project, or one
// only replays touched, loads at once; an edited one asks first, offering Download backup (load
// after a backup), Cancel and Replace.
// A running turn asks again before the load ends it, as Reset does (`ProjectChannel.replay`). An
// accepted load stays `loading` until the page reports: `replay-status` `loaded` (in place: this
// Helm stays and opens the replay; the pick is `opening` until the replay's chat is open) or
// `failed` (the scenario did not load; nothing changed) end it, and `refused` `edited` (more than
// replays touched the project) asks first; a confirmed pick says so (`confirmed`). By restart, a
// new Helm replaces this one.
import {
  projectLifecycleNotice,
  type ProjectLifecycleResult,
  type ProjectReport,
} from "./project-channel";
import type { SettingsNote } from "./settings-note";

export type ReplayPick =
  | { readonly kind: "idle" }
  /** Reading whether the project is fresh (`readProjectFresh`). */
  | { readonly kind: "checking"; readonly replay: string }
  /** The project has edits: Download backup, Cancel or Replace. */
  | { readonly kind: "confirm"; readonly replay: string }
  /** A turn is running (or may be): ending it loads the replay. */
  | {
      readonly kind: "runs";
      readonly replay: string;
      readonly backup: boolean;
      readonly confirmed: boolean;
      readonly runs: "known" | "unknown";
    }
  | {
      readonly kind: "loading";
      readonly replay: string;
      readonly backup: boolean;
      readonly confirmed: boolean;
    }
  /** Loaded in place: the card keeps its spinner until the replay's chat is open. */
  | { readonly kind: "opening"; readonly replay: string }
  | { readonly kind: "failed"; readonly replay: string; readonly note: SettingsNote };

export const IDLE_PICK: ReplayPick = Object.freeze({ kind: "idle" });

/** After the fresh check (`isFreshProject`): a project it passes loads without asking; any other asks. */
export function pickAfterFresh(replay: string, fresh: boolean): ReplayPick {
  return fresh
    ? { kind: "loading", replay, backup: false, confirmed: false }
    : { kind: "confirm", replay };
}

/** After `ProjectChannel.replay` answered. */
export function pickAfterResult(
  replay: string,
  backup: boolean,
  confirmed: boolean,
  result: ProjectLifecycleResult,
): ReplayPick {
  if (result.kind === "confirm-runs")
    return { kind: "runs", replay, backup, confirmed, runs: result.runs };
  if (result.kind === "accepted") return { kind: "loading", replay, backup, confirmed };
  return { kind: "failed", replay, note: projectLifecycleNotice("replay", result).note };
}

/**
 * After a page report, for a pick that is `loading`: `replay-status` `loaded` opens the replay's
 * chat (`opening`), `failed` ends it, and `refused` (`edited`) asks first.
 */
export function pickAfterReport(pick: ReplayPick, report: ProjectReport): ReplayPick {
  if (pick.kind !== "loading" || report.action !== "replay-status") return pick;
  if (report.outcome === "refused") return { kind: "confirm", replay: pick.replay };
  return report.outcome === "loaded" ? { kind: "opening", replay: pick.replay } : IDLE_PICK;
}

/**
 * A recorded model's short name, without its provider: `openai-codex/gpt-6.1-terra` reads
 * `GPT-6.1 Terra`, `anthropic/claude-opus-5-5` `Claude Opus 5.5`. Number parts in a row join with
 * dots; other parts are capitalised, `gpt` upper-cased and joined to the number after it.
 */
export function replayModelName(model: string): string {
  const parts: string[] = [];
  for (const part of model.slice(model.lastIndexOf("/") + 1).split("-")) {
    if (part === "") continue;
    const last = parts.at(-1);
    if (/^\d+$/u.test(part) && last !== undefined && /\d$/u.test(last))
      parts[parts.length - 1] = `${last}.${part}`;
    else parts.push(part.toLowerCase() === "gpt" ? "GPT" : part[0]!.toUpperCase() + part.slice(1));
  }
  return parts.join(" ").replace(/^GPT (?=\d)/u, "GPT-");
}
