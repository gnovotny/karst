/**
 * Early cutoff of addressed server analysis, in two tiers.
 *
 * The text cutoff: server analysis never interprets a `JsxText` leaf, so an edit that changes only
 * JSX text reaches the output only through NF ids (a merkle id covers the text, so ancestors' ids
 * change) and source positions (spans and printed coordinates move with the text). The whole
 * analysis is reused when no output names an id the change replaced and none holds a position in
 * a changed module.
 *
 * The row cutoff: an edit of a module that holds no server code, and whose server rows are equal to
 * its basis's with source positions removed, changes no server operation, callable analysis,
 * server reference, query reference or Router action: those are functions of the rows. They are
 * reused when no kept output names an id the change replaced and none holds a position (a span, an
 * NF occurrence or occurrence path) in a changed module; the position rows (the compile witness's
 * census rows and correspondences, optimistic mappings) are derived again.
 *
 * This module decides JSX-text-only changes, compares rows without positions and indexes the
 * previous output; `project-owner-provider.ts` applies the rules and rebinds the reused outputs to
 * the successor's project.
 */
import {
  atomAt,
  atomCount,
  childAt,
  childCount,
  declarationLocalNames,
  forEachChild,
  type NormNode,
} from "@karst/nf-core";
import { sortKeys } from "@karst/crypto/canonical-json";

/** True when `value` is an NF node: its content is its id, so it is never walked. */
function isNfNodeV1(value: object): value is NormNode {
  const node = value as Partial<NormNode>;
  return (
    typeof node.kind === "string" &&
    typeof node.id === "string" &&
    Array.isArray(node.atoms) &&
    Array.isArray(node.children)
  );
}

/**
 * The ids of `before`'s nodes that the change to `after` replaced, when the two differ only in
 * the text of `JsxText` leaves (an empty list when they are equal); undefined for any other
 * difference: a kind, an atom of another kind, a child count, an export flag. Server analysis
 * never interprets a `JsxText` leaf, so such a change reaches no row of the analysis.
 */
export function jsxTextOnlyChangeV1(
  before: NormNode,
  after: NormNode,
): readonly string[] | undefined {
  const changed: string[] = [];
  const visit = (left: NormNode, right: NormNode): boolean => {
    if (left.id === right.id) return true;
    if (
      left.kind !== right.kind ||
      left.exported !== right.exported ||
      left.defaultExport !== right.defaultExport ||
      atomCount(left) !== atomCount(right) ||
      childCount(left) !== childCount(right)
    ) {
      return false;
    }
    // A `JsxText` leaf's only atom is its text (`JsxText.text`); every other atom must hold.
    for (let index = left.kind === "JsxText" ? 1 : 0; index < atomCount(left); index += 1) {
      if (atomAt(left, index) !== atomAt(right, index)) return false;
    }
    for (let index = 0; index < childCount(left); index += 1) {
      if (!visit(childAt(left, index), childAt(right, index))) return false;
    }
    changed.push(left.id);
    return true;
  };
  return visit(before, after) ? changed : undefined;
}

/** The ids of `before`'s nodes that `after` does not hold: what the change replaced. */
export function replacedNodeIdsV1(before: NormNode, after: NormNode): readonly string[] {
  if (before.id === after.id) return [];
  const kept = new Set<string>();
  const collect = (node: NormNode): void => {
    if (kept.has(node.id)) return;
    kept.add(node.id);
    forEachChild(node, collect);
  };
  collect(after);
  const replaced = new Set<string>();
  const visit = (node: NormNode): void => {
    if (kept.has(node.id) || replaced.has(node.id)) return;
    replaced.add(node.id);
    forEachChild(node, visit);
  };
  visit(before);
  return [...replaced];
}

/** Row fields that hold a source span or printed coordinate: dropped in a position-free view. */
const SPAN_FIELDS = new Set([
  "start",
  "end",
  "line",
  "column",
  "startLine",
  "startColumn",
  "endLine",
  "endColumn",
]);

/** The module a native target lies in, when it names one (`nativeTargetPathV1`'s rule). */
function targetModuleV1(record: Record<string, unknown>): string | undefined {
  if (record.kind === "site" || record.kind === "binding") {
    return typeof record.path === "string" ? record.path : undefined;
  }
  if (record.kind === "decl") {
    const key = record.key as Record<string, unknown> | undefined;
    return typeof key?.modulePath === "string" ? key.modulePath : undefined;
  }
  return undefined;
}

/** Row fields that hold an NF occurrence path from their module's root (`binder` is from `scope`). */
const OCCURRENCE_FIELDS = new Set(["occurrence", "owner", "call", "scope", "binder"]);

function isOccurrenceV1(value: unknown): value is readonly number[] {
  return Array.isArray(value) && value.every((entry) => Number.isInteger(entry) && entry >= 0);
}

/** `root.1.2` as `[1, 2]`; undefined for any other string. */
function occurrenceOfPathV1(value: unknown): readonly number[] | undefined {
  if (typeof value !== "string" || !/^root(\.\d+)*$/u.test(value)) return undefined;
  return value === "root" ? [] : value.slice(5).split(".").map(Number);
}

/**
 * `value` (rows of a module, or a derived row), canonically serialized without the source
 * positions of `positioned` modules. Only positional fields change, by name: a span field
 * (`SPAN_FIELDS`) is dropped; an occurrence (`OCCURRENCE_FIELDS`, a target's `within`, an
 * `…occurrencePath` string) is replaced by a position-free stand-in. Every other value, a string
 * or number array included, stays verbatim. A record's module is its `path`, its target's module,
 * or its enclosing record's (`path` for the value itself); a module outside `positioned` keeps
 * its occurrences.
 *
 * A stand-in keeps what an occurrence relates without where it stands: per coordinate system (a
 * module root, or a declaration statement for `within`), each step is the rank of its index among
 * the indexes the view's occurrences take at that prefix, and a module-root occurrence's first
 * step also carries the names its top-level statement declares (`moduleOf`). So rows keep which
 * declaration each occurrence lies in and how occurrences nest and order, and a node no row names
 * shifts nothing. Two views equal differ at most in where rows stand in `positioned` modules.
 */
export function positionFreeRowsV1(
  value: unknown,
  positioned: ReadonlySet<string>,
  moduleOf: (path: string) => NormNode | undefined,
  path?: string,
): string {
  interface Context {
    readonly module: string | undefined;
    readonly positioned: boolean;
  }
  /** Per coordinate system, per prefix (indexes joined by `.`), the indexes taken there. */
  const systems = new Map<string, Map<string, Set<number>>>();
  /** `occurrence.slice(0, step + 1).join(".")` from the prefix before it. */
  const extend = (prefix: string, occurrence: readonly number[], step: number): string =>
    step === 0 ? String(occurrence[0]) : `${prefix}.${occurrence[step]}`;
  const take = (system: string, occurrence: readonly number[]): void => {
    let prefixes = systems.get(system);
    if (prefixes === undefined) systems.set(system, (prefixes = new Map()));
    let prefix = "";
    for (let step = 0; step < occurrence.length; step++) {
      let taken = prefixes.get(prefix);
      if (taken === undefined) prefixes.set(prefix, (taken = new Set()));
      taken.add(occurrence[step]!);
      prefix = extend(prefix, occurrence, step);
    }
  };
  /** Each taken set in ascending order, sorted once on first use. */
  const ranks = new Map<Set<number>, readonly number[]>();
  const declared = (module: string | undefined, index: number): string => {
    const nf = module === undefined ? undefined : moduleOf(module);
    if (nf === undefined || index >= childCount(nf)) return "";
    try {
      return declarationLocalNames(childAt(nf, index)).join(",");
    } catch {
      return "";
    }
  };
  const standIn = (
    system: string,
    module: string | undefined,
    occurrence: readonly number[],
    named: boolean,
  ): string => {
    const prefixes = systems.get(system)!;
    let text = "";
    let prefix = "";
    for (let step = 0; step < occurrence.length; step++) {
      const index = occurrence[step]!;
      const set = prefixes.get(prefix)!;
      let taken = ranks.get(set);
      if (taken === undefined) ranks.set(set, (taken = [...set].sort((a, b) => a - b)));
      const rank = String(taken.indexOf(index));
      if (step > 0) text += "/";
      text += named && step === 0 ? `${declared(module, index)}:${rank}` : rank;
      prefix = extend(prefix, occurrence, step);
    }
    return text;
  };
  /**
   * The positional value of `record[key]` in `context` as `[system, occurrence, named]`, or
   * undefined when it is not one.
   */
  const occurrenceAt = (
    record: Record<string, unknown>,
    key: string,
    context: Context,
  ): readonly [string, readonly number[], boolean] | undefined => {
    if (!context.positioned) return undefined;
    const item = record[key];
    const root = `module\0${context.module ?? ""}`;
    if (key === "within" && isOccurrenceV1(item)) {
      const declaration = (record.key as Record<string, unknown> | undefined)?.localName;
      return [`${root}\0${String(declaration)}`, item, false];
    }
    if (key === "binder" && isOccurrenceV1(item) && isOccurrenceV1(record.scope)) {
      return [root, [...record.scope, ...item], true];
    }
    if (OCCURRENCE_FIELDS.has(key) && isOccurrenceV1(item)) return [root, item, true];
    if (/occurrencepath$/iu.test(key)) {
      const occurrence = occurrenceOfPathV1(item);
      if (occurrence !== undefined) return [root, occurrence, true];
    }
    return undefined;
  };
  const seen = new Set<object>();
  /** The stand-ins the text holds a `\0` for, in text order: ranked once every occurrence is taken. */
  const pending: (readonly [string, string | undefined, readonly number[], boolean])[] = [];
  /** The JSON text `JSON.stringify` gives the view (undefined where it omits a member), without building it. */
  const walk = (item: unknown, context: Context): string | undefined => {
    if (typeof item !== "object" || item === null) return JSON.stringify(item);
    if (seen.has(item)) throw new TypeError("a position-free row view met a cycle");
    seen.add(item);
    try {
      if (isNfNodeV1(item)) return JSON.stringify({ nf: item.id });
      if (Array.isArray(item) || item instanceof Set) {
        let text = "[";
        let first = true;
        for (const entry of item) {
          text += `${first ? "" : ","}${walk(entry, context) ?? "null"}`;
          first = false;
        }
        return `${text}]`;
      }
      if (item instanceof Map) {
        let text = "[";
        let first = true;
        for (const [key, entry] of item) {
          text += `${first ? "" : ","}[${walk(key, context) ?? "null"},${walk(entry, context) ?? "null"}]`;
          first = false;
        }
        return `${text}]`;
      }
      const record = item as Record<string, unknown>;
      const at = typeof record.path === "string" ? record.path : targetModuleV1(record);
      const here = at === undefined ? context : { module: at, positioned: positioned.has(at) };
      let text = "{";
      let first = true;
      const keys = Object.keys(record);
      sortKeys(keys);
      for (const key of keys) {
        if (here.positioned && SPAN_FIELDS.has(key) && typeof record[key] === "number") continue;
        const occurrence = occurrenceAt(record, key, here);
        let part: string | undefined;
        if (occurrence === undefined) part = walk(record[key], here);
        else {
          take(occurrence[0], occurrence[1]);
          pending.push([occurrence[0], here.module, occurrence[1], occurrence[2]]);
          // JSON text never holds a raw NUL: JSON.stringify escapes it.
          part = "\0";
        }
        if (part === undefined) continue;
        text += `${first ? "" : ","}${JSON.stringify(key)}:${part}`;
        first = false;
      }
      return `${text}}`;
    } finally {
      seen.delete(item);
    }
  };
  const root: Context = {
    module: path,
    positioned: path === undefined ? true : positioned.has(path),
  };
  const text = walk(value, root) ?? "undefined";
  if (pending.length === 0) return text;
  // Ranks need every occurrence taken, so the stand-ins are written after the walk.
  const pieces = text.split("\0");
  let result = pieces[0]!;
  for (let index = 0; index < pending.length; index += 1) {
    const [system, module, occurrence, named] = pending[index]!;
    result += JSON.stringify(standIn(system, module, occurrence, named)) + pieces[index + 1]!;
  }
  return result;
}

/** What a server-analysis output names: every string, and the modules it holds positions in. */
export interface ServerAnalysisOutputIndexV1 {
  /** Every string value and map key, and the id of every NF node the output holds. */
  readonly strings: ReadonlySet<string>;
  /**
   * Modules the output holds a source position in (a `{start, end}` span, a line/column record or
   * an NF occurrence, `holdsOccurrenceV1`): its own `path` (or `modulePath`); without one, every
   * module named by its enclosing objects or their direct children, as a use row names its module
   * in `sourceUse` beside its printed coordinates; `""` when none names one, which may be any
   * module.
   */
  readonly positioned: ReadonlySet<string>;
}

const PATHLESS = "";

/** The module a record names as its own: its `path` or `modulePath`. */
function ownModuleV1(record: Record<string, unknown>): string | undefined {
  return typeof record.path === "string"
    ? record.path
    : typeof record.modulePath === "string"
      ? record.modulePath
      : undefined;
}

/**
 * Whether `record` holds an NF occurrence: an `occurrence` or `within` array of numbers, or an
 * occurrence path string (`root.1.2`) in any `…occurrencePath` field. A shift in its module moves
 * it, as it moves a span.
 */
function holdsOccurrenceV1(record: Record<string, unknown>): boolean {
  for (const key of ["occurrence", "within"]) {
    const value = record[key];
    if (Array.isArray(value) && value.every((entry) => typeof entry === "number")) return true;
  }
  for (const key of Object.keys(record)) {
    if (/occurrencepath$/iu.test(key) && typeof record[key] === "string") return true;
  }
  return false;
}

/** Index `value`'s strings and positioned modules; NF nodes count by id and are not walked. */
export function serverAnalysisOutputIndexV1(value: unknown): ServerAnalysisOutputIndexV1 {
  const strings = new Set<string>();
  const positioned = new Set<string>();
  /** Objects visited, by the modules they were visited within. */
  const seen = new Map<object, Set<string>>();
  const visit = (item: unknown, modules: readonly string[]): void => {
    if (typeof item === "string") {
      strings.add(item);
      return;
    }
    if (typeof item !== "object" || item === null) return;
    // An object reached within other modules is indexed again within them.
    const key = modules.join("\0");
    const visited = seen.get(item);
    if (visited?.has(key) === true) return;
    if (visited === undefined) seen.set(item, new Set([key]));
    else visited.add(key);
    if (ArrayBuffer.isView(item)) return;
    if (isNfNodeV1(item)) {
      strings.add(item.id);
      return;
    }
    if (Array.isArray(item)) {
      for (const element of item) visit(element, modules);
      return;
    }
    if (item instanceof Map) {
      for (const [entryKey, entry] of item) {
        visit(entryKey, modules);
        visit(entry, modules);
      }
      return;
    }
    if (item instanceof Set) {
      for (const entry of item) visit(entry, modules);
      return;
    }
    const record = item as Record<string, unknown>;
    const own = ownModuleV1(record);
    let within = modules;
    if (own !== undefined) within = [own];
    else {
      const named = Object.values(record).flatMap((child) =>
        typeof child === "object" && child !== null && !Array.isArray(child)
          ? (ownModuleV1(child as Record<string, unknown>) ?? [])
          : [],
      );
      if (named.length > 0) within = [...new Set([...modules, ...named])].sort();
    }
    if (
      (typeof record.start === "number" && typeof record.end === "number") ||
      typeof record.line === "number" ||
      typeof record.startLine === "number" ||
      holdsOccurrenceV1(record)
    ) {
      if (within.length === 0) positioned.add(PATHLESS);
      for (const path of within) positioned.add(path);
    }
    for (const field of Object.keys(record)) visit(record[field], within);
  };
  visit(value, []);
  return Object.freeze({ strings, positioned });
}

/**
 * Whether an analysis indexed by `index` holds nothing an edit replaced: none of the `replaced`
 * ids, and no position in any of the `changed` modules nor one without a module.
 */
export function serverAnalysisOutputUnaffectedV1(
  index: ServerAnalysisOutputIndexV1,
  replaced: Iterable<string>,
  changed: Iterable<string>,
): boolean {
  if (index.positioned.has(PATHLESS)) return false;
  for (const path of changed) if (index.positioned.has(path)) return false;
  for (const id of replaced) if (index.strings.has(id)) return false;
  return true;
}

/**
 * The location of the first difference between two analysis values, or undefined when they are
 * equal: structurally, with NF nodes compared by id, and own symbol keys included.
 */
export function firstServerAnalysisDifferenceV1(left: unknown, right: unknown): string | undefined {
  const pairs = new Map<object, Set<object>>();
  const visit = (a: unknown, b: unknown, at: string): string | undefined => {
    if (Object.is(a, b)) return undefined;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
      return typeof a === "function" && typeof b === "function"
        ? `${at}: distinct functions`
        : `${at}: ${String(a)} !== ${String(b)}`;
    }
    const compared = pairs.get(a);
    if (compared?.has(b) === true) return undefined;
    if (compared === undefined) pairs.set(a, new Set([b]));
    else compared.add(b);
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return `${at}: prototype`;
    if (isNfNodeV1(a) || isNfNodeV1(b)) {
      return isNfNodeV1(a) && isNfNodeV1(b) && a.id === b.id ? undefined : `${at}: NF node`;
    }
    if (ArrayBuffer.isView(a)) {
      const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
      const y = new Uint8Array(
        (b as ArrayBufferView).buffer,
        (b as ArrayBufferView).byteOffset,
        (b as ArrayBufferView).byteLength,
      );
      return x.length === y.length && x.every((byte, index) => byte === y[index])
        ? undefined
        : `${at}: bytes`;
    }
    if (a instanceof Map || a instanceof Set) {
      const x = [...(a as Map<unknown, unknown>)];
      const y = [...(b as Map<unknown, unknown>)];
      if (x.length !== y.length) return `${at}: size ${x.length} !== ${y.length}`;
      for (let index = 0; index < x.length; index += 1) {
        const found = visit(x[index], y[index], `${at}[#${index}]`);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    const x = Reflect.ownKeys(a);
    const y = Reflect.ownKeys(b);
    if (x.length !== y.length) {
      return `${at}: keys ${x.map(String).join(",")} !== ${y.map(String).join(",")}`;
    }
    for (const key of x) {
      if (!Object.hasOwn(b, key)) return `${at}: missing ${String(key)}`;
      const found = visit(
        (a as Record<PropertyKey, unknown>)[key],
        (b as Record<PropertyKey, unknown>)[key],
        `${at}.${String(key)}`,
      );
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return visit(left, right, "$");
}
