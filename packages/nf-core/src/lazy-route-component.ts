import { declarationLocalNames, moduleStatements, type DeclNode } from "./decl-index";
import {
  Arrow,
  Call,
  DynamicImport,
  ObjectLit,
  ParamList,
  Prop,
  StrLit,
} from "./generated/nodes.gen";
import { unwrapAsExpr } from "./node";
import { isProjectSpecifier, resolveProjectSpecifier } from "./project-path";
import {
  resolveExportV1,
  type ResolutionCacheV1,
  type ResolutionProjectV1,
} from "./value-resolution";

/**
 * A route row's `lazy(...)` component. `read`: `lazy(() => import("<project specifier>"))`, with
 * no options or `{}`, names the module's `default` export, and
 * `lazy(() => import("<…>"), { export: "<literal>" })` the named one; Karst loads that page with
 * the app, as `component: Page` with a static import. `unread`: any other call of `lazy`
 * (`.then((m) => ({ default: m.X }))`, a computed or package specifier, a non-literal option).
 * The route facts read a `read` call only where the server copy omits it
 * (`lazyRouteRowV1`).
 */
export type LazyRouteComponentV1 =
  | Readonly<{ kind: "read"; specifier: string; exportName: string }>
  | Readonly<{ kind: "unread" }>;

const UNREAD: LazyRouteComponentV1 = Object.freeze({ kind: "unread" });

/**
 * What a route value `node` loads when it is a call of `solid-js`'s `lazy`; undefined for any other
 * node. `isSolidLazy` decides whether a call's callee is that export, imported once and not
 * shadowed; the caller knows the module's bindings.
 */
export function lazyRouteComponentV1(
  node: DeclNode,
  isSolidLazy: (callee: DeclNode) => boolean,
): LazyRouteComponentV1 | undefined {
  const call = unwrapAsExpr(node);
  if (!Call.is(call) || !isSolidLazy(Call.callee(call))) return undefined;
  const count = Call.argCount(call);
  if (count !== 1 && count !== 2) return UNREAD;
  const loader = unwrapAsExpr(Call.arg(call, 0));
  if (!Arrow.is(loader) || Arrow.async(loader) || ParamList.paramCount(Arrow.params(loader)) !== 0)
    return UNREAD;
  const body = Arrow.body(loader) as DeclNode;
  if (!DynamicImport.is(body)) return UNREAD;
  const specifier = DynamicImport.specifier(body);
  if (!StrLit.is(specifier) || !isProjectSpecifier(StrLit.value(specifier))) return UNREAD;
  let exportName = "default";
  if (count === 2) {
    const options = unwrapAsExpr(Call.arg(call, 1));
    if (!ObjectLit.is(options) || ObjectLit.propertyCount(options) > 1) return UNREAD;
    if (ObjectLit.propertyCount(options) === 0)
      return Object.freeze({ kind: "read", specifier: StrLit.value(specifier), exportName });
    const property = ObjectLit.property(options, 0);
    if (!Prop.is(property) || Prop.key(property) !== "export") return UNREAD;
    const value = unwrapAsExpr(Prop.value(property));
    if (!StrLit.is(value)) return UNREAD;
    exportName = StrLit.value(value);
  }
  return Object.freeze({ kind: "read", specifier: StrLit.value(specifier), exportName });
}

/**
 * The component slot (`<path>#<name>`) a `read` lazy row of module `from` loads: the module-level
 * declaration its target module exports, resolved as the route facts resolve it
 * (`resolveExportV1`, through re-exports), so the Router tree's construction closure and the client
 * compiler's component swap name the slot the facts' component does. Undefined when the specifier
 * or the export names none.
 */
export function lazyRouteTargetSlotV1(
  project: ResolutionProjectV1,
  from: string,
  lazy: Readonly<{ specifier: string; exportName: string }>,
  cache: ResolutionCacheV1,
): string | undefined {
  const target = resolveProjectSpecifier(from, lazy.specifier, {
    has: (path) => project.moduleAt(path) !== undefined,
  });
  if (target.kind !== "resolved") return undefined;
  const value = resolveExportV1(project, target.path, lazy.exportName, { cache }).value;
  if (value.kind !== "node" || value.occurrence.length !== 1) return undefined;
  const module = project.moduleAt(value.path);
  const statement =
    module === undefined ? undefined : moduleStatements(module)[value.occurrence[0]!];
  const names = statement === undefined ? [] : declarationLocalNames(statement);
  return names.length === 1 ? `${value.path}#${names[0]!}` : undefined;
}
