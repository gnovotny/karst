/** Shared metadata input schema without source-authoring runtime dependencies. */
export const REVISION_METADATA_INPUT_SCHEMA_V1 = Object.freeze({
  type: "object",
  properties: Object.freeze({
    title: Object.freeze({ type: ["string", "null"], maxLength: 1024 }),
    description: Object.freeze({ type: ["string", "null"], maxLength: 4096 }),
    milestoneId: Object.freeze({ type: ["string", "null"], maxLength: 128 }),
  }),
  additionalProperties: false,
});
