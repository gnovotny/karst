import { describe, expect, test } from "vitest";

import {
  historyOutcomeToasts,
  historyStepToast,
  milestoneActions,
} from "../src/panel/history-actions";

const SELECTOR = { acceptedRevisionId: "apr2_b3:a", acceptedRecordId: "aprr3_b3:b" } as const;

const shown = (actions: ReturnType<typeof milestoneActions>) =>
  actions.map((entry) => [entry.action, entry.place, entry.enabled] as const);

describe("milestoneActions", () => {
  test("an open milestone with no return point: Save as a button, completion and defaults in the menu", () => {
    expect(
      shown(
        milestoneActions(
          { status: "open", memberCount: 0, returnTarget: null },
          { latest: true, isDefault: false },
        ),
      ),
    ).toEqual([
      ["save-milestone", "button", true],
      // An empty milestone completes only at an explicit target: no member is invented.
      ["complete-milestone", "menu", false],
      ["complete-milestone-latest", "menu", true],
      ["set-default-milestone", "menu", true],
      ["clear-default-milestone", "menu", false],
      ["delete-milestone", "menu", true],
    ]);
  });

  test("a completed milestone offers its return point as buttons and Reopen in the menu", () => {
    const actions = milestoneActions(
      { status: "completed", memberCount: 3, returnTarget: SELECTOR },
      { latest: true, isDefault: true },
    );
    expect(shown(actions)).toEqual([
      ["save-milestone", "button", true],
      ["view-milestone", "button", true],
      ["restore-milestone", "button", true],
      ["reopen-milestone", "menu", true],
      // Only an open milestone can be the default; the default can always be cleared.
      ["set-default-milestone", "menu", false],
      ["clear-default-milestone", "menu", true],
      ["delete-milestone", "menu", true],
    ]);
    expect(actions.filter((entry) => entry.danger).map((entry) => entry.action)).toEqual([
      "delete-milestone",
    ]);
  });

  test("completing at the latest accepted revision needs one", () => {
    const actions = milestoneActions(
      { status: "open", memberCount: 2, returnTarget: null },
      { latest: false, isDefault: false },
    );
    expect(actions.find((entry) => entry.action === "complete-milestone")?.enabled).toBe(true);
    expect(actions.find((entry) => entry.action === "complete-milestone-latest")?.enabled).toBe(
      false,
    );
  });
});

const DELIVERY = {
  sourceSynchronization: { kind: "synchronized" },
  application: { kind: "active" },
  servedPromotion: { kind: "served" },
} as const;
const RESTORED = {
  kind: "restore",
  outcome: "accepted",
  target: SELECTOR,
  accepted: SELECTOR,
  delivery: DELIVERY,
} as const;
const diagnostic = (code: string, message: string) =>
  ({ code, message, fault: "user", repair: { id: "none", params: {} } }) as const;
const WARNING = diagnostic("KST_RENAME_ANSWERS_INVALID", "A rename did not fit.");

describe("historyOutcomeToasts", () => {
  test("a restore reports its delivery, and a warning as a second, warning toast", () => {
    expect(historyOutcomeToasts({ ...RESTORED, warnings: [WARNING] })).toEqual([
      {
        variant: "success",
        title: "Restored as latest.",
        description: "Source synchronized; application active; serving served.",
      },
      {
        variant: "warning",
        title: "Restored with a warning",
        description: "KST_RENAME_ANSWERS_INVALID: A rename did not fit.",
      },
    ]);
    expect(historyOutcomeToasts({ ...RESTORED, outcome: "unchanged" })[0]).toMatchObject({
      variant: "default",
      title: "Restore changed nothing.",
    });
  });

  test("a restore that asks for confirmation reports nothing: the dialog asks", () => {
    expect(
      historyOutcomeToasts({
        kind: "restore",
        outcome: "confirmation-required",
        target: SELECTOR,
        confirmation: { assessmentId: "aa2_b3:x", reasons: [] },
      }),
    ).toEqual([]);
  });

  test("a held activation warns with its reason", () => {
    expect(
      historyOutcomeToasts({
        kind: "view",
        selection: { mode: "latest", generation: 1 },
        activation: { kind: "held", reason: "drafts open" },
      }),
    ).toEqual([
      { variant: "warning", title: "View selected; activation held.", description: "drafts open" },
    ]);
  });
});

describe("historyStepToast", () => {
  test("a refusal and an unknown outcome are errors; a quiet success shows nothing", () => {
    expect(
      historyStepToast("Undo", {
        kind: "refused",
        diagnostics: [diagnostic("KST_HISTORY_STATE_CONFLICT", "Latest moved.")],
      }),
    ).toEqual({
      variant: "error",
      title: "Undo refused",
      description: "KST_HISTORY_STATE_CONFLICT: Latest moved.",
    });
    expect(historyStepToast("Redo", { kind: "unknown", message: "The page closed." })).toEqual({
      variant: "error",
      title: "Redo outcome unknown",
      description: "The page closed. Check History before trying again.",
    });
    expect(
      historyStepToast("Undo", { kind: "unknown", message: "Not saved: Failed to fetch" }),
    ).toMatchObject({
      description: "Not saved: Failed to fetch. Check History before trying again.",
    });
    expect(historyStepToast("Undo", { kind: "served", value: RESTORED })).toBeNull();
  });

  test("an accepted step's warnings are a warning toast", () => {
    expect(
      historyStepToast("Undo", { kind: "served", value: { ...RESTORED, warnings: [WARNING] } }),
    ).toEqual({
      variant: "warning",
      title: "Undo applied with a warning",
      description: "KST_RENAME_ANSWERS_INVALID: A rename did not fit.",
    });
  });
});
