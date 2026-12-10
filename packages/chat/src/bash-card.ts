// View model of the `bash` tool card: the call's script and what its result says, read from public
// MCP result details (design `agent-source-shell.md` section 3.2). The component only renders this.
import type { AuthoringDiagnosticV2 } from "@karst/authoring-surface/authoring-results-v2";
import type { SourceTargetResultV1 } from "@karst/authoring-surface/source-target-contract";
import type { HelmToolCall } from "./state";
import {
  diagnosticsOf,
  dryRunOf,
  type DryRunView,
  mcpResultOf,
  record,
  string,
  stringArray,
  targetResultOf,
} from "./tool-result";

/** Output past either bound starts collapsed behind a disclosure. */
export const BASH_OUTPUT_COLLAPSE_LINES = 12;
const BASH_OUTPUT_COLLAPSE_CHARS = 1200;

export interface BashOutputView {
  readonly text: string;
  readonly lines: number;
  readonly long: boolean;
}

export interface BashRunView {
  /** Null when the stream was empty. */
  readonly stdout: BashOutputView | null;
  readonly stderr: BashOutputView | null;
  readonly exitCode: number;
  /** stdout or stderr was cut to fit the result bound. */
  readonly truncated: boolean;
  /** The script's `/project` writes as submitted; the same result a `source_edit` returns. */
  readonly edit: SourceTargetResultV1 | null;
  /** Writes the run did not submit. */
  readonly discardedPaths: readonly string[];
}

interface BashDiagnosticsView {
  readonly items: readonly AuthoringDiagnosticV2[];
  readonly omittedCount: number;
}

type BashResultView =
  /** No result yet (arguments streaming or the call running), or a partial one that does not decode. */
  | { readonly kind: "none" }
  /** A final result that is not a decodable `bash` result; the generic details stay visible. */
  | { readonly kind: "unreadable" }
  | { readonly kind: "ran"; readonly run: BashRunView; readonly diagnostics: BashDiagnosticsView }
  /** A `dryRun` that ran its script; a coded refusal before the script is `refused`. */
  | {
      readonly kind: "dry-run";
      readonly dryRun: DryRunView;
      readonly run: BashRunView;
      readonly diagnostics: BashDiagnosticsView;
    }
  /** A coded refusal (`refused`, or `stale` for KST_SOURCE_TARGET_STALE `draft-moved`); nothing was submitted. */
  | {
      readonly kind: "refused";
      readonly outcome: "refused" | "stale";
      readonly diagnostics: BashDiagnosticsView;
      readonly discardedPaths: readonly string[];
    };

export interface BashCardView {
  /** Undefined while arguments stream in. */
  readonly script: string | undefined;
  /** The requested view when the call names one. */
  readonly view: "draft" | "accepted" | undefined;
  readonly result: BashResultView;
}

function outputOf(text: string): BashOutputView | null {
  if (text === "") return null;
  const lines = text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
  return {
    text,
    lines,
    long: lines > BASH_OUTPUT_COLLAPSE_LINES || text.length > BASH_OUTPUT_COLLAPSE_CHARS,
  };
}

function diagnosticsViewOf(
  envelope: Record<string, unknown>,
  skip: readonly AuthoringDiagnosticV2[] = [],
): BashDiagnosticsView {
  const omitted = record(envelope.diagnostics)?.omittedCount;
  return {
    items: diagnosticsOf(envelope).filter(
      (item) => !skip.some((other) => other.code === item.code && other.message === item.message),
    ),
    omittedCount:
      typeof omitted === "number" && Number.isSafeInteger(omitted) && omitted > 0 ? omitted : 0,
  };
}

/** `discardedPaths` a refusal carries in its diagnostics' params (or their repair params), without repeats. */
function refusedPathsOf(items: readonly AuthoringDiagnosticV2[]): readonly string[] {
  const paths = new Set<string>();
  for (const item of items) {
    for (const params of [item.params, item.repair?.params]) {
      const listed = record(params)?.discardedPaths;
      if (stringArray(listed)) for (const path of listed) paths.add(path);
    }
  }
  return [...paths];
}

/** A script's output: a `bash` row's fields, or a dry run's on its envelope. */
function scriptOutputOf(row: Record<string, unknown>): Omit<BashRunView, "edit"> | null {
  if (
    typeof row.stdout !== "string" ||
    typeof row.stderr !== "string" ||
    !Number.isSafeInteger(row.exitCode) ||
    typeof row.truncated !== "boolean"
  )
    return null;
  if (row.discardedPaths !== undefined && !stringArray(row.discardedPaths)) return null;
  return {
    stdout: outputOf(row.stdout),
    stderr: outputOf(row.stderr),
    exitCode: row.exitCode as number,
    truncated: row.truncated,
    discardedPaths: row.discardedPaths ?? [],
  };
}

function runOf(envelope: Record<string, unknown>): BashResultView | null {
  const rows = envelope.rows;
  const row = Array.isArray(rows) && rows.length === 1 ? record(rows[0]) : null;
  if (row === null) return null;
  const output = scriptOutputOf(row);
  if (output === null) return null;
  const edit = row.edit === undefined ? null : targetResultOf(record(row.edit));
  if (row.edit !== undefined && edit === null) return null;
  return {
    kind: "ran",
    run: { ...output, edit },
    diagnostics: diagnosticsViewOf(
      envelope,
      edit?.diagnostics as readonly AuthoringDiagnosticV2[] | undefined,
    ),
  };
}

function resultViewOf(
  part: Pick<HelmToolCall, "toolName" | "args" | "result" | "partialResult">,
): BashResultView {
  if (part.result === undefined && part.partialResult === undefined) return { kind: "none" };
  const decoded = decodeResult(part);
  return decoded ?? (part.result === undefined ? { kind: "none" } : { kind: "unreadable" });
}

function decodeResult(
  part: Pick<HelmToolCall, "toolName" | "args" | "result" | "partialResult">,
): BashResultView | null {
  const envelope = mcpResultOf(part);
  if (envelope === null) return null;
  const dryRun = dryRunOf(part);
  if (dryRun !== null) {
    const output = scriptOutputOf(envelope);
    if (output !== null)
      return {
        kind: "dry-run",
        dryRun,
        run: { ...output, edit: null },
        diagnostics: diagnosticsViewOf(envelope),
      };
    if (dryRun.outcome !== "refused") return null;
  }
  if (envelope.outcome === "ran") return runOf(envelope);
  if (envelope.outcome === "refused" || envelope.outcome === "stale") {
    const diagnostics = diagnosticsViewOf(envelope);
    if (diagnostics.items.length === 0) return null;
    return {
      kind: "refused",
      outcome: envelope.outcome,
      diagnostics,
      discardedPaths: refusedPathsOf(diagnostics.items),
    };
  }
  return null;
}

/** The card for one `bash` call: its request, then its result when it has one. */
export function bashCardView(
  part: Pick<HelmToolCall, "toolName" | "args" | "result" | "partialResult">,
): BashCardView {
  const args = record(part.args);
  const view = args?.view === "draft" || args?.view === "accepted" ? args.view : undefined;
  return { script: string(args?.script), view, result: resultViewOf(part) };
}
