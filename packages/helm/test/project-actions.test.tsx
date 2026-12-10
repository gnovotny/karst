// @vitest-environment jsdom
// The Project section's action state (`createProjectActions`), below the DOM: Download app runs only
// while the service that serves this Helm document runs, so a stop Helm asked for disables it; and
// the confirmation that asked stays open through its request and its running-turn resend.
import { createRoot, flush } from "solid-js";
import { expect, test, vi } from "vitest";
import type { ProjectChannel } from "../src/panel/project-channel";
import { createProjectActions } from "../src/panel/project-panel";

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function channel(host: ProjectChannel["host"]) {
  return {
    host,
    restart: vi.fn(async () => ({ kind: "accepted" as const, action: "restart" as const })),
    reset: vi.fn(async () => ({ kind: "accepted" as const, action: "reset" as const })),
    export: vi.fn(async () => {}),
    ...(host === "karstbox"
      ? { backup: vi.fn(async () => ({ kind: "accepted" as const, action: "backup" as const })) }
      : {}),
    exportAvailability: async () => ({
      default: null,
      modes: { sqlite: { available: true as const }, postgres: { available: true as const } },
    }),
    onReport: () => () => {},
  } satisfies ProjectChannel;
}

function actionsOver(project: ProjectChannel) {
  return createRoot((dispose) => ({ actions: createProjectActions(project), dispose }));
}

test.each(["local", "karstbox"] as const)(
  "%s: an accepted Restart or Reset stops the service, so Download app stays disabled",
  async (host) => {
    for (const action of ["restart", "confirmReset"] as const) {
      const project = channel(host);
      const { actions, dispose } = actionsOver(project);
      actions[action]();
      await settle();
      expect(actions.busy()).toBe(true);
      actions.exportProject("sqlite");
      expect(project.export).not.toHaveBeenCalled();
      dispose();
    }
  },
);

test("karstbox: an accepted Download backup stops the service, so every action stays disabled", async () => {
  const project = channel("karstbox");
  const { actions, dispose } = actionsOver(project);
  actions.backup();
  await settle();
  expect(project.backup).toHaveBeenCalledWith(false);
  expect(actions.busy()).toBe(true);
  actions.exportProject();
  actions.restart();
  expect(project.export).not.toHaveBeenCalled();
  expect(project.restart).not.toHaveBeenCalled();
  dispose();
});

test("a refused Restart leaves the service running and Download app offered", async () => {
  const project = channel("local");
  project.restart.mockResolvedValueOnce({ kind: "unavailable" } as never);
  const { actions, dispose } = actionsOver(project);
  actions.restart();
  await settle();
  expect(actions.busy()).toBe(false);
  actions.exportProject("postgres");
  expect(project.export).toHaveBeenCalledWith("postgres");
  dispose();
});

test("a starter switch stops the service: Download app stays disabled", async () => {
  const project = channel("karstbox");
  const { actions, dispose } = actionsOver(project);
  actions.stopping();
  await settle();
  expect(actions.busy()).toBe(true);
  actions.exportProject();
  expect(project.export).not.toHaveBeenCalled();
  dispose();
});

test("a Reset a running turn holds keeps its dialog open as the running-turn confirmation, which resends with endRuns", async () => {
  const project = channel("local");
  project.reset.mockResolvedValueOnce({ kind: "confirm-runs", runs: "known" } as never);
  const { actions, dispose } = actionsOver(project);
  actions.askReset();
  actions.confirmReset();
  flush();
  expect(actions.running()).toBe("confirm");
  // The dialog that asked stays open while its request runs.
  actions.cancel();
  expect(actions.confirm()).toEqual({ kind: "reset" });
  await settle();
  expect(actions.confirm()).toEqual({ kind: "runs", action: "reset", runs: "known" });
  expect(actions.busy()).toBe(false);
  actions.confirmRuns();
  await settle();
  expect(project.reset.mock.calls).toEqual([[false], [true]]);
  dispose();
});

test.each([
  ["refused", { kind: "refused", diagnostics: [] }],
  ["unavailable", { kind: "unavailable" }],
] as const)("a %s Reset closes its dialog and frees the section", async (_kind, reply) => {
  const project = channel("local");
  project.reset.mockResolvedValueOnce(reply as never);
  const { actions, dispose } = actionsOver(project);
  actions.askReset();
  actions.confirmReset();
  await settle();
  expect(actions.confirm()).toBeNull();
  expect(actions.busy()).toBe(false);
  expect(actions.running()).toBeNull();
  expect(actions.status()?.error).toBe(true);
  dispose();
});

test("an action the channel lacks starts nothing: no control shows loading", () => {
  const { actions, dispose } = actionsOver(channel("local"));
  actions.backup();
  flush();
  expect(actions.running()).toBeNull();
  dispose();
});
