// The metrics of plan §5 for one arm's reading of one case, and their sums per arm and class.
// An ask where the label has one right reading is an error (`unneededAsk`, HUMAN 2026-11-22),
// counted beside silent wrongs.
import { EDIT_TARGETS_MAX } from "@karst/classifier/forms";
import { SLOTS_COUNT, slotsArmAFamily, type SlotsArmRun, type SlotsScoredArm } from "./arms.js";
import type { SlotsFixtureFacts } from "./facts.js";
import { slotsAlternatives, slotsGold, type SlotsLabel } from "./labels.js";

/** What the right reading is for an arm: ask on an open target, leave past the arm's limit, else save. */
export type SlotsExpected = "save" | "ask" | "leave";

export function slotsExpected(arm: SlotsScoredArm, label: SlotsLabel): SlotsExpected {
  const gold = slotsGold(label);
  if (gold.ambiguous) return "ask";
  if (label.unsupported === true) return "leave";
  if (arm === "B") return gold.pairs.length > SLOTS_COUNT - 1 ? "leave" : "save";
  const limit = arm === "B2" ? SLOTS_COUNT - 1 : EDIT_TARGETS_MAX;
  return gold.targets.length > limit ? "leave" : "save";
}

export interface SlotsCaseScore {
  readonly expected: SlotsExpected;
  readonly outcome: SlotsArmRun["reading"]["kind"];
  /** The outcome is the expected one (an ask offers every open candidate; a save has the gold pairs); null when the pairs are unknown (A'). */
  readonly outcomeRight: boolean | null;
  /** The same with a save judged by its targets alone. */
  readonly targetsRight: boolean;
  readonly targetsExact: boolean;
  readonly pairsExact: boolean;
  /** The pairs are unknown: A' saved targets whose capability rounds arm A never asked. */
  readonly pairsUnknown: boolean;
  /** Arms B and B2: their order equals the stated order; arm A: null (not measurable). */
  readonly orderExact: boolean | null;
  readonly falseExtras: number;
  /** Extras that enclose a gold target. */
  readonly enclosingExtras: number;
  /** Asked the user although the label has one right reading. */
  readonly unneededAsk: boolean;
  /** Left the classifier although the label says to save or ask. */
  readonly wrongLeave: boolean;
  /** Saved without asking, and wrong (pairs); null when the pairs are unknown. */
  readonly silentWrong: boolean | null;
  /** Saved without asking, and the targets wrong. */
  readonly silentWrongTargets: boolean;
  /** Gold targets the slot options' shortlist left out. */
  readonly shortlistMisses: number;
  /** Labelled targets a `targets` form does not list: the user can reach them only through "something not listed". */
  readonly formCuts: number;
  readonly calls: number;
  readonly estimatedInputTokens: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly latencyMs: number;
}

export function scoreSlotsRun(
  run: SlotsArmRun,
  label: SlotsLabel,
  fixture: SlotsFixtureFacts,
): SlotsCaseScore {
  const gold = slotsGold(label);
  const expected = slotsExpected(run.arm, label);
  const reading = run.reading;
  const within = new Map(fixture.candidates.map((candidate) => [candidate.key, candidate.within]));
  const sameSet = (left: readonly string[], right: readonly string[]) =>
    left.length === right.length && new Set([...left, ...right]).size === right.length;
  const saved = reading.kind === "save";
  // A saved alternative of a change's target (`SlotsLabelChange.alternatives`) reads as that
  // target, unless the save has the target or an earlier alternative of it: then it is an extra.
  const alternatives = slotsAlternatives(label);
  const reads = new Map<string, string>();
  if (saved) {
    const taken = new Set(reading.targets.filter((key) => !alternatives.has(key)));
    for (const key of reading.targets) {
      const target = alternatives.get(key);
      if (target === undefined || taken.has(target)) continue;
      taken.add(target);
      reads.set(key, target);
    }
  }
  const own = (key: string): string => reads.get(key) ?? key;
  const targets = saved ? reading.targets.map(own) : [];
  const pairs = saved
    ? reading.pairs.map((pair) => {
        const at = pair.lastIndexOf(":");
        return `${own(pair.slice(0, at))}${pair.slice(at)}`;
      })
    : [];
  const pairsUnknown = saved && reading.pairsUnknown === true;
  const targetsExact = saved && sameSet([...new Set(targets)], gold.targets);
  // A target whose label lists its settings keeps exactly those (the setting questions' picks
  // not dropped).
  const settingsExact = label.changes.every(
    (change) =>
      change.settings === undefined ||
      sameSet(
        [
          ...new Set(
            (run.settings ?? []).flatMap((row) =>
              own(row.key) === change.keys[0] && !row.dropped && typeof row.picked === "string"
                ? [row.picked]
                : [],
            ),
          ),
        ],
        change.settings,
      ),
  );
  const pairsExact =
    saved && !pairsUnknown && sameSet([...new Set(pairs)], gold.pairs) && settingsExact;
  const goldOrder = run.arm === "B" ? gold.pairs : gold.targets;
  const order =
    !saved || slotsArmAFamily(run.arm) ? null : run.arm === "B" ? [...pairs] : [...targets];
  const orderExact =
    order === null
      ? null
      : order.length === goldOrder.length && order.every((key, index) => key === goldOrder[index]);
  const extras = targets.filter((key) => !gold.targets.includes(key));
  const enclosing = extras.filter((key) =>
    gold.targets.some((target) => within.get(target)?.includes(key) === true),
  );
  const kindRight =
    reading.kind === expected &&
    (reading.kind !== "ask" || gold.offer.every((key) => reading.offered.includes(key)));
  const usage = run.calls.reduce(
    (sum, call) => ({
      input: sum.input + (call.usage?.inputTokens ?? 0),
      output: sum.output + (call.usage?.outputTokens ?? 0),
    }),
    { input: 0, output: 0 },
  );
  return {
    expected,
    outcome: reading.kind,
    outcomeRight: pairsUnknown ? null : kindRight && (reading.kind !== "save" || pairsExact),
    targetsRight: kindRight && (reading.kind !== "save" || targetsExact),
    targetsExact,
    pairsExact,
    pairsUnknown,
    orderExact,
    falseExtras: extras.length - enclosing.length,
    enclosingExtras: enclosing.length,
    unneededAsk: reading.kind === "ask" && expected === "save",
    wrongLeave: reading.kind === "leave" && expected !== "leave",
    silentWrong: pairsUnknown ? null : saved && !(expected === "save" && pairsExact),
    silentWrongTargets: saved && !(expected === "save" && targetsExact),
    shortlistMisses:
      run.offered === undefined
        ? 0
        : label.changes
            .flatMap((change) => change.keys)
            .filter((key) => !run.offered!.includes(key)).length,
    formCuts:
      reading.kind === "ask" && reading.why === "targets form"
        ? label.changes
            .flatMap((change) => change.keys)
            .filter((key) => !reading.offered.includes(key)).length
        : 0,
    calls: run.calls.length,
    estimatedInputTokens: run.calls.reduce((sum, call) => sum + call.estimatedTokens, 0),
    inputTokens: usage.input,
    outputTokens: usage.output,
    latencyMs: run.calls.reduce((sum, call) => sum + call.latencyMs, 0),
  };
}

export interface SlotsSummaryRow {
  readonly runs: number;
  /** Right with pairs, over the runs whose pairs are known. */
  readonly right: number;
  readonly targetsRight: number;
  readonly pairsUnknown: number;
  readonly targetsExact: number;
  readonly pairsExact: number;
  /** Order exact over the saved runs whose order is measurable. */
  readonly orderExact: number;
  readonly orderMeasured: number;
  readonly falseExtras: number;
  readonly enclosingExtras: number;
  readonly asks: number;
  readonly unneededAsks: number;
  readonly leaves: number;
  readonly wrongLeaves: number;
  readonly faults: number;
  /** Silent wrongs by pairs, over the runs whose pairs are known. */
  readonly silentWrong: number;
  readonly silentWrongTargets: number;
  readonly shortlistMisses: number;
  readonly formCuts: number;
  readonly calls: number;
  readonly estimatedInputTokens: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly latencyMs: number;
}

export function summarizeSlotsScores(scores: readonly SlotsCaseScore[]): SlotsSummaryRow {
  const count = (test: (score: SlotsCaseScore) => boolean) => scores.filter(test).length;
  const sum = (field: (score: SlotsCaseScore) => number) =>
    scores.reduce((total, score) => total + field(score), 0);
  return {
    runs: scores.length,
    right: count((score) => score.outcomeRight === true),
    targetsRight: count((score) => score.targetsRight),
    pairsUnknown: count((score) => score.pairsUnknown),
    targetsExact: count((score) => score.targetsExact),
    pairsExact: count((score) => score.pairsExact),
    orderExact: count((score) => score.orderExact === true),
    orderMeasured: count((score) => score.orderExact !== null),
    falseExtras: sum((score) => score.falseExtras),
    enclosingExtras: sum((score) => score.enclosingExtras),
    asks: count((score) => score.outcome === "ask"),
    unneededAsks: count((score) => score.unneededAsk),
    leaves: count((score) => score.outcome === "leave"),
    wrongLeaves: count((score) => score.wrongLeave),
    faults: count((score) => score.outcome === "fault"),
    silentWrong: count((score) => score.silentWrong === true),
    silentWrongTargets: count((score) => score.silentWrongTargets),
    shortlistMisses: sum((score) => score.shortlistMisses),
    formCuts: sum((score) => score.formCuts),
    calls: sum((score) => score.calls),
    estimatedInputTokens: sum((score) => score.estimatedInputTokens),
    inputTokens: sum((score) => score.inputTokens),
    outputTokens: sum((score) => score.outputTokens),
    latencyMs: sum((score) => score.latencyMs),
  };
}
