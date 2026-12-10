import { parseSync, types as t } from "@babel/core";
import { build } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildClientLibrary,
  replaceSolidDevToken,
  solidDevReplacePlugin,
} from "../src/compile/library-bundle";
import { clientLibraryAssemblyFixture } from "./frozen-client-library-fixture";

async function bundleWithDevReplace(entry: string, dev: boolean): Promise<string> {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    plugins: [solidDevReplacePlugin(dev)],
    logLevel: "silent",
  });
  const file = result.outputFiles[0];
  if (file === undefined) throw new Error("dev-token bundle produced no output");
  return file.text;
}

describe("library-bundle Solid dev-token replacement", () => {
  it("replaces the exact quoted token with a boolean literal and leaves other spellings", () => {
    expect(replaceSolidDevToken('export const IS_DEV = "_SOLID_DEV_";', false)).toBe(
      "export const IS_DEV = false;",
    );
    expect(replaceSolidDevToken('export const IS_DEV = "_SOLID_DEV_";', true)).toBe(
      "export const IS_DEV = true;",
    );
    expect(replaceSolidDevToken('const alias = "_SOLID_DEV_";', false)).toBe(
      "const alias = false;",
    );
    expect(replaceSolidDevToken("export const IS_DEV = '_SOLID_DEV_';", false)).toBe(
      "export const IS_DEV = '_SOLID_DEV_';",
    );
    expect(replaceSolidDevToken("export const IS_DEV = _SOLID_DEV_;", true)).toBe(
      "export const IS_DEV = _SOLID_DEV_;",
    );
    expect(replaceSolidDevToken("no token", false)).toBe("no token");
    expect(replaceSolidDevToken('const o = "_SOLID_OBSERVE_", d = "_SOLID_DEV_";', false)).toBe(
      "const o = false, d = false;",
    );
    expect(replaceSolidDevToken('const o = "_SOLID_OBSERVE_";', true)).toBe("const o = true;");
  });

  it("rewrites aliased transpiled .js and .ts inputs per the dev flag", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-solid-dev-replace-"));
    try {
      const jsPath = join(root, "aliased.js");
      const tsPath = join(root, "core.ts");
      const jsEntry = join(root, "js-entry.js");
      const tsEntry = join(root, "ts-entry.js");
      await writeFile(jsPath, 'export const IS_DEV = "_SOLID_DEV_";\n');
      await writeFile(tsPath, 'export const IS_DEV = "_SOLID_DEV_" as string | boolean;\n');
      await writeFile(jsEntry, 'export { IS_DEV } from "./aliased.js";\n');
      await writeFile(tsEntry, 'export { IS_DEV } from "./core.ts";\n');

      const [jsProd, jsDev, tsProd, tsDev] = await Promise.all([
        bundleWithDevReplace(jsEntry, false),
        bundleWithDevReplace(jsEntry, true),
        bundleWithDevReplace(tsEntry, false),
        bundleWithDevReplace(tsEntry, true),
      ]);

      for (const code of [jsProd, jsDev, tsProd, tsDev]) {
        expect(code).not.toContain("_SOLID_DEV_");
      }
      expect(jsProd).toMatch(/\bIS_DEV\b/);
      expect(jsProd).toMatch(/\bfalse\b/);
      expect(jsDev).toMatch(/\btrue\b/);
      expect(tsProd).toMatch(/\bfalse\b/);
      expect(tsDev).toMatch(/\btrue\b/);
      expect(jsProd).not.toMatch(/\btrue\b/);
      expect(tsProd).not.toMatch(/\btrue\b/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

/** Exported name to local binding, read off the output's export clauses (a star fails). */
function exportClause(code: string): { names: Map<string, string>; ast: t.File } {
  const ast = parseSync(code, { babelrc: false, configFile: false, sourceType: "module" })!;
  const names = new Map<string, string>();
  for (const node of ast.program.body) {
    if (t.isExportAllDeclaration(node)) throw new Error("output keeps an export star");
    if (!t.isExportNamedDeclaration(node)) continue;
    for (const specifier of node.specifiers) {
      if (!t.isExportSpecifier(specifier)) continue;
      const exported = t.isIdentifier(specifier.exported)
        ? specifier.exported.name
        : specifier.exported.value;
      names.set(exported, specifier.local.name);
    }
  }
  return { names, ast };
}

/** The module comment (`// <path>`) esbuild's unminified output puts before `name`'s binding. */
function bindingModule({ names, ast }: ReturnType<typeof exportClause>, name: string): string {
  const local = names.get(name)!;
  const declaration = ast.program.body.find(
    (node) =>
      ((t.isFunctionDeclaration(node) || t.isClassDeclaration(node)) && node.id?.name === local) ||
      (t.isVariableDeclaration(node) &&
        node.declarations.some((row) => t.isIdentifier(row.id) && row.id.name === local)),
  );
  if (declaration === undefined) throw new Error(`no top-level binding ${local} for ${name}`);
  const module = (ast.comments ?? [])
    .filter((row) => row.type === "CommentLine" && row.end! <= declaration.start!)
    .map((row) => row.value.trim())
    .filter((value) => /\.[cm]?[jt]sx?$/u.test(value))
    .pop()!;
  return module.slice(module.indexOf("solid-kernel/"));
}

async function bundleText(contents: string, runtimeRoot: string, alias: boolean): Promise<string> {
  const fork = join(runtimeRoot, "solid-kernel");
  const result = await build({
    stdin: { contents, resolveDir: runtimeRoot, loader: "js" },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    absWorkingDir: runtimeRoot,
    logLevel: "silent",
    plugins: [
      {
        name: "kernel",
        setup(builder) {
          builder.onResolve({ filter: /^(?:solid-js|@solidjs\/)/ }, (args) =>
            !alias
              ? { path: args.path, external: true }
              : args.path === "solid-js"
                ? { path: join(fork, "solid/src/index.js") }
                : args.path === "@solidjs/signals"
                  ? { path: join(fork, "signals/src/index.js") }
                  : { path: args.path, external: true },
          );
        },
      },
    ],
  });
  return result.outputFiles[0]!.text;
}

describe("base library exports", () => {
  const kernelEntries = (runtimeRoot: string) => {
    const fork = join(runtimeRoot, "solid-kernel");
    return {
      "solid-js": join(fork, "solid/src/index.js"),
      "@solidjs/web": join(fork, "web/web.js"),
      "@solidjs/signals": join(fork, "signals/src/index.js"),
    };
  };

  it("exports every name of the kernel's solid-js, @solidjs/web and @solidjs/signals, as recorded", async () => {
    const inputs = await clientLibraryAssemblyFixture();
    const library = await buildClientLibrary({ dev: false, inputs });
    const { names } = exportClause(new TextDecoder().decode(library.bytes));
    // The recorded list is the output's: esbuild's metafile also lists a name it dropped.
    expect([...names.keys()].sort()).toEqual(library.exports);
    for (const [specifier, entry] of Object.entries(kernelEntries(inputs.runtimeRoot))) {
      const own = exportClause(
        await bundleText(`export * from ${JSON.stringify(entry)};`, inputs.runtimeRoot, false),
      ).names;
      expect(own.size, specifier).toBeGreaterThan(20);
      expect(
        [...own.keys()].filter((name) => !names.has(name)),
        `${specifier} names the base library lacks`,
      ).toEqual([]);
    }
  }, 120_000);

  it("a name solid-js and @solidjs/signals both export is solid-js's binding", async () => {
    const inputs = await clientLibraryAssemblyFixture();
    const entries = kernelEntries(inputs.runtimeRoot);
    const [library, solid, signals] = await Promise.all([
      buildClientLibrary({ dev: true, inputs }).then((module) =>
        exportClause(new TextDecoder().decode(module.bytes)),
      ),
      bundleText(`export * from "solid-js";`, inputs.runtimeRoot, true).then(exportClause),
      bundleText(
        `export * from ${JSON.stringify(entries["@solidjs/signals"])};`,
        inputs.runtimeRoot,
        false,
      ).then(exportClause),
    ]);
    const shared = [...solid.names.keys()].filter((name) => signals.names.has(name));
    const wrapped = shared.filter((name) =>
      bindingModule(solid, name).startsWith("solid-kernel/solid/"),
    );
    // 17 at rc.21 (the 15 wrappers, DEV, OBSERVE); the rest are signals' values, re-exported.
    expect(wrapped).toContain("createSignal");
    expect(wrapped).toContain("createContext");
    for (const name of shared)
      expect(bindingModule(library, name), name).toBe(bindingModule(solid, name));
  }, 120_000);
});
