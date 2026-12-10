// scripts/gen-template-tables.test.mjs — the library template tables and blueprint slot types are
// fresh, and the generator refuses stale output and bad arguments. Freshness here is the staleness
// gate for `packages/catalog/src/templates/tables.gen.ts`: the host only checks the shipped basis.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const GENERATOR = join(HERE, "gen-template-tables.mts");
const TSX = join(REPO, "node_modules", ".bin", "tsx");
const TEMPLATE_DIR = join(REPO, "packages/catalog/src/templates");
const STUB_DIR = join(REPO, "packages/catalog/src/stubs");
const OUTPUT = join(REPO, "packages/catalog/src/templates/tables.gen.ts");
const SLOTS = join(REPO, "packages/catalog/src/blueprints/template-slots.gen.ts");

function run(args) {
  return spawnSync(TSX, [GENERATOR, ...args], { cwd: REPO, encoding: "utf8", timeout: 300_000 });
}

function inspectTemplate(file, source, directory = "templates") {
  const code = [
    `import { readTemplate } from ${JSON.stringify(GENERATOR)};`,
    `try { readTemplate(${JSON.stringify(file)}, ${JSON.stringify(source)}, ${JSON.stringify(directory)}); process.exitCode = 1; }`,
    "catch (error) { console.error(String(error?.message ?? error)); }",
  ].join("\n");
  return spawnSync(TSX, ["-e", code], { cwd: REPO, encoding: "utf8", timeout: 300_000 });
}

let cases = 0;

// 1. The checked-in tables equal the generator's output for the current template sources.
const fresh = run(["--check"]);
assert.equal(fresh.status, 0, `--check failed:\n${fresh.stdout}\n${fresh.stderr}`);
assert.match(fresh.stdout, /library template tables up to date/u);
assert.match(fresh.stdout, /library template slot types up to date/u);
const templateFiles = readdirSync(TEMPLATE_DIR).filter((name) => name.endsWith(".tsx"));
const elements = join(TEMPLATE_DIR, "elements");
if (existsSync(elements))
  templateFiles.push(
    ...readdirSync(elements)
      .filter((name) => name.endsWith(".tsx"))
      .map((name) => `elements/${name}`),
  );
if (existsSync(STUB_DIR))
  templateFiles.push(...readdirSync(STUB_DIR).filter((name) => name.endsWith(".tsx")));
assert.equal(
  [...fresh.stdout.matchAll(/gen-template-tables: \S+ b3:[0-9a-f]{32}/gu)].length,
  templateFiles.length,
  "the generator must include one table for every template module",
);
cases += 1;

// 2. A stale copy fails --check; regenerating it makes it equal to the checked-in tables.
const root = mkdtempSync(join(REPO, ".tmp-template-tables-"));
try {
  const copy = join(root, "tables.gen.ts");
  const slots = join(root, "template-slots.gen.ts");
  const current = readFileSync(OUTPUT, "utf8");
  writeFileSync(copy, current.endsWith("\n") ? current.slice(0, -1) : `${current}\n`);
  writeFileSync(slots, `${readFileSync(SLOTS, "utf8")}\n`);
  const stale = run(["--check", "--output", copy, "--slots-output", slots]);
  assert.equal(stale.status, 1, stale.stdout + stale.stderr);
  assert.match(stale.stderr, /tables are stale/u);
  assert.match(stale.stderr, /slot types are stale/u);
  const written = run(["--output", copy, "--slots-output", slots]);
  assert.equal(written.status, 0, written.stdout + written.stderr);
  assert.equal(readFileSync(copy, "utf8"), readFileSync(OUTPUT, "utf8"));
  assert.equal(readFileSync(slots, "utf8"), readFileSync(SLOTS, "utf8"));
  cases += 1;
} finally {
  rmSync(root, { recursive: true, force: true });
}

// 2b. Importing the tables parses nothing: a service start imports them and never fills a template.
// The first call parses and freezes the records once.
{
  const probe = mkdtempSync(join(REPO, ".tmp-template-tables-"));
  try {
    const script = join(probe, "probe.mts");
    writeFileSync(
      script,
      [
        "const parse = JSON.parse;",
        "let calls = 0;",
        "JSON.parse = (...args: Parameters<typeof parse>) => (calls++, parse(...args));",
        `const tables = await import(${JSON.stringify(OUTPUT)});`,
        "const atImport = calls;",
        "const records = tables.libraryTemplateRecords();",
        "const again = tables.libraryTemplateRecords();",
        "console.log(JSON.stringify({ atImport, calls, same: records === again, frozen: Object.isFrozen(records[0].table), count: records.length }));",
      ].join("\n"),
    );
    // Node strips the types itself: a transforming loader would parse JSON of its own.
    const probed = spawnSync(process.execPath, [script], {
      cwd: REPO,
      encoding: "utf8",
      timeout: 300_000,
    });
    assert.equal(probed.status, 0, probed.stdout + probed.stderr);
    const result = JSON.parse(probed.stdout.trim().split("\n").at(-1));
    assert.deepEqual(
      { ...result, count: result.count > 0 },
      { atImport: 0, calls: 1, same: true, frozen: true, count: true },
    );
    cases += 1;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

// 3. A source module with zero or several exports refuses with the module filename.
for (const [file, source, expected] of [
  ["no-export.tsx", "function LocalOnly() { return null; }\n", /found 0 exported declarations/u],
  [
    "several-exports.tsx",
    "export function First() { return null; }\nexport function Second() { return null; }\n",
    /found 2 exported declarations/u,
  ],
]) {
  const rejected = inspectTemplate(file, source);
  assert.equal(rejected.status, 0, rejected.stdout + rejected.stderr);
  assert.ok(rejected.stderr.includes(file), rejected.stderr);
  assert.match(rejected.stderr, expected);
}
cases += 1;

// 3b. A stub reads under stubs/ with its row marked; one with a child slot refuses.
const stub = spawnSync(
  TSX,
  [
    "-e",
    [
      `import { readTemplate } from ${JSON.stringify(GENERATOR)};`,
      `import { readTemplate, renderSlotTypes } from ${JSON.stringify(GENERATOR)};`,
      `const record = readTemplate("starter.tsx", ${JSON.stringify('import { hole } from "karst/templates";\nexport function Starter() { const title = hole<string>("title"); return <h1>{title}</h1>; }\n')}, "stubs");`,
      "const slots = renderSlotTypes([record]);",
      "console.log(JSON.stringify({ module: record.module, stub: record.stub, slots }));",
    ].join("\n"),
  ],
  { cwd: REPO, encoding: "utf8", timeout: 300_000 },
);
assert.equal(stub.status, 0, stub.stdout + stub.stderr);
const stubbed = JSON.parse(stub.stdout.trim().split("\n").at(-1));
assert.deepEqual(
  { module: stubbed.module, stub: stubbed.stub },
  { module: "stubs/starter.tsx", stub: true },
);
// A stub's slot types stand apart from the templates': recipes name it, blueprints cannot.
assert.match(stubbed.slots, /export type TemplateName =\n {2}never;/u);
assert.match(
  stubbed.slots,
  /export type StubName =\n {2}\| "Starter";\n\nexport interface StubSlots \{\n {2}readonly Starter: \{\n {4}readonly title: string \| ParamRef<"text">;/u,
);
const parent = inspectTemplate(
  "parent.tsx",
  'import { hole } from "karst/templates";\nexport function Parent() { return <div>{hole<JSX.Element>("content")}</div>; }\n',
  "stubs",
);
assert.equal(parent.status, 0, parent.stdout + parent.stderr);
assert.match(
  parent.stderr,
  /parent\.tsx#Parent: a stub has no child-template slots; slot content is child-template/u,
);
cases += 1;

// 4. Usage errors and outputs that would overwrite a template module refuse.
const unknown = run(["--bogus"]);
assert.equal(unknown.status, 2);
assert.match(unknown.stderr, /unknown argument: --bogus/u);
const overwrite = run(["--output", "packages/catalog/src/templates/remove.tsx"]);
assert.equal(overwrite.status, 1);
assert.match(overwrite.stderr, /would overwrite a template module/u);
cases += 1;

// 5. Slot types: literal types with compatible parameter kinds, schema names
// as JSON forms, typed child templates without pages, collections or family parts, optional
// provided and optional-member slots, and no value for slots the fill completes.
const slotTypes = readFileSync(SLOTS, "utf8");
const slotsOf = (template) => {
  const start = slotTypes.indexOf(`  readonly ${template}: {\n`);
  assert.notEqual(start, -1, template);
  return slotTypes.slice(start, slotTypes.indexOf("\n  };\n", start));
};
const recordList = slotsOf("RecordList");
for (const line of [
  'readonly collection?: string | ParamRef<"collection">;', // provided by a parent
  'readonly titleField: string | ParamRef<"field">;',
  'readonly sortDescending?: boolean | ParamRef<"toggle"> | Not | FalseUnless | WhileSet;', // optional: defaults to ascending
  'readonly where?: WhereLiteral | ParamRef<"json">;', // validated, not completed: authored or a json parameter
  'readonly presentation: "table" | "cards" | ParamRef<"enum">;',
  'readonly emptyText?: string | ParamRef<"text">;', // a collection parameter fills only a collection's name
  "readonly query?: ScopeRef;",
  "readonly rowActions?: readonly (TemplateNode<ChildTemplateName> | When<TemplateNode<ChildTemplateName>>)[];",
  "readonly groupOrder?: never;", // completed from the schema: no blueprint value
  // row-keys: authored, or computed by columnsOf
  'readonly columns?: readonly { readonly key: string; readonly header: string }[] | ParamRef<"json"> | ColumnsOf;',
  'readonly detailField?: string | ParamRef<"field">;', // optional (A6)
])
  assert.ok(recordList.includes(line), `RecordList: ${line}`);
assert.ok(
  slotsOf("CollectionPage").includes('readonly list: TemplateNode<"RecordList" | "RecordKanban">;'),
);
assert.ok(
  slotsOf("CollectionPage").includes('readonly collection: string | ParamRef<"collection">;'),
  "a page is never a child",
);
assert.ok(slotsOf("Collection").includes('readonly fields: Json | ParamRef<"fields">;'));
assert.ok(
  slotsOf("Collection").includes('readonly name: string | ParamRef<"text" | "collection">;'),
);
const childNames = slotTypes.slice(
  slotTypes.indexOf("export type ChildTemplateName ="),
  slotTypes.indexOf("export interface TemplateSlots"),
);
for (const name of ["RecordList", "RemoveRecordAction"])
  assert.ok(childNames.includes(`"${name}"`), name);
for (const name of ["CollectionPage", "Collection", "AppShell", "TabPanelElement"])
  assert.ok(!childNames.includes(`"${name}"`), name);
assert.ok(
  slotsOf("FieldFilter").includes('readonly relationshipField?: string | ParamRef<"field">;'),
  "optional-member slot",
);
assert.ok(slotsOf("RowCount").includes("readonly value?: ExprRef;"));
assert.ok(
  slotsOf("RouteParam").includes('readonly name: string | ParamRef<"text">;'),
  "route-params has no default: required",
);
assert.ok(
  slotsOf("InlineEditField").includes("readonly input?: never;"),
  "edit-fields under a field is completed",
);
assert.ok(
  slotsOf("EditRecordAction").includes("readonly fields?: readonly ({ readonly name: string;"),
  "edit-fields under a collection keeps a supplied subset",
);
assert.match(slotTypes, /^export type TemplateName =\n  \| "AggregateCard"\n/mu);
cases += 1;

console.log(`gen-template-tables.test: ${cases} cases passed`);
