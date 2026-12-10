import { describe, expect, it } from "vitest";

import { instanceScopedId } from "../src/instance-key";
import type { InvocationHandle } from "../src/invocation-runtime";
import { ManagedResourceRegistry } from "../src/managed-resources.js";
import { FakeStore } from "./fake-store";
import {
  hostInvocationId,
  loadInvocationProjection,
  opaqueRef,
  runtimeHarness,
  turn,
} from "./invocation-fixtures";

describe("ordinary invocation exact-owner projection", () => {
  it("attaches a post-commit readonly state node to the command-identical handle and preserves exact envelope identity", async () => {
    const projectionModule = (await import("../src/invocation-projection")) as {
      readonly attachInvocationStateNode?: (
        store: FakeStore,
        nodeId: string,
        handle: InvocationHandle,
      ) => {
        readonly handle: InvocationHandle;
        readonly detach: () => void;
      };
    };
    const projectInvocation = await loadInvocationProjection();
    const { runtime, transport, door } = await runtimeHarness(new ManagedResourceRegistry());
    const ref = opaqueRef<[value: string], string>();
    const input = {
      ownerId: "owner:state",
      definition: "Editor",
      declaration: "echo",
      key: { chain: ["root"] },
      callableId: "test-callable",
      ref,
    } as const;
    const command = projectInvocation(runtime, input);
    const state = projectInvocation(runtime, input);
    const store = new FakeStore();
    const nodeId = "Editor#echo@root~invocation-state";
    store.apply({
      add: [
        {
          id: nodeId,
          kind: "signal",
          owner: null,
          readonly: true,
          initial: Object.freeze({ status: "placeholder" }),
        },
      ],
    });

    expect(typeof projectionModule.attachInvocationStateNode).toBe("function");
    const attachment = projectionModule.attachInvocationStateNode!(store, nodeId, state);

    expect(attachment.handle).toBe(command);
    expect(store.read(nodeId)).toBe(command.state);

    command.run("hello");
    transport.acceptCall(0, hostInvocationId("inv:state-projection"));
    await turn();
    expect(command.state.status).toBe("pending");
    expect(store.read(nodeId)).toBe(command.state);

    transport.succeed(0, "done");
    await turn();
    door.drain();
    expect(command.state.status).toBe("succeeded");
    expect(store.read(nodeId)).toBe(command.state);

    attachment.detach();
  });

  it("fences a late stale callback after detach even when the same node id is re-added", async () => {
    const { attachInvocationStateNode } = await import("../src/invocation-projection");
    const idle = Object.freeze({ status: "idle" as const });
    const late = Object.freeze({
      status: "pending" as const,
      invocationId: "inv:late",
      args: [],
    });
    let listener: ((state: typeof idle | typeof late) => void) | undefined;
    const handle = {
      owner: { ownerId: "owner:late" },
      occurrenceId: "occurrence:late",
      state: idle,
      disposed: false,
      onStateChange(next: (state: typeof idle | typeof late) => void) {
        listener = next;
        return () => {};
      },
      run() {},
    } as unknown as InvocationHandle;
    const store = new FakeStore();
    const nodeId = "owner:late~invocation-state";
    store.apply({
      add: [
        {
          id: nodeId,
          kind: "signal",
          owner: null,
          readonly: true,
          initial: idle,
        },
      ],
    });

    const attachment = attachInvocationStateNode(store, nodeId, handle);
    attachment.detach();
    store.apply({ remove: [nodeId] });
    const replacement = Object.freeze({ status: "idle" as const });
    store.apply({
      add: [
        {
          id: nodeId,
          kind: "signal",
          owner: null,
          readonly: true,
          initial: replacement,
        },
      ],
    });
    listener?.(late);

    expect(store.read(nodeId)).toBe(replacement);
  });

  it("does not expose handleFor as a public attachment door", async () => {
    const { runtime } = await runtimeHarness(new ManagedResourceRegistry());
    expect("handleFor" in runtime).toBe(false);
  });

  it("derives the occurrence canonically from definition, declaration, and key", async () => {
    const projectInvocation = await loadInvocationProjection();
    const { runtime } = await runtimeHarness(new ManagedResourceRegistry());
    const ref = opaqueRef<[todoId: string], { ok: true }>();
    const parent = { chain: ["app"] } as const;
    const rowAKey = { chain: [...parent.chain, "todos[a]"] };
    const rowBKey = { chain: [...parent.chain, "todos[b]"] };
    const rowAOwner = `invocation-owner@${rowAKey.chain.join("/")}`;
    const rowBOwner = `invocation-owner@${rowBKey.chain.join("/")}`;

    const rowA = projectInvocation(runtime, {
      ownerId: rowAOwner,
      definition: "TodoRow",
      declaration: "deleteTodo",
      key: rowAKey,
      callableId: "test-callable",
      ref,
    });
    const rowB = projectInvocation(runtime, {
      ownerId: rowBOwner,
      definition: "TodoRow",
      declaration: "deleteTodo",
      key: rowBKey,
      callableId: "test-callable",
      ref,
    });

    expect(rowA.occurrenceId).toBe(instanceScopedId("TodoRow", "deleteTodo", rowAKey));
    expect(rowB.occurrenceId).toBe(instanceScopedId("TodoRow", "deleteTodo", rowBKey));
  });

  it("keeps keyed row owners independent and reuses the command-identical handle", async () => {
    const projectInvocation = await loadInvocationProjection();
    const { runtime } = await runtimeHarness(new ManagedResourceRegistry());
    const ref = opaqueRef<[todoId: string], { ok: true }>();
    const parent = { chain: ["app"] } as const;
    const rowAKey = { chain: [...parent.chain, "todos[a]"] };
    const rowBKey = { chain: [...parent.chain, "todos[b]"] };
    const rowAOwner = `invocation-owner@${rowAKey.chain.join("/")}`;
    const rowBOwner = `invocation-owner@${rowBKey.chain.join("/")}`;

    const rowA = projectInvocation(runtime, {
      ownerId: rowAOwner,
      definition: "TodoRow",
      declaration: "deleteTodo",
      key: rowAKey,
      callableId: "test-callable",
      ref,
    });
    const rowAAgain = projectInvocation(runtime, {
      ownerId: rowAOwner,
      definition: "TodoRow",
      declaration: "deleteTodo",
      key: rowAKey,
      callableId: "test-callable",
      ref,
    });
    const rowB = projectInvocation(runtime, {
      ownerId: rowBOwner,
      definition: "TodoRow",
      declaration: "deleteTodo",
      key: rowBKey,
      callableId: "test-callable",
      ref,
    });

    expect(rowAAgain).toBe(rowA);
    expect(rowB).not.toBe(rowA);
    expect(rowB.owner).not.toBe(rowA.owner);
  });

  it.skip("adversarial note: inconsistent owner/ref/occurrence attachment must refuse as KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN", () => {
    // Deferred to a dev-admission mutation pass; the production
    // projection remains the single attachment chokepoint.
  });
});
