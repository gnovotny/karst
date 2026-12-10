// @vitest-environment jsdom
// Picking a replay on karstbox's replays screen, below the DOM (`replay-pick.ts`,
// `createReplayPicker`): a project with no conversation or only replays' (R3) and no `.env` key
// loads at once, anything else asks first; Download backup and Replace load confirmed, with and
// without a backup; a running turn asks again; a refusal shows its note; the page's in-place
// `loaded` ends the pick and closes the screen, and its `refused` `edited` asks first.
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { KarstboxBridge, KarstboxPageState } from "@karst/client-runtime/karstbox-bridge";
import {
  isFreshProject,
  type ProjectFreshness,
  type ProjectLifecycleResult,
  type ProjectReport,
} from "../src/panel/project-channel";
import {
  IDLE_PICK,
  pickAfterFresh,
  pickAfterReport,
  pickAfterResult,
  replayModelName,
} from "../src/panel/replay-pick";
import { createReplayPicker, replayLoads, type ReplayApp } from "../src/panel/replays-screen";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

const FRESH: ProjectFreshness = { conversations: "none", envKeys: 0 };
const LOADING = { kind: "loading", replay: "todo", backup: false, confirmed: false } as const;

describe("the fresh check (D15, R3)", () => {
  test("a project with no conversation loads without asking", () => {
    expect(pickAfterFresh("todo", isFreshProject(FRESH))).toEqual(LOADING);
  });

  test("a project only replays touched loads without asking (R3)", () => {
    expect(pickAfterFresh("todo", isFreshProject({ ...FRESH, conversations: "replay" }))).toEqual(
      LOADING,
    );
  });

  test.each([
    ["a conversation is not the replay's", { conversations: "other" }],
    [".env holds a key", { envKeys: 1 }],
    ["only replays touched it but .env holds a key", { conversations: "replay", envKeys: 1 }],
  ] as const)("asks first when %s", (_, change) => {
    expect(pickAfterFresh("todo", isFreshProject({ ...FRESH, ...change }))).toEqual({
      kind: "confirm",
      replay: "todo",
    });
  });
});

describe("the load's answer", () => {
  test("a running turn asks again; accepted stays loading; a refusal is a note", () => {
    expect(pickAfterResult("todo", true, true, { kind: "confirm-runs", runs: "known" })).toEqual({
      kind: "runs",
      replay: "todo",
      backup: true,
      confirmed: true,
      runs: "known",
    });
    expect(pickAfterResult("todo", false, false, { kind: "accepted", action: "replay" })).toEqual(
      LOADING,
    );
    expect(
      pickAfterResult("todo", false, false, { kind: "unknown", message: "lost" }),
    ).toMatchObject({
      kind: "failed",
      note: { text: "lost" },
    });
  });

  test("a model's short name drops the provider", () => {
    expect(replayModelName("openai-codex/gpt-6.1-terra")).toBe("GPT-6.1 Terra");
    expect(replayModelName("openai-codex/gpt-6-luna")).toBe("GPT-6 Luna");
    expect(replayModelName("google/gemini-3-pro")).toBe("Gemini 3 Pro");
    expect(replayModelName("Claude Sonnet 5.5")).toBe("Claude Sonnet 5.5");
  });
});

describe("the picker", () => {
  const page: KarstboxPageState = {
    persisted: null,
    telemetry: null,
    starters: { offered: [{ name: "empty", title: "Empty", description: "" }], starter: "empty" },
    replays: {
      offered: [
        {
          name: "todo",
          title: "A todo list",
          description: "d",
          starter: "empty",
          turns: 2,
          model: "m",
        },
      ],
      replay: null,
    },
  } as unknown as KarstboxPageState;
  const bridge = {
    state: () => page,
    subscribe: () => () => undefined,
  } as unknown as KarstboxBridge;

  function mount(fresh: boolean, answers: ProjectLifecycleResult[], ready?: () => boolean) {
    const loads: [string, boolean, boolean, boolean][] = [];
    const listeners = new Set<(report: ProjectReport) => void>();
    const subscriptions: unknown[] = [];
    const report = (sent: ProjectReport) => {
      for (const listener of listeners) listener(sent);
    };
    const project = {
      onReport: (listener: (sent: ProjectReport) => void, options?: unknown) => {
        listeners.add(listener);
        subscriptions.push(options);
        return () => listeners.delete(listener);
      },
      replay: async (replay: string, backup: boolean, confirmed: boolean, endRuns: boolean) => {
        loads.push([replay, backup, confirmed, endRuns]);
        return answers.shift() ?? { kind: "accepted", action: "replay" };
      },
    };
    const picker = createRoot((dispose) => {
      cleanup.push(dispose);
      return createReplayPicker(bridge, { project, fresh: async () => fresh, ready });
    });
    return { picker, loads, report, subscriptions };
  }
  const settled = (assert: () => void) =>
    vi.waitFor(() => {
      flush();
      assert();
    });

  test("lists the page's replays", () => {
    const { picker } = mount(true, []);
    expect(picker.offered().map((row) => row.name)).toEqual(["todo"]);
  });

  test("it hears only live reports: those sent before Helm mounted wait for Settings' toasts", () => {
    expect(mount(true, []).subscriptions).toEqual([{ held: false }]);
  });

  test("a fresh project loads at once", async () => {
    const { picker, loads } = mount(true, []);
    await picker.choose("todo");
    expect(loads).toEqual([["todo", false, false, false]]);
    expect(picker.pick()).toMatchObject({ kind: "loading" });
  });

  test("a replay loaded in place ends the pick and closes the screen", async () => {
    const { picker, report } = mount(true, []);
    picker.setOpen(true);
    await picker.choose("todo");
    report({ action: "replay-status", outcome: "loaded", replay: "todo" });
    flush();
    expect(picker.pick()).toEqual(IDLE_PICK);
    expect(picker.open()).toBe(false);
  });

  test("a replay loaded in place keeps loading until its chat is open", async () => {
    const [ready, setReady] = createSignal(false, { ownedWrite: true });
    const { picker, report } = mount(true, [], ready);
    await picker.choose("todo");
    report({ action: "replay-status", outcome: "loaded", replay: "todo" });
    flush();
    expect(picker.pick()).toEqual({ kind: "opening", replay: "todo" });
    expect(picker.busy()).toBe(true);
    setReady(true);
    flush();
    expect(picker.pick()).toEqual(IDLE_PICK);
    expect(picker.busy()).toBe(false);
  });

  test("a pick the page refused as edited asks first; Replace sends it again confirmed", async () => {
    const { picker, loads, report } = mount(true, []);
    await picker.choose("todo");
    report({ action: "replay-status", outcome: "refused", reason: "edited" });
    flush();
    expect(picker.pick()).toEqual({ kind: "confirm", replay: "todo" });
    picker.replace(false);
    await settled(() =>
      expect(loads).toEqual([
        ["todo", false, false, false],
        ["todo", false, true, false],
      ]),
    );
    expect(picker.pick()).toMatchObject({ kind: "loading", confirmed: true });
    // Only a pick in progress hears it.
    expect(
      pickAfterReport(IDLE_PICK, { action: "replay-status", outcome: "refused", reason: "edited" }),
    ).toEqual(IDLE_PICK);
  });

  test("a load whose scenario did not arrive goes back to the list", async () => {
    const { picker, report } = mount(true, []);
    await picker.choose("todo");
    report({ action: "restarted", crashed: false });
    flush();
    expect(picker.pick()).toMatchObject({ kind: "loading" });
    report({ action: "replay-status", outcome: "failed", message: "fetch failed" });
    flush();
    expect(picker.pick()).toEqual(IDLE_PICK);
    expect(picker.busy()).toBe(false);
    expect(
      pickAfterReport(
        { kind: "confirm", replay: "todo" },
        {
          action: "replay-status",
          outcome: "failed",
          message: "m",
        },
      ),
    ).toEqual({ kind: "confirm", replay: "todo" });
  });

  test("an edited project asks; Download backup loads with a backup, after a running turn's ask", async () => {
    const { picker, loads } = mount(false, [{ kind: "confirm-runs", runs: "unknown" }]);
    await picker.choose("todo");
    expect(picker.pick()).toEqual({ kind: "confirm", replay: "todo" });
    expect(loads).toEqual([]);
    picker.replace(true);
    await settled(() => expect(picker.pick()).toMatchObject({ kind: "runs", backup: true }));
    picker.endRuns();
    await settled(() =>
      expect(loads).toEqual([
        ["todo", true, true, false],
        ["todo", true, true, true],
      ]),
    );
  });

  test("Cancel leaves the project as it is", async () => {
    const { picker, loads } = mount(false, []);
    await picker.choose("todo");
    picker.cancel();
    flush();
    expect(picker.pick()).toEqual({ kind: "idle" });
    picker.replace(false);
    expect(loads).toEqual([]);
  });
});

describe("a load in place reaches replay mode once the app is at /", () => {
  function setup(path: string, router: boolean) {
    let listener: ((report: ProjectReport) => void) | undefined;
    let options: unknown;
    const bridge = {
      onReport: (next: (report: ProjectReport) => void, given?: unknown) => {
        listener = next;
        options = given;
        return () => undefined;
      },
    } as unknown as KarstboxBridge;
    const moves: string[] = [];
    const app: ReplayApp = {
      path: () => path,
      navigate: (to) => {
        moves.push(`navigate ${to}`);
        if (router) path = to;
        return router;
      },
      replace: (to) => void moves.push(`replace ${to}`),
    };
    const heard: object[] = [];
    replayLoads(bridge, app)((load) => heard.push(load));
    return { report: (sent: ProjectReport) => listener!(sent), moves, heard, options };
  }
  const LOADED: ProjectReport = { action: "replay-status", outcome: "loaded", replay: "todo" };

  test("at / it passes the load on; elsewhere the app's Router moves first", () => {
    const home = setup("/", false);
    home.report(LOADED);
    expect(home.moves).toEqual([]);
    expect(home.heard).toEqual([LOADED]);
    const routed = setup("/board?x=1", true);
    routed.report(LOADED);
    expect(routed.moves).toEqual(["navigate /"]);
    expect(routed.heard).toEqual([LOADED]);
  });

  test("without a Router that takes it the document goes to /, and the next Helm opens the replay", () => {
    const bare = setup("/board", false);
    bare.report(LOADED);
    expect(bare.moves).toEqual(["navigate /", "replace /"]);
    expect(bare.heard).toEqual([]);
  });

  test("it hears only live reports: those sent before Helm mounted wait for Settings' toasts", () => {
    expect(setup("/", true).options).toEqual({ held: false });
  });

  test("other reports pass nothing on", () => {
    const home = setup("/", true);
    home.report({ action: "replay-status", outcome: "refused", reason: "edited" });
    home.report({ action: "reset-done", loginLost: false, replay: "todo" });
    expect(home.heard).toEqual([]);
  });
});
