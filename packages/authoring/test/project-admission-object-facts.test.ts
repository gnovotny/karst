import { describe, expect, it } from "vitest";
import { projectAdmissionObjectFactsV1 } from "../src/project-admission-object-facts.js";
import { deriveColdProjectFacts } from "../src/project-revision-preparer.js";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";

const encoder = new TextEncoder();
function context() {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        {
          revision: 1,
          name: `${kind}-fixture`,
          version: "1",
          bytes: encoder.encode(kind),
        },
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: authority("parser-compiler"),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
}
async function project(source: string, css?: string) {
  return projectFiles([
    { path: "src/changed.ts", kind: "module", bytes: encoder.encode(source) },
    {
      path: "src/unrelated.ts",
      kind: "module",
      bytes: encoder.encode("export function unrelated() { return 0; }"),
    },
    ...(css === undefined
      ? []
      : [{ path: "src/styles.css", kind: "stylesheet" as const, bytes: encoder.encode(css) }]),
  ]);
}
async function projectFiles(
  files: Array<{
    readonly path: string;
    readonly kind: "module" | "stylesheet";
    readonly bytes: Uint8Array;
  }>,
) {
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: { revision: 1, files },
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    )
  ).facts;
}

describe("prepared authored-object policy inventory", () => {
  it("counts exact updates and removals without projecting unrelated modules", async () => {
    const before = await project(
      "export function keep() { return 1; }\nexport function remove() { return 2; }",
    );
    const after = await project("export function keep() { return 3; }");
    const projected: string[] = [];
    const previous = projectAdmissionObjectFactsV1(before, ["src/changed.ts"]);
    const current = projectAdmissionObjectFactsV1(after, ["src/changed.ts"], (operation, path) => {
      if (operation === "authored-owner-projection") projected.push(path);
    });
    const priorByKey = new Map(previous.map((row) => [row.key, row.revision]));
    const currentKeys = new Set(current.map((row) => row.key));
    expect(previous).toHaveLength(3);
    expect(current).toHaveLength(2);
    expect(current.filter((row) => priorByKey.get(row.key) !== row.revision)).toHaveLength(2);
    expect(previous.filter((row) => !currentKeys.has(row.key))).toHaveLength(1);
    expect(projected).toEqual(["src/changed.ts"]);
  });

  it("retains stylesheet identity and proves its removal as an absent addressed owner", async () => {
    const before = await project("export const value = 1;", "body { color: red; }");
    const after = await project("export const value = 1;");
    const prior = projectAdmissionObjectFactsV1(before, ["src/styles.css"]);
    expect(prior).toHaveLength(1);
    expect(prior[0]?.key).toBe(JSON.stringify([1, "src/styles.css"]));
    expect(projectAdmissionObjectFactsV1(after, ["src/styles.css"])).toEqual([]);
  });

  it("resolves an addressed JSX head through an unchanged imported owner", async () => {
    const facts = await projectFiles([
      {
        path: "src/changed.tsx",
        kind: "module",
        bytes: encoder.encode(
          'import { Marker } from "./Marker";\n' +
            "export function App() { return <main><Marker /></main>; }\n",
        ),
      },
      {
        path: "src/Marker.tsx",
        kind: "module",
        bytes: encoder.encode("export function Marker() { return <span />; }\n"),
      },
    ]);

    const projected: string[] = [];
    const rows = projectAdmissionObjectFactsV1(facts, ["src/changed.tsx"], (operation, path) => {
      if (operation === "authored-owner-projection") projected.push(path);
    });

    expect(rows).toContainEqual(
      expect.objectContaining({
        key: expect.stringContaining("src/changed.tsx"),
        authoredSite: expect.objectContaining({ siteKind: "element" }),
      }),
    );
    expect(rows.every((row) => !row.key.includes("src/Marker.tsx"))).toBe(true);
    expect(projected).toEqual(["src/changed.tsx"]);
  });

  it("resolves an addressed JSX head imported through an unchanged re-exporting module", async () => {
    // Normalization routes the import to the declaring module, while the
    // resolution target is the barrel; both must be binding context.
    const facts = await projectFiles([
      {
        path: "src/changed.tsx",
        kind: "module",
        bytes: encoder.encode(
          'import { Marker } from "./ui/index";\n' +
            "export function App() { return <main><Marker /></main>; }\n",
        ),
      },
      {
        path: "src/ui/index.ts",
        kind: "module",
        bytes: encoder.encode('export { Marker } from "./Marker";\n'),
      },
      {
        path: "src/ui/Marker.tsx",
        kind: "module",
        bytes: encoder.encode("export function Marker() { return <span />; }\n"),
      },
    ]);

    const projected: string[] = [];
    const rows = projectAdmissionObjectFactsV1(facts, ["src/changed.tsx"], (operation, path) => {
      if (operation === "authored-owner-projection") projected.push(path);
    });

    expect(rows).toContainEqual(
      expect.objectContaining({
        key: expect.stringContaining("src/changed.tsx"),
        authoredSite: expect.objectContaining({ siteKind: "element" }),
      }),
    );
    expect(rows.every((row) => !row.key.includes("src/ui/"))).toBe(true);
    expect(projected).toEqual(["src/changed.tsx"]);
  });
});
