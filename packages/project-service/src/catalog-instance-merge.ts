/**
 * An update of a diverged template instance merged with its hand edits
 * ([Catalog: Instances](../../../docs/specs/catalog.md#instances)).
 *
 * Per member address, `base` is the fill at the recorded fills, `theirs` the member as the source
 * holds it, `ours` the fill at the next fills. Each is projected as the seal projects it (own name
 * and member references as placeholders), merged by `mergeNfTreesV1`, and mapped back to `ours`'
 * names, which `instance.update` renames to the members' current ones. A conflict anywhere refuses
 * the whole instance; nothing is written partially.
 */
import {
  atomAt,
  atomCount,
  forEachChild,
  nodeAtPath,
  withInstanceMetadataV1,
  type NormNode,
} from "@karst/nf-core";
import {
  Attr,
  CollectionDecl,
  Element,
  JsxText,
  MethodProp,
  ObjectLit,
  Prop,
  StrLit,
} from "@karst/nf-core/nodes";
import {
  collectionDeclarationCall,
  instanceDeclarationProjectionV1,
  instanceMemberPlaceholderV1,
  mergeNfTreesV1,
  type FilledTemplate,
  type NfMergeConflictReasonV1,
  type NfMergeRegionV1,
  type NfMergeRestoreV1,
  type TemplateFillValue,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import type { NfInstanceNodePairV1 } from "@karst/nf-transform/nf-operations";
import { libraryTemplateTableJsonV1 } from "./library-templates.js";

type Path = readonly number[];

export interface CatalogMergeMemberV1 {
  readonly key: string;
  readonly use: number;
  readonly name: string;
  readonly declaration: NormNode;
  /** The module holding the member (`theirs`). */
  readonly path?: string;
}

/** One conflict of a refused merge: the member, the slot whose output holds it, why, and each side's node. */
export interface CatalogMergeConflictV1 {
  readonly member: string;
  readonly path?: string;
  readonly slot?: string;
  readonly reason: NfMergeConflictReasonV1;
  readonly edit: string;
  readonly update: string;
}

/** What a merged update kept: the members holding hand edits and each kept edit, described. */
export interface CatalogInstanceMergedV1 {
  readonly id: string;
  readonly members: readonly string[];
  readonly kept: readonly string[];
}

export type CatalogMemberMergeV1 =
  | {
      readonly kind: "merged";
      /** Each member address's merged declaration in `ours`' names, without its marker. */
      readonly declarations: ReadonlyMap<string, NormNode>;
      readonly nodePairs: readonly NfInstanceNodePairV1[];
      readonly members: readonly string[];
      readonly kept: readonly string[];
      /** Whether each merged member is `ours`' (the hand edits are all the update's too). */
      readonly fill: boolean;
    }
  | { readonly kind: "conflict"; readonly conflicts: readonly CatalogMergeConflictV1[] };

const catalogMemberAddressV1 = (member: { readonly key: string; readonly use: number }) =>
  JSON.stringify([member.key, member.use]);

/**
 * The slot address (`list/columns`) whose fill holds `path` of member `key` in `fill`'s output:
 * the hole under the deepest template node the node map tracks above it. Template code that is no
 * hole (an element the hand edit removed) names the slots under that node whose value `fill`
 * changes from `previous`, several joined by ", ". `origins` gives each child key's item, `tables`
 * each item's table. Undefined when no slot can be named.
 */
export function catalogSlotAtV1(
  fill: FilledTemplate,
  previous: Readonly<Record<string, TemplateFillValue>>,
  origins: ReadonlyMap<string, readonly string[]>,
  tables: ReadonlyMap<string, TemplateSlotTable>,
  key: string,
  path: Path,
): string | undefined {
  let deepest: FilledTemplate["nodeMap"][number] | undefined;
  for (const entry of fill.nodeMap)
    if (
      catalogMemberAddressV1(entry.member) === key &&
      entry.filledPath.length <= path.length &&
      entry.filledPath.every((step, index) => path[index] === step) &&
      (deepest === undefined || entry.filledPath.length > deepest.filledPath.length)
    )
      deepest = entry;
  if (deepest === undefined) return undefined;
  const item = origins.get(deepest.origin.key)?.[0];
  const table = item === undefined ? undefined : tables.get(item);
  if (table === undefined) return undefined;
  const at = deepest.templatePath;
  const hole =
    path.length > deepest.filledPath.length ? [...at, path[deepest.filledPath.length]!] : at;
  const same = (a: Path, b: Path) => a.length === b.length && a.every((step, i) => b[i] === step);
  const prefix = childSlotPrefix(fill.fills, deepest.origin.key);
  const named = (id: string) => (prefix === undefined || prefix === "" ? id : `${prefix}/${id}`);
  const slot = table.slots.find((row) =>
    row.occurrences.some((occurrence) => same(occurrence.path, hole)),
  );
  if (slot !== undefined) return named(slot.id);
  const before = childFillsOf(previous, deepest.origin.key),
    after = childFillsOf(fill.fills, deepest.origin.key);
  const value = (fills: typeof before, id: string) => {
    const row = fills?.[id];
    return row === undefined ? undefined : libraryTemplateTableJsonV1(row);
  };
  const changed = table.slots.filter(
    (row) =>
      row.occurrences.some(
        (occurrence) =>
          occurrence.path.length > at.length && at.every((step, i) => occurrence.path[i] === step),
      ) && value(before, row.id) !== value(after, row.id),
  );
  return changed.length === 0 ? undefined : changed.map((row) => named(row.id)).join(", ");
}

/** The fills of child `key` in `fills`, `fills` itself for the root. */
function childFillsOf(
  fills: Readonly<Record<string, TemplateFillValue>>,
  key: string,
): Readonly<Record<string, TemplateFillValue>> | undefined {
  if (key === "root") return fills;
  for (const value of Object.values(fills)) {
    const rows =
      value.kind === "child-template" ? [value] : value.kind === "child-list" ? value.items : [];
    for (const row of rows) {
      if (row.key === key) return row.fills;
      const inner = childFillsOf(row.fills, key);
      if (inner !== undefined) return inner;
    }
  }
  return undefined;
}

/** The slot path down to child `key` in `fills` (`list`, `actions[0]`), "" for the root. */
function childSlotPrefix(
  fills: Readonly<Record<string, TemplateFillValue>>,
  key: string,
  at = "",
): string | undefined {
  if (key === "root") return "";
  for (const [slot, value] of Object.entries(fills)) {
    const rows =
      value.kind === "child-template"
        ? [[value, `${at}${slot}`] as const]
        : value.kind === "child-list"
          ? value.items.map((item, index) => [item, `${at}${slot}[${index}]`] as const)
          : [];
    for (const [row, path] of rows) {
      if (row.key === key) return path;
      const inner = childSlotPrefix(row.fills, key, `${path}/`);
      if (inner !== undefined) return inner;
    }
  }
  return undefined;
}

/** A short name for the node at `path`: its own form, then the attribute and element it lies in. */
function described(root: NormNode, path: Path): string {
  const node = nodeAtPath(root, path);
  if (node === undefined) return "code";
  const own = Attr.is(node)
    ? `attribute ${Attr.name(node)}`
    : Prop.is(node)
      ? `property ${Prop.key(node)}`
      : MethodProp.is(node)
        ? `method ${MethodProp.key(node)}`
        : Element.is(node)
          ? `<${Element.tag(node)}>`
          : StrLit.is(node)
            ? JSON.stringify(cut(StrLit.value(node)))
            : JsxText.is(node)
              ? `text ${JSON.stringify(cut(JsxText.text(node).trim()))}`
              : ObjectLit.is(node)
                ? entryOf(node)
                : `${node.kind}`;
  let attribute: string | undefined, element: string | undefined;
  for (let length = path.length - 1; length >= 0 && element === undefined; length -= 1) {
    const above = nodeAtPath(root, path.slice(0, length))!;
    if (attribute === undefined && (Attr.is(above) || Prop.is(above)))
      attribute = Attr.is(above) ? `attribute ${Attr.name(above)}` : `property ${Prop.key(above)}`;
    else if (Element.is(above)) element = `<${Element.tag(above)}>`;
  }
  return [
    own,
    attribute === undefined ? [] : [`in ${attribute}`],
    element === undefined ? [] : [`of ${element}`],
  ]
    .flat()
    .join(" ");
}

/** An object literal as its identifying property, such as `entry {name: "title"}`. */
function entryOf(node: NormNode): string {
  const props = new Map<string, string>();
  forEachChild(node, (child) => {
    if (!Prop.is(child)) return;
    const value = Prop.value(child);
    if (StrLit.is(value)) props.set(Prop.key(child), StrLit.value(value));
  });
  const key = ["key", "name", "id", "label", "value"].find((name) => props.has(name));
  return key === undefined ? "entry" : `entry {${key}: ${JSON.stringify(cut(props.get(key)!))}}`;
}

const cut = (text: string) => (text.length > 40 ? `${text.slice(0, 37)}...` : text);

/** Whether `visit` returns true for some atom of `node` or its descendants. */
function someAtom(node: NormNode, visit: (atom: string) => boolean): boolean {
  for (let index = 0; index < atomCount(node); index += 1)
    if (visit(atomAt(node, index)!)) return true;
  let found = false;
  forEachChild(node, (child) => {
    found ||= someAtom(child, visit);
  });
  return found;
}

/**
 * The fields a write lists again of a collection whose declaration a hand edit removed them from,
 * by collection: the update puts them back (`NfMergeRestoreV1`) instead of keeping the removal.
 */
export type CatalogRestoredFieldsV1 = ReadonlyMap<string, ReadonlySet<string>>;

/** The fields object literal of collection declaration `node` as `restored` names it: its path and the fields put back. */
function restoredFieldsOf(
  node: NormNode,
  restored: CatalogRestoredFieldsV1 | undefined,
): NfMergeRestoreV1[] {
  const call = restored === undefined ? undefined : collectionDeclarationCall(node);
  const name = call === undefined ? undefined : CollectionDecl.name(call);
  const keys =
    name !== undefined && StrLit.is(name) ? restored!.get(StrLit.value(name)) : undefined;
  if (keys === undefined) return [];
  const fields = CollectionDecl.fields(call!);
  const pathTo = (at: NormNode, path: readonly number[]): readonly number[] | undefined => {
    if (at === fields) return path;
    let found: readonly number[] | undefined;
    forEachChild(at, (child, index) => {
      found ??= pathTo(child, [...path, index]);
    });
    return found;
  };
  const owner = pathTo(node, []);
  return owner === undefined ? [] : [{ owner, keys }];
}

/**
 * Merges every member of one instance. `references` gives each `theirs` member's projection
 * references (the seal's); `templatePairs` the template-identity pairs from `base`'s node map to
 * `ours`' (as a clean update pairs comments); `slotAt` the slot whose output holds a path of an
 * `ours` member; `restored` the fields of a collection declaration the update puts back where a
 * hand edit removed them.
 */
export function mergeCatalogInstanceMembersV1(input: {
  readonly base: readonly CatalogMergeMemberV1[];
  readonly theirs: readonly (CatalogMergeMemberV1 & {
    readonly references?: ReadonlyMap<string, string>;
  })[];
  readonly ours: readonly CatalogMergeMemberV1[];
  readonly templatePairs: readonly NfInstanceNodePairV1[];
  readonly slotAt: (address: string, path: Path) => string | undefined;
  readonly restored?: CatalogRestoredFieldsV1;
}): CatalogMemberMergeV1 {
  const address = catalogMemberAddressV1;
  const base = new Map(input.base.map((member) => [address(member), member]));
  const theirs = new Map(input.theirs.map((member) => [address(member), member]));
  const ours = new Map(input.ours.map((member) => [address(member), member]));
  // Each member address gets one placeholder name no code of the three sides spells, so the
  // projection maps back exactly and stays valid NF (the seal's `$m:<key>:<use>` is no binding name).
  const all = [...input.base, ...input.theirs, ...input.ours];
  const spelled = new Set<string>();
  for (const member of all)
    someAtom(member.declaration, (atom) => {
      spelled.add(atom);
      return false;
    });
  const placeholders = new Map<string, string>();
  for (const key of new Set([...base.keys(), ...theirs.keys(), ...ours.keys()])) {
    let name = `$member${placeholders.size}`;
    while (spelled.has(name)) name += "$";
    placeholders.set(key, name);
  }
  const placeholder = (member: { readonly key: string; readonly use: number }) =>
    placeholders.get(address(member))!;
  const refs = (members: readonly CatalogMergeMemberV1[]) =>
    new Map(members.map((member) => [member.name, placeholder(member)]));
  const baseRefs = refs(input.base),
    oursRefs = refs(input.ours);
  // The seal's references name members by their seal placeholders.
  const sealed = new Map(
    [...placeholders].map(([key, name]) => {
      const [memberKey, use] = JSON.parse(key) as [string, number];
      return [instanceMemberPlaceholderV1(memberKey, use), name] as const;
    }),
  );
  const theirsRefs = (references: ReadonlyMap<string, string> | undefined) =>
    new Map(
      [...(references ?? [])].flatMap(([name, target]) =>
        sealed.has(target) ? [[name, sealed.get(target)!] as const] : [],
      ),
    );
  const back = new Map(input.ours.map((member) => [placeholder(member), member.name]));
  const unmapped = new Set([...placeholders.values()].filter((name) => !back.has(name)));
  const project = (member: CatalogMergeMemberV1, references: ReadonlyMap<string, string>) =>
    instanceDeclarationProjectionV1(member.declaration, placeholder(member), references);
  const conflicts: CatalogMergeConflictV1[] = [];
  const declarations = new Map<string, NormNode>();
  const nodePairs: NfInstanceNodePairV1[] = [];
  const paired = new Set<string>();
  const members: string[] = [];
  const kept: string[] = [];
  let fill = true;
  const pair = (key: string, previous: Path, next: Path, physical: NormNode) => {
    const member = JSON.parse(key) as [string, number];
    const before = JSON.stringify([key, previous]);
    if (paired.has(before) || nodeAtPath(physical, previous) === undefined) return;
    paired.add(before);
    nodePairs.push({
      previous: { member: { key: member[0], use: member[1] }, filledPath: previous },
      next: { member: { key: member[0], use: member[1] }, filledPath: next },
    });
  };
  for (const key of new Set([...base.keys(), ...theirs.keys(), ...ours.keys()])) {
    const b = base.get(key),
      t = theirs.get(key),
      o = ours.get(key);
    if (o !== undefined && b === undefined && t === undefined) {
      declarations.set(key, withInstanceMetadataV1(o.declaration));
      continue;
    }
    const tProjected = t === undefined ? undefined : project(t, theirsRefs(t.references));
    const bProjected = b === undefined ? undefined : project(b, baseRefs);
    // A member the source holds beyond the recorded ones, or one the update removes after it was edited.
    if (b === undefined || t === undefined || o === undefined) {
      if (b !== undefined && t !== undefined && tProjected!.id === bProjected!.id) continue;
      if (t === undefined) continue;
      conflicts.push({
        member: t.name,
        ...(t.path === undefined ? {} : { path: t.path }),
        reason: "removed-changed",
        edit: t.name,
        update: o === undefined ? `${t.name} by removing it` : `${t.name} by adding it`,
      });
      continue;
    }
    const oProjected = project(o, oursRefs);
    const result = mergeNfTreesV1(
      bProjected!,
      tProjected!,
      oProjected,
      restoredFieldsOf(bProjected!, input.restored),
    );
    if (result.kind === "conflict") {
      for (const row of result.conflicts) {
        const slot = input.slotAt(key, row.ours);
        conflicts.push({
          member: t.name,
          ...(t.path === undefined ? {} : { path: t.path }),
          ...(slot === undefined ? {} : { slot }),
          reason: row.reason,
          edit: described(t.declaration, row.theirs),
          update: described(o.declaration, row.ours),
        });
      }
      continue;
    }
    if (result.node.id !== oProjected.id) fill = false;
    const merged = instanceDeclarationProjectionV1(result.node, o.name, back);
    if (someAtom(merged, (atom) => unmapped.has(atom))) {
      conflicts.push({
        member: t.name,
        ...(t.path === undefined ? {} : { path: t.path }),
        reason: "removed-changed",
        edit: t.name,
        update: `a member ${t.name} reads by removing it`,
      });
      continue;
    }
    declarations.set(key, merged);
    if (result.kept.length > 0) {
      members.push(t.name);
      for (const row of result.kept)
        kept.push(
          `${t.name}: ${row.change} ${
            row.change === "added"
              ? described(t.declaration, row.theirs!)
              : described(b.declaration, row.base!)
          }`,
        );
    }
    regions(key, result.regions, withInstanceMetadataV1(t.declaration));
  }
  if (conflicts.length > 0) return { kind: "conflict", conflicts };
  return { kind: "merged", declarations, nodePairs, members, kept, fill };

  /** Comments follow kept `theirs` nodes, and template identity inside code taken from `ours`. */
  function regions(key: string, rows: readonly NfMergeRegionV1[], physical: NormNode) {
    for (const region of rows) {
      if (region.from === "node") {
        pair(key, region.theirs, region.merged, physical);
        continue;
      }
      if (region.from === "theirs") {
        const visit = (node: NormNode, relative: number[]) => {
          pair(key, [...region.theirs, ...relative], [...region.merged, ...relative], physical);
          forEachChild(node, (child, index) => visit(child, [...relative, index]));
        };
        const node = nodeAtPath(physical, region.theirs);
        if (node !== undefined) visit(node, []);
        continue;
      }
      const under = (prefix: Path, path: Path) =>
        prefix.length <= path.length && prefix.every((step, index) => path[index] === step);
      for (const row of input.templatePairs) {
        if (
          address(row.previous.member) !== key ||
          address(row.next.member) !== key ||
          !under(region.base, row.previous.filledPath) ||
          !under(region.ours, row.next.filledPath)
        )
          continue;
        pair(
          key,
          [...region.theirs, ...row.previous.filledPath.slice(region.base.length)],
          [...region.merged, ...row.next.filledPath.slice(region.ours.length)],
          physical,
        );
      }
    }
  }
}
