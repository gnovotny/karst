// The second held-out set of the action-slots A/B (`classifier-slots-ab/heldout2/`), offline: its
// labels bind to its facts, its corpus is the one captured, and the label's own answers (the
// scripted oracle) reach every labelled outcome in arms A and F. Whether today's code still sends
// the captured requests is the script's check (`run --set heldout2` refuses stale facts).
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  ownSlotsElementFacts,
  ownSlotsFacts,
  slotsFactsHash,
} from "./classifier-slots-ab/facts.js";
import { SLOTS_HELDOUT2 } from "./classifier-slots-ab/heldout2/corpus.js";
import { ownSlotsLabels, type SlotsPair } from "./classifier-slots-ab/labels.js";
import { oracleClient } from "./classifier-slots-ab/oracle.js";
import { runSlotsCorpus } from "./classifier-slots-ab/run.js";
import { scoreSlotsRun } from "./classifier-slots-ab/score.js";

const read = (name: string) =>
  readFileSync(new URL(`./classifier-slots-ab/heldout2/${name}`, import.meta.url), "utf8");
const factsText = read("facts.json");
const facts = ownSlotsFacts(JSON.parse(factsText));
const labelsValue: unknown = JSON.parse(read("labels.json"));
const elementFacts = ownSlotsElementFacts(JSON.parse(read("element-facts.json")), facts);

describe("the second held-out set (store admin)", () => {
  it("binds its labels to its facts and captures every request of its corpus", () => {
    expect(() => ownSlotsLabels(labelsValue, facts, "0".repeat(64))).toThrow(/bound to facts/u);
    const labels = ownSlotsLabels(labelsValue, facts, slotsFactsHash(factsText));
    expect(Object.keys(labels.cases)).toEqual(SLOTS_HELDOUT2.map((row) => row.id));
    for (const row of SLOTS_HELDOUT2) expect(facts.cases[row.id]?.request).toBe(row.request);
  });

  it("reaches every labelled outcome on the label's own answers, in arms A and F", async () => {
    const labels = ownSlotsLabels(labelsValue, facts, slotsFactsHash(factsText));
    const records = await runSlotsCorpus({
      corpus: SLOTS_HELDOUT2,
      facts,
      labels,
      elementFacts,
      cases: SLOTS_HELDOUT2.map((row) => row.id),
      arms: ["A", "F"],
      reps: 1,
      clientFor: ({ item, label }) => oracleClient(label, item),
    });
    expect(records).toHaveLength(SLOTS_HELDOUT2.length * 4);
    const missed = records
      .filter((record) => record.score.targetsRight !== true || record.score.outcomeRight !== true)
      .map((record) => `${record.case} ${record.arm}: ${record.run.reading.kind}`);
    expect(missed).toEqual([]);
  });

  it("scores a saved alternative of a change's target as that target (a2-3: e93 or e94)", () => {
    const labels = ownSlotsLabels(labelsValue, facts, slotsFactsHash(factsText));
    const score = (targets: readonly string[], pairs: readonly SlotsPair[]) =>
      scoreSlotsRun(
        {
          arm: "F",
          calls: [],
          reading: { kind: "save", targets, pairs },
          settings: [{ key: "e128", beside: [], picked: "disabled false", dropped: false }],
        },
        labels.cases["a2-3"]!,
        facts.fixtures.admin,
      );
    for (const header of ["e93", "e94"])
      expect(score([header, "e128"], [`${header}:color`, "e128:prop"]), header).toMatchObject({
        targetsRight: true,
        outcomeRight: true,
        silentWrong: false,
      });
    expect(score(["e87", "e128"], ["e87:color", "e128:prop"])).toMatchObject({
      targetsRight: false,
      silentWrongTargets: true,
    });
    // A save of the target and its alternative too is one extra target, whichever comes first.
    for (const both of [
      ["e93", "e94"],
      ["e94", "e93"],
    ])
      expect(
        score([...both, "e128"], [...both.map((key) => `${key}:color` as const), "e128:prop"]),
        both.join(),
      ).toMatchObject({
        targetsRight: false,
        outcomeRight: false,
        silentWrong: true,
        silentWrongTargets: true,
        falseExtras: 1,
      });
  });
});
