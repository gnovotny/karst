import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordRoutesRegistryV1 } from "@karst/client-runtime/image-shared";
import { parseSync } from "@babel/core";
import { resetErrorHalt } from "@solidjs/signals";
import {
  action as routerAction,
  createRouter,
  defineRoutes,
  query as routerQuery,
} from "@solidjs/router";
import {
  getServerFunctionMetadata,
  isServerFunction,
  type ServerFunction,
} from "@solidjs/web/server-functions/client";
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { createEffect, createRoot, createSignal, flush, onCleanup } from "solid-js";
import { isPermanentReactiveHalt } from "solid-js/instrument";
import * as instrument from "solid-js/instrument";
import { sharedConfig } from "solid-js/internal";
import { normalizeProjectModules, type NormProject } from "@karst/nf-transform";
import { Buffer } from "node:buffer";
import { runInNewContext } from "node:vm";
import {
  createHttpInvocationTransport,
  createInvocationTransportPort,
  type InvocationTransportPort,
} from "@karst/client-runtime";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  decodeActiveQueryKeyRequest,
} from "@karst/server-operation/query";

import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientDataUrl,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  nativeServerIdentitiesV1,
  nativeServerReferenceIdOf,
  nativeSolidDataOperationsOf,
  nativeCallableKeyOf,
  type ClientExactReloadPreparation,
  type ClientReloadStateCarry,
  type NativeServerIdentitiesV1,
  type NativeSingleFlightPublicationPlan,
  type PatchManifest,
  type ReleaseImageId,
  type ReloadScopeId,
  type RevisionManifest,
  type ClientHydrationRootOutcomeV1,
} from "@karst/atlas";

import {
  bootClientRevision,
  enqueueClientTask,
  lastBootSteps,
  livePatchLoaderIdentity,
  type ClientBootPorts,
} from "../../client-runtime/src/image/boot";
import { ClientExecutionError } from "../../client-runtime/src/image/faults";
import * as hydrationSessions from "../../client-runtime/src/image/hydration";
import { KST_ACTIVATION_TRANSACTION_FAILED } from "../../client-runtime/src/image/patch-codes";
import { clientInputForRevision } from "../src";
import {
  emitRevision as emitRevisionWithAuthority,
  type EcosystemBundleBuilder,
} from "../src/compile/emit-revision";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "./frozen-client-library-fixture";
import { linkedDeltas } from "./linked-deltas";
import {
  followClientServerSide,
  installedClientImage,
  liveServerIdentities,
  previewInterpretedSuccessor,
  refreshClientEnvironment,
  resetBootState,
} from "../../client-runtime/src/image/boot";
import { setManagedQueryServerSide } from "../../client-runtime/src/image/managed-query-read";
import { PUBLIC_ENVIRONMENT_GLOBAL } from "@karst/nf-core/public-environment";
import { installedClientImagePort } from "../../client-runtime/src/image/program-client-image";
import {
  bindProgramClientSuccessor,
  type ProgramClientBinding,
} from "@karst/client-runtime/program-client-binding";
import type { ClientInterpreterFailure } from "@karst/client-runtime/shared-client-adapter";
import { mountProgramClient } from "@karst/client-runtime/program-client-mount";
import { isInterpreterHostAbort } from "@karst/nf-interpreter/evaluator";
import type { PreparedNfRecord } from "@karst/nf-interpreter";
import { programClientSuccessorFor } from "../../client-runtime/test/image/fixtures/program-client-successor";
import { RELOAD_CONTINUITY_POLICY_ID } from "../../client-runtime/src/image/reload-carry";
import { reloadSlot, type ReloadSlot } from "../../client-runtime/test/image/reload-slot";
import {
  currentClient,
  type ClientModuleInitializer,
  type ClientExecutionContext,
  type GeneratedClientModuleInitializer,
  type ClientModuleExecutionContext,
} from "../../client-runtime/src/image/install";
import { resolveSite } from "../../client-runtime/src/image/sites";
import { clearSiteTables } from "../../client-runtime/src/image/sites";
import { resetSingleInstanceForTests } from "../../client-runtime/src/image/single-instance";
import { clientFaults } from "../../client-runtime/src/image/faults";
import {
  admittedServerOperationPreAcceptError,
  createAdmittedServerOperationRuntime,
  createGeneratedSolidServerReference,
} from "../../client-runtime/src/image/admitted-server-operation";
import {
  ADMITTED_SERVER_OPERATION_BINDER,
  MANAGED_ROUTER_ACTION_BINDER,
  MANAGED_QUERY_READ_BINDER,
  NATIVE_ROUTER_QUERY_BINDER,
} from "../../client-runtime/src/image-shared/module-execution";
import { deriveProject } from "../../authoring/src/project-derive";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import {
  issuedRecordOfPreparedV1,
  issuedRosterOfV1,
  issueInterpretedSuccessorV1,
} from "../../project-service/src/interpreted-successor-issuer";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import {
  runningUnitV1,
  previewLocalCandidateV1,
  revertClientPreview,
  runningInterpretedRecord,
} from "@karst/client-runtime/application-client";
import { decodeNfUnitV1, type NormNode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";

type JournalModule = typeof import("../../solid-kernel/types/signals/src/wiring/journal.js");
const JOURNAL_MODULE = "../../solid-kernel/signals/src/wiring/journal.js";

const HEX_A = "a".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_B = "b".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_C = "c".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_1 = "1".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_D = "d".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const B3_A = `b3:${HEX_A}`;
const B3_B = `b3:${HEX_B}`;
const B3_C = `b3:${HEX_C}`;
const B3_D = `b3:${HEX_D}`;
const B3_1 = `b3:${HEX_1}`;
const DEF = "app/main.tsx#TaskList";
const PROJECT_ID = `npr2_b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;

/**
 * `RevisionManifest` has no `executor`. `bootOnce` refuses
 * a frame that CARRIES the field at all, so this helper is no longer scaffolding
 * for an unwritten boot — it is how the refusal cases mint a bad frame. The happy
 * path below must NOT use it, or every case would exercise the refusal.
 */
function withRetiredExecutor(m: RevisionManifest, executor: unknown): RevisionManifest {
  return Object.assign({}, m, { executor }) as RevisionManifest;
}

/** A cold manifest; `serverIdentities` is the delivered table boot installs (`PatchManifest`'s field). */
function sampleManifest(
  over: Partial<RevisionManifest> & Pick<Partial<PatchManifest>, "serverIdentities"> = {},
): RevisionManifest {
  return {
    imageId: asReleaseImageId(B3_1),
    projectId: PROJECT_ID,
    library: [{ url: clientModuleUrl(B3_A), hash: B3_A }],
    cold: { url: clientModuleUrl(B3_B), hash: B3_B },
    entry: DEF,
    ecosystemTouched: [],
    ...over,
  };
}

function certifiedPatchFields(
  imageId: ReleaseImageId,
  predecessorImageId: ReleaseImageId,
  projectId: string = PROJECT_ID,
) {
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
  return {
    compilerExecutionId: imageId,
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
  };
}

function admitCertifiedPatchManifest(value: Record<string, unknown>): PatchManifest {
  const imageId = asReleaseImageId(String(value.imageId));
  const predecessorImageId = asReleaseImageId(String(value.predecessorImageId));
  const projectId = String(value.projectId);
  return admitPatchManifest({
    ...value,
    ...certifiedPatchFields(imageId, predecessorImageId, projectId),
  });
}

function definingEntry(_init: string): ClientModuleInitializer {
  return (client: ClientExecutionContext) => {
    client._$define(DEF, () => "ok");
  };
}

function portalEntry(label: string, portalId: string): ClientModuleInitializer {
  return (client: ClientExecutionContext) => {
    function App() {
      const portal = document.createElement("div");
      portal.setAttribute("data-cold-portal", portalId);
      portal.textContent = `${label} portal`;
      document.body.append(portal);
      onCleanup(() => portal.remove());
      return label;
    }
    client._$define(DEF, App);
  };
}

type TestPorts = {
  importModule: (url: string) => Promise<unknown>;
  moduleBroker: ClientBootPorts["moduleBroker"];
  mount: HTMLElement;
  report: ClientBootPorts["report"];
  reports: Array<Parameters<ClientBootPorts["report"]>[0]>;
  imports: string[];
  host: HTMLElement;
  invocation: ClientBootPorts["invocation"];
  reloadState?: ClientReloadStateCarry;
};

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

function referenceInvocation(
  accept: NonNullable<InvocationTransportPort["acceptServerReference"]>,
): InvocationTransportPort {
  return createInvocationTransportPort(failClosedInvocation().accept, accept);
}

function makePorts(
  modules: Record<string, unknown>,
  over: Partial<ClientBootPorts> & {
    readonly importModule?: (url: string) => Promise<unknown>;
  } = {},
): TestPorts {
  const reports: Array<Parameters<ClientBootPorts["report"]>[0]> = [];
  const imports: string[] = [];
  const host = document.createElement("div");
  document.body.appendChild(host);
  const defaultImport = async (url: string): Promise<unknown> => {
    imports.push(url);
    if (!(url in modules)) throw new Error(`missing module ${url}`);
    const value = modules[url];
    if (value instanceof Error) throw value;
    return value;
  };
  const { importModule = defaultImport, ...clientPorts } = over;
  let ports!: TestPorts;
  ports = {
    importModule,
    moduleBroker: Object.freeze({
      importServed: (ref: Parameters<ClientBootPorts["moduleBroker"]["importServed"]>[0]) =>
        ports.importModule(ref.url),
      importAuthored: async () => {
        throw new Error("no authored dynamic import table in this harness");
      },
    }),
    mount: host,
    report: (d) => {
      reports.push(d);
    },
    invocation: failClosedInvocation(),
    get reports() {
      return reports;
    },
    imports,
    host,
    ...clientPorts,
  };
  return ports;
}

afterEach(() => {
  resetBootState();
  resetSingleInstanceForTests();
  resetErrorHalt();
  try {
    currentClient().dispose();
  } catch {
    /* none */
  }
  clearSiteTables();
  flush();
  document.body.replaceChildren();
});

// ─── program client binding over the installed image ────────────

const PROGRAM_APP = Object.freeze({
  "app/main.tsx": `export function TaskList() { return <p>ok</p>; }\n`,
});
const PROGRAM_PANEL = `import { TaskList } from "../../app/main";\nexport function Panel() { return <TaskList />; }\n`;
/** Its cleanup reads an import while the mount disposes inside the supersession signal. */
const PROGRAM_CLEANUP_PANEL = `import { onCleanup } from "solid-js";
import { TaskList } from "../../app/main";
export function Panel() {
  onCleanup(() => {
    if (typeof TaskList !== "function") throw new Error("TaskList unbound");
  });
  return <TaskList />;
}
`;

async function bindProgramPanel(image: ReleaseImageId): Promise<ProgramClientBinding> {
  const { bytes } = await programClientSuccessorFor({
    app: PROGRAM_APP,
    programPath: "karst-programs/demo/Main.tsx",
    program: PROGRAM_PANEL,
    libraryId: installedClientImage()!.libraryId,
    image,
  });
  const bound = bindProgramClientSuccessor(bytes, { image: installedClientImagePort });
  if (!bound.ok) throw new Error(JSON.stringify(bound.diagnostics));
  return bound.binding;
}

/** The coded host abort a refused program resolve throws. */
function programAbortOf(run: () => unknown): {
  code: string;
  params: Readonly<Record<string, unknown>> | undefined;
} {
  try {
    run();
  } catch (error) {
    if (!isInterpreterHostAbort(error)) throw error;
    return { code: error.code, params: error.repair?.params };
  }
  throw new Error("expected an interpreter host abort");
}

// ─── Reload carry, through the production activation door ────────────────────

const IMG_V3 = asReleaseImageId(`b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
const IMG_V4 = asReleaseImageId(`b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
const IMG_V5 = asReleaseImageId(`b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);

const RELOAD_STATE_INTEGRITY_CODE = "KST_RELOAD_STATE_REFUSED";

function reloadCarry(slot: ReloadSlot = reloadSlot(PROJECT_ID)): ClientReloadStateCarry {
  return { port: slot };
}

function identityCapsule(predecessorImageId: string) {
  return {
    projectId: PROJECT_ID,
    predecessorImageId,
    continuityPolicyId: RELOAD_CONTINUITY_POLICY_ID,
    lineage: cleanLineage(predecessorImageId),
  };
}

function throwingDefine(): ClientModuleInitializer {
  return (client: ClientExecutionContext) => {
    client._$define(DEF, () => {
      throw new Error("successor-body-boom");
    });
  };
}

function patch(
  imageId: ReleaseImageId,
  predecessorImageId: ReleaseImageId,
  libraryHash: string,
  coldHash: string,
  projectId: string = PROJECT_ID,
): PatchManifest {
  return admitCertifiedPatchManifest({
    imageId,
    projectId,
    library: [{ url: clientModuleUrl(libraryHash), hash: libraryHash }],
    cold: { url: clientModuleUrl(coldHash), hash: coldHash },
    entry: DEF,
    ecosystemTouched: [],
    predecessorImageId,
    deltas: [],
    removed: [],
  });
}

/**
 * What `location.reload()` does to this realm's client state: the module globals go, the store goes,
 * the site tables go. What it does NOT touch is `sessionStorage`, which is the entire point — the
 * capsule is the only thing that crosses, and it crosses as text.
 */
function documentDies(): void {
  resetBootState();
  try {
    currentClient().dispose();
  } catch {
    /* none */
  }
  clearSiteTables();
  flush();
}

function cleanLineage(predecessorImageId: string) {
  return {
    installedImageId: predecessorImageId,
    failedSuccessorId: null,
    failedSlots: [] as const,
    lastObservedImageId: predecessorImageId,
  };
}

describe("bootClientRevision, reload identity", () => {
  it("imports an identity capsule through certified activation and clears the slot on success", async () => {
    const v4 = patch(IMG_V4, IMG_V3, B3_A, B3_B);
    const ports = makePorts({
      [v4.library[0]!.url]: {},
      [v4.cold.url]: { default: definingEntry("v4") },
    });
    const slot = reloadSlot(PROJECT_ID);
    slot.put(identityCapsule(IMG_V3));
    ports.reloadState = reloadCarry(slot);

    await bootClientRevision(v4, ports);
    expect(ports.host.childNodes.length).toBeGreaterThan(0);
    expect(lastBootSteps().at(-1)).toBe("mount");
    expect(lastBootSteps()).not.toContain("reload-carry-stop");
    expect(slot.held()).toBeUndefined();
    expect(ports.reports.filter((r) => r.code === RELOAD_STATE_INTEGRITY_CODE)).toEqual([]);
  });

  it("retains the capsule when activation fails after import, and the retry imports it", async () => {
    const v4 = patch(IMG_V4, IMG_V3, B3_C, B3_D);
    const good: Record<string, unknown> = {
      [v4.library[0]!.url]: {},
      [v4.cold.url]: { default: definingEntry("v4") },
    };
    const slot = reloadSlot(PROJECT_ID);
    slot.put(identityCapsule(IMG_V3));

    const failed = makePorts({ [v4.library[0]!.url]: {} });
    failed.reloadState = reloadCarry(slot);
    await bootClientRevision(v4, failed);
    expect(failed.host.childNodes.length).toBe(0);
    expect(failed.reports.some((r) => r.params.kind === "fetch")).toBe(true);
    const aborted = failed.reports.find((r) => r.code === RELOAD_STATE_INTEGRITY_CODE);
    expect(aborted?.params.reason).toBe("failed-installation");
    expect(aborted?.params.detail).toBe("cold-import");
    expect(slot.held()).toBeDefined();

    documentDies();
    const retried = makePorts(good);
    retried.reloadState = reloadCarry(slot);
    await bootClientRevision(v4, retried);
    expect(retried.host.childNodes.length).toBeGreaterThan(0);
    expect(slot.held()).toBeUndefined();
  });

  it("stops on a capsule written against another predecessor and retains it", async () => {
    const v5 = patch(IMG_V5, IMG_V4, B3_C, B3_D);
    const next = makePorts({
      [v5.library[0]!.url]: {},
      [v5.cold.url]: { default: definingEntry("v5") },
    });
    const slot = reloadSlot(PROJECT_ID);
    const capsule = identityCapsule(IMG_V3);
    slot.put(capsule);
    next.reloadState = reloadCarry(slot);

    await bootClientRevision(v5, next);
    expect(next.host.childNodes.length).toBe(0);
    expect(lastBootSteps().at(-1)).toBe("reload-carry-stop");
    expect(slot.held()).toBe(capsule);
    const note = next.reports.find((r) => r.code === RELOAD_STATE_INTEGRITY_CODE);
    expect(note?.params).toMatchObject({ reason: "predecessor-mismatch", at: "reload-import" });
    expect(note?.repairId).toBe("report-system-fault");
  });

  it("requires a reload for a patch that names a project namespace the booted document did not install", async () => {
    const heavy = (...names: string[]) => [
      {
        namespaceId: `${PROJECT_ID}:src/heavy.tsx`,
        path: "src/heavy.tsx",
        exports: names.map((authored) => ({ authored, emitted: `src/heavy.tsx#${authored}` })),
      },
    ];
    const v3 = sampleManifest({ imageId: IMG_V3, projectNamespaces: heavy("Heavy") });
    const successor = (
      imageId: ReleaseImageId,
      predecessorImageId: ReleaseImageId,
      ...names: string[]
    ) =>
      admitCertifiedPatchManifest({
        ...v3,
        imageId,
        predecessorImageId,
        deltas: [],
        removed: [],
        projectNamespaces: heavy(...names),
      });
    const ports = makePorts({
      [v3.library[0]!.url]: {},
      [v3.cold.url]: { default: definingEntry("v3") },
    });
    await bootClientRevision(v3, ports);
    const reloads = () => ports.reports.filter((r) => r.params.kind === "reload-required").length;

    // The booted rows: the installed thunk is the one this revision would install.
    await bootClientRevision.applyPatch(successor(IMG_V4, IMG_V3, "Heavy"), ports);
    expect(reloads()).toBe(0);
    // An export the booted thunk does not list.
    const handle = await bootClientRevision.applyPatch(
      successor(IMG_V5, IMG_V4, "Heavy", "Light"),
      ports,
    );
    expect(handle.failed).toContainEqual(
      expect.objectContaining({
        code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
        params: expect.objectContaining({ kind: "reload-required" }),
      }),
    );
    expect(reloads()).toBe(1);
    expect(ports.host.textContent).toBe("ok");
  });

  it.each([
    [undefined, false, true],
    [false, undefined, true],
    [false, false, false],
  ] as const)(
    "a patch compiled for another execution.runtimeTracking reloads instead of applying in place (%s -> %s)",
    async (booted, patched, reloads) => {
      const v3 = sampleManifest({
        imageId: IMG_V3,
        ...(booted === undefined ? {} : { runtimeTracking: booted }),
      });
      const v4 = admitCertifiedPatchManifest({
        ...patch(IMG_V4, IMG_V3, v3.library[0]!.hash, v3.cold.hash),
        ...(patched === undefined ? {} : { runtimeTracking: patched }),
      });
      const ports = makePorts({
        [v3.library[0]!.url]: {},
        [v3.cold.url]: { default: definingEntry("v3") },
      });
      await bootClientRevision(v3, ports);
      const handle = await bootClientRevision.applyPatch(v4, ports);
      expect(ports.reports.some((r) => r.params.kind === "reload-required")).toBe(reloads);
      if (reloads) {
        expect(handle.failed).toContainEqual(
          expect.objectContaining({ code: "KST_CLIENT_REVISION_DELIVERY_REFUSED" }),
        );
        expect(handle.landed).toEqual([]);
      }
      // The installed store keeps the value it was created with.
      expect(installedClientImage()?.runtimeTracking).toBe(booted !== false);
      expect(ports.host.textContent).toBe("ok");
    },
  );

  it("stamps failed-successor lineage after a partial patch so a covering successor imports", async () => {
    const v3 = sampleManifest({ imageId: IMG_V3 });
    const partial = admitCertifiedPatchManifest({
      imageId: IMG_V4,
      projectId: PROJECT_ID,
      library: [{ url: clientModuleUrl(B3_A), hash: B3_A }],
      cold: { url: clientModuleUrl(B3_B), hash: B3_B },
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V3,
      deltas: [{ slot: DEF, url: clientModuleUrl(B3_1), hash: B3_1 }],
      removed: [],
    });
    const v5 = admitCertifiedPatchManifest({
      imageId: IMG_V5,
      projectId: PROJECT_ID,
      library: [{ url: clientModuleUrl(B3_C), hash: B3_C }],
      cold: { url: clientModuleUrl(B3_D), hash: B3_D },
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V4,
      deltas: [{ slot: DEF, url: clientModuleUrl(B3_1), hash: B3_1 }],
      removed: [],
    });
    const modules: Record<string, unknown> = {
      [v3.library[0]!.url]: {},
      [v5.library[0]!.url]: {},
      [v3.cold.url]: { default: definingEntry("v3") },
      [v5.cold.url]: { default: definingEntry("v5") },
      [clientModuleUrl(B3_1)]: { default: throwingDefine() },
    };
    const slot = reloadSlot(PROJECT_ID);
    const ports = makePorts(modules);
    ports.reloadState = reloadCarry(slot);
    await bootClientRevision(v3, ports);
    const handle = await bootClientRevision.applyPatch(partial, ports);
    try {
      handle.commit();
    } catch {
      /* KST_ACTIVATION_TRANSACTION_FAILED after reveal */
    }
    expect(livePatchLoaderIdentity()?.failedSuccessorId).toBe(IMG_V4);

    slot.put({
      projectId: PROJECT_ID,
      predecessorImageId: IMG_V4,
      continuityPolicyId: RELOAD_CONTINUITY_POLICY_ID,
      lineage: {
        installedImageId: IMG_V3,
        failedSuccessorId: IMG_V4,
        failedSlots: [DEF],
        lastObservedImageId: IMG_V4,
      },
    });
    documentDies();

    const next = makePorts(modules);
    next.reloadState = reloadCarry(slot);
    await bootClientRevision(v5, next);
    expect(next.host.childNodes.length).toBeGreaterThan(0);
    expect(lastBootSteps()).not.toContain("reload-carry-stop");
    expect(slot.held()).toBeUndefined();
  });

  it("stops on a write set that does not cover the failed slot after partial failure", async () => {
    const uncovered = admitCertifiedPatchManifest({
      imageId: asReleaseImageId(`b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`),
      projectId: PROJECT_ID,
      library: [{ url: clientModuleUrl(B3_C), hash: B3_C }],
      cold: { url: clientModuleUrl(B3_D), hash: B3_D },
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V4,
      deltas: [],
      removed: [],
    });
    const capsule = {
      projectId: PROJECT_ID,
      predecessorImageId: IMG_V4,
      continuityPolicyId: RELOAD_CONTINUITY_POLICY_ID,
      lineage: {
        installedImageId: IMG_V3,
        failedSuccessorId: IMG_V4,
        failedSlots: [DEF],
        lastObservedImageId: IMG_V4,
      },
    };
    const slot = reloadSlot(PROJECT_ID);
    slot.put(capsule);
    const missed = makePorts({
      [uncovered.library[0]!.url]: {},
      [uncovered.cold.url]: { default: definingEntry("missed") },
    });
    missed.reloadState = reloadCarry(slot);
    await bootClientRevision(uncovered, missed);
    expect(missed.host.childNodes.length).toBe(0);
    expect(missed.reports.find((r) => r.code === RELOAD_STATE_INTEGRITY_CODE)?.params.reason).toBe(
      "predecessor-mismatch",
    );
    expect(slot.held()).toBe(capsule);
  });

  it("imports by the composed reload scope when RevisionManifest.projectId moves", async () => {
    const SCOPE = "todo";
    const HEAD_B = `npr2_b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const v4 = patch(IMG_V4, IMG_V3, B3_C, B3_D, HEAD_B);
    const next = makePorts({
      [v4.library[0]!.url]: {},
      [v4.cold.url]: { default: definingEntry("v4") },
    });
    const slot = reloadSlot(SCOPE);
    slot.put({ ...identityCapsule(IMG_V3), projectId: SCOPE });
    next.reloadState = reloadCarry(slot);

    await bootClientRevision(v4, next);
    expect(next.host.childNodes.length).toBeGreaterThan(0);
    expect(slot.held()).toBeUndefined();
    expect(next.reports.filter((r) => r.code === RELOAD_STATE_INTEGRITY_CODE)).toEqual([]);
  });

  it("refuses a different reload scope as KST_RELOAD_STATE_REFUSED and retains the capsule", async () => {
    const SCOPE = "todo";
    const HEAD_B = `npr2_b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const v4 = patch(IMG_V4, IMG_V3, B3_C, B3_D, HEAD_B);
    const next = makePorts({
      [v4.library[0]!.url]: {},
      [v4.cold.url]: { default: definingEntry("v4") },
    });
    const slot = reloadSlot("other");
    const capsule = { ...identityCapsule(IMG_V3), projectId: SCOPE };
    slot.put(capsule);
    next.reloadState = reloadCarry(slot);

    await bootClientRevision(v4, next);
    expect(next.host.childNodes.length).toBe(0);
    expect(next.imports).toEqual([]);
    expect(lastBootSteps().at(-1)).toBe("reload-carry-stop");
    expect(slot.held()).toBe(capsule);
    expect(
      next.reports.some(
        (r) => r.code === RELOAD_STATE_INTEGRITY_CODE && r.params.reason === "cross-project",
      ),
    ).toBe(true);
  });

  it("fails bootOnce when compare-and-clear is stale and does not claim the successor owner", async () => {
    const v4 = patch(IMG_V4, IMG_V3, B3_A, B3_B);
    const later = identityCapsule(IMG_V5);
    const slot = reloadSlot(PROJECT_ID);
    const ports = makePorts({
      [v4.library[0]!.url]: {},
      [v4.cold.url]: {
        default: (client: ClientExecutionContext) => {
          slot.put(later);
          client._$define(DEF, () => "successor");
        },
      },
    });
    slot.put(identityCapsule(IMG_V3));
    ports.reloadState = reloadCarry(slot);

    await bootClientRevision(v4, ports);

    expect(lastBootSteps().at(-1)).toBe("reload-carry-commit-refused");
    expect(ports.host.childNodes.length).toBe(0);
    expect(() => currentClient()).toThrow(/no client installed/);
    expect(slot.held()).toBe(later);
    expect(
      ports.reports.some(
        (note) =>
          note.code === RELOAD_STATE_INTEGRITY_CODE &&
          note.params.at === "commit-clear" &&
          note.params.detail === "stale-clear",
      ),
    ).toBe(true);
  });

  it("fails prepared cold reveal on a stale clear and does not publish a successor owner", async () => {
    const v4 = patch(IMG_V4, IMG_V3, B3_A, B3_B);
    const later = identityCapsule(IMG_V5);
    const slot = reloadSlot(PROJECT_ID);
    const ports = makePorts({
      [v4.library[0]!.url]: {},
      [v4.cold.url]: {
        default: (client: ClientExecutionContext) => {
          slot.put(later);
          client._$define(DEF, () => "successor");
        },
      },
    });
    slot.put(identityCapsule(IMG_V3));
    ports.reloadState = reloadCarry(slot);

    const prepared = await bootClientRevision.prepareCold(v4, ports);
    expect(() => prepared.reveal()).toThrow(
      expect.objectContaining({ code: "KST_RELOAD_STATE_REFUSED" }),
    );

    expect(ports.host.childNodes.length).toBe(0);
    expect(() => currentClient()).toThrow(/no client installed/);
    expect(slot.held()).toBe(later);
    expect(
      ports.reports.some(
        (note) =>
          note.code === RELOAD_STATE_INTEGRITY_CODE &&
          note.params.at === "commit-clear" &&
          note.params.detail === "stale-clear",
      ),
    ).toBe(true);
    const owner = prepared.finalize();
    owner.dispose?.();
    expect(ports.host.childNodes.length).toBe(0);
    expect(slot.held()).toBe(later);
  });
});

describe("bootClientRevision", () => {
  it("observes the boot step order and remounts the successor without Karst-carried cells", async () => {
    const m1 = sampleManifest();
    const m2 = sampleManifest({
      cold: { url: clientModuleUrl(B3_C), hash: B3_C },
    });
    const order: string[] = [];
    const modules: Record<string, unknown> = {
      [m1.library[0]!.url]: {},
      [m1.cold.url]: { default: definingEntry("one") },
      [m2.cold.url]: { default: definingEntry("two") },
    };
    const ports = makePorts(modules, {
      importModule: async (url) => {
        order.push(`import:${url}`);
        return modules[url];
      },
    });

    await bootClientRevision(m1, ports);
    expect(ports.host.textContent).toBe("ok");
    expect(ports.host.childNodes.length).toBeGreaterThan(0);
    expect(lastBootSteps()).toEqual([
      "snapshot",
      "dispose",
      "flush",
      "installClientExecution",
      "import-library",
      "import-cold",
      "entry",
      "mount",
    ]);

    await bootClientRevision(m2, ports);
    expect(ports.host.textContent).toBe("ok");
    expect(order[0]).toBe(`import:${m1.library[0]!.url}`);
    expect(order[1]).toBe(`import:${m1.cold.url}`);
  });

  it("serializes overlapping boots so the second waits", async () => {
    const m1 = sampleManifest();
    const m2 = sampleManifest({
      cold: { url: clientModuleUrl(B3_C), hash: B3_C },
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let firstLibrary = true;
    const seen: string[] = [];
    const ports = makePorts({
      [m1.library[0]!.url]: {},
      [m1.cold.url]: { default: definingEntry("one") },
      [m2.cold.url]: { default: definingEntry("two") },
    });
    ports.importModule = async (url) => {
      seen.push(url);
      if (firstLibrary && url === m1.library[0]!.url) {
        firstLibrary = false;
        await gate;
      }
      if (url === m1.library[0]!.url) return {};
      if (url === m1.cold.url) return { default: definingEntry("one") };
      if (url === m2.cold.url) return { default: definingEntry("two") };
      throw new Error(url);
    };

    const p1 = bootClientRevision(m1, ports);
    const p2 = bootClientRevision(m2, ports);
    await Promise.resolve();
    expect(seen.includes(m2.cold.url)).toBe(false);
    release();
    await p1;
    await p2;
    expect(seen.indexOf(m2.cold.url)).toBeGreaterThan(seen.indexOf(m1.cold.url));
  });

  it("assertSingleReactiveInstance refusal prevents the mount", async () => {
    const m = sampleManifest();
    (globalThis as Record<symbol, unknown>)[Symbol.for("karst.solid")] = { other: true };
    const ports = makePorts({
      [m.library[0]!.url]: {},
      [m.cold.url]: { default: definingEntry("x") },
    });
    await bootClientRevision(m, ports);
    expect(ports.reports.some((r) => r.code === "KST_DUPLICATE_REACTIVE_LIBRARY")).toBe(true);
    expect(ports.host.childNodes.length).toBe(0);
  });

  it("a sentinel refusal after a live mount does not dispose the tree", async () => {
    const m1 = sampleManifest();
    const m2 = sampleManifest({
      cold: { url: clientModuleUrl(B3_C), hash: B3_C },
    });
    const ports = makePorts({
      [m1.library[0]!.url]: {},
      [m1.cold.url]: { default: definingEntry("one") },
      [m2.cold.url]: { default: definingEntry("two") },
    });
    await bootClientRevision(m1, ports);
    expect(ports.host.childNodes.length).toBeGreaterThan(0);
    const afterFirst = ports.host.childNodes.length;
    (globalThis as Record<symbol, unknown>)[Symbol.for("karst.solid")] = { other: true };
    await bootClientRevision(m2, ports);
    expect(ports.reports.some((r) => r.code === "KST_DUPLICATE_REACTIVE_LIBRARY")).toBe(true);
    expect(ports.host.childNodes.length).toBe(afterFirst);
    expect(ports.host.textContent).toBe("ok");
  });

  it("a different library hash reports reload-required and does not bare-reload", async () => {
    const m1 = sampleManifest();
    const m2 = sampleManifest({
      library: [{ url: clientModuleUrl(B3_C), hash: B3_C }],
    });
    const ports = makePorts({
      [m1.library[0]!.url]: {},
      [m1.cold.url]: { default: definingEntry("x") },
      [m2.library[0]!.url]: {},
    });
    await bootClientRevision(m1, ports);
    const importsAfterFirst = ports.imports.length;
    await bootClientRevision(m2, ports);
    const reload = ports.reports.find((r) => r.params.kind === "reload-required");
    expect(reload?.code).toBe("KST_CLIENT_REVISION_DELIVERY_REFUSED");
    expect(reload?.params.fault).toBe("client");
    expect(reload?.params.imageId).toBe(m2.imageId);
    expect(ports.imports.length).toBe(importsAfterFirst);
    expect(ports.host.textContent).toBe("ok");
  });

  it("reports shape when entry is unregistered or default is not a ClientModuleInitializer", async () => {
    const m = sampleManifest();
    const ports = makePorts({
      [m.library[0]!.url]: {},
      [m.cold.url]: {
        default: (client: ClientExecutionContext) => {
          client._$define("other#X", () => "nope");
        },
      },
    });
    await bootClientRevision(m, ports);
    expect(
      ports.reports.some(
        (r) => r.params.kind === "shape" && r.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      ),
    ).toBe(true);
    expect(ports.host.childNodes.length).toBe(0);

    resetBootState();
    const ports2 = makePorts({
      [m.library[0]!.url]: {},
      [m.cold.url]: { default: 1 },
    });
    await bootClientRevision(m, ports2);
    expect(ports2.reports.some((r) => r.params.kind === "shape")).toBe(true);
    expect(ports2.host.childNodes.length).toBe(0);
  });

  it("reports fetch on importModule reject and evaluate with fault user on throw", async () => {
    const m = sampleManifest();
    const ports = makePorts({
      [m.library[0]!.url]: {},
    });
    ports.importModule = async (url) => {
      ports.imports.push(url);
      if (url === m.cold.url) throw new Error("404");
      return {};
    };
    await bootClientRevision(m, ports);
    expect(
      ports.reports.some(
        (r) => r.params.kind === "fetch" && r.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      ),
    ).toBe(true);

    resetBootState();
    const ports2 = makePorts({
      [m.library[0]!.url]: {},
      [m.cold.url]: {
        default: () => {
          throw new Error("boom");
        },
      },
    });
    await bootClientRevision(m, ports2);
    const ev = ports2.reports.find((r) => r.params.kind === "evaluate");
    expect(ev?.code).toBe("KST_CLIENT_REVISION_DELIVERY_REFUSED");
    expect(ev?.params.fault).toBe("user");
    expect(ev?.params.imageId).toBe(m.imageId);
    expect(ports2.host.childNodes.length).toBe(0);

    resetBootState();
    const ports3 = makePorts({
      [m.library[0]!.url]: {},
    });
    ports3.importModule = async (url) => {
      ports3.imports.push(url);
      if (url === m.cold.url) throw new SyntaxError("malformed module");
      return {};
    };
    await bootClientRevision(m, ports3);
    const fetchMalformed = ports3.reports.find((r) => r.params.kind === "fetch");
    expect(fetchMalformed?.code).toBe("KST_CLIENT_REVISION_DELIVERY_REFUSED");
    expect(fetchMalformed?.params.fault).toBe("client");
    expect(fetchMalformed?.message).toMatch(/malformed module/);
  });

  it("fails a malformed manifest before any import and refuses an interpreter frame", async () => {
    const bad = sampleManifest({ cold: { url: "/m/x.js", hash: "not-a-hash" } });
    const ports = makePorts({});
    await bootClientRevision(bad, ports);
    expect(ports.imports).toEqual([]);
    expect(ports.reports.some((r) => r.params.kind === "shape")).toBe(true);

    const interp = withRetiredExecutor(
      sampleManifest({ cold: { url: "", hash: "" } }),
      "interpreter",
    );
    const ports2 = makePorts({
      [interp.library[0]!.url]: {},
    });
    await bootClientRevision(interp, ports2);
    expect(ports2.imports).toEqual([]);
    expect(ports2.host.childNodes.length).toBe(0);
    const refusal = ports2.reports.find((r) => r.params.kind === "shape");
    expect(refusal?.code).toBe("KST_CLIENT_REVISION_DELIVERY_REFUSED");
    expect(refusal?.params.executor).toBe("interpreter");
    expect(refusal?.params.fault).toBe("client");
  });

  // Follows the `bootOnce` gate, not this stage: while `client-runtime/src/image/boot.ts`
  // still branches on `m.executor`, its fail-closed arm still needs a case.
  // Retire both together.
  it("fails closed on an unrecognised executor before any import", async () => {
    const m = withRetiredExecutor(sampleManifest(), "foo");
    const ports = makePorts({
      [m.library[0]!.url]: {},
      [m.cold.url]: { default: definingEntry("x") },
    });
    await bootClientRevision(m, ports);
    expect(ports.imports).toEqual([]);
    expect(ports.host.childNodes.length).toBe(0);
    const shape = ports.reports.find((r) => r.params.kind === "shape");
    expect(shape?.code).toBe("KST_CLIENT_REVISION_DELIVERY_REFUSED");
    expect(shape?.params.fault).toBe("client");
    expect(shape?.params.imageId).toBe(m.imageId);
    expect(shape?.params.executor).toBe("foo");
  });

  it("fences a throwing retired-executor value into KST_CLIENT_REVISION_DELIVERY_REFUSED", async () => {
    const executor = {
      toString() {
        throw new Error("hostile toString");
      },
      valueOf() {
        throw new Error("hostile valueOf");
      },
    };
    const m = withRetiredExecutor(sampleManifest(), executor);
    const ports = makePorts({
      [m.library[0]!.url]: {},
      [m.cold.url]: { default: definingEntry("x") },
    });
    await bootClientRevision(m, ports);
    expect(ports.imports).toEqual([]);
    expect(ports.host.childNodes.length).toBe(0);
    const shape = ports.reports.find(
      (r) => r.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED" && r.params.kind === "shape",
    );
    expect(shape).toBeDefined();
    expect(shape?.params.fault).toBe("client");
    expect(shape?.message).toMatch(/retired executor/);
  });

  it("fences a throwing retired-executor getter into KST_CLIENT_REVISION_DELIVERY_REFUSED", async () => {
    const m = sampleManifest();
    Object.defineProperty(m, "executor", {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error("hostile get");
      },
    });
    const ports = makePorts({
      [m.library[0]!.url]: {},
      [m.cold.url]: { default: definingEntry("x") },
    });
    await bootClientRevision(m, ports);
    expect(ports.imports).toEqual([]);
    expect(ports.host.childNodes.length).toBe(0);
    const shape = ports.reports.find(
      (r) => r.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED" && r.params.kind === "shape",
    );
    expect(shape).toBeDefined();
    expect(shape?.params.fault).toBe("client");
  });

  it("a post-boot _$sites cannot reopen a URL-blind join", async () => {
    const m = sampleManifest();
    const record = {
      id: "s3",
      nfId: "n",
      decl: DEF,
      span: [10, 0, 12, 8] as const,
    };
    const ports = makePorts({
      [m.library[0]!.url]: {},
      [m.cold.url]: {
        default: (client: ClientExecutionContext) => {
          client._$sites(DEF, { s3: record });
          function App() {
            return "ok";
          }
          client._$define(DEF, App);
        },
      },
    });
    await bootClientRevision(m, ports);
    expect(resolveSite(m.cold.url, 11, 2)).toEqual({
      slot: DEF,
      site: "s3",
      record,
    });
    expect(resolveSite("http://evil.example/not-the-module.js", 11, 2)).toBeUndefined();
    expect(clientFaults().some((f) => String(f.error).includes("KST_FAULT_SITE_UNJOINABLE"))).toBe(
      true,
    );
    expect(() => currentClient()._$sites(DEF, { s3: record })).toThrow(
      /KST_SITE_TABLE_MODULE_URL_MISSING/,
    );
    expect(resolveSite("http://evil.example/not-the-module.js", 11, 2)).toBeUndefined();
    expect(resolveSite(m.cold.url, 11, 2)).toEqual({
      slot: DEF,
      site: "s3",
      record,
    });
  });
});

describe("bootClientRevision.prepareCold reversible activation", () => {
  it("preloads inertly and restores the exact predecessor after head refusal", async () => {
    const predecessor = sampleManifest();
    const predecessorPorts = makePorts({
      [predecessor.library[0]!.url]: {},
      [predecessor.cold.url]: { default: portalEntry("predecessor", "predecessor") },
    });
    await bootClientRevision(predecessor, predecessorPorts);
    const predecessorStore = currentClient();
    const predecessorPortal = document.querySelector("[data-cold-portal='predecessor']");
    expect(predecessorPorts.mount.textContent).toBe("predecessor");
    expect(predecessorPortal).not.toBeNull();

    const successor = sampleManifest({
      imageId: asReleaseImageId(B3_C),
      cold: { url: clientModuleUrl(B3_D), hash: B3_D },
    });
    const successorPorts = makePorts({
      [successor.library[0]!.url]: {},
      [successor.cold.url]: { default: portalEntry("successor", "successor") },
    });
    const prepared = await bootClientRevision.prepareCold(successor, successorPorts);

    expect(currentClient()).toBe(predecessorStore);
    expect(predecessorPorts.mount.textContent).toBe("predecessor");
    expect(predecessorPortal?.isConnected).toBe(true);
    expect(successorPorts.mount.textContent).toBe("");
    expect(document.querySelector("[data-cold-portal='successor']")).toBeNull();

    prepared.reveal();
    expect(successorPorts.mount.textContent).toBe("successor");
    expect(document.querySelector("[data-cold-portal='successor']")).not.toBeNull();
    try {
      throw new Error("exact head refused");
    } catch {
      prepared.rollback();
    }

    expect(currentClient()).toBe(predecessorStore);
    expect(predecessorPorts.mount.textContent).toBe("predecessor");
    expect(predecessorPortal?.isConnected).toBe(true);
    expect(successorPorts.mount.textContent).toBe("");
    expect(document.querySelector("[data-cold-portal='successor']")).toBeNull();
  });

  it("finalizes the successor owner and disposal removes its portal", async () => {
    const predecessor = sampleManifest();
    const predecessorPorts = makePorts({
      [predecessor.library[0]!.url]: {},
      [predecessor.cold.url]: { default: portalEntry("predecessor", "predecessor") },
    });
    await bootClientRevision(predecessor, predecessorPorts);

    const successor = sampleManifest({
      imageId: asReleaseImageId(B3_C),
      cold: { url: clientModuleUrl(B3_D), hash: B3_D },
    });
    const successorPorts = makePorts({
      [successor.library[0]!.url]: {},
      [successor.cold.url]: { default: portalEntry("successor", "successor") },
    });
    const prepared = await bootClientRevision.prepareCold(successor, successorPorts);
    prepared.reveal();
    const owner = prepared.finalize();

    expect(document.querySelector("[data-cold-portal='predecessor']")).toBeNull();
    expect(document.querySelector("[data-cold-portal='successor']")).not.toBeNull();
    expect(successorPorts.mount.textContent).toBe("successor");

    owner.dispose?.();
    expect(document.querySelector("[data-cold-portal='successor']")).toBeNull();
    expect(successorPorts.mount.textContent).toBe("");
  });
});

describe("bootClientRevision.applyPatch prepare/commit", () => {
  it("keeps the cold lifetime owner and disposal removes a patched portal", async () => {
    const initial = sampleManifest();
    const patch = sameLibraryPatch(initial, asReleaseImageId(B3_C), B3_D);
    const ports = makePorts({
      [initial.library[0]!.url]: {},
      [initial.cold.url]: { default: portalEntry("predecessor", "predecessor") },
      [patch.deltas[0]!.url]: { default: portalEntry("successor", "successor") },
    });
    const owner = await bootClientRevision(initial, ports);
    const handle = await bootClientRevision.applyPatch(patch, ports);

    handle.commit();
    flush();
    expect(document.querySelector("[data-cold-portal='predecessor']")).toBeNull();
    expect(document.querySelector("[data-cold-portal='successor']")).not.toBeNull();

    owner.dispose?.();
    expect(document.querySelector("[data-cold-portal='successor']")).toBeNull();
    expect(ports.mount.textContent).toBe("");
  });

  it("does not change last-good until commit", async () => {
    const v3 = sampleManifest({ imageId: IMG_V3 });
    const deltaHash = B3_1;
    const v4 = admitCertifiedPatchManifest({
      imageId: IMG_V4,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V3,
      deltas: [{ slot: DEF, url: clientModuleUrl(deltaHash), hash: deltaHash }],
      removed: [],
    });
    const ports = makePorts({
      [v3.library[0]!.url]: {},
      [v3.cold.url]: { default: definingEntry("last-good") },
      [clientModuleUrl(deltaHash)]: {
        default: (client: ClientExecutionContext) => {
          client._$define(DEF, () => "successor");
        },
      },
    });
    await bootClientRevision(v3, ports);
    expect(ports.host.textContent).toBe("ok");
    const handle = await bootClientRevision.applyPatch(v4, ports);
    flush();
    expect(ports.host.textContent).toBe("ok");
    expect(ports.reports).toEqual([]);
    handle.commit();
    flush();
    expect(ports.host.textContent).toBe("successor");
  });

  it("abort retains last-good after a prepared successor", async () => {
    const v3 = sampleManifest({ imageId: IMG_V3 });
    const deltaHash = B3_1;
    const v4 = admitCertifiedPatchManifest({
      imageId: IMG_V4,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V3,
      deltas: [{ slot: DEF, url: clientModuleUrl(deltaHash), hash: deltaHash }],
      removed: [],
    });
    const ports = makePorts({
      [v3.library[0]!.url]: {},
      [v3.cold.url]: { default: definingEntry("last-good") },
      [clientModuleUrl(deltaHash)]: {
        default: (client: ClientExecutionContext) => {
          client._$define(DEF, () => "successor");
        },
      },
    });
    await bootClientRevision(v3, ports);
    const handle = await bootClientRevision.applyPatch(v4, ports);
    handle.abort();
    flush();
    expect(ports.host.textContent).toBe("ok");
    handle.commit();
    flush();
    expect(ports.host.textContent).toBe("ok");
  });

  it("commit registers a prepared site table under the successor module URL", async () => {
    const v3 = sampleManifest({ imageId: IMG_V3 });
    const deltaHash = B3_1;
    const deltaUrl = clientModuleUrl(deltaHash);
    const predecessor = {
      id: "s3",
      nfId: "n",
      decl: DEF,
      span: [10, 0, 12, 8] as const,
    };
    const successor = {
      id: "s3",
      nfId: "n2",
      decl: DEF,
      span: [20, 0, 22, 8] as const,
    };
    const v4 = admitCertifiedPatchManifest({
      imageId: IMG_V4,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V3,
      deltas: [{ slot: DEF, url: deltaUrl, hash: deltaHash }],
      removed: [],
    });
    const ports = makePorts({
      [v3.library[0]!.url]: {},
      [v3.cold.url]: {
        default: (client: ClientExecutionContext) => {
          client._$sites(DEF, { s3: predecessor });
          client._$define(DEF, () => "last-good");
        },
      },
      [deltaUrl]: {
        default: (client: ClientExecutionContext) => {
          client._$sites(DEF, { s3: successor });
          client._$define(DEF, () => "patched");
        },
      },
    });
    await bootClientRevision(v3, ports);
    expect(resolveSite(v3.cold.url, 11, 2)).toEqual({
      slot: DEF,
      site: "s3",
      record: predecessor,
    });

    const handle = await bootClientRevision.applyPatch(v4, ports);
    flush();
    expect(ports.host.textContent).toBe("last-good");
    expect(ports.reports).toEqual([]);
    expect(resolveSite(v3.cold.url, 11, 2)).toEqual({
      slot: DEF,
      site: "s3",
      record: predecessor,
    });
    expect(resolveSite(deltaUrl, 21, 2)).toBeUndefined();

    handle.commit();
    flush();
    expect(ports.host.textContent).toBe("patched");
    expect(resolveSite(deltaUrl, 21, 2)).toEqual({
      slot: DEF,
      site: "s3",
      record: successor,
    });
    expect(resolveSite(v3.cold.url, 11, 2)).toBeUndefined();
  });

  it("abort keeps the predecessor site table after a prepared successor", async () => {
    const v3 = sampleManifest({ imageId: IMG_V3 });
    const deltaHash = B3_1;
    const deltaUrl = clientModuleUrl(deltaHash);
    const predecessor = {
      id: "s3",
      nfId: "n",
      decl: DEF,
      span: [10, 0, 12, 8] as const,
    };
    const successor = {
      id: "s3",
      nfId: "n2",
      decl: DEF,
      span: [20, 0, 22, 8] as const,
    };
    const v4 = admitCertifiedPatchManifest({
      imageId: IMG_V4,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V3,
      deltas: [{ slot: DEF, url: deltaUrl, hash: deltaHash }],
      removed: [],
    });
    const ports = makePorts({
      [v3.library[0]!.url]: {},
      [v3.cold.url]: {
        default: (client: ClientExecutionContext) => {
          client._$sites(DEF, { s3: predecessor });
          client._$define(DEF, () => "last-good");
        },
      },
      [deltaUrl]: {
        default: (client: ClientExecutionContext) => {
          client._$sites(DEF, { s3: successor });
          client._$define(DEF, () => "patched");
        },
      },
    });
    await bootClientRevision(v3, ports);
    const handle = await bootClientRevision.applyPatch(v4, ports);
    handle.abort();
    flush();
    expect(ports.host.textContent).toBe("last-good");
    expect(resolveSite(v3.cold.url, 11, 2)).toEqual({
      slot: DEF,
      site: "s3",
      record: predecessor,
    });
    expect(resolveSite(deltaUrl, 21, 2)).toBeUndefined();
    handle.commit();
    flush();
    expect(ports.host.textContent).toBe("last-good");
    expect(resolveSite(v3.cold.url, 11, 2)).toEqual({
      slot: DEF,
      site: "s3",
      record: predecessor,
    });
    expect(resolveSite(deltaUrl, 21, 2)).toBeUndefined();
  });

  it("covering retry after a never-revealed failed prepare does not apply successor correspondence", async () => {
    const v3 = sampleManifest({ imageId: IMG_V3 });
    const deltaHash = B3_1;
    const deltaUrl = clientModuleUrl(deltaHash);
    const v4 = admitCertifiedPatchManifest({
      imageId: IMG_V4,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V3,
      deltas: [{ slot: DEF, url: deltaUrl, hash: deltaHash }],
      removed: [],
    });
    const coverHash = B3_C;
    const v5 = admitCertifiedPatchManifest({
      imageId: IMG_V5,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V4,
      deltas: [{ slot: DEF, url: clientModuleUrl(coverHash), hash: coverHash }],
      removed: [],
    });
    const ports = makePorts({
      [v3.library[0]!.url]: {},
      [v3.cold.url]: {
        default: (client: ClientExecutionContext) => {
          client._$define(DEF, () => "last-good");
        },
      },
      [clientModuleUrl(coverHash)]: {
        default: (client: ClientExecutionContext) => {
          client._$define(DEF, () => "from-B-maps");
        },
      },
    });
    await bootClientRevision(v3, ports);
    const handle = await bootClientRevision.applyPatch(v4, ports);
    try {
      handle.commit();
    } catch {
      /* KST_ACTIVATION_TRANSACTION_FAILED: never revealed */
    }
    expect(livePatchLoaderIdentity()?.failedSuccessorId).toBeNull();
    expect(livePatchLoaderIdentity()?.lastObservedImageId).toBe(IMG_V3);

    await bootClientRevision.applyPatch(v5, ports);
    flush();
    expect(ports.host.textContent).toBe("last-good");
    expect(ports.host.textContent).not.toBe("from-B-maps");
    expect(livePatchLoaderIdentity()?.installedImageId).toBe(IMG_V3);
    expect(livePatchLoaderIdentity()?.failedSuccessorId).toBeNull();
  });

  it.each([
    [undefined, true],
    [false, false],
  ] as const)(
    "the installed image reports execution.runtimeTracking from its manifest (%s -> %s)",
    async (manifestValue, tracking) => {
      const manifest = sampleManifest({
        imageId: IMG_V3,
        ...(manifestValue === undefined ? {} : { runtimeTracking: manifestValue }),
      });
      await bootClientRevision(
        manifest,
        makePorts({
          [manifest.library[0]!.url]: solid,
          [manifest.cold.url]: { default: definingEntry("last-good") },
        }),
      );
      const image = installedClientImage();
      expect(image?.runtimeTracking).toBe(tracking);
      // The interpreted host reads the same value from its store.
      expect(image?.installation._$clientStore?.runtimeTracking).toBe(tracking);
      expect(installedClientImagePort.current()?.runtimeTracking).toBe(tracking);
    },
  );

  it("a program client binding reads the installed slot until the successor reveal, then refuses", async () => {
    const v3 = sampleManifest({ imageId: IMG_V3 });
    const deltaHash = B3_1;
    const v4 = admitCertifiedPatchManifest({
      imageId: IMG_V4,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V3,
      deltas: [{ slot: DEF, url: clientModuleUrl(deltaHash), hash: deltaHash }],
      removed: [],
    });
    const ports = makePorts({
      // The served library module: the binding's environment rows come from boot's import of it.
      [v3.library[0]!.url]: solid,
      [v3.cold.url]: { default: definingEntry("last-good") },
      [clientModuleUrl(deltaHash)]: {
        default: (client: ClientExecutionContext) => {
          client._$define(DEF, () => "successor");
        },
      },
    });
    await bootClientRevision(v3, ports);
    expect(installedClientImage()).toMatchObject({ releaseImageId: IMG_V3, revealGeneration: 0 });
    expect(installedClientImage()?.library).toBe(solid);
    const binding = await bindProgramPanel(IMG_V3);
    const slot = binding.externalBindings.roster[0]!;
    const TaskList = binding.externalBindings.resolve(slot) as (props: object) => unknown;
    expect(typeof TaskList).toBe("function");

    // The program owner: its own root rendering the bound component, disposed on the signal.
    const programHost = document.createElement("section");
    document.body.append(programHost);
    const disposeProgram = solidWeb.render(() => TaskList({}) as never, programHost);
    flush();
    expect(programHost.textContent).toBe("ok");
    const atSignal: Array<{ host: string | null; program: string | null }> = [];
    binding.onSuperseded(() => {
      atSignal.push({ host: ports.host.textContent, program: programHost.textContent });
      disposeProgram();
    });

    // Prepared, not committed: the installed image and its slots are unchanged, no signal.
    const handle = await bootClientRevision.applyPatch(v4, ports);
    expect(binding.externalBindings.resolve(slot)).toBe(TaskList);
    expect(atSignal).toEqual([]);
    handle.commit();
    flush();
    // The signal ran before any successor body was visible, in the app or the program root.
    expect(atSignal).toEqual([{ host: "ok", program: "ok" }]);
    expect(ports.host.textContent).toBe("successor");
    expect(programHost.textContent).toBe("");
    // The app patch committed while the binding was live; nothing refused into it.
    expect(ports.reports).toEqual([]);
    expect(livePatchLoaderIdentity()?.installedImageId).toBe(IMG_V4);
    expect(installedClientImage()).toMatchObject({ releaseImageId: IMG_V4, revealGeneration: 1 });
    expect(programAbortOf(() => binding.externalBindings.resolve(slot))).toEqual({
      code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
      params: {
        reason: "image-superseded",
        boundReleaseImageId: IMG_V3,
        installedReleaseImageId: IMG_V4,
      },
    });
    // A new successor message against the successor image binds again.
    await bindProgramPanel(IMG_V4);
  });

  it("a program client mount disposes on the supersession signal, before the successor reveal is visible", async () => {
    const v3 = sampleManifest({ imageId: IMG_V3 });
    const deltaHash = B3_1;
    const v4 = admitCertifiedPatchManifest({
      imageId: IMG_V4,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V3,
      deltas: [{ slot: DEF, url: clientModuleUrl(deltaHash), hash: deltaHash }],
      removed: [],
    });
    const ports = makePorts({
      // The served library module star-exports `@solidjs/web` and `solid-js`.
      [v3.library[0]!.url]: Object.freeze({ ...solidWeb, ...solid }),
      [v3.cold.url]: { default: definingEntry("last-good") },
      [clientModuleUrl(deltaHash)]: {
        default: (client: ClientExecutionContext) => {
          client._$define(DEF, () => "successor");
        },
      },
    });
    await bootClientRevision(v3, ports);
    const { bytes } = await programClientSuccessorFor({
      app: PROGRAM_APP,
      programPath: "karst-programs/demo/Main.tsx",
      program: PROGRAM_CLEANUP_PANEL,
      libraryId: installedClientImage()!.libraryId,
      image: IMG_V3,
    });
    const programHost = document.createElement("section");
    document.body.append(programHost);
    const failures: ClientInterpreterFailure[] = [];
    const mounted = await mountProgramClient(bytes, {
      image: installedClientImagePort,
      container: programHost,
      entryId: "client:karst-programs/demo/Main.tsx#Panel",
      onFailure: (failure) => {
        failures.push(failure);
      },
    });
    if (!mounted.ok) throw new Error(JSON.stringify(mounted.diagnostics));
    flush();
    // The program renders the application's slot component.
    expect(programHost.textContent).toBe("ok");
    // Registered after the mount's binding: it runs after the mount disposed, still before the reveal.
    const atSignal: Array<{ host: string | null; program: string | null }> = [];
    installedClientImagePort.onSuperseded(installedClientImage()!.installation, () => {
      atSignal.push({ host: ports.host.textContent, program: programHost.textContent });
    });

    const handle = await bootClientRevision.applyPatch(v4, ports);
    expect(atSignal).toEqual([]);
    expect(programHost.textContent).toBe("ok");
    handle.commit();
    expect(atSignal).toEqual([{ host: "ok", program: "" }]);
    flush();
    expect(ports.host.textContent).toBe("successor");
    // The disposed program root never rendered the successor body, and nothing threw into the patch.
    expect(programHost.textContent).toBe("");
    expect(ports.reports).toEqual([]);
    await Promise.resolve();
    // One report: the authored cleanup read its import inside the signal and completed.
    expect(failures).toEqual([
      {
        diagnostic: {
          code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
          fault: "system",
          reason: "image-superseded",
          repair: {
            id: "readmit-program",
            params: {
              reason: "image-superseded",
              boundReleaseImageId: IMG_V3,
              installedReleaseImageId: IMG_V4,
            },
          },
        },
        cause: undefined,
      },
    ]);
    mounted.mount.dispose();
  });

  it("commit throw leaves installed on predecessor and observes the failed successor", async () => {
    const v3 = sampleManifest({ imageId: IMG_V3 });
    const deltaHash = B3_1;
    const v4 = admitCertifiedPatchManifest({
      imageId: IMG_V4,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V3,
      deltas: [{ slot: DEF, url: clientModuleUrl(deltaHash), hash: deltaHash }],
      removed: [],
    });
    const ports = makePorts({
      [v3.library[0]!.url]: {},
      [v3.cold.url]: { default: definingEntry("last-good") },
      [clientModuleUrl(deltaHash)]: {
        default: (client: ClientExecutionContext) => {
          client._$define(DEF, () => {
            throw new Error("successor-body-boom");
          });
        },
      },
    });
    await bootClientRevision(v3, ports);
    const binding = await bindProgramPanel(IMG_V3);
    const slot = binding.externalBindings.roster[0]!;
    let signalled = 0;
    binding.onSuperseded(() => {
      signalled += 1;
    });
    const handle = await bootClientRevision.applyPatch(v4, ports);
    let thrown: unknown;
    try {
      handle.commit();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);
    expect(livePatchLoaderIdentity()?.installedImageId).toBe(IMG_V3);
    expect(livePatchLoaderIdentity()?.failedSuccessorId).toBe(IMG_V4);
    expect(livePatchLoaderIdentity()?.lastObservedImageId).toBe(IMG_V4);
    // The restored predecessor is installed again, under the reveal's generation; a
    // binding that did not follow the reveal still refuses.
    expect(signalled).toBe(1);
    expect(installedClientImage()?.releaseImageId).toBe(IMG_V3);
    expect(programAbortOf(() => binding.externalBindings.resolve(slot))).toEqual({
      code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
      params: {
        reason: "image-superseded",
        boundReleaseImageId: IMG_V3,
        installedReleaseImageId: IMG_V3,
      },
    });
    flush();
    expect(ports.host.textContent).toBe("ok");
  });

  it("overlapping prepare aborts the previous handle and lands the later successor", async () => {
    const v3 = sampleManifest({ imageId: IMG_V3 });
    const bHash = B3_1;
    const cHash = B3_C;
    const v4 = admitCertifiedPatchManifest({
      imageId: IMG_V4,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V3,
      deltas: [{ slot: DEF, url: clientModuleUrl(bHash), hash: bHash }],
      removed: [],
    });
    const v5 = admitCertifiedPatchManifest({
      imageId: IMG_V5,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V3,
      deltas: [{ slot: DEF, url: clientModuleUrl(cHash), hash: cHash }],
      removed: [],
    });
    const ports = makePorts({
      [v3.library[0]!.url]: {},
      [v3.cold.url]: { default: definingEntry("last-good") },
      [clientModuleUrl(bHash)]: {
        default: (client: ClientExecutionContext) => {
          client._$define(DEF, () => "from-B");
        },
      },
      [clientModuleUrl(cHash)]: {
        default: (client: ClientExecutionContext) => {
          client._$define(DEF, () => "from-C");
        },
      },
    });
    await bootClientRevision(v3, ports);
    const handleB = await bootClientRevision.applyPatch(v4, ports);
    const handleC = await bootClientRevision.applyPatch(v5, ports);
    handleB.commit();
    flush();
    expect(ports.host.textContent).toBe("ok");
    handleC.commit();
    flush();
    expect(ports.host.textContent).toBe("from-C");
    expect(livePatchLoaderIdentity()?.installedImageId).toBe(IMG_V5);
  });

  it("loader.dispose aborts a prepared handle so a later commit does not reveal", async () => {
    const v3 = sampleManifest({ imageId: IMG_V3 });
    const deltaHash = B3_1;
    const v4 = admitCertifiedPatchManifest({
      imageId: IMG_V4,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V3,
      deltas: [{ slot: DEF, url: clientModuleUrl(deltaHash), hash: deltaHash }],
      removed: [],
    });
    const ports = makePorts({
      [v3.library[0]!.url]: {},
      [v3.cold.url]: { default: definingEntry("last-good") },
      [clientModuleUrl(deltaHash)]: {
        default: (client: ClientExecutionContext) => {
          client._$define(DEF, () => "successor");
        },
      },
    });
    await bootClientRevision(v3, ports);
    const handle = await bootClientRevision.applyPatch(v4, ports);
    resetBootState();
    expect(() => handle.commit()).not.toThrow();
    expect(livePatchLoaderIdentity()).toBeUndefined();
  });

  it("C with predecessor B while B is only prepared is inapplicable and does not import", async () => {
    const v3 = sampleManifest({ imageId: IMG_V3 });
    const bHash = B3_1;
    const cHash = B3_C;
    const v4 = admitCertifiedPatchManifest({
      imageId: IMG_V4,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V3,
      deltas: [{ slot: DEF, url: clientModuleUrl(bHash), hash: bHash }],
      removed: [],
    });
    const v5 = admitCertifiedPatchManifest({
      imageId: IMG_V5,
      projectId: PROJECT_ID,
      library: v3.library,
      cold: v3.cold,
      entry: DEF,
      ecosystemTouched: [],
      predecessorImageId: IMG_V4,
      deltas: [{ slot: DEF, url: clientModuleUrl(cHash), hash: cHash }],
      removed: [],
    });
    const ports = makePorts({
      [v3.library[0]!.url]: {},
      [v3.cold.url]: { default: definingEntry("last-good") },
      [clientModuleUrl(bHash)]: {
        default: (client: ClientExecutionContext) => {
          client._$define(DEF, () => "from-B");
        },
      },
      [clientModuleUrl(cHash)]: {
        default: (client: ClientExecutionContext) => {
          client._$define(DEF, () => "from-C");
        },
      },
    });
    await bootClientRevision(v3, ports);
    await bootClientRevision.applyPatch(v4, ports);
    const before = ports.imports.slice();
    const handleC = await bootClientRevision.applyPatch(v5, ports);
    expect(handleC.failed.some((row) => row.params.kind === "inapplicable")).toBe(true);
    expect(ports.imports).toEqual(before);
    expect(livePatchLoaderIdentity()?.installedImageId).toBe(IMG_V3);
    handleC.commit();
    flush();
    expect(ports.host.textContent).toBe("ok");
    expect(livePatchLoaderIdentity()?.installedImageId).not.toBe(IMG_V5);
  });
});

const ADMITTED_BINDING = Object.freeze({
  callableKey: "key:saveTodo",
});

const MANAGED_ACTION_BINDING = Object.freeze({
  actionProjectionId: "action:saveTodo",
  declarationSiteId: "decl:save",
  callableKey: "key:saveTodo",
});

/** The reference id the release table resolves both bindings to; compiled code never names it. */
const SAVE_REFERENCE_ID = "ref:saveTodo";

/** A release table serving `saveTodo` (and its managed action) under `serverReferenceId`. */
function saveIdentities(serverReferenceId = SAVE_REFERENCE_ID): NativeServerIdentitiesV1 {
  return Object.freeze({
    revision: 2,
    callables: Object.freeze([
      Object.freeze({ callableKey: ADMITTED_BINDING.callableKey, serverReferenceId }),
    ]),
    actions: Object.freeze([
      Object.freeze({
        actionProjectionId: MANAGED_ACTION_BINDING.actionProjectionId,
        declarationSiteId: MANAGED_ACTION_BINDING.declarationSiteId,
        serverReferenceId,
      }),
    ]),
    queries: Object.freeze([]),
    routes: Object.freeze([]),
    optimisticMappings: Object.freeze([]),
  });
}

/** An admitted runtime whose release table serves `saveTodo`. */
function saveRuntime(
  port: Parameters<typeof createAdmittedServerOperationRuntime>[0],
  options: Parameters<typeof createAdmittedServerOperationRuntime>[1] = {},
) {
  return createAdmittedServerOperationRuntime(port, { identities: saveIdentities(), ...options });
}

const PRE_ACCEPT = Object.freeze({
  name: "ClientExecutionError",
  code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
  fault: "system",
  repairId: "retry-after",
  params: Object.freeze({ phase: "pre-accept" }),
});

type AdmittedServerOperation = (...args: readonly unknown[]) => Promise<unknown>;

function generatedAdmittedReferences(project: Awaited<ReturnType<typeof normalizeProjectModules>>) {
  const declarationId = project.files
    .find((file) => file.path === "app/api.ts")!
    .nf.children.find((node) => node.atoms[0] === "save")!.id;
  const pins = Object.freeze({ programId: "program:todo", activationId: "activation:test" });
  const serverReferenceId = nativeServerReferenceIdOf({
    callableId: "app/api.ts#save",
    callableVersion: "save.v1",
    transport: "operation",
    ...pins,
  });
  return Object.freeze({
    pins,
    references: Object.freeze([
      Object.freeze({
        serverReferenceId,
        transport: "operation" as const,
        callableId: "app/api.ts#save",
        declarationId,
        callableVersion: "save.v1",
        modulePath: "app/api.ts",
        exportName: "save",
      }),
    ]),
    bindings: Object.freeze([
      Object.freeze({
        modulePath: "app/api.ts",
        exportName: "save",
        serverReferenceId,
      }),
    ]),
    occurrences: Object.freeze([
      Object.freeze({
        declarationId,
        ownerId: serverReferenceId,
        occurrence: declarationId,
        callableId: "app/api.ts#save",
        operationVersion: "save.v1",
      }),
    ]),
  });
}

async function generatedAdmittedInput(label: string) {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/api.ts",
        source: `export async function save(): Promise<string> { "use server"; return "server"; }\n`,
      },
      {
        path: "app/main.tsx",
        source: `import { save } from "./api";\nexport function App() { void save; return <span>${label}</span>; }\n`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const references = generatedAdmittedReferences(project);
  return Object.freeze({
    input: clientInputForRevision({
      routing: undefined,
      project,
      projectId: PROJECT_ID,
      admittedServerReferences: references,
    }),
    serverIdentities: referenceIdentities(references.references),
  });
}

/** The release table of a hand-composed input: its references' callables and its managed actions. */
function referenceIdentities(
  references: readonly Readonly<{
    callableId: string;
    transport: "operation" | "query";
    serverReferenceId: string;
  }>[],
  actions: NativeServerIdentitiesV1["actions"] = [],
): NativeServerIdentitiesV1 {
  return Object.freeze({
    revision: 2,
    callables: references
      .map((reference) =>
        Object.freeze({
          callableKey: nativeCallableKeyOf(reference),
          serverReferenceId: reference.serverReferenceId,
        }),
      )
      .sort((left, right) => (left.callableKey < right.callableKey ? -1 : 1)),
    actions: actions.map((action) =>
      Object.freeze({
        actionProjectionId: action.actionProjectionId,
        declarationSiteId: action.declarationSiteId,
        serverReferenceId: action.serverReferenceId,
      }),
    ),
    queries: Object.freeze([]),
    routes: Object.freeze([]),
    optimisticMappings: Object.freeze([]),
  });
}

async function generatedManagedActionInput(label: string, componentAction = "") {
  const derived = await deriveProject(
    [
      {
        path: "app/main.tsx",
        source: [
          'import { action } from "@solidjs/router";',
          'export async function saveTodo(prefix: string, form: URLSearchParams): Promise<string> { "use server"; return prefix; }',
          'export const save = action(saveTodo, "save-todo");',
          `export function App() { ${componentAction}return <form action={save.with("form")} method="post">${label}</form>; }`,
          "",
        ].join("\n"),
      },
    ],
    {
      routing: undefined,
      artifactPins: Object.freeze({
        programId: "program:managed-action",
        activationId: "activation:managed-action",
      }),
    },
  );
  const project: NormProject = {
    autofixCount: derived.autofixCount,
    rewrites: Object.freeze([]),
    classDegrades: [],
    files: derived.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
  };
  return Object.freeze({
    input: clientInputForRevision({
      routing: undefined,
      project,
      projectId: "managed-action",
      admittedServerReferences: derived.nativeServerReferences,
      nativeRouterActions: derived.nativeRouterActions,
      nativeRouterActionEmission: derived.nativeSolidDataCompileWitness?.actionEmission,
    }),
    projection: derived.nativeRouterActions!,
    serverIdentities: referenceIdentities(
      derived.nativeServerReferences!.references,
      derived.nativeRouterActions!.actions,
    ),
  });
}

async function generatedManagedQueryInput() {
  const sources = [
    {
      path: "app/main.tsx",
      source: [
        'import { defineRoutes, query } from "@solidjs/router";',
        'export async function loadTodos(): Promise<readonly string[]> { "use server"; return ["live"]; }',
        'export const todos = query(loadTodos, "todos");',
        "export function App() { return <div>{todos()}</div>; }",
        'export const routes = defineRoutes([{ path: "/", component: App }]);',
        "",
      ].join("\n"),
    },
  ];
  const derived = await deriveProject(sources, {
    routing: undefined,
    artifactPins: Object.freeze({
      programId: "program:managed-query",
      activationId: "activation:managed-query",
    }),
  });
  const witness = derived.nativeSolidDataCompileWitness;
  if (witness === undefined) throw new Error("managed query fixture has no compile witness");
  const project: NormProject = {
    autofixCount: derived.autofixCount,
    rewrites: Object.freeze([]),
    classDegrades: [],
    files: derived.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
  };
  return admittedQueryInput(derived, project, "managed-query");
}

/** The production composition of a query project, with the release table its stubs resolve through. */
async function admittedQueryInput(
  derived: Awaited<ReturnType<typeof deriveProject>>,
  project: NormProject,
  projectId: string,
) {
  const admitted = await admittedNativeClientInput({
    project,
    projectId,
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness!,
    ...(derived.nativeRouterActions === undefined
      ? {}
      : { nativeRouterActions: derived.nativeRouterActions }),
  });
  return Object.freeze({
    input: admitted.revision,
    serverIdentities: nativeServerIdentitiesV1(
      nativeSolidDataOperationsOf(admitted.nativeSolidDataOperations!),
    ),
  });
}

function generatedInitializer(
  code: string,
  importOverrides: Readonly<Record<string, unknown>> = Object.freeze({}),
  runtimeModuleUrl?: string,
): GeneratedClientModuleInitializer {
  const ast = parseSync(code, {
    babelrc: false,
    configFile: false,
    sourceType: "module",
    filename: "generated-client-module.js",
    parserOpts: { sourceType: "module" },
  });
  if (ast === null) throw new Error("generated module did not parse");
  const cuts: Array<{ readonly start: number; readonly end: number; readonly text: string }> = [];
  // The page realm's globals the generated code reads: a generated Router listens on `document`
  // for Helm's navigate event (APPLICATION_NAVIGATE_EVENT); its handler also reads `location` and `URL`.
  const sandbox: Record<string, unknown> = { Object, Array, Error, document, location, URL };
  for (const statement of ast.program.body) {
    if (
      statement.start === null ||
      statement.start === undefined ||
      statement.end === null ||
      statement.end === undefined
    )
      continue;
    if (statement.type === "ImportDeclaration") {
      const runtimeImport =
        statement.source.value === runtimeModuleUrl ||
        statement.source.value === "solid-js" ||
        statement.source.value === "@solidjs/web";
      for (const specifier of statement.specifiers) {
        const imported =
          specifier.type === "ImportSpecifier"
            ? specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value
            : "";
        if (Object.hasOwn(importOverrides, imported)) {
          sandbox[specifier.local.name] = importOverrides[imported];
          continue;
        }
        if (imported === "_$createGeneratedSolidServerReference") {
          sandbox[specifier.local.name] = createGeneratedSolidServerReference;
          continue;
        }
        const webExport = runtimeImport
          ? (solidWeb as Readonly<Record<string, unknown>>)[imported]
          : undefined;
        if (webExport !== undefined) {
          sandbox[specifier.local.name] = webExport;
          continue;
        }
        const solidExport = runtimeImport
          ? (solid as Readonly<Record<string, unknown>>)[imported]
          : undefined;
        sandbox[specifier.local.name] = solidExport ?? (() => undefined);
      }
      cuts.push({ start: statement.start, end: statement.end, text: "" });
    } else if (statement.type === "ExportDefaultDeclaration") {
      cuts.push({
        start: statement.start,
        end: statement.start + "export default".length,
        text: "const __entry =",
      });
    } else if (statement.type === "ExportNamedDeclaration") {
      const declaration = statement.declaration;
      if (
        declaration !== null &&
        declaration !== undefined &&
        declaration.start !== null &&
        declaration.start !== undefined
      ) {
        cuts.push({
          start: statement.start,
          end: declaration.start,
          text: "",
        });
      } else {
        cuts.push({ start: statement.start, end: statement.end, text: "" });
      }
    } else if (statement.type === "ExportAllDeclaration") {
      cuts.push({ start: statement.start, end: statement.end, text: "" });
    }
  }
  let body = code;
  for (const cut of cuts.sort((a, b) => b.start - a.start)) {
    body = `${body.slice(0, cut.start)}${cut.text}${body.slice(cut.end)}`;
  }
  runInNewContext(`${body}\n__result = __entry;`, sandbox);
  return sandbox.__result as GeneratedClientModuleInitializer;
}

function namedImportSources(code: string, importedName: string): string[] {
  const ast = parseSync(code, {
    babelrc: false,
    configFile: false,
    sourceType: "module",
    filename: "generated-client-imports.js",
    parserOpts: { sourceType: "module" },
  });
  if (ast === null) throw new Error("generated module did not parse");
  const sources: string[] = [];
  for (const statement of ast.program.body) {
    if (statement.type !== "ImportDeclaration") continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ImportSpecifier") continue;
      const imported =
        specifier.imported.type === "Identifier"
          ? specifier.imported.name
          : specifier.imported.value;
      if (imported === importedName) sources.push(statement.source.value);
    }
  }
  return sources;
}

async function withRealmCompatibleTextEncoder<T>(run: () => Promise<T>): Promise<T> {
  const original = globalThis.TextEncoder;
  class RealmCompatibleTextEncoder {
    readonly encoding = "utf-8";
    encode(input = ""): Uint8Array {
      return new Uint8Array(Buffer.from(input, "utf8"));
    }
  }
  Object.defineProperty(globalThis, "TextEncoder", {
    configurable: true,
    value: RealmCompatibleTextEncoder,
  });
  try {
    return await run();
  } finally {
    Object.defineProperty(globalThis, "TextEncoder", {
      configurable: true,
      value: original,
    });
  }
}

let managedActionEcosystemBuilder: Promise<EcosystemBundleBuilder> | undefined;

function managedActionEcosystemBuilderFixture(): Promise<EcosystemBundleBuilder> {
  managedActionEcosystemBuilder ??= Promise.all([
    frozenClientLibraryFixture(),
    frozenEcosystemModuleFixture(),
  ]).then(([library, ecosystem]) => Object.assign(async () => ecosystem, { library }));
  return managedActionEcosystemBuilder;
}

function solidResponse(
  payload: unknown,
  headers: Readonly<Record<string, string>> = {},
  status = 200,
): Response {
  const body = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({
      "x-server-function-format": "8",
      ...headers,
    }),
    text: async () => (body === undefined ? "" : body),
  } as Response;
}

function succeededResponse(result: unknown): Response {
  return solidResponse(result, {
    "x-karst-invocation-id": "inv:t3a:1",
  });
}

function refusedResponse(reason: string): Response {
  return solidResponse(
    {
      ok: false,
      code: "KST_SERVER_OPERATION_INPUT_REFUSED",
      fault: "user",
      message: `server-operation invocation refused before acceptance: ${reason}`,
      repair: {
        id: "correct-server-operation-input",
        params: { reason },
      },
    },
    {
      "x-server-function-error": "true",
    },
    400,
  );
}

type HttpRequest = {
  readonly url: string;
  readonly init: RequestInit;
};

function httpInvocation(
  fetch: (url: string, init: RequestInit) => Promise<Response> | Response,
): InvocationTransportPort {
  return createHttpInvocationTransport({
    fetch: async (url, init) => fetch(url, init),
  });
}

function capturingEntry(
  init: string,
  captured: {
    invoke?: AdmittedServerOperation;
    client?: ClientModuleExecutionContext;
  },
): GeneratedClientModuleInitializer {
  return (client) => {
    const operation = client[ADMITTED_SERVER_OPERATION_BINDER](ADMITTED_BINDING);
    captured.invoke = operation;
    captured.client = client;
    definingEntry(init)(client);
  };
}

function sameLibraryPatch(
  predecessor: RevisionManifest,
  imageId: ReleaseImageId,
  deltaHash: string,
): PatchManifest {
  return admitCertifiedPatchManifest({
    imageId,
    projectId: predecessor.projectId,
    library: predecessor.library,
    cold: predecessor.cold,
    entry: predecessor.entry,
    ecosystemTouched: predecessor.ecosystemTouched,
    predecessorImageId: predecessor.imageId,
    deltas: [{ slot: DEF, url: clientModuleUrl(deltaHash), hash: deltaHash }],
    removed: [],
    ...((predecessor as Partial<PatchManifest>).serverIdentities === undefined
      ? {}
      : { serverIdentities: (predecessor as Partial<PatchManifest>).serverIdentities }),
  });
}

// ─── Interpreted releases over a running interpreter instance ──────────────

describe("bootClientRevision.applyPatch interpreted release", () => {
  const APP = "app/main.tsx#App";
  const MAIN =
    'import { Child } from "./child"; export default function App() { return <section><Child /></section>; }';
  const CHILD = (statement: string, label: string) =>
    `let n = 0;\n${statement}\nexport function Child() { return <b>${label}</b>; }`;
  const IMAGES = [B3_1, B3_C, B3_D, `b3:${"e".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`].map(
    asReleaseImageId,
  );
  const ESM_APP = `b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;

  async function programOf(child: string, seq: number, libraryId: string = B3_A) {
    const project = await normalizeProjectModules(
      [
        { path: "app/main.tsx", source: MAIN },
        { path: "app/child.tsx", source: child },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "session",
      walEpoch: "epoch",
      seq,
      projectId: PROJECT_ID,
    });
    const prepared = prepareApplicationClient({
      project,
      defaults: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
      },
      ssr: false,
      entry: APP,
      transport: { declarations: [], fileRemaps: new Map(), authoredSiteRoster: roster } as never,
      installedLibraryIdOf: () => libraryId,
    });
    if (prepared === undefined) throw new Error("no NF record");
    return prepared;
  }
  const named = (id: string) => ({ interpreted: { record: { url: clientDataUrl(id), hash: id } } });
  const release = (index: number, over: Record<string, unknown>) =>
    admitCertifiedPatchManifest({
      imageId: IMAGES[index],
      projectId: PROJECT_ID,
      library: [{ url: clientModuleUrl(B3_A), hash: B3_A }],
      cold: { url: clientModuleUrl(IMAGES[index]!), hash: IMAGES[index] },
      entry: APP,
      ecosystemTouched: [],
      predecessorImageId: IMAGES[index - 1],
      deltas: [],
      removed: [],
      ...over,
    });

  it("resolves interpreted colliding named exports from each exact library root", async () => {
    const source =
      'import { value as left, same as l } from "left"; import { value as right, same as r } from "right"; ' +
      "export default function App() { return <p>{left}:{l}:{right}:{r}</p>; }";
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "session",
      walEpoch: "epoch",
      seq: 1,
      projectId: PROJECT_ID,
    });
    const prepared = prepareApplicationClient({
      project,
      defaults: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
      },
      ssr: false,
      entry: APP,
      transport: { declarations: [], fileRemaps: new Map(), authoredSiteRoster: roster } as never,
      installedLibraryIdOf: (specifier) =>
        specifier === "left" ? B3_C : specifier === "right" ? B3_D : B3_A,
    });
    if (prepared === undefined) throw new Error("no library NF record");
    const data = new Map<string, Uint8Array>([
      [prepared.id, prepared.recordBytes],
      ...prepared.recordParts,
      ...[...prepared.units.values()].map((row) => [row.id, row.bytes] as const),
    ]);
    const cold = { url: clientModuleUrl(B3_1), hash: B3_1 };
    const link = { url: clientModuleUrl(B3_B), hash: B3_B };
    const ports = makePorts(
      {
        [clientModuleUrl(B3_A)]: Object.freeze({ ...solidWeb, ...solid }),
        [link.url]: {
          __karstEcosystemLibraryIdsV1: { left: B3_C, right: B3_D },
          __karstEcosystemLibraryNamespacesV1: {
            left: { value: "left", same: 1 },
            right: { value: "right", same: 2 },
          },
        },
        [cold.url]: { default: () => undefined },
      },
      { interpreted: { read: async (ref) => data.get(ref.hash)! } },
    );
    await bootClientRevision(
      sampleManifest({
        cold,
        library: [sampleManifest().library[0]!, link],
        entry: APP,
        ...named(prepared.id),
      }),
      ports,
    );
    flush();
    expect(ports.reports).toEqual([]);
    expect(ports.host.textContent).toBe("left:1:right:2");
  });

  it("skips the exchange for an unchanged record, replaces a refused instance, and retires the instance when none is named", async () => {
    const one = await programOf(CHILD("n = 1;", "one"), 0);
    const two = await programOf(CHILD("n = 2;", "two"), 1);
    const data = new Map<string, Uint8Array>([
      [one.id, one.recordBytes],
      ...one.recordParts,
      ...[...one.units.values()].map((row) => [row.id, row.bytes] as const),
    ]);
    const asked: Array<{ have: string | null; want: string }> = [];
    const ports = makePorts(
      {
        [clientModuleUrl(B3_A)]: Object.freeze({ ...solidWeb, ...solid }),
        ...Object.fromEntries(
          IMAGES.map((image) => [clientModuleUrl(image), { default: () => undefined }]),
        ),
        [clientModuleUrl(ESM_APP)]: {
          default: (client: ClientExecutionContext) => client._$define(APP, () => "esm app"),
        },
      },
      {
        interpreted: {
          read: async (ref) =>
            data.get(ref.hash) ?? Promise.reject(new Error(`no client data ${ref.hash}`)),
          successor: async (request) => {
            asked.push(request);
            const basis =
              request.have === one.id ? { id: one.id, roster: issuedRosterOfV1(one.record) } : null;
            return issueInterpretedSuccessorV1({
              target: issuedRecordOfPreparedV1(two),
              basis,
              binding: { kind: "release", revision: { image: "v3" } },
            }).bytes;
          },
        },
      },
    );
    await bootClientRevision(
      sampleManifest({
        imageId: IMAGES[0],
        cold: { url: clientModuleUrl(IMAGES[0]!), hash: IMAGES[0]! },
        entry: APP,
        ...named(one.id),
      }),
      ports,
    );
    flush();
    expect(ports.host.innerHTML).toBe("<section><b>one</b></section>");

    // The record the page runs: no exchange and no graph move.
    const unchanged = await bootClientRevision.applyPatch(release(1, named(one.id)), ports);
    expect(unchanged.failed).toEqual([]);
    unchanged.commit();
    expect(asked).toEqual([]);

    // A changed module statement: the successor cannot run in place, so every view re-runs.
    const replaced = await bootClientRevision.applyPatch(release(2, named(two.id)), ports);
    expect(asked).toEqual([{ have: one.id, want: two.id }]);
    expect(replaced.failed).toEqual([]);
    replaced.commit();
    flush();
    expect(ports.host.innerHTML).toBe("<section><b>two</b></section>");

    // Every module became ESM: the release names no record and the instance retires with it.
    const retired = await bootClientRevision.applyPatch(
      release(3, { deltas: [{ slot: APP, url: clientModuleUrl(ESM_APP), hash: ESM_APP }] }),
      ports,
    );
    expect(retired.failed).toEqual([]);
    retired.commit();
    flush();
    expect(ports.host.textContent).toBe("esm app");
    expect(runningInterpretedRecord(currentClient()._$clientStore!)).toBeUndefined();
    expect(asked).toHaveLength(1);
  });

  it("replaces the document for a successor of a release the page missed, without an exchange", async () => {
    const one = await programOf(CHILD("n = 1;", "one"), 0);
    // The missed release linked another library root: the page never imported it, so only a
    // fresh document can bind the record.
    const three = await programOf(
      `import { untrack } from "solid-js";\n${CHILD("n = untrack(() => 3);", "three")}`,
      2,
      B3_C,
    );
    const data = new Map<string, Uint8Array>([
      [one.id, one.recordBytes],
      ...one.recordParts,
      ...[...one.units.values()].map((row) => [row.id, row.bytes] as const),
    ]);
    const asked: Array<{ have: string | null; want: string }> = [];
    const replaceDocument = vi.fn();
    const ports = makePorts(
      {
        [clientModuleUrl(B3_A)]: Object.freeze({ ...solidWeb, ...solid }),
        ...Object.fromEntries(
          IMAGES.map((image) => [clientModuleUrl(image), { default: () => undefined }]),
        ),
      },
      {
        exactReload: {
          reloadScopeId: "reload:missed" as ReloadScopeId,
          resolveExactReload: async () => Object.freeze({ ok: true as const }),
          prepareExactReload: async (input) =>
            Object.freeze({
              ok: true as const,
              preparation: Object.freeze({
                preparationId: "erp:missed" as ClientExactReloadPreparation["preparationId"],
                intent: input.intent,
                recordDigest:
                  `b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as ClientExactReloadPreparation["recordDigest"],
              }),
            }),
          replaceDocument,
        },
        interpreted: {
          read: async (ref) =>
            data.get(ref.hash) ?? Promise.reject(new Error(`no client data ${ref.hash}`)),
          successor: async (request) => {
            asked.push(request);
            return issueInterpretedSuccessorV1({
              target: issuedRecordOfPreparedV1(three),
              basis: { id: one.id, roster: issuedRosterOfV1(one.record) },
              binding: { kind: "release", revision: { image: "v3" } },
            }).bytes;
          },
        },
      },
    );
    await bootClientRevision(
      sampleManifest({
        imageId: IMAGES[0],
        cold: { url: clientModuleUrl(IMAGES[0]!), hash: IMAGES[0]! },
        entry: APP,
        ...named(one.id),
      }),
      ports,
    );
    flush();

    // Release 2 follows image 1, which this page never installed.
    const missed = await bootClientRevision.applyPatch(release(2, named(three.id)), ports);
    expect(missed.failed).toEqual([]);
    expect(missed).toMatchObject({ replacementRequested: true, imageId: IMAGES[2] });
    expect(replaceDocument).toHaveBeenCalledOnce();
    expect(asked).toEqual([]);
    expect(ports.host.innerHTML).toBe("<section><b>one</b></section>");
  });

  it("moves the running record's observation basis to a release that names it under a new image only when the patch commits", async () => {
    const one = await programOf(CHILD("n = 1;", "one"), 0);
    const data = new Map<string, Uint8Array>([
      [one.id, one.recordBytes],
      ...one.recordParts,
      ...[...one.units.values()].map((row) => [row.id, row.bytes] as const),
    ]);
    const basis = (index: number) =>
      Object.freeze({
        versionId: `b3:${"1".repeat(32)}` as const,
        // A client image id is a b3 content id.
        clientImageId: IMAGES[index]! as string as `b3:${string}`,
      });
    const ports = makePorts(
      {
        [clientModuleUrl(B3_A)]: Object.freeze({ ...solidWeb, ...solid }),
        ...Object.fromEntries(
          IMAGES.map((image) => [clientModuleUrl(image), { default: () => undefined }]),
        ),
      },
      {
        interpreted: {
          read: async (ref) =>
            data.get(ref.hash) ?? Promise.reject(new Error(`no client data ${ref.hash}`)),
          successor: async () => {
            throw new Error("the running record needs no exchange");
          },
        },
        release: basis(0),
      },
    );
    /** The release a patch is applied under: what the gateway issued with it. */
    const serving = (index: number) => {
      (ports as { release?: ReturnType<typeof basis> }).release = basis(index);
    };
    await bootClientRevision(
      sampleManifest({
        imageId: IMAGES[0],
        cold: { url: clientModuleUrl(IMAGES[0]!), hash: IMAGES[0]! },
        entry: APP,
        ...named(one.id),
      }),
      ports,
    );
    flush();
    const page = installedClientImage()!.observation!;
    expect(page.bases()).toEqual([{ kind: "project", ...basis(0) }]);

    // An ESM edit beside the record: the record keeps running under image 1, and its basis moves
    // only once the patch commits.
    serving(1);
    const moved = await bootClientRevision.applyPatch(release(1, named(one.id)), ports);
    expect(moved.failed).toEqual([]);
    expect(page.bases()).toEqual([{ kind: "project", ...basis(0) }]);
    moved.commit();
    expect(page.bases()).toEqual([{ kind: "project", ...basis(1) }]);
    expect(ports.host.innerHTML).toBe("<section><b>one</b></section>");

    // An aborted patch leaves the basis.
    serving(2);
    const aborted = await bootClientRevision.applyPatch(release(2, named(one.id)), ports);
    expect(aborted.failed).toEqual([]);
    aborted.abort();
    expect(page.bases()).toEqual([{ kind: "project", ...basis(1) }]);
  });

  it("keeps a local candidate painted until its release applies, in place and fresh", async () => {
    const CHILD_PATH = "app/child.tsx";
    const [one, two, three] = await Promise.all([
      programOf(CHILD("n = 1;", "one"), 0),
      programOf(CHILD("n = 1;", "two"), 1),
      // A changed module statement: this release cannot run in place (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE) and mounts fresh.
      programOf(CHILD("n = 2;", "three"), 2),
    ]);
    const issued = new Map<string, PreparedNfRecord>(
      [one, two, three].map((prepared) => [prepared.id, prepared]),
    );
    const data = new Map<string, Uint8Array>([
      [one.id, one.recordBytes],
      ...one.recordParts,
      ...[...one.units.values()].map((row) => [row.id, row.bytes] as const),
    ]);
    // The release's successor message waits until the test opens the gate.
    let gated: { readonly want: string; readonly open: Promise<void> } | undefined;
    let requested = false;
    const ports = makePorts(
      {
        [clientModuleUrl(B3_A)]: Object.freeze({ ...solidWeb, ...solid }),
        ...Object.fromEntries(
          IMAGES.map((image) => [clientModuleUrl(image), { default: () => undefined }]),
        ),
      },
      {
        interpreted: {
          read: async (ref) =>
            data.get(ref.hash) ?? Promise.reject(new Error(`no client data ${ref.hash}`)),
          successor: async (request) => {
            if (request.want === gated?.want) {
              requested = true;
              await gated.open;
            }
            const basis = request.have === null ? undefined : issued.get(request.have);
            return issueInterpretedSuccessorV1({
              target: issuedRecordOfPreparedV1(issued.get(request.want)!, basis),
              binding: { kind: "release", revision: { image: request.want } },
              basis:
                basis === undefined
                  ? null
                  : { id: basis.id, roster: issuedRosterOfV1(basis.record) },
            }).bytes;
          },
        },
      },
    );
    await bootClientRevision(
      sampleManifest({
        imageId: IMAGES[0],
        cold: { url: clientModuleUrl(IMAGES[0]!), hash: IMAGES[0]! },
        entry: APP,
        ...named(one.id),
      }),
      ports,
    );
    flush();
    const store = currentClient()._$clientStore!;
    /** The text slot holding `label` in the running child unit, as element facts name it. */
    const textSlot = (prepared: typeof one, label: string) => {
      const row = prepared.units.get(CHILD_PATH)!;
      const unit = decodeNfUnitV1(row.bytes, { verify: "issuer" });
      const find = (node: NormNode, path: readonly number[]): readonly number[] | undefined =>
        node.kind === "JsxText" && node.atoms[0] === label
          ? path
          : node.children
              .map((child, at) => find(child, [...path, at]))
              .find((found) => found !== undefined);
      return {
        target: { kind: "text" as const },
        kind: "text" as const,
        moduleId: unit.unit.moduleId,
        unitId: row.id,
        path: find(unit.node, [])!,
      };
    };
    const heard: string[] = [];
    /** Open a candidate of `text`, then apply `release` with its successor message held; what the page shows meanwhile. */
    const candidateThrough = async (
      index: number,
      running: typeof one,
      from: string,
      text: string,
    ) => {
      const candidate = previewLocalCandidateV1(store, {
        epoch: text,
        modulePath: CHILD_PATH,
        slot: textSlot(running, from),
        value: { kind: "text", text },
        onAbort: (reason) => heard.push(`${text}:${reason}`),
      });
      if (candidate.kind !== "installed") throw new Error(JSON.stringify(candidate));
      flush();
      const target = index === 1 ? two : three;
      let open!: () => void;
      gated = {
        want: target.id,
        open: new Promise((resolve) => {
          open = resolve;
        }),
      };
      requested = false;
      const shown = new Set<string>();
      let settled = false;
      const pending = bootClientRevision
        .applyPatch(release(index, named(target.id)), ports)
        .finally(() => {
          settled = true;
        });
      while (!settled) {
        shown.add(ports.host.innerHTML);
        if (requested) open();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      const handle = await pending;
      expect(requested).toBe(true);
      expect(handle.failed).toEqual([]);
      shown.add(ports.host.innerHTML);
      // Staging and the awaited imports left the candidate open: the release aborts it as it applies.
      expect(heard).toEqual([]);
      handle.commit();
      flush();
      shown.add(ports.host.innerHTML);
      await Promise.resolve(); // abort listeners run from a microtask
      expect(heard).toEqual([`${text}:release`]);
      heard.length = 0;
      expect(runningInterpretedRecord(store)).toBe(target.id);
      // The in-place release saved exactly the candidate's edit; the fresh one also changed a statement.
      expect(runningUnitV1(store, CHILD_PATH)!.moduleId === candidate.moduleId).toBe(index === 1);
      return shown;
    };
    expect(await candidateThrough(1, one, "one", "two")).toEqual(
      new Set(["<section><b>two</b></section>"]),
    );
    expect(await candidateThrough(2, two, "two", "three")).toEqual(
      new Set(["<section><b>three</b></section>"]),
    );
  });
  it("applies unit deltas along releases, after a refused release and after a cancelled preview", async () => {
    const [one, two, preview, three] = await Promise.all(
      ["one", "two", "preview", "three"].map((label, seq) =>
        programOf(CHILD("n = 1;", label), seq),
      ),
    );
    const issued = new Map<string, PreparedNfRecord>(
      [one, two, preview, three].map((prepared) => [prepared.id, prepared]),
    );
    const data = new Map<string, Uint8Array>([
      [one.id, one.recordBytes],
      ...one.recordParts,
      ...[...one.units.values()].map((row) => [row.id, row.bytes] as const),
    ]);
    const message = (
      want: string,
      have: string | null,
      binding: Parameters<typeof issueInterpretedSuccessorV1>[0]["binding"],
    ) => {
      const basis = have === null ? undefined : issued.get(have);
      return issueInterpretedSuccessorV1({
        target: issuedRecordOfPreparedV1(issued.get(want)!, basis),
        binding,
        basis:
          basis === undefined ? null : { id: basis.id, roster: issuedRosterOfV1(basis.record) },
      }).bytes;
    };
    let refuse = false;
    const ports = makePorts(
      {
        [clientModuleUrl(B3_A)]: Object.freeze({ ...solidWeb, ...solid }),
        ...Object.fromEntries(
          IMAGES.map((image) => [clientModuleUrl(image), { default: () => undefined }]),
        ),
      },
      {
        interpreted: {
          read: async (ref) =>
            data.get(ref.hash) ?? Promise.reject(new Error(`no client data ${ref.hash}`)),
          successor: async (request) => {
            const bytes = message(request.want, request.have, {
              kind: "release",
              revision: { image: request.want },
            });
            const sent = JSON.parse(new TextDecoder().decode(bytes)) as {
              units: { delta?: { module: { root: number } } }[];
            };
            expect(sent.units.map((unit) => unit.delta === undefined)).toEqual([false]);
            if (!refuse) return bytes;
            // A delta the page cannot build: its root names no node.
            sent.units[0]!.delta!.module.root = 1_000_000;
            return new TextEncoder().encode(JSON.stringify(sent));
          },
        },
      },
    );
    await bootClientRevision(
      sampleManifest({
        imageId: IMAGES[0],
        cold: { url: clientModuleUrl(IMAGES[0]!), hash: IMAGES[0]! },
        entry: APP,
        ...named(one.id),
      }),
      ports,
    );
    flush();
    const store = currentClient()._$clientStore!;

    // A refused release runs nothing; its retry applies against the same held basis.
    refuse = true;
    const refused = await bootClientRevision.applyPatch(release(1, named(two.id)), ports);
    expect(refused.failed).toEqual([
      expect.objectContaining({
        code: "KST_EXECUTION_UNIT_UNDECODABLE",
        params: { reason: "malformed", field: "units[0].delta.module.root" },
      }),
    ]);
    refused.abort();
    expect(runningInterpretedRecord(store)).toBe(one.id);
    refuse = false;
    const retried = await bootClientRevision.applyPatch(release(1, named(two.id)), ports);
    expect(retried.failed).toEqual([]);
    retried.commit();
    flush();
    expect(ports.host.innerHTML).toBe("<section><b>two</b></section>");

    // A preview builds from the held units and is not retained; the next release applies to the
    // running record's units, two's delta-built ones.
    previewInterpretedSuccessor(
      store,
      message(preview.id, two.id, {
        kind: "preview",
        epoch: "draft",
        callId: "call",
        release: { revision: 1 },
      }),
    );
    flush();
    expect(ports.host.innerHTML).toBe("<section><b>preview</b></section>");
    revertClientPreview(store);
    flush();
    expect(ports.host.innerHTML).toBe("<section><b>two</b></section>");
    const next = await bootClientRevision.applyPatch(release(2, named(three.id)), ports);
    expect(next.failed).toEqual([]);
    next.commit();
    flush();
    expect(ports.host.innerHTML).toBe("<section><b>three</b></section>");
    expect(runningInterpretedRecord(store)).toBe(three.id);
  });

  describe("a preview's carried server identity table and page routes", () => {
    /** A table serving `callableKey` under `serverReferenceId`, plus `actions`. */
    const tableOf = (
      serverReferenceId: string,
      actions: NativeServerIdentitiesV1["actions"] = [],
    ): NativeServerIdentitiesV1 =>
      Object.freeze({
        revision: 2,
        callables: [{ callableKey: "key:greet", serverReferenceId }],
        actions,
        queries: [],
        routes: [],
        optimisticMappings: [],
      });
    const SAVED = tableOf("ref:greet.saved");

    /** A booted page running `one` under `SAVED`, and preview messages of `children` against it. */
    const previewing = (...children: readonly string[]) => previewingWith({}, ...children);

    /** `previewing`, with every image's cold module, the invocation port and manifest members of `over`. */
    async function previewingWith(
      over: Readonly<{
        cold?: unknown;
        invocation?: ClientBootPorts["invocation"];
        manifest?: Parameters<typeof sampleManifest>[0];
      }>,
      ...children: readonly string[]
    ) {
      const [one, two, ...previews] = await Promise.all(
        [CHILD("n = 1;", "one"), CHILD("n = 1;", "two"), ...children].map((child, seq) =>
          programOf(child, seq),
        ),
      );
      const issued = new Map<string, PreparedNfRecord>(
        [one!, two!, ...previews].map((prepared) => [prepared.id, prepared]),
      );
      const message = (
        want: string,
        have: string,
        binding: Parameters<typeof issueInterpretedSuccessorV1>[0]["binding"],
      ) => {
        const basis = issued.get(have)!;
        return issueInterpretedSuccessorV1({
          target: issuedRecordOfPreparedV1(issued.get(want)!, basis),
          binding,
          basis: { id: basis.id, roster: issuedRosterOfV1(basis.record) },
        }).bytes;
      };
      const data = new Map<string, Uint8Array>([
        [one!.id, one!.recordBytes],
        ...one!.recordParts,
        ...[...one!.units.values()].map((row) => [row.id, row.bytes] as const),
      ]);
      const ports = makePorts(
        {
          [clientModuleUrl(B3_A)]: Object.freeze({ ...solidWeb, ...solid }),
          ...Object.fromEntries(
            IMAGES.map((image) => [
              clientModuleUrl(image),
              over.cold ?? { default: () => undefined },
            ]),
          ),
        },
        {
          ...(over.invocation === undefined ? {} : { invocation: over.invocation }),
          interpreted: {
            read: async (ref) =>
              data.get(ref.hash) ?? Promise.reject(new Error(`no client data ${ref.hash}`)),
            successor: async (request) =>
              message(request.want, request.have!, {
                kind: "release",
                revision: { image: request.want },
              }),
          },
        },
      );
      await bootClientRevision(
        sampleManifest({
          imageId: IMAGES[0],
          cold: { url: clientModuleUrl(IMAGES[0]!), hash: IMAGES[0]! },
          entry: APP,
          serverIdentities: SAVED,
          ...named(one!.id),
          ...over.manifest,
        }),
        ports,
      );
      expect(ports.reports).toEqual([]);
      flush();
      const store = currentClient()._$clientStore!;
      expect(liveServerIdentities()).toBe(over.manifest?.serverIdentities ?? SAVED);
      return {
        ports,
        store,
        one: one!,
        two: two!,
        preview: (index: number, epoch = "draft") =>
          message(previews[index]!.id, one!.id, {
            kind: "preview",
            epoch,
            callId: "call",
            release: { revision: 1 },
          }),
      };
    }

    it("is current while the preview runs; a replacing preview keeps the saved restore, and a revert runs it", async () => {
      const { ports, store, preview } = await previewing(
        ...["first", "second", "third"].map((label) => CHILD("n = 1;", label)),
      );
      const first = tableOf("ref:greet.first");
      expect(previewInterpretedSuccessor(store, preview(0), { serverIdentities: first })).toBe(
        true,
      );
      flush();
      expect(ports.host.innerHTML).toBe("<section><b>first</b></section>");
      expect(liveServerIdentities()).toBe(first);
      const second = tableOf("ref:greet.second");
      expect(previewInterpretedSuccessor(store, preview(1), { serverIdentities: second })).toBe(
        true,
      );
      flush();
      expect(liveServerIdentities()).toBe(second);
      revertClientPreview(store);
      flush();
      expect(ports.host.innerHTML).toBe("<section><b>one</b></section>");
      expect(liveServerIdentities()).toBe(SAVED);

      // A preview carrying no table runs under the saved one, also after a preview that carried one.
      expect(previewInterpretedSuccessor(store, preview(0), { serverIdentities: first })).toBe(
        true,
      );
      expect(previewInterpretedSuccessor(store, preview(2))).toBe(true);
      flush();
      expect(ports.host.innerHTML).toBe("<section><b>third</b></section>");
      expect(liveServerIdentities()).toBe(SAVED);
    });

    // The running release delivered again with a renewed server side (an applied environment).
    it("a renewed saved server side keeps an open preview's own value current, and the preview's end makes the renewed one current", async () => {
      const { store, preview } = await previewing(CHILD("n = 1;", "first"));
      const client = currentClient();
      /** The current server-side value; the probe puts it back. */
      const current = () => {
        const value = setManagedQueryServerSide(client, undefined);
        setManagedQueryServerSide(client, value);
        return value;
      };
      expect(previewInterpretedSuccessor(store, preview(0), { serverSide: "preview-side" })).toBe(
        true,
      );
      flush();
      expect(current()).toBe("preview-side");
      followClientServerSide("saved-renewed");
      expect(current()).toBe("preview-side");
      revertClientPreview(store);
      flush();
      expect(current()).toBe("saved-renewed");
      // With no preview open the renewed value is current at once.
      followClientServerSide("saved-again");
      expect(current()).toBe("saved-again");
    });

    it("is restored with the preview when a release's reveal has no graph step to end it", async () => {
      const { ports, store, one, preview } = await previewing(CHILD("n = 1;", "first"));
      const first = tableOf("ref:greet.first");
      expect(previewInterpretedSuccessor(store, preview(0), { serverIdentities: first })).toBe(
        true,
      );
      flush();
      expect(ports.host.innerHTML).toBe("<section><b>first</b></section>");
      // A release naming the running record: its reveal ends the preview's transport and moves no
      // graph, so the preview reverts once the reveal returns.
      const patched = await bootClientRevision.applyPatch(
        release(1, { ...named(one.id), serverIdentities: SAVED }),
        ports,
      );
      expect(patched.failed).toEqual([]);
      patched.commit();
      await Promise.resolve();
      flush();
      expect(ports.host.innerHTML).toBe("<section><b>one</b></section>");
      expect(liveServerIdentities()).toEqual(SAVED);
      expect(runningInterpretedRecord(store)).toBe(one.id);
    });

    it("is restored when the candidate cannot run in place or throws while it runs", async () => {
      const { ports, store, preview } = await previewing(
        // A changed module statement has no in-place update (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE).
        CHILD("n = 2;", "moved"),
        CHILD("n = 1;", '{(() => { throw new TypeError("candidate failed"); })()}'),
        CHILD("n = 1;", "open"),
      );
      const open = tableOf("ref:greet.open");
      expect(previewInterpretedSuccessor(store, preview(2), { serverIdentities: open })).toBe(true);
      expect(liveServerIdentities()).toBe(open);
      expect(
        previewInterpretedSuccessor(store, preview(0), {
          serverIdentities: tableOf("ref:greet.moved"),
        }),
      ).toBe(false);
      flush();
      expect(ports.host.innerHTML).toBe("<section><b>one</b></section>");
      expect(liveServerIdentities()).toBe(SAVED);
      expect(() =>
        previewInterpretedSuccessor(store, preview(1), {
          serverIdentities: tableOf("ref:greet.throws"),
        }),
      ).toThrow();
      flush();
      expect(ports.host.innerHTML).toBe("<section><b>one</b></section>");
      expect(liveServerIdentities()).toBe(SAVED);
    });

    /** The document's record-route lookup, as `recordHref` and `listHref` read it. */
    const lookup = () => {
      const registry = recordRoutesRegistryV1();
      return [Object.fromEntries(registry.current ?? []), Object.fromEntries(registry.lists ?? [])];
    };

    it("publishes its record and list routes while it runs; a revert restores the saved lookup", async () => {
      const { store, preview } = await previewing(
        CHILD("n = 1;", "books"),
        CHILD("n = 1;", "plain"),
      );
      // The saved release booted from a manifest that carries no routes.
      expect(lookup()).toEqual([{}, {}]);
      expect(
        previewInterpretedSuccessor(store, preview(0), {
          recordRoutes: [{ collection: "books", path: "/books/:id" }],
          listRoutes: [{ collection: "books", path: "/books" }],
        }),
      ).toBe(true);
      expect(lookup()).toEqual([{ books: ["/books/:id"] }, { books: ["/books"] }]);
      // A replacing preview carrying no routes runs under the saved lookup.
      expect(previewInterpretedSuccessor(store, preview(1))).toBe(true);
      expect(lookup()).toEqual([{}, {}]);
      expect(
        previewInterpretedSuccessor(store, preview(0), {
          recordRoutes: [{ collection: "books", path: "/books/:id" }],
          listRoutes: [],
        }),
      ).toBe(true);
      expect(lookup()).toEqual([{ books: ["/books/:id"] }, {}]);
      revertClientPreview(store);
      expect(lookup()).toEqual([{}, {}]);
    });

    it("gives way to a release's own routes and table, which a later revert keeps", async () => {
      const { store, two, preview, ports } = await previewing(CHILD("n = 1;", "draft"));
      expect(
        previewInterpretedSuccessor(store, preview(0), {
          serverIdentities: tableOf("ref:greet.draft"),
          recordRoutes: [{ collection: "drafts", path: "/drafts/:id" }],
          listRoutes: [],
        }),
      ).toBe(true);
      const released = tableOf("ref:greet.two");
      const next = await bootClientRevision.applyPatch(
        release(1, {
          ...named(two.id),
          serverIdentities: released,
          listRoutes: [{ collection: "books", path: "/books" }],
        }),
        ports,
      );
      expect(next.failed).toEqual([]);
      next.commit();
      expect(lookup()).toEqual([{}, { books: ["/books"] }]);
      expect(liveServerIdentities()).toEqual(released);
      revertClientPreview(store);
      expect(lookup()).toEqual([{}, { books: ["/books"] }]);
      expect(liveServerIdentities()).toEqual(released);
    });

    /** The project's first action, which the candidate's table adds. */
    const SAVE_ACTION = Object.freeze({
      actionProjectionId: "action:save",
      declarationSiteId: "decl:save",
      callableKey: "key:save",
    });
    const ROUTER_SLOT = "app/main.tsx#Router";
    const ROUTE_ID = "route:home";
    const PUBLICATION = Object.freeze({ revision: 2 as const, routerSlot: ROUTER_SLOT });
    /** `SAVED` with `SAVE_ACTION` and the home route: the candidate's table, then its release's. */
    const ACTING: NativeServerIdentitiesV1 = Object.freeze({
      ...SAVED,
      callables: [
        ...SAVED.callables,
        { callableKey: SAVE_ACTION.callableKey, serverReferenceId: "ref:save" },
      ],
      actions: [
        {
          actionProjectionId: SAVE_ACTION.actionProjectionId,
          declarationSiteId: SAVE_ACTION.declarationSiteId,
          serverReferenceId: "ref:save",
        },
      ],
      routes: [{ leafRouteId: ROUTE_ID, reads: [] }],
    });

    /** `ACTING` with the project's first optimistic mapping, for `SAVE_ACTION`. */
    const MAPPED: NativeServerIdentitiesV1 = Object.freeze({
      ...ACTING,
      optimisticMappings: [
        {
          revision: 1 as const,
          mappingSiteId: "mapping:save",
          actionSiteId: SAVE_ACTION.declarationSiteId,
          actionProjectionId: SAVE_ACTION.actionProjectionId,
          operationServerReferenceId: "ref:save",
          querySiteId: "use:greet",
          queryServerReferenceId: "ref:greet.saved",
          queryArguments: [],
          predictions: [],
          view: { kind: "number" as const },
        },
      ],
    });

    // A saved page with no setup, or one for a table without an action (no response hook), and a
    // candidate adding the first action; a saved page with a hooked setup and no optimism, and a
    // candidate adding the first optimistic mapping.
    it.each([
      { setup: "no", saved: SAVED, carried: ACTING, flight: false },
      { setup: "an unhooked", saved: SAVED, carried: ACTING, flight: false },
      { setup: "a hooked", saved: ACTING, carried: MAPPED, flight: true },
    ] as const)(
      "paints a candidate on a page with $setup single-flight setup, and its action keeps the saved setup's delivery",
      async ({ setup, saved: savedTable, carried, flight }) => {
        let save: ReturnType<typeof routerAction> | undefined;
        const requests: HttpRequest[] = [];
        const held: (() => void)[] = [];
        const { ports, store, two, preview } = await previewingWith(
          {
            // The cold module binds the action by its callable key and defines the Router the
            // single-flight publication names.
            cold: {
              default(client: ClientModuleExecutionContext) {
                save = routerAction(client[MANAGED_ROUTER_ACTION_BINDER](SAVE_ACTION), "save");
                client._$define(
                  ROUTER_SLOT as never,
                  createRouter({
                    routes: defineRoutes([
                      { path: "/", component: () => "home", info: { _$karstRouteId: ROUTE_ID } },
                    ]),
                  }),
                );
              },
            },
            invocation: httpInvocation((url, init) => {
              requests.push({ url, init });
              const headers = {
                "x-server-function-format": "8",
                "x-karst-invocation-id": `inv:acting:${requests.length}`,
              };
              if (new Headers(init.headers).get("x-single-flight") === "true")
                return new Response(JSON.stringify({ value: { saved: true }, data: {} }), {
                  headers: { ...headers, "x-single-flight": "true" },
                });
              return new Promise<Response>((resolve) =>
                held.push(() => resolve(solidResponse({ saved: true }, headers))),
              );
            }),
            manifest: {
              serverIdentities: savedTable,
              ...(setup === "no" ? {} : { singleFlightPublication: PUBLICATION }),
            },
          },
          CHILD("n = 1;", "acting"),
        );
        let submissions: unknown[] = [];
        const router = {
          navigatorFactory: () => undefined,
          submissions: [
            () => submissions,
            (update: (current: unknown[]) => unknown[]) => {
              submissions = update(submissions);
            },
          ],
        };
        const flightHeaders = (request: HttpRequest) => {
          const headers = new Headers(request.init.headers);
          return [headers.get("x-single-flight"), headers.get(ACTIVE_QUERY_KEYS_HEADER)];
        };

        expect(previewInterpretedSuccessor(store, preview(0), { serverIdentities: carried })).toBe(
          true,
        );
        flush();
        expect(ports.host.innerHTML).toBe("<section><b>acting</b></section>");
        expect(liveServerIdentities()).toBe(carried);
        const sent = save!.apply({ r: router }, []);
        if (flight) {
          // The hooked setup sends single-flight as saved, with no coverage row: no optimism is
          // installed, so the added mapping predicts nothing until the save installs its setup.
          await expect(sent).resolves.toEqual({ saved: true });
          const [singleFlight, activeKeys] = flightHeaders(requests[0]!);
          expect(singleFlight).toBe("true");
          expect(decodeActiveQueryKeyRequest(activeKeys)).toMatchObject({
            ok: true,
            request: { leafRouteId: ROUTE_ID, keys: [] },
          });
        } else {
          // Sent directly: no flight data is asked for, and none is needed to settle.
          await vi.waitFor(() => expect(held).toHaveLength(1));
          expect(flightHeaders(requests[0]!)).toEqual([null, null]);
        }

        revertClientPreview(store);
        flush();
        expect(ports.host.innerHTML).toBe("<section><b>one</b></section>");
        expect(liveServerIdentities()).toBe(savedTable);
        if (flight) {
          expect(ports.reports).toEqual([]);
          return;
        }

        // The save installs the hooked setup at commit. The call accepted before it keeps its
        // direct path; the next one takes single-flight.
        const saved = await bootClientRevision.applyPatch(
          release(1, {
            ...named(two.id),
            serverIdentities: ACTING,
            singleFlightPublication: PUBLICATION,
          }),
          ports,
        );
        expect(saved.failed).toEqual([]);
        saved.commit();
        flush();
        expect(ports.host.innerHTML).toBe("<section><b>two</b></section>");
        held[0]!();
        await expect(sent).resolves.toEqual({ saved: true });
        await expect(save!.apply({ r: router }, [])).resolves.toEqual({ saved: true });
        expect(requests).toHaveLength(2);
        expect(flightHeaders(requests[1]!)[0]).toBe("true");
        expect(ports.reports).toEqual([]);
      },
    );
  });
});

describe("refreshClientEnvironment", () => {
  const APP = "app/main.tsx#App";
  const MAIN_PATH = "app/main.tsx";
  const MAIN = `import { createSignal } from "solid-js";
export default function App() {
  const [count, setCount] = createSignal(0);
  return <section><button onClick={() => setCount(count() + 1)}>{count()}</button><b>{import.meta.env.PUBLIC_LABEL}</b><em>saved</em></section>;
}
`;
  const PANEL_PATH = "karst-programs/demo/Main.tsx";
  const PANEL = `import { createSignal } from "solid-js";
export function Panel() {
  const [count, setCount] = createSignal(0);
  return <p><button onClick={() => setCount(count() + 1)}>{count()}</button><i>{import.meta.env.PUBLIC_LABEL}</i></p>;
}
`;
  const realm = globalThis as Record<symbol, unknown>;
  /** What the shell does: the page's public environment is a new frozen object. */
  const installEnvironment = (label: string): void => {
    Object.defineProperty(realm, PUBLIC_ENVIRONMENT_GLOBAL, {
      value: Object.freeze({ PUBLIC_LABEL: label }),
      configurable: true,
    });
  };
  afterEach(() => {
    delete realm[PUBLIC_ENVIRONMENT_GLOBAL];
  });

  // An application module whose value and whose function both read the object; a program
  // imports both.
  const LABEL_PATH = "app/label.ts";
  const LABEL = `export const LABEL = import.meta.env.PUBLIC_LABEL;
export function label() {
  return import.meta.env.PUBLIC_LABEL;
}
`;
  const LABELLED_MAIN = `import { LABEL, label } from "./label";
export default function App() {
  return <section><b>{LABEL}</b><em>{label()}</em></section>;
}
`;
  const LABELLED_PANEL = `import { createSignal } from "solid-js";
import { LABEL, label } from "../../app/label";
export function Panel() {
  const [count, setCount] = createSignal(0);
  return <p><button onClick={() => setCount(count() + 1)}>{count()}</button><i>{LABEL}</i><u>{label()}</u></p>;
}
`;
  const LABELLED = Object.freeze({ [MAIN_PATH]: LABELLED_MAIN, [LABEL_PATH]: LABEL });

  async function application(sources: Readonly<Record<string, string>>) {
    const project = await normalizeProjectModules(
      Object.entries(sources).map(([path, source]) => ({ path, source })),
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "session",
      walEpoch: "epoch",
      seq: 0,
      projectId: PROJECT_ID,
    });
    const prepared = prepareApplicationClient({
      project,
      defaults: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
      },
      ssr: false,
      entry: APP,
      transport: { declarations: [], fileRemaps: new Map(), authoredSiteRoster: roster } as never,
      installedLibraryIdOf: () => B3_A,
    });
    if (prepared === undefined) throw new Error("no NF record");
    return prepared;
  }

  /** Boot the all-interpreted application; `over` adds boot ports. */
  async function booted(
    over: Partial<ClientBootPorts> = {},
    sources: Readonly<Record<string, string>> = { [MAIN_PATH]: MAIN },
  ) {
    const prepared = await application(sources);
    const data = new Map<string, Uint8Array>([
      [prepared.id, prepared.recordBytes],
      ...prepared.recordParts,
      ...[...prepared.units.values()].map((row) => [row.id, row.bytes] as const),
    ]);
    const cold = { url: clientModuleUrl(B3_1), hash: B3_1 };
    const ports = makePorts(
      {
        [clientModuleUrl(B3_A)]: Object.freeze({ ...solidWeb, ...solid }),
        [cold.url]: { default: () => undefined },
      },
      { interpreted: { read: async (ref) => data.get(ref.hash)! }, ...over },
    );
    await bootClientRevision(
      sampleManifest({
        cold,
        entry: APP,
        interpreted: { record: { url: clientDataUrl(prepared.id), hash: prepared.id } },
      }),
      ports,
    );
    flush();
    return { ports, prepared };
  }

  /** Mount the program panel over the installed image. */
  async function panel(program = PANEL, app: Readonly<Record<string, string>> = {}) {
    const { bytes } = await programClientSuccessorFor({
      app,
      programPath: PANEL_PATH,
      program,
      libraryId: installedClientImage()!.libraryId,
      image: installedClientImage()!.releaseImageId,
    });
    const host = document.createElement("section");
    document.body.append(host);
    const failures: ClientInterpreterFailure[] = [];
    const mounted = await mountProgramClient(bytes, {
      image: installedClientImagePort,
      container: host,
      entryId: `client:${PANEL_PATH}#Panel`,
      onFailure: (failure) => {
        failures.push(failure);
      },
    });
    if (!mounted.ok) throw new Error(JSON.stringify(mounted.diagnostics));
    flush();
    return { host, failures, mount: mounted.mount };
  }

  const click = (host: Element): void => {
    host.querySelector("button")!.click();
    flush();
  };

  /** The application and the panel under `label`, each with its counter clicked once. */
  async function pageUnder(label: string) {
    installEnvironment(label);
    const { ports } = await booted();
    const program = await panel();
    click(ports.host);
    click(program.host);
    return { ports, program };
  }

  it("re-runs what reads import.meta.env in the application and a program mount, keeps the signals beside it, and shows what a fresh load shows", async () => {
    const { ports, program } = await pageUnder("one");
    expect(ports.host.innerHTML).toBe(
      "<section><button>1</button><b>one</b><em>saved</em></section>",
    );
    expect(program.host.innerHTML).toBe("<p><button>1</button><i>one</i></p>");

    installEnvironment("two");
    expect(refreshClientEnvironment()).toBe(true);
    flush();
    const warm = { application: ports.host.innerHTML, program: program.host.innerHTML };
    // The components re-ran under the new object; each counter signal kept its value.
    expect(warm).toEqual({
      application: "<section><button>1</button><b>two</b><em>saved</em></section>",
      program: "<p><button>1</button><i>two</i></p>",
    });
    // The signals are live, not copies: the next click counts on.
    click(ports.host);
    click(program.host);
    expect(ports.host.querySelector("button")!.textContent).toBe("2");
    expect(program.host.querySelector("button")!.textContent).toBe("2");
    expect(ports.reports).toEqual([]);
    expect(program.failures).toEqual([]);

    // Warm = cold: a fresh load under the new values, in the same state.
    program.mount.dispose();
    resetBootState();
    resetSingleInstanceForTests();
    clearSiteTables();
    flush();
    document.body.replaceChildren();
    const cold = await pageUnder("two");
    expect({
      application: cold.ports.host.innerHTML,
      program: cold.program.host.innerHTML,
    }).toEqual(warm);
  });

  it("ends an open preview first, telling its owner why", async () => {
    installEnvironment("one");
    const { ports, prepared } = await booted();
    const store = currentClient()._$clientStore!;
    const row = prepared.units.get(MAIN_PATH)!;
    const unit = decodeNfUnitV1(row.bytes, { verify: "issuer" });
    const find = (node: NormNode, path: readonly number[]): readonly number[] | undefined =>
      node.kind === "JsxText" && node.atoms[0] === "saved"
        ? path
        : node.children
            .map((child, at) => find(child, [...path, at]))
            .find((found) => found !== undefined);
    const heard: string[] = [];
    const candidate = previewLocalCandidateV1(store, {
      epoch: "draft",
      modulePath: MAIN_PATH,
      slot: {
        target: { kind: "text" as const },
        kind: "text" as const,
        moduleId: unit.unit.moduleId,
        unitId: row.id,
        path: find(unit.node, [])!,
      },
      value: { kind: "text", text: "draft" },
      onAbort: (reason) => heard.push(reason),
    });
    if (candidate.kind !== "installed") throw new Error(JSON.stringify(candidate));
    flush();
    expect(ports.host.innerHTML).toBe(
      "<section><button>0</button><b>one</b><em>draft</em></section>",
    );

    installEnvironment("two");
    expect(refreshClientEnvironment()).toBe(true);
    flush();
    // The saved record under the new object: the candidate is gone.
    expect(ports.host.innerHTML).toBe(
      "<section><button>0</button><b>two</b><em>saved</em></section>",
    );
    await Promise.resolve();
    expect(heard).toEqual(["environment"]);
    expect(ports.reports).toEqual([]);
  });

  it("updates no instance when one owner refuses: the application keeps the object it ran with", async () => {
    installEnvironment("one");
    const { ports } = await booted();
    click(ports.host);
    const closed: string[] = [];
    installedClientImagePort.onEnvironmentReplaced!(() => ({
      ok: false,
      commit: () => closed.push("commit"),
      abort: () => closed.push("abort"),
    }));

    installEnvironment("two");
    expect(refreshClientEnvironment()).toBe(false);
    flush();
    expect(closed).toEqual(["abort"]);
    expect(ports.host.innerHTML).toBe(
      "<section><button>1</button><b>one</b><em>saved</em></section>",
    );
  });

  it("a program mount re-reads the application value and function it imported, and shows what a fresh load shows", async () => {
    /** The labelled application and a panel importing its value and function, clicked once. */
    const labelledUnder = async (value: string) => {
      installEnvironment(value);
      const { ports } = await booted({}, LABELLED);
      const program = await panel(LABELLED_PANEL, LABELLED);
      click(program.host);
      return { ports, program };
    };
    const { ports, program } = await labelledUnder("one");
    expect(ports.host.innerHTML).toBe("<section><b>one</b><em>one</em></section>");
    expect(program.host.innerHTML).toBe("<p><button>1</button><i>one</i><u>one</u></p>");

    installEnvironment("two");
    expect(refreshClientEnvironment()).toBe(true);
    flush();
    const warm = { application: ports.host.innerHTML, program: program.host.innerHTML };
    // The program held the application's value and its function: both are re-read, and the
    // counter beside them kept its value.
    expect(warm).toEqual({
      application: "<section><b>two</b><em>two</em></section>",
      program: "<p><button>1</button><i>two</i><u>two</u></p>",
    });
    click(program.host);
    expect(program.host.querySelector("button")!.textContent).toBe("2");
    expect(ports.reports).toEqual([]);
    expect(program.failures).toEqual([]);

    // Warm = cold: a fresh load under the new values, in the same state.
    program.mount.dispose();
    resetBootState();
    resetSingleInstanceForTests();
    clearSiteTables();
    flush();
    document.body.replaceChildren();
    const cold = await labelledUnder("two");
    click(cold.program.host);
    expect(cold.program.host.innerHTML).toBe("<p><button>2</button><i>two</i><u>two</u></p>");
    expect(cold.ports.host.innerHTML).toBe(warm.application);
  });

  it("commits every instance when one commit throws, and answers that the page did not follow", async () => {
    installEnvironment("one");
    const { ports } = await booted();
    const closed: string[] = [];
    installedClientImagePort.onEnvironmentReplaced!(() => ({
      ok: true,
      commit: () => {
        closed.push("first");
        throw new Error("commit failed");
      },
      abort: () => closed.push("abort"),
    }));
    installedClientImagePort.onEnvironmentReplaced!(() => ({
      ok: true,
      commit: () => closed.push("second"),
      abort: () => closed.push("abort"),
    }));
    installEnvironment("two");
    // The thrower may be partly committed: the caller reloads.
    expect(refreshClientEnvironment()).toBe(false);
    flush();
    // No instance is left on the old object beside committed ones, and nothing aborts.
    expect(closed).toEqual(["first", "second"]);
    expect(ports.host.innerHTML).toBe(
      "<section><button>0</button><b>two</b><em>saved</em></section>",
    );
  });

  it("has nothing to do without an installed image", () => {
    installEnvironment("one");
    expect(refreshClientEnvironment()).toBe(true);
  });
});

describe("bootClientRevision admitted server-operation runtime ownership", () => {
  it("shares Solid reference identity while keeping direct and managed lifecycles separate", async () => {
    let invocation = 0;
    const transports: Array<"operation" | "query" | undefined> = [];
    const runtime = saveRuntime(
      referenceInvocation(async (input) => {
        transports.push(input.transport);
        const invocationId = `inv:reference:${++invocation}` as never;
        return {
          ok: true,
          invocationId,
          settlement: Promise.resolve({
            status: "succeeded",
            invocationId,
            result: input.args[0],
          }),
        } as never;
      }),
    );
    const direct = runtime.bind(ADMITTED_BINDING);
    const queryReference = runtime.bindQuery(ADMITTED_BINDING);
    const managed = runtime.bindManagedAction(MANAGED_ACTION_BINDING);
    const dispatches: Array<{ sequence: number; args: readonly unknown[] }> = [];
    const correlationTokens: string[] = [];
    const detachDispatch = runtime.installManagedDispatch((event) => {
      dispatches.push({ sequence: event.sequence, args: event.args });
      correlationTokens.push(event.correlationToken);
      expect(event.actionProjectionId).toBe(MANAGED_ACTION_BINDING.actionProjectionId);
      expect(Object.isFrozen(event)).toBe(true);
      expect(Object.isFrozen(event.args)).toBe(true);
    });
    const [directRef, queryRef, managedRef] = [
      direct,
      queryReference,
      managed,
    ] as unknown as readonly ServerFunction[];
    const selection = Object.freeze({
      actionId: MANAGED_ACTION_BINDING.actionProjectionId,
      instanceKey: Object.freeze({
        chain: Object.freeze(["native-router-action", MANAGED_ACTION_BINDING.actionProjectionId]),
      }),
      mode: "exact" as const,
    });

    expect([direct, queryReference, managed].every(isServerFunction)).toBe(true);
    // Solid's reference id is the source key; the release's reference id is resolved per call.
    expect([directRef!.id, queryRef!.id, managedRef!.id]).toEqual([
      ADMITTED_BINDING.callableKey,
      ADMITTED_BINDING.callableKey,
      ADMITTED_BINDING.callableKey,
    ]);
    expect([directRef!.url, queryRef!.url, managedRef!.url]).toEqual([
      `/_server/${encodeURIComponent(ADMITTED_BINDING.callableKey)}`,
      `/_server/${encodeURIComponent(ADMITTED_BINDING.callableKey)}`,
      `/_server/${encodeURIComponent(ADMITTED_BINDING.callableKey)}`,
    ]);
    expect(getServerFunctionMetadata(direct)?.method).toBeUndefined();
    expect(getServerFunctionMetadata(queryReference)?.method).toBe("GET");
    expect(getServerFunctionMetadata(managed)?.method).toBeUndefined();

    await expect(direct("direct")).resolves.toBe("direct");
    expect(runtime.managedActionLedger.all(selection)).toEqual([]);
    await expect(queryReference("query")).resolves.toBe("query");
    expect(runtime.managedActionLedger.all(selection)).toEqual([]);
    await expect(managed("managed")).resolves.toBe("managed");
    await Promise.all([managed("same"), managed("same")]);
    expect(dispatches).toEqual([
      { sequence: 1, args: ["managed"] },
      { sequence: 2, args: ["same"] },
      { sequence: 3, args: ["same"] },
    ]);
    expect(correlationTokens).toHaveLength(3);
    expect(new Set(correlationTokens).size).toBe(3);
    expect(correlationTokens.every((token) => /^[0-9a-f]{32}$/.test(token))).toBe(true);
    detachDispatch();
    expect(runtime.managedActionLedger.all(selection)).toHaveLength(3);
    expect(transports).toEqual(["operation", "query", "operation", "operation", "operation"]);
    runtime.retire();
  });

  it("rotates managed action server authority only with a committed transaction", async () => {
    const acceptedReferences: string[] = [];
    let invocation = 0;
    const runtime = saveRuntime(
      referenceInvocation(async (input) => {
        acceptedReferences.push(input.serverReferenceId);
        const invocationId = `inv:rotation:${++invocation}` as never;
        return {
          ok: true,
          invocationId,
          settlement: Promise.resolve({
            status: "succeeded",
            invocationId,
            result: input.serverReferenceId,
          }),
        } as never;
      }),
    );
    const predecessor = runtime.bindManagedAction(MANAGED_ACTION_BINDING);
    // A body edit leaves the binding unchanged; the successor release's table rotates the reference.
    const successorReferenceId = "ref:saveTodo.v2";
    const successorTable = saveIdentities(successorReferenceId);

    const aborted = runtime.beginManagedActionSuccessorBindings(successorTable);
    const restore = runtime.identities.replace(successorTable);
    const abortedSuccessor = aborted.bind(MANAGED_ACTION_BINDING);
    aborted.commit();
    aborted.abort();
    restore();
    await expect(predecessor()).resolves.toBe(SAVE_REFERENCE_ID);
    await expect(abortedSuccessor()).resolves.toBe(SAVE_REFERENCE_ID);

    const committed = runtime.beginManagedActionSuccessorBindings(successorTable);
    const successor = committed.bind(MANAGED_ACTION_BINDING);
    const acceptedPredecessor = predecessor();
    runtime.identities.replace(successorTable);
    committed.commit();
    await expect(acceptedPredecessor).resolves.toBe(SAVE_REFERENCE_ID);
    await expect(successor()).resolves.toBe(successorReferenceId);
    expect(acceptedReferences).toEqual([
      SAVE_REFERENCE_ID,
      SAVE_REFERENCE_ID,
      SAVE_REFERENCE_ID,
      successorReferenceId,
    ]);
    runtime.retire();
  });

  it("runs real Router imperative and form actions through the private settlement ledger", async () => {
    let sequence = 0;
    const installedBeforeSuccess: string[] = [];
    const settle: Array<() => void> = [];
    const runtime = saveRuntime(
      referenceInvocation(async (input) => {
        const invocationId = `inv:managed:${++sequence}` as never;
        let resolve!: () => void;
        const gate = new Promise<void>((done) => {
          resolve = done;
        });
        const result = input.args[0];
        settle.push(resolve);
        return {
          ok: true,
          invocationId,
          settlement: gate.then(() => ({
            status: "succeeded",
            invocationId,
            result,
          })),
        } as never;
      }),
      {
        settleSucceeded(input) {
          expect(
            input.ledger.settlementContext(input.submissionId, input.invocationId),
          ).toMatchObject({ actionId: MANAGED_ACTION_BINDING.actionProjectionId });
          installedBeforeSuccess.push(String(input.submissionId));
          return input.ledger.settleSucceeded(input.submissionId, input.invocationId, input.result);
        },
      },
    );
    const admitted = runtime.bindManagedAction(MANAGED_ACTION_BINDING);
    const managed = routerAction(admitted, "managed-save");
    let submissions: unknown[] = [];
    const router = {
      navigatorFactory: () => undefined,
      submissions: [
        () => submissions,
        (update: (current: unknown[]) => unknown[]) => {
          submissions = update(submissions);
        },
      ],
    };

    const imperative = managed.apply({ r: router }, ["imperative"]);
    const form = document.createElement("form");
    const submittedForm = managed.apply({ r: router, f: form }, ["form"]);

    const key = Object.freeze({
      chain: Object.freeze(["native-router-action", MANAGED_ACTION_BINDING.actionProjectionId]),
    });
    await Promise.resolve();
    const pending = runtime.managedActionLedger.all({
      actionId: MANAGED_ACTION_BINDING.actionProjectionId,
      instanceKey: key,
      mode: "exact",
    });
    expect(pending).toHaveLength(2);
    expect(pending.every((record) => record.status === "pending")).toBe(true);
    expect(new Set(pending.map((record) => record.invocationId)).size).toBe(2);

    settle[1]!();
    settle[0]!();
    await expect(imperative).resolves.toBe("imperative");
    await expect(submittedForm).resolves.toBe("form");
    const records = runtime.managedActionLedger.all({
      actionId: MANAGED_ACTION_BINDING.actionProjectionId,
      instanceKey: key,
      mode: "exact",
    });
    expect(records).toHaveLength(2);
    expect(records.map((record) => record.input)).toEqual([["imperative"], ["form"]]);
    expect(records.every((record) => record.status === "succeeded")).toBe(true);
    expect(installedBeforeSuccess).toEqual(records.map((record) => String(record.id)).reverse());
    expect(submissions).toHaveLength(2);

    runtime.retire();
    expect(
      runtime.managedActionLedger.all({
        actionId: MANAGED_ACTION_BINDING.actionProjectionId,
        instanceKey: key,
        mode: "exact",
      }),
    ).toEqual([]);
  });

  it("keeps managed Router bounds and cleanup in the canonical ledger", async () => {
    const key = Object.freeze({
      chain: Object.freeze(["native-router-action", MANAGED_ACTION_BINDING.actionProjectionId]),
    });
    const selection = {
      actionId: MANAGED_ACTION_BINDING.actionProjectionId,
      instanceKey: key,
      mode: "exact" as const,
    };
    const bounded = saveRuntime(referenceInvocation(() => new Promise(() => undefined)));
    const boundedAction = bounded.bindManagedAction(MANAGED_ACTION_BINDING);
    const boundedDispatches: number[] = [];
    bounded.installManagedDispatch((event) => boundedDispatches.push(event.sequence));
    const pending = Array.from({ length: 16 }, (_, index) =>
      boundedAction(index).catch(() => undefined),
    );
    await expect(boundedAction(17)).rejects.toMatchObject({
      code: "KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED",
    });
    expect(boundedDispatches).toEqual(Array.from({ length: 16 }, (_, index) => index + 1));
    const boundedRecords = bounded.managedActionLedger.all(selection);
    expect(boundedRecords).toHaveLength(17);
    expect(boundedRecords.filter((record) => record.status === "pending")).toHaveLength(16);
    expect(boundedRecords[16]).toMatchObject({ status: "failed" });
    bounded.retire();
    await Promise.all(pending);
    expect(bounded.managedActionLedger.all(selection)).toEqual([]);
  });

  it("cold-boots a real generated .ts server-operation import through the runtime binder", async () => {
    const { input, serverIdentities } = await generatedAdmittedInput("generated-cold");
    const emitted = await withRealmCompatibleTextEncoder(async () =>
      emitRevisionWithAuthority(input, await managedActionEcosystemBuilderFixture()),
    );
    const entry = generatedInitializer(
      new TextDecoder().decode(emitted.cold.bytes),
      Object.freeze({}),
      emitted.library.url,
    );
    const manifest = sampleManifest({
      imageId: IMG_V3,
      entry: input.entry,
      library: [{ url: emitted.library.url, hash: emitted.library.hash }],
      cold: { url: emitted.cold.url, hash: emitted.cold.hash },
      serverIdentities,
    });
    const ports = makePorts({
      [emitted.library.url]: {},
      [emitted.cold.url]: { default: entry },
    });

    await bootClientRevision(manifest, ports);

    expect(ports.reports).toEqual([]);
    expect(ports.host.textContent).toBe("generated-cold");
  }, 60_000);

  it("binds a program client roster to a real compiled cold module: a reassigned let and a re-export", async () => {
    const sources = [
      {
        path: "app/state.ts",
        source: `export let count = 1;\nexport function bump(): number { count = count + 1; return count; }\n`,
      },
      { path: "app/reexport.ts", source: `export { bump } from "./state";\n` },
      {
        path: "app/main.tsx",
        source:
          `import { count } from "./state";\nimport { bump } from "./reexport";\n` +
          `export function App() { void bump; return <span>app {count}</span>; }\n`,
      },
    ];
    const project = await normalizeProjectModules(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const input = clientInputForRevision({ routing: undefined, project, projectId: PROJECT_ID });
    const emitted = await withRealmCompatibleTextEncoder(async () =>
      emitRevisionWithAuthority(input, await managedActionEcosystemBuilderFixture()),
    );
    const entry = generatedInitializer(
      new TextDecoder().decode(emitted.cold.bytes),
      Object.freeze({}),
      emitted.library.url,
    );
    const manifest = sampleManifest({
      imageId: IMG_V3,
      entry: input.entry,
      library: [{ url: emitted.library.url, hash: emitted.library.hash }],
      cold: { url: emitted.cold.url, hash: emitted.cold.hash },
    });
    const ports = makePorts({
      [emitted.library.url]: solid,
      [emitted.cold.url]: { default: entry },
    });
    await bootClientRevision(manifest, ports);
    expect(ports.reports).toEqual([]);

    const { bytes, prepared } = await programClientSuccessorFor({
      app: Object.fromEntries(sources.map((file) => [file.path, file.source])),
      programPath: "karst-programs/demo/Main.tsx",
      program:
        `import { count } from "../../app/state";\nimport { bump } from "../../app/reexport";\n` +
        `export function Panel() { return <button onClick={() => bump()}>{count}</button>; }\n`,
      libraryId: emitted.library.hash,
      image: IMG_V3,
    });
    const bound = bindProgramClientSuccessor(bytes, { image: installedClientImagePort });
    if (!bound.ok) throw new Error(JSON.stringify(bound.diagnostics));
    const { externalBindings } = bound.binding;
    const slot = (localName: string) =>
      externalBindings.roster.find((row) => row.from.localName === localName)!;
    // The re-export resolves to its declaring module's binding in the real cold module.
    expect(
      prepared.record.externalTargets.find(
        (row) => row.slot === "external:karst-programs/demo/Main.tsx#bump",
      ),
    ).toMatchObject({
      targetModulePath: "app/state.ts",
      exportName: "bump",
    });
    const bump = externalBindings.resolve(slot("bump")) as () => number;
    expect(typeof bump).toBe("function");
    expect(externalBindings.resolve(slot("count"))).toBe(1);
    expect(bump()).toBe(2);
    // The reassigned `let` reads live through the compiler's module-scope record.
    expect(externalBindings.resolve(slot("count"))).toBe(2);
  }, 60_000);

  it("boots an emitted managed action through the private binder and real Router form/imperative paths", async () => {
    const { input, projection, serverIdentities } =
      await generatedManagedActionInput("generated-managed");
    const { emitted, deltas } = await withRealmCompatibleTextEncoder(async () => {
      const builder = await managedActionEcosystemBuilderFixture();
      const emitted = await emitRevisionWithAuthority(input, builder);
      return { emitted, deltas: await linkedDeltas(input, emitted) };
    });
    const coldCode = new TextDecoder().decode(emitted.cold.bytes);
    const deltaCode = new TextDecoder().decode(deltas.get("app/main.tsx#<module-scope>")!.bytes);
    for (const emittedCode of [coldCode, deltaCode]) {
      expect(
        namedImportSources(emittedCode, "_$createGeneratedSolidServerReference"),
        emittedCode
          .split("\n")
          .filter((line) => line.startsWith("import "))
          .join("\n"),
      ).toEqual([emitted.library.url]);
    }
    let managed: ReturnType<typeof routerAction> | undefined;
    let sourceReference: ((...args: readonly unknown[]) => Promise<unknown>) | undefined;
    const entry = generatedInitializer(
      coldCode,
      {
        action: (fn: (...args: readonly unknown[]) => Promise<unknown>, name?: string) => {
          sourceReference = fn;
          const projected = routerAction(fn as never, name);
          managed = projected;
          return projected;
        },
      },
      emitted.library.url,
    );
    const manifest = sampleManifest({
      imageId: IMG_V3,
      entry: input.entry,
      library: [{ url: emitted.library.url, hash: emitted.library.hash }],
      cold: { url: emitted.cold.url, hash: emitted.cold.hash },
      serverIdentities,
    });
    const acceptedReferences: string[] = [];
    let invocation = 0;
    const ports = makePorts(
      {
        [emitted.library.url]: {},
        [emitted.cold.url]: { default: entry },
      },
      {
        invocation: referenceInvocation(async (request) => {
          acceptedReferences.push(request.serverReferenceId);
          const invocationId = `inv:generated-managed:${++invocation}` as never;
          return {
            ok: true,
            invocationId,
            settlement: Promise.resolve({
              status: "succeeded",
              invocationId,
              result: request.args[0],
            }),
          } as never;
        }),
      },
    );

    await bootClientRevision(manifest, ports);
    expect(managed).toBeDefined();
    expect(isServerFunction(sourceReference)).toBe(true);
    // The Solid reference names the root's source key; the release table names its reference id.
    const rootKey = serverIdentities.callables.find(
      (row) => row.serverReferenceId === projection.roots[0]!.serverReferenceId,
    )!.callableKey;
    expect((sourceReference as unknown as { readonly id: string }).id).toBe(rootKey);
    expect(managed!.url).toBe(`/_server/${encodeURIComponent(rootKey)}`);
    let submissions: unknown[] = [];
    const router = {
      navigatorFactory: () => undefined,
      submissions: [
        () => submissions,
        (update: (current: unknown[]) => unknown[]) => {
          submissions = update(submissions);
        },
      ],
    };
    const imperative = managed!.apply({ r: router }, ["imperative"]);
    const form = managed!.apply({ r: router, f: document.createElement("form") }, ["form"]);

    await expect(imperative).resolves.toBe("imperative");
    await expect(form).resolves.toBe("form");
    expect(acceptedReferences).toEqual([
      projection.roots[0]!.serverReferenceId,
      projection.roots[0]!.serverReferenceId,
    ]);
    expect(submissions).toHaveLength(2);
    expect(ports.reports).toEqual([]);
  }, 60_000);

  // The module statement's action again inside the component: its own root and its own stub (#1134).
  it("boots a component-scope managed action bound to its own projection", async () => {
    const { input, projection, serverIdentities } = await generatedManagedActionInput(
      "component-managed",
      'const save = action(saveTodo, "save-todo"); ',
    );
    const { emitted, deltas } = await withRealmCompatibleTextEncoder(async () => {
      const builder = await managedActionEcosystemBuilderFixture();
      const emitted = await emitRevisionWithAuthority(input, builder);
      return { emitted, deltas: await linkedDeltas(input, emitted) };
    });
    const declared: Array<{
      readonly source: unknown;
      readonly action: ReturnType<typeof routerAction>;
    }> = [];
    const entry = generatedInitializer(
      new TextDecoder().decode(emitted.cold.bytes),
      {
        action: (fn: (...args: readonly unknown[]) => Promise<unknown>, name?: string) => {
          const projected = routerAction(fn as never, name);
          declared.push({ source: fn, action: projected });
          return projected;
        },
      },
      emitted.library.url,
    );
    const manifest = sampleManifest({
      imageId: IMG_V3,
      entry: input.entry,
      library: [{ url: emitted.library.url, hash: emitted.library.hash }],
      cold: { url: emitted.cold.url, hash: emitted.cold.hash },
      serverIdentities,
    });
    // Every binding the module hands the managed binder, with the reference it got back.
    const bound = new Map<string, { readonly binding: unknown; readonly reference: unknown }>();
    const accepted: Array<{
      readonly serverReferenceId: string;
      readonly correlationToken?: string;
    }> = [];
    let invocation = 0;
    const ports = makePorts(
      {
        [emitted.library.url]: {},
        [emitted.cold.url]: {
          default: (client: ClientModuleExecutionContext) =>
            entry(
              Object.create(client, {
                [MANAGED_ROUTER_ACTION_BINDER]: {
                  value: (binding: { readonly actionProjectionId: string }) => {
                    const reference = client[MANAGED_ROUTER_ACTION_BINDER](binding as never);
                    bound.set(binding.actionProjectionId, { binding, reference });
                    return reference;
                  },
                },
              }) as ClientModuleExecutionContext,
            ),
        },
      },
      {
        invocation: referenceInvocation(async (request) => {
          accepted.push({
            serverReferenceId: request.serverReferenceId,
            correlationToken: request.correlationToken,
          });
          const invocationId = `inv:component-managed:${++invocation}` as never;
          return {
            ok: true,
            invocationId,
            settlement: Promise.resolve({
              status: "succeeded",
              invocationId,
              result: request.args[0],
            }),
          } as never;
        }),
      },
    );

    await bootClientRevision(manifest, ports);
    expect(ports.reports).toEqual([]);
    expect(ports.host.textContent).toBe("component-managed");
    expect(projection.roots).toHaveLength(2);
    const componentRoot = projection.roots.find(
      (root) => root.declarationOccurrencePath.split(".").length > 2,
    )!;
    const moduleRoot = projection.roots.find((root) => root !== componentRoot)!;
    expect(bound.get(componentRoot.actionProjectionId)?.binding).toEqual({
      actionProjectionId: componentRoot.actionProjectionId,
      declarationSiteId: componentRoot.declarationId,
      callableKey: serverIdentities.callables.find(
        (row) => row.serverReferenceId === componentRoot.serverReferenceId,
      )!.callableKey,
    });
    expect(bound.get(moduleRoot.actionProjectionId)?.reference).not.toBe(
      bound.get(componentRoot.actionProjectionId)!.reference,
    );
    // A warm patch of the component alone carries that binding and no other action's.
    const deltaCode = new TextDecoder().decode(deltas.get("app/main.tsx#App")!.bytes);
    expect(deltaCode).toContain(
      `bind(${JSON.stringify(bound.get(componentRoot.actionProjectionId)!.binding)})`,
    );
    expect(deltaCode).not.toContain(moduleRoot.actionProjectionId);
    // The component ran: its `action(...)` names the stub whose target is its own root's binding.
    const targetOf = (source: unknown) => (source as { readonly _$target?: unknown })._$target;
    const [component, ...rest] = declared.filter(
      (row) => targetOf(row.source) === bound.get(componentRoot.actionProjectionId)!.reference,
    );
    expect(rest).toEqual([]);
    expect(component).toBeDefined();
    const submissions: unknown[] = [];
    const router = {
      navigatorFactory: () => undefined,
      submissions: [
        () => submissions,
        (update: (current: unknown[]) => unknown[]) => {
          submissions.splice(0, submissions.length, ...update(submissions));
        },
      ],
    };
    await expect(component!.action.apply({ r: router }, ["imperative"])).resolves.toBe(
      "imperative",
    );
    // Only the managed action path hands the transport a correlation token.
    expect(accepted).toEqual([
      {
        serverReferenceId: componentRoot.serverReferenceId,
        correlationToken: expect.any(String),
      },
    ]);
    expect(accepted[0]!.correlationToken).not.toBe("");
    expect(submissions).toHaveLength(1);
    expect(ports.reports).toEqual([]);
  }, 60_000);

  it("installs the manifest's single-flight publication with its server identities before managed action success", async () => {
    const routeId = "route:boot-root";
    const routerSlot = DEF;
    // A second Router, which only a moved publication names.
    const movedRouteId = "route:boot-moved";
    const movedRouterSlot = "app/main.tsx#MovedRouter";
    const actionProjectionId = "action:boot-save";
    const actionReferenceId = "ref:boot-save";
    const queryReferenceId = "ref:boot-todos";
    const queryId = "query:boot-todos";
    const queryVersion = "boot-todos.v1";
    const queryUseSiteId = "use:boot-todos";
    const routerKey = "boot.todos";
    const contract = Object.freeze({
      arguments: Object.freeze({ elements: Object.freeze([]) }),
      result: Object.freeze({
        kind: "array" as const,
        element: Object.freeze({ kind: "string" as const }),
      }),
    });
    // The manifest carries the source-derived publication and the roster; the module neither.
    const publication = Object.freeze({ revision: 2 as const, routerSlot });
    // Compiled code names the action and the query's source by callable key only.
    const actionKey = "key:boot-save";
    const queryKey = "key:boot-todos";
    const serverIdentities = Object.freeze({
      revision: 2 as const,
      optimisticMappings: Object.freeze([]),
      callables: Object.freeze([
        Object.freeze({ callableKey: actionKey, serverReferenceId: actionReferenceId }),
        Object.freeze({ callableKey: queryKey, serverReferenceId: queryReferenceId }),
      ]),
      actions: Object.freeze([
        Object.freeze({
          actionProjectionId,
          declarationSiteId: "decl:boot-save",
          serverReferenceId: actionReferenceId,
        }),
      ]),
      queries: Object.freeze([
        Object.freeze({
          queryId,
          queryVersion,
          sourceServerReferenceId: queryReferenceId,
          routerKey,
          declarationId: "decl:boot-todos",
        }),
      ]),
      routes: Object.freeze(
        [routeId, movedRouteId].map((leafRouteId) =>
          Object.freeze({
            leafRouteId,
            reads: Object.freeze([
              Object.freeze({
                queryUseSiteId,
                queryId,
                queryVersion,
                settlement: "active-key" as const,
              }),
            ]),
          }),
        ),
      ),
    });
    let managedAction: ReturnType<typeof routerAction> | undefined;
    let managedRead: (() => unknown) | undefined;
    let cacheKey = "";
    const coldModule = {
      default(client: ClientModuleExecutionContext): void {
        let querySource = (..._args: readonly unknown[]): Promise<unknown> =>
          Promise.reject(new Error("query source is not bound"));
        const publicQuery = routerQuery(
          (...args: readonly unknown[]) => querySource(...args),
          routerKey,
        );
        cacheKey = publicQuery.keyFor();
        querySource = client[NATIVE_ROUTER_QUERY_BINDER]({
          ownerSlot: DEF,
          querySiteId: queryUseSiteId,
          queryId,
          sourceCallableKey: queryKey,
          routerKey,
          ...contract,
        })(publicQuery);
        const [openRead] = client[MANAGED_QUERY_READ_BINDER]([
          {
            admission: { queryId, ...contract },
            options: {
              owner: DEF,
              occurrence: queryUseSiteId,
              delivery: {
                settlement: "active-key",
                activeLeafRouteIds: [routeId, movedRouteId],
              },
              target: { queryId },
            },
          },
        ]);
        const admittedAction = client[MANAGED_ROUTER_ACTION_BINDER]({
          actionProjectionId,
          declarationSiteId: "decl:boot-save",
          callableKey: actionKey,
        });
        managedAction = routerAction(admittedAction, "boot-save");
        const Router = createRouter({
          routes: defineRoutes([
            {
              path: "/",
              component: () => {
                managedRead ??= openRead() as () => unknown;
                return String(managedRead());
              },
              info: { _$karstRouteId: routeId },
            },
          ]),
        });
        client._$define(routerSlot as never, Router);
        client._$define(
          movedRouterSlot as never,
          createRouter({
            routes: defineRoutes([
              { path: "/", component: () => "moved", info: { _$karstRouteId: movedRouteId } },
            ]),
          }),
        );
      },
    };
    // Without the table the module's first bind refuses: boot refuses before the root mounts, and
    // the publication never installs.
    const bare = makePorts({
      [sampleManifest().library[0]!.url]: {},
      [sampleManifest().cold.url]: coldModule,
    });
    await bootClientRevision(sampleManifest({ singleFlightPublication: publication }), bare);
    // A delivery defect, never attributed to the authored code; a prepared reveal throws it coded
    // and reports it once.
    const missingIdentities = expect.objectContaining({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      fault: "system",
      message: expect.stringContaining("the release carries no server identities"),
      params: { kind: "shape", imageId: sampleManifest().imageId },
    });
    expect(bare.reports).toEqual([missingIdentities]);
    resetBootState();
    resetSingleInstanceForTests();
    resetErrorHalt();
    const barePrepared = makePorts({
      [sampleManifest().library[0]!.url]: {},
      [sampleManifest().cold.url]: coldModule,
    });
    const prepared = await bootClientRevision.prepareCold(
      sampleManifest({ singleFlightPublication: publication }),
      barePrepared,
    );
    expect(() => prepared.reveal()).toThrow(
      expect.objectContaining({ code: "KST_CLIENT_REVISION_DELIVERY_REFUSED", fault: "system" }),
    );
    expect(barePrepared.reports).toEqual([missingIdentities]);
    resetBootState();
    resetSingleInstanceForTests();
    resetErrorHalt();
    const manifest = sampleManifest({ serverIdentities, singleFlightPublication: publication });
    const requests: HttpRequest[] = [];
    let invocation = 0;
    let resolveInitial!: (response: Response) => void;
    const initialResponse = new Promise<Response>((resolve) => {
      resolveInitial = resolve;
    });
    const ports = makePorts(
      {
        [manifest.library[0]!.url]: {},
        [manifest.cold.url]: coldModule,
      },
      {
        invocation: httpInvocation(async (url, init) => {
          requests.push({ url, init });
          invocation += 1;
          if (init.method === "GET") {
            return initialResponse;
          }
          return new Response(
            JSON.stringify({
              value: Object.freeze({ saved: true }),
              data: Object.freeze({ [cacheKey]: Object.freeze(["committed"]) }),
            }),
            {
              headers: {
                "x-server-function-format": "8",
                "x-single-flight": "true",
                "x-karst-invocation-id": `inv:boot:${invocation}`,
              },
            },
          );
        }),
      },
    );

    await bootClientRevision(manifest, ports);
    expect(ports.reports).toEqual([]);
    expect(managedRead).toBeDefined();
    await vi.waitFor(() =>
      expect(requests.some((request) => request.init.method === "GET")).toBe(true),
    );
    expect(managedAction).toBeDefined();
    let submissions: unknown[] = [];
    const router = {
      navigatorFactory: () => undefined,
      submissions: [
        () => submissions,
        (update: (current: unknown[]) => unknown[]) => {
          submissions = update(submissions);
        },
      ],
    };

    await expect(managedAction!.apply({ r: router }, [])).resolves.toEqual({ saved: true });

    expect(managedRead?.()).toEqual(["committed"]);
    expect(requests.filter((request) => request.init.method === "POST")).toHaveLength(1);
    const actionRequest = requests.find((request) => request.init.method === "POST")!;
    expect(new Headers(actionRequest.init.headers).get("x-single-flight")).toBe("true");
    expect(
      decodeActiveQueryKeyRequest(
        new Headers(actionRequest.init.headers).get(ACTIVE_QUERY_KEYS_HEADER),
      ),
    ).toMatchObject({
      ok: true,
      request: {
        leafRouteId: routeId,
        keys: [{ queryUseSiteId, queryVersion, arguments: [] }],
      },
    });
    expect(submissions).toHaveLength(1);
    expect(ports.reports).toEqual([]);
    resolveInitial(
      new Response(JSON.stringify(["initial"]), {
        headers: {
          "x-server-function-format": "8",
          "x-karst-invocation-id": "inv:boot:initial",
        },
      }),
    );
    await Promise.resolve();

    // A patch installs its manifest's publication without importing its cold module: an equal
    // publication keeps the setup, a moved one installs anew. The action's request names the leaf
    // route of the Router the live setup reads.
    const successor = (
      imageId: ReleaseImageId,
      predecessorImageId: ReleaseImageId,
      singleFlightPublication: NativeSingleFlightPublicationPlan,
    ) =>
      admitCertifiedPatchManifest({
        ...manifest,
        imageId,
        cold: { url: clientModuleUrl(imageId), hash: imageId },
        predecessorImageId,
        deltas: [],
        removed: [],
        singleFlightPublication,
      });
    const moved = Object.freeze({ revision: 2 as const, routerSlot: movedRouterSlot });
    let predecessor = manifest.imageId;
    for (const [imageId, next, leafRouteId] of [
      [IMG_V4, publication, routeId],
      [IMG_V5, moved, movedRouteId],
    ] as const) {
      const handle = await bootClientRevision.applyPatch(
        successor(imageId, predecessor, next),
        ports,
      );
      expect(handle.failed).toEqual([]);
      handle.commit();
      predecessor = imageId;
      expect(ports.imports).not.toContain(clientModuleUrl(imageId));
      submissions = [];
      await expect(managedAction!.apply({ r: router }, [])).resolves.toEqual({ saved: true });
      const sent = requests.filter((request) => request.init.method === "POST").at(-1)!;
      expect(new Headers(sent.init.headers).get("x-single-flight")).toBe("true");
      expect(
        decodeActiveQueryKeyRequest(new Headers(sent.init.headers).get(ACTIVE_QUERY_KEYS_HEADER)),
      ).toMatchObject({ ok: true, request: { leafRouteId } });
    }
    expect(ports.reports).toEqual([]);
    routerQuery.delete(cacheKey);
  });

  it("binds generated query references to the library URL in cold and query deltas", async () => {
    const { input } = await generatedManagedQueryInput();
    const { emitted, deltas } = await withRealmCompatibleTextEncoder(async () => {
      const builder = await managedActionEcosystemBuilderFixture();
      const emitted = await emitRevisionWithAuthority(input, builder);
      return { emitted, deltas: await linkedDeltas(input, emitted) };
    });
    const queryDelta = deltas.get("app/main.tsx#<module-scope>");
    expect(queryDelta).toBeDefined();
    for (const emittedCode of [
      new TextDecoder().decode(emitted.cold.bytes),
      new TextDecoder().decode(queryDelta!.bytes),
    ]) {
      expect(
        namedImportSources(emittedCode, "_$createGeneratedSolidServerReference"),
        emittedCode
          .split("\n")
          .filter((line) => line.startsWith("import "))
          .join("\n"),
      ).toEqual([emitted.library.url]);
    }
  }, 60_000);

  it("refuses a missing or invalid invocation port before tearing down last-good", async () => {
    const m = sampleManifest({ serverIdentities: saveIdentities() });
    const good = makePorts({
      [m.library[0]!.url]: {},
      [m.cold.url]: { default: definingEntry("live") },
    });
    await bootClientRevision(m, good);
    expect(good.host.textContent).toBe("ok");

    const missing = makePorts(
      {
        [m.library[0]!.url]: {},
        [m.cold.url]: { default: definingEntry("next") },
      },
      { invocation: undefined as never },
    );
    await bootClientRevision(m, missing);
    expect(missing.reports).toContainEqual(
      expect.objectContaining({
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        repairId: "retry-after",
        params: { phase: "pre-accept" },
      }),
    );
    expect(missing.reports[0]?.params).not.toHaveProperty("reason");
    expect(good.host.textContent).toBe("ok");

    const bad = makePorts(
      {
        [m.library[0]!.url]: {},
        [m.cold.url]: { default: definingEntry("next") },
      },
      { invocation: { notAPort: true } as never },
    );
    await bootClientRevision(m, bad);
    expect(bad.reports).toContainEqual(
      expect.objectContaining({
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        repairId: "retry-after",
        params: { phase: "pre-accept" },
      }),
    );
    expect(good.host.textContent).toBe("ok");
  });

  it("sends one Solid server-function request and returns the typed result", async () => {
    const requests: HttpRequest[] = [];
    const captured: { invoke?: AdmittedServerOperation } = {};
    const m = sampleManifest({ serverIdentities: saveIdentities() });
    const ports = makePorts(
      {
        [m.library[0]!.url]: {},
        [m.cold.url]: { default: capturingEntry("ok", captured) },
      },
      {
        invocation: httpInvocation(async (url, init) => {
          requests.push({ url, init });
          return succeededResponse({ saved: true });
        }),
      },
    );
    await bootClientRevision(m, ports);
    const result = await captured.invoke!("alpha", { title: "one" });
    expect(result).toEqual({ saved: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      url: `/_server/data/${encodeURIComponent(SAVE_REFERENCE_ID)}`,
      init: {
        method: "POST",
        credentials: "same-origin",
        body: JSON.stringify(["alpha", { title: "one" }]),
      },
    });
    expect(requests[0]!.init.headers).toEqual({
      "x-server-function-instance": expect.stringMatching(/^server-function:\d+$/),
      "content-type": "application/json",
      "x-server-function-format": "8",
    });
  });

  it("treats caller identity-like objects as ordinary args without overriding the binding", async () => {
    const requests: HttpRequest[] = [];
    const captured: { invoke?: AdmittedServerOperation } = {};
    const m = sampleManifest({ serverIdentities: saveIdentities() });
    const ports = makePorts(
      {
        [m.library[0]!.url]: {},
        [m.cold.url]: { default: capturingEntry("ok", captured) },
      },
      {
        invocation: httpInvocation(async (url, init) => {
          requests.push({ url, init });
          return succeededResponse({ ok: true });
        }),
      },
    );
    await bootClientRevision(m, ports);
    await captured.invoke!({
      callableId: "forged",
      version: "forged.v9",
      programId: "program:forged",
      endpoint: "/_server",
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(`/_server/data/${encodeURIComponent(SAVE_REFERENCE_ID)}`);
    expect(requests[0]!.init.method).toBe("POST");
    expect(JSON.parse(requests[0]!.init.body as string)).toEqual([
      {
        callableId: "forged",
        version: "forged.v9",
        programId: "program:forged",
        endpoint: "/_server",
      },
    ]);
    expect(requests[0]!.init.headers).toEqual({
      "x-server-function-instance": expect.stringMatching(/^server-function:\d+$/),
      "content-type": "application/json",
      "x-server-function-format": "8",
    });
  });

  it("throws a typed user refusal from the port and stays outside Router submission semantics", async () => {
    const captured: { invoke?: AdmittedServerOperation } = {};
    const m = sampleManifest({ serverIdentities: saveIdentities() });
    const ports = makePorts(
      {
        [m.library[0]!.url]: {},
        [m.cold.url]: { default: capturingEntry("ok", captured) },
      },
      {
        invocation: httpInvocation(async () => refusedResponse("unknown-callable")),
      },
    );
    await bootClientRevision(m, ports);
    const pending = captured.invoke!("typed");
    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).rejects.toMatchObject({
      name: "ClientExecutionError",
      code: "KST_SERVER_OPERATION_INPUT_REFUSED",
      fault: "user",
      repairId: "correct-server-operation-input",
      params: { reason: "unknown-callable" },
    });
  });

  it("refuses a stale call with the registered KST_SERVER_TRANSPORT_UNAVAILABLE pre-accept refusal", async () => {
    const captured: { invoke?: AdmittedServerOperation } = {};
    const m = sampleManifest({ serverIdentities: saveIdentities() });
    const ports = makePorts(
      {
        [m.library[0]!.url]: {},
        [m.cold.url]: { default: capturingEntry("ok", captured) },
      },
      {
        invocation: httpInvocation(async () => succeededResponse({ from: "first" })),
      },
    );
    const booted = await bootClientRevision(m, ports);
    await expect(captured.invoke!("a")).resolves.toEqual({ from: "first" });
    booted.dispose?.();
    // The stale call rejects, never throws (BUGS #1551).
    const error: unknown = await captured.invoke!("a").then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ClientExecutionError);
    expect(error).toMatchObject(PRE_ACCEPT);
    expect((error as ClientExecutionError).params).not.toHaveProperty("reason");
  });

  it("lets an in-flight call finish on the captured old port after replacement", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstRequests: HttpRequest[] = [];
    const secondRequests: HttpRequest[] = [];
    const firstCaptured: { invoke?: AdmittedServerOperation } = {};
    const secondCaptured: { invoke?: AdmittedServerOperation } = {};
    const m = sampleManifest({ serverIdentities: saveIdentities() });
    const first = makePorts(
      {
        [m.library[0]!.url]: {},
        [m.cold.url]: { default: capturingEntry("one", firstCaptured) },
      },
      {
        invocation: httpInvocation(async (url, init) => {
          firstRequests.push({ url, init });
          await firstGate;
          return succeededResponse({ from: "first" });
        }),
      },
    );
    await bootClientRevision(m, first);
    const pending = firstCaptured.invoke!("a");
    await vi.waitFor(() => expect(firstRequests).toHaveLength(1));

    const second = makePorts(
      {
        [m.library[0]!.url]: {},
        [m.cold.url]: { default: capturingEntry("two", secondCaptured) },
      },
      {
        invocation: httpInvocation(async (url, init) => {
          secondRequests.push({ url, init });
          return succeededResponse({ from: "second" });
        }),
      },
    );
    await bootClientRevision(m, second);
    await expect(secondCaptured.invoke!("b")).resolves.toEqual({ from: "second" });
    expect(secondRequests).toHaveLength(1);
    await expect(firstCaptured.invoke!("after-replacement")).rejects.toThrow(ClientExecutionError);

    releaseFirst();
    await expect(pending).resolves.toEqual({ from: "first" });
    expect(firstRequests).toHaveLength(1);
  });

  it("separates replacement runtimes and retires the new runtime on a failed boot", async () => {
    const firstCaptured: { invoke?: AdmittedServerOperation } = {};
    const failedCaptured: { invoke?: AdmittedServerOperation } = {};
    const m = sampleManifest({ serverIdentities: saveIdentities() });
    const first = makePorts(
      {
        [m.library[0]!.url]: {},
        [m.cold.url]: { default: capturingEntry("one", firstCaptured) },
      },
      {
        invocation: httpInvocation(async () => succeededResponse({ from: "first" })),
      },
    );
    await bootClientRevision(m, first);
    await expect(firstCaptured.invoke!("a")).resolves.toEqual({ from: "first" });

    const failed = makePorts(
      {
        [m.library[0]!.url]: {},
        [m.cold.url]: {
          default: (client: ClientModuleExecutionContext) => {
            const operation = client[ADMITTED_SERVER_OPERATION_BINDER](ADMITTED_BINDING);
            failedCaptured.invoke = operation;
            throw new Error("entry-threw");
          },
        },
      },
      {
        invocation: httpInvocation(async () => succeededResponse({ from: "failed" })),
      },
    );
    await bootClientRevision(m, failed);
    expect(failed.reports.some((row) => row.params.kind === "evaluate")).toBe(true);
    await expect(failedCaptured.invoke!("x")).rejects.toThrow(ClientExecutionError);
    await expect(firstCaptured.invoke!("a")).resolves.toEqual({ from: "first" });
  });

  it("holds the live runtime across a reload-required successor", async () => {
    const captured: { invoke?: AdmittedServerOperation } = {};
    const v3 = sampleManifest({ serverIdentities: saveIdentities(), imageId: IMG_V3 });
    const v4 = sampleManifest({
      serverIdentities: saveIdentities(),
      imageId: IMG_V4,
      library: [{ url: clientModuleUrl(B3_C), hash: B3_C }],
      cold: { url: clientModuleUrl(B3_D), hash: B3_D },
    });
    const ports = makePorts(
      {
        [v3.library[0]!.url]: {},
        [v3.cold.url]: { default: capturingEntry("live", captured) },
        [v4.library[0]!.url]: {},
        [v4.cold.url]: { default: definingEntry("next") },
      },
      {
        invocation: httpInvocation(async () => succeededResponse({ from: "held" })),
      },
    );
    await bootClientRevision(v3, ports);
    await bootClientRevision(v4, ports);
    expect(ports.reports.some((row) => row.params.kind === "reload-required")).toBe(true);
    expect(ports.host.textContent).toBe("ok");
    await expect(captured.invoke!("a")).resolves.toEqual({ from: "held" });
  });

  it("classifies a changed-library patch before comparing a freshly composed invocation port", async () => {
    const captured: { invoke?: AdmittedServerOperation } = {};
    const v3 = sampleManifest({ serverIdentities: saveIdentities(), imageId: IMG_V3 });
    const v4 = admitCertifiedPatchManifest({
      ...sameLibraryPatch(v3, IMG_V4, B3_1),
      library: [{ url: clientModuleUrl(B3_C), hash: B3_C }],
    });
    const first = makePorts(
      {
        [v3.library[0]!.url]: {},
        [v3.cold.url]: { default: capturingEntry("last-good", captured) },
      },
      {
        invocation: httpInvocation(async () => succeededResponse({ from: "held" })),
      },
    );
    await bootClientRevision(v3, first);

    const successor = makePorts(
      {},
      {
        invocation: httpInvocation(async () => succeededResponse({ from: "other" })),
      },
    );
    successor.reloadState = reloadCarry();
    const handle = await bootClientRevision.applyPatch(v4, successor);

    expect(handle.failed).toContainEqual(
      expect.objectContaining({
        code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
        params: expect.objectContaining({ kind: "reload-required" }),
      }),
    );
    expect(handle.failed.some((row) => row.code === "KST_SERVER_TRANSPORT_UNAVAILABLE")).toBe(
      false,
    );
    await expect(captured.invoke!("a")).resolves.toEqual({ from: "held" });
  });

  it("does not expose the binder on currentClient or the base store", async () => {
    const captured: { client?: ClientModuleExecutionContext } = {};
    const m = sampleManifest({ serverIdentities: saveIdentities() });
    const ports = makePorts({
      [m.library[0]!.url]: {},
      [m.cold.url]: { default: capturingEntry("ok", captured) },
    });
    await bootClientRevision(m, ports);
    expect(Object.hasOwn(currentClient(), ADMITTED_SERVER_OPERATION_BINDER)).toBe(false);
    expect(ADMITTED_SERVER_OPERATION_BINDER in currentClient()).toBe(false);
    expect(Object.hasOwn(currentClient(), MANAGED_ROUTER_ACTION_BINDER)).toBe(false);
    expect(MANAGED_ROUTER_ACTION_BINDER in currentClient()).toBe(false);
    expect(typeof captured.client?.[ADMITTED_SERVER_OPERATION_BINDER]).toBe("function");
    expect(typeof captured.client?.[MANAGED_ROUTER_ACTION_BINDER]).toBe("function");
  });

  it("keeps the live runtime across a same-port patch prepare and abort", async () => {
    const captured: { invoke?: AdmittedServerOperation } = {};
    const v3 = sampleManifest({ serverIdentities: saveIdentities(), imageId: IMG_V3 });
    const v4 = sameLibraryPatch(v3, IMG_V4, B3_1);
    const ports = makePorts(
      {
        [v3.library[0]!.url]: {},
        [v3.cold.url]: { default: capturingEntry("last-good", captured) },
        [clientModuleUrl(B3_1)]: {
          default: (client: ClientModuleExecutionContext) => {
            expect(typeof client[ADMITTED_SERVER_OPERATION_BINDER]).toBe("function");
            expect(Object.hasOwn(currentClient(), ADMITTED_SERVER_OPERATION_BINDER)).toBe(false);
            client._$define(DEF, () => "successor");
          },
        },
      },
      {
        invocation: httpInvocation(async () => succeededResponse({ from: "held" })),
      },
    );
    await bootClientRevision(v3, ports);
    const handle = await bootClientRevision.applyPatch(v4, ports);
    expect(handle.failed).toEqual([]);
    handle.abort();
    flush();
    expect(ports.host.textContent).toBe("ok");
    await expect(captured.invoke!("a")).resolves.toEqual({ from: "held" });
  });

  it("rotates managed action authority on patch commit and restores it on abort", async () => {
    const captured: {
      predecessor?: AdmittedServerOperation;
      successor?: AdmittedServerOperation;
    } = {};
    // A body edit leaves the binding unchanged; the patch's table rotates the reference.
    const successorReferenceId = "ref:saveTodo.v2";
    const acceptedReferences: string[] = [];
    let invocation = 0;
    const v3 = sampleManifest({ serverIdentities: saveIdentities(), imageId: IMG_V3 });
    const v4 = admitCertifiedPatchManifest({
      ...sameLibraryPatch(v3, IMG_V4, B3_1),
      serverIdentities: saveIdentities(successorReferenceId),
    });
    const ports = makePorts(
      {
        [v3.library[0]!.url]: {},
        [v3.cold.url]: {
          default: (client: ClientModuleExecutionContext) => {
            captured.predecessor = client[MANAGED_ROUTER_ACTION_BINDER](MANAGED_ACTION_BINDING);
            definingEntry("last-good")(client);
          },
        },
        [clientModuleUrl(B3_1)]: {
          default: (client: ClientModuleExecutionContext) => {
            captured.successor = client[MANAGED_ROUTER_ACTION_BINDER](MANAGED_ACTION_BINDING);
            client._$define(DEF, () => "successor");
          },
        },
      },
      {
        invocation: referenceInvocation(async (request) => {
          acceptedReferences.push(request.serverReferenceId);
          const invocationId = `inv:patch-rotation:${++invocation}` as never;
          return {
            ok: true,
            invocationId,
            settlement: Promise.resolve({
              status: "succeeded",
              invocationId,
              result: request.serverReferenceId,
            }),
          } as never;
        }),
      },
    );

    await bootClientRevision(v3, ports);
    await expect(captured.predecessor!()).resolves.toBe(SAVE_REFERENCE_ID);

    const aborted = await bootClientRevision.applyPatch(v4, ports);
    expect(aborted.failed).toEqual([]);
    aborted.abort();
    await expect(captured.predecessor!()).resolves.toBe(SAVE_REFERENCE_ID);

    const committed = await bootClientRevision.applyPatch(v4, ports);
    expect(committed.failed).toEqual([]);
    committed.commit();
    await expect(captured.successor!()).resolves.toBe(successorReferenceId);
    expect(acceptedReferences).toEqual([
      SAVE_REFERENCE_ID,
      SAVE_REFERENCE_ID,
      successorReferenceId,
    ]);
  });

  it("an equal-image successor keeps the installed modules and swaps only the server identity table", async () => {
    // A server body edit leaves source-key stubs, and so the client image, unchanged: B names A's
    // image as both its own and its predecessor, with no deltas, and carries a new table.
    const captured: { operation?: AdmittedServerOperation; action?: AdmittedServerOperation } = {};
    const successorReferenceId = "ref:saveTodo.v2";
    const acceptedReferences: string[] = [];
    let invocation = 0;
    const a = sampleManifest({
      serverIdentities: saveIdentities(),
      imageId: IMG_V3,
      compilerExecutionId: IMG_V3,
    });
    const b = admitCertifiedPatchManifest({
      imageId: IMG_V3,
      projectId: a.projectId,
      library: a.library,
      cold: a.cold,
      entry: a.entry,
      ecosystemTouched: a.ecosystemTouched,
      predecessorImageId: IMG_V3,
      deltas: [],
      removed: [],
      serverIdentities: saveIdentities(successorReferenceId),
    });
    expect(b.compilerExecutionId).toBe(a.compilerExecutionId);
    let coldRuns = 0;
    const ports = makePorts(
      {
        [a.library[0]!.url]: {},
        [a.cold.url]: {
          default: (client: ClientModuleExecutionContext) => {
            coldRuns += 1;
            captured.operation = client[ADMITTED_SERVER_OPERATION_BINDER](ADMITTED_BINDING);
            captured.action = client[MANAGED_ROUTER_ACTION_BINDER](MANAGED_ACTION_BINDING);
            definingEntry("last-good")(client);
          },
        },
      },
      {
        invocation: referenceInvocation(async (request) => {
          acceptedReferences.push(request.serverReferenceId);
          const invocationId = `inv:equal-image:${++invocation}` as never;
          return {
            ok: true,
            invocationId,
            settlement: Promise.resolve({
              status: "succeeded",
              invocationId,
              result: request.serverReferenceId,
            }),
          } as never;
        }),
      },
    );

    await bootClientRevision(a, ports);
    await expect(captured.operation!()).resolves.toBe(SAVE_REFERENCE_ID);

    // Prepared, then aborted: A's table stays current.
    const aborted = await bootClientRevision.applyPatch(b, ports);
    expect(aborted.failed).toEqual([]);
    aborted.abort();
    await expect(captured.operation!()).resolves.toBe(SAVE_REFERENCE_ID);

    const committed = await bootClientRevision.applyPatch(b, ports);
    expect(committed.failed).toEqual([]);
    expect(committed.landed).toEqual([]);
    committed.commit();
    // No module re-ran and the image did not move; the stubs bound at A's boot send with B's table.
    expect(coldRuns).toBe(1);
    expect(livePatchLoaderIdentity()?.installedImageId).toBe(IMG_V3);
    expect(ports.reports).toEqual([]);
    await expect(captured.operation!()).resolves.toBe(successorReferenceId);
    await expect(captured.action!()).resolves.toBe(successorReferenceId);
    expect(acceptedReferences).toEqual([
      SAVE_REFERENCE_ID,
      SAVE_REFERENCE_ID,
      successorReferenceId,
      successorReferenceId,
    ]);
  });

  it("refuses a different invocation port on patch and leaves last-good", async () => {
    const captured: { invoke?: AdmittedServerOperation } = {};
    const v3 = sampleManifest({ serverIdentities: saveIdentities(), imageId: IMG_V3 });
    const v4 = sameLibraryPatch(v3, IMG_V4, B3_1);
    const livePort = httpInvocation(async () => succeededResponse({ from: "held" }));
    const ports = makePorts(
      {
        [v3.library[0]!.url]: {},
        [v3.cold.url]: { default: capturingEntry("last-good", captured) },
        [clientModuleUrl(B3_1)]: {
          default: (client: ClientExecutionContext) => {
            client._$define(DEF, () => "successor");
          },
        },
      },
      { invocation: livePort },
    );
    await bootClientRevision(v3, ports);
    const other = makePorts(
      {
        [v3.library[0]!.url]: {},
        [v3.cold.url]: { default: definingEntry("other") },
        [clientModuleUrl(B3_1)]: {
          default: (client: ClientExecutionContext) => {
            client._$define(DEF, () => "successor");
          },
        },
      },
      { invocation: httpInvocation(async () => succeededResponse({ from: "other" })) },
    );
    const handle = await bootClientRevision.applyPatch(v4, other);
    expect(handle.failed).toContainEqual(
      expect.objectContaining({
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        repairId: "retry-after",
        params: { phase: "pre-accept" },
      }),
    );
    expect(other.reports).toContainEqual(
      expect.objectContaining({
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        repairId: "retry-after",
        params: { phase: "pre-accept" },
      }),
    );
    handle.commit();
    flush();
    expect(ports.host.textContent).toBe("ok");
    expect(livePatchLoaderIdentity()).toBeUndefined();
    await expect(captured.invoke!("a")).resolves.toEqual({ from: "held" });
  });

  it("refuses applyPatch after a failed replacement for the held port and a different port", async () => {
    const heldCaptured: { invoke?: AdmittedServerOperation } = {};
    const v3 = sampleManifest({ serverIdentities: saveIdentities(), imageId: IMG_V3 });
    const failedRevision = sampleManifest({
      serverIdentities: saveIdentities(),
      imageId: IMG_V4,
      cold: { url: clientModuleUrl(B3_D), hash: B3_D },
    });
    const successor = sameLibraryPatch(v3, IMG_V5, B3_1);
    const heldPort = httpInvocation(async () => succeededResponse({ from: "held" }));
    const first = makePorts(
      {
        [v3.library[0]!.url]: {},
        [v3.cold.url]: { default: capturingEntry("last-good", heldCaptured) },
      },
      { invocation: heldPort },
    );
    await bootClientRevision(v3, first);
    await expect(heldCaptured.invoke!("a")).resolves.toEqual({ from: "held" });

    const failed = makePorts(
      {
        [v3.library[0]!.url]: {},
        [failedRevision.cold.url]: {
          default: (client: ClientModuleExecutionContext) => {
            expect(typeof client[ADMITTED_SERVER_OPERATION_BINDER]).toBe("function");
            throw new Error("entry-threw");
          },
        },
      },
      {
        invocation: httpInvocation(async () => succeededResponse({ from: "failed" })),
      },
    );
    await bootClientRevision(failedRevision, failed);
    expect(failed.reports.some((row) => row.params.kind === "evaluate")).toBe(true);
    await expect(heldCaptured.invoke!("a")).resolves.toEqual({ from: "held" });
    expect(livePatchLoaderIdentity()).toBeUndefined();

    const modules = {
      [v3.library[0]!.url]: {},
      [v3.cold.url]: { default: capturingEntry("cold-again", {}) },
      [clientModuleUrl(B3_1)]: {
        default: (client: ClientExecutionContext) => {
          client._$define(DEF, () => "successor");
        },
      },
    };
    const samePort = makePorts(modules, { invocation: heldPort });
    const sameHandle = await bootClientRevision.applyPatch(successor, samePort);
    expect(sameHandle.failed).not.toEqual([]);
    expect(sameHandle.failed).toContainEqual(
      expect.objectContaining({
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        repairId: "retry-after",
        params: { phase: "pre-accept" },
      }),
    );
    expect(sameHandle.landed).toEqual([]);
    expect(samePort.imports).toEqual([]);
    expect(livePatchLoaderIdentity()).toBeUndefined();
    sameHandle.commit();
    flush();
    await expect(heldCaptured.invoke!("a")).resolves.toEqual({ from: "held" });

    const otherPort = makePorts(modules, {
      invocation: httpInvocation(async () => succeededResponse({ from: "other" })),
    });
    const otherHandle = await bootClientRevision.applyPatch(successor, otherPort);
    expect(otherHandle.failed).not.toEqual([]);
    expect(otherHandle.failed).toContainEqual(
      expect.objectContaining({
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        repairId: "retry-after",
        params: { phase: "pre-accept" },
      }),
    );
    expect(otherHandle.landed).toEqual([]);
    expect(otherPort.imports).toEqual([]);
    expect(livePatchLoaderIdentity()).toBeUndefined();
    otherHandle.commit();
    flush();
    await expect(heldCaptured.invoke!("a")).resolves.toEqual({ from: "held" });
  });

  it("cold-boots an initial applyPatch when no runtime is held", async () => {
    const captured: { invoke?: AdmittedServerOperation } = {};
    const initial = admitCertifiedPatchManifest({
      ...patch(IMG_V3, IMG_V4, B3_A, B3_B),
      serverIdentities: saveIdentities(),
    });
    const ports = makePorts(
      {
        [initial.library[0]!.url]: {},
        [initial.cold.url]: { default: capturingEntry("cold", captured) },
      },
      {
        invocation: httpInvocation(async () => succeededResponse({ from: "cold" })),
      },
    );
    const handle = await bootClientRevision.applyPatch(initial, ports);
    expect(handle.failed).toEqual([]);
    expect(ports.host.textContent).toBe("ok");
    await expect(captured.invoke!("a")).resolves.toEqual({ from: "cold" });
  });

  it("does not allocate an AbortController per direct call", async () => {
    const captured: { invoke?: AdmittedServerOperation } = {};
    const m = sampleManifest({ serverIdentities: saveIdentities() });
    const ports = makePorts(
      {
        [m.library[0]!.url]: {},
        [m.cold.url]: { default: capturingEntry("ok", captured) },
      },
      {
        invocation: httpInvocation(async () => succeededResponse(1)),
      },
    );
    await bootClientRevision(m, ports);
    const ctor = vi.spyOn(globalThis, "AbortController");
    await captured.invoke!("x");
    expect(ctor).not.toHaveBeenCalled();
    ctor.mockRestore();
  });

  it("refuses an invalid runtime factory argument and invalid binding as KST_SERVER_TRANSPORT_UNAVAILABLE, not a user fault", () => {
    expect(() => createAdmittedServerOperationRuntime({} as never)).toThrow(ClientExecutionError);
    try {
      createAdmittedServerOperationRuntime(null as never);
    } catch (error) {
      expect(error).toMatchObject(PRE_ACCEPT);
      expect((error as ClientExecutionError).params).not.toHaveProperty("reason");
    }
    const runtime = saveRuntime(failClosedInvocation());
    expect(() => {
      runtime.bind({ callableId: "saveTodo" });
    }).toThrow(ClientExecutionError);
    try {
      runtime.bind({ callableId: "saveTodo" });
    } catch (error) {
      expect(error).toMatchObject(PRE_ACCEPT);
      expect((error as ClientExecutionError).fault).toBe("system");
    }
    runtime.retire();
  });

  it("snapshots the callable key once before accept", async () => {
    const seen: string[] = [];
    const runtime = saveRuntime(
      referenceInvocation(async (input) => {
        seen.push(input.serverReferenceId);
        return {
          ok: false,
          code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
          fault: "system",
          message: "pre-accept transport/session infrastructure refusal",
          repair: { id: "retry-after", params: { phase: "pre-accept" } },
        };
      }),
    );
    let referenceReads = 0;
    const operation = runtime.bind({
      get callableKey() {
        referenceReads += 1;
        return referenceReads === 1 ? ADMITTED_BINDING.callableKey : "key:forged";
      },
    });
    expect(referenceReads).toBe(1);
    await expect(operation()).rejects.toMatchObject(PRE_ACCEPT);
    expect(seen).toEqual([SAVE_REFERENCE_ID]);
    runtime.retire();
  });

  it("snapshots and freezes rest args before accept", async () => {
    const seen: unknown[] = [];
    const runtime = saveRuntime(
      referenceInvocation(async (input) => {
        seen.push(input.args);
        return {
          ok: false,
          code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
          fault: "system",
          message: "pre-accept transport/session infrastructure refusal",
          repair: { id: "retry-after", params: { phase: "pre-accept" } },
        };
      }),
    );
    const operation = runtime.bind(ADMITTED_BINDING);
    const source = ["keep"];
    const pending = operation(...source);
    source.push("mutated");
    await expect(pending).rejects.toMatchObject(PRE_ACCEPT);
    const args = seen[0] as readonly unknown[];
    expect(seen).toEqual([["keep"]]);
    expect(Object.isFrozen(args)).toBe(true);
    expect(args).not.toBe(source);
    runtime.retire();
  });

  it("maps a raw accept throw or rejection to KST_SERVER_TRANSPORT_UNAVAILABLE pre-accept without laundering typed refusals", async () => {
    const throwing = saveRuntime(
      referenceInvocation(async () => {
        throw new Error("host-transport-boom");
      }),
    );
    const throwingOperation = throwing.bind(ADMITTED_BINDING);
    await expect(throwingOperation()).rejects.toMatchObject(PRE_ACCEPT);
    await expect(throwingOperation()).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ClientExecutionError && !error.message.includes("host-transport-boom"),
    );
    throwing.retire();

    const rejecting = saveRuntime(
      referenceInvocation(() => Promise.reject(new Error("host-transport-boom"))),
    );
    await expect(rejecting.bind(ADMITTED_BINDING)()).rejects.toMatchObject(PRE_ACCEPT);
    rejecting.retire();

    const typed = saveRuntime(
      referenceInvocation(async () => ({
        ok: false,
        code: "KST_SERVER_OPERATION_INPUT_REFUSED",
        fault: "user",
        message: "server-operation invocation refused before acceptance: unknown-callable",
        repair: {
          id: "correct-server-operation-input",
          params: { reason: "unknown-callable" },
        },
      })),
    );
    await expect(typed.bind(ADMITTED_BINDING)()).rejects.toMatchObject({
      name: "ClientExecutionError",
      code: "KST_SERVER_OPERATION_INPUT_REFUSED",
      fault: "user",
      repairId: "correct-server-operation-input",
      params: { reason: "unknown-callable" },
    });
    typed.retire();

    const settled = saveRuntime(
      referenceInvocation(
        async () =>
          ({
            ok: true,
            invocationId: "inv:t3a:1",
            settlement: Promise.resolve({
              status: "failed",
              invocationId: "inv:t3a:1",
              fault: {
                code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
                fault: "system",
                message: "durable invocation system invariant",
                repair: {
                  id: "report-system-fault",
                  params: { phase: "settle" },
                },
              },
            }),
          }) as never,
      ),
    );
    await expect(settled.bind(ADMITTED_BINDING)()).rejects.toMatchObject({
      name: "ClientExecutionError",
      code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
      fault: "system",
      repairId: "report-system-fault",
      params: { phase: "settle" },
    });
    settled.retire();
  });

  it("uses the registered pre-accept error shape", () => {
    const error = admittedServerOperationPreAcceptError();
    expect(error).toMatchObject(PRE_ACCEPT);
    expect(error.params).not.toHaveProperty("reason");
  });

  it("keeps a prepared reveal halted after its deferred claim rejects with a terminal sentinel", async () => {
    // This control value exercises the prepared-handle boundary without halting the shared
    // scheduler. The final test below obtains the authentic private sentinel from a real cap.
    const terminal = new Error("test terminal halt");
    const authentic = isPermanentReactiveHalt;
    const predicate = vi
      .spyOn(instrument, "isPermanentReactiveHalt")
      .mockImplementation((error) => error === terminal || authentic(error));
    let rejectRoot!: (error: unknown) => void;
    const rootOutcome = new Promise<ClientHydrationRootOutcomeV1>((_resolve, reject) => {
      rejectRoot = reject;
    });
    void rootOutcome.catch(() => {});
    const session = vi.spyOn(hydrationSessions, "openHydrationSession").mockReturnValue({
      lower: (client) => client,
      hydrate: (mount) => mount({ renderId: "t" }),
      rootOutcome,
      outcome: new Promise(() => {}),
    });
    Reflect.set(globalThis, "_$HY", { r: {}, events: [], completed: new WeakSet() });
    let cleanupRuns = 0;
    const m = sampleManifest();
    const ports = makePorts(
      {
        [m.library[0]!.url]: {},
        [m.cold.url]: {
          default(client: ClientExecutionContext) {
            client._$define(DEF, () => {
              onCleanup(() => {
                cleanupRuns += 1;
              });
              return "prepared";
            });
          },
        },
      },
      { hydration: { renderId: "t", clientOnlySlots: [], derivedRegions: [] } },
    );
    try {
      const handle = await bootClientRevision.prepareCold(m, ports);
      handle.reveal();
      const rejected = handle.settleRootHydration!().catch((error) => error);
      // Let native hydration's timer finish before another simulated document starts.
      await new Promise((resolve) => setTimeout(resolve, 0));
      rejectRoot(terminal);
      expect(await rejected).toBe(terminal);
      handle.rollback();
      expect(cleanupRuns).toBe(0);
      let queuedRan = false;
      await expect(
        enqueueClientTask(async () => {
          queuedRan = true;
        }),
      ).rejects.toBe(terminal);
      expect(queuedRan).toBe(false);
      expect(ports.reports).toEqual([]);
    } finally {
      session.mockRestore();
      predicate.mockRestore();
    }
  });

  // LAST: the authentic cap halt leaves this file's Solid scheduler permanently halted.
  it("rethrows a deferred hydration cap breach without cleanup and fences subsequent queued work", async () => {
    const kernelJournal = await vi.importActual<JournalModule>(JOURNAL_MODULE);
    kernelJournal.installJournal({
      limits: {
        closedTransactions: 10_000,
        retainedBytes: 8 * 1024 * 1024,
        activeTransactionBytes: 4 * 1024 * 1024,
      },
      emit: () => undefined,
      canonicalInspection: {
        ownKeys(value, maximumKeys) {
          const keys = Reflect.ownKeys(value);
          return keys.length <= maximumKeys ? keys : kernelJournal.CANONICAL_BUDGET_EXCEEDED;
        },
        bigintToString(value, maximumCodeUnits) {
          const spelling = String(value);
          return spelling.length <= maximumCodeUnits
            ? spelling
            : kernelJournal.CANONICAL_BUDGET_EXCEEDED;
        },
      },
    });
    const setters: Array<(value: number) => number> = [];
    createRoot(() => {
      const values: Array<() => number> = [];
      for (let i = 0; i <= 100; i++) {
        const [value, setValue] = createSignal(0, { ownedWrite: true });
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

    let cleanupRuns = 0;
    let release!: () => void;
    const preload = new Promise<void>((resolve) => {
      release = resolve;
    });
    Reflect.set(globalThis, "_$HY", {
      r: { t_assets: { probe: "/admitted-lazy.js" } },
      events: [],
      completed: new WeakSet(),
      modules: {},
      loading: { probe: preload },
    });
    const m = sampleManifest();
    const ports = makePorts(
      {
        [m.library[0]!.url]: {},
        [m.cold.url]: {
          default(client: ClientExecutionContext) {
            client._$define(DEF, () => {
              onCleanup(() => {
                cleanupRuns += 1;
              });
              setters[0]!(1);
              return "unreachable";
            });
          },
        },
      },
      { hydration: { renderId: "t", clientOnlySlots: [], derivedRegions: [] } },
    );

    let terminal: unknown;
    const booted = bootClientRevision(m, ports).catch((error) => {
      terminal = error;
    });
    let queuedRan = false;
    const queued = enqueueClientTask(async () => {
      queuedRan = true;
    }).catch((error) => error);
    await vi.waitFor(() => expect(sharedConfig.hydrating).toBe(true));
    expect(cleanupRuns).toBe(0);
    release();
    await booted;

    expect(isPermanentReactiveHalt(terminal)).toBe(true);
    expect(await queued).toBe(terminal);
    await expect(
      enqueueClientTask(async () => {
        queuedRan = true;
      }),
    ).rejects.toBe(terminal);
    expect(queuedRan).toBe(false);
    expect(ports.reports).toEqual([]);
    expect(cleanupRuns).toBe(0);
    expect(lastBootSteps()).toEqual([
      "snapshot",
      "dispose",
      "flush",
      "installClientExecution",
      "import-library",
      "import-cold",
      "entry",
    ]);
  });
});
