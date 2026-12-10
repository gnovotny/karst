import type { NormNode } from "./node";
import { IrError, validateNode } from "./node";
import type { NormKind } from "./kinds";
import { isExportableDeclaration } from "./decl-index";
import { ImportDecl, Module, NamespaceImportDecl } from "./generated/nodes.gen";
import { nodeOf } from "./schema/build";
import { sharedMissingNode } from "./content-address";

/** Wire format v7. */
export type WireNode = readonly [
  kind: number,
  atoms: readonly number[],
  children: readonly number[],
  id: string,
];

export interface WireModule {
  readonly nfWireVersion: typeof NF_WIRE_VERSION;
  readonly strings: readonly string[];
  readonly nodes: readonly WireNode[];
  readonly root: number;
  /** Sorted node-table indices of exported direct children of the root Module. */
  readonly exports: readonly number[];
  /** Node-table index of the module's default-bound declaration, when present. */
  readonly defaultExport?: number;
}

const fail = (detail: string): never => {
  throw new IrError("KST_MALFORMED_WIRE_INPUT", detail);
};

/** The only wire version this build encodes and decodes. */
export const NF_WIRE_VERSION = 11;

/**
 * A wire module recorded under another wire version: bytes written by an incompatible build,
 * not corrupt ones. Holders of retained NF classify it as an incompatible format.
 */
export class NfWireVersionError extends IrError {
  readonly supported: readonly number[] = Object.freeze([NF_WIRE_VERSION]);

  constructor(readonly recorded: number) {
    super("KST_MALFORMED_WIRE_INPUT", `unsupported wire version ${recorded}`);
    this.name = "NfWireVersionError";
  }
}

/** Post-order, merkle-deduped, first-occurrence interning. Deterministic. */
export function encode(root: NormNode): WireModule {
  const strings: string[] = [];
  const stringIndex = new Map<string, number>();
  const intern = (s: string): number => {
    let idx = stringIndex.get(s);
    if (idx === undefined) {
      idx = strings.length;
      strings.push(s);
      stringIndex.set(s, idx);
    }
    return idx;
  };

  const nodes: WireNode[] = [];
  const nodeIndex = new Map<string, number>(); // content id → table index (dedup)

  const visit = (node: NormNode): number => {
    const existing = nodeIndex.get(node.id);
    if (existing !== undefined) return existing;
    const children = node.children.map(visit);
    const wire: WireNode = [intern(node.kind), node.atoms.map(intern), children, node.id];
    const idx = nodes.length;
    nodes.push(wire);
    nodeIndex.set(node.id, idx);
    return idx;
  };

  const rootIdx = visit(root);
  const statements = root.kind === "Module" ? Module.statements(root) : [];
  const exports =
    root.kind === "Module"
      ? [
          ...new Set(
            statements
              .filter((child) => child.exported === true)
              .map((child) => nodeIndex.get(child.id)!),
          ),
        ].sort((a, b) => a - b)
      : [];
  const defaultExport =
    root.kind === "Module" ? statements.find((child) => child.defaultExport === true) : undefined;
  return {
    nfWireVersion: NF_WIRE_VERSION,
    strings,
    nodes,
    root: rootIdx,
    // Not frozen: a frozen array anywhere in the module takes `JSON.stringify` off its fast
    // path for the whole module, about 3.5x slower for `encodeToString`.
    exports,
    ...(defaultExport === undefined ? {} : { defaultExport: nodeIndex.get(defaultExport.id)! }),
  };
}

/**
 * The nodes of `root` in post-order, each content id once (its first occurrence): the order
 * `encode` writes its node table in. A unit delta names a basis node by its index here.
 */
export function wireNodeTable(root: NormNode): readonly NormNode[] {
  const nodes: NormNode[] = [];
  const seen = new Set<string>();
  const visit = (node: NormNode): void => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    for (const child of node.children) visit(child);
    nodes.push(node);
  };
  visit(root);
  return nodes;
}

/**
 * One decoded node: frozen, with the module-level export marks as flags. A `Missing` record with
 * no atoms, children or flags is the shared `Missing` node of its id.
 */
export function wireNodeOf(
  kind: NormKind,
  atoms: string[],
  children: NormNode[],
  id: string,
  exported: boolean,
  isDefault: boolean,
): NormNode {
  const shared =
    kind === "Missing" && atoms.length === 0 && children.length === 0 && !exported && !isDefault
      ? sharedMissingNode(id)
      : undefined;
  if (shared !== undefined) return shared;
  // One object literal per node, not conditional spreads.
  return nodeOf(
    Object.freeze(
      exported || isDefault
        ? {
            kind,
            atoms: Object.freeze(atoms),
            children: Object.freeze(children),
            id,
            ...(exported ? { exported: true as const } : {}),
            ...(isDefault ? { defaultExport: true as const } : {}),
          }
        : { kind, atoms: Object.freeze(atoms), children: Object.freeze(children), id },
    ),
  );
}

export function encodeToString(root: NormNode): string {
  return JSON.stringify(encode(root));
}

export function decode(wire: WireModule | string): NormNode {
  const module: unknown = typeof wire === "string" ? JSON.parse(wire) : wire;
  if (typeof module !== "object" || module === null) fail("wire module is not an object");
  const { nfWireVersion, strings, nodes, root, exports, defaultExport } =
    module as Partial<WireModule>;
  if (nfWireVersion !== NF_WIRE_VERSION) {
    const recorded: unknown = nfWireVersion;
    if (typeof recorded === "number" && Number.isSafeInteger(recorded))
      throw new NfWireVersionError(recorded);
    fail(`unsupported wire version ${String(recorded)}`);
  }
  if (!Array.isArray(strings) || !Array.isArray(nodes) || !Array.isArray(exports)) {
    fail("malformed wire module");
  }
  const wireNodes = nodes as readonly WireNode[];
  const exportIndices = exports as readonly number[];
  const rootIdx: number = typeof root === "number" ? root : fail("malformed wire root");
  let previousExport = -1;
  for (const idx of exportIndices) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= wireNodes.length || idx <= previousExport) {
      fail(`malformed export index ${String(idx)}`);
    }
    previousExport = idx;
  }
  const exportSet = new Set(exportIndices);
  if (
    defaultExport !== undefined &&
    (!Number.isInteger(defaultExport) || defaultExport < 0 || defaultExport >= wireNodes.length)
  ) {
    fail(`malformed default export index ${String(defaultExport)}`);
  }

  const str = (idx: number): string => {
    const s = (strings as readonly string[])[idx];
    if (typeof s !== "string") fail(`dangling string index ${idx}`);
    return s as string;
  };

  const built: NormNode[] = [];
  const build = (idx: number): NormNode => {
    if (!Number.isInteger(idx) || idx < 0 || idx >= wireNodes.length) {
      fail(`dangling node index ${idx}`);
    }
    const cached = built[idx];
    if (cached) return cached;
    const entry = wireNodes[idx]!;
    if (!Array.isArray(entry) || entry.length !== 4) fail(`malformed node record ${idx}`);
    const kindIdx = entry[0];
    const atomIdxs = entry[1];
    const childIdxs = entry[2];
    const id = entry[3];
    if (!Array.isArray(atomIdxs) || !Array.isArray(childIdxs)) fail(`malformed node record ${idx}`);
    if (typeof id !== "string") fail(`malformed id on node ${idx}`);
    const atomCount = atomIdxs.length;
    const childCount = childIdxs.length;
    // Post-order wire ⇒ children precede parents; a forward reference is malformed.
    for (let i = 0; i < childCount; i++)
      if (childIdxs[i]! >= idx) fail(`forward child reference in node ${idx}`);
    const kind = str(kindIdx) as NormKind;
    // Index loops, not `map`.
    const atoms: string[] = [];
    for (let i = 0; i < atomCount; i++) atoms.push(str(atomIdxs[i]!));
    const children: NormNode[] = [];
    for (let i = 0; i < childCount; i++) children.push(build(childIdxs[i]!));
    // Unchecked: `validateNode` below checks the whole decoded tree.
    const node = wireNodeOf(kind, atoms, children, id, exportSet.has(idx), idx === defaultExport);
    built[idx] = node;
    return node;
  };

  const rootNode = build(rootIdx);
  if (exportIndices.length > 0 && rootNode.kind !== "Module") {
    fail("non-Module root cannot carry exports");
  }
  const directChildren = new Set(rootNode.kind === "Module" ? wireNodes[rootIdx]![2] : []);
  for (const idx of exportIndices) {
    const declaration = built[idx]!;
    // An exported ImportDecl is a named re-export.
    if (
      !directChildren.has(idx) ||
      (!isExportableDeclaration(declaration) &&
        !ImportDecl.is(declaration) &&
        !NamespaceImportDecl.is(declaration))
    ) {
      fail(`export index ${idx} does not name an exportable direct Module declaration`);
    }
  }
  if (defaultExport !== undefined) {
    const declaration = built[defaultExport]!;
    if (
      !directChildren.has(defaultExport) ||
      (declaration.kind !== "FuncDecl" && declaration.kind !== "ComponentDecl")
    ) {
      fail(
        `default export index ${defaultExport} does not name a direct Module FuncDecl or ComponentDecl`,
      );
    }
  }
  validateNode(rootNode);
  return rootNode;
}
