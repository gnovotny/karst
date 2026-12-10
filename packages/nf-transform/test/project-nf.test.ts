/**
 * Project source model + emission envelope, export flags + import manifests.
 * Path validation (KST_MODULE_PATH_INVALID), canonical order, `// file: <path>` splitter
 * named-only export/import normalization.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { describe, expect, test, vi } from "vitest";

const PROJECT_PARSE_SPY = vi.hoisted(() => ({
  visit: undefined as ((fileName: string, source: string) => void) | undefined,
}));

vi.mock("@typescript/typescript6", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@typescript/typescript6")>();
  const compiler = new Proxy((actual as unknown as { readonly default: typeof actual }).default, {
    get(target, property, receiver) {
      if (property !== "createSourceFile") return Reflect.get(target, property, receiver);
      return (...args: Parameters<typeof target.createSourceFile>) => {
        PROJECT_PARSE_SPY.visit?.(args[0], args[1]);
        return target.createSourceFile(...args);
      };
    },
  });
  return { ...actual, default: compiler };
});

import { decode, encode } from "@karst/nf-core";

import { emitProjectDialectDts } from "../src/dts";
import { parseModuleToProto, parseToProto } from "../src/normalize";
import { normalizeSource } from "./solid-source";
import { printProject } from "../src/print-project";
import {
  canonicalFileOrder,
  exportedValueNamesV1,
  normalizeProjectModules,
  normalizeProjectModulesForColdDerivation,
  normalizedFileOwnsDeclarationV1,
  projectIdOf,
  issuedSpansOfV1,
  splitFileEnvelope,
  validateNormalizedProjectV1,
  validateProjectPaths,
  type NormFile,
  type NormalizeProjectOptions,
  type ProjectSource,
  sourceUseRowsV1,
} from "../src/project";
import {
  classifyProjectSpecifier,
  isCanonicalProjectModulePath,
  relativeSpecifier,
  resolveCssSpecifier,
  resolveProjectSpecifier,
  resolveSpecifier,
} from "@karst/nf-core";
import { MAX_NF_DEPTH, NormalizeError } from "../src/proto";
import {
  collectFreeReferences,
  importTargetOf,
  isImportStatement,
  moduleIsServerOnlyV1,
  plainRelativeSpecifier,
  type NormNode,
} from "@karst/nf-core";
import { SideEffectImport } from "@karst/nf-core/nodes";
import { GROUPS } from "./fixtures/groups";
import { formatDiagnostics, typecheckProjectFiles } from "../src/testing";
import { admitWireProject } from "../src/wire-admission";
import { declaredTypeParams } from "./support/declared-type-params";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const HERE = dirname(fileURLToPath(import.meta.url));
const GOLDEN_PATH = join(HERE, "goldens", "normalize.json");
const FIXTURES = join(HERE, "fixtures");

const typecheckProfileDts = (
  files: ReadonlyArray<{ path: string; text: string }>,
  dts: string,
): readonly ts.Diagnostic[] => typecheckProjectFiles(files, dts, "karst-v01-profile-dts-");

const formatProfileDiags = (diags: readonly ts.Diagnostic[]): string =>
  formatDiagnostics(diags, { withCode: false });

function profileDts(): string {
  return emitProjectDialectDts({ topicNames: ["storage"] });
}

function loadFixture(name: string, paths: readonly string[]): ProjectSource {
  return paths.map((path) => ({
    path,
    source: readFileSync(join(FIXTURES, name, path), "utf8"),
  }));
}

/** The value names `path` exports. Exports belong to their module. */
function exportedBy(
  project: { readonly files: readonly NormFile[] },
  path: string,
): readonly string[] {
  return exportedValueNamesV1(project.files.find((file) => file.path === path)!.nf);
}

async function expectProjectReject(
  files: ProjectSource,
  code:
    | "KST_UNRESOLVED_IDENTIFIER"
    | "KST_DUPLICATE_DECLARATION"
    | "KST_IMPORT_EXPORT_FORM_UNSUPPORTED"
    | "KST_UNRESOLVED_IMPORT"
    | "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED"
    | "KST_DUPLICATE_IMPORT_LOCAL"
    | "KST_CSS_MODULES_UNSUPPORTED",
  repairId: string,
  options?: NormalizeProjectOptions,
): Promise<NormalizeError> {
  let caught: unknown;
  try {
    await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS, ...options });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(NormalizeError);
  const err = caught as NormalizeError;
  expect(err.code).toBe(code);
  expect(err.fault).toBe("user");
  expect(err.repair?.id).toBe(repairId);
  return err;
}

/** Test-local join that mirrors the pinned envelope (column-0 `// file:` markers). */
function joinFileEnvelope(files: ProjectSource): string {
  return files.map((f) => `// file: ${f.path}\n${f.source}`).join("\n");
}

function expectPathReject(files: ProjectSource, pathHint?: string): void {
  let caught: unknown;
  try {
    validateProjectPaths(files);
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(NormalizeError);
  const err = caught as NormalizeError;
  expect(err.code).toBe("KST_MODULE_PATH_INVALID");
  expect(err.fault).toBe("user");
  expect(err.repair).toEqual({
    id: "fix-path",
    params: expect.objectContaining({ path: expect.any(String) }),
  });
  if (pathHint !== undefined) {
    expect(err.repair?.params?.["path"]).toBe(pathHint);
  }
}

async function expectStrictBindingReject(files: ProjectSource, name: string): Promise<void> {
  let caught: unknown;
  try {
    await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(NormalizeError);
  const err = caught as NormalizeError;
  expect(err.code).toBe("KST_RESERVED_BINDING_NAME");
  expect(err.fault).toBe("user");
  expect(err.detail).toBe(
    `binding name ${JSON.stringify(name)} is invalid in the canonical strict external module`,
  );
  expect(withoutCandidateLocation(err.repair)).toEqual({
    id: "rename-declaration",
    params: { name, candidateFile: files.at(-1)!.path },
  });
}

/** Repair metadata without any candidate param, the candidate file included. */
function withoutCandidateSite(repair: NormalizeError["repair"] | undefined): {
  readonly id?: string;
  readonly params?: Readonly<Record<string, unknown>>;
} {
  const located = withoutCandidateLocation(repair) as NormalizeError["repair"] | undefined;
  if (located?.params === undefined) return located ?? {};
  const { candidateFile: _file, ...params } = located.params;
  return Object.keys(params).length === 0 ? { id: located.id } : { ...located, params };
}

/** Repair metadata without the candidate location every located refusal adds. */
function withoutCandidateLocation(repair: NormalizeError["repair"] | undefined): unknown {
  if (repair?.params === undefined) return repair;
  const {
    candidateStart: _start,
    candidateEnd: _end,
    candidateLine: _line,
    candidateColumn: _column,
    candidateDeclaration: _declaration,
    ...params
  } = repair.params;
  return Object.keys(params).length === 0 ? { id: repair.id } : { ...repair, params };
}

async function expectParseReject(source: string): Promise<void> {
  let caught: unknown;
  try {
    await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(NormalizeError);
  const err = caught as NormalizeError;
  expect(err.code).toBe("KST_PARSE_ERROR");
  expect(err.repair?.id).not.toBe("rename-declaration");
}

/** Exact-source pinned compiler oracle used to cross-check probe admission. */
function pinnedStrictModuleDiagnostics(source: string): readonly ts.Diagnostic[] {
  const fileName = "/probe.tsx";
  const options: ts.CompilerOptions = {
    jsx: ts.JsxEmit.Preserve,
    module: ts.ModuleKind.ESNext,
    noLib: true,
    noResolve: true,
    strict: true,
    target: ts.ScriptTarget.Latest,
  };
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    options.target!,
    true,
    ts.ScriptKind.TSX,
  );
  const host = ts.createCompilerHost(options, true);
  host.fileExists = (path) => path === fileName;
  host.readFile = (path) => (path === fileName ? source : undefined);
  host.getSourceFile = (path) => (path === fileName ? sourceFile : undefined);
  host.writeFile = () => {};
  const program = ts.createProgram([fileName], options, host);
  return [
    ...((sourceFile as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] })
      .parseDiagnostics ?? []),
    ...program.getSemanticDiagnostics(sourceFile),
  ];
}

describe("validateProjectPaths", () => {
  test("accepts repo-relative forward-slash .tsx paths", () => {
    expect(() =>
      validateProjectPaths([
        { path: "app/main.tsx", source: "" },
        { path: "app/tasks.tsx", source: "" },
        { path: "lib/util-1.tsx", source: "" },
      ]),
    ).not.toThrow();
  });

  test("rejects path traversal (..)", () => {
    expectPathReject([{ path: "../evil.tsx", source: "" }], "../evil.tsx");
    expectPathReject([{ path: "app/../evil.tsx", source: "" }], "app/../evil.tsx");
  });

  test("rejects duplicate paths", () => {
    expectPathReject(
      [
        { path: "app/main.tsx", source: "a" },
        { path: "app/main.tsx", source: "b" },
      ],
      "app/main.tsx",
    );
  });

  test("rejects backslash separators", () => {
    expectPathReject([{ path: "app\\main.tsx", source: "" }], "app\\main.tsx");
  });

  test("rejects non-module extensions", () => {
    expectPathReject([{ path: "app/main.jsx", source: "" }], "app/main.jsx");
    expectPathReject([{ path: "app/main.js", source: "" }], "app/main.js");
  });

  test("rejects declaration files as ordinary authored modules", () => {
    expectPathReject(
      [{ path: "app/types.d.ts", source: "export interface Row {}\n" }],
      "app/types.d.ts",
    );
    expect(isCanonicalProjectModulePath("app/types.d.ts")).toBe(false);
  });

  test("accepts repo-relative .ts paths and dotted server stems", () => {
    expect(() =>
      validateProjectPaths([
        { path: "app/main.tsx", source: "" },
        { path: "app/todos.server.ts", source: "" },
      ]),
    ).not.toThrow();
    expect(isCanonicalProjectModulePath("app/todos.server.ts")).toBe(true);
    expect(isCanonicalProjectModulePath("app/main.tsx")).toBe(true);
  });

  test("rejects absolute and empty paths", () => {
    expectPathReject([{ path: "/app/main.tsx", source: "" }], "/app/main.tsx");
    expectPathReject([{ path: "", source: "" }], "");
  });

  test("accepts conventional mixed-case TSX paths", () => {
    expect(() =>
      validateProjectPaths([
        { path: "src/App.tsx", source: "" },
        { path: "src/components/Button.tsx", source: "" },
      ]),
    ).not.toThrow();
  });

  test("accepts whole route-convention segments and checks `..` per segment", () => {
    const routePaths = [
      "src/routes/users/[id].tsx",
      "src/routes/[...rest].tsx",
      "src/routes/docs/[[page]].tsx",
      "src/routes/(admin)/settings.tsx",
      "src/routes/(admin).tsx",
      "src/routes/[org]/[repo]/index.ts",
      "src/routes/api/[...path].ts",
    ];
    expect(() =>
      validateProjectPaths(routePaths.map((path) => ({ path, source: "" }))),
    ).not.toThrow();
    for (const path of routePaths) expect(isCanonicalProjectModulePath(path), path).toBe(true);
    for (const path of [
      "src/routes/post-[id].tsx",
      "src/routes/[id]x.tsx",
      "src/routes/[a-b].tsx",
      "src/routes/[...].tsx",
      "src/routes/[..rest].tsx",
      "src/routes/../[id].tsx",
      "src/routes/()/a.tsx",
      "src/routes/[id].d.ts",
      "src/routes/a..b.ts",
    ])
      expect(isCanonicalProjectModulePath(path), path).toBe(false);
  });
});

describe("resolveSpecifier — .ts/.tsx twins", () => {
  const known = new Set(["app/main.tsx", "app/lib.ts", "app/twin.ts", "app/twin.tsx"]);

  test("never fabricates a module identity when an untyped caller omits known paths", () => {
    expect(() => Reflect.apply(resolveSpecifier, undefined, ["app/main.tsx", "./lib"])).toThrow();
  });

  test("relative printing requires known paths and preserves an exact twin extension", () => {
    expect(() =>
      Reflect.apply(relativeSpecifier, undefined, ["app/main.tsx", "app/lib.ts"]),
    ).toThrow();
    expect(
      relativeSpecifier(
        "app/main.tsx",
        "app/lib.ts",
        new Set(["app/main.tsx", "app/lib.ts", "app/lib.tsx"]),
      ),
    ).toBe("./lib.ts");
  });

  test("classifies valid relative paths separately from escapes and external packages", () => {
    expect(classifyProjectSpecifier("app/main.tsx", "./lib")).toBe("project");
    expect(classifyProjectSpecifier("app/main.tsx", "../../outside")).toBe("escape");
    expect(classifyProjectSpecifier("app/main.tsx", "zod")).toBe("external");
  });

  test("explicit extensions resolve exactly", () => {
    expect(resolveSpecifier("app/main.tsx", "./lib.ts", known)).toBe("app/lib.ts");
    expect(resolveSpecifier("app/main.tsx", "./twin.tsx", known)).toBe("app/twin.tsx");
    expect(resolveSpecifier("app/main.tsx", "./twin.ts", known)).toBe("app/twin.ts");
  });

  test("does not resolve .d.ts as an authored module even if supplied as known", () => {
    const withDeclaration = new Set([...known, "app/types.d.ts"]);
    expect(resolveSpecifier("app/main.tsx", "./types.d.ts", withDeclaration)).toBeNull();
    expect(resolveProjectSpecifier("app/main.tsx", "./types.d.ts", withDeclaration)).toEqual({
      kind: "missing",
    });
  });

  test("extensionless resolves the unique existing module", () => {
    expect(resolveSpecifier("app/main.tsx", "./lib", known)).toBe("app/lib.ts");
    expect(resolveProjectSpecifier("app/main.tsx", "./lib", known)).toEqual({
      kind: "resolved",
      path: "app/lib.ts",
    });
  });
});

describe("normalizeProjectModules — .ts modules", () => {
  test("admits an ordinary .ts helper imported from .tsx", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/lib.ts",
          source: "export function labelOf(id: string): string { return id; }\n",
        },
        {
          path: "app/main.tsx",
          source: [
            'import { labelOf } from "./lib";',
            "function show(id: string) { return labelOf(id); }",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(project.files.map((file) => file.path)).toEqual(["app/lib.ts", "app/main.tsx"]);
    const printed = printProject(project);
    const again = await normalizeProjectModules(
      printed.map((file) => ({ path: file.path, source: file.text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(printProject(again).map((file) => file.text)).toEqual(printed.map((file) => file.text));
  });
});

describe("canonicalFileOrder", () => {
  test("sorts lexicographically by path", () => {
    const files: ProjectSource = [
      { path: "z/last.tsx", source: "z" },
      { path: "a/first.tsx", source: "a" },
      { path: "m/mid.tsx", source: "m" },
    ];
    expect(canonicalFileOrder(files).map((f) => f.path)).toEqual([
      "a/first.tsx",
      "m/mid.tsx",
      "z/last.tsx",
    ]);
  });

  test("orders mixed .ts/.tsx paths bytewise without preferring discovery order", () => {
    const files: ProjectSource = [
      { path: "app/twin.tsx", source: "tsx" },
      { path: "app/main.tsx", source: "main" },
      { path: "app/twin.ts", source: "ts" },
    ];
    expect(canonicalFileOrder(files).map((f) => f.path)).toEqual([
      "app/main.tsx",
      "app/twin.ts",
      "app/twin.tsx",
    ]);
  });

  test("is stable for equal paths (preserves relative order)", () => {
    const files: ProjectSource = [
      { path: "same.tsx", source: "first" },
      { path: "same.tsx", source: "second" },
      { path: "other.tsx", source: "o" },
    ];
    const ordered = canonicalFileOrder(files);
    expect(ordered.map((f) => f.source)).toEqual(["o", "first", "second"]);
  });

  test("does not mutate the input array", () => {
    const files: ProjectSource = [
      { path: "b.tsx", source: "b" },
      { path: "a.tsx", source: "a" },
    ];
    const before = files.map((f) => f.path);
    canonicalFileOrder(files);
    expect(files.map((f) => f.path)).toEqual(before);
  });
});

describe("splitFileEnvelope", () => {
  test("no-marker text is a single app/main.tsx file", () => {
    const text = "const root = <Stack />;\n";
    expect(splitFileEnvelope(text)).toEqual([{ path: "app/main.tsx", source: text }]);
  });

  test("empty text is a single empty app/main.tsx", () => {
    expect(splitFileEnvelope("")).toEqual([{ path: "app/main.tsx", source: "" }]);
  });

  test("splits on column-0 // file: markers", () => {
    const text = [
      "// file: app/main.tsx",
      "const root = <Stack />;",
      "// file: app/tasks.tsx",
      "export function list() { return null }",
    ].join("\n");
    expect(splitFileEnvelope(text)).toEqual([
      { path: "app/main.tsx", source: "const root = <Stack />;" },
      { path: "app/tasks.tsx", source: "export function list() { return null }" },
    ]);
  });

  test("text before the first marker belongs to app/main.tsx", () => {
    const text = [
      "const preamble = true;",
      "// file: app/other.tsx",
      "export function other() { return null }",
    ].join("\n");
    expect(splitFileEnvelope(text)).toEqual([
      { path: "app/main.tsx", source: "const preamble = true;" },
      { path: "app/other.tsx", source: "export function other() { return null }" },
    ]);
  });

  test("indented // file: is not a marker", () => {
    const text = "  // file: not-a-marker.tsx\nconst x = 1;";
    expect(splitFileEnvelope(text)).toEqual([{ path: "app/main.tsx", source: text }]);
  });

  test("join → split round-trips the file set", () => {
    const files: ProjectSource = [
      { path: "app/main.tsx", source: "const root = <Stack />;" },
      { path: "app/tasks.tsx", source: "export function list() {\n  return null\n}" },
      { path: "app/util.tsx", source: "" },
    ];
    expect(splitFileEnvelope(joinFileEnvelope(files))).toEqual(files);
  });

  test("is total: never throws on arbitrary text", () => {
    expect(() => splitFileEnvelope("// file:\nbad")).not.toThrow();
    expect(() => splitFileEnvelope("// file: app/main.tsx")).not.toThrow();
    expect(() => splitFileEnvelope("no markers at all")).not.toThrow();
  });
});

// ─── export flags + import manifests ────────────────────────────

function expectNamedOnly(source: string): void {
  let caught: unknown;
  try {
    parseModuleToProto(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(NormalizeError);
  const err = caught as NormalizeError;
  expect(err.code).toBe("KST_IMPORT_EXPORT_FORM_UNSUPPORTED");
  expect(err.fault).toBe("user");
  expect(withoutCandidateLocation(err.repair)).toEqual({ id: "use-named" });
}

describe("parseModuleToProto — export flags", () => {
  test("export function f(){} marks FuncDecl exported: true", () => {
    const { proto, imports } = parseModuleToProto("export function f() {}", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(imports).toEqual([]);
    expect(proto.kind).toBe("Module");
    expect(proto.children).toHaveLength(1);
    const decl = proto.children[0]!;
    expect(decl.kind).toBe("FuncDecl");
    expect(decl.atoms).toEqual(["f"]);
    expect(decl.exported).toBe(true);
  });

  test("unexported function f(){} has no exported flag", () => {
    const { proto } = parseModuleToProto("function f() {}", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = proto.children[0]!;
    expect(decl.kind).toBe("FuncDecl");
    expect(decl.exported).toBeUndefined();
  });

  test("exportedness is identity-bearing", async () => {
    const exported = await normalizeSource("export function f() {}", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const plain = await normalizeSource("function f() {}", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(exported.id).not.toBe(plain.id);
    const expFn = exported.children[0]!;
    const plainFn = plain.children[0]!;
    expect(expFn.kind).toBe("FuncDecl");
    expect(plainFn.kind).toBe("FuncDecl");
  });

  test("export const is marked exported on VarDecl", () => {
    const { proto } = parseModuleToProto("export const x = 1;", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = proto.children[0]!;
    expect(decl.kind).toBe("VarDecl");
    expect(decl.exported).toBe(true);
  });
});

describe("parseModuleToProto — import manifests", () => {
  const atomsOf = (node: { readonly kind: string; readonly atoms: readonly string[] }) => [
    node.kind,
    ...node.atoms,
  ];

  test("named import with alias yields manifest binding and one import node", () => {
    const { proto, imports } = parseModuleToProto(
      'import { a as b } from "./x";\nexport const v = b;',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(imports).toEqual([{ local: "b", imported: "a", specifier: "./x" }]);
    expect(atomsOf(proto.children[0]!)).toEqual([
      "ImportDecl",
      "unresolved",
      "app/x",
      "value",
      "a",
      "b",
    ]);
  });

  test("named import without alias maps local === imported", () => {
    const { proto, imports } = parseModuleToProto(
      'import { a } from "./x";\nfunction f() { return a; }',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(imports).toEqual([{ local: "a", imported: "a", specifier: "./x" }]);
    expect(proto.children.map((c) => c.kind)).toEqual(["ImportDecl", "FuncDecl"]);
    expect(proto.children[1]!.exported).toBeUndefined();
  });

  test("multiple named bindings from one specifier are one statement node", () => {
    const { imports, proto } = parseModuleToProto(
      'import { c, a as b } from "./mod";\nexport const v = [b, c];',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(imports).toEqual([
      { local: "c", imported: "c", specifier: "./mod" },
      { local: "b", imported: "a", specifier: "./mod" },
    ]);
    expect(atomsOf(proto.children[0]!)).toEqual([
      "ImportDecl",
      "unresolved",
      "app/mod",
      "value",
      "a",
      "b",
      "value",
      "c",
      "c",
    ]);
  });

  test("an unread binding is a type binding and enters no manifest", () => {
    const { imports, proto } = parseModuleToProto(
      'import { c, a as b } from "./mod";\nexport const v = c;',
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      },
    );
    expect(imports).toEqual([{ local: "c", imported: "c", specifier: "./mod" }]);
    expect(atomsOf(proto.children[0]!)).toEqual([
      "ImportDecl",
      "unresolved",
      "app/mod",
      "type",
      "a",
      "b",
      "value",
      "c",
      "c",
    ]);
  });
});

describe("strict external-module binding names (KST_RESERVED_BINDING_NAME)", () => {
  test.each(["$", "$1", "$$", "$Widget"])(
    "inserts %s literally into the compiler probe and preserves canonical spelling",
    async (name) => {
      const authored = `const ${name} = 1;`;
      expect(pinnedStrictModuleDiagnostics(`export {}; ${authored}`)).toHaveLength(0);

      const project = await normalizeProjectModules([{ path: "app/main.tsx", source: authored }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const printed = printProject(project);
      expect(printed[0]!.text).toContain(`const ${name} = 1;`);
      expect(pinnedStrictModuleDiagnostics(printed[0]!.text)).toHaveLength(0);

      const again = await normalizeProjectModules(
        printed.map((file) => ({ path: file.path, source: file.text })),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(again.files.map((file) => file.nf.id)).toEqual(
        project.files.map((file) => file.nf.id),
      );
      expect(again.autofixCount).toBe(0);
    },
  );

  test.each([
    ["top-level variable", "const await = 1;", "await"],
    ["top-level function", "function yield() { return 1; }", "yield"],
    ["function parameter", "function okay(interface: string) { return interface; }", "interface"],
    ["arrow parameter", "const okay = (implements: string) => implements;", "implements"],
    ["block-local variable", "function outer() { const package = 1; return package; }", "package"],
    [
      "block-local function",
      "function outer() { function private() { return 1; } return private(); }",
      "private",
    ],
    ["for-of variable", "for (const await of [1]) {}", "await"],
    ["top-level eval", "const eval = 0;", "eval"],
    ["top-level arguments", "const arguments = 0;", "arguments"],
    [
      "function parameter arguments",
      "function f(arguments: string) { return arguments; }",
      "arguments",
    ],
    ["arrow parameter this", "const f = (this: string) => 0;", "this"],
    ["block-local eval", "function outer() { const eval = 0; return eval; }", "eval"],
    [
      "block-local arguments function",
      "function outer() { function arguments() { return 1; } return arguments(); }",
      "arguments",
    ],
    ["function parameter eval", "function f(eval: string) { return eval; }", "eval"],
    ["arrow parameter eval", "const f = (eval: string) => eval;", "eval"],
    ["arrow parameter arguments", "const f = (arguments: string) => arguments;", "arguments"],
    ["top-level for-of eval", "for (const eval of [1]) {}", "eval"],
    [
      "block-local for-of arguments",
      "function outer() { for (const arguments of [1]) {} }",
      "arguments",
    ],
  ])(
    "refuses %s bindings invalid after canonical module emission",
    async (_label, source, name) => {
      await expectStrictBindingReject([{ path: "app/main.tsx", source }], name);
    },
  );

  test("refuses a strict-module-invalid local import alias", async () => {
    const alias = "await";
    const source = `import { value as ${alias} } from "./dep";`;
    // The pinned compiler refuses the authored alias too (module resolution aside).
    expect(
      pinnedStrictModuleDiagnostics(source).filter((d) => d.code !== 2307).length,
    ).toBeGreaterThan(0);
    await expectStrictBindingReject(
      [
        { path: "app/dep.tsx", source: "export const value = 1;" },
        { path: "app/main.tsx", source },
      ],
      alias,
    );
  });

  test.each([
    ["const expression keyword if", "const x = if;"],
    ["const expression keyword for", "const x = for;"],
    ["export-default expression keyword", "export default if;"],
    ["incomplete interface", "interface Foo { value:"],
    ["incomplete class", "class Foo { method("],
    ["missing type", "const x: = 1;"],
  ])("keeps KST_PARSE_ERROR for non-binding parse error: %s", async (_label, source) => {
    await expectParseReject(source);
  });

  test.each([
    ["top-level variable", "const async = 1;"],
    ["top-level function", "function async() { return 1; }"],
    ["function parameter", "function okay(async: string) { return async; }"],
    ["arrow parameter", "const okay = (async: string) => async;"],
    ["block-local variable", "function outer() { const async = 1; return async; }"],
    ["block-local function", "function outer() { function async() { return 1; } return async(); }"],
    ["for-of variable", "for (const async of [1]) {}"],
  ])("admits pinned-TypeScript-valid contextual spelling async as a %s", async (_label, source) => {
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const printed = printProject(project);
    expect(pinnedStrictModuleDiagnostics(printed[0]!.text)).toHaveLength(0);
    const again = await normalizeProjectModules(
      printed.map((file) => ({ path: file.path, source: file.text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(again.files.map((file) => file.nf.id)).toEqual(project.files.map((file) => file.nf.id));
    expect(again.autofixCount).toBe(0);
  });

  test.each(["eval", "arguments", "async", "$1"])(
    "admits pinned-TypeScript-valid local import alias %s and reaches a print fixpoint",
    async (alias) => {
      const source = `import { value as ${alias} } from "./dep";\nvoid ${alias};`;
      // Module resolution aside, the pinned compiler admits the authored alias.
      expect(pinnedStrictModuleDiagnostics(source).filter((d) => d.code !== 2307)).toHaveLength(0);
      const project = await normalizeProjectModules(
        [
          { path: "app/dep.tsx", source: "export const value = 1;" },
          { path: "app/main.tsx", source },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const printed = printProject(project);
      const main = printed.find((file) => file.path === "app/main.tsx")!.text;
      expect(main).toContain(`import { value as ${alias} } from "./dep";`);
      expect(pinnedStrictModuleDiagnostics(main).filter((d) => d.code !== 2307)).toHaveLength(0);
      const again = await normalizeProjectModules(
        printed.map((file) => ({ path: file.path, source: file.text })),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(again.files.map((file) => file.nf.id)).toEqual(
        project.files.map((file) => file.nf.id),
      );
      expect(again.autofixCount).toBe(0);
    },
  );

  test("keeps KST_PARSE_ERROR for genuine malformed syntax", async () => {
    let caught: unknown;
    try {
      await normalizeProjectModules([{ path: "app/main.tsx", source: "const = ;" }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(NormalizeError);
    const err = caught as NormalizeError;
    expect(err.code).toBe("KST_PARSE_ERROR");
    expect(err.repair?.id).not.toBe("rename-declaration");
  });

  test("a reserved word in binding position is the parser's KST_PARSE_ERROR", async () => {
    await expectParseReject("const enum = 1;");
  });
});

describe("parseModuleToProto — unsupported module forms fail closed (KST_IMPORT_EXPORT_FORM_UNSUPPORTED)", () => {
  test("default expressions fail closed", () => {
    expectNamedOnly("export default 1;");
  });

  // Sol: ClassDeclaration with export+default must not fall through to KST_UNSUPPORTED_SOURCE_FORM.
  test("export default class declaration fails closed with KST_IMPORT_EXPORT_FORM_UNSUPPORTED (not KST_UNSUPPORTED_SOURCE_FORM)", () => {
    expectNamedOnly("export default class C {}");
  });

  test("project namespace and star imports fail closed", () => {
    expectNamedOnly('import * as ns from "./x";');
  });

  test("vehicle namespace imports are recorded as star identity", () => {
    const { imports } = parseModuleToProto(
      'import * as Solid from "solid-js";\nexport function useIt() { return Solid; }\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(imports).toEqual([{ local: "Solid", imported: "*", specifier: "solid-js" }]);
  });

  // A project side-effect import is a SideEffectImport node; a package side-effect
  // import still fails closed with KST_SIDE_EFFECT_IMPORT_UNSUPPORTED, since the repair is removal.
  test("a project side-effect import is a node; a package one fails closed with KST_SIDE_EFFECT_IMPORT_UNSUPPORTED", () => {
    expect(
      parseModuleToProto('import "./styles";', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }).proto.children.map(({ kind, atoms }) => [kind, ...atoms]),
    ).toEqual([["SideEffectImport", "unresolved", "app/styles"]]);
    let caught: unknown;
    try {
      parseModuleToProto('import "./styles";\nimport "polyfill";', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NormalizeError);
    const err = caught as NormalizeError;
    expect(err.code).toBe("KST_SIDE_EFFECT_IMPORT_UNSUPPORTED");
    expect(err.fault).toBe("user");
    expect(withoutCandidateLocation(err.repair)).toEqual({
      id: "remove-import",
      params: { specifier: "polyfill" },
    });
  });

  // Upstream's marker is the one admitted package side-effect import: a module fact, never a link.
  test('`import "server-only"` is the marker node; `import {} from "server-only"` still refuses', async () => {
    const source = 'import "server-only";\nexport function listUsers(): string[] { return []; }\n';
    const project = await normalizeProjectModules([{ path: "app/server/db.ts", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const module = project.files[0]!.nf;
    expect(module.children[0]).toMatchObject({
      kind: "SideEffectImport",
      atoms: ["package", "server-only"],
    });
    expect(moduleIsServerOnlyV1(module)).toBe(true);
    expect(printProject(project)[0]!.text).toMatch(/^import "server-only";\n/u);
    let caught: unknown;
    try {
      parseModuleToProto('import {} from "server-only";', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toMatchObject({ code: "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED" });
  });

  test("relative global CSS imports are import nodes with project imports in source order", () => {
    const parsed = parseModuleToProto(
      'import "./first.css";\nimport { value } from "./value";\nimport "./second.css";',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(parsed.proto.children.map(({ kind, atoms }) => [kind, ...atoms.slice(0, 2)])).toEqual([
      ["SideEffectImport", "project", "app/first.css"],
      ["ImportDecl", "unresolved", "app/value"],
      ["SideEffectImport", "project", "app/second.css"],
    ]);
  });

  test("CSS Modules refuse with the typed global-CSS repair", () => {
    expect(() =>
      parseModuleToProto('import "./theme.module.css";', { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_CSS_MODULES_UNSUPPORTED",
        fault: "user",
        repair: {
          id: "use-global-css",
          params: expect.objectContaining({ specifier: "./theme.module.css" }),
        },
      }),
    );
  });
});

describe("parseToProto — legacy single-file regression pins", () => {
  test("parseToProto equals parseModuleToProto.proto for legacy sources", () => {
    const src = "function f() { return 1; }\nconst x = f();";
    const legacy = parseToProto(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const { proto, imports } = parseModuleToProto(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(imports).toEqual([]);
    expect(legacy).toEqual(proto);
    expect(legacy.children[0]!.exported).toBeUndefined();
  });

  test("existing single-file fixture hashes are byte-identical to goldens", async () => {
    const goldens = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as Record<string, { id: string }>;
    for (const group of GROUPS) {
      const root = await normalizeSource(group.variants[0]!, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      expect(root.id, group.name).toBe(goldens[group.name]!.id);
    }
  });
});

// ─── normalizeProjectModules + hybrid resolution + autofix ─────────────

describe("normalizeProjectModules — resolution rules", () => {
  test.each(["production", "measured"] as const)(
    "%s project lowering reuses one depth-guard parse per authored file",
    async (entry) => {
      const files = [
        { path: "app/zeta.tsx", source: "export function measuredZeta() { return 2; }\n" },
        { path: "app/alpha.ts", source: "export function measuredAlpha() { return 1; }\n" },
      ];
      const parsed: string[] = [];
      const measured: string[] = [];
      let parserCalls = 0;
      PROJECT_PARSE_SPY.visit = (_fileName, source) => {
        // Every actual parse, including binding probes, is observed. Count
        // authored source separately to detect a second parse for lowering.
        expect(measured.length).toBe(entry === "measured" ? parserCalls + 1 : 0);
        parserCalls += 1;
        const file = files.find((candidate) => candidate.source === source);
        if (file === undefined) return;
        parsed.push(source);
        if (entry === "measured") expect(measured.at(-1)).toBe(file.path);
      };
      try {
        const project =
          entry === "measured"
            ? await normalizeProjectModulesForColdDerivation(
                files,
                { catalogRecords: EMPTY_CATALOG_RECORDS },
                (path) => measured.push(path),
              )
            : await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
        expect(parsed).toEqual([files[1]!.source, files[0]!.source]);
        expect(measured).toHaveLength(entry === "measured" ? parserCalls : 0);
        expect(project.files.map((file) => file.path)).toEqual(["app/alpha.ts", "app/zeta.tsx"]);
        expect(project.files.map((file) => file.nf.children[0]!.atoms[0])).toEqual([
          "measuredAlpha",
          "measuredZeta",
        ]);
        expect(printProject(project).map((file) => file.text)).toEqual([
          expect.stringContaining("return 1;"),
          expect.stringContaining("return 2;"),
        ]);
      } finally {
        PROJECT_PARSE_SPY.visit = undefined;
      }
    },
  );

  test("records the attempted depth-guard parse when nesting refuses", async () => {
    const source = `export function measuredDepth() { return ${"(".repeat(MAX_NF_DEPTH + 500)}0${")".repeat(MAX_NF_DEPTH + 500)}; }`;
    const events: string[] = [];
    PROJECT_PARSE_SPY.visit = (_fileName, parsedSource) => {
      expect(parsedSource).toBe(source);
      events.push("parse");
    };
    try {
      await expect(
        normalizeProjectModulesForColdDerivation(
          [{ path: "app/deep.ts", source }],
          { catalogRecords: EMPTY_CATALOG_RECORDS },
          (path) => events.push(`measure:${path}`),
        ),
      ).rejects.toMatchObject({ code: "KST_SOURCE_NESTING_DEPTH_EXCEEDED" });
      expect(events).toEqual(["measure:app/deep.ts", "parse"]);
    } finally {
      PROJECT_PARSE_SPY.visit = undefined;
    }
  });

  test("counts an ASCII source prefix natively before the Unicode fallback", () => {
    const source = readFileSync(join(HERE, "../src/source-ast-depth.ts"), "utf8");
    const sourceFile = ts.createSourceFile(
      "source-ast-depth.ts",
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const byteLength = sourceFile.statements.find(
      (statement) =>
        ts.isFunctionDeclaration(statement) && statement.name?.text === "utf8ByteLength",
    );
    const body = byteLength?.getText(sourceFile) ?? "";

    expect(body).toContain("Reflect.apply(REGEXP_EXEC, NON_ASCII_CODE_UNIT");
    expect(body).toContain("if (firstNonAscii === null) return text.length");
    expect(body).toContain("let bytes = firstNonAscii.index");
    expect(body).toContain("let i = firstNonAscii.index");
  });

  test("captures project paths and sources once before reusing measurements", async () => {
    let pathReads = 0;
    let sourceReads = 0;
    const file = {
      get path() {
        pathReads += 1;
        if (pathReads > 1) throw new Error("project path was read more than once");
        return "app/main.tsx";
      },
      get source() {
        sourceReads += 1;
        if (sourceReads > 1) throw new Error("project source was read more than once");
        return "export function value() { return 1; }\n";
      },
    };

    const project = await normalizeProjectModules([file], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });

    expect(project.files).toHaveLength(1);
    expect(pathReads).toBe(1);
    expect(sourceReads).toBe(1);
  });

  test("does not delegate security capture to a caller-overridden array map", async () => {
    const files = [
      {
        path: "INVALID",
        source: "export function rejected() { return 0; }\n",
      },
    ];
    Object.defineProperty(files, "map", {
      value: () => [
        {
          path: "app/main.tsx",
          source: "export function injected() { return 1; }\n",
          sourceBytes: 0,
        },
      ],
    });

    await expect(
      normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({ code: "KST_MODULE_PATH_INVALID" });
  });

  test("rule 1: free ref resolves local → import → export map (autofix)", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: "function show(title: string) {\n  return labelOf(title);\n}\n",
      },
      {
        path: "app/helpers.tsx",
        source: "export function labelOf(title: string) {\n  return title;\n}\n",
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      autoRepair: true,
    });
    expect(project.autofixCount).toBe(1);
    expect(exportedBy(project, "app/helpers.tsx")).toContain("labelOf");
    const main = project.files.find((f) => f.path === "app/main.tsx")!;
    expect(main.imports).toEqual(
      expect.arrayContaining([
        { local: "labelOf", imported: "labelOf", specifier: "./helpers.tsx" },
      ]),
    );
  });

  test("rule 2: two files may export one name; an import binds the file it names", async () => {
    const files: ProjectSource = [
      { path: "app/alpha.tsx", source: "export function sharedName() { return 1; }\n" },
      { path: "app/beta.tsx", source: "export function sharedName() { return 2; }\n" },
      {
        path: "app/use-alpha.tsx",
        source:
          'import { sharedName } from "./alpha";\nexport function a() { return sharedName(); }\n',
      },
      {
        path: "app/use-beta.tsx",
        source:
          'import { sharedName } from "./beta";\nexport function b() { return sharedName(); }\n',
      },
      {
        path: "app/use-both.tsx",
        source:
          'import { sharedName as one } from "./alpha";\nimport { sharedName as two } from "./beta";\n' +
          "export function c() { return one() + two(); }\n",
      },
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const importsOf = (path: string) => project.files.find((file) => file.path === path)!.imports;
    expect(project.autofixCount).toBe(0);
    expect(exportedBy(project, "app/alpha.tsx")).toEqual(["sharedName"]);
    expect(exportedBy(project, "app/beta.tsx")).toEqual(["sharedName"]);
    expect(importsOf("app/use-alpha.tsx")).toEqual([
      { local: "sharedName", imported: "sharedName", specifier: "./alpha.tsx" },
    ]);
    expect(importsOf("app/use-beta.tsx")).toEqual([
      { local: "sharedName", imported: "sharedName", specifier: "./beta.tsx" },
    ]);
    expect(importsOf("app/use-both.tsx")).toEqual([
      { local: "one", imported: "sharedName", specifier: "./alpha.tsx" },
      { local: "two", imported: "sharedName", specifier: "./beta.tsx" },
    ]);
    // The printed project keeps both declarations and each import's target.
    const printed = new Map(printProject(project).map((file) => [file.path, file.text]));
    expect(printed.get("app/use-alpha.tsx")).toContain('from "./alpha"');
    expect(printed.get("app/use-beta.tsx")).toContain('from "./beta"');
    const reparsed = await normalizeProjectModules(
      [...printed].map(([path, source]) => ({ path, source })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
  });

  test("rule 2: an unimported read of a name two files export refuses KST_UNRESOLVED_IMPORT naming both", async () => {
    const files: ProjectSource = [
      { path: "app/alpha.tsx", source: "export function sharedName() { return 1; }\n" },
      { path: "app/beta.tsx", source: "export function sharedName() { return 2; }\n" },
      { path: "app/main.tsx", source: "export function use() { return sharedName(); }\n" },
    ];
    for (const autoRepair of [true, false]) {
      const err = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...{ autoRepair },
      });
      expect(err.repair?.params?.["name"]).toBe("sharedName");
      expect(err.repair?.params?.["candidates"]).toEqual([
        "./alpha#sharedName",
        "./beta#sharedName",
      ]);
    }
  });

  test("rule 2: an import of a name the named file does not export refuses, though another file exports it", async () => {
    const files: ProjectSource = [
      { path: "app/alpha.tsx", source: "export function sharedName() { return 1; }\n" },
      { path: "app/beta.tsx", source: "export function other() { return 2; }\n" },
      {
        path: "app/main.tsx",
        source:
          'import { sharedName } from "./beta";\nexport function use() { return sharedName(); }\n',
      },
    ];
    const err = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import");
    expect(err.repair?.params?.["name"]).toBe("sharedName");
  });

  test("rule 3: import of non-exported or absent decl steers KST_UNRESOLVED_IMPORT fix-import", async () => {
    const files: ProjectSource = [
      {
        path: "app/helpers.tsx",
        source: "function hidden() { return 1; }\nexport function visible() { return 2; }\n",
      },
      {
        path: "app/main.tsx",
        source: 'import { hidden } from "./helpers";\nfunction use() { return hidden(); }\n',
      },
    ];
    const err = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import");
    expect(err.repair?.params?.["name"]).toBe("hidden");
    expect(err.repair?.params?.["candidates"]).toEqual(["visible"]);
  });

  test.each([
    ["private", "function Card() { return 1; }\n"],
    ["type-only", "export type Card = number;\n"],
  ])(
    "rule 3: an import of a name its module keeps %s offers that module's value exports only",
    async (_label, declaration) => {
      // `app/b.tsx` exports the failing name and another one. Neither is importable from `./a`.
      const b = {
        path: "app/b.tsx",
        source: "export function Card() { return 3; }\nexport function elsewhere() { return 4; }\n",
      };
      const a = (source: string) => ({
        path: "app/a.tsx",
        source: `${source}export function visible() { return 2; }\n`,
      });
      const main = {
        path: "app/main.tsx",
        source: 'import { Card } from "./a";\nexport function use() { return Card; }\n',
      };
      const err = await expectProjectReject(
        [a(declaration), b, main],
        "KST_UNRESOLVED_IMPORT",
        "fix-import",
      );
      expect(err.repair?.params).toMatchObject({
        name: "Card",
        candidates: ["visible"],
        candidateFile: "app/main.tsx",
      });
      // Gate-owned NF is checked by the same rule.
      const admitted = await normalizeProjectModules(
        [a("export function Card() { return 1; }\n"), b, main],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const changed = (
        await normalizeProjectModules([a(declaration)], { catalogRecords: EMPTY_CATALOG_RECORDS })
      ).files[0]!;
      expect(() =>
        validateNormalizedProjectV1(
          admitted.files.map((file) => (file.path === changed.path ? changed : file)),
          {},
        ),
      ).toThrowError(
        expect.objectContaining({
          code: "KST_UNRESOLVED_IMPORT",
          repair: expect.objectContaining({
            id: "fix-import",
            params: expect.objectContaining({
              name: "Card",
              candidates: ["visible"],
              candidateFile: "app/main.tsx",
            }),
          }),
        }),
      );
    },
  );

  test("rule 3: a named import of a default-only declaration names `default` as its repair", async () => {
    const a = {
      path: "app/a.tsx",
      source:
        "export default function Card() { return 1; }\nexport function visible() { return 2; }\n",
    };
    const main = {
      path: "app/main.tsx",
      source: 'import { Card } from "./a";\nexport function use() { return Card; }\n',
    };
    const err = await expectProjectReject([a, main], "KST_UNRESOLVED_IMPORT", "fix-import");
    expect(err.message).toContain("use a default import: `import Card from` the same module");
    expect(err.repair?.params).toMatchObject({
      name: "Card",
      candidates: ["default", "visible"],
      candidateFile: "app/main.tsx",
    });
    const admitted = await normalizeProjectModules(
      [
        {
          ...a,
          source:
            "export default function Card() { return 1; }\nexport function visible() { return 2; }\n",
        },
        { ...main, source: 'import Card from "./a";\nexport function use() { return Card; }\n' },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(admitted.files.find((file) => file.path === "app/main.tsx")!.imports).toEqual([
      { local: "Card", imported: "default", specifier: "./a.tsx" },
    ]);
  });

  test("a default import of a module without a default export refuses with its named exports", async () => {
    const a = { path: "app/a.tsx", source: "export function Card() { return 1; }\n" };
    const main = {
      path: "app/main.tsx",
      source: 'import Card from "./a";\nexport function use() { return Card; }\n',
    };
    const err = await expectProjectReject([a, main], "KST_UNRESOLVED_IMPORT", "fix-import");
    expect(err.message).toContain("the module has no default export");
    expect(err.repair?.params).toMatchObject({
      name: "default",
      candidates: ["Card"],
      candidateFile: "app/main.tsx",
    });
  });

  test("rule 4: private decls in different files never collide; private shadows export", async () => {
    const files: ProjectSource = [
      {
        path: "app/a.tsx",
        source: "export function shared() { return 1; }\nfunction priv() { return 0; }\n",
      },
      {
        path: "app/b.tsx",
        source:
          "function shared() { return 2; }\nfunction priv() { return 3; }\nfunction use() { return shared(); }\n",
      },
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(exportedBy(project, "app/a.tsx")).toContain("shared");
    expect(project.files.flatMap((file) => exportedValueNamesV1(file.nf))).not.toContain("priv");
    expect(project.autofixCount).toBe(0);
    expect(project.files).toHaveLength(2);
  });

  test("rule 1: nested const shadows export — no autofix; inner binding does not leak", async () => {
    // Controller counterexample: local `const x` inside f must win over export map.
    const shadowOnly: ProjectSource = [
      { path: "app/a.tsx", source: "export function x() { return 1; }\n" },
      { path: "app/b.tsx", source: "function f() { const x = 2; return x; }\n" },
    ];
    const shadowed = await normalizeProjectModules(shadowOnly, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      autoRepair: true,
    });
    expect(exportedBy(shadowed, "app/a.tsx")).toContain("x");
    expect(shadowed.autofixCount).toBe(0);
    const bShadow = shadowed.files.find((f) => f.path === "app/b.tsx")!;
    expect(bShadow.imports).toEqual([]);

    // Same nested binding must not be visible outside its block: free outer ref autofixes.
    const leakProbe: ProjectSource = [
      { path: "app/a.tsx", source: "export function x() { return 1; }\n" },
      {
        path: "app/b.tsx",
        source: "function f() { const x = 2; return x; }\nfunction g() { return x; }\n",
      },
    ];
    const leak = await normalizeProjectModules(leakProbe, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      autoRepair: true,
    });
    expect(leak.autofixCount).toBe(1);
    const bLeak = leak.files.find((f) => f.path === "app/b.tsx")!;
    expect(bLeak.imports).toEqual([{ local: "x", imported: "x", specifier: "./a.tsx" }]);
  });

  test("export const [a, b] + import { a } resolves to the named module", async () => {
    const files: ProjectSource = [
      { path: "app/dep.tsx", source: "export const [a, b] = [1, 2];\n" },
      {
        path: "app/main.tsx",
        source: 'import { a } from "./dep";\nfunction use() { return a; }\n',
      },
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(exportedBy(project, "app/dep.tsx")).toContain("a");
    expect(exportedBy(project, "app/dep.tsx")).toContain("b");
    const main = project.files.find((f) => f.path === "app/main.tsx")!;
    expect(main.imports).toEqual(
      expect.arrayContaining([{ local: "a", imported: "a", specifier: "./dep.tsx" }]),
    );
  });

  test("two modules exporting const [x] are admitted, each with its own x", async () => {
    const project = await normalizeProjectModules(
      [
        { path: "app/a.tsx", source: "export const [x] = [1];\n" },
        { path: "app/b.tsx", source: "export const [x] = [2];\n" },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(exportedBy(project, "app/a.tsx")).toEqual(["x"]);
    expect(exportedBy(project, "app/b.tsx")).toEqual(["x"]);
  });

  test("two modules exporting const x are admitted (Ident contrast)", async () => {
    const project = await normalizeProjectModules(
      [
        { path: "app/a.tsx", source: "export const x = 1;\n" },
        { path: "app/b.tsx", source: "export const x = 2;\n" },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(exportedBy(project, "app/a.tsx")).toEqual(["x"]);
    expect(exportedBy(project, "app/b.tsx")).toEqual(["x"]);
  });
});

// ─── Non-project specifier admission (reserved capability + server tier) ──
// Admission is
// conditioned on the FILE's executor, never on a project-wide flag. Two admitted
// classes, one unconditional (`@karst/<name>` from a closed roster) and one
// conditioned (any specifier, in a server-tier file, when the caller says that
// file's executor can load one). Everything else stays KST_UNRESOLVED_IMPORT.

describe("normalizeProjectModules — non-project specifier admission", () => {
  /** The daemon's injection: this deployment's server-tier files can load a module. */
  const SERVER_TIER_ADMITS = { admitsServerTierSpecifier: () => true } as const;

  const serverFile = (body: string): string =>
    ["export function saveTask(id: string) {", '  "use server";', `  ${body}`, "}", ""].join("\n");

  test("refuses free drizzle use unless the file imports it from karst/db", async () => {
    let caught: unknown;
    try {
      await normalizeProjectModules(
        [
          {
            path: "app/main.tsx",
            source: "export function readCompany() { return drizzle.select(); }\n",
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NormalizeError);
    const err = caught as NormalizeError;
    expect(err.code).toBe("KST_SERVER_FUNCTION_INVALID");
    expect(err.repair?.id).toBe("fix-server-operation");
    expect(err.repair?.params).toEqual({
      reason: 'free drizzle identifier requires import { drizzle } from "karst/db"',
      callSite: "drizzle",
    });
  });

  test.each([
    [
      "Storage",
      "karst/storage",
      "export function inspect(blob: { ref: string }) { return Storage.metadata(blob); }\n",
    ],
    ["currentUser", "karst/auth", "export function whoAmI() { return currentUser(); }\n"],
  ] as const)(
    "refuses free client %s use unless the file imports it from %s",
    async (name, specifier, source) => {
      let caught: unknown;
      try {
        await normalizeProjectModules([{ path: "app/main.tsx", source }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(NormalizeError);
      const err = caught as NormalizeError;
      expect(err.code).toBe("KST_SERVER_FUNCTION_INVALID");
      expect(err.repair?.id).toBe("fix-server-operation");
      expect(err.repair?.params).toEqual({
        reason: `free ${name} identifier requires import { ${name} } from "${specifier}"`,
        callSite: name,
      });
    },
  );

  test("a project import aliased to drizzle does not license the capability", async () => {
    let caught: unknown;
    try {
      await normalizeProjectModules(
        [
          {
            path: "app/lib.tsx",
            source: "export function helper() { return 1; }\n",
          },
          {
            path: "app/main.tsx",
            source:
              'import { helper as drizzle } from "./lib";\n' +
              "export function readCompany() { return drizzle.select(); }\n",
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NormalizeError);
    const err = caught as NormalizeError;
    expect(err.code).toBe("KST_SERVER_FUNCTION_INVALID");
    expect(err.repair?.id).toBe("fix-server-operation");
    expect(err.repair?.params).toEqual({
      reason: 'free drizzle identifier requires import { drizzle } from "karst/db"',
      callSite: "drizzle",
    });
  });

  test("a reserved capability specifier is admitted on any file, on any executor", async () => {
    // No predicate injected: reserved admission is unconditional (
    // `ctx` retires on every executor, so the import must resolve on all of them).
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import { collection } from "karst/db";\n' +
          'export const Company = collection("company", { name: { type: "text" } });\n',
      },
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const main = project.files.find((f) => f.path === "app/main.tsx")!;
    // The binding stays on the authored manifest — one list, so the printer and
    // the gate's foreign-import scan both see it. The declaration index skips it
    // by specifier instead (`isProjectSpecifier`).
    expect(main.imports).toEqual([
      { local: "collection", imported: "collection", specifier: "karst/db" },
    ]);
  });

  test("a reserved namespace import records star identity and named imports use the canonical roster", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source:
            'import * as Store from "karst/db";\n' + "export function useIt() { return 1; }\n",
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(project.files[0]!.imports).toEqual([
      { local: "Store", imported: "*", specifier: "karst/db" },
    ]);

    const invalid = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { Storage } from "karst/db";\n' +
            "export function useIt() { return Storage; }\n",
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
    );
    expect(invalid.repair?.params?.["candidates"]).toEqual([
      "aggregate",
      "collection",
      "count",
      "create",
      "createMany",
      "distinct",
      "drizzle",
      "find",
      "findById",
      "findOne",
      "relationshipOptions",
      "remove",
      "removeMany",
      "transaction",
      "update",
      "updateMany",
    ]);
  });

  test("an unknown @karst/* name refuses KST_UNRESOLVED_IMPORT with the reserved roster in candidates", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: 'import { Mail } from "@karst/mail";\nexport function useIt() { return Mail; }\n',
      },
    ];
    const err = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import");
    expect(err.message).toContain("@karst/mail");
    expect(err.repair?.params?.["name"]).toBe("Mail");
    expect(err.repair?.params?.["candidates"]).toEqual(["karst/auth", "karst/db", "karst/storage"]);
  });

  test("a package specifier is admitted in a server-tier file when its executor admits one", async () => {
    const files: ProjectSource = [
      {
        path: "app/api.tsx",
        source: `import { parseId } from "zod";\n${serverFile("return parseId(id);")}`,
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });
    const api = project.files.find((f) => f.path === "app/api.tsx")!;
    expect(api.imports).toEqual([{ local: "parseId", imported: "parseId", specifier: "zod" }]);
  });

  test("the reserved roster still outranks server-tier admission — a typo keeps its candidates", async () => {
    // The server tier admits ANY specifier, so opening the reserved-prefix arm to
    // it as well would turn `karst/dbb` into a silently-admitted foreign module.
    // That is the worst place to lose the roster hint: the server tier is where
    // capability imports actually live. The vehicle arm is the only one the
    // reserved-prefix miss falls through to, and this pins that asymmetry so a
    // later "make the two arms symmetric" cleanup has to argue with a test.
    const files: ProjectSource = [
      {
        path: "app/api.tsx",
        source: `import { drizzle } from "karst/dbb";\n${serverFile("return drizzle;")}`,
      },
    ];
    const err = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });
    expect(err.message).toContain("karst/dbb");
    expect(err.repair?.params?.["candidates"]).toEqual(["karst/auth", "karst/db", "karst/storage"]);
    // With the VEHICLE predicate on, which is the bag a vehicle project actually
    // derives with. The first pass of this test never turned it on, and the
    // vehicle arm was not gated on `!serverTier` -- so a `"use server"` file in a
    // vehicle project reached the fallthrough and lost the hint this test claims
    // to protect. A vehicle fixture with a server file is exactly that set.
    const vehicleAndServer = {
      admitsServerTierSpecifier: () => true,
      admitsVehicleSpecifier: () => true,
    } as const;
    const both = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...vehicleAndServer,
    });
    expect(both.repair?.params?.["candidates"]).toEqual([
      "karst/auth",
      "karst/db",
      "karst/storage",
    ]);
    // And the roster itself is unaffected on the same tier.
    const ok = await normalizeProjectModules(
      [
        {
          path: "app/api.tsx",
          source: `import { drizzle } from "karst/db";\n${serverFile("return drizzle;")}`,
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...SERVER_TIER_ADMITS },
    );
    expect(ok.files[0]!.imports).toEqual([
      { local: "drizzle", imported: "drizzle", specifier: "karst/db" },
    ]);
  });

  test('a module-level "use server" file admits one too — the module-directive spelling, same executor', async () => {
    // The module directive marks every exported module-scope function, so
    // the file's executor is the same one the function-scoped spelling names.
    // Asserted rather than assumed: the two spellings lower to identical NF, and
    // this rule reads the lowered marker, not the directive.
    const files: ProjectSource = [
      {
        path: "app/api.tsx",
        source: [
          '"use server";',
          'import { parseId } from "zod";',
          "export function saveTask(id: string) {",
          "  return parseId(id);",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });
    expect(project.files[0]!.imports).toEqual([
      { local: "parseId", imported: "parseId", specifier: "zod" },
    ]);
  });

  test("the same package specifier in a client file is still KST_UNRESOLVED_IMPORT", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: 'import { parseId } from "zod";\nexport function view() { return parseId("1"); }\n',
      },
    ];
    const err = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });
    expect(err.message).toContain('"zod"');
  });

  test("absent predicate is today's behaviour — a server-tier file still refuses KST_UNRESOLVED_IMPORT", async () => {
    const files: ProjectSource = [
      {
        path: "app/api.tsx",
        source: `import { parseId } from "zod";\n${serverFile("return parseId(id);")}`,
      },
    ];
    await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import");
  });

  test("a file holding a client declaration beside the server function is not server-tier", async () => {
    // The import binding is module-scope: admitting a package here would hand it
    // to the exported client function too, whose executor cannot load one.
    // Refuse rather than reason about which body reaches the binding.
    const files: ProjectSource = [
      {
        path: "app/api.tsx",
        source:
          `import { parseId } from "zod";\n${serverFile("return parseId(id);")}` +
          'export function label() { return "task"; }\n',
      },
    ];
    const err = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });
    // The steer names the real fault. "Does not resolve to an exported
    // declaration" is case (a)'s sentence and is false here: `zod` names a
    // module, and no export of this project is what it failed to find.
    expect(err.message).toContain("this file's executor cannot load a module");
  });

  test("an UNEXPORTED plain helper beside the server function is not server-tier either", async () => {
    // Regression, adjudicated from a review (`j-7658af85`): an earlier draft
    // tolerated a private helper here, reasoning it could only be called by the
    // marked bodies. Derive disagrees — it plans captures for an unmarked
    // FuncDecl as CLIENT — so admitting the package at normalize produced
    // KST_INLINE_HANDLER_INVALID `unresolved-ref` at derive on the very next hop. Two authorities
    // disagreeing about one file is the failure; refusing at the first is the fix.
    const files: ProjectSource = [
      {
        path: "app/api.tsx",
        source:
          'import { parseId } from "zod";\n' +
          "function helper(raw: string) { return parseId(raw); }\n" +
          `${serverFile("return helper(id);")}`,
      },
    ];
    await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });

    // Same answer when only the marked body reads the binding: the rule is the
    // file's executor, not which body happens to reach the import.
    const helperClean: ProjectSource = [
      {
        path: "app/api.tsx",
        source:
          'import { parseId } from "zod";\n' +
          "function helper(raw: string) { return raw; }\n" +
          `${serverFile("return parseId(helper(id));")}`,
      },
    ];
    await expectProjectReject(helperClean, "KST_UNRESOLVED_IMPORT", "fix-import", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });
  });

  test("an escaping relative specifier is a broken project import, never a foreign one", async () => {
    // `../../outside` escapes the project root, so `resolveSpecifier` answers
    // null — the same answer it gives a package. Admission is decided by the
    // SPELLING, not the resolution: routed to the server-tier arm instead, this
    // reached `buildDeclIndex`, which binds by NAME and silently bound it to an
    // unrelated project export called `helper`.
    const withTwin: ProjectSource = [
      { path: "app/lib.tsx", source: "export function helper() { return 1; }\n" },
      {
        path: "app/api.tsx",
        source: `import { helper } from "../../outside";\n${serverFile("return helper();")}`,
      },
    ];
    const err = await expectProjectReject(withTwin, "KST_UNRESOLVED_IMPORT", "fix-import", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });
    expect(err.message).toContain("../../outside");
    // Lowering refuses the target itself, before any binding is resolved.
    expect(err.message).toContain("escapes the project root");

    // And with no same-named export to bind to, where it used to escape as the
    // declaration index's uncoded `unresolved declaration-index import` throw.
    const alone: ProjectSource = [
      {
        path: "app/api.tsx",
        source: `import { helper } from "../../outside";\n${serverFile("return helper();")}`,
      },
    ];
    await expectProjectReject(alone, "KST_UNRESOLVED_IMPORT", "fix-import", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });
  });

  test("one local bound by two imports is KST_DUPLICATE_IMPORT_LOCAL, not a bare declaration-index throw", async () => {
    // Three spellings, one code. The first was reachable before specifier admission; the
    // other two are shapes it admits, and all three used to surface as `buildDeclIndex`'s
    // uncoded `duplicate import alias` Error one package down.
    const twoProject: ProjectSource = [
      { path: "app/lib.tsx", source: "export function a() { return 1; }\n" },
      { path: "app/lib2.tsx", source: "export function b() { return 2; }\n" },
      {
        path: "app/api.tsx",
        source:
          'import { a } from "./lib";\nimport { b as a } from "./lib2";\n' +
          "export function view() { return a(); }\n",
      },
    ];
    const err = await expectProjectReject(
      twoProject,
      "KST_DUPLICATE_IMPORT_LOCAL",
      "resolve-import-collision",
    );
    expect(withoutCandidateSite(err.repair).params).toEqual({ name: "a" });
    expect(err.message).toContain("remove or replace the conflicting import binding");
    const source = twoProject[2]!.source;
    const start = err.repair!.params!.candidateStart as number;
    const end = err.repair!.params!.candidateEnd as number;
    expect(source.slice(start, end)).toBe("b as a");
    await expect(
      normalizeProjectModules(
        twoProject.map((file) =>
          file.path === "app/api.tsx"
            ? { ...file, source: file.source.replace('import { a } from "./lib";\n', "") }
            : file,
        ),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).resolves.toBeDefined();

    const projectPlusPackage: ProjectSource = [
      { path: "app/lib.tsx", source: "export function helper() { return 1; }\n" },
      {
        path: "app/api.tsx",
        source:
          'import { helper } from "./lib";\nimport { parse as helper } from "zod";\n' +
          serverFile("return helper();"),
      },
    ];
    await expectProjectReject(
      projectPlusPackage,
      "KST_DUPLICATE_IMPORT_LOCAL",
      "resolve-import-collision",
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...SERVER_TIER_ADMITS,
      },
    );

    const twoCapabilities: ProjectSource = [
      {
        path: "app/api.tsx",
        source:
          'import { drizzle } from "karst/db";\nimport { Store as drizzle } from "karst/storage";\n' +
          serverFile("return drizzle;"),
      },
    ];
    await expectProjectReject(
      twoCapabilities,
      "KST_DUPLICATE_IMPORT_LOCAL",
      "resolve-import-collision",
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...SERVER_TIER_ADMITS,
      },
    );
  });

  test("a value import and a module value declaration of one name is KST_DUPLICATE_DECLARATION; a type binding is not", async () => {
    // The roster keyed both at `path#name` and threw an uncoded duplicate-root error.
    const lib = { path: "app/lib.tsx", source: "export const value = 1;\nexport type Row = {};\n" };
    for (const imports of [
      'import { value } from "./lib";',
      'import { value as value } from "./lib";',
      'import * as value from "solid-js";',
    ]) {
      const err = await expectProjectReject(
        [
          lib,
          {
            path: "app/use.tsx",
            source: `${imports}\nexport const value = 2;\nexport const b = value;\n`,
          },
        ],
        "KST_DUPLICATE_DECLARATION",
        "rename-declaration",
      );
      expect(err.repair?.params).toMatchObject({ name: "value" });
    }
    for (const imports of [
      'import type { value } from "./lib";',
      'import { type value } from "./lib";',
    ]) {
      await expect(
        normalizeProjectModules(
          [
            lib,
            {
              path: "app/use.tsx",
              source: `${imports}\nconst value = 2;\nexport const b = value;\n`,
            },
          ],
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        ),
      ).resolves.toBeDefined();
    }
    // An unread binding is a type binding; a real conflict is the checker's TS2440.
    await expect(
      normalizeProjectModules(
        [
          lib,
          {
            path: "app/use.tsx",
            source:
              'import { value } from "./lib";\nexport const v: number = 2;\nconst value = v;\n',
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).resolves.toBeDefined();
  });

  test("type annotations do not move a server callable off the module lane", async () => {
    const files: ProjectSource = [
      {
        path: "app/api.tsx",
        source: [
          'import { parseId } from "zod";',
          "export async function saveTask(id: string): Promise<string> {",
          '  "use server";',
          "  return parseId(id);",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });
    expect(project.files[0]!.imports).toEqual([
      { local: "parseId", imported: "parseId", specifier: "zod" },
    ]);
  });

  test("relative imports are unchanged — resolving admits, missing still refuses", async () => {
    const ok: ProjectSource = [
      { path: "app/lib.tsx", source: "export function helper() { return 1; }\n" },
      {
        path: "app/api.tsx",
        source: `import { helper } from "./lib";\n${serverFile("return helper() + id.length;")}`,
      },
    ];
    const project = await normalizeProjectModules(ok, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });
    const api = project.files.find((f) => f.path === "app/api.tsx")!;
    expect(api.imports).toEqual([{ local: "helper", imported: "helper", specifier: "./lib.tsx" }]);

    const missing: ProjectSource = [
      {
        path: "app/api.tsx",
        source: `import { helper } from "./lib";\n${serverFile("return helper() + id.length;")}`,
      },
    ];
    // Rule 3's other half is untouched: a relative specifier that names nothing
    // is a broken project import, never a foreign one.
    await expectProjectReject(missing, "KST_UNRESOLVED_IMPORT", "fix-import", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });
  });

  test("server-tier modules refuse browser CSS selection", async () => {
    const files: ProjectSource = [
      {
        path: "app/api.tsx",
        source: `import "./admin.css";\n${serverFile("return 1;")}`,
      },
    ];
    await expectProjectReject(files, "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED", "remove-import", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });
  });

  // Static imports keep source order, and print emits them in
  // that order. Assert on printed text: reparse alone cannot see a misorder
  // that normalization would record identically.
  // The module's project and CSS import statements in NF order, each spelled by its plain path.
  const projectImportRows = (file: { readonly path: string; readonly nf: NormNode }) =>
    file.nf.children.filter(isImportStatement).flatMap((statement) => {
      const target = importTargetOf(statement)!;
      if (target.kind === "package") return [];
      const css = SideEffectImport.is(statement) && target.target.endsWith(".css");
      return [
        {
          kind: css ? "css" : "project-module",
          specifier: plainRelativeSpecifier(file.path, target.target),
        },
      ];
    });
  const printedStaticOrder = async (files: ProjectSource, path: string) => {
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const recorded = projectImportRows(project.files.find((file) => file.path === path)!);
    const printed = printProject(project);
    const text = printed.find((file) => file.path === path)!.text;
    const reparsed = await normalizeProjectModules(
      printed.map(({ path: printedPath, text: source }) => ({ path: printedPath, source })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    for (const file of project.files) {
      const again = reparsed.files.find((candidate) => candidate.path === file.path)!;
      expect(again.nf.id, file.path).toBe(file.nf.id);
    }
    return { recorded, text };
  };
  const indexOfLine = (text: string, line: string): number => {
    const index = text.split("\n").indexOf(line);
    expect(index, line).toBeGreaterThanOrEqual(0);
    return index;
  };

  test("CSS import before a retained component import keeps source order through print", async () => {
    const files: ProjectSource = [
      {
        path: "src/App.tsx",
        source:
          'import "./a.css";\nimport { X } from "./X";\nexport function App() { return <X />; }\n',
      },
      {
        path: "src/X.tsx",
        source: 'import "./b.css";\nexport function X() { return <div class="x" />; }\n',
      },
    ];
    const { recorded, text } = await printedStaticOrder(files, "src/App.tsx");
    expect(recorded).toEqual([
      { kind: "css", specifier: "./a.css" },
      { kind: "project-module", specifier: "./X.tsx" },
    ]);
    expect(indexOfLine(text, 'import "./a.css";')).toBeLessThan(
      indexOfLine(text, 'import { X } from "./X";'),
    );
  });

  test("interleaved project and CSS imports print in recorded order and round-trip", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { helper } from "./X";',
          'import "./a.css";',
          'import { Y } from "./Y";',
          'import "./b.css";',
          "export function App() { return <div>{helper()}<Y /></div>; }",
          "",
        ].join("\n"),
      },
      { path: "app/X.tsx", source: "export function helper() { return 1; }\n" },
      { path: "app/Y.tsx", source: "export function Y() { return <div />; }\n" },
    ];
    const { recorded, text } = await printedStaticOrder(files, "app/main.tsx");
    expect(recorded).toEqual([
      { kind: "project-module", specifier: "./X.tsx" },
      { kind: "css", specifier: "./a.css" },
      { kind: "project-module", specifier: "./Y.tsx" },
      { kind: "css", specifier: "./b.css" },
    ]);
    // `Y` is a retained component import, so it prints from the module body.
    const lines = [
      'import { helper } from "./X";',
      'import "./a.css";',
      'import { Y } from "./Y";',
      'import "./b.css";',
    ].map((line) => indexOfLine(text, line));
    expect(lines).toEqual([...lines].sort((left, right) => left - right));
  });

  // Print reproduces every recorded project import one-for-one: one printed
  // statement per recorded row, at its recorded position.
  test("an unused project import prints and keeps its recorded position before CSS", async () => {
    const files: ProjectSource = [
      {
        path: "app/App.tsx",
        source:
          'import { init } from "./setup";\nimport "./a.css";\nexport function App() { return <div />; }\n',
      },
      { path: "app/setup.ts", source: 'import "./s.css";\nexport function init() { return 1; }\n' },
    ];
    const { recorded, text } = await printedStaticOrder(files, "app/App.tsx");
    expect(recorded).toEqual([
      { kind: "project-module", specifier: "./setup.ts" },
      { kind: "css", specifier: "./a.css" },
    ]);
    // The unread binding prints as a type binding.
    expect(indexOfLine(text, 'import { type init } from "./setup";')).toBeLessThan(
      indexOfLine(text, 'import "./a.css";'),
    );
  });

  test("one statement mixing a runtime and a type-only binding prints as one statement", async () => {
    const files: ProjectSource = [
      {
        path: "app/App.tsx",
        source:
          'import { helper, type T } from "./X";\nexport function read(value: T): number { return helper() + value; }\n',
      },
      {
        path: "app/X.ts",
        source: "export type T = number;\nexport function helper(): number { return 1; }\n",
      },
    ];
    const { recorded, text } = await printedStaticOrder(files, "app/App.tsx");
    expect(recorded).toEqual([{ kind: "project-module", specifier: "./X.ts" }]);
    // Bindings sort bytewise by imported name, as normalization sorts them.
    expect(text.split("\n").filter((line) => line.startsWith("import "))).toEqual([
      'import { type T, helper } from "./X";',
    ]);
  });

  test("two statements of one module around a CSS import keep their positions", async () => {
    const files: ProjectSource = [
      {
        path: "app/App.tsx",
        source: [
          'import { helper } from "./X";',
          'import "./a.css";',
          'import type { T } from "./X";',
          "export function read(value: T): number { return helper() + value; }",
          "",
        ].join("\n"),
      },
      {
        path: "app/X.ts",
        source: "export type T = number;\nexport function helper(): number { return 1; }\n",
      },
    ];
    const { recorded, text } = await printedStaticOrder(files, "app/App.tsx");
    expect(recorded).toEqual([
      { kind: "project-module", specifier: "./X.ts" },
      { kind: "css", specifier: "./a.css" },
      { kind: "project-module", specifier: "./X.ts" },
    ]);
    expect(text.split("\n").filter((line) => line.startsWith("import "))).toEqual([
      'import { helper } from "./X";',
      'import "./a.css";',
      'import type { T } from "./X";',
    ]);
  });

  test("unused type-only and empty value statements preserve their authored modes", async () => {
    const files: ProjectSource = [
      {
        path: "app/App.tsx",
        source: [
          'import type { T } from "./X";',
          'import {} from "./Y";',
          'import "./a.css";',
          "export function App() { return <div />; }",
          "",
        ].join("\n"),
      },
      { path: "app/X.ts", source: "export type T = number;\n" },
      { path: "app/Y.ts", source: 'import "./y.css";\nexport const y = 1;\n' },
    ];
    const { recorded, text } = await printedStaticOrder(files, "app/App.tsx");
    expect(recorded).toEqual([
      { kind: "project-module", specifier: "./X.ts" },
      { kind: "project-module", specifier: "./Y.ts" },
      { kind: "css", specifier: "./a.css" },
    ]);
    // `import {} from "./Y"` is the side-effect import `import "./Y"`.
    expect(text.split("\n").filter((line) => line.startsWith("import "))).toEqual([
      'import type { T } from "./X";',
      'import "./Y";',
      'import "./a.css";',
    ]);
  });

  test("a repair-synthesized import does not move CSS ahead of the authored import it follows", async () => {
    const files: ProjectSource = [
      {
        path: "src/App.tsx",
        source: [
          'import { Y } from "./Y";',
          'import "./a.css";',
          "export function App() { return <div>{helper()}<Y /></div>; }",
          "",
        ].join("\n"),
      },
      { path: "src/X.tsx", source: "export function helper() { return 1; }\n" },
      { path: "src/Y.tsx", source: "export function Y() { return <div />; }\n" },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      autoRepair: true,
    });
    const printed = printProject(project);
    const text = printed.find((file) => file.path === "src/App.tsx")!.text;
    expect(indexOfLine(text, 'import { helper } from "./X";')).toBeGreaterThanOrEqual(0);
    expect(indexOfLine(text, 'import { Y } from "./Y";')).toBeLessThan(
      indexOfLine(text, 'import "./a.css";'),
    );
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text: source }) => ({ path, source })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(reparsed.files.find((file) => file.path === "src/App.tsx")!.nf.id).toBe(
      project.files.find((file) => file.path === "src/App.tsx")!.nf.id,
    );
  });

  test("resolveCssSpecifier normalizes relative paths and rejects escapes/non-CSS", () => {
    expect(resolveCssSpecifier("app/components/Button.tsx", "../styles/Button.css")).toBe(
      "app/styles/Button.css",
    );
    expect(resolveCssSpecifier("app/main.tsx", "./App.css")).toBe("app/App.css");
    expect(resolveCssSpecifier("app/main.tsx", "../../escape.css")).toBe(null);
    expect(resolveCssSpecifier("app/main.tsx", "theme.css")).toBe(null);
    expect(resolveCssSpecifier("app/main.tsx", "./theme.css?raw")).toBe(null);
  });

  test("CSS imports escaping the project root refuse with KST_SIDE_EFFECT_IMPORT_UNSUPPORTED", async () => {
    await expectProjectReject(
      [{ path: "app/main.tsx", source: 'import "../../outside.css";\nexport const x = 1;\n' }],
      "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED",
      "remove-import",
    );
  });
});

// ─── Vehicle specifier admission ──
// Composes onto the non-project specifier arms. Relative specifiers stay on the existence half;
// `../../outside` must not fall through to vehicle admission.

describe("normalizeProjectModules — vehicle specifier admission", () => {
  // `NormalizeProjectOptions.executor` is gone. The injected
  // `admitsVehicleSpecifier` seam is the whole admission rule and survives; what
  // changed is who supplies it. Before, the daemon supplied it only for a project
  // the executor partition listed as `"solid"`; it now supplies it for every
  // client project, so the KST_UNRESOLVED_IMPORT arms below are reachable from nf's own API
  // and no longer from any daemon-derived project.
  const VEHICLE: NormalizeProjectOptions = {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    admitsVehicleSpecifier: () => true,
  };

  test("a solid-js namespace import normalizes on a vehicle project and parse(print(g)) ≅ g", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import * as Solid from "solid-js";\nexport function useIt() { return Solid.latest; }\n',
      },
    ];
    const project = await normalizeProjectModules(files, VEHICLE);
    expect(project.files[0]!.imports).toEqual([
      { local: "Solid", imported: "*", specifier: "solid-js" },
    ]);
    const printed = printProject(project);
    expect(printed[0]!.text).toContain('import * as Solid from "solid-js"');
    const again = await normalizeProjectModules(
      printed.map((f) => ({ path: f.path, source: f.text })),
      VEHICLE,
    );
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(again.files[0]!.imports).toEqual(project.files[0]!.imports);
    expect(printProject(again)[0]!.text).toBe(printed[0]!.text);
  });

  test("a vehicle namespace import of an unavailable specifier is KST_UNRESOLVED_IMPORT without the seam", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import * as Solid from "solid-js";\nexport function useIt() { return Solid.latest; }\n',
      },
    ];
    await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import");
    await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...{
        admitsVehicleSpecifier: () => false,
      },
    });
  });

  test("tailwind-merge normalizes on a vehicle project and parse(print(g)) ≅ g", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import { twMerge } from "tailwind-merge";\nexport function styleIt() { return twMerge("a", "b"); }\n',
      },
    ];
    const project = await normalizeProjectModules(files, VEHICLE);
    expect(project.files[0]!.imports).toEqual([
      { local: "twMerge", imported: "twMerge", specifier: "tailwind-merge" },
    ]);
    const printed = printProject(project);
    const again = await normalizeProjectModules(
      printed.map((f) => ({ path: f.path, source: f.text })),
      VEHICLE,
    );
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(again.files[0]!.imports).toEqual(project.files[0]!.imports);
    expect(printProject(again)[0]!.text).toBe(printed[0]!.text);
  });

  test("the same import without the seam, or with a refusing seam, is KST_UNRESOLVED_IMPORT", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import { twMerge } from "tailwind-merge";\nexport function styleIt() { return twMerge("a", "b"); }\n',
      },
    ];
    await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import");
    await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...{
        admitsVehicleSpecifier: () => false,
      },
    });
  });

  test("non-project specifiers that resolve null are admitted on the vehicle", async () => {
    const rows: ReadonlyArray<{ specifier: string; imported: string }> = [
      { specifier: "#subpath", imported: "sub" },
      { specifier: "node:fs", imported: "readFile" },
      { specifier: "https://example.com/mod.js", imported: "mod" },
    ];
    for (const { specifier, imported } of rows) {
      const files: ProjectSource = [
        {
          path: "app/main.tsx",
          source: `import { ${imported} } from ${JSON.stringify(specifier)};\nexport function useIt() { return ${imported}; }\n`,
        },
      ];
      // KST_NODE_BUILTIN_IMPORT owns `node:` before the vehicle arm; this pins the arm under the opt-in.
      const project = await normalizeProjectModules(files, {
        ...VEHICLE,
        nodeBuiltinImports: "admitted",
      });
      expect(project.files[0]!.imports).toEqual([{ local: imported, imported, specifier }]);
    }
    // An absolute path is neither a project module nor a package target.
    const absolute = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source: 'import { abs } from "/abs";\nexport function useIt() { return abs; }\n',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      VEHICLE,
    );
    expect(absolute.message).toContain("names neither a project module nor a package");
  });

  test("../../outside still refuses on the existence half", async () => {
    const files: ProjectSource = [
      { path: "app/lib.tsx", source: "export function helper() { return 1; }\n" },
      {
        path: "app/main.tsx",
        source:
          'import { helper } from "../../outside";\nexport function useIt() { return helper(); }\n',
      },
    ];
    const err = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", VEHICLE);
    expect(err.message).toContain("../../outside");
    expect(err.message).toContain("escapes the project root");
  });

  test(". and .. are project specifiers, not nameless foreign modules", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: 'import { helper } from ".";\nexport function useIt() { return helper(); }\n',
      },
    ];
    const err = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", VEHICLE);
    expect(err.message).not.toContain("this file's executor cannot load a module");
    const parent: ProjectSource = [
      {
        path: "app/main.tsx",
        source: 'import { helper } from "..";\nexport function useIt() { return helper(); }\n',
      },
    ];
    const parentErr = await expectProjectReject(
      parent,
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      VEHICLE,
    );
    expect(parentErr.message).not.toContain("this file's executor cannot load a module");
  });

  test("./missing still refuses on the existence half", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: 'import { helper } from "./lib";\nexport function useIt() { return helper(); }\n',
      },
    ];
    await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", VEHICLE);
  });

  test("the parse option surface no longer carries an executor", async () => {
    // Formerly `parseModuleToProto(src, { executor: "solid" })` echoed the value
    // back on the ParsedModule. Both halves are gone: the option is not on
    // NormalizeSourceOptions and the echo is not on ParsedModule. Asserted by
    // shape rather than by type, so a re-added field fails at runtime too.
    const source = "export const x = 1;\n";
    const parsed = parseModuleToProto(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(Object.keys(parsed).sort()).toEqual(["imports", "proto"]);
    expect("executor" in parsed).toBe(false);
  });

  test("the reserved capability roster still admits with and without the vehicle seam", async () => {
    for (const [specifier, imported] of [
      ["karst/auth", "currentUser"],
      ["karst/auth", "asSystem"],
      ["karst/db", "drizzle"],
      ["karst/storage", "Storage"],
    ] as const) {
      const call =
        imported === "currentUser"
          ? "currentUser()"
          : imported === "asSystem"
            ? "asSystem(() => 1)"
            : imported === "drizzle"
              ? "1"
              : "Storage.metadata()";
      const files: ProjectSource = [
        {
          path: "app/main.tsx",
          source:
            `import { ${imported} } from ${JSON.stringify(specifier)};\n` +
            `export function useIt() { return ${call}; }\n`,
        },
      ];
      // `drizzle` is unread: a type binding the value roster admits, with no manifest row.
      const manifest = imported === "drizzle" ? [] : [{ local: imported, imported, specifier }];
      const vehicle = await normalizeProjectModules(files, VEHICLE);
      expect(vehicle.files[0]!.imports).toEqual(manifest);
      const interpreter = await normalizeProjectModules(files, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      expect(interpreter.files[0]!.imports).toEqual(manifest);
    }
  });

  test("a reserved karst/ miss refuses before the generic vehicle package seam", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: 'import { Typo } from "karst/typo";\nexport function useIt() { return Typo; }\n',
      },
    ];
    const err = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", VEHICLE);
    expect(err.message).toContain("karst/typo");
    expect(err.message).toContain("the scope is reserved");
    expect(err.repair?.params?.["candidates"]).toEqual([
      "karst/auth",
      "karst/catalog",
      "karst/catalog/logic",
      "karst/chat",
      "karst/db",
      "karst/programs",
      "karst/reactive-data",
      "karst/storage",
      "karst/templates",
    ]);
    // A non-`@karst/` package is untouched: vehicle admission still admits it.
    const foreign = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source:
            'import { twMerge } from "tailwind-merge";\nexport function styleIt() { return twMerge("a"); }\n',
        },
      ],
      VEHICLE,
    );
    expect(foreign.files[0]!.imports).toEqual([
      { local: "twMerge", imported: "twMerge", specifier: "tailwind-merge" },
    ]);
  });

  test("the reserved scope closes the proof-run defeat: authored @karst/client-runtime refuses on a vehicle", async () => {
    // The concrete defeat, verbatim. S-proof had an author write this import;
    // `project.ts` admitted it, the lane's ecosystem bundle emitted
    // `export * from "@karst/client-runtime"`, whose public barrel exposes
    // `InterpNodeEvaluator`, and the
    // evaluator was constructed in Chrome from a click handler with no
    // diagnostic. Deleting the barrel re-export would not have closed it —
    // the retired private store path constructed one as a private field of
    // `SignalStore` — so the roster is the chokepoint, and this is its test.
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import { InterpNodeEvaluator } from "@karst/client-runtime";\n' +
          "export function useIt() { return InterpNodeEvaluator; }\n",
      },
    ];
    const err = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", VEHICLE);
    expect(err.message).toContain("@karst/client-runtime");
    expect(err.repair?.params?.["name"]).toBe("InterpNodeEvaluator");
  });

  test("a roster-member subpath is neither a capability nor author-importable", async () => {
    // `isReservedCapabilitySpecifier` is exact-set membership, not a prefix, and
    // so is the author-importable roster: `karst/db/foo` misses both and is
    // refused on every tier. Before the scope was reserved the vehicle admitted it as foreign.
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: 'import { foo } from "karst/db/foo";\nexport function useIt() { return foo; }\n',
      },
    ];
    const onVehicle = await expectProjectReject(
      files,
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      VEHICLE,
    );
    expect(onVehicle.message).toContain("the scope is reserved");
    expect(onVehicle.repair?.params?.["candidates"]).toEqual([
      "karst/auth",
      "karst/catalog",
      "karst/catalog/logic",
      "karst/chat",
      "karst/db",
      "karst/programs",
      "karst/reactive-data",
      "karst/storage",
      "karst/templates",
    ]);
    const err = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import");
    expect(err.message).toContain("does not name a reserved capability module");
    expect(err.repair?.params?.["candidates"]).toEqual(["karst/auth", "karst/db", "karst/storage"]);
  });

  const CATALOG_MEMBERSHIP: NormalizeProjectOptions = {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    admitsVehicleSpecifier: () => true,
    authorImportableMembership: new Map([["karst/catalog", new Set(["Button", "Dialog", "cn"])]]),
  };

  test("classified karst/catalog named imports admit on the vehicle with injected membership", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import { Button, cn } from "karst/catalog";\nexport function useIt() { return [Button, cn]; }\n',
      },
    ];
    const project = await normalizeProjectModules(files, CATALOG_MEMBERSHIP);
    expect(project.files[0]!.imports).toEqual([
      { local: "Button", imported: "Button", specifier: "karst/catalog" },
      { local: "cn", imported: "cn", specifier: "karst/catalog" },
    ]);
  });

  test("a nonexistent karst/catalog name refuses without ContractDef", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import { Ghost } from "karst/catalog";\nexport function useIt() { return Ghost; }\n',
      },
    ];
    const err = await expectProjectReject(
      files,
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      CATALOG_MEMBERSHIP,
    );
    expect(err.message).toContain("does not name a classified export of this package");
    expect(err.repair?.params?.["name"]).toBe("Ghost");
    expect(err.repair?.params?.["candidates"]).toEqual(["Button", "Dialog", "cn"]);
  });

  // The type roster admits a type binding only; a value read of a roster name refuses.
  test("karst/catalog admits a RecordColors type binding; an off-roster type or a value read refuses", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source:
            'import type { RecordColors } from "karst/catalog";\nexport const colors: RecordColors = [];\n',
        },
      ],
      CATALOG_MEMBERSHIP,
    );
    expect(project.files[0]!.imports).toEqual([]);
    const offRoster = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source: 'import type { TagHue } from "karst/catalog";\nexport type Hue = TagHue;\n',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      CATALOG_MEMBERSHIP,
    );
    expect(offRoster.repair?.params?.["name"]).toBe("TagHue");
    expect(offRoster.repair?.params?.["candidates"]).toContain("RecordColors");
    const value = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { RecordColors } from "karst/catalog";\nexport const colors = RecordColors;\n',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      CATALOG_MEMBERSHIP,
    );
    expect(value.repair?.params?.["name"]).toBe("RecordColors");
  });

  test("a large karst/catalog roster keeps a bounded import repair", async () => {
    const candidates = Array.from(
      { length: 42 },
      (_, index) => `Component${String(index).padStart(2, "0")}`,
    );
    const err = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { Ghost } from "karst/catalog";\nexport function useIt() { return Ghost; }\n',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...{
          admitsVehicleSpecifier: () => true,
          authorImportableMembership: new Map([["karst/catalog", new Set(candidates)]]),
        },
      },
    );
    expect(withoutCandidateSite(err.repair).params).toEqual({
      name: "Ghost",
      candidates: candidates.slice(0, 40),
      omittedCandidates: 2,
    });
  });

  test("karst/catalog named imports refuse when membership is not injected", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import { Button } from "karst/catalog";\nexport function useIt() { return Button; }\n',
      },
    ];
    const err = await expectProjectReject(files, "KST_UNRESOLVED_IMPORT", "fix-import", VEHICLE);
    expect(err.message).toContain("does not name a classified export of this package");
    expect(err.repair?.params?.["candidates"]).toEqual([]);
  });

  test("namespace and default karst/catalog imports refuse as named-only", async () => {
    const star = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source: 'import * as C from "karst/catalog";\nexport function useIt() { return C; }\n',
        },
      ],
      "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
      "use-named",
      CATALOG_MEMBERSHIP,
    );
    expect(star.message).toContain("namespace imports are not admitted");
    const def = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source: 'import C from "karst/catalog";\nexport function useIt() { return C; }\n',
        },
      ],
      "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
      "use-named",
      CATALOG_MEMBERSHIP,
    );
    expect(def.message).toContain("default imports of karst modules are not admitted");
  });

  test("an internal karst/catalog path is not author-importable", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import { Button } from "karst/catalog/src/solid/ui/button";\nexport function useIt() { return Button; }\n',
      },
    ];
    const err = await expectProjectReject(
      files,
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      CATALOG_MEMBERSHIP,
    );
    expect(err.message).toContain("the scope is reserved");
    expect(err.repair?.params?.["candidates"]).toEqual([
      "karst/auth",
      "karst/catalog",
      "karst/catalog/logic",
      "karst/chat",
      "karst/db",
      "karst/programs",
      "karst/reactive-data",
      "karst/storage",
      "karst/templates",
    ]);
  });

  test("injected empty karst/reactive-data membership cannot override the closed roster", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import { withLiveRefresh } from "karst/reactive-data";\nexport function useIt() { return withLiveRefresh; }\n',
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
      authorImportableMembership: new Map([["karst/reactive-data", new Set()]]),
    });
    expect(project.files[0]!.imports).toEqual([
      { local: "withLiveRefresh", imported: "withLiveRefresh", specifier: "karst/reactive-data" },
    ]);
  });

  test("karst/reactive-data admits withLiveRefresh on the vehicle without injected membership", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import { withLiveRefresh } from "karst/reactive-data";\nexport function useIt() { return withLiveRefresh; }\n',
      },
    ];
    const project = await normalizeProjectModules(files, VEHICLE);
    expect(project.files[0]!.imports).toEqual([
      { local: "withLiveRefresh", imported: "withLiveRefresh", specifier: "karst/reactive-data" },
    ]);
  });

  test("karst/reactive-data refuses off the client vehicle", async () => {
    const err = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { withLiveRefresh } from "karst/reactive-data";\nexport function useIt() { return withLiveRefresh; }\n',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
    );
    expect(err.message).toContain("does not name a reserved capability module");
    expect(err.repair?.params?.["candidates"]).toEqual(["karst/auth", "karst/db", "karst/storage"]);
  });

  test("karst/programs admits its closed named exports on the vehicle only", async () => {
    const source =
      'import { Program } from "karst/programs";\nexport function useIt() { return Program; }\n';
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], VEHICLE);
    // The manifest follows the import node's canonical binding order.
    expect(project.files[0]!.imports.map((binding) => binding.imported)).toEqual(["Program"]);
    const off = await expectProjectReject(
      [{ path: "app/main.tsx", source }],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
    );
    expect(off.message).toContain("does not name a reserved capability module");
    const unknown = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { generate } from "karst/programs";\nexport function useIt() { return generate; }\n',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      VEHICLE,
    );
    expect(unknown.message).toContain("does not name a classified export of this package");
    expect(unknown.repair?.params?.["candidates"]).toEqual(["Program"]);
    const star = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source: 'import * as MP from "karst/programs";\nexport function useIt() { return MP; }\n',
        },
      ],
      "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
      "use-named",
      VEHICLE,
    );
    expect(star.message).toContain("namespace imports are not admitted");
  });

  test("karst/catalog/logic admits its closed named exports in a client-tier module, server bodies included, not in a server-tier file", async () => {
    // The client component keeps the module client-tier, as a template's module is; it reads the
    // helper too.
    const source = `import { filterBarWhere } from "karst/catalog/logic";
export async function load(filters: Readonly<Record<string, unknown>>) { "use server"; return filterBarWhere(filters); }
export function View() { return <p>{Object.keys(filterBarWhere({})).length}</p>; }
`;
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], VEHICLE);
    expect(project.files[0]!.imports).toEqual([
      { local: "filterBarWhere", imported: "filterBarWhere", specifier: "karst/catalog/logic" },
    ]);
    const unknown = await expectProjectReject(
      [{ path: "app/main.tsx", source: source.replaceAll("filterBarWhere", "ownerWhere") }],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      VEHICLE,
    );
    expect(unknown.message).toContain("does not name a classified export of this package");
    expect(unknown.repair?.params?.["candidates"]).toEqual([
      "calendarRangeWhere",
      "dateBucketKeys",
      "filterBarWhere",
      "recordSlug",
    ]);
    // A server-tier file reaches only the capabilities in the reserved scope.
    const server = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source: `"use server";
import { filterBarWhere } from "karst/catalog/logic";
export async function load(filters: Readonly<Record<string, unknown>>) { return filterBarWhere(filters); }
`,
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      VEHICLE,
    );
    expect(server.message).toContain("does not name a reserved capability module");
    expect(server.repair?.params?.["candidates"]).toEqual([
      "karst/auth",
      "karst/db",
      "karst/storage",
    ]);
    const star = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source:
            'import * as logic from "karst/catalog/logic";\nexport function useIt() { return logic; }\n',
        },
      ],
      "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
      "use-named",
      VEHICLE,
    );
    expect(star.message).toContain("namespace imports are not admitted");
  });

  test("karst/chat admits its public values and types on the vehicle only", async () => {
    const source =
      "import { conversations, Chat, CompactChat, ChatRoot, ChatTranscript, ChatComposer, ChatQueue, ChatStop, " +
      "ChatRoutePicker, ChatModelPicker, ChatPicks, ChatPageContext, " +
      "type Conversation, type ConversationState, type ConversationSummary, type OpenConversationOptions, " +
      'type ChatProps, type ChatRootProps, type ChatTranscriptProps, type ChatComposerProps, type ChatQueueProps } from "karst/chat";\n' +
      "export type Types = [Conversation, ConversationState, ConversationSummary, OpenConversationOptions, ChatProps, ChatRootProps, " +
      "ChatTranscriptProps, ChatComposerProps, ChatQueueProps];\n" +
      "export function useIt() { return [conversations, Chat, CompactChat, ChatRoot, ChatTranscript, ChatComposer, ChatQueue, ChatStop, " +
      "ChatRoutePicker, ChatModelPicker, ChatPicks, ChatPageContext]; }\n";
    const chat = await normalizeProjectModules([{ path: "app/main.tsx", source }], VEHICLE);
    expect(chat.files[0]!.imports.map((binding) => binding.imported).sort()).toEqual([
      "Chat",
      "ChatComposer",
      "ChatModelPicker",
      "ChatPageContext",
      "ChatPicks",
      "ChatQueue",
      "ChatRoot",
      "ChatRoutePicker",
      "ChatStop",
      "ChatTranscript",
      "CompactChat",
      "conversations",
    ]);
    const off = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { conversations } from "karst/chat";\nexport function useIt() { return conversations; }\n',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
    );
    expect(off.message).toContain("does not name a reserved capability module");
    // `chatInternals` is `karst/helm`'s view of chat, refused like any name the export does not classify.
    for (const name of ["chatInternals", "ConversationTranscript"]) {
      const unknown = await expectProjectReject(
        [
          {
            path: "app/main.tsx",
            source: `import { ${name} } from "karst/chat";\nexport function useIt() { return ${name}; }\n`,
          },
        ],
        "KST_UNRESOLVED_IMPORT",
        "fix-import",
        VEHICLE,
      );
      expect(unknown.message).toContain("does not name a classified export of this package");
      expect(unknown.repair?.params?.["candidates"]).toEqual([
        "Chat",
        "ChatComposer",
        "ChatModelPicker",
        "ChatPageContext",
        "ChatPicks",
        "ChatQueue",
        "ChatRoot",
        "ChatRoutePicker",
        "ChatStop",
        "ChatTranscript",
        "CompactChat",
        "conversations",
      ]);
    }
    const removed = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { conversations } from "karst/conversations";\nexport function useIt() { return conversations; }\n',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      VEHICLE,
    );
    expect(removed.message).toContain("the scope is reserved");
    const moved = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { conversations } from "karst/programs";\nexport function useIt() { return conversations; }\n',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      VEHICLE,
    );
    expect(moved.message).toContain("does not name a classified export of this package");
  });

  test("karst/reactive-data refuses liveQuery and unknown names", async () => {
    const liveQuery = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { liveQuery } from "karst/reactive-data";\nexport function useIt() { return liveQuery; }\n',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      VEHICLE,
    );
    expect(liveQuery.message).toContain("does not name a classified export of this package");
    expect(liveQuery.repair?.params?.["candidates"]).toEqual([
      "createOptimisticView",
      "withLiveRefresh",
      "withOptimism",
    ]);
    const star = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source:
            'import * as Live from "karst/reactive-data";\nexport function useIt() { return Live; }\n',
        },
      ],
      "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
      "use-named",
      VEHICLE,
    );
    expect(star.message).toContain("namespace imports are not admitted");
  });

  test("the retired karst/live-query entry refuses on the client vehicle", async () => {
    const error = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { withLiveRefresh } from "karst/live-query";\nexport function useIt() { return withLiveRefresh; }\n',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      VEHICLE,
    );
    expect(error.message).toContain("the scope is reserved");
  });

  test("karst/helm is reachable from the generated root only, never from project source", async () => {
    const error = await expectProjectReject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { createHelmRoot } from "karst/helm";\nexport function useIt() { return createHelmRoot; }\n',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      VEHICLE,
    );
    expect(error.message).toContain("the scope is reserved");
    expect(error.repair?.params?.["candidates"]).not.toContain("karst/helm");
  });
});

describe("normalizeProjectModules — bounded contract type declarations", () => {
  const TYPE_VEHICLE: NormalizeProjectOptions = {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    admitsVehicleSpecifier: (specifier) => specifier === "solid-js",
    authorImportableMembership: new Map([["solid-js", new Set(["Accessor", "createSignal"])]]),
  };
  const TASK_COLLECTION_MODEL =
    'import { collection } from "karst/db";\n' +
    'export const Task = collection("task", { title: { type: "text" } });\n';
  const TWO_COLLECTION_MODELS =
    TASK_COLLECTION_MODEL + 'export const User = collection("user", { name: { type: "text" } });\n';

  test("local generic aliases are identity-bearing and survive the canonical fixpoint", async () => {
    const source =
      "type Rows<T> = AsyncIterable<T[]>;\n" +
      "export function App(props: { rows: Rows<{ id: string }> }) { return <div />; }\n";
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(project.files[0]!.nf.children.map((node) => node.kind)).toContain("TypeAliasDecl");
    const printed = printProject(project);
    expect(printed[0]!.text).toContain("type Rows<T> = AsyncIterable<T[]>;");
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text: next }) => ({ path, source: next })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));

    const changed = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: source.replace("AsyncIterable<T[]>", "Promise<T[]>"),
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(await projectIdOf(changed)).not.toBe(await projectIdOf(project));
  });

  test("imported generic aliases resolve to their exact exported declaration", async () => {
    const files: ProjectSource = [
      { path: "app/types.ts", source: "export type Rows<T> = AsyncIterable<T[]>;\n" },
      {
        path: "app/main.tsx",
        source:
          'import type { Rows } from "./types.ts";\n' +
          "export function App(props: { rows: Rows<{ id: string }> }) { return <div />; }\n",
      },
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const main = project.files.find((file) => file.path === "app/main.tsx")!;
    expect(main.nf.children.find((node) => node.kind === "ImportDecl")?.atoms).toEqual([
      "project",
      "app/types.ts",
      "type-only",
      "type",
      "Rows",
      "Rows",
    ]);
    const printed = printProject(project);
    expect(printed.find((file) => file.path === "app/main.tsx")!.text).toContain(
      'import type { Rows } from "./types";',
    );
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
  });

  test("bounded owner normalization resolves an authenticated retained type target without parsing it", async () => {
    const types = {
      path: "app/types.ts",
      source: "export type Rows<T> = AsyncIterable<T[]>;\n",
    };
    const main = {
      path: "app/main.tsx",
      source:
        'import type { Rows } from "./types.ts";\n' +
        "export function App(props: { rows: Rows<{ id: string }> }) { return <div />; }\n",
    };
    const targetProject = await normalizeProjectModules([types], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const target = targetProject.files[0]!;
    const declaration = target.nf.children.find((node) => node.kind === "TypeAliasDecl")!;
    expect(issuedSpansOfV1(target)).not.toBeNull();
    expect(declaration).toMatchObject({ atoms: ["Rows"], exported: true });
    expect(declaredTypeParams(declaration)).toEqual({ names: ["T"], required: 1 });
    expect(normalizedFileOwnsDeclarationV1(target, declaration)).toBe(true);
    expect(resolveSpecifier(main.path, "./types.ts", new Set([main.path, target.path]))).toBe(
      target.path,
    );
    const cold = await normalizeProjectModules([types, main], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const coldMain = cold.files.find((file) => file.path === main.path)!;
    const measured: string[] = [];

    const bounded = await normalizeProjectModulesForColdDerivation(
      [main],
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        resolveOutsideImports: (path, imports) => ({
          rows: imports.some((row) => row.target === target.path && row.imported === "Rows")
            ? [{ path, imported: "Rows", target, targetLocalName: "Rows", declaration }]
            : [],
          support: [],
        }),
        outsideModules: () => [target],
      },
      (path) => measured.push(`guard:${path}`),
      (path) => measured.push(`additional:${path}`),
      new Set([main.path, target.path]),
    );

    expect(bounded.files[0]!.nf.id).toBe(coldMain.nf.id);
    expect(bounded.files[0]!.nf.children.find((node) => node.kind === "ImportDecl")?.atoms).toEqual(
      ["project", "app/types.ts", "type-only", "type", "Rows", "Rows"],
    );
    expect(measured).toContain(`guard:${main.path}`);
    expect(measured.every((event) => event.endsWith(main.path))).toBe(true);
  });

  test("unknown type-only imports refuse instead of binding by same-spelled export", async () => {
    await expectProjectReject(
      [
        { path: "app/a.ts", source: "export type Other<T> = Promise<T>;\n" },
        {
          path: "app/main.tsx",
          source:
            'import type { Rows } from "./a";\n' +
            "export function App(props: { rows: Rows<string> }) { return <div />; }\n",
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
    );
  });

  test("installed Accessor type imports retain package identity", async () => {
    const source =
      'import type { Accessor as Read } from "solid-js";\n' +
      "export function App(props: { read: Read<string> }) { return <div />; }\n";
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], TYPE_VEHICLE);
    const changed = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: source.replace('from "solid-js"', 'from "other-js"'),
        },
      ],
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
        authorImportableMembership: new Map([["other-js", new Set(["Accessor"])]]),
      },
    );
    expect(await projectIdOf(changed)).not.toBe(await projectIdOf(project));
    await expect(admitWireProject(project.files, "wire")).resolves.toBeDefined();
  });

  test("ordinary collection imports are identity-bearing and strict wire rejects manifest mutation", async () => {
    const models = TWO_COLLECTION_MODELS;
    const taskSource =
      'import { Task } from "./model";\n' +
      "export const table = Task;\n" +
      "export function Row(props: { task: Task }) { return <div />; }\n";
    const taskProject = await normalizeProjectModules(
      [
        { path: "app/model.ts", source: models },
        { path: "app/main.tsx", source: taskSource },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const userProject = await normalizeProjectModules(
      [
        { path: "app/model.ts", source: models },
        { path: "app/main.tsx", source: taskSource.replace("{ Task }", "{ User as Task }") },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(await projectIdOf(userProject)).not.toBe(await projectIdOf(taskProject));

    const forged = taskProject.files.map((file) =>
      file.path === "app/main.tsx"
        ? {
            ...file,
            imports: file.imports.map((binding) => ({ ...binding, imported: "User" })),
          }
        : file,
    );
    await expect(admitWireProject(forged, "wire")).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      fault: "user",
    });
  });

  test("typeof query imports retain canonical identity across Task/User alias mutation", async () => {
    const models = TWO_COLLECTION_MODELS;
    const source = (imported: "Task" | "User") =>
      `import { ${imported} as Model } from "./model.ts";\n` +
      `export function inspect(value: typeof Model) { return value; }\n`;
    const task = await normalizeProjectModules(
      [
        { path: "app/model.ts", source: models },
        { path: "app/main.ts", source: source("Task") },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const user = await normalizeProjectModules(
      [
        { path: "app/model.ts", source: models },
        { path: "app/main.ts", source: source("User") },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const main = task.files.find((file) => file.path === "app/main.ts")!;
    // `typeof Model` is a type position: the binding is a type binding with no manifest row.
    expect(main.nf.children.find((node) => node.kind === "ImportDecl")?.atoms).toEqual([
      "project",
      "app/model.ts",
      "type",
      "Task",
      "Model",
    ]);
    expect(main.imports).toEqual([]);
    const printed = printProject(task);
    expect(printed.find((file) => file.path === "app/main.ts")!.text).toContain(
      'import { type Task as Model } from "./model";',
    );
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(task));
    expect(await projectIdOf(user)).not.toBe(await projectIdOf(task));
    // A forged manifest row for the type binding.
    const forged = task.files.map((file) =>
      file.path === "app/main.ts"
        ? {
            ...file,
            imports: [{ local: "Model", imported: "User", specifier: "./model.ts" }],
          }
        : file,
    );
    await expect(admitWireProject(forged, "wire")).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      fault: "user",
    });
  });

  test("autofixed model collection type authority equals its explicit named import", async () => {
    const model = TASK_COLLECTION_MODEL;
    const useTask = "export function useTask(value: Task) { return Task; }\n";
    const autofixed = await normalizeProjectModules(
      [
        { path: "app/model.ts", source: model },
        { path: "app/use-task.ts", source: useTask },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, autoRepair: true },
    );
    const main = autofixed.files.find((file) => file.path === "app/use-task.ts")!;
    expect(autofixed.autofixCount).toBe(1);
    expect(main.imports).toEqual([{ local: "Task", imported: "Task", specifier: "./model.ts" }]);
    expect(main.nf.children.find((node) => node.kind === "ImportDecl")?.atoms).toEqual([
      "project",
      "app/model.ts",
      "value",
      "Task",
      "Task",
    ]);

    const printed = printProject(autofixed);
    expect(printed.find((file) => file.path === "app/use-task.ts")!.text).toContain(
      'import { Task } from "./model";',
    );
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(reparsed.autofixCount).toBe(0);
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(autofixed));
    expect(reparsed.files.map((file) => file.nf.id)).toEqual(
      autofixed.files.map((file) => file.nf.id),
    );

    const explicit = await normalizeProjectModules(
      [
        { path: "app/model.ts", source: model },
        { path: "app/use-task.ts", source: 'import { Task } from "./model";\n' + useTask },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, autoRepair: true },
    );
    expect(await projectIdOf(explicit)).toBe(await projectIdOf(autofixed));
    await expect(admitWireProject(autofixed.files, "wire")).resolves.toBeDefined();

    const runtimeOnly = await normalizeProjectModules(
      [
        { path: "app/model.ts", source: model },
        {
          path: "app/use-task.ts",
          source: "export function useTask(value: string) { return Task; }\n",
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, autoRepair: true },
    );
    // The synthesized repair import is an NF node: one value binding, no type authority.
    expect(
      runtimeOnly.files
        .find((file) => file.path === "app/use-task.ts")!
        .nf.children.filter((node) => node.kind === "ImportDecl")
        .map((node) => node.atoms),
    ).toEqual([["project", "app/model.ts", "value", "Task", "Task"]]);
  });

  test("alias type parameters do not promote same-spelled runtime autofixes into type authority", async () => {
    const files: ProjectSource = [
      {
        path: "app/model.ts",
        source: TASK_COLLECTION_MODEL,
      },
      {
        path: "app/use-task.ts",
        source:
          "type Box<Task> = { value: Task };\n" +
          "export function useTask(value: Box<string>) { return Task; }\n",
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      autoRepair: true,
    });
    const main = project.files.find((file) => file.path === "app/use-task.ts")!;
    expect(main.imports).toEqual([{ local: "Task", imported: "Task", specifier: "./model.ts" }]);
    // The synthesized repair import is an NF node: one value binding, no type authority.
    expect(
      main.nf.children.filter((node) => node.kind === "ImportDecl").map((node) => node.atoms),
    ).toEqual([["project", "app/model.ts", "value", "Task", "Task"]]);
    const printed = printProject(project);
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
    expect(reparsed.files.map((file) => file.nf.id)).toEqual(
      project.files.map((file) => file.nf.id),
    );
  });

  test("a local type alias and same-spelled runtime autofix occupy distinct namespaces", async () => {
    const files: ProjectSource = [
      {
        path: "app/model.ts",
        source: TASK_COLLECTION_MODEL,
      },
      {
        path: "app/use-task.ts",
        source:
          "type Task = { title: string };\n" +
          "export function useTask(value: Task) { return Task; }\n",
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      autoRepair: true,
    });
    const main = project.files.find((file) => file.path === "app/use-task.ts")!;
    expect(main.imports).toEqual([{ local: "Task", imported: "Task", specifier: "./model.ts" }]);
    // The synthesized repair import is an NF node: one value binding, no type authority.
    expect(
      main.nf.children.filter((node) => node.kind === "ImportDecl").map((node) => node.atoms),
    ).toEqual([["project", "app/model.ts", "value", "Task", "Task"]]);
    const printed = printProject(project);
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
    expect(reparsed.files.map((file) => file.nf.id)).toEqual(
      project.files.map((file) => file.nf.id),
    );
  });

  test("TypeQuery parameter shadows do not promote a separate runtime autofix", async () => {
    const model = TASK_COLLECTION_MODEL;
    const source =
      "export function inspect(Task: number, value: typeof Task) { return value; }\n" +
      "export function load() { return Task; }\n";
    const project = await normalizeProjectModules(
      [
        { path: "app/model.ts", source: model },
        { path: "app/use-task.ts", source },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, autoRepair: true },
    );
    const main = project.files.find((file) => file.path === "app/use-task.ts")!;
    expect(main.imports).toEqual([{ local: "Task", imported: "Task", specifier: "./model.ts" }]);
    // The synthesized repair import is an NF node: one value binding, no type authority.
    expect(
      main.nf.children.filter((node) => node.kind === "ImportDecl").map((node) => node.atoms),
    ).toEqual([["project", "app/model.ts", "value", "Task", "Task"]]);
    const printed = printProject(project);
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
    expect(reparsed.files.map((file) => file.nf.id)).toEqual(
      project.files.map((file) => file.nf.id),
    );
  });

  test.each([
    [
      "nested function",
      "export function load() {\n" +
        "  function inspect(Task: number, value: typeof Task) { return value; }\n" +
        "  inspect(1, 1);\n" +
        "  return Task;\n" +
        "}\n",
    ],
    [
      "nested block",
      "export function load(flag: boolean) {\n" +
        "  if (flag) {\n" +
        "    const Task = 1;\n" +
        "    const value: typeof Task = Task;\n" +
        "    return value;\n" +
        "  }\n" +
        "  return Task;\n" +
        "}\n",
    ],
    [
      "component value",
      "export function App(Task: { value: number }) {\n" +
        "  const value: typeof Task = Task;\n" +
        "  return <div />;\n" +
        "}\n" +
        "export function load() { return Task; }\n",
    ],
  ])("%s TypeQuery shadows stay lexical when runtime Task is autofixed", async (_label, source) => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/model.ts",
          source: TASK_COLLECTION_MODEL,
        },
        { path: "app/use-task.tsx", source },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, autoRepair: true },
    );
    const main = project.files.find((file) => file.path === "app/use-task.tsx")!;
    expect(main.imports).toEqual([{ local: "Task", imported: "Task", specifier: "./model.ts" }]);
    // The synthesized repair import is an NF node: one value binding, no type authority.
    expect(
      main.nf.children.filter((node) => node.kind === "ImportDecl").map((node) => node.atoms),
    ).toEqual([["project", "app/model.ts", "value", "Task", "Task"]]);
    const printed = printProject(project);
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
    expect(reparsed.files.map((file) => file.nf.id)).toEqual(
      project.files.map((file) => file.nf.id),
    );
  });

  test("template value shadows keep a synthesized runtime import outside free of type authority", async () => {
    const source =
      "function createMemo<T>(read: () => T): () => T { return read; }\n" +
      "const items = createMemo(() => [1]);\n" +
      "export function load() { return Task; }\n" +
      "const root = (\n" +
      "  <For each={items()}>\n" +
      "    {(Task) => <button onClick={(): typeof Task => Task} />}\n" +
      "  </For>\n" +
      ");\n";
    const project = await normalizeProjectModules(
      [
        {
          path: "app/model.ts",
          source: TASK_COLLECTION_MODEL,
        },
        { path: "app/main.tsx", source },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, autoRepair: true },
    );
    const main = project.files.find((file) => file.path === "app/main.tsx")!;
    expect(main.imports).toEqual([{ local: "Task", imported: "Task", specifier: "./model.ts" }]);
    // The synthesized repair import is an NF node: one value binding, no type authority.
    expect(
      main.nf.children.filter((node) => node.kind === "ImportDecl").map((node) => node.atoms),
    ).toEqual([["project", "app/model.ts", "value", "Task", "Task"]]);
    const printed = printProject(project);
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
    expect(reparsed.files.map((file) => file.nf.id)).toEqual(
      project.files.map((file) => file.nf.id),
    );
  });

  test("value namespace typeof retains exact member identity through print and wire", async () => {
    const source =
      'import * as Solid from "solid-js";\n' +
      "export function inspect(value: typeof Solid.createSignal) { return value; }\n";
    const project = await normalizeProjectModules([{ path: "app/main.ts", source }], TYPE_VEHICLE);
    const file = project.files[0]!;
    expect(file.imports).toEqual([{ local: "Solid", imported: "*", specifier: "solid-js" }]);
    expect(file.nf.children.find((node) => node.kind === "NamespaceImportDecl")?.atoms).toEqual([
      "package",
      "solid-js",
      "value",
      "Solid",
      "createSignal",
    ]);
    const printed = printProject(project);
    expect(printed[0]!.text).toContain('import * as Solid from "solid-js";');
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      TYPE_VEHICLE,
    );
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
    await expect(admitWireProject(project.files, "wire")).resolves.toBeDefined();
  });

  test("type namespace typeof stays erased and cannot widen public wire membership", async () => {
    const source =
      'import type * as Solid from "solid-js";\n' +
      "export function inspect(value: typeof Solid.createSignal) { return value; }\n";
    const project = await normalizeProjectModules([{ path: "app/main.ts", source }], TYPE_VEHICLE);
    const file = project.files[0]!;
    expect(file.imports).toEqual([]);
    expect(file.nf.children.find((node) => node.kind === "NamespaceImportDecl")?.atoms).toEqual([
      "package",
      "solid-js",
      "type",
      "Solid",
      "createSignal",
    ]);
    const printed = printProject(project);
    expect(printed[0]!.text).toContain('import type * as Solid from "solid-js";');
    expect(printed[0]!.text).not.toContain('import * as Solid from "solid-js";');
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      TYPE_VEHICLE,
    );
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
    await expect(admitWireProject(project.files, "wire")).resolves.toBeDefined();

    const valueProject = await normalizeProjectModules(
      [
        {
          path: "app/main.ts",
          source: source.replace("import type", "import"),
        },
      ],
      TYPE_VEHICLE,
    );
    expect(await projectIdOf(valueProject)).not.toBe(await projectIdOf(project));

    const privateMember = await normalizeProjectModules(
      [
        {
          path: "app/main.ts",
          source: source.replace("createSignal", "privateSignal"),
        },
      ],
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: (specifier) => specifier === "solid-js",
        authorImportableMembership: new Map([["solid-js", new Set(["privateSignal"])]]),
      },
    );
    await expect(admitWireProject(privateMember.files, "wire")).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      fault: "user",
    });
  });
});

describe("normalizeProjectModules — print fixpoint (reserved + server-tier)", () => {
  const SERVER_TIER_ADMITS = { admitsServerTierSpecifier: () => true } as const;
  const serverFile = (body: string): string =>
    ["export function saveTask(id: string) {", '  "use server";', `  ${body}`, "}", ""].join("\n");

  test("both admitted forms print verbatim and reach the normalize fixpoint", async () => {
    const files: ProjectSource = [
      {
        path: "app/api.tsx",
        source:
          'import { parseId } from "zod";\nimport { drizzle } from "karst/db";\n' +
          serverFile("drizzle.select();\n  return parseId(id);"),
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...SERVER_TIER_ADMITS,
    });
    const text = fileText(printProject(project), "app/api.tsx");
    // A non-project specifier has no canonical relative rewrite: it prints as
    // authored, or the printed project no longer says what the authored one did.
    expect(text).toContain('import { drizzle } from "karst/db";');
    expect(text).toContain('import { parseId } from "zod";');

    const again = await normalizeProjectModules(
      printProject(project).map((f) => ({ path: f.path, source: f.text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...SERVER_TIER_ADMITS },
    );
    expect(again.autofixCount).toBe(0);
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    // Same set, canonical order — the printer emits statements by specifier, so
    // the second normalize reads them sorted whatever the authored order was.
    const bySpecifier = (bindings: ReadonlyArray<{ readonly specifier: string }>) =>
      [...bindings].map((b) => b.specifier).sort();
    expect(bySpecifier(again.files[0]!.imports)).toEqual(bySpecifier(project.files[0]!.imports));
    // Printing is idempotent from the first print on: the canonical text is a
    // fixpoint, not merely a source that re-normalizes to the same ids.
    expect(fileText(printProject(again), "app/api.tsx")).toBe(text);
  });

  test("function-scoped server capability use plus a JSX attachment keeps reserved imports", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { currentUser } from "karst/auth";',
          'import { collection, drizzle } from "karst/db";',
          'import { Storage } from "karst/storage";',
          'const Task = collection("task", { owner: { type: "text" }, status: { type: "text" } });',
          "function openTasks(): any {",
          '  "use server";',
          "  return drizzle.select();",
          "}",
          "function notify(id: string): any {",
          '  "use server";',
          "  return Storage.grantUpload(id);",
          "}",
          "function who(): any {",
          '  "use server";',
          "  return currentUser();",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const text = fileText(printProject(project), "app/main.tsx");
    expect(text).toContain('import { currentUser } from "karst/auth";');
    // Generated bindings join the entity marker import (331dabce9).
    expect(text).toContain('import { collection, drizzle } from "karst/db";');
    expect(text).toContain('import { Storage } from "karst/storage";');
    const again = await normalizeProjectModules(
      printProject(project).map((f) => ({ path: f.path, source: f.text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(again.autofixCount).toBe(0);
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(fileText(printProject(again), "app/main.tsx")).toBe(text);
  });
});

describe("normalizeProjectModules — Task-0 fixtures end-to-end", () => {
  test("project-basic normalizes with its exports and zero autofix", async () => {
    const files = loadFixture("project-basic", ["app/main.tsx", "app/tasks.tsx", "app/util.tsx"]);
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(project.files.map((f) => f.path)).toEqual([
      "app/main.tsx",
      "app/tasks.tsx",
      "app/util.tsx",
    ]);
    expect(project.autofixCount).toBe(0);
    expect(exportedBy(project, "app/tasks.tsx")).toContain("Task");
    expect(exportedBy(project, "app/tasks.tsx")).toContain("listTasks");
    expect(exportedBy(project, "app/util.tsx")).toContain("utilLabel");
    expect(project.files.flatMap((file) => exportedValueNamesV1(file.nf))).not.toContain(
      "formatTitle",
    );
    expect(project.files.flatMap((file) => exportedValueNamesV1(file.nf))).not.toContain(
      "onRefresh",
    );
    for (const file of project.files) {
      expect(file.nf.kind).toBe("Module");
      expect(file.nf.id.startsWith("b3:")).toBe(true);
    }
  });

  test("project-autofix resolves and autofixCount === 1", async () => {
    const files = loadFixture("project-autofix", ["app/helpers.tsx", "app/main.tsx"]);
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      autoRepair: true,
    });
    expect(project.autofixCount).toBe(1);
    expect(exportedBy(project, "app/helpers.tsx")).toContain("labelOf");
    const main = project.files.find((f) => f.path === "app/main.tsx")!;
    expect(main.imports).toContainEqual({
      local: "labelOf",
      imported: "labelOf",
      specifier: "./helpers.tsx",
    });
    // free ref still present in NF (imports are manifest, not proto nodes)
    expect(main.nf.children.some((c) => c.kind === "FuncDecl" && c.atoms[0] === "show")).toBe(true);
  });
});

// ─── Sol Important: JSX attribute refs under project resolution ──────────────
//
// parse-time KST_UNRESOLVED_IDENTIFIER only sees same-file decls/ids. Project Rule 1 must still
// resolve authored imports and unique export-map autofix for Ident-valued attrs;
// genuinely unresolved attr refs keep KST_UNRESOLVED_IDENTIFIER. Single-file stays strict.

describe("normalizeProjectModules — JSX attribute reference resolution", () => {
  test("authored import resolves Ident-valued JSX attribute (no autofix)", async () => {
    const files: ProjectSource = [
      {
        path: "app/actions.tsx",
        source: "export function onTap() {\n  return null;\n}\n",
      },
      {
        path: "app/main.tsx",
        source: 'import { onTap } from "./actions";\nconst root = <Button onTap={onTap} />;\n',
      },
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(project.autofixCount).toBe(0);
    expect(exportedBy(project, "app/actions.tsx")).toContain("onTap");
    const main = project.files.find((f) => f.path === "app/main.tsx")!;
    expect(main.imports).toEqual([
      { local: "onTap", imported: "onTap", specifier: "./actions.tsx" },
    ]);
    expect(main.nf.kind).toBe("Module");
  });

  test("unique exported name autofixes Ident-valued JSX attribute", async () => {
    const files: ProjectSource = [
      {
        path: "app/actions.tsx",
        source: "export function onTap() {\n  return null;\n}\n",
      },
      {
        path: "app/main.tsx",
        source: "const root = <Button onTap={onTap} />;\n",
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      autoRepair: true,
    });
    expect(project.autofixCount).toBe(1);
    expect(exportedBy(project, "app/actions.tsx")).toContain("onTap");
    const main = project.files.find((f) => f.path === "app/main.tsx")!;
    expect(main.imports).toEqual([
      { local: "onTap", imported: "onTap", specifier: "./actions.tsx" },
    ]);
  });

  test("genuinely unresolved project JSX attribute Ident carries a declare-or-import repair", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: "const root = <Button onTap={missing} />;\n",
      },
      {
        path: "app/other.tsx",
        source: "export function other() {\n  return 1;\n}\n",
      },
    ];
    let caught: unknown;
    try {
      await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NormalizeError);
    const err = caught as NormalizeError;
    expect(err.code).toBe("KST_UNRESOLVED_IDENTIFIER");
    expect(err.fault).toBe("user");
    expect(err.detail).toMatch(/unresolved element attribute identifier missing/);
    expect(withoutCandidateSite(err.repair)).toEqual({
      id: "declare-element-reference",
      params: { name: "missing" },
    });
  });

  test("a retired component-method predicate cannot resurrect an opaque ref capture", async () => {
    const files = [
      {
        path: "app/main.tsx",
        source: [
          "const inputRef = ref();",
          "const root = (",
          "  <Stack>",
          '    <Button id="focus" onTap={() => Input.focus(inputRef)} />',
          "  </Stack>",
          ");",
          "",
        ].join("\n"),
      },
    ];

    await expect(
      normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IDENTIFIER" });
    // Client code defers no capability namespace (#1243): a seam naming `Input` admits nothing.
    await expect(
      normalizeProjectModules(files, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        isDeferredCapabilityNamespace: (name) => name === "Input",
      }),
    ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IDENTIFIER" });
  });

  test("single-file normalizeSource gives unresolved JSX attrs a declare-or-import repair", async () => {
    let caught: unknown;
    try {
      await normalizeSource("const root = <Stack target={missing} />;", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NormalizeError);
    expect(caught).toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
      repair: {
        id: "declare-element-reference",
        params: { name: "missing" },
      },
    });
  });
});

// ─── Re-review Important: public APIs cannot defer/bypass KST_UNRESOLVED_IDENTIFIER ─────────────
//
// Project-only attr-ref deferral must live behind an internal seam. Public
// parseModuleToProto / parseToProto / normalizeSource stay strict KST_UNRESOLVED_IDENTIFIER even
// if a caller smuggles the old flag. Package index must not export the helper.

const UNRESOLVED_ATTR_SRC = "const root = <Stack target={missing} />;";

describe("public normalize APIs — no project deferral bypass", () => {
  test("parseModuleToProto stays strict KST_UNRESOLVED_IDENTIFIER even if defer flag is smuggled", () => {
    let caught: unknown;
    try {
      parseModuleToProto(UNRESOLVED_ATTR_SRC, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...({
          // Smuggle retired public option — must not open a bypass.
          deferUnresolvedElementAttrRefs: true,
        } as object),
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NormalizeError);
    expect((caught as NormalizeError).code).toBe("KST_UNRESOLVED_IDENTIFIER");
    expect((caught as NormalizeError).detail).toMatch(
      /unresolved element attribute identifier missing/,
    );
  });

  test("parseToProto stays strict KST_UNRESOLVED_IDENTIFIER even if defer flag is smuggled", () => {
    let caught: unknown;
    try {
      parseToProto(UNRESOLVED_ATTR_SRC, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...({
          deferUnresolvedElementAttrRefs: true,
        } as object),
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NormalizeError);
    expect((caught as NormalizeError).code).toBe("KST_UNRESOLVED_IDENTIFIER");
  });

  test("normalizeSource stays strict KST_UNRESOLVED_IDENTIFIER even if defer flag is smuggled", async () => {
    let caught: unknown;
    try {
      await normalizeSource(UNRESOLVED_ATTR_SRC, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...({
          deferUnresolvedElementAttrRefs: true,
        } as object),
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NormalizeError);
    expect((caught as NormalizeError).code).toBe("KST_UNRESOLVED_IDENTIFIER");
  });

  test("project deferral helper is not exported from package index", async () => {
    const pkg = await import("../src/index");
    expect(pkg).not.toHaveProperty("parseModuleToProtoForProject");
    expect(
      Object.keys(pkg).filter(
        (key) => /defer/i.test(key) || key === "parseModuleToProtoForProject",
      ),
    ).toEqual([]);
  });
});

// ─── printProject + canonical import blocks + fixpoint ───────────

function fileText(printed: ReadonlyArray<{ path: string; text: string }>, path: string): string {
  const hit = printed.find((f) => f.path === path);
  expect(hit, `missing printed path ${path}`).toBeDefined();
  return hit!.text;
}

describe("printProject — canonical import blocks", () => {
  test("autofix fixture prints the missing relative import (not echoed source)", async () => {
    const files = loadFixture("project-autofix", ["app/helpers.tsx", "app/main.tsx"]);
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      autoRepair: true,
    });
    expect(project.autofixCount).toBe(1);
    expect(
      project.files
        .find((file) => file.path === "app/main.tsx")!
        .nf.children.filter((node) => node.kind === "ImportDecl")
        .map((node) => node.atoms),
    ).toEqual([["project", "app/helpers.tsx", "value", "labelOf", "labelOf"]]);

    const printed = printProject(project);
    expect(printed.map((f) => f.path)).toEqual(["app/helpers.tsx", "app/main.tsx"]);

    const main = fileText(printed, "app/main.tsx");
    // Canonical one-per-specifier form; source never authored this import.
    expect(main.startsWith('import { labelOf } from "./helpers";\n')).toBe(true);
    expect(main).toContain("function show");
    expect(main.match(/^import /gmu)).toHaveLength(1);
    // The authored comment is retained above its statement.
    expect(main).toContain('\n// Deliberately missing: import { labelOf } from "./helpers";\n');

    const helpers = fileText(printed, "app/helpers.tsx");
    expect(helpers.startsWith("export function labelOf")).toBe(true);
    expect(helpers).not.toMatch(/^import /m);
  });

  test("messy multi-import input prints one statement per authored import, bindings grouped", async () => {
    const files: ProjectSource = [
      {
        path: "app/a.tsx",
        source: "export function alpha() { return 1; }\nexport function zeta() { return 2; }\n",
      },
      {
        path: "app/b.tsx",
        source: "export function beta() { return 3; }\nexport function gamma() { return 4; }\n",
      },
      {
        path: "app/main.tsx",
        source: [
          // Messy: reverse order, split same specifier, non-canonical path spelling.
          'import { zeta } from "./a";',
          'import { gamma, beta as b } from "././b";',
          'import { alpha } from "./a";',
          "function use() { return alpha() + zeta() + b() + gamma(); }",
          "",
        ].join("\n"),
      },
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(project.autofixCount).toBe(0);

    const main = fileText(printProject(project), "app/main.tsx");
    const importBlock = main.split("\n\n")[0]!;
    // Each authored statement keeps its own bindings and recorded position.
    expect(importBlock).toBe(
      [
        'import { zeta } from "./a";',
        'import { beta as b, gamma } from "./b";',
        'import { alpha } from "./a";',
      ].join("\n"),
    );
  });

  test("exported decls print with export prefix; private decls do not", async () => {
    const files: ProjectSource = [
      {
        path: "app/mod.tsx",
        source:
          "export function pub() { return 1; }\nfunction priv() { return 2; }\nexport const k = 3;\n",
      },
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const text = fileText(printProject(project), "app/mod.tsx");
    expect(text).toMatch(/^export function pub\(/m);
    expect(text).toMatch(/^function priv\(/m);
    expect(text).not.toMatch(/^export function priv\(/m);
    expect(text).toMatch(/^export const k = /m);
  });

  test("unused authored project import binding is kept, as a type binding", async () => {
    // Controller counterexample: authored import of `unused` with no reference use.
    const files: ProjectSource = [
      {
        path: "app/a.tsx",
        source: "export function unused() { return 0; }\nexport function used() { return 1; }\n",
      },
      {
        path: "app/main.tsx",
        source: 'import { unused, used } from "./a";\nfunction run() { return used(); }\n',
      },
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(project.autofixCount).toBe(0);
    // Print keeps the authored binding; unread, it is a type binding with no manifest row.
    const mainFile = project.files.find((f) => f.path === "app/main.tsx")!;
    expect(mainFile.imports.map((b) => b.local).sort()).toEqual(["used"]);

    const main = fileText(printProject(project), "app/main.tsx");
    expect(main.startsWith('import { type unused, used } from "./a";\n')).toBe(true);
    expect(main).toContain("function run");
  });

  test("DOM id never shadows an imported binding; fixpoint id-equal + autofix-zero", async () => {
    const files: ProjectSource = [
      {
        path: "app/a.tsx",
        source: "export function target() {\n  return null;\n}\n",
      },
      {
        path: "app/main.tsx",
        source: [
          'import { target } from "./a";',
          "const root = (",
          "  <Stack>",
          '    <Button id="target" />',
          '    <Button id="other" onTap={target} />',
          "  </Stack>",
          ");",
          "",
        ].join("\n"),
      },
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(project.autofixCount).toBe(0);
    // The DOM id is ordinary data, so the imported binding remains the
    // authority for the `onTap` identifier use.
    const mainFile = project.files.find((f) => f.path === "app/main.tsx")!;
    expect(mainFile.imports).toEqual([
      { local: "target", imported: "target", specifier: "./a.tsx" },
    ]);

    const printed = printProject(project);
    const main = fileText(printed, "app/main.tsx");
    expect(main).toMatch(/^import \{ target \} from "\.\/a";/m);
    expect(main).toContain('id="target"');
    expect(main).toContain("onTap={target}");

    // Reparse fixpoint: file-by-file nf.id equality AND autofixCount === 0.
    const again = await normalizeProjectModules(
      printed.map((f) => ({ path: f.path, source: f.text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(again.autofixCount).toBe(0);
    expect(again.files.map((f) => f.path)).toEqual(project.files.map((f) => f.path));
    for (let i = 0; i < project.files.length; i++) {
      expect(again.files[i]!.nf.id, project.files[i]!.path).toBe(project.files[i]!.nf.id);
    }
  });
});

describe("printProject — fixpoint normalizeProjectModules(printProject(p)) ≅ p", () => {
  async function expectFixpoint(files: ProjectSource): Promise<void> {
    // The opt-in repair supplies missing imports once; the printed project must
    // then admit with repair off.
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      autoRepair: true,
    });
    const printed = printProject(project);
    // print surface is `{ path, text }`; normalize input is `{ path, source }`.
    const again = await normalizeProjectModules(
      printed.map((f) => ({ path: f.path, source: f.text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );

    expect(again.autofixCount).toBe(0);
    expect(again.files.map((f) => f.path)).toEqual(project.files.map((f) => f.path));
    for (let i = 0; i < project.files.length; i++) {
      expect(again.files[i]!.nf.id, project.files[i]!.path).toBe(project.files[i]!.nf.id);
    }
  }

  test("project-autofix reaches autofix-zero fixpoint", async () => {
    await expectFixpoint(loadFixture("project-autofix", ["app/helpers.tsx", "app/main.tsx"]));
  });

  test("project-basic reaches file-by-file nf.id fixpoint", async () => {
    await expectFixpoint(
      loadFixture("project-basic", ["app/main.tsx", "app/tasks.tsx", "app/util.tsx"]),
    );
  });

  test("authored + autofixed mix reaches fixpoint", async () => {
    const files: ProjectSource = [
      {
        path: "app/actions.tsx",
        source:
          "export function onTap() {\n  return null;\n}\nexport function labelOf(t: string) {\n  return t;\n}\n",
      },
      {
        path: "app/main.tsx",
        // authored import for onTap; labelOf free → autofix
        source:
          'import { onTap } from "./actions";\nfunction show(t: string) {\n  return labelOf(t);\n}\nconst root = <Stack><Button id="x" onTap={onTap} /></Stack>;\n',
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      autoRepair: true,
    });
    expect(project.autofixCount).toBe(1);
    await expectFixpoint(files);
  });

  test("private-only file gains export {} marker; fixpoint + no redundant marker on exports", async () => {
    // Sol fix5 Important 1: private-only prints as external module via derived export {};
    // marker is print dressing — reparse erases it (autofixCount 0, nf.id retained).
    const files: ProjectSource = [
      {
        path: "app/priv.tsx",
        source: "function helper() {\n  return 0;\n}\n",
      },
      {
        path: "app/pub.tsx",
        source: "export function published() {\n  return 1;\n}\n",
      },
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printProject(project);
    const priv = fileText(printed, "app/priv.tsx");
    const pub = fileText(printed, "app/pub.tsx");
    expect(priv).toMatch(/export\s*\{\s*\}\s*;?\s*$/m);
    expect(pub).toMatch(/^export function published\b/m);
    expect(pub).not.toMatch(/export\s*\{\s*\}/);
    await expectFixpoint(files);
  });
});

/**
 * Project identity.
 * Session head = projectIdOf(p): domain-separated BLAKE3 over ordered (path, nf.id).
 */
describe("projectIdOf — project identity", () => {
  const basicPaths = ["app/main.tsx", "app/tasks.tsx", "app/util.tsx"] as const;

  test("stable under file-order permutation of the input (canonical order wins)", async () => {
    const ordered = loadFixture("project-basic", [...basicPaths]);
    const permuted: ProjectSource = [ordered[2]!, ordered[0]!, ordered[1]!];
    expect(permuted.map((f) => f.path)).not.toEqual(ordered.map((f) => f.path));

    const a = await projectIdOf(
      await normalizeProjectModules(ordered, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    );
    const b = await projectIdOf(
      await normalizeProjectModules(permuted, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    );
    expect(a).toBe(b);
    expect(a.startsWith("prj_")).toBe(true);
  });

  test("changes on any declaration edit", async () => {
    const base = loadFixture("project-basic", [...basicPaths]);
    // Body edit (not a comment) so file NF id and project root both move.
    const edited: ProjectSource = base.map((f) =>
      f.path === "app/tasks.tsx"
        ? {
            path: f.path,
            source: f.source.replace(
              'return find({ collection: "task" });',
              'return find({ collection: "task", select: { title: true } });',
            ),
          }
        : f,
    );
    const before = await projectIdOf(
      await normalizeProjectModules(base, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    );
    const after = await projectIdOf(
      await normalizeProjectModules(edited, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    );
    expect(after).not.toBe(before);
  });

  test("changes when a declaration moves files", async () => {
    // Same global declaration multiset + bodies before/after; only file membership of
    // utilLabel changes (keepAlive stays in util.tsx on both sides).
    const utilLabel = "export function utilLabel(title: string) {\n  return title;\n}\n";
    const keepAlive = "export function keepAlive() {\n  return 1;\n}\n";
    const listTasks = "export function listTasks() {\n  return 0;\n}\n";
    const before: ProjectSource = [
      {
        path: "app/main.tsx",
        source: 'function root() {\n  return utilLabel("x");\n}\n',
      },
      {
        path: "app/tasks.tsx",
        source: listTasks,
      },
      {
        path: "app/util.tsx",
        source: utilLabel + keepAlive,
      },
    ];
    const after: ProjectSource = [
      {
        path: "app/main.tsx",
        source: 'function root() {\n  return utilLabel("x");\n}\n',
      },
      {
        path: "app/tasks.tsx",
        source: listTasks + utilLabel,
      },
      {
        path: "app/util.tsx",
        source: keepAlive,
      },
    ];
    const idBefore = await projectIdOf(
      await normalizeProjectModules(before, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        autoRepair: true,
      }),
    );
    const idAfter = await projectIdOf(
      await normalizeProjectModules(after, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        autoRepair: true,
      }),
    );
    expect(idAfter).not.toBe(idBefore);
  });

  test("changes on a path rename", async () => {
    const base: ProjectSource = [
      {
        path: "app/main.tsx",
        source: "function root() {\n  return helper();\n}\n",
      },
      {
        path: "app/helper.tsx",
        source: "export function helper() {\n  return 1;\n}\n",
      },
    ];
    const renamed: ProjectSource = [
      {
        path: "app/main.tsx",
        source: "function root() {\n  return helper();\n}\n",
      },
      {
        path: "app/helpers.tsx",
        source: "export function helper() {\n  return 1;\n}\n",
      },
    ];
    const idBefore = await projectIdOf(
      await normalizeProjectModules(base, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        autoRepair: true,
      }),
    );
    const idAfter = await projectIdOf(
      await normalizeProjectModules(renamed, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        autoRepair: true,
      }),
    );
    expect(idAfter).not.toBe(idBefore);
  });

  test("stable under binding order and path spelling; statement grouping is authored identity", async () => {
    // Import statements are NF nodes: binding order within a statement and path
    // spelling are canonical, while splitting one statement into two is an authored change.
    const moduleA =
      "export function alpha() {\n  return 1;\n}\nexport function beta() {\n  return 2;\n}\n";
    const body = "function run() {\n  return alpha() + beta();\n}\n";

    // Authored vs autofix-only (primary identity pin).
    const withAuthored: ProjectSource = [
      { path: "app/a.tsx", source: moduleA },
      {
        path: "app/main.tsx",
        source: 'import { beta, alpha } from "./a";\n' + body,
      },
    ];
    const withAutofixOnly: ProjectSource = [
      { path: "app/a.tsx", source: moduleA },
      { path: "app/main.tsx", source: body },
    ];

    // (1) single statement, reordered bindings; (2) split statements + redundant ././ path;
    // (3) one statement with a redundant ././ path.
    const spellingReordered: ProjectSource = [
      { path: "app/a.tsx", source: moduleA },
      {
        path: "app/main.tsx",
        source: 'import { beta, alpha } from "./a";\n' + body,
      },
    ];
    const spellingSplitRedundant: ProjectSource = [
      { path: "app/a.tsx", source: moduleA },
      {
        path: "app/main.tsx",
        source: 'import { alpha } from "././a";\nimport { beta } from "./a";\n' + body,
      },
    ];

    const idAuthored = await projectIdOf(
      await normalizeProjectModules(withAuthored, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        autoRepair: true,
      }),
    );
    const idAutofix = await projectIdOf(
      await normalizeProjectModules(withAutofixOnly, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        autoRepair: true,
      }),
    );
    expect(idAutofix).toBe(idAuthored);

    const idReordered = await projectIdOf(
      await normalizeProjectModules(spellingReordered, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        autoRepair: true,
      }),
    );
    const idSplit = await projectIdOf(
      await normalizeProjectModules(spellingSplitRedundant, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        autoRepair: true,
      }),
    );
    expect(idReordered).toBe(idAuthored);
    expect(idSplit).not.toBe(idAuthored);
    const idRedundantPath = await projectIdOf(
      await normalizeProjectModules(
        [
          { path: "app/a.tsx", source: moduleA },
          { path: "app/main.tsx", source: 'import { alpha, beta } from "././a";\n' + body },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS, autoRepair: true },
      ),
    );
    expect(idRedundantPath).toBe(idAuthored);
  });

  test("prj_ domain is distinct from every nf.id (identity-breaking pin)", async () => {
    const project = await normalizeProjectModules(loadFixture("project-basic", [...basicPaths]), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const projectId = await projectIdOf(project);
    expect(projectId.startsWith("prj_")).toBe(true);
    expect(projectId.startsWith("b3:")).toBe(false);

    const collectIds = (
      n: { id: string; children: readonly { id: string; children: readonly unknown[] }[] },
      acc: string[] = [],
    ): string[] => {
      acc.push(n.id);
      for (const c of n.children) collectIds(c as typeof n, acc);
      return acc;
    };
    for (const file of project.files) {
      expect(projectId).not.toBe(file.nf.id);
      for (const id of collectIds(file.nf)) {
        expect(projectId).not.toBe(id);
        expect(id.startsWith("b3:")).toBe(true);
      }
    }

    // Single-file project: continuity is identity-breaking — projectId ≠ module.nf.id.
    const single = await normalizeProjectModules(
      [{ path: "app/main.tsx", source: "function root() {\n  return 1;\n}\n" }],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const singleProjectId = await projectIdOf(single);
    expect(singleProjectId).not.toBe(single.files[0]!.nf.id);
    expect(singleProjectId.startsWith("prj_")).toBe(true);
  });
});

// ─── NF app-state decls join module scope + export map ───────
//
// Ordinary Solid primitive VarDecl/Call bindings participate in module-scope
// free-ref selection (no silent cross-file rebind) and their module's exports
// (KST_UNRESOLVED_IMPORT import resolution).

describe("NF ordinary Solid primitive decls — module scope + exports", () => {
  test("solid-js createSignal imports require the vehicle specifier seam", async () => {
    const unused = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: 'import { createSignal } from "solid-js";\nconst root = <Text>unused</Text>;\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(unused).toBeInstanceOf(NormalizeError);
    expect((unused as NormalizeError).code).toBe("KST_UNRESOLVED_IMPORT");
    expect((unused as NormalizeError).repair?.id).toBe("fix-import");
  });

  test("canonical createSignal project print emits one import and reparses congruently", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source:
            'import { createSignal } from "solid-js";\nconst [count, setCount] = createSignal(0);\nconst root = <Text>{count()}</Text>;\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    );
    const printed = printProject(project)[0]!.text;
    expect(printed.match(/import \{ createSignal \} from "solid-js";/g)).toHaveLength(1);
    const reparsed = await normalizeProjectModules([{ path: "app/main.tsx", source: printed }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    });
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
  });

  test("same-file computed reference to a local signal is not rewritten to a foreign import", async () => {
    // `shared` is a private local signal in main; another file also exports
    // `shared`. The computed body's `shared()` must bind to the local decl —
    // never synthesize an import from other.tsx (silent-wrong rebind guard).
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import { createSignal } from "solid-js";\nconst [shared, setShared] = createSignal("");\nexport const derived = createMemo(() => shared());',
      },
      // Foreign export is a plain VarDecl (always in the export map) so the only
      // thing that can prevent a rewrite is main's local module scope.
      { path: "app/other.tsx", source: 'export const shared = "hi";' },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      autoRepair: true,
      admitsVehicleSpecifier: () => true,
    });
    expect(project.autofixCount).toBe(1);
    const mainText = printProject(project).find((f) => f.path === "app/main.tsx")!.text;
    expect(mainText).not.toContain('from "./other"');
  });

  test("same-file action reference to a local signal is not free", async () => {
    // action body references a sibling signal; no other file involved.
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          'import { createSignal } from "solid-js";\nconst [count, setCount] = createSignal(0);\nexport function bump() { count(); }',
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    });
    expect(project.autofixCount).toBe(0);
  });

  test("cross-file named import of an exported signal resolves (no KST_UNRESOLVED_IMPORT)", async () => {
    const files: ProjectSource = [
      {
        path: "app/dep.tsx",
        source:
          'import { createSignal } from "solid-js";\nexport const [count, setCount] = createSignal(0);',
      },
      {
        path: "app/main.tsx",
        source:
          'import { createMemo } from "solid-js";\nimport { count } from "./dep";\nexport const doubled = createMemo(() => count() * 2);',
      },
    ];
    await expect(
      normalizeProjectModules(files, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
      }),
    ).resolves.toBeDefined();
  });

  test("cross-file same-name signal + computed autofix-synthesizes the import", async () => {
    // Positive control: a genuine free reference to a foreign exported signal
    // (no shadowing local) is resolved through the export map like any decl.
    const files: ProjectSource = [
      {
        path: "app/dep.tsx",
        source:
          'import { createSignal } from "solid-js";\nexport const [count, setCount] = createSignal(0);',
      },
      {
        path: "app/main.tsx",
        source: "export const doubled = createMemo(() => count() * 2);",
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      autoRepair: true,
      admitsVehicleSpecifier: () => true,
    });
    expect(project.autofixCount).toBe(2);
    const mainText = printProject(project).find((f) => f.path === "app/main.tsx")!.text;
    expect(mainText).toContain('from "./dep"');
  });

  test("two files exporting one signal pair are admitted; the importer binds the file it names", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/a.tsx",
          source:
            'import { createSignal } from "solid-js";\nexport const [flag, setFlag] = createSignal(false);',
        },
        {
          path: "app/b.tsx",
          source:
            'import { createSignal } from "solid-js";\nexport const [flag, setFlag] = createSignal(true);',
        },
        {
          path: "app/main.tsx",
          source: 'import { flag } from "./b";\nexport function read() { return flag(); }\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    );
    expect(exportedBy(project, "app/a.tsx")).toEqual(["flag", "setFlag"]);
    expect(exportedBy(project, "app/b.tsx")).toEqual(["flag", "setFlag"]);
    expect(project.files.find((file) => file.path === "app/main.tsx")!.imports).toEqual([
      { local: "flag", imported: "flag", specifier: "./b.tsx" },
    ]);
  });

  test("private (non-exported) signal decl does not enter the export map", async () => {
    // dep exports `pub` but keeps `secret` private; importing `secret` must
    // fail KST_UNRESOLVED_IMPORT — the private createSignal VarDecl is not an exported binding.
    await expectProjectReject(
      [
        {
          path: "app/dep.tsx",
          source:
            'import { createSignal } from "solid-js";\nconst [secret, setSecret] = createSignal("");\nexport const [pub, setPub] = createSignal(1);',
        },
        {
          path: "app/main.tsx",
          source: 'import { secret } from "./dep";\nexport const use = createMemo(() => secret());',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...{ admitsVehicleSpecifier: () => true } },
    );
  });
});

// ─── ComponentDecl joins module scope + export map ────────────
//
// ComponentDecl carries its name as atom[0] with an `exported` flag (same shape
// as FuncDecl / app-state decls). It must participate in the project export map
// (KST_UNRESOLVED_IMPORT import resolution) and module-scope free-ref selection — same species
// as the app-state fix above; a component is not app-state, but hybrid identity
// admits no parallel namespace.

describe("NF ComponentDecl — module scope + export map", () => {
  const CARD = "export function Card(props: { label: string }) {\n  return <Text>x</Text>;\n}\n";
  const PRIVATE_CARD = "function Card(props: { label: string }) {\n  return <Text>x</Text>;\n}\n";

  test("exported component enters the export map (cross-file named import resolves)", async () => {
    const files: ProjectSource = [
      { path: "app/dep.tsx", source: CARD },
      {
        path: "app/main.tsx",
        source:
          'import { Card } from "./dep";\nexport function Page(props: { label: string }) {\n  return <Text>y</Text>;\n}\n',
      },
    ];
    await expect(
      normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toBeDefined();
  });

  test("non-exported component does not enter the export map (import throws KST_UNRESOLVED_IMPORT)", async () => {
    await expectProjectReject(
      [
        {
          path: "app/dep.tsx",
          source:
            PRIVATE_CARD +
            "export function Pub(props: { label: string }) {\n  return <Text>p</Text>;\n}\n",
        },
        {
          path: "app/main.tsx",
          source:
            'import { Card } from "./dep";\nexport function Page(props: { label: string }) {\n  return <Text>y</Text>;\n}\n',
        },
      ],
      "KST_UNRESOLVED_IMPORT",
      "fix-import",
    );
  });

  test("same-file Ident reference to a component name is not free", () => {
    // Private ComponentDecl + a value use of its name. Without module-scope
    // membership, `Card` would be free (and could autofix-import a foreign export).
    const { proto } = parseModuleToProto(PRIVATE_CARD + "export const holder = Card;\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const free = collectFreeReferences(proto);
    expect(free).not.toContain("Card");
  });

  test("same-file component name is not rewritten to a foreign import", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: PRIVATE_CARD + "export const holder = Card;\n",
      },
      { path: "app/other.tsx", source: CARD },
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(project.autofixCount).toBe(0);
    const mainText = printProject(project).find((f) => f.path === "app/main.tsx")!.text;
    expect(mainText).not.toContain('from "./other"');
  });

  // File-scope-first component resolution: a local ComponentDecl is
  // the definition for same-file `<Card>`, not a KST_GENERATED_NAME_COLLISION "snapshot tag shadow".
  // Export-map membership of ComponentDecl must not broaden the collision surface.
  test("local private ComponentDecl used as same-file JSX tag normalizes (no KST_GENERATED_NAME_COLLISION)", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          PRIVATE_CARD +
          'export function Page(props: { label: string }) {\n  return <Card label="hi" />;\n}\n',
      },
    ];
    await expect(
      normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toBeDefined();
  });

  test("local exported ComponentDecl used as same-file JSX tag normalizes (no KST_GENERATED_NAME_COLLISION)", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source:
          CARD +
          'export function Page(props: { label: string }) {\n  return <Card label="hi" />;\n}\n',
      },
    ];
    await expect(
      normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toBeDefined();
  });

  test.each(["const Card = 1;", "export const Card = 1;"])(
    "VarDecl `%s` sharing a snapshot tag name still fires KST_GENERATED_NAME_COLLISION",
    async (declaration) => {
      // Neighboring closed case: ordinary value binding, private or exported, still
      // shadows ambient declare const <Tag> — collision surface must not fail open.
      let caught: unknown;
      try {
        await normalizeProjectModules(
          [
            {
              path: "app/main.tsx",
              source: `${declaration}\nexport function Page(props: { label: string }) {\n  return <Card label="hi" />;\n}\n`,
            },
          ],
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        );
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(NormalizeError);
      const err = caught as NormalizeError;
      expect(err.code).toBe("KST_GENERATED_NAME_COLLISION");
      expect(err.fault).toBe("user");
      expect(withoutCandidateSite(err.repair)).toEqual({
        id: "rename-declaration",
        params: { name: "Card" },
      });
    },
  );

  test("array-pattern VarDecl sharing a snapshot tag name still fires KST_GENERATED_NAME_COLLISION", async () => {
    let caught: unknown;
    try {
      await normalizeProjectModules(
        [
          {
            path: "app/main.tsx",
            source:
              'const [Card] = [1];\nexport function Page(props: { label: string }) {\n  return <Card label="hi" />;\n}\n',
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NormalizeError);
    const err = caught as NormalizeError;
    expect(err.code).toBe("KST_GENERATED_NAME_COLLISION");
    expect(err.fault).toBe("user");
    expect(withoutCandidateSite(err.repair)).toEqual({
      id: "rename-declaration",
      params: { name: "Card" },
    });
  });

  test("app-state decl sharing a snapshot tag name still fires KST_GENERATED_NAME_COLLISION", async () => {
    // Neighboring closed case: a capitalized createSignal VarDecl binder remains
    // on the collision surface. Capitalized non-component FuncDecl is not a
    // useful probe — it fails KST_COMPONENT_DECLARATION_FORM_INVALID (component body grammar) at parse.
    let caught: unknown;
    try {
      await normalizeProjectModules(
        [
          {
            path: "app/main.tsx",
            source:
              'import { createSignal } from "solid-js";\nconst [Card, setCard] = createSignal(0);\nexport function Page(props: { label: string }) {\n  return <Card />;\n}\n',
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NormalizeError);
    const err = caught as NormalizeError;
    expect(err.code).toBe("KST_GENERATED_NAME_COLLISION");
    expect(err.fault).toBe("user");
    expect(withoutCandidateSite(err.repair)).toEqual({
      id: "rename-declaration",
      params: { name: "Card" },
    });
  });

  // A Solid 2 context is its own provider component: `<ThemeContext value>` in
  // the file that creates it resolves to that declaration, not a snapshot tag.
  const contextProvider = (declaration: string, imports = "createContext, useContext") =>
    `import { ${imports} } from "solid-js";\n${declaration}\n` +
    "export function App(props: {}) {\n" +
    '  return <ThemeContext value="dark"><span>{useContext(ThemeContext)}</span></ThemeContext>;\n' +
    "}\n";
  const solidVehicle = { admitsVehicleSpecifier: () => true };

  test.each([
    ["createContext", 'const ThemeContext = createContext("light");', undefined],
    [
      "an aliased createContext",
      'const ThemeContext = mk<string>("light");',
      "createContext as mk, useContext",
    ],
  ])(
    "a module const from %s used as its own provider normalizes and round-trips",
    async (_l, declaration, imports) => {
      const project = await normalizeProjectModules(
        [{ path: "app/main.tsx", source: contextProvider(declaration, imports) }],
        { catalogRecords: EMPTY_CATALOG_RECORDS, ...solidVehicle },
      );
      const nf = project.files[0]!.nf;
      expect(decode(encode(nf))).toEqual(nf);
      const printed = printProject(project);
      const again = await normalizeProjectModules(
        printed.map((file) => ({ path: file.path, source: file.text })),
        { catalogRecords: EMPTY_CATALOG_RECORDS, ...solidVehicle },
      );
      expect(again.files[0]!.nf.id).toBe(nf.id);
      expect(printProject(again)[0]!.text).toBe(printed[0]!.text);
    },
  );

  test.each([
    ["a module let", 'let ThemeContext = createContext("light");', undefined],
    [
      "a local createContext",
      'function createContext(v: string) { return v; }\nconst ThemeContext = createContext("light");',
      "useContext",
    ],
  ])(
    "%s used as a JSX head still fires KST_GENERATED_NAME_COLLISION",
    async (_l, declaration, imports) => {
      const err = await normalizeProjectModules(
        [{ path: "app/main.tsx", source: contextProvider(declaration, imports) }],
        { catalogRecords: EMPTY_CATALOG_RECORDS, ...solidVehicle },
      ).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(NormalizeError);
      expect((err as NormalizeError).code).toBe("KST_GENERATED_NAME_COLLISION");
      expect(withoutCandidateSite((err as NormalizeError).repair)).toEqual({
        id: "rename-declaration",
        params: { name: "ThemeContext" },
      });
    },
  );

  // `lazy` and `dynamic` return a component, so the const is the definition of its own tag.
  const factoryComponent = (imports: string, declaration: string) => [
    { path: "app/heavy.tsx", source: "export function Heavy(props: {}) {\n  return <b />;\n}\n" },
    {
      path: "app/main.tsx",
      source:
        `${imports}\n${declaration}\n` +
        "export function App(props: {}) {\n  return <Shown />;\n}\n",
    },
  ];

  test.each([
    [
      "lazy",
      'import { lazy } from "solid-js";',
      'const Shown = lazy(() => import("./heavy"), { export: "Heavy" });',
    ],
    [
      "dynamic",
      'import { dynamic } from "@solidjs/web";\nimport { Heavy } from "./heavy";',
      "const Shown = dynamic(() => Heavy);",
    ],
  ])(
    "a module const from %s used as a JSX head normalizes and round-trips",
    async (_l, imports, declaration) => {
      const project = await normalizeProjectModules(factoryComponent(imports, declaration), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...solidVehicle,
      });
      const printed = printProject(project);
      const again = await normalizeProjectModules(
        printed.map((file) => ({ path: file.path, source: file.text })),
        { catalogRecords: EMPTY_CATALOG_RECORDS, ...solidVehicle },
      );
      expect(again.files.map((file) => file.nf.id)).toEqual(
        project.files.map((file) => file.nf.id),
      );
    },
  );

  test("a local function named lazy used as a JSX head still fires KST_GENERATED_NAME_COLLISION", async () => {
    const err = await normalizeProjectModules(
      factoryComponent(
        "function lazy(load: () => unknown) { return load; }",
        'const Shown = lazy(() => import("./heavy"));',
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...solidVehicle },
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(NormalizeError);
    expect((err as NormalizeError).code).toBe("KST_GENERATED_NAME_COLLISION");
    expect(withoutCandidateSite((err as NormalizeError).repair)).toEqual({
      id: "rename-declaration",
      params: { name: "Shown" },
    });
  });

  test("generic compiled-data props print/reparse across a parent and child", async () => {
    const files: ProjectSource = [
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
    ];
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printProject(project);
    expect(printed.find((file) => file.path === "app/list.tsx")!.text).toContain(
      "AsyncIterable<{ id: string; nested: { title: string } }[]>",
    );
    expect(printed.find((file) => file.path === "app/main.tsx")!.text).toContain(
      "rows={props.rows}",
    );
    const reparsed = await normalizeProjectModules(
      printed.map((file) => ({ path: file.path, source: file.text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(reparsed.files.map((file) => file.nf.id)).toEqual(
      project.files.map((file) => file.nf.id),
    );
  });
});

describe("generated authoring profile d.ts", () => {
  test("omits Solid primitive ambients and the requires row-source heads", async () => {
    const dts = profileDts();
    expect(dts).not.toMatch(/declare function createSignal\b/);
    expect(dts).not.toMatch(/declare function createMemo\b/);
    expect(dts).not.toMatch(/declare function effect\b/);
    expect(dts).not.toMatch(/declare function onCleanup\b/);
    expect(dts).not.toContain('typeof import("solid-js").createSignal');
    expect(dts).not.toMatch(/declare const subject\b/);
    expect(dts).not.toMatch(/declare function given\b/);
    // An unbound `subject` / `given` is an unresolved name, never an ambient value.
    const diagnostics = typecheckProfileDts(
      [
        {
          path: "app/rows.ts",
          text: "declare const tasks: unknown;\ndeclare function canMove(row: { readonly id: string }): boolean;\nconst a: boolean = canMove(subject);\nconst b: boolean = canMove(given(tasks, 'task-1'));\nvoid a; void b;\n",
        },
      ],
      dts,
    );
    expect(
      diagnostics.map((diagnostic) => diagnostic.code),
      formatProfileDiags(diagnostics),
    ).toEqual([2304, 2304]);
  }, 30_000);

  test("imported signal remains writable while computed is read-only and cleanup has the right signature", async () => {
    const dts = profileDts();
    const positive = typecheckProfileDts(
      [
        {
          path: "app/signal.ts",
          text: 'import { createSignal } from "solid-js";\nconst [count, setCount] = createSignal(0); const written: number = setCount(1); const updated: number = setCount((previous) => previous + 1); const n: number = count(); void written; void updated; void n;\n',
        },
        {
          path: "app/read.ts",
          text: 'import { createMemo, createSignal } from "solid-js";\nconst [n, setN] = createSignal(1); const doubled = createMemo(() => n() * 2); const v: number = doubled(); void setN; void v;\n',
        },
        {
          path: "app/cleanup.ts",
          text: 'import { createEffect, onCleanup } from "solid-js";\ncreateEffect(() => { onCleanup(() => {}); }, () => {});\n',
        },
      ],
      dts,
    );
    expect(positive, formatProfileDiags(positive)).toHaveLength(0);

    const negative = typecheckProfileDts(
      [
        {
          path: "app/optional-signal.ts",
          text: 'import { createSignal } from "solid-js";\nconst [value, setValue] = createSignal<number>(); const maybe: number | undefined = value(); const wrong: number = value(); const written: number = setValue(1); void maybe; void wrong; void written;\n',
        },
        {
          path: "app/memo.ts",
          text: 'import { createMemo, createSignal } from "solid-js";\nconst [n, setN] = createSignal(1); const doubled = createMemo(() => n() * 2); doubled.set(0); void setN;\n',
        },
        {
          path: "app/bad-cleanup.ts",
          text: 'import { createEffect, onCleanup } from "solid-js";\ncreateEffect(() => { onCleanup(); onCleanup((x: number) => x); }, () => {});\n',
        },
      ],
      dts,
    );
    const diagnosticsFor = (path: string): readonly ts.Diagnostic[] =>
      negative.filter((diagnostic) => diagnostic.file?.fileName.endsWith(path) === true);
    const omittedInit = diagnosticsFor("app/optional-signal.ts");
    expect(omittedInit).toHaveLength(1);
    expect(formatProfileDiags(omittedInit)).toContain(
      "Type 'number | undefined' is not assignable to type 'number'",
    );
    const memoWrite = diagnosticsFor("app/memo.ts");
    expect(formatProfileDiags(memoWrite)).toMatch(/Property 'set' does not exist/);
    const cleanupBad = diagnosticsFor("app/bad-cleanup.ts");
    expect(cleanupBad.length).toBeGreaterThan(0);
    expect(formatProfileDiags(cleanupBad)).toMatch(/Expected 1 arguments|not assignable/);
    expect(negative).toHaveLength(omittedInit.length + memoWrite.length + cleanupBad.length);
  }, 30_000);
});

const CANONICAL_OCCURRENCE_PATH = /^root(?:\.(?:0|[1-9][0-9]*))*$/;

function nodeAtOccurrence(
  root: { readonly children: readonly unknown[] },
  occurrencePath: string,
): { readonly kind: string } {
  if (!CANONICAL_OCCURRENCE_PATH.test(occurrencePath)) {
    throw new Error(`non-canonical occurrence path: ${occurrencePath}`);
  }
  const parts =
    occurrencePath === "root"
      ? []
      : occurrencePath
          .slice("root.".length)
          .split(".")
          .map((part) => Number(part));
  let node: { readonly kind: string; readonly children?: readonly unknown[] } = root as {
    readonly kind: string;
    readonly children?: readonly unknown[];
  };
  for (const index of parts) {
    node = (node.children ?? [])[index] as {
      readonly kind: string;
      readonly children?: readonly unknown[];
    };
  }
  return node;
}

function objectKeySet(value: unknown, keys = new Set<string>()): Set<string> {
  if (value === null || typeof value !== "object") return keys;
  if (Array.isArray(value)) {
    for (const item of value) objectKeySet(item, keys);
    return keys;
  }
  for (const [key, nested] of Object.entries(value)) {
    keys.add(key);
    objectKeySet(nested, keys);
  }
  return keys;
}

describe("source-use provenance sidecar", () => {
  test("maps authored Call and Ident spans to absolute child-index paths", async () => {
    const source = [
      "export function ping() { return add(1); }",
      "export function add(n: number) { return n; }",
      "",
    ].join("\n");
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const rows = sourceUseRowsV1(project.files[0]!) ?? [];
    const call = rows.find((row) => row.role === "call")!;
    const ident = rows.find(
      (row) => row.role === "value" && source.slice(row.start, row.end) === "add",
    )!;
    expect(call.path).toBe("app/main.tsx");
    expect(source.slice(call.start, call.end)).toContain("add(1)");
    expect(call.occurrencePath).toMatch(CANONICAL_OCCURRENCE_PATH);
    expect(ident.occurrencePath).toMatch(CANONICAL_OCCURRENCE_PATH);
    expect(nodeAtOccurrence(project.files[0]!.nf, call.occurrencePath).kind).toBe("Call");
    expect(nodeAtOccurrence(project.files[0]!.nf, ident.occurrencePath).kind).toBe("Ident");
    expect(ident.occurrencePath).toBe(`${call.occurrencePath}.0`);
  });

  test("maps an optional-chain call to its exact ChainCall without changing canonical NF", async () => {
    const source = [
      "export function view() { return read()[0]?.title; }",
      "export function read() { return []; }",
      "",
    ].join("\n");
    const shiftedSource = `// source-only shift\n${source}`;
    const [project, shifted] = await Promise.all([
      normalizeProjectModules([{ path: "app/main.tsx", source }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
      normalizeProjectModules([{ path: "app/main.tsx", source: shiftedSource }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ]);
    const file = project.files[0]!;
    const call = (sourceUseRowsV1(file) ?? []).find(
      (row) => row.role === "call" && source.slice(row.start, row.end) === "read()",
    )!;
    expect(nodeAtOccurrence(file.nf, call.occurrencePath).kind).toBe("ChainCall");
    expect(shifted.files[0]!.nf.id).toBe(file.nf.id);
    expect(sourceUseRowsV1(shifted.files[0]!)).not.toEqual(sourceUseRowsV1(file));
    expect(JSON.stringify(file.nf)).not.toMatch(/sourceUse|occurrencePath/u);

    const printed = printProject(project);
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(reparsed.files[0]!.nf.id).toBe(file.nf.id);
  });

  test("is excluded from project identity, NF merkle ids, node JSON, and wire", async () => {
    const a = [
      "export function ping() { return add(1); }",
      "export function add(n: number) { return n; }",
      "",
    ].join("\n");
    const b = [
      "// leading comment shifts authored spans",
      "export function ping() { return add(1); }",
      "export function add(n: number) { return n; }",
      "",
    ].join("\n");
    const left = await normalizeProjectModules([{ path: "app/main.tsx", source: a }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const right = await normalizeProjectModules([{ path: "app/main.tsx", source: b }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(await projectIdOf(left)).toBe(await projectIdOf(right));
    expect(left.files[0]!.nf.id).toBe(right.files[0]!.nf.id);
    expect(sourceUseRowsV1(left.files[0]!)).not.toEqual(sourceUseRowsV1(right.files[0]!));
    const nfKeys = objectKeySet(left.files[0]!.nf);
    const wireKeys = objectKeySet(encode(left.files[0]!.nf));
    expect(nfKeys.has("sourceUse")).toBe(false);
    expect(nfKeys.has("occurrencePath")).toBe(false);
    expect(nfKeys.has("sourceUseProvenance")).toBe(false);
    expect(wireKeys.has("sourceUse")).toBe(false);
    expect(wireKeys.has("occurrencePath")).toBe(false);
    expect(JSON.stringify(left.files[0]!.nf)).not.toMatch(/sourceUse|occurrencePath/);
    expect(JSON.stringify(encode(left.files[0]!.nf))).not.toMatch(/sourceUse|occurrencePath/);
  });

  test("keeps distinct absolute paths for merkle-identical DAG-shared Calls", async () => {
    const source = [
      "export function twice() { return add(1) + add(1); }",
      "export function add(n: number) { return n; }",
      "",
    ].join("\n");
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const rows = sourceUseRowsV1(project.files[0]!) ?? [];
    const calls = rows.filter((row) => row.role === "call");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.occurrencePath).toMatch(CANONICAL_OCCURRENCE_PATH);
    expect(calls[1]!.occurrencePath).toMatch(CANONICAL_OCCURRENCE_PATH);
    expect(calls[0]!.occurrencePath).not.toBe(calls[1]!.occurrencePath);
    const decoded = decode(encode(project.files[0]!.nf));
    const first = nodeAtOccurrence(decoded, calls[0]!.occurrencePath);
    const second = nodeAtOccurrence(decoded, calls[1]!.occurrencePath);
    expect(first.kind).toBe("Call");
    expect(second.kind).toBe("Call");
    expect(first).toBe(second);
  });
});
