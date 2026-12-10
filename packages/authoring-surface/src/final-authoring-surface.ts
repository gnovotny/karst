/** Final protocol-neutral tool surface and diagnostic serving boundary. */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";

import { fieldText } from "./prompt-fragment.js";
import { TOOLS_DECLARED_TOGETHER } from "./prompt-fragments.gen.js";
import { registeredDiagnosticContract } from "./serving.js";
import { matchesRegisteredDiagnosticRepair } from "./diagnostic-repair-contract.js";
import type { ToolInvocationContextV1 } from "./tool-invocation-context-v1.js";

export type {
  DatabaseCleanupCutCellV1,
  DatabaseCleanupPlanV1,
  DatabaseCleanupPreviewV1,
  DatabaseCleanupRemovedRowV1,
  DatabaseCleanupResultV1,
  DatabaseCleanupRowPlanV1,
  DatabaseCleanupRowRemovePlanV1,
  DatabaseCleanupRowUpdatePlanV1,
  DatabaseCleanupStatusV1,
  DatabaseCleanupStoragePlanV1,
  DatabaseCleanupUpdatedRowV1,
} from "./database-cleanup-contract.js";
export {
  isDatabaseCleanupRowPlanV1,
  ownDatabaseCleanupPreviewV1,
  ownDatabaseCleanupResultV1,
  ownDatabaseCleanupStatusV1,
  rowUpdateAfter,
} from "./database-cleanup-contract.js";

export {
  DEFAULT_GUIDANCE_SET,
  projectionFor,
  registeredDiagnosticGuide,
  registeredGuidanceSet,
  withCatalogServing,
  withGuidanceSet,
} from "./serving.js";
export type { GuidanceSet, ServedCatalogIdentity, ServingProjection } from "./serving.js";

export type ProjectAuthoringResponseV1<TValue> =
  | { readonly revision: 1; readonly outcome: "served"; readonly value: TValue }
  | {
      readonly revision: 1;
      readonly outcome: "refused";
      readonly diagnostics: readonly [GateDiagnostic, ...GateDiagnostic[]];
    };

/** Private manifest evidence for Pi's OpenAI Lark constrained-sampling variant. */
export const TOOL_INPUT_LARK_META_KEY = "io.karst/tool-input-lark" as const;
/** Private manifest evidence naming a deferred tool's group (`TOOL_GROUPS`); absent on a declared tool. */
export const TOOL_GROUP_META_KEY = "io.karst/tool-group" as const;

export interface AdvertisedToolSpecV1 {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: object;
  readonly outputSchema?: object;
  /** Host-only bridge evidence; never advertise this over MCP or render it. */
  readonly privateBridgeMetadata?: Readonly<Record<string, unknown>>;
}

export interface ToolSurface {
  readonly specs: readonly AdvertisedToolSpecV1[];
  has(name: string): boolean;
  call(
    name: string,
    args: Record<string, unknown>,
    context: ToolInvocationContextV1,
    signal?: AbortSignal,
  ): Promise<unknown>;
}

export type RequestArmsByToolV1 = Readonly<Record<string, readonly object[] | undefined>>;

export const FINAL_AUTHORING_SURFACE_FAILURES = Object.freeze([
  "tool-roster-mismatch",
  "unemittable-request-root",
] as const);

export type FinalAuthoringSurfaceFailure = (typeof FINAL_AUTHORING_SURFACE_FAILURES)[number];

export class FinalAuthoringSurfaceError extends Error {
  constructor(
    readonly code: FinalAuthoringSurfaceFailure,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "FinalAuthoringSurfaceError";
  }
}

const UNEMITTABLE_ROOT_KEYWORDS = ["oneOf", "anyOf", "allOf"] as const;

interface RequestArm {
  readonly properties?: Readonly<Record<string, unknown>>;
}

export interface UnemittableRequestRootV1 {
  readonly tool: string;
  readonly reason: "root-not-an-object" | "root-combinator" | "grammar-not-advertised";
  readonly keyword?: (typeof UNEMITTABLE_ROOT_KEYWORDS)[number];
  readonly missing?: readonly string[];
}

interface AdvertisedRootV1 {
  readonly name: string;
  readonly inputSchema: object;
}

/** Inspect a remote tool catalogue without assuming this build's request grammar. */
export function unemittableRequestRootViolationsV1(
  advertised: readonly AdvertisedRootV1[],
  declaredArms: RequestArmsByToolV1 = Object.freeze({}),
): readonly UnemittableRequestRootV1[] {
  const violations: UnemittableRequestRootV1[] = [];
  for (const { name, inputSchema } of advertised) {
    if (inputSchema === null || typeof inputSchema !== "object" || Array.isArray(inputSchema)) {
      violations.push(Object.freeze({ tool: name, reason: "root-not-an-object" }));
      continue;
    }
    const root = inputSchema as RequestArm & Record<string, unknown>;
    const keyword = UNEMITTABLE_ROOT_KEYWORDS.find((entry) => root[entry] !== undefined);
    if (keyword !== undefined) {
      violations.push(Object.freeze({ tool: name, reason: "root-combinator", keyword }));
      continue;
    }
    const declared = declaredArms[name];
    if (declared === undefined) continue;
    const advertisedProperties = new Set(Object.keys(root.properties ?? {}));
    const missing = [
      ...new Set(declared.flatMap((arm) => Object.keys((arm as RequestArm).properties ?? {}))),
    ]
      .filter((property) => !advertisedProperties.has(property))
      .sort();
    if (missing.length > 0) {
      violations.push(
        Object.freeze({
          tool: name,
          reason: "grammar-not-advertised",
          missing: Object.freeze(missing),
        }),
      );
    }
  }
  return Object.freeze(violations);
}

/**
 * One way tool arguments break their advertised input schema. `field` is the offending argument's
 * path (`metadata`, `placements.record.kind`, `files[0].path`), as KST_SOURCE_REQUEST_INVALID `field` spells it.
 */
export interface ToolArgumentViolationV1 {
  readonly field: string;
  readonly problem: "unknown" | "missing" | "type" | "value";
  /** `unknown`: the declared properties there; `type`/`value`: what the value must be. */
  readonly expected: string;
}

type SchemaNode = Readonly<Record<string, unknown>>;
const schemaNode = (value: unknown): SchemaNode | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as SchemaNode)
    : undefined;
const fieldPath = (at: string, key: string): string =>
  /^[A-Za-z_$][\w$]*$/u.test(key)
    ? at === ""
      ? key
      : `${at}.${key}`
    : `${at}[${JSON.stringify(key)}]`;
function jsonTypeOf(value: unknown): string {
  return value === null
    ? "null"
    : Array.isArray(value)
      ? "array"
      : typeof value === "number" && Number.isInteger(value)
        ? "integer"
        : typeof value;
}
function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (
    typeof left !== "object" ||
    typeof right !== "object" ||
    left === null ||
    right === null ||
    Array.isArray(left) !== Array.isArray(right)
  )
    return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        sameJson((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    )
  );
}

/**
 * The violations of `value` against JSON schema `schema`, each located at its argument path. A
 * union reports the violations of its closest arm: one whose `const` discriminators match, else
 * one the arms' shared discriminator selects. When no arm is selected and the arms reject the value
 * itself for different reasons, a described union reports its description. Otherwise the closest
 * is among the object arms that declare some of the value's members, or, when none does, among
 * every arm but a `null` one for a non-null value; there it has the fewest undeclared members, then
 * the fewest violations. A missing member that takes one `const` names it. Keywords outside the
 * advertised subset are not checked, so an empty result does not prove validity; Pi's own
 * validator decides that.
 *
 * A pattern, an undeclared property and a discriminator outside every arm say little alone, so
 * `expected` ends with the description of the schema node they break, in parentheses: the node
 * says what belongs there, and for a catalog tool which other tool takes what was sent.
 */
export function toolArgumentViolationsV1(
  schema: unknown,
  value: unknown,
): readonly ToolArgumentViolationV1[] {
  const root = schemaNode(schema);
  /** A `$ref` as its target; a description beside the `$ref` is the use's own and replaces the target's. */
  const resolve = (node: SchemaNode): SchemaNode => {
    let current = node;
    for (
      let depth = 0;
      typeof current.$ref === "string" && current.$ref.startsWith("#/") && depth < 32;
      depth += 1
    ) {
      let target: unknown = root;
      for (const part of current.$ref.slice(2).split("/"))
        target = schemaNode(target)?.[part.replaceAll("~1", "/").replaceAll("~0", "~")];
      const next = schemaNode(target);
      if (next === undefined) break;
      current = next;
    }
    return current === node || typeof node.description !== "string"
      ? current
      : { ...current, description: node.description };
  };
  const described = (expected: string, node: SchemaNode): string =>
    typeof node.description === "string" ? `${expected} (${node.description})` : expected;
  const walk = (raw: unknown, item: unknown, at: string): ToolArgumentViolationV1[] => {
    const given = schemaNode(raw);
    if (given === undefined)
      return raw === false ? [{ field: at, problem: "unknown", expected: "nothing" }] : [];
    const node = resolve(given);
    const out: ToolArgumentViolationV1[] = [];
    const types =
      typeof node.type === "string"
        ? [node.type]
        : Array.isArray(node.type)
          ? (node.type as string[])
          : undefined;
    const actual = jsonTypeOf(item);
    if (
      types !== undefined &&
      !types.some((type) => type === actual || (type === "number" && actual === "integer"))
    ) {
      return [{ field: at, problem: "type", expected: types.join(" or ") }];
    }
    if (Object.hasOwn(node, "const") && !sameJson(node.const, item))
      out.push({ field: at, problem: "value", expected: JSON.stringify(node.const) });
    if (Array.isArray(node.enum) && !node.enum.some((entry) => sameJson(entry, item))) {
      out.push({
        field: at,
        problem: "value",
        expected: `one of ${node.enum.map((entry) => JSON.stringify(entry)).join(", ")}`,
      });
    }
    if (typeof item === "string") {
      // oxlint-disable-next-line typescript/no-misused-spread -- JSON Schema lengths count code points
      if (typeof node.minLength === "number" && [...item].length < node.minLength)
        out.push({
          field: at,
          problem: "value",
          expected: `at least ${node.minLength} characters`,
        });
      // oxlint-disable-next-line typescript/no-misused-spread -- JSON Schema lengths count code points
      if (typeof node.maxLength === "number" && [...item].length > node.maxLength)
        out.push({ field: at, problem: "value", expected: `at most ${node.maxLength} characters` });
      if (typeof node.pattern === "string" && !new RegExp(node.pattern, "u").test(item))
        out.push({
          field: at,
          problem: "value",
          expected: described(`text matching ${node.pattern}`, node),
        });
    }
    if (typeof item === "number") {
      if (typeof node.minimum === "number" && item < node.minimum)
        out.push({ field: at, problem: "value", expected: `at least ${node.minimum}` });
      if (typeof node.maximum === "number" && item > node.maximum)
        out.push({ field: at, problem: "value", expected: `at most ${node.maximum}` });
    }
    if (Array.isArray(item)) {
      if (typeof node.minItems === "number" && item.length < node.minItems)
        out.push({ field: at, problem: "value", expected: `at least ${node.minItems} items` });
      if (typeof node.maxItems === "number" && item.length > node.maxItems)
        out.push({ field: at, problem: "value", expected: `at most ${node.maxItems} items` });
      if (
        node.uniqueItems === true &&
        item.some((entry, index) => item.findIndex((other) => sameJson(other, entry)) !== index)
      ) {
        out.push({ field: at, problem: "value", expected: "distinct items" });
      }
      if (node.items !== undefined && !Array.isArray(node.items))
        item.forEach((entry, index) => out.push(...walk(node.items, entry, `${at}[${index}]`)));
    }
    const record = schemaNode(item);
    if (record !== undefined) {
      const properties = schemaNode(node.properties) ?? {};
      if (Array.isArray(node.required)) {
        for (const key of node.required) {
          if (typeof key !== "string" || Object.hasOwn(record, key)) continue;
          // A member that takes one constant (a `kind`) names it.
          const declared = schemaNode(properties[key]);
          const member = declared === undefined ? undefined : resolve(declared);
          out.push({
            field: fieldPath(at, key),
            problem: "missing",
            expected:
              member !== undefined && Object.hasOwn(member, "const")
                ? JSON.stringify(member.const)
                : "a value",
          });
        }
      }
      for (const [key, entry] of Object.entries(record)) {
        if (Object.hasOwn(properties, key))
          out.push(...walk(properties[key], entry, fieldPath(at, key)));
        else if (node.additionalProperties === false) {
          out.push({
            field: fieldPath(at, key),
            problem: "unknown",
            expected: described(Object.keys(properties).join(", "), node),
          });
        } else if (node.additionalProperties !== undefined)
          out.push(...walk(node.additionalProperties, entry, fieldPath(at, key)));
      }
    }
    if (Array.isArray(node.allOf)) for (const arm of node.allOf) out.push(...walk(arm, item, at));
    for (const key of ["oneOf", "anyOf"] as const) {
      const given = node[key];
      if (!Array.isArray(given) || given.length === 0) continue;
      // A `$ref` arm naming only a union is that union's arms, as if written in place: `Fill | Ref`
      // is chosen among every fill arm and the Ref, not between two arms.
      const arms = given.flatMap((arm: unknown): unknown[] => {
        const written = schemaNode(arm);
        if (typeof written?.$ref !== "string") return [arm];
        const target = resolve(written);
        const union = target.oneOf ?? target.anyOf;
        return Array.isArray(union) &&
          Object.keys(target).every((name) =>
            ["oneOf", "anyOf", "description", "title"].includes(name),
          )
          ? union
          : [arm];
      });
      const results = arms.map((arm) => walk(arm, item, at));
      if (results.some((rows) => rows.length === 0)) continue;
      // An arm whose discriminators (`const` properties) the value matches is the one it meant.
      const discriminators = arms.map((arm) =>
        Object.entries(schemaNode(resolve(schemaNode(arm) ?? {}).properties) ?? {}).flatMap(
          ([name, property]) =>
            Object.hasOwn(schemaNode(property) ?? {}, "const")
              ? [[name, schemaNode(property)!.const] as const]
              : [],
        ),
      );
      const exact = results.flatMap((_rows, index) =>
        discriminators[index]!.length > 0 &&
        record !== undefined &&
        discriminators[index]!.every(([name, constant]) => sameJson(record[name], constant))
          ? [index]
          : [],
      );
      // The discriminator every arm declares (`kind`): an arm it selects is the one meant, though another constant of the arm is wrong.
      const first = discriminators[0]?.[0]?.[0];
      const shared =
        first !== undefined && discriminators.every((rows) => rows.some(([name]) => name === first))
          ? first
          : undefined;
      const matching =
        exact.length > 0 || record === undefined || shared === undefined
          ? exact
          : results.flatMap((_rows, index) =>
              sameJson(record[shared], discriminators[index]!.find(([name]) => name === shared)![1])
                ? [index]
                : [],
            );
      if (matching.length === 0 && record !== undefined && shared !== undefined) {
        out.push({
          field: fieldPath(at, shared),
          problem: Object.hasOwn(record, shared) ? "value" : "missing",
          expected: described(
            // Several variants may share a discriminator value (member.tag by node or by module).
            `one of ${[...new Set(discriminators.map((rows) => JSON.stringify(rows.find(([name]) => name === shared)![1])))].join(", ")}`,
            node,
          ),
        });
        continue;
      }
      // No arm is meant, each rejects the value itself, not a part of it, and they disagree on
      // why: the first arm's violation would name one form, so the union's description names them
      // all. Arms that agree (every form is an object) keep their shared violation.
      if (
        matching.length === 0 &&
        typeof node.description === "string" &&
        results.every((rows) => rows.every((row) => row.field === at)) &&
        results.some((rows) => !sameJson(rows, results[0]))
      ) {
        out.push({ field: at, problem: "value", expected: described("one of its forms", node) });
        continue;
      }
      // Otherwise the meant arm is an object arm that declares some of the value's members
      // (`items` means the child list, not a Ref or null); with none, any arm but a null one a
      // non-null value cannot mean (an object where a string goes is refused as not the string).
      // Then the fewest undeclared members, then the fewest violations.
      const direct = new Set(Object.keys(record ?? {}).map((name) => fieldPath(at, name)));
      const strays = (index: number): number =>
        results[index]!.filter((row) => row.problem === "unknown" && direct.has(row.field)).length;
      const typeless = (index: number): boolean =>
        results[index]!.some((row) => row.field === at && row.problem === "type");
      const declaring = [...results.keys()].filter(
        (index) => !typeless(index) && strays(index) < direct.size,
      );
      const nonNull = [...results.keys()].filter(
        (index) =>
          item === null ||
          !typeless(index) ||
          resolve(schemaNode(arms[index]) ?? {}).type !== "null",
      );
      const closest = [
        ...(matching.length > 0
          ? matching
          : declaring.length > 0
            ? declaring
            : nonNull.length > 0
              ? nonNull
              : results.keys()),
      ].sort(
        (left, right) =>
          strays(left) - strays(right) || results[left]!.length - results[right]!.length,
      )[0]!;
      // An arm without a description of its own: the union's says what an undeclared property of the value breaks.
      const own = typeof resolve(schemaNode(arms[closest]) ?? {}).description === "string";
      out.push(
        ...results[closest]!.map((row) =>
          !own && row.problem === "unknown" && direct.has(row.field)
            ? { ...row, expected: described(row.expected, node) }
            : row,
        ),
      );
    }
    const condition = node.if;
    if (condition !== undefined) {
      const branch = walk(condition, item, at).length === 0 ? node.then : node.else;
      if (branch !== undefined) out.push(...walk(branch, item, at));
    }
    if (node.not !== undefined && walk(node.not, item, at).length === 0) {
      const required = schemaNode(node.not)?.required;
      out.push(
        Array.isArray(required) && required.length === 1 && typeof required[0] === "string"
          ? { field: fieldPath(at, required[0]), problem: "unknown", expected: "omitted here" }
          : { field: at, problem: "value", expected: "another form" },
      );
    }
    return out;
  };
  const seen = new Set<string>();
  return Object.freeze(
    walk(root, value, "")
      .filter((row) => {
        const key = `${row.field}\u0000${row.problem}\u0000${row.expected}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((row) => Object.freeze(row)),
  );
}

/** Most argument diagnostics one refusal carries; the rest are counted in `omittedCount`. */
export const TOOL_ARGUMENT_DIAGNOSTICS_LIMIT_V1 = 20;

const SCHEMA_MAP_KEYWORDS = ["properties", "patternProperties", "$defs", "definitions"];
const SCHEMA_LIST_KEYWORDS = ["oneOf", "anyOf", "allOf", "prefixItems"];
const SCHEMA_KEYWORDS = ["items", "additionalProperties", "not", "if", "then", "else"];
/** Value limits: a model rarely needs them up front, and a refusal names the one a value broke. */
const SCHEMA_LIMIT_KEYWORDS = [
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minimum",
  "maximum",
];
const OBJECT_ARM_KEYWORDS: ReadonlySet<string> = new Set([
  "type",
  "properties",
  "required",
  "description",
]);
type ModelSchema = Record<string, unknown>;
const isSchema = (value: unknown): value is ModelSchema =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isObjectArm = (value: unknown): value is ModelSchema =>
  isSchema(value) &&
  value.type === "object" &&
  isSchema(value.properties) &&
  Object.keys(value).every((key) => OBJECT_ARM_KEYWORDS.has(key));

function constantValues(schema: ModelSchema): readonly unknown[] | undefined {
  if (Object.keys(schema).some((key) => !["const", "enum", "description"].includes(key))) {
    return undefined;
  }
  if ("const" in schema) return [schema.const];
  return Array.isArray(schema.enum) ? schema.enum : undefined;
}

function mergedProperty(a: ModelSchema, b: ModelSchema): ModelSchema {
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  // Each arm's description of the field survives the merge: it may say what only that arm takes.
  const texts = [...new Set([a.description, b.description])].filter(
    (text): text is string => typeof text === "string",
  );
  const note = texts.length === 0 ? {} : { description: texts.join(" ") };
  const valuesA = constantValues(a);
  const valuesB = constantValues(b);
  if (valuesA !== undefined && valuesB !== undefined) {
    return { enum: [...new Set([...valuesA, ...valuesB])], ...note };
  }
  if (isObjectArm(a) && isObjectArm(b)) return mergedObjectArms([a, b]);
  if (
    a.type === "array" &&
    b.type === "array" &&
    isSchema(a.items) &&
    isSchema(b.items) &&
    Object.keys({ ...a, ...b }).every((key) => ["type", "items", "description"].includes(key))
  ) {
    return { type: "array", items: mergedProperty(a.items, b.items), ...note };
  }
  if (
    a.type !== undefined &&
    b.type !== undefined &&
    Object.keys({ ...a, ...b }).every((key) => ["type", "description"].includes(key))
  ) {
    const types = [...new Set([a.type, b.type].flat())];
    return { type: types.length === 1 ? types[0] : types, ...note };
  }
  const arms = [a, b].flatMap((schema) =>
    Array.isArray(schema.anyOf) && Object.keys(schema).length === 1
      ? (schema.anyOf as ModelSchema[])
      : [schema],
  );
  const distinct = new Map(arms.map((arm) => [JSON.stringify(arm), arm]));
  return { anyOf: [...distinct.values()] };
}

/** One object accepting whatever any arm accepts: every field, requiring only what all arms do. */
function mergedObjectArms(arms: readonly ModelSchema[]): ModelSchema {
  const properties: ModelSchema = {};
  for (const arm of arms) {
    for (const [name, value] of Object.entries(arm.properties as ModelSchema)) {
      const held = properties[name];
      properties[name] = isSchema(held) && isSchema(value) ? mergedProperty(held, value) : value;
    }
  }
  const required = Object.keys(properties).filter((name) =>
    arms.every((arm) => ((arm.required ?? []) as readonly string[]).includes(name)),
  );
  const description = arms.find((arm) => arm.description !== undefined)?.description;
  return {
    type: "object",
    ...(description === undefined ? {} : { description }),
    properties,
    ...(required.length === 0 ? {} : { required }),
  };
}

/**
 * Which fields go with which discriminator value, once the arms are merged:
 * `route: path, routePath?; new-module: path`. Absent when arms share no discriminator, or at most
 * one value has fields, so the fields can belong to nothing else.
 */
function armHint(arms: readonly ModelSchema[]): string | undefined {
  const discriminator = Object.keys((arms[0]!.properties ?? {}) as ModelSchema).find((name) =>
    arms.every((arm) => {
      const property = (arm.properties as ModelSchema)[name];
      return isSchema(property) && "const" in property;
    }),
  );
  if (discriminator === undefined) return undefined;
  const rows = arms.map((arm) => {
    const properties = arm.properties as Record<string, ModelSchema>;
    const required = (arm.required ?? []) as readonly string[];
    const fields = Object.keys(properties)
      .filter((name) => name !== discriminator)
      .map((name) => (required.includes(name) ? name : `${name}?`));
    return { value: String(properties[discriminator]!.const), fields };
  });
  const valuesWithFields = new Set(
    rows.filter((row) => row.fields.length > 0).map((row) => row.value),
  );
  if (valuesWithFields.size < 2) return undefined;
  return rows
    .map((row) => (row.fields.length === 0 ? row.value : `${row.value}: ${row.fields.join(", ")}`))
    .join("; ");
}

function modelSchema(inputSchema: object, hinted: boolean): ModelSchema {
  const node = { ...(inputSchema as ModelSchema) };
  for (const keyword of SCHEMA_LIMIT_KEYWORDS) delete node[keyword];
  if (node.additionalProperties === false) delete node.additionalProperties;
  if (Array.isArray(node.oneOf)) {
    node.anyOf = node.oneOf;
    delete node.oneOf;
  }
  for (const key of SCHEMA_MAP_KEYWORDS) {
    if (isSchema(node[key])) {
      node[key] = Object.fromEntries(
        Object.entries(node[key]).map(([name, value]) => [
          name,
          isSchema(value) ? modelSchema(value, true) : value,
        ]),
      );
    }
  }
  for (const key of SCHEMA_LIST_KEYWORDS) {
    if (Array.isArray(node[key])) {
      node[key] = node[key].map((value: unknown) =>
        isSchema(value) ? modelSchema(value, true) : value,
      );
    }
  }
  for (const key of SCHEMA_KEYWORDS) {
    if (isSchema(node[key])) node[key] = modelSchema(node[key], key !== "items" || hinted);
  }
  if (Array.isArray(node.required) && node.required.length === 0) delete node.required;
  return flattenedUnion(distinctUnion(node), hinted);
}

/** A union with its nested unions inlined and each arm once; only bare types become a type list. */
function distinctUnion(node: ModelSchema): ModelSchema {
  if (!Array.isArray(node.anyOf)) return node;
  const inlined = (node.anyOf as unknown[]).flatMap((arm) =>
    isSchema(arm) && Array.isArray(arm.anyOf) && Object.keys(arm).length === 1
      ? (arm.anyOf as unknown[])
      : [arm],
  );
  const arms = [...new Map(inlined.map((arm) => [JSON.stringify(arm), arm])).values()];
  if (
    arms.length > 1 &&
    arms.every((arm) => isSchema(arm) && Object.keys(arm).length === 1 && "type" in arm)
  ) {
    const { anyOf: _union, ...rest } = node;
    return { ...rest, type: [...new Set(arms.flatMap((arm) => (arm as ModelSchema).type))] };
  }
  return { ...node, anyOf: arms };
}

function flattenedUnion(node: ModelSchema, hinted: boolean): ModelSchema {
  if (!Array.isArray(node.anyOf)) return node;
  const arms = node.anyOf.filter(isObjectArm);
  if (arms.length < 2) return node;
  const merged = mergedObjectArms(arms);
  const hint = hinted ? armHint(arms) : undefined;
  const others = node.anyOf.filter((arm: unknown) => !isObjectArm(arm));
  const { anyOf: _union, ...rest } = node;
  if (others.length > 0 || rest.properties !== undefined || rest.required !== undefined) {
    const union = hint === undefined ? merged : { ...merged, description: hint };
    return { ...rest, anyOf: [union, ...others] };
  }
  const description = [rest.description ?? merged.description, hint]
    .filter((text): text is string => typeof text === "string")
    .join(" ");
  return {
    ...rest,
    ...merged,
    ...(description === "" ? {} : { description }),
  };
}

const DEFINITION_REF = /^#\/\$defs\/([^/]+)$/u;

/** Each `$ref` of `node` in place: a named entry's (one with a `title`) as an object its use describes, any other as its entry. */
function inlinedShapes(node: unknown, definitions: ModelSchema): unknown {
  if (Array.isArray(node)) return node.map((item) => inlinedShapes(item, definitions));
  if (!isSchema(node)) return node;
  if (typeof node.$ref !== "string")
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [key, inlinedShapes(value, definitions)]),
    );
  const { $ref, ...use } = node;
  const name = DEFINITION_REF.exec($ref)?.[1];
  const entry = name === undefined ? undefined : definitions[name];
  if (!isSchema(entry)) throw new TypeError(`${$ref} names no $defs entry`);
  if (typeof entry.title !== "string") return inlinedShapes({ ...entry, ...use }, definitions);
  return {
    type: "object",
    description:
      typeof use.description === "string"
        ? use.description
        : fieldText("shape-use", {
            article: /^[AEIOU]/u.test(entry.title) ? "An" : "A",
            shape: entry.title,
          }),
  };
}

/**
 * The tool schema a model reads, smaller and accepting at least what `inputSchema` does. It has no
 * `$defs` or `$ref`: an entry used once is written out where it is used, with its members'
 * descriptions, and a named entry (`namedShapesV1`) is an object its use describes by the name of
 * the TypeScript type `shapeDeclarationsV1` writes. Value limits and `additionalProperties: false`
 * are gone, and a union's object arms merge into one object, with a short hint of which fields go
 * with which `kind`. Argument validation keeps the whole schema, so a call this admits still
 * refuses KST_SOURCE_REQUEST_INVALID naming the field. Pi validates prepared arguments against this declaration too,
 * so unions left in it are `anyOf`, which a loosened value cannot fail by matching two arms.
 */
export function modelToolParametersV1(inputSchema: object): object {
  const { $defs, ...schema } = inputSchema as ModelSchema;
  return modelSchema(inlinedShapes(schema, isSchema($defs) ? $defs : {}) as ModelSchema, true);
}

/** A union whose arm hint is longer than this reads better as a named type than as one merged object. */
const LONGEST_ARM_HINT = 512;

/** The arms of `entry` as the model reads them, when their merged object's hint is over {@link LONGEST_ARM_HINT}. */
function longUnionArms(entry: unknown): readonly ModelSchema[] | undefined {
  if (!isSchema(entry)) return undefined;
  const union = entry.oneOf ?? entry.anyOf;
  if (!Array.isArray(union)) return undefined;
  const arms = union.map((arm) => modelSchema(arm as ModelSchema, true));
  const objects = arms.filter(isObjectArm);
  return objects.length > 1 && (armHint(objects)?.length ?? 0) > LONGEST_ARM_HINT
    ? arms
    : undefined;
}

/**
 * Every union of `inputSchema` a model reads merged with an arm hint over the limit: each should be
 * a `$defs` entry, which `namedShapesV1` names. Answers each by its path of schema keys.
 */
export function longArmHintsV1(inputSchema: object): readonly string[] {
  const { $defs, ...schema } = inputSchema as ModelSchema;
  const found: string[] = [];
  const walk = (node: unknown, at: string): void => {
    if (Array.isArray(node)) node.forEach((item, index) => walk(item, `${at}/${index}`));
    else if (isSchema(node)) {
      if (longUnionArms(node) !== undefined) found.push(at);
      for (const [key, value] of Object.entries(node)) walk(value, `${at}/${key}`);
    }
  };
  walk(inlinedShapes(schema, isSchema($defs) ? $defs : {}), "");
  return found;
}

/** The `$defs` entries `node` names, each time it names one: what a model schema reads keeps each merged use once. */
function shapeUses(node: unknown, out: string[]): string[] {
  if (Array.isArray(node)) for (const item of node) shapeUses(item, out);
  else if (isSchema(node)) {
    const name = typeof node.$ref === "string" ? DEFINITION_REF.exec(node.$ref)?.[1] : undefined;
    if (name !== undefined) out.push(name);
    for (const value of Object.values(node)) shapeUses(value, out);
  }
  return out;
}

/**
 * The input schemas of one set of `TOOLS_DECLARED_TOGETHER`, by tool, each `$defs` entry used more
 * than once across them named, and each union over {@link LONGEST_ARM_HINT}: it gains a `title`, its
 * name after the `<Owner>_` prefix. A use counts as the model reads it: two uses a merged union folds
 * into one count once, and an entry's own uses count once, except that a long union's arms are
 * written out, so each counts. A tool outside every set is a set of its own. Same-named entries of
 * two schemas are one shape and must be equal.
 */
export function namedShapesV1<T extends Readonly<Record<string, object>>>(schemas: T): T {
  const tools = Object.keys(schemas);
  const set = TOOLS_DECLARED_TOGETHER.find((row) => row.some((name) => tools.includes(name)));
  if (
    set === undefined
      ? tools.length !== 1
      : set.length !== tools.length || set.some((name) => !tools.includes(name))
  )
    throw new TypeError(`${tools.join(", ")} are not one set of tools declared together`);
  const definitions = new Map<string, unknown>();
  const uses: string[] = [];
  const longUnions = new Set<string>();
  for (const schema of Object.values(schemas)) {
    const { $defs, ...root } = schema as ModelSchema;
    shapeUses(modelSchema(root, true), uses);
    for (const [name, entry] of Object.entries(isSchema($defs) ? $defs : {})) {
      if (!definitions.has(name)) {
        definitions.set(name, entry);
        const arms = longUnionArms(entry);
        if (arms !== undefined) longUnions.add(name);
        shapeUses(arms ?? (isSchema(entry) ? modelSchema(entry, true) : entry), uses);
      } else if (JSON.stringify(definitions.get(name)) !== JSON.stringify(entry))
        throw new TypeError(`$defs entry ${name} differs between ${tools.join(" and ")}`);
    }
  }
  const named = new Set([
    ...longUnions,
    ...uses.filter((name, index) => uses.indexOf(name) !== index),
  ]);
  return Object.fromEntries(
    Object.entries(schemas).map(([tool, schema]) => {
      const { $defs } = schema as ModelSchema;
      if (!isSchema($defs)) return [tool, schema];
      return [
        tool,
        {
          ...schema,
          $defs: Object.fromEntries(
            Object.entries($defs).map(([name, entry]) => [
              name,
              named.has(name)
                ? { title: name.slice(name.indexOf("_") + 1), ...(entry as object) }
                : entry,
            ]),
          ),
        },
      ];
    }),
  ) as T;
}

const TS_INDENT = "  ";
const tsComment = (text: unknown, indent: string): string =>
  typeof text === "string" ? `${indent}/** ${text} */\n` : "";

/** `schema` as a TypeScript type at `indent`; a named entry by its name, any other written out. */
function tsType(schema: unknown, definitions: ModelSchema, indent: string): string {
  if (!isSchema(schema) || Object.keys(schema).every((key) => key === "description"))
    return "unknown";
  if (typeof schema.$ref === "string") {
    const entry = definitions[DEFINITION_REF.exec(schema.$ref)?.[1] ?? ""];
    if (!isSchema(entry)) throw new TypeError(`${schema.$ref} names no $defs entry`);
    return typeof entry.title === "string" ? entry.title : tsType(entry, definitions, indent);
  }
  if ("const" in schema) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum))
    return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  const arms = schema.oneOf ?? schema.anyOf;
  // Arms that differ only in what a type does not show (two string patterns) are one type.
  if (Array.isArray(arms))
    return [...new Set(arms.map((arm) => tsType(arm, definitions, indent)))].join(" | ");
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  return types
    .map((type) => {
      if (type === "integer" || type === "number") return "number";
      if (type === "array") {
        const item = tsType(schema.items, definitions, indent);
        return item.includes(" | ") ? `(${item})[]` : `${item}[]`;
      }
      if (type !== "object") return String(type);
      if (isSchema(schema.properties)) return tsObject(schema, definitions, indent);
      if (isSchema(schema.additionalProperties))
        return `Record<string, ${tsType(schema.additionalProperties, definitions, indent)}>`;
      return "object";
    })
    .join(" | ");
}

/** Columns an object's one-line form may take, its indent included. */
const TS_WIDTH = 100;

/**
 * An object type on one line, or with a member per line when a member has a description or spans
 * lines, or the line would pass {@link TS_WIDTH}.
 */
function tsObject(schema: ModelSchema, definitions: ModelSchema, indent: string): string {
  const required = (schema.required ?? []) as readonly string[];
  const inner = indent + TS_INDENT;
  const members = Object.entries(schema.properties as ModelSchema).map(([name, member]) => {
    const key = `${name}${required.includes(name) ? "" : "?"}:`;
    const text = `${key} ${tsType(member, definitions, inner)}`;
    const arms = isSchema(member) ? (member.oneOf ?? member.anyOf) : undefined;
    return {
      // A list's text may sit on its items, which have no line of their own.
      description: isSchema(member)
        ? (member.description ?? (isSchema(member.items) ? member.items.description : undefined))
        : undefined,
      // A union too long for its line puts each arm on its own.
      text:
        Array.isArray(arms) && arms.length > 1 && inner.length + text.length > TS_WIDTH
          ? `${key}${tsArms(arms, definitions, inner + TS_INDENT)}`
          : text,
    };
  });
  const line = `{ ${members.map((member) => member.text).join("; ")} }`;
  if (
    indent.length + line.length <= TS_WIDTH &&
    !line.includes("\n") &&
    members.every((member) => typeof member.description !== "string")
  )
    return line;
  return `{\n${members.map((member) => `${tsComment(member.description, inner)}${inner}${member.text};\n`).join("")}${indent}}`;
}

/** Union arms one per line at `indent`, each after `| `. */
function tsArms(arms: readonly unknown[], definitions: ModelSchema, indent: string): string {
  return arms.map((arm) => `\n${indent}| ${tsType(arm, definitions, indent + TS_INDENT)}`).join("");
}

/**
 * The named `$defs` entries of `inputSchema` (`namedShapesV1`) as TypeScript declarations, in
 * entry order, each commented with its description and each member with its own: what a model
 * reads where the schema names a shape. A union of several arms puts each arm on its own line.
 */
export function shapeDeclarationsV1(inputSchema: object): string {
  const definitions = (inputSchema as ModelSchema).$defs;
  if (!isSchema(definitions)) return "";
  return Object.values(definitions)
    .filter((entry): entry is ModelSchema => isSchema(entry) && typeof entry.title === "string")
    .map((entry) => {
      const arms = entry.oneOf ?? entry.anyOf;
      const body =
        Array.isArray(arms) && arms.length > 1
          ? tsArms(arms, definitions, TS_INDENT)
          : ` ${tsType(entry, definitions, "")}`;
      return `${tsComment(entry.description, "")}type ${entry.title as string} =${body};`;
    })
    .join("\n");
}

/**
 * The coded refusal of tool arguments its client's schema validator rejected: one KST_SOURCE_REQUEST_INVALID per
 * violation, `unsupported-field` for an undeclared property and `request-shape` otherwise, with the
 * argument path as `field`, at most `TOOL_ARGUMENT_DIAGNOSTICS_LIMIT_V1` of them.
 *
 * `reported` are the dotted paths the validator itself rejected (`""` for the root). The walker
 * reads the raw arguments while the validator first coerces them (`"5"` to 5, an optional `null`
 * dropped), so only violations at a reported path, an undeclared property of a reported object,
 * or below a reported non-root path are kept; when none is, every violation is. `fallback` is the
 * validator's own text, used only when no violation is located.
 */
export function toolArgumentDiagnosticsV1(
  tool: string,
  schema: unknown,
  value: unknown,
  fallback: string,
  reported: readonly string[] = [],
): { readonly diagnostics: readonly GateDiagnostic[]; readonly omittedCount: number } {
  const located = toolArgumentViolationsV1(schema, value);
  if (located.length === 0) {
    return Object.freeze({
      omittedCount: 0,
      diagnostics: Object.freeze([
        serveRegisteredDiagnosticV1({
          code: "KST_SOURCE_REQUEST_INVALID",
          fault: "user",
          message: `${tool} arguments do not match its input schema: ${fallback}`,
          repair: {
            id: "fix-source-request",
            params: { component: tool, reason: "request-shape" },
          },
        }),
      ]),
    });
  }
  const dotted = (field: string): string =>
    field
      .replace(/\[(\d+)\]/gu, ".$1")
      .replace(
        /\["((?:[^"\\]|\\.)*)"\]/gu,
        (_match, key: string) => `.${JSON.parse(`"${key}"`) as string}`,
      )
      .replace(/^\./u, "");
  const parent = (path: string): string =>
    path.includes(".") ? path.slice(0, path.lastIndexOf(".")) : "";
  const kept = located.filter((row) =>
    reported.some(
      (path) =>
        dotted(row.field) === path ||
        (row.problem === "unknown" && parent(dotted(row.field)) === path) ||
        (path !== "" && dotted(row.field).startsWith(`${path}.`)),
    ),
  );
  const violations = kept.length === 0 ? located : kept;
  const shown = violations.slice(0, TOOL_ARGUMENT_DIAGNOSTICS_LIMIT_V1);
  return Object.freeze({
    omittedCount: violations.length - shown.length,
    diagnostics: Object.freeze(
      shown.map((row) =>
        serveRegisteredDiagnosticV1({
          code: "KST_SOURCE_REQUEST_INVALID",
          fault: "user",
          message:
            row.problem === "unknown"
              ? row.expected === "omitted here"
                ? `${tool} argument ${row.field} must be omitted here`
                : row.field.includes(".") || row.field.includes("[")
                  ? `${tool} argument ${row.field} is not allowed there; allowed: ${row.expected || "nothing"}`
                  : `${tool} has no argument ${row.field}; its arguments are ${row.expected}`
              : row.problem === "missing"
                ? `${tool} argument ${row.field} is required${row.expected === "a value" ? "" : `: ${row.expected}`}`
                : `${tool} argument ${row.field || "(root)"} must be ${row.problem === "type" ? `of type ${row.expected}` : row.expected}`,
          repair: {
            id: "fix-source-request",
            params: {
              component: tool,
              reason: row.problem === "unknown" ? "unsupported-field" : "request-shape",
              ...(row.field === "" ? {} : { field: row.field }),
              expected: row.expected,
            },
          },
        }),
      ),
    ),
  });
}

function assertEmittableRequestRootsV1(
  advertised: readonly AdvertisedToolSpecV1[],
  declaredArms: RequestArmsByToolV1,
): void {
  const violations = [
    ...unemittableRequestRootViolationsV1(advertised, declaredArms).map((violation) =>
      violation.reason === "root-combinator"
        ? `${violation.tool} advertises a root ${violation.keyword}`
        : violation.reason === "grammar-not-advertised"
          ? `${violation.tool} never advertises ${violation.missing?.join(", ")}`
          : `${violation.tool} advertises a non-object root`,
    ),
  ];
  for (const { name } of advertised) {
    if (declaredArms[name] === undefined)
      violations.push(`${name} has no declared request grammar`);
  }
  if (violations.length === 0) return;
  throw new FinalAuthoringSurfaceError(
    "unemittable-request-root",
    `the tool surface advertises a request root no function-calling provider can populate: ${violations.join("; ")}`,
  );
}

function exactRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  at: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) throw new TypeError(`${at}.${key} is an extra key`);
  }
  for (const key of required) {
    if (!Object.hasOwn(record, key)) throw new TypeError(`${at}.${key} is required`);
  }
  return record;
}

function ownJson(value: unknown, at: string, seen = new Set<object>()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "object") throw new TypeError(`${at} must contain JSON values`);
  if (seen.has(value)) throw new TypeError(`${at} must not be cyclic`);
  seen.add(value);
  if (Array.isArray(value)) {
    const result = Object.freeze(
      value.map((entry, index) => ownJson(entry, `${at}[${index}]`, seen)),
    );
    seen.delete(value);
    return result;
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    result[key] = ownJson(entry, `${at}.${key}`, seen);
  }
  seen.delete(value);
  return Object.freeze(result);
}

function ownJsonRecord(value: unknown, at: string): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  return ownJson(value, at) as Readonly<Record<string, unknown>>;
}

function ownGenericRepair(
  value: unknown,
  at: string,
): {
  readonly id: string;
  readonly params?: Readonly<Record<string, unknown>>;
} {
  const input = value as Record<string, unknown>;
  const row = exactRecord(value, ["id"], Object.hasOwn(input, "params") ? ["params"] : [], at);
  if (typeof row.id !== "string" || row.id.length === 0) throw new TypeError(`${at}.id is invalid`);
  return Object.freeze({
    id: row.id,
    ...(row.params === undefined ? {} : { params: ownJsonRecord(row.params, `${at}.params`) }),
  });
}

function ownGateDiagnostic(value: unknown, at: string): GateDiagnostic {
  const optional = [
    "node",
    "file",
    "line",
    "col",
    "expected",
    "actual",
    "tsCode",
    "params",
    "repair",
  ] as const;
  const row = exactRecord(value, ["code", "fault", "message"], optional, at);
  if (
    typeof row.code !== "string" ||
    row.code.length === 0 ||
    (row.fault !== "user" && row.fault !== "system") ||
    typeof row.message !== "string"
  ) {
    throw new TypeError(`${at} identity is invalid`);
  }
  for (const key of ["node", "file", "expected", "actual"] as const) {
    if (row[key] !== undefined && typeof row[key] !== "string")
      throw new TypeError(`${at}.${key} is invalid`);
  }
  for (const key of ["line", "col", "tsCode"] as const) {
    if (row[key] !== undefined && !Number.isSafeInteger(row[key]))
      throw new TypeError(`${at}.${key} is invalid`);
  }
  const repair =
    row.repair === undefined ? undefined : ownGenericRepair(row.repair, `${at}.repair`);
  return Object.freeze({
    code: row.code,
    fault: row.fault,
    message: row.message,
    ...(row.node === undefined ? {} : { node: row.node as string }),
    ...(row.file === undefined ? {} : { file: row.file as string }),
    ...(row.line === undefined ? {} : { line: row.line as number }),
    ...(row.col === undefined ? {} : { col: row.col as number }),
    ...(row.expected === undefined ? {} : { expected: row.expected as string }),
    ...(row.actual === undefined ? {} : { actual: row.actual as string }),
    ...(row.tsCode === undefined ? {} : { tsCode: row.tsCode as number }),
    ...(row.params === undefined ? {} : { params: ownJsonRecord(row.params, `${at}.params`) }),
    ...(repair === undefined ? {} : { repair }),
  });
}

/** Registered alternative repair ids (docs/specs/diagnostics.md) a producer may select per reason. */
const ALTERNATIVE_REPAIRS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  // Catalog rows: each repair names the tool call that makes it, a template instance's or an assembly's.
  KST_TEMPLATE_VERSION_UNAVAILABLE: Object.freeze([
    "rebind-catalog-instance",
    "detach-catalog-instance",
    "upgrade-assembly",
    "detach-assembly",
  ]),
  KST_ASSEMBLY_PART_MISSING: Object.freeze(["skip-assembly-part"]),
  KST_REMOVAL_LEAVES_DEPENDENTS: Object.freeze(["remove-assembly"]),
  KST_ASSEMBLY_RECORD_MISSING: Object.freeze(["detach-assembly", "reread-catalog-instances"]),
  KST_ASSEMBLY_SHARED_PARAM_SLOT: Object.freeze(["override-assembly-part"]),
});

/** Re-own one producer diagnostic against the served registry contract. */
export function serveRegisteredDiagnosticV1(value: unknown): GateDiagnostic {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("authored result diagnostic must be an object");
  }
  const input = value as Record<string, unknown>;
  if (
    typeof input.code !== "string" ||
    input.code.length === 0 ||
    (input.fault !== "user" && input.fault !== "system") ||
    typeof input.message !== "string"
  ) {
    throw new TypeError("authored result diagnostic identity is invalid");
  }
  const contract = registeredDiagnosticContract(input.code);
  if (contract === undefined)
    throw new TypeError(`authored result diagnostic ${input.code} is not registered`);
  const suppliedRepair =
    input.repair === undefined
      ? undefined
      : ownGenericRepair(input.repair, "authored result diagnostic.repair");
  let repairId = contract.repairId;
  // Rows that register alternative repairs per reason or object: keep the producer's choice.
  const alternatives = ALTERNATIVE_REPAIRS[input.code];
  if (
    alternatives !== undefined &&
    suppliedRepair !== undefined &&
    alternatives.includes(suppliedRepair.id)
  )
    repairId = suppliedRepair.id;
  if (
    input.code === "KST_UNRESOLVED_IDENTIFIER" ||
    input.code === "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE" ||
    input.code === "KST_DUPLICATE_DECLARATION" ||
    input.code === "KST_RESERVED_WORD_REFERENCE" ||
    input.code === "KST_DUPLICATE_TYPE_NAME" ||
    (input.code === "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED" &&
      suppliedRepair?.id === "supply-template-slot")
  ) {
    if (
      repairId === null ||
      suppliedRepair === undefined ||
      !matchesRegisteredDiagnosticRepair(input.code, repairId, suppliedRepair)
    ) {
      throw new TypeError(
        `authored result diagnostic ${input.code} repair does not match contract`,
      );
    }
    repairId = suppliedRepair.id;
  }
  const repairParams = suppliedRepair?.params;
  return ownGateDiagnostic(
    {
      code: input.code,
      fault: contract.fault,
      message: input.message,
      ...Object.fromEntries(
        ["node", "file", "line", "col", "expected", "actual", "tsCode", "params"]
          .filter((key) => input[key] !== undefined)
          .map((key) => [key, input[key]]),
      ),
      ...(repairId === null
        ? {}
        : {
            repair: Object.freeze({
              id: repairId,
              ...(repairParams === undefined ? {} : { params: repairParams }),
            }),
          }),
    },
    "authored result diagnostic",
  );
}

const DIAGNOSTIC_CODE = /^KST_[A-Z0-9_]+$/;

/** Convert one escaped failure into the registered diagnostic carrier. */
export function codedDiagnosticFrom(error: unknown, at: string): GateDiagnostic {
  if (error instanceof Error) {
    const carrier = error as Error & {
      code?: unknown;
      fault?: unknown;
      repair?: unknown;
      node?: unknown;
    };
    if (
      typeof carrier.code === "string" &&
      DIAGNOSTIC_CODE.test(carrier.code) &&
      (carrier.fault === "user" || carrier.fault === "system")
    ) {
      return Object.freeze({
        code: carrier.code,
        fault: carrier.fault,
        message: carrier.message,
        ...(typeof carrier.node === "string" ? { node: carrier.node } : {}),
        ...(carrier.repair === undefined
          ? {}
          : { repair: carrier.repair as GateDiagnostic["repair"] }),
      });
    }
  }
  const reason = error instanceof Error ? error.message : String(error);
  return Object.freeze({
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    message: `revision-1 ${at} failed: ${reason}`,
    repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({ reason }) }),
  });
}

/** Construct one exact advertised/implemented final protocol surface. */
export function createProtocolToolSurfaceV1(
  tools: Record<
    string,
    (
      args: Record<string, unknown>,
      context: ToolInvocationContextV1,
      signal?: AbortSignal,
    ) => Promise<unknown>
  >,
  advertised: readonly AdvertisedToolSpecV1[],
  expectedNames: readonly string[],
  declaredArms: RequestArmsByToolV1,
  options?: { readonly forwardCallSignal?: boolean },
): ToolSurface {
  const implemented = Object.keys(tools).sort();
  const advertisedNames = advertised.map((spec) => spec.name).sort();
  const expected = [...expectedNames].sort();
  assertEmittableRequestRootsV1(advertised, declaredArms);
  for (const [what, names] of [
    ["implemented", implemented],
    ["advertised", advertisedNames],
  ] as const) {
    if (names.length !== expected.length || names.some((name, at) => name !== expected[at])) {
      throw new FinalAuthoringSurfaceError(
        "tool-roster-mismatch",
        `${what} tools ${JSON.stringify(names)} are not the dispatchable roster ${JSON.stringify(expected)}`,
      );
    }
  }
  const byName = Object.freeze({ ...tools });
  return Object.freeze({
    specs: advertised,
    has: (name: string) => Object.hasOwn(byName, name),
    call: (
      name: string,
      args: Record<string, unknown>,
      context: ToolInvocationContextV1,
      signal?: AbortSignal,
    ) => {
      if (!Object.hasOwn(byName, name)) {
        throw new FinalAuthoringSurfaceError(
          "tool-roster-mismatch",
          `surface does not serve tool ${JSON.stringify(name)}`,
        );
      }
      return options?.forwardCallSignal === true
        ? byName[name]!(args, context, signal)
        : byName[name]!(args, context);
    },
  });
}
