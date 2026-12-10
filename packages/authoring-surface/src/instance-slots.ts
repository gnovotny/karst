/**
 * A template instance record's fills in request form, and the slot writes an `instance.update`
 * restates. Pure helpers over recorded JSON; the classifier and the field add share them.
 */
import type { JsonValue } from "@karst/nf-core";
import type {
  SourceTargetTemplateFillsV1,
  SourceTargetTemplateFillValueV1,
  SourceTargetTemplateRefV1,
} from "./source-target-contract.js";

type Recorded = Readonly<Record<string, JsonValue>>;
const object = (value: JsonValue | undefined): value is Recorded =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A recorded catalog item (`library:<Name>`, `project:<path>#<Name>`) as a request's template reference. */
export function instanceTemplateRefV1(item: string): SourceTargetTemplateRefV1 {
  if (item.startsWith("library:")) return { library: item.slice(8) };
  const hash = item.lastIndexOf("#");
  if (item.startsWith("project:") && hash > 8)
    return { project: { path: item.slice(8, hash), export: item.slice(hash + 1) } };
  throw new TypeError("instance item is not a catalog identity");
}

/** An instance record's fills in request form: each child with its key and template, as an update restates it. */
export function instanceSlotFillsV1(
  fills: Readonly<Record<string, JsonValue>>,
): SourceTargetTemplateFillsV1 {
  const child = (value: Record<string, unknown>) => ({
    ...(typeof value.key === "string" ? { key: value.key } : {}),
    template: instanceTemplateRefV1(String(value.item)),
    fills: instanceSlotFillsV1(value.fills as Readonly<Record<string, JsonValue>>),
  });
  return Object.fromEntries(
    Object.entries(fills).map(([name, value]) => {
      if (object(value) && value.kind === "child-template")
        return [name, { kind: "child-template", ...child(value) }];
      if (object(value) && value.kind === "child-list" && Array.isArray(value.items))
        return [
          name,
          {
            kind: "child-list",
            items: value.items.map((row) => child(row as Record<string, unknown>)),
          },
        ];
      return [name, value as SourceTargetTemplateFillValueV1];
    }),
  );
}

/** `fills` with `value` at `path` (`instanceSlotPathV1`). */
export function withInstanceSlotValueV1(
  fills: SourceTargetTemplateFillsV1,
  path: readonly (string | number)[],
  value: SourceTargetTemplateFillValueV1,
): SourceTargetTemplateFillsV1 {
  const replace = (current: JsonValue, at: number): JsonValue => {
    if (at === path.length) return value as unknown as JsonValue;
    const key = path[at]!;
    if (Array.isArray(current) && typeof key === "number")
      return current.map((item, index) => (index === key ? replace(item, at + 1) : item));
    if (!object(current) || typeof key !== "string")
      throw new TypeError("recorded instance slot path is unavailable");
    return { ...current, [key]: replace(current[key]!, at + 1) };
  };
  return replace(fills as unknown as JsonValue, 0) as unknown as SourceTargetTemplateFillsV1;
}

/**
 * The path of the slot at `address` (`list/rowActions[1]/fields`) in `fills`, as
 * `withInstanceSlotValueV1` takes it. Undefined when a node on the way is not recorded.
 */
export function instanceSlotPathV1(
  fills: SourceTargetTemplateFillsV1,
  address: string,
): readonly (string | number)[] | undefined {
  const steps = address.split("/");
  const slot = steps.pop()!;
  const path: (string | number)[] = [];
  let at = fills;
  for (const step of steps) {
    const listed = /^(.+)\[(\d+)\]$/u.exec(step);
    const value = at[listed?.[1] ?? step];
    if (listed === null) {
      if (value?.kind !== "child-template") return undefined;
      path.push(step, "fills");
      at = value.fills;
      continue;
    }
    const child = value?.kind === "child-list" ? value.items[Number(listed[2])] : undefined;
    if (child === undefined) return undefined;
    path.push(listed[1]!, "items", Number(listed[2]), "fills");
    at = child.fills;
  }
  return slot === "" ? undefined : [...path, slot];
}

/**
 * The fills of an update that writes `value` at `address` alone: the path down to that slot, each
 * child on it and each sibling in its list kept by key and template with nothing else restated,
 * so every other slot keeps what it records or derives. Undefined when a node on the way is not
 * recorded or a child has no key.
 */
export function instanceSlotOnlyV1(
  fills: Readonly<Record<string, JsonValue>>,
  address: string,
  value: SourceTargetTemplateFillValueV1,
): SourceTargetTemplateFillsV1 | undefined {
  const steps = address.split("/");
  const slot = steps.pop()!;
  type Child = { readonly key?: string; readonly template: unknown };
  const bare = (row: Child) =>
    row.key === undefined ? undefined : { key: row.key, template: row.template, fills: {} };
  const down = (
    at: SourceTargetTemplateFillsV1,
    index: number,
  ): SourceTargetTemplateFillsV1 | undefined => {
    if (index === steps.length) return { [slot]: value };
    const listed = /^(.+)\[(\d+)\]$/u.exec(steps[index]!);
    const name = listed?.[1] ?? steps[index]!;
    const held = at[name];
    if (listed === null) {
      if (held?.kind !== "child-template") return undefined;
      const inner = down(held.fills, index + 1);
      const kept = bare(held);
      return inner === undefined || kept === undefined
        ? undefined
        : ({ [name]: { kind: "child-template", ...kept, fills: inner } } as never);
    }
    if (held?.kind !== "child-list") return undefined;
    const position = Number(listed[2]);
    const row = held.items[position];
    const inner = row === undefined ? undefined : down(row.fills, index + 1);
    const items = held.items.map((item, at) => {
      const kept = bare(item);
      return kept === undefined || at !== position ? kept : { ...kept, fills: inner };
    });
    return inner === undefined || items.some((item) => item === undefined)
      ? undefined
      : ({ [name]: { kind: "child-list", items } } as never);
  };
  return down(instanceSlotFillsV1(fills), 0);
}

/**
 * One instance update of `writes`: each value written into one copy of the recorded `fills` at its
 * address (or its `path`, when given), so two places under one root slot are one fill; the written
 * root slots, whole. `missing`: the first address the record holds no slot at.
 */
export function instanceSlotWritesV1(
  fills: Readonly<Record<string, JsonValue>>,
  writes: readonly {
    readonly address: string;
    readonly path?: readonly (string | number)[];
    readonly value: SourceTargetTemplateFillValueV1;
  }[],
): { readonly fills: SourceTargetTemplateFillsV1 } | { readonly missing: string } {
  let copy = instanceSlotFillsV1(fills);
  const roots = new Set<string>();
  for (const { address, value, path = instanceSlotPathV1(copy, address) } of writes) {
    if (path === undefined) return { missing: address };
    copy = withInstanceSlotValueV1(copy, path, value);
    roots.add(path[0] as string);
  }
  return { fills: Object.fromEntries([...roots].map((root) => [root, copy[root]!])) };
}

/**
 * Two `instanceSlotOnlyV1` fills of one record as one: each child merged by name, each child list
 * by position, a slot either gives kept. They write distinct addresses, so no slot is in both.
 */
export function instanceSlotOnlyMergedV1(
  left: SourceTargetTemplateFillsV1,
  right: SourceTargetTemplateFillsV1,
): SourceTargetTemplateFillsV1 {
  const merge = (a: JsonValue, b: JsonValue | undefined): JsonValue => {
    if (b === undefined) return a;
    if (Array.isArray(a) && Array.isArray(b)) return a.map((item, at) => merge(item, b[at]));
    if (!object(a) || !object(b) || a.kind === "literal") return a;
    return Object.fromEntries(
      [...new Set([...Object.keys(a), ...Object.keys(b)])].map((key) => [
        key,
        a[key] === undefined ? b[key]! : merge(a[key], b[key]),
      ]),
    );
  };
  return merge(
    left as unknown as JsonValue,
    right as unknown as JsonValue,
  ) as unknown as SourceTargetTemplateFillsV1;
}
