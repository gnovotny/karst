import { describe, expect, it } from "vitest";

import {
  AUTHORING_RESULT_LIMITS_V2,
  AuthoringResultBoundError,
  authoringMutationResultMcpBytesV2,
  ownAuthoringDiagnosticV2,
  ownAuthoringMutationResultV2,
  projectAuthoringHeadV2,
} from "../src/authoring-results-v2.js";

const HASH = `b3:${"1".repeat(32)}` as const;
const HEAD = Object.freeze({
  sessionId: "session",
  walEpoch: "epoch",
  seq: 3,
  normalizedProjectId: `npr2_b3:${"2".repeat(32)}` as const,
});
const EMPTY_DIAGNOSTICS = Object.freeze({ items: Object.freeze([]), omittedCount: 0 });
const MALFORMED = Object.freeze({
  code: "KST_PATCH_REQUEST_INVALID",
  fault: "user",
  message: "Malformed request",
  repair: Object.freeze({
    id: "fix-patch-request",
    params: Object.freeze({ component: "apply_patch", reason: "request-shape" }),
  }),
});
const FILES = Object.freeze([
  Object.freeze({ path: "src/App.tsx", state: "present" as const, contentHash: HASH }),
] as const);

function unchanged(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    protocolRevision: 2,
    outcome: "unchanged",
    acceptedHead: HEAD,
    sourceChanged: false,
    files: FILES,
    changed: { created: [], updated: [], deleted: [] },
    diagnostics: EMPTY_DIAGNOSTICS,
    ...overrides,
  };
}

describe("revision-2 authoring mutation result ownership", () => {
  it("projects the internal four-field head without retaining projectId", () => {
    expect(
      projectAuthoringHeadV2({
        sessionId: HEAD.sessionId,
        walEpoch: HEAD.walEpoch,
        seq: HEAD.seq,
        projectId: HEAD.normalizedProjectId,
      }),
    ).toEqual(HEAD);
    expect(() => projectAuthoringHeadV2({ ...HEAD, projectId: HEAD.normalizedProjectId })).toThrow(
      /missing or extra fields/u,
    );
  });

  it("owns every closed mutation arm and refuses cross-arm fields", () => {
    const accepted = ownAuthoringMutationResultV2({
      protocolRevision: 2,
      outcome: "accepted",
      acceptedHead: HEAD,
      sourceChanged: true,
      files: FILES,
      changed: { created: [], updated: ["src/App.tsx"], deleted: [] },
      diagnostics: EMPTY_DIAGNOSTICS,
      sourceSynchronization: { kind: "synchronized" },
      application: { kind: "active" },
      servedPromotion: { kind: "served" },
    });
    expect(accepted.outcome).toBe("accepted");
    expect(
      ownAuthoringMutationResultV2({
        ...accepted,
        sourceSynchronization: { kind: "pending" },
        application: { kind: "inactive" },
        servedPromotion: { kind: "pending" },
      }),
    ).toMatchObject({
      outcome: "accepted",
      sourceSynchronization: { kind: "pending" },
      servedPromotion: { kind: "pending" },
    });
    expect(ownAuthoringMutationResultV2(unchanged()).outcome).toBe("unchanged");
    expect(
      ownAuthoringMutationResultV2({
        protocolRevision: 2,
        outcome: "refused",
        sourceChanged: false,
        diagnostics: { items: [MALFORMED], omittedCount: 0 },
      }).outcome,
    ).toBe("refused");
    expect(
      ownAuthoringMutationResultV2({
        protocolRevision: 2,
        outcome: "stale",
        sourceChanged: false,
        acceptedHead: HEAD,
        diagnostics: { items: [MALFORMED], omittedCount: 0 },
      }).outcome,
    ).toBe("stale");
    expect(
      ownAuthoringMutationResultV2({
        protocolRevision: 2,
        outcome: "confirmation-required",
        acceptedHead: HEAD,
        confirmation: { state: "held", reasons: ["blast-radius-budget-exceeded"] },
        diagnostics: EMPTY_DIAGNOSTICS,
      }).outcome,
    ).toBe("confirmation-required");
    expect(
      ownAuthoringMutationResultV2({
        protocolRevision: 2,
        outcome: "reconciling",
        diagnostics: { items: [MALFORMED], omittedCount: 0 },
      }).outcome,
    ).toBe("reconciling");

    expect(() =>
      ownAuthoringMutationResultV2({
        ...unchanged(),
        sourceSynchronization: { kind: "synchronized" },
      }),
    ).toThrow(/missing or extra fields/u);
    expect(() =>
      ownAuthoringMutationResultV2({
        protocolRevision: 2,
        outcome: "reconciling",
        acceptedHead: HEAD,
        diagnostics: { items: [MALFORMED], omittedCount: 0 },
      }),
    ).toThrow(/missing or extra fields/u);

    const compiler = ownAuthoringDiagnosticV2({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      fault: "user",
      message: "App: unknown future callback argument used for member authority extraction",
      file: "src/App.tsx",
      node: "#fn_App",
      repair: { id: "fix-parse-error", params: {} },
    });
    expect(
      ownAuthoringMutationResultV2({
        protocolRevision: 2,
        outcome: "refused",
        sourceChanged: false,
        acceptedHead: HEAD,
        diagnostics: { items: [compiler], omittedCount: 0 },
      }),
    ).toMatchObject({
      outcome: "refused",
      sourceChanged: false,
      acceptedHead: HEAD,
      diagnostics: {
        items: [
          {
            code: "KST_UNSUPPORTED_SOURCE_FORM",
            fault: "user",
            file: "src/App.tsx",
            node: "#fn_App",
            repair: { id: "fix-parse-error", params: {} },
          },
        ],
      },
    });
    const unknown = ownAuthoringDiagnosticV2({
      code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN",
      fault: "system",
      message: "Durable tool invocation recovery cannot yet prove accepted or refused.",
      repair: { id: "reconcile-tool-invocation", params: { reason: "outcome-unknown" } },
    });
    expect(
      ownAuthoringMutationResultV2({
        protocolRevision: 2,
        outcome: "reconciling",
        diagnostics: { items: [unknown], omittedCount: 0 },
      }).outcome,
    ).toBe("reconciling");
    const malformed = ownAuthoringDiagnosticV2({
      code: "KST_AUTHORING_COORDINATION_FAILED",
      fault: "system",
      message: "selector is not a final-schema record",
      repair: {
        id: "report-system-fault",
        params: { component: "accepted-history-input", reason: "malformed-input" },
      },
    });
    expect(
      ownAuthoringMutationResultV2({
        protocolRevision: 2,
        outcome: "reconciling",
        diagnostics: { items: [malformed], omittedCount: 0 },
      }).diagnostics.items[0],
    ).toMatchObject({ code: "KST_AUTHORING_COORDINATION_FAILED", fault: "system" });
    expect(() =>
      ownAuthoringMutationResultV2({
        protocolRevision: 2,
        outcome: "accepted",
        acceptedHead: HEAD,
        sourceChanged: true,
        files: FILES,
        changed: { created: [], updated: ["src/App.tsx"], deleted: [] },
        diagnostics: EMPTY_DIAGNOSTICS,
        sourceSynchronization: { kind: "synchronized", acceptedHead: HEAD },
        application: { kind: "active" },
        servedPromotion: { kind: "served" },
      }),
    ).toThrow(/missing or extra fields/u);
  });

  it("owns optional rewrittenPaths only as a non-empty sorted path list", () => {
    expect(
      ownAuthoringMutationResultV2(unchanged({ rewrittenPaths: ["src/App.tsx", "src/b.ts"] })),
    ).toMatchObject({ outcome: "unchanged", rewrittenPaths: ["src/App.tsx", "src/b.ts"] });
    expect(Object.hasOwn(ownAuthoringMutationResultV2(unchanged()), "rewrittenPaths")).toBe(false);
    expect(() => ownAuthoringMutationResultV2(unchanged({ rewrittenPaths: [] }))).toThrow(
      /omitted when empty/u,
    );
    expect(() =>
      ownAuthoringMutationResultV2(unchanged({ rewrittenPaths: ["src/b.ts", "src/App.tsx"] })),
    ).toThrow(/sorted/u);
    expect(() =>
      ownAuthoringMutationResultV2({
        protocolRevision: 2,
        outcome: "refused",
        sourceChanged: false,
        diagnostics: { items: [MALFORMED], omittedCount: 0 },
        rewrittenPaths: ["src/App.tsx"],
      }),
    ).toThrow(/invalid|fields/u);
  });

  it("enforces file ordering, delta membership, hashes and Unicode scalar strings", () => {
    expect(() =>
      ownAuthoringMutationResultV2(
        unchanged({
          files: [
            { path: "src/Z.ts", state: "present", contentHash: HASH },
            { path: "src/A.ts", state: "present", contentHash: HASH },
          ],
        }),
      ),
    ).toThrow(/UTF-8 sorted/u);
    expect(() =>
      ownAuthoringMutationResultV2(
        unchanged({
          changed: { created: [], updated: ["src/Missing.ts"], deleted: [] },
        }),
      ),
    ).toThrow(/agree with files/u);
    expect(() =>
      ownAuthoringMutationResultV2(
        unchanged({
          acceptedHead: { ...HEAD, sessionId: "\ud800" },
        }),
      ),
    ).toThrow(/Unicode scalar/u);
    expect(() =>
      ownAuthoringMutationResultV2(
        unchanged({
          files: [{ path: "src/App.tsx", state: "present", contentHash: "b3:BAD" }],
        }),
      ),
    ).toThrow(/content hash/u);
  });

  it("preserves independent synchronization holds and rejects impossible serving chains", () => {
    const accepted = {
      ...unchanged(),
      outcome: "accepted",
      sourceChanged: true,
      changed: { created: [], updated: ["src/App.tsx"], deleted: [] },
      sourceSynchronization: { kind: "held", diagnostic: MALFORMED },
      application: { kind: "none" },
      servedPromotion: { kind: "none" },
    };
    expect(ownAuthoringMutationResultV2(accepted)).toMatchObject({
      outcome: "accepted",
      sourceChanged: true,
    });
    expect(
      ownAuthoringMutationResultV2({
        ...accepted,
        application: { kind: "active" },
        servedPromotion: { kind: "served" },
      }),
    ).toMatchObject({
      sourceSynchronization: { kind: "held" },
      application: { kind: "active" },
      servedPromotion: { kind: "served" },
    });
    expect(() =>
      ownAuthoringMutationResultV2({
        ...accepted,
        sourceSynchronization: { kind: "synchronized" },
        application: { kind: "inactive" },
        servedPromotion: { kind: "served" },
      }),
    ).toThrow(/requires active application/u);
    expect(() =>
      ownAuthoringMutationResultV2({
        ...accepted,
        changed: { created: [], updated: [], deleted: [] },
      }),
    ).toThrow(/non-empty source delta/u);
  });

  it("owns the no-source-folder synchronization kind exactly and refuses unknown kinds", () => {
    const accepted = {
      ...unchanged(),
      outcome: "accepted",
      sourceChanged: true,
      changed: { created: [], updated: ["src/App.tsx"], deleted: [] },
      sourceSynchronization: { kind: "not-applicable" },
      application: { kind: "active" },
      servedPromotion: { kind: "served" },
    };
    expect(ownAuthoringMutationResultV2(accepted)).toMatchObject({
      outcome: "accepted",
      sourceSynchronization: { kind: "not-applicable" },
    });
    expect(() =>
      ownAuthoringMutationResultV2({
        ...accepted,
        sourceSynchronization: { kind: "not-applicable", diagnostic: MALFORMED },
      }),
    ).toThrow(/missing or extra fields/u);
    expect(() =>
      ownAuthoringMutationResultV2({
        ...accepted,
        sourceSynchronization: { kind: "not-applicable", acceptedHead: HEAD },
      }),
    ).toThrow(/missing or extra fields/u);
    expect(() =>
      ownAuthoringMutationResultV2({ ...accepted, sourceSynchronization: { kind: "elsewhere" } }),
    ).toThrow(/sourceSynchronization.kind is invalid/u);
  });

  it("owns exact context coverage and keeps addressed hashes coherent", () => {
    const context = [
      {
        path: "src/App.tsx",
        contentHash: HASH,
        text: "first\nsecond\n",
        coverage: { kind: "lines", startLine: 4, endLine: 5, endOfFile: false },
      },
    ];
    expect(ownAuthoringMutationResultV2(unchanged({ sourceContext: context }))).toMatchObject({
      sourceContext: context,
    });
    expect(() =>
      ownAuthoringMutationResultV2(
        unchanged({
          sourceContext: [{ ...context[0], contentHash: `b3:${"3".repeat(32)}` }],
        }),
      ),
    ).toThrow(/does not agree with files/u);
    expect(() =>
      ownAuthoringMutationResultV2(
        unchanged({
          sourceContext: [
            {
              ...context[0],
              coverage: { kind: "lines", startLine: 1, endLine: 1_000, endOfFile: true },
            },
          ],
        }),
      ),
    ).toThrow(/line coverage/u);
    expect(() =>
      ownAuthoringMutationResultV2(
        unchanged({
          sourceContext: [
            {
              ...context[0],
              text: "partial",
              coverage: { kind: "lines", startLine: 1, endLine: 1, endOfFile: false },
            },
          ],
        }),
      ),
    ).toThrow(/line coverage/u);
  });

  it("uses revision-specific matching, overlap, and stale repair schemas", () => {
    expect(() =>
      ownAuthoringDiagnosticV2({
        code: "KST_PATCH_HUNK_MATCH_FAILED",
        fault: "user",
        message: "One exact match",
        repair: {
          id: "add-exact-patch-context",
          params: {
            path: "src/App.tsx",
            hunk: 0,
            mode: "ordered",
            input: "draft",
            matches: 1,
            startLines: [2],
            omittedStartLines: 0,
          },
        },
      }),
    ).toThrow(/requires zero or multiple matches/u);
    expect(
      ownAuthoringDiagnosticV2({
        code: "KST_PATCH_HUNK_MATCH_FAILED",
        fault: "user",
        message: "No exact match",
        repair: {
          id: "add-exact-patch-context",
          params: {
            path: "src/App.tsx",
            hunk: 1,
            mode: "ordered",
            input: "draft",
            matches: 3,
            startLines: [2, 7],
            omittedStartLines: 1,
          },
        },
      }).code,
    ).toBe("KST_PATCH_HUNK_MATCH_FAILED");
    expect(() =>
      ownAuthoringDiagnosticV2({
        code: "KST_PATCH_HUNK_MATCH_FAILED",
        fault: "user",
        message: "bad count",
        repair: {
          id: "add-exact-patch-context",
          params: {
            path: "src/App.tsx",
            hunk: 0,
            mode: "original",
            input: "accepted",
            matches: 2,
            startLines: [1],
            omittedStartLines: 0,
          },
        },
      }),
    ).toThrow(/does not agree/u);
    expect(
      ownAuthoringDiagnosticV2({
        code: "KST_PATCH_HUNKS_OVERLAP",
        fault: "user",
        message: "overlap",
        repair: {
          id: "separate-overlapping-patch-hunks",
          params: { path: "src/App.tsx", firstHunk: 0, secondHunk: 1, mode: "original" },
        },
      }).code,
    ).toBe("KST_PATCH_HUNKS_OVERLAP");
    expect(
      ownAuthoringDiagnosticV2({
        code: "KST_PATCH_BASIS_STALE",
        fault: "user",
        message: "stale",
        repair: {
          id: "refresh-patch-basis",
          params: { dimensions: ["seq", "normalizedProjectId"] },
        },
      }).code,
    ).toBe("KST_PATCH_BASIS_STALE");
    expect(() =>
      ownAuthoringDiagnosticV2({
        code: "KST_PATCH_BASIS_STALE",
        fault: "user",
        message: "leaks heads",
        repair: { id: "refresh-patch-basis", params: { expected: HEAD, actual: HEAD } },
      }),
    ).toThrow(/missing or extra fields/u);
  });

  it("retains unaffected exact diagnostic schemas and rejects unprojected head repairs", () => {
    expect(() =>
      ownAuthoringDiagnosticV2({
        ...MALFORMED,
        repair: { ...MALFORMED.repair, params: { component: "apply_patch", reason: "unknown" } },
      }),
    ).toThrow(/invalid/u);
    expect(() =>
      ownAuthoringDiagnosticV2({
        code: "KST_ACCEPTED_HEAD_CHANGED",
        fault: "user",
        message: "head-bearing",
        repair: { id: "reprepare-revision", params: {} },
      }),
    ).toThrow(/explicit revision-2 head projection/u);
  });

  it("owns the dormant accepted-source follow-up request without narrowing prefixes", () => {
    const base = {
      code: "KST_ACCEPTED_SOURCE_CONTEXT_OMITTED",
      fault: "user",
      message: "Read accepted source",
      repair: { id: "read-accepted-source" },
    } as const;
    expect(
      ownAuthoringDiagnosticV2({
        ...base,
        repair: {
          ...base.repair,
          params: {
            reason: "context-omitted",
            request: { tool: "source_read", arguments: { selections: [{ path: "src/App.tsx" }] } },
          },
        },
      }).code,
    ).toBe("KST_ACCEPTED_SOURCE_CONTEXT_OMITTED");
    for (const pathPrefix of ["", "src/"] as const) {
      expect(
        ownAuthoringDiagnosticV2({
          ...base,
          repair: {
            ...base.repair,
            params: {
              reason: "exact-location-unavailable",
              request: { tool: "source_search", arguments: { query: "needle", pathPrefix } },
            },
          },
        }).code,
      ).toBe("KST_ACCEPTED_SOURCE_CONTEXT_OMITTED");
    }
    expect(() =>
      ownAuthoringDiagnosticV2({
        ...base,
        repair: {
          ...base.repair,
          params: {
            reason: "context-omitted",
            request: { tool: "source_search", arguments: { query: "needle", pathPrefix: "src//" } },
          },
        },
      }),
    ).toThrow(/path prefix/u);
    expect(() =>
      ownAuthoringDiagnosticV2({
        ...base,
        repair: {
          ...base.repair,
          params: {
            reason: "context-omitted",
            request: { tool: "source_search", arguments: { query: "\ud800" } },
          },
        },
      }),
    ).toThrow(/Unicode scalar|unpaired surrogate/u);
  });

  it("owns closed replace repair params and rejects generic JSON extra fields", () => {
    expect(
      ownAuthoringDiagnosticV2({
        code: "KST_SOURCE_EDIT_REQUEST_INVALID",
        fault: "user",
        message: "Malformed source-edit request",
        repair: {
          id: "fix-source-edit-request",
          params: { reason: "request-shape", field: "files", index: 0 },
        },
      }).repair,
    ).toEqual({
      id: "fix-source-edit-request",
      params: { reason: "request-shape", field: "files", index: 0 },
    });
    expect(() =>
      ownAuthoringDiagnosticV2({
        code: "KST_SOURCE_EDIT_REQUEST_INVALID",
        fault: "user",
        message: "Malformed source-edit request",
        repair: { id: "fix-source-edit-request", params: { reason: "unknown" } },
      }),
    ).toThrow(/invalid/u);
    expect(() =>
      ownAuthoringDiagnosticV2({
        code: "KST_SOURCE_EDIT_REQUEST_INVALID",
        fault: "user",
        message: "Malformed source-edit request",
        repair: {
          id: "fix-source-edit-request",
          params: { reason: "request-shape", component: "source_edit" },
        },
      }),
    ).toThrow(/missing or extra fields/u);

    expect(
      ownAuthoringDiagnosticV2({
        code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
        fault: "user",
        message: "No exact match",
        repair: {
          id: "add-exact-replacement-context",
          params: {
            path: "src/App.tsx",
            replacement: 1,
            mode: "ordered",
            input: "draft",
            matches: 3,
            locations: [
              { line: 2, column: 1 },
              { line: 4, column: 3 },
            ],
            omittedLocations: 1,
          },
        },
      }).code,
    ).toBe("KST_REPLACEMENT_MATCH_COUNT_MISMATCH");
    expect(() =>
      ownAuthoringDiagnosticV2({
        code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
        fault: "user",
        message: "One exact match",
        repair: {
          id: "add-exact-replacement-context",
          params: {
            path: "src/App.tsx",
            replacement: 0,
            mode: "ordered",
            input: "accepted",
            matches: 1,
            locations: [{ line: 1, column: 1 }],
            omittedLocations: 0,
          },
        },
      }),
    ).toThrow(/requires zero or multiple matches/u);
    expect(() =>
      ownAuthoringDiagnosticV2({
        code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
        fault: "user",
        message: "leaks hunk",
        repair: {
          id: "add-exact-replacement-context",
          params: {
            path: "src/App.tsx",
            hunk: 0,
            replacement: 0,
            mode: "ordered",
            input: "accepted",
            matches: 0,
            locations: [],
            omittedLocations: 0,
          },
        },
      }),
    ).toThrow(/missing or extra fields/u);
    expect(() =>
      ownAuthoringDiagnosticV2({
        code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
        fault: "user",
        message: "original draft",
        repair: {
          id: "add-exact-replacement-context",
          params: {
            path: "src/App.tsx",
            replacement: 0,
            mode: "original",
            input: "draft",
            matches: 0,
            locations: [],
            omittedLocations: 0,
          },
        },
      }),
    ).toThrow(/accepted input/u);

    expect(
      ownAuthoringDiagnosticV2({
        code: "KST_REPLACEMENTS_OVERLAP",
        fault: "user",
        message: "overlap",
        repair: {
          id: "separate-overlapping-replacements",
          params: {
            path: "src/App.tsx",
            mode: "original",
            firstReplacement: 0,
            secondReplacement: 2,
          },
        },
      }).code,
    ).toBe("KST_REPLACEMENTS_OVERLAP");
    expect(() =>
      ownAuthoringDiagnosticV2({
        code: "KST_REPLACEMENTS_OVERLAP",
        fault: "user",
        message: "overlap",
        repair: {
          id: "separate-overlapping-replacements",
          params: {
            path: "src/App.tsx",
            mode: "ordered",
            firstReplacement: 0,
            secondReplacement: 1,
          },
        },
      }),
    ).toThrow(/original-mode/u);

    expect(
      ownAuthoringDiagnosticV2({
        code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
        fault: "user",
        message: "too large",
        repair: {
          id: "reduce-source-edit-request",
          params: { axis: "changed-utf8-bytes", limit: 524_288, actual: 524_289 },
        },
      }).code,
    ).toBe("KST_SOURCE_EDIT_REQUEST_TOO_LARGE");
    expect(() =>
      ownAuthoringDiagnosticV2({
        code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
        fault: "user",
        message: "too large",
        repair: {
          id: "reduce-source-edit-request",
          params: { axis: "envelope-utf8-bytes", limit: 1, actual: 2 },
        },
      }),
    ).toThrow(/invalid/u);
  });

  it("measures the complete MCP wrapper, rejects optional-context overflow, and truncates diagnostics", () => {
    const oversized = unchanged({
      sourceContext: [
        {
          path: "src/App.tsx",
          contentHash: HASH,
          text: "x".repeat(70_000),
          coverage: { kind: "file" },
        },
      ],
    });
    expect(() => ownAuthoringMutationResultV2(oversized)).toThrow(AuthoringResultBoundError);

    const verboseDiagnostic = {
      code: "KST_PARSE_ERROR",
      fault: "user",
      message: "parse",
      repair: {
        id: "fix-parse-error",
        params: { details: Array.from({ length: 7 }, () => "x".repeat(512)) },
      },
    };
    const owned = ownAuthoringMutationResultV2(
      unchanged({
        diagnostics: {
          items: Array.from({ length: 40 }, () => verboseDiagnostic),
          omittedCount: 0,
        },
      }),
    );
    expect(owned.diagnostics.items.length).toBeLessThan(40);
    expect(owned.diagnostics.omittedCount).toBeGreaterThan(0);
    expect(authoringMutationResultMcpBytesV2(owned)).toBeLessThanOrEqual(
      AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes,
    );
  });

  it("never sheds the admission-reasons diagnostic when it bounds a result", () => {
    // KST_ADMISSION_REASONS_REPORTED is the only copy of the reasons a change was allowed under with
    // `admission.confirmations` off; shedding it would land an authority
    // widening unreported.
    const reasons = {
      code: "KST_ADMISSION_REASONS_REPORTED",
      fault: "user",
      message: "accepted; this change widened visibility",
      repair: { id: "review-admission-reasons", params: { reasons: ["visibility-widening"] } },
    };
    const verboseDiagnostic = {
      code: "KST_PARSE_ERROR",
      fault: "user",
      message: "parse",
      repair: {
        id: "fix-parse-error",
        params: { details: Array.from({ length: 7 }, () => "x".repeat(512)) },
      },
    };
    // The set itself is capped at 40 items, so an emitter must place the
    // reserved row inside that cap; the bounding pass then keeps it wherever
    // it sits, even as it sheds the prefix around it.
    const owned = ownAuthoringMutationResultV2(
      unchanged({
        diagnostics: {
          items: [...Array.from({ length: 39 }, () => verboseDiagnostic), reasons],
          omittedCount: 0,
        },
      }),
    );
    expect(owned.diagnostics.items.length).toBeLessThan(40);
    expect(owned.diagnostics.omittedCount).toBeGreaterThan(0);
    expect(owned.diagnostics.items.map((item) => item.code)).toContain(
      "KST_ADMISSION_REASONS_REPORTED",
    );
    expect(authoringMutationResultMcpBytesV2(owned)).toBeLessThanOrEqual(
      AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes,
    );
  });

  it("accepts exactly 65,536 wrapper bytes and counts the second layer of JSON escaping", () => {
    const withText = (text: string) =>
      unchanged({
        sourceContext: [
          {
            path: "src/App.tsx",
            contentHash: HASH,
            text,
            coverage: { kind: "file" },
          },
        ],
      });
    const wrapperBytes = (value: unknown) =>
      Buffer.byteLength(
        JSON.stringify({
          content: [{ type: "text", text: JSON.stringify(value) }],
        }),
        "utf8",
      );
    const capacity = 65_536 - wrapperBytes(withText(""));
    const boundary = ownAuthoringMutationResultV2(withText("x".repeat(capacity)));
    expect(wrapperBytes(boundary)).toBe(65_536);
    expect(() => ownAuthoringMutationResultV2(withText("x".repeat(capacity + 1)))).toThrow(
      AuthoringResultBoundError,
    );
    const escaped = withText('"'.repeat(22_000));
    expect(Buffer.byteLength(JSON.stringify(escaped), "utf8")).toBeLessThan(65_536);
    expect(wrapperBytes(escaped)).toBeGreaterThan(65_536);
    expect(() => ownAuthoringMutationResultV2(escaped)).toThrow(AuthoringResultBoundError);
  });
});
