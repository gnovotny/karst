/** The two commissioned source grammars; no host or recovery behavior lives here. */
import {
  AUTHORING_MATCH_INPUTS_V2,
  type AuthoringMatchInputSpelling,
} from "./authoring-results-v2.js";
import { AUTHORING_MATCH_INPUTS_V3 } from "./authoring-results-v3.js";
import {
  hasUnpairedSurrogate,
  parsePatchEnvelopeV1,
  prepareParsedPatchSourceChangeV1,
  rebasePatchEnvelopePathsV1,
} from "./patch-envelope-v1.js";
import { parseSourceEditRequestV1, prepareParsedSourceEditChangeV1 } from "./source-edit-v1.js";
import {
  SOURCE_AUTHORING_LIFECYCLE_V2,
  type SourceMutationAdapterV1,
  type SourceMutationRegistrationV1,
} from "./source-authoring-contract.js";
import { parseRevisionMetadataInputV1 } from "@karst/authoring/project-history-metadata";

const UTF8 = new TextEncoder();

function encodeOwnedPatch(patch: string): Uint8Array {
  if (!hasUnpairedSurrogate(patch)) return UTF8.encode(patch);
  // 0xff cannot occur in scalar UTF-8. It domain-separates invalid UTF-16
  // spellings without changing any valid Patch fingerprint bytes.
  const escaped = UTF8.encode(JSON.stringify(patch));
  const encoded = new Uint8Array(escaped.length + 1);
  encoded[0] = 0xff;
  encoded.set(escaped, 1);
  return encoded;
}

function outer(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("source request must be an object");
  const keys = Reflect.ownKeys(value);
  if (
    keys.some((key) => typeof key !== "string" || ![...required, ...optional].includes(key)) ||
    required.some((key) => !Object.hasOwn(value, key))
  )
    throw new TypeError("source request has missing or extra fields");
  return value as Record<string, unknown>;
}

/** Preserve invalid grammar, including unpaired surrogates, as exact JSON. */
function ownJson(value: unknown, seen = new Set<object>()): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value === undefined || typeof value !== "object" || seen.has(value))
    throw new TypeError("source request must be finite acyclic JSON");
  seen.add(value);
  let result: unknown;
  if (Array.isArray(value)) {
    const keys = Reflect.ownKeys(value);
    if (
      keys.length !== value.length + 1 ||
      keys.some(
        (key) =>
          key !== "length" &&
          (typeof key !== "string" ||
            !/^(0|[1-9][0-9]*)$/.test(key) ||
            Number(key) >= value.length),
      )
    ) {
      throw new TypeError("source request arrays must be dense JSON");
    }
    result = Object.freeze(value.map((item: unknown) => ownJson(item, seen)));
  } else {
    result = ownJsonRecord(value, seen);
  }
  seen.delete(value);
  return result;
}

function ownJsonRecord(value: object, seen: Set<object>): Readonly<Record<string, unknown>> {
  const names: string[] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw new TypeError("source request object keys must be strings");
    names.push(key);
  }
  const record: Record<string, unknown> = {};
  for (const key of names.sort()) {
    Object.defineProperty(record, key, {
      value: ownJson(Reflect.get(value, key), seen),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return Object.freeze(record);
}

function ownSourceEditRequest(value: unknown): Readonly<Record<string, unknown>> {
  const row = outer(value, ["files"], ["mode", "metadata"]);
  const seen = new Set<object>([row]);
  const owned = ownJsonRecord(row, seen);
  seen.delete(row);
  return owned.metadata === undefined
    ? owned
    : Object.freeze({ ...owned, metadata: parseRevisionMetadataInputV1(owned.metadata) });
}

/**
 * One `parseRequest` body per grammar, parameterised by the match-input
 * spelling, and nothing else.
 *
 * The two spellings differ on purpose: a revision-3 zero-match refusal must say
 * `working-draft` or `patch-scratch`, because its own result owner rejects the
 * revision-2 words, and passing the wrong one makes every revision-3 zero-match
 * refusal fail to settle. Everything around that constant — the argument guard,
 * the parser call and the `paths` projection — must stay identical across the
 * two registrations, so each grammar has exactly one copy of it here.
 */
function patchParseRequestV1(
  matchInputs: AuthoringMatchInputSpelling,
): SourceMutationAdapterV1["parseRequest"] {
  return (request: Readonly<Record<string, unknown>>) => {
    if (typeof request.patch !== "string") {
      throw new TypeError("apply_patch.patch must be Unicode scalar text");
    }
    const parsed = parsePatchEnvelopeV1(request.patch);
    return parsed.ok
      ? Object.freeze({
          ok: true as const,
          paths: parsed.value.paths,
          prepare: (source: Parameters<typeof prepareParsedPatchSourceChangeV1>[1]) =>
            prepareParsedPatchSourceChangeV1(parsed.value, source, matchInputs),
        })
      : parsed;
  };
}

function sourceEditParseRequestV1(
  matchInputs: AuthoringMatchInputSpelling,
): SourceMutationAdapterV1["parseRequest"] {
  return (request: Readonly<Record<string, unknown>>) => {
    const { metadata: _metadata, ...grammar } = request;
    const parsed = parseSourceEditRequestV1(grammar);
    return parsed.ok
      ? Object.freeze({
          ok: true as const,
          paths: parsed.value.paths,
          prepare: (
            source: Parameters<typeof prepareParsedSourceEditChangeV1>[1],
            context?: Parameters<typeof prepareParsedSourceEditChangeV1>[3],
          ) => prepareParsedSourceEditChangeV1(parsed.value, source, matchInputs, context),
        })
      : parsed;
  };
}

function patchAdapter(
  id: string,
  matchInputs: AuthoringMatchInputSpelling,
): SourceMutationAdapterV1 {
  return Object.freeze({
    id,
    ownRequest(value: unknown) {
      const row = outer(value, ["patch"], ["metadata"]);
      if (typeof row.patch !== "string") {
        throw new TypeError("apply_patch.patch must be Unicode scalar text");
      }
      return Object.freeze({
        patch: row.patch,
        ...(row.metadata === undefined
          ? {}
          : { metadata: parseRevisionMetadataInputV1(row.metadata) }),
      });
    },
    encodeRequest(request: Readonly<Record<string, unknown>>) {
      if (typeof request.patch !== "string") {
        throw new TypeError("apply_patch.patch must be Unicode scalar text");
      }
      const patchBytes = encodeOwnedPatch(request.patch);
      return request.metadata === undefined
        ? patchBytes
        : UTF8.encode(
            JSON.stringify({
              patch: request.patch,
              metadata: parseRevisionMetadataInputV1(request.metadata),
            }),
          );
    },
    parseRequest: patchParseRequestV1(matchInputs),
    rebasePaths(request: Readonly<Record<string, unknown>>, rebase: (path: string) => string) {
      return Object.freeze({
        ok: true as const,
        request: Object.freeze({
          ...request,
          patch: rebasePatchEnvelopePathsV1(request.patch as string, rebase),
        }),
      });
    },
  });
}

function sourceEditAdapter(
  id: string,
  matchInputs: AuthoringMatchInputSpelling,
): SourceMutationAdapterV1 {
  return Object.freeze({
    id,
    ownRequest(value: unknown) {
      return ownSourceEditRequest(value);
    },
    encodeRequest(request: Readonly<Record<string, unknown>>) {
      return UTF8.encode(JSON.stringify(ownJson(request)));
    },
    parseRequest: sourceEditParseRequestV1(matchInputs),
    rebasePaths(request: Readonly<Record<string, unknown>>, rebase: (path: string) => string) {
      const files = (request.files as readonly Readonly<Record<string, unknown>>[]).map((file) =>
        Object.freeze({ ...file, path: rebase(file.path as string) }),
      );
      return Object.freeze({
        ok: true as const,
        request: Object.freeze({ ...request, files: Object.freeze(files) }),
      });
    },
  });
}

export const PATCH_SOURCE_ADAPTER_V2: SourceMutationAdapterV1 = patchAdapter(
  "patch-envelope-v2",
  AUTHORING_MATCH_INPUTS_V2,
);

export const SOURCE_EDIT_ADAPTER_V1: SourceMutationAdapterV1 = sourceEditAdapter(
  "source-edit-v1",
  AUTHORING_MATCH_INPUTS_V2,
);

/** The working-draft spellings of the same two grammars. */
export const PATCH_SOURCE_ADAPTER_V3: SourceMutationAdapterV1 = patchAdapter(
  "patch-envelope-v3",
  AUTHORING_MATCH_INPUTS_V3,
);

export const SOURCE_EDIT_ADAPTER_V2: SourceMutationAdapterV1 = sourceEditAdapter(
  "source-edit-v2",
  AUTHORING_MATCH_INPUTS_V3,
);

export const PATCH_SOURCE_REGISTRATION_V2: SourceMutationRegistrationV1 = Object.freeze({
  toolName: "apply_patch",
  lifecycle: SOURCE_AUTHORING_LIFECYCLE_V2,
  adapter: PATCH_SOURCE_ADAPTER_V2,
});
export const SOURCE_EDIT_REGISTRATION_V1: SourceMutationRegistrationV1 = Object.freeze({
  toolName: "source_edit",
  lifecycle: SOURCE_AUTHORING_LIFECYCLE_V2,
  adapter: SOURCE_EDIT_ADAPTER_V1,
});
