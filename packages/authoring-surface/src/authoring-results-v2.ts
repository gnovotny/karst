/**
 * Shared revision-2 authoring mutation result ownership and bounds.
 *
 * Many value owners here are revision-neutral: the head projection, file rows,
 * path arrays, source coverage, the JSON/string/path primitives and the
 * MCP text-wrapper byte oracle are identical under source-authoring revision 3.
 * They are exported so authoring-results-v3.ts reuses one implementation
 * rather than carrying a second copy of the same proof. Only what actually
 * differs by revision takes a parameter: the closed match-input spelling that
 * a KST_PATCH_HUNK_MATCH_FAILED/KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair carries, and the diagnostic owner a phase record
 * validates its nested diagnostic with.
 */

import { isPortableLogicalPath } from "@karst/nf-transform/style-dependency";
import {
  parseRevisionAnnotationV1,
  type RevisionAnnotationV1,
} from "@karst/authoring/project-history-metadata";

import { PATCH_LIMITS_V1 } from "./agent-protocol-patch.js";
import { projectPatchDiagnosticV1 } from "./patch-diagnostic-contract.js";
import {
  ownSelectedReadSourceArgumentsV2,
  ownSelectedSearchSourceArgumentsV2,
  type SelectedReadSourceArgumentsV2,
  type SelectedSearchSourceArgumentsV2,
} from "./patch-source-request-codecs-v2.js";
import { registeredDiagnosticContract } from "./serving.js";
import { modelToolContentV1, type ModelTextBlockV1 } from "./model-tool-text.js";
import { matchesRegisteredDiagnosticRepair } from "./diagnostic-repair-contract.js";

const ENCODER = new TextEncoder();

export const AUTHORING_RESULT_LIMITS_V2 = Object.freeze({
  resultMcpWrapperUtf8Bytes: 65_536,
  completeMcpResultUtf8Bytes: 131_072,
  // One result lists at most the paths one request may address.
  paths: PATCH_LIMITS_V1.fileOperations,
  pathUtf8Bytes: 512,
  headStringUtf8Bytes: 256,
  diagnosticMessageUtf8Bytes: 512,
  diagnosticStringUtf8Bytes: 512,
  diagnosticArrayItems: 40,
  diagnosticObjectMembers: 32,
  diagnosticParamsUtf8Bytes: 4_096,
  diagnosticNestingDepth: 8,
  matchStartLines: 8,
} as const);

export type AuthoringJsonV2 =
  | null
  | boolean
  | number
  | string
  | readonly AuthoringJsonV2[]
  | { readonly [key: string]: AuthoringJsonV2 };

export interface AuthoringHeadV2 {
  readonly sessionId: string;
  readonly walEpoch: string;
  readonly seq: number;
  readonly normalizedProjectId: `npr2_b3:${string}`;
}

export interface AuthoringDiagnosticV2 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly node?: string;
  readonly file?: string;
  readonly line?: number;
  readonly col?: number;
  readonly expected?: string;
  readonly actual?: string;
  readonly tsCode?: number;
  readonly params?: Readonly<Record<string, AuthoringJsonV2>>;
  readonly repair?: {
    readonly id: string;
    readonly params: Readonly<Record<string, AuthoringJsonV2>>;
  };
}

export interface AuthoringDiagnosticSetV2 {
  readonly items: readonly AuthoringDiagnosticV2[];
  readonly omittedCount: number;
}

export interface NonEmptyAuthoringDiagnosticSetV2 {
  readonly items: readonly [AuthoringDiagnosticV2, ...AuthoringDiagnosticV2[]];
  readonly omittedCount: number;
}

export type AuthoringFileV2 =
  | { readonly path: string; readonly state: "present"; readonly contentHash: `b3:${string}` }
  | { readonly path: string; readonly state: "absent" };

export interface AuthoringChangedV2 {
  readonly created: readonly string[];
  readonly updated: readonly string[];
  readonly deleted: readonly string[];
}

export type AcceptedSourceCoverageV2 =
  | { readonly kind: "file" }
  | {
      readonly kind: "lines";
      readonly startLine: number;
      readonly endLine: number;
      readonly endOfFile: boolean;
    }
  | {
      readonly kind: "target";
      readonly startByte: number;
      readonly endByte: number;
    };

export interface AcceptedSourceContextV2 {
  readonly path: string;
  readonly contentHash: `b3:${string}`;
  readonly text: string;
  readonly coverage: AcceptedSourceCoverageV2;
}

export type AuthoringSourceReadRepairParamsV2 = {
  readonly reason: "context-omitted" | "exact-location-unavailable";
  readonly request:
    | {
        readonly tool: "source_read";
        readonly arguments: SelectedReadSourceArgumentsV2;
      }
    | {
        readonly tool: "source_search";
        readonly arguments: SelectedSearchSourceArgumentsV2;
      };
};

export type AuthoringSourceSynchronizationV2 =
  | { readonly kind: "pending" }
  | { readonly kind: "synchronized" }
  | { readonly kind: "not-applicable" }
  | { readonly kind: "held"; readonly diagnostic: AuthoringDiagnosticV2 };

export type AuthoringApplicationV2 =
  | { readonly kind: "active" }
  | { readonly kind: "inactive" }
  | { readonly kind: "unavailable"; readonly diagnostic: AuthoringDiagnosticV2 }
  | { readonly kind: "held"; readonly diagnostic: AuthoringDiagnosticV2 }
  | { readonly kind: "none" };

export type AuthoringServedPromotionV2 =
  | { readonly kind: "served" }
  | { readonly kind: "pending" }
  | { readonly kind: "unavailable"; readonly diagnostic: AuthoringDiagnosticV2 }
  | { readonly kind: "held"; readonly diagnostic: AuthoringDiagnosticV2 }
  | { readonly kind: "none" };

interface AuthoringMutationCommonV2 {
  readonly protocolRevision: 2;
  readonly diagnostics: AuthoringDiagnosticSetV2;
}

export type AuthoringMutationResultV2 =
  | (AuthoringMutationCommonV2 & {
      readonly outcome: "accepted";
      readonly acceptedHead: AuthoringHeadV2;
      readonly sourceChanged: true;
      readonly files: readonly [AuthoringFileV2, ...AuthoringFileV2[]];
      readonly changed: AuthoringChangedV2;
      readonly sourceSynchronization: AuthoringSourceSynchronizationV2;
      readonly application: AuthoringApplicationV2;
      readonly servedPromotion: AuthoringServedPromotionV2;
      readonly sourceContext?: readonly AcceptedSourceContextV2[];
      readonly rewrittenPaths?: readonly string[];
      readonly revisionAnnotation?: RevisionAnnotationV1;
    })
  | (AuthoringMutationCommonV2 & {
      readonly outcome: "unchanged";
      readonly acceptedHead: AuthoringHeadV2;
      readonly sourceChanged: false;
      readonly files: readonly [AuthoringFileV2, ...AuthoringFileV2[]];
      readonly changed: AuthoringChangedV2;
      readonly sourceContext?: readonly AcceptedSourceContextV2[];
      readonly rewrittenPaths?: readonly string[];
    })
  | {
      readonly protocolRevision: 2;
      readonly outcome: "refused" | "stale";
      readonly sourceChanged: false;
      readonly acceptedHead?: AuthoringHeadV2;
      readonly sourceContext?: readonly AcceptedSourceContextV2[];
      readonly diagnostics: NonEmptyAuthoringDiagnosticSetV2;
    }
  | (AuthoringMutationCommonV2 & {
      readonly outcome: "confirmation-required";
      readonly acceptedHead: AuthoringHeadV2;
      readonly confirmation: {
        readonly state: "held";
        readonly reasons: readonly [string, ...string[]];
      };
    })
  | {
      readonly protocolRevision: 2;
      readonly outcome: "reconciling";
      readonly diagnostics: NonEmptyAuthoringDiagnosticSetV2;
    };

export class AuthoringResultBoundError extends RangeError {
  constructor(detail: string) {
    super(detail);
    this.name = "AuthoringResultBoundError";
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function exactRecord(
  value: unknown,
  keys: readonly string[],
  at: string,
): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError(`${at} must be an object`);
  const actual = Reflect.ownKeys(value);
  if (
    actual.length !== keys.length ||
    actual.some((key) => typeof key !== "string" || !keys.includes(key)) ||
    keys.some((key) => !Object.hasOwn(value, key))
  ) {
    throw new TypeError(`${at} has missing or extra fields`);
  }
  return value;
}

export function exactOptionalRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  at: string,
): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError(`${at} must be an object`);
  const allowed = new Set([...required, ...optional]);
  const actual = Reflect.ownKeys(value);
  if (
    actual.some((key) => typeof key !== "string" || !allowed.has(key)) ||
    required.some((key) => !Object.hasOwn(value, key))
  ) {
    throw new TypeError(`${at} has missing or extra fields`);
  }
  return value;
}

function wellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

export function utf8Bytes(value: string): number {
  return ENCODER.encode(value).length;
}

export function ownString(
  value: unknown,
  at: string,
  options: { readonly nonempty?: boolean; readonly maxBytes?: number } = {},
): string {
  if (
    typeof value !== "string" ||
    !wellFormedUtf16(value) ||
    (options.nonempty === true && value.length === 0) ||
    (options.maxBytes !== undefined && utf8Bytes(value) > options.maxBytes)
  ) {
    throw new TypeError(`${at} must be a bounded Unicode scalar string`);
  }
  return value;
}

export function ownSafeInteger(value: unknown, at: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) {
    throw new TypeError(`${at} must be a safe integer at least ${minimum}`);
  }
  return value as number;
}

export function compareUtf8(left: string, right: string): number {
  const a = ENCODER.encode(left);
  const b = ENCODER.encode(right);
  const shared = Math.min(a.length, b.length);
  for (let index = 0; index < shared; index += 1) {
    const difference = a[index]! - b[index]!;
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

export function ownPath(value: unknown, at: string): string {
  const path = ownString(value, at, {
    nonempty: true,
    maxBytes: AUTHORING_RESULT_LIMITS_V2.pathUtf8Bytes,
  });
  if (!isPortableLogicalPath(path)) throw new TypeError(`${at} must be a portable project path`);
  return path;
}

export function ownContentHash(value: unknown, at: string): `b3:${string}` {
  if (typeof value !== "string" || !/^b3:[0-9a-f]{32}$/u.test(value)) {
    throw new TypeError(`${at} must be a source content hash`);
  }
  return value as `b3:${string}`;
}

export function ownPublicHead(value: unknown, at: string): AuthoringHeadV2 {
  const row = exactRecord(value, ["sessionId", "walEpoch", "seq", "normalizedProjectId"], at);
  const normalizedProjectId = ownString(row.normalizedProjectId, `${at}.normalizedProjectId`, {
    nonempty: true,
    maxBytes: AUTHORING_RESULT_LIMITS_V2.headStringUtf8Bytes,
  });
  if (!/^npr2_b3:[0-9a-f]{32}$/u.test(normalizedProjectId)) {
    throw new TypeError(`${at}.normalizedProjectId is invalid`);
  }
  return Object.freeze({
    sessionId: ownString(row.sessionId, `${at}.sessionId`, {
      nonempty: true,
      maxBytes: AUTHORING_RESULT_LIMITS_V2.headStringUtf8Bytes,
    }),
    walEpoch: ownString(row.walEpoch, `${at}.walEpoch`, {
      nonempty: true,
      maxBytes: AUTHORING_RESULT_LIMITS_V2.headStringUtf8Bytes,
    }),
    seq: ownSafeInteger(row.seq, `${at}.seq`),
    normalizedProjectId: normalizedProjectId as `npr2_b3:${string}`,
  });
}

/** Losslessly rename internal `HeadRef.projectId` for the revision-2 public wire. */
export function projectAuthoringHeadV2(value: unknown): AuthoringHeadV2 {
  const row = exactRecord(value, ["sessionId", "walEpoch", "seq", "projectId"], "authoring head");
  return ownPublicHead(
    {
      sessionId: row.sessionId,
      walEpoch: row.walEpoch,
      seq: row.seq,
      normalizedProjectId: row.projectId,
    },
    "authoring head projection",
  );
}

function ownJson(value: unknown, at: string, depth = 0): AuthoringJsonV2 {
  if (depth > AUTHORING_RESULT_LIMITS_V2.diagnosticNestingDepth) {
    throw new TypeError(`${at} exceeds diagnostic JSON depth`);
  }
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") {
    return ownString(value, at, { maxBytes: AUTHORING_RESULT_LIMITS_V2.diagnosticStringUtf8Bytes });
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${at} must be finite`);
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > AUTHORING_RESULT_LIMITS_V2.diagnosticArrayItems) {
      throw new TypeError(`${at} has too many items`);
    }
    return Object.freeze(value.map((item, index) => ownJson(item, `${at}[${index}]`, depth + 1)));
  }
  if (!isRecord(value)) throw new TypeError(`${at} must be JSON`);
  const keys = Reflect.ownKeys(value);
  if (
    keys.some((key) => typeof key !== "string") ||
    keys.length > AUTHORING_RESULT_LIMITS_V2.diagnosticObjectMembers
  ) {
    throw new TypeError(`${at} has invalid members`);
  }
  const output = Object.create(null) as Record<string, AuthoringJsonV2>;
  for (const key of keys as string[]) {
    ownString(key, `${at} key`, { maxBytes: AUTHORING_RESULT_LIMITS_V2.diagnosticStringUtf8Bytes });
    Object.defineProperty(output, key, {
      value: ownJson(value[key], `${at}.${key}`, depth + 1),
      enumerable: true,
      configurable: false,
      writable: false,
    });
  }
  return Object.freeze(output);
}

function ownJsonRecord(value: unknown, at: string): Readonly<Record<string, AuthoringJsonV2>> {
  if (!isRecord(value)) throw new TypeError(`${at} must be a JSON object`);
  const output = ownJson(value, at) as Readonly<Record<string, AuthoringJsonV2>>;
  if (utf8Bytes(canonicalJson(output)) > AUTHORING_RESULT_LIMITS_V2.diagnosticParamsUtf8Bytes) {
    throw new TypeError(`${at} exceeds its JSON byte bound`);
  }
  return output;
}

const DIAGNOSTIC_OPTIONAL_FIELDS = Object.freeze([
  "node",
  "file",
  "line",
  "col",
  "expected",
  "actual",
  "tsCode",
  "params",
  "repair",
] as const);

export function ownEnum(value: unknown, allowed: readonly string[], at: string): string {
  if (typeof value !== "string" || !allowed.includes(value))
    throw new TypeError(`${at} is invalid`);
  return value;
}

/**
 * The closed spelling of the match input a KST_PATCH_HUNK_MATCH_FAILED/KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair names.
 * Element 0 is the whole starting file the request matched against; element 1
 * is the private per-call copy that earlier members of the same request wrote.
 * The revision-2 wire spells them "accepted" and "draft"; revision 3 renames
 * the same two slots to "working-draft" and "patch-scratch".
 *
 * The two spellings are named exactly, not as an arbitrary string pair: a
 * caller cannot admit a third spelling, and a swapped tuple cannot silently
 * invert which slot the original-mode rule requires.
 */
export type AuthoringMatchInputSpelling =
  | readonly ["accepted", "draft"]
  | readonly ["working-draft", "patch-scratch"];

export const AUTHORING_MATCH_INPUTS_V2: AuthoringMatchInputSpelling = Object.freeze([
  "accepted",
  "draft",
] as const);

const V2_EXACT_REPAIR_CODES = Object.freeze([
  "KST_PATCH_HUNK_MATCH_FAILED",
  "KST_PATCH_HUNKS_OVERLAP",
  "KST_PATCH_BASIS_STALE",
  "KST_ACCEPTED_SOURCE_CONTEXT_OMITTED",
  "KST_SOURCE_EDIT_REQUEST_INVALID",
  "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
  "KST_REPLACEMENTS_OVERLAP",
  "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
] as const);

function locationOrder(
  left: { readonly line: number; readonly column: number },
  right: { readonly line: number; readonly column: number },
): number {
  return left.line === right.line ? left.column - right.column : left.line - right.line;
}

function validateExactRepairParams(
  code: string,
  params: Readonly<Record<string, AuthoringJsonV2>>,
  matchInputs: AuthoringMatchInputSpelling,
): void {
  if (code === "KST_PATCH_HUNK_MATCH_FAILED") {
    const row = exactOptionalRecord(
      params,
      ["path", "hunk", "mode", "input", "matches", "startLines", "omittedStartLines"],
      ["partialLinePrefixes", "beforeWindow"],
      "KST_PATCH_HUNK_MATCH_FAILED repair params",
    );
    if (row.beforeWindow !== undefined) {
      const window = exactRecord(
        row.beforeWindow,
        ["line", "searchFrom", "after"],
        "KST_PATCH_HUNK_MATCH_FAILED beforeWindow",
      );
      const line = ownSafeInteger(window.line, "KST_PATCH_HUNK_MATCH_FAILED beforeWindow.line", 1);
      const from = ownSafeInteger(
        window.searchFrom,
        "KST_PATCH_HUNK_MATCH_FAILED beforeWindow.searchFrom",
        2,
      );
      ownEnum(
        window.after,
        ["previous-hunk", "context"],
        "KST_PATCH_HUNK_MATCH_FAILED beforeWindow.after",
      );
      if (row.matches !== 0 || line >= from) {
        throw new TypeError(
          "KST_PATCH_HUNK_MATCH_FAILED beforeWindow requires zero matches and a line before searchFrom",
        );
      }
    }
    ownPath(row.path, "KST_PATCH_HUNK_MATCH_FAILED repair params.path");
    ownSafeInteger(row.hunk, "KST_PATCH_HUNK_MATCH_FAILED repair params.hunk");
    const mode = ownEnum(
      row.mode,
      ["ordered", "original"],
      "KST_PATCH_HUNK_MATCH_FAILED repair params.mode",
    );
    const input = ownEnum(
      row.input,
      matchInputs,
      "KST_PATCH_HUNK_MATCH_FAILED repair params.input",
    );
    if (mode === "original" && input !== matchInputs[0]) {
      throw new TypeError(
        `KST_PATCH_HUNK_MATCH_FAILED original mode must name ${matchInputs[0]} input`,
      );
    }
    const matches = ownSafeInteger(
      row.matches,
      "KST_PATCH_HUNK_MATCH_FAILED repair params.matches",
    );
    if (matches === 1) {
      throw new TypeError("KST_PATCH_HUNK_MATCH_FAILED requires zero or multiple matches");
    }
    if (
      !Array.isArray(row.startLines) ||
      row.startLines.length > AUTHORING_RESULT_LIMITS_V2.matchStartLines
    ) {
      throw new TypeError("KST_PATCH_HUNK_MATCH_FAILED repair params.startLines is invalid");
    }
    const startLines = row.startLines.map((line, index) =>
      ownSafeInteger(line, `KST_PATCH_HUNK_MATCH_FAILED repair params.startLines[${index}]`, 1),
    );
    if (startLines.some((line, index) => index > 0 && startLines[index - 1]! >= line)) {
      throw new TypeError(
        "KST_PATCH_HUNK_MATCH_FAILED repair params.startLines must be sorted and unique",
      );
    }
    const omitted = ownSafeInteger(
      row.omittedStartLines,
      "KST_PATCH_HUNK_MATCH_FAILED repair params.omittedStartLines",
    );
    if (matches !== startLines.length + omitted) {
      throw new TypeError(
        "KST_PATCH_HUNK_MATCH_FAILED match count does not agree with retained start lines",
      );
    }
    if (row.partialLinePrefixes !== undefined) {
      const evidence = exactRecord(
        row.partialLinePrefixes,
        ["candidates", "omittedCandidates", "repair"],
        "KST_PATCH_HUNK_MATCH_FAILED partialLinePrefixes",
      );
      if (
        matches !== 0 ||
        evidence.repair !== "include-full-line-or-use-source-edit" ||
        !Array.isArray(evidence.candidates) ||
        evidence.candidates.length === 0 ||
        evidence.candidates.length > 3
      ) {
        throw new TypeError(
          "KST_PATCH_HUNK_MATCH_FAILED partialLinePrefixes requires zero matches and bounded candidates",
        );
      }
      ownSafeInteger(
        evidence.omittedCandidates,
        "KST_PATCH_HUNK_MATCH_FAILED partialLinePrefixes.omittedCandidates",
      );
      for (const raw of evidence.candidates) {
        const candidate = exactRecord(
          raw,
          ["oldLine", "kind", "line", "column", "text", "startColumn", "endColumn"],
          "KST_PATCH_HUNK_MATCH_FAILED partialLinePrefixes candidate",
        );
        ownSafeInteger(
          candidate.oldLine,
          "KST_PATCH_HUNK_MATCH_FAILED partialLinePrefixes.oldLine",
        );
        ownEnum(
          candidate.kind,
          ["context", "delete"],
          "KST_PATCH_HUNK_MATCH_FAILED partialLinePrefixes.kind",
        );
        ownSafeInteger(candidate.line, "KST_PATCH_HUNK_MATCH_FAILED partialLinePrefixes.line", 1);
        const column = ownSafeInteger(
          candidate.column,
          "KST_PATCH_HUNK_MATCH_FAILED partialLinePrefixes.column",
          2,
        );
        const start = ownSafeInteger(
          candidate.startColumn,
          "KST_PATCH_HUNK_MATCH_FAILED partialLinePrefixes.startColumn",
          1,
        );
        const end = ownSafeInteger(
          candidate.endColumn,
          "KST_PATCH_HUNK_MATCH_FAILED partialLinePrefixes.endColumn",
          column + 1,
        );
        const text = ownString(
          candidate.text,
          "KST_PATCH_HUNK_MATCH_FAILED partialLinePrefixes.text",
        );
        if (start > column || end - start !== text.length || text.length > 96) {
          throw new TypeError(
            "KST_PATCH_HUNK_MATCH_FAILED partialLinePrefixes context must cover the continuation column",
          );
        }
      }
    }
    return;
  }
  if (code === "KST_PATCH_HUNKS_OVERLAP") {
    const row = exactRecord(
      params,
      ["path", "firstHunk", "secondHunk", "mode"],
      "KST_PATCH_HUNKS_OVERLAP repair params",
    );
    ownPath(row.path, "KST_PATCH_HUNKS_OVERLAP repair params.path");
    const first = ownSafeInteger(row.firstHunk, "KST_PATCH_HUNKS_OVERLAP repair params.firstHunk");
    const second = ownSafeInteger(
      row.secondHunk,
      "KST_PATCH_HUNKS_OVERLAP repair params.secondHunk",
    );
    if (row.mode !== "original" || first >= second) {
      throw new TypeError(
        "KST_PATCH_HUNKS_OVERLAP repair params must name ordered distinct original-mode hunks",
      );
    }
    return;
  }
  if (code === "KST_PATCH_BASIS_STALE") {
    const row = exactRecord(params, ["dimensions"], "KST_PATCH_BASIS_STALE repair params");
    if (!Array.isArray(row.dimensions) || row.dimensions.length === 0) {
      throw new TypeError("KST_PATCH_BASIS_STALE repair params.dimensions must be non-empty");
    }
    const dimensions = row.dimensions.map((item, index) =>
      ownEnum(
        item,
        ["sessionId", "walEpoch", "seq", "normalizedProjectId"],
        `KST_PATCH_BASIS_STALE repair params.dimensions[${index}]`,
      ),
    );
    if (new Set(dimensions).size !== dimensions.length) {
      throw new TypeError("KST_PATCH_BASIS_STALE repair params.dimensions must be duplicate-free");
    }
    return;
  }
  if (code === "KST_ACCEPTED_SOURCE_CONTEXT_OMITTED") {
    const row = exactRecord(
      params,
      ["reason", "request"],
      "KST_ACCEPTED_SOURCE_CONTEXT_OMITTED repair params",
    );
    ownEnum(
      row.reason,
      ["context-omitted", "exact-location-unavailable"],
      "KST_ACCEPTED_SOURCE_CONTEXT_OMITTED repair params.reason",
    );
    if (isRecord(row.request) && row.request.tool === "source_read") {
      const request = exactRecord(
        row.request,
        ["tool", "arguments"],
        "KST_ACCEPTED_SOURCE_CONTEXT_OMITTED repair params.request",
      );
      ownSelectedReadSourceArgumentsV2(request.arguments);
      return;
    }
    const request = exactRecord(
      row.request,
      ["tool", "arguments"],
      "KST_ACCEPTED_SOURCE_CONTEXT_OMITTED repair params.request",
    );
    if (request.tool !== "source_search")
      throw new TypeError(
        "KST_ACCEPTED_SOURCE_CONTEXT_OMITTED expected source_read or source_search",
      );
    ownSelectedSearchSourceArgumentsV2(request.arguments);
    return;
  }
  if (code === "KST_SOURCE_EDIT_REQUEST_INVALID") {
    const row = exactOptionalRecord(
      params,
      ["reason"],
      ["field", "index"],
      "KST_SOURCE_EDIT_REQUEST_INVALID repair params",
    );
    ownEnum(
      row.reason,
      ["request-shape", "unpaired-surrogate", "control-character", "operation-precondition"],
      "KST_SOURCE_EDIT_REQUEST_INVALID repair params.reason",
    );
    if (row.field !== undefined) {
      ownString(row.field, "KST_SOURCE_EDIT_REQUEST_INVALID repair params.field", {
        maxBytes: AUTHORING_RESULT_LIMITS_V2.diagnosticStringUtf8Bytes,
      });
    }
    if (row.index !== undefined)
      ownSafeInteger(row.index, "KST_SOURCE_EDIT_REQUEST_INVALID repair params.index");
    return;
  }
  if (code === "KST_REPLACEMENT_MATCH_COUNT_MISMATCH") {
    const row = exactOptionalRecord(
      params,
      ["path", "replacement", "mode", "input", "matches", "locations", "omittedLocations"],
      [
        "replaceAll",
        "expectedMatches",
        "excerpts",
        "omittedExcerpts",
        "indistinguishable",
        "escapedNewline",
        "escapedBackslash",
        "changedBy",
        "elsewhere",
        "sameOldText",
        "lines",
      ],
      "KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params",
    );
    for (const flag of ["escapedNewline", "escapedBackslash"] as const)
      if (row[flag] !== undefined && (row[flag] !== true || row.matches !== 0))
        throw new TypeError(
          `KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.${flag} is invalid`,
        );
    // A zero-match refusal names the earlier replacement that changed the oldText or the one other
    // draft file holding it, and shows the file's lines.
    if (
      (row.elsewhere !== undefined || row.changedBy !== undefined || row.lines !== undefined) &&
      (row.matches !== 0 ||
        (row.elsewhere !== undefined &&
          (row.changedBy !== undefined || row.elsewhere === row.path)) ||
        (row.changedBy !== undefined &&
          (!Number.isSafeInteger(row.changedBy) ||
            (row.changedBy as number) < 0 ||
            (row.changedBy as number) >= (row.replacement as number))) ||
        (row.lines !== undefined &&
          (!Array.isArray(row.lines) ||
            row.lines.length === 0 ||
            row.lines.some((item) => typeof item !== "string"))))
    )
      throw new TypeError(
        "KST_REPLACEMENT_MATCH_COUNT_MISMATCH zero-match changedBy, elsewhere or lines are invalid",
      );
    if (row.elsewhere !== undefined)
      ownPath(row.elsewhere, "KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.elsewhere");
    // A counted replacement found in this file names another file whose same oldText passed.
    if (row.sameOldText !== undefined) {
      ownPath(row.sameOldText, "KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.sameOldText");
      if (
        row.sameOldText === row.path ||
        row.matches === 0 ||
        typeof row.expectedMatches !== "number"
      )
        throw new TypeError(
          "KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.sameOldText is invalid",
        );
    }
    ownPath(row.path, "KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.path");
    ownSafeInteger(
      row.replacement,
      "KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.replacement",
    );
    const mode = ownEnum(
      row.mode,
      ["ordered", "original"],
      "KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.mode",
    );
    const input = ownEnum(
      row.input,
      matchInputs,
      "KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.input",
    );
    if (mode === "original" && input !== matchInputs[0]) {
      throw new TypeError(
        `KST_REPLACEMENT_MATCH_COUNT_MISMATCH original mode must name ${matchInputs[0]} input`,
      );
    }
    const matches = ownSafeInteger(
      row.matches,
      "KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.matches",
    );
    const all = row.replaceAll === true;
    if ((row.replaceAll !== undefined && !all) || (row.expectedMatches !== undefined && !all)) {
      throw new TypeError(
        "KST_REPLACEMENT_MATCH_COUNT_MISMATCH expectedMatches requires replaceAll:true",
      );
    }
    const expected =
      all && row.expectedMatches !== null
        ? ownSafeInteger(
            row.expectedMatches,
            "KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.expectedMatches",
            1,
          )
        : undefined;
    if (matches > 0 && (all ? expected === undefined || matches === expected : matches === 1)) {
      throw new TypeError(
        "KST_REPLACEMENT_MATCH_COUNT_MISMATCH requires zero or multiple matches, or an explicit expectedMatches mismatch",
      );
    }
    if (
      !Array.isArray(row.locations) ||
      row.locations.length > AUTHORING_RESULT_LIMITS_V2.matchStartLines
    ) {
      throw new TypeError(
        "KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.locations is invalid",
      );
    }
    const locations = row.locations.map((item, index) => {
      const location = exactRecord(
        item,
        ["line", "column"],
        `KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.locations[${index}]`,
      );
      return Object.freeze({
        line: ownSafeInteger(
          location.line,
          `KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.locations[${index}].line`,
          1,
        ),
        column: ownSafeInteger(
          location.column,
          `KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.locations[${index}].column`,
          1,
        ),
      });
    });
    if (
      locations.some(
        (location, index) => index > 0 && locationOrder(locations[index - 1]!, location) >= 0,
      )
    ) {
      throw new TypeError(
        "KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.locations must be sorted and unique",
      );
    }
    const omitted = ownSafeInteger(
      row.omittedLocations,
      "KST_REPLACEMENT_MATCH_COUNT_MISMATCH repair params.omittedLocations",
    );
    if (matches !== locations.length + omitted) {
      throw new TypeError(
        "KST_REPLACEMENT_MATCH_COUNT_MISMATCH match count does not agree with retained locations",
      );
    }
    if (
      row.excerpts !== undefined ||
      row.omittedExcerpts !== undefined ||
      row.indistinguishable !== undefined
    ) {
      if (
        !Array.isArray(row.excerpts) ||
        row.excerpts.length > 4 ||
        typeof row.indistinguishable !== "boolean"
      ) {
        throw new TypeError("KST_REPLACEMENT_MATCH_COUNT_MISMATCH match excerpts are invalid");
      }
      let characters = 0;
      for (const [index, item] of row.excerpts.entries()) {
        const excerpt = exactRecord(
          item,
          ["match", "contextLines", "lines", "truncated"],
          "KST_REPLACEMENT_MATCH_COUNT_MISMATCH excerpt",
        );
        if (
          excerpt.match !== index ||
          index >= locations.length ||
          typeof excerpt.truncated !== "boolean" ||
          ownSafeInteger(
            excerpt.contextLines,
            "KST_REPLACEMENT_MATCH_COUNT_MISMATCH contextLines",
            2,
          ) > 8 ||
          !Array.isArray(excerpt.lines) ||
          !excerpt.lines.every((line) => typeof line === "string")
        )
          throw new TypeError("KST_REPLACEMENT_MATCH_COUNT_MISMATCH excerpt is invalid");
        const size = excerpt.lines.join("\n").length;
        if (size > 1_000)
          throw new TypeError("KST_REPLACEMENT_MATCH_COUNT_MISMATCH excerpt is too long");
        characters += size;
      }
      if (
        characters > 4_000 ||
        ownSafeInteger(
          row.omittedExcerpts,
          "KST_REPLACEMENT_MATCH_COUNT_MISMATCH omittedExcerpts",
        ) +
          row.excerpts.length !==
          matches
      ) {
        throw new TypeError(
          "KST_REPLACEMENT_MATCH_COUNT_MISMATCH excerpt bounds or omitted count is invalid",
        );
      }
    }
    return;
  }
  if (code === "KST_REPLACEMENTS_OVERLAP") {
    const row = exactRecord(
      params,
      ["path", "mode", "firstReplacement", "secondReplacement"],
      "KST_REPLACEMENTS_OVERLAP repair params",
    );
    ownPath(row.path, "KST_REPLACEMENTS_OVERLAP repair params.path");
    const first = ownSafeInteger(
      row.firstReplacement,
      "KST_REPLACEMENTS_OVERLAP repair params.firstReplacement",
    );
    const second = ownSafeInteger(
      row.secondReplacement,
      "KST_REPLACEMENTS_OVERLAP repair params.secondReplacement",
    );
    if (row.mode !== "original" || first >= second) {
      throw new TypeError(
        "KST_REPLACEMENTS_OVERLAP repair params must name ordered distinct original-mode replacements",
      );
    }
    return;
  }
  if (code === "KST_SOURCE_EDIT_REQUEST_TOO_LARGE") {
    const row = exactRecord(
      params,
      ["axis", "limit", "actual"],
      "KST_SOURCE_EDIT_REQUEST_TOO_LARGE repair params",
    );
    ownEnum(
      row.axis,
      [
        "encoded-request-utf8-bytes",
        "source-utf8-bytes",
        "file-operations",
        "replacements",
        "path-utf8-bytes",
        "changed-utf8-bytes",
      ],
      "KST_SOURCE_EDIT_REQUEST_TOO_LARGE repair params.axis",
    );
    ownSafeInteger(row.limit, "KST_SOURCE_EDIT_REQUEST_TOO_LARGE repair params.limit");
    ownSafeInteger(row.actual, "KST_SOURCE_EDIT_REQUEST_TOO_LARGE repair params.actual");
  }
}

/**
 * Validate and own one registered diagnostic. Every rule but the closed
 * KST_PATCH_HUNK_MATCH_FAILED/KST_REPLACEMENT_MATCH_COUNT_MISMATCH match-input spelling is shared by every source-authoring
 * revision, so the spelling is the only parameter.
 */
export function ownRegisteredAuthoringDiagnostic(
  value: unknown,
  matchInputs: AuthoringMatchInputSpelling,
): AuthoringDiagnosticV2 {
  const row = exactOptionalRecord(
    value,
    ["code", "fault", "message"],
    DIAGNOSTIC_OPTIONAL_FIELDS,
    "authoring diagnostic",
  );
  const code = ownString(row.code, "authoring diagnostic.code", { nonempty: true, maxBytes: 512 });
  if (code === "KST_ACCEPTED_HEAD_CHANGED") {
    throw new TypeError(
      `authoring diagnostic ${code} requires an explicit revision-2 head projection`,
    );
  }
  if (!(V2_EXACT_REPAIR_CODES as readonly string[]).includes(code)) {
    // Preserve every unaffected patch protocol or project diagnostic's exact v1 parameter
    // contract. Revision 2 changes only the explicitly routed codes above.
    projectPatchDiagnosticV1(value);
  }
  const fault = ownEnum(row.fault, ["user", "system"], "authoring diagnostic.fault") as
    | "user"
    | "system";
  const message = ownString(row.message, "authoring diagnostic.message", {
    maxBytes: AUTHORING_RESULT_LIMITS_V2.diagnosticMessageUtf8Bytes,
  });
  const registered = registeredDiagnosticContract(code);
  if (registered === undefined)
    throw new TypeError(`authoring diagnostic ${code} is not registered`);

  const suppliedRepair =
    row.repair === undefined
      ? undefined
      : exactOptionalRecord(row.repair, ["id"], ["params"], "authoring diagnostic.repair");
  const expectedRepairId = registered.repairId;
  if (fault !== registered.fault)
    throw new TypeError(`authoring diagnostic ${code} fault does not match registry`);
  if (expectedRepairId === null) {
    if (suppliedRepair !== undefined)
      throw new TypeError(`authoring diagnostic ${code} has no registered repair`);
  } else if (
    suppliedRepair === undefined ||
    !matchesRegisteredDiagnosticRepair(code, expectedRepairId, suppliedRepair)
  ) {
    throw new TypeError(`authoring diagnostic ${code} repair does not match registry`);
  }

  const output: Record<string, unknown> = { code, fault, message };
  for (const field of ["node", "file", "expected", "actual"] as const) {
    if (row[field] !== undefined)
      output[field] = ownString(row[field], `authoring diagnostic.${field}`, {
        maxBytes: AUTHORING_RESULT_LIMITS_V2.diagnosticStringUtf8Bytes,
      });
  }
  for (const field of ["line", "col", "tsCode"] as const) {
    if (row[field] !== undefined)
      output[field] = ownSafeInteger(row[field], `authoring diagnostic.${field}`);
  }
  if (row.params !== undefined)
    output.params = ownJsonRecord(row.params, "authoring diagnostic.params");
  if (expectedRepairId !== null) {
    const params = ownJsonRecord(
      suppliedRepair?.params ?? {},
      "authoring diagnostic.repair.params",
    );
    validateExactRepairParams(code, params, matchInputs);
    output.repair = Object.freeze({ id: suppliedRepair!.id, params });
  }
  return Object.freeze(output) as unknown as AuthoringDiagnosticV2;
}

/** Validate and own one registered diagnostic under revision-2 parameter rules. */
export function ownAuthoringDiagnosticV2(value: unknown): AuthoringDiagnosticV2 {
  return ownRegisteredAuthoringDiagnostic(value, AUTHORING_MATCH_INPUTS_V2);
}

/**
 * Own one bounded diagnostic set. `ownDiagnostic` is the revision's diagnostic
 * owner, so a revision-3 set validates its items under revision-3 rules.
 */
export function ownAuthoringDiagnosticSet(
  value: unknown,
  nonempty: boolean,
  ownDiagnostic: (item: unknown) => AuthoringDiagnosticV2 = ownAuthoringDiagnosticV2,
): AuthoringDiagnosticSetV2 {
  const row = exactRecord(value, ["items", "omittedCount"], "authoring result.diagnostics");
  if (!Array.isArray(row.items) || (nonempty && row.items.length === 0)) {
    throw new TypeError("authoring result.diagnostics.items is invalid");
  }
  const suppliedOmitted = ownSafeInteger(
    row.omittedCount,
    "authoring result.diagnostics.omittedCount",
  );
  const retainedRaw = row.items.slice(0, AUTHORING_RESULT_LIMITS_V2.diagnosticArrayItems);
  const items = Object.freeze(retainedRaw.map((item) => ownDiagnostic(item)));
  const omittedCount = suppliedOmitted + row.items.length - retainedRaw.length;
  if (!Number.isSafeInteger(omittedCount))
    throw new AuthoringResultBoundError("diagnostic omittedCount overflow");
  if (nonempty && items.length === 0)
    throw new AuthoringResultBoundError("one required diagnostic cannot fit");
  return Object.freeze({ items, omittedCount });
}

function ownDiagnostics(value: unknown, nonempty: boolean): AuthoringDiagnosticSetV2 {
  return ownAuthoringDiagnosticSet(value, nonempty);
}

export function ownFiles(value: unknown): readonly [AuthoringFileV2, ...AuthoringFileV2[]] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > AUTHORING_RESULT_LIMITS_V2.paths
  ) {
    throw new TypeError("authoring result.files must be a bounded non-empty array");
  }
  const files = value.map((raw, index): AuthoringFileV2 => {
    if (!isRecord(raw) || raw.state === "present") {
      const row = exactRecord(
        raw,
        ["path", "state", "contentHash"],
        `authoring result.files[${index}]`,
      );
      if (row.state !== "present")
        throw new TypeError(`authoring result.files[${index}].state is invalid`);
      return Object.freeze({
        path: ownPath(row.path, `authoring result.files[${index}].path`),
        state: "present",
        contentHash: ownContentHash(
          row.contentHash,
          `authoring result.files[${index}].contentHash`,
        ),
      });
    }
    const row = exactRecord(raw, ["path", "state"], `authoring result.files[${index}]`);
    if (row.state !== "absent")
      throw new TypeError(`authoring result.files[${index}].state is invalid`);
    return Object.freeze({
      path: ownPath(row.path, `authoring result.files[${index}].path`),
      state: "absent",
    });
  });
  if (
    files.some((file, index) => index > 0 && compareUtf8(files[index - 1]!.path, file.path) >= 0)
  ) {
    throw new TypeError("authoring result.files must be UTF-8 sorted and duplicate-free");
  }
  return Object.freeze(files) as unknown as readonly [AuthoringFileV2, ...AuthoringFileV2[]];
}

export function ownPathArray(value: unknown, at: string): readonly string[] {
  if (!Array.isArray(value) || value.length > AUTHORING_RESULT_LIMITS_V2.paths) {
    throw new TypeError(`${at} must be a bounded array`);
  }
  const paths = value.map((path, index) => ownPath(path, `${at}[${index}]`));
  if (paths.some((path, index) => index > 0 && compareUtf8(paths[index - 1]!, path) >= 0)) {
    throw new TypeError(`${at} must be UTF-8 sorted and duplicate-free`);
  }
  return Object.freeze(paths);
}

/**
 * The sorted paths whose accepted bytes differ from the bytes the
 * request submitted, because Karst repaired or reprinted them. Omitted when
 * there is none, so a present list is never empty.
 */
export function ownRewrittenPathsV2(value: unknown): readonly string[] {
  const paths = ownPathArray(value, "authoring result.rewrittenPaths");
  if (paths.length === 0)
    throw new TypeError("authoring result.rewrittenPaths must be omitted when empty");
  return paths;
}

function ownChanged(value: unknown, files: readonly AuthoringFileV2[]): AuthoringChangedV2 {
  const row = exactRecord(value, ["created", "updated", "deleted"], "authoring result.changed");
  const changed = Object.freeze({
    created: ownPathArray(row.created, "authoring result.changed.created"),
    updated: ownPathArray(row.updated, "authoring result.changed.updated"),
    deleted: ownPathArray(row.deleted, "authoring result.changed.deleted"),
  });
  const all = [...changed.created, ...changed.updated, ...changed.deleted];
  if (all.length > AUTHORING_RESULT_LIMITS_V2.paths || new Set(all).size !== all.length) {
    throw new TypeError("authoring result.changed categories must be bounded and disjoint");
  }
  const states = new Map(files.map((file) => [file.path, file.state]));
  if (
    changed.created.some((path) => states.get(path) !== "present") ||
    changed.updated.some((path) => states.get(path) !== "present") ||
    changed.deleted.some((path) => states.get(path) !== "absent")
  ) {
    throw new TypeError("authoring result.changed must agree with files");
  }
  return changed;
}

export function ownCoverage(value: unknown, text: string, at: string): AcceptedSourceCoverageV2 {
  if (!isRecord(value) || typeof value.kind !== "string") throw new TypeError(`${at} is invalid`);
  if (value.kind === "file") {
    exactRecord(value, ["kind"], at);
    return Object.freeze({ kind: "file" });
  }
  if (value.kind === "lines") {
    const row = exactRecord(value, ["kind", "startLine", "endLine", "endOfFile"], at);
    const startLine = ownSafeInteger(row.startLine, `${at}.startLine`, 1);
    const endLine = ownSafeInteger(row.endLine, `${at}.endLine`);
    if (typeof row.endOfFile !== "boolean") throw new TypeError(`${at}.endOfFile is invalid`);
    const logicalLines = sourceLineCount(text);
    const expectedEndLine = logicalLines === 0 ? startLine - 1 : startLine + logicalLines - 1;
    if (
      endLine !== expectedEndLine ||
      logicalLines > 1_000 ||
      (row.endOfFile === false && (logicalLines === 0 || !text.endsWith("\n")))
    ) {
      throw new TypeError(`${at} line coverage does not agree with text`);
    }
    return Object.freeze({ kind: "lines", startLine, endLine, endOfFile: row.endOfFile });
  }
  if (value.kind === "target") {
    const row = exactRecord(value, ["kind", "startByte", "endByte"], at);
    const startByte = ownSafeInteger(row.startByte, `${at}.startByte`);
    const endByte = ownSafeInteger(row.endByte, `${at}.endByte`, startByte);
    if (endByte - startByte !== utf8Bytes(text)) {
      throw new TypeError(`${at} byte span does not agree with text`);
    }
    return Object.freeze({ kind: "target", startByte, endByte });
  }
  throw new TypeError(`${at}.kind is invalid`);
}

function sourceLineCount(text: string): number {
  if (text.length === 0) return 0;
  let lines = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "\n") continue;
    lines += 1;
    start = index + 1;
  }
  if (start < text.length) lines += 1;
  return lines;
}

function ownSourceContext(value: unknown): readonly AcceptedSourceContextV2[] {
  if (!Array.isArray(value) || value.length > AUTHORING_RESULT_LIMITS_V2.paths) {
    throw new TypeError("authoring result.sourceContext must be a bounded array");
  }
  const context = value.map((raw, index): AcceptedSourceContextV2 => {
    const at = `authoring result.sourceContext[${index}]`;
    const row = exactRecord(raw, ["path", "contentHash", "text", "coverage"], at);
    const text = ownString(row.text, `${at}.text`);
    return Object.freeze({
      path: ownPath(row.path, `${at}.path`),
      contentHash: ownContentHash(row.contentHash, `${at}.contentHash`),
      text,
      coverage: ownCoverage(row.coverage, text, `${at}.coverage`),
    });
  });
  if (
    context.some(
      (item, index) => index > 0 && compareUtf8(context[index - 1]!.path, item.path) >= 0,
    )
  ) {
    throw new TypeError("authoring result.sourceContext must be UTF-8 sorted and duplicate-free");
  }
  return Object.freeze(context);
}

function requireContextFileCoherence(
  context: readonly AcceptedSourceContextV2[] | undefined,
  files: readonly AuthoringFileV2[],
): void {
  if (context === undefined) return;
  const addressed = new Map(files.map((file) => [file.path, file] as const));
  for (const item of context) {
    const file = addressed.get(item.path);
    if (file !== undefined && (file.state !== "present" || file.contentHash !== item.contentHash)) {
      throw new TypeError("authoring result.sourceContext does not agree with files");
    }
  }
}

function ownPhaseDiagnostic(
  value: unknown,
  at: string,
  ownDiagnostic: (item: unknown) => AuthoringDiagnosticV2,
): AuthoringDiagnosticV2 {
  try {
    return ownDiagnostic(value);
  } catch (error) {
    throw new TypeError(
      `${at} is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * `ownDiagnostic` is required on every phase owner. The revision decides which
 * spelling a nested phase diagnostic may carry, so defaulting it to the
 * revision-2 owner would let a revision-3 call site that forgot the argument
 * validate its diagnostics under the wrong spelling and still succeed.
 */
export function ownSourceSynchronization(
  value: unknown,
  ownDiagnostic: (item: unknown) => AuthoringDiagnosticV2,
): AuthoringSourceSynchronizationV2 {
  if (!isRecord(value) || typeof value.kind !== "string")
    throw new TypeError("sourceSynchronization is invalid");
  if (
    value.kind === "pending" ||
    value.kind === "synchronized" ||
    value.kind === "not-applicable"
  ) {
    exactRecord(value, ["kind"], "sourceSynchronization");
    return Object.freeze({ kind: value.kind });
  }
  if (value.kind === "held") {
    const row = exactRecord(value, ["kind", "diagnostic"], "sourceSynchronization");
    return Object.freeze({
      kind: "held",
      diagnostic: ownPhaseDiagnostic(
        row.diagnostic,
        "sourceSynchronization.diagnostic",
        ownDiagnostic,
      ),
    });
  }
  throw new TypeError("sourceSynchronization.kind is invalid");
}

export function ownApplication(
  value: unknown,
  ownDiagnostic: (item: unknown) => AuthoringDiagnosticV2,
): AuthoringApplicationV2 {
  if (!isRecord(value) || typeof value.kind !== "string")
    throw new TypeError("application is invalid");
  if (value.kind === "active" || value.kind === "inactive" || value.kind === "none") {
    exactRecord(value, ["kind"], "application");
    return Object.freeze({ kind: value.kind });
  }
  if (value.kind === "unavailable" || value.kind === "held") {
    const row = exactRecord(value, ["kind", "diagnostic"], "application");
    return Object.freeze({
      kind: value.kind,
      diagnostic: ownPhaseDiagnostic(row.diagnostic, "application.diagnostic", ownDiagnostic),
    });
  }
  throw new TypeError("application.kind is invalid");
}

export function ownServedPromotion(
  value: unknown,
  ownDiagnostic: (item: unknown) => AuthoringDiagnosticV2,
): AuthoringServedPromotionV2 {
  if (!isRecord(value) || typeof value.kind !== "string")
    throw new TypeError("servedPromotion is invalid");
  if (value.kind === "served" || value.kind === "pending" || value.kind === "none") {
    exactRecord(value, ["kind"], "servedPromotion");
    return Object.freeze({ kind: value.kind });
  }
  if (value.kind === "unavailable" || value.kind === "held") {
    const row = exactRecord(value, ["kind", "diagnostic"], "servedPromotion");
    return Object.freeze({
      kind: value.kind,
      diagnostic: ownPhaseDiagnostic(row.diagnostic, "servedPromotion.diagnostic", ownDiagnostic),
    });
  }
  throw new TypeError("servedPromotion.kind is invalid");
}

function ownConfirmation(value: unknown): {
  readonly state: "held";
  readonly reasons: readonly [string, ...string[]];
} {
  const row = exactRecord(value, ["state", "reasons"], "authoring result.confirmation");
  if (row.state !== "held" || !Array.isArray(row.reasons) || row.reasons.length === 0) {
    throw new TypeError("authoring result.confirmation is invalid");
  }
  const reasons = row.reasons.map((reason, index) =>
    ownString(reason, `authoring result.confirmation.reasons[${index}]`, {
      nonempty: true,
      maxBytes: 512,
    }),
  );
  if (reasons.some((reason, index) => index > 0 && compareUtf8(reasons[index - 1]!, reason) >= 0)) {
    throw new TypeError(
      "authoring result.confirmation reasons must be UTF-8 sorted and duplicate-free",
    );
  }
  return Object.freeze({
    state: "held",
    reasons: Object.freeze(reasons) as unknown as readonly [string, ...string[]],
  });
}

function ownMutation(value: unknown): AuthoringMutationResultV2 {
  if (!isRecord(value) || value.protocolRevision !== 2 || typeof value.outcome !== "string") {
    throw new TypeError("authoring mutation result is invalid");
  }
  if (value.outcome === "accepted") {
    const row = exactOptionalRecord(
      value,
      [
        "protocolRevision",
        "outcome",
        "acceptedHead",
        "sourceChanged",
        "files",
        "changed",
        "diagnostics",
        "sourceSynchronization",
        "application",
        "servedPromotion",
      ],
      ["sourceContext", "rewrittenPaths", "revisionAnnotation"],
      "accepted authoring result",
    );
    if (row.sourceChanged !== true)
      throw new TypeError("accepted authoring result must change source");
    const files = ownFiles(row.files);
    const changed = ownChanged(row.changed, files);
    const sourceContext =
      row.sourceContext === undefined ? undefined : ownSourceContext(row.sourceContext);
    requireContextFileCoherence(sourceContext, files);
    if (changed.created.length + changed.updated.length + changed.deleted.length === 0) {
      throw new TypeError("accepted authoring result must report a non-empty source delta");
    }
    const sourceSynchronization = ownSourceSynchronization(
      row.sourceSynchronization,
      ownAuthoringDiagnosticV2,
    );
    const application = ownApplication(row.application, ownAuthoringDiagnosticV2);
    const servedPromotion = ownServedPromotion(row.servedPromotion, ownAuthoringDiagnosticV2);
    if (
      application.kind !== "active" &&
      servedPromotion.kind !== "none" &&
      servedPromotion.kind !== "pending"
    ) {
      throw new TypeError("served promotion requires active application");
    }
    return Object.freeze({
      protocolRevision: 2,
      outcome: "accepted",
      acceptedHead: ownPublicHead(row.acceptedHead, "authoring result.acceptedHead"),
      sourceChanged: true,
      files,
      changed,
      diagnostics: ownDiagnostics(row.diagnostics, false),
      sourceSynchronization,
      application,
      servedPromotion,
      ...(sourceContext === undefined ? {} : { sourceContext }),
      ...(row.rewrittenPaths === undefined
        ? {}
        : { rewrittenPaths: ownRewrittenPathsV2(row.rewrittenPaths) }),
      ...(row.revisionAnnotation === undefined
        ? {}
        : { revisionAnnotation: parseRevisionAnnotationV1(row.revisionAnnotation) }),
    });
  }
  if (value.outcome === "unchanged") {
    const row = exactOptionalRecord(
      value,
      [
        "protocolRevision",
        "outcome",
        "acceptedHead",
        "sourceChanged",
        "files",
        "changed",
        "diagnostics",
      ],
      ["sourceContext", "rewrittenPaths"],
      "unchanged authoring result",
    );
    if (row.sourceChanged !== false)
      throw new TypeError("unchanged authoring result sourceChanged must be false");
    const files = ownFiles(row.files);
    const changed = ownChanged(row.changed, files);
    const sourceContext =
      row.sourceContext === undefined ? undefined : ownSourceContext(row.sourceContext);
    requireContextFileCoherence(sourceContext, files);
    if (changed.created.length + changed.updated.length + changed.deleted.length !== 0) {
      throw new TypeError("unchanged authoring result.changed must be empty");
    }
    return Object.freeze({
      protocolRevision: 2,
      outcome: "unchanged",
      acceptedHead: ownPublicHead(row.acceptedHead, "authoring result.acceptedHead"),
      sourceChanged: false,
      files,
      changed,
      diagnostics: ownDiagnostics(row.diagnostics, false),
      ...(sourceContext === undefined ? {} : { sourceContext }),
      ...(row.rewrittenPaths === undefined
        ? {}
        : { rewrittenPaths: ownRewrittenPathsV2(row.rewrittenPaths) }),
    });
  }
  if (value.outcome === "refused" || value.outcome === "stale") {
    const row = exactOptionalRecord(
      value,
      ["protocolRevision", "outcome", "sourceChanged", "diagnostics"],
      ["acceptedHead", "sourceContext"],
      `${value.outcome} authoring result`,
    );
    if (row.sourceChanged !== false)
      throw new TypeError(`${value.outcome} sourceChanged must be false`);
    if (row.sourceContext !== undefined && row.acceptedHead === undefined) {
      throw new TypeError(`${value.outcome} sourceContext requires acceptedHead`);
    }
    return Object.freeze({
      protocolRevision: 2,
      outcome: value.outcome,
      sourceChanged: false,
      ...(row.acceptedHead === undefined
        ? {}
        : {
            acceptedHead: ownPublicHead(row.acceptedHead, "authoring result.acceptedHead"),
          }),
      ...(row.sourceContext === undefined
        ? {}
        : { sourceContext: ownSourceContext(row.sourceContext) }),
      diagnostics: ownDiagnostics(row.diagnostics, true) as NonEmptyAuthoringDiagnosticSetV2,
    });
  }
  if (value.outcome === "confirmation-required") {
    const row = exactRecord(
      value,
      ["protocolRevision", "outcome", "acceptedHead", "confirmation", "diagnostics"],
      "confirmation-required authoring result",
    );
    return Object.freeze({
      protocolRevision: 2,
      outcome: "confirmation-required",
      acceptedHead: ownPublicHead(row.acceptedHead, "authoring result.acceptedHead"),
      confirmation: ownConfirmation(row.confirmation),
      diagnostics: ownDiagnostics(row.diagnostics, false),
    });
  }
  if (value.outcome === "reconciling") {
    const row = exactRecord(
      value,
      ["protocolRevision", "outcome", "diagnostics"],
      "reconciling authoring result",
    );
    return Object.freeze({
      protocolRevision: 2,
      outcome: "reconciling",
      diagnostics: ownDiagnostics(row.diagnostics, true) as NonEmptyAuthoringDiagnosticSetV2,
    });
  }
  throw new TypeError("authoring mutation result outcome is invalid");
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => compareUtf8(left, right));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The text-bound byte oracle of one result: the larger of the model text the result frames as
 * (`{"content": modelToolContentV1(value)}`, numbered read lines and rendered modules included)
 * and the whole value as one JSON text block. Both under the bound keep the complete result,
 * text and `structuredContent`, under its own bound.
 */
export function authoringResultMcpWrapperBytes(value: unknown): number {
  const text = canonicalJson(value);
  return Math.max(
    utf8Bytes(`{"content":[{"type":"text","text":${JSON.stringify(text)}}]}`),
    utf8Bytes(canonicalJson({ content: modelToolContentV1(value) })),
  );
}

export interface JsonDomainMcpResultV1 {
  readonly content: readonly ModelTextBlockV1[];
  readonly structuredContent: Readonly<Record<string, unknown>>;
}

/**
 * Frame both projections from one canonical domain object, preserving the text budget:
 * `structuredContent` is the whole object, `content` the text a model reads of it
 * (`modelToolContentV1`).
 */
export function jsonDomainMcpResultV1(
  value: unknown,
  boundedSourceFamily = true,
): JsonDomainMcpResultV1 {
  const structuredContent: unknown = JSON.parse(canonicalJson(value));
  if (!isRecord(structuredContent)) throw new TypeError("MCP domain result must be an object");
  const result = Object.freeze({
    content: modelToolContentV1(structuredContent),
    structuredContent: Object.freeze(structuredContent),
  });
  if (
    boundedSourceFamily &&
    (authoringResultMcpWrapperBytes(structuredContent) >
      AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes ||
      utf8Bytes(canonicalJson(result)) > AUTHORING_RESULT_LIMITS_V2.completeMcpResultUtf8Bytes)
  ) {
    throw new AuthoringResultBoundError(
      "MCP domain result exceeds its text or complete-result bound",
    );
  }
  return result;
}

/**
 * Check correspondence when a structured projection accompanies an existing text decoder:
 * `decoded` is the JSON of the first text block, which is the structured content's model text.
 */
export function assertMcpResultCorrespondenceV1(
  wrapper: Record<string, unknown>,
  decoded: unknown,
): void {
  if (
    Object.hasOwn(wrapper, "structuredContent") &&
    (!isRecord(wrapper.structuredContent) ||
      modelToolContentV1(wrapper.structuredContent)[0]!.text !== canonicalJson(decoded))
  ) {
    throw new TypeError("MCP structured content does not correspond to its text result");
  }
}

/** The same oracle, typed for one revision-2 mutation result. */
export function authoringMutationResultMcpBytesV2(value: AuthoringMutationResultV2): number {
  return authoringResultMcpWrapperBytes(value);
}

/**
 * Diagnostics a bounded result may never shed, whatever their position.
 *
 * KST_ADMISSION_REASONS_REPORTED carries the admission reasons for a change the policy allowed only
 * because `admission.confirmations` is off. It is the sole copy of them, so
 * shedding it would let an authority widening land unreported, which
 * is forbidden: an authority widening never lands silently; the gate stops
 * asking, not reporting.
 */
export const RESERVED_AUTHORING_DIAGNOSTIC_CODES_V2 = Object.freeze([
  "KST_ADMISSION_REASONS_REPORTED",
] as const);

export function isReservedAuthoringDiagnosticCodeV2(code: string): boolean {
  return (RESERVED_AUTHORING_DIAGNOSTIC_CODES_V2 as readonly string[]).includes(code);
}

/**
 * Keep the longest trusted prefix of the optional diagnostics, plus every
 * reserved row wherever it sits. Order is preserved and `omittedCount` counts
 * exactly the rows that went.
 */
export function retainedDiagnosticItems<T extends { readonly code: string }>(
  items: readonly T[],
  prefix: number,
): readonly T[] {
  return Object.freeze(
    items.filter((item, index) => index < prefix || isReservedAuthoringDiagnosticCodeV2(item.code)),
  );
}

function boundDiagnostics(value: AuthoringMutationResultV2): AuthoringMutationResultV2 {
  if (
    authoringMutationResultMcpBytesV2(value) <= AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes
  ) {
    return value;
  }
  if ("sourceContext" in value) {
    throw new AuthoringResultBoundError(
      "optional source context prevents the mutation result from fitting",
    );
  }
  const minimum =
    value.outcome === "refused" || value.outcome === "stale" || value.outcome === "reconciling"
      ? 1
      : 0;
  for (let count = value.diagnostics.items.length - 1; count >= minimum; count -= 1) {
    const items = retainedDiagnosticItems(value.diagnostics.items, count);
    const omittedCount =
      value.diagnostics.omittedCount + value.diagnostics.items.length - items.length;
    if (!Number.isSafeInteger(omittedCount))
      throw new AuthoringResultBoundError("diagnostic omittedCount overflow");
    const candidate = Object.freeze({
      ...value,
      diagnostics: Object.freeze({ items, omittedCount }),
    }) as AuthoringMutationResultV2;
    if (
      authoringMutationResultMcpBytesV2(candidate) <=
      AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes
    ) {
      return candidate;
    }
  }
  throw new AuthoringResultBoundError(
    "material mutation facts cannot fit the complete MCP result bound",
  );
}

/** Re-own, close and bound one revision-2 mutation result. */
export function ownAuthoringMutationResultV2(value: unknown): AuthoringMutationResultV2 {
  return boundDiagnostics(ownMutation(value));
}

export { AUTHORING_MUTATION_RESULT_SCHEMA_V2 } from "./authoring-results-v2.schemas.js";
