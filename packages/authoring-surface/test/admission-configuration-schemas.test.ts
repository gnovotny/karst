import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { describe, expect, test } from "vitest";
import { READ_HISTORY_RESULT_SCHEMA_V1 } from "../src/project-history-contract.schemas.js";
import { SOURCE_TARGET_RESULT_SCHEMAS_V1 } from "../src/source-target-results.schemas.js";

/** The first `admissionConfiguration` property schema nested anywhere in `schema`. */
function admissionConfigurationSchema(schema: unknown): unknown {
  if (schema === null || typeof schema !== "object") return undefined;
  const properties = (schema as { properties?: Record<string, unknown> }).properties;
  if (properties?.admissionConfiguration !== undefined) return properties.admissionConfiguration;
  for (const value of Object.values(schema)) {
    const found = admissionConfigurationSchema(value);
    if (found !== undefined) return found;
  }
  return undefined;
}

describe("closed admission configuration schemas", () => {
  const base = {
    defaultExecutor: { client: "esm", server: "esm" },
    interpreterProfile: "relaxed",
    ssr: false,
    candidateDiscoveryMode: "nf",
  };
  const validator = new AjvJsonSchemaValidator();
  test.each([
    ["source-target observation", Object.values(SOURCE_TARGET_RESULT_SCHEMAS_V1)],
    ["history", READ_HISTORY_RESULT_SCHEMA_V1],
  ] as const)("%s admits exactly a {directory,pages} routing value", (_, schema) => {
    const selected = admissionConfigurationSchema(schema);
    expect(selected).toBeDefined();
    const valid = (value: unknown) => validator.getValidator(selected as never)(value).valid;
    expect(valid(base)).toBe(true);
    expect(valid({ ...base, routing: { directory: "src/routes", pages: "files" } })).toBe(true);
    expect(valid({ ...base, routing: { directory: "src/routes", pages: "explicit" } })).toBe(true);
    expect(valid({ ...base, routing: { directory: "src/routes", pages: "auto" } })).toBe(false);
    expect(valid({ ...base, routing: { directory: "src/routes" } })).toBe(false);
    expect(valid({ ...base, routing: { directory: "src/routes", pages: "files", extra: 1 } })).toBe(
      false,
    );
  });

  test.each([
    ["source-target observation", Object.values(SOURCE_TARGET_RESULT_SCHEMAS_V1)],
    ["history", READ_HISTORY_RESULT_SCHEMA_V1],
  ] as const)("%s admits a database engine only as sqlite", (_, schema) => {
    const valid = (databaseEngine: unknown) =>
      validator.getValidator(admissionConfigurationSchema(schema) as never)({
        ...base,
        databaseEngine,
      }).valid;
    expect(valid("sqlite")).toBe(true);
    expect(valid("postgres")).toBe(false);
  });

  test.each([
    ["source-target observation", Object.values(SOURCE_TARGET_RESULT_SCHEMAS_V1)],
    ["history", READ_HISTORY_RESULT_SCHEMA_V1],
  ] as const)("%s admits exactly the admitted {client,server} executor pairs", (_, schema) => {
    const valid = (defaultExecutor: unknown) =>
      validator.getValidator(admissionConfigurationSchema(schema) as never)({
        ...base,
        defaultExecutor,
      }).valid;
    expect(valid({ client: "esm", server: "esm" })).toBe(true);
    expect(valid({ client: "interpreter", server: "interpreter" })).toBe(true);
    expect(valid({ client: "interpreter", server: "esm" })).toBe(true);
    expect(valid({ client: "esm", server: "interpreter" })).toBe(false);
    expect(valid("esm")).toBe(false);
    expect(valid({ client: "esm" })).toBe(false);
    expect(valid({ client: "esm", server: "esm", extra: 1 })).toBe(false);
  });

  test.each([
    ["source-target observation", Object.values(SOURCE_TARGET_RESULT_SCHEMAS_V1)],
    ["history", READ_HISTORY_RESULT_SCHEMA_V1],
  ] as const)("%s admits effectsAnalysis only as false", (_, schema) => {
    const valid = (value: Record<string, unknown>) =>
      validator.getValidator(admissionConfigurationSchema(schema) as never)({ ...base, ...value })
        .valid;
    expect(valid({})).toBe(true);
    expect(valid({ effectsAnalysis: false })).toBe(true);
    expect(valid({ effectsAnalysis: true })).toBe(false);
    expect(valid({ effectsAnalysis: "off" })).toBe(false);
    expect(valid({ commit: "autocommit" })).toBe(true);
    expect(valid({ commit: "transaction" })).toBe(false);
  });
});
