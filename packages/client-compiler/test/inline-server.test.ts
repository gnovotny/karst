import { expect, it, vi } from "vitest";
// @ts-expect-error jsdom supplies no declarations in this workspace.
import { JSDOM } from "jsdom";
import * as solid from "solid-js";
import * as web from "@solidjs/web";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defineInterpretedSlots,
  interpretedGraphOf,
} from "@karst/client-runtime/application-client";
import {
  createClientInterpreterInstance,
  installInterpreterInstance,
} from "@karst/client-runtime/shared-client-adapter";
import {
  decode,
  decodeNfRecordV1,
  encode,
  decodeNfUnitV1,
  serverRoutePathOf,
} from "@karst/nf-core";
import {
  deriveProject,
  normalizedSourceFileForDerivedV1,
} from "../../authoring/src/project-derive";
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
import { interpretedRecordOf, interpretedRoutesOf } from "../../app-host/test/fixtures/nf";
import { clientInputForRevision } from "../src/compile/client-input";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import { installClientExecution } from "../../client-runtime/src/image/install";
import { interpretedClientTransportOfLaneInputV1 } from "../src/compile/interpreted-client-transport";

const defaults = {
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const;
const pins = { programId: "inline-server", activationId: "inline-server" };
const path = "app/main.tsx";
const source = `import { currentUser } from "karst/auth";
export default function App() {
  const first = async (value: string): Promise<string> => { "use server"; await 0; return currentUser().id + value; };
  const second = async (value: string): Promise<string> => { "use server"; await 0; return currentUser().id + value; };
  return <main><button id="first" onClick={() => first("one")}>First</button><button id="second" onClick={() => second("two")}>Second</button></main>;
}`;
const derive = (text: string) =>
  deriveProject([{ path, source: text }], { routing: undefined, artifactPins: pins });

it("runs distinct inline occurrences from client transport through the interpreted server worker", async () => {
  const derived = await derive(source);
  const references = derived.nativeServerReferences!.references;
  expect(references).toHaveLength(2);
  expect(new Set(references.map((row) => row.declarationId)).size).toBe(1);
  expect(new Set(references.map((row) => row.callableId)).size).toBe(2);
  expect(new Set(references.map((row) => row.serverReferenceId)).size).toBe(2);
  const project = {
    files: derived.files.map(normalizedSourceFileForDerivedV1),
    autofixCount: 0,
    rewrites: [],
    classDegrades: [],
  };
  const original = JSON.stringify(project);
  const projectId = `npr2_b3:${"a".repeat(32)}` as const;
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    projectId,
    sessionId: "inline",
    walEpoch: "epoch",
    seq: 0,
  });
  const native = assembleNativeSolidDataOperations({
    operationReferences: derived.nativeServerReferences!,
    queryReferences: derived.nativeRouterQueryReferences!.serverReferences,
    queryCensus: derived.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: derived.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: `${path}#App`,
    }),
    routerActions: derived.nativeRouterActions!,
  });
  const transport = clientInputForRevision({
    routing: undefined,
    project,
    projectId,
    authoredSiteRoster: roster,
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataOperations: native,
  });
  const client = prepareApplicationClient({
    project,
    defaults,
    ssr: false,
    entry: transport.entry,
    transport: interpretedClientTransportOfLaneInputV1(transport),
    installedLibraryIdOf: () => `b3:${"1".repeat(32)}`,
  })!;
  // Full wire validation catches stale hashes and deduplication of equal authored sites.
  expect(() => decode(encode(client.units.get(path)!.node))).not.toThrow();
  expect(client.record.hostBindings.some((row) => row.specifier === "karst/auth")).toBe(false);
  expect(client.units.get(path)!.unit.crossHost.map((row) => row.call)).toEqual(
    references.map((row) => ({ kind: "operation", serverReferenceId: row.serverReferenceId })),
  );
  const artifact = await buildPartitionedVersionArtifact({
    project: derived,
    tenantId: "inline",
    profile: BOUNDED_SERVER_NF_PROFILE,
    admissionConfiguration: { ...defaults, ssr: false, candidateDiscoveryMode: "nf" },
    base: {
      modulePath: path,
      imports: derived.files[0]!.imports,
      nativeSolidDataOperations: native,
      serverOperations: derived.serverOperations,
    },
  });
  expect(artifact.routes).toEqual([]);
  expect(interpretedRoutesOf(artifact)).toHaveLength(2);
  expect(Object.keys(artifact.serverModules ?? {}).some((path) => path.endsWith("main.js"))).toBe(
    false,
  );
  expect(JSON.stringify(project)).toBe(original);
  expect(derived.files[0]!.module.source).toBe(source);

  const root = await mkdtemp(join(tmpdir(), "karst-inline-server-"));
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
  const store = installClientExecution();
  const host = document.createElement("div");
  document.body.appendChild(host);
  let dispose = () => {};
  try {
    const artifacts = new FsArtifactStore(root);
    const image = await artifacts.publish(artifact);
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
      library: { ...solid, ...web },
      importLibrary: async () => {
        throw new Error("unexpected client library");
      },
      store: store._$clientStore!,
      ref: store._$ref,
    });
    const calls: Array<{ reference: string; result: Promise<unknown> }> = [];
    defineInterpretedSlots(successor, store, {
      bindServerOperation:
        (binding) =>
        (...args: unknown[]) => {
          if (binding === null || typeof binding !== "object" || !("serverReferenceId" in binding))
            throw new Error("missing operation binding");
          const reference = references.find(
            (row) => row.serverReferenceId === binding.serverReferenceId,
          )!;
          const route = interpretedRoutesOf(artifact).find(
            (row) => row.path === serverRoutePathOf(reference.callableId),
          )!;
          if (route.handler.kind !== "nf") throw new Error("inline callable fell back to ESM");
          const result = executor.invoke(image, route.handler.id, args, {
            event: { url: "http://karst.test/_server", method: "POST", headers: [] },
            nowMs: 1234,
            currentUser: { id: "alice", name: "User", email: "user@example.test" },
          });
          calls.push({ reference: reference.serverReferenceId, result });
          return result;
        },
      bindManagedRouterAction: () => {
        throw new Error("unexpected action");
      },
      bindNativeRouterQuery: () => {
        throw new Error("unexpected query");
      },
    });
    dispose = web.render(() => store._$ref(`${path}#App`)({}) as Element, host);
    host.querySelector<HTMLButtonElement>("#first")!.click();
    host.querySelector<HTMLButtonElement>("#second")!.click();
    expect(new Set(calls.map((row) => row.reference)).size).toBe(2);
    expect(await Promise.all(calls.map((row) => row.result))).toEqual(["aliceone", "alicetwo"]);
  } finally {
    host.remove();
    dispose();
    store.dispose();
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
    dom.window.close();
    vi.unstubAllGlobals();
  }
});

it("keeps ordinary callable identities and versions under unrelated edits and versions a body edit", async () => {
  const before = (await derive(source)).nativeServerReferences!.references;
  const outside = (
    await derive(
      source
        .replace(">First<", ">Renamed<")
        .replace("export default function", "export const unrelated = 1;\nexport default function"),
    )
  ).nativeServerReferences!.references;
  expect(outside).toEqual(before);
  const changed = (
    await derive(source.replace("currentUser().id + value", 'currentUser().id + "changed" + value'))
  ).nativeServerReferences!.references;
  expect(changed.map((row) => row.callableId)).toEqual(before.map((row) => row.callableId));
  expect(
    changed.filter((row, index) => row.callableVersion !== before[index]!.callableVersion),
  ).toHaveLength(1);
});

it("honors explicit ESM and strict selection without falling back from interpreter refusal", async () => {
  const prepare = async (text: string) => {
    const derived = await derive(text);
    return prepareApplicationClient({
      project: {
        files: derived.files.map(normalizedSourceFileForDerivedV1),
        autofixCount: 0,
        rewrites: [],
        classDegrades: [],
      },
      defaults,
      ssr: false,
      entry: `${path}#App`,
      installedLibraryIdOf: () => `b3:${"1".repeat(32)}`,
    });
  };
  expect(await prepare(`"use esm";\n${source}`)).toBeUndefined();
  await expect(prepare(`"use strict-profile";\n${source}`)).rejects.toMatchObject({
    code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
  });
  await expect(
    prepare(source.replace("return <main>", "process.cwd(); return <main>")),
  ).rejects.toMatchObject({ code: "KST_EXECUTION_PROFILE_UNSUPPORTED" });
});

it("adds the first inline server calls to a running blank application in place, after a rolled-back attempt", async () => {
  const blank = "export default function App() { return <main>BLANK</main>; }";
  const calling = `export default function App() {
  const save = async (value: string): Promise<string> => { "use server"; return value; };
  return <main><button id="save" onClick={() => save("one")}>Save</button></main>;
}`;
  const projectId = `npr2_b3:${"a".repeat(32)}` as const;
  const programOf = async (text: string) => {
    const derived = await derive(text);
    const project = {
      files: derived.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: 0,
      rewrites: [],
      classDegrades: [],
    };
    const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
      projectId,
      sessionId: "inline",
      walEpoch: "epoch",
      seq: 0,
    });
    // The release's native data, as production supplies it beside the admitted references.
    const nativeSolidDataOperations = assembleNativeSolidDataOperations({
      operationReferences: derived.nativeServerReferences!,
      queryReferences: derived.nativeRouterQueryReferences!.serverReferences,
      queryCensus: derived.nativeRouterQueries!,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: derived.nativeSolidDataCompileWitness!,
        generatedRootEntrySlot: `${path}#App`,
      }),
      routerActions: derived.nativeRouterActions!,
    });
    const transport = clientInputForRevision({
      routing: undefined,
      project,
      projectId,
      authoredSiteRoster: roster,
      admittedServerReferences: derived.nativeServerReferences,
      nativeSolidDataOperations,
    });
    const prepared = prepareApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: transport.entry,
      transport: interpretedClientTransportOfLaneInputV1(transport),
      installedLibraryIdOf: () => `b3:${"1".repeat(32)}`,
    })!;
    return {
      recordId: prepared.id,
      record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
      units: new Map(
        [...prepared.units.values()].map((row) => [
          row.id,
          decodeNfUnitV1(row.bytes, { verify: "issuer" }),
        ]),
      ),
      crossHost: [...prepared.units.values()].flatMap((row) => row.unit.crossHost),
      references: derived.nativeServerReferences?.references ?? [],
    };
  };
  const before = await programOf(blank);
  const after = await programOf(calling);
  expect(before.crossHost).toEqual([]);
  expect(after.crossHost).toHaveLength(1);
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
  const store = installClientExecution();
  const host = document.createElement("div");
  document.body.appendChild(host);
  let dispose = () => {};
  const installation = (program: typeof before, previous?: typeof before) =>
    installInterpreterInstance({
      kind: "application",
      recordId: program.recordId,
      record: program.record,
      units: program.units,
      library: { ...solid, ...web },
      importLibrary: async () => {
        throw new Error("unexpected client library");
      },
      store: store._$clientStore!,
      ref: store._$ref,
      correspondence:
        previous === undefined
          ? null
          : { previous: previous.recordId, next: program.recordId, step: "accepted", breaks: [] },
    });
  const install = async (program: typeof before, previous?: typeof before) =>
    (await installation(program, previous)).successor;
  const calls: unknown[] = [];
  const ports = {
    bindServerOperation:
      (binding: unknown) =>
      (...args: unknown[]) => {
        calls.push({ binding, args });
        return Promise.resolve("saved");
      },
    bindManagedRouterAction: () => {
      throw new Error("unexpected action");
    },
    bindNativeRouterQuery: () => {
      throw new Error("unexpected query");
    },
  };
  // Slots define once; a successor moves the running graph, which the handle's view renders.
  const client = { _$define() {} };
  try {
    defineInterpretedSlots(await install(before), client, ports);
    const handle = interpretedGraphOf(store._$clientStore!).handle;
    dispose = web.render(() => handle.view(`${path}#App`, {}) as Element, host);
    expect(host.textContent).toBe("BLANK");

    // A reveal that fails after the in-place update applied restores the blank record and its
    // absent cross-host resolver; the running page keeps working.
    const failing = {
      _$define: () => {
        throw new Error("reveal failed");
      },
    };
    const attempt = await install(after, before);
    expect(() => defineInterpretedSlots(attempt, failing, ports)).toThrow("reveal failed");
    solid.flush();
    expect(host.textContent).toBe("BLANK");

    // The same successor installs in place, without reload, and its server call reaches transport.
    const installed = await installation(after, before);
    defineInterpretedSlots(installed.successor, client, ports);
    solid.flush();
    expect(handle.lastUpdate).toMatchObject({ ok: true });
    host.querySelector<HTMLButtonElement>("#save")!.click();
    expect(calls).toMatchObject([
      { binding: { serverReferenceId: after.references[0]!.serverReferenceId }, args: ["one"] },
    ]);

    // An instance whose record has cross-host rows still refuses a missing resolver up front.
    const { prepared } = installed;
    const unresolved = createClientInterpreterInstance({
      web: prepared.web,
      execution: prepared.execution,
      hostRegistry: prepared.registry,
      multipleViews: true,
      view: prepared.view,
      profile: prepared.profile,
      identity: { activationId: "bare", revisionId: "bare" },
      resolveEnvironment: () => {
        throw new Error("unexpected environment read");
      },
      resolveExternal: () => {
        throw new Error("unexpected external read");
      },
      onFailure: () => {},
    });
    expect(unresolved).toMatchObject({
      ok: false,
      failure: {
        cause: {
          code: "KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING",
          repair: { params: { reason: "resolver-missing" } },
        },
      },
    });
  } finally {
    host.remove();
    dispose();
    store.dispose();
    dom.window.close();
    vi.unstubAllGlobals();
  }
});
