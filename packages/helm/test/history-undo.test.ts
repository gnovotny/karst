import { describe, expect, it, vi } from "vitest";

import {
  runStep,
  undoRedoTargets,
  type HistorySelector,
  type RevisionPageRead,
  type StepRestore,
} from "../src/panel/history-undo";

type Page = NonNullable<Awaited<ReturnType<RevisionPageRead>>>;

const selector = (name: string) => ({
  acceptedRevisionId: `rev-${name}`,
  acceptedRecordId: `rec-${name}`,
});

/** History oldest first: a name, or `[name, "undo" | "redo" | "restore", target]`. */
type Row = string | readonly [string, "undo" | "redo" | "restore", string];

/** Serves `rows` newest first in pages of `size`. */
function history(rows: readonly Row[], size = 100): RevisionPageRead {
  const entries = rows
    .map((row, index) => {
      const [name, kind, target] = typeof row === "string" ? [row, null, null] : row;
      return {
        sequence: index + 1,
        annotation: {
          accepted: selector(name),
          title: name,
          // History records an Undo or Redo restore's origin from its operation id.
          origin: kind ?? "agent",
          restoreProvenance:
            kind === null
              ? null
              : {
                  kind: "revision",
                  target: selector(target!),
                  targetTitle: target!,
                  operationId: kind === "restore" ? "op-1" : `${kind}:op`,
                },
        },
      };
    })
    .reverse();
  return async (cursor) => {
    const start =
      cursor === null ? 0 : entries.findIndex((entry) => entry.sequence < cursor.beforeSequence);
    const slice = entries.slice(start, start + size);
    const last = slice.at(-1);
    return {
      observationVersion: 1,
      order: "newest-first",
      entries: slice,
      nextCursor:
        start + size < entries.length && last !== undefined
          ? { observationVersion: 1, beforeSequence: last.sequence }
          : null,
    } as unknown as Page;
  };
}

const name = (target: { selector: { acceptedRecordId: string } } | null) =>
  target?.selector.acceptedRecordId.slice("rec-".length) ?? null;
const titles = async (read: RevisionPageRead) => {
  const targets = await undoRedoTargets(read);
  return { undo: name(targets.undo), redo: name(targets.redo) };
};

describe("undo and redo targets", () => {
  it("steps back and forth through restores instead of the newest revision", async () => {
    expect(await titles(history(["R1", "R2", "R3"]))).toEqual({ undo: "R2", redo: null });
    expect(await titles(history(["R1", "R2", "R3", ["R4", "undo", "R2"]]))).toEqual({
      undo: "R1",
      redo: "R3",
    });
    expect(
      await titles(history(["R1", "R2", "R3", ["R4", "undo", "R2"], ["R5", "undo", "R1"]])),
    ).toEqual({ undo: null, redo: "R2" });
    expect(
      await titles(
        history([
          "R1",
          "R2",
          "R3",
          ["R4", "undo", "R2"],
          ["R5", "undo", "R1"],
          ["R6", "redo", "R2"],
        ]),
      ),
    ).toEqual({ undo: "R1", redo: "R3" });
    expect(
      await titles(history(["R1", "R2", "R3", ["R4", "undo", "R2"], ["R5", "redo", "R3"]])),
    ).toEqual({ undo: "R2", redo: null });
  });

  it("plans against the newest revision, not the position it stands for", async () => {
    const targets = await undoRedoTargets(history(["R1", "R2", "R3", ["R4", "undo", "R2"]]));
    expect(targets).toMatchObject({ position: selector("R2"), latest: selector("R4") });
    expect(await undoRedoTargets(async () => null)).toMatchObject({ position: null, latest: null });
  });

  it("drops Redo after another revision and undoes it to the state it was made on", async () => {
    expect(
      await titles(history(["R1", "R2", "R3", ["R4", "undo", "R2"], ["R5", "undo", "R1"], "R6"])),
    ).toEqual({ undo: "R1", redo: null });
    // A History restore is an edit like any other.
    expect(await titles(history(["R1", "R2", ["R3", "restore", "R1"]]))).toEqual({
      undo: "R2",
      redo: null,
    });
  });

  it("reads further pages to find an old position's predecessor", async () => {
    const rows: Row[] = Array.from({ length: 6 }, (_, index) => `R${String(index + 1)}`);
    rows.push(["R7", "undo", "R2"]);
    expect(await titles(history(rows, 2))).toEqual({ undo: "R1", redo: "R6" });
  });

  it("skips states whose restore was unchanged at the position", async () => {
    const read = history(["R1", "R2", "R3", "R4"]);
    const same = (position: { acceptedRecordId: string }, state: { acceptedRecordId: string }) =>
      position.acceptedRecordId === "rec-R4" && state.acceptedRecordId === "rec-R3";
    expect(name((await undoRedoTargets(read, same)).undo)).toBe("R2");
  });

  it("offers nothing for a single revision or unreadable history", async () => {
    expect(await titles(history(["R1"]))).toEqual({ undo: null, redo: null });
    expect(await titles(async () => null)).toEqual({ undo: null, redo: null });
  });
});

describe("one undo or redo step", () => {
  const at = (name: string) => selector(name) as unknown as HistorySelector;
  const ports = (answers: StepRestore[], next: (string | null)[]) => {
    const restored: string[] = [];
    const skipped: string[] = [];
    return {
      restored,
      skipped,
      ports: {
        restore: vi.fn(async (state: ReturnType<typeof selector>) => {
          restored.push(state.acceptedRecordId);
          return answers.shift() ?? { unchanged: false, asked: false };
        }),
        skip: (_position: ReturnType<typeof selector>, state: ReturnType<typeof selector>) =>
          skipped.push(state.acceptedRecordId),
        next: async () => {
          const name = next.shift();
          return name === undefined || name === null ? null : at(name);
        },
      },
    };
  };
  const UNCHANGED = { unchanged: true, asked: false };

  it("an Undo answered unchanged marks the state and goes on to the next target", async () => {
    const run = ports([UNCHANGED], ["R1"]);
    await runStep("undo", at("R2"), at("R3"), run.ports);
    expect(run.restored).toEqual(["rec-R2", "rec-R1"]);
    expect(run.skipped).toEqual(["rec-R2"]);
  });

  it("stops after a change, a confirmation, a Redo, an unknown position or no next target", async () => {
    for (const [direction, answer, position] of [
      ["undo", { unchanged: false, asked: false }, at("R3")],
      ["undo", { unchanged: true, asked: true }, at("R3")],
      ["redo", UNCHANGED, at("R3")],
      ["undo", UNCHANGED, null],
    ] as const) {
      const run = ports([answer], ["R1"]);
      await runStep(direction, at("R2"), position, run.ports);
      expect(run.restored).toEqual(["rec-R2"]);
    }
    const last = ports([UNCHANGED], [null]);
    await runStep("undo", at("R2"), at("R3"), last.ports);
    expect(last.restored).toEqual(["rec-R2"]);
    expect(last.skipped).toEqual(["rec-R2"]);
  });

  it("passes over at most 50 unchanged states", async () => {
    const run = ports(
      Array.from({ length: 60 }, () => UNCHANGED),
      Array.from({ length: 60 }, (_, index) => `S${String(index)}`),
    );
    await runStep("undo", at("R2"), at("R3"), run.ports);
    expect(run.restored).toHaveLength(51);
  });
});
