/** Source occurrence evidence shared by application and program interpreted execution. */
import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { reuseAssertEnabled, workCount } from "@karst/crypto/work";
import {
  authoredSiteRefKey,
  type AuthoredSiteRef,
  type AuthoredSiteRosterRow,
} from "./authored-site-roster";
import {
  deriveRecordAuthoredSiteCorrespondenceV1,
  IMPORT_ROW_KINDS,
  roleShape,
  readVerifiedSourceAuthoredSiteCorrespondenceV1,
  type AuthoredSiteCorrespondenceInput,
  type AuthoredSiteBatchRowsV1,
  type AuthoredSiteOperationPairV1,
  type AuthoredSiteRowSetV1,
  type VerifiedSourceAuthoredSiteCorrespondenceV1,
} from "./authored-site-correspondence";
import type { NfRecordId } from "./nf-record-id";
import type { AuthoredNormKind } from "./authored-nf-vocabulary.gen";
import {
  encodeAuthoredDeclarationRef,
  siteContinuousDeclarationCorrespondence,
  type AuthoredDeclarationRef,
  type DeclarationCorrespondence,
} from "./project-correspondence";
import type { CatalogSourceCorrespondenceV1, CatalogSourceSiteV1 } from "./catalog-source-relation";

/**
 * NF node view; this package does not own normalization or interpreter syntax, so
 * `kind` uses the generated atlas vocabulary (`atlas` cannot import `@karst/nf-core`).
 * `NonNull` and `CollectionDecl` are the split kinds read below before they join the vocabulary.
 */
export interface InterpreterOriginNodeV1 {
  readonly id: string;
  readonly kind: AuthoredNormKind | "NonNull" | "CollectionDecl";
}
/**
 * The NF reads the origin walk needs. `atlas` cannot import `@karst/nf-core` (that package
 * depends on this one), so the admission owner injects the schema's walker API and named
 * accessors (`@karst/nf-core` `INTERPRETER_ORIGIN_NF_READER`); a layout change then cannot
 * silently move the initializer this walk reads.
 */
export interface InterpreterOriginNfReaderV1<N extends InterpreterOriginNodeV1> {
  /** Structural: every child, at raw child indexes (the roster's occurrence-path indexes). */
  readonly childCount: (node: N) => number;
  readonly childAt: (node: N, index: number) => N;
  /** A `VarDecl`'s initializer, else undefined. */
  readonly varDeclInit: (node: N) => N | undefined;
  /** The operand of an `AsExpr` or `NonNull`. */
  readonly assertionOperand: (node: N) => N;
  /**
   * Each binding of an `ImportDecl` or `NamespaceImportDecl`: its local name, the import target
   * (package specifier or resolved module path), the name it imports (`*` for a namespace) and
   * whether it is a value binding. Empty for any other node.
   */
  readonly importBindings: (node: N) => readonly Readonly<{
    local: string;
    target: string;
    imported: string;
    value: boolean;
  }>[];
}
export interface InterpreterSourceOriginV1 {
  readonly originId: `iso1_b3:${string}`;
  readonly modulePath: string;
  readonly nodeId: string;
  readonly kind: "host-call" | "component";
  readonly site: AuthoredSiteRef;
  /** The call's exact child occurrence below its nearest authored source row. */
  readonly relativePath: readonly number[];
  /**
   * The single module-level declaration whose source row lexically contains the call, else null.
   * Equal interned calls in different declarations are distinct occurrences once the executor
   * reports the same lexical owner (#1033).
   */
  readonly owner: string | null;
  /**
   * Sorted comma-joined local names of the declaration row whose initializer is exactly this call
   * (under `as` assertions), else null. Separates repeats in one declaration (#1035). `*` when the
   * initialized declaration's row does not name its bindings (nested scopes); it matches no
   * executor binding and leaves every equal repeat ambiguous.
   */
  readonly binding: string | null;
}
/**
 * A record's origins: its units' rows under the issuer's roster id (no head or basis), and their
 * origins in module path order.
 */
export interface InterpreterSourceOriginsV1 {
  readonly roster: AuthoredSiteRowSetV1;
  readonly origins: readonly InterpreterSourceOriginV1[];
}
/** One module's origins by call node id. */
type CallOrigins = ReadonlyMap<string, readonly InterpreterSourceOriginV1[]>;
/** One module's component uses by their element's occurrence path, under the module root they were bound from. */
interface UseOrigins {
  readonly root: object;
  readonly byPath: ReadonlyMap<string, InterpreterSourceOriginV1>;
  /** The root's top-level statements: node id to child indexes. */
  readonly statements: ReadonlyMap<string, readonly number[]>;
}
const UTF8 = new TextEncoder();
const pathKey = (path: readonly number[]): string => path.join(".");
const bindingKey = (names: readonly string[]): string => [...names].sort().join(",");
const UNNAMED = "*";
type Initialized = Readonly<{ call: InterpreterOriginNodeV1; binding: string }>;
const isAssertion = (node: InterpreterOriginNodeV1): boolean =>
  node.kind === "AsExpr" || node.kind === "NonNull";
const modulePathOf = (row: AuthoredSiteRosterRow): string =>
  row.ref.container.kind === "module"
    ? row.ref.container.modulePath
    : row.ref.container.declaration.modulePath;
const refModulePath = (ref: AuthoredSiteRef): string =>
  ref.container.kind === "module" ? ref.container.modulePath : ref.container.declaration.modulePath;
const comparePath = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const declarationKey = (ref: AuthoredDeclarationRef): string =>
  JSON.stringify([...encodeAuthoredDeclarationRef(ref)]);

declare const unitOriginsBrand: unique symbol;
/**
 * One module's origins bound from its own site rows: independent of any roster id, so a
 * host binds them once per unit and composes a record's origin set from the units it runs.
 * Opaque; only `composeInterpreterSourceOriginsFromUnitsV1` reads it.
 */
export interface InterpreterUnitSourceOriginsV1 {
  readonly path: string;
  readonly [unitOriginsBrand]: true;
}
type DeclarationRow = Extract<AuthoredSiteRosterRow, { kind: "declaration" }>;
interface UnitOriginsSlot {
  readonly rows: readonly AuthoredSiteRosterRow[];
  readonly origins: readonly InterpreterSourceOriginV1[];
  readonly byCall: CallOrigins;
  readonly uses: UseOrigins;
  readonly imports: ImportIdentities;
  /** Its declaration rows by each binding's key. */
  readonly declarations: ReadonlyMap<string, DeclarationRow>;
  /** The bindings of other modules its component heads name, by key. */
  readonly foreignHeads: ReadonlyMap<string, AuthoredDeclarationRef>;
}
const UNIT_ORIGINS = new WeakMap<InterpreterUnitSourceOriginsV1, UnitOriginsSlot>();
/**
 * The identity of each binding of an import row, keyed by `modulePath\0localName`: its import
 * target and the name it imports, as the accepted declaration inventory identifies it. Null for a
 * type binding, which heads nothing and pairs with nothing.
 */
type ImportIdentities = ReadonlyMap<string, string | null>;
/** Retained evidence: each origin set's modules by path. Equal slots mean the same unit. */
const MODULES = new WeakMap<InterpreterSourceOriginsV1, ReadonlyMap<string, UnitOriginsSlot>>();

/**
 * Bind one unit's origins from its module NF and its own site rows (the roster rows whose module
 * path is its path). Each row must resolve in the admitted NF at its full path and content id, so
 * a wire-built tree alone cannot manufacture a source row. A host retains the result with the unit
 * and composes it into every record that runs the same unit node.
 */
export function bindInterpreterUnitSourceOriginsV1<N extends InterpreterOriginNodeV1>(input: {
  readonly path: string;
  readonly module: N;
  readonly sites: readonly AuthoredSiteRosterRow[];
  readonly reader: InterpreterOriginNfReaderV1<N>;
}): InterpreterUnitSourceOriginsV1 {
  for (const row of input.sites) {
    if (modulePathOf(row) !== input.path)
      throw new TypeError("unit source origin row names another module");
  }
  return bindUnitOrigins(input.path, input.module, input.sites, input.reader);
}

/**
 * A record's origin set from its units' bound origins, under the issuer's roster id, which the
 * host cannot recompute from a subset of the project's rows and trusts: the rows in the given unit
 * order, the origins in module path order. O(units) plus copying the rows and origins; no NF is
 * walked. Equal rows give equal origins under any roster id.
 */
export function composeInterpreterSourceOriginsFromUnitsV1(input: {
  readonly rosterId: `b3:${string}`;
  readonly units: readonly InterpreterUnitSourceOriginsV1[];
}): InterpreterSourceOriginsV1 {
  if (!isCanonicalId("b3:", input.rosterId))
    throw new TypeError("interpreter origin roster id is not canonical");
  const modules = new Map<string, UnitOriginsSlot>();
  for (const unit of input.units) {
    const slot = UNIT_ORIGINS.get(unit);
    if (slot === undefined)
      throw new TypeError("interpreter unit source origins are not retained evidence");
    if (modules.has(unit.path)) throw new TypeError("duplicate interpreter origin module");
    modules.set(unit.path, slot);
  }
  return composeOrigins(input.rosterId, modules, []);
}

/** An origin set over `modules`, with `context` rows (other modules' declaration rows) after theirs. */
function composeOrigins(
  rosterId: `b3:${string}`,
  modules: ReadonlyMap<string, UnitOriginsSlot>,
  context: readonly AuthoredSiteRosterRow[],
): InterpreterSourceOriginsV1 {
  const rows: AuthoredSiteRosterRow[] = [];
  for (const slot of modules.values()) rows.push(...slot.rows);
  rows.push(...context);
  const origins: InterpreterSourceOriginV1[] = [];
  for (const path of [...modules.keys()].sort(comparePath))
    origins.push(...modules.get(path)!.origins);
  const result = Object.freeze({
    roster: Object.freeze({ rosterId, rows: Object.freeze(rows) }),
    origins: Object.freeze(origins),
  });
  MODULES.set(result, modules);
  return result;
}

/**
 * One module's walk. `originId` hashes the module path, the site's ref key, the relative path,
 * the node id and the kind, not the roster id: the roster id moves on every edit, while
 * correspondence pairs by site refs and never compares origin ids across records, so an
 * unchanged unit keeps its origins.
 */
function bindUnitOrigins<N extends InterpreterOriginNodeV1>(
  modulePath: string,
  module: N,
  rows: readonly AuthoredSiteRosterRow[],
  reader: InterpreterOriginNfReaderV1<N>,
): InterpreterUnitSourceOriginsV1 {
  const sites = new Map<string, AuthoredSiteRosterRow>();
  const imports = new Map<string, string | null>();
  const declarations = new Map<string, DeclarationRow>();
  const foreignHeads = new Map<string, AuthoredDeclarationRef>();
  for (const row of rows) {
    if (row.kind === "declaration")
      for (const ref of row.declarations) declarations.set(declarationKey(ref), row);
    else if (
      row.kind === "element" &&
      row.head.kind === "component" &&
      row.head.binding.modulePath !== modulePath
    )
      foreignHeads.set(declarationKey(row.head.binding), row.head.binding);
    let node: N | undefined = module;
    for (const step of row.occurrencePath) {
      if (node?.kind !== step.parentKind)
        throw new TypeError("source origin path disagrees with admitted NF");
      node =
        step.index >= 0 && step.index < reader.childCount(node)
          ? reader.childAt(node, step.index)
          : undefined;
    }
    if (node === undefined || node.id !== row.contentId)
      throw new TypeError("source origin content disagrees with admitted NF");
    if (
      ((row.kind === "declaration" || row.kind === "statement") && node.kind !== row.nfKind) ||
      (row.kind === "block" && node.kind !== "Block") ||
      (row.kind === "element" && node.kind !== "Element" && node.kind !== "Fragment")
    ) {
      throw new TypeError("source origin kind disagrees with admitted NF");
    }
    // The row's content id covers the statement, so its bindings are read from the verified node.
    if (row.kind === "declaration" && IMPORT_ROW_KINDS.has(row.nfKind)) {
      for (const binding of reader.importBindings(node)) {
        imports.set(
          `${modulePath}\0${binding.local}`,
          binding.value ? JSON.stringify([binding.target, binding.imported]) : null,
        );
      }
    }
    const key = pathKey(row.occurrencePath.map((step) => step.index));
    if (sites.has(key)) throw new TypeError("duplicate interpreter source occurrence");
    sites.set(key, row);
  }
  const origins: InterpreterSourceOriginV1[] = [];
  const byCall = new Map<string, InterpreterSourceOriginV1[]>();
  const byPath = new Map<string, InterpreterSourceOriginV1>();
  const visit = (
    node: N,
    path: readonly number[],
    anchor: AuthoredSiteRosterRow | undefined,
    owner: string | null,
    initialized: Initialized | undefined,
  ): void => {
    const row = sites.get(pathKey(path));
    const site = row ?? anchor;
    // The interpreter reports a binding for a `VarDecl` initializer that is exactly a `Call`.
    if (node.kind === "VarDecl") {
      // `expr!` (`NonNull`) is peeled like `as`; a collection declaration (`CollectionDecl`)
      // keeps the `Call` treatment.
      let call = reader.varDeclInit(node);
      while (call !== undefined && isAssertion(call)) call = reader.assertionOperand(call);
      const names = row?.kind === "declaration" ? row.declarations.map((ref) => ref.localName) : [];
      initialized =
        call?.kind === "Call" || call?.kind === "CollectionDecl"
          ? { call, binding: names.length === 0 ? UNNAMED : bindingKey(names) }
          : undefined;
    }
    // A `For` use is a component use too: its keyed rows pair through the list's origin.
    const kind =
      node.kind === "Call" || node.kind === "CollectionDecl" || node.kind === "ChainCall"
        ? "host-call"
        : node.kind === "Element" &&
            site?.kind === "element" &&
            (site.head.kind === "component" ||
              site.head.kind === "lexical" ||
              (site.head.kind === "control-flow" && site.head.binding === "For"))
          ? "component"
          : undefined;
    if (kind !== undefined && site !== undefined) {
      const relativePath = Object.freeze(path.slice(site.occurrencePath.length));
      const originId = hashCanonicalId(
        "iso1_b3:",
        UTF8.encode(
          JSON.stringify([
            "interpreter-source-origin/2",
            modulePath,
            authoredSiteRefKey(site.ref),
            relativePath,
            node.id,
            kind,
          ]),
        ),
      ) as `iso1_b3:${string}`;
      const binding = initialized?.call === node ? initialized.binding : null;
      const origin = Object.freeze({
        originId,
        modulePath,
        nodeId: node.id,
        kind,
        site: site.ref,
        relativePath,
        owner,
        binding,
      });
      origins.push(origin);
      const members = byCall.get(node.id) ?? [];
      members.push(origin);
      byCall.set(node.id, members);
      if (kind === "component" && relativePath.length === 0) byPath.set(pathKey(path), origin);
    }
    // A module-binding declaration row owns everything below it.
    const below =
      row?.kind === "declaration" &&
      row.ref.container.kind === "module" &&
      row.declarations.length === 1 &&
      row.declarations[0]!.scope === "module"
        ? row.declarations[0]!.localName
        : owner;
    for (let index = 0; index < reader.childCount(node); index += 1) {
      visit(reader.childAt(node, index), [...path, index], site, below, initialized);
    }
  };
  visit(module, [], undefined, null, undefined);
  const unit = Object.freeze({ path: modulePath }) as InterpreterUnitSourceOriginsV1;
  const statements = new Map<string, number[]>();
  for (let index = 0; index < reader.childCount(module); index += 1) {
    const id = reader.childAt(module, index).id;
    statements.set(id, [...(statements.get(id) ?? []), index]);
  }
  UNIT_ORIGINS.set(
    unit,
    Object.freeze({
      rows: Object.freeze([...rows]),
      origins: Object.freeze(origins),
      byCall,
      uses: Object.freeze({ root: module, byPath, statements }),
      imports,
      declarations,
      foreignHeads,
    }),
  );
  return unit;
}

/**
 * Equal interned node ids can denote different source occurrences; ambiguity grants no carry.
 * `owner` is the module-level declaration the executor reports as lexically containing the call;
 * it selects among occurrences in different declarations. A function is read only when several
 * occurrences share the node id. `binding` is the executor's comma-joined local names of the
 * declaration the call initializes; it selects among repeats in one declaration.
 */
export function interpreterSourceOriginForCallV1(
  origins: InterpreterSourceOriginsV1,
  modulePath: string,
  nodeId: string,
  owner: string | null | (() => string | null) = null,
  binding: string | null = null,
): InterpreterSourceOriginV1 | null {
  const retained = MODULES.get(origins);
  if (retained === undefined)
    throw new TypeError("interpreter source origins are not retained evidence");
  const candidates = retained.get(modulePath)?.byCall.get(nodeId) ?? [];
  if (candidates.length === 1) return candidates[0]!;
  if (candidates.length === 0) return null;
  const name = typeof owner === "function" ? owner() : owner;
  if (name === null) return null;
  const owned = candidates.filter((candidate) => candidate.owner === name);
  if (owned.length === 1) return owned[0]!;
  if (
    owned.length === 0 ||
    binding === null ||
    owned.some((candidate) => candidate.binding === UNNAMED)
  )
    return null;
  const key = bindingKey(binding.split(","));
  const bound = owned.filter((candidate) => candidate.binding === key);
  return bound.length === 1 ? bound[0]! : null;
}

/**
 * The component use at an exact element occurrence (`@karst/nf-interpreter/evaluator` occurrence view): `path` is
 * the raw child index path from the module root `root` to the element, and `statement` the node
 * id of the root child the path starts at. Equal elements in one declaration share a node id but
 * not a path, so this tells identical siblings apart. A retained closure of an earlier revision
 * evaluates its own root: its top-level statement, unchanged and so equal in content, is found by
 * id in the set's root, and the rest of the path addresses the same subtree. Null when that
 * statement is not exactly one child of the set's root, or no use row is at the path.
 */
export function interpreterSourceOriginForOccurrenceV1(
  origins: InterpreterSourceOriginsV1,
  modulePath: string,
  root: object,
  path: readonly number[],
  statement: string,
): InterpreterSourceOriginV1 | null {
  const retained = MODULES.get(origins);
  if (retained === undefined)
    throw new TypeError("interpreter source origins are not retained evidence");
  const uses = retained.get(modulePath)?.uses;
  if (uses === undefined || path.length === 0) return null;
  if (uses.root === root) return uses.byPath.get(pathKey(path)) ?? null;
  const at = uses.statements.get(statement);
  return at?.length !== 1 ? null : (uses.byPath.get(pathKey([at[0]!, ...path.slice(1)])) ?? null);
}

/** Used by the state correspondence owner before consuming either exact endpoint. */
export function retainedInterpreterSourceOriginsV1(
  value: InterpreterSourceOriginsV1,
): InterpreterSourceOriginsV1 {
  if (!MODULES.has(value))
    throw new TypeError("interpreter source origins are not retained evidence");
  return value;
}

export interface InterpreterStateCorrespondenceV1 {
  readonly previousRosterId: `b3:${string}`;
  readonly nextRosterId: `b3:${string}`;
  readonly pairs: readonly StatePair[];
}
type StatePair = Readonly<{ previous: `iso1_b3:${string}`; next: `iso1_b3:${string}` }>;
const STATE_PROOFS = new WeakMap<
  InterpreterStateCorrespondenceV1,
  Readonly<{ previous: InterpreterSourceOriginsV1; next: InterpreterSourceOriginsV1 }>
>();

/**
 * Declaration continuity establishes the owner only. A primitive additionally needs an unchanged
 * exact source row, its relative call occurrence and unique membership in both admitted images.
 * A component use is its own element row: a `preserve` row already proves the same component at
 * a corresponding position, so it pairs whatever its attributes or children,
 * as an ESM site keeps its child across prop edits. A use in a subtree an NF operation moved to
 * another parent has no `preserve` row (the matcher breaks the moved root), so it starts fresh. Identical sibling uses, which no site row
 * pairs, pair in source order under a preserved parent with as many of them on both sides. A use
 * need not have a unique node id: the runtime resolves it by occurrence position. The source oracle
 * handles semantic removals/replacements before this narrower state relation.
 */
function stateRelation(input: {
  readonly previous: InterpreterSourceOriginsV1;
  readonly next: InterpreterSourceOriginsV1;
  readonly sites: VerifiedSourceAuthoredSiteCorrespondenceV1;
  readonly catalog?: CatalogCorrespondence;
  /** Rows of explicitly broken declarations, which take precedence over catalog correspondence. */
  readonly catalogVeto?: Readonly<{
    previous: readonly AuthoredSiteRef[];
    next: readonly AuthoredSiteRef[];
  }>;
}): Readonly<{ pairs: readonly StatePair[]; rowPairs: ReadonlyMap<string, string> }> {
  const { previous, next } = input;
  const sites = readVerifiedSourceAuthoredSiteCorrespondenceV1(input.sites);
  if (
    sites.previousRosterId !== previous.roster.rosterId ||
    sites.nextRosterId !== next.roster.rosterId
  ) {
    throw new TypeError("interpreter state correspondence names different source endpoints");
  }
  const oldRows = new Map(previous.roster.rows.map((row) => [authoredSiteRefKey(row.ref), row]));
  const newRows = new Map(next.roster.rows.map((row) => [authoredSiteRefKey(row.ref), row]));
  const newBySite = new Map<string, InterpreterSourceOriginV1[]>();
  for (const origin of next.origins) {
    const key = authoredSiteRefKey(origin.site);
    const members = newBySite.get(key) ?? [];
    members.push(origin);
    newBySite.set(key, members);
  }
  const rowPairs = new Map(
    sites.rows.flatMap((row) =>
      row.kind === "preserve"
        ? [[authoredSiteRefKey(row.previous), authoredSiteRefKey(row.next)] as const]
        : [],
    ),
  );
  const pairs: StatePair[] = [];
  const usedNext = new Set<string>();
  const claimedPrevious = new Set<string>();
  const claimedNext = new Set<string>();
  if (input.catalog !== undefined) {
    const address = (modulePath: string, occurrence: readonly number[]): string =>
      JSON.stringify([modulePath, occurrence]);
    const siteKey = (site: CatalogSourceSiteV1): string =>
      address(site.modulePath, site.occurrence);
    const originPath = (
      origin: InterpreterSourceOriginV1,
      rows: ReadonlyMap<string, AuthoredSiteRosterRow>,
    ) => [
      ...rows.get(authoredSiteRefKey(origin.site))!.occurrencePath.map((step) => step.index),
      ...origin.relativePath,
    ];
    const inventory = (
      origins: InterpreterSourceOriginsV1,
      rows: ReadonlyMap<string, AuthoredSiteRosterRow>,
    ) =>
      new Map(
        origins.origins.map((origin) => [
          address(origin.modulePath, originPath(origin, rows)),
          origin,
        ]),
      );
    const oldOrigins = inventory(previous, oldRows),
      newOrigins = inventory(next, newRows);
    const veto = (
      origin: InterpreterSourceOriginV1,
      rows: ReadonlyMap<string, AuthoredSiteRosterRow>,
      refs: readonly AuthoredSiteRef[],
    ) => {
      const path = originPath(origin, rows);
      return refs.some((ref) => {
        const row = rows.get(authoredSiteRefKey(ref));
        return (
          row !== undefined &&
          modulePathOf(row) === origin.modulePath &&
          row.occurrencePath.every((step, index) => path[index] === step.index)
        );
      });
    };
    const oldCounts = new Map<string, number>(),
      newCounts = new Map<string, number>();
    for (const pair of input.catalog.catalogPairs) {
      const oldKey = siteKey(pair.previous),
        newKey = siteKey(pair.next);
      oldCounts.set(oldKey, (oldCounts.get(oldKey) ?? 0) + 1);
      newCounts.set(newKey, (newCounts.get(newKey) ?? 0) + 1);
      const before = oldOrigins.get(oldKey),
        after = newOrigins.get(newKey);
      if (before !== undefined) claimedPrevious.add(before.originId);
      if (after !== undefined) claimedNext.add(after.originId);
    }
    const oldResets = new Set(input.catalog.catalogResets.previous.map(siteKey));
    const newResets = new Set(input.catalog.catalogResets.next.map(siteKey));
    for (const key of oldResets) {
      const origin = oldOrigins.get(key);
      if (origin !== undefined) claimedPrevious.add(origin.originId);
    }
    for (const key of newResets) {
      const origin = newOrigins.get(key);
      if (origin !== undefined) claimedNext.add(origin.originId);
    }
    for (const pair of input.catalog.catalogPairs) {
      const oldKey = siteKey(pair.previous),
        newKey = siteKey(pair.next);
      const before = oldOrigins.get(oldKey),
        after = newOrigins.get(newKey);
      if (
        oldCounts.get(oldKey) !== 1 ||
        newCounts.get(newKey) !== 1 ||
        oldResets.has(oldKey) ||
        newResets.has(newKey) ||
        before === undefined ||
        after === undefined ||
        pair.previous.kind !== pair.next.kind ||
        before.kind !== after.kind ||
        before.kind !== (pair.previous.kind === "component" ? "component" : "host-call") ||
        veto(before, oldRows, input.catalogVeto?.previous ?? []) ||
        veto(after, newRows, input.catalogVeto?.next ?? []) ||
        interpreterSourceOriginForCallV1(
          previous,
          before.modulePath,
          before.nodeId,
          before.owner,
          before.binding,
        ) !== before ||
        interpreterSourceOriginForCallV1(
          next,
          after.modulePath,
          after.nodeId,
          after.owner,
          after.binding,
        ) !== after ||
        usedNext.has(after.originId)
      )
        continue;
      usedNext.add(after.originId);
      pairs.push(Object.freeze({ previous: before.originId, next: after.originId }));
    }
  }
  const isUse = (origin: InterpreterSourceOriginV1): boolean =>
    origin.kind === "component" && origin.relativePath.length === 0;
  const pairedPrevious = new Set<string>();
  for (const origin of previous.origins) {
    if (claimedPrevious.has(origin.originId)) continue;
    // A use resolves by its occurrence position at run time; a call needs a unique node id.
    const use = isUse(origin);
    if (
      !use &&
      interpreterSourceOriginForCallV1(
        previous,
        origin.modulePath,
        origin.nodeId,
        origin.owner,
        origin.binding,
      ) !== origin
    )
      continue;
    const oldKey = authoredSiteRefKey(origin.site);
    const newKey = rowPairs.get(oldKey);
    if (
      newKey === undefined ||
      (!use && oldRows.get(oldKey)?.contentId !== newRows.get(newKey)?.contentId)
    )
      continue;
    const matches = (newBySite.get(newKey) ?? []).filter(
      (candidate) =>
        candidate.kind === origin.kind &&
        (use || candidate.nodeId === origin.nodeId) &&
        pathKey(candidate.relativePath) === pathKey(origin.relativePath) &&
        !claimedNext.has(candidate.originId) &&
        (use ||
          interpreterSourceOriginForCallV1(
            next,
            candidate.modulePath,
            candidate.nodeId,
            candidate.owner,
            candidate.binding,
          ) === candidate),
    );
    if (matches.length !== 1 || usedNext.has(matches[0]!.originId)) continue;
    const candidate = matches[0]!;
    usedNext.add(candidate.originId);
    pairedPrevious.add(origin.originId);
    pairs.push(Object.freeze({ previous: origin.originId, next: candidate.originId }));
  }
  // Siblings with equal heads: structural matching pairs none of a bucket of
  // two or more, such as identical elements, which share a content id. Under a preserved parent,
  // the unpaired rows with one content id and syntactic role pair in source order when
  // the parent holds the same number of them on both sides and their component continues; their
  // uses pair with them. A row the batch removed or made (`operation` evidence) is not open.
  const open = (side: "previous" | "next"): Set<string> =>
    new Set(
      sites.rows.flatMap((row) =>
        row.kind === "remove" || row.kind === "add"
          ? row.evidence !== undefined
            ? []
            : side === "previous"
              ? row.kind === "remove"
                ? [authoredSiteRefKey(row.previous)]
                : []
              : row.kind === "add"
                ? [authoredSiteRefKey(row.next)]
                : []
          : [],
      ),
    );
  const siblings = (
    rows: readonly AuthoredSiteRosterRow[],
    parentOf: (parent: AuthoredSiteRef) => string | undefined,
    unpaired: ReadonlySet<string>,
  ): Map<string, AuthoredSiteRosterRow[]> => {
    const groups = new Map<string, AuthoredSiteRosterRow[]>();
    const closed = new Set<string>();
    for (const row of rows) {
      if (row.kind !== "element" || row.syntacticParent === null) continue;
      const parent = parentOf(row.syntacticParent);
      if (parent === undefined) continue;
      const key = JSON.stringify([parent, row.contentId, roleShape(row.childPath)]);
      if (!unpaired.has(authoredSiteRefKey(row.ref))) closed.add(key);
      const members = groups.get(key) ?? [];
      members.push(row);
      groups.set(key, members);
    }
    for (const key of closed) groups.delete(key);
    return groups;
  };
  const usesBySite = (origins: InterpreterSourceOriginsV1) =>
    new Map(
      origins.origins.filter(isUse).map((origin) => [authoredSiteRefKey(origin.site), origin]),
    );
  const oldUses = usesBySite(previous),
    newUses = usesBySite(next);
  const order = (a: AuthoredSiteRosterRow, b: AuthoredSiteRosterRow): number => {
    for (
      let index = 0;
      index < Math.min(a.occurrencePath.length, b.occurrencePath.length);
      index += 1
    ) {
      const delta = a.occurrencePath[index]!.index - b.occurrencePath[index]!.index;
      if (delta !== 0) return delta;
    }
    return a.occurrencePath.length - b.occurrencePath.length;
  };
  // A component head continues when its declaration's row is preserved into the row declaring the next head.
  const declarationRows = (roster: AuthoredSiteRowSetV1) =>
    new Map(
      roster.rows.flatMap((row) =>
        row.kind === "declaration"
          ? row.declarations.map(
              (ref) =>
                [
                  JSON.stringify([...encodeAuthoredDeclarationRef(ref)]),
                  authoredSiteRefKey(row.ref),
                ] as const,
            )
          : [],
      ),
    );
  const oldDeclarations = declarationRows(previous.roster),
    newDeclarations = declarationRows(next.roster);
  const headContinues = (before: AuthoredSiteRosterRow, after: AuthoredSiteRosterRow): boolean => {
    if (
      before.kind !== "element" ||
      after.kind !== "element" ||
      before.head.kind !== after.head.kind
    )
      return false;
    if (before.head.kind !== "component" || after.head.kind !== "component")
      return before.head.kind === "lexical";
    const from = oldDeclarations.get(
      JSON.stringify([...encodeAuthoredDeclarationRef(before.head.binding)]),
    );
    const to = newDeclarations.get(
      JSON.stringify([...encodeAuthoredDeclarationRef(after.head.binding)]),
    );
    return from !== undefined && to !== undefined && rowPairs.get(from) === to;
  };
  const after = siblings(next.roster.rows, (parent) => authoredSiteRefKey(parent), open("next"));
  for (const [key, before] of siblings(
    previous.roster.rows,
    (parent) => rowPairs.get(authoredSiteRefKey(parent)),
    open("previous"),
  )) {
    const rows = after.get(key);
    if (rows === undefined || rows.length !== before.length || !headContinues(before[0]!, rows[0]!))
      continue;
    before.sort(order);
    rows.sort(order);
    before.forEach((row, index) => {
      const origin = oldUses.get(authoredSiteRefKey(row.ref));
      const candidate = newUses.get(authoredSiteRefKey(rows[index]!.ref));
      if (
        origin === undefined ||
        candidate === undefined ||
        pairedPrevious.has(origin.originId) ||
        claimedPrevious.has(origin.originId) ||
        claimedNext.has(candidate.originId) ||
        usedNext.has(candidate.originId)
      )
        return;
      usedNext.add(candidate.originId);
      pairs.push(Object.freeze({ previous: origin.originId, next: candidate.originId }));
    });
  }
  return { pairs, rowPairs };
}

/** Preview and saved updates consume a proof for their actual installed and proposed endpoints. */
export function verifyInterpreterStateCorrespondenceV1(
  proof: InterpreterStateCorrespondenceV1,
  previous: InterpreterSourceOriginsV1,
  next: InterpreterSourceOriginsV1,
): InterpreterStateCorrespondenceV1 {
  const retained = STATE_PROOFS.get(proof);
  if (retained?.previous !== previous || retained.next !== next) {
    throw new TypeError("interpreter state correspondence is forged or has different endpoints");
  }
  return proof;
}

/** A declaration whose state the authoring transition explicitly breaks. */
export type InterpreterDeclarationBreakV1 =
  | Readonly<{ scope: "module"; path: string; name: string }>
  | Readonly<{ scope: "component"; path: string; component: string; name: string }>;
/**
 * State-correspondence evidence for the transition between two NF records: the
 * issuer's authoring intent between the record a host runs (`previous`) and the record it receives
 * (`next`); `step` states which transition this is.
 * `NfSuccessorV1.correspondence` (`@karst/nf-core`) carries exactly this value.
 */
export interface InterpreterRecordCorrespondenceV1 {
  readonly previous: NfRecordId;
  readonly next: NfRecordId;
  readonly step: "accepted" | "candidate";
  readonly breaks: readonly InterpreterDeclarationBreakV1[];
  /** Present together or not at all. */
  readonly catalogPairs?: CatalogSourceCorrespondenceV1["catalogPairs"];
  readonly catalogResets?: CatalogSourceCorrespondenceV1["catalogResets"];
  /**
   * Rows the authoring transition's NF operations kept, by the issuer's site refs, which the
   * received units' rows carry (`AuthoredSiteOperationPairV1`). Absent when it reported none.
   */
  readonly sitePairs?: readonly AuthoredSiteOperationPairV1[];
  /**
   * Rows the authoring transition's NF operations removed or made, by the issuer's site refs
   * (`authoredSiteBatchRowsV1`): no rule pairs them. Absent when it reported none.
   */
  readonly batchRows?: AuthoredSiteBatchRowsV1;
}

/**
 * The record-keyed state correspondence over origins bound from received units. The evidence must
 * name exactly the record the host runs and the record it received; its `step` replaces the head
 * rule. The issuer sends evidence only when the host's reported basis is the authoring
 * predecessor; for any other basis it sends none and the host takes the existing coded reset.
 *
 * It is derived over a scope of modules (`scopedPairs`); every other module adds its unit's own pairs
 * (`selfPairs`). Under `KARST_REUSE_ASSERT=assert` (every Vitest lane) the full derivation runs
 * too, and a difference throws.
 */
export function deriveInterpreterStateCorrespondenceFromRecordsV1(input: {
  readonly previous: Readonly<{ recordId: NfRecordId; origins: InterpreterSourceOriginsV1 }>;
  readonly next: Readonly<{ recordId: NfRecordId; origins: InterpreterSourceOriginsV1 }>;
  readonly evidence: InterpreterRecordCorrespondenceV1;
}): InterpreterStateCorrespondenceV1 {
  const previous = retainedInterpreterSourceOriginsV1(input.previous.origins);
  const next = retainedInterpreterSourceOriginsV1(input.next.origins);
  const { evidence } = input;
  if (evidence.previous !== input.previous.recordId || evidence.next !== input.next.recordId) {
    throw new TypeError("interpreter state evidence names different NF records");
  }
  const catalog = catalogOf(evidence);
  const pairs = scopedPairs(previous, next, evidence, catalog);
  if (reuseAssertEnabled()) {
    const full = correspondenceOverOrigins(previous, next, evidence, catalog).pairs;
    if (pairsText(full) !== pairsText(pairs))
      throw new Error(
        "interpreter state correspondence over changed modules differs from the full derivation (KARST_REUSE_ASSERT)",
      );
  }
  const proof = Object.freeze({
    previousRosterId: previous.roster.rosterId,
    nextRosterId: next.roster.rosterId,
    pairs: Object.freeze(pairs),
  });
  STATE_PROOFS.set(proof, Object.freeze({ previous, next }));
  return proof;
}

const pairsText = (pairs: readonly StatePair[]): string =>
  pairs
    .map((pair) => `${pair.previous}>${pair.next}`)
    .sort()
    .join("\n");

/**
 * The pairs over the scope of a transition, plus every other module's self-pairs.
 *
 * Matching is module-local except through component heads: a head names its binding's
 * declaration, often in another module, and both its site match (`headsEqual`) and its sibling
 * pairing (`headContinues`) read that binding's declaration pair and declaration row pair. The
 * scope starts with every module whose unit differs (unequal slots), added or removed, and every
 * module the evidence names (`breaks`, catalog pairs and resets, `sitePairs`, `batchRows`); only these can hold
 * unpaired declarations, the other cross-module input. Its derivation reads, as context, the
 * declaration row of each head binding outside the scope; one that is not a module-level, non-import
 * row brings its module into the scope. A module outside the scope keeps its self-pairs when
 * every head binding it names in another module has such a row and, when that module is in the
 * scope, its binding pairs continuously with itself and its row is preserved; otherwise it joins
 * the scope and the scope is derived again.
 */
function scopedPairs(
  previous: InterpreterSourceOriginsV1,
  next: InterpreterSourceOriginsV1,
  evidence: InterpreterRecordCorrespondenceV1,
  catalog: CatalogCorrespondence | undefined,
): StatePair[] {
  const before = MODULES.get(previous)!;
  const after = MODULES.get(next)!;
  const scope = new Set<string>();
  for (const [path, slot] of before) if (after.get(path) !== slot) scope.add(path);
  for (const path of after.keys()) if (!before.has(path)) scope.add(path);
  for (const ref of evidence.breaks) scope.add(ref.path);
  for (const pair of catalog?.catalogPairs ?? [])
    scope.add(pair.previous.modulePath).add(pair.next.modulePath);
  for (const site of catalog?.catalogResets.previous ?? []) scope.add(site.modulePath);
  for (const site of catalog?.catalogResets.next ?? []) scope.add(site.modulePath);
  for (const pair of evidence.sitePairs ?? [])
    scope.add(refModulePath(pair.previous)).add(refModulePath(pair.next));
  for (const ref of evidence.batchRows?.removed ?? []) scope.add(refModulePath(ref));
  for (const ref of evidence.batchRows?.made ?? []) scope.add(refModulePath(ref));
  for (;;) {
    const context = scopeContext(before, after, scope);
    const restrict = (modules: ReadonlyMap<string, UnitOriginsSlot>, rosterId: `b3:${string}`) =>
      composeOrigins(rosterId, new Map([...modules].filter(([path]) => scope.has(path))), context);
    workCount("atlas.state-correspondence.modules", scope.size);
    const derived = correspondenceOverOrigins(
      restrict(before, previous.roster.rosterId),
      restrict(after, next.roster.rosterId),
      evidence,
      catalog,
    );
    const grown = [...before].filter(([path, slot]) => {
      if (scope.has(path)) return false;
      for (const [key, binding] of slot.foreignHeads)
        if (
          contextRow(before, key, binding) === undefined ||
          (scope.has(binding.modulePath) && !derived.continues(key))
        )
          return true;
      return false;
    });
    if (grown.length === 0) {
      const pairs = [...derived.pairs];
      for (const [path, slot] of before)
        if (!scope.has(path))
          pairs.push(...selfPairs(path, slot, before, previous.roster.rosterId, evidence));
      return pairs;
    }
    for (const [path] of grown) scope.add(path);
  }
}

/** A head binding's declaration row usable as context: module-level and not an import. */
function contextRow(
  modules: ReadonlyMap<string, UnitOriginsSlot>,
  key: string,
  binding: AuthoredDeclarationRef,
): DeclarationRow | undefined {
  const row = modules.get(binding.modulePath)?.declarations.get(key);
  return row !== undefined && row.sourceParent === null && !IMPORT_ROW_KINDS.has(row.nfKind)
    ? row
    : undefined;
}

/**
 * The declaration rows of the scope's head bindings outside it, once each. A binding whose row is
 * not usable context brings its module into `scope`; a binding no module declares has no row in
 * the full derivation either.
 */
function scopeContext(
  before: ReadonlyMap<string, UnitOriginsSlot>,
  after: ReadonlyMap<string, UnitOriginsSlot>,
  scope: Set<string>,
): AuthoredSiteRosterRow[] {
  for (;;) {
    const rows = new Set<AuthoredSiteRosterRow>();
    let grown = false;
    for (const path of scope)
      for (const slot of [before.get(path), after.get(path)])
        for (const [key, binding] of slot?.foreignHeads ?? []) {
          if (scope.has(binding.modulePath) || !before.has(binding.modulePath)) continue;
          const row = contextRow(before, key, binding);
          if (row !== undefined) rows.add(row);
          else if (before.get(binding.modulePath)!.declarations.has(key)) {
            scope.add(binding.modulePath);
            grown = true;
          }
        }
    if (!grown) return [...rows];
  }
}

/**
 * The pairs the full derivation gives a module outside the scope: its own rows matched with
 * themselves, each foreign head binding's declaration row as context. A function of the unit's
 * slot alone, since any usable context row pairs with itself, so kept per slot.
 */
const SELF_PAIRS = new WeakMap<UnitOriginsSlot, readonly StatePair[]>();
function selfPairs(
  path: string,
  slot: UnitOriginsSlot,
  modules: ReadonlyMap<string, UnitOriginsSlot>,
  rosterId: `b3:${string}`,
  evidence: InterpreterRecordCorrespondenceV1,
): readonly StatePair[] {
  let pairs = SELF_PAIRS.get(slot);
  if (pairs !== undefined) return pairs;
  const context = new Set(
    [...slot.foreignHeads].map(([key, binding]) => contextRow(modules, key, binding)!),
  );
  const origins = composeOrigins(rosterId, new Map([[path, slot]]), [...context]);
  pairs = Object.freeze(
    correspondenceOverOrigins(
      origins,
      origins,
      { previous: evidence.previous, next: evidence.previous, step: "accepted", breaks: [] },
      undefined,
    ).pairs,
  );
  SELF_PAIRS.set(slot, pairs);
  return pairs;
}

/** One binding of a declaration row. */
interface Binding {
  readonly ref: AuthoredDeclarationRef;
  readonly row: DeclarationRow;
}

type CatalogCorrespondence = Pick<CatalogSourceCorrespondenceV1, "catalogPairs" | "catalogResets">;

function catalogOf(
  evidence: Partial<CatalogCorrespondence> | undefined,
): CatalogCorrespondence | undefined {
  const hasCatalog = evidence?.catalogPairs !== undefined || evidence?.catalogResets !== undefined;
  if (
    hasCatalog &&
    (evidence?.catalogPairs === undefined || evidence.catalogResets === undefined)
  ) {
    throw new TypeError("catalog correspondence requires pairs and reset exclusions");
  }
  return !hasCatalog
    ? undefined
    : { catalogPairs: evidence!.catalogPairs!, catalogResets: evidence!.catalogResets! };
}

/**
 * Declaration ownership and site matching over two origin sets, then the state relation, and
 * whether a binding pairs continuously with itself with its declaration row preserved.
 */
function correspondenceOverOrigins(
  previous: InterpreterSourceOriginsV1,
  next: InterpreterSourceOriginsV1,
  intent: InterpreterRecordCorrespondenceV1,
  catalog: CatalogCorrespondence | undefined,
): Readonly<{
  pairs: readonly StatePair[];
  /** By binding key. */
  continues: (key: string) => boolean;
}> {
  const inventory = (roster: AuthoredSiteRowSetV1) => {
    const rows = new Map<string, Binding>();
    for (const row of roster.rows)
      if (row.kind === "declaration") {
        for (const ref of row.declarations) {
          const key = declarationKey(ref);
          if (rows.has(key)) throw new TypeError("duplicate source declaration binding");
          rows.set(key, { ref, row });
        }
      }
    return rows;
  };
  const oldBindings = inventory(previous.roster);
  const newBindings = inventory(next.roster);
  const breaks = new Set(
    intent.breaks.map((ref) =>
      declarationKey(
        ref.scope === "module"
          ? { scope: "module", modulePath: ref.path, localName: ref.name }
          : {
              scope: "component",
              modulePath: ref.path,
              componentName: ref.component,
              localName: ref.name,
            },
      ),
    ),
  );
  // A destructuring declaration is one authenticated source row. Breaking any
  // binding retires that row's full identity; mixed identities cannot grant carry. Import bindings
  // are independent: a break retires only the binding it names.
  for (const bindings of [oldBindings, newBindings])
    for (const { row } of bindings.values())
      if (
        !IMPORT_ROW_KINDS.has(row.nfKind) &&
        row.declarations.some((ref) => breaks.has(declarationKey(ref)))
      ) {
        for (const ref of row.declarations) breaks.add(declarationKey(ref));
      }
  const declarations: DeclarationCorrespondence[] = [];
  const pairedOld = new Set<string>();
  const pairedNew = new Set<string>();
  const pair = (
    oldKey: string,
    before: Binding,
    newKey: string,
    after: Binding,
    identity: DeclarationCorrespondence["identity"],
    evidence: DeclarationCorrespondence["evidence"],
  ): void => {
    declarations.push(Object.freeze({ previous: before.ref, next: after.ref, identity, evidence }));
    pairedOld.add(oldKey);
    pairedNew.add(newKey);
  };
  // An import binding's identity (`ImportIdentities`), null when it has none; undefined for a
  // local binding.
  const oldImports = MODULES.get(previous)!;
  const newImports = MODULES.get(next)!;
  const importId = (
    modules: ReadonlyMap<string, UnitOriginsSlot>,
    binding: Binding,
  ): string | null | undefined =>
    IMPORT_ROW_KINDS.has(binding.row.nfKind)
      ? (modules
          .get(binding.ref.modulePath)
          ?.imports.get(`${binding.ref.modulePath}\0${binding.ref.localName}`) ?? null)
      : undefined;
  const rowKeys = (row: DeclarationRow): string =>
    row.declarations.map(declarationKey).sort().join("\0");
  for (const [key, before] of oldBindings) {
    const after = newBindings.get(key);
    if (after === undefined) continue;
    const id = importId(oldImports, before);
    const nextId = importId(newImports, after);
    if (id !== undefined || nextId !== undefined) {
      // An import binding pairs only with the same import, by package and imported name, as the
      // accepted relation pairs it: a re-pointed binding, or one replaced by a local declaration,
      // is another head and stays unpaired.
      if (id === null || id !== nextId) continue;
      const broken = breaks.has(key);
      pair(
        key,
        before,
        key,
        after,
        broken ? "break" : "equal",
        broken ? "explicit-break" : "exact-content",
      );
      continue;
    }
    // A local source row pairs all of its binders with one successor row or none (roster
    // rows): a grown, shrunk, renamed, split or merged destructuring is a remove plus an add.
    // A withdrawn binding stays marked so no candidate re-pairs it.
    if (rowKeys(before.row) !== rowKeys(after.row)) {
      pairedOld.add(key);
      pairedNew.add(key);
      continue;
    }
    const explicitBreak = breaks.has(key) || before.row.nfKind !== after.row.nfKind;
    const equal = before.row.contentId === after.row.contentId;
    pair(
      key,
      before,
      key,
      after,
      explicitBreak ? "break" : "equal",
      explicitBreak ? "explicit-break" : equal ? "exact-content" : "name-contract",
    );
  }
  // The other import bindings move only within their module, among bindings of one identity: a
  // renamed alias pairs structurally when it is the only one on both sides; otherwise each edge
  // is a candidate.
  const openImports = (
    bindings: ReadonlyMap<string, Binding>,
    imports: ReadonlyMap<string, UnitOriginsSlot>,
    paired: ReadonlySet<string>,
  ) => {
    const groups = new Map<string, [string, Binding][]>();
    for (const [key, binding] of bindings) {
      const id = importId(imports, binding);
      if (id === undefined || id === null || paired.has(key) || breaks.has(key)) continue;
      const group = JSON.stringify([binding.ref.modulePath, id]);
      groups.set(group, [...(groups.get(group) ?? []), [key, binding]]);
    }
    return groups;
  };
  const movedTo = openImports(newBindings, newImports, pairedNew);
  const declarationCandidates: AuthoredSiteCorrespondenceInput["declarationCandidates"][number][] =
    [];
  for (const [group, before] of openImports(oldBindings, oldImports, pairedOld)) {
    const after = movedTo.get(group) ?? [];
    if (before.length === 1 && after.length === 1) {
      pair(before[0]![0], before[0]![1], after[0]![0], after[0]![1], "equal", "structural");
      continue;
    }
    for (const [, from] of before)
      for (const [, to] of after) declarationCandidates.push({ previous: from.ref, next: to.ref });
  }
  for (const [oldKey, before] of oldBindings) {
    if (pairedOld.has(oldKey) || importId(oldImports, before) !== undefined) continue;
    for (const [newKey, after] of newBindings) {
      if (
        !pairedNew.has(newKey) &&
        importId(newImports, after) === undefined &&
        before.row.nfKind === after.row.nfKind &&
        before.row.contentId === after.row.contentId
      )
        declarationCandidates.push({ previous: before.ref, next: after.ref });
    }
  }
  const sites = deriveRecordAuthoredSiteCorrespondenceV1({
    previousRoster: previous.roster,
    nextRoster: next.roster,
    declarations,
    declarationCandidates,
    ...(intent.sitePairs === undefined ? {} : { operationPairs: intent.sitePairs }),
    ...(intent.batchRows === undefined ? {} : { batchRows: intent.batchRows }),
    transition: { previous: intent.previous, next: intent.next, step: intent.step },
  });
  const brokenRows = (roster: AuthoredSiteRowSetV1) =>
    roster.rows
      .filter(
        (row) =>
          row.kind === "declaration" &&
          row.declarations.some((ref) => breaks.has(declarationKey(ref))),
      )
      .map((row) => row.ref);
  const { pairs, rowPairs } = stateRelation({
    previous,
    next,
    sites,
    ...(catalog === undefined
      ? {}
      : {
          catalog,
          catalogVeto: {
            previous: brokenRows(previous.roster),
            next: brokenRows(next.roster),
          },
        }),
  });
  const byPrevious = new Map(declarations.map((row) => [declarationKey(row.previous), row]));
  const continues = (key: string): boolean => {
    const pair = byPrevious.get(key);
    const to = newBindings.get(key)?.row;
    return (
      pair !== undefined &&
      to !== undefined &&
      siteContinuousDeclarationCorrespondence(pair) &&
      declarationKey(pair.next) === key &&
      rowPairs.get(authoredSiteRefKey(oldBindings.get(key)!.row.ref)) === authoredSiteRefKey(to.ref)
    );
  };
  return { pairs, continues };
}
