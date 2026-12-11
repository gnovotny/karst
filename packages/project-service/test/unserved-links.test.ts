/**
 * KST_LINK_PATH_UNROUTED: a save whose source has a literal link to a path no route serves succeeds with a note
 * on its result. Fixtures are normalized as the gate prepares them. The literal link forms read
 * from a normalized module, and where each is; which links a save reports (changed modules, and
 * links elsewhere the save made dead); every case where the answer is not certain reports nothing;
 * the note on `source_edit`, `apply_patch` and `application_write` results through the real tool
 * surface and coordinator; and the work: an unchanged module's links are not read again, and the
 * check parses nothing.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TargetSourceFileV1 } from "@karst/authoring-surface/source-target-contract";
import {
  createUnservedLinksV1,
  moduleLinksV1,
  UNSERVED_LINK_NOTE_LIMIT,
} from "../src/unserved-links.js";
import type { SourceTargetSnapshotV1 } from "../src/source-target-authoring.js";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import { sourceRouteTableV1 } from "@karst/authoring-surface/source-facts";
import { createProjectSourceTargetAdapterV1 } from "../src/project-source-target.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
} from "../src/source-target-authoring.js";
import { routingHarness } from "./helpers/application-write-routing.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  stop,
  waitForServed,
} from "./helpers/program-lifecycle.js";
import { fileRoutePagesOf } from "./file-route-project-fixture.js";
import { FIXTURE_CATALOG_RECORDS } from "./catalog-record-fixture.js";
import { fixtureSnapshotV1 } from "./helpers/source-target-snapshot.js";

/** TypeScript parses in this file's module graph, counted: the check makes none. */
const parses = vi.hoisted(() => ({ count: 0 }));
vi.mock("@typescript/typescript6", async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof import("@typescript/typescript6") }>();
  const ts = actual.default;
  const createSourceFile: typeof ts.createSourceFile = (...args) => {
    parses.count += 1;
    return ts.createSourceFile(...args);
  };
  return { ...actual, default: { ...ts, createSourceFile } };
});

type Files = Readonly<Record<string, string>>;
type Routing = { readonly directory: string; readonly pages: "files" | "explicit" };

const workGlobal = globalThis as { __karstWorkSinkV1?: unknown };
/** Records every work counter name from now until the test ends. */
function workNames(): string[] {
  const names: string[] = [];
  workGlobal.__karstWorkSinkV1 = {
    count: (name: string) => names.push(name),
    span: () => {},
    mark: () => {},
  };
  return names;
}
afterEach(() => {
  delete workGlobal.__karstWorkSinkV1;
});

/** A project snapshot of `files` at a revision of its own; a refused fixture throws. */
const snapshot = async (
  files: Files,
  extra: Partial<SourceTargetSnapshotV1> = {},
  routing?: Routing,
): Promise<SourceTargetSnapshotV1> => ({
  ...(await fixtureSnapshotV1(files, {
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    ...(routing === undefined ? {} : { routing }),
  })),
  ...extra,
});

/** An entry without a Router: it renders on every path. */
const app = (body: string, imports = "") =>
  `${imports}export default function App() {\n  return <main>${body}</main>;\n}\n`;
/** The entry rendering the Router of `from` around `body`. */
const routedApp = (body: string, from = "./routes") =>
  `import { Router } from "${from}";\nexport default function App() {\n` +
  `  return <Router>{(props) => <main>${body}{props.children}</main>}</Router>;\n}\n`;
const ROUTES = (rows: string, imports = "", options = "") =>
  `import { createRouter } from "@solidjs/router";\nimport { Contact } from "./contact";\n${imports}` +
  "function Home() {\n  return <section>Home</section>;\n}\n" +
  `export const Router = createRouter({ routes: [${rows}]${options} });\n`;
const CONTACT = "export function Contact() {\n  return <section>Contact</section>;\n}\n";
const HOME_AND_CONTACT = '{ path: "/", component: Home }, { path: "/contact", component: Contact }';
const FILE_ROUTER =
  'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
  'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n';

/** The notes of one save from `before` to `after`, on a fresh check. */
const notesOf = (before: SourceTargetSnapshotV1, after: SourceTargetSnapshotV1) =>
  createUnservedLinksV1().check(before.basis, before, after).notes;
const reported = (notes: readonly { readonly repair?: { readonly params?: unknown } }[]) =>
  notes.map((row) => (row.repair!.params as { href: string }).href);

describe("link facts", () => {
  const linksOf = async (source: string, path = "src/app.tsx") =>
    moduleLinksV1((await snapshot({ [path]: source })).norm.files[0]!);

  it("reads <a>, AppNav items and navigate() as written, each where its value is, by position", async () => {
    const source = [
      'import { useNavigate } from "@solidjs/router";',
      'import { AppNav } from "karst/catalog";',
      "export default function App() {",
      "  const go = useNavigate();",
      '  const save = () => go("/saved", { replace: true });',
      "  return <main>",
      '    <a href="/one">x</a><a href={"/two"}>x</a><a href={("/three")}>x</a><a href={"/four" as string}>x</a>',
      '    <AppNav items={[{ href: "/five", label: "Five" }, { label: "Six", href: "/six" }]} />',
      "  </main>;",
      "}",
      "",
    ].join("\n");
    const lines = source.split("\n");
    /** One-based line and column of the first `text` on `line`. */
    const at = (line: number, text: string) => ({
      line,
      column: lines[line - 1]!.indexOf(text) + 1,
    });
    expect(await linksOf(source)).toEqual([
      { element: "navigate", href: "/saved", ...at(5, '"/saved"') },
      { element: "a", href: "/one", ...at(7, '"/one"') },
      { element: "a", href: "/two", ...at(7, '"/two"') },
      { element: "a", href: "/three", ...at(7, '"/three"') },
      { element: "a", href: "/four", ...at(7, '"/four"') },
      { element: "AppNav", href: "/five", ...at(8, '"/five"') },
      { element: "AppNav", href: "/six", ...at(8, '"/six"') },
    ]);
    // Rows follow the source position, not the tree visit: the element's `href` is visited before
    // the call in an earlier attribute.
    const later = await linksOf(
      [
        'import { useNavigate } from "@solidjs/router";',
        "export default function App() {",
        "  const go = useNavigate();",
        '  return <a onClick={() => go("/first")} href="/later">x</a>;',
        "}",
      ].join("\n"),
    );
    expect(later.map((link) => link.href)).toEqual(["/first", "/later"]);
    // An optional call reads as a call; an expression string keeps its `&`, which JSX does not decode.
    const optional = await linksOf(
      [
        'import { useNavigate } from "@solidjs/router";',
        "export default function App() {",
        "  const go = useNavigate();",
        '  return <a onClick={() => go?.("/maybe")} href={"/q?a=1&b=2"}>x</a>;',
        "}",
      ].join("\n"),
    );
    expect(optional.map((link) => `${link.element} ${link.href}`)).toEqual([
      "navigate /maybe",
      "a /q?a=1&b=2",
    ]);
  });

  it("reads no computed value, no spread-overridden value, and no lookalike by name", async () => {
    const source = [
      'import { useNavigate } from "@solidjs/router";',
      "function A(props: { href: string }) { return <a href={props.href} />; }",
      "function AppNav(props: { items: { href: string }[] }) { return <nav />; }",
      'const url = "/computed";',
      "export default function App(props: { rest: object; to: string }) {",
      "  const navigate = useNavigate();",
      '  const later = (navigate: (to: string) => void) => navigate("/shadowed");',
      "  navigate(props.to);",
      "  return <main>",
      '    <a href={url} /><a href="/overridden" {...props.rest} /><a {...props.rest} href="/kept" />',
      '    <A href="/local" /><AppNav items={[{ href: "/local-nav" }]} />',
      '    <a href="/x?a=1&amp;b=2" /><a href />',
      "  </main>;",
      "}",
      "",
    ].join("\n");
    // A plain attribute string reads as JSX decodes it.
    expect((await linksOf(source)).map((link) => `${link.element} ${link.href}`)).toEqual([
      "a /kept",
      "a /x?a=1&b=2",
    ]);
  });
});

describe("template literal links", () => {
  it("reads a template literal's text before its first substitution, at the template", async () => {
    const source = [
      "export default function App(props: { slug: string; base: string }) {",
      "  return <main>",
      "    <a href={`/authors/${props.slug}`}>x</a><a href={`${props.base}/x`}>x</a>",
      "    <a href={`/stories?section=${props.slug}`}>x</a>",
      "  </main>;",
      "}",
      "",
    ].join("\n");
    const lines = source.split("\n");
    const links = moduleLinksV1((await snapshot({ "src/app.tsx": source })).norm.files[0]!);
    expect(links).toEqual([
      {
        element: "a",
        href: "/authors/",
        prefix: true,
        line: 3,
        column: lines[2]!.indexOf("`/authors/") + 1,
      },
      {
        element: "a",
        href: "/stories?section=",
        prefix: true,
        line: 4,
        column: lines[3]!.indexOf("`/stories") + 1,
      },
    ]);
  });

  /** The editorial trial's shape under file pages: home and story pages, and the `extra` pages. */
  const editorial = async (links: string, extra: Readonly<Record<string, string>> = {}) => {
    const routing = { directory: "src/routes", pages: "files" as const };
    const page = (name: string, body = "") =>
      `export default function ${name}(props: { slug: string; author: string }) { return <main>${body}</main>; }\n`;
    const of = async (body: string) => {
      const files = [
        { path: "src/router.ts", source: FILE_ROUTER },
        { path: "src/app.tsx", source: routedApp("", "./router") },
        { path: "src/routes/index.tsx", source: page("Home", body) },
        { path: "src/routes/stories/[slug].tsx", source: page("Story") },
        ...Object.entries(extra).map(([path, name]) => ({ path, source: page(name) })),
      ];
      return snapshot(
        Object.fromEntries(files.map((file) => [file.path, file.source])),
        { filePages: await fileRoutePagesOf(files) },
        routing,
      );
    };
    return notesOf(await of(""), await of(links));
  };

  it("reports the editorial trial's author links, whose start no page serves", async () => {
    // `.karst/performance-work/live-brief/runs/20261127T150010480Z-bab75f/templates-first.editorial.1/`:
    // `/authors/${...}` links saved with no note; no `/authors/<slug>` page was built.
    const notes = await editorial(
      "<a href={`/stories/${props.slug}`}>s</a><a href={`/authors/${props.author}`}>a</a>",
    );
    expect(reported(notes)).toEqual(["/authors/"]);
    expect(notes[0]).toMatchObject({
      code: "KST_LINK_PATH_UNROUTED",
      file: "src/routes/index.tsx",
      repair: {
        id: "serve-or-change-link",
        params: { href: "/authors/", path: "/authors/", element: "a", count: 1, prefix: true },
      },
    });
    expect(notes[0]!.message).toContain(
      "No route serves a path that starts with /authors/, linked by <a href> at src/routes/index.tsx:",
    );
    expect(notes[0]!.message).toContain("add a page file for it under the route directory");
  });

  it("is silent when a page may serve some path the template makes", async () => {
    const links = "<a href={`/authors/${props.author}`}>a</a>";
    // A dynamic page, a static page under the start, a page at the start itself, a catch-all.
    for (const [path, name] of [
      ["src/routes/authors/[slug].tsx", "Author"],
      ["src/routes/authors/featured.tsx", "Featured"],
      ["src/routes/authors/index.tsx", "Authors"],
      ["src/routes/[...rest].tsx", "Rest"],
    ] as const) {
      expect(reported(await editorial(links, { [path]: name })), path).toEqual([]);
    }
    // A segment the template only starts: `/st${x}` may be `/stories/...`.
    expect(reported(await editorial("<a href={`/st${props.slug}`}>a</a>"))).toEqual([]);
    // A start whose query began has a static path, and `/stories` is no page.
    expect(reported(await editorial("<a href={`/stories?section=${props.slug}`}>a</a>"))).toEqual([
      "/stories?section=",
    ]);
  });

  it("answers a string link and a template start with the same text apart", async () => {
    // `/authors/` is one path no page serves; `/authors/${x}` starts paths `/authors/:slug` serves.
    const notes = await editorial(
      '<a href="/authors/">all</a><a href={`/authors/${props.author}`}>a</a>',
      { "src/routes/authors/[slug].tsx": "Author" },
    );
    expect(reported(notes)).toEqual(["/authors/"]);
    expect(notes[0]!.repair!.params).not.toHaveProperty("prefix");
  });

  it("reports an unchanged module's template link once the save removes the page that served it", async () => {
    const nav =
      "export function Nav(props: { slug: string }) {\n  return <a href={`/contact/${props.slug}`}>c</a>;\n}\n";
    const of = (rows: string) =>
      snapshot({
        "src/app.tsx": routedApp(""),
        "src/nav.tsx": nav,
        "src/contact.tsx": CONTACT,
        "src/routes.tsx": ROUTES(rows),
      });
    const served = await of(
      '{ path: "/", component: Home }, { path: "/contact/:id", component: Contact }',
    );
    const removed = await of('{ path: "/", component: Home }');
    expect(reported(notesOf(served, removed))).toEqual(["/contact/"]);
  });

  it("is silent for a start the URL parser could rewrite, and under a table gap", async () => {
    const notes = await editorial(
      "<a href={`/x/%2e%2e/authors/${props.slug}`}>a</a><a href={`/caf%C3${props.slug}`}>b</a>",
      { "src/routes/authors/[slug].tsx": "Author" },
    );
    expect(reported(notes)).toEqual([]);
    const gap = (links: string) =>
      snapshot({
        "src/app.tsx": routedApp(links),
        "src/contact.tsx": CONTACT,
        "src/routes.tsx": ROUTES(
          '{ path: "/", component: Home }, { path: "/contact", component: Contact, ...extra }',
          'const extra = { path: "/gone" };\n',
        ),
      });
    const link = "<a href={`/gone/${String(1)}`}>g</a>";
    expect(reported(notesOf(await gap(""), await gap(link)))).toEqual([]);
  });

  it("is silent for a start a reserved host path, an HTTP entry or a public file could extend", async () => {
    const link = (start: string) => `<a href={\`${start}\${props.id}\`} />`;
    const entry = (body: string) =>
      `export default function App(props: { id: string }) {\n  return <main>${body}</main>;\n}\n`;
    const check = async (
      body: string,
      extra: Files = {},
      routing?: Routing,
      publicPaths?: readonly string[],
    ) => {
      const of = (text: string) =>
        snapshot(
          { "src/app.tsx": entry(text), ...extra },
          publicPaths === undefined ? {} : { publicPaths },
          routing,
        );
      return reported(notesOf(await of(""), await of(body)));
    };
    expect(await check(link("/__karst/") + link("/m") + link("/as"))).toEqual([]);
    const routing = { directory: "src/api", pages: "explicit" as const };
    const api = { "src/api/contact/[id].ts": "export function GET() { return 'ok'; }\n" };
    expect(await check(link("/contact/") + link("/other/"), api, routing)).toEqual(["/other/"]);
    expect(
      await check(link("/docs/") + link("/gone/"), {}, undefined, ["public/docs/a.pdf"]),
    ).toEqual(["/gone/"]);
  });
});

describe("which links a save reports", () => {
  it("names each literal form on the generated root, with the no-router sentence and its repair", async () => {
    const before = await snapshot({ "src/app.tsx": app("") });
    const after = await snapshot({
      "src/app.tsx": [
        'import { useNavigate } from "@solidjs/router";',
        'import { AppNav } from "karst/catalog";',
        "export default function App() {",
        "  const navigate = useNavigate();",
        '  return <main><a href="/contact">a</a>',
        '    <AppNav items={[{ href: "/contact", label: "Contact" }]} />',
        '    <button onClick={() => navigate("/contact")}>go</button></main>;',
        "}",
        "",
      ].join("\n"),
    });
    const notes = notesOf(before, after);
    expect(notes.map((row) => (row.repair!.params as { element: string }).element)).toEqual([
      "a",
      "AppNav",
      "navigate",
    ]);
    expect(notes[0]).toMatchObject({
      code: "KST_LINK_PATH_UNROUTED",
      fault: "user",
      file: "src/app.tsx",
      line: 5,
      col: 24,
      repair: {
        id: "serve-or-change-link",
        params: {
          href: "/contact",
          path: "/contact",
          element: "a",
          count: 3,
          generatedRoot: true,
        },
      },
    });
    expect(notes[0]!.message).toContain(
      "No route serves this path: /contact, linked by <a href> at src/app.tsx:5:24.",
    );
    expect(notes[0]!.message).toContain(
      "The app has no router, so its entry renders on every path",
    );
    expect(notes[0]!.message).toContain(
      "create the route (application_write route.create), or change the link",
    );
  });

  it("reports the stargazing trial's shape: five links to /contact under a generated root, none to / or a hash", async () => {
    // `.karst/performance-work/live-brief/runs/20261112T135309682Z-c33b85/main.stargazing.1/`: an
    // App with no router linking `/contact`, and a `contact.tsx` nothing imports.
    const links = [
      '<a href="/">home</a>',
      '<a href="/#events">Events</a><a href="/#membership">Membership</a><a href="/contact">Contact</a>',
      '<a href="#events">first</a><a href="#about">club</a>',
      '<a href="/contact">Ask</a><a href="/contact">Join</a>',
      '<a href="/#events">nights</a><a href="/contact">Contact</a><a href="/contact">details</a>',
    ].join("\n");
    const contact = app('<a href="/">Back</a><a href="/#events">Browse</a>');
    const before = await snapshot({ "src/app.tsx": app(""), "src/contact.tsx": contact });
    const after = await snapshot({ "src/app.tsx": app(links), "src/contact.tsx": contact });
    const notes = notesOf(before, after);
    expect(reported(notes)).toEqual(Array(5).fill("/contact"));
    expect(notes.every((row) => row.file === "src/app.tsx")).toBe(true);
  });

  it("stops once the route exists, and reports a link elsewhere the save made dead, not one dead before", async () => {
    const nav = (label: string) =>
      `export function Nav() {\n  return <nav><a href="/contact">${label}</a><a href="/missing">Old</a></nav>;\n}\n`;
    const check = createUnservedLinksV1();
    const first = await snapshot({ "src/app.tsx": app("") });
    const second = await snapshot({
      "src/app.tsx": app(""),
      "src/nav.tsx": nav("Contact"),
      "src/contact.tsx": CONTACT,
    });
    expect(reported(check.check(first.basis, first, second).notes)).toEqual([
      "/contact",
      "/missing",
    ]);
    // Adding the route: the link names a served page now; `/missing` was dead before the save.
    const routed = await snapshot({
      "src/app.tsx": routedApp(""),
      "src/nav.tsx": nav("Contact"),
      "src/contact.tsx": CONTACT,
      "src/routes.tsx": ROUTES(HOME_AND_CONTACT),
    });
    expect(check.check(second.basis, second, routed).notes).toEqual([]);
    const edited = await snapshot({
      "src/app.tsx": routedApp(""),
      "src/nav.tsx": nav("Contact us"),
      "src/contact.tsx": CONTACT,
      "src/routes.tsx": ROUTES(HOME_AND_CONTACT),
    });
    const kept = check.check(routed.basis, routed, edited).notes;
    expect(reported(kept)).toEqual(["/missing"]);
    expect(kept[0]!.message).not.toContain("no router");
    // Removing the route makes the unchanged module's `/contact` link dead.
    const removed = await snapshot({
      "src/app.tsx": routedApp(""),
      "src/nav.tsx": nav("Contact us"),
      "src/contact.tsx": CONTACT,
      "src/routes.tsx": ROUTES('{ path: "/", component: Home }'),
    });
    expect(reported(check.check(edited.basis, edited, removed).notes)).toEqual(["/contact"]);
  });

  it("reads a createRouter table, in the entry or its own module, through defineRoute and named rows", async () => {
    const table = (rows: string) =>
      'import { createRouter, defineRoute, defineRoutes } from "@solidjs/router";\n' +
      `import { Contact } from "./contact";\n${rows}\n`;
    const of = (router: string, body: string) =>
      snapshot({
        "src/app.tsx": routedApp(body, "./router"),
        "src/contact.tsx": CONTACT,
        "src/router.tsx": router,
      });
    const links = '<a href="/contact">Contact</a><a href="/gone">Gone</a>';
    for (const router of [
      table(
        'export const Router = createRouter({ routes: [defineRoute({ path: "/contact", component: Contact })] });',
      ),
      table(
        'const contact = defineRoute({ path: "/contact", component: Contact });\n' +
          "const routes = defineRoutes([contact]);\nexport const Router = createRouter({ routes });",
      ),
    ]) {
      const notes = notesOf(await of(router, ""), await of(router, links));
      expect(reported(notes), router).toEqual(["/gone"]);
      expect(notes[0]!.message).not.toContain("no router");
    }
    // The table in the entry module itself.
    const entry =
      'import { createRouter } from "@solidjs/router";\nimport { Contact } from "./contact";\n' +
      'const Router = createRouter({ routes: [{ path: "/contact", component: Contact }] });\n' +
      "export default function App() {\n  return <Router>{(props) => <main>BODY{props.children}</main>}</Router>;\n}\n";
    const inApp = (body: string) =>
      snapshot({ "src/app.tsx": entry.replace("BODY", body), "src/contact.tsx": CONTACT });
    expect(reported(notesOf(await inApp(""), await inApp(links)))).toEqual(["/gone"]);
  });

  it("reads a deleted page file under file pages as a route removed", async () => {
    const page = (name: string) =>
      `export default function ${name}() { return <a href="/about">About</a>; }\n`;
    const all = [
      { path: "src/router.ts", source: FILE_ROUTER },
      { path: "src/app.tsx", source: routedApp("", "./router") },
      { path: "src/routes/index.tsx", source: page("Home") },
      { path: "src/routes/about.tsx", source: page("About") },
    ];
    const without = all.filter((file) => file.path !== "src/routes/about.tsx");
    const routing = { directory: "src/routes", pages: "files" as const };
    const of = async (files: typeof all) =>
      snapshot(
        Object.fromEntries(files.map((file) => [file.path, file.source])),
        { filePages: await fileRoutePagesOf(files) },
        routing,
      );
    const notes = notesOf(await of(all), await of(without));
    expect(reported(notes)).toEqual(["/about"]);
    expect(notes[0]!.message).toContain("add a page file for it under the route directory");
  });

  // hand-written.recipe-box.1 (run 20261127T181832856Z-08d49a, frames 2284 and 2498): the link
  // `/recipes/${id}` was reported, then a save added src/routes/recipes/[id].tsx holding only
  // imports; its path matched, so the note went quiet, and the page showed nothing.
  it("reports a link that opens a page file with no default export, until the file exports a component", async () => {
    const home =
      'export default function Home() {\n  const id = "r1";\n  return <a href={`/recipes/${id}`}>Recipe</a>;\n}\n';
    const base = [
      { path: "src/router.ts", source: FILE_ROUTER },
      { path: "src/app.tsx", source: routedApp("", "./router") },
      { path: "src/routes/index.tsx", source: home },
    ];
    const routing = { directory: "src/routes", pages: "files" as const };
    const of = async (files: typeof base) =>
      snapshot(
        Object.fromEntries(files.map((file) => [file.path, file.source])),
        { filePages: await fileRoutePagesOf(files) },
        routing,
      );
    const imports = {
      path: "src/routes/recipes/[id].tsx",
      source: 'import { useParams } from "@solidjs/router";\nimport { find } from "karst/db";\n',
    };
    const page = {
      path: imports.path,
      source: "export default function Recipe() {\n  return <main>Recipe</main>;\n}\n",
    };
    const check = createUnservedLinksV1();
    const before = await of(base);
    const empty = await of([...base, imports]);
    const notes = check.check(before.basis, before, empty).notes;
    expect(notes.map((row) => row.message)).toEqual([
      "A path that starts with /recipes/, linked by <a href> at src/routes/index.tsx:3:19, matches only " +
        "src/routes/recipes/[id].tsx, which has no default export, so the path shows the not-found page. " +
        "The save stands; add a default export to src/routes/recipes/[id].tsx: export its page component as default, " +
        "or add `export default function Page() { return <main>...</main>; }`. " +
        "Check: the result of the save that edits src/routes/recipes/[id].tsx has no KST_LINK_PATH_UNROUTED note naming that file.",
    ]);
    expect(notes[0]!.repair!.params).toMatchObject({ pageless: "src/routes/recipes/[id].tsx" });
    // The same answer again is not reported again; the component ends it.
    expect(check.check(empty.basis, empty, empty).notes).toEqual([]);
    // An edit of the file that leaves it no page reports it again, though the link did not change.
    const named = await of([
      ...base,
      {
        path: imports.path,
        source: "export function Recipe() {\n  return <main>Recipe</main>;\n}\n",
      },
    ]);
    expect(check.check(empty.basis, empty, named).notes.map((row) => row.message)).toEqual(
      notes.map((row) => row.message),
    );
    expect(check.check(named.basis, named, await of([...base, page])).notes).toEqual([]);
    // Another route module whose pattern matches the path may hold its HTTP entry.
    const catchAll = {
      path: "src/routes/[...all].ts",
      source: "export function GET() { return new Response(); }\n",
    };
    const staticHome = {
      path: "src/routes/index.tsx",
      source: 'export default function Home() {\n  return <a href="/recipes/r1">Recipe</a>;\n}\n',
    };
    const homeOnly = [...base.filter((file) => file.path !== staticHome.path), staticHome];
    expect(notesOf(before, await of([...homeOnly, imports]))).toHaveLength(1);
    expect(notesOf(before, await of([...homeOnly, imports, catchAll]))).toEqual([]);
    // An HTTP entry export answers the path instead.
    const entry = {
      path: imports.path,
      source: "export function GET() { return new Response(); }\n",
    };
    expect(notesOf(before, await of([...base, entry]))).toEqual([]);
  });

  it("tells a save that removed the page at / apart from one that kept it; a public file does not decide /", async () => {
    // templates-first.tool-library frame 938: the page file at / went, the shell's favicon stayed.
    const page = (name: string) => `export default function ${name}() { return <p>${name}</p>; }\n`;
    const all = [
      { path: "src/router.ts", source: FILE_ROUTER },
      { path: "src/app.tsx", source: routedApp("", "./router") },
      { path: "src/routes/index.tsx", source: page("Home") },
      { path: "src/routes/tools/index.tsx", source: page("Tools") },
    ];
    const routing = { directory: "src/routes", pages: "files" as const };
    const of = async (files: typeof all, publicPaths: readonly string[]) =>
      snapshot(
        Object.fromEntries(files.map((file) => [file.path, file.source])),
        { filePages: await fileRoutePagesOf(files), publicPaths },
        routing,
      );
    const without = all.filter((file) => file.path !== "src/routes/index.tsx");
    const removed = async (
      before: typeof all,
      after: typeof all,
      publicPaths: readonly string[] = ["public/favicon.svg"],
    ) => {
      const from = await of(before, publicPaths);
      return createUnservedLinksV1().check(from.basis, from, await of(after, publicPaths))
        .homeRemoved;
    };
    expect(await removed(all, without)).toBe(true);
    expect(await removed(all, all)).toBe(false);
    expect(await removed(without, without)).toBe(false);
    // A public index.html might answer /, so the check stays silent.
    expect(await removed(all, without, ["public/index.html"])).toBe(false);
    // `/`'s file kept without its default export (a part turned off left other code there): `/`
    // shows the not-found page, though /tools, a page beside it, starts with "/" too.
    const pageless = all.map((file) =>
      file.path === "src/routes/index.tsx"
        ? { ...file, source: 'export const motto = "Lend and borrow";\n' }
        : file,
    );
    expect(await removed(all, pageless)).toBe(true);
    // A catch-all page beside it may answer / with an HTTP entry: silent.
    const catchAll = { path: "src/routes/[...all].ts", source: "export function GET() {}\n" };
    expect(await removed([...all, catchAll], [...pageless, catchAll])).toBe(false);
    // So may an optional-parameter module (`[[id]].ts`), whose re-export may hold one: its
    // patterns are expanded to /:id and /, and the second matches / whichever module the match
    // picks.
    const handlers = { path: "src/handlers.ts", source: "export const answer = 1;\n" };
    const optional = {
      path: "src/routes/[[id]].ts",
      source: 'export { answer } from "../handlers";\n',
    };
    expect(await removed([...all, handlers, optional], [...pageless, handlers, optional])).toBe(
      false,
    );
  });

  it("bounds the notes and counts them all, in file, line and column order", async () => {
    const links = Array.from({ length: 10 }, (_, index) => `<a href="/gone-${index}">x</a>`);
    const notes = notesOf(
      await snapshot({ "src/b.tsx": app(""), "src/a.tsx": app("") }),
      await snapshot({
        "src/b.tsx": app(links.slice(0, 5).join("")),
        "src/a.tsx": app(links.slice(5).join("")),
      }),
    );
    expect(notes).toHaveLength(UNSERVED_LINK_NOTE_LIMIT);
    expect(reported(notes)).toEqual([5, 6, 7, 8, 9, 0, 1, 2].map((index) => `/gone-${index}`));
    expect(notes.every((row) => (row.repair!.params as { count: number }).count === 10)).toBe(true);
  });

  it("answers the same from a fresh check as from one that read the basis before", async () => {
    const warm = createUnservedLinksV1();
    const basis = await snapshot({
      "src/app.tsx": routedApp(""),
      "src/routes.tsx": ROUTES(HOME_AND_CONTACT),
      "src/contact.tsx": CONTACT,
    });
    const start = await snapshot({ "src/app.tsx": app("") });
    warm.check(start.basis, start, basis).notes;
    const saved = await snapshot({
      "src/app.tsx": routedApp('<a href="/contact">c</a><a href="/nope">n</a>'),
      "src/routes.tsx": ROUTES('{ path: "/", component: Home }'),
      "src/contact.tsx": CONTACT,
    });
    // The held saved revision is the basis: no basis snapshot is needed.
    expect(warm.check(basis.basis, undefined, saved).notes).toEqual(notesOf(basis, saved));
  });
});

describe("no note where the answer is not certain", () => {
  /** The links of `body` in a changed entry, under `extra` modules: what the save reports. */
  const check = async (
    body: string,
    extra: Files = {},
    options: {
      snapshot?: Partial<SourceTargetSnapshotV1>;
      routing?: Routing;
    } = {},
  ) => {
    // An entry beside a Router renders it.
    const entry = extra["src/routes.tsx"] === undefined ? app : routedApp;
    const at = (text: string) =>
      snapshot({ "src/app.tsx": entry(text), ...extra }, options.snapshot, options.routing);
    return reported(notesOf(await at(""), await at(body)));
  };

  it("skips links that leave the path space or stay on the page", async () => {
    expect(
      await check(
        '<a href="https://example.com/contact" /><a href="//example.com/x" /><a href="mailto:a@b.c" />' +
          '<a href="#contact" /><a href="?page=2" /><a href="contact" /><a href="/#events" /><a href="/?q=1" />',
      ),
    ).toEqual([]);
  });

  it("matches the path part as the Router does: query and hash dropped, static segments in any case", async () => {
    const routes = { "src/routes.tsx": ROUTES(HOME_AND_CONTACT), "src/contact.tsx": CONTACT };
    expect(
      await check('<a href="/Contact/?ref=nav#form" /><a href="/contact/x" />', routes),
    ).toEqual(["/contact/x"]);
  });

  it("is silent under a route object with a spread or computed key, a catch-all page or match filters", async () => {
    const link = '<a href="/contact" />';
    // A spread or computed key may set `path` or `children`, before or after the written ones.
    const spread = async (row: string, extra: string, links: string) =>
      check(links, {
        "src/routes.tsx": ROUTES(`{ path: "/", component: Home }, ${row}`, `${extra}\n`),
        "src/contact.tsx": CONTACT,
      });
    const child = 'const extra = { children: [{ path: "/x", component: Contact }] };';
    expect(
      await spread(
        '{ path: "/contact", component: Contact, ...extra }',
        'const extra = { path: "/gone" };',
        '<a href="/contact" /><a href="/gone" />',
      ),
    ).toEqual([]);
    expect(
      await spread(
        '{ path: "/contact", component: Contact, ...extra }',
        child,
        '<a href="/contact/x" />',
      ),
    ).toEqual([]);
    expect(
      await spread(
        '{ ...extra, path: "/contact", component: Contact }',
        child,
        '<a href="/contact/x" />',
      ),
    ).toEqual([]);
    expect(
      await spread(
        '{ path: "/contact", component: Contact, [key]: "/gone" }',
        'const key = "path";',
        '<a href="/gone" />',
      ),
    ).toEqual([]);
    expect(
      await check(link, {
        "src/routes.tsx": ROUTES(
          '{ path: "/", component: Home }, { path: "*rest", component: Contact }',
        ),
        "src/contact.tsx": CONTACT,
      }),
    ).toEqual([]);
    expect(
      await check('<a href="/docs/x" />', {
        "src/routes.tsx": ROUTES(
          '{ path: "/", component: Home }, { path: "/docs/:id", matchFilters: { id: ["a"] }, component: Contact }',
        ),
        "src/contact.tsx": CONTACT,
      }),
    ).toEqual([]);
  });

  it("is silent under a Router base, transformUrl or history", async () => {
    // The file-pages root is the one `createRouter` whose table is read.
    const routing = { directory: "src/routes", pages: "files" as const };
    const page = "export default function Home() { return <main />; }\n";
    const router = (config: string) =>
      'import { createRouter, hashHistory } from "@solidjs/router";\n' +
      'import { fileRoutes } from "@solidjs/router/fs";\nimport { pageRoutes } from "virtual:file-routes";\n' +
      `export const Router = createRouter(${config});\n`;
    // The page inventory of the plain root; each case changes only the Router's configuration.
    const pages = await fileRoutePagesOf([
      { path: "src/router.ts", source: router("{ routes: fileRoutes(pageRoutes) }") },
      { path: "src/routes/index.tsx", source: page },
    ]);
    const filePaged = async (config: string) => {
      const of = (body: string) =>
        snapshot(
          {
            "src/router.ts": router(config),
            "src/routes/index.tsx": page,
            "src/app.tsx": routedApp(body, "./router"),
          },
          { filePages: pages },
          routing,
        );
      return reported(notesOf(await of(""), await of('<a href="/gone" />')));
    };
    expect(await filePaged("{ routes: fileRoutes(pageRoutes) }")).toEqual(["/gone"]);
    expect(await filePaged('{ routes: fileRoutes(pageRoutes), base: "/app" }')).toEqual([]);
    expect(
      await filePaged("{ routes: fileRoutes(pageRoutes), transformUrl: (url) => url }"),
    ).toEqual([]);
    expect(await filePaged("{ routes: fileRoutes(pageRoutes), history: hashHistory() }")).toEqual(
      [],
    );
    // A method option counts as the property.
    expect(
      await filePaged("{ routes: fileRoutes(pageRoutes), transformUrl(url) { return url; } }"),
    ).toEqual([]);
    const declared = (options: string) =>
      check('<a href="/gone" />', {
        "src/routes.tsx": ROUTES(HOME_AND_CONTACT, "", options),
        "src/contact.tsx": CONTACT,
      });
    expect(await declared("")).toEqual(["/gone"]);
    expect(await declared(", transformUrl(url: string) { return url; }")).toEqual([]);
  });

  it("is silent under a namespace import of the Router", async () => {
    const routes = { "src/routes.tsx": ROUTES(HOME_AND_CONTACT), "src/contact.tsx": CONTACT };
    expect(await check('<a href="/gone" />', routes)).toEqual(["/gone"]);
    expect(
      await check('<a href="/gone" />', {
        ...routes,
        "src/nav.ts":
          'import * as Router from "@solidjs/router";\nexport function useGo() {\n  return Router.useNavigate();\n}\n',
      }),
    ).toEqual([]);
  });

  it("is silent beside a Router built inside a function, whose table it does not read", async () => {
    const routes = { "src/routes.tsx": ROUTES(HOME_AND_CONTACT), "src/contact.tsx": CONTACT };
    expect(await check('<a href="/inner" />', routes)).toEqual(["/inner"]);
    expect(
      await check('<a href="/inner" />', {
        ...routes,
        "src/inner.tsx":
          'import { createRouter } from "@solidjs/router";\nimport { Contact } from "./contact";\n' +
          "export function innerRouter() {\n" +
          '  return createRouter({ routes: [{ path: "/inner", component: Contact }] });\n}\n',
      }),
    ).toEqual([]);
  });

  it("is silent for a reserved host path, an HTTP entry path and a public file", async () => {
    expect(
      await check('<a href="/m/b3-x.js" /><a href="/__karst/helm" /><a href="/health" />'),
    ).toEqual([]);
    const routing = { directory: "src/api", pages: "explicit" as const };
    const entry = { "src/api/contact/[id].ts": "export function GET() { return 'ok'; }\n" };
    expect(await check('<a href="/contact/7" /><a href="/other" />', entry, { routing })).toEqual([
      "/other",
    ]);
    expect(
      await check(
        '<a href="/brochure.pdf" /><a href="/docs" /><a href="/other.pdf" />',
        {},
        {
          snapshot: { publicPaths: ["public/brochure.pdf", "public/docs/index.html"] },
        },
      ),
    ).toEqual(["/other.pdf"]);
  });
});

describe("the note on write results", () => {
  const FILES: readonly TargetSourceFileV1[] = [
    { path: "src/app.tsx", source: app("") },
    { path: "src/other.tsx", source: app('<a href="/elsewhere">x</a>') },
  ];
  const linked = app('<a href="/contact">Contact</a>');
  const harness = routingHarness;

  it("leaves the save saved, without notes, when the check throws, and counts the failure", async () => {
    const names = workNames();
    const h = harness({ files: FILES });
    const read = h.adapter.snapshot.bind(h.adapter);
    // A snapshot the check cannot read: its public paths are not strings.
    (h.adapter as { snapshot: typeof read }).snapshot = async (basis) => ({
      ...(await read(basis)),
      publicPaths: [42 as never],
    });
    const edited = await h.tool("source_edit", {
      files: [{ kind: "write", path: "src/app.tsx", source: linked }],
    });
    expect(edited.status).toBe("saved");
    expect(edited.diagnostics).toEqual([]);
    expect(
      names.filter((name) => name === "project-service.source-target.unserved-links-failed"),
    ).toHaveLength(1);
  });

  it("rides a saved source_edit, apply_patch and application_write result; the save stands", async () => {
    const h = harness({
      files: FILES,
      batchFiles: (files) =>
        files.map((file) =>
          file.path === "src/app.tsx" ? { ...file, source: app('<a href="/batch">b</a>') } : file,
        ),
    });
    const edited = await h.tool("source_edit", {
      files: [{ kind: "write", path: "src/app.tsx", source: linked }],
    });
    expect(edited.status).toBe("saved");
    expect(edited.diagnostics).toMatchObject([
      {
        code: "KST_LINK_PATH_UNROUTED",
        file: "src/app.tsx",
        repair: { id: "serve-or-change-link", params: { path: "/contact" } },
      },
    ]);
    const patched = await h.tool("apply_patch", {
      patch: [
        "*** Begin Patch",
        "*** Update File: src/app.tsx",
        "@@",
        '-  return <main><a href="/contact">Contact</a></main>;',
        '+  return <main><a href="/contact">Contact</a><a href="/about">About</a></main>;',
        "*** End Patch",
      ].join("\n"),
    });
    expect(patched.status).toBe("saved");
    expect(
      patched.diagnostics.map(
        (row: { repair: { params: { path: string } } }) => row.repair.params.path,
      ),
    ).toEqual(["/contact", "/about"]);
    const written = await h.write({
      operations: [{ kind: "member.tag", node: "decl:app#App", area: "billing" }],
    });
    expect(written.status).toBe("saved");
    expect(written.diagnostics).toMatchObject([
      { code: "KST_LINK_PATH_UNROUTED", repair: { params: { path: "/batch" } } },
    ]);
    // A recovered result is the result the save reported.
    expect((await h.recover(3)).result.diagnostics).toEqual(written.diagnostics);
  });

  it("a save that drops the route at / leads with KST_HOME_PAGE_REMOVED, without link notes to /", async () => {
    const h = harness({
      files: [
        { path: "src/app.tsx", source: routedApp('<a href="/">Home</a><a href="/contact">C</a>') },
        { path: "src/routes.tsx", source: ROUTES(HOME_AND_CONTACT) },
        { path: "src/contact.tsx", source: CONTACT },
      ],
    });
    const edited = await h.tool("source_edit", {
      files: [
        {
          kind: "write",
          path: "src/routes.tsx",
          source: ROUTES('{ path: "/contact", component: Contact }'),
        },
      ],
    });
    expect(edited.status).toBe("saved");
    expect(edited.diagnostics).toMatchObject([
      { code: "KST_HOME_PAGE_REMOVED", repair: { id: "place-home-page", params: { pages: [] } } },
    ]);
    const [notice] = edited.diagnostics as { message: string }[];
    expect(notice!.message.split("\n")).toEqual([
      "Saved. This save removed the page at /, so / now shows no page: the app answers it with its not-found page.",
      'Create a route for / with application_write {"kind":"route.create","path":"/","component":{"kind":"component","path":"<page module>","name":"<component>"}} whose component shows what the request\'s home page shows and links the other pages it needs.',
      'Check that the status is "saved". Call app_observe with {"intent":"Check the home page","route":"/"} and confirm it shows the page you placed there. Check that / links to the other pages the request needs.',
    ]);
  });
});

it("a real project save carries the note, and a public file or a hash link none", async () => {
  // The stargazing trial's shape: no router, links to `/contact`, and a module nothing imports.
  const selected = await lifecycleFixture({
    "src/app.tsx": app(""),
    "src/app.css": '@import "tailwindcss";\n',
  });
  // A 1x1 PNG: the project's one `public/` file.
  await mkdir(join(selected.project.root, "public"), { recursive: true });
  await writeFile(
    join(selected.project.root, "public/logo.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      "base64",
    ),
  );
  try {
    const lane = await startRuntime(selected);
    await waitForServed(lane, 0);
    await lane.session.useAuthoring(async (final) => {
      const adapter = createProjectSourceTargetAdapterV1({
        entryModule: "src/app.tsx",
        host: final.host,
        history: lane.session.acceptedHistory,
        derivationContext: final.derivationContext,
        deliver: async () => {},
      });
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target: { kind: "project" },
        adapter,
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      let index = 0;
      const write = (files: Files) =>
        coordinator.mutate({
          invocationId: `ati1_b3:${(++index).toString(16).padStart(32, "0")}`,
          attachmentKey: "links",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: Object.entries(files).map(([path, source]) => ({ kind: "write", path, source })),
          },
        });
      const linked = await write({
        "src/app.tsx": app(
          '<a href="/#events">Events</a><a href="/contact">Contact</a><a href="/logo.png">Logo</a><a href="#about">About</a>',
        ),
        "src/contact.tsx": CONTACT,
      });
      expect(linked.status, JSON.stringify(linked)).toBe("saved");
      expect(linked.diagnostics).toMatchObject([
        {
          code: "KST_LINK_PATH_UNROUTED",
          file: "src/app.tsx",
          repair: { params: { path: "/contact", element: "a", count: 1, generatedRoot: true } },
        },
      ]);
      // The entry renders a createRouter table that serves `/` and `/contact`.
      const routed = await write({
        "src/routes.tsx":
          'import { createRouter } from "@solidjs/router";\nimport { Contact } from "./contact";\n' +
          "function Home() {\n  return <section>Home</section>;\n}\n" +
          'export const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/contact", component: Contact }] });\n',
        "src/app.tsx":
          'import { Router } from "./routes";\nexport default function App() {\n' +
          '  return <Router>{(props) => <main><a href="/#events">Events</a><a href="/contact">Contact</a><a href="/logo.png">Logo</a><a href="#about">About</a>{props.children}</main>}</Router>;\n}\n',
      });
      expect(routed.status, JSON.stringify(routed)).toBe("saved");
      expect(routed.diagnostics).toEqual([]);
    });
  } finally {
    await stop();
    await cleanupLifecycle();
  }
}, 180_000);

describe("work", () => {
  it("parses nothing: links, Router use and the route table come from the normalized modules", async () => {
    const routes = { "src/routes.tsx": ROUTES(HOME_AND_CONTACT), "src/contact.tsx": CONTACT };
    const basis = await snapshot({ "src/app.tsx": routedApp(""), ...routes });
    const saved = await snapshot({
      "src/app.tsx": routedApp('<a href="/contact">c</a><a href="/gone">g</a>'),
      ...routes,
    });
    const before = parses.count;
    // The count sees the fixtures' normalization.
    expect(before).toBeGreaterThan(0);
    expect(reported(notesOf(basis, saved))).toEqual(["/gone"]);
    expect(parses.count - before).toBe(0);
  });

  it("keeps a table module's route rows while its NF stands, until what they read changes", async () => {
    const project = (rows: string, contact = CONTACT) =>
      snapshot({
        "src/app.tsx": routedApp(""),
        "src/contact.tsx": contact,
        "src/routes.tsx":
          'import { createRouter } from "@solidjs/router";\nimport { rows } from "./rows";\n' +
          "export const Router = createRouter({ routes: rows });\n",
        "src/rows.tsx": rows,
      });
    const rows = (path: string, local = "Contact") =>
      `import { Contact as ${local} } from "./contact";\n` +
      `export const rows = [{ path: "${path}", component: ${local} }];\n`;
    const [first, about, renamed, touched] = await Promise.all([
      project(rows("/contact")),
      project(rows("/about")),
      project(rows("/contact", "Page")),
      project(rows("/contact"), CONTACT.replace(">Contact<", ">Contact us<")),
    ]);
    /** `first`'s NormFiles, with module `path` taken from `from`, or gone. */
    const read = (from: SourceTargetSnapshotV1, path: string, gone = false, positions = false) =>
      sourceRouteTableV1(
        first.norm.files.flatMap((own) => {
          const file =
            own.path === path ? from.norm.files.find((other) => other.path === path)! : own;
          return gone && own.path === path
            ? []
            : [{ path: file.path, file, source: "", contentHash: `b3:${"0".repeat(64)}` as const }];
        }),
        undefined,
        positions,
      );
    const rowsOf = (from: SourceTargetSnapshotV1, path: string) =>
      read(from, path).routes.map((row) => [row.address.fullPath, row.componentName]);
    const once = read(first, "src/rows.tsx");
    expect(rowsOf(first, "src/rows.tsx")).toEqual([["/contact", "Contact"]]);
    // Unchanged facts keep the rows themselves, past a read with positions (source facts).
    expect(read(first, "src/rows.tsx", false, true).routes[0]).not.toBe(once.routes[0]);
    expect(read(first, "src/rows.tsx").routes[0]).toBe(once.routes[0]);
    // The component's module changed: the table reads the same.
    expect(read(touched, "src/contact.tsx").routes[0]).toBe(once.routes[0]);
    // The same route facts from a changed module holding the route object: its component is read.
    expect(rowsOf(renamed, "src/rows.tsx")).toEqual([["/contact", "Page"]]);
    expect(rowsOf(about, "src/rows.tsx")).toEqual([["/about", "Contact"]]);
    // The import no longer resolves: the table's rows are a gap, not a kept row.
    expect(read(first, "src/rows.tsx", true)).toMatchObject({
      routes: [],
      gaps: [{ reason: "route" }],
    });
    expect(rowsOf(first, "src/rows.tsx")).toEqual([["/contact", "Contact"]]);
  });

  it("reads a module's links once while its text is unchanged", async () => {
    const reads = workNames();
    const read = () =>
      reads.filter((name) => name === "project-service.unserved-links.links-read").length;
    const check = createUnservedLinksV1();
    const others = Object.fromEntries(
      Array.from({ length: 5 }, (_, index) => [
        `src/other-${index}.tsx`,
        app(`<a href="/o${index}">o</a>`),
      ]),
    );
    const at = (body: string, extra: Files = {}, entry = app) =>
      snapshot({ "src/app.tsx": entry(body), ...others, ...extra });
    let basis = await at("");
    for (const body of ['<a href="/a">a</a>', '<a href="/b">b</a>', '<a href="/c">c</a>']) {
      const saved = await at(body);
      const before = read();
      check.check(basis.basis, basis, saved).notes;
      // Only the changed module is read; the basis's module texts are the same objects.
      expect(read() - before).toBe(1);
      basis = saved;
    }
    // A route table change reads each unchanged module's links once, then never again.
    const routed = await at(
      '<a href="/c">c</a>',
      { "src/routes.tsx": ROUTES(HOME_AND_CONTACT), "src/contact.tsx": CONTACT },
      routedApp,
    );
    let before = read();
    check.check(basis.basis, basis, routed).notes;
    expect(read() - before).toBe(5 + 3);
    const rerouted = await at(
      '<a href="/c">c</a>',
      { "src/routes.tsx": ROUTES('{ path: "/", component: Home }'), "src/contact.tsx": CONTACT },
      routedApp,
    );
    before = read();
    check.check(routed.basis, routed, rerouted).notes;
    expect(read() - before).toBe(1);
  });

  it("reuses the held match table while the route rows read the same, with the notes a fresh table gives", async () => {
    const names = workNames();
    const reused = () =>
      names.filter((name) => name === "project-service.unserved-links.table-reused").length;
    const check = createUnservedLinksV1();
    const routes = { "src/routes.tsx": ROUTES(HOME_AND_CONTACT), "src/contact.tsx": CONTACT };
    const at = (body: string, extra: Files = {}, more: Partial<SourceTargetSnapshotV1> = {}) =>
      snapshot({ "src/app.tsx": routedApp(body), ...routes, ...extra }, more);
    let basis = await at("");
    // The first save builds the table for the basis and reuses it for the saved revision.
    const step = async (pending: Promise<SourceTargetSnapshotV1>, expected: readonly string[]) => {
      const saved = await pending;
      const before = reused();
      const notes = check.check(basis.basis, basis, saved).notes;
      const counted = reused() - before;
      expect(reported(notes)).toEqual(expected);
      // A fresh check, which builds the basis's table, says the same.
      expect(notes).toEqual(notesOf(basis, saved));
      basis = saved;
      return counted;
    };
    // The basis is read and its table built; the saved revision reuses it.
    expect(await step(at('<a href="/contact">c</a><a href="/gone">g</a>'), ["/gone"])).toBe(1);
    // Text edits keep the rows: the held table answers.
    expect(await step(at('<a href="/contact">c</a><a href="/also">a</a>'), ["/also"])).toBe(1);
    // A new route reads other rows: rebuilt, and the link it serves is no longer reported.
    expect(
      await step(
        at('<a href="/contact">c</a><a href="/also">a</a>', {
          "src/routes.tsx": ROUTES(`${HOME_AND_CONTACT}, { path: "/also", component: Contact }`),
        }),
        [],
      ),
    ).toBe(0);
    // A gap (a computed path) changes what matching reads: rebuilt, nothing is certain to be unserved.
    expect(
      await step(
        at('<a href="/contact">c</a><a href="/also">a</a><a href="/x">x</a>', {
          "src/routes.tsx": ROUTES(
            `${HOME_AND_CONTACT}, { path: String("/also"), component: Contact }`,
          ),
        }),
        [],
      ),
    ).toBe(0);
    // A `public/` file is no route row: the table is reused, and the file still answers its path.
    await step(at('<a href="/contact">c</a><a href="/x">x</a>'), ["/x"]);
    expect(
      await step(
        at(
          '<a href="/contact">c</a><a href="/x">x</a><a href="/y.png">y</a>',
          {},
          { publicPaths: ["public/y.png"] },
        ),
        ["/x"],
      ),
    ).toBe(1);
  });

  it("rebuilds the match table when a file page is added", async () => {
    const names = workNames();
    const reused = () =>
      names.filter((name) => name === "project-service.unserved-links.table-reused").length;
    const page = (name: string) =>
      `export default function ${name}() { return <a href="/about">About</a>; }\n`;
    const routing = { directory: "src/routes", pages: "files" as const };
    const of = async (files: readonly { readonly path: string; readonly source: string }[]) =>
      snapshot(
        Object.fromEntries(files.map((file) => [file.path, file.source])),
        { filePages: await fileRoutePagesOf(files) },
        routing,
      );
    const root = [
      { path: "src/router.ts", source: FILE_ROUTER },
      { path: "src/app.tsx", source: routedApp("", "./router") },
    ];
    const basis = await of([...root, { path: "src/routes/index.tsx", source: page("Home") }]);
    const edited = await of([...root, { path: "src/routes/index.tsx", source: page("Start") }]);
    const added = await of([
      ...edited.files,
      { path: "src/routes/about.tsx", source: page("About") },
    ]);
    const check = createUnservedLinksV1();
    expect(reported(check.check(basis.basis, basis, edited).notes)).toEqual(["/about"]);
    // The edit kept the pages: the held table answers. The added page reads other rows.
    expect(reused()).toBe(1);
    expect(reported(check.check(edited.basis, edited, added).notes)).toEqual([]);
    expect(reused()).toBe(1);
    expect(check.check(edited.basis, edited, added).notes).toEqual(notesOf(edited, added));
  });

  it("reads no basis it does not hold: changed modules still report, unchanged ones wait", async () => {
    const names = workNames();
    const routes = { "src/routes.tsx": ROUTES(HOME_AND_CONTACT), "src/contact.tsx": CONTACT };
    const other = { "src/other.tsx": app('<a href="/contact">o</a>') };
    const unknown = async (
      check: ReturnType<typeof createUnservedLinksV1>,
      saved: SourceTargetSnapshotV1,
    ) => reported(check.check((await snapshot({})).basis, undefined, saved).notes);
    // A save after the held one, from a basis neither held nor read: `app.tsx` changed, and the
    // route `other.tsx` links is gone, which only the basis could show was served before.
    const check = createUnservedLinksV1();
    const start = await snapshot({ "src/app.tsx": routedApp(""), ...other, ...routes });
    const held = await snapshot({ "src/app.tsx": routedApp(""), ...other, ...routes });
    check.check(start.basis, start, held).notes;
    const saved = await snapshot({
      "src/app.tsx": routedApp('<a href="/nope">n</a>'),
      ...other,
      "src/routes.tsx": ROUTES('{ path: "/", component: Home }'),
      "src/contact.tsx": CONTACT,
    });
    expect(await unknown(check, saved)).toEqual(["/nope"]);
    expect(
      names.filter((name) => name === "project-service.unserved-links.basis-unknown"),
    ).toHaveLength(1);
    // Nothing held at all: no module is known to have changed, so there is no note.
    expect(await unknown(createUnservedLinksV1(), saved)).toEqual([]);
  });
});
