/**
 * The catalog RecordListView on the server, as `catalog-kanban-calendar-ssr.test.ts` renders the
 * board, under a Router given the request's URL and passed `useSearchParams()` as a RecordList
 * passes it: the server render loads with the URL's filters, shows them picked in the filter bar,
 * and filters the table by its `q` search, as the browser's first render does.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { describe, expect, it } from "vitest";

import { nativeUiBackendTransform } from "../src/compile/jsx-backend";
import { solidForkEsbuild } from "./solid-fork-esbuild";

const HERE = fileURLToPath(new URL("../", import.meta.url));
const COMPOSITE = fileURLToPath(new URL("../../catalog/src/solid/composite/", import.meta.url));

const SOURCE = `import { createRouter, useSearchParams } from "@solidjs/router";
import { RecordListView } from ${JSON.stringify(`${COMPOSITE}record-list-view.tsx`)};
const rows = [
  { id: "t1", title: "Fix login", status: "todo", _labels: {} },
  { id: "t2", title: "Write docs", status: "done", _labels: {} },
  { id: "t3", title: "Proofread docs", status: "todo", _labels: {} },
  { id: "t4", title: "Ship it", status: "done", _labels: {} },
];
export const loads = [];
function List() {
  const [searchParams, setSearchParams] = useSearchParams();
  return (
    <RecordListView
      page={(filters) => {
        loads.push(filters);
        const status = filters.and?.[0]?.status?.in;
        return { rows: rows.filter((row) => status === undefined || status.includes(row.status)) };
      }}
      searchParams={searchParams}
      onSearchParamsChange={setSearchParams}
      presentation="table"
      titleKey="title"
      searchPlaceholder="Search tasks"
      filterFields={[{ name: "status", label: "Status", kind: "enum", options: ["todo", "done"] }]}
    />
  );
}
const Router = createRouter({ routes: [{ path: "/tickets", component: List }] });
// Outside a request the Router's url prop is the request's URL.
export function App() {
  return <Router url="https://app.test/tickets?status=done&q=docs" />;
}`;

/** Catalog `.tsx` and Kobalte's `.jsx` through the native server backend, as an app's are. */
const nativeSsr: Plugin = {
  name: "catalog-native-ssr",
  setup(api) {
    api.onLoad(
      { filter: /(\/packages\/catalog\/src\/.*\.tsx|\/node_modules\/.*\.jsx)$/ },
      async (args) => ({
        contents: await nativeUiBackendTransform(
          await readFile(args.path, "utf8"),
          args.path,
          "ssr",
        ),
        loader: "js",
        resolveDir: args.path.replace(/\/[^/]*$/u, ""),
      }),
    );
  },
};

describe("catalog RecordListView on the server", () => {
  it("loads, shows and searches by the URL's query", async () => {
    const fork = solidForkEsbuild("server");
    const built = await build({
      stdin: {
        contents: `${await nativeUiBackendTransform(SOURCE, "fixture.tsx", "ssr")}
import { renderToString } from "@solidjs/web";
export function run() { return renderToString(() => App(), { renderId: "r" }); }`,
        resolveDir: HERE,
        sourcefile: "fixture.js",
        loader: "js",
      },
      bundle: true,
      write: false,
      logLevel: "silent",
      platform: "node",
      format: "esm",
      target: "node24",
      conditions: ["solid", "node", "import"],
      ...fork,
      plugins: [nativeSsr, ...fork.plugins],
      define: { ...fork.define, __DEV__: "true", __OBSERVE__: "true" },
    });
    const code = new TextDecoder().decode(built.outputFiles[0]!.contents);
    const { run, loads } = (await import(
      `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
    )) as { run(): string; loads: unknown[] };
    const html = run();
    expect(loads).toEqual([{ and: [{ status: { in: ["done"] } }] }]);
    // The bar shows done picked, and the table only the row the search matches.
    expect(html).toMatch(/<button[^>]*data-pressed[^>]*>done<\/button>/u);
    expect(html).toMatch(/<button(?![^>]*data-pressed)[^>]*>todo<\/button>/u);
    expect(html).toContain("Write docs");
    expect(html).not.toContain("Fix login");
    expect(html).not.toContain("Proofread docs");
    expect(html).not.toContain("Ship it");
  });
});
