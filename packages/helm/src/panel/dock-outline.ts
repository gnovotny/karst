// The dock's layout (R26, R27) and its sheets (tabbed dock design T1-T3, T16-T20).
//
// Every tab is a sheet: a body with one smooth hill that is its tab. Every sheet is level and the
// full width, in one fill, so the sheets behind the front one show only their hills, and the paint
// order and the hill icons' colour tell the front sheet. The first tab's hill rises out of the left
// wall; the others stand on the top edge beside it, a little wider, each overlapping the one before.
// Where there is room (not on a phone) a wide status hill, the first tab's hill mirrored with its
// summit drawn out level, rises out of the right wall at the same place on every sheet, so it reads
// as the front panel's; it holds the strip. Otherwise the top corners are the skirt's curves upside
// down, and the strip has its row under the hills. The left wall flares into a 30 px skirt at the
// screen edge; the right wall runs straight down to it (on a phone both do: the walls are the
// screen's edges). A floating dock (centred over an empty page) rounds both bottom corners and
// closes its bottom edge.
//
// Example: three tabs, Chat in front, on a 1280 px desktop: the collapsed body is 768 px wide; the
// Chat, History and Settings hills stand at 0, 56 and 122 px from the left wall, and the status
// hill runs from 240 px to the right wall.

import { dockColumnsWantedWidth } from "./dock-columns";

/** The narrowest available width the dock shows in; below it the dock hides (R27). */
const DOCK_MIN_WIDTH = 360;
/** Below this available width the dock is a full-width tab and a bottom sheet (R27). */
const DOCK_NARROW_BELOW = 640;
/** The card's width where there is room: wide content, and room for the status hill's line (R26). */
const DOCK_CARD_WIDTH = 960;
/** The card's margin to the available width's edges, both sides together. */
const DOCK_CARD_MARGIN = 32;

/** How the dock lays out in `available` px (R27): wide, a phone's tab and sheet, or hidden. */
export function dockLayout(available: number): "wide" | "narrow" | "hidden" {
  if (available < DOCK_MIN_WIDTH) return "hidden";
  return available < DOCK_NARROW_BELOW ? "narrow" : "wide";
}

/** The card's width in `available` px (R26): 960, or the available width less the margins. */
export function dockCardWidth(available: number): number {
  return Math.max(0, Math.min(DOCK_CARD_WIDTH, available - DOCK_CARD_MARGIN));
}

type Point = readonly [number, number];

export interface DockOutlineCommand {
  readonly kind: "M" | "L" | "C";
  readonly points: readonly Point[];
}

const n = (value: number): string => String(Math.round(value * 100) / 100);

/** Commands as an SVG path `d`. */
export function dockPathData(commands: readonly DockOutlineCommand[]): string {
  return commands
    .map(
      (command) => `${command.kind}${command.points.map(([x, y]) => `${n(x)},${n(y)}`).join(" ")}`,
    )
    .join(" ");
}

/** The sheets' top edge: the hills' height and a 6 px margin above them. */
export const DOCK_SHEETS_TOP = 48;
/** The strip's row under the hills on a phone, collapsed and open. */
export const DOCK_STRIP_HEIGHT = 44;
export const DOCK_STRIP_HEIGHT_EXPANDED = 48;
/** The folded composer's row on the collapsed Chat tab: the panel's card with a one-line input. */
const DOCK_COMPOSER_ROW_HEIGHT = 112;
/** The left skirt's width on the desktop; the box keeps as much room at the right wall, so the body stays centred. */
export const DOCK_SHEETS_SKIRT = 30;
/** The first tab's hill; the others are `TOWER_WIDEN` times as wide and overlap by `OVERLAP` px. */
const HILL_WIDTH = 100;
const HILL_HEIGHT = 42;
const TOWER_WIDEN = 1.1;
const OVERLAP = 44;
/** A top corner: the skirt's profile upside down, this wide and tall. */
const CORNER_W = 30;
const CORNER_H = 20;
/** The status hill's gap after the last tab hill. */
const STATUS_GAP = 8;
/** The skirt's height at the wall. */
const SKIRT_HEIGHT = 30;
/** A floating dock's bottom corner: the skirt's profile turned inward, this wide. */
export const DOCK_FLOAT_CORNER = 24;

/**
 * The collapsed body width (T16): 60% of the available width, 640 to 880 px, leaving 16 px and
 * both skirts.
 */
export function dockSheetsTabWidth(available: number): number {
  return Math.round(
    Math.min(880, Math.max(640, available * 0.6), available - 16 - 2 * DOCK_SHEETS_SKIRT),
  );
}

/** The card's body width (R26): 960 px, or the available width less both skirts and 32 px. */
export function dockSheetsCardWidth(available: number): number {
  return dockCardWidth(available - 2 * DOCK_SHEETS_SKIRT);
}

/** The card's inside is 1 px within each wall. */
const CARD_INSET = 1;

/**
 * The folded composer's width in a collapsed body `tabWidth` px wide: the body's inside. The open
 * columns card's composer widens to it, so opening the dock keeps the composer's width.
 */
export function dockSheetsComposerWidth(tabWidth: number): number {
  return Math.max(0, tabWidth - 2 * CARD_INSET);
}

/** The room for the card's body in `available` px: less both skirts and the card's margins. */
const cardRoom = (available: number): number =>
  Math.max(0, available - 2 * DOCK_SHEETS_SKIRT - DOCK_CARD_MARGIN);

/**
 * The card's body width under the columns layout (`HelmDock` `chatLayout`) for `count` turns: the
 * width its turn columns want (`dockColumnsWantedWidth`) and the inset, at most the room.
 */
export function dockSheetsColumnsCardWidth(available: number, count: number): number {
  return Math.min(cardRoom(available), dockColumnsWantedWidth(count) + 2 * CARD_INSET);
}

/**
 * Whether `available` px give the columns card two turns' width (904 px inside: the focused turn
 * at 640 px and a card). Under that the layout shows little more than one turn.
 */
export function dockSheetsColumnsFit(available: number): boolean {
  return cardRoom(available) >= dockColumnsWantedWidth(2) + 2 * CARD_INSET;
}

/** The open box's height as a share of the viewport's height, at most `max` px. */
export interface DockCardHeight {
  readonly viewport: number;
  readonly max: number;
}

/**
 * The open box's height on every tab: `cap`'s share of the viewport, at most its `max`, never
 * shorter than the hills and a strip row nor taller than the viewport.
 */
export function dockSheetsCardHeight(viewportHeight: number, cap: DockCardHeight): number {
  const strip = DOCK_SHEETS_TOP + DOCK_STRIP_HEIGHT_EXPANDED;
  const share = Math.min(cap.max, cap.viewport * viewportHeight);
  return Math.round(Math.max(0, Math.min(viewportHeight, Math.max(strip, share))));
}

/** Whether the strip sits in the status hill: where there is room beside the tab hills, not on a phone. */
export function dockStatusInHill(narrow: boolean): boolean {
  return !narrow;
}

/**
 * The collapsed box height, Chat always in front: the hills over the composer's row, and on a
 * phone the strip's row between them.
 */
export function dockSheetsTabHeight(statusInHill: boolean): number {
  return dockSheetsMinimizedHeight(statusInHill) + DOCK_COMPOSER_ROW_HEIGHT;
}

/**
 * The minimized box height: the hills, standing on the screen edge, and on a phone the strip's
 * row under them.
 */
export function dockSheetsMinimizedHeight(statusInHill: boolean): number {
  return DOCK_SHEETS_TOP + (statusInHill ? 0 : DOCK_STRIP_HEIGHT);
}

/**
 * The height the dock covers at the page's bottom edge, which the application's scroller lets its
 * content scroll clear of: the open card's height (`card`), else minimized or collapsed (plus the
 * folded composer's growth). Floating over an empty page, it covers no edge.
 */
export function dockCoveredHeight(dock: {
  readonly statusInHill: boolean;
  readonly minimized: boolean;
  readonly centred: boolean;
  readonly foldedGrowth: number;
  /** The open card's height; null while the card is closed. */
  readonly card: number | null;
}): number {
  if (dock.centred) return 0;
  if (dock.card !== null) return dock.card;
  return dock.minimized
    ? dockSheetsMinimizedHeight(dock.statusInHill)
    : dockSheetsTabHeight(dock.statusInHill) + dock.foldedGrowth;
}

/**
 * The height the dock rests at on the page's bottom edge, which full-height application layouts
 * end above (`--host-helm-dock-rest`, read by the catalog theme): minimized or collapsed (plus the
 * folded composer's growth), and collapsed under the open card, which comes and goes, so a card
 * that opens resizes no page beyond the collapsed dock it closes to. Floating over an empty page, it rests on no edge.
 */
export function dockRestHeight(dock: Parameters<typeof dockCoveredHeight>[0]): number {
  return dockCoveredHeight({ ...dock, card: null });
}

export interface DockSheetsShape {
  /** The body's width; the box adds the skirt's width on each side. */
  readonly width: number;
  /** The box height; the screen edge is at this y. */
  readonly height: number;
  readonly tabs: 2 | 3;
  /** The index of the selected tab, whose sheet is painted in front. */
  readonly front: number;
  /** A phone (R27): no skirt, no status hill. */
  readonly narrow: boolean;
  /**
   * 0 on the screen edge, 1 floating: the left skirt and the right wall's foot turn into rounded
   * bottom corners and the bottom edge closes; in between while the dock glides. 0 by default.
   */
  readonly floating?: number;
}

interface DockBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DockSheet {
  /** The tab's index in the tab list, which fixes its hill's place. */
  readonly tab: number;
  readonly commands: readonly DockOutlineCommand[];
  /** The hill's box, summit to base, and its icon's centre. */
  readonly hill: DockBox;
  readonly icon: Point;
}

export interface DockSheets {
  /** The box width: the body and the skirt's width on each side. */
  readonly width: number;
  /** Back to front: the selected tab's sheet last. */
  readonly sheets: readonly DockSheet[];
  /** The status hill's box, summit to base, on every sheet; null on a phone (`dockStatusInHill`). */
  readonly status: DockBox | null;
}

/**
 * A hill's profile as (u across, v up), its steeper side at u 0: the favicon's and Studio's tab
 * hill's smooth bell, its summit a little toward the steeper side. `TOWER` stands on the top edge
 * and flares into it; `WALL` rises out of a wall and rounds over.
 */
// prettier-ignore
const TOWER: readonly Point[] = [[0, 0], [0.23, 0], [0.18, 1], [0.44, 1], [0.78, 1], [0.71, 0], [1, 0]];
// prettier-ignore
export const WALL: readonly Point[] = [[0, 0], [0, 0.45], [0.1, 1], [0.36, 1], [0.74, 1], [0.67, 0], [1, 0]];

/** A hill from its foot at `x0` on the edge `t`: a line and two curves. */
function hillCommands(
  x0: number,
  width: number,
  t: number,
  h: number,
  shape: readonly Point[],
): DockOutlineCommand[] {
  const points = shape.map(([u, v]): Point => [x0 + u * width, t - v * h]);
  return [
    { kind: "L", points: [points[0]!] },
    { kind: "C", points: points.slice(1, 4) },
    { kind: "C", points: points.slice(4, 7) },
  ];
}

/**
 * The status hill from its foot `x0` on the edge `t` to the right wall `r`: the first tab's wall
 * hill mirrored, its summit drawn out level. `slope` is a tab hill's width.
 */
function statusHillCommands(
  x0: number,
  r: number,
  t: number,
  h: number,
  slope: number,
): DockOutlineCommand[] {
  const s = Math.min(slope, Math.max(0, r - x0));
  return [
    { kind: "L", points: [[x0, t]] },
    {
      kind: "C",
      points: [
        [x0 + 0.33 * s, t],
        [x0 + 0.26 * s, t - h],
        [x0 + 0.64 * s, t - h],
      ],
    },
    { kind: "L", points: [[Math.max(x0 + 0.64 * s, r - 0.36 * s), t - h]] },
    rightShoulderCommand(r, t - h, h, s),
  ];
}

/**
 * The status hill's right end, the first tab's wall hill mirrored: from 0.36 `slope` before the
 * right wall `r` on the level `top`, it rounds over and down the wall `h` to `top + h`.
 */
function rightShoulderCommand(
  r: number,
  top: number,
  h: number,
  slope: number,
): DockOutlineCommand {
  return {
    kind: "C",
    points: [
      [r - 0.1 * slope, top],
      [r, top + 0.55 * h],
      [r, top + h],
    ],
  };
}

/**
 * The right wall `r` from `foot` down to the bottom edge `b`: straight (`d` 0) or a floating dock's
 * corner turning in, `d` across; `k` scales its height.
 */
function rightFootCommands(
  r: number,
  b: number,
  d: number,
  k: number,
  foot: number,
): DockOutlineCommand[] {
  return [
    { kind: "L", points: [[r, foot]] },
    {
      kind: "C",
      points: [
        [r, b - 24 * k],
        [r - 0.05 * d, b - 18 * k],
        [r - 0.15 * d, b - 10 * k],
      ],
    },
    {
      kind: "C",
      points: [
        [r - 0.3 * d, b - 3 * k],
        [r - 0.55 * d, b],
        [r - d, b],
      ],
    },
  ];
}

/**
 * From the bottom edge `b`, `|d|` from the left wall `l`, up to the wall at `foot`: the skirt
 * flaring out (`d` < 0) or a floating dock's corner turning in (`d` > 0); `k` scales its height.
 */
function leftFootCommands(
  l: number,
  b: number,
  d: number,
  k: number,
  foot: number,
): DockOutlineCommand[] {
  return [
    { kind: "L", points: [[l + d, b]] },
    {
      kind: "C",
      points: [
        [l + 0.55 * d, b],
        [l + 0.3 * d, b - 3 * k],
        [l + 0.15 * d, b - 10 * k],
      ],
    },
    {
      kind: "C",
      points: [
        [l + 0.05 * d, b - 18 * k],
        [l, b - 24 * k],
        [l, foot],
      ],
    },
  ];
}

/**
 * A top corner: the skirt's two curves upside down, between the top edge `t` and the wall `x`. At
 * the left wall it runs up to the edge, at the right wall from the edge down.
 */
function cornerCommands(x: number, t: number, wall: "left" | "right"): DockOutlineCommand[] {
  const W = wall === "left" ? CORNER_W : -CORNER_W;
  const H = CORNER_H;
  const points: Point[] = [
    [x, t + H],
    [x, t + 0.9 * H],
    [x + 0.05 * W, t + 0.75 * H],
    [x + 0.15 * W, t + 0.42 * H],
    [x + 0.3 * W, t + 0.125 * H],
    [x + 0.55 * W, t],
    [x + W, t],
  ];
  if (wall === "right") points.reverse();
  return [
    { kind: "L", points: [points[0]!] },
    { kind: "C", points: points.slice(1, 4) },
    { kind: "C", points: points.slice(4, 7) },
  ];
}

/** Studio's launcher (closed Studio): the first tab's hill alone, standing on the screen edge. */
/** The frame colour, the page theme's primary pair (R18), which the host passes as these variables. */
export const FRAME = "var(--helm-dock-frame, var(--color-primary))";
/**
 * The agent frame's width (the shell's `[data-agent-frame-box]` border), which the outline of the
 * dock and of the closed Studio's hills matches.
 */
export const FRAME_OUTLINE = 3;
/** The frame outline's glow into the page, as the shell's frame glows inward from the screen's edges. */
export const FRAME_GLOW = `drop-shadow(0 0 6px color-mix(in srgb, ${FRAME} 45%, transparent))`;

export const DOCK_LAUNCHER_WIDTH = HILL_WIDTH;
export const DOCK_LAUNCHER_HEIGHT = HILL_HEIGHT;

/**
 * The launcher's outline in its `DOCK_LAUNCHER_WIDTH` by `DOCK_LAUNCHER_HEIGHT` box: the first
 * tab's wall hill, closed 2 px below the box so the stroke never draws the screen edge.
 */
export function dockLauncherPathData(): string {
  const b = HILL_HEIGHT;
  return `${dockPathData([
    { kind: "M", points: [[0, b + 2]] },
    ...hillCommands(0, HILL_WIDTH, b, HILL_HEIGHT, WALL),
    { kind: "L", points: [[HILL_WIDTH, b + 2]] },
  ])}Z`;
}

/**
 * A Studio section's sheet: `fill` closes it past Studio's edges, `edge` is the outline that shows.
 * A sheet behind the layer under it (Studio's header) also has `front`, that layer's shape beyond
 * `edge`, whose shadow falls up onto the sheet.
 */
export interface StudioSheetPaths {
  readonly fill: string;
  readonly edge: string;
  readonly front?: string;
}

/** The header's S edge: the dock's left edge (skirt, wall, the first tab hill's shoulder) at this height. */
const STUDIO_HEADER_EDGE_SCALE = 0.75;

/**
 * Studio's header sheet in its `width` by `height` box, hanging from Studio's top edge. The header
 * is the farthest hill: the panel under and beside it is in front, and its edge is the dock's left
 * edge at `STUDIO_HEADER_EDGE_SCALE` of its height. Along the box's last pixel row it flares up in
 * the skirt into a wall on the box's last column, and the shoulder rounds over into Studio's top
 * edge a shoulder's width past the box.
 */
export function studioHeaderPaths(width: number, height: number): StudioSheetPaths {
  const k = STUDIO_HEADER_EDGE_SCALE;
  const wall = width - 0.5;
  const b = height - 0.5;
  /** The shoulder's summit, on the stroke's far side of Studio's top edge. */
  const top = -1;
  const shoulder = HILL_HEIGHT * k;
  const foot = Math.max(b - SKIRT_HEIGHT * k, top + shoulder);
  const crest = wall + WALL[3]![0] * HILL_WIDTH;
  const edge: DockOutlineCommand[] = [
    { kind: "M", points: [[-2, b]] },
    ...leftFootCommands(wall, b, -DOCK_SHEETS_SKIRT, k, foot),
    { kind: "L", points: [[wall, top + shoulder]] },
    hillCommands(wall, HILL_WIDTH, top + shoulder, shoulder, WALL)[1]!,
  ];
  const far = crest + DOCK_SHEETS_SKIRT;
  return {
    fill: `${dockPathData([
      ...edge,
      { kind: "L", points: [[crest, -2]] },
      { kind: "L", points: [[-2, -2]] },
    ])}Z`,
    edge: dockPathData(edge),
    front: `${dockPathData([
      ...edge,
      { kind: "L", points: [[far, top]] },
      { kind: "L", points: [[far, b + SKIRT_HEIGHT]] },
      { kind: "L", points: [[-2, b + SKIRT_HEIGHT]] },
    ])}Z`,
  };
}

/**
 * A strip under Studio's header (Chat's sessions row, Structure's header) in its `width` by
 * `height` box: the content under it is in front, and that content's top edge runs along the box's
 * last pixel row and ends in the footer's top-right, the status hill's right end, down Studio's
 * right edge. The strip's sheet fills the corner beside that curve.
 */
export function studioStripPaths(width: number, height: number): StudioSheetPaths {
  const b = height - 0.5;
  const drop = b + HILL_HEIGHT;
  const edge: DockOutlineCommand[] = [
    { kind: "M", points: [[-2, b]] },
    { kind: "L", points: [[width - 0.36 * HILL_WIDTH, b]] },
    rightShoulderCommand(width, b, HILL_HEIGHT, HILL_WIDTH),
  ];
  return {
    fill: `${dockPathData([
      ...edge,
      { kind: "L", points: [[width + 2, drop]] },
      { kind: "L", points: [[width + 2, -2]] },
      { kind: "L", points: [[-2, -2]] },
    ])}Z`,
    edge: dockPathData(edge),
    front: `${dockPathData([
      ...edge,
      { kind: "L", points: [[width, drop + SKIRT_HEIGHT]] },
      { kind: "L", points: [[-2, drop + SKIRT_HEIGHT]] },
    ])}Z`,
  };
}

/** A side panel's header height (`h-15`), under which its body's top edge runs. */
export const SIDE_PANEL_HEADER_HEIGHT = 60;

/** How far past a side panel's left edge its body's shadow may fall, onto Studio. */
const SIDE_PANEL_SHADE_REACH = 24;

/** A side panel's body beside Studio (`sidePanelBodyPaths`), in the panel's coordinates. */
export interface SidePanelBodyPaths {
  /** The outline that shows: the left border from the bottom, the top edge, the right curve. */
  readonly edge: string;
  /** The body's shape, which casts the shadow. */
  readonly body: string;
  /** Everything but the body, as far as the shadow falls left and no further right than the panel. */
  readonly shade: string;
  /** The body's shape in the coordinates of the scroll box under the header, which it clips. */
  readonly clip: string;
}

/**
 * A side panel's body beside Studio, in its `width` by `height` panel: its top edge runs along the
 * header's last pixel row and rounds down at both ends, as Studio's strips' does at its right end,
 * into the right border and into a left border on the panel's first pixel column, down to the
 * bottom. The body casts the dock sheets' shadow, which `shade` keeps off the body: up onto the
 * header and, past the left border, onto Studio, as one shape so it fades evenly round the curve.
 */
export function sidePanelBodyPaths(width: number, height: number): SidePanelBodyPaths {
  const b = SIDE_PANEL_HEADER_HEIGHT - 0.5;
  const drop = b + HILL_HEIGHT;
  const bottom = height + SIDE_PANEL_SHADE_REACH;
  /** The top edge along row `y` from the left curve's foot at `x`. */
  const top = (x: number, y = b): DockOutlineCommand[] => [
    {
      kind: "C",
      points: [
        [x, y + 0.45 * HILL_HEIGHT],
        [0.1 * HILL_WIDTH, y],
        [0.36 * HILL_WIDTH, y],
      ],
    },
    { kind: "L", points: [[width - 0.36 * HILL_WIDTH, y]] },
    rightShoulderCommand(width, y, HILL_HEIGHT, HILL_WIDTH),
  ];
  /** The body's shape with its top edge along row `y`. */
  const shape = (y: number): string =>
    `${dockPathData([
      { kind: "M", points: [[0, bottom]] },
      { kind: "L", points: [[0, y + HILL_HEIGHT]] },
      ...top(0, y),
      { kind: "L", points: [[width, bottom]] },
    ])}Z`;
  const body = shape(b);
  const reach = -SIDE_PANEL_SHADE_REACH;
  return {
    edge: dockPathData([
      { kind: "M", points: [[0.5, height]] },
      { kind: "L", points: [[0.5, drop]] },
      ...top(0.5),
    ]),
    body,
    clip: shape(b - SIDE_PANEL_HEADER_HEIGHT),
    shade: `${dockPathData([
      { kind: "M", points: [[reach, reach]] },
      { kind: "L", points: [[width, reach]] },
      { kind: "L", points: [[width, bottom]] },
      { kind: "L", points: [[reach, bottom]] },
    ])}Z ${body}`,
  };
}

/** How far Studio's footer sheet juts past Studio's right edge. */
export const STUDIO_FOOTER_JUT = 12;

/**
 * Studio's footer sheet in its `width` by `height` box, standing on Studio's bottom edge: its top
 * edge ends in the status hill's right end, the dock's top-right, `STUDIO_FOOTER_JUT` past Studio's
 * right edge, and its wall runs down from there to the bottom edge.
 */
export function studioFooterPaths(width: number, height: number): StudioSheetPaths {
  const top = 0.5;
  const r = width + STUDIO_FOOTER_JUT;
  const start = r - 0.36 * HILL_WIDTH;
  const edge: DockOutlineCommand[] = [
    { kind: "M", points: [[-2, top]] },
    { kind: "L", points: [[start, top]] },
    rightShoulderCommand(r, top, HILL_HEIGHT, HILL_WIDTH),
    { kind: "L", points: [[r, height + 2]] },
  ];
  return {
    fill: `${dockPathData([...edge, { kind: "L", points: [[-2, height + 2]] }])}Z`,
    edge: dockPathData(edge),
  };
}

/** Tab `tab`'s paint depth with `front` selected: 0 in front; the sheets behind keep their tab order. */
function paintDepth(tab: number, front: number): number {
  return tab === front ? 0 : tab < front ? tab + 1 : tab;
}

/** The dock's sheets for `shape`, back to front. */
export function dockSheets(shape: DockSheetsShape): DockSheets {
  const count = shape.tabs;
  const towerW = HILL_WIDTH * TOWER_WIDEN;
  const sk = shape.narrow ? 0 : DOCK_SHEETS_SKIRT;
  const boxW = shape.width + 2 * sk;
  const front = Math.min(count - 1, Math.max(0, shape.front));
  const l = sk;
  const r = boxW - sk;
  const t = DOCK_SHEETS_TOP;
  const b = shape.height;
  const S = sk;
  const widthOf = (i: number): number => (i === 0 ? HILL_WIDTH : towerW);
  const hillX = (i: number): number =>
    i === 0 ? l : l + HILL_WIDTH - OVERLAP + (i - 1) * (towerW - OVERLAP);
  const statusX = hillX(count - 1) + widthOf(count - 1) + STATUS_GAP;
  const status: DockBox | null = dockStatusInHill(shape.narrow)
    ? { x: statusX, y: t - HILL_HEIGHT, width: Math.max(0, r - statusX), height: HILL_HEIGHT }
    : null;
  /**
   * The skirt's scale: 1, or less while the body under the top edge is shorter than the skirt (a
   * minimized dock's, which is none), so the hills stand on the screen edge.
   */
  const k = Math.min(1, Math.max(0, (b - t) / SKIRT_HEIGHT));
  /** The wall's lowest point above the skirt: no higher than a top corner's foot; shrinks with the skirt. */
  const foot = k < 1 ? b - k * (SKIRT_HEIGHT - CORNER_H) : Math.max(t + CORNER_H, b - SKIRT_HEIGHT);
  const f = shape.narrow ? 0 : Math.min(1, Math.max(0, shape.floating ?? 0));
  /** The left bottom corner's reach from the wall: out as the skirt, in as a floating corner. */
  const d = k * (-S + f * (S + DOCK_FLOAT_CORNER));
  /** The right one's: none on the screen edge, in as a floating corner. */
  const dr = k * f * DOCK_FLOAT_CORNER;
  /** The bottom's ends: 2 px past the screen edge on it, so the stroke never draws the edge. */
  const end = b + 2 * (1 - f);

  /** Sheet `i`'s outline, closed along its bottom; on the screen edge that line is past it. */
  const outline = (i: number): DockOutlineCommand[] => [
    { kind: "M", points: [[l + d, end]] },
    ...leftFootCommands(l, b, d, k, foot),
    ...(i === 0
      ? hillCommands(l, HILL_WIDTH, t, HILL_HEIGHT, WALL)
      : [
          ...cornerCommands(l, t, "left"),
          ...hillCommands(hillX(i), towerW, t, HILL_HEIGHT, TOWER),
        ]),
    ...(status === null
      ? cornerCommands(r, t, "right")
      : statusHillCommands(status.x, r, t, status.height, HILL_WIDTH)),
    ...rightFootCommands(r, b, dr, k, foot),
    { kind: "L", points: [[r - dr, end]] },
    { kind: "L", points: [[l + d, end]] },
  ];

  const sheets = Array.from({ length: count }, (_, i): DockSheet => {
    const x = hillX(i);
    const width = widthOf(i);
    return {
      tab: i,
      commands: outline(i),
      hill: { x, y: t - HILL_HEIGHT, width, height: HILL_HEIGHT },
      icon: [x + (i === 0 ? 0.38 : 0.44) * width, t - HILL_HEIGHT / 2],
    };
  });
  return {
    width: boxW,
    sheets: sheets.sort((a, z) => paintDepth(z.tab, front) - paintDepth(a.tab, front)),
    status,
  };
}
