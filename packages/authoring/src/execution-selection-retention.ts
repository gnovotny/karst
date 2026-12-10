/**
 * Per-module execution selection retained with fact snapshots.
 *
 * A project module's selection (interpreted or not on each host, or refused) is a function of its
 * own NF and the project defaults `defaultExecutor` and `interpreterProfile` (`applicationExecutionSelectionV1`).
 * The selection of a fact snapshot is retained keyed by those defaults; a successor copies its
 * basis's selection and re-derives only the modules of the preparer's affected set whose NF changed,
 * so asking whether a project contains an interpreted module needs no whole-project plan. A missing
 * basis selection (eviction, restart) or other defaults derive every module again, counted cold.
 *
 * Retained selections are charged to the provider's analysis budget. A
 * provider holds at most the selection of the accepted basis and of its latest candidate.
 */
import { workCount } from "@karst/crypto/work";
import type { InterpreterExecutionDefaults } from "@karst/nf-core";

import { applicationExecutionSelectionV1, type ApplicationExecutionPlan } from "./nf-partition.js";
import { retainedCurrentOwnerFactsV1, type ColdFactSnapshot } from "./project-revision-preparer.js";
import { heldValuesV1, type ServerAnalysisRetentionV1 } from "./server-analysis-retention.js";

/** Whether a module is interpreted on each host. */
interface ModuleInterpretedHostsV1 {
  readonly client: boolean;
  readonly server: boolean;
}

interface ModuleSelectionV1 {
  /** The module's NF id when its selection was derived. */
  readonly id: string;
  /** Interpreted per host; undefined when the module's directives refuse. */
  readonly interpreted: ModuleInterpretedHostsV1 | undefined;
}

interface ExecutionSelectionV1 {
  /** `defaultExecutor` and `interpreterProfile` the selection was derived under. */
  readonly defaults: string;
  readonly modules: ReadonlyMap<string, ModuleSelectionV1>;
  /** Modules whose directives refuse; any one fails the project's execution plan. */
  readonly failed: number;
}

export interface ExecutionSelectionStoreV1 {
  /** The selection of `facts`: retained, or derived for every module and retained. */
  of(facts: ColdFactSnapshot): ExecutionSelectionV1;
  /**
   * The selection of `facts` from `basis`'s (the selection of `basisFacts`): only the modules of
   * `paths` whose NF changed, or that were added or removed, are derived again. Other defaults
   * derive every module. Retained beside `basisFacts`'s selection.
   */
  successor(
    basisFacts: ColdFactSnapshot,
    basis: ExecutionSelectionV1,
    facts: ColdFactSnapshot,
    paths: readonly string[],
  ): ExecutionSelectionV1;
  /** Retain the selection a complete execution plan of `facts` derived. */
  retainPlan(facts: ColdFactSnapshot, plan: ApplicationExecutionPlan): void;
  /** Retain `basisFacts`'s selection for `facts`, whose modules are unchanged. */
  carry(basisFacts: ColdFactSnapshot, facts: ColdFactSnapshot): void;
}

const MODULE_BYTES = 96;

/**
 * The key of the project defaults a module selection reads: the executor of each host and the
 * profile. A scalar default and a split default differ in the server executor, so their keys differ.
 */
export function executionDefaultsKeyV1(defaults: InterpreterExecutionDefaults): string {
  return `${defaults.defaultExecutor.client}\0${defaults.defaultExecutor.server}\0${defaults.interpreterProfile}`;
}

const INTERPRETED_HOSTS: readonly ModuleInterpretedHostsV1[] = Object.freeze([
  Object.freeze({ client: false, server: false }),
  Object.freeze({ client: true, server: false }),
  Object.freeze({ client: false, server: true }),
  Object.freeze({ client: true, server: true }),
]);

function interpretedHosts(selection: {
  readonly client: string;
  readonly server: string;
}): ModuleInterpretedHostsV1 {
  return INTERPRETED_HOSTS[
    (selection.client === "interpreter" ? 1 : 0) + (selection.server === "interpreter" ? 2 : 0)
  ]!;
}

function moduleSelection(
  file: ColdFactSnapshot["derived"]["files"][number],
  defaults: InterpreterExecutionDefaults,
): ModuleSelectionV1 {
  workCount("service.execution-selection.modules");
  const selected = applicationExecutionSelectionV1(file, defaults);
  return Object.freeze({
    id: file.module.nf.id,
    interpreted:
      selected.diagnostics.length > 0 || selected.selection === undefined
        ? undefined
        : interpretedHosts(selected.selection),
  });
}

function selectionOf(
  defaults: string,
  modules: ReadonlyMap<string, ModuleSelectionV1>,
): ExecutionSelectionV1 {
  let failed = 0;
  for (const row of modules.values()) if (row.interpreted === undefined) failed += 1;
  return Object.freeze({ defaults, modules, failed });
}

export function createExecutionSelectionStoreV1(
  retention: ServerAnalysisRetentionV1,
): ExecutionSelectionStoreV1 {
  const states = heldValuesV1<ColdFactSnapshot, ExecutionSelectionV1>(
    retention,
    "execution-selection",
  );
  const retain = (
    facts: ColdFactSnapshot,
    state: ExecutionSelectionV1,
    keep?: ColdFactSnapshot,
  ): void => states.set(facts, state, 128 + MODULE_BYTES * state.modules.size, keep);
  const retained = (facts: ColdFactSnapshot): ExecutionSelectionV1 | undefined => {
    const state = states.get(facts);
    return state?.defaults === executionDefaultsKeyV1(facts.admissionConfiguration)
      ? state
      : undefined;
  };
  const complete = (facts: ColdFactSnapshot): ExecutionSelectionV1 => {
    workCount("service.execution-selection.cold");
    const defaults = facts.admissionConfiguration;
    return selectionOf(
      executionDefaultsKeyV1(defaults),
      new Map(
        facts.derived.files.map((file) => [file.path, moduleSelection(file, defaults)] as const),
      ),
    );
  };
  const store: ExecutionSelectionStoreV1 = {
    of(facts: ColdFactSnapshot): ExecutionSelectionV1 {
      const prior = retained(facts);
      if (prior !== undefined) return prior;
      const state = complete(facts);
      retain(facts, state);
      return state;
    },
    successor(basisFacts, basis, facts, paths): ExecutionSelectionV1 {
      const defaults = facts.admissionConfiguration;
      let state: ExecutionSelectionV1;
      if (basis.defaults !== executionDefaultsKeyV1(defaults)) state = complete(facts);
      else {
        const modules = new Map(basis.modules);
        for (const path of paths) {
          const file = retainedCurrentOwnerFactsV1(facts, path)?.file ?? null;
          const prior = modules.get(path);
          if (file !== null && prior?.id === file.module.nf.id) continue;
          if (file === null) modules.delete(path);
          else modules.set(path, moduleSelection(file, defaults));
        }
        // The affected set covers every changed module; a roster it missed is derived again.
        state =
          modules.size === facts.derived.files.length
            ? selectionOf(basis.defaults, modules)
            : complete(facts);
      }
      retain(facts, state, basisFacts);
      return state;
    },
    retainPlan(facts, plan): void {
      const files = new Map(
        facts.derived.files.map((file) => [file.path, file.module.nf.id] as const),
      );
      retain(
        facts,
        selectionOf(
          executionDefaultsKeyV1(facts.admissionConfiguration),
          new Map(
            plan.modules.map(
              (row) =>
                [
                  row.modulePath,
                  Object.freeze({
                    id: files.get(row.modulePath)!,
                    interpreted: interpretedHosts(row),
                  }),
                ] as const,
            ),
          ),
        ),
      );
    },
    carry(basisFacts, facts): void {
      const state = retained(basisFacts);
      if (
        state !== undefined &&
        state.defaults === executionDefaultsKeyV1(facts.admissionConfiguration)
      )
        retain(facts, state, basisFacts);
    },
  };
  return Object.freeze(store);
}
