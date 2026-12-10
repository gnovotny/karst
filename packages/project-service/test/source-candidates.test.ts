import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { describe, expect, it } from "vitest";
import { resolveAuthoredSiteAddress, type NativeFileRoutePagesV1 } from "@karst/atlas";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import type { SourceFactsV1 } from "@karst/authoring-surface/source-facts";
import {
  peekSourceCandidatesV1,
  sourceCandidatesV1,
  targetSourceFactsV1,
  type SourceCandidateV1,
} from "@karst/authoring-surface/source-candidates";
import {
  matchRoutePageV1,
  routePagesV1,
  routePageSourceV1,
  type RoutePageSourceV1,
  type RoutePageTableV1,
  type RoutePageV1,
} from "@karst/authoring-surface/route-pages";
import { createProjectSourceTargetAdapterV1 } from "../src/project-source-target.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
} from "../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import {
  sourceTargetFactsV1,
  type SourceTargetToolHostV1,
} from "@karst/authoring-surface/source-target-tools";
import type { SourceTargetV1 } from "@karst/authoring-surface/source-target-contract";
import { sourceDeclarationFactsV1, sourceRenderScopesV1 } from "../src/source-element-edit.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  stop,
  waitForServed as waitForLifecycleServed,
} from "./helpers/program-lifecycle.js";
import { sourceTargetHostFixture } from "./source-target-host-fixture.js";
import { FILE_ROUTE_SOURCES, fileRoutePagesOf } from "./file-route-project-fixture.js";
import { fixtureSnapshotV1 } from "./helpers/source-target-snapshot.js";

const SOURCE = [
  "export const LIMIT = 3;",
  "export function Card() {",
  '  const label = "Hello";',
  '  return <section><h2 title="old">{label}</h2><button>Archive</button></section>;',
  "}",
  "",
].join("\n");
const KEY = "conversation";
const invocation = (index: number) => `ati1_b3:${index.toString(16).padStart(32, "0")}` as const;
/** `target`'s candidates from one draft observation, as `resolve_target` reads them. */
async function observedCandidates(
  host: Pick<SourceTargetToolHostV1, "observe">,
  target: SourceTargetV1,
  kind?: SourceCandidateV1["kind"],
): Promise<readonly SourceCandidateV1[]> {
  const observation = await host.observe(target, KEY, "draft");
  return sourceCandidatesV1(sourceTargetFactsV1(observation, "resolve_target"), kind);
}
const inPath = (candidates: readonly SourceCandidateV1[], path: string) =>
  candidates.filter((candidate) => candidate.module.path === path);

describe("source candidates on a program target", () => {
  async function created() {
    const h = sourceTargetHostFixture();
    const saved = await h.coordinator.mutate({
      invocationId: invocation(1),
      attachmentKey: KEY,
      basis: h.basis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files: [{ kind: "write", path: h.path, source: SOURCE }] },
    });
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    return h;
  }

  it("lists each kind with its addresses", async () => {
    const h = await created();
    const list = async (kind?: "component" | "declaration" | "jsx-site") =>
      inPath(await observedCandidates(h.sourceTargetHost, h.target, kind), h.path);
    const components = await list("component");
    const declarations = await list("declaration");
    const jsx = await list("jsx-site");
    expect(components).toMatchObject([
      { kind: "component", label: "Card", ref: { kind: "component", path: h.path, name: "Card" } },
    ]);
    expect(components[0]!.excerpt).toMatch(/^export function Card\(\) \{/u);
    expect(components[0]).not.toHaveProperty("component");
    expect(declarations).toMatchObject([
      {
        kind: "declaration",
        label: "LIMIT",
        declarationKind: "VarDecl",
        excerpt: "export const LIMIT = 3;",
        refs: [{ kind: "declaration", scope: "module", path: h.path, name: "LIMIT" }],
      },
      {
        kind: "declaration",
        label: "label",
        component: { kind: "component", path: h.path, name: "Card" },
        refs: [
          {
            kind: "declaration",
            scope: "component",
            path: h.path,
            component: "Card",
            name: "label",
          },
        ],
      },
    ]);
    expect(declarations[0]).not.toHaveProperty("component");
    // Program source is saved in canonical print; excerpts are the saved site text.
    expect(jsx.map((site) => site.label)).toEqual(["<section>", "<h2>", "<button>"]);
    expect(jsx[0]!.excerpt).toMatch(/^<section>.*<\/section>$/su);
    expect(jsx[1]!.excerpt).toMatch(/^<h2 title="old">\s*\{label\}\s*<\/h2>$/u);
    expect(jsx[2]!.excerpt).toMatch(/^<button>\s*Archive\s*<\/button>$/u);
    expect(
      jsx.every(
        (site) =>
          site.kind === "jsx-site" &&
          site.head.kind === "intrinsic" &&
          site.component?.name === "Card",
      ),
    ).toBe(true);
    const sourceHash = components[0]!.module.sourceHash;
    expect(
      [...declarations, ...jsx].every((candidate) => candidate.module.sourceHash === sourceHash),
    ).toBe(true);
    // Omitted kind lists every kind in source order.
    expect((await list()).map((candidate) => candidate.label)).toEqual([
      "LIMIT",
      "Card",
      "label",
      "<section>",
      "<h2>",
      "<button>",
    ]);
  });

  it("labels fragments and component heads, scopes component declarations, and truncates excerpts on a code point", async () => {
    const h = await created();
    const pairPath = "karst-programs/composition/Pair.tsx";
    // Prefix `export const TEXT = "` is 21 code units; 218 more put the emoji's high surrogate at index 239.
    const text = `${"a".repeat(218)}\u{1F600}${"b".repeat(40)}`;
    const source = [
      'import { Card } from "./Main";',
      `export const TEXT = "${text}";`,
      "export function Pair() {",
      "  const count = 2;",
      "  return <><Card /><i>{count}</i></>;",
      "}",
      "",
    ].join("\n");
    const saved = await h.coordinator.mutate({
      invocationId: invocation(20),
      attachmentKey: KEY,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files: [{ kind: "write", path: pairPath, source }] },
    });
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    const candidates = inPath(await observedCandidates(h.sourceTargetHost, h.target), pairPath);
    expect(candidates.map((candidate) => [candidate.kind, candidate.label])).toEqual([
      ["declaration", "TEXT"],
      ["component", "Pair"],
      ["declaration", "count"],
      ["jsx-site", "<>"],
      ["jsx-site", "<Card>"],
      ["jsx-site", "<i>"],
    ]);

    const textCandidate = candidates[0]!;
    const fullText = `export const TEXT = "${text}";`;
    expect(fullText.charCodeAt(239)).toBe(0xd83d);
    expect(textCandidate.excerpt).toBe(`${fullText.slice(0, 239)}…`);

    const [, , count, fragment, card] = candidates;
    expect(fragment).toMatchObject({ kind: "jsx-site", head: { kind: "fragment" } });
    expect(fragment).not.toHaveProperty("tag");
    expect(card).toMatchObject({
      kind: "jsx-site",
      tag: "Card",
      head: {
        kind: "component",
        binding: { scope: "module", modulePath: h.path, localName: "Card" },
      },
      component: { kind: "component", path: pairPath, name: "Pair" },
    });
    expect(count).toMatchObject({
      kind: "declaration",
      component: { name: "Pair" },
      refs: [
        {
          kind: "declaration",
          scope: "component",
          path: pairPath,
          component: "Pair",
          name: "count",
        },
      ],
    });
  });

  it("peeks a conversation's candidates without moving its draft, and declines a dirty draft", async () => {
    const h = await created();
    const state = async () => JSON.stringify(await h.backing.read());
    // Another conversation saves: observing KEY would now reset its clean draft to the new head.
    const other = await h.coordinator.mutate({
      invocationId: invocation(30),
      attachmentKey: "other",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "replace",
            path: h.path,
            replacements: [{ oldText: "LIMIT = 3", newText: "LIMIT = 4" }],
          },
        ],
      },
    });
    expect(other.status, JSON.stringify(other)).toBe("saved");
    const before = await state();
    const peeked = await peekSourceCandidatesV1(h.coordinator, KEY);
    expect(await state()).toBe(before);
    expect(peeked?.find((candidate) => candidate.label === "LIMIT")?.excerpt).toBe(
      "export const LIMIT = 4;",
    );
    // A conversation never observed gets no draft row either.
    expect(
      (await peekSourceCandidatesV1(h.coordinator, "never-observed", "component"))
        ?.map((candidate) => candidate.label)
        .sort(),
    ).toEqual(["App", "Card"]);
    expect(await state()).toBe(before);
    // The same candidates observe serves once it has moved the draft.
    expect(await observedCandidates(h.sourceTargetHost, h.target)).toEqual(peeked);

    const drafted = await h.coordinator.mutate({
      invocationId: invocation(31),
      attachmentKey: KEY,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "replace",
            path: h.path,
            replacements: [{ oldText: 'title="old"', newText: "title={}" }],
          },
        ],
      },
    });
    expect(drafted.status).toBe("drafted");
    const dirty = await state();
    expect(await peekSourceCandidatesV1(h.coordinator, KEY)).toBeUndefined();
    expect(await state()).toBe(dirty);
  });
});

it("serves a file-route project's pages as route candidates through the project adapter", async () => {
  const APP =
    'import "./app.css";\nimport { Router } from "./router";\nexport default function App() { return <main><Router /></main>; }\n';
  const selected = await lifecycleFixture(
    {
      "src/app.tsx": APP,
      "src/app.css": '@import "tailwindcss";\n',
      ...Object.fromEntries(FILE_ROUTE_SOURCES.map((file) => [file.path, file.source])),
    },
    {
      routing: { directory: "src/routes", pages: "files" },
      execution: { defaultExecutor: "esm", interpreterProfile: "relaxed" },
    },
  );
  try {
    const lane = await startRuntime(selected);
    await waitForLifecycleServed(lane, 0);
    await lane.session.useAuthoring(async (final) => {
      const target = { kind: "project" as const };
      const adapter = createProjectSourceTargetAdapterV1({
        entryModule: "src/app.tsx",
        host: final.host,
        history: lane.session.acceptedHistory,
        derivationContext: final.derivationContext,
        deliver: async () => {},
      });
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target,
        adapter,
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      const host = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
      const listed = await observedCandidates(host, target, "route");
      expect(listed.map((candidate) => candidate.label)).toEqual(
        expect.arrayContaining([
          "/",
          "/about",
          "/cart",
          "/people",
          "/people/:id",
          "/people/:id/edit",
        ]),
      );
    });
  } finally {
    await stop();
    await cleanupLifecycle();
  }
}, 180_000);

describe("named pages", () => {
  const files = [
    {
      path: "src/app.tsx",
      source: [
        'import { createRouter as routerFor } from "@solidjs/router";',
        'import { lazy } from "solid-js";',
        'import { AppNav } from "karst/catalog";',
        'import { Orders as OrdersPage, OrderDetail } from "./orders";',
        'import { Settings } from "./settings";',
        'import { Account } from "./account";',
        "function Shell(props: { children?: any }) {",
        '  return <div><AppNav items={[{ href: "/orders", label: "All orders" }, { href: "/settings", label: "Preferences" }]} /><main>{props.children}</main></div>;',
        "}",
        "function AccountLayout(props: { children?: any }) { return <section><h2>Account</h2>{props.children}</section>; }",
        "export const Router = routerFor({ routes: [{ component: Shell, children: [",
        '  { path: "/orders", component: OrdersPage },',
        '  { path: "/orders/:id", component: OrderDetail },',
        '  { path: "/orders/new", component: OrdersPage },',
        '  { path: "/settings", component: Settings },',
        '  { path: "/account", component: AccountLayout, children: [{ path: "/", component: Account }, { path: "profile/:tab?", component: Account }] },',
        '  { path: "/reports", component: lazy(() => import("./reports")) },',
        "] }] });",
      ].join("\n"),
    },
    {
      path: "src/orders.tsx",
      source: [
        'import { For } from "solid-js";',
        'import { Badge } from "./badge";',
        'import { StarIcon } from "./icons";',
        'const COLUMNS = [{ title: "Name", icon: StarIcon }];',
        "function Header(props: { icon: any }) { return <th><props.icon /></th>; }",
        "export function Orders() {",
        "  return <table><tr><For each={COLUMNS}>{(column) => <Header icon={column.icon} />}</For></tr><tr><td><Badge /></td></tr></table>;",
        "}",
        "export function OrderDetail() { return <article><h1>Order</h1></article>; }",
      ].join("\n"),
    },
    {
      path: "src/settings.tsx",
      source: [
        'import { For } from "solid-js";',
        'import { Dynamic } from "@solidjs/web";',
        'import { Chart } from "./widgets/index";',
        'import { Toggle } from "./toggle";',
        'const PANELS = [{ name: "Chart", view: Chart }];',
        "export function Settings() {",
        "  return <form><h1>Settings</h1><Toggle /><For each={PANELS}>{(panel) => <Dynamic component={panel.view} />}</For></form>;",
        "}",
      ].join("\n"),
    },
    { path: "src/account.tsx", source: "export function Account() { return <p>Profile</p>; }" },
    {
      path: "src/reports.tsx",
      source: "export default function Reports() { return <p>Reports</p>; }",
    },
    {
      path: "src/badge.tsx",
      source: 'export function Badge() { return <span class="badge">New</span>; }',
    },
    {
      path: "src/icons.tsx",
      source: 'export function StarIcon() { return <svg><path d="M0 0" /></svg>; }',
    },
    {
      path: "src/toggle.tsx",
      source: 'export function Toggle() { return <input type="checkbox" />; }',
    },
    { path: "src/widgets/chart.tsx", source: "export function Chart() { return <canvas />; }" },
    { path: "src/widgets/index.ts", source: 'export { Chart } from "./chart";' },
  ];
  const derive = async (
    sources: readonly { readonly path: string; readonly source: string }[],
    filePages?: NativeFileRoutePagesV1,
  ): Promise<SourceFactsV1> =>
    targetSourceFactsV1(
      await fixtureSnapshotV1(sources, filePages === undefined ? {} : { filePages }),
    )!;
  let derived: Promise<SourceFactsV1> | undefined;
  const facts = () => (derived ??= derive(files));
  const page = (pages: readonly RoutePageV1[], fullPath: string) =>
    pages.find((row) => row.fullPath === fullPath)!;
  const labels = (source: RoutePageSourceV1) =>
    source.candidates.map((candidate) => `${candidate.module.path} ${candidate.label}`);

  it("lists leaf routes with their chains, menu labels and components", async () => {
    const table = routePagesV1(await facts());
    expect(table.gaps).toEqual([]);
    const pages = table.pages;
    expect(
      pages.map((row) => [
        row.fullPath,
        row.label ?? null,
        row.component?.name ?? null,
        row.chain.length,
      ]),
    ).toEqual([
      ["/orders", "All orders", "Orders", 2],
      ["/orders/:id", null, "OrderDetail", 2],
      ["/orders/new", null, "Orders", 2],
      ["/settings", "Preferences", "Settings", 2],
      ["/account", null, "Account", 3],
      ["/account/profile/:tab?", null, "Account", 3],
      ["/reports", null, null, 2],
    ]);
    // The import alias resolves to the declaring module's name.
    expect(page(pages, "/orders").component).toEqual({
      kind: "component",
      path: "src/orders.tsx",
      name: "Orders",
    });
    expect(page(pages, "/account").chain.map((row) => row.address.fullPath)).toEqual([
      "/",
      "/account",
      "/account",
    ]);
  });

  it("resolves URLs as Router matches them: nested, parameterized, optional, case and trailing slash", async () => {
    const table = routePagesV1(await facts());
    const match = (url: string) => {
      const found = matchRoutePageV1(table, url);
      return found.kind === "matched" ? [found.page.fullPath, found.params, found.search] : found;
    };
    expect(match("/orders")).toEqual(["/orders", {}, {}]);
    expect(match("/Orders/")).toEqual(["/orders", {}, {}]);
    // A static segment outranks a parameter.
    expect(match("/orders/new")).toEqual(["/orders/new", {}, {}]);
    expect(match("/orders/42?tab=items&tab=notes&q=x")).toEqual([
      "/orders/:id",
      { id: "42" },
      { tab: ["items", "notes"], q: "x" },
    ]);
    expect(match("/account")).toEqual(["/account", {}, {}]);
    expect(match("/account/profile")).toEqual(["/account/profile/:tab?", {}, {}]);
    expect(match("/account/profile/billing")).toEqual([
      "/account/profile/:tab?",
      { tab: "billing" },
      {},
    ]);
    expect(match("http://localhost:5173/settings#top")).toEqual(["/settings", {}, {}]);
    expect(match("/orders/42/items")).toEqual({ kind: "unmatched", pathname: "/orders/42/items" });
    // Router next.40 decodes params per segment: `%2F` stays inside its segment, a malformed escape stays raw.
    expect(match("/orders/caf%C3%A9%20au%20lait")).toEqual([
      "/orders/:id",
      { id: "café au lait" },
      {},
    ]);
    expect(match("/orders/a%2Fb")).toEqual(["/orders/:id", { id: "a/b" }, {}]);
    expect(match("/orders/50%")).toEqual(["/orders/:id", { id: "50%" }, {}]);
  });

  it("supplies a page's source with its layouts, imports, components passed as values, and no other page", async () => {
    const read = await facts();
    const table = routePagesV1(read);
    const pages = table.pages;
    // The loaded page is /orders; the source of the page the request names comes from source facts alone.
    expect(matchRoutePageV1(table, "/orders")).toMatchObject({
      kind: "matched",
      page: { fullPath: "/orders" },
    });
    const orders = routePageSourceV1(read, page(pages, "/orders"));
    expect(orders).toMatchObject({
      complete: true,
      unresolved: [],
      basis: { kind: "project", rosterId: read.roster.rosterId, head: { sessionId: "fixture" } },
    });
    expect(labels(orders)).toEqual([
      "src/app.tsx /",
      "src/app.tsx /orders",
      "src/app.tsx Shell",
      "src/app.tsx <div>",
      "src/app.tsx <AppNav>",
      "src/app.tsx <main>",
      "src/badge.tsx Badge",
      "src/badge.tsx <span>",
      "src/icons.tsx StarIcon",
      "src/icons.tsx <svg>",
      "src/icons.tsx <path>",
      "src/orders.tsx COLUMNS",
      "src/orders.tsx Header",
      "src/orders.tsx <th>",
      "src/orders.tsx <props.icon>",
      "src/orders.tsx Orders",
      "src/orders.tsx <table>",
      "src/orders.tsx <tr>",
      "src/orders.tsx <For>",
      "src/orders.tsx <Header>",
      "src/orders.tsx <tr>",
      "src/orders.tsx <td>",
      "src/orders.tsx <Badge>",
    ]);
    // Candidates are the facts' own candidates.
    expect(sourceCandidatesV1(read)).toEqual(expect.arrayContaining([...orders.candidates]));

    // A page named by its menu label rather than loaded.
    const settings = routePageSourceV1(
      read,
      pages.find((row) => row.label === "Preferences")!,
    );
    expect(labels(settings)).toContain("src/toggle.tsx <input>");
    expect(labels(settings)).not.toContain("src/orders.tsx <table>");

    // A page read from other source is refused, not traversed against these facts.
    const stale = {
      ...orders.page,
      route: { ...orders.page.route, sourceHash: `b3:${"0".repeat(64)}` as const },
    };
    expect(() => routePageSourceV1(read, stale)).toThrow(
      "the page was not read from these source facts",
    );
  });

  it("includes nested layouts in a nested route's source", async () => {
    const read = await facts();
    const profile = routePageSourceV1(
      read,
      page(routePagesV1(read).pages, "/account/profile/:tab?"),
    );
    expect(profile.complete).toBe(true);
    expect(labels(profile)).toEqual(
      expect.arrayContaining([
        "src/app.tsx Shell",
        "src/app.tsx AccountLayout",
        "src/app.tsx <section>",
        "src/account.tsx <p>",
      ]),
    );
    expect(
      profile.candidates
        .filter((candidate) => candidate.kind === "route")
        .map((candidate) => candidate.label),
    ).toEqual(["/", "/account", "/account/profile/:tab?"]);
  });

  it("reports a lazy route and an export it cannot follow, and marks those traversals incomplete", async () => {
    const read = await facts();
    const pages = routePagesV1(read).pages;
    const reports = routePageSourceV1(read, page(pages, "/reports"));
    expect(reports.complete).toBe(false);
    expect(reports.unresolved).toEqual([
      {
        reason: "dynamic-import",
        specifier: "./reports",
        target: "src/reports.tsx",
        at: page(pages, "/reports").route,
        module: { path: "src/app.tsx", sourceHash: page(pages, "/reports").route.sourceHash },
      },
    ]);
    // The layout is still supplied; the page body is what a caller widens for.
    expect(labels(reports)).toContain("src/app.tsx <AppNav>");
    expect(labels(reports)).not.toContain("src/reports.tsx <p>");

    // A component reached as a value through a re-export: the roster follows tags through it, the import facts do not.
    const settings = routePageSourceV1(read, page(pages, "/settings"));
    expect(settings.complete).toBe(false);
    expect(settings.unresolved).toMatchObject([
      {
        reason: "unresolved-export",
        specifier: "./widgets/index",
        name: "Chart",
        target: "src/widgets/index.ts",
        module: { path: "src/settings.tsx" },
      },
    ]);
    expect(labels(settings)).toEqual(
      expect.arrayContaining([
        "src/settings.tsx PANELS",
        "src/settings.tsx <Dynamic>",
        "src/toggle.tsx <input>",
      ]),
    );
  });

  const app = (...lines: string[]) => ({
    path: "src/app.tsx",
    source: ['import { createRouter } from "@solidjs/router";', ...lines].join("\n"),
  });
  const match = (table: RoutePageTableV1, url: string) => {
    const found = matchRoutePageV1(table, url);
    return found.kind === "matched"
      ? ["matched", found.page.fullPath, found.params]
      : found.kind === "incomplete"
        ? [
            "incomplete",
            found.page?.fullPath ?? null,
            found.gaps.map((gap) => gap.reason),
            found.filtered.map((ref) => ref.fullPath),
          ]
        : ["unmatched"];
  };

  it("follows route objects and children named by local and imported constants", async () => {
    const read = await derive([
      app(
        'import { Home, Users } from "./pages";',
        'import { admin } from "./admin-routes";',
        'const userRoutes = [{ path: "users/:id", component: Users }];',
        'const home = { path: "/", component: Home };',
        'export const Router = createRouter({ routes: [home, admin, { path: "/team", children: userRoutes }] });',
      ),
      {
        path: "src/admin-routes.ts",
        source:
          'import { Admin } from "./pages";\nexport const admin = { path: "/admin", component: Admin };',
      },
      {
        path: "src/pages.tsx",
        source: [
          "export function Home() { return <p>home</p>; }",
          "export function Admin() { return <h1>admin</h1>; }",
          "export function Users() { return <ul />; }",
        ].join("\n"),
      },
    ]);
    const table = routePagesV1(read);
    expect(table.gaps).toEqual([]);
    expect(table.pages.map((row) => [row.fullPath, row.component?.name])).toEqual([
      ["/", "Home"],
      ["/admin", "Admin"],
      ["/team/users/:id", "Users"],
    ]);
    expect(match(table, "/team/users/7")).toEqual(["matched", "/team/users/:id", { id: "7" }]);
    const admin = routePageSourceV1(read, page(table.pages, "/admin"));
    expect(admin.page.chain[0]!.coverage.path).toBe("src/admin-routes.ts");
    expect([admin.complete, labels(admin)]).toEqual([
      true,
      ["src/app.tsx /admin", "src/pages.tsx Admin", "src/pages.tsx <h1>"],
    ]);
  });

  it("leaves URLs under lazy children, filtered rows and path aliases incomplete", async () => {
    // The reviewer's lazy sub-table: the lazily loaded table is not a top-level table, and its parent is no page.
    const lazy = routePagesV1(
      await derive([
        app(
          'import { Home, NotFound } from "./home";',
          'export const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/admin", children: () => import("./admin") }, { path: "*all", component: NotFound }] });',
        ),
        {
          path: "src/home.tsx",
          source:
            "export function Home() { return <div>home</div>; }\nexport function NotFound() { return <div>404</div>; }",
        },
        {
          path: "src/admin.tsx",
          source: [
            'import { defineRoutes } from "@solidjs/router";',
            "function Users() { return <div>users</div>; }",
            'export const routes = defineRoutes([{ path: "/users", component: Users }]);',
          ].join("\n"),
        },
      ]),
    );
    expect(lazy.pages.map((row) => row.fullPath)).toEqual(["/", "/*all"]);
    expect(lazy.gaps).toMatchObject([
      { reason: "children", table: "src/app.tsx", parent: { fullPath: "/admin" } },
    ]);
    expect(match(lazy, "/")).toEqual(["matched", "/", {}]);
    expect(match(lazy, "/admin/users")).toEqual(["incomplete", "/*all", ["children"], []]);
    expect(match(lazy, "/users")).toEqual(["matched", "/*all", { all: "users" }]);
    // A splat decodes each segment: an encoded `/` is not a separator but still reads as `/`.
    expect(match(lazy, "/a%20b/c%2Fd")).toEqual(["matched", "/*all", { all: "a b/c/d" }]);

    const filtered = routePagesV1(
      await derive([
        app(
          'import { Home, NotFound } from "./home";',
          'export const Router = createRouter({ routes: [{ path: "/:lang", component: Home, matchFilters: { lang: ["en", "fr"] } }, { path: "*rest", component: NotFound }] });',
        ),
        {
          path: "src/home.tsx",
          source:
            "export function Home() { return <div>home</div>; }\nexport function NotFound() { return <div>404</div>; }",
        },
      ]),
    );
    expect(match(filtered, "/de")).toEqual(["incomplete", "/:lang", [], ["/:lang"]]);
    expect(match(filtered, "/de/x")).toEqual(["matched", "/*rest", { rest: "de/x" }]);

    const alias = routePagesV1(
      await derive([
        app(
          'import { Home, Login } from "./home";',
          'export const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: ["/login", "/signin"], component: Login }] });',
        ),
        {
          path: "src/home.tsx",
          source:
            "export function Home() { return <div>home</div>; }\nexport function Login() { return <form />; }",
        },
      ]),
    );
    expect(alias.pages.map((row) => row.fullPath)).toEqual(["/"]);
    expect(match(alias, "/signin")).toEqual(["incomplete", null, ["path"], []]);
    expect(match(alias, "/")).toEqual(["incomplete", "/", ["path"], []]);
  });

  it("reads file pages as the page tree: layouts nest pages, groups add no segment, matchFilters filters", async () => {
    const sources = FILE_ROUTE_SOURCES;
    const read = await derive(sources, await fileRoutePagesOf(sources));
    const table = routePagesV1(read);
    expect(
      table.pages
        .map((row) => [
          row.fullPath,
          row.component?.name ?? null,
          row.chain.map((link) => link.address.path.slice("src/routes/".length)),
        ])
        .sort(([left], [right]) => (String(left) < String(right) ? -1 : 1)),
    ).toEqual([
      ["/", "Home", ["index.tsx"]],
      ["/about", "About", ["about.tsx"]],
      ["/cart", "Cart", ["(shop).tsx", "(shop)/cart.tsx"]],
      ["/people", "Everyone", ["people.tsx", "people/index.tsx"]],
      ["/people/:id", "Profile", ["people.tsx", "people/[id].tsx", "people/[id]/index.tsx"]],
      ["/people/:id/edit", "Edit", ["people.tsx", "people/[id].tsx", "people/[id]/edit.tsx"]],
    ]);
    expect(match(table, "/people")).toEqual(["matched", "/people", {}]);
    expect(match(table, "/cart")).toEqual(["matched", "/cart", {}]);
    expect(match(table, "/about")).toEqual(["matched", "/about", {}]);
    // The `[id]` layout's matchFilters can refuse the URL: the match is not claimed complete.
    expect(match(table, "/people/3/edit")).toEqual([
      "incomplete",
      "/people/:id/edit",
      [],
      ["/people/:id"],
    ]);
    expect(match(table, "/missing")).toEqual(["unmatched"]);
  });

  it("serves an observation's file pages as route facts and route candidates, and none without them", async () => {
    const sources = FILE_ROUTE_SOURCES;
    const facts = targetSourceFactsV1(
      await fixtureSnapshotV1(sources, {
        routing: { directory: "src/routes", pages: "files" },
        filePages: await fileRoutePagesOf(sources),
      }),
    )!;
    expect(
      routePagesV1(facts)
        .pages.map((row) => row.fullPath)
        .sort(),
    ).toEqual(["/", "/about", "/cart", "/people", "/people/:id", "/people/:id/edit"]);
    const routes = sourceCandidatesV1(facts, "route");
    expect(routes.map((route) => [route.label, route.module.path]).sort()).toEqual(
      expect.arrayContaining([
        ["/about", "src/routes/about.tsx"],
        ["/cart", "src/routes/(shop)/cart.tsx"],
        ["/people/:id/edit", "src/routes/people/[id]/edit.tsx"],
      ]),
    );
    expect(routes.length).toBeGreaterThanOrEqual(6);
    // The Router in `src/router.ts` has no route table of its own: without file pages the facts hold no route.
    expect(targetSourceFactsV1(await fixtureSnapshotV1(sources))!.routes).toEqual([]);
  });

  it("reaches components registered at module load, through side-effect imports, and destructuring defaults", async () => {
    const read = await derive([
      app(
        'import { Home } from "./home";',
        'export const Router = createRouter({ routes: [{ path: "/", component: Home }] });',
      ),
      {
        path: "src/home.tsx",
        source: [
          'import "./plugins";',
          'import { Dynamic } from "@solidjs/web";',
          'import { REG } from "./registry";',
          'import { Card } from "./card";',
          'export function Home() { return <main><Dynamic component={REG.get("x")} /><Dynamic component={REG.get("y")} /><Card cfg={{}} /></main>; }',
        ].join("\n"),
      },
      {
        path: "src/registry.ts",
        source: [
          'import { Hidden } from "./hidden";',
          'import { Registered } from "./registered";',
          "export const REG = new Map<string, unknown>();",
          'REG.set("x", Hidden);',
          'function register(component: unknown) { REG.set("z", component); return component; }',
          "export const handle = register(Registered);",
        ].join("\n"),
      },
      {
        path: "src/registered.tsx",
        source: "export function Registered() { return <em>registered</em>; }",
      },
      {
        path: "src/plugins.ts",
        source:
          'import { REG } from "./registry";\nimport { Extra } from "./extra";\nREG.set("y", Extra);',
      },
      {
        path: "src/card.tsx",
        source: [
          'import { Fallback } from "./fallback";',
          "export function Card(props: { cfg: { icon?: () => unknown } }) { const { icon: Icon = Fallback } = props.cfg; return <div><Icon /></div>; }",
        ].join("\n"),
      },
      {
        path: "src/hidden.tsx",
        source: "export function Hidden() { return <aside>hidden</aside>; }",
      },
      { path: "src/extra.tsx", source: "export function Extra() { return <nav>extra</nav>; }" },
      {
        path: "src/fallback.tsx",
        source: "export function Fallback() { return <b>fallback</b>; }",
      },
    ]);
    const home = routePageSourceV1(read, routePagesV1(read).pages[0]!);
    expect(home.complete).toBe(true);
    expect(labels(home)).toEqual(
      expect.arrayContaining([
        "src/hidden.tsx <aside>",
        "src/extra.tsx <nav>",
        "src/fallback.tsx <b>",
        // A module-level `const` initializer runs at load.
        "src/registered.tsx <em>",
      ]),
    );
  });
});

describe("declaration candidates as value-edit targets", () => {
  const sources = [
    {
      path: "src/app.tsx",
      source: [
        'import { createSignal as signal } from "solid-js";',
        "export const PAGE_SIZE = 20;",
        "const rows = [1, 2];",
        "function createSignal(value: number) { return [() => value]; }",
        "export default function App() {",
        "  const [count] = signal(0);",
        "  const [local] = createSignal(1);",
        "  return <p>{count()}{local()}{PAGE_SIZE}{rows.length}</p>;",
        "}",
      ].join("\n"),
    },
  ];
  it("reads each declaration candidate through the NF node its roster row names", async () => {
    const snapshot = await fixtureSnapshotV1(sources);
    const { norm } = snapshot;
    const facts = targetSourceFactsV1(snapshot)!;
    const renderScope = sourceRenderScopesV1({
      files: norm.files,
      entry: { path: "src/app.tsx", name: "App" },
      catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
    });
    const read = sourceCandidatesV1(facts, "declaration").map((candidate) => {
      if ("kind" in candidate.address) throw new Error("a declaration has a structural address");
      // The catalog port's mapping: the roster row's content id and occurrence path name the NF node.
      const row = resolveAuthoredSiteAddress(facts.roster, candidate.address, "declaration");
      const declaration = {
        kind: "node" as const,
        path: candidate.module.path,
        id: row.contentId,
        occurrence: row.occurrencePath.map((step) => step.index),
      };
      const value = sourceDeclarationFactsV1({
        files: norm.files,
        declaration,
        owned: [],
        writable: () => true,
        executor: "esm",
        renderScope,
      });
      return [
        candidate.label,
        value?.form ?? null,
        value?.value ?? null,
        value?.scope.kind ?? null,
      ];
    });
    expect(read).toEqual([
      ["PAGE_SIZE", "const", { kind: "number", value: 20 }, "module"],
      ["rows", null, null, null],
      ["createSignal", null, null, null],
      ["count", "signal", { kind: "number", value: 0 }, "component"],
      // A local function named createSignal makes no signal.
      ["local", null, null, null],
    ]);
  });
});
