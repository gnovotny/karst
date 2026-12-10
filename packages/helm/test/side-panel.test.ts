// @vitest-environment jsdom
import { createRoot } from "solid-js";
import { describe, expect, test } from "vitest";

import { createSidePanelWidth } from "../src/panel/side-panel";
import { HELM_STORAGE_KEYS, readStored } from "../src/panel/storage";

import {
  closedSidePanel,
  nextSidePanel,
  sidePanelContentLeaves,
  SIDE_PANEL_MIN_WIDTH,
  SIDE_PANEL_ROOM,
  sidePanelAvailable,
  sidePanelWidth,
  standaloneSidePanelWidth,
  SIDE_PANEL_STANDALONE_DEFAULT_WIDTH,
  type SidePanelEvent,
  type SidePanelState,
} from "../src/panel/side-panel-model";

const run = (
  state: SidePanelState<string>,
  ...events: SidePanelEvent<string>[]
): SidePanelState<string> => events.reduce(nextSidePanel, state);
const open = (owner: string, content = `${owner} content`): SidePanelEvent<string> => ({
  kind: "open",
  owner,
  title: owner,
  content,
});

describe("side panel state", () => {
  test("opens, collapses to a strip, restores and closes for its owner", () => {
    const opened = run(closedSidePanel(true), open("projection"));
    expect(opened).toMatchObject({
      view: "open",
      owner: "projection",
      content: "projection content",
    });
    const collapsed = run(opened, { kind: "collapse" });
    expect(collapsed).toMatchObject({
      view: "collapsed",
      owner: "projection",
      content: "projection content",
    });
    expect(run(collapsed, { kind: "collapse" })).toBe(collapsed);
    expect(run(collapsed, { kind: "restore" })).toMatchObject({
      view: "open",
      owner: "projection",
    });
    expect(run(opened, { kind: "restore" })).toBe(opened);
    expect(run(collapsed, { kind: "close", owner: "projection" })).toEqual(closedSidePanel(true));
  });

  test("one owner at a time: another owner's open replaces the content, and a stale close is a no-op", () => {
    const replaced = run(
      closedSidePanel(true),
      open("projection"),
      { kind: "collapse" },
      open("other"),
    );
    expect(replaced).toMatchObject({ view: "open", owner: "other", content: "other content" });
    expect(run(replaced, { kind: "close", owner: "projection" })).toBe(replaced);
    const closed = closedSidePanel<string>(true);
    expect(run(closed, { kind: "close", owner: "projection" })).toBe(closed);
    expect(run(closed, { kind: "collapse" })).toBe(closed);
  });

  test("losing room closes the panel, and an unavailable panel does not open", () => {
    const opened = run(closedSidePanel(true), open("projection"), { kind: "collapse" });
    const unavailable = run(opened, { kind: "available", available: false, availableAlone: false });
    expect(unavailable).toEqual(closedSidePanel(false));
    expect(run(unavailable, open("projection"))).toBe(unavailable);
    const regained = run(unavailable, { kind: "available", available: true, availableAlone: true });
    expect(regained).toEqual(closedSidePanel(true));
    expect(run(regained, open("projection")).view).toBe("open");
    expect(run(opened, { kind: "available", available: true, availableAlone: true })).toBe(opened);
  });
});

test("only content opened with fill fills the panel", () => {
  const filled = run(closedSidePanel(true), {
    kind: "open",
    owner: "projection-graph",
    title: "Graph",
    content: "graph",
    fill: true,
  });
  expect(filled.fill).toBe(true);
  expect(run(filled, { kind: "collapse" }, { kind: "restore" }).fill).toBe(true);
  expect(run(filled, open("activity:1")).fill).toBe(false);
  expect(run(filled, { kind: "close", owner: "projection-graph" }).fill).toBe(false);
});

describe("standalone side panel content", () => {
  const standalone = (owner: string): SidePanelEvent<string> => ({
    kind: "open",
    owner,
    title: owner,
    content: `${owner} content`,
    standalone: true,
  });

  test("needs room from the left edge only, and keeps the flag until other content replaces it", () => {
    // No room beside Studio, room without it: the dock's activity opens, Studio's does not.
    const narrow = closedSidePanel<string>(false, true);
    expect(run(narrow, open("projection"))).toBe(narrow);
    const opened = run(narrow, standalone("activity:dock"));
    expect(opened).toMatchObject({ view: "open", owner: "activity:dock", standalone: true });
    // It has no strip: collapse is a no-op.
    expect(run(opened, { kind: "collapse" })).toBe(opened);
    const replaced = run(
      closedSidePanel<string>(true),
      standalone("activity:dock"),
      open("projection"),
    );
    expect(replaced).toMatchObject({ owner: "projection", standalone: false });
  });

  test("closes when its own room goes; room beside Studio does not matter to it", () => {
    const opened = run(closedSidePanel<string>(true), standalone("activity:dock"));
    const besideGone = run(opened, { kind: "available", available: false, availableAlone: true });
    expect(besideGone).toMatchObject({ view: "open", available: false });
    expect(run(besideGone, { kind: "available", available: false, availableAlone: false })).toEqual(
      closedSidePanel(false, false),
    );
    const beside = run(closedSidePanel<string>(true), open("projection"));
    expect(run(beside, { kind: "available", available: false, availableAlone: true })).toEqual(
      closedSidePanel(false, true),
    );
  });
});

describe("side panel focus", () => {
  // The host returns the focus to an opener's trigger when its content leaves while the panel
  // holds the focus (`App.tsx:1523-1536`).
  test("content leaves when the panel closes, loses room or shows other content; collapsing keeps it", () => {
    const opened = run(closedSidePanel(true), open("activity:1", "turn a"));
    const leaves = (...events: SidePanelEvent<string>[]) =>
      sidePanelContentLeaves(opened, run(opened, ...events));
    expect(leaves({ kind: "close", owner: "activity:1" })).toBe(true);
    expect(leaves({ kind: "available", available: false, availableAlone: false })).toBe(true);
    expect(leaves(open("projection"))).toBe(true);
    expect(leaves(open("activity:1", "turn b"))).toBe(true);
    expect(leaves({ kind: "collapse" })).toBe(false);
    const collapsed = run(opened, { kind: "collapse" });
    expect(sidePanelContentLeaves(collapsed, run(collapsed, { kind: "restore" }))).toBe(false);
    const closed = closedSidePanel<string>(true);
    expect(sidePanelContentLeaves(closed, run(closed, open("projection")))).toBe(false);
  });
});

describe("side panel room", () => {
  test("is available when the viewport fits Helm plus the panel's room", () => {
    expect(sidePanelAvailable(520 + SIDE_PANEL_ROOM, 520)).toBe(true);
    expect(sidePanelAvailable(520 + SIDE_PANEL_ROOM - 1, 520)).toBe(false);
  });

  test("keeps the requested width between the minimum and the application width less 320 px, or the panel's room when that is more", () => {
    expect(sidePanelWidth(900, 2000, 500)).toBe(900);
    expect(sidePanelWidth(1400, 2000, 500)).toBe(1180);
    expect(sidePanelWidth(100, 2000, 500)).toBe(SIDE_PANEL_MIN_WIDTH);
    expect(sidePanelWidth(800, 1200, 500)).toBe(SIDE_PANEL_ROOM);
    expect(sidePanelWidth(400, 1200, 500)).toBe(400);
    expect(sidePanelWidth(Number.NaN, 2000, 500)).toBe(720);
    expect(sidePanelWidth(Number.POSITIVE_INFINITY, 2000, 500)).toBe(1180);
  });
});

describe("standalone side panel width", () => {
  test("opens at Studio's default and keeps between the minimum and the viewport less the dock's 360 px", () => {
    expect(standaloneSidePanelWidth(Number.NaN, 1440)).toBe(SIDE_PANEL_STANDALONE_DEFAULT_WIDTH);
    expect(standaloneSidePanelWidth(100, 1440)).toBe(SIDE_PANEL_MIN_WIDTH);
    expect(standaloneSidePanelWidth(Number.POSITIVE_INFINITY, 1440)).toBe(1080);
    expect(standaloneSidePanelWidth(800, 1440)).toBe(800);
    // Too narrow for both: the minimum, and never past the viewport.
    expect(standaloneSidePanelWidth(Number.NaN, 600)).toBe(SIDE_PANEL_MIN_WIDTH);
    expect(standaloneSidePanelWidth(Number.NaN, 300)).toBe(300);
  });

  test("is stored apart from the width beside Studio", () => {
    sessionStorage.clear();
    createRoot((dispose) => {
      const room = { viewport: () => 1440, helmWidth: () => 0 };
      const alone = createSidePanelWidth(room, "standalone");
      expect(alone.max()).toBe(1080);
      alone.resize(640);
      alone.store();
      expect(readStored(HELM_STORAGE_KEYS.sideStandaloneWidth)).toBe("640");
      expect(createSidePanelWidth(room, "standalone").width()).toBe(640);
      expect(createSidePanelWidth(room).width()).toBe(720);
      dispose();
    });
    sessionStorage.clear();
  });
});

describe("side panel width", () => {
  test("wide content starts at the widest and stores its width apart from the shared one", () => {
    sessionStorage.clear();
    createRoot((dispose) => {
      const room = { viewport: () => 2000, helmWidth: () => 500 };
      const wide = createSidePanelWidth(room, "wide");
      expect(wide.width()).toBe(1180);
      wide.resize(900);
      wide.store();
      expect(createSidePanelWidth(room, "wide").width()).toBe(900);
      expect(createSidePanelWidth(room).width()).toBe(720);
      dispose();
    });
    sessionStorage.clear();
  });

  test("a resize stores the width it set, not the one before it", () => {
    sessionStorage.clear();
    createRoot((dispose) => {
      const memory = createSidePanelWidth({ viewport: () => 2000, helmWidth: () => 500 });
      // A key's resize stores at once, before the requested width's write has flushed.
      memory.resize(736);
      memory.store();
      expect(readStored(HELM_STORAGE_KEYS.sideWidth)).toBe("736");
      memory.resize(752);
      memory.store();
      expect(readStored(HELM_STORAGE_KEYS.sideWidth)).toBe("752");
      dispose();
    });
    sessionStorage.clear();
  });
});
