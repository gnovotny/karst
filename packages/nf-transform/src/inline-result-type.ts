import {
  isCanonicalProjectModulePath,
  moduleStatements,
  NO_CATALOG_RECORDS_V1,
  resolveProjectSpecifier,
  type DeclNode,
  type NormNode,
} from "@karst/nf-core";
import type { TransportValueContract } from "@karst/server-operation";
import {
  ClassDecl,
  ImportDecl,
  ImportType,
  InterfaceDecl,
  InterfaceMembers,
  Module,
  NamespaceImportDecl,
  TypeAliasDecl,
  TypeAnn,
  TypeRef,
} from "@karst/nf-core/nodes";
import { parseModuleToProto } from "./normalize";
import {
  freezeValueContract,
  reifyObjectMembers,
  reifyTypeNode,
  type ReifyResult,
} from "./transport-type";

export interface ResultTypeResolutionOptions {
  /**
   * The NF module at an exact project path of the current project head, independent of the form
   * target; undefined for a path the head has no module at.
   */
  readonly moduleAt?: (modulePath: string) => NormNode | undefined;
}

export interface InlineResultTypeRepairParams {
  readonly reason: string;
}

export type InlineResultTypeResult =
  | { readonly ok: true; readonly contract: TransportValueContract }
  | {
      readonly ok: false;
      readonly code: "KST_RESULT_TYPE_UNSUPPORTED";
      readonly reason: string;
      readonly repair: {
        readonly id: "use-inline-result-type";
        readonly params: InlineResultTypeRepairParams;
      };
    };

function refuse(reason: string): InlineResultTypeResult {
  return {
    ok: false,
    code: "KST_RESULT_TYPE_UNSUPPORTED",
    reason,
    repair: { id: "use-inline-result-type", params: { reason } },
  };
}

const BARE_TYPE_NAME =
  'bare type names require a project import type, for example import("src/refund").RefundAnswer';

/** The type `source` spells, lowered by normalization, or the refusal reason. */
function inlineType(source: string): DeclNode | string {
  try {
    const { proto } = parseModuleToProto(`type Result = ${source};`, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    if (!Module.is(proto)) return "expected-inline-type";
    const statements = Module.statements(proto);
    if (statements.length !== 1 || !TypeAliasDecl.is(statements[0]!)) {
      return "expected-inline-type";
    }
    return TypeAnn.type(TypeAliasDecl.type(statements[0]!)) as DeclNode;
  } catch {
    return "invalid-type-syntax";
  }
}

function lowered(result: ReifyResult): InlineResultTypeResult {
  return result.ok
    ? result
    : refuse(result.reason === "unsupported-type-TypeRef" ? BARE_TYPE_NAME : result.reason);
}

/** Parse one inline TypeScript type through the shared NF transport lowerer. */
export function parseInlineResultType(source: string): InlineResultTypeResult {
  const type = inlineType(source);
  return typeof type === "string" ? refuse(type) : lowered(reifyTypeNode(type, false));
}

const failed = (reason: string): ReifyResult => ({ ok: false, reason });

/** A project module a name resolves in. */
interface TypeScope {
  readonly path: string;
  readonly module: NormNode;
}

/**
 * Resolve project type names, then lower through the same NF transport lowerer as inline
 * results. Names resolve in the current head's NF (`moduleAt`): an import type of the tool's text
 * names a project-root path; inside a module, a type alias or interface it declares, or a name it
 * imports or re-exports from a project module.
 */
export function resolveResultType(
  source: string,
  options: ResultTypeResolutionOptions = {},
): InlineResultTypeResult {
  const parsed = parseInlineResultType(source);
  if (parsed.ok) return parsed;
  const type = inlineType(source);
  if (typeof type === "string") return refuse(type);
  const moduleAt = (path: string): NormNode | undefined =>
    isCanonicalProjectModulePath(path) ? options.moduleAt?.(path) : undefined;
  const active = new Set<string>();

  /** The module a project path names, or the refusal. */
  const scopeAt = (path: string, spelled: string): TypeScope | ReifyResult => {
    const module = moduleAt(path);
    return module === undefined ? failed(`project-module-not-found: ${spelled}`) : { path, module };
  };

  /**
   * The tool's own import type has no importer: its path is explicitly project-root syntax.
   * Normalization resolved a module's import targets against the project.
   */
  const targetScope = (
    kind: "project" | "package" | "unresolved",
    target: string,
    from: TypeScope | undefined,
  ): TypeScope | ReifyResult => {
    if (from !== undefined) {
      if (kind === "package") return failed(`project-path-required: ${target}`);
      return kind === "project"
        ? scopeAt(target, target)
        : failed(`project-module-not-found: ${target}`);
    }
    if (
      kind !== "package" ||
      target.split("/").includes("node_modules") ||
      (!target.includes("/") && !/\.tsx?$/u.test(target)) ||
      !isCanonicalProjectModulePath(/\.tsx?$/u.test(target) ? target : `${target}.ts`)
    )
      return failed(`project-path-required: ${target}`);
    const resolution = resolveProjectSpecifier("result.ts", `./${target}`, {
      has: (path) => moduleAt(path) !== undefined,
    });
    if (resolution.kind === "escape" || resolution.kind === "not-project")
      return failed(`project-path-required: ${target}`);
    if (resolution.kind === "missing") return failed(`project-module-not-found: ${target}`);
    return scopeAt(resolution.path, target);
  };

  const reify = (node: DeclNode, at: TypeScope | undefined): ReifyResult =>
    reifyTypeNode(node, false, (inner) => resolveName(inner, at));

  /** A type name's contract: undefined for a node that is no name, and for the global `Date`. */
  function resolveName(node: DeclNode, at: TypeScope | undefined): ReifyResult | undefined {
    if (ImportType.is(node)) {
      if (
        ImportType.mode(node) === "typeof" ||
        ImportType.attributes(node) !== undefined ||
        ImportType.argCount(node) > 0 ||
        ImportType.segmentCount(node) !== 1
      )
        return failed("unsupported-import-result-type");
      const scope = targetScope(ImportType.targetKind(node), ImportType.target(node), at);
      return "ok" in scope ? scope : named(scope, ImportType.segment(node, 0), true);
    }
    if (!TypeRef.is(node)) return undefined;
    if (TypeRef.argCount(node) > 0 || TypeRef.segmentCount(node) !== 1)
      return failed("unsupported-result-type-reference");
    const name = TypeRef.segment(node, 0);
    if (at === undefined) return name === "Date" ? undefined : failed(BARE_TYPE_NAME);
    return named(at, name, false);
  }

  /** The contract of `name` in `scope`: a module-local name, or one it exports when `exported`. */
  function named(scope: TypeScope, name: string, exported: boolean): ReifyResult {
    const key = `${scope.path}\0${exported ? "export" : "local"}\0${name}`;
    if (active.has(key)) return failed(`cyclic-result-type: ${name}`);
    active.add(key);
    try {
      const statements = moduleStatements(scope.module);
      const declarations = statements.filter(
        (statement) =>
          (TypeAliasDecl.is(statement) && TypeAliasDecl.name(statement) === name) ||
          (InterfaceDecl.is(statement) && InterfaceDecl.name(statement) === name),
      );
      if (declarations.length > 1) return failed(`ambiguous-type-declaration: ${name}`);
      const declaration = declarations[0];
      if (
        declaration !== undefined &&
        (!exported || (declaration.exported === true && declaration.defaultExport !== true))
      )
        return declared(scope, declaration, name);
      for (const statement of statements) {
        if (NamespaceImportDecl.is(statement)) {
          if (!exported && NamespaceImportDecl.local(statement) === name)
            return failed(`unsupported-result-type-reference: ${name}`);
          continue;
        }
        if (ImportDecl.is(statement)) {
          // An exported import statement is a re-export; an unexported one binds module locals.
          if ((statement.exported === true) !== exported) continue;
          for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
            if (ImportDecl.bindingLocal(statement, index) !== name) continue;
            const imported = ImportDecl.bindingImported(statement, index);
            if (imported === "default") return failed(`unsupported-result-type-reference: ${name}`);
            const target = targetScope(
              ImportDecl.targetKind(statement),
              ImportDecl.target(statement),
              scope,
            );
            return "ok" in target ? target : named(target, imported, true);
          }
          continue;
        }
        if (!exported && ClassDecl.is(statement) && ClassDecl.name(statement) === name)
          return failed(`unsupported-result-type-reference: ${name}`);
      }
      if (!exported && name === "Date" && declaration === undefined)
        return { ok: true, contract: Object.freeze({ kind: "date" }) };
      return failed(`${exported ? "missing-type-export" : "missing-type-reference"}: ${name}`);
    } finally {
      active.delete(key);
    }
  }

  /** A type alias's type, or an interface's bases and members as one object. */
  function declared(scope: TypeScope, declaration: NormNode, name: string): ReifyResult {
    if (TypeAliasDecl.is(declaration)) {
      if (TypeAliasDecl.typeParams(declaration) !== undefined)
        return failed(`unsupported-generic-result-type: ${name}`);
      return reify(TypeAnn.type(TypeAliasDecl.type(declaration)) as DeclNode, scope);
    }
    if (!InterfaceDecl.is(declaration))
      throw new TypeError("a type declaration is an alias or an interface");
    if (InterfaceDecl.typeParams(declaration) !== undefined)
      return failed(`unsupported-generic-result-type: ${name}`);
    const parts: TransportValueContract[] = [];
    for (const base of InterfaceDecl.heritage(declaration)) {
      const part = reify(base as DeclNode, scope);
      if (!part.ok) return part;
      if (part.contract.kind !== "object") return failed(`unsupported-interface-base: ${name}`);
      parts.push(part.contract);
    }
    const own = reifyObjectMembers(
      InterfaceMembers.members(InterfaceDecl.members(declaration)) as readonly DeclNode[],
      false,
      (inner) => resolveName(inner, scope),
    );
    if (!own.ok) return own;
    parts.push(own.contract);
    const fields: Record<string, TransportValueContract> = Object.create(null);
    const optional: string[] = [];
    for (const part of parts) {
      if (part.kind !== "object") continue;
      for (const field of Object.keys(part.fields)) {
        if (Object.prototype.hasOwnProperty.call(fields, field))
          return failed("unsupported-object-key");
        fields[field] = part.fields[field]!;
      }
      optional.push(...(part.optional ?? []));
    }
    return {
      ok: true,
      contract: freezeValueContract({
        kind: "object",
        fields,
        ...(optional.length === 0 ? {} : { optional }),
      }),
    };
  }

  return lowered(reify(type, undefined));
}
