/**
 * Server-rendered observation evidence, render half.
 * The contract and codecs are `@karst/atlas` `ssr-observation-evidence.ts`; the compiler half is
 * `compile/identity-transform.ts` (SSR target) and `compile/tracking-hooks.ts`
 * `emitSsrTrackingScopes`; the browser half is `@karst/client-runtime/page-observation`.
 *
 * Problem. A server `<h3>` that never hydrates has no client registration. With tracking on, the
 * SSR projection writes `data-tro="<attempt>.<row>"` on each authored intrinsic and the render
 * sends, with the same shell, chunk or region record, a table that maps each row to its site and
 * server instance. This module mints those rows and instances while the render runs.
 *
 * Example (`App` uses `<InfoCard title="Orders"/>` at `s4` and `<InfoCard title="Customers"/>`
 * at `s5`): App's body is instance 0 (mount `entry`, parent null); each `InfoCard` body is a new
 * instance (1: use `s4`, parent 0; 2: use `s5`, parent 0); each `<h3>` is a row of its instance.
 *
 * Mounts. A body entered through its own `_$at` use names that use's site, or `use` when the
 * site's row is not proven (a module-scope helper's `<Badge/>`); one a Router mounts through
 * `_$route` is a `route` level; the render's own callback mounts the `entry`; anything else
 * (`<Dynamic>`, `lazy()`) is `other`. A direct call mints no instance: it runs in its caller's.
 *
 * Emitted calls (`_$track(...)` returns a {@link ServerTrackingTable}):
 * - `i()` at the top of an authored function: the instance whose body is running there.
 * - `r(instance, index)` at the top of the function holding an element: one row, its key.
 * - `w(use, instance)` at the top of the outermost function: the use called with its lexical
 *   parent, so a use the backend hoisted into a getter or a hole still names its author.
 * - `h(fn)` around each backend hole (`scope(fn)`): the hole's own numbering scope.
 * - `e(() => value)` around each escaped child (`escape(value)`): the child is evaluated in a hole
 *   scope, and a function value (a `For`'s mapped rows, which the live-hole engine evaluates and
 *   re-evaluates itself) runs again in that same scope, so a re-run mints at the positions of the
 *   first evaluation.
 *
 * Idempotency. Frames re-evaluates a live hole after the shell and streams it again when its HTML
 * differs. Every mint is numbered by its position in the evaluation that made it (a body run or a
 * hole evaluation) and memoized by that position, so a re-evaluation reuses its numbers, writes the
 * same attributes and adds nothing to the next table. A hole's identity is fixed when it is created.
 * Work that runs outside every scope (a section resumed after an `await`) numbers in a detached
 * scope: it always mints fresh rows and instances, never reuses another position's.
 *
 * Package output. A package component's first root element of a template result carries a
 * `component-use` row for the authored use; its descendants resolve through it in the browser.
 * Any other package output (deferred, text, a fragment's later roots) carries no attribute.
 *
 * Renders without an attempt (tracking off, a cacheable region artifact) have no
 * recorder: every call returns `undefined` or its input, and no attribute is written.
 */
import {
  SSR_EVIDENCE_BOUNDS_V1,
  ssrEvidenceKeyV1,
  withoutSsrEvidenceAttributesV1,
  type AuthoredSiteContainer,
  type AuthoredSiteRef,
  type SiteRecord,
  type SsrEvidenceInstanceRefV1,
  type SsrEvidenceInstanceV1,
  type SsrEvidenceRowV1,
  type SsrEvidenceSiteV1,
  type SsrEvidenceTableV1,
  type SourceOccurrenceKindV1,
} from "@karst/atlas";

/** One emitted row: `[container index, site id, content id, head]` (as the DOM table). */
type EmittedRow = readonly [number, string, string, { readonly kind: string }];

interface Site {
  readonly kind: SourceOccurrenceKindV1;
  readonly ref: AuthoredSiteRef;
}

/** One numbering scope: a body run, a hole evaluation, the render root or the detached scope. */
interface Scope {
  readonly recorder: SsrEvidenceRecorderV1;
  readonly key: string;
  counter: number;
  /** The instance whose authored code runs here; `undefined` never (null: root). */
  readonly instance: SsrEvidenceInstanceRefV1;
}

/** A use about to run: its site (null: a use whose row is not proven) and lexical parent. */
interface PendingUse {
  readonly site: Site | null;
  readonly parent: SsrEvidenceInstanceRefV1;
}

const declarationContainer = (slot: string): AuthoredSiteContainer => {
  const at = slot.lastIndexOf("#");
  return Object.freeze({
    kind: "declaration",
    declaration: Object.freeze({
      scope: "module",
      modulePath: slot.slice(0, at),
      localName: slot.slice(at + 1),
    }),
  });
};

const containerKey = (container: AuthoredSiteContainer): string => JSON.stringify(container);

/**
 * The evidence of one attempt (a bootstrap document or one region delivery): what has been minted
 * and what the next table carries.
 */
export class SsrEvidenceRecorderV1 {
  readonly attempt: string;
  readonly #containers = new Map<string, number>();
  readonly #sites = new Map<string, number>();
  /** Each frozen site (one per emitted row) and declaration slot resolves its index once. */
  readonly #siteIndex = new WeakMap<Site, number>();
  readonly #slotContainer = new Map<string, number>();
  readonly #memo = new Map<string, { readonly tag: string; readonly value: number }>();
  #containerCount = 0;
  #siteCount = 0;
  #instanceCount = 0;
  #rowCount = 0;
  #sent = { rows: 0, instances: 0, sites: 0, containers: 0 };
  #pendingContainers: AuthoredSiteContainer[] = [];
  #pendingSites: SsrEvidenceSiteV1[] = [];
  #pendingInstances: SsrEvidenceInstanceV1[] = [];
  #pendingRows: SsrEvidenceRowV1[] = [];
  #detachedCount = 0;
  /** Owner ids under which tracked bodies ran (a detached body without a use looks for one above it). */
  readonly #bodyOwners = new Set<string>();
  /** The scope of the render's own callback: the entry renders with no parent. */
  readonly root: Scope;
  /**
   * The parent of an instance the render's own callback creates without a use: `null` for the
   * entry or a chain's first route level, `"unavailable"` for a route level the Router places
   * under a layout level, as the document render records the same level.
   */
  readonly #rootParent: null | "unavailable";

  constructor(attempt: string, rootParent: null | "unavailable" = null) {
    this.attempt = attempt;
    this.root = { recorder: this, key: "", counter: 0, instance: null };
    this.#rootParent = rootParent;
  }

  /** A fresh detached scope: work outside every scope, whose parent is not known. */
  detached(): Scope {
    return {
      recorder: this,
      key: `~${this.#detachedCount++}`,
      counter: 0,
      instance: "unavailable",
    };
  }

  #container(container: AuthoredSiteContainer): number | undefined {
    const key = containerKey(container);
    let index = this.#containers.get(key);
    if (index === undefined) {
      if (this.#containerCount >= SSR_EVIDENCE_BOUNDS_V1.containers) return undefined;
      index = this.#containerCount++;
      this.#containers.set(key, index);
      this.#pendingContainers.push(container);
    }
    return index;
  }

  #site(site: Site): number | undefined {
    const known = this.#siteIndex.get(site);
    if (known !== undefined) return known;
    const key = `${site.kind}\0${containerKey(site.ref.container)}\0${site.ref.siteId}`;
    let index = this.#sites.get(key);
    if (index === undefined) {
      const container = this.#container(site.ref.container);
      if (container === undefined || this.#siteCount >= SSR_EVIDENCE_BOUNDS_V1.sites)
        return undefined;
      index = this.#siteCount++;
      this.#sites.set(key, index);
      this.#pendingSites.push(Object.freeze([site.kind, container, site.ref.siteId] as const));
    }
    this.#siteIndex.set(site, index);
    return index;
  }

  /** The next position of `scope`, and what was minted there before (if it was the same thing). */
  #position(
    scope: Scope,
    tag: string,
  ): { readonly key: string; readonly reused: number | undefined } {
    const key = `${scope.key}.${scope.counter++}`;
    const known = this.#memo.get(key);
    return { key, reused: known !== undefined && known.tag === tag ? known.value : undefined };
  }

  /** One row of `site` under `instance`, minted at the next position of `scope`; its key. */
  row(scope: Scope, site: Site, instance: SsrEvidenceInstanceRefV1): string | undefined {
    const siteIndex = this.#site(site);
    if (siteIndex === undefined) return undefined;
    const tag = `r${siteIndex}:${String(instance)}`;
    const { key, reused } = this.#position(scope, tag);
    if (reused !== undefined) return ssrEvidenceKeyV1(this.attempt, reused);
    if (this.#rowCount >= SSR_EVIDENCE_BOUNDS_V1.rows) return undefined;
    const row = this.#rowCount++;
    this.#pendingRows.push(Object.freeze([siteIndex, instance] as const));
    this.#memo.set(key, { tag, value: row });
    return ssrEvidenceKeyV1(this.attempt, row);
  }

  /**
   * The body scope of one instance of `slot`, minted at the next position of `scope`; undefined
   * when a bound is reached (the body then runs untracked). `use` is its own use; without one,
   * `route` says a Router mounted it as a route level.
   */
  instance(
    scope: Scope,
    slot: string,
    use: PendingUse | undefined,
    route: boolean,
    ownerId: string | undefined,
  ): Scope | undefined {
    let component = this.#slotContainer.get(slot);
    if (component === undefined) {
      component = this.#container(declarationContainer(slot));
      if (component !== undefined) this.#slotContainer.set(slot, component);
    }
    // Without a use: a body no tracked body is above (the render's root scope, or detached work
    // under no tracked body's owner: owner ids extend their parent's) is the entry or a chain's
    // first route level, with the root's parent; anything else is placed by a call the evidence
    // does not see (a Router route under a layout, `<Dynamic>`), so its parent is not known.
    const root =
      use === undefined &&
      (scope.instance === null ||
        (scope.instance === "unavailable" &&
          ownerId !== undefined &&
          ![...this.#bodyOwners].some((above) => ownerId !== above && ownerId.startsWith(above))));
    const mount: SsrEvidenceInstanceV1[1] | undefined =
      use !== undefined
        ? use.site === null
          ? "use"
          : this.#site(use.site)
        : route
          ? "route"
          : root
            ? "entry"
            : "other";
    if (component === undefined || mount === undefined) return undefined;
    const parent = use !== undefined ? use.parent : root ? this.#rootParent : "unavailable";
    if (ownerId !== undefined) this.#bodyOwners.add(ownerId);
    const tag = `i${component}:${String(mount)}:${String(parent)}`;
    const { key, reused } = this.#position(scope, tag);
    let instance = reused;
    if (instance === undefined) {
      if (this.#instanceCount >= SSR_EVIDENCE_BOUNDS_V1.instances) return undefined;
      instance = this.#instanceCount++;
      this.#pendingInstances.push(Object.freeze([component, mount, parent] as const));
      this.#memo.set(key, { tag, value: instance });
    }
    return { recorder: this, key, counter: 0, instance };
  }

  /** A hole created at the next position of `scope`: its scope, evaluated under the creator's instance. */
  hole(scope: Scope): Scope {
    const { key } = this.#position(scope, "h");
    this.#memo.set(key, { tag: "h", value: 0 });
    return { recorder: this, key, counter: 0, instance: scope.instance };
  }

  /** Entries minted since the last table, or undefined when there are none. */
  flush(): SsrEvidenceTableV1 | undefined {
    if (
      this.#pendingContainers.length === 0 &&
      this.#pendingSites.length === 0 &&
      this.#pendingInstances.length === 0 &&
      this.#pendingRows.length === 0
    )
      return undefined;
    const table: SsrEvidenceTableV1 = {
      attempt: this.attempt,
      offset: this.#sent,
      containers: this.#pendingContainers,
      sites: this.#pendingSites,
      instances: this.#pendingInstances,
      rows: this.#pendingRows,
    };
    this.#sent = {
      rows: this.#rowCount,
      instances: this.#instanceCount,
      sites: this.#siteCount,
      containers: this.#containerCount,
    };
    this.#pendingContainers = [];
    this.#pendingSites = [];
    this.#pendingInstances = [];
    this.#pendingRows = [];
    return table;
  }
}

const PLAIN_KEYS = new Set<PropertyKey>(["length", "name", "prototype"]);
/** A function with no own property beyond what every function has. */
const plainFunction = (fn: object): boolean =>
  Reflect.ownKeys(fn).every((key) => PLAIN_KEYS.has(key));

/** What `_$track(...)` returns to SSR code. */
export interface ServerTrackingTable {
  d<T>(definition: T): T;
  i(): SsrEvidenceInstanceRefV1 | undefined;
  r(instance: SsrEvidenceInstanceRefV1 | undefined, index: number): string | undefined;
  w<T>(use: T, instance: SsrEvidenceInstanceRefV1 | undefined): T;
  h<T>(fn: T): T;
  e<T>(child: () => T): T;
  /** An intrinsic spread's props without the evidence attributes (the row's attribute wins). */
  s<T>(props: T): T;
}

/**
 * The use row a compiled site names: its occurrence, `none` (control flow, fragment), or null when
 * its row is not proven (as the browser's `compiled-observation.ts` reads it).
 */
type UseRow = Site | "none" | null;

/**
 * One installation's SSR observation: the tables its modules register and the numbering stack its
 * renders share. Evaluation is synchronous, so one stack serves every render of the installation;
 * `recorder()` names the render whose code runs when the stack is empty.
 */
export class SsrObservationV1 {
  readonly #recorder: () => SsrEvidenceRecorderV1 | undefined;
  readonly #ownerId: () => string | undefined;
  readonly #stack: Scope[] = [];
  readonly #tables = new WeakMap<object, string>();
  readonly #useRows = new WeakMap<SiteRecord, UseRow>();
  /** Renders with a recorder now in flight; zero means no tracking work at all. */
  #active = 0;
  #pendingUse: PendingUse | undefined;
  /** The route level `_$route` is mounting (`route`), consumed by its body. */
  #pendingRoute: object | undefined;
  #lexical: { readonly parent: SsrEvidenceInstanceRefV1 } | undefined;

  readonly #omit: (props: object, hidden: (key: string | symbol) => boolean) => unknown;

  constructor(
    recorder: () => SsrEvidenceRecorderV1 | undefined,
    ownerId: () => string | undefined,
    omit: (props: object, hidden: (key: string | symbol) => boolean) => unknown,
  ) {
    this.#recorder = recorder;
    this.#ownerId = ownerId;
    this.#omit = omit;
  }

  /** A render with `recorder` started (`entered`) or settled. */
  activate(entered: boolean): void {
    this.#active += entered ? 1 : -1;
  }

  /** The scope code runs in now; undefined when the current render records nothing. */
  #current(): Scope | undefined {
    if (this.#active === 0) return undefined;
    const top = this.#stack.at(-1);
    if (top !== undefined) return top;
    return this.#recorder()?.detached();
  }

  /** `fn`, each call of which runs in a fresh copy of `hole` (so a re-run mints at the same positions). */
  #inHole<T extends Function>(hole: Scope, fn: T): T {
    const observation = this;
    return function (this: unknown, ...args: unknown[]) {
      return observation.#run({ ...hole, counter: 0 }, () => fn.apply(this, args));
    } as unknown as T;
  }

  #run<T>(scope: Scope, fn: () => T): T {
    this.#stack.push(scope);
    try {
      return fn();
    } finally {
      this.#stack.pop();
    }
  }

  /** Run a render's own callback in `recorder`'s root scope. */
  root<T>(recorder: SsrEvidenceRecorderV1 | undefined, fn: () => T): T {
    if (recorder === undefined) return fn();
    recorder.root.counter = 0;
    return this.#run(recorder.root, fn);
  }

  /** `_$track(slot, containers, rows, imports, sites)`. */
  table(
    slot: string,
    containers: readonly AuthoredSiteContainer[],
    rows: readonly EmittedRow[],
    _imports: unknown,
    sites: Readonly<Record<string, SiteRecord>> | undefined,
  ): ServerTrackingTable {
    const own: Site[] = rows.map(([container, siteId, , head]) =>
      Object.freeze({
        kind: head.kind === "intrinsic" ? ("intrinsic" as const) : ("component-use" as const),
        ref: Object.freeze({ container: containers[container]!, siteId }),
      }),
    );
    for (const record of Object.values(sites ?? {})) {
      const matching = rows.flatMap((row, index) =>
        row[1] === record.id && row[2] === record.nfId ? [index] : [],
      );
      const head = matching.length === 1 ? rows[matching[0]!]![3].kind : undefined;
      this.#useRows.set(
        record,
        head === "component" || head === "lexical"
          ? own[matching[0]!]!
          : head === "control-flow" || head === "fragment"
            ? "none"
            : null,
      );
    }
    const observation = this;
    return Object.freeze({
      d<T>(definition: T): T {
        if (typeof definition === "function") observation.#tables.set(definition, slot);
        return definition;
      },
      i(): SsrEvidenceInstanceRefV1 | undefined {
        return observation.#current()?.instance;
      },
      r(instance: SsrEvidenceInstanceRefV1 | undefined, index: number): string | undefined {
        if (instance === undefined) return undefined;
        const scope = observation.#current();
        const site = own[index];
        return scope === undefined || site === undefined
          ? undefined
          : scope.recorder.row(scope, site, instance);
      },
      w<T>(use: T, instance: SsrEvidenceInstanceRefV1 | undefined): T {
        if (instance === undefined || typeof use !== "function") return use;
        return ((...args: unknown[]) => {
          observation.#lexical = { parent: instance };
          try {
            return (use as (...a: unknown[]) => unknown)(...args);
          } finally {
            observation.#lexical = undefined;
          }
        }) as T;
      },
      h<T>(fn: T): T {
        if (typeof fn !== "function") return fn;
        const scope = observation.#current();
        return scope === undefined ? fn : observation.#inHole(scope.recorder.hole(scope), fn);
      },
      s<T>(props: T): T {
        return withoutSsrEvidenceAttributesV1(props, observation.#omit);
      },
      e<T>(child: () => T): T {
        const scope = observation.#current();
        if (scope === undefined) return child();
        const hole = scope.recorder.hole(scope);
        const value = observation.#run({ ...hole, counter: 0 }, child);
        // A function the engine marks (`$lhSkip`, `$slot`, ...) passes through: wrapping would hide it.
        return typeof value === "function" && plainFunction(value)
          ? observation.#inHole(hole, value)
          : value;
      },
    });
  }

  /** The slot of a tracked definition; undefined for one compiled without a table. */
  trackedSlot(definition: unknown): string | undefined {
    return typeof definition === "function" ? this.#tables.get(definition) : undefined;
  }

  /**
   * At a `_$at` wrapper's call: the use it opens (its site, null when the site's row is not proven,
   * and its lexical parent), or undefined when the render records nothing or the site is not a use.
   * Consumes the lexical parent `w` handed over; without one the parent is the instance running here.
   */
  useAt(site: object): PendingUse | undefined {
    const lexical = this.#lexical;
    this.#lexical = undefined;
    if (this.#active === 0) return undefined;
    const row = this.#useRows.get(site as SiteRecord);
    if (row === "none") return undefined;
    const scope = this.#current();
    if (scope === undefined) return undefined;
    return { site: row ?? null, parent: lexical !== undefined ? lexical.parent : scope.instance };
  }

  /** A written use with no `_$at` site (a module-scope unit's JSX head): its row is unproven. */
  unprovenUse(): PendingUse | undefined {
    const scope = this.#active === 0 ? undefined : this.#current();
    return scope === undefined ? undefined : { site: null, parent: scope.instance };
  }

  /**
   * `_$route(ref, route, mount)`: a Router mounts route level `ref` through `mount`; the body `ref`
   * runs synchronously inside it is a route level. Any other body sees no route.
   */
  route<T>(ref: object, mount: () => T): T {
    const previous = this.#pendingRoute;
    this.#pendingRoute = ref;
    try {
      return mount();
    } finally {
      this.#pendingRoute = previous;
    }
  }

  /** Run `fn` (which calls a project component) with `use` as the use its body takes. */
  withUse<T>(use: PendingUse | undefined, fn: () => T): T {
    if (use === undefined) return fn();
    this.#pendingUse = use;
    try {
      return fn();
    } finally {
      this.#pendingUse = undefined;
    }
  }

  /** Run one body of project component `ref`: a new instance when its definition is tracked. */
  body<T>(definition: unknown, run: () => T, ref: object): T {
    const use = this.#pendingUse;
    this.#pendingUse = undefined;
    this.#lexical = undefined;
    const route = this.#pendingRoute === ref;
    if (route) this.#pendingRoute = undefined;
    const slot = this.trackedSlot(definition);
    if (slot === undefined) return run();
    const scope = this.#current();
    const instance = scope?.recorder.instance(scope, slot, use, route, this.#ownerId());
    return instance === undefined ? run() : this.#run(instance, run);
  }

  /**
   * Package output of `use`: the first root element of a template result carries a
   * `component-use` row under the use's lexical parent. Anything else is returned unchanged.
   */
  packageOutput(result: unknown, use: PendingUse | undefined): unknown {
    if (
      use === undefined ||
      use.site === null ||
      result === null ||
      typeof result !== "object" ||
      Array.isArray(result)
    )
      return result;
    const node = result as { readonly t?: unknown };
    const first =
      typeof node.t === "string"
        ? node.t
        : Array.isArray(node.t) && typeof node.t[0] === "string"
          ? node.t[0]
          : undefined;
    if (first === undefined || Object.getPrototypeOf(result) !== Object.prototype) return result;
    const open = /^<([A-Za-z][A-Za-z0-9-]*)(?=[\s/>]|$)/u.exec(first);
    if (open === null) return result;
    const scope = this.#current();
    const key = scope?.recorder.row(scope, use.site, use.parent);
    if (key === undefined) return result;
    const injected = `${first.slice(0, open[0].length)} data-tro="${key}"${first.slice(open[0].length)}`;
    return typeof node.t === "string"
      ? { ...node, t: injected }
      : { ...node, t: [injected, ...(node.t as string[]).slice(1)] };
  }
}
