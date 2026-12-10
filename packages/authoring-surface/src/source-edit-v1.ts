import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { ACCEPTED_PROJECT_SOURCE_LIMITS_V1 } from "@karst/atlas";

import {
  ownAuthoringDiagnosticV2,
  ownRegisteredAuthoringDiagnostic,
  type AuthoringDiagnosticV2,
  type AuthoringMatchInputSpelling,
} from "./authoring-results-v2.js";
import {
  boundedDiagnosticMessageV1,
  compareCanonicalPath,
  englishOrdinalV1,
  hasUnpairedSurrogate,
  lowerPatchSourceDeltaToSourceChangeV1,
  selectedPathFailure,
  spellPatchMatchInputV1,
  type PatchAcceptedSourceFileV1,
  type PatchEnvelopeModeV1,
  type PatchMatchInputV1,
  type PatchPreflightFailureV1,
  type PreparePatchSourceChangeResultV1,
  type ProspectiveSourceDeltaOperationV1,
  type ProspectiveSourceDeltaV1,
} from "./patch-envelope-v1.js";

import { numberedLineV1 } from "./model-tool-text.js";
import {
  sourceControlCharacterMessageV1,
  sourceControlCharacterV1,
} from "./source-control-characters.js";
import { replacementLocation, replacementMatchContext } from "./replace-match-context.js";

const ENCODER = new TextEncoder();
const SOURCE_CONTENT_HASH = new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`);

export const SOURCE_EDIT_LIMITS_V1 = Object.freeze({
  encodedRequestUtf8Bytes: 2_097_152,
  sourceUtf8Bytes: 262_144,
  fileOperations: 64,
  replacements: 128,
  pathUtf8Bytes: 512,
  changedUtf8Bytes: 524_288,
  matchLocations: 8,
  /** The count failures one refusal names; the call is read no further after the last. */
  refusedReplacements: 8,
} as const);

export type SourceEditModeV1 = "ordered" | "original";
export type SourceEditAxisV1 =
  | "encoded-request-utf8-bytes"
  | "source-utf8-bytes"
  | "file-operations"
  | "replacements"
  | "path-utf8-bytes"
  | "changed-utf8-bytes";

export interface SourceEditReplacementV1 {
  readonly oldText: string;
  readonly newText: string;
  readonly replaceAll?: boolean;
  readonly expectedMatches?: number;
}

/**
 * `write` sets the complete file: it creates an absent path or overwrites an
 * existing one. `replace` edits an existing file with exact literal spans.
 */
export type SourceEditFileV1 =
  | { readonly kind: "write"; readonly path: string; readonly source: string }
  | {
      readonly kind: "replace";
      readonly path: string;
      readonly replacements: readonly [SourceEditReplacementV1, ...SourceEditReplacementV1[]];
    }
  | { readonly kind: "delete"; readonly path: string };

export interface SourceEditRequestV1 {
  readonly mode?: SourceEditModeV1;
  readonly files: readonly [SourceEditFileV1, ...SourceEditFileV1[]];
}

export interface ParsedSourceEditRequestV1 {
  readonly mode: SourceEditModeV1;
  readonly files: readonly [SourceEditFileV1, ...SourceEditFileV1[]];
  readonly paths: readonly [string, ...string[]];
  readonly canonicalIntent: Uint8Array;
}

/**
 * Why Karst skipped a replacement instead of refusing the call (KST_REPLACEMENT_SKIPPED); each has
 * exactly one reading and changes no text. `identical`: its oldText equals its newText.
 * `rewritten` (ordered mode): every match in the starting text lies inside the span of one earlier
 * replacement of the call (`by`), whose newText holds this newText in the match's place.
 * `merged` (ordered mode): it repeats replacement `by` right before it, and the copies are as many
 * as `by`'s matches, so `by` changed every match as one replaceAll. `drafted` (ordered mode): an
 * earlier edit of the working draft made it, where the saved file holds its oldText.
 */
export type ReplacementSkipV1 = "identical" | "rewritten" | "merged" | "drafted";

export interface ReplacementOutcomeV1 {
  readonly path: string;
  readonly replacement: number;
  /** Zero for a skipped replacement. */
  readonly matches: number;
  readonly changed: number;
  readonly skipped?: ReplacementSkipV1;
  /** `rewritten`: the earlier replacement that rewrote every match; `merged`: the copy that changed them. */
  readonly by?: number;
}

/**
 * What a refusal or a skip may read beyond the requested paths: every file of the working draft the
 * call is matched against and, when the draft differs from them, the saved files it is based on.
 * Read only when a replacement fails its count.
 */
export interface SourceEditMatchContextV1 {
  readonly draft: readonly { readonly path: string; readonly source: string }[];
  readonly saved?: readonly { readonly path: string; readonly source: string }[];
}

type SourceEditPreparationFailureV1 = Extract<
  PreparePatchSourceChangeResultV1,
  { readonly ok: false }
>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

interface PreflightFieldsV1 {
  readonly mode?: PatchEnvelopeModeV1;
  readonly path?: string;
  readonly replacement?: number;
  readonly input?: PatchMatchInputV1;
}

/**
 * Build one preflight failure from an already-owned diagnostic. Only KST_REPLACEMENT_MATCH_COUNT_MISMATCH
 * depends on the bound revision's match-input spelling, so only its
 * construction site owns its own diagnostic; every other code here is
 * revision-neutral and goes through `failure`.
 */
function preflightFailure(
  kind: PatchPreflightFailureV1["kind"],
  owned: AuthoringDiagnosticV2,
  fields: PreflightFieldsV1 = {},
): SourceEditPreparationFailureV1 {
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
          ...(fields.replacement === undefined ? {} : { replacement: fields.replacement }),
          ...(fields.input === undefined ? {} : { input: fields.input }),
        });
  return Object.freeze({
    ok: false,
    failure: preflight,
    diagnostics: Object.freeze([owned]),
  }) as SourceEditPreparationFailureV1;
}

function failure(
  kind: PatchPreflightFailureV1["kind"],
  diagnostic: unknown,
  fields: PreflightFieldsV1 = {},
): SourceEditPreparationFailureV1 {
  return preflightFailure(kind, ownAuthoringDiagnosticV2(diagnostic), fields);
}

function malformed(
  reason: "request-shape" | "unpaired-surrogate" | "control-character" | "operation-precondition",
  message: string,
  fields: { readonly field?: string; readonly index?: number } = {},
  context: {
    readonly kind?: PatchPreflightFailureV1["kind"];
    readonly mode?: PatchEnvelopeModeV1;
    readonly path?: string;
    readonly input?: PatchMatchInputV1;
  } = {},
): SourceEditPreparationFailureV1 {
  return failure(
    context.kind ?? "syntax",
    Object.freeze({
      code: "KST_SOURCE_EDIT_REQUEST_INVALID",
      fault: "user",
      message,
      repair: Object.freeze({
        id: "fix-source-edit-request",
        params: Object.freeze({ reason, ...fields }),
      }),
    }),
    { mode: context.mode, path: context.path, input: context.input },
  );
}

function unsupported(
  path: string,
  reason: NonNullable<ReturnType<typeof selectedPathFailure>> | "missing-source",
  context: {
    readonly kind?: PatchPreflightFailureV1["kind"];
    readonly mode?: PatchEnvelopeModeV1;
    readonly input?: PatchMatchInputV1;
    readonly operation?: "replace" | "delete";
  } = {},
): SourceEditPreparationFailureV1 {
  return failure(
    context.kind ?? "syntax",
    Object.freeze({
      code: "KST_SOURCE_PATH_CONFLICT",
      fault: "user",
      message:
        reason === "missing-source"
          ? context.operation === "delete"
            ? `Cannot delete ${JSON.stringify(path)}: source does not exist. Read the current source list and remove this delete operation or select an existing path.`
            : `Cannot replace text in ${JSON.stringify(path)}: source does not exist. Use kind:"write" with the complete source to add a new file, or select an existing path.`
          : `source-edit path is not an addressable selected source: ${reason}`,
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
  axis: SourceEditAxisV1,
  limit: number,
  actual: number,
  context: {
    readonly kind?: PatchPreflightFailureV1["kind"];
    readonly mode?: PatchEnvelopeModeV1;
  } = {},
): SourceEditPreparationFailureV1 {
  return failure(
    context.kind ?? "syntax",
    Object.freeze({
      code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
      fault: "user",
      message: `source-edit exceeds ${axis}: ${actual} > ${limit}`,
      repair: Object.freeze({
        id: "reduce-source-edit-request",
        params: Object.freeze({ axis, limit, actual }),
      }),
    }),
    { mode: context.mode },
  );
}

/** The match locations a refusal message names; the rest stay in `repair.params.locations`. */
const MESSAGE_LOCATIONS = 6;
/** A file this short (in lines) is shown whole beside a zero-match refusal. */
const SHOWN_FILE_LINES = 40;
/** Lines shown on each side of a zero-match refusal's closest text. */
const CLOSEST_RADIUS = 3;
/** The canonical-JSON bytes the shown lines may take, leaving room for the other params. */
const SHOWN_LINES_UTF8_BYTES = 3_000;

/**
 * The first place in `source` where some `length`-unit span of `text` occurs, by rolling hash
 * (mod 2^32) with each hash hit compared exactly; undefined when none does.
 */
function sharedSpan(source: string, text: string, length: number): number | undefined {
  const BASE = 131;
  let power = 1;
  for (let i = 1; i < length; i++) power = Math.imul(power, BASE);
  const roll = (from: string, each: (hash: number, start: number) => boolean) => {
    let hash = 0;
    for (let i = 0; i < from.length; i++) {
      if (i >= length) hash = (hash - Math.imul(from.charCodeAt(i - length), power)) | 0;
      hash = (Math.imul(hash, BASE) + from.charCodeAt(i)) | 0;
      if (i >= length - 1 && each(hash, i - length + 1)) return;
    }
  };
  const spans = new Map<number, number[]>();
  roll(text, (hash, start) => {
    const rows = spans.get(hash);
    if (rows === undefined) spans.set(hash, [start]);
    else rows.push(start);
    return false;
  });
  let found: number | undefined;
  roll(source, (hash, start) => {
    const starts = spans.get(hash);
    if (starts !== undefined) {
      const window = source.slice(start, start + length);
      if (starts.some((at) => text.startsWith(window, at))) found = start;
    }
    return found !== undefined;
  });
  return found;
}

/** The characters of a zero-match oldText searched for its closest text. */
const CLOSEST_PROBE = 4_096;
/** The longest shared span the closest-text search measures. */
const CLOSEST_SPAN = 512;

/**
 * The longest span (up to {@link CLOSEST_SPAN}) that the first {@link CLOSEST_PROBE} characters of
 * a zero-match oldText share with `source`, as its first index and length in `source`. Sharing is
 * monotone in length, so the length is a bisection. Undefined when that span, trimmed of
 * surrounding whitespace, has fewer than four characters, which any file shares.
 */
function closestText(
  source: string,
  oldText: string,
): { readonly index: number; readonly length: number } | undefined {
  const probe = oldText.slice(0, CLOSEST_PROBE);
  let best: { index: number; length: number } | undefined;
  let low = 1;
  let high = Math.min(probe.length, source.length, CLOSEST_SPAN);
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const index = sharedSpan(source, probe, middle);
    if (index === undefined) high = middle - 1;
    else {
      best = { index, length: middle };
      low = middle + 1;
    }
  }
  return best === undefined || source.slice(best.index, best.index + best.length).trim().length < 4
    ? undefined
    : best;
}

/**
 * Numbered lines (`source_read` spelling) of `source` from `first` to `last`, each cropped around
 * `column` to `width` characters with … marking cropped text, or undefined when they do not fit
 * {@link SHOWN_LINES_UTF8_BYTES}.
 */
function shownLines(
  rows: readonly string[],
  first: number,
  last: number,
  column: number,
  width: number,
): readonly string[] | undefined {
  const lines: string[] = [];
  for (let number = first; number <= last; number++) {
    const full = rows[number - 1]!;
    let begin = Math.max(0, Math.min(column - 1 - Math.floor(width / 2), full.length - width));
    let stop = Math.min(full.length, begin + width);
    // A cropped boundary must not split a scalar into an unpaired surrogate.
    if (begin > 0 && /[\uDC00-\uDFFF]/u.test(full[begin] ?? "")) begin++;
    if (stop < full.length && /[\uDC00-\uDFFF]/u.test(full[stop] ?? "")) stop--;
    const text = `${begin > 0 ? "…" : ""}${full.slice(begin, stop)}${stop < full.length ? "…" : ""}`;
    lines.push(numberedLineV1(number, text));
  }
  return lines.every((line) => ENCODER.encode(line).length <= 512) &&
    ENCODER.encode(JSON.stringify(lines)).length <= SHOWN_LINES_UTF8_BYTES
    ? Object.freeze(lines)
    : undefined;
}

/**
 * The current lines a zero-match refusal shows: the whole file when it has at most
 * {@link SHOWN_FILE_LINES} lines and they fit uncropped, else the closest text with
 * {@link CLOSEST_RADIUS} lines each side, cropped to fit. Undefined when nothing is close.
 */
function zeroMatchLines(
  source: string,
  oldText: string,
):
  | { readonly kind: "file"; readonly lines: readonly string[] }
  | { readonly kind: "closest"; readonly line: number; readonly lines: readonly string[] }
  | undefined {
  const rows = source.split("\n");
  if (rows.at(-1) === "" && rows.length > 1) rows.pop();
  if (rows.length <= SHOWN_FILE_LINES) {
    const lines = rows.map((row, index) => numberedLineV1(index + 1, row));
    if (
      lines.every((line) => ENCODER.encode(line).length <= 512) &&
      ENCODER.encode(JSON.stringify(lines)).length <= SHOWN_LINES_UTF8_BYTES
    )
      return { kind: "file", lines: Object.freeze(lines) };
  }
  const closest = closestText(source, oldText);
  if (closest === undefined) return undefined;
  const start = utf16Location(source, closest.index);
  const end = utf16Location(source, closest.index + closest.length);
  const first = Math.max(1, start.line - CLOSEST_RADIUS);
  // A long shared span shows its first lines: a params array holds at most 40 items.
  const last = Math.min(rows.length, end.line + CLOSEST_RADIUS, first + SHOWN_FILE_LINES - 1);
  for (let width = 160; width >= 16; width = Math.floor(width / 2)) {
    const lines = shownLines(rows, first, last, start.column, width);
    if (lines !== undefined) return { kind: "closest", line: start.line, lines };
  }
  return undefined;
}

/**
 * Whether two readings' excerpts show the same text, leaving out each line's `line:column` and the
 * positions of the match marker.
 */
function sameExcerpts(
  one: ReturnType<typeof replacementMatchContext>,
  other: ReturnType<typeof replacementMatchContext>,
): boolean {
  const text = (context: ReturnType<typeof replacementMatchContext>) =>
    JSON.stringify(
      context.excerpts.map((row) =>
        row.lines.map((line) =>
          line.startsWith("[match begins ") ? "[match]" : line.slice(line.indexOf(" ") + 1),
        ),
      ),
    );
  return text(one) === text(other);
}

/** How one diagnostic of a refusal stands beside the call's other refused replacements. */
interface MismatchShapeV1 {
  /** How many replacements of the call the refusal names, this one included. */
  readonly refused: number;
  /** Another file in which a replacement with this oldText was read and passed its count. */
  readonly twin?: string;
  /**
   * A zero match's `lines`: built; or, past the first, the replacement whose diagnostic in
   * this refusal holds the same file text whole, else none (`read`).
   */
  readonly lines: "build" | "read" | number;
}

/** A count refusal, with which `lines` a zero match got (undefined for any other). */
type MismatchRefusalV1 = readonly [
  refusal: SourceEditPreparationFailureV1,
  lines: "file" | "closest" | "none" | undefined,
];

function contextMismatch(
  path: string,
  replacement: number,
  mode: SourceEditModeV1,
  input: PatchMatchInputV1,
  indexes: readonly number[],
  source: string,
  matchInputs: AuthoringMatchInputSpelling,
  requested: SourceEditReplacementV1,
  context: SourceEditMatchContextV1 | undefined,
  start: string,
  steps: readonly OrderedStepV1[],
  shape: MismatchShapeV1,
): MismatchRefusalV1 {
  const zero = indexes.length === 0;
  // Its matches in the file the call started from, when earlier replacements of the call ran.
  const origins =
    steps.length === 0 ? [] : occurrenceIndexes(start, requested.oldText, requested.replaceAll);
  // A model that escaped its line breaks sends `\n` as two characters where the file has a newline.
  const escapedNewline =
    zero &&
    requested.oldText.includes("\\n") &&
    source.includes(requested.oldText.replaceAll("\\n", "\n"));
  // A model that escaped its backslashes twice sends `\\` where the file has `\`; a file the call
  // started from that held its oldText had it changed instead (`changedBy`).
  const escapedBackslash =
    zero &&
    !escapedNewline &&
    requested.oldText.includes("\\\\") &&
    !start.includes(requested.oldText) &&
    source.includes(requested.oldText.replaceAll("\\\\", "\\"));
  const escaped = escapedNewline || escapedBackslash;
  // The call started with the text: the earliest of its replacements that changed a match.
  let changedBy: number | undefined;
  if (zero && !escaped)
    for (const origin of origins) {
      const by = followSpan(origin, requested.oldText.length, steps)?.step.replacement;
      if (by !== undefined && (changedBy === undefined || by < changedBy)) changedBy = by;
    }
  // It never had the text and exactly one other draft file holds it: maybe the wrong path.
  const holders =
    zero && !escaped && context !== undefined && !start.includes(requested.oldText)
      ? context.draft.filter(
          (file) => file.path !== path && file.source.includes(requested.oldText),
        )
      : [];
  const elsewhere = holders.length === 1 ? holders[0]!.path : undefined;
  // Only when an earlier replacement of the call changed the text this one is matched against: its
  // count differs from the starting file's, or an earlier match overlaps one of its matches there.
  const changedEarlier = zero
    ? changedBy !== undefined
    : steps.length > 0 &&
      (origins.length !== indexes.length ||
        origins.some(
          (origin) => followSpan(origin, requested.oldText.length, steps) !== undefined,
        ));
  const shown =
    zero && !escaped && shape.lines === "build"
      ? zeroMatchLines(source, requested.oldText)
      : undefined;
  // A count set on each file's copy of one replacement counts that file alone.
  const twin = zero || requested.expectedMatches === undefined ? undefined : shape.twin;
  /** Locations, params and excerpts of the matches at `at` in `text`, the `named` input. */
  const reading = (text: string, at: readonly number[], named: PatchMatchInputV1) => {
    const locations = Object.freeze(
      at
        .slice(0, SOURCE_EDIT_LIMITS_V1.matchLocations)
        .map((index) => Object.freeze(utf16Location(text, index))),
    );
    const params = {
      path,
      replacement,
      mode,
      input: spellPatchMatchInputV1(named, matchInputs),
      matches: indexes.length,
      locations,
      omittedLocations: indexes.length - locations.length,
      ...(requested.replaceAll === true
        ? { replaceAll: true, expectedMatches: requested.expectedMatches ?? null }
        : {}),
      ...(escapedNewline ? { escapedNewline: true } : {}),
      ...(escapedBackslash ? { escapedBackslash: true } : {}),
      ...(changedBy === undefined ? {} : { changedBy }),
      ...(elsewhere === undefined ? {} : { elsewhere }),
      ...(twin === undefined ? {} : { sameOldText: twin }),
      ...(shown === undefined ? {} : { lines: shown.lines }),
    };
    const excerpts =
      at.length > 1
        ? replacementMatchContext(text, at, requested.oldText.length, params)
        : undefined;
    return { locations, params, excerpts };
  };
  // Matches no earlier replacement changed are named where the file the call started from (the
  // file the model read) has them, unless an earlier replacement changed text their excerpts show.
  let read: ReturnType<typeof reading>;
  let afterEarlier = changedEarlier;
  if (!zero && !changedEarlier && steps.length > 0) {
    const started = reading(start, origins, "working-draft");
    const edited = started.excerpts === undefined ? undefined : reading(source, indexes, input);
    if (edited === undefined || sameExcerpts(started.excerpts!, edited.excerpts!)) read = started;
    else {
      read = edited;
      afterEarlier = true;
    }
  } else read = reading(source, indexes, input);
  const { locations, params, excerpts } = read;
  const after = afterEarlier ? " after this call's earlier replacements" : "";
  /** The first `shown` locations, with how many more there are. */
  const at = (shown: number) => {
    const named = locations
      .slice(0, shown)
      .map(({ line, column }) => `${line}:${column}`)
      .join(", ");
    const more = indexes.length - Math.min(locations.length, shown);
    return `at line:column ${named}${more > 0 ? ` and ${more} more` : ""}`;
  };
  // A refusal applies nothing, and a model that read it as partial resent only the refused part.
  const others = shape.refused - 1;
  const resend =
    others === 0
      ? " Nothing was applied. Resend the whole call with this replacement fixed:"
      : ` Nothing was applied. Resend the whole call with all ${shape.refused} refused replacements fixed:`;
  const refusedToo =
    others === 0
      ? ""
      : ` Nothing was applied; resend the whole call with all ${shape.refused} refused replacements fixed.`;
  const check =
    others === 0
      ? " Check: only this replacement changes."
      : " Check: only the refused replacements change.";
  /** How to make oldText match fewer places: text from `excerpt`, unless the excerpts look alike. */
  const narrow = (excerpt: string) =>
    excerpts?.indistinguishable === true
      ? "add the same lines of the enclosing code to both oldText and newText (the excerpts look alike)"
      : `add the same text from ${excerpt} in repair.params.excerpts to both oldText and newText`;
  const body = (withPaths: boolean, located: number): string => {
    const which = `The ${englishOrdinalV1(replacement + 1)} replacement${withPaths ? ` for ${path}` : ""}`;
    if (zero) {
      const head = `${which}: oldText is not in the file${after}.`;
      if (escapedNewline)
        return others === 0
          ? `${head} Its oldText has a backslash then n where the file has a line break. Resend the whole call with a line break for each backslash-n in oldText, and in newText where you mean a new line.`
          : `${head} Its oldText has a backslash then n where the file has a line break: put a line break for each backslash-n in oldText, and in newText where you mean a new line.${refusedToo}`;
      if (escapedBackslash)
        return others === 0
          ? `${head} Its oldText has two backslashes where the file has one (JSON writes one backslash as \\\\). Resend the whole call with each pair made one in oldText, and in newText where you mean one.`
          : `${head} Its oldText has two backslashes where the file has one (JSON writes one backslash as \\\\): make each pair one in oldText, and in newText where you mean one.${refusedToo}`;
      const cause =
        changedBy !== undefined
          ? ` The ${englishOrdinalV1(changedBy + 1)} replacement changed it.`
          : elsewhere !== undefined
            ? `${withPaths ? ` ${elsewhere}` : " Another draft file, repair.params.elsewhere,"} holds this oldText. If you meant that file, send this replacement again under its path.`
            : "";
      const lines =
        " Copy oldText from these lines, leaving out the line number and tab that start each one.";
      const copy =
        shown?.kind === "file"
          ? ` repair.params.lines holds the whole file, numbered.${lines}`
          : shown?.kind === "closest"
            ? ` Its closest text starts on line ${shown.line}; repair.params.lines holds the lines around it.${lines}`
            : typeof shape.lines === "number"
              ? ` Copy oldText from the file's lines in the ${englishOrdinalV1(shape.lines + 1)} replacement's diagnostic.`
              : " Read it with source_read and copy oldText from it.";
      return `${head}${cause}${copy}${refusedToo}`;
    }
    const where = located === 0 ? "" : `, ${at(located)}`;
    if (requested.replaceAll === true)
      return indexes.length === 1
        ? `${which}: oldText occurs once in the file${after}, not ${requested.expectedMatches}${where}.${resend} set "expectedMatches": 1.${check}`
        : `${which}: oldText occurs ${indexes.length} times in the file${after}, not ${requested.expectedMatches}${where}.${resend} to change all ${indexes.length}, set "expectedMatches": ${indexes.length}; for fewer, ${narrow("their excerpts")}, and set expectedMatches to the new count.${check}`;
    return `${which}: oldText occurs ${indexes.length} times in the file${after}${where}.${resend} to change one place, ${narrow("its excerpt")}; to change all ${indexes.length}, add "replaceAll": true, "expectedMatches": ${indexes.length}.${check}`;
  };
  // Paths and counts are the unbounded parts: the message names fewer locations, then none (all
  // are in repair.params.locations), then drops the other file's sentence (repair.params.sameOldText
  // names that file), then the path, until it fits.
  const sameText =
    twin === undefined
      ? ""
      : ` expectedMatches counts only this file; leave its replacement in ${twin} as it is.`;
  const message = [
    `${body(true, MESSAGE_LOCATIONS)}${sameText}`,
    `${body(true, 4)}${sameText}`,
    `${body(true, 0)}${sameText}`,
    body(true, 0),
  ].reduceRight((plain, explained) => boundedDiagnosticMessageV1(explained, plain), body(false, 0));
  const refusal = preflightFailure(
    "matching",
    ownRegisteredAuthoringDiagnostic(
      Object.freeze({
        code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
        fault: "user",
        message,
        file: path,
        repair: Object.freeze({
          id: "add-exact-replacement-context",
          params: Object.freeze({ ...params, ...excerpts }),
        }),
      }),
      matchInputs,
    ),
    { mode, path, replacement, input },
  );
  return [
    refusal,
    !zero || escaped || shape.lines !== "build" ? undefined : (shown?.kind ?? "none"),
  ];
}

function overlap(
  path: string,
  firstReplacement: number,
  secondReplacement: number,
): SourceEditPreparationFailureV1 {
  return failure(
    "matching",
    Object.freeze({
      code: "KST_REPLACEMENTS_OVERLAP",
      fault: "user",
      message: "replace replacements claim overlapping original source spans",
      file: path,
      repair: Object.freeze({
        id: "separate-overlapping-replacements",
        params: Object.freeze({
          path,
          mode: "original",
          firstReplacement,
          secondReplacement,
        }),
      }),
    }),
    { mode: "original", path, replacement: secondReplacement, input: "working-draft" },
  );
}

function exactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  at: string,
  context: { readonly mode?: PatchEnvelopeModeV1; readonly index?: number } = {},
): SourceEditPreparationFailureV1 | undefined {
  const actual = Reflect.ownKeys(value);
  if (
    actual.length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key)) ||
    actual.some((key) => typeof key !== "string" || !keys.includes(key))
  ) {
    return malformed(
      "request-shape",
      `${at} has missing or extra fields`,
      context.index === undefined ? { field: at } : { field: at, index: context.index },
      { mode: context.mode },
    );
  }
  return undefined;
}

function ownStringField(
  value: unknown,
  field: string,
  context: { readonly mode?: PatchEnvelopeModeV1; readonly index?: number } = {},
): { readonly ok: true; readonly value: string } | SourceEditPreparationFailureV1 {
  if (typeof value !== "string") {
    return malformed(
      "request-shape",
      `${field} must be a string`,
      context.index === undefined ? { field } : { field, index: context.index },
      { mode: context.mode },
    );
  }
  if (hasUnpairedSurrogate(value)) {
    return malformed(
      "unpaired-surrogate",
      `${field} contains an unpaired UTF-16 surrogate`,
      context.index === undefined ? { field } : { field, index: context.index },
      { mode: context.mode },
    );
  }
  return Object.freeze({ ok: true, value });
}

/**
 * A refusal when written text (a write's `source`, a replacement's `newText`) holds a control
 * character other than tab, LF and CR, named by `what` with and without its path.
 */
function controlCharacterRefusal(
  text: string,
  what: () => readonly [withPath: string, plain: string],
  field: string,
  index: number,
  mode: SourceEditModeV1,
): SourceEditPreparationFailureV1 | undefined {
  const found = sourceControlCharacterV1(text);
  if (found === undefined) return undefined;
  const [withPath, plain] = what();
  return malformed(
    "control-character",
    boundedDiagnosticMessageV1(
      sourceControlCharacterMessageV1(withPath, found),
      sourceControlCharacterMessageV1(plain, found),
    ),
    { field, index },
    { mode },
  );
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => compareCanonicalPath(left, right));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const utf16Location = replacementLocation;

function occurrenceIndexes(
  haystack: string,
  needle: string,
  nonoverlapping = false,
): readonly number[] {
  if (needle.length === 0 || needle.length > haystack.length) return Object.freeze([]);
  const found: number[] = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const index = haystack.indexOf(needle, from);
    if (index === -1) break;
    found.push(index);
    from = index + (nonoverlapping ? needle.length : 1);
  }
  return Object.freeze(found);
}

function sourceChangeFromDelta(delta: ProspectiveSourceDeltaV1):
  | {
      readonly ok: true;
      readonly sourceChange: ReturnType<typeof lowerPatchSourceDeltaToSourceChangeV1>;
    }
  | SourceEditPreparationFailureV1 {
  try {
    return Object.freeze({
      ok: true as const,
      sourceChange: lowerPatchSourceDeltaToSourceChangeV1(delta),
    });
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) {
      return malformed("operation-precondition", "source-edit cannot lower to one Source Change");
    }
    throw error;
  }
}

function parseReplacement(
  value: unknown,
  replacementIndex: number,
  mode: SourceEditModeV1,
  /** Its path, and that path's replacements in the call's earlier entries, which messages count first. */
  path: string,
  offset: number,
): { readonly ok: true; readonly value: SourceEditReplacementV1 } | SourceEditPreparationFailureV1 {
  if (!isRecord(value)) {
    return malformed(
      "request-shape",
      "replacement must be an object",
      { field: "replacements", index: replacementIndex },
      { mode },
    );
  }
  const keys = exactKeys(
    value,
    [
      "oldText",
      "newText",
      ...(Object.hasOwn(value, "replaceAll") ? ["replaceAll"] : []),
      ...(Object.hasOwn(value, "expectedMatches") ? ["expectedMatches"] : []),
    ],
    "replacement",
    { mode, index: replacementIndex },
  );
  if (keys !== undefined) return keys;
  if (Object.hasOwn(value, "replaceAll") && typeof value.replaceAll !== "boolean") {
    return malformed(
      "request-shape",
      "replaceAll must be a boolean",
      { field: "replaceAll", index: replacementIndex },
      { mode },
    );
  }
  // expectedMatches has one reading, so it implies replaceAll:true; only an explicit false refuses.
  const counted = Object.hasOwn(value, "expectedMatches");
  if (counted && value.replaceAll === false) {
    return malformed(
      "request-shape",
      "expectedMatches implies replaceAll:true; drop replaceAll:false or expectedMatches",
      { field: "expectedMatches", index: replacementIndex },
      { mode },
    );
  }
  if (
    counted &&
    (!Number.isSafeInteger(value.expectedMatches) || (value.expectedMatches as number) < 1)
  ) {
    return malformed(
      "request-shape",
      "expectedMatches must be a positive safe integer",
      { field: "expectedMatches", index: replacementIndex },
      { mode },
    );
  }
  const oldText = ownStringField(value.oldText, "oldText", { mode, index: replacementIndex });
  if (!oldText.ok) return oldText;
  if (oldText.value.length === 0) {
    return malformed(
      "request-shape",
      "oldText must be non-empty",
      { field: "oldText", index: replacementIndex },
      { mode },
    );
  }
  const newText = ownStringField(value.newText, "newText", { mode, index: replacementIndex });
  if (!newText.ok) return newText;
  const control = controlCharacterRefusal(
    newText.value,
    () => {
      const which = `The ${englishOrdinalV1(offset + replacementIndex + 1)} replacement`;
      return [`${which} for ${path}: newText`, `${which}: newText`];
    },
    "newText",
    replacementIndex,
    mode,
  );
  if (control !== undefined) return control;
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      oldText: oldText.value,
      newText: newText.value,
      ...(value.replaceAll === undefined && !counted
        ? {}
        : { replaceAll: (value.replaceAll ?? true) as boolean }),
      ...(value.expectedMatches === undefined
        ? {}
        : { expectedMatches: value.expectedMatches as number }),
    }),
  });
}

function parseFile(
  value: unknown,
  index: number,
  mode: SourceEditModeV1,
  /** Replacements per path in the call's earlier entries. */
  earlier: ReadonlyMap<string, number>,
): { readonly ok: true; readonly value: SourceEditFileV1 } | SourceEditPreparationFailureV1 {
  if (!isRecord(value)) {
    return malformed(
      "request-shape",
      "files member must be an object",
      { field: "files", index },
      { mode },
    );
  }
  const kind = value.kind;
  const keys =
    kind === "write"
      ? ["kind", "path", "source"]
      : kind === "replace"
        ? ["kind", "path", "replacements"]
        : kind === "delete"
          ? ["kind", "path"]
          : undefined;
  if (keys === undefined) {
    return malformed(
      "request-shape",
      "files member kind is unknown",
      { field: "kind", index },
      { mode },
    );
  }
  const shape = exactKeys(value, keys, "files member", { mode, index });
  if (shape !== undefined) return shape;
  const path = ownStringField(value.path, "path", { mode, index });
  if (!path.ok) return path;
  if (kind === "delete") {
    return Object.freeze({
      ok: true,
      value: Object.freeze({ kind: "delete" as const, path: path.value }),
    });
  }
  if (kind === "write") {
    const source = ownStringField(value.source, "source", { mode, index });
    if (!source.ok) return source;
    const control = controlCharacterRefusal(
      source.value,
      () => [`The write of ${path.value}: source`, "The write: source"],
      "source",
      index,
      mode,
    );
    if (control !== undefined) return control;
    return Object.freeze({
      ok: true,
      value: Object.freeze({ kind: "write" as const, path: path.value, source: source.value }),
    });
  }
  if (!Array.isArray(value.replacements) || value.replacements.length === 0) {
    return malformed(
      "request-shape",
      "replace replacements must be a non-empty array",
      { field: "replacements", index },
      { mode },
    );
  }
  const replacements: SourceEditReplacementV1[] = [];
  for (const [replacementIndex, raw] of value.replacements.entries()) {
    const parsed = parseReplacement(
      raw,
      replacementIndex,
      mode,
      path.value,
      earlier.get(path.value) ?? 0,
    );
    if (!parsed.ok) return parsed;
    replacements.push(parsed.value);
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      kind: "replace" as const,
      path: path.value,
      replacements: Object.freeze(replacements) as readonly [
        SourceEditReplacementV1,
        ...SourceEditReplacementV1[],
      ],
    }),
  });
}

/** Decode the closed source-edit request before any accepted-source matching. */
export function parseSourceEditRequestV1(
  value: unknown,
):
  | { readonly ok: true; readonly value: ParsedSourceEditRequestV1 }
  | SourceEditPreparationFailureV1 {
  if (!isRecord(value)) {
    return malformed("request-shape", "source-edit request must be an object");
  }
  const actual = Reflect.ownKeys(value);
  if (
    actual.some((key) => typeof key !== "string") ||
    actual.some((key) => key !== "files" && key !== "mode") ||
    !Object.hasOwn(value, "files")
  ) {
    return malformed("request-shape", "source-edit request has missing or extra fields");
  }
  let mode: SourceEditModeV1 = "ordered";
  let modePresent = false;
  if (Object.hasOwn(value, "mode")) {
    if (typeof value.mode === "string" && hasUnpairedSurrogate(value.mode)) {
      return malformed("unpaired-surrogate", "mode contains an unpaired UTF-16 surrogate", {
        field: "mode",
      });
    }
    if (value.mode !== "ordered" && value.mode !== "original") {
      return malformed("request-shape", "mode must be exactly ordered or original", {
        field: "mode",
      });
    }
    mode = value.mode;
    modePresent = true;
  }
  if (!Array.isArray(value.files) || value.files.length === 0) {
    return malformed(
      "request-shape",
      "files must be a non-empty array",
      { field: "files" },
      { mode },
    );
  }

  const files: SourceEditFileV1[] = [];
  const seen = new Map<string, SourceEditFileV1["kind"]>();
  let replacementCount = 0;
  let sourceUtf8Bytes = 0;
  const earlier = new Map<string, number>();
  for (const [index, raw] of value.files.entries()) {
    const parsed = parseFile(raw, index, mode, earlier);
    if (!parsed.ok) return parsed;
    const previousKind = seen.get(parsed.value.path);
    if (
      previousKind !== undefined &&
      (previousKind !== "replace" || parsed.value.kind !== "replace")
    ) {
      return malformed(
        "operation-precondition",
        "a write or delete path appears once; only replace entries may repeat a path",
        { field: parsed.value.path, index },
        { mode },
      );
    }
    seen.set(parsed.value.path, parsed.value.kind);
    if (parsed.value.kind === "write") {
      sourceUtf8Bytes += ENCODER.encode(parsed.value.source).length;
    } else if (parsed.value.kind === "replace") {
      replacementCount += parsed.value.replacements.length;
      earlier.set(
        parsed.value.path,
        (earlier.get(parsed.value.path) ?? 0) + parsed.value.replacements.length,
      );
      for (const replacement of parsed.value.replacements) {
        sourceUtf8Bytes +=
          ENCODER.encode(replacement.oldText).length + ENCODER.encode(replacement.newText).length;
      }
    }
    files.push(parsed.value);
  }

  const ownedRequest = Object.freeze(
    modePresent ? { mode, files: Object.freeze(files) } : { files: Object.freeze(files) },
  );
  const canonicalIntent = ENCODER.encode(canonicalJson(ownedRequest));
  if (canonicalIntent.length > SOURCE_EDIT_LIMITS_V1.encodedRequestUtf8Bytes) {
    return resource(
      "encoded-request-utf8-bytes",
      SOURCE_EDIT_LIMITS_V1.encodedRequestUtf8Bytes,
      canonicalIntent.length,
      { mode },
    );
  }
  if (sourceUtf8Bytes > SOURCE_EDIT_LIMITS_V1.sourceUtf8Bytes) {
    return resource("source-utf8-bytes", SOURCE_EDIT_LIMITS_V1.sourceUtf8Bytes, sourceUtf8Bytes, {
      mode,
    });
  }
  if (files.length > SOURCE_EDIT_LIMITS_V1.fileOperations) {
    return resource("file-operations", SOURCE_EDIT_LIMITS_V1.fileOperations, files.length, {
      mode,
    });
  }
  if (replacementCount > SOURCE_EDIT_LIMITS_V1.replacements) {
    return resource("replacements", SOURCE_EDIT_LIMITS_V1.replacements, replacementCount, {
      mode,
    });
  }
  for (const file of files) {
    const pathBytes = ENCODER.encode(file.path).length;
    if (pathBytes > SOURCE_EDIT_LIMITS_V1.pathUtf8Bytes) {
      return resource("path-utf8-bytes", SOURCE_EDIT_LIMITS_V1.pathUtf8Bytes, pathBytes, {
        mode,
      });
    }
    if (pathBytes > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathUtf8Bytes) {
      return resource(
        "path-utf8-bytes",
        ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathUtf8Bytes,
        pathBytes,
        { mode },
      );
    }
    const pathFailure = selectedPathFailure(file.path);
    if (pathFailure !== undefined) return unsupported(file.path, pathFailure, { mode });
    if (file.path.split("/").length > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathSegments) {
      return unsupported(file.path, "invalid-path", { mode });
    }
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      mode,
      files: Object.freeze(files) as readonly [SourceEditFileV1, ...SourceEditFileV1[]],
      paths: Object.freeze([...seen.keys()].sort(compareCanonicalPath)) as readonly [
        string,
        ...string[],
      ],
      get canonicalIntent() {
        return Uint8Array.from(canonicalIntent);
      },
    }),
  });
}

/** `text` quoted for a message, its first 40 characters when longer. */
function quoted(text: string): string {
  return JSON.stringify(text.length <= 40 ? text : `${text.slice(0, 40)}…`);
}

/**
 * KST_REPLACEMENT_SKIPPED for each skipped row of `outcomes`, one for each merge, worded from
 * `request`, the source_edit arguments the outcomes answer: which replacement Karst skipped (or
 * which copies it merged), why, and that the rest of the call was applied.
 */
export function replacementSkipNoticesV1(
  request: unknown,
  outcomes: readonly ReplacementOutcomeV1[] | undefined,
): readonly {
  readonly code: "KST_REPLACEMENT_SKIPPED";
  readonly fault: "user";
  readonly message: string;
  readonly file: string;
  readonly repair: {
    readonly id: "check-skipped-replacement";
    readonly params: {
      readonly path: string;
      readonly replacement: number;
      readonly reason: ReplacementSkipV1;
      readonly by?: number;
    };
  };
}[] {
  const skipped = (outcomes ?? []).filter((row) => row.skipped !== undefined);
  if (skipped.length === 0) return [];
  // A path's replacements are numbered across all of its replace entries, as matching numbers them.
  const byPath = new Map<string, SourceEditReplacementV1[]>();
  let members = 0;
  const files = isRecord(request) && Array.isArray(request.files) ? request.files : [];
  for (const file of files as readonly unknown[]) {
    if (!isRecord(file) || typeof file.path !== "string") continue;
    if (file.kind !== "replace" || !Array.isArray(file.replacements)) {
      members += 1;
      continue;
    }
    const rows = byPath.get(file.path) ?? [];
    rows.push(...(file.replacements as SourceEditReplacementV1[]));
    members += file.replacements.length;
    byPath.set(file.path, rows);
  }
  const check =
    " If you meant another place, read the file with source_read and send that edit again.";
  // One notice names a merge: its first copy's row, beside the copy that changed every match.
  const merges = new Map<string, ReplacementOutcomeV1[]>();
  for (const row of skipped)
    if (row.skipped === "merged") {
      const key = `${row.by}\u0000${row.path}`;
      merges.set(key, [...(merges.get(key) ?? []), row]);
    }
  return skipped.flatMap((row) => {
    const replacement = byPath.get(row.path)?.[row.replacement];
    const copies = merges.get(`${row.by}\u0000${row.path}`);
    if (replacement === undefined || (row.skipped === "merged" && copies?.[0] !== row)) return [];
    // A merge's own first copy changed text, so it is not the rest of the call.
    const rest =
      members > skipped.length + (row.skipped === "merged" ? 1 : 0)
        ? " The rest of this call was applied."
        : " Nothing else changed.";
    const compose = (withText: boolean) => {
      const which = `Skipped the ${englishOrdinalV1(row.replacement + 1)} replacement${withText ? ` for ${row.path}` : ""}`;
      const old = withText ? ` ${quoted(replacement.oldText)}` : " oldText";
      const next = withText ? ` ${quoted(replacement.newText)}` : " newText";
      if (row.skipped === "identical")
        return `${which}: its oldText equals its newText, so it changes nothing.${rest}`;
      if (row.skipped === "drafted")
        return `${which}: the saved file held its oldText${withText ? old : ""} where this draft already holds its newText${withText ? next : ""}, so it changes nothing.${rest} If the file does not hold what you meant, read it with source_read and copy oldText from it.`;
      if (row.skipped === "merged") {
        const names = [row.by!, ...copies!.map((copy) => copy.replacement)].map((index) =>
          englishOrdinalV1(index + 1),
        );
        const count = names.length;
        return `Applied the ${names.slice(0, -1).join(", ")} and ${names.at(-1)} replacements${withText ? ` for ${row.path}` : ""} as one replaceAll: they are copies of one edit, and its oldText${old} occurs ${count} times, so each copy changed one place.${rest} If you meant fewer places, read the file with source_read and change the others back.`;
      }
      // The request as sent: expectedMatches without replaceAll implies it.
      const all = replacement.replaceAll === true || replacement.expectedMatches !== undefined;
      const count =
        !all || replacement.expectedMatches === 1
          ? "the only"
          : replacement.expectedMatches === undefined
            ? "every"
            : replacement.expectedMatches === 2
              ? "both"
              : `all ${replacement.expectedMatches}`;
      return `${which}: the ${englishOrdinalV1(row.by! + 1)} replacement already rewrote ${count}${old}, and its newText holds${next}.${rest}${check}`;
    };
    return [
      Object.freeze({
        code: "KST_REPLACEMENT_SKIPPED" as const,
        fault: "user" as const,
        message: boundedDiagnosticMessageV1(compose(true), compose(false)),
        file: row.path,
        repair: Object.freeze({
          id: "check-skipped-replacement" as const,
          params: Object.freeze({
            path: row.path,
            replacement: row.replacement,
            reason: row.skipped!,
            ...(row.by === undefined ? {} : { by: row.by }),
          }),
        }),
      }),
    ];
  });
}

interface OriginalReplacementMatchV1 {
  readonly index: number;
  readonly start: number;
  readonly oldLength: number;
  readonly newText: string;
}

/** One applied ordered replacement: its matches in its own input, for {@link followSpan}. */
interface OrderedStepV1 {
  readonly replacement: number;
  readonly found: readonly number[];
  readonly oldText: string;
  readonly newText: string;
}

/** The count a replacement requires: one, or its `expectedMatches` (undefined: any positive). */
function requiredMatches(replacement: SourceEditReplacementV1): number | undefined {
  return replacement.replaceAll === true ? replacement.expectedMatches : 1;
}

function countFails(replacement: SourceEditReplacementV1, found: number): boolean {
  const required = requiredMatches(replacement);
  return found === 0 || (required !== undefined && found !== required);
}

/**
 * Where the span of `length` units at `origin` in an ordered call's starting text went: the first
 * earlier step whose match overlaps it, whether the span lay whole inside that match, and its
 * distance from that match's start (`head`) and end (`tail`); undefined when no step touched it.
 * Spans before a step's match move by that match's length change.
 */
function followSpan(
  origin: number,
  length: number,
  steps: readonly OrderedStepV1[],
):
  | {
      readonly step: OrderedStepV1;
      readonly inside: boolean;
      readonly head: number;
      readonly tail: number;
    }
  | undefined {
  let from = origin;
  for (const step of steps) {
    let shift = 0;
    for (const span of step.found) {
      const end = span + step.oldText.length;
      if (end <= from) shift += step.newText.length - step.oldText.length;
      else if (span < from + length)
        return {
          step,
          inside: span <= from && from + length <= end,
          head: from - span,
          tail: end - (from + length),
        };
      else break;
    }
    from += shift;
  }
  return undefined;
}

/**
 * The earlier replacement of this ordered call that already made `replacement`'s change, or
 * undefined. It did when every match `replacement` has in the call's starting text `start` (the
 * required count of them) lies whole inside a span that one earlier replacement rewrote, and that
 * replacement's newText holds this newText in the match's place, anchored on one side: it keeps the
 * earlier oldText's text from the span's start to the match, then this newText, then the character
 * that followed the match; or, mirrored, the character before the match, this newText, then the
 * earlier oldText's text from the match to the span's end.
 */
function rewrittenBy(
  start: string,
  replacement: SourceEditReplacementV1,
  steps: readonly OrderedStepV1[],
): number | undefined {
  const { oldText, newText } = replacement;
  const starts = occurrenceIndexes(start, oldText, replacement.replaceAll);
  if (newText.length === 0 || steps.length === 0 || countFails(replacement, starts.length))
    return undefined;
  let by: OrderedStepV1 | undefined;
  for (const origin of starts) {
    const at = followSpan(origin, oldText.length, steps);
    if (at === undefined || !at.inside || (by !== undefined && by !== at.step)) return undefined;
    const old = at.step.oldText;
    const written = at.step.newText;
    const head =
      written.startsWith(old.slice(0, at.head) + newText) &&
      written.charAt(at.head + newText.length) === old.charAt(at.head + oldText.length);
    const tail =
      written.endsWith(newText + old.slice(old.length - at.tail)) &&
      written.charAt(written.length - at.tail - newText.length - 1) === old.charAt(at.head - 1);
    if (!head && !tail) return undefined;
    by = at.step;
  }
  return by?.replacement;
}

/** The characters compared on each side of a saved oldText's place (fewer at the file's edges). */
const DRAFTED_ANCHOR = 32;

/**
 * Whether `edge` repeats with a period shorter than its length (`edge.slice(p)` equals
 * `edge.slice(0, -p)`), so a copy of it can sit shifted against the text beside it.
 */
function periodic(edge: string): boolean {
  for (let period = 1; period < edge.length; period++)
    if (edge.slice(period) === edge.slice(0, -period)) return true;
  return false;
}

/**
 * Whether an earlier edit of the working draft already made `replacement`'s change: `starting`, the
 * file the call started from, holds no oldText; `saved`, the saved file the draft is based on,
 * holds it as often as the replacement requires; and `current` holds its non-empty newText in each
 * of those places, anchored at both edges: with the {@link DRAFTED_ANCHOR} characters before and
 * after the saved oldText (only at the file's start or end fewer, where `current`'s text starts or
 * ends too), once, and that text is not already in the saved file. A full-length edge that
 * repeats with a shorter period (indentation, a run of dashes) does not anchor: the newText could
 * absorb part of it, so `foo();` → `  bar();` would match a draft that indented `bar();` two
 * columns less.
 * Counted text is not enough: it accepts typos, new files and substrings.
 */
function draftedChange(
  starting: string,
  saved: string,
  current: string,
  replacement: SourceEditReplacementV1,
): boolean {
  const { oldText, newText } = replacement;
  if (newText.length === 0 || starting.includes(oldText)) return false;
  const sites = occurrenceIndexes(saved, oldText, replacement.replaceAll);
  if (countFails(replacement, sites.length)) return false;
  return sites.every((site) => {
    const before = saved.slice(Math.max(0, site - DRAFTED_ANCHOR), site);
    const end = site + oldText.length;
    const after = saved.slice(end, end + DRAFTED_ANCHOR);
    const anchored = before + newText + after;
    // An edge cut short by the file's start or end is that whole side of the file, so it cannot shift.
    const shifts = (edge: string) => edge.length === DRAFTED_ANCHOR && periodic(edge);
    if (shifts(before) || shifts(after) || saved.includes(anchored)) return false;
    const places = occurrenceIndexes(current, anchored).filter(
      (at) =>
        (before.length === DRAFTED_ANCHOR || at === 0) &&
        (after.length === DRAFTED_ANCHOR || at + anchored.length === current.length),
    );
    return places.length === 1;
  });
}

/**
 * The matches in `current` of the ordered replacement at `position` when it and the replacements
 * right after it are `matches` copies of one edit without `replaceAll`, one per match, and a
 * replaceAll of it changes each match (none overlap) and leaves no oldText: the one reading is
 * every match. Undefined otherwise.
 */
function repeatedCopies(
  current: string,
  replacements: readonly SourceEditReplacementV1[],
  position: number,
  matches: number,
): readonly number[] | undefined {
  const { oldText, newText, replaceAll } = replacements[position]!;
  if (matches < 2 || replaceAll === true) return undefined;
  let copies = 1;
  while (
    copies < matches &&
    replacements[position + copies]?.oldText === oldText &&
    replacements[position + copies]!.newText === newText &&
    replacements[position + copies]!.replaceAll !== true
  )
    copies++;
  const next = replacements[position + copies];
  if (
    copies !== matches ||
    (next?.oldText === oldText && next.newText === newText && next.replaceAll !== true)
  )
    return undefined;
  const found = occurrenceIndexes(current, oldText, true);
  if (found.length !== matches) return undefined;
  // A result that holds the oldText again (a newText holding it, or a match made where a changed
  // span meets the text beside it) has other readings: `x` → `(x)` twice may mean `((x)) x`.
  return current.split(oldText).join(newText).includes(oldText) ? undefined : found;
}

/** The arguments of one `contextMismatch` refusal, built when the call's refusals are known. */
type MismatchV1 = readonly [
  path: string,
  replacement: number,
  mode: SourceEditModeV1,
  input: PatchMatchInputV1,
  indexes: readonly number[],
  source: string,
  matchInputs: AuthoringMatchInputSpelling,
  requested: SourceEditReplacementV1,
  context: SourceEditMatchContextV1 | undefined,
  start: string,
  steps: readonly OrderedStepV1[],
];

/** What the call read so far beside its count failures, for the one refusal naming them. */
interface CallRefusalsV1 {
  /** The replacements that failed their count, refused together (`deferredMismatches`). */
  readonly deferred: MismatchV1[];
  /** Files that gave way to a deferred replacement: their later entries are not read. */
  readonly gaveWay: Set<string>;
  /** Per oldText, the files in which a replacement with it was read and passed its count. */
  readonly passed: Map<string, string[]>;
}

/** The zero-match diagnostics of one refusal that show the file's lines; the rest point or say to read. */
const SHOWN_ZERO_MATCH_LINES = 1;

/**
 * One refusal naming every replacement of the call that failed its count, in every file (sweep6
 * and sweep8 default.plant-stock: each refusal named one, and the next was found only after it was
 * fixed): the first one's failure, a diagnostic per replacement.
 */
function deferredMismatches(
  { deferred, gaveWay, passed }: CallRefusalsV1,
  beside?: SourceEditPreparationFailureV1,
): SourceEditPreparationFailureV1 {
  // A model told one file's count set it on every file with the same oldText (sweep8
  // default.plant-stock frames 2209 and 2414): name the first other file whose replacement with
  // this oldText passed, in a file that did not give way and has no refused replacement itself.
  const refusedIn = new Set(deferred.map(([path]) => path));
  const twin = (path: string, oldText: string) =>
    passed
      .get(oldText)
      ?.find((other) => other !== path && !gaveWay.has(other) && !refusedIn.has(other));
  // Lines are the costly part of a zero match (`closestText`): only the first shows them.
  let shownLines = 0;
  const wholeFiles: (readonly [path: string, source: string, replacement: number])[] = [];
  const built = deferred.map((args) => {
    const [path, replacement, , , , source] = args;
    const whole = wholeFiles.find(([at, text]) => at === path && text === source)?.[2];
    const lines =
      shownLines < SHOWN_ZERO_MATCH_LINES ? "build" : whole === undefined ? "read" : whole;
    const [refusal, shown] = contextMismatch(...args, {
      refused: deferred.length,
      twin: twin(path, args[7].oldText),
      lines,
    });
    if (shown !== undefined) shownLines++;
    if (shown === "file") wholeFiles.push([path, source, replacement]);
    return refusal;
  });
  return Object.freeze({
    ok: false,
    failure: built[0]!.failure,
    diagnostics: Object.freeze([
      ...built.flatMap((row) => row.diagnostics),
      ...(beside?.diagnostics ?? []),
    ]),
  }) as SourceEditPreparationFailureV1;
}

/**
 * Whether one match of `one` can share a character with a match of `other` in some text: one
 * holds the other, or a non-empty end of one begins the other.
 */
function textsOverlap(one: string, other: string): boolean {
  if (one === "" || other === "") return false;
  if (one.includes(other) || other.includes(one)) return true;
  for (let size = 1; size < Math.min(one.length, other.length); size++)
    if (one.endsWith(other.slice(0, size)) || other.endsWith(one.slice(0, size))) return true;
  return false;
}

/** A deferred deletion's matches in one text its file's later replacements read. */
interface DeletionMatchesV1 {
  readonly text: string;
  readonly each: readonly number[];
  readonly all: readonly number[];
}

/**
 * Whether `oldText` matches across one of the joins deleting `deleted` from `text` leaves, at one
 * of its matches or at all of them (sweep6: `bXc X bc bc` without one `X` holds `bc` 3 times);
 * true unchecked past `CHECKED_DELETION_MATCHES` matches. The window of `oldText.length - 1`
 * characters each side of a join holds a match only across it; with every match deleted, a side
 * skips the other deleted matches. At most 16 windows, read from the match positions.
 */
function spansDeletion(
  text: string,
  deleted: string,
  oldText: string,
  /** `deleted`'s matches in `text`: overlapping (`each`) and as replaceAll finds them (`all`). */
  { each, all }: DeletionMatchesV1,
): boolean {
  const side = oldText.length - 1;
  if (side < 1) return false;
  if (each.length > CHECKED_DELETION_MATCHES) return true;
  const size = deleted.length;
  const meets = (left: string, right: string) => (left + right).includes(oldText);
  if (
    each.some((at) =>
      meets(text.slice(Math.max(0, at - side), at), text.slice(at + size, at + size + side)),
    )
  )
    return true;
  return all.some((at, join) => {
    let left = "";
    for (let match = join; match >= 0 && left.length < side; match--) {
      const to = all[match]!;
      const from = match > 0 ? all[match - 1]! + size : 0;
      left = text.slice(Math.max(from, to - (side - left.length)), to) + left;
    }
    let right = "";
    for (let match = join; match < all.length && right.length < side; match++) {
      const from = all[match]! + size;
      const to = match + 1 < all.length ? all[match + 1]! : text.length;
      right += text.slice(from, Math.min(to, from + side - right.length));
    }
    return meets(left, right);
  });
}

/** `text` with `oldText` replaced by `newText` at each of the `found` indexes. */
function spliced(text: string, found: readonly number[], oldText: string, newText: string): string {
  const parts: string[] = [];
  let from = 0;
  for (const start of found) {
    parts.push(text.slice(from, start), newText);
    from = start + oldText.length;
  }
  parts.push(text.slice(from));
  return parts.join("");
}

/** A deferred deletion with more matches than this gives way to any later replacement of its file. */
const CHECKED_DELETION_MATCHES = 8;

/** The file gave way to a deferred replacement: the caller reads the call's next file. */
const GAVE_WAY = Symbol("gave way");

/**
 * The replacements of one file applied to its source. A replacement that fails its count is pushed
 * to `deferred` and left unapplied, and the rest of the call is still read, so that one refusal
 * names every such replacement (`deferredMismatches`); an overlap refusal after one returns the
 * deferred ones, since leaving it unapplied may be its cause.
 */
function applyReplacements(
  path: string,
  starting: string,
  original: string,
  replacements: readonly SourceEditReplacementV1[],
  mode: SourceEditModeV1,
  matchInputs: AuthoringMatchInputSpelling,
  replacementOffset: number,
  originalMatches: readonly OriginalReplacementMatchV1[],
  steps: OrderedStepV1[],
  context: SourceEditMatchContextV1 | undefined,
  refusals: CallRefusalsV1,
):
  | {
      readonly ok: true;
      readonly targetSource: string;
      readonly changedUtf8Bytes: number;
      readonly originalMatches: readonly OriginalReplacementMatchV1[];
      readonly replacements: readonly ReplacementOutcomeV1[];
    }
  | SourceEditPreparationFailureV1
  | typeof GAVE_WAY {
  const { deferred, gaveWay } = refusals;
  const outcomes: ReplacementOutcomeV1[] = [];
  /** `replacement` read and passed its count in this file. */
  const pass = (replacement: SourceEditReplacementV1) => {
    const files = refusals.passed.get(replacement.oldText);
    if (files === undefined) refusals.passed.set(replacement.oldText, [path]);
    else if (!files.includes(path)) files.push(path);
  };
  // Past eight matches a deferred deletion's joins are not checked: its file gives way to it.
  // Its matches are found again only when an applied replacement changed the text.
  const deletions = new Map<MismatchV1, DeletionMatchesV1>();
  const deletionMeets = (entry: MismatchV1, text: string, oldText: string) => {
    const [, , , , found, , , deletion] = entry;
    if (found.length === 0) return false;
    if (found.length > CHECKED_DELETION_MATCHES) return true;
    let matches = deletions.get(entry);
    if (matches?.text !== text) {
      matches = {
        text,
        each: occurrenceIndexes(text, deletion.oldText),
        all: occurrenceIndexes(text, deletion.oldText, true),
      };
      deletions.set(entry, matches);
    }
    return spansDeletion(text, deletion.oldText, oldText, matches);
  };
  const refuse = (failure: SourceEditPreparationFailureV1) =>
    deferred.length === 0 ? failure : deferredMismatches(refusals);
  // A byte limit passed without the deferred replacements is passed with them too.
  const beside = (failure: SourceEditPreparationFailureV1) =>
    deferred.length === 0 ? failure : deferredMismatches(refusals, failure);
  const skip = (position: number, skipped: ReplacementSkipV1, by?: number) =>
    outcomes.push(
      Object.freeze({
        path,
        replacement: replacementOffset + position,
        matches: 0,
        changed: 0,
        skipped,
        ...(by === undefined ? {} : { by }),
      }),
    );
  if (mode === "ordered") {
    let current = original;
    let changedUtf8Bytes = 0;
    for (let position = 0; position < replacements.length; position += 1) {
      const replacement = replacements[position]!;
      if (replacement.oldText === replacement.newText) {
        skip(position, "identical");
        continue;
      }
      // A deferred replacement of this file is resent changed (at one match or all of them, or with
      // other oldText), so a later one whose text can meet its text, or match across the join an empty newText leaves,
      // counts text the resend need not hold: the file gives way to the deferred ones (any earlier
      // entry of the file counts) and is read no further; later files are still read.
      if (
        deferred.some((entry) => {
          const [at, , , , , , , earlier] = entry;
          return (
            at === path &&
            (textsOverlap(replacement.oldText, earlier.oldText) ||
              textsOverlap(replacement.oldText, earlier.newText) ||
              (earlier.newText === "" && deletionMeets(entry, current, replacement.oldText)))
          );
        })
      ) {
        gaveWay.add(path);
        return GAVE_WAY;
      }
      let found = occurrenceIndexes(current, replacement.oldText, replacement.replaceAll);
      const input: PatchMatchInputV1 =
        replacementOffset + position === 0 ? "working-draft" : "patch-scratch";
      // Its copies, it included, that change every match as one replaceAll (`merged`).
      const copies = countFails(replacement, found.length)
        ? repeatedCopies(current, replacements, position, found.length)
        : undefined;
      if (copies !== undefined) found = copies;
      else if (countFails(replacement, found.length)) {
        const by = found.length === 0 ? rewrittenBy(starting, replacement, steps) : undefined;
        if (by !== undefined) {
          skip(position, "rewritten", by);
          continue;
        }
        const saved = context?.saved?.find((file) => file.path === path)?.source;
        if (
          found.length === 0 &&
          saved !== undefined &&
          draftedChange(starting, saved, current, replacement)
        ) {
          skip(position, "drafted");
          continue;
        }
        const mismatch: MismatchV1 = [
          path,
          replacementOffset + position,
          mode,
          input,
          found,
          current,
          matchInputs,
          replacement,
          context,
          starting,
          [...steps],
        ];
        deferred.push(mismatch);
        if (deferred.length === SOURCE_EDIT_LIMITS_V1.refusedReplacements)
          return deferredMismatches(refusals);
        continue;
      }
      steps.push({
        replacement: replacementOffset + position,
        found,
        oldText: replacement.oldText,
        newText: replacement.newText,
      });
      outcomes.push({
        path,
        replacement: replacementOffset + position,
        matches: found.length,
        changed: found.length,
      });
      changedUtf8Bytes +=
        found.length *
        (ENCODER.encode(replacement.oldText).length + ENCODER.encode(replacement.newText).length);
      if (changedUtf8Bytes > SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes) {
        return beside(
          resource("changed-utf8-bytes", SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes, changedUtf8Bytes, {
            kind: "matching",
            mode,
          }),
        );
      }
      pass(replacement);
      // Resolved spans belong to this input; never scan this replacement's inserted bytes.
      current = spliced(current, found, replacement.oldText, replacement.newText);
      if (copies !== undefined) {
        for (let copy = 1; copy < copies.length; copy++)
          skip(position + copy, "merged", replacementOffset + position);
        position += copies.length - 1;
      }
    }
    return Object.freeze({
      ok: true,
      targetSource: current,
      changedUtf8Bytes,
      originalMatches,
      replacements: outcomes,
    });
  }

  const matched: OriginalReplacementMatchV1[] = [...originalMatches];
  let changedUtf8Bytes = 0;
  for (let position = 0; position < replacements.length; position += 1) {
    const replacement = replacements[position]!;
    if (replacement.oldText === replacement.newText) {
      skip(position, "identical");
      continue;
    }
    const found = occurrenceIndexes(original, replacement.oldText, replacement.replaceAll);
    if (countFails(replacement, found.length)) {
      const mismatch: MismatchV1 = [
        path,
        replacementOffset + position,
        mode,
        "working-draft",
        found,
        original,
        matchInputs,
        replacement,
        context,
        original,
        [],
      ];
      deferred.push(mismatch);
      if (deferred.length === SOURCE_EDIT_LIMITS_V1.refusedReplacements)
        return deferredMismatches(refusals);
      continue;
    }
    outcomes.push({
      path,
      replacement: replacementOffset + position,
      matches: found.length,
      changed: found.length,
    });
    const work =
      found.length *
      (ENCODER.encode(replacement.oldText).length + ENCODER.encode(replacement.newText).length);
    changedUtf8Bytes += work;
    if (changedUtf8Bytes > SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes) {
      return beside(
        resource("changed-utf8-bytes", SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes, changedUtf8Bytes, {
          kind: "matching",
          mode,
        }),
      );
    }
    const prior = [...matched].sort((left, right) => left.start - right.start);
    let priorIndex = 0;
    for (const start of found) {
      const end = start + replacement.oldText.length;
      while (
        priorIndex < prior.length &&
        prior[priorIndex]!.start + prior[priorIndex]!.oldLength <= start
      )
        priorIndex++;
      const previous = prior[priorIndex];
      if (previous !== undefined && previous.start < end) {
        return refuse(overlap(path, previous.index, replacementOffset + position));
      }
      matched.push(
        Object.freeze({
          index: replacementOffset + position,
          start,
          oldLength: replacement.oldText.length,
          newText: replacement.newText,
        }),
      );
    }
    pass(replacement);
  }
  const parts: string[] = [];
  let from = 0;
  for (const row of [...matched].sort((left, right) => left.start - right.start)) {
    parts.push(original.slice(from, row.start), row.newText);
    from = row.start + row.oldLength;
  }
  parts.push(original.slice(from));
  const target = parts.join("");
  return Object.freeze({
    ok: true,
    targetSource: target,
    changedUtf8Bytes,
    originalMatches: Object.freeze(matched),
    replacements: outcomes,
  });
}

/**
 * Lower against exactly the requested path subset; absent rows mean absent
 * paths.
 *
 * `matchInputs` is the match-input spelling the bound lifecycle revision
 * registered, and it has no default: a revision-3 registration that forgot it
 * would otherwise emit revision-2 `accepted | draft` repair params, which the
 * revision-3 result owner rejects on the most common refusal there is.
 *
 * `context`, when the host supplies it, lets a zero-match refusal name the one other draft file
 * that holds the oldText.
 */
export async function prepareParsedSourceEditChangeV1(
  parsed: ParsedSourceEditRequestV1,
  acceptedSource: readonly PatchAcceptedSourceFileV1[],
  matchInputs: AuthoringMatchInputSpelling,
  context?: SourceEditMatchContextV1,
): Promise<
  | SourceEditPreparationFailureV1
  | {
      readonly ok: true;
      readonly value: Extract<PreparePatchSourceChangeResultV1, { readonly ok: true }>["value"] & {
        readonly replacements: readonly ReplacementOutcomeV1[];
      };
    }
> {
  const accepted = new Map<string, PatchAcceptedSourceFileV1>();
  const requested = new Set(parsed.paths);
  for (const file of acceptedSource) {
    if (!requested.has(file.path) || !SOURCE_CONTENT_HASH.test(file.contentHash)) {
      throw new TypeError(
        "bound source-edit read returned an unrequested path or invalid content hash",
      );
    }
    if (accepted.has(file.path)) {
      return malformed(
        "operation-precondition",
        "accepted source contains a duplicate path",
        { field: file.path },
        { kind: "matching", mode: parsed.mode, path: file.path },
      );
    }
    accepted.set(file.path, file);
  }

  const replacements: ReplacementOutcomeV1[] = [];
  const operations = new Map<string, ProspectiveSourceDeltaOperationV1>();
  const updates = new Map<
    string,
    {
      readonly targetSource: string;
      readonly replacementCount: number;
      readonly originalMatches: readonly OriginalReplacementMatchV1[];
      readonly steps: OrderedStepV1[];
    }
  >();
  let changedUtf8Bytes = 0;
  // Replacements that failed their count, refused together after every file is read.
  const refusals: CallRefusalsV1 = {
    deferred: [],
    gaveWay: new Set(),
    passed: new Map(),
  };
  const { deferred, gaveWay } = refusals;
  // A missing file or a byte limit passed without the deferred replacements stands beside them.
  const refuse = (failure: SourceEditPreparationFailureV1) =>
    deferred.length === 0 ? failure : deferredMismatches(refusals, failure);
  for (const file of parsed.files) {
    if (gaveWay.has(file.path)) continue;
    const previous = accepted.get(file.path);
    if (file.kind === "write") {
      // Processed work is the prior file plus the supplied file, even when equal.
      changedUtf8Bytes +=
        (previous === undefined ? 0 : ENCODER.encode(previous.source).length) +
        ENCODER.encode(file.source).length;
      if (previous === undefined) {
        operations.set(
          file.path,
          Object.freeze({
            operation: "create",
            path: file.path,
            targetSource: file.source,
          }),
        );
      } else if (previous.source !== file.source) {
        operations.set(
          file.path,
          Object.freeze({
            operation: "replace",
            path: file.path,
            expectedSourceContentHash: previous.contentHash,
            targetSource: file.source,
          }),
        );
      }
      if (changedUtf8Bytes > SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes) {
        return refuse(
          resource("changed-utf8-bytes", SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes, changedUtf8Bytes, {
            kind: "matching",
            mode: parsed.mode,
          }),
        );
      }
      continue;
    }
    if (previous === undefined) {
      return refuse(
        unsupported(file.path, "missing-source", {
          kind: "matching",
          mode: parsed.mode,
          input: "working-draft",
          operation: file.kind,
        }),
      );
    }
    if (file.kind === "delete") {
      changedUtf8Bytes += ENCODER.encode(previous.source).length;
      operations.set(
        file.path,
        Object.freeze({
          operation: "delete",
          path: file.path,
          expectedSourceContentHash: previous.contentHash,
        }),
      );
      if (changedUtf8Bytes > SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes) {
        return refuse(
          resource("changed-utf8-bytes", SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes, changedUtf8Bytes, {
            kind: "matching",
            mode: parsed.mode,
          }),
        );
      }
      continue;
    }
    const scratch = updates.get(file.path);
    const steps = scratch?.steps ?? [];
    const applied = applyReplacements(
      file.path,
      previous.source,
      parsed.mode === "ordered" ? (scratch?.targetSource ?? previous.source) : previous.source,
      file.replacements,
      parsed.mode,
      matchInputs,
      scratch?.replacementCount ?? 0,
      scratch?.originalMatches ?? [],
      steps,
      context,
      refusals,
    );
    if (applied === GAVE_WAY) continue;
    if (!applied.ok) return applied;
    replacements.push(...applied.replacements);
    updates.set(
      file.path,
      Object.freeze({
        targetSource: applied.targetSource,
        replacementCount: (scratch?.replacementCount ?? 0) + file.replacements.length,
        originalMatches: applied.originalMatches,
        steps,
      }),
    );
    changedUtf8Bytes += applied.changedUtf8Bytes;
    if (applied.targetSource !== previous.source) {
      operations.set(
        file.path,
        Object.freeze({
          operation: "replace",
          path: file.path,
          expectedSourceContentHash: previous.contentHash,
          targetSource: applied.targetSource,
        }),
      );
    } else {
      operations.delete(file.path);
    }
    if (changedUtf8Bytes > SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes) {
      return refuse(
        resource("changed-utf8-bytes", SOURCE_EDIT_LIMITS_V1.changedUtf8Bytes, changedUtf8Bytes, {
          kind: "matching",
          mode: parsed.mode,
        }),
      );
    }
  }

  if (deferred.length > 0) return deferredMismatches(refusals);
  const canonicalOperations = Object.freeze(
    [...operations.values()].sort((left, right) => compareCanonicalPath(left.path, right.path)),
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
        replacements: Object.freeze(replacements),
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
      replacements: Object.freeze(replacements),
    }),
  });
}
