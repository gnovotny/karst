/**
 * Named-operation projection. Native source-fact analysis owns the root set; this module can only
 * join those roots to canonical admitted operation rows. Server functions are
 * named by their native-fact target (`nativeTargetKeyV1`): a declaration key, or
 * the declaration plus the path within it for a nested function.
 */
import { canonicalBytewiseCompare } from "@karst/crypto";
import { nativeDirectiveFunctionId } from "@karst/server-operation/query/native-identity";
import {
  helperDeclarationAtV1,
  inlineServerFunctionSitesOf,
  nativeNearestSpanOfV1,
  nativeTargetKeyV1,
  serverOnlyHelperOfV1,
  type NativeFactsViewV1,
  type NativeReferenceV1,
  type NativeServerRootsV1,
  type NativeTargetV1,
  type NormFile,
} from "@karst/nf-transform";
import {
  isGetServerFunction,
  moduleStatements,
  nodeAtPath,
  SERVER_FUNCTIONS_PACKAGE,
  type DeclIndex,
  type NormNode,
} from "@karst/nf-core";
import {
  ArrayPattern,
  AsExpr,
  Call,
  Ident,
  ImportDecl,
  Member,
  Module,
  NamespaceImportDecl,
  NonNull,
  VarDecl,
} from "@karst/nf-core/nodes";
import {
  nativeDirectiveBindingName,
  nativeServerReferenceIdOf,
  type NativeServerReferenceRecord,
} from "@karst/atlas";
import { validateCallableContract } from "@karst/server-operation";

import type { DerivedProject } from "./project-derive";
import { PublishError } from "./publish-error";
import {
  serverOperationRowsDerivedUnderV1,
  serverOperationSourcePathV1,
  type ArtifactPins,
  type ServerOperationArtifactRow,
} from "./server-operation-derive";

export interface NativeServerReferenceBinding {
  readonly modulePath: string;
  readonly exportName: string;
  readonly serverReferenceId: string;
}

/** Exact synthetic invocation row carried unchanged to the client boundary. */
export interface NativeServerReferenceOccurrence {
  readonly declarationId: string;
  readonly ownerId: string;
  readonly occurrence: string;
  readonly callableId: string;
  readonly operationVersion: string;
}

export interface NativeServerReferenceProjection {
  readonly pins: ArtifactPins;
  readonly references: readonly NativeServerReferenceRecord[];
  readonly bindings: readonly NativeServerReferenceBinding[];
  readonly occurrences: readonly NativeServerReferenceOccurrence[];
}

/** One server function of module `path`, keyed by its native-fact target. */
export interface NativeServerFunctionSite {
  readonly path: string;
  /** The function node; for a `server-export` const, its `VarDecl`. */
  readonly occurrence: readonly number[];
  readonly form: "named" | "inline";
  readonly name: string | null;
  /** `nativeTargetKeyV1` of the function's target. */
  readonly key: string;
}

export interface NativeServerReferencePlan {
  readonly view: NativeFactsViewV1;
  readonly roots: NativeServerRootsV1;
  /**
   * Keys of server functions an ordinary (non-server) owner calls directly, or names as the
   * source of an unmanaged Router action (`useAction(action(save))`).
   */
  readonly directTargets: ReadonlySet<string>;
  /** Every server function of the project, by module then document order. */
  readonly functions: readonly NativeServerFunctionSite[];
  readonly named: readonly NativeServerFunctionSite[];
  /** Function-level directive sites not owned by a query/action projection. */
  readonly inline: readonly NativeServerFunctionSite[];
}

function freeze<T extends object>(value: T): T {
  return Object.freeze(value);
}

function exportKey(modulePath: string, exportName: string): string {
  return `${modulePath}#${exportName}`;
}

function occurrenceKey(path: string, occurrence: readonly number[]): string {
  return `${path}\0${occurrence.join(".")}`;
}

function refuse(detail: string): never {
  throw new PublishError(`native server-reference derivation refused: ${detail}`);
}

/** Path, then document order. */
export function compareNativeServerFunctionSitesV1(
  left: Pick<NativeServerFunctionSite, "path" | "occurrence">,
  right: Pick<NativeServerFunctionSite, "path" | "occurrence">,
): number {
  const byPath = canonicalBytewiseCompare(left.path, right.path);
  if (byPath !== 0) return byPath;
  const length = Math.min(left.occurrence.length, right.occurrence.length);
  for (let index = 0; index < length; index += 1) {
    const step = left.occurrence[index]! - right.occurrence[index]!;
    if (step !== 0) return step;
  }
  return left.occurrence.length - right.occurrence.length;
}

/** The server functions of module `path`, in document order. */
function nativeServerFunctionSitesV1(
  view: NativeFactsViewV1,
  path: string,
): readonly NativeServerFunctionSite[] {
  return Object.freeze(
    view.serverFunctions(path).map((row) =>
      freeze({
        path,
        occurrence: row.occurrence,
        form: row.form,
        name: row.name,
        key: nativeTargetKeyV1(view.targetAt(path, row.occurrence)),
      }),
    ),
  );
}

/** The one server function `target` names, or undefined. */
export function nativeServerFunctionOfTargetV1(
  view: NativeFactsViewV1,
  target: NativeTargetV1,
): NativeServerFunctionSite | undefined {
  const path =
    target.kind === "decl"
      ? target.key.modulePath
      : target.kind === "site"
        ? target.path
        : undefined;
  if (path === undefined) return undefined;
  const key = nativeTargetKeyV1(target);
  const rows = nativeServerFunctionSitesV1(view, path).filter((row) => row.key === key);
  return rows.length === 1 ? rows[0] : undefined;
}

/**
 * Keys of the server functions an ordinary owner calls directly: a direct call outside a
 * `"use server"` module whose nearest owner is not itself a server function. A direct call
 * authorizes an operation even when the same function is also a query or action source. So does
 * the source of a Router `action(...)` call that is no declaration's whole value
 * (`useAction(action(save))`): that action is unmanaged, Router's own action over the plain stub.
 */
function nativeDirectServerCallTargetsV1(
  view: NativeFactsViewV1,
  paths: readonly string[],
  functions: ReadonlySet<string>,
): ReadonlySet<string> {
  const targets = new Set<string>();
  for (const path of paths) {
    const module = view.moduleAt(path);
    if (module === undefined || (Module.is(module) && Module.serverDirective(module))) continue;
    const serverOwners = new Set(view.serverFunctions(path).map((row) => row.occurrence.join(".")));
    const unmanagedActions = new Set<string>();
    for (const call of view.calls(path)) {
      // A server function's own calls, an inline action included, mint nothing.
      if (serverOwners.has(call.owner.join("."))) continue;
      const native = call.native;
      if (
        native?.kind === "native" &&
        native.package === "@solidjs/router" &&
        native.export === "action" &&
        !native.declaration
      )
        unmanagedActions.add(call.occurrence.join("."));
      if (call.edge?.kind !== "direct-call") continue;
      const key = nativeTargetKeyV1(call.edge.target);
      if (functions.has(key)) targets.add(key);
    }
    if (unmanagedActions.size === 0) continue;
    for (const site of view.argumentSites(path)) {
      if (site.role !== "server-callable" || !unmanagedActions.has(site.call.join("."))) continue;
      const key = nativeTargetKeyV1(site.target);
      if (functions.has(key)) targets.add(key);
    }
  }
  return targets;
}

/**
 * The binding of `serverFunction`: its own declaration name in its declaring module. An import,
 * a re-export or an exported `const` alias resolves to that binding in emitted client code, so it
 * binds nothing of its own (the artifact admits exactly one binding per operation reference).
 */
export function nativeServerFunctionBindingsV1(
  serverFunction: NativeServerFunctionSite,
  serverReferenceId: string,
): NativeServerReferenceBinding[] {
  if (serverFunction.name === null) return refuse("inline server source reached T3A");
  return [
    freeze({ modulePath: serverFunction.path, exportName: serverFunction.name, serverReferenceId }),
  ];
}

/**
 * The part of `planNativeServerReferences` the unbound value check reads: the view and every
 * server function of `project`. The position-row rebind (`rederiveProjectPositionRowsV1`) reads
 * no other part of the plan.
 */
export function nativeServerFunctionPlanV1(
  view: NativeFactsViewV1,
  project: { readonly files: readonly { readonly path: string }[] },
): Pick<NativeServerReferencePlan, "view" | "functions"> {
  return freeze({
    view,
    functions: Object.freeze(
      project.files.flatMap((file) => nativeServerFunctionSitesV1(view, file.path)),
    ),
  });
}

export function planNativeServerReferences(
  view: NativeFactsViewV1,
  project: { readonly files: readonly { readonly path: string }[] },
): NativeServerReferencePlan {
  const paths = project.files.map((file) => file.path);
  const roots = view.serverRoots();
  const functions = paths.flatMap((path) => nativeServerFunctionSitesV1(view, path));
  const byKey = new Map(functions.map((row) => [row.key, row] as const));
  // Router query and action sources: their argument occurrences and the functions they name.
  const deferredWrapperArguments = new Set<string>();
  // An inline source is deferred by the function the wrapper argument resolves
  // to: the literal itself, or a `const` server arrow reached by name.
  const deferredInlineTargets = new Set<string>();
  for (const path of paths) {
    for (const site of view.argumentSites(path)) {
      if (site.role !== "server-callable") continue;
      deferredWrapperArguments.add(occurrenceKey(path, site.occurrence));
      deferredInlineTargets.add(nativeTargetKeyV1(site.target));
    }
  }
  const eligibleTargets = new Set<string>();
  for (const root of roots.invocation) {
    if (deferredWrapperArguments.has(occurrenceKey(root.use.path, root.use.occurrence))) continue;
    eligibleTargets.add(nativeTargetKeyV1({ kind: "decl", key: root.key, within: [] }));
  }
  // Source-fact analysis deduplicates role roots by callable target. If a Router action argument
  // is observed before an ordinary direct call to the same function, the role
  // root carries the action occurrence. Recover the independently authorized
  // direct call instead of letting the action either mint authority or mask
  // the real server-reference root.
  const directTargets = nativeDirectServerCallTargetsV1(view, paths, new Set(byKey.keys()));
  for (const key of directTargets) {
    if (byKey.get(key)?.form === "named") eligibleTargets.add(key);
  }
  const named = [...eligibleTargets]
    .map((key) => {
      const row = byKey.get(key);
      if (row === undefined || row.form !== "named" || row.name === null) {
        return refuse(`invocation root ${key} has no exact named declaration`);
      }
      return row;
    })
    .sort(compareNativeServerFunctionSitesV1);
  const inline = functions
    .filter(
      (row) =>
        row.form === "inline" &&
        (!deferredInlineTargets.has(row.key) || directTargets.has(row.key)),
    )
    .sort(compareNativeServerFunctionSitesV1);
  return freeze({
    view,
    roots,
    directTargets: Object.freeze(directTargets),
    functions: Object.freeze(functions),
    named: Object.freeze(named),
    inline: Object.freeze(inline),
  });
}

export const NATIVE_QUERY_SOURCE_GET_NOT_AT_DEFINITION_CODE =
  "KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION" as const;
export const NATIVE_QUERY_SOURCE_GET_AT_CALL_SITE_CODE =
  "KST_QUERY_SOURCE_GET_AT_CALL_SITE" as const;

/**
 * KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION: a Router query reads a server function from another
 * module than its definition, and the function is not defined there as
 * `const f = GET(async () => { "use server"; ... })`. Stock Solid's server accepts a function's GET
 * request only after a `GET(fn)` or `query(fn)` call has run on the server, and a client-mode
 * server loads only the function's own module to run it, so the declaration must sit there.
 * Raised at the `query(...)` source (`params.path`, `start`, `end`), or at a `GET(fn)` call whose
 * `fn` another module declares. `declaringPath` names the module to declare it in.
 * KST_QUERY_SOURCE_GET_AT_CALL_SITE: `fn` is already a `GET(...)` definition there, so the
 * call-site `GET` is the only fault and the repair (`drop-call-site-get`) removes it.
 */
export class NativeQuerySourceGetError extends Error {
  readonly code:
    | typeof NATIVE_QUERY_SOURCE_GET_NOT_AT_DEFINITION_CODE
    | typeof NATIVE_QUERY_SOURCE_GET_AT_CALL_SITE_CODE;
  readonly fault = "user" as const;
  readonly params: Readonly<{
    reason: "cross-module-without-get";
    name: string;
    declaringPath: string;
    path: string;
    start: number;
    end: number;
  }>;
  readonly repair: Readonly<{
    id: "declare-get-at-definition" | "drop-call-site-get";
    params: NativeQuerySourceGetError["params"];
  }>;

  constructor(
    params: Omit<NativeQuerySourceGetError["params"], "reason">,
    fix:
      | {
          readonly kind: "declare";
          /** The declaring module carries a module-level `"use server"` directive. */
          readonly serverModule: boolean;
        }
      | {
          readonly kind: "drop-call-site-get";
          /** The call-site `GET(fn)` is called directly (`GET(fn)()`), not passed to `query`. */
          readonly directCall: boolean;
        },
  ) {
    const name = JSON.stringify(params.name);
    const declaration = `\`export const ${params.name} = GET(async () => { "use server"; ... })\``;
    super(
      fix.kind === "drop-call-site-get"
        ? `${NATIVE_QUERY_SOURCE_GET_AT_CALL_SITE_CODE}: server function ${name} (${params.declaringPath}) is ` +
            `already declared with GET(...) at its definition, and \`GET(${params.name})\` at ` +
            `${params.path}:${params.start} wraps it again outside its own module; that call runs only ` +
            "where its own module runs and declares nothing for the function's module. Drop the " +
            `call-site GET: \`${fix.directCall ? `${params.name}()` : `query(${params.name}, key)`}\``
        : `${NATIVE_QUERY_SOURCE_GET_NOT_AT_DEFINITION_CODE}: server function ${name} (${params.declaringPath}) is ` +
            `read as a GET request at ${params.path}:${params.start}, outside its own module, without ` +
            "GET(...) at its definition; a server accepts its GET request only after a GET(...) or " +
            "query(...) call in the function's own module has run there. " +
            (fix.serverModule
              ? `Move it from ${params.declaringPath} to a module without the "use server" directive ` +
                `and declare it there as ${declaration}`
              : `Declare it in ${params.declaringPath} as ${declaration}`),
    );
    this.name = "NativeQuerySourceGetError";
    this.code =
      fix.kind === "drop-call-site-get"
        ? NATIVE_QUERY_SOURCE_GET_AT_CALL_SITE_CODE
        : NATIVE_QUERY_SOURCE_GET_NOT_AT_DEFINITION_CODE;
    this.params = freeze({ reason: "cross-module-without-get", ...params });
    this.repair = freeze({
      id: fix.kind === "drop-call-site-get" ? "drop-call-site-get" : "declare-get-at-definition",
      params: this.params,
    });
  }
}

/** Whether module `module` imports from `@solidjs/web/server-functions` (named or namespace). */
function importsServerFunctions(module: NormNode): boolean {
  return moduleStatements(module).some(
    (child) =>
      (ImportDecl.is(child) &&
        ImportDecl.targetKind(child) === "package" &&
        ImportDecl.target(child) === SERVER_FUNCTIONS_PACKAGE) ||
      (NamespaceImportDecl.is(child) &&
        NamespaceImportDecl.targetKind(child) === "package" &&
        NamespaceImportDecl.target(child) === SERVER_FUNCTIONS_PACKAGE),
  );
}

/**
 * Refuse a Router query whose server function another module declares without `GET(...)` there
 * (KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION, or KST_QUERY_SOURCE_GET_AT_CALL_SITE for a call-site
 * `GET` over a `GET(...)` definition). Two checks cover every site:
 * - each `GET(fn)` call whose `fn` names a declaration of another module: the call runs only where
 *   its own module runs, so it declares nothing for `fn`'s module, whether it is a query source
 *   (`query(GET(f), key)`, a `const` wrapper) or called directly (`GET(f)()`);
 * - then each `query(...)` call's server-callable source whose target is a server function of
 *   another module that is no `GET(...)` definition (a `get`-marked `FuncDecl`).
 * Sources of the calling module stay admitted: the server loads that module to run them.
 */
export function refuseCrossModuleQuerySourcesV1(input: {
  readonly view: NativeFactsViewV1;
  readonly paths: readonly string[];
  /** The normalized files, read only for a refusal's span. */
  readonly files: () => readonly NormFile[];
}): void {
  const { view } = input;
  /** The module declaring `target`: a declaration's or a site's. */
  const declaringPathOf = (target: NativeTargetV1): string | undefined =>
    target.kind === "decl"
      ? target.key.modulePath
      : target.kind === "site"
        ? target.path
        : undefined;
  /** Whether `source` is a `GET(...)` definition (a `get`-marked `FuncDecl`). */
  const isGetDefinition = (source: NativeServerFunctionSite): boolean => {
    const definition = view.moduleAt(source.path);
    const node = definition === undefined ? undefined : nodeAtPath(definition, source.occurrence);
    return node !== undefined && isGetServerFunction(node);
  };
  /** `directCall` is set for a call-site `GET(fn)` (first check), unset for a query source. */
  const refuseAt = (
    path: string,
    occurrence: readonly number[],
    target: NativeTargetV1,
    directCall?: boolean,
  ): never => {
    const declaringPath = declaringPathOf(target) ?? path;
    const source = nativeServerFunctionOfTargetV1(view, target);
    const name = source?.name ?? (target.kind === "decl" ? target.key.localName : "<function>");
    const file = input.files().find((row) => row.path === path);
    const span = file === undefined ? undefined : nativeNearestSpanOfV1(file, occurrence);
    const declaring = view.moduleAt(declaringPath);
    throw new NativeQuerySourceGetError(
      { name, declaringPath, path, start: span?.start ?? 0, end: span?.end ?? 0 },
      directCall !== undefined && source !== undefined && isGetDefinition(source)
        ? { kind: "drop-call-site-get", directCall }
        : {
            kind: "declare",
            serverModule:
              declaring !== undefined && Module.is(declaring) && Module.serverDirective(declaring),
          },
    );
  };
  for (const path of input.paths) {
    const module = view.moduleAt(path);
    if (module === undefined || !importsServerFunctions(module)) continue;
    const references = view.references(path);
    let byOccurrence: Map<string, NativeReferenceV1> | undefined;
    for (const reference of references) {
      const value = reference.value;
      if (value.kind !== "package" || value.package !== SERVER_FUNCTIONS_PACKAGE) continue;
      // `GET(fn)`: the `GET` name is the callee. `S.GET(fn)`: the namespace name is the object of
      // the callee member `GET`.
      const at = reference.occurrence;
      let callAt: readonly number[];
      if (value.export === "GET" && at.at(-1) === Call.slots.callee) callAt = at.slice(0, -1);
      else if (
        value.export === "*" &&
        at.at(-1) === Member.slots.object &&
        at.at(-2) === Call.slots.callee
      ) {
        const member = nodeAtPath(module, at.slice(0, -1));
        if (member === undefined || !Member.is(member) || Member.name(member) !== "GET") continue;
        callAt = at.slice(0, -2);
      } else continue;
      const call = nodeAtPath(module, callAt);
      if (call === undefined || !Call.is(call) || Call.argCount(call) !== 1) continue;
      const argumentKey = [...callAt, Call.argSlot(call, 0)].join(".");
      byOccurrence ??= new Map(references.map((row) => [row.occurrence.join("."), row] as const));
      const argument = byOccurrence.get(argumentKey);
      if (argument === undefined || argument.form !== "ident") continue;
      const declaring = declaringPathOf(argument.value);
      if (declaring === undefined || declaring === path) continue;
      // `GET(fn)()`: the GET call is the callee of an enclosing call.
      const parent =
        callAt.at(-1) === Call.slots.callee ? nodeAtPath(module, callAt.slice(0, -1)) : undefined;
      const directCall = parent !== undefined && Call.is(parent);
      refuseAt(path, argument.occurrence, argument.value, directCall);
    }
  }
  for (const path of input.paths) {
    const queryCalls = new Set<string>();
    for (const call of view.calls(path))
      if (call.native?.kind === "query") queryCalls.add(call.occurrence.join("."));
    if (queryCalls.size === 0) continue;
    for (const site of view.argumentSites(path)) {
      if (site.role !== "server-callable" || !queryCalls.has(site.call.join("."))) continue;
      const declaring = declaringPathOf(site.target);
      if (declaring === undefined || declaring === path) continue;
      const source = nativeServerFunctionOfTargetV1(view, site.target);
      if (source === undefined || isGetDefinition(source)) continue;
      refuseAt(path, site.occurrence, site.target);
    }
  }
}

export const NATIVE_SERVER_FUNCTION_VALUE_CODE =
  "KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE" as const;
export const NATIVE_SERVER_MODULE_VALUE_CODE = "KST_SERVER_MODULE_VALUE_READ_BY_CLIENT" as const;

/**
 * The fix a KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE message names, by the value use's position:
 * the only argument of `useAction` (a Router action, or a direct call for a `GET(...)` read), of a
 * reactive reader (`createMemo`, or the `createResource`/`createAsync` Solid 2 lacks: a Router
 * query), or any other use. `callee` and `argument` are the names as authored (an import alias, or
 * the declared name).
 */
export type NativeServerFunctionValueFix =
  | { readonly kind: "generic" }
  | {
      readonly kind: "use-action";
      readonly callee: string;
      readonly argument: string;
      readonly get: boolean;
    }
  | {
      readonly kind: "read";
      readonly callee: string;
      readonly argument: string;
      /** The package the reader is imported from; `createMemo` replaces any other reader. */
      readonly package: string;
      readonly memo: boolean;
      /**
       * The `const`/`let` statement the call initializes, as authored, and its head (`const rows`)
       * binding the name directly or as a one-element array pattern; undefined when not exact.
       */
      readonly statement: { readonly text: string; readonly head: string } | undefined;
      /**
       * `none`: the source is a `GET(...)` definition or the reader's own module's; `get`: declare
       * it with `GET` where it is; `move`: its module carries module-level `"use server"`.
       */
      readonly declare: "none" | "get" | "move";
    };

/**
 * KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE: client code uses a named server function as a value (an alias, a callback argument, an
 * object member, a return value) while no admitted server reference binds it: only a direct call
 * from client code or a Router `action` source mints one. Emitted client code would reference an
 * undefined name, so admission refuses instead. The message names the fix for the use's position
 * (`NativeServerFunctionValueFix`). KST_SERVER_MODULE_VALUE_READ_BY_CLIENT `server-value`: the name is a
 * `"use server"` module `const` export whose value is not a function (`export const LIMIT = 10`),
 * which client code cannot reach at all.
 */
export class NativeServerFunctionValueError extends Error {
  readonly code: typeof NATIVE_SERVER_FUNCTION_VALUE_CODE | typeof NATIVE_SERVER_MODULE_VALUE_CODE;
  readonly fault = "user" as const;
  readonly params: Readonly<{
    reason: "function-value" | "server-value";
    name: string;
    declaringPath: string;
    path: string;
    start: number;
    end: number;
  }>;
  readonly repair: Readonly<{
    id: "call-server-function-directly" | "move-value-out-of-server-module";
    params: NativeServerFunctionValueError["params"];
  }>;

  constructor(
    params: NativeServerFunctionValueError["params"],
    fix: NativeServerFunctionValueFix = { kind: "generic" },
  ) {
    const name = JSON.stringify(params.name);
    const fn = params.name;
    const local = fix.kind === "generic" ? fn : fix.argument;
    const at =
      `${NATIVE_SERVER_FUNCTION_VALUE_CODE}: server function ${name} (${params.declaringPath}) is ` +
      `passed to ${fix.kind === "generic" ? "" : fix.callee} at ${params.path}:${params.start}; `;
    const declaration =
      `\`export const ${fn} = GET(async () => { "use server"; ... })\` (import \`GET\` from ` +
      '"@solidjs/web/server-functions"; keep its parameters, return type and body)';
    const memo = `createMemo(() => ${local}Query())`;
    super(
      params.reason === "server-value"
        ? `${NATIVE_SERVER_MODULE_VALUE_CODE}: ${name} is a "use server" module export of ` +
            `${params.declaringPath} that is not a function, used by client code at ` +
            `${params.path}:${params.start}; a "use server" module's exports stay on the server. Move ` +
            'the value to a module without "use server" and import it from both'
        : fix.kind === "use-action"
          ? fix.get
            ? `${at}it is a GET(...) read and ${fix.callee} takes a mutation. Delete ` +
              `\`${fix.callee}(${local})\` and call \`${local}()\` directly where you called its result`
            : `${at}${fix.callee} takes a Router action. Write ` +
              `\`const ${local}Action = action(${local});\` at module level (import \`action\` from ` +
              `"@solidjs/router"), then \`${fix.callee}(${local}Action)\` in place of ` +
              `\`${fix.callee}(${local})\`. Wrap each ` +
              `server function you pass to ${fix.callee} the same way`
          : fix.kind === "read"
            ? `${at}a page reads server data through a Router query. ` +
              (fix.declare === "get"
                ? `Declare it in ${params.declaringPath} as ${declaration}. `
                : fix.declare === "move"
                  ? `Move it out of ${params.declaringPath} into a new module without a module-level ` +
                    `"use server", declare it there as ${declaration}, and import it into ` +
                    `${params.path} from that module. `
                  : "") +
              `Write \`const ${local}Query = query(${local}, ${JSON.stringify(fn)});\` at module level ` +
              '(import `query` from "@solidjs/router"), then replace ' +
              (fix.memo || fix.statement === undefined
                ? `\`${fix.callee}(${local})\` with \`${memo}\``
                : `\`${fix.statement.text}\` with \`${fix.statement.head} = ${memo}\``) +
              (fix.memo
                ? ""
                : `, and import \`createMemo\` from "solid-js" in place of \`${fix.callee}\` from ` +
                  `"${fix.package}" (Solid 2 has no ${fix.callee}; createMemo returns the accessor itself)`)
            : `${NATIVE_SERVER_FUNCTION_VALUE_CODE}: server function ${name} ` +
              `(${params.declaringPath}) is used as a value at ${params.path}:${params.start}; client code ` +
              "gets a server reference only for a direct call or a Router action source. Call it directly " +
              `(\`() => ${params.name}()\` in place of \`${params.name}\`), or name it directly as a ` +
              `Router source: \`action(${params.name}, key)\`, or \`query(${params.name}, key)\` in its own ` +
              "module (a query source from another module is declared there as " +
              `\`export const ${params.name} = GET(async () => { "use server"; ... })\`)`,
    );
    this.name = "NativeServerFunctionValueError";
    this.code =
      params.reason === "server-value"
        ? NATIVE_SERVER_MODULE_VALUE_CODE
        : NATIVE_SERVER_FUNCTION_VALUE_CODE;
    this.params = freeze({ ...params });
    this.repair = freeze({
      id:
        params.reason === "server-value"
          ? "move-value-out-of-server-module"
          : "call-server-function-directly",
      params: this.params,
    });
  }
}

/** Initializers that never evaluate to a function. */
const NON_CALLABLE_INITIALIZERS = new Set([
  "NumLit",
  "StrLit",
  "BoolLit",
  "NullLit",
  "TemplateLit",
  "ObjectLit",
  "ArrayLit",
  "Unary",
  "Binary",
]);

/** A `server-export` `const` whose initializer (through `as`/`!`) is never a function. */
function isServerValue(view: NativeFactsViewV1, serverFunction: NativeServerFunctionSite): boolean {
  const module = view.moduleAt(serverFunction.path);
  const node = module === undefined ? undefined : nodeAtPath(module, serverFunction.occurrence);
  if (node === undefined || !VarDecl.is(node)) return false;
  let value = VarDecl.init(node);
  while (value !== undefined && (AsExpr.is(value) || NonNull.is(value))) {
    value = AsExpr.is(value) ? AsExpr.operand(value) : NonNull.operand(value);
  }
  return value !== undefined && NON_CALLABLE_INITIALIZERS.has(value.kind);
}

/**
 * Refuse a client value use of a named server function that no admitted binding names. A use
 * inside a server function, a `"use server"` module or a top-level function or class helper reached
 * only from server function bodies (KST_SERVER_FUNCTION_INVALID placement) stays on the server, and a Router `query`/`action` source
 * argument is rewritten by its own projection; every other use reaches emitted client code as the
 * function's binding.
 */
export function refuseUnboundServerFunctionValuesV1(input: {
  readonly plan: Pick<NativeServerReferencePlan, "view" | "functions">;
  readonly bindings: readonly NativeServerReferenceBinding[];
  /**
   * The complete project's normalized files and declaration index (its view is `plan.view`), read
   * only for a use outside server code: its span and the project-wide server-only helper placement.
   */
  readonly project: () => {
    readonly files: readonly NormFile[];
    readonly declarationIndex: DeclIndex;
  };
}): void {
  const { view } = input.plan;
  const bound = new Set(input.bindings.map((row) => exportKey(row.modulePath, row.exportName)));
  const dark = new Map<string, NativeServerFunctionSite>();
  const darkPaths = new Set<string>();
  for (const row of input.plan.functions) {
    if (row.form !== "named" || row.name === null || bound.has(exportKey(row.path, row.name)))
      continue;
    dark.set(row.key, row);
    darkPaths.add(row.path);
  }
  if (dark.size === 0) return;
  // A use resolves to its declaration by reading the declaring module, so only the modules
  // declaring a dark function and their reference readers can name one.
  const candidates = new Set(darkPaths);
  for (const path of darkPaths)
    for (const reader of view.referenceReaders(path)) candidates.add(reader);
  let project: ReturnType<typeof input.project> | undefined;
  let serverOnlyHelper: ((path: string, name: string) => boolean) | undefined;
  for (const path of [...candidates].sort(canonicalBytewiseCompare)) {
    const module = view.moduleAt(path);
    if (module === undefined || (Module.is(module) && Module.serverDirective(module))) continue;
    let local: readonly (readonly number[])[] | undefined;
    for (const reference of view.references(path)) {
      const value = reference.value;
      if (value.kind !== "decl" || !darkPaths.has(value.key.modulePath)) continue;
      const serverFunction = dark.get(nativeTargetKeyV1(value));
      if (serverFunction === undefined) continue;
      local ??= [
        ...view.serverFunctions(path).map((row) => row.occurrence),
        ...view
          .argumentSites(path)
          .filter((site) => site.role === "server-callable")
          .map((site) => site.occurrence),
      ];
      if (local.some((at) => isPrefix(at, reference.occurrence))) continue;
      project ??= input.project();
      const helper = helperDeclarationAtV1(module, reference.occurrence);
      if (
        helper !== undefined &&
        (serverOnlyHelper ??= serverOnlyHelperOfV1(
          project.files.map((row) => ({ path: row.path, module: row.nf, imports: row.imports })),
          project.declarationIndex,
        ))(path, helper)
      )
        continue;
      const file = project.files.find((row) => row.path === path);
      const span =
        file === undefined ? undefined : nativeNearestSpanOfV1(file, reference.occurrence);
      throw new NativeServerFunctionValueError(
        {
          reason: isServerValue(view, serverFunction) ? "server-value" : "function-value",
          name: serverFunction.name!,
          declaringPath: serverFunction.path,
          path,
          start: span?.start ?? 0,
          end: span?.end ?? 0,
        },
        valueUseFixOf(view, path, module, reference.occurrence, reference.name, serverFunction),
      );
    }
  }
}

/** Readers whose argument is a server read: solid-js's `createMemo`, and Solid 1's others. */
const REACTIVE_READERS = new Set(["createMemo", "createResource", "createAsync"]);
const READER_PACKAGES = new Set(["solid-js", "@solidjs/router"]);

/**
 * The fix for a value use at `occurrence` of `path`: the only argument of a call whose callee
 * resolves to `@solidjs/router`'s `useAction` or a reactive reader; else the generic fix. Read
 * only on the refusal path.
 */
function valueUseFixOf(
  view: NativeFactsViewV1,
  path: string,
  module: NormNode,
  occurrence: readonly number[],
  /** The argument's name as authored: an import alias, or the function's own name. */
  argument: string,
  serverFunction: NativeServerFunctionSite,
): NativeServerFunctionValueFix {
  const generic = { kind: "generic" } as const;
  const callAt = occurrence.slice(0, -1);
  const call = nodeAtPath(module, callAt);
  if (
    call === undefined ||
    !Call.is(call) ||
    Call.argCount(call) !== 1 ||
    Call.typeArgCount(call) !== 0 ||
    occurrence.at(-1) !== Call.argSlot(call, 0)
  )
    return generic;
  const calleeKey = [...callAt, Call.slots.callee].join(".");
  const callee = view.references(path).find((row) => row.occurrence.join(".") === calleeKey);
  const value = callee?.value;
  if (callee === undefined || value?.kind !== "package" || !READER_PACKAGES.has(value.package))
    return generic;
  const definition = view.moduleAt(serverFunction.path);
  const node =
    definition === undefined ? undefined : nodeAtPath(definition, serverFunction.occurrence);
  const isGet = node !== undefined && isGetServerFunction(node);
  if (value.export === "useAction" && value.package === "@solidjs/router")
    return { kind: "use-action", callee: callee.name, argument, get: isGet };
  if (!REACTIVE_READERS.has(value.export)) return generic;
  // `const rows = reader(f)` or `const [rows] = reader(f)`, quoted only when exact.
  const declaration = nodeAtPath(module, callAt.slice(0, -1));
  const declared =
    declaration !== undefined &&
    VarDecl.is(declaration) &&
    callAt.at(-1) === VarDecl.slots.init &&
    VarDecl.type(declaration) === undefined
      ? VarDecl.target(declaration)
      : undefined;
  const pattern = declared !== undefined && ArrayPattern.is(declared);
  const target =
    declared !== undefined && ArrayPattern.is(declared)
      ? ArrayPattern.elementCount(declared) === 1
        ? ArrayPattern.element(declared, 0)
        : undefined
      : declared;
  const statement =
    declaration !== undefined && VarDecl.is(declaration) && target !== undefined && Ident.is(target)
      ? {
          text:
            `${VarDecl.declKind(declaration)} ${pattern ? `[${Ident.name(target)}]` : Ident.name(target)}` +
            ` = ${callee.name}(${argument})`,
          head: `${VarDecl.declKind(declaration)} ${Ident.name(target)}`,
        }
      : undefined;
  return {
    kind: "read",
    callee: callee.name,
    argument,
    package: value.package,
    memo: value.export === "createMemo",
    statement,
    declare:
      definition !== undefined && Module.is(definition) && Module.serverDirective(definition)
        ? "move"
        : isGet || serverFunction.path === path
          ? "none"
          : "get",
  };
}

function isPrefix(prefix: readonly number[], path: readonly number[]): boolean {
  if (prefix.length > path.length) return false;
  for (let index = 0; index < prefix.length; index += 1)
    if (prefix[index] !== path[index]) return false;
  return true;
}

function exactOperationFor(
  project: DerivedProject,
  operations: readonly ServerOperationArtifactRow[],
  serverFunction: NativeServerFunctionSite,
): ServerOperationArtifactRow {
  if (serverFunction.name === null) return refuse("inline server source reached T3A");
  const file = project.files.find((candidate) => candidate.path === serverFunction.path);
  const declaration =
    file?.module.serverFunctionNodes.get(serverFunction.name) ??
    file?.module.serverTierFnNodes.get(serverFunction.name);
  if (declaration === undefined) {
    return refuse(
      `T2 declaration ${JSON.stringify([serverFunction.path, serverFunction.name])} has no NF correspondence`,
    );
  }
  // Equal declarations in two modules share a content id; the row's source path tells them apart.
  const matches = operations.filter(
    (row) =>
      row.declarationId === declaration.id &&
      serverOperationSourcePathV1(row) === serverFunction.path,
  );
  if (matches.length !== 1) {
    return refuse(
      `NF declaration ${JSON.stringify(declaration.id)} has ${matches.length} canonical operation rows`,
    );
  }
  const operation = matches[0]!;
  const admitted = validateCallableContract(operation.contract);
  if (
    !admitted.ok ||
    admitted.contract.callableId !== operation.callableId ||
    admitted.contract.version !== operation.operationVersion
  ) {
    return refuse(
      `operation ${JSON.stringify(operation.callableId)} lost its canonical contract join`,
    );
  }
  return operation;
}

async function exactInlineOperationFor(
  project: DerivedProject,
  operations: readonly ServerOperationArtifactRow[],
  serverFunction: NativeServerFunctionSite,
): Promise<ServerOperationArtifactRow> {
  const file = project.files.find((candidate) => candidate.path === serverFunction.path);
  const occurrence = serverFunction.occurrence.join(".");
  const sites =
    file === undefined
      ? []
      : inlineServerFunctionSitesOf(file.module.nf, file.path).filter(
          (site) => site.nodePath.join(".") === occurrence,
        );
  if (sites.length !== 1) {
    return refuse(
      `inline directive ${JSON.stringify([serverFunction.path, occurrence])} has ${sites.length} exact NF sites`,
    );
  }
  const callableId = nativeDirectiveFunctionId(sites[0]!.subject);
  const matches = operations.filter(
    (row) => row.callableId === callableId && row.declarationId === sites[0]!.declarationId,
  );
  if (matches.length !== 1) {
    return refuse(
      `inline NF site ${JSON.stringify(sites[0]!.subject)} has ${matches.length} canonical operation rows`,
    );
  }
  return matches[0]!;
}

export async function projectNativeServerReferences(input: {
  readonly plan: NativeServerReferencePlan;
  readonly project: DerivedProject;
  readonly operations: readonly ServerOperationArtifactRow[];
  readonly pins: ArtifactPins;
}): Promise<NativeServerReferenceProjection> {
  const pins = freeze({
    programId: input.pins.programId,
    activationId: input.pins.activationId,
  });
  if (!serverOperationRowsDerivedUnderV1(input.operations, pins)) {
    return refuse("operation rows are not a roster derived under these pins");
  }
  const references: NativeServerReferenceRecord[] = [];
  const bindings: NativeServerReferenceBinding[] = [];
  const occurrences: NativeServerReferenceOccurrence[] = [];
  const seenCallable = new Set<string>();
  const seenBinding = new Set<string>();
  const appendOperationReference = async (
    operation: ServerOperationArtifactRow,
    modulePath: string,
    exportName: string,
    projectedBindings: (serverReferenceId: string) => readonly NativeServerReferenceBinding[],
  ): Promise<void> => {
    if (seenCallable.has(operation.callableId)) {
      return refuse(`duplicate operation callable ${JSON.stringify(operation.callableId)}`);
    }
    seenCallable.add(operation.callableId);
    const serverReferenceId = nativeServerReferenceIdOf({
      callableId: operation.callableId,
      callableVersion: operation.operationVersion,
      transport: "operation",
      activationId: pins.activationId,
    });
    references.push(
      freeze({
        serverReferenceId,
        transport: "operation",
        callableId: operation.callableId,
        declarationId: operation.declarationId,
        callableVersion: operation.operationVersion,
        modulePath,
        exportName,
      }),
    );
    for (const binding of projectedBindings(serverReferenceId)) {
      const key = exportKey(binding.modulePath, binding.exportName);
      if (seenBinding.has(key)) return refuse(`duplicate projected binding ${JSON.stringify(key)}`);
      seenBinding.add(key);
      bindings.push(binding);
    }
    occurrences.push(
      freeze({
        declarationId: operation.declarationId,
        ownerId: serverReferenceId,
        occurrence: operation.declarationId,
        callableId: operation.callableId,
        operationVersion: operation.operationVersion,
      }),
    );
  };

  for (const serverFunction of input.plan.named) {
    const operation = exactOperationFor(input.project, input.operations, serverFunction);
    await appendOperationReference(
      operation,
      serverFunction.path,
      serverFunction.name ?? refuse("inline server source reached T3A"),
      (serverReferenceId) => nativeServerFunctionBindingsV1(serverFunction, serverReferenceId),
    );
  }

  for (const serverFunction of input.plan.inline) {
    const operation = await exactInlineOperationFor(
      input.project,
      input.operations,
      serverFunction,
    );
    const exportName = nativeDirectiveBindingName(operation.callableId);
    await appendOperationReference(
      operation,
      serverFunction.path,
      exportName,
      (serverReferenceId) => [
        freeze({
          modulePath: serverFunction.path,
          exportName,
          serverReferenceId,
        }),
      ],
    );
  }

  references.sort(
    (left, right) =>
      canonicalBytewiseCompare(left.callableId, right.callableId) ||
      canonicalBytewiseCompare(left.modulePath, right.modulePath) ||
      canonicalBytewiseCompare(left.exportName, right.exportName),
  );
  bindings.sort(
    (left, right) =>
      canonicalBytewiseCompare(left.modulePath, right.modulePath) ||
      canonicalBytewiseCompare(left.exportName, right.exportName),
  );
  occurrences.sort((left, right) => canonicalBytewiseCompare(left.ownerId, right.ownerId));
  return freeze({
    pins,
    references: Object.freeze(references),
    bindings: Object.freeze(bindings),
    occurrences: Object.freeze(occurrences),
  });
}
