/**
 * Changing the values of an existing enum field. A field add may add values to an enum field, and
 * rename or remove declared ones when it names each in `rename` or `remove`. An added value keeps
 * every stored row valid: an enum column is text with no CHECK, and the shape transition classes
 * the change `enum-append` (compatible, no migration). Rows holding a renamed value take the new
 * one at activation (`enumRenameRowRulesV1`), also when two values take one name or one takes a
 * kept value's name (a merge, noted on the saved result); rows holding a removed value are an
 * `enum` misfit, which the person answers.
 */
import {
  collectionFieldRefusalV1,
  enumSetRetypeFieldNameV1,
  enumSetRetypeStepsV1,
  enumValueColorsV1,
  type FieldSpec,
  type JsonValue,
} from "@karst/nf-core";
import type { AssessedShapeMisfit } from "@karst/app-host/shape-activation";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { TemplateCollectionDescriptorV1 } from "@karst/nf-transform/template/specialization";
import { canonicalJson } from "./atomic-store.js";

/**
 * The values of `previous` and `next` when both are enum fields of one value, or both multiple
 * enums (`enum-set`); undefined otherwise.
 */
function sameEnumKind(
  previous: FieldSpec,
  next: FieldSpec | undefined,
): { readonly before: readonly string[]; readonly after: readonly string[] } | undefined {
  if (next === undefined || next.type.kind !== previous.type.kind) return undefined;
  return (previous.type.kind === "enum" || previous.type.kind === "enum-set") &&
    (next.type.kind === "enum" || next.type.kind === "enum-set")
    ? { before: previous.type.values, after: next.type.values }
    : undefined;
}

/**
 * Whether `next` is `previous` with values added: both are enum fields of one value, or both
 * multiple enums, `next.values` holds every value of `previous`, each value once, in any order, and
 * at least one more; `optional`, `default` and `unique` are the same. Declared value colors may
 * differ (display metadata only).
 */
export function enumFieldWidenedV1(previous: FieldSpec, next: FieldSpec | undefined): boolean {
  const values = sameEnumKind(previous, next);
  if (values === undefined) return false;
  const { before, after } = values;
  return (
    new Set(after).size === after.length &&
    after.length > before.length &&
    before.every((value) => after.includes(value)) &&
    previous.optional === next!.optional &&
    previous.unique === next!.unique &&
    canonicalJson(previous.default ?? null) === canonicalJson(next!.default ?? null)
  );
}

/**
 * Whether `next` is `previous` with other values, as a field add that renames or removes values
 * writes it (`enumValuesChangeOfV1` checked the values and the default): both are enum fields of
 * one value, or both multiple enums, with the same `optional` and `unique`, and `next` lists each
 * value once.
 */
export function enumFieldValuesChangedV1(
  previous: FieldSpec,
  next: FieldSpec | undefined,
): boolean {
  const values = sameEnumKind(previous, next);
  if (values === undefined) return false;
  const { after } = values;
  return (
    new Set(after).size === after.length &&
    previous.optional === next!.optional &&
    previous.unique === next!.unique
  );
}

/** A `collection.field.add` read against the collection's declared fields (`enumValuesChangeOfV1`). */
export type EnumValuesChangeV1 =
  /** No entry names a declared enum field: an ordinary field add. */
  | { readonly kind: "none" }
  /**
   * Its one entry gives enum field `field` the values `values`: the declared ones it keeps, the
   * new names `renames` gives (old value to new) and new ones, without those in `removed`. Its value
   * colors become `colors`: the entry's own when `explicit`, else the colors the kept values show
   * now, a renamed value's under its new name. `default` is the field's default after the change:
   * the declared one, under its new name when `renames` names it. `unnamed` are the removed values
   * the entry left out of `values` without naming them, which the save removes only while no
   * stored record holds one (`enumUnnamedRemovalRefusalV1`). `merges` are the values `renames`
   * gives one value: two or more, or one onto a value the field keeps.
   */
  | {
      readonly kind: "changed";
      readonly field: string;
      readonly values: readonly string[];
      readonly colors: Readonly<Record<string, string>>;
      readonly explicit: boolean;
      readonly renames: Readonly<Record<string, string>>;
      readonly removed: readonly string[];
      readonly unnamed: readonly string[];
      readonly merges: readonly EnumValueMergeV1[];
      /** A multiple enum's default is a set of its values. */
      readonly default?: string | readonly string[];
    }
  /**
   * An entry names a declared enum field and is no such change; `message` says why, and `rule`
   * names the collection field roster rule (`collectionFieldRefusalV1`) the changed field breaks.
   */
  | {
      readonly kind: "refused";
      readonly field: string;
      readonly message: string;
      readonly rule?: string;
    };

/** The members of an entry that changes the values of an enum field. */
const CHANGE_MEMBERS: ReadonlySet<string> = new Set([
  "name",
  "type",
  "values",
  "colors",
  "multiple",
  "required",
  "default",
  "unique",
  "rename",
  "remove",
]);

const quoted = (values: readonly string[]) =>
  values.map((value) => JSON.stringify(value)).join(", ");

/**
 * Whether the entries of a `collection.field.add` of `collection` change the values of an existing
 * enum field. The first entry that names a declared enum field changes it when the entry's `type`
 * is `enum` and its `values` list each value once: every declared value it keeps, the new name of
 * each value its `rename` (`{"<old value>": "<new value>"}`) names (a new value, or a kept one: a
 * merge), and any new value. A declared value left out of `values` is named in `rename` or in
 * `remove` (a list of declared values). The
 * change adds, renames or removes at least one value; its `required` and `default`, when given,
 * are the declared ones (a renamed default under its new name), a removal keeps the default, and
 * `unique`, when given, is false (an enum field is never unique); its `colors` replace the colors
 * of the values they name. The changed descriptor keeps the collection field roster's rules. Such
 * an entry is its field add's only entry. With `unnamed` (a project target, whose save counts the
 * stored records), a declared value left out of `values` that neither names, other than the
 * default, is removed too, as `unnamed`.
 */
export function enumValuesChangeOfV1(
  collection: string,
  declared: readonly {
    readonly name: string;
    readonly descriptor: TemplateCollectionDescriptorV1;
  }[],
  entries: readonly Readonly<Record<string, unknown>>[],
  unnamed = false,
): EnumValuesChangeV1 {
  const enumOf = (name: unknown) =>
    declared.find((row) => row.name === name && row.descriptor.type === "enum")?.descriptor;
  // A taken name of another kind is the field add's own `name-taken` refusal.
  const entry = entries.find((row) => enumOf(row.name) !== undefined);
  if (entry === undefined) return { kind: "none" };
  const name = entry.name as string;
  const descriptor = enumOf(name) as Extract<TemplateCollectionDescriptorV1, { type: "enum" }>;
  const refused = (message: string): EnumValuesChangeV1 => ({
    kind: "refused",
    field: name,
    message,
  });
  const declaredValues = JSON.stringify(descriptor.values);
  const values = entry.values;
  const extra = Object.keys(entry).find(
    (member) => !CHANGE_MEMBERS.has(member) || (member === "unique" && entry.unique !== false),
  );
  const example = JSON.stringify({
    name,
    type: "enum",
    values: [...descriptor.values, "<new value>"],
  });
  if (
    entry.type !== "enum" ||
    !Array.isArray(values) ||
    values.some((value) => typeof value !== "string" || value.length === 0) ||
    new Set(values).size !== values.length ||
    extra !== undefined
  )
    return refused(
      `${name} is an enum field of ${collection} with values ${declaredValues}; to add values, send ${example}, each value once${extra === undefined ? "" : `, and no ${extra}`}`,
    );
  // A field add keeps whether the field holds one value or several: changing it is a retype.
  const multiple = descriptor.multiple === true;
  if (Object.hasOwn(entry, "multiple") && (entry.multiple === true) !== multiple)
    return refused(
      enumRetypeMessageV1({
        collection,
        field: name,
        values: descriptor.values,
        multiple,
        taken: [...declared.map((row) => row.name), ...entries.map((row) => String(row.name))],
      }),
    );
  const sent = values as readonly string[];
  const rename = entry.rename ?? {};
  if (
    rename === null ||
    typeof rename !== "object" ||
    Array.isArray(rename) ||
    Object.values(rename).some((value) => typeof value !== "string" || value.length === 0)
  )
    return refused(
      `rename of ${name} must map each old value to its new name, such as {"<old value>":"<new value>"}`,
    );
  const renames = rename as Readonly<Record<string, string>>;
  const remove = entry.remove ?? [];
  if (!Array.isArray(remove) || remove.some((value) => typeof value !== "string"))
    return refused(`remove of ${name} must list the values to remove, such as ["<old value>"]`);
  const removed = [...new Set(remove as readonly string[])];
  const unknown = Object.keys(renames).find((from) => !descriptor.values.includes(from));
  if (unknown !== undefined)
    return refused(
      `rename names ${JSON.stringify(unknown)}, which is not a value of ${name}; its values are ${declaredValues}`,
    );
  const itself = Object.keys(renames).find((from) => renames[from] === from);
  if (itself !== undefined)
    return refused(
      `rename maps ${JSON.stringify(itself)} to itself; to keep ${JSON.stringify(itself)}, leave it out of rename and list it in values`,
    );
  // The removes are checked before the renames: a chain's steps carry its removes, and one that
  // names a chained value would refuse the last step.
  for (const value of removed) {
    if (!descriptor.values.includes(value))
      return refused(
        `remove names ${JSON.stringify(value)}, which is not a value of ${name}; its values are ${declaredValues}`,
      );
    if (Object.hasOwn(renames, value))
      return refused(
        `${JSON.stringify(value)} is in both rename and remove; keep it in rename to rename it, or in remove to remove it`,
      );
    if (sent.includes(value))
      return refused(
        `${JSON.stringify(value)} is removed, so leave ${JSON.stringify(value)} out of values`,
      );
  }
  // A new name that is renamed too reads as one rename after another, or as a merge into the last
  // name; the checks below would send each other back and forth.
  if (Object.values(renames).some((to) => Object.hasOwn(renames, to)))
    return refused(enumRenameChainMessageV1(name, descriptor.values, sent, renames, removed));
  for (const [from, to] of Object.entries(renames)) {
    if (sent.includes(from))
      return refused(
        `${JSON.stringify(from)} is renamed, so leave ${JSON.stringify(from)} out of values and list ${JSON.stringify(to)} in its place`,
      );
    if (!sent.includes(to))
      return refused(
        `rename gives ${JSON.stringify(from)} the name ${JSON.stringify(to)}, but values does not list ${JSON.stringify(to)}; list it in place of ${JSON.stringify(from)}`,
      );
  }
  const missing = descriptor.values.filter(
    (value) => !sent.includes(value) && !Object.hasOwn(renames, value) && !removed.includes(value),
  );
  // A multiple enum's default is a set of values.
  const declaredDefaults: readonly string[] =
    descriptor.default === undefined
      ? []
      : Array.isArray(descriptor.default)
        ? (descriptor.default as readonly string[])
        : [descriptor.default as string];
  // A value no record holds reads one way: removed. The save refuses when a record holds one.
  const implicit =
    unnamed && !missing.some((value) => declaredDefaults.includes(value)) ? missing : [];
  if (missing.length > 0 && implicit.length === 0) {
    const fresh = sent.filter(
      (value) => !descriptor.values.includes(value) && !Object.values(renames).includes(value),
    );
    const base = { name, type: "enum", values: sent };
    const to = pairedName(missing, fresh);
    const renameExample = JSON.stringify(
      enumRenameFormV1(
        base,
        renames,
        missing,
        to,
        fresh,
        removed.length === 0 ? {} : { remove: removed },
      ),
    );
    const removeExample = JSON.stringify({
      ...base,
      ...(Object.keys(renames).length === 0 ? {} : { rename: renames }),
      remove: [...removed, ...missing],
    });
    return refused(
      `the values sent for ${name} leave out ${quoted(missing)}, and neither rename nor remove names ${missing.length > 1 ? "them" : "it"}. To rename, send ${renameExample}${enumRenamePlaceholdersV1(missing, to, fresh)}; records that hold the old value then hold the new one. To remove, send ${removeExample}; if records hold a removed value, the save asks the person what to do with them first. To keep a value, list it in values.`,
    );
  }
  removed.push(...implicit);
  if (
    Object.keys(renames).length === 0 &&
    removed.length === 0 &&
    sent.length === descriptor.values.length
  )
    return refused(
      `${name} already holds the values ${declaredValues}; list a new value in values`,
    );
  const inDefault = removed.find((value) => declaredDefaults.includes(value));
  if (inDefault !== undefined)
    return refused(
      multiple
        ? `${JSON.stringify(inDefault)} is in the default of ${name}, so it cannot be removed; rename it instead`
        : `${JSON.stringify(inDefault)} is the default of ${name}, so it cannot be removed; rename it instead`,
    );
  const renamedTo = (value: string) => (Object.hasOwn(renames, value) ? renames[value]! : value);
  // A multiple enum's renamed default holds each value once, in the new values' order.
  const nextDefault: string | readonly string[] | undefined =
    descriptor.default === undefined
      ? undefined
      : multiple
        ? sent.filter((value) => declaredDefaults.some((old) => renamedTo(old) === value))
        : renamedTo(descriptor.default as string);
  const kept = (member: "required" | "default", actual: unknown) =>
    !Object.hasOwn(entry, member) ||
    canonicalJson(entry[member] ?? null) === canonicalJson(actual ?? null);
  if (!kept("required", descriptor.required) || !kept("default", nextDefault))
    return refused(
      `changing the values of ${name} keeps it ${descriptor.required ? "required" : "optional"}${nextDefault === undefined ? " with no default" : ` with default ${JSON.stringify(nextDefault)}`}: send ${[`"required":${descriptor.required}`, ...(nextDefault === undefined ? [] : [`"default":${JSON.stringify(nextDefault)}`])].join(",")}, or leave ${nextDefault === undefined ? "it" : "both"} out`,
    );
  if (entries.length > 1)
    return refused(
      `this collection.field.add changes the values of ${name} and lists other fields too; send the other fields in another collection.field.add`,
    );
  const given = entry.colors;
  const explicit = given !== undefined;
  if (explicit && (given === null || typeof given !== "object" || Array.isArray(given)))
    return refused(
      `colors of ${name} is an object of palette colors by value, such as {"<new value>":"red"}; give it so or leave it out`,
    );
  // Each kept value keeps the color it shows now, declared or assigned by position, and a renamed
  // one the color its old value showed, unless the entry gives it another; the new values take the
  // free ones.
  const shown = Object.fromEntries(
    enumValueColorsV1(descriptor.values, descriptor.colors).map((row) => [row.value, row.color]),
  );
  const colors: Record<string, string> = {};
  for (const value of sent) {
    // A merged value takes the color of the first value declared that takes its name.
    const from = descriptor.values.includes(value)
      ? value
      : descriptor.values.find((old) => Object.hasOwn(renames, old) && renames[old] === value);
    if (from !== undefined) colors[value] = shown[from]!;
  }
  Object.assign(colors, given as Readonly<Record<string, string>> | undefined);
  const rule = collectionFieldRefusalV1(
    name,
    { type: "enum", values: sent, colors, ...(multiple ? { multiple: true } : {}) },
    new Set(),
  );
  if (rule !== undefined)
    return { kind: "refused", field: name, message: rule.message, rule: rule.reason };
  // A value two or more values take, or one a renamed value takes beside its own records, merges
  // their records (`enumValuesMergedNoticeV1`). Values read in declared order, as the key order of
  // `rename` may not survive the request's transport.
  const renamed = descriptor.values.filter((value) => Object.hasOwn(renames, value));
  const merges = [...new Set(renamed.map((value) => renames[value]!))].flatMap((to) => {
    const from = renamed.filter((old) => renames[old] === to);
    const kept = descriptor.values.includes(to);
    return from.length > 1 || kept ? [{ from, to, kept }] : [];
  });
  return {
    kind: "changed",
    field: name,
    values: sent,
    colors,
    explicit,
    renames,
    removed,
    unnamed: implicit,
    merges,
    ...(nextDefault === undefined ? {} : { default: nextDefault }),
  };
}

/**
 * Why a field add that gives enum field `field` of `collection` (declared a multiple enum when
 * `multiple`) the other form refuses (design D1): the steps a declaration edit's
 * KST_FIELD_TYPE_CHANGE_UNSUPPORTED prints (`enumSetRetypeStepsV1`), step 1 adding the new field,
 * named apart from `taken`, by collection.field.add. A collection update's refusal points here.
 */
function enumRetypeMessageV1(input: {
  readonly collection: string;
  readonly field: string;
  readonly values: readonly string[];
  readonly multiple: boolean;
  readonly taken: readonly string[];
}): string {
  const { field, values } = input;
  const to = !input.multiple;
  const base = enumSetRetypeFieldNameV1(field, to);
  let added = base;
  for (let n = 2; input.taken.includes(added); n += 1) added = `${base}${n}`;
  const add = JSON.stringify({
    name: added,
    type: "enum",
    values,
    ...(to ? { multiple: true } : {}),
  });
  const kind = (multiple: boolean) => (multiple ? "multiple" : "single");
  return enumSetRetypeStepsV1({
    subject: `this field add makes ${input.collection} field ${field} a ${kind(to)} enum; it is declared a ${kind(input.multiple)} enum`,
    field,
    added,
    values,
    multiple: to,
    first: `Leave multiple out of the entry for ${field}, and add the ${kind(to)} enum as a new optional field with collection.field.add, such as ${add}.`,
  });
}

/**
 * The values of an enum field that a field add's `rename` gave one value: `from`, each renamed to
 * `to`, which the field already had when `kept` (its records hold it too).
 */
export interface EnumValueMergeV1 {
  readonly from: readonly string[];
  readonly to: string;
  readonly kept: boolean;
}

/**
 * A saved field add's merges of enum field `field` of `collection`, whose values after the save
 * are `values` (KST_FIELD_ADD_ENUM_VALUES_MERGED).
 */
export interface EnumValuesMergedV1 {
  readonly collection: string;
  readonly field: string;
  readonly values: readonly string[];
  readonly merges: readonly EnumValueMergeV1[];
}

/** Whether `value` is a field add's `enumMerges` (`EnumValuesMergedV1`). */
export function enumValuesMergedFitV1(value: unknown): boolean {
  const text = (item: unknown) => typeof item === "string" && item !== "";
  const texts = (item: unknown) => Array.isArray(item) && item.length > 0 && item.every(text);
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Readonly<Record<string, unknown>>;
  return (
    Object.keys(row).sort().join(",") === "collection,field,merges,values" &&
    text(row.collection) &&
    text(row.field) &&
    texts(row.values) &&
    Array.isArray(row.merges) &&
    row.merges.length > 0 &&
    row.merges.every((merge: unknown) => {
      if (merge === null || typeof merge !== "object" || Array.isArray(merge)) return false;
      const one = merge as Readonly<Record<string, unknown>>;
      return (
        Object.keys(one).sort().join(",") === "from,kept,to" &&
        texts(one.from) &&
        text(one.to) &&
        typeof one.kept === "boolean"
      );
    })
  );
}

/** `values` quoted and joined as a list: `"a"`, `"a" and "b"`, `"a", "b" and "c"`. */
const listed = (values: readonly string[], conjunction: string) => {
  const shown = values.map((value) => JSON.stringify(value));
  return shown.length <= 2
    ? shown.join(` ${conjunction} `)
    : `${shown.slice(0, -1).join(", ")} ${conjunction} ${shown[shown.length - 1]}`;
};

/**
 * KST_FIELD_ADD_ENUM_VALUES_MERGED for a saved field add's merges: one line per merged-into value
 * (its records and those of the merged values can no longer be told apart), then the one field add
 * that lists every merged value again, a plain widening.
 */
export function enumValuesMergedNoticeV1(merged: EnumValuesMergedV1): GateDiagnostic {
  const { collection, field, merges } = merged;
  const from = merges.flatMap((merge) => merge.from);
  const write = {
    kind: "collection.field.add",
    collection,
    fields: [{ name: field, type: "enum", values: [...merged.values, ...from] }],
  };
  return {
    code: "KST_FIELD_ADD_ENUM_VALUES_MERGED",
    fault: "user",
    message: [
      ...merges.map(({ from: values, to, kept }, at) => {
        const into = JSON.stringify(to);
        return `${at === 0 ? "Saved. " : ""}Records of ${collection} with ${field} ${listed(values, "or")} now hold ${into}${kept ? `, as records with ${into} do` : ""}: rename mapped ${listed(values, "and")} to ${into}, so those records can no longer be told apart.`;
      }),
      `If the request asked for ${merges.length === 1 ? "this merge" : "these merges"}, nothing is left to do. Otherwise send ${JSON.stringify(write)} to list ${listed(from, "and")} again; the merged records keep ${listed(
        merges.map((merge) => merge.to),
        "and",
      )}, so ask the person which of those records to set back to their old value.`,
    ].join("\n"),
    repair: {
      id: "check-merged-enum-values",
      params: {
        collection,
        field,
        merges: merges.map((merge) => ({ from: [...merge.from], to: merge.to })),
        write,
      },
    },
  };
}

/**
 * The refusal of a `rename` of enum field `field` whose new name is renamed too (`b -> a` beside
 * `a -> x`, or a swap), which one field add cannot apply: the field adds that apply it one rename
 * after another (`sent`'s other new values and `removed` in the last), a cycle through a temporary
 * name; and, without a cycle, the one field add that gives each value the last name of its chain,
 * which merges their records.
 */
function enumRenameChainMessageV1(
  field: string,
  declared: readonly string[],
  sent: readonly string[],
  renames: Readonly<Record<string, string>>,
  removed: readonly string[],
): string {
  const keys = declared.filter((value) => Object.hasOwn(renames, value));
  const first = keys.find((from) => Object.hasOwn(renames, renames[from]!))!;
  const targets = new Set(Object.values(renames));
  const fresh = sent.filter((value) => !declared.includes(value) && !targets.has(value));
  const form = (
    values: readonly string[],
    rename: Readonly<Record<string, string>>,
    last: boolean,
  ) =>
    JSON.stringify({
      name: field,
      type: "enum",
      values: last ? [...values.filter((value) => !removed.includes(value)), ...fresh] : values,
      rename,
      ...(last && removed.length > 0 ? { remove: removed } : {}),
    });
  // One rename at a time: each step renames the values whose new name no pending rename still
  // renames; a cycle first moves one value to a temporary name.
  const pending = new Map(keys.map((from) => [from, renames[from]!]));
  const taken = new Set([...declared, ...targets, ...fresh]);
  let current = [...declared];
  const steps: { readonly values: readonly string[]; readonly rename: Record<string, string> }[] =
    [];
  /** Each value a cycle moves to a temporary name, and the step that moves it. */
  const moved: { readonly from: string; readonly at: number }[] = [];
  while (pending.size > 0) {
    const ready = [...pending].filter(([, to]) => !pending.has(to));
    let step: Record<string, string>;
    if (ready.length > 0) {
      step = Object.fromEntries(ready);
      for (const [from] of ready) pending.delete(from);
    } else {
      const [from, to] = [...pending][0]!;
      let temporary = `${from} (renaming)`;
      while (taken.has(temporary)) temporary = `${temporary} (renaming)`;
      taken.add(temporary);
      moved.push({ from, at: steps.length });
      step = { [from]: temporary };
      pending.delete(from);
      pending.set(temporary, to);
    }
    current = [
      ...new Set(current.map((value) => (Object.hasOwn(step, value) ? step[value]! : value))),
    ];
    steps.push({ values: current, rename: step });
  }
  const text = `rename gives ${JSON.stringify(first)} the name ${JSON.stringify(renames[first])} and renames ${JSON.stringify(renames[first])} too, but one field add renames each value once. To rename them in turn, send each of these as the only field of its own collection.field.add, one application_write after another: ${steps
    .map((step, at) => form(step.values, step.rename, at === steps.length - 1))
    .join(" then ")}.${
    moved.length === 0
      ? ""
      : moved.length === 1
        ? ` The ${moved[0]!.at === 0 ? "first step" : `step ${moved[0]!.at + 1}`} moves ${JSON.stringify(moved[0]!.from)} to a temporary name until the last step saves; send every step.`
        : ` The steps move ${listed(
            moved.map((row) => row.from),
            "and",
          )} to temporary names until the last step saves; send every step.`
  }`;
  // The last name of each chain, or undefined on a cycle.
  const last = (from: string): string | undefined => {
    const seen = new Set([from]);
    let to = renames[from]!;
    while (Object.hasOwn(renames, to)) {
      if (seen.has(to)) return undefined;
      seen.add(to);
      to = renames[to]!;
    }
    return to;
  };
  if (keys.some((from) => last(from) === undefined)) return text;
  const changed = keys.filter((from) => last(from) !== renames[from]);
  const ends = new Set(changed.map((from) => last(from)!));
  const merged = declared.filter((value) =>
    Object.hasOwn(renames, value) ? ends.has(last(value)!) : ends.has(value),
  );
  const finals = [
    ...new Set(declared.map((value) => (Object.hasOwn(renames, value) ? last(value)! : value))),
  ];
  return `${text} If ${changed.map((from) => `${JSON.stringify(from)} should become ${JSON.stringify(last(from))}`).join(" and ")} too, send ${form(
    finals,
    Object.fromEntries(keys.map((from) => [from, last(from)!])),
    true,
  )} instead; it merges the records of ${listed(merged, "and")}.`;
}

/**
 * The new name the values left out (`missing`) take in a rename form: the one new value sent
 * (`fresh`) when exactly one value is left out and exactly one is new, as a rename most often
 * reads; otherwise none, and the form names placeholders.
 */
const pairedName = (missing: readonly string[], fresh: readonly string[]) =>
  missing.length === 1 && fresh.length === 1 ? fresh[0] : undefined;
const placeholder = (value: string) => `<new name for ${value}>`;

/**
 * The rename form of enum field entry `base` that renames `left`: to `to` (`pairedName`), or each
 * to a placeholder (`enumRenamePlaceholdersV1` says what replaces it). With no new value sent
 * (`fresh`), values lists the placeholders too; otherwise each stands for a value values holds.
 */
function enumRenameFormV1(
  base: Readonly<Record<string, unknown>> & { readonly values: readonly string[] },
  renames: Readonly<Record<string, string>>,
  left: readonly string[],
  to: string | undefined,
  fresh: readonly string[],
  extra: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> {
  return to !== undefined
    ? { ...base, rename: { ...renames, [left[0]!]: to }, ...extra }
    : {
        ...base,
        ...(fresh.length === 0 ? { values: [...base.values, ...left.map(placeholder)] } : {}),
        rename: {
          ...renames,
          ...Object.fromEntries(left.map((value) => [value, placeholder(value)])),
        },
        ...extra,
      };
}

/** What the rename form of `left` asks of its placeholders: nothing when it names `to`. */
function enumRenamePlaceholdersV1(
  left: readonly string[],
  to: string | undefined,
  fresh: readonly string[],
): string {
  return to !== undefined
    ? ""
    : `, replacing each ${quoted(left.map(placeholder))} with ${fresh.length === 0 ? "the new name" : "the value in values it becomes"}`;
}

/**
 * KST_COLLECTION_FIELD_ADD_REFUSED `enum-values` when a stored record holds a value that a
 * `collection.field.add` of `entries` left out of an enum field's `values` without naming it in
 * `rename` or `remove` (an `unnamed` removal, `enumValuesChangeOfV1`): each `enum` misfit of the
 * save that the person would answer. Undefined when none does, and the removal saves.
 */
export function enumUnnamedRemovalRefusalV1(
  misfits: readonly AssessedShapeMisfit[],
  entries: readonly { readonly kind: string }[],
  declaredOf?: (collection: string, field: string) => readonly string[] | undefined,
): GateDiagnostic | undefined {
  for (const entry of entries) {
    const add = entry as {
      readonly kind: string;
      readonly collection?: unknown;
      readonly fields?: readonly Readonly<Record<string, unknown>>[];
    };
    if (add.kind !== "collection.field.add" || typeof add.collection !== "string") continue;
    const collection = add.collection;
    for (const row of add.fields ?? []) {
      if (row.type !== "enum" || typeof row.name !== "string" || !Array.isArray(row.values))
        continue;
      const field = row.name;
      const named = (value: string) =>
        (row.values as readonly unknown[]).includes(value) ||
        (row.rename !== null &&
          typeof row.rename === "object" &&
          Object.hasOwn(row.rename, value)) ||
        (Array.isArray(row.remove) && row.remove.includes(value));
      const held = misfits.filter(
        (misfit) =>
          misfit.kind === "enum" &&
          misfit.entity === collection &&
          misfit.field === field &&
          misfit.value !== undefined &&
          !named(misfit.value),
      );
      if (held.length === 0) continue;
      const values = held.map((misfit) => misfit.value!);
      const one = values.length === 1;
      // The entry as sent, so a copied example keeps its `required` and `default`.
      const base = {
        name: field,
        type: "enum",
        values: row.values as readonly string[],
        ...(row.required === undefined ? {} : { required: row.required }),
        ...(row.default === undefined ? {} : { default: row.default }),
        ...(row.rename === undefined ? {} : { rename: row.rename }),
        ...(row.remove === undefined ? {} : { remove: row.remove }),
      };
      // One value left out and one new value pair, as at planning (`pairedName`); otherwise the
      // held values take placeholders.
      const declared = declaredOf?.(collection, field);
      const renames = (
        row.rename !== null && typeof row.rename === "object" ? row.rename : {}
      ) as Readonly<Record<string, string>>;
      const missing = declared?.filter((value) => !named(value)) ?? values;
      const fresh =
        declared === undefined
          ? []
          : base.values.filter(
              (value) => !declared.includes(value) && !Object.values(renames).includes(value),
            );
      const to = pairedName(missing, fresh);
      const left = to === undefined ? values : missing;
      const rename = JSON.stringify(enumRenameFormV1(base, renames, left, to, fresh));
      const remove = JSON.stringify({
        ...base,
        remove: [...((row.remove as readonly string[] | undefined) ?? []), ...values],
      });
      const holding = held
        .map(
          (misfit) =>
            `${misfit.rows} ${misfit.rows === 1 ? "record holds" : "records hold"} ${JSON.stringify(misfit.value)}`,
        )
        .join(" and ");
      return {
        code: "KST_COLLECTION_FIELD_ADD_REFUSED",
        fault: "user",
        message:
          `Nothing was saved: the values sent for ${field} of ${collection} leave out ${quoted(values)}, neither rename nor remove names ${one ? "it" : "them"}, and ${holding}. ` +
          `To rename, send ${rename}${enumRenamePlaceholdersV1(left, to, fresh)}; records that hold the old value then hold the new one. ` +
          `To remove, send ${remove}; the save asks the person what to do with those records first. To keep a value, list it in values.`,
        repair: {
          id: "fix-collection-field",
          params: { collection, reason: "enum-values", field },
        },
      };
    }
  }
  return undefined;
}

/** A renamed value of an enum field of a collection, as a field add's `rename` names it. */
export interface EnumValueRenameV1 {
  readonly collection: string;
  readonly field: string;
  readonly from: string;
  readonly to: string;
}

/**
 * The renames the `rename` members of a batch's `collection.field.add` entries name, each of a
 * collection named by name, old value to new.
 */
export function enumValueRenamesOfV1(
  entries: readonly { readonly kind: string }[],
): readonly EnumValueRenameV1[] {
  return entries.flatMap((entry) => {
    const add = entry as {
      readonly kind: string;
      readonly collection?: unknown;
      readonly fields?: readonly Readonly<Record<string, unknown>>[];
    };
    if (add.kind !== "collection.field.add" || typeof add.collection !== "string") return [];
    const collection = add.collection;
    return (add.fields ?? []).flatMap((row) => {
      const rename = row.rename;
      if (typeof row.name !== "string" || rename === null || typeof rename !== "object") return [];
      const field = row.name;
      return Object.entries(rename as Readonly<Record<string, unknown>>).flatMap(([from, to]) =>
        typeof to === "string" ? [{ collection, field, from, to }] : [],
      );
    });
  });
}

/**
 * The rules a write's declared enum renames give: each `enum` misfit whose rows hold a renamed
 * value of the field (`entity` is the collection) and that offers `map-value` to its new name
 * takes that rule, unasked, by misfit id. `asked` holds the other misfits, which the person answers.
 */
export function enumRenameRowRulesV1(
  misfits: readonly AssessedShapeMisfit[],
  renames: readonly EnumValueRenameV1[],
): {
  readonly rules: Readonly<Record<string, { readonly action: "map-value"; readonly to: string }>>;
  readonly asked: readonly AssessedShapeMisfit[];
} {
  const rules: Record<string, { readonly action: "map-value"; readonly to: string }> = {};
  if (renames.length === 0) return { rules, asked: misfits };
  const asked = misfits.filter((misfit) => {
    const rename =
      misfit.kind === "enum"
        ? renames.find(
            (row) =>
              row.collection === misfit.entity &&
              row.field === misfit.field &&
              row.from === misfit.value,
          )
        : undefined;
    if (
      rename === undefined ||
      !misfit.options.some((option) => option.action === "map-value" && option.to === rename.to)
    )
      return true;
    rules[misfit.id] = { action: "map-value", to: rename.to };
    return false;
  });
  return { rules, asked };
}

/** An enum field whose values a fields value changes (`enumValuesChangedV1`). */
export interface EnumValuesChangedV1 {
  readonly field: string;
  readonly before: readonly string[];
  readonly after: readonly string[];
  /** The colors `after` declares, as its descriptor gives them. */
  readonly colors?: Readonly<Record<string, string>>;
}

/**
 * The enum fields whose values `next` changes over `previous` (a value added or left out; an order
 * alone is no change): each a fields value, a list of `{ name, type, values, colors? }` entries (a
 * blueprint fields parameter) or an object of descriptors by name (a `Collection` instance's fields
 * slot).
 */
export function enumValuesChangedV1(
  previous: unknown,
  next: unknown,
): readonly EnumValuesChangedV1[] {
  const enums = (value: unknown) => {
    const rows: [string, unknown][] = Array.isArray(value)
      ? value.map((row: unknown) => [
          (row as { readonly name?: unknown } | null)?.name as string,
          row,
        ])
      : value !== null && typeof value === "object"
        ? Object.entries(value)
        : [];
    return new Map(
      rows.flatMap(([name, row]) => {
        const descriptor = row as {
          readonly type?: unknown;
          readonly values?: unknown;
          readonly colors?: unknown;
        } | null;
        return typeof name === "string" &&
          descriptor !== null &&
          typeof descriptor === "object" &&
          descriptor.type === "enum" &&
          Array.isArray(descriptor.values) &&
          descriptor.values.every((entry) => typeof entry === "string")
          ? [
              [
                name,
                descriptor as { readonly values: readonly string[]; readonly colors?: unknown },
              ] as const,
            ]
          : [];
      }),
    );
  };
  const before = enums(previous);
  return [...enums(next)].flatMap(([field, descriptor]) => {
    const held = before.get(field)?.values;
    if (
      held === undefined ||
      (held.length === descriptor.values.length &&
        descriptor.values.every((value) => held.includes(value)))
    )
      return [];
    const colors = descriptor.colors;
    return [
      {
        field,
        before: held,
        after: descriptor.values,
        ...(colors !== null && typeof colors === "object" && !Array.isArray(colors)
          ? { colors: colors as Readonly<Record<string, string>> }
          : {}),
      },
    ];
  });
}

/** The enum fields to which `next` adds values over `previous` (`enumValuesChangedV1`). */
export function enumValuesAddedV1(
  previous: unknown,
  next: unknown,
): readonly EnumValuesChangedV1[] {
  return enumValuesChangedV1(previous, next).filter((field) =>
    field.after.some((value) => !field.before.includes(value)),
  );
}

/**
 * `value` with each enum input entry of a changed field that lists the field's previous values
 * (`{ name, input: "enum", options }`, a form or filter entry, at any depth) listing its new ones,
 * with their colors when the entry holds colors: what a list override recorded before the values
 * changed holds after.
 */
export function enumEntriesWidenedV1(
  value: JsonValue,
  changed: readonly EnumValuesChangedV1[],
): JsonValue {
  if (Array.isArray(value)) return value.map((row) => enumEntriesWidenedV1(row, changed));
  if (value === null || typeof value !== "object") return value;
  const row = Object.fromEntries(
    Object.entries(value).map(([key, member]) => [key, enumEntriesWidenedV1(member, changed)]),
  );
  const field = changed.find((entry) => entry.field === row.name);
  if (
    field === undefined ||
    (row.input ?? row.kind) !== "enum" ||
    canonicalJson(row.options ?? null) !== canonicalJson(field.before)
  )
    return row;
  return {
    ...row,
    options: [...field.after],
    ...(Object.hasOwn(row, "colors")
      ? { colors: enumValueColorsV1(field.after, field.colors) as unknown as JsonValue }
      : {}),
  };
}

/**
 * Why a value of `values` left out of an enum field of `collection` unnamed is no removal with one
 * reading, for the refusal: the first template instance whose recorded fills hold a node (a
 * `collection` or `relatedCollection`, literal or plain) with a string equal to one of `values`
 * inside it, such as a filter preset, an aggregate column's `where`, a count card's `where` or a
 * condition's `value`, outside nested nodes. Nodes over `collection` are read first; a node over
 * another collection may filter through a relationship path to it, so it is read after them.
 * Removed, that node would match nothing. A complete list, whose string items and items' `value`
 * members hold every `declared` value and whose items hold no object, is not read: it is the
 * field's own value list (a form's options, board columns), which the field add rewrites, or a
 * filter that selects every record, the same records once a value no record holds is gone.
 * `records` undefined (the instances could not be read) refuses too. Undefined when no instance
 * names one, and the removal has one reading.
 */
export function enumValueNamedByInstanceV1(
  records: Iterable<{ readonly id: string; readonly fills: unknown }> | undefined,
  collection: string,
  values: readonly string[],
  declared: readonly string[],
): string | undefined {
  if (records === undefined)
    return `The template instances could not be read to check that none names ${quoted(values)}, so leaving ${values.length === 1 ? "it" : "them"} out of values does not remove ${values.length === 1 ? "it" : "them"}.`;
  const object = (value: unknown): value is Readonly<Record<string, unknown>> =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  const literal = (fill: unknown) => (object(fill) && fill.kind === "literal" ? fill.value : fill);
  /**
   * Whether list `value` names every declared value, as a string item or an item's `value`. A list
   * whose items hold a filter or any other object (`where`, `conditions`) is never complete: a
   * label equal to a value does not make a count card a value list.
   */
  const complete = (value: readonly unknown[]) => {
    const listed = new Set<unknown>();
    for (const row of value) {
      if (!object(row)) listed.add(row);
      else if (Object.values(row).some((member) => member !== null && typeof member === "object"))
        return false;
      else listed.add(row.value);
    }
    return declared.every((one) => listed.has(one));
  };
  /** The collection a node is over, by its `relatedCollection` or `collection`. */
  const overOf = (node: Readonly<Record<string, unknown>>) =>
    [literal(node.relatedCollection), literal(node.collection)].find(
      (value): value is string => typeof value === "string",
    );
  /**
   * The first of `values` a string inside `value` equals, outside complete value lists and nested
   * nodes over a collection (`visit` reads those itself).
   */
  const named = (value: unknown): string | undefined => {
    if (typeof value === "string") return values.includes(value) ? value : undefined;
    if (Array.isArray(value) && complete(value)) return undefined;
    if (object(value) && overOf(value) !== undefined) return undefined;
    for (const row of Array.isArray(value) ? value : object(value) ? Object.values(value) : []) {
      const found = named(row);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  // Nodes over the collection first, in every instance; then nodes over another collection,
  // which may filter through a relationship path to this one (`where: {volunteer: {role: "front
  // desk"}}`), so one that names a value keeps the refusal too.
  const listedRecords = [...records];
  for (const own of [true, false])
    for (const { id, fills } of listedRecords) {
      const visit = (node: unknown): string | undefined => {
        if (Array.isArray(node)) {
          for (const row of node) {
            const found = visit(row);
            if (found !== undefined) return found;
          }
          return undefined;
        }
        if (!object(node)) return undefined;
        const over = overOf(node);
        if (over !== undefined && (over === collection) === own)
          for (const [slot, member] of Object.entries(node)) {
            const value = named(member);
            if (value === undefined) continue;
            const shown = JSON.stringify(value);
            // A node over another collection may share the value without filtering this one.
            if (!own)
              return `Template instance ${id} names ${shown} in its ${slot}, which may filter this collection through a relationship; if it does, change it first, then send the remove form.`;
            const left = `so leaving ${shown} out of values does not remove it.`;
            if (
              slot === "where" &&
              literal(node.relatedCollection) === collection &&
              literal(node.collection) !== collection &&
              typeof node.key === "string"
            )
              return `Aggregate column ${JSON.stringify(node.key)} of template instance ${id} filters on ${shown}, ${left} Change that column's where first, then send the remove form.`;
            if (slot === "filterPresets")
              return `Template instance ${id} has a filter preset on ${shown}, ${left} To remove it, first take it out of that instance's filterPresets, then send the remove form.`;
            return `Template instance ${id} names ${shown} in its ${slot}, ${left} Change that instance first, then send the remove form.`;
          }
        return visit(Object.values(node));
      };
      const found = visit(fills);
      if (found !== undefined) return found;
    }
  return undefined;
}
