/**
 * Cold-parity harness.
 *
 * A corpus of modules with comments in the import region, file headers, notes between statements,
 * inline import comments and trailing comments; a generator of NF edits over each module; and the
 * six equalities every applied edit must satisfy against cold normalization of its printed text.
 * An edit that reads an export it does not import refuses KST_UNRESOLVED_IMPORT instead, as cold normalization
 * refuses its print; its `fix-import` repair must then apply the edit with every equality.
 * It reads only public entry points (`normalizeProjectModulesSync`, `applyNfOperationsV1`,
 * `printProject`, the issued file fields, `authenticatedAuthoredSourceOccurrencesOf` and
 * `normalizationSidecarOfV1`), and finds nodes by source span and child-index path, never by an NF
 * kind's child layout.
 */
import {
  authenticatedAuthoredSourceOccurrencesOf,
  normalizationSidecarOfV1,
  normalizeProjectModulesSync,
  type NormFile,
  type NormProject,
  type ProjectSource,
  sourceUseRowsV1,
} from "../../src/project";
import {
  applyNfOperationsV1,
  type NfOperationsOutcomeV1,
  type NfOperationV1,
  type NfPlacementV1,
} from "../../src/nf-operations";
import { printProject } from "../../src/print-project";
import type { AssemblyRecordV1 } from "@karst/nf-core";
import {
  assemblyMarker,
  assemblyRecordFixture,
  instanceMarker,
  instanceRecordFixture,
} from "./assembly-record";
import { FIXTURE_CATALOG_RECORDS } from "./catalog-records";

const PARITY_PATH = "app/main.tsx";

const OPTIONS = { admitsVehicleSpecifier: (specifier: string) => specifier === "solid-js" };

/** Modules every corpus module may import from. */
const PARITY_BASE: ProjectSource = [
  {
    path: "app/m.tsx",
    source:
      "export type A = { x: number };\nexport type B = { y: number };\nexport const b = 1;\n" +
      "export const c = 2;\nexport function C() { return <i />; }\nexport function E() { return <u />; }\n",
  },
  { path: "app/n.ts", source: "export type N = { n: number };\nexport const n1 = 3;\n" },
  { path: "app/bar.ts", source: 'export { b, C } from "./m";\nexport type { A, B } from "./m";\n' },
];

/** Project bindings an edit may add, with an expression or type that uses each. */
const ADDABLE = [
  { path: "app/m.tsx", name: "c", use: "c" },
  { path: "app/m.tsx", name: "B", use: ":B" },
  { path: "app/n.ts", name: "n1", use: "n1" },
  { path: "app/n.ts", name: "N", use: ":N" },
  { path: "app/m.tsx", name: "E", use: "<E />" },
] as const;

/**
 * Import region shapes: the statements, the uses `v` makes of their locals (`:T` is a type use,
 * anything else a value expression), locals the statements import but nothing uses, and a
 * component `el` renders.
 */
interface Shape {
  readonly name: string;
  readonly imports: string;
  readonly uses: readonly string[];
  readonly unused?: readonly string[];
  readonly element?: string;
}
const SHAPES: readonly Shape[] = [
  { name: "named", imports: 'import { b } from "./m";', uses: ["b"] },
  { name: "aliased", imports: 'import { b as bb } from "./m";', uses: ["bb"] },
  { name: "typeonly", imports: 'import type { A } from "./m";', uses: [":A"] },
  { name: "typeonly2", imports: 'import type { A, B as BB } from "./m";', uses: [":A", ":BB"] },
  { name: "inlinetype", imports: 'import { type A, b } from "./m";', uses: [":A", "b"] },
  {
    name: "inlinetype-alias",
    imports: 'import { type A as AA, b as bb, c } from "./m";',
    uses: [":AA", "bb", "c"],
  },
  { name: "unusedtype", imports: 'import { type A, b } from "./m";', uses: ["b"], unused: [":A"] },
  { name: "unusedtypeonly", imports: 'import type { A } from "./m";', uses: [], unused: [":A"] },
  { name: "component", imports: 'import { C, b } from "./m";', uses: ["b"], element: "C" },
  { name: "reexport", imports: 'export { b } from "./m";', uses: [] },
  { name: "reexport-type", imports: 'export type { A } from "./m";', uses: [] },
  {
    name: "package",
    imports: 'import { createSignal } from "solid-js";',
    uses: ["createSignal(1)[0]()"],
  },
  {
    name: "package-type",
    imports: 'import { type JSX, createSignal } from "solid-js";',
    uses: [":JSX.Element", "createSignal(1)[0]()"],
  },
  { name: "barrel", imports: 'import { type A, b } from "./bar";', uses: [":A", "b"] },
  {
    name: "barrel-component",
    imports: 'import { C, type A } from "./bar";',
    uses: [":A"],
    element: "C",
  },
  {
    name: "two-stmts",
    imports: 'import { b } from "./m";\nimport type { A } from "./m";',
    uses: [":A", "b"],
  },
  {
    name: "two-modules",
    imports: 'import { b } from "./m";\nimport { type N, n1 } from "./n";',
    uses: [":N", "b", "n1"],
  },
  {
    name: "multiline",
    imports: 'import {\n  type A,\n  b,\n  c,\n} from "./m";',
    uses: [":A", "b", "c"],
  },
  {
    name: "mixed",
    imports: 'import { createSignal } from "solid-js";\nimport { type A, b } from "./m";',
    uses: [":A", "b", "createSignal(1)[0]()"],
  },
  {
    name: "reexport-import",
    imports: 'export { b } from "./m";\nimport { c } from "./m";',
    uses: ["c"],
  },
  {
    name: "import-reexport",
    imports: 'import { type A, c } from "./m";\nexport type { B } from "./m";',
    uses: [":A", "c"],
  },
];

const types = (uses: readonly string[]) =>
  uses.filter((use) => use.startsWith(":")).map((use) => use.slice(1));
const values = (uses: readonly string[]) => uses.filter((use) => !use.startsWith(":"));

/** `export const v…;` reading `uses`; `note` puts a comment after the first value. */
function vOf(uses: readonly string[], note = false): string {
  const annotation = types(uses).length === 0 ? "" : `: ${[...types(uses), "unknown"].join(" | ")}`;
  const read = values(uses).map((use, index) => (index === 0 && note ? `${use} /* in-v */` : use));
  return `export const v${annotation} = ${read.length === 0 ? "0" : `[${read.join(", ")}]`};`;
}

/**
 * How a module's body carries comments: none; leading, detached, inner and trailing comments of
 * its statements (`notes`); or comments on type and interface members, a doc comment and a comment
 * inside a declaration's head as well (`decls`). `assembly` puts the module's assembly record
 * between its imports and its statements, away from where a print writes it.
 */
type Notes = "plain" | "notes" | "decls" | "instances" | "assembly";

/** The statements after the import region. */
function bodyOf(shape: Shape, notes: Notes): string {
  const read = values(shape.uses)[0] ?? "1";
  const element = shape.element === undefined ? "" : `export const el = <${shape.element} />;\n`;
  if (notes === "instances")
    return `${instanceMarker(instanceRecordFixture("i:parity"))}\n${vOf(shape.uses)}\nexport function f() {\n  return ${read};\n}\n/** @template-instance-member i:parity c:child 0 */\nexport const w = 0;\n${element}`;
  if (notes === "plain" || notes === "assembly") {
    return `${notes === "assembly" ? `${assemblyMarker()}\n` : ""}${vOf(shape.uses)}\nexport function f() {\n  return ${read};\n}\nexport const w = 0;\n${element}`;
  }
  const decls =
    notes === "notes"
      ? ""
      : "/** doc-t */\nexport type T = {\n  // mem-a\n  a: number; // tr-a\n  /* mem-b */ b: string;\n};\n\n" +
        "// gap-i\n\nexport interface I {\n  x: T; // tr-ix\n  // mem-y\n  y: number;\n}\n";
  const head = notes === "notes" ? "export function f()" : "export /* hd-f */ function f()";
  return (
    `// note-v\n${vOf(shape.uses, true)}\n\n// gap-f\n\n${decls}${head} {\n  // fn-x\n  return ${read};\n}\n` +
    `export const w = 0; // tr-w\n${element}`
  );
}

/** Token ends of `text` (and 0): the gaps a comment can sit in. */
function gaps(text: string): number[] {
  const out = new Set([0]);
  const token = /"[^"]*"|[A-Za-z_$][\w$]*|[^\s]/gu;
  for (const match of text.matchAll(token)) out.add(match.index + match[0].length);
  return [...out].sort((a, b) => a - b);
}

/** `comment` inserted at gap `at` of `text`; a line comment ends its line. */
function insertAt(text: string, at: number, comment: string): string {
  const head = text.slice(0, at);
  const tail = text.slice(at).replace(/^ /u, "");
  const separator = comment.startsWith("//") ? "\n" : " ";
  return `${head}${at > 0 && !head.endsWith("\n") ? " " : ""}${comment}${tail.length === 0 && separator === "\n" ? "" : separator}${tail}`;
}

interface ParityModule {
  readonly label: string;
  readonly shape: Shape;
  readonly source: string;
}

/** The complete corpus, in a fixed order. */
function parityCorpus(): readonly ParityModule[] {
  const out: ParityModule[] = [];
  for (const shape of SHAPES) {
    const statements = shape.imports.split("\n");
    // `multiline` is one statement over several lines.
    const first = shape.name === "multiline" ? shape.imports : statements[0]!;
    const rest = shape.name === "multiline" ? "" : shape.imports.slice(first.length);
    const add = (label: string, imports: string, notes: Notes | boolean) => {
      const body: Notes = notes === true ? "notes" : notes === false ? "plain" : notes;
      out.push({
        label: `${shape.name}/${label}${body === "plain" ? "" : `+${body}`}`,
        shape,
        source: `${imports}\n${bodyOf(shape, body)}`,
      });
    };
    for (const notes of ["plain", "notes"] as const) {
      add("plain", shape.imports, notes);
      add("header", `/* hdr-x */\n\n${shape.imports}`, notes);
      add("line-header", `// hdr-y\n\n${shape.imports}`, notes);
      add("leading", `// ld-x\n${shape.imports}`, notes);
      add("trailing", `${first} // tr-x${rest}`, notes);
      add("gap", `${shape.imports}\n\n// gap-x\n`, notes);
      if (statements.length > 1 && shape.name !== "multiline") {
        add("between", `${statements[0]}\n// betw-x\n${statements.slice(1).join("\n")}`, notes);
      }
    }
    add("plain", shape.imports, "instances");
    add("plain", shape.imports, "assembly");
    add("plain", shape.imports, "decls");
    add("header", `/* hdr-x */\n\n${shape.imports}`, "decls");
    add("trailing", `${first} // tr-x${rest}`, "decls");
    add("gap", `${shape.imports}\n\n// gap-x\n`, "decls");
    if (statements.length > 1 && shape.name !== "multiline") {
      add("between", `${statements[0]}\n// betw-x\n${statements.slice(1).join("\n")}`, "decls");
    }
    gaps(first).forEach((gap, index) => {
      for (const style of ["block", "line"] as const) {
        const tag = `in-${index}`;
        const inner = insertAt(first, gap, style === "block" ? `/* ${tag} */` : `// ${tag}`);
        add(`${style}@${index}`, `${inner}${rest}`, index % 2 === 1);
        if (style === "block" && index > 0 && gap < first.length) {
          const lines = `${inner}${rest}`.split("\n");
          lines[0] = `${lines[0]} // tr-x`;
          add(`block@${index}+trailing`, lines.join("\n"), index % 2 === 0);
          add(`block@${index}+header`, `/* hdr-x */\n\n${inner}${rest}`, index % 2 === 1);
          add(`block@${index}+gap`, `${inner}${rest}\n\n// gap-x\n`, index % 2 === 0);
        }
      }
    });
  }
  return out;
}

interface ParityEdit {
  readonly label: string;
  /** The operations, given the module's cold normalization (node handles name its ids). */
  readonly operations: (file: NormFile) => readonly NfOperationV1[];
}

const declaration = (name: string) =>
  ({ kind: "declaration", scope: "module", path: PARITY_PATH, name }) as const;
const create = (placement: NfPlacementV1, source: string): NfOperationV1 => ({
  kind: "declaration.create",
  owner: { kind: "module", path: PARITY_PATH },
  placement,
  source,
});
const replace = (name: string, source: string): NfOperationV1 => ({
  kind: "declaration.replace",
  target: declaration(name),
  source,
});
/** Module placements; `end` follows the last declaration of the shape's body. */
const placements = (shape: Shape): readonly (readonly [string, NfPlacementV1])[] => [
  ["start", { kind: "start" }],
  ["before-v", { kind: "before", target: declaration("v") }],
  ["after-v", { kind: "after", target: declaration("v") }],
  ["after-f", { kind: "after", target: declaration("f") }],
  ["end", { kind: "after", target: declaration(shape.element === undefined ? "w" : "el") }],
];
/** A declaration of `name` reading `use` (`:T` for a type). */
const declarationUsing = (name: string, use: string) =>
  use.startsWith(":") ? `const ${name}: ${use.slice(1)} | null = null;` : `const ${name} = ${use};`;

/** Every edit the generator makes over `module`. */
function parityEdits(module: ParityModule): readonly ParityEdit[] {
  const { shape, source } = module;
  const out: ParityEdit[] = [];
  const add = (label: string, ...operations: NfOperationV1[]) =>
    out.push({ label, operations: () => operations });
  const [start, , , , end] = placements(shape);
  for (const [label, placement] of placements(shape))
    add(`create@${label}`, create(placement, "const z = 1;"));
  // First use of a binding the import region retains unused.
  for (const use of shape.unused ?? []) {
    for (const [label, placement] of [start!, end!]) {
      add(`first-use ${use}@${label}`, create(placement, declarationUsing("z", use)));
    }
  }
  // Import binding add: ensure a binding the region does not name, then use it.
  const imports = (name: string) => new RegExp(`\\b${name}\\b`, "u").test(shape.imports);
  for (const binding of ADDABLE) {
    if (imports(binding.name)) continue;
    const ensure: NfOperationV1 = {
      kind: "module.import.ensure",
      module: { kind: "module", path: PARITY_PATH },
      binding: {
        kind: "project",
        declaration: {
          kind: "declaration",
          scope: "module",
          path: binding.path,
          name: binding.name,
        },
      },
    };
    add(
      `add ${binding.name}@start`,
      ensure,
      create({ kind: "start" }, declarationUsing("z", binding.use)),
    );
    if (!binding.use.startsWith("<"))
      add(`add ${binding.name} in v`, ensure, replace("v", vOf([...shape.uses, binding.use])));
  }
  // A read of a project export the module does not import, without `module.import.ensure`.
  const unbound = !imports("c");
  if (unbound) add("unbound c@start", create({ kind: "start" }, "const z = c;"));
  // Import binding remove: drop every use, the type uses, or the value uses of `v`.
  if (shape.uses.length > 0) add("replace v unused", replace("v", vOf([])));
  if (types(shape.uses).length > 0 && values(shape.uses).length > 0) {
    add("replace v values only", replace("v", vOf(values(shape.uses))));
    add("replace v types only", replace("v", vOf(shape.uses.filter((use) => use.startsWith(":")))));
  }
  // The module's assembly record: set or replaced, and removed where the module holds one.
  const record = (value?: AssemblyRecordV1): NfOperationV1 => ({
    kind: "module.assembly.set",
    module: { kind: "module", path: PARITY_PATH },
    ...(value === undefined ? {} : { record: value }),
  });
  add("record set", record(assemblyRecordFixture("a:parity", { collection: "tasks" })));
  if (source.includes("@assembly")) add("record remove", record());
  add("replace w", replace("w", "export const w = 1;"));
  if (shape.element !== undefined) add("replace el", replace("el", "export const el = <i />;"));
  add("replace f", replace("f", "export function f() {\n  return 2;\n}"));
  // Import binding remove of every import: no use of any binding remains.
  if (shape.uses.length > 0 || shape.element !== undefined) {
    add(
      "replace every use",
      replace("v", vOf([])),
      replace("f", "export function f() {\n  return 2;\n}"),
      ...(shape.element === undefined ? [] : [replace("el", "export const el = <i />;")]),
    );
  }
  // Declarations whose members, doc comment and head carry comments.
  if (source.includes("export type T")) {
    add("replace T", replace("T", "export type T = { a: number; b: number };"));
    add("replace I", replace("I", "export interface I {\n  x: T;\n  y: string;\n}"));
    add("create@before-T", create({ kind: "before", target: declaration("T") }, "const z = 1;"));
    add("create@after-I", create({ kind: "after", target: declaration("I") }, "const z = 1;"));
    for (const binding of ADDABLE.filter(
      (entry) => entry.use.startsWith(":") && !imports(entry.name),
    )) {
      add(
        `add ${binding.name} in T`,
        {
          kind: "module.import.ensure",
          module: { kind: "module", path: PARITY_PATH },
          binding: {
            kind: "project",
            declaration: {
              kind: "declaration",
              scope: "module",
              path: binding.path,
              name: binding.name,
            },
          },
        },
        replace("T", `export type T = { a: number; b: ${binding.use.slice(1)} };`),
      );
    }
  }
  // Placement at the start of a function body, before its inner note.
  const body = source.indexOf("{\n", source.indexOf("function f("));
  out.push({
    label: "create in f@start",
    operations: (file) => [
      {
        kind: "declaration.create",
        owner: nodeAt(
          file,
          authenticatedAuthoredSourceOccurrencesOf(file),
          body,
          source.indexOf("\n}", body) + 2,
        ),
        placement: { kind: "start" },
        source: "const z = 1;",
      },
    ],
  });
  // Expression replacement of each value use in `v` and of `f`'s returned expression.
  const targets: { label: string; start: number }[] = [];
  let at = source.indexOf(" = ", source.indexOf("export const v"));
  for (const use of values(shape.uses)) {
    at = source.indexOf(use, at);
    targets.push({ label: use, start: at });
    at += use.length;
  }
  const read = values(shape.uses)[0];
  if (read !== undefined) {
    targets.push({
      label: `return ${read}`,
      start: source.indexOf("return ", body) + "return ".length,
    });
  }
  for (const { label, start } of targets) {
    const end = start + label.replace(/^return /u, "").length;
    for (const replacement of unbound ? ["0", "c"] : ["0"]) {
      out.push({
        label: `expression ${label} -> ${replacement}`,
        operations: (file) => [
          {
            kind: "expression.replace",
            target: nodeAt(file, sourceUseRowsV1(file), start, end),
            source: replacement,
          },
        ],
      });
    }
  }
  return out;
}

/** A node handle on the issued source row with exactly this span; rows name nodes by child-index path. */
function nodeAt(
  file: NormFile,
  rows:
    | readonly { start: number; end: number; occurrencePath: string | readonly number[] }[]
    | null
    | undefined,
  start: number,
  end: number,
) {
  const row = rows?.find((candidate) => candidate.start === start && candidate.end === end);
  if (row === undefined) throw new Error(`no issued source row spans [${start}, ${end})`);
  const occurrence =
    typeof row.occurrencePath === "string"
      ? row.occurrencePath.split(".").slice(1).map(Number)
      : [...row.occurrencePath];
  const node = occurrence.reduce((parent, index) => parent.children[index]!, file.nf);
  return { kind: "node", path: PARITY_PATH, id: node.id, occurrence } as const;
}

const normalizeParityModule = (source: string): NormProject =>
  normalizeProjectModulesSync([...PARITY_BASE, { path: PARITY_PATH, source }], {
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    ...OPTIONS,
  });

/**
 * The six equalities of the plan, in order, `hunks` in place of `print-idempotent` for a spliced
 * module, and `issued-fields`: every other field normalization issues for the file (the restart sidecar's imports, CSS imports, unresolved imports, use
 * provenance, source-map occurrences and inline server function offsets).
 */
const PARITY_CHECKS = [
  "nf",
  "imports",
  "comments",
  "occurrences",
  "comment-once",
  "print-idempotent",
  "hunks",
  "issued-fields",
] as const;
export type ParityCheck = (typeof PARITY_CHECKS)[number];

export type ParityOutcome =
  /** `repaired`: the outcome of the edit after its `fix-import` repair, when that repair created the import. */
  | {
      readonly kind: "refused";
      readonly code: string;
      readonly reason: string;
      readonly repaired?: ParityOutcome;
    }
  | { readonly kind: "unchanged" }
  | { readonly kind: "cold-refused"; readonly code: string; readonly text: string }
  | {
      readonly kind: "applied";
      readonly failed: readonly ParityCheck[];
      readonly text: string;
      readonly diff: Readonly<Partial<Record<ParityCheck, string>>>;
    };

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
        )
      : value;
const canonical = (value: unknown) => JSON.stringify(sorted(value));
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&");

/**
 * The import a `fix-import` candidate names (`./m#c` or `solid-js#createSignal`), as the
 * `module.import.ensure` that adds it.
 */
function candidateImport(candidate: string): NfOperationV1 | undefined {
  const [specifier = "", name = ""] = candidate.split("#");
  const module = { kind: "module", path: PARITY_PATH } as const;
  if (!specifier.startsWith("./")) {
    return {
      kind: "module.import.ensure",
      module,
      binding: { kind: "package", packageName: specifier, exportName: name },
    };
  }
  const target = PARITY_BASE.find(
    ({ path }) => path.replace(/\.tsx?$/u, "") === `app/${specifier.slice(2)}`,
  );
  return target === undefined
    ? undefined
    : {
        kind: "module.import.ensure",
        module,
        binding: {
          kind: "project",
          declaration: { kind: "declaration", scope: "module", path: target.path, name },
        },
      };
}

/**
 * Applies `operations` to `project` and checks the six equalities against cold normalization. A
 * KST_UNRESOLVED_IMPORT `fix-import` refusal naming one candidate is checked through its repair: ensuring that
 * import first must create it, and the repaired edit must pass.
 */
function checkColdParity(
  project: NormProject,
  source: string,
  operations: readonly NfOperationV1[],
): ParityOutcome {
  const outcome = applyNfOperationsV1({
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    files: project.files,
    operations,
  });
  if (outcome.kind === "applied") return appliedParity(source, outcome);
  const refused = refusal(outcome);
  const { code, repair } = outcome.diagnostic;
  const candidates = (repair.params as { candidates?: unknown } | undefined)?.candidates;
  const ensure =
    code === "KST_UNRESOLVED_IMPORT" &&
    repair.id === "fix-import" &&
    Array.isArray(candidates) &&
    candidates.length === 1
      ? candidateImport(String(candidates[0]))
      : undefined;
  if (ensure === undefined) return refused;
  const repaired = applyNfOperationsV1({
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    files: project.files,
    operations: [ensure, ...operations],
  });
  if (repaired.kind === "refused") return { ...refused, repaired: refusal(repaired) };
  return repaired.operations[0]!.status === "created"
    ? { ...refused, repaired: appliedParity(source, repaired) }
    : refused;
}

function refusal(
  outcome: Extract<NfOperationsOutcomeV1, { kind: "refused" }>,
): Extract<ParityOutcome, { kind: "refused" }> {
  const params = outcome.diagnostic.repair.params as { reason?: string } | undefined;
  return { kind: "refused", code: outcome.diagnostic.code, reason: String(params?.reason ?? "") };
}

/** The six equalities and `issued-fields` of an applied edit of the module `source`. */
function appliedParity(
  source: string,
  outcome: Extract<NfOperationsOutcomeV1, { kind: "applied" }>,
): ParityOutcome {
  const changed = outcome.changed.find((row) => row.path === PARITY_PATH);
  if (changed === undefined) return { kind: "unchanged" };
  const { file, text } = changed;
  let cold: NormProject;
  try {
    cold = normalizeParityModule(text);
  } catch (error) {
    return {
      kind: "cold-refused",
      code: String((error as { code?: unknown }).code ?? error),
      text,
    };
  }
  const coldFile = cold.files.find((row) => row.path === PARITY_PATH)!;
  const diff: Partial<Record<ParityCheck, string>> = {};
  const compare = (check: ParityCheck, edited: string, expected: string) => {
    if (edited !== expected) diff[check] = `edit:  ${edited}\ncold:  ${expected}`;
  };
  compare("nf", canonical(file.nf), canonical(coldFile.nf));
  compare("imports", canonical(file.imports), canonical(coldFile.imports));
  compare("comments", canonical(file.sourceComments), canonical(coldFile.sourceComments));
  compare(
    "occurrences",
    canonical(authenticatedAuthoredSourceOccurrencesOf(file)),
    canonical(authenticatedAuthoredSourceOccurrencesOf(coldFile)),
  );
  const counts = [...source.matchAll(/\/\/ [a-z0-9-]+|\/\* [a-z0-9-]+ \*\//gu)].map(
    ([comment]) =>
      `${comment} x${text.match(new RegExp(`${escape(comment)}(?![a-z0-9-])`, "gu"))?.length ?? 0}`,
  );
  compare("comment-once", counts.filter((count) => !count.endsWith(" x1")).join(", "), "");
  // A spliced module keeps its authored bytes, so its text is its hunks applied to the source and
  // not the canonical print.
  if (changed.hunks === undefined) {
    compare(
      "print-idempotent",
      JSON.stringify(text),
      JSON.stringify(printProject(cold).find((row) => row.path === PARITY_PATH)!.text),
    );
  } else {
    let applied = "";
    let cursor = 0;
    for (const hunk of changed.hunks) {
      applied += source.slice(cursor, hunk.start) + hunk.text;
      cursor = hunk.end;
    }
    compare("hunks", JSON.stringify(text), JSON.stringify(applied + source.slice(cursor)));
  }
  const issued = (row: NormFile) => {
    const sidecar = normalizationSidecarOfV1(row);
    if (sidecar === undefined) return "no sidecar";
    // The six equalities already compare the rest.
    const { sourceComments: _comments, ...rest } = sidecar;
    return canonical(rest);
  };
  compare("issued-fields", issued(file), issued(coldFile));
  const failed = PARITY_CHECKS.filter((check) => diff[check] !== undefined);
  return { kind: "applied", failed, text, diff };
}

export interface ParityCase {
  readonly label: string;
  readonly module: ParityModule;
  readonly edit: ParityEdit;
}

/** Every corpus module crossed with its generated edits, in a fixed order. */
export function parityCases(): readonly ParityCase[] {
  return parityCorpus().flatMap((module) =>
    parityEdits(module).map((edit) => ({
      label: `${module.label} :: ${edit.label}`,
      module,
      edit,
    })),
  );
}

/** Runs `case_`, normalizing each module once through `basis`. */
export function runParityCase(case_: ParityCase, basis: Map<string, NormProject>): ParityOutcome {
  let project = basis.get(case_.module.source);
  if (project === undefined) {
    project = normalizeParityModule(case_.module.source);
    basis.set(case_.module.source, project);
  }
  const file = project.files.find((row) => row.path === PARITY_PATH)!;
  return checkColdParity(project, case_.module.source, case_.edit.operations(file));
}

/** The failed checks of an applied edit; any other outcome is one failure naming it. */
export function parityFailures(outcome: ParityOutcome): readonly string[] {
  switch (outcome.kind) {
    case "applied":
      return outcome.failed;
    case "refused":
      return outcome.repaired === undefined
        ? [`refused ${outcome.code} ${outcome.reason}`]
        : parityFailures(outcome.repaired).map((failure) => `${outcome.code} repair: ${failure}`);
    case "cold-refused":
      return [`cold-refused ${outcome.code}`];
    case "unchanged":
      return ["unchanged"];
  }
}

/** The edit's printed text and each failed check's edit and cold values, for an assertion message. */
export function describeParityOutcome(case_: ParityCase, outcome: ParityOutcome): string {
  const lines = [case_.label, "--- source", case_.module.source];
  if (outcome.kind === "refused" && outcome.repaired !== undefined) {
    lines.push(`--- ${outcome.code} repaired`);
    outcome = outcome.repaired;
  }
  if (outcome.kind === "applied" || outcome.kind === "cold-refused")
    lines.push("--- edited", outcome.text);
  if (outcome.kind === "applied")
    for (const check of outcome.failed) lines.push(`--- ${check}`, outcome.diff[check]!);
  return lines.join("\n");
}

/**
 * Edit-vs-cold disagreements on the tree this harness was checked in on (2026-10-05). Each entry
 * covers its cases exactly and names what they fail: checks, or an outcome other than `applied` as
 * `parityFailures` spells it. The harness asserts exactly that, so a fix turns its cases red until
 * the entry is deleted. Do not add entries to make a change pass.
 */
export const KNOWN_PARITY_FAILURES: readonly {
  readonly id: string;
  /** The smallest reproduction found. */
  readonly repro: string;
  readonly covers: (case_: ParityCase) => boolean;
  readonly failed: readonly (
    | ParityCheck
    | `${"refused" | "cold-refused"} ${string}`
    | "unchanged"
  )[];
}[] = [];

/**
 * The failures `case_` is known to have: none, unless a known entry covers it. An outcome other
 * than `applied` leaves no checks to fail, so it replaces any covering entry's checks.
 */
export function expectedParityFailures(case_: ParityCase): readonly string[] {
  const failed: readonly string[] = KNOWN_PARITY_FAILURES.filter((entry) =>
    entry.covers(case_),
  ).flatMap((entry) => entry.failed);
  const outcomes = failed.filter(
    (failure) => !(PARITY_CHECKS as readonly string[]).includes(failure),
  );
  return outcomes.length > 0
    ? [...new Set(outcomes)]
    : PARITY_CHECKS.filter((check) => failed.includes(check));
}

/** `count` cases drawn without replacement by a seeded generator (mulberry32). */
export function sampleParityCases(
  cases: readonly ParityCase[],
  seed: number,
  count: number,
): readonly ParityCase[] {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const order = cases.map((_, index) => index);
  for (let index = order.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(next() * (index + 1));
    [order[index], order[swap]] = [order[swap]!, order[index]!];
  }
  return order
    .slice(0, count)
    .sort((a, b) => a - b)
    .map((index) => cases[index]!);
}
