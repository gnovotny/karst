// @vitest-environment jsdom
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { createInvocationTransportPort } from "@karst/client-runtime";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientDataUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  mintAuthoredImportTableId,
  type ClientRevisionBootDiagnostic,
  type ClientRevisionBootPorts,
} from "@karst/atlas";
import { hashCanonicalId } from "@karst/crypto";
import {
  createProjectRevisionDataLoader,
  projectRevisionDataDiagnostic,
} from "../src/project-revision-data";
import { ProjectClientDataHttpError } from "../src/project-browser-transport";
import { expect, it, vi } from "vitest";
import {
  createBundledProjectReleaseInstaller,
  decodeProjectRevision,
} from "../src/project-browser-runtime-adapter";
import type { ProjectBrowserReleaseV1 } from "../src/project-browser-protocol";
import { createModuleBroker } from "../src/module-broker";

it("retains an exact authored table across images and refuses conflicting readmission", async () => {
  const contents = {
    compilerProjectId: ".",
    importer: "src/App.tsx",
    importerIdentity: "normalized-app",
    entries: [
      {
        authoredSpecifier: "./local",
        target: { kind: "project-namespace" as const, namespaceId: "namespace:local" },
      },
      {
        authoredSpecifier: "external",
        target: {
          kind: "module" as const,
          ref: { kind: "authored-dynamic" as const, url: "/m/external.js", hash: "b3:external" },
        },
      },
    ],
  };
  const table = { ...contents, tableId: mintAuthoredImportTableId(contents) };
  const namespace = Object.freeze({ value: "retained" });
  const nativeImport = vi.fn(async () => {
    throw new Error("module fetch failed");
  });
  const { broker, control } = createModuleBroker({
    nativeImport,
    budget: { mode: "count-only", moduleRecords: 4 },
    estimate: () => ({ moduleRecords: 1 }),
    resolveProjectNamespace: () => () => namespace,
  });
  control.admitTable(table, { imageId: "image:A" });
  expect(() =>
    control.admitTable({ ...table, entries: [...table.entries].reverse() }, { imageId: "image:B" }),
  ).not.toThrow();
  await expect(
    broker.importAuthored({ tableId: table.tableId, authoredSpecifier: "./local" }),
  ).resolves.toBe(namespace);
  for (const conflict of [
    { ...table, importer: "src/Other.tsx" },
    { ...table, compilerProjectId: "other-project" },
    { ...table, importerIdentity: "other-normalized-app" },
    { ...table, entries: [table.entries[0]!] },
    {
      ...table,
      entries: [
        { authoredSpecifier: "./other", target: table.entries[0]!.target },
        table.entries[1]!,
      ],
    },
    {
      ...table,
      entries: [
        {
          authoredSpecifier: "./local",
          target: { kind: "project-namespace" as const, namespaceId: "namespace:other" },
        },
        table.entries[1]!,
      ],
    },
    {
      ...table,
      entries: [
        table.entries[0]!,
        {
          authoredSpecifier: "external",
          target: {
            kind: "module" as const,
            ref: { kind: "authored-dynamic" as const, url: "/m/other.js", hash: "b3:external" },
          },
        },
      ],
    },
    {
      ...table,
      entries: [
        table.entries[0]!,
        {
          authoredSpecifier: "external",
          target: {
            kind: "module" as const,
            ref: { kind: "authored-dynamic" as const, url: "/m/external.js", hash: "b3:other" },
          },
        },
      ],
    },
  ]) {
    expect(() => control.admitTable(conflict, { imageId: "image:B" })).toThrow(
      "KST_CLIENT_REVISION_DELIVERY_REFUSED",
    );
  }
  await expect(
    broker.importAuthored({ tableId: table.tableId, authoredSpecifier: "external" }),
  ).rejects.toMatchObject({
    code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
    params: { kind: "fetch", imageId: "image:A" },
  });
});

it("resolves an admitted project namespace through the served library's current client", async () => {
  const digest = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
  const projectId = `npr2_${digest("1")}` as const;
  const imageId = asReleaseImageId(digest("2"));
  const library = { url: `/m/${digest("3").replace(":", "-")}.js`, hash: digest("3") };
  const cold = { url: `/m/${digest("4").replace(":", "-")}.js`, hash: digest("4") };
  const namespaceId = "namespace:src/local.ts";
  const tableContents = {
    compilerProjectId: ".",
    importer: "src/App.tsx",
    importerIdentity: "normalized-app",
    entries: [
      { authoredSpecifier: "./local", target: { kind: "project-namespace" as const, namespaceId } },
    ],
  };
  const table = { ...tableContents, tableId: mintAuthoredImportTableId(tableContents) };
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: { sessionId: "session", walEpoch: "epoch", seq: 0, projectId },
    acceptedRevisionId: `apr2_${digest("5")}`,
    acceptedTransitionId: `apt3_${digest("6")}`,
    rosterId: digest("7"),
  });
  const revisionBytes = new TextEncoder().encode(
    JSON.stringify({
      revision: 9,
      versionId: imageId,
      projectId,
      compilerExecutionId: imageId,
      entry: "src/App.tsx#App",
      cold,
      library: [library],
      ecosystemTouched: [],
      authoredImportTables: [table],
      projectNamespaces: [
        { namespaceId, path: "src/local.ts", exports: [{ authored: "value", emitted: "value" }] },
      ],
      sourceTarget,
      applicationPlan: currentClientApplicationPlanV1({
        revision: 1,
        sourceTarget,
        imageId,
        predecessorImageId: null,
        bindings: [],
        renames: [],
        disposals: [],
      }),
      signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, null),
      predecessorImageId: null,
      deltas: [],
      removed: [],
      style: { styleId: digest("8") },
      sourceOnly: { database: false, docker: false, schema: false, server: false, zero: false },
    }),
  );
  const release: ProjectBrowserReleaseV1 = {
    projectId,
    versionId: digest("2"),
    publicationRef: `pp1_${digest("9")}`,
    revision: {
      path: "/assets/revision.json",
      digest: digest("a"),
      bytes: revisionBytes.length,
      mediaType: "application/json",
    },
    stylesheet: { path: "/assets/style.css", digest: digest("b"), bytes: 0, mediaType: "text/css" },
  };
  /** The same revision as the successor release `digest("3")`, patched over the first. */
  const successorRevisionPath = "/assets/successor-revision.json";
  const successorRevisionBytes = new TextEncoder().encode(
    JSON.stringify({
      ...(JSON.parse(new TextDecoder().decode(revisionBytes)) as object),
      versionId: digest("3"),
    }),
  );
  let broker: ClientRevisionBootPorts["moduleBroker"] | undefined;
  let bootReport: ClientRevisionBootPorts["report"] | undefined;
  let namespace: unknown = Object.freeze({ value: "first" });
  const projectNamespace = vi.fn((id: string) =>
    id === namespaceId ? () => namespace : undefined,
  );
  let client: { projectNamespace: typeof projectNamespace } | undefined;
  const currentClient = vi.fn(() => {
    if (client === undefined) throw new Error("no client installed");
    return client;
  });
  const boot = Object.assign(async () => ({ carried: new Map() }), {
    /** A successor's patch: its ports report for the successor release. */
    async preparePatch(_manifest: unknown, ports: ClientRevisionBootPorts) {
      bootReport = ports.report;
      throw new Error("patch not selected");
    },
    async prepareCold(manifest: { imageId: string }, ports: ClientRevisionBootPorts) {
      broker = ports.moduleBroker;
      bootReport = ports.report;
      return {
        imageId: manifest.imageId,
        reveal() {
          client = { projectNamespace };
        },
        finalize() {
          return {
            carried: new Map(),
            dispose() {
              client = undefined;
            },
          };
        },
        rollback() {
          client = undefined;
        },
      };
    },
  });
  const servedLibrary = { bootClientRevision: boot, currentClient };
  const nativeImport = vi.fn(async () => servedLibrary);
  const onLibrary = vi.fn(() => undefined);
  const postDiagnostic = vi.fn(async () => {
    throw new Error("diagnostic post failed");
  });
  const container = document.createElement("main");
  document.body.replaceChildren(container);
  const installer = createBundledProjectReleaseInstaller({
    document,
    container,
    nativeImport,
    onLibrary,
    createSheet: () => ({ replaceSync() {}, async replace() {} }),
    adoptedSheetsHost: () => ({ adoptedStyleSheets: [] }),
    transport: {
      cachedAssetCount: 0,
      cachedAssetBytes: 0,
      programGateway: () => {
        throw new Error("not selected");
      },
      invocationFor: () =>
        createInvocationTransportPort(async () => ({
          ok: false,
          code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
          fault: "system",
          message: "not selected",
          repair: { id: "retry-after", params: { phase: "pre-accept" } },
        })),
      queryFor: () => ({ open: () => ({ dispose() {} }), beginRead: () => () => undefined }),
      openEvents: async () => {
        throw new Error("not selected");
      },
      requestSnapshot: async () => {
        throw new Error("not selected");
      },
      postClientState: async () => {
        throw new Error("not selected");
      },
      readImmutableAsset: async (_release, asset) =>
        asset.path === release.revision.path
          ? revisionBytes
          : asset.path === successorRevisionPath
            ? successorRevisionBytes
            : new Uint8Array(),
      postDiagnostic,
    },
  });
  const prepared = await installer.prepare(release);
  expect(currentClient).not.toHaveBeenCalled();
  expect(onLibrary).toHaveBeenCalledWith(servedLibrary);
  expect(await prepared.commit()).toEqual({ outcome: "committed" });
  if (broker === undefined) throw new Error("boot did not receive the broker");
  const request = { tableId: table.tableId, authoredSpecifier: "./local" };
  await expect(broker.importAuthored(request)).resolves.toBe(namespace);
  expect(projectNamespace).toHaveBeenCalledWith(namespaceId);
  namespace = Object.freeze({ value: "successor" });
  await expect(broker.importAuthored(request)).resolves.toBe(namespace);
  const lookupCount = projectNamespace.mock.calls.length;
  const refuse = (authoredSpecifier: string) =>
    expect(broker!.importAuthored({ ...request, authoredSpecifier })).rejects.toMatchObject({
      code: "KST_DYNAMIC_IMPORT_NOT_ADMITTED",
    });
  // The refusal reaches the author even when app code catches it: posted when the broker refuses
  // it, once per import and release however often it is retried, with no page notice; a failed
  // post changes nothing.
  await refuse("./not-admitted");
  await refuse("./not-admitted");
  expect(postDiagnostic).toHaveBeenCalledExactlyOnceWith(release, {
    code: "KST_DYNAMIC_IMPORT_NOT_ADMITTED",
    fault: "user",
    message:
      'KST_DYNAMIC_IMPORT_NOT_ADMITTED: authored dynamic import target was not admitted: import("./not-admitted") in src/App.tsx',
    params: {
      importer: "src/App.tsx",
      authoredSpecifier: "./not-admitted",
      tableId: table.tableId,
      detail: 'import("./not-admitted") in src/App.tsx',
    },
    repairId: "choose-admitted-import-target",
  });
  expect(document.querySelector("output[data-project-diagnostic]")).toBeNull();
  // The page's uncaught report of a refused import shows its notice but is not posted again; it
  // hides only the import its text names. An uncaught report of `./b`, refused again after its
  // post, leaves the caught `./a` posted, and one of an import never posted is posted.
  postDiagnostic.mockClear();
  const uncaughtOf = (authoredSpecifier: string) => ({
    code: "KST_UNCAUGHT_REACTIVE_ERROR",
    fault: "user" as const,
    message: "authored component or node threw",
    params: {
      causeCode: "KST_DYNAMIC_IMPORT_NOT_ADMITTED",
      causeMessage: `authored dynamic import target was not admitted: import(${JSON.stringify(authoredSpecifier)}) in src/App.tsx`,
    },
    repairId: "fix-authored-code",
  });
  await refuse("./b");
  await refuse("./a");
  await refuse("./b");
  bootReport!(uncaughtOf("./b"));
  expect(document.querySelector("output[data-project-diagnostic]")?.textContent).toContain(
    'import(\\"./b\\")',
  );
  bootReport!(uncaughtOf("./c"));
  expect(
    (postDiagnostic.mock.calls as unknown as [unknown, ClientRevisionBootDiagnostic][]).map(
      ([, diagnostic]) => [
        diagnostic.code,
        diagnostic.params.detail ?? diagnostic.params.causeMessage,
      ],
    ),
  ).toEqual([
    ["KST_DYNAMIC_IMPORT_NOT_ADMITTED", 'import("./b") in src/App.tsx'],
    ["KST_DYNAMIC_IMPORT_NOT_ADMITTED", 'import("./a") in src/App.tsx'],
    ["KST_UNCAUGHT_REACTIVE_ERROR", uncaughtOf("./c").params.causeMessage],
  ]);
  expect(projectNamespace).toHaveBeenCalledTimes(lookupCount);
  projectNamespace.mockReturnValueOnce(undefined);
  await expect(broker.importAuthored(request)).rejects.toMatchObject({
    code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
    params: { reason: "project-namespace-unavailable", namespaceId },
  });
  const authoredError = new Error("authored namespace failure");
  projectNamespace.mockReturnValueOnce(() => {
    throw authoredError;
  });
  await expect(broker.importAuthored(request)).rejects.toBe(authoredError);
  client = undefined;
  await expect(broker.importAuthored(request)).rejects.toMatchObject({
    code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
    params: { reason: "project-namespace-unavailable", namespaceId },
  });
  expect(nativeImport).toHaveBeenCalledTimes(1);
  // A successor's preparation failing on an import refused and posted under the earlier release
  // posts its report: the successor's render report carries none of the earlier release's posts.
  postDiagnostic.mockClear();
  const firstReport = bootReport;
  const successor: ProjectBrowserReleaseV1 = {
    ...release,
    versionId: digest("3"),
    revision: { ...release.revision, path: successorRevisionPath },
  };
  await installer.prepare(successor);
  expect(bootReport).not.toBe(firstReport);
  postDiagnostic.mockClear();
  bootReport!(uncaughtOf("./b"));
  expect(postDiagnostic).toHaveBeenCalledExactlyOnceWith(successor, uncaughtOf("./b"));
});

it.each([
  [undefined, undefined],
  [false, true],
] as const)(
  "hands an image's execution.runtimeTracking (%s) and reactiveJournal (%s) from its revision document to the boot manifest",
  (runtimeTracking, reactiveJournal) => {
    const digest = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const projectId = `npr2_${digest("1")}` as const;
    const imageId = asReleaseImageId(digest("2"));
    const sourceTarget = certifiedSourceTargetV1({
      revision: 1,
      head: { sessionId: "session", walEpoch: "epoch", seq: 0, projectId },
      acceptedRevisionId: `apr2_${digest("5")}`,
      acceptedTransitionId: `apt3_${digest("6")}`,
      rosterId: digest("7"),
    });
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        revision: 9,
        versionId: imageId,
        projectId,
        compilerExecutionId: imageId,
        entry: "src/App.tsx#App",
        cold: { url: `/m/${digest("4").replace(":", "-")}.js`, hash: digest("4") },
        library: [{ url: `/m/${digest("3").replace(":", "-")}.js`, hash: digest("3") }],
        ecosystemTouched: [],
        sourceTarget,
        applicationPlan: currentClientApplicationPlanV1({
          revision: 1,
          sourceTarget,
          imageId,
          predecessorImageId: null,
          bindings: [],
          renames: [],
          disposals: [],
        }),
        signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, null),
        predecessorImageId: null,
        deltas: [],
        removed: [],
        style: { styleId: digest("8") },
        sourceOnly: { database: false, docker: false, schema: false, server: false, zero: false },
        ...(runtimeTracking === undefined ? {} : { runtimeTracking }),
        ...(reactiveJournal === undefined ? {} : { reactiveJournal }),
      }),
    );
    const release: ProjectBrowserReleaseV1 = {
      projectId,
      versionId: digest("2"),
      publicationRef: `pp1_${digest("9")}`,
      revision: {
        path: "/assets/revision.json",
        digest: digest("a"),
        bytes: bytes.length,
        mediaType: "application/json",
      },
      stylesheet: {
        path: "/assets/style.css",
        digest: digest("b"),
        bytes: 0,
        mediaType: "text/css",
      },
    };
    const revision = decodeProjectRevision(bytes, release);
    if (revision.kind !== "csr") throw new Error("expected a whole-root revision");
    expect(revision.manifest.runtimeTracking).toBe(runtimeTracking);
    expect(revision.manifest.reactiveJournal).toBe(reactiveJournal);
  },
);

it("reads a whole root's server identity table from the data file its revision names, once per hash", async () => {
  const digest = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
  const projectId = `npr2_${digest("1")}` as const;
  const imageId = asReleaseImageId(digest("2"));
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: { sessionId: "session", walEpoch: "epoch", seq: 0, projectId },
    acceptedRevisionId: `apr2_${digest("5")}`,
    acceptedTransitionId: `apt3_${digest("6")}`,
    rosterId: digest("7"),
  });
  const table = (serverReferenceId: string) => ({
    revision: 2,
    callables: [{ callableKey: "src/data.ts#load", serverReferenceId }],
    actions: [],
    queries: [],
    routes: [],
    optimisticMappings: [],
  });
  const files = new Map<string, Uint8Array>();
  const dataRef = (value: unknown) => {
    const body = new TextEncoder().encode(JSON.stringify(value));
    const hash = hashCanonicalId("b3:", body);
    files.set(hash, body);
    return { url: clientDataUrl(hash), hash };
  };
  const manifest = (serverIdentities: { url: string; hash: string }) =>
    new TextEncoder().encode(
      JSON.stringify({
        revision: 9,
        versionId: imageId,
        projectId,
        compilerExecutionId: imageId,
        entry: "src/App.tsx#App",
        cold: { url: `/m/${digest("4").replace(":", "-")}.js`, hash: digest("4") },
        library: [{ url: `/m/${digest("3").replace(":", "-")}.js`, hash: digest("3") }],
        ecosystemTouched: [],
        sourceTarget,
        applicationPlan: currentClientApplicationPlanV1({
          revision: 1,
          sourceTarget,
          imageId,
          predecessorImageId: null,
          bindings: [],
          renames: [],
          disposals: [],
        }),
        signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, null),
        predecessorImageId: null,
        deltas: [],
        removed: [],
        style: { styleId: digest("8") },
        sourceOnly: { database: false, docker: false, schema: false, server: false, zero: false },
        serverIdentities,
      }),
    );
  const release = (bytes: Uint8Array): ProjectBrowserReleaseV1 => ({
    projectId,
    versionId: digest("2"),
    publicationRef: `pp1_${digest("9")}`,
    revision: {
      path: "/assets/revision.json",
      digest: digest("a"),
      bytes: bytes.length,
      mediaType: "application/json",
    },
    stylesheet: { path: "/assets/style.css", digest: digest("b"), bytes: 0, mediaType: "text/css" },
  });
  const read = vi.fn(async (ref: Readonly<{ url: string; hash: string }>) => files.get(ref.hash)!);
  const load = createProjectRevisionDataLoader(read);
  const decode = async (bytes: Uint8Array) => {
    const revision = decodeProjectRevision(bytes, release(bytes), await load(bytes));
    if (revision.kind !== "csr") throw new Error("expected a whole-root revision");
    return revision.manifest.serverIdentities;
  };
  const first = manifest(dataRef(table("ref-a")));
  expect(await decode(first)).toEqual(table("ref-a"));
  expect(read).toHaveBeenCalledTimes(1);
  // A successor naming the same table reads nothing; a changed table is read before decode.
  expect(await decode(manifest(dataRef(table("ref-a"))))).toEqual(table("ref-a"));
  expect(read).toHaveBeenCalledTimes(1);
  expect(await decode(manifest(dataRef(table("ref-b"))))).toEqual(table("ref-b"));
  expect(read).toHaveBeenCalledTimes(2);
  // A revision that names a table its loader did not read refuses.
  expect(() => decodeProjectRevision(first, release(first))).toThrow(
    "project client revision server identities were not read",
  );
  // A body whose hash is not its reference's, or a missing table, refuses with a coded diagnostic.
  const forged = dataRef(table("ref-c"));
  files.set(forged.hash, new TextEncoder().encode(JSON.stringify(table("ref-d"))));
  expect(projectRevisionDataDiagnostic(await load(manifest(forged)).catch((e) => e))).toMatchObject(
    {
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      params: { reason: "image-entry-digest-mismatch", at: forged.hash },
    },
  );
  read.mockRejectedValueOnce(new ProjectClientDataHttpError(404));
  const missing = { url: clientDataUrl(digest("c")), hash: digest("c") };
  expect(
    projectRevisionDataDiagnostic(await load(manifest(missing)).catch((e) => e)),
  ).toMatchObject({
    code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
    params: { reason: "image-entry-missing", at: missing.hash },
  });
  // Neither refusal replaced the last verified table.
  expect(await decode(manifest(dataRef(table("ref-b"))))).toEqual(table("ref-b"));
  expect(read).toHaveBeenCalledTimes(4);
});

it("hands an image's class scopes to the patch manifest, or to the loader's seed on an opening", () => {
  const digest = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
  const projectId = `npr2_${digest("1")}` as const;
  const imageId = asReleaseImageId(digest("2"));
  const scope = "src/counter.ts#<module-scope>";
  const slot = (path: string, digit: string) => ({
    slot: path,
    url: `/m/${digest(digit).replace(":", "-")}.js`,
    hash: digest(digit),
  });
  const release: ProjectBrowserReleaseV1 = {
    projectId,
    versionId: digest("2"),
    publicationRef: `pp1_${digest("9")}`,
    revision: {
      path: "/assets/revision.json",
      digest: digest("a"),
      bytes: 0,
      mediaType: "application/json",
    },
    stylesheet: { path: "/assets/style.css", digest: digest("b"), bytes: 0, mediaType: "text/css" },
  };
  const decode = (predecessor: string | null, classScopes?: readonly string[]) => {
    const predecessorImageId = predecessor === null ? null : asReleaseImageId(predecessor);
    const sourceTarget = certifiedSourceTargetV1({
      revision: 1,
      head: {
        sessionId: "session",
        walEpoch: "epoch",
        seq: predecessor === null ? 0 : 1,
        projectId,
      },
      acceptedRevisionId: `apr2_${digest("5")}`,
      acceptedTransitionId: `apt3_${digest("6")}`,
      ...(predecessor === null ? {} : { correspondenceId: `pci1_${digest("f")}` }),
      rosterId: digest("7"),
    });
    return decodeProjectRevision(
      new TextEncoder().encode(
        JSON.stringify({
          revision: 9,
          versionId: imageId,
          projectId,
          compilerExecutionId: imageId,
          entry: "src/App.tsx#App",
          cold: { url: `/m/${digest("4").replace(":", "-")}.js`, hash: digest("4") },
          library: [{ url: `/m/${digest("3").replace(":", "-")}.js`, hash: digest("3") }],
          ecosystemTouched: [],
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
          predecessorImageId,
          deltas: [slot("src/App.tsx#App", "c"), slot(scope, "d")],
          removed: [],
          style: { styleId: digest("8") },
          sourceOnly: { database: false, docker: false, schema: false, server: false, zero: false },
          ...(classScopes === undefined ? {} : { classScopes }),
        }),
      ),
      release,
    );
  };

  const opening = decode(null, [scope]);
  if (opening.kind !== "csr") throw new Error("expected a whole-root revision");
  expect(opening.classScopes).toEqual([scope]);
  expect(opening.manifest).not.toHaveProperty("classScopes");
  const patch = decode(digest("e"), [scope]);
  if (patch.kind !== "csr") throw new Error("expected a whole-root revision");
  expect(patch.classScopes).toEqual([scope]);
  expect(patch.manifest.classScopes).toEqual([scope]);
  const none = decode(digest("e"));
  if (none.kind !== "csr") throw new Error("expected a whole-root revision");
  expect(none.classScopes).toEqual([]);
  expect(none.manifest).not.toHaveProperty("classScopes");
  for (const classScopes of [[], ["src/other.ts#<module-scope>"], [scope, "src/App.tsx#App"]]) {
    expect(() => decode(null, classScopes)).toThrow(/class scopes are not canonical/);
  }
});
