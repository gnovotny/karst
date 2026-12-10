// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSignal, flush } from "solid-js";
import { resetErrorHalt } from "@solidjs/signals";
import { isPermanentReactiveHalt } from "solid-js/instrument";
import { throwPermanentReactiveHalt } from "../../../solid-kernel/signals/src/wiring/cap.js";
import { createInvocationTransportPort } from "@karst/client-runtime";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  ECOSYSTEM_LIBRARY_IDS_EXPORT,
  emptyRuntimeSignalPlanV1,
  type ClientExactReloadPort,
  type ClientExactReloadPreparation,
  type ClientRevisionBootDiagnostic,
  type PatchManifest,
  type ReleaseImageId,
  type ReloadScopeId,
  type RevisionManifest,
} from "@karst/atlas";

import {
  bootClientRevision,
  installedClientImage,
  livePatchLoaderIdentity,
  resetBootState,
  type ClientBootPorts,
} from "../../src/image/boot";
import { currentClient, type ClientModuleInitializer } from "../../src/image/install";
import { RELOAD_CONTINUITY_POLICY_ID } from "../../src/image/reload-carry";
import { clearSiteTables } from "../../src/image/sites";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";

const HEX_1 = "1".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_A = "a".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_B = "b".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_C = "c".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_D = "d".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_E = "e".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_F = "f".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_9 = "9".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const B3_1 = `b3:${HEX_1}`;
const B3_A = `b3:${HEX_A}`;
const B3_B = `b3:${HEX_B}`;
const B3_C = `b3:${HEX_C}`;
const B3_D = `b3:${HEX_D}`;
const B3_E = `b3:${HEX_E}`;
const B3_F = `b3:${HEX_F}`;
const B3_9 = `b3:${HEX_9}`;
const IMG_V1 = asReleaseImageId(B3_1);
const IMG_V2 = asReleaseImageId(`b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
const IMG_V3 = asReleaseImageId(`b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
const PROJECT_ID = `npr2_b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const DEF = "app/main.tsx#TaskList";
const RELOAD_SCOPE = "reload:todo" as ReloadScopeId;

type TransientCell = {
  get?: () => string;
  set?: (value: string) => void;
};

type TestPorts = ClientBootPorts & {
  readonly reports: Array<Parameters<ClientBootPorts["report"]>[0]>;
  readonly host: HTMLElement;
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

function sampleManifest(over: Partial<RevisionManifest> = {}): RevisionManifest {
  return {
    imageId: IMG_V1,
    projectId: PROJECT_ID,
    library: [{ url: clientModuleUrl(B3_A), hash: B3_A }],
    cold: { url: clientModuleUrl(B3_B), hash: B3_B },
    entry: DEF,
    ecosystemTouched: [],
    ...over,
  };
}

function libraryChangePatch(
  predecessor: RevisionManifest,
  over: Readonly<{
    imageId?: ReleaseImageId;
    library?: RevisionManifest["library"];
    libraryBinding?: RevisionManifest["libraryBinding"];
    cold?: RevisionManifest["cold"];
  }> = {},
): PatchManifest {
  const imageId = over.imageId ?? IMG_V2;
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: {
      sessionId: "session",
      walEpoch: "epoch",
      seq: 1,
      projectId: predecessor.projectId as `npr2_b3:${string}`,
    },
    acceptedRevisionId: `apr2_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    acceptedTransitionId: `apt3_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    correspondenceId: `pci1_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    rosterId: `b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  });
  return admitPatchManifest({
    imageId,
    compilerExecutionId: imageId,
    projectId: predecessor.projectId,
    library: over.library ?? [{ url: clientModuleUrl(B3_C), hash: B3_C }],
    ...(over.libraryBinding === undefined ? {} : { libraryBinding: over.libraryBinding }),
    cold: over.cold ?? { url: clientModuleUrl(B3_D), hash: B3_D },
    entry: DEF,
    ecosystemTouched: [],
    predecessorImageId: predecessor.imageId,
    deltas: [],
    removed: [],
    sourceTarget,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId,
      predecessorImageId: predecessor.imageId,
      bindings: [],
      renames: [],
      disposals: [],
    }),
    signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, predecessor.imageId),
  });
}

function failingSlotPatch(predecessor: RevisionManifest, imageId: ReleaseImageId): PatchManifest {
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: { sessionId: "session", walEpoch: "epoch", seq: 1, projectId: PROJECT_ID },
    acceptedRevisionId: `apr2_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    acceptedTransitionId: `apt3_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    correspondenceId: `pci1_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    rosterId: `b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  });
  return admitPatchManifest({
    imageId,
    compilerExecutionId: imageId,
    projectId: predecessor.projectId,
    library: predecessor.library,
    cold: predecessor.cold,
    entry: DEF,
    ecosystemTouched: [],
    predecessorImageId: predecessor.imageId,
    deltas: [{ slot: DEF, url: clientModuleUrl(B3_E), hash: B3_E }],
    removed: [],
    sourceTarget,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId,
      predecessorImageId: predecessor.imageId,
      bindings: [],
      renames: [],
      disposals: [],
    }),
    signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, predecessor.imageId),
  });
}

function deltaPatchPolicy(
  over: Readonly<{ abort?: () => void }> = {},
): NonNullable<ClientBootPorts["patchPolicy"]> {
  return {
    preparePatch: () =>
      Object.freeze({
        disposition: "delta" as const,
        costs: Object.freeze({
          exactSuccessor: Object.freeze({ moduleRecords: 1 }),
          deltas: Object.freeze({ moduleRecords: 1 }),
        }),
        commit() {
          /* reservation released by the loader */
        },
        abort:
          over.abort ??
          (() => {
            /* reservation released by the loader */
          }),
      }),
  };
}

function nativeEntry(label: string, cell: TransientCell): ClientModuleInitializer {
  return (client) => {
    function App() {
      const [get, set] = createSignal("initial");
      cell.get = get;
      cell.set = (value) => {
        set(value);
        flush();
      };
      return label;
    }
    client._$define(DEF, App);
  };
}

function throwingDefine(): ClientModuleInitializer {
  return (client) => {
    client._$define(DEF, () => {
      throw new Error("successor-body-boom");
    });
  };
}

function makePorts(
  modules: Record<string, unknown>,
  over: Partial<ClientBootPorts> = {},
): TestPorts {
  const reports: Array<Parameters<ClientBootPorts["report"]>[0]> = [];
  const host = document.createElement("div");
  document.body.appendChild(host);
  return {
    moduleBroker: Object.freeze({
      importServed: async (ref: Parameters<ClientBootPorts["moduleBroker"]["importServed"]>[0]) => {
        if (!(ref.url in modules)) throw new Error(`missing module ${ref.url}`);
        return modules[ref.url];
      },
      importAuthored: async () => {
        throw new Error("no authored dynamic import table in this harness");
      },
    }),
    mount: host,
    report: (diagnostic) => {
      reports.push(diagnostic);
    },
    invocation: failClosedInvocation(),
    get reports() {
      return reports;
    },
    host,
    ...over,
  };
}

function exactPreparation(
  intent: ClientExactReloadPreparation["intent"],
): ClientExactReloadPreparation {
  return Object.freeze({
    preparationId: "erp:1" as ClientExactReloadPreparation["preparationId"],
    intent,
    recordDigest: `b3:${HEX_9}` as ClientExactReloadPreparation["recordDigest"],
  });
}

function mockExactReload(over: Partial<ClientExactReloadPort> = {}): {
  readonly port: ClientExactReloadPort;
  readonly resolveExactReload: ReturnType<
    typeof vi.fn<ClientExactReloadPort["resolveExactReload"]>
  >;
  readonly prepareExactReload: ReturnType<
    typeof vi.fn<ClientExactReloadPort["prepareExactReload"]>
  >;
  readonly replaceDocument: ReturnType<typeof vi.fn<ClientExactReloadPort["replaceDocument"]>>;
} {
  const resolveExactReload = vi.fn<ClientExactReloadPort["resolveExactReload"]>(
    over.resolveExactReload ?? (async () => Object.freeze({ ok: true as const })),
  );
  const prepareExactReload = vi.fn<ClientExactReloadPort["prepareExactReload"]>(
    over.prepareExactReload ??
      (async (input) =>
        Object.freeze({
          ok: true as const,
          preparation: exactPreparation(input.intent),
        })),
  );
  const replaceDocument = vi.fn<ClientExactReloadPort["replaceDocument"]>(
    over.replaceDocument ??
      (() => {
        /* host replacement is observed by the mock */
      }),
  );
  const port: ClientExactReloadPort = {
    reloadScopeId: over.reloadScopeId ?? RELOAD_SCOPE,
    resolveExactReload,
    prepareExactReload,
    replaceDocument,
  };
  return {
    port,
    resolveExactReload,
    prepareExactReload,
    replaceDocument,
  };
}

function successorManifest(): RevisionManifest {
  return sampleManifest({
    imageId: IMG_V2,
    library: [{ url: clientModuleUrl(B3_C), hash: B3_C }],
    cold: { url: clientModuleUrl(B3_D), hash: B3_D },
  });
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

describe("native exact reload", () => {
  it("boot ports have no bare reload member", () => {
    type HasReload = "reload" extends keyof ClientBootPorts ? true : false;
    const hasReload: HasReload = false;
    expect(hasReload).toBe(false);
    expect(makePorts({})).not.toHaveProperty("reload");
  });

  it("invokes the exact port with admitted successor identity and lineage, not a transient signal", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = successorManifest();
    const exact = mockExactReload();
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
        [v2.library[0]!.url]: {},
        [v2.cold.url]: { default: nativeEntry("v2", cell) },
      },
      { exactReload: exact.port },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    expect(cell.get!()).toBe("typed");
    expect(ports.host.textContent).toBe("v1");

    await bootClientRevision(v2, ports);

    const intent = Object.freeze({
      reloadScopeId: RELOAD_SCOPE,
      predecessorImageId: IMG_V1,
      successorImageId: IMG_V2,
    });
    expect(exact.resolveExactReload).toHaveBeenCalledWith(intent);
    expect(exact.prepareExactReload).toHaveBeenCalledWith({
      intent,
      capsule: expect.objectContaining({
        projectId: RELOAD_SCOPE,
        predecessorImageId: IMG_V1,
        continuityPolicyId: RELOAD_CONTINUITY_POLICY_ID,
        lineage: expect.objectContaining({
          installedImageId: IMG_V1,
          failedSuccessorId: null,
          lastObservedImageId: IMG_V1,
        }),
      }),
    });
    expect(exact.prepareExactReload.mock.calls[0]?.[0]?.capsule).not.toHaveProperty("cells");
    expect(exact.prepareExactReload.mock.calls[0]?.[0]?.capsule).not.toHaveProperty("cellRoster");
    expect(exact.replaceDocument).toHaveBeenCalledOnce();
    expect(cell.get!()).toBe("typed");
    expect(ports.host.textContent).toBe("v1");
    expect(ports.reports.some((row) => row.params.kind === "reload-required")).toBe(true);
  });

  it("leaves current activation truthful when the exact port is absent and does not bare-reload", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = successorManifest();
    const ports = makePorts({
      [v1.library[0]!.url]: {},
      [v1.cold.url]: { default: nativeEntry("v1", cell) },
      [v2.library[0]!.url]: {},
      [v2.cold.url]: { default: nativeEntry("v2", cell) },
    });

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    await bootClientRevision(v2, ports);

    expect(ports.host.textContent).toBe("v1");
    expect(cell.get!()).toBe("typed");
    expect(
      ports.reports.some(
        (row) =>
          row.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED" &&
          row.params.kind === "reload-required" &&
          row.params.imageId === IMG_V2,
      ),
    ).toBe(true);
  });

  it("leaves current activation truthful when the exact port fails and does not bare-reload", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = successorManifest();
    const diagnostic: ClientRevisionBootDiagnostic = Object.freeze({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      fault: "system",
      message: "exact successor could not be resolved",
      params: Object.freeze({
        kind: "fetch",
        fault: "client",
        imageId: IMG_V2,
      }),
      repairId: "report-system-fault",
    });
    const exact = mockExactReload({
      resolveExactReload: vi.fn(async () =>
        Object.freeze({
          ok: false as const,
          diagnostic,
        }),
      ),
    });
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
        [v2.library[0]!.url]: {},
        [v2.cold.url]: { default: nativeEntry("v2", cell) },
      },
      { exactReload: exact.port },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    await bootClientRevision(v2, ports);

    expect(exact.resolveExactReload).toHaveBeenCalledWith({
      reloadScopeId: RELOAD_SCOPE,
      predecessorImageId: IMG_V1,
      successorImageId: IMG_V2,
    });
    expect(exact.prepareExactReload).not.toHaveBeenCalled();
    expect(exact.replaceDocument).not.toHaveBeenCalled();
    expect(ports.host.textContent).toBe("v1");
    expect(cell.get!()).toBe("typed");
    expect(ports.reports).toContainEqual(diagnostic);
  });

  it("fail-closes a library-hash patch without calling bare reload when the exact port is absent", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = libraryChangePatch(v1);
    const ports = makePorts({
      [v1.library[0]!.url]: {},
      [v1.cold.url]: { default: nativeEntry("v1", cell) },
    });

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    const handle = await bootClientRevision.applyPatch(v2, ports);

    expect(handle.failed).toContainEqual(
      expect.objectContaining({
        code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
        params: expect.objectContaining({ kind: "reload-required", imageId: IMG_V2 }),
      }),
    );
    expect(ports.host.textContent).toBe("v1");
    expect(cell.get!()).toBe("typed");
  });

  it("installs another library link of the same partition in place and reloads for another partition", async () => {
    const cell: TransientCell = {};
    const base = { url: clientModuleUrl(B3_A), hash: B3_A };
    const link = (hash: string) => ({ url: clientModuleUrl(hash), hash });
    const linkNamespace = (specifier: string) => ({
      [ECOSYSTEM_LIBRARY_IDS_EXPORT]: { [specifier]: B3_F },
    });
    const partition = B3_9 as `b3:${string}`;
    const v1 = sampleManifest({ library: [base, link(B3_C)], libraryBinding: { partition } });
    const exact = mockExactReload();
    const imported: string[] = [];
    const ports = makePorts(
      {
        [base.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
        [link(B3_C).url]: linkNamespace("added"),
        [link(B3_E).url]: linkNamespace("other"),
        [clientModuleUrl(B3_D)]: { default: nativeEntry("v2", cell) },
      },
      { exactReload: exact.port },
    );
    const importServed = ports.moduleBroker.importServed;
    const tracked: TestPorts = {
      ...ports,
      moduleBroker: Object.freeze({
        ...ports.moduleBroker,
        importServed: (
          ref: Parameters<typeof importServed>[0],
          attribution: Parameters<typeof importServed>[1],
        ) => {
          imported.push(ref.url);
          return importServed(ref, attribution);
        },
      }),
    };

    await bootClientRevision(v1, tracked);
    cell.set!("typed");
    // Another roster of the same partition: its link loads beside the first, no reload.
    const v2 = libraryChangePatch(v1, {
      library: [base, link(B3_E)],
      libraryBinding: { partition },
    });
    const handle = await bootClientRevision.applyPatch(v2, tracked);
    expect(handle.failed).toEqual([]);
    handle.commit();
    expect(exact.replaceDocument).not.toHaveBeenCalled();
    expect(imported).toContain(link(B3_E).url);
    expect(installedClientImage()?.ecosystem?.libraryIds).toEqual({ other: B3_F });
    expect(cell.get!()).toBe("typed");
    // Another partition would hold a second instance of loaded modules: exact reload.
    const v3 = libraryChangePatch(v2, {
      imageId: IMG_V3,
      library: [base, link(B3_C)],
      libraryBinding: { partition: B3_D as `b3:${string}` },
    });
    await bootClientRevision.applyPatch(v3, tracked);
    await vi.waitFor(() => {
      expect(exact.replaceDocument).toHaveBeenCalledOnce();
    });
  });

  it("adds a link and a first extension in place, reloads for a second extension, and never loads an unreachable patch's link", async () => {
    const cell: TransientCell = {};
    const base = { url: clientModuleUrl(B3_A), hash: B3_A };
    const link = (hash: string) => ({ url: clientModuleUrl(hash), hash });
    const partition = B3_9 as `b3:${string}`;
    const v1 = sampleManifest();
    const exact = mockExactReload();
    const imported: string[] = [];
    const ports = makePorts(
      {
        [base.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
        [link(B3_C).url]: { [ECOSYSTEM_LIBRARY_IDS_EXPORT]: { added: B3_F } },
        [link(B3_E).url]: { [ECOSYSTEM_LIBRARY_IDS_EXPORT]: { other: B3_F } },
        [clientModuleUrl(B3_D)]: { default: nativeEntry("v2", cell) },
      },
      { exactReload: exact.port },
    );
    const importServed = ports.moduleBroker.importServed;
    const tracked: TestPorts = {
      ...ports,
      moduleBroker: Object.freeze({
        ...ports.moduleBroker,
        importServed: (
          ref: Parameters<typeof importServed>[0],
          attribution: Parameters<typeof importServed>[1],
        ) => {
          imported.push(ref.url);
          return importServed(ref, attribution);
        },
      }),
    };

    await bootClientRevision(v1, tracked);
    // A link, with the partition's first extension, after a boot that loaded only the base.
    const v2 = libraryChangePatch(v1, {
      library: [base, link(B3_C)],
      libraryBinding: { partition, extension: B3_B as `b3:${string}` },
    });
    const installed = await bootClientRevision.applyPatch(v2, tracked);
    expect(installed.failed).toEqual([]);
    installed.commit();
    expect(installedClientImage()?.ecosystem?.libraryIds).toEqual({ added: B3_F });
    // A patch for an image this document never installed reloads the document; its link never loads.
    const unreachable = libraryChangePatch(
      { ...v1, imageId: IMG_V3 },
      {
        imageId: asReleaseImageId(`b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`),
        library: [base, link(B3_E)],
        libraryBinding: { partition },
      },
    );
    await bootClientRevision.applyPatch(unreachable, tracked);
    expect(imported).not.toContain(link(B3_E).url);
    expect(exact.replaceDocument).toHaveBeenCalledOnce();
    // Another extension of the same partition would be a second instance of the first's modules.
    const v3 = libraryChangePatch(v2, {
      imageId: IMG_V3,
      library: [base, link(B3_E)],
      libraryBinding: { partition, extension: B3_D as `b3:${string}` },
    });
    await bootClientRevision.applyPatch(v3, tracked);
    await vi.waitFor(() => {
      expect(exact.replaceDocument).toHaveBeenCalledTimes(2);
    });
    expect(imported).not.toContain(link(B3_E).url);
  });

  it("routes a library-hash patch through the exact port and does not call bare reload", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = libraryChangePatch(v1);
    const exact = mockExactReload();
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
      },
      { exactReload: exact.port },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    await bootClientRevision.applyPatch(v2, ports);
    await vi.waitFor(() => {
      expect(exact.replaceDocument).toHaveBeenCalledOnce();
    });

    expect(exact.resolveExactReload).toHaveBeenCalledWith({
      reloadScopeId: RELOAD_SCOPE,
      predecessorImageId: IMG_V1,
      successorImageId: IMG_V2,
    });
    expect(exact.prepareExactReload).toHaveBeenCalledWith(
      expect.objectContaining({
        capsule: expect.objectContaining({
          predecessorImageId: IMG_V1,
          lineage: expect.objectContaining({ installedImageId: IMG_V1 }),
        }),
      }),
    );
    expect(cell.get!()).toBe("typed");
    expect(ports.host.textContent).toBe("v1");
  });

  it("leaves last-good mounted when prepareExactReload refuses", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = successorManifest();
    const diagnostic: ClientRevisionBootDiagnostic = Object.freeze({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      fault: "system",
      message: "exact successor could not be prepared",
      params: Object.freeze({
        kind: "fetch",
        fault: "client",
        imageId: IMG_V2,
      }),
      repairId: "report-system-fault",
    });
    const exact = mockExactReload({
      prepareExactReload: async () =>
        Object.freeze({
          ok: false as const,
          diagnostic,
        }),
    });
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
        [v2.library[0]!.url]: {},
        [v2.cold.url]: { default: nativeEntry("v2", cell) },
      },
      { exactReload: exact.port },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    await bootClientRevision(v2, ports);

    expect(exact.prepareExactReload).toHaveBeenCalledOnce();
    expect(exact.replaceDocument).not.toHaveBeenCalled();
    expect(ports.host.textContent).toBe("v1");
    expect(cell.get!()).toBe("typed");
    expect(ports.reports).toContainEqual(diagnostic);
  });

  it("leaves last-good mounted when resolveExactReload throws", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = successorManifest();
    const exact = mockExactReload({
      resolveExactReload: async () => {
        throw new Error("resolve exploded");
      },
    });
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
        [v2.library[0]!.url]: {},
        [v2.cold.url]: { default: nativeEntry("v2", cell) },
      },
      { exactReload: exact.port },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    await bootClientRevision(v2, ports);

    expect(exact.prepareExactReload).not.toHaveBeenCalled();
    expect(exact.replaceDocument).not.toHaveBeenCalled();
    expect(ports.host.textContent).toBe("v1");
    expect(cell.get!()).toBe("typed");
    expect(
      ports.reports.some(
        (row) =>
          row.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED" &&
          row.message === "resolve exploded" &&
          row.params.imageId === IMG_V2,
      ),
    ).toBe(true);
  });

  it("leaves last-good mounted when prepareExactReload throws", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = successorManifest();
    const exact = mockExactReload({
      prepareExactReload: async () => {
        throw new Error("prepare exploded");
      },
    });
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
        [v2.library[0]!.url]: {},
        [v2.cold.url]: { default: nativeEntry("v2", cell) },
      },
      { exactReload: exact.port },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    await bootClientRevision(v2, ports);

    expect(exact.replaceDocument).not.toHaveBeenCalled();
    expect(ports.host.textContent).toBe("v1");
    expect(cell.get!()).toBe("typed");
    expect(
      ports.reports.some(
        (row) =>
          row.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED" &&
          row.message === "prepare exploded" &&
          row.params.imageId === IMG_V2,
      ),
    ).toBe(true);
  });

  it("refuses a mismatched preparation intent and does not replace the document", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = successorManifest();
    const exact = mockExactReload({
      prepareExactReload: async (input) =>
        Object.freeze({
          ok: true as const,
          preparation: exactPreparation({
            ...input.intent,
            successorImageId: IMG_V3,
          }),
        }),
    });
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
        [v2.library[0]!.url]: {},
        [v2.cold.url]: { default: nativeEntry("v2", cell) },
      },
      { exactReload: exact.port },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    await bootClientRevision(v2, ports);

    expect(exact.replaceDocument).not.toHaveBeenCalled();
    expect(ports.host.textContent).toBe("v1");
    expect(cell.get!()).toBe("typed");
    expect(
      ports.reports.some(
        (row) =>
          row.code === "KST_RELOAD_STATE_REFUSED" &&
          row.fault === "system" &&
          row.repairId === "report-system-fault" &&
          row.params.reason === "preparation-mismatch",
      ),
    ).toBe(true);
    expect(
      ports.reports.some(
        (row) => row.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED" && row.params.kind === "fetch",
      ),
    ).toBe(false);
  });

  it("leaves last-good mounted when replaceDocument throws", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = successorManifest();
    const exact = mockExactReload({
      replaceDocument: () => {
        throw new Error("replace exploded");
      },
    });
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
        [v2.library[0]!.url]: {},
        [v2.cold.url]: { default: nativeEntry("v2", cell) },
      },
      { exactReload: exact.port },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    await bootClientRevision(v2, ports);

    expect(exact.replaceDocument).toHaveBeenCalledOnce();
    expect(ports.host.textContent).toBe("v1");
    expect(cell.get!()).toBe("typed");
    expect(
      ports.reports.filter(
        (row) =>
          row.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED" &&
          row.message === "replace exploded" &&
          row.params.imageId === IMG_V2,
      ),
    ).toHaveLength(1);
  });

  it("aborts patch policy once when replaceDocument throws and retains last-good", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = libraryChangePatch(v1);
    const policyAbort = vi.fn();
    const exact = mockExactReload({
      replaceDocument: () => {
        throw new Error("replace exploded");
      },
    });
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
      },
      {
        exactReload: exact.port,
        patchPolicy: deltaPatchPolicy({ abort: policyAbort }),
      },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    const handle = await bootClientRevision.applyPatch(v2, ports);

    expect(policyAbort).toHaveBeenCalledOnce();
    expect(exact.replaceDocument).toHaveBeenCalledOnce();
    expect(handle.replacementRequested).not.toBe(true);
    expect(handle.failed).toHaveLength(1);
    expect(handle.failed[0]).toMatchObject({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      params: expect.objectContaining({ kind: "fetch", imageId: IMG_V2 }),
    });
    expect(ports.host.textContent).toBe("v1");
    expect(cell.get!()).toBe("typed");
    expect(livePatchLoaderIdentity()?.installedImageId).toBe(IMG_V1);
    expect(livePatchLoaderIdentity()?.failedSuccessorId).toBeNull();
  });

  it("propagates a permanent reactive halt from replaceDocument without a second abort", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = libraryChangePatch(v1);
    const policyAbort = vi.fn();
    const exact = mockExactReload({
      replaceDocument: () => {
        throwPermanentReactiveHalt();
      },
    });
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
      },
      {
        exactReload: exact.port,
        patchPolicy: deltaPatchPolicy({ abort: policyAbort }),
      },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    let terminal: unknown;
    try {
      await bootClientRevision.applyPatch(v2, ports);
    } catch (error) {
      terminal = error;
    }

    expect(isPermanentReactiveHalt(terminal)).toBe(true);
    expect(policyAbort).toHaveBeenCalledOnce();
    expect(exact.replaceDocument).toHaveBeenCalledOnce();
    expect(ports.host.textContent).toBe("v1");
    expect(cell.get!()).toBe("typed");
    expect(livePatchLoaderIdentity()?.installedImageId).toBe(IMG_V1);
  });

  it("refuses a mismatched patch preparation intent and keeps last-good", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = libraryChangePatch(v1);
    const policyAbort = vi.fn();
    const exact = mockExactReload({
      prepareExactReload: async (input) =>
        Object.freeze({
          ok: true as const,
          preparation: exactPreparation({
            ...input.intent,
            reloadScopeId: "reload:other" as ReloadScopeId,
          }),
        }),
    });
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
      },
      {
        exactReload: exact.port,
        patchPolicy: deltaPatchPolicy({ abort: policyAbort }),
      },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    const handle = await bootClientRevision.applyPatch(v2, ports);

    expect(exact.replaceDocument).not.toHaveBeenCalled();
    expect(handle.replacementRequested).not.toBe(true);
    expect(policyAbort).toHaveBeenCalledOnce();
    expect(ports.host.textContent).toBe("v1");
    expect(cell.get!()).toBe("typed");
    expect(livePatchLoaderIdentity()?.installedImageId).toBe(IMG_V1);
    expect(handle.failed).toHaveLength(1);
    expect(handle.failed).toContainEqual(
      expect.objectContaining({
        code: "KST_RELOAD_STATE_REFUSED",
        fault: "system",
        repairId: "report-system-fault",
        params: expect.objectContaining({
          reason: "preparation-mismatch",
        }),
      }),
    );
    expect(
      handle.failed.some(
        (row) => row.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED" && row.params.kind === "fetch",
      ),
    ).toBe(false);
  });

  it("stamps exact replacement predecessor and lineage from the failed successor", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const failed = failingSlotPatch(v1, IMG_V2);
    const v3 = libraryChangePatch(failed, {
      imageId: IMG_V3,
      library: [{ url: clientModuleUrl(B3_C), hash: B3_C }],
      cold: { url: clientModuleUrl(B3_D), hash: B3_D },
    });
    expect(v3.predecessorImageId).toBe(IMG_V2);
    const exact = mockExactReload();
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
        [clientModuleUrl(B3_E)]: { default: throwingDefine() },
      },
      {
        exactReload: exact.port,
        patchPolicy: deltaPatchPolicy(),
      },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    const failedHandle = await bootClientRevision.applyPatch(failed, ports);
    expect(failedHandle.failed).toEqual([]);
    try {
      failedHandle.commit();
    } catch {
      /* reveal of the successor body failed */
    }
    expect(livePatchLoaderIdentity()?.failedSuccessorId).toBe(IMG_V2);
    expect(ports.host.textContent).toBe("v1");

    await bootClientRevision.applyPatch(v3, ports);

    const intent = Object.freeze({
      reloadScopeId: RELOAD_SCOPE,
      predecessorImageId: IMG_V2,
      successorImageId: IMG_V3,
    });
    expect(exact.resolveExactReload).toHaveBeenCalledWith(intent);
    expect(exact.prepareExactReload).toHaveBeenCalledWith(
      expect.objectContaining({
        intent,
        capsule: expect.objectContaining({
          predecessorImageId: IMG_V2,
          lineage: expect.objectContaining({
            installedImageId: IMG_V1,
            failedSuccessorId: IMG_V2,
            lastObservedImageId: IMG_V2,
          }),
        }),
      }),
    );
    expect(exact.replaceDocument).toHaveBeenCalledOnce();
    expect(ports.host.textContent).toBe("v1");
  });

  it("requests a reload for a patch whose predecessor this page missed, though its projectId moved", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    // The page never ran IMG_V2 (a failed activation or a skipped feed event). The next release
    // names it as predecessor, and its projectId moved with the accept, as every served one does.
    const next = libraryChangePatch(
      {
        ...v1,
        imageId: IMG_V2,
        projectId: `npr2_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      },
      { imageId: IMG_V3, library: v1.library, cold: v1.cold },
    );
    const exact = mockExactReload();
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
      },
      { exactReload: exact.port, patchPolicy: deltaPatchPolicy() },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    await bootClientRevision.applyPatch(next, ports);

    // The port sees a predecessor other than the successor's and replaces the document plainly.
    expect(exact.resolveExactReload).toHaveBeenCalledWith({
      reloadScopeId: RELOAD_SCOPE,
      predecessorImageId: IMG_V1,
      successorImageId: IMG_V3,
    });
    expect(exact.replaceDocument).toHaveBeenCalledOnce();
    expect(ports.host.textContent).toBe("v1");
    expect(cell.get!()).toBe("typed");
  });

  it("does not coalesce already-queued library-hash successors onto a later image id", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = libraryChangePatch(v1);
    const v3 = libraryChangePatch(v1, {
      imageId: IMG_V3,
      library: [{ url: clientModuleUrl(B3_E), hash: B3_E }],
      cold: { url: clientModuleUrl(B3_F), hash: B3_F },
    });
    const exact = mockExactReload();
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
      },
      { exactReload: exact.port },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    const second = bootClientRevision.applyPatch(v2, ports);
    const third = bootClientRevision.applyPatch(v3, ports);
    await Promise.all([second, third]);

    expect(exact.resolveExactReload.mock.calls.map((call) => call[0]?.successorImageId)).toEqual([
      IMG_V2,
      IMG_V3,
    ]);
    expect(
      exact.prepareExactReload.mock.calls.map((call) => call[0]?.intent.successorImageId),
    ).toEqual([IMG_V2, IMG_V3]);
    expect(exact.replaceDocument).toHaveBeenCalledTimes(2);
    expect(ports.host.textContent).toBe("v1");
    expect(cell.get!()).toBe("typed");
  });

  it("a later successor document initializes native state independently of preserved last-good", async () => {
    const cell: TransientCell = {};
    const v1 = sampleManifest();
    const v2 = successorManifest();
    const exact = mockExactReload();
    const ports = makePorts(
      {
        [v1.library[0]!.url]: {},
        [v1.cold.url]: { default: nativeEntry("v1", cell) },
        [v2.library[0]!.url]: {},
        [v2.cold.url]: { default: nativeEntry("v2", cell) },
      },
      { exactReload: exact.port },
    );

    await bootClientRevision(v1, ports);
    cell.set!("typed");
    await bootClientRevision(v2, ports);
    expect(exact.replaceDocument).toHaveBeenCalledOnce();
    expect(cell.get!()).toBe("typed");
    expect(ports.host.textContent).toBe("v1");

    resetBootState();
    const successorCell: TransientCell = {};
    const successorPorts = makePorts({
      [v2.library[0]!.url]: {},
      [v2.cold.url]: { default: nativeEntry("v2", successorCell) },
    });
    await bootClientRevision(v2, successorPorts);
    expect(successorPorts.host.textContent).toBe("v2");
    expect(successorCell.get!()).toBe("initial");
  });
});
