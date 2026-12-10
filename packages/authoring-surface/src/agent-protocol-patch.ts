import { toolDescription } from "./prompt-fragment.js";
import { AUTHORING_MUTATION_RESULT_SCHEMA_V2 } from "./authoring-results-v2.schemas.js";
/**
 * Frozen public contract for the `patch` protocol.
 *
 * This table owns names, schemas, grammar tokens, bounds, prompt rules, result shapes, and
 * the closed diagnostic union. The production definition imports this table so
 * registration cannot fork the public contract.
 */

import type { AdvertisedToolSpecV1 } from "./final-authoring-surface.js";
import type { RegistryContract } from "./registry/diagnostics";
import { TOOL_INVOCATION_ID_PATTERN_V1 } from "./tool-invocation-context-v1";
import { PATCH_INPUT_LARK } from "./patch-input-grammar.js";
import { TOOL_INPUT_LARK_META_KEY } from "./final-authoring-surface.js";
import { REVISION_METADATA_INPUT_SCHEMA_V1 } from "./revision-metadata-input-schema.js";

export const PATCH_PROTOCOL_ID = "patch" as const;

export const PATCH_TOOL_NAMES_V1 = Object.freeze([
  "apply_patch",
  "source_list",
  "source_read",
  "source_search",
] as const);

export type PatchToolNameV1 = (typeof PATCH_TOOL_NAMES_V1)[number];

export const PATCH_IMPACT_AXES_V1 = Object.freeze([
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
] as const);

export type PatchImpactAxisV1 = (typeof PATCH_IMPACT_AXES_V1)[number];

export const PATCH_ENVELOPE_TOKENS_V1 = Object.freeze({
  begin: "*** Begin Patch",
  end: "*** End Patch",
  mode: "*** Mode: ",
  modes: Object.freeze(["ordered", "original"] as const),
  addFile: "*** Add File: ",
  updateFile: "*** Update File: ",
  deleteFile: "*** Delete File: ",
  moveTo: "*** Move to: ",
  hunk: "@@",
  namedHunk: "@@ ",
  endOfFile: "*** End of File",
  contextPrefix: " ",
  deletePrefix: "-",
  addPrefix: "+",
  lineFeed: "\n",
} as const);

export const PATCH_LIMITS_V1 = Object.freeze({
  envelopeUtf8Bytes: 262_144,
  fileOperations: 64,
  updateHunks: 128,
  pathUtf8Bytes: 512,
  acceptedHeadStringUtf8Bytes: 256,
  changedUtf8Bytes: 524_288,
  searchPreviewUtf8Bytes: 2_048,
  sourceObservationResultUtf8Bytes: 65_536,
  mutationResultUtf8Bytes: 65_536,
  listDefaultLimit: 100,
  listMaximumLimit: 200,
  cursorUtf8Bytes: 2_048,
  readSelections: 16,
  readDefaultLineCount: 200,
  readMaximumLineCount: 1_000,
  searchQueryUtf8Bytes: 256,
  searchDefaultLimit: 50,
  searchMaximumLimit: 100,
  diagnosticMessageUtf8Bytes: 512,
  diagnosticRepairStringUtf8Bytes: 512,
  diagnosticRepairArrayItems: 40,
  diagnosticRepairObjectMembers: 32,
  diagnosticRepairJsonUtf8Bytes: 4_096,
  diagnosticRepairNestingDepth: 8,
} as const);

export const PATCH_INVOCATION_ID_PATTERN_V1 = TOOL_INVOCATION_ID_PATTERN_V1;
export const PATCH_SOURCE_CONTENT_HASH_PATTERN_V1 = "^b3:[0-9a-f]{32}$" as const;

export interface PatchHeadRefV1 {
  readonly sessionId: string; // 1..256 UTF-8 bytes
  readonly walEpoch: string; // 1..256 UTF-8 bytes
  readonly seq: number;
  readonly normalizedProjectId: `npr2_b3:${string}`; // 1..256 UTF-8 bytes
}

export type PatchSourceContentHashV1 = `b3:${string}`;

export type JsonValueV1 =
  | null
  | boolean
  | number
  | string
  | readonly JsonValueV1[]
  | { readonly [key: string]: JsonValueV1 };

export interface PatchRepairV1 {
  readonly id: string;
  readonly params: Readonly<Record<string, JsonValueV1>>;
}

export interface PatchDiagnosticFieldsV1 {
  readonly message: string;
  readonly node?: string;
  readonly file?: string;
  readonly line?: number;
  readonly col?: number;
  readonly expected?: string;
  readonly actual?: string;
  readonly tsCode?: number;
  readonly params?: Readonly<Record<string, JsonValueV1>>;
}

export type PatchMalformedReasonV1 =
  | "request-shape"
  | "unpaired-surrogate"
  | "control-character"
  | "envelope-marker"
  | "line-ending"
  | "section-shape"
  | "hunk-shape"
  | "operation-precondition"
  | "cursor-shape";

export type PatchUnsupportedSourceReasonV1 =
  | "invalid-path"
  | "path-escape"
  | "missing-source"
  | "deleted-in-draft"
  | "existing-source"
  | "unsupported-source-kind"
  | "directory"
  | "symlink"
  | "reserved-path";

export type PatchResourceAxisV1 =
  | "envelope-utf8-bytes"
  | "file-operations"
  | "update-hunks"
  | "path-utf8-bytes"
  | "changed-utf8-bytes"
  | "cursor-utf8-bytes"
  | "read-selections"
  | "read-line-count"
  | "search-query-utf8-bytes"
  | "source-result-utf8-bytes"
  | "mutation-result-utf8-bytes"
  | "preview-result-utf8-bytes";

export interface PatchDiagnosticDefinitionMapV1 {
  readonly KST_PATCH_REQUEST_INVALID: {
    readonly fault: "user";
    readonly repair: {
      readonly id: "fix-patch-request";
      readonly params: {
        readonly component: "source_list" | "source_read" | "source_search" | "apply_patch";
        readonly reason: PatchMalformedReasonV1;
        readonly field?: string;
        readonly index?: number;
      };
    };
  };
  readonly KST_SOURCE_PATH_CONFLICT: {
    readonly fault: "user";
    readonly repair: {
      readonly id: "choose-supported-source-path";
      readonly params: {
        readonly path: string;
        readonly reason: PatchUnsupportedSourceReasonV1;
      };
    };
  };
  readonly KST_PATCH_HUNK_MATCH_FAILED: {
    readonly fault: "user";
    readonly repair: {
      readonly id: "add-exact-patch-context";
      readonly params: {
        readonly path: string;
        readonly hunk: number;
        readonly mode: "ordered" | "original";
        readonly input: "accepted" | "draft";
        readonly matches: number;
        readonly startLines: readonly number[];
        readonly omittedStartLines: number;
      };
    };
  };
  readonly KST_PATCH_HUNKS_OVERLAP: {
    readonly fault: "user";
    readonly repair: {
      readonly id: "separate-overlapping-patch-hunks";
      readonly params: {
        readonly path: string;
        readonly mode: "original";
        readonly firstHunk: number;
        readonly secondHunk: number;
      };
    };
  };
  readonly KST_PATCH_REQUEST_TOO_LARGE: {
    readonly fault: "user";
    readonly repair: {
      readonly id: "reduce-patch-request";
      readonly params: {
        readonly axis: PatchResourceAxisV1;
        readonly limit: number;
        readonly actual: number;
      };
    };
  };
  readonly KST_SOURCE_READ_TOO_LARGE: {
    readonly fault: "user";
    readonly repair: {
      readonly id: "narrow-source-read";
      readonly params: {
        readonly limit: number;
        readonly estimated: number;
        readonly selections: number;
      };
    };
  };
  readonly KST_PATCH_BASIS_STALE: {
    readonly fault: "user";
    readonly repair: {
      readonly id: "refresh-patch-basis";
      readonly params: {
        readonly dimensions: readonly [
          "sessionId" | "walEpoch" | "seq" | "normalizedProjectId",
          ...("sessionId" | "walEpoch" | "seq" | "normalizedProjectId")[],
        ];
      };
    };
  };
  readonly KST_TOOL_INVOCATION_ID_REUSED: {
    readonly fault: "system";
    readonly repair: {
      readonly id: "reconcile-invocation-identity-conflict";
      readonly params: {
        readonly reason: "request-fingerprint-mismatch";
      };
    };
  };
  readonly KST_TOOL_INVOCATION_CONTEXT_INVALID: {
    readonly fault: "system";
    readonly repair: {
      readonly id: "restore-tool-invocation-context";
      readonly params: {
        readonly reason: "missing" | "malformed" | "tampered" | "duplicate";
        readonly transport: "mcp" | "program-direct";
      };
    };
  };
  readonly KST_AGENT_MUTATION_IN_PROGRESS: {
    readonly fault: "user";
    readonly repair: {
      readonly id: "wait-for-held-agent-mutation";
      readonly params: {
        readonly state: "accepting";
      };
    };
  };
  readonly KST_TOOL_INVOCATION_OUTCOME_UNKNOWN: {
    readonly fault: "system";
    readonly repair: {
      readonly id: "reconcile-tool-invocation";
      readonly params: {
        readonly reason: "outcome-unknown" | "record-invalid" | "basis-blob-unavailable";
      };
    };
  };
  readonly KST_ACCEPTED_SOURCE_CONTEXT_OMITTED: {
    readonly fault: "user";
    readonly repair: {
      readonly id: "read-accepted-source";
      readonly params: import("./authoring-results-v2.js").AuthoringSourceReadRepairParamsV2;
    };
  };
}

export type PatchDiagnosticCodeV1 = keyof PatchDiagnosticDefinitionMapV1;

export type PatchOwnedDiagnosticV1 = {
  readonly [Code in PatchDiagnosticCodeV1]: {
    readonly code: Code;
    readonly fault: PatchDiagnosticDefinitionMapV1[Code]["fault"];
    readonly repair: PatchDiagnosticDefinitionMapV1[Code]["repair"];
  } & PatchDiagnosticFieldsV1;
}[PatchDiagnosticCodeV1];

type GeneratedDiagnosticRegistryV1 = RegistryContract;
type ProjectServicePatchDiagnosticCodeV1 =
  | "KST_PUBLICATION_HELD"
  | "KST_BROWSER_PORT_UNAVAILABLE"
  | "KST_BROWSER_ENDPOINT_HOST_FAILED"
  | "KST_PROMOTION_HELD"
  | "KST_PROMOTION_STATE_FAILED"
  | "KST_SOURCE_INSTALL_HELD"
  | "KST_SOURCE_INSTALL_CONTRACT_FAILED"
  | "KST_AGENT_REQUEST_RECONCILING";
type SharedGateDiagnosticCodeV1 = Exclude<
  keyof GeneratedDiagnosticRegistryV1,
  PatchDiagnosticCodeV1 | ProjectServicePatchDiagnosticCodeV1
>;

type SharedGateDiagnosticV1 = {
  readonly [Code in SharedGateDiagnosticCodeV1]: PatchDiagnosticFieldsV1 & {
    readonly code: Code;
    readonly fault: GeneratedDiagnosticRegistryV1[Code]["fault"];
  } & (GeneratedDiagnosticRegistryV1[Code]["repairId"] extends string
      ? {
          readonly repair: {
            readonly id: GeneratedDiagnosticRegistryV1[Code]["repairId"];
            readonly params: Readonly<Record<string, JsonValueV1>>;
          };
        }
      : { readonly repair?: never });
}[SharedGateDiagnosticCodeV1];

type PromotionHeldReasonV1 =
  | "stale-accepted-head"
  | "accepted-head-conflict"
  | "nonterminal-promotion"
  | "publication-mismatch"
  | "lifecycle-mismatch"
  | "browser-reopen-refused"
  | "browser-reopen-mismatch"
  | "retention-limit"
  | "cursor-invalid"
  | "gateway-release-mismatch"
  | "worker-quiescing";
type SourceInstallationUserReasonV1 =
  | "adapter-unavailable"
  | "unsupported-operation"
  | "basis-stale"
  | "external-writer-observed"
  | "continuity-lost"
  | "partial"
  | "indeterminate"
  | "post-install-not-acknowledged"
  | "new-plan-required";

type ExactPatchDiagnosticV1<
  Code extends string,
  Fault extends "user" | "system",
  RepairId extends string,
  Params extends object,
> = PatchDiagnosticFieldsV1 & {
  readonly code: Code;
  readonly fault: Fault;
  readonly repair: { readonly id: RepairId; readonly params: Params };
};

export type ProjectServicePatchDiagnosticV1 =
  | ExactPatchDiagnosticV1<
      "KST_PUBLICATION_HELD",
      "system",
      "retain-prior-project-application",
      {
        readonly reason: "accepted-frozen-input-invalid" | "crossing-mismatch";
      }
    >
  | ExactPatchDiagnosticV1<
      "KST_BROWSER_PORT_UNAVAILABLE",
      "user",
      "resolve-project-browser-endpoint",
      {
        readonly host: "127.0.0.1";
      } & (
        | {
            readonly reason: "address-in-use";
            readonly port: { readonly kind: "requested"; readonly value: number };
          }
        | {
            readonly reason: "invalid-port";
            readonly port: {
              readonly kind: "invalid";
              readonly classification:
                | "non-finite"
                | "non-integer"
                | "zero"
                | "below-range"
                | "above-range";
            };
          }
      )
    >
  | ExactPatchDiagnosticV1<
      "KST_BROWSER_ENDPOINT_HOST_FAILED",
      "system",
      "report-system-fault",
      {
        readonly component: "project-endpoint";
        readonly reason: "bind-failed" | "cleanup-failed";
      }
    >
  | ExactPatchDiagnosticV1<
      "KST_PROMOTION_HELD",
      "system",
      "retain-prior-project-application",
      {
        readonly reason: PromotionHeldReasonV1;
        readonly evidence: string;
      }
    >
  | ExactPatchDiagnosticV1<
      "KST_PROMOTION_STATE_FAILED",
      "system",
      "report-system-fault",
      {
        readonly component: "project-delivery";
      }
    >
  | ExactPatchDiagnosticV1<
      "KST_PROMOTION_STATE_FAILED",
      "system",
      "report-system-fault",
      {
        readonly component: "project-promotion";
        readonly reason:
          | "state-corrupt"
          | "state-write-failed"
          | "publication-authority-failed"
          | "lifecycle-authority-failed"
          | "browser-reopen-failed";
        readonly evidence: string;
      }
    >
  | ExactPatchDiagnosticV1<
      "KST_SOURCE_INSTALL_HELD",
      "user",
      "apply-source-plan-manually",
      {
        readonly component: "project-source-installation";
        readonly path: string;
        readonly reason: SourceInstallationUserReasonV1;
      }
    >
  | ExactPatchDiagnosticV1<
      "KST_SOURCE_INSTALL_CONTRACT_FAILED",
      "system",
      "report-system-fault",
      {
        readonly component: "project-source-installation";
        readonly path: string;
        readonly reason: "plan-invalid" | "invalid-installer-result" | "observation-failed";
      }
    >
  | ExactPatchDiagnosticV1<
      "KST_AGENT_REQUEST_RECONCILING",
      "system",
      "retry-exact-agent-request",
      {
        readonly requestKey: string;
        readonly reason:
          | "conflict"
          | "reconciling"
          | "stale-pre-apply-head"
          | "acceptance-receipt-conflict"
          | "acceptance-receipt-missing";
      }
    >
  /** Revision 3 only: the attaching client supplied no trusted conversation key. */
  | ExactPatchDiagnosticV1<
      "KST_CONVERSATION_KEY_MISSING",
      "user",
      "supply-attachment-key",
      {
        readonly client: "pi" | "stdio-proxy" | "other";
      }
    >;

export type PatchDiagnosticV1 =
  | PatchOwnedDiagnosticV1
  | ProjectServicePatchDiagnosticV1
  | SharedGateDiagnosticV1;

export interface PatchDiagnosticSetV1 {
  readonly items: readonly PatchDiagnosticV1[];
  readonly omittedCount: number;
}

export interface NonEmptyPatchDiagnosticSetV1 {
  readonly items: readonly [PatchDiagnosticV1, ...PatchDiagnosticV1[]];
  readonly omittedCount: number;
}

export const PATCH_DIAGNOSTIC_CONTRACTS_V1 = Object.freeze({
  KST_PATCH_REQUEST_INVALID: Object.freeze({ fault: "user", repairId: "fix-patch-request" }),
  KST_SOURCE_PATH_CONFLICT: Object.freeze({
    fault: "user",
    repairId: "choose-supported-source-path",
  }),
  KST_PATCH_HUNK_MATCH_FAILED: Object.freeze({
    fault: "user",
    repairId: "add-exact-patch-context",
  }),
  KST_PATCH_HUNKS_OVERLAP: Object.freeze({
    fault: "user",
    repairId: "separate-overlapping-patch-hunks",
  }),
  KST_PATCH_REQUEST_TOO_LARGE: Object.freeze({ fault: "user", repairId: "reduce-patch-request" }),
  KST_SOURCE_READ_TOO_LARGE: Object.freeze({ fault: "user", repairId: "narrow-source-read" }),
  KST_PATCH_BASIS_STALE: Object.freeze({ fault: "user", repairId: "refresh-patch-basis" }),
  KST_TOOL_INVOCATION_ID_REUSED: Object.freeze({
    fault: "system",
    repairId: "reconcile-invocation-identity-conflict",
  }),
  KST_TOOL_INVOCATION_CONTEXT_INVALID: Object.freeze({
    fault: "system",
    repairId: "restore-tool-invocation-context",
  }),
  KST_AGENT_MUTATION_IN_PROGRESS: Object.freeze({
    fault: "user",
    repairId: "wait-for-held-agent-mutation",
  }),
  KST_TOOL_INVOCATION_OUTCOME_UNKNOWN: Object.freeze({
    fault: "system",
    repairId: "reconcile-tool-invocation",
  }),
  KST_ACCEPTED_SOURCE_CONTEXT_OMITTED: Object.freeze({
    fault: "user",
    repairId: "read-accepted-source",
  }),
} as const satisfies {
  readonly [Code in PatchDiagnosticCodeV1]: {
    readonly fault: PatchDiagnosticDefinitionMapV1[Code]["fault"];
    readonly repairId: PatchDiagnosticDefinitionMapV1[Code]["repair"]["id"];
  };
});

export const PATCH_DIAGNOSTIC_CODES_V1 = Object.freeze(
  Object.keys(PATCH_DIAGNOSTIC_CONTRACTS_V1).sort() as PatchDiagnosticCodeV1[],
);

export interface ListSourceRequestV1 {
  readonly pathPrefix?: string;
  /** Only paths holding this text, folded for case and diacritics, best first (`matchingSourceFilesV1`). */
  readonly match?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

/** Lower case without diacritics, so `bra` finds `src/styles/Brand.css` and `e` finds `é`. */
function foldSourcePathText(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * The `files` whose path holds `match` as source_list's `match` folds both, best first: a file
 * name equal to it with or without its extension, then one starting with it, then the rest, each
 * in the order given. Ranked
 * before the limit, so a short query still lists the file it names.
 */
export function matchingSourceFilesV1<T extends { readonly path: string }>(
  files: readonly T[],
  match: string | undefined,
): T[] {
  const text = foldSourcePathText(match ?? "");
  // No text ranks nothing: an empty stem (a dot-file's) would come first.
  if (text === "") return [...files];
  const ranked = files.flatMap((file) => {
    const path = foldSourcePathText(file.path);
    if (!path.includes(text)) return [];
    const name = path.slice(path.lastIndexOf("/") + 1);
    const stem = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
    return [{ file, rank: name === text || stem === text ? 0 : name.startsWith(text) ? 1 : 2 }];
  });
  // Array sort is stable.
  return ranked.sort((left, right) => left.rank - right.rank).map(({ file }) => file);
}

export interface ReadSourceSelectionV1 {
  readonly path: string;
  readonly startLine?: number;
  readonly lineCount?: number;
}

export interface ReadSourceRequestV1 {
  readonly selections: readonly ReadSourceSelectionV1[];
  readonly cursor?: string;
}

export interface SearchSourceRequestV1 {
  readonly query: string;
  readonly pathPrefix?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

export interface ApplyPatchRequestV1 {
  readonly patch: string;
}

export interface ListSourceRowV1 {
  readonly path: string;
  readonly utf8Bytes: number;
  readonly logicalLines: number;
  readonly contentHash: PatchSourceContentHashV1;
}

export type SourceObservationRefusedV1 = {
  readonly protocolRevision: 2;
  readonly outcome: "refused" | "stale";
  readonly acceptedHead?: PatchHeadRefV1;
  readonly diagnostics: NonEmptyPatchDiagnosticSetV1;
};

export type ListSourceResultV1 =
  | {
      readonly protocolRevision: 2;
      readonly outcome: "listed";
      readonly acceptedHead: PatchHeadRefV1;
      readonly files: readonly ListSourceRowV1[];
      readonly diagnostics: PatchDiagnosticSetV1;
      readonly nextCursor: string | null;
    }
  | SourceObservationRefusedV1;

export interface ReadSourceRowV1 {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly endOfFile: boolean;
  readonly text: string;
  readonly contentHash: PatchSourceContentHashV1;
}

export type ReadSourceResultV1 =
  | {
      readonly protocolRevision: 2;
      readonly outcome: "read";
      readonly acceptedHead: PatchHeadRefV1;
      readonly rows: readonly ReadSourceRowV1[];
      readonly diagnostics: PatchDiagnosticSetV1;
      readonly nextCursor: string | null;
    }
  | SourceObservationRefusedV1;

export interface SearchSourcePreviewV1 {
  readonly text: string;
  readonly startColumn: number;
  readonly endColumn: number;
  readonly completeLine: boolean;
}

export interface SearchSourceMatchV1 {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly endColumn: number;
  readonly contentHash: PatchSourceContentHashV1;
  readonly preview: SearchSourcePreviewV1;
}

export type SearchSourceResultV1 =
  | {
      readonly protocolRevision: 2;
      readonly outcome: "searched";
      readonly acceptedHead: PatchHeadRefV1;
      readonly matches: readonly SearchSourceMatchV1[];
      readonly stoppedBy: "none" | "match-limit" | "result-byte-limit";
      readonly diagnostics: PatchDiagnosticSetV1;
      readonly nextCursor: string | null;
    }
  | SourceObservationRefusedV1;

export interface PatchChangedPathsV1 {
  readonly created: readonly string[];
  readonly updated: readonly string[];
  readonly deleted: readonly string[];
}

export type PatchSourceSynchronizationV1 =
  import("./authoring-results-v2.js").AuthoringSourceSynchronizationV2;
export type PatchApplicationV1 = import("./authoring-results-v2.js").AuthoringApplicationV2;
export type PatchServedPromotionV1 = import("./authoring-results-v2.js").AuthoringServedPromotionV2;

/** Exact canonical reason IDs from the final Admission Assessment. */
export type PatchConfirmationReasonV1 = string;

export type ApplyPatchResultV1 = import("./authoring-results-v2.js").AuthoringMutationResultV2;

export interface PatchRequestMapV1 {
  readonly source_list: ListSourceRequestV1;
  readonly source_read: ReadSourceRequestV1;
  readonly source_search: SearchSourceRequestV1;
  readonly apply_patch: ApplyPatchRequestV1;
}

export interface PatchResultMapV1 {
  readonly source_list: ListSourceResultV1;
  readonly source_read: ReadSourceResultV1;
  readonly source_search: SearchSourceResultV1;
  readonly apply_patch: ApplyPatchResultV1;
}

export const PATCH_RESULT_DISCRIMINANTS_V1 = Object.freeze({
  source_list: Object.freeze(["listed", "stale", "refused"] as const),
  source_read: Object.freeze(["read", "stale", "refused"] as const),
  source_search: Object.freeze(["searched", "stale", "refused"] as const),
  apply_patch: Object.freeze([
    "accepted",
    "unchanged",
    "confirmation-required",
    "refused",
    "stale",
    "reconciling",
  ] as const),
  sourceSynchronization: Object.freeze([
    "pending",
    "synchronized",
    "not-applicable",
    "held",
  ] as const),
  application: Object.freeze(["active", "inactive", "unavailable", "held", "none"] as const),
  servedPromotion: Object.freeze(["served", "pending", "unavailable", "held", "none"] as const),
} as const);

export const PATCH_REQUEST_SCHEMAS_V1: Readonly<Record<PatchToolNameV1, object>> = Object.freeze({
  apply_patch: Object.freeze({
    type: "object",
    properties: Object.freeze({
      patch: Object.freeze({ type: "string", maxLength: PATCH_LIMITS_V1.envelopeUtf8Bytes }),
      metadata: REVISION_METADATA_INPUT_SCHEMA_V1,
    }),
    required: Object.freeze(["patch"]),
    additionalProperties: false,
  }),
  source_list: Object.freeze({
    type: "object",
    properties: Object.freeze({
      pathPrefix: Object.freeze({ type: "string" }),
      match: Object.freeze({ type: "string", maxLength: PATCH_LIMITS_V1.pathUtf8Bytes }),
      limit: Object.freeze({
        type: "integer",
        minimum: 1,
        maximum: PATCH_LIMITS_V1.listMaximumLimit,
        default: PATCH_LIMITS_V1.listDefaultLimit,
      }),
      cursor: Object.freeze({ type: "string", maxLength: PATCH_LIMITS_V1.cursorUtf8Bytes }),
    }),
    required: Object.freeze([]),
    additionalProperties: false,
  }),
  source_read: Object.freeze({
    type: "object",
    properties: Object.freeze({
      selections: Object.freeze({
        type: "array",
        minItems: 1,
        maxItems: PATCH_LIMITS_V1.readSelections,
        items: Object.freeze({
          type: "object",
          properties: Object.freeze({
            path: Object.freeze({ type: "string" }),
            startLine: Object.freeze({ type: "integer", minimum: 1, default: 1 }),
            lineCount: Object.freeze({
              type: "integer",
              minimum: 1,
              maximum: PATCH_LIMITS_V1.readMaximumLineCount,
              default: PATCH_LIMITS_V1.readDefaultLineCount,
            }),
          }),
          required: Object.freeze(["path"]),
          additionalProperties: false,
        }),
      }),
      cursor: Object.freeze({ type: "string", maxLength: PATCH_LIMITS_V1.cursorUtf8Bytes }),
    }),
    required: Object.freeze(["selections"]),
    additionalProperties: false,
  }),
  source_search: Object.freeze({
    type: "object",
    properties: Object.freeze({
      query: Object.freeze({
        type: "string",
        minLength: 1,
        maxLength: PATCH_LIMITS_V1.searchQueryUtf8Bytes,
      }),
      pathPrefix: Object.freeze({ type: "string" }),
      limit: Object.freeze({
        type: "integer",
        minimum: 1,
        maximum: PATCH_LIMITS_V1.searchMaximumLimit,
        default: PATCH_LIMITS_V1.searchDefaultLimit,
      }),
      cursor: Object.freeze({ type: "string", maxLength: PATCH_LIMITS_V1.cursorUtf8Bytes }),
    }),
    required: Object.freeze(["query"]),
    additionalProperties: false,
  }),
});

/**
 * The advertised `apply_patch` spec. The three source observation tools are advertised
 * by the revision-3 surface (`SOURCE_OBSERVATION_TOOL_SPECS_V3`), not here.
 */
export const PATCH_TOOL_SPEC_V1: AdvertisedToolSpecV1 = Object.freeze({
  name: "apply_patch",
  description: toolDescription("apply_patch"),
  inputSchema: PATCH_REQUEST_SCHEMAS_V1.apply_patch,
  outputSchema: AUTHORING_MUTATION_RESULT_SCHEMA_V2,
  privateBridgeMetadata: Object.freeze({ [TOOL_INPUT_LARK_META_KEY]: PATCH_INPUT_LARK }),
});

export const PATCH_MCP_RESULT_ENCODING_V1 = Object.freeze({
  contentBlocks: 1,
  contentType: "text",
  textEncoding: "canonical-json",
  measuredStructure: '{"content":[{"type":"text","text":<canonical-json>}]}' as const,
  excludes: Object.freeze(["json-rpc-id", "json-rpc-envelope", "project-socket-frame"] as const),
});
