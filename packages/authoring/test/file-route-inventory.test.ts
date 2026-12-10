/**
 * The retained file-route inventory's load-time refusal: KST_ROUTE_EXPORTS_INVALID `paths-cycle`, a file page
 * exporting `route` whose load reads a binding of the file-pages Router's module.
 */
import { NO_CATALOG_RECORDS_V1, type RoutingConfigurationV1 } from "@karst/nf-core";
import { normalizeProjectModules } from "@karst/nf-transform";
import { expect, test } from "vitest";

import { updateFileRouteInventoryV1 } from "../src/file-route-inventory.js";
import { normalizeOptionsForDerive } from "../src/project-derive.js";

const FILES: RoutingConfigurationV1 = Object.freeze({ directory: "src/routes", pages: "files" });
const ROUTER =
  'import { createRouter } from "@solidjs/router"; import { fileRoutes } from "@solidjs/router/fs"; ' +
  'import { pageRoutes } from "virtual:file-routes";\n' +
  "export const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n" +
  "export const { paths } = Router;\n" +
  "export const allPaths = Router.paths;\n" +
  'export const SITE = "Acme";';
const PAGE = "src/routes/users/[id].tsx";
const CONFIG = 'export const route = { matchFilters: { id: ["1", "2"] } };\n';
const user = (head: string, href: string) =>
  `${head}\nexport default function User() { return <a href={${href}}>One</a>; }`;

async function refusals(files: Readonly<Record<string, string>>) {
  const project = await normalizeProjectModules(
    Object.entries({
      "src/router.ts": ROUTER,
      "src/routes/index.tsx": "export default function Home() { return <h1>Home</h1>; }",
      ...files,
    }).map(([path, source]) => ({ path, source })),
    { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
  );
  const modules = new Map(project.files.map((file) => [file.path, file.nf]));
  return updateFileRouteInventoryV1({
    routing: FILES,
    before: undefined,
    changedPaths: undefined,
    allPaths: () => [...modules.keys()],
    moduleAt: (path) => modules.get(path),
    declaredPagesAt: () => [],
    httpExecutorAt: () => "esm",
    assetPaths: () => [],
  }).diagnostics.map((row) => ({ code: row.code, params: row.repair?.params }));
}

const cycle = (imports: readonly string[], calls?: readonly string[], file = PAGE) => ({
  code: "KST_ROUTE_EXPORTS_INVALID",
  params: {
    file,
    reason: "paths-cycle",
    exports: ["route"],
    imports,
    ...(calls === undefined ? {} : { calls }),
  },
});

const HELPER =
  'import { paths } from "./router";\nexport function userHref(id: number) { return paths.users(id); }';

test.each<{
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
  readonly imports: readonly string[];
  readonly calls?: readonly string[];
}>([
  {
    name: "the page reads paths at the top level",
    files: {
      [PAGE]: user(
        `${CONFIG}import { paths } from "../../router";\nconst href = paths.users(1);`,
        "href",
      ),
    },
    imports: [],
  },
  {
    name: "the page reads the Router at the top level",
    files: {
      [PAGE]: user(
        `${CONFIG}import { Router } from "../../router";\nconst href = Router.paths.users(1);`,
        "href",
      ),
    },
    imports: [],
  },
  {
    name: "the page reads paths through a barrel at the top level",
    files: {
      "src/links.ts": 'export { paths } from "./router";',
      [PAGE]: user(
        `${CONFIG}import { paths } from "../../links";\nconst href = String(paths.users(1));`,
        "href",
      ),
    },
    imports: [],
  },
  {
    name: "the page calls a same-module function that reads paths at the top level",
    files: {
      [PAGE]: user(
        `${CONFIG}import { paths } from "../../router";\nfunction link(id: number) { return paths.users(id); }\nconst href = link(1);`,
        "href",
      ),
    },
    imports: [],
  },
  {
    name: "the page calls an imported helper that reads paths at the top level",
    files: {
      "src/links.ts": HELPER,
      [PAGE]: user(
        `${CONFIG}import { userHref } from "../../links";\nconst href = userHref(1);`,
        "href",
      ),
    },
    imports: [],
    calls: ["src/links.ts#userHref"],
  },
  {
    name: "the page calls a helper through a barrel at the top level",
    files: {
      "src/links.ts": HELPER,
      "src/index.ts": 'export { userHref } from "./links";',
      [PAGE]: user(
        `${CONFIG}import { userHref } from "../../index";\nexport const href = userHref(1);`,
        "href",
      ),
    },
    imports: [],
    calls: ["src/links.ts#userHref"],
  },
  {
    // A renamed re-export (`export { userHref as link } from`) is refused earlier (KST_IMPORT_EXPORT_FORM_UNSUPPORTED).
    name: "the page calls a helper imported under another name through a barrel at the top level",
    files: {
      "src/links.ts": HELPER,
      "src/index.ts": 'export { userHref } from "./links";',
      [PAGE]: user(
        `${CONFIG}import { userHref as link } from "../../index";\nconst href = link(1);`,
        "href",
      ),
    },
    imports: [],
    calls: ["src/links.ts#userHref"],
  },
  {
    name: "the page constructs an imported class whose constructor reads paths at the top level",
    files: {
      "src/links.ts":
        'import { paths } from "./router";\nexport class Links { href: string; constructor() { this.href = String(paths.users(1)); } }',
      [PAGE]: user(
        `${CONFIG}import { Links } from "../../links";\nconst links = new Links();`,
        "links.href",
      ),
    },
    imports: [],
    calls: ["src/links.ts#Links"],
  },
  {
    name: "a callback a method call runs at the top level reads paths",
    files: {
      [PAGE]: user(
        `${CONFIG}import { paths } from "../../router";\nconst hrefs = [1, 2].map((id) => String(paths.users(id)));`,
        "hrefs[0]",
      ),
    },
    imports: [],
  },
  {
    name: "the page reads a binding its router module derives from the Router at the top level",
    files: {
      [PAGE]: user(
        `${CONFIG}import { allPaths } from "../../router";\nconst href = String(allPaths.users(1));`,
        "href",
      ),
    },
    imports: [],
  },
  {
    name: "a static class field reads paths",
    files: {
      [PAGE]: user(
        `${CONFIG}import { paths } from "../../router";\nclass Links { static home = String(paths.users(1)); }`,
        "Links.home",
      ),
    },
    imports: [],
  },
  {
    name: "the page runs an imported helper through .call at the top level",
    files: {
      "src/links.ts": HELPER,
      [PAGE]: user(
        `${CONFIG}import { userHref } from "../../links";\nconst href = userHref.call(undefined, 1);`,
        "href",
      ),
    },
    imports: [],
    calls: ["src/links.ts#userHref"],
  },
  {
    name: "the page runs a same-module function through .apply at the top level",
    files: {
      [PAGE]: user(
        `${CONFIG}import { paths } from "../../router";\nfunction link(id: number) { return paths.users(id); }\nconst href = link.apply(undefined, [1]);`,
        "href",
      ),
    },
    imports: [],
  },
  {
    name: "the page calls an imported helper through a const alias at the top level",
    files: {
      "src/links.ts": HELPER,
      [PAGE]: user(
        `${CONFIG}import { userHref } from "../../links";\nconst run = userHref;\nconst href = run(1);`,
        "href",
      ),
    },
    imports: [],
    calls: ["src/links.ts#userHref"],
  },
  {
    name: "the page calls an alias another module exports at the top level",
    files: {
      "src/links.ts": `${HELPER}\nexport const link = userHref;`,
      [PAGE]: user(`${CONFIG}import { link } from "../../links";\nconst href = link(1);`, "href"),
    },
    imports: [],
    calls: ["src/links.ts#link"],
  },
  {
    name: "the page reads a static getter of its own class at the top level",
    files: {
      [PAGE]: user(
        `${CONFIG}import { paths } from "../../router";\nclass Links { static get home() { return String(paths.users(1)); } }\nconst href = Links.home;`,
        "href",
      ),
    },
    imports: [],
  },
  {
    name: "the page reads a static getter of an imported class at the top level",
    files: {
      "src/links.ts":
        'import { paths } from "./router";\nexport class Links { static get home() { return String(paths.users(1)); } }',
      [PAGE]: user(
        `${CONFIG}import { Links } from "../../links";\nconst href = Links.home;`,
        "href",
      ),
    },
    imports: [],
    calls: ["src/links.ts#Links"],
  },
  {
    name: "the page calls an arrow property of its own object literal at the top level",
    files: {
      [PAGE]: user(
        `${CONFIG}import { paths } from "../../router";\nconst links = { user: (id: number) => String(paths.users(id)) };\nconst href = links.user(1);`,
        "href",
      ),
    },
    imports: [],
  },
  {
    name: "the page calls a method of an imported object literal at the top level",
    files: {
      "src/links.ts":
        'import { paths } from "./router";\nexport const links = { user(id: number) { return String(paths.users(id)); } };',
      [PAGE]: user(
        `${CONFIG}import { links } from "../../links";\nconst href = links.user(1);`,
        "href",
      ),
    },
    imports: [],
    calls: ["src/links.ts#links"],
  },
  {
    name: "an imported module reads paths at its top level",
    files: {
      "src/links.ts":
        'import { paths } from "./router";\nexport const usersHref = String(paths.users(1));',
      [PAGE]: user(`${CONFIG}import { usersHref } from "../../links";`, "usersHref"),
    },
    imports: ["src/links.ts"],
  },
  {
    name: "a side-effect import of a module that reads paths at its top level",
    files: {
      "src/setup.ts":
        'import { paths } from "./router";\nglobalThis.home = String(paths.users(1));',
      [PAGE]: user(`${CONFIG}import "../../setup";`, '"/users/1"'),
    },
    imports: ["src/setup.ts"],
  },
])(
  "a page exporting route refuses paths-cycle when its load reads the Router's module: $name",
  async ({ files, imports, calls }) => {
    expect(await refusals(files)).toEqual([cycle(imports, calls)]);
  },
);

test("reads inside function and component bodies, type-only imports, import(), and pages without a route export admit", async () => {
  expect(
    await refusals({
      // Inside the component: directly, through a barrel, through a helper, and the Router.
      [PAGE]: user(`${CONFIG}import { paths } from "../../router";`, "paths.users(1)"),
      "src/links.ts": 'export { paths } from "./router";',
      "src/helper.ts": HELPER,
      "src/routes/barrel.tsx": `${CONFIG}import { paths } from "../links";\nexport default function Page() { return <a href={paths.users(1)}>B</a>; }`,
      "src/routes/helper.tsx": `${CONFIG}import { userHref } from "../helper";\nexport default function Page() { return <a href={userHref(1)}>H</a>; }`,
      "src/routes/router.tsx": `${CONFIG}import { Router } from "../router";\nconst later = () => Router.paths.users(1);\nexport default function Page() { return <a href={later()}>R</a>; }`,
      // A function passed to a call of a name runs later; a binding of the router module the
      // Router does not derive; an instance field initializes per construction.
      "src/routes/deferred.tsx": `${CONFIG}import { paths } from "../router";\nfunction defer(fn: () => string) { return fn; }\nconst later = defer(() => String(paths.users(1)));\nexport default function Page() { return <a href={later()}>D</a>; }`,
      "src/routes/site.tsx": `${CONFIG}import { SITE } from "../router";\nconst title = SITE.toUpperCase();\nexport default function Page() { return <h1>{title}</h1>; }`,
      "src/routes/field.tsx": `${CONFIG}import { paths } from "../router";\nclass Links { href = String(paths.users(1)); }\nexport default function Page() { return <a href={new Links().href}>F</a>; }`,
      // A deferred read in the `route` export itself.
      "src/routes/preload.tsx":
        'import { paths } from "../router";\nexport const route = { preload: () => String(paths.users(1)) };\nexport default function Page() { return <h1>P</h1>; }',
      // No `route` export: the Router does not read this page while it loads.
      "src/routes/plain.tsx":
        'import { paths } from "../router";\nconst href = paths.users(1);\nexport default function Page() { return <a href={href}>P</a>; }',
      "src/routes/about.tsx": `${CONFIG}import type { Router } from "../router";\nexport default function About() { return <h1>About</h1>; }`,
      "src/routes/later.tsx": `${CONFIG}export default function Later() { void import("../router"); return <h1>Later</h1>; }`,
      // `.call`, a const alias and a static getter, each read only inside a component body.
      "src/routes/call.tsx": `${CONFIG}import { userHref } from "../helper";\nexport default function Page() { return <a href={userHref.call(undefined, 1)}>C</a>; }`,
      "src/routes/alias.tsx": `${CONFIG}import { userHref } from "../helper";\nconst run = userHref;\nexport default function Page() { return <a href={run(1)}>A</a>; }`,
      "src/routes/object.tsx": `${CONFIG}import { paths } from "../router";\nconst links = { user: (id: number) => String(paths.users(id)) };\nexport default function Page() { return <a href={links.user(1)}>O</a>; }`,
      "src/routes/getter.tsx": `${CONFIG}import { paths } from "../router";\nclass Links { static get home() { return String(paths.users(1)); } }\nexport default function Page() { return <a href={Links.home}>G</a>; }`,
    }),
  ).toEqual([]);
});

/**
 * Mutually recursive helpers: `a` calls `b` before it reads `paths`, and `b` calls `a`. Judging
 * `a` first meets `b` while `a` is still being judged; `b`'s verdict then is not final and is not
 * kept, so a page that calls `b` refuses too.
 */
test("mutually recursive helpers refuse every page that calls one at load, in any order", async () => {
  const helpers = {
    "src/m1.ts":
      'import { paths } from "./router";\nimport { b } from "./m2";\nexport function a(n: number): string { if (n) b(n - 1); return String(paths.users(1)); }',
    "src/m2.ts":
      'import { a } from "./m1";\nexport function b(n: number): string { return n ? a(n) : ""; }',
  };
  const aa = `${CONFIG}import { a } from "../m1";\nconst x = a(1);\nexport default function P() { return <h1>{x}</h1>; }`;
  const bb = `${CONFIG}import { b } from "../m2";\nconst y = b(1);\nexport default function Q() { return <h1>{y}</h1>; }`;
  expect(await refusals({ ...helpers, "src/routes/aa.tsx": aa, "src/routes/bb.tsx": bb })).toEqual([
    cycle([], ["src/m1.ts#a"], "src/routes/aa.tsx"),
    cycle([], ["src/m2.ts#b", "src/m1.ts#a"], "src/routes/bb.tsx"),
  ]);
  expect(await refusals({ ...helpers, "src/routes/bb.tsx": bb })).toEqual([
    cycle([], ["src/m2.ts#b", "src/m1.ts#a"], "src/routes/bb.tsx"),
  ]);
});

/**
 * A page that a save makes a layout and that renders no `props.children` refuses
 * KST_ROUTE_LAYOUT_HIDES_PAGES. The refusal follows the module's facts, so a warm update gives
 * the cold inventory's rows: saving the child refuses, and a body edit that renders the children
 * clears it.
 */
test("a page made a layout that renders no children refuses, warm as cold", async () => {
  const files: Record<string, string> = {
    "src/router.ts": ROUTER,
    "src/routes/workshops/[id].tsx": "export default function Workshop() { return <h1>W</h1>; }",
  };
  const derive = async (
    current: Readonly<Record<string, string>>,
    before?: ReturnType<typeof updateFileRouteInventoryV1>,
    changedPaths?: readonly string[],
  ) => {
    const project = await normalizeProjectModules(
      Object.entries(current).map(([path, source]) => ({ path, source })),
      { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
    );
    const modules = new Map(project.files.map((file) => [file.path, file.nf]));
    return updateFileRouteInventoryV1({
      routing: FILES,
      before,
      changedPaths,
      allPaths: () => [...modules.keys()],
      moduleAt: (path) => modules.get(path),
      declaredPagesAt: () => [],
      httpExecutorAt: () => "esm",
      assetPaths: () => [],
    });
  };
  const rows = (value: ReturnType<typeof updateFileRouteInventoryV1>) =>
    value.diagnostics.map((row) => ({ code: row.code, params: row.repair?.params }));
  const page = await derive(files);
  expect(rows(page)).toEqual([]);
  const child = "src/routes/workshops/[id]/attendees.tsx";
  const added = { ...files, [child]: "export default function Attendees() { return <h1>A</h1>; }" };
  const hidden = await derive(added, page, [child]);
  expect(rows(hidden)).toEqual([
    {
      code: "KST_ROUTE_LAYOUT_HIDES_PAGES",
      params: {
        file: "src/routes/workshops/[id].tsx",
        pages: [child],
        suggestedFile: "src/routes/workshops/[id]/index.tsx",
      },
    },
  ]);
  expect(rows(hidden)).toEqual(rows(await derive(added)));
  const rendered = {
    ...added,
    "src/routes/workshops/[id].tsx":
      "export default function Workshop(props: { children?: unknown }) { return <main>{props.children}</main>; }",
  };
  const fixed = await derive(rendered, hidden, ["src/routes/workshops/[id].tsx"]);
  expect(rows(fixed)).toEqual([]);
  expect(fixed.work.inventoryBuilds).toBe(1);
  expect(rows(await derive(rendered))).toEqual([]);
});
