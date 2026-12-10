import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, it } from "vitest";

import { normalizeProjectModules, type NormProject } from "@karst/nf-transform";
import { nativeCallableKeyOf, nativeServerReferenceIdOf } from "@karst/atlas";
import {
  KINDS,
  assemblyMarkerBodyV1,
  assemblyRecordSealV1,
  catalogRecordDigestV1,
  type CatalogRecordV1,
  isServerTierFunction,
  type NormKind,
  type NormNode,
} from "@karst/nf-core";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject } from "../../authoring/src/project-derive";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  CLIENT_AMBIGUOUS_CLIENT_ENTRY_KIND,
  CLIENT_AMBIGUOUS_ENTRY_CODE,
  CLIENT_COMPILE_CODE,
  CLIENT_MISSING_CLIENT_ENTRY_KIND,
  ClientAmbiguousClientEntryError,
  ClientCompileError,
  ClientMissingClientEntryError,
  emitRevision,
  clientInputForRevision,
} from "../src";
import { InlineServerFunction } from "@karst/nf-core/nodes";
import { MODULE_SCOPE_DISPOSITION } from "../src/compile/client-input";
import { clientResolvedProjectExportV1 } from "../src/session-compile";
import { emitRevision as emitRevisionWithAuthority } from "../src/compile/emit-revision";
import { emitRevision as emitRevisionCore } from "../src/compile/emit-revision-core";
import type { EmittedModule } from "../src/compile/contracts";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "./frozen-client-library-fixture";

async function emitWithFrozenLibrary(input: Parameters<typeof emitRevision>[0]) {
  const library = await frozenClientLibraryFixture();
  const ecosystem = await frozenEcosystemModuleFixture();
  const authority = Object.assign(async () => ecosystem, { library });
  return emitRevisionWithAuthority(input, authority);
}

type G2RuntimeObservation = {
  readonly text: string;
  readonly getterCalls: number;
  readonly toJSONCalls: number;
  readonly helperCalls: number;
};

async function executeG2EmittedModule(
  emitted: Awaited<ReturnType<typeof emitWithFrozenLibrary>>,
): Promise<G2RuntimeObservation> {
  const coldSource = new TextDecoder().decode(emitted.cold.bytes);
  const root = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), ".g2-runtime-"));
  const libraryPath = join(root, "library.mjs");
  const modulePath = join(root, "project.mjs");
  const driverPath = join(root, "driver.mjs");

  try {
    writeFileSync(libraryPath, emitted.library.bytes);
    const libraryUrl = pathToFileURL(libraryPath).href;
    writeFileSync(modulePath, coldSource.split(emitted.library.url).join(libraryUrl));
    writeFileSync(
      driverPath,
      `import { JSDOM } from "jsdom";
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://g2.test/",
  pretendToBeVisual: true,
});
for (const name of ["window", "document", "Node", "Element", "HTMLElement", "SVGElement", "Event", "MouseEvent", "CustomEvent", "DocumentFragment", "Text", "Comment", "DOMParser", "MutationObserver", "NodeFilter"]) {
  globalThis[name] = name === "window" ? dom.window : name === "document" ? dom.window.document : dom.window[name];
}
// The browser Router creates a cache-pruning interval at import. Its lifetime
// belongs to this window so window.close() also releases the interval.
globalThis.setInterval = dom.window.setInterval.bind(dom.window);
globalThis.clearInterval = dom.window.clearInterval.bind(dom.window);
const runtimeLibrary = await import(${JSON.stringify(libraryUrl)});
const project = await import(${JSON.stringify(pathToFileURL(modulePath).href)});
const defined = new Map();
project.default({
  _$at: (target) => target,
  _$define: (slot, body) => defined.set(slot, body),
  _$ref: (slot) => slot.endsWith("#<module-scope>") ? () => defined.get(slot) : slot,
  _$sites: () => undefined,
  _$import: () => Promise.reject(new Error("unexpected dynamic import")),
  _$namespace: () => undefined,
  _$origin: (_declarationSlot, _originId, pair) => pair,
});
const app = defined.get("app/main.tsx#App");
if (typeof app !== "function") throw new Error("emitted G2 App was not defined");
const observation = { getterCalls: 0, toJSONCalls: 0, helperCalls: 0 };
let currentTitle = "first";
const row = {
  get title() {
    observation.getterCalls += 1;
    return currentTitle;
  },
  toJSON() {
    observation.toJSONCalls += 1;
    return { title: this.title };
  },
};
let setTitle;
const node = app({
  observation,
  row,
  setTitle(next) { currentTitle = next; },
  ready(setter) { setTitle = setter; },
});
const initial = node.textContent ?? "";
setTitle("second");
await Promise.resolve();
process.stdout.write(JSON.stringify({
  text: initial + "\\n" + (node.textContent ?? ""),
  ...observation,
}));
dom.window.close();
`,
    );
    return JSON.parse(
      execFileSync(process.execPath, [driverPath], {
        encoding: "utf8",
      }),
    ) as G2RuntimeObservation;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Records the test sources name by marker, by digest. */
const RECORDS = new Map<string, CatalogRecordV1>();
const VEHICLE = {
  catalogRecords: (digest: string) => RECORDS.get(digest),
  admitsVehicleSpecifier: () => true,
};
const APP = `export function App(props: {}) { return <div>ok</div>; }`;

async function projectOf(files: ReadonlyArray<{ readonly path: string; readonly source: string }>) {
  const sources = [...files];
  return normalizeProjectModules(sources, VEHICLE);
}

async function canonicalClientInputOf(
  files: ReadonlyArray<{ readonly path: string; readonly source: string }>,
  projectId: string,
) {
  const [project, derived] = await Promise.all([
    projectOf(files),
    deriveProject(files, { routing: undefined, catalogRecords: VEHICLE.catalogRecords }),
  ]);
  return clientInputForRevision({
    routing: undefined,
    project,
    projectId,
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
      derived,
      Object.freeze({
        sessionId: "client-input-test",
        walEpoch: "client-input-test-v1",
        seq: 0,
        projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
    ),
  });
}

function admittedFetch(project: NormProject, transport: "operation" | "query" = "operation") {
  const declarationId = namedServerDeclaration(project, "app/api.tsx", "fetch").id;
  const pins = { programId: "program:todo", activationId: "activation:test" } as const;
  const callableVersion = "fetch.v1";
  const serverReferenceId = nativeServerReferenceIdOf({
    callableId: "app/api.tsx#fetch",
    callableVersion,
    transport,
    ...pins,
  });
  return {
    pins,
    references: [
      {
        serverReferenceId,
        transport,
        callableId: "app/api.tsx#fetch",
        declarationId,
        callableVersion,
        modulePath: "app/api.tsx",
        exportName: "fetch",
      },
    ],
    bindings: [{ modulePath: "app/api.tsx", exportName: "fetch", serverReferenceId }],
    occurrences: [
      {
        declarationId,
        ownerId: serverReferenceId,
        occurrence: declarationId,
        callableId: "app/api.tsx#fetch",
        operationVersion: callableVersion,
      },
    ],
  };
}

function namedServerDeclaration(project: NormProject, path: string, name: string): NormNode {
  const declaration = project.files
    .find((file) => file.path === path)
    ?.nf.children.find(
      (node) =>
        node.atoms[0] === name &&
        (node.kind === "InlineServerCallableDecl" ||
          (node.kind === "FuncDecl" && isServerTierFunction(node))),
    );
  if (declaration === undefined) {
    throw new Error(`missing server declaration ${path}#${name}`);
  }
  return declaration;
}

function hasInlineServerFunction(node: NormNode): boolean {
  return InlineServerFunction.is(node) || node.children.some(hasInlineServerFunction);
}

async function expectInlineServerFunctionRefusedBeforeEmit(
  source: string,
  slot: string,
): Promise<void> {
  const project = await projectOf([{ path: "app/main.tsx", source }]);
  expect(project.files.some((file) => hasInlineServerFunction(file.nf))).toBe(true);
  let emitted: Awaited<ReturnType<typeof emitRevision>> | undefined;
  let caught: unknown;
  try {
    emitted = await emitWithFrozenLibrary(
      clientInputForRevision({ routing: undefined, project, projectId: "todo" }),
    );
  } catch (error) {
    caught = error;
  }
  expect(emitted).toBeUndefined();
  expect(caught).toBeInstanceOf(ClientCompileError);
  expect(caught).toMatchObject({
    code: CLIENT_COMPILE_CODE,
    fault: "system",
    slot,
    phase: "transform",
    repair: {
      id: "report-system-fault",
      params: { slot, phase: "transform" },
    },
  });
}

describe("clientInputForRevision", () => {
  it("preserves H1-H5 native handler parameters and async bodies through emission", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
export function App(props: {}) {
  const [h1, setH1] = createSignal("");
  const [h2, setH2] = createSignal("");
  const [h3, setH3] = createSignal("");
  const [h5, setH5] = createSignal("");
  function editH2(event: { currentTarget: { value: string } }) {
    setH2(event.currentTarget.value);
  }
  async function editH5(event: { currentTarget: { value: string } }) {
    const snapshot = event.currentTarget.value;
    setH5("before");
    try {
      await Promise.resolve();
      setH5(snapshot);
      await Promise.reject(new Error("expected"));
    } catch (error) {
      setH5("caught");
    } finally {
      setH5("finally");
    }
  }
  return <>
    <input onInput={event => setH1(event.currentTarget.value)} />
    <input onInput={editH2} />
    <input onInput={({ currentTarget: { value } }) => setH3(value)} />
    <button onClick={async () => { await Promise.resolve(); }} />
    <input onInput={editH5} />
  </>;
}
`,
      },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "native-handlers",
    });
    const sources = input.declarations.map(({ source }) => source).join("\n");
    expect(sources).toContain("event.currentTarget.value");
    expect(sources).toContain("{ currentTarget: { value } }");
    expect(sources).toContain("async () =>");
    expect(sources).toContain("async function editH5(event:");
    expect(sources).toContain("const snapshot = event.currentTarget.value;");
    expect(sources).toContain("await Promise.resolve();");
    expect(sources).toContain('await Promise.reject(new Error("expected"));');
    expect(sources).not.toContain("String(event)");

    const emitted = await emitWithFrozenLibrary(input);
    const bytes = new TextDecoder().decode(emitted.cold.bytes);
    expect(bytes).toContain("event.currentTarget.value");
    expect(bytes).toContain("const snapshot = event.currentTarget.value");
    expect(bytes).toContain("await Promise.resolve()");
    expect(bytes).toContain('await Promise.reject(new Error("expected"))');
    expect(bytes).toContain('setH5("before")');
    expect(bytes).toContain('setH5("caught")');
    expect(bytes).toContain('setH5("finally")');
    expect(bytes).not.toContain("String(event)");
  }, 30_000);

  it("emits a two-parameter helper inside an Errored fallback callback unchanged", async () => {
    const input = await canonicalClientInputOf(
      [
        {
          path: "app/main.tsx",
          source: `import { Errored } from "solid-js";
export function App(props: { record: (key: string) => void }) {
  function retry(key: string, reset: () => void) {
    props.record(key);
    reset();
  }
  return <Errored fallback={(error, reset) => (
    <section>
      <p>{JSON.stringify(error())}</p>
      <button onClick={() => retry("tasks", reset)}>Retry</button>
    </section>
  )}><main>ready</main></Errored>;
}
`,
        },
      ],
      "errored-retry",
    );
    const source = input.declarations.find((row) => row.def === "app/main.tsx#App")!.source;
    expect(source).toContain("function retry(key: string, reset: () => void)");
    expect(source).toContain('retry("tasks", reset)');
    expect(source).toContain("JSON.stringify(error())");

    const emitted = await emitWithFrozenLibrary(input);
    const bytes = new TextDecoder().decode(emitted.cold.bytes);
    expect(emitted.authoredSiteBindings.length).toBeGreaterThan(0);
    expect(
      emitted.authoredSiteBindings.every((binding) =>
        input.authoredSiteRoster!.rows.some(
          (row) => row.kind === "element" && row.contentId === binding.contentId,
        ),
      ),
    ).toBe(true);
    expect(
      emitted.authoredSiteBindings.every((binding) => !Object.hasOwn(binding, "address")),
    ).toBe(true);
    expect(bytes).toContain("function retry(key, reset)");
    expect(bytes).toContain('retry("tasks", reset)');
    expect(bytes).toContain("JSON.stringify(error())");
  }, 30_000);

  it("refuses a stale same-shaped site content id at the compiler boundary", async () => {
    const input = await canonicalClientInputOf(
      [
        {
          path: "app/main.tsx",
          source:
            "function Child() { return <span />; }\nexport function App() { return <Child />; }",
        },
      ],
      "stale-roster-address",
    );
    const declarations = input.declarations.map((declaration) =>
      Object.freeze({
        ...declaration,
        ...(declaration.authoredSites === undefined
          ? {}
          : {
              authoredSites: Object.freeze(
                declaration.authoredSites.map((site) =>
                  Object.freeze({
                    ...site,
                    contentId: `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
                  }),
                ),
              ),
            }),
      }),
    );

    await expect(emitWithFrozenLibrary(Object.freeze({ ...input, declarations }))).rejects.toThrow(
      /differs from the verified compiler roster/,
    );
    const { authoredSiteRoster: _omitted, ...withoutRoster } = input;
    void _omitted;
    await expect(emitWithFrozenLibrary(Object.freeze(withoutRoster))).rejects.toThrow(
      /require the complete verified compiler roster/,
    );
  });

  it("refuses a same-content authored site from a different declaration", async () => {
    const input = await canonicalClientInputOf(
      [
        {
          path: "app/main.tsx",
          source:
            "function Child() { return <span />; }\n" +
            "function Left() { return <Child />; }\n" +
            "function Right() { return <Child />; }\n" +
            "export function App() { return <Left />; }",
        },
      ],
      "cross-declaration-address",
    );
    const left = input.declarations.find((row) => row.def === "app/main.tsx#Left")!;
    const right = input.declarations.find((row) => row.def === "app/main.tsx#Right")!;
    const leftSite = left.authoredSites!.find((site) => site.head.kind === "component")!;
    const rightSite = right.authoredSites!.find((site) => site.head.kind === "component")!;
    expect(leftSite.contentId).toBe(rightSite.contentId);
    expect(leftSite.head).toEqual(rightSite.head);
    const declarations = input.declarations.map((declaration) =>
      declaration !== left
        ? declaration
        : Object.freeze({
            ...declaration,
            authoredSites: Object.freeze(
              declaration.authoredSites!.map((site) =>
                site !== leftSite ? site : Object.freeze({ ...site, ref: rightSite.ref }),
              ),
            ),
          }),
    );

    await expect(emitWithFrozenLibrary(Object.freeze({ ...input, declarations }))).rejects.toThrow(
      /differs from its compiler declaration owner/,
    );
  });

  it("checks statement content before compiling the selected declaration", async () => {
    const input = await canonicalClientInputOf(
      [
        {
          path: "app/main.tsx",
          source: "export function App() { const value = 1; return <main>{value}</main>; }",
        },
      ],
      "stale-statement-content",
    );
    const declaration = input.declarations.find((row) => row.def === "app/main.tsx#App")!;
    expect(declaration.authoredStatements?.length).toBeGreaterThan(0);
    const declarations = input.declarations.map((row) =>
      row !== declaration
        ? row
        : Object.freeze({
            ...row,
            authoredStatements: declaration.authoredStatements!.map((statement, index) =>
              index === 0
                ? Object.freeze({
                    ...statement,
                    contentId: `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
                  })
                : statement,
            ),
          }),
    );
    await expect(emitWithFrozenLibrary({ ...input, declarations })).rejects.toThrow(
      /authored statement differs from the verified compiler roster/,
    );
  });

  it("preserves and emits W1/W2/W3 nested prop writes", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `export function App(props: { raw: { text: string; deep: { text: string } } }) {
  props.raw.deep.text = "w1";
  props.raw["text"] = "w2";
  const alias = props.raw;
  alias.text = "w3";
  return <div>{props.raw.text}</div>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "prop-writes" });
    const source = input.declarations.find((row) => row.def === "app/main.tsx#App")!.source;
    expect(source).toContain('props.raw.deep.text = "w1";');
    expect(source).toContain('props.raw["text"] = "w2";');
    expect(source).toContain('alias.text = "w3";');

    const emitted = await emitWithFrozenLibrary(input);
    const bytes = new TextDecoder().decode(emitted.cold.bytes);
    expect(bytes).toContain('props.raw.deep.text = "w1"');
    expect(bytes).toContain('props.raw["text"] = "w2"');
    expect(bytes).toContain('alias.text = "w3"');
  }, 30_000);

  it("preserves JSON.stringify of a memo read through input and emission", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `import { createMemo } from "solid-js";
export function App() {
  const rows = createMemo(() => [{ title: "a" }]);
  return <main>{JSON.stringify(rows())}</main>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "g1-json" });
    const source = input.declarations.find((row) => row.def === "app/main.tsx#App")!.source;
    expect(source).toContain("JSON.stringify(rows())");
    expect(source).not.toContain('JSON.stringify([{ title: "a" }])');

    const helperProject = await projectOf([
      {
        path: "app/main.tsx",
        source: `import { createMemo, createSignal } from "solid-js";
function renderRows(value: unknown, observation: { helperCalls: number }) {
  observation.helperCalls += 1;
  return JSON.stringify(value);
}
export function App(props: {
  observation: { getterCalls: number; toJSONCalls: number; helperCalls: number };
  row: unknown;
  setTitle: (next: string) => void;
  ready: (setter: (next: string) => void) => void;
}) {
  const [version, setVersion] = createSignal(0);
  props.ready((next) => {
    props.setTitle(next);
    setVersion(version() + 1);
  });
  const rows = createMemo(() => {
    version();
    return [props.row];
  });
  return <main>{renderRows(rows(), props.observation)}</main>;
}
`,
      },
    ]);
    const helperInput = clientInputForRevision({
      routing: undefined,
      project: helperProject,
      projectId: "g2-json",
    });
    const helperSource = helperInput.declarations.find(
      (row) => row.def === "app/main.tsx#App",
    )!.source;
    expect(helperSource).toContain("renderRows(rows(), props.observation)");

    const emitted = await emitWithFrozenLibrary(input);
    const bytes = new TextDecoder().decode(emitted.cold.bytes);
    expect(bytes).toContain("JSON.stringify");
    expect(bytes).toMatch(/rows\s*\(/);
    expect(bytes).not.toContain('JSON.stringify([{ title: "a" }])');

    const helperEmitted = await emitWithFrozenLibrary(helperInput);
    const helperBytes = new TextDecoder().decode(helperEmitted.cold.bytes);
    expect(helperBytes).toContain("JSON.stringify");
    expect(helperBytes).toContain("renderRows");
    expect(helperBytes).toMatch(/rows\s*\(/);
    expect(helperBytes).not.toContain('JSON.stringify([{ title: "a" }])');

    const expected = {
      text: '[{"title":"first"}]\n[{"title":"second"}]',
      getterCalls: 2,
      toJSONCalls: 2,
      helperCalls: 2,
    };
    expect(await executeG2EmittedModule(helperEmitted)).toEqual(expected);
  }, 30_000);

  it("preserves generic compiled-data TypeAnn and the original child prop reference", async () => {
    const input = await canonicalClientInputOf(
      [
        {
          path: "app/list.tsx",
          source:
            "export function List(props: { rows: AsyncIterable<{ id: string; nested: { title: string } }[]> }) {\n" +
            "  return <div />;\n" +
            "}\n",
        },
        {
          path: "app/main.tsx",
          source:
            'import { List } from "./list";\n' +
            "export function App(props: { rows: AsyncIterable<{ id: string; nested: { title: string } }[]> }) {\n" +
            "  return <List rows={props.rows} />;\n" +
            "}\n",
        },
      ],
      "compiled-data",
    );
    const app = input.declarations.find((row) => row.def === "app/main.tsx#App")!.source;
    const list = input.declarations.find((row) => row.def === "app/list.tsx#List")!.source;
    expect(app).toContain("AsyncIterable<{ id: string; nested: { title: string } }[]>");
    expect(app).toContain("rows={props.rows}");
    expect(list).toContain("AsyncIterable<{ id: string; nested: { title: string } }[]>");

    const emitted = await emitWithFrozenLibrary(input);
    const bytes = new TextDecoder().decode(emitted.cold.bytes);
    expect(bytes).toContain("props.rows");
    expect(bytes).not.toContain("JSON.parse");
    expect(bytes).not.toContain("structuredClone");
  }, 30_000);

  it("emits retained local and imported generic aliases through the compiled client", async () => {
    const project = await projectOf([
      {
        path: "app/types.ts",
        source: "export type Rows<T> = AsyncIterable<T[]>;\n",
      },
      {
        path: "app/main.tsx",
        source:
          'import type { Rows } from "./types";\n' +
          "type LocalRows<T> = Rows<T>;\n" +
          "export function App(props: { rows: LocalRows<{ id: string }> }) { return <div />; }\n",
      },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "generic-aliases",
    });
    expect(input.declarations.some((row) => row.source.includes("type Rows<T>"))).toBe(true);
    // A declaration's input imports the routed value manifest only; type imports are erased.
    expect(
      input.declarations.some((row) => row.source.includes('import type { Rows } from "./types"')),
    ).toBe(false);
    expect(
      input.declarations.some((row) => row.source.includes("type LocalRows<T> = Rows<T>")),
    ).toBe(true);

    const emitted = await emitWithFrozenLibrary(input);
    const bytes = new TextDecoder().decode(emitted.cold.bytes);
    expect(bytes).toContain("function App");
  }, 30_000);

  it("preserves the complete component block through the stock Solid compile lane", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `function postReturn(): void {}
export function App(props: { failed: boolean; value: string }) {
  const empty = <><span>empty</span><strong>result</strong></>;
  if (props.failed) return <p>failed</p>;
  if (props.value === "string") return props.value;
  if (props.value === "number") return 42;
  if (props.value === "boolean") return false;
  if (props.value === "null") return null;
  if (props.value === "array") return [<i>array</i>, [props.value]];
  if (props.value === "object") return { value: props.value };
  if (props.value === "promise") return Promise.resolve(props.value);
  if (props.value === "undefined") return undefined;
  return empty;
  postReturn();
}
`,
      },
    ]);

    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    const declaration = input.declarations.find((row) => row.def === "app/main.tsx#App")!;
    expect(declaration.source.indexOf("return empty;")).toBeLessThan(
      declaration.source.indexOf("postReturn();"),
    );
    expect(declaration.source).toContain("<>");
    expect(declaration.source).toContain("return [");
    expect(declaration.source).toContain("return Promise.resolve(props.value);");
    expect(declaration.source).toContain("return undefined;");

    const emitted = await emitWithFrozenLibrary(input);
    const bytes = new TextDecoder().decode(emitted.cold.bytes);
    expect(bytes).not.toContain("<>");
    expect(bytes.indexOf("return empty;")).toBeLessThan(bytes.search(/postReturn\$\w+\(\);/u));
    expect(bytes).toContain("return [");
    expect(bytes).toContain("return Promise.resolve(props.value);");
    expect(bytes).toContain("return undefined;");
  }, 30_000);

  it("scans the complete component block for duplicate bindings", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `export function App(props: { failed: boolean }) {
  if (props.failed) return <p>failed</p>;
  const duplicate = 1;
  return <p>{duplicate}</p>;
}
`,
      },
    ]);
    const component = project.files[0]!.nf.children.find((node) => node.kind === "ComponentDecl")!;
    const blockIndex = component.children.findIndex((node) => node.kind === "Block");
    const block = component.children[blockIndex]!;
    const duplicate = block.children.find((node) => node.kind === "VarDecl")!;
    const forged = {
      ...project,
      files: project.files.map((file) => ({
        ...file,
        nf: {
          ...file.nf,
          children: file.nf.children.map((node) =>
            node === component
              ? {
                  ...node,
                  children: node.children.map((child, index) =>
                    index === blockIndex
                      ? {
                          ...child,
                          children: [...child.children, { ...duplicate, id: "duplicate-2" }],
                        }
                      : child,
                  ),
                }
              : node,
          ),
        },
      })),
    } as NormProject;

    expect(() =>
      clientInputForRevision({ routing: undefined, project: forged, projectId: "todo" }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_DUPLICATE_LOCAL_BINDING",
        repair: {
          id: "rename-duplicate-binding",
          params: { name: "duplicate", path: "app/main.tsx" },
        },
      }),
    );
  });

  it("emits one declaration per top-level component with slot id path#Name", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
export function App(props: {}) {
  return <div>root</div>;
}
export function TaskList(props: {}) {
  const [n, setN] = createSignal(0);
  return <div>{n()}</div>;
}
export function TaskCard(props: {}) {
  return <span>card</span>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input).toBeDefined();
    expect(input!.declarations.map((d) => d.def).sort()).toEqual([
      "app/main.tsx#App",
      "app/main.tsx#TaskCard",
      "app/main.tsx#TaskList",
    ]);
    expect(input!.declarations.every((d) => d.source.includes("function"))).toBe(true);
    expect(typeof input!.declarations[0]!.nfIdOf).toBe("function");
  });

  it("prints a namespace import as import * as Solid, including on split declarations", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `import * as Solid from "solid-js";
const { flush } = Solid;
export function App(props: {}) {
  return <div>root</div>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input.foreignSpecifiers).toEqual(["solid-js"]);
    expect(input.declarations.length).toBeGreaterThanOrEqual(2);
    for (const decl of input.declarations) {
      expect(decl.source).toContain('import * as Solid from "solid-js"');
      expect(decl.source).not.toMatch(/import\s*\{\s*\*\s*as\s+Solid/);
    }
    const split = input.declarations.find((d) => d.def !== "app/main.tsx#App");
    expect(split).toBeDefined();
    expect(split!.source).toMatch(/\{\s*flush\s*\}\s*=\s*Solid/);
  });

  it("preserves value/type mode for qualified typeof namespace imports", async () => {
    const options = {
      ...VEHICLE,
      authorImportableMembership: new Map([["solid-js", new Set(["createSignal"])]]),
    };
    const source = (mode: "" | "type ") =>
      `import ${mode}* as Solid from "solid-js";\n` +
      "export function App(props: { make: typeof Solid.createSignal }) { return <div>ok</div>; }\n";
    const valueProject = await normalizeProjectModules(
      [{ path: "app/main.tsx", source: source("") }],
      options,
    );
    const typeProject = await normalizeProjectModules(
      [{ path: "app/main.tsx", source: source("type ") }],
      options,
    );
    const valueInput = clientInputForRevision({
      routing: undefined,
      project: valueProject,
      projectId: "value",
    });
    const typeInput = clientInputForRevision({
      routing: undefined,
      project: typeProject,
      projectId: "type",
    });
    const valueApp = valueInput.declarations.find((declaration) =>
      declaration.def.endsWith("#App"),
    )!;
    const typeApp = typeInput.declarations.find((declaration) => declaration.def.endsWith("#App"))!;
    expect(valueApp.source).toContain('import * as Solid from "solid-js";');
    expect(valueApp.source).not.toContain("import type * as Solid");
    // A type namespace import is erased with the types that read it.
    expect(typeApp.source).not.toContain("* as Solid");
    expect(typeProject.files[0]!.imports).toEqual([]);
  });

  // The single-backend change inverted this case rather than deleting it. It used to assert
  // that an UNLISTED project id, and an empty partition, each produced
  // `undefined` — the "undefined because interpreter" success path. There is one
  // client backend and no partition, so every admitted project compiles and the
  // return type has no `undefined` arm. Any project id compiles, including one
  // no partition would have listed.
  it("a vehicle project produces input even with no foreign specifiers", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) {
  return <div>root</div>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input).toBeDefined();
    expect(input!.projectId).toBe("todo");
    expect(input!.foreignSpecifiers).toEqual([]);
    expect(input!.declarations).toHaveLength(1);
    expect(input!.declarations[0]!.def).toBe("app/main.tsx#App");
  });

  it("does not treat server-only module package imports as client foreign specifiers", async () => {
    const project = await projectOf([
      { path: "app/main.tsx", source: APP },
      {
        path: "app/write.ts",
        source: `"use server";
"use esm";
import { eq } from "drizzle-orm";
import { drizzle } from "karst/db";
export function persist(): any { return drizzle.select(); }
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input.foreignSpecifiers).toEqual([]);
  });

  it("does not retain package imports owned only by an admitted collection", async () => {
    const project = await projectOf([
      { path: "app/main.tsx", source: APP },
      {
        path: "app/model.ts",
        source: `import { collection } from "karst/db";
export const Todo = collection("todo", { title: { type: "text" } });
`,
      },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedEntityNames: ["todo"],
    });
    expect(input.foreignSpecifiers).toEqual([]);
    expect(input.declarations.map((declaration) => declaration.def)).toEqual(["app/main.tsx#App"]);
    expect(input.droppedNames).toContainEqual({ name: "Todo", from: "app/model.ts" });
  });

  it("omits an authored entity marker import from a client module (karst/db is server-only)", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `import { collection as entity } from "karst/db";
export const Todo = entity("todo", { title: { type: "text" } });
export function App(props: {}) { return <main>todos</main>; }
`,
      },
    ]);
    expect(project.files[0]!.imports).toContainEqual({
      local: "entity",
      imported: "collection",
      specifier: "karst/db",
    });
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedEntityNames: ["todo"],
    });
    expect(input.foreignSpecifiers).toEqual([]);
    expect(input.droppedNames).toContainEqual({ name: "Todo", from: "app/main.tsx" });
    const code = new TextDecoder().decode((await emitWithFrozenLibrary(input)).cold.bytes);
    expect(code).not.toContain("karst/db");
  });

  it("addresses an authenticated type alias without adding it to the value namespace", async () => {
    const project = await projectOf([
      {
        path: "app/types.ts",
        source: "export type Rows<T> = AsyncIterable<T[]>;\n",
      },
    ]);
    const declaration = project.files[0]!.nf.children.find(
      (node) => node.kind === "TypeAliasDecl",
    )!;
    expect(
      clientResolvedProjectExportV1({
        targetPath: "app/types.ts",
        authored: "Rows",
        declaration,
      }),
    ).toEqual({
      authored: "Rows",
      targetSlot: "app/types.ts#Rows",
      targetPlacement: "scope",
    });
  });

  it("omits a server-only capability binding from a mixed client module", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `import { drizzle } from "karst/db";
import { marker } from "client-marker";
export async function load(): Promise<number> { "use server"; await drizzle.select(); return 1; }
export function App(props: {}) {
  return <div>{marker}</div>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input.foreignSpecifiers).toEqual(["client-marker"]);
    const emitted = await emitWithFrozenLibrary(input);
    expect(new TextDecoder().decode(emitted.cold.bytes)).not.toContain("karst/db");
  });

  it("retains package imports when a server module has a client expression", async () => {
    const project = await projectOf([
      { path: "app/main.tsx", source: APP },
      {
        path: "app/mixed.ts",
        source: `"use server";
import { marker } from "client-marker";
export function persist(): string { return marker; }
marker();
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input.foreignSpecifiers).toContain("client-marker");
  });

  it("project-relative imports are not foreign specifiers; each file contributes its decls", async () => {
    const project = await projectOf([
      {
        path: "app/card.tsx",
        source: `export function TaskCard(props: {}) {
  return <span>card</span>;
}
`,
      },
      {
        path: "app/main.tsx",
        source: `import { TaskCard } from "./card";
export function App(props: {}) {
  return <div><TaskCard /></div>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input!.foreignSpecifiers).toEqual([]);
    expect(input!.declarations.map((d) => d.def).sort()).toEqual([
      "app/card.tsx#TaskCard",
      "app/main.tsx#App",
    ]);
    expect(input!.entry).toBe("app/main.tsx#App");
  });

  it("compiles the same client with and without assembly records, a record-only module included", async () => {
    const record = (key: string) => {
      const fields = {
        id: `a:${key}`,
        blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
        params: {},
        parts: {},
        borrowed: {},
      };
      const record = { ...fields, seal: assemblyRecordSealV1(fields) };
      const digest = catalogRecordDigestV1(record);
      RECORDS.set(digest, record);
      return `/** ${assemblyMarkerBodyV1(record.id, digest)} */\n`;
    };
    const sources = (mark: (key: string) => string) => [
      {
        path: "app/card.tsx",
        source: `${mark("card")}const LABEL = "card";\nexport function TaskCard(props: {}) {\n  return <span>{LABEL}</span>;\n}\n`,
      },
      {
        path: "app/main.tsx",
        source: `${mark("main")}import { TaskCard } from "./card";\nexport function App(props: {}) {\n  return <div><TaskCard /></div>;\n}\n`,
      },
    ];
    const withRecords = [
      ...sources(record),
      { path: "app/Issues.assembly.ts", source: record("alone") },
    ];
    const plain = await canonicalClientInputOf(
      sources(() => ""),
      "todo",
    );
    const held = await canonicalClientInputOf(withRecords, "todo");
    // The record is no declaration and no module-scope statement: every declaration row is the same.
    // Only the authored-site roster differs, by the source offsets below the record's comment.
    const comparable = (input: typeof plain) => {
      const { authoredSiteRoster: _roster, ...rest } = JSON.parse(JSON.stringify(input));
      return rest;
    };
    expect(comparable(held)).toEqual(comparable(plain));
    expect(held.authoredSiteRoster!.rows.map((row) => [row.ref, row.contentId])).toEqual(
      plain.authoredSiteRoster!.rows.map((row) => [row.ref, row.contentId]),
    );
    expect(held.declarations.map((row) => [row.def, row.source])).toEqual(
      plain.declarations.map((row) => [row.def, row.source]),
    );
    const [plainEmit, heldEmit] = await Promise.all([
      emitWithFrozenLibrary(plain),
      emitWithFrozenLibrary(held),
    ]);
    expect(new TextDecoder().decode(heldEmit.cold.bytes)).toBe(
      new TextDecoder().decode(plainEmit.cold.bytes),
    );
    expect(new TextDecoder().decode(heldEmit.cold.bytes)).not.toContain("@assembly");
  });

  it("collects a module-scope const as a scope declaration and keeps App as entry", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `const ITEMS = ["alpha", "beta"];
export function App(props: {}) {
  return <div>{ITEMS[0]}</div>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input).toBeDefined();
    expect(input!.declarations.map((d) => d.def).sort()).toEqual([
      "app/main.tsx#<module-scope>",
      "app/main.tsx#App",
    ]);
    const items = input!.declarations.find((d) => d.def === "app/main.tsx#<module-scope>");
    expect(items).toBeDefined();
    expect(items!.placement).toBe("scope");
    expect(items!.source).toMatch(/const ITEMS = \["alpha", "beta"\]/);
    expect(input!.entry).toBe("app/main.tsx#App");
    expect(input!.declarations.find((d) => d.def === "app/main.tsx#App")!.placement).not.toBe(
      "scope",
    );
  });

  it("collects a cross-file exported const so the dropped project import still has a binding", async () => {
    const project = await projectOf([
      {
        path: "app/data.tsx",
        source: `export const LABELS = { save: "Save" };
`,
      },
      {
        path: "app/main.tsx",
        source: `import { LABELS } from "./data";
export function App(props: {}) {
  return <div>{LABELS.save}</div>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input!.declarations.map((d) => d.def).sort()).toEqual([
      "app/data.tsx#<module-scope>",
      "app/main.tsx#App",
    ]);
    const labels = input!.declarations.find((d) => d.def === "app/data.tsx#<module-scope>");
    expect(labels!.placement).toBe("scope");
    expect(labels!.source).toMatch(/const LABELS = /);
  });

  it("admits a module-scope createSignal as an ordinary binding", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
const [n, setN] = createSignal(0);
export function App(props: {}) {
  return <div>{n()}</div>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input!.declarations.map((d) => d.def).sort()).toEqual([
      "app/main.tsx#<module-scope>",
      "app/main.tsx#App",
    ]);
    const binding = input!.declarations.find((d) => d.def === "app/main.tsx#<module-scope>");
    expect(binding!.placement).toBe("scope");
  });

  it("collects a module-scope function as a scope declaration", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `function greet() { return "hi"; }
const msg = greet();
export function App(props: {}) { return <div>{msg}</div>; }
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    const greet = input!.declarations.find((d) => d.def === "app/main.tsx#<module-scope>");
    expect(greet).toBeDefined();
    expect(greet!.placement).toBe("scope");
    expect(input!.droppedNames?.some((d) => d.name === "greet")).toBe(true);
    expect(input!.droppedNames?.some((d) => d.name === "App")).toBe(true);
    expect(input!.entry).toBe("app/main.tsx#App");
  });

  it("remaps every name a destructure binds, not only the first", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `const [a, b] = [1, 2];
export function App(props: {}) { return <div>{a}{b}</div>; }
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    const remap = input!.fileRemaps?.get("app/main.tsx");
    expect(remap?.get("a")).toMatch(/^a\$[0-9a-f]{32}$/);
    expect(remap?.get("b")).toMatch(/^b\$[0-9a-f]{32}$/);
    expect(input!.droppedNames?.some((d) => d.name === "a")).toBe(true);
    expect(input!.droppedNames?.some((d) => d.name === "b")).toBe(true);
  });

  it("collects module-scope try / throw / if / for-of / while / ExprStmt as scope statements", async () => {
    for (const row of [
      {
        kind: "Try",
        source: `try { } catch (e) { }
export function App(props: {}) { return <div>ok</div>; }
`,
        needle: /try\s*\{/,
      },
      {
        kind: "Throw",
        source: `throw new Error("x");
export function App(props: {}) { return <div>ok</div>; }
`,
        needle: /throw new Error/,
      },
      {
        kind: "If",
        source: `if (true) { }
export function App(props: {}) { return <div>ok</div>; }
`,
        needle: /if\s*\(\s*true\s*\)/,
      },
      {
        kind: "ForOf",
        source: `for (const x of []) { }
export function App(props: {}) { return <div>ok</div>; }
`,
        needle: /for\s*\(\s*const x of/,
      },
      {
        kind: "While",
        source: `while (false) {}
export function App(props: {}) { return <div>ok</div>; }
`,
        needle: /while\s*\(\s*false\s*\)/,
      },
      {
        kind: "ExprStmt",
        source: `1 + 1;
export function App(props: {}) { return <div>ok</div>; }
`,
        needle: /1 \+ 1/,
      },
    ] as const) {
      const project = await projectOf([{ path: "app/main.tsx", source: row.source }]);
      const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
      expect(input, row.kind).toBeDefined();
      const scope = input!.declarations.filter((d) => d.placement === "scope");
      expect(scope.length, row.kind).toBeGreaterThanOrEqual(1);
      expect(
        scope.some((d) => row.needle.test(d.source)),
        `${row.kind} printed into a scope declaration`,
      ).toBe(true);
      expect(input!.entry).toBe("app/main.tsx#App");
    }
  });

  it("emits an unmanaged module-scope client query leaf with its exact Call", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) {
  return <div>ok</div>;
}
`,
      },
    ]);
    const forged = {
      ...project,
      files: project.files.map((file) =>
        file.path !== "app/main.tsx"
          ? file
          : {
              ...file,
              nf: {
                ...file.nf,
                children: [
                  {
                    kind: "RouterClientQueryDecl",
                    atoms: ["allTodos"],
                    children: [
                      {
                        kind: "Call",
                        atoms: [],
                        children: [
                          { kind: "Ident", atoms: ["query"], children: [], id: "q-head" },
                          { kind: "Missing", atoms: [], children: [], id: "q-type-args" },
                          { kind: "Ident", atoms: ["readTodos"], children: [], id: "q-source" },
                          { kind: "StrLit", atoms: ["todos"], children: [], id: "q-key" },
                        ],
                        id: "q-call",
                      },
                      { kind: "Missing", atoms: [], children: [], id: "q-options" },
                    ],
                    id: "q1",
                  } as NormNode,
                  ...file.nf.children,
                ],
              },
            },
      ),
    };
    const input = clientInputForRevision({
      routing: undefined,
      project: forged,
      projectId: "todo",
    });
    const query = input.declarations.find((decl) => decl.def === "app/main.tsx#<module-scope>");
    expect(query).toBeDefined();
    expect(query!.placement).toBe("scope");
    expect(query!.source).toContain('query(readTodos, "todos")');
  });

  it("skips server functions and still collects the client App", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `export async function readTodos(): Promise<readonly number[]> {
  "use server";
  return [];
}
export function App(props: {}) {
  return <div>ok</div>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input!.declarations.map((d) => d.def)).toEqual([
      "app/main.tsx#readTodos",
      "app/main.tsx#App",
    ]);
    expect(input!.declarations[0]).toMatchObject({
      source: "",
      admittedServerDeclarationCarrier: true,
    });
  });

  it("normalizes a generic marked inline body and refuses it without exact projection", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `const wrap = (fn: unknown) => fn;
export const todos = wrap(async (projectId: string): Promise<string> => {
  "use server";
  return "generic-secret:" + projectId;
});
${APP}
`,
      },
    ]);
    expect(() =>
      clientInputForRevision({ routing: undefined, project, projectId: "todo" }),
    ).toThrow(/unprojected inline-source server function/u);
  });

  it("refuses a marked real Router query body before bytes are emitted", async () => {
    await expectInlineServerFunctionRefusedBeforeEmit(
      `import { query } from "@solidjs/router";
export const todos = query(async (projectId: string): Promise<string> => {
  "use server";
  return "query-secret:" + projectId;
}, "todos");
${APP}
`,
      "app/main.tsx#todos",
    );
  });

  it("refuses a marked real Router action body before bytes are emitted", async () => {
    await expectInlineServerFunctionRefusedBeforeEmit(
      `import { action } from "@solidjs/router";
export const saveTodo = action(async (projectId: string): Promise<string> => {
  "use server";
  return "action-secret:" + projectId;
});
${APP}
`,
      "app/main.tsx#saveTodo",
    );
  });

  it("ordinary unmarked async client source still compiles", async () => {
    const emitted = await emitWithFrozenLibrary({
      projectId: "todo",
      declarations: [
        {
          def: "app/main.tsx#App",
          source: `async function App() { return "ordinary-async"; }`,
          nfIdOf: () => undefined,
        },
      ],
      entry: "app/main.tsx#App",
      foreignSpecifiers: [],
    });
    expect(new TextDecoder().decode(emitted.cold.bytes)).toContain("async function App");
  });

  it("named server-operation projection remains excluded while App emits", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `export async function saveTodo(projectId: string): Promise<string> {
  "use server";
  return "named-secret:" + projectId;
}
${APP}
`,
      },
    ]);
    expect(project.files.some((file) => hasInlineServerFunction(file.nf))).toBe(false);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input.declarations.map((decl) => decl.def)).toEqual([
      "app/main.tsx#saveTodo",
      "app/main.tsx#App",
    ]);
    expect(input.declarations[0]).toMatchObject({
      source: "",
      admittedServerDeclarationCarrier: true,
    });
    const emitted = await emitWithFrozenLibrary(input);
    const bytes = new TextDecoder().decode(emitted.cold.bytes);
    expect(bytes).not.toContain("named-secret");
    expect(bytes).not.toContain("saveTodo");
  });

  it("an unhandled module-scope kind is ClientCompileError, not a silent skip", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) {
  return <div>ok</div>;
}
`,
      },
    ]);
    const forged = {
      ...project,
      files: project.files.map((file) =>
        file.path !== "app/main.tsx"
          ? file
          : {
              ...file,
              nf: {
                ...file.nf,
                children: [
                  ...file.nf.children,
                  {
                    kind: "Return",
                    atoms: [],
                    children: [{ kind: "NumLit", atoms: ["1"], children: [], id: "n1" }],
                    id: "e1",
                  } as NormNode,
                ],
              },
            },
      ),
    };
    let caught: unknown;
    try {
      clientInputForRevision({ routing: undefined, project: forged, projectId: "todo" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ClientCompileError);
    const err = caught as ClientCompileError;
    expect(err.code).toBe(CLIENT_COMPILE_CODE);
    expect(err.phase).toBe("transform");
    expect(err.message).toMatch(/Return/);
  });

  it("every NF kind has a module-scope disposition (closed set is NF's vocabulary)", () => {
    for (const kind of KINDS) {
      expect(MODULE_SCOPE_DISPOSITION[kind as NormKind], kind).toBeDefined();
    }
  });

  it("remaps wrap-moved component names so two files cannot share a wrap binding", async () => {
    const project = await projectOf([
      {
        path: "app/a.tsx",
        source: `function Card(props: {}) { return <div>a</div>; }
export function A(props: {}) { return <div>ok</div>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `function Card(props: {}) { return <div>b</div>; }
export function App(props: {}) { return <div>ok</div>; }
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    const a = input!.wrapRemaps?.get("app/a.tsx");
    const main = input!.wrapRemaps?.get("app/main.tsx");
    expect(a?.get("Card")).toMatch(/^Card\$[0-9a-f]{32}$/);
    expect(main?.get("Card")).toMatch(/^Card\$[0-9a-f]{32}$/);
    expect(a?.get("Card")).not.toBe(main?.get("Card"));
    expect(a?.get("A")).toMatch(/^A\$[0-9a-f]{32}$/);
    expect(main?.get("App")).toMatch(/^App\$[0-9a-f]{32}$/);
    expect(input!.fileRemaps?.get("app/a.tsx")?.get("Card")).toBeUndefined();
    expect(input!.fileRemaps?.get("app/main.tsx")?.get("Card")).toBeUndefined();
  });

  it("imported wrap-moved names remap only inside the wrap", async () => {
    const project = await projectOf([
      {
        path: "app/card.tsx",
        source: `export function Card(props: {}) { return <div>card</div>; }\n`,
      },
      {
        path: "app/main.tsx",
        source: `import { Card } from "./card";
import { Card as C } from "./card";
export function App(props: {}) { return <div><Card /><C /></div>; }
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    const tag = input!.wrapRemaps?.get("app/card.tsx")?.get("Card");
    expect(tag).toMatch(/^Card\$[0-9a-f]{32}$/);
    const wrap = input!.wrapRemaps?.get("app/main.tsx");
    expect(wrap?.get("Card")).toBe(tag);
    expect(wrap?.get("C")).toBe(tag);
    expect(input!.fileRemaps?.get("app/main.tsx")?.get("Card")).toBeUndefined();
    expect(input!.fileRemaps?.get("app/main.tsx")?.get("C")).toBeUndefined();
    expect(input!.droppedNames?.some((d) => d.name === "Card" && d.from === "app/main.tsx")).toBe(
      true,
    );
    expect(input!.droppedNames?.some((d) => d.name === "C" && d.from === "app/main.tsx")).toBe(
      true,
    );
    // Every name a file has for a component names that component's slot.
    expect([...input!.componentRefs!.get("app/main.tsx")!]).toEqual([
      ["App", "app/main.tsx#App"],
      ["Card", "app/card.tsx#Card"],
      ["C", "app/card.tsx#Card"],
    ]);
    expect([...input!.componentRefs!.get("app/card.tsx")!]).toEqual([
      ["Card", "app/card.tsx#Card"],
    ]);
  });

  it("refuses a server query leaf without the authenticated T3B census", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) {
  return <div>ok</div>;
}
`,
      },
    ]);
    const forged = {
      ...project,
      files: project.files.map((file) =>
        file.path !== "app/main.tsx"
          ? file
          : {
              ...file,
              nf: {
                ...file.nf,
                children: [
                  {
                    kind: "RouterServerQueryDecl",
                    atoms: ["allTodos"],
                    children: [
                      {
                        kind: "Call",
                        atoms: [],
                        children: [
                          { kind: "Ident", atoms: ["query"], children: [], id: "q-head" },
                          { kind: "Missing", atoms: [], children: [], id: "q-type-args" },
                          { kind: "Ident", atoms: ["readTodos"], children: [], id: "q-source" },
                        ],
                        id: "q-call",
                      },
                      { kind: "Missing", atoms: [], children: [], id: "q-options" },
                    ],
                    id: "q1",
                  } as NormNode,
                  ...file.nf.children,
                ],
              },
            },
      ),
    };
    expect(() =>
      clientInputForRevision({ routing: undefined, project: forged, projectId: "todo" }),
    ).toThrow(/authenticated T3B query census/);
  });

  it("refuses a server action leaf before the authenticated T4B projection", async () => {
    const project = await projectOf([{ path: "app/main.tsx", source: APP }]);
    const forged = {
      ...project,
      files: project.files.map((file) => ({
        ...file,
        nf: {
          ...file.nf,
          children: [
            {
              kind: "RouterServerActionDecl",
              atoms: ["saveTodo"],
              children: [
                {
                  kind: "Call",
                  atoms: [],
                  children: [
                    { kind: "Ident", atoms: ["action"], children: [], id: "a-head" },
                    { kind: "Missing", atoms: [], children: [], id: "a-type-args" },
                    { kind: "Ident", atoms: ["save"], children: [], id: "a-source" },
                  ],
                  id: "a-call",
                },
                { kind: "Missing", atoms: [], children: [], id: "a-options" },
              ],
              id: "a1",
            } as NormNode,
            ...file.nf.children,
          ],
        },
      })),
    };
    const hostileT3A = new Proxy(
      {},
      {
        get: () => {
          throw new Error("T3A action authority was inspected");
        },
      },
    );
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: forged,
        projectId: "todo",
        admittedServerReferences: hostileT3A as never,
      }),
    ).toThrow(/authenticated T4B action projection/);
  });

  it("11R10: param/body duplicate binding is a user fault naming the real file, not KST_CLIENT_COMPILE_FAILED", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `function f(x: number) { const x = 2; return x; }
${APP}
`,
      },
    ]);
    let caught: unknown;
    try {
      clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ClientCompileError);
    const err = caught as ClientCompileError;
    expect(err.code).toBe("KST_DUPLICATE_LOCAL_BINDING");
    expect(err.fault).toBe("user");
    expect(err.message).toMatch(/"x"/);
    expect(err.message).toMatch(/app\/main\.tsx/);
    expect(err.message).not.toMatch(/app_main\.tsx_f/);
    expect(err.message).not.toMatch(/KST_CLIENT_COMPILE_FAILED/);
  });

  it("11R15: two body-level const x is KST_DUPLICATE_LOCAL_BINDING at the real path, not KST_CLIENT_COMPILE_FAILED", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `function helper() { const x = 1; const x = 2; return x; }
${APP}
`,
      },
    ]);
    let caught: unknown;
    try {
      clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ClientCompileError);
    const err = caught as ClientCompileError;
    expect(err.code).toBe("KST_DUPLICATE_LOCAL_BINDING");
    expect(err.fault).toBe("user");
    expect(err.message).toMatch(/"x"/);
    expect(err.message).toMatch(/app\/main\.tsx/);
    expect(err.message).not.toMatch(/app_main\.tsx_/);
    expect(err.message).not.toMatch(/KST_CLIENT_COMPILE_FAILED/);
  });

  it("T3A: operation records emit a post-allocation stub var without a binder import", async () => {
    const project = await projectOf([
      {
        path: "app/api.tsx",
        source: `export async function fetch(): Promise<string> { "use server"; return "S"; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { fetch as load } from "./api";
export function App(props: {}) { return <div>{load()}</div>; }
`,
      },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: admittedFetch(project),
    });
    expect(
      (input as { requiresAdmittedServerOperation?: unknown }).requiresAdmittedServerOperation,
    ).toBeUndefined();
    const stub = input.declarations.find((decl) => decl.admittedServerStub !== undefined);
    expect(stub).toBeDefined();
    expect(stub).toMatchObject({ source: "", admittedServerDeclarationCarrier: true });
    const emittedName = stub!.admittedServerStub!.emittedName;
    expect(emittedName).toMatch(/^fetch\$[0-9a-f]{32}$/);
    // The stub names the callable by its source key, never by the per-release reference id.
    const callableKey = nativeCallableKeyOf({
      callableId: "app/api.tsx#fetch",
      transport: "operation",
    });
    expect(stub!.admittedServerStub).toEqual({
      callableKey,
      emittedName,
      binding: { callableKey },
    });
    const code = new TextDecoder().decode((await emitWithFrozenLibrary(input)).cold.bytes);
    expect(code.split(`var ${emittedName};`)).toHaveLength(2);
    expect(code).not.toMatch(/\bimport\b[^;]*(?:invoke|bind)AdmittedServerOperation/);
    expect(code).not.toContain("arguments");
    expect(code).not.toContain("callableVersion");
    expect(code).not.toContain("programId");
  });

  it("a module directive replaces an evaluated exported arrow with its admitted reference", async () => {
    const project = await projectOf([
      {
        path: "app/api.tsx",
        source: `"use server";
export const fetch = async (value: string): Promise<string> => value + "!";
`,
      },
      {
        path: "app/main.tsx",
        source: `import { fetch } from "./api";
export function App(props: {}) { return <div>{fetch("x")}</div>; }
`,
      },
    ]);
    const declaration = project.files.find((file) => file.path === "app/api.tsx")!.nf.children[0]!;
    const pins = { programId: "program:todo", activationId: "activation:test" } as const;
    const callableVersion = "fetch.module.v1";
    const serverReferenceId = nativeServerReferenceIdOf({
      callableId: "app/api.tsx#fetch",
      callableVersion,
      transport: "operation",
      ...pins,
    });
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: {
        pins,
        references: [
          {
            serverReferenceId,
            transport: "operation",
            callableId: "app/api.tsx#fetch",
            declarationId: declaration.id,
            callableVersion,
            modulePath: "app/api.tsx",
            exportName: "fetch",
          },
        ],
        bindings: [{ modulePath: "app/api.tsx", exportName: "fetch", serverReferenceId }],
        occurrences: [
          {
            declarationId: declaration.id,
            ownerId: serverReferenceId,
            occurrence: declaration.id,
            callableId: "app/api.tsx#fetch",
            operationVersion: callableVersion,
          },
        ],
      },
    });

    const code = new TextDecoder().decode((await emitWithFrozenLibrary(input)).cold.bytes);
    expect(code).toContain(
      nativeCallableKeyOf({ callableId: "app/api.tsx#fetch", transport: "operation" }),
    );
    expect(code).not.toContain(serverReferenceId);
    expect(code).not.toContain('value + "!"');
  });

  it("T3A: an operation record without an occurrence is a coded compile refusal", async () => {
    const project = await projectOf([
      {
        path: "app/api.tsx",
        source: `export async function fetch(): Promise<string> { "use server"; return "S"; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { fetch as load } from "./api";
export function App(props: {}) { return <div>{load()}</div>; }
`,
      },
    ]);
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project,
        projectId: "todo",
        admittedServerReferences: { ...admittedFetch(project), occurrences: [] },
      }),
    ).toThrow(ClientCompileError);
  });

  it("T3A: closed admission refuses stale, duplicate, detached, and hostile rows", async () => {
    const project = await projectOf([
      {
        path: "app/api.tsx",
        source: `export async function fetch(): Promise<string> { "use server"; return "S"; }\nexport function other() { return "local"; }\n`,
      },
      {
        path: "app/main.tsx",
        source: `import { fetch as load } from "./api";\nexport function App(props: {}) { return <div>{load()}</div>; }\n`,
      },
    ]);
    const clone = () =>
      JSON.parse(JSON.stringify(admittedFetch(project))) as ReturnType<typeof admittedFetch>;
    const hostile: unknown[] = [];

    const stalePins = clone();
    (stalePins as { pins: { activationId: string } }).pins.activationId = "activation:stale";
    hostile.push(stalePins);

    const missingDeclaration = clone();
    (missingDeclaration.references[0] as { declarationId: string }).declarationId = "decl:missing";
    hostile.push(missingDeclaration);

    const duplicateReference = clone();
    (duplicateReference.references as unknown[]).push({ ...duplicateReference.references[0] });
    hostile.push(duplicateReference);

    const mismatchedOccurrence = clone();
    const occurrence = mismatchedOccurrence.occurrences[0]!;
    (occurrence as { ownerId: string }).ownerId = "ref:forged";
    hostile.push(mismatchedOccurrence);

    const extraKey = clone() as ReturnType<typeof admittedFetch> & { authority?: string };
    extraKey.authority = "forged";
    hostile.push(extraKey);

    const mismatchedBinding = clone();
    (mismatchedBinding.bindings as unknown[]).push({
      modulePath: "app/api.tsx",
      exportName: "other",
      serverReferenceId: mismatchedBinding.references[0]!.serverReferenceId,
    });
    hostile.push(mismatchedBinding);

    let getterReads = 0;
    const accessorRow = clone();
    Object.defineProperty(accessorRow.references[0], "callableId", {
      enumerable: true,
      get() {
        getterReads += 1;
        return "fetch";
      },
    });
    hostile.push(accessorRow);

    const symbolRow = clone();
    Object.defineProperty(symbolRow.occurrences, Symbol("authority"), {
      enumerable: false,
      value: "forged",
    });
    hostile.push(symbolRow);

    let occurrenceIteratorCalls = 0;
    const occurrenceIterator = clone();
    Object.defineProperty(occurrenceIterator.occurrences, Symbol.iterator, {
      configurable: true,
      value() {
        occurrenceIteratorCalls += 1;
        return [][Symbol.iterator]();
      },
    });
    hostile.push(occurrenceIterator);

    let occurrenceIndexReads = 0;
    const occurrenceAccessor = clone();
    const firstOccurrence = occurrenceAccessor.occurrences[0];
    Object.defineProperty(occurrenceAccessor.occurrences, "0", {
      enumerable: true,
      configurable: true,
      get() {
        occurrenceIndexReads += 1;
        return firstOccurrence;
      },
    });
    hostile.push(occurrenceAccessor);

    let iteratorCalls = 0;
    const customIterator = clone();
    Object.defineProperty(customIterator.references, Symbol.iterator, {
      configurable: true,
      value() {
        iteratorCalls += 1;
        return [][Symbol.iterator]();
      },
    });
    hostile.push(customIterator);

    let indexReads = 0;
    const accessorArray = clone();
    const firstReference = accessorArray.references[0];
    Object.defineProperty(accessorArray.references, "0", {
      enumerable: true,
      configurable: true,
      get() {
        indexReads += 1;
        return firstReference;
      },
    });
    hostile.push(accessorArray);

    const sparseBindings = clone();
    // oxlint-disable-next-line typescript/no-array-delete -- a holey bindings array is the hostile input under test
    delete (sparseBindings.bindings as unknown[])[0];
    hostile.push(sparseBindings);

    const exoticPrototype = clone();
    Object.setPrototypeOf(exoticPrototype.references, null);
    hostile.push(exoticPrototype);

    const extraArrayKey = clone();
    Object.defineProperty(extraArrayKey.bindings, "authority", {
      enumerable: true,
      value: "forged",
    });
    hostile.push(extraArrayKey);

    let bindingIteratorCalls = 0;
    const bindingIterator = clone();
    Object.defineProperty(bindingIterator.bindings, Symbol.iterator, {
      configurable: true,
      value() {
        bindingIteratorCalls += 1;
        return [][Symbol.iterator]();
      },
    });
    hostile.push(bindingIterator);

    let bindingIndexReads = 0;
    const bindingAccessor = clone();
    const firstBinding = bindingAccessor.bindings[0];
    Object.defineProperty(bindingAccessor.bindings, "0", {
      enumerable: true,
      configurable: true,
      get() {
        bindingIndexReads += 1;
        return firstBinding;
      },
    });
    hostile.push(bindingAccessor);

    for (const admittedServerReferences of hostile) {
      expect(() =>
        clientInputForRevision({
          routing: undefined,
          project,
          projectId: "todo",
          admittedServerReferences: admittedServerReferences as never,
        }),
      ).toThrow(ClientCompileError);
    }
    expect(getterReads).toBe(0);
    expect(iteratorCalls).toBe(0);
    expect(indexReads).toBe(0);
    expect(bindingIteratorCalls).toBe(0);
    expect(bindingIndexReads).toBe(0);
    expect(occurrenceIteratorCalls).toBe(0);
    expect(occurrenceIndexReads).toBe(0);
  });

  it("T3A: admission refuses a self-consistently rewritten callable identity", async () => {
    const project = await projectOf([
      {
        path: "app/api.tsx",
        source: `export async function fetch(): Promise<string> { "use server"; return "S"; }\n`,
      },
      {
        path: "app/main.tsx",
        source: `import { fetch as load } from "./api";\nexport function App(props: {}) { return <div>{load()}</div>; }\n`,
      },
    ]);
    const projection = JSON.parse(JSON.stringify(admittedFetch(project))) as ReturnType<
      typeof admittedFetch
    >;
    const reference = projection.references[0]!;
    const callableId = "forged-fetch";
    const serverReferenceId = nativeServerReferenceIdOf({
      callableId,
      callableVersion: reference.callableVersion,
      transport: "operation",
      ...projection.pins,
    });
    (reference as { callableId: string; serverReferenceId: string }).callableId = callableId;
    (reference as { callableId: string; serverReferenceId: string }).serverReferenceId =
      serverReferenceId;
    (projection.bindings[0] as { serverReferenceId: string }).serverReferenceId = serverReferenceId;
    (projection.occurrences[0] as { ownerId: string }).ownerId = serverReferenceId;
    (projection.occurrences[0] as { callableId: string }).callableId = callableId;

    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project,
        projectId: "todo",
        admittedServerReferences: projection,
      }),
    ).toThrow(ClientCompileError);
  });

  it("T3A: admission refuses a ghost export with a matching phantom binding", async () => {
    const project = await projectOf([
      {
        path: "app/api.tsx",
        source: `export async function fetch(): Promise<string> { "use server"; return "S"; }\n`,
      },
      {
        path: "app/main.tsx",
        source: `import { fetch as load } from "./api";\nexport function App(props: {}) { return <div>{load()}</div>; }\n`,
      },
    ]);
    const projection = JSON.parse(JSON.stringify(admittedFetch(project))) as ReturnType<
      typeof admittedFetch
    >;
    (projection.references[0] as { exportName: string }).exportName = "ghost";
    (projection.bindings[0] as { exportName: string }).exportName = "ghost";

    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project,
        projectId: "todo",
        admittedServerReferences: projection,
      }),
    ).toThrow(ClientCompileError);
  });

  it("T3A: refuses a private callable binding forged into a different module", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: [
          'async function save(): Promise<string> { "use server"; return "S"; }',
          "export function App(props: {}) { return <div>ok</div>; }",
          "",
        ].join("\n"),
      },
      {
        path: "app/other.tsx",
        source: "export function Other(props: {}) { return <div>other</div>; }\n",
      },
    ]);
    const declarationId = namedServerDeclaration(project, "app/main.tsx", "save").id;
    const pins = { programId: "program:todo", activationId: "activation:test" } as const;
    const callableId = "app/main.tsx#save";
    const callableVersion = "save.v1";
    const serverReferenceId = nativeServerReferenceIdOf({
      callableId,
      callableVersion,
      transport: "operation",
      ...pins,
    });
    const projection = {
      pins,
      references: [
        {
          serverReferenceId,
          transport: "operation" as const,
          callableId,
          declarationId,
          callableVersion,
          modulePath: "app/main.tsx",
          exportName: "save",
        },
      ],
      bindings: [{ modulePath: "app/main.tsx", exportName: "save", serverReferenceId }],
      occurrences: [
        {
          declarationId,
          ownerId: serverReferenceId,
          occurrence: declarationId,
          callableId,
          operationVersion: callableVersion,
        },
      ],
    };

    expect(
      clientInputForRevision({
        routing: undefined,
        project,
        projectId: "todo",
        admittedServerReferences: projection,
      }).declarations.some((row) => row.admittedServerStub !== undefined),
    ).toBe(true);
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project,
        projectId: "todo",
        admittedServerReferences: {
          ...projection,
          bindings: [
            ...projection.bindings,
            { modulePath: "app/other.tsx", exportName: "save", serverReferenceId },
          ],
        },
      }),
    ).toThrow(ClientCompileError);
  });

  it("T3A: reflection-trapping roster and row proxies refuse as KST_CLIENT_COMPILE_FAILED", async () => {
    const project = await projectOf([
      {
        path: "app/api.tsx",
        source: `export async function fetch(): Promise<string> { "use server"; return "S"; }\n`,
      },
      {
        path: "app/main.tsx",
        source: `import { fetch as load } from "./api";\nexport function App(props: {}) { return <div>{load()}</div>; }\n`,
      },
    ]);
    const projection = admittedFetch(project);
    const attacks: readonly unknown[] = [
      {
        ...projection,
        references: new Proxy([...projection.references], {
          getPrototypeOf() {
            throw new Error("getPrototypeOf");
          },
        }),
      },
      {
        ...projection,
        references: new Proxy([...projection.references], {
          ownKeys() {
            throw new Error("ownKeys");
          },
        }),
      },
      {
        ...projection,
        references: new Proxy([...projection.references], {
          getOwnPropertyDescriptor() {
            throw new Error("getOwnPropertyDescriptor");
          },
        }),
      },
      {
        ...projection,
        references: [
          new Proxy(
            { ...projection.references[0]! },
            {
              getPrototypeOf() {
                throw new Error("getPrototypeOf");
              },
            },
          ),
        ],
      },
      {
        ...projection,
        references: [
          new Proxy(
            { ...projection.references[0]! },
            {
              ownKeys() {
                throw new Error("ownKeys");
              },
            },
          ),
        ],
      },
      {
        ...projection,
        references: [
          new Proxy(
            { ...projection.references[0]! },
            {
              getOwnPropertyDescriptor() {
                throw new Error("getOwnPropertyDescriptor");
              },
            },
          ),
        ],
      },
      {
        ...projection,
        references: [
          new Proxy(
            { ...projection.references[0]! },
            {
              get() {
                throw new Error("get");
              },
            },
          ),
        ],
      },
      {
        ...projection,
        bindings: [
          new Proxy(
            { ...projection.bindings[0]! },
            {
              get() {
                throw new Error("get");
              },
            },
          ),
        ],
      },
      {
        ...projection,
        occurrences: [
          new Proxy(
            { ...projection.occurrences[0]! },
            {
              get() {
                throw new Error("get");
              },
            },
          ),
        ],
      },
    ];
    for (const admittedServerReferences of attacks) {
      let caught: unknown;
      try {
        clientInputForRevision({
          routing: undefined,
          project,
          projectId: "todo",
          admittedServerReferences: admittedServerReferences as never,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ClientCompileError);
      expect(caught).toMatchObject({
        code: CLIENT_COMPILE_CODE,
        phase: "transform",
      });
    }
  });

  it("T3A: admission detaches and freezes the opaque binding", async () => {
    const project = await projectOf([
      {
        path: "app/api.tsx",
        source: `export async function fetch(): Promise<string> { "use server"; return "S"; }\n`,
      },
      {
        path: "app/main.tsx",
        source: `import { fetch as load } from "./api";\nexport function App(props: {}) { return <div>{load()}</div>; }\n`,
      },
    ]);
    const projection = admittedFetch(project);
    const expected = nativeCallableKeyOf(projection.references[0]!);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: projection,
    });
    (projection.references[0] as { callableId: string }).callableId = "app/api.tsx#mutated";
    const binding = input.declarations.find((row) => row.admittedServerStub !== undefined)!
      .admittedServerStub!.binding;
    expect(binding).toEqual({ callableKey: expected });
    expect(Object.isFrozen(binding)).toBe(true);
  });

  it("T3A: an exact query-transport record creates an opaque client stub", async () => {
    const project = await projectOf([
      {
        path: "app/api.tsx",
        source: `export async function fetch(): Promise<string> { "use server"; return "S"; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { fetch as load } from "./api";
export function App(props: {}) { return <div>{load()}</div>; }
`,
      },
    ]);
    const projection = admittedFetch(project, "query");
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: projection,
    });
    expect(input.declarations.find((row) => row.admittedServerStub !== undefined)).toMatchObject({
      source: "",
      admittedServerStub: {
        callableKey: nativeCallableKeyOf(projection.references[0]!),
        binding: { callableKey: nativeCallableKeyOf(projection.references[0]!) },
      },
    });
  });

  it("11R18: pickEntry throws ClientMissingClientEntryError, not a bare pair", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `export function helper() { return 1; }
`,
      },
    ]);
    let caught: unknown;
    try {
      clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ClientMissingClientEntryError);
    const err = caught as ClientMissingClientEntryError;
    expect(err.kind).toBe(CLIENT_MISSING_CLIENT_ENTRY_KIND);
    expect(err.slot).toBe("<project>");
    expect(err.phase).toBe("transform");
    expect(err.message).toMatch(/no client declaration to enter/);
  });

  it("11R19: four App-less two-export orderings agree on the same KST_CLIENT_ENTRY_AMBIGUOUS refusal", async () => {
    const home = `export function Home(props: {}) { return <div>h</div>; }\n`;
    const about = `export function About(props: {}) { return <div>a</div>; }\n`;
    const pagesHomeFirst = `export function Home(props: {}) { return <div>h</div>; }
export function About(props: {}) { return <div>a</div>; }
`;
    const pagesAboutFirst = `export function About(props: {}) { return <div>a</div>; }
export function Home(props: {}) { return <div>h</div>; }
`;
    const twoFile = [
      [
        { path: "app/home.tsx", source: home },
        { path: "app/about.tsx", source: about },
      ],
      [
        { path: "app/about.tsx", source: about },
        { path: "app/home.tsx", source: home },
      ],
    ] as const;
    const oneFile = [
      [{ path: "app/pages.tsx", source: pagesHomeFirst }],
      [{ path: "app/pages.tsx", source: pagesAboutFirst }],
    ] as const;
    const refuse = async (
      files: ReadonlyArray<{ readonly path: string; readonly source: string }>,
    ) => {
      const project = await projectOf(files);
      let caught: unknown;
      try {
        clientInputForRevision({ routing: undefined, project, projectId: "todo" });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(ClientAmbiguousClientEntryError);
      const err = caught as ClientAmbiguousClientEntryError;
      expect(err.kind).toBe(CLIENT_AMBIGUOUS_CLIENT_ENTRY_KIND);
      expect(err.code).toBe(CLIENT_AMBIGUOUS_ENTRY_CODE);
      expect(err.fault).toBe("user");
      expect(err.repair.id).toBe("name-the-client-entry");
      return err.repair.params.candidates;
    };
    const twoA = await refuse(twoFile[0]);
    const twoB = await refuse(twoFile[1]);
    expect(twoA).toEqual(twoB);
    expect(twoA).toEqual(["app/about.tsx#About", "app/home.tsx#Home"]);
    const oneA = await refuse(oneFile[0]);
    const oneB = await refuse(oneFile[1]);
    expect(oneA).toEqual(oneB);
    expect(oneA).toEqual(["app/pages.tsx#About", "app/pages.tsx#Home"]);
  });

  it("emits an exact project-relative import table and an export-preserving namespace", async () => {
    const project = await projectOf([
      {
        path: "app/lazy.tsx",
        source: `export const answer = 42;
export function LazyPage(props: {}) { return <div>{answer}</div>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) {
  const load = () => import("./lazy");
  return <button onClick={load}>load</button>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input.authoredImportTables).toHaveLength(1);
    expect(input.authoredImportTables![0]!.importer).toBe("app/main.tsx");
    expect(input.authoredImportTables![0]!.entries).toEqual([
      {
        authoredSpecifier: "./lazy",
        target: {
          kind: "project-namespace",
          namespaceId: input.projectNamespaces![0]!.namespaceId,
        },
      },
    ]);
    expect(input.projectNamespaces![0]!.path).toBe("app/lazy.tsx");
    expect(input.projectNamespaces![0]!.exports.map((entry) => entry.authored)).toEqual([
      "LazyPage",
      "answer",
    ]);
    // A component export names its slot; another export, its emitted scope name.
    expect(input.projectNamespaces![0]!.exports.map((entry) => entry.emitted)).toEqual([
      "app/lazy.tsx#LazyPage",
      expect.stringMatching(/^answer\$[0-9a-f]+$/u),
    ]);
    const emitted = await emitWithFrozenLibrary(input);
    const code = new TextDecoder().decode(emitted.cold.bytes);
    expect(code).toContain('_$ref("app/lazy.tsx#<module-scope>")');

    // The namespace is the target's path, not its content: an edit inside the target leaves the
    // importer's table, and so the bytes of the declaration that holds the `import()`, alone.
    const edited = await projectOf([
      {
        path: "app/lazy.tsx",
        source: `export const answer = 43;
export function LazyPage(props: {}) { return <p>{answer}</p>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) {
  const load = () => import("./lazy");
  return <button onClick={load}>load</button>;
}
`,
      },
    ]);
    expect(edited.files.find((file) => file.path === "app/lazy.tsx")!.nf.id).not.toBe(
      project.files.find((file) => file.path === "app/lazy.tsx")!.nf.id,
    );
    const editedInput = clientInputForRevision({
      routing: undefined,
      project: edited,
      projectId: "todo",
    });
    expect(editedInput.projectNamespaces![0]!.namespaceId).toBe(
      input.projectNamespaces![0]!.namespaceId,
    );
    expect(editedInput.authoredImportTables).toEqual(input.authoredImportTables);
    expect((await emitWithFrozenLibrary(editedInput)).authoredImportTables[0]!.tableId).toBe(
      emitted.authoredImportTables[0]!.tableId,
    );
  });

  it("joins an explicit-extension import and a barrel import at their routed specifiers", async () => {
    const project = await projectOf([
      {
        path: "app/api.ts",
        source: `export const helper = "helper";
export const other = "other";
`,
      },
      { path: "app/labels.ts", source: `export { caption } from "./caption";\n` },
      { path: "app/caption.ts", source: `export const caption = "caption";\n` },
      {
        path: "app/main.tsx",
        source: `import { helper } from "./api.ts";
import { caption } from "./labels";
export function App(props: {}) {
  const load = () => import("../app/api.ts");
  return <button onClick={load}>{helper} {caption}</button>;
}
`,
      },
    ]);
    const main = project.files.find((file) => file.path === "app/main.tsx")!;
    expect(main.imports.map((row) => row.specifier)).toEqual(["./api.ts", "./caption.ts"]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input.foreignSpecifiers).toEqual([]);
    expect(input.fileRemaps?.get("app/main.tsx")?.has("helper")).toBe(true);
    expect(input.fileRemaps?.get("app/main.tsx")?.has("caption")).toBe(true);
    const api = input.projectNamespaces!.find((row) => row.path === "app/api.ts")!;
    expect(input.authoredImportTables![0]!.entries).toEqual([
      {
        authoredSpecifier: "../app/api.ts",
        target: { kind: "project-namespace", namespaceId: api.namespaceId },
      },
      {
        authoredSpecifier: "./api.ts",
        target: { kind: "project-namespace", namespaceId: api.namespaceId },
      },
      {
        authoredSpecifier: "./caption.ts",
        target: {
          kind: "project-namespace",
          namespaceId: input.projectNamespaces!.find((row) => row.path === "app/caption.ts")!
            .namespaceId,
        },
      },
    ]);
    // The barrel statement's own target takes no entry: its namespace would omit `caption`, so a
    // computed import() of `./labels.ts` refuses at the broker rather than resolving `{}`.
    expect(input.projectNamespaces!.some((row) => row.path === "app/labels.ts")).toBe(false);
    // The static row resolves only `helper`; the literal import() row resolves the whole roster.
    expect(api.exports.map((entry) => entry.authored)).toEqual(["helper", "other"]);
    const code = new TextDecoder().decode((await emitWithFrozenLibrary(input)).cold.bytes);
    expect(code).not.toContain("./api.ts");
    expect(code).not.toContain("./labels");
  });

  it("computed import values can select only compile-known static and literal targets", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
export function App(props: {}) {
  const [choice, setChoice] = createSignal("solid-js");
  const load = () => import(choice());
  return <button onClick={load}>load</button>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input.authoredImportTables![0]!.entries).toEqual([
      {
        authoredSpecifier: "solid-js",
        target: { kind: "module", specifier: "solid-js" },
      },
    ]);
  });

  it("authenticates the immutable target roster; an unused import's target is module identity", async () => {
    const source = (specifier: string) => `import { unused } from ${JSON.stringify(specifier)};
export function App(props: { target: string }) {
  const load = () => import(props.target);
  return <button onClick={load}>load</button>;
}
`;
    const a = await projectOf([{ path: "app/main.tsx", source: source("solid-js") }]);
    const b = await projectOf([{ path: "app/main.tsx", source: source("@solid-primitives/refs") }]);
    // An import statement is an NF node whether or not its binding is used.
    expect(a.files[0]!.nf.id).not.toBe(b.files[0]!.nf.id);
    const tableA = clientInputForRevision({
      routing: undefined,
      project: a,
      projectId: "same-image",
    }).authoredImportTables![0]!;
    const tableB = clientInputForRevision({
      routing: undefined,
      project: b,
      projectId: "same-image",
    }).authoredImportTables![0]!;
    expect(tableA.importerIdentity).not.toBe(tableB.importerIdentity);
    expect(Object.isFrozen(tableA)).toBe(true);
    expect(Object.isFrozen(tableA.entries)).toBe(true);
    expect(Object.isFrozen(tableA.entries[0])).toBe(true);
    expect(Object.isFrozen(tableA.entries[0]!.target)).toBe(true);
    const [emittedA, emittedB] = await Promise.all([
      emitWithFrozenLibrary(
        clientInputForRevision({ routing: undefined, project: a, projectId: "same-image" }),
      ),
      emitWithFrozenLibrary(
        clientInputForRevision({ routing: undefined, project: b, projectId: "same-image" }),
      ),
    ]);
    expect(emittedA.authoredImportTables[0]!.tableId).not.toBe(
      emittedB.authoredImportTables[0]!.tableId,
    );
    expect(emittedA.authoredImportTables[0]!.tableId).toMatch(/^ait:sha256:[0-9a-f]{64}$/);
    expect(Object.isFrozen(emittedA.authoredImportTables[0]!.entries[0]!.target)).toBe(true);
  });

  it("a literal admitted ecosystem import is represented as a module target", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) {
  const load = () => import("@solid-primitives/refs");
  return <button onClick={load}>load</button>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input.foreignSpecifiers).toContain("@solid-primitives/refs");
    expect(input.authoredImportTables![0]!.entries[0]).toEqual({
      authoredSpecifier: "@solid-primitives/refs",
      target: { kind: "module", specifier: "@solid-primitives/refs" },
    });
  });

  it("an authenticated URL target is carried without becoming executable source", async () => {
    const hash = `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const authenticatedModules = new Map([
      [
        "https://cdn.example.test/widget.js",
        {
          url: `/m/${hash.replace(":", "-")}.js`,
          hash,
          bytes: new TextEncoder().encode("export const widget = true;"),
          map: new Uint8Array(),
        },
      ],
    ]);
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) {
  const load = () => import("https://cdn.example.test/widget.js");
  return <button onClick={load}>load</button>;
}
`,
      },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      authenticatedModules,
    });
    expect(input.authenticatedModules).toBe(authenticatedModules);
    expect(input.authoredImportTables![0]!.entries[0]!.target).toEqual({
      kind: "module",
      specifier: "https://cdn.example.test/widget.js",
    });
  });

  it("a later handler still reads the component-local let cell assigned by a ref callback", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
export function App() {
  const [title, setTitle] = createSignal("");
  let input: HTMLInputElement | undefined;
  function addTodo() {
    setTitle(input?.value ?? "");
  }
  return <form onSubmit={addTodo}>
    <input ref={(element) => { input = element; }} />
    <button type="submit">Add</button>
    <span>{title()}</span>
  </form>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    const app = input.declarations.find((decl) => decl.def === "app/main.tsx#App")!;
    expect(app.source).toContain("let input");
    expect(app.source).toContain("function addTodo");
    expect(app.source).toContain('setTitle(input?.value ?? "")');
    expect(app.source).toContain("ref={(element) =>");
  });

  it("native timers and sensor calls remain ordinary compiled-client source", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `import { onCleanup } from "solid-js";
export function App(props: {}) {
  const timer = setTimeout(() => {}, 1);
  const media = matchMedia("(prefers-reduced-motion)");
  onCleanup(() => clearTimeout(timer));
  return <div>{media.matches ? "reduced" : "full"}</div>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    const source = input.declarations.find((decl) => decl.def === "app/main.tsx#App")!.source;
    expect(source).toContain("setTimeout");
    expect(source).toContain("matchMedia");
    expect(source).toContain("clearTimeout");
  });
});

describe("generated Helm root", () => {
  const APP = [
    {
      path: "app/main.tsx",
      source: "export function App() { return <main>ready</main>; }\n",
    },
  ];

  it("is off by default: the authored entry stays executable", async () => {
    const input = clientInputForRevision({
      routing: undefined,
      project: await projectOf(APP),
      projectId: "helm-off",
    });
    expect(input.entry).toBe("app/main.tsx#App");
    expect(input.foreignSpecifiers).not.toContain("karst/helm");
    expect(input.declarations.some((row) => row.def.endsWith("#host-helm-root"))).toBe(false);
  });

  it("wraps the authored entry as HelmRoot(App) without a Router tree", async () => {
    const input = clientInputForRevision({
      routing: undefined,
      project: await projectOf(APP),
      projectId: "helm-on",
      helmRoot: true,
    });
    expect(input.entry).toBe("helm-on#host-helm-root");
    expect(input.entryCarrier).toBe("app/main.tsx#App");
    expect(input.foreignSpecifiers).toContain("karst/helm");
    const root = input.declarations.at(-1)!;
    expect(root).toMatchObject({ def: "helm-on#host-helm-root", placement: "initializer" });
    expect(root.source).toContain('from "karst/helm"');
    expect(root.source).toContain(
      '_$define("helm-on#host-helm-root", _$createHelmRoot(_$ref("app/main.tsx#App"), _$containRootFault, _$rootClientOnly))',
    );

    const library: EmittedModule = Object.freeze({
      bytes: new Uint8Array(),
      hash: "test-library",
      url: "https://karst.test/library.js",
      map: new Uint8Array(),
    });
    const ecosystem: EmittedModule = Object.freeze({
      bytes: new Uint8Array(),
      hash: "test-ecosystem",
      url: "https://karst.test/ecosystem.js",
      map: new Uint8Array(),
    });
    const requested: string[][] = [];
    const emitted = await emitRevisionCore(input, library, async (options) => {
      requested.push([...options.specifiers]);
      return ecosystem;
    });
    const cold = new TextDecoder().decode(emitted.cold.bytes);
    expect(requested).toEqual([["karst/helm"]]);
    expect(cold).toContain('_$define("helm-on#host-helm-root"');
    // The runtime's fault port and the library's client-only primitive reach the
    // root as the merged module's last register parameters, in that order.
    expect(cold).toMatch(
      /function _\$registerClientModule\([^)]*_\$containRootFault, _\$rootClientOnly\)/u,
    );
    expect(cold).toContain("client._$containRootFault, client._$rootClientOnly)");
    expect(cold).toContain(ecosystem.url);
    expect(cold).not.toContain('"karst/helm"');
  });
});
