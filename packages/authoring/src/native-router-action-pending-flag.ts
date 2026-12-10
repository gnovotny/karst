/**
 * Router action pending flags held by the action's transition (KST_ACTION_PENDING_SIGNAL_UNSUPPORTED).
 *
 * A Router action runs as a Solid transition that holds every ordinary signal write made in the
 * same synchronous tick as its call until the action settles. A `createSignal` boolean set to
 * `true` just before the call and back to `false` after it is therefore never visible while the
 * action is pending, so a control guarded by it cannot block a second submission.
 *
 * The rule reads the action census's imperative `call` rows, the native-fact view's references
 * and owners, and NF. It parses no source text; the authored text is read only for the line and
 * column of the refusal. It visits nothing in a module without such a call row.
 */
import {
  nativeNearestSpanOfV1,
  sameNativeTargetV1,
  type NativeFactsViewV1,
  type NativeReferenceV1,
  type NormFile,
  type ProjectSource,
} from "@karst/nf-transform";
import { nodeAtPath, someChild, STMT_KINDS, type NormKind, type NormNode } from "@karst/nf-core";
import {
  ArrayPattern,
  Arrow,
  Await,
  Block,
  BoolLit,
  Break,
  Call,
  Cond,
  Continue,
  ExprStmt,
  ForOf,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  Ident,
  If,
  Logical,
  Member,
  Return,
  Spread,
  Throw,
  Try,
  VarDecl,
  Yield,
} from "@karst/nf-core/nodes";

import { nativeOccurrenceIndices } from "./native-compile-provenance";
import {
  nativeSourceLineAndColumnV1,
  type NativeRouterActionCensus,
  type RouterActionCallUseSite,
} from "./native-router-action-census";

const NATIVE_ROUTER_ACTION_PENDING_FLAG_CODE = "KST_ACTION_PENDING_SIGNAL_UNSUPPORTED" as const;

type Occ = readonly number[];

interface NativeRouterActionPendingFlagParams {
  readonly path: string;
  /** The Set call `setter(true)`. */
  readonly start: number;
  readonly end: number;
  readonly setter: string;
  readonly getter: string;
  /** The flag's `const [getter, setter] = createSignal(...)` declaration. */
  readonly declaration: { readonly start: number; readonly end: number };
  /** The Router action call the Set shares a tick with. */
  readonly call: { readonly start: number; readonly end: number };
}

/** A `createSignal` flag set around a Router action call in one tick: the flag never shows. */
class NativeRouterActionPendingFlagError extends Error {
  readonly code = NATIVE_ROUTER_ACTION_PENDING_FLAG_CODE;
  readonly fault = "user" as const;
  readonly params: Readonly<NativeRouterActionPendingFlagParams>;
  readonly repair: Readonly<{
    id: "use-create-optimistic";
    params: NativeRouterActionPendingFlagError["params"];
  }>;

  constructor(input: {
    readonly params: NativeRouterActionPendingFlagParams;
    /** The call's callee as authored, when it is a name or `name.member`. */
    readonly callee: string | null;
    /** The helper whose callback makes the call, when the Set is in that helper. */
    readonly helper: string | null;
    readonly position: { readonly line: number; readonly column: number };
  }) {
    const { setter, getter, path } = input.params;
    super(
      `${NATIVE_ROUTER_ACTION_PENDING_FLAG_CODE}: ${setter}(true) runs in the same tick as the ` +
        `Router action call${input.callee === null ? "" : ` ${input.callee}(...)`} at ${path}:${input.position.line}:${input.position.column}` +
        `${input.helper === null ? "" : ` (through the callback passed to ${input.helper}(...))`}, ` +
        "so the action's transition holds it until the action settles: " +
        `${getter}() stays false while the action is pending. Declare ${getter} with ` +
        "createOptimistic(false) (import it from solid-js); it shows at once and reverts when the " +
        `action settles. ${setter}(false) may stay.`,
    );
    this.name = "NativeRouterActionPendingFlagError";
    const params = Object.freeze({
      ...input.params,
      declaration: Object.freeze({ ...input.params.declaration }),
      call: Object.freeze({ ...input.params.call }),
    });
    this.params = params;
    this.repair = Object.freeze({ id: "use-create-optimistic", params });
  }
}

const sameOccurrence = (left: Occ, right: Occ): boolean =>
  left.length === right.length && left.every((step, index) => right[index] === step);

function within(occurrence: Occ, ancestor: Occ): boolean {
  return (
    occurrence.length > ancestor.length &&
    ancestor.every((step, index) => occurrence[index] === step)
  );
}

/** Whether `node` can end or suspend the tick: `await`, `yield`, `return`, `throw`, `break`, `continue`. */
function leavesTick(node: NormNode): boolean {
  if (FunctionLike.is(node)) return false;
  if (
    Await.is(node) ||
    Yield.is(node) ||
    Return.is(node) ||
    Throw.is(node) ||
    Break.is(node) ||
    Continue.is(node) ||
    (ForOf.is(node) && ForOf.await(node))
  )
    return true;
  return someChild(node, leavesTick);
}

/**
 * Whether the call at `call` runs in the same tick as the statement at `set`, reached in
 * straight-line order: through later statements of `set`'s list, into `try` and plain blocks,
 * `if` tests and expression operands, passing nothing that leaves the tick, no branch body, no
 * `&&`/`||`/`??` right operand, no `?:` arm and no nested function.
 */
function reaches(nf: NormNode, set: Occ, call: Occ): boolean {
  const list = set.slice(0, -1);
  if (!within(call, list)) return false;
  const block = nodeAtPath(nf, list);
  const from = set.at(-1)!;
  const to = call[list.length]!;
  if (block === undefined || !Block.is(block) || to <= from) return false;
  if (
    Block.statements(block)
      .slice(from + 1, to)
      .some(leavesTick)
  )
    return false;
  return reachesFrom(nf, call.slice(0, list.length + 1), call);
}

/**
 * Whether the call at `call`, inside the node at `start`, runs in straight-line order once `start`
 * is entered, by the step rules of {@link reaches}.
 */
function reachesFrom(nf: NormNode, start: Occ, call: Occ): boolean {
  for (let depth = start.length; depth < call.length; depth += 1) {
    const node = nodeAtPath(nf, call.slice(0, depth));
    const slot = call[depth]!;
    if (node === undefined || !straightLineStep(node, slot)) return false;
  }
  // The callee and arguments run before the call: `run(await prep())` calls in a later tick.
  const node = nodeAtPath(nf, call);
  return node !== undefined && !leavesTick(node);
}

/** Whether `node` can skip what follows it on a normal path: `return`, `throw`, `break`, `continue`. */
function exits(node: NormNode): boolean {
  if (FunctionLike.is(node)) return false;
  if (Return.is(node) || Throw.is(node) || Break.is(node) || Continue.is(node)) return true;
  return someChild(node, exits);
}

/**
 * Whether the Reset `S(false)` whose callee is the reference at `reference` runs after the call
 * at `call` on every normal path: an expression statement directly in the `finally` of a `try`
 * whose block holds the call, or a later statement of a list holding the call with nothing
 * between them (the call's own statement included) that returns, throws, breaks or continues.
 * A Reset in a `catch` or a branch body runs only on some paths.
 */
function resetsAfter(nf: NormNode, reference: Occ, call: Occ): boolean {
  const statement = reference.slice(0, -2);
  const statementNode = nodeAtPath(nf, statement);
  if (statementNode === undefined || !ExprStmt.is(statementNode)) return false;
  const list = statement.slice(0, -1);
  const block = nodeAtPath(nf, list);
  if (block === undefined || !Block.is(block)) return false;
  const owner = list.slice(0, -1);
  const tryNode = nodeAtPath(nf, owner);
  if (
    tryNode !== undefined &&
    Try.is(tryNode) &&
    list.at(-1) === Try.slots.finallyBlock &&
    within(call, [...owner, Try.slots.block])
  )
    return true;
  if (!within(call, list)) return false;
  const from = call[list.length]!;
  const to = statement.at(-1)!;
  return from < to && !Block.statements(block).slice(from, to).some(exits);
}

function straightLineStep(node: NormNode, slot: number): boolean {
  if (Block.is(node)) return !Block.statements(node).slice(0, slot).some(leavesTick);
  if (Try.is(node)) return slot === Try.slots.block;
  if (If.is(node)) return slot === If.slots.test;
  if (ExprStmt.is(node)) return true;
  if (VarDecl.is(node)) return slot === VarDecl.slots.init;
  if (STMT_KINDS.has(node.kind as NormKind) || FunctionLike.is(node)) return false;
  if (Logical.is(node)) return slot === Logical.slots.left;
  if (Cond.is(node)) return slot === Cond.slots.test;
  // Any other operand: no sibling may suspend, whatever its evaluation order.
  return !someChild(node, (child, index) => index !== slot && leavesTick(child));
}

/** A call `S(value)` whose callee is the reference at `reference`, with one boolean literal argument. */
function booleanCall(nf: NormNode, reference: Occ): "true" | "false" | null {
  if (reference.at(-1) !== Call.slots.callee) return null;
  const call = nodeAtPath(nf, reference.slice(0, -1));
  if (call === undefined || !Call.is(call) || Call.argCount(call) !== 1) return null;
  const argument = Call.arg(call, 0);
  return BoolLit.is(argument) ? BoolLit.value(argument) : null;
}

interface PendingFlag {
  readonly declaration: Occ;
  readonly getter: string;
  readonly setter: string;
  /** Set statements (`S(true);`), by their `ExprStmt`. */
  readonly sets: { readonly statement: Occ; readonly reference: NativeReferenceV1 }[];
  readonly resets: NativeReferenceV1[];
  /** False once a reference to `S` is neither a Set nor a Reset. */
  exclusive: boolean;
}

/**
 * Flags of the module: `const [g, S] = createSignal(...)` with `createSignal` imported from
 * `solid-js`, whose every reference to `S` is `S(true);` or `S(false)`. Two passes over the
 * module's references: one finds the declarations, one sorts the setter references.
 */
function pendingFlags(
  path: string,
  nf: NormNode,
  references: readonly NativeReferenceV1[],
): readonly PendingFlag[] {
  /** By the setter binder's occurrence. */
  const flags = new Map<string, PendingFlag>();
  for (const row of references) {
    if (
      row.form !== "ident" ||
      row.binding?.kind !== "import" ||
      row.value.kind !== "package" ||
      row.value.package !== "solid-js" ||
      row.value.export !== "createSignal" ||
      row.occurrence.at(-1) !== Call.slots.callee
    )
      continue;
    const call = row.occurrence.slice(0, -1);
    const declaration = call.slice(0, -1);
    const node = nodeAtPath(nf, declaration);
    if (
      call.at(-1) !== VarDecl.slots.init ||
      node === undefined ||
      !VarDecl.is(node) ||
      VarDecl.declKind(node) !== "const" ||
      // Another module may write an exported flag; exclusivity reads only this module.
      node.exported === true
    )
      continue;
    const pattern = VarDecl.target(node);
    if (!ArrayPattern.is(pattern) || ArrayPattern.elementCount(pattern) !== 2) continue;
    const getter = ArrayPattern.element(pattern, 0);
    const setter = ArrayPattern.element(pattern, 1);
    if (!Ident.is(getter) || !Ident.is(setter)) continue;
    flags.set([...declaration, VarDecl.slots.target, 1].join("."), {
      declaration,
      getter: Ident.name(getter),
      setter: Ident.name(setter),
      sets: [],
      resets: [],
      exclusive: true,
    });
  }
  if (flags.size === 0) return [];
  for (const use of references) {
    const value = use.value;
    if (value.kind !== "binding" || value.path !== path) continue;
    const flag = flags.get([...value.binding.scope, ...value.binding.binder].join("."));
    if (flag === undefined || flag.setter !== value.binding.name || !flag.exclusive) continue;
    const literal = use.form === "ident" ? booleanCall(nf, use.occurrence) : null;
    const statement = use.occurrence.slice(0, -2);
    const statementNode = literal === "true" ? nodeAtPath(nf, statement) : undefined;
    if (literal === "false") flag.resets.push(use);
    else if (statementNode !== undefined && ExprStmt.is(statementNode))
      flag.sets.push({ statement, reference: use });
    else flag.exclusive = false;
  }
  return [...flags.values()].filter(
    (flag) => flag.exclusive && flag.sets.length > 0 && flag.resets.length > 0,
  );
}

/** The callee as authored when it is a name or `name.member`. */
function calleeText(nf: NormNode, call: Occ): string | null {
  const node = nodeAtPath(nf, call);
  const callee = node !== undefined && Call.is(node) ? Call.callee(node) : undefined;
  if (callee !== undefined && Ident.is(callee)) return Ident.name(callee);
  if (callee !== undefined && Member.is(callee)) {
    const object = Member.object(callee);
    if (Ident.is(object)) return `${Ident.name(object)}.${Member.name(callee)}`;
  }
  return null;
}

/** The recorded span of `occurrence`, else of its nearest ancestor with one. */
function spanAt(file: NormFile, occurrence: Occ): { readonly start: number; readonly end: number } {
  const span = nativeNearestSpanOfV1(file, occurrence);
  return { start: span?.start ?? 0, end: span?.end ?? 0 };
}

/** An imperative census call row of a module, with its NF occurrence and nearest function. */
interface ActionCall {
  readonly use: RouterActionCallUseSite;
  readonly occurrence: Occ;
  readonly owner: Occ;
}

/** Sets and Resets of one flag matched around one action call, directly or through a helper. */
interface Match {
  readonly sets: readonly NativeReferenceV1[];
  readonly resets: readonly NativeReferenceV1[];
  /** The action call: the matched call itself, or the first helper callback's call. */
  readonly call: ActionCall;
  readonly helper: string | null;
}

/** An arrow, or a function expression whose body runs when it is called (not a generator). */
function runsBodyOnCall(node: NormNode): boolean {
  if (Arrow.is(node)) return true;
  if (!FunctionExpr.is(node)) return false;
  const flavor = FunctionExpr.flavor(node);
  return flavor === "ordinary" || flavor === "async";
}

/**
 * The name of the function at `at` when it can be a helper: an unexported non-generator function
 * declaration, or an arrow or non-generator function expression initializing an unexported `const`.
 */
function helperName(nf: NormNode, at: Occ): string | null {
  const node = nodeAtPath(nf, at);
  if (node === undefined) return null;
  if (FuncDecl.is(node)) {
    const flavor = FuncDecl.flavor(node);
    return flavor === "generator" ||
      flavor === "async-generator" ||
      node.exported === true ||
      node.defaultExport === true
      ? null
      : FuncDecl.name(node);
  }
  if (!runsBodyOnCall(node) || at.at(-1) !== VarDecl.slots.init) return null;
  const declaration = nodeAtPath(nf, at.slice(0, -1));
  if (
    declaration === undefined ||
    !VarDecl.is(declaration) ||
    VarDecl.declKind(declaration) !== "const" ||
    declaration.exported === true
  )
    return null;
  const target = VarDecl.target(declaration);
  return Ident.is(target) ? Ident.name(target) : null;
}

/** The call whose callee is the reference, when the reference is that plain call's callee. */
function calledAt(nf: NormNode, reference: NativeReferenceV1): Occ | null {
  if (reference.form !== "ident" || reference.occurrence.at(-1) !== Call.slots.callee) return null;
  const call = reference.occurrence.slice(0, -1);
  const node = nodeAtPath(nf, call);
  return node !== undefined && Call.is(node) ? call : null;
}

/**
 * The first action call that the inline callback passed as argument `index` of the call at `site`
 * makes in its first tick: reached in straight-line order from the start of its body.
 */
function callbackActionCall(
  nf: NormNode,
  site: Occ,
  index: number,
  callsByOwner: ReadonlyMap<string, readonly ActionCall[]>,
): ActionCall | undefined {
  const call = nodeAtPath(nf, site);
  if (call === undefined || !Call.is(call) || Call.argCount(call) <= index) return undefined;
  for (let at = 0; at <= index; at += 1) if (Spread.is(Call.arg(call, at))) return undefined;
  const callback = [...site, Call.argSlot(call, index)];
  const node = nodeAtPath(nf, callback);
  if (node === undefined || !runsBodyOnCall(node)) return undefined;
  const body = [...callback, FunctionLike.slots.body];
  return callsByOwner
    .get(callback.join("."))
    ?.find(
      (row) =>
        body.every((step, depth) => row.occurrence[depth] === step) &&
        reachesFrom(nf, body, row.occurrence),
    );
}

/**
 * Matches of `flag` through helpers: a same-module function `H` holding a Set and never escaping
 * (every reference is a direct call's callee), whose plain parameter `p` is only ever called
 * directly, where a Set reaches a call `p(...)` in the same tick, a Reset runs after it on every
 * normal path, and every call of `H` passes at `p`'s index an inline callback that makes an action
 * call in its first tick. Every run of `H` then runs the Set and an action call in one tick.
 */
function helperMatches(
  path: string,
  nf: NormNode,
  view: NativeFactsViewV1,
  references: readonly NativeReferenceV1[],
  flag: PendingFlag,
  callsByOwner: ReadonlyMap<string, readonly ActionCall[]>,
): readonly Match[] {
  const helpers = new Map<string, Occ>();
  for (const set of flag.sets)
    if (set.reference.owner.length > 0)
      helpers.set(set.reference.owner.join("."), set.reference.owner);
  const matches: Match[] = [];
  for (const helperAt of helpers.values()) {
    const helper = helperName(nf, helperAt);
    if (helper === null) continue;
    const target = view.targetAt(path, helperAt);
    const sites: Occ[] = [];
    /** Calls of each parameter by index; null once a reference to it is not a direct call. */
    const parameters = new Map<number, Occ[] | null>();
    let closed = true;
    for (const use of references) {
      const binding = use.binding;
      if (
        binding?.kind === "parameter" &&
        binding.parameterIndex !== null &&
        sameOccurrence(binding.owner, helperAt)
      ) {
        const calls = parameters.get(binding.parameterIndex);
        if (calls === null) continue;
        const call = binding.parameterPath?.length === 0 ? calledAt(nf, use) : null;
        if (call === null) parameters.set(binding.parameterIndex, null);
        else if (calls === undefined) parameters.set(binding.parameterIndex, [call]);
        else calls.push(call);
        continue;
      }
      if (!sameNativeTargetV1(use.value, target)) continue;
      const site = calledAt(nf, use);
      if (site === null) {
        closed = false;
        break;
      }
      sites.push(site);
    }
    if (!closed || sites.length === 0) continue;
    const sets = flag.sets.filter((set) => sameOccurrence(set.reference.owner, helperAt));
    const resets = flag.resets.filter((reset) => sameOccurrence(reset.owner, helperAt));
    for (const [index, calls] of parameters) {
      if (calls === null) continue;
      let action: ActionCall | undefined;
      for (const site of sites) {
        const found = callbackActionCall(nf, site, index, callsByOwner);
        if (found === undefined) {
          action = undefined;
          break;
        }
        action ??= found;
      }
      if (action === undefined) continue;
      for (const call of calls) {
        const matchedSets = sets.filter((set) => reaches(nf, set.statement, call));
        const matchedResets = resets.filter((reset) => resetsAfter(nf, reset.occurrence, call));
        if (matchedSets.length > 0 && matchedResets.length > 0)
          matches.push({
            sets: matchedSets.map((set) => set.reference),
            resets: matchedResets,
            call: action,
            helper,
          });
      }
    }
  }
  return matches;
}

/**
 * Refuse KST_ACTION_PENDING_SIGNAL_UNSUPPORTED when a module's unexported flag matches: its Set `S(true);` reaches an
 * imperative Router action call in the same tick of one function, directly or through a helper
 * parameter called with action callbacks ({@link helperMatches}), a Reset `S(false);` in that
 * function runs after the call on every normal path, and every reference to `S` is a Set or a
 * Reset of such a match.
 */
export function refuseNativeRouterActionPendingFlagsV1(input: {
  readonly census: NativeRouterActionCensus;
  readonly view: NativeFactsViewV1;
  readonly files: readonly NormFile[];
  /** Authored text; read only for the refusal's line and column. */
  readonly sources: ProjectSource;
}): void {
  const rowsByPath = new Map<string, { use: RouterActionCallUseSite; occurrence: Occ }[]>();
  for (const use of input.census.uses) {
    if (use.kind !== "call" || use.invocation !== "imperative" || use.delegation !== undefined)
      continue;
    const occurrence = nativeOccurrenceIndices(use.sourceUse.occurrencePath);
    if (occurrence === null || occurrence.length === 0) continue;
    const rows = rowsByPath.get(use.source.path);
    if (rows === undefined) rowsByPath.set(use.source.path, [{ use, occurrence }]);
    else rows.push({ use, occurrence });
  }
  for (const [path, rows] of rowsByPath) {
    const nf = input.view.moduleAt(path);
    if (nf === undefined) continue;
    const references = input.view.references(path);
    const flags = pendingFlags(path, nf, references);
    if (flags.length === 0) continue;
    const calls: ActionCall[] = rows.map((row) => ({
      ...row,
      owner: input.view.ownerOf(path, row.occurrence),
    }));
    const callsByOwner = new Map<string, ActionCall[]>();
    for (const call of calls) {
      const key = call.owner.join(".");
      const owned = callsByOwner.get(key);
      if (owned === undefined) callsByOwner.set(key, [call]);
      else owned.push(call);
    }
    for (const flag of flags) {
      const matches: Match[] = [];
      for (const call of calls) {
        const sets = flag.sets.filter((set) => reaches(nf, set.statement, call.occurrence));
        const resets = flag.resets.filter(
          (reset) =>
            sameOccurrence(reset.owner, call.owner) &&
            resetsAfter(nf, reset.occurrence, call.occurrence),
        );
        if (sets.length > 0 && resets.length > 0)
          matches.push({ sets: sets.map((set) => set.reference), resets, call, helper: null });
      }
      matches.push(...helperMatches(path, nf, input.view, references, flag, callsByOwner));
      const first = matches[0];
      const matched = new Set(matches.flatMap((match) => [...match.sets, ...match.resets]));
      if (first === undefined || matched.size !== flag.sets.length + flag.resets.length) continue;
      const file = input.files.find((candidate) => candidate.path === path);
      const source = input.sources.find((candidate) => candidate.path === path)?.source;
      if (file === undefined || source === undefined)
        throw new TypeError(`action census module ${path} has no normalized file or source`);
      const set = spanAt(file, first.sets[0]!.occurrence.slice(0, -1));
      const callSpan = first.call.use.source;
      throw new NativeRouterActionPendingFlagError({
        params: {
          path,
          start: set.start,
          end: set.end,
          setter: flag.setter,
          getter: flag.getter,
          declaration: spanAt(file, flag.declaration),
          call: { start: callSpan.start, end: callSpan.end },
        },
        callee: calleeText(nf, first.call.occurrence),
        helper: first.helper,
        position: nativeSourceLineAndColumnV1(source, callSpan.start),
      });
    }
  }
}
