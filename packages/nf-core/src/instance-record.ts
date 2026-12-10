import { isCanonicalId, hashCanonicalId, idToDigest } from "@karst/crypto";
import { Instance, InstanceMember } from "./generated/nodes.gen";
import { METADATA_CHILD_MASK } from "./generated/shape.gen";
import type { NormNode } from "./node";
import type { NormNodeOf } from "./generated/kinds.gen";
import { idPayload } from "./payload";
import { IrError } from "./node";
import { makeNode, nodeOf } from "./schema/build";
import { childAt, childCount, mapChildren } from "./schema/walk";
import { isJoinedRelativePath } from "./import-target";
import { isIdentAtom } from "./schema/atom-grammar";
import type { JsonValue } from "./json-value";

/** The source-carried record; executable code remains the NF declaration that owns it. */
export interface InstanceRecordV1 {
  readonly id: string;
  readonly item: string;
  readonly version: string;
  readonly seal: string;
  readonly fills: Readonly<Record<string, JsonValue>>;
  readonly overrides?: Readonly<Record<string, JsonValue>>;
  /** Assembly parts only: the backlink to the assembly record that lists this instance. */
  readonly assembly?: { readonly id: string; readonly part: string };
  /**
   * The private names a fill chose that differ from their template spelling, so a refill keeps
   * them: by member address `<key>/<use>` (`root/0` for the root), each template binder's
   * name in the code. A binder is keyed by its template name, or `<name>@<n>` for the nth binder
   * of that name in the template's pre-order (n >= 2). `TEMPLATE_PROPS_PARAMETER_V1` keys a
   * declared member's added props parameter.
   */
  readonly privateNames?: TemplatePrivateNamesV1;
  /**
   * Where the fill that wrote this record printed each literal string fill (`FilledTemplate.prints`).
   * Absent after a merge that kept hand edits: the code is not the fill's, so no path names its
   * nodes. Valid only while the instance reads `clean`.
   */
  readonly prints?: TemplatePrintsV1;
}

/** How a literal string fill shows at one place (catalog spec, Filling). */
export type TemplatePrintKindV1 = "text" | "prop" | "expression" | "formatted";

/** One place a slot's literal string prints: its path in the member declaration. */
export interface TemplatePrintPlaceV1 {
  /** Slot id; a child template's slot is `<parent slot>/<child slot>`, a list item's `<slot>[<n>]/…`. */
  readonly slot: string;
  readonly path: readonly number[];
  readonly kind: TemplatePrintKindV1;
}

/** A fill's prints: places by member address `<key>/<use>`, and the slots the code compares. */
export interface TemplatePrintsV1 {
  readonly places: Readonly<Record<string, readonly TemplatePrintPlaceV1[]>>;
  /** Slots a comparison or `switch` reads, sorted: changing one changes more than text. */
  readonly decides: readonly string[];
}

const PRINT_KINDS: readonly string[] = ["text", "prop", "expression", "formatted"];

/** Member addresses of non-empty place lists, each place a slot, a path and a kind; sorted unique `decides`. */
export function isTemplatePrintsV1(value: unknown): value is TemplatePrintsV1 {
  if (!object(value) || Object.keys(value).length !== 2) return false;
  const { places, decides } = value;
  return (
    object(places) &&
    Object.entries(places).every(
      ([address, rows]) =>
        isMemberAddress(address) &&
        Array.isArray(rows) &&
        rows.length > 0 &&
        rows.every(
          (row) =>
            object(row) &&
            Object.keys(row).length === 3 &&
            typeof row.slot === "string" &&
            row.slot.length > 0 &&
            Array.isArray(row.path) &&
            row.path.every((step) => Number.isSafeInteger(step) && (step as number) >= 0) &&
            typeof row.kind === "string" &&
            PRINT_KINDS.includes(row.kind),
        ),
    ) &&
    Array.isArray(decides) &&
    decides.every(
      (slot, at) =>
        typeof slot === "string" && slot.length > 0 && (at === 0 || decides[at - 1]! < slot),
    )
  );
}

/** Private binding names by member address `<key>/<use>`, then template binder (`name` or `name@n`). */
export type TemplatePrivateNamesV1 = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** The `privateNames` key of the props parameter a fill adds to a declared member; no template binding spells it. */
export const TEMPLATE_PROPS_PARAMETER_V1 = "(props)";

const isMemberAddress = (value: string): boolean => {
  const slash = value.indexOf("/");
  return (
    slash > 0 &&
    isInstanceMemberKeyV1(value.slice(0, slash)) &&
    isInstanceUseV1(value.slice(slash + 1))
  );
};

const isBinderKey = (value: string): boolean => {
  const at = value.indexOf("@");
  if (at < 0) return isIdentAtom(value);
  const ordinal = value.slice(at + 1);
  return (
    isIdentAtom(value.slice(0, at)) &&
    /^[1-9][0-9]*$/u.test(ordinal) &&
    Number(ordinal) >= 2 &&
    Number.isSafeInteger(Number(ordinal))
  );
};

/** Non-empty address maps of non-empty binding maps, every name an identifier. */
export function isTemplatePrivateNamesV1(value: unknown): value is TemplatePrivateNamesV1 {
  return (
    object(value) &&
    Object.entries(value).every(
      ([address, names]) =>
        isMemberAddress(address) &&
        object(names) &&
        Object.keys(names).length > 0 &&
        Object.entries(names).every(
          ([binding, name]) =>
            (binding === TEMPLATE_PROPS_PARAMETER_V1 || isBinderKey(binding)) &&
            typeof name === "string" &&
            isIdentAtom(name),
        ),
    )
  );
}

export const isInstanceIdV1 = (value: string): boolean => /^i:[a-z0-9]+$/u.test(value);
export const isAssemblyIdV1 = (value: string): boolean => /^a:[a-z0-9]+$/u.test(value);
export const isInstanceMemberKeyV1 = (value: string): boolean =>
  value === "root" || /^c:[a-z0-9]+$/u.test(value);
export const isInstanceUseV1 = (value: string): boolean =>
  /^(?:0|[1-9][0-9]*)$/u.test(value) && Number.isSafeInteger(Number(value));
export const isCatalogItemReferenceV1 = (value: string): boolean => {
  if (value.startsWith("library:")) return isIdentAtom(value.slice(8));
  if (!value.startsWith("project:")) return false;
  const hash = value.lastIndexOf("#");
  return (
    hash > 8 && isJoinedRelativePath(value.slice(8, hash)) && isIdentAtom(value.slice(hash + 1))
  );
};
/** A catalog item reference (`library:<Name>`, `project:<path>#<export>`) as a request's `template`. */
export function catalogItemTemplateV1(item: string): Readonly<Record<string, JsonValue>> {
  const hash = item.lastIndexOf("#");
  return item.startsWith("library:")
    ? { library: item.slice(8) }
    : { project: { path: item.slice(8, hash), export: item.slice(hash + 1) } };
}

/** Stable object-key ordering, also used by the marker printer and integrity input. */
export function canonicalInstanceJsonV1(value: JsonValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalInstanceJsonV1).join(",")}]`;
  const record = value as Readonly<Record<string, JsonValue>>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalInstanceJsonV1(record[key]!)}`)
    .join(",")}}`;
}

/** A plain JSON object. Shared with the assembly record codec. */
export const isJsonObject = (value: unknown): value is Readonly<Record<string, JsonValue>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const object = isJsonObject;

/** Child records are checked at fill-tree boundaries; literal JSON is never a child record. */
function fillsAreWellFormed(fills: Readonly<Record<string, JsonValue>>): boolean {
  const child = (value: JsonValue): boolean =>
    object(value) &&
    typeof value.item === "string" &&
    isCatalogItemReferenceV1(value.item) &&
    typeof value.key === "string" &&
    /^c:[a-z0-9]+$/u.test(value.key) &&
    typeof value.version === "string" &&
    isCanonicalId("v:", value.version) &&
    object(value.fills) &&
    fillsAreWellFormed(value.fills);
  for (const value of Object.values(fills)) {
    if (!object(value)) continue;
    if (value.kind === "child-template" && !child(value)) return false;
    if (value.kind === "child-list" && (!Array.isArray(value.items) || !value.items.every(child)))
      return false;
  }
  return true;
}

/** JSON that prints and parses back to itself. Shared with the assembly record codec. */
export const jsonIsLossless = (value: unknown): boolean => {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (Array.isArray(value)) return value.every(jsonIsLossless);
  return object(value) && Object.values(value).every(jsonIsLossless);
};

/** JSON shape check shared by lowering and local NF validation. */
export function isInstanceRecordV1(value: unknown): value is InstanceRecordV1 {
  if (
    !object(value) ||
    !jsonIsLossless(value) ||
    Object.keys(value).some((key) => !RECORD_KEYS.includes(key))
  )
    return false;
  if (
    typeof value.id !== "string" ||
    !isInstanceIdV1(value.id) ||
    typeof value.item !== "string" ||
    !isCatalogItemReferenceV1(value.item) ||
    typeof value.version !== "string" ||
    !isCanonicalId("v:", value.version) ||
    typeof value.seal !== "string" ||
    !isCanonicalId("b3:", value.seal) ||
    !object(value.fills) ||
    !fillsAreWellFormed(value.fills)
  )
    return false;
  if (value.overrides !== undefined && !overridesAreWellFormed(value.overrides)) return false;
  if (
    value.privateNames !== undefined &&
    (!isTemplatePrivateNamesV1(value.privateNames) || Object.keys(value.privateNames).length === 0)
  )
    return false;
  if (value.prints !== undefined && !isTemplatePrintsV1(value.prints)) return false;
  return value.assembly === undefined || assemblyIsWellFormed(value.assembly);
}

const RECORD_KEYS: readonly string[] = [
  "id",
  "item",
  "version",
  "seal",
  "fills",
  "overrides",
  "assembly",
  "privateNames",
  "prints",
];
/** The record fields its marker's JSON carries. */
const DATA_KEYS: readonly string[] = ["fills", "overrides", "assembly", "privateNames", "prints"];

/** Address `root/<slot>` or `<child key>/<slot>` to exactly `{base?, value}`. */
function overridesAreWellFormed(overrides: JsonValue): boolean {
  if (!object(overrides)) return false;
  return Object.entries(overrides).every(([address, entry]) => {
    const slash = address.indexOf("/");
    return (
      slash > 0 &&
      isInstanceMemberKeyV1(address.slice(0, slash)) &&
      isIdentAtom(address.slice(slash + 1)) &&
      object(entry) &&
      Object.hasOwn(entry, "value") &&
      Object.keys(entry).every((key) => key === "base" || key === "value")
    );
  });
}

/** Exactly `{id, part}`: shared parameters and blueprint provenance live on the assembly record. */
function assemblyIsWellFormed(assembly: JsonValue): boolean {
  return (
    object(assembly) &&
    Object.keys(assembly).length === 2 &&
    typeof assembly.id === "string" &&
    isAssemblyIdV1(assembly.id) &&
    typeof assembly.part === "string" &&
    assembly.part.length > 0
  );
}

export function instanceRecordAtomsV1(record: InstanceRecordV1): readonly string[] {
  if (!isInstanceRecordV1(record))
    throw new IrError("KST_TEMPLATE_INSTANCE_MARKER_INVALID", "malformed catalog instance record");
  const data = {
    fills: record.fills,
    ...(record.overrides === undefined ? {} : { overrides: record.overrides }),
    ...(record.assembly === undefined ? {} : { assembly: record.assembly }),
    ...(record.privateNames === undefined ? {} : { privateNames: record.privateNames }),
    ...(record.prints === undefined ? {} : { prints: record.prints }),
  };
  return [
    record.id,
    record.item,
    record.version,
    record.seal,
    ...(Object.keys(record.fills).length === 0 &&
    record.overrides === undefined &&
    record.assembly === undefined &&
    record.privateNames === undefined &&
    record.prints === undefined
      ? []
      : [canonicalInstanceJsonV1(data as unknown as JsonValue)]),
  ];
}

export function instanceRecordFromNodeV1(marker: NormNodeOf<"Instance">): InstanceRecordV1 {
  let data: unknown;
  try {
    data = Instance.data(marker) === undefined ? { fills: {} } : JSON.parse(Instance.data(marker)!);
  } catch {
    throw new IrError("KST_TEMPLATE_INSTANCE_MARKER_INVALID", "malformed instance JSON");
  }
  if (!object(data) || Object.keys(data).some((key) => !DATA_KEYS.includes(key)))
    throw new IrError("KST_TEMPLATE_INSTANCE_MARKER_INVALID", "malformed instance data");
  const record = {
    ...data,
    id: Instance.id(marker),
    item: Instance.item(marker),
    version: Instance.version(marker),
    seal: Instance.seal(marker),
  };
  if (!isInstanceRecordV1(record))
    throw new IrError("KST_TEMPLATE_INSTANCE_MARKER_INVALID", "malformed catalog instance record");
  if (
    Instance.data(marker) !== undefined &&
    canonicalInstanceJsonV1(data) !== Instance.data(marker)
  )
    throw new IrError("KST_TEMPLATE_INSTANCE_MARKER_INVALID", "instance JSON is not canonical");
  if (instanceRecordAtomsV1(record).length > 4 !== (Instance.data(marker) !== undefined))
    throw new IrError("KST_TEMPLATE_INSTANCE_MARKER_INVALID", "empty instance data must be absent");
  return record;
}

/** Declaration marker accessor, using the schema's metadata field position. */
export function instanceMetadataV1(
  node: NormNode,
): NormNodeOf<"Instance" | "InstanceMember"> | undefined {
  const mask = METADATA_CHILD_MASK[node.kind];
  if (mask === 0) return undefined;
  const index = 31 - Math.clz32(mask);
  const marker = childAt(node, index);
  return marker !== undefined && (Instance.is(marker) || InstanceMember.is(marker))
    ? marker
    : undefined;
}

/** Rebuild only the declaration; export flags remain identity-bearing. */
export function withInstanceMetadataV1(
  node: NormNode,
  marker?: NormNodeOf<"Instance" | "InstanceMember">,
): NormNode {
  const mask = METADATA_CHILD_MASK[node.kind];
  if (mask === 0)
    throw new IrError(
      "KST_TEMPLATE_INSTANCE_MARKER_INVALID",
      `${node.kind} cannot own a catalog instance`,
    );
  const index = 31 - Math.clz32(mask);
  if (childCount(node) !== index + 1)
    throw new IrError(
      "KST_TEMPLATE_INSTANCE_MARKER_INVALID",
      `malformed ${node.kind} metadata field`,
    );
  const rebuilt = makeNode(
    node.kind,
    node.atoms,
    mapChildren(node, (child, at) =>
      at === index ? (marker ?? makeNode("Missing", [], [])) : child,
    ),
  );
  if (node.exported !== true && node.defaultExport !== true) return rebuilt;
  const atoms = [
    ...rebuilt.atoms,
    ...(node.exported === true ? ["export"] : []),
    ...(node.defaultExport === true ? ["export-default"] : []),
  ];
  const id = hashCanonicalId(
    "b3:",
    idPayload(
      rebuilt.kind,
      atoms,
      mapChildren(rebuilt, (child) => idToDigest(child.id)),
    ),
  );
  return nodeOf({
    ...rebuilt,
    id,
    ...(node.exported === true ? { exported: true } : {}),
    ...(node.defaultExport === true ? { defaultExport: true } : {}),
  });
}
