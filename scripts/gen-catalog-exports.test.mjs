import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const GENERATOR = join(HERE, "gen-catalog-exports.mts");
const TSX = join(REPO, "node_modules", ".bin", "tsx");
const OUTPUTS = [
  "packages/catalog/src/index.ts",
  "packages/karst/src/exports/catalog.ts",
  "packages/catalog/src/solid/index.ts",
  "packages/catalog/src/solid-roster/catalog-entries.gen.ts",
];

function run(args) {
  return spawnSync(TSX, [GENERATOR, ...args], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 30_000,
  });
}

const fresh = run(["--check"]);
assert.equal(fresh.status, 0, `fresh --check failed:\n${fresh.stdout}\n${fresh.stderr}`);

const root = mkdtempSync(join(tmpdir(), "karst-catalog-exports-"));
try {
  const generated = run(["--output-root", root]);
  assert.equal(generated.status, 0, `${generated.stdout}\n${generated.stderr}`);
  // Composite modules export their component facts by name, so their utilities need named rows too.
  const privateBarrel = readFileSync(join(root, "packages/catalog/src/solid/index.ts"), "utf8");
  assert.match(privateBarrel, /export \{ createForm \} from "\.\/formisch";/u);
  assert.match(privateBarrel, /export \{ v \} from "\.\/formisch";/u);
  assert.match(privateBarrel, /export \{ Form, FormischField, FieldArray \} from "\.\/formisch";/u);

  // A type row prints in all three barrels.
  for (const path of OUTPUTS.slice(0, 3)) {
    assert.match(
      readFileSync(join(root, path), "utf8"),
      /^export type \{[^}]*\bAppConfig\b[^}]*\} from /mu,
    );
  }

  const scratchFresh = run(["--check", "--output-root", root]);
  assert.equal(scratchFresh.status, 0, `${scratchFresh.stdout}\n${scratchFresh.stderr}`);

  for (const path of OUTPUTS) {
    const absolute = join(root, path);
    writeFileSync(absolute, `${readFileSync(absolute, "utf8")}// hand edit\n`);
  }
  const stale = run(["--check", "--output-root", root]);
  assert.equal(stale.status, 1, `${stale.stdout}\n${stale.stderr}`);
  for (const path of OUTPUTS) assert.match(stale.stderr, new RegExp(`${path} is stale`, "u"));

  const unknown = run(["--bogus"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown argument: --bogus/u);
} finally {
  rmSync(root, { recursive: true, force: true });
}

// A name on both the value and the type list refuses: a component named like a type export.
const bothRoot = mkdtempSync(join(REPO, ".tmp-catalog-both-lists-"));
try {
  const input = join(bothRoot, "solid");
  mkdirSync(input);
  writeFileSync(join(input, "AppConfig.tsx"), "export function AppConfig() { return <div />; }");
  writeFileSync(
    join(input, "AppConfig.catalog.ts"),
    `export default ${JSON.stringify({ facts: { AppConfig: { description: "Fixture.", guidance: "Use it." } } })};`,
  );
  const kernel = join(bothRoot, "both-lists.mts");
  writeFileSync(
    kernel,
    `
    import assert from "node:assert/strict";
    import { main } from ${JSON.stringify(GENERATOR)};
    await assert.rejects(
      main(["--output-root", ${JSON.stringify(join(bothRoot, "output"))}], ${JSON.stringify(input)}),
      /lists AppConfig as both a value and a type/u,
    );
  `,
  );
  const both = spawnSync(TSX, [kernel], { cwd: REPO, encoding: "utf8", timeout: 30_000 });
  assert.equal(both.status, 0, `${both.stdout}\n${both.stderr}`);
} finally {
  rmSync(bothRoot, { recursive: true, force: true });
}

// A stale generated registry may import a removed sidecar. Discovery must still regenerate it.
const removalRoot = mkdtempSync(join(REPO, ".tmp-catalog-sidecar-removal-"));
try {
  const input = join(removalRoot, "solid");
  const output = join(removalRoot, "output");
  mkdirSync(input);
  for (const name of ["Keep", "Remove"]) {
    writeFileSync(join(input, `${name}.tsx`), `export function ${name}() { return <div />; }`);
    writeFileSync(
      join(input, `${name}.catalog.ts`),
      `export default ${JSON.stringify({ facts: { [name]: { description: "Fixture.", guidance: "Use it." } } })};`,
    );
  }
  const kernel = join(removalRoot, "remove-and-regenerate.mts");
  writeFileSync(
    kernel,
    `
    import assert from "node:assert/strict";
    import { readFileSync, rmSync } from "node:fs";
    import { join } from "node:path";
    import { main } from ${JSON.stringify(GENERATOR)};
    const input = ${JSON.stringify(input)};
    const output = ${JSON.stringify(output)};
    assert.equal(await main(["--output-root", output], input), 0);
    const registry = join(output, "packages/catalog/src/solid-roster/catalog-entries.gen.ts");
    assert.ok(readFileSync(registry, "utf8").includes("Remove.catalog"));
    rmSync(join(input, "Remove.catalog.ts"));
    rmSync(join(input, "Remove.tsx"));
    assert.equal(await main(["--output-root", output], input), 0);
    assert.equal(readFileSync(registry, "utf8").includes("Remove.catalog"), false);
    assert.equal(await main(["--check", "--output-root", output], input), 0);
    const barrel = readFileSync(join(output, "packages/catalog/src/index.ts"), "utf8");
    assert.ok(barrel.includes("Keep,"));
    assert.equal(barrel.includes("Remove,"), false);
  `,
  );
  const removed = spawnSync(TSX, [kernel], { cwd: REPO, encoding: "utf8", timeout: 30_000 });
  assert.equal(removed.status, 0, `${removed.stdout}\n${removed.stderr}`);
} finally {
  rmSync(removalRoot, { recursive: true, force: true });
}

console.log("gen-catalog-exports.test: fresh, stale barrels/registry, and bad arguments passed");
