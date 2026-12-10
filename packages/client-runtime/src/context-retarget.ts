/**
 * A view kept across a re-run of the body that places it reads the providers of its new placement.
 *
 * Every Solid owner reads a context as `owner._context[id]`, and every provider below a view's
 * root copies the record it was created under. A view adopted by a successor placement (a layout
 * that re-ran in place) therefore keeps the values it was created under: a provider whose value
 * changed, or a re-run entry's new Router, never reaches it. `retargetContexts` writes the new
 * values into the view's records, below every provider that does not provide that context itself,
 * and into the detached roots (retained library instances, placed views) whose claiming owner's
 * record it wrote; the instances that own an owner which read a changed key of its record then
 * re-run (`shared-client-adapter.ts` `rereadContexts`). The kernel reports each record's provided
 * keys, so a nested provider of the same value is never taken for an inherited one, and records
 * each read's context id on the reading owner (`@karst/solid-kernel` `setContextHook`), which the
 * walk that writes the records collects.
 */

type ContextKey = string | symbol;
type ContextRecord = Record<ContextKey, unknown>;
type Keys = ContextKey | readonly ContextKey[];

/** `@karst/solid-kernel` `ContextHook`. */
interface ContextHook {
  provided(record: ContextRecord, key: ContextKey): void;
}

/** A served library's `setContextHook`. */
export type SetContextHook = (hook: ContextHook | null) => void;

/** One library's providing records and detached roots. */
export interface ContextLedger {
  /** The keys each record provides itself, when it provides any. */
  readonly provided: WeakMap<object, Keys>;
  /**
   * Each live detached root whose record is its own copy (a retained library instance, a placed
   * view), with the owner that claims it now.
   */
  readonly roots: Map<object, { readonly _context: ContextRecord }>;
}

const ledgers = new WeakMap<SetContextHook, ContextLedger>();

const including = (keys: Keys | undefined, key: ContextKey): Keys =>
  keys === undefined ? key : [...(typeof keys === "object" ? keys : [keys]), key];

const has = (keys: Keys | undefined, key: ContextKey) =>
  keys !== undefined && (typeof keys === "object" ? keys.includes(key) : keys === key);

/** The ledger of the library whose `setContextHook` is `set`; installed once per library. */
export function contextLedgerOf(set: SetContextHook): ContextLedger {
  let ledger = ledgers.get(set);
  if (ledger === undefined) {
    const created: ContextLedger = { provided: new WeakMap(), roots: new Map() };
    const { provided } = created;
    set({
      provided: (record, key) => {
        provided.set(record, including(provided.get(record), key));
      },
    });
    ledgers.set(set, created);
    ledger = created;
  }
  return ledger;
}

interface ContextNode {
  _context: ContextRecord;
  /** The context ids read under this owner (`@karst/solid-kernel` `setContextHook`). */
  readonly _contextReads?: symbol | readonly symbol[] | undefined;
  readonly _firstChild?: ContextNode | null;
  readonly _nextSibling?: ContextNode | null;
}

/** The keys a record took, each with its value before and after. */
export type Changes = ReadonlyMap<ContextKey, readonly [before: unknown, after: unknown]>;

/**
 * Hand the subtree of `root`, whose record is its own copy, the values `next` names for each of its
 * contexts but those `skip` names. A record below `root` takes a changed value unless it provides
 * that context itself or holds another value for it; a detached root claimed by an owner whose
 * record was written takes that record's changes the same way. Answers the owners that read a key
 * their record took, or undefined when no value changed.
 */
export function retargetContexts(
  ledger: ContextLedger,
  root: ContextNode,
  next: ContextRecord,
  skip: ReadonlySet<ContextKey>,
): readonly object[] | undefined {
  const own = root._context;
  let changes: Map<ContextKey, readonly [unknown, unknown]> | undefined;
  for (const key of Reflect.ownKeys(next)) {
    if (skip.has(key) || own[key] === next[key]) continue;
    (changes ??= new Map()).set(key, [own[key], next[key]]);
  }
  if (changes === undefined) return undefined;
  const written = new Map<object, Changes>();
  const write = (record: ContextRecord, values: Changes) => {
    for (const [key, [, value]] of values) record[key] = value;
    written.set(record, values);
  };
  /** Write the changes `values` the record of `node` inherits; then its subtree's. */
  const take = (node: ContextNode, values: Changes): void => {
    const record = node._context;
    // A record already written (shared by an earlier sibling's subtree) is walked with its changes.
    const took = written.get(record);
    if (took !== undefined) return visit(node, took);
    const keys = ledger.provided.get(record);
    let inherited: Map<ContextKey, readonly [unknown, unknown]> | undefined;
    for (const [key, change] of values)
      if (!has(keys, key) && record[key] === change[0]) (inherited ??= new Map()).set(key, change);
    if (inherited === undefined) return;
    write(record, inherited);
    visit(node, inherited);
  };
  const readers: object[] = [];
  const visit = (node: ContextNode, values: Changes): void => {
    const reads = node._contextReads;
    if (
      reads !== undefined &&
      (typeof reads === "symbol" ? values.has(reads) : reads.some((id) => values.has(id)))
    )
      readers.push(node);
    for (let child = node._firstChild ?? null; child !== null; child = child._nextSibling ?? null)
      if (child._context === node._context) visit(child, values);
      else take(child, values);
  };
  write(own, changes);
  visit(root, changes);
  // Detached roots claimed inside what was written, and inside those in turn.
  const done = new Set<object>([root]);
  for (let more = true; more;) {
    more = false;
    for (const [detached, claimant] of ledger.roots) {
      const values = written.get(claimant._context);
      if (values === undefined || done.has(detached)) continue;
      done.add(detached);
      take(detached as ContextNode, values);
      more = true;
    }
  }
  return readers;
}
