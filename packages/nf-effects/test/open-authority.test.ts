import { moduleCodeStatementsV1, type DeclNode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModules } from "@karst/nf-transform";
import { describe, expect, it } from "vitest";

import {
  closureReachableIds,
  OPEN_AUTHORITY_CAPABILITY_IMPORTS,
  openProjectCallables,
  renderEffect,
  type OpenProjectCallableFile,
} from "../src/index";

const project = async (
  sources: Readonly<Record<string, string>>,
  tables: Readonly<Record<string, OpenProjectCallableFile["tableImports"]>> = {},
): Promise<OpenProjectCallableFile[]> =>
  (
    await normalizeProjectModules(
      Object.entries(sources).map(([path, source]) => ({ path, source })),
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsServerTierSpecifier: () => true },
    )
  ).files.map((file) => ({
    path: file.path,
    module: file.nf,
    imports: file.imports,
    ...(tables[file.path] === undefined ? {} : { tableImports: tables[file.path] }),
  }));

describe("the off-mode twin of project callable analysis", () => {
  it("gives every root the same open authority, whatever the project", async () => {
    const files = await project({
      "app/data.ts": [
        'import { find } from "karst/db";',
        'export async function list() { "use server"; return find({ collection: "task" }); }',
        'export async function plain() { "use server"; return 1; }',
        "",
      ].join("\n"),
    });
    const { closures } = openProjectCallables({
      files,
      roots: [
        { modulePath: "app/data.ts", localName: "plain" },
        { modulePath: "app/data.ts", localName: "list" },
      ],
    });
    // The analyzer's order: root keys by UTF-16 code unit.
    expect(closures.map((closure) => closure.root.localName)).toEqual(["list", "plain"]);
    for (const closure of closures) {
      expect(closure.envelope.name).toBe(closure.root.localName);
      expect(closure.envelope.effects.map(renderEffect)).toEqual([
        "reads ctx.* (envelope)",
        "reads db.* (envelope)",
        "writes db.* (envelope)",
      ]);
      // No declaration's own effect: an interpreted row keeps an empty direct data slice.
      expect(closure.effects.direct).toEqual([]);
      expect(closure.capabilityImports).toBe(OPEN_AUTHORITY_CAPABILITY_IMPORTS);
      expect(closure.capabilityImports.map((row) => row.path.join("."))).toEqual([
        "auth.asSystem",
        "db",
        "me",
        "storage",
      ]);
    }
    expect(closures[0]!.declarationId).not.toBe(closures[1]!.declarationId);
  });

  it("keeps the table imports reached code mentions, from every reached module", async () => {
    const files = await project(
      {
        "app/helper.ts": [
          'import { audit, unused } from "karst/db/schema";',
          'export async function byId(id: string) { "use server"; return [audit, id]; }',
          'export async function never() { "use server"; return unused; }',
          "",
        ].join("\n"),
        "app/data.ts": [
          'import { task } from "karst/db/schema";',
          'import { byId } from "./helper";',
          'export async function load() { "use server"; return [task, await byId("x")]; }',
          "",
        ].join("\n"),
      },
      {
        "app/helper.ts": [
          { local: "audit", entity: "Audit" },
          { local: "unused", entity: "Unused" },
        ],
        "app/data.ts": [{ local: "task", entity: "Task" }],
      },
    );
    const [closure] = openProjectCallables({
      files,
      roots: [{ modulePath: "app/data.ts", localName: "load" }],
    }).closures;
    expect(closure!.tableImports).toEqual([
      { local: "audit", entity: "Audit" },
      { local: "task", entity: "Task" },
    ]);
    expect(closure!.reachedDeclarations.map((row) => row.localName)).toEqual(["load", "byId"]);
  });

  it("covers a nameless statement that writes into a reached holder in the version ids", async () => {
    const files = await project({
      "app/registry.ts": "export const registry = new Map<string, () => unknown>();\n",
      "app/fill.ts": [
        'import { registry } from "./registry";',
        'export async function act() { "use server"; return 1; }',
        'registry.set("a", act);',
        "",
      ].join("\n"),
      "app/run.ts": [
        'import { registry } from "./registry";',
        'export async function run() { "use server"; return registry.get("a")!(); }',
        "",
      ].join("\n"),
    });
    const [closure] = openProjectCallables({
      files,
      roots: [{ modulePath: "app/run.ts", localName: "run" }],
    }).closures;
    expect(closure!.reachedStatements).toEqual([
      { modulePath: "app/fill.ts", statementId: expect.any(String) },
    ]);
    const ids = closureReachableIds(closure!);
    expect(ids).toContain(closure!.reachedStatements![0]!.statementId);
    // The root's own id is the version's declaration id, not a reached one.
    expect(ids).not.toContain(closure!.declarationId);
  });

  it("returns a previous closure that states the same facts, and a new one when reach changed", async () => {
    const sources = (fill: string) => ({
      "app/registry.ts": "export const registry = new Map<string, () => unknown>();\n",
      "app/fill.ts": [
        'import { registry } from "./registry";',
        'export async function act() { "use server"; return 1; }',
        fill,
        "",
      ].join("\n"),
      "app/run.ts": [
        'import { registry } from "./registry";',
        'export async function run() { "use server"; return registry.get("a")!(); }',
        "",
      ].join("\n"),
    });
    const roots = [{ modulePath: "app/run.ts", localName: "run" }];
    const files = await project(sources('registry.set("a", act);'));
    const [first] = openProjectCallables({ files, roots }).closures;
    const [kept] = openProjectCallables({ files, roots, previous: () => first }).closures;
    expect(kept).toBe(first);
    // `fill.ts`, which `run` never imports, now writes a different statement into the holder.
    const [changed] = openProjectCallables({
      files: await project(sources('registry.set("a", () => act());')),
      roots,
      previous: () => first,
    }).closures;
    expect(changed).not.toBe(first);
    expect(changed!.reachedStatements).not.toEqual(first!.reachedStatements);
  });

  it("refuses a reached import() in server code other than a constant karst/db, as analysis does", async () => {
    const files = await project({
      "app/db.ts": 'export async function viaDb() { "use server"; return import("karst/db"); }\n',
      "app/const-db.ts":
        'const DB = "karst/db";\nexport async function viaConst() { "use server"; return import(DB); }\n',
      "app/client.ts": [
        'export function pick() { return import("./db"); }',
        'export const later = () => import("./db");',
        "",
      ].join("\n"),
      "app/ops.ts": [
        'import { pick } from "./client";',
        'export async function viaClient() { "use server"; return pick(); }',
        'export async function relative() { "use server"; return import("./db"); }',
        'export async function computed(name: string) { "use server"; return import(name); }',
        'export const inline = () => async () => { "use server"; return import("./db"); };',
        "",
      ].join("\n"),
    });
    const run = (localName: string) =>
      openProjectCallables({ files, roots: [{ modulePath: "app/ops.ts", localName }] });
    // `import("karst/db")` in server code, an import in reached client code, and an import in
    // unreached code (`later`, `relative` from the other roots) all publish.
    expect(
      openProjectCallables({ files, roots: [{ modulePath: "app/db.ts", localName: "viaDb" }] })
        .closures,
    ).toHaveLength(1);
    expect(
      openProjectCallables({
        files,
        roots: [{ modulePath: "app/const-db.ts", localName: "viaConst" }],
      }).closures,
    ).toHaveLength(1);
    expect(run("viaClient").closures).toHaveLength(1);
    for (const [root, name] of [
      ["relative", "relative"],
      ["computed", "computed"],
      ["inline", "inline"],
    ] as const) {
      expect(() => run(root)).toThrow(
        `KST_UNSUPPORTED_SOURCE_FORM: ${name}: dynamic import requires a constant reserved DB module in compiled server code`,
      );
    }
  });

  it("drops another inline site's analysis view from a closure that reaches it through a holder", async () => {
    const [file] = await project({
      "app/main.ts": [
        "let shared = 0;",
        'export const a = async () => { "use server"; return shared; };',
        'export const b = async () => { "use server"; shared += 1; return shared; };',
        "",
      ].join("\n"),
    });
    const statements = moduleCodeStatementsV1(file!.module) as readonly DeclNode[];
    const arrowOf = (node: DeclNode): DeclNode =>
      node.kind === "InlineServerFunction"
        ? node
        : node.children.map(arrowOf).find((found) => found !== undefined)!;
    // Two analysis views, as authoring adds inline sites: each reads the holder `shared`.
    const view = (name: string, from: number) =>
      Object.freeze({
        ...arrowOf(statements[from]!),
        kind: "InlineServerCallableDecl" as const,
        atoms: Object.freeze([name]),
      });
    const viewed = {
      ...file!,
      module: Object.freeze({
        ...file!.module,
        children: Object.freeze([
          ...statements,
          view("#karst-inline:a", 1),
          view("#karst-inline:b", 2),
        ]),
      }),
    };
    const [closure] = openProjectCallables({
      files: [viewed as OpenProjectCallableFile],
      roots: [{ modulePath: "app/main.ts", localName: "#karst-inline:a" }],
    }).closures;
    const names = closure!.reachedDeclarations.map((row) => row.localName);
    expect(names[0]).toBe("#karst-inline:a");
    expect(names).toContain("b");
    expect(names).not.toContain("#karst-inline:b");
  });
});
