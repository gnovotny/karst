import { interpretedClientTransportOfLaneInputV1 } from "../src/compile/interpreted-client-transport";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error jsdom supplies no declarations in this workspace.
import { JSDOM } from "jsdom";
import * as solid from "solid-js";
import * as web from "@solidjs/web";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asReleaseImageId, decodeNativeSolidDataOperations } from "@karst/atlas";
import {
  decodeNfRecordV1,
  decodeNfUnitV1,
  serverRoutePathOf,
  type InterpreterExecutionDefaults,
} from "@karst/nf-core";
import { mintInvocationId, serverFunctionRefMeta } from "@karst/server-operation/host";
import * as router from "@solidjs/router";
import { defineInterpretedSlots } from "@karst/client-runtime/application-client";
import { installInterpreterInstance } from "@karst/client-runtime/shared-client-adapter";
import { installClientExecution } from "../../client-runtime/src/image/install";
import { createServerIdentityCell } from "../../client-runtime/src/image/server-identities";
import {
  deriveProject,
  normalizedSourceFileForDerivedV1,
} from "../../authoring/src/project-derive";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree";
import {
  buildPartitionedVersionArtifact,
  BOUNDED_SERVER_NF_PROFILE,
} from "../../authoring/src/publish";
import { FsArtifactStore } from "../../app-host/src/artifact-store";
import { admitSelectedArtifactForServing } from "../../app-host/src/selected-artifact-admission";
import { ModuleExecutor } from "../../app-host/src/module-executor";
import { createOperationInvocationService } from "../../app-host/src/operation-ingress";
import { interpretedRecordOf, interpretedRoutesOf } from "../../app-host/test/fixtures/nf";
import { prepareApplicationClient } from "../src/compile/application-interpreter";

// An interpreted client calling server code the server runs compiled: a split project's own server
// functions, inline sites and queries, and an imported `"use server"` + `"use esm"` module. Every
// client call is a cross-host link resolved by its transport row; the host serves it from a
// `module` route; no server NF record exists.
const INTERPRETED = {
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const;
const SPLIT = {
  defaultExecutor: { client: "interpreter", server: "esm" },
  interpreterProfile: "relaxed",
} as const;
const pins = { programId: "compiled-server", activationId: "compiled-server" };
const projectId = `npr2_b3:${"a".repeat(32)}` as const;
const PAGE = "app/page.tsx";
const SERVER = "app/server.ts";

/** Derive, prepare the interpreted client and build the server artifact. */
async function build(
  defaults: InterpreterExecutionDefaults,
  sources: readonly { path: string; source: string }[],
) {
  const derived = await deriveProject(sources, { routing: undefined, artifactPins: pins });
  const project = {
    files: derived.files.map(normalizedSourceFileForDerivedV1),
    autofixCount: 0,
    rewrites: [],
    classDegrades: [],
  };
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    projectId,
    sessionId: "split",
    walEpoch: "epoch",
    seq: 0,
  });
  const { revision: transport } = await admittedNativeClientInput({
    project,
    projectId,
    authoredSiteRoster: roster,
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
    nativeRouterActions: derived.nativeRouterActions!,
  });
  const client = prepareApplicationClient({
    project,
    defaults,
    ssr: false,
    entry: `${PAGE}#App`,
    transport: interpretedClientTransportOfLaneInputV1(transport),
    installedLibraryIdOf: () => `b3:${"1".repeat(32)}`,
  })!;
  const native = assembleNativeSolidDataOperations({
    operationReferences: derived.nativeServerReferences!,
    queryReferences: derived.nativeRouterQueryReferences!.serverReferences,
    queryCensus: derived.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: derived.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: `${PAGE}#App`,
    }),
    routerActions: derived.nativeRouterActions!,
  });
  const page = derived.files.find((file) => file.path === PAGE)!;
  const artifact = await buildPartitionedVersionArtifact({
    project: derived,
    tenantId: "compiled-server",
    profile: BOUNDED_SERVER_NF_PROFILE,
    admissionConfiguration: { ...defaults, ssr: false, candidateDiscoveryMode: "nf" },
    base: {
      modulePath: PAGE,
      imports: page.imports,
      nativeSolidDataOperations: native,
      serverOperations: derived.serverOperations,
    },
  });
  // Every server reference by id, operations and query sources alike, with the route serving it.
  const references = new Map(
    [
      ...derived.nativeServerReferences!.references,
      ...derived.nativeRouterQueryReferences!.serverReferences,
    ].map((row) => [row.serverReferenceId, row] as const),
  );
  // A compiled reference's route is an image route; an interpreted one's, a server unit's row.
  const routeOf = (serverReferenceId: string) =>
    [...artifact.routes, ...interpretedRoutesOf(artifact)].find(
      (row) => row.path === serverRoutePathOf(references.get(serverReferenceId)!.callableId),
    );
  return {
    derived,
    client,
    identities: transport.nativeServerIdentities,
    artifact,
    references,
    routeOf,
    hostReferences: decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations!)
      .serverReferences,
  };
}
type Built = Awaited<ReturnType<typeof build>>;

/** The structural claims of a compiled server: every reference has a `module` route; no server NF record. */
function expectCompiledServer(built: Built): void {
  expect(built.artifact.serverRecordId).toBeUndefined();
  expect(interpretedRoutesOf(built.artifact)).toEqual([]);
  for (const reference of built.references.values()) {
    expect(built.routeOf(reference.serverReferenceId)?.handler.kind).toBe("module");
    expect(built.hostReferences.map((row) => row.serverReferenceId)).toContain(
      reference.serverReferenceId,
    );
  }
}

/**
 * Load the artifact into a host executor and the interpreted client into a jsdom page, render
 * `App`, then run `use`. The client's operation and query binders call the host's operation
 * ingress (`createOperationInvocationService`), which resolves each server reference id against
 * the selected artifact. Its runtime is a stand-in for `createServerOperationRuntime` (which needs
 * a journal and invocation and session stores): it invokes the route of the resolved callable.
 */
async function withRenderedClient(
  built: Built,
  use: (env: {
    host: HTMLElement;
    calls: Promise<unknown>[];
    querySources: string[];
  }) => Promise<void>,
) {
  const { artifact, client } = built;
  const root = await mkdtemp(join(tmpdir(), "karst-compiled-server-"));
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 4000,
  });
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://karst.test",
    pretendToBeVisual: true,
  });
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("window", dom.window);
  for (const name of [
    "Node",
    "navigator",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "localStorage",
    "sessionStorage",
    "location",
  ]) {
    vi.stubGlobal(name, dom.window[name]);
  }
  // As boot installs it: the managed query capability binds the interpreted units' read rows.
  const store = installClientExecution(undefined, {
    releaseImageId: asReleaseImageId(`b3:${"a".repeat(32)}`),
    identities: createServerIdentityCell(built.identities),
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  let dispose = () => {};
  try {
    const image = await new FsArtifactStore(root).publish(artifact);
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: image,
        artifactPins: pins,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      },
    });
    await executor.loadVersion(
      image,
      artifact.serverModules,
      artifact.routes,
      artifact.serverPackages,
      artifact.v,
      interpretedRecordOf(artifact),
      selected,
    );
    const calls: Promise<unknown>[] = [];
    const querySources: string[] = [];
    const routes = [...artifact.routes, ...interpretedRoutesOf(artifact)];
    let sequence = 0;
    const ingress = createOperationInvocationService({
      serving: {
        pin: () => ({ v: artifact.v, releaseImageId: image, artifact, selected, release() {} }),
        onRetire() {},
      },
      runtime: {
        terminalOf: () => Promise.resolve(undefined),
        invoke: async ({ ref, args }) => {
          const callableId = serverFunctionRefMeta(ref)!.callableId;
          const route = routes.find((row) => row.path === serverRoutePathOf(callableId));
          if (
            route === undefined ||
            (route.handler.kind !== "module" && route.handler.kind !== "nf")
          )
            throw new Error(`${callableId} has no route`);
          const result = await executor.invoke(image, route.handler.id, [...args], {
            event: { url: "http://karst.test/_server", method: "POST", headers: [] },
            nowMs: 1234,
            currentUser: { id: "alice", name: "User", email: "user@example.test" },
          });
          return {
            ok: true,
            invocationId: mintInvocationId(`inv:${sequence++}`),
            outcome: { kind: "succeeded", encodedResult: JSON.stringify(result), result },
          };
        },
      },
    });
    const invoke = (
      serverReferenceId: string,
      transport: "operation" | "query",
      args: unknown[],
    ) => {
      const result = ingress.invoke({ serverReferenceId, transport, args }).then((response) => {
        if (!response.ok || response.value.outcome.kind !== "succeeded")
          throw new Error(`ingress refused ${serverReferenceId}: ${JSON.stringify(response)}`);
        return response.value.outcome.result;
      });
      calls.push(result);
      return result;
    };
    // The installed Router: its `query` records what the interpreter passes as the source.
    const installedRouter = {
      ...router,
      query: (source: unknown, key: string) => {
        querySources.push(typeof source);
        return (router.query as (source: unknown, key: string) => unknown)(source, key);
      },
    };
    const library = {
      ...solid,
      ...web,
      _$createGeneratedSolidServerReference: (
        id: string,
        _transport: string,
        call: (...args: unknown[]) => unknown,
      ) => Object.assign((...args: unknown[]) => call(...args), { id }),
    };
    const { successor } = await installInterpreterInstance({
      kind: "application",
      recordId: client.id,
      record: decodeNfRecordV1(client.recordBytes, { verify: "issuer" }, client.recordParts),
      units: new Map(
        [...client.units.values()].map((row) => [
          row.id,
          decodeNfUnitV1(row.bytes, { verify: "issuer" }),
        ]),
      ),
      library,
      importLibrary: async (binding) =>
        binding.specifier === "@solidjs/router" ? installedRouter : { ...solid, ...web },
      store: store._$clientStore!,
      ref: store._$ref,
    });
    defineInterpretedSlots(successor, store, {
      bindServerOperation:
        (binding) =>
        (...args: unknown[]) =>
          invoke((binding as { serverReferenceId: string }).serverReferenceId, "operation", args),
      bindManagedRouterAction: () => {
        throw new Error("unexpected action");
      },
      bindNativeRouterQuery:
        (plan) =>
        () =>
        (...args: unknown[]) =>
          invoke(
            (plan as { sourceServerReferenceId: string }).sourceServerReferenceId,
            "query",
            args,
          ),
    });
    dispose = web.render(() => store._$ref(`${PAGE}#App`)({}) as Element, host);
    await use({ host, calls, querySources });
  } finally {
    dispose();
    host.remove();
    store.dispose();
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
    dom.window.close();
    vi.unstubAllGlobals();
  }
}

const click = (host: HTMLElement, id: string) =>
  host.querySelector<HTMLButtonElement>(`#${id}`)!.click();

describe("a split project (client interpreted, server ESM)", () => {
  it("calls a top-level and an inline server function of an interpreted page; both run compiled", async () => {
    const built = await build(SPLIT, [
      {
        path: PAGE,
        source: `import { currentUser } from "karst/auth";
async function save(row: string): Promise<string> { "use server"; return "saved-" + currentUser().id + row; }
export default function App() {
  return <main>
    <button id="save" onClick={() => save("-a")}>Save</button>
    <button id="remove" onClick={() => (async (id: number): Promise<string> => { "use server"; return "removed-" + currentUser().id + id; })(1)}>x</button>
  </main>;
}`,
      },
    ]);
    const references = built.derived.nativeServerReferences!.references;
    expect(references.map((row) => row.transport)).toEqual(["operation", "operation"]);
    // Client: one operation link per server function, inline site included, by serverReferenceId.
    expect(
      built.client.units
        .get(PAGE)!
        .unit.crossHost.map((row) => row.call)
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
    ).toEqual(
      references
        .map((row) => ({ kind: "operation", serverReferenceId: row.serverReferenceId }))
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
    );
    expectCompiledServer(built);
    // The ESM page exports the top-level function and the lifted inline site under its callable id.
    const emitted = built.artifact.serverModules!["app/page.js"]!;
    for (const reference of references) {
      expect(built.routeOf(reference.serverReferenceId)!.handler).toMatchObject({
        module: "app/page.js",
        export: reference.exportName,
      });
      expect(emitted).toContain(`${reference.exportName}`);
    }

    await withRenderedClient(built, async ({ host, calls }) => {
      click(host, "save");
      click(host, "remove");
      expect(await Promise.all(calls)).toEqual(["saved-alice-a", "removed-alice1"]);
    });
  }, 60_000);

  it("loads a same-module server query through the Router's query compiled; a helper both hosts use runs interpreted in the browser and compiled on the server", async () => {
    const built = await build(SPLIT, [
      {
        path: PAGE,
        source: `import { query } from "@solidjs/router";
import { currentUser } from "karst/auth";
const tag = (value: string): string => "<" + value + ">";
async function list(): Promise<string[]> { "use server"; return [tag(currentUser().id)]; }
const rows = query(list, "rows");
export default function App() { return <main><p id="label">{tag("client")}</p><button id="list" onClick={() => rows()}>List</button></main>; }`,
      },
    ]);
    const [source] = built.derived.nativeRouterQueryReferences!.serverReferences;
    expect(source).toMatchObject({ transport: "query", callableId: `${PAGE}#list` });
    const unit = built.client.units.get(PAGE)!.unit;
    expect(unit.crossHost).toEqual([
      expect.objectContaining({
        localName: "list",
        call: { kind: "query", queryId: unit.queries[0]!.queryId },
      }),
    ]);
    expect(unit.queries).toEqual([
      expect.objectContaining({
        sourceServerReferenceId: source!.serverReferenceId,
        routerKey: "rows",
      }),
    ]);
    // The helper is a client cell of the interpreted unit and a function of the compiled server module.
    expect(unit.owned.map((row) => row.localName)).toContain("tag");
    expect(built.artifact.serverModules!["app/page.js"]).toMatch(/const tag = /u);
    expectCompiledServer(built);

    await withRenderedClient(built, async ({ host, calls, querySources }) => {
      expect(host.querySelector("#label")!.textContent).toBe("<client>");
      expect(querySources).toEqual(["function"]);
      click(host, "list");
      expect(await Promise.all(calls)).toEqual([["<alice>"]]);
    });
  }, 60_000);

  it("a page calling a use-interpreter module: that module's server function runs interpreted, the page's own compiled", async () => {
    const built = await build(SPLIT, [
      {
        path: PAGE,
        source: `import { currentUser } from "karst/auth";
import { audit } from "./audit";
async function save(row: string): Promise<string> { "use server"; return "saved-" + currentUser().id + row; }
export default function App() { return <main><button id="save" onClick={() => save("-a")}>Save</button><button id="audit" onClick={() => audit(2)}>Audit</button></main>; }`,
      },
      {
        path: "app/audit.ts",
        source: `"use interpreter";
export async function audit(value: number): Promise<number> { "use server"; return value * 10; }`,
      },
    ]);
    const [audit, save] = built.derived.nativeServerReferences!.references;
    expect([audit!.callableId, save!.callableId]).toEqual(["app/audit.ts#audit", `${PAGE}#save`]);
    expect(built.routeOf(save!.serverReferenceId)!.handler).toMatchObject({
      kind: "module",
      module: "app/page.js",
    });
    expect(built.routeOf(audit!.serverReferenceId)!.handler.kind).toBe("nf");
    // The server NF record holds only the interpreted module; the ESM image only the page.
    expect(interpretedRecordOf(built.artifact)!.record.units.map((row) => row.path)).toEqual([
      "app/audit.ts",
    ]);
    expect(
      Object.keys(built.artifact.serverModules!).filter((path) => path.startsWith("app/")),
    ).toEqual(["app/page.js"]);

    await withRenderedClient(built, async ({ host, calls }) => {
      click(host, "save");
      click(host, "audit");
      expect(await Promise.all(calls)).toEqual(["saved-alice-a", 20]);
    });
  }, 60_000);

  const lib = (directives: string, body: string) => ({
    path: "app/lib.ts",
    source: `${directives}\n${body}`,
  });
  const pageCalling = (name: string) => ({
    path: PAGE,
    source: `import { ${name} } from "./lib";
async function save(row: string): Promise<string> { "use server"; return await ${name}(row); }
export default function App() { return <button id="save" onClick={() => save("-a")}>Save</button>; }`,
  });

  it("a compiled server function's use-interpreter helper runs compiled, as under an all-ESM default", async () => {
    const built = await build(SPLIT, [
      pageCalling("fmt"),
      lib('"use interpreter";', `export function fmt(row: string): string { return "fmt" + row; }`),
    ]);
    // The server NF record owns nothing: the ESM image emits the helper beside the page.
    expectCompiledServer(built);
    expect(
      Object.keys(built.artifact.serverModules!).filter((path) => path.startsWith("app/")),
    ).toEqual(["app/lib.js", "app/page.js"]);

    await withRenderedClient(built, async ({ host, calls }) => {
      click(host, "save");
      expect(await Promise.all(calls)).toEqual(["fmt-a"]);
    });
  }, 60_000);

  it("calls a split use-server module's exported const arrow through an operation link; it runs compiled", async () => {
    const built = await build(SPLIT, [
      {
        path: PAGE,
        source: `import { save } from "./actions";
export default function App() { return <button id="save" onClick={() => save("one")}>Save</button>; }`,
      },
      {
        path: "app/actions.ts",
        source: `"use server";\nexport const save = async (row: string): Promise<string> => "act-" + row;`,
      },
    ]);
    const [reference] = built.derived.nativeServerReferences!.references;
    expect(built.client.units.get(PAGE)!.unit.crossHost).toEqual([
      expect.objectContaining({
        localName: "save",
        entryId: "esm:app/actions.ts#save",
        call: { kind: "operation", serverReferenceId: reference!.serverReferenceId },
      }),
    ]);
    expectCompiledServer(built);

    await withRenderedClient(built, async ({ host, calls }) => {
      click(host, "save");
      expect(await Promise.all(calls)).toEqual(["act-one"]);
    });
  }, 60_000);

  it("an interpreted server function calls a split helper compiled; the helper never ships to the browser", async () => {
    const built = await build(SPLIT, [
      {
        path: PAGE,
        source: `import { audit } from "./audit";
export default function App() { return <button id="audit" onClick={() => audit()}>Audit</button>; }`,
      },
      {
        path: "app/audit.ts",
        source: `"use interpreter";
import { secret } from "./tools";
export async function audit(): Promise<string> { "use server"; return secret(); }`,
      },
      {
        path: "app/tools.ts",
        source: `export function secret(): string { return "S3CRET-" + String(42); }`,
      },
    ]);
    // The browser's helper unit owns nothing, and no client byte carries the helper's text.
    expect(built.client.units.get("app/tools.ts")?.unit.owned ?? []).toEqual([]);
    const browser = [
      built.client.recordBytes,
      ...[...built.client.units.values()].map((row) => row.bytes),
    ]
      .map((bytes) => new TextDecoder().decode(bytes))
      .join("\n");
    expect(browser).not.toContain("S3CRET");
    // `audit` runs in the server interpreter instance, which binds `secret` in the ESM image.
    expect(interpretedRecordOf(built.artifact)!.record.units.map((row) => row.path)).toEqual([
      "app/audit.ts",
    ]);
    expect(built.artifact.serverModules!["app/tools.js"]).toContain("S3CRET-");

    await withRenderedClient(built, async ({ host, calls }) => {
      click(host, "audit");
      expect(await Promise.all(calls)).toEqual(["S3CRET-42"]);
    });
  }, 60_000);

  it("a use-interpreter helper without interpreted server code runs compiled beside a server NF record", async () => {
    const built = await build(SPLIT, [
      {
        path: PAGE,
        source: `import { fmt } from "./lib";
import { ping } from "./other";
async function save(row: string): Promise<string> { "use server"; return fmt(row); }
export default function App() { return <main><button id="save" onClick={() => save("-a")}>Save</button><button id="ping" onClick={() => ping()}>Ping</button></main>; }`,
      },
      lib('"use interpreter";', `export function fmt(row: string): string { return "fmt" + row; }`),
      {
        path: "app/other.ts",
        source: `"use interpreter";\nexport async function ping(): Promise<string> { "use server"; return "pong"; }`,
      },
    ]);
    // Only the module with interpreted server code is the record's; the ESM image emits the helper.
    expect(built.artifact.serverModules!["app/lib.js"]).toContain("fmt");
    expect(built.artifact.serverModules!["app/other.js"]).toBeUndefined();

    await withRenderedClient(built, async ({ host, calls }) => {
      click(host, "save");
      click(host, "ping");
      expect(await Promise.all(calls)).toEqual(["fmt-a", "pong"]);
    });
  }, 60_000);

  // A compiled server function reaches `audit.ts` through a use-interpreter `lib.ts`.
  const throughLib = (auditExtra: string) => [
    {
      path: PAGE,
      source: `import { fmt2 } from "./lib";
import { stamp } from "./audit";
async function save(row: string): Promise<string> { "use server"; return fmt2(row); }
export default function App() { return <main><button id="save" onClick={() => save("-a")}>Save</button><button id="stamp" onClick={() => stamp()}>Stamp</button></main>; }`,
    },
    lib(
      '"use interpreter";\nimport { fmt } from "./audit";',
      `export function fmt2(row: string): string { return fmt(row) + "2"; }`,
    ),
    {
      path: "app/audit.ts",
      source: `"use interpreter";\nexport function fmt(row: string): string { return "fmt" + row; }
export async function stamp(): Promise<string> { ${auditExtra} return "stamp"; }`,
    },
  ];

  it("a compiled server function reaching use-interpreter modules without interpreted server code runs compiled", async () => {
    const built = await build(SPLIT, throughLib(""));
    expect(built.artifact.serverRecordId).toBeUndefined();
    await withRenderedClient(built, async ({ host, calls }) => {
      click(host, "save");
      expect(await Promise.all(calls)).toEqual(["fmt-a2"]);
    });
  }, 60_000);

  it("refuses ownership-overlap naming the module the NF record owns, not the compiled path to it", async () => {
    await expect(build(SPLIT, throughLib('"use server";'))).rejects.toMatchObject({
      diagnostics: [
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "ownership-overlap",
          modulePath: "app/audit.ts",
          repair: { params: { binding: "app/audit.ts", users: ["app/lib.ts"] } },
        },
      ],
    });
  }, 60_000);

  it("a component compiled server code reaches stays the interpreted client's entry", async () => {
    // Compiled `save` reads `App`; the browser still runs `App` interpreted (no fallback to the
    // compiled client). The ESM image's view of `App` is the compiled server emitter's, as under
    // an all-ESM default.
    const built = await build(SPLIT, [
      {
        path: PAGE,
        source: `async function save(): Promise<string> { "use server"; return typeof App; }
export default function App() { return <button id="save" onClick={() => save()}>Save</button>; }`,
      },
    ]);
    expect(built.client.units.get(PAGE)!.unit.owned.map((row) => row.localName)).toEqual(["App"]);
    expectCompiledServer(built);

    await withRenderedClient(built, async ({ host }) => {
      expect(host.querySelector("#save")!.textContent).toBe("Save");
    });
  }, 60_000);

  it("a use-interpreter page's query of a compiled source is the ESM image's beside a server NF record", async () => {
    const built = await build(SPLIT, [
      {
        path: PAGE,
        source: `"use interpreter";
import { query } from "@solidjs/router";
import { list } from "./data";
import { ping } from "./other";
const rows = query(list, "q1-rows");
export default function App() { return <main><button id="list" onClick={() => rows()}>List</button><button id="ping" onClick={() => ping()}>Ping</button></main>; }`,
      },
      {
        path: "app/data.ts",
        source: `import { GET } from "@solidjs/web/server-functions";\nexport const list = GET(async (): Promise<string[]> => { "use server"; return ["d"]; });`,
      },
      {
        path: "app/other.ts",
        source: `"use interpreter";\nexport async function ping(): Promise<string> { "use server"; return "pong"; }`,
      },
    ]);
    const source = built.derived.nativeRouterQueryReferences!.serverReferences.find(
      (row) => row.exportName === "list",
    )!;
    expect(built.routeOf(source.serverReferenceId)!.handler).toMatchObject({
      kind: "module",
      module: "app/data.js",
    });
    expect(interpretedRecordOf(built.artifact)!.record.units.map((row) => row.path)).toContain(
      "app/other.ts",
    );

    await withRenderedClient(built, async ({ host, calls }) => {
      click(host, "list");
      click(host, "ping");
      expect(await Promise.all(calls)).toEqual([["d"], "pong"]);
    });
  }, 60_000);
});

describe("an interpreted page importing a use-server use-esm module", () => {
  const server = (body: string) => ({ path: SERVER, source: `"use server"; "use esm";\n${body}` });

  it("calls an imported server function through an operation link; it runs compiled", async () => {
    const built = await build(INTERPRETED, [
      {
        path: PAGE,
        source: `import { save } from "./server";
export default function App() { return <button id="save" onClick={() => save("one")}>Save</button>; }`,
      },
      server(`export async function save(row: string): Promise<string> { return "saved-" + row; }`),
    ]);
    const [reference] = built.derived.nativeServerReferences!.references;
    expect(reference).toMatchObject({
      transport: "operation",
      callableId: `${SERVER}#save`,
      modulePath: SERVER,
      exportName: "save",
    });
    expect(built.client.units.get(PAGE)!.unit.crossHost).toEqual([
      expect.objectContaining({
        localName: "save",
        serverModulePath: SERVER,
        serverLocalName: "save",
        call: { kind: "operation", serverReferenceId: reference!.serverReferenceId },
      }),
    ]);
    expect(built.client.record.externalTargets).toEqual([]);
    expectCompiledServer(built);

    await withRenderedClient(built, async ({ host, calls }) => {
      click(host, "save");
      expect(await Promise.all(calls)).toEqual(["saved-one"]);
    });
  }, 60_000);

  it("calls an imported exported const arrow through an operation link; it runs compiled", async () => {
    const built = await build(INTERPRETED, [
      {
        path: PAGE,
        source: `import { save } from "./server";
export default function App() { return <button id="save" onClick={() => save("one")}>Save</button>; }`,
      },
      server(`export const save = async (row: string): Promise<string> => "saved-" + row;`),
    ]);
    expect(built.client.units.get(PAGE)!.unit.crossHost).toEqual([
      expect.objectContaining({ localName: "save", entryId: `esm:${SERVER}#save` }),
    ]);
    expect(built.client.record.externalTargets).toEqual([]);

    await withRenderedClient(built, async ({ host, calls }) => {
      click(host, "save");
      expect(await Promise.all(calls)).toEqual(["saved-one"]);
    });
  }, 60_000);

  it("reads an imported server query through a query link; it runs compiled", async () => {
    const built = await build(INTERPRETED, [
      {
        path: PAGE,
        source: `import { query } from "@solidjs/router";
import { list } from "./server";
const rows = query(list, "imported-rows");
export default function App() { return <button id="list" onClick={() => rows()}>List</button>; }`,
      },
      // GET wraps a function only outside a module-level "use server" module.
      {
        path: SERVER,
        source: `"use esm";\nimport { GET } from "@solidjs/web/server-functions";\nexport const list = GET(async (): Promise<string[]> => { "use server"; return ["a"]; });`,
      },
    ]);
    const source = built.derived.nativeRouterQueryReferences!.serverReferences.find(
      (row) => row.exportName === "list",
    )!;
    expect(source.transport).toBe("query");
    const unit = built.client.units.get(PAGE)!.unit;
    expect(unit.crossHost).toEqual([
      expect.objectContaining({
        localName: "list",
        serverModulePath: SERVER,
        call: { kind: "query", queryId: unit.queries[0]!.queryId },
      }),
    ]);
    expect(unit.queries).toEqual([
      expect.objectContaining({
        sourceServerReferenceId: source.serverReferenceId,
        routerKey: "imported-rows",
      }),
    ]);
    expectCompiledServer(built);

    await withRenderedClient(built, async ({ host, calls, querySources }) => {
      // Without the link the source argument was the compiled module scope's absent entry (undefined).
      expect(querySources).toEqual(["function"]);
      click(host, "list");
      expect(await Promise.all(calls)).toEqual([["a"]]);
    });
  }, 60_000);
});
