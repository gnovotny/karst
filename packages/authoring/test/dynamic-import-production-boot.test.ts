import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { hashCanonicalId } from "@karst/crypto";
// @vitest-environment jsdom
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from "node:util";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { createInvocationTransportPort } from "@karst/client-runtime";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  asReleaseImageId,
  type AdmittedDynamicImportTable,
  type RevisionManifest,
} from "@karst/atlas";
import { MSG_KST_SERVER_TRANSPORT_UNAVAILABLE } from "@karst/server-operation";
import type { EmittedModule } from "@karst/client-compiler";

import { compileRevisionImage } from "../src/client-revision";
import { clientEcosystemBuilderFixture } from "./fixtures";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

// jsdom installs realm-local typed-array constructors while esbuild's native
// TextEncoder returns Node-realm bytes. The compiler correctly requires those
// two constructors to agree, so keep the compile lane on Node's pair while the
// mount itself remains a real jsdom HTMLElement.
Object.defineProperty(globalThis, "TextEncoder", { configurable: true, value: NodeTextEncoder });
Object.defineProperty(globalThis, "TextDecoder", { configurable: true, value: NodeTextDecoder });
Object.defineProperty(globalThis, "Uint8Array", {
  configurable: true,
  value: new NodeTextEncoder().encode("").constructor,
});

const REMOTE_SPECIFIER = "https://cdn.example.test/remote.js";
const IMAGE = asReleaseImageId(`b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);

interface ProductionClientExecutionContext {
  readonly _$import: (
    request: Readonly<{
      tableId: string;
      authoredSpecifier: string;
    }>,
  ) => Promise<unknown>;
  readonly projectNamespace: (id: string) => (() => unknown) | undefined;
}

interface ProductionLibraryNamespace {
  readonly bootClientRevision: (
    manifest: RevisionManifest,
    ports: Readonly<{
      moduleBroker: TestBroker;
      importModule: (url: string) => Promise<unknown>;
      mount: HTMLElement;
      invocation: ReturnType<typeof createInvocationTransportPort>;
      report: (
        diagnostic: Readonly<{
          code: string;
          message: string;
          params: Record<string, string>;
          fault: "user" | "system";
          repairId: string;
        }>,
      ) => void;
    }>,
  ) => Promise<Readonly<{ dispose?: () => void }>>;
  readonly currentClient: () => ProductionClientExecutionContext;
}

type AuthoredRequest = Parameters<ProductionClientExecutionContext["_$import"]>[0];
type ServedKind = "library" | "cold-revision" | "authored-dynamic";
type ServedRef = Readonly<{ url: string; hash: string; kind: ServedKind }>;
type BrokerCall = Readonly<{
  broker: object;
  phase: "served" | "authored";
  value: string;
}>;

interface TestBroker {
  readonly importServed: (ref: ServedRef) => Promise<unknown>;
  readonly importAuthored: (request: AuthoredRequest) => Promise<unknown>;
}

interface BootHarness {
  readonly broker: TestBroker;
  readonly calls: BrokerCall[];
  readonly host: HTMLElement;
  readonly boot: Promise<Readonly<{ dispose?: () => void }>>;
  readonly remoteEntry: AdmittedDynamicImportTable["entries"][number];
  readonly localEntry: AdmittedDynamicImportTable["entries"][number];
}

let manifest: RevisionManifest;
let published: ReadonlyMap<string, EmittedModule>;
let productionLibrary: ProductionLibraryNamespace;
let productionLibraryUrl: string;
const activeBoots: Array<Promise<Readonly<{ dispose?: () => void }>>> = [];

function dataModule(source: string): string {
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`;
}

async function contentModule(source: string): Promise<EmittedModule> {
  const bytes = new NodeTextEncoder().encode(source);
  const hash = hashCanonicalId("b3:", bytes);
  return Object.freeze({
    bytes,
    hash,
    url: `/m/${hash.replaceAll(":", "-")}.js`,
    map: new Uint8Array(),
  });
}

function tableEntry(authoredSpecifier: string): AdmittedDynamicImportTable["entries"][number] {
  const entry = manifest.authoredImportTables?.[0]?.entries.find(
    (candidate) => candidate.authoredSpecifier === authoredSpecifier,
  );
  if (entry === undefined) throw new Error(`fixture table has no ${authoredSpecifier}`);
  return entry;
}

function authoredTargetRefusal(
  table: AdmittedDynamicImportTable,
  authoredSpecifier: string,
): Error {
  return Object.assign(
    new Error(`KST_DYNAMIC_IMPORT_NOT_ADMITTED: authored import target is not admitted`),
    {
      code: "KST_DYNAMIC_IMPORT_NOT_ADMITTED" as const,
      fault: "user" as const,
      repair: Object.freeze({
        id: "choose-admitted-import-target" as const,
        params: Object.freeze({
          importer: table.importer,
          authoredSpecifier,
          tableId: table.tableId,
        }),
      }),
    },
  );
}

function failClosedInvocation(): ReturnType<typeof createInvocationTransportPort> {
  return createInvocationTransportPort(async () =>
    Object.freeze({
      ok: false,
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      fault: "system",
      message: MSG_KST_SERVER_TRANSPORT_UNAVAILABLE,
      repair: Object.freeze({
        id: "retry-after",
        params: Object.freeze({ phase: "pre-accept" }),
      }),
    }),
  );
}

function createHarness(): BootHarness {
  const table = manifest.authoredImportTables?.[0];
  if (table === undefined) throw new Error("fixture has no authored import table");
  const calls: BrokerCall[] = [];
  const host = document.createElement("div");
  document.body.appendChild(host);

  const library = manifest.library[0];
  if (library === undefined) throw new Error("fixture has no library");
  let broker!: TestBroker;
  const importServed = async (ref: ServedRef): Promise<unknown> => {
    calls.push(Object.freeze({ broker, phase: "served", value: ref.kind }));
    const module = published.get(ref.url);
    if (module === undefined) throw new Error(`published module missing: ${ref.url}`);
    if (module.hash !== ref.hash) throw new Error(`published module hash mismatch: ${ref.url}`);
    if (ref.kind === "library") return productionLibrary;
    let source = new NodeTextDecoder().decode(module.bytes);
    if (ref.kind === "cold-revision") {
      source = source.replaceAll(JSON.stringify(library.url), JSON.stringify(productionLibraryUrl));
    }
    return import(dataModule(source));
  };
  const importAuthored = async (request: AuthoredRequest): Promise<unknown> => {
    calls.push(
      Object.freeze({
        broker,
        phase: "authored",
        value: request.authoredSpecifier,
      }),
    );
    if (request.tableId !== table.tableId) throw new Error("authored import table is not admitted");
    const entry = table.entries.find(
      (candidate) => candidate.authoredSpecifier === request.authoredSpecifier,
    );
    if (entry === undefined) throw authoredTargetRefusal(table, request.authoredSpecifier);
    if (entry.target.kind === "module") return broker.importServed(entry.target.ref);
    const namespace = productionLibrary.currentClient().projectNamespace(entry.target.namespaceId);
    if (namespace === undefined) throw new Error("project namespace is not installed");
    return namespace();
  };
  broker = Object.freeze({ importServed, importAuthored });

  const refByUrl = new Map<string, ServedRef>([
    ...manifest.library.map(
      (ref) => [ref.url, Object.freeze({ ...ref, kind: "library" as const })] as const,
    ),
    [manifest.cold.url, Object.freeze({ ...manifest.cold, kind: "cold-revision" as const })],
  ]);
  const ports = {
    moduleBroker: broker,
    // This branch retains the earlier served-import name. The adapter still
    // enters the same broker; the exact overlay removes it.
    importModule: async (url: string) => {
      const ref = refByUrl.get(url);
      if (ref === undefined) throw new Error(`manifest has no boot ref ${url}`);
      return broker.importServed(ref);
    },
    mount: host,
    invocation: failClosedInvocation(),
    report: (
      diagnostic: Readonly<{
        code: string;
        message: string;
        params: Record<string, string>;
        fault: "user" | "system";
        repairId: string;
      }>,
    ) => {
      throw Object.assign(new Error(diagnostic.message), diagnostic);
    },
  };
  const boot = productionLibrary.bootClientRevision(manifest, ports);
  activeBoots.push(boot);

  return {
    broker,
    calls,
    host,
    boot,
    remoteEntry: tableEntry(REMOTE_SPECIFIER),
    localEntry: tableEntry("./lazy"),
  };
}

async function settleBoot(harness: BootHarness): Promise<void> {
  await harness.boot;
}

afterEach(async () => {
  for (const boot of activeBoots.splice(0)) {
    try {
      (await boot).dispose?.();
    } catch {
      // A failed boot owns no live lane state.
    }
  }
  document.body.replaceChildren();
});

beforeAll(async () => {
  const remote = await contentModule("export const remote = 9;\n");
  const project = await normalizeProjectModules(
    [
      {
        path: "app/lazy.tsx",
        source: "export const local = 7;\n",
      },
      { path: "app/later.tsx", source: "export const later = 8;\n" },
      {
        path: "app/rows.ts",
        source:
          'export interface Row { readonly n: number }\nexport const rows = 3;\nexport const label = "r";\n',
      },
      { path: "app/labels.ts", source: 'export { label } from "./rows";\n' },
      {
        path: "app/main.tsx",
        source: `import type { Row } from "./rows";
import type { label as Label } from "./labels";
export const first: Row = { n: 1 };
export const second: typeof Label = "s";
export const pick = (name: string) => import(name);
const LATER = "./later";
export function App(props: {}) {
  const local = () => import("./lazy");
  const remote = () => import("${REMOTE_SPECIFIER}");
  const later = () => import(LATER);
  return (
    <div>
      <button onClick={remote}>load</button>
      <button onClick={later}>later</button>
    </div>
  );
}\n`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const modules = new Map<string, EmittedModule>();
  manifest = await compileRevisionImage({
    project,
    projectId: "dynamic-production-boot",
    clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
    authenticatedModules: new Map([[REMOTE_SPECIFIER, remote]]),
    ports: {
      publish: async (emitted) => {
        for (const module of emitted) modules.set(module.url, module);
        return { imageId: IMAGE };
      },
    },
  });
  published = modules;
  const library = manifest.library[0];
  if (library === undefined) throw new Error("compiled manifest has no production library");
  const emittedLibrary = modules.get(library.url);
  if (emittedLibrary === undefined) throw new Error("production library was not published");
  productionLibraryUrl = dataModule(new NodeTextDecoder().decode(emittedLibrary.bytes));
  productionLibrary = (await import(productionLibraryUrl)) as ProductionLibraryNamespace;
});

describe("production dynamic import boot", () => {
  it("publishes every authenticated dynamic module while excluding it from the boot library", () => {
    const remote = tableEntry(REMOTE_SPECIFIER);
    expect(remote.target.kind).toBe("module");
    if (remote.target.kind !== "module") throw new Error("remote fixture is not a module target");
    expect(published.get(remote.target.ref.url)?.hash).toBe(remote.target.ref.hash);
    expect(manifest.library.map((ref) => ref.hash)).not.toContain(remote.target.ref.hash);
  });

  it("does not fetch a dynamic target during library and cold boot", async () => {
    const harness = createHarness();
    await settleBoot(harness);
    expect(harness.calls.map((call) => `${call.phase}:${call.value}`)).toEqual([
      "served:library",
      "served:cold-revision",
    ]);
  });

  it("routes the emitted authored import through the one boot broker", async () => {
    const harness = createHarness();
    await settleBoot(harness);
    const button = harness.host.querySelector("button") as
      | (HTMLButtonElement & {
          readonly _$$click?: () => Promise<unknown>;
        })
      | null;
    expect(button?._$$click).toBeTypeOf("function");
    const namespace = await button!._$$click!();
    expect(namespace).toMatchObject({ remote: 9 });
    expect(harness.calls.map((call) => `${call.phase}:${call.value}`)).toEqual([
      "served:library",
      "served:cold-revision",
      `authored:${REMOTE_SPECIFIER}`,
      "served:authored-dynamic",
    ]);
    expect(new Set(harness.calls.map((call) => call.broker))).toEqual(new Set([harness.broker]));
  });

  it("resolves a project namespace on demand without a served-module fetch", async () => {
    const harness = createHarness();
    await settleBoot(harness);
    if (harness.localEntry.target.kind !== "project-namespace") {
      throw new Error("local fixture is not a project namespace target");
    }
    await expect(
      harness.broker.importAuthored({
        tableId: manifest.authoredImportTables![0]!.tableId,
        authoredSpecifier: "./lazy",
      }),
    ).resolves.toEqual({ local: 7 });
    expect(harness.calls.filter((call) => call.value === "authored-dynamic")).toHaveLength(0);
  });

  it("loads a module a const specifier names, as its literal would", async () => {
    const harness = createHarness();
    await settleBoot(harness);
    expect(tableEntry("./later").target.kind).toBe("project-namespace");
    const button = harness.host.querySelectorAll("button")[1] as
      | (HTMLButtonElement & { readonly _$$click?: () => Promise<unknown> })
      | undefined;
    await expect(button!._$$click!()).resolves.toEqual({ later: 8 });
    expect(harness.calls.map((call) => `${call.phase}:${call.value}`)).toEqual([
      "served:library",
      "served:cold-revision",
      "authored:./later",
    ]);
  });

  it("loads by a computed specifier every export of a module a type-only import names", async () => {
    const harness = createHarness();
    await settleBoot(harness);
    await expect(
      harness.broker.importAuthored({
        tableId: manifest.authoredImportTables![0]!.tableId,
        authoredSpecifier: "./rows.ts",
      }),
    ).resolves.toEqual({ label: "r", rows: 3 });
  });

  it("refuses a computed import of a module that only re-exports", async () => {
    // Its namespace would omit the re-exported `label`, so the table has no entry for it.
    const harness = createHarness();
    await settleBoot(harness);
    await expect(
      harness.broker.importAuthored({
        tableId: manifest.authoredImportTables![0]!.tableId,
        authoredSpecifier: "./labels.ts",
      }),
    ).rejects.toMatchObject({ code: "KST_DYNAMIC_IMPORT_NOT_ADMITTED", fault: "user" });
  });

  it("preserves the broker's coded refusal for a target miss", async () => {
    const harness = createHarness();
    await settleBoot(harness);
    await expect(
      productionLibrary.currentClient()._$import({
        tableId: manifest.authoredImportTables![0]!.tableId,
        authoredSpecifier: "./missing",
      }),
    ).rejects.toMatchObject({
      code: "KST_DYNAMIC_IMPORT_NOT_ADMITTED",
      fault: "user",
      repair: {
        id: "choose-admitted-import-target",
        params: {
          importer: "app/main.tsx",
          authoredSpecifier: "./missing",
          tableId: manifest.authoredImportTables![0]!.tableId,
        },
      },
    });
  });
});
