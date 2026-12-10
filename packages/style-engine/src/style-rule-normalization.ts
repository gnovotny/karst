/** Split generated selector/media groups; authored nodes are never sort-key authority. */
import { workCount } from "@karst/crypto/work";
import postcss from "postcss";
import { classNamesInSelector } from "./css-class-selectors.js";
import { compareStyleRuleKeys, type StyleRuleEntry, type StyleRuleKey } from "./style-rule-key.js";
export const GENERATED_UTILITY_SUPPORTS = "(--host-generated-utilities: 1)";
const GENERATED_RULE_COMMENT = "host-generated-utility";
const GENERATED_SLOT_COMMENT = "host-generated-utilities-slot";
const GENERATED_SLOT_PROPERTY = "--host-generated-utilities-slot";
const OWNER_SUPPORT = "--host-generated-class";
function isSlotSentinel(node: postcss.ChildNode): boolean {
  return (
    node.type === "rule" &&
    node.selector === ":root" &&
    node.nodes.length === 1 &&
    node.nodes[0]?.type === "decl" &&
    node.nodes[0].prop === GENERATED_SLOT_PROPERTY &&
    node.nodes[0].value === "0"
  );
}
const HEX = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"));
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const ownerId = (name: string): string => {
  let id = "c";
  for (const byte of UTF8_ENCODER.encode(name)) id += HEX[byte]!;
  return id;
};
function generatedUtilityOwnerMap(
  keys: ReadonlyMap<string, StyleRuleKey>,
): ReadonlyMap<string, string> {
  return new Map([...keys.keys()].map((name) => [ownerId(name), name]));
}
/** The key reads a split makes: memberships, and the whole owner map only when needed. */
interface KeyReads {
  has(name: string): boolean;
  ownerMap(): ReadonlyMap<string, string>;
}
function keyReadsOf(keys: ReadonlyMap<string, StyleRuleKey>): KeyReads {
  let owners: ReadonlyMap<string, string> | undefined;
  return {
    has: (name) => keys.has(name),
    ownerMap: () => (owners ??= generatedUtilityOwnerMap(keys)),
  };
}
/**
 * `generatedUtilityOwnerMap(keys).get(id)` without building the map. `ownerId` hex-encodes UTF-8,
 * so a well-formed id decodes to the one name that can own it, unless that name holds U+FFFD,
 * which a lone surrogate also encodes to; only then is the map built.
 */
function ownerOf(id: string, keys: KeyReads): string | undefined {
  if (!/^c(?:[0-9a-f]{2})*$/u.test(id)) return undefined;
  const bytes = new Uint8Array((id.length - 1) / 2);
  for (let i = 0; i < bytes.length; i += 1)
    bytes[i] = Number.parseInt(id.slice(1 + 2 * i, 3 + 2 * i), 16);
  let name: string;
  try {
    name = UTF8_DECODER.decode(bytes);
  } catch {
    return undefined;
  }
  if (name.includes("\uFFFD")) return keys.ownerMap().get(id);
  return keys.has(name) ? name : undefined;
}
function ownerCommentId(comment: postcss.Comment): string | undefined {
  if (!comment.text.startsWith(GENERATED_RULE_COMMENT) || comment.text === GENERATED_RULE_COMMENT)
    return undefined;
  return comment.text.slice(GENERATED_RULE_COMMENT.length + 1);
}
/** Tailwind still keeps variant selectors nested under their one candidate selector here. */
export function markGeneratedUtilityOwners(
  css: string,
  keys: ReadonlyMap<string, StyleRuleKey>,
): string {
  const root = postcss.parse(css);
  function mark(node: postcss.ChildNode): void {
    if (node.type === "rule") {
      if (isSlotSentinel(node)) return;
      const names = [
        ...new Set(classNamesInSelector(node.selector).filter((name) => keys.has(name))),
      ];
      if (names.length !== 1)
        throw new Error(
          "KST_STYLE_COMPILER_PIN_MISMATCH: raw generated utility has no exact candidate owner",
        );
      const wrapper = postcss.atRule({
        name: "supports",
        params: `(${OWNER_SUPPORT}: ${ownerId(names[0]!)})`,
      });
      node.replaceWith(wrapper);
      wrapper.append(node);
    } else if (node.type === "atrule" && node.nodes !== undefined) {
      for (const child of [...node.nodes]) mark(child);
    }
  }
  root.walkAtRules("supports", (rule) => {
    if (rule.params.replace(/\s/gu, "") !== GENERATED_UTILITY_SUPPORTS.replace(/\s/gu, "")) return;
    for (const child of [...(rule.nodes ?? [])]) if (child.type !== "comment") mark(child);
  });
  return root.toString();
}
/** A valid temporary wrapper survives Lightning without merging authored rules into utilities. */
export function markGeneratedUtilitySource(source: string): string {
  const root = postcss.parse(source);
  root.walkAtRules("tailwind", (rule) => {
    if (!/^utilities(?:\s|$)/u.test(rule.params.trim())) return;
    const wrapper = postcss.atRule({ name: "supports", params: GENERATED_UTILITY_SUPPORTS });
    rule.replaceWith(wrapper);
    wrapper.append(
      postcss.rule({
        selector: ":root",
        nodes: [postcss.decl({ prop: GENERATED_SLOT_PROPERTY, value: "0" })],
      }),
    );
    wrapper.append(rule);
  });
  return root.toString();
}
export interface NormalizedStyleRules {
  readonly css: string;
  readonly entries: readonly StyleRuleEntry[];
  readonly support: readonly string[];
  readonly rules: readonly {
    readonly class: string;
    readonly key: StyleRuleKey;
    readonly cssRuleIndex: number;
  }[];
  readonly utilityInsertionIndex: number;
}
function wrapped(node: postcss.ChildNode, wrappers: readonly postcss.AtRule[]): postcss.ChildNode {
  let current = node.clone();
  for (let i = wrappers.length - 1; i >= 0; i -= 1) {
    const wrapper = wrappers[i]!.clone({ nodes: [] });
    wrapper.append(current);
    current = wrapper;
  }
  return current;
}
/** One generated rule: its owner class, its printed CSS and its node. */
interface SplitRow {
  readonly class: string;
  readonly css: string;
  readonly node: postcss.ChildNode;
}
/** Split state carried from one top-level node to the next. */
interface SplitState {
  readonly root: postcss.Root;
  readonly rows: SplitRow[];
  // Authored utilities before and after the generated slot. Each layer splits at its own slot, so
  // a composed project's prefix precedes the merged generated rules as in one stock build.
  readonly prefix: postcss.ChildNode[];
  readonly suffix: postcss.ChildNode[];
  readonly support: string[];
  sawSlot: boolean;
  /** The first utilities layer emptied, and its index among the stylesheet's top-level nodes. */
  firstLayer: { readonly shell: () => postcss.AtRule; readonly index: number } | undefined;
}
function newSplitState(root: postcss.Root): SplitState {
  return {
    root,
    rows: [],
    prefix: [],
    suffix: [],
    support: [],
    sawSlot: false,
    firstLayer: undefined,
  };
}
/** Utility-layer children split between two steps of a stepped split. */
const SPLIT_STEP = 64;
/** Run every step of a stepped split at once. */
function drained<T>(steps: Generator<void, T>): T {
  for (;;) {
    const next = steps.next();
    if (next.done === true) return next.value;
  }
}
/**
 * Split `nodes`, top-level nodes of `state.root` that start at stylesheet index `indexBase`. It
 * yields after every `SPLIT_STEP` utility-layer children, so a pre-build can pace it.
 */
function* splitTopLevel(
  state: SplitState,
  nodes: readonly postcss.ChildNode[],
  indexBase: number,
  keys: KeyReads,
  options: { readonly generated?: "all" | "marked" },
): Generator<void, void> {
  const { rows, prefix, suffix, support } = state;
  let children = 0;
  let authored = prefix;
  function split(
    node: postcss.ChildNode,
    wrappers: readonly postcss.AtRule[],
    owner?: string,
  ): void {
    if (node.type === "comment") return;
    if (isSlotSentinel(node)) return;
    if (
      node.type === "atrule" &&
      node.name === "supports" &&
      node.params.startsWith(`(${OWNER_SUPPORT}:`)
    ) {
      const id = node.params.slice(node.params.indexOf(":") + 1, -1).trim();
      const name = ownerOf(id, keys);
      if (name === undefined)
        throw new Error("KST_STYLE_COMPILER_PIN_MISMATCH: generated utility owner is unavailable");
      for (const child of node.nodes ?? []) split(child, wrappers, name);
      return;
    }
    if (
      node.type === "atrule" &&
      node.nodes !== undefined &&
      ["media", "supports", "container", "starting-style"].includes(node.name)
    ) {
      for (const child of node.nodes) split(child, [...wrappers, node], owner);
      return;
    }
    if (node.type === "rule") {
      for (const selector of postcss.list.comma(node.selector)) {
        const matching =
          owner === undefined
            ? [...new Set(classNamesInSelector(selector).filter((name) => keys.has(name)))]
            : [owner];
        const rule = wrapped(node.clone({ selector }), wrappers);
        if (matching.length === 1)
          rows.push({ class: matching[0]!, css: rule.toString(), node: rule });
        else if (matching.length === 0) authored.push(rule);
        else
          throw new Error(
            "KST_STYLE_COMPILER_PIN_MISMATCH: optimized utility selector has multiple generated classes",
          );
      }
      return;
    }
    authored.push(wrapped(node, wrappers));
  }
  for (const [offset, node] of nodes.entries()) {
    if (
      node.type === "atrule" &&
      node.name === "layer" &&
      node.params.trim() === "utilities" &&
      node.nodes !== undefined
    ) {
      state.firstLayer ??= { shell: () => node.clone({ nodes: [] }), index: indexBase + offset };
      const pending: postcss.ChildNode[] = [];
      let started = false;
      const start = () => {
        if (!started) {
          prefix.push(...pending);
          started = true;
          state.sawSlot = true;
          authored = suffix;
        }
      };
      authored = pending;
      let markedNext = false;
      let markedOwner: string | undefined;
      for (const child of node.nodes) {
        if (++children % SPLIT_STEP === 0) yield;
        if (child.type === "comment" && child.text === GENERATED_SLOT_COMMENT) {
          start();
          continue;
        }
        if (child.type === "comment" && child.text.startsWith(GENERATED_RULE_COMMENT)) {
          markedNext = true;
          const id = ownerCommentId(child);
          markedOwner = id === undefined ? undefined : ownerOf(id, keys);
          if (id !== undefined && markedOwner === undefined)
            throw new Error("KST_STYLE_COMPILER_PIN_MISMATCH: generated rule owner is unavailable");
          continue;
        }
        if (
          child.type === "atrule" &&
          child.name === "supports" &&
          child.params.replace(/\s/gu, "") === GENERATED_UTILITY_SUPPORTS.replace(/\s/gu, "")
        ) {
          start();
          for (const generatedChild of child.nodes ?? []) split(generatedChild, []);
        } else if (markedNext || options.generated !== "marked") {
          start();
          split(child, [], markedOwner);
          markedNext = false;
          markedOwner = undefined;
        } else authored.push(child.clone());
      }
      // A layer without its own slot follows the slot when an earlier layer had one.
      if (!started) (state.sawSlot ? suffix : prefix).push(...pending);
      node.remove();
    } else if (node.type !== "comment") support.push(node.toString());
  }
}
function finishSplit(
  state: SplitState,
  keys: ReadonlyMap<string, StyleRuleKey>,
  ownerIdOf: (row: SplitRow) => string = (row) => ownerId(row.class),
): NormalizedStyleRules {
  const { root, prefix, suffix } = state;
  const rows = state.rows
    .map((row) => ({
      row,
      entry: Object.freeze({ class: row.class, key: keys.get(row.class)!, css: row.css }),
    }))
    .sort((a, b) => compareStyleRuleKeys(a.entry.key, b.entry.key));
  if (state.firstLayer !== undefined) {
    const layer = state.firstLayer.shell();
    for (const node of prefix) layer.append(node);
    layer.append(postcss.comment({ text: GENERATED_SLOT_COMMENT }));
    for (const { row } of rows) {
      layer.append(postcss.comment({ text: `${GENERATED_RULE_COMMENT}:${ownerIdOf(row)}` }));
      layer.append(row.node);
    }
    for (const node of suffix) layer.append(node);
    const anchor = root.nodes[state.firstLayer.index];
    if (anchor === undefined) root.append(layer);
    else root.insertBefore(anchor, layer);
  }
  let precedingAuthored = 0;
  for (const node of prefix) if (node.type !== "comment") precedingAuthored += 1;
  return Object.freeze({
    css: root.toString(),
    entries: Object.freeze(rows.map((row) => row.entry)),
    support: Object.freeze(state.support),
    utilityInsertionIndex: precedingAuthored,
    rules: Object.freeze(
      rows.map((row, i) =>
        Object.freeze({
          class: row.entry.class,
          key: row.entry.key,
          cssRuleIndex: precedingAuthored + i,
        }),
      ),
    ),
  });
}
export function normalizeStyleRules(
  css: string,
  keys: ReadonlyMap<string, StyleRuleKey>,
  options: { readonly generated?: "all" | "marked" } = {},
): NormalizedStyleRules {
  const state = newSplitState(postcss.parse(css));
  drained(splitTopLevel(state, [...state.root.nodes], 0, keyReadsOf(keys), options));
  return finishSplit(state, keys);
}
/** The catalog stylesheet split alone: a template each composition clones. */
interface CatalogSplit {
  /** Every key membership the split read, with its answer. */
  readonly reads: ReadonlyMap<string, boolean>;
  /** The catalog's top-level nodes left once its utilities layers are removed. */
  readonly root: postcss.Root;
  /** The catalog's top-level node count before that removal. */
  readonly nodeCount: number;
  readonly rows: readonly (SplitRow & { readonly ownerId: string })[];
  readonly prefix: readonly postcss.ChildNode[];
  readonly suffix: readonly postcss.ChildNode[];
  readonly support: readonly string[];
  readonly sawSlot: boolean;
  readonly firstLayer: { readonly shell: postcss.AtRule; readonly index: number } | undefined;
}
interface CatalogSide {
  readonly catalog: string;
  readonly registrations: ReadonlySet<string>;
  readonly shared: ReadonlySet<string>;
  /** `null` when the concatenation could parse or split the catalog's nodes differently. */
  split: CatalogSplit | null | undefined;
  /** The parse the sets were read from (which reads change nothing), until the first split takes it. */
  parsed: postcss.Root | undefined;
}
/** The last catalog stylesheet composed: every session's prebuilt catalog CSS is one contract's. */
let lastCatalogSide: CatalogSide | undefined;
function catalogSideOf(catalog: string): CatalogSide {
  if (lastCatalogSide?.catalog === catalog) return lastCatalogSide;
  workCount("style-engine.catalog-stylesheet.parses");
  const registrations = new Set<string>();
  const shared = new Set<string>();
  const parsed = postcss.parse(catalog);
  for (const node of parsed.nodes) {
    if (isSharedValueLayer(node))
      (node as postcss.AtRule).walkDecls((decl) => {
        shared.add(declarationSignature(decl));
      });
    else if (isRegistration(node)) registrations.add(printed(node));
  }
  lastCatalogSide = { catalog, registrations, shared, split: undefined, parsed };
  return lastCatalogSide;
}
/**
 * Split the catalog alone. Parsing `${catalog}\n${project}` yields the catalog's nodes, then the
 * project's as `\n${project}` parses alone, when the catalog ends by closing a top-level block (the
 * parser is back in its start state) and the project does not open with a free `;` (which
 * attaches to the preceding rule). Splitting the catalog's nodes then reads nothing after them,
 * unless removing its last utilities layer at index 0 empties it or printing a node infers a raw
 * from the whole root. It yields as `splitTopLevel` does.
 */
function* splitCatalog(
  catalog: string,
  keys: ReadonlyMap<string, StyleRuleKey>,
  parsed: postcss.Root | undefined,
): Generator<void, CatalogSplit | null> {
  let root = parsed;
  if (root === undefined) {
    workCount("style-engine.catalog-stylesheet.parses");
    root = postcss.parse(catalog);
  }
  const last = root.last;
  if (
    !catalog.endsWith("}") ||
    root.raws.after !== "" ||
    (last?.type !== "rule" && last?.type !== "atrule") ||
    last.nodes === undefined
  )
    return null;
  const nodeCount = root.nodes.length;
  const reads = new Map<string, boolean>();
  let wholeMap = false;
  const state = newSplitState(root);
  yield* splitTopLevel(
    state,
    [...root.nodes],
    0,
    {
      has(name) {
        const answer = keys.has(name);
        reads.set(name, answer);
        return answer;
      },
      ownerMap() {
        wholeMap = true;
        return generatedUtilityOwnerMap(keys);
      },
    },
    { generated: "marked" },
  );
  // postcss caches a raw it inferred on the root (`rawCache`), from nodes the project part adds.
  if (wholeMap || root.nodes.length === 0 || "rawCache" in root) return null;
  return Object.freeze({
    reads,
    root,
    nodeCount,
    rows: Object.freeze(
      state.rows.map((row) => Object.freeze({ ...row, ownerId: ownerId(row.class) })),
    ),
    prefix: Object.freeze(state.prefix),
    suffix: Object.freeze(state.suffix),
    support: Object.freeze(state.support),
    sawSlot: state.sawSlot,
    firstLayer:
      state.firstLayer === undefined
        ? undefined
        : Object.freeze({ shell: state.firstLayer.shell(), index: state.firstLayer.index }),
  });
}
function readsHold(split: CatalogSplit, keys: ReadonlyMap<string, StyleRuleKey>): boolean {
  for (const [name, answer] of split.reads) if (keys.has(name) !== answer) return false;
  return true;
}
function splitOf(side: CatalogSide, keys: ReadonlyMap<string, StyleRuleKey>): CatalogSplit | null {
  if (side.split === undefined || (side.split !== null && !readsHold(side.split, keys))) {
    side.split = drained(splitCatalog(side.catalog, keys, side.parsed));
    side.parsed = undefined;
  }
  return side.split;
}
/**
 * Parses and splits `catalog` ahead of its first composition, which keeps the split while the
 * key memberships it read hold. `pace` runs before the parse and between the split's steps. The
 * split owns its parse, so a composition during a pause parses and splits on its own.
 */
export async function prepareCatalogComposition(
  catalog: string,
  keys: ReadonlyMap<string, StyleRuleKey>,
  pace: () => Promise<void>,
): Promise<void> {
  await pace();
  const side = catalogSideOf(catalog);
  const parsed = side.parsed;
  side.parsed = undefined;
  if (side.split !== undefined) return;
  const steps = splitCatalog(catalog, keys, parsed);
  for (let next = steps.next(); ; next = steps.next()) {
    if (next.done === true) {
      side.split ??= next.value;
      return;
    }
    await pace();
  }
}
/**
 * Normalize the catalog stylesheet followed by the project's, as `normalizeStyleRules` does over
 * their concatenation. The catalog's parse and split are kept for its content and cloned into each
 * composition while every key membership they read holds, so only the project side recomputes.
 *
 * `projectPart` is the project CSS appended after the catalog's nodes, present only when the
 * composition is built from the two separate parses. Then every at-rule and declaration of the
 * result is a verbatim copy of one in the catalog stylesheet or in `projectPart`: composition moves
 * and clones nodes, splits comma selectors, re-wraps a rule in clones of its own conditional
 * ancestors, unwraps owner `@supports` wrappers, and adds comments and a clone of the first
 * utilities layer's empty shell.
 */
export function composePrebuiltStyleRules(
  catalog: string,
  project: string,
  keys: ReadonlyMap<string, StyleRuleKey>,
): NormalizedStyleRules & { readonly projectPart?: string } {
  workCount("style-engine.prebuilt-compositions");
  const side = catalogSideOf(catalog);
  const projectCss = withoutCatalogSupport(side, project);
  const split = splitOf(side, keys);
  if (split === null || /^\s*;/u.test(projectCss)) {
    workCount("style-engine.catalog-stylesheet.parses");
    return normalizeStyleRules(`${catalog}\n${projectCss}`, keys, { generated: "marked" });
  }
  const root = split.root.clone();
  const projectRoot = postcss.parse(`\n${projectCss}`);
  const projectNodes = [...projectRoot.nodes];
  for (const node of projectNodes) root.push(node);
  // The concatenation's root ends as the project's does; a project without nodes leaves the
  // parser's semicolon flag as the catalog's closing block reset it.
  root.raws.after = projectRoot.raws.after;
  root.raws.semicolon = projectNodes.length === 0 ? false : projectRoot.raws.semicolon;
  const rows = split.rows.map((row) => ({
    class: row.class,
    css: row.css,
    node: row.node.clone(),
  }));
  const catalogOwnerIds = new Map(rows.map((row, i) => [row, split.rows[i]!.ownerId] as const));
  const firstLayer = split.firstLayer;
  const state: SplitState = {
    root,
    rows,
    prefix: split.prefix.map((node) => node.clone()),
    suffix: split.suffix.map((node) => node.clone()),
    support: [...split.support],
    sawSlot: split.sawSlot,
    firstLayer:
      firstLayer === undefined
        ? undefined
        : { shell: () => firstLayer.shell.clone(), index: firstLayer.index },
  };
  drained(
    splitTopLevel(state, projectNodes, split.nodeCount, keyReadsOf(keys), { generated: "marked" }),
  );
  return Object.freeze({
    ...finishSplit(state, keys, (row) => catalogOwnerIds.get(row) ?? ownerId(row.class)),
    projectPart: projectCss,
  });
}
/** Layers whose declarations are shared values: a later equal declaration changes nothing. */
const SHARED_VALUE_LAYERS = new Set(["theme", "properties"]);
function printed(node: postcss.ChildNode): string {
  const copy = node.clone();
  copy.cleanRaws();
  return copy.toString();
}
function declarationSignature(decl: postcss.Declaration): string {
  const path: string[] = [];
  for (
    let parent = decl.parent;
    parent !== undefined && parent.type !== "root";
    parent = parent.parent
  ) {
    if (parent.type === "rule") path.push(`r:${(parent as postcss.Rule).selector}`);
    else if (parent.type === "atrule")
      path.push(`a:${(parent as postcss.AtRule).name} ${(parent as postcss.AtRule).params}`);
  }
  return `${path.reverse().join("\u0000")}\u0000${decl.prop}:${decl.value}${decl.important ? "!" : ""}`;
}
const isLayerBlock = (node: postcss.ChildNode): boolean =>
  node.type === "atrule" && node.name === "layer" && node.nodes !== undefined;
const isSharedValueLayer = (node: postcss.ChildNode): boolean =>
  isLayerBlock(node) && SHARED_VALUE_LAYERS.has((node as postcss.AtRule).params.trim());
/** Top-level rules whose identical repeat is inert: registrations and keyframes, not cascaded declarations. */
const isRegistration = (node: postcss.ChildNode): boolean =>
  node.type === "atrule" && (node.name === "property" || node.name === "keyframes");
/**
 * Emit each catalog support rule once. The project part compiles against the same pinned
 * Tailwind and catalog theme, so it repeats `@property` and keyframe rules and theme and
 * property-fallback values the catalog stylesheet already set earlier in the same layer. Removing
 * an exact repeat leaves every value where the earlier copy already put it; a project value that
 * differs stays and still wins.
 *
 * Other unlayered rules stay even when identical: a project that pastes the theme and edits
 * `:root` but not `.dark` repeats `.dark` after its own `:root`, and removing that repeat would let
 * the project `:root` override the catalog's earlier `.dark` on a dark page.
 */
function withoutCatalogSupport(
  { registrations, shared }: Pick<CatalogSide, "registrations" | "shared">,
  project: string,
): string {
  const root = postcss.parse(project);
  for (const node of [...root.nodes]) {
    if (isSharedValueLayer(node)) {
      const layer = node as postcss.AtRule;
      layer.walkDecls((decl) => {
        if (shared.has(declarationSignature(decl))) decl.remove();
      });
      const prune = (container: postcss.Container): void => {
        for (const child of [...(container.nodes ?? [])]) {
          if (child.type === "rule" || (child.type === "atrule" && child.nodes !== undefined)) {
            prune(child as postcss.Container);
            if ((child as postcss.Container).nodes?.every((inner) => inner.type === "comment"))
              child.remove();
          }
        }
      };
      prune(layer);
      if (layer.nodes?.every((inner) => inner.type === "comment")) layer.remove();
    } else if (isRegistration(node) && registrations.has(printed(node))) {
      node.remove();
    }
  }
  return root.toString();
}
