/**
 * Build-prepared `karst/templates` library tables.
 *
 * Normalizes each library template module in `packages/catalog/src/templates/` with
 * `normalizeLibraryTemplateModuleV1` (the program module normalizer), prepares its template
 * (`prepareTemplate`, library origin) and writes `packages/catalog/src/templates/tables.gen.ts`:
 * per template the module path, export name, the prepared table in JSON form and its basis. It reads
 * the stub modules in `packages/catalog/src/stubs/` the same way, under `stubs/`, and marks their rows
 * `stub: true`; a stub has no child-template slots. The
 * host never normalizes or prepares these templates; it checks the basis and admits the table
 * (`loadLibraryTemplatesV1`, KST_TEMPLATE_BASIS_MISMATCH on a mismatch). `--check` is the staleness gate: a changed
 * template source, normalizer or preparation changes the rendered output.
 *
 * The output is host-only data: `@karst/catalog/template-tables` is imported by project-service
 * and by nothing in the `karst/catalog` or `karst/templates` exports, so it never reaches an
 * application bundle.
 *
 * It also writes `packages/catalog/src/blueprints/template-slots.gen.ts`: per template, the type of
 * each slot's blueprint value, so the catalog typecheck refuses a blueprint
 * that names a wrong slot or value kind. Stub slot types stand apart (`StubSlots`), for recipe
 * entries: no blueprint names one.
 * `gen-blueprint-tables.mts` reuses the slot rules below.
 */
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { writeFileIfChanged } from "./write-if-changed.mjs";

import { declarationLocalNames, type DeclNode } from "../packages/nf-core/src/decl-index.ts";
import type { NormFile } from "../packages/nf-transform/src/project.ts";
import { collectionDeclarationCall } from "../packages/nf-transform/src/decl-shape.ts";
import type { ParamKind } from "../packages/catalog/src/blueprints/define.ts";
import { catalogEntries } from "../packages/catalog/src/solid-roster/catalog-entries.gen.ts";
import type { CatalogCapability } from "../packages/catalog/src/solid-roster/types.ts";
import type { TypeFact } from "../packages/nf-core/src/template-type-facts.ts";
import {
  templateCollectionTitleSlotV1,
  templateSlotActiveV1,
} from "../packages/nf-transform/src/template/fill.ts";
import {
  prepareTemplate,
  type TemplateSlot,
  type TemplateSlotTable,
} from "../packages/nf-transform/src/template/prepare.ts";
import {
  libraryPassesThroughV1,
  libraryTemplateChildAllowedV1,
  libraryTemplateIdentityV1,
  libraryTemplateRecordV1,
  libraryTemplateSlotFillCompletedV1,
  normalizeLibraryTemplateModuleV1,
  type LibraryTemplateIdentityV1,
  type LibraryTemplateRecordV1,
} from "../packages/project-service/src/library-templates.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const TEMPLATE_DIR = join(REPO, "packages/catalog/src/templates");
const STUB_DIR = join(REPO, "packages/catalog/src/stubs");
const DEFAULT_OUTPUT = join(TEMPLATE_DIR, "tables.gen.ts");
const DEFAULT_SLOTS_OUTPUT = join(REPO, "packages/catalog/src/blueprints/template-slots.gen.ts");
const NAME = "gen-template-tables";

class Refusal extends Error {}
class UsageError extends Error {}

interface Arguments {
  mode: "generate" | "check";
  output?: string;
  slotsOutput?: string;
}

function usage(): string {
  return [
    "usage:",
    "  tsx scripts/gen-template-tables.mts [--check] [--output <file>] [--slots-output <file>]",
  ].join("\n");
}

function parseArguments(argv: readonly string[]): Arguments {
  const args: Arguments = { mode: "generate" };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--check") args.mode = "check";
    else if (flag === "--output" || flag === "--slots-output") {
      const next = argv[index + 1];
      index += 1;
      if (next === undefined || next.startsWith("--"))
        throw new UsageError(`flag ${flag} requires a value`);
      if (flag === "--output") args.output = next;
      else args.slotsOutput = next;
    } else {
      throw new UsageError(`unknown argument: ${flag}`);
    }
  }
  return args;
}

const toPosix = (path: string): string => path.replaceAll(sep, "/");

/** Where a library module lives: a template, or a stub (`isLibraryStubModuleV1`). */
export type LibraryModuleDirectory = "templates" | "stubs";

/** The module path a template is normalized under; also its table's `template.module`. */
const modulePath = (file: string, directory: LibraryModuleDirectory): string =>
  `${directory}/${file}`;

/** A library template module has one exported function or new-collection declaration. */
function exportedTemplateName(file: string, normalized: NormFile): string {
  const exports = normalized.nf.children.filter(
    (child) => child.exported === true || child.defaultExport === true,
  );
  if (exports.length !== 1) {
    throw new Refusal(
      `${file}: expected one exported function, found ${exports.length} exported declarations`,
    );
  }
  const declaration = exports[0]!;
  if (
    declaration.kind !== "FuncDecl" &&
    declaration.kind !== "ComponentDecl" &&
    collectionDeclarationCall(declaration) === undefined
  ) {
    throw new Refusal(`${file}: expected one exported function, found ${declaration.kind}`);
  }
  if (declaration.defaultExport === true) return "default";
  const name = declarationLocalNames(declaration as DeclNode)[0];
  if (name === undefined) throw new Refusal(`${file}: exported function has no local name`);
  return name;
}

/** The capability each `karst/catalog` component declares it needs (`CatalogComponentFact.requires`). */
const COMPONENT_REQUIREMENTS: ReadonlyMap<string, CatalogCapability> = new Map(
  catalogEntries.flatMap((entry) =>
    Object.entries(entry.facts).flatMap(([name, fact]) =>
      fact.requires === undefined ? [] : [[name, fact.requires] as const],
    ),
  ),
);

/**
 * The capability a template needs: the one the `karst/catalog` components it imports declare. A
 * template that imports an auth component is withheld wherever that component is, so a new template
 * built on one needs no declaration of its own.
 */
export function templateRequirement(
  file: string,
  table: TemplateSlotTable,
  requirements: ReadonlyMap<string, CatalogCapability> = COMPONENT_REQUIREMENTS,
): CatalogCapability | undefined {
  const found = new Set(
    table.imports.flatMap((row) =>
      row.mode === "value" &&
      row.target.kind === "package" &&
      row.target.target === "karst/catalog" &&
      requirements.has(row.imported)
        ? [requirements.get(row.imported)!]
        : [],
    ),
  );
  if (found.size > 1)
    throw new Refusal(
      `${file}: imports components needing different capabilities: ${[...found].join(", ")}`,
    );
  return [...found][0];
}

/** Normalize and prepare one source module; the directory reader and focused tests share this path. */
export function readTemplate(
  file: string,
  source: string,
  directory: LibraryModuleDirectory = "templates",
): LibraryTemplateRecordV1 {
  let normalized: NormFile;
  try {
    normalized = normalizeLibraryTemplateModuleV1(modulePath(file, directory), source);
  } catch (error) {
    throw new Refusal(
      `${file}: normalization refused: ${String((error as Error).message ?? error).split("\n")[0]}`,
    );
  }
  const name = exportedTemplateName(file, normalized);
  const prepared = prepareTemplate(normalized, name, { templateOrigin: "library" });
  if (!prepared.ok) {
    throw new Refusal(
      `${file}#${name}: ${prepared.code} ${prepared.reason}${prepared.slot === undefined ? "" : ` (slot ${prepared.slot})`}`,
    );
  }
  // A stub writes no instance record, so it cannot hold a recorded child.
  const child =
    directory === "stubs"
      ? prepared.table.slots.find(
          (slot) => slot.kind === "child-template" || slot.kind === "child-list",
        )
      : undefined;
  if (child !== undefined)
    throw new Refusal(
      `${file}#${name}: a stub has no child-template slots; slot ${child.id} is ${child.kind}`,
    );
  const record = libraryTemplateRecordV1(prepared.table);
  const requires = templateRequirement(file, prepared.table);
  return requires === undefined ? record : { ...record, requires };
}

/** Authored top-level templates and generated element modules share one preparation path. */
export function templateModuleFiles(directory = TEMPLATE_DIR): readonly string[] {
  const files = readdirSync(directory).filter((name) => name.endsWith(".tsx"));
  const elements = join(directory, "elements");
  if (existsSync(elements))
    files.push(
      ...readdirSync(elements)
        .filter((name) => name.endsWith(".tsx"))
        .map((name) => `elements/${name}`),
    );
  return files.sort();
}

/** Stub modules; the directory may not exist yet. */
export function stubModuleFiles(directory = STUB_DIR): readonly string[] {
  return existsSync(directory)
    ? readdirSync(directory)
        .filter((name) => name.endsWith(".tsx"))
        .sort()
    : [];
}

function readTemplates(): readonly LibraryTemplateRecordV1[] {
  return [
    ...templateModuleFiles().map((file) =>
      readTemplate(file, readFileSync(join(TEMPLATE_DIR, file), "utf8")),
    ),
    ...stubModuleFiles().map((file) =>
      readTemplate(file, readFileSync(join(STUB_DIR, file), "utf8"), "stubs"),
    ),
  ];
}

export function renderTables(records: readonly LibraryTemplateRecordV1[]): string {
  return [
    "// Generated by scripts/gen-template-tables.mts; do not edit.",
    "// Build-prepared `karst/templates` library tables. Host-only: project-service checks each",
    "// basis and admits the table without normalizing (`loadLibraryTemplatesV1`).",
    "",
    'import { workCount } from "@karst/crypto/work";',
    'import type { CatalogCapability } from "../solid-roster/types";',
    "",
    "/** One library template as shipped; project-service `LibraryTemplateRecordV1`. */",
    "export interface LibraryTemplateRecord {",
    "  readonly module: string;",
    "  readonly export: string;",
    "  readonly version: string;",
    "  readonly basis: { readonly format: string; readonly normalization: string; readonly tableHash: string };",
    "  readonly table: unknown;",
    "  readonly stub?: true;",
    "  /** The deployment capability the template needs: one a `karst/catalog` component it imports declares. */",
    "  readonly requires?: CatalogCapability;",
    "}",
    "",
    "function deepFreeze<T>(value: T): T {",
    '  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;',
    "  for (const key of Object.getOwnPropertyNames(value)) deepFreeze((value as Record<string, unknown>)[key]);",
    "  return Object.freeze(value);",
    "}",
    "",
    "let records: readonly LibraryTemplateRecord[] | undefined;",
    "",
    "/**",
    " * The records' literal, in a function of its own that runs once: V8 flushes its bytecode, and",
    " * with it the literal, once it has not run for a few collections. The accessor runs on every",
    " * call, so a literal there would be held for the process's lifetime.",
    " */",
    "function parse(): LibraryTemplateRecord[] {",
    // Non-ASCII characters as JSON escapes, so V8 holds the literal at one byte per character.
    `  return JSON.parse(${JSON.stringify(JSON.stringify(records).replace(/[\u0080-\uffff]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`))}) as LibraryTemplateRecord[];`,
    "}",
    "",
    "/** The shipped records, parsed and frozen on the first call: a service start never reads them. */",
    "export function libraryTemplateRecords(): readonly LibraryTemplateRecord[] {",
    "  if (records === undefined) {",
    '    workCount("catalog.template-records.parsed");',
    "    records = deepFreeze(parse());",
    "  }",
    "  return records;",
    "}",
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Blueprint slot rules

/** Parameter kinds a slot accepts; an `enum` must also fit the slot's literal union. */
export function slotParamKinds(table: TemplateSlotTable, slot: TemplateSlot): readonly ParamKind[] {
  if (slot.kind === "field-path") return ["field"];
  if (slot.kind === "external-reference") return ["component"];
  if (slot.kind !== "literal") return [];
  if (slot.from === "collection-fields") return ["fields"];
  if (slot.from === "field-labels") return ["labels"];
  if (slot.from === "asked-fields") return ["fieldNames"];
  // A JSON value the slot's source checks at fill time.
  if (
    slot.from === "where" ||
    slot.from === "row-keys" ||
    slot.from === "count-cards" ||
    slot.from === "badge-fields" ||
    slot.from === "file-accept"
  )
    return ["json"];
  const type = slot.type as TypeFact | undefined;
  switch (type?.kind) {
    // Only a new collection's name slot takes a collection parameter as a string, and only its
    // title slot a field parameter (a scalar field's stored key is its name).
    case "string":
      return table.collection !== undefined &&
        "nameSlot" in table.collection &&
        table.collection.nameSlot === slot.id
        ? ["text", "collection"]
        : templateCollectionTitleSlotV1(table) === slot.id
          ? ["text", "field"]
          : ["text"];
    case "number":
      return ["number"];
    case "boolean":
      return ["toggle"];
    case "literal-union":
      return type.values.every((value) => typeof value === "string") ? ["enum"] : [];
    case "opaque":
      return type.text === "CollectionName" ? ["collection"] : [];
    default:
      return [];
  }
}

/** A page or collection template is placed by route or module, only as a part root. */
export function rootOnlyTemplate(table: TemplateSlotTable): boolean {
  return table.page !== undefined || table.collection !== undefined;
}

/** The fill's identity of these library tables (`libraryTemplateIdentityV1`), for family membership. */
export function libraryIdentity(tables: readonly TemplateSlotTable[]): LibraryTemplateIdentityV1 {
  return libraryTemplateIdentityV1({
    diagnostics: [],
    templates: new Map(
      tables.map((table) => [
        table.template.export,
        { module: table.template.module, export: table.template.export, version: "", table },
      ]),
    ),
  });
}

/** A blueprint child: the fill's family rule (`libraryTemplateChildAllowedV1`), never a root-only template. */
export function blueprintChildAllowed(
  slot: TemplateSlot,
  child: TemplateSlotTable,
  identify: LibraryTemplateIdentityV1,
): boolean {
  return !rootOnlyTemplate(child) && libraryTemplateChildAllowedV1(slot, child, identify);
}

/** Per template, the slot ids some library parent can fill through `provides`, directly or passed through. */
function providedSlotIds(
  tables: readonly TemplateSlotTable[],
  identify: LibraryTemplateIdentityV1,
): ReadonlyMap<string, ReadonlySet<string>> {
  const received = new Map(tables.map((table) => [table, new Set<string>()]));
  for (let changed = true; changed;) {
    changed = false;
    for (const table of tables) {
      for (const slot of table.slots) {
        if (slot.kind !== "child-template" && slot.kind !== "child-list") continue;
        const passed =
          slot.provides !== undefined
            ? [slot.provides]
            : libraryPassesThroughV1(slot)
              ? [...received.get(table)!]
              : [];
        for (const child of tables) {
          if (!blueprintChildAllowed(slot, child, identify)) continue;
          const into = received.get(child)!;
          for (const id of passed) {
            if (into.has(id) || !child.slots.some((candidate) => candidate.id === id)) continue;
            into.add(id);
            changed = true;
          }
        }
      }
    }
  }
  return new Map([...received].map(([table, ids]) => [table.template.export, ids]));
}

/**
 * Literal type text of an opaque type: schema names map to JSON forms, an icon (`LucideIcon`) to its
 * name, other foreign types to `Json`.
 */
function opaqueType(type: string): string {
  const text = type.replace(/\bLucideIcon\b/gu, "string");
  if (text === "CollectionName") return "string";
  if (text === "Where<CollectionName>") return "WhereLiteral";
  const names = text.replace(/"(?:[^"\\]|\\.)*"/gu, '""').match(/\b[A-Z][A-Za-z0-9_]*/gu) ?? [];
  return text === "never" ||
    text.includes("=>") ||
    names.some((name) => name !== "Readonly" && name !== "Record")
    ? "Json"
    : text;
}

const propertyKey = (key: string): string =>
  /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key) ? key : JSON.stringify(key);

function literalType(type: TypeFact): string {
  switch (type.kind) {
    case "string":
    case "date":
      return "string";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "literal-union":
      return type.values.map((value) => JSON.stringify(value)).join(" | ");
    case "nullable":
      return `${literalType(type.inner)} | null`;
    case "optional":
      return `${literalType(type.inner)} | undefined`;
    case "object":
      return `{ ${Object.entries(type.members)
        .map(([key, member]) =>
          member.kind === "optional"
            ? `readonly ${propertyKey(key)}?: ${literalType(member.inner)}`
            : `readonly ${propertyKey(key)}: ${literalType(member)}`,
        )
        .join("; ")} }`;
    case "opaque":
      return opaqueType(type.text);
  }
}

function slotValueType(table: TemplateSlotTable, slot: TemplateSlot, optional: boolean): string {
  const kinds = slotParamKinds(table, slot);
  const ref =
    kinds.length === 0
      ? ""
      : ` | ParamRef<${kinds.map((kind) => JSON.stringify(kind)).join(" | ")}>`;
  const node = `TemplateNode<${slot.templates === undefined ? "ChildTemplateName" : slot.templates.map((name) => JSON.stringify(name)).join(" | ")}>`;
  switch (slot.kind) {
    // A row-keys slot also takes the computed `columnsOf(...)`, a filter-fields slot
    // `filtersOf(...)`, a form's `multiline` slot `multilineOf(...)` and a boolean slot `not(...)`
    // or `falseUnless(...)`.
    case "literal":
      return `${literalType(slot.type as TypeFact)}${ref}${slot.from === "row-keys" ? " | ColumnsOf" : ""}${slot.from === "filter-fields" ? " | FiltersOf" : ""}${slot.id === "multiline" ? " | MultilineOf" : ""}${(slot.type as TypeFact | undefined)?.kind === "boolean" ? " | Not | FalseUnless | WhileSet" : ""}`;
    case "field-path":
      return `string${ref}`;
    case "scope-binding":
      return "ScopeRef";
    case "expression":
      return "ExprRef";
    case "external-reference":
      return `ExternalRef${ref}`;
    case "child-template":
      return optional ? `${node} | When<${node}>` : node;
    case "child-list":
      return `readonly (${node} | When<${node}>)[]`;
  }
}

/**
 * `template-slots.gen.ts`: the blueprint value type of every slot of every library template, and
 * apart from them each stub's (`StubName`, `StubSlots`), which only recipe `instance` entries name
 *; blueprints name `TemplateName` only, so never a stub.
 */
export function renderSlotTypes(records: readonly LibraryTemplateRecordV1[]): string {
  const tables = records
    .filter((record) => record.stub !== true)
    .map((record) => record.table as TemplateSlotTable);
  const stubs = records
    .filter((record) => record.stub === true)
    .map((record) => record.table as TemplateSlotTable);
  const identify = libraryIdentity(tables);
  const provided = providedSlotIds(tables, identify);
  const open = { id: "", kind: "child-list", scope: [] } as unknown as TemplateSlot;
  const union = (names: readonly string[]): string[] =>
    names.length === 0
      ? ["  never;"]
      : names.map(
          (name, index) => `  | ${JSON.stringify(name)}${index === names.length - 1 ? ";" : ""}`,
        );
  const slotsOf = (table: TemplateSlotTable): string => {
    const name = table.template.export;
    const slots = table.slots.map((slot) => {
      if (libraryTemplateSlotFillCompletedV1(table, slot))
        return `    readonly ${propertyKey(slot.id)}?: never;`;
      // A stub is never a child, so no parent provides its slots.
      const optional =
        !slot.required ||
        provided.get(name)?.has(slot.id) === true ||
        !templateSlotActiveV1(table, slot, {});
      return `    readonly ${propertyKey(slot.id)}${optional ? "?" : ""}: ${slotValueType(table, slot, optional)};`;
    });
    return slots.length === 0
      ? `  readonly ${name}: { readonly [slot: string]: never };`
      : [`  readonly ${name}: {`, ...slots, "  };"].join("\n");
  };
  const body = tables.map(slotsOf);
  return [
    "// Generated by scripts/gen-template-tables.mts; do not edit.",
    "// Blueprint value type of each library template slot. A slot is optional",
    "// when the template does not require it or a parent can provide it; gen-blueprint-tables checks",
    "// required and provided slots in context. A slot the fill completes from the schema takes no value.",
    "",
    'import type { ColumnsOf, ExprRef, ExternalRef, FalseUnless, FiltersOf, Json, MultilineOf, Not, ParamRef, ScopeRef, TemplateNode, When, WhereLiteral, WhileSet } from "./define";',
    "",
    "export type TemplateName =",
    ...union(tables.map((table) => table.template.export)),
    "",
    "/** Templates a slot without a `templates` list admits: no page, collection or family part. */",
    "export type ChildTemplateName =",
    ...union(
      tables
        .filter((table) => blueprintChildAllowed(open, table, identify))
        .map((table) => table.template.export),
    ),
    "",
    "export interface TemplateSlots {",
    ...body,
    "}",
    "",
    "/** Stubs, which recipe `instance` entries fill; no blueprint names one. */",
    "export type StubName =",
    ...union(stubs.map((table) => table.template.export)),
    "",
    "export interface StubSlots {",
    ...stubs.map(slotsOf),
    "}",
    "",
  ].join("\n");
}

function assertSafeOutput(outputPath: string): void {
  const inside = relative(REPO, outputPath);
  if (inside.startsWith("..") || resolve(REPO, inside) !== outputPath) {
    throw new Refusal(`generated output escapes the workspace: ${toPosix(outputPath)}`);
  }
  if (
    templateModuleFiles().some((file) => join(TEMPLATE_DIR, file) === outputPath) ||
    stubModuleFiles().some((file) => join(STUB_DIR, file) === outputPath)
  ) {
    throw new Refusal(`generated output would overwrite a template module: ${toPosix(outputPath)}`);
  }
  try {
    const stats = lstatSync(outputPath);
    if (!stats.isFile())
      throw new Refusal(`generated output is not a regular file: ${toPosix(outputPath)}`);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function writeOutput(outputPath: string, rendered: string): void {
  let wrote: boolean;
  try {
    wrote = writeFileIfChanged(outputPath, rendered);
  } catch (error) {
    throw new Refusal(
      `generated output write failed: ${String((error as Error).message ?? error)}`,
    );
  }
  console.log(
    `${NAME}: ${wrote ? "wrote" : "unchanged"} ${toPosix(relative(REPO, outputPath))} (${Buffer.byteLength(rendered, "utf8")} bytes)`,
  );
}

function checkOutput(outputPath: string, rendered: string, what: string): number {
  let actual: string | null = null;
  try {
    actual = readFileSync(outputPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (actual !== rendered) {
    console.error(
      `${NAME}: ${what} are stale: ${toPosix(relative(REPO, outputPath))}\n${NAME}: rerun without --check to regenerate`,
    );
    return 1;
  }
  console.log(
    `${NAME}: library template ${what} up to date (${toPosix(relative(REPO, outputPath))})`,
  );
  return 0;
}

export function main(argv: readonly string[]): number {
  let args: Arguments;
  try {
    args = parseArguments(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`${NAME}: ${error.message}\n${usage()}`);
      return 2;
    }
    throw error;
  }
  try {
    const outputPath = resolve(REPO, args.output ?? DEFAULT_OUTPUT);
    const slotsPath = resolve(REPO, args.slotsOutput ?? DEFAULT_SLOTS_OUTPUT);
    assertSafeOutput(outputPath);
    assertSafeOutput(slotsPath);
    const records = readTemplates();
    const rendered = renderTables(records);
    const slots = renderSlotTypes(records);
    for (const record of records)
      console.log(`${NAME}: ${record.export} ${record.basis.tableHash}`);
    if (args.mode === "check")
      return Math.max(
        checkOutput(outputPath, rendered, "tables"),
        checkOutput(slotsPath, slots, "slot types"),
      );
    writeOutput(outputPath, rendered);
    writeOutput(slotsPath, slots);
    return 0;
  } catch (error) {
    if (error instanceof Refusal) {
      console.error(`${NAME}: ${error.message}`);
      return 1;
    }
    console.error(`${NAME}: refused: ${String((error as Error)?.message ?? error).split("\n")[0]}`);
    return 1;
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
