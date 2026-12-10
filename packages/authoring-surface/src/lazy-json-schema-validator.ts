import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type {
  JsonSchemaType,
  JsonSchemaValidator,
  jsonSchemaValidator,
} from "@modelcontextprotocol/sdk/validation/types.js";

/** The most distinct schemas kept compiled; the tool surface has about 30 output schemas. */
export const COMPILED_SCHEMA_LIMIT = 64;

/**
 * Compiled validators shared by every MCP client in the process, least recently used first. The
 * key is the schema's JSON text: each client parses its own copy of a schema from its transport.
 * A compiled AJV function sets its `.errors` at the end of each call and the SDK reads it in the
 * same synchronous call, so clients sharing one cannot see each other's errors.
 */
const compiled = new Map<string, JsonSchemaValidator<unknown>>();

function compiledValidator(schema: JsonSchemaType): JsonSchemaValidator<unknown> {
  const key = JSON.stringify(schema);
  let validate = compiled.get(key);
  if (validate === undefined) {
    // An AJV instance per schema: a schema's `$id` resolves only to itself, as a fresh compile
    // does, and dropping the entry frees everything the compile made.
    validate = new AjvJsonSchemaValidator().getValidator(schema);
    if (compiled.size >= COMPILED_SCHEMA_LIMIT) compiled.delete(compiled.keys().next().value!);
  } else {
    compiled.delete(key);
  }
  compiled.set(key, validate);
  return validate;
}

/**
 * Compiles a tool's output schema at the tool's first result, once per process. The MCP client
 * otherwise compiles every tool's schema on each `listTools`, including tools the session never
 * calls, and each conversation's client would compile it again.
 */
export function lazyJsonSchemaValidator(): jsonSchemaValidator {
  return {
    getValidator(schema: JsonSchemaType) {
      let validate: JsonSchemaValidator<unknown> | undefined;
      return (input: unknown) => (validate ??= compiledValidator(schema))(input) as never;
    },
  };
}
