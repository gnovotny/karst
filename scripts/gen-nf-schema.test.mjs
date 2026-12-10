// scripts/gen-nf-schema.test.mjs — the generated NF schema code is fresh, and the generator
// refuses stale output and bad arguments. Freshness here is the staleness gate for
// `packages/nf-core/src/generated/` and `packages/atlas/src/authored-nf-vocabulary.gen.ts`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const GENERATOR = join(HERE, "gen-nf-schema.mts");
const TSX = join(REPO, "node_modules", ".bin", "tsx");

const run = (args) =>
  spawnSync(TSX, [GENERATOR, ...args], { cwd: REPO, encoding: "utf8", timeout: 120_000 });
const evaluate = (code) =>
  spawnSync(TSX, ["-e", code], { cwd: REPO, encoding: "utf8", timeout: 120_000 });

let cases = 0;

// 1. The checked-in outputs equal the generator's output for the current schema.
const fresh = run(["--check"]);
assert.equal(fresh.status, 0, `--check failed:\n${fresh.stdout}\n${fresh.stderr}`);
assert.match(fresh.stdout, /154 kinds; generated schema code is up to date/u);
cases += 1;

// 2. A malformed schema is refused before anything renders: the layout rules (from checks.ts) on a
// declared-layout kind, and the generator's own limits.
const malformed = evaluate(
  [
    `import { KIND_SCHEMA } from ${JSON.stringify(join(REPO, "packages/nf-core/src/schema/kind-schema.ts"))};`,
    `import { renderOutputs } from ${JSON.stringify(GENERATOR)};`,
    "const list = (name) => ({ name, card: 'list', item: name + 'Item', allow: 'Expr', role: 'value' });",
    "KIND_SCHEMA.Cond = { ...KIND_SCHEMA.Cond, childFields: [list('a'), list('b')] };",
    "KIND_SCHEMA.Index = { ...KIND_SCHEMA.Index, childFields: [list('a'), KIND_SCHEMA.Index.childFields[1]] };",
    "KIND_SCHEMA.Spread = { ...KIND_SCHEMA.Spread, childFields: [{ ...KIND_SCHEMA.Spread.childFields[0], missingIsValue: true }] };",
    "try { renderOutputs(); throw new Error('no refusal'); } catch (e) {",
    "  const m = String(e.message);",
    "  for (const want of ['Cond: more than one unwrapped list', 'Index: list is not last', 'Spread.value: missingIsValue is for list fields']) {",
    "    if (!m.includes(want)) throw new Error(`missing ${want} in: ${m}`);",
    "  }",
    "}",
  ].join("\n"),
);
assert.equal(malformed.status, 0, malformed.stdout + malformed.stderr);
cases += 1;

// 3. The atlas roster vocabulary covers the schema: every declared role listed once and every
// listed role declared. Kind tags are the schema's kind order.
const vocabulary = evaluate(
  [
    `import { KIND_SCHEMA } from ${JSON.stringify(join(REPO, "packages/nf-core/src/schema/kind-schema.ts"))};`,
    `import { CHILD_ROLES } from ${JSON.stringify(join(REPO, "packages/nf-core/src/schema/roster-vocabulary.ts"))};`,
    `import { renderOutputs } from ${JSON.stringify(GENERATOR)};`,
    "CHILD_ROLES.push('statement');",
    "CHILD_ROLES.push('unused-role');",
    "KIND_SCHEMA.Spread = { ...KIND_SCHEMA.Spread, childFields: [{ ...KIND_SCHEMA.Spread.childFields[0], role: 'nowhere' }] };",
    "try { renderOutputs(); throw new Error('no refusal'); } catch (e) {",
    "  const m = String(e.message);",
    "  for (const want of ['child roles repeat statement', 'role nowhere is not in the child roles', 'child role unused-role is declared by no field']) {",
    "    if (!m.includes(want)) throw new Error(`missing ${want} in: ${m}`);",
    "  }",
    "}",
  ].join("\n"),
);
assert.equal(vocabulary.status, 0, vocabulary.stdout + vocabulary.stderr);
cases += 1;

// 4. Unknown arguments are a usage error.
const usage = run(["--bogus"]);
assert.equal(usage.status, 2, usage.stdout + usage.stderr);
assert.match(usage.stderr, /unknown argument: --bogus/u);
cases += 1;

console.log(`gen-nf-schema.test: ${cases} cases passed`);
