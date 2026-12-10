import { describe, expect, test } from "vitest";
import type { DependencyChangeResultV2 } from "@karst/authoring-surface/dependency-change-contract";
import {
  addOperation,
  changeLine,
  HELD_DIALOG_CLOSED,
  heldDialog,
  newPackageLine,
  reviewHeld,
} from "../src/panel/dependencies-model";

const result = (
  outcome: DependencyChangeResultV2["outcome"],
  origin: DependencyChangeResultV2["origin"] = "add",
): DependencyChangeResultV2 => ({
  revision: 2,
  outcome,
  changeId: "chg1",
  origin,
  dependencyIdentity: null,
  acceptedRevisionId: null,
  changed: [],
  newPackages: [],
  warnings: [],
  diagnostics: [],
});

describe("Packages section model", () => {
  test("the add request trims its fields and leaves out an empty range and an unset Dev", () => {
    expect(addOperation(" left-pad ", "  ", false)).toEqual({ kind: "add", name: "left-pad" });
    expect(addOperation("vitest", " ^3.0.0 ", true)).toEqual({
      kind: "add",
      name: "vitest",
      range: "^3.0.0",
      dev: true,
    });
  });

  test("an accepted change's line follows its origin; any other outcome's ignores the origin", () => {
    expect(changeLine(result("accepted", "remove"))).not.toBe(
      changeLine(result("accepted", "observed")),
    );
    expect(changeLine(result("refused", "update"))).toBe(changeLine(result("refused", "add")));
    expect(changeLine(result("refused", "add"))).not.toBe(changeLine(result("declined", "add")));
  });

  test("an accepted change's line names the packages it moved, three then a count", () => {
    const moved = (
      changed: DependencyChangeResultV2["changed"],
      origin: "add" | "update" = "add",
    ) => ({
      ...result("accepted", origin),
      changed,
    });
    expect(changeLine(result("accepted", "add"))).toBe("Package added.");
    expect(changeLine(moved([{ name: "zod", from: null, to: "3.23.8" }]))).toBe(
      "Package added: zod 3.23.8.",
    );
    expect(
      changeLine(
        moved(
          [
            { name: "a", from: "1.0.0", to: "1.1.0" },
            { name: "b", from: "2.0.0", to: null },
            { name: "c", from: null, to: "3.0.0" },
            { name: "d", from: "4.0.0", to: "4.0.1" },
          ],
          "update",
        ),
      ),
    ).toBe("Packages updated: a 1.0.0 → 1.1.0, b removed, c 3.0.0 and 1 more.");
    expect(
      changeLine({ ...moved([{ name: "b", from: "2.0.0", to: null }]), origin: "remove" }),
    ).toBe("Package removed: b 2.0.0.");
  });

  test("a new package's line lists its versions, then its maintainers or that they are unknown", () => {
    expect(
      newPackageLine({ name: "date-fns", versions: ["4.1.0", "3.6.0"], maintainers: ["a", "b"] }),
    ).toBe("date-fns 4.1.0, 3.6.0 · a, b");
    expect(newPackageLine({ name: "left-pad", versions: ["1.3.0"], maintainers: [] })).toBe(
      "left-pad 1.3.0 · maintainers unknown",
    );
  });
});

describe("held-change dialog", () => {
  const closed = HELD_DIALOG_CLOSED;

  test("opens by itself once per held change, only while the Settings tab shows", () => {
    expect(heldDialog(closed, "chg1", false)).toEqual(closed);
    const opened = heldDialog(closed, "chg1", true);
    expect(opened).toEqual({ open: true, offered: "chg1" });
    // Closing it (Escape, the overlay) leaves the change held; the next read does not reopen it.
    const dismissed = { ...opened, open: false };
    expect(heldDialog(dismissed, "chg1", true)).toBe(dismissed);
    // A newer held change opens it again.
    expect(heldDialog(dismissed, "chg2", true)).toEqual({ open: true, offered: "chg2" });
  });

  test("closes when no change is held, and Review marks the change offered", () => {
    expect(heldDialog({ open: true, offered: "chg1" }, null, true)).toEqual({
      open: false,
      offered: "chg1",
    });
    expect(heldDialog(closed, null, true)).toBe(closed);
    // Reviewed while the tab was hidden, then closed: showing the tab does not reopen it.
    const reviewed = { ...reviewHeld("chg1"), open: false };
    expect(heldDialog(reviewed, "chg1", true)).toBe(reviewed);
  });
});
