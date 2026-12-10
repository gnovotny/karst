/**
 * The service idle hook: it fires once after an idle period and never during a gate mutation;
 * `quiet` waits for a shorter quiet period the same way.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createMutationGateCounterV1 } from "../src/project-authoring-host.js";
import { createServiceIdleV1 } from "../src/service-idle.js";

describe("service idle hook", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const hook = () => {
    const onIdle = vi.fn();
    return { onIdle, idle: createServiceIdleV1({ idleMs: 1_000, onIdle }) };
  };

  test("fires once, an idle period after the last release", () => {
    const { onIdle, idle } = hook();
    idle.busy()();
    vi.advanceTimersByTime(999);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onIdle).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  test("a new mutation restarts the idle period; none fires while one is in flight", () => {
    const { onIdle, idle } = hook();
    idle.busy()();
    vi.advanceTimersByTime(900);
    const release = idle.busy();
    vi.advanceTimersByTime(5_000);
    expect(onIdle).not.toHaveBeenCalled();
    const second = idle.busy();
    release();
    release(); // a repeated release counts once
    vi.advanceTimersByTime(5_000);
    expect(onIdle).not.toHaveBeenCalled();
    second();
    vi.advanceTimersByTime(1_000);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  test("the gate holds the hook busy for a shared mutation and an exclusive change, waiting included", async () => {
    const { onIdle, idle } = hook();
    const gate = createMutationGateCounterV1(idle);
    let finishDelivery!: () => void;
    const delivery = gate.shared(
      () =>
        new Promise<void>((resolve) => {
          finishDelivery = resolve;
        }),
    );
    // The change waits for the delivery; neither lets the hook fire.
    const change = gate.exclusive(async () => undefined);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onIdle).not.toHaveBeenCalled();
    finishDelivery();
    await Promise.all([delivery, change]);
    await vi.advanceTimersByTimeAsync(999);
    expect(onIdle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  test("quiet settles once nothing ran for its period, waiting out work in flight", async () => {
    const { idle } = hook();
    let quiet = false;
    void idle.quiet(100).then(() => {
      quiet = true;
    });
    await vi.advanceTimersByTimeAsync(50);
    const release = idle.busy();
    await vi.advanceTimersByTimeAsync(500);
    expect(quiet).toBe(false);
    release();
    await vi.advanceTimersByTimeAsync(99);
    expect(quiet).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(quiet).toBe(true);
    // Nothing in flight and no release yet: the period counts from the call.
    const fresh = hook().idle;
    let settled = false;
    void fresh.quiet(100).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(99);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
  });

  test("a rejected exclusive change still releases the hook", async () => {
    const { onIdle, idle } = hook();
    const gate = createMutationGateCounterV1(idle);
    await expect(gate.exclusive(() => Promise.reject(new Error("refused")))).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  test("two queued exclusive changes hold the hook until the second settles", async () => {
    const { onIdle, idle } = hook();
    const gate = createMutationGateCounterV1(idle);
    let finishFirst!: () => void;
    let finishSecond!: () => void;
    const first = gate.exclusive(
      () =>
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        }),
    );
    const second = gate.exclusive(
      () =>
        new Promise<void>((resolve) => {
          finishSecond = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(0);
    finishFirst();
    await first;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onIdle).not.toHaveBeenCalled();
    finishSecond();
    await second;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  test("a failed mutation still releases the hook", async () => {
    const { onIdle, idle } = hook();
    const gate = createMutationGateCounterV1(idle);
    await expect(gate.shared(() => Promise.reject(new Error("refused")))).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });
});

describe("trimFreeMalloc", () => {
  test("does nothing in a process started without FFI, and says so once", () => {
    // From Node 26.13 FFI is on by default; `--no-experimental-ffi` turns it off.
    const module = fileURLToPath(new URL("../src/service-idle.ts", import.meta.url));
    const script = `
      const marks = [];
      globalThis.__karstWorkSinkV1 = { count() {}, span() {}, mark: (name) => marks.push(name) };
      const { trimFreeMalloc } = await import(${JSON.stringify(module)});
      trimFreeMalloc();
      trimFreeMalloc();
      console.log(JSON.stringify({ ffi: process.getBuiltinModule("node:ffi") !== undefined, marks }));`;
    const off = process.allowedNodeEnvironmentFlags.has("--experimental-ffi")
      ? ["--no-experimental-ffi"]
      : [];
    const child = spawnSync(
      process.execPath,
      [...off, "--import", "tsx", "--input-type=module", "-e", script],
      { encoding: "utf8", timeout: 60_000 },
    );
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout.trim())).toEqual({
      ffi: false,
      marks: process.platform === "linux" ? ["service.malloc-trim-unavailable"] : [],
    });
  });

  test.runIf(
    process.platform === "linux" && process.allowedNodeEnvironmentFlags.has("--experimental-ffi"),
  )("trims through Node's FFI on Linux glibc without printing the experimental warning", () => {
    const module = fileURLToPath(new URL("../src/service-idle.ts", import.meta.url));
    const script = `
      globalThis.__karstWorkSinkV1 = { count() {}, span() {}, mark: (name, fields) => console.log(JSON.stringify({ name, fields })) };
      const { trimFreeMalloc } = await import(${JSON.stringify(module)});
      trimFreeMalloc();`;
    const child = spawnSync(
      process.execPath,
      ["--experimental-ffi", "--import", "tsx", "--input-type=module", "-e", script],
      { encoding: "utf8", timeout: 60_000 },
    );
    expect(child.status).toBe(0);
    expect(child.stderr).toBe("");
    const mark = JSON.parse(child.stdout.trim()) as { name: string; fields: { ms: number } };
    expect(mark.name).toBe("service.malloc-trim");
    expect(mark.fields.ms).toBeGreaterThanOrEqual(0);
  });
});
