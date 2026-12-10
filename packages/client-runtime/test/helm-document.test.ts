// The layout rule the shell applies before first paint and the chrome keeps, and the agent overlay
// the shell publishes for the dock, the dock's mark, and the start hold the shell publishes for Helm.
import { expect, test } from "vitest";

import {
  AGENT_OVERLAY_EVENT,
  type AgentOverlayDetail,
  HELD_START_EVENT,
  type HeldStartRowDetail,
  HELM_DOCK_SHOWN_ATTRIBUTE,
  HELM_LAYOUT_STORAGE_KEYS,
  HELM_PANEL_WIDTH,
  helmEffectiveMode,
  helmPinnedWidth,
  helmShownWidth,
  holdHelmDockShown,
  publishAgentOverlay,
  publishHeldStart,
  readAgentOverlay,
  readHeldStart,
  readStoredHelmLayout,
} from "../src/helm-document";

const read = (stored: Record<string, string>) => readStoredHelmLayout((key) => stored[key] ?? null);
const { open, width, mode } = HELM_LAYOUT_STORAGE_KEYS;

test("reads the defaults from nothing stored and from malformed values", () => {
  // A fresh tab starts with Helm closed.
  const defaults = { open: false, mode: "pinned", width: HELM_PANEL_WIDTH.default };
  expect(read({})).toEqual(defaults);
  expect(read({ [open]: "maybe", [mode]: "sideways", [width]: "wide" })).toEqual(defaults);
});

test("reads stored values and clamps the width to the panel's limits", () => {
  expect(read({ [open]: "false", [mode]: "overlay", [width]: "700" })).toEqual({
    open: false,
    mode: "overlay",
    width: 700,
  });
  expect(read({ [open]: "true" }).open).toBe(true);
  expect(read({ [width]: "1" }).width).toBe(HELM_PANEL_WIDTH.min);
  expect(read({ [width]: "99999" }).width).toBe(HELM_PANEL_WIDTH.max);
});

test("pins only from the desktop breakpoint", () => {
  expect(helmEffectiveMode("pinned", 1024)).toBe("pinned");
  expect(helmEffectiveMode("pinned", 1023)).toBe("overlay");
  expect(helmEffectiveMode("overlay", 1280)).toBe("overlay");
});

test("a pinned width leaves the application its minimum, down to the panel's own", () => {
  expect(helmPinnedWidth(960, 1024)).toBe(704);
  expect(helmPinnedWidth(700, 1280)).toBe(700);
  expect(helmPinnedWidth(960, 400)).toBe(HELM_PANEL_WIDTH.min);
});

test("the shown width follows the mode", () => {
  expect(helmShownWidth(960, "pinned", 1024)).toBe(704);
  expect(helmShownWidth(960, "overlay", 1024)).toBe(960);
  expect(helmShownWidth(960, "overlay", 600)).toBe(600);
});

test("the dock's mark stays on <html> while any dock holds it", () => {
  const marks = new Set<string>();
  const documentElement = {
    setAttribute: (name: string) => marks.add(name),
    removeAttribute: (name: string) => marks.delete(name),
  };
  const document = { documentElement } as unknown as Document;
  const embedded = holdHelmDockShown(document);
  const standalone = holdHelmDockShown(document);
  expect(marks.has(HELM_DOCK_SHOWN_ATTRIBUTE)).toBe(true);
  standalone();
  standalone();
  expect(marks.has(HELM_DOCK_SHOWN_ATTRIBUTE)).toBe(true);
  embedded();
  expect(marks.has(HELM_DOCK_SHOWN_ATTRIBUTE)).toBe(false);
  holdHelmDockShown(document);
  expect(marks.has(HELM_DOCK_SHOWN_ATTRIBUTE)).toBe(true);
});

test("the agent overlay keeps the latest detail for a later reader and dispatches each change", () => {
  const document = new EventTarget() as unknown as Document;
  expect(readAgentOverlay(document)).toEqual({ frame: null, follow: null });
  const seen: AgentOverlayDetail[] = [];
  document.addEventListener(AGENT_OVERLAY_EVENT, (event) =>
    seen.push((event as CustomEvent<AgentOverlayDetail>).detail),
  );
  const frame = { intent: "Open the tasks list", stop: () => undefined };
  const follow = { text: "Following the agent to /tasks", title: "/tasks", stay: () => undefined };
  // Each publisher writes its own part; the other part is kept.
  publishAgentOverlay(document, { frame });
  publishAgentOverlay(document, { follow });
  expect(readAgentOverlay(document)).toEqual({ frame, follow });
  publishAgentOverlay(document, { frame: null });
  expect(seen).toEqual([
    { frame, follow: null },
    { frame, follow },
    { frame: null, follow },
  ]);
  // A reader that arrives later, as a dock that mounts after the frame showed, reads the latest.
  expect(readAgentOverlay(document)).toBe(seen[2]);
  expect(Object.isFrozen(seen[2])).toBe(true);
});

test("the start hold keeps the latest rows for a later reader, dispatches each change and clears", () => {
  const document = new EventTarget() as unknown as Document;
  expect(readHeldStart(document)).toBeNull();
  let changes = 0;
  document.addEventListener(HELD_START_EVENT, () => changes++);
  const rows: readonly HeldStartRowDetail[] = [
    { code: "KST_STARTUP_UPGRADE_HELD", fault: "user", message: "held" },
    {
      code: "KST_TYPE_ERROR",
      fault: "user",
      message: "no export",
      repair: { id: "fix-type-error", params: {} },
    },
  ];
  publishHeldStart(document, rows);
  expect(readHeldStart(document)).toEqual(rows);
  expect(Object.isFrozen(readHeldStart(document))).toBe(true);
  publishHeldStart(document, null);
  expect(readHeldStart(document)).toBeNull();
  expect(changes).toBe(2);
});
