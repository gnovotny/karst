/**
 * Accepted-source facts.
 *
 * The project service supplies the authenticated Gate-S roster and the NF it was derived from.
 * This module joins that roster to the NF and the text normalization issued with it, and projects
 * bounded facts: modules, components, routes, roster rows and comments. Facts are read from the NF;
 * the text is sliced only at roster rows and NF spans. It does not derive identity,
 * correspondence, or mutation authority.
 */
import { sourceContentHashSync } from "@karst/nf-transform/project-correspondence";
import { routeFullPathV1 } from "@karst/nf-transform/nf-operations/route-paths";
import type {
  NativeCallV1,
  NativeRouteAnchorV1,
  NativeRouteV1,
  NormFile,
  NormProject,
  SourceCommentTableV1,
} from "@karst/nf-transform";
import { nativeFileRouteConfigObjectV1 } from "@karst/nf-transform/native-route-projection";
import { nativeFactsViewV1, nfOccurrenceV1 } from "@karst/nf-transform/native-facts";
import {
  authenticatedAuthoredSourceTextOf,
  sourceCommentFingerprintV1,
} from "@karst/nf-transform/nf-model";
import {
  importTargetOf,
  isCanonicalProjectModulePath,
  moduleStatements,
  nodeAtPath,
  type ImportTargetV1,
  type NormNode,
  type NormNodeOf,
} from "@karst/nf-core";
import {
  ArrayLit,
  Arrow,
  Attr,
  ComponentDecl,
  Element,
  Fragment,
  FuncDecl,
  FunctionExpr,
  Ident,
  InlineServerFunction,
  ImportDecl,
  JsxText,
  MethodProp,
  NamespaceImportDecl,
  ObjectLit,
  ParamList,
  Prop,
  SideEffectImport,
  StrLit,
  TypeAnn,
  VarDecl,
} from "@karst/nf-core/nodes";
import {
  compareAuthoredSiteAddresses,
  encodeAuthoredSiteRoster,
  validateSourceAuthoredSiteRosterV1,
  type SourceAuthoredSiteRosterV1,
  type AuthoredDeclarationRef,
  type AuthoredSiteAddress,
  type AuthoredSiteRef,
  type AuthoredSiteRosterRow,
  type NativeFileRoutePagesV1,
} from "@karst/atlas";

const UTF8 = new TextEncoder();
const MAX_PATH_BYTES = 512;
const MAX_ADDRESS_TEXT_BYTES = 512;
const ROUTER = "@solidjs/router";

/**
 * One value import of a module, from its NF import statements: `target` is what the statement
 * names (a project module, a package, or an unresolved project path); a namespace import imports
 * `*`, a bare `import "./m"` binds `*` to `*`. Type-only imports and re-exports are not imports.
 */
export interface SourceImportFactV1 {
  readonly source: string;
  readonly target: ImportTargetV1;
  readonly imported: string;
  readonly local: string;
}

export interface SourceCoverageV1 {
  readonly path: string;
  readonly contentHash: `b3:${string}`;
  readonly startByte: number;
  readonly endByte: number;
}

export interface SourceCommentFactV1 {
  readonly text: string;
  readonly style: "line" | "block";
  readonly placement: SourceCommentTableV1["rows"][number]["placement"];
  readonly association: "direct" | "scoped";
  /** Nearest public roster address, when one contains the NF occurrence. */
  readonly owner: AuthoredSiteAddress | null;
  readonly ownerOccurrencePath: string;
  readonly ownerKind: string;
  /** The owner element's attribute that the comment belongs to. */
  readonly attribute?: Readonly<{
    name: string;
    side: NonNullable<SourceCommentTableV1["rows"][number]["jsxAttributeSide"]>;
  }>;
  readonly coverage: SourceCoverageV1;
}

export interface SourceStructuralFactV1 {
  readonly address: AuthoredSiteAddress;
  readonly row: SourceStructuralRowV1;
  readonly source: string;
  readonly coverage: SourceCoverageV1;
}

/**
 * A served roster row. It omits the row's own `ref`: the fact's `address` is
 * the one copy of it, so the model has a single address to copy whole.
 */
type SourceRowBaseV1<T extends AuthoredSiteRosterRow> = Omit<T, "ref" | "sourceParent"> & {
  readonly sourceParent: AuthoredSiteAddress | null;
};

export type SourceStructuralRowV1 =
  | SourceRowBaseV1<Extract<AuthoredSiteRosterRow, { readonly kind: "declaration" }>>
  | SourceRowBaseV1<Extract<AuthoredSiteRosterRow, { readonly kind: "statement" }>>
  | SourceRowBaseV1<Extract<AuthoredSiteRosterRow, { readonly kind: "block" }>>
  | (Omit<
      Extract<AuthoredSiteRosterRow, { readonly kind: "element" }>,
      "ref" | "sourceParent" | "syntacticParent" | "attributes"
    > & {
      readonly sourceParent: AuthoredSiteAddress | null;
      readonly syntacticParent: AuthoredSiteAddress | null;
    });

/** A module's roster-free facts: its NF, the text normalization issued with it, and its imports. */
export interface SourceModuleTextV1 {
  readonly path: string;
  readonly file: NormFile;
  readonly source: string;
  readonly contentHash: `b3:${string}`;
  readonly imports: readonly SourceImportFactV1[];
}

export interface SourceModuleFactV1 extends SourceModuleTextV1 {
  readonly coverage: SourceCoverageV1;
  readonly declarations: readonly SourceStructuralFactV1[];
  readonly statements: readonly SourceStructuralFactV1[];
  readonly jsx: readonly SourceStructuralFactV1[];
  readonly comments: readonly SourceCommentFactV1[];
}

export interface SourceComponentFactV1 {
  readonly path: string;
  readonly name: string;
  readonly declaration: SourceStructuralFactV1;
  readonly source: string;
  readonly coverage: SourceCoverageV1;
  readonly imports: readonly SourceImportFactV1[];
  readonly declarations: readonly SourceStructuralFactV1[];
  readonly statements: readonly SourceStructuralFactV1[];
  readonly jsx: readonly SourceStructuralFactV1[];
  readonly comments: readonly SourceCommentFactV1[];
}

export interface SourceRouteRefV1 {
  readonly kind: "route";
  readonly path: string;
  readonly fullPath: string;
  readonly occurrence: readonly number[];
  readonly sourceHash: `b3:${string}`;
}

export interface SourceRouteFactV1 {
  readonly address: SourceRouteRefV1;
  readonly routePath: string;
  /** The `component` identifier as written, in the module of `coverage`; null when it is not an identifier. */
  readonly componentName: string | null;
  readonly source: string;
  /** The route object's own source; another module than `address.path` when the table names it by an import. */
  readonly coverage: SourceCoverageV1;
  /** The route object's NF occurrence in `coverage.path`: a file page's default export, or its module (`[]`). */
  readonly at: NativeRouteAnchorV1;
  /** The row declares `matchFilters`: Router may refuse a URL its path matches. */
  readonly matchFilters?: true;
  /**
   * The row this route nests under: a file page's layout, or the declared
   * table row whose `children` hold it. Absent at the top level.
   */
  readonly parent?: SourceRouteRefV1;
}

/**
 * Router table source the facts cannot read as route rows. `route`: an array entry that is not a
 * route object reached through literals and `const` bindings (a spread, a call, a computed value,
 * an object with a spread). `path`: a route whose `path` is not one string literal, such as a path
 * alias array. `children`: a `children` value that is not such an array, such as lazy
 * `() => import("./routes")`. `table`: a module's second or later `createRouter` table, or one
 * built inside a function. Routes under a gap are absent from `routes`.
 */
export interface SourceRouteGapV1 {
  readonly reason: "route" | "path" | "children" | "table";
  /** The module of the `createRouter` table. */
  readonly table: string;
  /** The row whose children hold the gap; null at the table's top level. */
  readonly parent: SourceRouteRefV1 | null;
}

/** A module's path and accepted source hash. */
export interface SourceModuleIdentityV1 {
  readonly path: string;
  readonly sourceHash: `b3:${string}`;
}

/** A module-scope component, named by its module and binding. */
export interface SourceComponentRefV1 {
  readonly kind: "component";
  readonly path: string;
  readonly name: string;
}

/** A named declaration binding, at module scope or inside a module-scope component. */
export type SourceDeclarationRefV1 =
  | {
      readonly kind: "declaration";
      readonly scope: "module";
      readonly path: string;
      readonly name: string;
    }
  | {
      readonly kind: "declaration";
      readonly scope: "component";
      readonly path: string;
      readonly component: string;
      readonly name: string;
    };

/** The named reference of one roster declaration binding. */
export function sourceDeclarationRefV1(value: AuthoredDeclarationRef): SourceDeclarationRefV1 {
  return value.scope === "module"
    ? Object.freeze({
        kind: "declaration",
        scope: "module",
        path: value.modulePath,
        name: value.localName,
      })
    : Object.freeze({
        kind: "declaration",
        scope: "component",
        path: value.modulePath,
        component: value.componentName,
        name: value.localName,
      });
}

/** Source-owner-neutral facts. The caller authenticates the roster's real target basis. */
export interface SourceFactsV1 {
  readonly revision: 1;
  readonly roster: SourceAuthoredSiteRosterV1;
  readonly modules: readonly SourceModuleFactV1[];
  readonly components: readonly SourceComponentFactV1[];
  readonly routes: readonly SourceRouteFactV1[];
  /** Router table source not read as `routes`; empty when the table was read whole. */
  readonly routeGaps: readonly SourceRouteGapV1[];
  readonly rows: readonly SourceStructuralFactV1[];
  readonly comments: readonly SourceCommentFactV1[];
}

/** The roster row's NF occurrence: child indices from its module root. */
export function sourceRowOccurrenceV1(
  row: Pick<SourceStructuralRowV1, "occurrencePath">,
): readonly number[] {
  return row.occurrencePath.map((part) => part.index);
}

function occurrencePath(row: Pick<AuthoredSiteRosterRow, "occurrencePath">): string {
  return `root${row.occurrencePath.map((part) => `.${part.index}`).join("")}`;
}

type ModuleText = Pick<SourceModuleTextV1, "path" | "source" | "contentHash">;

function commentsOf(
  tables: readonly SourceCommentTableV1[] | undefined,
  roster: SourceAuthoredSiteRosterV1,
  modules: ReadonlyMap<string, ModuleText>,
): readonly SourceCommentFactV1[] {
  if (tables === undefined) return Object.freeze([]);
  const seen = new Set<string>();
  const facts: SourceCommentFactV1[] = [];
  const addressed = new Map<string, AuthoredSiteRosterRow>();
  for (const row of roster.rows) {
    addressed.set(`${refModulePath(row.ref)}\0${occurrencePath(row)}`, row);
  }
  for (const table of tables) {
    if (seen.has(table.path))
      throw new TypeError(`duplicate source comment table ${JSON.stringify(table.path)}`);
    seen.add(table.path);
    const module = modules.get(table.path);
    const source = module?.source;
    if (
      module === undefined ||
      source === undefined ||
      table.sourceFingerprint !== sourceCommentFingerprintV1(source)
    )
      throw new TypeError(
        `source comment table ${JSON.stringify(table.path)} does not match accepted source`,
      );
    let previousEnd = 0;
    const notes = new Map<number, SourceCommentTableV1["rows"][number][]>();
    for (const row of table.rows) {
      if (
        !Number.isSafeInteger(row.start) ||
        !Number.isSafeInteger(row.end) ||
        row.start < previousEnd ||
        row.end <= row.start ||
        row.end > source.length ||
        source.slice(row.start, row.end) !== row.text ||
        !Number.isSafeInteger(row.noteStart) ||
        row.noteStart > row.start
      )
        throw new TypeError(
          `source comment row ${JSON.stringify(table.path)} does not match accepted source`,
        );
      previousEnd = row.end;
      const note = notes.get(row.noteStart) ?? [];
      note.push(row);
      notes.set(row.noteStart, note);
    }
    for (const note of notes.values()) {
      const row = note[0]!;
      const end = note.at(-1)!.end;
      if (
        row.noteStart !== row.start ||
        note.some(
          (part) =>
            part.style !== row.style ||
            part.association !== row.association ||
            part.placement !== row.placement ||
            part.ownerOccurrencePath !== row.ownerOccurrencePath ||
            part.ownerContentId !== row.ownerContentId ||
            part.jsxAttribute !== row.jsxAttribute ||
            part.jsxAttributeSide !== row.jsxAttributeSide,
        )
      )
        throw new TypeError(
          `source comment note ${JSON.stringify(table.path)} has inconsistent attachment`,
        );
      let ownerPath = row.ownerOccurrencePath;
      let owner: AuthoredSiteRosterRow | undefined;
      while (owner === undefined) {
        owner = addressed.get(`${table.path}\0${ownerPath}`);
        if (ownerPath === "root") break;
        ownerPath = ownerPath.slice(0, ownerPath.lastIndexOf("."));
      }
      const noteText = source.slice(row.start, end);
      facts.push(
        Object.freeze({
          text: noteText,
          style: row.style,
          placement: row.placement,
          association: row.association,
          owner: owner === undefined ? null : addressOf(roster, owner),
          ownerOccurrencePath: row.ownerOccurrencePath,
          ownerKind: row.ownerKind,
          ...(row.jsxAttribute === undefined || row.jsxAttributeSide === undefined
            ? {}
            : {
                attribute: Object.freeze({ name: row.jsxAttribute, side: row.jsxAttributeSide }),
              }),
          coverage: coverageOf(module, row.start, end),
        }),
      );
    }
  }
  return Object.freeze(
    facts.sort(
      (left, right) =>
        compareText(left.coverage.path, right.coverage.path) ||
        left.coverage.startByte - right.coverage.startByte,
    ),
  );
}

function boundedAddressText(value: string, at: string, maxBytes = MAX_ADDRESS_TEXT_BYTES): void {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff))
        throw new TypeError(`${at} contains an unpaired surrogate`);
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new TypeError(`${at} contains an unpaired surrogate`);
    }
  }
  if (UTF8.encode(value).byteLength > maxBytes)
    throw new TypeError(`${at} exceeds its UTF-8 bound`);
}

function boundedDeclaration(value: AuthoredDeclarationRef, at: string): void {
  boundedAddressText(value.modulePath, `${at}.modulePath`, MAX_PATH_BYTES);
  boundedAddressText(value.localName, `${at}.localName`);
  if (value.scope === "component") boundedAddressText(value.componentName, `${at}.componentName`);
}

function boundedRef(value: AuthoredSiteRef, at: string): void {
  boundedAddressText(value.siteId, `${at}.siteId`);
  if (value.container.kind === "module") {
    boundedAddressText(value.container.modulePath, `${at}.container.modulePath`, MAX_PATH_BYTES);
  } else {
    boundedDeclaration(value.container.declaration, `${at}.container.declaration`);
  }
}

function boundedRow(value: AuthoredSiteRosterRow, at: string): void {
  boundedRef(value.ref, `${at}.ref`);
  if (value.sourceParent !== null) boundedRef(value.sourceParent, `${at}.sourceParent`);
  if (value.kind === "declaration") {
    value.declarations.forEach((item, index) =>
      boundedDeclaration(item, `${at}.declarations[${index}]`),
    );
  } else if (value.kind === "element") {
    if (value.syntacticParent !== null) boundedRef(value.syntacticParent, `${at}.syntacticParent`);
    if (value.head.kind === "component")
      boundedDeclaration(value.head.binding, `${at}.head.binding`);
  }
}

function addressOf(
  roster: SourceAuthoredSiteRosterV1,
  row: AuthoredSiteRosterRow,
): AuthoredSiteAddress {
  // `roster` has already been canonicalized. Re-own the outer address so a
  // caller never gets an address whose roster id came from a different source.
  return Object.freeze({ rosterId: roster.rosterId, ref: row.ref });
}

function compareText(left: string, right: string): number {
  const leftBytes = UTF8.encode(left);
  const rightBytes = UTF8.encode(right);
  const length = Math.min(leftBytes.byteLength, rightBytes.byteLength);
  for (let index = 0; index < length; index += 1) {
    const difference = leftBytes[index]! - rightBytes[index]!;
    if (difference !== 0) return difference;
  }
  return leftBytes.byteLength - rightBytes.byteLength;
}

function sourceSlice(text: string, row: AuthoredSiteRosterRow): string {
  const { start, end } = row.span;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    end > text.length
  ) {
    throw new TypeError("authored roster span is outside accepted source");
  }
  return text.slice(start, end);
}

function coverageOf(module: ModuleText, start: number, end: number): SourceCoverageV1 {
  return Object.freeze({
    path: module.path,
    contentHash: module.contentHash,
    startByte: UTF8.encode(module.source.slice(0, start)).byteLength,
    endByte: UTF8.encode(module.source.slice(0, end)).byteLength,
  });
}

/** Import facts per module NF object: an unchanged module is never read again. */
const IMPORTS = new WeakMap<NormNode, readonly SourceImportFactV1[]>();

/** The value imports of a module, from its NF import statements (`SourceImportFactV1`). */
export function sourceImportsV1(
  file: Pick<NormFile, "path" | "nf">,
): readonly SourceImportFactV1[] {
  const known = IMPORTS.get(file.nf);
  if (known !== undefined) return known;
  const rows: SourceImportFactV1[] = [];
  const add = (target: ImportTargetV1, imported: string, local: string) =>
    rows.push(Object.freeze({ source: file.path, target: Object.freeze(target), imported, local }));
  for (const statement of moduleStatements(file.nf)) {
    const target = statement.exported === true ? undefined : importTargetOf(statement);
    if (target === undefined) continue;
    if (SideEffectImport.is(statement)) add(target, "*", "*");
    else if (NamespaceImportDecl.is(statement)) {
      if (NamespaceImportDecl.mode(statement) === "value")
        add(target, "*", NamespaceImportDecl.local(statement));
    } else if (ImportDecl.is(statement) && !ImportDecl.typeOnly(statement)) {
      for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1)
        if (ImportDecl.bindingMode(statement, at) === "value")
          add(
            target,
            ImportDecl.bindingImported(statement, at),
            ImportDecl.bindingLocal(statement, at),
          );
    }
  }
  const frozen = Object.freeze(rows);
  IMPORTS.set(file.nf, frozen);
  return frozen;
}

/** The module of a roster ref. */
function refModulePath(ref: AuthoredSiteRef): string {
  return ref.container.kind === "module"
    ? ref.container.modulePath
    : ref.container.declaration.modulePath;
}

/**
 * The fact of roster row `row` with its text: the address and projected row both
 * `createSourceFactsV1` and `receiveSourceFactsV1` serve.
 */
function rowFactOf(
  rosterId: SourceAuthoredSiteRosterV1["rosterId"],
  row: AuthoredSiteRosterRow,
  source: string,
  coverage: SourceCoverageV1,
): SourceStructuralFactV1 {
  const sourceParent =
    row.sourceParent === null ? null : Object.freeze({ rosterId, ref: row.sourceParent });
  // Field by field, not by rest spread: the receiver binds every row on serving's main thread.
  const { ref, occurrencePath, contentId, span } = row;
  // In the roster row's own field order, as the rest spread this replaced gave.
  const projectedRow: SourceStructuralRowV1 = Object.freeze(
    row.kind === "declaration"
      ? {
          kind: row.kind,
          sourceParent,
          occurrencePath,
          contentId,
          span,
          nfKind: row.nfKind,
          declarations: row.declarations,
        }
      : row.kind === "statement"
        ? { kind: row.kind, sourceParent, occurrencePath, contentId, span, nfKind: row.nfKind }
        : row.kind === "block"
          ? { kind: row.kind, sourceParent, occurrencePath, contentId, span }
          : {
              kind: row.kind,
              sourceParent,
              occurrencePath,
              contentId,
              span,
              head: row.head,
              syntacticParent:
                row.syntacticParent === null
                  ? null
                  : Object.freeze({ rosterId, ref: row.syntacticParent }),
              // No `attributes`: their identity is the matcher's, and the fact's `source` shows them.
              childPath: row.childPath,
            },
  );
  return Object.freeze({
    address: Object.freeze({ rosterId, ref }),
    row: projectedRow,
    source,
    coverage,
  });
}

function rowFact(
  roster: SourceAuthoredSiteRosterV1,
  modules: ReadonlyMap<string, ModuleText>,
  row: AuthoredSiteRosterRow,
): SourceStructuralFactV1 {
  const path = refModulePath(row.ref);
  const module = modules.get(path);
  if (module === undefined)
    throw new TypeError(`roster row names missing source ${JSON.stringify(path)}`);
  return rowFactOf(
    roster.rosterId,
    row,
    sourceSlice(module.source, row),
    coverageOf(module, row.span.start, row.span.end),
  );
}

/**
 * Source facts as they cross from authoring to serving (`crossSourceFactsV1`). `roster` is atlas's
 * roster carrier; `rows[i]` is the text of `roster.rows[i]`'s fact, since facts and roster rows both
 * sort by canonical ref bytes. Every row fact a list names crosses as its position in `rows`, a
 * module or component comment as its position in `comments`, a comment owner as its row's position.
 * Everything else crosses as it is.
 */
export interface CrossedSourceFactsV1<F = NormFile> {
  readonly crossed: "source-facts";
  readonly roster: Uint8Array;
  readonly rows: readonly Pick<SourceStructuralFactV1, "source" | "coverage">[];
  readonly modules: readonly CrossedSourceModuleFactV1<F>[];
  readonly components: readonly CrossedSourceComponentFactV1[];
  readonly routes: readonly SourceRouteFactV1[];
  readonly routeGaps: readonly SourceRouteGapV1[];
  readonly comments: readonly CrossedSourceCommentFactV1[];
}

interface CrossedListsV1 {
  readonly declarations: readonly number[];
  readonly statements: readonly number[];
  readonly jsx: readonly number[];
  readonly comments: readonly number[];
}

export interface CrossedSourceModuleFactV1<F = NormFile>
  extends Omit<SourceModuleFactV1, "file" | keyof CrossedListsV1>, CrossedListsV1 {
  readonly file: F;
}

export interface CrossedSourceComponentFactV1
  extends Omit<SourceComponentFactV1, "declaration" | keyof CrossedListsV1>, CrossedListsV1 {
  readonly declaration: number;
}

export interface CrossedSourceCommentFactV1 extends Omit<SourceCommentFactV1, "owner"> {
  readonly owner: number | null;
}

/**
 * `facts` as they cross the boundary. Positions come from object identity: a fact must be the fact
 * of the roster row at its position, and every listed fact, comment and owner must be one of
 * `facts`' own. Anything else is a host fault and throws.
 */
export function crossSourceFactsV1(facts: SourceFactsV1): CrossedSourceFactsV1 {
  const { roster } = facts;
  if (facts.rows.length !== roster.rows.length)
    throw new TypeError(
      `source facts hold ${facts.rows.length} rows, their roster ${roster.rows.length}`,
    );
  const rowAt = new Map<AuthoredSiteRef, number>();
  const rows = facts.rows.map((fact, index) => {
    const { ref } = roster.rows[index]!;
    if (fact.address.ref !== ref)
      throw new TypeError(`source fact ${index} is not the fact of roster row ${index}`);
    rowAt.set(ref, index);
    return { source: fact.source, coverage: fact.coverage };
  });
  const rowOf = (fact: SourceStructuralFactV1): number => {
    const index = rowAt.get(fact.address.ref);
    if (index === undefined || facts.rows[index] !== fact)
      throw new TypeError("a listed source fact is not one of the facts' rows");
    return index;
  };
  const commentAt = new Map<SourceCommentFactV1, number>();
  const comments = facts.comments.map((comment, index): CrossedSourceCommentFactV1 => {
    commentAt.set(comment, index);
    const owner = comment.owner === null ? null : rowAt.get(comment.owner.ref);
    if (owner === undefined)
      throw new TypeError(`source comment ${index} owner is not a roster row`);
    return { ...comment, owner };
  });
  const commentOf = (comment: SourceCommentFactV1): number => {
    const index = commentAt.get(comment);
    if (index === undefined)
      throw new TypeError("a listed source comment is not one of the facts'");
    return index;
  };
  const lists = (from: Pick<SourceModuleFactV1, keyof CrossedListsV1>): CrossedListsV1 => ({
    declarations: from.declarations.map(rowOf),
    statements: from.statements.map(rowOf),
    jsx: from.jsx.map(rowOf),
    comments: from.comments.map(commentOf),
  });
  return {
    crossed: "source-facts",
    roster: encodeAuthoredSiteRoster(roster),
    rows,
    modules: facts.modules.map((module) => ({ ...module, ...lists(module) })),
    components: facts.components.map((component) => ({
      ...component,
      declaration: rowOf(component.declaration),
      ...lists(component),
    })),
    routes: facts.routes,
    routeGaps: facts.routeGaps,
    comments,
  };
}

/**
 * The source facts `crossed` stands for, bound to `roster`, the roster its carrier decodes to: fact
 * `i` is `roster.rows[i]`'s, built by the same projection as `createSourceFactsV1`'s, and every
 * list holds those fact objects. Refuses (throws) a row count other than the roster's, a position
 * that names no row or comment, a listed row of another kind or module, and a comment owner in
 * another module. Row facts, comments, their addresses, coverage and lists are frozen; values that
 * cross as they are (module and component imports and coverage, routes, comment attributes) are
 * the receiver's structured clone, not frozen.
 */
export function receiveSourceFactsV1(
  crossed: CrossedSourceFactsV1,
  roster: SourceAuthoredSiteRosterV1,
): SourceFactsV1 {
  const { rosterId } = roster;
  if (crossed.rows.length !== roster.rows.length)
    throw new TypeError(
      `crossed source facts hold ${crossed.rows.length} rows, their roster ${roster.rows.length}`,
    );
  const rows = Object.freeze(
    crossed.rows.map(({ source, coverage }, index) =>
      rowFactOf(rosterId, roster.rows[index]!, source, Object.freeze(coverage)),
    ),
  );
  const rowOf = (
    index: number,
    kind: AuthoredSiteRosterRow["kind"],
    path: string,
  ): SourceStructuralFactV1 => {
    const fact = Number.isInteger(index) ? rows[index] : undefined;
    if (fact === undefined) throw new TypeError(`crossed source fact ${index} names no row`);
    if (fact.row.kind !== kind || refModulePath(fact.address.ref) !== path)
      throw new TypeError(
        `crossed source fact ${index} is not one of ${JSON.stringify(path)}'s ${kind} rows`,
      );
    return fact;
  };
  const comments = Object.freeze(
    crossed.comments.map((comment, index): SourceCommentFactV1 => {
      const owner =
        comment.owner === null
          ? null
          : (Number.isInteger(comment.owner) ? rows[comment.owner] : undefined)?.address;
      if (
        owner === undefined ||
        (owner !== null && refModulePath(owner.ref) !== comment.coverage.path)
      )
        throw new TypeError(`crossed source comment ${index} owner names no row of its module`);
      return Object.freeze({ ...comment, owner, coverage: Object.freeze(comment.coverage) });
    }),
  );
  const commentOf = (index: number, path: string): SourceCommentFactV1 => {
    const comment = Number.isInteger(index) ? comments[index] : undefined;
    if (comment === undefined || comment.coverage.path !== path)
      throw new TypeError(
        `crossed source comment ${index} is not a comment of ${JSON.stringify(path)}`,
      );
    return comment;
  };
  const lists = (from: CrossedListsV1, path: string) => ({
    declarations: Object.freeze(from.declarations.map((at) => rowOf(at, "declaration", path))),
    statements: Object.freeze(from.statements.map((at) => rowOf(at, "statement", path))),
    jsx: Object.freeze(from.jsx.map((at) => rowOf(at, "element", path))),
    comments: Object.freeze(from.comments.map((at) => commentOf(at, path))),
  });
  return Object.freeze({
    revision: 1,
    roster,
    modules: Object.freeze(
      crossed.modules.map((module) => Object.freeze({ ...module, ...lists(module, module.path) })),
    ),
    components: Object.freeze(
      crossed.components.map((component) =>
        Object.freeze({
          ...component,
          declaration: rowOf(component.declaration, "declaration", component.path),
          ...lists(component, component.path),
        }),
      ),
    ),
    routes: crossed.routes,
    routeGaps: crossed.routeGaps,
    rows,
    comments,
  });
}

/** `items` by key, in order; an item whose key is undefined is left out. */
function groupBy<T>(
  items: readonly T[],
  keyOf: (item: T) => string | undefined,
): ReadonlyMap<string, readonly T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === undefined) continue;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
  return groups;
}

const siteKey = (address: AuthoredSiteAddress): string => JSON.stringify(address.ref);
const parentKey = (fact: SourceStructuralFactV1): string | undefined =>
  fact.row.sourceParent === null ? undefined : siteKey(fact.row.sourceParent);

/** The rows below `root`, given every row by its source parent's key (`parentKey`). */
function descendantRows(
  byParent: ReadonlyMap<string, readonly SourceStructuralFactV1[]>,
  root: AuthoredSiteAddress,
): readonly SourceStructuralFactV1[] {
  const output: SourceStructuralFactV1[] = [];
  const visit = (parent: AuthoredSiteAddress): void => {
    for (const fact of byParent.get(siteKey(parent)) ?? []) {
      output.push(fact);
      visit(fact.address);
    }
  };
  visit(root);
  return Object.freeze(
    output.sort((left, right) => compareAuthoredSiteAddresses(left.address, right.address)),
  );
}

const sameOccurrence = (left: readonly number[], right: readonly number[]): boolean =>
  left.length === right.length && left.every((step, index) => step === right[index]);
const anchorKey = (at: NativeRouteAnchorV1): string => `${at.path}\0${at.occurrence.join(".")}`;

const sameAnchor = (left: NativeRouteAnchorV1 | null, right: NativeRouteAnchorV1 | null) =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.path === right.path &&
    sameOccurrence(left.occurrence, right.occurrence));
/** Whether two route facts agree on every field a declared table's read takes from them. */
const sameRouteFact = (left: NativeRouteV1, right: NativeRouteV1): boolean =>
  sameAnchor(left.at, right.at) &&
  sameAnchor(left.parent, right.parent) &&
  sameOccurrence(left.call, right.call) &&
  (left.kind === "unresolved"
    ? right.kind === "unresolved" && left.reason === right.reason
    : right.kind === "route" &&
      left.routePath === right.routePath &&
      left.spread === right.spread &&
      left.matchFilters === right.matchFilters &&
      left.childRoutes.length === right.childRoutes.length &&
      left.childRoutes.every((anchor, index) => sameAnchor(anchor, right.childRoutes[index]!)));

/**
 * A module's declared-table reads, by its NF: one without positions and one with them, since a
 * save may read both (KST_LINK_PATH_UNROUTED and source facts). A later view reuses one while the caller's hash
 * matches, the module's tables are the same calls, its route facts agree on what the read took
 * from them, and the modules holding its route objects keep their NF: a component's module
 * changing re-derives the facts but not the table.
 */
interface KeptTableV1 {
  /** Whether the module imports the Router package. */
  readonly router: boolean;
  readonly reads: [KeptReadV1?, KeptReadV1?];
}
interface KeptReadV1 {
  readonly path: string;
  readonly contentHash: string;
  calls: readonly NativeCallV1[];
  facts: readonly NativeRouteV1[];
  /** The module's `createRouter` calls; `top` for one at module level. */
  readonly tables: readonly { readonly occurrence: readonly number[]; readonly top: boolean }[];
  /** The NF of each module the read took a route object or `children` value from. */
  readonly modules: readonly (readonly [string, NormNode | undefined])[];
  readonly routes: readonly SourceRouteFactV1[];
  readonly gaps: readonly SourceRouteGapV1[];
}
const KEPT_TABLES = new WeakMap<NormNode, KeptTableV1>();

/**
 * The route rows of `modules`' Router, read from the route facts of their NF (the route projection
 * the router compiles, `nativeRouteFactsV1`). Under file pages (`filePages`) the rows are the page
 * structure's pages and layouts, each addressed by its page file and full path with occurrence
 * `[0]`, the file's one route, its object the file's default-exported component (the module
 * without one), `matchFilters` read from its `route` configuration. Otherwise they are the rows of
 * each module-level `createRouter({ routes })` table, addressed by the table's module, full path and
 * position in the table, the address route operations take (`nfRouteTablesV1`); what the facts do
 * not resolve to a route object with a literal `path` is a gap, with the rows under it, and a
 * module's second table, or one built inside a function, is a `table` gap. Without `positions` a row's `source` is empty and its
 * `coverage` names no bytes, for a caller that matches rows only.
 */
export function sourceRouteTableV1(
  modules: readonly Pick<SourceModuleTextV1, "path" | "file" | "source" | "contentHash">[],
  filePages?: NativeFileRoutePagesV1,
  positions = true,
): { readonly routes: readonly SourceRouteFactV1[]; readonly gaps: readonly SourceRouteGapV1[] } {
  const view = nativeFactsViewV1({
    files: modules.map((module) => ({ path: module.path, module: { nf: module.file.nf } })),
  });
  const byPath = new Map(modules.map((module) => [module.path, module]));
  const routes: SourceRouteFactV1[] = [];
  const gaps: SourceRouteGapV1[] = [];
  const route = (
    at: NativeRouteAnchorV1,
    address: SourceRouteRefV1,
    routePath: string,
    componentName: string | null,
    matchFilters: boolean,
    parent: SourceRouteRefV1 | null,
  ): void => {
    const owner = byPath.get(at.path)!;
    const span = positions ? nfOccurrenceV1(owner.file, at.occurrence)?.span : undefined;
    if (positions && span === undefined)
      throw new TypeError(`${at.path}: route ${address.fullPath} has no source position`);
    routes.push(
      Object.freeze({
        address,
        routePath,
        componentName,
        source: span === undefined ? "" : owner.source.slice(span.start, span.end),
        coverage:
          span === undefined
            ? Object.freeze({
                path: at.path,
                contentHash: owner.contentHash,
                startByte: 0,
                endByte: 0,
              })
            : coverageOf(owner, span.start, span.end),
        at,
        ...(matchFilters ? { matchFilters: true as const } : {}),
        ...(parent === null ? {} : { parent }),
      }),
    );
  };
  if (filePages !== undefined) {
    const addresses = new Map<string, SourceRouteRefV1>();
    for (const row of filePages.routes) {
      if (row.role === "outlet") continue;
      const module = byPath.get(row.file);
      if (module === undefined)
        throw new TypeError(`file-page structure names missing module ${JSON.stringify(row.file)}`);
      const statements = moduleStatements(module.file.nf);
      const index = statements.findIndex(
        (node) => (ComponentDecl.is(node) || FuncDecl.is(node)) && node.defaultExport === true,
      );
      const declaration = statements[index];
      const config = nativeFileRouteConfigObjectV1(view, row.file, row.config);
      const object =
        config.kind === "object"
          ? nodeAtPath(view.moduleAt(config.path)!, config.occurrence)
          : undefined;
      // An unread configuration, or a key that is or may set `matchFilters`, may filter.
      const filters =
        config.kind === "unread" ||
        (object !== undefined &&
          ObjectLit.is(object) &&
          ObjectLit.properties(object).some((property: NormNode) =>
            Prop.is(property)
              ? Prop.key(property) === "matchFilters"
              : !MethodProp.is(property) || MethodProp.key(property) === "matchFilters",
          ));
      const address = Object.freeze({
        kind: "route" as const,
        path: row.file,
        fullPath: row.fullPath,
        occurrence: Object.freeze([0]) as readonly number[],
        sourceHash: module.contentHash,
      });
      addresses.set(row.routeId, address);
      // Rows come in manifest pre-order, so a layout's address precedes its children's.
      route(
        Object.freeze({ path: row.file, occurrence: Object.freeze(index < 0 ? [] : [index]) }),
        address,
        row.path,
        declaration === undefined
          ? null
          : ComponentDecl.is(declaration)
            ? ComponentDecl.name(declaration)
            : FuncDecl.is(declaration)
              ? FuncDecl.name(declaration)
              : null,
        filters,
        (row.parentId === null ? undefined : addresses.get(row.parentId)) ?? null,
      );
    }
    return { routes: Object.freeze(routes), gaps: Object.freeze([]) };
  }
  for (const module of modules) {
    const nf = module.file.nf;
    let kept = KEPT_TABLES.get(nf);
    if (kept === undefined)
      KEPT_TABLES.set(
        nf,
        (kept = {
          router: sourceImportsV1(module.file).some(
            (row) => row.target.kind === "package" && row.target.target === ROUTER,
          ),
          reads: [],
        }),
      );
    if (!kept.router) continue;
    const path = module.path;
    const calls = view.calls(path);
    const facts = view.routes(path);
    const mode = positions ? 1 : 0;
    const last = kept.reads[mode];
    const prior = last?.path === path && last.contentHash === module.contentHash ? last : undefined;
    if (prior !== undefined && prior.calls === calls && prior.facts === facts) {
      routes.push(...prior.routes);
      gaps.push(...prior.gaps);
      continue;
    }
    const tables = calls.flatMap((call) =>
      call.native?.kind === "native" &&
      call.native.package === ROUTER &&
      call.native.export === "createRouter"
        ? [{ occurrence: call.occurrence, top: call.owner.length === 0 }]
        : [],
    );
    if (
      prior !== undefined &&
      prior.tables.length === tables.length &&
      prior.tables.every((call, index) =>
        sameOccurrence(call.occurrence, tables[index]!.occurrence),
      ) &&
      prior.facts.length === facts.length &&
      prior.facts.every((row, index) => sameRouteFact(row, facts[index]!)) &&
      prior.modules.every(([at, nf]) => view.moduleAt(at) === nf)
    ) {
      Object.assign(prior, { calls, facts });
      routes.push(...prior.routes);
      gaps.push(...prior.gaps);
      continue;
    }
    const start = { routes: routes.length, gaps: gaps.length };
    const read = new Set([path]);
    readTable(module, path, tables, facts, read);
    kept.reads[mode] = {
      path,
      contentHash: module.contentHash,
      calls,
      facts,
      tables,
      modules: [...read].map((at) => [at, view.moduleAt(at)] as const),
      routes: routes.slice(start.routes),
      gaps: gaps.slice(start.gaps),
    };
  }
  return { routes: Object.freeze(routes), gaps: Object.freeze(gaps) };

  function readTable(
    module: (typeof modules)[number],
    path: string,
    tables: KeptReadV1["tables"],
    facts: readonly NativeRouteV1[],
    read: Set<string>,
  ): void {
    // Route addresses name a row by module and table position, so a module's second table would
    // reuse the first table's addresses, and one built inside a function has no fixed place: each
    // is a gap instead.
    const first = tables.find((table) => table.top);
    for (const table of tables)
      if (table !== first)
        gaps.push(Object.freeze({ reason: "table" as const, table: path, parent: null }));
    if (first === undefined) return;
    const call = first.occurrence;
    const rows = facts.filter((row) => sameOccurrence(row.call, call));
    const byAnchor = new Map<string, NativeRouteV1>();
    for (const row of rows) {
      const key = anchorKey(row.at);
      if (!byAnchor.has(key)) byAnchor.set(key, row);
    }
    /** Route objects on the path from the table to the row being read: a cycle is a gap. */
    const open = new Set<string>();
    const gap = (reason: SourceRouteGapV1["reason"], parent: SourceRouteRefV1 | null) =>
      void gaps.push(Object.freeze({ reason, table: path, parent }));
    /** The row of entry `index` under `parent`; `reason` names an entry the facts do not resolve. */
    const visit = (
      row: NativeRouteV1,
      index: number,
      parent: SourceRouteRefV1 | null,
      reason: "route" | "children",
    ): void => {
      const key = row.kind === "unresolved" ? "" : anchorKey(row.at);
      if (row.kind === "unresolved" || open.has(key)) return gap(reason, parent);
      // A spread or computed key may set the row's `path` or `children`.
      if (row.spread) return gap("route", parent);
      if (row.routePath === null) return gap("path", parent);
      read.add(row.at.path);
      const object = nodeAtPath(view.moduleAt(row.at.path)!, row.at.occurrence);
      const component =
        object === undefined || !ObjectLit.is(object)
          ? undefined
          : ObjectLit.properties(object).find(
              (property: NormNode) => Prop.is(property) && Prop.key(property) === "component",
            );
      const value = component === undefined ? undefined : Prop.value(component as never);
      const address: SourceRouteRefV1 = Object.freeze({
        kind: "route",
        path,
        fullPath: routeFullPathV1(parent?.fullPath ?? "", row.routePath),
        sourceHash: module.contentHash,
        occurrence: Object.freeze([...(parent?.occurrence ?? []), index]),
      });
      // Pathless ancestors share a URL with their child; occurrence distinguishes their rows.
      route(
        row.at,
        address,
        row.routePath,
        value !== undefined && Ident.is(value as NormNode) ? Ident.name(value as never) : null,
        row.matchFilters,
        parent,
      );
      // One child anchor outside an array is the `children` value itself, which names no route list.
      const first = row.childRoutes[0];
      if (row.childRoutes.length === 1) read.add(first!.path);
      const holder =
        row.childRoutes.length === 1
          ? nodeAtPath(view.moduleAt(first!.path)!, first!.occurrence.slice(0, -1))
          : undefined;
      const list = row.childRoutes.length !== 1 || (holder !== undefined && ArrayLit.is(holder));
      open.add(key);
      row.childRoutes.forEach((anchor, at) =>
        visit(byAnchor.get(anchorKey(anchor))!, at, address, list ? "route" : "children"),
      );
      open.delete(key);
    };
    rows
      .filter(
        (row) => row.parent === null && !(row.kind === "unresolved" && row.reason === "arity"),
      )
      .forEach((row, index) => visit(row, index, null, "route"));
  }
}

export function createSourceFactsV1(input: {
  /** The NF the roster was derived from; the modules are its files at canonical module paths. */
  readonly norm: Pick<NormProject, "files">;
  readonly roster: SourceAuthoredSiteRosterV1;
  readonly sourceComments?: readonly SourceCommentTableV1[];
  /** The accepted image's file-page structure under `routing.pages: "files"`. */
  readonly filePages?: NativeFileRoutePagesV1;
  /**
   * Facts of an earlier revision of the same target. A module whose text matches one of its
   * modules reuses that module's hash and coverage; everything else is derived again.
   */
  readonly previous?: SourceFactsV1;
}): SourceFactsV1 {
  const roster = validateSourceAuthoredSiteRosterV1(input.roster);
  roster.rows.forEach((row, index) => boundedRow(row, `authored roster.rows[${index}]`));
  const previous = new Map((input.previous?.modules ?? []).map((module) => [module.path, module]));
  const texts = input.norm.files
    .filter((file) => isCanonicalProjectModulePath(file.path))
    .sort((left, right) => compareText(left.path, right.path))
    .map((file) => {
      const source = authenticatedAuthoredSourceTextOf(file);
      if (source === null)
        throw new TypeError(`${JSON.stringify(file.path)} has no normalization-issued source`);
      const { path } = file;
      const prior = previous.get(path);
      if (prior?.source === source)
        return { path, file, source, contentHash: prior.contentHash, coverage: prior.coverage };
      const bytes = UTF8.encode(source);
      const contentHash = sourceContentHashSync(bytes);
      const coverage = Object.freeze({
        path,
        contentHash,
        startByte: 0,
        endByte: bytes.byteLength,
      });
      return { path, file, source, contentHash, coverage };
    });
  const byPath = new Map(texts.map((text) => [text.path, text]));
  const comments = commentsOf(input.sourceComments, roster, byPath);
  const rows = Object.freeze(
    [...roster.rows]
      .sort((left, right) =>
        compareAuthoredSiteAddresses(addressOf(roster, left), addressOf(roster, right)),
      )
      .map((row) => rowFact(roster, byPath, row)),
  );
  const rowsAt = groupBy(rows, (fact) => fact.coverage.path);
  const commentsAt = groupBy(comments, (comment) => comment.coverage.path);
  const modules = texts.map((text): SourceModuleFactV1 => {
    const moduleRows = rowsAt.get(text.path) ?? [];
    return Object.freeze({
      ...text,
      imports: sourceImportsV1(text.file),
      declarations: Object.freeze(moduleRows.filter((fact) => fact.row.kind === "declaration")),
      // Block rows are not statements; never smuggle a block into the
      // statement rows.
      statements: Object.freeze(moduleRows.filter((fact) => fact.row.kind === "statement")),
      jsx: Object.freeze(moduleRows.filter((fact) => fact.row.kind === "element")),
      comments: Object.freeze(commentsAt.get(text.path) ?? []),
    });
  });
  const moduleAt = new Map(modules.map((module) => [module.path, module]));
  let byParent: ReadonlyMap<string, readonly SourceStructuralFactV1[]> | undefined;
  const components: SourceComponentFactV1[] = [];
  for (const declaration of rows) {
    if (declaration.row.kind !== "declaration" || declaration.row.nfKind !== "ComponentDecl")
      continue;
    for (const component of declaration.row.declarations) {
      if (component.scope !== "module") continue;
      const module = moduleAt.get(component.modulePath);
      if (module === undefined)
        throw new TypeError(
          `component names missing module ${JSON.stringify(component.modulePath)}`,
        );
      const members = descendantRows((byParent ??= groupBy(rows, parentKey)), declaration.address);
      components.push(
        Object.freeze({
          path: component.modulePath,
          name: component.localName,
          declaration,
          source: declaration.source,
          coverage: declaration.coverage,
          imports: module.imports,
          declarations: Object.freeze(members.filter((fact) => fact.row.kind === "declaration")),
          statements: Object.freeze(members.filter((fact) => fact.row.kind === "statement")),
          jsx: Object.freeze(members.filter((fact) => fact.row.kind === "element")),
          comments: Object.freeze(
            (commentsAt.get(component.modulePath) ?? []).filter(
              (comment) =>
                comment.ownerOccurrencePath === occurrencePath(declaration.row) ||
                comment.ownerOccurrencePath.startsWith(`${occurrencePath(declaration.row)}.`),
            ),
          ),
        }),
      );
    }
  }
  components.sort(
    (left, right) =>
      compareText(left.path, right.path) ||
      compareText(left.name, right.name) ||
      compareAuthoredSiteAddresses(left.declaration.address, right.declaration.address),
  );
  const frozen = Object.freeze(modules);
  const routes = sourceRouteTableV1(frozen, input.filePages);
  return Object.freeze({
    revision: 1,
    roster,
    modules: frozen,
    components: Object.freeze(components),
    routes: routes.routes,
    routeGaps: routes.gaps,
    rows,
    comments,
  });
}

/** The element node of a JSX element row, in its module's NF. */
function elementNode(
  facts: Pick<SourceFactsV1, "modules">,
  fact: SourceStructuralFactV1,
): { readonly module: SourceModuleFactV1; readonly node: NormNode } | undefined {
  const module = facts.modules.find((candidate) => candidate.path === fact.coverage.path);
  const node =
    module === undefined ? undefined : nodeAtPath(module.file.nf, sourceRowOccurrenceV1(fact.row));
  return node === undefined || module === undefined ? undefined : { module, node };
}

/** The JSX tag name as written in source, from the element's NF; absent for fragments. */
export function sourceElementTagV1(
  facts: Pick<SourceFactsV1, "modules">,
  fact: SourceStructuralFactV1,
): string | undefined {
  const row = fact.row;
  if (row.kind !== "element") throw new TypeError("element tag requires an element row");
  if (row.head.kind === "fragment") return undefined;
  if (row.head.kind === "intrinsic") return row.head.tag;
  const node = elementNode(facts, fact)?.node;
  if (node === undefined || !Element.is(node))
    throw new TypeError("element row names no element in its module's NF");
  return Element.tag(node);
}

/**
 * A bounded preview that tells otherwise identical JSX index rows apart: the element's leading
 * static `id`, `href` and `class` tokens, and the start of the text it renders.
 */
export interface SourceJsxPreviewV1 {
  readonly attrs?: { readonly id?: string; readonly href?: string; readonly class?: string };
  /** Rendered descendant text, whitespace collapsed, with a space for each source line break; `{…}` stands for an expression child. */
  readonly text?: string;
}

const PREVIEW_TEXT_CHARS = 40;
const PREVIEW_CLASS_TOKENS = 3;
const PREVIEW_ATTRIBUTES = ["id", "href", "class"] as const;

/** At most `limit` code points, marking a cut with `…`. */
function clip(value: string, limit = PREVIEW_TEXT_CHARS): string {
  // oxlint-disable-next-line typescript/no-misused-spread -- the limit counts code points
  const chars = [...value];
  return chars.length <= limit ? value : `${chars.slice(0, limit).join("").trimEnd()}…`;
}

/** Whether the whitespace that `source` holds just before `at` (`step` -1) or from it (1) spans a line. */
function lineBreakAt(source: string, at: number, step: -1 | 1): boolean {
  for (let index = step < 0 ? at - 1 : at; index >= 0 && index < source.length; index += step) {
    const unit = source[index]!;
    if (unit === "\n") return true;
    if (!/\s/u.test(unit)) return false;
  }
  return false;
}

/**
 * The preview of the element or fragment `node` at `at` of `module`. Attribute values and text are
 * NF's, decoded. Text joins as the DOM does (`<b>Hel</b>lo` reads "Hello"); a line break in the
 * source beside a child that has a span reads as a space, so elements written on their own lines
 * read apart.
 */
function jsxPreview(
  module: SourceModuleTextV1,
  node: NormNode,
  at: readonly number[],
): SourceJsxPreviewV1 {
  const attrs: Record<string, string> = {};
  for (const attribute of Element.is(node) ? Element.attrs(node) : []) {
    if (!Attr.is(attribute)) continue;
    const literal: NormNode = Attr.value(attribute);
    if (!StrLit.is(literal)) continue;
    const raw = Attr.name(attribute);
    const name = raw === "className" ? "class" : raw;
    if (!(PREVIEW_ATTRIBUTES as readonly string[]).includes(name) || name in attrs) continue;
    const value = StrLit.value(literal).trim();
    if (value === "") continue;
    if (name === "class") {
      const tokens = value.split(/\s+/u);
      attrs.class = clip(
        tokens.slice(0, PREVIEW_CLASS_TOKENS).join(" ") +
          (tokens.length > PREVIEW_CLASS_TOKENS ? " …" : ""),
      );
    } else attrs[name] = clip(value);
  }
  let text = "";
  const visit = (parent: NormNode, path: readonly number[]): void => {
    const element = Element.is(parent);
    const content: readonly NormNode[] = element
      ? Element.content(parent)
      : Fragment.content(parent as never);
    content.forEach((child, index) => {
      if (text.length > PREVIEW_TEXT_CHARS * 4) return;
      const slot = element
        ? Element.contentChildSlot(parent, index)
        : Fragment.contentChildSlot(parent as never, index);
      const childAt = [...path, slot];
      const span = JsxText.is(child)
        ? undefined
        : nfOccurrenceV1(module.file, childAt, child)?.span;
      if (span !== undefined && lineBreakAt(module.source, span.start, -1)) text += " ";
      if (JsxText.is(child)) text += JsxText.text(child);
      else if (Element.is(child) || Fragment.is(child)) visit(child, childAt);
      else text += "{…}";
      if (span !== undefined && lineBreakAt(module.source, span.end, 1)) text += " ";
    });
  };
  if (Element.is(node) || Fragment.is(node)) visit(node, at);
  const collapsed = text.replace(/\s+/gu, " ").trim();
  return Object.freeze({
    ...(Object.keys(attrs).length === 0 ? {} : { attrs: Object.freeze(attrs) }),
    ...(collapsed === "" ? {} : { text: clip(collapsed) }),
  });
}

/** Previews of JSX element rows, read from their modules' NF. */
export function sourceJsxPreviewsV1(
  facts: Pick<SourceFactsV1, "modules">,
  rows: readonly SourceStructuralFactV1[],
): ReadonlyMap<SourceStructuralFactV1, SourceJsxPreviewV1> {
  const previews = new Map<SourceStructuralFactV1, SourceJsxPreviewV1>();
  for (const row of rows) {
    if (row.row.kind !== "element") throw new TypeError("JSX preview requires an element row");
    const found = elementNode(facts, row);
    if (found === undefined) throw new TypeError("JSX preview names missing source");
    previews.set(row, jsxPreview(found.module, found.node, sourceRowOccurrenceV1(row.row)));
  }
  return previews;
}

export interface SourceSignatureFactV1 {
  /** Source text of each parameter, in order. */
  readonly parameters: readonly string[];
  /** Source text of the return type annotation, when present. */
  readonly returnType?: string;
  readonly async: boolean;
  /** The binding is exported from its module. */
  readonly exported: boolean;
}

/**
 * The signature of a component or function declaration row, or undefined when the row is not a
 * function-valued declaration. A variable declaration counts only when it binds a name to an
 * arrow or function expression. The text is the module's, sliced at the spans of the parameters
 * and of the return type annotation without its `:`.
 */
export function sourceSignatureForRowV1(
  facts: Pick<SourceFactsV1, "modules">,
  fact: SourceStructuralFactV1,
): SourceSignatureFactV1 | undefined {
  if (fact.row.kind !== "declaration") return undefined;
  const module = facts.modules.find((candidate) => candidate.path === fact.coverage.path);
  if (module === undefined) return undefined;
  const at = sourceRowOccurrenceV1(fact.row);
  const declaration = nodeAtPath(module.file.nf, at);
  let fn = at;
  let params: readonly (readonly number[])[];
  let async = false;
  if (declaration === undefined) return undefined;
  if (FuncDecl.is(declaration)) {
    params = paramPaths(FuncDecl.params(declaration), at);
    async = FuncDecl.flavor(declaration)?.startsWith("async") === true;
  } else if (ComponentDecl.is(declaration)) {
    params =
      ComponentDecl.params(declaration) === undefined ? [] : [[...at, ComponentDecl.slots.params]];
  } else if (VarDecl.is(declaration) && Ident.is(VarDecl.target(declaration))) {
    const init = VarDecl.init(declaration);
    fn = [...at, VarDecl.slots.init];
    if (init !== undefined && Arrow.is(init)) {
      params = paramPaths(Arrow.params(init), fn);
      async = Arrow.async(init);
    } else if (init !== undefined && FunctionExpr.is(init)) {
      params = paramPaths(FunctionExpr.params(init), fn);
      async = FunctionExpr.flavor(init).startsWith("async");
    } else if (init !== undefined && InlineServerFunction.is(init)) {
      params = paramPaths(InlineServerFunction.params(init), fn);
      async = InlineServerFunction.async(init);
    } else return undefined;
  } else return undefined;
  const text = (path: readonly number[]): string => {
    const span = nfOccurrenceV1(module.file, path)?.span;
    if (span === undefined) throw new TypeError("a declaration's signature node has no span");
    return module.source.slice(span.start, span.end);
  };
  // Each function kind holds its return type annotation at the same slot.
  const returns = [...fn, FuncDecl.slots.returnType];
  const annotation = nodeAtPath(module.file.nf, returns);
  return Object.freeze({
    parameters: Object.freeze(params.map(text)),
    ...(annotation === undefined || !TypeAnn.is(annotation)
      ? {}
      : { returnType: text(returns).replace(/^:\s*/u, "") }),
    async,
    exported:
      at.length === 1 && (declaration.exported === true || declaration.defaultExport === true),
  });
}

/** The paths of the parameters in `list`, the parameter list of the function at `at`. */
function paramPaths(list: NormNode, at: readonly number[]): readonly (readonly number[])[] {
  return ParamList.params(list as NormNodeOf<"ParamList">).map((_, index) => [
    ...at,
    FuncDecl.slots.params,
    index,
  ]);
}
