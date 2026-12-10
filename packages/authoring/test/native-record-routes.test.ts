import { describe, expect, it } from "vitest";
import {
  nativeFactsViewV1,
  nativeRouteProjectionV1,
  nativeRouteRoutingOfProjectV1,
  normalizeProjectModules,
  type NativeFactsProjectV1,
  type NormFile,
} from "@karst/nf-transform";
import type { RoutingConfigurationV1 } from "@karst/nf-core";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import { hashCanonicalId } from "@karst/crypto";
import {
  nativeRecordRouteDiagnosticsV1,
  nativeRecordRouteRowsV1,
  nativeRouteRecordV1,
} from "../src/native-record-routes.js";
import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import { deriveColdProjectFacts } from "../src/project-revision-preparer.js";
import { normalizeOptionsForDerive } from "../src/project-derive.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../src/publish.js";
import { context } from "./project-preparation-fixture.js";
import { asReleaseImageId } from "@karst/atlas";
import type { EcosystemBundleBuilder } from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import { currentOwnerCompilerFactsV1 } from "../src/project-revision-preparer-join.js";
import { clientEcosystemBuilderFixture } from "./fixtures.js";
import {
  catalogRecordDigestV1,
  instanceMarkerBodyV1,
  type CatalogRecordV1,
  type CatalogRecordResolverV1,
} from "@karst/nf-core";

const SCHEMA =
  'import { collection } from "karst/db";\n' +
  'export const People = collection("people", { name: { type: "text" } });\n' +
  'export const Staff = collection("staff", { name: { type: "text" } });\n';
const PAGE = { kind: "component" as const, path: "app/main.tsx", name: "Page" };
const PAGE_RECORDS = new Map<string, CatalogRecordV1>();
const catalogRecords: CatalogRecordResolverV1 = (digest) => PAGE_RECORDS.get(digest);
/** A RecordPage catalog instance whose `collection` fill is `collection`. */
const recordPage = (collection: string) => {
  const record = {
    id: "i:page",
    item: "library:RecordPage",
    version: `v:${"a".repeat(32)}`,
    seal: `b3:${"b".repeat(32)}`,
    fills: { collection: { kind: "literal", value: collection } },
  } as unknown as CatalogRecordV1;
  const digest = catalogRecordDigestV1(record);
  PAGE_RECORDS.set(digest, record);
  return (
    `/** ${instanceMarkerBodyV1("i:page", digest)} */\n` +
    "export function Page() { return <main />; }\n"
  );
};
const main = (routes: string, page = "export function Page() { return <main />; }\n") =>
  'import { createRouter } from "@solidjs/router";\n' +
  page +
  "export function Shell(props: { children?: any }) { return <div>{props.children}</div>; }\n" +
  `const Router = createRouter({ routes: ${routes} });\n` +
  "export default function App() { return <Router>{(props) => props.children}</Router>; }\n";

async function normalized(
  routes: string,
  options: { readonly schema?: string; readonly page?: string } = {},
) {
  const project = await normalizeProjectModules(
    [
      { path: "app/main.tsx", source: main(routes, options.page) },
      { path: "app/schema.ts", source: options.schema ?? SCHEMA },
    ],
    { catalogRecords, ...normalizeOptionsForDerive() },
  );
  return project.files;
}
/** The project's NF as the gate's facts carry it. */
const derived = (files: readonly NormFile[]) => ({
  files: files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
});
/** The record readers over the shared route projection the gate computes once per preparation. */
function projectionOf(project: NativeFactsProjectV1, routing?: RoutingConfigurationV1) {
  const view = nativeFactsViewV1(project);
  const paths = project.files.map((file) => file.path);
  return nativeRouteProjectionV1({
    view,
    paths,
    ...nativeRouteRoutingOfProjectV1(view, paths, routing, "test-project"),
  });
}
const rowsOf = (project: NativeFactsProjectV1, routing?: RoutingConfigurationV1) =>
  nativeRecordRouteRowsV1(project, projectionOf(project, routing));
const diagnose = (project: NativeFactsProjectV1, routing?: RoutingConfigurationV1) =>
  nativeRecordRouteDiagnosticsV1(project, projectionOf(project, routing));
const check = async (routes: string, options?: Parameters<typeof normalized>[1]) =>
  diagnose(derived(await normalized(routes, options)));

describe("record route reader", () => {
  it("reads info.record of each route object, with every full path a shared subtree has", async () => {
    const files = await normalized(
      '[{ path: "/people/:id", component: Page, info: { title: "Person", record: "people" } },' +
        ' { path: "/admin", component: Shell, children: [{ path: "staff/:id", component: Page, info: { record: "staff" } }] },' +
        ' { path: "/about", component: Page, info: { title: "About" } }]',
    );
    const rows = rowsOf(derived(files));
    expect(rows.map((row) => [row.fullPaths, row.record])).toEqual([
      [["/people/:id"], { kind: "literal", record: "people" }],
      [["/admin/staff/:id"], { kind: "literal", record: "staff" }],
    ]);
    const module = files.find((file) => file.path === rows[0]!.at.path)!.nf;
    expect(nativeRouteRecordV1(module, rows[0]!.at.occurrence)).toEqual({
      kind: "literal",
      record: "people",
    });
    const shared = await normalized(
      '[{ path: "/a", component: Shell, children: [SUB] }, { path: "/b", component: Shell, children: [SUB] }]',
      {
        page: 'const SUB = { path: ":id", component: Page, info: { record: "people" } };\nexport function Page() { return <main />; }\n',
      },
    );
    expect(rowsOf(derived(shared)).map((row) => row.fullPaths)).toEqual([["/a/:id", "/b/:id"]]);
  });

  it("admits an :id-only record route over a declared collection, and leaves routes without info.record unchecked", async () => {
    expect(
      await check('[{ path: "/people/:id", component: Page, info: { record: "people" } }]'),
    ).toEqual([]);
    // A route without a static full path is left to Router admission's own refusal.
    const dynamic = derived(
      await normalized('[{ path: P, component: Page, info: { record: "persons" } }]', {
        page: 'const P = "/people/:id";\nexport function Page() { return <main />; }\n',
      }),
    );
    expect(rowsOf(dynamic)).toMatchObject([
      { fullPaths: [], record: { kind: "literal", record: "persons" } },
    ]);
    expect(diagnose(dynamic)).toEqual([]);
    expect(
      await check(
        '[{ path: "/orgs/:org/people/:id", component: Page }, { path: "/x/:slug", component: Shell }]',
      ),
    ).toEqual([]);
  });
});

describe("record route admission (KST_ROUTE_RECORD_NOT_STATIC–KST_ROUTE_RECORD_MISMATCH)", () => {
  it("refuses an info.record that is not a literal, including one written through a reference, with KST_ROUTE_RECORD_NOT_STATIC", async () => {
    for (const [routes, page] of [
      [
        '[{ path: "/people/:id", component: Page, info: { record: NAME } }]',
        'const NAME = "people";\n',
      ],
      [
        '[{ path: "/people/:id", component: Page, info: INFO }]',
        'const INFO = { record: "people" };\n',
      ],
      [
        '[{ path: "/people/:id", component: Page, info: { ...INFO } }]',
        'const INFO = { record: "people" };\n',
      ],
    ] as const) {
      expect(
        await check(routes, { page: `${page}export function Page() { return <main />; }\n` }),
        routes,
      ).toEqual([
        {
          code: "KST_ROUTE_RECORD_NOT_STATIC",
          fault: "user",
          message: expect.any(String),
          file: "app/main.tsx",
          repair: {
            id: "fix-route-record",
            params: { path: "/people/:id", reason: "non-literal" },
          },
        },
      ]);
    }
  });

  it("refuses a full path without exactly one required parameter with KST_ROUTE_RECORD_PATH_INVALID, under a parameterised parent too", async () => {
    for (const [routes, path] of [
      ['[{ path: "/people", component: Page, info: { record: "people" } }]', "/people"],
      ['[{ path: "/people/:id?", component: Page, info: { record: "people" } }]', "/people/:id?"],
      [
        '[{ path: "/orgs/:org", component: Shell, children: [{ path: "people/:id", component: Page, info: { record: "people" } }] }]',
        "/orgs/:org/people/:id",
      ],
    ] as const) {
      expect(await check(routes), routes).toEqual([
        expect.objectContaining({
          code: "KST_ROUTE_RECORD_PATH_INVALID",
          repair: { id: "fix-route-record", params: { path, reason: "path", record: "people" } },
        }),
      ]);
    }
  });

  it("admits a record route whose one parameter is a unique text field, such as /recipes/:slug, and refuses any other parameter as key-field", async () => {
    const schema = (slug: string) =>
      'import { collection } from "karst/db";\n' +
      `export const People = collection("people", { name: { type: "text" }, slug: ${slug} });\n`;
    const route = (param: string) =>
      `[{ path: "/people/:${param}", component: Page, info: { record: "people" } }]`;
    expect(
      await check(route("slug"), {
        schema: schema('{ type: "text", required: true, unique: true }'),
      }),
    ).toEqual([]);
    for (const [param, slug] of [
      ["slug", '{ type: "text", required: true }'],
      ["slug", '{ type: "number", unique: true }'],
      ["personId", '{ type: "text", unique: true }'],
    ] as const) {
      const refused = await check(route(param), { schema: schema(slug) });
      expect(refused, `${param} ${slug}`).toEqual([
        expect.objectContaining({
          code: "KST_ROUTE_RECORD_PATH_INVALID",
          message: `route /people/:${param} declares info.record "people", but its parameter :${param} is neither :id nor a unique text field of people`,
          repair: {
            id: "fix-route-record",
            params: { path: `/people/:${param}`, reason: "key-field", record: "people", param },
          },
        }),
      ]);
    }
  });

  it("refuses an unknown collection with KST_ROUTE_RECORD_UNKNOWN_COLLECTION, also after the collection is removed, and admits either repair", async () => {
    const routes = '[{ path: "/people/:id", component: Page, info: { record: "people" } }]';
    expect(await check(routes.replace('"people" }', '"persons" }'))).toEqual([
      expect.objectContaining({
        code: "KST_ROUTE_RECORD_UNKNOWN_COLLECTION",
        repair: {
          id: "retarget-route-record",
          params: { path: "/people/:id", record: "persons", collections: ["people", "staff"] },
        },
      }),
    ]);
    // The routes module is unchanged; removing the collection from the schema refuses the revision.
    const removed = await normalized(routes, {
      schema: SCHEMA.replace(/export const People[^\n]*\n/u, ""),
    });
    expect(diagnose(derived(removed))).toEqual([
      expect.objectContaining({
        code: "KST_ROUTE_RECORD_UNKNOWN_COLLECTION",
        repair: {
          id: "retarget-route-record",
          params: { path: "/people/:id", record: "people", collections: ["staff"] },
        },
      }),
    ]);
    for (const operation of [
      { kind: "route.record" as const, component: PAGE },
      { kind: "route.record" as const, component: PAGE, record: "staff" },
    ]) {
      const repaired = applyNfOperationsV1({
        catalogRecords,
        files: removed,
        operations: [operation],
      });
      if (repaired.kind !== "applied") throw new Error(JSON.stringify(repaired));
      expect(diagnose(derived(repaired.files)), JSON.stringify(operation)).toEqual([]);
    }
  });

  it("refuses a RecordPage instance route whose info.record differs from its collection fill with KST_ROUTE_RECORD_MISMATCH", async () => {
    const routes = '[{ path: "/people/:id", component: Page, info: { record: "staff" } }]';
    expect(await check(routes, { page: recordPage("people") })).toEqual([
      expect.objectContaining({
        code: "KST_ROUTE_RECORD_MISMATCH",
        repair: {
          id: "fix-route-record",
          params: {
            path: "/people/:id",
            reason: "record-page",
            record: "staff",
            collection: "people",
          },
        },
      }),
    ]);
    expect(await check(routes, { page: recordPage("staff") })).toEqual([]);
  });

  it("refuses at the compiler gate before preparing any owner", async () => {
    const signal = new AbortController().signal;
    const encode = (source: string) => new TextEncoder().encode(source);
    const app = encode(
      main('[{ path: "/people/:id", component: Page, info: { record: "persons" } }]'),
    );
    const { facts } = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: {
          revision: 1,
          files: [
            { path: "app/main.tsx", kind: "module", bytes: app },
            { path: "app/schema.ts", kind: "module", bytes: encode(SCHEMA) },
          ],
        },
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      signal,
    );
    const provider = createProjectOwnerProviderV1({
      projectId: "record-route-admission",
      tenantId: "record-route-admission",
      activationId: hashCanonicalId("b3:", app),
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      clientPorts: {
        publish: async () => {
          throw new Error("publication must not run");
        },
      },
      sourceRosterHead: () => {
        throw new Error("roster preparation must not run");
      },
    });
    expect(await provider.prepare(facts, signal)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ROUTE_RECORD_UNKNOWN_COLLECTION",
          repair: {
            id: "retarget-route-record",
            params: { path: "/people/:id", record: "persons" },
          },
        },
      ],
    });
  });
});

describe("file-route record routes", () => {
  const routing: RoutingConfigurationV1 = { directory: "src/routes", pages: "files" };
  const page = "export default function Page() { return <main />; }\n";
  async function fileProject(files: Readonly<Record<string, string>>) {
    const project = await normalizeProjectModules(
      Object.entries({
        "src/router.ts":
          'import { createRouter } from "@solidjs/router"; import { fileRoutes } from "@solidjs/router/fs"; ' +
          'import { pageRoutes } from "virtual:file-routes"; export const Router = createRouter({ routes: fileRoutes(pageRoutes) });',
        "src/schema.ts": SCHEMA,
        ...files,
      }).map(([path, source]) => ({ path, source })),
      {
        catalogRecords,
        ...normalizeOptionsForDerive(),
        admitsVehicleSpecifier: () => true,
      },
    );
    return { facts: derived(project.files), routes: routing };
  }

  it("reads info.record from the route configuration with the file route's full path", async () => {
    const { facts, routes } = await fileProject({
      "src/routes/people/[id].tsx": 'export const route = { info: { record: "people" } };\n' + page,
      "src/routes/staff/[id].tsx": page,
      "src/routes/about.tsx": 'export const route = { info: { title: "About" } };\n' + page,
    });
    expect(rowsOf(facts, routes).map((row) => [row.at.path, row.fullPaths, row.record])).toEqual([
      ["src/routes/people/[id].tsx", ["/people/:id"], { kind: "literal", record: "people" }],
    ]);
    expect(diagnose(facts, routes)).toEqual([]);
  });

  it("checks file routes like declared ones, and refuses a configuration it cannot read", async () => {
    const { facts, routes } = await fileProject({
      "src/routes/people/[slug].tsx":
        'export const route = { info: { record: "people" } };\n' + page,
      "src/routes/teams/[id].tsx": 'export const route = { info: { record: "teams" } };\n' + page,
      "src/routes/staff/[id].tsx":
        'import { defineFileRoute } from "@solidjs/router/fs";\nconst config = { info: { record: "staff" } };\n' +
        'export const route = defineFileRoute("/staff/:id", config);\n' +
        page,
    });
    expect(
      diagnose(facts, routes)
        .map((row) => [row.code, row.file])
        .sort(),
    ).toEqual([
      ["KST_ROUTE_RECORD_NOT_STATIC", "src/routes/staff/[id].tsx"],
      ["KST_ROUTE_RECORD_PATH_INVALID", "src/routes/people/[slug].tsx"],
      ["KST_ROUTE_RECORD_UNKNOWN_COLLECTION", "src/routes/teams/[id].tsx"],
    ]);
  });
});

describe("record route admission on a warm edit", () => {
  /** Fixture ecosystem builder that also names the installed candidate emission persists. */
  async function installedEcosystemBuilder(): Promise<EcosystemBundleBuilder> {
    const baseBuilder = await clientEcosystemBuilderFixture();
    const installedGraphIdentity = `b3:${"a".repeat(32)}` as const;
    return Object.assign((options: Parameters<EcosystemBundleBuilder>[0]) => baseBuilder(options), {
      library: baseBuilder.library,
      installedGraphIdentity,
      candidateFor(
        options: Parameters<EcosystemBundleBuilder>[0],
        module: Awaited<ReturnType<EcosystemBundleBuilder>>,
      ) {
        return {
          revision: 1 as const,
          installedGraphIdentity,
          ecosystemCandidateDigest: hashCanonicalId("b3:", new TextEncoder().encode(module.hash)),
          sortedRequestedSpecifiers: sourceOnlyRequestedEcosystemSpecifiers(options.specifiers),
          baseClientLibraryHash: options.libraryHash as `b3:${string}`,
          ecosystemModuleHash: module.hash as `b3:${string}`,
          ecosystemModuleUrl: module.url,
        };
      },
    });
  }
  const signal = () => new AbortController().signal;
  const factsFor = async (routes: string, schema = SCHEMA) =>
    (
      await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: {
            revision: 1,
            files: [
              ["app/main.tsx", main(routes)],
              ["app/schema.ts", schema],
            ].map(([path, source]) => ({
              path: path!,
              kind: "module" as const,
              bytes: new TextEncoder().encode(source),
            })),
          },
          assets: { revision: 1, assets: [] },
          derivationContext: context(),
        },
        signal(),
      )
    ).facts;
  const ROUTES =
    '[{ path: "/", component: Shell }, { path: "/people/:id", component: Page, info: { record: "people" } }]';

  it.each([
    {
      label: "removing the collection the route names",
      routes: ROUTES,
      schema: SCHEMA.replace(/export const People[^\n]*\n/u, ""),
      affected: "app/schema.ts",
      code: "KST_ROUTE_RECORD_UNKNOWN_COLLECTION",
      params: { path: "/people/:id", record: "people", collections: ["staff"] },
    },
    {
      label: "moving the route under a parameterised parent",
      schema: SCHEMA,
      affected: "app/main.tsx",
      code: "KST_ROUTE_RECORD_PATH_INVALID",
      routes:
        '[{ path: "/", component: Shell }, { path: "/orgs/:org", component: Shell, children: [{ path: "people/:id", component: Page, info: { record: "people" } }] }]',
      params: { path: "/orgs/:org/people/:id", reason: "path", record: "people" },
    },
  ])(
    "refuses $label through affected owner preparation",
    async ({ routes, schema, affected, code, params }) => {
      const provider = createProjectOwnerProviderV1({
        projectId: "record-route-warm",
        tenantId: "record-route-warm",
        activationId: `b3:${"a".repeat(64)}`,
        linkedProfile: BOUNDED_SERVER_NF_PROFILE,
        preferredModule: "app/main.tsx",
        clientEcosystemBuilder: await installedEcosystemBuilder(),
        clientPorts: {
          publish: async (modules) => ({
            imageId: asReleaseImageId(
              hashCanonicalId(
                "b3:",
                new TextEncoder().encode(modules.map((module) => module.hash).join("\0")),
              ),
            ),
          }),
        },
        sourceRosterHead: (projectId) => ({
          sessionId: "record-route-warm",
          walEpoch: "epoch",
          seq: 1,
          projectId,
        }),
      });
      const beforeFacts = await factsFor(ROUTES);
      const prepared = await provider.prepare(beforeFacts, signal());
      if (prepared.kind !== "prepared")
        throw new Error(`opening was not prepared: ${JSON.stringify(prepared)}`);
      const opening = await provider.emit(beforeFacts, prepared.prepared, signal());
      if (opening.kind !== "prepared") throw new Error("opening was not emitted");
      const prospective = await factsFor(routes, schema);
      expect(
        await provider.prepareAffected!(
          {
            beforeFacts,
            before: opening.owners,
            prospective,
            affectedPaths: [affected],
            currentEntryChanged: false,
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              [affected],
              opening.owners.client.entry,
              () => {},
            ),
            observe() {},
          },
          signal(),
        ),
      ).toMatchObject({ kind: "refused", diagnostics: [{ code, repair: { params } }] });
    },
    60_000,
  );
});
