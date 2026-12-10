import { describe, expect, test } from "vitest";
import {
  normalizeProjectSourcesForDerive,
  acceptedSourceAuthorImportableMembership,
} from "@karst/authoring/program-admission";
import { deriveNativeRouterTreeFromWitness, deriveProject } from "@karst/authoring";
import {
  executeProjectNfOperationsOnV1,
  projectCatalogMembershipV1,
} from "../src/project-nf-authoring.js";
import { DEFAULT_KARST_ENTRY_MODULE } from "../src/definition.js";
import { sourceTypePortV1 } from "../src/source-type-port.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import {
  applyNfOperationsV1,
  type NfFragmentNodeV1,
  type NfOperationsInputV1,
  type NfOperationV1,
} from "@karst/nf-transform/nf-operations";
import { issueTrustedNfOperandV1 } from "../../nf-transform/src/nf-operations/trusted.js";
import { FIXTURE_CATALOG_RECORDS } from "./catalog-record-fixture.js";

test("a page removal deletes the emptied module from the candidate files", async () => {
  const modules = [
    {
      path: DEFAULT_KARST_ENTRY_MODULE,
      source:
        'import { createRouter } from "@solidjs/router";\nimport { Page } from "./Page";\n' +
        "export function Home(){return <h1>Landing</h1>;}\n" +
        'const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/page", component: Page }] });\n' +
        "export default function App(){return <Router>{(props) => props.children}</Router>;}\n",
    },
    { path: "src/Page.tsx", source: "export function Page(){return <p>Page</p>;}\n" },
  ];
  const normalized = await normalizeProjectSourcesForDerive(modules, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    nodeBuiltinImports: "admitted",
  });
  const page = normalized.files.find((file) => file.path === "src/Page.tsx")!.nf.children[0]!;
  const result = executeProjectNfOperationsOnV1(
    {
      selector: {
        acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
      },
      sourceOwner: "project",
      modules,
      normalized,
    },
    [
      {
        kind: "route.remove",
        component: { kind: "component", path: "src/Page.tsx", name: "Page" },
      },
      { kind: "declaration.remove", target: { kind: "node", path: "src/Page.tsx", id: page.id } },
      { kind: "module.remove", path: "src/Page.tsx" },
    ],
    NO_CATALOG_RECORDS_V1,
  );
  expect(result.kind, JSON.stringify(result)).toBe("executed");
  if (result.kind !== "executed") return;
  expect(result.files.map((file) => file.path)).toEqual([DEFAULT_KARST_ENTRY_MODULE]);
  expect(result.files[0]!.source).not.toContain("Page");
});

test("the writable-path predicate bounds the paths a batch may write", async () => {
  const modules = [
    {
      path: DEFAULT_KARST_ENTRY_MODULE,
      source: "export function App(){return <h1>Landing</h1>;}\n",
    },
  ];
  const normalized = await normalizeProjectSourcesForDerive(modules, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    nodeBuiltinImports: "admitted",
  });
  const source = {
    selector: {
      acceptedRevisionId: `apr2_b3:${"a".repeat(32)}` as const,
      acceptedRecordId: `aprr3_b3:${"b".repeat(32)}` as const,
    },
    sourceOwner: "project" as const,
    modules,
    normalized,
  };
  const path = "areas/crm.area.ts";
  const operations = [
    { kind: "module.create" as const, path },
    {
      kind: "area.record.set" as const,
      module: { kind: "module" as const, path },
      record: { slug: "crm" },
    },
  ];
  expect(executeProjectNfOperationsOnV1(source, operations, NO_CATALOG_RECORDS_V1)).toMatchObject({
    kind: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: { params: { component: "source-target", path } },
      },
    ],
  });
  const result = executeProjectNfOperationsOnV1(
    source,
    operations,
    NO_CATALOG_RECORDS_V1,
    DEFAULT_KARST_ENTRY_MODULE,
    false,
    undefined,
    (written) => written.startsWith("src/") || written.startsWith("areas/"),
  );
  expect(result.kind, JSON.stringify(result)).toBe("executed");
  if (result.kind !== "executed") return;
  expect(result.files.find((file) => file.path === path)?.source).toBe(
    '/** @area-record {"slug":"crm"} */\n\nexport {};\n',
  );
});

test("the authority takes a printed run only when it applied the same files, operation objects and options", async () => {
  const modules = [
    {
      path: DEFAULT_KARST_ENTRY_MODULE,
      source:
        'import { createRouter } from "@solidjs/router";\n' +
        "export function Home(){return <h1>Landing</h1>;}\n" +
        'const Router = createRouter({ routes: [{ path: "/", component: Home }] });\n' +
        "export default function App(){return <Router>{(props) => props.children}</Router>;}\n",
    },
    { path: "src/Page.tsx", source: "export function Page(){return <p>Page</p>;}" },
  ];
  const normalized = await normalizeProjectSourcesForDerive(modules, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    nodeBuiltinImports: "admitted",
  });
  const source = {
    selector: {
      acceptedRevisionId: `apr2_b3:${"a".repeat(32)}` as const,
      acceptedRecordId: `aprr3_b3:${"b".repeat(32)}` as const,
    },
    sourceOwner: "project" as const,
    modules,
    normalized,
  };
  const hr: NfFragmentNodeV1 = {
    kind: "Element",
    atoms: ["hr"],
    children: [
      { kind: "AttrList", atoms: [], children: [] },
      { kind: "Missing", atoms: [], children: [] },
      { kind: "Missing", atoms: [], children: [] },
    ],
  };
  // A host-issued operand, so the run verifies `trusted`.
  const operations: NfOperationV1[] = [
    {
      kind: "route.create",
      path: "/tasks",
      component: { kind: "component", path: "src/Page.tsx", name: "Page" },
    },
    {
      kind: "jsx.insert",
      parent: { kind: "component", path: "src/Page.tsx", name: "Page" },
      placement: { kind: "last" },
      source: issueTrustedNfOperandV1([hr]),
    },
  ];
  const typeOf = sourceTypePortV1(normalized.files, undefined);
  // The input the authority builds below, field by field.
  const input: NfOperationsInputV1 = {
    files: normalized.files,
    operations,
    catalogRecords: NO_CATALOG_RECORDS_V1,
    entryPath: DEFAULT_KARST_ENTRY_MODULE,
    reprint: false,
    catalogMembership: projectCatalogMembershipV1(),
    typeOf,
  };
  const applied = applyNfOperationsV1(input);
  if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
  expect(applied.verification).toBe("trusted");
  const outcome = (ran: NfOperationsInputV1, given = operations) => {
    const result = executeProjectNfOperationsOnV1(
      source,
      given,
      NO_CATALOG_RECORDS_V1,
      DEFAULT_KARST_ENTRY_MODULE,
      false,
      undefined,
      undefined,
      typeOf,
      { input: ran, outcome: applied },
    );
    if (result.kind !== "executed") throw new Error(JSON.stringify(result));
    return result.outcome;
  };
  expect(outcome(input)).toBe(applied);
  // Operations equal by content are other objects: trust is the operand object's, so a copy whose
  // operand the host did not issue applies afresh and verifies `direct`.
  const copied = outcome(input, JSON.parse(JSON.stringify(operations)) as NfOperationV1[]);
  expect(copied).not.toBe(applied);
  expect(copied.verification).toBe("direct");
  expect(copied.changed.map((row) => row.text)).toEqual(applied.changed.map((row) => row.text));
  // Any other files array, operations or option applies afresh, to the same result here.
  for (const other of [
    { ...input, files: [...normalized.files] },
    { ...input, operations: [] },
    { ...input, catalogRecords: () => undefined },
    { ...input, entryPath: "src/main.tsx" },
    { ...input, reprint: true },
    { ...input, catalogMembership: new Set<string>() },
    { ...input, typeOf: sourceTypePortV1(normalized.files, undefined) },
    { ...input, routing: { pages: "files" } as NfOperationsInputV1["routing"] },
  ]) {
    const taken = outcome(other);
    expect(taken).not.toBe(applied);
    expect(taken.changed.map((row) => row.text)).toEqual(applied.changed.map((row) => row.text));
  }
});

describe("a createRouter table", () => {
  const RENDER =
    "export default function App() { return <Router>{(props) => props.children}</Router>; }";
  const component = (path: string, name: string) => ({ kind: "component" as const, path, name });
  const shell = {
    path: "src/Shell.tsx",
    source:
      'import { AppNav } from "karst/catalog";\n' +
      'export function Shell(props: { children?: any }) { return <div><AppNav title="App" items={[{ label: "Home", href: "/" }]} currentPath={() => "/"} /><main>{props.children}</main></div>; }\n',
  };
  const pages = ["Home", "Tasks"].map((name) => ({
    path: `src/${name}.tsx`,
    source: `export function ${name}() { return <p>${name}</p>; }\n`,
  }));
  const table = (style: "call" | "object") =>
    `createRouter({ routes: [${style === "call" ? 'defineRoute({ path: "/", component: Home })' : '{ path: "/", component: Home }'}] })`;
  const head = (style: "call" | "object") =>
    `import { createRouter${style === "call" ? ", defineRoute" : ""} } from "@solidjs/router";\nimport { Home } from "./Home";\n`;
  const layouts = (style: "call" | "object") => ({
    [DEFAULT_KARST_ENTRY_MODULE]: [
      {
        path: DEFAULT_KARST_ENTRY_MODULE,
        source: `${head(style)}const Router = ${table(style)};\n${RENDER}\n`,
      },
    ],
    "src/router.tsx": [
      { path: "src/router.tsx", source: `${head(style)}export const Router = ${table(style)};\n` },
      {
        path: DEFAULT_KARST_ENTRY_MODULE,
        source: `import { Router } from "./router";\n${RENDER}\n`,
      },
    ],
  });
  const execute = async (
    modules: readonly { path: string; source: string }[],
    operations: NfOperationV1[],
  ) => {
    const normalized = await normalizeProjectSourcesForDerive(modules, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
    });
    const result = executeProjectNfOperationsOnV1(
      {
        selector: {
          acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
          acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
        },
        sourceOwner: "project",
        modules,
        normalized,
      },
      operations,
      FIXTURE_CATALOG_RECORDS,
    );
    if (result.kind !== "executed") throw new Error(JSON.stringify(result));
    return result;
  };
  // The routes the gate derives from the table: full path and component per row.
  const tree = async (files: readonly { path: string; source: string }[]) => {
    const derived = deriveNativeRouterTreeFromWitness({
      witness: (
        await deriveProject(files, {
          routing: undefined,
          catalogRecords: FIXTURE_CATALOG_RECORDS,
          authorImportableMembership: acceptedSourceAuthorImportableMembership(),
          artifactPins: { programId: "program:routes", activationId: "activation:routes" },
        })
      ).nativeSolidDataCompileWitness!,
    });
    const flatten = (node: typeof derived.tree.root): unknown[] => [
      [node.pathContract, "slot" in node.component ? node.component.slot : node.component.kind],
      ...node.children.flatMap(flatten),
    ];
    return flatten(derived.tree.root);
  };

  for (const style of ["call", "object"] as const) {
    for (const [module, files] of Object.entries(layouts(style))) {
      test(`creates, nests, links and removes a route in ${module} with ${style} rows`, async () => {
        const created = await execute(
          [...files, ...pages, shell],
          [
            { kind: "route.layout", component: component(shell.path, "Shell") },
            {
              kind: "route.create",
              path: "/tasks",
              component: component("src/Tasks.tsx", "Tasks"),
              link: { label: "Tasks" },
            },
          ],
        );
        expect(created.outcome.operations).toMatchObject([
          { status: "created" },
          { status: "created", link: "added" },
        ]);
        const router = created.files.find((file) => file.path === module)!.source;
        expect(router).not.toContain("export const routes");
        expect(router.includes("defineRoute(")).toBe(style === "call");
        expect(created.files.find((file) => file.path === shell.path)!.source).toContain(
          '{ label: "Tasks", href: "/tasks" }',
        );
        expect(await tree(created.files)).toEqual([
          ["", "src/Shell.tsx#Shell"],
          ["/", "src/Home.tsx#Home"],
          ["/tasks", "src/Tasks.tsx#Tasks"],
        ]);
        const removed = await execute(created.files, [
          { kind: "route.remove", component: component("src/Tasks.tsx", "Tasks") },
        ]);
        expect(removed.files.find((file) => file.path === shell.path)!.source).not.toContain(
          "/tasks",
        );
        expect(await tree(removed.files)).toEqual([
          ["", "src/Shell.tsx#Shell"],
          ["/", "src/Home.tsx#Home"],
        ]);
      });
    }
  }

  test("creates a linked page under a lazy layout row and removes a lazily routed page with its link", async () => {
    const about = {
      path: "src/pages/about.tsx",
      source: "export default function About() { return <p>About</p>; }\n",
    };
    const router = {
      path: "src/router.tsx",
      source:
        'import { createRouter } from "@solidjs/router";\nimport { lazy } from "solid-js";\nimport { Home } from "./Home";\n' +
        'export const Router = createRouter({ routes: [{ component: lazy(() => import("./Shell"), { export: "Shell" }), children: [' +
        '{ path: "/", component: Home }, { path: "/about", component: lazy(() => import("./pages/about")) }] }] });\n',
    };
    const files = [
      router,
      {
        path: DEFAULT_KARST_ENTRY_MODULE,
        source: `import { Router } from "./router";\n${RENDER}\n`,
      },
      ...pages,
      about,
      {
        ...shell,
        source: shell.source.replace(
          '{ label: "Home", href: "/" }',
          '{ label: "Home", href: "/" }, { label: "About", href: "/about" }',
        ),
      },
    ];
    const created = await execute(files, [
      {
        kind: "route.create",
        path: "/tasks",
        component: component("src/Tasks.tsx", "Tasks"),
        link: { label: "Tasks" },
      },
    ]);
    expect(created.outcome.operations).toMatchObject([{ status: "created", link: "added" }]);
    expect(created.files.find((file) => file.path === shell.path)!.source).toContain(
      '{ label: "Tasks", href: "/tasks" }',
    );
    expect(await tree(created.files)).toEqual([
      ["", "src/Shell.tsx#Shell"],
      ["/", "src/Home.tsx#Home"],
      ["/about", "src/pages/about.tsx#About"],
      ["/tasks", "src/Tasks.tsx#Tasks"],
    ]);
    const removed = await execute(created.files, [
      { kind: "route.remove", component: component(about.path, "About") },
    ]);
    expect(removed.files.find((file) => file.path === shell.path)!.source).not.toContain("/about");
    expect(await tree(removed.files)).toEqual([
      ["", "src/Shell.tsx#Shell"],
      ["/", "src/Home.tsx#Home"],
      ["/tasks", "src/Tasks.tsx#Tasks"],
    ]);
  });
});
