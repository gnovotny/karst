import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type { JsonSchemaType } from "@modelcontextprotocol/sdk/validation/types.js";
import { describe, expect, it, vi } from "vitest";

import {
  COMPILED_SCHEMA_LIMIT,
  lazyJsonSchemaValidator,
} from "../src/lazy-json-schema-validator.js";

// The shared validators live for the process; a `$comment` makes each test's schemas its own.
function schemas(tag: string): Record<"object" | "array", JsonSchemaType> {
  return {
    object: {
      $comment: tag,
      type: "object",
      properties: { outcome: { type: "string" }, contact: { type: "string", format: "email" } },
      required: ["outcome"],
      additionalProperties: false,
    },
    array: { $comment: tag, type: "array", items: { type: "integer", minimum: 1 }, maxItems: 2 },
  };
}

const INPUTS: Record<"object" | "array", unknown[]> = {
  object: [
    { outcome: "listed" },
    { outcome: "listed", contact: "a@b.example" },
    { outcome: 1, contact: "not-an-email", extra: true },
    {},
  ],
  array: [[1, 2], [0, 1.5, 3], "no"],
};

/** A copy as an MCP client parses it from its own transport. */
const parsed = (schema: JsonSchemaType): JsonSchemaType => JSON.parse(JSON.stringify(schema));

function cold(schema: JsonSchemaType, input: unknown) {
  return new AjvJsonSchemaValidator().getValidator(schema)(input);
}

describe("lazyJsonSchemaValidator", () => {
  it("accepts and refuses a result as the compiled schema does", () => {
    const validate = lazyJsonSchemaValidator().getValidator({
      type: "object",
      properties: { outcome: { type: "string" } },
      required: ["outcome"],
    });
    expect(validate({ outcome: "listed" })).toMatchObject({ valid: true });
    expect(validate({ outcome: 1 })).toMatchObject({ valid: false });
    expect(validate({})).toMatchObject({ valid: false });
  });

  it("leaves a schema uncompiled until a result arrives, then refuses a bad schema", () => {
    const validate = lazyJsonSchemaValidator().getValidator({ type: "not-a-type" } as never);
    expect(() => validate({})).toThrow();
  });

  it.each([
    ["object", "array"],
    ["array", "object"],
  ] as const)(
    "gives a second conversation the fresh compile's verdicts without compiling (%s first)",
    (first, second) => {
      const tagged = schemas(`shared ${first}`);
      const expected = new Map(
        [first, second].map((kind) => [
          kind,
          INPUTS[kind].map((input) => cold(tagged[kind], input)),
        ]),
      );
      expect(expected.get("object")!.filter((result) => !result.valid)).toHaveLength(2);
      expect(expected.get("array")!.filter((result) => !result.valid)).toHaveLength(2);

      const compiles = vi.spyOn(AjvJsonSchemaValidator.prototype, "getValidator");
      try {
        const conversations = [lazyJsonSchemaValidator(), lazyJsonSchemaValidator()];
        const validators = conversations.map((conversation) => ({
          object: conversation.getValidator(parsed(tagged.object)),
          array: conversation.getValidator(parsed(tagged.array)),
        }));
        expect(compiles).not.toHaveBeenCalled();

        // Conversation one validates in this order, conversation two in the reverse, and their
        // calls interleave input by input.
        const orders = [
          [first, second],
          [second, first],
        ];
        for (let step = 0; step < 2; step += 1) {
          for (const [index, order] of orders.entries()) {
            const kind = order[step]!;
            for (const [at, input] of INPUTS[kind].entries()) {
              expect(validators[index]![kind](input)).toEqual(expected.get(kind)![at]);
            }
          }
        }
        expect(compiles).toHaveBeenCalledTimes(2);
      } finally {
        compiles.mockRestore();
      }
    },
  );

  it(`compiles again a schema pushed out by ${COMPILED_SCHEMA_LIMIT} newer ones, to the same verdicts`, () => {
    const { object } = schemas("evicted");
    const expected = INPUTS.object.map((input) => cold(object, input));
    lazyJsonSchemaValidator().getValidator(parsed(object))({});
    for (let index = 0; index < COMPILED_SCHEMA_LIMIT; index += 1) {
      lazyJsonSchemaValidator().getValidator({ $comment: `filler ${index}`, type: "string" })("");
    }

    const compiles = vi.spyOn(AjvJsonSchemaValidator.prototype, "getValidator");
    try {
      const validate = lazyJsonSchemaValidator().getValidator(parsed(object));
      expect(INPUTS.object.map((input) => validate(input))).toEqual(expected);
      expect(compiles).toHaveBeenCalledTimes(1);
    } finally {
      compiles.mockRestore();
    }
  });
});
