import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { transformSync, type PluginItem, type TransformOptions } from "@babel/core";
import { normalizeProjectModules } from "@karst/nf-transform";
import { SOLID_ECOSYSTEM as SOLID } from "@karst/catalog/solid-ecosystem";
import { describe, expect, it } from "vitest";

import * as compile from "../src/index";
import { compilerModuleDefault } from "../src/compile/compiler-module";
import { JSX_BACKEND_OPTIONS } from "../src/compile/contracts";
import { emitRevision as emitRevisionWithAuthority } from "../src/compile/emit-revision";
import * as runtime from "@karst/client-runtime/image";
import { frozenClientLibraryFixture } from "./frozen-client-library-fixture";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, "..");
const REPO = join(PKG, "../..");
const SRC = join(PKG, "src");
const RUNTIME_PKG = join(PKG, "../client-runtime");
const RUNTIME_SRC = join(RUNTIME_PKG, "src");
const require = createRequire(import.meta.url);
const jsxPlugin = require("@solidjs/babel-plugin") as PluginItem;

async function composedClientEcosystemBuilder() {
  const library = await frozenClientLibraryFixture();
  return Object.assign(
    async () => {
      throw new Error("unexpected ecosystem bundle in package-shape fixture");
    },
    { library },
  );
}

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTs(path));
    else if (entry.name.endsWith(".ts")) out.push(path);
  }
  return out;
}

function packageJson(): {
  name: string;
  scripts: Record<string, string>;
  exports: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
} {
  return JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")) as ReturnType<
    typeof packageJson
  >;
}

describe("package shape", () => {
  it("compiler and image barrels preserve their execution boundaries", () => {
    const compileBarrel = readFileSync(join(SRC, "index.ts"), "utf8");
    const runtimeBarrel = readFileSync(join(RUNTIME_SRC, "image/index.ts"), "utf8");
    expect(compileBarrel).not.toMatch(/from\s+["']@karst\/client-runtime\/image["']/);
    expect(runtimeBarrel).not.toMatch(/client-compiler|src\/compile/);
  });

  it("both packages use the Solid workspace alias without direct signals dependencies", () => {
    const pj = packageJson();
    const blocks = [pj.dependencies, pj.devDependencies];
    for (const block of blocks) {
      expect(block["@solidjs/signals"]).toBeUndefined();
      expect(block["@karst/solid-kernel"]).toBeUndefined();
    }
    expect(pj.dependencies["solid-js"]).toBe("workspace:@karst/solid-kernel@*");
    expect(pj.devDependencies["solid-js"]).toBeUndefined();
    const runtimePackage = JSON.parse(
      readFileSync(join(RUNTIME_PKG, "package.json"), "utf8"),
    ) as ReturnType<typeof packageJson>;
    expect(runtimePackage.dependencies["solid-js"]).toBe("workspace:@karst/solid-kernel@*");
    expect(runtimePackage.dependencies["@solidjs/signals"]).toBeUndefined();
    expect(runtimePackage.devDependencies["@solidjs/signals"]).toBeUndefined();
  });

  it("the source-only entry does not import checkout-resolving bundlers", () => {
    const forbidden = /from\s+["']\.\/library-bundle["']/;
    const sourceOnly = readFileSync(join(SRC, "source-only.ts"), "utf8");
    const compile = readFileSync(join(SRC, "compile/source-only.ts"), "utf8");
    const core = readFileSync(join(SRC, "compile/emit-revision-core.ts"), "utf8");
    expect(sourceOnly).not.toMatch(forbidden);
    expect(compile).not.toMatch(forbidden);
    expect(core).not.toMatch(forbidden);
    expect(compile).toMatch(/emit-revision-core/);
  });

  it("compiler plugins are static release inputs", () => {
    const plugin = (() => undefined) as PluginItem;
    expect(compilerModuleDefault(plugin)).toBe(plugin);
    expect(compilerModuleDefault({ default: plugin })).toBe(plugin);
    const compilerSources = [
      "compile/identity-transform.ts",
      "compile/declaration-job.ts",
      "compile/jsx-backend.ts",
      "compile/library-bundle.ts",
    ];
    for (const path of compilerSources) {
      const source = readFileSync(join(SRC, path), "utf8");
      expect(source, path).not.toMatch(
        /createRequire|require_?\(["'](?:@babel\/preset-typescript|@solidjs\/babel-plugin)["']\)/,
      );
    }
    // The other compiler sources take both through jsx-backend's shared plugin lists.
    const backend = readFileSync(join(SRC, "compile/jsx-backend.ts"), "utf8");
    expect(backend).toMatch(/from ["']@babel\/preset-typescript["']/);
    expect(backend).toMatch(/from ["']@solidjs\/babel-plugin["']/);
  });

  it("resolves one @solidjs/router export roster from both entries", async () => {
    const routerEntry = require.resolve("@solidjs/router");
    const routerRoot = join(dirname(routerEntry), "..");
    const manifest = JSON.parse(readFileSync(join(routerRoot, "package.json"), "utf8")) as {
      version: string;
      exports: { ".": { solid: string } };
    };
    expect(manifest.version).toBe(SOLID["@solidjs/router"]);

    const defaultEntry = Object.keys(await import("@solidjs/router")).sort();
    expect(defaultEntry).toContain("useSubmissions");

    const { build } = await import("esbuild");
    const solid = await build({
      entryPoints: [join(routerRoot, manifest.exports["."].solid)],
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
      metafile: true,
      external: ["solid-js", "@solidjs/web", "@solidjs/web/*"],
    });
    const outputs = Object.values(solid.metafile.outputs);
    expect(outputs).toHaveLength(1);
    expect([...outputs[0]!.exports].sort(), "solid entry").toEqual(defaultEntry);
  });

  it("no src/ file statically imports @karst/catalog", () => {
    const catalogImport = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["']@karst\/catalog(?:\/[^"']*)?["']/;
    for (const file of [
      ...walkTs(SRC),
      ...walkTs(join(RUNTIME_SRC, "image")),
      ...walkTs(join(RUNTIME_SRC, "image-shared")),
    ]) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(catalogImport);
    }
  });

  it("the production TypeScript loader compiles a revision from the repository root", () => {
    const script = `
import { register } from "tsx/esm/api";

register();

const { normalizeProjectModules } = await import("./packages/nf-transform/src/index.ts");
const { compileRevisionImage } = await import("./packages/authoring/src/client-revision.ts");
const { CANONICAL_DIGEST_HEX_LENGTH } = await import("./packages/crypto/src/node.ts");
const { frozenClientLibraryFixture } = await import("./packages/client-compiler/test/frozen-client-library-fixture.ts");
const library = await frozenClientLibraryFixture();
const clientEcosystemBuilder = Object.assign(
  async () => { throw new Error("unexpected ecosystem bundle in package-shape fixture"); },
  { library },
);
const project = await normalizeProjectModules(
  [{
    path: "app/main.tsx",
    source: "export function App(props: {}) { return <div>Hello, world!</div>; }\\n",
  }],
  { admitsVehicleSpecifier: () => true },
);
await compileRevisionImage({
  project,
  projectId: "package-resolution-probe",
  clientEcosystemBuilder,
  ports: {
    publish: async () => ({ imageId: \`b3:\${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}\` }),
  },
});
process.stdout.write("compileRevisionImage: ready\\n");
`;
    const child = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
      cwd: REPO,
      encoding: "utf8",
      env: {},
      maxBuffer: 8 << 20,
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toBe("compileRevisionImage: ready\n");
  }, 30_000);
});

describe("JSX_BACKEND_OPTIONS", () => {
  it("emitted native source preserves an exact zero-parameter component", async () => {
    const project = await normalizeProjectModules(
      [{ path: "app/main.tsx", source: "export function Main() { return <div>Hello</div>; }\n" }],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const input = compile.clientInputForRevision({
      routing: undefined,
      project,
      projectId: "zero-param-component",
    });
    expect(input).toBeDefined();
    const output = await emitRevisionWithAuthority(input!, await composedClientEcosystemBuilder());
    const code = new TextDecoder().decode(output.cold.bytes);
    expect(code).toMatch(/function Main\$[0-9a-f]+\(\)/);
    expect(code).not.toMatch(/function Main\$[0-9a-f]+\(props/);
  }, 60_000);

  it("pins each of the eight keys", () => {
    expect(JSX_BACKEND_OPTIONS).toEqual({
      moduleName: "@solidjs/web",
      generate: "dom",
      hydratable: true,
      builtIns: [],
      lowerShow: false,
      wrapConditionals: true,
      contextToCustomElements: false,
      delegateEvents: true,
    });
    expect(Object.keys(JSX_BACKEND_OPTIONS)).toHaveLength(8);
  });

  it("compiling <div/> with this object emits the @solidjs/web DOM backend", () => {
    const common: TransformOptions = {
      filename: "t.jsx",
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: ["jsx"] },
    };
    const withOpts = transformSync("<div/>", {
      ...common,
      plugins: [[jsxPlugin, { ...JSX_BACKEND_OPTIONS }]],
    });
    expect(withOpts?.code ?? "").toMatch(/from\s+["']@solidjs\/web["']/);
    expect(withOpts?.code ?? "").toMatch(/getNextElement/);
  });
});

describe("stub discipline", () => {
  it("contracts.ts has no exported function value", () => {
    const text = readFileSync(join(SRC, "compile/contracts.ts"), "utf8");
    const stripped = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(stripped).not.toMatch(/^export\s+(async\s+)?function\s/m);
    // `const|let|var` and an optional type annotation, because the fence is only worth
    // having if it catches the spellings someone would actually reach for. The narrower
    // form caught `export const fn = () => []` but missed both
    // `export const fn: Type = () => []` and `export let fn = () => []`.
    // The annotation part is lazy so a type containing `=>` (e.g. `Record<string, () => void>`)
    // backtracks to the real assignment rather than matching the arrow's `=`.
    expect(stripped).not.toMatch(
      /^export\s+(const|let|var)\s+\w+(\s*:[^\n]*?)?\s*=\s*(async\s+)?(function\b|\(|[A-Za-z_$][\w$]*\s*=>)/m,
    );
  });

  it("the runtime barrel exports no free _$ binding", () => {
    expect(Object.keys(runtime).filter((n) => n.startsWith("_$"))).toEqual([]);
    expect((runtime as Record<string, unknown>).KST_SETTLING_ROUND_LIMIT_EXCEEDED).toBeUndefined();
    expect(
      (runtime as Record<string, unknown>).KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED,
    ).toBeUndefined();
    expect(
      (runtime as Record<string, unknown>).emitClientReactiveJournalDiagnostic,
    ).toBeUndefined();
    expect((runtime as Record<string, unknown>).ADMITTED_SERVER_OPERATION_BINDER).toBeUndefined();
    expect(
      (runtime as Record<string, unknown>).createAdmittedServerOperationRuntime,
    ).toBeUndefined();
    const text = readFileSync(join(RUNTIME_SRC, "image/index.ts"), "utf8");
    expect(text).not.toMatch(/image-shared\/module-execution/);
    expect(text).not.toMatch(/admitted-server-operation/);
    expect(text).not.toMatch(/GeneratedClientModuleInitializer/);
  });

  it("the compile barrel does not export a server-operation specifier or binder", () => {
    expect((compile as Record<string, unknown>).ADMITTED_SERVER_OPERATION_BINDER).toBeUndefined();
    const text = readFileSync(join(SRC, "index.ts"), "utf8");
    expect(text).not.toMatch(/ADMITTED_SERVER_OPERATION_BINDER/);
    expect(text).not.toMatch(/image-shared\/module-execution/);
  });

  it("the site-observation producer stays internal to the compile pipeline", () => {
    expect((compile as Record<string, unknown>).observeCompiledDeclaration).toBeUndefined();
  });
});

describe("browser-shell isolation", () => {
  const SHELL_SRC = join(PKG, "../browser-shell/src");
  const FORBIDDEN = /solid-js|@karst\/client-runtime\/image/;

  function walkAll(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walkAll(path));
      else out.push(path);
    }
    return out;
  }

  it("packages/browser-shell/src imports neither solid-js nor @karst/client-runtime/image", () => {
    for (const file of walkAll(SHELL_SRC)) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(FORBIDDEN);
    }
  });
});
