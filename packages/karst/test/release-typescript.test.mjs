// The release's only TypeScript is the patched copy in `dist/typescript/`: its executables reach it
// through the package's `#karst-typescript` import and the Strada checker loads it as its compiler
// directory. npm applies no `patchedDependencies`, so a release installed with
// `npm install --global` that declared a `typescript` ran TypeScript 6.0.3's unpatched JSDoc scanner
// and its service hung on a JSDoc word ending in `-` (`patches/typescript@6.0.3.patch`,
// `nf-transform/test/typescript-jsdoc-hyphen-scan.test.ts`).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, test } from "vitest";

import census from "../release-input-census.json" with { type: "json" };
import {
  copyReleaseTypeScript,
  createDistManifest,
  deferredTypeScriptPlugin,
  exactExternalPlugin,
  NODE_ESM_REQUIRE_BANNER,
  releaseDependencyRoots,
} from "../scripts/assemble-release.mjs";

const requireFromPackage = createRequire(new URL("../package.json", import.meta.url));
const { build } = requireFromPackage("esbuild");
const ts = requireFromPackage("@typescript/typescript6");

let root;

/** A release package root: its manifest's `imports`, the copied compiler and `src` bundled into `dist/`. */
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-release-typescript-test-"));
  const manifest = createDistManifest(census, "0123456789abcdef0123456789abcdef01234567", []);
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "karst", type: "module", imports: manifest.imports }),
  );
  await copyReleaseTypeScript(root);
  await writeFile(
    join(root, "a.mjs"),
    'import ts from "@typescript/typescript6";\nexport const kind = () => ts.SyntaxKind.Identifier;\nexport const module = () => ts;\n',
  );
  await writeFile(
    join(root, "b.mjs"),
    'import ts from "@typescript/typescript6";\nexport const module = () => ts;\n',
  );
  await writeFile(
    join(root, "entry.mjs"),
    [
      'import { createRequire } from "node:module";',
      'import * as a from "./a.mjs";',
      'const copy = new URL("./typescript/lib/typescript.js", import.meta.url).pathname;',
      "const loaded = () => Object.keys(createRequire(import.meta.url).cache).includes(copy);",
      "const version = a.module().version;",
      "const before = loaded();",
      "const kind = a.kind();",
      'const b = await import("./b.mjs");',
      'const direct = createRequire(import.meta.url)("#karst-typescript");',
      'console.log(JSON.stringify({ version, before, after: loaded(), kind, same: a.module() === direct && b.module() === direct, path: createRequire(import.meta.url).resolve("#karst-typescript") }));',
      "",
    ].join("\n"),
  );
  await build({
    entryPoints: [join(root, "entry.mjs")],
    outdir: join(root, "dist"),
    bundle: true,
    splitting: true,
    platform: "node",
    format: "esm",
    banner: { js: NODE_ESM_REQUIRE_BANNER },
    plugins: [deferredTypeScriptPlugin(), exactExternalPlugin(census)],
  });
});

afterAll(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

test("the release installs no TypeScript package: `dist/typescript` is its only compiler", async () => {
  const names = await Promise.all(
    (await releaseDependencyRoots(census)).map(
      async (path) => JSON.parse(await readFile(join(path, "package.json"), "utf8")).name,
    ),
  );
  assert.ok(names.includes("pg"));
  assert.deepEqual(
    names.filter((name) => /^(?:typescript|@typescript\/.*)$/u.test(name)),
    [],
  );
});

test("executables load the copied compiler through #karst-typescript on first property access", () => {
  const observed = JSON.parse(
    execFileSync(process.execPath, [join(root, "dist", "entry.js")], { encoding: "utf8" }),
  );
  assert.deepEqual(observed, {
    version: ts.version,
    before: false,
    after: true,
    kind: ts.SyntaxKind.Identifier,
    same: true,
    path: join(root, "dist", "typescript", "lib", "typescript.js"),
  });
});
