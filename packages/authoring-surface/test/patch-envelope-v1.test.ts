import { readFileSync } from "node:fs";
import {
  canonicalSourceChangeV1,
  decodeSourceChangeV1,
  encodeSourceChangeV1,
  type SourceChangeV1,
  type SourceUnitChangeV1,
} from "@karst/authoring";
import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import { describe, expect, test } from "vitest";

import { PATCH_ENVELOPE_TOKENS_V1, PATCH_LIMITS_V1 } from "../src/agent-protocol-patch";
import { AUTHORING_MATCH_INPUTS_V2, ownAuthoringDiagnosticV2 } from "../src/authoring-results-v2";
import { AUTHORING_MATCH_INPUTS_V3, ownAuthoringDiagnosticV3 } from "../src/authoring-results-v3";
import {
  lowerPatchSourceDeltaToSourceChangeV1,
  parsePatchEnvelopeV1,
  prepareParsedPatchSourceChangeV1,
  rebasePatchEnvelopePathsV1,
} from "../src/patch-envelope-v1";
import { preparePatchSourceDeltaV1 as preparePatchSourceDeltaUnderV1 } from "./patch-source-delta";

/** Every case in this file is the served revision-2 lifecycle. */
const preparePatchSourceDeltaV1 = (
  patch: string,
  acceptedSource: Parameters<typeof preparePatchSourceDeltaUnderV1>[1],
) => preparePatchSourceDeltaUnderV1(patch, acceptedSource, AUTHORING_MATCH_INPUTS_V2);

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const source = (path: string, text: string) => Object.freeze({ path, source: text });
const textAt = (
  rows: readonly { readonly path: string; readonly source: string }[],
  path: string,
) => rows.find((row) => row.path === path)?.source;

const PATCH_PARITY = JSON.parse(
  readFileSync(new URL("./fixtures/patch-language-parity.json", import.meta.url), "utf8"),
) as {
  readonly oracle: string;
  readonly cases: readonly {
    readonly name: string;
    readonly patch: string;
    readonly before: Readonly<Record<string, string>>;
    readonly ok: boolean;
    readonly after?: Readonly<Record<string, string>>;
  }[];
};

describe("Patch language compatibility", () => {
  test.each(PATCH_PARITY.cases)("$name", async (fixture) => {
    const accepted = Object.entries(fixture.before).map(([path, text]) => source(path, text));
    const result = await preparePatchSourceDeltaV1(fixture.patch, accepted);
    expect(result.ok).toBe(fixture.ok);
    if (result.ok) {
      expect(
        Object.fromEntries(result.value.prospectiveSource.map((row) => [row.path, row.source])),
      ).toEqual(fixture.after);
      if (result.value.kind === "prepared") {
        expect(textAfter(result.value.sourceChange, fixture.before)).toEqual(fixture.after);
      }
    } else {
      expect(result).not.toHaveProperty("value");
    }
    expect(Object.fromEntries(accepted.map((row) => [row.path, row.source]))).toEqual(
      fixture.before,
    );
  });
});

function sourceText(change: SourceUnitChangeV1): string | undefined {
  return change.operation === "remove-source-unit" ? undefined : DECODER.decode(change.source);
}

/** The source text a lowered Source Change leaves over `before`. */
function textAfter(change: SourceChangeV1, before: Readonly<Record<string, string>>) {
  const after = new Map(Object.entries(before));
  for (const row of change.changes) {
    const text = sourceText(row);
    if (text === undefined) after.delete(row.path);
    else after.set(row.path, text);
  }
  return Object.fromEntries(after);
}

function envelopeTokensIn(value: SourceChangeV1): readonly string[] {
  const encoded = Buffer.from(encodeSourceChangeV1(value)).toString("latin1");
  return [
    PATCH_ENVELOPE_TOKENS_V1.begin,
    PATCH_ENVELOPE_TOKENS_V1.end,
    PATCH_ENVELOPE_TOKENS_V1.addFile,
    PATCH_ENVELOPE_TOKENS_V1.updateFile,
    PATCH_ENVELOPE_TOKENS_V1.deleteFile,
  ].filter((token) => encoded.includes(token));
}

async function refusalCode(
  patch: string,
  accepted: readonly { readonly path: string; readonly source: string }[] = [],
): Promise<string> {
  const result = await preparePatchSourceDeltaV1(patch, accepted);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("fixture unexpectedly prepared");
  return result.diagnostics[0].code;
}

describe("Patch Envelope", () => {
  test("ordered file operations can edit text inserted by an earlier Update", async () => {
    const result = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Update File: src/a.ts",
        "@@",
        "-a",
        "+b",
        "*** Update File: src/a.ts",
        "@@",
        "-b",
        "+c",
        "*** End Patch",
      ].join("\n"),
      [source("src/a.ts", "a\n")],
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(textAt(result.value.prospectiveSource, "src/a.ts")).toBe("c\n");
  });

  test("supports explicit original matching without exposing earlier draft text", async () => {
    const result = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Mode: original",
        "*** Update File: src/a.ts",
        "@@",
        "-aaa",
        "+bbb",
        "@@",
        "-bbb",
        "+ccc",
        "*** End Patch",
      ].join("\n"),
      [source("src/a.ts", "aaa\nbbb\n")],
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(textAt(result.value.prospectiveSource, "src/a.ts")).toBe("bbb\nccc\n");
  });

  test("rejects unknown, repeated, and late mode markers", async () => {
    for (const patch of [
      "*** Begin Patch\n*** Mode: sequential\n*** Add File: src/a.ts\n*** End Patch",
      "*** Begin Patch\n*** Mode: ordered\n*** Mode: original\n*** Add File: src/a.ts\n*** End Patch",
      "*** Begin Patch\n*** Add File: src/a.ts\n*** Mode: original\n*** End Patch",
    ]) {
      const result = await preparePatchSourceDeltaV1(patch, []);
      expect(result).toMatchObject({
        ok: false,
        failure: { kind: "syntax" },
        diagnostics: [{ code: "KST_PATCH_REQUEST_INVALID" }],
      });
    }
  });

  test("projects Add, Update, and Delete atomically and canonicalizes by path", async () => {
    const patch = [
      "*** Begin Patch",
      "*** Delete File: src/z.css",
      "*** Add File: src/a.ts",
      "+export const a = 1;",
      "*** Update File: src/m.tsx",
      "@@",
      " export function M() {",
      "-  return <p>old</p>;",
      "+  return <p>new</p>;",
      " }",
      "*** End Patch",
      "",
    ].join("\n");
    const result = await preparePatchSourceDeltaV1(patch, [
      source("src/m.tsx", "export function M() {\n  return <p>old</p>;\n}\n"),
      source("src/z.css", "body {}\n"),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(result.value.delta.operations.map((row) => [row.operation, row.path])).toEqual([
      ["create", "src/a.ts"],
      ["replace", "src/m.tsx"],
      ["delete", "src/z.css"],
    ]);
    expect(result.value.changed).toEqual({
      created: ["src/a.ts"],
      updated: ["src/m.tsx"],
      deleted: ["src/z.css"],
    });
    expect(result.value.sourceChange.kind).toBe("source-change");
    expect(result.value.sourceChange.version).toBe(1);
    expect(result.value.sourceChange.changes.map((row) => [row.operation, row.path])).toEqual([
      ["create-source-unit", "src/a.ts"],
      ["replace-source-unit", "src/m.tsx"],
      ["remove-source-unit", "src/z.css"],
    ]);
    expect(result.value.prospectiveSource.map((row) => row.path)).toEqual([
      "src/a.ts",
      "src/m.tsx",
    ]);
    expect(textAt(result.value.prospectiveSource, "src/m.tsx")).toBe(
      "export function M() {\n  return <p>new</p>;\n}\n",
    );
    expect(Buffer.from(result.value.canonicalIntent).toString("utf8")).toBe(patch);
  });

  test("admits an empty Add as an exact zero-byte source", async () => {
    const result = await preparePatchSourceDeltaV1(
      "*** Begin Patch\n*** Add File: src/empty.ts\n*** End Patch",
      [],
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(result.value.delta.operations).toEqual([
      { operation: "create", path: "src/empty.ts", targetSource: "" },
    ]);
    expect(result.value.changedUtf8Bytes).toBe(0);
  });

  test("preserves LF/CRLF and the terminal newline while counting rendered changed bytes", async () => {
    const patch = [
      "*** Begin Patch",
      "*** Mode: original",
      "*** Update File: src/a.ts",
      "@@",
      "-a",
      "+b",
      "*** End Patch",
    ].join("\n");
    for (const [eol, expectedBytes] of [
      ["\n", 4],
      ["\r\n", 6],
    ] as const) {
      const result = await preparePatchSourceDeltaV1(patch, [source("src/a.ts", `a${eol}`)]);
      expect(result.ok).toBe(true);
      if (!result.ok || result.value.kind !== "prepared") continue;
      expect(textAt(result.value.prospectiveSource, "src/a.ts")).toBe(`b${eol}`);
      expect(result.value.changedUtf8Bytes).toBe(expectedBytes);
    }
  });

  test("preserves an absent terminal newline", async () => {
    const result = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Mode: original",
        "*** Update File: src/a.ts",
        "@@",
        "-a",
        "+b",
        "*** End Patch",
      ].join("\n"),
      [source("src/a.ts", "a")],
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(textAt(result.value.prospectiveSource, "src/a.ts")).toBe("b");
    expect(result.value.changedUtf8Bytes).toBe(2);
  });

  test("counts additions from the combined final layout when a later hunk deletes the suffix", async () => {
    const patch = [
      "*** Begin Patch",
      "*** Mode: original",
      "*** Update File: src/a.ts",
      "@@",
      "-a",
      "+A",
      "+X",
      "@@",
      "-b",
      "*** Delete File: src/large.css",
      "*** End Patch",
    ].join("\n");
    const result = await preparePatchSourceDeltaV1(patch, [
      source("src/a.ts", "a\nb"),
      source("src/large.css", "x".repeat(PATCH_LIMITS_V1.changedUtf8Bytes - 6)),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(textAt(result.value.prospectiveSource, "src/a.ts")).toBe("A\nX");
    expect(result.value.changedUtf8Bytes).toBe(PATCH_LIMITS_V1.changedUtf8Bytes);
  });

  test("rejects zero-match and multiple-match hunks", async () => {
    const envelope = (old: string) =>
      [
        "*** Begin Patch",
        "*** Mode: original",
        "*** Update File: src/a.ts",
        "@@",
        `-${old}`,
        "+next",
        "*** End Patch",
      ].join("\n");
    const zero = await preparePatchSourceDeltaV1(envelope("missing"), [
      source("src/a.ts", "one\n"),
    ]);
    expect(zero).toMatchObject({
      ok: false,
      failure: {
        kind: "matching",
        mode: "original",
        path: "src/a.ts",
        hunk: 0,
        input: "working-draft",
      },
      diagnostics: [
        {
          code: "KST_PATCH_HUNK_MATCH_FAILED",
          repair: {
            params: {
              hunk: 0,
              mode: "original",
              input: "accepted",
              matches: 0,
              startLines: [],
              omittedStartLines: 0,
            },
          },
        },
      ],
    });
    const multiple = await preparePatchSourceDeltaV1(envelope("same"), [
      source("src/a.ts", "same\nsame\n"),
    ]);
    expect(multiple).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PATCH_HUNK_MATCH_FAILED",
          repair: { params: { hunk: 0, matches: 2, startLines: [1, 2], omittedStartLines: 0 } },
        },
      ],
    });

    const bounded = await preparePatchSourceDeltaV1(envelope("same"), [
      source("src/a.ts", "same\n".repeat(10)),
    ]);
    expect(bounded).toMatchObject({
      ok: false,
      diagnostics: [
        {
          repair: {
            params: {
              matches: 10,
              startLines: [1, 2, 3, 4, 5, 6, 7, 8],
              omittedStartLines: 2,
            },
          },
        },
      ],
    });
  });

  test("spells a zero-match refusal for the bound lifecycle revision", async () => {
    const patch = [
      "*** Begin Patch",
      "*** Mode: original",
      "*** Update File: src/a.ts",
      "@@",
      "-missing",
      "+next",
      "*** End Patch",
    ].join("\n");
    const parsed = parsePatchEnvelopeV1(patch);
    if (!parsed.ok) throw new Error("expected a parsed envelope");
    const bound = [
      Object.freeze({
        path: "src/a.ts",
        source: "one\n",
        contentHash: await sourceContentHash(ENCODER.encode("one\n")),
      }),
    ];

    const two = await prepareParsedPatchSourceChangeV1(
      parsed.value,
      bound,
      AUTHORING_MATCH_INPUTS_V2,
    );
    if (two.ok) throw new Error("expected a refusal");
    expect(two.diagnostics[0]).toMatchObject({
      code: "KST_PATCH_HUNK_MATCH_FAILED",
      message: "patch hunk must match exactly once in accepted; observed 0",
      repair: { params: { input: "accepted" } },
    });
    expect(ownAuthoringDiagnosticV2(two.diagnostics[0]).code).toBe("KST_PATCH_HUNK_MATCH_FAILED");

    const three = await prepareParsedPatchSourceChangeV1(
      parsed.value,
      bound,
      AUTHORING_MATCH_INPUTS_V3,
    );
    if (three.ok) throw new Error("expected a refusal");
    expect(three.diagnostics[0]).toMatchObject({
      code: "KST_PATCH_HUNK_MATCH_FAILED",
      message: "patch hunk must match exactly once in working-draft; observed 0",
      repair: { params: { input: "working-draft" } },
    });
    // A zero-match refusal is the most common revision-3 outcome; its own
    // result owner has to accept the spelling it was given.
    expect(ownAuthoringDiagnosticV3(three.diagnostics[0]).code).toBe("KST_PATCH_HUNK_MATCH_FAILED");
    expect(() => ownAuthoringDiagnosticV2(three.diagnostics[0])).toThrow(/input is invalid/u);
  });

  test.each(["ordered", "original"] as const)(
    "explains a removed JSX line prefix in %s mode without applying it",
    async (mode) => {
      const prefix = `  <CreateRecordForm collection="appointments" fields={[${Array.from(
        { length: 40 },
        (_, index) => `"field${index}"`,
      ).join(", ")}]} multiline={[]}`;
      const line = `${prefix} loadInitialValues={() => ({ title: record().title, notes: record().notes })} onSaved={() => close()} />`;
      const before = `${"// generated source\n".repeat(276)}return (\n${line}\n);\n`;
      const patch = (old: string) =>
        [
          "*** Begin Patch",
          `*** Mode: ${mode}`,
          "*** Update File: src/Edit.tsx",
          "@@",
          " return (",
          `-${old}`,
          `+${line.replace("multiline={[]}", 'multiline={["notes"]}')}`,
          " );",
          "*** End Patch",
        ].join("\n");
      const files = [source("src/Edit.tsx", before)];
      const result = await preparePatchSourceDeltaUnderV1(
        patch(prefix),
        files,
        AUTHORING_MATCH_INPUTS_V3,
      );
      if (result.ok) throw new Error("a prefix must not apply as a whole line");
      expect(result).not.toHaveProperty("value");
      expect(files[0]!.source).toBe(before);
      const diagnostic = result.diagnostics[0];
      expect(diagnostic).toMatchObject({
        code: "KST_PATCH_HUNK_MATCH_FAILED",
        message: expect.stringContaining(
          "removed line matches only the beginning of source line 278 in working-draft",
        ),
        repair: {
          id: "add-exact-patch-context",
          params: {
            input: "working-draft",
            matches: 0,
            startLines: [],
            omittedStartLines: 0,
            partialLinePrefixes: {
              repair: "include-full-line-or-use-source-edit",
              omittedCandidates: 0,
              candidates: [
                {
                  oldLine: 1,
                  kind: "delete",
                  line: 278,
                  column: prefix.length + 1,
                  text: line.slice(prefix.length - 32, prefix.length + 64),
                  startColumn: prefix.length - 31,
                  endColumn: prefix.length + 65,
                },
              ],
            },
          },
        },
      });
      expect(diagnostic.message).toContain("use source_edit for exact substring replacement");
      expect(ownAuthoringDiagnosticV3(diagnostic)).toEqual(diagnostic);
      const repaired = await preparePatchSourceDeltaUnderV1(
        patch(line),
        files,
        AUTHORING_MATCH_INPUTS_V3,
      );
      expect(repaired).toMatchObject({
        ok: true,
        value: {
          prospectiveSource: [
            source("src/Edit.tsx", before.replace("multiline={[]}", 'multiline={["notes"]}')),
          ],
        },
      });
    },
  );

  test("bounds repeated context-line candidates without choosing one", async () => {
    const prefix = "  <CreateRecordForm multiline={[]}";
    const line = `${prefix} loadInitialValues={() => record()} />`;
    const result = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Update File: src/Edit.tsx",
        "@@",
        ` ${prefix}`,
        "-old",
        "+new",
        "*** End Patch",
      ].join("\n"),
      [source("src/Edit.tsx", `${line}\nold\n`.repeat(5))],
    );
    if (result.ok) throw new Error("expected partial-line refusal");
    expect(result.diagnostics[0]).toMatchObject({
      message: expect.stringContaining("5 candidate spans in accepted"),
      repair: {
        params: {
          matches: 0,
          partialLinePrefixes: {
            omittedCandidates: 2,
            candidates: [
              { kind: "context", line: 1 },
              { kind: "context", line: 3 },
              { kind: "context", line: 5 },
            ],
          },
        },
      },
    });
    expect(result.diagnostics[0].message).toContain("No candidate was selected");
    expect(ownAuthoringDiagnosticV2(result.diagnostics[0])).toEqual(result.diagnostics[0]);
    const params = result.diagnostics[0].repair!.params;
    expect(() =>
      ownAuthoringDiagnosticV2({
        ...result.diagnostics[0],
        repair: {
          id: "add-exact-patch-context",
          params: { ...params, matches: 2, startLines: [1, 3] },
        },
      }),
    ).toThrow(/partialLinePrefixes/u);
  });

  test("prefix evidence keeps the failed Update's patch-scratch input", async () => {
    const result = await preparePatchSourceDeltaUnderV1(
      [
        "*** Begin Patch",
        "*** Update File: src/a.ts",
        "@@",
        "-old",
        "+const next = 1;",
        "*** Update File: src/a.ts",
        "@@",
        "-const next",
        "+replacement",
        "*** End Patch",
      ].join("\n"),
      [source("src/a.ts", "old\n")],
      AUTHORING_MATCH_INPUTS_V3,
    );
    expect(result).toMatchObject({
      ok: false,
      failure: { input: "patch-scratch" },
      diagnostics: [
        {
          message: expect.stringContaining("source line 1 in patch-scratch"),
          repair: {
            params: {
              input: "patch-scratch",
              partialLinePrefixes: {
                candidates: [{ line: 1, column: 11, text: "const next = 1;" }],
              },
            },
          },
        },
      ],
    });
    expect(result).not.toHaveProperty("value");
  });

  test("unrelated misses and out-of-context prefixes keep the original refusal", async () => {
    for (const body of [
      "-missing\n+next",
      " missing context\n-const old\n+next",
      "@@ later\n-const old\n+next",
    ]) {
      const result = await preparePatchSourceDeltaV1(
        [
          "*** Begin Patch",
          "*** Update File: src/a.ts",
          ...(body.startsWith("@@") ? [] : ["@@"]),
          body,
          "*** End Patch",
        ].join("\n"),
        [source("src/a.ts", "const old = 1;\nlater\n")],
      );
      if (result.ok) throw new Error("expected ordinary refusal");
      expect(result.diagnostics[0]).toMatchObject({
        code: "KST_PATCH_HUNK_MATCH_FAILED",
        message: "patch hunk has no matching source span in accepted",
      });
      expect(result.diagnostics[0].repair!.params).not.toHaveProperty("partialLinePrefixes");
    }
  });

  describe("a hunk whose lines sit before its search window", () => {
    // The recorded envelope: hunks for lines 3, 45, 57 and then 40.
    const customers = 'const customers = query(listCustomers, "customers");';
    const app = (line40 = customers) =>
      Array.from({ length: 60 }, (_, index) => (index === 39 ? line40 : `line ${index + 1}`))
        .join("\n")
        .concat("\n");
    const hunk = (old: string, context?: string) => [
      context === undefined ? "@@" : `@@ ${context}`,
      `-${old}`,
      `+${old} // changed`,
    ];
    const envelope = (...hunks: string[][]) =>
      ["*** Begin Patch", "*** Update File: src/app.tsx", ...hunks.flat(), "*** End Patch"].join(
        "\n",
      );
    const refusal = async (patch: string, text: string) => {
      const result = await preparePatchSourceDeltaV1(patch, [source("src/app.tsx", text)]);
      if (result.ok) throw new Error("expected a refusal");
      ownAuthoringDiagnosticV2(result.diagnostics[0]);
      return result.diagnostics[0];
    };

    test("after the previous hunk, it names the match and asks for file order", async () => {
      const diagnostic = await refusal(
        envelope(hunk("line 3"), hunk("line 45"), hunk("line 57"), hunk(customers)),
        app(),
      );
      expect(diagnostic).toMatchObject({
        code: "KST_PATCH_HUNK_MATCH_FAILED",
        message:
          "The 4th hunk for src/app.tsx matches line 40, but its search starts at line 58, after the previous hunk. Put the hunks for one file in file order.",
        repair: {
          params: {
            hunk: 3,
            mode: "ordered",
            matches: 0,
            beforeWindow: { line: 40, searchFrom: 58, after: "previous-hunk" },
          },
        },
      });
      // An @@ line found only before the window is the same fact.
      expect(
        (await refusal(envelope(hunk("line 57"), hunk("line 41", customers)), app())).repair!
          .params,
      ).toMatchObject({ hunk: 1, beforeWindow: { line: 40, searchFrom: 58 } });
    });

    test.each(["ordered", "original"] as const)(
      "after its own @@ line, it asks to fix the @@ line, in %s mode",
      async (mode) => {
        const patch = envelope(hunk("line 12", "line 30")).replace(
          "*** Begin Patch",
          `*** Begin Patch\n*** Mode: ${mode}`,
        );
        expect(await refusal(patch, app())).toMatchObject({
          message:
            "The 1st hunk for src/app.tsx matches line 12, but its search starts at line 31, after its @@ line. Fix or remove the @@ line.",
          repair: {
            params: {
              mode,
              matches: 0,
              beforeWindow: { line: 12, searchFrom: 31, after: "context" },
            },
          },
        });
      },
    );

    test("a sequence before the window that differs by a trailing space keeps today's refusal", async () => {
      const diagnostic = await refusal(
        envelope(hunk("line 3"), hunk("line 45"), hunk("line 57"), hunk(customers)),
        app(`${customers} `),
      );
      expect(diagnostic.message).toBe("patch hunk has no matching source span in accepted");
      expect(diagnostic.repair!.params).not.toHaveProperty("beforeWindow");
    });

    test("a match that overlaps the previous hunk keeps today's refusal", async () => {
      const lines = (text: string) => text.split("|");
      // Shared context: hunk 2 starts on hunk 1's last context line, so the hunks are in file order.
      const shared = await refusal(
        envelope(lines("@@| a|-b|+B| c"), lines("@@| c|-d|+D")),
        "a\nb\nc\nd\ne\nf\n",
      );
      // Inside hunk 1's span.
      const inside = await refusal(
        envelope(lines("@@| a|-b|-c|+X"), lines("@@| b|-c|+C")),
        "a\nb\nc\nd\n",
      );
      for (const diagnostic of [shared, inside]) {
        expect(diagnostic).toMatchObject({
          code: "KST_PATCH_HUNK_MATCH_FAILED",
          message: "patch hunk has no matching source span in accepted",
          repair: { params: { hunk: 1, matches: 0 } },
        });
        expect(diagnostic.repair!.params).not.toHaveProperty("beforeWindow");
      }
    });

    test("hunks in file order apply unchanged", async () => {
      const result = await preparePatchSourceDeltaV1(
        envelope(hunk("line 3"), hunk(customers), hunk("line 45"), hunk("line 57")),
        [source("src/app.tsx", app())],
      );
      if (!result.ok || result.value.kind !== "prepared") throw new Error("expected a change");
      expect(textAt(result.value.prospectiveSource, "src/app.tsx")).toBe(
        app()
          .replace("line 3\n", "line 3 // changed\n")
          .replace(`${customers}\n`, `${customers} // changed\n`)
          .replace("line 45\n", "line 45 // changed\n")
          .replace("line 57\n", "line 57 // changed\n"),
      );
    });
  });

  test("addition-only hunks append and context-only hunks validate unchanged source", async () => {
    const append = await preparePatchSourceDeltaV1(
      "*** Begin Patch\n*** Update File: src/a.ts\n@@\n+new\n*** End Patch",
      [source("src/a.ts", "old\n")],
    );
    expect(append).toMatchObject({
      ok: true,
      value: {
        prospectiveSource: [source("src/a.ts", "old\nnew\n")],
      },
    });
    expect(
      await preparePatchSourceDeltaV1(
        "*** Begin Patch\n*** Update File: src/a.ts\n@@\n old\n*** End Patch",
        [source("src/a.ts", "old\n")],
      ),
    ).toMatchObject({ ok: true, value: { kind: "unchanged" } });
  });

  test("rejects overlapping hunks matched against the original source", async () => {
    const result = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Mode: original",
        "*** Update File: src/a.ts",
        "@@",
        " a",
        "-b",
        "+B",
        "@@",
        " b",
        "-c",
        "+C",
        "*** End Patch",
      ].join("\n"),
      [source("src/a.ts", "a\nb\nc\n")],
    );
    expect(result).toMatchObject({
      ok: false,
      failure: {
        kind: "matching",
        mode: "original",
        path: "src/a.ts",
        hunk: 1,
        input: "working-draft",
      },
      diagnostics: [
        {
          code: "KST_PATCH_HUNKS_OVERLAP",
          repair: {
            params: {
              firstHunk: 0,
              secondHunk: 1,
              mode: "original",
            },
          },
        },
      ],
    });
  });

  test("repeated paths collapse to the final delta and missing deletes refuse", async () => {
    expect(
      await preparePatchSourceDeltaV1(
        "*** Begin Patch\n*** Add File: src/a.ts\n+one\n*** Delete File: src/a.ts\n*** End Patch",
        [],
      ),
    ).toMatchObject({ ok: true, value: { kind: "unchanged", addressedPaths: ["src/a.ts"] } });
    expect(
      await preparePatchSourceDeltaV1(
        "*** Begin Patch\n*** Add File: src/a.ts\n+new\n*** End Patch",
        [source("src/a.ts", "old\n")],
      ),
    ).toMatchObject({ ok: true, value: { changed: { updated: ["src/a.ts"] } } });
    expect(await refusalCode("*** Begin Patch\n*** Delete File: src/a.ts\n*** End Patch", [])).toBe(
      "KST_SOURCE_PATH_CONFLICT",
    );
  });

  test("rejects path escape, reserved paths, modules, declarations, and unsupported kinds", async () => {
    for (const path of ["../a.ts", ".karst/a.ts", "src/a.module.css", "src/a.d.ts", "src/a.json"]) {
      expect(await refusalCode(`*** Begin Patch\n*** Add File: ${path}\n*** End Patch`)).toBe(
        "KST_SOURCE_PATH_CONFLICT",
      );
      expect(
        await refusalCode(
          `*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: ${path}\n@@\n old\n*** End Patch`,
          [source("src/a.ts", "old\n")],
        ),
      ).toBe("KST_SOURCE_PATH_CONFLICT");
    }
  });

  test("refuses a same-path move without deleting its source", async () => {
    expect(
      await refusalCode(
        "*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: src/a.ts\n@@\n old\n*** End Patch",
        [source("src/a.ts", "old\n")],
      ),
    ).toBe("KST_PATCH_REQUEST_INVALID");
  });

  test("a later failure discards staged moves and identifies patch-scratch matching", async () => {
    const accepted = [source("src/a.ts", "old\n"), source("src/b.ts", "destination\n")];
    const result = await preparePatchSourceDeltaV1(
      "*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: src/b.ts\n@@\n old\n*** Update File: src/b.ts\n@@\n-missing\n+new\n*** End Patch",
      accepted,
    );
    expect(result).toMatchObject({
      ok: false,
      failure: { kind: "matching", path: "src/b.ts", input: "patch-scratch" },
    });
    expect(result).not.toHaveProperty("value");
    expect(accepted).toEqual([source("src/a.ts", "old\n"), source("src/b.ts", "destination\n")]);
  });

  test("rejects unpaired surrogates before UTF-8 accounting", async () => {
    const result = await preparePatchSourceDeltaV1(
      "*** Begin Patch\n*** Add File: src/a.ts\n+\ud800\n*** End Patch",
      [],
    );
    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_PATCH_REQUEST_INVALID", repair: { params: { reason: "unpaired-surrogate" } } },
      ],
    });
  });

  test("refuses added text holding a control character other than tab, LF and CR", async () => {
    const added = await preparePatchSourceDeltaV1(
      "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-const re = /x/;\n+const re = /^\u0000d$/;\n*** End Patch",
      [source("src/a.ts", "const re = /x/;\n")],
    );
    expect(added).toMatchObject({
      ok: false,
      failure: { kind: "syntax" },
      diagnostics: [
        {
          code: "KST_PATCH_REQUEST_INVALID",
          message:
            "Added text for src/a.ts holds U+0000 at line:column 5:15 of the patch; only tab, line feed and carriage return are allowed. A backslash is \\\\ in JSON.",
          repair: { params: { reason: "control-character", field: "patch", index: 4 } },
        },
      ],
    });
    expect(ownAuthoringDiagnosticV2(added.ok ? undefined : added.diagnostics[0]).code).toBe(
      "KST_PATCH_REQUEST_INVALID",
    );
    expect(
      await refusalCode("*** Begin Patch\n*** Add File: src/b.ts\n+a\n+\u001fb\n*** End Patch"),
    ).toBe("KST_PATCH_REQUEST_INVALID");
    // The line is counted in the patch as sent: a leading blank line and a heredoc wrapper count.
    const wrapped = await preparePatchSourceDeltaV1(
      "\n<<'EOF'\n*** Begin Patch\n*** Add File: src/b.ts\n+a\n+\u001fb\n*** End Patch\nEOF",
      [],
    );
    expect(wrapped.ok ? undefined : wrapped.diagnostics[0].message).toMatch(
      /^Added text for src\/b\.ts holds U\+001F at line:column 6:2 of the patch;/u,
    );
    // A context or deleted line is not written; tab is written as sent.
    expect(
      await preparePatchSourceDeltaV1(
        "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\u000c\n+\ty\n*** End Patch",
        [source("src/a.ts", "x\u000c\n")],
      ),
    ).toMatchObject({ ok: true });
  });

  test("original mode still refuses mixed or bare-CR source", async () => {
    const patch =
      "*** Begin Patch\n*** Mode: original\n*** Update File: src/a.ts\n@@\n-a\n+b\n*** End Patch";
    expect(await refusalCode(patch, [source("src/a.ts", "a\r")])).toBe("KST_PATCH_REQUEST_INVALID");
    expect(await refusalCode(patch, [source("src/a.ts", "a\r\nb\n")])).toBe(
      "KST_PATCH_REQUEST_INVALID",
    );
  });

  test("rejects malformed markers, section bodies, and trailing prose", async () => {
    for (const patch of [
      "*** begin Patch\n*** Add File: src/a.ts\n*** End Patch",
      "*** Begin Patch\n*** Add File: src/a.ts\nplain\n*** End Patch",
      "*** Begin Patch\n*** Add File: src/a.ts\n*** End Patch\nprose",
    ]) {
      expect(await refusalCode(patch, [source("src/a.ts", "old\n")])).toBe(
        "KST_PATCH_REQUEST_INVALID",
      );
    }
  });

  test("enforces the exact path byte boundary", async () => {
    const atLimit = `${"a".repeat(PATCH_LIMITS_V1.pathUtf8Bytes - 3)}.ts`;
    const success = await preparePatchSourceDeltaV1(
      `*** Begin Patch\n*** Add File: ${atLimit}\n*** End Patch`,
      [],
    );
    expect(success.ok).toBe(true);
    const over = `${"a".repeat(PATCH_LIMITS_V1.pathUtf8Bytes - 2)}.ts`;
    const failure = await preparePatchSourceDeltaV1(
      `*** Begin Patch\n*** Add File: ${over}\n*** End Patch`,
      [],
    );
    expect(failure).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_PATCH_REQUEST_TOO_LARGE", repair: { params: { axis: "path-utf8-bytes" } } },
      ],
    });
  });

  test("enforces the exact envelope byte boundary before parsing", async () => {
    const prefix = "*** Begin Patch\n*** Add File: src/a.css\n+";
    const suffix = "\n*** End Patch";
    const payload = "x".repeat(PATCH_LIMITS_V1.envelopeUtf8Bytes - prefix.length - suffix.length);
    expect((await preparePatchSourceDeltaV1(`${prefix}${payload}${suffix}`, [])).ok).toBe(true);
    const over = await preparePatchSourceDeltaV1(`${prefix}${payload}x${suffix}`, []);
    expect(over).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PATCH_REQUEST_TOO_LARGE",
          repair: { params: { axis: "envelope-utf8-bytes" } },
        },
      ],
    });
  });

  test("returns unchanged for a byte-identical replacement after validating its hunk", async () => {
    const result = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Update File: src/a.ts",
        "@@",
        "-same",
        "+same",
        "*** End Patch",
      ].join("\n"),
      [source("src/a.ts", "same\n")],
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        kind: "unchanged",
        addressedPaths: ["src/a.ts"],
        changedUtf8Bytes: 10,
      },
    });
  });

  test("keeps no-op members addressed while omitting them from the raw delta", async () => {
    const result = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Add File: src/a.ts",
        "+export const a = 1;",
        "*** Update File: src/z.ts",
        "@@",
        "-same",
        "+same",
        "*** End Patch",
      ].join("\n"),
      [source("src/z.ts", "same\n")],
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(result.value.addressedPaths).toEqual(["src/a.ts", "src/z.ts"]);
    expect(result.value.delta.operations.map((operation) => operation.path)).toEqual(["src/a.ts"]);
    expect(result.value.changed).toEqual({ created: ["src/a.ts"], updated: [], deleted: [] });
    expect(result.value.changedUtf8Bytes).toBe(30);
  });

  test("enforces the 64-operation boundary", async () => {
    const envelope = (count: number) =>
      [
        "*** Begin Patch",
        ...Array.from({ length: count }, (_, index) => `*** Add File: src/a${index}.ts`),
        "*** End Patch",
      ].join("\n");
    expect((await preparePatchSourceDeltaV1(envelope(64), [])).ok).toBe(true);
    const over = await preparePatchSourceDeltaV1(envelope(65), []);
    expect(over).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_PATCH_REQUEST_TOO_LARGE", repair: { params: { axis: "file-operations" } } },
      ],
    });
  });

  test("enforces the 128-hunk boundary", async () => {
    const sourceText = Array.from({ length: 129 }, (_, index) => `old${index}`).join("\n") + "\n";
    const envelope = (count: number) =>
      [
        "*** Begin Patch",
        "*** Update File: src/a.ts",
        ...Array.from({ length: count }, (_, index) => [
          "@@",
          `-old${index}`,
          `+new${index}`,
        ]).flat(),
        "*** End Patch",
      ].join("\n");
    expect(
      (await preparePatchSourceDeltaV1(envelope(128), [source("src/a.ts", sourceText)])).ok,
    ).toBe(true);
    const over = await preparePatchSourceDeltaV1(envelope(129), [source("src/a.ts", sourceText)]);
    expect(over).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_PATCH_REQUEST_TOO_LARGE", repair: { params: { axis: "update-hunks" } } },
      ],
    });
  });

  test("enforces changed bytes for complete Delete targets", async () => {
    const patch = "*** Begin Patch\n*** Delete File: src/a.css\n*** End Patch";
    expect(
      (
        await preparePatchSourceDeltaV1(patch, [
          source("src/a.css", "x".repeat(PATCH_LIMITS_V1.changedUtf8Bytes)),
        ])
      ).ok,
    ).toBe(true);
    const over = await preparePatchSourceDeltaV1(patch, [
      source("src/a.css", "x".repeat(PATCH_LIMITS_V1.changedUtf8Bytes + 1)),
    ]);
    expect(over).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_PATCH_REQUEST_TOO_LARGE", repair: { params: { axis: "changed-utf8-bytes" } } },
      ],
    });
  });

  test("returns no partial candidate when a later member fails", async () => {
    const result = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Mode: original",
        "*** Add File: src/new.ts",
        "+export const value = 1;",
        "*** Update File: src/missing.ts",
        "@@",
        "-old",
        "+new",
        "*** End Patch",
      ].join("\n"),
      [],
    );
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("value");
  });
});

describe("Patch Envelope path rebase (unnamed ephemeral create)", () => {
  test("moves header and Move to paths and keeps every other line, including text naming the root", () => {
    const patch = [
      "*** Begin Patch",
      "*** Mode: original",
      "*** Add File: karst-programs/report/Main.tsx",
      "+// karst-programs/report/Main.tsx",
      "+ *** Update File: karst-programs/report/X.tsx",
      "*** Update File: karst-programs/report/Old.tsx",
      "*** Move to: karst-programs/report/New.tsx",
      "@@ karst-programs/report",
      " *** Add File: karst-programs/report/Y.tsx",
      "-old",
      "+new",
      "*** Delete File: karst-programs/report/Gone.tsx",
      "*** End Patch",
      "",
    ].join("\r\n");
    const rebase = (path: string) =>
      path.replace("karst-programs/report/", "karst-programs/report-0123/");
    const rebased = rebasePatchEnvelopePathsV1(patch, rebase);
    const before = parsePatchEnvelopeV1(patch);
    const after = parsePatchEnvelopeV1(rebased);
    if (!before.ok || !after.ok) throw new Error("patch must parse");
    expect(after.value.paths).toEqual(before.value.paths.map(rebase).sort());
    const moved = (sections: unknown) =>
      JSON.parse(
        JSON.stringify(sections)
          .replaceAll('"path":"karst-programs/report/', '"path":"karst-programs/report-0123/')
          .replaceAll('"moveTo":"karst-programs/report/', '"moveTo":"karst-programs/report-0123/'),
      );
    expect(after.value.sections).toEqual(moved(before.value.sections));
    expect(after.value.mode).toBe("original");
  });
});

describe("Source Change lowering", () => {
  test("retains original-mode carried ranges in the origin-neutral Source Change carrier", async () => {
    const accepted = [source("src/a.ts", "const keep = 1;\nconst old = 2;\nconst tail = 3;\n")];
    const result = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Mode: original",
        "*** Update File: src/a.ts",
        "@@",
        "-const old = 2;",
        "+const next = 2;",
        "*** End Patch",
      ].join("\n"),
      accepted,
    );

    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(result.value.sourceChange.originMaps).toEqual([
      [
        {
          previous: { modulePath: "src/a.ts", start: 0, end: 16 },
          next: { modulePath: "src/a.ts", start: 0, end: 16 },
        },
        {
          previous: { modulePath: "src/a.ts", start: 31, end: 47 },
          next: { modulePath: "src/a.ts", start: 32, end: 48 },
        },
      ],
    ]);
    const encoded = encodeSourceChangeV1(result.value.sourceChange);
    expect(decodeSourceChangeV1(encoded)).toEqual(result.value.sourceChange);
  });

  test("emits one create, replace, or remove per affected path and no untouched files", async () => {
    const accepted = [
      source("src/keep.ts", "export const keep = 1;\n"),
      source("src/m.tsx", "export function M() {\n  return <p>old</p>;\n}\n"),
      source("src/z.css", "body {}\n"),
    ];
    const result = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Delete File: src/z.css",
        "*** Add File: src/a.ts",
        "+export const a = 1;",
        "*** Update File: src/m.tsx",
        "@@",
        " export function M() {",
        "-  return <p>old</p>;",
        "+  return <p>new</p>;",
        " }",
        "*** End Patch",
      ].join("\n"),
      accepted,
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;

    const change = result.value.sourceChange;
    expect(change.changes.map((row) => row.path)).toEqual(["src/a.ts", "src/m.tsx", "src/z.css"]);
    expect(change.changes.some((row) => row.path === "src/keep.ts")).toBe(false);
    expect(sourceText(change.changes[0]!)).toBe("export const a = 1;\n");
    expect(sourceText(change.changes[1]!)).toBe("export function M() {\n  return <p>new</p>;\n}\n");
    expect(change.changes[2]).toMatchObject({
      operation: "remove-source-unit",
      path: "src/z.css",
      expectedContentHash: await sourceContentHash(ENCODER.encode("body {}\n")),
    });
    expect(change).not.toHaveProperty("patch");
    expect(change).not.toHaveProperty("edits");
    expect(envelopeTokensIn(change)).toEqual([]);
    expect(encodeSourceChangeV1(change)).toEqual(
      encodeSourceChangeV1(canonicalSourceChangeV1(change)),
    );

    const after = textAfter(
      change,
      Object.fromEntries(accepted.map((row) => [row.path, row.source])),
    );
    expect(Object.keys(after).sort()).toEqual(["src/a.ts", "src/keep.ts", "src/m.tsx"]);
    expect(after["src/a.ts"]).toBe("export const a = 1;\n");
    expect(after["src/m.tsx"]).toBe("export function M() {\n  return <p>new</p>;\n}\n");
  });

  test("resolves every hunk against the original bound basis then emits one replace", async () => {
    const accepted = [source("src/a.ts", "aaa\nbbb\n")];
    const result = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Mode: original",
        "*** Update File: src/a.ts",
        "@@",
        "-aaa",
        "+bbb",
        "@@",
        "-bbb",
        "+ccc",
        "*** End Patch",
      ].join("\n"),
      accepted,
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    expect(result.value.sourceChange.changes).toHaveLength(1);
    expect(result.value.sourceChange.changes[0]).toMatchObject({
      operation: "replace-source-unit",
      path: "src/a.ts",
      expectedContentHash: await sourceContentHash(ENCODER.encode("aaa\nbbb\n")),
    });
    expect(sourceText(result.value.sourceChange.changes[0]!)).toBe("bbb\nccc\n");
    expect(textAt(result.value.prospectiveSource, "src/a.ts")).toBe("bbb\nccc\n");
  });

  test("refuses a later member without emitting a Source Change", async () => {
    const result = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Add File: src/new.ts",
        "+export const value = 1;",
        "*** Update File: src/missing.ts",
        "@@",
        "-old",
        "+new",
        "*** End Patch",
      ].join("\n"),
      [],
    );
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("value");
    expect(result).not.toHaveProperty("sourceChange");
  });

  test("pins expected hashes to the bound basis and refuses a stale replace hash", async () => {
    const accepted = [source("src/a.ts", "export const value = 1;\n")];
    const result = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Update File: src/a.ts",
        "@@",
        "-export const value = 1;",
        "+export const value = 2;",
        "*** End Patch",
      ].join("\n"),
      accepted,
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "prepared") return;
    const change = result.value.sourceChange.changes[0]!;
    expect(change.operation).toBe("replace-source-unit");
    if (change.operation !== "replace-source-unit") return;
    expect(change.expectedContentHash).toBe(
      await sourceContentHash(ENCODER.encode("export const value = 1;\n")),
    );
  });

  test("canonicalizes caller path order so envelope order does not change Source Change identity", async () => {
    const accepted = [
      source("src/m.tsx", "export function M() {\n  return <p>old</p>;\n}\n"),
      source("src/z.css", "body {}\n"),
    ];
    const first = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Delete File: src/z.css",
        "*** Add File: src/a.ts",
        "+export const a = 1;",
        "*** Update File: src/m.tsx",
        "@@",
        "-  return <p>old</p>;",
        "+  return <p>new</p>;",
        "*** End Patch",
      ].join("\n"),
      accepted,
    );
    const second = await preparePatchSourceDeltaV1(
      [
        "*** Begin Patch",
        "*** Add File: src/a.ts",
        "+export const a = 1;",
        "*** Update File: src/m.tsx",
        "@@",
        "-  return <p>old</p>;",
        "+  return <p>new</p>;",
        "*** Delete File: src/z.css",
        "*** End Patch",
      ].join("\n"),
      accepted,
    );
    expect(first.ok && second.ok).toBe(true);
    if (
      !first.ok ||
      !second.ok ||
      first.value.kind !== "prepared" ||
      second.value.kind !== "prepared"
    )
      return;
    expect(encodeSourceChangeV1(first.value.sourceChange)).toEqual(
      encodeSourceChangeV1(second.value.sourceChange),
    );
    expect(first.value.sourceChange.changes.map((row) => row.path)).toEqual([
      "src/a.ts",
      "src/m.tsx",
      "src/z.css",
    ]);
  });

  test("refuses a delta that cannot lower to one Source Change", () => {
    expect(() =>
      lowerPatchSourceDeltaToSourceChangeV1({
        revision: 1,
        operations: [],
      }),
    ).toThrow(/cannot lower to a Source Change/u);
    expect(() =>
      lowerPatchSourceDeltaToSourceChangeV1({
        revision: 1,
        operations: [
          {
            operation: "create",
            path: "src/a.d.ts",
            targetSource: "export {};\n",
          },
        ],
      }),
    ).toThrow(/unsupported source change path/u);
  });
});
