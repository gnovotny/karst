// The dock's layout (R26, R27) and its sheets (tabbed dock T3, T16-T20): level full-width sheets,
// one hill height, the tab hills from the left wall, the status hill at the right wall where there
// is room, and the front sheet painted last.
import { describe, expect, test } from "vitest";

import {
  dockCardWidth,
  dockLayout,
  dockSheets,
  dockSheetsCardHeight,
  dockSheetsCardWidth,
  dockSheetsColumnsCardWidth,
  dockSheetsColumnsFit,
  dockCoveredHeight,
  dockRestHeight,
  dockSheetsMinimizedHeight,
  dockSheetsTabHeight,
  dockSheetsTabWidth,
  DOCK_SHEETS_TOP,
  sidePanelBodyPaths,
  studioFooterPaths,
  studioHeaderPaths,
  studioStripPaths,
  type DockOutlineCommand,
  type DockSheet,
  type DockSheetsShape,
} from "../src/panel/dock-outline";

describe("dock layout", () => {
  test("wide from 640 px, a phone's tab and sheet from 360 px, hidden below (R27)", () => {
    expect([359, 360, 639, 640, 1280].map(dockLayout)).toEqual([
      "hidden",
      "narrow",
      "narrow",
      "wide",
      "wide",
    ]);
  });

  test("the card is 960 px where there is room, else the available width less 32 px (R26)", () => {
    expect([1280, 992, 991, 700].map(dockCardWidth)).toEqual([960, 960, 959, 668]);
    // Its body leaves both 30 px skirts too.
    expect([1280, 1052, 760].map(dockSheetsCardWidth)).toEqual([960, 960, 668]);
  });

  test("the columns card is as wide as its turns want, within the available part", () => {
    // The turns' width (720 px for one, 1,424 px from five) and 1 px inset per wall.
    expect(dockSheetsColumnsCardWidth(1920, 1)).toBe(722);
    expect(dockSheetsColumnsCardWidth(1920, 5)).toBe(1426);
    expect(dockSheetsColumnsCardWidth(1920, 40)).toBe(1426);
    // Within the part less both 30 px skirts and the 32 px margin.
    expect(dockSheetsColumnsCardWidth(1280, 5)).toBe(1188);
    expect(dockSheetsColumnsCardWidth(1280, 5)).toBeGreaterThan(dockSheetsCardWidth(1280));
  });

  test("the columns card fits from 998 px of available width: two turns' 904 px inside", () => {
    expect([814, 997, 998, 1280].map(dockSheetsColumnsFit)).toEqual([false, false, true, true]);
    expect(dockSheetsColumnsCardWidth(998, 2)).toBe(906);
    expect(dockSheetsColumnsCardWidth(998, 1)).toBe(722);
  });

  test("the collapsed body is 60% of the available width, 640 to 880 px, within the skirts (T16)", () => {
    expect([640, 760, 1066, 1280, 1467, 2000].map(dockSheetsTabWidth)).toEqual([
      564, 640, 640, 768, 880, 880,
    ]);
  });
});

describe("dock sheets", () => {
  const sheets = (extra: Partial<DockSheetsShape> & Pick<DockSheetsShape, "tabs">): DockSheet[] => [
    ...dockSheets({ width: 600, height: 92, front: 0, narrow: false, ...extra }).sheets,
  ];
  const byTab = (list: readonly DockSheet[], tab: number): DockSheet =>
    list.find((sheet) => sheet.tab === tab)!;
  const xs = (commands: readonly DockOutlineCommand[]): number[] =>
    commands.flatMap((command) => command.points.map(([x]) => x));

  test("sheets come back to front, the selected one last, the others in tab order", () => {
    expect(sheets({ tabs: 3, front: 0 }).map((sheet) => sheet.tab)).toEqual([2, 1, 0]);
    expect(sheets({ tabs: 3, front: 1 }).map((sheet) => sheet.tab)).toEqual([2, 0, 1]);
    expect(sheets({ tabs: 3, front: 2 }).map((sheet) => sheet.tab)).toEqual([1, 0, 2]);
    expect(sheets({ tabs: 2, front: 1 }).map((sheet) => sheet.tab)).toEqual([0, 1]);
  });

  test("level full-width sheets, one hill height, overlapping hills from the left wall", () => {
    for (const tabs of [2, 3] as const)
      for (const narrow of [false, true])
        for (let front = 0; front < tabs; front += 1) {
          const list = sheets({ tabs, front, narrow, width: narrow ? 390 : 600 });
          for (const sheet of list) expect(sheet.hill.y + sheet.hill.height).toBe(DOCK_SHEETS_TOP);
          expect(new Set(list.map((sheet) => sheet.hill.height)).size).toBe(1);
          // The first hill rises out of the left wall.
          expect(byTab(list, 0).hill.x).toBe(narrow ? 0 : 30);
          for (let tab = 1; tab < tabs; tab += 1) {
            const [before, hill] = [byTab(list, tab - 1).hill, byTab(list, tab).hill];
            expect(hill.x).toBeGreaterThan(before.x);
            // Each hill after the first is wider than the first and overlaps the one before.
            expect(hill.width).toBeGreaterThan(byTab(list, 0).hill.width);
            expect(hill.x).toBeLessThan(before.x + before.width);
          }
          // Every sheet spans the same box as the front one.
          for (const sheet of list) {
            expect(Math.min(...xs(sheet.commands))).toBe(
              Math.min(...xs(byTab(list, front).commands)),
            );
            expect(Math.max(...xs(sheet.commands))).toBe(
              Math.max(...xs(byTab(list, front).commands)),
            );
          }
        }
  });

  test("hill boxes keep their place when the selection changes (T3)", () => {
    for (const tabs of [2, 3] as const)
      for (const width of [390, 640, 768, 960]) {
        const at = (front: number) =>
          sheets({ tabs, front, width })
            .map((sheet) => [sheet.tab, sheet.hill.x, sheet.hill.width])
            .sort((a, b) => a[0]! - b[0]!);
        for (let front = 1; front < tabs; front += 1) expect(at(front)).toEqual(at(0));
      }
  });

  test("the status hill: after the last tab hill to the right wall; none on a phone", () => {
    for (const tabs of [2, 3] as const) {
      const wide = dockSheets({ width: 768, height: 92, tabs, front: 0, narrow: false });
      const last = byTab(wide.sheets, tabs - 1).hill;
      const status = wide.status!;
      expect(status.x).toBeGreaterThanOrEqual(last.x + last.width);
      expect(status.x + status.width).toBe(30 + 768);
      expect(status.height).toBe(last.height);
      // It is part of every sheet's outline, so it reads as the front panel's whatever is selected.
      for (const sheet of wide.sheets) {
        const summit = sheet.commands
          .flatMap((command) => command.points)
          .filter(([x, y]) => x > status.x && y === status.y);
        expect(summit.length).toBeGreaterThan(0);
      }
      expect(
        dockSheets({ width: 390, height: 136, tabs, front: 0, narrow: true }).status,
      ).toBeNull();
    }
    // The module's example: three tabs on a 768 px body.
    const example = dockSheets({ width: 768, height: 92, tabs: 3, front: 0, narrow: false });
    expect(example.sheets.map((sheet) => sheet.hill.x - 30).sort((a, b) => a - b)).toEqual([
      0, 56, 122,
    ]);
    expect(example.status!.x - 30).toBe(240);
  });

  test("every sheet's outline is open at the bottom, 2 px past the screen edge", () => {
    for (const narrow of [false, true])
      for (const height of [92, 136, 400])
        for (const sheet of sheets({ tabs: 3, narrow, height })) {
          const first = sheet.commands[0]!;
          const last = sheet.commands.at(-1)!;
          expect(first.points[0]![1]).toBe(height + 2);
          expect(last.points.at(-1)![1]).toBe(height + 2);
        }
  });

  test("on the screen edge the left wall flares into the skirt and the right wall runs straight down", () => {
    for (const height of [92, 400])
      for (const sheet of sheets({ tabs: 3, height })) {
        const points = sheet.commands.flatMap((command) => command.points);
        expect(Math.min(...points.map(([x]) => x))).toBe(0);
        // The right wall is at 630 in the 660 px box.
        expect(Math.max(...points.map(([x]) => x))).toBe(630);
        expect(sheet.commands.at(-2)!.points[0]).toEqual([630, height + 2]);
      }
  });

  test("a floating sheet's bottom closes on its box edge, its corners rounded inside the walls", () => {
    for (const height of [92, 400])
      for (const sheet of sheets({ tabs: 3, height, floating: 1 })) {
        const points = sheet.commands.flatMap((command) => command.points);
        expect(Math.max(...points.map(([, y]) => y))).toBe(height);
        // Both bottom corners are 24 px, inside the walls at 30 and 630.
        expect(sheet.commands[0]!.points[0]).toEqual([54, height]);
        expect(sheet.commands.at(-1)!.points[0]).toEqual([54, height]);
        expect(sheet.commands.at(-2)!.points[0]).toEqual([606, height]);
      }
    // A phone's sheet never floats.
    for (const sheet of sheets({ tabs: 3, narrow: true, floating: 1 }))
      expect(sheet.commands[0]!.points[0]![1]).toBe(94);
  });

  test("the collapsed box height: the composer's row, and on a phone the strip row too", () => {
    expect(dockSheetsTabHeight(true)).toBe(DOCK_SHEETS_TOP + 112);
    expect(dockSheetsTabHeight(false)).toBe(DOCK_SHEETS_TOP + 44 + 112);
  });

  test("the minimized box height: the hills alone, and on a phone the strip row under them", () => {
    expect(dockSheetsMinimizedHeight(true)).toBe(DOCK_SHEETS_TOP);
    expect(dockSheetsMinimizedHeight(false)).toBe(DOCK_SHEETS_TOP + 44);
  });

  test("the covered height: the open card, else collapsed or minimized, none floating", () => {
    const dock = {
      statusInHill: true,
      minimized: false,
      centred: false,
      foldedGrowth: 0,
      card: null,
    };
    expect(dockCoveredHeight(dock)).toBe(dockSheetsTabHeight(true));
    expect(dockCoveredHeight({ ...dock, foldedGrowth: 40 })).toBe(dockSheetsTabHeight(true) + 40);
    expect(dockCoveredHeight({ ...dock, statusInHill: false })).toBe(dockSheetsTabHeight(false));
    expect(dockCoveredHeight({ ...dock, minimized: true, foldedGrowth: 40 })).toBe(
      dockSheetsMinimizedHeight(true),
    );
    expect(dockCoveredHeight({ ...dock, card: 480 })).toBe(480);
    expect(dockCoveredHeight({ ...dock, card: 480, centred: true })).toBe(0);
    expect(dockCoveredHeight({ ...dock, centred: true })).toBe(0);
  });

  test("the rest height: collapsed or minimized, collapsed under the open card, none floating", () => {
    const dock = {
      statusInHill: true,
      minimized: false,
      centred: false,
      foldedGrowth: 0,
      card: null,
    };
    expect(dockRestHeight(dock)).toBe(dockSheetsTabHeight(true));
    expect(dockRestHeight({ ...dock, foldedGrowth: 40 })).toBe(dockSheetsTabHeight(true) + 40);
    expect(dockRestHeight({ ...dock, statusInHill: false })).toBe(dockSheetsTabHeight(false));
    expect(dockRestHeight({ ...dock, minimized: true })).toBe(dockSheetsMinimizedHeight(true));
    // The open card comes and goes over the page: the rest height stays the collapsed box's, so a
    // full-height application does not resize when the card opens.
    expect(dockRestHeight({ ...dock, foldedGrowth: 40, card: 480 })).toBe(
      dockSheetsTabHeight(true) + 40,
    );
    expect(dockRestHeight({ ...dock, card: 480, centred: true })).toBe(0);
    expect(dockRestHeight({ ...dock, centred: true })).toBe(0);
  });

  test("a body shorter than the skirt shrinks it: with none the hills stand on the screen edge", () => {
    // The front Chat sheet, as a minimized dock shows it; the sheets behind are hidden under it.
    const outline = (height: number): DockSheet =>
      byTab(sheets({ tabs: 2, width: 600, height }), 0);
    // No body: every point of the front sheet is on or above the screen edge, inside the walls at
    // 30 and 630.
    const flat = outline(DOCK_SHEETS_TOP).commands.flatMap((command) => command.points);
    for (const [x, y] of flat) {
      expect(y).toBeLessThanOrEqual(DOCK_SHEETS_TOP + 2);
      expect(x).toBeGreaterThanOrEqual(30);
      expect(x).toBeLessThanOrEqual(630);
    }
    // The skirt grows back with the body, whole from its own 30 px on, without a jump there.
    const reach = (height: number): number => 30 - outline(height).commands[0]!.points[0]![0];
    expect(reach(DOCK_SHEETS_TOP + 15)).toBeCloseTo(15);
    expect(reach(DOCK_SHEETS_TOP + 30)).toBe(30);
    const points = (height: number) =>
      outline(height).commands.flatMap((command) => command.points);
    const below = points(DOCK_SHEETS_TOP + 30 - 1e-6);
    points(DOCK_SHEETS_TOP + 30).forEach(([x, y], index) => {
      expect(below[index]![0]).toBeCloseTo(x, 3);
      expect(below[index]![1]).toBeCloseTo(y, 3);
    });
  });

  test("the open box's height is the cap's share of the viewport, whatever the front tab or content", () => {
    // `helm-dock.tsx`'s caps: min(50vh, 480 px) on the desktop, 65vh on a phone. The height takes
    // only the viewport and the cap, so it is the same on every tab.
    const desktop = { viewport: 0.5, max: 480 };
    const phone = { viewport: 0.65, max: Infinity };
    expect([1200, 960, 800, 300].map((vh) => dockSheetsCardHeight(vh, desktop))).toEqual([
      480, 480, 400, 150,
    ]);
    expect([844, 667, 300].map((vh) => dockSheetsCardHeight(vh, phone))).toEqual([549, 434, 195]);
    // A viewport shorter than the cap keeps the hills and a strip row, and never more than itself.
    expect(dockSheetsCardHeight(150, desktop)).toBe(DOCK_SHEETS_TOP + 48);
    expect(dockSheetsCardHeight(80, desktop)).toBe(80);
  });
});

describe("Studio's section sheets", () => {
  /** A path's first and last points. */
  const ends = (d: string): string[] => {
    const points = d.replace(/Z$/, "").match(/-?[\d.]+,-?[\d.]+/g) ?? [];
    return [points[0]!, points.at(-1)!];
  };

  test("the header's edge is the dock's left edge, lower: skirt, wall and shoulder into the top", () => {
    const { edge, fill, front } = studioHeaderPaths(452, 60);
    // From past Studio's left edge along the last row, to the shoulder's summit past the top edge.
    expect(ends(edge)).toEqual(["-2,59.5", "487.5,-1"]);
    // The skirt's foot 30 px before the wall on the last column; the wall rises from 3/4 of the
    // skirt's 30 px to 3/4 of the hill's 42 px, and the shoulder crests 36 px past it.
    expect(edge).toContain("L421.5,59.5 ");
    expect(edge).toContain(" 451.5,37 L451.5,30.5 ");
    // The sheet closes over Studio's top edge; the panel in front closes under the edge.
    expect(fill).toMatch(/L487\.5,-2 L-2,-2Z$/);
    expect(front?.startsWith(edge)).toBe(true);
  });

  test("a strip's edge is the content's top: along its last row, then the footer's curve down", () => {
    const { edge, fill, front } = studioStripPaths(520, 57);
    // The footer's top-right: 36 px before Studio's right edge, 42 px down it.
    expect(ends(edge)).toEqual(["-2,56.5", "520,98.5"]);
    expect(edge).toContain("L484,56.5 ");
    // The strip's sheet takes the corner beside the curve; the content closes under the edge.
    expect(fill).toMatch(/L522,98\.5 L522,-2 L-2,-2Z$/);
    expect(front?.startsWith(edge)).toBe(true);
  });

  test("a side panel's body rounds at both top corners into its borders and shades outside itself", () => {
    const { edge, body, shade, clip } = sidePanelBodyPaths(400, 800);
    // Up the left border's pixel column, round over at the header's last row 36 px in, along it,
    // round down to 42 px down the right edge.
    expect(ends(edge)).toEqual(["0.5,800", "400,101.5"]);
    expect(edge).toContain("L0.5,101.5 C0.5,");
    expect(edge).toContain(" 36,59.5 L364,59.5 ");
    // The body closes past the bottom; the shade is the box the shadow may fall in, less the body.
    expect(body).toMatch(/^M0,824 L0,101\.5 C/);
    expect(body).toMatch(/L400,824Z$/);
    expect(shade).toBe(`M-24,-24 L400,-24 L400,824 L-24,824Z ${body}`);
    // The scroll box under the 60 px header is clipped to the same shape, 60 px up.
    expect(clip).toMatch(/^M0,824 L0,41\.5 C/);
    expect(clip).toContain(" 36,-0.5 L364,-0.5 ");
    expect(clip).toMatch(/L400,824Z$/);
  });

  test("the footer's outline juts past Studio's right edge and runs down its wall", () => {
    const { edge, fill } = studioFooterPaths(520, 53);
    // Along the top row from past the left edge, rounding over 12 px past Studio's edge, then down
    // that wall past the bottom edge.
    expect(ends(edge)).toEqual(["-2,0.5", "532,55"]);
    expect(edge).toContain("L496,0.5 ");
    expect(edge).toContain(" 532,42.5 L532,55");
    expect(fill).toMatch(/L532,55 L-2,55Z$/);
  });
});
