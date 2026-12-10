// One restore for History, Undo/Redo and Rewind: it sends `restore_revision`, asks on
// `confirmation-required`, resends with the answer, and settles. A fake channel stands in for the
// history route.
import type { BrowserHistoryRequestV1 } from "@karst/authoring-surface/project-history-browser";
import { describe, expect, test, vi } from "vitest";

import type { HistoryCommandResult } from "../src/panel/history-channel";
import {
  readRevisionsTo,
  restored,
  restoreRequest,
  runRestore,
  type RestoreRequest,
} from "../src/panel/history-restore";
import { revisionPages } from "../src/panel/history-undo";

const TARGET = { acceptedRevisionId: "apr2_b3:40", acceptedRecordId: "aprr3_b3:40" } as const;
const LATEST = { acceptedRevisionId: "apr2_b3:45", acceptedRecordId: "aprr3_b3:45" } as const;
const DELIVERY = {
  sourceSynchronization: { kind: "synchronized" },
  application: { kind: "active" },
  servedPromotion: { kind: "served" },
} as const;
const CONFIRMATION = { assessmentId: "aa2_b3:x", reasons: ["Restoring removes the Notes table."] };
const ANSWER = { assessmentId: "aa2_b3:x", reasons: CONFIRMATION.reasons } as const;

const done = (outcome: "accepted" | "unchanged"): HistoryCommandResult => ({
  kind: "served",
  value: { kind: "restore", outcome, target: TARGET, accepted: LATEST, delivery: DELIVERY },
});
const asks: HistoryCommandResult = {
  kind: "served",
  value: {
    kind: "restore",
    outcome: "confirmation-required",
    target: TARGET,
    confirmation: CONFIRMATION,
  },
};
const refused: HistoryCommandResult = {
  kind: "refused",
  diagnostics: [
    {
      code: "KST_HISTORY_STATE_CONFLICT",
      message: "A revision was saved since.",
      fault: "user",
      repair: { id: "none", params: {} },
    },
  ],
};

/** A channel answering each send with the next of `outcomes`. */
function channel(...outcomes: HistoryCommandResult[]) {
  return vi.fn(async (_request: RestoreRequest) => outcomes.shift()!);
}

const REQUEST = restoreRequest({ kind: "revision", selector: TARGET }, LATEST);

describe("the restore runner", () => {
  test("sends with the planned latest and settles accepted or unchanged without asking", async () => {
    for (const outcome of ["accepted", "unchanged"] as const) {
      const send = channel(done(outcome));
      const ask = vi.fn();
      const settled = await runRestore(REQUEST, { send, ask });
      expect(settled).toEqual(done(outcome));
      expect(restored(settled!)).toBe(outcome);
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0]![0]).toMatchObject({
        kind: "restore_revision",
        target: { kind: "revision", selector: TARGET },
        expectedLatest: LATEST,
      });
      expect(ask).not.toHaveBeenCalled();
    }
  });

  test("asks on confirmation-required and resends the same operation with the answer", async () => {
    const send = channel(asks, done("accepted"));
    const ask = vi.fn(async () => ANSWER);
    const settled = await runRestore(REQUEST, { send, ask });
    expect(settled).toEqual(done("accepted"));
    expect(ask).toHaveBeenCalledWith(asks.kind === "served" ? asks.value : null);
    expect(send.mock.calls[1]![0]).toEqual({ ...REQUEST, confirmation: ANSWER });
  });

  test("settles a refusal or an unknown outcome as it came, and null when the question is cancelled", async () => {
    expect(await runRestore(REQUEST, { send: channel(refused), ask: vi.fn() })).toBe(refused);
    expect(restored(refused)).toBeNull();
    const unknown: HistoryCommandResult = { kind: "unknown", message: "The page closed." };
    expect(await runRestore(REQUEST, { send: channel(unknown), ask: vi.fn() })).toBe(unknown);
    expect(restored(unknown)).toBeNull();
    const send = channel(asks);
    expect(await runRestore(REQUEST, { send, ask: async () => null })).toBeNull();
    expect(send).toHaveBeenCalledOnce();
  });

  test("an Undo request carries its operation prefix", () => {
    expect(
      restoreRequest({ kind: "revision", selector: TARGET }, LATEST, "undo:").operationId,
    ).toMatch(/^undo:/);
  });
});

describe("reading history to a revision", () => {
  const entry = (sequence: number) => ({
    sequence,
    annotation: {
      accepted: { acceptedRevisionId: `rev-${sequence}`, acceptedRecordId: `record-${sequence}` },
    },
  });
  /** Serves revisions `newest`..1 newest first in pages of two; `moved` changes the observation after the first page. */
  const pages = (newest: number, moved = false) => {
    let reads = 0;
    return vi.fn(async (request: BrowserHistoryRequestV1) => {
      const query = request.kind === "read_history" ? request.query : null;
      const cursor = query?.kind === "revisions" ? query.cursor : undefined;
      const before = cursor?.beforeSequence ?? newest + 1;
      const entries = Array.from({ length: Math.min(2, before - 1) }, (_, index) =>
        entry(before - 1 - index),
      );
      const last = entries.at(-1)!.sequence;
      const observationVersion = moved && reads++ > 0 ? 2 : 1;
      return {
        kind: "served",
        value: {
          kind: "revisions",
          page: {
            observationVersion,
            order: "newest-first",
            entries,
            nextCursor: last > 1 ? { observationVersion, beforeSequence: last } : null,
          },
        },
      } as unknown as HistoryCommandResult;
    });
  };

  test("reads pages until one lists the revision", async () => {
    const send = pages(5);
    const read = await readRevisionsTo(revisionPages(send), "rev-2");
    expect(read?.map((item) => item.sequence)).toEqual([5, 4, 3, 2]);
    expect(send).toHaveBeenCalledTimes(2);
  });

  test("is null when history does not list it or changed between pages", async () => {
    expect(await readRevisionsTo(revisionPages(pages(3)), "rev-9")).toBeNull();
    expect(await readRevisionsTo(revisionPages(pages(5, true)), "rev-2")).toBeNull();
    const offline = async () => ({ kind: "unknown", message: "offline" }) as const;
    expect(await readRevisionsTo(revisionPages(offline), "rev-2")).toBeNull();
  });
});
