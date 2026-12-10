import { describe, expect, test } from "vitest";
import type { WorkSinkV1 } from "@karst/crypto/work";
import { moduleAnalysisTablesV1, unitEnvironmentReadNamesV1 } from "@karst/nf-transform";

import {
  projectNormalizationSnapshotV1,
  restoredNormProjectV1,
} from "../src/project-normalization-restore.js";
import {
  deriveColdProjectFacts,
  prepareProjectFactAnalysisSnapshotV1,
  projectFactAnalysisSnapshotV1,
} from "../src/project-revision-preparer.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import type { ResolvedDerivationContextV1 } from "../src/project-revision-values.js";
import { nativeFactRowsV1 } from "./support/native-fact-rows.js";

const E = new TextEncoder();
const signal = new AbortController().signal;

function context(): ResolvedDerivationContextV1 {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(
    kind: K,
    offset: number,
  ) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        Object.freeze({
          revision: 1,
          name: `${kind}-normalization-restore`,
          version: `v${offset}`,
          bytes: E.encode(`${kind}:${offset}`),
        }),
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    parserCompiler: authority("parser-compiler", 1),
    catalogContracts: authority("catalog-contracts", 2),
    importResolution: authority("import-resolution", 4),
    correspondenceImpact: authority("correspondence-impact", 5),
    claimExtraction: authority("claim-extraction", 6),
    authorityInputDerivation: authority("authority-input-derivation", 7),
    preparationAlgorithm: authority("preparation-algorithm", 8),
  });
}

const FIXTURES: Record<string, Record<string, string>> = {
  tiny: {
    "app/main.tsx": [
      'import { createSignal } from "solid-js";',
      "export default function App(){ const [n, setN] = createSignal(1); " +
        "return <main onClick={() => setN(n() + 1)}>{n()}</main>; }",
    ].join("\n"),
    "app/value.tsx":
      "export function helper(){ return 1; }\nexport function Value(){ return <span>1</span>; }\n",
  },
  "route import bindings": {
    "app/main.tsx":
      'import { defineRoutes } from "@solidjs/router";\n' +
      'import { Page, load } from "./page";\n' +
      "export function App(){ return <main />; }\n" +
      'export const routes = defineRoutes([{ path: "/", component: Page, preload: load }]);',
    "app/page.tsx": "export function Page(){ return <p />; }\nexport function load(){ return 1; }",
  },
  "router query and action": {
    "app/main.tsx": [
      'import { createMemo } from "solid-js";',
      'import { query, action } from "@solidjs/router";',
      'import { load, save } from "./operations";',
      'export const item = query(load, "item");',
      'export const saveItem = action(save, "save");',
      "export function App(){ const value = createMemo(() => item()); return <main>{value()}</main>; }",
    ].join("\n"),
    "app/operations.ts": [
      '"use server";',
      "export async function load(): Promise<number> { return 7; }",
      "export async function save(): Promise<number> { return 8; }",
    ].join("\n"),
  },
  "inline server function, comments, styles and components": {
    "app/main.tsx": [
      'import "./app.css";',
      'import { Card } from "./card";',
      'import type { Label } from "./card";',
      "// The application root.",
      "export function App(props: {}) {",
      "  const decorate = (label: Label, value: unknown) => value;",
      '  const load = decorate("late", async (id: string): Promise<string> => {',
      '    "use server";',
      '    return "task:" + id;',
      "  });",
      '  return <Card title="main">{String(load)}</Card>; // trailing note',
      "}",
    ].join("\n"),
    "app/card.tsx": [
      "export type Label = string;",
      "/* A card. */",
      "export function Card(props: { title: string; children?: unknown }) {",
      '  return <section class="card"><h1>{props.title}</h1>{props.children}</section>;',
      "}",
    ].join("\n"),
    "app/app.css": ".card { color: red; }\n",
  },
  // Placement tables (statement reach, `karst/db` and `Storage` uses) and environment reads.
  "placement and environment reads": {
    "app/helper.ts": [
      'import { find } from "karst/db";',
      'export async function readItems() { return await find({ collection: "items" }); }',
      "export function bridge() { return readItems(); }",
      "export function secret() { return process.env.SECRET ?? import.meta.env.PUBLIC_X; }",
    ].join("\n"),
    // Only client code loads it, so its module-scope `Storage` use is not checked.
    "app/store.ts": 'import { Storage } from "karst/storage";\nexport const bucket = Storage;',
    "app/ops.ts": [
      'import { bridge } from "./helper";',
      'export async function list() { "use server"; await import("./helper"); return await bridge(); }',
    ].join("\n"),
  },
  "equal NF content at distinct component occurrences": {
    "app/main.tsx":
      "export function First(){ return <button onClick={() => 1}>one</button>; }\n" +
      "export function Second(){ return <button onClick={() => 1}>two</button>; }\n",
  },
  "type-only, import types and triple-slash references": {
    "app/main.ts":
      '/// <reference path="./types.ts" />\n/// <reference lib="es2023" />\n' +
      'import type { Label } from "./types";\nexport type Local = import("./types").Label;\n' +
      "export function label(value: Label): string { return value; }",
    "app/types.ts": "export type Label = string;",
  },
  "re-exports, barrel routing and unused type bindings": {
    "app/main.ts":
      'import { value, type Label, type Unused } from "./barrel";\n' +
      'import type { Extra } from "./value";\n' +
      'export const text: Label = "kept";\nexport const result = value;',
    "app/barrel.ts": 'export { value, type Label, type Unused } from "./value";',
    "app/value.ts":
      "export const value = 1;\nexport type Label = string;\n" +
      "export type Unused = number;\nexport type Extra = boolean;",
  },
  // The preparse rewrite runs with auto-repair off: the NF holds `class`, the source `className`.
  "className rewritten to class": {
    "app/main.tsx":
      'import { Card } from "./card";\n' +
      'export function App(){ return <main className="p-4"><Card /></main>; }\n',
    "app/card.tsx": 'export function Card(){ return <section className="card" id="c" />; }\n',
  },
  // Spans no role selects (a case clause, a binder, an attribute value) restore with the rest.
  "switch cases": {
    "app/main.ts":
      "export function pick(n: number): string {\n  switch (n) {\n    case 1:\n" +
      "      return String('one');\n    default:\n      return 'other';\n  }\n}\n",
  },
  "CRLF line endings and astral characters": {
    "app/main.tsx":
      'import { createSignal } from "solid-js";\r\n' +
      'export const face = "😀";\r\nexport function App() {\r\n' +
      "  const [n, setN] = createSignal(1);\r\n" +
      '  return <a href="/😀" onClick={() => setN(n() + 1)}>😀 {face} {n()}</a>;\r\n}\r\n',
  },
  "unused type bindings through a barrel": {
    "app/main.ts":
      'import type { Label } from "./barrel";\nimport type { Extra } from "./value";\nexport const x = 1;',
    "app/barrel.ts": 'export type { Label } from "./value";',
    "app/value.ts": "export type Label = string;\nexport type Extra = number;",
  },
};

function sourceOf(files: Record<string, string>) {
  return {
    revision: 1 as const,
    files: Object.entries(files)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([path, text]) => ({
        path,
        kind: path.endsWith(".css") ? ("stylesheet" as const) : ("module" as const),
        bytes: E.encode(text),
      })),
  };
}

describe("restart normalization and analysis restore", () => {
  test.each(Object.entries(FIXTURES))(
    "restored facts equal cold facts: %s",
    async (_label, files) => {
      const input = {
        recordStore: { readCatalogRecords: () => new Map() },
        source: sourceOf(files),
        assets: { revision: 1 as const, assets: [] },
        derivationContext: context(),
      };
      const cold = await deriveColdProjectFacts(input, signal);
      await prepareProjectFactAnalysisSnapshotV1(cold.facts);
      const snapshot = projectNormalizationSnapshotV1(
        cold.facts.derived,
        projectFactAnalysisSnapshotV1(cold.facts),
      );
      expect(snapshot).toBeDefined();
      const restored = await deriveColdProjectFacts(
        {
          ...input,
          restoredNormalization: { normalized: cold.facts.normalized, snapshot: snapshot! },
        },
        signal,
      );

      expect(restored.facts.admissionConfiguration).toEqual(
        input.derivationContext.admissionConfiguration,
      );
      expect(restored.facts.projectFactSnapshotId).toBe(cold.facts.projectFactSnapshotId);
      // Parsed analysis can be shared only while every nested JSON value stays immutable.
      const expectFrozenJson = (value: unknown): void => {
        if (value === null || typeof value !== "object") return;
        expect(Object.isFrozen(value)).toBe(true);
        for (const child of Object.values(value)) expectFrozenJson(child);
      };
      expectFrozenJson(restored.facts.roots);
      expectFrozenJson(restored.facts.impact);
      expectFrozenJson(restored.facts.queries);
      for (const unit of restored.facts.semanticUnits) expectFrozenJson(unit.declarations);
      for (const file of restored.facts.derived.files) {
        expectFrozenJson(file.imports);
        // The snapshot stores no manifest: restore derives it from the restored import nodes.
        expect(file.imports).toEqual(
          cold.facts.derived.files.find((row) => row.path === file.path)!.imports,
        );
      }
      expect(restored.facts.roots).toEqual(cold.facts.roots);
      expect(restored.facts.derived.rewrites).toEqual(cold.facts.derived.rewrites);
      if (_label.startsWith("className")) {
        expect(cold.facts.derived.rewrites.map((row) => row.path)).toEqual([
          "app/card.tsx",
          "app/main.tsx",
        ]);
      }
      expect(restored.facts.semanticUnits).toEqual(cold.facts.semanticUnits);
      expect(nativeFactRowsV1(restored.facts.derived)).toEqual(
        nativeFactRowsV1(cold.facts.derived),
      );
      expect(restored.facts.resolutions).toEqual(cold.facts.resolutions);
      expect(restored.facts.diagnostics).toEqual(cold.facts.diagnostics);
      for (const file of restored.facts.derived.files) {
        expect([...file.module.admittedClosures]).toEqual([
          ...cold.facts.derived.files.find((row) => row.path === file.path)!.module
            .admittedClosures,
        ]);
        const occurrences = [...file.module.liftedByContentId.keys()];
        for (const occurrence of occurrences) {
          expect([...file.module.liftedNodes.values()].some((row) => row.nf === occurrence)).toBe(
            true,
          );
        }
        if (_label.startsWith("equal NF")) {
          const retained = [...file.module.retainedCompiledExpressions!].filter(
            (node) => node.kind === "Arrow",
          );
          expect(retained).toHaveLength(2);
          expect(retained[0]!.id).toBe(retained[1]!.id);
          expect(retained[0]).not.toBe(retained[1]);
          const authoredArrows: typeof retained = [];
          const visit = (node: typeof file.module.nf): void => {
            if (node.kind === "Arrow") authoredArrows.push(node);
            node.children.forEach(visit);
          };
          visit(file.module.nf);
          expect(retained.every((node) => authoredArrows.includes(node))).toBe(true);
        }
      }
      // Each restored module's placement and environment tables are the stored ones, equal to a
      // cold walk, and reading them walks nothing.
      const tablesOf = (facts: typeof cold.facts) =>
        facts.derived.files.map((file) =>
          moduleAnalysisTablesV1({
            path: file.path,
            module: file.module.nf,
            imports: file.imports,
          }),
        );
      const walks: Record<string, number> = {};
      const sink = globalThis as { __karstWorkSinkV1?: WorkSinkV1 };
      const priorSink = sink.__karstWorkSinkV1;
      sink.__karstWorkSinkV1 = {
        count: (name, amount) => void (walks[name] = (walks[name] ?? 0) + amount),
        span() {},
        mark() {},
      };
      let restoredTables: ReturnType<typeof tablesOf>;
      try {
        restoredTables = tablesOf(restored.facts);
      } finally {
        sink.__karstWorkSinkV1 = priorSink;
      }
      expect(walks).toEqual({});
      expect(restoredTables).toEqual(tablesOf(cold.facts));
      // The stored placement uses are keyed by the module's placed imports: another set misses the
      // seeded key, so the restored module is walked again, equal to a cold walk of that set.
      const withAnotherRoot = (facts: typeof cold.facts) =>
        facts.derived.files.flatMap((file) => {
          const db = file.imports.find((binding) => binding.specifier === "karst/db");
          return db === undefined
            ? []
            : [
                moduleAnalysisTablesV1({
                  path: file.path,
                  module: file.module.nf,
                  imports: [...file.imports, { ...db, local: `${db.local}Again` }],
                })?.placement,
              ];
        });
      sink.__karstWorkSinkV1 = {
        count: (name, amount) => void (walks[name] = (walks[name] ?? 0) + amount),
        span() {},
        mark() {},
      };
      let rerooted: ReturnType<typeof withAnotherRoot>;
      try {
        rerooted = withAnotherRoot(restored.facts);
      } finally {
        sink.__karstWorkSinkV1 = priorSink;
      }
      expect(walks["nf.server-placement.modules-walked"] ?? 0).toBe(rerooted.length);
      expect(rerooted).toEqual(withAnotherRoot(cold.facts));
      if (_label === "placement and environment reads") expect(rerooted.length).toBeGreaterThan(0);
      // The restored files issue the same normalization sidecars again.
      expect(
        projectNormalizationSnapshotV1(
          restored.facts.derived,
          projectFactAnalysisSnapshotV1(restored.facts),
        ),
      ).toEqual(snapshot);
      expect(restored.work.parsedSourceUnits).toBeLessThan(cold.work.parsedSourceUnits);
      expect(restored.work.parsedSourceUnits).toBe(0);
      expect(restored.work.declarationSummaryUnits).toBe(0);
      expect(restored.work.resolution.resolutionFactHashes).toBe(0);
      expect(restored.work.semanticInventories.inventoryRowsHashed).toBe(0);
      // Restoring and flushing preserves the original unit encodings.
      const flushed = projectNormalizationSnapshotV1(
        restored.facts.derived,
        projectFactAnalysisSnapshotV1(restored.facts),
      )!;
      expect(flushed.units.map((bytes) => new TextDecoder().decode(bytes))).toEqual(
        snapshot!.units.map((bytes) => new TextDecoder().decode(bytes)),
      );
      expect(
        flushed.analysis!.units.every((bytes, at) => bytes === snapshot!.analysis!.units[at]),
      ).toBe(true);
    },
    60_000,
  );

  test("restore shares parsed analysis and copies only module shells and maps", async () => {
    const files = FIXTURES["inline server function, comments, styles and components"]!;
    const input = {
      recordStore: { readCatalogRecords: () => new Map() },
      source: sourceOf(files),
      assets: { revision: 1 as const, assets: [] },
      derivationContext: context(),
    };
    const cold = await deriveColdProjectFacts(input, signal);
    await prepareProjectFactAnalysisSnapshotV1(cold.facts);
    const snapshot = projectNormalizationSnapshotV1(
      cold.facts.derived,
      projectFactAnalysisSnapshotV1(cold.facts),
    )!;
    const prefix = "authoring.deeply-immutable.copied.";
    const copied: Record<string, number> = {};
    const global = globalThis as { __karstWorkSinkV1?: WorkSinkV1 };
    const prior = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count(name, amount) {
        if (name.startsWith(prefix))
          copied[name.slice(prefix.length)] = (copied[name.slice(prefix.length)] ?? 0) + amount;
      },
      span() {},
      mark() {},
    };
    try {
      const restored = await deriveColdProjectFacts(
        { ...input, restoredNormalization: { normalized: cold.facts.normalized, snapshot } },
        signal,
      );
      expect(restored.work.parsedSourceUnits).toBe(0);
    } finally {
      if (prior === undefined) delete global.__karstWorkSinkV1;
      else global.__karstWorkSinkV1 = prior;
    }
    // Two modules. Copied: the shells of each restored derived file and its module (with their
    // imports array and retained-expression set) and of each correspondence row, plus the outer
    // correspondence shell and flattened declaration list; and new Maps. The parsed analysis rows
    // (164 arrays and 169 objects when copied) are frozen in place and shared.
    expect(copied.array).toBe(3);
    expect(copied.object).toBe(10);
    expect(copied.set).toBe(2);
    expect(copied.bytes).toBeUndefined();
    expect(copied.map).toBeGreaterThan(0);
  });

  test("restore seeds the stored unit environment names by unit id", async () => {
    const input = {
      recordStore: { readCatalogRecords: () => new Map() },
      source: sourceOf(FIXTURES.tiny!),
      assets: { revision: 1 as const, assets: [] },
      derivationContext: context(),
    };
    const cold = await deriveColdProjectFacts(input, signal);
    await prepareProjectFactAnalysisSnapshotV1(cold.facts);
    const snapshot = projectNormalizationSnapshotV1(
      cold.facts.derived,
      projectFactAnalysisSnapshotV1(cold.facts, [
        ["server", "u:restored-names", ["PUBLIC_STORED"]],
      ]),
    )!;
    await deriveColdProjectFacts(
      { ...input, restoredNormalization: { normalized: cold.facts.normalized, snapshot } },
      signal,
    );
    // The unit's own module reads nothing: the stored names stand in for its walk.
    const unit = {
      id: "u:restored-names",
      node: cold.facts.derived.files[0]!.module.nf,
      unit: { projection: "server", body: [] },
    };
    expect(unitEnvironmentReadNamesV1([unit])).toEqual(["PUBLIC_STORED"]);
  });

  test("restore derives each import manifest from the restored import nodes", async () => {
    const files = FIXTURES["re-exports, barrel routing and unused type bindings"]!;
    const input = {
      recordStore: { readCatalogRecords: () => new Map() },
      source: sourceOf(files),
      assets: { revision: 1 as const, assets: [] },
      derivationContext: context(),
    };
    const cold = await deriveColdProjectFacts(input, signal);
    await prepareProjectFactAnalysisSnapshotV1(cold.facts);
    const snapshot = projectNormalizationSnapshotV1(
      cold.facts.derived,
      projectFactAnalysisSnapshotV1(cold.facts),
    )!;
    const modules = Object.entries(files).map(([path, source]) => ({ path, source }));
    const mainImports = (units: readonly Uint8Array[]) =>
      restoredNormProjectV1(modules, cold.facts.normalized, { ...snapshot, units }, []).files.find(
        (file) => file.path === "app/main.ts",
      )!.imports;
    // Routed through the barrel to the declaring module.
    expect(mainImports(snapshot.units)).toEqual([
      { local: "value", imported: "value", specifier: "./value.ts" },
    ]);
    // The snapshot stores no manifest: restore derives it from the import nodes.
    for (const bytes of snapshot.units) {
      expect(JSON.parse(new TextDecoder().decode(bytes)).sidecar).not.toHaveProperty("imports");
    }
    const derived = snapshot.analysis.units
      .map((bytes) => JSON.parse(new TextDecoder().decode(bytes)).derived)
      .filter((row) => row !== null);
    expect(derived.map((row) => Object.keys(row).sort())).toEqual(
      derived.map(() => ["module", "path"]),
    );
    expect(derived.length).toBeGreaterThan(0);
  });

  test("restored analysis binds the exact admission configuration", async () => {
    const { id: _id, ...authorities } = context();
    const derivationContext = resolvedDerivationContextV1({
      ...authorities,
      admissionConfiguration: {
        ...DEFAULT_ADMISSION_CONFIGURATION_V1,
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "strict",
        ssr: false,
      },
    });
    const input = {
      recordStore: { readCatalogRecords: () => new Map() },
      source: sourceOf({ "app/main.ts": "export function value(){ return 1; }" }),
      assets: { revision: 1 as const, assets: [] },
      derivationContext,
    };
    const cold = await deriveColdProjectFacts(input, signal);
    await prepareProjectFactAnalysisSnapshotV1(cold.facts);
    const snapshot = projectNormalizationSnapshotV1(
      cold.facts.derived,
      projectFactAnalysisSnapshotV1(cold.facts),
    )!;
    const restored = await deriveColdProjectFacts(
      { ...input, restoredNormalization: { normalized: cold.facts.normalized, snapshot } },
      signal,
    );
    expect(restored.work.parsedSourceUnits).toBe(0);
    expect(restored.facts.admissionConfiguration).toEqual(derivationContext.admissionConfiguration);
    const projectUnit = JSON.parse(new TextDecoder().decode(snapshot.analysis!.projectUnit));
    expect(projectUnit.admissionConfiguration).toEqual(derivationContext.admissionConfiguration);
    for (const admissionConfiguration of [undefined, DEFAULT_ADMISSION_CONFIGURATION_V1]) {
      const altered = {
        ...snapshot,
        analysis: {
          ...snapshot.analysis!,
          projectUnit: E.encode(JSON.stringify({ ...projectUnit, admissionConfiguration })),
        },
      };
      await expect(
        deriveColdProjectFacts(
          {
            ...input,
            restoredNormalization: { normalized: cold.facts.normalized, snapshot: altered },
          },
          signal,
        ),
      ).rejects.toThrow();
    }
  });
  test("unchanged diagnostic owners encode only their small index on another flush", async () => {
    const cold = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: sourceOf(FIXTURES.tiny!),
        assets: { revision: 1 as const, assets: [] },
        derivationContext: context(),
      },
      signal,
    );
    await prepareProjectFactAnalysisSnapshotV1(cold.facts);
    const original = projectFactAnalysisSnapshotV1(cold.facts);
    expect(cold.facts.diagnostics).toEqual([]);
    const global = globalThis as { __karstWorkSinkV1?: WorkSinkV1 };
    const prior = global.__karstWorkSinkV1;
    let encoded = 0;
    global.__karstWorkSinkV1 = {
      count(name, amount) {
        if (name === "service.analysis-snapshot.parts.diagnosticOwners.encoded") encoded += amount;
      },
      span() {},
      mark() {},
    };
    try {
      const next = projectFactAnalysisSnapshotV1(cold.facts);
      // The outer index is new; every unchanged module's diagnostic-owner tuple is retained.
      expect(encoded).toBe(1);
      expect(
        next.projectParts.filter(
          (part) => !original.projectParts.some((prior) => prior.objectId === part.objectId),
        ).length,
      ).toBeLessThan(20);
    } finally {
      if (prior === undefined) delete global.__karstWorkSinkV1;
      else global.__karstWorkSinkV1 = prior;
    }
  });
});
