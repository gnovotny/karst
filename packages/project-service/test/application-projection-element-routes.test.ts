/**
 * Helm's element facts and catalog routes through the browser gateway, over a real source target
 * host and coordinator on an in-memory project whose batches and catalog the project's real filler
 * serves, as `application-projection-routes.test.ts` builds it. One stack for the element and
 * catalog reads: it saves an instance and an assembly once, then every case reads the saved head.
 * The local preview slots read an interpreted project whose served release is the client
 * NF record its head's files prepare, as a release compiles it.
 */
import { createAuthoringGateway } from "./helpers/author-gateway.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { authoredSiteRoster, type AuthoredSiteAddress } from "@karst/atlas";
import {
  acceptedSourceAuthorImportableMembership,
  deriveAuthenticatedAuthoredSiteRows,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  APPLICATION_PROJECTION_PATHS_V1,
  parseApplicationProjectionReplyV1,
  type ApplicationProjectionPathV1,
} from "@karst/helm/projection-protocol";
import {
  AUTHORING_RESULT_LIMITS_V2,
  authoringResultMcpWrapperBytes,
} from "@karst/authoring-surface/authoring-results-v2";
import { ownApplicationWriteRequestV1 } from "@karst/authoring-surface/application-projection-contract";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import { ownRetainedApplicationBatchV1 } from "../src/application-write.js";
import { createApplicationProjectionPortV1 } from "../src/application-projection-port.js";
import { canonicalJson } from "../src/atomic-store.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";

import { createAuthoringEvents } from "../src/authoring-events.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
  type SourceTargetAdapterV1,
} from "../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import { createSourceTargetToolSurfaceV1 } from "@karst/authoring-surface/source-target-tools";
import { prepareApplicationClient } from "@karst/client-compiler/session-compile";
import type { PreparedNfRecord } from "@karst/nf-interpreter";
import {
  localLiteralCandidateV1,
  nodeAtPath,
  type LocalLiteralSlotV1,
  type CatalogRecordV1,
  type NormNode,
} from "@karst/nf-core";
import { catalogRecordsOfModulesV1 } from "@karst/nf-transform";
import { changedModulesV1 } from "../src/catalog-record-writes.js";
import { BoolLit, JsxText, StrLit, Unary } from "@karst/nf-core/nodes";

type Sources = readonly { readonly path: string; readonly source: string }[];
const target = { kind: "project" } as const;
const head = {
  sessionId: "projection-element-routes",
  walEpoch: "epoch",
  seq: 0,
  projectId: `npr2_b3:${"c".repeat(32)}`,
} as const;

// Home is the page at `/` of App's Router table, which CRUD's pages join.
const APP_SOURCE = `import { For, Show } from "solid-js";
import { createRouter } from "@solidjs/router";
import { Card } from "./card";
import { Badge } from "../lib/badge";
const rows = ["a", "b"];
const Pill = (props: { label: string }) => <u>{props.label}</u>;
const Left = (props: { left: string }) => <s>{props.left}</s>, Right = (props: { right: number }) => <q>{props.right}</q>;
function Home(props: { extra: Record<string, string> }) {
  return <main>
    <h1 class="title" tabIndex={2} hidden onClick={() => rows.length}>Projects</h1>
    <section id="s" {...props.extra}></section>
    <p><b>bold</b> text</p>
    <For each={rows}>{row => <i>{row}</i>}</For>
    <Show when={rows.length > 0} fallback={<em>none</em>}><span>shown</span></Show>
    <Card title="one" />
    <Card title="two" />
    <Pill label="pill" />
    <Left left="l" />
    <Right right={1} />
    <>frag</>
    <Badge />
  </main>;
}
const Router = createRouter({ routes: [{ path: "/", component: Home }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`;
const APP: Sources = [
  { path: "src/app.tsx", source: APP_SOURCE },
  {
    path: "src/card.tsx",
    source:
      'export function Card(props: { title: string; tone?: "info" | "warn" }) { return <article><h2>{props.title}</h2></article>; }\n',
  },
  { path: "lib/badge.tsx", source: "export function Badge() { return <b>badge</b>; }\n" },
  {
    path: "src/template.tsx",
    source:
      'import { hole } from "karst/templates";\nexport function Panel() { return <aside>{hole<string>("label")}</aside>; }\n',
  },
  // Its one element's text alone is over the model's MCP result bound.
  {
    path: "src/big.tsx",
    source: `export function Big() { return <pre>${"x".repeat(70_000)}</pre>; }\n`,
  },
  // Its description alone puts the catalog list and its read over the model's MCP result bound.
  {
    path: "src/wide.tsx",
    source: `import { hole } from "karst/templates";\n/** ${"wide ".repeat(14_000)}*/\nexport function Wide() { return <aside>{hole<string>("label")}</aside>; }\n`,
  },
];

type Routing = { readonly directory: string; readonly pages: "files" };
// The project's record store: the adapter stores the records a batch names before it saves.
const RECORDS = new Map<string, CatalogRecordV1>();
const catalogRecords = (digest: string) => RECORDS.get(digest);
const normOf = (sources: Sources, routing?: Routing) =>
  normalizeProjectSourcesForDerive(sources, {
    catalogRecords,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    nodeBuiltinImports: "admitted",
    ...(routing === undefined ? {} : { routing }),
  });

const origin = "http://127.0.0.1:3000";
const clientId = `pbc1_${"a".repeat(32)}` as const;
const bytes = (value: string) => new TextEncoder().encode(value);
const shell = new ProjectShellAssets({
  javascript: bytes("shell js"),
  stylesheet: bytes("shell css"),
  uiStylesheet: bytes("panel css"),
  graphJavascript: bytes("export class Graph {}"),
  highlighterJavascript: bytes("highlight js"),
  sansFontLatin: new Uint8Array([1]),
  sansFontLatinExt: new Uint8Array([2]),
  programRuntimeJavascript: bytes("program runtime js"),
});

interface HarnessOptions {
  readonly sources?: Sources;
  /** The project's default executor on both hosts (default `esm`). */
  readonly executor?: "esm" | "interpreter";
  readonly routing?: Routing;
  /**
   * Serve the release the head's files prepare to the element route, without the units of
   * `withhold` (a release that did not issue them). Absent: the route has no served release.
   */
  readonly served?: { readonly withhold: readonly string[] };
}

/** One project, its real host and filler behind the gateway's projection routes. */
async function harness(options: HarnessOptions = {}) {
  const executor = options.executor ?? "esm";
  const { routing } = options;
  let files = options.sources ?? APP;
  let norm = await normOf(files, routing);
  let seq = 0;
  const basis = (): SourceTargetBasisV1 => ({
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: {
        acceptedRevisionId: `apr2_b3:${seq.toString(16).padStart(32, "a")}`,
        acceptedRecordId: `aprr3_b3:${seq.toString(16).padStart(32, "b")}`,
      },
      head: { ...head, seq },
      derivationContextId: `dc1_b3:${"d".repeat(32)}`,
    },
  });
  const snapshotOf = () => (basis() as Extract<SourceTargetBasisV1, { kind: "project" }>).snapshot;
  const loaded = () => ({
    kind: "loaded",
    value: {
      ...snapshotOf().accepted,
      head: { ...head, seq },
      derivationAuthority: { derivationContextId: snapshotOf().derivationContextId },
      admissionConfiguration: {
        defaultExecutor: { client: executor, server: executor },
        interpreterProfile: "relaxed",
      },
    },
    material: {
      source: {
        files: files.map((file) => ({
          path: file.path,
          bytes: new TextEncoder().encode(file.source),
        })),
      },
    },
  });
  const filler = createProjectTemplateFillerV1({
    templates: {
      library: libraryTemplateRecords(),
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    },
    entryModule: "src/app.tsx",
    currentSnapshot: snapshotOf,
    normalize: (sources: Sources) => normOf(sources, routing),
    acceptedNormProject: async () => ({ kind: "available", project: norm }),
    history: {
      readCatalogRecords: (digests: readonly string[]) =>
        new Map(digests.flatMap((d) => (RECORDS.has(d) ? [[d, RECORDS.get(d)!] as const] : []))),
      readHistoryPage: () => Promise.reject(new Error("no accepted history")),
      loadAcceptedRevision: async () => loaded() as never,
    },
  });
  const roster = () =>
    authoredSiteRoster({
      revision: 1,
      head: { ...head, seq },
      rows: deriveAuthenticatedAuthoredSiteRows(norm),
    });
  const adapter: SourceTargetAdapterV1 = {
    snapshot: async () => ({
      entryModule: target.kind === "project" ? "src/app.tsx" : null,
      target,
      basis: basis(),
      files,
      context: files,
      roster: roster(),
      comments: norm.files.flatMap((file) =>
        file.sourceComments === undefined ? [] : [file.sourceComments],
      ),
      norm,
    }),
    allowsWrite: () => true,
    prepare: async () => ({ kind: "prepared", plan: {} }),
    save: async (plan) => {
      files = (plan as { files: Sources }).files;
      norm = await normOf(files, routing);
      seq += 1;
      return { kind: "saved", basis: basis() };
    },
    lookupInvocation: async () => ({ kind: "absent" }),
    savesSince: async () => null,
    heads: async () => null,
    ended: async () => null,
    confirmationPlan: (plan) => plan,
    prepareBatch: async (batch, observed) => {
      if (observed.basis.kind !== "project") throw new Error("project only");
      const set = await filler.applyBatch(
        {
          kind: "project",
          snapshot: observed.basis.snapshot,
          batch: ownRetainedApplicationBatchV1(JSON.parse(JSON.stringify(batch))),
        },
        norm,
      );
      if (set.kind !== "applied")
        return set.kind === "unchanged"
          ? set
          : {
              kind: "refused",
              diagnostics: set.diagnostics,
              ...(set.entries === undefined ? {} : { entries: set.entries }),
            };
      for (const [digest, record] of catalogRecordsOfModulesV1(
        changedModulesV1(set.executed.outcome),
      ))
        RECORDS.set(digest, record);
      return {
        kind: "prepared",
        plan: { files: set.files } as never,
        modules: set.modules,
        entries: set.entries,
      };
    },
    // The model's template_read: a template read of the filler's catalog session of the head.
    templates: async (query, observed) => {
      if (observed.basis.kind !== "project" || query.kind !== "read")
        throw new Error("project template reads only");
      const catalog = await filler.catalog({ kind: "project", snapshot: observed.basis.snapshot });
      if ("kind" in catalog) return { kind: "refused", diagnostics: catalog.diagnostics };
      const read = catalog.read(query.template, {});
      if (read.kind === "refused") return read;
      const { template, description, slots, diagnostics } = read;
      return { kind: "read", template, description, slots, diagnostics };
    },
    // The project target's application catalog: the filler's catalog session of the head (a recipe read derives the application).
    applicationCatalog: async (observed) => {
      if (observed.basis.kind !== "project") throw new Error("project only");
      const catalog = await filler.catalog({ kind: "project", snapshot: observed.basis.snapshot });
      if ("kind" in catalog) return { kind: "refused", diagnostics: catalog.diagnostics };
      const owned = catalog.ownedDeclarations(),
        listed = catalog.instances({ kind: "list" }),
        assemblies = catalog.instances({ kind: "assembly-list" });
      if (owned.kind !== "owned" || listed.kind !== "listed" || assemblies.kind !== "assemblies") {
        throw new Error(JSON.stringify([owned, listed, assemblies]));
      }
      return {
        kind: "available",
        catalog: {
          owned: owned.declarations,
          instances: listed.instances,
          assemblies: assemblies.assemblies,
        },
      };
    },
  };
  const coordinator = createSourceTargetAuthoringCoordinatorV1({
    target,
    adapter,
    backing: createMemorySourceTargetAuthoringBackingV1(),
  });
  const host = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
  // The head's client NF record, prepared once per head as a release prepares it.
  let prepared: { readonly seq: number; readonly prepared?: PreparedNfRecord } | undefined;
  const program = () => {
    if (prepared?.seq !== seq) {
      const preparedRecord = prepareApplicationClient({
        project: norm,
        defaults: {
          defaultExecutor: { client: executor, server: executor },
          interpreterProfile: "relaxed",
          ...(routing === undefined ? {} : { routing }),
        },
        ssr: false,
        entry: "src/app.tsx#App",
        installedLibraryIdOf: () => `b3:${"1".repeat(32)}`,
      });
      prepared = { seq, ...(preparedRecord === undefined ? {} : { prepared: preparedRecord }) };
    }
    return prepared.prepared;
  };
  const { served } = options;
  const port = createApplicationProjectionPortV1({
    host,
    writer: { beginUnlessOthersHold: async () => true, end: async () => undefined },
    templates: () => filler,
    source: {} as never,
    ...(served === undefined
      ? {}
      : {
          servedUnit: (snapshot, path) => {
            if (canonicalJson(snapshot) !== canonicalJson(snapshotOf())) return undefined;
            const unit = served.withhold.includes(path) ? undefined : program()?.units.get(path);
            return unit === undefined
              ? undefined
              : { unitId: unit.id, moduleId: unit.unit.moduleId };
          },
        }),
  });
  const gateway = createAuthoringGateway({
    events: createAuthoringEvents(() => undefined),
    browserOrigin: `${origin}/`,
    shell,
    mintClientId: () => clientId,
    projection: () => port,
  });
  const ready = gateway.handle(
    new Request(`${origin}/`, {
      headers: { host: "127.0.0.1:3000", [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
    }),
  );
  const post = async (path: ApplicationProjectionPathV1, value: unknown) => {
    await ready;
    const response = await gateway.handle(
      new Request(`${origin}${path}`, {
        method: "POST",
        body: JSON.stringify(value),
        headers: {
          host: "127.0.0.1:3000",
          origin,
          [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
          "content-type": "application/json",
        },
      }),
    );
    const text = await response.text();
    return {
      status: response.status,
      bytes: bytes(text).byteLength,
      body: parseApplicationProjectionReplyV1(path, JSON.parse(text)) as any,
    };
  };
  let writes = 0;
  /** One `application_write` batch through the host, as the agent's tool saves it. */
  const write = async (operations: readonly object[]) => {
    const result = await host.mutate(target, {
      operation: "application-write",
      applicationWrite: ownApplicationWriteRequestV1({ operations }),
      routable: true,
      context: {
        revision: 1,
        transport: "mcp",
        invocationId: `ati1_b3:${(++writes).toString(16).padStart(32, "0")}`,
        attachment: { revision: 1, client: "other", key: "conversation" },
      },
    });
    if (result.status !== "saved") throw new Error(JSON.stringify(result));
    return result.application!.entries as readonly any[];
  };
  /** The address of the element of `path` whose source starts with `opening` (after `within`), at the current head. */
  const address = (path: string, opening: string, within?: string): AuthoredSiteAddress => {
    const source = files.find((file) => file.path === path)!.source;
    const from = within === undefined ? 0 : source.indexOf(within);
    const at = roster();
    const row = at.rows.find(
      (candidate) =>
        candidate.kind === "element" &&
        candidate.span.start >= from &&
        (candidate.ref.container.kind === "module"
          ? candidate.ref.container.modulePath
          : candidate.ref.container.declaration.modulePath) === path &&
        source.startsWith(opening, candidate.span.start),
    );
    if (row === undefined) throw new Error(`no element ${opening} in ${path}`);
    return { rosterId: at.rosterId, ref: row.ref };
  };
  const surface = createSourceTargetToolSurfaceV1({ host });
  let calls = 0;
  /** One call of the model's tool `name` over the same host: its structured result. */
  const tool = async (name: string, args: Record<string, unknown>) =>
    (
      (await surface.call(
        name,
        { target, ...args },
        {
          revision: 1,
          transport: "mcp",
          invocationId: `ati1_b3:${(++calls).toString(16).padStart(32, "f")}`,
          attachment: { revision: 1, client: "other", key: "conversation" },
        },
      )) as { readonly structuredContent: Record<string, any> }
    ).structuredContent;
  return {
    post,
    write,
    tool,
    address,
    basis,
    source: (path: string) => files.find((file) => file.path === path)!.source,
    /** The head's source NF of `path`. */
    module: (path: string) => norm.files.find((file) => file.path === path)!.nf,
    /** The unit the head's client NF record issued for `path`. */
    unit: (path: string) => program()?.units.get(path),
    close: () => filler.close(),
  };
}

const { element, catalog } = APPLICATION_PROJECTION_PATHS_V1;

describe("element and catalog routes", () => {
  let h: Awaited<ReturnType<typeof harness>>;
  let before: AuthoredSiteAddress;
  let instance: string;
  let assembly: string;
  let part: string;
  beforeAll(async () => {
    h = await harness();
    before = h.address("src/app.tsx", "<h1");
    const created = await h.write([
      {
        kind: "instance.create",
        template: { project: { path: "src/template.tsx", export: "Panel" } },
        fills: { label: { kind: "literal", value: "Hi" } },
        placement: {
          kind: "jsx",
          parent: { kind: "component", path: "src/app.tsx", name: "Home" },
          placement: { kind: "last" },
        },
      },
    ]);
    instance = created[0].instance.id;
    const crud = await h.write([
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "clients",
          fields: [{ name: "name", type: "text", required: true }],
          titleField: "name",
        },
      },
    ]);
    assembly = crud[0].assembly.id;
    part = crud[0].assembly.parts.record.id;
  }, 120_000);
  afterAll(async () => {
    await h?.close();
  });

  const facts = async (path: string, opening: string, within?: string) => {
    const reply = await h.post(element, { address: h.address(path, opening, within) });
    expect(reply, JSON.stringify(reply.body)).toMatchObject({
      status: 200,
      body: { revision: 1, outcome: "element", basis: h.basis() },
    });
    return reply.body.element;
  };

  test("an element's attributes, spread, content and holder, by object address or handle", async () => {
    const h1 = await facts("src/app.tsx", "<h1");
    expect(h1).toEqual({
      address: h.address("src/app.tsx", "<h1"),
      tag: { kind: "intrinsic", tag: "h1" },
      attributes: [
        { name: "class", spreadAfter: false, value: "string", text: "title" },
        { name: "tabIndex", spreadAfter: false, value: "number", number: 2 },
        { name: "hidden", spreadAfter: false, value: "boolean", boolean: true },
        { name: "onClick", spreadAfter: false, value: "expression" },
      ],
      spread: false,
      content: { kind: "text", text: "Projects" },
      holder: { kind: "element", parent: h.address("src/app.tsx", "<main") },
      writable: true,
      executor: "esm",
      renderScope: { scope: "once" },
      slots: [],
    });
    // A spread after an attribute may supply it; no children is none, mixed children other.
    expect(await facts("src/app.tsx", "<section")).toMatchObject({
      spread: true,
      attributes: [{ name: "id", spreadAfter: true, value: "string", text: "s" }],
      content: { kind: "none" },
    });
    expect(await facts("src/app.tsx", "<p>")).toMatchObject({
      spread: false,
      content: { kind: "other" },
    });
    // A fragment's child is held by the fragment; a component's returned root by nothing an edit can place beside.
    expect(await facts("src/card.tsx", "<article")).toMatchObject({ holder: { kind: "other" } });
    const { formatAuthoredSiteHandle } = await import("@karst/atlas");
    const byHandle = await h.post(element, {
      address: formatAuthoredSiteHandle(h.address("src/app.tsx", "<h1")),
    });
    expect(byHandle.body.element).toEqual(h1);
  });

  test("each render scope, an unwritable module, and the definition of a project and an unknown tag", async () => {
    expect(await facts("src/app.tsx", "<i>")).toMatchObject({
      renderScope: { scope: "repeated", reason: "loop" },
      repeating: { itemRoot: true },
    });
    expect(await facts("src/card.tsx", "<h2")).toMatchObject({
      renderScope: { scope: "repeated", reason: "uses" },
    });
    expect(await facts("src/app.tsx", "<em")).toMatchObject({
      renderScope: { scope: "unknown", reason: "handed" },
    });
    expect(await facts("src/app.tsx", "<span")).toMatchObject({ renderScope: { scope: "once" } });
    expect(await facts("lib/badge.tsx", "<b>")).toMatchObject({ writable: false });
    expect(await facts("src/app.tsx", '<Card title="one"')).toMatchObject({
      tag: { kind: "project", tag: "Card", component: { path: "src/card.tsx", name: "Card" } },
      definition: {
        path: "src/card.tsx",
        name: "Card",
        signature: {
          parameters: ['props: { title: string; tone?: "info" | "warn" }'],
          async: false,
          exported: true,
        },
      },
    });
    const pill = await facts("src/app.tsx", "<Pill");
    expect(pill.definition).toEqual({
      path: "src/app.tsx",
      name: "Pill",
      signature: { parameters: ["props: { label: string }"], async: false, exported: false },
    });
    // Each declarator of a statement that declares two components has its own signature.
    expect((await facts("src/app.tsx", "<Left")).definition).toEqual({
      path: "src/app.tsx",
      name: "Left",
      signature: { parameters: ["props: { left: string }"], async: false, exported: false },
    });
    expect((await facts("src/app.tsx", "<Right")).definition?.signature.parameters).toEqual([
      "props: { right: number }",
    ]);
    // An intrinsic tag has no definition; neither has a package component.
    expect(await facts("src/app.tsx", "<h1")).not.toHaveProperty("definition");
    const loop = await facts("src/app.tsx", "<For");
    expect(loop.tag).toEqual({ kind: "unknown", tag: "For" });
    expect(loop).not.toHaveProperty("definition");
  });

  test("an element inside an instance names it as instance, the instance's reference as mount", async () => {
    // The instance placed in Home lives in its own module in src/components/; Home holds its use.
    const inside = await facts("src/components/panel.tsx", "<aside");
    expect(inside).toMatchObject({ instance });
    expect(inside).not.toHaveProperty("mount");
    const reference = h.source("src/app.tsx").match(/<(Panel\w*) \/>/u)?.[1];
    expect(reference, h.source("src/app.tsx")).toBeDefined();
    const mounted = await facts("src/app.tsx", `<${reference!}`);
    expect(mounted).toMatchObject({ mount: instance, tag: { kind: "project", tag: reference } });
    expect(mounted).not.toHaveProperty("instance");
  });

  test("another roster's address refuses KST_SOURCE_TARGET_STALE, a fragment KST_SOURCE_OPERATION_INAPPLICABLE jsx-form, a malformed or non-element address KST_SOURCE_REQUEST_INVALID", async () => {
    expect(await h.post(element, { address: before })).toMatchObject({
      status: 409,
      body: {
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_TARGET_STALE",
            fault: "user",
            repair: { id: "reread-source-basis", params: { reason: "unknown-roster" } },
          },
        ],
      },
    });
    expect(await h.post(element, { address: h.address("src/app.tsx", "<>") })).toMatchObject({
      status: 409,
      body: {
        diagnostics: [
          {
            code: "KST_SOURCE_OPERATION_INAPPLICABLE",
            repair: { id: "fix-source-operation", params: { reason: "jsx-form" } },
          },
        ],
      },
    });
    for (const address of ["not an address", { rosterId: "x" }]) {
      expect(await h.post(element, { address })).toMatchObject({
        status: 400,
        body: {
          diagnostics: [
            { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "address" } } },
          ],
        },
      });
    }
    expect(await h.post(element, { address: before, extra: 1 })).toMatchObject({
      status: 400,
      body: { diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] },
    });
  });

  test("the list carries each template's placements: a family part, a collection preset, a page template and a component", async () => {
    const listed = await h.post(catalog, { query: { kind: "list" } });
    expect(listed).toMatchObject({
      status: 200,
      body: { outcome: "catalog", basis: h.basis(), result: { kind: "listed" } },
    });
    const { templates, blueprints, recipes } = listed.body.result;
    const row = (name: string) =>
      templates.find((candidate: any) => candidate.template.library === name);
    expect(row("FieldCase")).toMatchObject({
      placements: [],
      partOf: [{ template: "FieldSwitch" }],
    });
    expect(row("Collection")).toMatchObject({
      collection: expect.any(Object),
      placements: ["new-module"],
    });
    expect(row("CollectionPage")).toMatchObject({
      page: { kind: "collection" },
      placements: ["route"],
    });
    expect(row("RecordList")).toMatchObject({
      placements: ["route", "new-module", "existing-module", "jsx"],
    });
    expect(row("RecordList")).not.toHaveProperty("partOf");
    // A row names the slots a create must fill; a read serves the whole slot list.
    expect(row("RecordList").requiredSlots).toEqual(["collection", "titleField", "presentation"]);
    expect(row("RecordList")).not.toHaveProperty("slots");
    // The project's own template is listed with its placements; blueprints and recipes beside them.
    expect(
      templates.find((candidate: any) => candidate.template.project?.export === "Panel"),
    ).toMatchObject({ placements: ["route", "new-module", "existing-module", "jsx"] });
    expect(blueprints.map((entry: any) => entry.blueprint)).toContain("CRUD");
    expect(recipes.map((entry: any) => entry.recipe)).toContain("TaskArea");
  });

  test("element and catalog replies over the model's MCP result bound are served whole; the model's template_read refuses", async () => {
    const limit = AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes;
    const wide = { project: { path: "src/wide.tsx", export: "Wide" } };
    const listed = await h.post(catalog, { query: { kind: "list" } });
    expect(listed.status).toBe(200);
    expect(listed.bytes).toBeGreaterThan(limit);
    expect(authoringResultMcpWrapperBytes(listed.body)).toBeGreaterThan(limit);
    expect(
      listed.body.result.templates.find((row: any) => row.template.project?.export === "Wide")
        .description,
    ).toBe("wide ".repeat(14_000).trim());
    const read = await h.post(catalog, { query: { kind: "read", template: wide } });
    expect(read, JSON.stringify(read.body).slice(0, 500)).toMatchObject({
      status: 200,
      body: { outcome: "catalog", result: { kind: "read", template: wide } },
    });
    expect(read.bytes).toBeGreaterThan(limit);
    const big = await h.post(element, { address: h.address("src/big.tsx", "<pre") });
    expect(big, JSON.stringify(big.body).slice(0, 500)).toMatchObject({
      status: 200,
      body: { outcome: "element", basis: h.basis() },
    });
    expect(big.bytes).toBeGreaterThan(limit);
    // The model's own read of the same template keeps the bound.
    const modelRead = await h.tool("template_read", { template: wide });
    expect(modelRead, JSON.stringify(modelRead.diagnostics)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_READ_TOO_LARGE",
          repair: { id: "narrow-read", params: { reason: "result-bytes", limit } },
        },
      ],
    });
  });

  test("a template read under partial fills, a blueprint and a recipe read", async () => {
    const unfilled = await h.post(catalog, {
      query: { kind: "read", template: { library: "RecordList" } },
    });
    expect(unfilled, JSON.stringify(unfilled.body)).toMatchObject({
      status: 200,
      body: { result: { kind: "read", template: { library: "RecordList" } } },
    });
    const slot = (reply: typeof unfilled, id: string) =>
      reply.body.result.slots.find((candidate: any) => candidate.id === id);
    expect(slot(unfilled, "collection").candidates).toContainEqual(
      expect.objectContaining({ value: "clients" }),
    );
    expect(slot(unfilled, "titleField")).toMatchObject({ waitingFor: ["collection"] });
    const partial = await h.post(catalog, {
      query: {
        kind: "read",
        template: { library: "RecordList" },
        fills: { collection: { kind: "literal", value: "clients" } },
      },
    });
    expect(partial, JSON.stringify(partial.body)).toMatchObject({
      status: 200,
      body: { result: { kind: "read", diagnostics: [] } },
    });
    expect(slot(partial, "titleField")).not.toHaveProperty("waitingFor");
    expect(slot(partial, "titleField").candidates).toContainEqual(
      expect.objectContaining({ value: "name" }),
    );
    // A fill of a slot the template does not have refuses.
    expect(
      await h.post(catalog, {
        query: {
          kind: "read",
          template: { library: "RecordList" },
          fills: { nope: { kind: "literal", value: 1 } },
        },
      }),
    ).toMatchObject({
      status: 409,
      body: { diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] },
    });

    const blueprint = await h.post(catalog, {
      query: { kind: "read-blueprint", blueprint: "CRUD" },
    });
    expect(blueprint, JSON.stringify(blueprint.body)).toMatchObject({
      status: 200,
      body: { result: { kind: "blueprint", blueprint: "CRUD", targets: expect.any(Array) } },
    });
    expect(blueprint.body.result.params.map((param: any) => param.name)).toContain("collection");
    expect(blueprint.body.result.parts).toContainEqual(expect.objectContaining({ part: "record" }));
    expect(blueprint.body.result).not.toHaveProperty("templates");

    const recipe = await h.post(catalog, { query: { kind: "read-recipe", recipe: "TaskArea" } });
    expect(recipe, JSON.stringify(recipe.body)).toMatchObject({
      status: 200,
      body: { result: { kind: "recipe", recipe: "TaskArea", area: expect.any(Object) } },
    });
    expect(recipe.body.result).not.toHaveProperty("entries");
    const expanded = await h.post(catalog, {
      query: { kind: "read-recipe", recipe: "TaskArea", params: {} },
    });
    expect(expanded.body.result.entries.length).toBeGreaterThan(0);
    expect(expanded.body.result.keys).toEqual(expect.any(Object));
  });

  test("an instance and an assembly read by id; queries the catalog tools refuse refuse here too", async () => {
    expect(await h.post(catalog, { query: { kind: "instance", id: instance } })).toMatchObject({
      status: 200,
      body: {
        result: {
          kind: "instance",
          instance: { record: { id: instance }, root: { path: "src/components/panel.tsx" } },
        },
      },
    });
    expect(await h.post(catalog, { query: { kind: "instance", id: part } })).toMatchObject({
      status: 200,
      body: {
        result: { kind: "instance", instance: { assembly: { id: assembly, part: "record" } } },
      },
    });
    expect(await h.post(catalog, { query: { kind: "assembly", id: assembly } })).toMatchObject({
      status: 200,
      body: {
        result: {
          kind: "assembly",
          assembly: {
            id: assembly,
            blueprint: { name: "CRUD" },
            parts: { record: { state: "present", instance: part } },
          },
        },
      },
    });
    expect((await h.post(catalog, { query: { kind: "instance", id: "i:missing" } })).status).toBe(
      409,
    );
    for (const query of [
      { kind: "search" },
      { kind: "list", extra: 1 },
      { kind: "instance" },
      { kind: "read", template: { nope: 1 } },
      { kind: "read-blueprint", blueprint: "" },
    ]) {
      expect(await h.post(catalog, { query })).toMatchObject({
        status: 400,
        body: {
          diagnostics: [
            {
              code: "KST_SOURCE_REQUEST_INVALID",
              repair: { params: { component: "helm-projection" } },
            },
          ],
        },
      });
    }
  });
});

const SLOT_APP: Sources = [
  {
    path: "src/app.tsx",
    source: `import { Saver } from "./saver";
import { Old } from "./old";
import { Card } from "./card";
import { Router } from "./router";
export default function App(props: { extra: Record<string, string> }) {
  const name = () => "n";
  return <main>
    <h1 class="title" tabIndex={-2}>Quarterly</h1>
    <button disabled={false} hidden>Go</button>
    <section {...props.extra} title="s">spread</section>
    <a href={name()}>link</a>
    <input title="field" />
    <p>many <b>parts</b></p>
    <Saver />
    <Old />
    <Card />
    <Router />
  </main>;
}
`,
  },
  // The inline-server view rewrites this module.
  {
    path: "src/saver.tsx",
    source:
      'export function Saver() { const save = async (value: string): Promise<string> => { "use server"; return value; }; return <button title="s" onClick={() => save("x")}>Save</button>; }\n',
  },
  {
    path: "src/old.tsx",
    source: '"use esm";\nexport function Old() { return <p title="o">old</p>; }\n',
  },
  {
    path: "src/card.tsx",
    source:
      '"use interpreter";\nexport function Card() { return <article title="c">card</article>; }\n',
  },
  // The file-routes view rewrites the module that imports `virtual:file-routes`.
  {
    path: "src/router.tsx",
    source:
      'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\nimport { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\nexport function Nav() { return <nav title="n">Home</nav>; }\n',
  },
  {
    path: "src/routes/index.tsx",
    source: 'export default function Home() { return <section title="h">Home</section>; }\n',
  },
];

describe("local preview slots", () => {
  let s: Awaited<ReturnType<typeof harness>>;
  beforeAll(async () => {
    s = await harness({
      sources: SLOT_APP,
      executor: "interpreter",
      routing: { directory: "src/routes", pages: "files" },
      served: { withhold: ["src/card.tsx"] },
    });
  }, 120_000);
  afterAll(async () => {
    await s?.close();
  });

  const facts = async (path: string, opening: string) => {
    const reply = await s.post(element, { address: s.address(path, opening) });
    expect(reply, JSON.stringify(reply.body)).toMatchObject({
      status: 200,
      body: { revision: 1, outcome: "element", basis: s.basis() },
    });
    return reply.body.element;
  };
  /** The node each slot's path names in its served unit's module NF. */
  const nodesOf = (path: string, slots: readonly { readonly path: readonly number[] }[]) => {
    const unit = s.unit(path)!;
    return slots.map((slot) => nodeAtPath(unit.node, slot.path) as NormNode);
  };

  test("an interpreted h1's literal attributes and text and a button's booleans carry slots of the served unit at their literal nodes", async () => {
    const unit = s.unit("src/app.tsx")!;
    // The served unit is the source module itself.
    expect(unit.unit.moduleId).toBe(s.module("src/app.tsx").id);
    const ids = { moduleId: unit.unit.moduleId, unitId: unit.id };
    const h1 = await facts("src/app.tsx", "<h1");
    expect(h1.slots).toEqual([
      {
        target: { kind: "attribute", name: "class" },
        kind: "string",
        ...ids,
        path: expect.any(Array),
      },
      {
        target: { kind: "attribute", name: "tabIndex" },
        kind: "number",
        ...ids,
        path: expect.any(Array),
      },
      { target: { kind: "text" }, kind: "text", ...ids, path: expect.any(Array) },
    ]);
    const [title, tabIndex, text] = nodesOf("src/app.tsx", h1.slots);
    expect(StrLit.is(title!) && StrLit.value(title!)).toBe("title");
    // A negative number is `-` on its literal; the slot names the whole value.
    expect(Unary.is(tabIndex!) && Unary.op(tabIndex!)).toBe("-");
    expect(JsxText.is(text!) && JsxText.text(text!)).toBe("Quarterly");

    const button = await facts("src/app.tsx", "<button");
    expect(button.slots).toEqual([
      {
        target: { kind: "attribute", name: "disabled" },
        kind: "boolean",
        ...ids,
        path: expect.any(Array),
      },
      {
        target: { kind: "attribute", name: "hidden" },
        kind: "boolean",
        ...ids,
        path: expect.any(Array),
      },
      { target: { kind: "text" }, kind: "text", ...ids, path: expect.any(Array) },
    ]);
    const [disabled, hidden, go] = nodesOf("src/app.tsx", button.slots);
    expect(BoolLit.is(disabled!) && BoolLit.value(disabled!)).toBe("false");
    // A bare attribute is `{true}` in NF.
    expect(BoolLit.is(hidden!) && BoolLit.value(hidden!)).toBe("true");
    expect(JsxText.is(go!) && JsxText.text(go!)).toBe("Go");
    // The builder accepts every slot the reply offers, on the served unit.
    const values = {
      string: { kind: "string", text: "x" },
      number: { kind: "number", number: 3 },
      boolean: { kind: "boolean", boolean: true },
      text: { kind: "text", text: "Hi" },
    } as const;
    const offered: readonly LocalLiteralSlotV1[] = [...h1.slots, ...button.slots];
    for (const slot of offered)
      expect(
        localLiteralCandidateV1({ unit: unit.unit, node: unit.node }, slot, values[slot.kind]),
      ).toMatchObject({ ok: true });
    // A file-route page the view does not rewrite keeps its own unit.
    const page = await facts("src/routes/index.tsx", "<section");
    expect(page.slots).toEqual([
      {
        target: { kind: "attribute", name: "title" },
        kind: "string",
        moduleId: s.module("src/routes/index.tsx").id,
        unitId: s.unit("src/routes/index.tsx")!.id,
        path: expect.any(Array),
      },
      expect.objectContaining({ target: { kind: "text" } }),
    ]);
  });

  test("none for a compiled module, a directive module the release did not issue, an inline-server and a file-routes module", async () => {
    // Compiled: `use esm` under an interpreted default; the release issues no unit.
    expect(s.unit("src/old.tsx")).toBeUndefined();
    expect(await facts("src/old.tsx", "<p")).toMatchObject({ executor: "esm", slots: [] });
    // Its directive says interpreted; the served release did not issue it, and only that is authority.
    expect(await facts("src/card.tsx", "<article")).toMatchObject({
      executor: "interpreter",
      slots: [],
    });
    // Issued, but from a module the view rewrote: its unit's moduleId is not the source NF's.
    for (const [path, opening] of [
      ["src/saver.tsx", "<button"],
      ["src/router.tsx", "<nav"],
    ] as const) {
      expect(s.unit(path)!.unit.moduleId).not.toBe(s.module(path).id);
      expect(await facts(path, opening)).toMatchObject({ executor: "interpreter", slots: [] });
    }
  });

  test("none for a spread, an expression value, and content none or other", async () => {
    expect(await facts("src/app.tsx", "<section")).toMatchObject({ spread: true, slots: [] });
    // The expression `href` has none; the sole text child has one.
    const link = await facts("src/app.tsx", "<a");
    expect(link.slots.map((slot: any) => slot.target)).toEqual([{ kind: "text" }]);
    // Content none: a literal attribute but no text slot.
    const input = await facts("src/app.tsx", "<input");
    expect(input.content).toEqual({ kind: "none" });
    expect(input.slots.map((slot: any) => slot.target)).toEqual([
      { kind: "attribute", name: "title" },
    ]);
    expect(await facts("src/app.tsx", "<p>")).toMatchObject({
      content: { kind: "other" },
      slots: [],
    });
  });
});
