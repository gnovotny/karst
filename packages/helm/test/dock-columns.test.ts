import { describe, expect, it } from "vitest";

import {
  dockColumnSizes,
  dockColumnsFocus,
  dockColumnsScroll,
  dockColumnsWantedWidth,
  dockColumnWidths,
} from "../src/panel/dock-columns.js";

describe("turn columns", () => {
  it("makes the focused turn full and the turns beside it cards, whatever the width", () => {
    expect(dockColumnSizes(5, 2, 0)).toEqual(["spine", "card", "full", "card", "spine"]);
    expect(dockColumnSizes(1, 0, 0)).toEqual(["full"]);
    expect(dockColumnSizes(3, 5, 2000)).toEqual(["spine", "spine", "spine"]);
  });

  it("turns spines into cards while the row fits, nearest first and later before earlier", () => {
    // Six turns, the last focused: 440 + 5 spines (200) + gaps (40) + padding (24) = 704.
    // Each card adds 192: at 1,100 px two fit, the neighbour (always) and one more.
    expect(dockColumnSizes(6, 5, 1100)).toEqual([
      "spine",
      "spine",
      "spine",
      "card",
      "card",
      "full",
    ]);
    // Focused in the middle, room for three cards: both neighbours, then the later turn.
    expect(dockColumnSizes(7, 3, 1400)).toEqual([
      "spine",
      "spine",
      "card",
      "full",
      "card",
      "card",
      "spine",
    ]);
  });

  it("scrolls to the row's end for the last turn and centres any other", () => {
    const sizes = dockColumnSizes(40, 39, 1000);
    // 38 spines, a card and the full column: 1,520 + 232 + 440 + 39 gaps (312) + 24.
    expect(dockColumnsScroll(sizes, 39, 1000)).toBe(2528 - 1000);
    const middle = dockColumnSizes(40, 20, 1000);
    const left = 12 + 19 * 48 + 240;
    expect(dockColumnsScroll(middle, 20, 1000)).toBe(left + 220 - 500);
    expect(dockColumnsScroll(dockColumnSizes(3, 0, 2000), 0, 2000)).toBe(0);
  });

  it("wants a card for a 640 px full column and its cards, from 720 px to four cards", () => {
    // 24 of padding, the full column at 640, then 240 per card and its gap; five turns would
    // want 1,624, past the most: four cards beside a full column at its least.
    expect([0, 1, 2, 3, 4, 5, 40].map(dockColumnsWantedWidth)).toEqual([
      720, 720, 904, 1144, 1384, 1424, 1424,
    ]);
    // At the most the row is the full column and four cards, without a scrollbar.
    expect(dockColumnSizes(5, 4, 1424)).toEqual(["card", "card", "card", "card", "full"]);
  });

  it("gives the full column the room the row leaves, up to 696 px", () => {
    expect(dockColumnWidths(["full"], 720)).toEqual([696]);
    expect(dockColumnWidths(["card", "full"], 904)).toEqual([232, 640]);
    expect(dockColumnWidths(["card", "card", "card", "card", "full"], 1424)).toEqual([
      232, 232, 232, 232, 440,
    ]);
    // Six turns at 1,200 px: two cards fit, and the 112 px left go to the full column.
    const sizes = dockColumnSizes(6, 5, 1200);
    expect(dockColumnWidths(sizes, 1200)).toEqual([40, 40, 40, 232, 232, 552]);
    // A row that overflows leaves nothing, and a view not measured yet neither.
    expect(dockColumnWidths(dockColumnSizes(40, 39, 1000), 1000).at(-1)).toBe(440);
    expect(dockColumnWidths(["full"], 0)).toEqual([440]);
    expect(dockColumnWidths(["full"], 4000)).toEqual([696]);
  });

  it("keeps the person's pick until a new last turn arrives or a message is sent", () => {
    const pick = { key: "a", last: "c", sends: 0 };
    expect(dockColumnsFocus(["a", "b", "c"], null, 0)).toBe("c");
    expect(dockColumnsFocus(["a", "b", "c"], pick, 0)).toBe("a");
    expect(dockColumnsFocus(["a", "b", "c", "d"], pick, 0)).toBe("d");
    expect(dockColumnsFocus(["b", "c"], pick, 0)).toBe("c");
    expect(dockColumnsFocus([], null, 0)).toBeUndefined();
    // A send before the log holds it, with no new turn yet: the last turn, which shows it.
    expect(dockColumnsFocus(["a", "b", "c"], pick, 1)).toBe("c");
    // A pick made after that send holds until the next one.
    expect(dockColumnsFocus(["a", "b", "c"], { ...pick, sends: 1 }, 1)).toBe("a");
    expect(dockColumnsFocus(["a", "b", "c"], { ...pick, sends: 1 }, 2)).toBe("c");
  });
});
