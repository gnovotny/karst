import { describe, expect, it } from "vitest";
import { uiRenderHydrationOfPlanV1 } from "../src/server/ui-render";
import {
  bundleUiRenderer,
  compileUiProject,
  renderBuffered,
  type CompiledUiProject,
} from "./ui-render-fixture";

/** A default import binds its target module's default declaration through compile and server render. */
async function rendered(compiled: CompiledUiProject) {
  const renderer = await bundleUiRenderer(compiled);
  const outcome = await renderBuffered(renderer.install(), {
    url: "http://127.0.0.1:4100/",
    hydration: uiRenderHydrationOfPlanV1(compiled.plan),
    read: () => Promise.reject(new Error("no reads")),
  });
  expect(outcome).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
  return outcome.kind === "complete" ? outcome.html : "";
}

describe("default imports in compiled client modules", () => {
  it("a route table renders the entry module's default it imports", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/App.tsx",
        source: 'export default function App() { return <main id="app">Hello app</main>; }\n',
      },
      {
        path: "app/main.tsx",
        source:
          'import { createRouter } from "@solidjs/router";\nimport App from "./App";\n' +
          'const Router = createRouter({ routes: [{ path: "/", component: App }] });\n' +
          "export default function Root() { return <Router>{(props) => props.children}</Router>; }\n",
      },
    ]);
    expect(compiled.input.revision.entry).toBe("app/main.tsx#Root");
    expect(await rendered(compiled)).toContain("Hello app");
  }, 60_000);

  it("a JSX tag bound by a default import renders the target's default component", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/page.tsx",
        source:
          'import { createSignal } from "solid-js";\n' +
          'export default function Page() { const [n] = createSignal(3); return <p id="page">page {n()}</p>; }\n',
      },
      {
        path: "app/main.tsx",
        source:
          'import Shown from "./page";\nexport default function App() { return <main><Shown /></main>; }\n',
      },
    ]);
    expect(await rendered(compiled)).toContain('id="page">page <!--$-->3');
  }, 60_000);
});
