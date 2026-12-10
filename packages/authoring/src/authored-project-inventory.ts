import {
  buildBoundedDeclIndex,
  declarationLocalNames,
  declaredFunction,
  KIND_SET,
  childAt,
  childCount,
  type AuthoredDeclarationKind,
  type DeclNode,
  type DeclRecord,
  type NormKind,
  type NormNode,
} from "@karst/nf-core";
import { Block, ComponentDecl } from "@karst/nf-core/nodes";
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  compareAuthoredDeclarationRefs,
  type AuthoredDeclarationRef,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
  type FinalProjectHeadRefV2,
} from "@karst/atlas";

import type { DerivedModule } from "./module";
import {
  nativeSolidResolutionOf,
  nativeSolidAuthoredKindOfBinding,
} from "./native-solid-ownership";
import type { DerivedProject } from "./project-derive";
import type { ModuleProjectId } from "@karst/atlas";

import {
  deriveAuthenticatedAuthoredSiteRows,
  deriveAuthenticatedAuthoredSiteRoster,
} from "./authored-site-occurrences";

type InventoryDeclarationKind = Exclude<AuthoredDeclarationKind, "bind">;

/** Current-walk lookup only; it must never cross a snapshot or establish correspondence. */
interface CurrentAuthoredElementRef {
  readonly container: AuthoredDeclarationRef;
  readonly siteId: string;
}

/** A malformed accepted projection is an NF producer invariant, never an authored edit. */
class AuthoredProjectInventoryError extends Error {
  readonly code = "KST_INTERNAL_FAULT" as const;
  readonly fault = "system" as const;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: { readonly reason: string };
  };

  constructor(reason: string) {
    super(`authored project inventory: ${reason}`);
    this.name = "AuthoredProjectInventoryError";
    this.repair = Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason }),
    });
    Object.freeze(this);
  }
}

function inventoryInvariant(reason: string): never {
  throw new AuthoredProjectInventoryError(reason);
}

export interface AuthoredDeclarationInventoryRow {
  readonly ref: AuthoredDeclarationRef;
  readonly kind: InventoryDeclarationKind;
  readonly exported: boolean;
  readonly runtimeIdentity: string;
  readonly internalReason?: string;
}

export interface AuthoredProjectInventory {
  readonly projectId: ModuleProjectId;
  readonly declarations: readonly AuthoredDeclarationInventoryRow[];
}

interface AuthoredElementSiteInventoryRow {
  readonly ref: CurrentAuthoredElementRef;
  readonly node: DeclNode;
  readonly isRoot: boolean;
}

interface AuthoredDeclarationWalkRow {
  readonly declaration: AuthoredDeclarationInventoryRow;
  readonly node: NormNode;
}

export interface AuthoredProjectWalk {
  readonly inventory: Omit<AuthoredProjectInventory, "projectId">;
  readonly declarationRows: readonly AuthoredDeclarationWalkRow[];
  readonly elementSites: readonly AuthoredElementSiteInventoryRow[];
}

type CompilerDeclarationClassification =
  | { readonly disposition: "authored"; readonly kind: InventoryDeclarationKind }
  | {
      readonly disposition: "internal";
      readonly kind: InventoryDeclarationKind;
      readonly reason: string;
    }
  | { readonly disposition: "derived" }
  | { readonly disposition: "not-declaration" };

const DERIVED_DECLARATION = Object.freeze({ disposition: "derived" as const });
const NOT_DECLARATION = Object.freeze({ disposition: "not-declaration" as const });

function authoredClassification(kind: InventoryDeclarationKind): CompilerDeclarationClassification {
  return Object.freeze({ disposition: "authored", kind });
}

/** `NormKind` derives from IR `KINDS`; the terminal `never` makes additions compile-fail here. */
function compilerKindClassification(kind: NormKind): CompilerDeclarationClassification {
  switch (kind) {
    case "ComponentDecl":
      return authoredClassification("component");
    case "FuncDecl":
      return authoredClassification("fn");
    case "InlineServerCallableDecl":
    // An expression, never a declaration statement; classified as the kind it split from.
    case "InlineServerFunction":
    case "CoreActionDecl":
    case "RouterClientActionDecl":
    case "RouterServerActionDecl":
      return authoredClassification("server-operation");
    case "RouterClientQueryDecl":
    case "RouterServerQueryDecl":
      return authoredClassification("server-query");
    case "VarDecl":
      return DERIVED_DECLARATION;
    case "ClassDecl":
      return authoredClassification("class");
    case "EnumDecl":
      return authoredClassification("enum");
    case "EnumMember":
    case "ClassField":
    case "ClassMethod":
    case "ClassConstructor":
    case "ClassComputedField":
    case "ClassComputedMethod":
    case "ClassMethodOverload":
    case "Super":
    case "Module":
    case "Block":
    case "Missing":
    case "ExprStmt":
    case "Return":
    case "Throw":
    case "Try":
    case "If":
    case "While":
    case "ForOf":
    case "For":
    case "VarDeclList":
    case "SwitchStmt":
    case "Case":
    case "Default":
    case "Break":
    case "Continue":
    case "ComponentParams":
    case "ComponentPropsParam":
    case "Ident":
    case "This":
    case "ImportMetaEnv":
    case "NumLit":
    case "StrLit":
    case "RegexLit":
    case "BoolLit":
    case "NullLit":
    case "TemplateLit":
    case "TaggedTemplate":
    case "Unary":
    case "Await":
    case "Yield":
    case "Binary":
    case "Logical":
    case "Cond":
    case "Assign":
    case "Update":
    case "Call":
    case "CollectionDecl":
    case "DynamicImport":
    case "New":
    case "Member":
    case "PrivateMember":
    case "Index":
    case "OptionalChain":
    case "ChainMember":
    case "ChainIndex":
    case "ChainCall":
    case "Arrow":
    case "FunctionExpr":
    case "ParamList":
    case "Param":
    case "PatternParam":
    case "ObjectLit":
    case "Prop":
    case "MethodProp":
    case "ComputedProp":
    case "ComputedMethodProp":
    case "ArrayLit":
    case "TypeAnn":
    case "TypeArgs":
    case "TypeParams":
    case "TypeParam":
    case "AsExpr":
    case "NonNull":
    case "Element":
    case "AttrList":
    case "Fragment":
    case "Attr":
    case "SpreadAttr":
    case "JsxText":
    case "RefWire":
    case "PropRead":
    case "Spread":
    case "ArrayPattern":
    case "ObjectPattern":
    case "PatternProp":
    case "PatternDefault":
    case "RestElement":
    case "TypeAliasDecl":
    case "InterfaceDecl":
    case "InterfaceHeritageList":
    case "InterfaceMembers":
    case "GlobalAugmentation":
    case "FuncOverload":
    case "AmbientVar":
    // Type space: below the type edge.
    case "ComputedPatternProp":
    case "TypeRef":
    case "TypeKeyword":
    case "LiteralType":
    case "TemplateType":
    case "UnionType":
    case "IntersectionType":
    case "ArrayType":
    case "TupleType":
    case "OptionalType":
    case "RestType":
    case "NamedTupleMember":
    case "FunctionType":
    case "ConstructorType":
    case "ObjectType":
    case "PropertySig":
    case "MethodSig":
    case "GetterSig":
    case "SetterSig":
    case "CallSig":
    case "ConstructSig":
    case "IndexSig":
    case "ComputedPropertySig":
    case "ComputedMethodSig":
    case "ComputedGetterSig":
    case "ComputedSetterSig":
    case "ComputedName":
    case "TypeOperator":
    case "IndexedAccessType":
    case "ConditionalType":
    case "InferType":
    case "MappedType":
    case "TypeQuery":
    case "ImportType":
    case "ImportAttrs":
    case "ThisType":
    case "TypePredicate":
    case "ImportDecl":
    case "NamespaceImportDecl":
    case "SideEffectImport":
    case "Instance":
    case "InstanceMember":
    case "Assembly":
    case "AssignArrayPattern":
    case "AssignObjectPattern":
    case "AssignPatternProp":
    case "AssignDefault":
    case "AssignRest":
      return NOT_DECLARATION;
  }
  const exhaustive: never = kind;
  return inventoryInvariant(`missing compiler-kind classification for ${String(exhaustive)}`);
}

function classifyCompilerDeclaration(declaration: DeclNode): CompilerDeclarationClassification {
  if (!KIND_SET.has(declaration.kind)) {
    return inventoryInvariant(`unknown compiler declaration kind ${declaration.kind}`);
  }
  // A `const` arrow or function expression is a function, as `function` is.
  if (declaredFunction(declaration) !== undefined) return authoredClassification("fn");
  return compilerKindClassification(declaration.kind as NormKind);
}

function ownedRef(reference: AuthoredDeclarationRef): AuthoredDeclarationRef {
  return reference.scope === "module"
    ? Object.freeze({
        scope: "module",
        modulePath: reference.modulePath,
        localName: reference.localName,
      })
    : Object.freeze({
        scope: "component",
        modulePath: reference.modulePath,
        componentName: reference.componentName,
        localName: reference.localName,
      });
}

function moduleRef(modulePath: string, localName: string): AuthoredDeclarationRef {
  return Object.freeze({ scope: "module", modulePath, localName });
}

function componentRef(
  modulePath: string,
  componentName: string,
  localName: string,
): AuthoredDeclarationRef {
  return Object.freeze({
    scope: "component",
    modulePath,
    componentName,
    localName,
  });
}

function declarationRow(
  ref: AuthoredDeclarationRef,
  kind: InventoryDeclarationKind,
  exported: boolean,
  runtimeIdentity: string,
  internalReason?: string,
): AuthoredDeclarationInventoryRow {
  return Object.freeze({
    ref: ownedRef(ref),
    kind,
    exported,
    runtimeIdentity,
    ...(internalReason === undefined ? {} : { internalReason }),
  });
}

/**
 * Classify the declaration already selected by the canonical index.
 *
 * It reads the indexed declaration directly: looking it up again by name would
 * rescan the complete module for every ref, view, and non-authored VarDecl.
 */
function indexedDeclarationClassification(
  module: DerivedModule,
  record: DeclRecord,
  files: ReturnType<typeof nativeSolidResolutionOf>,
): CompilerDeclarationClassification | undefined {
  const name = record.localName;
  const compiler = classifyCompilerDeclaration(record.declaration);
  if (compiler.disposition !== "derived") return compiler;
  if (module.entityNodes.has(name)) return authoredClassification("entity");
  if (module.fnNodes.has(name)) return authoredClassification("fn");
  const reactive = nativeSolidAuthoredKindOfBinding(
    files,
    record.ownerPath,
    record.declaration,
    name,
  );
  if (reactive !== undefined) return authoredClassification(reactive);
  return undefined;
}

function compareSites(left: CurrentAuthoredElementRef, right: CurrentAuthoredElementRef): number {
  const container = compareAuthoredDeclarationRefs(left.container, right.container);
  return container === 0 ? canonicalBytewiseCompare(left.siteId, right.siteId) : container;
}

function nodeAtOccurrence(
  root: NormNode,
  occurrencePath: readonly { readonly index: number }[],
): NormNode | undefined {
  // Occurrence steps carry raw child indexes.
  let node: NormNode | undefined = root;
  for (const step of occurrencePath) {
    node =
      node !== undefined && step.index >= 0 && step.index < childCount(node)
        ? childAt(node, step.index)
        : undefined;
  }
  return node;
}

function sitesForDeclaration(
  rows: readonly AuthoredSiteRosterRow[],
  module: DerivedModule,
  container: AuthoredDeclarationRef,
): readonly AuthoredElementSiteInventoryRow[] {
  return rows.flatMap((row) => {
    if (
      row.kind !== "element" ||
      row.head.kind === "fragment" ||
      row.ref.container.kind !== "declaration" ||
      compareAuthoredDeclarationRefs(row.ref.container.declaration, container) !== 0
    )
      return [];
    const node = nodeAtOccurrence(module.nf, row.occurrencePath);
    if (node?.kind !== "Element") {
      return inventoryInvariant(`canonical site ${row.ref.siteId} does not select an Element`);
    }
    return [
      Object.freeze({
        ref: Object.freeze({
          container: ownedRef(container),
          siteId: row.ref.siteId,
        }),
        node,
        isRoot: row.syntacticParent === null,
      }),
    ];
  });
}

function componentBodyRows(
  declaration: DeclNode,
  component: AuthoredDeclarationInventoryRow,
  files: ReturnType<typeof nativeSolidResolutionOf>,
): readonly AuthoredDeclarationWalkRow[] {
  if (!ComponentDecl.is(declaration) || component.ref.scope !== "module") {
    return inventoryInvariant("component row does not name a ComponentDecl");
  }

  const rows: AuthoredDeclarationWalkRow[] = [];
  for (const bodyDeclaration of Block.statements(ComponentDecl.body(declaration))) {
    const localNames = declarationLocalNames(bodyDeclaration);
    const compiler = classifyCompilerDeclaration(bodyDeclaration);
    if (
      compiler.disposition === "not-declaration" ||
      (compiler.disposition === "derived" &&
        !localNames.some(
          (localName) =>
            nativeSolidAuthoredKindOfBinding(
              files,
              component.ref.modulePath,
              bodyDeclaration,
              localName,
            ) !== undefined,
        ))
    )
      continue;
    if (localNames.length === 0) {
      return inventoryInvariant(`unsupported component body declaration ${bodyDeclaration.kind}`);
    }
    for (const localName of localNames) {
      let classification: CompilerDeclarationClassification | undefined = compiler;
      if (compiler.disposition === "derived") {
        const reactive = nativeSolidAuthoredKindOfBinding(
          files,
          component.ref.modulePath,
          bodyDeclaration,
          localName,
        );
        classification = reactive === undefined ? undefined : authoredClassification(reactive);
      }
      if (
        classification === undefined ||
        classification.disposition === "derived" ||
        classification.disposition === "not-declaration"
      )
        continue;
      rows.push(
        Object.freeze({
          declaration: declarationRow(
            componentRef(component.ref.modulePath, component.ref.localName, localName),
            classification.kind,
            false,
            `${component.runtimeIdentity}#${localName}`,
            classification.disposition === "internal" ? classification.reason : undefined,
          ),
          node: bodyDeclaration as NormNode,
        }),
      );
    }
  }
  return rows;
}

function assertUniqueDeclarations(declarations: readonly AuthoredDeclarationInventoryRow[]): void {
  for (let index = 1; index < declarations.length; index += 1) {
    const previous = declarations[index - 1]!;
    const current = declarations[index]!;
    if (compareAuthoredDeclarationRefs(previous.ref, current.ref) === 0) {
      return inventoryInvariant(
        `duplicate authored declaration ${current.ref.modulePath}#${current.ref.localName}`,
      );
    }
  }
}

function assertUniqueSites(sites: readonly CurrentAuthoredElementRef[]): void {
  for (let index = 1; index < sites.length; index += 1) {
    const previous = sites[index - 1]!;
    const current = sites[index]!;
    if (compareSites(previous, current) === 0) {
      return inventoryInvariant(
        `duplicate authored site ${current.container.modulePath}#${current.container.localName}@${current.siteId}`,
      );
    }
  }
}

/**
 * Project the declaration and instantiation-site facts needed by direct
 * transition producers from one already-admitted project.
 *
 * This walk is deliberately NF-only. It does not consult retained source,
 * content ids, derived similarity maps, or reconciliation matchers.
 */
export function walkAuthoredProject(
  project: Pick<DerivedProject, "files">,
  resolutionProject: Pick<DerivedProject, "files"> = project,
): AuthoredProjectWalk {
  const modulesByPath = new Map<string, DerivedModule>();
  for (const file of project.files) modulesByPath.set(file.path, file.module);
  const files = nativeSolidResolutionOf(project.files);

  // Only the records are read; the bounded index takes each module's own bindings, so it reads the
  // index part every whole-project index reads instead of one without imports.
  const index = buildBoundedDeclIndex(
    project.files.map((file) => ({
      path: file.path,
      module: file.module.nf,
      imports: file.imports,
    })),
  );
  const declarations: AuthoredDeclarationInventoryRow[] = [];
  const declarationRows: AuthoredDeclarationWalkRow[] = [];
  const elementSites: AuthoredElementSiteInventoryRow[] = [];
  const authenticatedRows = deriveAuthenticatedAuthoredSiteRows(project, resolutionProject);

  for (const record of index.decls.values()) {
    const module = modulesByPath.get(record.ownerPath);
    if (module === undefined) {
      return inventoryInvariant(`declaration names missing module ${record.ownerPath}`);
    }
    const classification = indexedDeclarationClassification(module, record, files);
    if (
      classification === undefined ||
      classification.disposition === "not-declaration" ||
      classification.disposition === "derived"
    ) {
      continue;
    }

    const ref = moduleRef(record.ownerPath, record.localName);
    const row = declarationRow(
      ref,
      classification.kind,
      record.exported,
      record.runtimeIdentity,
      classification.disposition === "internal" ? classification.reason : undefined,
    );
    declarations.push(row);
    declarationRows.push(
      Object.freeze({
        declaration: row,
        node: record.declaration as NormNode,
      }),
    );

    if (classification.kind === "component") {
      const bodyRows = componentBodyRows(record.declaration, row, files);
      declarations.push(...bodyRows.map((bodyRow) => bodyRow.declaration));
      declarationRows.push(...bodyRows);
    }
    if (classification.kind === "component") {
      const sites = sitesForDeclaration(authenticatedRows, module, ref);
      elementSites.push(...sites);
    }
  }

  declarations.sort((left, right) => compareAuthoredDeclarationRefs(left.ref, right.ref));
  declarationRows.sort((left, right) =>
    compareAuthoredDeclarationRefs(left.declaration.ref, right.declaration.ref),
  );
  elementSites.sort((left, right) => compareSites(left.ref, right.ref));
  assertUniqueDeclarations(declarations);
  assertUniqueSites(elementSites.map((site) => site.ref));

  const inventory = Object.freeze({
    declarations: Object.freeze(declarations),
  });
  return Object.freeze({
    inventory,
    declarationRows: Object.freeze(declarationRows),
    elementSites: Object.freeze(elementSites),
  });
}

export function authoredProjectInventory(project: DerivedProject): AuthoredProjectInventory {
  const walked = walkAuthoredProject(project).inventory;
  return Object.freeze({ projectId: project.id, ...walked });
}

/** Canonical roster projection; legacy inventory remains a temporary caller projection. */
export function deriveAuthoredSiteRoster(
  project: Pick<DerivedProject, "files">,
  head: FinalProjectHeadRefV2,
): AuthoredSiteRoster {
  return deriveAuthenticatedAuthoredSiteRoster(project, head);
}
