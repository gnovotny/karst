/**
 * The pending source-target recovery record a client-side bridge keeps for one conversation: the
 * Pi extension and the Claude stdio proxy persist `{invocationId, target}` before a target mutation
 * crosses MCP, refuse another while it is pending, and clear it once a result settles.
 */
import { readFile } from "node:fs/promises";
import {
  isToolInvocationIdV1,
  type ToolInvocationIdV1,
} from "@karst/authoring-surface/tool-invocation-context-v1";
import {
  isSourceDryRunV1,
  ownSourceTargetRequestV1,
  ownSourceTargetV1,
  type SourceTargetV1,
} from "@karst/authoring-surface/source-target-contract";
import {
  persistPiRecoveryJson,
  clearPiSourceRecoveryRecord,
  piSourceRecoveryFileSystemForProfile,
} from "./pi-source-recovery-record.js";

export interface SourceTargetRecoveryV1 {
  readonly revision: 1;
  readonly invocationId: ToolInvocationIdV1;
  /** Fixed conversations derive their target at the host. */
  readonly target?: SourceTargetV1;
}

const pathOf = (path: string) => `${path}.source-target`;

export async function loadSourceTargetRecoveryV1(
  path: string,
): Promise<SourceTargetRecoveryV1 | undefined> {
  let text: string;
  try {
    text = await readFile(pathOf(path), "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return undefined;
    throw error;
  }
  if (Buffer.byteLength(text) > 4096)
    throw new Error("Standard source recovery identity exceeds its bound");
  const value: unknown = JSON.parse(text);
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid standard source recovery identity");
  const row = value as Record<string, unknown>;
  if (
    row.revision !== 1 ||
    !isToolInvocationIdV1(row.invocationId) ||
    Object.keys(row).some((key) => !["revision", "invocationId", "target"].includes(key))
  )
    throw new Error("Invalid standard source recovery identity");
  return {
    revision: 1,
    invocationId: row.invocationId,
    ...(row.target === undefined ? {} : { target: ownSourceTargetV1(row.target) }),
  };
}

export async function persistSourceTargetRecoveryV1(
  path: string,
  record: SourceTargetRecoveryV1,
): Promise<void> {
  await persistPiRecoveryJson(
    pathOf(path),
    JSON.stringify(record),
    piSourceRecoveryFileSystemForProfile(),
  );
}

export async function clearSourceTargetRecoveryV1(path: string): Promise<void> {
  await clearPiSourceRecoveryRecord(pathOf(path), piSourceRecoveryFileSystemForProfile());
}

/** The refusal of a target mutation while a recovery record is pending. */
export const PENDING_SOURCE_RECOVERY_REFUSAL =
  "This write was not sent. An earlier write is unsettled. Wait for its result if it is still running. If its result is missing or uncertain, call recover_write with no arguments. Read the earlier result, then resend this call if it still applies.";

const TARGET_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  "apply_patch",
  "source_edit",
  "bash",
  "accept_draft",
  "discard_draft",
  "set_program_profile",
  "application_write",
]);

/**
 * A tool call that changes a source target and so retains a recovery record. A dry run changes
 * nothing: as a read, it runs behind every fence and leaves no record.
 */
export function isSourceTargetMutationV1(
  toolName: string,
  args: Readonly<Record<string, unknown>>,
): boolean {
  return TARGET_MUTATION_TOOLS.has(toolName) && !isSourceDryRunV1(toolName, args);
}

/**
 * The record a target mutation retains before it is sent, or undefined for an unnamed ephemeral
 * create: it names no target `recover_write` can recover until its result mints one, so a lost reply
 * fails the call, and a program it minted stays listed until Discard, `release` or a restart ends it
 * (an agent's create never ends `closed`). Throws on a malformed `target`.
 */
export function sourceTargetRecoveryForV1(
  invocationId: ToolInvocationIdV1,
  args: Readonly<Record<string, unknown>>,
): SourceTargetRecoveryV1 | undefined {
  const requested = args.target !== undefined ? ownSourceTargetRequestV1(args.target) : undefined;
  if (requested?.kind === "program" && requested.programId === undefined) return undefined;
  return {
    revision: 1,
    invocationId,
    ...(requested === undefined ? {} : { target: ownSourceTargetV1(requested) }),
  };
}

/** The arguments `recover_write` carries for a pending record. */
export function recoverWriteArgumentsV1(
  pending: SourceTargetRecoveryV1,
): Readonly<Record<string, unknown>> {
  return pending.target === undefined ? {} : { target: pending.target };
}

/**
 * How a successful (`isError` absent) target-mutation or `recover_write` result bears on the
 * pending record:
 * - `continue`: a successful write (or bash run without an edit) permits the next batched call.
 * - `settled`: clear it. A terminal status, an early coded refusal, a `ran` bash without an edit,
 *   `recovered` with a terminal result, or `unknown-invocation` for the pending target.
 * - `unsettled`: a target mutation whose result establishes no known outcome; keep the record and
 *   fail the call.
 * - `pending`: keep the record (`uncertain`, a refusal, or a recovery that settles nothing).
 */
export function sourceTargetSettlementV1(input: {
  readonly toolName: string;
  readonly targetMutation: boolean;
  readonly pending: SourceTargetRecoveryV1 | undefined;
  readonly result: { readonly content: readonly unknown[]; readonly structuredContent?: unknown };
}): "continue" | "settled" | "unsettled" | "pending" {
  const { toolName, targetMutation, pending, result } = input;
  const text = (
    result.content.find(
      (block) =>
        (block as { type?: unknown } | null)?.type === "text" &&
        typeof (block as { text?: unknown }).text === "string",
    ) as { text: string } | undefined
  )?.text;
  // The structured result is whole; the text omits its envelope.
  const value = (result.structuredContent ??
    (typeof text === "string" ? JSON.parse(text) : undefined)) as
    | {
        revision?: number;
        target?: unknown;
        status?: string;
        result?: { status?: string } | null;
        outcome?: string;
        diagnostics?: unknown;
        rows?: unknown;
      }
    | undefined;
  // A bash run nests its source_edit result in its one row; a run that submitted nothing is finished.
  const run =
    toolName === "bash" &&
    value?.outcome === "ran" &&
    Array.isArray(value.rows) &&
    value.rows.length === 1
      ? (value.rows[0] as { edit?: { status?: unknown } } | null)
      : undefined;
  const ranWithoutEdit =
    run !== undefined && run !== null && typeof run === "object" && run.edit === undefined;
  const nested = run?.edit?.status;
  const status =
    toolName === "recover_write"
      ? value?.result?.status
      : toolName === "bash"
        ? typeof nested === "string"
          ? nested
          : undefined
        : value?.status;
  // An early refusal (`{diagnostics, outcome: "refused", revision}`, no status) is the
  // host refusing the request before its coordinator records an invocation: coded and
  // finished, with nothing to recover.
  const refusedEarly =
    targetMutation &&
    value?.status === undefined &&
    value?.outcome === "refused" &&
    Array.isArray(value.diagnostics) &&
    value.diagnostics.length > 0 &&
    value.diagnostics.every(
      (item) => typeof (item as { code?: unknown } | null)?.code === "string",
    );
  const terminal =
    refusedEarly ||
    ranWithoutEdit ||
    (typeof status === "string" &&
      ["saved", "unchanged", "drafted", "discarded", "refused", "confirmation-required"].includes(
        status,
      ));
  let absent = false;
  if (
    toolName === "recover_write" &&
    pending !== undefined &&
    value?.revision === 1 &&
    value.outcome === "unknown-invocation" &&
    value.result === null &&
    Object.keys(value).length === 4
  ) {
    try {
      const target = ownSourceTargetV1(value.target);
      absent =
        pending.target === undefined || JSON.stringify(target) === JSON.stringify(pending.target);
    } catch {
      /* A malformed absence cannot release the pending identity. */
    }
  }
  if (
    targetMutation &&
    (ranWithoutEdit || status === "saved" || status === "unchanged" || status === "discarded")
  )
    return "continue";
  if (absent || (terminal && (toolName !== "recover_write" || value?.outcome === "recovered")))
    return "settled";
  if (targetMutation && status !== "uncertain" && value?.outcome !== "refused") return "unsettled";
  return "pending";
}
