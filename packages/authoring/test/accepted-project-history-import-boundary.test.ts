import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import ts from "@typescript/typescript6";
import { buildSync } from "esbuild";
import { describe, expect, test } from "vitest";

const DAEMON_ROOT = fileURLToPath(new URL("../", import.meta.url));
const HISTORY_ENTRY = join(DAEMON_ROOT, "src", "accepted-project-history", "history.ts");
const SQLITE_STORE_ENTRY = join(DAEMON_ROOT, "src", "accepted-project-history", "sqlite-store.ts");
const READ_ONLY_ENTRY = join(DAEMON_ROOT, "src", "accepted-project-history", "read-only.ts");
const PACKAGES_ROOT = resolve(DAEMON_ROOT, "..");

interface ImportEdge {
  readonly importer: string;
  readonly specifier: string;
  readonly target: string | null;
}

// Each file is parsed once per worker; the graph scans share the parse.
const parsedSources = new Map<string, ts.SourceFile>();
function parsedSource(path: string): ts.SourceFile {
  let source = parsedSources.get(path);
  if (source === undefined) {
    source = ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    parsedSources.set(path, source);
  }
  return source;
}

const specifiersByPath = new Map<string, readonly string[]>();
function moduleSpecifiers(path: string): readonly string[] {
  const cached = specifiersByPath.get(path);
  if (cached !== undefined) return cached;
  const source = parsedSource(path);
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteralLike(node.moduleSpecifier) &&
      importDeclarationHasRuntimeEdge(node)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteralLike(node.moduleSpecifier) &&
      exportDeclarationHasRuntimeEdge(node)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression !== undefined &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      specifiers.push(node.moduleReference.expression.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteralLike(node.arguments[0]!)
    ) {
      specifiers.push(node.arguments[0]!.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const frozen = Object.freeze(specifiers);
  specifiersByPath.set(path, frozen);
  return frozen;
}

function importDeclarationHasRuntimeEdge(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (clause === undefined) return true;
  if (clause.isTypeOnly) return false;
  if (clause.name !== undefined || clause.namedBindings === undefined) return true;
  return (
    ts.isNamespaceImport(clause.namedBindings) ||
    clause.namedBindings.elements.some((element) => !element.isTypeOnly)
  );
}

function exportDeclarationHasRuntimeEdge(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return false;
  return (
    node.exportClause === undefined ||
    ts.isNamespaceExport(node.exportClause) ||
    node.exportClause.elements.some((element) => !element.isTypeOnly)
  );
}

function resolveProductionModule(importer: string, specifier: string): string | null {
  let unresolved: string;
  if (specifier.startsWith(".")) {
    unresolved = resolve(dirname(importer), specifier);
  } else if (specifier.startsWith("@karst/")) {
    const [scope, name, ...subpath] = specifier.split("/");
    const packageRoot = join(PACKAGES_ROOT, name!);
    const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
    expect(manifest.name).toBe(`${scope}/${name}`);
    const key = subpath.length === 0 ? "." : `./${subpath.join("/")}`;
    let entry: unknown = manifest.exports[key];
    while (typeof entry === "object" && entry !== null) {
      const conditions = entry as Record<string, unknown>;
      entry = conditions.node ?? conditions.import ?? conditions.default;
    }
    if (typeof entry !== "string") throw new Error(`Unresolved workspace export: ${specifier}`);
    unresolved = resolve(packageRoot, entry);
  } else {
    return null;
  }
  const candidates =
    extname(unresolved) === ".js"
      ? [`${unresolved.slice(0, -3)}.ts`, `${unresolved.slice(0, -3)}.tsx`, unresolved]
      : [unresolved, `${unresolved}.ts`, `${unresolved}.tsx`, join(unresolved, "index.ts")];
  const target = candidates.find((candidate) => existsSync(candidate));
  if (target === undefined)
    throw new Error(`Unresolved production import: ${importer} -> ${specifier}`);
  return target;
}

const recoveryGraphs = new Map<string, readonly ImportEdge[]>();
function recoveryGraph(entry = HISTORY_ENTRY): readonly ImportEdge[] {
  const cached = recoveryGraphs.get(entry);
  if (cached !== undefined) return cached;
  const pending = [entry];
  const visited = new Set<string>();
  const edges: ImportEdge[] = [];
  while (pending.length > 0) {
    const importer = normalize(pending.pop()!);
    if (visited.has(importer)) continue;
    visited.add(importer);
    for (const specifier of moduleSpecifiers(importer)) {
      const target = resolveProductionModule(importer, specifier);
      edges.push(Object.freeze({ importer, specifier, target }));
      if (target !== null && target.startsWith(`${PACKAGES_ROOT}/`)) pending.push(target);
    }
  }
  const graph = Object.freeze(edges);
  recoveryGraphs.set(entry, graph);
  return graph;
}

const FORBIDDEN_RECOVERY_DEPENDENCIES = Object.freeze([
  {
    name: "operation replay",
    pattern:
      /^src\/(?:ops|op-apply|legacy-authoring-transition-adapter|checkpoint-v5|wal|checkpoint)\.ts$/i,
  },
  {
    name: "authoring protocol",
    pattern: /^src\/(?:project-authoring(?:-wire|-input|-continuation)?|stream)\.ts$/i,
  },
  {
    name: "parser",
    pattern: /^src\/(?:project-derive|analysis-host(?:-v4)?)\.ts$/i,
  },
  {
    name: "normalizer",
    pattern: /^src\/(?:project-derive|rederive-declarations|certified-project-transition)\.ts$/i,
  },
  {
    name: "compiler",
    pattern:
      /^src\/native-compile-provenance\.ts$|(?:^|[/@])(?:typescript|esbuild|tailwindcss|lightningcss|postcss)(?:[/.-]|$)/i,
  },
  {
    name: "current workspace",
    pattern:
      /^src\/(?:project-workspace|workspace-binding(?:-v4)?|workspace-observation|portable-workspace-snapshotter)\.ts$/i,
  },
  {
    name: "current catalog",
    pattern: /^src\/solid-catalog-surface\.ts$|^@karst\/catalog(?:\/|$)/i,
  },
  {
    name: "installed-package discovery",
    pattern:
      /^src\/(?:session-with-ecosystem|client-revision-with-ecosystem|foreign-imports)\.ts$/i,
  },
] as const);

describe("accepted project history recovery import boundary", () => {
  test("the recovery graph follows workspace package exports to codec leaves", () => {
    const graph = recoveryGraph(READ_ONLY_ENTRY);
    for (const path of [
      "nf-transform/src/final-normalized-project-codecs.ts",
      "nf-transform/src/style-dependency.ts",
      "nf-core/src/retained-module.ts",
      "style-engine/src/final-style-codecs.ts",
      "style-engine/src/stylesheet-identity.ts",
      // The asset MIME check: a loaded `asset` object's bytes are sniffed here. The style
      // artifact names assets by content id and carries no bytes to sniff.
      "nf-transform/src/project-asset-roster.ts",
    ]) {
      expect(graph.some((edge) => edge.target === join(PACKAGES_ROOT, path))).toBe(true);
    }
    // A package barrel is a runtime import, even when its consumer selects one helper.
    const compilerGraph = recoveryGraph(join(PACKAGES_ROOT, "nf-transform", "src", "index.ts"));
    expect(compilerGraph.some((edge) => edge.specifier === "@typescript/typescript6")).toBe(true);
  });

  test("fresh recovery runs while the authoring toolchain is unavailable", () => {
    const recoveryScript = `
      const { createAcceptedProjectHistory } = await import(${JSON.stringify(HISTORY_ENTRY)});
      const { SqliteAcceptedHistoryStore } = await import(${JSON.stringify(SQLITE_STORE_ENTRY)});
      const { mkdtempSync, rmSync } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      await import(${JSON.stringify(READ_ONLY_ENTRY)});
      const root = mkdtempSync(join(tmpdir(), "karst-no-tool-recovery-"));
      const history = createAcceptedProjectHistory({store: SqliteAcceptedHistoryStore.create(
        join(root, "history"), {sessionId: "isolation", walEpoch: "epoch", mode: "offline"})});
      const recovered = await history.recover();
      if (recovered.kind === "held" || recovered.accepted !== null) throw new Error("empty recovery failed");
      history.close();
      rmSync(root, {recursive: true, force: true});
      const { assignContentIds } = await import("@karst/nf-core");
      const { canonicalDigestBytes, hashCanonical, hashCanonicalId } = await import("@karst/crypto");
      const { encodeRetainedNfModule, decodeRetainedNfModule } = await import("@karst/nf-core/retained-module");
      const module = assignContentIds({kind: "Module", atoms: [], children: []},
        (bytes) => canonicalDigestBytes(hashCanonical(bytes)));
      if (decodeRetainedNfModule(encodeRetainedNfModule(module), module.id).id !== module.id)
        throw new Error("retained module recovery failed");
      const { encodeRetainedStylesheet, decodeRetainedStylesheet } = await import("@karst/style-engine/stylesheet-identity");
      const stylesheet = encodeRetainedStylesheet({canonicalCss: ".a{color:red}", imports: []});
      if (decodeRetainedStylesheet(stylesheet, hashCanonicalId("b3:", stylesheet)).canonicalCss !== ".a{color:red}")
        throw new Error("retained stylesheet recovery failed");
      process.stdout.write("recovered");
    `;
    const root = mkdtempSync(join(tmpdir(), "karst-history-recovery-"));
    try {
      const bundle = join(root, "recovery.mjs");
      const built = buildSync({
        stdin: {
          contents: recoveryScript,
          loader: "ts",
          resolveDir: DAEMON_ROOT,
          sourcefile: "recovery-entry.ts",
        },
        bundle: true,
        external: [
          "@typescript/typescript6",
          "esbuild",
          "tailwindcss",
          "lightningcss",
          "postcss",
          "@tailwindcss/*",
        ],
        format: "esm",
        metafile: true,
        outfile: bundle,
        platform: "node",
        target: "node24",
        treeShaking: false,
      });
      const forbidden =
        /(?:^|[/@])(?:typescript|esbuild|tailwindcss|lightningcss|postcss)(?:[/.-]|$)/i;
      const escaped = Object.values(built.metafile.outputs).flatMap((output) =>
        output.imports.filter((entry) => forbidden.test(entry.path)).map((entry) => entry.path),
      );
      expect(escaped).toEqual([]);
      const script = `
        import { registerHooks } from "node:module";
        const forbidden = /(?:^|[/@])(?:typescript|esbuild|tailwindcss|lightningcss|postcss)(?:[/.-]|$)/i;
        registerHooks({
          resolve(specifier, context, nextResolve) {
            if (forbidden.test(specifier)) throw new Error("unavailable authoring toolchain: " + specifier);
            return nextResolve(specifier, context);
          }
        });
        let trapWorks = false;
        try { await import("@typescript/typescript6"); }
        catch (error) { trapWorks = error.message.startsWith("unavailable authoring toolchain:"); }
        if (!trapWorks) throw new Error("toolchain trap was not exercised");
        await import(${JSON.stringify(pathToFileURL(bundle).href)});
      `;
      const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
        cwd: DAEMON_ROOT,
        encoding: "utf8",
        timeout: 15_000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe("recovered");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the selected history surface does not expose a raw filesystem reader", () => {
    const projectSession = readFileSync(join(DAEMON_ROOT, "src", "project-session.ts"), "utf8");
    const publicReadOnly = readFileSync(
      join(DAEMON_ROOT, "src", "accepted-project-history", "read-only.ts"),
      "utf8",
    );
    expect(projectSession).not.toContain("openAcceptedProjectHistoryReadOnly");
    expect(publicReadOnly).not.toContain("openAcceptedProjectHistoryReadOnlyInternal");
  });

  test.each(FORBIDDEN_RECOVERY_DEPENDENCIES)(
    "the transitive production graph excludes $name",
    ({ pattern }) => {
      expect(existsSync(SQLITE_STORE_ENTRY)).toBe(true);
      const violations = recoveryGraph().flatMap((edge) => {
        const importer = relative(DAEMON_ROOT, edge.importer);
        const target = edge.target === null ? "" : relative(DAEMON_ROOT, edge.target);
        return pattern.test(edge.specifier) || pattern.test(target)
          ? [`${importer} -> ${edge.specifier}${target === "" ? "" : ` (${target})`}`]
          : [];
      });
      expect(violations).toEqual([]);
    },
  );

  test.each(FORBIDDEN_RECOVERY_DEPENDENCIES)(
    "the read-only consumer entry excludes $name",
    ({ pattern }) => {
      const violations = recoveryGraph(READ_ONLY_ENTRY).flatMap((edge) => {
        const importer = relative(DAEMON_ROOT, edge.importer);
        const target = edge.target === null ? "" : relative(DAEMON_ROOT, edge.target);
        return pattern.test(edge.specifier) || pattern.test(target)
          ? [`${importer} -> ${edge.specifier}${target === "" ? "" : ` (${target})`}`]
          : [];
      });
      expect(violations).toEqual([]);
    },
  );
});
