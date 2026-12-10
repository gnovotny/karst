// @vitest-environment jsdom
/**
 * Route param templates at run time: RouteParam and RecordPage
 * render their content only while the route supplies the parameter, and a KST_ROUTE_PARAM_MISSING alert in its
 * place otherwise, including outside a Router. `hole` stands in for the fill. With several pages of
 * one collection, links pick the one nearest the current location.
 */
import type { JSX } from "@solidjs/web";
import { flush } from "solid-js";
import { createRouter, defineRoutes, memoryHistory } from "@solidjs/router";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { installCatalogDomShims, mount, tick } from "./solid-harness";

const holes = vi.hoisted(() => ({ values: {} as Record<string, unknown>, keys: 0 }));
vi.mock("karst/templates", () => ({
  hole: (name: string) => holes.values[name],
  instanceKey: () => `RecordPage i:${holes.keys++};`,
}));
// RecordPage with slugField reads the records whose field's slug is the URL's value.
const db = vi.hoisted(() => ({
  rows: [] as { id: string; title: string }[],
  reads: [] as unknown[],
}));
vi.mock("karst/db", () => ({
  find: async (request: unknown) => {
    db.reads.push(request);
    return db.rows;
  },
}));
// The page's slug read, as the page calls it: the ids it resolves are the record the page binds.
const live = vi.hoisted(() => ({ queries: [] as ((value: string) => Promise<string[]>)[] }));
vi.mock("karst/reactive-data", () => ({
  withLiveRefresh: (read: (value: string) => Promise<string[]>) => {
    live.queries.push(read);
    return read;
  },
}));

const { RouteParam } = await import("../src/templates/route-param");
const { RecordPage } = await import("../src/templates/record-page");
const { listHref, recordHref } = await import("../src/solid/record-routes");

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  publishListRoutes(undefined);
  publishRoutes("current", undefined);
});

/** Publishes the realm's routes as a live revision does (`karst.record-routes.v1`); a string is one page. */
function publishRoutes(
  side: "current" | "lists",
  routes: ReadonlyMap<string, string | readonly string[]> | undefined,
): void {
  const realm = globalThis as Record<PropertyKey, unknown>;
  const key = Symbol.for("karst.record-routes.v1");
  realm[key] ??= {
    revision: 1,
    current: undefined,
    lists: undefined,
    listeners: new Set<() => void>(),
  };
  const registry = realm[key] as Record<
    "current" | "lists",
    ReadonlyMap<string, readonly string[]> | undefined
  > & { listeners: Set<() => void> };
  registry[side] =
    routes === undefined
      ? undefined
      : new Map(
          [...routes].map(([collection, paths]) => [
            collection,
            typeof paths === "string" ? [paths] : paths,
          ]),
        );
  for (const listener of [...registry.listeners]) listener();
}
const publishListRoutes = (lists: ReadonlyMap<string, string | readonly string[]> | undefined) =>
  publishRoutes("lists", lists);

async function render(fn: () => JSX.Element): Promise<HTMLElement> {
  const m = mount(fn);
  mounted.push(m);
  for (let i = 0; i < 3; i += 1) {
    flush();
    await tick();
  }
  return m.host;
}

/** The page at `url` under a Router whose one route is `path`. */
function routed(path: string, url: string, component: () => JSX.Element): () => JSX.Element {
  const Router = createRouter({
    routes: defineRoutes([{ path, component }]),
    history: memoryHistory(url),
  });
  return () => <Router />;
}

describe("RouteParam", () => {
  test("renders its content while the route supplies the param", async () => {
    holes.values = { name: "projectId", content: "project content" };
    const host = await render(
      routed("/projects/:projectId/tasks", "/projects/7/tasks", RouteParam),
    );
    expect(host.textContent).toContain("project content");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  test("a param the route lacks renders the KST_ROUTE_PARAM_MISSING alert, not the content", async () => {
    holes.values = { name: "projectId", content: "project content" };
    const host = await render(routed("/projects/:id/tasks", "/projects/7/tasks", RouteParam));
    expect(host.textContent).not.toContain("project content");
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(
      /^KST_ROUTE_PARAM_MISSING: .*projectId/u,
    );
  });

  test("outside a Router it renders the alert", async () => {
    holes.values = { name: "id", content: "project content" };
    const host = await render(() => <RouteParam />);
    expect(host.textContent).not.toContain("project content");
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(
      /^KST_ROUTE_PARAM_MISSING: .*\bid\b/u,
    );
  });
});

describe("RecordPage", () => {
  // Its list link is RecordDetail's head, through the listPath binding; listHref's choice is
  // covered under "nearest page of a collection".
  test("shows the detail at /x/:id in a 5xl container, and the KST_ROUTE_PARAM_MISSING alert on a path without :id", async () => {
    holes.values = { collection: "projects", detail: "record detail" };
    publishListRoutes(new Map([["projects", "/all-projects"]]));
    const page = await render(routed("/cook/:id", "/cook/7", RecordPage));
    expect(page.textContent).toContain("record detail");
    expect(page.querySelector('[role="alert"]')).toBeNull();
    expect(page.querySelector("main")!.className).toContain("mx-auto");
    expect(page.querySelector("main")!.className).toContain("max-w-5xl");
    const drifted = await render(routed("/projects/:projectId", "/projects/7", RecordPage));
    expect(drifted.textContent).not.toContain("record detail");
    expect(drifted.querySelector('[role="alert"]')?.textContent).toMatch(
      /^KST_ROUTE_PARAM_MISSING: /u,
    );
  });
});

describe("RecordPage with slugField", () => {
  test("at /recipes/:title it reads each record's id and title, binds the one whose title has the URL's slug, alerts when two share it, and alerts on a path without :title", async () => {
    db.rows = [
      { id: "r1", title: "Banana bread" },
      { id: "r2", title: "Pie" },
      { id: "r3", title: "pie!" },
    ];
    db.reads = [];
    live.queries = [];
    holes.values = { collection: "recipes", slugField: "title", detail: "record detail" };
    const page = await render(routed("/recipes/:title", "/recipes/banana-bread", RecordPage));
    expect(page.textContent).toContain("record detail");
    expect(page.querySelector('[role="alert"]')).toBeNull();
    // One read of every record, only the id and the slug field.
    expect(db.reads).toEqual([
      { collection: "recipes", select: { id: true, title: true }, limit: null },
    ]);
    const read = live.queries[0]!;
    expect(await read("banana-bread")).toEqual(["r1"]);
    expect(await read("pie")).toEqual(["r2", "r3"]);
    expect(await read("banana")).toEqual([]);
    const shared = await render(routed("/recipes/:title", "/recipes/pie", RecordPage));
    expect(shared.querySelector('[role="alert"]')?.textContent).toBe(
      "Several records share this address. Rename one to show it here.",
    );
    const byId = await render(routed("/recipes/:id", "/recipes/r1", RecordPage));
    expect(byId.textContent).not.toContain("record detail");
    expect(byId.querySelector('[role="alert"]')?.textContent).toBe(
      "KST_ROUTE_PARAM_MISSING: This URL has no title parameter. End the route path with /:title.",
    );
  });
});

describe("record links by slug", () => {
  test("a record fills its page's parameter with its value's slug; an id alone fills only :id pages", () => {
    publishRoutes("current", new Map([["recipes", "/recipes/:title"]]));
    expect(recordHref("recipes", { id: "r1", title: "Banana bread" })).toBe(
      "/recipes/banana-bread",
    );
    expect(recordHref("recipes", { id: "r1", title: "Crème brûlée!" })).toBe(
      "/recipes/creme-brulee",
    );
    expect(recordHref("recipes", { id: "r1", title: "Ramen ラーメン" })).toBe(
      `/recipes/${encodeURIComponent("ramen-ラーメン")}`,
    );
    expect(recordHref("recipes", "r1")).toBeUndefined();
    for (const title of ["", "!!", null])
      expect(recordHref("recipes", { id: "r1", title })).toBeUndefined();
    publishRoutes("current", new Map([["recipes", ["/recipes/:title", "/admin/recipes/:id"]]]));
    expect(recordHref("recipes", "r1", "/recipes")).toBe("/admin/recipes/r1");
    expect(recordHref("recipes", { id: "r1", title: "Pie" }, "/recipes")).toBe("/recipes/pie");
    expect(recordHref("recipes", { id: "r1", title: "Pie" }, "/admin/recipes")).toBe(
      "/admin/recipes/r1",
    );
    expect(recordHref("recipes", { id: "r1", title: "Pie" })).toBe("/recipes/pie");
  });
});

describe("nearest page of a collection", () => {
  test("recordHref and listHref pick by shared leading segments; no location or a tie picks the first", () => {
    publishRoutes(
      "current",
      new Map([["issues", ["/issues/:id", "/issues-2/:id", "/admin/issues/:id"]]]),
    );
    publishListRoutes(new Map([["issues", ["/issues", "/issues-2"]]]));
    expect(recordHref("issues", "a b", "/issues-2")).toBe("/issues-2/a%20b");
    expect(recordHref("issues", "x", "/issues-2/other")).toBe("/issues-2/x");
    expect(recordHref("issues", "x", "/admin/issues")).toBe("/admin/issues/x");
    expect(recordHref("issues", "x", "/issues")).toBe("/issues/x");
    expect(recordHref("issues", "x", "/elsewhere")).toBe("/issues/x");
    expect(recordHref("issues", "x")).toBe("/issues/x");
    expect(listHref("issues", "/issues-2/x")).toBe("/issues-2");
    expect(listHref("issues", "/")).toBe("/issues");
    expect(listHref("issues")).toBe("/issues");
    expect(recordHref("tasks", "x", "/issues-2")).toBeUndefined();
  });
});
