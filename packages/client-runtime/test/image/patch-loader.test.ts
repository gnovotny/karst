import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
// @vitest-environment jsdom

import { createInvocationTransportPort } from "@karst/client-runtime";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { isPermanentReactiveHalt } from "solid-js/instrument";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const errorHandlerProbe = vi.hoisted(() => ({
  active: false,
  installs: 0,
  uninstalls: 0,
  reset() {
    this.active = false;
    this.installs = 0;
    this.uninstalls = 0;
  },
}));

vi.mock("../../src/image/unhandled-error", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/image/unhandled-error")>();
  return {
    ...actual,
    installClientExecutionErrorHandler: () => {
      if (errorHandlerProbe.active) {
        throw new Error("test error handler already installed");
      }
      errorHandlerProbe.active = true;
      errorHandlerProbe.installs += 1;
      let uninstalled = false;
      return {
        uninstall() {
          if (uninstalled) return;
          uninstalled = true;
          errorHandlerProbe.active = false;
          errorHandlerProbe.uninstalls += 1;
        },
      };
    },
  };
});

vi.mock("../../src/image/patch-transaction", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/image/patch-transaction")>();
  return {
    ...actual,
    beginPatch: (
      writeSet: PatchWriteSet,
      opts: { store: ClientExecutionContext },
    ): PatchTransaction => {
      const pending = new Set<SlotId>([...writeSet.write, ...writeSet.add]);
      const landed: SlotId[] = [];
      const failed: SlotId[] = [];
      let settle: ((value: { landed: SlotId[]; failed: SlotId[] }) => void) | undefined;
      const settled =
        pending.size === 0
          ? Promise.resolve({ landed, failed })
          : new Promise<{ landed: SlotId[]; failed: SlotId[] }>((resolve) => {
              settle = resolve;
            });
      const finish = () => {
        if (pending.size === 0) settle?.({ landed: [...landed], failed: [...failed] });
      };
      return {
        view: opts.store,
        land(slot) {
          if (pending.delete(slot)) landed.push(slot);
          finish();
        },
        fail(slot) {
          if (pending.delete(slot)) failed.push(slot);
          finish();
        },
        pending,
        settled,
        reserveAdded() {
          /* live mock already applied */
        },
        commit() {
          /* live mock already applied */
        },
        abort() {
          /* nothing to drop */
        },
      };
    },
  };
});

import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientDataUrl,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  type ClientPatchPolicyPort,
  type ClientExactReloadPreparation,
  type PatchManifest,
  type ReleaseImageId,
  type ReloadScopeId,
  type RevisionManifest,
  type SlotId,
} from "@karst/atlas";

import { ClientCommitSettlementError, ClientExecutionError } from "../../src/image/faults";
import { prepareClientPatchHandle } from "../../src/image/client-installation";
import {
  MANAGED_QUERY_READ_BINDER,
  NATIVE_ROUTER_QUERY_BINDER,
  type BeginNativeRouterQueryBindings,
} from "../../src/image-shared/module-execution";
import { KST_ACTIVATION_TRANSACTION_FAILED } from "../../src/image/patch-codes";
import { RELOAD_CONTINUITY_POLICY_ID } from "../../src/image/reload-carry";
import {
  applyReservedPatch,
  createPatchLoader,
  LoaderFailure,
  moduleBrokerDiagnostic,
  type LoaderDiagnostic,
  type PatchLoader,
} from "../../src/image/patch-loader";
import { createServerIdentityCell } from "../../src/image/server-identities";
import { serverIdentities } from "./server-identities-fixture";
import {
  bootClientRevision,
  enqueueClientTask,
  resetBootState,
  type ClientBootPorts,
} from "../../src/image/boot";
import type { PatchTransaction, PatchWriteSet } from "../../src/image/patch-transaction";
import type { InterpretedSlotSuccessor } from "../../src/interpreted-slot-successor";
import {
  currentClient,
  installClientExecution,
  type ClientExecutionContext,
  type ClientModuleExecutionContext,
} from "../../src/image/install";
import { resolveSite } from "../../src/image/sites";
import { installClientReactiveJournal } from "../../src/image/reactive-journal";

type JournalModule = typeof import("../../../solid-kernel/types/signals/src/wiring/journal.js");
const JOURNAL_MODULE = "../../../solid-kernel/signals/src/wiring/journal.js";

const hash = (digit: string): string => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
function journalConfig<const BudgetExceeded>(budgetExceeded: BudgetExceeded) {
  return Object.freeze({
    limits: Object.freeze({
      closedTransactions: 10_000,
      retainedBytes: 8 * 1024 * 1024,
      activeTransactionBytes: 4 * 1024 * 1024,
    }),
    canonicalInspection: Object.freeze({
      ownKeys(value: object, maximumKeys: number) {
        const keys = Reflect.ownKeys(value);
        return keys.length <= maximumKeys ? keys : budgetExceeded;
      },
      bigintToString(value: bigint, maximumCodeUnits: number) {
        const spelling = String(value);
        return spelling.length <= maximumCodeUnits ? spelling : budgetExceeded;
      },
    }),
    emit: () => undefined,
  });
}
const IMAGE_A = asReleaseImageId(hash("1"));
const IMAGE_B = asReleaseImageId(hash("2"));
const IMAGE_C = asReleaseImageId(hash("3"));
const IMAGE_D = asReleaseImageId(hash("4"));
const IMAGE_E = asReleaseImageId(hash("5"));
const LIBRARY_HASH = hash("a");
const SLOT_A: SlotId = "app/main.tsx#A";
const SLOT_B: SlotId = "app/main.tsx#B";
const SLOT_C: SlotId = "app/main.tsx#C";

function delta(slot: SlotId, contentHash: string, retryOf?: string) {
  return {
    slot,
    url: clientModuleUrl(contentHash),
    hash: contentHash,
    ...(retryOf === undefined ? {} : { retryOf }),
  };
}

function manifest(
  imageId: ReleaseImageId,
  predecessorImageId: ReleaseImageId,
  deltas: PatchManifest["deltas"],
  over: Partial<PatchManifest> = {},
): PatchManifest {
  const projectId =
    over.projectId ?? (`npr2_b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as `npr2_b3:${string}`);
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: {
      sessionId: "session",
      walEpoch: "epoch",
      seq: 1,
      projectId: projectId as `npr2_b3:${string}`,
    },
    acceptedRevisionId: `apr2_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    acceptedTransitionId: `apt3_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    correspondenceId: `pci1_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    rosterId: `b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  });
  return admitPatchManifest({
    imageId,
    compilerExecutionId: imageId,
    projectId,
    library: [{ url: clientModuleUrl(LIBRARY_HASH), hash: LIBRARY_HASH }],
    cold: { url: clientModuleUrl(hash("f")), hash: hash("f") },
    entry: SLOT_A,
    ecosystemTouched: [],
    predecessorImageId,
    deltas,
    removed: [],
    sourceTarget,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId,
      predecessorImageId,
      bindings: [],
      renames: [],
      disposals: [],
    }),
    signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, predecessorImageId),
    ...over,
  });
}

const sitePath = (...sites: string[]) => sites.map((id) => ({ kind: "site" as const, site: id }));

/** `m` with its application plan's renames and disposals replaced. */
function withApplicationPlan(
  m: PatchManifest,
  plan: Pick<PatchManifest["applicationPlan"], "renames" | "disposals">,
): PatchManifest {
  return admitPatchManifest({
    ...m,
    applicationPlan: currentClientApplicationPlanV1({ ...m.applicationPlan, ...plan }),
  });
}

function coldManifest(imageId: ReleaseImageId, coldHash: string): RevisionManifest {
  // `RevisionManifest` has no `executor`, and `bootOnce` now
  // refuses a frame that carries it, so the COLD builder drops it too — the cast
  // it needed is gone with the field.
  return {
    imageId,
    projectId: "todo",
    library: [{ url: clientModuleUrl(LIBRARY_HASH), hash: LIBRARY_HASH }],
    cold: { url: clientModuleUrl(coldHash), hash: coldHash },
    entry: SLOT_A,
    ecosystemTouched: [],
  };
}

function moduleFor(slot: SlotId): unknown {
  return {
    default(client: ClientExecutionContext) {
      client._$define(slot, () => slot);
    },
  };
}

function managedQueryPlan(occurrence = "query-patch-use") {
  return {
    admission: {
      queryId: "query-patch",
      arguments: { elements: [] },
      result: { kind: "string" },
    },
    options: {
      owner: SLOT_A,
      occurrence,
      target: { queryId: "query-patch" },
    },
  } as const;
}

function failClosedInvocation(): ClientBootPorts["invocation"] {
  return createInvocationTransportPort(async () =>
    Object.freeze({
      ok: false as const,
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE" as const,
      fault: "system" as const,
      message: "fail-closed invocation port must not accept",
      repair: Object.freeze({
        id: "retry-after" as const,
        params: Object.freeze({ phase: "pre-accept" as const }),
      }),
    }),
  );
}

function brokerFor(
  importModule: (url: string) => Promise<unknown>,
): ClientBootPorts["moduleBroker"] {
  return Object.freeze({
    importServed: (ref: Parameters<ClientBootPorts["moduleBroker"]["importServed"]>[0]) =>
      importModule(ref.url),
    importAuthored: async () => {
      throw new Error("no authored dynamic import table in this harness");
    },
  });
}

type BeginCall = {
  readonly writeSet: PatchWriteSet;
  readonly applicationPlan?: Pick<PatchManifest["applicationPlan"], "renames" | "disposals">;
};

type Harness = {
  readonly loader: PatchLoader;
  readonly imports: string[];
  readonly reports: LoaderDiagnostic[];
  readonly beginCalls: BeginCall[];
  readonly lands: Array<{ slot: SlotId; body: unknown }>;
  readonly failures: LoaderFailure[];
  readonly modules: Map<string, unknown>;
  readonly importModule: ReturnType<typeof vi.fn>;
  readonly patchAborts: ReturnType<typeof vi.fn>;
};

function harness(
  over: {
    initialImageId?: ReleaseImageId;
    initialLibraryKey?: string;
    initialProjectNamespaces?: PatchManifest["projectNamespaces"];
    initialSlotHashes?: ReadonlyMap<SlotId, string>;
    initialClassScopes?: readonly SlotId[];
    importModule?: (url: string) => Promise<unknown>;
    installErrorHandler?: () => { uninstall(): void };
    throwOnCommit?: unknown;
    replayPredecessor?: () => void;
    patchPolicy?: ClientPatchPolicyPort;
    report?: (diagnostic: LoaderDiagnostic) => void;
    beginNativeRouterQueryBindings?: BeginNativeRouterQueryBindings;
    /** Records `begin`, `commit` and `reveal-start` (the loader's `onRevealStart`) in order. */
    events?: string[];
    /** Records each `onRevealStart` successor payload (undefined for a live apply). */
    successors?: unknown[];
  } = {},
): Harness {
  const imports: string[] = [];
  const reports: LoaderDiagnostic[] = [];
  const beginCalls: BeginCall[] = [];
  const lands: Array<{ slot: SlotId; body: unknown }> = [];
  const failures: LoaderFailure[] = [];
  const modules = new Map<string, unknown>();
  const patchAborts = vi.fn();

  const importModule = vi.fn(async (url: string) => {
    imports.push(url);
    if (over.importModule !== undefined) return over.importModule(url);
    if (!modules.has(url)) throw new Error(`missing module: ${url}`);
    const value = modules.get(url);
    if (value instanceof Error) throw value;
    return value;
  });

  const beginPatch = vi.fn(
    (
      writeSet: PatchWriteSet,
      opts: {
        store: ClientExecutionContext;
        applicationPlan?: BeginCall["applicationPlan"];
        onRevealFailure?: () => void;
      },
    ): PatchTransaction => {
      beginCalls.push({ writeSet, applicationPlan: opts.applicationPlan });
      over.events?.push("begin");
      const pending = new Set<SlotId>([...writeSet.write, ...writeSet.add]);
      const landed: SlotId[] = [];
      const failed: SlotId[] = [];
      let settle: ((value: { landed: SlotId[]; failed: SlotId[] }) => void) | undefined;
      const settled =
        pending.size === 0
          ? Promise.resolve({ landed, failed })
          : new Promise<{ landed: SlotId[]; failed: SlotId[] }>((resolve) => {
              settle = resolve;
            });
      const finish = () => {
        if (pending.size === 0) settle?.({ landed: [...landed], failed: [...failed] });
      };
      return {
        view: opts.store,
        land(slot, body) {
          lands.push({ slot, body });
          if (pending.delete(slot)) landed.push(slot);
          finish();
        },
        fail(slot, error) {
          failures.push(error);
          if (pending.delete(slot)) failed.push(slot);
          finish();
        },
        pending,
        settled,
        reserveAdded() {
          over.events?.push("reserve");
        },
        commit() {
          over.events?.push("commit");
          if (over.throwOnCommit !== undefined) {
            if (over.replayPredecessor !== undefined) {
              opts.onRevealFailure?.();
              over.replayPredecessor();
            }
            throw over.throwOnCommit;
          }
        },
        abort: patchAborts,
      };
    },
  );

  const dead = new Set<string>();
  const loader = createPatchLoader({
    initialImageId: over.initialImageId ?? IMAGE_A,
    libraryReloadRequired: (m) =>
      m.library.map((ref) => ref.hash).join(",") !== (over.initialLibraryKey ?? LIBRARY_HASH),
    initialProjectNamespaces: over.initialProjectNamespaces,
    initialSlotHashes: over.initialSlotHashes,
    initialClassScopes: over.initialClassScopes,
    moduleBroker: Object.freeze({
      async importServed(
        ref: Parameters<ClientBootPorts["moduleBroker"]["importServed"]>[0],
        attribution: Parameters<ClientBootPorts["moduleBroker"]["importServed"]>[1],
      ) {
        if (dead.has(ref.url)) {
          throw Object.freeze({
            code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
            fault: "system",
            repairId: "report-system-fault",
            params: Object.freeze({
              kind: "dead-url",
              imageId: attribution.imageId,
              fault: "client",
              ...(attribution.slot === undefined ? {} : { slot: attribution.slot }),
            }),
          });
        }
        try {
          return await importModule(ref.url);
        } catch {
          dead.add(ref.url);
          throw Object.freeze({
            code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
            fault: "system",
            repairId: "report-system-fault",
            params: Object.freeze({
              kind: "fetch",
              imageId: attribution.imageId,
              fault: "client",
              ...(attribution.slot === undefined ? {} : { slot: attribution.slot }),
            }),
          });
        }
      },
    }),
    report: (diagnostic) => {
      reports.push(diagnostic);
      over.report?.(diagnostic);
    },
    patchPolicy: over.patchPolicy,
    beginPatch,
    installErrorHandler: over.installErrorHandler ?? (() => ({ uninstall: () => undefined })),
    beginNativeRouterQueryBindings: over.beginNativeRouterQueryBindings,
    ...(over.events === undefined
      ? {}
      : {
          onRevealStart: (successor) => {
            over.events!.push("reveal-start");
            over.successors?.push(successor);
          },
        }),
  });
  return {
    loader,
    imports,
    reports,
    beginCalls,
    lands,
    failures,
    modules,
    importModule,
    patchAborts,
  };
}

function defineLive(...slots: SlotId[]): void {
  for (const slot of slots) currentClient()._$define(slot, () => slot);
}

beforeEach(() => {
  resetBootState();
  errorHandlerProbe.reset();
  try {
    currentClient().dispose();
  } catch {
    // No client has been installed yet.
  }
  installClientExecution();
});

afterEach(() => {
  try {
    currentClient().dispose();
  } catch {
    // A test may have disposed the client itself.
  }
  resetBootState();
  errorHandlerProbe.reset();
});

describe("createPatchLoader", () => {
  it("has no bare reload option", () => {
    type HasReload = "reload" extends keyof Parameters<typeof createPatchLoader>[0] ? true : false;
    const hasReload: HasReload = false;
    expect(hasReload).toBe(false);
  });

  it("routes delta imports through the shared module broker", async () => {
    defineLive(SLOT_A);
    const d = delta(SLOT_A, hash("b"));
    const importServed = vi.fn(
      async (ref: { readonly url: string; readonly hash: string; readonly kind: "delta" }) => {
        expect(ref).toEqual({ url: d.url, hash: d.hash, kind: "delta" });
        return moduleFor(SLOT_A);
      },
    );
    const loader = createPatchLoader({
      initialImageId: IMAGE_A,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== LIBRARY_HASH,
      importModule: async () => {
        throw new Error("legacy importer must not run");
      },
      moduleBroker: {
        importServed,
        importAuthored: async () => {
          throw new Error("no authored dynamic import table in this harness");
        },
        history: () => [],
      },
      report: vi.fn(),
      installErrorHandler: () => ({ uninstall: () => undefined }),
    } as Parameters<typeof createPatchLoader>[0] & {
      readonly moduleBroker: {
        importServed(ref: {
          readonly url: string;
          readonly hash: string;
          readonly kind: "delta";
        }): Promise<unknown>;
        history(): readonly [];
      };
    });

    const result = await loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [d]));

    expect(result).toEqual({ landed: [SLOT_A], failed: [] });
    expect(importServed).toHaveBeenCalledOnce();
    loader.dispose();
  });

  it("routes cold boot library and revision imports through the shared module broker", async () => {
    const initial = coldManifest(IMAGE_A, hash("f"));
    const importServed = vi.fn(
      async (ref: {
        readonly url: string;
        readonly hash: string;
        readonly kind: "library" | "cold-revision" | "delta" | "authored-dynamic";
      }) => (ref.kind === "cold-revision" ? moduleFor(SLOT_A) : {}),
    );
    const ports = {
      mount: document.createElement("main"),
      report: vi.fn(),
      invocation: failClosedInvocation(),
      importModule: async () => {
        throw new Error("legacy importer must not run");
      },
      moduleBroker: {
        importServed,
        importAuthored: async () => {
          throw new Error("no authored dynamic import table in this harness");
        },
        history: () => [],
      },
    } as ClientBootPorts & {
      readonly moduleBroker: {
        importServed: typeof importServed;
        importAuthored(
          request: Parameters<ClientBootPorts["moduleBroker"]["importAuthored"]>[0],
        ): Promise<unknown>;
        history(): readonly [];
      };
    };

    await bootClientRevision(initial, ports);

    expect(importServed.mock.calls.map(([ref]) => ref)).toEqual([
      { ...initial.library[0], kind: "library" },
      { ...initial.cold, kind: "cold-revision" },
    ]);
  });

  it("(a) remembers a rejected URL and refuses it later without another importer call", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const failedDelta = delta(SLOT_A, hash("b"));
    h.modules.set(failedDelta.url, new Error("404"));

    await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [failedDelta]));
    expect(h.importModule).toHaveBeenCalledExactlyOnceWith(failedDelta.url);

    await h.loader.applyPatch(manifest(IMAGE_C, IMAGE_B, [failedDelta]));
    expect(h.importModule).toHaveBeenCalledTimes(1);
    expect(h.failures.at(-1)).toMatchObject({
      slot: SLOT_A,
      url: failedDelta.url,
      kind: "dead-url",
    });
    expect(h.reports.at(-1)?.params.kind).toBe("dead-url");
  });

  it("(b) imports a retry under a fresh URL whose retryOf names the dead hash", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const first = delta(SLOT_A, hash("b"));
    h.modules.set(first.url, new Error("offline"));
    await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [first]));

    const retry = delta(SLOT_A, hash("c"), first.hash);
    h.modules.set(retry.url, moduleFor(SLOT_A));
    const result = await h.loader.applyPatch(
      manifest(IMAGE_C, IMAGE_A, [retry], {
        retryOfImageId: IMAGE_B,
      }),
    );

    expect(h.imports).toEqual([first.url, retry.url]);
    expect(result.landed).toEqual([SLOT_A]);
    expect(h.loader.installedImageId).toBe(IMAGE_C);
  });

  it("(c) lands every delta in resolution order, including the worst order", async () => {
    defineLive(SLOT_A, SLOT_B);
    const releases = new Map<string, (value: unknown) => void>();
    const h = harness({
      importModule: (url) => new Promise((resolve) => releases.set(url, resolve)),
    });
    const a = delta(SLOT_A, hash("b"));
    const b = delta(SLOT_B, hash("c"));
    const c = delta(SLOT_C, hash("d"));

    const applying = h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [a, b, c]));
    await vi.waitFor(() => expect(releases.size).toBe(3));
    releases.get(c.url)!(moduleFor(SLOT_C));
    await Promise.resolve();
    releases.get(b.url)!(moduleFor(SLOT_B));
    await Promise.resolve();
    releases.get(a.url)!(moduleFor(SLOT_A));

    const result = await applying;
    expect(h.beginCalls[0]?.writeSet).toEqual({
      write: [SLOT_A, SLOT_B],
      add: [SLOT_C],
      remove: [],
    });
    expect(h.lands.map(({ slot }) => slot)).toEqual([SLOT_C, SLOT_B, SLOT_A]);
    expect(new Set(result.landed)).toEqual(new Set([SLOT_A, SLOT_B, SLOT_C]));
  });

  it("(d) classifies a throwing delta entry as evaluate and user fault", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, {
      default() {
        throw new Error("authored boom");
      },
    });

    const result = await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [d]));

    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.params).toMatchObject({
      kind: "evaluate",
      fault: "user",
      slot: SLOT_A,
    });
    expect(h.failures[0]).toMatchObject({ kind: "evaluate", slot: SLOT_A });
  });

  it("(e) uses the incumbent boot tail and queues two patches without interleaving", async () => {
    defineLive(SLOT_A, SLOT_B);
    const h = harness();
    const first = delta(SLOT_A, hash("b"));
    const second = delta(SLOT_B, hash("c"));
    h.modules.set(first.url, moduleFor(SLOT_A));
    h.modules.set(second.url, moduleFor(SLOT_B));
    let releaseBoot!: () => void;
    const bootGate = new Promise<void>((resolve) => {
      releaseBoot = resolve;
    });
    const boot = enqueueClientTask(async () => bootGate);

    const p1 = h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [first]));
    const p2 = h.loader.applyPatch(manifest(IMAGE_C, IMAGE_B, [second]));
    await Promise.resolve();
    expect(h.beginCalls).toHaveLength(0);

    releaseBoot();
    await boot;
    await p1;
    await p2;
    expect(h.beginCalls).toHaveLength(2);
    expect(h.lands.map(({ slot }) => slot)).toEqual([SLOT_A, SLOT_B]);
    expect(h.loader.installedImageId).toBe(IMAGE_C);
  });

  it("reserves a patch position before a later cold boot can enter the client tail", async () => {
    const initial = coldManifest(IMAGE_A, hash("f"));
    const bootBManifest = coldManifest(IMAGE_B, hash("e"));
    const bootDManifest = coldManifest(IMAGE_D, hash("8"));
    const patchDelta = delta(SLOT_A, hash("9"));
    const order: string[] = [];
    let releaseBootB!: () => void;
    const bootBGate = new Promise<void>((resolve) => {
      releaseBootB = resolve;
    });
    const ports: ClientBootPorts = {
      mount: document.createElement("main"),
      report: vi.fn(),
      invocation: failClosedInvocation(),
      moduleBroker: brokerFor(async (url) => {
        if (url === initial.library[0]!.url) return {};
        if (url === initial.cold.url) return moduleFor(SLOT_A);
        if (url === bootBManifest.cold.url) {
          order.push("boot-b-start");
          await bootBGate;
          return moduleFor(SLOT_A);
        }
        if (url === patchDelta.url) {
          order.push("patch");
          return moduleFor(SLOT_A);
        }
        if (url === bootDManifest.cold.url) {
          order.push("boot-d-start");
          return moduleFor(SLOT_A);
        }
        throw new Error(`unexpected module: ${url}`);
      }),
    };

    await bootClientRevision(initial, ports);
    const bootB = bootClientRevision(bootBManifest, ports);
    await vi.waitFor(() => expect(order).toEqual(["boot-b-start"]));
    const patch = bootClientRevision.applyPatch(manifest(IMAGE_C, IMAGE_B, [patchDelta]), ports);
    const bootD = bootClientRevision(bootDManifest, ports);
    releaseBootB();

    await Promise.all([bootB, patch, bootD]);
    expect(order).toEqual(["boot-b-start", "patch", "boot-d-start"]);
  });

  it("(f) cold-loads an ordinary predecessor mismatch without importing a delta", async () => {
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));

    const result = await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_D, [d]));

    expect(result.landed).toEqual([]);
    expect(result.failed[0]?.params.kind).toBe("inapplicable");
    expect(h.imports).toEqual([]);
    expect(h.beginCalls).toEqual([]);
  });

  it("(g) retries a partial successor, imports only its unlanded slot, and commits the sibling", async () => {
    defineLive(SLOT_A, SLOT_B);
    const h = harness();
    const landed = delta(SLOT_A, hash("b"));
    const missed = delta(SLOT_B, hash("c"));
    h.modules.set(landed.url, moduleFor(SLOT_A));
    h.modules.set(missed.url, new Error("404"));
    await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [landed, missed]));
    expect(h.loader.installedImageId).toBe(IMAGE_A);

    const retry = delta(SLOT_B, hash("d"), missed.hash);
    h.modules.set(retry.url, moduleFor(SLOT_B));
    const result = await h.loader.applyPatch(
      manifest(IMAGE_C, IMAGE_A, [landed, retry], {
        retryOfImageId: IMAGE_B,
      }),
    );

    expect(h.imports).toEqual([landed.url, missed.url, retry.url]);
    expect(result.landed).toEqual([SLOT_B]);
    expect(h.loader.installedImageId).toBe(IMAGE_C);
    expect(h.loader.failedSuccessorId).toBeNull();
  });

  it("replays a query-bearing live slot whose binding transaction aborted with a sibling", async () => {
    defineLive(SLOT_A, SLOT_B);
    const beginBindings = vi.fn<BeginNativeRouterQueryBindings>(() => {
      const touched = new Set<SlotId>();
      return {
        binderFor(slot) {
          return () => () => {
            touched.add(slot);
            return async () => undefined;
          };
        },
        get touchedSlots() {
          return new Set(touched);
        },
        commit() {
          /* staged bindings commit with the structural patch */
        },
        abort() {
          /* staged bindings are discarded */
        },
      };
    });
    const h = harness({ beginNativeRouterQueryBindings: beginBindings });
    const queryDelta = delta(SLOT_A, hash("b"));
    const missed = delta(SLOT_B, hash("c"));
    h.modules.set(queryDelta.url, {
      default(client: ClientModuleExecutionContext) {
        client[NATIVE_ROUTER_QUERY_BINDER]({})(() => undefined);
        client._$define(SLOT_A, () => SLOT_A);
      },
    });
    h.modules.set(missed.url, new Error("404"));

    await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [queryDelta, missed]));
    expect(h.loader.failedSlots).toEqual(new Set([SLOT_B, SLOT_A]));

    const retry = delta(SLOT_B, hash("d"), missed.hash);
    h.modules.set(retry.url, moduleFor(SLOT_B));
    const result = await h.loader.applyPatch(
      manifest(IMAGE_C, IMAGE_A, [queryDelta, retry], {
        retryOfImageId: IMAGE_B,
      }),
    );

    expect(h.imports).toEqual([queryDelta.url, missed.url, queryDelta.url, retry.url]);
    expect(new Set(result.landed)).toEqual(new Set([SLOT_A, SLOT_B]));
    expect(h.loader.installedImageId).toBe(IMAGE_C);
    expect(h.loader.failedSuccessorId).toBeNull();
  });

  it("requires a failed-successor predecessor to cover a removed query-owner slot", async () => {
    defineLive(SLOT_A, SLOT_B);
    const h = harness();
    const missed = delta(SLOT_B, hash("c"));
    h.modules.set(missed.url, new Error("404"));

    await h.loader.applyPatch(
      manifest(IMAGE_B, IMAGE_A, [missed], {
        removed: [SLOT_A],
      }),
    );
    expect(h.loader.failedSuccessorId).toBe(IMAGE_B);
    expect(h.loader.failedSlots).toEqual(new Set([SLOT_B, SLOT_A]));

    const retry = delta(SLOT_B, hash("d"), missed.hash);
    h.modules.set(retry.url, moduleFor(SLOT_B));
    const result = await h.loader.applyPatch(manifest(IMAGE_C, IMAGE_B, [retry]));

    expect(result.landed).toEqual([]);
    expect(result.failed[0]?.params.kind).toBe("inapplicable");
    expect(h.beginCalls).toHaveLength(1);
  });

  it("runs a retry of a rolled-back failed image against the installed occupancy", async () => {
    defineLive(SLOT_A, SLOT_B);
    const h = harness();
    const site = sitePath;
    const slot = String(SLOT_A);
    const withPlan = withApplicationPlan;
    // B drops two usages, renaming the surviving one from s6 to s4; its reveal fails and rolls
    // that migration back, so the document still holds A's s4, s5 and s6.
    const missed = delta(SLOT_B, hash("c"));
    h.modules.set(missed.url, new Error("404"));
    await h.loader.applyPatch(
      withPlan(manifest(IMAGE_B, IMAGE_A, [missed]), {
        renames: [{ from: site("s6"), to: site("s4"), declarationSlot: slot }],
        disposals: [
          { path: site("s4"), declarationSlot: slot },
          { path: site("s5"), declarationSlot: slot },
        ],
      }),
    );
    expect(h.loader.failedSuccessorId).toBe(IMAGE_B);

    // C restores them and renames B's s4 back to s6. On A's occupancy that rename would move A's
    // s4 onto the live s6, so every chain B moved or disposed is disposed instead.
    const retry = delta(SLOT_B, hash("d"), missed.hash);
    h.modules.set(retry.url, moduleFor(SLOT_B));
    const retryPlan = {
      renames: [{ from: site("s4"), to: site("s6"), declarationSlot: slot }],
      disposals: [{ path: site("s9"), declarationSlot: slot }],
    };
    const result = await h.loader.applyPatch(
      withPlan(manifest(IMAGE_C, IMAGE_B, [retry]), retryPlan),
    );
    expect(result.landed).toEqual([SLOT_B]);
    expect(h.beginCalls[1]?.applicationPlan).toEqual({
      renames: retryPlan.renames,
      disposals: [
        { path: site("s4"), declarationSlot: slot },
        { path: site("s5"), declarationSlot: slot },
        { path: site("s6"), declarationSlot: slot },
        { path: site("s9"), declarationSlot: slot },
      ],
      // The retried rows migrate only the roots their entry declaration started.
      anchors: new Set([slot]),
    });

    // Once C installs, a direct successor runs its own plan unchanged.
    const next = delta(SLOT_B, hash("e"));
    h.modules.set(next.url, moduleFor(SLOT_B));
    await h.loader.applyPatch(withPlan(manifest(IMAGE_D, IMAGE_C, [next]), retryPlan));
    expect(h.beginCalls[2]?.applicationPlan).toMatchObject(retryPlan);
  });

  // Two failures in a row. A holds X at s4 and Stable at s6. B moves Stable to s4 and drops X; C
  // moves it on to s7; D puts it back at s6. B and C both fail, so the document still holds A's
  // occupancy when D arrives. D's plan must be run after C's EFFECTIVE plan, which already folded
  // in B: storing C's own plan instead would forget that A's s6 is B's s4, and leave A's X live
  // at a slot D assigns to Stable.
  const B_PLAN = {
    renames: [{ from: sitePath("s6"), to: sitePath("s4"), declarationSlot: String(SLOT_A) }],
    disposals: [{ path: sitePath("s4"), declarationSlot: String(SLOT_A) }],
  };
  const C_PLAN = {
    renames: [{ from: sitePath("s4"), to: sitePath("s7"), declarationSlot: String(SLOT_A) }],
    disposals: [],
  };
  const D_PLAN = {
    renames: [{ from: sitePath("s7"), to: sitePath("s6"), declarationSlot: String(SLOT_A) }],
    disposals: [],
  };
  const disposing = (...sites: string[]) =>
    sites.map((id) => ({ path: sitePath(id), declarationSlot: String(SLOT_A) }));

  it("runs a retry after two consecutive rolled-back failures against the installed occupancy", async () => {
    defineLive(SLOT_A, SLOT_B);
    const h = harness();
    const missedB = delta(SLOT_B, hash("c"));
    h.modules.set(missedB.url, new Error("404"));
    await h.loader.applyPatch(withApplicationPlan(manifest(IMAGE_B, IMAGE_A, [missedB]), B_PLAN));
    const missedC = delta(SLOT_B, hash("d"), missedB.hash);
    h.modules.set(missedC.url, new Error("404"));
    await h.loader.applyPatch(withApplicationPlan(manifest(IMAGE_C, IMAGE_B, [missedC]), C_PLAN));
    expect(h.loader.failedSuccessorId).toBe(IMAGE_C);
    expect(h.beginCalls[1]?.applicationPlan).toEqual({
      renames: C_PLAN.renames,
      disposals: disposing("s4", "s6"),
      anchors: new Set([String(SLOT_A)]),
    });

    const retry = delta(SLOT_B, hash("e"), missedC.hash);
    h.modules.set(retry.url, moduleFor(SLOT_B));
    const result = await h.loader.applyPatch(
      withApplicationPlan(manifest(IMAGE_D, IMAGE_C, [retry]), D_PLAN),
    );
    expect(result.landed).toEqual([SLOT_B]);
    expect(h.beginCalls[2]?.applicationPlan).toEqual({
      renames: D_PLAN.renames,
      disposals: disposing("s4", "s6"),
      anchors: new Set([String(SLOT_A)]),
    });
  });

  it("runs a retry after two consecutive reveal throws against the installed occupancy", async () => {
    // The production path: every install prepares, and the reveal (`commit`) throws.
    defineLive(SLOT_A);
    const boom = new Error("successor-body-boom");
    const h = harness({ throwOnCommit: boom });
    const b = delta(SLOT_A, hash("b"));
    const c = delta(SLOT_A, hash("c"));
    const d = delta(SLOT_A, hash("d"));
    for (const row of [b, c, d]) h.modules.set(row.url, moduleFor(SLOT_A));
    const handleB = await applyReservedPatch(
      h.loader,
      withApplicationPlan(manifest(IMAGE_B, IMAGE_A, [b]), B_PLAN),
    );
    expect(() => handleB.commit()).toThrow(boom);
    expect(h.beginCalls[0]?.applicationPlan).toMatchObject(B_PLAN);

    const handleC = await applyReservedPatch(
      h.loader,
      withApplicationPlan(manifest(IMAGE_C, IMAGE_B, [c]), C_PLAN),
    );
    expect(h.beginCalls[1]?.applicationPlan).toEqual({
      renames: C_PLAN.renames,
      disposals: disposing("s4", "s6"),
      anchors: new Set([String(SLOT_A)]),
    });
    expect(() => handleC.commit()).toThrow(boom);
    expect(h.loader.failedSuccessorId).toBe(IMAGE_C);

    const handleD = await applyReservedPatch(
      h.loader,
      withApplicationPlan(manifest(IMAGE_D, IMAGE_C, [d]), D_PLAN),
    );
    expect(handleD.failed).toEqual([]);
    expect(h.beginCalls[2]?.applicationPlan).toEqual({
      renames: D_PLAN.renames,
      disposals: disposing("s4", "s6"),
      anchors: new Set([String(SLOT_A)]),
    });
    handleD.abort();
  });

  it("requires retryOf to cover a removed query-owner slot", async () => {
    defineLive(SLOT_A, SLOT_B);
    const h = harness();
    const missed = delta(SLOT_B, hash("c"));
    h.modules.set(missed.url, new Error("404"));

    await h.loader.applyPatch(
      manifest(IMAGE_B, IMAGE_A, [missed], {
        removed: [SLOT_A],
      }),
    );
    expect(h.loader.failedSuccessorId).toBe(IMAGE_B);
    expect(h.loader.failedSlots).toEqual(new Set([SLOT_B, SLOT_A]));

    const retry = delta(SLOT_B, hash("d"), missed.hash);
    h.modules.set(retry.url, moduleFor(SLOT_B));
    const result = await h.loader.applyPatch(
      manifest(IMAGE_C, IMAGE_A, [retry], {
        retryOfImageId: IMAGE_B,
      }),
    );

    expect(result.landed).toEqual([]);
    expect(result.failed[0]?.params.kind).toBe("inapplicable");
    expect(h.beginCalls).toHaveLength(1);
  });

  it("accepts and installs a third cumulative sibling without reloading", async () => {
    defineLive(SLOT_A, SLOT_B);
    const h = harness();
    const originalA = delta(SLOT_A, hash("b"));
    const originalB = delta(SLOT_B, hash("c"));
    const retryA1 = delta(SLOT_A, hash("d"), originalA.hash);
    const retryB1 = delta(SLOT_B, hash("e"), originalB.hash);
    const retryA2 = delta(SLOT_A, hash("9"), retryA1.hash);
    h.modules.set(originalA.url, moduleFor(SLOT_A));
    h.modules.set(originalB.url, moduleFor(SLOT_B));
    h.modules.set(retryA2.url, moduleFor(SLOT_A));

    await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [originalA, originalB]));
    expect(h.loader.installedImageId).toBe(IMAGE_B);

    await h.loader.applyPatch(
      manifest(IMAGE_C, IMAGE_A, [retryA1, originalB], {
        retryOfImageId: IMAGE_B,
      }),
    );
    expect(h.loader.installedImageId).toBe(IMAGE_C);

    await h.loader.applyPatch(
      manifest(IMAGE_D, IMAGE_A, [retryA1, retryB1], {
        retryOfImageId: IMAGE_C,
      }),
    );
    expect(h.loader.installedImageId).toBe(IMAGE_D);

    const result = await h.loader.applyPatch(
      manifest(IMAGE_E, IMAGE_A, [retryA2, retryB1], {
        retryOfImageId: IMAGE_D,
      }),
    );

    expect(result).toEqual({ landed: [SLOT_A], failed: [] });
    expect(h.loader.installedImageId).toBe(IMAGE_E);
    expect(h.imports).toEqual([originalA.url, originalB.url, retryA2.url]);
  });

  it("(h) takes its caller's admitted manifest without admitting or validating it again", async () => {
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));
    // `manifest` admits, as the project revision decode and the authoring wire decoder do.
    const admitted = manifest(IMAGE_B, IMAGE_A, [d]);
    const spans = new Map<string, number>();
    const host = globalThis as { __karstWorkSinkV1?: unknown };
    host.__karstWorkSinkV1 = {
      count() {},
      mark() {},
      span(name: string) {
        spans.set(name, (spans.get(name) ?? 0) + 1);
      },
    };
    try {
      expect(await h.loader.applyPatch(admitted)).toEqual({ landed: [SLOT_A], failed: [] });
    } finally {
      delete host.__karstWorkSinkV1;
    }
    expect(spans.get("program.admit-patch-manifest")).toBeUndefined();
    expect(spans.get("program.validate-patch-manifest")).toBeUndefined();
    expect(spans.get("program.validate-revision-manifest")).toBeUndefined();
    expect(spans.get("program.mint-authored-import-table-id")).toBeUndefined();
  });

  it("maps a diagnostic-shaped non-client throw to the registered delivery refusal", async () => {
    const reports: LoaderDiagnostic[] = [];
    const loader = createPatchLoader({
      initialImageId: IMAGE_A,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== LIBRARY_HASH,
      moduleBroker: brokerFor(async () => {
        throw new Error("import must not run");
      }),
      report: (diagnostic) => reports.push(diagnostic),
      beginPatch: () => {
        throw { code: "BOGUS", params: { detail: "not-registered" } };
      },
      installErrorHandler: () => ({ uninstall: () => undefined }),
    });

    const result = await loader.applyPatch(manifest(IMAGE_B, IMAGE_A, []));

    expect(result.failed).toEqual([
      expect.objectContaining({
        code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
        fault: "system",
        params: expect.objectContaining({ kind: "shape" }),
        repairId: "report-system-fault",
      }),
    ]);
    expect(reports.some(({ code }) => code === "BOGUS")).toBe(false);
    loader.dispose();
  });

  it("copies typed broker diagnostic params and rejects invalid values", () => {
    const sourceSites = ["app/main.tsx#App@site"];
    const copied = moduleBrokerDiagnostic({
      code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED",
      fault: "system",
      repairId: "reload-or-raise-client-module-budget",
      params: {
        label: "budget",
        retained: 1.5,
        reloadCanFit: false,
        sites: sourceSites,
      },
    });

    expect(copied).toEqual({
      code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED",
      fault: "system",
      repairId: "reload-or-raise-client-module-budget",
      params: {
        label: "budget",
        retained: 1.5,
        reloadCanFit: false,
        sites: ["app/main.tsx#App@site"],
      },
    });
    expect(copied?.params.retained).toBe(1.5);
    expect(copied?.params.reloadCanFit).toBe(false);
    expect(copied?.params.sites).not.toBe(sourceSites);
    expect(Object.isFrozen(copied?.params)).toBe(true);
    expect(Object.isFrozen(copied?.params.sites)).toBe(true);

    expect(
      moduleBrokerDiagnostic({
        code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED",
        fault: "system",
        repairId: "report-system-fault",
        params: { invalid: Number.POSITIVE_INFINITY },
      }),
    ).toBeUndefined();
    expect(
      moduleBrokerDiagnostic({
        code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED",
        fault: "system",
        repairId: "report-system-fault",
        params: { invalid: { nested: true } },
      }),
    ).toBeUndefined();
  });

  it("(i) applies the first delta after the supplied cold-boot image", async () => {
    defineLive(SLOT_A);
    const h = harness({ initialImageId: IMAGE_A });
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));

    const result = await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [d]));

    expect(result.landed).toEqual([SLOT_A]);
    expect(h.loader.installedImageId).toBe(IMAGE_B);
  });

  it("(j) admits an author's complete fix after evaluate failure and refuses an incomplete one", async () => {
    defineLive(SLOT_A, SLOT_B);
    const h = harness();
    const broken = delta(SLOT_A, hash("b"));
    h.modules.set(broken.url, {
      default: () => {
        throw new Error("boom");
      },
    });
    await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [broken]));

    const unrelated = delta(SLOT_B, hash("c"));
    h.modules.set(unrelated.url, moduleFor(SLOT_B));
    const incomplete = await h.loader.applyPatch(manifest(IMAGE_C, IMAGE_B, [unrelated]));
    expect(incomplete.failed[0]?.params.kind).toBe("inapplicable");
    expect(h.beginCalls).toHaveLength(1);

    const fixed = delta(SLOT_A, hash("d"));
    h.modules.set(fixed.url, moduleFor(SLOT_A));
    const complete = await h.loader.applyPatch(manifest(IMAGE_D, IMAGE_B, [fixed]));
    expect(complete.landed).toEqual([SLOT_A]);
    expect(h.loader.installedImageId).toBe(IMAGE_D);
  });

  it("(k) re-labels a fully landed image without importing its retry delta", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const original = delta(SLOT_A, hash("b"));
    h.modules.set(original.url, moduleFor(SLOT_A));
    await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [original]));

    const salted = delta(SLOT_A, hash("c"), original.hash);
    h.modules.set(salted.url, moduleFor(SLOT_A));
    const result = await h.loader.applyPatch(
      manifest(IMAGE_C, IMAGE_A, [salted], {
        retryOfImageId: IMAGE_B,
      }),
    );

    expect(h.imports).toEqual([original.url]);
    expect(result.landed).toEqual([]);
    expect(h.loader.installedImageId).toBe(IMAGE_C);
  });

  it("(l) imports edit, revert, and re-edit when the current slot hash differs", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const first = delta(SLOT_A, hash("b"));
    const second = delta(SLOT_A, hash("c"));
    h.modules.set(first.url, moduleFor(SLOT_A));
    h.modules.set(second.url, moduleFor(SLOT_A));

    await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [first]));
    await h.loader.applyPatch(manifest(IMAGE_C, IMAGE_B, [second]));
    await h.loader.applyPatch(manifest(IMAGE_D, IMAGE_C, [first]));

    expect(h.imports).toEqual([first.url, second.url, first.url]);
  });

  it("(m) deletes a removed slot hash so re-add of the same hash imports", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));
    await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [d]));
    await h.loader.applyPatch(manifest(IMAGE_C, IMAGE_B, [], { removed: [SLOT_A] }));
    await h.loader.applyPatch(manifest(IMAGE_D, IMAGE_C, [d]));

    expect(h.imports).toEqual([d.url, d.url]);
    expect(h.beginCalls[2]?.writeSet.write).toEqual([SLOT_A]);
    expect(h.loader.slotHashes.get(SLOT_A)).toBe(d.hash);
  });

  it("(n) fails a retry slot that keeps a dead URL instead of silently succeeding", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, new Error("offline"));
    await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [d]));

    const result = await h.loader.applyPatch(
      manifest(IMAGE_C, IMAGE_A, [d], {
        retryOfImageId: IMAGE_B,
      }),
    );

    expect(result.failed[0]?.params.kind).toBe("dead-url");
    expect(h.failures.at(-1)?.kind).toBe("dead-url");
    expect(h.loader.installedImageId).toBe(IMAGE_A);
  });

  it("(o) ignores a foreign retry sibling with a diagnostic and no cold load", async () => {
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));

    const result = await h.loader.applyPatch(
      manifest(IMAGE_B, IMAGE_D, [d], {
        retryOfImageId: IMAGE_E,
      }),
    );

    expect(result.failed[0]?.params.kind).toBe("inapplicable");
    expect(h.beginCalls).toEqual([]);
    expect(h.imports).toEqual([]);
  });

  it("(p) fail-closes a library change before applicability and imports no delta", async () => {
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));
    const changedLibrary = hash("e");

    const result = await h.loader.applyPatch(
      manifest(IMAGE_B, IMAGE_D, [d], {
        library: [{ url: clientModuleUrl(changedLibrary), hash: changedLibrary }],
      }),
    );

    expect(result.failed[0]?.params.kind).toBe("reload-required");
    expect(h.beginCalls).toEqual([]);
    expect(h.imports).toEqual([]);
  });

  // A delta of a module scope that declares a class recreates the scope, minting a new class while
  // signals may hold instances of the old one: the patch reloads instead of landing. Without an
  // exact-reload port (an island, a runtime with no `view.location`) it refuses and keeps its image.
  const CLASS_SCOPE: SlotId = "app/main.tsx#<module-scope>";
  it.each([
    ["with no patch policy (an island loader)", false],
    ["whose policy would land the delta", true],
  ])(
    "(p3) refuses reload-required for a patch that recreates a class scope, %s",
    async (_name, withPolicy) => {
      defineLive(SLOT_A, CLASS_SCOPE);
      const prepared: unknown[] = [];
      const policyAbort = vi.fn();
      const h = harness({
        ...(withPolicy
          ? {
              patchPolicy: {
                preparePatch: (input) => {
                  prepared.push(input);
                  return Object.freeze({
                    disposition: "delta" as const,
                    costs: Object.freeze({
                      exactSuccessor: Object.freeze({ moduleRecords: 2 }),
                      deltas: Object.freeze({ moduleRecords: 1 }),
                    }),
                    commit: vi.fn(),
                    abort: policyAbort,
                  });
                },
              },
            }
          : {}),
      });
      const scope = delta(CLASS_SCOPE, hash("b"));
      h.modules.set(scope.url, moduleFor(CLASS_SCOPE));

      const result = await h.loader.applyPatch(
        manifest(IMAGE_B, IMAGE_A, [scope], { classScopes: [CLASS_SCOPE] }),
      );

      expect(result.landed).toEqual([]);
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0]).toMatchObject({
        code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
        params: expect.objectContaining({ kind: "reload-required", imageId: IMAGE_B }),
      });
      expect(h.beginCalls).toEqual([]);
      expect(h.imports).toEqual([]);
      expect(h.loader.installedImageId).toBe(IMAGE_A);
      if (withPolicy) {
        expect(prepared).toEqual([expect.objectContaining({ recreatesClassScope: true })]);
        expect(policyAbort).toHaveBeenCalledOnce();
      }
    },
  );

  // The installed image's class scopes count too: a patch that turns the class into a same-named
  // function, deletes it, or deletes its file discards the class signals may hold instances of.
  it.each([
    ["recreates a scope whose class the successor no longer declares", false],
    ["removes the slot of an installed class scope", true],
  ])("(p3) refuses reload-required for a patch that %s", async (_name, removesScope) => {
    defineLive(SLOT_A, CLASS_SCOPE);
    const h = harness({
      initialClassScopes: [CLASS_SCOPE],
      initialSlotHashes: new Map([[CLASS_SCOPE, hash("c")]]),
    });
    const scope = delta(CLASS_SCOPE, hash("b"));
    const d = delta(SLOT_A, hash("d"));
    h.modules.set(scope.url, moduleFor(CLASS_SCOPE));
    h.modules.set(d.url, moduleFor(SLOT_A));

    const result = await h.loader.applyPatch(
      removesScope
        ? manifest(IMAGE_B, IMAGE_A, [d], { removed: [CLASS_SCOPE] })
        : manifest(IMAGE_B, IMAGE_A, [scope]),
    );

    expect(result.landed).toEqual([]);
    expect(result.failed[0]?.params.kind).toBe("reload-required");
    expect(h.beginCalls).toEqual([]);
    expect(h.imports).toEqual([]);
    expect(h.loader.installedImageId).toBe(IMAGE_A);
  });

  it("(p3) keeps the class scopes of each installed image", async () => {
    defineLive(SLOT_A, CLASS_SCOPE);
    const scope = delta(CLASS_SCOPE, hash("c"));
    const h = harness({ initialSlotHashes: new Map([[CLASS_SCOPE, scope.hash]]) });
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));
    const landed = await h.loader.applyPatch(
      manifest(IMAGE_B, IMAGE_A, [d, scope], { classScopes: [CLASS_SCOPE] }),
    );
    expect(landed.landed).toEqual([SLOT_A]);

    // IMAGE_B is installed with the class scope, so a successor that drops the class reloads.
    const dropped = delta(CLASS_SCOPE, hash("e"));
    h.modules.set(dropped.url, moduleFor(CLASS_SCOPE));
    const result = await h.loader.applyPatch(manifest(IMAGE_C, IMAGE_B, [d, dropped]));
    expect(result.failed[0]?.params.kind).toBe("reload-required");
    expect(h.loader.installedImageId).toBe(IMAGE_B);
  });

  it("(p3) lands a patch that leaves a class scope's delta unselected", async () => {
    defineLive(SLOT_A, CLASS_SCOPE);
    const scope = delta(CLASS_SCOPE, hash("c"));
    const h = harness({ initialSlotHashes: new Map([[CLASS_SCOPE, scope.hash]]) });
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));

    const result = await h.loader.applyPatch(
      manifest(IMAGE_B, IMAGE_A, [d, scope], { classScopes: [CLASS_SCOPE] }),
    );

    expect(result.failed).toEqual([]);
    expect(result.landed).toEqual([SLOT_A]);
    expect(h.imports).toEqual([d.url]);
    expect(h.loader.installedImageId).toBe(IMAGE_B);
  });

  // A project namespace thunk is installed by the cold module only, with the booted export list.
  const HEAVY = (...names: string[]) => ({
    namespaceId: "todo:src/heavy.tsx",
    path: "src/heavy.tsx",
    exports: names.map((authored) => ({ authored, emitted: `src/heavy.tsx#${authored}` })),
  });

  it.each([
    ["an export added to a dynamically imported file", [HEAVY("Heavy")], [HEAVY("Heavy", "Light")]],
    ["an export removed from one", [HEAVY("Heavy", "Light")], [HEAVY("Heavy")]],
    [
      "an export that changed from a scope value to a component",
      [
        {
          ...HEAVY(),
          exports: [{ authored: "Heavy", emitted: "Heavy$0123" }],
        },
      ],
      [HEAVY("Heavy")],
    ],
    ["the first import() of a file", [], [HEAVY("Heavy")]],
    [
      "a second imported file",
      [HEAVY("Heavy")],
      [
        HEAVY("Heavy"),
        {
          namespaceId: "todo:src/other.tsx",
          path: "src/other.tsx",
          exports: [],
        },
      ],
    ],
  ])("(p2) requires a reload for %s and imports no delta", async (_name, installed, successor) => {
    const h = harness({ initialProjectNamespaces: installed });
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));

    const result = await h.loader.applyPatch(
      manifest(IMAGE_B, IMAGE_A, [d], { projectNamespaces: successor }),
    );

    expect(result.landed).toEqual([]);
    expect(result.failed[0]?.params.kind).toBe("reload-required");
    expect(h.beginCalls).toEqual([]);
    expect(h.imports).toEqual([]);
    expect(h.loader.installedImageId).toBe(IMAGE_A);
  });

  it.each([
    ["the installed rows", [HEAVY("Heavy", "Light")], [HEAVY("Heavy", "Light")]],
    [
      "fewer rows than installed",
      [
        HEAVY("Heavy"),
        {
          namespaceId: "todo:src/other.tsx",
          path: "src/other.tsx",
          exports: [],
        },
      ],
      [HEAVY("Heavy")],
    ],
    ["no namespace", [HEAVY("Heavy")], undefined],
  ])("(p3) applies a patch that names %s", async (_name, installed, successor) => {
    defineLive(SLOT_A);
    const h = harness({ initialProjectNamespaces: installed });
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));

    const result = await h.loader.applyPatch(
      manifest(IMAGE_B, IMAGE_A, [d], {
        ...(successor === undefined ? {} : { projectNamespaces: successor }),
      }),
    );

    expect(result).toEqual({ landed: [SLOT_A], failed: [] });
    expect(h.imports).toEqual([d.url]);
    expect(h.reports).toEqual([]);
  });

  it("prepares one exact replacement with the identity capsule before importing any delta", async () => {
    defineLive(SLOT_A);
    const d = delta(SLOT_A, hash("b"));
    const importServed = vi.fn(async () => moduleFor(SLOT_A));
    const policyAbort = vi.fn();
    const preparation: ClientExactReloadPreparation = Object.freeze({
      preparationId: "erp:1" as ClientExactReloadPreparation["preparationId"],
      intent: Object.freeze({
        reloadScopeId: "reload:todo" as ReloadScopeId,
        predecessorImageId: IMAGE_A,
        successorImageId: IMAGE_B,
      }),
      recordDigest: hash("9") as ClientExactReloadPreparation["recordDigest"],
    });
    const resolveExactReload = vi.fn(async () => Object.freeze({ ok: true as const }));
    const prepareExactReload = vi.fn(async () =>
      Object.freeze({
        ok: true as const,
        preparation,
      }),
    );
    const replaceDocument = vi.fn();
    const loader = createPatchLoader({
      initialImageId: IMAGE_A,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== LIBRARY_HASH,
      moduleBroker: { importServed },
      patchPolicy: {
        preparePatch: () =>
          Object.freeze({
            disposition: "exact-reload" as const,
            costs: Object.freeze({
              exactSuccessor: Object.freeze({ moduleRecords: 2 }),
              deltas: Object.freeze({ moduleRecords: 1 }),
            }),
            commit: vi.fn(),
            abort: policyAbort,
          }),
      },
      exactReload: {
        reloadScopeId: "reload:todo" as ReloadScopeId,
        resolveExactReload,
        prepareExactReload,
        replaceDocument,
      },
      report: vi.fn(),
      installErrorHandler: () => ({ uninstall: () => undefined }),
    });

    const handle = await applyReservedPatch(loader, manifest(IMAGE_B, IMAGE_A, [d]));

    expect(importServed).not.toHaveBeenCalled();
    expect(resolveExactReload).toHaveBeenCalledWith(preparation.intent);
    expect(prepareExactReload).toHaveBeenCalledWith({
      intent: preparation.intent,
      capsule: {
        predecessorImageId: IMAGE_A,
        projectId: "reload:todo",
        continuityPolicyId: RELOAD_CONTINUITY_POLICY_ID,
        lineage: {
          installedImageId: IMAGE_A,
          failedSuccessorId: null,
          failedSlots: [],
          lastObservedImageId: IMAGE_A,
        },
      },
    });
    expect(policyAbort).toHaveBeenCalledOnce();
    expect(replaceDocument).toHaveBeenCalledExactlyOnceWith(preparation);
    expect(handle).toMatchObject({ replacementRequested: true, imageId: IMAGE_B });
  });

  it("refuses a mismatched exact preparation as KST_RELOAD_STATE_REFUSED and aborts policy once", async () => {
    defineLive(SLOT_A);
    const d = delta(SLOT_A, hash("b"));
    const importServed = vi.fn(async () => moduleFor(SLOT_A));
    const policyAbort = vi.fn();
    const reports: LoaderDiagnostic[] = [];
    const replaceDocument = vi.fn();
    const loader = createPatchLoader({
      initialImageId: IMAGE_A,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== LIBRARY_HASH,
      moduleBroker: { importServed },
      patchPolicy: {
        preparePatch: () =>
          Object.freeze({
            disposition: "exact-reload" as const,
            costs: Object.freeze({
              exactSuccessor: Object.freeze({ moduleRecords: 2 }),
              deltas: Object.freeze({ moduleRecords: 1 }),
            }),
            commit: vi.fn(),
            abort: policyAbort,
          }),
      },
      exactReload: {
        reloadScopeId: "reload:todo" as ReloadScopeId,
        resolveExactReload: async () => Object.freeze({ ok: true as const }),
        prepareExactReload: async (input) =>
          Object.freeze({
            ok: true as const,
            preparation: Object.freeze({
              preparationId: "erp:1" as ClientExactReloadPreparation["preparationId"],
              intent: Object.freeze({
                ...input.intent,
                successorImageId: IMAGE_C,
              }),
              recordDigest: hash("9") as ClientExactReloadPreparation["recordDigest"],
            }),
          }),
        replaceDocument,
      },
      report: (diagnostic) => reports.push(diagnostic),
      installErrorHandler: () => ({ uninstall: () => undefined }),
    });

    const handle = await applyReservedPatch(loader, manifest(IMAGE_B, IMAGE_A, [d]));

    expect(importServed).not.toHaveBeenCalled();
    expect(replaceDocument).not.toHaveBeenCalled();
    expect(policyAbort).toHaveBeenCalledOnce();
    expect(handle.replacementRequested).not.toBe(true);
    expect(loader.installedImageId).toBe(IMAGE_A);
    expect(loader.lastObservedImageId).toBe(IMAGE_A);
    expect(handle.failed).toHaveLength(1);
    expect(handle.failed[0]).toMatchObject({
      code: "KST_RELOAD_STATE_REFUSED",
      fault: "system",
      repairId: "report-system-fault",
      params: expect.objectContaining({ reason: "preparation-mismatch" }),
    });
    expect(handle.failed[0]?.params.kind).not.toBe("fetch");
    expect(reports).toEqual(handle.failed);
    loader.dispose();
  });

  it("aborts policy once when replaceDocument throws and does not advance the installed image", async () => {
    defineLive(SLOT_A);
    const d = delta(SLOT_A, hash("b"));
    const importServed = vi.fn(async () => moduleFor(SLOT_A));
    const policyAbort = vi.fn();
    const reports: LoaderDiagnostic[] = [];
    const replaceDocument = vi.fn(() => {
      throw new Error("replace exploded");
    });
    const loader = createPatchLoader({
      initialImageId: IMAGE_A,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== LIBRARY_HASH,
      moduleBroker: { importServed },
      patchPolicy: {
        preparePatch: () =>
          Object.freeze({
            disposition: "exact-reload" as const,
            costs: Object.freeze({
              exactSuccessor: Object.freeze({ moduleRecords: 2 }),
              deltas: Object.freeze({ moduleRecords: 1 }),
            }),
            commit: vi.fn(),
            abort: policyAbort,
          }),
      },
      exactReload: {
        reloadScopeId: "reload:todo" as ReloadScopeId,
        resolveExactReload: async () => Object.freeze({ ok: true as const }),
        prepareExactReload: async (input) =>
          Object.freeze({
            ok: true as const,
            preparation: Object.freeze({
              preparationId: "erp:1" as ClientExactReloadPreparation["preparationId"],
              intent: input.intent,
              recordDigest: hash("9") as ClientExactReloadPreparation["recordDigest"],
            }),
          }),
        replaceDocument,
      },
      report: (diagnostic) => reports.push(diagnostic),
      installErrorHandler: () => ({ uninstall: () => undefined }),
    });

    const handle = await applyReservedPatch(loader, manifest(IMAGE_B, IMAGE_A, [d]));

    expect(importServed).not.toHaveBeenCalled();
    expect(policyAbort).toHaveBeenCalledOnce();
    expect(replaceDocument).toHaveBeenCalledOnce();
    expect(handle.replacementRequested).not.toBe(true);
    expect(loader.installedImageId).toBe(IMAGE_A);
    expect(loader.failedSuccessorId).toBeNull();
    expect(loader.lastObservedImageId).toBe(IMAGE_A);
    expect(handle.failed).toHaveLength(1);
    expect(handle.failed[0]).toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: expect.objectContaining({ kind: "fetch", imageId: IMAGE_B }),
    });
    expect(reports).toEqual(handle.failed);
    loader.dispose();
  });

  it("reloads the document exactly into the successor when its interpreted update refuses at reveal", async () => {
    const record = hash("c");
    const m = manifest(IMAGE_B, IMAGE_A, [], {
      interpreted: { record: { url: clientDataUrl(record), hash: record } },
    });
    const graphAborts = vi.fn();
    // The running instance's update guard stopped the re-run: the graph transaction refuses.
    const refusal = new ClientExecutionError(
      "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE",
      "application update refused (module-state-written)",
      "system",
      { reason: "module-state-written", detail: "app/main.tsx#r writes app/main.tsx#count" },
      "readmit-program",
    );
    const interpreted: InterpretedSlotSuccessor = {
      recordId: record as InterpretedSlotSuccessor["recordId"],
      slots: new Map(),
      removed: [],
      graph: () => ({
        apply() {
          throw refusal;
        },
        commit() {},
        abort: graphAborts,
      }),
    };
    const preparation: ClientExactReloadPreparation = Object.freeze({
      preparationId: "erp:late" as ClientExactReloadPreparation["preparationId"],
      intent: Object.freeze({
        reloadScopeId: "reload:todo" as ReloadScopeId,
        predecessorImageId: IMAGE_A,
        successorImageId: IMAGE_B,
      }),
      recordDigest: hash("9") as ClientExactReloadPreparation["recordDigest"],
    });
    const replaceDocument = vi.fn();
    const prepareExactReload = vi.fn(async () => Object.freeze({ ok: true as const, preparation }));
    const loader = createPatchLoader({
      initialImageId: IMAGE_A,
      libraryReloadRequired: () => false,
      moduleBroker: { importServed: vi.fn() },
      exactReload: {
        reloadScopeId: "reload:todo" as ReloadScopeId,
        resolveExactReload: vi.fn(async () => Object.freeze({ ok: true as const })),
        prepareExactReload,
        replaceDocument,
      },
      report: vi.fn(),
      installErrorHandler: () => ({ uninstall: () => undefined }),
    });

    const handle = await applyReservedPatch(loader, m, interpreted);
    expect(() => handle.commit()).toThrow(refusal);
    expect(graphAborts).toHaveBeenCalled();
    // The predecessor was restored; the successor then mounts fresh in the replaced document.
    await vi.waitFor(() => expect(replaceDocument).toHaveBeenCalledExactlyOnceWith(preparation));
    // From the restored predecessor: the successor never became the installed image.
    expect(prepareExactReload).toHaveBeenCalledWith({
      intent: preparation.intent,
      capsule: expect.objectContaining({
        lineage: expect.objectContaining({ installedImageId: IMAGE_A, failedSuccessorId: null }),
      }),
    });
  });

  it("(q) refuses non-function and wrong-slot chunks as shape without landing a node", async () => {
    defineLive(SLOT_A, SLOT_B);
    const h = harness();
    const badDefault = delta(SLOT_A, hash("b"));
    h.modules.set(badDefault.url, { default: 1 });
    const first = await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [badDefault]));
    expect(first.failed[0]?.params.kind).toBe("shape");
    expect(h.lands).toEqual([]);

    const wrongSlot = delta(SLOT_A, hash("c"));
    h.modules.set(wrongSlot.url, moduleFor(SLOT_B));
    const second = await h.loader.applyPatch(manifest(IMAGE_C, IMAGE_B, [wrongSlot]));
    expect(second.failed[0]?.params.kind).toBe("shape");
    expect(h.lands).toEqual([]);
    expect(h.failures).toHaveLength(2);
  });

  it("leaves no site registration when a chunk defines and registers the wrong slot", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const wrongSlot = delta(SLOT_A, hash("b"));
    const record = {
      id: "s1",
      nfId: "n1",
      decl: SLOT_B,
      span: [10, 1, 10, 8] as const,
    };
    h.modules.set(wrongSlot.url, {
      default(client: ClientExecutionContext) {
        client._$sites(SLOT_B, { s1: record });
        client._$define(SLOT_B, () => SLOT_B);
      },
    });

    const result = await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [wrongSlot]));

    expect(result.failed[0]?.params.kind).toBe("shape");
    expect(resolveSite(wrongSlot.url, 10, 2)).toBeUndefined();
  });

  it("commits an exact staged site table with its accepted body", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const accepted = delta(SLOT_A, hash("b"));
    const record = {
      id: "s1",
      nfId: "n1",
      decl: SLOT_A,
      span: [10, 1, 10, 8] as const,
    };
    h.modules.set(accepted.url, {
      default(client: ClientExecutionContext) {
        client._$sites(SLOT_A, { s1: record });
        client._$define(SLOT_A, () => SLOT_A);
      },
    });

    const result = await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [accepted]));

    expect(result.landed).toEqual([SLOT_A]);
    expect(resolveSite(accepted.url, 10, 2)).toEqual({
      slot: SLOT_A,
      site: "s1",
      record,
    });
  });

  it("owns and idempotently releases the installed error handler", () => {
    const uninstall = vi.fn();
    const h = harness({ installErrorHandler: () => ({ uninstall }) });

    h.loader.dispose();
    h.loader.dispose();

    expect(uninstall).toHaveBeenCalledOnce();
  });

  it("releases the old loader before a cold boot creates the next loader", async () => {
    const initial = coldManifest(IMAGE_A, hash("f"));
    const replacement = coldManifest(IMAGE_C, hash("e"));
    const firstDelta = delta(SLOT_A, hash("b"));
    const secondDelta = delta(SLOT_A, hash("c"));
    const ports: ClientBootPorts = {
      mount: document.createElement("main"),
      report: vi.fn(),
      invocation: failClosedInvocation(),
      moduleBroker: brokerFor(async (url) => {
        if (url === initial.library[0]!.url) return {};
        if (url === initial.cold.url || url === replacement.cold.url) return moduleFor(SLOT_A);
        if (url === firstDelta.url || url === secondDelta.url) return moduleFor(SLOT_A);
        throw new Error(`unexpected module: ${url}`);
      }),
    };

    // A cold boot installs its own handler, so the counts include it. The
    // property under test is unchanged: exactly one handler is live at a time,
    // and the mock throws if a second installs before the first uninstalls.
    await bootClientRevision(initial, ports);
    expect(errorHandlerProbe).toMatchObject({ active: true, installs: 1, uninstalls: 0 });
    await bootClientRevision.applyPatch(manifest(IMAGE_B, IMAGE_A, [firstDelta]), ports);
    expect(errorHandlerProbe).toMatchObject({ active: true, installs: 2, uninstalls: 1 });

    await bootClientRevision(replacement, ports);
    expect(errorHandlerProbe).toMatchObject({ active: true, installs: 3, uninstalls: 2 });
    await bootClientRevision.applyPatch(manifest(IMAGE_D, IMAGE_C, [secondDelta]), ports);
    expect(errorHandlerProbe).toMatchObject({ active: true, installs: 4, uninstalls: 3 });
    resetBootState();
    expect(errorHandlerProbe).toMatchObject({ active: false, installs: 4, uninstalls: 4 });
  });

  it("installs the client error handler at cold boot, before any patch arrives", async () => {
    const initial = coldManifest(IMAGE_A, hash("f"));
    const ports: ClientBootPorts = {
      mount: document.createElement("main"),
      report: vi.fn(),
      invocation: failClosedInvocation(),
      moduleBroker: brokerFor(async (url) => {
        if (url === initial.library[0]!.url) return {};
        if (url === initial.cold.url) return moduleFor(SLOT_A);
        throw new Error(`unexpected module: ${url}`);
      }),
    };

    // Installing only in createPatchLoader left every cold-booted revision that
    // is never patched with no handler at all, so an authored effect that threw
    // took the fork's haltReactivity path with no coded diagnostic. A boot with
    // no patch must arrive already covered.
    expect(errorHandlerProbe).toMatchObject({ active: false, installs: 0 });
    await bootClientRevision(initial, ports);
    expect(errorHandlerProbe).toMatchObject({ active: true, installs: 1, uninstalls: 0 });
    resetBootState();
    expect(errorHandlerProbe).toMatchObject({ active: false, installs: 1, uninstalls: 1 });
  });

  it("applies a predecessor-bound successor whose styled projectId moved", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));

    const result = await h.loader.applyPatch(
      manifest(IMAGE_B, IMAGE_A, [d], {
        projectId: `npr2_b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
    );

    expect(result.landed).toEqual([SLOT_A]);
    expect(h.imports).toEqual([d.url]);
    expect(h.loader.installedImageId).toBe(IMAGE_B);
  });

  it("refuses a patch this image cannot reach without a reload port, whatever its projectId", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));

    // A predecessor this document never installed: it missed a release. Every accept moves the
    // projectId, so a moved one is still this project; the cold path (an exact reload) is the
    // recovery, and this harness has no port to perform it.
    const result = await h.loader.applyPatch(
      manifest(IMAGE_B, IMAGE_C, [d], {
        projectId: `npr2_b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
    );

    expect(result.failed[0]?.params.kind).toBe("inapplicable");
    expect(h.imports).toEqual([]);
    expect(h.beginCalls).toEqual([]);
    expect(h.loader.installedImageId).toBe(IMAGE_A);
  });

  it("prepare does not move lastObserved; abort leaves it on the predecessor", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));
    const handle = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [d]));
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.lastObservedImageId).toBe(IMAGE_A);
    handle.abort();
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.lastObservedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBeNull();
    handle.commit();
    expect(h.loader.installedImageId).toBe(IMAGE_A);
  });

  it("binds a managed-query delta against the installed store", async () => {
    currentClient().dispose();
    let opens = 0;
    installClientExecution(undefined, {
      // The release's table names the query's version.
      identities: createServerIdentityCell(
        serverIdentities({
          queries: [
            {
              queryId: "query-patch",
              queryVersion: "query-patch-v1",
              sourceServerReferenceId: "ref-patch",
              routerKey: "query-patch",
              declarationId: "query-patch-site",
            },
          ],
        }),
      ),
      facet: {
        open: (request, sink) => {
          opens += 1;
          sink.publish({
            type: "snapshot",
            generation: request.generation,
            authority: "server-committed",
            completeness: "complete",
            value: "patched",
          });
          return { dispose: () => undefined };
        },
      },
    });
    defineLive(SLOT_A);
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, {
      default(client: ClientModuleExecutionContext) {
        const [open] = client[MANAGED_QUERY_READ_BINDER]([managedQueryPlan()]);
        client._$define(SLOT_A, () => open!());
      },
    });

    const handle = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [d]));
    expect(handle.failed).toEqual([]);
    expect(h.lands).toHaveLength(1);
    let dispose!: () => void;
    createRoot((rootDispose) => {
      dispose = rootDispose;
      const read = (h.lands[0]!.body as () => () => string | undefined)();
      expect(read()).toBe("patched");
    });
    expect(opens).toBe(1);
    dispose();
    handle.commit();
  });

  it("commit of a prepared successor observes and installs it", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));
    const handle = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [d]));
    handle.commit();
    expect(h.loader.installedImageId).toBe(IMAGE_B);
    expect(h.loader.lastObservedImageId).toBe(IMAGE_B);
    expect(h.loader.failedSuccessorId).toBeNull();
  });

  it("signals a live reveal before the transaction begins and reports the apply in flight", async () => {
    defineLive(SLOT_A);
    const events: string[] = [];
    const successors: unknown[] = [];
    let release: ((value: unknown) => void) | undefined;
    const h = harness({
      events,
      successors,
      importModule: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    const d = delta(SLOT_A, hash("b"));
    expect(h.loader.liveApplyInFlight).toBe(false);
    const applying = h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [d]));
    expect(h.loader.liveApplyInFlight).toBe(true);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    release!(moduleFor(SLOT_A));
    await applying;
    expect(events.slice(0, 2)).toEqual(["reveal-start", "begin"]);
    // A live apply lands bodies as modules resolve: no slot set describes it, so no successor.
    expect(successors).toEqual([undefined]);
    expect(h.loader.revealGeneration).toBe(1);
    expect(h.loader.liveApplyInFlight).toBe(false);
    expect(h.loader.installedImageId).toBe(IMAGE_B);
  });

  it("signals a prepared reveal at commit, not at prepare, with its successor", async () => {
    defineLive(SLOT_A);
    const events: string[] = [];
    const successors: unknown[] = [];
    const h = harness({ events, successors });
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));
    const handle = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [d]));
    expect(events).not.toContain("reveal-start");
    expect(h.loader.revealGeneration).toBe(0);
    handle.commit();
    expect(events.indexOf("reveal-start")).toBeGreaterThan(events.indexOf("begin"));
    expect(events.indexOf("reveal-start")).toBeLessThan(events.indexOf("commit"));
    expect(h.loader.revealGeneration).toBe(1);
    // The image, the generation it moved to, and the slots it writes, adds or removes.
    expect(successors).toEqual([
      { imageId: IMAGE_B, generation: 1, changedSlots: new Set([SLOT_A]) },
    ]);
  });

  it("names a slot the prepared reveal removes among its changed slots", async () => {
    defineLive(SLOT_A, SLOT_B);
    const successors: unknown[] = [];
    const h = harness({ events: [], successors });
    const d = delta(SLOT_B, hash("c"));
    h.modules.set(d.url, moduleFor(SLOT_B));
    const handle = await applyReservedPatch(
      h.loader,
      manifest(IMAGE_B, IMAGE_A, [d], { removed: [SLOT_A] }),
    );
    expect(handle.failed).toEqual([]);
    handle.commit();
    expect(successors).toEqual([
      { imageId: IMAGE_B, generation: 1, changedSlots: new Set([SLOT_B, SLOT_A]) },
    ]);
  });

  it("does not report a revealed successor as failed when exact-head settlement throws", async () => {
    defineLive(SLOT_A);
    const policyCommit = vi.fn(() => {
      throw new Error("ledger settlement unknown");
    });
    const h = harness({
      report: (diagnostic) => {
        if (diagnostic.code === "KST_SIGNAL_INSTALLATION_INCONSISTENT")
          throw new Error("diagnostic sink failed");
      },
      patchPolicy: {
        preparePatch: () =>
          Object.freeze({
            disposition: "delta" as const,
            costs: Object.freeze({
              exactSuccessor: Object.freeze({ moduleRecords: 2 }),
              deltas: Object.freeze({ moduleRecords: 1 }),
            }),
            commit: policyCommit,
            abort: vi.fn(),
          }),
      },
    });
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));
    const prepared = prepareClientPatchHandle(
      await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [d])),
      IMAGE_A,
    );

    expect(h.lands.map(({ slot }) => slot)).toEqual([SLOT_A]);
    let settlement: unknown;
    try {
      prepared.commit();
    } catch (error) {
      settlement = error;
    }
    expect(settlement).toBeInstanceOf(ClientCommitSettlementError);
    expect(settlement).toMatchObject({
      code: "KST_SIGNAL_INSTALLATION_INCONSISTENT",
      fault: "system",
      repairId: "report-system-fault",
      params: { kind: "managed-installation" },
      cause: expect.objectContaining({ message: "ledger settlement unknown" }),
    });
    let retry: unknown;
    try {
      prepared.commit();
    } catch (error) {
      retry = error;
    }
    expect(retry).toBe(settlement);
    expect(h.reports).toContainEqual({
      code: "KST_SIGNAL_INSTALLATION_INCONSISTENT",
      fault: "system",
      repairId: "report-system-fault",
      params: { kind: "managed-installation" },
    });
    expect(policyCommit).toHaveBeenCalledOnce();
    expect(h.loader.installedImageId).toBe(IMAGE_B);
    expect(h.loader.failedSuccessorId).toBeNull();
    expect(h.patchAborts).not.toHaveBeenCalled();
  });

  it("commits or aborts the patch-wide native-query binding transaction with prepare", async () => {
    defineLive(SLOT_A);
    const transactions: Array<{
      readonly commit: ReturnType<typeof vi.fn>;
      readonly abort: ReturnType<typeof vi.fn>;
    }> = [];
    const beginBindings = vi.fn<BeginNativeRouterQueryBindings>((_predecessor, _successor) => {
      const commit = vi.fn();
      const abort = vi.fn();
      transactions.push({ commit, abort });
      return {
        binderFor: () => () => () => async () => undefined,
        touchedSlots: new Set(),
        commit,
        abort,
      };
    });
    const h = harness({ beginNativeRouterQueryBindings: beginBindings });
    const b = delta(SLOT_A, hash("b"));
    h.modules.set(b.url, moduleFor(SLOT_A));
    const aborted = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [b]));
    aborted.abort();
    expect(beginBindings).toHaveBeenNthCalledWith(1, IMAGE_A, IMAGE_B, new Set([SLOT_A]));
    expect(transactions[0]!.commit).not.toHaveBeenCalled();
    expect(transactions[0]!.abort).toHaveBeenCalledOnce();

    const c = delta(SLOT_A, hash("c"));
    h.modules.set(c.url, moduleFor(SLOT_A));
    const committed = await applyReservedPatch(h.loader, manifest(IMAGE_C, IMAGE_A, [c]));
    committed.commit();
    expect(beginBindings).toHaveBeenNthCalledWith(2, IMAGE_A, IMAGE_C, new Set([SLOT_A]));
    expect(transactions[1]!.commit).toHaveBeenCalledOnce();
    expect(transactions[1]!.abort).not.toHaveBeenCalled();
  });

  it("rolls back committed native-query bindings when structural commit throws", async () => {
    defineLive(SLOT_A);
    const commit = vi.fn();
    const abort = vi.fn();
    const boom = new Error("structural-commit-failed");
    const h = harness({
      throwOnCommit: boom,
      beginNativeRouterQueryBindings: () => ({
        binderFor: () => () => () => async () => undefined,
        touchedSlots: new Set(),
        commit,
        abort,
      }),
    });
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));
    const handle = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [d]));

    expect(() => handle.commit()).toThrow(boom);
    expect(commit).toHaveBeenCalledOnce();
    expect(abort).toHaveBeenCalledOnce();
    expect(h.patchAborts).toHaveBeenCalledOnce();
    expect(h.loader.installedImageId).toBe(IMAGE_A);
  });

  it("restores native-query bindings before a failed reveal replays predecessor bodies", async () => {
    defineLive(SLOT_A);
    const order: string[] = [];
    const boom = new Error("structural-commit-failed");
    const h = harness({
      throwOnCommit: boom,
      replayPredecessor: () => order.push("predecessor-replay"),
      beginNativeRouterQueryBindings: () => ({
        binderFor: () => () => () => async () => undefined,
        touchedSlots: new Set(),
        commit: () => {
          order.push("native-commit");
        },
        abort: () => {
          order.push("native-abort");
        },
      }),
    });
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));
    const handle = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [d]));

    expect(() => handle.commit()).toThrow(boom);
    expect(order.slice(0, 3)).toEqual(["native-commit", "native-abort", "predecessor-replay"]);
    expect(h.loader.installedImageId).toBe(IMAGE_A);
  });

  it("keeps predecessor admission identity when a prepared successor is aborted", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));
    const handle = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [d]));

    handle.abort();

    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.lastObservedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBeNull();
  });

  it("overlapping prepare aborts the first handle", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const b = delta(SLOT_A, hash("b"));
    const c = delta(SLOT_A, hash("c"));
    h.modules.set(b.url, moduleFor(SLOT_A));
    h.modules.set(c.url, moduleFor(SLOT_A));
    const handleB = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [b]));
    const handleC = await applyReservedPatch(h.loader, manifest(IMAGE_C, IMAGE_A, [c]));
    handleB.commit();
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    handleC.commit();
    expect(h.loader.installedImageId).toBe(IMAGE_C);
    expect(h.loader.lastObservedImageId).toBe(IMAGE_C);
  });

  it("dispose aborts the open handle", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));
    const handle = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [d]));
    h.loader.dispose();
    handle.commit();
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.lastObservedImageId).toBe(IMAGE_A);
  });

  it("commit of a failed prepare throws KST_ACTIVATION_TRANSACTION_FAILED without installing", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    const handle = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [d]));
    expect(handle.landed).toEqual([]);
    expect(handle.failed[0]?.params.kind).toBe("fetch");
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.lastObservedImageId).toBe(IMAGE_A);
    let thrown: unknown;
    try {
      handle.commit();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBeNull();
    expect(h.loader.lastObservedImageId).toBe(IMAGE_A);
  });

  it("commit of a partial two-slot prepare throws KST_ACTIVATION_TRANSACTION_FAILED without installing", async () => {
    defineLive(SLOT_A, SLOT_B);
    const h = harness();
    const landed = delta(SLOT_A, hash("b"));
    const missed = delta(SLOT_B, hash("c"));
    h.modules.set(landed.url, moduleFor(SLOT_A));
    const handle = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [landed, missed]));
    expect(handle.landed).toEqual([SLOT_A]);
    expect(handle.failed[0]?.params.kind).toBe("fetch");
    let thrown: unknown;
    try {
      handle.commit();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBeNull();
    expect(h.loader.lastObservedImageId).toBe(IMAGE_A);
  });

  it("covering retry after a never-revealed failed prepare does not apply successor correspondence", async () => {
    defineLive(SLOT_A);
    const h = harness();
    const missed = delta(SLOT_A, hash("b"));
    const handle = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [missed]));
    expect(handle.failed[0]?.params.kind).toBe("fetch");
    expect(() => handle.commit()).toThrow(ClientExecutionError);
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBeNull();
    expect(h.loader.lastObservedImageId).toBe(IMAGE_A);

    const cover = delta(SLOT_A, hash("c"));
    h.modules.set(cover.url, moduleFor(SLOT_A));
    const covering = await applyReservedPatch(h.loader, manifest(IMAGE_C, IMAGE_B, [cover]));
    expect(covering.failed[0]?.params.kind).toBe("inapplicable");
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBeNull();
    expect(h.beginCalls).toHaveLength(1);
    covering.commit();
    expect(h.loader.installedImageId).toBe(IMAGE_A);
  });

  it("beginPatch throw during prepare does not admit the successor", async () => {
    defineLive(SLOT_A);
    const reports: LoaderDiagnostic[] = [];
    const loader = createPatchLoader({
      initialImageId: IMAGE_A,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== LIBRARY_HASH,
      moduleBroker: brokerFor(async () => {
        throw new Error("import must not run");
      }),
      report: (diagnostic) => reports.push(diagnostic),
      beginPatch: () => {
        throw new Error("begin-boom");
      },
      installErrorHandler: () => ({ uninstall: () => undefined }),
    });
    const handle = await applyReservedPatch(
      loader,
      manifest(IMAGE_B, IMAGE_A, [delta(SLOT_A, hash("b"))]),
    );
    expect(handle.failed[0]?.params.kind).toBe("shape");
    expect(loader.installedImageId).toBe(IMAGE_A);
    expect(loader.failedSuccessorId).toBeNull();
    expect(loader.lastObservedImageId).toBe(IMAGE_A);
    handle.commit();
    expect(loader.installedImageId).toBe(IMAGE_A);
    expect(loader.failedSuccessorId).toBeNull();
    expect(loader.lastObservedImageId).toBe(IMAGE_A);
    loader.dispose();
  });

  it("covering retry after a reveal throw applies against the failed successor", async () => {
    defineLive(SLOT_A);
    const boom = new Error("successor-body-boom");
    const h = harness({ throwOnCommit: boom });
    const first = delta(SLOT_A, hash("b"));
    h.modules.set(first.url, moduleFor(SLOT_A));
    const handle = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [first]));
    expect(() => handle.commit()).toThrow(boom);
    expect(h.loader.failedSuccessorId).toBe(IMAGE_B);
    expect(h.loader.lastObservedImageId).toBe(IMAGE_B);

    const cover = delta(SLOT_A, hash("c"));
    h.modules.set(cover.url, moduleFor(SLOT_A));
    const covering = await applyReservedPatch(h.loader, manifest(IMAGE_C, IMAGE_B, [cover]));
    expect(covering.failed).toEqual([]);
    expect(h.beginCalls).toHaveLength(2);
    covering.abort();
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBe(IMAGE_B);
  });

  it("commit throw leaves installed on predecessor and observes the failed successor", async () => {
    defineLive(SLOT_A);
    const boom = new Error("successor-body-boom");
    const h = harness({ throwOnCommit: boom });
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));
    const handle = await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [d]));
    expect(h.loader.lastObservedImageId).toBe(IMAGE_A);
    expect(() => handle.commit()).toThrow(boom);
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBe(IMAGE_B);
    expect(h.loader.lastObservedImageId).toBe(IMAGE_B);
  });

  it("overlapping prepare of a throwing successor restores the predecessor identity", async () => {
    defineLive(SLOT_A);
    const boom = new Error("from-C-boom");
    const h = harness({ throwOnCommit: boom });
    const b = delta(SLOT_A, hash("b"));
    const c = delta(SLOT_A, hash("c"));
    h.modules.set(b.url, moduleFor(SLOT_A));
    h.modules.set(c.url, moduleFor(SLOT_A));
    await applyReservedPatch(h.loader, manifest(IMAGE_B, IMAGE_A, [b]));
    const handleC = await applyReservedPatch(h.loader, manifest(IMAGE_C, IMAGE_A, [c]));
    expect(() => handleC.commit()).toThrow(boom);
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBe(IMAGE_C);
    expect(h.loader.lastObservedImageId).toBe(IMAGE_C);
  });

  it("scopes the live pending-write reveal without spanning module delivery", async () => {
    const kernelJournal = await vi.importActual<JournalModule>(JOURNAL_MODULE);
    const scopes: string[] = [];
    installClientReactiveJournal(
      (config) => {
        const installed = kernelJournal.installJournal(config);
        return {
          withStimulus<T>(site: string, fn: () => T): T {
            scopes.push(`begin:${site}`);
            try {
              return installed.withStimulus(site, fn);
            } finally {
              scopes.push(`end:${site}`);
            }
          },
          beginStimulus(site: string) {
            scopes.push(`begin:${site}`);
            return installed.beginStimulus(site);
          },
          beginSuccessor(parent) {
            scopes.push(`begin:successor:${parent.transaction}`);
            return installed.beginSuccessor(parent);
          },
          endStimulus(token) {
            scopes.push(token.site === "async-successor" ? "end:successor" : `end:${token.site}`);
            installed.endStimulus(token);
          },
        };
      },
      () => {},
      flush,
      journalConfig(kernelJournal.CANONICAL_BUDGET_EXCEEDED),
    );
    defineLive(SLOT_A, SLOT_B);
    const h = harness();
    const d = delta(SLOT_A, hash("b"));
    h.modules.set(d.url, moduleFor(SLOT_A));

    await h.loader.applyPatch(manifest(IMAGE_B, IMAGE_A, [d]));

    expect(scopes).toEqual([
      "begin:accepted-revision",
      "end:accepted-revision",
      "begin:successor:1",
      "end:successor",
    ]);

    const setters: Array<(value: number) => number> = [];
    createRoot(() => {
      const values: Array<() => number> = [];
      for (let i = 0; i <= 100; i++) {
        const [value, setValue] = createSignal(0, { ownedWrite: i !== 0 });
        values.push(value);
        setters.push(setValue);
      }
      for (let i = 0; i < 100; i++) {
        createEffect(
          () => values[i]!(),
          (value) => {
            setters[i + 1]!(value);
          },
        );
      }
      createEffect(
        () => values[100]!(),
        () => undefined,
      );
      flush();
    });

    const terminalDelta = delta(SLOT_A, hash("c"));
    const siblingDelta = delta(SLOT_B, hash("d"));
    let siblingEntries = 0;
    h.modules.set(terminalDelta.url, {
      default(client: ClientExecutionContext) {
        setters[0]!(1);
        flush();
        client._$define(SLOT_A, () => SLOT_A);
      },
    });
    h.modules.set(siblingDelta.url, {
      default(client: ClientExecutionContext) {
        siblingEntries += 1;
        client._$define(SLOT_B, () => SLOT_B);
      },
    });
    const reportsBefore = h.reports.length;
    const failuresBefore = h.failures.length;
    const landsBefore = h.lands.length;
    let queuedRuns = 0;
    const applying = h.loader.applyPatch(manifest(IMAGE_C, IMAGE_B, [terminalDelta, siblingDelta]));
    const alreadyQueued = enqueueClientTask(async () => {
      queuedRuns += 1;
    });
    let terminal: unknown;
    try {
      await applying;
    } catch (error) {
      terminal = error;
    }
    let queuedTerminal: unknown;
    try {
      await alreadyQueued;
    } catch (error) {
      queuedTerminal = error;
    }

    expect(isPermanentReactiveHalt(terminal)).toBe(true);
    expect(queuedTerminal).toBe(terminal);
    expect(queuedRuns).toBe(0);
    expect(siblingEntries).toBe(0);
    expect(h.lands).toHaveLength(landsBefore);
    expect(h.reports).toHaveLength(reportsBefore);
    expect(h.failures).toHaveLength(failuresBefore);
    expect(h.loader.installedImageId).toBe(IMAGE_B);
    expect(h.loader.failedSuccessorId).toBeNull();
    expect(h.loader.lastObservedImageId).toBe(IMAGE_B);
  });
});
