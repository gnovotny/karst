// @vitest-environment jsdom
import { createComponent, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Program,
  installProgramsOperations,
  type ProgramHandle,
  type ProgramOperations,
} from "../../src/image/program";
import {
  installProgramHost,
  type ProgramMountRequest,
  type ProgramMountStatus,
} from "../../src/image/program-host";

vi.mock("../../src/image/program-client-image", () => ({
  installedClientImagePort: { current: () => ({ releaseImageId: `b3:${"c".repeat(32)}` }) },
}));
const A = `mpr1_b3:${"a".repeat(32)}`;
const B = `mpr1_b3:${"b".repeat(32)}`;
const rows: Array<{
  request: ProgramMountRequest;
  shown: string | null;
  status: ProgramMountStatus;
}> = [];
const cleanups: (() => void)[] = [];
installProgramHost({
  mount(request) {
    const row = {
      request,
      shown: A as string | null,
      status: {
        phase: "starting",
        settledHead: B,
        runningRevision: A,
        streaming: false,
        compatibility: "eligible",
        error: null,
        resetSignals: [],
      } as ProgramMountStatus,
    };
    rows.push(row);
    return {
      status: () => row.status,
      programId: () => request.programId ?? "named-program",
      shownSettledHead: () => row.shown,
      subscribe: () => () => {},
      dispose() {},
    };
  },
});
let operations: ProgramOperations;
beforeEach(() => {
  operations = {
    generate: vi.fn(async () => ({ ok: true, programId: "named-program", runId: "run" })),
    status: vi.fn(async () => ({ ok: true })),
    cancel: vi.fn(async () => ({ ok: true })),
    repair: vi.fn(async () => ({ ok: true })),
    save: vi.fn(async () => ({ ok: true })),
    release: vi.fn(async () => ({ ok: true })),
    reset: vi.fn(async () => ({ ok: true, programId: null })),
  };
  installProgramsOperations(operations);
});
const CONVERSATIONS = Symbol.for("karst.conversations.v1");
const slot = globalThis as Record<PropertyKey, unknown>;
afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose();
  rows.length = 0;
  document.body.replaceChildren();
  delete slot[CONVERSATIONS];
});

/** A conversations implementation of `revision` that records `followRun` requests. */
function conversationsImplementation(revision = 3): unknown[] {
  const follows: unknown[] = [];
  slot[CONVERSATIONS] = {
    revision,
    conversations: {
      open: async () => {
        throw new Error("not opened");
      },
      list: async () => [],
    },
    programConversation: () => {
      throw new Error("not read");
    },
    followRun: (request: unknown) => {
      follows.push(request);
      return () => {};
    },
    questionMount: () => {
      throw new TypeError("not issued");
    },
  };
  return follows;
}

async function mounted(props: Parameters<typeof Program>[0]) {
  let handle: ProgramHandle | undefined;
  cleanups.push(
    render(
      () =>
        createComponent(Program, {
          ...props,
          ref: (value) => {
            handle = value;
          },
        }),
      document.body,
    ),
  );
  await vi.waitFor(() => {
    flush();
    expect(rows).toHaveLength(1);
  });
  return handle!;
}

describe("Program mount handle", () => {
  it("a named empty mount shows fallback and generates with its name, stamped site and installed image", async () => {
    const address = {
      container: { kind: "module" as const, modulePath: "src/App.tsx" },
      siteId: "site",
    };
    const handle = await mounted({
      name: "dashboard",
      fallback: "wait",
      __karstProgramSite: address,
    });
    expect(document.body.textContent).toBe("wait");
    await handle.generate("show the sales", { persistence: "ephemeral" });
    expect(operations.generate).toHaveBeenCalledWith({
      prompt: "show the sales",
      name: "dashboard",
      persistence: "ephemeral",
      site: { address, releaseImageId: `b3:${"c".repeat(32)}` },
    });
    expect(rows[0]!.request).toMatchObject({ name: "dashboard" });
  });

  it("id generation continues its program and every operation uses the mount's current binding", async () => {
    const handle = await mounted({ id: "existing-program" });
    await handle.generate("add tags");
    await handle.status();
    await handle.cancel();
    await handle.repair("broken");
    await handle.release();
    await handle.reset();
    expect(operations.generate).toHaveBeenCalledWith({
      prompt: "add tags",
      programId: "existing-program",
    });
    expect(operations.status).toHaveBeenCalledWith({ programId: "existing-program" });
    expect(operations.cancel).toHaveBeenCalledWith({ programId: "existing-program" });
    expect(operations.repair).toHaveBeenCalledWith({
      programId: "existing-program",
      expectedHead: A,
      problem: "broken",
    });
    expect(operations.release).toHaveBeenCalledWith({ programId: "existing-program" });
    expect(operations.reset).toHaveBeenCalledWith({ programId: "existing-program" });
  });

  it("save names displayed A even after another writer settled B, including while a preview runs", async () => {
    const handle = await mounted({ name: "dashboard" });
    const refusal = {
      ok: false,
      code: "KST_PROGRAM_HEAD_CONFLICT",
      diagnostic: { repair: { params: { currentHead: B } } },
    };
    operations.save = vi.fn(async () => refusal);
    await expect(handle.save()).resolves.toEqual(refusal);
    expect(operations.save).toHaveBeenLastCalledWith({
      programId: "named-program",
      expectedHead: A,
    });
    rows[0]!.status = { ...rows[0]!.status, streaming: true, runningRevision: "preview" };
    await handle.save();
    expect(operations.save).toHaveBeenLastCalledWith({
      programId: "named-program",
      expectedHead: A,
    });
    await handle.reset();
    expect(operations.reset).toHaveBeenCalledWith({ name: "dashboard" });
  });

  it("rejects caller-supplied site, expectedHead or addressing in generate options with a TypeError", async () => {
    const address = {
      container: { kind: "module" as const, modulePath: "src/App.tsx" },
      siteId: "site",
    };
    const handle = await mounted({ name: "dashboard" });
    const forged = [
      { site: { address, releaseImageId: `b3:${"c".repeat(32)}` } },
      { expectedHead: A },
      { programId: "other" },
      { persistence: "forever" },
      { onAsk: "later" },
      { onAsk: null },
      { interactive: "yes" },
      { interactive: 1 },
      null,
    ];
    for (const options of forged) {
      await expect(handle.generate("show", options as never)).rejects.toThrow(TypeError);
    }
    expect(operations.generate).not.toHaveBeenCalled();
    await handle.generate("show", { persistence: "durable" });
    expect(operations.generate).toHaveBeenCalledWith({
      prompt: "show",
      name: "dashboard",
      persistence: "durable",
    });
  });

  it("sends interactive: true for onAsk or interactive, and nothing for neither or interactive: false", async () => {
    const follows = conversationsImplementation();
    const handle = await mounted({ name: "dashboard" });
    const onAsk = vi.fn();
    await handle.generate("a", { onAsk });
    await handle.generate("b", { interactive: true });
    await handle.generate("c", { onAsk, interactive: false, persistence: "durable" });
    await handle.generate("d", { interactive: false });
    expect(vi.mocked(operations.generate).mock.calls.map(([request]) => request)).toEqual([
      { prompt: "a", name: "dashboard", interactive: true },
      { prompt: "b", name: "dashboard", interactive: true },
      { prompt: "c", name: "dashboard", persistence: "durable", interactive: true },
      { prompt: "d", name: "dashboard" },
    ]);
    expect(onAsk).not.toHaveBeenCalled();
    // Each interactive run is followed (no owner here: one follow with its onAsk); "d" is not.
    const run = { programId: "named-program", runId: "run" };
    expect(follows).toEqual([{ ...run, onAsk }, run, { ...run, onAsk }]);
  });

  it("onAsk or interactive without the revision-3 conversations implementation refuses KST_CONVERSATION_API_OUTSIDE_BROWSER as data before any request (plan G15)", async () => {
    const handle = await mounted({ name: "dashboard" });
    const refusal = {
      ok: false,
      code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
      reason: "open-conversation-on-client",
      programId: "named-program",
      runId: null,
      run: null,
      diagnostic: {
        code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
        fault: "user",
        repair: { id: "open-conversation-on-client", params: {} },
      },
    };
    await expect(handle.generate("a", { onAsk: () => {} })).resolves.toMatchObject(refusal);
    await expect(handle.generate("b", { interactive: true })).resolves.toMatchObject(refusal);
    // A revision-2 implementation (before classifier questions as forms) is none.
    conversationsImplementation(2);
    await expect(handle.generate("c", { interactive: true })).resolves.toMatchObject(refusal);
    expect(operations.generate).not.toHaveBeenCalled();
    await handle.generate("d", { interactive: false });
    expect(vi.mocked(operations.generate).mock.calls.map(([request]) => request.prompt)).toEqual([
      "d",
    ]);
  });

  it("refuses both and neither addressing before mounting", () => {
    expect(() => Program({})).toThrow(TypeError);
    expect(() => Program({ name: "dashboard", id: "program" })).toThrow(TypeError);
    expect(rows).toEqual([]);
  });

  it("a question mount needs the conversations implementation and excludes addressing props", () => {
    expect(() => Program({ question: {} })).toThrow(
      /needs the page's conversations implementation/,
    );
    conversationsImplementation();
    expect(() => Program({ question: {} })).toThrow(/not issued/);
    for (const extra of [
      { id: "p" },
      { name: "n" },
      { entry: "e" },
      { props: {} },
      { repair: false },
      { ref: () => {} },
    ]) {
      expect(() => Program({ question: {}, ...extra })).toThrow(/question excludes/);
    }
    expect(rows).toEqual([]);
  });
});
