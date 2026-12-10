import { afterAll, describe, expect, test } from "vitest";
import {
  normalizeProjectModules,
  printModule,
  printProject,
  sourceUseRowsV1,
} from "@karst/nf-transform";
import { solidCatalogFamilyExamples } from "../../catalog/src/solid-roster/guidance-examples";
import { installedCheckerVerdicts } from "../../ts-checker/test/installed-checker-fixture";
import { deriveProject } from "../src/project-derive";
import { admittedNativeClientInput } from "../src/project-delivery-builders";
import { SolidCatalogSurface } from "../src/solid-catalog-surface";
import { stageBManagedSupport, stageBOriginalApp } from "./fixtures/solid-compiler-stage-b";
import { D13_OUTER_SOURCE, handlerAuthoringSources } from "./fixtures/solid-handler-authoring";
import { retainedCompiledCallableNodesOf } from "./retained-closure-test-support.js";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const catalog = SolidCatalogSurface.open();
const catalogOptions = {
  authorImportableMembership: new Map([
    [catalog.packageSpecifier, new Set([...catalog.componentNames, ...catalog.utilityNames])],
  ]),
  solidCatalogMembership: {
    packageSpecifier: catalog.packageSpecifier,
    componentNames: [...catalog.componentNames],
  },
};
const artifactPins = { programId: "stage-b-program", activationId: "stage-b-activation" };
const routeApp = stageBOriginalApp.replace("import { query }", "import { defineRoutes, query }");
/** The archived app as a route body of a `createRouter` table its default export renders. */
const tableApp = stageBOriginalApp
  .replace("import { query }", "import { createRouter, query }")
  .replace("export default function App", "export function App");
const indexedQuerySource = routeApp.replace("tasks(location.search)", "tasks(location.search)[0]");
const groupedOptionalQuerySource = routeApp.replace(
  "tasks(location.search)",
  "(tasks(location.search)[0])?.title",
);
const exactUngroupedQuerySource = routeApp.replace(
  "tasks(location.search)",
  "tasks(location.search)[0]?.title",
);
interface OpeningCase {
  readonly id: string;
  readonly source: string;
  readonly projectSources?: ReturnType<typeof handlerAuthoringSources>;
  readonly managed?: boolean;
  readonly entry?: string;
}

interface OccurrenceNode {
  readonly kind: string;
  readonly children: readonly OccurrenceNode[];
}

function occurrenceNodeKind(root: OccurrenceNode, occurrencePath: string): string {
  const parts =
    occurrencePath === "root" ? [] : occurrencePath.slice("root.".length).split(".").map(Number);
  let node = root;
  for (const index of parts) node = node.children[index]!;
  return node.kind;
}

// The cases below assert derivation and client projection.
// Native and installed browser tests own the corresponding runtime observations.
// Current catalog sources are the unchanged d4ba01c1a examples.
const cases: readonly OpeningCase[] = [
  ...(["d11", "d12", "d13", "d15", "object-event"] as const).map((variant) => ({
    id: `full-project handler authoring variant ${variant} admits`,
    source: "",
    projectSources: handlerAuthoringSources(variant),
    managed: true,
    entry: "src/App.tsx#Main",
  })),
  {
    id: "live submission outer read retains ordinary component scope",
    source: D13_OUTER_SOURCE,
  },
  {
    id: "two-parameter ordinary component-local helper admits",
    source: [
      "export function App(props: {}) {",
      '  function change(id: string, deleting: boolean) { return deleting ? "" : id; }',
      '  return <main>{change("x", false)}</main>;',
      "}",
    ].join("\n"),
  },
  {
    id: "Errored callback fallback retains error/reset scope",
    source: [
      'import { Errored } from "solid-js";',
      "export function App(props: {}) {",
      "  return (",
      "    <Errored fallback={(error, reset) => (",
      "      <section>",
      "        <p>{JSON.stringify(error())}</p>",
      "        <button onClick={reset}>Retry</button>",
      "      </section>",
      "    )}>",
      "      <main>ready</main>",
      "    </Errored>",
      "  );",
      "}",
    ].join("\n"),
  },
  {
    id: "Errored fallback retains an enclosing For item binding",
    source: [
      'import { Errored, For } from "solid-js";',
      "export function App(props: { rows: string[] }) {",
      "  return (",
      "    <For each={props.rows}>{(row) => (",
      "      <Errored fallback={(error, reset) => (",
      "        <button onClick={reset}>{row}</button>",
      "      )}>",
      "        <main>{row}</main>",
      "      </Errored>",
      "    )}</For>",
      "  );",
      "}",
    ].join("\n"),
  },
  {
    id: "retained Errored fallback preserves a nested For template binding",
    source: [
      'import { Errored, For } from "solid-js";',
      "export function App(props: { rows: string[] }) {",
      "  return (",
      "    <Errored fallback={(error, reset) => (",
      "      <For each={props.rows}>{(row) => (",
      "        <button onClick={reset}>{row}</button>",
      "      )}</For>",
      "    )}>",
      "      <main>ready</main>",
      "    </Errored>",
      "  );",
      "}",
    ].join("\n"),
  },
  {
    id: "Errored fallback admits a named local callback",
    source: [
      'import { Errored } from "solid-js";',
      "export function App(props: {}) {",
      "  function renderError(error, reset) {",
      "    return <button onClick={reset}>{JSON.stringify(error())}</button>;",
      "  }",
      "  return <Errored fallback={renderError}><main>ready</main></Errored>;",
      "}",
    ].join("\n"),
  },
  {
    id: "direct archived const memo admit",
    source: stageBOriginalApp,
    managed: true,
    entry: "stage-b-project#native-router-root",
  },
  {
    id: "default mutable memo control admits",
    source: stageBOriginalApp.replace(
      "const rows = createMemo",
      "let rows: () => readonly { id: string; title: string }[] = () => [];\n  rows = createMemo",
    ),
    managed: true,
    entry: "stage-b-project#native-router-root",
  },
  {
    id: "indexed query result through memo admits",
    source: indexedQuerySource,
    managed: true,
    entry: "stage-b-project#native-router-root",
  },
  {
    id: "grouped optional query result through memo admits",
    source: groupedOptionalQuerySource,
    managed: true,
    entry: "stage-b-project#native-router-root",
  },
  {
    id: "exact ungrouped optional query result through memo admits",
    source: exactUngroupedQuerySource,
    managed: true,
    entry: "stage-b-project#native-router-root",
  },
  {
    id: "inline route wrapper admits with exact route ownership",
    source:
      tableApp +
      '\nconst Router = createRouter({ routes: [{path:"/",component:()=> <App/>}] }); export default function Main() { return <Router>{(props) => props.children}</Router>; }\n',
    managed: true,
    entry: "src/App.tsx#Main",
  },
  {
    id: "named route wrapper retains rendered query ownership",
    source:
      tableApp +
      '\nexport function Wrapped() { return <App/>; }\nconst Router = createRouter({ routes: [{path:"/",component:Wrapped}] }); export default function Main() { return <Router>{(props) => props.children}</Router>; }\n',
    managed: true,
    entry: "src/App.tsx#Main",
  },
  {
    id: "direct route retains initialized const memo cells",
    source:
      tableApp +
      '\nconst Router = createRouter({ routes: [{path:"/",component:App}] }); export default function Main() { return <Router>{(props) => props.children}</Router>; }\n',
    managed: true,
    entry: "src/App.tsx#Main",
  },
  ...(["combobox", "select", "pagination"] as const).map((family, index) => ({
    id: `K${index + 3} ${family} admits library callback data`,
    source: solidCatalogFamilyExamples[`family/${family}`]!,
  })),
  { id: "K Alert control admits", source: solidCatalogFamilyExamples["family/alert"]! },
];

describe("opening source-use provenance", () => {
  test.each([
    { result: "read()", calls: ["read()"], occurrenceKinds: ["Call"] },
    { result: "read()[0]", calls: ["read()"], occurrenceKinds: ["Call"] },
    { result: "read()[0]?.title", calls: ["read()"], occurrenceKinds: ["ChainCall"] },
    { result: "(read()[0])?.title", calls: ["read()"], occurrenceKinds: ["Call"] },
  ])("$result", async ({ result, calls, occurrenceKinds }) => {
    const source = `export function view() { return ${result}; }\nexport function read() { return []; }\n`;
    const project = await normalizeProjectModules([{ path: "app/main.ts", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const file = project.files[0]!;
    const callRows = (sourceUseRowsV1(file) ?? []).filter((row) => row.role === "call");
    expect(callRows.map((row) => source.slice(row.start, row.end))).toEqual(calls);
    expect(callRows.map((row) => occurrenceNodeKind(file.nf, row.occurrencePath))).toEqual(
      occurrenceKinds,
    );
  });
});

describe("retained callback identity", () => {
  test("a nested For parameter does not retain a shadowed component-local declaration", async () => {
    const source = [
      'import { Errored, For } from "solid-js";',
      "export function App(props: { fallbacks: Array<(error: () => unknown, reset: () => void) => unknown> }) {",
      '  function renderError(error, reset) { return "outer"; }',
      "  return <For each={props.fallbacks}>{(renderError) => (",
      "    <Errored fallback={renderError}><main>ready</main></Errored>",
      "  )}</For>;",
      "}",
      "",
    ].join("\n");
    const project = await deriveProject([{ path: "src/App.tsx", source }], {
      routing: undefined,
      ...catalogOptions,
    });
    const retainedNames = [...retainedCompiledCallableNodesOf(project.files[0]!.module)]
      .filter((node) => node.kind === "FuncDecl")
      .map((node) => node.atoms[0]);
    expect(retainedNames).not.toContain("renderError");
  });
});

describe("Stage B source derivation and client projection census", () => {
  test.each(cases)(
    "$id",
    async (item) => {
      const sources = item.projectSources ?? [
        { path: "src/App.tsx", source: item.source },
        ...(item.managed ? stageBManagedSupport : []),
      ];
      const project = await deriveProject(sources, {
        routing: undefined,
        artifactPins,
        ...catalogOptions,
      });
      if (!item.managed) return;
      // Preserve the compiler-owned projection assertions independently of host admission.
      const projected = await admittedNativeClientInput({
        project: {
          files: project.files.map((file) => ({
            path: file.path,
            nf: file.module.nf,
            imports: file.imports,
          })),
          autofixCount: project.autofixCount,
          rewrites: Object.freeze([]),
          classDegrades: [],
        },
        projectId: "stage-b-project",
        preferredModule: "src/App.tsx",
        admittedServerReferences: project.nativeServerReferences,
        nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
        nativeRouterActions: project.nativeRouterActions,
        admittedEntityNames: ["task"],
      });
      expect(projected.revision.entry).toBe(item.entry);
    },
    60_000,
  );
});

const S2_EXACT = `import { createSignal } from "solid-js";
export function App(props: { subscribe: (read: () => string) => () => void; raw: { text: string } }) {
  const [draft, setDraft] = createSignal("");
  function expose() { return draft; }
  props.subscribe(expose());
  return <div>{draft()}</div>;
}
`;

const S2_RETURNED_GETTER_ALIAS = `import { createSignal } from "solid-js";
export function GetterCell(props: { cell: string; initial: string }) {
  const [draft, setDraft] = createSignal("alpha");
  function expose() { return draft; }
  const exposed = expose();
  const same = expose() === draft && exposed === draft ? "same" : "wrapper";
  function subscribe(read: () => string) {
    return () => undefined;
  }
  subscribe(expose());
  function update() {
    setDraft(props.initial + "-later");
  }
  function dispose() {
    const unsubscribe = subscribe(expose());
    unsubscribe();
  }
  return (
    <section id={props.cell}>
      <span data-part="identity">{same}</span>
      <span data-part="value">{exposed()}</span>
      <button data-part="update" onClick={update}>update</button>
      <button data-part="dispose" onClick={dispose}>dispose</button>
    </section>
  );
}
export default function App() {
  return (
    <main id="s2-getter-return">
      <GetterCell cell="cell-a" initial="alpha" />
      <GetterCell cell="cell-b" initial="beta" />
    </main>
  );
}
`;

const S2_INIT_OTHER_UNSUBSCRIBE = `import { createSignal } from "solid-js";
export function GetterCell() {
  const [draft, setDraft] = createSignal("alpha");
  function expose() { return draft; }
  function subscribe(read: () => string) {
    return () => undefined;
  }
  const unsubscribe = subscribe(expose());
  function dispose() {
    unsubscribe();
  }
  const exposed = expose();
  return <button onClick={dispose}>{exposed()}</button>;
}
`;

const installedChecker = installedCheckerVerdicts();
afterAll(() => installedChecker.close());

describe("local getter return admission", () => {
  test("exact retained source admits, prints the getter return, and typechecks through installed Solid", async () => {
    const deriving = deriveProject([{ path: "src/App.tsx", source: S2_EXACT }], {
      routing: undefined,
      artifactPins,
      ...catalogOptions,
    });
    await expect(deriving).resolves.toBeTruthy();
    const project = await deriving;
    expect(project.files[0]!.module.componentNodes.has("App")).toBe(true);
    const printed = printProject({
      files: project.files.map((file) => ({
        path: file.path,
        nf: file.module.nf,
        imports: file.imports,
      })),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    })[0]!.text;
    expect(printed).toContain('import { createSignal } from "solid-js";');
    expect(printed).toContain("function expose()");
    expect(printed).toContain("return draft;");
    expect(printed).toContain("props.subscribe(expose())");
    expect(printed).not.toContain("props.subscribe(expose()())");
    expect(printed).not.toContain("return draft();");

    for (const source of [S2_EXACT, printed]) {
      const verdict = await installedChecker.verdict({
        files: { "src/App.tsx": source },
        componentTargets: [],
      });
      expect(verdict.ok, JSON.stringify(verdict.diagnostics)).toBe(true);
      expect(verdict.diagnostics.map((row) => row.code)).not.toContain(
        "KST_UNSUPPORTED_SOURCE_FORM",
      );
    }
  }, 120_000);
});

describe("returned-getter local alias admission", () => {
  test("the exact local alias admits through derive and client projection", async () => {
    const project = await deriveProject(
      [{ path: "src/App.tsx", source: S2_RETURNED_GETTER_ALIAS }],
      { routing: undefined, artifactPins, ...catalogOptions },
    );
    const module = project.files[0]!.module;
    expect(module.componentNodes.has("GetterCell")).toBe(true);
    expect(module.componentNodes.has("App")).toBe(true);
    const printed = printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("function expose()");
    expect(printed).toContain("return draft;");
    expect(printed).toContain("const exposed = expose();");
    expect(printed).toContain('expose() === draft && exposed === draft ? "same" : "wrapper"');
    expect(printed).toContain("{exposed()}");
    expect(printed).toContain("{same}");
    expect(printed).toContain("subscribe(expose())");
    expect(printed).not.toContain("return draft();");
    expect(printed).not.toContain("subscribe(expose()())");
    expect(printed).not.toContain("{exposed()()}");

    const client = await admittedNativeClientInput({
      project: {
        files: project.files.map((file) => ({
          path: file.path,
          nf: file.module.nf,
          imports: file.imports,
        })),
        autofixCount: project.autofixCount,
        rewrites: Object.freeze([]),
        classDegrades: [],
      },
      projectId: "s2-getter-alias",
      preferredModule: "src/App.tsx",
      admittedServerReferences: project.nativeServerReferences,
      nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
      nativeRouterActions: project.nativeRouterActions,
      admittedEntityNames: [],
    });
    expect(client.revision.entry).toEqual(expect.any(String));
  });

  test("a component-body call result remains available to its compiled closure", async () => {
    const project = await deriveProject(
      [{ path: "src/App.tsx", source: S2_INIT_OTHER_UNSUBSCRIBE }],
      { routing: undefined, artifactPins, ...catalogOptions },
    );
    const module = project.files[0]!.module;
    expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "const unsubscribe = subscribe(expose());",
    );
    expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "unsubscribe();",
    );

    const client = await admittedNativeClientInput({
      project: {
        files: project.files.map((file) => ({
          path: file.path,
          nf: file.module.nf,
          imports: file.imports,
        })),
        autofixCount: project.autofixCount,
        rewrites: Object.freeze([]),
        classDegrades: [],
      },
      projectId: "s2-call-result",
      preferredModule: "src/App.tsx",
      admittedServerReferences: project.nativeServerReferences,
      nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
      nativeRouterActions: project.nativeRouterActions,
      admittedEntityNames: [],
    });
    expect(client.revision.entry).toEqual(expect.any(String));
  });

  test("prop-initialized createSignal admits as an ordinary native call", async () => {
    const project = await deriveProject(
      [
        {
          path: "src/App.tsx",
          source: S2_RETURNED_GETTER_ALIAS.replace(
            'createSignal("alpha")',
            "createSignal(props.initial)",
          ),
        },
      ],
      { routing: undefined, artifactPins, ...catalogOptions },
    );
    expect(
      printModule(project.files[0]!.module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
    ).toContain("createSignal(props.initial)");
  });
});
