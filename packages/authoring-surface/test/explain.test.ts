import { describe, expect, test } from "vitest";

import { resolveFeatureFlags } from "@karst/app-host/feature-flags";
import { normalizeSource } from "@karst/nf-transform/normalize-source";

import {
  coreAuthoringToolSpecsV1,
  decodeExplainDiagnosticMcpResultV1,
  EXPLAIN_DIAGNOSTIC_UNSERVED_CODES_META_KEY,
} from "../src/agent-protocol-core";
import { unknownTopicDiagnostic } from "../src/diagnostics";
import { explain } from "../src/explain";
import { DIAGNOSTICS, REGISTRY } from "../src/registry/diagnostics";
import { explainForPosture, preCapabilityProjection, projectionFor } from "../src/serving";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

// Conformance family: `explain(code)`. The registry is hand-authored in
// `src/registry/diagnostics.ts` and served as skill-shaped data — an unknown code therefore misses
// with the same KST_GUIDANCE_TOPIC_NOT_FOUND as an unknown skill topic, carrying `{ topic, available }`.

describe("explain — known codes return the registry row", () => {
  test("KST_GUIDANCE_TOPIC_NOT_FOUND explains in full", () => {
    expect(explain("KST_GUIDANCE_TOPIC_NOT_FOUND")).toEqual({
      code: "KST_GUIDANCE_TOPIC_NOT_FOUND",
      meaning:
        "A `get_guidance` topic or section is unknown, or `explain_diagnostic` names a code that is unknown or not served at this posture (`available` is then empty). Params `{topic, available, taughtBy?, hidden?}`: `taughtBy` is the one topic whose text names the asked word, when there is one; `hidden` is a topic this posture withholds whose subject the request names (`auth` while accounts are off, for a request naming sign-in, login or authentication), and the message then says what turns it on.",
      fault: "user",
      repairId: "choose-available-topic",
      fix: "Call `get_guidance` with a topic or section from `available` (the one in `taughtBy` when present), or pass `explain_diagnostic` an exact diagnostic code.",
      // The teaching-servability requirement, the row's `requires`.
      // `null` is the whole-registry default — taught at every posture. The gated
      // case is pinned below; a suite that only ever asserted `null` would pass for
      // a registry that served the field and never populated it.
      requires: null,
    });
  });

  test("a `—`-repair, system-fault row carries repairId null", () => {
    // KST_INTERPRETER_EVALUATION_INVALID is the classic system/no-repair exemplar (KST_MALFORMED_WIRE_INPUT now carries
    // `refuse-wire` as the registry primary — wire-admission provenance dual
    // posture, rung 1.5 round-4).
    expect(explain("KST_INTERPRETER_EVALUATION_INVALID")).toEqual({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
      meaning: expect.stringMatching(
        /^Malformed IR or misconfigured evaluation \(no budget, redeclaration, or a clock-bearing run that was not given a finite recorded reading\)\. Also: .*superseded-run/,
      ),
      fault: "system",
      repairId: null,
      requires: null,
    });
  });

  test("KST_MALFORMED_WIRE_INPUT keeps refuse-wire as its primary repair while meaning describes the boundary", () => {
    const r = explain("KST_MALFORMED_WIRE_INPUT");
    expect("diagnostic" in r).toBe(false);
    if ("diagnostic" in r) throw new Error("unreachable");
    expect(r.fault).toBe("user");
    expect(r.repairId).toBe("refuse-wire");
    expect(r.meaning).toMatch(/rehydration boundary/);
  });

  test("a known code is never a diagnostic", () => {
    const r = explain("KST_FUEL_EXHAUSTED");
    expect("diagnostic" in r).toBe(false);
    if ("diagnostic" in r) throw new Error("unreachable");
    expect(r.code).toBe("KST_FUEL_EXHAUSTED");
    expect(r.fault).toBe("user");
  });

  test("a retrying system row serves `retry: true`; other rows omit it", () => {
    expect(explain("KST_DELIVERY_PENDING")).toMatchObject({ fault: "system", retry: true });
    expect(explain("KST_SOURCE_TARGET_OPERATION_FAILED")).not.toHaveProperty("retry");
    expect(explain("KST_TYPE_ERROR")).not.toHaveProperty("retry");
  });

  test("a notice row serves `notice: true` and no `fix`; other rows omit it", () => {
    const notice = explain("KST_CLIENT_STATE_RESET");
    expect(notice).toMatchObject({ fault: "user", notice: true });
    expect(notice).not.toHaveProperty("fix");
    expect(explain("KST_TYPE_ERROR")).not.toHaveProperty("notice");
  });

  test("KST_REQUEST_BODY_TOO_LARGE transport ceiling is user / reduce-request-size", () => {
    expect(explain("KST_REQUEST_BODY_TOO_LARGE")).toEqual({
      code: "KST_REQUEST_BODY_TOO_LARGE",
      meaning: "Request body exceeds the streaming transport ceiling (8 MiB)",
      fault: "user",
      repairId: "reduce-request-size",
      fix: "Pass under 8 MiB of arguments to each server-function call, splitting large data across several calls.",
      requires: null,
    });
  });

  test("a gated row carries its teaching requirement", () => {
    // The discriminating half of the `requires` axis. Every row
    // above asserts `null`, which a generator that emitted the field and never
    // populated it would satisfy; this one fails for that generator.
    expect(explain("KST_STORAGE_QUOTA_EXCEEDED")).toMatchObject({
      code: "KST_STORAGE_QUOTA_EXCEEDED",
      requires: "storageEnabled",
    });
    // KST_BLOB_COLUMN_WRITE_REFUSED is the row a by-`karst/storage`-exports classifier gets
    // wrong: `@karst/shape` raises it and `karst/storage`
    // only names it, so an emitter-blind rule leaves it taught under storage-off.
    expect(explain("KST_BLOB_COLUMN_WRITE_REFUSED")).toMatchObject({ requires: "storageEnabled" });
  });

  test("native primitive calls are ordinary source", async () => {
    const admittedGrammar = [
      "export function App() { const value = signal(); return <div />; }",
      "export function App() { const value = signal(0); return <div />; }",
      'import { createSignal } from "solid-js";\nexport function App() { const [value, setValue] = createSignal(0, 1); return <div />; }',
      "export function App() { const value = createMemo(1); return <div />; }",
      "export function App() { const value = effect(() => {}, () => {}); return <div />; }",
      "export function App() { const value = createEffect(() => {}, () => {}, () => {}); return <div />; }",
      'import { createSignal } from "solid-js";\nconst [value, setValue] = createSignal();\n',
      'import { createSignal } from "solid-js";\nconst [value, setValue] = createSignal(0);\n',
      "const value = createMemo(() => 0);\n",
      "const value = effect(() => {});\n",
      "const value = createEffect(() => {});\n",
      "const value = createEffect(() => {}, () => {});\n",
    ];
    for (const source of admittedGrammar) {
      await expect(
        normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
        source,
      ).resolves.toBeDefined();
    }
  });

  test("KST_UNBOUND_COMPONENT_TAG teaches bind-or-import-component as a user fault", () => {
    const row = explain("KST_UNBOUND_COMPONENT_TAG");
    expect("diagnostic" in row).toBe(false);
    if ("diagnostic" in row) return;
    expect(row.fault).toBe("user");
    expect(row.repairId).toBe("bind-or-import-component");
    expect(row.meaning).toMatch(/unbound component tag/i);
  });

  test("KST_DUPLICATE_LOCAL_BINDING teaches rename-duplicate-binding as a user fault", () => {
    const row = explain("KST_DUPLICATE_LOCAL_BINDING");
    expect("diagnostic" in row).toBe(false);
    if ("diagnostic" in row) return;
    expect(row.fault).toBe("user");
    expect(row.repairId).toBe("rename-duplicate-binding");
    expect(row.meaning).toMatch(/duplicate binding/i);
  });
});

describe("every registry row is explainable", () => {
  // The served registry is the authored registry minus gated rows a posture withholds. A filter
  // keyed on anything else (a word in the meaning, a hand list) withholds a code the agent
  // can receive, and `explain_diagnostic` then answers that code with a miss.
  const STORAGE_OFF = projectionFor(resolveFeatureFlags({ authEnabled: true }));
  const STORAGE_ON = projectionFor(
    resolveFeatureFlags({ authEnabled: true, storageEnabled: true }),
  );
  const rows: Readonly<Record<string, { requires?: string | null; meaning: string }>> = DIAGNOSTICS;
  const live = Object.entries(rows).map(([code, row]) => ({
    code,
    requires: row.requires ?? null,
    meaning: row.meaning,
  }));

  test("each projection serves every row its posture admits", () => {
    expect(live.length).toBeGreaterThan(0);
    const cases = [
      { projection: preCapabilityProjection(), admits: () => true },
      { projection: STORAGE_ON, admits: () => true },
      { projection: STORAGE_OFF, admits: (requires: string | null) => requires === null },
    ];
    for (const { projection, admits } of cases) {
      for (const row of live) {
        const payload = explainForPosture(row.code, projection);
        if (!admits(row.requires)) {
          expect("diagnostic" in payload, `${row.code} taught at a posture it requires`).toBe(true);
          continue;
        }
        expect("diagnostic" in payload, `${row.code} is registered but unexplainable`).toBe(false);
        if ("diagnostic" in payload) continue;
        expect(payload.meaning, row.code).toBe(row.meaning);
      }
    }
  });

  test("KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION, a live ctx refusal, is explained in every product posture", () => {
    for (const projection of [STORAGE_OFF, STORAGE_ON, projectionFor(resolveFeatureFlags({}))]) {
      expect(
        explainForPosture("KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION", projection),
      ).toMatchObject({
        code: "KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION",
        repairId: "move-ctx-to-server",
        fault: "user",
      });
    }
  });
});

describe("current native-data rows are served without legacy prose", () => {
  const LEGACY_NATIVE_DATA_SANITIZED_CODES = [
    "KST_SERVER_FUNCTION_INVALID",
    "KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED",
    "KST_ACTION_SESSION_PENDING_LIMIT_EXCEEDED",
    "KST_ACTION_ARGUMENTS_TOO_LARGE",
    "KST_ACTION_RESULT_TOO_LARGE",
    "KST_ACTION_OUTCOME_UNKNOWN",
    "KST_ACTION_OBSERVATION_ABORTED",
    "KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE",
    "KST_ACTION_RESULT_NOT_TRANSPORTABLE",
  ] as const;
  const POSTURE_00 = resolveFeatureFlags({});
  const POSTURE_10 = resolveFeatureFlags({ authEnabled: true });
  const POSTURE_11 = resolveFeatureFlags({ authEnabled: true, storageEnabled: true });
  const PRODUCT_POSTURES = [POSTURE_00, POSTURE_10, POSTURE_11] as const;
  const SERVED_PROJECTIONS = [
    ...PRODUCT_POSTURES.map((posture) => projectionFor(posture)),
    preCapabilityProjection(),
  ] as const;
  const MIXED_ROW_WITNESSES = {
    KST_SERVER_FUNCTION_INVALID: {
      rawLegacy: /Server-function admission refusal/,
      servedCurrent: /Server-function admission refusal/,
      repairId: "fix-server-operation",
    },
    KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED: {
      rawLegacy: /Router action settlement per-owner pending ceiling/,
      servedCurrent: /Router action settlement per-owner pending ceiling/,
      repairId: "reduce-concurrent-submissions",
    },
    KST_ACTION_SESSION_PENDING_LIMIT_EXCEEDED: {
      rawLegacy: /Router action settlement per-session pending ceiling/,
      servedCurrent: /Router action settlement per-session pending ceiling/,
      repairId: "reduce-concurrent-submissions",
    },
    KST_ACTION_ARGUMENTS_TOO_LARGE: {
      rawLegacy: /Router action argument-retention ceiling/,
      servedCurrent: /Router action argument-retention ceiling/,
      repairId: "reduce-operation-arguments",
    },
    KST_ACTION_RESULT_TOO_LARGE: {
      rawLegacy: /Router action result-retention ceiling/,
      servedCurrent: /Router action result-retention ceiling/,
      repairId: "reduce-operation-result",
    },
    KST_ACTION_OUTCOME_UNKNOWN: {
      rawLegacy: /Router action outcome/,
      servedCurrent: /Router action outcome is unknown and unrecoverable/,
      repairId: "restart-client-session",
    },
    KST_ACTION_OBSERVATION_ABORTED: {
      rawLegacy: /Router action settlement observation aborted/,
      servedCurrent: /Router action settlement observation aborted/,
      repairId: "retry-submission-after-remount",
    },
    KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE: {
      rawLegacy: /Router action argument is outside/,
      servedCurrent: /Router action argument is outside the canonical transport subset/,
      repairId: "use-canonical-transport-arguments",
    },
    KST_ACTION_RESULT_NOT_TRANSPORTABLE: {
      rawLegacy: /Router action result is outside/,
      servedCurrent: /Router action result is outside the canonical transport subset/,
      repairId: "report-system-fault",
    },
  } as const satisfies Partial<
    Record<keyof typeof REGISTRY, { rawLegacy: RegExp; servedCurrent: RegExp; repairId: string }>
  >;
  const LEGACY_NATIVE_DATA_PROSE =
    /\b(?:ActionDecl|SubmissionViewDecl|SubmissionSuccessorDecl|QueryReadOccurrence|QueryDecl|QueryRef)\b|action\(source\)|submission\(ref\)|submissions\(ref\)|onSubmission\(/;

  test("the mixed-row roster is exact", () => {
    expect([...LEGACY_NATIVE_DATA_SANITIZED_CODES].sort()).toEqual(
      Object.keys(MIXED_ROW_WITNESSES).sort(),
    );
    for (const [code, witness] of Object.entries(MIXED_ROW_WITNESSES)) {
      expect(REGISTRY[code as keyof typeof REGISTRY].meaning, code).toMatch(witness.rawLegacy);
    }
  });

  test("current emitters remain explainable without legacy prose in every projection", () => {
    for (const projection of SERVED_PROJECTIONS) {
      for (const [code, witness] of Object.entries(MIXED_ROW_WITNESSES)) {
        const payload = explainForPosture(code, projection);
        expect("diagnostic" in payload, `${code} current emitter withheld`).toBe(false);
        if ("diagnostic" in payload) continue;
        expect(payload.repairId, code).toBe(witness.repairId);
        expect(payload.meaning, code).toMatch(witness.servedCurrent);
        expect(payload.meaning, `${code} leaked legacy guidance`).not.toMatch(
          LEGACY_NATIVE_DATA_PROSE,
        );
        const { meaning: _rawMeaning, ...rawIdentity } = REGISTRY[code as keyof typeof REGISTRY];
        const { meaning: _servedMeaning, ...servedIdentity } = payload;
        expect(servedIdentity, `${code} sanitization changed more than prose`).toEqual(rawIdentity);
      }
    }
  });
});

describe("explain — unknown code misses with KST_GUIDANCE_TOPIC_NOT_FOUND", () => {
  test("a well-formed unregistered name mints choose-available-topic with no roster", () => {
    const r = explain("KST_TEST_UNKNOWN");
    if (!("diagnostic" in r)) throw new Error("expected diagnostic");
    expect(r.diagnostic.code).toBe("KST_GUIDANCE_TOPIC_NOT_FOUND");
    expect(r.diagnostic.repair!.id).toBe("choose-available-topic");
    expect(r.diagnostic.repair!.params).toEqual({ topic: "KST_TEST_UNKNOWN", available: [] });
  });

  test("a name misses unless it is the exact registry key", () => {
    // The control: the exact key resolves, so each miss below is about the spelling.
    expect(explain("KST_UNRESOLVED_IDENTIFIER")).toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
    });
    for (const code of [
      "kst_unresolved_identifier",
      "KST_UNRESOLVED_IDENTIFIER_",
      "KST_UNRESOLVED",
      "KST_",
    ]) {
      const r = explain(code);
      expect("diagnostic" in r, code).toBe(true);
      if (!("diagnostic" in r)) continue;
      expect(r.diagnostic.repair?.params?.["topic"]).toBe(code);
    }
  });

  test("prototype-chain names miss while a real code still resolves", () => {
    for (const code of ["constructor", "__proto__"]) {
      const r = explain(code);
      expect("diagnostic" in r, code).toBe(true);
      if (!("diagnostic" in r)) continue;
      expect(r.diagnostic.code).toBe("KST_GUIDANCE_TOPIC_NOT_FOUND");
      expect(r.diagnostic.repair?.params?.["topic"]).toBe(code);
    }

    expect(explain("KST_GUIDANCE_TOPIC_NOT_FOUND")).toMatchObject({
      code: "KST_GUIDANCE_TOPIC_NOT_FOUND",
    });
  });
});

describe("explain_diagnostic MCP result decoder", () => {
  const activeMeta = coreAuthoringToolSpecsV1(preCapabilityProjection()).find(
    ({ name }) => name === "explain_diagnostic",
  )!.privateBridgeMetadata;
  const activeUnservedCodes = activeMeta?.[EXPLAIN_DIAGNOSTIC_UNSERVED_CODES_META_KEY];
  const wrap = (value: unknown): unknown => ({
    content: [{ type: "text", text: JSON.stringify(value) }],
  });
  /** What the tool answers for a code the projection does not serve. */
  const refusedMiss = (code: string, projection = preCapabilityProjection()) => {
    const value = explainForPosture(code, projection);
    if (!("diagnostic" in value)) throw new Error(`${code} is served`);
    return {
      revision: 1,
      outcome: "refused",
      diagnostics: [{ ...value.diagnostic, fault: "user" }],
    };
  };
  const agentRow = (value: ReturnType<typeof explainForPosture>) => {
    if ("diagnostic" in value) return value;
    return {
      ...value,
      agentAction:
        value.fault === "system" && value.retry !== true && value.notice !== true
          ? "stop-for-review"
          : "continue-authoring",
    };
  };

  test("owns one exact served registry row and its explicit action", () => {
    const value = agentRow(explain("KST_TYPE_ERROR"));
    if ("diagnostic" in value) throw new Error("expected registered diagnostic row");
    const decoded = decodeExplainDiagnosticMcpResultV1(
      "KST_TYPE_ERROR",
      wrap({
        revision: 1,
        outcome: "served",
        value,
      }),
      activeUnservedCodes,
    );
    expect(decoded).toEqual({ revision: 1, outcome: "served", value });
    if (decoded.outcome !== "served" || "diagnostic" in decoded.value) {
      throw new Error("expected served registry row");
    }
    expect(decoded.value.agentAction).toBe("continue-authoring");
    expect(Object.isFrozen(decoded.value)).toBe(true);
  });

  test("serves the source-target system fault as a stop for review", () => {
    const row = explain("KST_SOURCE_TARGET_OPERATION_FAILED");
    expect(row).toMatchObject({ fault: "system", repairId: "report-system-fault" });
    expect(row).not.toHaveProperty("retry");
    const value = agentRow(row);
    if ("diagnostic" in value) throw new Error("expected registered diagnostic row");
    const decoded = decodeExplainDiagnosticMcpResultV1(
      "KST_SOURCE_TARGET_OPERATION_FAILED",
      wrap({ revision: 1, outcome: "served", value }),
      activeUnservedCodes,
    );
    expect(decoded).toMatchObject({ outcome: "served", value: { agentAction: "stop-for-review" } });
    expect(() =>
      decodeExplainDiagnosticMcpResultV1(
        "KST_SOURCE_TARGET_OPERATION_FAILED",
        wrap({
          revision: 1,
          outcome: "served",
          value: { ...value, agentAction: "continue-authoring" },
        }),
        activeUnservedCodes,
      ),
    ).toThrow(/agentAction/u);
  });

  test("serves a notice row as continue-authoring", () => {
    const value = agentRow(explain("KST_INSTALL_SCRIPT_SKIPPED"));
    if ("diagnostic" in value) throw new Error("expected registered diagnostic row");
    expect(
      decodeExplainDiagnosticMcpResultV1(
        "KST_INSTALL_SCRIPT_SKIPPED",
        wrap({ revision: 1, outcome: "served", value }),
        activeUnservedCodes,
      ),
    ).toMatchObject({
      outcome: "served",
      value: { notice: true, agentAction: "continue-authoring" },
    });
  });

  test("serves a system fault marked `retry` as continue-authoring", () => {
    const value = agentRow(explain("KST_DELIVERY_PENDING"));
    if ("diagnostic" in value) throw new Error("expected registered diagnostic row");
    const decoded = decodeExplainDiagnosticMcpResultV1(
      "KST_DELIVERY_PENDING",
      wrap({ revision: 1, outcome: "served", value }),
      activeUnservedCodes,
    );
    expect(decoded).toMatchObject({
      outcome: "served",
      value: { retry: true, agentAction: "continue-authoring" },
    });
    expect(() =>
      decodeExplainDiagnosticMcpResultV1(
        "KST_DELIVERY_PENDING",
        wrap({
          revision: 1,
          outcome: "served",
          value: { ...value, agentAction: "stop-for-review" },
        }),
        activeUnservedCodes,
      ),
    ).toThrow(/agentAction/u);
  });

  test("accepts the exact refused miss without deriving an action", () => {
    const decoded = decodeExplainDiagnosticMcpResultV1(
      "KST_TEST_UNKNOWN",
      wrap(refusedMiss("KST_TEST_UNKNOWN")),
      activeUnservedCodes,
    );
    expect(decoded).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_GUIDANCE_TOPIC_NOT_FOUND",
          repair: { params: { topic: "KST_TEST_UNKNOWN", available: [] } },
        },
      ],
    });
  });

  test("refuses a miss that offers a roster", () => {
    expect(() =>
      decodeExplainDiagnosticMcpResultV1(
        "KST_TEST_UNKNOWN",
        wrap({
          revision: 1,
          outcome: "refused",
          diagnostics: [
            { ...unknownTopicDiagnostic("KST_TEST_UNKNOWN", ["KST_TYPE_ERROR"]), fault: "user" },
          ],
        }),
        activeUnservedCodes,
      ),
    ).toThrow(TypeError);
  });

  test("accepts a known code withheld by the exact active projection", () => {
    const closedProjection = projectionFor(undefined);
    const closedMeta = coreAuthoringToolSpecsV1(closedProjection).find(
      ({ name }) => name === "explain_diagnostic",
    )!.privateBridgeMetadata;
    const decoded = decodeExplainDiagnosticMcpResultV1(
      "KST_STORAGE_QUOTA_EXCEEDED",
      wrap(refusedMiss("KST_STORAGE_QUOTA_EXCEEDED", closedProjection)),
      closedMeta?.[EXPLAIN_DIAGNOSTIC_UNSERVED_CODES_META_KEY],
    );
    expect(decoded).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_GUIDANCE_TOPIC_NOT_FOUND" }],
    });
  });

  test.each([
    { content: [{ type: "text", text: "{}" }], extra: true },
    { content: [{ type: "image", text: "{}" }] },
    wrap({
      revision: 1,
      outcome: "served",
      value: { ...agentRow(explain("KST_TYPE_ERROR")), retry: "yes" },
    }),
    wrap({
      revision: 1,
      outcome: "served",
      value: { ...agentRow(explain("KST_TYPE_ERROR")), retry: true },
    }),
    wrap({
      revision: 1,
      outcome: "served",
      value: { ...agentRow(explain("KST_TYPE_ERROR")), notice: "yes" },
    }),
    wrap({
      revision: 1,
      outcome: "served",
      value: { ...agentRow(explain("KST_TYPE_ERROR")), notice: true },
    }),
    wrap({
      revision: 1,
      outcome: "served",
      value: { ...agentRow(explain("KST_TYPE_ERROR")), fix: "Not the registry's fix." },
    }),
    wrap({
      revision: 1,
      outcome: "served",
      value: { ...agentRow(explain("KST_TYPE_ERROR")), agentAction: "stop-for-review" },
    }),
    wrap({
      revision: 1,
      outcome: "served",
      value: agentRow(explain("KST_SERVER_OPERATION_INPUT_REFUSED")),
    }),
    wrap({ revision: 1, outcome: "served", value: explain("KST_TEST_UNKNOWN") }),
    wrap({
      revision: 1,
      outcome: "served",
      value: { diagnostic: unknownTopicDiagnostic("KST_TYPE_ERROR", []) },
    }),
    wrap({
      revision: 1,
      outcome: "refused",
      diagnostics: [{ ...unknownTopicDiagnostic("KST_TYPE_ERROR", []), fault: "user" }],
    }),
    wrap({
      revision: 1,
      outcome: "served",
      value: { ...agentRow(explain("KST_TYPE_ERROR")), private: true },
    }),
  ])("refuses a widened or invalid result %#", (value) => {
    expect(() =>
      decodeExplainDiagnosticMcpResultV1("KST_TYPE_ERROR", value, activeUnservedCodes),
    ).toThrow(TypeError);
  });

  test("refuses a conditionally served code forged as a miss from another posture", () => {
    const storageProjection = projectionFor(
      resolveFeatureFlags({
        authEnabled: true,
        storageEnabled: true,
      }),
    );
    const storageMeta = coreAuthoringToolSpecsV1(storageProjection).find(
      ({ name }) => name === "explain_diagnostic",
    )!.privateBridgeMetadata;
    expect(() =>
      decodeExplainDiagnosticMcpResultV1(
        "KST_STORAGE_QUOTA_EXCEEDED",
        wrap({
          revision: 1,
          outcome: "refused",
          // The exact empty roster makes requested-code membership the only failing check.
          diagnostics: [
            {
              ...unknownTopicDiagnostic("KST_STORAGE_QUOTA_EXCEEDED", []),
              fault: "user",
            },
          ],
        }),
        storageMeta?.[EXPLAIN_DIAGNOSTIC_UNSERVED_CODES_META_KEY],
      ),
    ).toThrow(TypeError);
  });
});
