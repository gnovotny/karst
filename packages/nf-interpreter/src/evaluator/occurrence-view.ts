/**
 * Exact interpreted source occurrences for runtime tracking.
 *
 * Problem. NF is hash-consed: in one declaration `<ul><li>Item</li><li>Item</li></ul>` and
 * `c ? <li>Item</li> : <li>Item</li>` decode to one shared `<li>` object, so the node the
 * evaluator hands the JSX host cannot say which authored occurrence produced a clone.
 *
 * Approach. With `RelaxedProfileOptions.occurrences`, the instance evaluates an occurrence
 * view of its record: every node on a path from a module root to an Element or Fragment is
 * copied once per position, so each authored JSX occurrence is its own object. Ids, kinds,
 * atoms and flags are copied unchanged; subtrees without JSX stay the shared decoded objects.
 * The position is then carried by object identity through every later evaluation: a closure,
 * `For` row callback, deferred child thunk or prop getter holds the copied node it evaluates,
 * so it reaches the same occurrence whenever it runs. No runtime register is needed.
 *
 * Contract. The evaluator passes each Element's occurrence as the trailing `occurrence`
 * argument of `RelaxedJsxHost.element` / `component`. `{ modulePath, path }` is the module and
 * the raw child index path from that module's root to the Element; `root` is that module root
 * as the record view held it (the decoded unit's node, or the host's admitted copy of it). The path
 * equals the `occurrencePath` indexes of that unit's authored site roster row for the element,
 * and the row's `contentId` is the node id. After an in-place update, a retained closure of an
 * unchanged declaration still evaluates its predecessor's root, so `root` names the unit whose
 * rows the path indexes. The occurrence object is stable per root and position. Equal occurrences in one declaration therefore have
 * different paths; rows of one `For` callback share one path. An Element the view does not
 * reach (a body statement that is not a root child) reports null, never a guessed occurrence.
 *
 * Read sites. Two identical query reads in one component (`tasks("k"); tasks("k");`) are also
 * one decoded `Call` object. Inside a module-level `ComponentDecl` the view also copies every node
 * on a path to a `Call` or `ChainCall`, so each authored call is its own object, and
 * `relaxedReadSiteOf` gives its `{ modulePath, root, path }`, the same position contract as an
 * Element's. The path of a call equals the census `occurrencePath` indexes of a query read at it
 * (an optional call `q?.(x)` is its `ChainCall` segment); a value-role read (`createMemo(q)`) is the
 * argument at its call's `argSlot(i)`. Calls outside components are not copied.
 *
 * Hosts see only decoded nodes: `hostCallSite().callNode` is always the decoded node
 * (`originalNode`), so identity-keyed host lookups and interpreter state origins are the same
 * with tracking on and off. Copies keep the decoder's literal object shape (`codec.ts`
 * `decode`); a spread-built copy changes hidden classes and measured 8-29% slower.
 *
 * Off by default in the evaluator; the client adapter evaluates every instance this way, since
 * component-use state origins tell identical siblings apart by their path.
 * Views are memoized per record view, module and root, so a successor revision that retains a
 * decoded root retains its copies.
 */
import {
  childAt,
  forEachChild,
  someChild,
  type NfModule,
  type NfRecordView,
  type NormNode,
} from "@karst/nf-core";

/** One authored JSX occurrence: its module, the module root it was evaluated from, and its raw child index path. */
export interface RelaxedSourceOccurrence {
  readonly modulePath: string;
  /** The module root (`project.files[].module`) of the record view the occurrence's code came from. */
  readonly root: NormNode;
  readonly path: readonly number[];
}

/** Copy -> original, for every copied node. */
const ORIGINALS = new WeakMap<NormNode, NormNode>();
/** Copied Element/Fragment -> its occurrence. */
const OCCURRENCES = new WeakMap<NormNode, RelaxedSourceOccurrence>();
/** Copied Call/ChainCall inside a component -> its read-site occurrence. */
const READ_SITES = new WeakMap<NormNode, RelaxedSourceOccurrence>();
/** Original node -> whether its subtree holds an Element or Fragment (content property, shareable). */
const HAS_JSX = new WeakMap<NormNode, boolean>();
/** Original node -> whether its subtree holds JSX or a call (content property, shareable). */
const HAS_SITE = new WeakMap<NormNode, boolean>();
/** Original root -> module path -> copied root. */
const ROOT_VIEWS = new WeakMap<NormNode, Map<string, NormNode>>();
/** Original module -> its view, by the original root it was resolved against. */
const MODULE_VIEWS = new WeakMap<NfModule, WeakMap<NormNode, NfModule>>();
const RECORD_VIEWS = new WeakMap<NfRecordView, NfRecordView>();
const VIEWS = new WeakSet<NfRecordView>();

const isJsx = (node: NormNode): boolean => node.kind === "Element" || node.kind === "Fragment";
const isCall = (node: NormNode): boolean => node.kind === "Call" || node.kind === "ChainCall";

function hasJsx(node: NormNode): boolean {
  const known = HAS_JSX.get(node);
  if (known !== undefined) return known;
  const found = isJsx(node) || someChild(node, hasJsx);
  HAS_JSX.set(node, found);
  return found;
}

function hasSite(node: NormNode): boolean {
  const known = HAS_SITE.get(node);
  if (known !== undefined) return known;
  const found = isJsx(node) || isCall(node) || someChild(node, hasSite);
  HAS_SITE.set(node, found);
  return found;
}

function copyRoot(modulePath: string, root: NormNode): NormNode {
  let byPath = ROOT_VIEWS.get(root);
  const known = byPath?.get(modulePath);
  if (known !== undefined) return known;
  const path: number[] = [];
  // Inside a module-level component, calls are read sites too.
  const copiesUnder = (statement: NormNode): ((node: NormNode) => boolean) =>
    statement.kind === "ComponentDecl" ? hasSite : hasJsx;
  let copies = (node: NormNode): boolean => someChild(node, (child) => copiesUnder(child)(child));
  const copy = (node: NormNode): NormNode => {
    if (!copies(node)) return node;
    const children: NormNode[] = [];
    const parent = copies;
    for (let i = 0; i < node.children.length; i++) {
      path.push(i);
      if (path.length === 1) copies = copiesUnder(node.children[i]!);
      children.push(copy(node.children[i]!));
      path.pop();
    }
    copies = parent;
    // The decoder's literal shape (`codec.ts` `decode`), so evaluator property reads see the
    // same hidden classes on copies as on decoded nodes.
    const { kind, atoms, id } = node;
    const exported = node.exported === true;
    const isDefault = node.defaultExport === true;
    const out = Object.freeze(
      exported || isDefault
        ? {
            kind,
            atoms,
            children: Object.freeze(children),
            id,
            ...(exported ? { exported: true as const } : {}),
            ...(isDefault ? { defaultExport: true as const } : {}),
          }
        : { kind, atoms, children: Object.freeze(children), id },
    ) as NormNode;
    ORIGINALS.set(out, node);
    if (isJsx(node))
      OCCURRENCES.set(out, Object.freeze({ modulePath, root, path: Object.freeze([...path]) }));
    else if (isCall(node))
      READ_SITES.set(out, Object.freeze({ modulePath, root, path: Object.freeze([...path]) }));
    return out;
  };
  const view = copy(root);
  if (byPath === undefined) ROOT_VIEWS.set(root, (byPath = new Map()));
  byPath.set(modulePath, view);
  return view;
}

/**
 * A module's body over its root's copy. A body statement maps to the root child it is, in
 * source order (equal top-level statements are one object at several indexes). A statement that
 * is not a root child keeps its original object: its JSX then reports no occurrence.
 */
function moduleView(module: NfModule, root: NormNode, rootView: NormNode): NfModule {
  let byRoot = MODULE_VIEWS.get(module);
  const known = byRoot?.get(root);
  if (known !== undefined) return known;
  const positions = new Map<NormNode, number[]>();
  forEachChild(root, (child, index) => {
    const list = positions.get(child);
    if (list === undefined) positions.set(child, [index]);
    else list.push(index);
  });
  const body = module.body.map((statement) => {
    const index = positions.get(statement)?.shift();
    return index === undefined ? statement : childAt(rootView, index);
  });
  const view = Object.freeze({ ...module, body: Object.freeze(body) });
  if (byRoot === undefined) MODULE_VIEWS.set(module, (byRoot = new WeakMap()));
  byRoot.set(root, view);
  return view;
}

/** The occurrence view of `view` (idempotent; one occurrence view per record view object). */
export function occurrenceRecordView(recordView: NfRecordView): NfRecordView {
  if (VIEWS.has(recordView)) return recordView;
  const known = RECORD_VIEWS.get(recordView);
  if (known !== undefined) return known;
  const roots = new Map(recordView.project.files.map((file) => [file.path, file.module]));
  const files = recordView.project.files.map((file) =>
    Object.freeze({ ...file, module: copyRoot(file.path, file.module) }),
  );
  const modules = recordView.modules.map((module) => {
    const root = roots.get(module.path);
    return root === undefined ? module : moduleView(module, root, copyRoot(module.path, root));
  });
  const view = Object.freeze({
    ...recordView,
    project: Object.freeze({ ...recordView.project, files: Object.freeze(files) }),
    modules: Object.freeze(modules),
  }) as NfRecordView;
  VIEWS.add(view);
  RECORD_VIEWS.set(recordView, view);
  return view;
}

/** The occurrence of an evaluated Element or Fragment copy; null for any node outside a view. */
export function relaxedSourceOccurrenceOf(node: NormNode): RelaxedSourceOccurrence | null {
  return OCCURRENCES.get(node) ?? null;
}

/**
 * The read-site occurrence of an evaluated Call or ChainCall copy inside a module-level component;
 * null for any other node, including every call outside a view.
 */
export function relaxedReadSiteOf(node: NormNode | null): RelaxedSourceOccurrence | null {
  return node === null ? null : (READ_SITES.get(node) ?? null);
}

/** The decoded node a copy stands for; the node itself when it is no copy. */
export function originalNode<N extends NormNode | null>(node: N): N {
  return node === null ? node : ((ORIGINALS.get(node) as N | undefined) ?? node);
}
