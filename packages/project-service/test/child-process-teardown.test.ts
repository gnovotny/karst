// Teardown sequences of the host child and the PGlite worker, driven through a fake launcher and a
// fake identity provider on a virtual clock: which signal goes where, in which order, after which
// wait, and when the stop gives up.
import { Writable } from "node:stream";

import type {
  LaunchedProcess,
  ProcessExitState,
  ProcessIdentity,
  ProcessIdentityRecord,
  ProcessLauncher,
} from "@karst/os";
import { describe, expect, it } from "vitest";

import {
  stopExactHostProcess,
  type LocalProcessLaunchOwnerV1,
} from "../src/local-process-lifecycle.js";
import { terminatePgliteWorker } from "../src/pglite-infrastructure.js";
import type { PGliteWorkerLaunchOwnerV1 } from "../src/pglite-worker.js";

const PID = 4242;
const IDENTITY: ProcessIdentityRecord = Object.freeze({
  processId: PID,
  startTime: "1234",
  executable: Object.freeze({
    path: "node",
    identity: Object.freeze({ dev: 1, ino: 2, mode: 0o100000 }),
  }),
});

type Death = "SIGTERM" | "SIGKILL" | "lifeline" | "never";

/**
 * One process seen three ways: through `ProcessIdentity.of`, through `ProcessLauncher.signal`
 * (a recovered process), and through a held `LaunchedProcess` with its lifeline and
 * activation-command channels.
 */
function world(options: {
  readonly dies: Death;
  readonly diesAt?: number;
  readonly exists?: boolean;
  readonly identityGoneAt?: number;
}) {
  let clock = 0;
  let alive = options.exists ?? true;
  const events: string[] = [];
  let resolveExit: (state: ProcessExitState) => void = () => undefined;
  let state: ProcessExitState | undefined;
  const exit = new Promise<ProcessExitState>((resolve) => {
    resolveExit = resolve;
  });
  const die = (next: ProcessExitState): void => {
    alive = false;
    state ??= Object.freeze(next);
    resolveExit(state);
  };
  const running = (): boolean => {
    if (options.diesAt !== undefined && clock >= options.diesAt && alive)
      die({ code: 0, signal: null });
    return alive;
  };
  const channel = (name: string, onEnd: () => void) =>
    new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
      final(callback) {
        events.push(`${name}-end@${clock}`);
        onEnd();
        callback();
      },
    });
  const launcher: ProcessLauncher = {
    launch: () => {
      throw new Error("teardown never launches");
    },
    signal(processId, signal) {
      expect(processId).toBe(PID);
      if (!running()) return false;
      events.push(`${signal}@${clock}`);
      if (options.dies === signal) die({ code: null, signal });
      return true;
    },
  };
  const child: LaunchedProcess = {
    processId: PID,
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    writable: () => {
      throw new TypeError("unused");
    },
    readable: () => {
      throw new TypeError("unused");
    },
    exitState: () => {
      running();
      return state;
    },
    exit,
    kill(signal) {
      if (!running()) return false;
      events.push(`handle:${signal}@${clock}`);
      if (options.dies === signal) die({ code: null, signal });
      return true;
    },
    terminate: async () => {
      throw new Error("teardown sequences do not use terminate");
    },
  };
  const processIdentity: ProcessIdentity = {
    self: () => null,
    of: async (processId) =>
      processId === PID &&
      running() &&
      (options.identityGoneAt === undefined || clock < options.identityGoneAt)
        ? IDENTITY
        : null,
    startTime: async () => null,
    commandLine: async () => null,
  };
  return {
    events,
    child,
    lifeline: channel("lifeline", () => {
      if (options.dies === "lifeline") die({ code: 0, signal: null });
    }),
    activationCommand: channel("activation", () => undefined),
    dependencies: {
      processLauncher: launcher,
      processIdentity,
      now: () => clock,
      sleep: async (milliseconds: number) => {
        clock += milliseconds;
      },
    },
  };
}

const PGLITE_OWNER: PGliteWorkerLaunchOwnerV1 = Object.freeze({
  revision: 1,
  kind: "pglite-worker-launch-owner",
  binding: Object.freeze({
    revision: 1,
    projectInstanceId: "local-app:teardown",
    incarnation: "1",
    token: "1".repeat(32),
    manifestDigest: `b3:${"2".repeat(32)}`,
  }),
  ...IDENTITY,
}) as PGliteWorkerLaunchOwnerV1;

const HOST_OWNER: LocalProcessLaunchOwnerV1 = Object.freeze({
  revision: 1,
  token: "3".repeat(32),
  manifestDigest: `b3:${"4".repeat(32)}`,
  versionId: "v1",
  generation: 1,
  ...IDENTITY,
});

describe("PGlite worker teardown", () => {
  it("recovered worker: SIGTERM, then the identity is gone", async () => {
    const fake = world({ dies: "SIGTERM" });
    await terminatePgliteWorker(PGLITE_OWNER, undefined, fake.dependencies);
    expect(fake.events).toEqual(["SIGTERM@0"]);
  });

  it("recovered worker: SIGTERM, 5 s of polling, SIGKILL, then the identity is gone", async () => {
    const fake = world({ dies: "SIGKILL" });
    await terminatePgliteWorker(PGLITE_OWNER, undefined, fake.dependencies);
    expect(fake.events).toEqual(["SIGTERM@0", "SIGKILL@5000"]);
  });

  it("recovered worker that survives SIGKILL for 2 s fails the stop", async () => {
    const fake = world({ dies: "never" });
    await expect(terminatePgliteWorker(PGLITE_OWNER, undefined, fake.dependencies)).rejects.toThrow(
      "PGlite worker did not terminate",
    );
    expect(fake.events).toEqual(["SIGTERM@0", "SIGKILL@5000"]);
  });

  it("held worker without an owner that exits on its lifeline is not signalled", async () => {
    const fake = world({ dies: "lifeline" });
    await terminatePgliteWorker(
      null,
      { child: fake.child, lifeline: fake.lifeline },
      fake.dependencies,
    );
    expect(fake.events).toEqual(["lifeline-end@0"]);
  });

  describe.each([
    { label: "with a published owner", owner: PGLITE_OWNER, grace: 5_000 },
    { label: "without a published owner", owner: null, grace: 2_000 },
  ])("held worker $label", ({ owner, grace }) => {
    it("waits for exit even when its process identity has disappeared", async () => {
      const fake = world({ dies: "never", identityGoneAt: 0, diesAt: 100 });
      await terminatePgliteWorker(
        owner,
        { child: fake.child, lifeline: fake.lifeline },
        fake.dependencies,
      );
      expect(fake.dependencies.now()).toBe(100);
      expect(fake.child.exitState()).toEqual({ code: 0, signal: null });
      expect(fake.events).toEqual(["lifeline-end@0"]);
    });

    it("waits for exit after sending SIGKILL", async () => {
      const fake = world({ dies: "never", identityGoneAt: grace, diesAt: grace + 100 });
      await terminatePgliteWorker(
        owner,
        { child: fake.child, lifeline: fake.lifeline },
        fake.dependencies,
      );
      expect(fake.dependencies.now()).toBe(grace + 100);
      expect(fake.child.exitState()).toEqual({ code: 0, signal: null });
      expect(fake.events).toEqual(["lifeline-end@0", `handle:SIGKILL@${grace}`]);
    });

    it("fails the stop if exit is still unconfirmed two seconds after SIGKILL", async () => {
      const fake = world({ dies: "never", identityGoneAt: 0 });
      await expect(
        terminatePgliteWorker(
          owner,
          { child: fake.child, lifeline: fake.lifeline },
          fake.dependencies,
        ),
      ).rejects.toThrow("PGlite worker did not terminate");
      expect(fake.dependencies.now()).toBe(grace + 2_000);
      expect(fake.events).toEqual(["lifeline-end@0", `handle:SIGKILL@${grace}`]);
    });
  });

  it("a recovered worker that vanished before SIGTERM fails with ESRCH, as process.kill did", async () => {
    const fake = world({ dies: "SIGTERM", exists: false });
    await expect(
      terminatePgliteWorker(PGLITE_OWNER, undefined, fake.dependencies),
    ).rejects.toMatchObject({ code: "ESRCH", syscall: "kill" });
  });
});

describe("host child exact stop", () => {
  const live = (fake: ReturnType<typeof world>) => ({
    child: fake.child,
    lifeline: fake.lifeline,
    activationCommand: fake.activationCommand,
  });

  it("held child: ends activation command and lifeline, and is gone without a signal", async () => {
    const fake = world({ dies: "lifeline" });
    await stopExactHostProcess(
      { pid: PID, owner: HOST_OWNER, exact: true, live: live(fake) },
      fake.dependencies,
    );
    expect(fake.events).toEqual(["activation-end@0", "lifeline-end@0"]);
  });

  it("held child that ignores its lifeline: 2 s of polling, then SIGKILL on the handle", async () => {
    const fake = world({ dies: "SIGKILL" });
    await stopExactHostProcess(
      { pid: PID, owner: HOST_OWNER, exact: true, live: live(fake) },
      fake.dependencies,
    );
    expect(fake.events).toEqual(["activation-end@0", "lifeline-end@0", "handle:SIGKILL@2000"]);
  });

  it("held child that survives SIGKILL for 2 s fails the stop", async () => {
    const fake = world({ dies: "never" });
    await expect(
      stopExactHostProcess(
        { pid: PID, owner: HOST_OWNER, exact: true, live: live(fake) },
        fake.dependencies,
      ),
    ).rejects.toThrow("recovered local process did not terminate through its parent lifeline");
    expect(fake.events).toEqual(["activation-end@0", "lifeline-end@0", "handle:SIGKILL@2000"]);
  });

  it("recovered exact child is never signalled: it must leave within 2 s", async () => {
    const leaves = world({ dies: "never", diesAt: 100 });
    await stopExactHostProcess({ pid: PID, owner: HOST_OWNER, exact: true }, leaves.dependencies);
    expect(leaves.events).toEqual([]);
    const stays = world({ dies: "never" });
    await expect(
      stopExactHostProcess({ pid: PID, owner: HOST_OWNER, exact: true }, stays.dependencies),
    ).rejects.toThrow("recovered local process did not terminate through its parent lifeline");
    expect(stays.events).toEqual([]);
  });

  it("an unproved live identity is refused without a signal", async () => {
    const fake = world({ dies: "SIGTERM" });
    await expect(
      stopExactHostProcess({ pid: PID, owner: null, exact: false }, fake.dependencies),
    ).rejects.toThrow("refusing an unproved or substituted process identity");
    expect(fake.events).toEqual([]);
  });
});
