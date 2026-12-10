// The picker's key routing: where each key press sends the focus, from the field or from a row.
import { describe, expect, test } from "vitest";

import { pickerMove, type PickerPress } from "../src/panel/menu-search";

const key = (name: string, more: Partial<PickerPress> = {}): PickerPress => ({
  key: name,
  chord: false,
  composing: false,
  ...more,
});
const FIELD = -1;
const yes = () => true;
const no = () => false;

describe("pickerMove from a row", () => {
  test("a printing character or a deletion goes back to the field and still types there", () => {
    for (const name of ["a", "Z", "7", "é", "😀", "Backspace", "Delete"])
      expect(pickerMove(key(name), 1, 3, no)).toEqual({ to: "field", keepDefault: true });
  });

  test("space, named keys, control characters and shortcuts stay with the row", () => {
    for (const name of [" ", "Enter", "Tab", "Escape", "Shift", "Dead", "Home", "\u0000"])
      expect(pickerMove(key(name), 1, 3, no)).toBeNull();
    expect(pickerMove(key("a", { chord: true }), 1, 3, no)).toBeNull();
  });

  test("the arrows walk the rows; ArrowUp on the top row returns to the field", () => {
    expect(pickerMove(key("ArrowDown"), 0, 3, no)).toEqual({
      to: "row",
      index: 1,
      press: false,
    });
    expect(pickerMove(key("ArrowUp"), 2, 3, no)).toEqual({ to: "row", index: 1, press: false });
    expect(pickerMove(key("ArrowUp"), 0, 3, no)).toEqual({ to: "field", keepDefault: false });
  });

  test("ArrowDown on the last row stays there", () => {
    expect(pickerMove(key("ArrowDown"), 2, 3, no)).toEqual({
      to: "row",
      index: 2,
      press: false,
    });
  });
});

describe("pickerMove from the field", () => {
  test("ArrowDown enters the rows at the top", () => {
    expect(pickerMove(key("ArrowDown"), FIELD, 3, no)).toEqual({
      to: "row",
      index: 0,
      press: false,
    });
  });

  test("Enter chooses the top row only when the picker allows it", () => {
    expect(pickerMove(key("Enter"), FIELD, 3, yes)).toEqual({ to: "row", index: 0, press: true });
    expect(pickerMove(key("Enter"), FIELD, 3, no)).toBeNull();
  });

  test("typing, an input method's keys and an empty list leave the key to the field", () => {
    expect(pickerMove(key("a"), FIELD, 3, no)).toBeNull();
    expect(pickerMove(key("Enter", { composing: true }), FIELD, 3, yes)).toBeNull();
    expect(pickerMove(key("ArrowDown"), FIELD, 0, no)).toBeNull();
  });
});
