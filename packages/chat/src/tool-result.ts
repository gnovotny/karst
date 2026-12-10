// Pure readers for MCP tool calls in the transcript: a call's public result details decoded field by
// field. Cards read these; a value that does not decode stays visible as generic details.
import type { AuthoringDiagnosticV2 } from "@karst/authoring-surface/authoring-results-v2";
import { withoutDiagnosticGuideV1 } from "@karst/authoring-surface/diagnostic-guide";
import type { SourceTargetResultV1 } from "@karst/authoring-surface/source-target-contract";
import { withoutHostBlocks } from "./classifier-context-block";
import type { HelmToolCall } from "./state";

export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function resultOf(part: Pick<HelmToolCall, "result" | "partialResult">): unknown {
  return part.result ?? part.partialResult;
}

export function detailsOf(part: Pick<HelmToolCall, "result" | "partialResult">): unknown {
  return record(resultOf(part))?.details;
}

export function mcpText(value: unknown): string | undefined {
  const row = record(value);
  const content = row?.content;
  if (!Array.isArray(content)) return undefined;
  const texts = content
    .map((item) => record(item))
    .filter((item) => item?.type === "text" && typeof item.text === "string");
  return texts.length === 0 ? undefined : texts.map((item) => item!.text as string).join("\n");
}

/**
 * The JSON object an MCP tool returned for this call, or null when the call carries none: its
 * `structuredContent`, which is whole, else the JSON of its one text block.
 */
export function mcpResultOf(
  part: Pick<HelmToolCall, "toolName" | "result" | "partialResult">,
): Record<string, unknown> | null {
  const detail = record(detailsOf(part));
  if (detail?.mcpTool !== part.toolName) return null;
  return mcpObjectOf(detail.result);
}

/**
 * A request the tool refused before reading. On real Pi it arrives as an error whose one text block
 * is the domain object's JSON, with empty `details`. Anything else stays a generic error.
 */
export function refusedRequestOf(
  part: Pick<HelmToolCall, "status" | "result" | "partialResult">,
): Record<string, unknown> | null {
  if (part.status !== "error") return null;
  const row = mcpObjectOf(resultOf(part));
  return row?.outcome === "refused" ? row : null;
}

/**
 * The words a person typed to answer the call's open chat question (`replied`, `ask_questions` or
 * `await_program`), without the host blocks the agent also received; null for any other result.
 * The text has no user message of its own, so the tool card shows it.
 */
export function questionReplyOf(
  part: Pick<HelmToolCall, "toolName" | "status" | "result" | "partialResult">,
): string | null {
  if (
    (part.toolName !== "ask_questions" && part.toolName !== "await_program") ||
    part.status !== "completed"
  )
    return null;
  const row = mcpResultOf(part);
  return row?.status === "replied" && typeof row.text === "string"
    ? withoutHostBlocks(row.text)
    : null;
}

/**
 * An MCP result's domain object: its `structuredContent`, else the JSON of its one text block,
 * without the `diagnosticGuide` the agent reads beside it, so exact-key decoders see the domain value.
 */
export function mcpObjectOf(value: unknown): Record<string, unknown> | null {
  const structured = record(record(value)?.structuredContent);
  if (structured !== null) return record(withoutDiagnosticGuideV1(structured));
  const text = mcpText(value);
  if (text === undefined) return null;
  try {
    return record(withoutDiagnosticGuideV1(JSON.parse(text)));
  } catch {
    return null;
  }
}

/** A served `get_guidance` slice's markdown; undefined for a refusal. */
export function guidanceTextOf(
  part: Pick<HelmToolCall, "toolName" | "result" | "partialResult">,
): string | undefined {
  if (part.toolName !== "get_guidance") return undefined;
  const row = mcpResultOf(part);
  return row?.outcome === "served" ? string(record(row.value)?.text) : undefined;
}

/** A served `explain_diagnostic` registry row. */
export interface DiagnosticExplanationView {
  readonly code: string;
  readonly meaning: string;
  readonly fault: string | null;
  readonly repairId: string | null;
  readonly topic: string | null;
  readonly agentAction: string | null;
}

/** A served `explain_diagnostic` row, decoded field by field; null for anything else. */
export function explanationOf(
  part: Pick<HelmToolCall, "toolName" | "result" | "partialResult">,
): DiagnosticExplanationView | null {
  if (part.toolName !== "explain_diagnostic") return null;
  const row = mcpResultOf(part);
  const value = row?.outcome === "served" ? record(row.value) : null;
  const code = string(value?.code);
  const meaning = string(value?.meaning);
  if (code === undefined || meaning === undefined) return null;
  return {
    code,
    meaning,
    fault: string(value?.fault) ?? null,
    repairId: string(value?.repairId) ?? null,
    topic: string(value?.topic) ?? null,
    agentAction: string(value?.agentAction) ?? null,
  };
}

/** What `load_tools` loaded: the tools it made callable and those already loaded. */
export interface LoadedToolsView {
  readonly loaded: readonly string[];
  readonly alreadyLoaded: readonly string[];
}

/**
 * A `load_tools` result, `loaded` or `unchanged` (every group already loaded); Pi's own tool, so its
 * object is the result's `details`.
 */
export function loadedToolsOf(
  part: Pick<HelmToolCall, "toolName" | "result" | "partialResult">,
): LoadedToolsView | null {
  if (part.toolName !== "load_tools") return null;
  const row = record(detailsOf(part)) ?? mcpObjectOf(resultOf(part));
  if (row?.revision !== 1 || (row.outcome !== "loaded" && row.outcome !== "unchanged")) return null;
  return stringArray(row.loaded) && stringArray(row.alreadyLoaded)
    ? { loaded: row.loaded, alreadyLoaded: row.alreadyLoaded }
    : null;
}

/** What a `dryRun` call reported. Nothing it names was saved. */
export interface DryRunView {
  readonly outcome: "previewed" | "unchanged" | "refused" | "ran";
  /** The assessment's decision, when the proposal reached one. */
  readonly assessment: string | null;
  /** Why a save would ask for confirmation; empty when it would not. */
  readonly confirmationReasons: readonly string[];
  /** The paths the proposal would change. */
  readonly changed: readonly string[];
  /** An `application_write`: how many of its operations would change something, of how many. */
  readonly operations: { readonly changed: number; readonly total: number } | null;
}

/** A `dryRun` call's result, or null for any other call or a result that does not decode. */
export function dryRunOf(
  part: Pick<HelmToolCall, "toolName" | "args" | "result" | "partialResult">,
): DryRunView | null {
  if (record(part.args)?.dryRun !== true) return null;
  const row = mcpResultOf(part);
  const outcome = row?.outcome;
  if (
    outcome !== "previewed" &&
    outcome !== "unchanged" &&
    outcome !== "refused" &&
    outcome !== "ran"
  )
    return null;
  const changed = record(row!.changed);
  const reasons = record(row!.confirmation)?.reasons;
  const modules = Array.isArray(row!.modules) ? row!.modules : [];
  const entries = Array.isArray(row!.entries) ? row!.entries : null;
  return {
    outcome,
    assessment: string(record(row!.assessment)?.outcome) ?? null,
    confirmationReasons: stringArray(reasons) ? reasons : [],
    changed: [
      ...[changed?.created, changed?.updated, changed?.deleted].flatMap((paths) =>
        stringArray(paths) ? paths : [],
      ),
      ...modules.flatMap((item: unknown) => string(record(item)?.path) ?? []),
    ],
    // A refused batch changes nothing, whatever its entries report.
    operations:
      entries === null || (outcome !== "previewed" && outcome !== "unchanged")
        ? null
        : {
            changed: entries.filter((item: unknown) => record(item)?.outcome === "changed").length,
            total: entries.length,
          },
  };
}

/** A revision 1 `diagnostics` field: an array whose every row carries a code and a message. */
export function codedDiagnostics(value: unknown): value is readonly unknown[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) => typeof record(item)?.code === "string" && typeof record(item)?.message === "string",
    )
  );
}

/** A source-target mutation result (`source_edit`, `apply_patch`, a `bash` row's `edit`), or null. */
export function targetResultOf(row: Record<string, unknown> | null): SourceTargetResultV1 | null {
  if (
    row?.revision !== 1 ||
    ![
      "saved",
      "unchanged",
      "drafted",
      "refused",
      "uncertain",
      "discarded",
      "confirmation-required",
    ].includes(String(row.status))
  )
    return null;
  const target = record(row.target);
  if (
    target?.kind !== "project" &&
    !(target?.kind === "program" && typeof target.programId === "string")
  )
    return null;
  if (record(row.basis)?.kind !== target.kind) return null;
  if (row.savedBasis !== undefined && record(row.savedBasis)?.kind !== target.kind) return null;
  if (row.status === "saved" && row.savedBasis === undefined) return null;
  if (row.confirmation !== undefined && !stringArray(record(row.confirmation)?.reasons))
    return null;
  if (row.paths !== undefined && !stringArray(row.paths)) return null;
  const draft = record(row.draft);
  if (
    draft === null ||
    !Number.isSafeInteger(draft.generation) ||
    typeof draft.dirty !== "boolean" ||
    typeof draft.invalidated !== "boolean"
  )
    return null;
  if (!codedDiagnostics(row.diagnostics)) return null;
  return row as unknown as SourceTargetResultV1;
}

/** Diagnostics of a result: a bare array (mutations) or an `{items}` envelope (observations). */
export function diagnosticsOf(value: unknown): readonly AuthoringDiagnosticV2[] {
  const valueDiagnostics = record(value)?.diagnostics;
  const rows = Array.isArray(valueDiagnostics) ? valueDiagnostics : record(valueDiagnostics)?.items;
  return Array.isArray(rows)
    ? rows.filter(
        (row): row is AuthoringDiagnosticV2 =>
          typeof record(row)?.code === "string" && typeof record(row)?.message === "string",
      )
    : [];
}

interface ObservedFile {
  readonly path: string;
  readonly contentHash: string;
  readonly utf8Bytes: number;
  readonly lineCount: number;
}

interface ObservedRange {
  readonly path: string;
  readonly contentHash: string;
  readonly startLine: number;
  readonly lineCount: number;
  readonly totalLines: number;
  readonly continues: boolean;
  readonly text: string;
}

interface ObservedMatch {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly preview: { readonly text: string };
}

/** A decoded `source_list`, `source_read` or `source_search` result. */
export interface ObservationView {
  readonly outcome: "listed" | "read" | "searched" | "refused";
  /**
   * Where the source came from, in words, when it is not the default (a clean draft of the
   * project): "Saved source", "Draft with unsaved changes", "Program orders". Null otherwise, and
   * for a refusal. The full basis stays in the result.
   */
  readonly note: string | null;
  /** The draft view was served and saved source has moved under its pending work. */
  readonly invalidated: boolean;
  readonly files: readonly ObservedFile[];
  readonly ranges: readonly ObservedRange[];
  readonly matches: readonly ObservedMatch[];
  readonly more: boolean;
  /** The result as served, for its diagnostics. */
  readonly result: Record<string, unknown>;
}

const observationOutcomes = new Map<string, "listed" | "read" | "searched">([
  ["source_list", "listed"],
  ["source_read", "read"],
  ["source_search", "searched"],
]);

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function rowsOf<T>(
  value: unknown,
  isRow: (row: Record<string, unknown>) => boolean,
): readonly T[] | null {
  if (!Array.isArray(value)) return null;
  const decoded = value.every((item: unknown) => {
    const row = record(item);
    return row !== null && isRow(row);
  });
  return decoded ? (value as T[]) : null;
}

function isObservedFile(row: Record<string, unknown>): boolean {
  return (
    typeof row.path === "string" &&
    typeof row.contentHash === "string" &&
    isCount(row.utf8Bytes) &&
    isCount(row.lineCount)
  );
}

function isObservedRange(row: Record<string, unknown>): boolean {
  return (
    typeof row.path === "string" &&
    typeof row.contentHash === "string" &&
    isCount(row.startLine) &&
    isCount(row.lineCount) &&
    isCount(row.totalLines) &&
    typeof row.continues === "boolean" &&
    typeof row.text === "string"
  );
}

function isObservedMatch(row: Record<string, unknown>): boolean {
  return (
    typeof row.path === "string" &&
    isCount(row.line) &&
    isCount(row.column) &&
    typeof record(row.preview)?.text === "string"
  );
}

/**
 * The target a result was read from, in words: "" for the project, "Program <id>" or "New program
 * <id>"; null when the basis does not match the result's target.
 */
function observedTarget(row: Record<string, unknown>): string | null {
  const target = record(row.target);
  const basis = record(row.basis);
  if (target?.kind === "project" && basis?.kind === "project")
    return isCount(record(record(basis.snapshot)?.head)?.seq) ? "" : null;
  const programId = string(target?.programId);
  if (target?.kind !== "program" || programId === undefined || basis?.kind !== "program")
    return null;
  if (basis.head === null) return `New program ${programId}`;
  return typeof basis.head === "string" ? `Program ${programId}` : null;
}

/** A completed observation, decoded field by field; anything else stays generic. */
export function observationOf(part: HelmToolCall): ObservationView | null {
  const outcome = observationOutcomes.get(part.toolName);
  const row = outcome === undefined ? null : (mcpResultOf(part) ?? refusedRequestOf(part));
  if (row?.revision !== 1 || !codedDiagnostics(row.diagnostics)) return null;
  const empty = { files: [], ranges: [], matches: [], result: row };
  if (row.outcome === "refused")
    return row.diagnostics.length === 0
      ? null
      : { ...empty, outcome: "refused", note: null, invalidated: false, more: false };
  if (row.outcome !== outcome || (row.nextCursor !== null && typeof row.nextCursor !== "string"))
    return null;
  const target = observedTarget(row);
  const draft = record(row.draft);
  if (
    target === null ||
    typeof draft?.dirty !== "boolean" ||
    typeof draft.invalidated !== "boolean"
  )
    return null;
  const accepted = record(part.args)?.view === "accepted";
  const view = accepted ? "Saved source" : draft.dirty ? "Draft with unsaved changes" : "";
  const note = [target, view].filter((words) => words !== "").join(" · ");
  const served = {
    ...empty,
    note: note === "" ? null : note,
    invalidated: !accepted && draft.invalidated,
    more: row.nextCursor !== null,
  };
  if (outcome === "listed") {
    const files = rowsOf<ObservedFile>(row.rows, isObservedFile);
    return files === null ? null : { ...served, outcome, files };
  }
  if (outcome === "read") {
    const ranges = rowsOf<ObservedRange>(row.rows, isObservedRange);
    return ranges === null ? null : { ...served, outcome, ranges };
  }
  const matches = rowsOf<ObservedMatch>(row.rows, isObservedMatch);
  return matches === null ? null : { ...served, outcome: "searched", matches };
}

/**
 * Why a held change asks for confirmation, in words: the policy's reasons, then rename questions
 * and misfit rows when it lists any.
 */
export function confirmationReasonsOf(
  confirmation: NonNullable<SourceTargetResultV1["confirmation"]>,
): readonly string[] {
  return [
    ...confirmation.reasons,
    ...(confirmation.renameQuestions === undefined
      ? []
      : ["fields or collections that may be renamed"]),
    ...(confirmation.misfits === undefined ? [] : ["rows that do not fit"]),
  ];
}
