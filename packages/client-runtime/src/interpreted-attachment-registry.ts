/**
 * Dormant attachment registration on interpreted bases: the interpreted counterpart of the ESM
 * `_$attach` port (`image/attachment-port.ts`). The shared client adapter fills it, only for the
 * application instance of a client NF record that carries `attachmentHooks`; program environments
 * and mounts never register. Nothing here renders, interprets or activates an attachment;
 * activation (`program-attachment-activation.ts`) reads these records.
 *
 * Example. `Row` renders `<li><button onClick={edit}>Edit</button></li>` for each row:
 *
 *     host     Row run           site: Row's declaration row, owner: the run's root
 *     element  <li> clone        site: the <li> element row, scope: Row's body scope
 *     element  <button> clone    site: the <button> element row, dispatchable: click → true
 *
 * HOSTS. Every run of a module component's body (rendered or called directly) and of a keyed
 * `For`'s row callback (the one arrow written as its content) registers one host under the Solid
 * owner current then, carrying the host's site ref: the component declaration's row, or the `For`
 * element's row (T4's static `hostOf`). A host is released with its owner, and its element records
 * with it.
 *
 * CONTINUITY. A host never claims a positional token (`beginAttachmentReveal`). The adapter hands
 * it one at registration from its own pairing: a component run takes its instance's token, which a
 * re-run keeps and a successor instance the update paired by source occurrence within its runtime
 * parent inherits (`HotRecord`); a keyed `For` row takes the token of the predecessor run's row of
 * the same `For` (origin through the update's correspondence), selector and key, the key occurring
 * once in both lists; outside an update a row takes only a held row's token. Any other host gets a
 * fresh token. A revert's re-runs pair with the instances
 * the update started from, so they take back their tokens. HELD tokens are those of instances the
 * adapter keeps through a commit or revert for a later render that claims them (a branch or a list
 * waiting for async data): a host registering with a held token claims it; a held token the
 * adapter stops holding without a claim was dropped (`onHoldsReleased`); a claiming host its own
 * app removes before it settles lost the claim (`onClaimLost`).
 *
 * ELEMENTS. Each clone of an intrinsic element with a roster row gets one element record in its
 * lexical host: the host of the nearest component run or `For` row up the scope chain its JSX
 * evaluated in, wherever it runs (a render prop another component calls, a function passed as
 * `For` children, a memo recomputed in a flush; `RelaxedAttachmentHooks`). The record holds its site ref, the captured scope (the
 * accessor is issued only when `accessor()` is first called), per DOM event whether its own
 * operand got a dispatcher, and its skeleton facts. A record is announced once the template's
 * queued operations (events included) ran, never during the sibling walk. It is released with the
 * Solid owner current when its template was cloned, which also covers a re-evaluation that
 * replaces the clone and a held host that is dropped.
 *
 * HANDLERS. Every function handler the template installs on a recorded element is a dispatcher:
 * it calls the element's override for that event when one is installed, otherwise the base
 * handler, with the receiver and exactly the arguments it was called with.
 *
 * ACTIVATION reads this registry by site ref (`hostsAt`, then `elementsAt` per host), observes
 * hosts as they settle at the microtask after they registered, once their body returned
 * (`onHostsSettled`, as `onAttachmentInstancesSettled` does for ESM) and elements
 * as they are announced (`onElementsAnnounced`), takes each element's own accessor and installs
 * or removes an override per element and event.
 */
import type { AuthoredSiteRef } from "@karst/atlas";

import { siteKey } from "./occurrence-rows";

type AnyFn = (...args: unknown[]) => unknown;

/** One child of an element in its template: static text, a nested element, or an inserted hole. */
export type InterpretedSkeletonSlotV1 =
  /** Static text, merged as the template merges it. */
  | "text"
  | "element"
  /** A hole between `<!--$-->`/`<!--/-->` markers. */
  | "hole"
  /** The element's only child, a hole inserted without markers. */
  | "sole-hole";

/** The parent of a recorded element within its template. */
export interface InterpretedSkeletonParentV1 {
  readonly tag: string;
  /** Its children in template order. */
  readonly slots: readonly InterpretedSkeletonSlotV1[];
  /** Whether it has a spread. */
  readonly spread: boolean;
}

/** Where a recorded element's clone sits: its parent's skeleton and its index among `slots`. */
export interface InterpretedAttachmentSkeletonV1 {
  /** Null for a template root, whose parent is not part of its template. */
  readonly parent: InterpretedSkeletonParentV1 | null;
  /** The element's index in `parent.slots`; 0 for a template root. */
  readonly index: number;
}

const NONE: ReadonlySet<never> = new Set();

/** One host registration: a component run or a `For` row of the application instance. */
export class InterpretedAttachmentHostV1 {
  /** Live element records lexically in this host. */
  readonly records = new Set<InterpretedAttachmentElementV1>();
  /**
   * The same records by `siteKey` of their site: built at the first `elementsAt`, kept current
   * after, so a dormant host never pays for it.
   */
  #bySite: Map<string, Set<InterpretedAttachmentElementV1>> | null = null;
  /** True once settled: the microtask after registration, its body having returned. */
  settled = false;
  /** False once released with its owner. */
  live = true;
  /**
   * Set at release when an in-place update of the application instance (a release, a preview, or
   * their revert) re-ran the host's owner; false when its own app removed it.
   */
  rerun = false;
  /** The continuity token: handed at registration by the adapter's pairing (the header's CONTINUITY). */
  t: object | null = null;
  /** Registered with a held token: it claimed that token (the header's CONTINUITY). */
  claimed = false;
  /** Called once at release, after `rerun` is set (`onReleased`). */
  #released: (() => void)[] | null = null;

  constructor(
    /** The component declaration's row, or the `For` element's row. */
    readonly site: AuthoredSiteRef,
    /** `siteKey(site)`. */
    readonly key: string,
    /** The Solid owner current at the render entry or row callback. */
    readonly owner: object,
  ) {}

  /** This host's continuity token. */
  continuity(): object {
    return (this.t ??= {});
  }

  /** Run `listener` once when the host is released, with `rerun` set. */
  onReleased(listener: () => void): void {
    (this.#released ??= []).push(listener);
  }

  /** Registry only. */
  released(rerun: boolean): void {
    this.live = false;
    this.rerun = rerun;
    const listeners = this.#released;
    this.#released = null;
    for (const listener of listeners ?? []) listener();
  }

  /** The live element records at `site`, in creation order. */
  elementsAt(site: AuthoredSiteRef): ReadonlySet<InterpretedAttachmentElementV1> {
    if (this.#bySite === null) {
      this.#bySite = new Map();
      for (const record of this.records) this.#index(record);
    }
    return this.#bySite.get(siteKey(site)) ?? NONE;
  }

  #index(record: InterpretedAttachmentElementV1): void {
    let atSite = this.#bySite!.get(record.key);
    if (atSite === undefined) this.#bySite!.set(record.key, (atSite = new Set()));
    atSite.add(record);
  }

  /** Registry only. */
  add(record: InterpretedAttachmentElementV1): void {
    this.records.add(record);
    if (this.#bySite !== null) this.#index(record);
  }

  /** Registry only. */
  delete(record: InterpretedAttachmentElementV1): void {
    this.records.delete(record);
    const atSite = this.#bySite?.get(record.key);
    atSite?.delete(record);
    if (atSite?.size === 0) this.#bySite!.delete(record.key);
  }
}

/** One recorded element clone of a host. */
export class InterpretedAttachmentElementV1 {
  /** Per DOM event (`click`), whether this element's own operand got a dispatcher. */
  #dispatchable: Map<string, boolean> | null = null;
  /** Handler overrides by DOM event; null while nothing is installed. */
  #overrides: Map<string, AnyFn> | null = null;
  #accessor: object | undefined;
  readonly #scope: unknown;
  readonly #issue: (scope: never) => object;
  readonly #parent: InterpretedSkeletonParentV1 | null;
  readonly #index: number;
  /** False once released. */
  live = true;

  constructor(
    readonly host: InterpretedAttachmentHostV1,
    /** The element's own roster row. */
    readonly site: AuthoredSiteRef,
    /** `siteKey(site)`. */
    readonly key: string,
    readonly node: Element,
    /** The Solid owner current when the template was cloned; releases the record. */
    readonly owner: object,
    parent: InterpretedSkeletonParentV1 | null,
    index: number,
    /** The evaluator's captured scope, and the instance's accessor issuer for it. */
    scope: unknown,
    issue: (scope: never) => object,
  ) {
    this.#parent = parent;
    this.#index = index;
    this.#scope = scope;
    this.#issue = issue;
  }

  /** Where this element's clone sits in its template. */
  get skeleton(): InterpretedAttachmentSkeletonV1 {
    return { parent: this.#parent, index: this.#index };
  }

  /**
   * The evaluator-issued accessor over the scope this element's JSX evaluated in, issued on the
   * first call: a getter per declaration-local binding, innermost first, a setter only for an
   * admitted `let` (`RelaxedInterpreterInstance.attachmentScope`).
   */
  accessor(): object {
    return (this.#accessor ??= this.#issue(this.#scope as never));
  }

  /** Whether this element's own `event` operand got a dispatcher; undefined: it installed none. */
  dispatches(event: string): boolean | undefined {
    return this.#dispatchable?.get(event);
  }

  /** The override installed for `event`, if any. */
  overrideOf(event: string): AnyFn | undefined {
    return this.#overrides?.get(event);
  }

  /** Install (a function) or remove (undefined) this element's override for `event`. */
  override(event: string, replacement: AnyFn | undefined): void {
    if (replacement === undefined) {
      this.#overrides?.delete(event);
      if (this.#overrides?.size === 0) this.#overrides = null;
      return;
    }
    (this.#overrides ??= new Map()).set(event, replacement);
  }

  /**
   * The operand the template installs for `event`: a non-function `base` (a `handleEvent` object,
   * an absent handler) unchanged, recorded as not dispatchable; a function wrapped in a dispatcher
   * that forwards its receiver and exactly its arguments to the override, else to `base`.
   */
  dispatcher(event: string, base: unknown): unknown {
    const dispatchable = typeof base === "function";
    (this.#dispatchable ??= new Map()).set(event, dispatchable);
    if (!dispatchable) return base;
    const record = this;
    return function interpretedAttachmentDispatch(this: unknown) {
      const replacement = record.#overrides?.get(event);
      // eslint-disable-next-line prefer-rest-params
      return Reflect.apply(replacement ?? (base as AnyFn), this, arguments);
    };
  }
}

/** Counters a test or measurement reads; the adapter advances them only with hooks on. */
export interface InterpretedAttachmentCountsV1 {
  /** Hosts registered. */
  readonly hosts: number;
  /** Element records created. */
  readonly records: number;
  /** Element scopes the evaluator captured and the adapter received. */
  readonly captured: number;
}

/** One store's interpreted attachment registrations. */
export class InterpretedAttachmentRegistryV1 {
  readonly #live = new Set<InterpretedAttachmentHostV1>();
  readonly #bySite = new Map<string, Set<InterpretedAttachmentHostV1>>();
  readonly #settledListeners = new Set<(hosts: readonly InterpretedAttachmentHostV1[]) => void>();
  readonly #elementListeners = new Set<
    (records: readonly InterpretedAttachmentElementV1[]) => void
  >();
  readonly #previewListeners = new Set<() => void>();
  readonly #rerunProbes = new Set<() => boolean>();
  readonly #holdListeners = new Set<() => void>();
  readonly #claimListeners = new Set<(token: object) => void>();
  /** Tokens of the instances the adapter holds for a later claim (the header's CONTINUITY). */
  #held: Set<object> = new Set();
  #holdReport = false;
  /** Hosts registered since the last microtask, settled at the next one. */
  #created: InterpretedAttachmentHostV1[] | undefined;
  #previewing = false;
  #liveRecords = 0;
  readonly #counts = { hosts: 0, records: 0, captured: 0 };

  // ── Activation side ──

  /** Every live host. */
  get live(): ReadonlySet<InterpretedAttachmentHostV1> {
    return this.#live;
  }

  /** The live hosts whose site ref is `site`. */
  hostsAt(site: AuthoredSiteRef): ReadonlySet<InterpretedAttachmentHostV1> {
    return this.#bySite.get(siteKey(site)) ?? NONE;
  }

  /**
   * Observe hosts at the microtask after they registered, once their body returned (interpreted
   * output never hydrates, so every host is settled then). Returns the unsubscribe function.
   */
  onHostsSettled(listener: (hosts: readonly InterpretedAttachmentHostV1[]) => void): () => void {
    this.#settledListeners.add(listener);
    return () => {
      this.#settledListeners.delete(listener);
    };
  }

  /**
   * Observe element records as they are announced: after their template's queued operations ran,
   * including records of hosts announced earlier. Returns the unsubscribe function.
   */
  onElementsAnnounced(
    listener: (records: readonly InterpretedAttachmentElementV1[]) => void,
  ): () => void {
    this.#elementListeners.add(listener);
    return () => {
      this.#elementListeners.delete(listener);
    };
  }

  /**
   * True while the store's application instance runs a preview: unaccepted source, which holds
   * activation (no environment opens or settles until it ends).
   */
  get previewing(): boolean {
    return this.#previewing;
  }

  /**
   * Observe the end of a preview (reverted or released), after the saved record re-ran. A preview
   * another one replaces does not end the hold: the saved record does not run between them.
   * Returns the unsubscribe function.
   */
  onPreviewEnded(listener: () => void): () => void {
    this.#previewListeners.add(listener);
    return () => {
      this.#previewListeners.delete(listener);
    };
  }

  /**
   * True while an application instance's update re-runs owners (its synchronous apply or revert,
   * or a held library instance it left behind going): an owner disposed now, an ESM `_$attach`
   * instance under an interpreted parent included, goes because of the update.
   */
  get rerunning(): boolean {
    for (const probe of this.#rerunProbes) if (probe()) return true;
    return false;
  }

  /** Whether the adapter holds the instance of `token` for a later claim. */
  isHeld(token: object): boolean {
    return this.#held.has(token);
  }

  /**
   * Observe, at a microtask, that the adapter stopped holding a token without a claim: its instance
   * was dropped. Returns the unsubscribe function.
   */
  onHoldsReleased(listener: () => void): () => void {
    this.#holdListeners.add(listener);
    return () => {
      this.#holdListeners.delete(listener);
    };
  }

  /**
   * Observe, at a microtask, a host that claimed a held token and was removed by its own app
   * before it settled: nothing else tells the claim's holder. Returns the unsubscribe function.
   */
  onClaimLost(listener: (token: object) => void): () => void {
    this.#claimListeners.add(listener);
    return () => {
      this.#claimListeners.delete(listener);
    };
  }

  /** Live element records across every host. */
  get liveRecords(): number {
    return this.#liveRecords;
  }

  get counts(): InterpretedAttachmentCountsV1 {
    return { ...this.#counts };
  }

  // ── Adapter side ──

  /**
   * Register a host under `owner` with continuity token `token`; the caller releases it with that
   * owner. A held token is claimed.
   */
  register(site: AuthoredSiteRef, owner: object, token: object): InterpretedAttachmentHostV1 {
    this.#counts.hosts += 1;
    const host = new InterpretedAttachmentHostV1(site, siteKey(site), owner);
    host.t = token;
    host.claimed = this.#held.delete(token);
    this.#live.add(host);
    let atSite = this.#bySite.get(host.key);
    if (atSite === undefined) this.#bySite.set(host.key, (atSite = new Set()));
    atSite.add(host);
    if (this.#created === undefined) {
      const created: InterpretedAttachmentHostV1[] = (this.#created = []);
      queueMicrotask(() => {
        if (this.#created === created) this.#created = undefined;
        const live = created.filter((item) => item.live);
        for (const item of live) item.settled = true;
        if (live.length === 0 || this.#settledListeners.size === 0) return;
        for (const listener of [...this.#settledListeners]) listener(live);
      });
    }
    this.#created.push(host);
    return host;
  }

  /** Release `host` and its remaining element records; `rerun`: an in-place update re-ran it. */
  releaseHost(host: InterpretedAttachmentHostV1, rerun: boolean): void {
    if (!host.live) return;
    this.#live.delete(host);
    const atSite = this.#bySite.get(host.key);
    atSite?.delete(host);
    if (atSite?.size === 0) this.#bySite.delete(host.key);
    this.release([...host.records]);
    host.released(rerun);
    if (host.claimed && !host.settled && !rerun && this.#claimListeners.size > 0)
      queueMicrotask(() => {
        for (const listener of [...this.#claimListeners]) listener(host.t!);
      });
  }

  /** Create one element record in `host`; `issue(scope)` issues its accessor on demand. */
  element<Scope>(
    host: InterpretedAttachmentHostV1,
    site: AuthoredSiteRef,
    node: Element,
    owner: object,
    parent: InterpretedSkeletonParentV1 | null,
    index: number,
    scope: Scope,
    issue: (scope: Scope) => object,
  ): InterpretedAttachmentElementV1 {
    this.#counts.records += 1;
    const record = new InterpretedAttachmentElementV1(
      host,
      site,
      siteKey(site),
      node,
      owner,
      parent,
      index,
      scope,
      issue as (scope: never) => object,
    );
    if (host.live) {
      host.add(record);
      this.#liveRecords += 1;
    } else record.live = false;
    return record;
  }

  /** Announce records whose template's queued operations ran. */
  announce(records: readonly InterpretedAttachmentElementV1[]): void {
    if (this.#elementListeners.size === 0) return;
    const live = records.filter((record) => record.live);
    if (live.length === 0) return;
    for (const listener of [...this.#elementListeners]) listener(live);
  }

  /** Release element records (their owner was disposed). */
  release(records: readonly InterpretedAttachmentElementV1[]): void {
    for (const record of records) {
      if (!record.live) continue;
      record.live = false;
      record.host.delete(record);
      this.#liveRecords -= 1;
    }
  }

  /** The adapter received one captured element scope. */
  captured(): void {
    this.#counts.captured += 1;
  }

  /** An application instance's `rerunning` probe; the result removes it (instance disposed). */
  addRerunProbe(probe: () => boolean): () => void {
    this.#rerunProbes.add(probe);
    return () => {
      this.#rerunProbes.delete(probe);
    };
  }

  /** The tokens the adapter holds now; a token it stops holding unclaimed is reported dropped. */
  hold(tokens: Set<object>): void {
    let released = false;
    for (const token of this.#held) {
      if (tokens.has(token)) continue;
      released = true;
      break;
    }
    this.#held = tokens;
    if (!released || this.#holdReport || this.#holdListeners.size === 0) return;
    this.#holdReport = true;
    queueMicrotask(() => {
      this.#holdReport = false;
      for (const listener of [...this.#holdListeners]) listener();
    });
  }

  /** Whether any token is held: the adapter's cheap check before recomputing them. */
  get holding(): boolean {
    return this.#held.size > 0;
  }

  // ── Application side ──

  /** A preview opened (`true`) or ended (`false`); its end notifies once the saved record re-ran. */
  preview(open: boolean): void {
    if (this.#previewing === open) return;
    this.#previewing = open;
    if (!open) for (const listener of [...this.#previewListeners]) listener();
  }
}

/** An interpreted image as attachment activation reads it. */
export interface InterpretedAttachmentBaseV1 {
  readonly registry: InterpretedAttachmentRegistryV1;
  /** Whether the image runs the declaration `slot` (`modulePath#localName`) interpreted now. */
  runs(slot: string): boolean;
}

const REGISTRIES = new WeakMap<object, InterpretedAttachmentRegistryV1>();

/** The registry of the store identified by `key`, created on first use. */
export function interpretedAttachmentRegistryV1(key: object): InterpretedAttachmentRegistryV1 {
  let registry = REGISTRIES.get(key);
  if (registry === undefined)
    REGISTRIES.set(key, (registry = new InterpretedAttachmentRegistryV1()));
  return registry;
}
