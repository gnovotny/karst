// @vitest-environment jsdom

/**
 * These cases inject a fake module namespace exporting `bootClientRevision`.
 * That is legitimate only because a separate integration test drives the real
 * `@karst/client-runtime/image` boot. An unexplained fake would read as
 * coverage of the boot, which this file is not.
 *
 * The fake is typed against `ClientRevisionBootPorts` from `@karst/atlas` — the same
 * contract the glue passes to the export — so dropping a port field is a
 * `tsc` failure rather than a green mutant.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";

import { createInvocationTransportPort } from "@karst/client-runtime/invocation-transport";
import {
  createDocumentLibraryTrackerV1,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  type ClientRevisionBootPorts,
  type PatchManifest,
  type RevisionManifest,
} from "@karst/atlas";

import {
  prepareClientRevision,
  documentReload,
  documentLibraryTrackerFor,
  ClientRevisionGlueError,
  type ClientRevisionGluePorts,
} from "../src/client-executor-boot";
import { createProjectBrowserClient } from "../src/project-browser-client";
import type { ProjectBrowserTransport } from "../src/project-browser-transport";
import type {
  ProjectBrowserClientStateRequestV1,
  ProjectBrowserReleaseV1,
} from "../src/project-browser-protocol";
import { createModuleBroker, ModuleBudgetRefusal } from "../src/module-broker";

const HEX_A = "a".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_B = "b".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_1 = "1".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const B3_A = `b3:${HEX_A}`;
const B3_B = `b3:${HEX_B}`;
const B3_1 = `b3:${HEX_1}`;
const LIBRARY_URL = `/m/b3-${HEX_A}.js`;
const PROJECT_ID = `npr2_b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const sourceTarget = certifiedSourceTargetV1({
  revision: 1,
  head: {
    sessionId: "session",
    walEpoch: "epoch",
    seq: 1,
    projectId: PROJECT_ID,
  },
  acceptedRevisionId: `apr2_b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  acceptedTransitionId: `apt3_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  correspondenceId: `pci1_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  rosterId: `b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
});

/** Records work-counter spans (call counts) while a case runs. */
function observeWork() {
  const spans = new Map<string, number>();
  const host = globalThis as { __karstWorkSinkV1?: unknown };
  host.__karstWorkSinkV1 = {
    count() {},
    span(name: string) {
      spans.set(name, (spans.get(name) ?? 0) + 1);
    },
    mark() {},
  };
  return {
    spans,
    stop() {
      delete host.__karstWorkSinkV1;
    },
  };
}

/** A decoded project revision, as the browser runtime adapter hands it over: patch-shaped. */
function manifest(over: Partial<RevisionManifest> = {}): PatchManifest {
  const imageId = asReleaseImageId(`b3:${HEX_1}`);
  return {
    imageId,
    compilerExecutionId: over.compilerExecutionId ?? imageId,
    projectId: PROJECT_ID,
    library: [{ url: LIBRARY_URL, hash: B3_A }],
    cold: { url: `/m/b3-${HEX_B}.js`, hash: B3_B },
    entry: "app/main.tsx#App",
    ecosystemTouched: [],
    predecessorImageId: asReleaseImageId(B3_A),
    deltas: [],
    removed: [],
    sourceTarget,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId,
      predecessorImageId: asReleaseImageId(B3_A),
      bindings: [],
      renames: [],
      disposals: [],
    }),
    signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, asReleaseImageId(B3_A)),
    ...over,
  };
}

/**
 * `executor` is not a `RevisionManifest` field any more, so a
 * frame carrying it is off-type by construction. The cast is the point of the
 * helper — these cases are about what the glue does with a wire frame `tsc`
 * would never have let an in-repo producer build.
 */
function withExecutor(value: unknown): RevisionManifest {
  return Object.assign({}, manifest(), { executor: value }) as RevisionManifest;
}

function patchManifest(over: Partial<PatchManifest> = {}): PatchManifest {
  const imageId = asReleaseImageId(B3_A);
  const successorImageId = asReleaseImageId(`b3:${HEX_1}`);
  return {
    ...manifest(),
    imageId: successorImageId,
    compilerExecutionId: successorImageId,
    predecessorImageId: imageId,
    deltas: [
      {
        slot: "app/main.tsx#TaskList",
        url: clientModuleUrl(B3_B),
        hash: B3_B,
      },
    ],
    removed: ["app/main.tsx#Departed"],
    sourceTarget,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId: successorImageId,
      predecessorImageId: imageId,
      bindings: [],
      renames: [],
      disposals: [],
    }),
    signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, successorImageId, imageId),
    ...over,
  };
}

type PortOverrides = Omit<Partial<ClientRevisionGluePorts>, "moduleBroker"> & {
  readonly importModule?: (url: string) => Promise<unknown>;
  readonly moduleBroker?: ReturnType<typeof createModuleBroker>;
};

type OptionalKeys<T> = {
  [K in keyof T]-?: {} extends Pick<T, K> ? K : never;
}[keyof T];

function failClosedInvocation() {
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

function silentPorts(over: PortOverrides = {}): ClientRevisionGluePorts {
  const {
    importModule = async () => ({ bootClientRevision: vi.fn() }),
    moduleBroker = createModuleBroker({
      nativeImport: importModule,
      budget: Object.freeze({ mode: "count-only", moduleRecords: 100 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    }),
    ...ports
  } = over;
  return {
    moduleBroker,
    libraryTracker: createDocumentLibraryTrackerV1(),
    mount: document.createElement("main"),
    report: () => undefined,
    invocation: failClosedInvocation(),
    onBeforeBoot: async () => undefined,
    ...ports,
  };
}

function syntheticBudgetRefusal(params: Record<string, unknown>): ModuleBudgetRefusal {
  const refusal = Object.create(ModuleBudgetRefusal.prototype) as ModuleBudgetRefusal;
  Object.defineProperties(refusal, {
    message: {
      configurable: true,
      value: "KST_CLIENT_MODULE_BUDGET_EXCEEDED: synthetic budget refusal",
    },
    repair: {
      configurable: true,
      value: Object.freeze({
        id: "reload-or-raise-client-module-budget",
        params,
      }),
    },
  });
  return refusal;
}

function rejectingBroker(error: unknown): ReturnType<typeof createModuleBroker> {
  return {
    broker: {
      importServed: async () => {
        throw error;
      },
      importAuthored: async () => {
        throw error;
      },
      history: () => [],
    },
    control: {},
  } as unknown as ReturnType<typeof createModuleBroker>;
}

/** A served library whose `bootClientRevision` carries the `prepareCold` export the glue calls. */
function preparingBoot() {
  const prepareCold = vi.fn(
    async (_manifest: RevisionManifest, _ports: ClientRevisionBootPorts) => ({
      imageId: "image",
      reveal() {},
      rollback() {},
      finalize() {},
    }),
  );
  return Object.assign(vi.fn(), { prepareCold });
}

describe("prepareClientRevision", () => {
  it.each([
    [undefined, undefined],
    [false, true],
  ] as const)(
    "hands a cold manifest's runtimeTracking (%s) and reactiveJournal (%s) to the boot",
    async (runtimeTracking, reactiveJournal) => {
      const boot = preparingBoot();
      await prepareClientRevision(
        manifest({
          ...(runtimeTracking === undefined ? {} : { runtimeTracking }),
          ...(reactiveJournal === undefined ? {} : { reactiveJournal }),
        }),
        silentPorts({ importModule: async () => ({ bootClientRevision: boot }) }),
      );
      expect(boot.prepareCold).toHaveBeenCalledOnce();
      expect(boot.prepareCold.mock.calls[0]![0].runtimeTracking).toBe(runtimeTracking);
      expect(boot.prepareCold.mock.calls[0]![0].reactiveJournal).toBe(reactiveJournal);
    },
  );

  it("keeps document claims after failed preparation, import removal and mount replacement", async () => {
    const isolatedDocument = document.implementation.createHTMLDocument();
    const tracker = documentLibraryTrackerFor(isolatedDocument);
    expect(documentLibraryTrackerFor(isolatedDocument)).toBe(tracker);
    const partition = B3_B as `b3:${string}`;
    const link = { url: clientModuleUrl(B3_1), hash: B3_1 };
    const imported = vi.fn(async () => {
      throw new Error("partial library evaluation failed");
    });
    await expect(
      prepareClientRevision(
        manifest({ library: [...manifest().library, link], libraryBinding: { partition } }),
        silentPorts({ libraryTracker: tracker, importModule: imported }),
      ),
    ).rejects.toThrow();
    expect(tracker.current()?.partition).toBe(partition);
    // An attempt with no installed-library imports does not release prior module records.
    const boot = preparingBoot();
    await prepareClientRevision(
      manifest(),
      silentPorts({
        libraryTracker: tracker,
        importModule: async () => ({ bootClientRevision: boot }),
      }),
    );
    const conflictingImport = vi.fn(async () => ({ bootClientRevision: preparingBoot() }));
    await expect(
      prepareClientRevision(
        manifest({
          library: [...manifest().library, link],
          libraryBinding: { partition: B3_1 as `b3:${string}` },
        }),
        silentPorts({ libraryTracker: tracker, importModule: conflictingImport }),
      ),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: { kind: "reload-required" },
    });
    expect(conflictingImport).not.toHaveBeenCalled();
    // A different base module cannot start a fresh runtime-owned record in the same document.
    await expect(
      prepareClientRevision(
        manifest({ library: [{ url: clientModuleUrl(B3_B), hash: B3_B }] }),
        silentPorts({ libraryTracker: tracker, importModule: conflictingImport }),
      ),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: { kind: "reload-required" },
    });
    expect(conflictingImport).not.toHaveBeenCalled();
  });

  it.each(["base", "partition"] as const)(
    "reloads after failed cold preparation when the %s changes, before importing",
    async (changed) => {
      const libraryTracker = createDocumentLibraryTrackerV1();
      const link = { url: clientModuleUrl(B3_1), hash: B3_1 };
      const first = manifest({
        library: [...manifest().library, link],
        libraryBinding: { partition: B3_B as `b3:${string}` },
      });
      await expect(
        prepareClientRevision(
          first,
          silentPorts({
            libraryTracker,
            importModule: async () => {
              throw new Error("first library evaluation failed");
            },
          }),
        ),
      ).rejects.toThrow();
      const next = manifest({
        library:
          changed === "base" ? [{ url: clientModuleUrl(B3_B), hash: B3_B }, link] : first.library,
        libraryBinding: { partition: (changed === "partition" ? B3_1 : B3_B) as `b3:${string}` },
      });
      const importModule = vi.fn(async () => ({ bootClientRevision: preparingBoot() }));
      const report = vi.fn();
      const ports = silentPorts({ libraryTracker, importModule, report });
      const postClientState = vi.fn(async (request: ProjectBrowserClientStateRequestV1) => ({
        revision: 1 as const,
        kind: "client-held" as const,
        cursor: request.cursor,
        projectId: request.projectId,
        versionId: request.versionId,
      }));
      const release: ProjectBrowserReleaseV1 = {
        projectId: PROJECT_ID,
        versionId: B3_1 as `b3:${string}`,
        publicationRef: `pp1_${B3_1}` as `pp1_b3:${string}`,
        revision: {
          path: "/assets/client-revision.json",
          digest: B3_A as `b3:${string}`,
          bytes: 1,
          mediaType: "application/json",
        },
        stylesheet: {
          path: `/__karst/stylesheet/input/${B3_B}`,
          digest: B3_B as `b3:${string}`,
          bytes: 1,
          mediaType: "text/css",
        },
      };
      const reloadDocument = vi.fn();
      const client = createProjectBrowserClient({
        transport: { postClientState } as unknown as ProjectBrowserTransport,
        installer: {
          async prepare() {
            await prepareClientRevision(next, ports);
            throw new Error("conflicting cold preparation unexpectedly succeeded");
          },
          async prepareFresh() {
            throw new Error("conflict must replace the document");
          },
          discardPoisoned() {},
        },
        fence: { setFenced() {} },
        bounds: {
          sseMaxEventBytes: 4096,
          sseMaxFieldBytes: 4096,
          immutableCacheEntries: 2,
          immutableCacheBytes: 4096,
          immutableAssetBytes: 4096,
        },
        reloadDocument,
      });
      try {
        expect(
          await client.installSnapshot({
            revision: 1,
            kind: "snapshot",
            cursor: { epoch: "host", seq: 2 },
            release,
          }),
        ).toBe("stale");
        expect(report).toHaveBeenCalledWith(
          expect.objectContaining({
            code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
            fault: "system",
            params: { kind: "reload-required", fault: "client", imageId: next.imageId },
            repairId: "report-system-fault",
          }),
        );
        expect(importModule).not.toHaveBeenCalled();
        expect(reloadDocument).toHaveBeenCalledOnce();
        expect(postClientState).toHaveBeenCalledWith(
          expect.objectContaining({ kind: "reloading", reason: "library-changed" }),
          release,
        );
      } finally {
        await client.stop();
      }
    },
  );

  it("refuses an uncertified cold revision before importing browser code", async () => {
    const importModule = vi.fn(async () => ({ bootClientRevision: vi.fn() }));
    const {
      sourceTarget: _sourceTarget,
      applicationPlan: _applicationPlan,
      ...uncertified
    } = manifest();
    await expect(
      prepareClientRevision(uncertified as RevisionManifest, silentPorts({ importModule })),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
      params: { reason: "invalid-patch-manifest" },
    });
    expect(importModule).not.toHaveBeenCalled();
  });

  it("uses the pre-existing broker for the first library and passes that same instance to runtime", async () => {
    const boot = preparingBoot();
    const nativeImport = vi.fn(async () => ({ bootClientRevision: boot }));
    const core = createModuleBroker({
      nativeImport,
      budget: Object.freeze({ mode: "count-only", moduleRecords: 2 }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => Object.freeze({}),
    });
    const legacyImport = vi.fn(async () => ({ bootClientRevision: boot }));
    const ports = silentPorts({ importModule: legacyImport, moduleBroker: core });

    await prepareClientRevision(manifest(), ports);

    expect(legacyImport).not.toHaveBeenCalled();
    expect(nativeImport).toHaveBeenCalledExactlyOnceWith(LIBRARY_URL);
    expect(boot.prepareCold.mock.calls[0]![1].moduleBroker).toBe(core.broker);
    expect(core.broker.history()).toEqual([
      {
        ref: { ...manifest().library[0]!, kind: "library" },
        status: "loaded",
      },
    ]);
  });

  it("imports the library URL and calls prepareCold off the returned bootClientRevision", async () => {
    const boot = preparingBoot();
    const importModule = vi.fn(async () => ({ bootClientRevision: boot }));
    const mount = document.createElement("main");
    const ports = silentPorts({ importModule, mount, report: vi.fn() });
    await prepareClientRevision(manifest(), ports);
    expect(importModule).toHaveBeenCalledExactlyOnceWith(LIBRARY_URL);
    expect(boot.prepareCold).toHaveBeenCalledOnce();
    const handed = boot.prepareCold.mock.calls[0]![1];
    expect(handed.mount).toBe(mount);
    expect(Object.hasOwn(handed, "reload")).toBe(false);
    expect(handed.moduleBroker).toBe(ports.moduleBroker.broker);
    expect(handed.report).toBe(ports.report);
    expect(handed.invocation).toBe(ports.invocation);
  });

  it("refuses a namespace with no bootClientRevision as a coded error, not a TypeError", async () => {
    const report = vi.fn();
    let caught: unknown;
    try {
      await prepareClientRevision(
        manifest(),
        silentPorts({
          importModule: async () => ({}),
          report,
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ClientRevisionGlueError);
    expect(caught).not.toBeInstanceOf(TypeError);
    const refusal = caught as ClientRevisionGlueError;
    expect(refusal.code).toBe("KST_CLIENT_REVISION_ADMISSION_REFUSED");
    expect(refusal.params.reason).toBe("missing-export");
    expect(refusal.params.url).toBe(LIBRARY_URL);
    // The reported diagnostic must carry the attribution the error owns. Reporting code +
    // message + params alone left the shell to invent `system`/`report-system-fault` from a
    // fallback and present the guess as the runtime's verdict.
    expect(report).toHaveBeenCalledExactlyOnceWith({
      code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
      fault: "system",
      message: refusal.message,
      params: refusal.params,
      repairId: "report-system-fault",
    });
  });

  it("refuses a bootClientRevision export that is not a function", async () => {
    await expect(
      prepareClientRevision(
        manifest(),
        silentPorts({
          importModule: async () => ({ bootClientRevision: 1 }),
        }),
      ),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
      params: { reason: "missing-export" },
    });
  });

  /**
   * `executor: "interpreter"` used to be a SILENT no-op here: the
   * glue returned without importing, without booting and without reporting, so
   * the page sat with no revision applied and no diagnostic saying why. That is
   * a forbidden silent fallback, and it is now a coded refusal like any other
   * carrier of the retired field.
   */
  it("refuses executor: interpreter instead of returning silently", async () => {
    const importModule = vi.fn(async () => ({ bootClientRevision: vi.fn() }));
    const report = vi.fn();
    await expect(
      prepareClientRevision(withExecutor("interpreter"), silentPorts({ importModule, report })),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
      params: { reason: "retired-executor-field" },
    });
    expect(importModule).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledOnce();
  });

  it("refuses any executor value and does not import", async () => {
    const importModule = vi.fn(async () => ({ bootClientRevision: vi.fn() }));
    const report = vi.fn();
    // `"solid"` is in this list on purpose: the field is retired, so the value
    // this build once accepted is refused on exactly the same ground as "foo".
    // `undefined` too — an own property whose value is undefined is still the
    // field being present, which is why the gate asks `Object.hasOwn`.
    for (const executor of ["solid", "foo", "", "SOLID", undefined]) {
      importModule.mockClear();
      report.mockClear();
      await expect(
        prepareClientRevision(withExecutor(executor), silentPorts({ importModule, report })),
      ).rejects.toMatchObject({
        code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
        params: { reason: "retired-executor-field" },
      });
      expect(importModule).not.toHaveBeenCalled();
      expect(report).toHaveBeenCalledOnce();
    }
  });

  it("does not pass a bare reload member through glue boot ports", async () => {
    type BootHasReload = "reload" extends keyof ClientRevisionBootPorts ? true : false;
    type GlueHasReload = "reload" extends keyof ClientRevisionGluePorts ? true : false;
    const bootHasReload: BootHasReload = false;
    const glueHasReload: GlueHasReload = false;
    expect(bootHasReload).toBe(false);
    expect(glueHasReload).toBe(false);

    const boot = preparingBoot();
    const ports = silentPorts({ importModule: async () => ({ bootClientRevision: boot }) });
    await prepareClientRevision(manifest(), ports);
    await prepareClientRevision(patchManifest(), ports);
    expect(boot.prepareCold).toHaveBeenCalledTimes(2);
    for (const [, handed] of boot.prepareCold.mock.calls) {
      expect(Object.hasOwn(handed, "reload")).toBe(false);
    }
  });

  it("documentReload calls location.reload for auth recovery, not as a boot port", () => {
    const reload = vi.fn();
    const host = {
      defaultView: { location: { reload } },
    } as unknown as Document;
    documentReload(host)();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("has no static import of client compiler, client image, or solid-js", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../src/client-executor-boot.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/from\s+["']@karst\/client-compiler/);
    expect(source).not.toMatch(/import\s+["']@karst\/client-compiler/);
    expect(source).not.toMatch(/from\s+["']@karst\/client-runtime\/(?:image|image-shared)/);
    expect(source).not.toMatch(/import\s+["']@karst\/client-runtime\/(?:image|image-shared)/);
    expect(source).not.toMatch(/from\s+["']solid-js/);
    expect(source).not.toMatch(/import\s+["']solid-js/);
  });

  it("hands the admitted single-flight publication to the boot", async () => {
    const boot = preparingBoot();
    const singleFlightPublication = { revision: 2 as const, routerSlot: "app/main.tsx#Router" };
    await prepareClientRevision(
      manifest({ singleFlightPublication }),
      silentPorts({ importModule: async () => ({ bootClientRevision: boot }) }),
    );
    expect(boot.prepareCold.mock.calls[0]![0].singleFlightPublication).toEqual(
      singleFlightPublication,
    );
    await expect(
      prepareClientRevision(
        manifest({ singleFlightPublication: { revision: 1 } as never }),
        silentPorts({ importModule: async () => ({ bootClientRevision: boot }) }),
      ),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
      params: { reason: "invalid-patch-manifest" },
    });
  });

  it("refuses a manifest whose library list is empty at its admission", async () => {
    await expect(
      prepareClientRevision(manifest({ library: [] }), silentPorts()),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
      params: { reason: "invalid-patch-manifest" },
    });
  });

  it("reports a native broker rejection as attributed KST_CLIENT_REVISION_DELIVERY_REFUSED", async () => {
    await expect(
      prepareClientRevision(
        manifest(),
        silentPorts({
          importModule: async () => {
            throw new TypeError("Failed to fetch");
          },
        }),
      ),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: { kind: "fetch", imageId: manifest().imageId, fault: "client" },
    });
  });

  it("copies typed broker refusal params and rejects invalid values", async () => {
    const sourceSites = ["app/main.tsx#App@site"];
    const refusal = syntheticBudgetRefusal({
      retained: 1.5,
      reloadCanFit: false,
      sites: sourceSites,
    });
    const report = vi.fn();
    await expect(
      prepareClientRevision(
        manifest(),
        silentPorts({ moduleBroker: rejectingBroker(refusal), report }),
      ),
    ).rejects.toBe(refusal);

    const reported = report.mock.calls[0]![0]!;
    expect(reported).toMatchObject({
      code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED",
      fault: "system",
      repairId: "reload-or-raise-client-module-budget",
      params: {
        retained: 1.5,
        reloadCanFit: false,
        sites: ["app/main.tsx#App@site"],
      },
    });
    expect(reported.params.retained).toBe(1.5);
    expect(reported.params.reloadCanFit).toBe(false);
    expect(reported.params.sites).not.toBe(sourceSites);
    expect(Object.isFrozen(reported.params)).toBe(true);
    expect(Object.isFrozen(reported.params.sites)).toBe(true);

    const invalid = syntheticBudgetRefusal({ invalid: Number.NaN });
    const invalidReport = vi.fn();
    await expect(
      prepareClientRevision(
        manifest(),
        silentPorts({ moduleBroker: rejectingBroker(invalid), report: invalidReport }),
      ),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
      params: { reason: "import-failed" },
    });
    expect(invalidReport).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: "KST_CLIENT_REVISION_ADMISSION_REFUSED" }),
    );
  });

  /**
   * The old gate snapshotted `executor` once so a getter could not report
   * `"solid"` to the allow-list and something else to the boot. There is no
   * allow-list left, and the presence test never reads the value at all: an own
   * accessor is refused with its getter uninvoked.
   */
  it("refuses an executor accessor without invoking its getter", async () => {
    const boot = vi.fn(async () => ({ carried: new Map() }));
    const importModule = vi.fn(async () => ({ bootClientRevision: boot }));
    let reads = 0;
    const base = manifest();
    const flipping = {
      imageId: base.imageId,
      projectId: base.projectId,
      library: base.library,
      cold: base.cold,
      entry: base.entry,
      ecosystemTouched: base.ecosystemTouched,
      get executor() {
        reads += 1;
        return reads === 1 ? "solid" : "foo";
      },
    } as unknown as RevisionManifest;
    await expect(
      prepareClientRevision(flipping, silentPorts({ importModule })),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
      params: { reason: "retired-executor-field" },
    });
    expect(importModule).not.toHaveBeenCalled();
    expect(boot).not.toHaveBeenCalled();
    expect(reads).toBe(0);
  });

  /**
   * The inverse of the refusal, and the reason the gate asks `Object.hasOwn`
   * rather than `manifest.executor !== undefined`: an `executor` reachable only
   * through a hostile prototype is NOT the frame carrying the field, so it is not
   * refused as one. `hasOwn` is false; the manifest admission then refuses the
   * non-plain object before any import.
   */
  it("does not refuse an executor reachable only through the prototype", async () => {
    const importModule = vi.fn(async () => ({ bootClientRevision: preparingBoot() }));
    const inherited = Object.assign(
      Object.create({ executor: "solid" }),
      manifest(),
    ) as RevisionManifest;
    expect(Object.hasOwn(inherited, "executor")).toBe(false);
    await expect(
      prepareClientRevision(inherited, silentPorts({ importModule })),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
      params: { reason: "invalid-patch-manifest" },
    });
    expect(importModule).not.toHaveBeenCalled();
  });

  it("calls onBeforeBoot after admission and not when admission refuses", async () => {
    const onBeforeBoot = vi.fn(async () => undefined);
    const boot = preparingBoot();
    await prepareClientRevision(
      manifest(),
      silentPorts({
        importModule: async () => ({ bootClientRevision: boot }),
        onBeforeBoot,
      }),
    );
    expect(onBeforeBoot).toHaveBeenCalledOnce();
    expect(onBeforeBoot.mock.invocationCallOrder[0]!).toBeLessThan(
      boot.prepareCold.mock.invocationCallOrder[0]!,
    );

    onBeforeBoot.mockClear();
    await expect(
      prepareClientRevision(manifest({ library: [] }), silentPorts({ onBeforeBoot })),
    ).rejects.toMatchObject({ params: { reason: "invalid-patch-manifest" } });
    expect(onBeforeBoot).not.toHaveBeenCalled();
  });

  it("prepareCold: onLibrary runs before onBeforeBoot and prepareCold; a rollback or a failed preparation undoes it", async () => {
    const order: string[] = [];
    const ports = (prepareCold: () => Promise<unknown>) =>
      silentPorts({
        importModule: async () => ({ bootClientRevision: Object.assign(vi.fn(), { prepareCold }) }),
        onLibrary: () => {
          order.push("library");
          return () => {
            order.push("undo");
          };
        },
        onBeforeBoot: async () => {
          order.push("before-boot");
        },
      });
    const prepared = await prepareClientRevision(
      manifest(),
      ports(async () => {
        order.push("prepare");
        return {
          imageId: "image",
          reveal() {},
          rollback() {
            order.push("rollback");
          },
          finalize() {
            order.push("finalize");
          },
        };
      }),
    );
    expect(order).toEqual(["library", "before-boot", "prepare"]);
    prepared.rollback();
    expect(order).toEqual(["library", "before-boot", "prepare", "rollback", "undo"]);

    order.length = 0;
    const kept = await prepareClientRevision(
      manifest(),
      ports(async () => ({
        imageId: "image",
        reveal() {},
        rollback() {},
        finalize() {
          order.push("finalize");
        },
      })),
    );
    kept.finalize();
    expect(order).toEqual(["library", "before-boot", "finalize"]);

    order.length = 0;
    await expect(
      prepareClientRevision(
        manifest(),
        ports(async () => {
          throw new Error("prepare failed");
        }),
      ),
    ).rejects.toThrow("prepare failed");
    expect(order).toEqual(["library", "before-boot", "undo"]);
  });

  it("prepareCold: admits a manifest once, normalizing each plan once", async () => {
    const ports = silentPorts({
      importModule: async () => ({
        bootClientRevision: Object.assign(vi.fn(), {
          prepareCold: async () => ({
            imageId: "image",
            reveal() {},
            rollback() {},
            finalize() {},
          }),
        }),
      }),
    });
    for (const input of [patchManifest(), manifest()]) {
      const work = observeWork();
      try {
        await prepareClientRevision(input, ports);
      } finally {
        work.stop();
      }
      expect(work.spans.get("program.admit-patch-manifest")).toBe(1);
      expect(work.spans.get("program.validate-revision-manifest")).toBeUndefined();
      expect(work.spans.get("program.normalize-signal-plan")).toBe(1);
      expect(work.spans.get("program.normalize-application-plan")).toBe(1);
    }
    await expect(
      prepareClientRevision(
        manifest({ library: [{ url: "https://evil.example/x.js", hash: B3_A }] }),
        ports,
      ),
    ).rejects.toMatchObject({
      code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
      params: { reason: "invalid-patch-manifest" },
    });
  });

  it("refuses to import or boot when onBeforeBoot is omitted", async () => {
    const importModule = vi.fn(async () => ({ bootClientRevision: vi.fn() }));
    const ports = {
      importModule,
      mount: document.createElement("main"),
      report: () => undefined,
      invocation: failClosedInvocation(),
    } as unknown as ClientRevisionGluePorts;
    await expect(prepareClientRevision(manifest(), ports)).rejects.toThrow(/onBeforeBoot/);
    expect(importModule).not.toHaveBeenCalled();
  });

  it("makes invocation a required boot port rather than an optional omission", () => {
    type BootInvocationOptional =
      "invocation" extends OptionalKeys<ClientRevisionBootPorts> ? true : false;
    type GlueInvocationOptional =
      "invocation" extends OptionalKeys<ClientRevisionGluePorts> ? true : false;
    const bootOptional: BootInvocationOptional = false;
    const glueOptional: GlueInvocationOptional = false;
    expect(bootOptional).toBe(false);
    expect(glueOptional).toBe(false);
  });

  it("refuses to import or boot when invocation is omitted", async () => {
    const importModule = vi.fn(async () => ({ bootClientRevision: vi.fn() }));
    const ports = {
      importModule,
      mount: document.createElement("main"),
      report: () => undefined,
      onBeforeBoot: async () => undefined,
    } as unknown as ClientRevisionGluePorts;
    await expect(prepareClientRevision(manifest(), ports)).rejects.toThrow(/invocation/);
    expect(importModule).not.toHaveBeenCalled();
  });

  it("refuses to import or boot when invocation is not an accept port", async () => {
    const importModule = vi.fn(async () => ({ bootClientRevision: vi.fn() }));
    const ports = {
      ...silentPorts({ importModule }),
      invocation: { notAPort: true },
    } as unknown as ClientRevisionGluePorts;
    await expect(prepareClientRevision(manifest(), ports)).rejects.toThrow(/invocation/);
    expect(importModule).not.toHaveBeenCalled();
  });

  it("forwards the exact invocation object to cold and patch-shaped preparation", async () => {
    const invocation = failClosedInvocation();
    const boot = preparingBoot();
    const ports = silentPorts({
      importModule: async () => ({ bootClientRevision: boot }),
      invocation,
    });

    await prepareClientRevision(manifest(), ports);
    await prepareClientRevision(patchManifest(), ports);

    expect(boot.prepareCold.mock.calls.map(([, handed]) => handed.invocation)).toEqual([
      invocation,
      invocation,
    ]);
    expect(boot.prepareCold.mock.calls[0]![1].invocation).toBe(invocation);
  });

  it("recodes a descriptor trap during patch-shape detection as KST_CLIENT_REVISION_ADMISSION_REFUSED", async () => {
    const importModule = vi.fn(async () => ({ bootClientRevision: vi.fn() }));
    const hostile = new Proxy(patchManifest(), {
      getOwnPropertyDescriptor(target, property) {
        if (property === "predecessorImageId") throw new TypeError("shape trap");
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
    });

    let caught: unknown;
    try {
      await prepareClientRevision(hostile, silentPorts({ importModule }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ClientRevisionGlueError);
    expect(caught).not.toBeInstanceOf(TypeError);
    expect(caught).toMatchObject({
      code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
      params: { reason: "invalid-patch-manifest" },
    });
    expect(importModule).not.toHaveBeenCalled();
  });
});
