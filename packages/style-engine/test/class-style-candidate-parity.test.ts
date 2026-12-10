import { Scanner } from "@tailwindcss/oxide";
import { normalizeProjectModules, printModule } from "@karst/nf-transform";
import { describe, expect, test } from "vitest";

import { discoverProjectSourceCandidates } from "../src/project-candidates";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

describe("class candidate discovery matches native Tailwind across source expressions", () => {
  test.each([
    {
      name: "direct Solid object, including a disabled key",
      source:
        'export function App(props: {}) { return <div class={{ "p-4 flex": true, hidden: false }} />; }',
      candidates: ["p-4", "flex", "hidden"],
    },
    {
      name: "named values and lookup tables",
      source:
        'const tones = { normal: "text-blue-500", error: "text-red-500" }; export function App(props: { invalid: boolean }) { return <div class={props.invalid ? tones.error : tones.normal} />; }',
      candidates: ["text-blue-500", "text-red-500"],
    },
    {
      name: "ordinary helper bodies and arguments",
      source:
        'function compose(value: string) { return "inline-flex " + value; } export function App(props: {}) { return <div class={compose("items-center")} />; }',
      candidates: ["inline-flex", "items-center"],
    },
    {
      name: "className objects with reactive conditions",
      source:
        'export function App(props: {}) { const active = () => false; return <div className={{ "bg-blue-500": active(), "p-2": true }} />; }',
      candidates: ["bg-blue-500", "p-2"],
    },
    {
      name: "complete literals in arrays and callbacks",
      source:
        'const options = ["rounded-lg", "shadow-sm"]; function choose() { return options.map(value => value).join(" "); } export function App(props: {}) { return <div class="block" />; }',
      candidates: ["rounded-lg", "shadow-sm", "block"],
    },
    {
      name: "dynamic token construction follows native scanner limits",
      source:
        "export function App(props: { tone: string }) { return <div class={`p-4 bg-${props.tone}-500`} />; }",
      candidates: ["p-4"],
    },
  ])("$name", async ({ source, candidates }) => {
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const documents = project.files.map((file) => ({
      content: printModule(file.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      extension: "tsx",
    }));
    const native = new Scanner({ sources: [] }).scanFiles(documents);
    const actual = await discoverProjectSourceCandidates({
      candidateDiscovery: "tailwind-scanner",
      modules: project.files,
      sourceSet: {
        documents: [],
        sourceNone: false,
        includeGlobs: [],
        excludeGlobs: [],
        inlineSafelist: [],
      },
      provenance: { origin: "session", generationTier: "workspace-author" },
    });

    expect(actual.ok).toBe(true);
    if (!actual.ok) throw new Error(actual.diagnostic.code);
    expect([...actual.tokens].sort()).toEqual([...new Set(native)].sort());
    expect(actual.tokens).toEqual(expect.arrayContaining(candidates));
    expect(actual.tokens).not.toContain("bg-purple-500");
  });
});
