import assert from "node:assert/strict";
import { CANONICAL_DIGEST_HEX_LENGTH } from "../packages/crypto/src/canonical.ts";
import { PUBLIC_UTILITY_EXPORTS } from "../packages/catalog/src/solid-roster/public-surface.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = (() => {
  let dir = HERE;
  while (dir !== dirname(dir)) {
    try {
      readFileSync(join(dir, "package.json"), "utf8");
      return dir;
    } catch {
      dir = dirname(dir);
    }
  }
  throw new Error("repo root not found");
})();
const GENERATOR = join(HERE, "gen-solid-catalog-roster.mts");
const TSX = join(REPO, "node_modules", ".bin", "tsx");
const GUIDANCE = join(REPO, "packages/catalog/src/solid-roster/guidance.ts");
const GUIDANCE_EXAMPLES = join(REPO, "packages/catalog/src/solid-roster/guidance-examples.ts");
const OUTPUT = join(REPO, "packages/catalog/src/solid-roster/knowledge.gen.ts");
const PUBLIC_SURFACE = join(REPO, "packages/catalog/src/solid-roster/public-surface.ts");
// `.karst/` is gitignored, so a fresh checkout (CI, ci-local) has no such directory yet.
mkdirSync(join(REPO, ".karst"), { recursive: true });
const TEST_ROOT = mkdtempSync(join(REPO, ".karst", ".tmp-solid-catalog-test-"));
const KNOWLEDGE_ID_PATTERN = new RegExp(
  `knowledge id (b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}})`,
  "u",
);

let scenarioCount = 0;

function run(args, options = {}) {
  return spawnSync(TSX, [GENERATOR, ...args], {
    cwd: REPO,
    encoding: "utf8",
    env: { ...process.env, ...options.env },
    timeout: 180_000,
  });
}

function runKernel(source) {
  mkdirSync(TEST_ROOT, { recursive: true });
  const root = mkdtempSync(join(TEST_ROOT, "kernel-"));
  const file = join(root, `kernel-${process.pid}-${scenarioCount + 1}.mts`);
  writeFileSync(file, source);
  try {
    return spawnSync(TSX, [file], {
      cwd: REPO,
      encoding: "utf8",
      timeout: 180_000,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function knowledgeFromOutput(text) {
  const match = text.match(/JSON\.parse\(("(?:\\.|[^"\\])*")\)/u);
  assert.ok(match, `generated file must embed JSON.parse payload:\n${text.slice(0, 400)}`);
  return JSON.parse(JSON.parse(match[1]));
}

function expectOk(name, result) {
  scenarioCount += 1;
  assert.equal(
    result.status,
    0,
    `${name}: expected exit 0, got ${result.status}\n${result.stdout}\n${result.stderr}`,
  );
  assert.doesNotMatch(result.stderr, /\n\s+at /u, `${name}: success must not print a stack`);
  console.log(`  case ${scenarioCount} ${name}: exit 0`);
}

function expectRefusal(name, result, pattern) {
  scenarioCount += 1;
  assert.equal(
    result.status,
    1,
    `${name}: expected refusal exit 1, got ${result.status}\n${result.stdout}\n${result.stderr}`,
  );
  assert.match(result.stderr, pattern, `${name}: stderr must carry the coded refusal`);
  assert.doesNotMatch(
    result.stderr,
    /\n\s+at /u,
    `${name}: refusals must never carry a raw Node stack`,
  );
  console.log(`  case ${scenarioCount} ${name}: exit 1`);
}

function expectUsage(name, result, pattern) {
  scenarioCount += 1;
  assert.equal(
    result.status,
    2,
    `${name}: expected usage exit 2, got ${result.status}\n${result.stderr}`,
  );
  assert.match(result.stderr, pattern, `${name}: usage stderr`);
  assert.doesNotMatch(result.stderr, /\n\s+at /u, `${name}: usage must not print a stack`);
  console.log(`  case ${scenarioCount} ${name}: exit 2`);
}

function loadGenerated() {
  return knowledgeFromOutput(readFileSync(OUTPUT, "utf8"));
}

console.log("gen-solid-catalog-roster.test: real catalog Program + authored guidance");

expectUsage("unknown-flag", run(["--nope"]), /unknown argument: --nope/u);
expectUsage("retired-source", run(["--source", "pkg"]), /--source is not accepted/u);
expectUsage(
  "retired-validate-batch",
  run(["--validate-batch", "x", "--modules", "button"]),
  /--validate-batch is not accepted/u,
);
expectUsage(
  "authored-guidance-is-fixed",
  run(["--guidance", GUIDANCE]),
  /--guidance is not accepted/u,
);

{
  const kernel = runKernel(`
    import assert from "node:assert/strict";
    import { Refusal, validateCatalogFamilyProbes } from ${JSON.stringify(GENERATOR)};
    import { solidCatalogGuidance } from ${JSON.stringify(GUIDANCE)};
    import { solidCatalogFamilyProbes } from ${JSON.stringify(GUIDANCE_EXAMPLES)};
    const probes = { ...solidCatalogFamilyProbes };
    delete probes["family/dialog"];
    assert.throws(
      () => validateCatalogFamilyProbes(solidCatalogGuidance, probes),
      (error) => error instanceof Refusal && /family has no smoke probe: family\\/dialog/u.test(error.message),
    );
    const guidance = structuredClone(solidCatalogGuidance);
    guidance.entries.push({ ...guidance.entries.find((entry) => entry.id === "family/dialog"), id: "family/scratch" });
    assert.throws(
      () => validateCatalogFamilyProbes(guidance),
      (error) => error instanceof Refusal && /family has no smoke probe: family\\/scratch/u.test(error.message),
    );
  `);
  expectOk("missing-family-smoke-probe", kernel);
}

{
  const kernel = runKernel(`
    import assert from "node:assert/strict";
    import { catalogExampleAdmissionRefusal, Refusal, validateCatalogExampleAdmission } from ${JSON.stringify(GENERATOR)};
    import { solidCatalogGuidance } from ${JSON.stringify(GUIDANCE)};
    import { deriveColdSemanticProject } from ${JSON.stringify(join(REPO, "packages/authoring/src/project-derive.ts"))};
    import { deriveModuleFromNorm } from ${JSON.stringify(join(REPO, "packages/authoring/src/module.ts"))};
    const current = await validateCatalogExampleAdmission(solidCatalogGuidance);
    assert.equal(current.examples, solidCatalogGuidance.entries.reduce((sum, entry) => sum + entry.examples.length, 0));
    assert.ok(current.durationMs >= 0);
    const dataTable = solidCatalogGuidance.entries.find((entry) => entry.id === "family/data-table");
    const source = dataTable.examples[0];
    assert.ok(source.includes('cell: row => <span>'), "the formerly refused nested callable remains in the real example");
    // A duplicate attribute in the nested callable's element refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD at its span.
    const former = structuredClone(solidCatalogGuidance);
    former.entries.find((entry) => entry.id === "family/data-table").examples = [
      source.replace('<span>{"$" + row.amount.toFixed(2)}</span>', '<span title="a" title="b">{"$" + row.amount.toFixed(2)}</span>'),
    ];
    assert.notEqual(former.entries.find((entry) => entry.id === "family/data-table").examples[0], source);
    await assert.rejects(() => validateCatalogExampleAdmission(former), (error) => {
      assert.ok(error instanceof Refusal);
      assert.match(error.message, /family\\/data-table\\[0\\] KST_INVALID_JSX_ATTRIBUTE_OR_CHILD span src\\/App\\.tsx:\\[\\d+,\\d+\\)/u);
      return true;
    });
    const membership = { packageSpecifier: "karst/catalog", componentNames: solidCatalogGuidance.components.map((row) => row.exportName) };
    const project = await deriveColdSemanticProject([{ path: "src/App.tsx", source }], {
      authorImportableMembership: new Map([["karst/catalog", new Set([...solidCatalogGuidance.components, ...solidCatalogGuidance.utilities].map((row) => row.exportName))]]),
      solidCatalogMembership: membership,
    });
    const file = project.files[0];
    assert.ok([...file.module.admittedClosures.values()].some((row) => row.occurrence.role === "callable"));
    // Recreate the producer invariant break behind KST_INLINE_HANDLER_ID_MISMATCH: normalization still succeeds,
    // but module derivation must refuse when its canonical retained-callable table is empty.
    await assert.rejects(() => deriveModuleFromNorm(source, file.module.nf, file.path, {
      imports: file.imports,
      canonicalRetainedClosures: new Map(),
    }), (error) => {
      assert.equal(error.code, "KST_INLINE_HANDLER_ID_MISMATCH");
      const refusal = catalogExampleAdmissionRefusal(dataTable.id, 0, source, error);
      assert.ok(refusal instanceof Refusal);
      assert.match(refusal.message, /family\\/data-table\\[0\\] KST_INLINE_HANDLER_ID_MISMATCH whole-example span src\\/App\\.tsx:\\[0,\\d+\\)/u);
      return true;
    });
    const unknown = structuredClone(solidCatalogGuidance);
    unknown.components = unknown.components.filter((row) => row.exportName !== "DataTable");
    await assert.rejects(() => validateCatalogExampleAdmission(unknown), /family\\/data-table\\[0\\] KST_UNRESOLVED_IMPORT/u);
    console.log("example-gate-ok", current.examples, current.durationMs);
  `);
  expectOk("catalog-examples-production-project-admission", kernel);
  assert.match(kernel.stdout, /example-gate-ok/u);
}

{
  const kernel = runKernel(`
    import assert from "node:assert/strict";
    import { mkdirSync, rmSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    import { loadCatalogSidecars, renderCatalogPrivateBarrel, renderCatalogSidecarRegistry } from ${JSON.stringify(join(HERE, "catalog-sidecars.mts"))};
    import { catalogComponentExports, catalogComponentGuidance, catalogDirectoryPlacements, catalogFamilyProbes } from ${JSON.stringify(join(REPO, "packages/catalog/src/solid-roster/catalog-entry.ts"))};
    import { validateCatalogExampleAdmission } from ${JSON.stringify(GENERATOR)};
    const root = join(${JSON.stringify(TEST_ROOT)}, "sidecar-scratch");
    mkdirSync(root, { recursive: true });
    try {
      // Adding a module requires exactly these two files; discovery and every projection follow.
      writeFileSync(join(root, "scratch.tsx"), 'export function ScratchFixture() { return <div>Scratch</div>; }');
      writeFileSync(join(root, "scratch.catalog.ts"), 'export default ' + JSON.stringify({
        family: { id: "family/scratch", title: "Scratch", root: "ScratchFixture", members: [{ exportName: "ScratchFixture" }], description: "Fixture.", guidance: "Use it.", section: "Data display", directoryOrder: 99 },
        facts: { ScratchFixture: { description: "Fixture.", guidance: "Use it." } },
        example: 'import { ScratchFixture } from "karst/catalog"; export function ScratchProbe() { return <ScratchFixture />; }',
        probe: { text: "Scratch" },
      }) + ';');
      const rows = await loadCatalogSidecars(root);
      const entries = rows.map((row) => row.entry);
      assert.deepEqual(catalogComponentExports(entries), ["ScratchFixture"]);
      const guidance = { ...catalogComponentGuidance(entries), utilities: [] };
      assert.equal((await validateCatalogExampleAdmission(guidance)).examples, 1);
      assert.deepEqual(catalogFamilyProbes(entries), { "family/scratch": { text: "Scratch" } });
      assert.equal(catalogDirectoryPlacements(entries)["family/scratch"].section, "Data display");
      assert.ok(renderCatalogPrivateBarrel(rows).includes('export { ScratchFixture } from "./scratch";'));
      assert.ok(renderCatalogSidecarRegistry(rows, root).includes('from "./scratch.catalog";'));
      const missing = { ...entries[0], probe: undefined };
      assert.throws(() => catalogFamilyProbes([missing]), /family\\/scratch/u);
      assert.throws(() => catalogComponentGuidance([entries[0], entries[0]]), /duplicate catalog family/u);
      assert.throws(() => catalogComponentGuidance([{ facts: entries[0].facts, example: "ignored" }]), /example\\/probe requires a family/u);
      assert.throws(() => catalogDirectoryPlacements([{ facts: { ScratchFixture: { description: "Fixture.", guidance: "Use it.", section: "Data dispaly" } } }]), /unknown catalog directory section/u);
      assert.throws(() => catalogComponentExports([{ facts: { ScratchFixture: { description: "Fixture.", guidance: "Use it.", publicOrderAfter: "Missing" } } }]), /ordering target is absent/u);
      console.log("two-file-sidecar-ok");
    } finally { rmSync(root, { recursive: true, force: true }); }
  `);
  expectOk("two-file-catalog-component-and-derived-projections", kernel);
  assert.match(kernel.stdout, /two-file-sidecar-ok/u);
}

// A full generator run loads the catalog Program (~17 s) and then builds the knowledge (~7 s). One
// process loads the Program once and serves the live `--check`, the stale-output `--check` (both
// through `main`'s catalogProgram parameter) and the checks below that inspect the Program directly.
const STALE_OUTPUT = join(TEST_ROOT, "stale-knowledge.gen.ts");
writeFileSync(STALE_OUTPUT, `${readFileSync(OUTPUT, "utf8")}\n`);
const liveKernel = runKernel(`
    import assert from "node:assert/strict";
    import * as ts from "@typescript/typescript6";
    import { format } from "node:util";
    import { buildSolidCatalogKnowledge, loadCatalogProgram, main, publicValueExportsOf, Refusal, validateCatalogRemovalCensus, validateExampleTypes, validatePublicSurfaceClassification } from ${JSON.stringify(GENERATOR)};
    import { solidCatalogGuidance } from ${JSON.stringify(GUIDANCE)};
    import { readFileSync } from "node:fs";
    import { dirname, join } from "node:path";
    import { CATALOG_REMOVAL_CENSUS } from ${JSON.stringify(PUBLIC_SURFACE)};
    import { CATALOG_PUBLIC_SURFACE } from ${JSON.stringify(join(REPO, "packages/catalog/src/solid-roster/catalog-surface.ts"))};
    const catalogRoot = join(${JSON.stringify(REPO)}, "packages/catalog");
    const loaded = loadCatalogProgram(catalogRoot);
    const runMain = async (argv) => {
      const stdout = [];
      const stderr = [];
      const { log, error } = console;
      console.log = (...args) => { stdout.push(format(...args) + "\\n"); };
      console.error = (...args) => { stderr.push(format(...args) + "\\n"); };
      try {
        const status = await main(argv, loaded);
        return { status, stdout: stdout.join(""), stderr: stderr.join("") };
      } finally {
        console.log = log;
        console.error = error;
      }
    };
    const fresh = await runMain(["--check"]);
    const stale = await runMain(["--check", "--output", ${JSON.stringify(STALE_OUTPUT)}]);
    console.log("live-generator-results " + JSON.stringify({ fresh, stale }));
    {
      const configPath = ts.findConfigFile(catalogRoot, ts.sys.fileExists.bind(ts.sys), "tsconfig.json");
      const configFile = ts.readConfigFile(configPath, ts.sys.readFile.bind(ts.sys));
      const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, catalogRoot, undefined, configPath);
      assert.equal(loaded.program.getCompilerOptions().jsx, parsed.options.jsx);
      assert.deepEqual(loaded.program.getCompilerOptions().paths, parsed.options.paths);
      assert.equal(loaded.parsed.options.jsx, parsed.options.jsx);
      console.log("tsconfig-ok", parsed.options.jsx, JSON.stringify(parsed.options.paths));
    }
    {
      const withExample = (source) => ({
        ...solidCatalogGuidance,
        entries: [{ ...solidCatalogGuidance.entries[0], id: "example/type-probe", examples: [source] }],
      });
      assert.throws(() => validateExampleTypes(loaded, withExample('export const value: number = "wrong";')),
        (error) => error instanceof Refusal && /example does not typecheck: example\\/type-probe\\[0\\]/u.test(error.message));
      assert.throws(() => validateExampleTypes(loaded, withExample('export const value = <div>;')),
        (error) => error instanceof Refusal && /example does not typecheck: example\\/type-probe\\[0\\]/u.test(error.message));
      validateExampleTypes(loaded, withExample('import { Button } from "karst/catalog"; export function Probe() { return <Button>Valid</Button>; }'));
      console.log("virtual-example-diagnostics-ok");
    }
    {
      const validate = (classification) => validatePublicSurfaceClassification({
        checker: loaded.checker,
        productionEntry: loaded.entry,
        publicEntry: loaded.publicEntry,
        classification,
      });
      validate(CATALOG_PUBLIC_SURFACE);
      validateCatalogRemovalCensus();
      assert.equal(CATALOG_REMOVAL_CENSUS.activeAliasSites.length, 0);
      assert.equal(CATALOG_REMOVAL_CENSUS.activeAliasConfigSites.length, 0);
      assert.equal(CATALOG_REMOVAL_CENSUS.retiredSolidSites.length, 0);
      const catalogPackage = JSON.parse(readFileSync(join(${JSON.stringify(REPO)}, "packages/catalog/package.json"), "utf8"));
      assert.equal(catalogPackage.exports["./solid"], undefined);
      assert.equal(catalogPackage.exports["./internal/catalog-style-contract"], undefined);
      const packedCatalog = readFileSync(join(${JSON.stringify(REPO)}, "packages/karst/src/exports/catalog.ts"), "utf8");
      for (const name of [...CATALOG_PUBLIC_SURFACE.components, ...CATALOG_PUBLIC_SURFACE.utilities.map((row) => row.exportName)]) {
        assert.match(packedCatalog, new RegExp("\\\\b" + name + "\\\\b", "u"), name);
      }
      assert.equal(CATALOG_REMOVAL_CENSUS.retiredThemeSites.length, 1);
      assert.deepEqual(CATALOG_REMOVAL_CENSUS.styleThemeInputIdentitySites.map((row) => row.disposition),
        ["catalog-contract-theme-pin", "catalog-contract-theme-pin", "catalog-contract-theme-pin",
          "catalog-contract-theme-pin", "retained-negative-control"]);
      const refuse = (name, mutate, pattern) => {
        const classification = structuredClone(CATALOG_PUBLIC_SURFACE);
        mutate(classification);
        assert.throws(() => validate(classification), (error) => {
          assert.ok(error instanceof Refusal, name);
          assert.match(error.message, pattern, name);
          return true;
        });
      };
      refuse("missing", (c) => { c.components.shift(); }, /production runtime classification mismatch/u);
      refuse("extra", (c) => { c.components.push("NotACatalogExport"); }, /not in the production UI closure/u);
      refuse("duplicate", (c) => { c.components.push(c.components[0]); }, /duplicate public-surface classification/u);
      refuse("wrong-classification", (c) => {
        c.components = c.components.filter((name) => name !== "Button");
        c.utilities.push({ exportName: "Button", kind: "callable", reason: "wrong" });
      }, /component classification mismatch/u);
      refuse("wrong-utility-kind", (c) => { c.utilities.find((row) => row.exportName === "cn").kind = "value"; }, /public utility kind is wrong/u);
      console.log("public-surface-ok", CATALOG_PUBLIC_SURFACE.components.length, CATALOG_PUBLIC_SURFACE.utilities.length);
    }
    {
      const base = solidCatalogGuidance;
      const refuse = (name, mutate, pattern) => {
        const guidance = structuredClone(base);
        mutate(guidance);
        try {
          buildSolidCatalogKnowledge({ checker: loaded.checker, entry: loaded.entry, guidance });
          throw new Error(\`\${name} should have refused\`);
        } catch (error) {
          assert.ok(error instanceof Refusal, \`\${name}: \${error}\`);
          assert.match(error.message, pattern, name);
          console.log("refused", name);
        }
      };
      refuse("duplicate-export", (g) => { g.components[1].exportName = "Button"; }, /duplicate export classification|component entry API does not equal/u);
      refuse("duplicate-utility", (g) => { g.utilities.push({ ...g.utilities[0] }); }, /duplicate export classification/u);
      refuse("missing-selected-utility", (g) => { g.utilities = g.utilities.filter((row) => row.exportName !== "cn"); }, /authored utility guidance mismatch/u);
      refuse("component-and-utility", (g) => { g.utilities[0].exportName = "Button"; }, /classified twice \\(component and utility\\)/u);
      refuse("missing-runtime-export", (g) => { g.components[0].exportName = "NotASliceExport"; }, /classified export is not a runtime export: NotASliceExport/u);
      refuse("empty-component-set", (g) => { g.components = []; }, /empty component set|authored component guidance mismatch/u);
      refuse("unknown-ancestor", (g) => { g.components.find((row) => row.exportName === "DialogTrigger").family.ancestors = ["Missing"]; }, /unknown composition ancestor/u);
      refuse("self-ancestor", (g) => { g.components.find((row) => row.exportName === "DialogTrigger").family.ancestors = ["DialogTrigger"]; }, /composition ancestor is self/u);
      refuse("part-without-ancestor", (g) => { delete g.components.find((row) => row.exportName === "DialogTrigger").family.ancestors; }, /part composition has no ancestors/u);
      refuse("root-with-ancestors", (g) => { g.components.find((row) => row.exportName === "Dialog").family.ancestors = ["DialogTrigger"]; }, /standalone or root composition carries ancestors/u);
      refuse("standalone-ancestor", (g) => { g.components.find((row) => row.exportName === "DialogTrigger").family.ancestors = ["Button"]; }, /composition ancestor is standalone/u);
      refuse("example-use-unknown", (g) => { g.entries.find((row) => row.id === "example/dialog-minimal").apiExports = ["Button", "Missing"]; }, /example uses do not equal imports/u);
      refuse("duplicate-example-use", (g) => { g.entries.find((row) => row.id === "example/dialog-minimal").apiExports = ["Button", "Button"]; }, /duplicate example use/u);
      refuse("example-import-mismatch", (g) => {
        const row = g.entries.find((entry) => entry.id === "example/dialog-minimal");
        row.examples = [row.examples[0].replace("Button, ", "")];
      }, /example imports do not equal apiExports/u);
      {
        const guidance = structuredClone(base);
        guidance.entries.find((entry) => entry.id === "family/dialog").examples = [
          'import { Button, Dialog } from "karst/catalog";\\nexport function DialogExample() { return <Dialog><Button>Open</Button></Dialog>; }',
        ];
        buildSolidCatalogKnowledge({ checker: loaded.checker, entry: loaded.entry, guidance });
        console.log("accepted family-minimal-subset-helper");
      }
      refuse("family-example-unknown-import", (g) => {
        g.entries.find((entry) => entry.id === "family/dialog").examples = [
          'import { Dialog, Missing } from "karst/catalog";\\nexport function DialogExample() { return <Dialog />; }',
        ];
      }, /family example imports unknown catalog export/u);
      refuse("family-example-duplicate-import", (g) => {
        g.entries.find((entry) => entry.id === "family/dialog").examples = [
          'import { Dialog, Dialog as OtherDialog } from "karst/catalog";\\nexport function DialogExample() { return <Dialog />; }',
        ];
      }, /family example has duplicate catalog import/u);
      refuse("family-example-root-missing", (g) => {
        g.entries.find((entry) => entry.id === "family/dialog").examples = [
          'import { Button } from "karst/catalog";\\nexport function DialogExample() { return <Button>Open</Button>; }',
        ];
      }, /family example omits family root/u);
      refuse("cyclic-ancestor", (g) => {
        g.components.find((row) => row.exportName === "Dialog").family = { entry: "family/dialog", role: "part", ancestors: ["DialogTrigger"] };
        g.components.find((row) => row.exportName === "DialogTrigger").family.ancestors = ["Dialog"];
      }, /composition cycle|standalone or root composition carries ancestors/u);
    }
`);
const liveResults = liveKernel.stdout
  .split("\n")
  .find((line) => line.startsWith("live-generator-results "));
if (liveResults === undefined) expectOk("live-generator", liveKernel);
assert.ok(liveResults, `live generator results:\n${liveKernel.stdout}\n${liveKernel.stderr}`);
const live = JSON.parse(liveResults.slice("live-generator-results ".length));
const freshCheck = live.fresh;
expectOk("fresh-check", freshCheck);
assert.match(
  freshCheck.stdout,
  new RegExp(`knowledge id b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}`, "u"),
);
assert.match(freshCheck.stdout, /up to date/u);
const freshCheckId = freshCheck.stdout.match(KNOWLEDGE_ID_PATTERN)?.[1];
assert.ok(freshCheckId, "fresh check prints its knowledge id");
const freshCheckedOutput = readFileSync(OUTPUT, "utf8");

{
  const kernel = liveKernel;
  expectOk("typescript-owns-tsconfig", kernel);
  assert.match(kernel.stdout, /tsconfig-ok/u);
  assert.match(kernel.stdout, /virtual-example-diagnostics-ok/u);
  expectOk("complete-public-surface-census-refusals", kernel);
  assert.match(kernel.stdout, /public-surface-ok/u);
  expectOk("guidance-hostiles", kernel);
  assert.match(kernel.stdout, /refused duplicate-export/u);
  assert.match(kernel.stdout, /accepted family-minimal-subset-helper/u);
  assert.match(kernel.stdout, /refused family-example-root-missing/u);
  assert.match(kernel.stdout, /refused cyclic-ancestor/u);
}

{
  const kernel = runKernel(`
    import assert from "node:assert/strict";
    import { mkdirSync, rmSync, writeFileSync } from "node:fs";
    import { dirname, join } from "node:path";
    import { Refusal, validateCatalogRemovalCensus } from ${JSON.stringify(GENERATOR)};
    const root = join(${JSON.stringify(TEST_ROOT)}, "removal-census");
    const write = (path, text) => {
      const absolute = join(root, path);
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, text);
    };
    const census = {
      scanRoots: ["packages"],
      scannerExclusions: [],
      activeAliasSites: [],
      activeAliasConfigSites: [],
      retiredSolidSites: [{ path: "packages/deferred.ts", disposition: "stage3a-project-package-cut" }],
      retiredThemeSites: [],
      styleThemeInputIdentitySites: [],
      absentPhysicalGeneratedVirtualPaths: ["packages/catalog/theme.css"],
    };
    const refuses = (label, run) => assert.throws(run, (error) => {
      assert.ok(error instanceof Refusal, label);
      assert.match(error.message, /removal census/u, label);
      return true;
    });
    try {
      write("packages/deferred.ts", 'import { Button } from "@karst/catalog/solid";\\n');
      write("packages/catalog/tsconfig.json", '{}\\n');
      validateCatalogRemovalCensus(root, census);
      write("packages/unrecorded.ts", 'import { Dialog } from "@karst/catalog/solid";\\n');
      refuses("unrecorded solid consumer", () => validateCatalogRemovalCensus(root, census));
      rmSync(join(root, "packages/unrecorded.ts"));
      write("packages/catalog/src/solid/planted.ts", 'import x from "~/x";\\n');
      refuses("unrecorded active alias", () => validateCatalogRemovalCensus(root, census));
      rmSync(join(root, "packages/catalog/src"), { recursive: true, force: true });
      write("packages/catalog/tsconfig.json", '{"compilerOptions":{"paths":{"~/*":["src/solid/*"]}}}\\n');
      refuses("unrecorded alias config", () => validateCatalogRemovalCensus(root, census));
      write("packages/catalog/tsconfig.json", '{}\\n');
      write("packages/theme-consumer.css", '@import "@karst/catalog/theme.css";\\n');
      refuses("unrecorded theme consumer", () => validateCatalogRemovalCensus(root, census));
      rmSync(join(root, "packages/theme-consumer.css"));
      write("packages/style.ts", 'export const themeBytes = new Uint8Array();\\n');
      refuses("unrecorded style theme identity", () => validateCatalogRemovalCensus(root, census));
      rmSync(join(root, "packages/style.ts"));
      write("packages/catalog/theme.css", ':root {}\\n');
      refuses("returned physical theme", () => validateCatalogRemovalCensus(root, census));
      console.log("removal-census-reverse-complete");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  `);
  expectOk("reverse-complete-removal-census", kernel);
  assert.match(kernel.stdout, /removal-census-reverse-complete/u);
}

{
  const knowledge = loadGenerated();
  scenarioCount += 1;
  assert.equal(knowledge.schema, "solid-catalog-knowledge-v1");
  assert.match(knowledge.id, new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`, "u"));
  assert.equal(knowledge.packageSpecifier, "karst/catalog");
  const runtimeUtilityNames = knowledge.runtime.utilities.map((row) => row.exportName);
  assert.deepEqual(
    runtimeUtilityNames,
    PUBLIC_UTILITY_EXPORTS.map((row) => row.exportName).sort(),
    "generated runtime utilities must exactly match the sorted classified public roster",
  );
  assert.ok(!knowledge.runtime.components.some((row) => row.exportName === "cn"));
  assert.equal(
    knowledge.runtime.components.find((row) => row.exportName === "Button")?.family,
    undefined,
  );
  assert.deepEqual(
    knowledge.runtime.components.find((row) => row.exportName === "Dialog")?.family,
    {
      entry: "family/dialog",
      role: "root",
    },
  );
  const buttonPublicProps =
    knowledge.api.declarations.find((row) => row.id === "ButtonPublicProps")?.text ?? "";
  assert.match(
    buttonPublicProps,
    /PolymorphicProps/u,
    "ButtonPublicProps must preserve the complete polymorphic type",
  );
  assert.match(
    buttonPublicProps,
    /ButtonProps/u,
    "ButtonPublicProps must retain the catalog-owned prop source",
  );
  const buttonProps =
    knowledge.api.declarations.find((row) => row.id === "ButtonPropDetails")?.text ?? "";
  for (const token of [
    "variant?",
    '"default"',
    '"destructive"',
    '"outline"',
    '"secondary"',
    '"ghost"',
    '"link"',
    "size?",
    '"sm"',
    '"lg"',
    '"icon"',
    "ref?",
    "as?",
    "children?",
    "disabled?",
  ]) {
    assert.ok(
      buttonProps.includes(token),
      `Button public props must include ${token}\n${buttonProps}`,
    );
  }
  const dialogProps =
    knowledge.api.declarations.find((row) => row.id === "DialogPropDetails")?.text ?? "";
  assert.ok(
    dialogProps.includes("onOpenChange?"),
    `Dialog must expose onOpenChange\n${dialogProps}`,
  );
  const contentProps =
    knowledge.api.declarations.find((row) => row.id === "DialogContentPropDetails")?.text ?? "";
  assert.ok(contentProps.includes("ref?"), `DialogContent must expose ref\n${contentProps}`);
  assert.ok(
    contentProps.includes("onEscapeKeyDown?"),
    `DialogContent must expose onEscapeKeyDown\n${contentProps}`,
  );
  assert.match(
    knowledge.api.declarations.find((row) => row.id === "DialogTriggerPublicProps")?.text ?? "",
    /PolymorphicProps/u,
    "DialogTriggerPublicProps must retain standard attributes, events, children and ref through PolymorphicProps",
  );
  const cn = knowledge.api.declarations.find((row) => row.id === "cn")?.text ?? "";
  assert.match(cn, /ClassValue/u, `cn must keep its typed rest parameter\n${cn}`);
  let sourceAnyDeclarations = 0;
  for (const row of knowledge.api.declarations) {
    assert.doesNotMatch(row.text, /\.\.\.\s*\d+\s+more/u, `${row.id} must not truncate`);
    assert.doesNotMatch(
      row.text,
      /import\(["'](?:\.{1,2}\/|\/)/u,
      `${row.id} must not leak a private relative path`,
    );
    assert.doesNotMatch(
      row.text,
      /solid\/(?:vendor|ui)\//u,
      `${row.id} must not leak copied source layout`,
    );
    if (/\bany\b/u.test(row.text)) sourceAnyDeclarations += 1;
  }
  assert.ok(sourceAnyDeclarations > 0, "checker-reported source/upstream any must be preserved");
  for (const row of knowledge.api.exports) {
    for (const id of row.declarationIds) {
      assert.ok(
        knowledge.api.declarations.some((declaration) => declaration.id === id),
        `${row.exportName} depends on missing ${id}`,
      );
    }
  }
  assert.equal(
    knowledge.api.declarations.filter((row) => row.id === "cn").length,
    1,
    "cn has one declaration origin",
  );
  assert.equal(
    knowledge.runtime.utilities.filter((row) => row.exportName === "cn").length,
    1,
    "cn has one utility origin",
  );
  for (const name of knowledge.api.exports.map((row) => row.exportName)) {
    const entry = knowledge.entries.find((row) => (row.apiExports ?? []).includes(name));
    assert.ok(entry, `${name} must resolve a concise description`);
    assert.ok(entry.description.length > 0, `${name} description is empty`);
  }
  const family = knowledge.entries.find((row) => row.id === "family/dialog");
  assert.ok(family, "family/dialog entry");
  const dialogExample = knowledge.entries.find((row) => row.id === "example/dialog-minimal");
  assert.match(dialogExample?.examples[0] ?? "", /DialogTrigger as=\{Button\}/u);
  assert.deepEqual(family.apiExports, [
    "Dialog",
    "DialogContent",
    "DialogDescription",
    "DialogFooter",
    "DialogHeader",
    "DialogTitle",
    "DialogTrigger",
  ]);
  assert.ok(
    !("family" in { components: knowledge.runtime.components.map((row) => row.exportName) }),
  );
  const buttonExport = knowledge.api.exports.find((row) => row.exportName === "Button");
  assert.ok(Array.isArray(buttonExport?.props), "components supply a props array");
  const buttonPropNames = buttonExport.props.map((row) => row.name);
  assert.ok(buttonPropNames.includes("variant"), "local Button variant is kept");
  assert.ok(buttonPropNames.includes("class"), "locally redeclared Button class is kept");
  assert.ok(buttonPropNames.includes("as"), "Kobalte polymorphic as is kept");
  assert.ok(!buttonPropNames.includes("onClick"), "generic Button onClick is excluded");
  const variant = buttonExport.props.find((row) => row.name === "variant");
  assert.equal(variant.optional, true);
  assert.match(variant.type, /"default"/u);
  assert.match(variant.type, /"ghost"/u);
  const propKind = (name) => buttonExport.props.find((row) => row.name === name);
  assert.equal(
    propKind("disabled").kind,
    "boolean",
    "optional boolean classifies after dropping undefined",
  );
  assert.equal("values" in propKind("disabled"), false, "only enums carry values");
  assert.equal(propKind("size").kind, "enum");
  assert.deepEqual(
    propKind("size").values,
    ["default", "icon", "icon-lg", "icon-sm", "icon-xs", "lg", "sm", "xs"],
    "enum values are sorted bytewise",
  );
  assert.equal(propKind("class").kind, "other");
  assert.equal(propKind("children").kind, "other");
  assert.ok(
    knowledge.api.exports.some((row) => (row.props ?? []).some((prop) => prop.kind === "number")),
    "some component prop classifies as number",
  );
  const tableExport = knowledge.api.exports.find((row) => row.exportName === "Table");
  assert.deepEqual(
    tableExport?.props.map((row) => row.name),
    ["children"],
    "Table exposes its catalog-authored layout children",
  );
  assert.equal(tableExport.props[0].optional, true);
  const contentExport = knowledge.api.exports.find((row) => row.exportName === "DialogContent");
  const contentPropNames = contentExport.props.map((row) => row.name);
  assert.ok(
    contentPropNames.includes("onEscapeKeyDown"),
    "inherited Kobalte DialogContent props are kept",
  );
  assert.ok(contentPropNames.includes("class"), "locally redeclared DialogContent class is kept");
  assert.ok(!contentPropNames.includes("onClick"), "generic DialogContent onClick is excluded");
  const cnExport = knowledge.api.exports.find((row) => row.exportName === "cn");
  assert.equal("props" in cnExport, false, "utilities omit the props field");
  const names = buttonExport.props.map((row) => row.name);
  assert.deepEqual(
    names,
    [...names].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right))),
  );
  for (const row of knowledge.api.exports) {
    for (const prop of row.props ?? []) {
      assert.doesNotMatch(
        prop.type,
        /\.\.\.\s*\d+\s+more/u,
        `${row.exportName}.${prop.name} must not truncate`,
      );
      assert.doesNotMatch(
        prop.type,
        /import\(["'](?:\.{1,2}\/|\/)/u,
        `${row.exportName}.${prop.name} must not leak a private path`,
      );
      assert.doesNotMatch(
        prop.type,
        /solid\/vendor/u,
        `${row.exportName}.${prop.name} must not leak copied source layout`,
      );
    }
  }
  console.log(`  case ${scenarioCount} complete-api-abi-descriptions: present`);
}

{
  const original = readFileSync(OUTPUT, "utf8");
  const stale = live.stale;
  expectRefusal("output-not-an-input-stale-check", stale, /knowledge is stale/u);
  const staleId = stale.stdout.match(KNOWLEDGE_ID_PATTERN)?.[1];
  assert.equal(staleId, freshCheckId, "mutating generated output must not move the knowledge id");
  // fresh-check proved `freshCheckedOutput` is the generator's output, so byte identity with it is
  // the verdict a second live `--check` would reach.
  scenarioCount += 1;
  assert.equal(original, freshCheckedOutput, "live output changed after fresh-check");
  assert.equal(
    readFileSync(OUTPUT, "utf8"),
    original,
    "stale-output control must not mutate the live tree",
  );
  console.log(`  case ${scenarioCount} live-output-unchanged: bytes unchanged`);
}

{
  const kernel = runKernel(`
    import assert from "node:assert/strict";
    import { mkdirSync, rmSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    import * as ts from "@typescript/typescript6";
    import { buildSolidCatalogKnowledge } from ${JSON.stringify(GENERATOR)};
    const root = join(${JSON.stringify(TEST_ROOT)}, "type-id");
    mkdirSync(root, { recursive: true });
    const file = join(root, "index.ts");
    const guidance = {
      components: [
        { exportName: "Button", entry: "component/button" },
        { exportName: "Dialog", entry: "component/dialog", family: { entry: "family/dialog", role: "root" } },
        { exportName: "DialogContent", entry: "component/dialog-content", family: { entry: "family/dialog", role: "part", ancestors: ["Dialog"] } },
        { exportName: "DialogTrigger", entry: "component/dialog-trigger", family: { entry: "family/dialog", role: "part", ancestors: ["Dialog"] } },
      ],
      utilities: [{ exportName: "cn", entry: "utility/cn" }],
      entries: [
        { id: "component/button", kind: "component", title: "Button", description: "Button.", apiExports: ["Button"], relatedEntries: [], guidance: "Use Button.", examples: [] },
        { id: "component/dialog", kind: "component", title: "Dialog", description: "Dialog.", apiExports: ["Dialog"], relatedEntries: ["family/dialog"], guidance: "Use Dialog.", examples: [] },
        { id: "component/dialog-content", kind: "component", title: "DialogContent", description: "Dialog content.", apiExports: ["DialogContent"], relatedEntries: ["family/dialog"], guidance: "Use content.", examples: [] },
        { id: "component/dialog-trigger", kind: "component", title: "DialogTrigger", description: "Dialog trigger.", apiExports: ["DialogTrigger"], relatedEntries: ["family/dialog"], guidance: "Use trigger.", examples: [] },
        { id: "family/dialog", kind: "family", title: "Dialog", description: "Dialog family.", apiExports: ["Dialog", "DialogContent", "DialogTrigger"], relatedEntries: ["component/dialog", "component/dialog-content", "component/dialog-trigger"], guidance: "Compose dialog.", examples: [] },
        { id: "utility/cn", kind: "utility", title: "cn", description: "Class merge.", apiExports: ["cn"], relatedEntries: [], guidance: "Use cn.", examples: [] },
      ],
    };
    const classification = {
      components: ["Button", "Dialog", "DialogContent", "DialogTrigger"],
      utilities: [{ exportName: "cn", kind: "callable", reason: "fixture" }],
      privateRuntime: [],
    };
    const build = (variant) => {
      writeFileSync(file, \`export const Button = (props: { variant?: "default" | "\${variant}"; ref?: object }) => props;\\nexport const Dialog = (props: { children?: unknown }) => props;\\nexport const DialogContent = (props: { children?: unknown }) => props;\\nexport const DialogTrigger = (props: { children?: unknown }) => props;\\nexport function cn(...inputs: string[]) { return inputs.join(" "); }\\n\`);
      const options = { strict: true, noEmit: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
      const program = ts.createProgram({ rootNames: [file], options });
      const diagnostics = ts.getPreEmitDiagnostics(program);
      assert.deepEqual(diagnostics, []);
      return buildSolidCatalogKnowledge({ checker: program.getTypeChecker(), entry: program.getSourceFile(file), guidance, classification });
    };
    try {
      const first = build("ghost");
      const second = build("destructive");
      assert.notEqual(first.id, second.id, "a TypeScript public-type change must move the canonical id");
      assert.match(second.api.declarations.find((row) => row.id === "ButtonPropDetails").text, /destructive/u);
      console.log("type-id-moves", first.id, second.id);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  `);
  expectOk("typescript-public-surface-moves-id", kernel);
}

{
  // The checker orders union members by type id, its first-creation order. Checking the file that
  // uses the literals first (as a checker queried in another order can) reverses that order; the
  // knowledge must not change.
  const kernel = runKernel(`
    import assert from "node:assert/strict";
    import { mkdirSync, rmSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    import * as ts from "@typescript/typescript6";
    import { buildSolidCatalogKnowledge } from ${JSON.stringify(GENERATOR)};
    const root = join(${JSON.stringify(TEST_ROOT)}, "union-order");
    mkdirSync(root, { recursive: true });
    const entryFile = join(root, "index.ts");
    const probeFile = join(root, "probe.ts");
    writeFileSync(entryFile, 'export const Button = (props: { tone?: "alpha" | "beta" | "gamma"; onPick?: (value: "alpha" | "gamma") => void; ref?: object }) => props;\\n');
    writeFileSync(probeFile, 'export const probe = ["gamma", "beta", "alpha"] as const;\\n');
    const guidance = {
      components: [{ exportName: "Button", entry: "component/button" }],
      utilities: [],
      entries: [{ id: "component/button", kind: "component", title: "Button", description: "Button.", apiExports: ["Button"], relatedEntries: [], guidance: "Use Button.", examples: [] }],
    };
    const classification = { components: ["Button"], utilities: [], privateRuntime: [] };
    const build = (checkOrder) => {
      const options = { strict: true, noEmit: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
      const program = ts.createProgram({ rootNames: [entryFile, probeFile], options });
      for (const file of checkOrder) assert.deepEqual(program.getSemanticDiagnostics(program.getSourceFile(file)), []);
      const checker = program.getTypeChecker();
      const entry = program.getSourceFile(entryFile);
      const button = checker.getExportsOfModule(checker.getSymbolAtLocation(entry))[0];
      const props = checker.getTypeOfSymbolAtLocation(button, entry).getCallSignatures()[0].getParameters()[0];
      const tone = checker.getTypeOfSymbolAtLocation(props, entry).getProperty("tone");
      const checkerText = checker.typeToString(checker.getTypeOfSymbolAtLocation(tone, entry));
      return { checkerText, knowledge: buildSolidCatalogKnowledge({ checker, entry, guidance, classification }) };
    };
    try {
      const entryFirst = build([entryFile, probeFile]);
      const probeFirst = build([probeFile, entryFile]);
      assert.notEqual(entryFirst.checkerText, probeFirst.checkerText, "fixture must make the checker's union order differ");
      assert.deepEqual(probeFirst.knowledge, entryFirst.knowledge);
      const details = entryFirst.knowledge.api.declarations.find((row) => row.id === "ButtonPropDetails").text;
      assert.match(details, /tone\\?: "alpha" \\| "beta" \\| "gamma" \\| undefined;/u);
      assert.match(details, /onPick\\?: \\(\\(value: "alpha" \\| "gamma"\\) => void\\) \\| undefined;/u);
      console.log("union-order", entryFirst.checkerText, "|", probeFirst.checkerText);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  `);
  expectOk("union-order-independent-of-checker", kernel);
}

{
  // A mapped type (\`Omit\`) lists its properties and its index signatures (one per template-literal
  // key) in the type-id order of its \`keyof\` union. The props alias is not accessible from the
  // entry, so the checker prints the literal. Querying the checker in another order (the warm
  // \`dev --watch\` program) must reorder neither.
  const kernel = runKernel(`
    import assert from "node:assert/strict";
    import { mkdirSync, rmSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    import * as ts from "@typescript/typescript6";
    import { buildSolidCatalogKnowledge } from ${JSON.stringify(GENERATOR)};
    const root = join(${JSON.stringify(TEST_ROOT)}, "indexed-property-order");
    mkdirSync(root, { recursive: true });
    const entryFile = join(root, "index.ts");
    const buttonFile = join(root, "button.ts");
    const probeFile = join(root, "probe.ts");
    writeFileSync(entryFile, 'export { Button } from "./button";\\n');
    writeFileSync(buttonFile, 'type Component<P> = (props: P) => unknown;\\ntype Base = { [key: \`data-\${string}\`]: string | undefined; [key: \`aria-\${string}\`]: string | undefined; alpha?: string; beta?: string; gamma?: string; drop?: string };\\ntype ButtonProps = Omit<Base, "drop">;\\nexport const Button: Component<ButtonProps> = (props) => props;\\n');
    writeFileSync(probeFile, 'export type AriaProbe = \`aria-\${string}\`;\\nexport const probe = ["gamma", "beta", "alpha"] as const;\\n');
    const guidance = {
      components: [{ exportName: "Button", entry: "component/button" }],
      utilities: [],
      entries: [{ id: "component/button", kind: "component", title: "Button", description: "Button.", apiExports: ["Button"], relatedEntries: [], guidance: "Use Button.", examples: [] }],
    };
    const classification = { components: ["Button"], utilities: [], privateRuntime: [] };
    const build = (checkOrder) => {
      const options = { strict: true, noEmit: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
      const program = ts.createProgram({ rootNames: [entryFile, probeFile], options });
      for (const file of checkOrder) assert.deepEqual(program.getSemanticDiagnostics(program.getSourceFile(file)), []);
      const checker = program.getTypeChecker();
      const entry = program.getSourceFile(entryFile);
      const button = checker.getExportsOfModule(checker.getSymbolAtLocation(entry))[0];
      const props = checker.getTypeOfSymbolAtLocation(button, entry).getCallSignatures()[0].getParameters()[0];
      const propsType = checker.getTypeOfSymbolAtLocation(props, entry);
      const checkerOrder = [
        ...checker.getIndexInfosOfType(propsType).map((info) => checker.typeToString(info.keyType)),
        ...propsType.getProperties().map((property) => property.getName()),
      ].join(",");
      return { checkerOrder, knowledge: buildSolidCatalogKnowledge({ checker, entry, guidance, classification }) };
    };
    try {
      const buttonFirst = build([buttonFile, probeFile]);
      const probeFirst = build([probeFile, buttonFile]);
      assert.notEqual(buttonFirst.checkerOrder.split(",").slice(0, 2).join(), probeFirst.checkerOrder.split(",").slice(0, 2).join(), "fixture must make the checker's index signature order differ");
      assert.notEqual(buttonFirst.checkerOrder.split(",").slice(2).join(), probeFirst.checkerOrder.split(",").slice(2).join(), "fixture must make the checker's property order differ");
      const publicProps = (built) => built.knowledge.api.declarations.find((row) => row.id === "ButtonPublicProps").text;
      assert.equal(publicProps(probeFirst), publicProps(buttonFirst));
      assert.deepEqual(probeFirst.knowledge, buttonFirst.knowledge);
      assert.match(publicProps(buttonFirst), /= \\{ \\[x: \`aria-\\$\\{string\\}\`\\]: string \\| undefined; \\[x: \`data-\\$\\{string\\}\`\\]: string \\| undefined; alpha\\?: string \\| undefined; beta\\?: string \\| undefined; gamma\\?: string \\| undefined; \\};/u);
      console.log("indexed-property-order", buttonFirst.checkerOrder, "|", probeFirst.checkerOrder);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  `);
  expectOk("indexed-property-order-independent-of-checker", kernel);
}

{
  const kernel = runKernel(`
    import assert from "node:assert/strict";
    import { mkdirSync, rmSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    import * as ts from "@typescript/typescript6";
    import { buildSolidCatalogKnowledge, Refusal } from ${JSON.stringify(GENERATOR)};
    const root = join(${JSON.stringify(REPO)}, "packages/catalog/.tmp-public-closure");
    mkdirSync(root, { recursive: true });
    const privateFile = join(root, "private.ts");
    const entryFile = join(root, "index.ts");
    writeFileSync(privateFile, "export interface InternalProps { payload: any; nested?: { label: string } }\\nexport const Widget = (props: InternalProps) => props;\\n");
    writeFileSync(entryFile, "export { Widget } from './private';\\nexport const tokens = { spacing: 4, tone: 'accent' } as const;\\n");
    const guidance = {
      components: [{ exportName: "Widget", entry: "component/widget" }],
      utilities: [{ exportName: "tokens", entry: "utility/tokens" }],
      entries: [
        { id: "component/widget", kind: "component", title: "Widget", description: "Fixture widget.", apiExports: ["Widget"], relatedEntries: [], guidance: "Use it.", examples: [] },
        { id: "utility/tokens", kind: "utility", title: "tokens", description: "Fixture values.", apiExports: ["tokens"], relatedEntries: [], guidance: "Read them.", examples: [] },
      ],
    };
    const classification = {
      components: ["Widget"],
      utilities: [{ exportName: "tokens", kind: "value", reason: "fixture" }],
      privateRuntime: [],
    };
    try {
      const options = { strict: true, noEmit: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
      const program = ts.createProgram({ rootNames: [entryFile, privateFile], options });
      assert.deepEqual(ts.getPreEmitDiagnostics(program), []);
      const checker = program.getTypeChecker();
      const entry = program.getSourceFile(entryFile);
      const knowledge = buildSolidCatalogKnowledge({ checker, entry, guidance, classification });
      const text = knowledge.api.declarations.map((row) => row.text).join("\\n");
      assert.match(text, /payload: any/u, "source-authored any survives");
      assert.match(knowledge.api.declarations.find((row) => row.id === "tokens").text, /readonly spacing: 4/u);
      assert.doesNotMatch(text, /import\\(["']\\.\\//u);
      const original = checker.typeToTypeNode;
      checker.typeToTypeNode = () => undefined;
      assert.throws(
        () => buildSolidCatalogKnowledge({ checker, entry, guidance, classification }),
        (error) => error instanceof Refusal && /failed to render public type/u.test(error.message),
      );
      checker.typeToTypeNode = original;
      checker.typeToTypeNode = () => ts.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
      assert.throws(
        () => buildSolidCatalogKnowledge({ checker, entry, guidance, classification }),
        (error) => error instanceof Refusal && /rendered precise public type as any/u.test(error.message),
      );
      checker.typeToTypeNode = original;
      console.log("source-any-value-failed-render-and-precise-to-any-ok");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  `);
  expectOk("source-any-value-private-closure-and-failed-render", kernel);
}

{
  const result = run(["--output", GUIDANCE]);
  expectRefusal("output-input-overlap", result, /generated output would overwrite an input file/u);
}

{
  const result = run(["--output", GUIDANCE_EXAMPLES]);
  expectRefusal(
    "example-source-output-input-overlap",
    result,
    /generated output would overwrite an input file/u,
  );
}

{
  const dir = mkdtempSync(join(tmpdir(), "solid-out-"));
  const outside = mkdtempSync(join(tmpdir(), "solid-outside-"));
  const link = join(dir, "escape");
  symlinkSync(outside, link);
  try {
    expectRefusal(
      "symlink-parent-output-escape",
      run(["--output", join(link, "knowledge.gen.ts")]),
      /generated output escapes the workspace through a symlink/u,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
}

{
  const dir = mkdtempSync(join(tmpdir(), "solid-link-"));
  const victim = join(dir, "precious.ts");
  const output = join(dir, "knowledge.gen.ts");
  writeFileSync(victim, "precious notes\n");
  symlinkSync(victim, output);
  try {
    expectRefusal(
      "existing-output-symlink",
      run(["--output", output]),
      /generated output is a symbolic link/u,
    );
    assert.equal(
      readFileSync(victim, "utf8"),
      "precious notes\n",
      "the symlink target must survive unchanged",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  mkdirSync(TEST_ROOT, { recursive: true });
  const fixture = join(TEST_ROOT, "census");
  mkdirSync(join(fixture, "src"), { recursive: true });
  writeFileSync(
    join(fixture, "tsconfig.json"),
    `${JSON.stringify({ compilerOptions: { strict: true, module: "ESNext", moduleResolution: "bundler", noEmit: true, skipLibCheck: true }, include: ["src"] }, null, 2)}\n`,
  );
  writeFileSync(
    join(fixture, "src/button.ts"),
    `export type ButtonProps = { variant?: "default" | "ghost"; ref?: object };\nexport const Button = (props: ButtonProps) => props;\n`,
  );
  writeFileSync(
    join(fixture, "src/index.ts"),
    `import {} from "./button";\nimport "./button";\nexport { Button } from "./button";\nexport type { ButtonProps } from "./button";\n`,
  );
  writeFileSync(
    join(fixture, "src/lazy-impl.ts"),
    `
    export const Inline = (props: { label: string }) => props;
    export const Named = (props: { value: number }) => props;
  `,
  );
  writeFileSync(
    join(fixture, "src/lazy.ts"),
    `
    declare function lazyExport<M, K extends keyof M>(module: { moduleUrl: string; load: () => Promise<M> }, name: K): M[K];
    const module = { moduleUrl: "karst/catalog/named", load: () => import("./lazy-impl") };
    export const Named = lazyExport(module, "Named");
    export const Inline = lazyExport({ moduleUrl: "karst/catalog/inline", load: () => import("./lazy-impl") }, "Inline");
  `,
  );
  const invalidFacades = [
    ['{ load: () => import("./lazy-impl") }', '"Inline"', /literal module descriptor/u],
    [
      '{ moduleUrl: getUrl(), load: () => import("./lazy-impl") }',
      '"Inline"',
      /literal module descriptor/u,
    ],
    [
      '{ moduleUrl: "fixture", load: () => import(path) }',
      '"Inline"',
      /literal module descriptor/u,
    ],
    [
      '{ moduleUrl: "fixture", load: () => import("./lazy-impl"), ...extra }',
      '"Inline"',
      /literal module descriptor/u,
    ],
    [
      '{ moduleUrl: "fixture", load: () => import("./lazy-impl") }',
      '"Named"',
      /binds a different export name/u,
    ],
    [
      '{ moduleUrl: "fixture", load: () => import("./button") }',
      '"Inline"',
      /names no implementation export/u,
    ],
  ];
  for (const [index, [descriptor, name]] of invalidFacades.entries()) {
    writeFileSync(
      join(fixture, `src/invalid-${index}.ts`),
      `export const Inline = lazyExport(${descriptor}, ${name});`,
    );
  }
  const kernel = runKernel(`
    import assert from "node:assert/strict";
    import { join } from "node:path";
    import * as ts from "@typescript/typescript6";
    import { publicValueExportsOf, Refusal } from ${JSON.stringify(GENERATOR)};
    const catalogRoot = ${JSON.stringify(fixture)};
    const configPath = ts.findConfigFile(catalogRoot, ts.sys.fileExists.bind(ts.sys), "tsconfig.json");
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile.bind(ts.sys));
    const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, catalogRoot, undefined, configPath);
    const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options, host: ts.createCompilerHost(parsed.options) });
    const entry = program.getSourceFile(join(catalogRoot, "src/index.ts"));
    assert.ok(entry, "entry is in the Program");
    const census = publicValueExportsOf(program.getTypeChecker(), entry);
    assert.equal(census.has("Button"), true, "value export must remain");
    assert.equal(census.has("ButtonProps"), false, "type-only export must not enter the value census");
    assert.equal(census.has("default"), false);
    const checker = program.getTypeChecker();
    const lazy = publicValueExportsOf(checker, program.getSourceFile(join(catalogRoot, "src/lazy.ts")));
    const implementation = publicValueExportsOf(checker, program.getSourceFile(join(catalogRoot, "src/lazy-impl.ts")));
    for (const name of ["Inline", "Named"]) {
      assert.equal(lazy.get(name), implementation.get(name), name + " must resolve to its implementation symbol");
    }
    const refusals = ${JSON.stringify(invalidFacades.map(([, , pattern]) => pattern.source))};
    for (const [index, pattern] of refusals.entries()) {
      assert.throws(() => publicValueExportsOf(checker, program.getSourceFile(join(catalogRoot, "src/invalid-" + index + ".ts"))),
        (error) => error instanceof Refusal && new RegExp(pattern, "u").test(error.message));
    }
    console.log("census-ok", [...census.keys()].sort().join(","));
    console.log("lazy-descriptors-ok");
  `);
  expectOk("executed-import-empty-and-value-census", kernel);
  assert.match(kernel.stdout, /census-ok Button/u);
  assert.match(kernel.stdout, /lazy-descriptors-ok/u);
}

{
  const kernel = runKernel(`
    import assert from "node:assert/strict";
    import { mkdirSync, rmSync, writeFileSync } from "node:fs";
    import { dirname, join } from "node:path";
    import * as ts from "@typescript/typescript6";
    import {
      buildSolidCatalogKnowledge,
      isGenericPlatformOriginFile,
      keepFocusedPropDeclarations,
    } from ${JSON.stringify(GENERATOR)};
    assert.equal(keepFocusedPropDeclarations([]), true, "unknown origin remains included");
    assert.equal(isGenericPlatformOriginFile("/x/node_modules/@solidjs/web/types/jsx.d.ts"), true);
    assert.equal(isGenericPlatformOriginFile("/x/node_modules/@solidjs/web/types/jsx-properties.d.ts"), true);
    assert.equal(isGenericPlatformOriginFile("/x/node_modules/typescript/lib/lib.dom.d.ts"), true);
    assert.equal(isGenericPlatformOriginFile("/x/node_modules/csstype/index.d.ts"), true);
    assert.equal(isGenericPlatformOriginFile("/x/node_modules/@solidjs/web/types/index.d.ts"), false);
    assert.equal(isGenericPlatformOriginFile("/x/packages/solid-kernel/types/solid/src/client/component.d.ts"), false);
    assert.equal(isGenericPlatformOriginFile("/x/node_modules/@kobalte/core/dist/index/foo.d.ts"), false);
    const root = join(${JSON.stringify(TEST_ROOT)}, "focused-props");
    mkdirSync(root, { recursive: true });
    const write = (path, text) => {
      const absolute = join(root, path);
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, text);
    };
    write("vendor/@solidjs/web/types/jsx.d.ts", "export interface HTMLAttributes { class?: string; onClick?: () => void; id?: string; children?: unknown }\\n");
    write("vendor/typescript/lib/lib.dom.d.ts", "export interface DOMAttributes { hidden?: boolean }\\n");
    write("vendor/csstype/index.d.ts", "export interface PropertiesHyphen { \\"accent-color\\"?: string }\\n");
    write("vendor/mystery-lib/index.d.ts", "export interface MysteryProps { mystery: number }\\n");
    write("vendor/library/index.d.ts", "export interface LibraryProps { onOpenChange?: (open: boolean) => void }\\n");
    write("index.ts", [
      'import type { HTMLAttributes } from "./vendor/@solidjs/web/types/jsx";',
      'import type { DOMAttributes } from "./vendor/typescript/lib/lib.dom";',
      'import type { PropertiesHyphen } from "./vendor/csstype/index";',
      'import type { MysteryProps } from "./vendor/mystery-lib/index";',
      'import type { LibraryProps } from "./vendor/library/index";',
      'type Local = { variant?: "default" | "ghost"; class?: string };',
      "export const Widget = (props: HTMLAttributes & DOMAttributes & PropertiesHyphen & MysteryProps & LibraryProps & Local) => props;",
      "export const Emptyish = (props: HTMLAttributes) => props;",
      "export function cn(...inputs: string[]) { return inputs.join(\\" \\"); }",
    ].join("\\n") + "\\n");
    const guidance = {
      components: [
        { exportName: "Widget", entry: "component/widget" },
        { exportName: "Emptyish", entry: "component/emptyish" },
      ],
      utilities: [{ exportName: "cn", entry: "utility/cn" }],
      entries: [
        { id: "component/widget", kind: "component", title: "Widget", description: "Fixture widget.", apiExports: ["Widget"], relatedEntries: [], guidance: "Use it.", examples: [] },
        { id: "component/emptyish", kind: "component", title: "Emptyish", description: "Generic attrs only.", apiExports: ["Emptyish"], relatedEntries: [], guidance: "Use it.", examples: [] },
        { id: "utility/cn", kind: "utility", title: "cn", description: "Class merge.", apiExports: ["cn"], relatedEntries: [], guidance: "Use cn.", examples: [] },
      ],
    };
    const classification = {
      components: ["Widget", "Emptyish"],
      utilities: [{ exportName: "cn", kind: "callable", reason: "fixture" }],
      privateRuntime: [],
    };
    try {
      const options = { strict: true, noEmit: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
      const program = ts.createProgram({ rootNames: [join(root, "index.ts")], options });
      assert.deepEqual(ts.getPreEmitDiagnostics(program).map((row) => ts.flattenDiagnosticMessageText(row.messageText, "\\n")), []);
      const knowledge = buildSolidCatalogKnowledge({
        checker: program.getTypeChecker(),
        entry: program.getSourceFile(join(root, "index.ts")),
        guidance,
        classification,
      });
      const widget = knowledge.api.exports.find((row) => row.exportName === "Widget");
      const names = widget.props.map((row) => row.name);
      assert.deepEqual(names, ["class", "mystery", "onOpenChange", "variant"]);
      assert.equal(widget.props.find((row) => row.name === "variant").optional, true);
      assert.match(widget.props.find((row) => row.name === "variant").type, /"default"/u);
      assert.match(widget.props.find((row) => row.name === "variant").type, /"ghost"/u);
      assert.equal(widget.props.find((row) => row.name === "mystery").optional, false);
      assert.deepEqual(knowledge.api.exports.find((row) => row.exportName === "Emptyish").props, []);
      assert.equal("props" in knowledge.api.exports.find((row) => row.exportName === "cn"), false);
      const details = knowledge.api.declarations.find((row) => row.id === "WidgetPropDetails").text;
      assert.match(details, /onClick\\?/u, "full PropDetails still include generic JSX attrs");
      console.log("focused-prop-origin-ok", names.join(","));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  `);
  expectOk("focused-prop-origin-selection", kernel);
  assert.match(kernel.stdout, /focused-prop-origin-ok class,mystery,onOpenChange,variant/u);
}

{
  const kernel = runKernel(`
    import assert from "node:assert/strict";
    import { readFileSync, rmSync, writeFileSync } from "node:fs";
    import { dirname, join } from "node:path";
    import * as ts from "@typescript/typescript6";
    const output = ${JSON.stringify(OUTPUT)};
    const source = readFileSync(output, "utf8");
    const match = source.match(/JSON\\.parse\\(("(?:\\\\.|[^"\\\\])*")\\)/u);
    assert.ok(match, "generated knowledge payload");
    const knowledge = JSON.parse(JSON.parse(match[1]));
    const file = join(dirname(output), \`.declaration-closure-\${process.pid}.ts\`);
    writeFileSync(file, knowledge.api.declarations.map((row) => row.text).join("\\n\\n") + "\\n");
    try {
      const catalogRoot = join(${JSON.stringify(REPO)}, "packages/catalog");
      const configPath = ts.findConfigFile(catalogRoot, ts.sys.fileExists.bind(ts.sys), "tsconfig.json");
      const configFile = ts.readConfigFile(configPath, ts.sys.readFile.bind(ts.sys));
      const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, catalogRoot, undefined, configPath);
      const program = ts.createProgram({ rootNames: [...parsed.fileNames, file], options: parsed.options });
      const diagnostics = ts.getPreEmitDiagnostics(program).filter((row) => row.file?.fileName === file);
      assert.deepEqual(
        diagnostics.map((row) => ts.flattenDiagnosticMessageText(row.messageText, "\\n")),
        [],
        "every generated declaration and dependency must resolve under the real catalog config",
      );
      console.log("declaration-closure-ok", knowledge.api.declarations.length);
    } finally {
      rmSync(file, { force: true });
    }
  `);
  expectOk("generated-declaration-semantic-closure", kernel);
  assert.match(kernel.stdout, /declaration-closure-ok/u);
}

rmSync(TEST_ROOT, { recursive: true, force: true });
console.log(`gen-solid-catalog-roster: ${scenarioCount} cases passed.`);
