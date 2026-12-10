/**
 * References and folding in an `application_write` batch. Before planning,
 * an entry that changes or tags what an earlier create makes is merged into that create, and every
 * reference to an `area.create` is named by its slug. What a create makes is known only once the
 * planner has placed it, so the other references (a collection, an instance root, an assembly
 * part) resolve then, against what the creates before it made.
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import {
  applicationRefRefusalV1,
  type ApplicationOperationV1,
  type ApplicationRefRefusalReasonV1,
  type ApplicationRefV1,
  type ApplicationUpdateChangesV1,
} from "@karst/authoring-surface/application-projection-contract";

/**
 * A reference value: an object with its own `ref` field. A site address `{rosterId, ref}`, which a
 * JSX placement's decoded parent is, has one too and is not a reference.
 */
export const isApplicationRefV1 = (value: unknown): value is ApplicationRefV1 =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.hasOwn(value, "ref") &&
  !Object.hasOwn(value, "rosterId");

const CREATES: readonly string[] = ["collection.create", "instance.create", "assembly.create"];
/** A create entry: the entries a reference can name besides `area.create`. */
export type ApplicationCreateEntryV1 = Extract<
  ApplicationOperationV1,
  { readonly kind: "collection.create" | "instance.create" | "assembly.create" }
>;

/** KST_APPLICATION_REFERENCE_UNRESOLVED for the reference at `field` of entry `index`. */
export function applicationRefDiagnosticV1(
  reason: ApplicationRefRefusalReasonV1,
  message: string,
  index: number,
  field: string,
  ref: ApplicationRefV1,
): GateDiagnostic {
  const error = applicationRefRefusalV1(reason, message, {
    index,
    field,
    ref: ref.ref,
    ...(ref.key === undefined ? {} : { key: ref.key }),
    ...(ref.part === undefined ? {} : { part: ref.part }),
  }) as Error & GateDiagnostic;
  return { code: error.code, fault: error.fault, message: error.message, repair: error.repair };
}

type Loose = Readonly<Record<string, unknown>>;
const isObject = (value: unknown): value is Loose =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * `operation` with each reference replaced by `map(ref, field)`, `field` its path under `at`
 * (`operations[2].fills.collection`). References stand where the contract admits one: an
 * id, a member node, an area or parent, a collection, a field descriptor's relationship target, a
 * fill value at any depth of its child templates (an update's fills, part fills, addresses and
 * appended children included), and a placement's parent or module. A literal fill's value is
 * JSON, never a reference.
 */
export function mapApplicationEntryRefsV1<T extends ApplicationOperationV1>(
  operation: T,
  at: string,
  map: (ref: ApplicationRefV1, field: string) => ApplicationRefV1,
): T {
  const fills = (value: unknown, field: string): unknown =>
    !isObject(value)
      ? value
      : Object.fromEntries(
          Object.entries(value).map(([slot, fill]) => [slot, fillValue(fill, `${field}.${slot}`)]),
        );
  const fillValue = (fill: unknown, field: string): unknown => {
    if (isApplicationRefV1(fill)) return map(fill, field);
    if (!isObject(fill)) return fill;
    if (fill.kind === "child-template")
      return { ...fill, fills: fills(fill.fills, `${field}.fills`) };
    if (fill.kind === "child-list" && Array.isArray(fill.items)) {
      return {
        ...fill,
        items: fill.items.map((item: unknown, position) =>
          isObject(item)
            ? { ...item, fills: fills(item.fills, `${field}.items[${position}].fills`) }
            : item,
        ),
      };
    }
    return fill;
  };
  const placement = (value: unknown, field: string): unknown =>
    !isObject(value)
      ? value
      : {
          ...value,
          ...(isApplicationRefV1(value.parent)
            ? { parent: map(value.parent, `${field}.parent`) }
            : {}),
          ...(isApplicationRefV1(value.module)
            ? { module: map(value.module, `${field}.module`) }
            : {}),
        };
  const placements = (value: unknown, field: string): unknown =>
    !isObject(value)
      ? value
      : Object.fromEntries(
          Object.entries(value).map(([part, row]) => [part, placement(row, `${field}.${part}`)]),
        );
  const row = operation as unknown as Loose;
  const out: Record<string, unknown> = { ...row };
  for (const key of ["id", "node", "area", "parent", "collection"])
    if (isApplicationRefV1(row[key])) out[key] = map(row[key], `${at}.${key}`);
  if (Array.isArray(row.fields)) {
    out.fields = row.fields.map((item: unknown, position) =>
      isObject(item) && isApplicationRefV1(item.collection)
        ? { ...item, collection: map(item.collection, `${at}.fields[${position}].collection`) }
        : item,
    );
  }
  if (row.fills !== undefined) out.fills = fills(row.fills, `${at}.fills`);
  if (row.placement !== undefined) out.placement = placement(row.placement, `${at}.placement`);
  if (row.placements !== undefined) out.placements = placements(row.placements, `${at}.placements`);
  if (isObject(row.changes)) {
    const given = row.changes,
      changes: Record<string, unknown> = { ...given },
      base = `${at}.changes`;
    if (given.fills !== undefined) changes.fills = fills(given.fills, `${base}.fills`);
    if (given.placements !== undefined)
      changes.placements = placements(given.placements, `${base}.placements`);
    if (isObject(given.partFills)) {
      changes.partFills = Object.fromEntries(
        Object.entries(given.partFills).map(([part, value]) => [
          part,
          !isObject(value)
            ? value
            : {
                ...value,
                ...(value.fills === undefined
                  ? {}
                  : { fills: fills(value.fills, `${base}.partFills.${part}.fills`) }),
                ...(value.at === undefined
                  ? {}
                  : { at: fills(value.at, `${base}.partFills.${part}.at`) }),
              },
        ]),
      );
    }
    if (isObject(given.append) && Array.isArray(given.append.children)) {
      changes.append = {
        ...given.append,
        children: given.append.children.map((child: unknown, position) =>
          isObject(child)
            ? { ...child, fills: fills(child.fills, `${base}.append.children[${position}].fills`) }
            : child,
        ),
      };
    }
    out.changes = changes;
  }
  return out as unknown as T;
}

/**
 * Which entry gave each value a create plans with, the create's own or one folded into it, so a
 * refusal caused by folded content names the folded entry: each fill slot, parameter, part
 * placement and field by name, and the area. A field also has its position in that entry's `fields`.
 */
interface ApplicationFoldSourcesV1 {
  readonly slots: ReadonlyMap<string, number>;
  readonly params: ReadonlyMap<string, number>;
  readonly placements: ReadonlyMap<string, number>;
  readonly fields: ReadonlyMap<string, { readonly index: number; readonly position: number }>;
  readonly area?: number;
}

/** A batch as the planner plans it: each entry folded into a create, or as it is with its area references named by slug. */
export interface ApplicationFoldedBatchV1 {
  readonly kind: "folded";
  readonly entries: readonly (
    | ApplicationOperationV1
    | { readonly kind: "folded"; readonly into: number }
  )[];
  /** The sources of each create's values (`ApplicationFoldSourcesV1`). */
  readonly sources: ReadonlyMap<number, ApplicationFoldSourcesV1>;
}

/** The objects among the values of a map or list. */
const rows = (value: unknown): readonly Loose[] =>
  value !== null && typeof value === "object"
    ? Object.values(value).filter(
        (item): item is Loose => item !== null && typeof item === "object",
      )
    : [];
/** Each reference a fill map holds as a fill value, at any depth of its child templates, by its field under `at`; a literal's value is never one. */
const fillRefs = (fills: unknown, at: string): readonly (readonly [string, ApplicationRefV1])[] =>
  Object.entries(fills ?? {}).flatMap(([slot, fill]) => {
    if (isApplicationRefV1(fill)) return [[`${at}.${slot}`, fill] as const];
    const row = fill as Loose;
    return row?.kind === "child-template"
      ? fillRefs(row.fills, `${at}.${slot}.fills`)
      : row?.kind === "child-list"
        ? rows(row.items).flatMap((item, position) =>
            fillRefs(item.fills, `${at}.${slot}.items[${position}].fills`),
          )
        : [];
  });
/** The references of a placement map: each placement's JSX parent or existing module. */
const placementRefs = (
  placements: unknown,
  at: string,
): readonly (readonly [string, ApplicationRefV1])[] =>
  Object.entries(placements ?? {}).flatMap(([part, row]) =>
    (["parent", "module"] as const).flatMap((field) =>
      isApplicationRefV1((row as Loose)?.[field])
        ? [[`${at}.${part}.${field}`, (row as Loose)[field] as ApplicationRefV1] as const]
        : [],
    ),
  );

/** `fills` without the slots an update's `null` clears, at any depth: a create holds no recorded value to clear. */
function withoutClearsV1(fills: unknown): Loose {
  const child = (item: Loose) => ({ ...item, fills: withoutClearsV1(item.fills) });
  return Object.fromEntries(
    Object.entries(fills as Loose).flatMap(([slot, fill]) => {
      if (fill === null) return [];
      const row = fill as Loose;
      return [
        [
          slot,
          row.kind === "child-template"
            ? child(row)
            : row.kind === "child-list" && Array.isArray(row.items)
              ? { ...row, items: row.items.map((item) => child(item as Loose)) }
              : fill,
        ],
      ];
    }),
  );
}

/**
 * An append to a part of the assembly a create makes, as that create carries it once folded
 * (`foldApplicationBatchV1`): the part, the append, and the entry that gave it.
 */
export interface ApplicationPartAppendV1 {
  readonly part: string;
  readonly append: NonNullable<ApplicationUpdateChangesV1["append"]>;
  readonly from: number;
}
/** The part appends a folded `assembly.create` carries; none on any other entry. */
export const applicationCreateAppendsV1 = (
  entry: ApplicationOperationV1,
): readonly ApplicationPartAppendV1[] =>
  (entry as { readonly appends?: readonly ApplicationPartAppendV1[] }).appends ?? [];

/** Update changes a create has no equivalent of (`fold`), by the update kind they fold from. */
const UNFOLDABLE: Readonly<Record<"instance.update" | "assembly.update", readonly string[]>> =
  Object.freeze({
    "instance.update": ["override", "params", "placements", "resolutions", "partFills", "repair"],
    "assembly.update": ["fills", "override", "resolutions", "partFills", "repair"],
  });

/**
 * Folds `entries`: an `instance.update` of a created instance merges its fills into the
 * create (a later slot wins), an `instance.update` whose only change is an append to a part of a
 * created assembly (a host's, the contract admits no other) joins that create's part appends
 * (`applicationCreateAppendsV1`), an `assembly.update` of a created assembly its params and placements,
 * a `collection.field.add` to a created collection appends its fields, and a member operation on a
 * created object sets (`member.tag`, `member.move`) or clears (`member.untag`) the create's `area`.
 * A reference in an area position names an `area.create`'s slug. `partsOf` names a blueprint's
 * parts. Refuses KST_APPLICATION_REFERENCE_UNRESOLVED: `kind` when entry `ref` made nothing the field takes, `part` for no such
 * part, and `fold` for a fold with no create equivalent, which includes fields added to the
 * collection a template instance or an assembly part of the batch declares. A field add that
 * names a field its collection create already has refuses KST_COLLECTION_FIELD_ADD_REFUSED `name-taken`.
 */
export function foldApplicationBatchV1(
  entries: readonly ApplicationOperationV1[],
  partsOf: (blueprint: string) => readonly string[] | undefined,
):
  | ApplicationFoldedBatchV1
  | {
      readonly kind: "refused";
      readonly index: number;
      readonly diagnostics: readonly GateDiagnostic[];
    } {
  const out: (ApplicationOperationV1 | { readonly kind: "folded"; readonly into: number })[] = [];
  type Sources = {
    slots: Map<string, number>;
    params: Map<string, number>;
    placements: Map<string, number>;
    fields: Map<string, { index: number; position: number }>;
    area?: number;
  };
  const sources = new Map<number, Sources>();
  class Refusal {
    constructor(readonly diagnostic: GateDiagnostic) {}
  }
  let index = 0;
  const refuse = (
    reason: ApplicationRefRefusalReasonV1,
    message: string,
    field: string,
    ref: ApplicationRefV1,
  ): never => {
    throw new Refusal(applicationRefDiagnosticV1(reason, message, index, field, ref));
  };
  /** The create or `area.create` entry `ref` names, as it stands with the entries folded into it so far. */
  const named = (ref: ApplicationRefV1, field: string) => {
    const row = out[ref.ref]!;
    if (row.kind === "folded" || ![...CREATES, "area.create"].includes(row.kind)) {
      refuse("kind", `${field} names entry ${ref.ref}, which creates nothing`, field, ref);
    }
    if (ref.part !== undefined && row.kind !== "assembly.create")
      refuse(
        "part",
        `${field} names part ${ref.part} of entry ${ref.ref}, a ${row.kind}, which has no parts`,
        field,
        ref,
      );
    if (ref.part !== undefined) {
      const parts =
        partsOf((row as Extract<ApplicationOperationV1, { kind: "assembly.create" }>).blueprint) ??
        [];
      if (!parts.includes(ref.part))
        refuse(
          "part",
          `${field} names part ${ref.part} of entry ${ref.ref}; its parts are ${parts.join(", ")}`,
          field,
          ref,
        );
    }
    return row as
      | ApplicationCreateEntryV1
      | Extract<ApplicationOperationV1, { kind: "area.create" }>;
  };
  /** An area position: a slug, or a reference to an `area.create`, named by its slug. */
  const slugOf = <T>(value: T | ApplicationRefV1, field: string): T | string => {
    if (!isApplicationRefV1(value)) return value;
    const row = named(value, field);
    if (row.kind !== "area.create" || value.part !== undefined)
      refuse("kind", `${field} takes an area; entry ${value.ref} is a ${row.kind}`, field, value);
    return (row as Extract<ApplicationOperationV1, { kind: "area.create" }>).slug;
  };
  /** The create a changing or tagging entry folds into: `ref` names it without a part. */
  const createOf = (
    ref: ApplicationRefV1,
    field: string,
    kinds: readonly string[],
    what: string,
  ): number => {
    const row = named(ref, field);
    if (ref.part !== undefined)
      refuse(
        "fold",
        `${field} names part ${ref.part} of the assembly entry ${ref.ref} creates; a create takes no change to one part`,
        field,
        ref,
      );
    if (!kinds.includes(row.kind))
      refuse("kind", `${field} takes ${what}; entry ${ref.ref} is a ${row.kind}`, field, ref);
    return ref.ref;
  };
  const sourcesOf = (at: number): Sources => {
    let row = sources.get(at);
    if (row === undefined)
      sources.set(
        at,
        (row = { slots: new Map(), params: new Map(), placements: new Map(), fields: new Map() }),
      );
    return row;
  };
  const fold = (into: number, merged: ApplicationOperationV1) => {
    out[into] = merged;
    out.push({ kind: "folded", into });
  };
  /** Folded content naming what the create it joins, or an entry after that create, makes: the create would be planned before it exists. */
  const ordered = (into: number, refs: readonly (readonly [string, ApplicationRefV1])[]) => {
    const late = refs.find(([, ref]) => ref.ref >= into);
    if (late !== undefined) {
      refuse(
        "fold",
        `${late[0]} names entry ${late[1].ref}, which does not come before the create of entry ${into} it joins; give it in a later write, ` +
          `or put entry ${late[1].ref} before entry ${into}`,
        late[0],
        late[1],
      );
    }
  };
  try {
    for (const entry of entries) {
      index = out.length;
      const at = `operations[${index}]`;
      switch (entry.kind) {
        case "collection.create":
        case "instance.create":
        case "assembly.create": {
          const own = sourcesOf(index);
          if (entry.kind === "instance.create")
            for (const slot of Object.keys(entry.fills)) own.slots.set(slot, index);
          if (entry.kind === "assembly.create") {
            for (const param of Object.keys(entry.params)) own.params.set(param, index);
            for (const part of Object.keys(entry.placements ?? {})) own.placements.set(part, index);
          }
          if (entry.kind === "collection.create")
            for (const [position, field] of entry.fields.entries())
              own.fields.set(field.name, { index, position });
          if (entry.area !== undefined) own.area = index;
          out.push(
            entry.area === undefined
              ? entry
              : ({ ...entry, area: slugOf(entry.area, `${at}.area`) } as ApplicationOperationV1),
          );
          continue;
        }
        case "area.create":
        case "area.update":
          out.push(
            entry.parent === undefined || entry.parent === null
              ? entry
              : ({
                  ...entry,
                  parent: slugOf(entry.parent, `${at}.parent`),
                } as ApplicationOperationV1),
          );
          continue;
        case "member.tag":
        case "member.move":
        case "member.untag": {
          const area =
            entry.kind === "member.untag"
              ? undefined
              : (slugOf(entry.area, `${at}.area`) as string);
          if (!("node" in entry) || !isApplicationRefV1(entry.node)) {
            out.push(area === undefined ? entry : ({ ...entry, area } as ApplicationOperationV1));
            continue;
          }
          const into = createOf(entry.node, `${at}.node`, CREATES, "a node");
          const create = out[into] as ApplicationCreateEntryV1;
          const { area: _area, ...rest } = create;
          sourcesOf(into).area = index;
          fold(into, (area === undefined ? rest : { ...rest, area }) as ApplicationOperationV1);
          continue;
        }
        case "instance.update":
        case "assembly.update": {
          if (!isApplicationRefV1(entry.id)) {
            out.push(entry);
            continue;
          }
          const append = (entry.changes as Readonly<Record<string, unknown>>).append;
          if (
            entry.kind === "instance.update" &&
            entry.id.part !== undefined &&
            append !== undefined
          ) {
            // A host's append alone to an assembly part a create makes: that create plans it (`applicationCreateAppendsV1`).
            const row = named(entry.id, `${at}.id`) as ApplicationCreateEntryV1;
            const children = (append as { readonly children?: readonly Loose[] }).children ?? [];
            const [held] = children.flatMap((child, position) =>
              fillRefs(child.fills, `${at}.changes.append.children[${position}].fills`),
            );
            if (held !== undefined)
              refuse(
                "fold",
                `${held[0]} names entry ${held[1].ref}; a child appended to what entry ${entry.id.ref} creates takes no references`,
                held[0],
                held[1],
              );
            fold(entry.id.ref, {
              ...row,
              appends: [
                ...applicationCreateAppendsV1(row),
                { part: entry.id.part, append, from: index },
              ],
            } as unknown as ApplicationOperationV1);
            continue;
          }
          const update = entry.kind === "instance.update";
          const into = createOf(
            entry.id,
            `${at}.id`,
            [update ? "instance.create" : "assembly.create"],
            update ? "an instance" : "an assembly",
          );
          const changes = entry.changes as Readonly<Record<string, unknown>>;
          const unfoldable = UNFOLDABLE[entry.kind].find((key) => changes[key] !== undefined);
          if (unfoldable !== undefined) {
            refuse(
              "fold",
              `${at}.changes.${unfoldable} has no equivalent in the create of entry ${entry.id.ref}; give its values in that create, or change the object in a later write`,
              `${at}.changes.${unfoldable}`,
              entry.id,
            );
          }
          const own = sourcesOf(into);
          ordered(into, [
            ...fillRefs(entry.changes.fills, `${at}.changes.fills`),
            ...placementRefs(entry.changes.placements, `${at}.changes.placements`),
          ]);
          if (update) {
            const create = out[into] as Extract<
              ApplicationOperationV1,
              { kind: "instance.create" }
            >;
            const fills = entry.changes.fills ?? {};
            for (const slot of Object.keys(fills)) own.slots.set(slot, index);
            fold(into, {
              ...create,
              fills: withoutClearsV1({ ...create.fills, ...fills }),
            } as ApplicationOperationV1);
          } else {
            const create = out[into] as Extract<
              ApplicationOperationV1,
              { kind: "assembly.create" }
            >;
            const params = entry.changes.params ?? {},
              placements = entry.changes.placements;
            for (const param of Object.keys(params)) own.params.set(param, index);
            for (const part of Object.keys(placements ?? {})) own.placements.set(part, index);
            fold(into, {
              ...create,
              params: { ...create.params, ...params },
              ...(placements === undefined
                ? {}
                : { placements: { ...create.placements, ...placements } }),
            } as ApplicationOperationV1);
          }
          continue;
        }
        case "instance.remove":
        case "assembly.remove":
          if (isApplicationRefV1(entry.id)) {
            named(entry.id, `${at}.id`);
            refuse(
              "fold",
              `${at}.id removes what entry ${entry.id.ref} creates; leave both out`,
              `${at}.id`,
              entry.id,
            );
          }
          out.push(entry);
          continue;
        case "collection.field.add": {
          const target = entry.collection;
          if (!isApplicationRefV1(target)) {
            out.push(entry);
            continue;
          }
          // Fields added to a collection a `collection.create` makes join its create. A template's or an assembly part's collection has no such fold.
          const row = named(target, `${at}.collection`);
          if (row.kind === "area.create")
            refuse(
              "kind",
              `${at}.collection takes a collection; entry ${target.ref} is an area.create`,
              `${at}.collection`,
              target,
            );
          if (row.kind !== "collection.create") {
            refuse(
              "fold",
              `${at}.collection names the collection ${target.part === undefined ? "" : `of part ${target.part} `}that entry ${target.ref} fills from a ` +
                `template; give the fields in that create, or add them in a later write`,
              `${at}.collection`,
              target,
            );
          }
          const into = target.ref;
          const create = row as Extract<ApplicationOperationV1, { kind: "collection.create" }>;
          ordered(
            into,
            entry.fields.flatMap((field, position) =>
              isApplicationRefV1(field.collection)
                ? [[`${at}.fields[${position}].collection`, field.collection] as const]
                : [],
            ),
          );
          // A name the create, or a field add folded before, already gives would replace that field: refused as NF collection.field.add refuses it.
          const taken = entry.fields.find((field) =>
            create.fields.some((other) => other.name === field.name),
          );
          if (taken !== undefined) {
            const owner = sourcesOf(into).fields.get(taken.name)!.index;
            throw new Refusal({
              code: "KST_COLLECTION_FIELD_ADD_REFUSED",
              fault: "user",
              message:
                `collection ${JSON.stringify(create.name)} already has a field ${JSON.stringify(taken.name)}, ` +
                `which entry ${owner} gives`,
              repair: {
                id: "fix-collection-field",
                params: { collection: create.name, reason: "name-taken", field: taken.name, index },
              },
            });
          }
          for (const [position, field] of entry.fields.entries())
            sourcesOf(into).fields.set(field.name, { index, position });
          fold(into, {
            ...create,
            fields: [...create.fields, ...entry.fields],
          } as ApplicationOperationV1);
          continue;
        }
        default:
          out.push(entry);
      }
    }
  } catch (error) {
    if (error instanceof Refusal)
      return { kind: "refused", index, diagnostics: [error.diagnostic] };
    throw error;
  }
  return { kind: "folded", entries: out, sources };
}
