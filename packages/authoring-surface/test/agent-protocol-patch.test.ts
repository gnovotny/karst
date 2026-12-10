import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import {
  PATCH_DIAGNOSTIC_CODES_V1,
  PATCH_DIAGNOSTIC_CONTRACTS_V1,
  PATCH_ENVELOPE_TOKENS_V1,
  PATCH_IMPACT_AXES_V1,
  PATCH_LIMITS_V1,
  PATCH_MCP_RESULT_ENCODING_V1,
  PATCH_PROTOCOL_ID,
  PATCH_REQUEST_SCHEMAS_V1,
  PATCH_RESULT_DISCRIMINANTS_V1,
  PATCH_TOOL_NAMES_V1,
  PATCH_TOOL_SPEC_V1,
  matchingSourceFilesV1,
  type ApplyPatchResultV1,
  type PatchDiagnosticCodeV1,
  type PatchDiagnosticDefinitionMapV1,
  type PatchDiagnosticV1,
  type PatchResultMapV1,
} from "../src/agent-protocol-patch";
import { patchProtocolDefinition } from "../src/agent-protocol-patch-definition";
import {
  projectPatchDiagnosticSetV1,
  projectPatchDiagnosticV1,
  projectPatchDiagnosticsV1,
} from "../src/patch-diagnostic-contract";
import { sourceEditProtocolDefinition } from "../src/agent-protocol-source-edit-definition";
import { AgentProtocolRegistryError, createProtocolRegistry } from "../src/agent-protocol-registry";
import { unemittableRequestRootViolationsV1 } from "../src/final-authoring-surface";
import { REGISTRY } from "../src/registry/diagnostics";
import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { AuthoringDiagnosticV2 } from "../src/authoring-results-v2";
import { AUTHORING_MATCH_INPUTS_V3 } from "../src/authoring-results-v3";
import { preparePatchSourceDeltaV1 } from "./patch-source-delta";
import { parseSourceEditRequestV1, prepareParsedSourceEditChangeV1 } from "../src/source-edit-v1";
import type { SourceTargetResultV1 } from "../src/source-target-contract";
import { createSourceTargetToolSurfaceV1 } from "../src/source-target-tools";
import { SOURCE_OBSERVATION_TOOL_SPECS_V3 } from "../src/source-observation-tools-v3";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = JSON.parse(
  readFileSync(join(HERE, "fixtures/patch-contract-v1.json"), "utf8"),
) as Record<string, unknown>;

type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
type ExpectTrue<T extends true> = T;

describe("frozen patch protocol contract", () => {
  test("pins the protocol identity, four-tool roster, grammar, and numeric bounds", () => {
    expect(PATCH_PROTOCOL_ID).toBe("patch");
    expect(PATCH_TOOL_NAMES_V1).toEqual([
      "apply_patch",
      "source_list",
      "source_read",
      "source_search",
    ]);
    expect(PATCH_TOOL_SPEC_V1.name).toBe("apply_patch");
    expect(SOURCE_OBSERVATION_TOOL_SPECS_V3.map(({ name }) => name)).toEqual(
      PATCH_TOOL_NAMES_V1.filter((name) => name !== "apply_patch"),
    );
    expect(PATCH_ENVELOPE_TOKENS_V1).toMatchObject({
      begin: "*** Begin Patch",
      end: "*** End Patch",
      addFile: "*** Add File: ",
      updateFile: "*** Update File: ",
      deleteFile: "*** Delete File: ",
      hunk: "@@",
      lineFeed: "\n",
    });
    expect(PATCH_LIMITS_V1).toMatchObject({
      envelopeUtf8Bytes: 262_144,
      fileOperations: 64,
      updateHunks: 128,
      pathUtf8Bytes: 512,
      acceptedHeadStringUtf8Bytes: 256,
      changedUtf8Bytes: 524_288,
      searchPreviewUtf8Bytes: 2_048,
      sourceObservationResultUtf8Bytes: 65_536,
      mutationResultUtf8Bytes: 65_536,
    });
    expect(PATCH_IMPACT_AXES_V1).toEqual([
      "references",
      "imports",
      "calls",
      "instantiations",
      "bindings",
      "reads",
      "writes",
      "queries",
      "effects",
      "policy",
    ]);
  });

  test("pins all four closed input schemas to the fixture", () => {
    expect(PATCH_REQUEST_SCHEMAS_V1).toEqual(FIXTURE.requestSchemas);
    for (const schema of Object.values(PATCH_REQUEST_SCHEMAS_V1)) {
      expect(schema).toMatchObject({ type: "object", additionalProperties: false });
    }
    expect(PATCH_REQUEST_SCHEMAS_V1.source_list).not.toHaveProperty("if");
    expect(PATCH_REQUEST_SCHEMAS_V1.apply_patch).toMatchObject({ required: ["patch"] });
    expect(PATCH_REQUEST_SCHEMAS_V1.source_read).toMatchObject({ required: ["selections"] });
    expect(PATCH_REQUEST_SCHEMAS_V1.source_search).toMatchObject({ required: ["query"] });
    expect(
      unemittableRequestRootViolationsV1([PATCH_TOOL_SPEC_V1, ...SOURCE_OBSERVATION_TOOL_SPECS_V3]),
    ).toEqual([]);
  });

  test("pins every public and nested result discriminant", () => {
    expect(PATCH_RESULT_DISCRIMINANTS_V1).toEqual(FIXTURE.resultDiscriminants);
    expect(PATCH_RESULT_DISCRIMINANTS_V1.apply_patch).toEqual([
      "accepted",
      "unchanged",
      "confirmation-required",
      "refused",
      "stale",
      "reconciling",
    ]);
    expect(PATCH_RESULT_DISCRIMINANTS_V1.application).toEqual([
      "active",
      "inactive",
      "unavailable",
      "held",
      "none",
    ]);

    type ApplyMapStaysExact = ExpectTrue<
      Equal<PatchResultMapV1["apply_patch"], ApplyPatchResultV1>
    >;
    const exact: ApplyMapStaysExact = true;
    expect(exact).toBe(true);
  });

  test("derives the closed diagnostic code, fault, and repair union from one table", () => {
    type CodesStayExact = ExpectTrue<
      Equal<PatchDiagnosticCodeV1, keyof PatchDiagnosticDefinitionMapV1>
    >;
    const exact: CodesStayExact = true;
    expect(exact).toBe(true);

    expect([...PATCH_DIAGNOSTIC_CODES_V1]).toEqual([
      "KST_ACCEPTED_SOURCE_CONTEXT_OMITTED",
      "KST_AGENT_MUTATION_IN_PROGRESS",
      "KST_PATCH_BASIS_STALE",
      "KST_PATCH_HUNKS_OVERLAP",
      "KST_PATCH_HUNK_MATCH_FAILED",
      "KST_PATCH_REQUEST_INVALID",
      "KST_PATCH_REQUEST_TOO_LARGE",
      "KST_SOURCE_PATH_CONFLICT",
      "KST_SOURCE_READ_TOO_LARGE",
      "KST_TOOL_INVOCATION_CONTEXT_INVALID",
      "KST_TOOL_INVOCATION_ID_REUSED",
      "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN",
    ]);
    for (const code of PATCH_DIAGNOSTIC_CODES_V1) {
      const contract = PATCH_DIAGNOSTIC_CONTRACTS_V1[code];
      expect(REGISTRY[code]).toMatchObject({
        code,
        fault: contract.fault,
        repairId: contract.repairId,
      });
    }

    const contextFailure: PatchDiagnosticV1 = {
      code: "KST_TOOL_INVOCATION_CONTEXT_INVALID",
      fault: "system",
      message: "missing invocation context",
      repair: {
        id: "restore-tool-invocation-context",
        params: { reason: "missing", transport: "mcp" },
      },
    };
    expect(contextFailure.repair.id).toBe("restore-tool-invocation-context");
    expect(PATCH_LIMITS_V1.diagnosticMessageUtf8Bytes).toBe(512);
    expect(PATCH_LIMITS_V1.diagnosticRepairStringUtf8Bytes).toBe(512);
    expect(PATCH_LIMITS_V1.diagnosticRepairArrayItems).toBe(40);
    expect(PATCH_LIMITS_V1.diagnosticRepairObjectMembers).toBe(32);
    expect(PATCH_LIMITS_V1.diagnosticRepairJsonUtf8Bytes).toBe(4_096);
    expect(PATCH_LIMITS_V1.diagnosticRepairNestingDepth).toBe(8);
  });

  test("projects exact and shared diagnostics without relabeling or open codes", () => {
    const shared = projectPatchDiagnosticV1({
      code: "KST_PARSE_ERROR",
      fault: "user",
      message: "source does not parse",
      file: "src/App.tsx",
      line: 1,
      repair: { id: "fix-parse-error", params: { near: "export" } },
    });
    expect(shared).toMatchObject({ code: "KST_PARSE_ERROR", fault: "user", file: "src/App.tsx" });
    expect(
      projectPatchDiagnosticV1({
        code: "KST_INTERNAL_FAULT",
        fault: "system",
        message: "accepted authority could not be read",
        repair: { id: "report-system-fault", params: { reason: "authority-unavailable" } },
      }),
    ).toMatchObject({
      code: "KST_INTERNAL_FAULT",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "authority-unavailable" } },
    });
    expect(() =>
      projectPatchDiagnosticV1({
        code: "KST_INTERNAL_FAULT",
        fault: "system",
        message: "mismatched repair",
        repair: { id: "invented-repair", params: {} },
      }),
    ).toThrow(/repair does not match/u);
    const delivery = projectPatchDiagnosticV1({
      code: "KST_SOURCE_INSTALL_HELD",
      fault: "user",
      message: "source installation held",
      repair: {
        id: "apply-source-plan-manually",
        params: {
          component: "project-source-installation",
          path: "src/App.tsx",
          reason: "basis-stale",
        },
      },
    });
    expect(delivery.code).toBe("KST_SOURCE_INSTALL_HELD");
    expect(() =>
      projectPatchDiagnosticV1({
        code: "KST_TEST_UNKNOWN",
        fault: "user",
        message: "unknown",
      }),
    ).toThrow(/not registered/u);
    expect(() =>
      projectPatchDiagnosticV1({
        code: "KST_PARSE_ERROR",
        fault: "system",
        message: "wrong fault",
        repair: { id: "fix-parse-error", params: {} },
      }),
    ).toThrow(/fault does not match/u);
    expect(() =>
      projectPatchDiagnosticV1({
        code: "KST_SOURCE_INSTALL_HELD",
        fault: "user",
        message: "wrong repair",
        repair: { id: "report-system-fault", params: {} },
      }),
    ).toThrow(/repair does not match/u);
    expect(() => projectPatchDiagnosticsV1([], true)).toThrow(/non-empty/u);
    expect(projectPatchDiagnosticsV1([], false)).toEqual([]);
    expect(
      projectPatchDiagnosticSetV1({ items: [delivery], omittedCount: 0 }, true).items,
    ).toHaveLength(1);
    expect(() => projectPatchDiagnosticSetV1({ items: [], omittedCount: 0 }, true)).toThrow(
      /non-empty/u,
    );
    expect(() => projectPatchDiagnosticSetV1({ items: [], omittedCount: -1 })).toThrow(
      /omittedCount/u,
    );
  });

  test("a wire refusal and a Karst fault keep their registered fault and repair", () => {
    for (const [code, fault, repairId] of [
      ["KST_MALFORMED_WIRE_INPUT", "user", "refuse-wire"],
      ["KST_INTERNAL_FAULT", "system", "report-system-fault"],
    ] as const) {
      expect(
        projectPatchDiagnosticV1({
          code,
          fault,
          message: "normal-form rehydration refused",
          repair: { id: repairId },
        }),
      ).toMatchObject({ code, fault, repair: { id: repairId, params: {} } });
    }
    expect(() =>
      projectPatchDiagnosticV1({
        code: "KST_MALFORMED_WIRE_INPUT",
        fault: "system",
        message: "system fault under the wire code",
        repair: { id: "report-system-fault" },
      }),
    ).toThrow(/fault does not match/u);

    expect(() =>
      projectPatchDiagnosticV1({
        code: "KST_INTERNAL_FAULT",
        fault: "system",
        message: "wrong provenance repair",
        repair: { id: "refuse-wire" },
      }),
    ).toThrow(/repair does not match/u);
    expect(() =>
      projectPatchDiagnosticV1({
        code: "KST_PARSE_ERROR",
        fault: "system",
        message: "fixed-fault code",
        repair: { id: "report-system-fault" },
      }),
    ).toThrow(/fault does not match/u);
  });

  test("enforces required repairs and every frozen diagnostic JSON bound", () => {
    const shared = (params: unknown) => ({
      code: "KST_PARSE_ERROR",
      fault: "user",
      message: "parse failed",
      repair: { id: "fix-parse-error", params },
    });
    expect(() =>
      projectPatchDiagnosticV1({
        code: "KST_PATCH_REQUEST_INVALID",
        fault: "user",
        message: "malformed",
      }),
    ).toThrow(/requires repair/u);
    expect(() =>
      projectPatchDiagnosticV1({
        code: "KST_PATCH_REQUEST_INVALID",
        fault: "user",
        message: "malformed",
        repair: { id: "fix-patch-request" },
      }),
    ).toThrow(/missing or extra fields/u);
    expect(() => projectPatchDiagnosticV1(shared({ value: "x".repeat(513) }))).toThrow(
      /bounded UTF-8/u,
    );
    const atItemLimit = Array.from({ length: 40 }, () => 0);
    expect(projectPatchDiagnosticV1(shared({ value: atItemLimit }))).toMatchObject({
      repair: { params: { value: atItemLimit } },
    });
    expect(() =>
      projectPatchDiagnosticV1(shared({ value: Array.from({ length: 41 }, () => 0) })),
    ).toThrow(/too many items/u);
    expect(() =>
      projectPatchDiagnosticV1(
        shared(Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`k${index}`, index]))),
      ),
    ).toThrow(/too many members/u);
    let nested: unknown = true;
    for (let index = 0; index < 9; index += 1) nested = { nested };
    expect(() => projectPatchDiagnosticV1(shared(nested))).toThrow(/depth/u);
    expect(() =>
      projectPatchDiagnosticV1(
        shared({
          a: "a".repeat(512),
          b: "b".repeat(512),
          c: "c".repeat(512),
          d: "d".repeat(512),
          e: "e".repeat(512),
          f: "f".repeat(512),
          g: "g".repeat(512),
          h: "h".repeat(512),
        }),
      ),
    ).toThrow(/JSON byte bound/u);

    const atLimit = Object.fromEntries(
      Array.from({ length: 8 }, (_, index) => [`k${index}`, "x".repeat(512)]),
    );
    const excess = Buffer.byteLength(JSON.stringify(atLimit), "utf8") - 4_096;
    atLimit.k7 = atLimit.k7.slice(0, -excess);
    expect(Buffer.byteLength(JSON.stringify(atLimit), "utf8")).toBe(4_096);
    expect(
      projectPatchDiagnosticV1({
        ...shared({}),
        params: atLimit,
      }).params,
    ).toBeDefined();
    expect(projectPatchDiagnosticV1(shared(atLimit)).repair?.params).toBeDefined();
    atLimit.k7 += "x";
    expect(() =>
      projectPatchDiagnosticV1({
        ...shared({}),
        params: atLimit,
      }),
    ).toThrow(/diagnostic.params exceeds the JSON byte bound/u);
    expect(() => projectPatchDiagnosticV1(shared(atLimit))).toThrow(
      /diagnostic.repair.params exceeds the JSON byte bound/u,
    );
  });

  test("normalizes absent shared params and owns hostile JSON keys without prototype effects", () => {
    const withoutParams = projectPatchDiagnosticV1({
      code: "KST_PARSE_ERROR",
      fault: "user",
      message: "source does not parse",
      repair: { id: "fix-parse-error" },
    });
    expect(withoutParams.repair?.params).toEqual({});

    const hostile = JSON.parse('{"__proto__":{"polluted":true},"safe":"value"}') as Record<
      string,
      unknown
    >;
    const projected = projectPatchDiagnosticV1({
      code: "KST_PARSE_ERROR",
      fault: "user",
      message: "source does not parse",
      params: hostile,
      repair: { id: "fix-parse-error", params: hostile },
    });
    for (const params of [projected.params, projected.repair?.params]) {
      expect(params).toBeDefined();
      expect(Object.hasOwn(params as object, "__proto__")).toBe(true);
      expect((params as Record<string, unknown>).__proto__).toEqual({ polluted: true });
      expect(Object.getPrototypeOf(params)).toBeNull();
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(JSON.parse(JSON.stringify(projected.repair?.params))).toEqual(hostile);
  });

  test("the registered definition names apply_patch", () => {
    expect(patchProtocolDefinition.id).toBe(PATCH_PROTOCOL_ID);
    expect(patchProtocolDefinition.toolSpecs.map(({ name }) => name)).toEqual(["apply_patch"]);
    expect(patchProtocolDefinition.toolSpecs[0]).toBe(PATCH_TOOL_SPEC_V1);
    expect(patchProtocolDefinition.sourceMutation?.toolName).toBe("apply_patch");
    // The composition serves apply_patch from its source-target surface.
    expect(() => patchProtocolDefinition.createSurface({})).toThrow(TypeError);

    const oldRegistry = createProtocolRegistry([sourceEditProtocolDefinition]);
    expect(oldRegistry.ids).toEqual(["source-edit"]);
    expect(() => oldRegistry.definition("patch")).toThrow(AgentProtocolRegistryError);
    expect(() => oldRegistry.definition("patch")).toThrow(
      expect.objectContaining({ code: "unknown-identity" }),
    );
    expect(
      createProtocolRegistry([sourceEditProtocolDefinition, patchProtocolDefinition]).ids,
    ).toEqual(["patch", "source-edit"]);
  });

  test("pins representative observation and mutation responses without hidden control fields", () => {
    const responses = FIXTURE.representativeResponses as Record<string, Record<string, unknown>>;
    expect(Object.keys(responses).sort()).toEqual([
      "accepted",
      "confirmationRequired",
      "listed",
      "read",
      "reconciling",
      "refused",
      "searched",
      "stale",
    ]);
    expect(responses.accepted).toMatchObject({
      revision: 1,
      outcome: "accepted",
      sourceSynchronization: { kind: "synchronized" },
      application: { kind: "active" },
      servedPromotion: { kind: "served" },
    });
    expect(responses.confirmationRequired).toMatchObject({
      revision: 1,
      outcome: "confirmation-required",
      confirmation: { state: "held" },
    });
    for (const response of Object.values(responses)) {
      const encoded = JSON.stringify({
        content: [{ type: "text", text: JSON.stringify(response) }],
      });
      expect(Buffer.byteLength(encoded, "utf8")).toBeLessThanOrEqual(65_536);
      expect(encoded).not.toMatch(/previewId|operationId|confirmationToken|candidateDigest/u);
    }
    expect(PATCH_MCP_RESULT_ENCODING_V1).toMatchObject({
      contentBlocks: 1,
      contentType: "text",
      textEncoding: "canonical-json",
    });
  });
});

/**
 * Lines copied from a numbered `source_read` carry its `120\t` prefix. A Patch or Source Edit whose
 * unmatched text starts with it refuses KST_READ_LINE_PREFIX_IN_EDIT naming the prefix; the host never strips it.
 */
describe("source_list's match", () => {
  test("ranks a file it names first; no text, empty or undefined, keeps the given order", () => {
    const files = [{ path: "src/a.ts" }, { path: "src/.env" }, { path: "src/env.ts" }];
    expect(matchingSourceFilesV1(files, "env").map((file) => file.path)).toEqual([
      "src/env.ts",
      "src/.env",
    ]);
    expect(matchingSourceFilesV1(files, "")).toEqual(files);
    expect(matchingSourceFilesV1(files, undefined)).toEqual(files);
  });
});

describe("a copied source_read line prefix", () => {
  const SOURCE = "export function App() {\n  return <main />;\n}\n";
  const target = { kind: "project" } as const;
  const basis = {
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: {
        acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
      },
      head: { sessionId: "s", walEpoch: "e", seq: 1, projectId: `npr2_b3:${"c".repeat(32)}` },
      derivationContextId: `dc1_b3:${"d".repeat(32)}`,
    },
  } as const;
  const context = {
    revision: 1 as const,
    transport: "mcp" as const,
    invocationId: `ati1_b3:${"e".repeat(32)}` as const,
    attachment: { revision: 1 as const, client: "pi" as const, key: "conversation" },
  };
  /** A surface whose host lowers the request with the real Patch and Source Edit preparation. */
  function surface() {
    const refused = (diagnostic: AuthoringDiagnosticV2): SourceTargetResultV1 => ({
      revision: 1,
      target,
      basis,
      status: "refused",
      draft: { generation: 1, dirty: false, invalidated: false },
      diagnostics: [diagnostic as GateDiagnostic],
    });
    return createSourceTargetToolSurfaceV1({
      host: {
        // The draft a refused edit was matched against.
        observe: async () => ({
          target,
          basis,
          draftBasis: basis,
          draft: { generation: 1, dirty: false, invalidated: false },
          files: [{ path: "src/app.tsx", source: SOURCE }],
          acceptedFiles: [],
        }),
        recover: async () => null,
        async mutate(_target, request) {
          const files = [
            {
              path: "src/app.tsx",
              source: SOURCE,
              contentHash: await sourceContentHash(new TextEncoder().encode(SOURCE)),
            },
          ];
          const body = (request as { request?: Record<string, unknown> }).request ?? {};
          if (typeof body.patch === "string") {
            const result = await preparePatchSourceDeltaV1(
              body.patch,
              files,
              AUTHORING_MATCH_INPUTS_V3,
            );
            if (!result.ok) return refused(result.failure.diagnostic);
          } else {
            const parsed = parseSourceEditRequestV1({ files: body.files });
            if (!parsed.ok) return refused(parsed.failure.diagnostic);
            const result = await prepareParsedSourceEditChangeV1(
              parsed.value,
              files,
              AUTHORING_MATCH_INPUTS_V3,
            );
            if (!result.ok) return refused(result.failure.diagnostic);
          }
          throw new Error("expected a refusal");
        },
      },
    });
  }
  const diagnostics = async (name: string, args: Record<string, unknown>) =>
    (
      (await surface().call(name, args, context)) as {
        structuredContent: { diagnostics: readonly Record<string, unknown>[] };
      }
    ).structuredContent.diagnostics;

  test("a Patch whose context carries the prefix refuses KST_READ_LINE_PREFIX_IN_EDIT naming it", async () => {
    const patch = [
      "*** Begin Patch",
      "*** Update File: src/app.tsx",
      "@@",
      " 1\texport function App() {",
      "-2\t  return <main />;",
      "+  return <main>hi</main>;",
      "*** End Patch",
    ].join("\n");
    expect(await diagnostics("apply_patch", { patch })).toEqual([
      expect.objectContaining({
        code: "KST_READ_LINE_PREFIX_IN_EDIT",
        fault: "user",
        file: "src/app.tsx",
        repair: {
          id: "strip-read-line-prefix",
          params: { path: "src/app.tsx", prefix: "1\t", hunk: 0 },
        },
      }),
    ]);
    // The same hunk without the prefix is an ordinary mismatch when its text is wrong.
    const wrong = patch.replace(" 1\texport function App() {", " export function Other() {");
    expect((await diagnostics("apply_patch", { patch: wrong }))[0]).toMatchObject({
      code: "KST_PATCH_HUNK_MATCH_FAILED",
    });
    // A prefix whose stripped text is still not in the file is an ordinary mismatch too.
    const stale = patch.replace("2\t  return <main />;", "2\t  return <aside />;");
    expect((await diagnostics("apply_patch", { patch: stale }))[0]).toMatchObject({
      code: "KST_PATCH_HUNK_MATCH_FAILED",
    });
    // A number padded with spaces before its tab is not the read's exact form and keeps its own
    // diagnostic, although its text without the prefixes is in the file.
    const tabbed = patch
      .replace(" 1\texport function App() {", "      1\texport function App() {")
      .replace("-2\t  return <main />;", "-     2\t  return <main />;");
    expect((await diagnostics("apply_patch", { patch: tabbed }))[0]).toMatchObject({
      code: "KST_PATCH_HUNK_MATCH_FAILED",
    });
  });

  test("a Source Edit whose oldText carries the prefix refuses KST_READ_LINE_PREFIX_IN_EDIT naming it", async () => {
    const files = [
      {
        kind: "replace",
        path: "src/app.tsx",
        replacements: [{ oldText: "2\t  return <main />;", newText: "  return <p />;" }],
      },
    ];
    expect(await diagnostics("source_edit", { files })).toEqual([
      expect.objectContaining({
        code: "KST_READ_LINE_PREFIX_IN_EDIT",
        repair: {
          id: "strip-read-line-prefix",
          params: { path: "src/app.tsx", prefix: "2\t", replacement: 0 },
        },
      }),
    ]);
  });
});
