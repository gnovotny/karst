import {
  liftAssemblyRecordV1,
  liftInstanceMarkerV1,
  assertInstanceMarkersLiftedV1,
} from "./instance-markers";
import ts from "@typescript/typescript6";
import { workCount } from "@karst/crypto/work";
import { recordSourceParse } from "./source-parse-observer";
import { LANGUAGE_VALUE_IDENTS } from "./language-value-idents";
import {
  isComponentDeclarationNameV1,
  paramListBindingNames,
  ASSIGN_OPS,
  BINARY_OPS,
  bindingNames,
  declarationLocalNames,
  isExportableDeclaration,
  analyzeClosure,
  canonicalClosureOccurrenceKey,
  closureAnalysisEnvironmentAt,
  ambientAuthorityPolicyForTop,
  buildDeclIndex,
  COLLECTION_DECLARATION_CALLEE,
  COMPILED_HANDLER_GLOBAL_IDENT_NAMES,
  isPinnedOpenClientAmbientName,
  componentParamBindings,
  EXPR_KINDS,
  isStrictModuleReferenceName,
  jsxHandlerSite,
  LOGICAL_OPS,
  PLATFORM_CONTROLS,
  PLATFORM_SLOT_ADMISSION,
  platformAttrSlotOf,
  platformSlotOf,
  resolvedImportLocalPredicate,
  resolveBinding,
  solidPrimitiveImportFacts,
  ARROW_COMPONENT_ATOM,
  GENERATOR_ATOM,
  ASYNC_ATOM,
  ASYNC_GENERATOR_ATOM,
  FOR_AWAIT_ATOM,
  TYPE_PARAM_CONST_ATOM,
  YIELD_DELEGATE_ATOM,
  OPTIONAL_CHAIN_ATOM,
  CONTINUOUS_CHAIN_ATOM,
  CHAIN_NON_NULL_ATOM,
  SERVER_MODULE_DIRECTIVE_ATOM,
  SERVER_MODULE_EXPORT_ATOM,
  SERVER_TIER_ATOM,
  isBindingNameAtom,
  isProjectSpecifier,
  isServerTierFunction,
  boundNamesForChildren,
  withStableScopeNodes,
  unwrapAsExpr,
  atomAt,
  childAt,
  childCount,
  forEachChild,
  mapChildren,
  nodeAtPath,
  forEachRuntimeChild,
  isRuntimeChild,
  someRuntimeChild,
  type CaptureSite,
  type BodyDeclTarget,
  type ClosureExecutorPlacement,
  type DeclIndex,
  type DeclKey,
  type NormKind,
} from "@karst/nf-core";
import {
  ArrayPattern,
  Arrow,
  Attr,
  Block,
  Call,
  ClassConstructor,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  Element,
  ExprStmt,
  ForOf,
  Fragment,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  Ident,
  ImportDecl,
  Index,
  InlineServerCallableDecl,
  InlineServerFunction,
  InterfaceDecl,
  JsxText,
  Member,
  NamespaceImportDecl,
  Param,
  ObjectPattern,
  ParamList,
  PatternDefault,
  PatternProp,
  PropRead,
  RestElement,
  RouterActionDeclaration,
  RouterQueryDeclaration,
  SideEffectImport,
  SpreadAttr,
  StrLit,
  TypeAliasDecl,
  VarDecl,
} from "@karst/nf-core/nodes";

import { canonicalClassAttributeName } from "./class-attribute-alias";
import {
  declarationNameAtomV1,
  CLASS_COMPUTED_KEY_SYMBOLS,
  enumGlobalShadowMessageV1,
  enumGlobalShadowV1,
  nestedTypeShadowMessageV1,
  enumInitializerValueV1,
  isIntrinsicJsxTagV1,
  jsxDirectiveNameV1,
  karstDbCollectionLocalsV1,
  moduleStatements,
  moduleValueDeclarationsV1,
  moduleValueReadsV1,
  routerWrapperHandleV1,
  GET_ARROW_ATOM,
  GET_FUNCTION_ATOM,
  SERVER_FUNCTIONS_PACKAGE,
  serverFunctionsGetLocalsV1,
  settledImportModeV1,
  type CatalogRecordResolverV1,
} from "@karst/nf-core";
import {
  resolutionCacheV1,
  type ResolutionCacheV1,
  type ResolutionProjectV1,
} from "@karst/nf-core";
import {
  ATOM0_NAMED_DECL_KINDS,
  collectionDeclarationCall,
  isCommitDirectiveV1,
  isModuleDirectiveNode,
} from "./decl-shape";
import { cookJsxText, decodeJsxEntities, escapeJsxText } from "./jsx-text";
import {
  canonicalizeCollectionDeclaration,
  collectionStatementFromNode,
} from "./collection-declaration";
import { classifyLiftRoot } from "./lift-root";
import { handlerValueRefusal, inertEventAttributeRefusal } from "./handler-value";
import {
  bindingNameErrorV1,
  bindingNameRefusalV1,
  platformControlImportRefusedV1,
} from "./binding-name";
import { initializerPackageCalleeV1 } from "./package-callee";
import {
  SERVER_ONLY_MARKER,
  TYPE_ONLY_IMPORT_ATOM,
  isImportTargetRefusal,
  jsxDirectiveNameV1 as jsxDirectiveName,
  sameImportTarget,
  resolveImportTarget,
  type ImportTargetRefusal,
  type ImportTargetV1,
  type ProjectPathLookup,
} from "@karst/nf-core";
import {
  createSourceBindingIndex,
  jsxHeadPath,
  refuseHydrationIslandHead,
  type SourceBindingIndex,
} from "./project-rewrites";
import type { DeclarationExportFlags, ProtoNameSpan, ProtoNode, Repair } from "./proto";
import {
  MAX_NF_DEPTH,
  NormalizeError,
  proto,
  withAuthoredSourceSpan,
  withNameSpans,
  withoutNameSpans,
  protoList,
  withSpan,
} from "./proto";
import { isReservedCapabilitySpecifier } from "./reserved-capabilities";
import { retainedSourceReferenceDisposition } from "./source-closure-facts";
import { valuePositionIdents } from "./expr-reactivity";
import {
  leadSpanned,
  lowerHeritageReference,
  lowerOverloadSignature,
  lowerTypeAnn,
  lowerTypeMember,
  paramListSpanned,
  typeParamsSpanned,
  type TypeLoweringContext,
} from "./type-lowering";
import { enforceServerOperationAdmission, failServerOperation } from "./server-operation-admission";

/**
 * TypeScript → normal form.
 * Formatting, comments, parens, literal spelling, and shorthand normalize out;
 * structure and type annotations stay. Out-of-slice syntax → KST_UNSUPPORTED_SOURCE_FORM.
 *
 * Recursion is bounded deterministically: the tree walk carries an
 * explicit depth that raises KST_SOURCE_NESTING_DEPTH_EXCEEDED at MAX_NF_DEPTH, so deep source can never
 * define semantics by the host's native stack limit (the same defect class
 * fixed for the interpreter, finding #7 → KST_EVALUATION_DEPTH_EXCEEDED). The delegated TS parser
 * (`createSourceFile`) recurses on structural nesting too and can overflow
 * *before* our walk on some shapes (deep parens/arrays, below the bound); that
 * host RangeError is re-coded to KST_SOURCE_NESTING_DEPTH_EXCEEDED rather than surfacing raw.
 */

const fail = (detail: string): never => {
  throw new NormalizeError("KST_UNSUPPORTED_SOURCE_FORM", detail, { id: "fix-parse-error" });
};

const failDepth = (): never => {
  throw new NormalizeError(
    "KST_SOURCE_NESTING_DEPTH_EXCEEDED",
    `source nesting exceeds the normal-form depth bound (${MAX_NF_DEPTH}); split the expression or reduce nesting`,
  );
};

/**
 * Candidate location of a user refusal. Offsets are zero-based UTF-16 and
 * end-exclusive; line and column are one-based. They locate the source being
 * normalized, never an accepted-source node.
 */
const candidateSpanParams = (
  sf: ts.SourceFile,
  start: number,
  end: number,
): Readonly<Record<string, number>> => {
  const { line, character } = sf.getLineAndCharacterOfPosition(start);
  return {
    candidateStart: start,
    candidateEnd: end,
    candidateLine: line + 1,
    candidateColumn: character + 1,
  };
};

/** Add a location to a user refusal. The innermost location, set first, wins. */
const locateRefusal = (
  error: unknown,
  sf: ts.SourceFile,
  node: ts.Node,
  declaration?: string,
): void => {
  if (!(error instanceof NormalizeError) || error.fault !== "user") return;
  const params = error.repair.params ?? {};
  const additions = {
    ...(params.candidateStart === undefined
      ? candidateSpanParams(sf, node.getStart(sf), node.end)
      : {}),
    ...(declaration === undefined || params.candidateDeclaration !== undefined
      ? {}
      : { candidateDeclaration: declaration }),
  };
  if (Object.keys(additions).length === 0) return;
  Object.assign(error, { repair: { ...error.repair, params: { ...params, ...additions } } });
};

/** An authored site that a project-level refusal names without holding its node. */
export type CandidateModuleSite =
  /** The binding of `imported` (`null`: the whole statement) in an import or re-export of `specifier`. */
  | Readonly<{ kind: "import"; specifier: string; imported: string | null }>
  /** As `import`, for the statement whose specifier `resolve` maps to `target` (an import node's). */
  | Readonly<{
      kind: "import-target";
      target: ImportTargetV1;
      resolve: ImportTargetResolver;
      imported: string | null;
    }>
  | Readonly<{ kind: "dynamic-import"; specifier: string }>
  /** The last import binding of `local`; a duplicate follows its first binding. */
  | Readonly<{ kind: "import-local"; local: string }>
  /** The last top-level type alias named `name`. */
  | Readonly<{ kind: "type-alias"; name: string }>
  /** The top-level declaration or import binding of `name`. */
  | Readonly<{ kind: "declaration"; name: string }>
  /** The first reference to `name` that is not a declaration or member name. */
  | Readonly<{ kind: "reference"; name: string }>
  /** The innermost node that starts at source offset `start`. */
  | Readonly<{ kind: "offset"; start: number }>;

/**
 * Whether `sf` exports (not as default) a top-level function declaration named `name` whose body
 * opens with `"use server"`.
 */
export function exportsUseServerFunctionV1(sf: ts.SourceFile, name: string): boolean {
  const declaration = sf.statements.find(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === name &&
      (ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.ExportDefault) ===
        ts.ModifierFlags.Export,
  );
  const first = declaration?.body?.statements[0];
  return (
    first !== undefined &&
    ts.isExpressionStatement(first) &&
    ts.isStringLiteral(first.expression) &&
    first.expression.text === "use server"
  );
}

/**
 * BUG-005: adds the candidate span of `site` to a user refusal raised after
 * lowering, when the raise site holds only names. An absent site adds nothing.
 */
export function locateModuleSiteRefusal(
  error: unknown,
  sf: ts.SourceFile,
  site: CandidateModuleSite,
): void {
  const node = moduleSiteNode(sf, site);
  if (node !== undefined) locateRefusal(error, sf, node);
}

function moduleSiteNode(sf: ts.SourceFile, site: CandidateModuleSite): ts.Node | undefined {
  const specifierOf = (statement: ts.Statement): string | undefined =>
    (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
    statement.moduleSpecifier !== undefined &&
    ts.isStringLiteralLike(statement.moduleSpecifier)
      ? statement.moduleSpecifier.text
      : undefined;
  /** Each binding of an import with the local it binds. */
  const importLocals = (
    statement: ts.ImportDeclaration,
  ): readonly Readonly<{ text: string; node: ts.Node }>[] => {
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    return [
      ...(clause?.name === undefined ? [] : [{ text: clause.name.text, node: clause.name }]),
      ...(bindings === undefined
        ? []
        : ts.isNamespaceImport(bindings)
          ? [{ text: bindings.name.text, node: bindings }]
          : bindings.elements.map((element) => ({ text: element.name.text, node: element }))),
    ];
  };
  switch (site.kind) {
    case "import":
    case "import-target": {
      const matches = (specifier: string): boolean => {
        if (site.kind === "import") return specifier === site.specifier;
        const resolved = site.resolve(specifier);
        const target = !isImportTargetRefusal(resolved) ? resolved : undefined;
        return target !== undefined && sameImportTarget(target, site.target);
      };
      for (const statement of sf.statements) {
        const specifier = specifierOf(statement);
        if (specifier === undefined || !matches(specifier)) continue;
        if (site.imported === null) return statement;
        if (ts.isImportDeclaration(statement)) {
          const clause = statement.importClause;
          if (site.imported === "default" && clause?.name !== undefined) return clause.name;
          const bindings = clause?.namedBindings;
          if (bindings !== undefined && ts.isNamespaceImport(bindings) && site.imported === "*")
            return bindings;
          if (bindings !== undefined && ts.isNamedImports(bindings)) {
            const element = bindings.elements.find(
              (row) => (row.propertyName ?? row.name).text === site.imported,
            );
            if (element !== undefined) return element;
          }
        } else if (ts.isExportDeclaration(statement)) {
          const clause = statement.exportClause;
          if (clause === undefined || ts.isNamespaceExport(clause)) {
            if (site.imported === "*") return statement;
            continue;
          }
          const element = clause.elements.find(
            (row) => (row.propertyName ?? row.name).text === site.imported,
          );
          if (element !== undefined) return element;
        }
      }
      return undefined;
    }
    case "dynamic-import": {
      let found: ts.Node | undefined;
      const visit = (node: ts.Node): void => {
        if (found !== undefined) return;
        if (
          ts.isCallExpression(node) &&
          node.expression.kind === ts.SyntaxKind.ImportKeyword &&
          node.arguments[0] !== undefined &&
          ts.isStringLiteralLike(node.arguments[0]) &&
          node.arguments[0].text === site.specifier
        ) {
          found = node;
          return;
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
      return found;
    }
    case "import-local":
      return sf.statements
        .flatMap((statement) => (ts.isImportDeclaration(statement) ? importLocals(statement) : []))
        .filter((local) => local.text === site.local)
        .at(-1)?.node;
    case "type-alias":
      return sf.statements
        .filter(
          (statement): statement is ts.TypeAliasDeclaration =>
            ts.isTypeAliasDeclaration(statement) && statement.name.text === site.name,
        )
        .at(-1);
    case "declaration":
      for (const statement of sf.statements) {
        if (ts.isImportDeclaration(statement)) {
          const local = importLocals(statement).find((row) => row.text === site.name);
          if (local !== undefined) return local.node;
        } else if (ts.isVariableStatement(statement)) {
          const declaration = statement.declarationList.declarations.find(
            (row) => ts.isIdentifier(row.name) && row.name.text === site.name,
          );
          if (declaration !== undefined) return declaration;
        } else if (
          (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
          statement.name?.text === site.name
        ) {
          return statement;
        }
      }
      return undefined;
    case "offset": {
      let found: ts.Node | undefined;
      const visit = (node: ts.Node): void => {
        if (node.getStart(sf) > site.start || node.end <= site.start) return;
        if (node.getStart(sf) === site.start) found = node;
        ts.forEachChild(node, visit);
      };
      ts.forEachChild(sf, visit);
      return found;
    }
    case "reference": {
      let found: ts.Node | undefined;
      const visit = (node: ts.Node): void => {
        if (found !== undefined) return;
        if (ts.isImportDeclaration(node)) return;
        if (ts.isIdentifier(node) && node.text === site.name) {
          // A directive's name reads its binding: `use:tip` locates at the whole attribute name.
          if (
            ts.isJsxNamespacedName(node.parent) &&
            node.parent.name === node &&
            node.parent.namespace.text === "use"
          ) {
            found = node.parent;
            return;
          }
          // A parent's `name` is a declared name, member name, key or attribute.
          const parent = node.parent as ts.Node & { readonly name?: ts.Node };
          const named = parent.name === node && !ts.isShorthandPropertyAssignment(parent);
          if (!named && !(ts.isQualifiedName(parent) && parent.right === node)) {
            found = node;
            return;
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
      return found;
    }
  }
}

/** The single name a module-scope statement (or one of its declarators) declares. */
const declaredName = (
  node: ts.Statement,
  declaration?: ts.VariableDeclaration,
): string | undefined => {
  if (ts.isVariableStatement(node)) {
    const declarations =
      declaration === undefined ? node.declarationList.declarations : [declaration];
    const only = declarations.length === 1 ? declarations[0]! : undefined;
    return only !== undefined && ts.isIdentifier(only.name) ? only.name.text : undefined;
  }
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node)
  ) {
    return node.name?.text;
  }
  return undefined;
};

const unsupported = (node: ts.Node, detail?: string): never => {
  const sf = node.getSourceFile();
  throw new NormalizeError(
    "KST_UNSUPPORTED_SOURCE_FORM",
    detail ?? `unsupported syntax in normal form v0.1: ${ts.SyntaxKind[node.kind]}`,
    { id: "fix-parse-error", params: candidateSpanParams(sf, node.getStart(sf), node.end) },
  );
};

/** KST_CLASS_FORM_UNSUPPORTED `reason`: a class form outside the admitted class declaration. */
type ClassFormReason =
  | "private-name"
  | "static-block"
  | "decorator"
  | "class-expression"
  | "nested-class"
  | "call-heritage"
  | "computed-key"
  | "parameter-property"
  | "auto-accessor"
  | "abstract"
  | "overload"
  | "index-signature"
  | "declare-field"
  | "optional-method"
  | "super-write"
  | "blocked-key";

/** Each KST_CLASS_FORM_UNSUPPORTED reason's refused form and its repair (`diagnostics.md`, KST_CLASS_FORM_UNSUPPORTED reason details). */
const CLASS_FORM_REPAIRS: Readonly<
  Record<ClassFormReason, readonly [form: string, repair: string]>
> = {
  "private-name": ["a `#x in o` brand check", "test `o instanceof C` instead"],
  "static-block": [
    "a static block",
    "move the statements into static field initializers or after the class",
  ],
  decorator: ["a decorator", "call the function explicitly after the declaration"],
  "class-expression": ["a class expression", "declare a named top-level class"],
  "nested-class": [
    "a class declaration below module top level",
    "move the declaration to module top level",
  ],
  "call-heritage": [
    "an extends operand that is not an identifier or member path",
    "bind the expression to a top-level const before the class and extend that name",
  ],
  "computed-key": [
    "a computed member key other than an instance `[Symbol.iterator]` or `[Symbol.asyncIterator]`",
    "use a literal key",
  ],
  "parameter-property": [
    "a constructor parameter property",
    "declare the field and assign it in the constructor",
  ],
  "auto-accessor": ["an accessor field", "write a field plus get/set"],
  abstract: ["abstract", "drop abstract and throw in the base method body"],
  overload: [
    "a bodiless constructor, private or computed-key overload signature",
    "keep only the implementation signature, typed with a union",
  ],
  "index-signature": ["an index signature", "use a Map field"],
  "declare-field": ["a declare field", "drop declare"],
  "optional-method": [
    "an optional method with a body",
    "drop the body (`m?(…): R;`) or declare an optional field `m?: (…) => R`",
  ],
  "super-write": ["a write through super", "assign this.x"],
  "blocked-key": ["a member named __proto__", "rename the member"],
};

/**
 * KST_CLASS_FORM_UNSUPPORTED: a class form outside the admitted class declaration. The span covers `node`, the
 * refused form; `member` names the class member holding it when that member has a static name.
 */
const failClassForm = (reason: ClassFormReason, node: ts.Node, member?: string): never => {
  const sf = node.getSourceFile();
  const [form, repair] = CLASS_FORM_REPAIRS[reason];
  throw new NormalizeError(
    "KST_CLASS_FORM_UNSUPPORTED",
    `class form refused (${reason}): ${form} is outside the admitted class declaration; ${repair}`,
    {
      id: "rewrite-class-form",
      params: {
        reason,
        ...(member === undefined ? {} : { member }),
        ...candidateSpanParams(sf, node.getStart(sf), node.end),
      },
    },
  );
};

/** Class member accessibility modifiers and the atom each keeps. */
interface ClassModifierTables {
  readonly accessibility: ReadonlyMap<ts.SyntaxKind, string>;
  /** The modifiers each class member kind admits. */
  readonly field: ReadonlySet<ts.SyntaxKind>;
  readonly method: ReadonlySet<ts.SyntaxKind>;
  readonly accessor: ReadonlySet<ts.SyntaxKind>;
  readonly ctor: ReadonlySet<ts.SyntaxKind>;
}
let classModifierTables: ClassModifierTables | undefined;
/**
 * Built at the first class member, not at import: reading `ts.SyntaxKind` loads TypeScript, and a
 * restart that restores its normal form imports this module without normalizing anything.
 */
const classModifiers = (): ClassModifierTables => {
  if (classModifierTables !== undefined) return classModifierTables;
  const accessibility = new Map([
    [ts.SyntaxKind.PublicKeyword, "public"],
    [ts.SyntaxKind.PrivateKeyword, "private"],
    [ts.SyntaxKind.ProtectedKeyword, "protected"],
  ]);
  const access = [...accessibility.keys()];
  const { StaticKeyword, OverrideKeyword, ReadonlyKeyword, AsyncKeyword } = ts.SyntaxKind;
  classModifierTables = Object.freeze({
    accessibility,
    field: new Set([...access, StaticKeyword, OverrideKeyword, ReadonlyKeyword]),
    method: new Set([...access, StaticKeyword, OverrideKeyword, AsyncKeyword]),
    accessor: new Set([...access, StaticKeyword, OverrideKeyword]),
    ctor: new Set(access),
  });
  return classModifierTables;
};

/** `import.meta`. */
const isImportMeta = (node: ts.Node): node is ts.MetaProperty =>
  ts.isMetaProperty(node) &&
  node.keywordToken === ts.SyntaxKind.ImportKeyword &&
  node.name.text === "meta";

/** `import.meta.env`, the one admitted `import.meta` form: it lowers to `ImportMetaEnv`. */
const isImportMetaEnv = (node: ts.Node): boolean =>
  ts.isPropertyAccessExpression(node) &&
  node.questionDotToken === undefined &&
  isImportMeta(node.expression) &&
  ts.isIdentifier(node.name) &&
  node.name.text === "env";

/** Names a module may read statically from `import.meta.env`. */
const PUBLIC_ENV_PREFIX = "PUBLIC_";

/**
 * KST_IMPORT_META_ENV_ACCESS_INVALID: a static `import.meta.env` member that is not a public name, or a write through
 * `import.meta.env`. The diagnostic names only the authored name, never a value.
 */
const failEnvAccess = (
  reason: "non-public-name" | "assignment",
  name: string | null,
  node: ts.Node,
): never => {
  const sf = node.getSourceFile();
  const read = name === null ? "import.meta.env" : `import.meta.env.${name}`;
  throw new NormalizeError(
    "KST_IMPORT_META_ENV_ACCESS_INVALID",
    reason === "non-public-name"
      ? `${read} reads a non-public name: import.meta.env serves only names that start with ` +
          `${PUBLIC_ENV_PREFIX}. Rename the variable to start with ${PUBLIC_ENV_PREFIX} when its value may be ` +
          `public, or read process.env.${name} in server code`
      : `${read} is read-only: an assignment or update cannot target import.meta.env or its members`,
    {
      id: "use-public-env-name",
      params: { name, reason, ...candidateSpanParams(sf, node.getStart(sf), node.end) },
    },
  );
};

/** Refuses a static `import.meta.env` member `name` that is not public (KST_IMPORT_META_ENV_ACCESS_INVALID). */
const admitEnvMemberName = (name: string, node: ts.Node): void => {
  if (!name.startsWith(PUBLIC_ENV_PREFIX)) failEnvAccess("non-public-name", name, node);
};

/** As {@link admitEnvMemberName} for a computed key, when the key is a string literal. */
const admitEnvIndexKey = (key: ProtoNode, node: ts.Node): void => {
  if (StrLit.is(key)) admitEnvMemberName(StrLit.value(key), node);
};

/** `value` is `import.meta.env`, through type assertions and non-null wrappers. */
const isEnvValue = (value: ProtoNode): boolean => unwrapAsExpr(value).kind === "ImportMetaEnv";

/**
 * Refuses each non-public static key that the binding `name` destructures from `value` when
 * `value` is `import.meta.env` (`const { PUBLIC_A } = import.meta.env`, a parameter or pattern
 * default).
 */
const admitEnvPatternKeys = (name: ts.BindingName, value: ProtoNode): void => {
  if (!ts.isObjectBindingPattern(name) || !isEnvValue(value)) return;
  for (const element of name.elements) {
    if (element.dotDotDotToken !== undefined) continue;
    const key = element.propertyName ?? element.name;
    if (ts.isIdentifier(key) || ts.isStringLiteral(key)) admitEnvMemberName(key.text, element);
  }
};

/**
 * An `await` outside an async function or a `yield` outside a generator function. At module top
 * level, module evaluation is synchronous on every executor and is no generator body. In any other
 * function the word is no keyword: printed, `await <b />` does not parse and `await (x)` reads as
 * a call.
 */
const failMisplacedSuspension = (keyword: "await" | "yield", inFunction: boolean): never =>
  fail(
    keyword === "await"
      ? inFunction
        ? "an await outside an async function is outside the normal form: `await` is a keyword " +
          "only in an async body. Mark the enclosing function `async`, or move the await into an " +
          "async function."
        : "a module top-level await is outside the normal form: module evaluation is synchronous. " +
          "Move the await into an async function."
      : inFunction
        ? "a yield outside a generator function is outside the normal form: `yield` is a keyword " +
          "only in a generator body. Make the enclosing function a generator (`function*`), or " +
          "move the yield into one."
        : "a module top-level yield is outside the normal form: only a generator body may yield. " +
          "Move the yield into a `function*`.",
  );

/** Named-only module surface: default and project namespace/star → KST_IMPORT_EXPORT_FORM_UNSUPPORTED. */
const failNamedOnly = (detail: string): never => {
  throw new NormalizeError("KST_IMPORT_EXPORT_FORM_UNSUPPORTED", detail, { id: "use-named" });
};

/**
 * Component definition grammar refusal (KST_COMPONENT_DECLARATION_FORM_INVALID, fault user). A component owns
 * one complete ordinary Block. Parameter/declared-return shape, duplicate or
 * colliding body names, exported body declarations, and named-handler
 * shape/order fail here. The exact installed-Solid verdict owns inferred result
 * validity; early, multiple, bare, absent, scalar, element and fragment returns
 * are all structurally retained here. Syntax outside the normal-form slice keeps
 * its earlier code.
 * The component-shape failures above steer with `use-component-body`.
 */
const failComponentBody = (
  detail: string,
  repair: Repair = { id: "use-component-body" },
): never => {
  throw new NormalizeError("KST_COMPONENT_DECLARATION_FORM_INVALID", detail, repair);
};

const failComponentUseBeforeInit = (name: string): never =>
  failComponentBody(
    `component body declaration \`${name}\` is used before it is declared; move its declaration above this one`,
  );

const NATIVE_SOLID_GETTER_EXPORTS: ReadonlySet<string> = new Set([
  "createSignal",
  "createOptimistic",
  "createMemo",
]);

type NativePackageExport = {
  readonly packageName: string;
  readonly exportName: string;
};

type EvalTime = "eager" | "deferred";

type AuthoredValueImport = {
  readonly local: string;
  readonly imported: string;
  readonly specifier: string;
};

const protoModuleImports = new WeakMap<ProtoNode, readonly AuthoredValueImport[]>();

function authoredValueImports(sourceFile: ts.SourceFile): AuthoredValueImport[] {
  const out: AuthoredValueImport[] = [];
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue;
    }
    const specifier = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    if (clause === undefined || clause.isTypeOnly === true) continue;
    const named = clause.namedBindings;
    if (named === undefined) continue;
    if (ts.isNamespaceImport(named)) {
      out.push({ local: named.name.text, imported: "*", specifier });
      continue;
    }
    if (!ts.isNamedImports(named)) continue;
    for (const element of named.elements) {
      if (element.isTypeOnly) continue;
      out.push({
        local: element.name.text,
        imported: (element.propertyName ?? element.name).text,
        specifier,
      });
    }
  }
  return out;
}

function unwrapTsValueExpr(expr: ts.Expression): ts.Expression {
  let current = expr;
  for (;;) {
    if (ts.isParenthesizedExpression(current)) {
      current = current.expression;
      continue;
    }
    if (
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression(current)
    ) {
      current = current.expression;
      continue;
    }
    return current;
  }
}

function unwrapProtoExpr(node: ProtoNode | undefined): ProtoNode | undefined {
  return node === undefined ? undefined : unwrapAsExpr(node);
}

/** The declared name of an `ATOM0_NAMED_DECL_KINDS` statement (`function f`, `component C`). */
function atom0DeclName(statement: ProtoNode): string | undefined {
  return ATOM0_NAMED_DECL_KINDS.has(statement.kind)
    ? declarationLocalNames(statement)[0]
    : undefined;
}

function tsBindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  const names: string[] = [];
  const walk = (pattern: ts.BindingPattern): void => {
    for (const element of pattern.elements) {
      if (ts.isOmittedExpression(element) || !ts.isBindingElement(element)) continue;
      if (ts.isIdentifier(element.name)) names.push(element.name.text);
      else walk(element.name);
    }
  };
  walk(name);
  return names;
}

function tsFunctionLike(
  expr: ts.Expression | undefined,
): ts.ArrowFunction | ts.FunctionExpression | undefined {
  if (expr === undefined) return undefined;
  const inner = unwrapTsValueExpr(expr);
  return ts.isArrowFunction(inner) || ts.isFunctionExpression(inner) ? inner : undefined;
}

function tsIsSyncZeroParameter(
  fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration,
): boolean {
  if (fn.parameters.length !== 0) return false;
  if ("asteriskToken" in fn && fn.asteriskToken !== undefined) return false;
  return fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) !== true;
}

function tsPropertyKey(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function tsBoolFlag(expr: ts.Expression): "true" | "false" | "other" {
  const inner = unwrapTsValueExpr(expr);
  if (inner.kind === ts.SyntaxKind.TrueKeyword) return "true";
  if (inner.kind === ts.SyntaxKind.FalseKeyword) return "false";
  return "other";
}

/**
 * A native callback is deferred only when a listed flag is a proven literal
 * `true` on an object literal. Spread, getters, shorthand, computed keys,
 * factories, and referenced options stay potentially eager and must not
 * suppress TDZ.
 */
function tsOptionsProvenFlag(
  options: ts.Expression | undefined,
  flags: readonly string[],
): boolean {
  if (options === undefined) return false;
  const inner = unwrapTsValueExpr(options);
  if (!ts.isObjectLiteralExpression(inner)) return false;
  const seen = new Map<string, boolean>();
  for (const property of inner.properties) {
    if (ts.isSpreadAssignment(property)) {
      seen.clear();
      continue;
    }
    if (
      ts.isShorthandPropertyAssignment(property) ||
      ts.isGetAccessorDeclaration(property) ||
      ts.isSetAccessorDeclaration(property) ||
      ts.isMethodDeclaration(property)
    ) {
      const key = tsPropertyKey(property.name);
      if (key === undefined) return false;
      if (flags.includes(key)) return false;
      continue;
    }
    if (!ts.isPropertyAssignment(property)) return false;
    const key = tsPropertyKey(property.name);
    if (key === undefined) return false;
    if (!flags.includes(key)) continue;
    const value = tsBoolFlag(property.initializer);
    if (value === "other") return false;
    seen.set(key, value === "true");
  }
  return flags.some((flag) => seen.get(flag) === true);
}

/** One project module during lowering: its proto and its authored value imports. */
export interface ProtoProjectFile {
  readonly path: string;
  readonly module: ProtoNode;
  readonly imports: readonly ImportBinding[];
}

/** Value resolution over one set of protos, one cache for the pass (the protos are not mutated). */
interface ProtoResolution {
  readonly project: ResolutionProjectV1<ProtoNode>;
  readonly cache: ResolutionCacheV1;
}

function protoResolution(files: readonly ProtoProjectFile[]): ProtoResolution {
  const modules = new Map(files.map((file) => [file.path, file.module]));
  return { project: { moduleAt: (path) => modules.get(path) }, cache: resolutionCacheV1() };
}

/** The package export the initializer call of `declaration` (a statement of `filePath`) names. */
function nativeCalleeIdentity(
  resolution: ProtoResolution,
  filePath: string,
  declaration: ProtoNode,
): NativePackageExport | undefined {
  const identity = initializerPackageCalleeV1(resolution.project, filePath, declaration, {
    cache: resolution.cache,
  });
  return identity?.export === undefined
    ? undefined
    : { packageName: identity.package, exportName: identity.export };
}

function nativeReadableNamesIn(
  declarations: readonly ProtoNode[],
  modulePath: string,
  resolution: ProtoResolution,
): ReadonlySet<string> {
  const names = new Set<string>();
  for (const declaration of declarations) {
    if (!VarDecl.is(declaration)) continue;
    const initializer = unwrapProtoExpr(VarDecl.init(declaration));
    // Split kind: a CollectionDecl initializer fails `Call.is` (it has no callee to name a package export).
    if (initializer === undefined || !Call.is(initializer)) continue;
    const identity = nativeCalleeIdentity(resolution, modulePath, declaration);
    if (
      identity?.packageName !== "solid-js" ||
      !NATIVE_SOLID_GETTER_EXPORTS.has(identity.exportName)
    ) {
      continue;
    }
    const target = VarDecl.target(declaration);
    if (identity.exportName === "createMemo") {
      if (Ident.is(target)) names.add(Ident.name(target));
      continue;
    }
    if (!ArrayPattern.is(target) || ArrayPattern.elementCount(target) === 0) continue;
    const getter = ArrayPattern.element(target, 0);
    if (Ident.is(getter)) names.add(Ident.name(getter));
  }
  return names;
}

/**
 * What the component-body timing walk knows about a value: the package export or namespace it
 * names, the function it holds, and the facts of its fields and items. The walk uses them to follow
 * eager calls into helper functions and Solid callbacks.
 */
type ValueFacts = {
  identity?: NativePackageExport;
  namespace?: string;
  fields?: Map<string, ValueFacts>;
  items?: ValueFacts[];
  fn?: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration;
};

const EMPTY_VALUE_FACTS: ValueFacts = {};

function isJsxEventAttrName(name: string): boolean {
  return /^on[A-Z]/.test(name);
}

function mergeValueFacts(left: ValueFacts, right: ValueFacts): ValueFacts {
  let fields: Map<string, ValueFacts> | undefined;
  if (left.fields !== undefined || right.fields !== undefined) {
    fields = new Map(left.fields);
    for (const [key, value] of right.fields ?? []) {
      const existing = fields.get(key);
      fields.set(key, existing === undefined ? value : mergeValueFacts(existing, value));
    }
  }
  let items: ValueFacts[] | undefined;
  if (
    left.items !== undefined &&
    right.items !== undefined &&
    left.items.length === right.items.length
  ) {
    items = left.items.map((item, index) => mergeValueFacts(item, right.items![index]!));
  }
  const fn = left.fn !== undefined && left.fn === right.fn ? left.fn : undefined;
  const identity =
    left.identity !== undefined &&
    right.identity !== undefined &&
    left.identity.packageName === right.identity.packageName &&
    left.identity.exportName === right.identity.exportName
      ? left.identity
      : undefined;
  const namespace =
    left.namespace !== undefined && left.namespace === right.namespace ? left.namespace : undefined;
  if (
    fields === undefined &&
    items === undefined &&
    fn === undefined &&
    identity === undefined &&
    namespace === undefined
  ) {
    return EMPTY_VALUE_FACTS;
  }
  return {
    ...(identity === undefined ? {} : { identity }),
    ...(namespace === undefined ? {} : { namespace }),
    ...(fields === undefined ? {} : { fields }),
    ...(items === undefined ? {} : { items }),
    ...(fn === undefined ? {} : { fn }),
  };
}

type LexicalBinding = {
  kind: "param" | "var" | "let" | "const" | "function" | "import";
  initialized: boolean;
  facts: ValueFacts;
};

type LexicalScope = {
  readonly parent: LexicalScope | null;
  readonly bindings: Map<string, LexicalBinding>;
  readonly componentLocal: boolean;
};

type NativeLexicalAnalysis = {
  readonly enforceComponentBody: (body: ts.ConciseBody, paramLocals: readonly string[]) => void;
};

function importFacts(imports: readonly AuthoredValueImport[], local: string): ValueFacts {
  const matches = imports.filter((binding) => binding.local === local);
  if (matches.length !== 1) return {};
  const binding = matches[0]!;
  return binding.imported === "*"
    ? { namespace: binding.specifier }
    : { identity: { packageName: binding.specifier, exportName: binding.imported } };
}

function moduleScopeFromImports(imports: readonly AuthoredValueImport[]): LexicalScope {
  const scope: LexicalScope = { parent: null, bindings: new Map(), componentLocal: false };
  for (const binding of imports) {
    scope.bindings.set(binding.local, {
      kind: "import",
      initialized: true,
      facts: importFacts(imports, binding.local),
    });
  }
  return scope;
}

type FunctionLike =
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.FunctionDeclaration
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration;

/** What a name resolved to outside a callee walk: the binding and its state, or no binding. */
type OutsideRead =
  | {
      readonly binding: LexicalBinding;
      readonly facts: ValueFacts;
      readonly initialized: boolean;
    }
  | undefined;

/** A callee walk: its key and what it read from outside itself. */
type CalleeWalk = {
  readonly fn: FunctionLike;
  readonly evalTime: EvalTime;
  readonly componentLocal: boolean;
  readonly args: readonly (ValueFacts | undefined)[];
  readonly reads: Map<string, OutsideRead>;
  /** Each function the walk tried to enter, and whether it was in progress outside the walk. */
  readonly entered: Map<ts.Node, boolean>;
  /** False once the walk assigned a binding outside itself or mutated a fact object. */
  pure: boolean;
  /** The count of fact-object mutations when the walk completed. */
  factMutations: number;
};

/** Argument facts match by identity; two facts that state nothing are interchangeable. */
function sameArgumentFacts(
  left: readonly (ValueFacts | undefined)[],
  right: readonly (ValueFacts | undefined)[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((facts, index) => {
    const other = right[index];
    return (
      facts === other ||
      (facts !== undefined &&
        other !== undefined &&
        Object.keys(facts).length === 0 &&
        Object.keys(other).length === 0)
    );
  });
}

function createNativeLexicalAnalysis(
  imports: readonly AuthoredValueImport[],
): NativeLexicalAnalysis {
  const emptyFacts: ValueFacts = EMPTY_VALUE_FACTS;
  /** The functions being walked, each with the serial it was entered at. */
  const visitingFns = new Map<ts.Node, number>();
  let entrySerial = 0;

  const walk = (start: LexicalScope, root: ts.Node, time: EvalTime): void => {
    let current = start;
    const seenFns = new Set<ts.Node>();

    // A call reuses a completed walk of the same function when everything that walk read from
    // outside itself is unchanged; walking the callee at every call path is exponential in helper
    // call depth (docs/specs/dialect.md#decisions).
    type Frame = {
      readonly walk: CalleeWalk;
      readonly outer: LexicalScope;
      readonly serial: number;
    };
    const frames: Frame[] = [];
    const completed = new Map<ts.Node, CalleeWalk[]>();
    let factMutations = 0;

    /**
     * Resolves `name` from the current scope. Each walk in progress that the binding lies outside
     * of records the read, or, for a write, becomes impure.
     */
    const lookup = (
      name: string,
      write = false,
    ): { readonly binding: LexicalBinding; readonly scope: LexicalScope } | undefined => {
      let outsideFrom = frames.length;
      let scope: LexicalScope | null = current;
      let found: { readonly binding: LexicalBinding; readonly scope: LexicalScope } | undefined;
      while (scope !== null) {
        while (outsideFrom > 0 && frames[outsideFrom - 1]!.outer === scope) outsideFrom -= 1;
        const binding = scope.bindings.get(name);
        if (binding !== undefined) {
          found = { binding, scope };
          break;
        }
        scope = scope.parent;
      }
      if (found === undefined) outsideFrom = 0;
      for (let index = outsideFrom; index < frames.length; index += 1) {
        const walk = frames[index]!.walk;
        if (write) walk.pure = false;
        else if (!walk.reads.has(name)) {
          walk.reads.set(
            name,
            found === undefined
              ? undefined
              : {
                  binding: found.binding,
                  facts: found.binding.facts,
                  initialized: found.binding.initialized,
                },
          );
        }
      }
      return found;
    };

    /** A fact object reachable from outside a walk changes: no completed walk is reused after it. */
    const mutateFacts = (): void => {
      factMutations += 1;
      for (const frame of frames) frame.walk.pure = false;
    };

    const noteEntry = (fn: ts.Node): void => {
      const serial = visitingFns.get(fn);
      for (const frame of frames) {
        if (!frame.walk.entered.has(fn)) {
          frame.walk.entered.set(fn, serial !== undefined && serial < frame.serial);
        }
      }
    };

    const reusableWalk = (
      fn: ts.Node,
      evalTime: EvalTime,
      args: readonly (ValueFacts | undefined)[],
    ): CalleeWalk | undefined => {
      const candidates = completed.get(fn);
      if (candidates === undefined) return undefined;
      candidates: for (const walk of candidates) {
        if (
          walk.evalTime !== evalTime ||
          walk.componentLocal !== current.componentLocal ||
          walk.factMutations !== factMutations ||
          !sameArgumentFacts(walk.args, args)
        ) {
          continue;
        }
        for (const [name, read] of walk.reads) {
          const binding = lookup(name)?.binding;
          if (
            read === undefined
              ? binding !== undefined
              : binding !== read.binding ||
                binding.facts !== read.facts ||
                binding.initialized !== read.initialized
          ) {
            continue candidates;
          }
        }
        for (const [entered, outside] of walk.entered) {
          noteEntry(entered);
          if (visitingFns.has(entered) !== outside) continue candidates;
        }
        return walk;
      }
      return undefined;
    };

    const declareNames = (
      names: readonly string[],
      kind: LexicalBinding["kind"],
      initialized: boolean,
      facts: ValueFacts = emptyFacts,
    ): void => {
      for (const name of names) {
        current.bindings.set(name, { kind, initialized, facts });
      }
    };

    const declareStatements = (statements: readonly ts.Statement[]): void => {
      for (const statement of statements) {
        if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
          declareNames([statement.name.text], "function", true, { fn: statement });
          continue;
        }
        if (!ts.isVariableStatement(statement)) continue;
        const flags = statement.declarationList.flags;
        const isConst = (flags & ts.NodeFlags.Const) !== 0;
        const isLet = (flags & ts.NodeFlags.Let) !== 0;
        const kind: LexicalBinding["kind"] = isConst ? "const" : isLet ? "let" : "var";
        for (const declaration of statement.declarationList.declarations) {
          declareNames(tsBindingNames(declaration.name), kind, kind === "var");
        }
      }
    };

    const declareBlockBindings = (block: ts.Block): void => {
      declareStatements(block.statements);
    };

    const resolveFacts = (expr: ts.Expression): ValueFacts => {
      const inner = unwrapTsValueExpr(expr);
      if (ts.isIdentifier(inner)) {
        const found = lookup(inner.text);
        if (found !== undefined)
          return found.binding.initialized ? found.binding.facts : emptyFacts;
        return importFacts(imports, inner.text);
      }
      if (ts.isPropertyAccessExpression(inner)) {
        const object = resolveFacts(inner.expression);
        if (object.namespace !== undefined) {
          return { identity: { packageName: object.namespace, exportName: inner.name.text } };
        }
        return object.fields?.get(inner.name.text) ?? emptyFacts;
      }
      if (ts.isElementAccessExpression(inner) && inner.argumentExpression !== undefined) {
        const object = resolveFacts(inner.expression);
        const keyExpr = unwrapTsValueExpr(inner.argumentExpression);
        const key =
          ts.isStringLiteral(keyExpr) || ts.isNumericLiteral(keyExpr)
            ? keyExpr.text
            : ts.isIdentifier(keyExpr)
              ? keyExpr.text
              : undefined;
        if (key === undefined) return emptyFacts;
        if (object.namespace !== undefined && ts.isStringLiteral(keyExpr)) {
          return { identity: { packageName: object.namespace, exportName: key } };
        }
        if (object.items !== undefined) {
          const index = Number(key);
          if (Number.isInteger(index) && index >= 0 && ts.isNumericLiteral(keyExpr)) {
            return object.items[index] ?? emptyFacts;
          }
        }
        return object.fields?.get(key) ?? emptyFacts;
      }
      const fn = tsFunctionLike(inner);
      if (fn !== undefined) return { fn };
      if (ts.isObjectLiteralExpression(inner)) {
        const fields = new Map<string, ValueFacts>();
        for (const property of inner.properties) {
          if (ts.isSpreadAssignment(property)) {
            const spread = resolveFacts(property.expression);
            if (spread.fields !== undefined) {
              for (const [key, value] of spread.fields) fields.set(key, value);
            }
            continue;
          }
          if (ts.isShorthandPropertyAssignment(property)) {
            fields.set(property.name.text, resolveFacts(property.name));
            continue;
          }
          if (ts.isMethodDeclaration(property)) {
            const key = tsPropertyKey(property.name);
            if (key !== undefined) fields.set(key, { fn: property });
            continue;
          }
          if (!ts.isPropertyAssignment(property)) continue;
          const key = tsPropertyKey(property.name);
          if (key === undefined) continue;
          fields.set(key, resolveFacts(property.initializer));
        }
        return { fields };
      }
      if (ts.isArrayLiteralExpression(inner)) {
        const items: ValueFacts[] = [];
        let unknownTail = false;
        for (const element of inner.elements) {
          if (ts.isOmittedExpression(element)) {
            if (!unknownTail) items.push(emptyFacts);
            continue;
          }
          if (ts.isSpreadElement(element)) {
            const spread = resolveFacts(element.expression);
            if (spread.items !== undefined) {
              if (!unknownTail) items.push(...spread.items);
              continue;
            }
            unknownTail = true;
            continue;
          }
          if (!unknownTail) items.push(resolveFacts(element));
        }
        return unknownTail && items.length === 0 ? emptyFacts : { items };
      }
      if (ts.isConditionalExpression(inner)) {
        return mergeValueFacts(resolveFacts(inner.whenTrue), resolveFacts(inner.whenFalse));
      }
      if (
        ts.isBinaryExpression(inner) &&
        (inner.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
          inner.operatorToken.kind === ts.SyntaxKind.BarBarToken)
      ) {
        return mergeValueFacts(resolveFacts(inner.left), resolveFacts(inner.right));
      }
      if (ts.isCallExpression(inner)) return callResultFacts(inner);
      return emptyFacts;
    };

    const functionReturnCache = new WeakMap<
      ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration,
      ValueFacts
    >();
    const takeReturnFacts = (returned: ValueFacts, syncZero: boolean): ValueFacts => {
      if (returned.fields !== undefined || returned.items !== undefined) return returned;
      if (
        syncZero &&
        (returned.identity !== undefined ||
          returned.namespace !== undefined ||
          returned.fn !== undefined)
      ) {
        return returned;
      }
      return emptyFacts;
    };

    const functionReturnFacts = (
      fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration,
    ): ValueFacts => {
      const cached = functionReturnCache.get(fn);
      if (cached !== undefined) return cached;
      if (seenFns.has(fn)) return emptyFacts;
      seenFns.add(fn);
      let facts = emptyFacts;
      const previous = current;
      try {
        if (fn.body === undefined) return emptyFacts;
        const syncZero = tsIsSyncZeroParameter(fn);
        if (syncZero) {
          const bodyScope: LexicalScope = {
            parent: current,
            bindings: new Map(),
            componentLocal: current.componentLocal,
          };
          current = bodyScope;
        }
        if (!ts.isBlock(fn.body)) {
          facts = takeReturnFacts(resolveFacts(fn.body), syncZero);
        } else {
          if (syncZero) declareBlockBindings(fn.body);
          for (const statement of fn.body.statements) {
            if (syncZero && ts.isVariableStatement(statement)) {
              for (const declaration of statement.declarationList.declarations) {
                if (!ts.isIdentifier(declaration.name)) continue;
                const binding = current.bindings.get(declaration.name.text);
                if (binding === undefined) continue;
                binding.facts =
                  declaration.initializer === undefined
                    ? emptyFacts
                    : resolveFacts(declaration.initializer);
                binding.initialized = true;
              }
            }
            if (ts.isReturnStatement(statement) && statement.expression !== undefined) {
              const returned = takeReturnFacts(resolveFacts(statement.expression), syncZero);
              if (returned !== emptyFacts) facts = returned;
            }
          }
        }
      } finally {
        current = previous;
        seenFns.delete(fn);
        functionReturnCache.set(fn, facts);
      }
      return facts;
    };

    const callResultFacts = (call: ts.CallExpression): ValueFacts => {
      const callee = resolveFacts(call.expression);
      if (callee.fn !== undefined) return functionReturnFacts(callee.fn);
      return emptyFacts;
    };

    const assignToTarget = (target: ts.Expression, facts: ValueFacts): void => {
      const inner = unwrapTsValueExpr(target);
      if (ts.isIdentifier(inner)) {
        const found = lookup(inner.text, true);
        if (found !== undefined) {
          found.binding.facts = facts;
        }
        return;
      }
      if (ts.isPropertyAccessExpression(inner) && ts.isIdentifier(inner.name)) {
        const object = resolveFacts(inner.expression);
        if (object.fields !== undefined) {
          mutateFacts();
          object.fields.set(inner.name.text, facts);
        }
        return;
      }
      if (ts.isElementAccessExpression(inner) && inner.argumentExpression !== undefined) {
        const object = resolveFacts(inner.expression);
        const keyExpr = unwrapTsValueExpr(inner.argumentExpression);
        if (ts.isNumericLiteral(keyExpr) && object.items !== undefined) {
          const index = Number(keyExpr.text);
          if (Number.isInteger(index) && index >= 0 && index < object.items.length) {
            mutateFacts();
            object.items[index] = facts;
          }
        } else if (
          (ts.isStringLiteral(keyExpr) ||
            ts.isNumericLiteral(keyExpr) ||
            ts.isIdentifier(keyExpr)) &&
          object.fields !== undefined &&
          (ts.isStringLiteral(keyExpr) || ts.isNumericLiteral(keyExpr))
        ) {
          mutateFacts();
          object.fields.set(keyExpr.text, facts);
        }
      }
    };

    const assignBindingFacts = (name: ts.BindingName, facts: ValueFacts): void => {
      if (ts.isIdentifier(name)) {
        const binding = current.bindings.get(name.text);
        if (binding !== undefined) binding.facts = facts;
        return;
      }
      if (ts.isArrayBindingPattern(name)) {
        let index = 0;
        for (const element of name.elements) {
          if (ts.isOmittedExpression(element)) {
            index += 1;
            continue;
          }
          if (element.dotDotDotToken !== undefined) {
            assignBindingFacts(element.name, { items: facts.items?.slice(index) ?? [] });
            continue;
          }
          assignBindingFacts(element.name, facts.items?.[index] ?? emptyFacts);
          index += 1;
        }
        return;
      }
      if (ts.isObjectBindingPattern(name) && facts.namespace !== undefined) {
        for (const element of name.elements) {
          if (ts.isOmittedExpression(element) || !ts.isIdentifier(element.name)) continue;
          const imported =
            element.propertyName && ts.isIdentifier(element.propertyName)
              ? element.propertyName.text
              : element.name.text;
          const binding = current.bindings.get(element.name.text);
          if (binding !== undefined) {
            binding.facts = {
              identity: { packageName: facts.namespace, exportName: imported },
            };
          }
        }
        return;
      }
      if (ts.isObjectBindingPattern(name) && facts.fields !== undefined) {
        const taken = new Set<string>();
        for (const element of name.elements) {
          if (ts.isOmittedExpression(element)) continue;
          if (element.dotDotDotToken !== undefined) {
            const rest = new Map<string, ValueFacts>();
            for (const [key, value] of facts.fields) {
              if (!taken.has(key)) rest.set(key, value);
            }
            assignBindingFacts(element.name, { fields: rest });
            continue;
          }
          const key =
            element.propertyName && ts.isIdentifier(element.propertyName)
              ? element.propertyName.text
              : ts.isIdentifier(element.name)
                ? element.name.text
                : undefined;
          if (key === undefined) continue;
          taken.add(key);
          assignBindingFacts(element.name, facts.fields.get(key) ?? emptyFacts);
        }
      }
    };

    const visitIdent = (ident: ts.Identifier, evalTime: EvalTime): void => {
      const found = lookup(ident.text);
      if (
        evalTime === "eager" &&
        found !== undefined &&
        !found.binding.initialized &&
        found.scope.componentLocal
      ) {
        failComponentUseBeforeInit(ident.text);
      }
    };

    const visitFunction = (
      fn: FunctionLike,
      evalTime: EvalTime,
      argFacts: readonly (ValueFacts | undefined)[] = [],
    ): void => {
      noteEntry(fn);
      if (visitingFns.has(fn)) return;
      const reused = reusableWalk(fn, evalTime, argFacts);
      if (reused !== undefined) return;
      workCount("nf.lexical-analysis.function-walks");
      const calleeWalk: CalleeWalk = {
        fn,
        evalTime,
        componentLocal: current.componentLocal,
        args: argFacts,
        reads: new Map(),
        entered: new Map(),
        pure: true,
        factMutations: 0,
      };
      const previous = current;
      frames.push({ walk: calleeWalk, outer: current, serial: entrySerial });
      visitingFns.set(fn, entrySerial);
      entrySerial += 1;
      try {
        const paramScope: LexicalScope = {
          parent: current,
          bindings: new Map(),
          componentLocal: current.componentLocal,
        };
        current = paramScope;
        for (const parameter of fn.parameters) {
          declareNames(tsBindingNames(parameter.name), "param", false);
        }
        fn.parameters.forEach((parameter, index) => {
          const passed = argFacts[index];
          if (passed !== undefined) assignBindingFacts(parameter.name, passed);
          if (parameter.initializer !== undefined) visitExpr(parameter.initializer, evalTime);
          for (const name of tsBindingNames(parameter.name)) {
            const binding = current.bindings.get(name);
            if (binding !== undefined) binding.initialized = true;
          }
        });
        if (fn.body !== undefined) {
          if (ts.isBlock(fn.body)) {
            const bodyScope: LexicalScope = {
              parent: paramScope,
              bindings: new Map(),
              componentLocal: paramScope.componentLocal,
            };
            current = bodyScope;
            declareBlockBindings(fn.body);
            visitBlock(fn.body, evalTime);
          } else {
            visitExpr(fn.body, evalTime);
          }
        }
      } finally {
        current = previous;
        visitingFns.delete(fn);
        frames.pop();
      }
      calleeWalk.factMutations = factMutations;
      if (calleeWalk.pure) {
        // A few recent walks per function cover calls that alternate between argument sets.
        const walks = completed.get(fn) ?? [];
        walks.unshift(calleeWalk);
        if (walks.length > 4) walks.pop();
        completed.set(fn, walks);
      }
    };

    const visitNamedFunctionProps = (
      object: ts.ObjectLiteralExpression,
      keys: ReadonlySet<string>,
      evalTime: EvalTime,
    ): void => {
      for (const property of object.properties) {
        if (ts.isPropertyAssignment(property)) {
          const key = tsPropertyKey(property.name);
          if (key === undefined || !keys.has(key)) continue;
          const fn = tsFunctionLike(property.initializer);
          if (fn !== undefined) visitFunction(fn, evalTime);
          continue;
        }
        if (ts.isMethodDeclaration(property) || ts.isGetAccessorDeclaration(property)) {
          const key = tsPropertyKey(property.name);
          if (key === undefined || !keys.has(key)) continue;
          visitFunction(property, evalTime);
        }
      }
    };

    const visitOptionAccessors = (options: ts.Expression | undefined): void => {
      if (options === undefined) return;
      const inner = unwrapTsValueExpr(options);
      if (!ts.isObjectLiteralExpression(inner)) return;
      for (const property of inner.properties) {
        if (ts.isGetAccessorDeclaration(property) || ts.isMethodDeclaration(property)) {
          visitFunction(property, "eager");
        }
      }
    };

    const visitArgFn = (
      args: readonly ts.Expression[],
      index: number,
      evalTime: EvalTime,
    ): void => {
      const argument = args[index];
      if (argument === undefined) return;
      const fn = tsFunctionLike(argument);
      if (fn !== undefined) {
        visitFunction(fn, evalTime);
        return;
      }
      const facts = resolveFacts(argument);
      if (facts.fn !== undefined) visitFunction(facts.fn, evalTime);
    };

    const visitNativeCallbackBodies = (exportName: string, call: ts.CallExpression): void => {
      const args = call.arguments.filter(
        (argument): argument is ts.Expression => !ts.isSpreadElement(argument),
      );
      switch (exportName) {
        case "createEffect": {
          visitArgFn(args, 0, "eager");
          const apply = args[1] === undefined ? undefined : unwrapTsValueExpr(args[1]);
          const applyFn = tsFunctionLike(args[1]);
          if (applyFn !== undefined) visitFunction(applyFn, "deferred");
          else if (apply !== undefined && ts.isObjectLiteralExpression(apply)) {
            visitNamedFunctionProps(apply, new Set(["effect", "error"]), "deferred");
          }
          visitOptionAccessors(args[2]);
          return;
        }
        case "createRenderEffect": {
          visitArgFn(args, 0, "eager");
          const applyTime: EvalTime = tsOptionsProvenFlag(args[2], ["defer", "schedule"])
            ? "deferred"
            : "eager";
          visitArgFn(args, 1, applyTime);
          visitOptionAccessors(args[2]);
          return;
        }
        case "createMemo": {
          const evalTime: EvalTime = tsOptionsProvenFlag(args[1], ["lazy"]) ? "deferred" : "eager";
          visitArgFn(args, 0, evalTime);
          visitOptionAccessors(args[1]);
          return;
        }
        case "createSignal":
        case "createOptimistic": {
          const evalTime: EvalTime = tsOptionsProvenFlag(args[1], ["lazy"]) ? "deferred" : "eager";
          visitArgFn(args, 0, evalTime);
          visitOptionAccessors(args[1]);
          return;
        }
        case "createProjection":
        case "createRevealOrder": {
          visitArgFn(args, 0, "eager");
          visitOptionAccessors(exportName === "createProjection" ? args[2] : args[1]);
          return;
        }
        case "createStore":
        case "createOptimisticStore": {
          visitArgFn(args, 0, "eager");
          visitOptionAccessors(args[2] ?? args[1]);
          return;
        }
        case "createLoadingBoundary":
        case "createErrorBoundary": {
          visitArgFn(args, 0, "eager");
          visitArgFn(args, 1, "eager");
          visitOptionAccessors(args[2]);
          return;
        }
        case "createRoot":
        case "untrack":
          visitArgFn(args, 0, "eager");
          return;
        case "runWithOwner":
          visitArgFn(args, 1, "eager");
          return;
        case "onSettled":
        case "onCleanup":
        case "createTrackedEffect":
          visitArgFn(args, 0, "deferred");
          return;
        case "createReaction": {
          visitArgFn(args, 0, "deferred");
          const bundle = args[0] === undefined ? undefined : unwrapTsValueExpr(args[0]);
          if (bundle !== undefined && ts.isObjectLiteralExpression(bundle)) {
            visitNamedFunctionProps(bundle, new Set(["effect", "error"]), "deferred");
          }
          visitOptionAccessors(args[1]);
          return;
        }
        default:
          return;
      }
    };

    const visitCall = (call: ts.CallExpression, evalTime: EvalTime): void => {
      visitExpr(call.expression, evalTime);
      for (const argument of call.arguments) {
        if (ts.isSpreadElement(argument)) visitExpr(argument.expression, evalTime);
        else visitExpr(argument, evalTime);
      }
      const calleeFacts = resolveFacts(call.expression);
      if (evalTime === "eager" && calleeFacts.identity?.packageName === "solid-js") {
        visitNativeCallbackBodies(calleeFacts.identity.exportName, call);
        return;
      }
      const argFacts = call.arguments.map((argument) =>
        ts.isSpreadElement(argument) ? undefined : resolveFacts(argument),
      );
      if (calleeFacts.fn !== undefined) {
        visitFunction(calleeFacts.fn, evalTime, argFacts);
      } else {
        const callee = unwrapTsValueExpr(call.expression);
        if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) {
          visitFunction(callee, evalTime, argFacts);
        }
      }
      for (const argument of call.arguments) {
        if (ts.isSpreadElement(argument)) continue;
        const fn = tsFunctionLike(argument);
        if (fn !== undefined) {
          visitFunction(fn, evalTime === "eager" ? "eager" : "deferred");
        }
      }
    };

    const visitJsxTag = (tag: ts.JsxOpeningLikeElement, evalTime: EvalTime): void => {
      for (const property of tag.attributes.properties) {
        if (ts.isJsxSpreadAttribute(property)) {
          visitExpr(property.expression, evalTime);
          continue;
        }
        if (!ts.isJsxAttribute(property) || property.initializer === undefined) continue;
        const event = /^on[A-Z]/.test(property.name.getText());
        if (
          ts.isJsxExpression(property.initializer) &&
          property.initializer.expression !== undefined
        ) {
          const value = property.initializer.expression;
          const fn = tsFunctionLike(value);
          if (event && fn !== undefined) visitFunction(fn, "deferred");
          else visitExpr(value, evalTime);
        }
      }
    };

    const visitJsx = (node: ts.JsxChild, evalTime: EvalTime): void => {
      if (ts.isJsxText(node)) return;
      if (ts.isJsxExpression(node)) {
        if (node.expression !== undefined) visitExpr(node.expression, evalTime);
        return;
      }
      if (ts.isJsxFragment(node)) {
        for (const child of node.children) visitJsx(child, evalTime);
        return;
      }
      if (ts.isJsxSelfClosingElement(node)) {
        visitJsxTag(node, evalTime);
        return;
      }
      if (ts.isJsxElement(node)) {
        visitJsxTag(node.openingElement, evalTime);
        for (const child of node.children) visitJsx(child, evalTime);
      }
    };

    const visitExpr = (expr: ts.Expression, evalTime: EvalTime): void => {
      const inner = unwrapTsValueExpr(expr);
      if (ts.isIdentifier(inner)) {
        visitIdent(inner, evalTime);
        return;
      }
      if (ts.isCallExpression(inner)) {
        visitCall(inner, evalTime);
        return;
      }
      if (ts.isNewExpression(inner)) {
        if (inner.expression !== undefined) visitExpr(inner.expression, evalTime);
        for (const argument of inner.arguments ?? []) {
          if (ts.isSpreadElement(argument)) visitExpr(argument.expression, evalTime);
          else visitExpr(argument, evalTime);
        }
        return;
      }
      if (ts.isArrowFunction(inner) || ts.isFunctionExpression(inner)) {
        visitFunction(inner, "deferred");
        return;
      }
      if (ts.isPropertyAccessExpression(inner) || ts.isElementAccessExpression(inner)) {
        visitExpr(inner.expression, evalTime);
        if (ts.isElementAccessExpression(inner) && inner.argumentExpression !== undefined) {
          visitExpr(inner.argumentExpression, evalTime);
        }
        return;
      }
      if (ts.isObjectLiteralExpression(inner)) {
        for (const property of inner.properties) {
          if (ts.isSpreadAssignment(property)) visitExpr(property.expression, evalTime);
          else if (ts.isPropertyAssignment(property)) {
            if (ts.isComputedPropertyName(property.name))
              visitExpr(property.name.expression, evalTime);
            visitExpr(property.initializer, evalTime);
          } else if (ts.isShorthandPropertyAssignment(property)) {
            visitIdent(property.name, evalTime);
          } else if (ts.isMethodDeclaration(property) || ts.isGetAccessorDeclaration(property)) {
            if (ts.isComputedPropertyName(property.name))
              visitExpr(property.name.expression, evalTime);
            visitFunction(property, "deferred");
          }
        }
        return;
      }
      if (ts.isArrayLiteralExpression(inner)) {
        for (const element of inner.elements) {
          if (ts.isSpreadElement(element)) visitExpr(element.expression, evalTime);
          else if (!ts.isOmittedExpression(element)) visitExpr(element, evalTime);
        }
        return;
      }
      if (ts.isConditionalExpression(inner)) {
        visitExpr(inner.condition, evalTime);
        visitExpr(inner.whenTrue, evalTime);
        visitExpr(inner.whenFalse, evalTime);
        return;
      }
      if (ts.isBinaryExpression(inner)) {
        visitExpr(inner.left, evalTime);
        visitExpr(inner.right, evalTime);
        if (inner.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          assignToTarget(inner.left, resolveFacts(inner.right));
        }
        return;
      }
      if (ts.isPrefixUnaryExpression(inner) || ts.isPostfixUnaryExpression(inner)) {
        visitExpr(inner.operand, evalTime);
        return;
      }
      if (ts.isAwaitExpression(inner)) {
        visitExpr(inner.expression, evalTime);
        return;
      }
      if (ts.isTemplateExpression(inner)) {
        for (const span of inner.templateSpans) visitExpr(span.expression, evalTime);
        return;
      }
      if (
        ts.isParenthesizedExpression(inner) ||
        ts.isAsExpression(inner) ||
        ts.isNonNullExpression(inner)
      ) {
        visitExpr(inner.expression, evalTime);
        return;
      }
      if (ts.isJsxElement(inner) || ts.isJsxSelfClosingElement(inner) || ts.isJsxFragment(inner)) {
        visitJsx(inner, evalTime);
      }
    };

    const visitBlock = (block: ts.Block, evalTime: EvalTime): void => {
      for (const statement of block.statements) visitStatement(statement, evalTime);
    };

    const visitNested = (statement: ts.Statement, evalTime: EvalTime): void => {
      if (ts.isBlock(statement)) {
        const inner: LexicalScope = {
          parent: current,
          bindings: new Map(),
          componentLocal: current.componentLocal,
        };
        const previous = current;
        current = inner;
        declareBlockBindings(statement);
        visitBlock(statement, evalTime);
        current = previous;
        return;
      }
      visitStatement(statement, evalTime);
    };

    const visitStatement = (statement: ts.Statement, evalTime: EvalTime): void => {
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (declaration.initializer !== undefined) {
            visitExpr(declaration.initializer, evalTime);
            assignBindingFacts(declaration.name, resolveFacts(declaration.initializer));
          }
          // `let x;` ends TDZ at the statement, with the binding undefined.
          if (evalTime === "eager") {
            for (const name of tsBindingNames(declaration.name)) {
              const binding = current.bindings.get(name);
              if (binding !== undefined) binding.initialized = true;
            }
          }
        }
        return;
      }
      if (ts.isFunctionDeclaration(statement)) {
        visitFunction(statement, "deferred");
        return;
      }
      if (ts.isReturnStatement(statement) && statement.expression !== undefined) {
        visitExpr(statement.expression, evalTime);
        return;
      }
      if (ts.isExpressionStatement(statement)) {
        visitExpr(statement.expression, evalTime);
        return;
      }
      if (ts.isIfStatement(statement)) {
        visitExpr(statement.expression, evalTime);
        visitNested(statement.thenStatement, evalTime);
        if (statement.elseStatement !== undefined) visitNested(statement.elseStatement, evalTime);
        return;
      }
      if (ts.isBlock(statement)) {
        visitNested(statement, evalTime);
        return;
      }
      if (ts.isThrowStatement(statement)) {
        visitExpr(statement.expression, evalTime);
        return;
      }
      if (ts.isTryStatement(statement)) {
        visitNested(statement.tryBlock, evalTime);
        if (statement.catchClause !== undefined) {
          const catchScope: LexicalScope = {
            parent: current,
            bindings: new Map(),
            componentLocal: current.componentLocal,
          };
          const previous = current;
          current = catchScope;
          if (statement.catchClause.variableDeclaration !== undefined) {
            declareNames(
              tsBindingNames(statement.catchClause.variableDeclaration.name),
              "let",
              true,
            );
          }
          visitBlock(statement.catchClause.block, evalTime);
          current = previous;
        }
        if (statement.finallyBlock !== undefined) visitNested(statement.finallyBlock, evalTime);
        return;
      }
      if (ts.isWhileStatement(statement) || ts.isDoStatement(statement)) {
        visitExpr(statement.expression, evalTime);
        visitNested(statement.statement, evalTime);
        return;
      }
      if (ts.isForStatement(statement)) {
        const loopScope: LexicalScope = {
          parent: current,
          bindings: new Map(),
          componentLocal: current.componentLocal,
        };
        const previous = current;
        current = loopScope;
        const initializer = statement.initializer;
        if (initializer !== undefined && ts.isVariableDeclarationList(initializer)) {
          const flags = initializer.flags;
          const kind: LexicalBinding["kind"] =
            (flags & ts.NodeFlags.Const) !== 0
              ? "const"
              : (flags & ts.NodeFlags.Let) !== 0
                ? "let"
                : "var";
          for (const declaration of initializer.declarations) {
            declareNames(tsBindingNames(declaration.name), kind, kind === "var");
          }
          for (const declaration of initializer.declarations) {
            if (declaration.initializer !== undefined) {
              visitExpr(declaration.initializer, evalTime);
              assignBindingFacts(declaration.name, resolveFacts(declaration.initializer));
            }
            for (const name of tsBindingNames(declaration.name)) {
              const binding = current.bindings.get(name);
              if (binding !== undefined) binding.initialized = true;
            }
          }
        } else if (initializer !== undefined) {
          visitExpr(initializer, evalTime);
        }
        if (statement.condition !== undefined) visitExpr(statement.condition, evalTime);
        visitNested(statement.statement, evalTime);
        if (statement.incrementor !== undefined) visitExpr(statement.incrementor, evalTime);
        current = previous;
        return;
      }
      if (ts.isForOfStatement(statement) || ts.isForInStatement(statement)) {
        visitExpr(statement.expression, evalTime);
        const loopScope: LexicalScope = {
          parent: current,
          bindings: new Map(),
          componentLocal: current.componentLocal,
        };
        const previous = current;
        current = loopScope;
        const initializer = statement.initializer;
        if (ts.isVariableDeclarationList(initializer)) {
          const flags = initializer.flags;
          const isConst = (flags & ts.NodeFlags.Const) !== 0;
          const isLet = (flags & ts.NodeFlags.Let) !== 0;
          const kind: LexicalBinding["kind"] = isConst ? "const" : isLet ? "let" : "var";
          for (const declaration of initializer.declarations) {
            declareNames(tsBindingNames(declaration.name), kind, true);
            const iterated = resolveFacts(statement.expression);
            if (iterated.items !== undefined && iterated.items.length > 0) {
              let merged = iterated.items[0]!;
              for (const item of iterated.items.slice(1)) merged = mergeValueFacts(merged, item);
              assignBindingFacts(declaration.name, merged);
            }
          }
        }
        visitNested(statement.statement, evalTime);
        current = previous;
        return;
      }
      if (ts.isSwitchStatement(statement)) {
        visitExpr(statement.expression, evalTime);
        const switchScope: LexicalScope = {
          parent: current,
          bindings: new Map(),
          componentLocal: current.componentLocal,
        };
        const previous = current;
        current = switchScope;
        for (const clause of statement.caseBlock.clauses) {
          declareStatements(clause.statements);
        }
        for (const clause of statement.caseBlock.clauses) {
          if (ts.isCaseClause(clause)) visitExpr(clause.expression, evalTime);
          for (const child of clause.statements) visitStatement(child, evalTime);
        }
        current = previous;
      }
    };

    if (ts.isBlock(root)) {
      declareBlockBindings(root);
      visitBlock(root, time);
      return;
    }
    // An arrow component's expression body is its single returned value.
    if (ts.isExpression(root)) visitExpr(root, time);
  };

  return {
    enforceComponentBody: (body: ts.ConciseBody, paramLocals: readonly string[]): void => {
      const moduleScope = moduleScopeFromImports(imports);
      const paramScope: LexicalScope = {
        parent: moduleScope,
        bindings: new Map(),
        componentLocal: true,
      };
      for (const name of paramLocals) {
        paramScope.bindings.set(name, { kind: "param", initialized: true, facts: emptyFacts });
      }
      const bodyScope: LexicalScope = {
        parent: paramScope,
        bindings: new Map(),
        componentLocal: true,
      };
      walk(bodyScope, body, "eager");
    },
  };
}

function enforceComponentEvaluationTiming(
  body: ts.ConciseBody,
  paramLocals: readonly string[],
  analysis: NativeLexicalAnalysis,
): void {
  analysis.enforceComponentBody(body, paramLocals);
}

/**
 * The prop namespace in scope while lowering a `ComponentDecl` body's JSX
 * Annotated definitions read `props.<prop>.<path>`; destructured
 * definitions read `<alias>.<path>` where the alias maps back to a prop name.
 * Set around the component's complete Block. Ordinary lexical binders shadow it,
 * and inline server source suspends component context.
 */
type PropScope =
  | { readonly mode: "annotated"; readonly local: string }
  | { readonly mode: "destructured"; readonly localToProp: ReadonlyMap<string, string> };

/**
 * Prop scope a lowered `ComponentParams` establishes for tryPropRead.
 * Thin adapter over {@link componentParamBindings} (canonical structural facts — no
 * duplicated mode/alias logic).
 */
const buildPropScope = (paramsNode: ProtoNode): PropScope => {
  const cap = componentParamBindings(paramsNode);
  if (cap.mode === "annotated") {
    return { mode: "annotated", local: cap.locals[0]! };
  }
  if (cap.mode === "destructured") {
    return { mode: "destructured", localToProp: cap.aliasToProp };
  }
  return { mode: "destructured", localToProp: new Map() };
};

const unwrapParens = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) ? unwrapParens(e.expression) : e;

/**
 * If `node` (in an element position of a component body) is a prop-path read —
 * `props.<prop>.<path>` for an annotated definition, `<alias>.<path>` / bare
 * `<alias>` for a destructured one — lower it to a `PropRead` proto whose atoms
 * are `[<prop>, …path]` (the stored root is always the PROP name, so both
 * spellings lower identically modulo print form). Otherwise return `undefined`
 * so the caller keeps today's element reject (a member access on a non-prop/alias
 * root, `{someGraphFn().x}`, optional chaining, etc. — Stage-2 fence, KST_INVALID_JSX_ATTRIBUTE_OR_CHILD).
 */
const tryPropRead = (
  node: ts.Expression,
  scope: PropScope,
  shadowedLocals: ReadonlySet<string> = new Set(),
): ProtoNode | undefined => {
  let cur = unwrapParens(node);
  const parts: string[] = [];
  while (ts.isPropertyAccessExpression(cur)) {
    if (cur.questionDotToken) return undefined; // optional chaining is not admitted
    if (!ts.isIdentifier(cur.name)) return undefined; // private `#x` member names
    parts.unshift(cur.name.text);
    cur = unwrapParens(cur.expression);
  }
  if (!ts.isIdentifier(cur)) return undefined; // base is a call / index / literal — not a prop read
  const base = cur.text;
  if (shadowedLocals.has(base)) return undefined;
  if (scope.mode === "annotated") {
    // Annotated reads are rooted at the parameter's local; a bare local (no
    // member) names no prop and is not a read.
    if (base !== scope.local || parts.length === 0) return undefined;
    const [prop, ...path] = parts;
    return proto("PropRead", [prop!, ...path]);
  }
  // Destructured: the base must be a bound alias. Alias resolution takes
  // precedence over any same-named module-level binding (the alias shadows it).
  const prop = scope.localToProp.get(base);
  if (prop === undefined) return undefined;
  return proto("PropRead", [prop, ...parts]);
};

const failElement = (
  code:
    | "KST_JSX_IN_SERVER_CODE"
    | "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD"
    | "KST_UNRESOLVED_IDENTIFIER"
    | "KST_JSX_TEXT_NOT_PRINTABLE"
    | "KST_DUPLICATE_DECLARATION",
  detail: string,
  repair?: Repair,
): never => {
  throw new NormalizeError(code, detail, repair);
};

/**
 * Module directive strings a scan reads from the prologue: execution
 * placement (`nf-partition.ts`), the server/client projection, and
 * JavaScript strict mode.
 */
const MEANINGFUL_MODULE_DIRECTIVES: ReadonlySet<string> = new Set([
  "use client",
  "use esm",
  "use interpreter",
  "use relaxed",
  "use server",
  "use strict",
  "use strict-profile",
]);

/** KST_COMMIT_DIRECTIVE_INVALID: a commit directive anywhere but the directive prologue of a function body. */
function misplacedCommitDirective(text: string): NormalizeError {
  return new NormalizeError(
    "KST_COMMIT_DIRECTIVE_INVALID",
    `"${text}" must be a plain string statement in the directive prologue of an HTTP handler or server function body`,
    { id: "fix-commit-directive", params: { directive: text, reason: "misplaced" } },
  );
}

/**
 * Source normalization and structural edits share the marker placement fence.
 * A module directive scan reads every meaningful module directive; in a callable
 * only `"use server"` changes NF, so other strings stay ordinary statements.
 */
export function assertNonPrologueDirectiveV1(
  text: string,
  scope: "module" | "callable",
  bareServerMarker = true,
): void {
  if (isCommitDirectiveV1(text)) throw misplacedCommitDirective(text);
  if (scope === "callable" ? text !== "use server" : !MEANINGFUL_MODULE_DIRECTIVES.has(text))
    return;
  if (text === "use server" && bareServerMarker) {
    failServerOperation(`a ${scope} "use server" directive must be the first statement`, {
      declaration: scope === "module" ? "<module>" : "<callable>",
    });
  }
  fail(
    `"${text}" outside the ${scope} directive prologue has no effect and would print as a directive; ` +
      "move it to the directive prologue or remove it",
  );
}

/**
 * A function with a non-simple parameter list (a default, a pattern or a rest
 * parameter) cannot hold a `"use strict"` directive: that is a SyntaxError.
 * The printer writes a first-position string statement as a directive, so a
 * parenthesized or template `"use strict"` there, valid as an expression
 * statement, would print invalid JavaScript. Every spelling refuses.
 */
export function assertStrictDirectiveParametersV1(node: StrictDirectiveNodeV1): void {
  let nonSimple = false;
  let body: StrictDirectiveNodeV1 | undefined;
  if (FunctionLike.is(node)) {
    // A pattern or rest parameter (`PatternParam`) is never simple.
    nonSimple = ParamList.params(FunctionLike.params(node)).some(
      (param) => !Param.is(param) || Param.default(param) !== undefined,
    );
    body = FunctionLike.body(node);
  } else if (ComponentDecl.is(node)) {
    const params = ComponentDecl.params(node);
    // The annotated `props` form (`ComponentPropsParam`) is simple.
    nonSimple = params !== undefined && ComponentParams.is(params);
    body = ComponentDecl.body(node);
  }
  const first =
    body !== undefined && Block.is(body) && Block.statementCount(body) > 0
      ? Block.statement(body, 0)
      : undefined;
  const directive =
    first !== undefined && ExprStmt.is(first) ? ExprStmt.expression(first) : undefined;
  if (
    nonSimple &&
    directive !== undefined &&
    StrLit.is(directive) &&
    StrLit.value(directive) === "use strict"
  ) {
    fail(
      '"use strict" cannot be the first statement of a function with default, destructured or rest ' +
        "parameters: it prints as a directive, which such a function cannot have; remove it",
    );
  }
}

interface StrictDirectiveNodeV1 {
  readonly kind: NormKind;
  readonly atoms: readonly string[];
  readonly children: readonly StrictDirectiveNodeV1[];
}

/**
 * Every function and component of `node` with a `"use strict"` prologue has simple parameters.
 * Runtime-analysis walk: function bodies never sit below a type edge.
 */
export function refuseStrictDirectiveAfterNonSimpleParameters(node: ProtoNode): void {
  assertStrictDirectiveParametersV1(node);
  forEachRuntimeChild(node, refuseStrictDirectiveAfterNonSimpleParameters);
}

/**
 * HTML raw-text elements: the parser does not decode character references in
 * their text, so the printer's references would reach the page verbatim.
 */
export const RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set([
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "plaintext",
  "script",
  "style",
  "xmp",
]);

/** The installed Solid compiler's `isComponent` test on a JSX tag name. */
export const isSolidComponentTag = (tag: string): boolean =>
  (tag[0] !== undefined && tag[0].toLowerCase() !== tag[0]) ||
  tag.includes(".") ||
  /[^a-zA-Z]/.test(tag[0] ?? "");

const isOrdinaryComponentTag = (tag: string): boolean =>
  isSolidComponentTag(tag) && !PLATFORM_CONTROLS.has(tag);

/** The JSX parent of a text child: an element's tag, or `null` for a fragment. */
type JsxTextParent = Readonly<{ tag: string | null }>;

const JSX_TEXT_REPAIR_DETAIL: Readonly<Record<string, string>> = {
  "ambiguous-reference":
    'write the character itself, a numeric reference (&#NNN;), or a string expression {"..."}',
  "non-space-whitespace": 'use spaces, or a string expression such as {" "}',
  "raw-text-element": 'use a string expression {"..."} for this text',
  "split-text": "join the text runs or remove the empty expression container between them",
  "spread-content":
    'self-close the element to render the spread\'s children, or omit "children" from the spread source to render none',
};

/**
 * The KST_JSX_TEXT_NOT_PRINTABLE `spread-content` refusal normalization gives intrinsic `tag` with a spread whose
 * content renders nothing, for a checker that reads the normal form rather than source (the NF
 * operation executor's finish).
 */
export function spreadContentErrorV1(tag: string): NormalizeError {
  return new NormalizeError(
    "KST_JSX_TEXT_NOT_PRINTABLE",
    `content of <${tag}> under a spread attribute renders nothing, so the installed Solid compiler drops the spread's children; ${JSX_TEXT_REPAIR_DETAIL["spread-content"]!}`,
    { id: "rewrite-jsx-text", params: { reason: "spread-content" } },
  );
}

const failJsxText = (
  sf: ts.SourceFile,
  node: Readonly<{ pos: number; end: number }>,
  reason: string,
  detail: string,
  reference?: string,
): never =>
  failElement("KST_JSX_TEXT_NOT_PRINTABLE", `${detail}; ${JSX_TEXT_REPAIR_DETAIL[reason]!}`, {
    id: "rewrite-jsx-text",
    params: {
      reason,
      ...(reference === undefined ? {} : { reference }),
      ...candidateSpanParams(sf, node.pos, node.end),
    },
  });

/**
 * Appends one raw JSX text child as the text the installed Solid compiler
 * renders (`cookJsxText`); text that renders nothing is dropped. The printer
 * places each child on its own line, so text runs that only an empty
 * expression container (`{}` or a comment) separated must become one atom.
 * Under an intrinsic element the compiler concatenates them into one template
 * text node, so they merge; under a component or fragment it passes separate
 * strings (`children: ["a", "b"]`), so they refuse.
 */
const pushJsxText = (
  children: ProtoNode[],
  node: ts.JsxText,
  sf: ts.SourceFile,
  parent: JsxTextParent,
): void => {
  const cooked = cookJsxText(node.text);
  if (!cooked.ok) {
    return failJsxText(
      sf,
      node,
      cooked.reason,
      cooked.reason === "ambiguous-reference"
        ? `JSX text character reference ${cooked.reference!} has no single rendering in the installed Solid compiler`
        : "whitespace-only JSX text of tabs or other non-space whitespace changes the installed Solid compiler's hydration markers",
      cooked.reference,
    );
  }
  if (cooked.text === "") return;
  if (
    parent.tag !== null &&
    RAW_TEXT_ELEMENTS.has(parent.tag) &&
    (node.text.includes("&") || escapeJsxText(cooked.text) !== cooked.text)
  ) {
    return failJsxText(
      sf,
      node,
      "raw-text-element",
      `JSX text under <${parent.tag}> is not reference-decoded, so it cannot contain a character reference or print with one`,
    );
  }
  // The text's span is its characters without the white space around them, as it prints; a
  // blank text spans its start.
  const start = node.pos;
  let end = node.end;
  while (start < end && /\s/u.test(sf.text[end - 1]!)) end -= 1;
  let first = start;
  while (first < end && /\s/u.test(sf.text[first]!)) first += 1;
  const previous = children[children.length - 1];
  if (previous !== undefined && JsxText.is(previous)) {
    if (parent.tag === null || isSolidComponentTag(parent.tag)) {
      return failJsxText(
        sf,
        node,
        "split-text",
        "JSX text runs separated only by an empty expression container reach a component or fragment as separate children",
      );
    }
    children[children.length - 1] = withSpan(
      proto("JsxText", [`${JsxText.text(previous)}${cooked.text}`]),
      previous.span?.start ?? first,
      end,
    );
    return;
  }
  children.push(withSpan(proto("JsxText", [cooked.text]), first, end));
};

/** Preserve graph's KST_DUPLICATE_DECLARATION surface for declaration-index precondition faults. */
const buildCaptureDeclIndex = (modules: Parameters<typeof buildDeclIndex>[0]): DeclIndex => {
  try {
    return buildDeclIndex(modules);
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.startsWith("duplicate top-level declaration ") ||
        error.message.startsWith("duplicate exported declaration ") ||
        error.message.startsWith("duplicate import alias "))
    ) {
      return failElement("KST_DUPLICATE_DECLARATION", error.message, {
        id: "rename-declaration",
      });
    }
    throw error;
  }
};

/** Bind-arrow body violation (KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED, fault user, repair `name-this-handler`). */
const failBindArrow = (arrow: ts.ArrowFunction, detail: string): never => {
  const sf = arrow.getSourceFile();
  throw new NormalizeError("KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED", detail, {
    id: "name-this-handler",
    params: candidateSpanParams(sf, arrow.getStart(sf), arrow.end),
  });
};

/** What capture admission reads of one module's import manifest. */
interface CaptureImportFacts {
  readonly locals: ReadonlySet<string>;
  /** A local bound by a package or reserved capability import, which closures read unanalyzed. */
  readonly resolved?: (name: string) => boolean;
  readonly primitive?: NonNullable<ReturnType<typeof solidPrimitiveImportFacts>>;
}
// A manifest is immutable; an unchanged module's (a bounded derivation's outside module) is the
// same array in every derivation and for every admitted module.
const CAPTURE_IMPORT_FACTS = new WeakMap<readonly ImportBinding[], CaptureImportFacts>();
function captureImportFactsOf(imports: readonly ImportBinding[]): CaptureImportFacts {
  let facts = CAPTURE_IMPORT_FACTS.get(imports);
  if (facts !== undefined) return facts;
  const foreign = resolvedImportLocalPredicate(imports);
  const capabilityLocals = new Set(
    imports
      .filter((binding) => isReservedCapabilitySpecifier(binding.specifier))
      .map((binding) => binding.local),
  );
  const primitive = solidPrimitiveImportFacts(imports);
  facts = Object.freeze({
    locals: new Set(imports.map((binding) => binding.local)),
    ...(foreign === undefined && capabilityLocals.size === 0
      ? {}
      : {
          resolved: (name: string): boolean =>
            capabilityLocals.has(name) || foreign?.(name) === true,
        }),
    ...(primitive === undefined ? {} : { primitive }),
  });
  CAPTURE_IMPORT_FACTS.set(imports, facts);
  return facts;
}

/**
 * Source-side closure admission over exact canonical occurrences. Compiled
 * client values retain their lexical environment; genuinely projected owners
 * receive the strict capture plan from the shared analyzer.
 */
export function enforceCapturePlanAdmission(
  module: ProtoNode,
  modulePath: string,
  declIndex: DeclIndex,
  isCapabilityNamespace?: (name: string) => boolean,
  isResolvedImportLocal?: (name: string) => boolean,
  primitiveImportFacts?: ReturnType<typeof solidPrimitiveImportFacts>,
  projectFiles?: readonly Pick<ProtoProjectFile, "path" | "imports">[],
): void {
  const moduleImports = protoModuleImports.get(module) ?? [];
  const resolutionFiles = projectFiles ?? [{ path: modulePath, module, imports: moduleImports }];
  const resolvedImportsByModule = new Map<string, (name: string) => boolean>();
  const sourceImportLocalsByModule = new Map<string, ReadonlySet<string>>();
  const primitiveImportsByModule = new Map<
    string,
    NonNullable<ReturnType<typeof solidPrimitiveImportFacts>>
  >();
  for (const file of resolutionFiles) {
    const facts = captureImportFactsOf(file.imports ?? []);
    sourceImportLocalsByModule.set(file.path, facts.locals);
    if (facts.resolved !== undefined) resolvedImportsByModule.set(file.path, facts.resolved);
    if (facts.primitive !== undefined) primitiveImportsByModule.set(file.path, facts.primitive);
  }
  if (isResolvedImportLocal !== undefined) {
    const inferred = resolvedImportsByModule.get(modulePath);
    resolvedImportsByModule.set(
      modulePath,
      (name: string): boolean => isResolvedImportLocal(name) || inferred?.(name) === true,
    );
  }
  if (primitiveImportFacts !== undefined) {
    primitiveImportsByModule.set(modulePath, primitiveImportFacts);
  }
  /**
   * Where each node of the module's owner declarations is first reached: a depth-first,
   * pre-order structural walk over every child, owners in `locals` order, so the parent chain
   * of a node is the child-index path a search of each owner in turn would find first. Built
   * once, on the first `locate`: a search per closure occurrence repeated the walk for every
   * closure, and type nodes lengthened each one.
   */
  let occurrenceIndex:
    | {
        readonly owners: Map<ProtoNode, DeclKey>;
        readonly parents: Map<ProtoNode, ProtoNode>;
        readonly indexes: Map<ProtoNode, number>;
      }
    | undefined;
  const buildOccurrenceIndex = (): NonNullable<typeof occurrenceIndex> => {
    const owners = new Map<ProtoNode, DeclKey>();
    const parents = new Map<ProtoNode, ProtoNode>();
    const indexes = new Map<ProtoNode, number>();
    const locals = declIndex.locals.get(modulePath);
    // Explicit stacks, children pushed in reverse: pre-order without a host frame per level.
    const nodes: ProtoNode[] = [];
    const parentStack: ProtoNode[] = [];
    const indexStack: number[] = [];
    const pushChildren = (node: ProtoNode): void => {
      for (let index = childCount(node) - 1; index >= 0; index -= 1) {
        nodes.push(childAt(node, index));
        parentStack.push(node);
        indexStack.push(index);
      }
    };
    for (const owner of locals?.values() ?? []) {
      const record = declIndex.decls.get(owner);
      if (record === undefined) continue;
      if (declarationLocalNames(record.declaration)[0] !== owner.localName) continue;
      const root = record.declaration as ProtoNode;
      // A node reached before (another owner's root or descendant) keeps that first path.
      if (owners.has(root) || parents.has(root)) continue;
      owners.set(root, owner);
      pushChildren(root);
      while (nodes.length > 0) {
        const node = nodes.pop()!;
        const parent = parentStack.pop()!;
        const index = indexStack.pop()!;
        if (owners.has(node) || parents.has(node)) continue;
        parents.set(node, parent);
        indexes.set(node, index);
        pushChildren(node);
      }
    }
    return { owners, parents, indexes };
  };
  const locate = (
    target: ProtoNode,
  ):
    | { readonly owner: DeclKey; readonly path: readonly number[]; readonly root: ProtoNode }
    | undefined => {
    const { owners, parents, indexes } = (occurrenceIndex ??= buildOccurrenceIndex());
    const path: number[] = [];
    let node = target;
    for (;;) {
      const owner = owners.get(node);
      if (owner !== undefined) return { owner, path: path.reverse(), root: node };
      const parent = parents.get(node);
      if (parent === undefined) return undefined;
      path.push(indexes.get(node)!);
      node = parent;
    }
  };
  const placementAt = (root: ProtoNode, path: readonly number[]): ClosureExecutorPlacement => {
    let authority = ambientAuthorityPolicyForTop(root);
    let current = root;
    for (const index of path) {
      current = childAt(current, index);
      if (InlineServerCallableDecl.is(current) || InlineServerFunction.is(current)) {
        authority = "server-module-permissive";
      } else if (authority === "compiled-client-open" && current.kind === "FuncDecl") {
        authority = ambientAuthorityPolicyForTop(current);
      }
    }
    return authority === "compiled-client-open" ? "retained-source" : "projected-runtime";
  };
  const canonicalTemplateSite = (arrow: ProtoNode): string => {
    const located = locate(arrow);
    if (located === undefined) {
      throw new NormalizeError(
        "KST_INTERNAL_FAULT",
        "template closure occurrence has no canonical declaration owner",
        { id: "report-system-fault", params: { reason: "provenance-mismatch" } },
        { fault: "system" },
      );
    }
    return canonicalClosureOccurrenceKey({
      owner: located.owner,
      occurrencePath: located.path,
      role: "callable",
    });
  };
  const isNativeRouterActionTarget = (target: DeclKey): boolean => {
    const record = declIndex.decls.get(target);
    return (
      record?.declKind === "RouterClientActionDecl" || record?.declKind === "RouterServerActionDecl"
    );
  };
  const isNativeRouterQueryTarget = (target: DeclKey): boolean => {
    const record = declIndex.decls.get(target);
    return (
      record?.declKind === "RouterClientQueryDecl" || record?.declKind === "RouterServerQueryDecl"
    );
  };
  const isNativeRouterActionInvokerTarget = (target: BodyDeclTarget): boolean => {
    const component = declIndex.decls.get(target.component);
    if (component === undefined || !ComponentDecl.is(component.declaration)) return false;
    const declaration = Block.statements(ComponentDecl.body(component.declaration)).find((child) =>
      declarationLocalNames(child).includes(target.localName),
    );
    if (
      declaration === undefined ||
      !VarDecl.is(declaration) ||
      VarDecl.declKind(declaration) !== "const"
    ) {
      return false;
    }
    const declared = VarDecl.target(declaration);
    if (!Ident.is(declared) || Ident.name(declared) !== target.localName) return false;
    const initializer = VarDecl.init(declaration);
    // Split kind: a CollectionDecl is never a `useAction` call; only Call is read.
    const call = initializer !== undefined && Call.is(initializer) ? initializer : undefined;
    const callee = call === undefined ? undefined : Call.callee(call);
    const calleeName = callee !== undefined && Ident.is(callee) ? Ident.name(callee) : undefined;
    const importedUseAction =
      calleeName !== undefined
        ? (
            resolutionFiles.find((file) => file.path === target.component.modulePath)?.imports ?? []
          ).some(
            (binding) =>
              binding.local === calleeName &&
              binding.imported === "useAction" &&
              binding.specifier === "@solidjs/router",
          )
        : false;
    const calleeResolution =
      calleeName !== undefined
        ? resolveBinding(
            {
              modulePath: target.component.modulePath,
              component: target.component,
              declIndex,
            },
            calleeName,
          )
        : undefined;
    const action = call === undefined || Call.argCount(call) !== 1 ? undefined : Call.arg(call, 0);
    const actionName = action !== undefined && Ident.is(action) ? Ident.name(action) : undefined;
    if (!importedUseAction || calleeResolution?.status !== "absent" || actionName === undefined) {
      return false;
    }
    const resolution = resolveBinding(
      {
        modulePath: target.component.modulePath,
        component: target.component,
        declIndex,
        isResolvedImportLocalByModule: resolvedImportsByModule,
        solidPrimitiveImportFactsByModule: primitiveImportsByModule,
      },
      actionName,
    );
    return (
      resolution.status === "bound" &&
      !("kind" in resolution.target) &&
      isNativeRouterActionTarget(resolution.target)
    );
  };
  const closureProjectFacts = {
    retainedSourceReferenceDisposition: retainedSourceReferenceDisposition(
      sourceImportLocalsByModule,
    ),
    ...(isCapabilityNamespace === undefined ? {} : { isCapabilityNamespace }),
    ...(resolvedImportsByModule.size === 0
      ? {}
      : { isResolvedImportLocalByModule: resolvedImportsByModule }),
    ...(primitiveImportsByModule.size === 0
      ? {}
      : { solidPrimitiveImportFactsByModule: primitiveImportsByModule }),
    isNativeRouterActionTarget,
    isNativeRouterQueryTarget,
    isNativeRouterActionInvokerTarget,
  };
  const check = (
    body: ProtoNode,
    site: CaptureSite,
    position: UnresolvedIdentPosition = "attribute",
  ): void => {
    const located = locate(body);
    if (located === undefined) {
      throw new NormalizeError(
        "KST_INTERNAL_FAULT",
        "closure occurrence has no canonical declaration owner",
        { id: "report-system-fault", params: { reason: "provenance-mismatch" } },
        { fault: "system" },
      );
    }
    const result = analyzeClosure({
      occurrence: {
        owner: located.owner,
        occurrencePath: located.path,
        // FunctionLike admits both InlineServerCallableDecl and InlineServerFunction.
        role: FunctionLike.is(body) ? "callable" : "read",
      },
      environment: closureAnalysisEnvironmentAt(
        declIndex,
        site.modulePath,
        site,
        closureProjectFacts,
      ),
      placement: placementAt(located.root, located.path),
      // A client closure's verdict reads its module and its imports' export surface only, as a
      // warm derivation re-derives an importer only when an export's contract changes: a body
      // edit of an imported helper then admits or refuses as a cold derivation does (#1580).
      stopAtModuleBoundary: true,
    });
    if (result.status === "refused") {
      if (result.diagnostic.code === "KST_INLINE_HANDLER_ID_MISMATCH") {
        throw new NormalizeError(
          "KST_INTERNAL_FAULT",
          "canonical closure provenance mismatch",
          result.diagnostic.repair,
          { fault: result.diagnostic.fault },
        );
      }
      const name = result.diagnostic.name ?? "<unknown>";
      // The documented KST_UNRESOLVED_IDENTIFIER repair; its name also locates the refusal at the first reference
      // in the candidate file.
      failElement("KST_UNRESOLVED_IDENTIFIER", unresolvedElementIdentDetail(name, position), {
        id: "declare-element-reference",
        params: { name },
      });
    }
  };

  /**
   * A read-position attr value / element child owes a capture check only when
   * it is a lift root — but the other arms are not one class, and answering
   * them with a bare `return` is what let two of them through silently
   * The classification is total, so this switch is too:
   *
   * - `read-edge` / `inert` / `constant` carry no lifted body, so there is no
   *   memo recipe to admit; a value that names a binding still receives the
   *   capture check.
   * - `refuse` retains the classifier's coded refusal.
   *
   * The `default` arm is what makes "total" a COMPILER claim rather than a
   * comment: a new classification member stops building here instead of
   * silently taking the skip path.
   */
  const checkReadPositionExpr = (
    expr: ProtoNode,
    site: CaptureSite,
    elementPosition: "attribute" | "child",
  ): void => {
    const shape = classifyLiftRoot(expr);
    switch (shape.kind) {
      case "lift-root":
      case "read-edge":
      case "inert":
      case "constant": {
        // Runtime-analysis walk: references never sit below a type edge.
        const hasReference = (node: ProtoNode): boolean =>
          node.kind === "Ident" || node.kind === "PropRead" || someRuntimeChild(node, hasReference);
        if (hasReference(expr)) check(expr, site, elementPosition);
        return;
      }
      case "refuse":
        throw new NormalizeError(
          shape.code,
          `read-position expression refused at capture admission: ${shape.reason}`,
          { id: shape.repair },
        );
      default: {
        const exhaustive: never = shape;
        return exhaustive;
      }
    }
  };

  const walkElement = (
    element: ProtoNode,
    site: CaptureSite,
    templateDepth: number,
    elementPath: readonly number[],
    lexicallyBound: ReadonlySet<string>,
  ): void => {
    const enterTemplate = (arrow: ProtoNode, templateElementPath: readonly number[]): void => {
      if (!Arrow.is(arrow)) return;
      const body = Arrow.body(arrow);
      const names = [...paramListBindingNames(Arrow.params(arrow))];
      const templateSite = {
        ...site,
        templateBindings: Object.freeze([
          ...(site.templateBindings ?? []),
          { site: canonicalTemplateSite(arrow), names: Object.freeze(names) },
        ]),
      };
      const templateBound = new Set([...lexicallyBound, ...names]);
      if (body.kind === "Element" || body.kind === "Fragment") {
        check(arrow, templateSite, "child");
        walkElement(body, templateSite, templateDepth + 1, templateElementPath, templateBound);
      } else {
        check(arrow, templateSite, "child");
        walkEmbeddedRenders(body, templateBound, templateSite, templateDepth + 1);
      }
    };

    let structuralChildIndex = 0;
    const nextStructuralPath = (): readonly number[] => [...elementPath, structuralChildIndex++];
    // Runtime-analysis walks: rendered values never sit below a type edge.
    const containsRenderValue = (node: ProtoNode): boolean =>
      node.kind === "Element" ||
      node.kind === "Fragment" ||
      someRuntimeChild(node, containsRenderValue);
    const walkEmbeddedRenders = (
      node: ProtoNode,
      bound: ReadonlySet<string>,
      currentSite: CaptureSite = site,
      currentTemplateDepth = templateDepth,
    ): void => {
      if (node.kind === "Element" || node.kind === "Fragment") {
        walkElement(node, currentSite, currentTemplateDepth, nextStructuralPath(), bound);
        return;
      }
      const boundForChild = boundNamesForChildren(node, bound);
      forEachRuntimeChild(node, (child, index) => {
        // An absent field holds nothing; skip deriving the scope it would see.
        if (child.kind === "Missing") return;
        walkEmbeddedRenders(child, boundForChild(index), currentSite, currentTemplateDepth);
      });
    };
    // A Fragment has content only. The Element's structural `RefWire` target is not a
    // lift-capture expression root.
    const tag = Element.is(element) ? Element.tag(element) : "";
    const attrs = Element.is(element) ? Element.attrs(element) : [];
    const content = Element.is(element)
      ? Element.content(element)
      : Fragment.is(element)
        ? Fragment.content(element)
        : [];
    for (const child of attrs) {
      if (SpreadAttr.is(child)) {
        const operand = SpreadAttr.value(child);
        check(operand, site, "attribute");
        walkEmbeddedRenders(operand, lexicallyBound);
      } else if (Attr.is(child)) {
        const name = Attr.name(child);
        const value = Attr.value(child);
        if (/^on[A-Z]/.test(name) && value.kind === "Arrow") {
          check(
            value,
            {
              ...site,
              handlerSite: jsxHandlerSite(element, name, elementPath),
            },
            "attribute",
          );
          continue;
        }
        if (/^on[A-Z]/.test(name)) {
          check(
            value,
            {
              ...site,
              handlerSite: jsxHandlerSite(element, name, elementPath),
            },
            "attribute",
          );
          continue;
        }
        // A Solid ref is evaluated at the element in the compiled client owner
        // and may close over that owner's ordinary locals. It is not a lift root.
        if (name === "ref") {
          check(value, site, "attribute");
          continue;
        }
        if (site.component !== undefined && isOrdinaryComponentTag(tag) && value.kind === "Ident") {
          // Compiled component props keep the original callback reference.
          // Check its capture authority without treating the value as a call.
          check(value, site, "attribute");
          continue;
        }
        if (!/^on[A-Z]/.test(name)) {
          if (containsRenderValue(value)) {
            // JSX-bearing component values stay compiled values. They are not
            // retained read lifts, but every nested render still needs its own
            // element/capture checks.
            walkEmbeddedRenders(value, lexicallyBound);
          } else {
            checkReadPositionExpr(value, site, "attribute");
          }
        }
      }
    }
    for (const child of content) {
      if (child.kind === "Element" || child.kind === "Fragment") {
        walkElement(child, site, templateDepth, nextStructuralPath(), lexicallyBound);
      } else if (child.kind === "Arrow") {
        if (platformSlotOf(tag, "children")?.kind === "template") {
          enterTemplate(child, nextStructuralPath());
        } else if (containsRenderValue(child)) {
          walkEmbeddedRenders(child, lexicallyBound);
        }
      } else if (child.kind !== "JsxText") {
        if (containsRenderValue(child)) walkEmbeddedRenders(child, lexicallyBound);
        else checkReadPositionExpr(child, site, "child");
      }
    }
  };

  const walkComponentValues = (
    node: ProtoNode,
    site: CaptureSite,
    occurrencePath: readonly number[],
    lexicallyBound: ReadonlySet<string>,
  ): void => {
    if (node.kind === "Element" || node.kind === "Fragment") {
      walkElement(node, site, 0, occurrencePath, lexicallyBound);
      return;
    }
    if (FuncDecl.is(node) && !isServerTierFunction(node)) {
      check(node, site, { function: FuncDecl.name(node) });
    }
    // Runtime-analysis walk: captured values never sit below a type edge.
    const boundForChild = boundNamesForChildren(node, lexicallyBound);
    forEachRuntimeChild(node, (child, index) => {
      // An absent field holds nothing; skip deriving the scope it would see.
      if (child.kind === "Missing") return;
      walkComponentValues(child, site, [...occurrencePath, index], boundForChild(index));
    });
  };

  for (const child of moduleStatements(module)) {
    if (FuncDecl.is(child) && !isServerTierFunction(child)) {
      check(child, { modulePath }, { function: FuncDecl.name(child) });
    } else if (ComponentDecl.is(child)) {
      walkComponentValues(
        ComponentDecl.body(child),
        {
          modulePath,
          component: { modulePath, localName: ComponentDecl.name(child) },
        },
        [],
        new Set(),
      );
    }
  }
}

export interface NormalizeSourceOptions {
  /**
   * The source owner's record store: the record each root and assembly marker names by digest.
   * Text Karst synthesizes, which names no record, passes `NO_CATALOG_RECORDS_V1`.
   */
  readonly catalogRecords: CatalogRecordResolverV1;
}

/** Value-binding projection of the identity-bearing ImportDecl nodes. */
export interface ImportBinding {
  readonly local: string;
  readonly imported: string;
  readonly specifier: string;
}

/** Per-module parse result: NF proto + the lowering-local value imports, authored spelling. */
export interface ParsedModule {
  readonly proto: ProtoNode;
  readonly imports: ReadonlyArray<ImportBinding>;
}

/** Source-offset record collected during original-source parse (not hashed). */
export interface InlineServerFunctionSourceRecord {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly ownerName: string;
  readonly nodePath: readonly number[];
}

/** A span table row of a proto tree: the node at `nodePath` spans `[start, end)`. */
export interface ProtoSpanRow {
  readonly start: number;
  readonly end: number;
  readonly nodePath: readonly number[];
}

const protoInlineServerFunctionRecords = new WeakMap<
  ProtoNode,
  readonly InlineServerFunctionSourceRecord[]
>();
/** A name token of a proto node at its live path. */
export interface ProtoNameOccurrence {
  readonly nodePath: readonly number[];
  readonly atom: number;
  /** The atom the token spells, as the live node holds it. */
  readonly spelling: string;
  readonly start: number;
  readonly end: number;
  readonly role?: "closing" | "export";
}

/**
 * The span table and name tokens of `module` at their live paths, after project-level
 * non-semantic rewrites: one row per spanned node in tree order.
 */
export function collectProtoSpans(
  module: ProtoNode,
  onNameOccurrence?: (row: ProtoNameOccurrence) => void,
): readonly ProtoSpanRow[] {
  const rows: ProtoSpanRow[] = [];
  const walk = (node: ProtoNode, nodePath: readonly number[]): void => {
    // One frozen copy of the path serves every row of the node.
    let frozen: readonly number[] | undefined;
    const pathOf = (): readonly number[] => (frozen ??= Object.freeze([...nodePath]));
    const span = node.span;
    if (span !== undefined) rows.push({ start: span.start, end: span.end, nodePath: pathOf() });
    if (onNameOccurrence !== undefined && node.nameSpans !== undefined) {
      for (const name of node.nameSpans) {
        onNameOccurrence({
          nodePath: pathOf(),
          atom: name.atom,
          spelling: atomAt(node, name.atom) ?? "",
          start: name.start,
          end: name.end,
          ...(name.role === undefined ? {} : { role: name.role }),
        });
      }
    }
    // Structural walk: occurrence paths cover every child.
    forEachChild(node, (child, index) => walk(child, [...nodePath, index]));
  };
  walk(module, []);
  return rows;
}

/** Source-only records attached to a parsed Module proto. Empty on wire-built trees. */
export function inlineServerFunctionSourceRecordsOf(
  module: ProtoNode,
): readonly InlineServerFunctionSourceRecord[] {
  return protoInlineServerFunctionRecords.get(module) ?? [];
}

export type UnresolvedElementIdentRef = {
  readonly name: string;
  readonly elementPosition: "attribute" | "child";
};

/** Where an unresolved client identifier was read: a JSX attribute, a JSX child, or a named function body. */
type UnresolvedIdentPosition = "attribute" | "child" | Readonly<{ function: string }>;

function unresolvedElementIdentDetail(
  name: string,
  position: UnresolvedIdentPosition = "attribute",
): string {
  if (typeof position === "object")
    return `unresolved identifier ${name} in function ${position.function}`;
  return position === "child"
    ? `unresolved element child identifier ${name}`
    : `unresolved element attribute identifier ${name}`;
}

/** Resolves one module's authored import specifiers to their targets. */
export type ImportTargetResolver = (specifier: string) => ImportTargetV1 | ImportTargetRefusal;

/** The resolver of `modulePath`'s specifiers against the known project paths. */
export function moduleImportTargetResolver(
  modulePath: string,
  knownPaths: ProjectPathLookup,
): ImportTargetResolver {
  return (specifier) => resolveImportTarget(modulePath, specifier, knownPaths);
}

/**
 * The module path a single source (`normalizeSource`, `parseModuleToProto`) lowers and prints
 * its import targets against: a project specifier names an unresolved target relative to it.
 */
export const SINGLE_SOURCE_MODULE_PATH = "app/main.tsx";
const SINGLE_SOURCE_IMPORT_TARGETS = moduleImportTargetResolver(
  SINGLE_SOURCE_MODULE_PATH,
  new Set(),
);
/** `printModule`'s `specifiers` for single-source NF: its targets spell from `SINGLE_SOURCE_MODULE_PATH`. */
export const SINGLE_SOURCE_PRINT_SPECIFIERS = Object.freeze({
  modulePath: SINGLE_SOURCE_MODULE_PATH,
  knownPaths: new Set<string>() as ReadonlySet<string>,
});

/**
 * Copy non-identity Module sidecars across a reconstructed Module node. `inserted` names the
 * statements `to` gained (`count` of them at index `at`); a source record keyed below a later
 * statement shifts with it.
 */
export function transferModuleSourceSidecars(
  from: ProtoNode,
  to: ProtoNode,
  inserted?: { readonly at: number; readonly count: number },
): ProtoNode {
  if (from === to) return to;
  const records = protoInlineServerFunctionRecords.get(from);
  if (records !== undefined) {
    protoInlineServerFunctionRecords.set(
      to,
      inserted === undefined || inserted.count === 0
        ? records
        : Object.freeze(
            records.map((record) =>
              record.nodePath[0]! < inserted.at
                ? record
                : Object.freeze({
                    ...record,
                    nodePath: Object.freeze([
                      record.nodePath[0]! + inserted.count,
                      ...record.nodePath.slice(1),
                    ]),
                  }),
            ),
          ),
    );
  }
  const imported = protoModuleImports.get(from);
  if (imported !== undefined) protoModuleImports.set(to, imported);
  return to;
}

/**
 * Re-key `before`'s inline-server source records onto `after`, a rebuild that kept every
 * `InlineServerFunction` object but moved some (the data classification pass moves a `VarDecl`
 * initializer's call into a declaration's call slot). Each record follows its node to the node's
 * path in `after`; a record whose node `after` no longer holds is dropped.
 */
export function rekeyInlineServerFunctionRecordsV1(before: ProtoNode, after: ProtoNode): void {
  const records = protoInlineServerFunctionRecords.get(before);
  if (records === undefined || before === after) return;
  const byNode = new Map<ProtoNode, InlineServerFunctionSourceRecord>();
  for (const record of records) {
    const node = nodeAtPath(before, record.nodePath);
    if (node !== undefined) byNode.set(node, record);
  }
  const rekeyed: InlineServerFunctionSourceRecord[] = [];
  const visit = (node: ProtoNode, nodePath: readonly number[]): void => {
    const record = byNode.get(node);
    if (record !== undefined)
      rekeyed.push(Object.freeze({ ...record, nodePath: Object.freeze([...nodePath]) }));
    forEachChild(node, (child, index) => visit(child, [...nodePath, index]));
  };
  visit(after, []);
  if (rekeyed.length === 0) protoInlineServerFunctionRecords.delete(after);
  else protoInlineServerFunctionRecords.set(after, Object.freeze(rekeyed));
}

/**
 * Project-only parse result: public parse surfaces stay strict KST_UNRESOLVED_IDENTIFIER; only
 * `parseModuleToProtoForProject` (not re-exported from the package index) defers
 * unresolved element-attr Idents for project resolution after import/export context.
 */
export interface ProjectParsedModule {
  readonly proto: ProtoNode;
  readonly imports: ReadonlyArray<ImportBinding>;
  /** Non-`id` element Ident names not in local decl/id namespace. */
  readonly unresolvedElementAttrRefs: ReadonlyArray<UnresolvedElementIdentRef>;
  /** `import("…")` types whose target is unresolved. */
  readonly unresolvedImportTypes: ReadonlyArray<UnresolvedImportTypeV1>;
}

/** An `import("…")` type naming no project module, with its source site and any twin candidates. */
export interface UnresolvedImportTypeV1 {
  readonly specifier: string;
  readonly params: Readonly<Record<string, number>>;
}

/** Package-local operand placement context, projected from the destination NF. */
export interface OperandNormalizationContext {
  readonly roots: readonly (ts.Statement | ts.Expression)[];
  readonly form: "statement" | "expression" | "jsx";
  readonly imports: readonly ImportBinding[];
  readonly component: boolean;
  readonly componentValues: boolean;
  readonly componentParams?: ProtoNode;
  readonly shadowedLocals: ReadonlySet<string>;
  readonly templateBinders: readonly (readonly string[])[];
  readonly directComponentStatement: boolean;
  readonly moduleStatement: boolean;
  /** A top-level statement of a module with the module `"use server"` directive. */
  readonly serverModuleStatement: boolean;
  readonly callable: OperandCallablePlacementV1;
  /** The destination module's import target resolution (`import("…")` types in the operand). */
  readonly importTargets?: ImportTargetResolver;
  /** The records the operand's root markers name (`NfOperationsInputV1`). */
  readonly catalogRecords: CatalogRecordResolverV1;
}

export interface OperandCallablePlacementV1 {
  /** Inside a function or component, not at module top level. */
  readonly body: boolean;
  /** The nearest enclosing function is async: `await` and `for await` are admitted. */
  readonly async: boolean;
  /** The nearest enclosing function is a generator: `yield` is admitted. */
  readonly generator: boolean;
  readonly serverModule: boolean;
}

/** Module top level: no function encloses the position. */
export const MODULE_CALLABLE_PLACEMENT_V1: OperandCallablePlacementV1 = Object.freeze({
  body: false,
  async: false,
  generator: false,
  serverModule: false,
});

/**
 * `await`, `for await` and `yield` placement, for every node of a changed module: an edit that
 * moves one, or removes `async` or `*` from its function, refuses as cold normalization does.
 */
export function assertSuspensionPlacementV1(
  node: Pick<ProtoNode, "kind" | "atoms" | "children">,
  placement: OperandCallablePlacementV1,
): void {
  if ((node.kind === "Await" || (ForOf.is(node) && ForOf.await(node))) && !placement.async)
    failMisplacedSuspension("await", placement.body);
  if (node.kind === "Yield" && !placement.generator)
    failMisplacedSuspension("yield", placement.body);
}

/** Source lowering and raw placement share the vehicle admission rules. */
export function assertOperandPlacementV1(
  node: Pick<ProtoNode, "kind" | "atoms" | "children">,
  placement: OperandCallablePlacementV1,
): void {
  if (node.kind === "TaggedTemplate" && !placement.serverModule)
    fail("tagged templates require a compiled server-module body");
}

/** Lower new authored input only. The destination module never enters the parser. */
export function parseOperandToProtoFromSourceFile(
  sourceFile: ts.SourceFile,
  context: OperandNormalizationContext,
): readonly ProtoNode[] {
  return moduleStatements(
    parseModuleToProtoImpl(sourceFile.text, {
      catalogRecords: context.catalogRecords,
      preparsedSourceFile: sourceFile,
      syntheticImports: context.imports,
      deferImportSensitiveValidation: true,
      operandContext: context,
      ...(context.importTargets === undefined ? {} : { importTargets: context.importTargets }),
    }).proto,
  );
}

/** Internal parse options — deferral is never on the public option type. */
interface ParseModuleInternalOptions extends NormalizeSourceOptions {
  readonly operandContext?: OperandNormalizationContext;
  readonly deferUnresolvedElementAttrRefs?: boolean;
  /**
   * Project import repair first needs ordinary lowered references. Import-sensitive
   * lexical/read-slot checks run on the subsequent pass with the completed manifest.
   */
  readonly deferImportSensitiveValidation?: boolean;
  readonly preparsedSourceFile?: ts.SourceFile;
  /** Package-local imports synthesized before lowering without shifting source spans. */
  readonly syntheticImports?: readonly ImportBinding[];
  /** Import target resolution; a single source resolves against `SINGLE_SOURCE_MODULE_PATH`. */
  readonly importTargets?: ImportTargetResolver;
  /** The caller's binding index over `preparsedSourceFile`; absent, lowering binds the tree itself. */
  readonly sourceBindings?: SourceBindingIndex;
}

/** Where a binder sits; an import alias defers the platform-control check to its specifier. */
type BindingContext =
  | "top-variable"
  | "block-variable"
  | "top-function"
  | "block-function"
  | "function-parameter"
  | "arrow-parameter"
  | "top-for-of"
  | "block-for-of"
  | "import-alias";

/**
 * Parse source to the module normal form, returning a parse-scoped import
 * manifest alongside the proto tree. Retained authority and authored component
 * binding declarations become ImportDecl nodes; other runtime imports remain
 * in the manifest. Named `export` sets `exported: true`.
 *
 * Always strict KST_UNRESOLVED_IDENTIFIER for unresolved element-attr Idents. Project
 * resolution uses `parseModuleToProtoForProject` (internal seam).
 */
/**
 * Keys `publicParseOptions` copies. A new field on {@link NormalizeSourceOptions}
 * that is not listed here is a compile error (`Remainder` is not `never`).
 */
type PublicParseCopiedKeys = "catalogRecords";
type PublicParseRemainder = Exclude<keyof NormalizeSourceOptions, PublicParseCopiedKeys>;
const _publicParseRemainder: PublicParseRemainder extends never ? true : PublicParseRemainder =
  true;
void _publicParseRemainder;

/** Whitelist public option fields so smuggled keys cannot open internal seams. */
function publicParseOptions(options: NormalizeSourceOptions): NormalizeSourceOptions {
  return { catalogRecords: options.catalogRecords };
}

export function parseModuleToProto(source: string, options: NormalizeSourceOptions): ParsedModule {
  // Never forward unknown keys (e.g. a smuggled defer flag) into the impl.
  const parsedOptions = publicParseOptions(options);
  const { proto, imports } = parseModuleToProtoImpl(source, parsedOptions);
  return { proto, imports };
}

/**
 * Project normalize only: same parse as `parseModuleToProto`, but unresolved
 * Ident-valued JSX attributes are retained for post-import/export-map resolution.
 * Not re-exported from `@karst/nf-transform` package index — import from `./normalize`.
 */
export function parseModuleToProtoForProject(
  source: string,
  options: NormalizeSourceOptions,
): ProjectParsedModule {
  const parsedOptions = publicParseOptions(options);
  const result = parseModuleToProtoImpl(source, {
    ...parsedOptions,
    deferUnresolvedElementAttrRefs: true,
  });
  return {
    proto: result.proto,
    imports: result.imports,
    unresolvedElementAttrRefs: result.unresolvedElementAttrRefs ?? [],
    unresolvedImportTypes: result.unresolvedImportTypes ?? [],
  };
}

/**
 * Project-normalization seam for the exact AST already admitted by the depth
 * guard. Package-local only: public parse options cannot inject a SourceFile.
 */
export function parseModuleToProtoForProjectFromSourceFile(
  source: string,
  sourceFile: ts.SourceFile,
  importTargets: ImportTargetResolver,
  catalogRecords: CatalogRecordResolverV1,
  syntheticImports?: readonly ImportBinding[],
  phase: "validate" | "lower-only" = "validate",
  sourceBindings?: SourceBindingIndex,
): ProjectParsedModule {
  if (sourceFile.text !== source) {
    throw new TypeError("project parser: preparsed SourceFile does not match source text");
  }
  const result = parseModuleToProtoImpl(source, {
    catalogRecords,
    deferUnresolvedElementAttrRefs: true,
    preparsedSourceFile: sourceFile,
    importTargets,
    ...(syntheticImports === undefined ? {} : { syntheticImports }),
    ...(phase === "lower-only" ? { deferImportSensitiveValidation: true } : {}),
    ...(sourceBindings === undefined ? {} : { sourceBindings }),
  });
  return {
    proto: result.proto,
    imports: result.imports,
    unresolvedElementAttrRefs: result.unresolvedElementAttrRefs ?? [],
    unresolvedImportTypes: result.unresolvedImportTypes ?? [],
  };
}

type ParsedModuleImpl = ParsedModule & {
  readonly unresolvedElementAttrRefs?: ReadonlyArray<UnresolvedElementIdentRef>;
  readonly unresolvedImportTypes?: ReadonlyArray<UnresolvedImportTypeV1>;
};

/** Lowering builds every proto immutably, so its scope queries may cache by node identity. */
function parseModuleToProtoImpl(
  source: string,
  options: ParseModuleInternalOptions,
): ParsedModuleImpl {
  return withStableScopeNodes(() => lowerModuleToProto(source, options));
}

function lowerModuleToProto(source: string, options: ParseModuleInternalOptions): ParsedModuleImpl {
  let sf = options.preparsedSourceFile;
  if (sf === undefined) {
    try {
      recordSourceParse();
      sf = ts.createSourceFile(
        "module.tsx",
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );
    } catch (e) {
      // TS's own recursive-descent parser overflowed on deeply nested source
      // before our walk ran — re-code the host RangeError to a stable diagnostic.
      if (e instanceof RangeError) return failDepth();
      throw e;
    }
  }

  const parseDiagnostics =
    (sf as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? [];
  if (parseDiagnostics.length > 0) {
    const first = parseDiagnostics[0]!;
    const msg = ts.flattenDiagnosticMessageText(first.messageText, " ");
    // The first differing parser error often names the cause (an unclosed JSX element).
    const related = parseDiagnostics
      .slice(1)
      .find((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, " ") !== msg);
    const relatedMessage =
      related === undefined
        ? ""
        : `; related parser error: ${ts.flattenDiagnosticMessageText(related.messageText, " ")}`;
    const start = first.start ?? 0;
    throw new NormalizeError("KST_PARSE_ERROR", `parse failed: ${msg}${relatedMessage}`, {
      id: "fix-parse-error",
      params: candidateSpanParams(sf, start, start + (first.length ?? 0)),
    });
  }

  const imports: ImportBinding[] = [...(options.syntheticImports ?? [])];
  // Locals spelled `{ type X }` outside `import type`: lowered as values, settled by use.
  const typeSpelledImports = new Set<string>();
  const sourceBindings = options.sourceBindings ?? createSourceBindingIndex([sf]);
  // An operand's free identifier resolves through the target module's imports (#1075).
  const valueImportOf = (identifier: ts.Identifier): ImportBinding | undefined =>
    sourceBindings.valueImport(identifier) ??
    (options.operandContext === undefined || sourceBindings.isValueBound(identifier)
      ? undefined
      : options.syntheticImports?.find((binding) => binding.local === identifier.text));
  const karstDbMarker = (identifier: ts.Identifier): "collection" | undefined => {
    const binding = valueImportOf(identifier);
    if (binding?.specifier !== "karst/db") return undefined;
    return binding.imported === "collection" ? "collection" : undefined;
  };
  /**
   * The `collection()` calls in declaration position: the initializer of a module-level variable
   * declaration or the expression of a module-level expression statement (parentheses peeled).
   * Lowering refuses every other `collection()` call (KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE), so a `CollectionDecl` never reaches
   * an expression site (`<button onClick={collection("x", {})} />`).
   */
  const collectionDeclarationSites = new WeakSet<ts.Expression>();
  const collectionHead = (head: ts.Expression): boolean => {
    const unwrapped = unwrapParens(head);
    if (ts.isIdentifier(unwrapped)) return karstDbMarker(unwrapped) === "collection";
    if (
      !ts.isPropertyAccessExpression(unwrapped) ||
      unwrapped.questionDotToken !== undefined ||
      unwrapped.name.text !== "collection" ||
      !ts.isIdentifier(unwrapped.expression)
    )
      return false;
    const namespace = valueImportOf(unwrapped.expression);
    return namespace?.specifier === "karst/db" && namespace.imported === "*";
  };
  const identityImports = [...authoredValueImports(sf), ...(options.syntheticImports ?? [])];
  const nativeAnalysis: NativeLexicalAnalysis =
    options.deferImportSensitiveValidation === true
      ? { enforceComponentBody: () => {} }
      : createNativeLexicalAnalysis(identityImports);
  const inlineServerFunctionSpans = new WeakMap<
    ProtoNode,
    { readonly start: number; readonly end: number }
  >();
  const importTargets = options.importTargets ?? SINGLE_SOURCE_IMPORT_TARGETS;
  /** `import("…")` type targets that name no project module, for project admission (KST_UNRESOLVED_IMPORT outside cold derivation). */
  const unresolvedImportTypes: UnresolvedImportTypeV1[] = [];
  /**
   * The target of an import node. A CSS specifier names a stylesheet, which only a side-effect
   * import (`import "./a.css"`) selects.
   */
  const importTarget = (
    specifier: string,
    node: ts.Node,
    form: "side-effect" | "binding" | "type" = "binding",
  ): ImportTargetV1 => {
    const site = () => candidateSpanParams(sf, node.getStart(sf), node.end);
    if (form !== "side-effect" && isProjectSpecifier(specifier) && specifier.endsWith(".css")) {
      throw new NormalizeError(
        "KST_UNRESOLVED_IMPORT",
        `${JSON.stringify(specifier)} is a stylesheet; select it with a side-effect import \`import ${JSON.stringify(specifier)};\``,
        { id: "fix-import", params: { name: specifier, candidates: [], ...site() } },
      );
    }
    const resolved = importTargets(specifier);
    if (!isImportTargetRefusal(resolved)) {
      if (form === "type" && resolved.kind === "unresolved") {
        unresolvedImportTypes.push({ specifier, params: site() });
      }
      return resolved;
    }
    throw new NormalizeError(
      "KST_UNRESOLVED_IMPORT",
      resolved.refusal === "escape"
        ? `import ${JSON.stringify(specifier)} escapes the project root`
        : resolved.refusal === "invalid-path"
          ? `import ${JSON.stringify(specifier)} names no canonical project module path`
          : `import ${JSON.stringify(specifier)} names neither a project module nor a package`,
      { id: "fix-import", params: { name: specifier, candidates: [], ...site() } },
    );
  };
  const typeLowering: TypeLoweringContext = {
    sf,
    unsupported,
    fail,
    failDepth,
    importTarget: (specifier, node) => importTarget(specifier, node, "type"),
  };
  /**
   * The spans of name tokens: each `[atom, token, role]`
   * spells atom `atom` of the node built with them. An absent token is skipped.
   */
  const nameTokens = (
    tokens: readonly (readonly [
      atom: number,
      token: ts.Node | undefined,
      role?: "closing" | "export",
    ])[],
  ): ProtoNameSpan[] => {
    const out: ProtoNameSpan[] = [];
    for (const [atom, token, role] of tokens) {
      if (token === undefined) continue;
      const start = token.getStart(sf);
      out.push(
        role === undefined
          ? { atom, start, end: token.end }
          : { atom, start, end: token.end, role },
      );
    }
    return out;
  };
  /** `node`, built elsewhere, with the token `name` spelling its atom `atom`. */
  const nameSpanned = (
    node: ProtoNode,
    atom: number,
    name: ts.Node | undefined,
    role?: "closing" | "export",
  ): ProtoNode => withNameSpans(node, nameTokens([[atom, name, role]]));
  /** A binder `Ident` and its name token. */
  const binderIdent = (name: ts.Identifier, context: BindingContext): ProtoNode =>
    withSpan(
      proto("Ident", [bindingName(name, context)], [], undefined, nameTokens([[0, name]])),
      name.getStart(sf),
      name.end,
    );
  const debugOrigin = (lowered: ProtoNode, sourceNode: ts.Node): ProtoNode =>
    debugOriginAt(lowered, sourceNode.getStart(sf), sourceNode.end);
  const debugOriginAt = (lowered: ProtoNode, start: number, end: number): ProtoNode => {
    const result = withSpan(lowered, start, end);
    if (result === lowered) return lowered;
    const inlineSpan = inlineServerFunctionSpans.get(lowered);
    if (inlineSpan !== undefined) inlineServerFunctionSpans.set(result, inlineSpan);
    return result;
  };
  const identUse = (id: ts.Identifier): ProtoNode => {
    if (!isStrictModuleReferenceName(id.text)) {
      throw new NormalizeError(
        "KST_RESERVED_WORD_REFERENCE",
        `reference name ${JSON.stringify(id.text)} is invalid in the canonical strict external module`,
        { id: "fix-parse-error", params: { name: id.text } },
      );
    }
    // Effects analysis evaluates collection declarations through this name.
    if (id.text === COLLECTION_DECLARATION_CALLEE) {
      throw new NormalizeError(
        "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
        "reserved collection declaration marker is not authored syntax",
        {
          id: "restructure-for-statement-lane",
          params: { reason: "entity-field-not-representable" },
        },
      );
    }
    const marker = karstDbMarker(id);
    return debugOrigin(proto("Ident", [marker ?? id.text]), id);
  };

  /** Explicit type arguments as a `TypeArgs` field, `Missing` when there are none. */
  const typeArgList = (types: readonly ts.TypeNode[] | undefined): ProtoNode =>
    types === undefined || types.length === 0
      ? proto("Missing")
      : protoList(
          "TypeArgs",
          types.map((type) => lowerTypeAnn(typeLowering, type, 0)),
        );

  /** `callee` and `args` of a call: `[callee, TypeArgs|Missing, ...args]`. */
  const callUse = (
    call: ts.CallExpression,
    callee: ProtoNode,
    args: readonly ProtoNode[],
  ): ProtoNode =>
    debugOrigin(proto("Call", [], [callee, typeArgList(call.typeArguments), ...args]), call);

  /** Component-value context and prop capability of the enclosing definition. */
  let componentValueDepth = 0;
  // Templates also open component values; only an actual component definition
  // selects native Show.when semantics over structural read wires.
  let nativeComponentDepth = 0;
  let componentPropScope: PropScope | undefined;
  let componentRootBlock: ts.Block | undefined;
  let suppressDirectComponentLowering = false;
  const componentPropShadowCounts = new Map<string, number>();
  const templateBinderShadowCounts = new Map<string, number>();
  const componentPropShadows = (): ReadonlySet<string> => new Set(componentPropShadowCounts.keys());

  const withComponentValues = <T>(run: () => T): T => {
    componentValueDepth += 1;
    try {
      return run();
    } finally {
      componentValueDepth -= 1;
    }
  };

  const withComponentPropShadows = <T>(
    names: Iterable<string>,
    run: () => T,
    shadowTemplateBinders = true,
  ): T => {
    const pushed: string[] = [];
    for (const name of names) {
      componentPropShadowCounts.set(name, (componentPropShadowCounts.get(name) ?? 0) + 1);
      if (shadowTemplateBinders) {
        templateBinderShadowCounts.set(name, (templateBinderShadowCounts.get(name) ?? 0) + 1);
      }
      pushed.push(name);
    }
    try {
      return run();
    } finally {
      for (const name of pushed) {
        const count = componentPropShadowCounts.get(name)! - 1;
        if (count === 0) componentPropShadowCounts.delete(name);
        else componentPropShadowCounts.set(name, count);
        if (shadowTemplateBinders) {
          const templateCount = templateBinderShadowCounts.get(name)! - 1;
          if (templateCount === 0) templateBinderShadowCounts.delete(name);
          else templateBinderShadowCounts.set(name, templateCount);
        }
      }
    }
  };

  const tsBindingNames = (name: ts.BindingName): string[] => {
    if (ts.isIdentifier(name)) return [name.text];
    return name.elements.flatMap((element) =>
      ts.isOmittedExpression(element) ? [] : tsBindingNames(element.name),
    );
  };

  const statementBindingNames = (list: readonly ts.Statement[]): string[] =>
    list.flatMap((statement) => {
      if (ts.isVariableStatement(statement)) {
        return statement.declarationList.declarations.flatMap((declaration) =>
          tsBindingNames(declaration.name),
        );
      }
      if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
        return [statement.name.text];
      }
      return [];
    });

  const parameterBindingNames = (list: readonly ts.ParameterDeclaration[]): string[] =>
    list.flatMap((parameter) => tsBindingNames(parameter.name));
  /**
   * Component-params locals that stay lexically present across `<For>` template
   * REPLACE (Critical #2). `componentPropScope` is replaced for
   * tryPropRead item access when entering a template binder; this set is NOT —
   * so bare-getter laundering still sees `props` / aliases as param shadows
   * (a same-named module memo must not satisfy `when={props()}`).
   * Named distinct from the `componentParamLocals` helper below.
   */
  let componentParamLocalSet: ReadonlySet<string> = new Set();
  const outsideComponentValueContext = <T>(run: () => T): T => {
    const savedDepth = componentValueDepth;
    const savedNativeDepth = nativeComponentDepth;
    const savedScope = componentPropScope;
    const savedLocals = componentParamLocalSet;
    const savedRootBlock = componentRootBlock;
    componentValueDepth = 0;
    nativeComponentDepth = 0;
    componentPropScope = undefined;
    componentParamLocalSet = new Set();
    componentRootBlock = undefined;
    try {
      return run();
    } finally {
      componentRootBlock = savedRootBlock;
      componentParamLocalSet = savedLocals;
      componentPropScope = savedScope;
      componentValueDepth = savedDepth;
      nativeComponentDepth = savedNativeDepth;
    }
  };
  /** Genuine template item binders only (template param REPLACES scope / KST_INVALID_JSX_ATTRIBUTE_OR_CHILD free-Ident). */
  const templateBinderStack: string[][] = [];
  /**
   * Authoritative template-binder query (Important #8).
   * `templateBinderStack` is the walker feed only — never a second decision
   * surface. This is lowering context only; capture decisions use resolveBinding.
   */
  const isEnclosingTemplateBinder = (name: string): boolean => {
    if (templateBinderStack.length === 0) return false;
    return templateBinderStack.some(
      (frame) => frame.includes(name) && !templateBinderShadowCounts.has(name),
    );
  };

  const tryComponentPropRead = (node: ts.Expression): ProtoNode | undefined => {
    if (componentPropScope === undefined) return undefined;
    const read = tryPropRead(node, componentPropScope, componentPropShadows());
    // A PropRead stores only its root property name, and inside a template a
    // root naming an enclosing binder denotes that binder. `props.label` under
    // `(label) =>` would print back as `label`: refuse instead.
    const root = read !== undefined && PropRead.is(read) ? PropRead.root(read) : undefined;
    if (root !== undefined && isEnclosingTemplateBinder(root)) {
      return failElement(
        "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
        `component prop \`${root}\` is read inside a <For> template whose binder is also \`${root}\`; rename the template binder`,
        { id: "use-propvalue-attr", params: candidateSpanParams(sf, node.getStart(sf), node.end) },
      );
    }
    // An annotated read spells its root after the props local (`props.title`); a destructured one
    // spells the local, which is no atom of the read.
    if (read === undefined || componentPropScope.mode !== "annotated") return read;
    let member = unwrapParens(node);
    while (
      ts.isPropertyAccessExpression(member) &&
      !ts.isIdentifier(unwrapParens(member.expression))
    ) {
      member = unwrapParens(member.expression);
    }
    return ts.isPropertyAccessExpression(member) ? nameSpanned(read, 0, member.name) : read;
  };

  // Every PropRead carries its source-map span, whichever position
  // lowered it: JSX children and attribute values do not pass through `expr()`.
  const tryContextualPropRead = (node: ts.Expression): ProtoNode | undefined => {
    for (let i = templateBinderStack.length - 1; i >= 0; i -= 1) {
      const names = templateBinderStack[i]!.filter((name) => !templateBinderShadowCounts.has(name));
      const templateRead = tryPropRead(node, {
        mode: "destructured",
        localToProp: new Map(names.map((name) => [name, name])),
      });
      if (templateRead !== undefined) return debugOrigin(templateRead, unwrapParens(node));
    }
    const read = tryComponentPropRead(node);
    return read === undefined || !PropRead.is(read) ? read : debugOrigin(read, unwrapParens(node));
  };

  /** A binder normalization refuses (`bindingNameRefusalV1`), located at its name. */
  const refuseBinding = (name: ts.Identifier, refusal: "invalid" | "platform-control"): never => {
    throw bindingNameErrorV1(
      name.text,
      refusal,
      candidateSpanParams(sf, name.getStart(sf), name.end),
    );
  };
  /** An import may bind a control name only as that control from `solid-js` or `@solidjs/web`. */
  const platformControlImport = (
    local: ts.Identifier,
    specifier: string,
    imported: string | undefined,
  ): void => {
    if (platformControlImportRefusedV1(local.text, specifier, imported))
      refuseBinding(local, "platform-control");
  };

  /**
   * How often lowering binds each name: every binder, import locals, parameters, catch, loop and
   * inner locals included, takes its name here; enum member keys, which bind no `bindingName`, too. A name bound once is bound only where it is
   * declared, so no scope shadows it (`importLocalsToSettle`).
   */
  const boundNames = new Map<string, number>();
  /**
   * A binder's name, by normalization's rule (`bindingNameRefusalV1`). Imports are checked for
   * platform controls where their specifier is known (`platformControlImport`).
   */
  const bindingName = (
    name: ts.Node,
    context: BindingContext,
    space: "value" | "type" = "value",
  ): string => {
    if (!ts.isIdentifier(name)) return unsupported(name);
    boundNames.set(name.text, (boundNames.get(name.text) ?? 0) + 1);
    const refusal = bindingNameRefusalV1(
      name.text,
      context === "import-alias" ? "import-alias" : space,
    );
    return refusal === undefined ? name.text : refuseBinding(name, refusal);
  };

  /**
   * Static property key of a binding element. Computed keys are refused: a
   * dynamic name in binding position is an authority question (it reads a
   * runtime-chosen own key), not just a grammar one, and PatternProp atoms
   * carry a static key.
   */
  const bindingPropertyKey = (name: ts.PropertyName): string => {
    if (ts.isComputedPropertyName(name)) {
      return fail("computed keys are not admitted in binding patterns");
    }
    if (ts.isPrivateIdentifier(name)) {
      return fail("private keys are not admitted in binding patterns");
    }
    if (ts.isIdentifier(name)) return name.text;
    if (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
    if (ts.isNumericLiteral(name)) {
      const raw = name.text.replace(/_/g, "");
      const value = Number(raw);
      if (!Number.isFinite(value)) return fail(`unrepresentable numeric literal ${raw}`);
      return String(value);
    }
    return unsupported(name);
  };

  /** `...name`, spanned from `from`'s start (its `...`) to the name's end. */
  const restElement = (name: ts.BindingName, context: BindingContext, from: ts.Node): ProtoNode => {
    if (!ts.isIdentifier(name)) {
      return fail("rest in a binding pattern must be a simple identifier");
    }
    return debugOriginAt(
      proto("RestElement", [], [binderIdent(name, context)]),
      from.getStart(sf),
      name.end,
    );
  };

  /** One array/object binding element: target, optional default, or rest. */
  const bindingElement = (
    el: ts.BindingElement,
    context: BindingContext,
    d: number,
    position: "array" | "object",
  ): ProtoNode => {
    if (d > MAX_NF_DEPTH) return failDepth();
    if (el.dotDotDotToken) {
      if (el.initializer) return fail("a rest element cannot have a default");
      return restElement(el.name, context, el);
    }
    const target = bindingTarget(el.name, context, d + 1);
    const init = el.initializer ? expr(el.initializer, d + 1) : proto("Missing");
    admitEnvPatternKeys(el.name, init);
    if (position === "object") {
      const key = el.propertyName
        ? bindingPropertyKey(el.propertyName)
        : ts.isIdentifier(el.name)
          ? el.name.text
          : fail("object-pattern shorthand requires an identifier");
      // A shorthand `{ label }` spells the key and the binder with one token: neither has a name row.
      return debugOrigin(
        el.propertyName === undefined
          ? proto("PatternProp", [key], [withoutNameSpans(target), init])
          : proto(
              "PatternProp",
              [key],
              [target, init],
              undefined,
              nameTokens([[0, el.propertyName]]),
            ),
        el,
      );
    }
    if (el.initializer) return debugOrigin(proto("PatternDefault", [], [target, init]), el);
    return target;
  };

  /** A binding TARGET: Ident, ArrayPattern, or ObjectPattern. */
  const bindingTarget = (name: ts.BindingName, context: BindingContext, d: number): ProtoNode => {
    if (d > MAX_NF_DEPTH) return failDepth();
    if (ts.isIdentifier(name)) return binderIdent(name, context);
    if (ts.isArrayBindingPattern(name)) {
      const elements = name.elements.map((el) => {
        if (ts.isOmittedExpression(el)) return proto("Missing");
        return bindingElement(el, context, d + 1, "array");
      });
      const pattern = debugOrigin(proto("ArrayPattern", [], elements), name);
      let restSeen = false;
      for (const child of elements) {
        if (restSeen) {
          return fail("rest element must be last in an array pattern");
        }
        if (child.kind === "RestElement") restSeen = true;
      }
      const seen = new Set<string>();
      for (const bound of bindingNames(pattern)) {
        if (seen.has(bound)) fail(`duplicate binding name ${bound} in array pattern`);
        seen.add(bound);
      }
      return pattern;
    }
    if (ts.isObjectBindingPattern(name)) {
      const properties = name.elements.map((el) => bindingElement(el, context, d + 1, "object"));
      const pattern = debugOrigin(proto("ObjectPattern", [], properties), name);
      let restSeen = false;
      for (const child of properties) {
        if (restSeen) {
          return fail("rest element must be last in an object pattern");
        }
        if (child.kind === "RestElement") restSeen = true;
      }
      const seen = new Set<string>();
      for (const bound of bindingNames(pattern)) {
        if (seen.has(bound)) fail(`duplicate binding name ${bound} in object pattern`);
        seen.add(bound);
      }
      return pattern;
    }
    return unsupported(name);
  };

  const typeSlot = (t: ts.TypeNode | undefined): ProtoNode => lowerTypeAnn(typeLowering, t, 0);

  /**
   * A declaration's type-parameter list, as its trailing `typeParams` field:
   * `[TypeParams]`, or `[Missing]` when absent (fixed arity).
   * Only the `const` modifier is function syntax; `in`/`out` stay outside.
   */
  const typeParamsTail = (
    list: ts.NodeArray<ts.TypeParameterDeclaration> | undefined,
  ): ProtoNode[] => {
    if (list === undefined || list.length === 0) return [proto("Missing")];
    const seen = new Set<string>();
    let defaulted = false;
    return [
      typeParamsSpanned(
        sf,
        proto(
          "TypeParams",
          [],
          list.map((parameter) => {
            let isConst = false;
            for (const modifier of parameter.modifiers ?? []) {
              if (modifier.kind !== ts.SyntaxKind.ConstKeyword) return unsupported(parameter);
              isConst = true;
            }
            const name = bindingName(parameter.name, "top-variable", "type");
            if (seen.has(name)) return fail(`duplicate type parameter ${name}`);
            seen.add(name);
            // Contract arity counts the leading parameters without a default.
            if (defaulted && parameter.default === undefined) {
              return fail(`required type parameter ${name} follows a parameter with a default`);
            }
            defaulted ||= parameter.default !== undefined;
            return debugOrigin(
              proto("TypeParam", isConst ? [name, TYPE_PARAM_CONST_ATOM] : [name], [
                leadSpanned(sf, typeSlot(parameter.constraint), parameter.name.end),
                leadSpanned(
                  sf,
                  typeSlot(parameter.default),
                  (parameter.constraint ?? parameter.name).end,
                ),
              ]),
              parameter,
            );
          }),
        ),
        list,
      ),
    ];
  };

  /**
   * An arrow's list. `<T>(x) => x` parses in a `.ts` file; in a `.tsx` file TypeScript reads it as
   * a JSX tag and refuses it at parse (KST_PARSE_ERROR). Print writes `<T,>`, which parses in both.
   */
  const arrowTypeParamsTail = (arrow: ts.ArrowFunction): ProtoNode[] =>
    typeParamsTail(arrow.typeParameters);

  const numAtom = (node: ts.NumericLiteral): string => {
    const raw = node.getText(sf).replace(/_/g, "");
    const value = Number(raw);
    if (!Number.isFinite(value)) return fail(`unrepresentable numeric literal ${raw}`);
    return String(value);
  };

  const declKind = (list: ts.VariableDeclarationList): string => {
    if (list.flags & ts.NodeFlags.Const) return "const";
    if (list.flags & ts.NodeFlags.Let) return "let";
    return fail("`var` is outside the normal-form slice");
  };

  /**
   * True for any syntactic `export default` form: `export default <expr>`
   * (ExportAssignment) or a declaration carrying ExportKeyword+DefaultKeyword
   * (function, class, interface, …). Allowed named client-function defaults
   * are consumed before this catch-all; every remaining default form fails
   * closed as KST_IMPORT_EXPORT_FORM_UNSUPPORTED before kind-specific unsupported paths.
   */
  const isExportDefaultStatement = (node: ts.Statement): boolean => {
    if (ts.isExportAssignment(node)) return true;
    if (!ts.canHaveModifiers(node)) return false;
    const mods = ts.getModifiers(node);
    return mods?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false;
  };

  /**
   * Modifier jail for VarDecl and declarations outside the client-function
   * path. Answers: is this a bare named `export` with no other modifiers?
   *
   *   `export function` / `export const` → true
   *   unexported `function` / `const` → undefined
   *   `export default` → throws KST_IMPORT_EXPORT_FORM_UNSUPPORTED
   *   any other modifier (`declare`, …) → KST_UNSUPPORTED_SOURCE_FORM unsupported
   *
   * Does NOT answer which functions a module `"use server"` directive marks. AsyncKeyword is part of the function shape and is
   * ignored here; the function arm stores it in the FuncDecl marker atom.
   * See `functionIsNamedExport` for the `"use server"` / `export async` question.
   */
  const namedExportFlag = (
    modifiers: ts.NodeArray<ts.ModifierLike> | undefined,
  ): true | undefined => {
    if (!modifiers?.length) return undefined;
    let exported: true | undefined;
    for (const m of modifiers) {
      if (m.kind === ts.SyntaxKind.ExportKeyword) {
        exported = true;
        continue;
      }
      if (m.kind === ts.SyntaxKind.DefaultKeyword) {
        return failNamedOnly("export default is not admitted; use a named export");
      }
      return unsupported(m);
    }
    return exported;
  };

  /** Export bindings carried by an ordinary client function declaration. */
  const functionExportFlags = (
    modifiers: ts.NodeArray<ts.ModifierLike> | undefined,
  ): DeclarationExportFlags | undefined => {
    if (!modifiers?.length) return undefined;
    let hasExport = false;
    let hasDefault = false;
    for (const modifier of modifiers) {
      if (modifier.kind === ts.SyntaxKind.ExportKeyword) {
        hasExport = true;
        continue;
      }
      if (modifier.kind === ts.SyntaxKind.DefaultKeyword) {
        hasDefault = true;
        continue;
      }
      if (modifier.kind === ts.SyntaxKind.AsyncKeyword) continue;
      return unsupported(modifier);
    }
    if (hasDefault) {
      if (!hasExport) return unsupported(modifiers[0]!);
      return { defaultExport: true };
    }
    return hasExport ? { exported: true } : undefined;
  };

  /**
   * `"use server"` export check for FunctionDeclaration only.
   * Answers: does this function carry `export` and not `export default`?
   *
   *   `export function` / `export async function` → true
   *   unexported `function` / `async function` → false
   *   `export default function` / `export default async function` → false
   *   (Default stays unclaimed so the KST_IMPORT_EXPORT_FORM_UNSUPPORTED named-only gate owns it.)
   *
   * Ignores AsyncKeyword. `namedExportFlag` refuses it — that is correct
   * for VarDecl modifiers and for unmarked functions falling through `stmt()`.
   */
  const functionIsNamedExport = (node: ts.FunctionDeclaration): boolean => {
    let exported = false;
    for (const m of node.modifiers ?? []) {
      if (m.kind === ts.SyntaxKind.ExportKeyword) exported = true;
      else if (m.kind === ts.SyntaxKind.DefaultKeyword) return false;
    }
    return exported;
  };

  // A namespace import's `members` are the members its local names in `typeof ns.member` type
  // queries and in JSX heads (`<ns.Member>`), so installed-export validation sees them.
  const moduleTypeAliases = new Set(
    sf.statements
      .filter(
        (statement) => ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement),
      )
      .map((declaration) => declaration.name.text),
  );
  const namespaceTypeQueryMembers = new Map<string, Set<string>>();
  const qualifiedTypeQueryPath = (name: ts.EntityName): readonly string[] => {
    const parts: string[] = [];
    let cursor: ts.EntityName = name;
    while (ts.isQualifiedName(cursor)) {
      parts.unshift(cursor.right.text);
      cursor = cursor.left;
    }
    parts.unshift(cursor.text);
    return parts;
  };
  const addBindingNames = (name: ts.BindingName, bindings: Set<string>): void => {
    if (ts.isIdentifier(name)) {
      bindings.add(name.text);
      return;
    }
    for (const element of name.elements) {
      if (!ts.isOmittedExpression(element)) addBindingNames(element.name, bindings);
    }
  };
  const statementValueBindings = (statements: readonly ts.Statement[]): ReadonlySet<string> => {
    const bindings = new Set<string>();
    for (const statement of statements) {
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          addBindingNames(declaration.name, bindings);
        }
      } else if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
        bindings.add(statement.name.text);
      }
    }
    return bindings;
  };
  const withValueBindings = (
    outer: ReadonlySet<string>,
    additions: Iterable<string>,
  ): ReadonlySet<string> => {
    const bindings = new Set(outer);
    for (const name of additions) bindings.add(name);
    return bindings;
  };
  const collectNamespaceTypeQueryMembers = (
    root: ts.Node,
    rootBoundTypes: ReadonlySet<string>,
    rootBoundValues: ReadonlySet<string>,
  ): void => {
    type Work = {
      readonly part: ts.Node;
      readonly boundTypes: ReadonlySet<string>;
      readonly boundValues: ReadonlySet<string>;
    };
    const pending: Work[] = [
      {
        part: root,
        boundTypes: rootBoundTypes,
        boundValues: rootBoundValues,
      },
    ];
    const pushChildren = (
      part: ts.Node,
      boundTypes: ReadonlySet<string>,
      boundValues: ReadonlySet<string>,
    ): void => {
      const children: ts.Node[] = [];
      ts.forEachChild(part, (child) => {
        children.push(child);
      });
      for (let index = children.length - 1; index >= 0; index -= 1) {
        pending.push({ part: children[index]!, boundTypes, boundValues });
      }
    };

    while (pending.length > 0) {
      const { part, boundTypes, boundValues } = pending.pop()!;
      if (ts.isSourceFile(part) || ts.isBlock(part)) {
        const scopedValues = withValueBindings(
          boundValues,
          statementValueBindings(part.statements),
        );
        pushChildren(part, boundTypes, scopedValues);
        continue;
      }
      if (
        ts.isFunctionDeclaration(part) ||
        ts.isFunctionExpression(part) ||
        ts.isMethodDeclaration(part) ||
        ts.isArrowFunction(part)
      ) {
        const parameters = new Set<string>();
        for (const parameter of part.parameters) addBindingNames(parameter.name, parameters);
        const selfValues =
          ts.isFunctionExpression(part) && part.name !== undefined
            ? withValueBindings(boundValues, [part.name.text])
            : boundValues;
        // Type parameters bind in type space only, over the whole signature
        // and body, including each other's constraints and defaults. Parameters
        // bind over everything but the type parameters (TypeScript's scope).
        const functionTypes = withValueBindings(
          boundTypes,
          (part.typeParameters ?? []).map((parameter) => parameter.name.text),
        );
        const functionValues = withValueBindings(selfValues, parameters);
        const children: ts.Node[] = [];
        ts.forEachChild(part, (child) => {
          children.push(child);
        });
        for (let index = children.length - 1; index >= 0; index -= 1) {
          const child = children[index]!;
          pending.push({
            part: child,
            boundTypes: functionTypes,
            boundValues: ts.isTypeParameterDeclaration(child) ? selfValues : functionValues,
          });
        }
        continue;
      }
      // Binders inside types (the type walker's rule). A signature (function
      // or constructor type, method, call, construct, accessor or index
      // signature) binds its type parameters over itself and its parameters
      // over itself except the type parameters; a computed member name resolves
      // outside both. A mapped type binds its key; `infer` binds over the true
      // branch of the nearest conditional whose `extends` clause holds it.
      if (ts.isFunctionLike(part)) {
        const parameters = new Set<string>();
        for (const parameter of part.parameters) addBindingNames(parameter.name, parameters);
        const signatureTypes = withValueBindings(
          boundTypes,
          (part.typeParameters ?? []).map((parameter) => parameter.name.text),
        );
        const signatureValues = withValueBindings(boundValues, parameters);
        const children: ts.Node[] = [];
        ts.forEachChild(part, (child) => {
          children.push(child);
        });
        for (let index = children.length - 1; index >= 0; index -= 1) {
          const child = children[index]!;
          const outside = ts.isComputedPropertyName(child);
          pending.push({
            part: child,
            boundTypes: outside ? boundTypes : signatureTypes,
            boundValues:
              outside || ts.isTypeParameterDeclaration(child) ? boundValues : signatureValues,
          });
        }
        continue;
      }
      if (ts.isMappedTypeNode(part)) {
        pushChildren(
          part,
          withValueBindings(boundTypes, [part.typeParameter.name.text]),
          boundValues,
        );
        continue;
      }
      if (ts.isConditionalTypeNode(part)) {
        const inferred: string[] = [];
        // A nested conditional's own `extends` clause declares its own names.
        const collectInferred = (node: ts.Node): void => {
          if (ts.isInferTypeNode(node)) inferred.push(node.typeParameter.name.text);
          if (ts.isConditionalTypeNode(node)) {
            collectInferred(node.checkType);
            collectInferred(node.trueType);
            collectInferred(node.falseType);
            return;
          }
          ts.forEachChild(node, collectInferred);
        };
        collectInferred(part.extendsType);
        const branchTypes = withValueBindings(boundTypes, inferred);
        pending.push({ part: part.falseType, boundTypes, boundValues });
        pending.push({ part: part.trueType, boundTypes: branchTypes, boundValues });
        pending.push({ part: part.extendsType, boundTypes, boundValues });
        pending.push({ part: part.checkType, boundTypes, boundValues });
        continue;
      }
      if (ts.isCatchClause(part)) {
        const catchValues = new Set<string>();
        if (part.variableDeclaration !== undefined) {
          addBindingNames(part.variableDeclaration.name, catchValues);
        }
        pending.push({
          part: part.block,
          boundTypes,
          boundValues: withValueBindings(boundValues, catchValues),
        });
        continue;
      }
      if (ts.isForStatement(part)) {
        const loopValues = new Set<string>();
        if (part.initializer !== undefined && ts.isVariableDeclarationList(part.initializer)) {
          for (const declaration of part.initializer.declarations) {
            addBindingNames(declaration.name, loopValues);
          }
        }
        pushChildren(part, boundTypes, withValueBindings(boundValues, loopValues));
        continue;
      }
      if (ts.isForOfStatement(part) || ts.isForInStatement(part)) {
        const loopValues = new Set<string>();
        if (ts.isVariableDeclarationList(part.initializer)) {
          for (const declaration of part.initializer.declarations) {
            addBindingNames(declaration.name, loopValues);
          }
        }
        const scopedValues = withValueBindings(boundValues, loopValues);
        pending.push({ part: part.statement, boundTypes, boundValues: scopedValues });
        pending.push({ part: part.expression, boundTypes, boundValues });
        pending.push({ part: part.initializer, boundTypes, boundValues: scopedValues });
        continue;
      }
      if (ts.isSwitchStatement(part)) {
        const clauseBindings = statementValueBindings(
          part.caseBlock.clauses.flatMap((clause) => [...clause.statements]),
        );
        const scopedValues = withValueBindings(boundValues, clauseBindings);
        for (let index = part.caseBlock.clauses.length - 1; index >= 0; index -= 1) {
          pending.push({
            part: part.caseBlock.clauses[index]!,
            boundTypes,
            boundValues: scopedValues,
          });
        }
        pending.push({ part: part.expression, boundTypes, boundValues });
        continue;
      }
      if (ts.isTypeAliasDeclaration(part)) {
        const aliasTypes = new Set(boundTypes);
        for (const parameter of part.typeParameters ?? []) aliasTypes.add(parameter.name.text);
        // Constraints and defaults reference types too, and may name each other.
        for (const parameter of part.typeParameters ?? []) {
          pending.push({ part: parameter, boundTypes: aliasTypes, boundValues });
        }
        pending.push({ part: part.type, boundTypes: aliasTypes, boundValues });
        continue;
      }
      if (ts.isInterfaceDeclaration(part)) {
        const interfaceTypes = withValueBindings(
          boundTypes,
          (part.typeParameters ?? []).map((parameter) => parameter.name.text),
        );
        pushChildren(part, interfaceTypes, boundValues);
        continue;
      }
      if (ts.isTypeQueryNode(part)) {
        const path = qualifiedTypeQueryPath(part.exprName);
        if (!boundValues.has(path[0]!) && path.length > 1) {
          const members = namespaceTypeQueryMembers.get(path[0]!) ?? new Set<string>();
          members.add(path[1]!);
          namespaceTypeQueryMembers.set(path[0]!, members);
        }
      }
      pushChildren(part, boundTypes, boundValues);
    }
  };
  // Only a module with a namespace import has members to collect.
  if (
    sf.statements.some(
      (statement) =>
        ts.isImportDeclaration(statement) &&
        statement.importClause?.namedBindings !== undefined &&
        ts.isNamespaceImport(statement.importClause.namedBindings),
    )
  ) {
    collectNamespaceTypeQueryMembers(sf, moduleTypeAliases, new Set());
  }
  /** Members each local names as a JSX head root (`<UI.Card>` → `UI` → `Card`); read for namespace imports. */
  let jsxHeadMembers: Map<string, Set<string>> | undefined;
  const namespaceJsxMembers = (): ReadonlyMap<string, ReadonlySet<string>> => {
    if (jsxHeadMembers !== undefined) return jsxHeadMembers;
    const members = new Map<string, Set<string>>();
    const visit = (part: ts.Node): void => {
      if (ts.isJsxOpeningElement(part) || ts.isJsxSelfClosingElement(part)) {
        const path = jsxHeadPath(part.tagName);
        if (path !== undefined && path.length > 1) {
          const set = members.get(path[0]!) ?? new Set<string>();
          set.add(path[1]!);
          members.set(path[0]!, set);
        }
      }
      ts.forEachChild(part, visit);
    };
    visit(sf);
    return (jsxHeadMembers = members);
  };

  /** Named bindings `[mode, imported, local]` in canonical order: imported, then local, then mode. */
  const sortedBindings = <T extends readonly [string, string, string]>(bindings: T[]): T[] =>
    bindings.sort((left, right) =>
      left[1] < right[1]
        ? -1
        : left[1] > right[1]
          ? 1
          : left[2] < right[2]
            ? -1
            : left[2] > right[2]
              ? 1
              : left[0] < right[0]
                ? -1
                : left[0] > right[0]
                  ? 1
                  : 0,
    );

  /**
   * An `ImportDecl` with the name tokens of its (sorted) bindings: a binding written once
   * (`{ Card }`, a re-export, a default import) has one row, on its `local` atom.
   */
  const importDeclWithNames = (
    atoms: readonly string[],
    bindings: readonly (readonly [string, string, string])[],
    names: ReadonlyMap<object, { readonly imported?: ts.Node; readonly local: ts.Node }>,
    flags?: DeclarationExportFlags,
  ): ProtoNode => {
    const base = atoms.length;
    const tokens = bindings.flatMap((binding, index) => {
      const spans = names.get(binding);
      return spans === undefined
        ? []
        : ([
            [base + 3 * index + 1, spans.imported],
            [base + 3 * index + 2, spans.local],
          ] as const);
    });
    return proto("ImportDecl", [...atoms, ...bindings.flat()], [], flags, nameTokens(tokens));
  };

  /**
   * One authored import statement lowers to exactly one node in place: an
   * `ImportDecl`, a `NamespaceImportDecl` or a `SideEffectImport`, storing its target, never
   * routed. Value bindings also join the lowering-local `imports` list with the authored specifier.
   */
  const collectImport = (node: ts.ImportDeclaration): ProtoNode => {
    if (!ts.isStringLiteral(node.moduleSpecifier)) return unsupported(node);
    const specifier = node.moduleSpecifier.text;
    const clause = node.importClause;
    const removeImport = (detail: string): never => {
      throw new NormalizeError("KST_SIDE_EFFECT_IMPORT_UNSUPPORTED", detail, {
        id: "remove-import",
        params: { specifier },
      });
    };
    /** `import "./m"` and its spelling `import {} from "./m"`: one node, one set of refusals. */
    const sideEffectImport = (): ProtoNode => {
      if (specifier.endsWith(".css")) {
        if (specifier.endsWith(".module.css")) {
          throw new NormalizeError(
            "KST_CSS_MODULES_UNSUPPORTED",
            `CSS Modules import ${JSON.stringify(specifier)} is deferred; global CSS side-effect imports only are admitted`,
            { id: "use-global-css", params: { specifier } },
          );
        }
        if (moduleHasServerDirective) {
          return removeImport(
            `server module cannot select browser CSS ${JSON.stringify(specifier)}`,
          );
        }
        // A stylesheet outside the project is never selectable: the repair is removal.
        const css = importTargets(specifier);
        if (isImportTargetRefusal(css) && css.refusal === "escape") {
          return removeImport(`CSS import ${JSON.stringify(specifier)} escapes the project root`);
        }
      }
      const target = importTarget(specifier, node.moduleSpecifier, "side-effect");
      return proto("SideEffectImport", [target.kind, target.target]);
    };
    if (!clause) {
      // Upstream's server-only marker: a module fact, not a package link.
      if (specifier === SERVER_ONLY_MARKER)
        return proto("SideEffectImport", ["package", SERVER_ONLY_MARKER]);
      if (!isProjectSpecifier(specifier)) {
        // A package side-effect import has no meaning under capability-only effect.
        return removeImport(
          `side-effect import "${specifier}" is not admitted; a package is imported only to name its exports — remove it or use named imports`,
        );
      }
      return sideEffectImport();
    }
    const named = clause.namedBindings;
    // Project modules and npm packages have a default to import; karst modules have none.
    const karstModule =
      specifier === "karst" || specifier.startsWith("karst/") || specifier.startsWith("@karst/");
    const packageDefault = (): never =>
      failNamedOnly(
        `default imports of karst modules are not admitted; import ${JSON.stringify(specifier)}'s named exports`,
      );
    if (clause.name !== undefined && karstModule) return packageDefault();
    // `import X from "m"` is the binding `{ default as X }`: one NF form for both spellings.
    const defaultBinding =
      clause.name === undefined
        ? undefined
        : (() => {
            if (named !== undefined && ts.isNamespaceImport(named)) return unsupported(node);
            platformControlImport(clause.name, specifier, undefined);
            const local = bindingName(clause.name, "import-alias");
            const mode = clause.isTypeOnly ? "type" : "value";
            if (mode === "value") imports.push({ local, imported: "default", specifier });
            return [mode, "default", local] as const;
          })();
    const bindingNames = new Map<
      object,
      { readonly imported?: ts.Node; readonly local: ts.Node }
    >();
    if (defaultBinding !== undefined) bindingNames.set(defaultBinding, { local: clause.name! });
    if (defaultBinding !== undefined && named === undefined) {
      const target = importTarget(specifier, node.moduleSpecifier);
      return importDeclWithNames(
        [target.kind, target.target, ...(clause.isTypeOnly ? [TYPE_ONLY_IMPORT_ATOM] : [])],
        [defaultBinding],
        bindingNames,
      );
    }
    if (!named) return unsupported(node);
    if (ts.isNamespaceImport(named)) {
      // Vehicle (non-project) namespace imports are Solid's ordinary form. The later
      // project/tier specifier gate still refuses an unavailable specifier with KST_UNRESOLVED_IMPORT.
      // Project-relative namespace imports stay named-only (KST_IMPORT_EXPORT_FORM_UNSUPPORTED): a project module
      // has no star export.
      if (isProjectSpecifier(specifier)) {
        return failNamedOnly(
          "namespace imports are not admitted for project modules; use named imports",
        );
      }
      platformControlImport(named.name, specifier, undefined);
      const local = bindingName(named.name, "import-alias");
      const mode = clause.isTypeOnly ? "type" : "value";
      if (mode === "value") imports.push({ local, imported: "*", specifier });
      const members = new Set(namespaceTypeQueryMembers.get(local));
      for (const member of namespaceJsxMembers().get(local) ?? []) members.add(member);
      const target = importTarget(specifier, node.moduleSpecifier);
      return proto("NamespaceImportDecl", [
        target.kind,
        target.target,
        mode,
        local,
        ...[...members].sort(),
      ]);
    }
    if (!ts.isNamedImports(named)) return unsupported(node);
    if (named.elements.length === 0 && defaultBinding === undefined) {
      if (clause.isTypeOnly)
        return removeImport(
          `\`import type {} from ${JSON.stringify(specifier)}\` imports nothing; remove it`,
        );
      if (!isProjectSpecifier(specifier)) {
        return removeImport(
          `\`import {} from ${JSON.stringify(specifier)}\` imports nothing from a package; remove it`,
        );
      }
      return sideEffectImport();
    }
    const bindings: Array<readonly [mode: "type" | "value", imported: string, local: string]> =
      defaultBinding === undefined ? [] : [defaultBinding];
    for (const el of named.elements) {
      const imported = (el.propertyName ?? el.name).text;
      if (imported === "default" && karstModule) return packageDefault();
      platformControlImport(el.name, specifier, imported);
      const local = bindingName(el.name, "import-alias");
      // A binding's `type` keyword outside `import type` is a spelling: settling gives its mode.
      const mode = clause.isTypeOnly ? "type" : "value";
      if (mode === "value") imports.push({ local, imported, specifier });
      if (mode === "value" && el.isTypeOnly) typeSpelledImports.add(local);
      const binding = [mode, imported, local] as const;
      bindingNames.set(
        binding,
        el.propertyName === undefined
          ? { local: el.name }
          : { imported: el.propertyName, local: el.name },
      );
      bindings.push(binding);
    }
    const target = importTarget(specifier, node.moduleSpecifier);
    return importDeclWithNames(
      [target.kind, target.target, ...(clause.isTypeOnly ? [TYPE_ONLY_IMPORT_ATOM] : [])],
      sortedBindings(bindings),
      bindingNames,
    );
  };

  /**
   * `export { a, type B } from "./m"` lowers to an exported ImportDecl whose
   * local atom is the re-exported name. It binds no local name. Project
   * resolution requires each name to be declared or re-exported by the target.
   */
  const collectReExport = (node: ts.ExportDeclaration, clause: ts.NamedExports): ProtoNode => {
    if (node.moduleSpecifier === undefined || !ts.isStringLiteral(node.moduleSpecifier)) {
      return unsupported(node);
    }
    if (node.attributes !== undefined) return unsupported(node.attributes);
    const specifier = node.moduleSpecifier.text;
    if (!isProjectSpecifier(specifier)) {
      return failNamedOnly(
        `re-export from ${JSON.stringify(specifier)} is not admitted; a module re-exports only project modules`,
      );
    }
    if (clause.elements.length === 0) {
      return failNamedOnly(
        `\`export {} from ${JSON.stringify(specifier)}\` re-exports nothing; remove it`,
      );
    }
    const bindingNames = new Map<
      object,
      { readonly imported?: ts.Node; readonly local: ts.Node }
    >();
    const bindings = sortedBindings(
      clause.elements.map((element) => {
        const name = bindingName(element.name as ts.Identifier, "import-alias");
        const binding = [
          node.isTypeOnly || element.isTypeOnly ? "type" : "value",
          name,
          name,
        ] as const;
        bindingNames.set(binding, { local: element.name });
        return binding;
      }),
    );
    for (let index = 1; index < bindings.length; index += 1) {
      if (bindings[index]![1] === bindings[index - 1]![1]) {
        return failNamedOnly(`${JSON.stringify(bindings[index]![1])} is re-exported twice`);
      }
    }
    const target = importTarget(specifier, node.moduleSpecifier);
    return importDeclWithNames(
      [target.kind, target.target, ...(node.isTypeOnly ? [TYPE_ONLY_IMPORT_ATOM] : [])],
      bindings,
      bindingNames,
      { exported: true },
    );
  };

  /** A parameter list spans its parameters, or the empty position inside `()`. */
  const params = (
    list: ts.NodeArray<ts.ParameterDeclaration>,
    context: "function-parameter" | "arrow-parameter",
    d = 0,
  ): ProtoNode => {
    const lowered = proto(
      "ParamList",
      [],
      list
        .map((p, i) => {
          // Optional named slots retain their type syntax without changing runtime
          // binding. Constructor properties and invalid optional patterns refuse.
          if (
            p.modifiers?.length ||
            (p.questionToken && (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken))
          )
            return unsupported(p);
          // TypeScript's `this` parameter annotates the receiver; it binds no name and takes no
          // argument (`callParams`). An arrow has no `this` parameter (`bindingName` refuses it).
          if (
            context === "function-parameter" &&
            ts.isIdentifier(p.name) &&
            p.name.text === "this"
          ) {
            // The parser refuses `this?`, `this = v` and `...this`.
            if (i !== 0) return fail("a `this` parameter must be the first parameter");
            return proto(
              "Param",
              ["this"],
              [typeSlot(p.type), proto("Missing")],
              undefined,
              nameTokens([[0, p.name]]),
            );
          }
          if (p.dotDotDotToken) {
            if (p.initializer) return fail("a rest parameter cannot have a default");
            if (i !== list.length - 1) return fail("rest parameter must be last");
            return proto(
              "PatternParam",
              [],
              [typeSlot(p.type), restElement(p.name, context, p), proto("Missing")],
            );
          }
          const type = typeSlot(p.type);
          const defaultValue = (): ProtoNode =>
            p.initializer === undefined ? proto("Missing") : expr(p.initializer, d + 1);
          if (ts.isIdentifier(p.name)) {
            const atoms = [bindingName(p.name, context), ...(p.questionToken ? ["optional"] : [])];
            return proto(
              "Param",
              atoms,
              [type, defaultValue()],
              undefined,
              nameTokens([[0, p.name]]),
            );
          }
          // An optional pattern parameter refuses above (TypeScript rejects it in an implementation).
          const target = bindingTarget(p.name, context, d + 1);
          const value = defaultValue();
          admitEnvPatternKeys(p.name, value);
          return proto("PatternParam", [], [type, target, value]);
        })
        .map((param, i) => debugOrigin(param, list[i]!)),
    );
    return paramListSpanned(sf, lowered, list);
  };

  const toBlock = (stmt: ts.Statement, d: number): ProtoNode => {
    const statements = ts.isBlock(stmt) ? stmt.statements : [stmt];
    const block = withComponentPropShadows(statementBindingNames(statements), () =>
      proto("Block", [], stmts(statements, d)),
    );
    return ts.isBlock(stmt)
      ? withAuthoredSourceSpan(block, { start: stmt.getStart(sf), end: stmt.end })
      : block;
  };

  const authoredBlock = (
    sourceBlock: ts.Block,
    statements: readonly ts.Statement[],
    d: number,
  ): ProtoNode =>
    withAuthoredSourceSpan(proto("Block", [], stmts(statements, d)), {
      start: sourceBlock.getStart(sf),
      end: sourceBlock.end,
    });

  /** Top-level import locals by imported name (`*` for a namespace) and specifier, for JSX head checks. */
  let headImports: Map<string, Readonly<{ imported: string; specifier: string }>> | undefined;
  const topLevelImportLocals = (): ReadonlyMap<
    string,
    Readonly<{ imported: string; specifier: string }>
  > => {
    if (headImports !== undefined) return headImports;
    headImports = new Map();
    for (const statement of sf.statements) {
      const named =
        ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
          ? statement.importClause?.namedBindings
          : undefined;
      if (named === undefined) continue;
      const specifier = ((statement as ts.ImportDeclaration).moduleSpecifier as ts.StringLiteral)
        .text;
      if (ts.isNamespaceImport(named))
        headImports.set(named.name.text, { imported: "*", specifier });
      else
        for (const element of named.elements) {
          headImports.set(element.name.text, {
            imported: (element.propertyName ?? element.name).text,
            specifier,
          });
        }
    }
    return headImports;
  };

  const jsxName = (name: ts.JsxTagNameExpression): string => {
    const path = jsxHeadPath(name);
    if (path === undefined)
      return failElement(
        "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
        "JSX namespaced tag names are not admitted",
      );
    refuseHydrationIslandHead(sf, name, path, topLevelImportLocals());
    const tag = path.join(".");
    // Preserve the authored canonical key. Native-vs-component classification
    // is structural; no storage-only namespace prefix participates.
    return tag;
  };

  const propValue = (node: ts.Expression, d: number): ProtoNode =>
    ts.isParenthesizedExpression(node)
      ? propValue(node.expression, d + 1)
      : debugOrigin(lowerPropValue(node, d), node);

  const lowerPropValue = (node: ts.Expression, d: number): ProtoNode => {
    if (d > MAX_NF_DEPTH) return failDepth();
    if (ts.isParenthesizedExpression(node)) return propValue(node.expression, d + 1);
    if (ts.isIdentifier(node)) return identUse(node);
    if (ts.isNumericLiteral(node)) return proto("NumLit", [numAtom(node)]);
    if (ts.isStringLiteral(node)) return proto("StrLit", [node.text]);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return proto("BoolLit", ["true"]);
    if (node.kind === ts.SyntaxKind.FalseKeyword) return proto("BoolLit", ["false"]);
    if (node.kind === ts.SyntaxKind.NullKeyword) return proto("NullLit");
    if (ts.isObjectLiteralExpression(node)) {
      return proto(
        "ObjectLit",
        [],
        node.properties.map((p) => {
          if (ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name)) {
            return debugOrigin(
              proto("Prop", [propKey(p.name)], [propValue(p.initializer, d + 1)]),
              p,
            );
          }
          if (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer) {
            return debugOrigin(proto("Prop", [p.name.text], [identUse(p.name)]), p);
          }
          return failElement(
            "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
            "object attribute values admit only ordinary Prop entries",
          );
        }),
      );
    }
    if (ts.isArrayLiteralExpression(node)) {
      return proto(
        "ArrayLit",
        [],
        node.elements.map((item) => {
          if (ts.isOmittedExpression(item)) {
            return failElement(
              "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
              "array attribute values do not admit holes",
            );
          }
          return propValue(item, d + 1);
        }),
      );
    }
    return failElement(
      "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      `attribute value is outside PropValue grammar: ${ts.SyntaxKind[node.kind]}`,
    );
  };

  const jsxElement = (node: ts.JsxElement | ts.JsxSelfClosingElement, d: number): ProtoNode => {
    if (d > MAX_NF_DEPTH) return failDepth();
    const opening = ts.isJsxElement(node) ? node.openingElement : node;
    // Explicit type arguments (`<SelectValue<string>>`) are identity-bearing,
    // so the printed source type-checks the authored source.
    const typeArguments = typeArgList(opening.typeArguments);
    // Resolved up front so platform contracts can drive
    // slot admissibility while attributes lower.
    const tag = jsxName(opening.tagName);
    const names = new Set<string>();
    const lowerAttribute = (attribute: ts.JsxAttributeLike): ProtoNode | null => {
      if (ts.isJsxSpreadAttribute(attribute)) {
        return debugOrigin(proto("SpreadAttr", [], [expr(attribute.expression, d + 1)]), attribute);
      }
      const authoredName = ts.isIdentifier(attribute.name)
        ? attribute.name.text
        : `${attribute.name.namespace.text}:${attribute.name.name.text}`;
      const name = ts.isIdentifier(attribute.name)
        ? canonicalClassAttributeName(authoredName)
        : authoredName;
      if (names.has(name))
        return failElement("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD", `duplicate JSX attribute ${name}`);
      names.add(name);

      // A lowercase `on*` name is a plain attribute in Solid 2.0, so a function value would render as
      // text and never run; the compiler refuses an `on:` name whatever its value. Both refuse with
      // the camelCase handler name.
      const literal =
        attribute.initializer !== undefined &&
        ts.isJsxExpression(attribute.initializer) &&
        attribute.initializer.expression !== undefined
          ? unwrapParens(attribute.initializer.expression)
          : undefined;
      const inert = inertEventAttributeRefusal(
        tag,
        name,
        literal !== undefined && (ts.isArrowFunction(literal) || ts.isFunctionExpression(literal)),
      );
      if (inert !== null) {
        throw new NormalizeError("KST_LOWERCASE_EVENT_ATTRIBUTE", inert.detail, {
          id: "rename-event-attribute",
          params: {
            name: inert.name,
            replacement: inert.replacement,
            ...candidateSpanParams(sf, attribute.name.getStart(sf), attribute.name.end),
          },
        });
      }

      // Ordinary Solid refs are values, not Karst attachment wires: a variable,
      // a callback, or any expression Solid accepts (`props.ref`, `obj.el`,
      // `mk()`) stays an ordinary `ref` Attr evaluated at the element.
      // A `ref` with no expression (`<div ref />`, `ref="x"`) is an ordinary attribute value
      // the type verdict refuses.
      if (
        name === "ref" &&
        attribute.initializer !== undefined &&
        ts.isJsxExpression(attribute.initializer) &&
        attribute.initializer.expression !== undefined
      ) {
        const e = unwrapParens(attribute.initializer.expression);
        return proto(
          "Attr",
          ["ref"],
          [tryContextualPropRead(e) ?? (ts.isIdentifier(e) ? identUse(e) : expr(e, d + 1))],
        );
      }

      let value: ProtoNode;
      if (!attribute.initializer) {
        value = proto("BoolLit", ["true"]);
      } else if (ts.isStringLiteral(attribute.initializer)) {
        value = debugOrigin(
          proto("StrLit", [decodeJsxEntities(attribute.initializer.text)]),
          attribute.initializer,
        );
      } else if (ts.isJsxExpression(attribute.initializer) && attribute.initializer.expression) {
        const e = attribute.initializer.expression;
        const slot = platformAttrSlotOf(tag, name);
        if (slot?.kind === "view") {
          // A native fallback is an ordinary SolidElement expression. Keep
          // its authored evaluation site; installed Solid types decide
          // compatibility, as for other compiled component props.
          value = tryContextualPropRead(e) ?? expr(e, d + 1);
        } else if (slot?.kind === "errorFallback") {
          // Errored owns the one platform fallback slot that also accepts a
          // callback. Preserve the ordinary compiled expression and let the
          // exact installed Solid declaration decide its value/signature.
          value = tryContextualPropRead(e) ?? expr(e, d + 1);
        } else if (slot?.kind === "read") {
          // Platform read slot: the zero-arg
          // getter read spelling (`when={editing()}`). Kind-driven admissibility
          //  runs post-parse in enforcePlatformReadSlotKinds. In a
          // component body a prop-path read also admits (`each={props.item.x}`).
          // General read-position expressions also admit when
          // tryPropRead fails and the shape is not a bare getter (not lifted).
          const propRead = tryContextualPropRead(e);
          if (nativeComponentDepth > 0) {
            // Native Show accepts ordinary truthy/falsy values. Capture
            // checks remain separate from structural read-wire syntax.
            value = propRead ?? expr(e, d + 1);
          } else if (propRead !== undefined) {
            value = propRead;
          } else if (isBareGetterCallExpr(e)) {
            const inner = unwrapParens(e) as ts.CallExpression;
            // Lexical fail-closed: a name bound by the enclosing template item
            // param (or a destructured prop local) is NOT a readable
            // declaration — a same-named module memo must not make
            // `each={group()}` appear admissible when `group` is the binder.
            const callee = (inner.expression as ts.Identifier).text;
            // Component params survive For REPLACE (componentParamLocals);
            // template binders via walker-env query (Important #8).
            if (componentParamLocalSet.has(callee) || isEnclosingTemplateBinder(callee)) {
              return failElement(
                "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
                `platform read slot ${name} cannot call a template/prop binding as a readable — use a prop-path read (e.g. ${name}={item.path})`,
              );
            }
            value = callUse(inner, identUse(inner.expression as ts.Identifier), []);
          } else {
            // Read-position expression. Lift-iff-reactive.
            value = lowerAttrOrChildExpr(e, d + 1);
            rejectTemplateBinderEscape(value);
          }
        } else if (slot?.kind === "each") {
          // Preserve the authored `For.each` expression. Solid's installed
          // overloads decide whether it is iterable in the selected keyed mode.
          value = tryContextualPropRead(e) ?? expr(e, d + 1);
        } else if (slot?.kind === "keyFn") {
          // Platform key selector: either installed boolean keyed mode or any
          // expression for the selector (`keyed={(row) => row.id}`, `keyed={keyOf}`).
          // Its type is checked by the generated project types.
          const inner = unwrapParens(e);
          if (
            inner.kind === ts.SyntaxKind.FalseKeyword ||
            inner.kind === ts.SyntaxKind.TrueKeyword
          ) {
            value = proto("BoolLit", [inner.kind === ts.SyntaxKind.TrueKeyword ? "true" : "false"]);
          } else {
            value = expr(inner, d + 1);
            // A key selector returns an ordinary value, never a view — an element-bodied
            // arrow here would smuggle an Element outside its structural homes.
            const selectorBody = FunctionLike.is(value) ? FunctionLike.body(value) : undefined;
            if (selectorBody?.kind === "Element" || selectorBody?.kind === "Fragment") {
              return failElement(
                "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
                PLATFORM_SLOT_ADMISSION.keyFn.detail(name),
              );
            }
          }
        } else {
          // In a component body a prop-path read is admitted directly in attribute
          // position; everywhere else it stays a member-access reject.
          const propRead = tryContextualPropRead(e);
          if (propRead !== undefined) {
            value = propRead;
          } else if (!/^on[A-Z]/.test(name)) {
            // Bare identifier calls lower to Call[Ident]. Specialized platform
            // read slots validate a readable declaration after parsing;
            // ordinary value attrs may call a lexical helper. Bind slots (on*)
            // use their exact direct-factory branch below.
            // Non-bare-getter expressions in component bodies
            // lower as memo-body-slice subtrees (derived-inline `__m_`).
            if (isBareGetterCallExpr(e)) {
              const inner = unwrapParens(e) as ts.CallExpression;
              value = callUse(inner, identUse(inner.expression as ts.Identifier), []);
            } else if (isOrdinaryComponentTag(tag) && ts.isIdentifier(unwrapParens(e))) {
              value = identUse(unwrapParens(e) as ts.Identifier);
            } else if (containsJsx(e)) {
              // Once a component value contains JSX, lower the complete value
              // through the ordinary expression grammar. This admits nested
              // arrays/objects/calls as well as a JSX value at the slot root.
              value = expr(e, d + 1);
            } else if (ts.isArrowFunction(unwrapParens(e)) && !PLATFORM_CONTROLS.has(tag)) {
              value = expr(e, d + 1);
            } else if (ts.isArrowFunction(unwrapParens(e))) {
              // An undeclared attribute of a platform control takes no callback; the NF
              // validator refuses the same value (`validateKindContext`).
              return failElement(
                "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
                `arrow-valued attribute ${name} is admissible only on a platform key slot or bind-position on[A-Z] attribute`,
              );
            } else {
              // PropValue | lift-iff-reactive | constant inline.
              value = lowerAttrOrChildExpr(e, d + 1);
              rejectTemplateBinderEscape(value);
            }
          } else {
            // Bind position (`onTap`…): any expression, evaluated at the element as written
            // (a factory call, a member, a conditional); installed Solid typing owns whether
            // it is a compatible handler. An inline arrow keeps its `__h_` lift identity.
            const bindInner = unwrapParens(e);
            value = ts.isArrowFunction(bindInner)
              ? lowerBindArrow(bindInner, d + 1)
              : ts.isIdentifier(bindInner)
                ? identUse(bindInner)
                : expr(bindInner, d + 1);
          }
        }
      } else {
        return failElement(
          "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
          `attribute ${name} has no PropValue expression`,
        );
      }
      // Platform slot admissibility (#472). THE
      // authority for what a platform attr slot admits, sited here — after
      // every spelling arm above has produced its lowered `value` — so the rule
      // is a property of the slot and not of the arm the author's spelling took.
      // The arms may still refuse earlier when they must STEER lowering (a view
      // slot has to know it holds JSX before lowering the subtree into the prop
      // slot); those refusals draw their wording from the same table, so the two
      // spellings of one inadmissible value cannot drift apart.
      const platformSlot = platformSlotOf(tag, name);
      if (platformSlot !== undefined) {
        const rule = PLATFORM_SLOT_ADMISSION[platformSlot.kind];
        if (rule.enforced && !rule.admits(value.kind)) {
          return failElement("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD", rule.detail(name));
        }
      }
      // Structural edits and source lowering admit the same complete handler value.
      const handlerRefusal = handlerValueRefusal(name, value);
      if (handlerRefusal !== null) {
        throw new NormalizeError(handlerRefusal.code, handlerRefusal.detail);
      }
      // `className` takes the SAME value grammar as every other attribute
      // It used to require a `StrLit` here, which made it the one
      // attribute excluded from the lift-iff-reactive slice — `title={open() ?
      // "a" : "b"}` admitted and the identical className refused KST_INVALID_JSX_ATTRIBUTE_OR_CHILD — and
      // which made the KST_CLASS_STRING_NOT_STATIC dynamic-class degrade unreachable from an authored
      // module, because this jail fired before any class-string parse ran. A
      // A static literal lowers to `StrLit` with its authored class bytes intact;
      // a reactive expression lifts in place, identified by its own content id,
      // and priced by the degrade.
      // NF admits no inline server function directly as an attribute value
      // (the `Attr` value slot); refuse with a coded repair instead of a schema throw.
      if (InlineServerFunction.is(value)) {
        return failServerOperation(
          `attribute ${name} cannot hold an inline server function directly; pass an arrow that calls it, for example ${name}={() => (async () => { "use server"; ... })()}`,
          { callSite: "<inline>" },
        );
      }
      return proto("Attr", [name], [value]);
    };
    const attrs = opening.attributes.properties
      .map((attribute): ProtoNode | null => {
        try {
          const lowered = lowerAttribute(attribute);
          return lowered !== null && lowered.kind === "Attr" && ts.isJsxAttribute(attribute)
            ? debugOrigin(nameSpanned(lowered, 0, attribute.name), attribute)
            : lowered;
        } catch (error) {
          // A refused bind-position (`on[A-Z]`) value is located at that value, not at the
          // enclosing statement.
          if (
            ts.isJsxAttribute(attribute) &&
            ts.isIdentifier(attribute.name) &&
            isJsxEventAttrName(attribute.name.text)
          ) {
            const initializer = attribute.initializer;
            locateRefusal(
              error,
              sf,
              initializer !== undefined &&
                ts.isJsxExpression(initializer) &&
                initializer.expression !== undefined
                ? initializer.expression
                : attribute,
            );
          }
          throw error;
        }
      })
      .filter((node): node is ProtoNode => node !== null);

    const children: ProtoNode[] = [];
    if (ts.isJsxElement(node)) {
      for (const child of node.children) {
        if (ts.isJsxText(child)) {
          pushJsxText(children, child, sf, { tag });
        } else if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
          children.push(jsxElement(child, d + 1));
        } else if (ts.isJsxFragment(child)) {
          children.push(jsxFragment(child, d + 1));
        } else if (ts.isJsxExpression(child) && child.expression === undefined) {
          // JSX comment containers are trivia, including `{/* ... */}`.
          continue;
        } else if (ts.isJsxExpression(child) && child.expression) {
          const inner = unwrapParens(child.expression);
          if (ts.isArrowFunction(inner) && platformSlotOf(tag, "children")?.kind === "template") {
            // The <For> template (lifts to a content-hash inline definition).
            children.push(lowerTemplateArrow(inner, d + 1));
            continue;
          }
          // A prop-path read is admitted as a JSX expression child inside a
          // component body. General read-position
          // expressions (`{draft().trim().length > 0}`, `{task.title}`) also
          // admit in BOTH contexts (component body + top-level) — tryPropRead
          // runs FIRST so prop/item-path reads never lift.
          const propRead = tryContextualPropRead(child.expression);
          if (propRead !== undefined) {
            children.push(propRead);
          } else if (isBareGetterCallExpr(child.expression)) {
            // Bare zero-arg getters as children stay Call (not lifted); other
            // shapes lower as the memo body slice. Both contexts.
            const inner = unwrapParens(child.expression) as ts.CallExpression;
            const callee = (inner.expression as ts.Identifier).text;
            // A function-valued prop (`{renderItem()}`) is called through its prop read.
            children.push(
              componentParamLocalSet.has(callee)
                ? lowerAttrOrChildExpr(child.expression, d + 1)
                : callUse(inner, identUse(inner.expression as ts.Identifier), []),
            );
          } else if (
            ts.isArrowFunction(inner) ||
            ts.isFunctionExpression(inner) ||
            containsJsx(inner)
          ) {
            children.push(expr(child.expression, d + 1));
          } else {
            // JSX may occur anywhere in a component value; the ordinary lift eligibility
            // rules still hold. Pure Ident/literal children stay unlifted content.
            const lowered = lowerAttrOrChildExpr(child.expression, d + 1);
            rejectTemplateBinderEscape(lowered);
            children.push(lowered);
          }
        } else {
          return failElement(
            "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
            "JSX child is outside the admitted component, template, or element grammar",
          );
        }
      }
    }
    // The Solid compiler passes `spread(el, props, hasChildren)` from the raw JSX children, so
    // content that renders nothing still keeps a spread's `children` out; the printed element,
    // with that content dropped, would render them.
    if (
      ts.isJsxElement(node) &&
      node.children.length > 0 &&
      children.length === 0 &&
      !isSolidComponentTag(tag) &&
      opening.attributes.properties.some(ts.isJsxSpreadAttribute)
    ) {
      return failJsxText(
        sf,
        { pos: opening.end, end: node.closingElement.getStart(sf) },
        "spread-content",
        `content of <${tag}> under a spread attribute renders nothing, so the installed Solid compiler drops the spread's children`,
      );
    }
    // `[AttrList, TypeArgs|Missing, RefWire|Missing, ...content]`; a Solid `ref` is an
    // ordinary Attr, so authored source never produces the structural RefWire.
    const element = proto(
      "Element",
      [tag],
      [
        attrs.length === 0
          ? withSpan(proto("AttrList"), opening.attributes.pos, opening.attributes.pos)
          : debugOriginAt(
              proto("AttrList", [], attrs),
              opening.attributes.properties[0]!.getStart(sf),
              opening.attributes.properties.at(-1)!.end,
            ),
        typeArguments,
        proto("Missing"),
        ...children,
      ],
      undefined,
      nameTokens([
        [0, opening.tagName],
        [0, ts.isJsxElement(node) ? node.closingElement.tagName : undefined, "closing"],
      ]),
    );
    return withAuthoredSourceSpan(element, { start: node.getStart(sf), end: node.end });
  };

  const containsJsx = (node: ts.Node): boolean => {
    let found = false;
    const visit = (current: ts.Node): void => {
      if (found) return;
      if (
        ts.isJsxElement(current) ||
        ts.isJsxSelfClosingElement(current) ||
        ts.isJsxFragment(current)
      ) {
        found = true;
        return;
      }
      ts.forEachChild(current, visit);
    };
    visit(node);
    return found;
  };

  const jsxFragment = (node: ts.JsxFragment, d: number): ProtoNode => {
    if (d > MAX_NF_DEPTH) return failDepth();
    const children: ProtoNode[] = [];
    for (const child of node.children) {
      if (ts.isJsxText(child)) {
        pushJsxText(children, child, sf, { tag: null });
      } else if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
        children.push(jsxElement(child, d + 1));
      } else if (ts.isJsxFragment(child)) {
        children.push(jsxFragment(child, d + 1));
      } else if (ts.isJsxExpression(child) && child.expression === undefined) {
        continue;
      } else if (ts.isJsxExpression(child) && child.expression) {
        const propRead = tryContextualPropRead(child.expression);
        if (propRead !== undefined) {
          children.push(propRead);
        } else {
          children.push(expr(child.expression, d + 1));
        }
      } else {
        return failElement("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD", "unsupported JSX fragment child");
      }
    }
    return withAuthoredSourceSpan(proto("Fragment", [], children), {
      start: node.getStart(sf),
      end: node.end,
    });
  };

  /**
   * Lower a `<For>` template arrow child
   * `{(task) => <TaskCard task={task}/>}` — to an `Arrow` whose body is an
   * ordinary compiled component value. The parameters use the ordinary arrow
   * grammar and open prop scopes over the body, so item reads (`{task.title}`,
   * `task={task}`) lower via the prop-path machinery; how many there are and
   * what Solid passes them is the installed `For` type's. The Arrow IS the
   * template definition body in the NF (print regenerates it in place); no
   * template identity is stored or hoisted.
   */
  const lowerTemplateArrow = (arrow: ts.ArrowFunction, d: number): ProtoNode => {
    if (arrow.modifiers?.length) {
      return failElement(
        "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
        "a template arrow must not be async",
      );
    }
    // Identifier, array-pattern and object-pattern binders, with defaults.
    // Defaults lower inside the template scope, as JavaScript evaluates them in
    // the parameter scope: a default naming a sibling binder reads that binder,
    // never a same-named outer template binder or component prop.
    const paramNames = arrow.parameters.flatMap((parameter) => tsBindingNames(parameter.name));
    const outerTemplateShadowCounts = new Map(
      paramNames.map((name) => [name, templateBinderShadowCounts.get(name)] as const),
    );
    // The template parameter is the innermost lexical binding. A same-named
    // component-local declaration must not hide it from PropRead lowering.
    for (const name of paramNames) templateBinderShadowCounts.delete(name);
    templateBinderStack.push(paramNames);
    componentValueDepth += 1;
    let paramList: ProtoNode;
    let body: ProtoNode;
    try {
      [paramList, body] = withComponentPropShadows(
        paramNames,
        () =>
          [
            params(arrow.parameters, "arrow-parameter", d + 1),
            ts.isBlock(arrow.body) ? toBlock(arrow.body, d + 1) : expr(arrow.body, d + 1),
          ] as const,
        false,
      );
    } finally {
      componentValueDepth -= 1;
      templateBinderStack.pop();
      for (const [name, count] of outerTemplateShadowCounts) {
        if (count === undefined) templateBinderShadowCounts.delete(name);
        else templateBinderShadowCounts.set(name, count);
      }
    }
    return debugOrigin(
      proto("Arrow", [], [paramList, typeSlot(arrow.type), body, ...arrowTypeParamsTail(arrow)]),
      arrow,
    );
  };

  /**
   * Lower a bind-position inline arrow (`onTap={() => setEditing(true)}`).
   * Parameters use the ordinary arrow grammar; the body admits exactly the
   * existing named `action` body slice (the same `expr`/`toBlock` walk). Body
   * violations fail closed as KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED `name-this-handler`. Identity
   * `__h_<blake3>` is DERIVED on demand via `handlerLiftName` (hash.ts); the
   * Arrow stays inline.
   */
  const lowerBindArrow = (arrow: ts.ArrowFunction, d: number): ProtoNode => {
    // JSX of any form is outside the handler body slice (direct body, return,
    // array/call/object nesting). Catch up front so shapes never leak to
    // KST_MALFORMED_WIRE_INPUT (IR Element containment) or KST_INVALID_JSX_ATTRIBUTE_OR_CHILD (fragment) — bind-position
    // steers with `name-this-handler` only.
    // Counted recursion honors MAX_NF_DEPTH → KST_SOURCE_NESTING_DEPTH_EXCEEDED (never a host RangeError).
    const rejectJsxInBindBody = (node: ts.Node, depth: number): void => {
      if (depth > MAX_NF_DEPTH) return failDepth();
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
        return failBindArrow(
          arrow,
          "bind-position arrow body is outside the handler body slice (JSX is not admitted); remove the JSX, or move the body into a named function and pass its name",
        );
      }
      ts.forEachChild(node, (child) => rejectJsxInBindBody(child, depth + 1));
    };
    rejectJsxInBindBody(arrow.body, d + 1);
    // Same lowering as a named handler body — remap out-of-slice grammar
    // failures to KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED so bind-position steers with `name-this-handler`
    // rather than the generic NF-slice / element codes.
    // KST_JSX_IN_SERVER_CODE is emitted by the later placement pass (outside this try) — not remapped here.
    try {
      return expr(arrow, d);
    } catch (e) {
      if (
        e instanceof NormalizeError &&
        (e.code === "KST_UNSUPPORTED_SOURCE_FORM" ||
          e.code === "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD")
      ) {
        return failBindArrow(
          arrow,
          `bind-position arrow body is outside the handler body slice (${e.detail}); move the body into a named function and pass its name`,
        );
      }
      throw e;
    }
  };

  /** True when `node` is a bare zero-argument identifier call `name()`. */
  const isBareGetterCallExpr = (node: ts.Expression): boolean => {
    const inner = unwrapParens(node);
    return (
      ts.isCallExpression(inner) &&
      !inner.questionDotToken &&
      !inner.typeArguments?.length &&
      inner.arguments.length === 0 &&
      ts.isIdentifier(inner.expression)
    );
  };

  /**
   * Pure PropValue trees: literals, Ident, and ObjectLit/ArrayLit whose
   * every nested value is itself pure PropValue. Object/array roots that
   * contain a reactive read/call lift; constant ones stay inline.
   */
  const isPurePropValueExpr = (node: ts.Expression): boolean => {
    const n = unwrapParens(node);
    if (ts.isIdentifier(n)) return true;
    if (ts.isNumericLiteral(n) || ts.isStringLiteral(n)) return true;
    if (ts.isNoSubstitutionTemplateLiteral(n)) return true;
    if (
      n.kind === ts.SyntaxKind.TrueKeyword ||
      n.kind === ts.SyntaxKind.FalseKeyword ||
      n.kind === ts.SyntaxKind.NullKeyword
    ) {
      return true;
    }
    if (ts.isObjectLiteralExpression(n)) {
      for (const p of n.properties) {
        if (ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name)) {
          if (!isPurePropValueExpr(p.initializer)) return false;
          continue;
        }
        if (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer) {
          continue; // Ident value — pure
        }
        // Method/accessor/spread/computed key → not pure PropValue.
        return false;
      }
      return true;
    }
    if (ts.isArrayLiteralExpression(n)) {
      for (const item of n.elements) {
        // A hole stays on the PropValue reject path (KST_INVALID_JSX_ATTRIBUTE_OR_CHILD).
        if (ts.isOmittedExpression(item)) return true;
        // A spread element is an expression: the literal lowers through `expr`.
        if (ts.isSpreadElement(item)) return false;
        if (!isPurePropValueExpr(item)) return false;
      }
      return true;
    }
    return false;
  };

  /**
   * A method or accessor in an object literal value, or a hole in an array literal value, refuses
   * exact KST_INVALID_JSX_ATTRIBUTE_OR_CHILD, never KST_UNSUPPORTED_SOURCE_FORM or an admitted method via the general expression walker. Only
   * the literal written as the value is checked. Computed keys and spread members admit.
   */
  const refuseAttrLiteralMembers = (node: ts.Expression): void => {
    const n = unwrapParens(node);
    if (
      ts.isObjectLiteralExpression(n) &&
      n.properties.some(
        (p) =>
          ts.isMethodDeclaration(p) ||
          ts.isGetAccessorDeclaration(p) ||
          ts.isSetAccessorDeclaration(p),
      )
    ) {
      failElement(
        "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
        "object attribute values admit only Prop and spread entries",
      );
    }
    if (ts.isArrayLiteralExpression(n) && n.elements.some((item) => ts.isOmittedExpression(item))) {
      failElement(
        "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
        "array attribute values do not admit holes",
      );
    }
  };

  /**
   * Lower a read-position expression (`invalid={!valid()}`,
   * `{draft.trim.length > 0}`). Admits exactly
   * the named `createMemo` zero-param-arrow body slice (via `expr`); a write
   * in it is admitted and runs when the expression evaluates, as in Solid.
   * Identity `__m_<blake3>` is DERIVED on demand via `memoLiftName`; the
   * expression stays inline (never hoisted). tryPropRead + bare-getter + pure
   * PropValue paths run BEFORE this.
   */
  const lowerReadExpr = (node: ts.Expression, d: number): ProtoNode => {
    // JSX of any form is outside the memo body slice in expression
    // position (attr/child). Catch up front so shapes never leak to KST_JSX_IN_SERVER_CODE.
    const rejectJsxInReadExpr = (n: ts.Node, depth: number): void => {
      if (depth > MAX_NF_DEPTH) return failDepth();
      if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
        return failElement(
          "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
          "JSX is not admitted inside a read-position expression",
        );
      }
      ts.forEachChild(n, (child) => rejectJsxInReadExpr(child, depth + 1));
    };
    rejectJsxInReadExpr(node, d + 1);
    // Same expression walk as named `createMemo(() => …)` bodies. KST_UNSUPPORTED_SOURCE_FORM
    // (an operator outside BINARY_OPS) stays KST_UNSUPPORTED_SOURCE_FORM — no new expression power.
    return expr(node, d);
  };

  /**
   * Classify a non-bind, non-platform-slot expression attr/child value:
   * pure PropValue → propValue; any other expression → lowerReadExpr; an
   * object method or accessor or an array hole → KST_INVALID_JSX_ATTRIBUTE_OR_CHILD exactly.
   *
   * Lift-iff-reactive is decided on the LOWERED NF with the same classifier
   * the `memoLiftName` mint path uses (one verdict — normalize never
   * admits an expression whose `__m_` mint would refuse as constant).
   */
  const lowerAttrOrChildExpr = (e: ts.Expression, d: number): ProtoNode => {
    refuseAttrLiteralMembers(e);
    if (isPurePropValueExpr(e)) {
      return propValue(e, d);
    }
    return lowerReadExpr(e, d);
  };

  /**
   * Template posture (template param REPLACES enclosing scope): a free Ident that
   * names any enclosing template binder must not appear in a lifted expression
   * (would launder `{group.name}` past tryPropRead). Nested arrow parameters
   * shadow the binder — `xs.map(item => item.id)` is legal inside a `<For>`
   * whose binder is `item`. Fail closed KST_INVALID_JSX_ATTRIBUTE_OR_CHILD with a prop-path-read steer.
   *
   * Binder set derives from the walker template layer (production
   * `withTemplateBinders` — Important #8): no independent stack-only semantics.
   */
  const rejectTemplateBinderEscape = (n: ProtoNode): void => {
    if (templateBinderStack.length === 0) return;
    // Same walker-env query as bare-getter fencing (Important #8) — no
    // independent stack-only decision surface. Runtime-analysis walk: free Idents never sit
    // below a type edge.
    const walk = (node: ProtoNode, shadowed: ReadonlySet<string>): void => {
      if (Arrow.is(node) || FunctionExpr.is(node)) {
        const next = new Set(shadowed);
        const ownName = FunctionExpr.is(node) ? FunctionExpr.name(node) : undefined;
        if (ownName !== undefined) next.add(ownName);
        // Named and pattern parameters (`Param`, `PatternParam`) both shadow.
        for (const name of paramListBindingNames(FunctionLike.params(node))) next.add(name);
        for (let i = 0; i < childCount(node); i += 1) {
          if (isRuntimeChild(node, i)) walk(childAt(node, i), next);
        }
        return;
      }
      if (
        Ident.is(node) &&
        isEnclosingTemplateBinder(Ident.name(node)) &&
        !shadowed.has(Ident.name(node))
      ) {
        failElement(
          "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
          "JSX expression cannot capture a template binder as a free Ident — use a prop-path read on the current item only",
        );
      }
      for (let i = 0; i < childCount(node); i += 1) {
        if (isRuntimeChild(node, i)) walk(childAt(node, i), shadowed);
      }
    };
    walk(n, new Set());
  };

  /**
   * Exact empty module marker `export {}` (optionally with trailing `;`).
   * Print-derived dressing for private-only files — erase like imports; never
   * store in NF. Does not admit default/star/re-export or `export { name }` forms.
   */
  const isEmptyModuleMarker = (node: ts.ExportDeclaration): boolean => {
    if (node.isTypeOnly) return false;
    if (node.moduleSpecifier) return false;
    if (node.attributes || (node as { assertClause?: unknown }).assertClause) return false;
    const clause = node.exportClause;
    if (!clause) return false; // `export *` / bare forms — not the empty marker
    if (!ts.isNamedExports(clause)) return false;
    return clause.elements.length === 0;
  };

  /**
   * First-statement module `"use server"`.
   * Hoisted so `stmt` can refuse client constructs once the walk has seen it.
   * Nested `stmts` calls are d > 0 and never set this.
   */
  let moduleHasServerDirective = false;

  /** Runs a module-surface refusal located at `node` (BUG-005). */
  const refuseAt = (node: ts.Node, refuse: () => never): never => {
    try {
      return refuse();
    } catch (error) {
      locateRefusal(error, sf, node);
      throw error;
    }
  };
  const stmts = (list: readonly ts.Statement[], d: number): ProtoNode[] => {
    const out: ProtoNode[] = [];
    let seenAnyStatement = false;
    // The module directive prologue: the leading string-literal statements,
    // empty statements skipped (the project service's execution-directive scan).
    let inDirectivePrologue = d === 0;
    for (const s of list) {
      try {
        if (ts.isEmptyStatement(s)) continue; // pure formatting
        if (!(ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression)))
          inDirectivePrologue = false;
        if (d === 0 && isUseServerStatement(s)) {
          // An optional first-statement module directive. A later
          // one is the same defect the function-scoped path already refuses
          // (directiveIndex !== 0) and takes the same code.
          if (seenAnyStatement) {
            return failServerOperation(
              'a module "use server" directive must be the first statement of the module',
              { declaration: "<module>" },
            );
          }
          moduleHasServerDirective = true;
          seenAnyStatement = true;
          continue; // lowers to nothing
        }
        seenAnyStatement = true;
        // Imports are only legal at module scope; nested import is a TS parse error.
        // A directive prologue precedes imports; `import …; "use server"` is not-first.
        if (d === 0 && ts.isImportDeclaration(s)) {
          out.push(
            withAuthoredSourceSpan(collectImport(s), {
              start: s.getStart(sf),
              end: s.end,
            }),
          );
          continue;
        }
        // Server-function recognition precedes the named-only/default gate so an
        // anonymous/default attempted server declaration stays on KST_SERVER_FUNCTION_INVALID.
        if (ts.isFunctionDeclaration(s) && functionHasUseServer(s)) {
          out.push(stmt(s, d));
          continue;
        }
        // A module `"use server"` directive marks EXPORTED functions only. Call lowerServerFunction DIRECTLY — `stmt()` has
        // no parameter to carry the marker through. `namedExportFlag` cannot
        // decide this: it refuses AsyncKeyword, and `export async function` is
        // the InlineServerCallableDecl host.
        if (
          d === 0 &&
          moduleHasServerDirective &&
          ts.isFunctionDeclaration(s) &&
          functionIsNamedExport(s)
        ) {
          out.push(
            withAuthoredSourceSpan(
              withDeclarationName(
                liftInstanceMarkerV1(
                  sf,
                  s,
                  lowerServerFunction(s, d, "module"),
                  true,
                  options.catalogRecords,
                ),
                s,
              ),
              {
                start: s.getStart(sf),
                end: s.end,
              },
            ),
          );
          continue;
        }
        if (
          ts.isFunctionDeclaration(s) &&
          s.body?.statements.some(isTemplateUseServerStatement) === true
        ) {
          return failServerOperation(
            'the server tier marker is the string literal "use server"; a template literal declares nothing',
            { declaration: s.name?.text ?? "<anonymous>" },
          );
        }
        if (d === 0 && ts.isExportAssignment(s)) {
          continue;
        }
        // The admitted direct default subset is a named client function. Other
        // default declarations remain closed and keep the stable module-surface code.
        if (d === 0 && isExportDefaultStatement(s)) {
          if (
            !ts.isFunctionDeclaration(s) ||
            s.name === undefined ||
            moduleHasServerDirective ||
            functionHasUseServer(s)
          ) {
            return failNamedOnly(
              "default export is admitted only for a named client function declaration",
            );
          }
        }
        // Derived empty `export {}` marker — erase. A local export list was
        // consumed above; a named project re-export lowers to an exported
        // ImportDecl. Star and namespace re-exports stay closed.
        if (d === 0 && ts.isExportDeclaration(s)) {
          if (isEmptyModuleMarker(s)) continue;
          const clause = s.exportClause;
          if (clause === undefined || !ts.isNamedExports(clause)) {
            return failNamedOnly(
              "star and namespace re-exports are not admitted; re-export each name with `export { name } from`",
            );
          }
          if (moduleHasServerDirective) {
            return failNamedOnly(
              'a "use server" module exports only its own declarations, each with `export` on the declaration',
            );
          }
          if (s.moduleSpecifier === undefined) continue;
          out.push(
            withAuthoredSourceSpan(collectReExport(s, clause), {
              start: s.getStart(sf),
              end: s.end,
            }),
          );
          continue;
        }
        if (ts.isVariableStatement(s)) {
          // Each declarator keeps its original AST and lowers beside its siblings,
          // in evaluation order. A wrapping Block would change lexical scope.
          for (const declaration of s.declarationList.declarations) {
            out.push(stmt(s, d, declaration));
          }
        } else {
          const lowered = stmt(s, d);
          // NF drops imports from the module body, and the printer emits
          // leading string statements as the directive prologue. A string
          // that some directive scan reads (`"use interpreter"`, …) outside
          // the source prologue has no effect there but would take effect
          // after print, so it refuses. Any other string is inert either way.
          if (d === 0 && !inDirectivePrologue && isModuleDirectiveNode(lowered)) {
            // Bare server markers already took their KST_SERVER_FUNCTION_INVALID path above;
            // parenthesized/template spellings retain the grammar refusal.
            const directive = ExprStmt.is(lowered) ? ExprStmt.expression(lowered) : undefined;
            assertNonPrologueDirectiveV1(
              directive !== undefined && StrLit.is(directive) ? StrLit.value(directive) : "",
              "module",
              false,
            );
          }
          out.push(lowered);
        }
      } catch (error) {
        locateRefusal(error, sf, s, d === 0 ? declaredName(s) : undefined);
        throw error;
      }
    }
    return out;
  };

  /**
   * `declaration` with `token`, a local export list entry or the `export default` name, as an
   * `export` row on the atom it spells: a named declaration's name, or a binder `Ident` of a
   * `VarDecl`. `declaration` itself when the token names neither.
   */
  const withExportName = (declaration: ProtoNode, token: ts.Node): ProtoNode => {
    if (!ts.isIdentifier(token)) return declaration;
    const name = token.text;
    const nameAtom = declarationNameAtomV1(declaration);
    if (nameAtom !== undefined) {
      return atomAt(declaration, nameAtom) === name
        ? nameSpanned(declaration, nameAtom, token, "export")
        : declaration;
    }
    if (declaration.kind !== "VarDecl") return declaration;
    const binder = (node: ProtoNode): ProtoNode => {
      if (Ident.is(node))
        return Ident.name(node) === name
          ? nameSpanned(node, Ident.nameAtom(node), token, "export")
          : node;
      // A pattern key or default is not a binder; a pattern piece's target and each element or property may hold one.
      const target = PatternProp.is(node)
        ? PatternProp.slots.target
        : PatternDefault.is(node)
          ? PatternDefault.slots.target
          : RestElement.is(node)
            ? RestElement.slots.target
            : undefined;
      if (target === undefined && !ObjectPattern.is(node) && !ArrayPattern.is(node)) return node;
      let changed = false;
      const children = mapChildren(node, (child, index) => {
        if (target !== undefined && index !== target) return child;
        const next = binder(child);
        changed ||= next !== child;
        return next;
      });
      return changed ? { ...node, children } : node;
    };
    const target = VarDecl.target(declaration as never) as ProtoNode | undefined;
    const next = target === undefined ? undefined : binder(target);
    return next === undefined || next === target
      ? declaration
      : {
          ...declaration,
          children: mapChildren(declaration, (child, index) =>
            index === VarDecl.slots.target ? next : child,
          ),
        };
  };

  /**
   * Module statements: the export surface around `stmts(list, 0)`. Kept out of
   * `stmts`, whose frame every nested block repeats on the host stack.
   */
  const moduleStmts = (list: readonly ts.Statement[]): ProtoNode[] => {
    let boundDefaultName: string | undefined;
    let boundDefaultStatement: ts.ExportAssignment | undefined;
    for (const statement of list) {
      if (!ts.isExportAssignment(statement)) continue;
      if (statement.isExportEquals) {
        return refuseAt(statement, () =>
          failNamedOnly("`export =` is not admitted; use an ES module export"),
        );
      }
      const target = unwrapParens(statement.expression);
      if (!ts.isIdentifier(target)) {
        return refuseAt(statement, () =>
          failNamedOnly("a default export binding must name a same-file component declaration"),
        );
      }
      if (boundDefaultName !== undefined) {
        return refuseAt(statement, () =>
          failNamedOnly("a module may declare only one default export binding"),
        );
      }
      boundDefaultName = target.text;
      boundDefaultStatement = statement;
    }
    // A local export list `export { a, b };` marks same-file declarations as a
    // declaration `export` modifier would. Renames stay closed: the project
    // export namespace is flat and keyed by the declared name.
    const listedExports = new Set<string>();
    const listedTypeExports = new Set<string>();
    const listedExportSites = new Map<string, ts.ExportSpecifier>();
    /** Every name token of a local export list, each a second token of the declaration it names. */
    const listedExportNames: ts.ModuleExportName[] = [];
    for (const statement of list) {
      if (!ts.isExportDeclaration(statement) || isEmptyModuleMarker(statement)) continue;
      const clause = statement.exportClause;
      if (clause === undefined || !ts.isNamedExports(clause)) continue;
      for (const element of clause.elements) {
        // A module's default is its own named declaration; a default re-export stays closed.
        if (
          statement.moduleSpecifier !== undefined &&
          [element.name, element.propertyName].some((name) => name?.text === "default")
        ) {
          return refuseAt(element, () =>
            failNamedOnly(
              "default re-exports are not admitted; import the default and render or call it from a declaration of this module",
            ),
          );
        }
        if (element.propertyName !== undefined) {
          return refuseAt(element, () =>
            failNamedOnly(
              `renamed export ${JSON.stringify(element.name.text)} is not admitted; export the declaration under its own name`,
            ),
          );
        }
        if (statement.moduleSpecifier !== undefined) continue;
        listedExports.add(element.name.text);
        if (!listedExportSites.has(element.name.text))
          listedExportSites.set(element.name.text, element);
        listedExportNames.push(element.name);
        if (statement.isTypeOnly || element.isTypeOnly) listedTypeExports.add(element.name.text);
      }
    }
    const out = stmts(list, 0);
    for (const name of [...listedExports].sort()) {
      const site = listedExportSites.get(name)!;
      const matches = out
        .map((declaration, index) => ({ declaration, index }))
        .filter(
          ({ declaration }) =>
            !ImportDecl.is(declaration) &&
            !NamespaceImportDecl.is(declaration) &&
            (TypeAliasDecl.is(declaration)
              ? TypeAliasDecl.name(declaration) === name
              : InterfaceDecl.is(declaration)
                ? InterfaceDecl.name(declaration) === name
                : declarationLocalNames(declaration).includes(name)),
        );
      if (matches.length === 0) {
        return refuseAt(site, () =>
          failNamedOnly(
            imports.some((binding) => binding.local === name)
              ? `export { ${name} } names an import; re-export it with \`export { ${name} } from\` its module`
              : `export { ${name} } names no top-level declaration of this module`,
          ),
        );
      }
      for (const { declaration, index } of matches) {
        // The exported flag exports a declaration whole; `type` cannot narrow a value.
        if (
          listedTypeExports.has(name) &&
          declaration.kind !== "TypeAliasDecl" &&
          declaration.kind !== "InterfaceDecl"
        ) {
          return refuseAt(site, () =>
            failNamedOnly(
              `export { type ${name} } names a value declaration; export it without \`type\``,
            ),
          );
        }
        if (!isExportableDeclaration(declaration)) {
          return refuseAt(site, () =>
            failNamedOnly(`export { ${name} } names a declaration that cannot be exported`),
          );
        }
        const unlisted =
          declaration.kind === "TypeAliasDecl" || declaration.kind === "InterfaceDecl"
            ? []
            : declarationLocalNames(declaration).filter((bound) => !listedExports.has(bound));
        if (unlisted.length > 0 && declaration.exported !== true) {
          return refuseAt(site, () =>
            failNamedOnly(
              `export { ${name} } names one binding of a declaration that also binds ${unlisted.join(", ")}; export all of its names or none`,
            ),
          );
        }
        out[index] = { ...declaration, exported: true };
      }
    }
    // A token that names two declarations (`type X` and `const X`) is no single holder's: it has no row.
    for (const token of listedExportNames) {
      const named = out
        .flatMap((declaration, index) =>
          !ImportDecl.is(declaration) &&
          !NamespaceImportDecl.is(declaration) &&
          declaration.exported === true
            ? [[index, withExportName(declaration, token)] as const]
            : [],
        )
        .filter(([index, renamed]) => renamed !== out[index]);
      if (named.length === 1) out[named[0]![0]] = named[0]![1];
    }
    const directDefaults = out.filter((declaration) => declaration.defaultExport === true);
    if (
      directDefaults.length > 1 ||
      (directDefaults.length === 1 && boundDefaultName !== undefined)
    ) {
      // The later of the competing default exports.
      const site =
        list.filter(
          (statement) => ts.isExportAssignment(statement) || isExportDefaultStatement(statement),
        )[1] ?? list[0]!;
      return refuseAt(site, () =>
        failNamedOnly("a module may declare only one default export binding"),
      );
    }
    if (boundDefaultName !== undefined) {
      const matches = out
        .map((declaration, index) => ({ declaration, index }))
        .filter(
          ({ declaration }) =>
            ComponentDecl.is(declaration) && ComponentDecl.name(declaration) === boundDefaultName,
        );
      if (matches.length !== 1) {
        return refuseAt(boundDefaultStatement!, () =>
          failNamedOnly(
            `default export ${JSON.stringify(boundDefaultName)} must name one same-file component declaration`,
          ),
        );
      }
      const match = matches[0]!;
      out[match.index] = {
        ...withExportName(match.declaration, unwrapParens(boundDefaultStatement!.expression)),
        defaultExport: true,
      };
    }
    return out;
  };

  /**
   * Peel PARENTHESES ONLY from a call-head expression for the app-state / ref
   * callee recognizer.
   *
   * Rationale: `expr` (below) erases parentheses and labels them "formatting".
   * Parens therefore MUST be peeled or parse(print(g)) ≅ g breaks — that is the
   * whole justification. TypeScript assertion wrappers remain explicit in NF;
   * peeling them here would widen this recognizer's named call form.
   */
  const peelCallHead = (head: ts.Expression): ts.Expression => {
    let callee: ts.Expression = head;
    while (ts.isParenthesizedExpression(callee)) {
      callee = callee.expression;
    }
    return callee;
  };

  /** A plain string statement with only such statements before it in a function body. */
  const isFunctionDirectivePrologue = (statement: ts.ExpressionStatement): boolean => {
    const body = statement.parent;
    if (!ts.isStringLiteral(statement.expression)) return false;
    if (!ts.isBlock(body) || !ts.isFunctionLike(body.parent)) return false;
    for (const before of body.statements) {
      if (before === statement) return true;
      if (
        !ts.isEmptyStatement(before) &&
        !(ts.isExpressionStatement(before) && ts.isStringLiteral(before.expression))
      )
        return false;
    }
    return false;
  };

  const isUseServerStatement = (statement: ts.Statement): boolean =>
    ts.isExpressionStatement(statement) &&
    ts.isStringLiteral(statement.expression) &&
    statement.expression.text === "use server";

  const functionHasUseServer = (node: ts.FunctionDeclaration): boolean =>
    node.body?.statements.some(isUseServerStatement) === true;

  /**
   * A `use server` written as a TEMPLATE literal.
   *
   * TypeScript's directive prologue is string literals only, so a backtick
   * spelling is an ordinary expression statement: it lowers as client code and
   * the author's declaration is silently ignored. It looks exactly like the
   * marker at a glance, so it refuses with the repair instead — the one thing a
   * near-miss marker must not do is nothing.
   */
  const isTemplateUseServerStatement = (statement: ts.Statement): boolean =>
    ts.isExpressionStatement(statement) &&
    ts.isNoSubstitutionTemplateLiteral(statement.expression) &&
    statement.expression.text === "use server";

  /**
   * Tagged templates execute only on the compiled server-module vehicle. This
   * set is populated from a marked server function before its body lowers;
   * every other placement fails closed in {@link expr}.
   */
  const admittedTaggedTemplates = new Set<ts.Node>();

  /**
   * Admit tagged templates throughout one marked server body. Nested closures
   * are included because they remain bytecode in the same compiled module.
   */
  const admitServerModuleTaggedTemplates = (body: ts.Block): boolean => {
    let admitted = false;
    const visit = (node: ts.Node): void => {
      if (ts.isTaggedTemplateExpression(node)) {
        admittedTaggedTemplates.add(node);
        admitted = true;
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(body, visit);
    return admitted;
  };

  /**
   * `await` and `for await` refuse outside an async function, `yield` outside a generator
   * function: the nearest enclosing function decides, and at module top level, or in a class
   * member's initializer, none does. An operand without its own enclosing function takes its
   * destination's placement.
   */
  const refuseMisplacedSuspension = (node: ts.Node, keyword: "await" | "yield"): void => {
    for (let at = node.parent; at !== undefined; at = at.parent) {
      if (ts.isFunctionLike(at)) {
        const admitted =
          keyword === "await"
            ? hasAsyncModifier(at as ts.HasModifiers)
            : (at as { readonly asteriskToken?: ts.AsteriskToken }).asteriskToken !== undefined;
        if (!admitted) failMisplacedSuspension(keyword, true);
        return;
      }
      if (ts.isClassLike(at)) failMisplacedSuspension(keyword, true);
    }
    const callable = options.operandContext?.callable ?? MODULE_CALLABLE_PLACEMENT_V1;
    if (!(keyword === "await" ? callable.async : callable.generator))
      failMisplacedSuspension(keyword, callable.body);
  };

  type FunctionFlavor =
    | "ordinary"
    | typeof GENERATOR_ATOM
    | typeof ASYNC_ATOM
    | typeof ASYNC_GENERATOR_ATOM;

  const hasAsyncModifier = (node: {
    readonly modifiers?: ts.NodeArray<ts.ModifierLike>;
  }): boolean =>
    node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) === true;

  const functionFlavorOf = (node: {
    readonly asteriskToken?: ts.AsteriskToken;
    readonly modifiers?: ts.NodeArray<ts.ModifierLike>;
  }): FunctionFlavor => {
    const generator = node.asteriskToken !== undefined;
    const async = hasAsyncModifier(node);
    if (async && generator) return ASYNC_GENERATOR_ATOM;
    if (async) return ASYNC_ATOM;
    if (generator) return GENERATOR_ATOM;
    return "ordinary";
  };

  /**
   * The arrow twin of {@link functionHasUseServer} — same question, same
   * statement predicate, asked of an arrow's or function expression's block body.
   */
  const inlineFunctionHasUseServer = (node: ts.ArrowFunction | ts.FunctionExpression): boolean =>
    ts.isBlock(node.body) && node.body.statements.some(isUseServerStatement);

  /** A collection requires one declaration binding name. */
  const identityDeclCallee = (dcl: ts.VariableDeclaration): "collection" | null => {
    if (dcl.initializer === undefined) return null;
    const initializer = unwrapParens(dcl.initializer);
    if (!ts.isCallExpression(initializer)) return null;
    const head = peelCallHead(initializer.expression);
    if (!ts.isIdentifier(head)) return null;
    return collectionHead(head) ? "collection" : null;
  };

  // The locals that spell `GET` of `@solidjs/web/server-functions` at module scope: named value
  // imports of `GET` (any local name), and value namespace imports (`ns.GET`). A top-level
  // definition's callee is read syntactically; nothing at module scope can shadow an import.
  const getImportLocals = new Set<string>();
  const getNamespaceLocals = new Set<string>();
  for (const statement of sf.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== SERVER_FUNCTIONS_PACKAGE
    )
      continue;
    const clause = statement.importClause;
    if (clause === undefined || clause.isTypeOnly) continue;
    const bindings = clause.namedBindings;
    if (bindings === undefined) continue;
    if (ts.isNamespaceImport(bindings)) {
      getNamespaceLocals.add(bindings.name.text);
      continue;
    }
    for (const element of bindings.elements) {
      if (!element.isTypeOnly && (element.propertyName ?? element.name).text === "GET")
        getImportLocals.add(element.name.text);
    }
  }
  /** `GET` / `ns.GET` of `@solidjs/web/server-functions`, read syntactically. */
  const isGetCallee = (callee: ts.Expression): boolean =>
    (ts.isIdentifier(callee) && getImportLocals.has(callee.text)) ||
    (ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      ts.isIdentifier(callee.name) &&
      callee.name.text === "GET" &&
      getNamespaceLocals.has(callee.expression.text));
  /**
   * The server function a top-level `const f = GET(<fn>)` defines, when the statement has that
   * shape: one `const` identifier declarator whose initializer is a plain one-argument call of the
   * `GET` import (no `?.`, no type arguments) on an arrow or function expression whose body holds a
   * `"use server"` directive. Outside a module `"use server"` directive only (R4 refuses it there).
   * The shape as one declarator of a multi-declarator `const` refuses: split, it would print as its
   * own statement and lower to a definition only on the reparse.
   */
  const getDefinitionOf = (
    statement: ts.VariableStatement,
    dcl: ts.VariableDeclaration,
    d: number,
  ): ts.ArrowFunction | ts.FunctionExpression | undefined => {
    if (
      d !== 0 ||
      moduleHasServerDirective ||
      (getImportLocals.size === 0 && getNamespaceLocals.size === 0) ||
      (statement.declarationList.flags & ts.NodeFlags.Const) === 0 ||
      !ts.isIdentifier(dcl.name) ||
      dcl.initializer === undefined
    )
      return undefined;
    const call = unwrapParens(dcl.initializer);
    if (
      !ts.isCallExpression(call) ||
      call.questionDotToken !== undefined ||
      call.typeArguments?.length ||
      call.arguments.length !== 1 ||
      !isGetCallee(call.expression)
    )
      return undefined;
    const argument = call.arguments[0]!;
    if (ts.isSpreadElement(argument)) return undefined;
    const fn = unwrapParens(argument);
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return undefined;
    if (!inlineFunctionHasUseServer(fn)) return undefined;
    if (statement.declarationList.declarations.length !== 1) {
      return failServerOperation(
        `a GET server function definition is one const statement of its own; declare \`${dcl.name.text}\` in its own \`const\` statement`,
        { declaration: dcl.name.text },
      );
    }
    return fn;
  };

  // An overload set belonging to a server implementation is part of the
  // server-operation surface and must not fall through to generic FuncDecl
  // grammar before the implementation is seen.
  const serverImplementationNames = new Set(
    sf.statements
      .filter(
        (statement): statement is ts.FunctionDeclaration =>
          ts.isFunctionDeclaration(statement) &&
          statement.name !== undefined &&
          functionHasUseServer(statement),
      )
      .map((statement) => statement.name!.text),
  );
  for (const statement of sf.statements) {
    if (
      ts.isFunctionDeclaration(statement) &&
      statement.body === undefined &&
      statement.name !== undefined &&
      serverImplementationNames.has(statement.name.text)
    ) {
      failServerOperation("server function overloads are not admitted", {
        declaration: statement.name.text,
      });
    }
  }

  const lowerInlineServerFunction = (
    arrow: ts.ArrowFunction | ts.FunctionExpression,
    d: number,
  ): ProtoNode => {
    const callSite = "<inline>";
    const modifiers = arrow.modifiers ?? [];
    const explicitlyAsync =
      modifiers.length === 1 && modifiers[0]?.kind === ts.SyntaxKind.AsyncKeyword;
    if (
      (modifiers.length !== 0 && !explicitlyAsync) ||
      (ts.isFunctionExpression(arrow) &&
        (arrow.name !== undefined || arrow.asteriskToken !== undefined)) ||
      !ts.isBlock(arrow.body)
    ) {
      return failServerOperation(
        'inline server function must be an arrow or anonymous function with a "use server" body',
        { callSite },
      );
    }
    const arrowBody = arrow.body;
    const bodyStatements = arrowBody.statements.filter(
      (statement) => !ts.isEmptyStatement(statement),
    );
    if (bodyStatements.some(isTemplateUseServerStatement)) {
      return failServerOperation(
        'the server tier marker is the string literal "use server"; a template literal declares nothing',
        { callSite },
      );
    }
    if (bodyStatements.findIndex(isUseServerStatement) !== 0) {
      return failServerOperation(
        'inline server function requires "use server" as its first non-empty statement',
        { callSite },
      );
    }
    if (bodyStatements.slice(1).some(isUseServerStatement)) {
      return failServerOperation(
        'inline server function requires exactly one "use server" directive',
        { callSite },
      );
    }
    const parameterNodes: ProtoNode[] = [];
    for (const parameter of arrow.parameters) {
      if (
        parameter.dotDotDotToken !== undefined ||
        parameter.questionToken !== undefined ||
        parameter.initializer !== undefined ||
        parameter.modifiers?.length ||
        !ts.isIdentifier(parameter.name) ||
        parameter.name.text === "this"
      ) {
        return failServerOperation("server parameters must be ordinary required named parameters", {
          callSite,
        });
      }
      parameterNodes.push(
        debugOrigin(
          proto(
            "Param",
            [bindingName(parameter.name, "arrow-parameter")],
            [typeSlot(parameter.type), proto("Missing")],
            undefined,
            nameTokens([[0, parameter.name]]),
          ),
          parameter,
        ),
      );
    }
    const parameters = paramListSpanned(
      sf,
      proto("ParamList", [], parameterNodes),
      arrow.parameters,
    );
    const result = typeSlot(arrow.type);
    const inlineAtoms = explicitlyAsync ? [ASYNC_ATOM] : [];
    admitServerModuleTaggedTemplates(arrow.body);
    const body = outsideComponentValueContext(() =>
      authoredBlock(arrowBody, bodyStatements.slice(1), d + 1),
    );
    const node = proto("InlineServerFunction", inlineAtoms, [
      parameters,
      result,
      body,
      ...(ts.isArrowFunction(arrow)
        ? arrowTypeParamsTail(arrow)
        : typeParamsTail(arrow.typeParameters)),
    ]);
    inlineServerFunctionSpans.set(node, {
      start: arrow.getStart(sf),
      end: arrow.end,
    });
    return node;
  };

  const lowerCallWithInlineServerArg = (call: ts.CallExpression, d: number): ProtoNode =>
    callUse(
      call,
      expr(call.expression, d + 1),
      call.arguments.map((argument) => {
        if (ts.isSpreadElement(argument)) {
          return debugOrigin(proto("Spread", [], [expr(argument.expression, d + 1)]), argument);
        }
        return expr(argument, d + 1);
      }),
    );

  const lowerServerFunction = (
    node: ts.FunctionDeclaration,
    d: number,
    marker: "function" | "module" = "function",
  ): ProtoNode => {
    const declaration = node.name?.text ?? "<anonymous>";
    if (d !== 0) {
      return failServerOperation(
        "a server function declaration is legal only at module top level",
        { declaration },
      );
    }
    if (node.name === undefined || node.body === undefined) {
      return failServerOperation(
        "server functions must be named declarations with executable bodies",
        { declaration },
      );
    }
    let exported: true | undefined;
    let async = false;
    for (const modifier of node.modifiers ?? []) {
      if (modifier.kind === ts.SyntaxKind.ExportKeyword) {
        exported = true;
      } else if (modifier.kind === ts.SyntaxKind.AsyncKeyword) {
        async = true;
      } else {
        return failServerOperation(
          "server function modifiers are limited to named export and async",
          { declaration },
        );
      }
    }
    return lowerNamedServerFunction(node, node.name, node.body, exported, async, d, marker);
  };

  /**
   * A top-level `const f = GET(<fn>)` (`getDefinitionOf`): the named server function `f`, as
   * `async function f() { "use server"; ... }` lowers, with the `get` atom recording which
   * function form prints inside the `GET` call. An anonymous function expression prints named `f`.
   */
  const lowerGetDefinition = (
    dcl: ts.VariableDeclaration,
    fn: ts.ArrowFunction | ts.FunctionExpression,
    exported: true | undefined,
    d: number,
  ): ProtoNode => {
    const name = dcl.name as ts.Identifier;
    const declaration = name.text;
    if (dcl.type !== undefined) {
      return failServerOperation(
        `a GET server function definition takes no declaration annotation; annotate the parameters and result of ${declaration}'s function instead`,
        { declaration },
      );
    }
    if (ts.isFunctionExpression(fn) && fn.name !== undefined && fn.name.text !== declaration) {
      return failServerOperation(
        `GET(function ${fn.name.text}) defines ${JSON.stringify(declaration)}: name the function \`${declaration}\`, or use an arrow`,
        { declaration },
      );
    }
    let async = false;
    for (const modifier of fn.modifiers ?? []) {
      if (modifier.kind !== ts.SyntaxKind.AsyncKeyword) {
        return failServerOperation(
          "server function modifiers are limited to named export and async",
          {
            declaration,
          },
        );
      }
      async = true;
    }
    return lowerNamedServerFunction(
      fn,
      name,
      fn.body as ts.Block,
      exported,
      async,
      d,
      "function",
      ts.isArrowFunction(fn) ? GET_ARROW_ATOM : GET_FUNCTION_ATOM,
    );
  };

  /** The named server function `FuncDecl` of a declaration or a `GET(...)` definition. */
  const lowerNamedServerFunction = (
    node: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression,
    nameNode: ts.Identifier,
    functionBody: ts.Block,
    exported: true | undefined,
    async: boolean,
    d: number,
    marker: "function" | "module",
    get?: typeof GET_ARROW_ATOM | typeof GET_FUNCTION_ATOM,
  ): ProtoNode => {
    const declaration = nameNode.text;
    if (!ts.isArrowFunction(node) && node.asteriskToken !== undefined) {
      return failServerOperation("generator server functions are not admitted", {
        declaration,
      });
    }
    const bodyStatements = functionBody.statements.filter(
      (statement) => !ts.isEmptyStatement(statement),
    );
    const directiveIndex = bodyStatements.findIndex(isUseServerStatement);
    // A module-marked body has no function-scoped directive to strip. Slicing
    // it would delete the function's first real statement. A body that carries
    // its own index-0 directive is the redundancy case and slices as today.
    let storedBody: readonly ts.Statement[];
    if (marker === "module") {
      if (directiveIndex === -1) {
        storedBody = bodyStatements;
      } else if (directiveIndex === 0) {
        storedBody = bodyStatements.slice(1);
      } else {
        return failServerOperation(
          '"use server" must be the first non-empty function directive statement',
          { declaration },
        );
      }
    } else if (directiveIndex !== 0) {
      return failServerOperation(
        '"use server" must be the first non-empty function directive statement',
        { declaration },
      );
    } else {
      storedBody = bodyStatements.slice(1);
    }
    // A component is client by construction (its body is the client declaration
    // grammar and it returns a view). The marker on one is a contradiction, and
    // this arm is reached BEFORE component recognition — `stmts` routes every
    // marked function here — so without this row a marked capitalized function
    // would quietly lower as an ordinary server declaration that returns JSX.
    if (isComponentDeclarationNameV1(declaration)) {
      return failServerOperation(
        "a component definition is client; the server tier marker is not admitted on it",
        { declaration },
      );
    }
    if (bodyReturnsJsx(functionBody)) {
      return failServerOperation("a server function must not return JSX; a view is client", {
        declaration,
      });
    }
    // Await and tagged-template admission is a source-placement decision only.
    // It does not choose the IR representation or executor.
    admitServerModuleTaggedTemplates(functionBody);

    // A rest parameter binds exactly the transported arguments past the named ones, so
    // `args.length` tells an omitted argument from an explicit `undefined`.
    if (
      !node.parameters.every(
        (parameter) =>
          parameter.initializer === undefined &&
          !parameter.modifiers?.length &&
          ts.isIdentifier(parameter.name) &&
          parameter.name.text !== "this",
      )
    ) {
      return failServerOperation(
        "server parameters must be named parameters, optionally ending in a named rest parameter (no default or destructuring)",
        { declaration },
      );
    }

    // All named server functions have one representation. Type annotations are
    // retained as ordinary contract data and never select a node kind, executor,
    // authority, or publication path.
    const callable = proto(
      "FuncDecl",
      [
        bindingName(nameNode, "top-function"),
        SERVER_TIER_ATOM,
        ...(async ? [ASYNC_ATOM] : []),
        ...(get === undefined ? [] : [get]),
      ],
      [
        params(node.parameters, "function-parameter"),
        typeSlot(node.type),
        authoredBlock(functionBody, storedBody, d + 1),
        // Direct server functions use the canonical runtime transport, which
        // ignores annotations, so type parameters carry no wire meaning.
        ...typeParamsTail(node.typeParameters),
      ],
      exported ? { exported: true } : undefined,
    );
    return callable;
  };

  /** True when a return expression carries JSX (bare or parenthesized). */
  const isJsxReturnExpr = (e: ts.Expression): boolean => {
    const inner = ts.isParenthesizedExpression(e) ? e.expression : e;
    return ts.isJsxElement(inner) || ts.isJsxSelfClosingElement(inner) || ts.isJsxFragment(inner);
  };

  /** Component recognition signal: the body has a `return <JSX>`. */
  const bodyReturnsJsx = (body: ts.Block): boolean =>
    body.statements.some(
      (s) => ts.isReturnStatement(s) && s.expression !== undefined && isJsxReturnExpr(s.expression),
    );

  /**
   * Lower a component's one present parameter. Annotated `<local>: T` →
   * `ComponentPropsParam [local]`; destructured `{ p: l, … }: T` →
   * `ComponentParams [prop, local, …]` in source order. The
   * type annotation is the contract, so it is required unless the declarator
   * carries one (`declaratorTyped`, `const Card: Component<P> = (props) => …`);
   * duplicate property/local names reject (KST_COMPONENT_DECLARATION_FORM_INVALID).
   */
  const componentParams = (param: ts.ParameterDeclaration, declaratorTyped: boolean): ProtoNode => {
    if (
      param.dotDotDotToken ||
      param.questionToken ||
      param.initializer ||
      param.modifiers?.length
    ) {
      return failComponentBody(
        "a component props parameter must be a plain annotated or destructured binding",
      );
    }
    if (!param.type && !declaratorTyped) {
      return failComponentBody(
        "a present component parameter must be annotated — its annotation is the contract",
      );
    }
    const typeChild = typeSlot(param.type);
    if (ts.isIdentifier(param.name)) {
      if (param.name.text === "this")
        return failComponentBody("`this` is not a component props parameter");
      return debugOrigin(
        proto(
          "ComponentPropsParam",
          [bindingName(param.name, "function-parameter")],
          [typeChild],
          undefined,
          nameTokens([[0, param.name]]),
        ),
        param,
      );
    }
    if (ts.isObjectBindingPattern(param.name)) {
      const atoms: string[] = [];
      // A shorthand binding spells its prop and its local with one token: neither has a name row.
      const spans: (readonly [atom: number, name: ts.Node])[] = [];
      const props = new Set<string>();
      const locals = new Set<string>();
      for (const el of param.name.elements) {
        if (el.dotDotDotToken || el.initializer) {
          return failComponentBody("destructured props do not admit rest or default bindings");
        }
        if (!ts.isIdentifier(el.name)) {
          return failComponentBody(
            "nested destructuring is not admitted in a component props parameter",
          );
        }
        let prop: string;
        if (!el.propertyName) {
          prop = el.name.text;
        } else if (ts.isIdentifier(el.propertyName)) {
          prop = el.propertyName.text;
        } else if (ts.isStringLiteral(el.propertyName)) {
          prop = el.propertyName.text;
        } else {
          return failComponentBody(
            "computed destructuring keys are not admitted in a component props parameter",
          );
        }
        const local = bindingName(el.name, "function-parameter");
        if (props.has(prop) || locals.has(local)) {
          return failComponentBody(
            `duplicate destructured ${props.has(prop) ? "property" : "local"} name in a component props parameter`,
          );
        }
        props.add(prop);
        locals.add(local);
        if (el.propertyName !== undefined)
          spans.push([atoms.length, el.propertyName], [atoms.length + 1, el.name]);
        atoms.push(prop, local);
      }
      if (atoms.length < 2) {
        return failComponentBody(
          "a destructured component props parameter must bind at least one prop",
        );
      }
      return debugOrigin(
        proto("ComponentParams", atoms, [typeChild], undefined, nameTokens(spans)),
        param,
      );
    }
    return failComponentBody(
      "a component props parameter must be an identifier or object destructuring pattern",
    );
  };

  /** The props-parameter locals a component parameter proto binds:
   *  annotated (`ComponentPropsParam`) → `[local]`; destructured
   *  (`ComponentParams`) → every binding's local. */
  const componentParamLocals = (paramsNode: ProtoNode): string[] => {
    if (ComponentPropsParam.is(paramsNode)) return [ComponentPropsParam.local(paramsNode)];
    if (!ComponentParams.is(paramsNode))
      throw new Error(`expected component parameters, got ${paramsNode.kind}`);
    const locals: string[] = [];
    for (let i = 0; i < ComponentParams.bindingCount(paramsNode); i += 1) {
      locals.push(ComponentParams.bindingLocal(paramsNode, i));
    }
    return locals;
  };

  /**
   * An ordinary named component-body `function` declaration. A component-body
   * `const save = () => { … }` stays a `VarDecl` holding its `Arrow`.
   */
  const lowerBodyFunction = (
    nameNode: ts.Identifier,
    fn: ts.FunctionDeclaration,
    d: number,
  ): ProtoNode => {
    if (fn.asteriskToken !== undefined) {
      return failComponentBody("a component body function admits no generator star");
    }
    if (fn.modifiers?.some((modifier) => modifier.kind !== ts.SyntaxKind.AsyncKeyword)) {
      return failComponentBody("a component body function may be async but is not exported");
    }
    // A component body is client by position, so the marker here is
    // a contradiction, not a widening. Without this row the directive would ride
    // the body as an ordinary expression statement and an authored server
    // declaration would run on the client with nothing said — measured
    // ADMITTING before this leg, which is why it is a refusal and not an
    // assertion.
    if (
      fn.body !== undefined &&
      ts.isBlock(fn.body) &&
      fn.body.statements.some(isUseServerStatement)
    ) {
      return failServerOperation(
        "a component body function is client; the server tier marker is not admitted on it",
        { declaration: nameNode.text },
      );
    }
    return withComponentPropShadows(parameterBindingNames(fn.parameters), () => {
      const async = hasAsyncModifier(fn);
      const name = bindingName(nameNode, "block-function");
      const parameters = params(fn.parameters, "function-parameter", d + 1);
      return proto(
        "FuncDecl",
        [name, ...(async ? [ASYNC_ATOM] : [])],
        [
          parameters,
          typeSlot(fn.type),
          toBlock(fn.body!, d + 1),
          ...typeParamsTail(fn.typeParameters),
        ],
      );
    });
  };

  /**
   * A capitalized name makes a function a component. A generator, async or
   * multi-parameter function is no component, so it refuses naming the lowercase
   * spelling as the way out, in the message and the repair's `rename`; a
   * lowercase spelling that is a reserved word (`In` → `in`) takes a leading `_`.
   */
  const refuseNotComponentShape = (
    node: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction,
    name: string,
  ): void => {
    const shape =
      node.asteriskToken !== undefined || hasAsyncModifier(node)
        ? "is not a generator or async function"
        : node.parameters.length > 1
          ? "takes zero or one parameter"
          : undefined;
    if (shape === undefined) return;
    const lower = name[0]!.toLowerCase() + name.slice(1);
    const rename = isBindingNameAtom(lower) ? lower : `_${lower}`;
    failComponentBody(
      `a component definition ${shape}; if \`${name}\` is not a component, rename it \`${rename}\``,
      {
        id: "use-component-body",
        params: { reason: "not-a-component", declaration: name, rename },
      },
    );
  };

  /**
   * Component recognition is capital-alone: a top-level capitalized `function`
   * and a top-level capitalized untyped arrow `const` are both a
   * `ComponentDecl`. The arrow spelling carries {@link ARROW_COMPONENT_ATOM} and
   * prints back as an arrow `const`, keeping its TDZ, `this`, `arguments` and
   * `new` behavior. An expression-bodied arrow lowers to
   * `Block[Return[…]]`.
   */
  const lowerComponent = (
    node: ts.FunctionDeclaration | ts.ArrowFunction,
    nameNode: ts.Identifier,
    exportFlags: DeclarationExportFlags | undefined,
    d: number,
    declaratorType?: ts.TypeNode,
  ): ProtoNode => {
    refuseNotComponentShape(node, nameNode.text);

    const name = bindingName(nameNode, d === 0 ? "top-function" : "block-function");
    const paramsNode =
      node.parameters[0] === undefined
        ? null
        : componentParams(node.parameters[0], declaratorType !== undefined);
    const paramLocals = paramsNode === null ? [] : componentParamLocals(paramsNode);
    const sourceBody = node.body!;

    const savedScope = componentPropScope;
    const savedParamLocalSet = componentParamLocalSet;
    const savedRootBlock = componentRootBlock;
    componentValueDepth += 1;
    nativeComponentDepth += 1;
    componentPropScope = paramsNode === null ? undefined : buildPropScope(paramsNode);
    componentParamLocalSet = new Set(paramLocals);
    componentRootBlock = ts.isBlock(sourceBody) ? sourceBody : undefined;
    let body: ProtoNode;
    try {
      body = ts.isBlock(sourceBody)
        ? toBlock(sourceBody, d + 1)
        : proto("Block", [], [proto("Return", [], [expr(sourceBody, d + 2)])]);
    } finally {
      componentRootBlock = savedRootBlock;
      componentParamLocalSet = savedParamLocalSet;
      componentPropScope = savedScope;
      componentValueDepth -= 1;
      nativeComponentDepth -= 1;
    }

    // The lowering above builds the Block itself, so another kind is Karst's.
    if (!Block.is(body))
      throw new NormalizeError(
        "KST_NORMALIZATION_INVARIANT_BROKEN",
        `component body lowered to ${body.kind}, not a Block`,
        { id: "report-system-fault" },
      );
    const bodyStatements = Block.statements(body);
    const boundNames = new Set<string>(paramLocals);
    for (const declaration of bodyStatements) {
      const names = [...declarationLocalNames(declaration)];
      for (const declarationName of names) {
        if (boundNames.has(declarationName)) {
          return failComponentBody(
            paramLocals.includes(declarationName)
              ? `component body declaration \`${declarationName}\` collides with a props parameter local of the same name`
              : `duplicate component body declaration name \`${declarationName}\``,
          );
        }
        boundNames.add(declarationName);
      }
    }

    enforceComponentEvaluationTiming(sourceBody, paramLocals, nativeAnalysis);

    return proto(
      "ComponentDecl",
      ts.isArrowFunction(node) ? [name, ARROW_COMPONENT_ATOM] : [name],
      [
        paramsNode ?? proto("Missing"),
        // Declared return type: retained text, checked by installed Solid.
        typeSlot(node.type),
        body,
        ...(ts.isArrowFunction(node)
          ? arrowTypeParamsTail(node)
          : typeParamsTail(node.typeParameters)),
        typeSlot(declaratorType),
      ],
      exportFlags,
    );
  };
  /**
   * A module-scope capitalized arrow `const`, typed or not: a component (see
   * {@link lowerComponent}). A lowercase arrow `const` is an ordinary `VarDecl`
   * holding its `Arrow`.
   */
  const lowerArrowComponent = (
    nameNode: ts.Identifier,
    fn: ts.ArrowFunction,
    exported: true | undefined,
    d: number,
    declaratorType: ts.TypeNode | undefined,
  ): ProtoNode => {
    if (fn.modifiers?.some((modifier) => modifier.kind !== ts.SyntaxKind.AsyncKeyword)) {
      return unsupported(fn);
    }
    // The function-declaration spelling refuses the template near-miss; this
    // shape would otherwise print it as a real marker.
    if (ts.isBlock(fn.body) && fn.body.statements.some(isTemplateUseServerStatement)) {
      return failServerOperation(
        'the server tier marker is the string literal "use server"; a template literal declares nothing',
        { declaration: nameNode.text },
      );
    }
    // Mirrors the `function` spelling: a marked capitalized declaration is a
    // component that claims the server tier, which is a contradiction.
    if (inlineFunctionHasUseServer(fn)) {
      return failServerOperation(
        "a component definition is client; the server tier marker is not admitted on it",
        { declaration: nameNode.text },
      );
    }
    return lowerComponent(
      fn,
      nameNode,
      exported ? { exported: true } : undefined,
      d,
      declaratorType,
    );
  };

  /**
   * A capitalized module-scope function value is a component. Only the
   * `function` spelling and the arrow `const` (typed or not) lower to
   * `ComponentDecl`; a function expression, or a `let`/`var` binding has no
   * `ComponentDecl` form.
   * Left as a `VarDecl`, such a component neither places nor renders as one
   * (a route falls to whole-page hydration, a same-file JSX use hits the
   * snapshot-tag shadow check), so it refuses here with the converging spelling.
   */
  const refuseNonConvergingComponent = (dcl: ts.VariableDeclaration, kind: string): void => {
    if (!ts.isIdentifier(dcl.name) || !isComponentDeclarationNameV1(dcl.name.text)) return;
    const initializer = unwrapParens(dcl.initializer!);
    const arrow = ts.isArrowFunction(initializer);
    if (!arrow && !ts.isFunctionExpression(initializer)) return;
    if (arrow && kind === "const") return;
    const name = dcl.name.text;
    // A shape no component has answers before the spelling: the converging
    // spelling would only reach the same refusal.
    refuseNotComponentShape(initializer, name);
    const form = arrow ? `is declared with \`${kind}\`` : "is a function expression";
    failComponentBody(
      `component \`${name}\` ${form}; declare it as \`const ${name} = (props: Props) => …\` or \`function ${name}(props: Props) { … }\`, with the types on its props parameter and result`,
      {
        id: "use-component-body",
        params: {
          reason: "component-declaration-form",
          declaration: name,
          spelling: `const ${name} = (props: Props) => …`,
        },
      },
    );
  };

  /** Client constructs that a module `"use server"` directive cannot hold. */
  const moduleServerClientConstruct = (
    node: ts.Statement,
  ): { readonly reason: string; readonly location: { readonly declaration: string } } | null => {
    if (
      ts.isFunctionDeclaration(node) &&
      node.name !== undefined &&
      isComponentDeclarationNameV1(node.name.text)
    ) {
      return {
        reason:
          'a component definition is client; a module "use server" directive cannot contain it',
        location: { declaration: node.name.text },
      };
    }
    if (!ts.isVariableStatement(node)) return null;
    for (const dcl of node.declarationList.declarations) {
      const name = ts.isIdentifier(dcl.name) ? dcl.name.text : "<binding>";
      // The arrow-const spelling of a component is a `ComponentDecl` like the
      // `function` spelling, so it refuses the same way.
      if (
        ts.isIdentifier(dcl.name) &&
        isComponentDeclarationNameV1(name) &&
        dcl.initializer !== undefined &&
        ts.isArrowFunction(unwrapParens(dcl.initializer))
      ) {
        return {
          reason:
            'a component definition is client; a module "use server" directive cannot contain it',
          location: { declaration: name },
        };
      }
    }
    return null;
  };

  const isDirectComponentStatement = (node: ts.Statement): boolean =>
    !suppressDirectComponentLowering &&
    componentRootBlock !== undefined &&
    node.parent === componentRootBlock;

  const lowerDirectComponentVariable = (
    node: ts.VariableStatement,
    d: number,
    declaration: ts.VariableDeclaration,
  ): ProtoNode => {
    if (node.modifiers?.length) {
      return failComponentBody("component body declarations are not exported");
    }
    suppressDirectComponentLowering = true;
    try {
      return stmt(node, d, declaration);
    } finally {
      suppressDirectComponentLowering = false;
    }
  };

  /** The static name of the class member being lowered: KST_CLASS_FORM_UNSUPPORTED's `member`. */
  let classMemberName: string | undefined;
  /** The private names (without `#`) of the class being lowered; a `#x` outside one refuses. */
  let classPrivateNames: ReadonlySet<string> | undefined;

  /** A class member's static name: its literal key, `#x`, or `constructor`. */
  const classMemberStaticName = (member: ts.ClassElement): string | undefined => {
    if (ts.isConstructorDeclaration(member)) return "constructor";
    const name = member.name;
    if (name === undefined) return undefined;
    if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name))
      return name.text;
    return ts.isNumericLiteral(name) ? numAtom(name) : undefined;
  };

  /** The erased modifiers a class member keeps as atoms. */
  interface ClassMemberModifiers {
    readonly accessibility: readonly string[];
    readonly static: boolean;
    readonly override: boolean;
    readonly readonly: boolean;
  }

  /**
   * A class member's modifiers. A decorator, `abstract`, `accessor` and a field's `declare`
   * refuse KST_CLASS_FORM_UNSUPPORTED; a modifier outside `admitted` refuses KST_UNSUPPORTED_SOURCE_FORM (TypeScript rejects it).
   */
  const classMemberModifiers = (
    member: ts.ClassElement,
    admitted: ReadonlySet<ts.SyntaxKind>,
  ): ClassMemberModifiers => {
    const accessibility: string[] = [];
    let isStatic = false;
    let isOverride = false;
    let isReadonly = false;
    const modifiers = ts.canHaveModifiers(member) ? (member.modifiers ?? []) : [];
    for (const modifier of modifiers) {
      if (modifier.kind === ts.SyntaxKind.Decorator)
        return failClassForm("decorator", modifier, classMemberName);
      if (modifier.kind === ts.SyntaxKind.AbstractKeyword)
        return failClassForm("abstract", member, classMemberName);
      if (modifier.kind === ts.SyntaxKind.AccessorKeyword)
        return failClassForm("auto-accessor", member, classMemberName);
      if (modifier.kind === ts.SyntaxKind.DeclareKeyword && ts.isPropertyDeclaration(member))
        return failClassForm("declare-field", member, classMemberName);
      if (!admitted.has(modifier.kind)) return unsupported(modifier);
      const level = classModifiers().accessibility.get(modifier.kind);
      if (level !== undefined) {
        if (accessibility.length > 0) return unsupported(modifier);
        accessibility.push(level);
      } else if (modifier.kind === ts.SyntaxKind.StaticKeyword) isStatic = true;
      else if (modifier.kind === ts.SyntaxKind.OverrideKeyword) isOverride = true;
      else if (modifier.kind === ts.SyntaxKind.ReadonlyKeyword) isReadonly = true;
    }
    return { accessibility, static: isStatic, override: isOverride, readonly: isReadonly };
  };

  /**
   * A class member's parameters. A decorator refuses KST_CLASS_FORM_UNSUPPORTED `decorator`, a constructor
   * parameter's modifier `parameter-property`.
   */
  const classMemberParams = (parameters: ts.NodeArray<ts.ParameterDeclaration>): ProtoNode => {
    for (const parameter of parameters) {
      const decorator = parameter.modifiers?.find(ts.isDecorator);
      if (decorator !== undefined) return failClassForm("decorator", decorator, classMemberName);
      if (parameter.modifiers?.length && ts.isConstructorDeclaration(parameter.parent))
        return failClassForm("parameter-property", parameter, classMemberName);
    }
    return params(parameters, "function-parameter");
  };

  /** A class member body: a `"use server"` prologue would take effect only after print. */
  const classMemberBody = (body: ts.Block, d: number): ProtoNode => {
    if (
      body.statements.some(
        (statement) => isUseServerStatement(statement) || isTemplateUseServerStatement(statement),
      )
    ) {
      return failServerOperation(
        'a "use server" body requires a function declaration, arrow or anonymous function',
        { callSite: "<class-member>" },
      );
    }
    return toBlock(body, d);
  };

  /**
   * Where a member's function starts: after the member modifiers (accessibility, `static`,
   * `override`), at `async`, `*`, `get`/`set`, the key or `constructor`, as an object method's
   * function starts at its `async`.
   */
  const classMemberFunctionStart = (
    member: ts.MethodDeclaration | ts.AccessorDeclaration | ts.ConstructorDeclaration,
  ): number => {
    const modifiers = member.modifiers;
    if (modifiers === undefined || modifiers.length === 0) return member.getStart(sf);
    const async = modifiers.find((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword);
    if (async !== undefined) return async.getStart(sf);
    const next = member.getChildren(sf).find((child) => child.pos >= modifiers.end)!;
    return next.getStart(sf);
  };

  /** A member's anonymous FunctionExpr, built as an object method's (`MethodProp`). */
  const classMemberFunction = (
    member: ts.MethodDeclaration | ts.AccessorDeclaration | ts.ConstructorDeclaration,
    body: ts.Block,
    d: number,
  ): ProtoNode =>
    debugOriginAt(
      withComponentValues(() =>
        withComponentPropShadows(parameterBindingNames(member.parameters), () =>
          proto(
            "FunctionExpr",
            [functionFlavorOf(member)],
            [
              classMemberParams(member.parameters),
              typeSlot(member.type),
              classMemberBody(body, d),
              ...typeParamsTail(member.typeParameters),
            ],
          ),
        ),
      ),
      classMemberFunctionStart(member),
      member.end,
    );

  /** Module-scope value names of the source, read on the first computed class member key. */
  let sourceModuleValueNames: ReadonlySet<string> | undefined;
  const sourceBindsValue = (name: string): boolean => {
    if (sourceModuleValueNames === undefined) {
      const names = new Set<string>();
      const bindingNamesOf = (binding: ts.BindingName): void => {
        if (ts.isIdentifier(binding)) names.add(binding.text);
        else
          for (const element of binding.elements)
            if (!ts.isOmittedExpression(element)) bindingNamesOf(element.name);
      };
      for (const statement of sf.statements) {
        if (ts.isVariableStatement(statement))
          for (const declaration of statement.declarationList.declarations)
            bindingNamesOf(declaration.name);
        else if (
          (ts.isFunctionDeclaration(statement) ||
            ts.isClassDeclaration(statement) ||
            ts.isEnumDeclaration(statement)) &&
          statement.name !== undefined
        )
          names.add(statement.name.text);
        else if (ts.isImportDeclaration(statement) && statement.importClause !== undefined) {
          const clause = statement.importClause;
          if (clause.name !== undefined) names.add(clause.name.text);
          const bindings = clause.namedBindings;
          if (bindings !== undefined && ts.isNamespaceImport(bindings))
            names.add(bindings.name.text);
          else if (bindings !== undefined)
            for (const element of bindings.elements) names.add(element.name.text);
        }
      }
      sourceModuleValueNames = names;
    }
    return sourceModuleValueNames.has(name);
  };

  /**
   * An instance member keyed `[Symbol.iterator]` or `[Symbol.asyncIterator]` →
   * `ClassComputedField` or `ClassComputedMethod`. Any other computed key, a static one, or one
   * read while the module rebinds `Symbol` refuses KST_CLASS_FORM_UNSUPPORTED `computed-key`.
   */
  const lowerComputedClassMember = (
    member: ts.PropertyDeclaration | ts.MethodDeclaration | ts.AccessorDeclaration,
    name: ts.ComputedPropertyName,
    modifiers: ClassMemberModifiers,
    d: number,
  ): ProtoNode => {
    const keyExpression = unwrapParens(name.expression);
    if (
      modifiers.static ||
      !ts.isPropertyAccessExpression(keyExpression) ||
      !ts.isIdentifier(keyExpression.expression) ||
      keyExpression.expression.text !== "Symbol" ||
      !ts.isIdentifier(keyExpression.name) ||
      !CLASS_COMPUTED_KEY_SYMBOLS.has(keyExpression.name.text) ||
      sourceBindsValue("Symbol")
    )
      return failClassForm("computed-key", name, classMemberName);
    const key = expr(keyExpression, d + 2);
    const flags = [...modifiers.accessibility, ...(modifiers.override ? ["override"] : [])];
    if (ts.isPropertyDeclaration(member)) {
      if (
        member.exclamationToken !== undefined &&
        (member.type === undefined || member.initializer !== undefined)
      )
        return unsupported(member, "a definite field `x!: T` has a type and no initializer");
      const marker =
        member.questionToken !== undefined
          ? ["optional"]
          : member.exclamationToken !== undefined
            ? ["definite"]
            : [];
      return debugOrigin(
        proto(
          "ClassComputedField",
          [...flags, ...(modifiers.readonly ? ["readonly"] : []), ...marker],
          [
            key,
            typeSlot(member.type),
            member.initializer === undefined ? proto("Missing") : expr(member.initializer, d + 2),
          ],
        ),
        member,
      );
    }
    if (member.body === undefined) return failClassForm("overload", member, classMemberName);
    if (ts.isMethodDeclaration(member) && member.questionToken !== undefined)
      return failClassForm("optional-method", member, classMemberName);
    const role = ts.isMethodDeclaration(member)
      ? "method"
      : ts.isSetAccessorDeclaration(member)
        ? "set"
        : "get";
    return debugOrigin(
      proto(
        "ClassComputedMethod",
        [role, ...flags],
        [key, classMemberFunction(member, member.body, d + 2)],
      ),
      member,
    );
  };

  /**
   * A bodiless method `[modifiers] key[?]<T>(params): R;` → `ClassMethodOverload`: type-only, an
   * overload before its implementation or an optional method without one.
   */
  const lowerMethodOverload = (
    member: ts.MethodDeclaration,
    key: string,
    flags: readonly string[],
    d: number,
  ): ProtoNode => {
    if (key.startsWith("#")) return failClassForm("overload", member, classMemberName);
    if (member.asteriskToken !== undefined || hasAsyncModifier(member))
      return unsupported(member, "an overload signature is neither async nor a generator");
    return debugOrigin(
      proto("ClassMethodOverload", flags, [
        lowerOverloadSignature(typeLowering, member, key, d + 2),
      ]),
      member,
    );
  };

  /**
   * A bodiless `[export] function name<T>(params): R;` at module top level → `FuncOverload`. A
   * nested, default-exported, async, generator or component overload refuses KST_UNSUPPORTED_SOURCE_FORM.
   */
  const lowerFuncOverload = (node: ts.FunctionDeclaration, d: number): ProtoNode => {
    const name = node.name!;
    if (d !== 0)
      return unsupported(
        node,
        "a function overload signature is admitted only at module top level",
      );
    let exported = false;
    for (const modifier of node.modifiers ?? []) {
      if (modifier.kind === ts.SyntaxKind.ExportKeyword) exported = true;
      else
        return unsupported(modifier, "a function overload signature takes no modifier but export");
    }
    if (node.asteriskToken !== undefined)
      return unsupported(node, "an overload signature is neither async nor a generator");
    if (isComponentDeclarationNameV1(name.text))
      return unsupported(node, "a component has one signature; type its props with a union");
    return proto(
      "FuncOverload",
      [name.text, ...(exported ? ["export"] : [])],
      [lowerOverloadSignature(typeLowering, node, undefined, d + 1)],
      undefined,
      nameTokens([[0, name]]),
    );
  };

  /** One class member; `undefined` for a `;` between members. */
  const lowerClassMember = (
    member: ts.ClassElement,
    constructorSeen: boolean,
    d: number,
  ): ProtoNode | undefined => {
    if (ts.isSemicolonClassElement(member)) return undefined;
    if (ts.isClassStaticBlockDeclaration(member)) return failClassForm("static-block", member);
    if (ts.isIndexSignatureDeclaration(member)) return failClassForm("index-signature", member);
    if (ts.isConstructorDeclaration(member)) {
      const modifiers = classMemberModifiers(member, classModifiers().ctor);
      if (member.body === undefined) return failClassForm("overload", member, classMemberName);
      if (constructorSeen) return unsupported(member, "a class has at most one constructor");
      if (member.type !== undefined || member.typeParameters !== undefined)
        return unsupported(member, "a constructor has no return type or type parameters");
      return debugOrigin(
        proto("ClassConstructor", modifiers.accessibility, [
          classMemberFunction(member, member.body, d + 2),
        ]),
        member,
      );
    }
    if (
      !ts.isPropertyDeclaration(member) &&
      !ts.isMethodDeclaration(member) &&
      !ts.isGetAccessorDeclaration(member) &&
      !ts.isSetAccessorDeclaration(member)
    ) {
      return unsupported(member);
    }
    const modifiers = classMemberModifiers(
      member,
      ts.isPropertyDeclaration(member)
        ? classModifiers().field
        : ts.isMethodDeclaration(member)
          ? classModifiers().method
          : classModifiers().accessor,
    );
    const name = member.name;
    if (ts.isComputedPropertyName(name))
      return lowerComputedClassMember(member, name, modifiers, d);
    if (ts.isPrivateIdentifier(name) && name.text === "#constructor")
      return unsupported(name, "#constructor is not a private name");
    const key = ts.isPrivateIdentifier(name) ? name.text : propKey(name);
    if (key === "__proto__") return failClassForm("blocked-key", name, key);
    if (!ts.isPrivateIdentifier(name) && key.startsWith("#"))
      return unsupported(
        name,
        `the class member key ${JSON.stringify(key)} spells a private name; rename the member`,
      );
    // JavaScript early errors: the constructor is never a field, accessor, async or generator
    // method, and no static member is named `prototype`.
    if (
      (key === "prototype" && modifiers.static) ||
      (key === "constructor" && (!modifiers.static || ts.isPropertyDeclaration(member)))
    ) {
      return unsupported(name, `a class member cannot be named ${key} here`);
    }
    const flags = [
      ...modifiers.accessibility,
      ...(modifiers.static ? ["static"] : []),
      ...(modifiers.override ? ["override"] : []),
    ];
    if (ts.isPropertyDeclaration(member)) {
      if (
        member.exclamationToken !== undefined &&
        (member.type === undefined || member.initializer !== undefined)
      ) {
        return unsupported(member, "a definite field `x!: T` has a type and no initializer");
      }
      const marker =
        member.questionToken !== undefined
          ? ["optional"]
          : member.exclamationToken !== undefined
            ? ["definite"]
            : [];
      return debugOrigin(
        proto(
          "ClassField",
          [key, ...flags, ...(modifiers.readonly ? ["readonly"] : []), ...marker],
          [
            typeSlot(member.type),
            member.initializer === undefined ? proto("Missing") : expr(member.initializer, d + 2),
          ],
        ),
        member,
      );
    }
    if (ts.isMethodDeclaration(member)) {
      if (member.body === undefined) return lowerMethodOverload(member, key, flags, d);
      if (member.questionToken !== undefined)
        return failClassForm("optional-method", member, classMemberName);
      return debugOrigin(
        proto(
          "ClassMethod",
          [key, "method", ...flags],
          [classMemberFunction(member, member.body, d + 2)],
        ),
        member,
      );
    }
    // A getter takes no parameter; a setter one plain parameter and no return type.
    const setter = ts.isSetAccessorDeclaration(member);
    const [parameter] = member.parameters;
    if (
      member.body === undefined ||
      member.questionToken !== undefined ||
      member.typeParameters !== undefined ||
      (setter
        ? member.parameters.length !== 1 ||
          member.type !== undefined ||
          parameter!.dotDotDotToken !== undefined ||
          parameter!.questionToken !== undefined ||
          parameter!.initializer !== undefined
        : member.parameters.length !== 0)
    ) {
      return unsupported(
        member,
        "an accessor has a body and no type parameters; a getter takes no parameter, a setter one plain parameter and no return type",
      );
    }
    return debugOrigin(
      proto(
        "ClassMethod",
        [key, setter ? "set" : "get", ...flags],
        [classMemberFunction(member, member.body, d + 2)],
      ),
      member,
    );
  };

  /** `extends` operands the NF keeps: an identifier or a member path over one. */
  const isHeritagePath = (expression: ts.Expression): boolean => {
    const inner = unwrapParens(expression);
    return (
      ts.isIdentifier(inner) ||
      (ts.isPropertyAccessExpression(inner) &&
        inner.questionDotToken === undefined &&
        ts.isIdentifier(inner.name) &&
        isHeritagePath(inner.expression))
    );
  };

  /** A module top-level class declaration → `ClassDecl`. */
  const lowerClass = (node: ts.ClassDeclaration, d: number): ProtoNode => {
    let exported: true | undefined;
    for (const modifier of node.modifiers ?? []) {
      if (modifier.kind === ts.SyntaxKind.ExportKeyword) exported = true;
      else if (modifier.kind === ts.SyntaxKind.Decorator) failClassForm("decorator", modifier);
      else if (modifier.kind === ts.SyntaxKind.AbstractKeyword) failClassForm("abstract", node);
      else if (modifier.kind === ts.SyntaxKind.DefaultKeyword)
        failNamedOnly("export default is not admitted; use a named export");
      else unsupported(modifier);
    }
    if (node.name === undefined) return unsupported(node);
    let heritage = proto("Missing");
    let heritageTypeArgs = proto("Missing");
    const implementsTypes: ProtoNode[] = [];
    let implementsSeen = false;
    for (const clause of node.heritageClauses ?? []) {
      if (clause.token === ts.SyntaxKind.ImplementsKeyword) {
        implementsSeen = true;
        for (const type of clause.types) {
          if (heritageEntityName(type.expression) === undefined) return unsupported(type);
          implementsTypes.push(lowerHeritageReference(typeLowering, type, 0));
        }
        continue;
      }
      if (implementsSeen || clause.types.length !== 1) return unsupported(clause);
      const type = clause.types[0]!;
      if (!isHeritagePath(type.expression)) return failClassForm("call-heritage", type.expression);
      heritage = expr(type.expression, d + 1);
      heritageTypeArgs = typeArgList(type.typeArguments);
    }
    // Its private names: each declared once, but for one getter and setter of the same placement.
    const privateUses = new Map<string, string>();
    for (const member of node.members) {
      if (member.name === undefined || !ts.isPrivateIdentifier(member.name)) continue;
      if (ts.isMethodDeclaration(member) && member.body === undefined) continue;
      const placement = (ts.canHaveModifiers(member) ? (member.modifiers ?? []) : []).some(
        (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
      )
        ? "static"
        : "instance";
      const use = ts.isGetAccessorDeclaration(member)
        ? `get:${placement}`
        : ts.isSetAccessorDeclaration(member)
          ? `set:${placement}`
          : "other";
      const name = member.name.text.slice(1);
      const previous = privateUses.get(name);
      const pair = (a: string | undefined, b: string): boolean =>
        a?.startsWith("get:") === true && b === `set:${a.slice(4)}`;
      if (previous !== undefined && !pair(previous, use) && !pair(use, previous))
        return unsupported(member.name, `the class declares #${name} twice`);
      privateUses.set(name, previous === undefined ? use : "pair");
    }
    const outerPrivateNames = classPrivateNames;
    classPrivateNames = new Set(privateUses.keys());
    const members: ProtoNode[] = [];
    let constructorSeen = false;
    try {
      for (const member of node.members) {
        const outerMember = classMemberName;
        classMemberName = classMemberStaticName(member);
        try {
          const lowered = lowerClassMember(member, constructorSeen, d);
          if (lowered === undefined) continue;
          constructorSeen ||= ClassConstructor.is(lowered);
          members.push(lowered);
        } finally {
          classMemberName = outerMember;
        }
      }
    } finally {
      classPrivateNames = outerPrivateNames;
    }
    return proto(
      "ClassDecl",
      [bindingName(node.name, "top-variable")],
      [
        heritage,
        heritageTypeArgs,
        ...typeParamsTail(node.typeParameters),
        implementsTypes.length === 0
          ? proto("Missing")
          : protoList("InterfaceHeritageList", implementsTypes),
        ...members,
      ],
      exported ? { exported: true } : undefined,
    );
  };

  /**
   * A module top-level `enum` or `const enum` → `EnumDecl`. A nested enum, `declare enum`, a second
   * declaration of one enum name (declaration merging), a computed or numeric member name and an
   * initializer that is not a constant enum expression over literals and this enum's earlier
   * members refuse KST_UNSUPPORTED_SOURCE_FORM naming the form.
   */
  const lowerEnum = (node: ts.EnumDeclaration, d: number): ProtoNode => {
    if (d !== 0)
      return unsupported(
        node,
        "an enum below module top level is not admitted; move it to module top level",
      );
    let exported: true | undefined;
    let isConst = false;
    for (const modifier of node.modifiers ?? []) {
      if (modifier.kind === ts.SyntaxKind.ExportKeyword) exported = true;
      else if (modifier.kind === ts.SyntaxKind.ConstKeyword) isConst = true;
      else if (modifier.kind === ts.SyntaxKind.DeclareKeyword)
        return unsupported(modifier, "declare enum is not admitted; declare the enum's members");
      else return unsupported(modifier);
    }
    const name = node.name.text;
    if (sf.statements.find((s) => ts.isEnumDeclaration(s) && s.name.text === name) !== node) {
      return unsupported(
        node,
        `a second declaration of enum ${name} (enum declaration merging) is not admitted; declare every member in one enum`,
      );
    }
    // Each earlier member's value.
    const earlier = new Map<string, string | number>();
    let previous: string | number = -1;
    const members = node.members.map((member): ProtoNode => {
      const memberName = member.name;
      if (!ts.isIdentifier(memberName) && !ts.isStringLiteral(memberName)) {
        return unsupported(
          memberName,
          "an enum member name is an identifier or a string literal; a computed or numeric name is not admitted",
        );
      }
      const key = memberName.text;
      // A member key binds in the enum's scope, so it shadows an import of its name there.
      boundNames.set(key, (boundNames.get(key) ?? 0) + 1);
      let init: ProtoNode = proto("Missing");
      if (member.initializer !== undefined) {
        init = expr(member.initializer, d + 2);
        const value = enumInitializerValueV1(init as never, name, earlier);
        if (typeof value === "object") {
          return unsupported(
            member.initializer,
            `an enum member initializer is a string literal, or a numeric expression over number literals and earlier numeric members of ${name} (\`A\`, \`${name}.A\`): ${value.refused}`,
          );
        }
        previous = value;
      } else if (typeof previous === "number") previous += 1;
      else
        return unsupported(
          member,
          `${name}.${key} follows a string member, so it needs an initializer`,
        );
      earlier.set(key, previous);
      return debugOrigin(proto("EnumMember", [key], [init]), member);
    });
    return proto(
      "EnumDecl",
      [bindingName(node.name, "top-variable"), ...(isConst ? ["const"] : [])],
      members,
      exported ? { exported: true } : undefined,
    );
  };

  /**
   * `super`: the callee of a derived class constructor's `super(...)`
   * or the object of a class member's `super.x` / `super[k]`, arrows passing the place through
   * (`validateNode`). Anywhere else refuses KST_UNSUPPORTED_SOURCE_FORM.
   */
  const lowerSuper = (node: ts.Expression): ProtoNode => {
    const parent = node.parent;
    const call = ts.isCallExpression(parent) && parent.expression === node;
    const property =
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === node;
    let container: ts.Node = parent;
    while (
      !ts.isSourceFile(container) &&
      (ts.isArrowFunction(container) ||
        !(
          ts.isFunctionLike(container) ||
          ts.isClassElement(container) ||
          ts.isClassLike(container)
        ))
    ) {
      container = container.parent;
    }
    const member =
      !ts.isSourceFile(container) &&
      ts.isClassDeclaration(container.parent) &&
      (ts.isMethodDeclaration(container) ||
        ts.isGetAccessorDeclaration(container) ||
        ts.isSetAccessorDeclaration(container) ||
        ts.isPropertyDeclaration(container) ||
        ts.isConstructorDeclaration(container))
        ? container
        : undefined;
    const derived =
      (member?.parent as ts.ClassDeclaration | undefined)?.heritageClauses?.some(
        (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
      ) === true;
    if (
      member !== undefined &&
      (property || (call && derived && ts.isConstructorDeclaration(member)))
    ) {
      return proto("Super");
    }
    return unsupported(
      node,
      "super is admitted only as the super(...) call of a derived class constructor or as the object of a class member's super.x or super[k] read",
    );
  };

  /** A `#x in o` brand check: KST_CLASS_FORM_UNSUPPORTED `private-name`. */
  const refusePrivateName = (node: ts.Node): never =>
    failClassForm("private-name", node, classMemberName);

  /** A `type` alias, at module top level, below it or in a `declare global` block. */
  const lowerTypeAlias = (node: ts.TypeAliasDeclaration): ProtoNode => {
    const exported = namedExportFlag(node.modifiers);
    // TypeScript admits `const` type parameters on functions only.
    const constParameter = node.typeParameters?.find((parameter) =>
      parameter.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ConstKeyword),
    );
    if (constParameter !== undefined) return unsupported(constParameter);
    return proto(
      "TypeAliasDecl",
      [bindingName(node.name, "top-variable", "type")],
      [typeSlot(node.type), ...typeParamsTail(node.typeParameters)],
      exported ? { exported: true } : undefined,
    );
  };

  /** An interface. It retains each heritage reference and member as a type node. */
  const lowerInterface = (node: ts.InterfaceDeclaration): ProtoNode => {
    const heritage: ProtoNode[] = [];
    for (const clause of node.heritageClauses ?? []) {
      if (clause.token !== ts.SyntaxKind.ExtendsKeyword) return unsupported(clause);
      for (const type of clause.types) {
        if (heritageEntityName(type.expression) === undefined) return unsupported(type);
        heritage.push(lowerHeritageReference(typeLowering, type, 0));
      }
    }
    const exported = namedExportFlag(node.modifiers);
    const constParameter = node.typeParameters?.find((parameter) =>
      parameter.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ConstKeyword),
    );
    if (constParameter !== undefined) return unsupported(constParameter);
    const opening = node
      .getChildren(sf)
      .find((child) => child.kind === ts.SyntaxKind.OpenBraceToken)!;
    return proto(
      "InterfaceDecl",
      [bindingName(node.name, "top-variable", "type")],
      [
        withAuthoredSourceSpan(
          proto(
            "InterfaceMembers",
            [],
            node.members.map((member) => lowerTypeMember(typeLowering, member, 0)),
          ),
          { start: opening.getStart(sf), end: node.end },
        ),
        heritage.length === 0 ? proto("Missing") : protoList("InterfaceHeritageList", heritage),
        ...typeParamsTail(node.typeParameters),
      ],
      exported ? { exported: true } : undefined,
    );
  };

  /** Module-scope type names of the source (`moduleTypeScopeNamesV1`), read on the first nested type. */
  let sourceModuleTypeNames: ReadonlySet<string> | undefined;
  /** A type alias or interface below module top level may not reuse a module-scope type name. */
  const refuseNestedTypeShadow = (name: ts.Identifier): void => {
    sourceModuleTypeNames ??= new Set(
      sf.statements.flatMap((statement): readonly string[] => {
        if (
          ts.isTypeAliasDeclaration(statement) ||
          ts.isInterfaceDeclaration(statement) ||
          ts.isClassDeclaration(statement) ||
          ts.isEnumDeclaration(statement)
        )
          return statement.name === undefined ? [] : [statement.name.text];
        if (!ts.isImportDeclaration(statement) || statement.importClause === undefined) return [];
        const clause = statement.importClause;
        const bindings = clause.namedBindings;
        return [
          ...(clause.name === undefined ? [] : [clause.name.text]),
          ...(bindings === undefined
            ? []
            : ts.isNamespaceImport(bindings)
              ? [bindings.name.text]
              : bindings.elements.map((element) => element.name.text)),
        ];
      }),
    );
    if (sourceModuleTypeNames.has(name.text))
      unsupported(name, nestedTypeShadowMessageV1(name.text));
  };

  /**
   * `declare global { … }` at module top level → `GlobalAugmentation`: its interfaces, type aliases
   * and typed `var`/`let`/`const` declarations (`AmbientVar`). They are global, so they bind no
   * module name. Any other declaration in the block refuses KST_UNSUPPORTED_SOURCE_FORM by name.
   */
  const lowerGlobalAugmentation = (node: ts.ModuleDeclaration, d: number): ProtoNode => {
    if (d !== 0) return unsupported(node, "declare global is admitted only at module top level");
    const body = node.body;
    if (body === undefined || !ts.isModuleBlock(body)) return unsupported(node);
    const declarations = body.statements.map((statement): ProtoNode => {
      const modifier = ts.canHaveModifiers(statement) ? ts.getModifiers(statement)?.[0] : undefined;
      if (modifier !== undefined)
        return unsupported(
          modifier,
          `a modifier on a declaration in declare global is not admitted; remove ${modifier.getText(sf)}`,
        );
      let lowered: ProtoNode;
      if (ts.isInterfaceDeclaration(statement)) lowered = lowerInterface(statement);
      else if (ts.isTypeAliasDeclaration(statement)) lowered = lowerTypeAlias(statement);
      else if (ts.isVariableStatement(statement)) lowered = lowerAmbientVar(statement);
      else {
        const form = ts.isModuleDeclaration(statement)
          ? "a namespace"
          : ts.isEnumDeclaration(statement)
            ? "an enum"
            : ts.isClassDeclaration(statement)
              ? "a class"
              : ts.isFunctionDeclaration(statement)
                ? "a function"
                : `a ${ts.SyntaxKind[statement.kind]}`;
        return unsupported(
          statement,
          `${form} in declare global is not admitted; declare an interface, a type alias or a typed var, let or const`,
        );
      }
      return withAuthoredSourceSpan(withDeclarationName(lowered, statement), {
        start: statement.getStart(sf),
        end: statement.end,
      });
    });
    return proto("GlobalAugmentation", [], declarations);
  };

  /** `var|let|const name: T;` in `declare global`: one typed declarator, no initializer. */
  const lowerAmbientVar = (statement: ts.VariableStatement): ProtoNode => {
    const list = statement.declarationList;
    const scoped = list.flags & ts.NodeFlags.BlockScoped;
    const declKind =
      scoped === ts.NodeFlags.Const
        ? "const"
        : scoped === ts.NodeFlags.Let
          ? "let"
          : scoped === 0
            ? "var"
            : undefined;
    if (declKind === undefined) return unsupported(list);
    const only = list.declarations.length === 1 ? list.declarations[0]! : undefined;
    if (only === undefined)
      return unsupported(statement, "declare one variable per statement in declare global");
    if (only.type === undefined || only.initializer !== undefined || only.exclamationToken)
      return unsupported(
        only,
        "a variable in declare global takes a type and no initializer: var name: T;",
      );
    return proto(
      "AmbientVar",
      [declKind, bindingName(only.name, "top-variable")],
      [typeSlot(only.type)],
    );
  };

  const lowerStatement = (
    node: ts.Statement,
    d: number,
    declaration?: ts.VariableDeclaration,
  ): ProtoNode => {
    if (d > MAX_NF_DEPTH) return failDepth();
    // Conflicting module/function placement refuses. A server
    // module holds exported server functions and tier-neutral helpers; client
    // declarations about a server thing (action / query / submission) and
    // client roots (component and app-state) name the module directive.
    if (d === 0 && moduleHasServerDirective) {
      const moduleClient = moduleServerClientConstruct(node);
      if (moduleClient !== null) {
        return failServerOperation(moduleClient.reason, moduleClient.location);
      }
    }
    if (isDirectComponentStatement(node) && ts.isVariableStatement(node)) {
      return lowerDirectComponentVariable(node, d, declaration!);
    }
    if (isDirectComponentStatement(node) && ts.isFunctionDeclaration(node)) {
      if (node.name === undefined || node.body === undefined) {
        return failComponentBody("a component body function must be named and have a body");
      }
      return lowerBodyFunction(node.name, node, d);
    }
    if (ts.isTypeAliasDeclaration(node)) {
      if (d !== 0) refuseNestedTypeShadow(node.name);
      return lowerTypeAlias(node);
    }
    if (ts.isInterfaceDeclaration(node)) {
      if (d !== 0) refuseNestedTypeShadow(node.name);
      return lowerInterface(node);
    }
    if (ts.isVariableStatement(node)) {
      const exported = namedExportFlag(node.modifiers);
      const dcl = declaration!;
      const serverModuleExport = d === 0 && moduleHasServerDirective && exported === true;
      if (serverModuleExport && dcl.initializer === undefined) {
        return failServerOperation(
          "a module server export must have an evaluated callable initializer",
          { declaration: ts.isIdentifier(dcl.name) ? dcl.name.text : "<binding>" },
        );
      }
      // Every parameter of a module server export is a transported argument; a `this` parameter
      // would take one.
      const serverCallable =
        serverModuleExport && dcl.initializer !== undefined
          ? unwrapParens(dcl.initializer)
          : undefined;
      if (
        serverCallable !== undefined &&
        ts.isFunctionExpression(serverCallable) &&
        serverCallable.parameters.some(
          (parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === "this",
        )
      ) {
        return failServerOperation(
          "a server function has no `this` parameter; its parameters are the transported arguments",
          { declaration: ts.isIdentifier(dcl.name) ? dcl.name.text : "<binding>" },
        );
      }
      if (dcl.exclamationToken) return unsupported(dcl);
      // `const f = GET(async () => { "use server"; ... })` defines the named server function `f`.
      const getDefinition = getDefinitionOf(node, dcl, d);
      if (getDefinition !== undefined) return lowerGetDefinition(dcl, getDefinition, exported, d);
      const kind = declKind(node.declarationList);
      if (
        !ts.isIdentifier(dcl.name) &&
        !ts.isArrayBindingPattern(dcl.name) &&
        !ts.isObjectBindingPattern(dcl.name)
      ) {
        return unsupported(dcl.name);
      }
      // Identifier-only special lowerings. An ArrayPattern head is ordinary
      // VarDecl syntax (the createSignal shape change).
      if (ts.isIdentifier(dcl.name)) {
        if (d === 0 && dcl.initializer !== undefined) refuseNonConvergingComponent(dcl, kind);
        if (
          d === 0 &&
          kind === "const" &&
          dcl.initializer !== undefined &&
          isComponentDeclarationNameV1(dcl.name.text)
        ) {
          // Parentheses are peeled because `expr` erases them as formatting, so
          // `const C = (() => {})` and `const C = () => {}` are one NF.
          const initializer = unwrapParens(dcl.initializer);
          if (ts.isArrowFunction(initializer)) {
            return lowerArrowComponent(dcl.name, initializer, exported, d, dcl.type);
          }
        }
      }
      // Pattern heads skip the identifier-only special lowerings above and
      // land here as ordinary VarDecl. `bindingTarget` is the only site that
      // may produce ArrayPattern / ObjectPattern; the other twenty
      // `bindingName` callers stay name-atoms.
      // land here as ordinary VarDecl — except collection, a single-name
      // identity construct. Exploding would invent which binder is "the"
      // collection; keying `varDeclName`/`declName` on
      // `atoms[0]` silently overwrites or throws uncoded, so the declaration is not representable.
      if (!ts.isIdentifier(dcl.name)) {
        const identity = identityDeclCallee(dcl);
        if (identity !== null) {
          throw new NormalizeError(
            "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
            `${identity} declaration name must be a bare identifier`,
            {
              id: "restructure-for-statement-lane",
              params: { reason: "entity-field-not-representable" },
            },
          );
        }
      }
      // `bindingTarget` is the only site that may produce ArrayPattern; the
      // other twenty `bindingName` callers stay name-atoms.
      let initializerNode: ProtoNode;
      if (d === 0 && dcl.initializer !== undefined)
        collectionDeclarationSites.add(unwrapParens(dcl.initializer));
      if (dcl.initializer === undefined) {
        initializerNode = proto("Missing");
      } else if (d === 0 && kind === "const" && ts.isIdentifier(dcl.name)) {
        const initializer = unwrapParens(dcl.initializer);
        const firstArgument =
          ts.isCallExpression(initializer) && initializer.arguments[0] !== undefined
            ? unwrapParens(initializer.arguments[0])
            : undefined;
        initializerNode =
          ts.isCallExpression(initializer) &&
          initializer.questionDotToken === undefined &&
          !initializer.typeArguments?.length &&
          firstArgument !== undefined &&
          (ts.isArrowFunction(firstArgument) || ts.isFunctionExpression(firstArgument)) &&
          inlineFunctionHasUseServer(firstArgument)
            ? lowerCallWithInlineServerArg(initializer, d + 1)
            : expr(dcl.initializer, d + 1);
      } else {
        initializerNode = expr(dcl.initializer, d + 1);
      }
      admitEnvPatternKeys(dcl.name, initializerNode);
      return proto(
        "VarDecl",
        [kind, ...(serverModuleExport ? [SERVER_MODULE_EXPORT_ATOM] : [])],
        [
          bindingTarget(dcl.name, d === 0 ? "top-variable" : "block-variable", d),
          typeSlot(dcl.type),
          initializerNode,
        ],
        exported ? { exported: true } : undefined,
      );
    }
    if (ts.isBlock(node)) return toBlock(node, d + 1);
    if (ts.isExpressionStatement(node)) {
      // Parentheses prevent source directives but disappear from NF. Do not let
      // a callable's ordinary string statement become a server marker on print;
      // other callable strings print and reparse as the same statement.
      const value = unwrapParens(node.expression);
      if (
        value !== node.expression &&
        (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) &&
        value.text === "use server" &&
        ts.isBlock(node.parent) &&
        ts.isFunctionLike(node.parent.parent)
      ) {
        return fail(
          'a parenthesized "use server" in a callable body would print as a directive; ' +
            "write a string-literal directive or remove it",
        );
      }
      if (
        (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) &&
        isCommitDirectiveV1(value.text) &&
        !isFunctionDirectivePrologue(node)
      ) {
        throw misplacedCommitDirective(value.text);
      }
      if (d === 0) collectionDeclarationSites.add(value);
      return proto("ExprStmt", [], [expr(node.expression, d + 1)]);
    }
    if (ts.isReturnStatement(node)) {
      return proto(
        "Return",
        [],
        [node.expression ? expr(node.expression, d + 1) : proto("Missing")],
      );
    }
    if (ts.isThrowStatement(node)) {
      return proto("Throw", [], [expr(node.expression, d + 1)]);
    }
    if (ts.isTryStatement(node)) {
      const clause = node.catchClause;
      const catchBinding = clause?.variableDeclaration;
      // JS forbids an initializer here; the pattern's own defaults are ordinary.
      if (catchBinding?.initializer) return unsupported(catchBinding.initializer);
      return proto(
        "Try",
        [],
        [
          toBlock(node.tryBlock, d + 1),
          catchBinding
            ? withComponentPropShadows(tsBindingNames(catchBinding.name), () =>
                bindingTarget(catchBinding.name, "block-variable", d + 1),
              )
            : proto("Missing"),
          // The catch annotation (`unknown`/`any`) is identity-bearing source.
          typeSlot(catchBinding?.type),
          clause
            ? withComponentPropShadows(
                catchBinding === undefined ? [] : tsBindingNames(catchBinding.name),
                () => toBlock(clause.block, d + 1),
              )
            : proto("Missing"),
          node.finallyBlock ? toBlock(node.finallyBlock, d + 1) : proto("Missing"),
        ],
      );
    }
    if (ts.isIfStatement(node)) {
      return proto(
        "If",
        [],
        [
          expr(node.expression, d + 1),
          toBlock(node.thenStatement, d + 1),
          node.elseStatement ? toBlock(node.elseStatement, d + 1) : proto("Missing"),
        ],
      );
    }
    if (ts.isWhileStatement(node)) {
      return proto("While", [], [expr(node.expression, d + 1), toBlock(node.statement, d + 1)]);
    }
    if (ts.isForOfStatement(node)) {
      if (node.awaitModifier) refuseMisplacedSuspension(node, "await");
      if (!ts.isVariableDeclarationList(node.initializer)) return unsupported(node.initializer);
      const kind = declKind(node.initializer);
      const decls = node.initializer.declarations;
      if (decls.length !== 1) return unsupported(node.initializer);
      return withComponentPropShadows(tsBindingNames(decls[0]!.name), () =>
        proto(
          "ForOf",
          [kind, ...(node.awaitModifier ? [FOR_AWAIT_ATOM] : [])],
          [
            bindingTarget(decls[0]!.name, d === 0 ? "top-for-of" : "block-for-of", d),
            expr(node.expression, d + 1),
            toBlock(node.statement, d + 1),
          ],
        ),
      );
    }
    if (ts.isForStatement(node)) {
      const initializer = node.initializer;
      let loopNames: string[] = [];
      let init: () => ProtoNode = () => proto("Missing");
      if (initializer !== undefined && ts.isVariableDeclarationList(initializer)) {
        const kind = declKind(initializer);
        const declarations = initializer.declarations;
        for (const dcl of declarations) {
          if (dcl.exclamationToken) return unsupported(dcl);
        }
        loopNames = declarations.flatMap((dcl) => tsBindingNames(dcl.name));
        // The first declaration spans the list's `let`, as it prints.
        init = () =>
          protoList(
            "VarDeclList",
            declarations.map((dcl, index) =>
              debugOriginAt(
                proto(
                  "VarDecl",
                  [kind],
                  [
                    bindingTarget(dcl.name, "block-variable", d + 1),
                    typeSlot(dcl.type),
                    dcl.initializer === undefined ? proto("Missing") : expr(dcl.initializer, d + 2),
                  ],
                ),
                (index === 0 ? initializer : dcl).getStart(sf),
                dcl.end,
              ),
            ),
          );
      } else if (initializer !== undefined) {
        init = () => expr(initializer, d + 1);
      }
      // The init binding shadows enclosing names in every slot of the loop.
      return withComponentPropShadows(loopNames, () =>
        proto(
          "For",
          [],
          [
            init(),
            node.condition === undefined ? proto("Missing") : expr(node.condition, d + 1),
            node.incrementor === undefined ? proto("Missing") : expr(node.incrementor, d + 1),
            toBlock(node.statement, d + 1),
          ],
        ),
      );
    }
    if (ts.isSwitchStatement(node)) {
      const switchBindings = statementBindingNames(
        node.caseBlock.clauses.flatMap((clause) => [...clause.statements]),
      );
      const clauses = withComponentPropShadows(switchBindings, () =>
        node.caseBlock.clauses.map((clause): ProtoNode => {
          if (ts.isCaseClause(clause)) {
            return debugOrigin(
              proto(
                "Case",
                [],
                [expr(clause.expression, d + 2), ...stmts(clause.statements, d + 2)],
              ),
              clause,
            );
          }
          if (ts.isDefaultClause(clause)) {
            return debugOrigin(proto("Default", [], stmts(clause.statements, d + 2)), clause);
          }
          return unsupported(clause);
        }),
      );
      return proto("SwitchStmt", [], [expr(node.expression, d + 1), ...clauses]);
    }
    if (ts.isBreakStatement(node)) {
      if (node.label) return fail("labels are outside the normal-form slice");
      return proto("Break");
    }
    if (ts.isContinueStatement(node)) {
      if (node.label) return fail("labels are outside the normal-form slice");
      return proto("Continue");
    }
    if (ts.isFunctionDeclaration(node)) {
      if (functionHasUseServer(node)) {
        return lowerServerFunction(node, d);
      }
      const exportFlags = functionExportFlags(node.modifiers);
      const generator = node.asteriskToken !== undefined;
      const async = hasAsyncModifier(node);
      if (node.name !== undefined && node.body === undefined) return lowerFuncOverload(node, d);
      if (!node.name || !node.body) return unsupported(node);
      // Ordinary client functions retain their callable form when returning JSX.
      // Component recognition: a top-level capitalized function is a
      // component definition. Its complete authored Block is retained, including
      // control flow, bare returns, and an absent return.
      if (d === 0) {
        if (isComponentDeclarationNameV1(node.name.text)) {
          return lowerComponent(node, node.name, exportFlags, d);
        }
      }
      const functionName = node.name;
      const functionBody = node.body;
      return withComponentValues(() =>
        withComponentPropShadows(parameterBindingNames(node.parameters), () =>
          proto(
            "FuncDecl",
            [
              bindingName(functionName, d === 0 ? "top-function" : "block-function"),
              ...(async && generator
                ? [ASYNC_GENERATOR_ATOM]
                : async
                  ? [ASYNC_ATOM]
                  : generator
                    ? [GENERATOR_ATOM]
                    : []),
            ],
            [
              params(node.parameters, "function-parameter"),
              typeSlot(node.type),
              toBlock(functionBody, d + 1),
              ...typeParamsTail(node.typeParameters),
            ],
            exportFlags,
          ),
        ),
      );
    }
    if (ts.isClassDeclaration(node)) {
      if (d !== 0) return failClassForm("nested-class", node, classMemberName);
      return lowerClass(node, d);
    }
    if (ts.isEnumDeclaration(node)) return lowerEnum(node, d);
    if (ts.isModuleDeclaration(node) && (node.flags & ts.NodeFlags.GlobalAugmentation) !== 0)
      return lowerGlobalAugmentation(node, d);
    return unsupported(node);
  };

  /** A declaration's name token, on its name atom (`declarationNameAtomV1`). */
  const withDeclarationName = (
    lowered: ProtoNode,
    node: ts.Statement,
    declaration?: ts.VariableDeclaration,
  ): ProtoNode => {
    const nameAtom = declarationNameAtomV1(lowered);
    if (nameAtom === undefined) return lowered;
    const name =
      declaration !== undefined
        ? declaration.name
        : ts.isFunctionDeclaration(node) ||
            ts.isClassDeclaration(node) ||
            ts.isTypeAliasDeclaration(node) ||
            ts.isInterfaceDeclaration(node) ||
            ts.isEnumDeclaration(node)
          ? node.name
          : undefined;
    return name !== undefined && ts.isIdentifier(name)
      ? nameSpanned(lowered, nameAtom, name)
      : lowered;
  };

  const stmt = (node: ts.Statement, d: number, declaration?: ts.VariableDeclaration): ProtoNode => {
    // A grouped statement has distinct authored declaration occurrences. Keep
    // the existing full-statement span for the single-declarator spelling.
    const sourceNode =
      declaration !== undefined &&
      ts.isVariableStatement(node) &&
      node.declarationList.declarations.length > 1
        ? declaration
        : node;
    let lowered: ProtoNode;
    try {
      lowered = lowerStatement(node, d, declaration);
      lowered = liftInstanceMarkerV1(
        sf,
        node,
        lowered,
        options.operandContext?.moduleStatement ?? d === 0,
        options.catalogRecords,
      );
    } catch (error) {
      locateRefusal(error, sf, sourceNode, d === 0 ? declaredName(node, declaration) : undefined);
      throw error;
    }
    lowered = withDeclarationName(lowered, node, declaration);
    return withAuthoredSourceSpan(lowered, {
      start: sourceNode.getStart(sf),
      end: sourceNode.end,
    });
  };

  const propKey = (name: ts.PropertyName): string => {
    if (ts.isIdentifier(name)) return name.text;
    if (ts.isStringLiteral(name)) return name.text;
    if (ts.isNumericLiteral(name)) return numAtom(name);
    return unsupported(name);
  };

  type OptionalChainPart =
    | {
        readonly kind: "member";
        readonly node: ts.PropertyAccessExpression;
        readonly optional: boolean;
        readonly assertions: number;
      }
    | {
        readonly kind: "index";
        readonly node: ts.ElementAccessExpression;
        readonly optional: boolean;
        readonly assertions: number;
      }
    | {
        readonly kind: "call";
        readonly node: ts.CallExpression;
        readonly optional: boolean;
        readonly assertions: number;
      };

  /**
   * Flatten one optional-chain run without crossing a parenthesized boundary.
   * A boundary is semantically load-bearing: `(a?.b).c` must remain a Member
   * over an OptionalChain, while `a?.b.c` is one continuous OptionalChain.
   */
  const optionalChainParts = (
    root: ts.Expression,
  ): { readonly base: ts.Expression; readonly parts: readonly OptionalChainPart[] } | undefined => {
    let current: ts.Expression = root;
    const parts: OptionalChainPart[] = [];
    let assertions = 0;
    let assertionRoot: ts.NonNullExpression | undefined;
    while (
      (ts.isPropertyAccessExpression(current) && !isImportMetaEnv(current)) ||
      ts.isElementAccessExpression(current) ||
      ts.isCallExpression(current) ||
      ts.isNonNullExpression(current)
    ) {
      if (ts.isNonNullExpression(current)) {
        assertionRoot ??= current;
        assertions += 1;
        current = current.expression;
        continue;
      }
      if (ts.isPropertyAccessExpression(current) && ts.isPrivateIdentifier(current.name)) {
        // `this.#f?.()`: a private member before the chain is its base (`PrivateMember`); one
        // inside a chain (`a?.b.#x`, `a?.#x`) has no chain segment and refuses.
        if ((current.flags & ts.NodeFlags.OptionalChain) !== 0) return unsupported(current.name);
        break;
      }
      if (ts.isPropertyAccessExpression(current)) {
        parts.unshift({
          kind: "member",
          node: current,
          optional: current.questionDotToken !== undefined,
          assertions,
        });
        current = current.expression;
      } else if (ts.isElementAccessExpression(current)) {
        parts.unshift({
          kind: "index",
          node: current,
          optional: current.questionDotToken !== undefined,
          assertions,
        });
        current = current.expression;
      } else {
        parts.unshift({
          kind: "call",
          node: current,
          optional: current.questionDotToken !== undefined,
          assertions,
        });
        current = current.expression;
      }
      assertions = 0;
      assertionRoot = undefined;
    }
    // A prefix assertion belongs to the base, not a chain step. Parentheses
    // also stop decomposition: `(value?.item)!` stays an outer assertion.
    if (assertionRoot !== undefined) current = assertionRoot;
    return parts.some((part) => part.optional) ? { base: current, parts } : undefined;
  };

  const lowerOptionalChain = (node: ts.Expression, d: number): ProtoNode | undefined => {
    const flattened = optionalChainParts(node);
    if (flattened === undefined) return undefined;
    // `Super` stands only below a `Member`, `Index` or `Call`.
    if (flattened.base.kind === ts.SyntaxKind.SuperKeyword)
      return unsupported(node, "an optional chain cannot start at super");
    const children: ProtoNode[] = [expr(flattened.base, d + 1)];
    // The first segment reads `import.meta.env` itself (`import.meta.env?.PUBLIC_X`).
    const envBase = isEnvValue(children[0]!);
    for (const [i, part] of flattened.parts.entries()) {
      const mode = part.optional ? OPTIONAL_CHAIN_ATOM : CONTINUOUS_CHAIN_ATOM;
      const suffix = Array<string>(part.assertions).fill(CHAIN_NON_NULL_ATOM);
      if (part.kind === "member") {
        if (!ts.isIdentifier(part.node.name)) return unsupported(part.node.name);
        if (envBase && i === 0) admitEnvMemberName(part.node.name.text, part.node);
        children.push(
          debugOrigin(proto("ChainMember", [mode, part.node.name.text, ...suffix]), part.node.name),
        );
      } else if (part.kind === "index") {
        if (part.node.argumentExpression === undefined) return unsupported(part.node);
        const key = expr(part.node.argumentExpression, d + 1);
        if (envBase && i === 0) admitEnvIndexKey(key, part.node);
        children.push(debugOrigin(proto("ChainIndex", [mode, ...suffix], [key]), part.node));
      } else {
        children.push(
          debugOrigin(
            proto(
              "ChainCall",
              [mode, ...suffix],
              [
                typeArgList(part.node.typeArguments),
                ...part.node.arguments.map((argument) =>
                  ts.isSpreadElement(argument)
                    ? debugOrigin(proto("Spread", [], [expr(argument.expression, d + 1)]), argument)
                    : expr(argument, d + 1),
                ),
              ],
            ),
            part.node,
          ),
        );
      }
    }
    return proto("OptionalChain", [], children);
  };

  // The shared lvalue lowering for `Assign` and `Update`.
  const assignmentTarget = (left: ts.Expression, d: number): ProtoNode => {
    // Assignment targets have one component-only widening: a static prop
    // path with a receiver and final member (`props.raw.text`). Lower it
    // contextually before the ordinary expression walk so the complete
    // path survives as one PropRead. A one-segment prop path still names
    // the prop binding itself and is not writable.
    if (isImportMetaEnv(unwrapTsValueExpr(left))) return failEnvAccess("assignment", null, left);
    const componentPropTarget = componentValueDepth > 0 ? tryComponentPropRead(left) : undefined;
    // A template item may use the same dotted spelling as a component
    // prop, but it is not a component-prop root. Keep its receiver in the
    // enclosing template scope and lower only the final access as the
    // ordinary assignment target. Effects can then issue the typed
    // unsupported-write diagnostic without admitting template mutation.
    const target =
      componentPropTarget ??
      (ts.isPropertyAccessExpression(left) &&
      left.questionDotToken === undefined &&
      ts.isPrivateIdentifier(left.name)
        ? expr(left, d + 1)
        : undefined) ??
      (ts.isPropertyAccessExpression(left) &&
      left.questionDotToken === undefined &&
      ts.isIdentifier(left.name)
        ? proto(
            "Member",
            [left.name.text],
            [expr(left.expression, d + 1)],
            undefined,
            nameTokens([[0, left.name]]),
          )
        : ts.isElementAccessExpression(left) && left.questionDotToken === undefined
          ? proto("Index", [], [expr(left.expression, d + 1), expr(left.argumentExpression, d + 1)])
          : expr(left, d + 1));
    if (
      isEnvValue(target) ||
      (Member.is(target) && isEnvValue(Member.object(target))) ||
      (Index.is(target) && isEnvValue(Index.object(target)))
    ) {
      return failEnvAccess("assignment", Member.is(target) ? Member.name(target) : null, left);
    }
    if (
      (Member.is(target) && Member.object(target).kind === "Super") ||
      (Index.is(target) && Index.object(target).kind === "Super")
    )
      return failClassForm("super-write", left, classMemberName);
    if (
      !["Ident", "Member", "PrivateMember", "Index"].includes(target.kind) &&
      !(PropRead.is(target) && PropRead.pathSegmentCount(target) >= 1)
    ) {
      return fail(`invalid assignment target ${target.kind}`);
    }
    return componentPropTarget !== undefined ||
      ts.isPropertyAccessExpression(left) ||
      ts.isElementAccessExpression(left)
      ? debugOrigin(target, left)
      : target;
  };

  /**
   * One leaf of a destructuring assignment: a nested pattern, or a reference the plain assignment
   * target admits. A component prop path is not writable through a pattern.
   */
  const assignPatternTarget = (node: ts.Expression, d: number): ProtoNode => {
    if (d > MAX_NF_DEPTH) return failDepth();
    if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) {
      return assignPattern(node, d + 1);
    }
    const target = assignmentTarget(node, d);
    if (PropRead.is(target))
      return fail("a destructuring assignment cannot write a component prop");
    if (target.kind === "PrivateMember")
      return unsupported(
        node,
        "a destructuring assignment cannot write a #private member; assign it",
      );
    return target;
  };

  /** `[a, o.b = 1, ...rest]` or `{ k: a, b = 1, ...rest }` as the target of a plain `=`. */
  const assignPattern = (
    node: ts.ArrayLiteralExpression | ts.ObjectLiteralExpression,
    d: number,
  ): ProtoNode => {
    if (d > MAX_NF_DEPTH) return failDepth();
    const isDefault = (value: ts.Expression): value is ts.BinaryExpression =>
      ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken;
    if (ts.isArrayLiteralExpression(node)) {
      const elements = node.elements.map((element, index) => {
        if (ts.isOmittedExpression(element)) return proto("Missing");
        if (ts.isSpreadElement(element)) {
          if (index !== node.elements.length - 1) {
            return fail("rest element must be last in an array pattern");
          }
          const target = assignPatternTarget(element.expression, d + 1);
          return debugOrigin(proto("AssignRest", [], [target]), element);
        }
        if (isDefault(element)) {
          const target = assignPatternTarget(element.left, d + 1);
          const fallback = expr(element.right, d + 1);
          return debugOrigin(proto("AssignDefault", [], [target, fallback]), element);
        }
        return assignPatternTarget(element, d + 1);
      });
      return debugOrigin(proto("AssignArrayPattern", [], elements), node);
    }
    const properties = node.properties.map((property, index) => {
      if (ts.isSpreadAssignment(property)) {
        if (index !== node.properties.length - 1) {
          return fail("rest element must be last in an object pattern");
        }
        if (
          ts.isArrayLiteralExpression(property.expression) ||
          ts.isObjectLiteralExpression(property.expression)
        ) {
          return fail("an object rest element must write a reference, not a pattern");
        }
        const target = assignPatternTarget(property.expression, d + 1);
        return debugOrigin(proto("AssignRest", [], [target]), property);
      }
      if (ts.isShorthandPropertyAssignment(property)) {
        // `{ a }` and `{ a = 1 }`: the key and the written name are one token.
        const target = assignPatternTarget(property.name, d + 1);
        const fallback =
          property.objectAssignmentInitializer === undefined
            ? proto("Missing")
            : expr(property.objectAssignmentInitializer, d + 1);
        return debugOrigin(
          proto("AssignPatternProp", [property.name.text], [withoutNameSpans(target), fallback]),
          property,
        );
      }
      if (ts.isPropertyAssignment(property)) {
        const key = bindingPropertyKey(property.name);
        const value = property.initializer;
        const target = assignPatternTarget(isDefault(value) ? value.left : value, d + 1);
        const fallback = isDefault(value) ? expr(value.right, d + 1) : proto("Missing");
        return debugOrigin(
          proto(
            "AssignPatternProp",
            [key],
            [target, fallback],
            undefined,
            nameTokens([[0, property.name]]),
          ),
          property,
        );
      }
      return fail("an object assignment pattern holds properties and a rest element only");
    });
    return debugOrigin(proto("AssignObjectPattern", [], properties), node);
  };

  const expr = (node: ts.Expression, d: number): ProtoNode =>
    ts.isParenthesizedExpression(node)
      ? expr(node.expression, d + 1)
      : debugOrigin(lowerExpr(node, d), node);

  const lowerExpr = (node: ts.Expression, d: number): ProtoNode => {
    if (d > MAX_NF_DEPTH) return failDepth();
    if (componentValueDepth > 0) {
      const propRead = tryContextualPropRead(node);
      if (propRead !== undefined) return propRead;
    }
    const optionalChain = lowerOptionalChain(node, d);
    if (optionalChain !== undefined) return optionalChain;
    if (ts.isParenthesizedExpression(node)) return expr(node.expression, d + 1); // formatting
    if (ts.isAsExpression(node)) {
      return proto(
        "AsExpr",
        [],
        [expr(node.expression, d + 1), lowerTypeAnn(typeLowering, node.type, 0, true)],
      );
    }
    if (ts.isNonNullExpression(node)) {
      return proto("NonNull", [], [expr(node.expression, d + 1)]);
    }
    // JSX is a component value wherever it is written: module-scope JSX lowers as JSX in a
    // client callable does. Placement refuses it in server code (`enforceElementPlacement`).
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      return componentValueDepth > 0
        ? jsxElement(node, d)
        : withComponentValues(() => jsxElement(node, d));
    }
    if (ts.isJsxFragment(node)) {
      return componentValueDepth > 0
        ? jsxFragment(node, d)
        : withComponentValues(() => jsxFragment(node, d));
    }
    if (ts.isIdentifier(node)) return identUse(node);
    if (ts.isNumericLiteral(node)) return proto("NumLit", [numAtom(node)]);
    if (ts.isStringLiteral(node)) return proto("StrLit", [node.text]);
    if (ts.isNoSubstitutionTemplateLiteral(node)) return proto("StrLit", [node.text]); // quote choice
    if (ts.isRegularExpressionLiteral(node)) {
      // `text` is the authored `/pattern/flags`; the last `/` ends the pattern.
      const close = node.text.lastIndexOf("/");
      return proto("RegexLit", [node.text.slice(1, close), node.text.slice(close + 1)]);
    }
    if (node.kind === ts.SyntaxKind.ThisKeyword) return proto("This");
    if (node.kind === ts.SyntaxKind.SuperKeyword) return lowerSuper(node);
    // `#x in o`.
    if (ts.isPrivateIdentifier(node as ts.Node)) return refusePrivateName(node);
    if (isImportMetaEnv(node)) return proto("ImportMetaEnv");
    if (isImportMeta(node)) {
      return unsupported(
        node,
        "import.meta is admitted only as import.meta.env, the public environment object",
      );
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword) return proto("BoolLit", ["true"]);
    if (node.kind === ts.SyntaxKind.FalseKeyword) return proto("BoolLit", ["false"]);
    if (node.kind === ts.SyntaxKind.NullKeyword) return proto("NullLit");
    if (ts.isTemplateExpression(node)) {
      const atoms = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)];
      const children = node.templateSpans.map((s) => expr(s.expression, d + 1));
      return proto("TemplateLit", atoms, children);
    }
    if (ts.isTaggedTemplateExpression(node)) {
      if (!admittedTaggedTemplates.has(node)) return unsupported(node);
      const segmentText = (segment: ts.TemplateLiteralLikeNode): string => {
        const raw = segment.rawText ?? segment.text;
        // A tag observes both cooked strings and `strings.raw`. The current NF
        // stores one string vector, so escaped or otherwise non-identical raw
        // segments cannot be represented without changing JavaScript meaning.
        if (raw.includes("\\") || raw !== segment.text) return unsupported(node);
        return segment.text;
      };
      const template = debugOrigin(
        ts.isNoSubstitutionTemplateLiteral(node.template)
          ? proto("TemplateLit", [segmentText(node.template)])
          : proto(
              "TemplateLit",
              [
                segmentText(node.template.head),
                ...node.template.templateSpans.map((span) => segmentText(span.literal)),
              ],
              node.template.templateSpans.map((span) => expr(span.expression, d + 1)),
            ),
        node.template,
      );
      return proto(
        "TaggedTemplate",
        [],
        [expr(node.tag, d + 1), typeArgList(node.typeArguments), template],
      );
    }
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      return proto(
        "Update",
        [
          node.operator === ts.SyntaxKind.PlusPlusToken ? "++" : "--",
          ts.isPrefixUnaryExpression(node) ? "prefix" : "postfix",
        ],
        [assignmentTarget(node.operand, d)],
      );
    }
    if (ts.isPrefixUnaryExpression(node)) {
      const op =
        node.operator === ts.SyntaxKind.MinusToken
          ? "-"
          : node.operator === ts.SyntaxKind.PlusToken
            ? "+"
            : node.operator === ts.SyntaxKind.ExclamationToken
              ? "!"
              : node.operator === ts.SyntaxKind.TildeToken
                ? "~"
                : null;
      if (!op) return unsupported(node);
      return proto("Unary", [op], [expr(node.operand, d + 1)]);
    }
    if (ts.isAwaitExpression(node)) {
      refuseMisplacedSuspension(node, "await");
      return proto("Await", [], [expr(node.expression, d + 1)]);
    }
    if (ts.isTypeOfExpression(node))
      return proto("Unary", ["typeof"], [expr(node.expression, d + 1)]);
    if (ts.isVoidExpression(node)) return proto("Unary", ["void"], [expr(node.expression, d + 1)]);
    if (ts.isBinaryExpression(node)) {
      const opText = ts.tokenToString(node.operatorToken.kind);
      if (!opText) return unsupported(node.operatorToken);
      if (
        ASSIGN_OPS.has(opText) &&
        (ts.isArrayLiteralExpression(node.left) || ts.isObjectLiteralExpression(node.left))
      ) {
        if (opText !== "=") return fail(`a destructuring assignment takes \`=\`, not ${opText}`);
        return proto(
          "Assign",
          [opText],
          [assignPattern(node.left, d + 1), expr(node.right, d + 1)],
        );
      }
      if (ASSIGN_OPS.has(opText)) {
        const target = assignmentTarget(node.left, d);
        return proto("Assign", [opText], [target, expr(node.right, d + 1)]);
      }
      if (LOGICAL_OPS.has(opText))
        return proto("Logical", [opText], [expr(node.left, d + 1), expr(node.right, d + 1)]);
      if (BINARY_OPS.has(opText))
        return proto("Binary", [opText], [expr(node.left, d + 1), expr(node.right, d + 1)]);
      return unsupported(node.operatorToken);
    }
    if (ts.isConditionalExpression(node)) {
      return proto(
        "Cond",
        [],
        [expr(node.condition, d + 1), expr(node.whenTrue, d + 1), expr(node.whenFalse, d + 1)],
      );
    }
    if (ts.isCallExpression(node)) {
      if (node.questionDotToken) return unsupported(node);
      if (collectionHead(node.expression)) {
        if (!collectionDeclarationSites.has(node)) {
          throw new NormalizeError(
            "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
            "collection() requires a top-level declaration statement or const binding",
            {
              id: "restructure-for-statement-lane",
              params: { reason: "entity-field-not-representable" },
            },
          );
        }
        if (node.typeArguments?.length || node.arguments.some(ts.isSpreadElement)) {
          return fail("collection declaration takes ordinary literal arguments");
        }
        if (node.arguments.length !== 2 && node.arguments.length !== 3) {
          throw new NormalizeError(
            "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
            "collection declaration: collection(name, descriptors, options?) takes two or three arguments",
            {
              id: "restructure-for-statement-lane",
              params: { reason: "entity-field-not-representable" },
            },
          );
        }
        const operands = node.arguments.map((argument) => expr(argument, d + 1));
        // A collection declaration keeps the call's authored-use role (`isSourceUseCallTarget`).
        return debugOrigin(
          proto(
            "CollectionDecl",
            [],
            operands.length === 2 ? [...operands, proto("Missing")] : operands,
          ),
          node,
        );
      }
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (node.typeArguments?.length) return unsupported(node);
        if (node.arguments.length !== 1 || node.arguments.some(ts.isSpreadElement)) {
          return fail("dynamic import takes exactly one non-spread specifier expression");
        }
        return proto("DynamicImport", [], [expr(node.arguments[0]!, d + 1)]);
      }
      return lowerCallWithInlineServerArg(node, d);
    }
    if (ts.isNewExpression(node)) {
      for (const a of node.arguments ?? []) if (ts.isSpreadElement(a)) return unsupported(a);
      return proto(
        "New",
        [],
        [
          expr(node.expression, d + 1),
          typeArgList(node.typeArguments),
          ...(node.arguments ?? []).map((a) => expr(a, d + 1)),
        ],
      );
    }
    if (ts.isPropertyAccessExpression(node)) {
      if (ts.isPrivateIdentifier(node.name)) {
        if (node.questionDotToken !== undefined) return unsupported(node);
        if (classPrivateNames?.has(node.name.text.slice(1)) !== true)
          return unsupported(node.name, `${node.name.text} is not declared by the enclosing class`);
        return proto(
          "PrivateMember",
          [node.name.text.slice(1)],
          [expr(node.expression, d + 1)],
          undefined,
          [{ atom: 0, start: node.name.getStart(sf) + 1, end: node.name.end }],
        );
      }
      if (node.questionDotToken || !ts.isIdentifier(node.name)) return unsupported(node);
      const object = expr(node.expression, d + 1);
      if (isEnvValue(object)) admitEnvMemberName(node.name.text, node);
      return proto("Member", [node.name.text], [object], undefined, nameTokens([[0, node.name]]));
    }
    if (ts.isElementAccessExpression(node)) {
      if (node.questionDotToken) return unsupported(node);
      const object = expr(node.expression, d + 1);
      const key = expr(node.argumentExpression, d + 1);
      if (isEnvValue(object)) admitEnvIndexKey(key, node);
      return proto("Index", [], [object, key]);
    }
    if (ts.isArrowFunction(node)) {
      if (
        inlineFunctionHasUseServer(node) ||
        (ts.isBlock(node.body) && node.body.statements.some(isTemplateUseServerStatement))
      ) {
        return lowerInlineServerFunction(node, d);
      }
      if (node.modifiers?.some((modifier) => modifier.kind !== ts.SyntaxKind.AsyncKeyword)) {
        return unsupported(node);
      }
      const async = hasAsyncModifier(node);
      return withComponentValues(() =>
        withComponentPropShadows(parameterBindingNames(node.parameters), () => {
          const parameters = params(node.parameters, "arrow-parameter");
          const body = ts.isBlock(node.body) ? toBlock(node.body, d + 1) : expr(node.body, d + 1);
          return proto("Arrow", async ? [ASYNC_ATOM] : [], [
            parameters,
            typeSlot(node.type),
            body,
            ...arrowTypeParamsTail(node),
          ]);
        }),
      );
    }
    if (ts.isFunctionExpression(node)) {
      if (
        inlineFunctionHasUseServer(node) ||
        node.body.statements.some(isTemplateUseServerStatement)
      ) {
        return lowerInlineServerFunction(node, d);
      }
      if (node.modifiers?.some((modifier) => modifier.kind !== ts.SyntaxKind.AsyncKeyword)) {
        return unsupported(node);
      }
      const atoms: string[] = [functionFlavorOf(node)];
      if (node.name !== undefined) atoms.push(bindingName(node.name, "block-function"));
      return withComponentValues(() =>
        withComponentPropShadows(
          [
            ...(node.name === undefined ? [] : [node.name.text]),
            ...parameterBindingNames(node.parameters),
          ],
          () =>
            proto("FunctionExpr", atoms, [
              params(node.parameters, "function-parameter"),
              typeSlot(node.type),
              toBlock(node.body, d + 1),
              ...typeParamsTail(node.typeParameters),
            ]),
        ),
      );
    }
    if (ts.isObjectLiteralExpression(node)) {
      // Every member has a source-map row of its own: its text is a splice unit.
      const props = node.properties.map((p): ProtoNode => {
        if (ts.isMethodDeclaration(p)) {
          if (
            p.body === undefined ||
            p.questionToken !== undefined ||
            p.modifiers?.some((modifier) => modifier.kind !== ts.SyntaxKind.AsyncKeyword)
          ) {
            return unsupported(p);
          }
          if (
            p.body.statements.some(
              (statement) =>
                isUseServerStatement(statement) || isTemplateUseServerStatement(statement),
            )
          ) {
            return failServerOperation(
              'a "use server" body requires a function declaration, arrow or anonymous function',
              { callSite: "<object-method>" },
            );
          }
          // Method names are property keys, never lexical self-bindings.
          const key = ts.isComputedPropertyName(p.name)
            ? expr(p.name.expression, d + 1)
            : propKey(p.name);
          const callable = debugOrigin(
            withComponentValues(() =>
              withComponentPropShadows(parameterBindingNames(p.parameters), () =>
                proto(
                  "FunctionExpr",
                  [functionFlavorOf(p)],
                  [
                    params(p.parameters, "function-parameter"),
                    typeSlot(p.type),
                    toBlock(p.body!, d + 2),
                    ...typeParamsTail(p.typeParameters),
                  ],
                ),
              ),
            ),
            p,
          );
          return debugOrigin(
            typeof key === "string"
              ? proto("MethodProp", [key], [callable])
              : proto("ComputedMethodProp", [], [key, callable]),
            p,
          );
        }
        if (ts.isPropertyAssignment(p)) {
          if (ts.isComputedPropertyName(p.name)) {
            return debugOrigin(
              proto(
                "ComputedProp",
                [],
                [expr(p.name.expression, d + 1), expr(p.initializer, d + 1)],
              ),
              p,
            );
          }
          return debugOrigin(proto("Prop", [propKey(p.name)], [expr(p.initializer, d + 1)]), p);
        }
        if (ts.isShorthandPropertyAssignment(p)) {
          if (p.objectAssignmentInitializer) return unsupported(p);
          return debugOrigin(proto("Prop", [p.name.text], [expr(p.name, d + 1)]), p); // shorthand normalizes out
        }
        if (ts.isSpreadAssignment(p)) {
          return debugOrigin(proto("Spread", [], [expr(p.expression, d + 1)]), p);
        }
        return unsupported(p);
      });
      return proto("ObjectLit", [], props);
    }
    if (ts.isArrayLiteralExpression(node)) {
      const elements = node.elements.map((e) => {
        // An array hole (`[1, , 2]`) is not spread and stays out of slice.
        if (ts.isOmittedExpression(e)) return unsupported(e);
        if (ts.isSpreadElement(e))
          return debugOrigin(proto("Spread", [], [expr(e.expression, d + 1)]), e);
        return expr(e, d + 1);
      });
      return proto("ArrayLit", [], elements);
    }
    if (ts.isYieldExpression(node)) {
      refuseMisplacedSuspension(node, "yield");
      if (node.asteriskToken) {
        // The parser guarantees the operand; `yield*` alone is a SyntaxError.
        if (!node.expression) return unsupported(node);
        return proto("Yield", [YIELD_DELEGATE_ATOM], [expr(node.expression, d + 1)]);
      }
      return proto(
        "Yield",
        [],
        [node.expression ? expr(node.expression, d + 1) : proto("Missing")],
      );
    }
    if (ts.isClassExpression(node)) return failClassForm("class-expression", node, classMemberName);
    return unsupported(node);
  };

  // Validate before erasing explicit descriptor defaults so an invalid option
  // cannot turn into an admitted descriptor.
  // Template declarations retain holes until preparation/filling. Their collection descriptors
  // are checked once the holes and optional members have become an ordinary literal declaration.
  // Admission separately refuses every unfilled marker (KST_UNFILLED_TEMPLATE_HOLE).
  const admitCollectionStatements = (statements: readonly ProtoNode[]): ReadonlySet<ProtoNode> => {
    const templateHoleNames = new Set(
      imports
        .filter((binding) => binding.specifier === "karst/templates" && binding.imported === "hole")
        .map((binding) => binding.local),
    );
    // Runtime-analysis walk: a hole is a value call, never below a type edge.
    const containsTemplateHole = (node: ProtoNode): boolean => {
      // Split kind: a CollectionDecl is no hole call; its operands are searched as children.
      const callee = Call.is(node) ? Call.callee(node) : undefined;
      return (
        (callee !== undefined && Ident.is(callee) && templateHoleNames.has(Ident.name(callee))) ||
        someRuntimeChild(node, containsTemplateHole)
      );
    };
    const templateCollections = new Set(
      statements.filter((statement) => {
        const call = collectionDeclarationCall(statement);
        return call !== undefined && containsTemplateHole(call);
      }),
    );
    for (const statement of statements) {
      if (!templateCollections.has(statement)) collectionStatementFromNode(statement);
      if (
        collectionDeclarationCall(statement) !== undefined &&
        VarDecl.is(statement) &&
        VarDecl.declKind(statement) !== "const"
      ) {
        throw new NormalizeError(
          "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
          "collection declarations require const",
          {
            id: "restructure-for-statement-lane",
            params: { reason: "entity-field-not-representable" },
          },
        );
      }
      // Lowering already refused every collection() call outside declaration position.
    }
    return templateCollections;
  };

  const operand = options.operandContext;
  if (operand !== undefined) {
    const enclosingBody = ts.factory.createBlock(
      operand.roots.map((root) =>
        ts.isExpression(root) ? ts.factory.createExpressionStatement(root) : root,
      ),
    );
    if (operand.callable.serverModule) admitServerModuleTaggedTemplates(enclosingBody);
    componentValueDepth = operand.componentValues ? 1 : 0;
    nativeComponentDepth = operand.component ? 1 : 0;
    componentPropScope =
      operand.componentParams === undefined ? undefined : buildPropScope(operand.componentParams);
    componentParamLocalSet = new Set(
      operand.componentParams === undefined ? [] : componentParamLocals(operand.componentParams),
    );
    for (const name of operand.shadowedLocals) {
      componentPropShadowCounts.set(name, 1);
      templateBinderShadowCounts.set(name, 1);
    }
    templateBinderStack.push(...operand.templateBinders.map((names) => [...names]));
    // Direct component declarations lower as component-body statements, as in source normalization.
    if (operand.directComponentStatement) {
      const block = ts.factory.createBlock(operand.roots as readonly ts.Statement[]);
      (block as ts.Node & { parent: ts.Node }).parent = sf;
      componentRootBlock = block;
      for (const statement of operand.roots)
        (statement as ts.Node & { parent: ts.Node }).parent = block;
    }
    // An expression operand that is itself a collection() call replaces a slot this lowering
    // cannot see (a module-level initializer when the operation is well placed); nested calls refuse.
    if (operand.form === "expression") {
      for (const root of operand.roots)
        collectionDeclarationSites.add(unwrapParens(root as ts.Expression));
    }
    // A statement of a server module lowers under its directive, as in `stmts`.
    moduleHasServerDirective = operand.serverModuleStatement;
    const children = operand.roots.map((root) =>
      operand.form !== "statement"
        ? expr(root as ts.Expression, 1)
        : operand.serverModuleStatement &&
            ts.isFunctionDeclaration(root) &&
            !functionHasUseServer(root) &&
            functionIsNamedExport(root)
          ? liftInstanceMarkerV1(
              sf,
              root,
              lowerServerFunction(root, 0, "module"),
              operand.moduleStatement,
              options.catalogRecords,
            )
          : stmt(
              root as ts.Statement,
              operand.moduleStatement ? 0 : 1,
              ts.isVariableStatement(root) ? root.declarationList.declarations[0] : undefined,
            ),
    );
    for (const child of children) refuseStrictDirectiveAfterNonSimpleParameters(child);
    assertInstanceMarkersLiftedV1(sf);
    liftAssemblyRecordV1(sf, false, options.catalogRecords);
    if (operand.moduleStatement) admitCollectionStatements(children);
    return { proto: proto("Module", [], children), imports };
  }

  /**
   * `/// <reference path|lib>` directives are Module atoms: a path joined
   * against the module (KST_UNRESOLVED_IMPORT when it escapes or joins to no canonical path), a lib by its
   * lowercase name; sorted, unique.
   */
  const moduleReferenceAtoms = (): string[] => {
    const references = new Set<string>();
    for (const reference of sf.referencedFiles) {
      const specifier = reference.fileName.startsWith(".")
        ? reference.fileName
        : `./${reference.fileName}`;
      const resolved = importTargets(specifier);
      if (isImportTargetRefusal(resolved)) {
        throw new NormalizeError(
          "KST_UNRESOLVED_IMPORT",
          `reference path ${JSON.stringify(reference.fileName)} ${
            resolved.refusal === "escape"
              ? "escapes the project root"
              : "names no canonical project path"
          }`,
          {
            id: "fix-import",
            params: {
              name: reference.fileName,
              candidates: [],
              ...candidateSpanParams(sf, reference.pos, reference.end),
            },
          },
        );
      }
      references.add(`path\0${resolved.target}`);
    }
    for (const reference of sf.libReferenceDirectives)
      references.add(`lib\0${reference.fileName.toLowerCase()}`);
    return [...references].sort().flatMap((key) => key.split("\0"));
  };
  const loweredModuleStatements = moduleStmts(sf.statements);
  assertInstanceMarkersLiftedV1(sf);
  // The module's assembly record is its last statement, wherever its comment stands.
  const assemblyRecord = liftAssemblyRecordV1(sf, true, options.catalogRecords);
  // The module `"use server"` directive is an atom of the module, keeping its placement.
  let module = proto(
    "Module",
    [
      ...(moduleHasServerDirective ? [SERVER_MODULE_DIRECTIVE_ATOM] : []),
      ...moduleReferenceAtoms(),
    ],
    assemblyRecord === undefined
      ? loweredModuleStatements
      : [...loweredModuleStatements, assemblyRecord],
  );
  refuseStrictDirectiveAfterNonSimpleParameters(module);
  const enumShadow = enumGlobalShadowV1(module as never);
  if (enumShadow !== undefined) {
    return unsupported(
      sf.statements.find((s) => ts.isEnumDeclaration(s) && s.name.text === enumShadow.enumName) ??
        sf,
      enumGlobalShadowMessageV1(enumShadow),
    );
  }
  const settledLocals = importLocalsToSettle(module, boundNames);
  // Collection canonicalization below erases only literal descriptor options: these reads hold.
  const settledReads = enforceElementPlacement(module, settledLocals ?? undefined);
  if (options.deferImportSensitiveValidation !== true) {
    enforcePlatformReadSlotKinds(module, imports);
  }
  const templateCollections = admitCollectionStatements(moduleStatements(module));
  module = {
    ...module,
    children: moduleStatements(module).map((statement) =>
      templateCollections.has(statement) ? statement : canonicalizeCollectionDeclaration(statement),
    ),
  };
  if (settledLocals !== undefined)
    module = settleImportModes(module, imports, typeSpelledImports, settledReads);
  const unresolvedElementAttrRefs = enforceElementIdsAndReferences(module, {
    deferUnresolved: options.deferUnresolvedElementAttrRefs === true,
    importLocals: new Set(imports.map((binding) => binding.local)),
  });
  const attachInlineServerSourceRecords = (root: ProtoNode): void => {
    const records: InlineServerFunctionSourceRecord[] = [];
    const visit = (node: ProtoNode, nodePath: readonly number[], ownerName: string): void => {
      const nextOwner = declarationLocalNames(node)[0] ?? ownerName;
      if (InlineServerFunction.is(node)) {
        const span = inlineServerFunctionSpans.get(node);
        if (span !== undefined) {
          records.push({
            startOffset: span.start,
            endOffset: span.end,
            ownerName: nextOwner,
            nodePath: Object.freeze([...nodePath]),
          });
        }
      }
      // Runtime-analysis walk: inline server functions never sit below a type edge.
      forEachRuntimeChild(node, (child, index) => visit(child, [...nodePath, index], nextOwner));
    };
    moduleStatements(root).forEach((statement, statementIndex) =>
      visit(statement, [statementIndex], declarationLocalNames(statement)[0] ?? statement.kind),
    );
    if (records.length > 0) {
      protoInlineServerFunctionRecords.set(root, Object.freeze(records));
    }
  };
  protoModuleImports.set(module, Object.freeze(imports.slice()));
  if (options.deferUnresolvedElementAttrRefs === true) {
    attachInlineServerSourceRecords(module);
    return {
      proto: module,
      imports: Object.freeze(imports.slice()),
      unresolvedElementAttrRefs: Object.freeze(unresolvedElementAttrRefs.slice()),
      unresolvedImportTypes: Object.freeze(unresolvedImportTypes.slice()),
    };
  }
  // A single-source normalization has no declaration universe for relative
  // imports. Keep them out of the synthetic one-file index; exact external
  // import provenance is supplied independently to the admission predicates.
  const declIndex = buildCaptureDeclIndex([{ path: "app/main.tsx", module }]);
  enforceServerOperationAdmission([{ path: "app/main.tsx", module, imports }], declIndex);
  const admittedDeclIndex = buildCaptureDeclIndex([{ path: "app/main.tsx", module }]);
  protoModuleImports.set(module, Object.freeze(imports.slice()));
  enforceCapturePlanAdmission(
    module,
    "app/main.tsx",
    admittedDeclIndex,
    undefined,
    resolvedImportLocalPredicate(imports),
    solidPrimitiveImportFacts(imports),
  );
  attachInlineServerSourceRecords(module);
  return {
    proto: module,
    imports: Object.freeze(imports.slice()),
  };
}

/**
 * The locals whose import mode settling decides: those of each named or default binding of a
 * non-exported `ImportDecl` that is no `import type`. Undefined when the module has none; null when
 * lowering binds one of them again (`boundNames`, every binder lowering names), so a binder may
 * shadow it and only the scope-aware `moduleValueReadsV1` tells its reads.
 */
function importLocalsToSettle(
  module: ProtoNode,
  boundNames: ReadonlyMap<string, number>,
): ReadonlySet<string> | null | undefined {
  let locals: Set<string> | undefined;
  for (const statement of moduleStatements(module)) {
    if (!ImportDecl.is(statement) || statement.exported === true) continue;
    if (ImportDecl.typeOnly(statement)) continue;
    for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1)
      (locals ??= new Set()).add(ImportDecl.bindingLocal(statement, at));
  }
  if (locals === undefined) return undefined;
  for (const local of locals) if (boundNames.get(local) !== 1) return null;
  return locals;
}

const NO_DECLARED_NAMES: ReadonlySet<string> = new Set();

/**
 * Each named or default binding of an import statement that is no `import type` takes the mode
 * its use gives it (`settledImportModeV1`): lowering records every such binding as a value, and one
 * the module never reads as a value becomes `type` and leaves the lowering-local value `imports`.
 * Its spelling does not decide whether an emit binds it, so an authored `{ type X }` the module
 * reads is a value binding (the checker refuses that text, TS1361), and an unread default prints
 * `import { type default as X }`. A re-export binds no local and keeps its mode.
 *
 * `localReads` are the reads of those locals that placement gathered when no other declaration
 * binds one (`importLocalsToSettle`); without them, `moduleValueReadsV1` reads the module.
 */
function settleImportModes(
  module: ProtoNode,
  imports: ImportBinding[],
  typeSpelled: ReadonlySet<string>,
  localReads: ReadonlySet<string> | undefined,
): ProtoNode {
  const statements = moduleStatements(module);
  const reads = localReads ?? moduleValueReadsV1(module);
  // With `localReads`, no module value declaration binds a settled local.
  const declared = localReads === undefined ? moduleValueDeclarationsV1(module) : NO_DECLARED_NAMES;
  const erased = new Set<string>();
  let changed = false;
  const children = statements.map((statement) => {
    if (!ImportDecl.is(statement) || statement.exported === true) return statement;
    if (ImportDecl.typeOnly(statement)) return statement;
    let atoms: string[] | undefined;
    for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
      const local = ImportDecl.bindingLocal(statement, at);
      // Lowering records a `{ type X }` binding as a value; its spelling is `type`.
      const spelled = typeSpelled.has(local) ? "type" : "value";
      if (settledImportModeV1(spelled, local, reads, declared) === "value") continue;
      atoms = ImportDecl.withBindingMode(statement, at, "type", atoms);
      erased.add(local);
    }
    if (atoms === undefined) return statement;
    changed = true;
    return { ...statement, atoms };
  });
  if (!changed) return module;
  for (let at = imports.length - 1; at >= 0; at -= 1) {
    if (erased.has(imports[at]!.local)) imports.splice(at, 1);
  }
  return { ...module, children };
}

/**
 * Legacy single-file entry: returns only the proto tree. Behavior for sources
 * without imports/export keywords is byte-identical to pre-Task-2. Sources that
 * use named export/import go through the same path as `parseModuleToProto`.
 */
export function parseToProto(source: string, options: NormalizeSourceOptions): ProtoNode {
  return parseModuleToProto(source, options).proto;
}

/**
 * Expression kinds admitted as element children. Arrow is handled
 * separately as the platform template child.
 *
 * Pure Ident/literal children are legal UNLIFTED content (not `__m_` lifts) —
 * placement admits them; `memoLiftName` refuses those roots. Lifted
 * reactive expression children admit in both component bodies and top-level
 * element trees (one grammar).
 */
/** An interface `extends` expression as the type name it denotes (`A`, `ns.A`). */
function heritageEntityName(expression: ts.Expression): ts.EntityName | undefined {
  if (ts.isIdentifier(expression)) return expression;
  if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.name)) {
    const left = heritageEntityName(expression.expression);
    return left === undefined ? undefined : ts.factory.createQualifiedName(left, expression.name);
  }
  return undefined;
}

/**
 * JSX is a component value anywhere in client code: a top-level client statement (module-scope
 * JSX), a component body or a client callable. Server code (a server function, a server-tier
 * function or a server-module export) cannot hold an element or fragment (KST_JSX_IN_SERVER_CODE).
 *
 * With `importLocals`, the same walk returns the ones the module reads as values
 * (`moduleValueReadsV1`), so settling import modes walks no tree. The caller passes only locals no
 * other declaration binds (`importLocalsToSettle`): no scope shadows one, so each use the
 * free-reference walk visits reads it. Those uses are an `Ident` and a component tag or member tag
 * head outside an element's `ref` and a `ComputedPatternProp`, which that walk does not enter. A
 * `use:` directive, a router declaration's wrapper handle, with a `CollectionDecl` the
 * `collection` binding of `karst/db`, and with a `get`-marked `FuncDecl` the `GET` binding of
 * `@solidjs/web/server-functions` read wherever they stand outside the import statements.
 */
function enforceElementPlacement(
  module: ProtoNode,
  importLocals: ReadonlySet<string> | undefined,
): ReadonlySet<string> | undefined {
  const isServerBoundary = (node: ProtoNode): boolean =>
    InlineServerCallableDecl.is(node) ||
    InlineServerFunction.is(node) ||
    (node.kind === "FuncDecl" && isServerTierFunction(node));
  const reads = importLocals === undefined ? undefined : new Set<string>();
  const read = (name: string): void => {
    if (importLocals!.has(name)) reads!.add(name);
  };
  let collection = false;
  // What a node's reads count: nothing (an import statement or no `importLocals`), its directives
  // and atoms (below a `ref` or a `ComputedPatternProp`), or its uses as well.
  const NONE = 0;
  const NAMED = 1;
  const ALL = 2;
  const walk = (node: ProtoNode, client: boolean, counted: number): void => {
    // A leaf: no element, no child.
    if (Ident.is(node)) {
      if (counted === ALL && importLocals!.has(Ident.name(node))) reads!.add(Ident.name(node));
      return;
    }
    if (!client && (node.kind === "Element" || node.kind === "Fragment")) {
      failElement(
        "KST_JSX_IN_SERVER_CODE",
        "JSX is outside client code; server code cannot hold an element",
      );
    }
    let childCounted = counted;
    let refSlot = -1;
    if (counted !== NONE) {
      if (Element.is(node)) {
        if (counted === ALL) {
          const tag = Element.tag(node);
          const dot = tag.indexOf(".");
          if (dot > 0) read(tag.slice(0, dot));
          else if (importLocals!.has(tag) && !isIntrinsicJsxTagV1(tag)) reads!.add(tag);
          refSlot = Element.slots.ref;
        }
      } else if (Attr.is(node)) {
        // `use:tip` reads `tip` as a value (Solid compiles it to a call of `tip`).
        const directive = jsxDirectiveNameV1(Attr.name(node));
        if (directive !== undefined) read(directive);
      } else if (node.kind === "CollectionDecl") {
        collection = true;
      } else if (node.kind === "ComputedPatternProp") {
        childCounted = NAMED;
      } else if (RouterActionDeclaration.is(node) || RouterQueryDeclaration.is(node)) {
        const handle = routerWrapperHandleV1(node);
        if (handle !== undefined) read(handle);
      }
    }
    const childClient = client && !isServerBoundary(node);
    // Runtime-analysis walk: elements never sit below a type edge.
    const count = childCount(node);
    for (let i = 0; i < count; i += 1) {
      if (!isRuntimeChild(node, i)) continue;
      walk(childAt(node, i), childClient, i === refSlot ? NAMED : childCounted);
    }
  };
  const statements = moduleStatements(module);
  for (const statement of statements) {
    const counted =
      reads === undefined ||
      ImportDecl.is(statement) ||
      NamespaceImportDecl.is(statement) ||
      SideEffectImport.is(statement)
        ? NONE
        : ALL;
    walk(statement, ambientAuthorityPolicyForTop(statement) === "compiled-client-open", counted);
  }
  if (collection) for (const local of karstDbCollectionLocalsV1(statements)) read(local);
  if (
    reads !== undefined &&
    statements.some((statement) => FuncDecl.is(statement) && FuncDecl.get(statement) !== undefined)
  )
    for (const local of serverFunctionsGetLocalsV1(statements)) read(local);
  return reads;
}

/**
 * Platform slot reads in client JSX. Show.when values keep ordinary
 * truthy/falsy expression semantics, while known signal/memo getters named
 * without invocation refuse. Component locals overlay module scope; imports
 * defer to cross-file derive.
 */
function enforcePlatformReadSlotKinds(module: ProtoNode, imports: readonly ImportBinding[]): void {
  const resolution = protoResolution([{ path: "app/main.tsx", module, imports }]);
  const nativeSolidReadables = (declarations: readonly ProtoNode[]): ReadonlySet<string> =>
    nativeReadableNamesIn(declarations, "app/main.tsx", resolution);

  // One authority with free-refs / project export map — do not re-list kinds.
  const moduleKinds = new Map<string, string>();
  const statements = moduleStatements(module);
  for (const stmt of statements) {
    if (VarDecl.is(stmt)) {
      for (const name of bindingNames(VarDecl.target(stmt))) moduleKinds.set(name, "VarDecl");
    } else {
      const name = atom0DeclName(stmt);
      if (name !== undefined) moduleKinds.set(name, stmt.kind);
    }
  }
  const moduleGenericReadables = nativeSolidReadables(statements);

  const checkElement = (
    el: ProtoNode,
    kindOf: (name: string) => string | undefined,
    genericReadables: ReadonlySet<string>,
    /** In-scope readable names for the unresolved-general-sugar steer. */
    readableCandidates: () => string[],
    lexicalBindings: ReadonlySet<string> = new Set(),
  ): void => {
    const scopedKindOf = (name: string): string | undefined =>
      lexicalBindings.has(name) ? undefined : kindOf(name);
    const hasGenericReadable = (name: string): boolean =>
      !lexicalBindings.has(name) && genericReadables.has(name);
    const scopedReadableCandidates = (): string[] =>
      readableCandidates().filter((name) => !lexicalBindings.has(name));
    const contract = PLATFORM_CONTROLS.get(Element.is(el) ? Element.tag(el) : "");
    // Runtime-analysis walk: elements and reads never sit below a type edge.
    const checkNestedElements = (node: ProtoNode, bound = lexicalBindings): void => {
      if (node.kind === "Element" || node.kind === "Fragment") {
        checkElement(node, kindOf, genericReadables, readableCandidates, bound);
        return;
      }
      const boundForChild = boundNamesForChildren(node, bound);
      for (let index = 0; index < childCount(node); index += 1) {
        if (!isRuntimeChild(node, index)) continue;
        checkNestedElements(childAt(node, index), boundForChild(index));
      }
    };
    // Elements and fragments open no lexical scope: every child sees `lexicalBindings`. A
    // Fragment has content only; an Element's attributes, ref and content are read in order.
    const childBound = lexicalBindings;
    const attrs = Element.is(el) ? Element.attrs(el) : [];
    const ref = Element.is(el) ? Element.ref(el) : undefined;
    const content = Element.is(el)
      ? Element.content(el)
      : Fragment.is(el)
        ? Fragment.content(el)
        : [];
    for (const child of attrs) {
      if (Attr.is(child)) {
        const value = unwrapAsExpr(Attr.value(child));
        // A bare call in a specialized slot other than a read, `each` or view slot must name
        // a declaration in scope. Ordinary value attributes may call lexical helpers;
        // derive resolves whether the call is a store read edge or a lift.
        // Split kind: CollectionDecl cannot reach here (lowering refuses collection() outside declaration position, KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE).
        if (Call.is(value)) {
          const callee = Call.callee(value);
          if (Call.argCount(value) === 0 && Ident.is(callee)) {
            const name = Ident.name(callee);
            const kind = scopedKindOf(name);
            const attr = Attr.name(child);
            const isPlatformRead = contract?.slots[attr]?.kind === "read";
            const isPlatformEach = contract?.slots[attr]?.kind === "each";
            const isOrdinaryValue =
              contract?.slots[attr] === undefined || contract.slots[attr]?.kind === "view";
            if (
              !isPlatformRead &&
              !isPlatformEach &&
              !isOrdinaryValue &&
              kind === undefined &&
              !lexicalBindings.has(name)
            ) {
              const candidates = scopedReadableCandidates();
              const hint =
                candidates.length > 0
                  ? `; candidates: ${candidates.map((c) => JSON.stringify(c)).join(", ")}`
                  : "";
              failElement(
                "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
                `attribute ${attr} requires a read; ${JSON.stringify(name)} is unresolved${hint}`,
              );
            }
          }
        }
        // Show.when accepts ordinary truthy/falsy values, but a known uncalled
        // getter refuses: `when={a && b}` would select truthy function objects
        // rather than their signal values. Declaration resolution is module-local
        // here; imports remain derive's authority.
        const readAttr = Attr.name(child);
        if (contract?.slots[readAttr]?.kind === "read") {
          // A readable named in VALUE position is never a read, wherever it
          // sits: every getter must be called. `when={a || b()}` contains a read
          // and still short-circuits on `a`'s truthy function object.
          for (const named of valuePositionIdents(value)) {
            const namedKind = scopedKindOf(named);
            // Unknown here = an import, a template binder, or the component
            // props object — all adjudicated elsewhere.
            if (namedKind === undefined || !hasGenericReadable(named)) continue;
            failElement(
              "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
              `platform read slot ${readAttr} names ${JSON.stringify(named)} without reading it; a read is ${JSON.stringify(`${named}()`)}`,
            );
          }
        }
        checkNestedElements(value, childBound);
      } else {
        checkNestedElements(child, childBound);
      }
    }
    if (ref !== undefined) checkNestedElements(ref, childBound);
    for (const child of content) {
      if (child.kind === "Element" || child.kind === "Fragment") {
        checkElement(child, kindOf, genericReadables, readableCandidates, childBound);
      } else {
        checkNestedElements(child, childBound);
      }
    }
  };

  for (const stmt of statements) {
    if (ComponentDecl.is(stmt)) {
      const bodyKinds = new Map<string, string>();
      const block = ComponentDecl.body(stmt);
      const bodyStatements = Block.statements(block);
      for (const decl of bodyStatements) {
        if (VarDecl.is(decl)) {
          for (const name of bindingNames(VarDecl.target(decl))) bodyKinds.set(name, "VarDecl");
        } else if (!ExprStmt.is(decl)) {
          // Declared names only: a statement's atoms are no name (`For`'s layout marker, the
          // anonymous inline server function's `async`), and an expression statement binds none.
          for (const name of declarationLocalNames(decl)) bodyKinds.set(name, decl.kind);
        }
      }
      const componentBindings = new Set([
        ...bodyKinds.keys(),
        ...componentParamBindings(ComponentDecl.params(stmt)).locals,
      ]);
      const bodyGenericReadables = nativeSolidReadables(bodyStatements);
      const genericReadables = new Set([
        ...[...moduleGenericReadables].filter((name) => !componentBindings.has(name)),
        ...bodyGenericReadables,
      ]);
      const checkComponentElements = (
        node: ProtoNode,
        lexicalBindings: ReadonlySet<string> = new Set<string>(),
      ): void => {
        if (node.kind === "Element" || node.kind === "Fragment") {
          checkElement(
            node,
            (name) => bodyKinds.get(name) ?? moduleKinds.get(name),
            genericReadables,
            () => [...genericReadables].sort(),
            lexicalBindings,
          );
          return;
        }
        // Runtime-analysis walk: elements never sit below a type edge. The body Block's own
        // declarations are read through `bodyKinds`, not as lexical bindings.
        const boundForChild =
          node === block ? () => lexicalBindings : boundNamesForChildren(node, lexicalBindings);
        for (let index = 0; index < childCount(node); index += 1) {
          if (!isRuntimeChild(node, index)) continue;
          const child = childAt(node, index);
          // An absent field holds nothing.
          if (child.kind === "Missing") continue;
          checkComponentElements(child, boundForChild(index));
        }
      };
      checkComponentElements(block);
    } else if (ambientAuthorityPolicyForTop(stmt) === "compiled-client-open") {
      // Module-scope JSX in any other client statement reads module declarations only.
      const checkModuleElements = (node: ProtoNode, lexicalBindings: ReadonlySet<string>): void => {
        if (node.kind === "Element" || node.kind === "Fragment") {
          checkElement(
            node,
            (name) => moduleKinds.get(name),
            moduleGenericReadables,
            () => [...moduleGenericReadables].sort(),
            lexicalBindings,
          );
          return;
        }
        // Runtime-analysis walk: elements never sit below a type edge.
        const boundForChild = boundNamesForChildren(node, lexicalBindings);
        for (let index = 0; index < childCount(node); index += 1) {
          if (!isRuntimeChild(node, index)) continue;
          const child = childAt(node, index);
          if (child.kind !== "Missing") checkModuleElements(child, boundForChild(index));
        }
      };
      checkModuleElements(stmt, new Set());
    }
  }
}

/**
 * The ONE refusal for an element-attribute Ident no lane can bind.
 *
 * Two lanes decide this, at different moments — the single-module parse right
 * below, and `normalizeProject` after import synthesis and project resolution —
 * and both call it at the point where their own answer is final.
 */
export function refuseUnresolvedElementAttrRef(
  name: string,
  options: { readonly elementPosition?: "attribute" | "child" } = {},
): never {
  throw new NormalizeError(
    "KST_UNRESOLVED_IDENTIFIER",
    unresolvedElementIdentDetail(name, options.elementPosition ?? "attribute"),
    { id: "declare-element-reference", params: { name } },
  );
}

/** Each module node's value declaration namespace; a module node is never changed in place. */
const moduleValueDeclarations = new WeakMap<ProtoNode, ReadonlySet<string>>();

/**
 * Reserve the unique module-level value declaration namespace (KST_DUPLICATE_DECLARATION). Normalization and import
 * admission both read it, so each module node is walked once.
 */
export function assertUniqueModuleValueDeclarations(module: ProtoNode): ReadonlySet<string> {
  // Only an admitted namespace is kept: a refusal throws before the set is stored.
  const known = moduleValueDeclarations.get(module);
  if (known !== undefined) return known;
  const namespace = new Set<string>();
  const reserve = (name: string): void => {
    if (namespace.has(name)) {
      failElement("KST_DUPLICATE_DECLARATION", `duplicate declaration ${name}`, {
        id: "rename-declaration",
        params: { name },
      });
    }
    namespace.add(name);
  };

  for (const statement of moduleStatements(module)) {
    if (VarDecl.is(statement)) {
      for (const name of bindingNames(VarDecl.target(statement))) reserve(name);
    }
    // One authority for every atom[0]-named module declaration. Keeping this
    // namespace walk on ATOM0_NAMED_DECL_KINDS prevents a newly admitted
    // declaration kind from lowering successfully and then becoming invisible
    // only when an element attribute/child first references it.
    const name = atom0DeclName(statement);
    if (name !== undefined) reserve(name);
  }
  moduleValueDeclarations.set(module, namespace);
  return namespace;
}

/**
 * Ident-valued element attribute reference check (KST_UNRESOLVED_IDENTIFIER).
 * DOM `id` is an ordinary attribute. It neither joins the lexical namespace
 * nor supplies source identity. When `deferUnresolved` is true (project parse),
 * attribute Idents not in the local declaration namespace are returned for
 * project resolution instead of throwing.
 */
export function enforceElementIdsAndReferences(
  module: ProtoNode,
  options: {
    readonly deferUnresolved: boolean;
    readonly importLocals?: ReadonlySet<string>;
  } = { deferUnresolved: false },
): UnresolvedElementIdentRef[] {
  const namespace = assertUniqueModuleValueDeclarations(module);

  // Binding-aware: an Arrow inside an attr value (a platform key selector or
  // bind-position handler) binds its parameters over its body, so
  // `keyed={(label) => label}` / `onTap={() => { const x = 1; a.set(x); }}`
  // does not surface `label`/`x` as unresolved references. Block-local
  // VarDecl / app-state / ForOf binders are also in scope for subsequent
  // statements; block FuncDecl names are hoisted (JS function-declaration
  // semantics — slice parity with named-action bodies / free-refs).
  // Elements riding value position (view-slot subtrees, template bodies)
  // descend generically — their attr Idents are checked, but they are
  // exempt from the nested-id reservation (they are reconciler-instantiated
  // branches, not document-identity nodes).
  //
  // `inHandlerBody`: language-value Idents (`undefined`/`NaN`/`Infinity`) are
  // exempt from KST_UNRESOLVED_IDENTIFIER ONLY inside bind-position handler bodies —
  // ordinary attrs like `value={undefined}` still reject under the layered
  // namespace.
  type IdentRef = {
    readonly name: string;
    readonly inHandlerBody: boolean;
    readonly elementPosition: "attribute" | "child";
  };
  const identRefList: IdentRef[] = [];
  // Runtime-analysis walks below (`walkValue`, `walkComponentRenders`): free Idents and
  // elements never sit below a type edge.
  const walkValue = (
    node: ProtoNode,
    bound: ReadonlySet<string>,
    inHandlerBody: boolean,
    elementPosition: "attribute" | "child",
  ): void => {
    if (Attr.is(node) || SpreadAttr.is(node)) {
      const name = Attr.is(node) ? Attr.name(node) : "";
      const value = Attr.is(node) ? Attr.value(node) : SpreadAttr.value(node);
      directiveRef(name, bound);
      walkValue(value, bound, /^on[A-Z]/.test(name) && value.kind === "Arrow", "attribute");
      return;
    }
    if (Ident.is(node)) {
      const name = Ident.name(node);
      if (!bound.has(name)) identRefList.push({ name, inHandlerBody, elementPosition });
      return;
    }
    // A structural JSX ref target is not a free attr-value expression. Skip it
    // here so nested sites match free-refs.ts and the top-level element walk.
    if (node.kind === "RefWire") return;
    const boundForChild = boundNamesForChildren(node, bound);
    for (let index = 0; index < childCount(node); index += 1) {
      if (!isRuntimeChild(node, index)) continue;
      walkValue(childAt(node, index), boundForChild(index), inHandlerBody, elementPosition);
    }
  };
  /** A `use:name` directive reads `name` as an attribute value does. */
  const directiveRef = (attrName: string, bound: ReadonlySet<string>): void => {
    const name = jsxDirectiveName(attrName);
    if (name !== undefined && !bound.has(name))
      identRefList.push({ name, inHandlerBody: false, elementPosition: "attribute" });
  };
  const NO_BINDINGS: ReadonlySet<string> = new Set();
  /**
   * Walk an element tree for free-Ident resolution. Attr values, platform template Arrows, and
   * expression children all share the ONE `walkValue` + namespace path — no second
   * resolver.
   *
   * `bound` carries component-body-local decl names (signals/memos/…) so
   * `{s()}` resolves without polluting the module namespace. PropReads lower as
   * `PropRead` (atoms only) and never surface as free Idents here.
   *
   * `underComponentBody`: free Idents under a component capturable env never
   * re-admit via module namespace during component-local resolution.
   */
  const walkElement = (node: ProtoNode, bound: ReadonlySet<string> = NO_BINDINGS): void => {
    // A Fragment has content only; an Element's structural `RefWire` is not walked.
    for (const child of Element.is(node) ? Element.attrs(node) : []) {
      const attrName = Attr.is(child) ? Attr.name(child) : "";
      const value = Attr.is(child)
        ? Attr.value(child)
        : SpreadAttr.is(child)
          ? SpreadAttr.value(child)
          : undefined;
      if (value === undefined) continue;
      directiveRef(attrName, bound);
      // Language-value exemption applies only inside on[A-Z] bind-handler bodies.
      const inHandler = /^on[A-Z]/.test(attrName) && value.kind === "Arrow";
      // Handlers are lift capture sites; plain attr Idents are not.
      walkValue(value, bound, inHandler, "attribute");
    }
    for (const child of Element.is(node)
      ? Element.content(node)
      : Fragment.is(node)
        ? Fragment.content(node)
        : []) {
      if (child.kind === "Element" || child.kind === "Fragment") {
        walkElement(child, bound);
      } else if (child.kind === "Arrow") {
        // Template arrow (For children) — free Idents are lift-capture context.
        walkValue(child, bound, false, "child");
      } else if (EXPR_KINDS.has(child.kind)) {
        // Element content is never a `Spread` (ElementChild allow set).
        // Every otherwise-admitted component expression child shares the same
        // free-ref walk as attr values. Only structural lift roots fence
        // non-capturable free Idents.
        walkValue(child, bound, false, "child");
      }
    }
  };
  const walkComponentRenders = (node: ProtoNode, bound: ReadonlySet<string>): void => {
    if (node.kind === "Element" || node.kind === "Fragment") {
      walkElement(node, bound);
      return;
    }
    const boundForChild = boundNamesForChildren(node, bound);
    for (let index = 0; index < childCount(node); index += 1) {
      if (!isRuntimeChild(node, index)) continue;
      walkComponentRenders(childAt(node, index), boundForChild(index));
    }
  };
  for (const statement of moduleStatements(module)) {
    if (ComponentDecl.is(statement)) {
      walkComponentRenders(
        ComponentDecl.body(statement),
        new Set<string>(componentParamBindings(ComponentDecl.params(statement)).locals),
      );
    } else if (ambientAuthorityPolicyForTop(statement) === "compiled-client-open") {
      // Module-scope JSX: any element in a top-level client statement.
      walkComponentRenders(statement, NO_BINDINGS);
    }
  }
  // Lift-capture scope (walker): signal-bearing + lift-capturable value
  // binders. Free Idents *inside lift roots / handlers* that resolve only via
  // the broad namespace (non-projectable const, …) refuse KST_UNRESOLVED_IDENTIFIER
  // when absent from this set — congruent with service KST_INLINE_HANDLER_INVALID. Non-lift free
  // Idents (plain attribute values, bare Ident children) still use the full
  // namespace.
  // Language-value Idents that lower as Ident (not NullLit/BoolLit). Exempt
  // from KST_UNRESOLVED_IDENTIFIER only when they appear inside a bind-position handler body
  // (`onTap={() => undefined}` matches a handler returning undefined);
  // ordinary attr values still require the lexical/import namespace.
  const unresolved: UnresolvedElementIdentRef[] = [];
  for (const reference of identRefList) {
    if (namespace.has(reference.name)) {
      continue;
    }
    if (reference.inHandlerBody && LANGUAGE_VALUE_IDENTS.has(reference.name)) continue;
    // `undefined` is a native JSX removal value, including inside recursive
    // class arrays. A same-named lexical/import binding was resolved above.
    if (reference.name === "undefined") continue;
    // Import locals are bindings and must win over a same-spelled ambient.
    // When this lane still defers, keep the name on the unresolved list so
    // project import/synthesis can bind it. When it does not defer, a pinned
    // open-client ambient is admitted only if this file does not import it.
    const imported = options.importLocals?.has(reference.name) === true;
    if (
      reference.inHandlerBody &&
      !imported &&
      COMPILED_HANDLER_GLOBAL_IDENT_NAMES.has(reference.name)
    )
      continue;
    if (!imported && !options.deferUnresolved && isPinnedOpenClientAmbientName(reference.name)) {
      continue;
    }
    if (options.deferUnresolved) {
      // The project lane's answer is not final yet — an import (declared or
      // synthesized) can still bind this name. It refuses at its own final
      // point, through the same helper.
      unresolved.push({
        name: reference.name,
        elementPosition: reference.elementPosition,
      });
      continue;
    }
    refuseUnresolvedElementAttrRef(reference.name, {
      elementPosition: reference.elementPosition,
    });
  }
  return unresolved;
}
