import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { warmBabelV1 } from "@karst/client-compiler";

import type { ProjectAgentCompositionMaterial } from "./agent-composition.js";
import type { KarstWarmUpMode } from "./definition.js";
import { preadmitLibraryTemplatesV1, type LibraryTemplateRecordV1 } from "./library-templates.js";
import { loadMcpServerModule } from "./mcp-server-module.js";
import type { ProjectAuthoringHostV2 } from "./project-authoring-host.js";
import type {
  ProjectReadinessWarmItemV1,
  ProjectReadinessWorkCountersV1,
} from "./project-readiness.js";

/**
 * How long the service must be quiet (no gate mutation, `serviceIdle.quiet`) after the start's
 * report before the warm list starts: long enough for a caller's first reads after the report (a
 * harness's status poll and page fetch, about 10-20 ms) and an edit it makes at once to run
 * before it, and far shorter than a person's first edit.
 */
export const WARM_WORK_QUIET_MS = 100;

/** What one item reports. `diagnostics` explains a `held` or `cancelled` result. */
interface WarmItemResultV1 {
  readonly kind: "opened" | "completed" | "none" | "held" | "cancelled";
  readonly diagnostics?: readonly unknown[];
}

export interface WarmItemV1 {
  readonly name: string;
  /**
   * `pause` waits as the list waits between items, a turn of the event loop and then until no gate
   * mutation is in flight; it rejects once `signal` aborts.
   */
  run(signal: AbortSignal, pause: () => Promise<void>): Promise<WarmItemResultV1>;
}

/**
 * The one-time work a session owes after authoring-ready, in the order it runs. Each item's owner
 * holds its one result, so an edit or attachment that needs it first joins or repeats nothing, and
 * this list keeps no join state:
 *
 * - `accepted-checker`: the preparer's in-flight open.
 * - `server-analysis-parts`: the parts a restored frame left to their first read: each part holds
 *   its one result, so an edit arriving mid-way reads what is done and derives the rest once.
 * - `babel`: Node's module cache, behind the bundle's lazy requires.
 * - `mcp-server-module`: Node's module cache, behind `loadMcpServerModule`.
 * - `template-records`: the catalog's `records ??=`, then, one record per paced step, each
 *   record's check and admission (`preadmitLibraryTemplatesV1`), held per record, so a filler's
 *   `loadLibraryTemplatesV1` of any served subset only assembles the admitted tables.
 * - `agent-prompt`: the startup composition's one composed prompt, whose duplicate-tool refusal
 *   already ran at start.
 * - `program-style-compiler`: the served release's style-epoch compiler (`compilerFor` in
 *   `program-styles.ts`), which the next delivery in that epoch shares. A fresh opening's delivery
 *   already created it; after a restart the first edit's delivery would. Then the catalog style
 *   material of the project's first catalog import (the design material's own entry), paced so
 *   that a gate mutation pauses it and a compile that needs it ends the pauses.
 */
export function projectWarmItemsV1(
  input: Readonly<{
    host: Pick<ProjectAuthoringHostV2, "openAcceptedChecker" | "materializeServerAnalysisParts">;
    /** The startup agent composition; absent in a session that serves no agent. */
    agentComposition?: Pick<ProjectAgentCompositionMaterial, "composedPrompt">;
    /**
     * Creates the served release's style-epoch compiler, then pre-builds catalog style material
     * under `pace`; false with no served release.
     */
    programStyleCompiler?: (pace: () => Promise<void>) => Promise<boolean>;
    addWork: (work: Partial<ProjectReadinessWorkCountersV1>) => void;
  }>,
): readonly WarmItemV1[] {
  return [
    {
      name: "accepted-checker",
      run: async (signal) => {
        const open = await input.host.openAcceptedChecker(signal);
        input.addWork({ checkerStartups: open.work.startups.length });
        return open;
      },
    },
    {
      name: "server-analysis-parts",
      run: (signal) => input.host.materializeServerAnalysisParts(signal),
    },
    {
      name: "babel",
      run: async () => {
        warmBabelV1();
        return { kind: "completed" };
      },
    },
    {
      name: "mcp-server-module",
      run: async () => {
        await loadMcpServerModule();
        return { kind: "completed" };
      },
    },
    {
      name: "template-records",
      run: async (_signal, pause) => {
        await preadmitLibraryTemplatesV1(
          libraryTemplateRecords() as readonly LibraryTemplateRecordV1[],
          pause,
        );
        return { kind: "completed" };
      },
    },
    {
      name: "agent-prompt",
      run: async () => {
        if (input.agentComposition === undefined) return { kind: "none" };
        void input.agentComposition.composedPrompt;
        return { kind: "completed" };
      },
    },
    {
      name: "program-style-compiler",
      run: async (_signal, pause) =>
        input.programStyleCompiler !== undefined && (await input.programStyleCompiler(pause))
          ? { kind: "completed" }
          : { kind: "none" },
    },
  ];
}

async function runWarmItem(
  item: WarmItemV1,
  signal: AbortSignal,
  pause: () => Promise<void>,
): Promise<ProjectReadinessWarmItemV1> {
  if (signal.aborted) return Object.freeze({ item: item.name, outcome: "cancelled" as const });
  try {
    const result = await item.run(signal, pause);
    return Object.freeze({
      item: item.name,
      outcome: result.kind,
      ...(result.diagnostics === undefined ? {} : { diagnostics: result.diagnostics }),
    });
  } catch (error) {
    // The item's owner keeps what the next trigger needs, so its failure stops nothing else.
    return Object.freeze({
      item: item.name,
      outcome: signal.aborted ? ("cancelled" as const) : ("failed" as const),
      diagnostics: Object.freeze([error]),
    });
  }
}

/**
 * Runs the items in order under the session's abort signal and resolves with one outcome per item.
 * It never rejects. Under `first-use` it runs nothing and every item is `deferred`. Each later
 * item starts on a later turn of the event loop, so I/O waiting behind the list runs between items,
 * and once `quiet` settles: a gate mutation (an edit) that started during an item runs before the
 * next one. An abort ends that wait.
 */
export async function runWarmWorkV1(
  mode: KarstWarmUpMode,
  items: readonly WarmItemV1[],
  signal: AbortSignal,
  quiet: () => Promise<void> = () => Promise.resolve(),
): Promise<readonly ProjectReadinessWarmItemV1[]> {
  if (mode === "first-use") {
    return Object.freeze(
      items.map((item) => Object.freeze({ item: item.name, outcome: "deferred" as const })),
    );
  }
  const aborted = new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
  const pause = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await Promise.race([quiet(), aborted]);
    signal.throwIfAborted();
  };
  const outcomes: ProjectReadinessWarmItemV1[] = [];
  for (const item of items) {
    // An abort here leaves the item to report itself cancelled.
    if (outcomes.length > 0) await pause().catch(() => undefined);
    outcomes.push(await runWarmItem(item, signal, pause));
  }
  return Object.freeze(outcomes);
}
