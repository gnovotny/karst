/**
 * The load-time write guard of an in-place relaxed update.
 *
 * An in-place update re-runs only the declarations it re-evaluates and keeps every other cell, so
 * it matches a fresh start of the target only when the re-run neither changes state it keeps nor
 * reads state a later load-time statement wrote. The interpreter performs every write authored
 * code makes, so it checks each one here instead of predicting them from source:
 *
 * - while a module loads (`load`), it logs, per statement, the last load-time statement that
 *   wrote each cell and each object member, the last one that called host code outside the
 *   guard's list (which may write any object host code can reach, `LoadLog.hostReach`), and what
 *   each statement wrote or handed to host code outside the state it created itself (`escapes`);
 * - while an update re-runs declarations (`rerun`), a write to a cell or object the re-run did not
 *   create, a hand-out of a function or kept object to host code, and a read of a cell or member a
 *   later load-time statement wrote, abort the update (`module-state-written`).
 *
 * An object or cell is the re-run's own when the interpreter allocated it inside the guarded
 * window (`BORN` holds its epoch, a counter that only grows). Anything else, an object from the
 * earlier load, an invocation or host code, is kept state; a realm built-in is not state, but
 * writing to one is still a write.
 */

import { workCount } from "@karst/crypto/work";

/** Thrown by a guarded re-run at its first violation; the update falls back. */
export class UpdateGuardAbort extends Error {
  readonly detail: string;
  constructor(detail: string) {
    super(`module-state-written: ${detail}`);
    this.name = "UpdateGuardAbort";
    this.detail = detail;
  }
}

export function isUpdateGuardAbort(error: unknown): error is UpdateGuardAbort {
  return error instanceof UpdateGuardAbort;
}

let epochs = 0;
/** The epoch of the guarded statement (or window) each object was allocated in. */
const BORN = new WeakMap<object, number>();
/** Host functions resolved from a listed import row, by guard name (`guardRowName`). */
const REACTIVE_FACTORIES = new WeakMap<object, string>();
/** Read-only functions a reactive factory returned: a signal getter, a memo (`reactiveResult`). */
const REACTIVE_READERS = new WeakSet<object>();
/** Per factory: where its result holds a read-only function (`0`: the first element). */
const READER_SLOTS: ReadonlyMap<string, "result" | 0> = new Map<string, "result" | 0>([
  ["createSignal", 0],
  ["createOptimistic", 0],
  ["createResource", 0],
  ["createMemo", "result"],
  ["createAsync", "result"],
]);

/**
 * The import rows whose functions only build values from what they are given: reactive factories,
 * `createContext`, and Router's route and link-preload builders. `createContext` returns a provider
 * holding its default value (the provider sets the context when it renders); `createRouter` keeps its config and returns the
 * Router component, `defineRoute` and `defineRoutes` return the route rows they are given,
 * `fileRoutes` maps manifest entries to route definitions (Karst's wrapper takes
 * each page's component handle from the slot registry, which a fresh start creates the same), and a
 * preload strategy returns the function the Router calls at mount; the Router subscribes to
 * history, links and preloading only when it mounts. solid-js `action` (2.0.4,
 * `signals/src/core/action.ts`) returns a function over its generator function and runs nothing
 * until that function is called.
 */
const FACTORY_ROWS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    "solid-js",
    new Set([
      "action",
      "createSignal",
      "createMemo",
      "createOptimistic",
      "createResource",
      "createStore",
      "createProjection",
      "createContext",
    ]),
  ],
  ["solid-js/store", new Set(["createStore", "createMutable", "createProjection"])],
  [
    "@solidjs/router",
    new Set([
      "createAsync",
      "createRouter",
      "defineRoute",
      "defineRoutes",
      "intentPreload",
      "tapPreload",
      "viewportPreload",
      "eagerPreload",
    ]),
  ],
  ["@solidjs/router/fs", new Set(["fileRoutes"])],
]);

/**
 * The builders among them read what they are given while they run, outside the guard: `fileRoutes`
 * copies each route config's members and calls the manifest's `require` closures, `createRouter`
 * reads its base and history, `createContext` its options' name. What one returns holds no state
 * but its own data: `createRouter` keeps its config as `config`, a preload strategy only
 * primitives of its options, a context provider its default value.
 */
const READING_BUILDERS: ReadonlySet<string> = new Set([
  "createContext",
  "createRouter",
  "fileRoutes",
  "intentPreload",
  "tapPreload",
  "viewportPreload",
  "eagerPreload",
]);

/**
 * The import rows that register what they build with host state a revert must undo, by imported
 * name: Router's `formAction` (and `action`, its deprecated alias) puts its result in the Router's
 * action registry (url to action), and `withOptimism` writes only the action it is given
 * (`optimism.ts`). Their claims hold for the installed versions. A re-run calls them only with the
 * instance's registration journal (`InstanceEnvironment.registrations`), which restores the
 * registry on a revert.
 */
const REGISTERING_ROWS: ReadonlyMap<string, ReadonlyMap<string, RegisteringRow>> = new Map([
  [
    "@solidjs/router",
    new Map<string, RegisteringRow>([
      ["action", "action"],
      ["formAction", "action"],
    ]),
  ],
  ["karst/reactive-data", new Map<string, RegisteringRow>([["withOptimism", "withOptimism"]])],
]);
export type RegisteringRow = "action" | "withOptimism";
const REGISTERING_NAMES: ReadonlyMap<string, RegisteringRow> = new Map(
  [...REGISTERING_ROWS.values()].flatMap((rows) => [...rows]),
);

/**
 * The import rows that name a namespace of builders: the catalog's `v`, valibot 1.4.2 (pinned by
 * the catalog's roster test). Each schema, action and method builder of it reads only its
 * arguments, writes only objects it creates, and stores its callbacks unrun; a schema's
 * `~standard` getter memoizes in a WeakMap keyed by that schema. Its other members are denied
 * (`NAMESPACE_DENIED`).
 */
const NAMESPACE_ROWS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["karst/catalog", new Set(["v"])],
]);
const NAMESPACE_NAMES: ReadonlySet<string> = new Set(
  [...NAMESPACE_ROWS.values()].flatMap((names) => [...names]),
);

/**
 * The members of `v` that are not builders, with every `_` internal: the global and message
 * stores, the runners (which read the stores and run schemas), the caches, the default and fallback
 * readers (which call callbacks), the issue helpers and the error class. Admission's server-image
 * drop (`authoring/src/publish.ts`, `loadTimeEscapes`) also relies on every member not denied
 * calling no function argument and writing no argument while it builds, so a valibot bump is
 * reviewed against that too.
 */
const NAMESPACE_DENIED: ReadonlySet<string> = new Set([
  "setGlobalConfig",
  "getGlobalConfig",
  "deleteGlobalConfig",
  "setGlobalMessage",
  "getGlobalMessage",
  "deleteGlobalMessage",
  "setSchemaMessage",
  "getSchemaMessage",
  "deleteSchemaMessage",
  "setSpecificMessage",
  "getSpecificMessage",
  "deleteSpecificMessage",
  "parse",
  "parseAsync",
  "safeParse",
  "safeParseAsync",
  "is",
  "assert",
  "parser",
  "parserAsync",
  "safeParser",
  "safeParserAsync",
  "cache",
  "cacheAsync",
  "getDefault",
  "getDefaults",
  "getDefaultsAsync",
  "getFallback",
  "getFallbacks",
  "getFallbacksAsync",
  "flatten",
  "summarize",
  "getDotPath",
  "ValiError",
]);

/** Namespace objects of a namespace row, marked (`markGuardRow`); immutable, so not state. */
const NAMESPACES = new WeakSet<object>();
/** The builders a marked namespace holds: reading builders (`builderCall`). */
const NAMESPACE_BUILDERS = new WeakSet<object>();

/**
 * The name the guard marks an import row's value by (`markGuardRow`) when the row names what it
 * lists: a reactive factory, a registering row, or a namespace of builders. It is the imported
 * name, except a factory row that shares a registering row's name keeps its specifier
 * (`solid-js#action`), so it is not taken for Router's registering `action`.
 */
export function guardRowName(specifier: string, imported: string): string | undefined {
  if (FACTORY_ROWS.get(specifier)?.has(imported) === true)
    return REGISTERING_NAMES.has(imported) ? `${specifier}#${imported}` : imported;
  return REGISTERING_ROWS.get(specifier)?.has(imported) === true ||
    isNamespaceRow(specifier, imported)
    ? imported
    : undefined;
}

/** Whether an import row names a namespace of builders (`NAMESPACE_ROWS`). */
export function isNamespaceRow(specifier: string, imported: string): boolean {
  return NAMESPACE_ROWS.get(specifier)?.has(imported) === true;
}

/** Whether a namespace row's member `key` is a `_` internal or denied (`NAMESPACE_DENIED`). */
function isDeniedMember(key: string): boolean {
  return key.startsWith("_") || NAMESPACE_DENIED.has(key);
}

/**
 * Whether a namespace row's member name `key` names a builder without its namespace object at
 * hand (admission's source analysis): not denied, and not an own name of `Object.prototype`, which
 * a namespace lacking that member resolves through its prototype (so valibot's own `toString` is
 * left out too). `markGuardRow` marks every not-denied own function member.
 */
export function isNamespaceBuilderName(key: string): boolean {
  return !isDeniedMember(key) && !Object.hasOwn(Object.prototype, key);
}

/**
 * Marks what a listed import row resolved to, by guard name (`guardRowName`): a function, or,
 * once per object, each builder of a namespace row's namespace. Another object is not marked.
 */
export function markGuardRow(value: unknown, imported: string): void {
  if (typeof value === "function") {
    REACTIVE_FACTORIES.set(value, imported);
    return;
  }
  if (typeof value !== "object" || value === null || !NAMESPACE_NAMES.has(imported)) return;
  if (NAMESPACES.has(value)) return;
  NAMESPACES.add(value);
  for (const key of Object.keys(value)) {
    if (isDeniedMember(key)) continue;
    const member = (value as Record<string, unknown>)[key];
    if (typeof member !== "function") continue;
    REACTIVE_FACTORIES.set(member, `v.${key}`);
    NAMESPACE_BUILDERS.add(member);
  }
}

/** Whether `value` is a marked namespace (`markGuardRow`): reading its members reads no state. */
export function isGuardNamespace(value: object): boolean {
  return NAMESPACES.has(value);
}

/** Whether `fn` is a builder of a marked namespace; a schema it built holds it as `reference`. */
export function isNamespaceBuilder(fn: unknown): boolean {
  return typeof fn === "function" && NAMESPACE_BUILDERS.has(fn);
}

export function isReactiveFactory(fn: unknown): boolean {
  if (typeof fn !== "function") return false;
  const name = REACTIVE_FACTORIES.get(fn);
  return name !== undefined && !REGISTERING_NAMES.has(name);
}

/** The registering row `fn` was resolved from, if any. */
export function registeringRow(fn: unknown): RegisteringRow | undefined {
  if (typeof fn !== "function") return undefined;
  const name = REACTIVE_FACTORIES.get(fn);
  return name === undefined ? undefined : REGISTERING_NAMES.get(name);
}

/** A reactive factory returned `result`: its read-only function, if any, may be called in a re-run. */
export function reactiveResult(factory: unknown, result: unknown): void {
  const slot = READER_SLOTS.get(REACTIVE_FACTORIES.get(factory as object) ?? "");
  // Only a factory with a reader slot is read: a store or projection result is a proxy whose
  // element read is tracked, and a pending projection's throws.
  const reader =
    slot === "result"
      ? result
      : slot === 0 && Array.isArray(result)
        ? (result as unknown[])[0]
        : undefined;
  if (typeof reader === "function") REACTIVE_READERS.add(reader);
}

export function isReactiveReader(fn: unknown): boolean {
  return typeof fn === "function" && REACTIVE_READERS.has(fn);
}

/** Per object: the last load-time statement that wrote each key, and one that wrote it whole. */
interface ObjectWrites {
  whole: number;
  readonly keys: Map<PropertyKey, number>;
}

/**
 * What a statement wrote or handed out beyond its own state, by the statement that created that
 * state (its owner key; undefined when no top-level statement did, or for code and host hand-outs).
 * An update that also replaces the owner discards that state, so the write no longer matters.
 */
export type StatementEscapes = Map<string | undefined, () => string>;

/**
 * An instance's load-time write log. Sequence numbers order top-level statements in evaluation
 * order (`seqs`, by statement key); an in-place update renumbers its target's statements.
 */
export class LoadLog {
  constructor(
    /**
     * The instance's registration journal (`InstanceEnvironment.registrations`), if any: a
     * registering row's load-time escape belongs to the statement whose state it registers, so an
     * update that discards that state may re-run it; each load-time Router `action` call is
     * reported to it.
     */
    readonly journal?: { registered(made: unknown): void },
  ) {}
  get journaled(): boolean {
    return this.journal !== undefined;
  }
  readonly cells = new WeakMap<object, number>();
  readonly objects = new WeakMap<object, ObjectWrites>();
  /** The largest sequence number of any object write: a re-run past it reads no object late. */
  maxObjectSeq = 0;
  /**
   * The last load-time statement that called host code outside the guard's list or wrote an object
   * host code created. Host code may write any object it can reach then: one it created, or one in
   * `hostReach`, so a re-run reads those as written there.
   */
  hostSeq = 0;
  /**
   * The last load-time statement that wrote an object in `hostReach` the interpreter allocated. An
   * object host code created may read what host code can reach (a `Proxy` forwards to its target,
   * a store to the object it wraps), so a re-run reads one as written there.
   */
  reachSeq = 0;
  /**
   * What host code can reach at load (`UpdateGuard.reach`): the receiver and arguments of every
   * host call but a realm built-in's (which keeps nothing), listed or not; what an interpreted
   * callback returns or throws to host code while one runs; a value interpreted code stores into an object
   * host code can reach; and what each of those holds. Every value an object here holds is here
   * too, so a walk stops at one.
   */
  readonly hostReach = new WeakSet<object>();
  /**
   * Interpreted closures that ran during module load or a committed update's re-run. A component
   * whose current closure is not here has run only as a rendered instance, so no module value
   * holds its output (`instance-runtime.ts`, affected readers).
   */
  readonly entered = new WeakSet<object>();
  /** Statement key (`path#name`, `path@ordinal`) → sequence number. */
  seqs = new Map<string, number>();
  /** Statement key → what it wrote or handed out that it did not create, by owner. */
  readonly escapes = new Map<string, StatementEscapes>();
  /**
   * What each Router `action` call made at load or in a committed re-run, by the key of the
   * statement that called it (`""`: none): what the running revision registered.
   */
  readonly registered = new Map<object, string>();

  addEscape(key: string, owner: string | undefined, detail: () => string): void {
    let byOwner = this.escapes.get(key);
    if (byOwner === undefined) this.escapes.set(key, (byOwner = new Map()));
    if (!byOwner.has(owner)) byOwner.set(owner, detail);
  }

  /** The first escape of statement `key` whose owner `discarded` does not report, described. */
  escapeOf(key: string, discarded: (owner: string) => boolean): string | undefined {
    const byOwner = this.escapes.get(key);
    if (byOwner === undefined) return undefined;
    for (const [owner, detail] of byOwner)
      if (owner === undefined || !discarded(owner)) return detail();
    return undefined;
  }

  logCell(cell: object, seq: number): void {
    this.cells.set(cell, seq);
  }

  logObject(object: object, key: PropertyKey | undefined, seq: number): void {
    let writes = this.objects.get(object);
    if (writes === undefined) this.objects.set(object, (writes = { whole: 0, keys: new Map() }));
    if (typeof key === "number") key = String(key);
    // An array's `length` and its elements write each other.
    if (key === undefined || (Array.isArray(object) && key === "length")) writes.whole = seq;
    else {
      writes.keys.set(key, seq);
      if (Array.isArray(object) && typeof key === "string" && isIndex(key))
        writes.keys.set("length", seq);
    }
    if (seq > this.maxObjectSeq) this.maxObjectSeq = seq;
  }
}

function isIndex(key: string): boolean {
  return key !== "" && String(Number(key) >>> 0) === key;
}

/** Describes kept state for a refusal detail: a module binding name, when one holds it. */
export interface GuardDescriber {
  cell(cell: object): string;
  object(object: object): string;
  /** The `path#name` of the module binding `cell` is, if it is one. */
  cellOwner(cell: object): string | undefined;
}

/**
 * What a Router builder reads from `object` (`UpdateGuard.builderCall`): the values of its own data,
 * accessors and prototype, or `undefined` when host code holds it and its reads are unseen.
 */
export type BuilderWalk = (object: object) => readonly unknown[] | undefined;

/** The guard in force: at most one, for a synchronous window. */
export const GUARD: { active: UpdateGuard | undefined } = { active: undefined };

export class UpdateGuard {
  /** The epoch of the statement being evaluated: objects it allocates are its own. */
  epoch: number;
  /** Rerun: objects born after this epoch are the re-run's (fresh); load: unused. */
  readonly start: number;
  /** The running statement's sequence number and key. */
  seq = 0;
  key: string | undefined;
  /** Rerun: the first violation; sticky, so host code that swallows the abort cannot hide it. */
  violation: string | undefined;
  /** Rerun: what the re-run statements wrote, merged into the log at commit. */
  readonly pending: Array<() => void> = [];
  /** Rerun: the actions the re-run's `action` calls returned, in call order. */
  readonly made: unknown[] = [];
  /** The statement key each epoch of this window ran. */
  private readonly owners = new Map<number, string>();
  /** Rerun: the Router builders running, innermost last (`builderCall`). */
  private readonly builders: string[] = [];
  /** Rerun: what the running builders read outside the guard; empty while nothing is late. */
  private builderRead: Set<object> | undefined;
  /** Rerun: what builders returned in this window (`built`). */
  private readonly builtResults = new WeakSet<object>();
  /** Load: host calls running, listed or not (`hostCall`). */
  private hostCalls = 0;

  constructor(
    readonly mode: "load" | "rerun",
    readonly log: LoadLog,
    readonly describe: GuardDescriber,
    /** The key and sequence number of each top-level statement the window runs. */
    readonly statements: (statement: object) => { key: string; seq: number } | undefined,
    /**
     * Rerun: begins the registration journal's attempt, once; false when there is none, so a
     * registering call falls back.
     */
    private readonly journal: () => boolean = () => false,
  ) {
    this.start = ++epochs;
    this.epoch = ++epochs;
  }

  /** A top-level statement starts (`undefined`: code between statements, such as hoisting). */
  statement(node: object | undefined): void {
    this.epoch = ++epochs;
    const entry = node === undefined ? undefined : this.statements(node);
    this.key = entry?.key;
    if (entry !== undefined) {
      this.seq = entry.seq;
      this.owners.set(this.epoch, entry.key);
    }
  }

  /** A fresh epoch for cells the update re-declares: fresh to every re-run statement, none's own. */
  windowEpoch(): number {
    return this.start + 0.5;
  }

  born(object: object): void {
    BORN.set(object, this.epoch);
  }

  /** Rerun: the closures it entered, joined to `log.entered` at commit. */
  private rerunEntered: Set<object> | undefined;

  /**
   * An interpreted closure runs. Load records it now; a re-run records it at commit, since a
   * declaration it re-evaluates may hold what the closure returned (a successor closure included).
   */
  enter(closure: object): void {
    if (this.mode === "load") {
      this.log.entered.add(closure);
      return;
    }
    if (this.rerunEntered === undefined) {
      const entered = (this.rerunEntered = new Set());
      this.pending.push(() => {
        for (const each of entered) this.log.entered.add(each);
      });
    }
    this.rerunEntered.add(closure);
  }

  /** Whether the interpreter allocated `object` in any guarded window: host code did not create it. */
  allocated(object: object): boolean {
    return BORN.has(object);
  }

  /** Whether the guarded window allocated `object`. */
  fresh(object: object): boolean {
    const born = BORN.get(object);
    return born !== undefined && (this.mode === "rerun" ? born > this.start : born === this.epoch);
  }

  /** A write or initialization of a binding cell born in epoch `born`. */
  cell(cell: object, born: number, initialize: boolean): void {
    if (born === this.epoch) return;
    if (this.mode === "load") {
      this.log.logCell(cell, this.seq);
    } else {
      if (!initialize && born <= this.start) this.violate(`writes ${this.describe.cell(cell)}`);
      const seq = this.seq;
      this.pending.push(() => this.log.logCell(cell, seq));
    }
    if (!initialize) {
      const owner = this.describe.cellOwner(cell);
      if (!this.recorded(owner)) this.record(owner, () => `writes ${this.describe.cell(cell)}`);
    }
  }

  /**
   * A write of `object`'s member `key`, or of the whole object (a mutating built-in). `host`: host
   * code holds `object`. When host code also created it, the write runs host semantics, which may
   * write other state it shares (a typed array's buffer, which another view reads), so at load it
   * counts as a host call.
   */
  object(object: object, key: PropertyKey | undefined, host = false): void {
    // A builder's callback changes what the builder read, which could now reach late state.
    if (this.builderRead?.has(object) === true) {
      const name = this.builders.at(-1)!;
      const written = key === undefined ? "an object" : `member ${String(key)} of an object`;
      this.violate(
        `calls ${name}, whose callback writes ${written} ${name} read, after a later load-time statement wrote an object`,
      );
    }
    const born = BORN.get(object);
    if (born === this.epoch) return;
    if (this.mode === "load") {
      if (born === undefined) {
        if (host) this.log.hostSeq = this.seq;
      } else if (this.log.hostReach.has(object)) this.log.reachSeq = this.seq;
      this.log.logObject(object, key, this.seq);
    } else {
      if (born === undefined || born <= this.start)
        this.violate(`writes ${this.member(object, key)}`);
      const seq = this.seq;
      this.pending.push(() => this.log.logObject(object, key, seq));
    }
    const owner = born === undefined ? undefined : this.owners.get(born);
    if (!this.recorded(owner)) this.record(owner, () => `writes ${this.member(object, key)}`);
  }

  /**
   * Code that outlives the statement or reaches beyond the interpreter: a function or kept object
   * handed to host code, async work, rendering. `owner`: the statement that created the object.
   */
  escape(detail: string | (() => string), object?: object): void {
    const describe = typeof detail === "string" ? () => detail : detail;
    if (this.mode === "rerun") this.violate(describe());
    const born = object === undefined ? undefined : BORN.get(object);
    this.record(born === undefined ? undefined : this.owners.get(born), describe);
  }

  /** Load: whether the running statement already logged an escape with `owner`. */
  private recorded(owner: string | undefined): boolean {
    return (
      this.mode === "load" &&
      this.key !== undefined &&
      this.log.escapes.get(this.key)?.has(owner) === true
    );
  }

  private record(owner: string | undefined, detail: () => string): void {
    if (this.key === undefined) return;
    if (this.mode === "load") this.log.addEscape(this.key, owner, detail);
    else {
      const key = this.key;
      this.pending.push(() => this.log.addEscape(key, owner, detail));
    }
  }

  /**
   * A registering row (`REGISTERING_ROWS`) is called with `first` as its first argument. At load,
   * with a journal, its escape belongs to the statement whose state it registers: an `action`
   * call's own statement, or the statement whose `action` call made what `withOptimism` writes.
   * A re-run calls `action` only with a journal, and `withOptimism` only on an action the same
   * re-run made.
   */
  registering(row: RegisteringRow, first: unknown, detail: () => string): void {
    const held = typeof first === "function" || (typeof first === "object" && first !== null);
    if (this.mode === "load") {
      // `withOptimism` writes the action it is given: a re-run that read it earlier reads late.
      if (row === "withOptimism" && held) this.log.logObject(first, undefined, this.seq);
      const owner = !this.log.journaled
        ? undefined
        : row === "action"
          ? this.key
          : held
            ? this.log.registered.get(first)
            : undefined;
      if (!this.recorded(owner)) this.record(owner, detail);
      return;
    }
    const allowed = row === "action" ? this.journal() : held && this.fresh(first);
    if (!allowed) this.violate(detail());
  }

  /** A Router `action` call returned `result`: the statement's own, registered by it. */
  registered(result: unknown): void {
    if (typeof result !== "function" && (typeof result !== "object" || result === null)) return;
    const key = this.key ?? "";
    if (this.mode === "load") {
      this.log.journal?.registered(result);
      this.log.registered.set(result, key);
      return;
    }
    if (!this.fresh(result)) this.born(result);
    this.made.push(result);
    this.pending.push(() => this.log.registered.set(result, key));
  }

  /**
   * Rerun: a reactive factory `factory` is called with `args`. A builder (a namespace's builder
   * included), or a registering row, reads them outside the guard while it runs, and only them
   * and what its callbacks return. So its arguments are read whole now (`builderReads`), and so
   * is what each interpreted callback it calls returns (`callbackResult`): an object they reach
   * that a later load-time statement wrote, interpreted or host code (`lastWrite`), is late; a
   * callback's write to an object read so is late. Returns whether a builder runs; its caller ends
   * it (`builderReturned`).
   */
  builderCall(factory: Function, args: readonly unknown[], walk: BuilderWalk): boolean {
    if (this.mode !== "rerun") return false;
    const name = REACTIVE_FACTORIES.get(factory);
    if (
      name === undefined ||
      !(
        READING_BUILDERS.has(name) ||
        REGISTERING_NAMES.has(name) ||
        NAMESPACE_BUILDERS.has(factory)
      )
    )
      return false;
    this.builderReads(name, args, walk);
    this.builders.push(name);
    return true;
  }

  /** Rerun: the innermost builder returned `result` (undefined when it threw). */
  builderReturned(result: unknown): void {
    this.builders.pop();
    if (this.builders.length === 0) this.builderRead = undefined;
    if (result !== null && (typeof result === "object" || typeof result === "function"))
      this.builtResults.add(result);
  }

  /** Rerun: whether a builder returned `object` in this window; its own data is all it holds. */
  built(object: object): boolean {
    return this.builtResults.has(object);
  }

  /** Rerun: an interpreted callback host code called returns `value` to it. */
  callbackResult(value: unknown, walk: BuilderWalk): void {
    const name = this.builders.at(-1);
    if (name !== undefined) this.builderReads(name, [value], walk);
  }

  /**
   * Rerun: builder `name` reads `values` whole, outside the guard. An object it reaches that a
   * load-time statement after the re-run statement wrote, or one host code holds (whose reads the
   * walk cannot see) while any later statement wrote an object, aborts. Read objects are
   * remembered for the builder's run.
   */
  private builderReads(name: string, values: readonly unknown[], walk: BuilderWalk): void {
    if (this.log.maxObjectSeq <= this.seq) return;
    const read = (this.builderRead ??= new Set());
    const stack: unknown[] = [...values];
    while (stack.length > 0) {
      const next = stack.pop();
      if (next === null || (typeof next !== "object" && typeof next !== "function")) continue;
      if (read.has(next)) continue;
      read.add(next);
      const children = walk(next);
      if (children === undefined)
        this.violate(
          `calls ${name}, which reads ${this.describe.object(next)}, which host code holds, after a later load-time statement wrote an object`,
        );
      if (this.lastWrite(next, undefined, false) > this.seq)
        this.violate(
          `calls ${name}, which reads ${this.describe.object(next)} before a later load-time statement wrote it`,
        );
      for (const child of children) stack.push(child);
    }
  }

  /** Rerun: a read of a binding cell born in epoch `born` (one the re-run wrote reads in order). */
  readCell(cell: object, born: number): void {
    if (born > this.start) return;
    const seq = this.log.cells.get(cell);
    if (seq !== undefined && seq > this.seq)
      this.violate(`reads ${this.describe.cell(cell)} before a later load-time statement wrote it`);
  }

  /**
   * Load: a host function runs with `values` (its receiver and arguments), which it may keep: a
   * listed row keeps what it builds from (`createRouter` its config). Host code may write what they
   * reach (`walk`) at this or any later unlisted host call, and so what an interpreted callback
   * returns to it while it runs (`hostCallbackResult`). `unlisted`: a call outside the guard's
   * list, which may write now. Returns whether it runs as such; its caller ends it
   * (`hostReturned`).
   */
  hostCall(
    values: readonly unknown[],
    walk: (object: object) => Iterable<unknown>,
    unlisted = true,
  ): boolean {
    if (this.mode !== "load") return false;
    const log = this.log;
    if (unlisted) {
      log.hostSeq = this.seq;
      if (this.seq > log.maxObjectSeq) log.maxObjectSeq = this.seq;
    }
    this.reach(values, walk);
    this.hostCalls++;
    return true;
  }

  /** Load: the innermost host call returned or threw. */
  hostReturned(): void {
    this.hostCalls--;
  }

  /** Load: an interpreted callback returns or throws `value` to host code while a host call runs. */
  hostCallbackResult(value: unknown, walk: (object: object) => Iterable<unknown>): void {
    if (this.hostCalls > 0) this.reach([value], walk);
  }

  /** Load: whether host code can reach `object` (`hostReach`). */
  reaches(object: object): boolean {
    return this.log.hostReach.has(object);
  }

  /**
   * Load: interpreted code stored `values` into an object host code can reach (a member write, or
   * a mutating built-in's arguments), so host code can reach them too.
   */
  stored(values: readonly unknown[], walk: (object: object) => Iterable<unknown>): void {
    if (this.mode === "load") this.reach(values, walk);
  }

  /**
   * Load: host code may write what `values` reach. An object already in `hostReach` holds nothing
   * outside it (`stored` adds what is written into one later), so the walk stops there.
   */
  private reach(values: readonly unknown[], walk: (object: object) => Iterable<unknown>): void {
    const hostReach = this.log.hostReach;
    const stack: unknown[] = [...values];
    let walked = 0;
    while (stack.length > 0) {
      const next = stack.pop();
      // A function is followed only when the interpreter allocated it (a class constructor, which
      // holds its statics): an interpreted closure's handle runs under the guard, and host code's
      // own function is host code's.
      if (
        next === null ||
        (typeof next !== "object" && (typeof next !== "function" || !BORN.has(next))) ||
        hostReach.has(next)
      )
        continue;
      hostReach.add(next);
      walked++;
      for (const child of walk(next)) stack.push(child);
    }
    if (walked > 0) workCount("interp.update-guard.reach-objects", walked);
  }

  /**
   * The last load-time write of `object`; `host`: host code created it, so it may also read what
   * host code can reach (`reachSeq`).
   */
  private lastWrite(object: object, key: PropertyKey | undefined, host: boolean): number {
    const log = this.log;
    // Host code cannot have written what the re-run allocated.
    let last = 0;
    if (!this.fresh(object)) {
      if (host || log.hostReach.has(object)) last = log.hostSeq;
      if (host && log.reachSeq > last) last = log.reachSeq;
    }
    const writes = log.objects.get(object);
    if (writes === undefined) return last;
    if (writes.whole > last) last = writes.whole;
    if (key === undefined) {
      for (const seq of writes.keys.values()) if (seq > last) last = seq;
    } else {
      const seq = writes.keys.get(typeof key === "number" ? String(key) : key) ?? 0;
      if (seq > last) last = seq;
    }
    return last;
  }

  /** Rerun: a read of `object`'s member `key`; `host`: host code created `object`. */
  readKey(object: object, key: PropertyKey, host: boolean): void {
    if (this.log.maxObjectSeq <= this.seq) return;
    if (this.lastWrite(object, key, host) > this.seq)
      this.violate(`reads ${this.member(object, key)} before a later load-time statement wrote it`);
  }

  /**
   * Rerun: a call of `reader`, a read-only function a reactive factory returned, reads host state
   * as a read of an object host code created does.
   */
  readHost(reader: object): void {
    if (this.mode !== "rerun" || this.log.maxObjectSeq <= this.seq) return;
    if (this.lastWrite(reader, undefined, true) > this.seq)
      this.violate(
        `reads ${this.describe.object(reader)} before a later load-time statement wrote it`,
      );
  }

  /**
   * Rerun: `value` is read whole, by host code or a built-in that walks it (`JSON.stringify`,
   * `Object.keys`, a spread). `walk` names the objects a deep read reaches from one.
   */
  readWhole(
    value: unknown,
    walk: (object: object) => Iterable<unknown>,
    host: (object: object) => boolean,
  ): void {
    if (this.log.maxObjectSeq <= this.seq) return;
    const seen = new Set<object>();
    const stack: unknown[] = [value];
    while (stack.length > 0) {
      const next = stack.pop();
      if (next === null || (typeof next !== "object" && typeof next !== "function")) continue;
      if (seen.has(next)) continue;
      seen.add(next);
      if (this.lastWrite(next, undefined, host(next)) > this.seq)
        this.violate(
          `reads ${this.describe.object(next)} before a later load-time statement wrote it`,
        );
      for (const child of walk(next)) stack.push(child);
    }
  }

  /** Rerun: `object`, which host code holds, is read whole; what it reaches is not walked. */
  readHostWhole(object: object): never {
    return this.violate(`reads ${this.describe.object(object)} whole, which host code holds`);
  }

  private member(object: object, key: PropertyKey | undefined): string {
    const holder = this.describe.object(object);
    return key === undefined ? holder : `${holder}.${String(key)}`;
  }

  private violate(detail: string): never {
    const described = this.key === undefined ? detail : `${this.key} ${detail}`;
    this.violation ??= described;
    throw new UpdateGuardAbort(this.violation);
  }

  /** Commit: the re-run's writes join the log. */
  commit(): void {
    // A re-run statement's escapes replace its earlier run's.
    for (const key of new Set(this.owners.values())) this.log.escapes.delete(key);
    for (const apply of this.pending) apply();
  }
}
