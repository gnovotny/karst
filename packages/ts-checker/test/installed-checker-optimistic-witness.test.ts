import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import ts from "@typescript/typescript6";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  installedCheckerProjectDialectV1,
  installedCheckerVerdictProofAuthorityV1,
  createInstalledCheckerVerdictBackendV1,
  INSTALLED_CHECKER_WITNESS_RENDERER_REVISION,
  type ComponentResultTarget,
  type InstalledCheckerAuthorityV1,
  type InstalledCheckerVerdictBackendV1,
  type InstalledCheckerVerdictProofV1,
  type InstalledTypeCheckerV1,
  type OptimisticCheckTargetV1,
  type OptimisticDeclaredContractV1,
  type OptimisticLiteralV1,
  type OptimisticPredictionV1,
  type OptimisticSourceSpanV1,
  type OptimisticTermV1,
  type OptimisticViewShapeV1,
  type VerdictDiagnostic,
} from "../src/index";
import { CHECKERS, checkerCompilerAuthority } from "./installed-checker-fixture";
import {
  attributeRenderedWitnessDiagnosticsV1,
  renderWitnessDocumentV1,
  validateOptimisticCheckTargetsV1,
} from "../src/witness-renderer";

// ---------------------------------------------------------------------------
// Installed authority: real solid-js, @solidjs/router, and karst/reactive-data declarations.

const REPO_ROOT = join(import.meta.dirname, "../../..");
// pnpm names the patched solid-js and @solidjs/web store entries by patch and peer hash; resolve
// each through a dependent. client-runtime's @solidjs/web peers on the kernel solid-js.
const SOLID_ROOT = realpathSync(join(REPO_ROOT, "packages/karst/node_modules/solid-js"));
const SIGNALS_ROOT = realpathSync(join(dirname(SOLID_ROOT), "@solidjs/signals"));
const WEB_ROOT = realpathSync(join(REPO_ROOT, "packages/client-runtime/node_modules/@solidjs/web"));
const SEROVAL_ROOT = realpathSync(join(WEB_ROOT, "../../seroval"));
const CSSTYPE_ROOT = realpathSync(join(WEB_ROOT, "../../csstype"));
const ROUTER_ROOT = realpathSync(join(REPO_ROOT, "packages/karst/node_modules/@solidjs/router"));
const REACTIVE_DATA_SOURCE = join(REPO_ROOT, "packages/karst/src/exports/reactive-data");

function sourceSha256(source: string): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(source).digest("hex")}`;
}

function emitReactiveDataDeclarations(): ReadonlyMap<string, string> {
  const program = ts.createProgram([join(REACTIVE_DATA_SOURCE, "index.ts")], {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    declaration: true,
    emitDeclarationOnly: true,
    skipLibCheck: true,
    types: [],
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
  });
  const emitted = new Map<string, string>();
  const result = program.emit(
    undefined,
    (_name, text, _bom, _error, sources) => {
      const source = sources?.[0]?.fileName;
      if (source === undefined || dirname(source) !== REACTIVE_DATA_SOURCE) {
        throw new Error(`unexpected reactive-data declaration source: ${String(source)}`);
      }
      emitted.set(basename(source).replace(/\.ts$/u, ".d.ts"), text);
    },
    undefined,
    true,
  );
  if (result.emitSkipped || result.diagnostics.length > 0)
    throw new Error("reactive-data declaration emit failed");
  return emitted;
}

function buildAuthority(
  root: string,
  checker: InstalledTypeCheckerV1,
): InstalledCheckerAuthorityV1 {
  const tree = join(root, "node_modules");
  const packageRoot = join(tree, "karst");
  mkdirSync(join(tree, "@solidjs"), { recursive: true });
  mkdirSync(join(packageRoot, "dist", "reactive-data"), { recursive: true });
  symlinkSync(SOLID_ROOT, join(tree, "solid-js"), "dir");
  symlinkSync(SIGNALS_ROOT, join(tree, "@solidjs", "signals"), "dir");
  symlinkSync(CSSTYPE_ROOT, join(tree, "csstype"), "dir");
  symlinkSync(SEROVAL_ROOT, join(tree, "seroval"), "dir");
  cpSync(WEB_ROOT, join(tree, "@solidjs", "web"), { recursive: true });
  symlinkSync(ROUTER_ROOT, join(tree, "@solidjs", "router"), "dir");
  writeFileSync(
    join(packageRoot, "package.json"),
    JSON.stringify({
      name: "karst",
      version: "0.0.0-test",
      type: "module",
      exports: {
        "./catalog": { types: "./catalog.d.ts", import: "./catalog.js" },
        "./db": { types: "./db.d.ts", import: "./db.js" },
        "./reactive-data": {
          types: "./dist/reactive-data/index.d.ts",
          import: "./dist/reactive-data/index.js",
        },
      },
    }),
  );
  writeFileSync(join(packageRoot, "catalog.js"), 'export const catalogVersion = "installed";\n');
  writeFileSync(
    join(packageRoot, "catalog.d.ts"),
    'export declare const catalogVersion: "installed";\n',
  );
  writeFileSync(join(packageRoot, "db.js"), "export {};\n");
  writeFileSync(join(packageRoot, "db.d.ts"), "export {};\n");
  for (const [name, text] of emitReactiveDataDeclarations()) {
    writeFileSync(join(packageRoot, "dist", "reactive-data", name), text);
  }

  return {
    ...checkerCompilerAuthority(checker),
    installedRoot: root,
    dependencyIdentity: `b3:${"7".repeat(52)}`,
    compilerIdentity: "test-compiler",
    fileRoutes: false,
    projectDialect: installedCheckerProjectDialectV1(""),
  };
}

// ---------------------------------------------------------------------------
// Closed target builders. Spans are located in the authored text, never computed by the renderer.

type Term = OptimisticTermV1;
const arg = (index: number, ...path: string[]): Term => ({ kind: "argument", index, path });
const lit = (value: OptimisticLiteralV1): Term => ({ kind: "literal", value });
const LIST: OptimisticViewShapeV1 = { kind: "list", key: "id" };
const NUMBER: OptimisticViewShapeV1 = { kind: "number" };

function nth(source: string, needle: string, occurrence = 0, from = 0): number {
  let at = from - 1;
  for (let index = 0; index <= occurrence; index += 1) {
    at = source.indexOf(needle, at + 1);
    if (at < 0) throw new Error(`fixture needle not found: ${needle}`);
  }
  return at;
}

function balanced(source: string, start: number): OptimisticSourceSpanV1 {
  const open = source[start]!;
  const close = open === "{" ? "}" : ")";
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    if (source[index] === open) depth += 1;
    else if (source[index] === close && (depth -= 1) === 0) return { start, end: index + 1 };
  }
  throw new Error("fixture is unbalanced");
}

function reference(source: string, start: number, text: string): { span: OptimisticSourceSpanV1 } {
  if (!source.startsWith(text, start)) {
    throw new Error(
      `fixture reference ${text} not at ${start}: ${source.slice(start, start + text.length)}`,
    );
  }
  return { span: { start, end: start + text.length } };
}

interface MappingSpec {
  readonly id: string;
  /** Which `withOptimism(` call in the document. */
  readonly call: number;
  /** Which `{ query: ` update element inside that call. */
  readonly update?: number;
  readonly action: string;
  readonly query: string;
  readonly shape: OptimisticViewShapeV1;
  readonly queryArguments?: readonly Term[];
  readonly predictions: readonly OptimisticPredictionV1[];
  readonly actionContract?: OptimisticDeclaredContractV1;
  readonly queryContract?: OptimisticDeclaredContractV1;
}

function mapping(path: string, source: string, spec: MappingSpec): OptimisticCheckTargetV1 {
  const call = nth(source, "withOptimism(", spec.call);
  const siteStart = nth(source, "{ query: ", spec.update ?? 0, call);
  const site = balanced(source, siteStart);
  return {
    kind: "mapping",
    targetId: spec.id,
    site,
    action: reference(source, call + "withOptimism(".length, spec.action),
    query: reference(source, siteStart + "{ query: ".length, spec.query),
    shape: spec.shape,
    queryArguments: spec.queryArguments ?? [],
    predictions: spec.predictions,
    ...(spec.actionContract === undefined ? {} : { actionContract: spec.actionContract }),
    ...(spec.queryContract === undefined ? {} : { queryContract: spec.queryContract }),
    diagnostic: {
      path,
      start: site.start,
      end: site.end,
      mapping: spec.id,
      action: spec.action,
      query: spec.query,
    },
  };
}

function view(
  path: string,
  source: string,
  spec: {
    id: string;
    call: number;
    query: string;
    shape: OptimisticViewShapeV1;
    queryContract?: OptimisticDeclaredContractV1;
  },
): OptimisticCheckTargetV1 {
  const start = nth(source, "createOptimisticView(", spec.call);
  const site = { start, end: balanced(source, start + "createOptimisticView".length).end };
  return {
    kind: "view",
    targetId: spec.id,
    site,
    query: reference(source, start + "createOptimisticView(".length, spec.query),
    shape: spec.shape,
    ...(spec.queryContract === undefined ? {} : { queryContract: spec.queryContract }),
    diagnostic: {
      path,
      start: site.start,
      end: site.end,
      mapping: spec.id,
      action: "",
      query: spec.query,
    },
  };
}

function sorted(targets: readonly OptimisticCheckTargetV1[]): readonly OptimisticCheckTargetV1[] {
  return [...targets].sort(
    (left, right) =>
      left.site.start - right.site.start || (left.targetId < right.targetId ? -1 : 1),
  );
}

// ---------------------------------------------------------------------------
// Retained backend driver: one accepted basis; every case is prepared, checked, and abandoned.

const MODEL = [
  'import { action, query } from "@solidjs/router";',
  'import { createOptimisticView, withOptimism } from "karst/reactive-data";',
  "",
  'export type Task = { id: number; title: string; done: boolean; votes: number; status: "open" | "closed"; note?: string };',
  "async function readTasks(projectId: number): Promise<Task[]> {",
  '  return [{ id: projectId, title: "", done: false, votes: 0, status: "open" }];',
  "}",
  "async function readCount(): Promise<number> { return 0; }",
  'export const tasks = query(readTasks, "tasks");',
  'export const count = query(readCount, "count");',
  'export const rename = action(async (id: number, title: string) => ({ id, title }), "rename");',
  'export const vote = action(async (id: number, by: number) => ({ id, by }), "vote");',
  'export const remove = action(async (id: number) => ({ id }), "remove");',
  'export const create = action(async (projectId: number, title: string) => ({ id: projectId, title }), "create");',
  "export const maybeCreate = action(",
  "  async (projectId: number, title: string): Promise<{ ok: true; id: number } | { ok: false }> =>",
  '    title === "" ? { ok: false } : { ok: true, id: projectId },',
  '  "maybeCreate",',
  ");",
  "",
].join("\n");

interface Doc {
  readonly path: string;
  readonly source: string;
  readonly targets?: readonly OptimisticCheckTargetV1[];
  readonly componentTargets?: readonly ComponentResultTarget[];
}

const roots: string[] = [];
const authorities = new Map<InstalledTypeCheckerV1, InstalledCheckerAuthorityV1>();
// The retained backend of the checker whose describe block is running.
let installedChecker: InstalledCheckerVerdictBackendV1 | undefined;
let basis: InstalledCheckerVerdictProofV1 | undefined;
let manifestCounter = 0;
let seedTargets: readonly OptimisticCheckTargetV1[] = [];

function nextManifest(): `sm1_b3:${string}` {
  manifestCounter += 1;
  return `sm1_b3:${manifestCounter.toString(16).padStart(32, "0")}`;
}

async function readyBackend(
  checker: InstalledTypeCheckerV1,
): Promise<InstalledCheckerVerdictBackendV1> {
  let authority = authorities.get(checker);
  if (authority === undefined) {
    const root = mkdtempSync(join(tmpdir(), "karst-optimistic-witness-"));
    roots.push(root);
    authority = buildAuthority(root, checker);
    authorities.set(checker, authority);
  }
  const created = await createInstalledCheckerVerdictBackendV1(authority);
  if (created.kind !== "ready") throw new Error(JSON.stringify(created.diagnostics));
  return created.backend;
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function openRetainedBackend(checker: InstalledTypeCheckerV1): Promise<void> {
  installedChecker = await readyBackend(checker);
  const base = "export const base = 1;\n";
  const seed = withMapping([
    'export const seeded = withOptimism(remove, { updates: [{ query: tasks, args: () => [1], predict: ([id]) => [{ op: "remove", key: id }] }] });',
  ]);
  seedTargets = [
    mapping("seed.ts", seed, {
      id: "seeded",
      call: 0,
      action: "remove",
      query: "tasks",
      shape: LIST,
      queryArguments: [lit(1)],
      predictions: [{ op: "remove", key: arg(0) }],
    }),
  ];
  const opened = await installedChecker.open({
    sourceManifestId: nextManifest(),
    documents: [
      { path: "base.ts", source: base, sourceSha256: sourceSha256(base), componentTargets: [] },
      {
        path: "seed.ts",
        source: seed,
        sourceSha256: sourceSha256(seed),
        componentTargets: [],
        optimisticTargets: seedTargets,
      },
    ],
  });
  if (opened.kind !== "checked" || !opened.verdict.ok) throw new Error(JSON.stringify(opened));
  const settled = await installedChecker.settle(opened.candidate, "accepted");
  if (settled.kind !== "settled") throw new Error(JSON.stringify(settled));
  basis = opened.candidate;
}

async function check(documents: readonly Doc[]) {
  const attempt = await installedChecker!.prepare({
    basis: basis!,
    sourceManifestId: nextManifest(),
    changes: documents.map((document) => ({
      kind: "created" as const,
      path: document.path,
      source: document.source,
      sourceSha256: sourceSha256(document.source),
      componentTargets: document.componentTargets ?? [],
      ...(document.targets === undefined ? {} : { optimisticTargets: document.targets }),
    })),
    invalidation: { kind: "affected", paths: documents.map((document) => document.path) },
  });
  if (attempt.kind !== "checked") throw new Error(JSON.stringify(attempt.diagnostics));
  const settled = await installedChecker!.settle(attempt.candidate, "abandoned");
  if (settled.kind !== "settled") throw new Error(JSON.stringify(settled));
  return attempt;
}

async function diagnosticsOf(documents: readonly Doc[]): Promise<readonly VerdictDiagnostic[]> {
  return (await check(documents)).verdict.diagnostics;
}

/** Stable readable projection: refusals by (mapping, reason, field); others by code and position. */
function summary(diagnostics: readonly VerdictDiagnostic[]): string[] {
  return diagnostics
    .map((diagnostic) => {
      if (diagnostic.code === "KST_OPTIMISTIC_MAPPING_UNSUPPORTED") {
        const { mapping: id, reason, field } = diagnostic.repair.params;
        return `KST_OPTIMISTIC_MAPPING_UNSUPPORTED ${id} ${reason}${field === undefined ? "" : ` ${field}`}`;
      }
      return `${diagnostic.code} ${diagnostic.tsCode} ${diagnostic.file ?? "-"}:${diagnostic.line ?? "-"}:${diagnostic.col ?? "-"}`;
    })
    .sort();
}

function withMapping(statements: readonly string[]): string {
  return `${MODEL}${statements.join("\n")}\n`;
}

// ---------------------------------------------------------------------------

describe.each(CHECKERS)("retained %s optimistic mapping witnesses", (checker) => {
  beforeAll(() => openRetainedBackend(checker), 60_000);
  afterAll(async () => {
    await installedChecker?.close();
    installedChecker = undefined;
    basis = undefined;
  });

  it("accepts all four operations and both view shapes with named routes", async () => {
    const path = "ops.tsx";
    const source = withMapping([
      'export const renamed = withOptimism(rename, { updates: [{ query: tasks, args: () => [1], predict: ([id, title]) => [{ op: "set", key: id, fields: { title, status: "closed" } }] }] });',
      'export const voted = withOptimism(vote, { updates: [{ query: tasks, args: () => [1], predict: ([id, by]) => [{ op: "add", key: id, field: "votes", by }] }, { query: count, args: () => [], predict: ([, by]) => [{ op: "add", by }] }] });',
      'export const removed = withOptimism(remove, { updates: [{ query: tasks, args: () => [1], predict: ([id]) => [{ op: "remove", key: id }] }, { query: count, args: () => [], predict: () => [{ op: "add", by: -1 }] }] });',
      'export const created = withOptimism(create, { updates: [{ query: tasks, args: ([projectId]) => [projectId], predict: ([, title]) => [{ op: "insert", row: { title, done: false, votes: 0, status: "open" }, resultKey: (result) => result.id }] }] });',
      "export function Board() {",
      '  const list = createOptimisticView(tasks, (): [number] => [1], { key: "id" });',
      "  const total = createOptimisticView(count, () => []);",
      "  return <div>{list.rows().length}{total.value()}</div>;",
      "}",
    ]);
    const targets = sorted([
      mapping(path, source, {
        id: "renamed",
        call: 0,
        action: "rename",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [{ op: "set", key: arg(0), fields: { title: arg(1), status: lit("closed") } }],
      }),
      mapping(path, source, {
        id: "voted-tasks",
        call: 1,
        action: "vote",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [{ op: "add", key: arg(0), field: "votes", by: arg(1) }],
      }),
      mapping(path, source, {
        id: "voted-count",
        call: 1,
        update: 1,
        action: "vote",
        query: "count",
        shape: NUMBER,
        predictions: [{ op: "add", by: arg(1) }],
      }),
      mapping(path, source, {
        id: "removed-tasks",
        call: 2,
        action: "remove",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [{ op: "remove", key: arg(0) }],
      }),
      mapping(path, source, {
        id: "removed-count",
        call: 2,
        update: 1,
        action: "remove",
        query: "count",
        shape: NUMBER,
        predictions: [{ op: "add", by: lit(-1) }],
      }),
      mapping(path, source, {
        id: "created",
        call: 3,
        action: "create",
        query: "tasks",
        shape: LIST,
        queryArguments: [arg(0)],
        predictions: [
          {
            op: "insert",
            row: { title: arg(1), done: lit(false), votes: lit(0), status: lit("open") },
            resultKey: { path: ["id"], optional: false },
          },
        ],
      }),
      view(path, source, { id: "list", call: 0, query: "tasks", shape: LIST }),
      view(path, source, { id: "total", call: 1, query: "count", shape: NUMBER }),
    ]);
    const attempt = await check([{ path, source, targets }]);
    expect(summary(attempt.verdict.diagnostics)).toEqual([]);
    expect(attempt.verdict.ok).toBe(true);
    expect(INSTALLED_CHECKER_WITNESS_RENDERER_REVISION).toBe(4);
    expect(installedCheckerVerdictProofAuthorityV1(attempt.candidate)?.targetObservations).toEqual([
      { path, componentTargets: [], optimisticTargets: targets },
    ]);
  }, 30_000);

  it("records open rosters, checks changed documents, and restores the accepted source on abandonment", async () => {
    expect(installedCheckerVerdictProofAuthorityV1(basis!)?.targetObservations).toEqual([
      { path: "base.ts", componentTargets: [], optimisticTargets: [] },
      { path: "seed.ts", componentTargets: [], optimisticTargets: seedTargets },
    ]);
    const changed = withMapping([
      "export const base = 1;",
      "export const changed = withOptimism(remove, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
    ]);
    const changedTarget = mapping("base.ts", changed, {
      id: "changed",
      call: 0,
      action: "remove",
      query: "tasks",
      shape: LIST,
      queryArguments: [lit(1)],
      predictions: [{ op: "remove", key: arg(1) }],
    });
    const attempt = await installedChecker!.prepare({
      basis: basis!,
      sourceManifestId: nextManifest(),
      changes: [
        {
          kind: "changed",
          path: "base.ts",
          source: changed,
          sourceSha256: sourceSha256(changed),
          componentTargets: [],
          optimisticTargets: [changedTarget],
        },
      ],
      invalidation: { kind: "affected", paths: ["base.ts"] },
    });
    if (attempt.kind !== "checked") throw new Error(JSON.stringify(attempt.diagnostics));
    expect(summary(attempt.verdict.diagnostics)).toEqual([
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED changed invalid-argument-projection",
    ]);
    expect(installedCheckerVerdictProofAuthorityV1(attempt.candidate)?.targetObservations).toEqual([
      { path: "base.ts", componentTargets: [], optimisticTargets: [changedTarget] },
    ]);
    expect(await installedChecker!.settle(attempt.candidate, "abandoned")).toMatchObject({
      kind: "settled",
    });
    // `changed` exists only in the abandoned candidate; `base` is the restored accepted export.
    expect(
      summary(
        await diagnosticsOf([
          {
            path: "reader.ts",
            source:
              'import * as restored from "./base";\nexport const value: number = restored.base;\nexport const keys: "base"[] = Object.keys(restored) as (keyof typeof restored)[];\n',
          },
        ]),
      ),
    ).toEqual([]);
  }, 30_000);

  it("refuses invalid fields, keys, projections, arity, and literal types with one coded diagnostic each", async () => {
    const path = "invalid.ts";
    const none = "predict: () => []";
    const statements = [
      ["bad-field", `{ query: tasks, args: () => [1], ${none} }`],
      ["bad-type", `{ query: tasks, args: () => [1], ${none} }`],
      ["key-in-fields", `{ query: tasks, args: () => [1], ${none} }`],
      ["bad-key-type", `{ query: tasks, args: () => [1], ${none} }`],
      ["bad-view-key", `{ query: tasks, args: () => [1], ${none} }`],
      ["bad-arity", `{ query: tasks, args: () => [1, 2], ${none} }`],
      ["bad-arg-index", `{ query: tasks, args: () => [1], ${none} }`],
      ["bad-arg-path", `{ query: tasks, args: () => [1], ${none} }`],
      ["bad-query-arg", `{ query: tasks, args: ([, title]) => [title], ${none} }`],
      ["non-numeric-add", `{ query: tasks, args: () => [1], ${none} }`],
      ["duplicate", `{ query: tasks, args: () => [1], ${none} }`],
      ["two-faults", `{ query: tasks, args: () => [1], ${none} }`],
      ["literal-ok", `{ query: tasks, args: () => [1], ${none} }`],
      ["literal-bad", `{ query: tasks, args: () => [1], ${none} }`],
      ["null-note", `{ query: tasks, args: () => [1], ${none} }`],
    ] as const;
    const source = withMapping(
      statements.map(
        ([id, update]) =>
          `export const ${id.replaceAll("-", "_")} = withOptimism(rename, { updates: [${update}] });`,
      ),
    );
    const at = (id: string) => statements.findIndex(([name]) => name === id);
    const target = (
      id: string,
      predictions: readonly OptimisticPredictionV1[],
      extra: Partial<MappingSpec> = {},
    ) =>
      mapping(path, source, {
        id,
        call: at(id),
        action: "rename",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions,
        ...extra,
      });
    const targets = sorted([
      target("bad-field", [{ op: "set", key: arg(0), fields: { titel: arg(1) } }]),
      target("bad-type", [{ op: "set", key: arg(0), fields: { done: arg(1) } }]),
      target("key-in-fields", [{ op: "set", key: arg(0), fields: { id: arg(0) } }]),
      target("bad-key-type", [{ op: "set", key: arg(1), fields: { title: arg(1) } }]),
      target("bad-view-key", [{ op: "set", key: arg(0), fields: { title: arg(1) } }], {
        shape: { kind: "list", key: "note" },
      }),
      target("bad-arity", [{ op: "set", key: arg(0), fields: { title: arg(1) } }], {
        queryArguments: [lit(1), lit(2)],
      }),
      target("bad-arg-index", [{ op: "set", key: arg(2), fields: { title: arg(1) } }]),
      target("bad-arg-path", [{ op: "set", key: arg(0, "id"), fields: { title: arg(1) } }]),
      target("bad-query-arg", [{ op: "set", key: arg(0), fields: { title: arg(1) } }], {
        queryArguments: [arg(1)],
      }),
      target("non-numeric-add", [{ op: "add", key: arg(0), field: "title", by: lit(1) }]),
      target("duplicate", [
        { op: "set", key: arg(0), fields: { titel: arg(1) } },
        { op: "set", key: arg(0), fields: { titel: arg(1) } },
      ]),
      target("two-faults", [{ op: "set", key: arg(0), fields: { titel: arg(1), done: arg(1) } }]),
      target("literal-ok", [
        { op: "set", key: arg(0), fields: { status: lit("open"), note: lit("n") } },
      ]),
      target("literal-bad", [{ op: "set", key: arg(0), fields: { status: lit("archived") } }]),
      target("null-note", [{ op: "set", key: arg(0), fields: { note: lit(null) } }]),
    ]);
    const diagnostics = await diagnosticsOf([{ path, source, targets }]);
    expect(summary(diagnostics)).toEqual([
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED bad-arg-index invalid-argument-projection",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED bad-arg-path invalid-argument-projection",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED bad-arity invalid-argument-projection",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED bad-field field-type titel",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED bad-key-type field-type key",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED bad-query-arg field-type",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED bad-type field-type done",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED bad-view-key invalid-view-key",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED duplicate field-type titel",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED key-in-fields field-type id",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED literal-bad field-type status",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED non-numeric-add field-type title",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED null-note field-type note",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED two-faults field-type done",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED two-faults field-type titel",
    ]);
    const refusal = diagnostics.find(
      (diagnostic) =>
        diagnostic.code === "KST_OPTIMISTIC_MAPPING_UNSUPPORTED" &&
        diagnostic.repair.params.mapping === "bad-field",
    )!;
    const badField = targets.find((entry) => entry.targetId === "bad-field")!;
    const line = source.slice(0, badField.site.start).split("\n").length;
    expect(refusal).toEqual({
      code: "KST_OPTIMISTIC_MAPPING_UNSUPPORTED",
      fault: "user",
      file: path,
      line,
      col: badField.site.start - source.lastIndexOf("\n", badField.site.start - 1),
      tsCode: 2344,
      message: `optimistic mapping refused: field-type (titel) at ${path}:${badField.site.start}`,
      repair: {
        id: "fix-optimistic-mapping",
        params: {
          path,
          start: badField.site.start,
          end: badField.site.end,
          mapping: "bad-field",
          action: "rename",
          query: "tasks",
          reason: "field-type",
          field: "titel",
        },
      },
    });
  }, 30_000);

  it("separates required from optional insert fields and checks optional result-key semantics", async () => {
    const path = "insert.ts";
    const statements = [
      ["insert-ok", "create"],
      ["insert-missing", "create"],
      ["insert-unknown", "create"],
      ["result-optional", "maybeCreate"],
      ["result-required", "maybeCreate"],
      ["result-wrong-type", "create"],
      ["result-missing-path", "create"],
    ] as const;
    const source = withMapping(
      statements.map(
        ([id, action]) =>
          `export const ${id.replaceAll("-", "_")} = withOptimism(${action}, { updates: [{ query: tasks, args: ([projectId]) => [projectId], predict: () => [] }] });`,
      ),
    );
    const full = { title: arg(1), done: lit(false), votes: lit(0), status: lit("open") };
    const target = (
      index: number,
      row: Readonly<Record<string, Term>>,
      path_: readonly string[],
      optional: boolean,
    ) =>
      mapping(path, source, {
        id: statements[index]![0],
        call: index,
        action: statements[index]![1],
        query: "tasks",
        shape: LIST,
        queryArguments: [arg(0)],
        predictions: [{ op: "insert", row, resultKey: { path: path_, optional } }],
      });
    const targets = sorted([
      target(0, full, ["id"], false),
      target(1, { title: arg(1) }, ["id"], false),
      target(2, { ...full, extra: lit(1) }, ["id"], false),
      target(3, full, ["id"], true),
      target(4, full, ["id"], false),
      target(5, full, ["title"], false),
      target(6, full, ["nope"], true),
    ]);
    expect(summary(await diagnosticsOf([{ path, source, targets }]))).toEqual([
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED insert-missing incomplete-insert",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED insert-unknown field-type extra",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED result-missing-path invalid-result-key",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED result-required invalid-result-key",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED result-wrong-type invalid-result-key",
    ]);
  }, 30_000);

  it("checks standalone views, including concise-arrow projection, without changing authored inference", async () => {
    const path = "views.tsx";
    const body = [
      "export function Board() {",
      '  const list = createOptimisticView(tasks, (): [number] => [1], { key: "id" });',
      "  const total = createOptimisticView(count, () => []);",
      '  const listOnNumber = createOptimisticView(count, () => [], { key: "id" });',
      "  const numberOnList = createOptimisticView(tasks, (): [number] => [1]);",
      '  const optionalKey = createOptimisticView(tasks, (): [number] => [1], { key: "note" });',
      "  return <div>{list.rows().length}{total.value()}{listOnNumber.rows().length}{numberOnList.value()}{optionalKey.rows().length}</div>;",
      "}",
      'export const useList = () => createOptimisticView(tasks, (): [number] => [1], { key: "id" });',
      'export const useBroken = () => createOptimisticView(count, () => [], { key: "id" });',
      "export const rowCount: number = useList().rows().length;",
      "export const wrong: number = useList().mode;",
    ];
    const source = withMapping(body);
    const targets = sorted([
      view(path, source, { id: "list", call: 0, query: "tasks", shape: LIST }),
      view(path, source, { id: "total", call: 1, query: "count", shape: NUMBER }),
      view(path, source, { id: "list-on-number", call: 2, query: "count", shape: LIST }),
      view(path, source, { id: "number-on-list", call: 3, query: "tasks", shape: NUMBER }),
      view(path, source, {
        id: "optional-key",
        call: 4,
        query: "tasks",
        shape: { kind: "list", key: "note" },
      }),
      view(path, source, { id: "arrow-list", call: 5, query: "tasks", shape: LIST }),
      view(path, source, { id: "arrow-broken", call: 6, query: "count", shape: LIST }),
    ]);
    const witnessed = await diagnosticsOf([{ path, source, targets }]);
    const plain = await diagnosticsOf([{ path, source }]);
    const wrongLine =
      source.split("\n").findIndex((line) => line.startsWith("export const wrong")) + 1;
    expect(summary(plain)).toEqual([`KST_TYPE_ERROR 2322 ${path}:${wrongLine}:14`]);
    expect(summary(witnessed)).toEqual([
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED arrow-broken unsupported-query-vehicle",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED list-on-number unsupported-query-vehicle",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED number-on-list unsupported-query-vehicle",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED optional-key invalid-view-key",
      `KST_TYPE_ERROR 2322 ${path}:${wrongLine}:14`,
    ]);
    expect(witnessed.find((diagnostic) => diagnostic.code === "KST_TYPE_ERROR")).toEqual(plain[0]);
  }, 30_000);

  it("resolves private component-scoped routes, inline actions, and lexical shadowing", async () => {
    const path = "scope.tsx";
    const source = withMapping([
      "export function Board(props: { projectId: number }) {",
      '  const local = query(async (projectId: number) => [{ id: projectId, title: "" }], "local");',
      '  const move = withOptimism(action(async (projectId: number, id: number, title: string) => ({ id, title }), "move"), { updates: [{ query: local, args: ([projectId]) => [projectId], predict: ([, id, title]) => [{ op: "set", key: id, fields: { title } }] }] });',
      '  const broken = withOptimism(action(async (projectId: number, id: number) => ({ id }), "broken"), { updates: [{ query: local, args: ([projectId]) => [projectId], predict: () => [] }] });',
      '  const view = createOptimisticView(local, (): [number] => [props.projectId], { key: "id" });',
      "  return <div>{view.rows().length}{String(move)}{String(broken)}</div>;",
      "}",
      'export const inline = withOptimism(action(async (projectId: number, title: string) => ({ id: projectId, title }), "inline"), { updates: [{ query: tasks, args: ([projectId]) => [projectId], predict: () => [] }] });',
      "export function shadowed() {",
      '  const tasks = query(async () => 1, "shadow");',
      "  return withOptimism(vote, { updates: [{ query: tasks, args: () => [], predict: () => [] }] });",
      "}",
      "export function blockScoped(flag: boolean) {",
      "  if (flag) {",
      '    const tasks = query(async (projectId: number) => [{ id: String(projectId) }], "blockTasks");',
      "    void withOptimism(remove, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
      "  }",
      "  return withOptimism(remove, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
      "}",
      "export class Holder {",
      "  field = withOptimism(remove, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
      "}",
    ]);
    const moveAction =
      'action(async (projectId: number, id: number, title: string) => ({ id, title }), "move")';
    const brokenAction = 'action(async (projectId: number, id: number) => ({ id }), "broken")';
    const inlineAction =
      'action(async (projectId: number, title: string) => ({ id: projectId, title }), "inline")';
    const targets = sorted([
      mapping(path, source, {
        id: "private-move",
        call: 0,
        action: moveAction,
        query: "local",
        shape: LIST,
        queryArguments: [arg(0)],
        predictions: [{ op: "set", key: arg(1), fields: { title: arg(2) } }],
      }),
      mapping(path, source, {
        id: "private-broken",
        call: 1,
        action: brokenAction,
        query: "local",
        shape: LIST,
        queryArguments: [arg(0)],
        predictions: [{ op: "set", key: arg(1), fields: { title: arg(1) } }],
      }),
      view(path, source, { id: "private-view", call: 0, query: "local", shape: LIST }),
      mapping(path, source, {
        id: "inline",
        call: 2,
        action: inlineAction,
        query: "tasks",
        shape: LIST,
        queryArguments: [arg(0)],
        predictions: [
          {
            op: "insert",
            row: { title: arg(1), done: lit(false), votes: lit(0), status: lit("open") },
            resultKey: { path: ["id"], optional: false },
          },
        ],
      }),
      // The inner `tasks` is a number query: the witness must see the shadowing binding.
      mapping(path, source, {
        id: "shadowed",
        call: 3,
        action: "vote",
        query: "tasks",
        shape: NUMBER,
        predictions: [{ op: "add", by: arg(1) }],
      }),
      // Inside the block `tasks` keys rows by string ids; outside, the module query keys by number.
      mapping(path, source, {
        id: "block-inner",
        call: 4,
        action: "remove",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [{ op: "remove", key: arg(0) }],
      }),
      mapping(path, source, {
        id: "block-outer",
        call: 5,
        action: "remove",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [{ op: "remove", key: arg(0) }],
      }),
      // No statement list or concise arrow body encloses a class field initializer.
      mapping(path, source, {
        id: "class-field",
        call: 6,
        action: "remove",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [{ op: "remove", key: arg(0) }],
      }),
    ]);
    expect(summary(await diagnosticsOf([{ path, source, targets }]))).toEqual([
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED block-inner field-type key",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED class-field unsupported-template",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED private-broken field-type title",
    ]);
  }, 30_000);

  it("reads imported return types and enforces explicit declared transport contracts", async () => {
    const model = [
      'import { query } from "@solidjs/router";',
      "export type Row = { id: string; label: string; weight?: number };",
      'export async function readRows(group: string): Promise<Row[]> { return [{ id: group, label: "" }]; }',
      'export const rows = query(readRows, "rows");',
      "",
    ].join("\n");
    const path = "uses.ts";
    const source = [
      'import { action, query } from "@solidjs/router";',
      'import { createOptimisticView, withOptimism } from "karst/reactive-data";',
      'import { readRows, rows } from "./model";',
      'const localRows = query(readRows, "localRows");',
      'const relabel = action(async (id: string, label: string) => ({ id, label }), "relabel");',
      'export const a = withOptimism(relabel, { updates: [{ query: rows, args: ([id]) => [id], predict: ([id, label]) => [{ op: "set", key: id, fields: { label } }] }] });',
      "export const b = withOptimism(relabel, { updates: [{ query: localRows, args: ([id]) => [id], predict: () => [] }] });",
      "export const c = withOptimism(relabel, { updates: [{ query: rows, args: ([id]) => [id], predict: () => [] }] });",
      "export const d = withOptimism(relabel, { updates: [{ query: rows, args: ([id]) => [id], predict: () => [] }] });",
      'export const view = () => createOptimisticView(rows, (): [string] => ["g"], { key: "id" });',
      "",
    ].join("\n");
    const rowTransport = {
      kind: "object",
      fields: { id: { kind: "string" }, label: { kind: "string" }, weight: { kind: "number" } },
      optional: ["weight"],
    } as const;
    const goodQuery: OptimisticDeclaredContractV1 = {
      args: [{ kind: "string" }],
      result: { kind: "array", element: rowTransport },
    };
    const goodAction: OptimisticDeclaredContractV1 = {
      args: [{ kind: "string" }, { kind: "string" }],
      result: { kind: "object", fields: { id: { kind: "string" }, label: { kind: "string" } } },
    };
    const set: OptimisticPredictionV1 = { op: "set", key: arg(0), fields: { label: arg(1) } };
    const targets = sorted([
      mapping(path, source, {
        id: "imported",
        call: 0,
        action: "relabel",
        query: "rows",
        shape: LIST,
        queryArguments: [arg(0)],
        predictions: [set],
        actionContract: goodAction,
        queryContract: goodQuery,
      }),
      mapping(path, source, {
        id: "imported-function",
        call: 1,
        action: "relabel",
        query: "localRows",
        shape: LIST,
        queryArguments: [arg(0)],
        predictions: [{ op: "set", key: arg(0), fields: { weight: lit(2) } }],
      }),
      mapping(path, source, {
        id: "action-contract-mismatch",
        call: 2,
        action: "relabel",
        query: "rows",
        shape: LIST,
        queryArguments: [arg(0)],
        predictions: [set],
        actionContract: {
          args: goodAction.args,
          result: { kind: "object", fields: { id: { kind: "number" } } },
        },
      }),
      mapping(path, source, {
        id: "query-contract-mismatch",
        call: 3,
        action: "relabel",
        query: "rows",
        shape: LIST,
        queryArguments: [arg(0)],
        predictions: [set],
        queryContract: { args: [{ kind: "number" }], result: goodQuery.result },
      }),
      view(path, source, {
        id: "imported-view",
        call: 0,
        query: "rows",
        shape: LIST,
        queryContract: goodQuery,
      }),
    ]);
    expect(
      summary(
        await diagnosticsOf([
          { path: "model.ts", source: model },
          { path, source, targets },
        ]),
      ),
    ).toEqual([
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED action-contract-mismatch unsupported-query-vehicle",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED query-contract-mismatch unsupported-query-vehicle",
    ]);
  }, 30_000);

  it("keeps wrapper signatures, refuses erased any, and attributes capture-copy faults", async () => {
    const path = "wrappers.ts";
    const source = withMapping([
      "function traced<T extends (...args: any[]) => any>(value: T): T { return value; }",
      "function erase(value: unknown): any { return value; }",
      "const tracedTasks = traced(tasks);",
      "const erasedTasks = erase(tasks);",
      'const anyRows = query(async (projectId: number): Promise<any[]> => [projectId], "anyRows");',
      'const anyField = query(async (projectId: number): Promise<{ id: number; meta: any }[]> => [{ id: projectId, meta: 1 }], "anyField");',
      'const anyArgs = action(async (id: any) => ({ id }), "anyArgs");',
      'export const a = withOptimism(traced(rename), { updates: [{ query: tracedTasks, args: () => [1], predict: ([id, title]) => [{ op: "set", key: id, fields: { title } }] }] });',
      "export const b = withOptimism(rename, { updates: [{ query: erasedTasks, args: () => [1], predict: () => [] }] });",
      "export const c = withOptimism(erase(rename), { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
      "export const d = withOptimism(rename, { updates: [{ query: anyRows, args: () => [1], predict: () => [] }] });",
      "export const e = withOptimism(rename, { updates: [{ query: anyField, args: () => [1], predict: () => [] }] });",
      "export const f = withOptimism(anyArgs, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
      "export const g = withOptimism(action(async (id: number) => ({ id }), 42), { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
      "export const h2 = withOptimism(action(async (id: number) => {",
      "  // @ts-expect-error",
      '  const narrowed: number = "narrowed";',
      "  return { id, narrowed };",
      '}, "directiveInside"), { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });',
      "export function* generated() {",
      "  yield withOptimism(yield rename, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
      "}",
    ]);
    const set: OptimisticPredictionV1 = { op: "set", key: arg(0), fields: { title: arg(1) } };
    const target = (
      id: string,
      call: number,
      action: string,
      query: string,
      predictions: readonly OptimisticPredictionV1[] = [set],
    ) =>
      mapping(path, source, {
        id,
        call,
        action,
        query,
        shape: LIST,
        queryArguments: [lit(1)],
        predictions,
      });
    const gLine = source.split("\n").findIndex((line) => line.startsWith("export const g ")) + 1;
    const targets = sorted([
      target("traced", 0, "traced(rename)", "tracedTasks"),
      target("erased-query", 1, "rename", "erasedTasks"),
      target("erased-action", 2, "erase(rename)", "tasks"),
      target("any-rows", 3, "rename", "anyRows"),
      target("any-field", 4, "rename", "anyField"),
      target("any-args", 5, "anyArgs", "tasks", [{ op: "remove", key: arg(0) }]),
      // The authored diagnostic inside the captured action suppresses every generated check for this target.
      target("authored-fault", 6, "action(async (id: number) => ({ id }), 42)", "tasks", [
        { op: "set", key: arg(0), fields: { titel: lit("x") } },
      ]),
      // A captured expression carrying a directive is refused, never copied.
      mapping(path, source, {
        id: "directive-inside",
        call: 7,
        action: source.slice(
          source.indexOf("action(async (id: number) => {"),
          source.indexOf('}, "directiveInside")') + '}, "directiveInside")'.length,
        ),
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [{ op: "remove", key: arg(0) }],
      }),
      // `yield` is valid where authored but not inside the compiler-only capture.
      target("copy-fault", 8, "yield rename", "tasks", [{ op: "remove", key: arg(0) }]),
    ]);
    const diagnostics = await diagnosticsOf([{ path, source, targets }]);
    const authoredAtG = (line: string) =>
      line.startsWith("KST_TYPE_ERROR ") && line.includes(`:${gLine}:`);
    expect(summary(diagnostics).filter((line) => !authoredAtG(line))).toEqual([
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED any-args unsupported-query-vehicle",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED any-field unsupported-query-vehicle",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED any-rows unsupported-query-vehicle",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED copy-fault unsupported-query-vehicle",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED directive-inside unsupported-template",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED erased-action unsupported-query-vehicle",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED erased-query unsupported-query-vehicle",
    ]);
    expect(summary(diagnostics).filter(authoredAtG)).toHaveLength(1);
  }, 30_000);

  it("checks a case-variant ts-nocheck document, component result and mapping alike", async () => {
    for (const directive of ["// @TS-NOCHECK", "// @Ts-NoCheck"]) {
      const path = `nocheck-${directive.length}-${directive.slice(3, 6)}.tsx`.toLowerCase();
      const source = `${directive}\n${withMapping([
        "export const hidden = withOptimism(rename, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
        "export function Board() {",
        "  return () => 1;",
        "}",
      ])}`;
      const target = mapping(path, source, {
        id: "hidden",
        call: 0,
        action: "rename",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [{ op: "set", key: arg(0), fields: { titel: arg(1) } }],
      });
      const component = {
        path,
        name: "Board",
        declarationStart: source.indexOf("export function Board"),
      } satisfies ComponentResultTarget;
      const diagnostics = await diagnosticsOf([
        { path, source, targets: [target], componentTargets: [component] },
      ]);
      const componentLine = source.slice(0, component.declarationStart).split("\n").length;
      expect(summary(diagnostics)).toEqual([
        "KST_OPTIMISTIC_MAPPING_UNSUPPORTED hidden field-type titel",
        `KST_TYPE_ERROR 2344 ${path}:${componentLine}:1`,
      ]);
    }
  }, 30_000);

  it("keeps positions exact in a document containing a line separator", async () => {
    const path = "separator.ts";
    const source = withMapping([
      'export const label = "first\u2028second";',
      'const wrong: number = "wrong";',
      "export const m = withOptimism(rename, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
    ]);
    const target = mapping(path, source, {
      id: "m",
      call: 0,
      action: "rename",
      query: "tasks",
      shape: LIST,
      queryArguments: [lit(1)],
      predictions: [{ op: "set", key: arg(0), fields: { titel: arg(1) } }],
    });
    // The retained surface counts LF only, so the separator does not start a line.
    const wrongLine = source.slice(0, source.indexOf("const wrong")).split("\n").length;
    const plain = await diagnosticsOf([{ path, source }]);
    const witnessed = await diagnosticsOf([{ path, source, targets: [target] }]);
    expect(summary(plain)).toEqual([`KST_TYPE_ERROR 2322 ${path}:${wrongLine}:7`]);
    expect(summary(witnessed)).toEqual([
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED m field-type titel",
      `KST_TYPE_ERROR 2322 ${path}:${wrongLine}:7`,
    ]);
  }, 30_000);

  it("refuses vacuous query parameters, never and union vehicles, and inexact nested values", async () => {
    const path = "strict.ts";
    const source = withMapping([
      "type Detail = { id: number; owner: { name: string }; tags: string[] };",
      'const anyArg = query(async (input: any): Promise<Task[]> => [], "anyArg");',
      'const unknownArg = query(async (input: unknown): Promise<Task[]> => [], "unknownArg");',
      'const details = query(async (projectId: number): Promise<Detail[]> => [], "details");',
      "declare const neverAction: never;",
      "declare const unionQuery: typeof tasks | typeof details;",
      'const relabel = action(async (id: number, name: string) => ({ id, name }), "relabel");',
      "export const a = withOptimism(rename, { updates: [{ query: anyArg, args: () => [1], predict: () => [] }] });",
      "export const b = withOptimism(rename, { updates: [{ query: unknownArg, args: () => [1], predict: () => [] }] });",
      "export const c = withOptimism(neverAction, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
      "export const d = withOptimism(rename, { updates: [{ query: unionQuery, args: () => [1], predict: () => [] }] });",
      "export const e = withOptimism(relabel, { updates: [{ query: details, args: () => [1], predict: () => [] }] });",
      "export const f = withOptimism(relabel, { updates: [{ query: details, args: () => [1], predict: () => [] }] });",
      "export const g = withOptimism(relabel, { updates: [{ query: details, args: () => [1], predict: () => [] }] });",
      "export const h = withOptimism(relabel, { updates: [{ query: details, args: () => [1], predict: () => [] }] });",
    ]);
    const remove: OptimisticPredictionV1 = { op: "remove", key: arg(0) };
    const detail = (id: string, call: number, fields: Readonly<Record<string, Term>>) =>
      mapping(path, source, {
        id,
        call,
        action: "relabel",
        query: "details",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [{ op: "set", key: arg(0), fields }],
      });
    const targets = sorted([
      mapping(path, source, {
        id: "any-param",
        call: 0,
        action: "rename",
        query: "anyArg",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [remove],
      }),
      mapping(path, source, {
        id: "unknown-param",
        call: 1,
        action: "rename",
        query: "unknownArg",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [remove],
      }),
      mapping(path, source, {
        id: "never-action",
        call: 2,
        action: "neverAction",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [remove],
      }),
      mapping(path, source, {
        id: "union-query",
        call: 3,
        action: "rename",
        query: "unionQuery",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [remove],
      }),
      detail("nested-exact", 4, { owner: { kind: "record", fields: { name: arg(1) } } }),
      detail("nested-extra", 5, {
        owner: { kind: "record", fields: { name: arg(1), extra: lit(1) } },
      }),
      detail("array-exact", 6, { tags: { kind: "array", items: [lit("a"), lit("b")] } }),
      detail("array-bad", 7, { tags: { kind: "array", items: [lit(1)] } }),
    ]);
    expect(summary(await diagnosticsOf([{ path, source, targets }]))).toEqual(
      [
        "KST_OPTIMISTIC_MAPPING_UNSUPPORTED any-param invalid-argument-projection",
        "KST_OPTIMISTIC_MAPPING_UNSUPPORTED array-bad field-type tags",
        "KST_OPTIMISTIC_MAPPING_UNSUPPORTED nested-extra field-type owner",
        "KST_OPTIMISTIC_MAPPING_UNSUPPORTED never-action unsupported-query-vehicle",
        "KST_OPTIMISTIC_MAPPING_UNSUPPORTED union-query unsupported-query-vehicle",
        "KST_OPTIMISTIC_MAPPING_UNSUPPORTED unknown-param invalid-argument-projection",
      ].sort(),
    );
  }, 30_000);

  it("refuses reassigned vehicles instead of querying their later flow types", async () => {
    const path = "reassigned.ts";
    const source = withMapping([
      "let later: typeof count | typeof tasks = count;",
      "export const first = createOptimisticView(later, () => []);",
      "later = tasks;",
      "let nested: typeof count | typeof tasks = count;",
      "export const second = (",
      "  withOptimism(remove, { updates: [{ query: nested, args: () => [], predict: () => [] }] }),",
      "  nested = tasks",
      ");",
      "let reassignedAction: typeof remove | typeof rename = remove;",
      "export const third = withOptimism(reassignedAction, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
      "reassignedAction = rename;",
      "let destructured: typeof count | typeof tasks = count;",
      "export const fourth = createOptimisticView(destructured, () => []);",
      "[destructured] = [tasks];",
      "let captured: typeof count | typeof tasks = count;",
      "export const fifth = createOptimisticView(captured, () => []);",
      "export function replaceVehicle() { captured = tasks; }",
      "const stable = count;",
      "export const control = createOptimisticView(stable, () => []);",
    ]);
    const targets = sorted([
      view(path, source, { id: "later", call: 0, query: "later", shape: NUMBER }),
      mapping(path, source, {
        id: "nested",
        call: 0,
        action: "remove",
        query: "nested",
        shape: NUMBER,
        predictions: [{ op: "add", by: lit(-1) }],
      }),
      mapping(path, source, {
        id: "action",
        call: 1,
        action: "reassignedAction",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [{ op: "remove", key: arg(0) }],
      }),
      view(path, source, { id: "destructured", call: 1, query: "destructured", shape: NUMBER }),
      view(path, source, { id: "captured", call: 2, query: "captured", shape: NUMBER }),
      view(path, source, { id: "stable", call: 3, query: "stable", shape: NUMBER }),
    ]);
    expect(summary(await diagnosticsOf([{ path, source, targets }]))).toEqual([
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED action unsupported-template",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED captured unsupported-template",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED destructured unsupported-template",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED later unsupported-template",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED nested unsupported-template",
    ]);
    const rendered = renderWitnessDocumentV1({
      path,
      source,
      componentTargets: [],
      optimisticTargets: targets,
      helperDirectory: "__karst_checker__",
    });
    // Only the immutable control gets a generated type check.
    expect(
      new Set(
        rendered.ranges.flatMap((range) =>
          range.owner.kind === "check" ? [range.owner.target] : [],
        ),
      ),
    ).toEqual(new Set([targets.findIndex((target) => target.targetId === "stable")]));
  }, 30_000);

  it("refuses a placement that would move authored text or directive governance", async () => {
    const path = "directives.ts";
    const source = withMapping([
      'const before: number = "before";',
      "// @ts-ignore",
      "export const ignored = withOptimism(rename, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
      'export const same = withOptimism(rename, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] }); const sameLine: number = "same";',
      "// @ts-expect-error",
      "export const expected: string = withOptimism(rename, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
      "export const noted = withOptimism(rename, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] }); // an ordinary trailing comment",
      "export const trailing = withOptimism(rename, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] }); // @ts-ignore",
      'const suppressed: number = "suppressed";',
      'const after: number = "after";',
      "export const inner = withOptimism(rename, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] /* @ts-expect-error */ });",
      // Still governed by the block directive on the line above, refusal or not.
      'const consumed: number = "consumed";',
    ]);
    const set = (field: string): OptimisticPredictionV1 => ({
      op: "set",
      key: arg(0),
      fields: { [field]: arg(1) },
    });
    const targets = sorted([
      mapping(path, source, {
        id: "ignored",
        call: 0,
        action: "rename",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [set("titel")],
      }),
      mapping(path, source, {
        id: "same",
        call: 1,
        action: "rename",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [set("title")],
      }),
      mapping(path, source, {
        id: "expected",
        call: 2,
        action: "rename",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [set("title")],
      }),
      // Trivia after the statement is fine: the block goes at the end of the line.
      mapping(path, source, {
        id: "noted",
        call: 3,
        action: "rename",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [set("titel")],
      }),
      mapping(path, source, {
        id: "trailing",
        call: 4,
        action: "rename",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [set("title")],
      }),
      mapping(path, source, {
        id: "inner",
        call: 5,
        action: "rename",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [set("title")],
      }),
    ]);
    const plain = await diagnosticsOf([{ path, source }]);
    const empty = await diagnosticsOf([{ path, source, targets: [] }]);
    const witnessed = await diagnosticsOf([{ path, source, targets }]);
    const line = (prefix: string) =>
      source.split("\n").findIndex((text) => text.startsWith(prefix)) + 1;
    const sameLineColumn =
      source.split("\n")[line("export const same ") - 1]!.indexOf("sameLine") + 1;
    expect(summary(plain)).toEqual(
      [
        `KST_TYPE_ERROR 2322 ${path}:${line("const after")}:7`,
        `KST_TYPE_ERROR 2322 ${path}:${line("const before")}:7`,
        `KST_TYPE_ERROR 2322 ${path}:${line("export const same ")}:${sameLineColumn}`,
      ].sort(),
    );
    expect(empty).toEqual(plain);
    expect(
      witnessed.filter((diagnostic) => diagnostic.code !== "KST_OPTIMISTIC_MAPPING_UNSUPPORTED"),
    ).toEqual(plain);
    expect(
      summary(witnessed).filter((entry) => entry.startsWith("KST_OPTIMISTIC_MAPPING_UNSUPPORTED")),
    ).toEqual([
      // `ignored` keeps its refusal: the authored directive governs the authored
      // line only, and the witness goes after it.
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED ignored field-type titel",
      // A block directive inside the statement ends on the insertion line.
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED inner unsupported-template",
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED noted field-type titel",
      // Authored code follows the statement on its physical line.
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED same unsupported-template",
      // A trailing directive ends on the insertion line.
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED trailing unsupported-template",
    ]);

    const noCheckPath = "nocheck.ts";
    const noCheck = `// @ts-nocheck\n${withMapping([
      "export const hidden = withOptimism(rename, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
    ])}`;
    const hidden = mapping(noCheckPath, noCheck, {
      id: "hidden",
      call: 0,
      action: "rename",
      query: "tasks",
      shape: LIST,
      queryArguments: [lit(1)],
      predictions: [set("titel")],
    });
    expect(
      summary(await diagnosticsOf([{ path: noCheckPath, source: noCheck, targets: [hidden] }])),
    ).toEqual(["KST_OPTIMISTIC_MAPPING_UNSUPPORTED hidden field-type titel"]);
  }, 30_000);
});

describe("witness renderer contracts", () => {
  const path = "unit.ts";
  const source = withMapping([
    "export const m = withOptimism(rename, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
  ]);
  const target = mapping(path, source, {
    id: "m",
    call: 0,
    action: "rename",
    query: "tasks",
    shape: LIST,
    queryArguments: [lit(1)],
    predictions: [{ op: "set", key: arg(0), fields: { title: arg(1) } }],
  });
  const render = (reservedTexts: readonly string[] = []) =>
    renderWitnessDocumentV1({
      path,
      source,
      componentTargets: [],
      optimisticTargets: [target],
      helperDirectory: "__karst_checker__",
      reservedTexts,
    });
  const renderOf = (documentSource: string, documentTargets: readonly OptimisticCheckTargetV1[]) =>
    renderWitnessDocumentV1({
      path,
      source: documentSource,
      componentTargets: [],
      optimisticTargets: documentTargets,
      helperDirectory: "__karst_checker__",
    });

  it("renders insertions only, with collision-free generated names", () => {
    const rendered = render();
    let authored = "";
    let cursor = 0;
    for (const insertion of rendered.insertions) {
      authored += rendered.renderedSource.slice(cursor, insertion.renderedStart);
      cursor = insertion.renderedEnd;
    }
    authored += rendered.renderedSource.slice(cursor);
    expect(authored).toBe(source);
    expect(rendered.token).toMatch(/^__karst_witness_[0-9a-f]{16}$/u);
    expect(rendered.helper?.path).toMatch(
      /^__karst_checker__\/__karst_witness_helper_[0-9a-f]{16}\.ts$/u,
    );
    const collided = render([`const ${rendered.token!} = 1;`]);
    expect(collided.token).toBe(`${rendered.token!}_1`);
    expect(collided.renderedSource.split(rendered.token!).length - 1).toBe(
      collided.renderedSource.split(collided.token!).length - 1,
    );
  });

  it("content-addresses the helper module, so an edit does not move it", () => {
    const rendered = render();
    const editedSource = `${source}export const tail = 1;\n`;
    const edited = renderOf(editedSource, [
      mapping(path, editedSource, {
        id: "m",
        call: 0,
        action: "rename",
        query: "tasks",
        shape: LIST,
        queryArguments: [lit(1)],
        predictions: [{ op: "set", key: arg(0), fields: { title: arg(1) } }],
      }),
    ]);
    expect(edited.token).not.toBe(rendered.token);
    expect(edited.helper?.path).toBe(rendered.helper?.path);
    expect(edited.helper?.source).toBe(rendered.helper?.source);
  });

  it("reads and reports positions in language-server numbering", () => {
    // U+2028 is a line break for the compiler's line map and not for the
    // language server, so positions must be read without breaking on it.
    const separated = withMapping([
      'export const label = "first\u2028second";',
      "export const m = withOptimism(rename, { updates: [{ query: tasks, args: () => [1], predict: () => [] }] });",
    ]);
    const separatedTarget = mapping(path, separated, {
      id: "m",
      call: 0,
      action: "rename",
      query: "tasks",
      shape: LIST,
      queryArguments: [lit(1)],
      predictions: [{ op: "set", key: arg(0), fields: { titel: arg(1) } }],
    });
    const rendered = renderOf(separated, [separatedTarget]);
    const check = rendered.ranges.find(
      (range) => range.owner.kind === "check" && range.owner.check.field === "titel",
    )!;
    const starts = [0];
    for (let index = 0; index < rendered.renderedSource.length; index += 1) {
      if (rendered.renderedSource.charCodeAt(index) === 10) starts.push(index + 1);
    }
    const line = starts.filter((start) => start <= check.start).length;
    const failure: VerdictDiagnostic = {
      code: "KST_TYPE_ERROR",
      fault: "user",
      file: path,
      line,
      col: check.start - starts[line - 1]! + 1,
      tsCode: 2344,
      message: "m",
      repair: { id: "resolve-type-error", params: { tsCode: 2344 } },
    };
    expect(summary(attributeRenderedWitnessDiagnosticsV1(rendered, [failure]))).toEqual([
      "KST_OPTIMISTIC_MAPPING_UNSUPPORTED m field-type titel",
    ]);
    // An authored position maps back to its own line.
    const authoredLine = separated
      .slice(0, separated.indexOf("export const label"))
      .split("\n").length;
    const authored: VerdictDiagnostic = {
      code: "KST_TYPE_ERROR",
      fault: "user",
      file: path,
      line: authoredLine,
      col: 14,
      tsCode: 2322,
      message: "a",
      repair: { id: "resolve-type-error", params: { tsCode: 2322 } },
    };
    expect(attributeRenderedWitnessDiagnosticsV1(rendered, [authored])[0]).toMatchObject({
      line: authoredLine,
      col: 14,
    });
  });

  it("maps compiler failures inside generated checks to system faults, not user refusals", () => {
    const rendered = render();
    const check = rendered.ranges.find((range) => range.owner.kind === "check")!;
    const before = rendered.renderedSource.slice(0, check.start).split("\n");
    const at = { file: path, line: before.length, col: before.at(-1)!.length + 1 };
    const typeError = (tsCode: number): VerdictDiagnostic => ({
      code: "KST_TYPE_ERROR",
      fault: "user",
      ...at,
      tsCode,
      message: "m",
      repair: { id: "resolve-type-error", params: { tsCode } },
    });
    expect(attributeRenderedWitnessDiagnosticsV1(rendered, [typeError(2589)])).toEqual([
      expect.objectContaining({ code: "KST_TYPE_CHECKER_FAILED", fault: "system", tsCode: 2589 }),
    ]);
    expect(
      attributeRenderedWitnessDiagnosticsV1(rendered, [typeError(2344), typeError(2344)]),
    ).toEqual([
      expect.objectContaining({
        code: "KST_OPTIMISTIC_MAPPING_UNSUPPORTED",
        repair: expect.objectContaining({ id: "fix-optimistic-mapping" }),
      }),
    ]);
    expect(attributeRenderedWitnessDiagnosticsV1(rendered, [], [typeError(2304)])).toEqual([
      expect.objectContaining({
        code: "KST_TYPE_CHECKER_FAILED",
        fault: "system",
        message: "verdict: witness helper could not be constructed",
      }),
    ]);
  });

  it("refuses malformed targets before rendering", () => {
    expect(() => validateOptimisticCheckTargetsV1(path, source, [target, target])).toThrow(
      "verdict: optimistic check target is malformed",
    );
    expect(() =>
      validateOptimisticCheckTargetsV1(path, source, [
        { ...target, site: { start: 0, end: source.length + 1 } },
      ]),
    ).toThrow("verdict: optimistic check target is malformed");
    expect(() =>
      validateOptimisticCheckTargetsV1(path, source, [
        {
          ...target,
          predictions: [{ op: "add", by: lit(1) }],
        } as OptimisticCheckTargetV1,
      ]),
    ).toThrow("verdict: optimistic check target is malformed");
  });

  it("holds the retained backend on a malformed optimistic target", async () => {
    // The target is refused before any compiler request, so one checker suffices.
    const backend = await readyBackend("tsrs");
    try {
      const attempt = await backend.open({
        sourceManifestId: nextManifest(),
        documents: [
          {
            path,
            source,
            sourceSha256: sourceSha256(source),
            componentTargets: [],
            optimisticTargets: [
              { ...target, diagnostic: { ...target.diagnostic, path: "other.ts" } },
            ],
          },
        ],
      });
      expect(attempt).toMatchObject({
        kind: "held",
        diagnostics: [
          expect.objectContaining({
            code: "KST_TYPE_CHECKER_FAILED",
            fault: "system",
            message: expect.stringContaining("verdict: optimistic check target is malformed"),
          }),
        ],
      });
      expect(backend.closed).toBe(true);
    } finally {
      await backend.close();
    }
  }, 30_000);
});
