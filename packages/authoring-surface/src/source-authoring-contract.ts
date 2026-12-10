/** Static source-format registration. */
import type { RevisionMetadataInputV1 } from "@karst/authoring/project-history-metadata";
import type {
  PatchAcceptedSourceFileV1,
  PatchPreflightFailureV1,
  PreparePatchSourceChangeResultV1,
} from "./patch-envelope-v1.js";
import type { ReplacementOutcomeV1, SourceEditMatchContextV1 } from "./source-edit-v1.js";

export { REVISION_METADATA_INPUT_SCHEMA_V1 } from "./revision-metadata-input-schema.js";

export const SOURCE_AUTHORING_LIFECYCLE_V2 = Object.freeze({
  kind: "source-authoring" as const,
  revision: 2 as const,
});

export type SourceAuthoringLifecycleV2 = typeof SOURCE_AUTHORING_LIFECYCLE_V2;

export type ParsedSourceMutationV1 =
  | { readonly ok: false; readonly failure: PatchPreflightFailureV1 }
  | {
      readonly ok: true;
      readonly paths: readonly [string, ...string[]];
      /** `context`: what a source edit's failed count may read beyond `source` (`SourceEditMatchContextV1`). */
      prepare(
        source: readonly PatchAcceptedSourceFileV1[],
        context?: SourceEditMatchContextV1,
      ): Promise<
        | Extract<PreparePatchSourceChangeResultV1, { readonly ok: false }>
        | {
            readonly ok: true;
            readonly value: Extract<
              PreparePatchSourceChangeResultV1,
              { readonly ok: true }
            >["value"] & {
              readonly replacements?: readonly ReplacementOutcomeV1[];
            };
          }
      >;
    };

/** Format functions own request syntax; the shared host owns every mutation phase. */
export interface SourceMutationAdapterV1 {
  readonly id: string;
  /** The owned request; its revision `metadata`, when present, is parsed. */
  ownRequest(
    value: unknown,
  ): Readonly<Record<string, unknown> & { readonly metadata?: RevisionMetadataInputV1 }>;
  encodeRequest(request: Readonly<Record<string, unknown>>): Uint8Array;
  parseRequest(request: Readonly<Record<string, unknown>>): ParsedSourceMutationV1;
  /**
   * The request with every source path it names mapped through `rebase` and all else kept, for
   * an unnamed ephemeral create, or the grammar's coded failure when the
   * moved request exceeds one of its limits. Only for a request `parseRequest` accepts.
   */
  rebasePaths?(
    request: Readonly<Record<string, unknown>>,
    rebase: (path: string) => string,
  ): SourceMutationRebaseV1;
}

export type SourceMutationRebaseV1 =
  | { readonly ok: true; readonly request: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly failure: PatchPreflightFailureV1 };

export interface SourceMutationRegistrationV1 {
  readonly toolName: string;
  readonly lifecycle: SourceAuthoringLifecycleV2;
  readonly adapter: SourceMutationAdapterV1;
}

function exact(value: unknown, keys: readonly string[], at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const own = Reflect.ownKeys(value);
  if (
    own.length !== keys.length ||
    own.some((key) => typeof key !== "string" || !keys.includes(key)) ||
    keys.some((key) => !Object.hasOwn(value, key))
  ) {
    throw new TypeError(`${at} has missing or extra fields`);
  }
  return value as Record<string, unknown>;
}

function identity(value: unknown, at: string): string {
  if (typeof value !== "string" || !/^[a-z][a-z0-9_./-]{0,127}$/.test(value)) {
    throw new TypeError(`${at} is invalid`);
  }
  return value;
}

/** Own one registered source-authoring lifecycle; revision 2 is the only one. */
export function ownSourceAuthoringLifecycleV2(value: unknown): SourceAuthoringLifecycleV2 {
  const row = exact(value, ["kind", "revision"], "source authoring lifecycle");
  if (row.kind !== "source-authoring" || row.revision !== 2) {
    throw new TypeError("unsupported source authoring lifecycle");
  }
  return SOURCE_AUTHORING_LIFECYCLE_V2;
}

export function ownSourceMutationRegistrationV1(value: unknown): SourceMutationRegistrationV1 {
  const row = exact(value, ["toolName", "lifecycle", "adapter"], "source mutation registration");
  const rebases =
    row.adapter !== null &&
    typeof row.adapter === "object" &&
    Object.hasOwn(row.adapter, "rebasePaths");
  const adapter = exact(
    row.adapter,
    ["id", "ownRequest", "encodeRequest", "parseRequest", ...(rebases ? ["rebasePaths"] : [])],
    "source format adapter",
  );
  for (const field of [
    "ownRequest",
    "encodeRequest",
    "parseRequest",
    ...(rebases ? (["rebasePaths"] as const) : []),
  ] as const) {
    if (typeof adapter[field] !== "function")
      throw new TypeError(`source format adapter.${field} is invalid`);
  }
  return Object.freeze({
    toolName: identity(row.toolName, "source mutation tool"),
    lifecycle: ownSourceAuthoringLifecycleV2(row.lifecycle),
    adapter: Object.freeze({
      id: identity(adapter.id, "source format adapter"),
      ownRequest: adapter.ownRequest as SourceMutationAdapterV1["ownRequest"],
      encodeRequest: adapter.encodeRequest as SourceMutationAdapterV1["encodeRequest"],
      parseRequest: adapter.parseRequest as SourceMutationAdapterV1["parseRequest"],
      ...(rebases
        ? {
            rebasePaths: adapter.rebasePaths as NonNullable<SourceMutationAdapterV1["rebasePaths"]>,
          }
        : {}),
    }),
  });
}
