import { describe, expect, it } from "vitest";
import { createEffect, createMemo, createRoot, createSignal, flush, getOwner } from "@solidjs/signals";
import { bindIdentity, cellIdentity, identityOf, siteIdentity } from "../signals/src/core/instrument.js";
import { CANONICAL_BUDGET_EXCEEDED, installJournal, readJournal, resetJournal } from "../signals/src/wiring/journal.js";
import { withStimulus } from "../signals/src/wiring/stimulus.js";
import { walk } from "../signals/src/wiring/walker.js";

describe("wiring journal after committed dependency trims", () => {
  it.each([
    ["changed value", "right"],
    ["equal value", "left"]
  ])("records the removed branch when a memo switches producers with %s", (_name, rightValue) => {
    const journal = installJournal({
      limits: {
        closedTransactions: 100,
        retainedBytes: 1024 * 1024,
        activeTransactionBytes: 1024 * 1024,
        settlingRounds: 100
      },
      emit: () => undefined,
      canonicalInspection: {
        ownKeys: (value: object, maximumKeys: number) => {
          const keys = Reflect.ownKeys(value);
          return keys.length <= maximumKeys ? keys : CANONICAL_BUDGET_EXCEEDED;
        },
        bigintToString: (value: bigint, maximumCodeUnits: number) => {
          const spelling = String(value);
          return spelling.length <= maximumCodeUnits ? spelling : CANONICAL_BUDGET_EXCEEDED;
        }
      }
    });
    try {
      let setSelected!: (value: boolean) => boolean;
      let selected!: () => boolean;
      let left!: () => string;
      let right!: () => string;
      let memo!: () => string;
      let owner!: object;
      createRoot(() => {
        owner = getOwner() as object;
        bindIdentity(owner, siteIdentity("memo-switch"));
        [selected, setSelected] = createSignal(true);
        [left] = createSignal("left");
        [right] = createSignal(rightValue);
        bindIdentity(selected, cellIdentity("selected"));
        bindIdentity(left, cellIdentity("left"));
        bindIdentity(right, cellIdentity("right"));
        memo = createMemo(() => selected() ? left() : right());
        createEffect(() => memo(), () => undefined);
        flush();
      });
      const memoId = identityOf(memo)!;
      resetJournal();
      withStimulus("switch", () => { setSelected(false); flush(); });
      const record = readJournal()[0]!;
      const actual = walk([owner]).edges.filter(edge => edge.consumer === memoId);
      expect(memo()).toBe(rightValue);
      expect(actual.some(edge => edge.producer === cellIdentity("left"))).toBe(false);
      expect(actual.some(edge => edge.producer === cellIdentity("right"))).toBe(true);
      expect(record.edgesRemoved).toContainEqual(expect.objectContaining({ consumer: memoId, producer: cellIdentity("left") }));
      expect(record.edgesAdded).toContainEqual(expect.objectContaining({ consumer: memoId, producer: cellIdentity("right") }));
    } finally {
      journal.dispose();
    }
  });
});
