/**
 * Cold parity of NF edits: a fixed-seed
 * sample of the harness cases in `support/cold-parity.ts`. The exhaustive sweep was removed
 * 2026-10-11; widen `COUNT` locally to sweep after a printer or comment-anchoring change.
 */
import { nodeAtPath } from "@karst/nf-core";
import {
  normalizationSidecarOfV1,
  normalizeProjectModulesSync,
  type NormFile,
  type NormProject,
} from "../src/project";
import { applyNfOperationsV1, type NfOperationV1 } from "../src/nf-operations";
import { issuePrintedNormFileV1 } from "../src/nf-operations/printed-source";
import { printProject } from "../src/print-project";
import { describe, expect, test } from "vitest";
import {
  KNOWN_PARITY_FAILURES,
  describeParityOutcome,
  expectedParityFailures,
  parityCases,
  parityFailures,
  runParityCase,
  sampleParityCases,
} from "./support/cold-parity";
import { FIXTURE_CATALOG_RECORDS } from "./support/catalog-records";

const SEED = 0x5eed_0b;
const COUNT = 800;
const cases = sampleParityCases(parityCases(), SEED, COUNT);
const basis = new Map<string, NormProject>();

test("the sample reaches every operation kind and every known failure", () => {
  const kinds = new Set(cases.flatMap((case_) => case_.edit.label.split(/[ @]/u)[0]!));
  expect([...kinds].sort()).toEqual([
    "add",
    "create",
    "expression",
    "first-use",
    "record",
    "replace",
    "unbound",
  ]);
  // Code edits of a module that holds an assembly record; `record` edits set one. Record removal is
  // rare in the corpus and is asserted by name in nf-operation-splice.test.ts.
  expect(
    cases.some(
      (case_) => case_.module.label.endsWith("+assembly") && case_.edit.label.startsWith("create@"),
    ),
  ).toBe(true);
  for (const entry of KNOWN_PARITY_FAILURES) expect(cases.some(entry.covers), entry.id).toBe(true);
});

describe("an applied edit equals cold normalization of its printed text", () => {
  test.each(cases.map((case_) => [case_.label, case_] as const))("%s", (_label, case_) => {
    const outcome = runParityCase(case_, basis);
    expect(parityFailures(outcome), describeParityOutcome(case_, outcome)).toEqual(
      expectedParityFailures(case_),
    );
  });
});

describe("catalog import refusal parity (#1052)", () => {
  const path = "app/main.tsx";
  const catalogMembership = new Set(["Button", "cn"]);
  const options = {
    admitsVehicleSpecifier: (specifier: string) =>
      specifier === "solid-js" || specifier === "karst/catalog",
    authorImportableMembership: new Map([["karst/catalog", catalogMembership]]),
  };
  test.each([
    { name: "Button", source: "<Button />" },
    { name: "cn", source: '<div class={cn("a", "b")} />' },
  ])(
    "$name refuses with cold normalization's exact provider and repairs explicitly",
    ({ name, source }) => {
      const basis = normalizeProjectModulesSync(
        [{ path, source: "export default function App() { return <main />; }" }],
        { catalogRecords: FIXTURE_CATALOG_RECORDS, ...options },
      );
      const insert: NfOperationV1 = {
        kind: "jsx.insert",
        parent: { kind: "component", path, name: "App" },
        placement: { kind: "last" },
        source,
      };
      const input = { files: basis.files, operations: [insert], catalogMembership };
      const outcome = applyNfOperationsV1({ catalogRecords: FIXTURE_CATALOG_RECORDS, ...input });
      const repair = {
        id: "fix-import",
        params: { name, candidates: [`karst/catalog#${name}`], candidateFile: path },
      };
      expect(outcome).toMatchObject({
        kind: "refused",
        index: 0,
        diagnostic: { code: "KST_UNRESOLVED_IMPORT", repair },
      });
      expect(() =>
        normalizeProjectModulesSync(
          [{ path, source: `export default function App() { return <main>${source}</main>; }` }],
          { catalogRecords: FIXTURE_CATALOG_RECORDS, ...options },
        ),
      ).toThrow(
        expect.objectContaining({
          code: "KST_UNRESOLVED_IMPORT",
          repair: expect.objectContaining({
            id: repair.id,
            params: expect.objectContaining(repair.params),
          }),
        }),
      );
      const fixed = applyNfOperationsV1({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...input,
        operations: [
          {
            kind: "module.import.ensure",
            module: { kind: "module", path },
            binding: { kind: "package", packageName: "karst/catalog", exportName: name },
          },
          insert,
        ],
      });
      expect(fixed.kind).toBe("applied");
      if (fixed.kind !== "applied") throw new Error(fixed.diagnostic.message);
      const cold = normalizeProjectModulesSync(
        fixed.changed.map((row) => ({ path: row.path, source: row.text })),
        { catalogRecords: FIXTURE_CATALOG_RECORDS, ...options },
      );
      expect(fixed.files.map((file) => file.nf)).toEqual(cold.files.map((file) => file.nf));
      expect(fixed.files.map((file) => file.imports)).toEqual(
        cold.files.map((file) => file.imports),
      );
    },
  );
});

/** Name rows: every holder, from normalization and from the printer. */
describe("name rows", () => {
  const sources = [
    {
      path: "app/card.tsx",
      source: `export function Card(props: { title: string; tone: string }) {
  return <h1 class={props.tone}>{props.title}</h1>;
}

export const Badge = ({ label: text, size }: { label: string; size: number }) => <b>{text}{size}</b>;

export type Tone = "a" | "b";

export interface Shape {
  id: string;
  "data-id": string;
  area(): number;
  get size(): number;
  set size(value: number);
}
`,
    },
    {
      path: "app/home.tsx",
      source: "export default function Home() {\n  return <p>home</p>;\n}\n",
    },
    {
      path: "app/form.tsx",
      source:
        'import { action } from "@solidjs/router";\n\nexport function Form(props: {}) {\n' +
        '  return <form action={action(async (data: FormData) => {\n    "use server";\n    console.log(data.get("x"));\n  })}>x</form>;\n}\n',
    },
    { path: "app/index.ts", source: 'export { Card } from "./card";\n' },
    {
      path: "app/data.ts",
      source:
        'import { action, query } from "@solidjs/router";\nimport { action as coreAction } from "solid-js";\n\n' +
        'export const save = action(async () => 1);\nconst load = query(async () => 1, "load");\nexport const run = coreAction(async () => 1);\nexport { load };\n',
    },
    {
      path: "app/main.tsx",
      source: `import { Card as Tile, Badge } from "./card";
import type { Tone } from "./card";
import Home from "./home";
import { createSignal } from "solid-js";

const limit = 3;

function clamp(value: number, { low: min, high }: { low: number; high: number }) {
  const [first, ...rest] = [value, min, high];
  return Math.min(first, rest.length);
}

const Panel = () => <section><Tile title="x" tone="a" /></section>;

export function App(props: { tone: Tone }) {
  const [count, setCount] = createSignal(0);
  setCount(clamp(limit, { low: 1, high: 2 }));
  return <main><Panel></Panel><Badge label="b" size={count()} />{props.tone}<Home /></main>;
}

export { limit, clamp };
export default Panel;
`,
    },
  ];
  const options = { admitsVehicleSpecifier: () => true };
  /** Each row as `<holder kind>:<atom>[:<role>]=<text>`, in source order. */
  const described = (file: NormFile, source: string) =>
    normalizationSidecarOfV1(file)!.nameRows.map((row) => {
      const holder = nodeAtPath(file.nf, row.occurrencePath)!;
      expect(source.slice(row.start, row.end), JSON.stringify(row)).toBe(holder.atoms[row.atom]);
      return `${holder.kind}:${row.atom}${row.role === undefined ? "" : `:${row.role}`}=${source.slice(row.start, row.end)}`;
    });

  test("normalization issues a row for every holder: declarations, binders, imports, export lists, tags, attributes, reads and type members", () => {
    const project = normalizeProjectModulesSync(sources, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...options,
    });
    const rows = new Map(
      project.files.map((file) => [
        file.path,
        described(file, sources.find((entry) => entry.path === file.path)!.source),
      ]),
    );
    // A quoted member name (`"data-id"`) is not spelled by its token alone: it has no row.
    expect(rows.get("app/card.tsx")).toEqual([
      "ComponentDecl:0=Card",
      "ComponentPropsParam:0=props",
      "PropertySig:0=title",
      "PropertySig:0=tone",
      "Element:0=h1",
      "Attr:0=class",
      "PropRead:0=tone",
      "PropRead:0=title",
      "Element:0:closing=h1",
      "ComponentDecl:0=Badge",
      "ComponentParams:0=label",
      "ComponentParams:1=text",
      "PropertySig:0=label",
      "PropertySig:0=size",
      "Element:0=b",
      "Element:0:closing=b",
      "TypeAliasDecl:0=Tone",
      "InterfaceDecl:0=Shape",
      "PropertySig:0=id",
      "MethodSig:0=area",
      "GetterSig:0=size",
      "SetterSig:0=size",
    ]);
    expect(rows.get("app/home.tsx")).toEqual([
      "ComponentDecl:0=Home",
      "Element:0=p",
      "Element:0:closing=p",
    ]);
    // An inline server function's parameters are binders as any function's are.
    expect(rows.get("app/form.tsx")).toEqual([
      "ImportDecl:4=action",
      "ComponentDecl:0=Form",
      "ComponentPropsParam:0=props",
      "Element:0=form",
      "Attr:0=action",
      "Param:0=data",
      "Member:0=log",
      "Member:0=get",
      "Element:0:closing=form",
    ]);
    // A re-export is written once: one row, on its local atom.
    expect(rows.get("app/index.ts")).toEqual(["ImportDecl:4=Card"]);
    expect(rows.get("app/data.ts")).toEqual([
      "ImportDecl:4=action",
      "ImportDecl:7=query",
      "ImportDecl:3=action",
      "ImportDecl:4=coreAction",
      "RouterClientActionDecl:0=save",
      "RouterClientQueryDecl:0=load",
      "CoreActionDecl:0=run",
      "RouterClientQueryDecl:0:export=load",
    ]);
    // An aliased import has a row per token; a shorthand (`high`) has none; `Math.min` is a member name.
    expect(rows.get("app/main.tsx")).toEqual([
      "ImportDecl:6=Card",
      "ImportDecl:7=Tile",
      "ImportDecl:4=Badge",
      "ImportDecl:5=Tone",
      "ImportDecl:4=Home",
      "ImportDecl:4=createSignal",
      "Ident:0=limit",
      "FuncDecl:0=clamp",
      "Param:0=value",
      "PatternProp:0=low",
      "Ident:0=min",
      "PropertySig:0=low",
      "PropertySig:0=high",
      "Ident:0=first",
      "Ident:0=rest",
      "Member:0=min",
      "Member:0=length",
      "ComponentDecl:0=Panel",
      "Element:0=section",
      "Element:0=Tile",
      "Attr:0=title",
      "Attr:0=tone",
      "Element:0:closing=section",
      "ComponentDecl:0=App",
      "ComponentPropsParam:0=props",
      "PropertySig:0=tone",
      "Ident:0=count",
      "Ident:0=setCount",
      "Element:0=main",
      "Element:0=Panel",
      "Element:0:closing=Panel",
      "Element:0=Badge",
      "Attr:0=label",
      "Attr:0=size",
      "PropRead:0=tone",
      "Element:0=Home",
      "Element:0:closing=main",
      "Ident:0:export=limit",
      "FuncDecl:0:export=clamp",
      "ComponentDecl:0:export=Panel",
    ]);
  });

  test("the printer issues the rows cold normalization of its text issues", () => {
    const project = normalizeProjectModulesSync(sources, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...options,
    });
    const issued = new Map<string, NormFile>();
    const printed = printProject(project, undefined, (file, text, spans, metadata) =>
      issued.set(
        file.path,
        issuePrintedNormFileV1(file, text, spans, metadata.names, metadata.comments),
      ),
    );
    const cold = normalizeProjectModulesSync(
      printed.map((file) => ({ path: file.path, source: file.text })),
      { catalogRecords: FIXTURE_CATALOG_RECORDS, ...options },
    );
    for (const file of cold.files) {
      const text = printed.find((entry) => entry.path === file.path)!.text;
      expect(described(issued.get(file.path)!, text), file.path).toEqual(described(file, text));
    }
    // The printer writes a folded export list as `export` on the declaration and the default alias after the statements.
    expect(
      described(
        issued.get("app/main.tsx")!,
        printed.find((entry) => entry.path === "app/main.tsx")!.text,
      ).slice(-1),
    ).toEqual(["ComponentDecl:0:export=Panel"]);
  });
});
