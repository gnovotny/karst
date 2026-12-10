import { describe, expect, it, vi } from "vitest";

import {
  createModuleBroker,
  createMemoryModulePreparationLedger,
  type AdmittedDynamicImportTable,
  type AuthoredImportTableId,
  type ModuleDeliveryRefusal,
  type ModuleImportRef,
  type ModulePreparationLedger,
} from "../src/module-broker";

const libraryRef = Object.freeze({
  url: "/m/b3-library.js",
  hash: "b3:library",
  kind: "library" as const,
});

const coldRef = Object.freeze({
  url: "/m/b3-cold.js",
  hash: "b3:cold",
  kind: "cold-revision" as const,
});

const dynamicRef = Object.freeze({
  url: "/m/b3-external.js",
  hash: "b3:external",
  kind: "authored-dynamic" as const,
});

const tableId = "ait:main" as AuthoredImportTableId;

function importTable(entries: AdmittedDynamicImportTable["entries"]): AdmittedDynamicImportTable {
  return Object.freeze({
    tableId,
    compilerProjectId: ".",
    importer: "src/main.tsx",
    importerIdentity: "normalized-main",
    entries: Object.freeze(entries),
  });
}

function countBroker(nativeImport: (url: string) => Promise<unknown>, limit = 4) {
  const core = createModuleBroker({
    nativeImport,
    budget: Object.freeze({ mode: "count-only" as const, moduleRecords: limit }),
    estimate: () => Object.freeze({ moduleRecords: 1 }),
    resolveProjectNamespace: () => {
      throw new Error("namespace resolver was consulted");
    },
  });
  core.control
    .prepareExactImage({
      preparationId: "prep:count:a",
      imageId: "img:a",
      refs: [libraryRef],
      context: "boot",
    })
    .commit();
  return core;
}

describe("module broker", () => {
  it("reopens one stable exact-image owner and terminates it by preparation id", () => {
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });
    const input = Object.freeze({
      preparationId: "broker-prep:stable",
      imageId: "img:a",
      refs: Object.freeze([libraryRef]),
      context: "boot" as const,
    });

    const first = control.prepareExactImage(input);
    const retry = control.prepareExactImage(input);

    expect(retry).toBe(first);
    expect(control.commitExactImage(input.preparationId)).toEqual({ outcome: "committed" });
    expect(control.commitExactImage(input.preparationId)).toEqual({ outcome: "committed" });
    expect(retry.commit()).toEqual({ outcome: "committed" });
    expect(control.installedExactImage()?.imageId).toBe("img:a");
  });

  it("refuses different exact bytes under one stable preparation id", () => {
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });
    control.prepareExactImage({
      preparationId: "broker-prep:conflict",
      imageId: "img:a",
      refs: [libraryRef],
      context: "boot",
    });

    expect(() =>
      control.prepareExactImage({
        preparationId: "broker-prep:conflict",
        imageId: "img:a",
        refs: [coldRef],
        context: "boot",
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
        params: expect.objectContaining({ reason: "exact-image-preparation-conflict" }),
      }),
    );
  });

  it("does not claim a process-lost exact owner is terminal", () => {
    const fresh = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });

    expect(fresh.control.abortExactImage("broker-prep:lost")).toEqual({ outcome: "unknown" });
    expect(fresh.control.commitExactImage("broker-prep:lost")).toEqual({ outcome: "unknown" });
  });

  it("takeover terminates the original stable owner through the shared ledger", () => {
    const preparationLedger = createMemoryModulePreparationLedger();
    const options = {
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger,
    };
    const original = createModuleBroker(options);
    const handle = original.control.prepareExactImage({
      preparationId: "broker-prep:takeover",
      imageId: "img:a",
      refs: [libraryRef],
      context: "boot",
    });
    const takeover = createModuleBroker(options);

    expect(takeover.control.abortExactImage(handle.preparationId)).toEqual({ outcome: "aborted" });
    expect(handle.commit()).toEqual({ outcome: "aborted" });
    expect(original.control.installedExactImage()).toBeUndefined();
    expect(takeover.control.abortExactImage(handle.preparationId)).toEqual({ outcome: "aborted" });
  });

  it("reconstructs the original broker basis before abort observes a peer commit", () => {
    const preparationLedger = createMemoryModulePreparationLedger();
    const options = {
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger,
    };
    const browser = createModuleBroker(options);
    const handle = browser.control.prepareExactImage({
      preparationId: "broker-prep:committed-takeover",
      imageId: "img:b",
      refs: [libraryRef, coldRef],
      context: "exact-successor",
    });
    const takeover = createModuleBroker(options);

    expect(takeover.control.commitExactImage(handle.preparationId)).toEqual({
      outcome: "committed",
    });
    expect(takeover.control.installedExactImage()).toEqual({
      imageId: "img:b",
      refs: [libraryRef, coldRef],
      cost: { moduleRecords: 2 },
    });
    expect(handle.abort()).toEqual({ outcome: "committed" });
    expect(browser.control.installedExactImage()).toEqual({
      imageId: "img:b",
      refs: [libraryRef, coldRef],
      cost: { moduleRecords: 2 },
    });
    expect(handle.commit()).toEqual({ outcome: "committed" });
    expect(handle.abort()).toEqual({ outcome: "committed" });
    expect(browser.control.installedExactImage()).toEqual({
      imageId: "img:b",
      refs: [libraryRef, coldRef],
      cost: { moduleRecords: 2 },
    });
  });

  it("never consults supplied ledger method call descriptors while observing a peer commit", () => {
    const sharedLedger = createMemoryModulePreparationLedger();
    const callDescriptorReads = new Map<string, number>();
    let armed = false;
    let receiverMatches = true;
    let ledgerReceiver: unknown;
    function open(
      this: unknown,
      input: Parameters<ModulePreparationLedger["open"]>[0],
    ): ReturnType<ModulePreparationLedger["open"]> {
      receiverMatches &&= this === ledgerReceiver;
      return sharedLedger.open(input);
    }
    function read(
      this: unknown,
      preparationId: string,
    ): ReturnType<ModulePreparationLedger["read"]> {
      receiverMatches &&= this === ledgerReceiver;
      return sharedLedger.read(preparationId);
    }
    function state(
      this: unknown,
      preparationId: string,
    ): ReturnType<ModulePreparationLedger["state"]> {
      receiverMatches &&= this === ledgerReceiver;
      return sharedLedger.state(preparationId);
    }
    function terminate(
      this: unknown,
      preparationId: string,
      action: "commit" | "abort",
    ): ReturnType<ModulePreparationLedger["terminate"]> {
      receiverMatches &&= this === ledgerReceiver;
      return sharedLedger.terminate(preparationId, action);
    }
    for (const [name, method] of Object.entries({ open, read, state, terminate })) {
      Object.defineProperty(method, "call", {
        configurable: true,
        get() {
          callDescriptorReads.set(name, (callDescriptorReads.get(name) ?? 0) + 1);
          if (armed) throw new Error(`post-commit-ledger-${name}-call-descriptor`);
          return Function.prototype.call;
        },
      });
    }
    const preparationLedger = { open, read, state, terminate };
    ledgerReceiver = preparationLedger;
    const options = {
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger,
    };
    const original = createModuleBroker(options);
    const takeover = createModuleBroker(options);
    const input = Object.freeze({
      preparationId: "broker-prep:ledger-call-descriptor",
      imageId: "img:ledger-call-descriptor",
      refs: Object.freeze([libraryRef, coldRef]),
      context: "exact-successor" as const,
    });
    const originalHandle = original.control.prepareExactImage(input);

    expect(takeover.control.commitExactImage(input.preparationId)).toEqual({
      outcome: "committed",
    });
    armed = true;
    expect(originalHandle.abort()).toEqual({ outcome: "committed" });
    expect(originalHandle.commit()).toEqual({ outcome: "committed" });
    expect(originalHandle.abort()).toEqual({ outcome: "committed" });
    expect(original.control.installedExactImage()).toEqual({
      imageId: input.imageId,
      refs: [libraryRef, coldRef],
      cost: { moduleRecords: 2 },
    });
    expect(receiverMatches).toBe(true);
    expect(callDescriptorReads).toEqual(new Map());
  });

  it("reconstructs a takeover broker basis before its handle observes the original commit", () => {
    const preparationLedger = createMemoryModulePreparationLedger();
    const options = {
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger,
    };
    const original = createModuleBroker(options);
    const input = Object.freeze({
      preparationId: "broker-prep:takeover-observer",
      imageId: "img:takeover-observer",
      refs: Object.freeze([libraryRef, coldRef]),
      context: "exact-successor" as const,
    });
    const originalHandle = original.control.prepareExactImage(input);
    const takeover = createModuleBroker(options);
    const takeoverHandle = takeover.control.prepareExactImage(input);

    expect(originalHandle.commit()).toEqual({ outcome: "committed" });
    expect(takeoverHandle.abort()).toEqual({ outcome: "committed" });
    expect(takeover.control.installedExactImage()).toEqual({
      imageId: "img:takeover-observer",
      refs: [libraryRef, coldRef],
      cost: { moduleRecords: 2 },
    });
    expect(takeoverHandle.commit()).toEqual({ outcome: "committed" });
    expect(takeoverHandle.abort()).toEqual({ outcome: "committed" });
    expect(takeover.control.installedExactImage()).toEqual({
      imageId: "img:takeover-observer",
      refs: [libraryRef, coldRef],
      cost: { moduleRecords: 2 },
    });
  });

  it("refuses a nonterminal patch commit instead of silently installing no exact basis", () => {
    const rows = new Map<string, Readonly<{ binding: string; state: "open" }>>();
    const unknownLedger = Object.freeze({
      open: (input: Readonly<{ preparationId: string; binding: string }>) => {
        rows.set(
          input.preparationId,
          Object.freeze({ binding: input.binding, state: "open" as const }),
        );
        return "opened" as const;
      },
      read: (preparationId: string) => rows.get(preparationId),
      state: () => undefined,
      terminate: () => Object.freeze({ outcome: "unknown" as const, changed: false }),
    });
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger: unknownLedger,
    });
    const patch = control.preparePatch({
      imageId: "img:unknown",
      exactSuccessor: [libraryRef],
      deltas: [Object.freeze({ ...libraryRef, kind: "delta" as const })],
    });

    expect(() => patch.commit()).toThrowError(
      expect.objectContaining({
        code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
        params: expect.objectContaining({ reason: "exact-image-preparation-nonterminal" }),
      }),
    );
    expect(control.installedExactImage()).toBeUndefined();
  });

  it("does not open the exact owner when later patch-cost preparation refuses", () => {
    const states = new Map<string, "open" | "committed" | "aborted">();
    const bindings = new Map<string, string>();
    const ledger = Object.freeze({
      open(input: Readonly<{ preparationId: string; binding: string }>) {
        states.set(input.preparationId, "open");
        bindings.set(input.preparationId, input.binding);
        return "opened" as const;
      },
      read(preparationId: string) {
        const state = states.get(preparationId);
        const binding = bindings.get(preparationId);
        return state === undefined || binding === undefined
          ? undefined
          : Object.freeze({ binding, state });
      },
      state: (preparationId: string) => states.get(preparationId),
      terminate(preparationId: string, action: "commit" | "abort") {
        const current = states.get(preparationId);
        if (current === undefined)
          return Object.freeze({ outcome: "unknown" as const, changed: false });
        if (current !== "open") return Object.freeze({ outcome: current, changed: false });
        const outcome = action === "commit" ? ("committed" as const) : ("aborted" as const);
        states.set(preparationId, outcome);
        return Object.freeze({ outcome, changed: true });
      },
    });
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: (ref) => {
        if (ref.kind === "delta") throw new Error("delta estimator refused");
        return Object.freeze({ moduleRecords: 1 });
      },
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger: ledger,
    });

    expect(() =>
      control.preparePatch({
        imageId: "img:cleanup",
        exactSuccessor: [libraryRef],
        deltas: [Object.freeze({ ...coldRef, kind: "delta" as const })],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
        params: expect.objectContaining({ reason: "estimator-threw" }),
      }),
    );
    expect([...states.values()]).toEqual([]);
  });

  it("does not open a durable exact owner when delta estimation fails and cleanup would be unknown", () => {
    const rows = new Map<string, Readonly<{ binding: string; state: "open" }>>();
    const terminate = vi.fn(() => Object.freeze({ outcome: "unknown" as const, changed: false }));
    const ledger = Object.freeze({
      open(input: Readonly<{ preparationId: string; binding: string }>) {
        rows.set(
          input.preparationId,
          Object.freeze({ binding: input.binding, state: "open" as const }),
        );
        return "opened" as const;
      },
      read: (preparationId: string) => rows.get(preparationId),
      state: () => undefined,
      terminate,
    });
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: (ref) => {
        if (ref.kind === "delta") throw new Error("delta estimator refused");
        return Object.freeze({ moduleRecords: 1 });
      },
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger: ledger,
    });

    expect(() =>
      control.preparePatch({
        imageId: "img:cleanup-unknown",
        exactSuccessor: [libraryRef],
        deltas: [Object.freeze({ ...coldRef, kind: "delta" as const })],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
        params: expect.objectContaining({ reason: "estimator-threw" }),
      }),
    );
    expect([...rows.entries()]).toEqual([]);
    expect(terminate).not.toHaveBeenCalled();
  });

  it("does not open a durable exact owner when the complete exact cost is refused", () => {
    const ledger = createMemoryModulePreparationLedger();
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 1 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger: ledger,
    });

    expect(() =>
      control.preparePatch({
        imageId: "img:budget-refused",
        exactSuccessor: [libraryRef, coldRef],
        deltas: [dynamicRef],
      }),
    ).toThrowError(expect.objectContaining({ code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED" }));
    expect(ledger.read("patch:1:img:budget-refused")).toBeUndefined();
  });

  it("does not open a durable exact owner when a delta ref is malformed", () => {
    const ledger = createMemoryModulePreparationLedger();
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger: ledger,
    });

    expect(() =>
      control.preparePatch({
        imageId: "img:malformed-delta",
        exactSuccessor: [libraryRef],
        deltas: [Object.freeze({ ...dynamicRef, hash: "" })],
      }),
    ).toThrowError(expect.objectContaining({ code: "KST_CLIENT_REVISION_DELIVERY_REFUSED" }));
    expect(ledger.read("patch:1:img:malformed-delta")).toBeUndefined();
  });

  it("does not open a second durable owner when a concurrent reservation conflicts", () => {
    const ledger = createMemoryModulePreparationLedger();
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger: ledger,
    });
    const first = control.preparePatch({
      imageId: "img:concurrent-a",
      exactSuccessor: [libraryRef],
      deltas: [Object.freeze({ ...dynamicRef, kind: "delta" as const })],
    });

    expect(() =>
      control.preparePatch({
        imageId: "img:concurrent-b",
        exactSuccessor: [libraryRef],
        deltas: [
          Object.freeze({
            ...dynamicRef,
            hash: "b3:conflicting",
            kind: "delta" as const,
          }),
        ],
      }),
    ).toThrowError(expect.objectContaining({ code: "KST_CLIENT_REVISION_DELIVERY_REFUSED" }));
    expect(ledger.read("patch:1:img:concurrent-a")?.state).toBe("open");
    expect(ledger.read("patch:2:img:concurrent-b")).toBeUndefined();
    first.abort();
  });

  it("owns hostile patch descriptors before opening the durable exact owner", () => {
    const ledger = createMemoryModulePreparationLedger();
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger: ledger,
    });
    const reads = new Map<string, number>();
    const observedRef = (name: string, ref: ModuleImportRef): ModuleImportRef =>
      new Proxy(ref, {
        get(target, property, receiver) {
          if (property === "url" || property === "hash" || property === "kind") {
            const key = `${name}.${String(property)}`;
            reads.set(key, (reads.get(key) ?? 0) + 1);
          }
          return Reflect.get(target, property, receiver);
        },
      });
    const exactRef = observedRef("exact", libraryRef);
    const deltaRef = observedRef(
      "delta",
      Object.freeze({
        ...dynamicRef,
        kind: "delta" as const,
      }),
    );
    const input = new Proxy(
      {
        imageId: "img:hostile-input",
        exactSuccessor: [exactRef],
        deltas: [deltaRef],
      },
      {
        get(target, property, receiver) {
          if (property === "imageId" || property === "exactSuccessor" || property === "deltas") {
            const key = `input.${String(property)}`;
            const count = (reads.get(key) ?? 0) + 1;
            reads.set(key, count);
            if (property === "imageId" && count > 5) throw new Error("post-open-image-getter");
          }
          return Reflect.get(target, property, receiver);
        },
      },
    );

    const patch = control.preparePatch(input);

    expect(Object.fromEntries(reads)).toEqual({
      "input.imageId": 1,
      "input.exactSuccessor": 1,
      "input.deltas": 1,
      "exact.url": 1,
      "exact.hash": 1,
      "exact.kind": 1,
      "delta.url": 1,
      "delta.hash": 1,
      "delta.kind": 1,
    });
    expect(ledger.read("patch:1:img:hostile-input")?.state).toBe("open");
    patch.abort();
    expect(ledger.read("patch:1:img:hostile-input")?.state).toBe("aborted");
  });

  it("installs a local committed basis without rereading a hostile budget", () => {
    const ledger = createMemoryModulePreparationLedger();
    let armed = false;
    const reads = new Map<PropertyKey, number>();
    const budget = new Proxy(
      {
        mode: "size-sensitive" as const,
        moduleRecords: 4,
        emittedUtf8Bytes: 8,
      },
      {
        get(target, property, receiver) {
          reads.set(property, (reads.get(property) ?? 0) + 1);
          if (armed) throw new Error(`post-open-budget-getter:${String(property)}`);
          return Reflect.get(target, property, receiver);
        },
      },
    );
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget,
      estimate: () => Object.freeze({ moduleRecords: 1, emittedUtf8Bytes: 2 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger: ledger,
    });
    const patch = control.preparePatch({
      imageId: "img:hostile-budget-local",
      exactSuccessor: [libraryRef],
      deltas: [Object.freeze({ ...dynamicRef, kind: "delta" as const })],
    });
    const readsBeforeCommit = new Map(reads);
    armed = true;

    expect(patch.commit()).toEqual({ outcome: "committed" });
    expect(reads).toEqual(readsBeforeCommit);
    expect(ledger.read("patch:1:img:hostile-budget-local")?.state).toBe("committed");
    expect(control.installedExactImage()).toEqual({
      imageId: "img:hostile-budget-local",
      refs: [libraryRef],
      cost: { moduleRecords: 1, emittedUtf8Bytes: 2 },
    });
  });

  it("installs a peer-committed basis without rereading the original hostile budget", () => {
    const preparationLedger = createMemoryModulePreparationLedger();
    let armed = false;
    const budget = new Proxy(
      {
        mode: "size-sensitive" as const,
        moduleRecords: 4,
        emittedUtf8Bytes: 8,
      },
      {
        get(target, property, receiver) {
          if (armed) throw new Error(`post-peer-budget-getter:${String(property)}`);
          return Reflect.get(target, property, receiver);
        },
      },
    );
    const original = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget,
      estimate: () => Object.freeze({ moduleRecords: 1, emittedUtf8Bytes: 2 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger,
    });
    const input = Object.freeze({
      preparationId: "broker-prep:hostile-budget-peer",
      imageId: "img:hostile-budget-peer",
      refs: Object.freeze([libraryRef, coldRef]),
      context: "exact-successor" as const,
    });
    const originalHandle = original.control.prepareExactImage(input);
    const takeover = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({
        mode: "size-sensitive" as const,
        moduleRecords: 4,
        emittedUtf8Bytes: 8,
      }),
      estimate: () => Object.freeze({ moduleRecords: 1, emittedUtf8Bytes: 2 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
      preparationLedger,
    });
    armed = true;

    expect(takeover.control.commitExactImage(input.preparationId)).toEqual({
      outcome: "committed",
    });
    expect(originalHandle.abort()).toEqual({ outcome: "committed" });
    expect(original.control.installedExactImage()).toEqual({
      imageId: "img:hostile-budget-peer",
      refs: [libraryRef, coldRef],
      cost: { moduleRecords: 2, emittedUtf8Bytes: 4 },
    });
  });

  it("owns every retained broker-option descriptor at construction", async () => {
    let armed = false;
    const reads = new Map<string, number>();
    const observe = (key: string): void => {
      reads.set(key, (reads.get(key) ?? 0) + 1);
      if (armed) throw new Error(`post-construction-option-getter:${key}`);
    };
    const sharedLedger = createMemoryModulePreparationLedger();
    const preparationLedger = new Proxy(sharedLedger, {
      get(target, property, receiver) {
        if (
          property === "open" ||
          property === "read" ||
          property === "state" ||
          property === "terminate"
        ) {
          observe(`ledger.${String(property)}`);
        }
        return Reflect.get(target, property, receiver);
      },
    });
    const budget = new Proxy(
      {
        mode: "count-only" as const,
        moduleRecords: 4,
      },
      {
        get(target, property, receiver) {
          if (
            property === "mode" ||
            property === "moduleRecords" ||
            property === "emittedUtf8Bytes"
          ) {
            observe(`budget.${String(property)}`);
          }
          return Reflect.get(target, property, receiver);
        },
      },
    );
    const options = new Proxy(
      {
        nativeImport: async () => Object.freeze({ imported: true }),
        budget,
        estimate: () => Object.freeze({ moduleRecords: 1 }),
        resolveProjectNamespace: () => () => Object.freeze({ local: true }),
        preparationLedger,
      },
      {
        get(target, property, receiver) {
          if (
            property === "nativeImport" ||
            property === "budget" ||
            property === "estimate" ||
            property === "resolveProjectNamespace" ||
            property === "preparationLedger"
          )
            observe(`options.${String(property)}`);
          return Reflect.get(target, property, receiver);
        },
      },
    );
    const { broker, control } = createModuleBroker(options);
    armed = true;

    const exact = control.prepareExactImage({
      preparationId: "broker-prep:owned-options",
      imageId: "img:owned-options",
      refs: [libraryRef],
      context: "boot",
    });
    expect(exact.commit()).toEqual({ outcome: "committed" });
    await expect(
      broker.importServed(libraryRef, { imageId: "img:owned-options" }),
    ).resolves.toEqual({
      imported: true,
    });
    control.admitTable(
      importTable([
        Object.freeze({
          authoredSpecifier: "./owned-options",
          target: Object.freeze({
            kind: "project-namespace" as const,
            namespaceId: "ns:owned-options",
          }),
        }),
      ]),
      { imageId: "img:owned-options" },
    );
    await expect(
      broker.importAuthored({
        tableId,
        authoredSpecifier: "./owned-options",
      }),
    ).resolves.toEqual({ local: true });
    expect(Object.fromEntries(reads)).toEqual({
      "options.nativeImport": 1,
      "options.budget": 1,
      "options.estimate": 1,
      "options.resolveProjectNamespace": 1,
      "options.preparationLedger": 1,
      "budget.mode": 1,
      "budget.moduleRecords": 1,
      "budget.emittedUtf8Bytes": 1,
      "ledger.open": 1,
      "ledger.read": 1,
      "ledger.state": 1,
      "ledger.terminate": 1,
    });
  });

  it("owns one loaded history entry and deduplicates repeated imports", async () => {
    const namespace = Object.freeze({ boot: true });
    const nativeImport = vi.fn(async () => namespace);
    const { broker } = countBroker(nativeImport);

    await expect(broker.importServed(libraryRef, { imageId: "img:a" })).resolves.toBe(namespace);
    await expect(broker.importServed(libraryRef, { imageId: "img:a" })).resolves.toBe(namespace);

    expect(nativeImport).toHaveBeenCalledTimes(1);
    expect(broker.history()).toEqual([{ ref: libraryRef, status: "loaded" }]);
    expect(Object.isFrozen(broker.history())).toBe(true);
  });

  // Solid replays a hydrated memo under `subFetch`, which swaps the global `Promise` for an inert
  // mock whose `then` never calls back. An import first requested there is cached per URL, so it
  // must still settle, and a later import of that URL must too.
  it("a first import under the hydration Promise swap still settles, and so does a later one", async () => {
    class MockPromise {
      then() {
        return new MockPromise();
      }
      catch() {
        return new MockPromise();
      }
      finally() {
        return new MockPromise();
      }
      static resolve() {
        return new MockPromise();
      }
      static reject() {
        return new MockPromise();
      }
    }
    const namespace = Object.freeze({ lazy: true });
    const nativeImport = vi.fn(async () => namespace);
    const { broker } = countBroker(nativeImport);
    const RealPromise = Promise;
    let first: Promise<unknown>;
    let refused: Promise<unknown>;
    globalThis.Promise = MockPromise as unknown as PromiseConstructor;
    try {
      first = broker.importServed(libraryRef, { imageId: "img:a" });
      refused = broker.importServed({ ...libraryRef, hash: "b3:other" }, { imageId: "img:a" });
    } finally {
      globalThis.Promise = RealPromise;
    }
    expect(first).toBeInstanceOf(RealPromise);
    expect(refused).toBeInstanceOf(RealPromise);
    await expect(first).resolves.toBe(namespace);
    await expect(refused).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: { kind: "shape" },
    });
    await expect(broker.importServed(libraryRef, { imageId: "img:a" })).resolves.toBe(namespace);
    expect(nativeImport).toHaveBeenCalledTimes(1);
  });

  it("retains a dead reservation and refuses to retry its URL", async () => {
    const nativeImport = vi.fn(async () => {
      throw new Error("404");
    });
    const { broker } = countBroker(nativeImport);

    await expect(broker.importServed(libraryRef, { imageId: "img:a" })).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: { kind: "fetch", imageId: "img:a", fault: "client" },
    });
    await expect(broker.importServed(libraryRef, { imageId: "img:a" })).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: { kind: "dead-url", imageId: "img:a", fault: "client" },
    });

    expect(nativeImport).toHaveBeenCalledTimes(1);
    expect(broker.history()).toEqual([{ ref: libraryRef, status: "dead" }]);
  });

  it("names the browser's link error as the fetch refusal's cause, cut at 300 characters", async () => {
    const link = `The requested module '/m/lib.js' does not provide an export named 'setContext'`;
    const { broker } = countBroker(async () => {
      throw new SyntaxError(link);
    });
    await expect(broker.importServed(libraryRef, { imageId: "img:a" })).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      message: `KST_CLIENT_REVISION_DELIVERY_REFUSED: module broker fetch: ${link}`,
      params: { kind: "fetch", imageId: "img:a", fault: "client", cause: link },
    });
    const long = countBroker(async () => {
      throw new Error("x".repeat(400));
    }).broker;
    const refused = (await long
      .importServed(libraryRef, { imageId: "img:a" })
      .catch((e: unknown) => e)) as ModuleDeliveryRefusal;
    expect(refused.params.cause).toBe("x".repeat(300));
    // A thrown non-Error value has no cause.
    const thrown = countBroker(async () => {
      throw "plain";
    }).broker;
    const bare = (await thrown
      .importServed(libraryRef, { imageId: "img:a" })
      .catch((e: unknown) => e)) as ModuleDeliveryRefusal;
    expect(bare.params).toEqual({ kind: "fetch", imageId: "img:a", fault: "client" });
  });

  it("reserves synchronously so concurrent unique imports cannot overshoot", async () => {
    let resolveFirst!: (value: unknown) => void;
    const first = new Promise<unknown>((resolve) => {
      resolveFirst = resolve;
    });
    const nativeImport = vi.fn(() => first);
    const { broker } = countBroker(nativeImport, 1);

    const pending = broker.importServed(libraryRef, { imageId: "img:a" });
    await expect(broker.importServed(coldRef, { imageId: "img:a" })).rejects.toMatchObject({
      code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED",
      fault: "system",
      repair: {
        id: "reload-or-raise-client-module-budget",
        params: {
          context: "boot",
          limitingDimension: "module-records",
          retained: 1,
          requested: 1,
          budget: 1,
          reloadCanFit: false,
        },
      },
    });
    expect(nativeImport).toHaveBeenCalledTimes(1);

    resolveFirst(Object.freeze({ ok: true }));
    await pending;
  });

  it("refuses an oversized complete cold image before the first native import", () => {
    const nativeImport = vi.fn(async () => Object.freeze({}));

    let refusal: unknown;
    try {
      createModuleBroker({
        nativeImport,
        budget: Object.freeze({ mode: "count-only", moduleRecords: 1 }),
        estimate: () => Object.freeze({ moduleRecords: 1 }),
        resolveProjectNamespace: () => () => Object.freeze({}),
      }).control.prepareExactImage({
        preparationId: "prep:oversized:a",
        imageId: "img:a",
        refs: Object.freeze([libraryRef, coldRef]),
        context: "boot",
      });
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toMatchObject({
      code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED",
      repair: { params: { context: "boot", retained: 0, requested: 2, budget: 1 } },
    });
    expect(nativeImport).not.toHaveBeenCalled();
  });

  it("preflights an oversized exact successor before native import", () => {
    const nativeImport = vi.fn(async () => Object.freeze({}));
    const { control } = countBroker(nativeImport, 1);

    let refusal: unknown;
    try {
      control.prepareExactImage({
        preparationId: "prep:successor:b",
        imageId: "img:b",
        refs: [libraryRef, coldRef],
        context: "exact-successor",
      });
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toMatchObject({
      code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED",
      repair: {
        params: {
          context: "exact-successor",
          limitingDimension: "module-records",
          retained: 0,
          requested: 2,
          budget: 1,
          reloadCanFit: false,
        },
      },
    });
    expect(nativeImport).not.toHaveBeenCalled();
  });

  it("imports literal and computed specifiers only through an admitted table", async () => {
    const namespace = Object.freeze({ external: true });
    const nativeImport = vi.fn(async () => namespace);
    const { broker, control } = countBroker(nativeImport);
    control.admitTable(
      importTable([
        Object.freeze({
          authoredSpecifier: "pkg/literal",
          target: Object.freeze({ kind: "module" as const, ref: dynamicRef }),
        }),
        Object.freeze({
          authoredSpecifier: "pkg/computed",
          target: Object.freeze({ kind: "module" as const, ref: dynamicRef }),
        }),
      ]),
    );

    await expect(
      broker.importAuthored({
        tableId,
        authoredSpecifier: "pkg/literal",
      }),
    ).resolves.toBe(namespace);
    const computed = `pkg/${"computed"}`;
    await expect(broker.importAuthored({ tableId, authoredSpecifier: computed })).resolves.toBe(
      namespace,
    );

    expect(nativeImport).toHaveBeenCalledTimes(1);
  });

  it("refuses a missing authenticated table as KST_CLIENT_REVISION_DELIVERY_REFUSED before native import", async () => {
    const nativeImport = vi.fn(async () => Object.freeze({}));
    const { broker } = countBroker(nativeImport);

    await expect(
      broker.importAuthored({
        tableId,
        authoredSpecifier: "pkg/missing",
      }),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: { kind: "shape", imageId: "img:a", fault: "client" },
    });
    expect(nativeImport).not.toHaveBeenCalled();
  });

  it("freezes KST_DYNAMIC_IMPORT_NOT_ADMITTED for an exact target miss before native import", async () => {
    const nativeImport = vi.fn(async () => Object.freeze({}));
    const { broker, control } = countBroker(nativeImport);
    control.admitTable(importTable([]));

    let refusal: unknown;
    try {
      await broker.importAuthored({ tableId, authoredSpecifier: "pkg/not-admitted" });
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toMatchObject({
      code: "KST_DYNAMIC_IMPORT_NOT_ADMITTED",
      fault: "user",
      repair: {
        id: "choose-admitted-import-target",
        params: {
          importer: "src/main.tsx",
          authoredSpecifier: "pkg/not-admitted",
          tableId,
        },
      },
    });
    expect(Object.isFrozen(refusal)).toBe(true);
    expect(nativeImport).not.toHaveBeenCalled();
  });

  it("rejects duplicate table specifiers before admitting either target", () => {
    const nativeImport = vi.fn(async () => Object.freeze({}));
    const { control } = countBroker(nativeImport);
    const duplicate = Object.freeze({
      authoredSpecifier: "pkg/same",
      target: Object.freeze({ kind: "module" as const, ref: dynamicRef }),
    });

    let refusal: unknown;
    try {
      control.admitTable(importTable([duplicate, duplicate]));
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: { kind: "shape", imageId: "img:a", fault: "client" },
    });
    expect(nativeImport).not.toHaveBeenCalled();
  });

  it("refuses a malformed authenticated target before admitting its table", async () => {
    const nativeImport = vi.fn(async () => Object.freeze({}));
    const { broker, control } = countBroker(nativeImport);
    const malformed = importTable([
      Object.freeze({
        authoredSpecifier: "pkg/bad",
        target: Object.freeze({ kind: "module", ref: null }),
      }) as unknown as AdmittedDynamicImportTable["entries"][number],
    ]);

    let refusal: unknown;
    try {
      control.admitTable(malformed);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: { kind: "shape", imageId: "img:a", fault: "client" },
    });
    await expect(
      broker.importAuthored({
        tableId,
        authoredSpecifier: "pkg/bad",
      }),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: { kind: "shape", imageId: "img:a", fault: "client" },
    });
    expect(nativeImport).not.toHaveBeenCalled();
  });

  it("resolves an own entry named like an object prototype", async () => {
    const namespace = Object.freeze({ own: true });
    const nativeImport = vi.fn(async () => namespace);
    const { broker, control } = countBroker(nativeImport);
    control.admitTable(
      importTable([
        Object.freeze({
          authoredSpecifier: "toString",
          target: Object.freeze({ kind: "module" as const, ref: dynamicRef }),
        }),
      ]),
    );

    await expect(broker.importAuthored({ tableId, authoredSpecifier: "toString" })).resolves.toBe(
      namespace,
    );
    expect(nativeImport).toHaveBeenCalledTimes(1);
  });

  it("lowers an admitted project namespace without spending a native record", async () => {
    const namespace = Object.freeze({ local: true });
    const nativeImport = vi.fn(async () => Object.freeze({}));
    const resolveProjectNamespace = vi.fn(() => () => namespace);
    const { broker, control } = createModuleBroker({
      nativeImport,
      budget: Object.freeze({ mode: "count-only", moduleRecords: 1 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace,
    });
    control
      .prepareExactImage({
        preparationId: "prep:dynamic:a",
        imageId: "img:a",
        refs: [libraryRef],
        context: "boot",
      })
      .commit();
    control.admitTable(
      importTable([
        Object.freeze({
          authoredSpecifier: "./local",
          target: Object.freeze({ kind: "project-namespace" as const, namespaceId: "ns:local" }),
        }),
      ]),
    );

    await expect(broker.importAuthored({ tableId, authoredSpecifier: "./local" })).resolves.toBe(
      namespace,
    );
    expect(resolveProjectNamespace).toHaveBeenCalledWith("ns:local");
    expect(nativeImport).not.toHaveBeenCalled();
    expect(broker.history()).toEqual([]);
  });

  it("refuses an authored module over the live budget and reports when fresh boot fits", async () => {
    const nativeImport = vi.fn(async (url: string) => Object.freeze({ url }));
    const { broker, control } = countBroker(nativeImport, 2);
    control
      .prepareExactImage({
        preparationId: "prep:table:a",
        imageId: "img:a",
        refs: [libraryRef],
        context: "boot",
      })
      .commit();
    await broker.importServed(libraryRef, { imageId: "img:a" });
    await broker.importServed(coldRef, { imageId: "img:a" });
    control.admitTable(
      importTable([
        Object.freeze({
          authoredSpecifier: "pkg/dynamic",
          target: Object.freeze({ kind: "module" as const, ref: dynamicRef }),
        }),
      ]),
    );

    await expect(
      broker.importAuthored({
        tableId,
        authoredSpecifier: "pkg/dynamic",
      }),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED",
      fault: "system",
      repair: {
        id: "reload-or-raise-client-module-budget",
        params: {
          context: "authored-dynamic",
          limitingDimension: "module-records",
          retained: 2,
          requested: 1,
          budget: 2,
          reloadCanFit: true,
        },
      },
    });
    expect(nativeImport).toHaveBeenCalledTimes(2);
  });

  it("enforces both size-sensitive ceilings and reports the actual limiting dimension", async () => {
    const nativeImport = vi.fn(async () => Object.freeze({}));
    const { broker } = createModuleBroker({
      nativeImport,
      budget: Object.freeze({
        mode: "size-sensitive" as const,
        moduleRecords: 3,
        emittedUtf8Bytes: 4,
      }),
      estimate: (ref) =>
        Object.freeze({
          moduleRecords: 1,
          emittedUtf8Bytes: ref.url === dynamicRef.url ? 3 : 2,
        }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });

    await broker.importServed(libraryRef, { imageId: "img:a" });
    await broker.importServed(coldRef, { imageId: "img:a" });
    await expect(broker.importServed(dynamicRef, { imageId: "img:a" })).rejects.toMatchObject({
      code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED",
      repair: {
        params: {
          limitingDimension: "emitted-utf8-bytes",
          retained: 4,
          requested: 3,
          budget: 4,
        },
      },
    });
    expect(nativeImport).toHaveBeenCalledTimes(2);
  });

  it("updates the reload basis only when the exact-image transaction commits", async () => {
    const nativeImport = vi.fn(async () => Object.freeze({}));
    const { broker, control } = createModuleBroker({
      nativeImport,
      budget: Object.freeze({
        mode: "size-sensitive" as const,
        moduleRecords: 10,
        emittedUtf8Bytes: 4,
      }),
      estimate: (ref) =>
        Object.freeze({
          moduleRecords: 1,
          emittedUtf8Bytes: ref.url === dynamicRef.url ? 1 : ref.url === coldRef.url ? 3 : 1,
        }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });
    control
      .prepareExactImage({
        preparationId: "prep:size:a",
        imageId: "img:a",
        refs: [libraryRef],
        context: "boot",
      })
      .commit();
    const aborted = control.prepareExactImage({
      preparationId: "prep:size:b-abort",
      imageId: "img:b",
      refs: [libraryRef, coldRef],
      context: "exact-successor",
    });
    aborted.abort();
    expect(control.installedExactImage()).toMatchObject({ imageId: "img:a" });

    const committed = control.prepareExactImage({
      preparationId: "prep:size:b-commit",
      imageId: "img:b",
      refs: [libraryRef, coldRef],
      context: "exact-successor",
    });
    committed.commit();
    expect(control.installedExactImage()).toMatchObject({ imageId: "img:b" });

    await broker.importServed(libraryRef, { imageId: "img:b" });
    await broker.importServed(coldRef, { imageId: "img:b" });
    control.admitTable(
      importTable([
        { authoredSpecifier: "pkg/dynamic", target: { kind: "module", ref: dynamicRef } },
      ]),
    );
    await expect(
      broker.importAuthored({ tableId, authoredSpecifier: "pkg/dynamic" }),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED",
      repair: { params: { context: "authored-dynamic", reloadCanFit: false } },
    });
  });

  it("carries image and slot attribution on every broker KST_CLIENT_REVISION_DELIVERY_REFUSED shape", async () => {
    const nativeImport = vi.fn(async () => {
      throw new Error("no module");
    });
    const { broker, control } = countBroker(nativeImport);
    control
      .prepareExactImage({
        preparationId: "prep:attribution:a",
        imageId: "img:a",
        refs: [libraryRef],
        context: "boot",
      })
      .commit();

    await expect(
      broker.importServed(libraryRef, { imageId: "img:a", slot: "slot:a" }),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: { kind: "fetch", imageId: "img:a", fault: "client", slot: "slot:a" },
    });
    await expect(
      broker.importAuthored({ tableId, authoredSpecifier: "pkg/missing" }),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: { kind: "shape", imageId: "img:a", fault: "client" },
    });
  });

  it("exposes complete cold and delta cost pairs without naming a delta an exact successor", () => {
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({
        mode: "size-sensitive" as const,
        moduleRecords: 8,
        emittedUtf8Bytes: 20,
      }),
      estimate: (ref) =>
        Object.freeze({ moduleRecords: 1, emittedUtf8Bytes: ref.url === coldRef.url ? 7 : 3 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });
    control
      .prepareExactImage({
        preparationId: "prep:cost:a",
        imageId: "img:a",
        refs: [libraryRef],
        context: "boot",
      })
      .commit();

    expect(
      control.patchCostHandoff({
        exactSuccessor: [libraryRef, coldRef],
        deltas: [dynamicRef],
      }),
    ).toEqual({
      exactSuccessor: { moduleRecords: 2, emittedUtf8Bytes: 10 },
      deltas: { moduleRecords: 1, emittedUtf8Bytes: 3 },
    });
  });

  it("selects an equal-cost delta and installs its exact image only on commit", () => {
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });
    control
      .prepareExactImage({
        preparationId: "prep:equal:a",
        imageId: "img:a",
        refs: [libraryRef],
        context: "boot",
      })
      .commit();

    const patch = control.preparePatch({
      imageId: "img:b",
      exactSuccessor: [libraryRef],
      deltas: [dynamicRef],
    });

    expect(patch.disposition).toBe("delta");
    expect(patch.costs).toEqual({
      exactSuccessor: { moduleRecords: 1 },
      deltas: { moduleRecords: 1 },
    });
    expect(control.installedExactImage()?.imageId).toBe("img:a");
    patch.commit();
    expect(control.installedExactImage()?.imageId).toBe("img:b");
  });

  it("selects exact reload for a patch that recreates a class scope, whatever the delta costs", () => {
    // The loader sets the mark for any selected class-scope delta, also when the class text did
    // not change (another statement of its file, a cycle partner): the scope still runs again.
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 4 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });
    control
      .prepareExactImage({
        preparationId: "prep:class:a",
        imageId: "img:a",
        refs: [libraryRef],
        context: "boot",
      })
      .commit();
    const input = { exactSuccessor: [libraryRef], deltas: [dynamicRef] };

    const unmarked = control.preparePatch({ imageId: "img:b", ...input });
    expect(unmarked.disposition).toBe("delta");
    unmarked.abort();
    const marked = control.preparePatch({ imageId: "img:c", ...input, recreatesClassScope: true });
    expect(marked.disposition).toBe("exact-reload");
    expect(marked.costs).toEqual(unmarked.costs);
    marked.abort();
    expect(() =>
      control.preparePatch({
        imageId: "img:d",
        ...input,
        recreatesClassScope: false as unknown as true,
      }),
    ).toThrow(/patch-preparation-missing-or-invalid/);
  });

  it("applies a many-slot delta in place against a merged cold image while it fits the budget", async () => {
    // The project document's production configuration: count-only, one record per URL. Its
    // exact successor is runtime + ecosystem library + one merged cold module (3 records), so a
    // record-count comparison would reload on any release with 4+ changed slot modules.
    const ecosystemRef = Object.freeze({
      url: "/m/b3-ecosystem.js",
      hash: "b3:ecosystem",
      kind: "library" as const,
    });
    const exact = [libraryRef, ecosystemRef, coldRef];
    const nativeImport = vi.fn(async () => Object.freeze({}));
    const { broker, control } = createModuleBroker({
      nativeImport,
      budget: Object.freeze({
        mode: "count-only" as const,
        moduleRecords: Math.max(4096, exact.length),
      }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });
    control
      .prepareExactImage({
        preparationId: "prep:many:a",
        imageId: "img:a",
        refs: exact,
        context: "boot",
      })
      .commit();
    for (const ref of exact) await broker.importServed(ref, { imageId: "img:a" });

    const deltas = Array.from({ length: 6 }, (_, index) =>
      Object.freeze({
        url: `/m/b3-slot-${index}.js`,
        hash: `b3:slot-${index}`,
        kind: "delta" as const,
      }),
    );
    const patch = control.preparePatch({
      imageId: "img:b",
      exactSuccessor: [
        libraryRef,
        ecosystemRef,
        Object.freeze({ ...coldRef, url: "/m/b3-cold-b.js", hash: "b3:cold-b" }),
      ],
      deltas,
    });

    expect(patch.disposition).toBe("delta");
    expect(patch.costs).toEqual({
      exactSuccessor: { moduleRecords: 3 },
      deltas: { moduleRecords: 6 },
    });
    for (const ref of deltas) await broker.importServed(ref, { imageId: "img:b", slot: ref.hash });
    patch.commit();
    expect(control.installedExactImage()?.imageId).toBe("img:b");
  });

  it("still selects exact reload when a many-slot delta would exhaust the retained budget", async () => {
    const { broker, control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 6 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });
    control
      .prepareExactImage({
        preparationId: "prep:exhaust:a",
        imageId: "img:a",
        refs: [libraryRef, coldRef],
        context: "boot",
      })
      .commit();
    await broker.importServed(libraryRef, { imageId: "img:a" });
    await broker.importServed(coldRef, { imageId: "img:a" });
    const deltas = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        Object.freeze({
          url: `/m/b3-exhaust-${index}.js`,
          hash: `b3:exhaust-${index}`,
          kind: "delta" as const,
        }),
      );

    // 2 retained + 4 additions = 6 fits; 2 + 5 does not.
    const fits = control.preparePatch({
      imageId: "img:b",
      exactSuccessor: [libraryRef, coldRef],
      deltas: deltas(4),
    });
    expect(fits.disposition).toBe("delta");
    fits.abort();
    const exhausted = control.preparePatch({
      imageId: "img:c",
      exactSuccessor: [libraryRef, coldRef],
      deltas: deltas(5),
    });
    expect(exhausted.disposition).toBe("exact-reload");
    exhausted.abort();
    expect(control.installedExactImage()?.imageId).toBe("img:a");
  });

  it("prices size-sensitive economics by bytes, not by record count", () => {
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({
        mode: "size-sensitive" as const,
        moduleRecords: 16,
        emittedUtf8Bytes: 1_000,
      }),
      estimate: (ref) =>
        Object.freeze({ moduleRecords: 1, emittedUtf8Bytes: ref.kind === "delta" ? 5 : 100 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });
    control
      .prepareExactImage({
        preparationId: "prep:bytes:a",
        imageId: "img:a",
        refs: [libraryRef],
        context: "boot",
      })
      .commit();
    const deltas = Array.from({ length: 4 }, (_, index) =>
      Object.freeze({
        url: `/m/b3-bytes-${index}.js`,
        hash: `b3:bytes-${index}`,
        kind: "delta" as const,
      }),
    );

    const patch = control.preparePatch({
      imageId: "img:b",
      exactSuccessor: [libraryRef, coldRef],
      deltas,
    });

    expect(patch.costs).toEqual({
      exactSuccessor: { moduleRecords: 2, emittedUtf8Bytes: 200 },
      deltas: { moduleRecords: 4, emittedUtf8Bytes: 20 },
    });
    expect(patch.disposition).toBe("delta");
    patch.abort();
  });

  it("selects exact reload when a size-sensitive delta carries more bytes than the cold image", () => {
    const exactOnly = Object.freeze({
      url: "/m/b3-exact-only.js",
      hash: "b3:exact-only",
      kind: "cold-revision" as const,
    });
    const deltaOnly = Object.freeze({
      url: "/m/b3-delta-only.js",
      hash: "b3:delta-only",
      kind: "delta" as const,
    });
    const { control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({
        mode: "size-sensitive" as const,
        moduleRecords: 8,
        emittedUtf8Bytes: 30,
      }),
      estimate: (ref) =>
        Object.freeze({
          moduleRecords: ref.url === deltaOnly.url ? 1 : 2,
          emittedUtf8Bytes: ref.url === deltaOnly.url ? 12 : 10,
        }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });
    control
      .prepareExactImage({
        preparationId: "prep:incomparable:a",
        imageId: "img:a",
        refs: [libraryRef],
        context: "boot",
      })
      .commit();

    const patch = control.preparePatch({
      imageId: "img:b",
      exactSuccessor: [exactOnly],
      deltas: [deltaOnly],
    });

    expect(patch.disposition).toBe("exact-reload");
    patch.abort();
    expect(control.installedExactImage()?.imageId).toBe("img:a");
  });

  it("selects exact reload when a cheaper delta does not fit the remaining document budget", async () => {
    const { broker, control } = createModuleBroker({
      nativeImport: async () => Object.freeze({}),
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 2 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });
    control
      .prepareExactImage({
        preparationId: "prep:remaining:a",
        imageId: "img:a",
        refs: [libraryRef],
        context: "boot",
      })
      .commit();
    await broker.importServed(libraryRef, { imageId: "img:a" });
    await broker.importServed(coldRef, { imageId: "img:a" });

    const patch = control.preparePatch({
      imageId: "img:b",
      exactSuccessor: [libraryRef, coldRef],
      deltas: [dynamicRef],
    });

    expect(patch.disposition).toBe("exact-reload");
    expect(control.installedExactImage()?.imageId).toBe("img:a");
  });

  it("refuses an over-budget exact patch image with complete typed KST_CLIENT_MODULE_BUDGET_EXCEEDED repair before import", () => {
    const nativeImport = vi.fn(async () => Object.freeze({}));
    const { control } = createModuleBroker({
      nativeImport,
      budget: Object.freeze({ mode: "count-only" as const, moduleRecords: 1 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });

    expect(() =>
      control.preparePatch({
        imageId: "img:b",
        exactSuccessor: [libraryRef, coldRef],
        deltas: [dynamicRef],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED",
        fault: "system",
        repair: {
          id: "reload-or-raise-client-module-budget",
          params: {
            context: "exact-successor",
            limitingDimension: "module-records",
            retained: 0,
            requested: 2,
            budget: 1,
            reloadCanFit: false,
          },
        },
      }),
    );
    expect(nativeImport).not.toHaveBeenCalled();
  });
});
