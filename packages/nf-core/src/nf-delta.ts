/**
 * NF deltas: an NF record or a unit sent as its change
 * from a basis the host already holds.
 *
 * Problem: an edit to one component changes its module's unit, and the whole unit traveled: about
 * 71 KB for a module of 15 cards, nearly all of it the module NF and site rows the host already
 * holds from the basis unit.
 *
 * Example: the host holds unit u1 of `cards.tsx`; the edit changes one text atom of `Card3`. The
 * delta carries the new text node and its ancestors (each a node record whose other children are
 * indexes into u1's node table), two copy runs of u1's wire site rows around the rows whose
 * relative span changed, and the unit fields that differ.
 *
 * The host trusts the issuer: it checks only what building needs, a known basis
 * and in-range indexes, and does not re-encode or hash the result. The issuer applies each delta it
 * sends with `applyNfUnitDeltaV1` to the basis as the host holds it and refuses to send one
 * whose result does not encode to the target's bytes.
 *
 * Browser-safe: no Node imports.
 */
import { canonicalJsonEqual } from "@karst/crypto";

import { wireNodeOf, wireNodeTable } from "./codec";
import type { JsonValue } from "./json-value";
import type { NormKind } from "./kinds";
import type { NormNode } from "./node";
import {
  arr,
  canonicalUnitOrder,
  checkUnitModule,
  expandSiteRows,
  NfUnitError,
  ownUnit,
  rec,
  refuse,
  str,
  uint,
  wireSiteRowsOf,
  type DecodedNfUnitV1,
  type NfUnitV1,
  type WireSiteRow,
} from "./nf-unit";

// ── Field delta ─────────────────────────────────────────────────────────────

/**
 * A value as its change from a basis value. `set`: each field outside the keyed row tables that
 * differs, as the target has it. `put`: per keyed table, the target rows the basis lacks or holds
 * differently. `drop`: per keyed table, the keys of the basis rows the target lacks. Each member
 * names only the fields or tables that change.
 */
export interface NfFieldDeltaV1 {
  readonly set: { readonly [field: string]: JsonValue };
  readonly put: { readonly [table: string]: readonly JsonValue[] };
  readonly drop: { readonly [table: string]: readonly (readonly string[])[] };
}

type Fields = Readonly<Record<string, unknown>>;
/** Keyed row tables, each with its row key. */
export type RowKeys = Readonly<Record<string, (row: any) => readonly string[]>>;

/** @internal `to` as its change from `from`; both hold every field in `scalars` and `tables`. */
export function fieldDeltaV1(
  from: Fields,
  to: Fields,
  scalars: readonly string[],
  tables: RowKeys,
): NfFieldDeltaV1 {
  const set: Record<string, JsonValue> = {};
  const put: Record<string, JsonValue[]> = {};
  const drop: Record<string, string[][]> = {};
  for (const field of scalars) {
    if (!canonicalJsonEqual(from[field], to[field])) set[field] = to[field] as JsonValue;
  }
  for (const [table, keyOf] of Object.entries(tables)) {
    const held = new Map(
      (from[table] as readonly unknown[]).map((row) => [JSON.stringify(keyOf(row)), row]),
    );
    const changed = (to[table] as readonly JsonValue[]).filter((row) => {
      const key = JSON.stringify(keyOf(row));
      const basis = held.get(key);
      const kept = held.delete(key);
      return !kept || !canonicalJsonEqual(basis, row);
    });
    if (changed.length > 0) put[table] = changed;
    if (held.size > 0) drop[table] = [...held.keys()].map((key) => JSON.parse(key) as string[]);
  }
  return Object.freeze({ set, put, drop });
}

/**
 * @internal The fields `set`, `put` and `drop` (wire members) make of `basis`, keyed tables in
 * basis order with new rows last; the caller orders and validates the result.
 */
export function applyFieldDeltaV1(
  basis: Fields,
  delta: { readonly set: unknown; readonly put: unknown; readonly drop: unknown },
  scalars: readonly string[],
  tables: RowKeys,
  field: string,
): Record<string, unknown> {
  const tableNames = Object.keys(tables);
  const set = rec(delta.set, [], scalars, `${field}.set`);
  const put = rec(delta.put, [], tableNames, `${field}.put`);
  const drop = rec(delta.drop, [], tableNames, `${field}.drop`);
  const next: Record<string, unknown> = { ...basis, ...set };
  for (const [table, keyOf] of Object.entries(tables)) {
    if (!Object.hasOwn(put, table) && !Object.hasOwn(drop, table)) continue;
    const rows = new Map(
      (next[table] as readonly unknown[]).map((row) => [JSON.stringify(keyOf(row)), row]),
    );
    arr(drop[table] ?? [], `${field}.drop.${table}`, (key, at) => {
      if (!rows.delete(JSON.stringify(arr(key, at, str)))) refuse("malformed", at);
    });
    arr(put[table] ?? [], `${field}.put.${table}`, (row, at) => {
      let key: string;
      try {
        key = JSON.stringify(keyOf(row));
      } catch {
        return refuse("malformed", at);
      }
      rows.set(key, row);
    });
    next[table] = [...rows.values()];
  }
  return next;
}

// ── Unit delta ──────────────────────────────────────────────────────────────

/**
 * One target node the basis module lacks: kind, atoms and id as literals, export flags (1 exported,
 * 2 default export), and each child as a reference. A reference `r >= 0` is the basis node at
 * index `r` of `wireNodeTable(basis)`; `r < 0` is the delta node at index `-1 - r`, which precedes
 * it.
 */
export type NfDeltaNodeV1 = readonly [
  kind: string,
  atoms: readonly string[],
  children: readonly number[],
  id: string,
  flags: number,
];

/** A copy of `count` consecutive basis wire site rows from index `from`. */
export type NfSiteCopyV1 = readonly [from: number, count: number];

/** A client unit as its change from a basis unit of the same path. */
export interface NfUnitDeltaV1 extends NfFieldDeltaV1 {
  /** The target module NF: its root reference and the nodes the basis lacks, in post-order. */
  readonly module: { readonly root: number; readonly nodes: readonly NfDeltaNodeV1[] };
  /** The target's wire site rows: copy runs of the basis rows, and literal rows. */
  readonly sites: readonly (NfSiteCopyV1 | WireSiteRow)[];
}

/** Keyed unit tables (the encoder's `canonicalUnitOrder` keys). */
const UNIT_TABLES: RowKeys = Object.freeze({
  imports: (r: NfUnitV1["imports"][number]) => [r.local],
  exports: (r: NfUnitV1["exports"][number]) => [r.exportName],
  owned: (r: NfUnitV1["owned"][number]) => [r.localName],
  environment: (r: NfUnitV1["environment"][number]) => [r.localSlot],
  crossHost: (r: NfUnitV1["crossHost"][number]) => [r.localSlot],
  operations: (r: NfUnitV1["operations"][number]) => [r.serverReferenceId],
  queries: (r: NfUnitV1["queries"][number]) => [r.queryId],
  actions: (r: NfUnitV1["actions"][number]) => [r.declarationNodeId],
  reads: (r: NfUnitV1["reads"][number]) => [r.queryUseSiteId],
});
/** The other unit fields, set whole. `module` and `sites` travel in their own members. */
const UNIT_SCALARS = [
  "abi",
  "projection",
  "linkingAbi",
  "path",
  "moduleId",
  "profile",
  "body",
  "bindings",
  "initDependencies",
  "server",
  "summary",
] as const;

function flagsOf(node: NormNode): number {
  return (node.exported === true ? 1 : 0) | (node.defaultExport === true ? 2 : 0);
}

/** A wire site row's ref: site number and container. */
function siteRefKey(row: WireSiteRow): string {
  return JSON.stringify([row[1], row[2]]);
}

/** `target` as its change from `basis`: two client units of one path, as their issuer holds them. */
export function nfUnitDeltaV1(basis: DecodedNfUnitV1, target: DecodedNfUnitV1): NfUnitDeltaV1 {
  if (
    basis.unit.projection !== "client" ||
    target.unit.projection !== "client" ||
    basis.unit.path !== target.unit.path
  ) {
    refuse("malformed", "delta");
  }
  // Merkle ids: a target node the basis has (with the same export flags) is that whole subtree.
  const table = wireNodeTable(basis.node);
  const held = new Map<string, number>();
  table.forEach((node, index) => held.set(node.id, index));
  const nodes: NfDeltaNodeV1[] = [];
  const sent = new Map<string, number>();
  const visit = (node: NormNode): number => {
    const index = held.get(node.id);
    if (index !== undefined && flagsOf(table[index]!) === flagsOf(node)) return index;
    const known = sent.get(node.id);
    if (known !== undefined) return known;
    const children = node.children.map(visit);
    nodes.push([node.kind, node.atoms, children, node.id, flagsOf(node)]);
    sent.set(node.id, -nodes.length);
    return -nodes.length;
  };
  const root = visit(target.node);

  // One pass by ref: each maximal stretch of target rows equal to consecutive basis rows is a copy.
  const basisWire = wireSiteRowsOf(basis.unit.sites, basis.unit.path);
  const basisIndex = new Map(basisWire.map((row, index) => [siteRefKey(row), index]));
  const targetRows = wireSiteRowsOf(target.unit.sites, target.unit.path);
  const sites: (NfSiteCopyV1 | WireSiteRow)[] = [];
  for (let index = 0; index < targetRows.length;) {
    const row = targetRows[index]!;
    const from = basisIndex.get(siteRefKey(row));
    let count = 0;
    while (
      from !== undefined &&
      index + count < targetRows.length &&
      from + count < basisWire.length &&
      canonicalJsonEqual(basisWire[from + count], targetRows[index + count])
    )
      count += 1;
    if (count === 0) {
      sites.push(row);
      index += 1;
    } else {
      sites.push([from!, count]);
      index += count;
    }
  }
  const fields = fieldDeltaV1(
    basis.unit as unknown as Fields,
    target.unit as unknown as Fields,
    UNIT_SCALARS,
    UNIT_TABLES,
  );
  return Object.freeze({ ...fields, module: Object.freeze({ root, nodes }), sites });
}

/**
 * The unit `value` (a wire unit delta) makes of `basis`, the unit the host holds. Basis nodes are
 * reused, so an unchanged subtree is the basis node object. Refuses KST_EXECUTION_UNIT_UNDECODABLE `malformed` (at
 * `field`) for a delta it cannot build: a bad shape, a dangling or forward node reference, or a copy
 * run outside the basis rows.
 */
export function applyNfUnitDeltaV1(
  basis: DecodedNfUnitV1,
  value: unknown,
  field: string,
): DecodedNfUnitV1 {
  const delta = rec(value, ["module", "sites", "set", "put", "drop"], [], field);
  const module = rec(delta.module, ["root", "nodes"], [], `${field}.module`);
  const table = wireNodeTable(basis.node);
  const built: NormNode[] = [];
  const resolve = (ref: unknown, at: string): NormNode => {
    if (typeof ref !== "number" || !Number.isSafeInteger(ref)) return refuse("malformed", at);
    const node = ref >= 0 ? table[ref] : built[-1 - ref];
    return node ?? refuse("malformed", at);
  };
  arr(module.nodes, `${field}.module.nodes`, (item, at) => {
    if (!Array.isArray(item) || item.length !== 5) refuse("malformed", at);
    const [kind, atoms, children, id, flags] = item as unknown[];
    if (
      typeof kind !== "string" ||
      !Array.isArray(atoms) ||
      !Array.isArray(children) ||
      typeof id !== "string" ||
      (flags !== 0 && flags !== 1 && flags !== 2 && flags !== 3)
    )
      refuse("malformed", at);
    const owned: string[] = [];
    for (const atom of atoms as unknown[])
      owned.push(typeof atom === "string" ? atom : refuse("malformed", at));
    // `built` holds only the preceding nodes, so a forward reference does not resolve.
    const linked: NormNode[] = [];
    for (const child of children as unknown[]) linked.push(resolve(child, at));
    built.push(
      wireNodeOf(
        kind as NormKind,
        owned,
        linked,
        id,
        ((flags as number) & 1) !== 0,
        ((flags as number) & 2) !== 0,
      ),
    );
  });
  const root = resolve(module.root, `${field}.module.root`);

  const basisRows = wireSiteRowsOf(basis.unit.sites, basis.unit.path);
  const sites: WireSiteRow[] = [];
  arr(delta.sites, `${field}.sites`, (item, at) => {
    if (!Array.isArray(item) || item.length !== 2) return void sites.push(item as WireSiteRow);
    const from = uint(item[0], at);
    const count = uint(item[1], at);
    if (count === 0 || from + count > basisRows.length) refuse("malformed", at);
    for (let index = from; index < from + count; index += 1) sites.push(basisRows[index]!);
  });

  const fields = applyFieldDeltaV1(
    basis.unit as unknown as Fields,
    { set: delta.set, put: delta.put, drop: delta.drop },
    UNIT_SCALARS,
    UNIT_TABLES,
    field,
  );
  let canonical: NfUnitV1;
  try {
    canonical = canonicalUnitOrder({ ...fields, sites } as unknown as NfUnitV1);
  } catch (error) {
    if (error instanceof NfUnitError) throw error;
    return refuse("malformed", field);
  }
  const unit = ownUnit(canonical, (rows, header) => expandSiteRows(rows, root, header.path), false);
  checkUnitModule(root, unit);
  return Object.freeze({ unit, node: root });
}
