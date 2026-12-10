/**
 * Call-time capability envelope. A route receives ordinary frozen roots for
 * exactly its imported roster; uncovered reach throws KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS (`sync-declaration`)
 * at the call, not on GET. Field-granular write content is `validate()`, not this
 * constructor. Native compiled Drizzle is the named `db.query` capability port.
 */

import { type CapabilityImport, type EffectEdge, type Signature } from "@karst/nf-effects";

export const NARROW_DENIED_CODE = "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS" as const;

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface NarrowCtxOptions {
  /** When present, only these import-roster roots are materialized. */
  readonly capabilityImports?: readonly CapabilityImport[];
}

export interface CapabilityDenial {
  readonly code: typeof NARROW_DENIED_CODE;
  readonly fault: "user";
  readonly message: string;
  readonly repair: {
    readonly id: "sync-declaration";
    readonly params: { readonly add: string[]; readonly remove: string[] };
  };
}

/**
 * A denied reach. It is an Error (stack kept for coded diagnostics) *and*
 * diagnostic-shaped ({code, fault, repair}).
 */
export class CapabilityDeniedError extends Error implements CapabilityDenial {
  readonly code = NARROW_DENIED_CODE;
  readonly fault = "user" as const;
  readonly repair: CapabilityDenial["repair"];

  constructor(reach: string, missing: string | null) {
    super(`${NARROW_DENIED_CODE}: capability access ${reach} is outside the declared envelope`);
    this.name = "CapabilityDeniedError";
    this.repair = {
      id: "sync-declaration",
      params: { add: missing ? [missing] : [], remove: [] },
    };
  }
}

interface AllowMap {
  full: boolean; // ctx.* envelope — total authority
  dataPaths: string[][]; // ctx-relative paths for me/env/calls, e.g. ["me","id"], ["email","send"]
}

function freezeOwn<T extends object>(value: T): T {
  return Object.freeze(value);
}

/** Build the allow-map from the Signature once, at wrap time. */
function buildAllowMap(sig: Signature): AllowMap {
  const map: AllowMap = { full: false, dataPaths: [] };
  for (const edge of sig.effects) {
    classifyEdge(edge, map);
  }
  return map;
}

function classifyEdge(edge: EffectEdge, map: AllowMap): void {
  const { kind, subject } = edge;
  if (kind === "calls") {
    map.dataPaths.push(subject.split(".")); // "email.send" → ["email","send"]
    return;
  }
  // reads | writes
  if (subject === "ctx.*") {
    map.full = true;
    return;
  }
  if (subject === "db.*" || subject.startsWith("module:")) return;
  if (subject.startsWith("ctx.")) {
    map.dataPaths.push(subject.slice("ctx.".length).split(".")); // "ctx.me.id" → ["me","id"]
    return;
  }
  if (subject.startsWith("env.")) {
    map.dataPaths.push(subject.split(".")); // "env.API_URL" → ["env","API_URL"]
    return;
  }
  if (subject.endsWith(".*")) {
    map.dataPaths.push(subject.slice(0, -2).split(".")); // non-db escape prefix → subtree cap
    return;
  }
  // Entity subjects (e.g. `Task`) grant no ambient ctx root.
}

/** Wrap a non-db ctx subtree (me / env / external caps) by allowed path. */
function wrapPath(real: unknown, prefix: string[], paths: string[][]): unknown {
  // Whole-subtree grant: an allowed path at (or above) this node means the node
  // and everything below it is declared reach — return the raw value. This is
  // what makes a bare `reads ctx.me` (path ["me"]) grant ctx.me.id instead of
  // hiding every child.
  if (paths.some((p) => isPrefix(p, prefix))) return real;

  const value = (real ?? {}) as Record<string, unknown>;
  const shadow: Record<string, unknown> = Object.create(null);
  const segs = new Set<string>();
  for (const p of paths) {
    if (isStrictPrefix(prefix, p)) segs.add(p[prefix.length]!);
  }
  for (const seg of segs) {
    shadow[seg] = wrapPath(value[seg], [...prefix, seg], paths);
  }
  return freezeOwn(shadow);
}

/** a ⊑ b: `a` is a prefix of `b` ("*" segment matches anything). */
function isPrefix(a: string[], b: readonly string[]): boolean {
  if (a.length > b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== "*" && a[i] !== b[i]) return false;
  return true;
}
function isStrictPrefix(a: string[], b: string[]): boolean {
  return a.length < b.length && isPrefix(a, b);
}

function rosterRoots(imports: readonly CapabilityImport[] | undefined): Set<string> | undefined {
  if (imports === undefined) return undefined;
  const roots = new Set<string>();
  for (const binding of imports) {
    if (binding.path.length > 0) roots.add(binding.path[0]!);
  }
  return roots;
}

/**
 * True when some import path is a prefix of `path` (e.g. `["db"]` covers
 * `["db","query"]`). An empty roster covers nothing.
 */
export function capabilityImportCoversPath(
  path: readonly string[],
  imports: readonly CapabilityImport[] | undefined,
): boolean {
  if (path.length === 0) return false;
  for (const binding of imports ?? []) {
    if (binding.path.length === 0) continue;
    if (isPrefix([...binding.path], path)) return true;
  }
  return false;
}

/** Roster gate: an undeclared root never reaches storage, `me`, or DB. */
export function assertCapabilityImportPath(
  path: readonly string[],
  imports: readonly CapabilityImport[] | undefined,
): void {
  if (capabilityImportCoversPath(path, imports)) return;
  const reach = path.length === 0 ? "ctx" : `ctx.${path.join(".")}`;
  throw new CapabilityDeniedError(reach, null);
}

/**
 * Envelope gate used at CALL time. Denied GET is absent/undefined on the
 * constructed object; this throws KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS with typed repair when a path is
 * actually invoked.
 */
export function assertCapabilityEnvelopePath(path: readonly string[], sig: Signature): void {
  if (path.length === 0) throw new CapabilityDeniedError("ctx", null);
  for (const part of path) {
    if (RESERVED_KEYS.has(part)) {
      throw new CapabilityDeniedError(`ctx.${path.join(".")}`, null);
    }
  }
  // Native `db.query` has its own authorizeModuleDatabaseQuery chokepoint.
  // No other ambient database root is constructed or callable.
  if (path[0] === "db") {
    if (path.length === 2 && path[1] === "query") return;
    throw new CapabilityDeniedError(`ctx.${path.join(".")}`, null);
  }

  const map = buildAllowMap(sig);
  if (map.full) return;

  if (map.dataPaths.some((p) => isPrefix(p, path) || isPrefix([...path], p))) return;
  throw new CapabilityDeniedError(`ctx.${path.join(".")}`, null);
}

/**
 * Build an ordinary frozen capability root so that CALL is permitted iff `sig`
 * covers it. Uncovered properties are absent, not GET-trapped.
 *
 * When `capabilityImports` is provided, only those roster roots are attached —
 * an empty roster yields an empty object even if the raw host root is fat.
 * Database is never copied onto the constructed object.
 */
export function narrowCtx<T extends object>(ctx: T, sig: Signature, options?: NarrowCtxOptions): T {
  const map = buildAllowMap(sig);
  const real = ctx as Record<string, unknown>;
  const allowedRoots = rosterRoots(options?.capabilityImports);

  if (allowedRoots !== undefined && allowedRoots.size === 0) {
    return freezeOwn(Object.create(null)) as T;
  }

  const includeRoot = (root: string): boolean =>
    root !== "db" && (allowedRoots === undefined || allowedRoots.has(root));

  const roots = new Set<string>();
  for (const p of map.dataPaths) roots.add(p[0]!);

  const shadow: Record<string, unknown> = Object.create(null);

  if (map.full) {
    for (const key of Object.keys(real)) {
      if (!includeRoot(key)) continue;
      if (shadow[key] === undefined) shadow[key] = real[key];
    }
    return freezeOwn(shadow) as T;
  }

  for (const root of roots) {
    if (!includeRoot(root)) continue;
    shadow[root] = wrapPath(real[root], [root], map.dataPaths);
  }

  return freezeOwn(shadow) as T;
}
