import { describe, expect, it } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { fillTemplate } from "@karst/nf-transform";
import { loadLibraryTemplatesV1, type LibraryTemplateRecordV1 } from "../src/library-templates.js";
import { filledModuleText } from "./helpers/filled-module.js";
import {
  authoredSiteRoster,
  formatAuthoredSiteHandle,
  type AuthoredSiteAddress,
} from "@karst/atlas";
import { canonicalJsonText } from "@karst/crypto";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { ownApplicationWriteRequestV1 } from "@karst/authoring-surface/application-projection-contract";
import { createSourceFactsV1 } from "@karst/authoring-surface/source-facts";
import { declarationLocalNames, moduleStatements, nodeAtPath, type DeclNode } from "@karst/nf-core";
import { FIXTURE_CATALOG_RECORDS, instanceMarker } from "./catalog-record-fixture.js";
import { Element } from "@karst/nf-core/nodes";
import { deriveAuthenticatedAuthoredSiteRows } from "../../authoring/src/authored-site-occurrences.js";
import { normalizeBoundedProjectSourcesForDerive } from "../../authoring/src/project-derive.js";
import {
  deriveApplicationProjectionV1,
  type ApplicationProjectionDerivationInputV1,
  type ApplicationProjectionV1,
} from "../src/application-projection.js";
import {
  applicationProjectionCollectionsV1,
  type ApplicationProjectionCatalogV1,
} from "../src/application-projection-inputs.js";
import {
  resolveApplicationElementAddressV1,
  resolveApplicationValueAddressV1,
} from "../src/application-projection-sites.js";
import { sourceDeclarationFactsV1 } from "../src/source-element-edit.js";
import { FILE_ROUTE_SOURCES, fileRoutePagesOf } from "./file-route-project-fixture.js";

type Sources = readonly { readonly path: string; readonly source: string }[];
const head = {
  sessionId: "projection",
  walEpoch: "epoch",
  seq: 0,
  projectId: `npr2_b3:${"c".repeat(32)}`,
} as const;
const FILE_ROUTING = { directory: "src/routes", pages: "files" as const };

/** The derivation's plain inputs for `sources`, as `applicationProjectionInputs` serves them. */
async function inputsOf(
  sources: Sources,
  options: { readonly filePages?: boolean; readonly unresolved?: boolean } = {},
): Promise<ApplicationProjectionDerivationInputV1> {
  const routing = options.filePages === true ? FILE_ROUTING : undefined;
  const normalizeOptions = {
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    nodeBuiltinImports: "admitted" as const,
    ...(routing === undefined ? {} : { routing }),
  };
  // `unresolved`: keep unresolved project imports as cold derivation does, where the save gate would refuse them (KST_UNRESOLVED_IMPORT).
  const norm =
    options.unresolved === true
      ? await normalizeBoundedProjectSourcesForDerive(sources, {
          catalogRecords: FIXTURE_CATALOG_RECORDS,
          ...normalizeOptions,
          resolveOutsideImports: () => ({ rows: [], support: [] }),
          outsideModules: () => [],
          fullProjectPaths: new Set(sources.map((file) => file.path)),
        })
      : await normalizeProjectSourcesForDerive(sources, {
          catalogRecords: FIXTURE_CATALOG_RECORDS,
          ...normalizeOptions,
        });
  const roster = authoredSiteRoster({
    revision: 1,
    head,
    rows: deriveAuthenticatedAuthoredSiteRows(norm),
  });
  const filePages = options.filePages === true ? await fileRoutePagesOf(sources) : undefined;
  const facts = createSourceFactsV1({
    roster,
    sourceComments: norm.files.flatMap((file) =>
      file.sourceComments === undefined ? [] : [file.sourceComments],
    ),
    ...(filePages === undefined ? {} : { filePages }),
    norm,
  });
  return {
    facts,
    norm,
    collections: applicationProjectionCollectionsV1(norm),
    ...(routing === undefined ? {} : { routing }),
  };
}
const memo = <T>(make: () => Promise<T>) => {
  let value: Promise<T> | undefined;
  return () => (value ??= make());
};

const nodes = (projection: ApplicationProjectionV1) =>
  projection.rows.map(
    (row) =>
      `${row.kind} ${row.id}${row.incomplete === undefined ? "" : ` [${row.incomplete.join(",")}]`}`,
  );
const edges = (projection: ApplicationProjectionV1) =>
  projection.edges.map(
    (row) => `${row.from} ${row.kind}${row.kind === "relates" ? `(${row.name})` : ""} ${row.to}`,
  );
const row = (projection: ApplicationProjectionV1, id: string) =>
  projection.rows.find((candidate) => candidate.id === id);
/** Each route node with its parent (`contains`) and what it renders (`renders`), read from the edges. */
const routeRows = (projection: ApplicationProjectionV1) =>
  projection.rows
    .filter((candidate) => candidate.kind === "route")
    .map((candidate) => [
      candidate.id,
      projection.edges.find((edge) => edge.kind === "contains" && edge.to === candidate.id)?.from ??
        null,
      projection.edges.find((edge) => edge.kind === "renders" && edge.from === candidate.id)?.to,
    ]);
const reasonsOf = (projection: ApplicationProjectionV1, id: string) =>
  row(projection, id)?.incomplete ?? [];

const ROUTER_APP: Sources = [
  {
    path: "src/schema.ts",
    source:
      'import { collection } from "karst/db";\n' +
      'export const People = collection("people", { name: { type: "text", required: true, unique: true }, tasks: { type: "join", collection: "tasks", on: "owner" },\n' +
      '  review: { type: "join", collection: "tasks", on: "reviewer", hasMany: false } });\n' +
      'export const Tasks = collection("tasks", { title: { type: "text", required: true }, owner: { type: "relationship", collection: "people" },\n' +
      '  reviewer: { type: "relationship", collection: "people", unique: true } });\n',
  },
  {
    path: "src/router.ts",
    source:
      'import { createRouter, defineRoutes } from "@solidjs/router";\nimport { Home } from "./home";\n' +
      'import { TaskList } from "./tasks";\nimport { Person, People } from "./people";\n' +
      'export const routes = defineRoutes([{ path: "/", component: Home }, { path: "/tasks", component: TaskList },\n' +
      '  { path: "/people", component: People, info: { list: "people" } }, { path: "/people/:id", component: Person, info: { record: "people" } }]);\n' +
      "export const Router = createRouter({ routes });\n",
  },
  {
    path: "src/app.tsx",
    source:
      'import { Router } from "./router";\nimport { Layout } from "./layout";\n' +
      "export function App() { return <Router>{(props) => <Layout>{props.children}</Layout>}</Router>; }\n",
  },
  {
    path: "src/layout.tsx",
    source:
      'import { AppNav } from "karst/catalog";\nimport HouseIcon from "@lucide/solid/icons/house";\n' +
      "export function Layout(props: { children?: any }) { return <div><Nav />{props.children}</div>; }\n" +
      // An item's icon is a component reference beside its label and href.
      'function Nav() { return <AppNav title="App" items={[{ label: "Home", href: "/", icon: HouseIcon }, { label: "Tasks", href: "/tasks" }]} currentPath={() => "/"} />; }\n',
  },
  {
    path: "src/home.tsx",
    source:
      '/** The landing page. */\nexport function Home() { return <main><a href="/tasks">Tasks</a></main>; }\n',
  },
  {
    path: "src/tasks.tsx",
    source:
      'import { find, create } from "karst/db";\nimport { query, action, createAsync } from "@solidjs/router";\n' +
      'export const loadTasks = query(async () => { "use server"; return find({ collection: "tasks" }); }, "tasks");\n' +
      'export const addTask = action(async (title: string) => { "use server"; return create({ collection: "tasks", data: { title } }); });\n' +
      'export function TaskList() { const tasks = createAsync(() => loadTasks()); return <ul>{String(tasks())}<button onClick={() => addTask("x")}>Add</button></ul>; }\n',
  },
  {
    path: "src/people.tsx",
    source:
      'import { listHref, recordHref } from "karst/catalog";\n' +
      'export function People() { return <a href={listHref("people")}>All</a>; }\n' +
      'export function Person() { return <a href={recordHref("people", 1)}>One</a>; }\n' +
      'export function TaskLink() { return <a href={recordHref("tasks", 1)}>Task</a>; }\n',
  },
];

const SERVER_APP: Sources = [
  {
    path: "src/ops.ts",
    source: '"use server";\nexport const removeTask = async (id: string): Promise<string> => id;\n',
  },
  {
    path: "src/save.ts",
    source:
      'export async function saveTask(title: string) { "use server"; return title; }\nexport const LIMIT = 3;\n' +
      "export type Task = { title: string };\nexport interface Draft { title: string }\n",
  },
  {
    path: "src/orphan.tsx",
    source:
      'import { removeTask } from "./ops";\nimport { saveTask } from "./save";\n' +
      'export function Orphan() { return <button onClick={() => { void removeTask("1"); void saveTask("t"); }}>Go</button>; }\n',
  },
];

// A template instance by hand: a root marker on `TaskPage`, a member marker on `taskLabel`, and a collection preset.
const v = `v:${"a".repeat(32)}`;
const seal = `b3:${"b".repeat(32)}`;
const CATALOG_APP: Sources = [
  {
    path: "src/schema.ts",
    source:
      'import { collection } from "karst/db";\n' +
      instanceMarker({
        id: "i:tasks",
        item: "library:TasksCollection",
        version: v,
        seal,
        fills: {},
      }) +
      "\n" +
      'export const Tasks = collection("tasks", { title: { type: "text", required: true } });\n',
  },
  {
    path: "src/page.tsx",
    source:
      'import { Badge } from "./badge";\n' +
      "/** Lists tasks. */\n" +
      instanceMarker({
        id: "i:page",
        item: "library:TaskPage",
        version: v,
        seal,
        fills: { title: { kind: "literal", value: "Tasks" } },
        assembly: { id: "a:crud", part: "main" },
      }) +
      "\n" +
      "export function TaskPage() { return <main><h1>{taskLabel()}</h1><Badge /></main>; }\n" +
      "/** @template-instance-member i:page c:label 0 */\nexport function taskLabel() { return helper(); }\n" +
      'export function helper() { return "Tasks"; }\n',
  },
  {
    path: "src/badge.tsx",
    source:
      'export function Badge() { return <span>{badgeText()}</span>; }\nfunction badgeText() { return "b"; }\n',
  },
];
const status = { integrity: "clean", item: "resolved", upgrade: "none" } as const;
function catalogOf(input: ApplicationProjectionDerivationInputV1): ApplicationProjectionCatalogV1 {
  const index = (path: string, name: string) =>
    moduleStatements(input.norm.files.find((file) => file.path === path)!.nf).findIndex(
      (statement) => declarationLocalNames(statement as DeclNode).includes(name),
    );
  return {
    owned: [
      {
        instance: "i:tasks",
        path: "src/schema.ts",
        name: "Tasks",
        index: index("src/schema.ts", "Tasks"),
      },
      {
        instance: "i:page",
        path: "src/page.tsx",
        name: "TaskPage",
        index: index("src/page.tsx", "TaskPage"),
      },
      {
        instance: "i:page",
        path: "src/page.tsx",
        name: "taskLabel",
        index: index("src/page.tsx", "taskLabel"),
      },
    ],
    instances: [
      {
        id: "i:page",
        item: "library:TaskPage",
        path: "src/page.tsx",
        name: "TaskPage",
        status,
        assembly: { id: "a:crud", part: "main" },
      },
      {
        id: "i:tasks",
        item: "library:TasksCollection",
        path: "src/schema.ts",
        name: "Tasks",
        status,
      },
    ],
    assemblies: [
      {
        id: "a:crud",
        path: "src/page.tsx",
        blueprint: { name: "Crud", version: v },
        params: {},
        integrity: "clean",
        upgrade: "none",
        parts: { main: { state: "present", instance: "i:page" }, create: { state: "off" } },
        borrowed: {},
      },
    ],
  };
}

const filePage = (path: string, name: string) => ({
  path: `src/routes/${path}`,
  source: `export default function ${name}(props: { children?: any }) { return <section>{props.children}</section>; }\n`,
});
const FILE_ROUTER = {
  path: "src/router.ts",
  source:
    'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
    'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
};

const router = memo(() => inputsOf(ROUTER_APP));
const fileRoutes = memo(() => inputsOf(FILE_ROUTE_SOURCES, { filePages: true }));
const server = memo(() => inputsOf(SERVER_APP));
const catalog = memo(async () => {
  const input = await inputsOf(CATALOG_APP);
  return { ...input, catalog: catalogOf(input) };
});

describe("application projection nodes", () => {
  it("reads a Router-table app: screens, the createRouter render-prop shell, the AppNav shell, data operations and collections", async () => {
    const projection = deriveApplicationProjectionV1(await router());
    expect(nodes(projection)).toEqual([
      "collection collection:people",
      "collection collection:tasks",
      "route route:/",
      "route route:/people",
      "route route:/people/:id",
      "route route:/tasks",
      "screen decl:home#Home",
      "screen decl:people#People",
      "screen decl:people#Person",
      "screen decl:tasks#TaskList",
      "shell decl:layout#Layout",
      "shell decl:layout#Nav",
      "data-operation decl:tasks#addTask",
      "data-operation decl:tasks#loadTasks",
      "component decl:app#App",
      "component decl:people#TaskLink [no-record-route]",
      "code decl:router#Router",
      "code decl:router#routes",
    ]);
    // A route's parent and what it renders are edges, not node fields.
    expect(row(projection, "route:/tasks")).toEqual({
      id: "route:/tasks",
      kind: "route",
      name: "/tasks",
    });
    expect(routeRows(projection)).toContainEqual([
      "route:/tasks",
      "decl:app#App",
      "decl:tasks#TaskList",
    ]);
    const home = projection.details["decl:home#Home"]!;
    expect(home.doc).toBe("The landing page.");
    expect(home.signature).toEqual({ parameters: [], async: false, exported: true });
    expect(home.sites).toHaveLength(1);
    expect(projection.details["route:/tasks"]!.sites).toEqual([
      expect.objectContaining({ kind: "route", path: "src/router.ts", fullPath: "/tasks" }),
    ]);
    // A collection node carries every declared field, joins included, each as its canonical descriptor declares it.
    const tasks = projection.details["collection:tasks"]!;
    const fields = [
      { name: "title", type: "text", required: true },
      { name: "owner", type: "relationship", collection: "people" },
      { name: "reviewer", type: "relationship", collection: "people", unique: true },
    ];
    expect(tasks.row).toEqual({
      id: "collection:tasks",
      kind: "collection",
      name: "tasks",
      fields,
    });
    expect(tasks.fields).toEqual(fields);
    const people = [
      { name: "name", type: "text", required: true, unique: true },
      { name: "tasks", type: "join", collection: "tasks", on: "owner" },
      { name: "review", type: "join", collection: "tasks", on: "reviewer", hasMany: false },
    ];
    expect(row(projection, "collection:people")).toEqual({
      id: "collection:people",
      kind: "collection",
      name: "people",
      fields: people,
    });
    // Members in the decoder's order, as collection.create writes them.
    expect(
      projection.details["collection:people"]!.fields!.map((field) => Object.keys(field)),
    ).toEqual([
      ["name", "type", "required", "unique"],
      ["name", "type", "collection", "on"],
      ["name", "type", "collection", "on", "hasMany"],
    ]);
    // A field list read is one collection.create takes unchanged.
    const create = {
      kind: "collection.create",
      name: "people",
      fields: projection.details["collection:people"]!.fields,
    };
    expect(ownApplicationWriteRequestV1({ operations: [create] }).operations).toEqual([create]);
    // One relates edge per stored relationship, with the target's backward join when it has one.
    expect(projection.edges.filter((edge) => edge.kind === "relates")).toEqual([
      {
        kind: "relates",
        from: "collection:tasks",
        to: "collection:people",
        name: "owner",
        cardinality: "one",
        join: "tasks",
      },
      {
        kind: "relates",
        from: "collection:tasks",
        to: "collection:people",
        name: "reviewer",
        cardinality: "one",
        join: "review",
      },
    ]);
    expect(projection.incomplete).toBeUndefined();
    expect(projection.members).toEqual({});
    // Declaration ids name modules by stem; the module set maps each stem back to its path.
    expect(Object.fromEntries(projection.modules)).toEqual({
      app: "src/app.tsx",
      home: "src/home.tsx",
      layout: "src/layout.tsx",
      people: "src/people.tsx",
      router: "src/router.ts",
      schema: "src/schema.ts",
      tasks: "src/tasks.tsx",
    });
  });

  it("reads a file-route app: layouts by file, group layouts by group, index pages and pages", async () => {
    const projection = deriveApplicationProjectionV1(await fileRoutes());
    expect(routeRows(projection)).toEqual([
      ["route:/", null, "decl:routes/index#Home"],
      ["route:/about", null, "decl:routes/about#About"],
      ["route:/cart", "route:/~layout(shop)", "decl:routes/(shop)/cart#Cart"],
      ["route:/people", "route:/people~layout", "decl:routes/people/index#Everyone"],
      ["route:/people/:id", "route:/people/:id~layout", "decl:routes/people/[id]/index#Profile"],
      ["route:/people/:id/edit", "route:/people/:id~layout", "decl:routes/people/[id]/edit#Edit"],
      ["route:/people/:id~layout", "route:/people~layout", "decl:routes/people/[id]#Person"],
      ["route:/people~layout", null, "decl:routes/people#People"],
      ["route:/~layout(shop)", null, "decl:routes/(shop)#Shop"],
    ]);
    const kinds = Object.fromEntries(
      projection.rows
        .filter((candidate) => candidate.id.startsWith("decl:"))
        .map((candidate) => [candidate.name, candidate.kind]),
    );
    expect(kinds).toMatchObject({
      Home: "screen",
      Everyone: "screen",
      Profile: "screen",
      Edit: "screen",
      Cart: "screen",
      About: "screen",
      People: "shell",
      Person: "shell",
      Shop: "shell",
    });
    expect(edges(projection)).toContain("route:/people~layout contains route:/people/:id~layout");
  });

  it("names sibling Router-table layouts at one full path by occurrence; a module's second table is a gap", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf([
        {
          path: "src/router.ts",
          source:
            'import { createRouter, defineRoutes } from "@solidjs/router";\nimport { Shell, Shell2, Home, About, Admin, Other } from "./pages";\n' +
            'export const routes = defineRoutes([{ path: "/", component: Shell, children: [{ path: "/", component: Home }] },\n' +
            '  { path: "/", component: Shell2, children: [{ path: "/about", component: About }] }]);\n' +
            'const more = defineRoutes([{ path: "/admin", component: Admin, children: [{ path: "/x", component: Other }] }]);\n' +
            "export const Router = createRouter({ routes });\nexport const More = createRouter({ routes: more });\n",
        },
        {
          path: "src/pages.tsx",
          source:
            ["Shell", "Shell2", "Admin"]
              .map(
                (name) =>
                  `export function ${name}(props: { children?: any }) { return <div>{props.children}</div>; }\n`,
              )
              .join("") +
            ["Home", "About", "Other"]
              .map((name) => `export function ${name}() { return <p />; }\n`)
              .join(""),
        },
      ]),
    );
    expect(routeRows(projection)).toEqual([
      ["route:/", "route:/~layout@0", "decl:pages#Home"],
      ["route:/about", "route:/~layout@1", "decl:pages#About"],
      ["route:/~layout@0", null, "decl:pages#Shell"],
      ["route:/~layout@1", null, "decl:pages#Shell2"],
    ]);
    expect(projection.incomplete).toEqual(["route-gap"]);
  });

  it("names file layouts at one full path by their innermost group, and only a group file always carries its group", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf(
        [
          FILE_ROUTER,
          filePage("index.tsx", "Home"),
          filePage("users.tsx", "Users"),
          filePage("users/list.tsx", "List"),
          filePage("(admin).tsx", "AdminShell"),
          filePage("(admin)/users.tsx", "AdminUsers"),
          filePage("(admin)/users/edit.tsx", "Edit"),
        ],
        { filePages: true },
      ),
    );
    expect(routeRows(projection)).toEqual([
      ["route:/", null, "decl:routes/index#Home"],
      ["route:/users/edit", "route:/users~layout(admin)", "decl:routes/(admin)/users/edit#Edit"],
      ["route:/users/list", "route:/users~layout", "decl:routes/users/list#List"],
      ["route:/users~layout", null, "decl:routes/users#Users"],
      [
        "route:/users~layout(admin)",
        "route:/~layout(admin)",
        "decl:routes/(admin)/users#AdminUsers",
      ],
      ["route:/~layout(admin)", null, "decl:routes/(admin)#AdminShell"],
    ]);
  });

  it("gives distinct file layouts that share a group at one full path their ordinal in file-path order", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf(
        [
          FILE_ROUTER,
          filePage("(a)/(x).tsx", "A"),
          filePage("(a)/(x)/p.tsx", "P"),
          filePage("(b)/(x).tsx", "B"),
          filePage("(b)/(x)/q.tsx", "Q"),
        ],
        { filePages: true },
      ),
    );
    expect(routeRows(projection)).toEqual([
      ["route:/p", "route:/~layout@0", "decl:routes/(a)/(x)/p#P"],
      ["route:/q", "route:/~layout@1", "decl:routes/(b)/(x)/q#Q"],
      ["route:/~layout@0", null, "decl:routes/(a)/(x)#A"],
      ["route:/~layout@1", null, "decl:routes/(b)/(x)#B"],
    ]);
  });

  it('classifies server functions, a "use server" module const, types and a component no route reaches by form', async () => {
    const projection = deriveApplicationProjectionV1(await server());
    expect(nodes(projection)).toEqual([
      "data-operation decl:ops#removeTask",
      "data-operation decl:save#saveTask",
      "component decl:orphan#Orphan",
      "code decl:save#Draft",
      "code decl:save#LIMIT",
      "code decl:save#Task",
    ]);
    expect(edges(projection)).toEqual([
      "decl:orphan#Orphan invokes decl:ops#removeTask",
      "decl:orphan#Orphan invokes decl:save#saveTask",
    ]);
  });

  it("says what each code node declares: a function, a value, a class or a type", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf([
        {
          path: "src/lib.ts",
          source: [
            "export function format(x: number): string { return String(x); }",
            "export const double = (x: number): number => x * 2;",
            "export const half = function (x: number): number { return x / 2; };",
            "export const LIMIT = 3;",
            'export const labels = { open: "Open" };',
            "export class Counter { count = 0; }",
            "export type Id = string;",
            "export interface Task { id: Id }",
            "",
          ].join("\n"),
        },
      ]),
    );
    expect(
      projection.rows.flatMap((row) =>
        row.kind === "code" ? [`${row.name} ${row.declaration}`] : [],
      ),
    ).toEqual([
      "Counter class",
      "Id type",
      "LIMIT value",
      "Task type",
      "double function",
      "format function",
      "half function",
      "labels value",
    ]);
  });

  it("gives a const holding an inline server function its signature", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf([
        {
          path: "src/save.ts",
          source:
            'export const save = async (x: string): Promise<string> => { "use server"; return x; };\n',
        },
      ]),
    );
    expect(projection.details["decl:save#save"]?.signature).toEqual({
      parameters: ["x: string"],
      returnType: "Promise<string>",
      async: true,
      exported: true,
    });
  });

  it("folds instance members into their root, puts a collection preset's provenance on its collection and reads assemblies", async () => {
    const projection = deriveApplicationProjectionV1(await catalog());
    expect(nodes(projection)).toEqual([
      "collection collection:tasks",
      "assembly a:crud",
      "component decl:badge#Badge",
      "component decl:page#TaskPage",
      "code decl:badge#badgeText",
      "code decl:page#helper",
    ]);
    expect(row(projection, "decl:page#TaskPage")).toEqual({
      id: "decl:page#TaskPage",
      kind: "component",
      name: "TaskPage",
      generatedBy: { instance: "i:page", item: "library:TaskPage" },
      assembly: "a:crud",
    });
    expect(row(projection, "collection:tasks")).toMatchObject({
      generatedBy: { instance: "i:tasks", item: "library:TasksCollection" },
    });
    expect(row(projection, "a:crud")).toEqual({
      id: "a:crud",
      kind: "assembly",
      name: "Crud",
      blueprint: { name: "Crud", version: v },
      integrity: "clean",
    });
    // The member's own edge (`taskLabel` uses `helper`) is the root's; the root's call of the member is no edge.
    expect(edges(projection)).toEqual([
      "a:crud contains decl:page#TaskPage",
      "decl:page#TaskPage renders decl:badge#Badge",
      "decl:badge#Badge uses decl:badge#badgeText",
      "decl:page#TaskPage uses decl:page#helper",
    ]);
    expect(projection.members).toEqual({
      "decl:page#taskLabel": { root: "decl:page#TaskPage", member: "taskLabel" },
    });
    const page = projection.details["decl:page#TaskPage"]!;
    expect(page.doc).toBe("Lists tasks.");
    expect(page.sites).toHaveLength(2);
    expect(page.generatedBy).toEqual({
      instance: "i:page",
      item: "library:TaskPage",
      version: v,
      fills: { title: { kind: "literal", value: "Tasks" } },
      status,
      assembly: { id: "a:crud", part: "main" },
      members: [
        { key: "root", use: 0, path: "src/page.tsx", name: "TaskPage" },
        { key: "c:label", use: 0, path: "src/page.tsx", name: "taskLabel" },
      ],
    });
    expect(projection.details["collection:tasks"]!.generatedBy).toMatchObject({
      instance: "i:tasks",
      members: [{ key: "root", use: 0, path: "src/schema.ts", name: "Tasks" }],
    });
    // Lite: without a catalog there is no provenance, no assembly and nothing folds.
    const lite = deriveApplicationProjectionV1({ ...(await catalog()), catalog: undefined });
    expect(nodes(lite)).toContain("code decl:page#taskLabel");
    expect(
      lite.rows.some(
        (candidate) => candidate.generatedBy !== undefined || candidate.kind === "assembly",
      ),
    ).toBe(false);
  });

  it("gives equal bytes for equal inputs", async () => {
    const first = deriveApplicationProjectionV1(await router());
    const second = deriveApplicationProjectionV1(await inputsOf(ROUTER_APP));
    const bytes = (projection: typeof first) =>
      canonicalJsonText({ ...projection, modules: [...projection.modules] });
    expect(bytes(second)).toBe(bytes(first));
  });
});

const LIBRARY_TABLES = loadLibraryTemplatesV1(
  libraryTemplateRecords() as readonly LibraryTemplateRecordV1[],
).templates;
const libraryTable = (name: string) => LIBRARY_TABLES.get(name)!.table;
/** A library template filled below the host (no completion), as the module text a fill writes at `path`. */
async function filledModule(
  template: string,
  fills: Parameters<typeof fillTemplate>[1],
  path: string,
): Promise<{ readonly name: string; readonly source: string }> {
  const instanceKey = path.replace(/[^A-Za-z0-9]/gu, "");
  const filled = fillTemplate(libraryTable(template), fills, { program: null, instanceKey });
  if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
  return { name: filled.name, source: await filledModuleText(filled, path) };
}

type Fills = Parameters<typeof fillTemplate>[1];
type Child = { readonly table: Parameters<typeof fillTemplate>[0]; readonly fills: Fills };
/** The `tasks` field `everyTemplateFill` gives a field-path slot, by the slot's filter. */
const TASK_FIELD_BY_FILTER: Readonly<Record<string, string>> = {
  any: "title",
  text: "title",
  writable: "title",
  "editable-scalar": "title",
  sortable: "title",
  date: "dueAt",
  number: "points",
  comparable: "points",
  boolean: "done",
  groupable: "status",
  enum: "status",
  "enum-or-boolean": "status",
  blob: "attachment",
  relationship: "project",
  "relationship-to": "parent",
};
/**
 * `template` with each required slot `fills` leaves out filled with the least its kind takes: a
 * `tasks` literal for a collection, its title for row keys, a field of `tasks` its filter admits, a
 * `BadgeElement` child.
 * A scope binding or a literal of another type throws: the caller fills it.
 */
function minimalChild(template: string, fills: Fills = {}): Child {
  const table = libraryTable(template);
  const filled: Record<string, Fills[string]> = { ...fills };
  for (const slot of table.slots) {
    if (!slot.required || slot.id in fills) continue;
    const type = slot.type as {
      readonly kind: string;
      readonly text?: string;
      readonly values?: readonly string[];
    };
    if (slot.kind === "literal") {
      // A value typed by its field (`never` before specialization) sets the text field `title`.
      const value =
        type.kind === "string" || type.text === "never"
          ? "X"
          : type.kind === "literal-union"
            ? type.values![0]
            : type.text === "CollectionName"
              ? "tasks"
              : slot.from === "row-keys"
                ? [{ key: "title", header: "Title" }]
                : undefined;
      if (value === undefined) throw new Error(`${template}.${slot.id} needs a fill`);
      filled[slot.id] = { kind: "literal", value };
    } else if (slot.kind === "field-path")
      filled[slot.id] = { kind: "field-path", path: [TASK_FIELD_BY_FILTER[slot.filter ?? "any"]!] };
    else if (slot.kind === "child-template")
      filled[slot.id] = { kind: "child-template", ...minimalChild("BadgeElement") };
    else if (slot.kind === "child-list")
      filled[slot.id] = { kind: "child-list", items: [minimalChild("BadgeElement")] };
    else throw new Error(`${template}.${slot.id} needs a fill`);
  }
  return { table, fills: filled };
}
/**
 * One fill of every catalog template, each in a module of its own: at the module's root, or, when
 * it needs a scope binding, as the one child of a template that offers it (`DataSource` rows,
 * `RecordList` rows and selections, `RowsEach` records, `StateBoolean` values, `Selection`
 * selects). A template no entry names is filled at a root, which throws when it needs a binding.
 * UserMenuViewElement is left out: no catalog template offers its `user`, and its body calls
 * nothing.
 */
function everyTemplateFill(): readonly { readonly template: string; readonly root: Child }[] {
  const literal = (value: unknown) => ({ kind: "literal", value }) as Fills[string];
  const bound = (name: string) => ({ kind: "scope-binding", name }) as const;
  const list = (...items: Child[]) => ({ kind: "child-list", items }) as const;
  const child = (item: Child) => ({ kind: "child-template", ...item }) as const;
  const view = (template: string) =>
    minimalChild("DataSource", { views: list(minimalChild(template, { rows: bound("rows") })) });
  const recordView = (template: string, fills: Fills) =>
    minimalChild("DataSource", {
      views: list(
        minimalChild("RowsEach", {
          rows: bound("rows"),
          content: list(minimalChild(template, fills)),
        }),
      ),
    });
  const rowAction = (template: string, fills: Fills = { rowId: bound("rowId") }) =>
    minimalChild("RecordList", { rowActions: list(minimalChild(template, fills)) });
  const stateChild = (template: string, fills: Fills) =>
    minimalChild("StateBoolean", { content: list(minimalChild(template, fills)) });
  const entries: [string, Child][] = [
    [
      "Collection",
      minimalChild("Collection", {
        name: literal("notes"),
        fields: literal({ body: { type: "text" } }),
      }),
    ],
    [
      "DataChart",
      minimalChild("DataChart", {
        data: literal({ labels: ["a"], datasets: [{ label: "A", data: [1] }] }),
      }),
    ],
    [
      "CategoryBarElement",
      minimalChild("CategoryBarElement", { segments: literal([{ label: "A", value: 1 }]) }),
    ],
    // A program's answer type.
    ["Form", minimalChild("Form", { result: literal("{ ok: boolean }") })],
    ["Wizard", minimalChild("Wizard", { result: literal("{ ok: boolean }") })],
    [
      "FieldFilter",
      minimalChild("FieldFilter", {
        fields: literal([{ name: "status", label: "Status", kind: "enum" }]),
        content: child(minimalChild("DataSource", { filters: bound("filters") })),
      }),
    ],
    [
      "Filter",
      minimalChild("Filter", {
        content: child(minimalChild("DataSource", { query: bound("query") })),
      }),
    ],
    ...["RowsTable", "RowsChart", "RowsTimeline", "RowCount", "DataTableElement"].map(
      (template): [string, Child] => [template, view(template)],
    ),
    ["RowsEach", recordView("BadgeElement", {})],
    ...["FieldValue", "FieldCase", "FieldCondition"].map((template): [string, Child] => [
      template,
      recordView(template, { record: bound("record") }),
    ]),
    [
      "InlineEditField",
      recordView("InlineEditField", { id: bound("id"), record: bound("record") }),
    ],
    ...["RecordComments", "RelatedRecordList"].map((template): [string, Child] => [
      template,
      recordView(template, { id: bound("id") }),
    ]),
    ...[
      "AssignToMeAction",
      "CreateLinkedRecordAction",
      "EditRecordAction",
      "OpenRecordPageAction",
      "OpenRouteAction",
      "RemoveRecordAction",
      "SetCurrentDateAction",
      "SetFieldAction",
      "UploadFileAction",
    ].map((template): [string, Child] => [template, rowAction(template)]),
    [
      "ChangeFieldAction",
      rowAction("ChangeFieldAction", { row: bound("row"), rowId: bound("rowId") }),
    ],
    ["StatisticElement", rowAction("StatisticElement", { value: bound("rowId") })],
    ["InviteFormElement", rowAction("InviteFormElement", { userId: bound("rowId") })],
    ...["BulkRemoveAction", "BulkSetFieldAction"].map((template): [string, Child] => [
      template,
      minimalChild("RecordList", {
        bulkAction: child(minimalChild(template, { selectedIds: bound("selectedIds") })),
      }),
    ]),
    [
      "OpenRecordAction",
      minimalChild("Selection", {
        list: child(
          minimalChild("RecordList", {
            rowActions: list(
              minimalChild("OpenRecordAction", { select: bound("select"), rowId: bound("rowId") }),
            ),
          }),
        ),
      }),
    ],
    [
      "RecordDetail",
      minimalChild("Selection", {
        detail: child(minimalChild("RecordDetail", { id: bound("selectedId") })),
      }),
    ],
    ["Conditional", stateChild("Conditional", { when: bound("value") })],
    [
      "ToggleControl",
      stateChild("ToggleControl", { value: bound("value"), setValue: bound("setValue") }),
    ],
    ...["ValueCase", "ValueCondition"].map((template): [string, Child] => [
      template,
      stateChild(template, { subject: bound("value") }),
    ]),
  ];
  const named = new Set([...entries.map(([template]) => template), "UserMenuViewElement"]);
  for (const name of LIBRARY_TABLES.keys())
    if (!named.has(name)) entries.push([name, minimalChild(name)]);
  return entries.map(([template, root]) => ({ template, root }));
}
const LIBRARY_NAMES = new Map([...LIBRARY_TABLES].map(([name, row]) => [row.table, name]));

describe("application projection edges and incomplete", () => {
  it("draws every edge kind from resolved bindings and known constructs", async () => {
    const projection = deriveApplicationProjectionV1(await router());
    expect(edges(projection)).toEqual([
      "decl:app#App contains route:/",
      "decl:app#App contains route:/people",
      "decl:app#App contains route:/people/:id",
      "decl:app#App contains route:/tasks",
      "decl:app#App renders decl:layout#Layout",
      "decl:app#App renders decl:router#Router",
      "decl:layout#Layout renders decl:layout#Nav",
      "route:/ renders decl:home#Home",
      "route:/people renders decl:people#People",
      "route:/people/:id renders decl:people#Person",
      "route:/tasks renders decl:tasks#TaskList",
      "decl:tasks#loadTasks reads collection:tasks",
      "decl:tasks#addTask writes collection:tasks",
      "decl:tasks#TaskList invokes decl:tasks#addTask",
      "decl:tasks#TaskList invokes decl:tasks#loadTasks",
      "decl:router#Router uses decl:router#routes",
      "decl:router#routes uses decl:home#Home",
      "decl:router#routes uses decl:people#People",
      "decl:router#routes uses decl:people#Person",
      "decl:router#routes uses decl:tasks#TaskList",
      "collection:tasks relates(owner) collection:people",
      "collection:tasks relates(reviewer) collection:people",
      "decl:home#Home links-to route:/tasks",
      "decl:layout#Nav links-to route:/",
      "decl:layout#Nav links-to route:/tasks",
      "decl:people#People links-to route:/people",
      "decl:people#Person links-to route:/people/:id",
    ]);
  });

  const reasons = memo(() =>
    inputsOf([
      {
        path: "src/schema.ts",
        source:
          'import { collection } from "karst/db";\nexport const Tasks = collection("tasks", { title: { type: "text" } });\n',
      },
      {
        path: "src/router.ts",
        source:
          'import { createRouter } from "@solidjs/router";\nimport { lazy } from "solid-js";\nimport { Cards } from "./cards";\n' +
          'const extra = [{ path: "/x", component: Cards }];\n' +
          // A binding cycle: `Nope` is bound but resolves to no value.
          "const Nope: any = Gone;\nconst Gone: any = Nope;\n" +
          'export const Router = createRouter({ routes: [...extra, { path: "/cards", component: Cards }, { path: "/lazy", component: lazy(() => import("./cards")) },\n' +
          '  { path: "/nope", component: Nope }, { path: "/admin", component: Cards, children: () => import("./cards") }] });\n',
      },
      {
        path: "src/cards.tsx",
        source:
          'import { For } from "solid-js";\nimport { Dynamic } from "@solidjs/web";\nimport { find } from "karst/db";\n' +
          'import { Chart } from "./widgets/index";\n' +
          "export function Header(props: { icon: any }) { return <th><props.icon /></th>; }\n" +
          "export function Pick(props: { onPick: () => void }) { return <button onClick={() => props.onPick()}>Pick</button>; }\n" +
          "export function Panels(props: { view: any }) { return <div><Dynamic component={props.view} /><Dynamic component={Chart} /></div>; }\n" +
          "export function Cards() { return <Chart />; }\n" +
          'export async function byName(name: any) { "use server"; return find({ collection: name }); }\n' +
          "export function Link(props: { id: string }) { return <a href={`/cards/${props.id}`}>Card</a>; }\n" +
          'export const later = () => import("./widgets/chart");\n' +
          "const a: any = b;\nconst b: any = a;\nexport function Loop() { return a(); }\n",
      },
      { path: "src/widgets/chart.tsx", source: "export function Chart() { return <canvas />; }\n" },
      { path: "src/widgets/index.ts", source: 'export { Chart } from "./chart";\n' },
      // A dynamic import in a statement that declares no node is the application's own mark.
      { path: "src/boot.ts", source: 'void import("./widgets/chart");\n' },
    ]),
  );

  it("marks each reason on a minimal case", async () => {
    const projection = deriveApplicationProjectionV1(await reasons());
    expect(projection.incomplete).toEqual(["dynamic-import", "route-gap"]);
    expect(reasonsOf(projection, "route:/admin~layout")).toEqual(["route-gap"]);
    expect(reasonsOf(projection, "route:/lazy")).toEqual(["dynamic-component"]);
    expect(reasonsOf(projection, "route:/nope")).toEqual(["unresolved-binding"]);
    expect(reasonsOf(projection, "decl:cards#Header")).toEqual(["lexical-head"]);
    expect(reasonsOf(projection, "decl:cards#Pick")).toEqual(["unknown-callee"]);
    expect(reasonsOf(projection, "decl:cards#Panels")).toEqual(["dynamic-component"]);
    expect(reasonsOf(projection, "decl:cards#byName")).toEqual(["computed-collection"]);
    expect(reasonsOf(projection, "decl:cards#Link")).toEqual(["computed-href"]);
    expect(reasonsOf(projection, "decl:cards#later")).toEqual(["dynamic-import"]);
    expect(reasonsOf(projection, "decl:cards#Loop")).toEqual(["unresolved-binding"]);
    expect(edges(projection)).toContain("decl:cards#Panels renders decl:widgets/chart#Chart");
  });

  it("follows a barrel re-export without a false unresolved-export", async () => {
    const projection = deriveApplicationProjectionV1(await reasons());
    expect(edges(projection)).toContain("decl:cards#Cards renders decl:widgets/chart#Chart");
    expect(reasonsOf(projection, "decl:cards#Cards")).toEqual([]);
    expect(
      nodes(projection).some(
        (line) => line.includes("unresolved-export") || line.includes("unresolved-import"),
      ),
    ).toBe(false);
  });

  it("marks drizzle uses", async () => {
    const input = await inputsOf([
      {
        path: "src/raw.ts",
        source:
          'import { drizzle } from "karst/db";\nexport async function raw() { "use server"; return drizzle({} as never); }\n',
      },
    ]);
    expect(reasonsOf(deriveApplicationProjectionV1(input), "decl:raw#raw")).toEqual(["drizzle"]);
  });

  it("marks unresolved imports and exports, which an accepted head cannot hold, on inputs the save gate would refuse", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf(
        [
          {
            path: "src/a.ts",
            source: 'import { value } from "./b";\nexport function read() { return value; }\n',
          },
          { path: "src/b.ts", source: "export const other = 1;\n" },
          {
            path: "src/c.ts",
            source: 'import { value } from "./gone";\nexport function read() { return value; }\n',
          },
        ],
        { unresolved: true },
      ),
    );
    expect(reasonsOf(projection, "decl:a#read")).toEqual(["unresolved-export"]);
    expect(reasonsOf(projection, "decl:c#read")).toEqual(["unresolved-import"]);
  });

  it("links file-route record and list pages through recordHref and listHref", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf(
        [
          FILE_ROUTER,
          {
            path: "src/schema.ts",
            source:
              'import { collection } from "karst/db";\nexport const People = collection("people", { name: { type: "text" } });\n',
          },
          {
            path: "src/routes/people/index.tsx",
            source:
              'import { recordHref } from "karst/catalog";\nexport const route = { info: { list: "people" } };\n' +
              'export default function Everyone() { return <a href={recordHref("people", "1")}>One</a>; }\n',
          },
          {
            path: "src/routes/people/[id].tsx",
            source:
              'import { listHref } from "karst/catalog";\nexport const route = { info: { record: "people" } };\n' +
              'export default function Person() { return <a href={listHref("people")}>All</a>; }\n',
          },
        ],
        { filePages: true },
      ),
    );
    expect(edges(projection).filter((line) => line.includes(" links-to "))).toEqual([
      "decl:routes/people/[id]#Person links-to route:/people",
      "decl:routes/people/index#Everyone links-to route:/people/:id",
    ]);
    expect(projection.rows.flatMap((candidate) => candidate.incomplete ?? [])).toEqual([]);
  });

  it("reads a value from a project function or useContext as of unknown origin, and a package export's result as known", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf([
        {
          path: "src/ctx.ts",
          source:
            'import { createContext, useContext } from "solid-js";\n' +
            "export const Api = createContext<{ save: () => Promise<void> }>();\nexport function useApi() { return useContext(Api)!; }\n",
        },
        {
          path: "src/consumer.tsx",
          source:
            'import { createSignal, useContext } from "solid-js";\nimport { Api, useApi } from "./ctx";\n' +
            "export function Member() { const api = useApi(); return <button onClick={() => api.save()}>Save</button>; }\n" +
            "export function Destructured() { const { save } = useApi(); return <button onClick={() => save()}>Save</button>; }\n" +
            "export function Context() { const api = useContext(Api)!; return <button onClick={() => api.save()}>Save</button>; }\n" +
            "export function Counter() { const [count, setCount] = createSignal(0); return <button onClick={() => setCount(count() + 1)}>{count()}</button>; }\n",
        },
      ]),
    );
    expect(reasonsOf(projection, "decl:consumer#Member")).toEqual(["unknown-callee"]);
    expect(reasonsOf(projection, "decl:consumer#Destructured")).toEqual(["unknown-callee"]);
    expect(reasonsOf(projection, "decl:consumer#Context")).toEqual(["unknown-callee"]);
    expect(reasonsOf(projection, "decl:consumer#Counter")).toEqual([]);
  });

  it("reads the error and reset of an inline solid-js Errored fallback as Solid's own, and no other parameter", async () => {
    const own =
      "{ fallback: (error: () => unknown, reset: () => void) => unknown; children?: unknown }";
    const projection = deriveApplicationProjectionV1(
      await inputsOf([
        {
          path: "src/own.tsx",
          source: `export function Panel(props: ${own}) { return <div />; }\n`,
        },
        {
          path: "src/again.ts",
          source: 'import { Errored } from "solid-js";\nexport const Again = Errored;\n',
        },
        {
          path: "src/project.tsx",
          source:
            'import { Panel } from "./own";\nimport { Again } from "./again";\n' +
            // A project component's fallback prop (no project binding is named Errored: KST_RESERVED_BINDING_NAME).
            "export function Prop() { return <Panel fallback={(error, reset) => <p>{String(error())}</p>}><p /></Panel>; }\n" +
            // The solid-js export under a project module's name for it (a module re-exports only project modules).
            "export function Aliased() { return <Again fallback={(error, reset) => <p>{String(error())}</p>}><p /></Again>; }\n",
        },
        {
          path: "src/boundaries.tsx",
          source:
            'import { Errored, For, Loading } from "solid-js";\nimport { Errored as WebErrored } from "@solidjs/web";\n' +
            'import { ErrorState } from "karst/catalog";\n' +
            "export function Catalog() { return <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}><p /></Errored>; }\n" +
            "export function Reset() { return <Errored fallback={(error, reset) => <button onClick={() => reset()}>Again</button>}><p /></Errored>; }\n" +
            "export function Web() { return <WebErrored fallback={function (error) { return <p>{String(error())}</p>; }}><p /></WebErrored>; }\n" +
            // Not Solid's: a parameter with a default, another control's fallback, another attribute of Errored, a
            // function that is not the attribute's value, and a nested callback's parameter of the same name.
            "export function Defaulted(props: { onFail: () => unknown }) { return <Errored fallback={(error = props.onFail) => <p>{String(error())}</p>}><p /></Errored>; }\n" +
            "export function Other() { return <Loading fallback={(error: any) => <p>{String(error())}</p>}><p /></Loading>; }\n" +
            "export function OtherAttribute() { return <Errored fallback={<p />} onCaught={(error: any) => error()}><p /></Errored>; }\n" +
            "function wrap(fallback: (error: () => unknown) => unknown) { return fallback; }\n" +
            "export function Wrapped() { return <Errored fallback={wrap((error) => <p>{String(error())}</p>)}><p /></Errored>; }\n" +
            "export function Shadowed() { return <Errored fallback={(error) => <For each={[1]}>{(error) => <p>{error()}</p>}</For>}><p /></Errored>; }\n" +
            // The caught value is the project's: the accessor's call keeps the mark where its result is called or held.
            "const handler = () => 1;\n" +
            "export function Caught() { return <Errored fallback={(error) => <p>{(error() as Error).toString()}</p>}><p /></Errored>; }\n" +
            "export function CaughtOptional() { return <Errored fallback={(error) => <p>{(error() as { retry?: () => string })?.retry?.()}</p>}><p /></Errored>; }\n" +
            "export function CaughtCalled() { return <Errored fallback={(error: any) => <p>{error()()}</p>}><p /></Errored>; }\n" +
            "export function CaughtBang() { return <Errored fallback={(error: any) => <p>{error()!()}</p>}><p /></Errored>; }\n" +
            "export function CaughtChained() { return <Errored fallback={(error: any) => <p>{error()?.retry()}</p>}><p /></Errored>; }\n" +
            "export function CaughtOr() { return <Errored fallback={(error: any) => <p>{(error() ?? handler)()}</p>}><p /></Errored>; }\n" +
            "export function CaughtEither(props: { on: boolean }) { return <Errored fallback={(error: any) => <p>{(props.on ? error() : handler)()}</p>}><p /></Errored>; }\n" +
            "export function CaughtHeld() { return <Errored fallback={(error) => { const caught = error() as any; return <p>{caught()}</p>; }}><p /></Errored>; }\n" +
            "export function CaughtRun() { return <Errored fallback={(error: any) => { const run = error() ?? handler; return <p>{run()}</p>; }}><p /></Errored>; }\n" +
            "export function CaughtComma() { return <Errored fallback={(error: any) => <p>{(0, error())()}</p>}><p /></Errored>; }\n" +
            // A `this` parameter moves the accessor; an event handler, a ref and a JSX child are called by their receiver.
            "export function CaughtThis() { return <Errored fallback={function (this: void, error: any) { return <p>{error()()}</p>; }}><p /></Errored>; }\n" +
            "export function CaughtHandler() { return <Errored fallback={(error: any) => <button onClick={error()}>Again</button>}><p /></Errored>; }\n" +
            "export function CaughtChild() { return <Errored fallback={(error: any) => <p>{error()}</p>}><p /></Errored>; }\n" +
            // Where the caught value is only read, shown or passed on, the accessor's call draws nothing.
            "export function Passed() { return <Errored fallback={(error) => <p>{String(error())}</p>}><p /></Errored>; }\n" +
            "export function Shown() { return <Errored fallback={(error) => <p title={`${error()}`}>{error() instanceof Error ? (error() as Error).message : String(error() ?? handler())}</p>}><p /></Errored>; }\n" +
            // A fallback that is not written in the attribute: the mark is on the declaration holding the function.
            "function retry(error: () => unknown, reset: () => void) { return <button onClick={() => reset()}>{String(error())}</button>; }\n" +
            "export function Reference() { return <Errored fallback={retry}><p /></Errored>; }\n" +
            "export function Held() { const held = (error: () => unknown) => <p>{String(error())}</p>; return <Errored fallback={held}><p /></Errored>; }\n",
        },
      ]),
    );
    const reasons = (module: string, names: readonly string[]) =>
      Object.fromEntries(
        names.map((name) => [name, reasonsOf(projection, `decl:${module}#${name}`)]),
      );
    expect(
      reasons("boundaries", ["Catalog", "Reset", "Web", "Passed", "Shown", "Reference"]),
    ).toEqual({
      Catalog: [],
      Reset: [],
      Web: [],
      Passed: [],
      Shown: [],
      Reference: [],
    });
    const marked = [
      ...["Defaulted", "Other", "OtherAttribute", "Wrapped", "Shadowed"],
      ...["Caught", "CaughtOptional", "CaughtCalled", "CaughtBang", "CaughtChained"],
      ...["CaughtOr", "CaughtEither", "CaughtHeld", "CaughtRun", "CaughtComma"],
      ...["CaughtThis", "CaughtHandler", "CaughtChild", "retry", "Held"],
    ];
    expect(reasons("boundaries", marked)).toEqual(
      Object.fromEntries(marked.map((name) => [name, ["unknown-callee"]])),
    );
    expect(reasons("boundaries", ["wrap", "handler"])).toEqual({ wrap: [], handler: [] });
    expect(reasons("project", ["Prop", "Aliased"])).toEqual({
      Prop: ["unknown-callee"],
      Aliased: [],
    });
  });

  // Calls on a call's result that draw no mark (BUGS #6531): the Errored rule leaves them as they were.
  it("leaves a call on a call's result unmarked outside the value an Errored caught", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf([
        {
          path: "src/hooks.ts",
          source:
            'import { createSignal } from "solid-js";\n' +
            "export function useData() { const [data] = createSignal(1); return data; }\n" +
            "export function make() { return () => 1; }\n",
        },
        {
          path: "src/everyday.tsx",
          source:
            'import { Errored, createMemo, createSignal } from "solid-js";\nimport { make, useData } from "./hooks";\n' +
            "export function Hook() { const data = useData(); return <p>{data()}</p>; }\n" +
            "export function Rows() { const rows = createMemo(() => [1]); return <p>{rows()?.map((row) => row + 1)}</p>; }\n" +
            "export function Signal() { const [value] = createSignal(1); return <p>{value()?.toFixed(2)}</p>; }\n" +
            "export function Made() { return <p>{make()()}</p>; }\n" +
            "export function Bang(props: { onDone?: () => void }) { return <button onClick={() => props.onDone!()}>Done</button>; }\n" +
            "export function InFallback() { return <Errored fallback={(error) => <p>{make()()}{String(error())}</p>}><p /></Errored>; }\n",
        },
      ]),
    );
    for (const name of ["Hook", "Rows", "Signal", "Made", "Bang", "InFallback"])
      expect(reasonsOf(projection, `decl:everyday#${name}`), name).toEqual([]);
  });

  it("marks a relative literal href computed and leaves fragments, queries and URLs alone", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf([
        {
          path: "src/links.tsx",
          source:
            'export function Relative() { return <a href="b">B</a>; }\n' +
            'export function Elsewhere() { return <nav><a href="#top">Top</a><a href="?q=1">Q</a><a href="https://example.com">X</a><a href="//example.com">Y</a></nav>; }\n',
        },
      ]),
    );
    expect(reasonsOf(projection, "decl:links#Relative")).toEqual(["computed-href"]);
    expect(reasonsOf(projection, "decl:links#Elsewhere")).toEqual([]);
  });

  it("finds the render-prop shell below Suspense and links an AppNav listHref item", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf([
        {
          path: "src/schema.ts",
          source:
            'import { collection } from "karst/db";\nexport const People = collection("people", { name: { type: "text" } });\n',
        },
        {
          path: "src/router.ts",
          source:
            'import { createRouter, defineRoutes } from "@solidjs/router";\nimport { Home, People } from "./pages";\n' +
            'export const routes = defineRoutes([{ path: "/", component: Home }, { path: "/people", component: People, info: { list: "people" } }]);\n' +
            "export const Router = createRouter({ routes });\n",
        },
        {
          path: "src/pages.tsx",
          source:
            "export function Home() { return <p />; }\nexport function People() { return <p />; }\n",
        },
        {
          path: "src/app.tsx",
          source:
            'import { Suspense } from "solid-js";\nimport { Router } from "./router";\nimport { Layout } from "./layout";\n' +
            "export function App() { return <Router>{(p) => <Suspense><Layout>{p.children}</Layout></Suspense>}</Router>; }\n",
        },
        {
          path: "src/layout.tsx",
          source:
            "export function Layout(props: { children?: any }) { return <div>{props.children}</div>; }\n",
        },
        {
          path: "src/menu.tsx",
          source:
            'import { AppNav, listHref } from "karst/catalog";\n' +
            'export function Menu() { return <AppNav title="App" items={[{ label: "People", href: listHref("people") }]} currentPath={() => "/"} />; }\n',
        },
      ]),
    );
    expect(row(projection, "decl:layout#Layout")?.kind).toBe("shell");
    expect(row(projection, "decl:menu#Menu")).toEqual({
      id: "decl:menu#Menu",
      kind: "shell",
      name: "Menu",
    });
    expect(edges(projection)).toContain("decl:menu#Menu links-to route:/people");
  });

  it("finds the render-prop shell below a Show imported from solid-js or @solidjs/web", async () => {
    for (const specifier of ["solid-js", "@solidjs/web"]) {
      const projection = deriveApplicationProjectionV1(
        await inputsOf([
          {
            path: "src/router.ts",
            source:
              'import { createRouter, defineRoutes } from "@solidjs/router";\nimport { Home } from "./pages";\n' +
              'export const routes = defineRoutes([{ path: "/", component: Home }]);\n' +
              "export const Router = createRouter({ routes });\n",
          },
          { path: "src/pages.tsx", source: "export function Home() { return <p />; }\n" },
          {
            path: "src/app.tsx",
            source:
              `import { Show } from "${specifier}";\nimport { Router } from "./router";\nimport { Layout } from "./layout";\n` +
              "export function App() { return <Router>{(p) => <Show when={true}><Layout>{p.children}</Layout></Show>}</Router>; }\n",
          },
          {
            path: "src/layout.tsx",
            source:
              "export function Layout(props: { children?: any }) { return <div>{props.children}</div>; }\n",
          },
        ]),
      );
      expect(row(projection, "decl:layout#Layout")?.kind, specifier).toBe("shell");
    }
  });

  it("a declaration rendering a Router contains that Router's top-level routes", async () => {
    const contained = (projection: ApplicationProjectionV1) =>
      edges(projection).filter((line) => line.startsWith("decl:app#App contains "));
    expect(
      contained(
        deriveApplicationProjectionV1(
          await inputsOf(
            [
              FILE_ROUTER,
              filePage("index.tsx", "Home"),
              filePage("people.tsx", "People"),
              filePage("people/index.tsx", "Everyone"),
              {
                path: "src/app.tsx",
                source:
                  'import { Router } from "./router";\nexport function App() { return <Router>{(props) => props.children}</Router>; }\n',
              },
            ],
            { filePages: true },
          ),
        ),
      ),
    ).toEqual(["decl:app#App contains route:/", "decl:app#App contains route:/people~layout"]);
    const home = { path: "src/pages.tsx", source: "export function Home() { return <p />; }\n" };
    const table = (name: string, route: string) => ({
      path: `src/${name.toLowerCase()}.ts`,
      source:
        'import { createRouter } from "@solidjs/router";\nimport { Home } from "./pages";\n' +
        `export const ${name} = createRouter({ routes: [{ path: "${route}", component: Home }] });\n`,
    });
    const app = (body: string, doc = "") => ({
      path: "src/app.tsx",
      source:
        'import { A } from "./a";\nimport { B } from "./b";\n' +
        `${doc}export function App() { return <>${body}</>; }\n`,
    });
    const tables = [home, table("A", "/"), table("B", "/other")];
    const read = async (files: Parameters<typeof inputsOf>[0]) =>
      deriveApplicationProjectionV1(await inputsOf(files));
    // Each Router's host contains its own table's routes only.
    expect(contained(await read([...tables, app("<A />")]))).toEqual([
      "decl:app#App contains route:/",
    ]);
    expect(contained(await read([...tables, app("<A /><B />")]))).toEqual([
      "decl:app#App contains route:/",
      "decl:app#App contains route:/other",
    ]);
    // A module's second table is a gap: which of its Routers serves the read rows is not told apart.
    const two = {
      path: "src/a.ts",
      source: `${table("A", "/").source}export const Other = createRouter({ routes: [{ path: "/x", component: Home }] });\n`,
    };
    expect(contained(await read([home, two, table("B", "/other"), app("<A />")]))).toEqual([]);
    // The host's area does not reach the routes it contains.
    const tagged = await read([...tables, app("<A />", "/** @area sales */\n")]);
    expect(row(tagged, "decl:app#App")?.area).toBe("sales");
    expect(row(tagged, "route:/")?.area).toBeUndefined();
  });

  it("draws no edge outside the construct list", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf([
        {
          path: "src/router.ts",
          source:
            'import { createRouter } from "@solidjs/router";\nimport { Page } from "./page";\n' +
            'export const Router = createRouter({ routes: [{ path: "/tasks", component: Page }] });\n',
        },
        {
          path: "src/button.tsx",
          source:
            "export function Button(props: { href: string }) { return <button>{props.href}</button>; }\n",
        },
        {
          path: "src/page.tsx",
          source:
            'import { Button } from "./button";\n' +
            'const TARGET = "/tasks";\nfunction find(options: { collection: string }) { return options.collection; }\n' +
            'export function Page() { return <section title="/tasks"><Button href="/tasks" />{find({ collection: "tasks" })}{TARGET}</section>; }\n',
        },
      ]),
    );
    expect(edges(projection).filter((line) => / (links-to|reads|writes) /u.test(line))).toEqual([]);
    expect(reasonsOf(projection, "decl:page#Page")).toEqual([]);
  });

  describe("relationshipOptions reads", () => {
    const optionsApp = memo(() =>
      inputsOf([
        {
          path: "src/schema.ts",
          source:
            'import { collection } from "karst/db";\n' +
            'export const People = collection("people", { name: { type: "text" } });\n' +
            'export const Projects = collection("projects", { title: { type: "text" } });\n' +
            'export const Notes = collection("notes", { body: { type: "text" }, deal: { type: "relationship", collection: "deals" } });\n' +
            'export const Deals = collection("deals", { title: { type: "text" }, contact: { type: "relationship", collection: "people" },\n' +
            '  project: { type: "relationship", collection: "projects" }, notes: { type: "join", collection: "notes", on: "deal" } });\n',
        },
        {
          path: "src/options.tsx",
          source:
            'import { aggregate, distinct, find, findById, relationshipOptions } from "karst/db";\n' +
            'export async function grouped() { "use server"; return aggregate({ collection: "people", measures: { all: { count: true } } }); }\n' +
            'export async function values() { "use server"; return distinct({ collection: "deals", field: "title" }); }\n' +
            'export async function pair() { "use server"; return relationshipOptions({ collection: "deals", field: "contactId" }); }\n' +
            'export async function computedField(name: string) { "use server"; return relationshipOptions({ collection: "deals", field: name as never }); }\n' +
            'export async function computedCollection(name: string) { "use server"; return relationshipOptions({ collection: name as never, field: "contactId" }); }\n' +
            'export async function unknownCollection() { "use server"; return relationshipOptions({ collection: "nope", field: "contactId" }); }\n' +
            'export async function spread(rest: object) { "use server"; return relationshipOptions({ collection: "deals", field: "contactId", ...rest }); }\n' +
            'export async function castField() { "use server"; return relationshipOptions({ collection: "deals", field: "contactId" as never }); }\n' +
            'export async function castOptions() { "use server"; return relationshipOptions({ collection: "deals", field: "contactId" } as never); }\n' +
            'export async function castFind() { "use server"; return find({ collection: "deals" as never }); }\n' +
            'export async function castFindOptions() { "use server"; return find({ collection: "deals" } as never); }\n' +
            'export async function noRelationships(name: string) { "use server"; return relationshipOptions({ collection: "people", field: name as never }); }\n' +
            'export async function joinField() { "use server"; return relationshipOptions({ collection: "deals", field: "notes" }); }\n' +
            'export async function plainField() { "use server"; return relationshipOptions({ collection: "deals", field: "title" }); }\n' +
            'export async function rolled() { "use server"; return find({ collection: "people", rollups: { open: { from: "deals", on: "contactId", count: true }, again: { from: "deals", on: "contactId", count: true } } }); }\n' +
            'export async function rolledOne(id: string) { "use server"; return findById({ collection: "people", id, rollups: { open: { from: "deals", on: "contactId", count: true } } }); }\n' +
            'export async function rolledComputed(rollups: object) { "use server"; return find({ collection: "people", rollups: rollups as never }); }\n' +
            'export async function rolledEntry(rollup: object) { "use server"; return find({ collection: "people", rollups: { n: rollup as never } }); }\n' +
            'export async function rolledFrom(from: string) { "use server"; return find({ collection: "people", rollups: { n: { from: from as never, on: "contactId", count: true } } }); }\n' +
            'export async function rolledSpread(rest: object) { "use server"; return find({ collection: "people", rollups: { n: { from: "deals", on: "contactId", count: true }, ...rest } }); }\n' +
            "export function Picker(props: { name: string }) {\n" +
            '  return <Field loadOptions={() => (async (field: string) => { "use server"; return relationshipOptions({ collection: "deals", field: field as never }); })(props.name)} />;\n' +
            "}\nfunction Field(props: { loadOptions: () => unknown }) { return <p />; }\n",
        },
      ]),
    );
    const readsOf = (projection: ApplicationProjectionV1, id: string) =>
      edges(projection)
        .filter((line) => line.startsWith(`${id} reads `))
        .map((line) => line.slice(id.length + 7));

    it("reads the collection of an aggregate and a distinct", async () => {
      const projection = deriveApplicationProjectionV1(await optionsApp());
      expect(readsOf(projection, "decl:options#grouped")).toEqual(["collection:people"]);
      expect(readsOf(projection, "decl:options#values")).toEqual(["collection:deals"]);
    });

    it("reads each literal rollup's from beside a find's collection", async () => {
      const projection = deriveApplicationProjectionV1(await optionsApp());
      expect(readsOf(projection, "decl:options#rolled")).toEqual([
        "collection:deals",
        "collection:people",
      ]);
      expect(reasonsOf(projection, "decl:options#rolled")).toEqual([]);
      // A record page's findById reads its rollups' from as well.
      expect(readsOf(projection, "decl:options#rolledOne")).toEqual([
        "collection:deals",
        "collection:people",
      ]);
    });

    it("marks computed-collection for rollups, an entry or a from that is not literal", async () => {
      const projection = deriveApplicationProjectionV1(await optionsApp());
      for (const name of ["rolledComputed", "rolledEntry", "rolledFrom", "rolledSpread"]) {
        expect(reasonsOf(projection, `decl:options#${name}`), name).toEqual([
          "computed-collection",
        ]);
        expect(readsOf(projection, `decl:options#${name}`), name).toContain("collection:people");
      }
    });

    it("reads the one target of a literal pair", async () => {
      const projection = deriveApplicationProjectionV1(await optionsApp());
      expect(readsOf(projection, "decl:options#pair")).toEqual(["collection:people"]);
      expect(reasonsOf(projection, "decl:options#pair")).toEqual([]);
    });

    it("looks through a type-only `as` on a member or the options object, as the operation decoder does", async () => {
      const projection = deriveApplicationProjectionV1(await optionsApp());
      for (const name of ["castField", "castOptions"]) {
        expect(readsOf(projection, `decl:options#${name}`), name).toEqual(["collection:people"]);
        expect(reasonsOf(projection, `decl:options#${name}`), name).toEqual([]);
      }
      for (const name of ["castFind", "castFindOptions"]) {
        expect(readsOf(projection, `decl:options#${name}`), name).toEqual(["collection:deals"]);
        expect(reasonsOf(projection, `decl:options#${name}`), name).toEqual([]);
      }
    });

    it("reads every stored relationship target of a literal collection with a computed field, and marks nothing", async () => {
      const projection = deriveApplicationProjectionV1(await optionsApp());
      expect(readsOf(projection, "decl:options#computedField")).toEqual([
        "collection:people",
        "collection:projects",
      ]);
      expect(reasonsOf(projection, "decl:options#computedField")).toEqual([]);
    });

    it("marks computed-collection, with no edge, for a computed collection, one naming no collection, or a later spread", async () => {
      const projection = deriveApplicationProjectionV1(await optionsApp());
      for (const name of ["computedCollection", "unknownCollection", "spread"]) {
        expect(reasonsOf(projection, `decl:options#${name}`), name).toEqual([
          "computed-collection",
        ]);
        expect(readsOf(projection, `decl:options#${name}`), name).toEqual([]);
      }
    });

    it("projects a filled CreateRecordAction: reads of its link's target, a write of its collection, and no computed-collection", async () => {
      const filled = await filledModule(
        "CreateRecordAction",
        {
          collection: { kind: "literal", value: "deals" },
          fields: {
            kind: "literal",
            value: [
              { name: "title", label: "Title", input: "text", required: true },
              {
                name: "contactId",
                label: "Contact",
                input: "relationship",
                required: false,
                collection: "people",
              },
            ],
          },
          // The host derives this from `fields`; this fill is below it.
          relationshipInputs: { kind: "literal", value: true },
        },
        "src/create.tsx",
      );
      // The printed declaration is exported; its link picker passes the entry's name, computed.
      const source = filled.source;
      expect(source).toContain(
        'relationshipOptions({ collection: "deals", field: name as never })',
      );
      const projection = deriveApplicationProjectionV1(
        await inputsOf([
          {
            path: "src/schema.ts",
            source:
              'import { collection } from "karst/db";\n' +
              'export const People = collection("people", { name: { type: "text" } }, { title: "name" });\n' +
              'export const Deals = collection("deals", { title: { type: "text", required: true }, contact: { type: "relationship", collection: "people" } });\n',
          },
          { path: "src/create.tsx", source },
        ]),
      );
      const id = `decl:create#${filled.name}`;
      expect(readsOf(projection, id)).toEqual(["collection:people"]);
      expect(edges(projection).filter((line) => line.startsWith(`${id} writes `))).toEqual([
        `${id} writes collection:deals`,
      ]);
      expect(reasonsOf(projection, id)).toEqual([]);
    });

    // Helpers S2: the loaders check the bar's filters with `filterBarWhere`; the instance still calls
    // find and count, so its edges are the ones it drew with the check printed inline.
    it("projects a filled RecordList and DataSource: their reads, writes and links-to edges", async () => {
      const literal = (value: unknown) => ({ kind: "literal", value }) as never;
      const field = (name: string) => ({ kind: "field-path", path: [name] }) as never;
      const list = await filledModule(
        "RecordList",
        {
          collection: literal("tasks"),
          titleField: field("title"),
          presentation: literal("table"),
          ownerField: field("ownerId"),
          searchField: field("title"),
          filterFields: literal([
            { name: "status", label: "Status", kind: "enum" },
            { name: "projectId", label: "Project", kind: "relationship" },
          ]),
          relationshipFilters: literal(true),
          titleLinked: literal(true),
        },
        "src/list.tsx",
      );
      const source = await filledModule(
        "DataSource",
        {
          collection: literal("tasks"),
          ownerField: field("ownerId"),
          views: {
            kind: "child-list",
            items: [
              // A view that draws no mark of its own, so the marks below are the loaders'.
              { table: libraryTable("BadgeElement"), fills: {} },
            ],
          } as never,
        },
        "src/source.tsx",
      );
      for (const printed of [list, source])
        expect(printed.source).toMatch(/const barWhere\d* = filterBarWhere\(filters\d*\);/u);
      const projection = deriveApplicationProjectionV1(
        await inputsOf(
          [
            FILE_ROUTER,
            {
              path: "src/schema.ts",
              source:
                'import { collection } from "karst/db";\n' +
                'export const Projects = collection("projects", { title: { type: "text", required: true } }, { title: "title" });\n' +
                'export const Tasks = collection("tasks", { title: { type: "text", required: true }, status: { type: "enum", values: ["open", "done"] },\n' +
                '  ownerId: { type: "text" }, project: { type: "relationship", collection: "projects" } }, { title: "title" });\n',
            },
            { path: "src/list.tsx", source: list.source },
            { path: "src/source.tsx", source: source.source },
            {
              path: "src/routes/tasks/index.tsx",
              source:
                `import { ${list.name} } from "../../list";\nimport { ${source.name} } from "../../source";\n` +
                'export const route = { info: { list: "tasks" } };\n' +
                `export default function Tasks() { return <main><${list.name} /><${source.name} /></main>; }\n`,
            },
            {
              path: "src/routes/tasks/[id].tsx",
              source:
                'export const route = { info: { record: "tasks" } };\n' +
                "export default function Task() { return <p>Task</p>; }\n",
            },
          ],
          { filePages: true },
        ),
      );
      expect(
        edges(projection).filter(
          (line) => / (reads|writes|links-to) /u.test(line) && !line.startsWith("decl:routes/"),
        ),
      ).toEqual([
        `decl:list#${list.name} reads collection:projects`,
        `decl:list#${list.name} reads collection:tasks`,
        `decl:source#${source.name} reads collection:tasks`,
        `decl:list#${list.name} links-to route:/tasks/:id`,
      ]);
      // The printed check marked each loader unknown-callee; the call that replaces it resolves to
      // a package export, so neither adopting template draws the mark.
      expect([
        reasonsOf(projection, `decl:list#${list.name}`),
        reasonsOf(projection, `decl:source#${source.name}`),
      ]).toEqual([[], []]);
    });

    it("draws no unknown-callee mark for the Errored fallback a filled Boundary or DashboardPage prints", async () => {
      const literal = (value: unknown) => ({ kind: "literal", value }) as never;
      const boundary = await filledModule(
        "Boundary",
        {
          content: { kind: "child-template", table: libraryTable("BadgeElement"), fills: {} },
        } as never,
        "src/boundary.tsx",
      );
      const dashboard = await filledModule(
        "DashboardPage",
        {
          collection: literal("tasks"),
          // With count cards the page prints its Errored.
          counts: literal([{ label: "Open", where: { status: { equals: "open" } } }]),
        },
        "src/dashboard.tsx",
      );
      for (const printed of [boundary, dashboard])
        expect(printed.source).toContain(
          "<Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>",
        );
      const projection = deriveApplicationProjectionV1(
        await inputsOf([
          {
            path: "src/schema.ts",
            source:
              'import { collection } from "karst/db";\n' +
              'export const Tasks = collection("tasks", { title: { type: "text", required: true }, status: { type: "enum", values: ["open", "done"] } }, { title: "title" });\n',
          },
          { path: "src/boundary.tsx", source: boundary.source },
          { path: "src/dashboard.tsx", source: dashboard.source },
        ]),
      );
      expect(reasonsOf(projection, `decl:boundary#${boundary.name}`)).toEqual([]);
      // The dashboard's count card links to a computed href; that mark is its own.
      expect(reasonsOf(projection, `decl:dashboard#${dashboard.name}`)).toEqual(["computed-href"]);
    });

    it("draws unknown-callee on a filled catalog template's declarations only for calls through a prop, a parameter or a call's result", async () => {
      const fills = everyTemplateFill();
      const filled = await Promise.all(
        fills.map(({ root }, index) =>
          filledModule(LIBRARY_NAMES.get(root.table)!, root.fills, `src/filled${index}.tsx`),
        ),
      );
      const projection = deriveApplicationProjectionV1(
        await inputsOf([
          {
            path: "src/schema.ts",
            source:
              'import { collection } from "karst/db";\n' +
              'export const Projects = collection("projects", { title: { type: "text", required: true } }, { title: "title" });\n' +
              'export const Tasks = collection("tasks", { title: { type: "text", required: true }, status: { type: "enum", values: ["open", "done"] },\n' +
              '  ownerId: { type: "text" }, dueAt: { type: "date" }, points: { type: "number" }, done: { type: "boolean" }, attachment: { type: "blob" },\n' +
              '  project: { type: "relationship", collection: "projects" }, parent: { type: "relationship", collection: "tasks" } }, { title: "title" });\n',
          },
          ...filled.map((printed, index) => ({
            path: `src/filled${index}.tsx`,
            source: printed.source,
          })),
        ]),
      );
      // Every declaration a fill writes: the template's own and, in a host, its child components.
      const marked = fills.flatMap(({ template }, index) => {
        const ids = projection.rows
          .filter((candidate) => candidate.id.startsWith(`decl:filled${index}#`))
          .filter((candidate) => candidate.incomplete?.includes("unknown-callee") === true)
          .map((candidate) => candidate.id.slice(candidate.id.indexOf("#") + 1));
        return ids.length === 0 ? [] : [`${template}: ${ids.join(",")}`];
      });
      // What keeps the mark: a call through a prop or a parameter (the accessor a host hands its
      // child's component, a catalog component's or `For`'s callback parameter, a program's
      // `submit` and `cancel`), a method of a value read through one, and a method of a call's
      // result (OpenRouteAction's `route.split("/").map(...)`).
      expect(marked).toEqual([
        "Form: Form",
        "Wizard: Wizard",
        "RowsTable: DataSourceViews",
        "RowsChart: DataSourceViews",
        "RowsEach: DataSource",
        "FieldValue: DataSource",
        "FieldCase: DataSource,DataSourceViewsContent",
        "FieldCondition: DataSource,DataSourceViewsContent",
        "InlineEditField: DataSource",
        "RecordComments: DataSource,DataSourceViewsContent",
        "RelatedRecordList: DataSource,DataSourceViewsContent",
        "OpenRecordPageAction: RecordListRowActions",
        "OpenRouteAction: RecordList",
        "BulkRemoveAction: RecordList",
        "BulkSetFieldAction: RecordList",
        "OpenRecordAction: SelectionList",
        "RecordDetail: SelectionDetail",
        "Conditional: StateBooleanContent",
        "ToggleControl: StateBooleanContent",
        "ValueCase: StateBooleanContent",
        "ValueCondition: StateBooleanContent",
      ]);
    });

    it("draws no edge and no mark for a collection without relationships or a literal field that is no stored relationship", async () => {
      const projection = deriveApplicationProjectionV1(await optionsApp());
      for (const name of ["noRelationships", "joinField", "plainField"]) {
        expect(readsOf(projection, `decl:options#${name}`), name).toEqual([]);
        expect(reasonsOf(projection, `decl:options#${name}`), name).toEqual([]);
      }
    });

    it("gives a component whose server prop calls it with a computed field the reads of the collection's relationship targets", async () => {
      const projection = deriveApplicationProjectionV1(await optionsApp());
      expect(readsOf(projection, "decl:options#Picker")).toEqual([
        "collection:people",
        "collection:projects",
      ]);
      expect(reasonsOf(projection, "decl:options#Picker")).toEqual([]);
    });
  });
});

/** Each non-area node's area, rule and `via`, or its candidates, sorted by id. */
const membershipOf = (projection: ApplicationProjectionV1) =>
  projection.rows
    .filter((candidate) => candidate.kind !== "area")
    .map((candidate) => {
      if (candidate.area === undefined)
        return `${candidate.id}${candidate.areaCandidates === undefined ? "" : ` ? ${candidate.areaCandidates.join(",")}`}`;
      const rule = projection.areas.membership[candidate.id]!.rule;
      expect(candidate.areaInferred?.rule).toBe(
        ["tag", "module-default", "assembly"].includes(rule) ? undefined : rule,
      );
      return `${candidate.id} ${candidate.area} ${rule}${candidate.areaInferred === undefined ? "" : ` ${candidate.areaInferred.via.join(",")}`}`;
    })
    .sort();
const areaRows = (projection: ApplicationProjectionV1) =>
  projection.rows.filter((candidate) => candidate.kind === "area");
const bytesOf = (projection: ApplicationProjectionV1) =>
  canonicalJsonText({ ...projection, modules: [...projection.modules].sort() });

// Customers (under CRM by its record), Deals and Billing, with a helper of each kind of inference.
const AREA_APP: Sources = [
  {
    path: "src/schema.ts",
    source:
      'import { collection } from "karst/db";\n' +
      '/** @area customers */\nexport const Customers = collection("customers", { name: { type: "text" } });\n' +
      '/** @area deals */\nexport const Deals = collection("deals", { title: { type: "text" } });\n' +
      'export const Notes = collection("notes", { body: { type: "text" } });\n',
  },
  { path: "src/areas/crm.area.ts", source: '/** @area-record {"slug":"crm","name":"CRM"} */\n' },
  {
    path: "src/areas/customers.area.ts",
    source:
      '/** @area-record {"slug":"customers","name":"Customers","parent":"crm",\n *   "description":"People we sell to."} */\n',
  },
  {
    path: "src/customers/api.ts",
    source:
      'import { find } from "karst/db";\nimport { query } from "@solidjs/router";\n' +
      'export const customersQuery = query(async () => { "use server"; return [find({ collection: "customers" }), find({ collection: "notes" })]; }, "customers");\n',
  },
  {
    path: "src/customers/picker.tsx",
    source:
      'import { createAsync } from "@solidjs/router";\nimport { customersQuery } from "./api";\n' +
      "export function CustomerPicker() { const rows = createAsync(() => customersQuery()); return <select>{String(rows())}{pickerLabel()}</select>; }\n" +
      'function pickerLabel() { return "Pick"; }\n',
  },
  {
    path: "src/customers/list.tsx",
    source:
      'import { formatMoney } from "../lib/format";\nimport { shout } from "../lib/text";\nimport { even } from "../lib/parity";\n' +
      'import { shared } from "../lib/shared";\nimport { secretRate } from "./internal";\n' +
      "/** Lists customers.\n * @area customers\n * Shown on the home page. */\n" +
      'export function CustomerList() { return <ul>{formatMoney(secretRate())}{shout("a")}{String(even(2))}{shared()}</ul>; }\n',
  },
  {
    path: "src/customers/internal.ts",
    source:
      "/**\n * @area customers\n * @internal\n */\nexport function secretRate() { return 2; }\n",
  },
  {
    path: "src/crm/home.tsx",
    source:
      'import { shared } from "../lib/shared";\nimport { secretRate } from "../customers/internal";\n' +
      "/** @area crm */\nexport function CrmHome() { return <p>{shared()}{secretRate()}</p>; }\n",
  },
  {
    path: "src/deals/board.tsx",
    source:
      'import { CustomerPicker } from "../customers/picker";\nimport { formatMoney } from "../lib/format";\n' +
      'import { secretRate } from "../customers/internal";\n' +
      "/** @area deals */\nexport function DealBoard() { return <div><CustomerPicker />{formatMoney(secretRate())}</div>; }\n",
  },
  {
    path: "src/deals/stats.ts",
    source:
      'import { count } from "karst/db";\nimport { query } from "@solidjs/router";\n' +
      "/** @area deals */\nexport function dealStats() { return 1; }\n" +
      'export const customerCount = query(async () => { "use server"; return count({ collection: "customers" }); }, "count");\n',
  },
  {
    path: "src/deals/ping.ts",
    source:
      'import { pong } from "../lib/pong";\n/** @area deals */\nexport function ping(n: number): number { return n > 0 ? pong(n - 1) : 0; }\n',
  },
  {
    path: "src/lib/pong.ts",
    source:
      'import { ping } from "../deals/ping";\nexport function pong(n: number): number { return n > 0 ? ping(n - 1) : 0; }\n',
  },
  {
    path: "src/billing/index.tsx",
    source:
      "/** @area billing */\n\n/** @area customers */\nexport function Invoice() { return <p>{invoiceTotal()}</p>; }\n" +
      "function invoiceTotal() { return 1; }\n",
  },
  {
    path: "src/mixed.tsx",
    source:
      'import { find } from "karst/db";\n/** @area customers */\nexport function CustomerBadge() { return <b />; }\n' +
      "/** @area deals */\nexport function DealBadge() { return <b>{String(mixedFind())}</b>; }\n" +
      'export function badgeLabel() { return "x"; }\nexport async function mixedFind() { "use server"; return find({ collection: "customers" }); }\n',
  },
  {
    path: "src/dashboard.tsx",
    source:
      'import { CustomerPicker } from "./customers/picker";\nimport { shout } from "./lib/text";\n' +
      'export function Dashboard() { return <div><CustomerPicker />{shout("d")}</div>; }\n',
  },
  {
    path: "src/lib/format.ts",
    source: "export function formatMoney(n: number) { return String(n); }\n",
  },
  { path: "src/lib/text.ts", source: "export function shout(s: string) { return s; }\n" },
  { path: "src/lib/shared.ts", source: 'export function shared() { return "s"; }\n' },
  {
    path: "src/lib/parity.ts",
    source:
      "export function even(n: number): boolean { return n === 0 || odd(n - 1); }\n" +
      "export function odd(n: number): boolean { return n !== 0 && even(n - 1); }\n",
  },
  { path: "src/multi.ts", source: "/** @area deals */\nexport const one = 1, two = 2;\n" },
];
const areaApp = memo(() => inputsOf(AREA_APP));

// An assembly whose module defaults to customers: an untagged part (in a module defaulting to deals), a tagged part, a collection part.
const CATALOG_AREAS: Sources = [
  { path: "src/crud.ts", source: '/** @area customers */\n\nexport const crudLabel = "Crud";\n' },
  {
    path: "src/schema.ts",
    source:
      'import { collection } from "karst/db";\n' +
      instanceMarker({
        id: "i:contacts",
        item: "library:Contacts",
        version: v,
        seal,
        fills: {},
        assembly: { id: "a:crud", part: "data" },
      }) +
      "\n" +
      'export const Contacts = collection("contacts", { name: { type: "text" } });\n',
  },
  {
    path: "src/table.tsx",
    source:
      "/** @area deals */\n\n" +
      instanceMarker({
        id: "i:table",
        item: "library:Table",
        version: v,
        seal,
        fills: {},
        assembly: { id: "a:crud", part: "table" },
      }) +
      "\n" +
      "export function ContactTable() { return <table>{tableLabel()}</table>; }\n" +
      '/** @template-instance-member i:table c:label 0 */\n/** @area billing */\nexport function tableLabel() { return "Contacts"; }\n' +
      '/** @template-instance-member i:table c:hint 0 */\n/** @area billing */\nexport function tableHint() { return "Hint"; }\n' +
      'export function tableFooter() { return "f"; }\n',
  },
  {
    path: "src/form.tsx",
    source:
      instanceMarker({
        id: "i:form",
        item: "library:Form",
        version: v,
        seal,
        fills: {},
        assembly: { id: "a:crud", part: "form" },
      }) +
      "\n" +
      "/** @area billing */\nexport function ContactForm() { return <form />; }\n",
  },
];
function catalogAreasOf(
  input: ApplicationProjectionDerivationInputV1,
): ApplicationProjectionCatalogV1 {
  const index = (path: string, name: string) =>
    moduleStatements(input.norm.files.find((file) => file.path === path)!.nf).findIndex(
      (statement) => declarationLocalNames(statement as DeclNode).includes(name),
    );
  const owned = (instance: string, path: string, name: string) => ({
    instance,
    path,
    name,
    index: index(path, name),
  });
  const instance = (id: string, path: string, name: string, part: string) => ({
    id,
    item: `library:${name}`,
    path,
    name,
    status,
    assembly: { id: "a:crud", part },
  });
  return {
    owned: [
      owned("i:contacts", "src/schema.ts", "Contacts"),
      owned("i:table", "src/table.tsx", "ContactTable"),
      owned("i:table", "src/table.tsx", "tableLabel"),
      owned("i:table", "src/table.tsx", "tableHint"),
      owned("i:form", "src/form.tsx", "ContactForm"),
    ],
    instances: [
      instance("i:contacts", "src/schema.ts", "Contacts", "data"),
      instance("i:form", "src/form.tsx", "ContactForm", "form"),
      instance("i:table", "src/table.tsx", "ContactTable", "table"),
    ],
    assemblies: [
      {
        id: "a:crud",
        path: "src/crud.ts",
        blueprint: { name: "Crud", version: v },
        params: {},
        integrity: "clean",
        upgrade: "none",
        parts: {
          data: { state: "present", instance: "i:contacts" },
          table: { state: "present", instance: "i:table" },
          form: { state: "present", instance: "i:form" },
        },
        borrowed: {},
      },
    ],
  };
}
const catalogAreas = memo(async () => {
  const input = await inputsOf(CATALOG_AREAS);
  return { ...input, catalog: catalogAreasOf(input) };
});

describe("application projection areas", () => {
  it("places every node by the first rule that applies, inferences with the nodes that decided them", async () => {
    const projection = deriveApplicationProjectionV1(await areaApp());
    expect(membershipOf(projection)).toEqual(
      [
        "collection:customers customers tag",
        "collection:deals deals tag",
        // A collection is never inferred, though only Customers code reads it and its module's tags are mixed.
        "collection:notes",
        "decl:billing/index#Invoice customers tag",
        // Module default before co-location: the module's tagged Invoice is customers.
        "decl:billing/index#invoiceTotal billing module-default",
        "decl:crm/home#CrmHome crm tag",
        // Data affinity counts only collections that have an area: notes does not.
        "decl:customers/api#customersQuery customers data-affinity collection:customers",
        "decl:customers/internal#secretRate customers tag",
        "decl:customers/list#CustomerList customers tag",
        // Through one `invokes` hop.
        "decl:customers/picker#CustomerPicker customers data-affinity collection:customers,decl:customers/api#customersQuery",
        // Use closure through an inferred member.
        "decl:customers/picker#pickerLabel customers use-closure decl:customers/picker#CustomerPicker",
        // Renders is not followed: CustomerPicker's collections do not count.
        "decl:dashboard#Dashboard",
        "decl:deals/board#DealBoard deals tag",
        // Co-location before data affinity, which would say customers.
        "decl:deals/stats#customerCount deals co-location decl:deals/stats#dealStats",
        "decl:deals/stats#dealStats deals tag",
        "decl:deals/ping#ping deals tag",
        "decl:lib/format#formatMoney ? customers,deals",
        // Mutually recursive helpers that nothing assigned stay unassigned; a seeded pair resolves.
        "decl:lib/parity#even",
        "decl:lib/parity#odd",
        "decl:lib/pong#pong deals use-closure decl:deals/ping#ping",
        // An ancestor and a descendant area: the innermost.
        "decl:lib/shared#shared customers use-closure decl:crm/home#CrmHome,decl:customers/list#CustomerList",
        // Used by a tagged and an unassigned caller.
        "decl:lib/text#shout",
        "decl:mixed#CustomerBadge customers tag",
        "decl:mixed#DealBadge deals tag",
        // A mixed module's co-location falls through: to nothing, or to data affinity, which comes before use closure (DealBadge's deals).
        "decl:mixed#badgeLabel ? customers,deals",
        "decl:mixed#mixedFind customers data-affinity collection:customers",
        // A detached block is the module's default, also directly above a statement with several declarators.
        "decl:multi#one deals module-default",
        "decl:multi#two deals module-default",
      ].sort(),
    );
    expect(projection.areas.diagnostics).toEqual([]);
    expect(projection.areas.defaults["src/multi.ts"]).toEqual({
      path: "src/multi.ts",
      nodes: [],
      slugs: ["deals"],
    });
    expect(projection.areas.tags["decl:multi#one"]).toBeUndefined();
  });

  it("lists area nodes first, named by record or slug, counting descendants' members, with contains edges for parents", async () => {
    const projection = deriveApplicationProjectionV1(await areaApp());
    expect(projection.rows.slice(0, 4)).toEqual([
      { id: "area:billing", kind: "area", name: "Billing", memberCount: 1 },
      { id: "area:crm", kind: "area", name: "CRM", memberCount: 11 },
      {
        id: "area:customers",
        kind: "area",
        name: "Customers",
        description: "People we sell to.",
        memberCount: 10,
      },
      { id: "area:deals", kind: "area", name: "Deals", memberCount: 9 },
    ]);
    expect(areaRows(projection)).toHaveLength(4);
    expect(edges(projection).filter((line) => line.startsWith("area:"))).toEqual([
      "area:crm contains area:customers",
    ]);
    const customers = projection.areas.areas.customers!;
    expect(customers.parent).toBe("crm");
    expect(customers.record).toEqual({
      path: "src/areas/customers.area.ts",
      slug: "customers",
      record: {
        slug: "customers",
        name: "Customers",
        description: "People we sell to.",
        parent: "crm",
      },
    });
    expect(projection.areas.areas.crm!.children).toEqual([customers.record]);
    expect(customers.defaults).toEqual([]);
    // Tag sites in module path order.
    expect(customers.tags.map((site) => site.nodes.join(","))).toEqual([
      "decl:billing/index#Invoice",
      "decl:customers/internal#secretRate",
      "decl:customers/list#CustomerList",
      "decl:mixed#CustomerBadge",
      "collection:customers",
    ]);
    expect(projection.areas.areas.billing!.defaults).toEqual([
      { path: "src/billing/index.tsx", nodes: [], slugs: ["billing"] },
    ]);
  });

  it("notes uses of a member another area does not provide: unexported or @internal", async () => {
    const projection = deriveApplicationProjectionV1(await areaApp());
    const noted = projection.edges
      .filter((edge) => edge.kind !== "relates" && edge.note !== undefined)
      .map((edge) => `${edge.from} ${edge.kind} ${edge.to}`);
    expect(noted).toEqual([
      "decl:billing/index#Invoice uses decl:billing/index#invoiceTotal",
      "decl:deals/board#DealBoard uses decl:customers/internal#secretRate",
    ]);
    // Absent: an exported member (DealBoard renders CustomerPicker), a use inside the area, and a use from an ancestor area.
    expect(edges(projection)).toEqual(
      expect.arrayContaining([
        "decl:deals/board#DealBoard renders decl:customers/picker#CustomerPicker",
        "decl:customers/list#CustomerList uses decl:customers/internal#secretRate",
        "decl:crm/home#CrmHome uses decl:customers/internal#secretRate",
      ]),
    );
  });

  it("strips area tags from doc, keeping the prose after an @area line", async () => {
    const projection = deriveApplicationProjectionV1(await areaApp());
    expect(projection.details["decl:customers/list#CustomerList"]!.doc).toBe(
      "Lists customers.\nShown on the home page.",
    );
    expect(projection.details["decl:customers/internal#secretRate"]!.doc).toBeUndefined();
    expect(projection.details["decl:crm/home#CrmHome"]!.doc).toBeUndefined();
  });

  it("gives equal bytes for equal inputs and for permuted inputs", async () => {
    const first = deriveApplicationProjectionV1(await areaApp());
    expect(bytesOf(deriveApplicationProjectionV1(await inputsOf(AREA_APP)))).toBe(bytesOf(first));
    expect(bytesOf(deriveApplicationProjectionV1(await inputsOf([...AREA_APP].reverse())))).toBe(
      bytesOf(first),
    );
    const app = await areaApp();
    const permuted = {
      ...app,
      facts: {
        ...app.facts,
        comments: [...app.facts.comments].reverse(),
        rows: [...app.facts.rows].reverse(),
      },
    };
    expect(bytesOf(deriveApplicationProjectionV1(permuted))).toBe(bytesOf(first));
    const input = await catalogAreas();
    const reversed = {
      ...input,
      catalog: {
        ...input.catalog,
        owned: [...input.catalog.owned].reverse(),
        instances: [...input.catalog.instances].reverse(),
      },
    };
    expect(bytesOf(deriveApplicationProjectionV1(reversed))).toBe(
      bytesOf(deriveApplicationProjectionV1(input)),
    );
  });

  it("gives an assembly its module's default, which its part roots inherit unless tagged, collections included; a member's tag is ignored", async () => {
    const projection = deriveApplicationProjectionV1(await catalogAreas());
    expect(membershipOf(projection)).toEqual(
      [
        "a:crud customers module-default",
        // Collection parts inherit.
        "collection:contacts customers assembly",
        "decl:crud#crudLabel customers module-default",
        // A tag before the assembly's area; the assembly's area before the part's own module default.
        "decl:form#ContactForm billing tag",
        "decl:table#ContactTable customers assembly",
        "decl:table#tableFooter deals module-default",
      ].sort(),
    );
    // One problem for the root and module, though two of its members there carry tags.
    expect(projection.areas.diagnostics).toEqual([
      {
        code: "KST_AREA_INCONSISTENT",
        reason: "member-tag",
        nodes: ["decl:table#ContactTable"],
        paths: ["src/table.tsx"],
        repair: {
          id: "apply-application-operation",
          params: { operation: "member.tag", node: "decl:table#ContactTable", area: "billing" },
        },
      },
    ]);
    expect(row(projection, "area:customers")).toEqual({
      id: "area:customers",
      kind: "area",
      name: "Customers",
      memberCount: 4,
    });
    expect(projection.areas.areas.billing!.tags.map((site) => [site.nodes, site.roots])).toEqual([
      [["decl:form#ContactForm"], undefined],
      [[], ["decl:table#ContactTable"]],
      [[], ["decl:table#ContactTable"]],
    ]);
    expect(projection.areas.assemblies).toEqual({ "a:crud": "src/crud.ts" });
  });

  it("gives a route the area of the screen or layout it renders", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf(
        [
          FILE_ROUTER,
          {
            path: "src/routes/index.tsx",
            source: "/** @area customers */\nexport default function Home() { return <p />; }\n",
          },
          {
            path: "src/routes/about.tsx",
            source: "export default function About() { return <p />; }\n",
          },
          {
            path: "src/routes/people.tsx",
            source:
              "/** @area crm */\nexport default function People(props: { children?: any }) { return <section>{props.children}</section>; }\n",
          },
          {
            path: "src/routes/people/index.tsx",
            source: "export default function Everyone() { return <p />; }\n",
          },
        ],
        { filePages: true },
      ),
    );
    expect(membershipOf(projection).filter((line) => line.startsWith("route:"))).toEqual([
      "route:/ customers renders decl:routes/index#Home",
      "route:/about",
      "route:/people",
      "route:/people~layout crm renders decl:routes/people#People",
    ]);
  });

  it("reads tags only where the grammar puts them; untagged declarations fall to their module default", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf([
        {
          path: "src/schema.ts",
          source:
            'import { collection } from "karst/db";\n' +
            '/** @area customers */\nexport const Customers = collection("customers", { name: { type: "text" } });\n' +
            '/** @area deals */\nexport const Deals = collection("deals", { title: { type: "text" } });\n',
        },
        { path: "src/x.ts", source: "export const x = 1;\n" },
        // A block attached to a statement that declares no node sets the module default.
        {
          path: "src/imported.tsx",
          source:
            '/** @area customers */\nimport { x } from "./x";\nexport function F() { return x; }\n',
        },
        {
          path: "src/prose.tsx",
          source:
            "/** see @area deals */\nexport function P1() { return 1; }\n/* @area deals */\nexport function P2() { return 1; }\n" +
            "// @area deals\nexport function P3() { return 1; }\n",
        },
        {
          path: "src/fallback.tsx",
          source:
            "/** @area billing */\n\n/** @area customers\n * @area deals */\nexport function G1() { return 1; }\n" +
            "/** @area Nope */\nexport function G2() { return 1; }\n",
        },
        {
          path: "src/affinity.ts",
          source:
            'import { find } from "karst/db";\n' +
            'export async function both() { "use server"; return [find({ collection: "customers" }), find({ collection: "deals" })]; }\n',
        },
        {
          path: "src/caller.ts",
          source:
            'import { c1, k0 } from "./lib/cycles";\n/** @area deals */\nexport function caller() { return c1() + k0(); }\n',
        },
        {
          path: "src/lib/cycles.ts",
          source:
            "export function c1(): number { return c2(); }\nexport function c2(): number { return c3(); }\n" +
            "export function c3(): number { return c1(); }\nexport function k0(): number { return k1(); }\nexport function k1(): number { return k2(); }\n" +
            "export function k2(): number { return k1(); }\n",
        },
        {
          path: "src/near.tsx",
          source:
            "/** @area deal */\nexport function N1() { return 1; }\n/** @area orders */\nexport function N2() { return 1; }\n" +
            "/** @area ordres */\nexport function N3() { return 1; }\n",
        },
        { path: "src/areas/deal.area.ts", source: '/** @area-record {"slug":"deal"} */\n' },
      ]),
    );
    expect(
      membershipOf(projection).filter((line) =>
        /^decl:(imported|prose|fallback|affinity|caller|lib)/u.test(line),
      ),
    ).toEqual([
      "decl:affinity#both ? customers,deals",
      "decl:caller#caller deals tag",
      // Conflicting and invalid tags leave the declaration untagged, so the module default applies.
      "decl:fallback#G1 billing module-default",
      "decl:fallback#G2 billing module-default",
      "decl:imported#F customers module-default",
      // A three-node cycle a tagged caller reaches, and a chain into a two-node cycle: the cycles stay unassigned.
      "decl:lib/cycles#c1",
      "decl:lib/cycles#c2",
      "decl:lib/cycles#c3",
      "decl:lib/cycles#k0 deals use-closure decl:caller#caller",
      "decl:lib/cycles#k1",
      "decl:lib/cycles#k2",
      // A tag not at a JSDoc line start, in a /* */ block or in a line comment is no tag.
      "decl:prose#P1",
      "decl:prose#P2",
      "decl:prose#P3",
    ]);
    expect(projection.areas.defaults["src/imported.tsx"]).toEqual({
      path: "src/imported.tsx",
      nodes: [],
      slugs: ["customers"],
    });
    // `deal` and `deals` differ by a trailing s, and the one with a record is kept; `orders` and `ordres` are two edits apart.
    expect(
      projection.areas.diagnostics.map((row) => [
        row.reason,
        row.nodes.join(","),
        row.repair.params,
      ]),
    ).toEqual([
      ["near-duplicate-slug", "area:deal,area:deals", { operation: "member.move", area: "deal" }],
      [
        "conflicting-tags",
        "decl:fallback#G1",
        { operation: "member.move", node: "decl:fallback#G1" },
      ],
      ["invalid-slug", "decl:fallback#G2", { operation: "member.tag", node: "decl:fallback#G2" }],
    ]);
  });

  it("reports each area problem with its projection behaviour", async () => {
    const projection = deriveApplicationProjectionV1(
      await inputsOf([
        {
          path: "src/a.tsx",
          source:
            "/** @area customers */\nexport function A() { return 1; }\n/** @area customers */\nexport function A2() { return 2; }\n",
        },
        { path: "src/b.tsx", source: "/** @area custmers */\nexport function B() { return 1; }\n" },
        {
          path: "src/c.tsx",
          source: "/** @area vip-customers\n * @area deals */\nexport function C() { return 1; }\n",
        },
        {
          path: "src/d.tsx",
          source:
            "/** @area Customers */\nexport function D1() { return 1; }\n/** @area */\nexport function D2() { return 1; }\n" +
            "/** @area one two */\nexport function D3() { return 1; }\n",
        },
        { path: "src/e.tsx", source: "/** @area Bad */\n\nexport function E() { return 1; }\n" },
        {
          path: "src/m.tsx",
          source: "/** @area alpha */\n\n/** @area beta */\n\nexport function M() { return 1; }\n",
        },
        {
          path: "src/areas/orphans.area.ts",
          source: '/** @area-record {"slug":"orphans","parent":"nowhere"} */\n',
        },
        {
          path: "src/areas/north.area.ts",
          source: '/** @area-record {"slug":"north","parent":"south"} */\n',
        },
        {
          path: "src/areas/south.area.ts",
          source: '/** @area-record {"slug":"south","parent":"north"} */\n',
        },
        {
          path: "src/areas/bad.area.ts",
          source: '/** @area-record {"slug":"bad","colour":"red"} */\n',
        },
        { path: "src/areas/broken.area.ts", source: "/** @area-record {not json} */\n" },
        { path: "src/areas/caps.area.ts", source: '/** @area-record {"slug":"Caps"} */\n' },
        {
          path: "src/areas/dup-one.area.ts",
          source: '/** @area-record {"slug":"dup","name":"One"} */\n',
        },
        {
          path: "src/areas/dup-two.area.ts",
          source: '/** @area-record {"slug":"dup","name":"Two"} */\n',
        },
      ]),
    );
    const operation = (params: Record<string, unknown>) => ({
      id: "apply-application-operation",
      params,
    });
    const byHand = (path: string) => ({ id: "edit-area-record-by-hand", params: { path } });
    const problem = (
      reason: string,
      nodes: string[],
      paths: string[] | undefined,
      repair: unknown,
    ) => ({
      code: "KST_AREA_INCONSISTENT",
      reason,
      nodes,
      ...(paths === undefined ? {} : { paths }),
      repair,
    });
    expect(projection.areas.diagnostics).toEqual([
      // Problems that name no node come first: nothing else shows them.
      problem("malformed-record", [], ["src/areas/bad.area.ts"], byHand("src/areas/bad.area.ts")),
      problem(
        "malformed-record",
        [],
        ["src/areas/broken.area.ts"],
        byHand("src/areas/broken.area.ts"),
      ),
      problem("invalid-slug", [], ["src/areas/caps.area.ts"], byHand("src/areas/caps.area.ts")),
      problem(
        "invalid-slug",
        [],
        ["src/e.tsx"],
        operation({ operation: "member.tag", module: "e" }),
      ),
      problem(
        "duplicate-record",
        [],
        ["src/areas/dup-one.area.ts", "src/areas/dup-two.area.ts"],
        byHand("src/areas/dup-one.area.ts"),
      ),
      problem(
        "near-duplicate-slug",
        ["area:custmers", "area:customers"],
        undefined,
        operation({ operation: "member.move", area: "customers" }),
      ),
      problem(
        "unknown-parent",
        ["area:orphans"],
        undefined,
        operation({ operation: "area.update", area: "orphans" }),
      ),
      problem(
        "parent-cycle",
        ["area:north", "area:south"],
        undefined,
        operation({ operation: "area.update", area: "south", parent: null }),
      ),
      problem(
        "conflicting-module-default",
        ["decl:m#M"],
        ["src/m.tsx"],
        operation({ operation: "member.move", module: "m" }),
      ),
      problem(
        "conflicting-tags",
        ["decl:c#C"],
        undefined,
        operation({ operation: "member.move", node: "decl:c#C" }),
      ),
      problem(
        "invalid-slug",
        ["decl:d#D1"],
        undefined,
        operation({ operation: "member.tag", node: "decl:d#D1" }),
      ),
      problem(
        "invalid-slug",
        ["decl:d#D2"],
        undefined,
        operation({ operation: "member.tag", node: "decl:d#D2" }),
      ),
      problem(
        "invalid-slug",
        ["decl:d#D3"],
        undefined,
        operation({ operation: "member.tag", node: "decl:d#D3" }),
      ),
    ]);
    // Both near duplicates stand; an unknown parent leaves a root; the cycle drops south's edge; duplicates use neither record.
    expect(
      areaRows(projection).map(
        (area) => `${area.id} ${area.name} ${(area as { memberCount: number }).memberCount}`,
      ),
    ).toEqual([
      "area:alpha Alpha 0",
      "area:beta Beta 0",
      "area:custmers Custmers 1",
      "area:customers Customers 2",
      "area:deals Deals 0",
      "area:dup Dup 0",
      "area:north North 0",
      "area:orphans Orphans 0",
      "area:south South 0",
      "area:vip-customers Vip customers 0",
    ]);
    expect(edges(projection).filter((line) => line.startsWith("area:"))).toEqual([
      "area:south contains area:north",
    ]);
    expect(projection.areas.areas.dup!.records.map((record) => record.problem)).toEqual([
      "duplicate-record",
      "duplicate-record",
    ]);
    expect(projection.areas.areas.dup!.record).toBeUndefined();
    // Conflicting, invalid and conflicting-default tags leave their declarations untagged.
    expect(
      membershipOf(projection).filter(
        (line) => !line.startsWith("decl:a#") && !line.startsWith("decl:b#"),
      ),
    ).toEqual(["decl:c#C", "decl:d#D1", "decl:d#D2", "decl:d#D3", "decl:e#E", "decl:m#M"]);
    // An `@area-record` is not an `@area`: record modules have no default.
    expect(Object.keys(projection.areas.defaults).sort()).toEqual(["src/e.tsx", "src/m.tsx"]);
    expect(
      projection.areas.records.find((record) => record.path === "src/areas/bad.area.ts"),
    ).toEqual({ path: "src/areas/bad.area.ts", slug: "bad", problem: "malformed-record" });
  });
});

describe("application projection element and value sites", () => {
  const SITES_APP: Sources = [
    {
      path: "src/counter.tsx",
      source:
        'import { createSignal } from "solid-js";\nimport { Badge } from "./badge";\n' +
        'export const PAGE_SIZE = 20;\nexport const TITLE = "Orders";\nexport const PAGES = [1, 2];\n' +
        'export function Counter() {\n  const [count, setCount] = createSignal(0);\n  const label = "Count";\n  const step = -2;\n  const doubled = count() * 2;\n' +
        '  return <div class="counter"><Badge text={label} /><button onClick={() => setCount(count() + step)}>{doubled}</button></div>;\n}\n',
    },
    {
      path: "src/badge.tsx",
      source:
        "export function Badge(props: { text: string }) { return <span>{props.text}</span>; }\n",
    },
    {
      path: "src/list.tsx",
      source:
        "export function List(props: { open: boolean }) {\n  return <ul><li>a</li>{props.open && <li>b</li>}<li>c</li></ul>;\n}\n",
    },
  ];
  const sites = memo(() => inputsOf(SITES_APP));
  const handle = (address: AuthoredSiteAddress) => formatAuthoredSiteHandle(address);
  const fileOf = (input: ApplicationProjectionDerivationInputV1, path: string) =>
    input.norm.files.find((file) => file.path === path)!;

  it("lists a declaration node's elements with heads and parents, and its literal values, in source order", async () => {
    const input = await sites();
    const projection = deriveApplicationProjectionV1(input);
    const counter = projection.details["decl:counter#Counter"]!;
    const [div, badge, button] = counter.elements!;
    expect(counter.elements!.map((site) => site.head)).toEqual([
      { kind: "intrinsic", tag: "div" },
      {
        kind: "component",
        binding: { scope: "module", modulePath: "src/badge.tsx", localName: "Badge" },
      },
      { kind: "intrinsic", tag: "button" },
    ]);
    expect(div!.parent).toBeUndefined();
    expect([badge!.parent, button!.parent]).toEqual([div!.address, div!.address]);
    // `doubled` reads no literal; the signal's address is its declaration's.
    expect(counter.values!.map(({ names, form, value }) => ({ names, form, value }))).toEqual([
      { names: ["count", "setCount"], form: "signal", value: 0 },
      { names: ["label"], form: "const", value: "Count" },
      { names: ["step"], form: "const", value: -2 },
    ]);
    // A module-level constant's value site is its own declaration site; an array is no literal.
    const pageSize = projection.details["decl:counter#PAGE_SIZE"]!;
    expect(pageSize.values).toEqual([
      { address: pageSize.sites[0], names: ["PAGE_SIZE"], form: "const", value: 20 },
    ]);
    expect(pageSize.elements).toEqual([]);
    expect(projection.details["decl:counter#TITLE"]!.values!.map((site) => site.value)).toEqual([
      "Orders",
    ]);
    expect(projection.details["decl:counter#PAGES"]!.values).toEqual([]);
    expect(projection.details["decl:badge#Badge"]!.elements!.map((site) => site.head)).toEqual([
      { kind: "intrinsic", tag: "span" },
    ]);
  });

  it("an element is direct when it is one content step under its parent, not when an expression holds it", async () => {
    const projection = deriveApplicationProjectionV1(await sites());
    const [ul, a, b, c] = projection.details["decl:list#List"]!.elements!;
    expect([ul, a, b, c].map((site) => site!.direct)).toEqual([false, true, false, true]);
    // `b`'s parent is still the `ul`, its nearest element.
    expect([a, b, c].map((site) => site!.parent)).toEqual([ul!.address, ul!.address, ul!.address]);
    expect(
      projection.details["decl:counter#Counter"]!.elements!.map((site) => site.direct),
    ).toEqual([false, true, true]);
  });

  it("an element address resolves through the roster, and a value address through declaration facts, to the node they list", async () => {
    const input = await sites();
    const projection = deriveApplicationProjectionV1(input);
    const counter = projection.details["decl:counter#Counter"]!;
    const file = fileOf(input, "src/counter.tsx");
    for (const site of counter.elements!) {
      const resolved = resolveApplicationElementAddressV1(input.facts.roster, handle(site.address));
      if (resolved.kind !== "element") throw new Error(resolved.message);
      const node = nodeAtPath(file.nf, resolved.element.occurrence)!;
      expect(node.id).toBe(resolved.element.id);
      expect(Element.is(node) && Element.tag(node)).toBe(
        site.head.kind === "intrinsic" ? site.head.tag : "Badge",
      );
    }
    for (const site of [
      ...counter.values!,
      ...projection.details["decl:counter#PAGE_SIZE"]!.values!,
    ]) {
      const resolved = resolveApplicationValueAddressV1(
        { roster: input.facts.roster, files: input.norm.files },
        handle(site.address),
      );
      if (resolved.kind !== "value") throw new Error(resolved.message);
      const facts = sourceDeclarationFactsV1({
        files: input.norm.files,
        declaration: resolved.declaration,
        owned: [],
        writable: () => true,
        executor: "esm",
        renderScope: () => ({ scope: "once" }),
      });
      expect(facts?.literal).toEqual(resolved.literal);
      expect(facts?.value.value).toBe(site.value);
    }
  });

  it("an address of another basis is stale; an element or declaration address is no value address", async () => {
    const input = await sites();
    const projection = deriveApplicationProjectionV1(input);
    const counter = projection.details["decl:counter#Counter"]!;
    const next = await inputsOf(
      SITES_APP.map((file) => ({
        ...file,
        source: file.source.replace("PAGE_SIZE = 20", "PAGE_SIZE = 30"),
      })),
    );
    const basis = { roster: next.facts.roster, files: next.norm.files };
    expect(
      resolveApplicationValueAddressV1(basis, handle(counter.values![0]!.address)),
    ).toMatchObject({ kind: "stale" });
    expect(
      resolveApplicationElementAddressV1(next.facts.roster, handle(counter.elements![0]!.address)),
    ).toMatchObject({ kind: "stale" });
    expect(resolveApplicationElementAddressV1(next.facts.roster, "not an address")).toMatchObject({
      kind: "stale",
    });
    // At the address's own basis: an element is no declaration, and a function declaration holds no literal.
    const own = { roster: input.facts.roster, files: input.norm.files };
    expect(
      resolveApplicationValueAddressV1(own, handle(counter.elements![0]!.address)),
    ).toMatchObject({ kind: "wrong-kind" });
    expect(
      resolveApplicationValueAddressV1(own, handle(counter.sites[0] as AuthoredSiteAddress)),
    ).toMatchObject({ kind: "wrong-kind" });
    expect(
      resolveApplicationElementAddressV1(input.facts.roster, handle(counter.values![0]!.address)),
    ).toMatchObject({ kind: "wrong-kind" });
  });
});
