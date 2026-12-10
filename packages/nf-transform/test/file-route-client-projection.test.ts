/**
 * The browser projection of a mixed route file against the installed
 * filesystem-routing 0.5.0 tree-shake transform: the browser keeps exactly the top-level bindings
 * upstream's client pick (`default` plus every non-method export) keeps.
 */
import ts from "@typescript/typescript6";
import { treeShake } from "filesystem-routing/vite";
import { describe, expect, test } from "vitest";

import {
  fileRouteClientProjectV1,
  fileRouteMixedClientProjectionV1,
  serverBodyImportLocalsV1,
} from "../src/file-route-client-projection";
import { FILE_ROUTE_HTTP_METHODS } from "../src/native-facts-file-routes";
import { normalizeProjectModules } from "./solid-source";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const MODULES: Readonly<Record<string, string>> = {
  "src/lib/secret.ts":
    'export function secret(): string { return "s"; }\nexport function sideEffect(): number { return 1; }\n',
  "src/lib/shared.ts":
    'export function shared(): string { return "x"; }\nexport const obj = { x: 1, y: 2 };\n',
};

/** Mixed route files: handler-only helpers, shared helpers, unreferenced and destructured bindings. */
const CASES: Readonly<Record<string, string>> = {
  basic: [
    'import { secret, sideEffect } from "./lib/secret";',
    'import { shared } from "./lib/shared";',
    "const effect = sideEffect();",
    "const unused = 1;",
    "function viaHandler(): string { return secret() + effect; }",
    "export function GET(): string { return viaHandler() + shared(); }",
    "export default function Page() { return <h1>{shared()}</h1>; }",
  ].join("\n"),
  chain: [
    'import { shared, obj } from "./lib/shared";',
    "function b(): string { return shared(); }",
    "function a(): string { return b() + 1; }",
    "const { x, y } = obj;",
    "export const route = { info: { title: b() } };",
    "export function POST(): string { return a() + x; }",
    "export function GET(): string { return a(); }",
    "export default function Page() { return <p>{b()}</p>; }",
  ].join("\n"),
  component: [
    'import { secret } from "./lib/secret";',
    "function Badge() { return <b>badge</b>; }",
    "function Report() { return <i>{secret()}</i>; }",
    "export function GET() { return String(Report); }",
    "export default function Page() { return <main><Badge /></main>; }",
  ].join("\n"),
};

/** Top-level binding names of `source`: declarations and import specifier locals. */
function topLevelNames(source: string): string[] {
  const file = ts.createSourceFile(
    "route.tsx",
    source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TSX,
  );
  const names: string[] = [];
  const bindings = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) names.push(name.text);
    else
      for (const element of name.elements)
        if (!ts.isOmittedExpression(element)) bindings(element.name);
  };
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.name !== undefined) names.push(clause.name.text);
      const named = clause?.namedBindings;
      if (named !== undefined && ts.isNamespaceImport(named)) names.push(named.name.text);
      else if (named !== undefined)
        for (const element of named.elements) names.push(element.name.text);
    } else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
      if (statement.name !== undefined) names.push(statement.name.text);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) bindings(declaration.name);
    }
  }
  return names.sort();
}

async function upstreamClient(source: string): Promise<string[]> {
  const exported = topLevelNames(source).filter((name) =>
    new RegExp(`export (?:const|function) ${name}\\b`, "u").test(source),
  );
  const pick = [
    "default",
    ...exported.filter((name) => !(FILE_ROUTE_HTTP_METHODS as readonly string[]).includes(name)),
  ];
  const plugin = treeShake() as unknown as {
    transform: (code: string, id: string) => Promise<{ code: string } | undefined>;
  };
  const transformed = await plugin.transform(
    source,
    `/src/route.tsx?${pick.map((name) => `pick=${name}`).join("&")}`,
  );
  return topLevelNames(transformed!.code);
}

describe("mixed route file browser projection", () => {
  test.each(Object.keys(CASES))(
    "keeps the bindings upstream's client pick keeps (%s)",
    async (name) => {
      const source = CASES[name]!;
      const normalized = await normalizeProjectModules(
        Object.entries({ ...MODULES, "src/route.tsx": source }).map(([path, text]) => ({
          path,
          source: text,
        })),
        { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
      );
      const module = normalized.files.find((file) => file.path === "src/route.tsx")!.nf;
      const projection = fileRouteMixedClientProjectionV1(module)!;
      const kept = topLevelNames(source).filter(
        (local) =>
          !projection.omittedDeclarations.has(local) && !projection.omittedImportLocals.has(local),
      );
      // One deviation: projection is per top-level statement, so `const { x, y } = obj` keeps `x`
      // beside the kept `y`; upstream drops the handler-only `x` property. Its initializer runs either way.
      const upstream = await upstreamClient(source);
      expect(kept).toEqual(name === "chain" ? [...upstream, "x"].sort() : upstream);
      expect(projection.referencedMethods).toEqual([]);
      // Projected once per module NF.
      expect(fileRouteMixedClientProjectionV1(module)).toBe(projection);
    },
  );

  test("names the methods kept code reads, and projects nothing for a page or handler file alone", async () => {
    const normalized = await normalizeProjectModules(
      [
        {
          path: "src/reads.tsx",
          source:
            'export function GET() { return "g"; }\nexport default function Page() { return <p>{String(GET)}</p>; }\n',
        },
        {
          path: "src/page.tsx",
          source: "export default function Page() { return <p>page</p>; }\n",
        },
        { path: "src/handler.ts", source: 'export function GET() { return "g"; }\n' },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    );
    const at = (path: string) => normalized.files.find((file) => file.path === path)!.nf;
    expect(fileRouteMixedClientProjectionV1(at("src/reads.tsx"))).toMatchObject({
      methods: ["GET"],
      referencedMethods: ["GET"],
    });
    expect(
      fileRouteMixedClientProjectionV1(at("src/reads.tsx"))!.omittedDeclarations.has("GET"),
    ).toBe(true);
    expect(fileRouteMixedClientProjectionV1(at("src/page.tsx"))).toBeUndefined();
    expect(fileRouteMixedClientProjectionV1(at("src/handler.ts"))).toBeUndefined();
  });
});

describe("imports only server bodies read", () => {
  test("are named per module and leave the browser manifest when their target is server-only", async () => {
    const normalized = await normalizeProjectModules(
      [
        {
          path: "src/server/db.ts",
          source:
            'import "server-only";\nexport function listUsers(): string[] { return []; }\nexport function count(): number { return 0; }\n',
        },
        {
          path: "src/lib/format.ts",
          source: "export function format(n: number) { return `${n}`; }\n",
        },
        {
          path: "src/lib/users.ts",
          source: [
            'import { query } from "@solidjs/router";',
            'import { count, listUsers } from "../server/db";',
            'import { format } from "./format";',
            'export const getUsers = query(async (): Promise<string[]> => { "use server"; return listUsers().map(String); }, "users");',
            'export async function total(): Promise<string> { "use server"; return format(count()); }',
            // `format` is also read outside a server body; `count` only in one.
            "export function label(n: number) { return format(n); }",
            "",
          ].join("\n"),
        },
        {
          path: "src/lib/admin.ts",
          source: [
            '"use server";',
            'import { listUsers } from "../server/db";',
            "export async function all(): Promise<string[]> { return listUsers(); }",
            "export const first = async (): Promise<string | undefined> => listUsers()[0];",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    );
    const users = normalized.files.find((file) => file.path === "src/lib/users.ts")!;
    const locals = serverBodyImportLocalsV1(users.nf);
    expect([...locals].sort()).toEqual(["count", "listUsers"]);
    expect(serverBodyImportLocalsV1(users.nf)).toBe(locals);
    // A `"use server"` module's exported functions are server bodies too.
    const admin = normalized.files.find((file) => file.path === "src/lib/admin.ts")!;
    expect([...serverBodyImportLocalsV1(admin.nf)]).toEqual(["listUsers"]);

    const imports = (project: typeof normalized) =>
      project.files
        .find((file) => file.path === "src/lib/users.ts")!
        .imports.map((row) => row.local)
        .sort();
    expect(fileRouteClientProjectV1(normalized, undefined)).toBe(normalized);
    const projected = fileRouteClientProjectV1(
      normalized,
      undefined,
      new Set(["src/server/db.ts"]),
    );
    expect(projected.files.map((file) => file.path)).toEqual([
      "src/lib/admin.ts",
      "src/lib/format.ts",
      "src/lib/users.ts",
    ]);
    expect(imports(projected)).toEqual(["format", "query"]);
    // A target the browser keeps keeps its rows.
    const kept = fileRouteClientProjectV1(normalized, undefined, new Set(["src/lib/format.ts"]));
    expect(imports(kept)).toEqual(["count", "format", "listUsers", "query"]);
  });
});
