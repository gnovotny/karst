// @vitest-environment jsdom
import { createUiRevisionDataFixture } from "./fixtures/ui-revision-data";
import { describe, expect, it, vi } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  admitUiPlanV1,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  decodeNativeSolidDataOperations,
  emptyRuntimeSignalPlanV1,
  encodeNativeSolidDataOperations,
  nativeServerIdentitiesV1,
  nativeServerReferenceIdOf,
  nativeSolidDataOperationsEntryDigestV1,
  uiPlanImageDigestV1,
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  uiRouteLevelFrameIdV1,
  type RuntimeSignalPlanV1,
  nativeSolidDataOperationsPiecesV1,
  clientDataUrl,
} from "@karst/atlas";
import {
  createBundledProjectReleaseInstaller,
  ProjectUiDocumentShapeRefusal,
} from "../src/project-browser-runtime-adapter";
import type { ProjectBrowserTransport } from "../src/project-browser-transport";
import type { ProjectBrowserReleaseV1 } from "../src/project-browser-protocol";
import type { ProjectReleaseAdoption } from "../src/project-browser-client";

const revisionData = createUiRevisionDataFixture();
const enc = new TextEncoder();
const hash = (text: string) => hashCanonicalId("b3:", enc.encode(text)) as `b3:${string}`;
const serverA = asReleaseImageId(hash("host manifest A with tenant and ABI"));
const serverB = asReleaseImageId(hash("host manifest B with tenant and ABI"));
const clientA = asReleaseImageId(hash("published client cold A"));
const clientB = asReleaseImageId(hash("published client cold B"));
const projectId = `npr2_b3:${"1".repeat(32)}` as const;
const library = hash("library module");
const initializer = hash("island initializer");
const libraryRef = { url: clientModuleUrl(library), hash: library };
const initializerRef = { url: clientModuleUrl(initializer), hash: initializer };
const nativeBytes = encodeNativeSolidDataOperations({
  revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  serverReferences: [],
  queries: [],
  actions: [],
  reads: [],
  activeView: [],
  exports: [],
  // Two levels: a pathless root layout (outlet) with one server leaf, the smallest levelled chain.
  router: {
    rootRouteId: "root",
    routes: [
      { routeId: "root", pathContract: "/", children: ["leaf"], preloadQueryUseSiteIds: [] },
      { routeId: "leaf", pathContract: "/leaf", children: [], preloadQueryUseSiteIds: [] },
    ],
  },
  routes: [
    { routeId: "root", pathContract: "/" },
    { routeId: "leaf", pathContract: "/leaf", parentRouteId: "root" },
  ],
});
/**
 * The same router after a server body edit: one operation whose reference id names its body
 * version, so each release's server identity table differs while island code does not.
 */
function nativeWithSave(version: string): Uint8Array {
  const callableVersion = `save@${version}`;
  return encodeNativeSolidDataOperations({
    ...decodeNativeSolidDataOperations(nativeBytes),
    serverReferences: [
      {
        serverReferenceId: nativeServerReferenceIdOf({
          callableId: "save",
          callableVersion,
          transport: "operation",
          activationId: "activation",
        }),
        transport: "operation",
        callableId: "save",
        declarationId: "save-decl",
        callableVersion,
        modulePath: "src/data.ts",
        exportName: "save",
      },
    ],
  });
}
const styleBytes = enc.encode("body { color: black }");
const stylesheet = {
  path: "/__karst/stylesheet/input/image-binding",
  digest: hashCanonicalId("b3:", styleBytes),
  bytes: styleBytes.byteLength,
  mediaType: "text/css" as const,
};

/** Records work-counter spans (call counts) and counts while a case runs. */
function observeWork() {
  const spans = new Map<string, number>();
  const counts = new Map<string, number>();
  const host = globalThis as { __karstWorkSinkV1?: unknown };
  host.__karstWorkSinkV1 = {
    count(name: string, amount: number) {
      counts.set(name, (counts.get(name) ?? 0) + amount);
    },
    span(name: string) {
      spans.set(name, (spans.get(name) ?? 0) + 1);
    },
    mark() {},
  };
  return {
    spans,
    counts,
    stop() {
      delete host.__karstWorkSinkV1;
    },
  };
}

const rootSite = () => ({ container: { kind: "module", modulePath: "src/App.tsx" }, siteId: "s0" });

/** One island slot in a server root; its address hashes only the declaration slot and site id. */
function islandSlot(channel: "string" | "number") {
  const at = (siteId: string) => ({
    container: { kind: "module", modulePath: "src/App.tsx" },
    siteId,
  });
  return {
    sites: [
      {
        site: at("s1"),
        placement: "server",
        initial: "ssr",
        server: {
          entryKey: "uiModules/root.js",
          exportName: "default",
          declarationSlot: "src/App.tsx#Root",
        },
        client: null,
        errorOwner: null,
        recovery: "authored-error",
        queryUseSiteIds: [],
        reasons: [],
      },
      {
        site: at("s2"),
        placement: "client",
        initial: "client-only",
        server: null,
        client: {
          entryKey: `assets/${initializerRef.url.slice(1)}`,
          exportName: "default",
          declarationSlot: "src/Counter.tsx#Counter",
        },
        errorOwner: null,
        recovery: "authored-error",
        queryUseSiteIds: [],
        reasons: [],
      },
    ],
    slots: [
      {
        site: at("s3"),
        parent: at("s1"),
        component: at("s2"),
        occurrence: {
          entryKey: "uiModules/root.js",
          declarationSlot: "src/App.tsx#Root",
          siteId: "s3",
          kind: "site",
        },
        inputs: [{ name: "count", channel }],
        key: "single",
      },
    ],
  };
}

function published(
  seq: 0 | 1,
  levelled = false,
  slotChannel?: "string" | "number",
  runtimeTracking?: false,
  /** A server body edit: B keeps A's client image, and the release carries `native`. */
  serverEdit?: Readonly<{ native: Uint8Array }>,
) {
  const native = serverEdit?.native ?? nativeBytes;
  const imageId = seq === 0 || serverEdit !== undefined ? clientA : clientB;
  const predecessorImageId = seq === 0 ? null : clientA;
  const selectedProjectId = seq === 0 ? projectId : (`npr2_b3:${"9".repeat(32)}` as const);
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: { sessionId: "s", walEpoch: "e", seq, projectId: selectedProjectId },
    acceptedRevisionId: `apr2_b3:${(seq === 0 ? "2" : "3").repeat(32)}`,
    acceptedTransitionId: `apt3_b3:${(seq === 0 ? "4" : "5").repeat(32)}`,
    rosterId: hash(`roster ${seq}`),
    ...(seq === 0 ? {} : { correspondenceId: `pci1_b3:${"6".repeat(32)}` as const }),
  });
  const plan = admitUiPlanV1({
    revision: 1,
    sourceRosterId: sourceTarget.rosterId,
    compilerInputId: hash(`compiler ${seq}`),
    nativeDataDigest: nativeSolidDataOperationsEntryDigestV1(native),
    browserEntryKey: `assets/${initializerRef.url.slice(1)}`,
    entry: {
      server: {
        entryKey: "uiModules/root.js",
        exportName: "default",
        declarationSlot: "src/App.tsx#default",
      },
      client: null,
    },
    modules: [
      { entryKey: "uiModules/root.js", digest: hash(`server module ${seq}`), side: "server" },
      { entryKey: `assets/${libraryRef.url.slice(1)}`, digest: library, side: "client" },
      { entryKey: `assets/${initializerRef.url.slice(1)}`, digest: initializer, side: "client" },
    ],
    ...(levelled
      ? {
          // An outlet root and one server leaf, a chain `uiLevelledRouteChainV1` selects as levelled.
          sites: [
            {
              site: rootSite(),
              placement: "server",
              initial: "ssr",
              server: {
                entryKey: "uiModules/root.js",
                exportName: "default",
                declarationSlot: "src/App.tsx#Root",
              },
              client: null,
              errorOwner: null,
              recovery: "authored-error",
              queryUseSiteIds: [],
              reasons: [],
            },
          ],
          routeIds: ["leaf", "root"],
          routes: [
            {
              routeId: "leaf",
              component: rootSite(),
              render: "server",
              params: [],
              search: false,
              slots: [],
              regions: [],
            },
            {
              routeId: "root",
              component: null,
              render: "outlet",
              params: [],
              search: false,
              slots: [],
              regions: [],
            },
          ],
        }
      : { sites: [], routeIds: [] }),
    slots: [],
    ...(slotChannel === undefined ? {} : islandSlot(slotChannel)),
    regions: [],
    queryUseSiteIds: [],
    renderAuthority: "permissive-node-managed-reads",
    retention: "ineligible",
  });
  const applicationPlan = currentClientApplicationPlanV1({
    revision: 1,
    sourceTarget,
    imageId,
    predecessorImageId,
    bindings: [],
    renames: [],
    disposals: [],
  });
  const signalPlan = emptyRuntimeSignalPlanV1(sourceTarget, imageId, predecessorImageId);
  const versionId = hash(`version ${seq}`);
  const revisionBytes = revisionData.encode(
    {
      revision: 6,
      versionId,
      projectId: selectedProjectId,
      entry: "src/App.tsx#default",
      cold: null,
      predecessorImageId,
      deltas: [],
      removed: [],
      library: [libraryRef],
      ecosystemTouched: [],
      sortedRequestedSpecifiers: [],
      ecosystemCandidateDigest: null,
      authoredImportTables: [],
      projectNamespaces: [],
      style: { path: stylesheet.path, styleId: hash("style id") },
      sourceOnly: { database: false, docker: false, schema: false, server: true, zero: false },
      sourceTarget,
      applicationPlan,
      signalPlan,
      uiPlan: plan,
      uiPlanDigest: uiPlanImageDigestV1(plan),
      ...(runtimeTracking === undefined ? {} : { runtimeTracking }),
    },
    native,
  );
  const release: ProjectBrowserReleaseV1 = {
    projectId: selectedProjectId,
    versionId,
    publicationRef: `pp1_b3:${(seq === 0 ? "7" : "8").repeat(32)}`,
    revision: {
      path: "/assets/client-revision.json",
      digest: hashCanonicalId("b3:", revisionBytes),
      bytes: revisionBytes.length,
      mediaType: "application/json",
    },
    stylesheet,
  };
  return { release, revisionBytes, plan, sourceTarget };
}

describe("server and client image binding", () => {
  it.each(["missing", "tampered"] as const)(
    "reports a %s native part as KST_DATA_OPERATION_ARTIFACT_INVALID before island hydration",
    async (mode) => {
      const a = published(0);
      const part = nativeSolidDataOperationsPiecesV1(nativeBytes)[0]!;
      const path = clientDataUrl(part.id);
      if (mode === "missing") revisionData.files.delete(path);
      else revisionData.files.set(path, enc.encode("{}"));
      const diagnostics: unknown[] = [];
      const transport = {
        cachedAssetCount: 0,
        cachedAssetBytes: 0,
        programGateway: () => {
          throw new Error("unused");
        },
        async openEvents() {
          throw new Error("unused");
        },
        async requestSnapshot() {
          throw new Error("unused");
        },
        async postClientState() {
          throw new Error("unused");
        },
        async postDiagnostic(_release: ProjectBrowserReleaseV1, diagnostic: unknown) {
          diagnostics.push(diagnostic);
        },
        readClientData: revisionData.read,
        async readImmutableAsset(
          _release: ProjectBrowserReleaseV1,
          asset: ProjectBrowserReleaseV1["revision"],
        ) {
          return asset.path === stylesheet.path ? styleBytes : a.revisionBytes;
        },
        invocationFor() {
          return {} as ReturnType<ProjectBrowserTransport["invocationFor"]>;
        },
        queryFor() {
          return {} as ReturnType<ProjectBrowserTransport["queryFor"]>;
        },
      } satisfies ProjectBrowserTransport;
      const nativeImport = vi.fn(async () => ({}));
      const container = document.createElement("main");
      const installer = createBundledProjectReleaseInstaller({
        document,
        container,
        transport,
        nativeImport,
        createSheet: () => ({ async replace() {}, replaceSync() {} }),
      });
      const adoption: ProjectReleaseAdoption = {
        release: a.release,
        root: document.createElement("div"),
        stylesheet: null,
        hydration: {} as ProjectReleaseAdoption["hydration"],
        uiPlanDigest: uiPlanImageDigestV1(a.plan),
        releaseImageId: serverA,
        routeId: null,
      };
      await expect(installer.prepareHydrated!(a.release, adoption)).rejects.toMatchObject({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      });
      expect(diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
          fault: "system",
          repairId: "report-system-fault",
          params: expect.objectContaining({
            reason: mode === "missing" ? "image-entry-missing" : "malformed-artifact",
          }),
        }),
      ]);
      expect(nativeImport).not.toHaveBeenCalled();
    },
  );

  it("reports the native root claim diagnostic when island hydration rolls back", async () => {
    const a = published(0);
    const diagnostics: unknown[] = [];
    // The page binds the library before the island runtime prepares, and undoes the
    // binding when the island rolls back.
    const order: string[] = [];
    const rootDiagnostic = {
      code: "KST_HYDRATION_FAILED",
      fault: "system",
      repairId: "report-system-fault",
      message: "the server Frame has unclaimed nodes",
      params: { reason: "hydration-mismatch", unclaimed: 1 },
    } as const;
    const transport = {
      cachedAssetCount: 0,
      cachedAssetBytes: 0,
      programGateway: () => {
        throw new Error("no program gateway in this test");
      },
      async openEvents() {
        throw new Error("not used");
      },
      async requestSnapshot() {
        throw new Error("not used");
      },
      async postClientState() {
        throw new Error("not used");
      },
      async postDiagnostic(_release: ProjectBrowserReleaseV1, diagnostic: unknown) {
        diagnostics.push(diagnostic);
      },
      readClientData: revisionData.read,
      async readImmutableAsset(
        _release: ProjectBrowserReleaseV1,
        asset: ProjectBrowserReleaseV1["revision"],
      ) {
        return asset.path === stylesheet.path ? styleBytes : a.revisionBytes;
      },
      invocationFor() {
        return {} as ReturnType<ProjectBrowserTransport["invocationFor"]>;
      },
      queryFor() {
        return {} as ReturnType<ProjectBrowserTransport["queryFor"]>;
      },
    } satisfies ProjectBrowserTransport;
    const container = document.createElement("main");
    document.body.append(container);
    const root = document.createElement("div");
    root.setAttribute("data-ssr-root", "");
    root.setAttribute("data-app-host", "");
    root.setAttribute("data-app-mount", "");
    root.innerHTML = '<solid-frame data-fid="tr-ui-root"></solid-frame>';
    container.append(root);
    const installer = createBundledProjectReleaseInstaller({
      document,
      container,
      transport,
      createSheet: () => ({ async replace() {}, replaceSync() {} }),
      adoptedSheetsHost: () => ({ adoptedStyleSheets: [] }),
      onLibrary: () => {
        order.push("library");
        return () => {
          order.push("undo");
        };
      },
      nativeImport: async (url) =>
        url === libraryRef.url
          ? {
              createUiFrameHost: () => ({}),
              applyGuardedUiFrameResponse: async () => undefined,
              prepareUiIslandRevision: () => (
                order.push("prepare"),
                {
                  reveal: () => (
                    order.push("reveal"),
                    {
                      rootOutcome: Promise.resolve({ ok: false, diagnostic: rootDiagnostic }),
                      outcome: Promise.resolve({ ok: false, diagnostic: rootDiagnostic }),
                    }
                  ),
                  prepareBindingSuccessor: () => ({
                    commit() {},
                    abort() {},
                    refreshRetainedQueries() {},
                  }),
                  dispose() {},
                }
              ),
            }
          : { default: () => undefined },
    });
    const adoption: ProjectReleaseAdoption = {
      release: a.release,
      root,
      stylesheet: null,
      hydration: {} as ProjectReleaseAdoption["hydration"],
      uiPlanDigest: uiPlanImageDigestV1(a.plan),
      releaseImageId: serverA,
      routeId: null,
    };
    const prepared = await installer.prepareHydrated!(a.release, adoption);
    expect(order).toEqual(["library", "prepare"]);
    expect((await prepared.commit()).outcome).toBe("retained-last-good");
    expect(diagnostics).toContainEqual(rootDiagnostic);
    expect(order).toEqual(["library", "prepare", "reveal", "undo"]);
  });

  // A server body edit leaves island code, and so the client image, unchanged: B then names A's
  // client image as its own and its predecessor, and only its native data (the table) differs.
  it.each([
    { edit: "a client edit", serverEdit: false, successorClient: clientB },
    { edit: "a server body edit", serverEdit: true, successorClient: clientA },
  ])(
    "rotates exact B after $edit while retaining island modules and server image authority",
    async ({ serverEdit, successorClient }) => {
      expect(serverA).not.toBe(clientA);
      expect(serverB).not.toBe(clientB);
      const nativeA = serverEdit ? nativeWithSave("1") : nativeBytes;
      const nativeB = serverEdit ? nativeWithSave("2") : nativeBytes;
      const a = published(
        0,
        false,
        undefined,
        undefined,
        serverEdit ? { native: nativeA } : undefined,
      );
      const b = published(
        1,
        false,
        undefined,
        undefined,
        serverEdit ? { native: nativeB } : undefined,
      );
      expect(b.release.projectId).not.toBe(a.release.projectId);
      expect(b.sourceTarget.head.projectId).toBe(b.release.projectId);
      expect(b.sourceTarget.head.seq).toBe(1);
      const reads: string[] = [];
      let bootImage: string | undefined;
      let bootClientImage: string | undefined;
      let bootLibrary: unknown;
      let bootSignal: RuntimeSignalPlanV1 | undefined;
      let binding:
        | {
            predecessorImageId: string;
            successorImageId: string;
            successorClientImageId: string;
            signalPlan: RuntimeSignalPlanV1;
            nativeData: ReturnType<typeof decodeNativeSolidDataOperations>;
          }
        | undefined;
      const bindingEvents: string[] = [];
      const imports: string[] = [];
      let libraryNamespace: unknown;
      const transport = {
        cachedAssetCount: 0,
        cachedAssetBytes: 0,
        programGateway: () => {
          throw new Error("no program gateway in this test");
        },
        async openEvents() {
          throw new Error("not used");
        },
        async requestSnapshot() {
          throw new Error("not used");
        },
        async postClientState() {
          throw new Error("not used");
        },
        readClientData: revisionData.read,
        async readImmutableAsset(
          release: ProjectBrowserReleaseV1,
          asset: ProjectBrowserReleaseV1["revision"],
        ) {
          reads.push(asset.path);
          if (asset.path === stylesheet.path) return styleBytes;
          return release.versionId === a.release.versionId ? a.revisionBytes : b.revisionBytes;
        },
        invocationFor() {
          return {} as ReturnType<ProjectBrowserTransport["invocationFor"]>;
        },
        queryFor() {
          return {
            beginRead: () => () => undefined,
            open() {
              return { dispose() {} };
            },
          } as ReturnType<ProjectBrowserTransport["queryFor"]>;
        },
      } satisfies ProjectBrowserTransport;
      const container = document.createElement("main");
      document.body.append(container);
      const root = document.createElement("div");
      root.setAttribute("data-ssr-root", "");
      root.setAttribute("data-app-host", "");
      root.setAttribute("data-app-mount", "");
      root.innerHTML = '<solid-frame data-fid="tr-ui-root"></solid-frame>';
      container.append(root);
      const sheets = { adoptedStyleSheets: [] as Array<{ replaceSync(text: string): void }> };
      const installer = createBundledProjectReleaseInstaller({
        document,
        container,
        transport,
        createSheet: () => ({ async replace() {}, replaceSync() {} }),
        adoptedSheetsHost: () => sheets,
        nativeImport: async (url) => {
          imports.push(url);
          if (url === libraryRef.url) {
            libraryNamespace = {
              createUiFrameHost: () => ({}),
              applyGuardedUiFrameResponse: async () => undefined,
              prepareUiIslandRevision: (input: {
                releaseImageId: string;
                clientImageId: string;
                library: unknown;
                signalPlan: RuntimeSignalPlanV1;
              }) => {
                bootImage = input.releaseImageId;
                bootClientImage = input.clientImageId;
                bootLibrary = input.library;
                bootSignal = input.signalPlan;
                return {
                  reveal: () => ({
                    rootOutcome: Promise.resolve({ ok: true }),
                    outcome: Promise.resolve({ ok: true }),
                  }),
                  prepareBindingSuccessor: (next: typeof binding) => {
                    binding = next;
                    return {
                      commit() {
                        bindingEvents.push("commit");
                      },
                      abort() {
                        bindingEvents.push("abort");
                      },
                      refreshRetainedQueries() {
                        bindingEvents.push("refresh");
                      },
                    };
                  },
                  followServerSide() {
                    bindingEvents.push("follow-server-side");
                  },
                  dispose() {},
                };
              },
            };
            return libraryNamespace;
          }
          if (url === initializerRef.url) return { default: () => undefined };
          throw new Error(`unexpected module ${url}`);
        },
      });
      const adoption: ProjectReleaseAdoption = {
        release: a.release,
        root,
        stylesheet: null,
        hydration: {} as ProjectReleaseAdoption["hydration"],
        uiPlanDigest: uiPlanImageDigestV1(a.plan),
        releaseImageId: serverA,
        routeId: null,
      };
      const prepared = await installer.prepareHydrated!(a.release, adoption);
      expect((await prepared.commit()).outcome).toBe("committed");
      expect(bootImage).toBe(serverA);
      // Program successors name the client image; the island reports it with its library.
      expect(bootClientImage).toBe(clientA);
      expect(bootLibrary).toBe(libraryNamespace);
      expect(bootSignal?.imageId).toBe(serverA);
      expect(imports).toEqual([libraryRef.url, initializerRef.url]);
      expect(installer.mountedUi?.()?.imageId).toBe(serverA);

      const work = observeWork();
      reads.length = 0;
      const successor = await installer.prepareUiSuccessor!(b.release);
      // B keeps A's module list, so the successor reads only its revision document.
      expect(reads).toEqual([b.release.revision.path]);
      expect(successor.predecessorImageId).toBe(serverA);
      expect(successor.clientImageId).toBe(successorClient);
      successor.bindServerImage(serverB);
      expect(binding?.predecessorImageId).toBe(serverA);
      expect(binding?.successorImageId).toBe(serverB);
      expect(binding?.successorClientImageId).toBe(successorClient);
      // The binding derives B's table from B's native data, whatever the client image.
      expect(nativeServerIdentitiesV1(binding!.nativeData)).toEqual(
        nativeServerIdentitiesV1(decodeNativeSolidDataOperations(nativeB)),
      );
      if (serverEdit) {
        expect(nativeServerIdentitiesV1(binding!.nativeData).callables).not.toEqual(
          nativeServerIdentitiesV1(decodeNativeSolidDataOperations(nativeA)).callables,
        );
      }
      expect(binding?.signalPlan.imageId).toBe(serverB);
      expect(binding?.signalPlan.predecessorImageId).toBe(serverA);
      expect(bindingEvents).toEqual([]);
      successor.commit();
      work.stop();
      // B's plan digest is the issuer's, from its revision document; its signal plan was normalized once,
      // at decode, and only rebound to B's host images.
      expect(work.spans.get("program.encode-ui-plan")).toBeUndefined();
      expect(work.spans.get("program.normalize-signal-plan")).toBe(1);
      // Only native parts A did not carry are verified, once each.
      const partsOfA = new Set(nativeSolidDataOperationsPiecesV1(nativeA).map((part) => part.id));
      const newPartBytes = nativeSolidDataOperationsPiecesV1(nativeB)
        .filter((part) => !partsOfA.has(part.id))
        .reduce((sum, part) => sum + part.bytes.length, 0);
      expect(work.counts.get("program.native-data-module-part.external-hashed.bytes")).toBe(
        newPartBytes === 0 ? undefined : newPartBytes,
      );
      expect(bindingEvents).toEqual(["commit", "refresh"]);
      expect(installer.mountedUi?.()?.imageId).toBe(serverB);
      expect(installer.mountedUi?.()?.planDigest).toBe(uiPlanImageDigestV1(b.plan));
      expect(installer.mountedUi?.()?.nativeDataDigest).toBe(
        nativeSolidDataOperationsEntryDigestV1(nativeB),
      );
      expect(imports).toEqual([libraryRef.url, initializerRef.url]);

      // B delivered again with a renewed server side (an applied environment change): the island
      // has no whole-root library, so its handle takes the switch.
      bindingEvents.length = 0;
      installer.noteServerSide!(b.release, "renewed");
      installer.followServerSide!(b.release);
      expect(bindingEvents).toEqual(["follow-server-side"]);
    },
  );

  it("refuses a successor that keeps an island slot address but changes its contract", async () => {
    // A slot address hashes only its declaration slot and site id, so the input channel change
    // below keeps the address; only the complete per-address contract can refuse it.
    let bootTracking: unknown = "unset";
    async function stageSuccessor(
      a: ReturnType<typeof published>,
      b: ReturnType<typeof published>,
    ) {
      const transport = {
        cachedAssetCount: 0,
        cachedAssetBytes: 0,
        programGateway: () => {
          throw new Error("no program gateway in this test");
        },
        async openEvents() {
          throw new Error("not used");
        },
        async requestSnapshot() {
          throw new Error("not used");
        },
        async postClientState() {
          throw new Error("not used");
        },
        readClientData: revisionData.read,
        async readImmutableAsset(
          release: ProjectBrowserReleaseV1,
          asset: ProjectBrowserReleaseV1["revision"],
        ) {
          if (asset.path === stylesheet.path) return styleBytes;
          return release.versionId === a.release.versionId ? a.revisionBytes : b.revisionBytes;
        },
        invocationFor() {
          return {} as ReturnType<ProjectBrowserTransport["invocationFor"]>;
        },
        queryFor() {
          return {} as ReturnType<ProjectBrowserTransport["queryFor"]>;
        },
      } satisfies ProjectBrowserTransport;
      const container = document.createElement("main");
      document.body.append(container);
      const root = document.createElement("div");
      for (const name of ["data-ssr-root", "data-app-host", "data-app-mount"]) {
        root.setAttribute(name, "");
      }
      root.innerHTML = '<solid-frame data-fid="tr-ui-root"></solid-frame>';
      container.append(root);
      const installer = createBundledProjectReleaseInstaller({
        document,
        container,
        transport,
        createSheet: () => ({ async replace() {}, replaceSync() {} }),
        adoptedSheetsHost: () => ({ adoptedStyleSheets: [] }),
        nativeImport: async (url) =>
          url === libraryRef.url
            ? {
                createUiFrameHost: () => ({}),
                applyGuardedUiFrameResponse: async () => undefined,
                prepareUiIslandRevision: (input: { runtimeTracking?: boolean }) => {
                  bootTracking = input.runtimeTracking;
                  return {
                    reveal: () => ({
                      rootOutcome: Promise.resolve({ ok: true }),
                      outcome: Promise.resolve({ ok: true }),
                    }),
                    prepareBindingSuccessor: () => ({
                      commit() {},
                      abort() {},
                      refreshRetainedQueries() {},
                    }),
                    dispose() {},
                  };
                },
              }
            : { default: () => undefined },
      });
      const adoption: ProjectReleaseAdoption = {
        release: a.release,
        root,
        stylesheet: null,
        hydration: {} as ProjectReleaseAdoption["hydration"],
        uiPlanDigest: uiPlanImageDigestV1(a.plan),
        releaseImageId: serverA,
        routeId: null,
      };
      expect((await (await installer.prepareHydrated!(a.release, adoption)).commit()).outcome).toBe(
        "committed",
      );
      return installer.prepareUiSuccessor!(b.release);
    }
    const kept = await stageSuccessor(published(0, false, "string"), published(1, false, "string"));
    expect(kept.clientImageId).toBe(clientB);
    kept.abort();
    await expect(
      stageSuccessor(published(0, false, "string"), published(1, false, "number")),
    ).rejects.toThrow(/retained island or stylesheet contract/);
    // execution.runtimeTracking: the island store keeps its boot value, so a changed setting reloads.
    const same = await stageSuccessor(
      published(0, false, undefined, false),
      published(1, false, undefined, false),
    );
    expect(bootTracking).toBe(false);
    same.abort();
    await stageSuccessor(published(0), published(1));
    expect(bootTracking).toBeUndefined();
    await expect(
      stageSuccessor(published(0), published(1, false, undefined, false)),
    ).rejects.toThrow(/retained island or stylesheet contract/);
    await expect(
      stageSuccessor(published(0, false, undefined, false), published(1)),
    ).rejects.toThrow(/retained island or stylesheet contract/);
  });
});

describe("levelled document shape", () => {
  const navigationPort = {
    intent: () => "document" as const,
    level: () => "",
    mounted() {},
    released() {},
    presented() {},
    writeHistory(write: () => void) {
      write();
    },
  };
  async function prepare(levelled: boolean, boundaries: string, navigation: boolean) {
    const a = published(0, levelled);
    const prepared: Array<Record<string, unknown>> = [];
    const transport = {
      cachedAssetCount: 0,
      cachedAssetBytes: 0,
      programGateway: () => {
        throw new Error("no program gateway in this test");
      },
      async openEvents() {
        throw new Error("not used");
      },
      async requestSnapshot() {
        throw new Error("not used");
      },
      async postClientState() {
        throw new Error("not used");
      },
      readClientData: revisionData.read,
      async readImmutableAsset(
        _release: ProjectBrowserReleaseV1,
        asset: ProjectBrowserReleaseV1["revision"],
      ) {
        return asset.path === stylesheet.path ? styleBytes : a.revisionBytes;
      },
      invocationFor() {
        return {} as ReturnType<ProjectBrowserTransport["invocationFor"]>;
      },
      queryFor() {
        return {} as ReturnType<ProjectBrowserTransport["queryFor"]>;
      },
    } satisfies ProjectBrowserTransport;
    const container = document.createElement("main");
    document.body.append(container);
    const root = document.createElement("div");
    root.setAttribute("data-ssr-root", "");
    root.setAttribute("data-app-host", "");
    root.setAttribute("data-app-mount", "");
    root.innerHTML = boundaries;
    container.append(root);
    const installer = createBundledProjectReleaseInstaller({
      document,
      container,
      transport,
      createSheet: () => ({ async replace() {}, replaceSync() {} }),
      adoptedSheetsHost: () => ({ adoptedStyleSheets: [] }),
      ...(navigation ? { uiNavigation: navigationPort } : {}),
      nativeImport: async (url) =>
        url === libraryRef.url
          ? {
              createUiFrameHost: () => ({}),
              applyGuardedUiFrameResponse: async () => undefined,
              prepareUiIslandRevision: (input: Record<string, unknown>) => {
                prepared.push(input);
                return {
                  reveal: () => {
                    throw new Error("not revealed");
                  },
                  prepareBindingSuccessor: () => ({
                    commit() {},
                    abort() {},
                    refreshRetainedQueries() {},
                  }),
                  dispose() {},
                };
              },
            }
          : { default: () => undefined },
    });
    const adoption: ProjectReleaseAdoption = {
      release: a.release,
      root,
      stylesheet: null,
      hydration: {} as ProjectReleaseAdoption["hydration"],
      uiPlanDigest: uiPlanImageDigestV1(a.plan),
      releaseImageId: serverA,
      routeId: levelled ? "leaf" : null,
    };
    const result = installer.prepareHydrated!(a.release, adoption);
    return { result, prepared };
  }
  const rootFrame = '<solid-frame data-fid="tr-ui-root"></solid-frame>';
  const levelFrame = `<solid-frame data-fid="${uiRouteLevelFrameIdV1("leaf")}"></solid-frame>`;

  it("prepares a levelled route only from its per-level boundaries and hands the runtime the coordinator", async () => {
    const levelled = await prepare(true, levelFrame, true);
    await expect(levelled.result).resolves.toBeDefined();
    expect(levelled.prepared).toHaveLength(1);
    expect(levelled.prepared[0]!.navigation).toBe(navigationPort);
    for (const [boundaries, navigation] of [
      [rootFrame, true],
      [rootFrame + levelFrame, true],
      ["", true],
      [levelFrame + levelFrame, true],
      [levelFrame, false],
    ] as const) {
      const refused = await prepare(true, boundaries, navigation);
      await expect(refused.result).rejects.toBeInstanceOf(ProjectUiDocumentShapeRefusal);
      await expect(refused.result).rejects.toMatchObject({
        diagnostic: {
          code: "KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY",
          params: { reason: "identity", field: "bootstrap.route-levels" },
        },
      });
      expect(refused.prepared).toEqual([]);
    }
  });

  it("keeps an unlevelled document on the single root Frame and never falls back between shapes", async () => {
    await expect((await prepare(false, rootFrame, true)).result).resolves.toBeDefined();
    const refused = await prepare(false, levelFrame, true);
    await expect(refused.result).rejects.toMatchObject({
      diagnostic: {
        code: "KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY",
        params: { reason: "identity", field: "bootstrap.root-frame" },
      },
    });
    expect(refused.prepared).toEqual([]);
  });
});
