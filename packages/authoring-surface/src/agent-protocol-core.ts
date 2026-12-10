import {
  READ_HISTORY_RESULT_SCHEMA_V1,
  UPDATE_HISTORY_RESULT_SCHEMA_V1,
  VIEW_REVISION_RESULT_SCHEMA_V1,
  RESTORE_REVISION_RESULT_SCHEMA_V1,
} from "./project-history-contract.schemas.js";
import { toolDescription, fieldText } from "./prompt-fragment.js";
import {
  CLEANUP_RESULT_SCHEMA_V1,
  DATA_AGGREGATE_RESULT_SCHEMA_V1,
  DATA_COUNT_RESULT_SCHEMA_V1,
  DATA_CREATE_RESULT_SCHEMA_V1,
  DATA_DISTINCT_RESULT_SCHEMA_V1,
  DATA_FIND_RESULT_SCHEMA_V1,
  DATA_SCHEMA_RESULT_SCHEMA_V1,
  EXPLAIN_DIAGNOSTIC_RESULT_SCHEMA_V1,
  GUIDANCE_RESULT_SCHEMA_V1,
  REPRINT_RESULT_SCHEMA_V1,
} from "./agent-protocol-core.schemas.js";
import {
  PROGRAM_READ_RESPONSE_SCHEMA_V1,
  PROGRAM_SUBMIT_RESPONSE_SCHEMA_V1,
} from "./program-contract.schemas.js";
import {
  ATTACHED_PROGRAM_INPUT_SCHEMA_V1,
  ATTACHED_PROGRAM_RESPONSE_SCHEMA_V1,
  ownAttachedProgramResultV1,
  parseAttachedProgramRequestV1,
  type AttachedProgramRequestV1,
} from "./attached-program-contract.js";
import { ASK_QUESTIONS_LIMITS_V1 } from "./ask-questions-contract.js";
import {
  APP_ACT_MAX_STEPS,
  APP_RELEASES_V1,
  APP_REQUEST_ENDINGS_V1,
  APP_ROUTE_MAX_CHARS,
  APP_SETTLE_PENDING_V1,
  APP_STEP_KEY_MAX_CHARS,
  APP_STEP_OPTION_MAX_CHARS,
  APP_STEP_TARGET_MAX_CHARS,
  APP_STEP_TEXT_MAX_CHARS,
  APP_TOOL_NAMES_V1,
  type AppStepKindV1,
} from "./app-tools-contract.js";
import { PAGE_TARGET_ROLES_V1 } from "@karst/atlas";
/** Protocol-neutral guidance, diagnostics, history, programs, reprint, application rows and confirmed database cleanup requests. */
import {
  fixProjectChangeDiagnostic,
  type GateDiagnostic,
} from "@karst/authoring/project-authoring-wire";
import { encodeOperationResult, decodeOperationResult } from "@karst/server-operation";
import {
  parseRevisionMetadataInputV1,
  REVISION_REF_PATTERN,
  type RevisionMetadataInputV1,
} from "@karst/authoring/project-history-metadata";

import {
  rememberProtocolHostMutationCompletion,
  type ProtocolHost,
} from "./final-protocol-host.js";
import {
  HISTORY_DELIVERY_WAIT_MAX_MS,
  HISTORY_SOURCE_MAX_BYTES,
  parseProjectHistoryRequestV1,
  type ProjectHistoryRequestV1,
} from "./project-history-contract.js";
import { assertMcpResultCorrespondenceV1 } from "./authoring-results-v2.js";
import { withoutDiagnosticGuideV1 } from "./diagnostic-guide.js";
import { PROGRAM_ID_MAX, PROGRAM_ID_PATTERN } from "./program-id.js";
import {
  PROGRAM_REVISION_ID_PATTERN_V1,
  ownProgramReadResultV1,
  ownProgramSubmitResultV1,
  parseProgramReadV1,
  parseProgramRestoreV1,
  parseProgramSaveV1,
  PROGRAM_SAVE_INPUT_SCHEMA_V1,
  type ProgramToolRequestV1,
} from "./program-contract.js";
import {
  ownReprintPathsV1,
  ownReprintResultV1,
  REPRINT_MAX_CHANGED_FILES_V1,
  type ReprintResultV1,
} from "./reprint-contract.js";
import {
  DEPENDENCY_CHANGE_RESULT_SCHEMA_V2,
  ownDependencyChangeResultV2,
  ownDependencyOperationV1,
  type DependencyChangeResultV2,
  type DependencyOperationV1,
} from "./dependency-change-contract.js";
import {
  DATA_CREATE_INPUT_SCHEMA_V1,
  DATA_READ_INPUT_SCHEMAS_V1,
  DATA_REMOVE_INPUT_SCHEMA_V1,
  DATA_READ_TOOLS_V1,
  DATA_SCHEMA_INPUT_SCHEMA_V1,
  DATA_UPDATE_INPUT_SCHEMA_V1,
  dataCreateUncertainResultV1,
  dataToolFenceRefusedResultV1,
  dataToolRefusedResultV1,
  ownDataCreateRequestV1,
  ownDataCreateResultV1,
  ownDataReadRequestV1,
  ownDataReadResultV1,
  ownDataRemoveRequestV1,
  ownDataSchemaRequestV1,
  ownDataSchemaResultV1,
  ownDataUpdateRequestV1,
  type DataCreateRequestV1,
  type DataCreateResultV1,
  type DataReadRequestV1,
  type DataReadResultV1,
  type DataReadToolV1,
  type DataRemoveRequestV1,
  type DataSchemaRequestV1,
  type DataToolRefusedResultV1,
  type DataUpdateRequestV1,
  type DataSchemaResultV1,
} from "./data-tools-contract.js";
import {
  isToolInvocationIdV1,
  ToolInvocationContextError,
  type CreatedRowsV1,
  type ToolInvocationContextV1,
} from "./tool-invocation-context-v1.js";
import {
  codedDiagnosticFrom,
  createProtocolToolSurfaceV1,
  serveRegisteredDiagnosticV1,
  ownDatabaseCleanupResultV1,
  type AdvertisedToolSpecV1,
  type DatabaseCleanupResultV1,
  type ProjectAuthoringResponseV1,
  type RequestArmsByToolV1,
  type ToolSurface,
} from "./final-authoring-surface.js";
import { type RegistryEntry } from "./explain.js";
import { unknownTopicDiagnostic, type WireDiagnostic } from "./diagnostics.js";
import type { GuidanceServing } from "./guidance-serving.js";
import {
  explainForPosture,
  isRegisteredDiagnosticUnservedCodeRoster,
  matchesRegisteredDiagnosticExplanation,
  matchesRegisteredDiagnosticMiss,
  preCapabilityProjection,
  guidanceTopicOutlineV1,
  registryRowStops,
  serveGuidance,
  servedTopicRoster,
  unservedRegisteredDiagnosticCodes,
  type ServingProjection,
} from "./serving.js";

export const CORE_AUTHORING_SURFACE_ID = "core" as const;
/** Active diagnostic projection evidence carried by the verified tool catalogue. */
export const EXPLAIN_DIAGNOSTIC_UNSERVED_CODES_META_KEY =
  "x-karst-unserved-diagnostic-codes-v1" as const;

/**
 * A session-owned extension of every conversation with a question host; never part of the terminal
 * core grant. The schema is flat: the registry refuses KST_QUESTION_REQUEST_INVALID a call with both or neither of
 * `programId` and `template`, and `props` beside `template`.
 */
export const AWAIT_PROGRAM_TOOL_SPEC = Object.freeze({
  name: "await_program",
  description: toolDescription("await_program"),
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["result"],
    properties: {
      programId: { type: "string" },
      template: { type: "string", enum: ["Form", "Wizard"] },
      result: { type: "string" },
      fills: { type: "object" },
      props: { type: "object" },
      placement: {
        anyOf: [
          { type: "string", enum: ["chat", "dialog", "workspace"] },
          {
            type: "object",
            additionalProperties: false,
            required: ["name"],
            properties: { name: { type: "string" } },
          },
        ],
      },
    },
  },
});

const ASK_QUESTION_TEXT = (maxLength: number) =>
  Object.freeze({ type: "string", minLength: 1, maxLength });

/**
 * A session-owned extension of every conversation with a question host, beside await_program. The
 * schema carries the limits ({@link ASK_QUESTIONS_LIMITS_V1}); what it cannot express (duplicates,
 * a second recommended option, a question nobody can answer) the registry refuses KST_QUESTION_REQUEST_INVALID.
 */
export const ASK_QUESTIONS_TOOL_SPEC = Object.freeze({
  name: "ask_questions",
  description: toolDescription("ask_questions"),
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["questions"],
    properties: {
      questions: {
        type: "array",
        minItems: 1,
        maxItems: ASK_QUESTIONS_LIMITS_V1.questions,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["question"],
          properties: {
            question: ASK_QUESTION_TEXT(ASK_QUESTIONS_LIMITS_V1.question),
            why: ASK_QUESTION_TEXT(ASK_QUESTIONS_LIMITS_V1.detail),
            options: {
              type: "array",
              minItems: 1,
              maxItems: ASK_QUESTIONS_LIMITS_V1.options,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["label"],
                properties: {
                  label: ASK_QUESTION_TEXT(ASK_QUESTIONS_LIMITS_V1.option),
                  description: ASK_QUESTION_TEXT(ASK_QUESTIONS_LIMITS_V1.detail),
                  recommended: { type: "boolean" },
                },
              },
            },
            allow_multiple: { type: "boolean" },
            allow_custom: { type: "boolean" },
          },
        },
      },
    },
  },
});

/**
 * A session-owned extension of Helm chats: reads the page context a
 * message of the attachment's conversation carried, rendered by the host from its validated snapshot.
 */
export const READ_PAGE_CONTEXT_TOOL_SPEC = Object.freeze({
  name: "read_page_context",
  description: toolDescription("read_page_context"),
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["snapshotId"],
    properties: { snapshotId: { type: "string" } },
  },
  outputSchema: {
    type: "object",
    required: ["outcome"],
    properties: {
      outcome: { type: "string", enum: ["ok", "refused"] },
      page: { type: "object" },
      diagnostics: { type: "array", items: { type: "object" } },
    },
  },
});

/**
 * What `app_observe` and `app_act` answer (`AppRequestResultV1`, `app-tools-contract.ts`): an
 * observation under `page` with how the request ended, or `refused` with one KST_APP_OBSERVATION_UNAVAILABLE diagnostic.
 */
const APP_RESULT_SCHEMA = Object.freeze({
  type: "object",
  required: ["outcome"],
  properties: {
    outcome: { type: "string", enum: ["ok", "refused"] },
    ended: { type: "string", enum: APP_REQUEST_ENDINGS_V1 },
    from: { type: "string" },
    release: { type: "string", enum: APP_RELEASES_V1.filter((release) => release !== "current") },
    visibility: { const: "hidden" },
    page: { type: "object" },
    settled: { const: false },
    pending: { type: "array", items: { type: "string", enum: APP_SETTLE_PENDING_V1 } },
    steps: { type: "array", items: { type: "object" } },
    stepRunning: { type: "integer", minimum: 0 },
    log: { type: "object" },
    diagnostics: { type: "array", items: { type: "object" } },
  },
});

/** Both app tools' `intent`. No `maxLength`: the dispatch cuts a longer one, never refuses it. */
const APP_INTENT = Object.freeze({
  type: "string",
  minLength: 1,
  description: fieldText("app-intent"),
});

/**
 * A session-owned extension of every conversation with a question host: an observation of the
 * running app in the browser tab that sent the turn's message, captured by that tab on request.
 * The dispatch checks the arguments with `ownAppRequestV1`; a malformed call refuses KST_APP_OBSERVATION_UNAVAILABLE
 * `arguments`.
 */
export const APP_OBSERVE_TOOL_SPEC = Object.freeze({
  name: APP_TOOL_NAMES_V1.observe,
  description: toolDescription("app_observe"),
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["intent"],
    properties: {
      intent: APP_INTENT,
      route: {
        type: "string",
        minLength: 1,
        maxLength: APP_ROUTE_MAX_CHARS,
        description: fieldText("app-route"),
      },
    },
  },
  outputSchema: APP_RESULT_SCHEMA,
});

/**
 * A step's target: `t`, or `name` with an optional `role`. The schema leaves all three optional;
 * `ownAppRequestV1` refuses both or neither of `t` and `name` (neither is a `press` to the focused
 * element) and `role` without `name`.
 */
const APP_STEP_TARGET = Object.freeze({
  t: { type: "integer", minimum: 0, description: fieldText("app-step-target") },
  name: {
    type: "string",
    minLength: 1,
    maxLength: APP_STEP_TARGET_MAX_CHARS,
    description: fieldText("app-step-name"),
  },
  role: { type: "string", enum: PAGE_TARGET_ROLES_V1, description: fieldText("app-step-role") },
});

/** One `AppStepV1` arm: its `kind` and its fields, all required, then its target's when `targeted`. */
function appStepArm(
  kind: AppStepKindV1,
  fields: Readonly<Record<string, object>> = {},
  targeted = true,
) {
  return Object.freeze({
    type: "object",
    additionalProperties: false,
    required: ["kind", ...Object.keys(fields)],
    properties: { kind: { const: kind }, ...fields, ...(targeted ? APP_STEP_TARGET : {}) },
  });
}

/**
 * A session-owned extension beside {@link APP_OBSERVE_TOOL_SPEC}: user actions the same tab
 * performs, answered with a new observation. The dispatch checks the arguments with
 * `ownAppRequestV1`; a malformed call refuses KST_APP_OBSERVATION_UNAVAILABLE `arguments`.
 */
export const APP_ACT_TOOL_SPEC = Object.freeze({
  name: APP_TOOL_NAMES_V1.act,
  description: toolDescription("app_act"),
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["intent", "steps"],
    properties: {
      intent: APP_INTENT,
      snapshotId: {
        type: "string",
        minLength: 1,
        maxLength: 128,
        description: fieldText("app-act-snapshot"),
      },
      steps: {
        type: "array",
        minItems: 1,
        maxItems: APP_ACT_MAX_STEPS,
        items: {
          oneOf: [
            appStepArm("click"),
            appStepArm("hover"),
            appStepArm("fill", { text: { type: "string", maxLength: APP_STEP_TEXT_MAX_CHARS } }),
            appStepArm("select", {
              option: { type: "string", maxLength: APP_STEP_OPTION_MAX_CHARS },
            }),
            appStepArm("check", { checked: { type: "boolean" } }),
            appStepArm("press", {
              key: {
                type: "string",
                minLength: 1,
                maxLength: APP_STEP_KEY_MAX_CHARS,
                description: fieldText("app-step-key"),
              },
            }),
            appStepArm("submit"),
            appStepArm(
              "navigate",
              {
                route: {
                  type: "string",
                  minLength: 1,
                  maxLength: APP_ROUTE_MAX_CHARS,
                  description: fieldText("app-route"),
                },
              },
              false,
            ),
            appStepArm("back", {}, false),
            appStepArm("forward", {}, false),
            appStepArm("scroll"),
          ],
        },
      },
    },
  },
  outputSchema: APP_RESULT_SCHEMA,
});

/**
 * A session-owned extension of Helm chats on the project target: the error text of a failed server
 * function or HTTP entry, which its caller never receives.
 */
export const READ_SERVER_FAILURES_TOOL_SPEC = Object.freeze({
  name: "read_server_failures",
  description: toolDescription("read_server_failures"),
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
  outputSchema: {
    type: "object",
    required: ["revision", "outcome", "failures"],
    properties: {
      revision: { const: 1 },
      outcome: { const: "ok" },
      failures: {
        type: "array",
        items: {
          type: "object",
          required: ["at", "entry", "text"],
          properties: {
            at: { type: "string" },
            entry: { type: "string" },
            invocationId: { type: "string" },
            text: { type: "string" },
          },
        },
      },
    },
  },
});

export const AWAIT_PROGRAM_PROPS_CODEC_META = "io.karst/await-program-props";
export const AWAIT_PROGRAM_RESULT_CODEC_META = "io.karst/await-program-result";
/** MCP's model-facing JSON cannot carry Date instances; exact codec bytes travel beside it. */
export function encodeAwaitProgramResult(value: unknown) {
  const encoded = encodeOperationResult(value);
  if (!encoded.ok) throw new TypeError("await_program result is not codec data");
  return {
    modelValue: JSON.parse(JSON.stringify(value)) as Record<string, unknown>,
    encoded: encoded.encoded,
  };
}
/** The codec bytes' value, which must project to `model`, the JSON a model reads beside them. */
function decodeCodecBeside(encoded: unknown, model: unknown): unknown {
  if (typeof encoded !== "string") throw new TypeError("await_program result has no codec bytes");
  const decoded = decodeOperationResult(encoded);
  if (!decoded.ok) throw new TypeError("await_program result codec is invalid");
  const projection = encodeOperationResult(JSON.parse(JSON.stringify(decoded.value)));
  const modelBytes = encodeOperationResult(model);
  if (!projection.ok || !modelBytes.ok || projection.encoded !== modelBytes.encoded)
    throw new TypeError("await_program result codec differs from its model projection");
  return decoded.value;
}
/** The codec carries the domain value; the `diagnosticGuide` beside it is the model's only. */
export function decodeAwaitProgramResult(result: {
  readonly _meta?: unknown;
  readonly structuredContent?: unknown;
}): unknown {
  return decodeCodecBeside(
    (result._meta as Record<string, unknown> | undefined)?.[AWAIT_PROGRAM_RESULT_CODEC_META],
    withoutDiagnosticGuideV1(result.structuredContent),
  );
}

/** Private props codec preserves Date values while public MCP arguments remain JSON. */
export function encodeAwaitProgramProps(props: unknown) {
  return encodeAwaitProgramResult(props);
}
export function decodeAwaitProgramProps(props: unknown, metadata: unknown): unknown {
  const encoded = (metadata as Record<string, unknown> | undefined)?.[
    AWAIT_PROGRAM_PROPS_CODEC_META
  ];
  if (encoded === undefined) return props;
  return decodeCodecBeside(encoded, props);
}

export const CORE_AUTHORING_TOOL_NAMES_V1 = Object.freeze([
  "attach_program",
  "cleanup_database",
  "data_aggregate",
  "data_count",
  "data_create",
  "data_distinct",
  "data_find",
  "data_remove",
  "data_schema",
  "data_update",
  "dependency_add",
  "dependency_remove",
  "dependency_update",
  "explain_diagnostic",
  "get_guidance",
  "read_history",
  "read_programs",
  "reprint",
  "restore_program",
  "restore_revision",
  "save_program",
  "update_history",
  "view_revision",
] as const);

const STRING = Object.freeze({ type: "string" });
const HISTORY_ID = Object.freeze({
  type: "string",
  minLength: 1,
  maxLength: 128,
  description: fieldText("history-ref"),
});
const HISTORY_OPERATION_ID = Object.freeze({
  type: "string",
  minLength: 1,
  maxLength: 256,
  description: fieldText("operation-id"),
});
const HISTORY_VERSION = Object.freeze({
  type: "integer",
  minimum: 0,
  description: fieldText("history-version"),
});
const HISTORY_POSITION = Object.freeze({ type: "integer", minimum: 0 });
const HISTORY_SELECTOR = Object.freeze({
  type: "object",
  properties: Object.freeze({
    acceptedRevisionId: Object.freeze({ type: "string", pattern: "^apr2_b3:[0-9a-f]{32}$" }),
    acceptedRecordId: Object.freeze({ type: "string", pattern: "^aprr3_b3:[0-9a-f]{32}$" }),
  }),
  required: Object.freeze(["acceptedRevisionId", "acceptedRecordId"]),
  additionalProperties: false,
});
/** A revision a history tool reads, views, restores or annotates: the full selector or a `{ref}`. */
const HISTORY_REVISION_SELECTOR = Object.freeze({
  oneOf: Object.freeze([
    HISTORY_SELECTOR,
    Object.freeze({
      type: "object",
      properties: Object.freeze({
        ref: Object.freeze({
          type: "string",
          pattern: REVISION_REF_PATTERN,
          description: fieldText("history-revision-ref"),
        }),
      }),
      required: Object.freeze(["ref"]),
      additionalProperties: false,
    }),
  ]),
});
const HISTORY_NULLABLE_TEXT = Object.freeze({ type: ["string", "null"] });
const HISTORY_METADATA = Object.freeze({
  type: "object",
  properties: Object.freeze({
    title: HISTORY_NULLABLE_TEXT,
    description: HISTORY_NULLABLE_TEXT,
    milestoneId: Object.freeze({ type: ["string", "null"] }),
  }),
  additionalProperties: false,
});
function historyArm(
  kind: string,
  properties: Record<string, unknown> = {},
  required: readonly string[] = [],
) {
  return Object.freeze({
    type: "object",
    properties: Object.freeze({ kind: Object.freeze({ const: kind }), ...properties }),
    required: Object.freeze(["kind", ...required]),
    additionalProperties: false,
  });
}
const HISTORY_READ_SCHEMA = Object.freeze({
  oneOf: Object.freeze([
    historyArm("revisions", {
      limit: Object.freeze({ type: "integer", minimum: 1, maximum: 100 }),
      cursor: Object.freeze({
        type: "object",
        properties: Object.freeze({
          observationVersion: HISTORY_VERSION,
          beforeSequence: HISTORY_POSITION,
        }),
        required: Object.freeze(["observationVersion", "beforeSequence"]),
        additionalProperties: false,
      }),
    }),
    historyArm("revision", { selector: HISTORY_REVISION_SELECTOR }, ["selector"]),
    historyArm(
      "source",
      {
        selector: HISTORY_REVISION_SELECTOR,
        path: Object.freeze({
          type: "string",
          minLength: 1,
          description: fieldText("history-path"),
        }),
        offset: HISTORY_POSITION,
        limit: Object.freeze({
          type: "integer",
          minimum: 1,
          maximum: HISTORY_SOURCE_MAX_BYTES,
          description: fieldText("history-byte-limit"),
        }),
      },
      ["selector", "path"],
    ),
    historyArm("milestones", {
      limit: Object.freeze({ type: "integer", minimum: 1, maximum: 100 }),
      cursor: STRING,
    }),
    historyArm("milestone", { milestoneId: HISTORY_ID }, ["milestoneId"]),
    historyArm(
      "milestone-members",
      {
        milestoneId: HISTORY_ID,
        limit: Object.freeze({ type: "integer", minimum: 1, maximum: 100 }),
        cursor: Object.freeze({
          type: "object",
          properties: Object.freeze({
            observationVersion: HISTORY_VERSION,
            afterSequence: HISTORY_POSITION,
          }),
          required: Object.freeze(["observationVersion", "afterSequence"]),
          additionalProperties: false,
        }),
      },
      ["milestoneId"],
    ),
    historyArm("status", {
      waitForDeliveryMs: Object.freeze({
        type: "integer",
        minimum: 0,
        maximum: HISTORY_DELIVERY_WAIT_MAX_MS,
        description: fieldText("history-delivery-wait"),
      }),
    }),
  ]),
});
const HISTORY_UPDATE_SCHEMA = Object.freeze({
  oneOf: Object.freeze([
    historyArm(
      "create-milestone",
      {
        title: Object.freeze({ type: "string", minLength: 1 }),
        description: HISTORY_NULLABLE_TEXT,
      },
      ["title"],
    ),
    historyArm(
      "edit-milestone",
      {
        milestoneId: HISTORY_ID,
        expectedVersion: HISTORY_VERSION,
        title: Object.freeze({ type: "string", minLength: 1 }),
        description: HISTORY_NULLABLE_TEXT,
      },
      ["milestoneId", "expectedVersion"],
    ),
    historyArm(
      "complete-milestone",
      { milestoneId: HISTORY_ID, expectedVersion: HISTORY_VERSION, target: HISTORY_SELECTOR },
      ["milestoneId", "expectedVersion"],
    ),
    historyArm("reopen-milestone", { milestoneId: HISTORY_ID, expectedVersion: HISTORY_VERSION }, [
      "milestoneId",
      "expectedVersion",
    ]),
    historyArm("delete-milestone", { milestoneId: HISTORY_ID, expectedVersion: HISTORY_VERSION }, [
      "milestoneId",
      "expectedVersion",
    ]),
    historyArm(
      "set-default-milestone",
      {
        milestoneId: Object.freeze({
          type: ["string", "null"],
          description: fieldText("history-open-milestone"),
        }),
      },
      ["milestoneId"],
    ),
    historyArm(
      "annotate-revision",
      {
        selector: HISTORY_REVISION_SELECTOR,
        expectedVersion: HISTORY_VERSION,
        metadata: HISTORY_METADATA,
      },
      ["selector", "expectedVersion", "metadata"],
    ),
  ]),
});
const HISTORY_VIEW_TARGET_SCHEMA = Object.freeze({
  oneOf: Object.freeze([
    historyArm("revision", { selector: HISTORY_REVISION_SELECTOR }, ["selector"]),
    historyArm("milestone", { milestoneId: HISTORY_ID }, ["milestoneId"]),
    historyArm("latest"),
  ]),
});
const HISTORY_RESTORE_TARGET_SCHEMA = Object.freeze({
  oneOf: Object.freeze([
    historyArm("revision", { selector: HISTORY_REVISION_SELECTOR }, ["selector"]),
    historyArm("milestone", { milestoneId: HISTORY_ID }, ["milestoneId"]),
    historyArm("view"),
  ]),
});
/** Answers to rename questions by question id. */
const HISTORY_RENAME_ANSWERS_SCHEMA = Object.freeze({
  type: "object",
  minProperties: 1,
  maxProperties: 256,
  additionalProperties: Object.freeze({
    anyOf: Object.freeze([
      Object.freeze({
        type: "object",
        properties: Object.freeze({
          action: Object.freeze({ const: "rename" }),
          to: Object.freeze({ type: "string", minLength: 1 }),
        }),
        required: Object.freeze(["action", "to"]),
        additionalProperties: false,
      }),
      Object.freeze({
        type: "object",
        properties: Object.freeze({ action: Object.freeze({ const: "unrelated" }) }),
        required: Object.freeze(["action"]),
        additionalProperties: false,
      }),
    ]),
  }),
});
const HISTORY_RESTORE_CONFIRMATION_SCHEMA = Object.freeze({
  type: "object",
  properties: Object.freeze({
    assessmentId: Object.freeze({ type: "string", pattern: "^aa2_b3:[0-9a-f]{32}$" }),
    reasons: Object.freeze({
      type: "array",
      maxItems: 40,
      items: Object.freeze({ type: "string", minLength: 1, maxLength: 512 }),
    }),
    renames: HISTORY_RENAME_ANSWERS_SCHEMA,
  }),
  required: Object.freeze(["assessmentId", "reasons"]),
  additionalProperties: false,
});
const PROGRAM_ID = Object.freeze({
  type: "string",
  pattern: PROGRAM_ID_PATTERN,
  maxLength: PROGRAM_ID_MAX,
});
const PROGRAM_REVISION_ID = Object.freeze({
  type: "string",
  pattern: PROGRAM_REVISION_ID_PATTERN_V1,
});
const PROGRAM_EXPECTED_HEAD = Object.freeze({
  ...PROGRAM_REVISION_ID,
  description: fieldText("restore-program-head"),
});
const PROGRAM_READ_SCHEMA = Object.freeze({
  oneOf: Object.freeze([
    historyArm("list"),
    historyArm("program", { programId: PROGRAM_ID }, ["programId"]),
    historyArm("history", { programId: PROGRAM_ID }, ["programId"]),
    historyArm(
      "source",
      {
        programId: PROGRAM_ID,
        revisionId: Object.freeze({
          ...PROGRAM_REVISION_ID,
          description: fieldText("programs-revision"),
        }),
      },
      ["programId"],
    ),
  ]),
});
export const CORE_REQUEST_ARMS_V1 = Object.freeze({
  attach_program: Object.freeze([ATTACHED_PROGRAM_INPUT_SCHEMA_V1]),
  cleanup_database: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({ cleanupId: STRING }),
      required: Object.freeze(["cleanupId"]),
      additionalProperties: false,
    }),
  ]),
  data_aggregate: Object.freeze([DATA_READ_INPUT_SCHEMAS_V1.data_aggregate]),
  data_count: Object.freeze([DATA_READ_INPUT_SCHEMAS_V1.data_count]),
  data_create: Object.freeze([DATA_CREATE_INPUT_SCHEMA_V1]),
  data_distinct: Object.freeze([DATA_READ_INPUT_SCHEMAS_V1.data_distinct]),
  data_find: Object.freeze([DATA_READ_INPUT_SCHEMAS_V1.data_find]),
  data_remove: Object.freeze([DATA_REMOVE_INPUT_SCHEMA_V1]),
  data_schema: Object.freeze([DATA_SCHEMA_INPUT_SCHEMA_V1]),
  data_update: Object.freeze([DATA_UPDATE_INPUT_SCHEMA_V1]),
  dependency_add: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({
        name: Object.freeze({ type: "string", description: fieldText("dependency-name") }),
        range: Object.freeze({
          type: "string",
          description: fieldText("dependency-range"),
        }),
        dev: Object.freeze({ type: "boolean", description: fieldText("dependency-dev") }),
      }),
      required: Object.freeze(["name"]),
      additionalProperties: false,
    }),
  ]),
  dependency_remove: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({
        name: Object.freeze({ type: "string", description: fieldText("dependency-declared-name") }),
      }),
      required: Object.freeze(["name"]),
      additionalProperties: false,
    }),
  ]),
  dependency_update: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({
        name: Object.freeze({
          type: "string",
          description: fieldText("dependency-update-name"),
        }),
        range: Object.freeze({ type: "string", description: fieldText("dependency-update-range") }),
      }),
      additionalProperties: false,
    }),
  ]),
  explain_diagnostic: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({ code: STRING }),
      required: Object.freeze(["code"]),
      additionalProperties: false,
    }),
  ]),
  get_guidance: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({ topic: STRING, section: STRING }),
      required: Object.freeze(["topic"]),
      additionalProperties: false,
    }),
  ]),
  read_history: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({ query: HISTORY_READ_SCHEMA }),
      required: Object.freeze(["query"]),
      additionalProperties: false,
    }),
  ]),
  read_programs: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({ query: PROGRAM_READ_SCHEMA }),
      required: Object.freeze(["query"]),
      additionalProperties: false,
    }),
  ]),
  reprint: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({
        metadata: HISTORY_METADATA,
        paths: Object.freeze({
          type: "array",
          minItems: 1,
          maxItems: REPRINT_MAX_CHANGED_FILES_V1,
          items: Object.freeze({ type: "string", minLength: 1, maxLength: 512 }),
        }),
      }),
      additionalProperties: false,
    }),
  ]),
  restore_program: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({
        programId: PROGRAM_ID,
        revisionId: PROGRAM_REVISION_ID,
        expectedHead: PROGRAM_EXPECTED_HEAD,
      }),
      required: Object.freeze(["programId", "revisionId", "expectedHead"]),
      additionalProperties: false,
    }),
  ]),
  restore_revision: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({
        operationId: HISTORY_OPERATION_ID,
        target: HISTORY_RESTORE_TARGET_SCHEMA,
        metadata: HISTORY_METADATA,
        confirmation: HISTORY_RESTORE_CONFIRMATION_SCHEMA,
      }),
      required: Object.freeze(["operationId", "target"]),
      additionalProperties: false,
    }),
  ]),
  save_program: Object.freeze([PROGRAM_SAVE_INPUT_SCHEMA_V1]),
  update_history: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({
        operationId: HISTORY_OPERATION_ID,
        operation: HISTORY_UPDATE_SCHEMA,
      }),
      required: Object.freeze(["operationId", "operation"]),
      additionalProperties: false,
    }),
  ]),
  view_revision: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({
        operationId: HISTORY_OPERATION_ID,
        target: HISTORY_VIEW_TARGET_SCHEMA,
      }),
      required: Object.freeze(["operationId", "target"]),
      additionalProperties: false,
    }),
  ]),
} satisfies RequestArmsByToolV1);

export interface ExplainDiagnosticMcpResultV1 {
  readonly content: readonly [{ readonly type: "text"; readonly text: string }];
}

export type DiagnosticAgentActionV1 = "continue-authoring" | "stop-for-review";
export type AgentDiagnosticExplanationV1 = RegistryEntry & {
  readonly agentAction: DiagnosticAgentActionV1;
};
/** A miss (an unknown or unserved code) refuses KST_GUIDANCE_TOPIC_NOT_FOUND; only a registry row is served. */
export type ExplainDiagnosticResponseV1 = ProjectAuthoringResponseV1<AgentDiagnosticExplanationV1>;

/** A `system` row stops for review unless it is marked `retry` or `notice`; a `user` row continues. */
function diagnosticAgentAction(
  row: Pick<RegistryEntry, "fault" | "retry" | "notice">,
): DiagnosticAgentActionV1 {
  return registryRowStops(row) ? "stop-for-review" : "continue-authoring";
}

function forAgentEntry(value: RegistryEntry): AgentDiagnosticExplanationV1 {
  return Object.freeze({ agentAction: diagnosticAgentAction(value), ...value });
}

/**
 * A guidance or explain miss as the tool answers it: refused, with KST_GUIDANCE_TOPIC_NOT_FOUND and its repair's
 * `{topic, available, taughtBy?}`, so an activity count reads it as refused, not served.
 */
function missRefused(diagnostic: WireDiagnostic): ProjectAuthoringResponseV1<never> {
  return Object.freeze({
    revision: 1,
    outcome: "refused",
    diagnostics: Object.freeze([
      serveRegisteredDiagnosticV1({ ...diagnostic, fault: "user" }),
    ] as const),
  });
}

export function ownExplainDiagnosticUnservedCodesV1(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.some((code) => typeof code !== "string") ||
    !isRegisteredDiagnosticUnservedCodeRoster(value as readonly string[])
  ) {
    throw new TypeError("explain_diagnostic active unserved-code roster is invalid");
  }
  return Object.freeze([...value] as string[]);
}

function exactRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  at: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  if (
    Reflect.ownKeys(record).some((key) => typeof key !== "string" || !allowed.has(key)) ||
    required.some((key) => !Object.hasOwn(record, key))
  ) {
    throw new TypeError(`${at} has invalid fields`);
  }
  return record;
}

function text(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${at} must be nonempty text`);
  return value;
}

function nullableText(value: unknown, at: string): string | null {
  if (value === null) return null;
  return text(value, at);
}

function ownTrue(value: unknown, field: "retry" | "notice"): true {
  if (value !== true) throw new TypeError(`explain_diagnostic registry row.${field} must be true`);
  return value;
}

function ownRegistryEntry(value: unknown, requestedCode: string): AgentDiagnosticExplanationV1 {
  const row = exactRecord(
    value,
    ["code", "meaning", "fault", "repairId", "agentAction", "requires"],
    ["topic", "fix", "retry", "notice"],
    "explain_diagnostic registry row",
  );
  if (row.fault !== "user" && row.fault !== "system") {
    throw new TypeError("explain_diagnostic registry row.fault is invalid");
  }
  const repairId =
    row.repairId === null ? null : text(row.repairId, "explain_diagnostic registry row.repairId");
  const owned = Object.freeze({
    code: text(row.code, "explain_diagnostic registry row.code"),
    meaning: text(row.meaning, "explain_diagnostic registry row.meaning"),
    fault: row.fault,
    repairId,
    ...(Object.hasOwn(row, "topic")
      ? { topic: nullableText(row.topic, "explain_diagnostic registry row.topic") }
      : {}),
    ...(Object.hasOwn(row, "fix")
      ? { fix: text(row.fix, "explain_diagnostic registry row.fix") }
      : {}),
    ...(Object.hasOwn(row, "retry") ? { retry: ownTrue(row.retry, "retry") } : {}),
    ...(Object.hasOwn(row, "notice") ? { notice: ownTrue(row.notice, "notice") } : {}),
    requires: nullableText(row.requires, "explain_diagnostic registry row.requires"),
  });
  if (!matchesRegisteredDiagnosticExplanation(requestedCode, owned)) {
    throw new TypeError(
      "explain_diagnostic registry row does not match the authoritative registry",
    );
  }
  if (row.agentAction !== diagnosticAgentAction(owned)) {
    throw new TypeError(
      "explain_diagnostic registry row.agentAction does not match its fault, retry and notice",
    );
  }
  return forAgentEntry(owned);
}

/**
 * A refused `explain_diagnostic` carrying KST_GUIDANCE_TOPIC_NOT_FOUND must be the miss the active projection gives
 * the requested code: its repair names that code and offers no roster, so a served row
 * cannot be forged into a miss.
 */
function assertExplainMiss(
  diagnostic: GateDiagnostic,
  requestedCode: string,
  unservedCodes: readonly string[],
): void {
  const params = diagnostic.repair?.params;
  if (diagnostic.repair?.id !== "choose-available-topic" || params === undefined) {
    throw new TypeError("explain_diagnostic miss repair is invalid");
  }
  const row = exactRecord(
    params,
    ["topic", "available"],
    [],
    "explain_diagnostic miss repair.params",
  );
  if (
    row.topic !== requestedCode ||
    !Array.isArray(row.available) ||
    row.available.some((entry) => typeof entry !== "string") ||
    !matchesRegisteredDiagnosticMiss(
      requestedCode,
      row.available as readonly string[],
      unservedCodes,
    )
  ) {
    throw new TypeError("explain_diagnostic miss does not match the requested code");
  }
  const expected = unknownTopicDiagnostic(requestedCode, row.available as readonly string[]);
  if (diagnostic.message !== expected.message) {
    throw new TypeError("explain_diagnostic miss does not match the authoritative diagnostic");
  }
}

/** Decode the exact one-text-block MCP result for `explain_diagnostic`. */
export function decodeExplainDiagnosticMcpResultV1(
  requestedCodeValue: unknown,
  value: unknown,
  unservedCodesValue: unknown,
): ExplainDiagnosticResponseV1 {
  const requestedCode = text(requestedCodeValue, "explain_diagnostic request.code");
  const unservedCodes = ownExplainDiagnosticUnservedCodesV1(unservedCodesValue);
  const wrapper = exactRecord(
    value,
    ["content"],
    ["structuredContent"],
    "explain_diagnostic MCP result",
  );
  if (
    !Array.isArray(wrapper.content) ||
    wrapper.content.length !== 1 ||
    Reflect.ownKeys(wrapper.content).some((key) => key !== "0" && key !== "length")
  ) {
    throw new TypeError("explain_diagnostic MCP result.content must contain exactly one block");
  }
  const block = exactRecord(
    wrapper.content[0],
    ["type", "text"],
    [],
    "explain_diagnostic MCP result.content[0]",
  );
  if (block.type !== "text" || typeof block.text !== "string") {
    throw new TypeError("explain_diagnostic MCP result.content[0] must be a text block");
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(block.text);
  } catch (error) {
    throw new TypeError("explain_diagnostic MCP result text must be JSON", { cause: error });
  }
  if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) {
    throw new TypeError("explain_diagnostic response must be an object");
  }
  assertMcpResultCorrespondenceV1(wrapper, decoded);
  const outcome = (decoded as Record<string, unknown>).outcome;
  if (outcome === "served") {
    const response = exactRecord(
      decoded,
      ["revision", "outcome", "value"],
      [],
      "explain_diagnostic response",
    );
    if (response.revision !== 1)
      throw new TypeError("explain_diagnostic response.revision must be 1");
    if (unservedCodes.includes(requestedCode)) {
      throw new TypeError("explain_diagnostic served a row withheld by the active projection");
    }
    return Object.freeze({
      revision: 1,
      outcome: "served",
      value: ownRegistryEntry(response.value, requestedCode),
    });
  }
  if (outcome === "refused") {
    const response = exactRecord(
      decoded,
      ["revision", "outcome", "diagnostics"],
      [],
      "explain_diagnostic response",
    );
    if (
      response.revision !== 1 ||
      !Array.isArray(response.diagnostics) ||
      response.diagnostics.length === 0
    ) {
      throw new TypeError("explain_diagnostic refused response is invalid");
    }
    const owned = response.diagnostics.map(serveRegisteredDiagnosticV1);
    for (const diagnostic of owned) {
      if (diagnostic.code === "KST_GUIDANCE_TOPIC_NOT_FOUND")
        assertExplainMiss(diagnostic, requestedCode, unservedCodes);
    }
    const first = owned[0]!;
    return Object.freeze({
      revision: 1,
      outcome: "refused",
      diagnostics: Object.freeze([first, ...owned.slice(1)] as const),
    });
  }
  throw new TypeError("explain_diagnostic response.outcome is invalid");
}

async function dependencyChange(
  host: ProtocolHost,
  kind: DependencyOperationV1["kind"],
  args: Record<string, unknown>,
): Promise<DependencyChangeResultV2 | ProjectAuthoringResponseV1<never>> {
  const tool = `dependency_${kind}`;
  let operation: DependencyOperationV1;
  try {
    operation = ownDependencyOperationV1(kind, args);
  } catch (error) {
    return malformedRequest(tool, error);
  }
  if (host.dependencyChange === undefined) {
    // Advertised, but the session runs no transaction yet (it is not ready, or not a folder project).
    return Object.freeze({
      revision: 1,
      outcome: "refused",
      diagnostics: Object.freeze([
        serveRegisteredDiagnosticV1(
          Object.freeze({
            code: "KST_DEPENDENCY_REQUEST_INVALID",
            fault: "user" as const,
            message: `${tool} refused (unavailable): this project session runs no dependency transaction`,
            repair: Object.freeze({
              id: "fix-dependency-request",
              params: Object.freeze({
                operation: kind,
                package: operation.name ?? "",
                reason: "unavailable",
              }),
            }),
          }),
        ),
      ] as const),
    });
  }
  try {
    return ownDependencyChangeResultV2(await host.dependencyChange(operation));
  } catch (error) {
    return malformedRequest(tool, error);
  }
}

/**
 * The data tools. This layer owns JSON shape only; the host's answer is owned against the request.
 * A coded throw from a read is a refusal with its diagnostic. From data_create, a coded user-fault
 * throw is a refusal with nothing written, and any other throw or a malformed answer leaves the
 * commit unproved (KST_DATA_CREATE_OUTCOME_UNKNOWN). An absent port refuses KST_DATA_TOOL_APP_UNAVAILABLE `no-application`.
 */
async function dataRead(
  host: ProtocolHost,
  tool: DataReadToolV1,
  args: Record<string, unknown>,
): Promise<DataReadResultV1 | ProjectAuthoringResponseV1<never>> {
  let request: DataReadRequestV1;
  try {
    request = ownDataReadRequestV1(tool, args);
  } catch (error) {
    return malformedRequest(tool, error);
  }
  if (host.dataRead === undefined) return dataToolFenceRefusedResultV1("no-application");
  try {
    return ownDataReadResultV1(request, await host.dataRead(request));
  } catch (error) {
    return dataToolRefusedResultV1(error, tool);
  }
}

async function dataSchema(
  host: ProtocolHost,
  args: Record<string, unknown>,
): Promise<DataSchemaResultV1 | ProjectAuthoringResponseV1<never>> {
  let request: DataSchemaRequestV1;
  try {
    request = ownDataSchemaRequestV1(args);
  } catch (error) {
    return malformedRequest("data_schema", error);
  }
  if (host.dataSchema === undefined) return dataToolFenceRefusedResultV1("no-application");
  try {
    return ownDataSchemaResultV1(request, await host.dataSchema(request));
  } catch (error) {
    return dataToolRefusedResultV1(error, "data_schema");
  }
}

async function dataCreate(
  host: ProtocolHost,
  args: Record<string, unknown>,
  recordedIds: readonly string[] | undefined,
): Promise<DataCreateResultV1 | ProjectAuthoringResponseV1<never>> {
  let request: DataCreateRequestV1;
  try {
    request = ownDataCreateRequestV1(args);
  } catch (error) {
    return malformedRequest("data_create", error);
  }
  if (host.dataCreate === undefined) return dataToolFenceRefusedResultV1("no-application");
  let answer: unknown;
  try {
    answer = await host.dataCreate(request, recordedIds);
  } catch (error) {
    const diagnostic = codedDiagnosticFrom(error, "data_create");
    return diagnostic.fault === "user"
      ? dataToolRefusedResultV1(error, "data_create")
      : dataCreateUncertainResultV1(request.collection, diagnostic.message);
  }
  try {
    return ownDataCreateResultV1(request, answer);
  } catch (error) {
    return dataCreateUncertainResultV1(
      request.collection,
      error instanceof Error ? error.message : String(error),
    );
  }
}

/**
 * data_remove: the host pins the rows `where` selects and holds them for a person's confirmation, on
 * the database cleanup hold, or deletes them at once when the calling chat created them all
 * (`createdRows`). This layer owns JSON shape and the hold's result.
 */
async function dataRemove(
  host: ProtocolHost,
  args: Record<string, unknown>,
  createdRows: CreatedRowsV1 | undefined,
): Promise<DatabaseCleanupResultV1 | DataToolRefusedResultV1 | ProjectAuthoringResponseV1<never>> {
  let request: DataRemoveRequestV1;
  try {
    request = ownDataRemoveRequestV1(args);
  } catch (error) {
    return malformedRequest("data_remove", error);
  }
  if (host.dataRemove === undefined) return dataToolFenceRefusedResultV1("no-application");
  return ownDatabaseCleanupResultV1(await host.dataRemove(request, createdRows));
}

/**
 * data_update: the host pins the rows `where` selects and holds their change to `data` for a
 * person's confirmation, on the database cleanup hold, as data_remove does. This layer owns JSON
 * shape and the hold's result.
 */
async function dataUpdate(
  host: ProtocolHost,
  args: Record<string, unknown>,
  createdRows: CreatedRowsV1 | undefined,
): Promise<DatabaseCleanupResultV1 | DataToolRefusedResultV1 | ProjectAuthoringResponseV1<never>> {
  let request: DataUpdateRequestV1;
  try {
    request = ownDataUpdateRequestV1(args);
  } catch (error) {
    return malformedRequest("data_update", error);
  }
  if (host.dataUpdate === undefined) return dataToolFenceRefusedResultV1("no-application");
  return ownDatabaseCleanupResultV1(await host.dataUpdate(request, createdRows));
}

function malformedRequest(at: string, error: unknown): ProjectAuthoringResponseV1<never> {
  const reason = error instanceof Error ? error.message : String(error);
  return Object.freeze({
    revision: 1,
    outcome: "refused",
    diagnostics: Object.freeze([
      serveRegisteredDiagnosticV1(fixProjectChangeDiagnostic({ reason, path: at })),
    ] as const),
  });
}

export function coreAuthoringToolSpecsV1(
  serving?: ServingProjection,
): readonly AdvertisedToolSpecV1[] {
  const diagnosticProjection = serving ?? preCapabilityProjection();
  const roster = (serving === undefined ? [] : servedTopicRoster(serving))
    .map((entry) =>
      entry.purpose === undefined ? entry.topic : `${entry.topic} — ${entry.purpose}`,
    )
    .join(" · ");
  return Object.freeze([
    Object.freeze({
      name: "attach_program",
      description: toolDescription("attach_program"),
      inputSchema: CORE_REQUEST_ARMS_V1.attach_program[0]!,
      outputSchema: ATTACHED_PROGRAM_RESPONSE_SCHEMA_V1,
    }),
    Object.freeze({
      name: "cleanup_database",
      description: toolDescription("cleanup_database"),
      inputSchema: CORE_REQUEST_ARMS_V1.cleanup_database[0]!,
      outputSchema: CLEANUP_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "data_aggregate",
      description: toolDescription("data_aggregate"),
      inputSchema: CORE_REQUEST_ARMS_V1.data_aggregate[0]!,
      outputSchema: DATA_AGGREGATE_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "data_count",
      description: toolDescription("data_count"),
      inputSchema: CORE_REQUEST_ARMS_V1.data_count[0]!,
      outputSchema: DATA_COUNT_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "data_create",
      description: toolDescription("data_create"),
      inputSchema: CORE_REQUEST_ARMS_V1.data_create[0]!,
      outputSchema: DATA_CREATE_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "data_distinct",
      description: toolDescription("data_distinct"),
      inputSchema: CORE_REQUEST_ARMS_V1.data_distinct[0]!,
      outputSchema: DATA_DISTINCT_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "data_find",
      description: toolDescription("data_find"),
      inputSchema: CORE_REQUEST_ARMS_V1.data_find[0]!,
      outputSchema: DATA_FIND_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "data_remove",
      description: toolDescription("data_remove"),
      inputSchema: CORE_REQUEST_ARMS_V1.data_remove[0]!,
      outputSchema: CLEANUP_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "data_schema",
      description: toolDescription("data_schema"),
      inputSchema: CORE_REQUEST_ARMS_V1.data_schema[0]!,
      outputSchema: DATA_SCHEMA_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "data_update",
      description: toolDescription("data_update"),
      inputSchema: CORE_REQUEST_ARMS_V1.data_update[0]!,
      outputSchema: CLEANUP_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "dependency_add",
      description: toolDescription("dependency_add"),
      inputSchema: CORE_REQUEST_ARMS_V1.dependency_add[0]!,
      outputSchema: DEPENDENCY_CHANGE_RESULT_SCHEMA_V2,
    }),
    Object.freeze({
      name: "dependency_remove",
      description: toolDescription("dependency_remove"),
      inputSchema: CORE_REQUEST_ARMS_V1.dependency_remove[0]!,
      outputSchema: DEPENDENCY_CHANGE_RESULT_SCHEMA_V2,
    }),
    Object.freeze({
      name: "dependency_update",
      description: toolDescription("dependency_update"),
      inputSchema: CORE_REQUEST_ARMS_V1.dependency_update[0]!,
      outputSchema: DEPENDENCY_CHANGE_RESULT_SCHEMA_V2,
    }),
    Object.freeze({
      name: "explain_diagnostic",
      description: toolDescription("explain_diagnostic"),
      inputSchema: CORE_REQUEST_ARMS_V1.explain_diagnostic[0]!,
      outputSchema: EXPLAIN_DIAGNOSTIC_RESULT_SCHEMA_V1,
      privateBridgeMetadata: Object.freeze({
        [EXPLAIN_DIAGNOSTIC_UNSERVED_CODES_META_KEY]: Object.freeze([
          ...unservedRegisteredDiagnosticCodes(diagnosticProjection),
        ]),
      }),
    }),
    Object.freeze({
      name: "get_guidance",
      description: toolDescription("get_guidance", {
        flags: { topics: roster.length > 0 },
        values: { topics: roster },
      }),
      inputSchema: CORE_REQUEST_ARMS_V1.get_guidance[0]!,
      outputSchema: GUIDANCE_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "read_history",
      description: toolDescription("read_history"),
      inputSchema: CORE_REQUEST_ARMS_V1.read_history[0]!,
      outputSchema: READ_HISTORY_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "read_programs",
      description: toolDescription("read_programs"),
      inputSchema: CORE_REQUEST_ARMS_V1.read_programs[0]!,
      outputSchema: PROGRAM_READ_RESPONSE_SCHEMA_V1,
    }),
    Object.freeze({
      name: "reprint",
      description: toolDescription("reprint"),
      inputSchema: CORE_REQUEST_ARMS_V1.reprint[0]!,
      outputSchema: REPRINT_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "restore_program",
      description: toolDescription("restore_program"),
      inputSchema: CORE_REQUEST_ARMS_V1.restore_program[0]!,
      outputSchema: PROGRAM_SUBMIT_RESPONSE_SCHEMA_V1,
    }),
    Object.freeze({
      name: "restore_revision",
      description: toolDescription("restore_revision"),
      inputSchema: CORE_REQUEST_ARMS_V1.restore_revision[0]!,
      outputSchema: RESTORE_REVISION_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "save_program",
      description: toolDescription("save_program"),
      inputSchema: CORE_REQUEST_ARMS_V1.save_program[0]!,
      outputSchema: PROGRAM_SUBMIT_RESPONSE_SCHEMA_V1,
    }),
    Object.freeze({
      name: "update_history",
      description: toolDescription("update_history"),
      inputSchema: CORE_REQUEST_ARMS_V1.update_history[0]!,
      outputSchema: UPDATE_HISTORY_RESULT_SCHEMA_V1,
    }),
    Object.freeze({
      name: "view_revision",
      description: toolDescription("view_revision"),
      inputSchema: CORE_REQUEST_ARMS_V1.view_revision[0]!,
      outputSchema: VIEW_REVISION_RESULT_SCHEMA_V1,
    }),
  ]);
}

async function served<T>(
  at: string,
  operation: () => T | Promise<T>,
): Promise<ProjectAuthoringResponseV1<T>> {
  try {
    return Object.freeze({
      revision: 1 as const,
      outcome: "served" as const,
      value: await operation(),
    });
  } catch (error) {
    return Object.freeze({
      revision: 1,
      outcome: "refused",
      diagnostics: Object.freeze([codedDiagnosticFrom(error, at)] as const),
    });
  }
}

function reprintCompletion(result: ReprintResultV1) {
  if (result.kind === "accepted") {
    return result.sourceSynchronization.kind === "held" || result.application.kind === "held"
      ? ("held-application" as const)
      : ("accepted-delivery-required" as const);
  }
  return result.kind === "reconciling"
    ? ("reconciling-or-unknown" as const)
    : ("no-accepted-mutation" as const);
}

async function reprint(
  host: ProtocolHost,
  args: Record<string, unknown>,
  context: ToolInvocationContextV1,
): Promise<ProjectAuthoringResponseV1<ReprintResultV1>> {
  if (
    !context ||
    context.revision !== 1 ||
    !isToolInvocationIdV1(context.invocationId) ||
    (context.transport !== "mcp" && context.transport !== "program-direct")
  ) {
    return Object.freeze({
      revision: 1,
      outcome: "refused",
      diagnostics: Object.freeze([
        serveRegisteredDiagnosticV1(
          codedDiagnosticFrom(
            new ToolInvocationContextError(
              context === undefined ? "missing" : "malformed",
              "program-direct",
              "reprint requires private invocation identity",
            ),
            "reprint",
          ),
        ),
      ] as const),
    });
  }
  let paths: readonly [string, ...string[]] | undefined;
  let metadata: RevisionMetadataInputV1 | undefined;
  try {
    const row = exactRecord(args, [], ["paths", "metadata"], "reprint request");
    paths = row.paths === undefined ? undefined : ownReprintPathsV1(row.paths);
    metadata = row.metadata === undefined ? undefined : parseRevisionMetadataInputV1(row.metadata);
  } catch (error) {
    return malformedRequest("reprint", error);
  }
  if (host.reprint === undefined) {
    return malformedRequest("reprint", new Error("reprint requires a running project host"));
  }
  let result: ReprintResultV1;
  try {
    result = ownReprintResultV1(
      await host.reprint(
        Object.freeze({
          invocationId: context.invocationId,
          // The parsed request, as validated: a trimmed title, not the padding around it.
          requestBytes: new TextEncoder().encode(
            JSON.stringify({
              ...(paths === undefined ? {} : { paths }),
              ...(metadata === undefined ? {} : { metadata }),
            }),
          ),
          ...(paths === undefined ? {} : { paths }),
          ...(metadata === undefined ? {} : { metadata }),
          ...(context.attachment === undefined ? {} : { attachment: context.attachment }),
        }),
      ),
    );
  } catch (error) {
    // An unowned host failure may already have accepted; say so rather than guess.
    const response = Object.freeze({
      revision: 1 as const,
      outcome: "refused" as const,
      diagnostics: Object.freeze([
        serveRegisteredDiagnosticV1(codedDiagnosticFrom(error, "reprint")),
      ] as const),
    });
    rememberProtocolHostMutationCompletion(response, "reconciling-or-unknown");
    return response;
  }
  const response = Object.freeze({
    revision: 1 as const,
    outcome: "served" as const,
    value: result,
  });
  rememberProtocolHostMutationCompletion(response, reprintCompletion(result));
  return response;
}

/** A history tool's own refusal, in the history result's revision. */
function historyMalformed(kind: string, error: unknown) {
  return Object.freeze({ ...malformedRequest(kind, error), revision: 2 as const });
}

async function history(
  host: ProtocolHost,
  kind: ProjectHistoryRequestV1["kind"],
  args: Record<string, unknown>,
): Promise<unknown> {
  let request: ProjectHistoryRequestV1;
  try {
    if (Object.hasOwn(args, "kind"))
      throw new TypeError("history tool kind is selected by its tool name");
    request = parseProjectHistoryRequestV1({ kind, ...args });
  } catch (error) {
    return {
      revision: 2,
      outcome: "refused",
      diagnostics: [
        serveRegisteredDiagnosticV1({
          code: "KST_HISTORY_REQUEST_INVALID",
          fault: "user",
          message: error instanceof Error ? error.message : String(error),
          repair: { id: "fix-history-request", params: { reason: "request-shape" } },
        }),
      ],
    };
  }
  // Rows that do not fit a restore target change only by a person's choice.
  if (request.kind === "restore_revision" && request.confirmation?.choices !== undefined) {
    return {
      revision: 2,
      outcome: "refused",
      diagnostics: [
        serveRegisteredDiagnosticV1({
          code: "KST_HISTORY_REQUEST_INVALID",
          fault: "user",
          message:
            "Only the person can choose what happens to rows that do not fit the restored revision. " +
            "Show them the misfits; they answer in Studio or with karst restore --confirm-choices.",
          repair: {
            id: "fix-history-request",
            params: { reason: "unsupported-operation", field: "confirmation.choices" },
          },
        }),
      ],
    };
  }
  if (host.history === undefined) {
    return historyMalformed(kind, new Error("history requires a running project host"));
  }
  try {
    const response = await host.history(request);
    if (kind === "restore_revision") {
      const settled =
        response.outcome === "served" &&
        response.value !== null &&
        typeof response.value === "object" &&
        "outcome" in response.value
          ? response.value.outcome
          : undefined;
      // Refusal can follow acceptance during recovery or delivery. Only a
      // settled coordinator result establishes whether the accepted head moved.
      rememberProtocolHostMutationCompletion(
        response,
        settled === "accepted"
          ? "accepted-delivery-required"
          : settled === "unchanged" || settled === "confirmation-required"
            ? "no-accepted-mutation"
            : "reconciling-or-unknown",
      );
    }
    return response;
  } catch (error) {
    const response = historyMalformed(kind, error);
    if (kind === "restore_revision")
      rememberProtocolHostMutationCompletion(response, "reconciling-or-unknown");
    return response;
  }
}

/**
 * `attach_program`. The host's attachment port owns every decision through the one succession
 * sequence; this decodes the request exactly and re-owns the answer.
 */
async function attachProgram(
  host: ProtocolHost,
  args: Record<string, unknown>,
): Promise<ProjectAuthoringResponseV1<unknown>> {
  let request: AttachedProgramRequestV1;
  try {
    request = parseAttachedProgramRequestV1(args);
  } catch (error) {
    return malformedRequest("attach_program", error);
  }
  if (host.attachedPrograms === undefined) {
    return Object.freeze({
      revision: 1,
      outcome: "refused",
      diagnostics: Object.freeze([
        serveRegisteredDiagnosticV1({
          code: "KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE",
          fault: "system",
          message: "Attached programs need a ready project session; retry after the project opens",
          repair: { id: "retry-after", params: { reason: "program-service-unavailable" } },
        }),
      ] as const),
    });
  }
  const port = host.attachedPrograms;
  return served("attach_program", async () =>
    ownAttachedProgramResultV1(request, await port(request)),
  );
}

/**
 * The program tools. The host's ingress owns every decision; this
 * decodes the request exactly and re-owns the answer. A host failure without
 * an answer is a coded refusal; for a submission its outcome is then unknown
 * until the program is read again.
 */
async function program(
  host: ProtocolHost,
  tool: "read_programs" | "restore_program" | "save_program",
  args: Record<string, unknown>,
  context: ToolInvocationContextV1,
): Promise<ProjectAuthoringResponseV1<unknown>> {
  let request: ProgramToolRequestV1;
  try {
    request =
      tool === "read_programs"
        ? parseProgramReadV1(args)
        : tool === "save_program"
          ? parseProgramSaveV1(args)
          : parseProgramRestoreV1(args);
  } catch (error) {
    return malformedRequest(tool, error);
  }
  if (host.programs === undefined) {
    // No ready project session serves programs yet; nothing was read or saved.
    return Object.freeze({
      revision: 1,
      outcome: "refused",
      diagnostics: Object.freeze([
        serveRegisteredDiagnosticV1({
          code: "KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE",
          fault: "system",
          message: "Programs need a ready project session; retry after the project opens",
          repair: { id: "retry-after", params: { reason: "program-service-unavailable" } },
        }),
      ] as const),
    });
  }
  const port = host.programs;
  return served(tool, async () => {
    const answer = await port(
      Object.freeze({
        request,
        ...(context?.attachment === undefined ? {} : { attachment: context.attachment }),
      }),
    );
    return request.kind === "read"
      ? ownProgramReadResultV1(request.query, answer)
      : ownProgramSubmitResultV1(answer);
  });
}

/**
 * A `get_guidance` call answered from `servingProjection` and, when given, the composed
 * `guidanceServing`: the requested topic or section, a long topic's outline instead of its whole
 * text, or a coded miss. The core surface answers with its own; a conversation on another
 * instruction set's guidance answers with that set's (`compileConversationGrant`).
 */
export async function getGuidanceV1(
  args: Record<string, unknown>,
  servingProjection: ServingProjection,
  guidanceServing?: GuidanceServing,
): Promise<unknown> {
  let topic: string;
  let section: string | undefined;
  try {
    const row = exactRecord(args, ["topic"], ["section"], "get_guidance request");
    topic = text(row.topic, "get_guidance.topic");
    section = row.section === undefined ? undefined : text(row.section, "get_guidance.section");
  } catch (error) {
    return malformedRequest("get_guidance", error);
  }
  const answer = await served("get_guidance", () =>
    guidanceServing === undefined
      ? serveGuidance(topic, section, servingProjection)
      : guidanceServing.serve(topic, section),
  );
  if (answer.outcome === "refused") return answer;
  const slice = answer.value;
  if ("diagnostic" in slice) return missRefused(slice.diagnostic);
  const outline =
    section === undefined ? guidanceTopicOutlineV1(topic, servingProjection) : undefined;
  return Object.freeze({
    ...answer,
    value: outline === undefined ? slice : { ...slice, text: outline },
  });
}

export interface CoreAuthoringSurfaceDefinition {
  readonly id: typeof CORE_AUTHORING_SURFACE_ID;
  readonly toolSpecs: readonly AdvertisedToolSpecV1[];
  createSurface(host: ProtocolHost): ToolSurface;
}

/**
 * `attachedPrograms` advertises `attach_program`: only beside `set_program_attachment`, which
 * declares the operations it places. `dependencyChanges`
 * advertises the `dependency_*` tools: only where the service runs dependency transactions
 * (default true; a history-sourced project outside the browser runtime has none).
 */
export function createCoreAuthoringSurfaceDefinition(
  servingProjection: ServingProjection,
  guidanceServing?: GuidanceServing,
  options: { readonly attachedPrograms?: boolean; readonly dependencyChanges?: boolean } = {},
): CoreAuthoringSurfaceDefinition {
  const attached = options.attachedPrograms === true;
  const dependencies = options.dependencyChanges !== false;
  const toolSpecs = Object.freeze(
    coreAuthoringToolSpecsV1(servingProjection).filter(
      (spec) =>
        (attached || spec.name !== "attach_program") &&
        (dependencies || !spec.name.startsWith("dependency_")),
    ),
  );
  return Object.freeze({
    id: CORE_AUTHORING_SURFACE_ID,
    toolSpecs,
    createSurface(host: ProtocolHost): ToolSurface {
      return createProtocolToolSurfaceV1(
        {
          ...(attached
            ? { attach_program: (args: Record<string, unknown>) => attachProgram(host, args) }
            : {}),
          cleanup_database: async (args) => {
            let cleanupId: string;
            try {
              const row = exactRecord(args, ["cleanupId"], [], "cleanup_database request");
              cleanupId = text(row.cleanupId, "cleanup_database.cleanupId");
            } catch (error) {
              return malformedRequest("cleanup_database", error);
            }
            if (host.cleanupDatabase === undefined) {
              return malformedRequest(
                "cleanup_database",
                new Error("database cleanup requires a running project host"),
              );
            }
            return ownDatabaseCleanupResultV1(await host.cleanupDatabase(cleanupId));
          },
          ...Object.fromEntries(
            (Object.keys(DATA_READ_TOOLS_V1) as DataReadToolV1[]).map((tool) => [
              tool,
              (args: Record<string, unknown>) => dataRead(host, tool, args),
            ]),
          ),
          data_create: (args, context) => dataCreate(host, args, context?.replayRowIds),
          data_remove: (args, context) => dataRemove(host, args, context?.createdRows),
          data_schema: (args) => dataSchema(host, args),
          data_update: (args, context) => dataUpdate(host, args, context?.createdRows),
          ...(dependencies
            ? Object.fromEntries(
                (["add", "remove", "update"] as const).map((kind) => [
                  `dependency_${kind}`,
                  (args: Record<string, unknown>) => dependencyChange(host, kind, args),
                ]),
              )
            : {}),
          explain_diagnostic: (args) => {
            let code: string;
            try {
              const row = exactRecord(args, ["code"], [], "explain_diagnostic request");
              code = text(row.code, "explain_diagnostic.code");
            } catch (error) {
              return Promise.resolve(malformedRequest("explain_diagnostic", error));
            }
            const explained = explainForPosture(code, servingProjection);
            if ("diagnostic" in explained)
              return Promise.resolve(missRefused(explained.diagnostic));
            return served<AgentDiagnosticExplanationV1>("explain_diagnostic", () =>
              forAgentEntry(explained),
            );
          },
          get_guidance: (args) => getGuidanceV1(args, servingProjection, guidanceServing),
          read_history: (args) => history(host, "read_history", args),
          read_programs: (args, context) => program(host, "read_programs", args, context),
          reprint: (args, context) => reprint(host, args, context),
          restore_program: (args, context) => program(host, "restore_program", args, context),
          restore_revision: (args) => history(host, "restore_revision", args),
          save_program: (args, context) => program(host, "save_program", args, context),
          update_history: (args) => history(host, "update_history", args),
          view_revision: (args) => history(host, "view_revision", args),
        },
        toolSpecs,
        CORE_AUTHORING_TOOL_NAMES_V1.filter(
          (name) =>
            (attached || name !== "attach_program") &&
            (dependencies || !name.startsWith("dependency_")),
        ),
        CORE_REQUEST_ARMS_V1,
      );
    },
  });
}

export const CORE_RESULT_SCHEMAS_V1 = Object.freeze({
  attach_program: ATTACHED_PROGRAM_RESPONSE_SCHEMA_V1,
  cleanup_database: CLEANUP_RESULT_SCHEMA_V1,
  data_aggregate: DATA_AGGREGATE_RESULT_SCHEMA_V1,
  data_count: DATA_COUNT_RESULT_SCHEMA_V1,
  data_create: DATA_CREATE_RESULT_SCHEMA_V1,
  data_distinct: DATA_DISTINCT_RESULT_SCHEMA_V1,
  data_find: DATA_FIND_RESULT_SCHEMA_V1,
  data_remove: CLEANUP_RESULT_SCHEMA_V1,
  data_schema: DATA_SCHEMA_RESULT_SCHEMA_V1,
  data_update: CLEANUP_RESULT_SCHEMA_V1,
  dependency_add: DEPENDENCY_CHANGE_RESULT_SCHEMA_V2,
  dependency_remove: DEPENDENCY_CHANGE_RESULT_SCHEMA_V2,
  dependency_update: DEPENDENCY_CHANGE_RESULT_SCHEMA_V2,
  explain_diagnostic: EXPLAIN_DIAGNOSTIC_RESULT_SCHEMA_V1,
  get_guidance: GUIDANCE_RESULT_SCHEMA_V1,
  read_history: READ_HISTORY_RESULT_SCHEMA_V1,
  read_programs: PROGRAM_READ_RESPONSE_SCHEMA_V1,
  reprint: REPRINT_RESULT_SCHEMA_V1,
  restore_program: PROGRAM_SUBMIT_RESPONSE_SCHEMA_V1,
  restore_revision: RESTORE_REVISION_RESULT_SCHEMA_V1,
  save_program: PROGRAM_SUBMIT_RESPONSE_SCHEMA_V1,
  update_history: UPDATE_HISTORY_RESULT_SCHEMA_V1,
  view_revision: VIEW_REVISION_RESULT_SCHEMA_V1,
});
