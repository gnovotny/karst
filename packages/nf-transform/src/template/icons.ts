/**
 * Icon fills. A template type `LucideIcon`, imported from `karst/templates`, marks a position
 * whose fill is a Lucide icon name such as `"house"`. The fill writes the default import
 * `import HouseIcon from "@lucide/solid/icons/house"` and the identifier `HouseIcon` in the name's
 * place. Recognition is by the binding: a type named `LucideIcon` from elsewhere is an ordinary
 * type. The slot fact stays `opaque`; its type node says where the icons are.
 */
import { mapChildren, type ImportTargetV1, type NodeLike, type TypeFact } from "@karst/nf-core";
import {
  ArrayType,
  ObjectType,
  PropertySig,
  TypeKeyword,
  TypeOperator,
  TypeRef,
  UnionType,
} from "@karst/nf-core/nodes";
import { withChildren, type Plain } from "../nf-operations/tree";

const TEMPLATES_SPECIFIER = "karst/templates";
const ICON_EXPORT = "LucideIcon";

/** A Lucide icon name's spelling: lower-case words and digits joined by `-`. */
const LUCIDE_ICON_NAME_V1 = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** The locals bound to `LucideIcon` of `karst/templates` among import rows, aliases included. */
export function templateIconLocalsV1(
  rows: Iterable<{
    readonly target: ImportTargetV1;
    readonly imported: string;
    readonly local: string;
  }>,
): ReadonlySet<string> {
  const locals = new Set<string>();
  for (const row of rows)
    if (
      row.target.kind === "package" &&
      row.target.target === TEMPLATES_SPECIFIER &&
      row.imported === ICON_EXPORT
    )
      locals.add(row.local);
  return locals;
}

/** Whether `type` is a plain reference to one of the icon `locals`. */
function templateIconTypeV1(type: NodeLike | undefined, locals: ReadonlySet<string>): boolean {
  return (
    type !== undefined &&
    TypeRef.is(type) &&
    TypeRef.argCount(type as never) === 0 &&
    TypeRef.segmentCount(type as never) === 1 &&
    locals.has(TypeRef.segment(type as never, 0))
  );
}

/** Whether a template fact (a row-key member's, without its `optional`) is an icon. */
export function templateIconFactV1(fact: TypeFact, locals: ReadonlySet<string>): boolean {
  return fact.kind === "opaque" && templateIconTypeV1(fact.type, locals);
}

/** The icon names a fill accepts, and older names to the name each is now. */
export interface LucideIconNamesV1 {
  readonly names: ReadonlySet<string>;
  readonly renames: Readonly<Record<string, string>>;
}

/**
 * Why `value` is not an icon name in `icons`; undefined when it is one. Without `icons` only the
 * spelling is checked.
 */
export function lucideIconRefusalV1(value: unknown, icons?: LucideIconNamesV1): string | undefined {
  if (
    typeof value === "string" &&
    LUCIDE_ICON_NAME_V1.test(value) &&
    (icons === undefined || icons.names.has(value))
  )
    return undefined;
  const current =
    typeof value === "string" && icons !== undefined && Object.hasOwn(icons.renames, value)
      ? icons.renames[value]
      : undefined;
  const now = current === undefined ? "" : `; it is now ${JSON.stringify(current)}`;
  return `${JSON.stringify(value)} is not a Lucide icon name${now}`;
}

/** The local a fill binds icon `name` to: `arrow-down-0-1` is `ArrowDown01Icon`. */
export function lucideIconLocalV1(name: string): string {
  return `${name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("")}Icon`;
}

/** The module whose default export is icon `name`. */
export function lucideIconSpecifierV1(name: string): string {
  return `@lucide/solid/icons/${name}`;
}

/** The one member of a union other than `null` and `undefined`, if there is exactly one. */
function soleMember(type: NodeLike): NodeLike | undefined {
  const rest = (UnionType.members(type as never) as readonly NodeLike[]).filter(
    (member) =>
      !(
        TypeKeyword.is(member) &&
        (TypeKeyword.keyword(member as never) === "null" ||
          TypeKeyword.keyword(member as never) === "undefined")
      ),
  );
  return rest.length === 1 ? rest[0] : undefined;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Where a fill reaches icons: through object members, array elements, `readonly` and a union whose
 * only member besides `null` and `undefined` holds them. `templateIconValuesV1` and
 * `templateIconNamesTypeV1` follow exactly these forms, so an icon elsewhere in a type stays a
 * reference that no plain-data check accepts.
 */
export function templateIconValuesV1(
  type: NodeLike,
  value: unknown,
  locals: ReadonlySet<string>,
  path: readonly (string | number)[] = [],
): { readonly path: readonly (string | number)[]; readonly value: unknown }[] {
  if (templateIconTypeV1(type, locals)) return [{ path, value }];
  if (TypeOperator.is(type) && TypeOperator.op(type as never) === "readonly")
    return templateIconValuesV1(TypeOperator.type(type as never), value, locals, path);
  if (UnionType.is(type)) {
    const sole = value === null || value === undefined ? undefined : soleMember(type);
    return sole === undefined ? [] : templateIconValuesV1(sole, value, locals, path);
  }
  if (ArrayType.is(type) && Array.isArray(value))
    return value.flatMap((item, index) =>
      templateIconValuesV1(ArrayType.element(type as never), item, locals, [...path, index]),
    );
  if (ObjectType.is(type) && isRecord(value))
    return (ObjectType.members(type as never) as readonly NodeLike[]).flatMap((member) => {
      if (!PropertySig.is(member)) return [];
      const name: string = PropertySig.name(member as never);
      const memberType: NodeLike | undefined = PropertySig.type(member as never);
      return memberType === undefined || !Object.hasOwn(value, name)
        ? []
        : templateIconValuesV1(memberType, value[name], locals, [...path, name]);
    });
  return [];
}

/** `type` with the icons `templateIconValuesV1` reaches typed `string`, to check names as data. */
export function templateIconNamesTypeV1(type: Plain, locals: ReadonlySet<string>): Plain {
  const map = (node: Plain): Plain => {
    if (templateIconTypeV1(node, locals))
      return { kind: "TypeKeyword", atoms: ["string"], children: [] };
    const descends =
      (TypeOperator.is(node) && TypeOperator.op(node as never) === "readonly") ||
      (UnionType.is(node) && soleMember(node) !== undefined) ||
      ArrayType.is(node) ||
      ObjectType.is(node) ||
      PropertySig.is(node);
    return descends ? withChildren(node, mapChildren(node, map)) : node;
  };
  return map(type);
}
