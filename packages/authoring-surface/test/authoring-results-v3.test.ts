import { hashCanonicalId } from "@karst/crypto";
import { encodeProjectSnapshotV3, type ProjectSnapshotV3 } from "@karst/authoring/project-session";
import { describe, expect, it } from "vitest";

import {
  AUTHORING_RESULT_LIMITS_V2,
  ownApplication,
  ownAuthoringDiagnosticV2,
  ownAuthoringMutationResultV2,
  type AuthoringHeadV2,
  type AuthoringMatchInputSpelling,
} from "../src/authoring-results-v2.js";
import {
  ownAuthoringDiagnosticV3,
  ownAuthoringConfirmationV3,
  ownListSourceResultV3,
  ownReadSourceResultV3,
  ownSearchSourceResultV3,
} from "../src/authoring-results-v3.js";
import {
  SOURCE_OBSERVATION_CURSOR_FORMAT_V3,
  decodeSourceObservationCursorV3,
  encodeSourceObservationCursorV3,
  ownListSourceRequestV3,
  ownReadSourceRequestV3,
  ownSearchSourceRequestV3,
} from "../src/source-authoring-requests-v3.js";

const encoder = new TextEncoder();
const HASH = `b3:${"1".repeat(32)}` as const;
const HEAD: AuthoringHeadV2 = Object.freeze({
  sessionId: "session",
  walEpoch: "epoch",
  seq: 3,
  normalizedProjectId: `npr2_b3:${"2".repeat(32)}` as const,
});
const DRAFT_REVISION = `adr1_b3:${"a".repeat(32)}` as const;
const DRAFT_ID = `adf1_b3:${"b".repeat(32)}` as const;
const EMPTY_DIAGNOSTICS = Object.freeze({ items: Object.freeze([]), omittedCount: 0 });
const BASIS_MOVED = Object.freeze({
  code: "KST_PATCH_BASIS_STALE",
  fault: "user",
  message: "the accepted occurrence moved",
  repair: Object.freeze({
    id: "refresh-patch-basis",
    params: Object.freeze({ dimensions: ["seq"] }),
  }),
});

function draftHead(
  state: "clean" | "dirty",
  base: AuthoringHeadV2 = HEAD,
): Record<string, unknown> {
  return { revision: DRAFT_REVISION, baseAcceptedHead: base, state };
}

/**
 * Remove keys instead of overriding them with `undefined`. The owners close
 * their records with `Reflect.ownKeys`, so an explicit `undefined` is a present
 * key and exercises a different path from the absent key these cases mean.
 */
function without(
  value: Record<string, unknown>,
  ...keys: readonly string[]
): Record<string, unknown> {
  const row = { ...value };
  for (const key of keys) delete row[key];
  return row;
}

describe("revision-3 authoring diagnostic ownership", () => {
  it("rejects the three diagnostics revision 3 removes", () => {
    const omittedContext = {
      code: "KST_ACCEPTED_SOURCE_CONTEXT_OMITTED",
      fault: "user",
      message: "accepted source context was omitted",
      repair: {
        id: "read-accepted-source",
        params: {
          reason: "context-omitted",
          request: { tool: "source_read", arguments: { selections: [{ path: "src/App.tsx" }] } },
        },
      },
    };
    expect(ownAuthoringDiagnosticV2(omittedContext).code).toBe(
      "KST_ACCEPTED_SOURCE_CONTEXT_OMITTED",
    );
    expect(() => ownAuthoringDiagnosticV3(omittedContext)).toThrow(
      /KST_ACCEPTED_SOURCE_CONTEXT_OMITTED cannot occur under revision 3/u,
    );

    const competing = (state: string) => ({
      code: "KST_AGENT_MUTATION_IN_PROGRESS",
      fault: "user",
      message: "another source mutation is in flight",
      repair: { id: "wait-for-held-agent-mutation", params: { state } },
    });
    expect(ownAuthoringDiagnosticV3(competing("accepting")).code).toBe(
      "KST_AGENT_MUTATION_IN_PROGRESS",
    );
    // Nothing parks, so `accepting` is the only competing state.
    expect(() => ownAuthoringDiagnosticV2(competing("consented"))).toThrow();
  });

  it("bounds the confirmation reason list at the array limit", () => {
    const reasons = Array.from(
      { length: AUTHORING_RESULT_LIMITS_V2.diagnosticArrayItems + 1 },
      (_unused, index) => `reason-${String(index).padStart(3, "0")}`,
    );
    expect(() => ownAuthoringConfirmationV3({ assessmentId: "asm1", reasons })).toThrow(
      /reasons is invalid/u,
    );
    expect(
      ownAuthoringConfirmationV3({ assessmentId: "asm1", reasons: reasons.slice(0, -1) }).reasons,
    ).toHaveLength(reasons.length - 1);
  });

  it("closes the spelling type and requires an explicit phase diagnostic owner", () => {
    // @ts-expect-error a third match-input spelling is not a spelling either revision defines
    const invented: AuthoringMatchInputSpelling = ["accepted", "patch-scratch"] as const;
    expect(invented[1]).toBe("patch-scratch");
    // @ts-expect-error a swapped tuple would silently invert the original-mode rule
    const swapped: AuthoringMatchInputSpelling = ["draft", "accepted"] as const;
    expect(swapped[0]).toBe("draft");
    // @ts-expect-error every phase owner takes its revision's diagnostic owner
    ownApplication({ kind: "active" });
  });

  it("keeps retained revision-2 results decoding unchanged", () => {
    const v2Refused = {
      protocolRevision: 2,
      outcome: "refused",
      sourceChanged: false,
      acceptedHead: HEAD,
      diagnostics: {
        items: [
          {
            code: "KST_PATCH_HUNK_MATCH_FAILED",
            fault: "user",
            message: "No exact match",
            repair: {
              id: "add-exact-patch-context",
              params: {
                path: "src/App.tsx",
                hunk: 0,
                mode: "ordered",
                input: "draft",
                matches: 0,
                startLines: [],
                omittedStartLines: 0,
              },
            },
          },
        ],
        omittedCount: 0,
      },
    };
    expect(ownAuthoringMutationResultV2(v2Refused)).toEqual(v2Refused);
    expect(
      ownAuthoringMutationResultV2({
        protocolRevision: 2,
        outcome: "confirmation-required",
        acceptedHead: HEAD,
        confirmation: { state: "held", reasons: ["auth-input-widening"] },
        diagnostics: EMPTY_DIAGNOSTICS,
      }).outcome,
    ).toBe("confirmation-required");
  });

  it("closes the match input to working-draft and patch-scratch under revision 3 only", () => {
    const repair = (input: string) => ({
      code: "KST_PATCH_HUNK_MATCH_FAILED",
      fault: "user",
      message: "No exact match",
      repair: {
        id: "add-exact-patch-context",
        params: {
          path: "src/App.tsx",
          hunk: 0,
          mode: "ordered",
          input,
          matches: 0,
          startLines: [],
          omittedStartLines: 0,
        },
      },
    });
    expect(ownAuthoringDiagnosticV2(repair("draft")).code).toBe("KST_PATCH_HUNK_MATCH_FAILED");
    expect(() => ownAuthoringDiagnosticV2(repair("patch-scratch"))).toThrow(/input is invalid/u);
    expect(ownAuthoringDiagnosticV3(repair("patch-scratch")).code).toBe(
      "KST_PATCH_HUNK_MATCH_FAILED",
    );
    expect(() => ownAuthoringDiagnosticV3(repair("draft"))).toThrow(/input is invalid/u);

    const replacement = (input: string) => ({
      code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
      fault: "user",
      message: "No exact match",
      repair: {
        id: "add-exact-replacement-context",
        params: {
          path: "src/App.tsx",
          replacement: 0,
          mode: "original",
          input,
          matches: 0,
          locations: [],
          omittedLocations: 0,
        },
      },
    });
    expect(ownAuthoringDiagnosticV2(replacement("accepted")).code).toBe(
      "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
    );
    expect(ownAuthoringDiagnosticV3(replacement("working-draft")).code).toBe(
      "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
    );
    expect(() => ownAuthoringDiagnosticV3(replacement("patch-scratch"))).toThrow(
      /must name working-draft input/u,
    );
    expect(() => ownAuthoringDiagnosticV2(replacement("draft"))).toThrow(
      /must name accepted input/u,
    );
  });
});

describe("revision-3 source observation results", () => {
  const LIST_ROW = Object.freeze({
    path: "src/App.tsx",
    utf8Bytes: 12,
    logicalLines: 2,
    contentHash: HASH,
  });
  const READ_ROW = Object.freeze({
    path: "src/App.tsx",
    startLine: 1,
    endLine: 2,
    endOfFile: true,
    text: "one\ntwo\n",
    contentHash: HASH,
  });
  const MATCH = Object.freeze({
    path: "src/App.tsx",
    line: 1,
    column: 1,
    endColumn: 4,
    contentHash: HASH,
    preview: Object.freeze({ text: "one", startColumn: 1, endColumn: 4, completeLine: true }),
  });

  function listed(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      protocolRevision: 3,
      outcome: "listed",
      view: "draft",
      draftHead: draftHead("dirty"),
      files: [LIST_ROW],
      diagnostics: EMPTY_DIAGNOSTICS,
      nextCursor: null,
      ...overrides,
    };
  }

  it("carries the view and exactly that view's head", () => {
    expect(ownListSourceResultV3(listed())).toMatchObject({
      view: "draft",
      draftHead: { state: "dirty" },
    });
    expect(
      ownListSourceResultV3(without(listed({ view: "accepted", acceptedHead: HEAD }), "draftHead")),
    ).toMatchObject({ view: "accepted", acceptedHead: HEAD });
    expect(
      ownReadSourceResultV3({
        protocolRevision: 3,
        outcome: "read",
        view: "accepted",
        acceptedHead: HEAD,
        rows: [READ_ROW],
        diagnostics: EMPTY_DIAGNOSTICS,
        nextCursor: null,
      }),
    ).toMatchObject({ outcome: "read", view: "accepted" });
    expect(
      ownSearchSourceResultV3({
        protocolRevision: 3,
        outcome: "searched",
        view: "draft",
        draftHead: draftHead("clean"),
        matches: [MATCH],
        stoppedBy: "none",
        diagnostics: EMPTY_DIAGNOSTICS,
        nextCursor: null,
      }),
    ).toMatchObject({ outcome: "searched", stoppedBy: "none" });
  });

  it("carries the one-time invalidation notice on a successful draft observation", () => {
    const notice = { droppedPaths: ["src/App.tsx"] };
    expect(ownListSourceResultV3(listed({ invalidation: notice }))).toMatchObject({
      view: "draft",
      invalidation: notice,
    });
    expect(
      ownReadSourceResultV3({
        protocolRevision: 3,
        outcome: "read",
        view: "draft",
        draftHead: draftHead("clean"),
        rows: [READ_ROW],
        invalidation: notice,
        diagnostics: EMPTY_DIAGNOSTICS,
        nextCursor: null,
      }),
    ).toMatchObject({ invalidation: notice });
    expect(
      ownSearchSourceResultV3({
        protocolRevision: 3,
        outcome: "searched",
        view: "draft",
        draftHead: draftHead("clean"),
        matches: [MATCH],
        stoppedBy: "none",
        invalidation: notice,
        diagnostics: EMPTY_DIAGNOSTICS,
        nextCursor: null,
      }),
    ).toMatchObject({ invalidation: notice });
    expect(ownListSourceResultV3(listed())).not.toHaveProperty("invalidation");
    // Nothing about accepted source was dropped, and a failure arm reports the
    // invalidation as `stale` with its own diagnostic instead.
    expect(() =>
      ownListSourceResultV3(
        without(
          listed({ view: "accepted", acceptedHead: HEAD, invalidation: notice }),
          "draftHead",
        ),
      ),
    ).toThrow(/accepted view must not carry invalidation/u);
    expect(() =>
      ownListSourceResultV3({
        protocolRevision: 3,
        outcome: "stale",
        view: "draft",
        invalidation: notice,
        diagnostics: { items: [BASIS_MOVED], omittedCount: 0 },
      }),
    ).toThrow(/missing or extra fields/u);
    expect(() =>
      ownListSourceResultV3(listed({ invalidation: { droppedPaths: ["/escape"] } })),
    ).toThrow(/portable project path/u);
  });

  it("refuses mixed views, a missing head and extra keys", () => {
    expect(() => ownListSourceResultV3(listed({ acceptedHead: HEAD }))).toThrow(
      /must not carry acceptedHead/u,
    );
    expect(() => ownListSourceResultV3(listed({ view: "accepted", acceptedHead: HEAD }))).toThrow(
      /must not carry draftHead/u,
    );
    expect(() => ownListSourceResultV3(without(listed(), "draftHead"))).toThrow(
      /draft view requires draftHead/u,
    );
    expect(() => ownListSourceResultV3(without(listed({ view: "accepted" }), "draftHead"))).toThrow(
      /accepted view requires acceptedHead/u,
    );
    expect(() => ownListSourceResultV3(listed({ view: undefined }))).toThrow(/view is invalid/u);
    expect(() => ownListSourceResultV3(listed({ stoppedBy: "none" }))).toThrow(
      /missing or extra fields/u,
    );
    expect(() => ownListSourceResultV3({ ...listed(), protocolRevision: 2 })).toThrow(
      /source_list result is invalid/u,
    );
    expect(() => ownListSourceResultV3(listed({ files: [LIST_ROW, LIST_ROW] }))).toThrow(
      /sorted and duplicate-free/u,
    );
  });

  it("accepts a bounded failure arm with at most its own view's head", () => {
    const failure = {
      protocolRevision: 3,
      outcome: "stale",
      view: "accepted",
      acceptedHead: HEAD,
      diagnostics: { items: [BASIS_MOVED], omittedCount: 0 },
    };
    expect(ownListSourceResultV3(failure)).toMatchObject({ outcome: "stale", view: "accepted" });
    const headless = without(failure, "acceptedHead");
    expect(ownReadSourceResultV3(headless)).toEqual({
      protocolRevision: 3,
      outcome: "stale",
      view: "accepted",
      diagnostics: { items: [BASIS_MOVED], omittedCount: 0 },
    });
    expect(() => ownSearchSourceResultV3({ ...failure, draftHead: draftHead("clean") })).toThrow(
      /must not carry draftHead/u,
    );
    expect(() => ownSearchSourceResultV3({ ...failure, diagnostics: EMPTY_DIAGNOSTICS })).toThrow(
      /diagnostics.items is invalid/u,
    );
  });
});

describe("revision-3 source authoring requests and cursors", () => {
  it("defaults the observation view to the working draft", () => {
    expect(ownListSourceRequestV3({})).toEqual({ view: "draft" });
    expect(ownListSourceRequestV3({ view: "draft" })).toEqual({ view: "draft" });
    expect(ownListSourceRequestV3({ match: "bra" })).toEqual({ view: "draft", match: "bra" });
    expect(() => ownListSourceRequestV3({ match: 1 })).toThrow();
    expect(ownListSourceRequestV3({ view: "accepted", pathPrefix: "src/", limit: 10 })).toEqual({
      view: "accepted",
      pathPrefix: "src/",
      limit: 10,
    });
    expect(ownReadSourceRequestV3({ selections: [{ path: "src/App.tsx" }] })).toEqual({
      view: "draft",
      selections: [{ path: "src/App.tsx" }],
    });
    expect(ownSearchSourceRequestV3({ query: "needle", view: "accepted" })).toEqual({
      view: "accepted",
      query: "needle",
    });
    expect(() => ownListSourceRequestV3({ view: "working-draft" })).toThrow(/view is invalid/u);
    expect(() => ownListSourceRequestV3({ views: "draft" })).toThrow(/missing or extra fields/u);
    expect(() =>
      ownReadSourceRequestV3({ selections: [{ path: "src/App.tsx" }], limit: 2 }),
    ).toThrow(/missing or extra fields/u);
  });

  it("binds a cursor to one view and one immutable basis", () => {
    const snapshot: ProjectSnapshotV3 = Object.freeze({
      revision: 3 as const,
      accepted: Object.freeze({
        acceptedRevisionId: hashCanonicalId("apr2_b3:", encoder.encode("revision")),
        acceptedRecordId: hashCanonicalId("aprr3_b3:", encoder.encode("record")),
      }),
      head: Object.freeze({
        sessionId: "session",
        walEpoch: "epoch",
        seq: 3,
        projectId: hashCanonicalId("npr2_b3:", encoder.encode("project")),
      }),
      derivationContextId: hashCanonicalId("dc1_b3:", encoder.encode("context")),
    });
    const acceptedBasis = {
      format: SOURCE_OBSERVATION_CURSOR_FORMAT_V3,
      tool: "source_list" as const,
      view: "accepted" as const,
      basis: {
        kind: "accepted" as const,
        snapshot: Buffer.from(encodeProjectSnapshotV3(snapshot)).toString("base64url"),
      },
      requestHash: "0".repeat(64),
      position: 2,
    };
    const draftBasis = {
      format: SOURCE_OBSERVATION_CURSOR_FORMAT_V3,
      tool: "source_search" as const,
      view: "draft" as const,
      basis: { kind: "draft" as const, draftId: DRAFT_ID, revision: DRAFT_REVISION },
      requestHash: "f".repeat(64),
      position: 0,
    };
    for (const payload of [acceptedBasis, draftBasis]) {
      const encoded = encodeSourceObservationCursorV3(payload);
      expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/u);
      expect(decodeSourceObservationCursorV3(encoded)).toEqual(payload);
    }
    expect(() => encodeSourceObservationCursorV3({ ...draftBasis, view: "accepted" })).toThrow(
      /basis must bind its view/u,
    );
    expect(() => encodeSourceObservationCursorV3({ ...acceptedBasis, view: "draft" })).toThrow(
      /basis must bind its view/u,
    );
    expect(() => encodeSourceObservationCursorV3({ ...acceptedBasis, format: 3 } as never)).toThrow(
      /format is invalid/u,
    );
    expect(() =>
      encodeSourceObservationCursorV3({
        ...draftBasis,
        basis: { kind: "draft", draftId: DRAFT_ID, revision: "adr1_b3:short" },
      } as never),
    ).toThrow(/draft revision id/u);
    // The draft id is host-minted and host-consumed, so the cursor pins it the
    // same way it pins the revision beside it.
    expect(() =>
      encodeSourceObservationCursorV3({
        ...draftBasis,
        basis: { kind: "draft", draftId: "adf1-fixture", revision: DRAFT_REVISION },
      } as never),
    ).toThrow(/draftId must be a draft id/u);
    expect(decodeSourceObservationCursorV3("not base64url!")).toBeUndefined();
    expect(
      decodeSourceObservationCursorV3(
        Buffer.from(JSON.stringify({ ...draftBasis, extra: 1 }), "utf8").toString("base64url"),
      ),
    ).toBeUndefined();
  });
});
