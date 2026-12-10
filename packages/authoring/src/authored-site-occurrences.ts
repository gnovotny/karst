import { reuseAssertEnabled, workAudit, workCount } from "@karst/crypto/work";
import {
  AUTHORED_NORM_KINDS,
  AUTHORED_CONTROL_FLOW_BINDINGS,
  SOLID_CONTROL_SPECIFIERS,
  authoredSiteRoster,
  authoredSiteRosterModuleRowsV1,
  authoredSiteRosterSuccessorV1,
  compareAuthoredDeclarationRefs,
  IMPORT_ROW_KINDS,
  type AuthoredDeclarationRef,
  type AuthoredElementHead,
  type AuthoredNfChildRole,
  type AuthoredNfPathStep,
  type AuthoredNormKind,
  type AuthoredSiteContainer,
  type AuthoredSiteRef,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
  type FinalProjectHeadRefV2,
} from "@karst/atlas";
import {
  authenticatedAuthoredSourceOccurrencesOf,
  fixImportRepairV1,
  NormalizeError,
  type NormFile,
  type NormProject,
} from "@karst/nf-transform";
import { importTargetOf, relativeSpecifier, resolveSpecifier } from "@karst/nf-core";
import {
  authoredElementAttributesV1,
  buildBoundedDeclIndex,
  childAt,
  childCount,
  declarationLocalNames,
  isNativeIntrinsicTagName,
  lexicalBindingOccurrencesForChild,
  resolveBinding,
  schemaChildRole,
  type DeclIndex,
  type LexicalBindingOccurrence,
  type NormKind,
  type NormNode,
} from "@karst/nf-core";
import {
  Block,
  ComponentDecl,
  Element,
  ImportDecl,
  InlineServerCallableDecl,
  InterfaceDecl,
  Module,
  NamespaceImportDecl,
  SwitchStmt,
  Try,
  TypeAliasDecl,
} from "@karst/nf-core/nodes";

import { normalizedSourceFileForDerivedV1, type DerivedProject } from "./project-derive";

type _AllNormKindsMapped = Exclude<NormKind, AuthoredNormKind> extends never ? true : never;
const ALL_NORM_KINDS_MAPPED: _AllNormKindsMapped = true;
void ALL_NORM_KINDS_MAPPED;
const AUTHORED_NORM_KIND_SET: ReadonlySet<string> = new Set(AUTHORED_NORM_KINDS);

export class AuthoredSiteRosterDerivationError extends Error {
  readonly code = "KST_INTERNAL_FAULT" as const;
  readonly fault = "system" as const;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: { readonly reason: string };
  };

  constructor(reason: string) {
    super(`authored site roster derivation: ${reason}`);
    this.name = "AuthoredSiteRosterDerivationError";
    this.repair = Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason }),
    });
    Object.freeze(this);
  }
}

function invariant(reason: string): never {
  throw new AuthoredSiteRosterDerivationError(reason);
}

interface AuthenticatedRosterFile {
  readonly path: string;
  readonly nf: NormNode;
  readonly imports: NormFile["imports"];
  readonly normalized: NormFile;
}

function authenticatedRosterFile(
  file: NormProject["files"][number] | DerivedProject["files"][number],
): AuthenticatedRosterFile {
  if ("nf" in file) {
    return { path: file.path, nf: file.nf, imports: file.imports, normalized: file };
  }
  try {
    return {
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
      normalized: normalizedSourceFileForDerivedV1(file),
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "normalized source provenance failed";
    return invariant(`${file.path}: ${reason}`);
  }
}

function neutralKind(kind: NormKind): AuthoredNormKind {
  if (!AUTHORED_NORM_KIND_SET.has(kind)) {
    return invariant(`NF kind ${kind} has no neutral roster mapping`);
  }
  return kind as AuthoredNormKind;
}

/**
 * Role of child `index` of `parent` in the neutral roster vocabulary, generated from the kind
 * schema. Exported for the role test (`test/schema-child-roles.test.ts`).
 */
export function childRole(parent: NormNode, index: number): AuthoredNfChildRole {
  return schemaChildRole(parent, index) ?? invariant(`${parent.kind} child ${index} has no role`);
}

function pathKey(path: readonly number[]): string {
  return path.join(".");
}

function moduleDeclarationRef(modulePath: string, localName: string): AuthoredDeclarationRef {
  return Object.freeze({ scope: "module", modulePath, localName });
}

function componentDeclarationRef(
  modulePath: string,
  componentName: string,
  localName: string,
): AuthoredDeclarationRef {
  return Object.freeze({ scope: "component", modulePath, componentName, localName });
}

function declarationKey(declaration: AuthoredDeclarationRef): string {
  return declaration.scope === "module"
    ? JSON.stringify(["module", declaration.modulePath, declaration.localName])
    : JSON.stringify([
        "component",
        declaration.modulePath,
        declaration.componentName,
        declaration.localName,
      ]);
}

function containerKey(container: AuthoredSiteContainer): string {
  return container.kind === "module"
    ? JSON.stringify(["module", container.modulePath])
    : JSON.stringify(["declaration", declarationKey(container.declaration)]);
}

/** The local names an import binds; with `valuesOnly`, not those bound only as types. */
function importLocalNames(node: NormNode, valuesOnly = false): readonly string[] {
  // A re-export binds no local name.
  if (node.exported === true) return [];
  if (NamespaceImportDecl.is(node))
    return valuesOnly && NamespaceImportDecl.mode(node) === "type"
      ? []
      : [NamespaceImportDecl.local(node)];
  if (!ImportDecl.is(node)) return [];
  const names: string[] = [];
  for (let index = 0; index < ImportDecl.bindingCount(node); index += 1) {
    // `import type { … }` gives every binding mode `type`.
    if (valuesOnly && ImportDecl.bindingMode(node, index) === "type") continue;
    names.push(ImportDecl.bindingLocal(node, index));
  }
  return names;
}

type AuthoredControlFlowBinding = (typeof AUTHORED_CONTROL_FLOW_BINDINGS)[number];
const AUTHORED_CONTROL_FLOW_BINDING_SET: ReadonlySet<string> = new Set(
  AUTHORED_CONTROL_FLOW_BINDINGS,
);

function solidControlBinding(
  imports: NormFile["imports"],
  tag: string,
): AuthoredControlFlowBinding | undefined {
  for (const binding of imports) {
    if (!SOLID_CONTROL_SPECIFIERS.has(binding.specifier)) continue;
    const imported =
      binding.imported === "*" && tag.startsWith(`${binding.local}.`)
        ? tag.slice(binding.local.length + 1)
        : binding.local === tag
          ? binding.imported
          : undefined;
    if (imported !== undefined && AUTHORED_CONTROL_FLOW_BINDING_SET.has(imported)) {
      return imported as AuthoredControlFlowBinding;
    }
  }
  return tag === "Show" || tag === "For" ? tag : undefined;
}

/**
 * The names a module binds at its scope in the value namespace: its imports' value locals and
 * every declaration that is not a type alias or interface.
 */
function moduleValueNames(module: NormNode): ReadonlySet<string> {
  const names = new Set<string>();
  if (!Module.is(module)) return names;
  for (let index = 0; index < Module.statementCount(module); index += 1) {
    const statement = Module.statement(module, index);
    if (TypeAliasDecl.is(statement) || InterfaceDecl.is(statement)) continue;
    const bound =
      ImportDecl.is(statement) || NamespaceImportDecl.is(statement)
        ? importLocalNames(statement, true)
        : declarationLocalNames(statement);
    for (const name of bound) names.add(name);
  }
  return names;
}

/**
 * A declaration ref names a binding by scope and name, not namespace. A module-scope type alias,
 * interface or type-only import binding whose name the module also binds as a value (`const
 * Status` beside `type Status`, `function Panel` beside `import type { Panel }`) therefore binds no
 * ref: the ref, and the `decl:` node id spelled from it, name the value declaration, as element
 * heads, declaration containers and the declaration inventory do.
 */
function declarationBindingRefs(
  node: NormNode,
  module: NormNode,
  modulePath: string,
  path: readonly number[],
  componentBodyPath: readonly number[] | null,
  container: AuthoredSiteContainer,
  valueNames: ReadonlySet<string> = new Set(),
): readonly AuthoredDeclarationRef[] {
  const names =
    ImportDecl.is(node) || NamespaceImportDecl.is(node)
      ? importLocalNames(node)
      : TypeAliasDecl.is(node)
        ? [TypeAliasDecl.name(node)]
        : InterfaceDecl.is(node)
          ? [InterfaceDecl.name(node)]
          : declarationLocalNames(node);
  if (names.length === 0) return Object.freeze([]);
  if (path.length === 1) {
    const values: ReadonlySet<string> =
      ImportDecl.is(node) || NamespaceImportDecl.is(node)
        ? new Set(importLocalNames(node, true))
        : TypeAliasDecl.is(node) || InterfaceDecl.is(node)
          ? new Set()
          : new Set(names);
    return Object.freeze(
      names
        .filter((name) => values.has(name) || !valueNames.has(name))
        .map((name) => moduleDeclarationRef(modulePath, name)),
    );
  }
  if (
    container.kind === "declaration" &&
    componentBodyPath !== null &&
    path.length === componentBodyPath.length + 1 &&
    componentBodyPath.every((index, offset) => path[offset] === index)
  ) {
    // A component-body type alias or interface whose name the component also binds as a value
    // binds no ref, as at module scope.
    const values =
      TypeAliasDecl.is(node) || InterfaceDecl.is(node)
        ? componentValueNames(Module.statement(module as never, path[0]!) as NormNode)
        : undefined;
    return Object.freeze(
      names
        .filter((name) => values === undefined || !values.has(name))
        .map((name) => componentDeclarationRef(modulePath, container.declaration.localName, name)),
    );
  }
  return Object.freeze([]);
}

/** The value names a component binds: its parameter locals and its body's declarations. */
function componentValueNames(component: NormNode): ReadonlySet<string> {
  const body = ComponentDecl.body(component as never);
  return new Set(
    [
      ...lexicalBindingOccurrencesForChild(component, ComponentDecl.bodySlot(component as never)),
      ...(Block.statementCount(body) === 0 ? [] : lexicalBindingOccurrencesForChild(body, 0)),
    ].map((binding) => binding.name),
  );
}

/**
 * The container a module-level declaration opens for its own body, and the
 * numeric path of that body. One rule, used both by the roster walk below and
 * by `authoredComponentScopedDeclarationsV1`, so the roster rows and the
 * declaration correspondence can never disagree on which statements are
 * component-scoped.
 */
function componentBodyOwner(
  node: NormNode,
  numericPath: readonly number[],
  modulePath: string,
): {
  readonly container: AuthoredSiteContainer;
  readonly componentBodyPath: readonly number[] | null;
} | null {
  const names = declarationLocalNames(node);
  const ownerName = names.length === 1 ? names[0] : undefined;
  // Module-scope JSX, in any declaration's initializer, stays in the module container.
  if (!ComponentDecl.is(node) || ownerName === undefined) return null;
  return {
    container: Object.freeze({
      kind: "declaration" as const,
      declaration: moduleDeclarationRef(modulePath, ownerName),
    }),
    componentBodyPath: Object.freeze([...numericPath, ComponentDecl.bodySlot(node)]),
  };
}

export interface AuthoredComponentScopedDeclarationV1 {
  /** Always `scope: "component"`. */
  readonly ref: AuthoredDeclarationRef;
  /** NF content id of the declaring statement, shared by every binding it opens. */
  readonly contentId: `b3:${string}`;
  /** Every local name the statement binds, in source order. */
  readonly bindings: readonly string[];
}

/**
 * The component-scoped bindings the roster assigns to component-body
 * declaration rows, and nothing else.
 *
 * The declaration correspondence resolves every endpoint in its exact roster,
 * and refuses a source row whose bindings are only partially paired, so this
 * must select the same statements and the same binding sets the roster does:
 * the same authenticated source occurrences, the same row-kind selection, and
 * the same `declarationBindingRefs` rule.
 */
export function authoredComponentScopedDeclarationsV1(
  project: Pick<DerivedProject, "files"> | Pick<NormProject, "files">,
): readonly AuthoredComponentScopedDeclarationV1[] {
  const rows: AuthoredComponentScopedDeclarationV1[] = [];
  for (const source of project.files) {
    const file = authenticatedRosterFile(source);
    const occurrences = authenticatedAuthoredSourceOccurrencesOf(file.normalized);
    if (occurrences === null || file.normalized.nf.id !== file.nf.id) {
      return invariant(`source correlation for ${file.path} is not authenticated`);
    }
    // A container opens only at module level, so a component-body statement is
    // always `[declaration, body, position]`.
    const bodyStatementPaths = new Set(
      occurrences
        .filter((occurrence) => occurrence.occurrencePath.length === 3)
        .map((occurrence) => pathKey(occurrence.occurrencePath)),
    );
    if (bodyStatementPaths.size === 0) continue;
    const module = file.nf;
    if (!Module.is(module)) return invariant(`${file.path} root is ${module.kind}, not Module`);
    for (let index = 0; index < Module.statementCount(module); index += 1) {
      const declaration = Module.statement(module, index);
      const owner = componentBodyOwner(declaration, [index], file.path);
      const componentBodyPath = owner?.componentBodyPath;
      if (owner === null || componentBodyPath === null || componentBodyPath === undefined) {
        continue;
      }
      // Only a ComponentDecl owner has a body path.
      if (!ComponentDecl.is(declaration)) continue;
      const statements = Block.statements(ComponentDecl.body(declaration));
      for (let position = 0; position < statements.length; position += 1) {
        const node = statements[position]!;
        const numericPath = [...componentBodyPath, position];
        if (!bodyStatementPaths.has(pathKey(numericPath))) continue;
        if (selectedRowKind(node) !== "declaration") continue;
        const refs = declarationBindingRefs(
          node,
          module,
          file.path,
          numericPath,
          componentBodyPath,
          owner.container,
        );
        if (refs.length === 0) continue;
        const bindings = Object.freeze(refs.map((ref) => ref.localName));
        const contentId = node.id as `b3:${string}`;
        for (const ref of refs) rows.push(Object.freeze({ ref, contentId, bindings }));
      }
    }
  }
  return Object.freeze(rows);
}

function authoredExternalImportLocals(
  root: NormNode,
  sourceOccurrencePaths: ReadonlySet<string>,
): ReadonlySet<string> {
  const bindings = new Set<string>();
  if (!Module.is(root)) return invariant(`import locals root is ${root.kind}, not Module`);
  for (let childIndex = 0; childIndex < Module.statementCount(root); childIndex += 1) {
    const child = Module.statement(root, childIndex);
    if (!sourceOccurrencePaths.has(pathKey([childIndex]))) continue;
    if (
      (ImportDecl.is(child) || NamespaceImportDecl.is(child)) &&
      importTargetOf(child)!.kind !== "package"
    )
      continue;
    for (const name of importLocalNames(child)) {
      if (bindings.has(name)) invariant(`duplicate import binding ${name}`);
      bindings.add(name);
    }
  }
  return bindings;
}

function elementHead(
  node: NormNode,
  modulePath: string,
  container: AuthoredSiteContainer,
  declIndex: DeclIndex,
  imports: NormFile["imports"],
  authoredImports: ReadonlySet<string>,
  lexicalBindings: ReadonlyMap<string, boolean>,
  sourceSpan: { readonly start: number; readonly end: number },
): AuthoredElementHead {
  if (node.kind === "Fragment") return Object.freeze({ kind: "fragment" });
  if (!Element.is(node)) return invariant(`${node.kind} cannot have an element head`);
  const tag: string | undefined = Element.tag(node);
  if (tag === undefined) return invariant("Element has no tag");
  if (isNativeIntrinsicTagName(tag)) return Object.freeze({ kind: "intrinsic", tag });
  const [root, ...memberPath] = tag.split(".");
  const members = memberPath.length === 0 ? {} : { members: Object.freeze(memberPath) };
  // The innermost binding of the root is a parameter, a loop or catch binding, or a declaration
  // nested below the module or component body. It has no declaration ref and it shadows every
  // import and declaration of that name, so the head records the value by its lexical name.
  if (lexicalBindings.get(root!) === false) {
    return Object.freeze({ kind: "lexical", name: root!, ...members });
  }
  const solidControl = solidControlBinding(imports, tag);
  if (solidControl !== undefined) {
    return Object.freeze({ kind: "control-flow", binding: solidControl });
  }
  const component =
    container.kind === "declaration"
      ? { modulePath, localName: container.declaration.localName }
      : undefined;
  const resolution = resolveBinding(
    { declIndex, modulePath, ...(component === undefined ? {} : { component }) },
    root!,
  );
  if (resolution.status === "bound") {
    const target = resolution.target;
    if ("modulePath" in target && "localName" in target) {
      return Object.freeze({
        kind: "component",
        ...members,
        binding: moduleDeclarationRef(target.modulePath, target.localName),
      });
    }
    if (target.kind === "body-decl") {
      return Object.freeze({
        kind: "component",
        ...members,
        binding: componentDeclarationRef(
          target.component.modulePath,
          target.component.localName,
          target.localName,
        ),
      });
    }
    return invariant(`component head ${modulePath}#${tag} resolves outside the declaration domain`);
  }
  if (authoredImports.has(root!)) {
    return Object.freeze({
      kind: "component",
      ...members,
      binding: moduleDeclarationRef(modulePath, root!),
    });
  }
  // Diagnose only failed resolution, using the existing import/export index.
  const binding = imports.find((entry) => entry.local === root);
  const imported = binding?.imported ?? root!;
  const knownPaths = new Set(declIndex.moduleExports.keys());
  const target =
    binding === undefined ? null : resolveSpecifier(modulePath, binding.specifier, knownPaths);
  const providers = [...declIndex.moduleExports].flatMap(([path, exports]) =>
    path !== modulePath && exports.has(imported) ? [path] : [],
  );
  if (binding !== undefined || providers.length > 0) {
    const specifiers = providers
      .map((path) => relativeSpecifier(modulePath, path, knownPaths))
      .sort();
    // The sorted repair keeps at most 40 candidates and counts the rest; the message names the same ones.
    const repair = fixImportRepairV1(
      root!,
      specifiers.map((specifier) => `${specifier}#${imported}`),
    );
    const omitted = Number(repair.params?.omittedCandidates ?? 0);
    const reason =
      binding === undefined
        ? "missing-import"
        : target === null
          ? "missing-module"
          : "missing-export";
    const problem =
      binding === undefined
        ? "has no import; add an import"
        : `is imported from ${JSON.stringify(binding.specifier)}, which ` +
          (target === null
            ? "does not resolve to a project module"
            : `does not export ${JSON.stringify(imported)}`) +
          "; replace or correct the existing import";
    throw new NormalizeError(
      "KST_UNRESOLVED_IMPORT",
      `component tag ${JSON.stringify(root)} in ${modulePath} ${problem}` +
        (specifiers.length === 0 ? "" : `; ${JSON.stringify(imported)} is exported by `) +
        specifiers
          .slice(0, specifiers.length - omitted)
          .map((specifier) => JSON.stringify(specifier))
          .join(", ") +
        (omitted === 0 ? "" : ` and ${omitted} more`),
      {
        id: repair.id,
        params: {
          ...repair.params,
          reason,
          candidateFile: modulePath,
          candidateStart: sourceSpan.start,
          candidateEnd: sourceSpan.end,
          ...(binding === undefined ? {} : { specifier: binding.specifier }),
          ...(target === null ? {} : { targetFile: target }),
        },
      },
    );
  }
  // Nothing binds the tag and no module exports it.
  throw new NormalizeError(
    "KST_UNRESOLVED_IDENTIFIER",
    `component tag ${JSON.stringify(root)} in ${modulePath} is not bound by a declaration or a resolved import`,
    { id: "declare-element-reference", params: { name: root!, candidateFile: modulePath } },
  );
}

type RowKind = "declaration" | "statement" | "block" | "element";
type DeclarationRow = Extract<AuthoredSiteRosterRow, { readonly kind: "declaration" }>;
type StatementRow = Extract<AuthoredSiteRosterRow, { readonly kind: "statement" }>;

function selectedRowKind(node: NormNode): RowKind | null {
  if (node.kind === "Block") return "block";
  if (node.kind === "Element" || node.kind === "Fragment") return "element";
  if (
    node.kind === "VarDecl" ||
    node.kind === "FuncDecl" ||
    // InlineServerFunction cannot reach here (an expression is never a source occurrence).
    node.kind === "InlineServerCallableDecl" ||
    node.kind === "CoreActionDecl" ||
    node.kind === "RouterClientActionDecl" ||
    node.kind === "RouterServerActionDecl" ||
    node.kind === "RouterClientQueryDecl" ||
    node.kind === "RouterServerQueryDecl" ||
    node.kind === "TypeAliasDecl" ||
    node.kind === "InterfaceDecl" ||
    ImportDecl.is(node) ||
    NamespaceImportDecl.is(node) ||
    node.kind === "ComponentDecl" ||
    // Class members own no row: their bodies' blocks and statements sit in the class's container.
    node.kind === "ClassDecl" ||
    // Enum members hold constant expressions: no block, statement or element lies inside.
    node.kind === "EnumDecl" ||
    (node.kind === "ExprStmt" && declarationLocalNames(node).length > 0)
  )
    return "declaration";
  if (
    node.kind === "ExprStmt" ||
    node.kind === "Return" ||
    node.kind === "If" ||
    node.kind === "While" ||
    node.kind === "ForOf" ||
    node.kind === "For" ||
    node.kind === "SwitchStmt" ||
    node.kind === "Break" ||
    node.kind === "Continue" ||
    node.kind === "Throw" ||
    node.kind === "Try" ||
    node.kind === "SideEffectImport" ||
    node.kind === "GlobalAugmentation"
  )
    return "statement";
  return null;
}

/**
 * An interface's member list carries an authored occurrence so comments can anchor at its brace.
 * It lies inside one declaration row, like a TypeAliasDecl's TypeAnn, and selects no row of its
 * own. Its members and heritage references are type nodes, which carry no authored occurrence.
 */
function isInterfaceInteriorOccurrence(node: NormNode): boolean {
  return node.kind === "InterfaceMembers" || node.kind === "InterfaceHeritageList";
}

/** Import statements bind or load modules; only a component head ever addresses one as a site. */
function isImportStatement(node: NormNode): boolean {
  return ImportDecl.is(node) || NamespaceImportDecl.is(node) || node.kind === "SideEffectImport";
}

interface Candidate {
  readonly node: NormNode;
  readonly kind: RowKind;
  readonly container: AuthoredSiteContainer;
  readonly occurrencePath: readonly AuthoredNfPathStep[];
  readonly numericPath: readonly number[];
  readonly span: { readonly start: number; readonly end: number };
  readonly sourceParent: Candidate | null;
  readonly syntacticParent: Candidate | null;
  readonly childPath: readonly AuthoredNfPathStep[] | null;
  readonly declarations: readonly AuthoredDeclarationRef[];
  readonly head: AuthoredElementHead | null;
  /** Assigned once the file's rows are selected; site ordinals count selected rows only. */
  ref: AuthoredSiteRef | null;
}

function sameContainer(left: AuthoredSiteContainer, right: AuthoredSiteContainer): boolean {
  if (left === right) return true;
  if (left.kind !== right.kind) return false;
  if (left.kind === "module" && right.kind === "module")
    return left.modulePath === right.modulePath;
  return (
    left.kind === "declaration" &&
    right.kind === "declaration" &&
    compareAuthoredDeclarationRefs(left.declaration, right.declaration) === 0
  );
}

function sameNumericPath(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function openedBindingIsRepresentable(
  parent: NormNode,
  parentPath: readonly number[],
  componentBodyPath: readonly number[] | null,
  binding: LexicalBindingOccurrence,
): boolean {
  if (parent.kind === "Module") return true;
  if (
    componentBodyPath !== null &&
    parent.kind === "Block" &&
    sameNumericPath(parentPath, componentBodyPath)
  )
    return true;
  // InlineServerFunction is excluded; it is an expression, never a module or
  // component-body statement, so the path test below refuses it either way.
  const callableSelf =
    binding.occurrencePath.length === 0 &&
    (parent.kind === "FuncDecl" ||
      parent.kind === "ComponentDecl" ||
      InlineServerCallableDecl.is(parent));
  if (!callableSelf) return false;
  return (
    parentPath.length === 1 ||
    (componentBodyPath !== null &&
      parentPath.length === componentBodyPath.length + 1 &&
      componentBodyPath.every((value, index) => parentPath[index] === value))
  );
}

function lexicalBindingsForChildren(
  parent: NormNode,
  parentPath: readonly number[],
  componentBodyPath: readonly number[] | null,
  inherited: ReadonlyMap<string, boolean>,
): (childIndex: number) => ReadonlyMap<string, boolean> {
  if (childCount(parent) === 0) return () => inherited;
  const merge = (opened: readonly LexicalBindingOccurrence[]): ReadonlyMap<string, boolean> =>
    opened.length === 0
      ? inherited
      : new Map([
          ...inherited,
          ...opened.map(
            (binding) =>
              [
                binding.name,
                openedBindingIsRepresentable(parent, parentPath, componentBodyPath, binding),
              ] as const,
          ),
        ]);
  // Every clause sees the one switch scope (all clauses' declarations); the discriminant does not.
  if (SwitchStmt.is(parent)) {
    const merged = merge(
      lexicalBindingOccurrencesForChild(parent, SwitchStmt.slots.discriminant + 1),
    );
    return (childIndex) => (childIndex === SwitchStmt.slots.discriminant ? inherited : merged);
  }
  if (Try.is(parent)) {
    const merged = merge(lexicalBindingOccurrencesForChild(parent, Try.slots.catchBinding));
    return (childIndex) =>
      childIndex === Try.slots.catchBinding || childIndex === Try.slots.catchBlock
        ? merged
        : inherited;
  }
  const merged = merge(lexicalBindingOccurrencesForChild(parent, 0));
  return () => merged;
}

interface RetainedFileRows {
  readonly bindings: string;
  readonly rows: readonly AuthoredSiteRosterRow[];
  /** Whether `rows` are the atlas codec's owned rows from a roster this process built. */
  readonly canonical?: true;
}

// One latest resolution result per parser-owned file; neither keys nor old variants are retained.
const AUTHENTICATED_FILE_ROWS = new WeakMap<NormFile, RetainedFileRows>();

function rowModulePath(row: AuthoredSiteRosterRow): string {
  return row.ref.container.kind === "module"
    ? row.ref.container.modulePath
    : row.ref.container.declaration.modulePath;
}

/**
 * Derive the sole head-bound canonical authored-site roster from exact admitted
 * NF and its normalization-owned source correlation.
 */
export function deriveAuthenticatedAuthoredSiteRows(
  project: Pick<DerivedProject, "files"> | Pick<NormProject, "files">,
  resolutionProject: Pick<DerivedProject, "files"> | Pick<NormProject, "files"> = project,
): readonly AuthoredSiteRosterRow[] {
  const files = project.files.map(authenticatedRosterFile);
  const bindingFiles = new Map(files.map((file) => [file.path, file]));
  for (const file of resolutionProject.files) {
    if (bindingFiles.has(file.path)) continue;
    bindingFiles.set(file.path, authenticatedRosterFile(file));
  }
  const resolutionFiles = [...bindingFiles.values()];
  const normalizedByPath = new Map(resolutionFiles.map((file) => [file.path, file.normalized]));
  // A row binds only the export of the module it names. The resolution set can be a subset of the
  // project, so an import that names no module in it stays unbound; each module keeps its own
  // binding vector, so its index part is the one every whole-project index reads.
  const declIndex = buildBoundedDeclIndex(
    resolutionFiles.map((file) => ({ path: file.path, module: file.nf, imports: file.imports })),
  );
  // Element heads observe resolution targets, not capture policy or target contents.
  // Local/component targets are fixed by this file's authenticated NF; an imported
  // target is the declaration its row names (`bindings` below).
  const rowsByFile: (readonly AuthoredSiteRosterRow[])[] = [];
  const pending: { file: NormFile; bindings: string; start: number; end: number; slot: number }[] =
    [];
  const candidates: Candidate[] = [];
  const declarationRootPaths = new Map<string, readonly AuthoredNfPathStep[]>();

  for (const file of [...files].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  )) {
    const normalized = normalizedByPath.get(file.path)!;
    const sourceOccurrences = authenticatedAuthoredSourceOccurrencesOf(normalized);
    // Disposable fact retention clones NF structure, then rebinds the exact
    // producer-issued normalized file through `normalizedSourceFileForDerivedV1`.
    // Object identity is therefore not stable; the authenticated NF id and the
    // complete per-occurrence kind/content checks below are the correspondence.
    if (sourceOccurrences === null || normalized.nf.id !== file.nf.id) {
      return invariant(`source correlation for ${file.path} is not authenticated`);
    }
    const bindings = JSON.stringify([[...(declIndex.imports.get(file.path) ?? [])], file.imports]);
    const retained = AUTHENTICATED_FILE_ROWS.get(normalized);
    if (retained?.bindings === bindings) {
      rowsByFile.push(retained.rows);
      continue;
    }
    const start = candidates.length;
    const occurrenceByPath = new Map<string, (typeof sourceOccurrences)[number]>();
    const consumedOccurrencePaths = new Set<string>();
    for (const occurrence of sourceOccurrences) {
      if (occurrence.path !== file.path)
        return invariant(`source correlation path mismatch for ${file.path}`);
      const key = pathKey(occurrence.occurrencePath);
      if (occurrenceByPath.has(key))
        return invariant(`duplicate source correlation at ${file.path}:${key}`);
      occurrenceByPath.set(key, occurrence);
    }
    const moduleContainer = Object.freeze({ kind: "module" as const, modulePath: file.path });
    const authoredImports = authoredExternalImportLocals(file.nf, new Set(occurrenceByPath.keys()));
    const valueNames = moduleValueNames(file.nf);
    const visit = (
      node: NormNode,
      numericPath: readonly number[],
      occurrencePath: readonly AuthoredNfPathStep[],
      container: AuthoredSiteContainer,
      componentBodyPath: readonly number[] | null,
      sourceAncestor: Candidate | null,
      jsxAncestor: Candidate | null,
      lexicalBindings: ReadonlyMap<string, boolean>,
    ): void => {
      const source = occurrenceByPath.get(pathKey(numericPath));
      let selected = sourceAncestor;
      let selectedJsx = jsxAncestor;
      if (source !== undefined) {
        consumedOccurrencePaths.add(pathKey(numericPath));
        if (source.kind !== node.kind || source.contentId !== node.id) {
          return invariant(`source correlation disagrees at ${file.path}:${pathKey(numericPath)}`);
        }
      }
      if (source !== undefined && !isInterfaceInteriorOccurrence(node)) {
        const kind = selectedRowKind(node);
        if (kind === null) return invariant(`source correlation selects unsupported ${node.kind}`);
        const jsxRootPath =
          selectedJsx?.occurrencePath ??
          (container.kind === "declaration"
            ? declarationRootPaths.get(declarationKey(container.declaration))
            : Object.freeze([]));
        if (kind === "element" && jsxRootPath === undefined) {
          return invariant(`element owner root is absent at ${file.path}:${pathKey(numericPath)}`);
        }
        // Roster rows order declarations canonically; fresh rows match them, not NF binding order.
        const declarations =
          kind === "declaration"
            ? Object.freeze(
                [
                  ...declarationBindingRefs(
                    node,
                    file.nf,
                    file.path,
                    numericPath,
                    componentBodyPath,
                    container,
                    valueNames,
                  ),
                ]
                  // A later interface of a merged name binds nothing new; the first is its root.
                  .filter(
                    (ref) =>
                      !InterfaceDecl.is(node) || !declarationRootPaths.has(declarationKey(ref)),
                  )
                  .sort(compareAuthoredDeclarationRefs),
              )
            : Object.freeze([]);
        const candidate: Candidate = {
          node,
          kind,
          container,
          ref: null,
          numericPath: Object.freeze([...numericPath]),
          occurrencePath: Object.freeze([...occurrencePath]),
          span: Object.freeze({ start: source.start, end: source.end }),
          sourceParent: selected,
          syntacticParent: kind === "element" ? selectedJsx : null,
          childPath:
            kind === "element" ? Object.freeze(occurrencePath.slice(jsxRootPath!.length)) : null,
          declarations,
          head:
            kind === "element"
              ? elementHead(
                  node,
                  file.path,
                  container,
                  declIndex,
                  file.imports,
                  authoredImports,
                  lexicalBindings,
                  source,
                )
              : null,
        };
        candidates.push(candidate);
        for (const declaration of declarations) {
          const key = declarationKey(declaration);
          if (declarationRootPaths.has(key)) {
            return invariant(
              `declaration root ${declaration.modulePath}#${declaration.localName} is duplicated`,
            );
          }
          declarationRootPaths.set(key, candidate.occurrencePath);
        }
        selected = candidate;
        if (kind === "element") selectedJsx = candidate;
      }

      let childContainer = container;
      let childComponentBodyPath = componentBodyPath;
      if (numericPath.length === 1) {
        const owner = componentBodyOwner(node, numericPath, file.path);
        if (owner !== null) {
          childContainer = owner.container;
          childComponentBodyPath = owner.componentBodyPath;
        }
      }

      const bindingsForChild = lexicalBindingsForChildren(
        node,
        numericPath,
        componentBodyPath,
        lexicalBindings,
      );
      const containerChanged = !sameContainer(childContainer, container);
      // Structural: every NF node with a source occurrence is visited, including interface,
      // type-alias and type-parameter interiors, so the consumed-occurrence count below holds.
      for (let index = 0; index < childCount(node); index += 1) {
        const child = childAt(node, index);
        const childLexicalBindings = bindingsForChild(index);
        const step: AuthoredNfPathStep = Object.freeze({
          parentKind: neutralKind(node.kind),
          role: childRole(node, index),
          index,
        });
        visit(
          child,
          [...numericPath, index],
          [...occurrencePath, step],
          childContainer,
          childComponentBodyPath,
          selected,
          containerChanged ? null : selectedJsx,
          childLexicalBindings,
        );
      }
    };
    visit(file.nf, [], [], moduleContainer, null, null, null, new Map());
    if (consumedOccurrencePaths.size !== sourceOccurrences.length) {
      return invariant(`source correlation contains a non-member occurrence for ${file.path}`);
    }
    // An import statement is a row only when a component head binds one of its bindings: the
    // roster requires a declaration row for every head binding, and no other reader addresses
    // an import statement by site. Their positions stay in the source occurrences.
    const fileCandidates = candidates.splice(start);
    const headBindings = new Set<string>();
    for (const candidate of fileCandidates) {
      if (candidate.head?.kind === "component")
        headBindings.add(declarationKey(candidate.head.binding));
    }
    const dropped = new Set<Candidate>();
    const nextSiteIndexByContainer = new Map<string, number>();
    for (const candidate of fileCandidates) {
      if (
        isImportStatement(candidate.node) &&
        !candidate.declarations.some((declaration) => headBindings.has(declarationKey(declaration)))
      ) {
        dropped.add(candidate);
        continue;
      }
      if (candidate.sourceParent !== null && dropped.has(candidate.sourceParent)) {
        return invariant(`import statement owns a source row at ${file.path}`);
      }
      const ownerKey = containerKey(candidate.container);
      const siteIndex = nextSiteIndexByContainer.get(ownerKey) ?? 0;
      nextSiteIndexByContainer.set(ownerKey, siteIndex + 1);
      candidate.ref = Object.freeze({ container: candidate.container, siteId: `s${siteIndex}` });
      candidates.push(candidate);
    }
    pending.push({
      file: normalized,
      bindings,
      start,
      end: candidates.length,
      slot: rowsByFile.length,
    });
    // Preserve file order while rows are materialized after the walk.
    rowsByFile.push([]);
  }

  const refOf = (candidate: Candidate | null): AuthoredSiteRef | null => candidate?.ref ?? null;
  const rows: AuthoredSiteRosterRow[] = candidates.map((candidate) => {
    const source = {
      ref: refOf(candidate)!,
      sourceParent: refOf(candidate.sourceParent),
      occurrencePath: candidate.occurrencePath,
      contentId: candidate.node.id as `b3:${string}`,
      span: candidate.span,
    };
    if (candidate.kind === "declaration") {
      return Object.freeze({
        kind: "declaration" as const,
        ...source,
        nfKind: neutralKind(candidate.node.kind) as DeclarationRow["nfKind"],
        declarations: candidate.declarations,
      });
    }
    if (candidate.kind === "statement") {
      return Object.freeze({
        kind: "statement" as const,
        ...source,
        nfKind: neutralKind(candidate.node.kind) as StatementRow["nfKind"],
      });
    }
    if (candidate.kind === "block") return Object.freeze({ kind: "block" as const, ...source });
    return Object.freeze({
      kind: "element" as const,
      ...source,
      head: candidate.head ?? invariant("element candidate has no resolved head"),
      syntacticParent: refOf(candidate.syntacticParent),
      childPath: candidate.childPath!,
      attributes: authoredElementAttributesV1(candidate.node),
    });
  });
  for (const item of pending) {
    const fileRows = Object.freeze(rows.slice(item.start, item.end));
    AUTHENTICATED_FILE_ROWS.set(item.file, { bindings: item.bindings, rows: fileRows });
    rowsByFile[item.slot] = fileRows;
  }
  return Object.freeze(rowsByFile.flat());
}

/** Bind the authenticated, head-independent occurrence rows to one accepted head. */
export function deriveAuthenticatedAuthoredSiteRoster(
  project: Pick<DerivedProject, "files"> | Pick<NormProject, "files">,
  head: FinalProjectHeadRefV2,
): AuthoredSiteRoster {
  const roster = authoredSiteRoster({
    revision: 1,
    head,
    rows: deriveAuthenticatedAuthoredSiteRows(project),
  });
  retainCanonicalFileRows(project.files, roster);
  return roster;
}

/**
 * Keep the atlas codec's owned rows, so an unchanged file's rows reach the codec as the same
 * objects and reuse its validated module part and encoding. Only newly derived files need
 * rebinding; retained canonical rows are already those objects.
 */
function retainCanonicalFileRows(
  files: readonly (NormProject["files"][number] | DerivedProject["files"][number])[],
  roster: AuthoredSiteRoster,
): void {
  const fresh = files
    .map(authenticatedRosterFile)
    .filter((file) => AUTHENTICATED_FILE_ROWS.get(file.normalized)?.canonical !== true);
  if (fresh.length === 0) return;
  const canonicalByPath = authoredSiteRosterModuleRowsV1(roster)!;
  for (const file of fresh) {
    const retained = AUTHENTICATED_FILE_ROWS.get(file.normalized);
    if (retained === undefined) continue;
    // deriveAuthenticatedAuthoredSiteRows serves source preorder, not canonical ref order.
    const canonical = new Map(
      (canonicalByPath.get(file.path) ?? []).map((row) => [
        containerKey(row.ref.container) + ":" + row.ref.siteId,
        row,
      ]),
    );
    AUTHENTICATED_FILE_ROWS.set(file.normalized, {
      bindings: retained.bindings,
      rows: Object.freeze(
        retained.rows.map((row) =>
          canonical.get(containerKey(row.ref.container) + ":" + row.ref.siteId)!,
        ),
      ),
      canonical: true,
    });
  }
}

interface RosterModuleDeclarationKeys {
  readonly imports: ReadonlySet<string>;
  readonly statements: ReadonlySet<string>;
}

const ROSTER_MODULE_DECLARATION_KEYS = new WeakMap<
  readonly AuthoredSiteRosterRow[],
  RosterModuleDeclarationKeys
>();

function rosterModuleDeclarationKeys(
  roster: Pick<AuthoredSiteRoster, "rows">,
): RosterModuleDeclarationKeys {
  const known = ROSTER_MODULE_DECLARATION_KEYS.get(roster.rows);
  if (known !== undefined) return known;
  const imports = new Set<string>();
  const statements = new Set<string>();
  for (const row of roster.rows) {
    if (row.kind !== "declaration") continue;
    const keys = IMPORT_ROW_KINDS.has(row.nfKind) ? imports : statements;
    for (const declaration of row.declarations) {
      if (declaration.scope === "module")
        keys.add(`${declaration.modulePath}\0${declaration.localName}`);
    }
  }
  const keys = Object.freeze({ imports, statements });
  ROSTER_MODULE_DECLARATION_KEYS.set(roster.rows, keys);
  return keys;
}

/**
 * `modulePath\0localName` of every binding of the import statements `roster` holds as rows: the
 * import statements a component head binds. Declaration correspondence pairs only these import
 * bindings, since the matcher refuses a declaration row its rosters do not hold.
 */
export function rosterImportBindingKeysV1(
  roster: Pick<AuthoredSiteRoster, "rows">,
): ReadonlySet<string> {
  return rosterModuleDeclarationKeys(roster).imports;
}

/**
 * `modulePath\0localName` of every module-scope binding of the other declaration rows `roster`
 * holds: the module declaration statements with a source occurrence.
 */
export function rosterModuleDeclarationKeysV1(
  roster: Pick<AuthoredSiteRoster, "rows">,
): ReadonlySet<string> {
  return rosterModuleDeclarationKeys(roster).statements;
}

/**
 * The roster this process last derived for one frozen project carrier. Fact snapshot carriers are
 * frozen, their file roster is a frozen array or a persistent view that refuses writes, and fact
 * files are never mutated after the snapshot is built, so the carrier's identity fixes every input
 * the derivation reads, provenance included. Callers must pass carriers with that property. A
 * different head, or an unfrozen carrier, derives anew.
 */
const FACT_AUTHORED_SITE_ROSTERS = new WeakMap<object, AuthoredSiteRoster>();

/** One derivation per retained fact carrier and head; later callers share the frozen roster. */
export function factAuthoredSiteRosterV1(
  derived: Pick<DerivedProject, "files">,
  head: FinalProjectHeadRefV2,
): AuthoredSiteRoster {
  const retained = FACT_AUTHORED_SITE_ROSTERS.get(derived);
  if (
    retained !== undefined &&
    retained.head.sessionId === head.sessionId &&
    retained.head.walEpoch === head.walEpoch &&
    retained.head.seq === head.seq &&
    retained.head.projectId === head.projectId
  ) {
    workAudit("authored-site-roster", retained, () =>
      deriveAuthenticatedAuthoredSiteRoster(derived, head),
    );
    return retained;
  }
  const roster = deriveAuthenticatedAuthoredSiteRoster(derived, head);
  if (Object.isFrozen(derived)) FACT_AUTHORED_SITE_ROSTERS.set(derived, roster);
  return roster;
}

/** The roster `factAuthoredSiteRosterV1` retained for `derived`, under the head it was built for. */
export function retainedFactAuthoredSiteRosterV1(
  derived: Pick<DerivedProject, "files">,
): AuthoredSiteRoster | undefined {
  return FACT_AUTHORED_SITE_ROSTERS.get(derived);
}

/**
 * `factAuthoredSiteRosterV1(derived, head)`, built from `previous`, the roster of the predecessor's
 * facts, by changed module. A module's rows read its own NF and the exports of the modules its
 * routed import manifest names (routing follows re-exports to any depth, to the declaring module),
 * so each module in `rederive` derives its rows again against those modules, and every other
 * module keeps `previous`'s part. The caller proves the rest: `derived` has the predecessor's
 * module paths, and a module outside `rederive` has the predecessor's NF and its manifest names no
 * module whose NF changed. A failed build counts a fallback and derives the whole roster.
 * Under `KARST_REUSE_ASSERT` the whole roster is derived too, and a different id throws.
 */
export function factAuthoredSiteRosterSuccessorV1(
  derived: Pick<DerivedProject, "files">,
  head: FinalProjectHeadRefV2,
  previous: AuthoredSiteRoster,
  rederive: ReadonlySet<string>,
): AuthoredSiteRoster {
  if (FACT_AUTHORED_SITE_ROSTERS.has(derived)) return factAuthoredSiteRosterV1(derived, head);
  const files = derived.files.filter((file) => rederive.has(file.path));
  let roster: AuthoredSiteRoster;
  try {
    const paths = new Set(derived.files.map((file) => file.path));
    const targets = new Set<string>();
    for (const file of files.map(authenticatedRosterFile)) {
      for (const binding of file.imports) {
        const target = resolveSpecifier(file.path, binding.specifier, paths);
        if (target !== null) targets.add(target);
      }
    }
    const modules = new Map<string, AuthoredSiteRosterRow[]>(
      [...rederive].map((path) => [path, []]),
    );
    for (const row of deriveAuthenticatedAuthoredSiteRows(
      { files },
      { files: derived.files.filter((file) => targets.has(file.path)) },
    ))
      modules.get(rowModulePath(row))!.push(row);
    roster = authoredSiteRosterSuccessorV1(previous, head, modules);
  } catch {
    // A refusal reads the whole project (an unresolved import names every module that exports
    // the name) and its first error in path order: the whole derivation gives it.
    workCount("authoring.authored-site-roster.by-change.fallbacks", 1);
    return factAuthoredSiteRosterV1(derived, head);
  }
  workCount("authoring.authored-site-roster.by-change.modules", files.length);
  retainCanonicalFileRows(files, roster);
  if (reuseAssertEnabled()) {
    let whole: AuthoredSiteRoster;
    try {
      whole = deriveAuthenticatedAuthoredSiteRoster(derived, head);
    } catch (cause) {
      throw new Error(
        "the roster built by changed module succeeded where the whole roster refuses (KARST_REUSE_ASSERT)",
        { cause },
      );
    }
    if (whole.rosterId !== roster.rosterId)
      throw new Error(
        "the roster built by changed module differs from the whole roster (KARST_REUSE_ASSERT)",
      );
  }
  if (Object.isFrozen(derived)) FACT_AUTHORED_SITE_ROSTERS.set(derived, roster);
  return roster;
}
