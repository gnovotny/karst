import { describe, expect, test } from "vitest";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { modelToolParametersV1 } from "@karst/authoring-surface/final-authoring-surface";
import { sourceTargetToolSpecsV1 } from "@karst/authoring-surface/source-target-tools";
import {
  piToolArguments,
  withGroupNamedNotFound,
  anthropicToolInputStreaming,
} from "../src/project/pi-mcp-extension.js";

type Schema = Record<string, unknown>;

const accepts = (name: string, parameters: object, args: unknown): boolean => {
  try {
    validateToolArguments({ name, description: "", parameters } as never, {
      type: "toolCall",
      id: "",
      name,
      arguments: args as never,
    });
    return true;
  } catch {
    return false;
  }
};

/** A string the schema's common id patterns admit; other patterns yield a value validation drops. */
const textFor = (node: Schema): string => {
  const pattern = typeof node.pattern === "string" ? node.pattern : undefined;
  if (pattern !== undefined) {
    return pattern
      .replace(/^\^|\$$/gu, "")
      .replace(/\[a-z\]\[a-z0-9\]\*\(\?:-\[a-z0-9\]\+\)\*/gu, "orders")
      .replace(/\[0-9a-f\]\{(\d+)\}/gu, (_, count: string) => "0".repeat(Number(count)));
  }
  return "a".repeat(typeof node.minLength === "number" ? Math.max(node.minLength, 1) : 1);
};

/**
 * Values for a schema that reach every arm of every union: the required fields, then each optional
 * field in each of its forms, one at a time. The whole schema decides which of them are valid.
 */
function samples(node: unknown, root: Schema, depth = 0): readonly unknown[] {
  if (node === null || typeof node !== "object" || depth > 8) return [];
  const schema = node as Schema;
  if (typeof schema.$ref === "string") {
    const definition = schema.$ref.replace("#/$defs/", "");
    return samples((root.$defs as Schema)[definition], root, depth + 1);
  }
  if ("const" in schema) return [schema.const];
  if (Array.isArray(schema.enum)) return schema.enum;
  for (const key of ["oneOf", "anyOf"] as const) {
    if (Array.isArray(schema[key]))
      return schema[key].flatMap((arm) => samples(arm, root, depth + 1));
  }
  const type = Array.isArray(schema.type) ? schema.type : [schema.type];
  const out: unknown[] = [];
  if (type.includes("null")) out.push(null);
  if (type.includes("string")) out.push(textFor(schema));
  if (type.includes("boolean")) out.push(true);
  if (type.includes("integer") || type.includes("number")) {
    out.push(typeof schema.minimum === "number" ? schema.minimum : 1);
  }
  if (type.includes("array")) {
    const count = typeof schema.minItems === "number" ? schema.minItems : 1;
    for (const item of samples(schema.items, root, depth + 1)) {
      out.push(Array.from({ length: count }, () => item));
    }
  }
  if (type.includes("object") || schema.properties !== undefined) {
    const properties = (schema.properties ?? {}) as Schema;
    const required = (schema.required ?? []) as readonly string[];
    const base: Record<string, unknown> = {};
    let complete = true;
    for (const name of required) {
      const [first] = samples(properties[name], root, depth + 1);
      if (first === undefined) complete = false;
      else base[name] = first;
    }
    if (complete) {
      out.push(base);
      for (const [name, property] of Object.entries(properties)) {
        for (const value of samples(property, root, depth + 1))
          out.push({ ...base, [name]: value });
      }
    }
  }
  return out;
}

/** Every tool the surface can serve, `bash` and its preview's script included. */
const served = sourceTargetToolSpecsV1({ protocols: ["bash", "patch", "source-edit"] });

describe("the schema a model reads", () => {
  test.each(served.map((spec) => [spec.name, spec] as const))(
    "%s accepts every argument its whole schema accepts",
    (name, spec) => {
      const whole = spec.inputSchema as Schema;
      const declared = modelToolParametersV1(whole);
      const valid = samples(whole, whole).filter((args) => accepts(name, whole, args));
      const refused = valid.filter((args) => !accepts(name, declared, args));
      expect(refused.slice(0, 3)).toEqual([]);
    },
  );

  test("the write tools declare dryRun first and no other tool declares it", () => {
    for (const spec of served) {
      const declared = modelToolParametersV1(spec.inputSchema) as { properties: Schema };
      const names = Object.keys(declared.properties);
      if (["apply_patch", "source_edit", "bash", "application_write"].includes(spec.name)) {
        expect(names[0], spec.name).toBe("dryRun");
        expect(declared.properties.dryRun).toEqual(
          (spec.inputSchema as { properties: Schema }).properties.dryRun,
        );
        const required = {
          apply_patch: { patch: "x" },
          source_edit: { files: [{ kind: "write", path: "src/a.ts", source: "" }] },
          bash: { script: "x" },
          application_write: { operations: [{ kind: "instance.remove", id: "i:k1" }] },
        };
        const args = { dryRun: true, ...required[spec.name as keyof typeof required] };
        expect(accepts(spec.name, spec.inputSchema, args), spec.name).toBe(true);
        expect(accepts(spec.name, declared, args), spec.name).toBe(true);
      } else expect(names, spec.name).not.toContain("dryRun");
    }
  });

  describe("application_write's repairs, rebind and string ids, which the samples do not reach", () => {
    const spec = sourceTargetToolSpecsV1().find((row) => row.name === "application_write")!;
    const whole = spec.inputSchema as Schema;
    const declared = modelToolParametersV1(whole);
    const repairs = [
      { kind: "rebind", item: "project:src/Card.tsx#Card" },
      { kind: "replace", discardEdits: true },
      { kind: "replace" },
      { kind: "upgrade", versions: "current" },
      { kind: "skip", part: "list" },
      { kind: "recreate", part: "list" },
    ];
    test.each([
      ...repairs.map((repair) => ({
        kind: "instance.update",
        id: "i:k1",
        changes: { repair },
      })),
      ...repairs.map((repair) => ({
        kind: "assembly.update",
        id: "a:k1",
        changes: { repair },
      })),
      { kind: "instance.update", id: "i:k1", changes: {} },
      { kind: "instance.remove", id: "i:k1" },
      { kind: "assembly.remove", id: "a:k1", collections: "remove" },
      { kind: "instance.detach", id: "i:k1" },
      { kind: "assembly.detach", id: "a:k1" },
      { kind: "assembly.detach", id: "a:k1", part: "list" },
    ])("both validators take %j", (entry) => {
      const args = { operations: [entry] };
      expect(accepts("application_write", whole, args)).toBe(true);
      expect(accepts("application_write", declared, args)).toBe(true);
    });
    test.each([
      { kind: "instance.detach", id: "a:k1" },
      { kind: "assembly.detach", id: "i:k1" },
      { kind: "instance.update", id: "i:k1", changes: { repair: { kind: "rebind", item: "x" } } },
    ])("the whole schema refuses %j", (entry) => {
      expect(accepts("application_write", whole, { operations: [entry] })).toBe(false);
    });
  });

  /** The KST_SOURCE_REQUEST_INVALID rows, by code and field, of the bridge's refusal of `args`. */
  const refusedFields = (name: string, args: unknown): [string, string][] => {
    const whole = served.find((row) => row.name === name)!.inputSchema;
    let refusal: unknown;
    try {
      piToolArguments(name, whole, args);
    } catch (error) {
      refusal = error;
    }
    const rows = JSON.parse((refusal as Error).message).diagnostics as {
      code: string;
      repair: { params: { field: string } };
    }[];
    return rows.map((row) => [row.code, row.repair.params.field]);
  };

  test.each([
    [{ operations: [{ kind: "instance.remove" }] }, "operations[0].id"],
    [{ operations: [{ kind: "instance.remove", id: "i:k1", extra: 1 }] }, "operations[0].extra"],
    [{ operations: [{ kind: "no.such.kind" }] }, "operations[0].kind"],
    [
      {
        operations: [
          {
            kind: "instance.update",
            id: "i:k1",
            changes: { repair: { kind: "rebind", item: "x" } },
          },
        ],
      },
      "operations[0].changes.repair.item",
    ],
    [{ operations: "not json" }, "operations"],
  ])("application_write refuses %j KST_SOURCE_REQUEST_INVALID at its path", (args, field) => {
    expect(refusedFields("application_write", args)).toContainEqual([
      "KST_SOURCE_REQUEST_INVALID",
      field,
    ]);
  });

  test.each([
    [
      { operations: { kind: "instance.remove", id: "i:k1" } },
      { operations: [{ kind: "instance.remove", id: "i:k1" }] },
    ],
    [
      { operations: JSON.stringify([{ kind: "instance.remove", id: "i:k1" }]) },
      { operations: [{ kind: "instance.remove", id: "i:k1" }] },
    ],
    [
      { operations: [{ kind: "member.tag", node: { ref: "0" }, area: "billing" }] },
      { operations: [{ kind: "member.tag", node: { ref: 0 }, area: "billing" }] },
    ],
  ])("application_write coerces %j through the Operation", (args, coerced) => {
    const whole = served.find((row) => row.name === "application_write")!.inputSchema;
    expect(piToolArguments("application_write", whole, args)).toEqual(coerced);
  });

  test("a named shape reads as an object its use describes; a malformed one still refuses KST_SOURCE_REQUEST_INVALID at its path", () => {
    const spec = served.find((row) => row.name === "template_read")!;
    const whole = spec.inputSchema as { properties: Schema };
    const declared = modelToolParametersV1(whole) as { properties: Schema };
    const fills = whole.properties.fills as Schema;
    expect(declared.properties.fills).toEqual({
      type: "object",
      description: fills.description,
      additionalProperties: { type: "object", description: "A Fill." },
    });
    expect(fills.description).toContain("a Fill, as application_write defines it");
    const args = {
      template: { library: "RecordList" },
      fills: { collection: { kind: "scope-binding" } },
    };
    expect(accepts("template_read", declared, args)).toBe(true);
    expect(refusedFields("template_read", args)).toContainEqual([
      "KST_SOURCE_REQUEST_INVALID",
      "fills.collection.name",
    ]);
    const create = (placement: unknown) => ({
      operations: [
        { kind: "instance.create", template: { library: "RecordList" }, fills: {}, placement },
      ],
    });
    const write = served.find((row) => row.name === "application_write")!.inputSchema;
    // A create's route placement may leave `path` out (the route file its route path implies); a
    // path it gives is nonempty.
    const routeOnly = { kind: "route", routePath: "/r" };
    expect(() => piToolArguments("application_write", write, create(routeOnly))).not.toThrow();
    const placement = { kind: "route", path: "", routePath: "/r" };
    expect(accepts("application_write", modelToolParametersV1(write), create(placement))).toBe(
      true,
    );
    expect(refusedFields("application_write", create(placement))).toEqual([
      ["KST_SOURCE_REQUEST_INVALID", "operations[0].placement.path"],
    ]);
    const module = { kind: "existing-module", module: { ref: -1 }, placement: { kind: "start" } };
    expect(refusedFields("application_write", create(module))).toEqual([
      ["KST_SOURCE_REQUEST_INVALID", "operations[0].placement.module.ref"],
    ]);
    // A fill is a Fill or a Ref: a malformed Ref is refused as a Ref, not as a fill without kind.
    const refFill = {
      operations: [
        {
          kind: "instance.create",
          template: { library: "RecordList" },
          fills: { a: { ref: -1 } },
          placement: { kind: "new-module", path: "src/a.tsx" },
        },
      ],
    };
    expect(refusedFields("application_write", refFill)).toEqual([
      ["KST_SOURCE_REQUEST_INVALID", "operations[0].fills.a.ref"],
    ]);
  });

  // Sweep6 20261128T131436991Z-3d32ef default.recipe-box.1 frame 2154 (and templates-first@1688):
  // the append of items to aggregateFields was refused "items is not allowed there; allowed:
  // children", which then refused "no child-list slot".
  test("an append takes literal items as well as children", () => {
    const write = served.find((row) => row.name === "application_write")!.inputSchema;
    const append = (form: Record<string, unknown>) => ({
      operations: [
        {
          kind: "instance.update",
          id: "i:k731e4f36c5",
          changes: {
            append: { template: { library: "RecordDetail" }, slot: "aggregateFields", ...form },
          },
        },
      ],
      metadata: { title: "Show recipe count on ingredient pages" },
    });
    const items = {
      items: [
        {
          key: "recipeCount",
          header: "Recipe count",
          relatedCollection: "recipeIngredients",
          parentField: "ingredientId",
          aggregate: "count",
        },
      ],
    };
    expect(() => piToolArguments("application_write", write, append(items))).not.toThrow();
    const children = {
      children: [{ key: "c:one", template: { library: "AggregateCard" }, fills: { header: {} } }],
    };
    expect(() => piToolArguments("application_write", write, append(children))).not.toThrow();
    expect(refusedFields("application_write", append({ items: [] }))).toEqual([
      ["KST_SOURCE_REQUEST_INVALID", "operations[0].changes.append.items"],
    ]);
  });

  test("a coercion the whole schema makes inside a described object reaches execute", () => {
    // Pi validates again against the model schema, which cannot coerce inside a described object:
    // the bridge's coerced arguments are what execute receives.
    const reaching = (name: string, args: unknown): unknown => {
      const whole = served.find((row) => row.name === name)!.inputSchema;
      return validateToolArguments(
        { name, description: "", parameters: modelToolParametersV1(whole) } as never,
        { type: "toolCall", id: "", name, arguments: piToolArguments(name, whole, args) as never },
      );
    };
    const fill = { title: { kind: "field-path", path: "title" } };
    const coerced = { title: { kind: "field-path", path: ["title"] } };
    expect(reaching("template_read", { template: { library: "RecordList" }, fills: fill })).toEqual(
      {
        template: { library: "RecordList" },
        fills: coerced,
      },
    );
    expect(
      reaching("application_write", {
        operations: [{ kind: "instance.update", id: "i:k1", changes: { fills: fill } }],
      }),
    ).toEqual({
      operations: [{ kind: "instance.update", id: "i:k1", changes: { fills: coerced } }],
    });
    const create = (ref: unknown) => ({
      operations: [
        { kind: "collection.create", name: "tasks", fields: [{ name: "title", type: "text" }] },
        {
          kind: "instance.create",
          template: { library: "RecordList" },
          fills: {},
          placement: { kind: "jsx", parent: { ref }, placement: { kind: "last" } },
        },
      ],
    });
    expect(reaching("application_write", create("0"))).toEqual(create(0));
  });

  test("malformed JSON reaches Pi's own parse error, not a missing-field refusal", () => {
    // Pi gives a tool {} for arguments that are not JSON, and its validation reports the text.
    const write = served.find((row) => row.name === "application_write")!.inputSchema;
    const empty = {};
    expect(piToolArguments("application_write", write, empty)).toBe(empty);
    expect(() =>
      validateToolArguments(
        { name: "application_write", parameters: modelToolParametersV1(write) } as never,
        {
          type: "toolCall",
          id: "",
          name: "application_write",
          arguments: empty,
          argumentsError: "Unexpected non-whitespace character after JSON",
        } as never,
      ),
    ).toThrow(/Invalid arguments for tool "application_write": Unexpected non-whitespace/u);
    expect(() => piToolArguments("application_write", write, { operations: [] })).toThrow(
      /KST_SOURCE_REQUEST_INVALID/u,
    );
  });

  test("an array or object sent as its JSON text is parsed; other strings are kept", () => {
    const write = served.find((row) => row.name === "application_write")!.inputSchema;
    const operations = [
      { kind: "collection.create", name: "books", fields: [{ name: "title", type: "text" }] },
    ];
    expect(
      piToolArguments("application_write", write, { operations: JSON.stringify(operations) }),
    ).toEqual({ operations });
    // Text that is not JSON, or JSON of another type, still refuses.
    for (const text of ["[not json", JSON.stringify({ kind: "x" })])
      expect(() => piToolArguments("application_write", write, { operations: text })).toThrow(
        /KST_SOURCE_REQUEST_INVALID/u,
      );
  });

  test("Pi's not-found answer for a granted grouped tool names its group", () => {
    const result = (toolName: string, text: string) => ({
      role: "toolResult",
      toolCallId: "c",
      toolName,
      content: [{ type: "text", text }],
      isError: true,
    });
    const groupOf = new Map([["assembly_read", "template-instances"]]);
    const user = { role: "user", content: "hi" };
    const other = result("bash", "Tool bash not found");
    const kept = result("assembly_read", "a result");
    const missed = result("assembly_read", "Tool assembly_read not found");
    expect(withGroupNamedNotFound([user, other, kept, missed], groupOf)).toEqual({
      messages: [
        user,
        other,
        kept,
        {
          ...missed,
          content: [
            {
              type: "text",
              text: 'Tool assembly_read not found: it is in group template-instances, which load_tools had not loaded. Call load_tools with groups ["template-instances"], then repeat the call.',
            },
          ],
        },
      ],
    });
    expect(withGroupNamedNotFound([user, other, kept], groupOf)).toBeUndefined();
  });

  test("Anthropic preview tools keep eager input unless the operator requests buffering", () => {
    const previews = ["apply_patch", "application_write", "source_edit"];
    const names = [...previews, "bash", "source_read"];
    const tools = names.map((name) => ({ name, input_schema: {}, eager_input_streaming: true }));
    const payload = { tools };
    expect(anthropicToolInputStreaming(payload, false)).toEqual({
      tools: tools.map((tool) =>
        previews.includes(tool.name) ? tool : { name: tool.name, input_schema: {} },
      ),
    });
    expect(anthropicToolInputStreaming(payload, true)).toEqual({
      tools: names.map((name) => ({ name, input_schema: {} })),
    });
    const unsupported = { tools: [{ name: "source_edit", input_schema: {} }] };
    expect(anthropicToolInputStreaming(unsupported, false)).toBe(unsupported);
  });

  test.each([false, true])(
    "applies the streaming policy to mid-chat tools with buffering %s",
    (bufferPreviews) => {
      const definition = (name: string, eager: boolean) => ({
        type: "tool_addition",
        tool: {
          type: "tool_definition",
          definition: { name, input_schema: {}, ...(eager ? { eager_input_streaming: true } : {}) },
        },
      });
      const makeRequest = (preview: boolean, other: boolean) => {
        const blocks = [
          definition("source_edit", preview),
          definition("set_program_profile", other),
        ];
        return {
          messages: [
            { role: "user", content: "continue" },
            { role: "system", content: [{ type: "text", text: "updated tools" }, ...blocks] },
          ],
        };
      };
      expect(anthropicToolInputStreaming(makeRequest(true, true), bufferPreviews)).toEqual(
        makeRequest(!bufferPreviews, false),
      );
    },
  );

  test("drops the request-wide streaming beta and retains unrelated Anthropic betas", () => {
    const beta = "fine-grained-tool-streaming-2025-05-14";
    for (const buffer of [true, false]) {
      expect(anthropicToolInputStreaming({ betas: ["oauth-2025-04-20", beta] }, buffer)).toEqual({
        betas: ["oauth-2025-04-20"],
      });
    }
  });

  test("an optional null inside an operation is dropped; a nullable one is kept", () => {
    // Pi drops an optional null only outside unions: the bridge picks the arm by its kind.
    const write = served.find((row) => row.name === "application_write")!.inputSchema;
    const fields = [{ name: "title", type: "text" }];
    const collection = { kind: "collection.create", name: "books", fields };
    expect(
      piToolArguments("application_write", write, {
        operations: [{ ...collection, area: null, path: null }],
      }),
    ).toEqual({ operations: [collection] });
    // Absent keeps the collections; only the literal "remove" removes them.
    expect(
      piToolArguments("application_write", write, {
        operations: [{ kind: "instance.remove", id: "i:k1", collections: null }],
      }),
    ).toEqual({ operations: [{ kind: "instance.remove", id: "i:k1" }] });
    const update = { kind: "area.update", area: "books", parent: null, name: null };
    expect(piToolArguments("application_write", write, { operations: [update] })).toEqual({
      operations: [update],
    });
    expect(() =>
      piToolArguments("application_write", write, {
        operations: [{ kind: "collection.create", name: null, fields }],
      }),
    ).toThrow(/KST_SOURCE_REQUEST_INVALID/u);
  });

  test("the samples reach real arguments, including a program target by id and by name", () => {
    const edit = sourceTargetToolSpecsV1().find((spec) => spec.name === "source_edit")!;
    const whole = edit.inputSchema as Schema;
    const valid = samples(whole, whole).filter((args) => accepts("source_edit", whole, args));
    expect(valid).toContainEqual(
      expect.objectContaining({ target: { kind: "program", programId: "orders" } }),
    );
    expect(valid).toContainEqual(
      expect.objectContaining({ target: { kind: "program", name: "a" } }),
    );
    const total = sourceTargetToolSpecsV1().reduce((count, spec) => {
      const schema = spec.inputSchema as Schema;
      return (
        count + samples(schema, schema).filter((args) => accepts(spec.name, schema, args)).length
      );
    }, 0);
    expect(total).toBeGreaterThan(400);
  });
});
