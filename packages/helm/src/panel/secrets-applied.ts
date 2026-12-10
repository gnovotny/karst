import type { SecretsAppliedV1 } from "../secrets-protocol";
import type { RestartNeeds } from "./restart-banner";

/** What the Secrets section does after a saved `set`. */
export interface SecretsAppliedNotice {
  readonly text: string;
  /** The failed apply's diagnostic code, shown muted after `text`; `null` for a save that applied. */
  readonly code: string | null;
  /** Restart the app now: the change needs one and the section can restart. */
  readonly restart: boolean;
  /**
   * What the save leaves waiting for the tab's Restart banner. A restart-required save waits even
   * when the section restarts, since that restart can be busy, cancelled or refused; an accepted
   * restart loads a new Helm document, which clears the banner.
   */
  readonly need: RestartNeeds["secrets"];
}

/**
 * The notice for a saved `set` from its `applied` outcome. `canRestart`: the section can restart
 * the app. A reply without `applied` comes from a service that applies nothing, so it counts as
 * `restart-required`.
 */
export function secretsAppliedNotice(
  applied: SecretsAppliedV1 | undefined,
  canRestart: boolean,
): SecretsAppliedNotice {
  const notice = (text: string, more: Partial<SecretsAppliedNotice> = {}): SecretsAppliedNotice =>
    Object.freeze({ text, code: null, restart: false, need: null, ...more });
  if (applied?.outcome === "failed") {
    return notice(`Saved, but not applied (${applied.reason}).`, {
      code: applied.code,
      need: "failed",
    });
  }
  switch (applied?.outcome ?? "restart-required") {
    case "in-place":
      return notice("Saved and applied.");
    case "generation":
      return notice("Saved; server code reloaded.");
    case "no-server-code":
      return notice("Saved.");
    case "not-running":
      return notice("Saved; applies when the app starts.");
    default:
      return notice(canRestart ? "Saved; restarting the app." : "Saved; needs a restart.", {
        restart: canRestart,
        need: "restart-required",
      });
  }
}
