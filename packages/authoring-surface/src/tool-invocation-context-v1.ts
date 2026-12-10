import type { AgentBashAttachmentsV1, AgentBashGuidanceV1 } from "./agent-bash-runner";
import { ownAppStepResultsV1, type AppStepResultV1 } from "./app-tools-contract.js";
import { DATA_CREATE_LIMITS_V1 } from "./data-tools-contract.js";

export const TOOL_INVOCATION_METADATA_KEY_V1 = "io.karst/invocation" as const;
export const TOOL_INVOCATION_ID_PATTERN_V1 = "^ati1_b3:[0-9a-f]{32}$" as const;

/**
 * The attaching client's conversation identity, travelling the way the
 * invocation id already does: trusted private request metadata the host reads
 * and the model never sees. The source target tools require it. It never
 * enters JSON Schema, prompt text, the manifest digest, public results or logs.
 *
 * The declaration is present whenever the client can name itself, with `key`
 * absent when it has no durable conversation identity to supply. That absence
 * is the refusable fact: `client` says which surface could not supply one.
 */
export const TOOL_ATTACHMENT_METADATA_KEY_V1 = "io.karst/attachment" as const;
export const TOOL_ATTACHMENT_KEY_MAX_UTF8_BYTES_V1 = 256 as const;

/**
 * `true` on a call a codemode script made: the model reads only the script's summary, so the server
 * adds no `diagnosticGuide` to its result.
 */
export const TOOL_SCRIPT_CALL_METADATA_KEY_V1 = "io.karst/script-call" as const;

/**
 * On a replayed `data_create`, the row ids its recorded call created, one per row: the host writes
 * them in place of new ids (replay fidelity R4). Karst's Pi extension sends it, from the replay's
 * recorded result; the agent MCP proxy refuses it from a `proxy-owned` client, and the tool's
 * arguments never carry ids, so the model cannot.
 */
export const TOOL_REPLAY_ROW_IDS_METADATA_KEY_V1 = "io.karst/replay-row-ids" as const;
/**
 * On a replayed `app_act`, the step results its recorded call returned: the tab answers a step
 * recorded with another outcome than `ok` with that result and does not run it (`AppRequestV1`'s
 * `recordedSteps`). Sent and refused as `TOOL_REPLAY_ROW_IDS_METADATA_KEY_V1` is.
 */
export const TOOL_REPLAY_STEP_OUTCOMES_METADATA_KEY_V1 = "io.karst/replay-step-outcomes" as const;
/** A row id as `mintRowId` mints one: a UUIDv8 in lowercase hex. */
const ROW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export type ToolInvocationIdV1 = `ati1_b3:${string}`;
export type ToolInvocationTransportV1 = "mcp" | "program-direct";
export type ToolAttachmentClientV1 = "pi" | "stdio-proxy" | "other";
export type ToolInvocationContextFailureReasonV1 =
  | "missing"
  | "malformed"
  | "tampered"
  | "duplicate";

export interface ToolAttachmentMetadataV1 {
  readonly revision: 1;
  readonly client: ToolAttachmentClientV1;
  /** Absent exactly when this client has no durable conversation identity. */
  readonly key?: string;
}

/**
 * The tools that hold their call open until a person answers. The Pi bridge forwards their display
 * identity and waits without a timeout; the socket and the stdio proxy retire a cancelled one's
 * response, since it keeps no recovery identity: `await_program`'s template form is an unnamed
 * create, and a cancelled call ends the form it made.
 */
export const HELD_QUESTION_TOOL_NAMES_V1: ReadonlySet<string> = Object.freeze(
  new Set(["await_program", "ask_questions"]),
);

/**
 * The tools whose call a conversation with a person may hold open until they answer: the question
 * tools, and `data_update` and `data_remove`, whose row hold waits on its card. The Pi bridge forwards
 * their display identity and waits without a timeout. A terminal attachment's data tools return at
 * once.
 */
export const HELD_CALL_TOOL_NAMES_V1: ReadonlySet<string> = Object.freeze(
  new Set([...HELD_QUESTION_TOOL_NAMES_V1, "data_update", "data_remove"]),
);

/** Row ids by collection: the rows one chat's `data_create` calls created in this service process. */
export type CreatedRowsV1 = ReadonlyMap<string, ReadonlySet<string>>;

export interface ToolInvocationContextV1 {
  /** Pi's display identity, supplied only by the held-question bridge tools. */
  readonly toolCallId?: string;
  readonly revision: 1;
  readonly invocationId: ToolInvocationIdV1;
  readonly transport: ToolInvocationTransportV1;
  /**
   * Present exactly when the client declared itself. Revision-2 surfaces
   * ignore it; only the revision-3 working-draft surface reads it.
   */
  readonly attachment?: ToolAttachmentMetadataV1;
  /**
   * In process only, on a `bash` call: the conversation's guidance for the `/guidance` mount, when
   * its instruction set's guidance is not the surface's (`compileConversationGrant`). The owned
   * working-draft context drops it, so it never reaches a host port.
   */
  readonly guidance?: AgentBashGuidanceV1;
  /**
   * In process only, on a `bash` call: the conversation's attached files for the `/attachments`
   * mount, bound to the calling conversation's agent attachment (`compileConversationGrant`). The
   * owned working-draft context drops it, so it never reaches a host port.
   */
  readonly attachments?: AgentBashAttachmentsV1;
  /** A replayed `data_create`'s recorded row ids (`TOOL_REPLAY_ROW_IDS_METADATA_KEY_V1`). */
  readonly replayRowIds?: readonly string[];
  /**
   * In process only, on a chat's `data_update` or `data_remove` call: the ids of the rows the
   * chat's own `data_create` calls created, by collection (`compileConversationGrant`). Never
   * decoded from a transport.
   */
  readonly createdRows?: CreatedRowsV1;
  /** A replayed `app_act`'s recorded step results (`TOOL_REPLAY_STEP_OUTCOMES_METADATA_KEY_V1`). */
  readonly replayStepOutcomes?: readonly AppStepResultV1[];
}

export interface ToolInvocationMetadataV1 {
  readonly revision: 1;
  readonly id: ToolInvocationIdV1;
}

const INVOCATION_ID = new RegExp(TOOL_INVOCATION_ID_PATTERN_V1);
const UTF8 = new TextEncoder();

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Reflect.ownKeys(value);
  return (
    actual.length === expected.length &&
    actual.every((key) => typeof key === "string" && expected.includes(key))
  );
}

export class ToolInvocationContextError extends Error {
  readonly code = "KST_TOOL_INVOCATION_CONTEXT_INVALID" as const;
  readonly fault = "system" as const;
  readonly repair: {
    readonly id: "restore-tool-invocation-context";
    readonly params: {
      readonly reason: ToolInvocationContextFailureReasonV1;
      readonly transport: ToolInvocationTransportV1;
    };
  };

  constructor(
    readonly reason: ToolInvocationContextFailureReasonV1,
    readonly transport: ToolInvocationTransportV1,
    detail: string,
  ) {
    super(`KST_TOOL_INVOCATION_CONTEXT_INVALID: ${detail}`);
    this.name = "ToolInvocationContextError";
    this.repair = Object.freeze({
      id: "restore-tool-invocation-context" as const,
      params: Object.freeze({ reason, transport }),
    });
  }
}

export function isToolInvocationIdV1(value: unknown): value is ToolInvocationIdV1 {
  return typeof value === "string" && INVOCATION_ID.test(value);
}

export function ownToolInvocationMetadataV1(
  value: unknown,
  reason: ToolInvocationContextFailureReasonV1 = "malformed",
): ToolInvocationMetadataV1 {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["revision", "id"]) ||
    value.revision !== 1 ||
    !isToolInvocationIdV1(value.id)
  ) {
    throw new ToolInvocationContextError(
      reason,
      "mcp",
      "private MCP invocation metadata is invalid",
    );
  }
  return Object.freeze({ revision: 1 as const, id: value.id });
}

export function toolInvocationMetadataV1(
  invocationId: ToolInvocationIdV1,
): Readonly<Record<typeof TOOL_INVOCATION_METADATA_KEY_V1, ToolInvocationMetadataV1>> {
  if (!isToolInvocationIdV1(invocationId)) {
    throw new ToolInvocationContextError("malformed", "mcp", "invocation id is invalid");
  }
  return Object.freeze({
    [TOOL_INVOCATION_METADATA_KEY_V1]: Object.freeze({ revision: 1 as const, id: invocationId }),
  });
}

export function isToolAttachmentClientV1(value: unknown): value is ToolAttachmentClientV1 {
  return value === "pi" || value === "stdio-proxy" || value === "other";
}

export const MISSING_ATTACHMENT_KEY_REPAIR_V3 = "supply-attachment-key" as const;

export interface MissingAttachmentKeyDiagnosticV3 {
  readonly code: "KST_CONVERSATION_KEY_MISSING";
  readonly fault: "user";
  readonly message: string;
  readonly repair: Readonly<{
    readonly id: typeof MISSING_ATTACHMENT_KEY_REPAIR_V3;
    readonly params: Readonly<{ readonly client: ToolAttachmentClientV1 }>;
  }>;
}

/**
 * KST_CONVERSATION_KEY_MISSING's single payload.
 *
 * An ephemeral per-connection draft would silently break
 * the durability promise, so a client that cannot name its conversation is
 * refused the draft-bearing surface rather than handed a draft it would lose.
 * The repair is supplying the key, not a retry. The source target tools and the
 * Pi bridge both report it, and each frames it for its own channel; the code,
 * wording and repair are minted here once so two channels cannot drift into
 * two refusals.
 */
export function missingAttachmentKeyDiagnosticPayloadV3(
  client: ToolAttachmentClientV1,
): MissingAttachmentKeyDiagnosticV3 {
  if (!isToolAttachmentClientV1(client)) {
    throw new TypeError("missing-attachment-key diagnostic requires a registered client");
  }
  return Object.freeze({
    code: "KST_CONVERSATION_KEY_MISSING" as const,
    fault: "user" as const,
    message:
      "This client supplied no trusted conversation key, so no working draft can be bound. " +
      "Supply the client's durable conversation key (io.karst/attachment key) with each call.",
    repair: Object.freeze({
      id: MISSING_ATTACHMENT_KEY_REPAIR_V3,
      params: Object.freeze({ client }),
    }),
  });
}

/**
 * A working-draft operation from a client with no trusted conversation key.
 *
 * This is a **tool-level** refusal, the way {@link ToolInvocationContextError}
 * refuses a missing invocation context, and deliberately not a mutation-result
 * arm. Every revision-3 arm either asserts a `draftHead` — which a keyless
 * request has no truthful value for, because no draft was bound — or is
 * `reconciling`, which in this contract means "outcome unknown, replay this
 * invocation". A keyless refusal is deterministic, replay cannot change it, and
 * the ledger holds no row to reconcile, so a client that reads `reconciling`
 * as retryable would retry forever against a configuration only a human can
 * change.
 */
export class MissingAttachmentKeyError extends Error {
  readonly code = "KST_CONVERSATION_KEY_MISSING" as const;
  readonly fault = "user" as const;
  readonly repair: MissingAttachmentKeyDiagnosticV3["repair"];

  constructor(readonly client: ToolAttachmentClientV1) {
    const diagnostic = missingAttachmentKeyDiagnosticPayloadV3(client);
    super(`KST_CONVERSATION_KEY_MISSING: ${diagnostic.message}`);
    this.name = "MissingAttachmentKeyError";
    this.repair = diagnostic.repair;
  }
}

/** Own one declared attachment identity. An invalid one is never read as absent. */
export function ownToolAttachmentMetadataV1(
  value: unknown,
  transport: ToolInvocationTransportV1 = "mcp",
): ToolAttachmentMetadataV1 {
  const invalid = (): never => {
    throw new ToolInvocationContextError(
      "malformed",
      transport,
      "private MCP attachment metadata is invalid",
    );
  };
  if (!isRecord(value) || value.revision !== 1 || !isToolAttachmentClientV1(value.client))
    invalid();
  const record = value as Record<string, unknown>;
  const hasKey = Object.hasOwn(record, "key");
  if (!exactKeys(record, hasKey ? ["revision", "client", "key"] : ["revision", "client"]))
    invalid();
  if (!hasKey) {
    return Object.freeze({ revision: 1 as const, client: record.client as ToolAttachmentClientV1 });
  }
  const key = record.key;
  if (typeof key !== "string" || key.includes("\0")) invalid();
  const bytes = UTF8.encode(key as string);
  if (bytes.byteLength === 0 || bytes.byteLength > TOOL_ATTACHMENT_KEY_MAX_UTF8_BYTES_V1) invalid();
  return Object.freeze({
    revision: 1 as const,
    client: record.client as ToolAttachmentClientV1,
    key: key as string,
  });
}

/** Build the private `_meta` value one client sends beside its invocation id. */
export function toolAttachmentMetadataV1(
  client: ToolAttachmentClientV1,
  key?: string,
): Readonly<Record<typeof TOOL_ATTACHMENT_METADATA_KEY_V1, ToolAttachmentMetadataV1>> {
  return Object.freeze({
    [TOOL_ATTACHMENT_METADATA_KEY_V1]: ownToolAttachmentMetadataV1(
      key === undefined ? { revision: 1, client } : { revision: 1, client, key },
    ),
  });
}

/**
 * Own one trusted source-authoring revision-3 invocation context.
 *
 * The mutation tools, the two draft operations, the three observation tools
 * and the preview all read the attachment declaration out of this one value,
 * so they own it the same way. An invalid context is KST_TOOL_INVOCATION_CONTEXT_INVALID, never a context
 * read as "declared nothing": that would fall back to a composition-level key
 * and let one request read a different working draft from the next.
 */
export function ownWorkingDraftInvocationContextV1(value: unknown): ToolInvocationContextV1 {
  const transport =
    isRecord(value) && value.transport === "program-direct" ? "program-direct" : "mcp";
  const optional = isRecord(value) && Object.hasOwn(value, "attachment") ? 1 : 0;
  const guidance = isRecord(value) && Object.hasOwn(value, "guidance") ? 1 : 0;
  const attachments = isRecord(value) && Object.hasOwn(value, "attachments") ? 1 : 0;
  if (
    !isRecord(value) ||
    Reflect.ownKeys(value).length !== 3 + optional + guidance + attachments ||
    (guidance === 1 && (!isRecord(value.guidance) || typeof value.guidance.serve !== "function")) ||
    (attachments === 1 && typeof value.attachments !== "function") ||
    !Object.hasOwn(value, "revision") ||
    !Object.hasOwn(value, "invocationId") ||
    !Object.hasOwn(value, "transport") ||
    value.revision !== 1 ||
    (value.transport !== "mcp" && value.transport !== "program-direct") ||
    !isToolInvocationIdV1(value.invocationId)
  ) {
    throw new ToolInvocationContextError(
      value === undefined ? "missing" : "malformed",
      transport,
      "a working-draft operation requires one trusted invocation context",
    );
  }
  const attachment =
    optional === 1 ? ownToolAttachmentMetadataV1(value.attachment, transport) : undefined;
  return Object.freeze({
    revision: 1 as const,
    invocationId: value.invocationId,
    transport: value.transport,
    ...(attachment === undefined ? {} : { attachment }),
  });
}

export function extractMcpToolInvocationContextV1(metadata: unknown): ToolInvocationContextV1 {
  if (!isRecord(metadata) || !Object.hasOwn(metadata, TOOL_INVOCATION_METADATA_KEY_V1)) {
    throw new ToolInvocationContextError(
      "missing",
      "mcp",
      "private MCP invocation metadata is required",
    );
  }
  const owned = ownToolInvocationMetadataV1(metadata[TOOL_INVOCATION_METADATA_KEY_V1]);
  const declared = Object.hasOwn(metadata, TOOL_ATTACHMENT_METADATA_KEY_V1)
    ? ownToolAttachmentMetadataV1(metadata[TOOL_ATTACHMENT_METADATA_KEY_V1])
    : undefined;
  const toolCallId = metadata["io.karst/tool-call-id"];
  if (
    toolCallId !== undefined &&
    (typeof toolCallId !== "string" || toolCallId.length === 0 || toolCallId.length > 256)
  ) {
    throw new ToolInvocationContextError(
      "malformed",
      "mcp",
      "private tool-call identity is invalid",
    );
  }
  const rowIds = metadata[TOOL_REPLAY_ROW_IDS_METADATA_KEY_V1];
  if (
    rowIds !== undefined &&
    !(
      Array.isArray(rowIds) &&
      rowIds.length > 0 &&
      rowIds.length <= DATA_CREATE_LIMITS_V1.rows &&
      rowIds.every((id) => typeof id === "string" && ROW_ID.test(id))
    )
  ) {
    throw new ToolInvocationContextError("malformed", "mcp", "replay row ids are invalid");
  }
  const recordedSteps = metadata[TOOL_REPLAY_STEP_OUTCOMES_METADATA_KEY_V1];
  let stepOutcomes: readonly AppStepResultV1[] | undefined;
  if (recordedSteps !== undefined) {
    try {
      stepOutcomes = ownAppStepResultsV1(recordedSteps);
    } catch {
      stepOutcomes = [];
    }
    if (stepOutcomes.length === 0)
      throw new ToolInvocationContextError("malformed", "mcp", "replay step outcomes are invalid");
  }
  return Object.freeze({
    revision: 1 as const,
    invocationId: owned.id,
    transport: "mcp" as const,
    ...(toolCallId === undefined ? {} : { toolCallId: toolCallId as string }),
    ...(declared === undefined ? {} : { attachment: declared }),
    ...(rowIds === undefined
      ? {}
      : { replayRowIds: Object.freeze([...(rowIds as readonly string[])]) }),
    ...(stepOutcomes === undefined ? {} : { replayStepOutcomes: stepOutcomes }),
  });
}

export function ownProgramDirectToolInvocationContextV1(value: unknown): ToolInvocationContextV1 {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["revision", "invocationId", "transport"]) ||
    value.revision !== 1 ||
    value.transport !== "program-direct" ||
    !isToolInvocationIdV1(value.invocationId)
  ) {
    throw new ToolInvocationContextError(
      value === undefined ? "missing" : "malformed",
      "program-direct",
      "program-direct invocation context is invalid",
    );
  }
  return Object.freeze({
    revision: 1 as const,
    invocationId: value.invocationId,
    transport: "program-direct" as const,
  });
}
