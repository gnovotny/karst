/**
 * The catalog KanbanBoard and EventCalendar on the server, as `catalog-tabs-ssr.test.ts` renders
 * Tabs: the native SSR backend renders their markup, and nothing they schedule for the browser (a
 * frame, a drag manager's cleanup) runs or throws after the HTML is out.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { describe, expect, it } from "vitest";

import { nativeUiBackendTransform } from "../src/compile/jsx-backend";
import { solidForkEsbuild } from "./solid-fork-esbuild";

const HERE = fileURLToPath(new URL("../", import.meta.url));
const COMPOSITE = fileURLToPath(new URL("../../catalog/src/solid/composite/", import.meta.url));

const SOURCE = `import { KanbanBoard } from ${JSON.stringify(`${COMPOSITE}kanban-board.tsx`)};
import { EventCalendar } from ${JSON.stringify(`${COMPOSITE}event-calendar.tsx`)};
const rows = [{ id: "a", title: "Write brief", status: "todo", at: "2026-11-16T09:00:00Z" }];
export function App() {
  return (
    <>
      <KanbanBoard
        columns={[{ id: "todo", label: "To do" }]}
        data={rows}
        getRowId={(row) => row.id}
        getColumnId={(row) => row.status}
        titleKey="title"
        onMove={() => {}}
      />
      <EventCalendar data={rows} getRowId={(row) => row.id} dateKey="at" titleKey="title" initialDate="2026-11" />
    </>
  );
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

describe("catalog KanbanBoard and EventCalendar on the server", () => {
  it("render their markup and throw nothing during or after the HTML", async () => {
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

    const thrown: unknown[] = [];
    const record = (error: unknown) => thrown.push(error);
    process.on("uncaughtException", record);
    try {
      const { run } = (await import(
        `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
      )) as {
        run(): string;
      };
      const html = run();
      expect(html).toMatch(/data-slot="kanban-board"/u);
      expect(html).toMatch(/data-card="a"/u);
      expect(html).toMatch(/data-slot="event-calendar"/u);
      expect(html).toContain("November 2026");
      // Microtasks, then a macrotask: anything queued on the server has run by now.
      await new Promise((settled) => setTimeout(settled, 20));
    } finally {
      process.off("uncaughtException", record);
    }
    expect(thrown).toEqual([]);
  });
});
