import {
  compareStyleRuleKeys,
  type StyleRuleEntry,
  type StyleRuleIndex,
  type StyleSupportEntry,
} from "@karst/style-engine/style-rule-key";
import type { ClientDiagnosticParam, ClientRevisionBootDiagnostic } from "@karst/atlas";
import {
  PROGRAM_REQUEST_MAX_BYTES,
  ownStyleRuleKeyV1,
  type ProgramStylesResponseV1,
  type ProgramWireDiagnosticV1,
} from "./program-protocol";

/** Checked once at the immutable asset boundary; positions are physical utilities children. */
export function ownStyleRuleIndexV1(value: unknown): StyleRuleIndex {
  const row = value as {
    epochId?: unknown;
    utilityInsertionIndex?: unknown;
    rules?: unknown;
  } | null;
  if (
    row === null ||
    typeof row !== "object" ||
    Object.keys(row).length !== 3 ||
    typeof row.epochId !== "string" ||
    row.epochId.length === 0 ||
    !Array.isArray(row.rules) ||
    !Number.isSafeInteger(row.utilityInsertionIndex) ||
    (row.utilityInsertionIndex as number) < 0
  ) {
    throw new TypeError("project style index is invalid");
  }
  let previousPosition = -1;
  const rules = row.rules.map((value: unknown) => {
    const entry = value as { class?: unknown; key?: unknown; cssRuleIndex?: unknown } | null;
    if (
      entry === null ||
      typeof entry !== "object" ||
      Object.keys(entry).some((key) => !["class", "key", "cssRuleIndex"].includes(key)) ||
      typeof entry.class !== "string" ||
      !Number.isSafeInteger(entry.cssRuleIndex) ||
      (entry.cssRuleIndex as number) <= previousPosition
    ) {
      throw new TypeError("project style index row is invalid");
    }
    previousPosition = entry.cssRuleIndex as number;
    return Object.freeze({
      class: entry.class,
      key: ownStyleRuleKeyV1(entry.key),
      cssRuleIndex: previousPosition,
    });
  });
  for (let i = 1; i < rules.length; i += 1) {
    if (compareStyleRuleKeys(rules[i - 1]!.key, rules[i]!.key) > 0)
      throw new TypeError("project style index is unsorted");
  }
  return Object.freeze({
    epochId: row.epochId,
    utilityInsertionIndex: row.utilityInsertionIndex as number,
    rules: Object.freeze(rules),
  });
}

export interface ProgramStylesV1 {
  readonly epochId: string;
  /** The rule-producing members of the requested candidates in `epochId`. */
  readonly classes: readonly string[];
  /**
   * The revision's unfiltered static candidates; epoch-independent. The page counts these so an
   * epoch refresh can ask for a candidate that starts producing a rule.
   */
  readonly candidates: readonly string[];
  readonly entries: readonly StyleRuleEntry[];
  readonly support: readonly StyleSupportEntry[];
}

export interface ProgramStyleTransaction {
  commit(): void;
  rollback(): void;
}

/** Structural CSSOM capability; shared by the page and deterministic tests. */
export interface ProgramStyleSheet {
  readonly cssRules: ArrayLike<{
    readonly name?: string;
    readonly cssText?: string;
    readonly cssRules?: ArrayLike<unknown>;
  }>;
  insertRule(css: string, index?: number): number;
  deleteRule(index: number): void;
}
interface UtilityLayer {
  readonly cssRules: ArrayLike<unknown>;
  insertRule(css: string, index?: number): number;
  deleteRule(index: number): void;
}
interface SheetState {
  readonly sheet: ProgramStyleSheet;
  readonly index: StyleRuleIndex;
  readonly layer: UtilityLayer;
  readonly covered: ReadonlySet<string>;
  readonly rows: {
    readonly entry: Pick<StyleRuleEntry, "class" | "key">;
    position: number;
    readonly program: boolean;
  }[];
  readonly entries: Map<string, readonly StyleRuleEntry[]>;
  readonly support: Map<string, StyleSupportEntry>;
  readonly supportInstalled: Set<string>;
  /** Candidates this epoch's compiler answered without a rule. */
  readonly ruleless: Set<string>;
  /** Asks the release this sheet belongs to for rules of its epoch. */
  readonly refresh: ProgramStyleRefresh;
  /** The release published no project CSS: the sheet had no rule before program rules entered. */
  readonly empty: boolean;
}

type ProgramStyleRefresh = (
  epochId: string,
  classes: readonly string[],
) => Promise<ProgramStylesV1>;

/**
 * KST_STYLE_ACTIVATION_FAILED `cssom-apply-failure` when the CSSOM refuses a rule; KST_STYLE_TRANSFER_INVARIANT_BROKEN `coherence` when the page
 * lacks a rule or payload the delivery contract guarantees (an invariant break, not retried).
 */
export class ProgramStyleError extends Error {
  readonly code: "KST_STYLE_ACTIVATION_FAILED" | "KST_STYLE_TRANSFER_INVARIANT_BROKEN";
  readonly fault = "system";
  readonly reason: "cssom-apply-failure" | "coherence";
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: { readonly component: "program-styles"; readonly reason: string };
  };
  constructor(message: string, kind: "cssom" | "coherence" = "cssom") {
    super(message);
    this.code =
      kind === "cssom" ? "KST_STYLE_ACTIVATION_FAILED" : "KST_STYLE_TRANSFER_INVARIANT_BROKEN";
    this.reason = kind === "cssom" ? "cssom-apply-failure" : "coherence";
    this.repair = Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ component: "program-styles", reason: this.reason }),
    });
  }
}
export class ProgramStyleEpochError extends Error {
  readonly code = "KST_STYLE_EPOCH_MISMATCH";
  readonly fault = "system";
  readonly repair: {
    readonly id: "retry-after";
    readonly params: {
      readonly reason: "style-epoch-mismatch";
      readonly epochId: string;
      readonly currentEpochId: string;
    };
  };
  constructor(epochId: string, currentEpochId: string) {
    super("Program rules belong to another style epoch");
    this.repair = {
      id: "retry-after",
      params: { reason: "style-epoch-mismatch", epochId, currentEpochId },
    };
  }
}
/** The server's coded refusal of a batched `/styles` request, kept intact for the page's report. */
export class ProgramStyleRefusal extends Error {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repair: { readonly id: string; readonly params?: { readonly [key: string]: unknown } };
  readonly diagnostics: readonly ProgramWireDiagnosticV1[];
  constructor(diagnostics: readonly ProgramWireDiagnosticV1[]) {
    const first = diagnostics[0];
    super(
      first === undefined ? "Program style refresh was refused" : `${first.code}: ${first.message}`,
    );
    this.code = first?.code ?? "KST_STYLE_TRANSFER_INVARIANT_BROKEN";
    this.fault = first?.fault ?? "system";
    this.repair = first?.repair ?? {
      id: "report-system-fault",
      params: { component: "program-style-epoch" },
    };
    this.diagnostics = diagnostics;
  }
}

/** The page diagnostic of a coded program style failure; undefined for any other error. */
export function programStyleDiagnosticV1(error: unknown): ClientRevisionBootDiagnostic | undefined {
  if (
    !(
      error instanceof ProgramStyleError ||
      error instanceof ProgramStyleEpochError ||
      error instanceof ProgramStyleRefusal
    )
  )
    return undefined;
  const params: Record<string, ClientDiagnosticParam> = {};
  for (const [name, value] of Object.entries(error.repair.params ?? {})) {
    if (
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    )
      params[name] = value;
    else if (Array.isArray(value) && value.every((item) => typeof item === "string"))
      params[name] = Object.freeze([...value]);
  }
  return Object.freeze({
    code: error.code,
    fault: error.fault,
    message: error.message,
    repairId: error.repair.id,
    params: Object.freeze(params),
  });
}

/**
 * Stops one activation whose classes a committed release cannot style. Receives the coded
 * {@link ProgramStyleRefusal}, a {@link ProgramStyleError}, or the refresh's transport error.
 */
type ProgramStyleStop = (error: unknown) => void;

export interface ProgramStyleRegistry {
  /**
   * Insert additions before code runs; retain predecessor classes until commit. A class the
   * response called rule-producing that the adopted sheet neither covers nor has an entry for
   * (its basis sheet covered it; a same-epoch compaction release dropped it) is asked for once
   * through the current release. `stop` is kept for `instance` until it is released.
   */
  beginRevision(
    instance: object,
    styles: ProgramStylesV1,
    stop?: ProgramStyleStop,
  ): Promise<ProgramStyleTransaction>;
  release(instance: object): void;
  /**
   * Whether the adopted sheet is of `epochId` and needs no `/styles` answer for `name`: its index
   * covers the class, an earlier answer gave its rule entries, this epoch answered it without a
   * rule, or it is a `group`/`peer` marker. False while no sheet of `epochId` is adopted.
   */
  has(epochId: string, name: string): boolean;
  /**
   * Whether the adopted sheet is of `epochId` and its release published no project CSS, as an
   * unselected project's (no stylesheet selected, no catalog import; styling.md). Such a release
   * compiles no utilities for its own source; only programs' rules, from the default
   * corpus, enter its sheet.
   */
  emptyProjectSheet(epochId: string): boolean;
  /** The `epochId` of the adopted sheet's index (the installed release's); undefined before one. */
  adoptedEpochId(): string | undefined;
  /** Whether a live program activation holds classes whose rules the adopted sheet carries. */
  hasActivations(): boolean;
  /**
   * Mutates only the fresh detached artifact sheet; blocks revision changes until settlement.
   * `refresh` asks for the live candidates the sheet neither covers nor has an entry for.
   * Program styles never gate the release: a refused or failed refresh, or a class still without
   * a rule, stops only the activations that use it, when the release commits. Only a `retry-after`
   * refusal (KST_STYLE_EPOCH_MISMATCH) rejects, so the release is prepared again.
   */
  prepareRelease(
    sheet: ProgramStyleSheet,
    index: StyleRuleIndex,
    refresh: ProgramStyleRefresh,
  ): Promise<ProgramStyleTransaction>;
}

const retryable = (error: unknown): boolean =>
  programStyleDiagnosticV1(error)?.repairId === "retry-after";

/**
 * One `/styles` request split under the gateway's request bound, sent in parallel, its answers
 * merged. A refused part refuses the whole (a `retry-after` refusal first); a part answered for
 * another epoch is KST_STYLE_EPOCH_MISMATCH. A single class beyond the bound is sent alone and fails in transport.
 */
export async function requestProgramStylesV1(
  epochId: string,
  classes: readonly string[],
  send: (epochId: string, classes: readonly string[]) => Promise<ProgramStylesResponseV1>,
  limit = PROGRAM_REQUEST_MAX_BYTES,
): Promise<ProgramStylesV1> {
  const bytes = (value: unknown): number =>
    new TextEncoder().encode(JSON.stringify(value)).byteLength;
  const base = bytes({ epochId, classes: [] });
  const parts: string[][] = [];
  let part: string[] = [],
    size = base;
  for (const name of classes) {
    if (part.length > 0 && size + 1 + bytes(name) > limit) {
      parts.push(part);
      part = [];
      size = base;
    }
    size += bytes(name) + (part.length === 0 ? 0 : 1);
    part.push(name);
  }
  if (part.length > 0) parts.push(part);
  const settled = await Promise.allSettled(
    parts.map(async (names) => {
      const answer = await send(epochId, names);
      if (!answer.ok) throw new ProgramStyleRefusal(answer.diagnostics);
      if (answer.styles.epochId !== epochId)
        throw new ProgramStyleEpochError(answer.styles.epochId, epochId);
      return answer.styles;
    }),
  );
  const failures = settled.flatMap((row) =>
    row.status === "rejected" ? [row.reason as unknown] : [],
  );
  if (failures.length > 0) throw failures.find(retryable) ?? failures[0];
  const answers = settled.map((row) => (row as PromiseFulfilledResult<ProgramStylesV1>).value);
  const support = new Map(
    answers.flatMap((answer) => answer.support.map((row) => [row.id, row] as const)),
  );
  return Object.freeze({
    epochId,
    candidates: Object.freeze(answers.flatMap((answer) => answer.candidates)),
    classes: Object.freeze(answers.flatMap((answer) => answer.classes)),
    entries: Object.freeze(answers.flatMap((answer) => answer.entries)),
    support: Object.freeze([...support.values()]),
  });
}

export interface ProgramStyleRegistryOptions {
  /**
   * Receives a coded failure of work queued behind a release activation. That work runs after the
   * release committed, so its failure cannot undo or fail the release. Never throws.
   */
  readonly report?: (diagnostic: ClientRevisionBootDiagnostic) => void;
}

const MARKER = /^(?:group|peer)(?:\/[^\s]+)?$/u;
const THEME_LAYER = /^@layer\s+theme\s*\{/u;
/**
 * A theme-variable support entry goes before the sheet's first `@layer theme` block: its values come
 * from the same epoch, but a project rule that customizes a variable in that layer must still win,
 * as it would after Tailwind's own theme rule in one build. Other support rules are appended.
 */
function supportPosition(sheet: ProgramStyleSheet, css: string): number {
  if (THEME_LAYER.test(css.trimStart())) {
    for (let index = 0; index < sheet.cssRules.length; index += 1) {
      const rule = sheet.cssRules[index]!;
      if (
        rule.name === "theme" &&
        rule.cssRules !== undefined &&
        (rule.cssText === undefined || rule.cssText.startsWith("@layer"))
      )
        return index;
    }
  }
  return sheet.cssRules.length;
}
const available = (state: SheetState, name: string): boolean =>
  state.covered.has(name) ||
  state.entries.has(name) ||
  state.ruleless.has(name) ||
  MARKER.test(name);

export function createProgramStyleRegistry(
  options: ProgramStyleRegistryOptions = {},
): ProgramStyleRegistry {
  const instances = new Map<object, ReadonlySet<string>>();
  /** Revisions begun and not yet settled; their classes are counted. */
  const opened = new Set<{ readonly instance: object; readonly next: ReadonlySet<string> }>();
  const stops = new Map<object, ProgramStyleStop>();
  const counts = new Map<string, number>();
  let current: SheetState | undefined;
  let locked: Promise<void> | undefined;
  let unlock: (() => void) | undefined;
  const ready: (() => void)[] = [];
  const deferred: (() => void)[] = [];

  const protect = <T>(work: () => T): T => {
    try {
      return work();
    } catch (error) {
      throw error instanceof ProgramStyleError
        ? error
        : new ProgramStyleError(error instanceof Error ? error.message : String(error));
    }
  };
  const install = (state: SheetState): void =>
    protect(() => {
      for (const entry of state.support.values()) {
        // Support rules live outside utilities and are never removed during an epoch.
        if (!state.supportInstalled.has(entry.id)) {
          state.sheet.insertRule(entry.css, supportPosition(state.sheet, entry.css));
          state.supportInstalled.add(entry.id);
        }
      }
      for (const [name, entries] of state.entries) {
        if (
          !counts.has(name) ||
          state.covered.has(name) ||
          state.rows.some((row) => row.program && row.entry.class === name)
        )
          continue;
        for (const entry of entries) {
          let low = 0,
            high = state.rows.length;
          while (low < high) {
            const middle = (low + high) >>> 1;
            if (compareStyleRuleKeys(state.rows[middle]!.entry.key, entry.key) <= 0)
              low = middle + 1;
            else high = middle;
          }
          const position =
            low < state.rows.length
              ? state.rows[low]!.position
              : state.rows.length === 0
                ? state.index.utilityInsertionIndex
                : state.rows[state.rows.length - 1]!.position + 1;
          state.layer.insertRule(entry.css, position);
          for (const row of state.rows) if (row.position >= position) row.position += 1;
          state.rows.splice(low, 0, { entry, position, program: true });
        }
      }
      for (let i = state.rows.length - 1; i >= 0; i -= 1) {
        const row = state.rows[i]!;
        if (!row.program || counts.has(row.entry.class)) continue;
        state.layer.deleteRule(row.position);
        state.rows.splice(i, 1);
        for (const other of state.rows) if (other.position > row.position) other.position -= 1;
      }
    });
  const add = (classes: ReadonlySet<string>): void => {
    for (const name of classes) counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  const remove = (classes: ReadonlySet<string>): void => {
    for (const name of classes) {
      const count = counts.get(name)! - 1;
      if (count === 0) counts.delete(name);
      else counts.set(name, count);
    }
  };
  /** `requested` minus the answered rule-producing classes produce no rule in this epoch. */
  const merge = (
    state: SheetState,
    styles: ProgramStylesV1,
    requested: readonly string[],
  ): void => {
    if (styles.epochId !== state.index.epochId)
      throw new ProgramStyleEpochError(styles.epochId, state.index.epochId);
    const byClass = new Map<string, StyleRuleEntry[]>();
    for (const entry of styles.entries) {
      const list = byClass.get(entry.class) ?? [];
      list.push(entry);
      byClass.set(entry.class, list);
    }
    for (const [name, entries] of byClass) state.entries.set(name, entries);
    for (const entry of styles.support) state.support.set(entry.id, entry);
    const produced = new Set(styles.classes);
    for (const name of requested) if (!produced.has(name)) state.ruleless.add(name);
  };
  const reportError = (error: unknown): void => {
    const diagnostic =
      programStyleDiagnosticV1(error) ??
      programStyleDiagnosticV1(
        new ProgramStyleError(error instanceof Error ? error.message : String(error), "coherence"),
      )!;
    try {
      options.report?.(diagnostic);
    } catch {
      /* reporting never fails settlement */
    }
  };
  const settleLock = (): void => {
    locked = undefined;
    const wake = unlock;
    unlock = undefined;
    // Queued work runs after the release settled. Each item is independent: one CSSOM failure
    // neither skips the others (their counts) nor surfaces as a failure of the settled release.
    for (const work of deferred.splice(0)) {
      try {
        work();
      } catch (error) {
        const diagnostic =
          programStyleDiagnosticV1(error) ??
          programStyleDiagnosticV1(new ProgramStyleError(String(error)))!;
        try {
          options.report?.(diagnostic);
        } catch {
          /* reporting never fails settlement */
        }
      }
    }
    wake?.();
    for (const wakeReady of ready.splice(0)) wakeReady();
  };
  /** Every live activation's classes: committed, and begun but not settled. */
  const uses = (): Map<object, Set<string>> => {
    const map = new Map<object, Set<string>>();
    const note = (instance: object, classes: ReadonlySet<string>): void => {
      const set = map.get(instance) ?? new Set<string>();
      for (const name of classes) set.add(name);
      map.set(instance, set);
    };
    for (const [instance, classes] of instances) note(instance, classes);
    for (const row of opened) note(row.instance, row.next);
    return map;
  };
  return {
    async beginRevision(instance, styles, stop) {
      const requested = styles.candidates;
      const next = new Set(requested);
      let refreshed: SheetState | undefined;
      let state: SheetState;
      for (;;) {
        while (locked !== undefined || current === undefined) {
          if (locked !== undefined) await locked;
          else await new Promise<void>((resolve) => ready.push(resolve));
        }
        const adopted = current;
        state = adopted;
        if (styles.epochId === adopted.index.epochId) merge(adopted, styles, requested);
        else if ([...next].some((name) => !available(adopted, name)))
          throw new ProgramStyleEpochError(styles.epochId, adopted.index.epochId);
        const missing = [...next].filter((name) => !available(adopted, name)).sort();
        if (missing.length === 0) break;
        // The response's basis sheet covered these, but a same-epoch compaction release committed
        // since dropped them. Ask the adopted release once; then re-check, since
        // another release may have committed meanwhile.
        if (refreshed === adopted)
          throw new ProgramStyleError(
            `Program class ${missing[0]} has no rule in this epoch`,
            "coherence",
          );
        refreshed = adopted;
        merge(adopted, await adopted.refresh(adopted.index.epochId, missing), missing);
      }
      add(next);
      try {
        install(state);
      } catch (error) {
        remove(next);
        install(state);
        throw error;
      }
      if (stop !== undefined) stops.set(instance, stop);
      const row = { instance, next };
      opened.add(row);
      let open = true;
      const finish = (commit: boolean): void => {
        if (!open) return;
        open = false;
        const work = (): void => {
          opened.delete(row);
          const prior = instances.get(instance);
          if (commit) {
            if (prior !== undefined) remove(prior);
            instances.set(instance, next);
          } else {
            remove(next);
            if (prior === undefined && ![...opened].some((other) => other.instance === instance))
              stops.delete(instance);
          }
          if (current !== undefined) install(current);
        };
        if (locked === undefined) work();
        else deferred.push(work);
      };
      return { commit: () => finish(true), rollback: () => finish(false) };
    },
    release(instance) {
      const work = (): void => {
        stops.delete(instance);
        const classes = instances.get(instance);
        if (classes === undefined) return;
        instances.delete(instance);
        remove(classes);
        if (current !== undefined) install(current);
      };
      if (locked === undefined) work();
      else deferred.push(work);
    },
    has(epochId, name) {
      return current?.index.epochId === epochId && available(current, name);
    },
    emptyProjectSheet(epochId) {
      return current?.index.epochId === epochId && current.empty;
    },
    adoptedEpochId: () => current?.index.epochId,
    hasActivations: () => instances.size > 0,
    async prepareRelease(sheet, index, refresh) {
      if (locked !== undefined)
        throw new ProgramStyleError("a release style activation is already open", "coherence");
      locked = new Promise<void>((resolve) => {
        unlock = resolve;
      });
      try {
        const empty = sheet.cssRules.length === 0;
        let layer = Array.from(sheet.cssRules).find((rule) => rule.name === "utilities") as
          | UtilityLayer
          | undefined;
        if (layer === undefined) {
          if (index.rules.length !== 0)
            throw new ProgramStyleError(
              "the project sheet has no indexed utilities layer",
              "coherence",
            );
          const position = sheet.insertRule("@layer utilities {}", sheet.cssRules.length);
          layer = sheet.cssRules[position] as UtilityLayer;
        }
        const state: SheetState = {
          sheet,
          index,
          layer,
          covered: new Set(index.rules.map((row) => row.class)),
          rows: index.rules.map((entry) => ({
            entry,
            position: entry.cssRuleIndex,
            program: false,
          })),
          entries: new Map(),
          support: new Map(),
          supportInstalled: new Set(),
          ruleless: new Set(),
          refresh,
          empty,
        };
        if (current?.index.epochId === index.epochId) {
          for (const [name, entries] of current.entries) state.entries.set(name, entries);
          for (const [id, entry] of current.support) state.support.set(id, entry);
          for (const name of current.ruleless) state.ruleless.add(name);
        }
        // Within an epoch the accumulator only grows, except candidate-envelope compaction, which
        // rebuilds it from the current corpus under the same epoch: a class the
        // predecessor sheet covered can be absent here. Ordinary class edits leave nothing missing.
        const missing = (classes: Iterable<string>): string[] =>
          [...classes].filter((name) => !available(state, name)).sort();
        // Revision changes wait for the lock, so the live activations stay fixed until settlement.
        const live = uses();
        const failed = new Map<object, unknown>();
        const requested = missing(counts.keys());
        if (requested.length > 0) {
          try {
            merge(state, await refresh(index.epochId, requested), requested);
          } catch (error) {
            if (retryable(error)) throw error;
            // A refused batch names no activation: ask per activation, so a refusal stops only
            // the activations whose classes it refuses.
            for (const [instance, classes] of live) {
              const own = missing(classes);
              if (own.length === 0) continue;
              try {
                merge(state, await refresh(index.epochId, own), own);
              } catch (cause) {
                if (retryable(cause)) throw cause;
                failed.set(instance, cause);
              }
            }
          }
        }
        for (const [instance, classes] of live) {
          const lost = failed.has(instance) ? [] : missing(classes);
          if (lost.length > 0) {
            failed.set(
              instance,
              new ProgramStyleError(
                `Program class ${lost[0]} has no rule in the replacement epoch`,
                "coherence",
              ),
            );
          }
        }
        install(state);
        let open = true;
        return {
          commit() {
            if (!open) return;
            open = false;
            current = state;
            settleLock();
            // The release is committed; activations it cannot style stop, coded. An activation
            // released meanwhile has nothing to stop.
            for (const [instance, error] of failed) {
              const stop = stops.get(instance);
              if (stop === undefined) {
                if (instances.has(instance) || [...opened].some((row) => row.instance === instance))
                  reportError(error);
                continue;
              }
              try {
                stop(error);
              } catch {
                reportError(error);
              }
            }
          },
          rollback() {
            if (!open) return;
            open = false;
            settleLock();
          },
        };
      } catch (error) {
        settleLock();
        throw error;
      }
    },
  };
}
