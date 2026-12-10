import { describe, expect, test } from "vitest";

import { derivationAuthorityV1, resolvedDerivationContextV1 } from "../src/project-revision-codecs";
import { createColdProjectRevisionPreparer } from "../src/project-revision-preparer";

const UTF8 = new TextEncoder();
const TEXT = new TextDecoder("utf-8", { ignoreBOM: true });

function context() {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        Object.freeze({
          revision: 1 as const,
          name: `${kind}-component`,
          version: "v1",
          bytes: UTF8.encode(kind),
        }),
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

/** Cold opening preparation of exact module bytes under the given auto-repair setting. */
async function prepareOpening(files: readonly (readonly [string, string])[], autoRepair?: boolean) {
  const preparer = createColdProjectRevisionPreparer(
    Object.freeze({
      accepted: () => null,
      loadAccepted: async () => Object.freeze({ kind: "missing" as const }),
    }) as never,
    autoRepair === undefined ? undefined : { autoRepair },
  );
  return preparer.prepare(
    Object.freeze({
      kind: "project-opening" as const,
      source: Object.freeze({
        revision: 1 as const,
        files: Object.freeze(
          files.map(([path, text]) =>
            Object.freeze({
              path,
              kind: "module" as const,
              bytes: UTF8.encode(text),
            }),
          ),
        ),
      }),
      assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
      derivationContext: context(),
    }) as never,
    new AbortController().signal,
  );
}

describe("default authoring settings keep the agent's bytes", () => {
  // BUG-006 trace: one file lacks an import the roster could supply; the other
  // file carries comments that canonical print would drop.
  const APP = [
    "export function App() {",
    "  const [count] = createSignal(0);",
    "  return <div>{count()}</div>;",
    "}",
    "",
  ].join("\n");
  const OTHER = "// keep this comment\nexport const other = 1; // and this one\n";

  // Renamed from "...and rewrites nothing": a `refused` cold-opening attempt (see
  // `ColdOpeningAttempt`'s `"refused"` variant in project-revision-preparer.ts) carries only
  // `diagnostics` and `work`, never rewritten source bytes, so there is nothing byte-level this
  // test could assert beyond the diagnostic itself. It does assert the diagnostic names the file
  // (`candidateFile`, `withCandidateFile`), matching `docs/specs/diagnostics.md` "Candidate
  // refusal location parameters".
  test("a missing import refuses naming the exact provider and the file", async () => {
    const attempt = await prepareOpening([
      ["app/App.tsx", APP],
      ["app/other.ts", OTHER],
    ]);
    expect(attempt).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_UNRESOLVED_IMPORT",
          fault: "user",
          // Located at the first reference to the unbound name (BUG-005).
          message: expect.stringContaining("(candidate app/App.tsx:2:19)"),
          repair: {
            id: "fix-import",
            params: {
              name: "createSignal",
              candidates: ["solid-js#createSignal"],
              candidateFile: "app/App.tsx",
              candidateStart: APP.indexOf("createSignal"),
              candidateLine: 2,
              candidateColumn: 19,
            },
          },
        },
      ],
    });
  });

  test("a className file with comments is accepted byte-identical", async () => {
    const view = [
      "// banner comment",
      'import { createSignal } from "solid-js";',
      "export function App() {",
      "  const [count] = createSignal(0); // trailing comment",
      '  return <div className="p-4">{count()}</div>;',
      "}",
      "",
    ].join("\n");
    const attempt = await prepareOpening([
      ["app/App.tsx", view],
      ["app/other.ts", OTHER],
    ]);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    const stored = new Map(
      attempt.prepared.facts.source.source.files.map(
        (file) => [file.path, TEXT.decode(file.bytes)] as const,
      ),
    );
    expect(stored).toEqual(
      new Map([
        ["app/App.tsx", view],
        ["app/other.ts", OTHER],
      ]),
    );
  });
});

describe("auto-repair edits only the repaired spans", () => {
  // BUG-006 trace with auto-repair on.
  const APP = [
    "export function App() {",
    "  const [count] = createSignal(0);",
    "  return <div>{count()}</div>;",
    "}",
    "",
  ].join("\n");
  const OTHER = [
    "// keep this comment",
    "export function helper(a: number) {",
    "    return a+1 // trailing",
    "}",
    "",
  ].join("\n");

  test("inserts one import line and leaves untouched files byte-identical", async () => {
    const attempt = await prepareOpening(
      [
        ["app/App.tsx", APP],
        ["app/other.ts", OTHER],
      ],
      true,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    const stored = new Map(
      attempt.prepared.facts.source.source.files.map(
        (file) => [file.path, TEXT.decode(file.bytes)] as const,
      ),
    );
    expect(stored.get("app/other.ts")).toBe(OTHER);
    expect(stored.get("app/App.tsx")).toBe(`import { createSignal } from "solid-js";\n${APP}`);
    expect(attempt.prepared.facts.derived.rewrites).toEqual([]);
  });

  test("appends after the last import, groups one provider, and renames className only", async () => {
    const view = [
      "// banner",
      'import { onCleanup } from "solid-js"; // kept with its import',
      "",
      "export function App() {",
      "  const [count] = createSignal(0);",
      "  const double = createMemo(() => count() * 2); // trailing",
      "  onCleanup(() => {});",
      '  return <div className="p-4">{double()}</div>;',
      "}",
      "",
    ].join("\n");
    const attempt = await prepareOpening([["app/App.tsx", view]], true);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(TEXT.decode(attempt.prepared.facts.source.source.files[0]!.bytes)).toBe(
      [
        "// banner",
        'import { onCleanup } from "solid-js"; // kept with its import',
        'import { createMemo, createSignal } from "solid-js";',
        "",
        "export function App() {",
        "  const [count] = createSignal(0);",
        "  const double = createMemo(() => count() * 2); // trailing",
        "  onCleanup(() => {});",
        '  return <div class="p-4">{double()}</div>;',
        "}",
        "",
      ].join("\n"),
    );
  });

  test("a refusal addresses the agent's text before any repair", async () => {
    // `className` precedes the refused operator on its line, and the missing
    // import would shift every later line if it were inserted first.
    const lines = [
      "export function App() {",
      "  const [count] = createSignal(0);",
      '  return <div className="p-4">{count() ||= 2}</div>;',
      "}",
      "",
    ];
    const text = lines.join("\n");
    const attempt = await prepareOpening([["app/App.tsx", text]], true);
    expect(attempt).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_UNSUPPORTED_SOURCE_FORM",
          fault: "user",
          repair: {
            params: {
              candidateFile: "app/App.tsx",
              candidateStart: text.indexOf("||="),
              candidateLine: 3,
              candidateColumn: lines[2]!.indexOf("||=") + 1,
            },
          },
        },
      ],
    });
  });
});
