// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { instanceScopedId } from "../src/instance-key";
import { ManagedResourceRegistry } from "../src/managed-resources.js";
import { hostInvocationId, opaqueRef, runtimeHarness, turn } from "./invocation-fixtures";

describe("ordinary invocation disposal boundary", () => {
  it("invoke.preaccept-disposal: teardown aborts before acceptance with no effect and no late presentation", async () => {
    const { runtime, transport, door } = await runtimeHarness(new ManagedResourceRegistry());
    const rowKey = { chain: ["app", "todos[row-a]"] };
    const ownerId = `invocation-owner@${rowKey.chain.join("/")}`;
    const handle = runtime.projectInvocation({
      ownerId,
      definition: "TodoRow",
      declaration: "delete",
      key: rowKey,
      callableId: "test-callable",
      ref: opaqueRef<[todoId: string], { ok: true }>(),
    });

    handle.run("a");
    await turn();
    expect(transport.calls[0]!.input.signal.aborted).toBe(false);

    expect(runtime.disposeOwner(ownerId)).toEqual([]);

    expect(transport.calls[0]!.input.signal.aborted).toBe(true);
    expect(handle.disposed).toBe(true);
    expect(handle.state).toMatchObject({ status: "pending", input: ["a"] });
    expect(handle.state).not.toHaveProperty("invocationId");
    expect(transport.accepted).toHaveLength(0);
    expect(door.queued).toHaveLength(0);
  });

  it("invoke.postaccept-disposal: durable work continues but neither disposed nor remounted handles adopt its settlement", async () => {
    const { runtime, transport, door } = await runtimeHarness(new ManagedResourceRegistry());
    const rowKey = { chain: ["app", "todos[row-a]"] };
    const ownerId = `invocation-owner@${rowKey.chain.join("/")}`;
    const ref = opaqueRef<[todoId: string], { ok: true }>();
    const oldHandle = runtime.projectInvocation({
      ownerId,
      definition: "TodoRow",
      declaration: "delete",
      key: rowKey,
      callableId: "test-callable",
      ref,
    });
    const oldOwner = oldHandle.owner;
    const oldStates: unknown[] = [];
    oldHandle.onStateChange((state) => oldStates.push(state));

    oldHandle.run("a");
    transport.acceptCall(0, hostInvocationId("inv:accepted"));
    await turn();
    expect(oldHandle.state.status).toBe("pending");
    expect(oldStates.map((state) => (state as { status: string }).status)).toEqual([
      "pending",
      "pending",
    ]);

    expect(runtime.disposeOwner(ownerId)).toEqual([]);
    expect(transport.calls[0]!.input.signal.aborted).toBe(false);
    const newOwner = runtime.owner(ownerId);
    const remounted = runtime.projectInvocation({
      ownerId,
      definition: "TodoRow",
      declaration: "delete",
      key: rowKey,
      callableId: "test-callable",
      ref,
    });
    const remountedStates: unknown[] = [];
    remounted.onStateChange((state) => remountedStates.push(state));
    expect(newOwner).not.toBe(oldOwner);
    expect(remounted.state).toEqual({ status: "idle" });
    expect(remountedStates).toEqual([]);

    transport.succeed(0, { ok: true });
    await turn();
    door.drain();

    expect(oldHandle.disposed).toBe(true);
    expect(oldHandle.state.status).toBe("pending");
    expect(remounted.state).toEqual({ status: "idle" });
    expect(oldStates).toHaveLength(2);
    expect(remountedStates).toEqual([]);
  });

  it("a disposed owner cannot settle late even when a terminal callback wins a teardown race", async () => {
    const { runtime, transport, door, diagnostics } = await runtimeHarness(
      new ManagedResourceRegistry(),
    );
    const key = { chain: ["root"] } as const;
    const ownerId = instanceScopedId("Todo", "owner", key);
    const handle = runtime.projectInvocation({
      ownerId,
      definition: "Todo",
      declaration: "toggle",
      key,
      callableId: "test-callable",
      ref: opaqueRef<[todoId: string], { ok: true }>(),
    });
    const received: unknown[] = [];
    handle.onStateChange((state) => received.push(state));

    handle.run("a");
    transport.acceptCall(0, hostInvocationId("inv:late"));
    await turn();
    expect(received).toHaveLength(2);
    expect(received[1]).toBe(handle.state);
    runtime.disposeOwner(ownerId);
    transport.succeed(0, { ok: true });
    await turn();
    door.drain();

    expect(handle.disposed).toBe(true);
    expect(handle.state).toMatchObject({
      status: "pending",
      invocationId: "inv:late",
    });
    expect(received).toHaveLength(2);
    expect(diagnostics).toEqual([]);
  });

  it("owner disposal detaches listeners before an already-queued settlement drains", async () => {
    const { runtime, transport, door, diagnostics } = await runtimeHarness(
      new ManagedResourceRegistry(),
    );
    const key = { chain: ["root"] } as const;
    const ownerId = instanceScopedId("Todo", "owner", key);
    const handle = runtime.projectInvocation({
      ownerId,
      definition: "Todo",
      declaration: "toggle",
      key,
      callableId: "test-callable",
      ref: opaqueRef<[todoId: string], { ok: true }>(),
    });
    const received: unknown[] = [];
    handle.onStateChange((state) => received.push(state));

    handle.run("a");
    transport.acceptCall(0, hostInvocationId("inv:queued-disposal"));
    await turn();
    const pending = handle.state;
    transport.succeed(0, { ok: true });
    await turn();
    expect(door.queued).toHaveLength(1);

    runtime.disposeOwner(ownerId);
    door.drain();

    expect(handle.disposed).toBe(true);
    expect(handle.state).toBe(pending);
    expect(received).toHaveLength(2);
    expect(received[1]).toBe(pending);
    expect(diagnostics).toEqual([]);
  });

  it("owner teardown releases only invocation registrations and leaves foreign owner resources alone", async () => {
    const resources = new ManagedResourceRegistry();
    const { runtime, transport } = await runtimeHarness(resources);
    const key = { chain: ["root"] } as const;
    const ownerId = instanceScopedId("Todo", "owner", key);
    const handle = runtime.projectInvocation({
      ownerId,
      definition: "Todo",
      declaration: "delete",
      key,
      callableId: "test-callable",
      ref: opaqueRef<[todoId: string], { ok: true }>(),
    });
    const first = vi.fn();
    const second = vi.fn();
    const broken = vi.fn(() => {
      throw new Error("private provider detail");
    });
    resources.register(ownerId, "cleanup", first);
    resources.register(ownerId, "cleanup", broken);
    resources.register(ownerId, "cleanup", second);
    expect(resources.ownerTokens(ownerId).length).toBeGreaterThanOrEqual(4);

    expect(runtime.disposeOwner(ownerId)).toEqual([]);
    expect(runtime.disposeOwner(ownerId)).toEqual([]);

    expect(first).not.toHaveBeenCalled();
    expect(broken).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    expect(resources.ownerTokens(ownerId)).toHaveLength(3);
    expect(resources.releaseOwner(ownerId)).toHaveLength(1);
    expect(first).toHaveBeenCalledTimes(1);
    expect(broken).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(resources.ownerTokens(ownerId)).toEqual([]);
    handle.run("late");
    expect(transport.calls).toHaveLength(0);
  });
});
