import { afterEach, describe, expect, it, vi } from "vitest";
import { createCpuProfileCollector } from "../scripts/cpu-profile-collector.mjs";

type Command = { id: number; method: string; sessionId?: string; params: Record<string, unknown> };
const sample = { nodes: [], startTime: 0, endTime: 1, samples: [], timeDeltas: [] };

/** Drives the extracted collector's actual flat-session JSON transport, without Chrome/CPU work. */
function protocol(
  handler: (command: Command) => { error?: { message: string }; result?: unknown } | undefined,
) {
  const commands: Command[] = [];
  let socket: Socket;
  class Socket {
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    constructor() {
      socket = this;
      queueMicrotask(() => this.onopen?.());
    }
    send(data: string) {
      const command: Command = JSON.parse(data);
      commands.push(command);
      const response = handler(command);
      if (response !== undefined) reply(command, response);
    }
    close() {}
  }
  const emit = (message: object) => socket.onmessage?.({ data: JSON.stringify(message) });
  const reply = (command: Command, value: { error?: { message: string }; result?: unknown }) =>
    queueMicrotask(() => emit({ id: command.id, ...value }));
  vi.stubGlobal("fetch", async () => ({
    json: async () => ({ webSocketDebuggerUrl: "ws://collector-fixture" }),
  }));
  vi.stubGlobal("WebSocket", Socket);
  const attach = (sessionId: string, targetId: string, type: string) =>
    emit({
      method: "Target.attachedToTarget",
      params: {
        sessionId,
        targetInfo: { targetId, type, url: "about:blank" },
        waitingForDebugger: true,
      },
    });
  return { commands, reply, attach, emit };
}

afterEach(() => vi.unstubAllGlobals());

describe("flat-session CPU collector lifecycle", () => {
  it("drains a late worker start and resumes it before stopping, excluding arrivals after end", async () => {
    let held: Command | undefined;
    const fixture = protocol((command) => {
      if (command.method === "Profiler.start" && command.sessionId === "late") {
        held = command;
        return undefined;
      }
      return { result: command.method === "Profiler.stop" ? { profile: sample } : {} };
    });
    const collector = await createCpuProfileCollector({
      port: 1,
      samplingIntervalUs: 1_000,
      profilePages: false,
    });
    try {
      await collector.begin();
      fixture.attach("late", "late-target", "worker");
      await vi.waitFor(() => expect(held).toBeDefined());
      let ended = false;
      const pending = collector.end().then((rows) => {
        ended = true;
        return rows;
      });
      await Promise.resolve();
      expect(ended).toBe(false);
      fixture.attach("outside", "outside-target", "worker");
      fixture.reply(held!, { result: {} });
      const rows = await pending;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.worker).toMatchObject({ sessionId: "late", targetId: "late-target" });
      expect(rows[0]?.profile).toEqual(sample);
      const methods = fixture.commands
        .filter((command) => command.sessionId === "late")
        .map((command) => command.method);
      expect(methods.indexOf("Runtime.runIfWaitingForDebugger")).toBeLessThan(
        methods.indexOf("Profiler.stop"),
      );
      expect(methods.filter((method) => method === "Profiler.stop")).toHaveLength(1);
      expect(
        fixture.commands.some(
          (command) => command.sessionId === "outside" && command.method === "Profiler.enable",
        ),
      ).toBe(false);
      expect(rows[0]?.worker.startRequestedWallMs).toBeTypeOf("number");
      expect(rows[0]?.worker.resumedWallMs).toBeTypeOf("number");
    } finally {
      collector.close();
    }
  });

  it("retains a refused worker start and still releases the paused target", async () => {
    const fixture = protocol((command) =>
      command.method === "Profiler.enable"
        ? { error: { message: "test start refusal" } }
        : { result: {} },
    );
    const collector = await createCpuProfileCollector({
      port: 1,
      samplingIntervalUs: 1_000,
      profilePages: false,
    });
    try {
      await collector.begin();
      fixture.attach("refused", "refused-target", "service_worker");
      const rows = await collector.end();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.worker).toMatchObject({
        sessionId: "refused",
        targetId: "refused-target",
        startError: "Error: test start refusal",
      });
      expect(rows[0]?.profile).toBeUndefined();
      expect(
        fixture.commands.filter(
          (command) =>
            command.sessionId === "refused" && command.method === "Runtime.runIfWaitingForDebugger",
        ),
      ).toHaveLength(1);
      expect(fixture.commands.some((command) => command.method === "Profiler.stop")).toBe(false);
    } finally {
      collector.close();
    }
  });

  it("binds the page attachment barrier to its target and handles duplicate then detached sessions", async () => {
    const fixture = protocol((command) => ({
      result: command.method === "Profiler.stop" ? { profile: sample } : {},
    }));
    const collector = await createCpuProfileCollector({
      port: 1,
      samplingIntervalUs: 1_000,
      profilePages: true,
    });
    try {
      let attached = false;
      const barrier = collector.waitForPageTarget("selected").then(() => {
        attached = true;
      });
      fixture.attach("unrelated", "other", "page");
      await Promise.resolve();
      expect(attached).toBe(false);
      fixture.attach("selected-first", "selected", "page");
      await barrier;
      await collector.begin();
      fixture.attach("duplicate", "selected", "page");
      fixture.emit({
        method: "Target.detachedFromTarget",
        params: { sessionId: "selected-first" },
      });
      fixture.attach("reattached", "selected", "page");
      await collector.end();
      const rows = collector.pageProfiles();
      expect(rows.find((row) => row.target.sessionId === "duplicate")?.target).toMatchObject({
        duplicateOfSessionId: "selected-first",
      });
      expect(
        rows.find((row) => row.target.sessionId === "selected-first")?.target.detachedWallMs,
      ).toBeTypeOf("number");
      expect(rows.find((row) => row.target.sessionId === "reattached")?.profile).toEqual(sample);
      expect(
        fixture.commands.filter(
          (command) => command.sessionId === "duplicate" && command.method === "Profiler.start",
        ),
      ).toHaveLength(0);
      expect(
        fixture.commands.filter(
          (command) => command.sessionId === "reattached" && command.method === "Profiler.stop",
        ),
      ).toHaveLength(1);
    } finally {
      collector.close();
    }
  });
});
