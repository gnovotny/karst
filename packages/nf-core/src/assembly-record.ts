import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { Assembly, Module } from "./generated/nodes.gen";
import type { NormNodeOf } from "./generated/kinds.gen";
import {
  canonicalInstanceJsonV1,
  isAssemblyIdV1,
  isInstanceIdV1,
  isJsonObject,
  jsonIsLossless,
} from "./instance-record";
import type { JsonValue } from "./json-value";
import { IrError, type NormNode } from "./node";
import { makeNode } from "./schema/build";
import type { NodeLike } from "./schema/node-family";

export const ASSEMBLY_PART_STATES_V1 = [
  "present",
  "off",
  "skipped",
  "detached",
  "borrowed",
] as const;
export type AssemblyPartStateV1 = (typeof ASSEMBLY_PART_STATES_V1)[number];

export interface AssemblyPartV1 {
  readonly state: AssemblyPartStateV1;
  /** The template instance that occupies the part; required while `present`, absent while `borrowed`. */
  readonly instance?: string;
  /** Stored placement; its shape is owned by blueprint placement. Absent while `borrowed`. */
  readonly placement?: Readonly<Record<string, JsonValue>>;
}

/** The module-owned assembly record; its module's code is not its member. */
export interface AssemblyRecordV1 {
  readonly id: string;
  /** Provenance: the blueprint definition and its pinned version. */
  readonly blueprint: { readonly name: string; readonly version: string };
  readonly params: Readonly<Record<string, JsonValue>>;
  /** The one membership map: part key to its state, template instance and stored placement. */
  readonly parts: Readonly<Record<string, AssemblyPartV1>>;
  /** Each `borrowed` part's reused collection, by part key. */
  readonly borrowed: Readonly<Record<string, string>>;
  readonly seal: string;
}

/** The field a malformed record fails at, in checking order. */
export type AssemblyRecordFaultV1 =
  | "shape"
  | "json"
  | "id"
  | "blueprint"
  | "params"
  | "parts"
  | "borrowed"
  | "seal";

export { isAssemblyIdV1 };

const FIELDS = ["id", "blueprint", "params", "parts", "borrowed", "seal"];

function partIsWellFormed(part: JsonValue): part is Readonly<Record<string, JsonValue>> {
  if (
    !isJsonObject(part) ||
    Object.keys(part).some((key) => key !== "state" && key !== "instance" && key !== "placement")
  )
    return false;
  if (!(ASSEMBLY_PART_STATES_V1 as readonly JsonValue[]).includes(part.state!)) return false;
  if (
    part.instance !== undefined &&
    !(typeof part.instance === "string" && isInstanceIdV1(part.instance))
  )
    return false;
  if (part.placement !== undefined && !isJsonObject(part.placement)) return false;
  if (part.state === "present") return part.instance !== undefined;
  return part.state !== "borrowed" || (part.instance === undefined && part.placement === undefined);
}

/**
 * Structural check shared by lowering, NF validation and operations: exactly the six fields, each
 * part well formed, one part per template instance, and `borrowed` naming exactly the `borrowed`
 * parts. The seal's value is not compared here; a record whose seal differs reads `diverged`.
 */
export function assemblyRecordFaultV1(value: unknown): AssemblyRecordFaultV1 | undefined {
  if (
    !isJsonObject(value) ||
    Object.keys(value).length !== FIELDS.length ||
    FIELDS.some((key) => !Object.hasOwn(value, key))
  )
    return "shape";
  if (!jsonIsLossless(value)) return "json";
  if (typeof value.id !== "string" || !isAssemblyIdV1(value.id)) return "id";
  const blueprint = value.blueprint;
  if (
    !isJsonObject(blueprint) ||
    Object.keys(blueprint).length !== 2 ||
    typeof blueprint.name !== "string" ||
    blueprint.name.length === 0 ||
    typeof blueprint.version !== "string" ||
    !isCanonicalId("v:", blueprint.version)
  )
    return "blueprint";
  if (!isJsonObject(value.params)) return "params";
  if (!isJsonObject(value.parts)) return "parts";
  const instances = new Set<string>();
  const borrowing: string[] = [];
  for (const [key, part] of Object.entries(value.parts)) {
    if (key.length === 0 || !partIsWellFormed(part)) return "parts";
    if (part.state === "borrowed") borrowing.push(key);
    if (typeof part.instance !== "string") continue;
    if (instances.has(part.instance)) return "parts";
    instances.add(part.instance);
  }
  const borrowed = value.borrowed;
  if (
    !isJsonObject(borrowed) ||
    Object.keys(borrowed).length !== borrowing.length ||
    borrowing.some((key) => typeof borrowed[key] !== "string" || borrowed[key].length === 0)
  )
    return "borrowed";
  return typeof value.seal === "string" && isCanonicalId("b3:", value.seal) ? undefined : "seal";
}

export const isAssemblyRecordV1 = (value: unknown): value is AssemblyRecordV1 =>
  assemblyRecordFaultV1(value) === undefined;

/** The seal of a record's other fields. The id is covered: backlinks name it. */
export function assemblyRecordSealV1(record: Omit<AssemblyRecordV1, "seal">): string {
  const { id, blueprint, params, parts, borrowed } = record;
  return hashCanonicalId(
    "b3:",
    new TextEncoder().encode(
      `catalog-assembly-seal-v1\0${canonicalInstanceJsonV1({
        id,
        blueprint,
        params,
        parts,
        borrowed,
      } as unknown as JsonValue)}`,
    ),
  );
}

const dataOf = (record: AssemblyRecordV1): string =>
  canonicalInstanceJsonV1({
    params: record.params,
    parts: record.parts,
    borrowed: record.borrowed,
  } as unknown as JsonValue);

export function assemblyRecordAtomsV1(record: AssemblyRecordV1): readonly string[] {
  if (!isAssemblyRecordV1(record))
    throw new IrError("KST_ASSEMBLY_RECORD_INVALID", "malformed assembly record");
  return [record.id, record.blueprint.name, record.blueprint.version, record.seal, dataOf(record)];
}

export function assemblyRecordFromNodeV1(node: NormNodeOf<"Assembly">): AssemblyRecordV1 {
  let data: unknown;
  try {
    data = JSON.parse(Assembly.data(node));
  } catch {
    throw new IrError("KST_ASSEMBLY_RECORD_INVALID", "malformed assembly JSON");
  }
  if (
    !isJsonObject(data) ||
    Object.keys(data).some((key) => key !== "params" && key !== "parts" && key !== "borrowed")
  ) {
    throw new IrError("KST_ASSEMBLY_RECORD_INVALID", "malformed assembly data");
  }
  const record = {
    ...data,
    id: Assembly.id(node),
    blueprint: { name: Assembly.blueprint(node), version: Assembly.version(node) },
    seal: Assembly.seal(node),
  };
  if (!isAssemblyRecordV1(record))
    throw new IrError("KST_ASSEMBLY_RECORD_INVALID", "malformed assembly record");
  if (dataOf(record) !== Assembly.data(node))
    throw new IrError("KST_ASSEMBLY_RECORD_INVALID", "assembly JSON is not canonical");
  return record;
}

/** The record node of a module root: its last statement, when that is an `Assembly`. */
export function assemblyRecordNodeV1<N extends NodeLike>(
  module: N,
): (N["children"][number] & { readonly kind: "Assembly" }) | undefined {
  if (!Module.is(module))
    throw new IrError("KST_MALFORMED_WIRE_INPUT", `expected a Module root, got ${module.kind}`);
  const count = Module.statementCount(module);
  const last = count === 0 ? undefined : Module.statement(module, count - 1);
  return last !== undefined && Assembly.is(last) ? last : undefined;
}

/** The statements of a module root without its assembly record; list indexes are unchanged. */
export function moduleCodeStatementsV1<N extends NodeLike>(
  module: N,
): readonly N["children"][number][] {
  const statements = Module.is(module) ? Module.statements(module) : [];
  return assemblyRecordNodeV1(module) === undefined ? statements : statements.slice(0, -1);
}

/** A module's assembly record, or undefined when it holds none. */
export function assemblyRecordOfModuleV1(module: NormNode): AssemblyRecordV1 | undefined {
  const node = assemblyRecordNodeV1(module);
  return node === undefined ? undefined : assemblyRecordFromNodeV1(node);
}

/**
 * The module with `record` as its assembly record: set, replaced, or removed without one. Every
 * other statement keeps its index, so source tables of the module's code stay valid. `code`
 * replaces those other statements; the module's own atoms stay.
 */
export function withAssemblyRecordV1(
  module: NormNode,
  record: AssemblyRecordV1 | undefined,
  code: readonly NormNode[] = moduleCodeStatementsV1(module),
): NormNodeOf<"Module"> {
  return makeNode(
    "Module",
    module.atoms,
    record === undefined
      ? code
      : [...code, makeNode("Assembly", assemblyRecordAtomsV1(record), [])],
  );
}
