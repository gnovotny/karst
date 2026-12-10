// Playing a cut-off replay turn again (D27), below the DOM: the project restore to the prompt's
// record (none when nothing was accepted since), then the rewind, then `uncheck`; any step that
// fails ends the repair and nothing after it runs.
import { describe, expect, test } from "vitest";

import type { MoveResult } from "../src/panel/conversation-versions";
import type { HistoryCommandResult } from "../src/panel/history-channel";
import { repairCutOffTurn, type ReplayRepairPorts } from "../src/panel/replay-repair";

const listed = (sequence: number, revision: string) => ({
  sequence,
  annotation: {
    accepted: {
      acceptedRevisionId: revision,
      acceptedRecordId: revision.replace("apr2_", "aprr3_"),
    },
  },
});
const SELECTOR = { acceptedRevisionId: "apr2_b3:40", acceptedRecordId: "aprr3_b3:40" } as const;
const ACCEPTED: HistoryCommandResult = {
  kind: "served",
  value: {
    kind: "restore",
    outcome: "accepted",
    target: SELECTOR,
    accepted: SELECTOR,
    delivery: {
      sourceSynchronization: { kind: "synchronized" },
      application: { kind: "active" },
      servedPromotion: { kind: "served" },
    },
  },
};
const REFUSED: HistoryCommandResult = { kind: "refused", diagnostics: [] };
const MOVED: MoveResult = { ok: true };
const NOT_MOVED = {
  ok: false,
  failure: { kind: "pi", requestId: "r1", command: "navigate_tree", error: "Busy." },
} as MoveResult;

function ports(changes: {
  readonly listed?: unknown;
  readonly restore?: HistoryCommandResult | null;
  readonly rewind?: MoveResult;
  readonly uncheck?: boolean;
  /** The step after which the replay is stopped (a differing result's `stop`, D4). */
  readonly stopAfter?: string;
}) {
  const steps: string[] = [];
  const stopped = (): boolean =>
    changes.stopAfter !== undefined && steps.some((step) => step.startsWith(changes.stopAfter!));
  const all: ReplayRepairPorts = {
    revisions: async (revision) => {
      steps.push(`revisions ${revision}`);
      return (
        "listed" in changes ? changes.listed : [listed(45, "apr2_b3:45"), listed(40, "apr2_b3:40")]
      ) as never;
    },
    restore: async (offer) => {
      steps.push(
        `restore ${offer.target.acceptedRevisionId} against ${offer.latest.acceptedRevisionId}`,
      );
      return "restore" in changes ? changes.restore! : ACCEPTED;
    },
    rewind: async () => {
      steps.push("rewind");
      return changes.rewind ?? MOVED;
    },
    uncheck: async () => {
      steps.push("uncheck");
      return changes.uncheck ?? true;
    },
    stopped,
  };
  return { all, steps };
}

describe("a cut-off turn played again (D27)", () => {
  test("restores the prompt's revision, rewinds, then unchecks the turn", async () => {
    const { all, steps } = ports({});
    expect(await repairCutOffTurn("apr2_b3:40", all)).toBe(true);
    expect(steps).toEqual([
      "revisions apr2_b3:40",
      "restore apr2_b3:40 against apr2_b3:45",
      "rewind",
      "uncheck",
    ]);
  });

  test("rewinds without a restore when nothing was accepted since the prompt", async () => {
    const { all, steps } = ports({ listed: [listed(40, "apr2_b3:40")] });
    expect(await repairCutOffTurn("apr2_b3:40", all)).toBe(true);
    expect(steps).toEqual(["revisions apr2_b3:40", "rewind", "uncheck"]);
  });

  test.each([
    ["no record before the prompt", null, {}, []],
    ["a history that does not list it", "apr2_b3:40", { listed: null }, ["revisions apr2_b3:40"]],
    [
      "a refused restore",
      "apr2_b3:40",
      { restore: REFUSED },
      ["revisions apr2_b3:40", "restore apr2_b3:40 against apr2_b3:45"],
    ],
    [
      "a restore that asks the person",
      "apr2_b3:40",
      { restore: null },
      ["revisions apr2_b3:40", "restore apr2_b3:40 against apr2_b3:45"],
    ],
    [
      "a refused rewind",
      "apr2_b3:40",
      { rewind: NOT_MOVED },
      ["revisions apr2_b3:40", "restore apr2_b3:40 against apr2_b3:45", "rewind"],
    ],
    [
      "an uncheck the route did not take",
      "apr2_b3:40",
      { uncheck: false },
      ["revisions apr2_b3:40", "restore apr2_b3:40 against apr2_b3:45", "rewind", "uncheck"],
    ],
  ] as const)("fails at %s, and nothing after it runs", async (_, revision, changes, expected) => {
    const { all, steps } = ports(changes);
    expect(await repairCutOffTurn(revision, all)).toBe(false);
    expect(steps).toEqual(expected);
  });

  test.each([
    ["the history read", "revisions", ["revisions apr2_b3:40"]],
    ["the restore", "restore", ["revisions apr2_b3:40", "restore apr2_b3:40 against apr2_b3:45"]],
    [
      "the rewind",
      "rewind",
      ["revisions apr2_b3:40", "restore apr2_b3:40 against apr2_b3:45", "rewind"],
    ],
  ] as const)("ends at a stop that came during %s", async (_, stopAfter, expected) => {
    const { all, steps } = ports({ stopAfter });
    expect(await repairCutOffTurn("apr2_b3:40", all)).toBe(false);
    expect(steps).toEqual(expected);
  });
});
