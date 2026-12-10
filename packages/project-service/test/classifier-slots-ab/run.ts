// Runs arms over cases and repetitions, scores each run, and writes the summary tables. Each arm A
// run also yields an A' record: the same answers read with A's rule variant, at A's cost.
import type { ClassifierClient } from "@karst/classifier/client";
import {
  runSlotsArm,
  SLOTS_ARMS,
  SLOTS_FOCUS_PURPOSE,
  type SlotsArm,
  type SlotsArmRun,
  type SlotsScoredArm,
} from "./arms.js";
import { SLOTS_CASE_CLASSES, SLOTS_CORPUS, type SlotsCase, type SlotsCaseClass } from "./corpus.js";
import type { SlotsCaseFacts, SlotsElementFactsFile, SlotsFacts } from "./facts.js";
import type { SlotsLabel, SlotsLabels } from "./labels.js";
import {
  scoreSlotsRun,
  summarizeSlotsScores,
  type SlotsCaseScore,
  type SlotsSummaryRow,
} from "./score.js";

export interface SlotsRunRecord {
  readonly case: string;
  readonly class: SlotsCaseClass;
  readonly arm: SlotsScoredArm;
  readonly rep: number;
  readonly run: SlotsArmRun;
  readonly score: SlotsCaseScore;
}

/** The client one arm's run of one case asks through. */
export type SlotsClientFor = (input: {
  readonly arm: SlotsArm;
  readonly case: string;
  readonly rep: number;
  readonly item: SlotsCaseFacts;
  readonly label: SlotsLabel;
}) => ClassifierClient;

export async function runSlotsCorpus(input: {
  /** The corpus the cases' classes come from; the main corpus when absent. */
  readonly corpus?: readonly SlotsCase[];
  readonly facts: SlotsFacts;
  readonly labels: SlotsLabels;
  readonly cases: readonly string[];
  readonly arms?: readonly SlotsArm[];
  readonly reps: number;
  readonly clientFor: SlotsClientFor;
  readonly onRun?: (record: SlotsRunRecord) => void;
  /** Where the records go as each run ends, so a run stopped by a cap keeps the finished ones. */
  readonly into?: SlotsRunRecord[];
  /** The element facts arm A and its variants plan a setting on. */
  readonly elementFacts?: SlotsElementFactsFile;
}): Promise<SlotsRunRecord[]> {
  const records: SlotsRunRecord[] = input.into ?? [];
  const classOf = new Map((input.corpus ?? SLOTS_CORPUS).map((row) => [row.id, row.class]));
  for (let rep = 1; rep <= input.reps; rep += 1)
    for (const id of input.cases) {
      const item = input.facts.cases[id];
      const label = input.labels.cases[id];
      if (item === undefined || label === undefined) throw new Error(`${id}: no facts or label`);
      const fixture = input.facts.fixtures[item.fixture];
      for (const arm of input.arms ?? SLOTS_ARMS) {
        const elements = input.elementFacts?.fixtures[item.fixture]?.elements;
        const run = await runSlotsArm({
          arm,
          client: input.clientFor({ arm, case: id, rep, item, label }),
          fixture,
          item,
          ...(elements === undefined ? {} : { elements }),
        });
        const record = {
          case: id,
          class: classOf.get(id)!,
          arm,
          rep,
          run,
          score: scoreSlotsRun(run, label, fixture),
        };
        records.push(record);
        input.onRun?.(record);
        if (arm === "A") {
          const variant = { ...run, arm: "A'" as const, reading: run.variant ?? run.reading };
          records.push({
            ...record,
            arm: "A'",
            run: variant,
            score: scoreSlotsRun(variant, label, fixture),
          });
        }
        // The same answers without the focused round: the form it was asked before, at the cost
        // of the calls before it.
        if (arm === "F" || arm === "FW") {
          const at = run.calls.findIndex((call) => call.purpose.startsWith(SLOTS_FOCUS_PURPOSE));
          const base = {
            ...run,
            arm: arm === "F" ? ("F0" as const) : ("FW0" as const),
            reading: run.focus?.base ?? run.reading,
            calls: at < 0 ? run.calls : run.calls.slice(0, at),
          };
          records.push({
            ...record,
            arm: base.arm,
            run: base,
            score: scoreSlotsRun(base, label, fixture),
          });
        }
      }
    }
  return records;
}

export function summarizeSlotsRecords(records: readonly SlotsRunRecord[]): {
  readonly arms: Readonly<Record<string, SlotsSummaryRow>>;
  readonly classes: Readonly<Record<string, Readonly<Record<string, SlotsSummaryRow>>>>;
} {
  const arms = [...new Set(records.map((record) => record.arm))];
  const of = (rows: readonly SlotsRunRecord[]) =>
    summarizeSlotsScores(rows.map((row) => row.score));
  return {
    arms: Object.fromEntries(
      arms.map((arm) => [arm, of(records.filter((record) => record.arm === arm))]),
    ),
    classes: Object.fromEntries(
      SLOTS_CASE_CLASSES.flatMap((kind) => {
        const rows = records.filter((record) => record.class === kind);
        return rows.length === 0
          ? []
          : [
              [
                kind,
                Object.fromEntries(
                  arms.map((arm) => [arm, of(rows.filter((record) => record.arm === arm))]),
                ),
              ],
            ];
      }),
    ),
  };
}

/** The arms read from another arm's answers, which make no call of their own. */
export const SLOTS_DERIVED_ARMS: ReadonlySet<SlotsScoredArm> = new Set(["A'", "F0", "FW0"]);

/** The cost table: calls and estimated input tokens per arm; A', F0 and FW0 cost nothing of their own. */
export function formatSlotsCost(records: readonly SlotsRunRecord[]): string {
  const { arms } = summarizeSlotsRecords(
    records.filter((record) => !SLOTS_DERIVED_ARMS.has(record.arm)),
  );
  const lines = ["| Arm | Runs | Calls | Estimated input tokens |", "|---|---:|---:|---:|"];
  for (const [arm, row] of Object.entries(arms))
    lines.push(`| ${arm} | ${row.runs} | ${row.calls} | ${row.estimatedInputTokens} |`);
  return lines.join("\n");
}

/** The metric tables of §5, per arm overall and per class. */
export function formatSlotsSummary(records: readonly SlotsRunRecord[]): string {
  const { arms, classes } = summarizeSlotsRecords(records);
  const header =
    "| Arm | Runs | Right (targets) | Right (pairs) | Unneeded asks | Silent wrong (targets) | Silent wrong (pairs) | Asks | Leaves (wrong) | Faults | Targets exact | Pairs exact | Order exact | False extras (+enclosing) | Shortlist misses | Form cuts | Calls | Est. input | Input | Output | Latency ms |";
  const rule = "|---|" + "---:|".repeat(20);
  // A' pairs are unknown where arm A asked no capability round for its targets: pairs-level
  // columns count over the known runs, shown as n/k.
  const known = (count: number, value: SlotsSummaryRow) =>
    value.pairsUnknown === 0 ? `${count}` : `${count}/${value.runs - value.pairsUnknown}`;
  const row = (name: string, value: SlotsSummaryRow) =>
    `| ${name} | ${value.runs} | ${value.targetsRight} | ${known(value.right, value)} | ${value.unneededAsks} | ${value.silentWrongTargets} | ${known(value.silentWrong, value)} | ${value.asks} | ${value.leaves} (${value.wrongLeaves}) | ${value.faults} | ${value.targetsExact} | ${value.pairsExact} | ${value.orderMeasured === 0 ? "n/a" : `${value.orderExact}/${value.orderMeasured}`} | ${value.falseExtras} (+${value.enclosingExtras}) | ${value.shortlistMisses} | ${value.formCuts} | ${value.calls} | ${value.estimatedInputTokens} | ${value.inputTokens} | ${value.outputTokens} | ${value.latencyMs} |`;
  const parts = [
    "Overall",
    "",
    header,
    rule,
    ...Object.entries(arms).map(([arm, value]) => row(arm, value)),
  ];
  for (const [kind, byArm] of Object.entries(classes))
    parts.push(
      "",
      `Class ${kind}`,
      "",
      header,
      rule,
      ...Object.entries(byArm).map(([arm, value]) => row(arm, value)),
    );
  return parts.join("\n");
}
