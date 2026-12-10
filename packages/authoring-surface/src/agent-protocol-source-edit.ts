/** Model-facing literal-edit contract for the explicitly selected AI-5 experiment. */
import { toolDescription, fieldText } from "./prompt-fragment.js";
import type { AdvertisedToolSpecV1 } from "./final-authoring-surface.js";
import { AUTHORING_MUTATION_RESULT_SCHEMA_V2 } from "./authoring-results-v2.schemas.js";
import { REVISION_METADATA_INPUT_SCHEMA_V1 } from "./source-authoring-contract.js";

export const SOURCE_EDIT_PROTOCOL_ID = "source-edit" as const;
export const SOURCE_EDIT_TOOL_NAMES_V1 = Object.freeze(["source_edit"] as const);

const path = Object.freeze({ type: "string", minLength: 1, maxLength: 512 });
const source = Object.freeze({ type: "string", maxLength: 262_144 });
const replacement = Object.freeze({
  type: "object",
  properties: Object.freeze({
    oldText: Object.freeze({ ...source, minLength: 1 }),
    newText: source,
    replaceAll: Object.freeze({
      type: "boolean",
      description: fieldText("replace-all"),
    }),
    expectedMatches: Object.freeze({
      type: "integer",
      minimum: 1,
      maximum: Number.MAX_SAFE_INTEGER,
      description: fieldText("expected-matches"),
    }),
  }),
  required: Object.freeze(["oldText", "newText"]),
  additionalProperties: false,
});

export const SOURCE_EDIT_REQUEST_SCHEMA_V1 = Object.freeze({
  type: "object",
  properties: Object.freeze({
    mode: Object.freeze({
      type: "string",
      enum: Object.freeze(["ordered", "original"]),
      default: "ordered",
    }),
    metadata: REVISION_METADATA_INPUT_SCHEMA_V1,
    files: Object.freeze({
      type: "array",
      minItems: 1,
      maxItems: 64,
      items: Object.freeze({
        oneOf: Object.freeze([
          Object.freeze({
            type: "object",
            properties: Object.freeze({
              kind: Object.freeze({ const: "write", type: "string" }),
              path,
              source,
            }),
            required: Object.freeze(["kind", "path", "source"]),
            additionalProperties: false,
          }),
          Object.freeze({
            type: "object",
            properties: Object.freeze({
              kind: Object.freeze({ const: "replace", type: "string" }),
              path,
              replacements: Object.freeze({
                type: "array",
                minItems: 1,
                maxItems: 128,
                items: replacement,
              }),
            }),
            required: Object.freeze(["kind", "path", "replacements"]),
            additionalProperties: false,
          }),
          Object.freeze({
            type: "object",
            properties: Object.freeze({
              kind: Object.freeze({ const: "delete", type: "string" }),
              path,
            }),
            required: Object.freeze(["kind", "path"]),
            additionalProperties: false,
          }),
        ]),
      }),
    }),
  }),
  required: Object.freeze(["files"]),
  additionalProperties: false,
});

export const SOURCE_EDIT_REQUEST_ARMS_V1 = Object.freeze({
  source_edit: Object.freeze([SOURCE_EDIT_REQUEST_SCHEMA_V1]),
});

export const SOURCE_EDIT_TOOL_SPECS_V1: readonly AdvertisedToolSpecV1[] = Object.freeze([
  Object.freeze({
    name: "source_edit",
    description: toolDescription("source_edit"),
    inputSchema: SOURCE_EDIT_REQUEST_SCHEMA_V1,
    outputSchema: AUTHORING_MUTATION_RESULT_SCHEMA_V2,
  }),
]);
