import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const GENERATOR = join(HERE, "gen-composite-copies.mts");
const TSX = join(REPO, "node_modules", ".bin", "tsx");
const run = (args) => spawnSync(TSX, args, { cwd: REPO, encoding: "utf8", timeout: 120_000 });

// The tracked copy text is fresh, and both copies pass the two checks.
const fresh = run([GENERATOR, "--check"]);
assert.equal(fresh.status, 0, `fresh --check failed:\n${fresh.stdout}\n${fresh.stderr}`);
const unknown = run([GENERATOR, "--bogus"]);
assert.equal(unknown.status, 2, `${unknown.stdout}\n${unknown.stderr}`);

// A probe composite: a public name, a name karst/catalog does not export, and an import with no
// binding. Only the last two refuse.
const root = mkdtempSync(join(REPO, ".tmp-composite-copies-"));
try {
  const module = "../packages/catalog/src/solid/composite/record-value";
  const probe = join(root, "probe.tsx");
  writeFileSync(
    probe,
    `import { RecordValue, recordSortValue } from "${module}";\nimport "${module}";\n\n` +
      "export const probe = [RecordValue, recordSortValue];\n",
  );
  const kernel = join(root, "refusals.mts");
  writeFileSync(
    kernel,
    `
    import { readFileSync } from "node:fs";
    import { refusals, rewrite } from ${JSON.stringify(GENERATOR)};
    const path = ${JSON.stringify(probe)};
    const text = rewrite(path, readFileSync(path, "utf8"));
    process.stdout.write(JSON.stringify({ text, refusals: refusals(new Map([["Probe", { path, text }]])) }));
    `,
  );
  const checked = run([kernel]);
  assert.equal(checked.status, 0, `${checked.stdout}\n${checked.stderr}`);
  const { text, refusals } = JSON.parse(checked.stdout);
  assert.equal(
    text,
    'import { RecordValue, recordSortValue } from "karst/catalog";\nimport "karst/catalog";\n\n' +
      "export const probe = [RecordValue, recordSortValue];\n",
  );
  const declared = refusals.filter((row) => row.includes("bound to the same declaration"));
  assert.deepEqual(declared, [
    `Probe: recordSortValue from "${module}" is not a karst/catalog export bound to the same declaration`,
  ]);
  assert.ok(
    refusals.includes(
      `Probe: "${module}" imports no binding, so no karst/catalog export stands for it`,
    ),
    refusals.join("\n"),
  );
  assert.ok(
    refusals.some((row) =>
      row.startsWith("Probe: the copy does not type-check as a project module"),
    ),
    refusals.join("\n"),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
