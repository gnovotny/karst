import { describe, expect, test } from "vitest";

import {
  encodeProjectionSide,
  initialProjectionGraphPlacement,
  nextProjectionGraphPlacement,
  projectionSideHolder,
  restoreProjectionSide,
  type ProjectionGraphPlacement,
  type ProjectionGraphPlacementEvent,
  type ProjectionSidePanelCommand,
} from "../src/panel/projection-graph-placement";

/** Runs events, collecting the side panel commands they return. */
function run(...events: ProjectionGraphPlacementEvent[]): {
  state: ProjectionGraphPlacement;
  commands: ProjectionSidePanelCommand[];
} {
  let state = initialProjectionGraphPlacement;
  const commands: ProjectionSidePanelCommand[] = [];
  for (const event of events) {
    const next = nextProjectionGraphPlacement(state, event);
    state = next.state;
    if (next.command !== undefined) commands.push(next.command);
  }
  return { state, commands };
}
const panel = (
  view: "closed" | "open" | "collapsed",
  owner: string | null,
  available = true,
): ProjectionGraphPlacementEvent => ({ kind: "panel", available, view, owner });
const opened = panel("open", "projection");
const viewing = panel("open", "projection-files");
const file = (available = true): ProjectionGraphPlacementEvent => ({
  kind: "file",
  available,
});

describe("projection graph placement", () => {
  test("Graph opens the side panel when there is room, and the tab's graph without it", () => {
    expect(run({ kind: "graph", available: true })).toEqual({
      state: {
        mode: "side",
        files: false,
        viewer: "none",
        side: "open",
        suspended: false,
      },
      commands: ["open"],
    });
    expect(run({ kind: "graph", available: false })).toEqual({
      state: {
        mode: "tab",
        files: false,
        viewer: "none",
        side: "open",
        suspended: false,
      },
      commands: [],
    });
  });

  test("Tree closes the side panel, and leaves the tab's graph", () => {
    expect(run({ kind: "graph", available: true }, opened, { kind: "tree" })).toMatchObject({
      state: { mode: "tree" },
      commands: ["open", "close"],
    });
    expect(run({ kind: "graph", available: false }, { kind: "tree" })).toMatchObject({
      state: { mode: "tree" },
      commands: [],
    });
  });

  test("closed by the person or replaced by another owner is closed; closed for lack of room moves into the tab", () => {
    const shown = [{ kind: "graph", available: true }, opened] as const;
    expect(run(...shown, panel("closed", null)).state.mode).toBe("tree");
    expect(run(...shown, panel("open", "other")).state.mode).toBe("tree");
    expect(run(...shown, panel("closed", null, false)).state.mode).toBe("tab");
    // Room again does not move the graph back to the side panel.
    expect(run(...shown, panel("closed", null, false), panel("closed", null, true))).toMatchObject({
      state: { mode: "tab" },
      commands: ["open"],
    });
  });

  test("hiding the tab closes the panel and showing it reopens it as it was", () => {
    const collapsed = [
      { kind: "graph", available: true },
      opened,
      panel("collapsed", "projection"),
    ] as const;
    // The close the tab caused is not the person's.
    const hidden = run(...collapsed, { kind: "hide" }, panel("closed", null));
    expect(hidden).toMatchObject({
      state: { mode: "side", side: "collapsed", suspended: true },
      commands: ["open", "close"],
    });
    expect(
      run(...collapsed, { kind: "hide" }, panel("closed", null), { kind: "show", available: true }),
    ).toMatchObject({
      state: { mode: "side", suspended: false },
      commands: ["open", "close", "open-collapsed"],
    });
    expect(run(...collapsed, { kind: "hide" }, { kind: "show", available: false })).toMatchObject({
      state: { mode: "tab" },
      commands: ["open", "close"],
    });
    // Nothing to reopen: a tree or a tab graph ignores hide and show.
    expect(run({ kind: "hide" }, { kind: "show", available: true }).commands).toEqual([]);
    expect(
      run({ kind: "graph", available: false }, { kind: "hide" }, { kind: "show", available: true })
        .state.mode,
    ).toBe("tab");
  });

  test("Files replaces the outline and the graph in the tab; a graph in the side panel stays", () => {
    expect(run({ kind: "files" }).state).toMatchObject({
      mode: "tree",
      files: true,
    });
    expect(run({ kind: "graph", available: false }, { kind: "files" }).state).toMatchObject({
      mode: "tree",
      files: true,
    });
    expect(run({ kind: "graph", available: true }, opened, { kind: "files" })).toMatchObject({
      state: { mode: "side", files: true },
      commands: ["open"],
    });
  });

  test("a file opens in the side panel when there is room, else below the tree", () => {
    const side = run({ kind: "files" }, file());
    expect(side).toMatchObject({
      state: { viewer: "side" },
      commands: ["open"],
    });
    expect(projectionSideHolder(side.state)).toBe("projection-files");
    expect(run({ kind: "files" }, file(false))).toMatchObject({
      state: { viewer: "below" },
      commands: [],
    });
    // Another file reopens the panel it holds, so a collapsed panel shows it.
    expect(
      run({ kind: "files" }, file(), viewing, panel("collapsed", "projection-files"), file()),
    ).toMatchObject({
      state: { viewer: "side", side: "open" },
      commands: ["open", "open"],
    });
  });

  test("R11: the last one opened holds the side panel", () => {
    // A file opened while the graph holds the panel moves the graph behind its switch.
    const graphFirst = run({ kind: "graph", available: true }, opened, { kind: "files" }, file());
    expect(graphFirst).toMatchObject({
      state: { mode: "tree", files: true, viewer: "side" },
      commands: ["open", "open"],
    });
    expect(projectionSideHolder(graphFirst.state)).toBe("projection-files");
    // The graph opened while the viewer holds it moves the viewer below the tree.
    const fileFirst = run({ kind: "files" }, file(), viewing, {
      kind: "graph",
      available: true,
    });
    expect(fileFirst).toMatchObject({
      state: { mode: "side", files: false, viewer: "below" },
      commands: ["open", "open"],
    });
    expect(projectionSideHolder(fileFirst.state)).toBe("projection");
    // Back on Files the viewer is below the tree while the graph keeps the panel.
    expect(
      run({ kind: "files" }, file(), viewing, { kind: "graph", available: true }, opened, {
        kind: "files",
      }).state,
    ).toMatchObject({ mode: "side", files: true, viewer: "below" });
  });

  test("the viewer closed by the person or replaced is closed; lost room moves it below the tree", () => {
    const shown = [{ kind: "files" }, file(), viewing] as const;
    expect(run(...shown, panel("closed", null)).state.viewer).toBe("none");
    expect(run(...shown, panel("open", "activity")).state.viewer).toBe("none");
    expect(run(...shown, panel("closed", null, false)).state.viewer).toBe("below");
    // A graph in the side panel that loses room while Files shows goes behind its switch.
    expect(
      run(
        { kind: "graph", available: true },
        opened,
        { kind: "files" },
        panel("closed", null, false),
      ).state,
    ).toMatchObject({ mode: "tree", files: true });
  });

  test("closing the file closes the panel it holds; Tree closes it and keeps the file below", () => {
    expect(run({ kind: "files" }, file(), viewing, { kind: "unfile" })).toMatchObject({
      state: { viewer: "none" },
      commands: ["open", "close"],
    });
    // The graph's panel is not the file's to close.
    expect(
      run({ kind: "graph", available: true }, opened, { kind: "files" }, file(false), {
        kind: "unfile",
      }).commands,
    ).toEqual(["open"]);
    expect(run({ kind: "files" }, file(), viewing, { kind: "tree" })).toMatchObject({
      state: { mode: "tree", files: false, viewer: "below" },
      commands: ["open", "close"],
    });
  });

  test("hiding the tab closes the viewer's panel and showing it reopens it, or below without room", () => {
    const shown = [{ kind: "files" }, file(), viewing] as const;
    expect(
      run(...shown, { kind: "hide" }, panel("closed", null), {
        kind: "show",
        available: true,
      }),
    ).toMatchObject({
      state: { viewer: "side", suspended: false },
      commands: ["open", "close", "open"],
    });
    expect(run(...shown, { kind: "hide" }, { kind: "show", available: false }).state).toMatchObject(
      { viewer: "below", suspended: false },
    );
  });

  test("R24: a node's page or Pick gives the outline back from Files and leaves the side panel", () => {
    expect(
      run({ kind: "graph", available: true }, opened, { kind: "files" }, { kind: "outline" }),
    ).toMatchObject({ state: { mode: "side", files: false }, commands: ["open"] });
    expect(run({ kind: "files" }, file(), viewing, { kind: "outline" })).toMatchObject({
      state: { files: false, viewer: "side" },
      commands: ["open"],
    });
    expect(run({ kind: "outline" }).state).toBe(initialProjectionGraphPlacement);
  });

  test("R8: a file opened from the outline (Open source) switches to Files, as from Files", () => {
    expect(run(file())).toEqual(run({ kind: "files" }, file()));
    expect(run(file(false))).toEqual(run({ kind: "files" }, file(false)));
    // From the tab's graph: Files takes the tab, the graph goes behind its switch.
    expect(run({ kind: "graph", available: false }, file(false)).state).toMatchObject({
      mode: "tree",
      files: true,
      viewer: "below",
    });
    expect(run({ kind: "graph", available: false }, file())).toMatchObject({
      state: { mode: "tree", files: true, viewer: "side" },
      commands: ["open"],
    });
    // From beside the side panel's graph: the file takes the panel (R11).
    expect(run({ kind: "graph", available: true }, opened, file())).toEqual(
      run({ kind: "graph", available: true }, opened, { kind: "files" }, file()),
    );
  });
});

describe("the side panel across a reload", () => {
  const reload = (state: ProjectionGraphPlacement, path?: string) =>
    restoreProjectionSide(encodeProjectionSide(state, path));
  const show = (state: ProjectionGraphPlacement, available = true) =>
    nextProjectionGraphPlacement(state, { kind: "show", available });

  test("the graph comes back as it was, open or as a strip, once the tab shows", () => {
    const open = reload(run({ kind: "graph", available: true }, opened).state);
    expect(open.placement).toMatchObject({ mode: "side", suspended: true });
    expect(show(open.placement).command).toBe("open");
    const strip = reload(
      run({ kind: "graph", available: true }, opened, panel("collapsed", "projection")).state,
    );
    expect(show(strip.placement).command).toBe("open-collapsed");
    expect(show(open.placement, false).state).toMatchObject({ mode: "tab", suspended: false });
  });

  test("the file comes back with Files showing; without a file nothing is stored", () => {
    const { state } = run({ kind: "file", available: true }, viewing);
    const restored = reload(state, "src/a.ts");
    expect(restored).toMatchObject({
      path: "src/a.ts",
      placement: { files: true, viewer: "side", suspended: true },
    });
    expect(show(restored.placement).command).toBe("open");
    expect(encodeProjectionSide(state, undefined)).toBeNull();
  });

  test("a closed panel stores nothing, and an unreadable record restores the initial placement", () => {
    const closed = run({ kind: "graph", available: true }, opened, panel("closed", null)).state;
    expect(encodeProjectionSide(closed, undefined)).toBeNull();
    for (const stored of [
      null,
      "{",
      "null",
      '{"holder":"graph"}',
      '{"holder":"file","side":"open"}',
    ])
      expect(restoreProjectionSide(stored)).toEqual({ placement: initialProjectionGraphPlacement });
  });
});
