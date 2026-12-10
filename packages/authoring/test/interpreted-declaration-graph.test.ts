import { projectExportRowsV1 } from "@karst/nf-transform";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  deriveNfProjections,
  nfDeclarationEdges,
  nfDeclarationGraphCold,
  nfResolutionOfProject,
  programInlineServerView,
  type NfDeclarationGraph,
} from "@karst/nf-interpreter";
import type { CrossHostLinkRequirement, NfProjectEnvelope } from "@karst/nf-core";

import {
  identityCallersV1,
  interpretedGraphRowsV1,
  serverIdentityIndexV1,
  serverIdentityKeyV1,
  staleServerIdentitiesV1,
  updateServerIdentityIndexV1,
  type IdentityRowsV1,
} from "../src/interpreted-successor";
import { deriveProject } from "../src/project-derive";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

/** The preparer's derivation of `sources` as an NF envelope. */
async function envelopeOf(
  sources: Readonly<Record<string, string>>,
  autoRepair = false,
): Promise<NfProjectEnvelope> {
  const project = await deriveProject(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
    {
      routing: undefined,
      artifactPins: { programId: "graph-oracle", activationId: "graph-oracle" },
      ...(autoRepair ? { autoRepair } : {}),
    },
  );
  return {
    files: project.files.map((file) => ({
      path: file.path,
      module: file.module.nf,
      imports: file.imports,
    })),
    exports: projectExportRowsV1(
      project.files.map((file) => ({ path: file.path, nf: file.module.nf })),
    ),
  };
}

/** The fact-index graph over `paths` of `project`. */
function warmGraph(project: NfProjectEnvelope, paths: readonly string[]): NfDeclarationGraph {
  const modules = new Map(project.files.map((file) => [file.path, file.module]));
  const imports = new Map(project.files.map((file) => [file.path, file.imports]));
  const facts = {
    module: (path: string) => modules.get(path),
    imports: (path: string) => imports.get(path),
    resolution: nfResolutionOfProject(project),
  };
  return {
    modules: new Map([...paths].sort().map((path) => [path, interpretedGraphRowsV1(facts, path)])),
  };
}

/** Nodes (label, flags, node id) and edges of a graph, for the oracle comparison. */
function shapeOf(graph: NfDeclarationGraph) {
  return {
    nodes: [...graph.modules.values()].flatMap((module) =>
      module.nodes.map((node) => [
        node.label,
        node.nodeId,
        node.names.join(","),
        node.cellKind,
        node.serverRoot,
        node.callableServerRoot,
        node.exported,
      ]),
    ),
    edges: nfDeclarationEdges(graph),
  };
}

/** Oracle: the fact-index graph equals the `freeModuleReferences` graph, every module interpreted. */
function expectOracle(project: NfProjectEnvelope, paths = project.files.map((file) => file.path)) {
  const cold = nfDeclarationGraphCold({
    project,
    interpretedModulePaths: paths,
    serverPartitionId: "nf",
  });
  if (!cold.ok) throw new Error(JSON.stringify(cold.diagnostics));
  const warm = warmGraph(project, paths);
  expect(shapeOf(warm)).toEqual(shapeOf(cold.graph));
  return shapeOf(cold.graph);
}

describe("declaration graph oracle", () => {
  it("an alias const is an edge to the alias, not to its initializer", async () => {
    const project = await envelopeOf({
      "app/ops.ts":
        'import { helper } from "./tools"; const run = helper; export function load() { "use server"; return run(); }',
      "app/tools.ts":
        "export function helper() { return 1; } export function spare() { return 2; }",
    });
    const { edges } = expectOracle(project);
    expect(edges).toEqual([
      ["app/ops.ts#load", "run", "app/ops.ts#run"],
      ["app/ops.ts#run", "helper", "app/tools.ts#helper"],
    ]);
  });

  it("component tags, dotted tags and returned calls are edges; intrinsic tags and props are not", async () => {
    const project = await envelopeOf({
      "app/page.tsx": `import { Badge, Ctx } from "./parts";
import { Show } from "solid-js";
function label(text: string) { return text.toUpperCase(); }
export function Page(props: { on: boolean; text: string }) {
  return <Ctx.Provider value={1}><Show when={props.on}><Badge text={label(props.text)} /></Show><div>{props.text}</div></Ctx.Provider>;
}
export function Wrapped() { return Page({ on: true, text: "x" }); }`,
      "app/parts.tsx": `import { createContext } from "solid-js";
export const Ctx = createContext(0);
export function Badge(props: { text: string }) { return <b>{props.text}</b>; }`,
    });
    const { edges } = expectOracle(project);
    expect(edges).toEqual([
      ["app/page.tsx#Page", "Badge", "app/parts.tsx#Badge"],
      ["app/page.tsx#Page", "Ctx", "app/parts.tsx#Ctx"],
      ["app/page.tsx#Page", "label", "app/page.tsx#label"],
      ["app/page.tsx#Wrapped", "Page", "app/page.tsx#Page"],
    ]);
  });

  it("parameters, nested bindings, block-scoped shadows and recursion add no edge", async () => {
    const project = await envelopeOf({
      "app/a.ts": `export const value = 1;
export const ready = true;
export function count(value: number): number { return value > 0 ? count(value - 1) : 0; }
export function nested() { const value = 2; return [1].map((value) => value + 1)[0] + value; }
if (ready) { const value = 3; console.log(value); }
export function user() { return value; }`,
    });
    const { edges } = expectOracle(project);
    expect(edges).toEqual([
      ["app/a.ts#statement:4", "ready", "app/a.ts#ready"],
      ["app/a.ts#user", "value", "app/a.ts#value"],
    ]);
  });

  it("an import through a barrel binds the declaring module; a re-export statement is no node", async () => {
    const project = await envelopeOf({
      "app/barrel.ts": 'export { helper, other } from "./tools";',
      "app/tools.ts":
        "export function helper() { return 1; } export function other() { return 2; }",
      "app/ops.ts":
        'import { helper, other as renamed } from "./barrel"; export function load() { "use server"; return helper() + renamed(); }',
    });
    const { nodes, edges } = expectOracle(project);
    expect(nodes.filter((node) => String(node[0]).startsWith("app/barrel.ts#"))).toEqual([]);
    expect(edges).toEqual([
      ["app/ops.ts#load", "helper", "app/tools.ts#helper"],
      ["app/ops.ts#load", "renamed", "app/tools.ts#other"],
    ]);
  });

  it("a Router wrapper names its package handle and adds no edge", async () => {
    const project = await envelopeOf({
      "app/data.ts": `import { query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { listTasks } from "./ops";
export const tasks = withLiveRefresh(query(listTasks, "tasks"));`,
      "app/ops.ts":
        'import { GET } from "@solidjs/web/server-functions"; export const listTasks = GET(async () => { "use server"; return []; });',
    });
    expectOracle(project);
  });

  it("an inline server site belongs to its reserved root in a program view", async () => {
    const authored = await envelopeOf({
      "app/panel.tsx": `import { remove } from "karst/db";
import { audit } from "./audit";
function clientOnly() { return 1; }
export function Panel(props: { rowId: string }) {
  return <button onClick={() => (async (id: string) => { "use server"; await remove({ collection: "projects", id }); return audit(id); })(props.rowId) + clientOnly()}>x</button>;
}`,
      "app/audit.ts": "export function audit(id: string) { return id; }",
    });
    const view = programInlineServerView(authored.files, ["app/panel.tsx", "app/audit.ts"]);
    if (!view.ok) throw new Error(JSON.stringify(view.diagnostics));
    const project = { ...authored, files: view.files };
    const { edges } = expectOracle(project);
    const reserved = edges.find(([from]) => from.startsWith("app/panel.tsx#$karstInline_"))![0];
    expect(edges).toEqual(
      [
        ["app/panel.tsx#Panel", "clientOnly", "app/panel.tsx#clientOnly"],
        ["app/panel.tsx#Panel", reserved.slice("app/panel.tsx#".length), reserved],
        [reserved, "audit", "app/audit.ts#audit"],
      ].sort((left, right) =>
        left[0]! < right[0]! ? -1 : left[0]! > right[0]! ? 1 : left[1]! < right[1]! ? -1 : 1,
      ),
    );
    // Without the view the site is part of the enclosing statement, as the cold walk reads it.
    expectOracle(authored);
  });

  it("matches on the application placement corpus", async () => {
    const corpus: readonly Readonly<Record<string, string>>[] = [
      {
        "app/both.tsx":
          'import { nativeValue } from "./native"; let n = 0; function increment() { n += 1; return nativeValue(n); } export function load() { "use server"; return increment(); } export default function App() { return <p>{increment()}</p>; }',
        "app/native.ts": '"use esm"; export function nativeValue(n: number) { return n; }',
      },
      {
        "app/tool.tsx":
          '"use interpreter"; import { Badge } from "./badge"; export function greetTool() { "use server"; return "hello"; } export function Tool() { return <Badge />; }',
        "app/badge.tsx": '"use esm"; export function Badge() { return <p>native</p>; }',
      },
      {
        "app/main.tsx":
          '"use esm"; import { load, helper } from "./mixed"; export default function App() { return <button onClick={() => load()}>{helper()}</button>; }',
        "app/mixed.ts":
          'export function load() { "use server"; return helper(); } export function helper() { return 7; }',
      },
      {
        "app/ops.ts":
          'import { nativeValue } from "./native"; import { currentUser } from "karst/auth"; export async function load(n: number) { "use server"; return nativeValue(n) + currentUser().id; } export function ping() { "use server"; return 1; }',
        "app/native.ts": '"use esm"; export function nativeValue(n: number) { return n; }',
        "app/page.tsx":
          'import { load, ping } from "./ops"; export function Page() { return <button onClick={() => load(ping())}>go</button>; }',
      },
    ];
    for (const files of corpus) expectOracle(await envelopeOf(files));
  });

  it("matches on every application fixture of the repository", async () => {
    let checked = 0;
    const unnormalized: string[] = [];
    for (const [name, sources] of applicationCorpora()) {
      // A directory of alternative revisions (two files exporting one name) is checked per file,
      // each beside the directory's schema.
      const schema = Object.entries(sources).filter(([path]) => /(^|\/)schema\.tsx?$/u.test(path));
      const candidates = [
        [name, sources] as const,
        ...Object.entries(sources).map(
          ([path, source]) =>
            [`${name}:${path}`, Object.fromEntries([...schema, [path, source]])] as const,
        ),
      ];
      let normalized = false;
      for (const [candidate, files] of candidates) {
        let project: NfProjectEnvelope;
        try {
          project = await envelopeOf(files, true);
        } catch {
          if (candidate === name) continue;
          unnormalized.push(candidate);
          continue;
        }
        expectOracle(project);
        checked += 1;
        normalized = true;
        if (candidate === name) break;
      }
      if (!normalized) unnormalized.push(name);
    }
    expect(unnormalized).toEqual(EXPECTED_UNNORMALIZED);
    expect(checked).toBeGreaterThanOrEqual(40);
  }, 60_000);
});

describe("server identities by reverse reachability", () => {
  const SOURCES = {
    "app/ops.ts": `import { format } from "./util";
export function load() { "use server"; return helperA() + format(1); }
export function save() { "use server"; return helperB(); }
function helperA() { return 1; }
function helperB() { return 2; }`,
    "app/util.ts": "export function format(n: number) { return String(n); }",
    "app/page.tsx":
      'import { load } from "./ops";\nexport function Page() { return <button onClick={() => load()}>go</button>; }',
    "app/other.tsx":
      'import { save } from "./ops";\nexport function Other() { return <i onClick={() => save()}>x</i>; }',
  };
  const PATHS = Object.keys(SOURCES);

  /** Client units' identity rows from the derivation's cross-host rows (what unit preparation copies). */
  function unitsOf(links: readonly CrossHostLinkRequirement[]) {
    return PATHS.filter((path) => path.endsWith(".tsx")).map(
      (path): readonly [string, IdentityRowsV1] => [
        path,
        {
          projection: "client",
          crossHost: links
            .filter((row) => row.importingModulePath === path)
            .map(({ importingModulePath: _importingModulePath, ...row }) => ({
              ...row,
              call: { kind: "program" as const },
            })),
          operations: [],
          queries: [],
        },
      ],
    );
  }

  it("a helper body edit changes the entries reaching it and re-prepares only their callers", async () => {
    const before = await envelopeOf(SOURCES);
    const graph = warmGraph(before, PATHS);
    const base = deriveNfProjections(graph, { serverPartitionId: "nf" });
    if (!base.ok) throw new Error(JSON.stringify(base.diagnostics));
    const index = serverIdentityIndexV1(unitsOf(base.projections.crossHostLinks));

    const after = await envelopeOf({
      ...SOURCES,
      "app/ops.ts": SOURCES["app/ops.ts"].replace("return 1;", "return 3;"),
    });
    // Rows are rebuilt for the edited module only; every other module keeps its rows object.
    const modules = new Map(after.files.map((file) => [file.path, file.module]));
    const imports = new Map(after.files.map((file) => [file.path, file.imports]));
    const facts = {
      module: (path: string) => modules.get(path),
      imports: (path: string) => imports.get(path),
      resolution: nfResolutionOfProject(after),
    };
    const changed = after.files
      .filter(
        (file) => file.module.id !== before.files.find((row) => row.path === file.path)!.module.id,
      )
      .map((file) => file.path);
    expect(changed).toEqual(["app/ops.ts"]);
    const successor = deriveNfProjections(
      {
        modules: new Map(
          [...graph.modules].map(([path, rows]) => [
            path,
            changed.includes(path) ? interpretedGraphRowsV1(facts, path) : rows,
          ]),
        ),
      },
      { serverPartitionId: "nf", previous: base.state },
    );
    if (!successor.ok) throw new Error(JSON.stringify(successor.diagnostics));
    const cold = nfDeclarationGraphCold({
      project: after,
      interpretedModulePaths: PATHS,
      serverPartitionId: "nf",
    });
    if (!cold.ok) throw new Error(JSON.stringify(cold.diagnostics));
    const expected = deriveNfProjections(cold.graph, { serverPartitionId: "nf" });
    if (!expected.ok) throw new Error(JSON.stringify(expected.diagnostics));
    // Incremental entry ids equal the cold ones.
    expect(successor.projections).toEqual(expected.projections);

    expect(successor.changes).toMatchObject({
      walked: false,
      digested: ["app/ops.ts#load"],
      crossHost: ["app/page.tsx"],
    });
    const entryKeys = (projections: {
      readonly serverEntries: readonly { readonly entryId: string }[];
    }) => projections.serverEntries.map((row) => serverIdentityKeyV1.entry(row.entryId));
    const stale = staleServerIdentitiesV1(
      entryKeys(base.projections),
      new Set(entryKeys(successor.projections)),
    );
    expect(stale).toEqual([
      serverIdentityKeyV1.entry(
        base.projections.serverEntries.find((row) => row.localName === "load")!.entryId,
      ),
    ]);
    // Only the caller of the changed entry; the other importer of the edited module calls an unchanged one.
    expect(identityCallersV1(index, stale)).toEqual(["app/page.tsx"]);
    // After the caller is prepared again, the index names the new id.
    const next = updateServerIdentityIndexV1(
      index,
      unitsOf(successor.projections.crossHostLinks).filter(([path]) => path === "app/page.tsx"),
    );
    expect(identityCallersV1(next, stale)).toEqual([]);
    expect(
      identityCallersV1(next, [serverIdentityKeyV1.entry(successor.changes.entries[0]!.after!)]),
    ).toEqual(["app/page.tsx"]);
  });

  it("application operation and query ids name their stub rows' callers; a stale id finds exactly them", () => {
    const unit = (
      operations: readonly string[],
      queries: readonly (readonly [string, string])[],
    ): IdentityRowsV1 => ({
      projection: "client",
      crossHost: [],
      operations: operations.map((id) => ({
        serverReferenceId: id,
        binding: { serverReferenceId: id },
      })),
      queries: queries.map(([queryId, queryVersion]) => ({
        querySiteId: "s",
        queryId,
        queryVersion,
        sourceServerReferenceId: "r",
        routerKey: "k",
        contract: { arguments: null, result: null },
        declarationNodeId: "d",
        callNodeId: "c",
        constructorSlot: "x#query",
      })),
    });
    const index = serverIdentityIndexV1([
      ["a.tsx", unit(["ref-1"], [["q-1", "v-1"]])],
      ["b.tsx", unit(["ref-1", "ref-2"], [])],
      ["c.tsx", unit([], [["q-1", "v-1"]])],
      ["s.ts", { ...unit(["ref-1"], []), projection: "server" }],
    ]);
    const before = new Set([
      ...["ref-1", "ref-2"].map(serverIdentityKeyV1.operation),
      serverIdentityKeyV1.query("q-1", "v-1"),
    ]);
    // A reachable body edit changes the query version; the reference ids stay.
    const after = new Set([
      ...["ref-1", "ref-2"].map(serverIdentityKeyV1.operation),
      serverIdentityKeyV1.query("q-1", "v-2"),
    ]);
    const stale = staleServerIdentitiesV1(before, after);
    expect(stale).toEqual([serverIdentityKeyV1.query("q-1", "v-1")]);
    expect(identityCallersV1(index, stale)).toEqual(["a.tsx", "c.tsx"]);
    expect(identityCallersV1(index, [serverIdentityKeyV1.operation("ref-2")])).toEqual(["b.tsx"]);
    // A server unit names nothing; a removed unit leaves no caller; the update copies.
    expect(index.named.has("s.ts")).toBe(false);
    expect(
      identityCallersV1(updateServerIdentityIndexV1(index, [["b.tsx", null]]), [
        serverIdentityKeyV1.operation("ref-2"),
      ]),
    ).toEqual([]);
    expect(identityCallersV1(index, [serverIdentityKeyV1.operation("ref-2")])).toEqual(["b.tsx"]);
  });
});

/**
 * Refusal fixtures and partial sources that do not normalize standalone (KST_UNSUPPORTED_SOURCE_FORM unsupported
 * syntax or effects slice, KST_INVALID_JSX_ATTRIBUTE_OR_CHILD, KST_UNRESOLVED_IMPORT unresolved or unclassified imports, KST_RESERVED_BINDING_NAME).
 */
const EXPECTED_UNNORMALIZED: readonly string[] = [
  "packages/authoring/test/fixtures/generic-new:src/operations.tsx",
  "packages/project-service/test/fixtures:src/covered-commented-app.tsx",
  "packages/project-service/test/fixtures",
  // Written for `src/routes/index.tsx` (its `../operations` import); this corpus mounts it at `src/`.
  "packages/project-service/test/fixtures/jsx-promise-read:src/index.tsx",
  "packages/project-service/test/fixtures/jsx-promise-read/volunteer-rota:src/index.tsx",
  "packages/nf-transform/test/fixtures/cc2/component-destructured/app:main.tsx",
  "packages/nf-transform/test/fixtures/cc3/invalid:component-named-show.tsx",
  "packages/nf-transform/test/fixtures/cc3/invalid",
  "packages/nf-transform/test/fixtures/rung15/invalid:logical-assign-in-expr.tsx",
  "packages/nf-transform/test/fixtures/type-corpus:references.ts",
];

/**
 * Every application fixture: each directory of `*.ts(x).txt` sources under the daemon and
 * project-service fixtures (mounted at `src/`; `<stage>-App.tsx` / `<stage>-operations.tsx`
 * revisions become one project per stage) and each directory of `.ts(x)` sources under the nf
 * fixtures.
 */
function applicationCorpora(): ReadonlyMap<string, Readonly<Record<string, string>>> {
  const corpora = new Map<string, Record<string, string>>();
  const add = (name: string, path: string, source: string) => {
    const corpus = corpora.get(name) ?? {};
    corpus[path] = source;
    corpora.set(name, corpus);
  };
  const walk = (dir: string, visit: (file: string) => void) => {
    for (const entry of readdirSync(dir).sort()) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path, visit);
      else visit(path);
    }
  };
  const textSources = new Map<string, Map<string, string>>();
  for (const base of [
    "packages/authoring/test/fixtures",
    "packages/project-service/test/fixtures",
  ]) {
    walk(join(ROOT, base), (file) => {
      const match = /\/([^/]+\.tsx?)\.txt$/u.exec(file);
      if (match === null) return;
      const dir = relative(ROOT, join(file, ".."));
      textSources.set(
        dir,
        (textSources.get(dir) ?? new Map()).set(match[1]!, readFileSync(file, "utf8")),
      );
    });
  }
  // The recovered tracker revisions run beside the abstract-value-keys operations and schema, as in
  // `compiled-control-fallbacks.test.ts`.
  const tracker = textSources.get("packages/authoring/test/fixtures/recovered-tracker");
  const support = textSources.get(
    "packages/project-service/test/fixtures/abstract-value-keys/1ab197",
  );
  if (tracker !== undefined && support !== undefined) {
    for (const [name, source] of support) if (name !== "App.tsx") tracker.set(name, source);
  }
  for (const [dir, files] of textSources) {
    const stages = new Set(
      [...files.keys()].flatMap((name) => /^(.+)-(App|operations)\.tsx$/u.exec(name)?.[1] ?? []),
    );
    if (stages.size === 0) {
      for (const [name, source] of files) add(dir, `src/${name}`, source);
      continue;
    }
    for (const stage of stages) {
      for (const [name, source] of files) {
        const staged = /^(.+)-(App|operations)\.tsx$/u.exec(name);
        if (staged === null) add(`${dir}:${stage}`, `src/${name}`, source);
        else if (staged[1] === stage) add(`${dir}:${stage}`, `src/${staged[2]}.tsx`, source);
      }
    }
  }
  walk(join(ROOT, "packages/nf-transform/test/fixtures"), (file) => {
    if (!/\.tsx?$/u.test(file) || file.endsWith(".d.ts")) return;
    // A whole project rooted above `src/` (catalog imports, records), exercised by the NF
    // round-trip test with its own project setup, not a directory of standalone modules.
    if (file.includes("/catalog-heavy-page/")) return;
    const dir = join(file, "..");
    add(relative(ROOT, dir), relative(dir, file), readFileSync(file, "utf8"));
  });
  return corpora;
}
