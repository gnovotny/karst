/**
 * Authoring's half of karstbox's in-place replay load (`replay-load.ts`, `ReplayResetPortV1`): the
 * checks only authoring can read, `.env` emptied through the Secrets commands, and the restore of
 * the opening revision. Example: a `.env` holding `API_KEY` and `TOKEN` is saved as one Secrets
 * `set` removing both, which applies to the running app as a person's save does.
 */
import type { ProjectHistoryResultV1 } from "@karst/authoring-surface/project-history-contract";

import { errorDetail } from "@karst/authoring-surface/project-diagnostic";

import { canonicalJson } from "./atomic-store.js";
import type { ProjectSecretsCommandsV1 } from "./project-secrets.js";
import type { ReplayResetPortV1 } from "./replay-load.js";

export interface ReplayResetDependenciesV1 {
  /** Whether latest's delivery completed; a pending one's retry would serve it on the emptied catalog. */
  readonly deliveryComplete: () => boolean;
  /** Whether a source draft is unsaved. */
  readonly dirtyDraft: () => Promise<boolean>;
  /** Whether a source or data confirmation is held. */
  readonly confirmationHeld: () => Promise<boolean>;
  /** Whether `karst.config.json` is the configuration the service started with. */
  readonly configurationCurrent: () => Promise<boolean>;
  /** The opening's and latest's admission configurations; undefined when either cannot be read. */
  readonly admissionConfigurations: () => Promise<
    { readonly opening: unknown; readonly latest: unknown } | undefined
  >;
  /** The Secrets commands, once the session opened them. */
  readonly secrets: () => ProjectSecretsCommandsV1 | undefined;
  /** History's restore of `#0` recorded `karst` (`resetToOpening`). */
  readonly resetToOpening: (operationId: string) => Promise<ProjectHistoryResultV1>;
  /** Stops the app server and empties the database (`ReplayResetPortV1.emptyDatabase`); absent unless SQLite. */
  readonly emptyDatabase: (() => Promise<void>) | undefined;
  /** Delivers latest again (`ReplayResetPortV1.serveLatest`). */
  readonly serveLatest: () => Promise<void>;
}

/** null when `operation` resolves, else its failure's text. */
async function detailOnFailure(operation: () => Promise<void>): Promise<string | null> {
  try {
    await operation();
    return null;
  } catch (error) {
    return errorDetail(error);
  }
}

export function createReplayReset(dependencies: ReplayResetDependenciesV1): ReplayResetPortV1 {
  return Object.freeze<ReplayResetPortV1>({
    async check() {
      if (!dependencies.deliveryComplete()) return "busy";
      if (await dependencies.dirtyDraft()) return "draft";
      if (await dependencies.confirmationHeld()) return "confirmation-held";
      // A restore runs under the running configuration: the opening's must be it.
      if (!(await dependencies.configurationCurrent())) return "configuration";
      const configurations = await dependencies.admissionConfigurations();
      return configurations !== undefined &&
        canonicalJson(configurations.opening) === canonicalJson(configurations.latest)
        ? null
        : "configuration";
    },
    async emptyEnvironment() {
      const secrets = dependencies.secrets();
      if (secrets === undefined) return "the project's Secrets are not open";
      try {
        const status = await secrets.run({ kind: "status" }, []);
        // A Secrets save refuses them, and the file would not end empty.
        if (status.malformed.length > 0)
          return `.env has ${status.malformed.length} line(s) that are not NAME=value`;
        if (status.names.length === 0) return null;
        const saved = await secrets.run(
          {
            kind: "set",
            basis: status.digest,
            changes: status.names.map((name) => ({ name, remove: true as const })),
          },
          [],
        );
        return saved.names.length === 0 ? null : `.env still holds ${saved.names.join(", ")}`;
      } catch (error) {
        return errorDetail(error);
      }
    },
    async emptyDatabase() {
      const empty = dependencies.emptyDatabase;
      return empty === undefined
        ? "the project's app database is not SQLite"
        : detailOnFailure(empty);
    },
    serveLatest: () => detailOnFailure(dependencies.serveLatest),
    async restoreOpening() {
      const result = await dependencies.resetToOpening(
        `replay-reset:${globalThis.crypto.randomUUID()}`,
      );
      if (result.outcome !== "served")
        return {
          failed: result.diagnostics.map((row) => `${row.code}: ${row.message}`).join("; "),
        };
      const outcome = (result.value as { readonly outcome?: unknown }).outcome;
      return outcome === "accepted" || outcome === "unchanged"
        ? { outcome }
        : { failed: `the restore answered ${String(outcome)}` };
    },
  });
}
