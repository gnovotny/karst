import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { build, type Plugin } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const traverseWorkspace: Plugin = {
  name: "traverse-workspace-packages",
  setup(api) {
    api.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.path.startsWith("@karst/")) return undefined;
      return { path: args.path, external: true };
    });
  },
};

async function bundle(
  entryPoints: string[],
): Promise<{ inputs: string[]; externalImports: string[] }> {
  const result = await build({
    absWorkingDir: PACKAGE_ROOT,
    entryPoints,
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    metafile: true,
    ...(entryPoints.length > 1 ? { outdir: "out" } : {}),
    plugins: [traverseWorkspace],
  });
  if (result.metafile === undefined) throw new Error("esbuild metafile is required");
  return {
    inputs: Object.keys(result.metafile.inputs).map((path) =>
      relative(PACKAGE_ROOT, resolve(PACKAGE_ROOT, path)),
    ),
    externalImports: [
      ...new Set(
        Object.values(result.metafile.outputs)
          .flatMap((output) => output.imports)
          .filter((entry) => entry.external)
          .map((entry) => entry.path),
      ),
    ].sort(),
  };
}

let inputs: string[];
let externalImports: string[];
let publicationInputs: string[];
let rootInputs: string[];
let cliInputs: string[];

beforeAll(async () => {
  const [service, publication, root, cli] = await Promise.all([
    bundle(["src/node-project-service.ts"]),
    bundle(["src/publication-api.ts"]),
    bundle(["src/index.ts"]),
    bundle(["../cli/src/project/commands.ts"]),
  ]);
  inputs = service.inputs;
  externalImports = service.externalImports;
  publicationInputs = publication.inputs;
  rootInputs = root.inputs;
  cliInputs = cli.inputs;
  // Four bundles of the workspace exceeded the default 10 s under a full lane's load.
}, 60_000);

const loadsPackage = (name: string): boolean =>
  inputs.some((path) => path.includes(`/packages/${name}/`) || path.startsWith(`../${name}/`));

const isCatalogMetadataSidecar = (path: string): boolean =>
  path.startsWith("../catalog/src/solid/") && path.endsWith(".catalog.ts");

describe("node project service production import closure", () => {
  it("traverses the node project service composition", () => {
    expect(inputs.some((path) => path.endsWith("src/node-project-service.ts"))).toBe(true);
    expect(inputs.some((path) => path.endsWith("src/session-composition.ts"))).toBe(true);
  });

  it("keeps accepted-history durability private to the authoring deep module", () => {
    const boundary = readFileSync(
      resolve(PACKAGE_ROOT, "../authoring/src/project-session.ts"),
      "utf8",
    );
    expect(boundary).not.toMatch(/AcceptedHistoryDurabilityStore/u);
    expect(boundary).not.toMatch(/checkpointV5FromPersisted|persistCheckpointV5/u);
    for (const path of [
      "src/bootstrap.ts",
      "src/session-composition.ts",
      "src/inspect-stopped.ts",
    ]) {
      const source = readFileSync(resolve(PACKAGE_ROOT, path), "utf8");
      expect(source).not.toMatch(/\bAcceptedHistoryDurabilityStore\b/u);
      expect(source).not.toMatch(/\bcreateAcceptedProjectHistory\b/u);
    }
  });

  it("does not traverse the authoring root barrel", () => {
    expect(inputs.some((path) => path.endsWith("authoring/src/index.ts"))).toBe(false);
  });

  it("does not traverse the authoring-surface root barrel or stdio transport", () => {
    expect(inputs.some((path) => path.endsWith("authoring-surface/src/index.ts"))).toBe(false);
    expect(inputs.some((path) => path.endsWith("authoring-surface/src/stdio-transport.ts"))).toBe(
      false,
    );
  });

  it("publishes authoring-surface leaves as source-only package subpaths", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(PACKAGE_ROOT, "../authoring-surface/package.json"), "utf8"),
    ) as { exports?: Record<string, string> };
    expect(manifest.exports?.["./agent-protocol-registry"]).toBe(
      "./src/agent-protocol-registry.ts",
    );
    expect(manifest.exports?.["./agent-protocol-core"]).toBe("./src/agent-protocol-core.ts");
    expect(manifest.exports?.["./agent-prompt-compiler"]).toBe("./src/agent-prompt-compiler.ts");
    expect(manifest.exports?.["./patch-diagnostic-contract"]).toBe(
      "./src/patch-diagnostic-contract.ts",
    );
    expect(manifest.exports?.["./protocol-host"]).toBeUndefined();
    expect(manifest.exports?.["./final-protocol-host"]).toBe("./src/final-protocol-host.ts");
    expect(manifest.exports?.["./final-authoring-surface"]).toBe(
      "./src/final-authoring-surface.ts",
    );
  });

  it("loads database analysis contracts without bundling a database runtime adapter", () => {
    expect(inputs.some((path) => path.endsWith("db/src/decoder.ts"))).toBe(true);
    expect(inputs.some((path) => path.endsWith("db/src/index.ts"))).toBe(true);
    expect(inputs.some((path) => path.includes("node_modules/@electric-sql/pglite"))).toBe(false);
    expect(inputs.some((path) => path.includes("node_modules/pg/"))).toBe(false);
  });
  it("loads the narrow project database runtime, not server runtime composition", () => {
    expect(
      inputs.some((path) =>
        /app-host\/src\/(?:main|module-executor|runtime|worker)\.ts$/u.test(path),
      ),
    ).toBe(false);
  });
  it("does not load @karst/local-launcher", () =>
    expect(loadsPackage("local-launcher")).toBe(false));
  it("does not load @karst/author-host", () => expect(loadsPackage("author-host")).toBe(false));

  it("composes accepted-history delivery", () => {
    expect(inputs.some((path) => path.endsWith("src/project-delivery-adapter.ts"))).toBe(true);
    expect(inputs.some((path) => path.endsWith("src/project-delivery-materializer.ts"))).toBe(true);
    expect(inputs.some((path) => path.endsWith("src/accepted-head-delivery-coordinator.ts"))).toBe(
      false,
    );
    expect(inputs.some((path) => path.endsWith("src/atomic-store.ts"))).toBe(true);
  });

  it("composes the bounded local-dogfood content installer in the production service graph", () => {
    expect(inputs.some((path) => path.endsWith("src/bounded-local-dogfood-installer.ts"))).toBe(
      true,
    );
    expect(inputs.some((path) => path.endsWith("src/source-installation.ts"))).toBe(false);
    expect(inputs.some((path) => path.endsWith("src/paused-binding.ts"))).toBe(true);
  });

  it("keeps delivery adapters out of the root barrel", () => {
    expect(rootInputs.some((path) => path.endsWith("src/project-delivery-adapter.ts"))).toBe(false);
    expect(rootInputs.some((path) => path.endsWith("src/project-delivery-materializer.ts"))).toBe(
      false,
    );
    expect(rootInputs.some((path) => path.endsWith("src/accepted-head-delivery.ts"))).toBe(false);
    expect(
      rootInputs.some((path) => path.endsWith("src/accepted-head-delivery-coordinator.ts")),
    ).toBe(false);
  });

  it("lets the CLI production start path reach accepted-history delivery", () => {
    expect(cliInputs.some((path) => path.endsWith("src/project-delivery-adapter.ts"))).toBe(true);
    expect(cliInputs.some((path) => path.endsWith("src/project-delivery-materializer.ts"))).toBe(
      true,
    );
    expect(
      cliInputs.some((path) => path.endsWith("src/accepted-head-delivery-coordinator.ts")),
    ).toBe(false);
  });

  it("keeps installed manifest, lock, and node_modules reads inside installed authority", () => {
    const readers = inputs
      .filter((path) => {
        const source = readFileSync(resolve(PACKAGE_ROOT, path), "utf8");
        return [
          /\b(?:readFile(?:Sync)?|readUtf8|readPackageManifest)\s*\([^)]{0,240}(?:package\.json|package-lock\.json|pnpm-lock\.yaml|node_modules)/su,
          /\b(?:join|resolve)\s*\([^)]{0,240}(?:package\.json|package-lock\.json|pnpm-lock\.yaml|node_modules)/su,
          /\brequire\.resolve\s*\([^)]{0,240}package\.json/su,
        ].some((pattern) => pattern.test(source));
      })
      .sort();
    expect(readers).toEqual([
      "../browser-runtime/src/providers.ts",
      "../os/src/browser-sqlite.ts",
      "../ts-checker/src/installed-checker-lsp-verdict.ts",
      // The karstbox installer reads the image's and the project's `package-lock.json`.
      "src/dependency-browser-runtime.ts",
      // Whether `node_modules` exists selects `npm ci` or `npm install`, and pnpm's skipped builds
      // come from `node_modules/.modules.yaml`.
      "src/dependency-transaction.ts",
      "src/installed-checker-authority.ts",
      // Node's package lookup of an installed file.
      "src/installed-input.ts",
      // Names the project's node_modules for a source-tree host child only
      // (`serverHostChildEntryPath`); an installed child already resolves the
      // project's installed `karst` beside itself.
      "src/local-process-lifecycle.ts",
    ]);
  });

  it("the publication entry exposes final storage without the predecessor publisher", () => {
    expect(publicationInputs.some((path) => path.endsWith("src/publication-api.ts"))).toBe(true);
    expect(publicationInputs.some((path) => path === "src/publication.ts")).toBe(false);
    expect(
      publicationInputs.some((path) => path.endsWith("client-compiler/src/source-only.ts")),
    ).toBe(true);
    expect(
      publicationInputs.some((path) =>
        path.endsWith("client-compiler/src/compile/library-link-closure.ts"),
      ),
    ).toBe(true);
    for (const builder of ["library-partition", "library-extension"]) {
      expect(
        publicationInputs.some((path) =>
          path.endsWith(`client-compiler/src/compile/${builder}.ts`),
        ),
      ).toBe(false);
    }
    expect(
      publicationInputs.some((path) =>
        path.endsWith("client-compiler/src/compile/library-bundle.ts"),
      ),
    ).toBe(false);
    expect(publicationInputs.some((path) => path.endsWith("src/session-composition.ts"))).toBe(
      false,
    );
  });

  it("the publication graph loads no Docker, database, or legacy catalog UI paths", () => {
    expect(publicationInputs.some((path) => /docker|compose/i.test(path))).toBe(false);
    expect(
      publicationInputs.some((path) => path.includes("node_modules/@electric-sql/pglite")),
    ).toBe(false);
    expect(publicationInputs.some((path) => path.includes("node_modules/pg/"))).toBe(false);
    expect(publicationInputs.some((path) => path.endsWith("db/src/index.ts"))).toBe(true);
    expect(
      publicationInputs.filter(
        (path) => path.includes("catalog/src/solid/") && !isCatalogMetadataSidecar(path),
      ),
    ).toEqual([]);
  });

  it("does not load the catalog barrel or Solid UI", () => {
    expect(inputs.some((path) => path.endsWith("catalog/src/index.ts"))).toBe(false);
    expect(
      inputs.filter(
        (path) => path.includes("catalog/src/solid/") && !isCatalogMetadataSidecar(path),
      ),
    ).toEqual([]);
  });

  it("loads the narrow style authority rather than the style-engine barrel", () => {
    expect(inputs.some((path) => path.endsWith("style-engine/src/project-authority.ts"))).toBe(
      true,
    );
    expect(inputs.some((path) => path.endsWith("style-engine/src/index.ts"))).toBe(false);
  });

  it("has exactly the admitted source-only external import closure", () => {
    expect(externalImports).toEqual([
      "@babel/core",
      "@babel/preset-typescript",
      // No `@earendil-works/*`: the main isolate's Pi calls are Pi Worker requests (`pi-service.ts`).
      "@electric-sql/pglite",
      "@jridgewell/gen-mapping",
      "@jridgewell/trace-mapping",
      "@modelcontextprotocol/sdk/server/mcp.js",
      "@modelcontextprotocol/sdk/types.js",
      // `recover_write` checks its result against its output schema with the SDK's validator,
      // loaded by dynamic import at the first recovery (`recoveredWriteConformsV1`).
      "@modelcontextprotocol/sdk/validation/ajv",
      "@noble/ciphers/chacha.js",
      "@noble/hashes/sha2.js",
      "@solidjs/babel-plugin",
      "@typescript/typescript6",
      // Auth: only by dynamic import through `project-auth-module.ts`, with auth enabled. `node:sqlite`
      // and `nodemailer` are the account store and SMTP mail, behind the same seam.
      "better-auth",
      "better-auth/api",
      "better-auth/db/migration",
      "better-auth/plugins/email-otp",
      "better-auth/plugins/generic-oauth",
      "chokidar",
      "cjs-module-lexer",
      // No `cspell-dictionary`: the classifier's spell check builds its dictionary in its own Worker,
      // started by path (`packages/classifier/src/spelling-worker.ts`).
      "drizzle-orm",
      "drizzle-orm/node-postgres/codecs",
      "drizzle-orm/node-sqlite/codecs",
      "drizzle-orm/pg-core",
      "drizzle-orm/pg-proxy",
      "drizzle-orm/sqlite-core",
      "drizzle-orm/sqlite-proxy",
      "esbuild",
      "fflate",
      "hash-wasm",
      "jose",
      // The agent bash runner: `agent-bash-runner.ts` loads it only by dynamic import on the first run.
      "just-bash",
      "node:async_hooks",
      "node:buffer",
      "node:child_process",
      "node:crypto",
      "node:diagnostics_channel",
      "node:events",
      "node:fs",
      "node:fs/promises",
      "node:http",
      "node:module",
      "node:net",
      "node:os",
      "node:path",
      "node:readline",
      "node:sqlite",
      "node:stream",
      "node:timers/promises",
      "node:url",
      "node:util",
      "node:util/types",
      // `serving-thread.ts` sizes the authoring Worker's heap from this thread's ceiling.
      "node:v8",
      "node:worker_threads",
      "node:zlib",
      "nodemailer",
      "pg",
      "postcss",
      "resolve.exports",
      // Source checkouts compile partitions; released services read shipped bytes.
      "rolldown",
      "rolldown/parseAst",
      // The Karst installer's range resolution and release check (@karst/dependencies).
      "semver",
      "tailwindcss",
      "yaml",
    ]);
    expect(externalImports.filter((path) => path.startsWith("drizzle-orm/"))).toEqual([
      "drizzle-orm/node-postgres/codecs",
      "drizzle-orm/node-sqlite/codecs",
      "drizzle-orm/pg-core",
      "drizzle-orm/pg-proxy",
      "drizzle-orm/sqlite-core",
      "drizzle-orm/sqlite-proxy",
    ]);
  });
});
