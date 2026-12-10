import {
  canonicalSourceChangeV1,
  type SourceChangeV1,
  type SourceUnitChangeV1,
} from "@karst/authoring/project-authoring-wire";
import {
  ACCEPTED_PROJECT_SOURCE_LIMITS_V1,
  type AuthoredSourceOriginSegmentV1,
} from "@karst/atlas";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import type { ProjectSourceFile } from "@karst/nf-transform";
import { isPortableLogicalPath } from "@karst/nf-transform/style-dependency";
import { isCanonicalProjectModulePath } from "@karst/nf-core";

import {
  PATCH_ENVELOPE_TOKENS_V1,
  PATCH_LIMITS_V1,
  type PatchChangedPathsV1,
  type PatchResourceAxisV1,
  type PatchUnsupportedSourceReasonV1,
} from "./agent-protocol-patch";
import {
  ownAuthoringDiagnosticV2,
  ownRegisteredAuthoringDiagnostic,
  type AuthoringDiagnosticV2,
  type AuthoringMatchInputSpelling,
} from "./authoring-results-v2.js";
import {
  sourceControlCharacterMessageV1,
  sourceControlCharacterV1,
} from "./source-control-characters.js";

const ENCODER = new TextEncoder();
const SOURCE_CONTENT_HASH = new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`);

export type ProspectiveSourceDeltaOperationV1 =
  | { readonly operation: "create"; readonly path: string; readonly targetSource: string }
  | {
      readonly operation: "replace";
      readonly path: string;
      readonly expectedSourceContentHash: `b3:${string}`;
      readonly targetSource: string;
      readonly originMap?: readonly [
        AuthoredSourceOriginSegmentV1,
        ...AuthoredSourceOriginSegmentV1[],
      ];
    }
  | {
      readonly operation: "delete";
      readonly path: string;
      readonly expectedSourceContentHash: `b3:${string}`;
    };

export interface ProspectiveSourceDeltaV1 {
  readonly revision: 1;
  readonly operations: readonly ProspectiveSourceDeltaOperationV1[];
}

export type PatchEnvelopeModeV1 = "ordered" | "original";

/**
 * Which source a hunk or replacement was matched against.
 *
 * `working-draft` is the whole starting file the request was bound to;
 * `patch-scratch` is the private per-call copy that earlier members of the same
 * request already wrote. Under revision 2 the bound source is accepted source,
 * which is why the revision-2 wire spells the same two slots `accepted` and
 * `draft`. Revision 3 binds a durable working draft and carries these names
 * directly (KST_PATCH_HUNK_MATCH_FAILED and KST_REPLACEMENT_MATCH_COUNT_MISMATCH).
 */
export type PatchMatchInputV1 = "working-draft" | "patch-scratch";

/**
 * Spell one match input the way the bound revision's results do.
 *
 * The projection happens at the revision boundary, not unconditionally: the
 * caller supplies the spelling its lifecycle revision registered. Spelling
 * every refusal `accepted | draft` regardless of revision would make the most
 * common revision-3 refusal, a zero-match hunk, fail its own result owner.
 */
export function spellPatchMatchInputV1(
  input: PatchMatchInputV1,
  matchInputs: AuthoringMatchInputSpelling,
): string {
  return input === "working-draft" ? matchInputs[0] : matchInputs[1];
}

/** `position` (1-based) as an English ordinal: 1st, 2nd, 3rd, 4th, 11th, 21st. */
export function englishOrdinalV1(position: number): string {
  const tens = position % 100;
  return `${position}${tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][position % 10] ?? "th")}`;
}

/**
 * `explained` when it fits the diagnostic message bound, else `plain`. An explanation names a
 * path, which may be long; the fact it states stays in `repair.params` either way.
 */
export function boundedDiagnosticMessageV1(explained: string, plain: string): string {
  return ENCODER.encode(explained).length <= PATCH_LIMITS_V1.diagnosticMessageUtf8Bytes
    ? explained
    : plain;
}

export type PatchPreflightFailureV1 =
  | Readonly<{
      kind: "syntax";
      diagnostic: AuthoringDiagnosticV2;
      mode?: PatchEnvelopeModeV1;
    }>
  | Readonly<{
      kind: "matching";
      diagnostic: AuthoringDiagnosticV2;
      mode: PatchEnvelopeModeV1;
      path?: string;
      hunk?: number;
      replacement?: number;
      input?: PatchMatchInputV1;
    }>;

export interface PreparedPatchSourceChangeV1 {
  readonly kind: "prepared";
  readonly addressedPaths: readonly [string, ...string[]];
  readonly delta: ProspectiveSourceDeltaV1;
  /** The Source Change this patch lowers to; patch grammar is absent from this value. */
  readonly sourceChange: SourceChangeV1;
  readonly changed: PatchChangedPathsV1;
  readonly changedUtf8Bytes: number;
  /** Exact validated request bytes; no proof or accepted-source observation rides here. */
  readonly canonicalIntent: Uint8Array;
}

export interface UnchangedPatchSourceChangeV1 {
  readonly kind: "unchanged";
  readonly addressedPaths: readonly [string, ...string[]];
  readonly changedUtf8Bytes: number;
  readonly canonicalIntent: Uint8Array;
}

interface PatchPreparationFailureV1 {
  readonly ok: false;
  readonly failure: PatchPreflightFailureV1;
  readonly diagnostics: readonly [AuthoringDiagnosticV2, ...AuthoringDiagnosticV2[]];
}

type ParsedSection =
  | { readonly operation: "create"; readonly path: string; readonly targetSource: string }
  | { readonly operation: "delete"; readonly path: string }
  | {
      readonly operation: "replace";
      readonly path: string;
      readonly moveTo?: string;
      readonly hunks: readonly ParsedHunk[];
    };

interface ParsedHunkLine {
  readonly kind: "context" | "delete" | "add";
  readonly text: string;
}

interface ParsedHunk {
  readonly index: number;
  readonly contexts: readonly string[];
  readonly endOfFile: boolean;
  readonly lines: readonly ParsedHunkLine[];
}

interface MatchedHunk {
  readonly hunk: ParsedHunk;
  readonly start: number;
  readonly oldLines: readonly string[];
  readonly nextLines: readonly string[];
}

interface PreflightFieldsV1 {
  readonly mode?: PatchEnvelopeModeV1;
  readonly path?: string;
  readonly hunk?: number;
  readonly replacement?: number;
  readonly input?: PatchMatchInputV1;
}

/**
 * Build one preflight failure from an already-owned diagnostic. Only KST_PATCH_HUNK_MATCH_FAILED
 * depends on the bound revision's match-input spelling, so only its
 * construction site owns its own diagnostic; every other code here is
 * revision-neutral and goes through `failure`.
 */
function preflightFailure(
  kind: PatchPreflightFailureV1["kind"],
  owned: AuthoringDiagnosticV2,
  fields: PreflightFieldsV1 = {},
): PatchPreparationFailureV1 {
  const preflight =
    kind === "syntax"
      ? Object.freeze({
          kind,
          diagnostic: owned,
          ...(fields.mode === undefined ? {} : { mode: fields.mode }),
        })
      : Object.freeze({
          kind,
          diagnostic: owned,
          mode: fields.mode!,
          ...(fields.path === undefined ? {} : { path: fields.path }),
          ...(fields.hunk === undefined ? {} : { hunk: fields.hunk }),
          ...(fields.replacement === undefined ? {} : { replacement: fields.replacement }),
          ...(fields.input === undefined ? {} : { input: fields.input }),
        });
  return Object.freeze({
    ok: false,
    failure: preflight,
    diagnostics: Object.freeze([owned]),
  }) as PatchPreparationFailureV1;
}

function failure(
  kind: PatchPreflightFailureV1["kind"],
  diagnostic: unknown,
  fields: PreflightFieldsV1 = {},
): PatchPreparationFailureV1 {
  return preflightFailure(kind, ownAuthoringDiagnosticV2(diagnostic), fields);
}

function malformed(
  reason:
    | "unpaired-surrogate"
    | "control-character"
    | "envelope-marker"
    | "line-ending"
    | "section-shape"
    | "hunk-shape"
    | "operation-precondition",
  message: string,
  fields: { readonly field?: string; readonly index?: number } = {},
  context: {
    readonly kind?: PatchPreflightFailureV1["kind"];
    readonly mode?: PatchEnvelopeModeV1;
    readonly path?: string;
    readonly input?: PatchMatchInputV1;
  } = {},
): PatchPreparationFailureV1 {
  return failure(
    context.kind ?? "syntax",
    Object.freeze({
      code: "KST_PATCH_REQUEST_INVALID",
      fault: "user",
      message,
      repair: Object.freeze({
        id: "fix-patch-request",
        params: Object.freeze({ component: "apply_patch", reason, ...fields }),
      }),
    }),
    { mode: context.mode, path: context.path, input: context.input },
  );
}

function unsupported(
  path: string,
  reason: PatchUnsupportedSourceReasonV1,
  context: {
    readonly kind?: PatchPreflightFailureV1["kind"];
    readonly mode?: PatchEnvelopeModeV1;
    readonly input?: PatchMatchInputV1;
  } = {},
): PatchPreparationFailureV1 {
  return failure(
    context.kind ?? "syntax",
    Object.freeze({
      code: "KST_SOURCE_PATH_CONFLICT",
      fault: "user",
      message: `patch path is not an addressable selected source: ${reason}`,
      file: path,
      repair: Object.freeze({
        id: "choose-supported-source-path",
        params: Object.freeze({ path, reason }),
      }),
    }),
    { mode: context.mode, path, input: context.input },
  );
}

function resource(
  axis: PatchResourceAxisV1,
  limit: number,
  actual: number,
  context: {
    readonly kind?: PatchPreflightFailureV1["kind"];
    readonly mode?: PatchEnvelopeModeV1;
  } = {},
): PatchPreparationFailureV1 {
  return failure(
    context.kind ?? "syntax",
    Object.freeze({
      code: "KST_PATCH_REQUEST_TOO_LARGE",
      fault: "user",
      message: `patch exceeds ${axis}: ${actual} > ${limit}`,
      repair: Object.freeze({
        id: "reduce-patch-request",
        params: Object.freeze({ axis, limit, actual }),
      }),
    }),
    { mode: context.mode },
  );
}

/**
 * A zero-match hunk whose lines sit verbatim before its search window: the latest such match, where
 * the window starts and what set it. One-based lines.
 */
interface PatchBeforeWindow {
  readonly line: number;
  readonly searchFrom: number;
  readonly after: "previous-hunk" | "context";
}

/**
 * The latest exact match of `pattern` starting before line index `before`, as a window fact. With
 * `endBy` (the previous hunk's start) a match that does not end by it overlaps that hunk or the
 * window, so the hunks may already be in file order: no fact.
 */
function beforeWindow(
  lines: readonly string[],
  pattern: readonly string[],
  before: number,
  after: PatchBeforeWindow["after"],
  endBy?: number,
): PatchBeforeWindow | undefined {
  if (pattern.length === 0) return undefined;
  for (
    let start = Math.min(before, lines.length - pattern.length + 1) - 1;
    start >= 0;
    start -= 1
  ) {
    if (pattern.every((line, offset) => lines[start + offset] === line)) {
      if (endBy !== undefined && start + pattern.length > endBy) return undefined;
      return Object.freeze({ line: start + 1, searchFrom: before + 1, after });
    }
  }
  return undefined;
}

function contextMismatch(
  path: string,
  hunk: number,
  mode: PatchEnvelopeModeV1,
  input: PatchMatchInputV1,
  starts: readonly number[],
  matchInputs: AuthoringMatchInputSpelling,
  partialLinePrefixes?: PatchPartialLinePrefixes,
  /** The hunk's 0-based place among its file's hunks, and its lines before the window if any. */
  place?: { readonly position: number; readonly beforeWindow: PatchBeforeWindow | undefined },
): PatchPreparationFailureV1 {
  const startLines = Object.freeze(starts.slice(0, 8).map((start) => start + 1));
  const wire = spellPatchMatchInputV1(input, matchInputs);
  const message =
    partialLinePrefixes !== undefined
      ? partialLinePrefixMessage(partialLinePrefixes, wire)
      : mode === "ordered"
        ? `patch hunk has no matching source span in ${wire}`
        : `patch hunk must match exactly once in ${wire}; observed ${starts.length}`;
  const window = place?.beforeWindow;
  return preflightFailure(
    "matching",
    ownRegisteredAuthoringDiagnostic(
      Object.freeze({
        code: "KST_PATCH_HUNK_MATCH_FAILED",
        fault: "user",
        message:
          window === undefined
            ? message
            : boundedDiagnosticMessageV1(
                `The ${englishOrdinalV1(place!.position + 1)} hunk for ${path} matches line ${window.line}, but its search starts at line ${window.searchFrom}, ${
                  window.after === "previous-hunk"
                    ? "after the previous hunk. Put the hunks for one file in file order."
                    : "after its @@ line. Fix or remove the @@ line."
                }`,
                message,
              ),
        file: path,
        repair: Object.freeze({
          id: "add-exact-patch-context",
          params: Object.freeze({
            path,
            hunk,
            mode,
            input: wire,
            matches: starts.length,
            startLines,
            omittedStartLines: starts.length - startLines.length,
            ...(partialLinePrefixes === undefined ? {} : { partialLinePrefixes }),
            ...(window === undefined ? {} : { beforeWindow: window }),
          }),
        }),
      }),
      matchInputs,
    ),
    { mode, path, hunk, input },
  );
}

interface PatchPartialLinePrefix {
  /** Zero-based position among this hunk's context and removed lines. */
  readonly oldLine: number;
  readonly kind: "context" | "delete";
  readonly line: number;
  /** One-based UTF-16 column where the omitted continuation begins. */
  readonly column: number;
  readonly text: string;
  readonly startColumn: number;
  readonly endColumn: number;
}

interface PatchPartialLinePrefixes {
  readonly candidates: readonly PatchPartialLinePrefix[];
  readonly omittedCandidates: number;
  readonly repair: "include-full-line-or-use-source-edit";
}

function partialLinePrefixMessage(evidence: PatchPartialLinePrefixes, input: string): string {
  const count = evidence.candidates.length + evidence.omittedCandidates;
  const first = evidence.candidates[0]!;
  const explanation =
    count === 1
      ? `This ${first.kind === "delete" ? "removed" : "context"} line matches only the beginning of source line ${first.line} in ${input}; the source line continues at column ${first.column}.`
      : `Patch lines match only prefixes at ${count} candidate spans in ${input}; the source lines continue. No candidate was selected.`;
  return `${explanation} Include the complete source line, or use source_edit for exact substring replacement.`;
}

/** Evidence only: one proper prefix, with every other old line exact. Never applies a hunk. */
function partialLinePrefixes(
  lines: readonly string[],
  hunk: ParsedHunk,
  oldLines: readonly string[],
  from: number,
): PatchPartialLinePrefixes | undefined {
  if (oldLines.length === 0 || oldLines.length > lines.length) return undefined;
  const candidates: PatchPartialLinePrefix[] = [];
  const kinds = hunk.lines.filter((line) => line.kind !== "add");
  let count = 0;
  const last = lines.length - oldLines.length;
  for (let start = from; start <= last; start += 1) {
    if (hunk.endOfFile && start !== last) continue;
    let partial: number | undefined;
    let compatible = true;
    for (let offset = 0; offset < oldLines.length; offset += 1) {
      const old = oldLines[offset]!;
      const actual = lines[start + offset]!;
      if (old === actual) continue;
      if (partial !== undefined || old.trim().length === 0 || !actual.startsWith(old)) {
        compatible = false;
        break;
      }
      partial = offset;
    }
    if (!compatible || partial === undefined) continue;
    count += 1;
    if (candidates.length === 3) continue;
    const actual = lines[start + partial]!;
    const boundary = oldLines[partial]!.length;
    let left = Math.max(0, boundary - 32);
    let right = Math.min(actual.length, boundary + 64);
    // Keep bounded evidence valid Unicode when a crop falls inside a surrogate pair.
    if (left > 0 && /[\uDC00-\uDFFF]/u.test(actual[left]!)) left += 1;
    if (right < actual.length && /[\uDC00-\uDFFF]/u.test(actual[right]!)) right -= 1;
    candidates.push(
      Object.freeze({
        oldLine: partial,
        kind: kinds[partial]!.kind as "context" | "delete",
        line: start + partial + 1,
        column: boundary + 1,
        text: actual.slice(left, right),
        startColumn: left + 1,
        endColumn: right + 1,
      }),
    );
  }
  return count === 0
    ? undefined
    : Object.freeze({
        candidates: Object.freeze(candidates),
        omittedCandidates: count - candidates.length,
        repair: "include-full-line-or-use-source-edit",
      });
}

function overlap(
  path: string,
  firstHunk: number,
  secondHunk: number,
  input: PatchMatchInputV1,
): PatchPreparationFailureV1 {
  return failure(
    "matching",
    Object.freeze({
      code: "KST_PATCH_HUNKS_OVERLAP",
      fault: "user",
      message: "patch hunks claim overlapping original source spans",
      file: path,
      repair: Object.freeze({
        id: "separate-overlapping-patch-hunks",
        params: Object.freeze({ path, firstHunk, secondHunk, mode: "original" }),
      }),
    }),
    { mode: "original", path, hunk: secondHunk, input },
  );
}

export function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function isPortablePath(path: string): boolean {
  return isPortableLogicalPath(path);
}

function isSelectedTypeScriptPath(path: string): boolean {
  return isCanonicalProjectModulePath(path);
}

export function selectedPathFailure(path: string): PatchUnsupportedSourceReasonV1 | undefined {
  if (path.length === 0 || path.trim() !== path) return "invalid-path";
  if (path.endsWith("/")) return "directory";
  if (path === ".karst" || path.startsWith(".karst/")) return "reserved-path";
  if (!isPortablePath(path)) {
    return path.startsWith("/") ||
      path.includes("\\") ||
      path.split("/").some((part) => part === "." || part === "..")
      ? "path-escape"
      : "invalid-path";
  }
  if (isSelectedTypeScriptPath(path)) return undefined;
  if (path.endsWith(".css") && !path.endsWith(".module.css")) return undefined;
  return "unsupported-source-kind";
}

export function compareCanonicalPath(left: string, right: string): number {
  const leftBytes = ENCODER.encode(left);
  const rightBytes = ENCODER.encode(right);
  const shared = Math.min(leftBytes.length, rightBytes.length);
  for (let index = 0; index < shared; index += 1) {
    const difference = leftBytes[index]! - rightBytes[index]!;
    if (difference !== 0) return difference;
  }
  return leftBytes.length - rightBytes.length;
}

/** A file header as an Update File's hunks read it: only trailing whitespace is trimmed. */
export function isSectionHeader(line: string): boolean {
  line = line.trimEnd();
  return (
    line.startsWith(PATCH_ENVELOPE_TOKENS_V1.addFile) ||
    line.startsWith(PATCH_ENVELOPE_TOKENS_V1.updateFile) ||
    line.startsWith(PATCH_ENVELOPE_TOKENS_V1.deleteFile)
  );
}

export function isHunkHeader(line: string): boolean {
  line = line.trimEnd();
  return (
    line === PATCH_ENVELOPE_TOKENS_V1.hunk || line.startsWith(PATCH_ENVELOPE_TOKENS_V1.namedHunk)
  );
}

function sectionPaths(section: ParsedSection): readonly string[] {
  return section.operation === "replace" && section.moveTo !== undefined
    ? [section.path, section.moveTo]
    : [section.path];
}

/** A header or Move to line naming a path: its line index and the token before the path. */
interface PathLine {
  readonly index: number;
  readonly prefix: string;
}

function parseEnvelopeLines(lines: readonly string[]):
  | {
      readonly ok: true;
      readonly mode: PatchEnvelopeModeV1;
      readonly sections: readonly ParsedSection[];
      readonly pathLines: readonly PathLine[];
    }
  | PatchPreparationFailureV1 {
  if (
    lines[0] !== PATCH_ENVELOPE_TOKENS_V1.begin ||
    lines[lines.length - 1] !== PATCH_ENVELOPE_TOKENS_V1.end
  ) {
    return malformed("envelope-marker", "patch must have exact begin and end markers");
  }
  const sections: ParsedSection[] = [];
  const pathLines: PathLine[] = [];
  const paths = new Set<string>();
  const claimPath = (
    path: string,
    mode: PatchEnvelopeModeV1,
  ): PatchPreparationFailureV1 | undefined => {
    const pathBytes = ENCODER.encode(path).length;
    if (pathBytes > PATCH_LIMITS_V1.pathUtf8Bytes) {
      return resource("path-utf8-bytes", PATCH_LIMITS_V1.pathUtf8Bytes, pathBytes, { mode });
    }
    const pathFailure = selectedPathFailure(path);
    if (pathFailure !== undefined) return unsupported(path, pathFailure, { mode });
    paths.add(path);
    if (paths.size > PATCH_LIMITS_V1.fileOperations) {
      return resource("file-operations", PATCH_LIMITS_V1.fileOperations, paths.size, { mode });
    }
    return undefined;
  };
  let totalHunks = 0;
  let at = 1;
  let mode: PatchEnvelopeModeV1 = "ordered";
  const modePrefix = "*** Mode: ";
  if (lines[at]?.startsWith(modePrefix)) {
    const selected = lines[at]!.slice(modePrefix.length);
    if (selected !== "ordered" && selected !== "original") {
      return malformed("section-shape", "patch mode must be exactly ordered or original", {
        index: at,
      });
    }
    mode = selected;
    at += 1;
  }
  while (at < lines.length - 1) {
    const header = lines[at]!.trim();
    let operation: ParsedSection["operation"];
    let prefix: string;
    if (header.startsWith(PATCH_ENVELOPE_TOKENS_V1.addFile)) {
      operation = "create";
      prefix = PATCH_ENVELOPE_TOKENS_V1.addFile;
    } else if (header.startsWith(PATCH_ENVELOPE_TOKENS_V1.updateFile)) {
      operation = "replace";
      prefix = PATCH_ENVELOPE_TOKENS_V1.updateFile;
    } else if (header.startsWith(PATCH_ENVELOPE_TOKENS_V1.deleteFile)) {
      operation = "delete";
      prefix = PATCH_ENVELOPE_TOKENS_V1.deleteFile;
    } else {
      return malformed(
        "section-shape",
        header === PATCH_ENVELOPE_TOKENS_V1.begin
          ? "duplicate begin marker; expected a file header"
          : "patch section header is malformed",
        { index: at },
        {
          mode,
        },
      );
    }
    const path = header.slice(prefix.length);
    const pathFailure = claimPath(path, mode);
    if (pathFailure !== undefined) return pathFailure;
    pathLines.push(Object.freeze({ index: at, prefix }));
    if (sections.length >= PATCH_LIMITS_V1.fileOperations) {
      return resource("file-operations", PATCH_LIMITS_V1.fileOperations, sections.length + 1, {
        mode,
      });
    }
    at += 1;

    if (operation === "delete") {
      sections.push(Object.freeze({ operation, path }));
      continue;
    }
    if (operation === "create") {
      const body: string[] = [];
      while (at < lines.length - 1 && !isSectionHeader(lines[at]!.trim())) {
        const line = lines[at]!;
        if (!line.startsWith(PATCH_ENVELOPE_TOKENS_V1.addPrefix)) {
          return malformed(
            "section-shape",
            "Add File body lines must begin with +",
            { index: at },
            {
              mode,
            },
          );
        }
        body.push(line.slice(1));
        at += 1;
      }
      sections.push(
        Object.freeze({
          operation,
          path,
          targetSource: body.length === 0 ? "" : `${body.join("\n")}\n`,
        }),
      );
      continue;
    }

    let moveTo: string | undefined;
    if (lines[at]?.startsWith(PATCH_ENVELOPE_TOKENS_V1.moveTo)) {
      moveTo = lines[at]!.trimEnd().slice(PATCH_ENVELOPE_TOKENS_V1.moveTo.length);
      const moveFailure = claimPath(moveTo, mode);
      if (moveFailure !== undefined) return moveFailure;
      pathLines.push(Object.freeze({ index: at, prefix: PATCH_ENVELOPE_TOKENS_V1.moveTo }));
      if (moveTo === path) {
        return malformed(
          "operation-precondition",
          "Move to must name a different path",
          {
            field: path,
          },
          { mode },
        );
      }
      at += 1;
    }
    const hunks: ParsedHunk[] = [];
    while (at < lines.length - 1 && !isSectionHeader(lines[at]!)) {
      if (!isHunkHeader(lines[at]!) && hunks.length > 0) {
        return malformed(
          "hunk-shape",
          "Update File requires @@ or @@ context hunk markers",
          { index: at },
          {
            mode,
          },
        );
      }
      const contexts: string[] = [];
      if (isHunkHeader(lines[at]!)) {
        const marker = lines[at]!.trimEnd();
        if (marker !== PATCH_ENVELOPE_TOKENS_V1.hunk) {
          const context = marker.slice(PATCH_ENVELOPE_TOKENS_V1.namedHunk.length);
          if (context.length === 0) {
            return malformed(
              "hunk-shape",
              "named hunk context must be nonempty",
              { index: at },
              { mode },
            );
          }
          contexts.push(context);
        }
        at += 1;
      }
      const hunkLines: ParsedHunkLine[] = [];
      let endOfFile = false;
      while (at < lines.length - 1 && !isHunkHeader(lines[at]!) && !isSectionHeader(lines[at]!)) {
        const line = lines[at]!;
        if (line.trimEnd() === PATCH_ENVELOPE_TOKENS_V1.endOfFile) {
          endOfFile = true;
          at += 1;
          while (at < lines.length - 1 && lines[at]!.trim().length === 0) at += 1;
          break;
        }
        const prefixChar = line[0];
        const kind =
          line.length === 0 || prefixChar === PATCH_ENVELOPE_TOKENS_V1.contextPrefix
            ? "context"
            : prefixChar === PATCH_ENVELOPE_TOKENS_V1.deletePrefix
              ? "delete"
              : prefixChar === PATCH_ENVELOPE_TOKENS_V1.addPrefix
                ? "add"
                : undefined;
        if (kind === undefined) {
          return malformed(
            "hunk-shape",
            "hunk lines require one exact context/delete/add prefix",
            {
              index: at,
            },
            { mode },
          );
        }
        hunkLines.push(Object.freeze({ kind, text: line.slice(1) }));
        at += 1;
      }
      if (hunkLines.length === 0) {
        return malformed(
          "hunk-shape",
          "each hunk requires at least one source line",
          {
            index: totalHunks,
          },
          { mode },
        );
      }
      hunks.push(
        Object.freeze({
          index: totalHunks,
          contexts: Object.freeze(contexts),
          endOfFile,
          lines: Object.freeze(hunkLines),
        }),
      );
      totalHunks += 1;
      if (totalHunks > PATCH_LIMITS_V1.updateHunks) {
        return resource("update-hunks", PATCH_LIMITS_V1.updateHunks, totalHunks, { mode });
      }
    }
    if (hunks.length === 0) {
      return malformed(
        "hunk-shape",
        "Update File requires at least one hunk",
        {
          field: path,
        },
        { mode },
      );
    }
    sections.push(
      Object.freeze({
        operation,
        path,
        ...(moveTo === undefined ? {} : { moveTo }),
        hunks: Object.freeze(hunks),
      }),
    );
  }
  if (sections.length === 0) {
    return malformed("section-shape", "patch requires at least one file section", {}, { mode });
  }
  return Object.freeze({
    ok: true,
    mode,
    sections: Object.freeze(sections),
    pathLines: Object.freeze(pathLines),
  });
}

function sourceLines(source: string):
  | {
      readonly ok: true;
      readonly eol: "\n" | "\r\n";
      readonly terminal: boolean;
      readonly lines: readonly string[];
    }
  | PatchPreparationFailureV1 {
  let hasLf = false;
  let hasCrLf = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (char === "\r") {
      if (source[index + 1] !== "\n") {
        return malformed("line-ending", "updated source contains a bare carriage return");
      }
      hasCrLf = true;
      index += 1;
    } else if (char === "\n") {
      hasLf = true;
    }
  }
  if (hasLf && hasCrLf) {
    return malformed("line-ending", "updated source contains mixed LF and CRLF line endings");
  }
  const eol = hasCrLf ? "\r\n" : "\n";
  const terminal = source.endsWith(eol);
  if (source.length === 0)
    return Object.freeze({ ok: true, eol, terminal, lines: Object.freeze([]) });
  const rows = source.split(eol);
  if (terminal) rows.pop();
  return Object.freeze({ ok: true, eol, terminal, lines: Object.freeze(rows) });
}

function occurrences(haystack: readonly string[], needle: readonly string[]): readonly number[] {
  if (needle.length === 0 || needle.length > haystack.length) return Object.freeze([]);
  const found: number[] = [];
  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    if (needle.every((line, offset) => haystack[start + offset] === line)) found.push(start);
  }
  return Object.freeze(found);
}

function matchHunk(
  path: string,
  lines: readonly string[],
  hunk: ParsedHunk,
  position: number,
  oldLines: readonly string[],
  mode: PatchEnvelopeModeV1,
  input: PatchMatchInputV1,
  matchInputs: AuthoringMatchInputSpelling,
): { readonly ok: true; readonly start: number } | PatchPreparationFailureV1 {
  let after = 0;
  for (const context of hunk.contexts) {
    const found = occurrences(lines, [context]).filter((start) => start >= after);
    if (found.length !== 1)
      return contextMismatch(path, hunk.index, mode, input, found, matchInputs);
    after = found[0]! + 1;
  }
  const found =
    oldLines.length === 0
      ? [lines.length]
      : occurrences(lines, oldLines).filter(
          (start) =>
            start >= after && (!hunk.endOfFile || start + oldLines.length === lines.length),
        );
  if (found.length !== 1)
    return contextMismatch(
      path,
      hunk.index,
      mode,
      input,
      found,
      matchInputs,
      found.length === 0 ? partialLinePrefixes(lines, hunk, oldLines, after) : undefined,
      found.length === 0 && !hunk.endOfFile
        ? { position, beforeWindow: beforeWindow(lines, oldLines, after, "context") }
        : undefined,
    );
  return { ok: true, start: found[0]! };
}

function lineRenderedBytes(text: string, hasTerminator: boolean, eol: "\n" | "\r\n"): number {
  return ENCODER.encode(text).length + (hasTerminator ? eol.length : 0);
}

// Adapted from OpenAI Codex seek_sequence/file_update, NormalizeToLf mode (Apache-2.0); modified by Karst.
function seekPatchSequence(
  lines: readonly string[],
  pattern: readonly string[],
  start: number,
  endOfFile: boolean,
): number | undefined {
  if (pattern.length === 0) return start;
  if (pattern.length > lines.length) return undefined;
  const from = endOfFile ? lines.length - pattern.length : start;
  const normalize = (line: string): string =>
    line
      .trim()
      .replace(/[\u2010-\u2015\u2212]/gu, "-")
      .replace(/[\u2018-\u201b]/gu, "'")
      .replace(/[\u201c-\u201f]/gu, '"')
      .replace(/[\u00a0\u2002-\u200a\u202f\u205f\u3000]/gu, " ");
  for (const compare of [
    (line: string) => line,
    (line: string) => line.trimEnd(),
    (line: string) => line.trim(),
    normalize,
  ]) {
    for (let at = from; at <= lines.length - pattern.length; at += 1) {
      if (pattern.every((line, offset) => compare(line) === compare(lines[at + offset]!)))
        return at;
    }
  }
  return undefined;
}

function applyOrderedUpdate(
  path: string,
  original: string,
  hunks: readonly ParsedHunk[],
  input: PatchMatchInputV1,
  matchInputs: AuthoringMatchInputSpelling,
):
  | { readonly ok: true; readonly targetSource: string; readonly changedUtf8Bytes: number }
  | PatchPreparationFailureV1 {
  const lines = original.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const replacements: { start: number; length: number; lines: readonly string[] }[] = [];
  let cursor = 0;
  let changedUtf8Bytes = 0;
  /** Where the previous hunk starts, when it set the window. */
  const previousStart = (after: PatchBeforeWindow["after"]) =>
    after === "previous-hunk" ? replacements.at(-1)?.start : undefined;
  for (const [position, hunk] of hunks.entries()) {
    // What set `cursor`, where this hunk's search window starts.
    let after: PatchBeforeWindow["after"] = "previous-hunk";
    for (const context of hunk.contexts) {
      const at = seekPatchSequence(lines, [context], cursor, false);
      if (at === undefined) {
        return contextMismatch(path, hunk.index, "ordered", input, [], matchInputs, undefined, {
          position,
          beforeWindow: beforeWindow(lines, [context], cursor, after, previousStart(after)),
        });
      }
      cursor = at + 1;
      after = "context";
    }
    let oldLines = hunk.lines.filter((line) => line.kind !== "add").map((line) => line.text);
    let nextLines = hunk.lines.filter((line) => line.kind !== "delete").map((line) => line.text);
    let start: number | undefined;
    if (oldLines.length === 0) {
      start = lines.at(-1) === "" ? lines.length - 1 : lines.length;
    } else {
      start = seekPatchSequence(lines, oldLines, cursor, hunk.endOfFile);
      if (start === undefined && oldLines.at(-1) === "") {
        oldLines = oldLines.slice(0, -1);
        if (nextLines.at(-1) === "") nextLines = nextLines.slice(0, -1);
        start = seekPatchSequence(lines, oldLines, cursor, hunk.endOfFile);
      }
      if (start !== undefined) cursor = start + oldLines.length;
    }
    if (start === undefined) {
      return contextMismatch(
        path,
        hunk.index,
        "ordered",
        input,
        [],
        matchInputs,
        partialLinePrefixes(
          lines,
          hunk,
          oldLines,
          hunk.endOfFile ? lines.length - oldLines.length : cursor,
        ),
        hunk.endOfFile
          ? undefined
          : {
              position,
              beforeWindow: beforeWindow(lines, oldLines, cursor, after, previousStart(after)),
            },
      );
    }
    for (let offset = 0; offset < oldLines.length; offset += 1) {
      const index = start + offset;
      changedUtf8Bytes += lineRenderedBytes(
        lines[index]!,
        index < lines.length - 1 || original.endsWith("\n"),
        "\n",
      );
    }
    changedUtf8Bytes += ENCODER.encode(
      nextLines.join("\n") + (nextLines.length > 0 ? "\n" : ""),
    ).length;
    if (changedUtf8Bytes > PATCH_LIMITS_V1.changedUtf8Bytes) {
      return resource("changed-utf8-bytes", PATCH_LIMITS_V1.changedUtf8Bytes, changedUtf8Bytes, {
        kind: "matching",
        mode: "ordered",
      });
    }
    replacements.push({ start, length: oldLines.length, lines: nextLines });
  }
  const target = [...lines];
  for (const row of replacements.sort((a, b) => a.start - b.start).reverse()) {
    target.splice(row.start, row.length, ...row.lines);
  }
  if (target.at(-1) !== "") target.push("");
  return { ok: true, targetSource: target.join("\n"), changedUtf8Bytes };
}

function applyUpdate(
  path: string,
  original: string,
  hunks: readonly ParsedHunk[],
  mode: PatchEnvelopeModeV1,
  input: PatchMatchInputV1,
  matchInputs: AuthoringMatchInputSpelling,
):
  | {
      readonly ok: true;
      readonly targetSource: string;
      readonly changedUtf8Bytes: number;
      readonly originMap?: readonly [
        AuthoredSourceOriginSegmentV1,
        ...AuthoredSourceOriginSegmentV1[],
      ];
    }
  | PatchPreparationFailureV1 {
  if (mode === "ordered") return applyOrderedUpdate(path, original, hunks, input, matchInputs);
  const classified = sourceLines(original);
  if (!classified.ok) {
    return malformed(
      "line-ending",
      "updated source has invalid line endings",
      {},
      {
        kind: "matching",
        mode,
        path,
        input,
      },
    );
  }
  const matched: MatchedHunk[] = [];
  for (const [position, hunk] of hunks.entries()) {
    const oldLines = hunk.lines.filter((line) => line.kind !== "add").map((line) => line.text);
    const nextLines = hunk.lines.filter((line) => line.kind !== "delete").map((line) => line.text);
    const match = matchHunk(
      path,
      classified.lines,
      hunk,
      position,
      oldLines,
      mode,
      input,
      matchInputs,
    );
    if (!match.ok) return match;
    matched.push(Object.freeze({ hunk, start: match.start, oldLines, nextLines }));
  }
  const ordered = [...matched].sort((left, right) => left.start - right.start);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1]!;
    const current = ordered[index]!;
    if (current.start < previous.start + previous.oldLines.length) {
      return overlap(
        path,
        Math.min(previous.hunk.index, current.hunk.index),
        Math.max(previous.hunk.index, current.hunk.index),
        input,
      );
    }
  }

  let changedUtf8Bytes = 0;
  for (const row of matched) {
    let oldOffset = 0;
    for (const line of row.hunk.lines) {
      if (line.kind !== "add") {
        const sourceIndex = row.start + oldOffset;
        if (line.kind === "delete") {
          changedUtf8Bytes += lineRenderedBytes(
            line.text,
            sourceIndex < classified.lines.length - 1 || classified.terminal,
            classified.eol,
          );
        }
        oldOffset += 1;
      }
    }
  }

  const targetLines = [...classified.lines];
  const addedLines = targetLines.map(() => false);
  for (const row of [...matched].sort((left, right) => right.start - left.start)) {
    targetLines.splice(row.start, row.oldLines.length, ...row.nextLines);
    addedLines.splice(
      row.start,
      row.oldLines.length,
      ...row.hunk.lines.filter((line) => line.kind !== "delete").map((line) => line.kind === "add"),
    );
  }
  for (let index = 0; index < targetLines.length; index += 1) {
    if (!addedLines[index]) continue;
    changedUtf8Bytes += lineRenderedBytes(
      targetLines[index]!,
      index < targetLines.length - 1 || classified.terminal,
      classified.eol,
    );
  }
  const joined = targetLines.join(classified.eol);
  const targetSource = classified.terminal ? `${joined}${classified.eol}` : joined;
  const lineOffsets = (
    lines: readonly string[],
    terminal: boolean,
    eol: "\n" | "\r\n",
  ): readonly number[] => {
    const offsets = [0];
    for (let index = 0; index < lines.length; index += 1) {
      const hasTerminator = index < lines.length - 1 || terminal;
      offsets.push(offsets.at(-1)! + lines[index]!.length + (hasTerminator ? eol.length : 0));
    }
    return offsets;
  };
  const nextClassified = sourceLines(targetSource);
  if (!nextClassified.ok) throw new TypeError("patch constructed invalid line endings");
  const previousOffsets = lineOffsets(classified.lines, classified.terminal, classified.eol);
  const nextOffsets = lineOffsets(
    nextClassified.lines,
    nextClassified.terminal,
    nextClassified.eol,
  );
  const origins: AuthoredSourceOriginSegmentV1[] = [];
  let previousCursor = 0;
  let nextCursor = 0;
  let lineDelta = 0;
  for (const row of ordered) {
    const previousStart = previousOffsets[row.start]!;
    const previousEnd = previousOffsets[row.start + row.oldLines.length]!;
    const nextLine = row.start + lineDelta;
    const nextStart = nextOffsets[nextLine]!;
    const nextEnd = nextOffsets[nextLine + row.nextLines.length]!;
    if (previousCursor < previousStart) {
      origins.push(
        Object.freeze({
          previous: Object.freeze({ modulePath: path, start: previousCursor, end: previousStart }),
          next: Object.freeze({ modulePath: path, start: nextCursor, end: nextStart }),
        }),
      );
    }
    previousCursor = previousEnd;
    nextCursor = nextEnd;
    lineDelta += row.nextLines.length - row.oldLines.length;
  }
  if (previousCursor < original.length) {
    origins.push(
      Object.freeze({
        previous: Object.freeze({ modulePath: path, start: previousCursor, end: original.length }),
        next: Object.freeze({ modulePath: path, start: nextCursor, end: targetSource.length }),
      }),
    );
  }
  return Object.freeze({
    ok: true,
    targetSource,
    changedUtf8Bytes,
    ...(origins.length === 0
      ? {}
      : {
          originMap: Object.freeze(origins) as readonly [
            AuthoredSourceOriginSegmentV1,
            ...AuthoredSourceOriginSegmentV1[],
          ],
        }),
  });
}

function sourceUnitChangeFromDelta(
  operation: ProspectiveSourceDeltaOperationV1,
): SourceUnitChangeV1 {
  if (operation.operation === "create") {
    return {
      operation: "create-source-unit",
      path: operation.path,
      source: Uint8Array.from(ENCODER.encode(operation.targetSource)),
    };
  }
  if (operation.operation === "delete") {
    return {
      operation: "remove-source-unit",
      path: operation.path,
      expectedContentHash: operation.expectedSourceContentHash,
    };
  }
  return {
    operation: "replace-source-unit",
    path: operation.path,
    expectedContentHash: operation.expectedSourceContentHash,
    source: Uint8Array.from(ENCODER.encode(operation.targetSource)),
  };
}

/**
 * Lower one already-applied per-path delta to one service Source Change.
 * Callers resolve every hunk against the same bound basis first; this function
 * does not parse Patch Envelope grammar or assemble a complete source population.
 */
export function lowerPatchSourceDeltaToSourceChangeV1(
  delta: ProspectiveSourceDeltaV1,
): SourceChangeV1 {
  if (delta.revision !== 1 || !Array.isArray(delta.operations) || delta.operations.length === 0) {
    throw new TypeError("patch delta cannot lower to a Source Change");
  }
  const originMaps = delta.operations.flatMap((operation) =>
    operation.operation === "replace" && operation.originMap !== undefined
      ? [operation.originMap]
      : [],
  );
  return canonicalSourceChangeV1({
    kind: "source-change",
    version: 1,
    changes: delta.operations.map(sourceUnitChangeFromDelta),
    ...(originMaps.length === 0 ? {} : { originMaps }),
  });
}

function sourceChangeFromDelta(
  delta: ProspectiveSourceDeltaV1,
): { readonly ok: true; readonly sourceChange: SourceChangeV1 } | PatchPreparationFailureV1 {
  try {
    return Object.freeze({
      ok: true as const,
      sourceChange: lowerPatchSourceDeltaToSourceChangeV1(delta),
    });
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) {
      return malformed("operation-precondition", "patch cannot lower to one Source Change");
    }
    throw error;
  }
}

/**
 * A refusal when an added line (an Add File body or a hunk's `+` line) holds a control character
 * other than tab, LF and CR, at its line:column in `patch` as sent (blank lines and a heredoc
 * line before the envelope count); context and deleted lines are not written. The envelope
 * parsed, so every `+` line belongs to the section header before it.
 */
function addedControlCharacter(
  patch: string,
  lines: readonly string[],
  mode: PatchEnvelopeModeV1,
): PatchPreparationFailureV1 | undefined {
  let path = "";
  for (const [index, line] of lines.entries()) {
    if (isSectionHeader(line)) {
      const header = line.trim();
      path = header.slice(header.indexOf(": ") + 2);
      continue;
    }
    if (!line.startsWith(PATCH_ENVELOPE_TOKENS_V1.addPrefix)) continue;
    const found = sourceControlCharacterV1(line);
    if (found === undefined) continue;
    // The envelope's first line is its begin token, wherever the sent text has it.
    const before = patch.slice(0, patch.indexOf(PATCH_ENVELOPE_TOKENS_V1.begin));
    const at = { ...found, line: before.split("\n").length + index };
    return malformed(
      "control-character",
      boundedDiagnosticMessageV1(
        sourceControlCharacterMessageV1(`Added text for ${path}`, at, " of the patch"),
        sourceControlCharacterMessageV1("Added text", at, " of the patch"),
      ),
      { field: "patch", index },
      { mode },
    );
  }
  return undefined;
}

/** A heredoc wrapper's first line; its last line ends with `EOF`. */
export const PATCH_HEREDOC_OPENERS: readonly string[] = ["<<EOF", "<<'EOF'", '<<"EOF"'];
/** The envelope's lines as the grammar reads them: trimmed, without a heredoc wrapper. */
function envelopeLines(patch: string): string[] {
  let body = patch.trim();
  let lines = body.split(/\r?\n/u);
  if (
    PATCH_HEREDOC_OPENERS.includes(lines[0]!) &&
    lines.at(-1)!.endsWith("EOF") &&
    lines.length >= 4
  ) {
    body = lines.slice(1, -1).join("\n").trim();
    lines = body.split("\n");
  }
  lines[0] = lines[0]!.trim();
  lines[lines.length - 1] = lines.at(-1)!.trim();
  return lines;
}

/**
 * The same envelope with every path its file headers and Move to lines name mapped through
 * `rebase`; every other line keeps its text (an unnamed ephemeral create).
 * The envelope must parse.
 */
export function rebasePatchEnvelopePathsV1(
  patch: string,
  rebase: (path: string) => string,
): string {
  const lines = envelopeLines(patch);
  const parsed = parseEnvelopeLines(lines);
  if (!parsed.ok) throw new TypeError("only a parsed patch envelope can be rebased");
  for (const { index, prefix } of parsed.pathLines) {
    const line =
      prefix === PATCH_ENVELOPE_TOKENS_V1.moveTo ? lines[index]!.trimEnd() : lines[index]!.trim();
    lines[index] = `${prefix}${rebase(line.slice(prefix.length))}`;
  }
  return `${lines.join("\n")}\n`;
}

/** Parsed once by the tool surface before the host reads only the named accepted paths. */
export interface ParsedPatchEnvelopeV1 {
  readonly mode: PatchEnvelopeModeV1;
  readonly sections: readonly ParsedSection[];
  readonly paths: readonly [string, ...string[]];
  readonly canonicalIntent: Uint8Array;
}

export function parsePatchEnvelopeV1(
  patch: string,
): { readonly ok: true; readonly value: ParsedPatchEnvelopeV1 } | PatchPreparationFailureV1 {
  if (hasUnpairedSurrogate(patch)) {
    return malformed("unpaired-surrogate", "patch contains an unpaired UTF-16 surrogate", {
      field: "patch",
    });
  }
  const canonicalIntent = ENCODER.encode(patch);
  if (canonicalIntent.length > PATCH_LIMITS_V1.envelopeUtf8Bytes) {
    return resource(
      "envelope-utf8-bytes",
      PATCH_LIMITS_V1.envelopeUtf8Bytes,
      canonicalIntent.length,
    );
  }
  const lines = envelopeLines(patch);
  const parsed = parseEnvelopeLines(lines);
  if (!parsed.ok) return parsed;
  const control = addedControlCharacter(patch, lines, parsed.mode);
  if (control !== undefined) return control;

  // The successor source boundary has a stricter segment limit than the patch
  // grammar. Refuse before history reads, with typed path repair metadata.
  const paths = [...new Set(parsed.sections.flatMap(sectionPaths))];
  for (const path of paths) {
    const bytes = ENCODER.encode(path).length;
    if (bytes > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathUtf8Bytes) {
      return resource(
        "path-utf8-bytes",
        ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathUtf8Bytes,
        bytes,
        { mode: parsed.mode },
      );
    }
    if (path.split("/").length > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathSegments) {
      return unsupported(path, "invalid-path", { mode: parsed.mode });
    }
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      mode: parsed.mode,
      sections: parsed.sections,
      paths: Object.freeze(paths.sort(compareCanonicalPath)) as readonly [string, ...string[]],
      get canonicalIntent() {
        return Uint8Array.from(canonicalIntent);
      },
    }),
  });
}

export type PreparePatchSourceChangeResultV1 =
  | {
      readonly ok: true;
      readonly value: PreparedPatchSourceChangeV1 | UnchangedPatchSourceChangeV1;
    }
  | PatchPreparationFailureV1;

export interface PatchAcceptedSourceFileV1 extends ProjectSourceFile {
  /** Proven raw-byte hash returned by the bound history read. */
  readonly contentHash: `b3:${string}`;
}

/**
 * Lower against exactly the requested path subset; absent rows mean absent
 * paths.
 *
 * `matchInputs` is the match-input spelling the bound lifecycle revision
 * registered, and it has no default: a revision-3 registration that forgot it
 * would otherwise emit revision-2 `accepted | draft` repair params, which the
 * revision-3 result owner rejects on the most common refusal there is.
 */
export async function prepareParsedPatchSourceChangeV1(
  parsed: ParsedPatchEnvelopeV1,
  acceptedSource: readonly PatchAcceptedSourceFileV1[],
  matchInputs: AuthoringMatchInputSpelling,
): Promise<PreparePatchSourceChangeResultV1> {
  const accepted = new Map<string, PatchAcceptedSourceFileV1>();
  const requested = new Set(parsed.paths);
  for (const file of acceptedSource) {
    if (!requested.has(file.path) || !SOURCE_CONTENT_HASH.test(file.contentHash)) {
      throw new TypeError(
        "bound patch source read returned an unrequested path or invalid content hash",
      );
    }
    if (accepted.has(file.path)) {
      return malformed(
        "operation-precondition",
        "accepted source contains a duplicate path",
        {
          field: file.path,
        },
        { kind: "matching", mode: parsed.mode, path: file.path },
      );
    }
    accepted.set(file.path, file);
  }

  const current = new Map([...accepted].map(([path, file]) => [path, file.source]));
  const origins = new Map<
    string,
    readonly [AuthoredSourceOriginSegmentV1, ...AuthoredSourceOriginSegmentV1[]]
  >();
  let changedUtf8Bytes = 0;
  for (const section of parsed.sections) {
    const previous = current.get(section.path);
    origins.delete(section.path);
    if (section.operation === "create") {
      changedUtf8Bytes +=
        ENCODER.encode(section.targetSource).length +
        (previous === undefined ? 0 : ENCODER.encode(previous).length);
      current.set(section.path, section.targetSource);
    } else {
      if (previous === undefined) {
        return unsupported(section.path, "missing-source", {
          kind: "matching",
          mode: parsed.mode,
          input: "patch-scratch",
        });
      }
      if (section.operation === "delete") {
        changedUtf8Bytes += ENCODER.encode(previous).length;
        current.delete(section.path);
      } else {
        const applied = applyUpdate(
          section.path,
          previous,
          section.hunks,
          parsed.mode,
          accepted.get(section.path)?.source === previous ? "working-draft" : "patch-scratch",
          matchInputs,
        );
        if (!applied.ok) return applied;
        changedUtf8Bytes += applied.changedUtf8Bytes;
        if (section.moveTo !== undefined) {
          changedUtf8Bytes +=
            ENCODER.encode(previous).length + ENCODER.encode(applied.targetSource).length;
          const destination = current.get(section.moveTo);
          if (destination !== undefined) changedUtf8Bytes += ENCODER.encode(destination).length;
          current.delete(section.path);
          current.set(section.moveTo, applied.targetSource);
          origins.delete(section.moveTo);
        } else {
          current.set(section.path, applied.targetSource);
          if (applied.originMap !== undefined && accepted.get(section.path)?.source === previous) {
            origins.set(section.path, applied.originMap);
          }
        }
      }
    }
    if (changedUtf8Bytes > PATCH_LIMITS_V1.changedUtf8Bytes) {
      return resource("changed-utf8-bytes", PATCH_LIMITS_V1.changedUtf8Bytes, changedUtf8Bytes, {
        kind: "matching",
        mode: parsed.mode,
      });
    }
  }
  const operations: ProspectiveSourceDeltaOperationV1[] = [];
  for (const path of parsed.paths) {
    const previous = accepted.get(path);
    const targetSource = current.get(path);
    if (previous?.source === targetSource) continue;
    if (targetSource === undefined) {
      operations.push(
        Object.freeze({
          operation: "delete",
          path,
          expectedSourceContentHash: previous!.contentHash,
        }),
      );
    } else if (previous === undefined) {
      operations.push(Object.freeze({ operation: "create", path, targetSource }));
    } else {
      const originMap = origins.get(path);
      operations.push(
        Object.freeze({
          operation: "replace",
          path,
          targetSource,
          expectedSourceContentHash: previous.contentHash,
          ...(originMap === undefined ? {} : { originMap }),
        }),
      );
    }
  }

  const comparePath = (left: string, right: string): number => {
    const leftBytes = ENCODER.encode(left);
    const rightBytes = ENCODER.encode(right);
    const shared = Math.min(leftBytes.length, rightBytes.length);
    for (let index = 0; index < shared; index += 1) {
      const difference = leftBytes[index]! - rightBytes[index]!;
      if (difference !== 0) return difference;
    }
    return leftBytes.length - rightBytes.length;
  };
  const canonicalOperations = Object.freeze(
    [...operations].sort((left, right) => comparePath(left.path, right.path)),
  );
  const delta = Object.freeze({
    revision: 1 as const,
    operations: canonicalOperations,
  });
  if (canonicalOperations.length === 0) {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        kind: "unchanged",
        addressedPaths: parsed.paths,
        changedUtf8Bytes,
        canonicalIntent: Uint8Array.from(parsed.canonicalIntent),
      }),
    });
  }
  const lowered = sourceChangeFromDelta(delta);
  if (!lowered.ok) return lowered;
  const paths = (operation: ProspectiveSourceDeltaOperationV1["operation"]) =>
    Object.freeze(
      canonicalOperations.filter((row) => row.operation === operation).map((row) => row.path),
    );
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      kind: "prepared",
      addressedPaths: parsed.paths,
      delta,
      sourceChange: lowered.sourceChange,
      changed: Object.freeze({
        created: paths("create"),
        updated: paths("replace"),
        deleted: paths("delete"),
      }),
      changedUtf8Bytes,
      canonicalIntent: Uint8Array.from(parsed.canonicalIntent),
    }),
  });
}
