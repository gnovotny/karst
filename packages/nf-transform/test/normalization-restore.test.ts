import { describe, expect, test } from "vitest";
import { assignContentIds, decode, encode, moduleImportLocalsOf } from "@karst/nf-core";
import { canonicalDigestBytes, hashCanonical } from "@karst/crypto";
import { decodeRetainedNfModule, encodeRetainedNfModule } from "@karst/nf-core/retained-module";

import { readFileSync } from "node:fs";

import {
  authenticatedAuthoredSourceOccurrencesOf,
  authenticatedAuthoredSourceTextOf,
  authenticatedNameRowsOf,
  authenticatedSourceCommentsOf,
  issuedNormalizationOfV1,
  issuedSpansOfV1,
  normalizationSidecarOfV1,
  normalizeProjectModules,
  normalizedFileOwnsDeclarationV1,
  restoreNormalizedFileV1,
  restoreNormalizedProjectFilesV1,
  type NormFile,
  authenticatedInlineServerFunctionSitesOf,
  sourceUseRowsV1,
} from "../src/project";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const MAIN = `import { helper } from "./util";
// leading note
export function App(props: {}) {
  const decorate = (label: string, value: unknown) => value;
  const load = decorate("late", async (id: string): Promise<string> => {
    "use server";
    return "task:" + id;
  });
  return <button onClick={() => helper(1)}>{String(load)}</button>; // trailing
}
`;
const UTIL = "export function helper(n: number) { return n + 1; }\n";

async function normalizedMain(): Promise<NormFile> {
  const project = await normalizeProjectModules(
    [
      { path: "app/main.tsx", source: MAIN },
      { path: "app/util.ts", source: UTIL },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  return project.files.find((file) => file.path === "app/main.tsx")!;
}

/** History reads may reuse an issued tree; a cold producer starts without attachments. */
function retainedNf(file: NormFile, mode: "reused" | "detached" = "reused") {
  const nf =
    mode === "reused"
      ? file.nf
      : assignContentIds(decode(encode(file.nf)), (payload) =>
          canonicalDigestBytes(hashCanonical(payload)),
        );
  return decodeRetainedNfModule(encodeRetainedNfModule(nf), file.nf.id);
}

describe("restart normalization restore", () => {
  test("two paths restored onto one shared Module keep their own inline sites and subjects", async () => {
    const project = await normalizeProjectModules(
      [
        { path: "app/a.tsx", source: MAIN },
        { path: "app/b.tsx", source: MAIN },
        { path: "app/util.ts", source: UTIL },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const a = project.files.find((file) => file.path === "app/a.tsx")!;
    const b = project.files.find((file) => file.path === "app/b.tsx")!;
    // A retained-NF read returns one Module per NF id, so both restores bind the same tree.
    const shared = retainedNf(a);
    const [restoredA, restoredB] = restoreNormalizedProjectFilesV1(
      [a, b].map((file) => ({
        nf: shared,
        source: MAIN,
        sidecar: normalizationSidecarOfV1(file)!,
      })),
    );
    const subjects = (file: NormFile) =>
      authenticatedInlineServerFunctionSitesOf(file)!.map((site) => site.subject.modulePath);
    expect(subjects(restoredA!)).toEqual(["app/a.tsx"]);
    expect(subjects(restoredB!)).toEqual(["app/b.tsx"]);
    expect(subjects(a)).toEqual(["app/a.tsx"]);
    expect(authenticatedInlineServerFunctionSitesOf({ ...restoredA! })).toBeNull();
  });

  test.each(["reused", "detached"] as const)(
    "a restored %s tree carries what normalization issued",
    async (mode) => {
      const file = await normalizedMain();
      const sidecar = issuedNormalizationOfV1(file)!;
      expect(sourceUseRowsV1(file)!.length).toBeGreaterThan(0);
      expect(sidecar.inlineServerFunctionOffsets).toHaveLength(1);
      const decoded = JSON.parse(JSON.stringify(sidecar)) as typeof sidecar;
      const nf = retainedNf(file, mode);
      expect(nf === file.nf).toBe(mode === "reused");
      const restored = restoreNormalizedFileV1(nf, MAIN, decoded, file.imports);

      expect(issuedSpansOfV1(restored)).toEqual(issuedSpansOfV1(file));
      expect(authenticatedAuthoredSourceTextOf(restored)).toBe(MAIN);
      expect(sourceUseRowsV1(restored)).toEqual(sourceUseRowsV1(file));
      expect(authenticatedAuthoredSourceOccurrencesOf(restored)).toEqual(
        authenticatedAuthoredSourceOccurrencesOf(file),
      );
      expect(authenticatedSourceCommentsOf(restored)).toEqual(authenticatedSourceCommentsOf(file));
      expect(authenticatedInlineServerFunctionSitesOf(restored)).toEqual(
        authenticatedInlineServerFunctionSitesOf(file),
      );
      expect(moduleImportLocalsOf(restored.nf)).toEqual(moduleImportLocalsOf(file.nf));
      expect(normalizedFileOwnsDeclarationV1(restored, restored.nf.children[0]!)).toBe(true);
      const { sourceComments: _comments, ...rest } = restored;
      const { sourceComments: _fileComments, ...fileRest } = file;
      expect(rest).toEqual(fileRest);
    },
  );

  test("an issue record that does not fit the source or NF is refused", async () => {
    const file = await normalizedMain();
    const sidecar = issuedNormalizationOfV1(file)!;
    const refused = (change: Partial<typeof sidecar>, source = MAIN) =>
      expect(() =>
        restoreNormalizedFileV1(retainedNf(file), source, { ...sidecar, ...change }, file.imports),
      ).toThrow();
    refused({}, `${MAIN} `);
    refused({
      spans: sidecar.spans.map((row, index) =>
        index === 1 ? { ...row, occurrencePath: [99] } : row,
      ),
    });
    refused({
      spans: sidecar.spans.map((row, index) =>
        index === 1 ? { ...row, end: MAIN.length + 1 } : row,
      ),
    });
    refused({ inlineServerFunctionOffsets: [] });
    refused({ sourceComments: { ...sidecar.sourceComments, path: "app/util.ts" } });
  });

  test("a stored span table restores the whole table: CRLF, astral characters, case clauses", async () => {
    const sources = new Map([
      ["app/main.tsx", MAIN],
      ["app/util.ts", UTIL],
      [
        "app/crlf.tsx",
        'export function Crlf() {\r\n  return <p title="a">\r\n    one  two\r\n  </p>;\r\n}\r\n',
      ],
      [
        "app/astral.tsx",
        'export const face = "😀";\nexport function A() { return <b id="😀x">😀 {face}</b>; }\n',
      ],
      [
        "app/pick.ts",
        "export function pick(n: number) {\n  switch (n) {\n    case 1:\n      return 'one';\n" +
          "    default:\n      return 'x';\n  }\n}\n",
      ],
    ]);
    const project = await normalizeProjectModules(
      [...sources].map(([path, source]) => ({ path, source })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const restored = restoreNormalizedProjectFilesV1(
      project.files.map((file) => ({
        nf: retainedNf(file, "detached"),
        source: sources.get(file.path)!,
        sidecar: JSON.parse(JSON.stringify(normalizationSidecarOfV1(file))),
      })),
    );
    restored.forEach((file, at) => {
      expect(issuedSpansOfV1(file)).toEqual(issuedSpansOfV1(project.files[at]!));
      expect(normalizationSidecarOfV1(file)).toEqual(normalizationSidecarOfV1(project.files[at]!));
    });
    const astral = restored.find((file) => file.path === "app/astral.tsx")!;
    const text = sources.get("app/astral.tsx")!;
    expect(
      [...issuedSpansOfV1(astral)!.values()].map((span) => text.slice(span.start, span.end)),
    ).toContain('"😀x"');
  });

  test("a stored span table that does not fit its NF or source is refused", async () => {
    const file = await normalizedMain();
    const sidecar = normalizationSidecarOfV1(file)!;
    const restore = (spans: readonly number[]) => () =>
      restoreNormalizedProjectFilesV1([
        { nf: retainedNf(file), source: MAIN, sidecar: { ...sidecar, spans } },
      ]);
    expect(restore(sidecar.spans)).not.toThrow();
    expect(restore([])).toThrow(/fewer entries/u);
    expect(restore([...sidecar.spans, 0])).toThrow(/more entries/u);
    // The first span (the import statement, at 0) one past the source's end.
    expect(restore([MAIN.length + 2, ...sidecar.spans.slice(1)])).toThrow(/not a span/u);
    // The first child of the second statement (the component) starting before the statement.
    const component = MAIN.indexOf("export function App");
    const entries: number[] = [];
    for (let at = 0, start = 0; at < sidecar.spans.length; at += sidecar.spans[at] === 0 ? 1 : 2) {
      if (sidecar.spans[at] !== 0) start += sidecar.spans[at + 1]!;
      if (sidecar.spans[at] !== 0 && start === component) entries.push(at);
    }
    const statement = entries[0]!;
    const child = statement + 2;
    expect(sidecar.spans[child]).not.toBe(0);
    const shifted = [...sidecar.spans];
    // Its start, relative to the statement's, one before it.
    shifted[child + 1] = -1;
    expect(restore(shifted)).toThrow(/inside its parent's/u);
  });

  test("a name row is restored only where its range spells its holder's atom", async () => {
    const file = await normalizedMain();
    const sidecar = issuedNormalizationOfV1(file)!;
    const decoded = JSON.parse(JSON.stringify(sidecar)) as typeof sidecar;
    expect(
      normalizationSidecarOfV1(
        restoreNormalizedFileV1(retainedNf(file), MAIN, decoded, file.imports),
      )!.nameRows,
    ).toEqual(sidecar.nameRows);
    const app = sidecar.nameRows.find((row) => MAIN.slice(row.start, row.end) === "App")!;
    expect(app).toMatchObject({ occurrencePath: [1], atom: 0 });
    const refused = (nameRows: unknown) =>
      expect(() =>
        restoreNormalizedFileV1(
          retainedNf(file),
          MAIN,
          { ...sidecar, nameRows } as typeof sidecar,
          file.imports,
        ),
      ).toThrow(/name row|name rows/u);
    // Another atom of the holder, another holder, a range one character off, and no rows at all.
    refused(sidecar.nameRows.map((row) => (row === app ? { ...row, atom: 1 } : row)));
    refused(sidecar.nameRows.map((row) => (row === app ? { ...row, occurrencePath: [0] } : row)));
    refused(
      sidecar.nameRows.map((row) =>
        row === app ? { ...row, start: row.start + 1, end: row.end + 1 } : row,
      ),
    );
    refused(sidecar.nameRows.map((row) => (row === app ? { ...row, end: MAIN.length + 1 } : row)));
    refused(undefined);
  });

  test("project restore derives each import manifest from the import nodes", async () => {
    const project = await normalizeProjectModules(
      [
        { path: "app/main.tsx", source: MAIN },
        { path: "app/util.ts", source: UTIL },
        { path: "app/barrel.ts", source: 'export { helper } from "./util";\n' },
        {
          path: "app/use.ts",
          source: 'import { helper } from "./barrel";\nexport const two = helper(1);\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const sources = new Map([
      ["app/main.tsx", MAIN],
      ["app/util.ts", UTIL],
      ["app/barrel.ts", 'export { helper } from "./util";\n'],
      ["app/use.ts", 'import { helper } from "./barrel";\nexport const two = helper(1);\n'],
    ]);
    const restore = (
      forge: (
        path: string,
        sidecar: ReturnType<typeof normalizationSidecarOfV1> & object,
      ) => object,
    ) =>
      restoreNormalizedProjectFilesV1(
        project.files.map((file) => ({
          nf: retainedNf(file),
          source: sources.get(file.path)!,
          sidecar: forge(file.path, normalizationSidecarOfV1(file)!) as never,
        })),
      );
    const use = project.files.find((file) => file.path === "app/use.ts")!;
    expect(use.imports).toEqual([{ local: "helper", imported: "helper", specifier: "./util.ts" }]);
    expect(normalizationSidecarOfV1(use)).not.toHaveProperty("imports");
    const restored = restore((_path, sidecar) => sidecar);
    expect(restored.map((file) => file.imports)).toEqual(project.files.map((file) => file.imports));
    // The stored span table restores and encodes back to the same table.
    expect(restored.map((file) => normalizationSidecarOfV1(file))).toEqual(
      project.files.map((file) => normalizationSidecarOfV1(file)),
    );
    expect(() =>
      restore((path, sidecar) =>
        path === "app/use.ts"
          ? {
              ...sidecar,
              unresolvedProjectImports: [{ local: "gone", imported: "gone", specifier: "./util" }],
            }
          : sidecar,
      ),
    ).toThrow("unresolved import names no import binding");
  });

  test("a file only normalization or restore issued reads as issued", async () => {
    const file = await normalizedMain();
    // A copy, and a file built from the issued one's own fields, were issued by neither.
    for (const made of [{ ...file }, { path: file.path, nf: file.nf, imports: file.imports }]) {
      expect(issuedSpansOfV1(made)).toBeNull();
      expect(authenticatedAuthoredSourceTextOf(made)).toBeNull();
      expect(authenticatedSourceCommentsOf(made)).toBeNull();
      expect(authenticatedNameRowsOf(made)).toBeNull();
      expect(authenticatedInlineServerFunctionSitesOf(made)).toBeNull();
      expect(issuedNormalizationOfV1(made)).toBeUndefined();
      expect(normalizationSidecarOfV1(made)).toBeUndefined();
      expect(normalizedFileOwnsDeclarationV1(made, made.nf.children[0]!)).toBe(false);
    }
    // The issuing functions stay in a module no package subpath exports or re-exports.
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const targets = Object.values(manifest.exports) as string[];
    expect(targets).not.toContain("./src/issued-file-state.ts");
    for (const target of targets) {
      const exported = await import(new URL(`../${target}`, import.meta.url).href);
      expect([target, "issueScope" in exported, "issueSidecars" in exported]).toEqual([
        target,
        false,
        false,
      ]);
    }
  });
});
