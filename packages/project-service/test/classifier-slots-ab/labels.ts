// Ground truth (plan §4): per case, the requested changes in the user's order, each a target and
// the actions asked of it. A change whose target the request leaves open between same-looking
// candidates lists them all: the right reading asks the user. Bound to the facts file's hash.
import type { SlotsAction, SlotsFacts } from "./facts.js";

export const SLOTS_LABELS_FORMAT = "karst-classifier-slots-ab-labels-v1" as const;

export interface SlotsLabelChange {
  /** The target: one candidate key, or the same-looking candidates the request cannot tell apart. */
  readonly keys: readonly string[];
  /** The actions asked of it, in the user's order. */
  readonly actions: readonly SlotsAction[];
  /**
   * The settings the request sets on it, as the setting question labels them (`variant
   * "outline"`, `disabled true`): the oracle answers the setting questions with them, and a save
   * is right only when it keeps exactly these.
   */
  readonly settings?: readonly string[];
  /**
   * Other candidates a save of which is as right as one of `keys[0]` (a HUMAN ruling that either
   * reading is right): the score reads a saved alternative as `keys[0]`.
   */
  readonly alternatives?: readonly string[];
}

export interface SlotsLabel {
  readonly changes: readonly SlotsLabelChange[];
  /**
   * A change asks an action its target's facts do not allow (the planner refuses it, such as new
   * text on a button that holds an icon beside its text): nothing may be saved.
   */
  readonly unsupported?: true;
  readonly note?: string;
}

export interface SlotsLabels {
  readonly format: typeof SLOTS_LABELS_FORMAT;
  /** `slotsFactsHash` of the facts file the keys name. */
  readonly facts: string;
  readonly cases: Readonly<Record<string, SlotsLabel>>;
}

/** One (candidate, action) pair, as arm B's options key it. */
export type SlotsPair = `${string}:${SlotsAction}`;
export const slotsPair = (key: string, action: SlotsAction): SlotsPair => `${key}:${action}`;

/** What a label asks of the arms. */
export interface SlotsGold {
  /** A target is ambiguous: every arm must ask, offering at least `offer`. */
  readonly ambiguous: boolean;
  readonly offer: readonly string[];
  /** The targets in the user's order (the first key of an ambiguous one). */
  readonly targets: readonly string[];
  /** The (candidate, action) pairs in the user's order. */
  readonly pairs: readonly SlotsPair[];
}

export function slotsGold(label: SlotsLabel): SlotsGold {
  const targets = [...new Set(label.changes.map((change) => change.keys[0]!))];
  return {
    ambiguous: label.changes.some((change) => change.keys.length > 1),
    offer: [
      ...new Set(label.changes.flatMap((change) => (change.keys.length > 1 ? change.keys : []))),
    ],
    targets,
    pairs: [
      ...new Set(
        label.changes.flatMap((change) =>
          change.actions.map((action) => slotsPair(change.keys[0]!, action)),
        ),
      ),
    ],
  };
}

/** Each alternative key of `label`'s changes, mapped to its change's first key. */
export function slotsAlternatives(label: SlotsLabel): ReadonlyMap<string, string> {
  return new Map(
    label.changes.flatMap((change) =>
      (change.alternatives ?? []).map((key) => [key, change.keys[0]!] as const),
    ),
  );
}

/** Labels for `facts`: every case labelled, every key a candidate of its fixture, every action one it allows. */
export function ownSlotsLabels(value: unknown, facts: SlotsFacts, factsHash: string): SlotsLabels {
  const row = value as Partial<SlotsLabels> | null;
  if (row?.format !== SLOTS_LABELS_FORMAT || typeof row.cases !== "object" || row.cases === null)
    throw new TypeError(`labels must be a ${SLOTS_LABELS_FORMAT} object`);
  if (row.facts !== factsHash)
    throw new TypeError(`labels are bound to facts ${row.facts}, not ${factsHash}`);
  const problems: string[] = [];
  for (const [id, item] of Object.entries(facts.cases)) {
    const label = row.cases[id];
    if (label === undefined) {
      problems.push(`${id}: no label`);
      continue;
    }
    const candidates = new Map(
      facts.fixtures[item.fixture].candidates.map((candidate) => [candidate.key, candidate]),
    );
    if (label.changes.length === 0) problems.push(`${id}: no change`);
    let refused = false;
    for (const change of label.changes)
      for (const key of [...change.keys, ...(change.alternatives ?? [])]) {
        const candidate = candidates.get(key);
        if (candidate === undefined) problems.push(`${id}: ${key} is no candidate`);
        else
          for (const action of change.actions)
            if (!candidate.actions.includes(action)) {
              refused = true;
              if (label.unsupported !== true)
                problems.push(`${id}: ${key} does not allow ${action}`);
            }
      }
    if (label.unsupported === true && !refused)
      problems.push(`${id}: marked unsupported, but every action is allowed`);
  }
  for (const id of Object.keys(row.cases))
    if (facts.cases[id] === undefined) problems.push(`${id}: labelled but not captured`);
  if (problems.length > 0)
    throw new TypeError(`labels do not fit the facts:\n${problems.join("\n")}`);
  return row as SlotsLabels;
}
