/** Source occurrence tracking for one fill; identities never depend on output content ids. */
import {
  forEachChild,
  nodeAtPath,
  type NormNode,
  type TemplatePrintKindV1,
  type TemplatePrintPlaceV1,
} from "@karst/nf-core";
import {
  AsExpr,
  Attr,
  Call,
  Cond,
  Element,
  Fragment,
  Ident,
  If,
  JsxText,
  Logical,
  NonNull,
  StrLit,
  TemplateLit,
  VarDecl,
} from "@karst/nf-core/nodes";
import { tagBindingRoot } from "../nf-operations/scope";
import {
  applyTransform,
  isPrefix,
  type Path,
  type Tracker,
  type Transform,
} from "../nf-operations/tree";
import { readSites } from "./fold";
import type { TemplateSlotTable, TemplateStateSiteKindV1 } from "./prepare";

export interface TemplateMemberAddressV1 {
  readonly key: string;
  readonly use: number;
}

export interface TemplateNodeMapEntryV1 {
  /** Logical template occurrence, including children whose code is inlined into another member. */
  readonly origin: TemplateMemberAddressV1;
  /** Physical declaration containing this output node. */
  readonly member: TemplateMemberAddressV1;
  readonly templatePath: readonly number[];
  readonly filledPath: readonly number[];
}

export interface TemplateStateSiteV1 extends TemplateNodeMapEntryV1 {
  readonly kind: TemplateStateSiteKindV1;
  readonly role: "node" | "mount";
}

interface Row {
  readonly origin: TemplateMemberAddressV1;
  readonly templatePath: readonly number[];
  readonly tracker: Tracker;
  readonly state?: { readonly kind: TemplateStateSiteKindV1; readonly role: "node" | "mount" };
}

/**
 * A literal string fill placed in the code: the node that prints it. `formatted` when the fold
 * built a longer string from it (`${title}!`), so the node holds more than the value.
 */
interface ValueRow {
  readonly slot: string;
  readonly tracker: Tracker;
  readonly formatted?: true;
}

/** How the fold turned a node that read slot values into another: see `TemplatePathMap.computed`. */
export type TemplateFoldComputationV1 = "decides" | "formatted" | "copy";

/** The package export a local name imports, for `TemplatePathMap.places`. */
export interface TemplatePackageImportV1 {
  readonly specifier: string;
  readonly imported: string;
}

/**
 * By package specifier, export and prop, how a component shows a prop's string: `verbatim`, as a
 * text node equal to it (`prop`), or `formatted`, inside a longer text (`formatted`).
 */
export type TemplateShownTextPropsV1 = Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<string, "verbatim" | "formatted">>>>>
>;

/** The HTML attributes whose value a browser shows or speaks as text; any other attribute decides. */
const TEXT_ATTRIBUTES: ReadonlySet<string> = new Set([
  "title",
  "alt",
  "placeholder",
  "aria-label",
  "aria-description",
  "aria-roledescription",
  "aria-valuetext",
  "label",
]);

/** HTML elements whose content is not text the page shows. */
const NON_TEXT_ELEMENTS: ReadonlySet<string> = new Set(["style", "script"]);

/**
 * The calls that print a string argument as it is, by package and export: `pageTitle("Recipes")`
 * titles the page. An argument of any other call decides.
 */
const PRINTING_CALLS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["karst/catalog", new Set(["pageTitle"])],
]);

/**
 * Where a value lands (`PrintPositions.landing`): an HTML element's content (`content`), its text
 * attribute or a package component's declared prop (`prop`), a printing call's argument or a
 * branch's value in such content (`expression`), part of a template literal that prints
 * (`formatted`); anywhere else, a package component's children included, it `decides`. `none`: a
 * truthiness test, or a binder no code reads, which prints and decides nothing.
 */
type Landing = "content" | "prop" | "expression" | "formatted" | "decides" | "none";

/**
 * Tracks every source node, with extra rows for generated child component mounts, and each place
 * a literal string fill prints (catalog spec, Filling).
 */
export class TemplatePathMap {
  readonly rows: Row[] = [];
  readonly values: ValueRow[] = [];
  /** Slots some code reads other than to print them: changing one changes more than text. */
  readonly decided = new Set<string>();

  constructor(table: TemplateSlotTable, origin: TemplateMemberAddressV1) {
    const sites = new Map(table.stateSites.map((site) => [site.path.join("."), site.kind]));
    const visit = (node: NormNode, path: number[]): void => {
      const kind = sites.get(path.join("."));
      this.rows.push({
        origin,
        templatePath: path,
        tracker: { path: [...path], role: "ref" },
        ...(kind === undefined ? {} : { state: { kind, role: "node" } }),
      });
      forEachChild(node, (child, index) => visit(child, [...path, index]));
    };
    visit(table.nf, []);
  }

  transform(change: Transform): void {
    for (const row of this.rows) applyTransform(row.tracker, change);
    for (const row of this.values) applyTransform(row.tracker, change);
  }

  replace(at: Path): void {
    this.transform({ kind: "replace", at });
  }

  splice(parent: Path, index: number, removed: number, inserted: number): void {
    for (let count = 0; count < removed; count += 1)
      this.transform({ kind: "remove", parent, index });
    if (inserted > 0) this.transform({ kind: "insert", parent, index, count: inserted });
  }

  /** Keep only the selected subtree when an optional marker or nullish default unwraps it. */
  unwrap(at: Path, from: Path): void {
    for (const { tracker } of [...this.rows, ...this.values]) {
      const path = tracker.path;
      if (path === null || !isPrefix(at, path)) continue;
      tracker.path = isPrefix(from, path) ? [...at, ...path.slice(from.length)] : null;
    }
  }

  /** Transfer an inline child's surviving nodes and printed values to its parent's declaration. */
  append(child: TemplatePathMap, from: Path, at: Path): void {
    const moved = ({ path }: Tracker): Tracker | undefined =>
      path !== null && isPrefix(from, path)
        ? { path: [...at, ...path.slice(from.length)], role: "ref" }
        : undefined;
    for (const row of child.rows) {
      const tracker = moved(row.tracker);
      if (tracker !== undefined) this.rows.push({ ...row, tracker });
    }
    for (const row of child.values) {
      const tracker = moved(row.tracker);
      if (tracker !== undefined) this.values.push({ ...row, tracker });
    }
    for (const slot of child.decided) this.decided.add(slot);
  }

  /** The literal string fill of `slot` now sits at `at`. */
  value(slot: string, at: Path): void {
    this.values.push({ slot, tracker: { path: [...at], role: "ref" } });
  }

  /** The slots whose values sit at or below `at`. */
  slotsAt(at: Path): string[] {
    const slots: string[] = [];
    for (const { slot, tracker } of this.values)
      if (tracker.path !== null && isPrefix(at, tracker.path)) slots.push(slot);
    return slots;
  }

  /**
   * The fold replaced the node at `at` with a value it computed from the slot values below it and
   * those in `held` (the slots a binder it read holds): a comparison's boolean (`decides`), a
   * string built from them (`formatted`, printed at `at`), or a binder's value copied in place of
   * its read (`copy`: `held` prints at `at` as is).
   */
  computed(at: Path, how: TemplateFoldComputationV1, held: readonly string[]): void {
    const slots = new Set(how === "copy" ? held : [...this.slotsAt(at), ...held]);
    this.replace(at);
    for (const slot of slots) {
      if (how === "decides") this.decided.add(slot);
      else
        this.values.push({
          slot,
          tracker: { path: [...at], role: "ref" },
          ...(how === "formatted" ? { formatted: true as const } : {}),
        });
    }
  }

  /** The template literal at `at`, which stays, joined the slot values below it and `held` into its text. */
  format(at: Path, held: readonly string[]): void {
    for (const slot of new Set([...this.slotsAt(at), ...held]))
      this.values.push({ slot, tracker: { path: [...at], role: "ref" }, formatted: true });
  }

  mount(origin: TemplateMemberAddressV1, at: Path): void {
    this.rows.push({
      origin,
      templatePath: [],
      tracker: { path: [...at], role: "ref" },
      state: { kind: "component", role: "mount" },
    });
  }

  output(member: TemplateMemberAddressV1): {
    nodeMap: TemplateNodeMapEntryV1[];
    stateSites: TemplateStateSiteV1[];
  } {
    const nodeMap: TemplateNodeMapEntryV1[] = [];
    const stateSites: TemplateStateSiteV1[] = [];
    for (const row of this.rows) {
      const path = row.tracker.path;
      if (path === null) continue;
      const entry = Object.freeze({
        origin: Object.freeze({ ...row.origin }),
        member: Object.freeze({ ...member }),
        templatePath: Object.freeze([...row.templatePath]),
        filledPath: Object.freeze([...path]),
      });
      // Mounts have no source node; they exist only in the runtime-state projection.
      if (row.state?.role !== "mount") nodeMap.push(entry);
      if (row.state !== undefined) stateSites.push(Object.freeze({ ...entry, ...row.state }));
    }
    return { nodeMap, stateSites };
  }

  /**
   * Each place a value prints in `root`, the member's final declaration, sorted by path: whole JSX
   * text (`text`), a whole string an attribute or printing call takes (`prop`, `expression`), or
   * part of a longer one (`formatted`). Only those positions print; a value any other code reads
   * (a comparison, a method, a key, another function's argument, a project or template component's
   * prop) adds its slot to `decided`. `packaged` maps each local name a package import binds.
   */
  places(
    root: NormNode,
    packaged: ReadonlyMap<string, TemplatePackageImportV1>,
    shown: TemplateShownTextPropsV1,
  ): TemplatePrintPlaceV1[] {
    const positions = new PrintPositions(root, packaged, shown);
    const places = new Map<string, TemplatePrintPlaceV1>();
    for (const row of this.values) {
      const path = row.tracker.path;
      if (path === null) continue;
      const node = nodeAtPath(root, path);
      const formatted = row.formatted === true;
      if (
        node === undefined ||
        !(JsxText.is(node) || StrLit.is(node) || (formatted && TemplateLit.is(node)))
      )
        continue;
      const landing = positions.landing(path, new Set());
      if (landing === "decides") this.decided.add(row.slot);
      if (landing === "decides" || landing === "none") continue;
      // A string child of JSX content is beside JSX text, else it would be text.
      const kind: TemplatePrintKindV1 = formatted
        ? "formatted"
        : JsxText.is(node)
          ? "text"
          : landing === "content"
            ? "formatted"
            : landing;
      const key = `${row.slot}\0${path.join(".")}`;
      if (places.get(key)?.kind !== "formatted")
        places.set(key, Object.freeze({ slot: row.slot, path: Object.freeze([...path]), kind }));
    }
    return [...places.values()].sort((left, right) => comparePaths(left.path, right.path));
  }
}

/** Where values land in one member declaration. */
class PrintPositions {
  constructor(
    private readonly root: NormNode,
    private readonly packaged: ReadonlyMap<string, TemplatePackageImportV1>,
    private readonly shown: TemplateShownTextPropsV1,
  ) {}

  /**
   * Where the value at `path` lands, through the nodes it passes unchanged: an assertion, a
   * branch's value, the right of `&&` and either side of `||` or `??`. A binder's initializer lands
   * where every read of the binder does (`seen`: the binders being followed).
   */
  landing(path: readonly number[], seen: Set<string>): Landing {
    let at = path;
    let branched = false;
    for (;;) {
      if (at.length === 0) return "decides";
      const index = at[at.length - 1]!;
      const parentPath = at.slice(0, -1);
      const parent = nodeAtPath(this.root, parentPath)!;
      if ((AsExpr.is(parent) && index === AsExpr.slots.operand) || NonNull.is(parent)) {
        at = parentPath;
        continue;
      }
      // A truthiness test reads no more than whether the value is empty.
      if (If.is(parent) && index === If.slots.test) return "none";
      if (Cond.is(parent) || Logical.is(parent)) {
        if (
          (Cond.is(parent) && index === Cond.slots.test) ||
          (Logical.is(parent) && index === Logical.slots.left && Logical.op(parent) === "&&")
        )
          return "none";
        at = parentPath;
        branched = true;
        continue;
      }
      if (
        Fragment.is(parent) ||
        (Element.is(parent) && index >= Element.contentChildSlot(parent, 0))
      )
        return Fragment.is(parent) || this.showsContent(Element.tag(parent))
          ? branched
            ? "expression"
            : "content"
          : "decides";
      if (Attr.is(parent)) {
        // An attribute sits in its element's attribute list.
        const element = nodeAtPath(this.root, parentPath.slice(0, -2));
        return element !== undefined && Element.is(element)
          ? this.attribute(Element.tag(element), Attr.name(parent))
          : "decides";
      }
      if (TemplateLit.is(parent)) {
        const outer = this.landing(parentPath, seen);
        return outer === "decides" || outer === "none" ? outer : "formatted";
      }
      if (Call.is(parent) && index >= Call.argSlot(parent, 0) && this.prints(Call.callee(parent)))
        return "expression";
      if (VarDecl.is(parent) && index === VarDecl.slots.init) return this.binder(parent, seen);
      return "decides";
    }
  }

  /** An initializer lands where the reads of its binder do: `expression` when all print. */
  private binder(declaration: NormNode & { readonly kind: "VarDecl" }, seen: Set<string>): Landing {
    const target = VarDecl.target(declaration);
    if (!Ident.is(target) || seen.has(Ident.name(target))) return "decides";
    const name = Ident.name(target);
    const reads = readSites(asPlain(this.root), (read) => read === name).get(name) ?? [];
    let landing: Landing = "none";
    for (const read of reads) {
      const at = this.landing(read, new Set([...seen, name]));
      if (at === "decides") return "decides";
      if (at !== "none") landing = "expression";
    }
    return landing;
  }

  /** An HTML element's content prints, but a `style` or `script` element's. */
  private showsContent(tag: string): boolean {
    return tagBindingRoot(tag) === undefined && !NON_TEXT_ELEMENTS.has(tag);
  }

  /** An HTML element's text attribute prints, and a prop its package component declares shown. */
  private attribute(tag: string, name: string): Landing {
    if (tagBindingRoot(tag) === undefined) return TEXT_ATTRIBUTES.has(name) ? "prop" : "decides";
    const from = this.packaged.get(tag);
    const shown = from === undefined ? undefined : this.shown[from.specifier]?.[from.imported];
    const how = shown !== undefined && Object.hasOwn(shown, name) ? shown[name] : undefined;
    return how === "verbatim" ? "prop" : how === "formatted" ? "formatted" : "decides";
  }

  /** A printing call's callee (`PRINTING_CALLS`). */
  private prints(callee: NormNode): boolean {
    if (!Ident.is(callee)) return false;
    const from = this.packaged.get(Ident.name(callee));
    return from !== undefined && PRINTING_CALLS.get(from.specifier)?.has(from.imported) === true;
  }
}

/** `readSites` walks plain nodes; a normalized node is one. */
const asPlain = (node: NormNode): Parameters<typeof readSites>[0] => node as never;

function comparePaths(left: readonly number[], right: readonly number[]): number {
  for (let at = 0; at < Math.min(left.length, right.length); at += 1)
    if (left[at] !== right[at]) return left[at]! - right[at]!;
  return left.length - right.length;
}
