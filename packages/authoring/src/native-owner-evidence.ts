/**
 * Native evidence of current owners, read from the native-fact view. Owner preparation asks here
 * whether a module touches server or Router-native authority, and which modules its native uses
 * name.
 */
import {
  nativeFactsViewV1,
  sameNativeTargetV1,
  type NativeFactsProjectV1,
  type NativeFactsViewV1,
  type NativeTargetV1,
} from "@karst/nf-transform";

/** Whether any module of `project` declares a server function. */
export function projectDeclaresServerFunctionsV1(project: NativeFactsProjectV1): boolean {
  const view = nativeFactsViewV1(project);
  return project.files.some((file) => view.serverFunctions(file.path).length > 0);
}

/** The module a declaration or site target lies in; undefined for any other target. */
export function nativeTargetModuleV1(target: NativeTargetV1): string | undefined {
  return target.kind === "decl"
    ? target.key.modulePath
    : target.kind === "site"
      ? target.path
      : undefined;
}

const SERVER_FUNCTION_TARGETS = new WeakMap<
  NativeFactsViewV1,
  Map<string, readonly NativeTargetV1[]>
>();

/** Whether `target` names a server function. */
export function isNativeServerFunctionTargetV1(
  view: NativeFactsViewV1,
  target: NativeTargetV1,
): boolean {
  const path = nativeTargetModuleV1(target);
  if (path === undefined) return false;
  let byPath = SERVER_FUNCTION_TARGETS.get(view);
  if (byPath === undefined) SERVER_FUNCTION_TARGETS.set(view, (byPath = new Map()));
  let targets = byPath.get(path);
  if (targets === undefined) {
    targets = view.serverFunctions(path).map((row) => view.targetAt(path, row.occurrence));
    byPath.set(path, targets);
  }
  return targets.some((row) => sameNativeTargetV1(row, target));
}

/** Modules of the server functions the calls of `path` name. */
export function nativeServerCallTargetsV1(
  view: NativeFactsViewV1,
  path: string,
): readonly string[] {
  const targets = new Set<string>();
  for (const call of view.calls(path)) {
    if (call.edge !== null && isNativeServerFunctionTargetV1(view, call.edge.target)) {
      targets.add(nativeTargetModuleV1(call.edge.target)!);
    }
  }
  return [...targets];
}

/**
 * Whether `path` declares a server function or a `"use server"` directive, calls a server function,
 * or calls a Router query or another Router-native or Solid `action` export.
 */
export function nativeServerOrDataCallsAtV1(view: NativeFactsViewV1, path: string): boolean {
  return (
    view.serverFunctions(path).length > 0 ||
    view.directives(path).length > 0 ||
    view.calls(path).some((call) => call.native !== null && call.native.kind !== "unmanaged") ||
    nativeServerCallTargetsV1(view, path).length > 0
  );
}

/**
 * Modules named by the call edges and value uses of `path`, and with `argumentSites` by its native
 * argument sites. These seed and close an owner's server graph.
 */
export function nativeTargetModulesAtV1(
  view: NativeFactsViewV1,
  path: string,
  argumentSites: boolean,
): readonly string[] {
  const targets = new Set<string>();
  const add = (target: NativeTargetV1): void => {
    const module = nativeTargetModuleV1(target);
    if (module !== undefined) targets.add(module);
  };
  for (const call of view.calls(path)) if (call.edge !== null) add(call.edge.target);
  for (const reference of view.references(path)) add(reference.value);
  if (argumentSites) for (const site of view.argumentSites(path)) add(site.target);
  return [...targets];
}

/**
 * Modules declaring the server sources of the Router queries `path` declares. A query's census
 * row (its ids, version and source authority) is minted from that source's declaration, so every
 * owner verifying a query of `path` needs them.
 */
export function nativeQuerySourceModulesV1(
  view: NativeFactsViewV1,
  path: string,
): readonly string[] {
  const queryCalls = new Set(
    view
      .calls(path)
      .flatMap((call) => (call.native?.kind === "query" ? [call.occurrence.join(".")] : [])),
  );
  const modules = new Set<string>();
  for (const site of view.argumentSites(path)) {
    const module =
      site.role === "server-callable" && queryCalls.has(site.call.join("."))
        ? nativeTargetModuleV1(site.target)
        : undefined;
    if (module !== undefined) modules.add(module);
  }
  return [...modules];
}

/** Router query, action, route and server-function evidence of the modules at `paths`. */
export interface NativeDataEvidenceV1 {
  /** A Router `query(...)` call. */
  readonly queries: boolean;
  /** A Router action member, a call of a Router action, or a Router `action(...)` declaration. */
  readonly actions: boolean;
  /** A route position. */
  readonly routes: boolean;
  readonly serverFunctions: boolean;
}

export function nativeDataEvidenceV1(
  view: NativeFactsViewV1,
  paths: readonly string[],
): NativeDataEvidenceV1 {
  const calls = paths.flatMap((path) => view.calls(path));
  return Object.freeze({
    queries: calls.some((call) => call.native?.kind === "query"),
    actions:
      paths.some((path) => view.actionMembers(path).length > 0) ||
      calls.some(
        (call) =>
          call.edge?.kind === "action-call" ||
          (call.native?.kind === "native" &&
            call.native.package === "@solidjs/router" &&
            call.native.export === "action" &&
            call.native.declaration),
      ),
    routes: paths.some((path) => view.anchoredRoutes(path).length > 0),
    serverFunctions: paths.some((path) => view.serverFunctions(path).length > 0),
  });
}
