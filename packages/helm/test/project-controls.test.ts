// @vitest-environment jsdom
// The project controls Studio's Settings tab and the dock's Quick settings share
// (`useProjectControls`), below the DOM: one copy per document, so one report subscription and one
// deploy poll, created over the first surface's channels and disposed with the last surface.
import { createRoot, flush } from "solid-js";
import { expect, test, vi } from "vitest";
import type { DeployChannel } from "../src/panel/deploy-channel";
import type { ProjectChannel } from "../src/panel/project-channel";
import { useProjectControls, type ProjectControlChannels } from "../src/panel/project-controls";

function channels() {
  const unsubscribe = vi.fn();
  const project = {
    host: "local",
    restart: async () => ({ kind: "accepted" as const, action: "restart" as const }),
    reset: async () => ({ kind: "accepted" as const, action: "reset" as const }),
    export: async () => {},
    exportAvailability: vi.fn(async () => ({
      default: null,
      modes: { sqlite: { available: true as const }, postgres: { available: true as const } },
    })),
    onReport: vi.fn(() => unsubscribe),
  } satisfies ProjectChannel;
  const deploy: DeployChannel = {
    status: vi.fn(async () => ({ kind: "unknown" as const, message: "offline" })),
    deploy: async () => ({ kind: "unknown" as const, message: "offline" }),
    update: async () => ({ kind: "unknown" as const, message: "offline" }),
    remove: async () => ({ kind: "unknown" as const, message: "offline" }),
    forget: async () => ({ kind: "unknown" as const, message: "offline" }),
  };
  return { project, deploy, unsubscribe };
}

/** A surface holding the controls until `release`. */
function surface(read: () => ProjectControlChannels) {
  return createRoot((release) => ({ controls: useProjectControls(document, read), release }));
}

test("two surfaces share one copy over the first one's channels", () => {
  const first = channels();
  const second = channels();
  const readSecond = vi.fn(() => second);
  const studio = surface(() => first);
  const dock = surface(readSecond);

  expect(dock.controls.project).toBe(studio.controls.project);
  expect(dock.controls.deploy).toBe(studio.controls.deploy);
  expect([studio.controls.created, dock.controls.created]).toEqual([true, false]);
  expect(readSecond).not.toHaveBeenCalled();
  expect(first.project.onReport).toHaveBeenCalledTimes(1);
  expect(first.project.exportAvailability).toHaveBeenCalledTimes(1);
  expect(first.deploy.status).toHaveBeenCalledTimes(1);

  // What waits for a restart reads the same in both.
  studio.controls.setRestartNeeds((needs) => ({ ...needs, configuration: 2 }));
  flush();
  expect(dock.controls.restartNeeds().configuration).toBe(2);

  studio.release();
  dock.release();
});

test("one open surface shows the confirmations: the last pressed or focused, else the last opened", () => {
  const first = channels();
  const studio = surface(() => first);
  const dock = surface(() => first);
  flush();
  const owners = () => [studio.controls.ownsDialogs(), dock.controls.ownsDialogs()];
  // Nothing pressed yet: the surface opened last.
  expect(owners()).toEqual([false, true]);
  studio.controls.claim();
  flush();
  expect(owners()).toEqual([true, false]);
  dock.controls.claim();
  flush();
  expect(owners()).toEqual([false, true]);

  // The claimed surface closes: the one still open shows them.
  dock.release();
  flush();
  expect(studio.controls.ownsDialogs()).toBe(true);
  studio.release();
});

test("the controls live until the last surface lets go, and a later surface makes new ones", () => {
  const first = channels();
  const studio = surface(() => first);
  const dock = surface(() => first);

  studio.release();
  flush();
  expect(first.unsubscribe).not.toHaveBeenCalled();
  dock.release();
  flush();
  expect(first.unsubscribe).toHaveBeenCalledTimes(1);

  const next = channels();
  const later = surface(() => next);
  expect(later.controls.project).not.toBe(dock.controls.project);
  expect(later.controls.created).toBe(true);
  expect(later.controls.restartNeeds().configuration).toBe(0);
  expect(next.project.onReport).toHaveBeenCalledTimes(1);
  later.release();
});
