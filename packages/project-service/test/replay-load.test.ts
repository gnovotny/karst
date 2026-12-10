import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProjectConversationsV1 } from "@karst/helm/project-protocol";
import { parseReplayLoadReplyV1, type ReplayLoadRefusalReasonV1 } from "@karst/chat/replay";
import { afterEach, describe, expect, it } from "vitest";

import type { ReplayFile } from "../src/replay-responses.js";
import {
  createProjectReplayLoad,
  environmentHoldsRestartOnlyName,
  type ProjectReplayLoadPortsV1,
  type ReplayLoadConversationsV1,
  type ReplayResetPortV1,
} from "../src/replay-load.js";
import { createReplayReset, type ReplayResetDependenciesV1 } from "../src/replay-reset.js";
import { createProjectReplaySlot } from "../src/replay-route.js";
import { createServingExclusion } from "../src/serving-exclusion.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const file = (prompt: string): ReplayFile => ({
  scenario: { start: { starter: "empty" }, turns: [{ prompt, messages: [{ text: "done" }] }] },
  options: {},
});

/**
 * A load over fakes that record each step, and a real slot. `state` is what the checks read;
 * `fail` makes a step after the checks fail.
 */
async function harness(
  state: {
    conversations?: "program" | "busy";
    authoring?: "busy" | "draft" | "confirmation-held" | "configuration";
    /** What the authoring check reads once the replay's own turn ended. */
    authoringAfterTurn?: "busy" | "draft" | "confirmation-held" | "configuration";
    accounts?: boolean;
    envRestartOnly?: boolean;
    appDatabase?: boolean;
    envKeys?: number;
    projectConversations?: ProjectConversationsV1;
    turnEnds?: boolean;
    fail?: "conversations" | "env" | "database" | "restore" | "throw-restore" | "serve";
    restored?: "accepted" | "unchanged";
    databaseKind?: "sqlite" | "pglite";
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "karst-replay-load-"));
  // A stopped replay's log row lands after its stop: let it before the directory goes.
  cleanups.push(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, ".karst/logs"), { recursive: true });
  const slot = createProjectReplaySlot(root, undefined);
  cleanups.push(() => slot.close());
  const steps: string[] = [];
  let turnEnded = false;
  const helm: ReplayLoadConversationsV1 = {
    async replayLoadRefusal(replay) {
      steps.push(`check conversations ${replay}`);
      return state.conversations;
    },
    async endReplayTurn(replay) {
      steps.push(`end ${replay}`);
      turnEnded = true;
      return state.turnEnds ?? true;
    },
    async deleteConversations() {
      steps.push("delete conversations");
      return state.fail === "conversations" ? "a chat is at work" : undefined;
    },
  };
  const reset: ReplayResetPortV1 = {
    async check() {
      steps.push("check authoring");
      return (turnEnded ? state.authoringAfterTurn : undefined) ?? state.authoring ?? null;
    },
    async emptyEnvironment() {
      steps.push("empty env");
      return state.fail === "env" ? "the save failed" : null;
    },
    async emptyDatabase() {
      steps.push("empty database");
      return state.fail === "database" ? "the store did not stop" : null;
    },
    async serveLatest() {
      steps.push("serve latest");
      return state.fail === "serve" ? "the launch failed" : null;
    },
    async restoreOpening() {
      steps.push("restore");
      if (state.fail === "throw-restore") throw new Error("history closed");
      return state.fail === "restore"
        ? { failed: "KST_X: refused" }
        : { outcome: state.restored ?? "accepted" };
    },
  };
  const exclusion = createServingExclusion();
  const ports: ProjectReplayLoadPortsV1 = {
    slot,
    exclusion,
    status: async () => ({
      appDatabase: state.appDatabase ?? false,
      envKeys: state.envKeys ?? 0,
      conversations: state.projectConversations ?? "replay",
    }),
    databaseKind: state.databaseKind ?? "sqlite",
    envRestartOnly: async () => state.envRestartOnly ?? false,
    accounts: async () => state.accounts ?? false,
    conversations: () => helm,
    reset: () => reset,
    turnEndMs: 200,
  };
  return { slot, steps, exclusion, load: createProjectReplayLoad(ports) };
}

describe("an in-place replay load", () => {
  it("checks, stops the served replay, ends its turn, deletes, empties, restores and serves the file, in that order", async () => {
    const h = await harness();
    await h.slot.load(file("first"));
    const first = h.slot.current()!;
    // The served replay's own chat: Pi asked it for turn 1.
    await first.respond(
      new Request("http://127.0.0.1/responses", {
        method: "POST",
        headers: { "x-client-request-id": "c1" },
        body: JSON.stringify({
          model: "x",
          stream: true,
          input: [{ role: "user", content: [{ type: "input_text", text: "first" }] }],
        }),
      }),
    );
    expect(first.view().state.conversation).toBe("c1");
    const reply = await h.load({ file: file("second"), confirmed: false });
    expect(parseReplayLoadReplyV1(reply)).toEqual({ revision: 1, outcome: "loaded" });
    expect(h.steps).toEqual([
      "check conversations c1",
      "check authoring",
      "end c1",
      "check authoring",
      "delete conversations",
      "empty env",
      "restore",
    ]);
    expect(first.view().state.stopped).toBe(true);
    const now = h.slot.current()!;
    expect(now).not.toBe(first);
    expect(now.view().prompts).toEqual(["second"]);
    expect(now.view().loadId).not.toBe(first.view().loadId);
  });

  it("loads with no replay served, ending no turn; a restore that changed nothing is success", async () => {
    const h = await harness({ restored: "unchanged", projectConversations: "none" });
    expect(await h.load({ file: file("p"), confirmed: false })).toEqual({
      revision: 1,
      outcome: "loaded",
    });
    expect(h.steps).toEqual([
      "check conversations null",
      "check authoring",
      "delete conversations",
      "empty env",
      "restore",
    ]);
    expect(h.slot.current()!.view().prompts).toEqual(["p"]);
  });

  const refusals: [ReplayLoadRefusalReasonV1, Parameters<typeof harness>[0]][] = [
    ["program", { conversations: "program" }],
    ["busy", { conversations: "busy" }],
    ["busy", { authoring: "busy" }],
    ["draft", { authoring: "draft" }],
    ["confirmation-held", { authoring: "confirmation-held" }],
    ["configuration", { authoring: "configuration" }],
    ["accounts", { accounts: true }],
    ["env-restart", { envRestartOnly: true }],
    ["database-kind", { appDatabase: true, databaseKind: "pglite" }],
    ["edited", { envKeys: 1 }],
    ["edited", { projectConversations: "other" }],
  ];
  for (const [reason, state] of refusals)
    it(`refuses ${reason} (${JSON.stringify(state)}) before changing anything, the served replay unstopped`, async () => {
      const h = await harness(state);
      await h.slot.load(file("first"));
      const served = h.slot.current()!;
      const reply = parseReplayLoadReplyV1(
        await h.load({ file: file("second"), confirmed: false }),
      );
      expect(reply).toMatchObject({
        revision: 1,
        outcome: "refused",
        code: "KST_REPLAY_IN_PLACE_REFUSED",
        reason,
      });
      expect(h.steps.filter((step) => !step.startsWith("check "))).toEqual([]);
      expect(h.slot.current()).toBe(served);
      expect(served.view().state.stopped).toBe(false);
    });

  for (const state of [
    { envKeys: 1, appDatabase: true, databaseKind: "pglite" as const },
    { envKeys: 1, envRestartOnly: true },
    { envKeys: 1, accounts: true },
    { projectConversations: "other" as const, conversations: "busy" as const },
    { projectConversations: "other" as const, authoring: "draft" as const },
    { projectConversations: "other" as const, authoring: "busy" as const },
  ])
    it(`refuses edited first when unconfirmed (${JSON.stringify(state)}), so the page asks before a reboot`, async () => {
      const h = await harness(state);
      expect(await h.load({ file: file("p"), confirmed: false })).toMatchObject({
        outcome: "refused",
        reason: "edited",
      });
      expect(h.steps).toEqual([]);
    });

  it("a confirmed pick passes a project more than replays touched, and only that check", async () => {
    for (const state of [{ envKeys: 2 }, { projectConversations: "other" as const }]) {
      const h = await harness(state);
      expect((await h.load({ file: file("p"), confirmed: true })).outcome).toBe("loaded");
    }
    const h = await harness({ envKeys: 2, appDatabase: true, databaseKind: "pglite" });
    expect(await h.load({ file: file("p"), confirmed: true })).toMatchObject({
      reason: "database-kind",
    });
  });

  it("refuses busy when the replay's own turn does not end in time, with the replay stopped and nothing deleted", async () => {
    const h = await harness({ turnEnds: false });
    await h.slot.load(file("first"));
    const served = h.slot.current()!;
    await served.respond(
      new Request("http://127.0.0.1/responses", {
        method: "POST",
        headers: { "x-client-request-id": "c1" },
        body: JSON.stringify({
          model: "x",
          stream: true,
          input: [{ role: "user", content: [{ type: "input_text", text: "first" }] }],
        }),
      }),
    );
    expect(await h.load({ file: file("second"), confirmed: false })).toMatchObject({
      outcome: "refused",
      reason: "busy",
    });
    expect(h.steps.at(-1)).toBe("end c1");
    expect(served.view().state.stopped).toBe(true);
    expect(h.slot.current()).toBe(served);
  });

  for (const reason of ["confirmation-held", "busy"] as const)
    it(`checks authoring again once the replay's turn ended, refusing ${reason} with nothing deleted`, async () => {
      const h = await harness({ authoringAfterTurn: reason });
      await h.slot.load(file("first"));
      const served = h.slot.current()!;
      await served.respond(
        new Request("http://127.0.0.1/responses", {
          method: "POST",
          headers: { "x-client-request-id": "c1" },
          body: JSON.stringify({
            model: "x",
            stream: true,
            input: [{ role: "user", content: [{ type: "input_text", text: "first" }] }],
          }),
        }),
      );
      expect(await h.load({ file: file("second"), confirmed: false })).toMatchObject({
        outcome: "refused",
        reason,
      });
      expect(h.steps).toEqual([
        "check conversations c1",
        "check authoring",
        "end c1",
        "check authoring",
      ]);
      expect(served.view().state.stopped).toBe(true);
      expect(h.slot.current()).toBe(served);
    });

  it("empties a retained SQLite database after `.env` and before the restore", async () => {
    const h = await harness({ appDatabase: true });
    expect((await h.load({ file: file("p"), confirmed: false })).outcome).toBe("loaded");
    expect(h.steps).toEqual([
      "check conversations null",
      "check authoring",
      "delete conversations",
      "empty env",
      "empty database",
      "restore",
    ]);
  });

  it("serves latest again when the restore after an emptying changed nothing, and only then", async () => {
    const emptied = await harness({ appDatabase: true, restored: "unchanged" });
    expect((await emptied.load({ file: file("p"), confirmed: false })).outcome).toBe("loaded");
    expect(emptied.steps.slice(-3)).toEqual(["empty database", "restore", "serve latest"]);
    const untouched = await harness({ restored: "unchanged" });
    expect((await untouched.load({ file: file("p"), confirmed: false })).outcome).toBe("loaded");
    expect(untouched.steps.at(-1)).toBe("restore");
  });

  for (const [fail, step, last] of [
    ["conversations", "conversations", "delete conversations"],
    ["env", "env", "empty env"],
    ["database", "database", "empty database"],
    ["restore", "restore", "restore"],
    ["throw-restore", "restore", "restore"],
    ["serve", "restore", "serve latest"],
  ] as const)
    it(`answers failed at step ${step} when ${fail} fails, running no later step`, async () => {
      const h = await harness({
        fail,
        ...(fail === "database" || fail === "serve" ? { appDatabase: true } : {}),
        ...(fail === "serve" ? { restored: "unchanged" as const } : {}),
      });
      const reply = parseReplayLoadReplyV1(await h.load({ file: file("p"), confirmed: false }));
      expect(reply).toMatchObject({
        revision: 1,
        outcome: "failed",
        code: "KST_REPLAY_IN_PLACE_FAILED",
        step,
      });
      expect(h.steps.at(-1)).toBe(last);
      expect(h.slot.current()).toBeUndefined();
    });

  it("answers failed at step replay when the file fails its check", async () => {
    const h = await harness();
    const bad = { ...file("p"), options: { until: "t9.s9" } };
    expect(await h.load({ file: bad, confirmed: false })).toMatchObject({
      outcome: "failed",
      step: "replay",
      message: expect.stringContaining("t9.s9"),
    });
  });

  it("refuses edited when a mutation outlasts the bound and more than replays touched the project", async () => {
    const h = await harness({ projectConversations: "other" });
    let finish!: () => void;
    const mutation = h.exclusion.shared(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    expect(await h.load({ file: file("p"), confirmed: false })).toMatchObject({
      outcome: "refused",
      reason: "edited",
    });
    finish();
    await mutation;
  });

  it("waits for a shared mutation in flight, and refuses busy when it outlasts the bound", async () => {
    const h = await harness();
    let finish!: () => void;
    const mutation = h.exclusion.shared(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    expect(await h.load({ file: file("p"), confirmed: false })).toMatchObject({
      outcome: "refused",
      reason: "busy",
    });
    expect(h.steps).toEqual([]);
    const loading = h.load({ file: file("p"), confirmed: false });
    finish();
    await mutation;
    expect((await loading).outcome).toBe("loaded");
  });
});

describe("serving's exclusive section", () => {
  it("holds a shared operation that arrives while an exclusive one runs until it answered", async () => {
    const exclusion = createServingExclusion();
    const order: string[] = [];
    let release!: () => void;
    const exclusive = exclusion.exclusive(async () => {
      order.push("exclusive start");
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      order.push("exclusive end");
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const shared = exclusion.shared(async () => {
      order.push("shared");
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual(["exclusive start"]);
    release();
    await Promise.all([exclusive, shared]);
    expect(order).toEqual(["exclusive start", "exclusive end", "shared"]);
  });

  it("runs exclusive operations one at a time, in call order, past one that throws", async () => {
    const exclusion = createServingExclusion();
    const order: number[] = [];
    const runs = [1, 2, 3].map((at) =>
      exclusion.exclusive(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10 * (4 - at)));
        order.push(at);
        if (at === 1) throw new Error("one");
      }),
    );
    await expect(runs[0]).rejects.toThrow("one");
    await Promise.all(runs.slice(1));
    expect(order).toEqual([1, 2, 3]);
  });
});

describe("the restart-only check", () => {
  it("finds a `.env` name only a restart applies, and none without the file", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-replay-env-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const path = join(root, ".env");
    expect(await environmentHoldsRestartOnlyName(path)).toBe(false);
    await writeFile(path, "API_KEY=x\n");
    expect(await environmentHoldsRestartOnlyName(path)).toBe(false);
    await writeFile(path, "API_KEY=x\nNODE_OPTIONS=--inspect\n");
    expect(await environmentHoldsRestartOnlyName(path)).toBe(true);
  });
});

describe("authoring's reset", () => {
  const status = (names: readonly string[], malformed: readonly unknown[] = []) => ({
    revision: 1 as const,
    outcome: "status" as const,
    digest: `d${names.length}`,
    names,
    values: [],
    missing: [],
    malformed,
  });
  const reset = (overrides: Partial<ReplayResetDependenciesV1> = {}) =>
    createReplayReset({
      deliveryComplete: () => true,
      dirtyDraft: async () => false,
      confirmationHeld: async () => false,
      configurationCurrent: async () => true,
      admissionConfigurations: async () => ({ opening: { ssr: true }, latest: { ssr: true } }),
      secrets: () => undefined,
      resetToOpening: async () => ({ revision: 2, outcome: "served", value: {} }),
      emptyDatabase: undefined,
      serveLatest: async () => undefined,
      ...overrides,
    });

  it("checks a pending delivery, a draft, a held confirmation, then the configuration, changing nothing", async () => {
    expect(await reset().check()).toBeNull();
    // A pending latest delivery's retry could launch the old latest on an emptied catalog.
    expect(
      await reset({ deliveryComplete: () => false, dirtyDraft: async () => true }).check(),
    ).toBe("busy");
    expect(
      await reset({ dirtyDraft: async () => true, confirmationHeld: async () => true }).check(),
    ).toBe("draft");
    expect(
      await reset({
        confirmationHeld: async () => true,
        configurationCurrent: async () => false,
      }).check(),
    ).toBe("confirmation-held");
    expect(await reset({ configurationCurrent: async () => false }).check()).toBe("configuration");
    // Keys in another order are the same configuration; another value is not.
    expect(
      await reset({
        admissionConfigurations: async () => ({
          opening: { a: 1, ssr: true },
          latest: { ssr: true, a: 1 },
        }),
      }).check(),
    ).toBeNull();
    expect(
      await reset({
        admissionConfigurations: async () => ({ opening: { ssr: true }, latest: { ssr: false } }),
      }).check(),
    ).toBe("configuration");
    expect(await reset({ admissionConfigurations: async () => undefined }).check()).toBe(
      "configuration",
    );
  });

  it("empties `.env` in one Secrets save on the status's digest, and saves nothing when it is empty", async () => {
    const runs: unknown[] = [];
    let names: readonly string[] = ["API_KEY", "TOKEN"];
    const secrets = {
      async run(command: { kind: string }) {
        runs.push(command);
        if (command.kind === "set") names = [];
        return status(names) as never;
      },
    };
    const port = reset({ secrets: () => secrets });
    expect(await port.emptyEnvironment()).toBeNull();
    expect(runs).toEqual([
      { kind: "status" },
      {
        kind: "set",
        basis: "d2",
        changes: [
          { name: "API_KEY", remove: true },
          { name: "TOKEN", remove: true },
        ],
      },
    ]);
    expect(await port.emptyEnvironment()).toBeNull();
    expect(runs).toHaveLength(3);
  });

  it("answers why `.env` was not emptied: no Secrets, malformed lines, a refused save, entries left", async () => {
    expect(await reset().emptyEnvironment()).toMatch(/Secrets are not open/u);
    const answering = (run: () => Promise<unknown>) =>
      reset({ secrets: () => ({ run: run as never }) }).emptyEnvironment();
    expect(await answering(async () => status([], [{ line: 2 }]))).toMatch(/not NAME=value/u);
    expect(
      await answering(async () => {
        throw new Error("basis changed");
      }),
    ).toBe("basis changed");
    expect(await answering(async () => status(["KEPT"]))).toBe(".env still holds KEPT");
  });

  it("empties the database and serves latest, answering why either failed", async () => {
    expect(await reset().emptyDatabase()).toBe("the project's app database is not SQLite");
    const ran: string[] = [];
    expect(
      await reset({
        emptyDatabase: async () => {
          ran.push("empty");
        },
      }).emptyDatabase(),
    ).toBeNull();
    expect(ran).toEqual(["empty"]);
    expect(
      await reset({
        emptyDatabase: async () => {
          throw new Error("store stop failed");
        },
      }).emptyDatabase(),
    ).toBe("store stop failed");
    expect(await reset().serveLatest()).toBeNull();
    expect(
      await reset({
        serveLatest: async () => {
          throw new Error("held");
        },
      }).serveLatest(),
    ).toBe("held");
  });

  it("maps the restore: accepted and unchanged pass, a refusal or other outcome fails with its text", async () => {
    const operations: string[] = [];
    const restoring = (result: Awaited<ReturnType<ReplayResetDependenciesV1["resetToOpening"]>>) =>
      reset({
        resetToOpening: async (operationId) => {
          operations.push(operationId);
          return result;
        },
      }).restoreOpening();
    for (const outcome of ["accepted", "unchanged"] as const)
      expect(await restoring({ revision: 2, outcome: "served", value: { outcome } })).toEqual({
        outcome,
      });
    expect(operations[0]).toMatch(/^replay-reset:[0-9a-f-]{36}$/u);
    expect(operations[1]).not.toBe(operations[0]);
    expect(
      await restoring({
        revision: 2,
        outcome: "served",
        value: { outcome: "confirmation-required" },
      }),
    ).toEqual({ failed: "the restore answered confirmation-required" });
    expect(
      await restoring({
        revision: 2,
        outcome: "refused",
        diagnostics: [{ code: "KST_X", message: "no #0" } as never],
      }),
    ).toEqual({ failed: "KST_X: no #0" });
  });
});
