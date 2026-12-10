// @vitest-environment jsdom
// The chat's held dependency changes: status is read only while a mounted step waits on an
// unknown ending, and on each notice until it is known (`docs/specs/helm.md#panel-and-composer`).
import { createRoot } from "solid-js";
import { describe, expect, test, vi } from "vitest";
import type {
  DependencyChangeResultV2,
  DependencyChangeStatusV2,
} from "@karst/authoring-surface/dependency-change-contract";
import type { DependencyChannel } from "../src/panel/dependency-channel";
import { createDependencyChanges } from "../src/panel/dependency-changes";
import { takeDependencyReview } from "../src/panel/dependency-review";

const ended = (changeId: string): DependencyChangeResultV2 => ({
  revision: 2,
  outcome: "declined",
  changeId,
  origin: "add",
  dependencyIdentity: null,
  acceptedRevisionId: null,
  newPackages: [],
  changed: [],
  warnings: [],
  diagnostics: [{ code: "KST_DEPENDENCY_CHANGE_NOT_APPROVED", fault: "user", message: "declined" }],
});

function fakeChannel() {
  const state = {
    ended: [] as DependencyChangeResultV2[],
    waiting: [] as string[],
    reads: 0,
    listener: null as (() => void) | null,
  };
  const channel: DependencyChannel = {
    run: vi.fn(),
    resolve: vi.fn(),
    status: async () => {
      state.reads += 1;
      const value: DependencyChangeStatusV2 = {
        pending: null,
        last: null,
        ended: state.ended,
        waiting: state.waiting,
        direct: [],
      };
      return { kind: "served", value };
    },
    subscribe: (listener) => {
      state.listener = listener;
      return () => {
        state.listener = null;
      };
    },
  };
  return { channel, state };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("held dependency changes", () => {
  test("read only while a watched ending is unknown, then stop listening", async () => {
    const { channel, state } = fakeChannel();
    const changes = createRoot(() => createDependencyChanges(channel, document));
    await settle();
    expect(state.reads).toBe(0);
    state.waiting = ["dep1_b3:1"];
    const release = changes.watch("dep1_b3:1");
    await settle();
    expect(state.reads).toBe(1);
    expect(state.listener).not.toBeNull();
    // A notice rereads; the ending now known, listening stops.
    state.ended = [ended("dep1_b3:1")];
    state.waiting = [];
    state.listener!();
    await settle();
    expect(state.reads).toBe(2);
    expect(changes.endings().get("dep1_b3:1")).toMatchObject({ outcome: "declined" });
    expect(state.listener).toBeNull();
    // A known ending needs no read.
    changes.watch("dep1_b3:1");
    release();
    await settle();
    expect(state.reads).toBe(2);
    changes.dispose();
  });

  test("a change the service no longer knows ends as lost, and the reads stop", async () => {
    const { channel, state } = fakeChannel();
    const changes = createRoot(() => createDependencyChanges(channel, document));
    changes.watch("dep1_b3:9");
    await settle();
    expect(changes.endings().get("dep1_b3:9")).toBe("lost");
    expect(state.listener).toBeNull();
    changes.dispose();
  });

  test("a released step stops the reads", async () => {
    const { channel, state } = fakeChannel();
    state.waiting = ["dep1_b3:2"];
    const changes = createRoot(() => createDependencyChanges(channel, document));
    const release = changes.watch("dep1_b3:2");
    await settle();
    expect(state.listener).not.toBeNull();
    release();
    await settle();
    expect(state.listener).toBeNull();
    changes.dispose();
  });

  test("review shows Settings and leaves the change for the Packages section", () => {
    const { channel } = fakeChannel();
    const changes = createRoot(() => createDependencyChanges(channel, document));
    const tabs: unknown[] = [];
    const listener = (event: Event) => tabs.push((event as CustomEvent).detail);
    document.addEventListener("host:helm-show-tab", listener);
    changes.review("dep1_b3:3");
    document.removeEventListener("host:helm-show-tab", listener);
    expect(tabs).toEqual([{ tab: "settings" }]);
    expect(takeDependencyReview()).toBe("dep1_b3:3");
    expect(takeDependencyReview()).toBeUndefined();
    changes.dispose();
  });
});
