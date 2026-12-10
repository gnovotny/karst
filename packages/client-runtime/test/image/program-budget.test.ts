// @vitest-environment jsdom
// #1014: host entries and their microtasks share a ceiling until the browser yields.
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientInterpreterFailure } from "@karst/client-runtime/shared-client-adapter";
import { mountProgramClient } from "@karst/client-runtime/program-client-mount";
import type { MeteredResourcePosture } from "@karst/nf-core";
import { asReleaseImageId } from "@karst/atlas";
import {
  programClientSuccessorFor,
  PROGRAM_CLIENT_LIBRARY_ID,
  PROGRAM_CLIENT_PROFILE,
} from "./fixtures/program-client-successor";

const cleanups: (() => void)[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
});

async function mount(
  body: string,
  resources: Partial<MeteredResourcePosture> = {},
  props: object = {},
) {
  const image = asReleaseImageId(`b3:${"5".repeat(32)}`);
  const program = `import { onCleanup } from "solid-js";
      const moduleCleanup = () => 1;
      export default function Main(props: {
        capture: (fn: (n: number) => Promise<unknown>) => void;
        cleanup: () => void; caught: () => void; tick: () => void;
        pause: () => Promise<unknown>; reenter: (fn: () => void) => void;
      }) {
        onCleanup(() => props.cleanup());
        onCleanup(() => props.cleanup());
        onCleanup(moduleCleanup);
        props.capture(async (limit: number) => {
          try { ${body} } catch (error) { props.caught(); throw error; }
        });
        return <p>ready</p>;
      }`;
  const relaxed = {
    ...PROGRAM_CLIENT_PROFILE,
    invocationResources: { ...PROGRAM_CLIENT_PROFILE.invocationResources, fuel: 200, ...resources },
  };
  const { bytes } = await programClientSuccessorFor({
    app: {},
    programPath: "karst-programs/budget/Main.tsx",
    image,
    program,
    relaxed,
  });
  let callback!: (n: number) => Promise<unknown>;
  const callbacks: (typeof callback)[] = [];
  const failures: ClientInterpreterFailure[] = [];
  const cleanup = vi.fn();
  const caught = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const installation = {};
  const mounted = await mountProgramClient(bytes, {
    image: {
      current: () => ({
        releaseImageId: image,
        installation,
        revealGeneration: 0,
        libraryId: PROGRAM_CLIENT_LIBRARY_ID,
        library: { ...solidWeb, ...solid },
      }),
      resolveExport: () => {
        throw new Error("unexpected import");
      },
      onSuperseded: () => () => {},
      hostDiagnostic: () => undefined,
    },
    container,
    props: {
      capture: (fn: typeof callback) => {
        callback = fn;
        callbacks.push(fn);
      },
      cleanup,
      caught,
      ...props,
    },
    onFailure: (failure) => failures.push(failure),
  });
  if (!mounted.ok) throw new Error(JSON.stringify(mounted.diagnostics));
  cleanups.push(() => mounted.mount.dispose());
  expect(container.textContent).toBe("ready");
  // Start the stimulus in a later host task, separately from mounting.
  vi.advanceTimersByTime(0);
  return {
    run: (n = 1000) => Promise.resolve().then(() => callback(n)),
    failures,
    cleanup,
    caught,
    container,
    callbacks,
    dispose: () => mounted.mount.dispose(),
    exhaustUpdate: async () => {
      const target = await programClientSuccessorFor({
        app: {},
        programPath: "karst-programs/budget/Main.tsx",
        image,
        programRevisionId: `mpr1_b3:${"b".repeat(32)}`,
        relaxed,
        program: program
          .replace("const moduleCleanup = () => 1;", "const moduleCleanup = () => 2;")
          .replace(
            "return <p>ready</p>;",
            "let n = 0; while (n < 1000) n++; return <p>changed</p>;",
          ),
      });
      return mounted.mount.update(target.bytes);
    },
  };
}

const AWAIT_LOOP = "let n = 0; while (n < limit) { await null; n++; } return n;";
const THEN_LOOP = `let n = 0;
  function step() { return Promise.resolve().then(() => { n++; if (n < limit) return step(); return n; }); }
  return step();`;

describe("Program client cumulative host ceilings", () => {
  it.each([
    ["await", AWAIT_LOOP],
    ["then", THEN_LOOP],
  ])("aborts a bounded over-budget %s chain", async (_kind, body) => {
    const view = await mount(body);
    await expect(view.run()).rejects.toMatchObject({ code: "KST_FUEL_EXHAUSTED" });
    expect(view.caught).not.toHaveBeenCalled();
    expect(view.failures).toHaveLength(1);
    expect(view.failures[0]).toMatchObject({
      diagnostic: { code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED", reason: "aborted" },
      cause: { code: "KST_FUEL_EXHAUSTED" },
    });
    expect(view.cleanup).toHaveBeenCalledTimes(2);
    expect(view.container.textContent).toBe("");
  });

  it("also bounds callbacks retained and deferred by a host library", async () => {
    const view = await mount(
      `let n = 0;
      return await new Promise((resolve) => {
        function step() { n++; if (n < limit) props.reenter(step); else resolve(n); }
        props.reenter(step);
      });`,
      {},
      {
        reenter: (fn: () => void) => {
          Promise.resolve()
            .then(fn)
            .catch(() => {});
        },
      },
    );
    // The host intentionally consumes callback refusals: the instance must still stop.
    void view.run();
    for (let n = 0; n < 100; n++) await Promise.resolve();
    expect(view.failures).toHaveLength(1);
    expect(view.failures[0]!.cause).toMatchObject({ code: "KST_FUEL_EXHAUSTED" });
    expect(view.cleanup).toHaveBeenCalledTimes(2);
  });

  it("allows ordinary async handlers on independent later host tasks", async () => {
    const view = await mount(AWAIT_LOOP);
    for (let event = 0; event < 20; event++) {
      await expect(view.run(5)).resolves.toBe(5);
      vi.advanceTimersByTime(0);
    }
    expect(view.failures).toEqual([]);
    expect(view.container.textContent).toBe("ready");
  });

  it("replenishes through real host tasks without an instance lifetime quota", async () => {
    const view = await mount(AWAIT_LOOP);
    vi.useRealTimers();
    for (let event = 0; event < 5; event++) {
      await expect(view.run(5)).resolves.toBe(5);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(view.failures).toEqual([]);
  });

  it("can restore the running view after an update exhausts its budget", async () => {
    const view = await mount(AWAIT_LOOP);
    expect(await view.exhaustUpdate()).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_CLIENT_UPDATE_FAILED",
          repair: { params: { causeCode: "KST_FUEL_EXHAUSTED" } },
        },
      ],
    });
    expect(view.container.textContent).toBe("ready");
    expect(view.failures).toEqual([]);
    expect(view.cleanup).toHaveBeenCalledTimes(4);
    expect(view.callbacks).toHaveLength(3);
    expect(() => view.callbacks[1]!(5)).toThrow(
      expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID" }),
    );
    vi.advanceTimersByTime(0);
    await expect(view.run(5)).resolves.toBe(5);
  });

  it("keeps the ceiling separate for each instance", async () => {
    const bad = await mount(AWAIT_LOOP);
    const good = await mount(AWAIT_LOOP);
    await expect(bad.run()).rejects.toMatchObject({ code: "KST_FUEL_EXHAUSTED" });
    await expect(good.run(5)).resolves.toBe(5);
    expect(good.failures).toEqual([]);
  });

  it("shares allocation accounting across awaits", async () => {
    const view = await mount(
      "let n = 0; while (n < limit) { await null; const row = [1, 2, 3, 4]; n++; } return n;",
      {
        fuel: 100_000,
        allocation: 50,
      },
    );
    await expect(view.run()).rejects.toMatchObject({
      code: "KST_PROGRAM_CLIENT_RESOURCES_EXHAUSTED",
      repair: { params: { reason: "allocation-exhausted" } },
    });
    expect(view.caught).not.toHaveBeenCalled();
  });

  it("shares execution time across awaits without counting nested entries twice", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const view = await mount(
      "let n = 0; while (n < limit) { await null; props.reenter(() => props.tick()); n++; } return n;",
      {
        fuel: 100_000,
        deadlineMs: 5,
      },
      {
        tick: () => {
          now++;
        },
        reenter: (fn: () => void) => fn(),
      },
    );
    await expect(view.run(4)).resolves.toBe(4);
    await expect(view.run(4)).rejects.toMatchObject({
      code: "KST_PROGRAM_CLIENT_RESOURCES_EXHAUSTED",
      repair: { params: { reason: "deadline-exceeded" } },
    });
  });

  it("does not charge suspended time and refuses a continuation after disposal", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    let resume!: () => void;
    const pause = () =>
      new Promise<void>((resolve) => {
        resume = resolve;
      });
    const view = await mount("await props.pause(); return 7;", { deadlineMs: 5 }, { pause });
    const first = view.run();
    await Promise.resolve();
    now += 10_000;
    resume();
    await expect(first).resolves.toBe(7);
    const second = view.run();
    await Promise.resolve();
    view.dispose();
    resume();
    await expect(second).rejects.toMatchObject({ code: "KST_INTERPRETER_EVALUATION_INVALID" });
    expect(vi.getTimerCount()).toBe(0);
  });
});
