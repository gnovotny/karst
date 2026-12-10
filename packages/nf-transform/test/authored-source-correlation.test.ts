import {
  authenticatedAuthoredSourceOccurrencesOf,
  authenticatedSourceMapOccurrencesOf,
  issuedNormalizationOfV1,
  restoreNormalizedFileV1,
  printTopLevelDeclWithSites,
  printModule,
  normalizeProjectModules,
} from "../src/index";
import { describe, expect, test } from "vitest";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

describe("authenticated authored-source occurrence correlation", () => {
  test("retains exact selected spans and excludes synthetic normalization wrappers", async () => {
    const source = `function run(value: number) {
  if (value) return 1;
  return 0;
}
const helper = () => 1;
export function App() {
  return <><main /></>;
}
`;
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const file = project.files[0]!;
    const rows = authenticatedAuthoredSourceOccurrencesOf(file);
    expect(rows).not.toBeNull();
    expect(new Set(rows!.map((row) => row.kind))).toEqual(
      new Set([
        "FuncDecl",
        "VarDecl",
        "ComponentDecl",
        "Block",
        "If",
        "Return",
        "Fragment",
        "Element",
      ]),
    );
    expect(rows!.map((row) => source.slice(row.start, row.end))).toContain("if (value) return 1;");
    expect(rows!.map((row) => source.slice(row.start, row.end))).toContain("<><main /></>");
    expect(rows!.some((row) => source.slice(row.start, row.end) === "() => 1")).toBe(false);
    expect(rows!.every((row) => row.contentId.startsWith("b3:"))).toBe(true);

    expect(authenticatedAuthoredSourceOccurrencesOf({ ...file })).toBeNull();
  });

  test("preserves an authored import occurrence through specifier canonicalization", async () => {
    const source =
      'import type { Rows } from "./types.ts";\n' +
      "export function App(props: { rows: Rows<string> }) { return <main />; }\n";
    const project = await normalizeProjectModules(
      [
        { path: "app/types.ts", source: "export type Rows<T> = T[];\n" },
        { path: "app/main.tsx", source },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const file = project.files.find((candidate) => candidate.path === "app/main.tsx")!;
    const importRow = authenticatedAuthoredSourceOccurrencesOf(file)?.find(
      (row) => row.kind === "ImportDecl",
    );

    expect(importRow).toBeDefined();
    expect(source.slice(importRow!.start, importRow!.end)).toBe(
      'import type { Rows } from "./types.ts";',
    );
    expect(file.nf.children[importRow!.occurrencePath[0]!]!.atoms.slice(0, 2)).toEqual([
      "project",
      "app/types.ts",
    ]);
  });
});

describe("authenticated debug occurrence anchors", () => {
  test("keeps duplicate expressions distinct without expanding authored-site identity", async () => {
    const source =
      "function run() { return ((1e3)) + (1_000); } export function App() { return <main />; }";
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const file = project.files[0]!;
    const rows = authenticatedSourceMapOccurrencesOf(file)!;
    const literals = rows.filter((row) => row.kind === "NumLit");
    expect(literals.map((row) => source.slice(row.start, row.end))).toEqual(["1e3", "1_000"]);
    expect(literals[0]!.contentId).toBe(literals[1]!.contentId);
    expect(literals[0]!.occurrencePath).not.toEqual(literals[1]!.occurrencePath);
    expect(
      authenticatedAuthoredSourceOccurrencesOf(file)!.some((row) => row.kind === "NumLit"),
    ).toBe(false);
    expect(authenticatedSourceMapOccurrencesOf({ ...file })).toBeNull();
    const printed = printTopLevelDeclWithSites(
      file.nf.children[0]!,
      undefined,
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    const printedLiterals = literals.map((row) =>
      printed.occurrenceSpans.find(
        (span) =>
          span.occurrencePath ===
          `root${row.occurrencePath
            .slice(1)
            .map((part) => `.${part}`)
            .join("")}`,
      )!,
    );
    expect(
      printedLiterals.map((span) => printed.text.slice(span.startOffset, span.endOffset)),
    ).toEqual(["1000", "1000"]);
    expect(printedLiterals[0]!.startOffset).not.toBe(printedLiterals[1]!.startOffset);
    const canonical = await normalizeProjectModules(
      [
        {
          path: file.path,
          source: printModule(file.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(canonical.files[0]!.nf.id).toBe(file.nf.id);
  });

  test("records calls, optional parts, JSX arrows and object methods from their actual source", async () => {
    const source = `import { For } from "solid-js";
function read(value) { return value?.member?.(1); }
const object = { method(value) { return read(value); } };
export function App(props: { rows: number[]; hit: () => void }) {
  return <main onClick={() => props.hit()}><For each={props.rows}>{item => <b>{item}</b>}</For></main>;
}`;
    const file = (
      await normalizeProjectModules([{ path: "app/main.tsx", source }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
      })
    ).files[0]!;
    const rows = authenticatedSourceMapOccurrencesOf(file)!;
    expect(
      rows
        .filter((row) => row.kind === "ChainMember")
        .map((row) => source.slice(row.start, row.end)),
    ).toEqual(["member"]);
    expect(
      rows.some(
        (row) =>
          row.kind === "ChainCall" && source.slice(row.start, row.end) === "value?.member?.(1)",
      ),
    ).toBe(true);
    expect(
      rows.some(
        (row) =>
          row.kind === "FunctionExpr" &&
          source.slice(row.start, row.end) === "method(value) { return read(value); }",
      ),
    ).toBe(true);
    expect(
      rows.filter((row) => row.kind === "Arrow").map((row) => source.slice(row.start, row.end)),
    ).toEqual(["() => props.hit()", "item => <b>{item}</b>"]);
  });

  test("restores debug spans bound to the exact accepted source without parsing", async () => {
    const source = "export function App() { return <main>{(1e3)}</main>; }";
    const file = (
      await normalizeProjectModules([{ path: "app/main.tsx", source }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      })
    ).files[0]!;
    const sidecar = issuedNormalizationOfV1(file)!;
    const restored = restoreNormalizedFileV1(
      file.nf,
      source,
      structuredClone(sidecar),
      file.imports,
    );
    expect(authenticatedSourceMapOccurrencesOf(restored)).toEqual(
      authenticatedSourceMapOccurrencesOf(file),
    );
    expect(Object.isFrozen(authenticatedSourceMapOccurrencesOf(restored))).toBe(true);
    expect(() => restoreNormalizedFileV1(file.nf, ` ${source}`, sidecar, file.imports)).toThrow(
      "another source",
    );
  });
});
