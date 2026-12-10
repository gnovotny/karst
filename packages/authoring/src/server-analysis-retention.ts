/**
 * Per-module server-analysis contributions retained across warm edits.
 *
 * Server references, the query census, the data-operations payload and the Router tree are
 * whole-project aggregates. Each module contributes parts to them: its declaration-index records,
 * its callable-analysis inputs, the closures and operation rows of its server functions. A part is
 * retained with the complete key of what it read: an explicit key of its
 * non-module inputs, the analysis context, and the NF id of its own module and of every other
 * module it read. A frame re-derives any part whose key no longer holds; it reuses the rest,
 * and callers assemble the aggregates from
 * reused and new parts. A part may also hold a read key, which names what it read below module
 * granularity (a closure's, `analyzeProjectCallables`): it outlives a change to a module it read
 * while that key holds, and a changed module keeps only such parts.
 *
 * Retention is in memory and byte-accounted in the project's analysis cache (the semantic
 * fact-page budget) as each part is retained; eviction drops a module's parts. Parts hold NF nodes
 * of their module, so a contribution is also charged its module's tree. A module with no retained
 * parts (a new module, eviction, a restarted process) is derived again and counted cold, unless
 * its frame restores it from the restart snapshot: the caller retains a value decoded from stored
 * bytes under the current key, or adopts one under the restore guard, and the module is counted
 * restored. Two kinds of part a restart holds are not stored, and count on their own:
 * `parts.assembled` for a part assembled at restart from other parts, and `parts.adopted-lazy` for
 * a part a pure function of its module yields, derived at its first read and then counted
 * `parts.materialized`. A module with neither a stored nor a derived part counts `modules.adopted`;
 * one whose lazy part a frame materialized counts `modules.materialized`, not reused.
 *
 * The same budget charges provider-wide values the owner provider retains beside the contributions
 * (`hold`, `heldValuesV1`): per-module execution selections.
 */
import { canonicalBytewiseCompare } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import type { ClientRestoreGuardV1 } from "@karst/client-compiler/session-compile";

import {
  createProjectAnalysisCacheOwnerV1,
  type ProjectAnalysisCacheOwnerV1,
} from "./project-analysis-cache.js";

const UNDER_VITEST =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    ?.VITEST === "true";

/**
 * The fallback of a per-module census parts derivation (the `auxiliary` parts): the whole
 * derivation, which raises a refusal in cold order. A refusal (an error with a diagnostic code) falls
 * back and counts `service.server-analysis.census-parts.fallback`. Any other error is a fault of
 * the parts path: rethrown under Vitest, else it falls back too and counts `…fallback.fault`.
 */
export function censusPartsFallbackV1<T>(whole: () => Promise<T>): (error: unknown) => Promise<T> {
  return (error) => {
    const code = (error as { readonly code?: unknown } | null | undefined)?.code;
    if (typeof code === "string" && /^KST_[A-Z0-9_]+$/u.test(code)) {
      workCount("service.server-analysis.census-parts.fallback");
    } else if (UNDER_VITEST) {
      throw error;
    } else {
      workCount("service.server-analysis.census-parts.fallback.fault");
    }
    return whole();
  };
}

interface RetainedPartV1 {
  /** The complete key over module ids; replaced when the part is reused by its read key. */
  key: string;
  /** Module paths the part read, its own included; their NF ids are in `key`. */
  readonly reads: readonly string[];
  /** The context and the part's read key (`ServerAnalysisPartV1.readKey`), when it has one. */
  readonly readKey?: string;
  value: unknown;
  /** A part whose value is derived at its first read (`ServerAnalysisFrameV1.adoptLazy`). */
  materialize?: () => unknown;
  readonly bytes: number;
}

function partValueV1(part: RetainedPartV1): unknown {
  if (part.materialize !== undefined) {
    part.value = part.materialize();
    part.materialize = undefined;
  }
  return part.value;
}

interface ModuleContributionV1 {
  /**
   * The module's NF id when its parts were derived. A part with a read key may be older: it is
   * carried over when the module changes.
   */
  readonly id: string;
  /** Approximate bytes of the module's NF tree, which its parts hold. */
  readonly treeBytes: number;
  readonly parts: Map<string, RetainedPartV1>;
}

/** One derivation's view of the retained contributions. */
export interface ServerAnalysisFrameV1 {
  /**
   * `path`'s part `name`: reused when the part's key holds
   * (`key`, the context and the NF ids of the modules it read), otherwise derived and retained.
   * `derive` names the modules it read beside `path` and an approximate retained size.
   */
  part<T>(path: string, name: string, key: string, derive: () => ServerAnalysisPartV1<T>): T;
  partAsync<T>(
    path: string,
    name: string,
    key: string,
    derive: () => Promise<ServerAnalysisPartV1<T>>,
  ): Promise<T>;
  /**
   * The reusable retained value of `path`'s part `name`, or undefined (see `part`). A part
   * retained with a read key (`ServerAnalysisPartV1.readKey`) whose module key no longer holds is
   * reused when `readKeyOf` gives its read key now; it is then keyed by the current module ids.
   */
  reuse<T>(
    path: string,
    name: string,
    key: string,
    readKeyOf?: (value: T) => string | undefined,
  ): T | undefined;
  /** Retain a part derived outside `part`, for a part whose derivation is shared across modules. */
  retain<T>(path: string, name: string, key: string, part: ServerAnalysisPartV1<T>): T;
  /**
   * Replace a reused part's value with an equal one, as when an equal module (same NF id) is held
   * as another node and the part is rebound to it. Neither its key nor its size changes.
   */
  refresh<T>(path: string, name: string, value: T): T;
  /**
   * `path`'s restart snapshot value, when this frame restores (`restored` of the frame input);
   * the caller retains what it accepts with `restored: true`.
   */
  restored(path: string): unknown;
  /**
   * Use a part decoded from the restart snapshot under the frame's restore guard: its module
   * counts as restored, and the part is retained under `key` only when recovery accepts the attempt.
   */
  adopt<T>(path: string, name: string, key: string, part: ServerAnalysisPartV1<T>): T;
  /**
   * Under the restore guard, a part a restart does not read and the snapshot does not store: a
   * pure function of the restored module. Its value is derived at its first read and counted then;
   * `part` names its reads.
   */
  adoptLazy<T>(
    path: string,
    name: string,
    key: string,
    derive: () => T,
    part?: Omit<ServerAnalysisPartV1<T>, "value" | "restored">,
  ): void;
  /**
   * Retain a part assembled from this frame's other parts: under the restore guard when the frame
   * restores, where the assembly is counted and derives nothing else, otherwise `retain`.
   */
  assembled<T>(path: string, name: string, key: string, part: ServerAnalysisPartV1<T>): T;
  /**
   * A project-wide value an earlier frame shared under `name`, which its reader validates itself;
   * none when the frame derives every part (`affected: "all"`: an opening or a recovery).
   */
  shared<T>(name: string): T | undefined;
  /**
   * Retain a project-wide value under `name`, charged `bytes` (undefined drops it); under the
   * restore guard when the frame restores.
   */
  share<T>(name: string, value: T | undefined, bytes: number): void;
  /**
   * Count each module of `paths` as reused, materialized, adopted, restored, re-derived or cold and
   * report each module this frame derived or restored.
   */
  finish(paths: Iterable<string>, observe?: (path: string) => void): void;
}

export interface ServerAnalysisPartV1<T> {
  readonly value: T;
  /** Modules read besides the part's own; absent, only its own. */
  readonly reads?: Iterable<string>;
  /** Approximate retained bytes; absent, a small fixed size. */
  readonly bytes?: number;
  /** The value came from the restart snapshot (`ServerAnalysisFrameV1.restored`), not a derivation. */
  readonly restored?: true;
  /**
   * A key that names every input the part read by content, below module granularity (a
   * declaration's id, not its module's). The part then outlives changes to the modules it read:
   * `reuse` with `readKeyOf` reuses it while the context and the read key hold.
   */
  readonly readKey?: string;
  /**
   * A cache inside one producer that counts its own reuse (the census parts): retaining it does
   * not count its module as derived (`finish`), so module counts and reports stay the projection's.
   */
  readonly auxiliary?: true;
}

export interface ServerAnalysisRetentionV1 {
  /**
   * One derivation over `modules` (path to NF id of every module the analysis can read).
   * `affected` is the preparer's affected set; `"all"` derives every part (an opening or a recovery)
   * and retains the result. `context` keys every part: derivation context and analysis-wide inputs.
   * `treeBytes` approximates each module's NF tree. `restored` holds restart snapshot values by
   * module path, opaque to the retention; the caller that admits them checks the result. `guard`
   * is the restore attempt's guard, which `adopt` requires.
   */
  frame(
    input: Readonly<{
      modules: ReadonlyMap<string, string>;
      affected: ReadonlySet<string> | "all";
      context: string;
      treeBytes?: ReadonlyMap<string, number>;
      restored?: ReadonlyMap<string, unknown>;
      guard?: ClientRestoreGuardV1;
    }>,
  ): ServerAnalysisFrameV1;
  /**
   * Charge a provider-wide value retained beside the contributions (an execution selection)
   * under `key`; `evict` drops the value when the budget evicts it. Holding `key`
   * again replaces its charge.
   */
  hold(key: string, bytes: number, evict: () => void): void;
  /** Stop charging `key`; the caller no longer retains its value. */
  release(key: string): void;
  /** Re-home the byte accounting in `cache`, the project's shared analysis cache. */
  useCache(cache: ProjectAnalysisCacheOwnerV1): void;
  /** The modules holding a lazily adopted part no read has derived yet. */
  lazyModules(): readonly string[];
  /** Derive `path`'s unread lazy parts, as their first read would. */
  materializeLazyParts(path: string): void;
  /** Every retained part with its current value, by module path and part name, for inspection. */
  retainedParts(): readonly Readonly<{
    path: string;
    name: string;
    key: string;
    reads: readonly string[];
    value: unknown;
  }>[];
}

const PART_BYTES = 256;
const MODULE_BYTES = 512;

/**
 * `name` names the retention's counters
 * (`service.<name>.modules.{reused,materialized,adopted,restored,rederived,cold}`,
 * `service.<name>.parts.{adopted-lazy,assembled,materialized}`) and its analysis-cache entries. Server analysis and server emission each keep one.
 */
export function createServerAnalysisRetentionV1(
  name = "server-analysis",
): ServerAnalysisRetentionV1 {
  const cacheKey = (path: string): string => `${name}\0${path}`;
  const count = (counter: string): void => {
    workCount(`service.${name}.${counter}`);
  };
  const modules = new Map<string, ModuleContributionV1>();
  let cache = createProjectAnalysisCacheOwnerV1();
  const account = (path: string, contribution: ModuleContributionV1): void => {
    let bytes = MODULE_BYTES + contribution.treeBytes;
    for (const part of contribution.parts.values()) bytes += part.bytes;
    cache.retain({
      key: cacheKey(path),
      class: "decoded",
      bytes,
      // The cache holds one entry per path: the current contribution's.
      evict: () => modules.delete(path),
    });
  };
  const drop = (path: string): void => {
    modules.delete(path);
    cache.release(cacheKey(path));
  };
  const held = new Map<string, Readonly<{ bytes: number; evict: () => void }>>();
  const accountHeld = (
    key: string,
    value: Readonly<{ bytes: number; evict: () => void }>,
  ): void => {
    cache.retain({
      key: `${name}\0held\0${key}`,
      class: "decoded",
      bytes: value.bytes,
      evict: () => {
        held.delete(key);
        value.evict();
      },
    });
  };
  const hold = (key: string, bytes: number, evict: () => void): void => {
    const value = Object.freeze({ bytes, evict });
    held.set(key, value);
    accountHeld(key, value);
  };
  const release = (key: string): void => {
    held.delete(key);
    cache.release(`${name}\0held\0${key}`);
  };
  /** Project-wide values frames share (`ServerAnalysisFrameV1.share`). */
  const sharedValues = new Map<string, unknown>();
  return Object.freeze({
    hold,
    release,
    useCache(next: ProjectAnalysisCacheOwnerV1): void {
      if (next === cache) return;
      for (const path of modules.keys()) cache.release(cacheKey(path));
      for (const key of held.keys()) cache.release(`${name}\0held\0${key}`);
      cache = next;
      for (const [path, contribution] of [...modules]) account(path, contribution);
      for (const [key, value] of [...held]) accountHeld(key, value);
    },
    lazyModules: () =>
      [...modules]
        .filter(([, contribution]) =>
          [...contribution.parts.values()].some((part) => part.materialize !== undefined),
        )
        .map(([path]) => path),
    materializeLazyParts(path: string): void {
      for (const part of modules.get(path)?.parts.values() ?? []) {
        if (part.materialize === undefined) continue;
        count("parts.materialized");
        partValueV1(part);
      }
    },
    retainedParts() {
      return [...modules].flatMap(([path, contribution]) =>
        [...contribution.parts].map(([name, part]) =>
          Object.freeze({
            path,
            name,
            key: part.key,
            reads: part.reads,
            value: partValueV1(part),
          }),
        ),
      );
    },
    frame(input: Parameters<ServerAnalysisRetentionV1["frame"]>[0]): ServerAnalysisFrameV1 {
      const derived = new Set<string>();
      /** Modules a part was stored for in this frame: a changed one is rebased at its first. */
      const started = new Set<string>();
      /** Modules with a part this frame derived rather than restored. */
      const fresh = new Set<string>();
      /** Modules with a part this frame decoded from stored bytes. */
      const stored = new Set<string>();
      /** Modules with a lazy part this frame read for the first time. */
      const materialized = new Set<string>();
      const valueOf = (path: string, part: RetainedPartV1): unknown => {
        if (part.materialize !== undefined) {
          materialized.add(path);
          count("parts.materialized");
        }
        return partValueV1(part);
      };
      /** Modules this frame found without retained parts. */
      const cold = new Set<string>();
      const keyOf = (key: string, reads: readonly string[]): string | undefined => {
        let text = `${input.context}\0${key}`;
        for (const read of reads) {
          const id = input.modules.get(read);
          if (id === undefined) return undefined;
          text += `\0${read}\0${id}`;
        }
        return text;
      };
      /** Parts this frame reused or stored, by `path\0name`. */
      const touched = new Set<string>();
      /** Modules this frame moved onto their current id, keeping only their read-keyed parts. */
      const rebased = new Set<string>();
      /**
       * `path`'s contribution on its changed module's id `id`: only the parts with a read key stay,
       * since they name what they read below module granularity. Undefined when none does.
       */
      const rebase = (
        path: string,
        contribution: ModuleContributionV1,
        id: string,
      ): ModuleContributionV1 | undefined => {
        rebased.add(path);
        const parts = new Map(
          [...contribution.parts].filter(([, part]) => part.readKey !== undefined),
        );
        if (parts.size === 0) return undefined;
        const next: ModuleContributionV1 = Object.freeze({
          id,
          treeBytes: input.treeBytes?.get(path) ?? 0,
          parts,
        });
        modules.set(path, next);
        account(path, next);
        return next;
      };
      const retained = (
        path: string,
        name: string,
        key: string,
        readKeyOf?: (value: never) => string | undefined,
      ): RetainedPartV1 | undefined => {
        const contribution = modules.get(path);
        if (contribution === undefined) {
          cold.add(path);
          return undefined;
        }
        const part = contribution.parts.get(name);
        // The affected set schedules analysis, but equal complete inputs retain the part.
        // An importer can be affected by another declaration without changing what this part read.
        if (part === undefined || input.affected === "all") return undefined;
        const full = keyOf(key, part.reads);
        if (full !== part.key) {
          // A module it read changed: reused only when what it read did not.
          if (
            full === undefined ||
            part.readKey === undefined ||
            part.materialize !== undefined ||
            readKeyOf === undefined
          ) {
            return undefined;
          }
          const now = readKeyOf(part.value as never);
          if (now === undefined || `${input.context}\0${now}` !== part.readKey) return undefined;
          part.key = full;
        }
        cache.touch(cacheKey(path));
        touched.add(`${path}\0${name}`);
        return part;
      };
      const store = <T>(
        path: string,
        name: string,
        key: string,
        part: ServerAnalysisPartV1<T>,
        materialize?: () => T,
      ): T => {
        const reads = [...new Set([path, ...(part.reads ?? [])])].sort(canonicalBytewiseCompare);
        const full = keyOf(key, reads);
        const id = input.modules.get(path);
        let contribution: ModuleContributionV1 | undefined = modules.get(path);
        // A changed module's earlier parts are stale, but for those with a read key; it starts
        // over on its first part here.
        if (contribution !== undefined && !started.has(path) && contribution.id !== id) {
          contribution = id === undefined ? undefined : rebase(path, contribution, id);
        }
        started.add(path);
        if (part.auxiliary !== true) derived.add(path);
        touched.add(`${path}\0${name}`);
        if (id === undefined) return part.value;
        if (contribution === undefined) {
          contribution = Object.freeze({
            id,
            treeBytes: input.treeBytes?.get(path) ?? 0,
            parts: new Map(),
          });
          modules.set(path, contribution);
        }
        // A part that read a module outside the analyzed project has no complete key.
        if (full === undefined) contribution.parts.delete(name);
        else {
          contribution.parts.set(name, {
            key: full,
            reads: Object.freeze(reads),
            ...(part.readKey === undefined ? {} : { readKey: `${input.context}\0${part.readKey}` }),
            value: part.value,
            ...(materialize === undefined ? {} : { materialize }),
            bytes: part.bytes ?? PART_BYTES,
          });
        }
        account(path, contribution);
        return part.value;
      };
      const retain = <T>(
        path: string,
        name: string,
        key: string,
        part: ServerAnalysisPartV1<T>,
      ): T => {
        if (part.auxiliary !== true) (part.restored === true ? stored : fresh).add(path);
        return store(path, name, key, part);
      };
      /** Retain only when recovery accepts the attempt. */
      const guarded = <T>(
        path: string,
        name: string,
        key: string,
        part: ServerAnalysisPartV1<T>,
        materialize?: () => T,
      ): void => {
        if (input.guard === undefined) throw new TypeError("adopting a part requires a guard");
        started.add(path);
        derived.add(path);
        input.guard.use(() => {
          store(path, name, key, part, materialize);
        });
      };
      const adopt = <T>(
        path: string,
        name: string,
        key: string,
        part: ServerAnalysisPartV1<T>,
      ): T => {
        stored.add(path);
        guarded(path, name, key, part);
        return part.value;
      };
      return Object.freeze({
        reuse<T>(
          path: string,
          name: string,
          key: string,
          readKeyOf?: (value: T) => string | undefined,
        ): T | undefined {
          const part = retained(path, name, key, readKeyOf);
          return part === undefined ? undefined : (valueOf(path, part) as T);
        },
        retain,
        restored: (path: string): unknown => input.restored?.get(path),
        adopt,
        adoptLazy<T>(
          path: string,
          name: string,
          key: string,
          derive: () => T,
          part: Omit<ServerAnalysisPartV1<T>, "value" | "restored"> = {},
        ): void {
          count("parts.adopted-lazy");
          guarded(path, name, key, { ...part, value: undefined }, derive);
        },
        assembled<T>(path: string, name: string, key: string, part: ServerAnalysisPartV1<T>): T {
          if (input.guard === undefined) return retain(path, name, key, part);
          count("parts.assembled");
          guarded(path, name, key, part);
          return part.value;
        },
        refresh<T>(path: string, name: string, value: T): T {
          const part = modules.get(path)?.parts.get(name);
          if (part !== undefined) {
            part.value = value;
            part.materialize = undefined;
          }
          return value;
        },
        part<T>(path: string, name: string, key: string, derive: () => ServerAnalysisPartV1<T>): T {
          const part = retained(path, name, key);
          return part !== undefined
            ? (valueOf(path, part) as T)
            : retain(path, name, key, derive());
        },
        async partAsync<T>(
          path: string,
          name: string,
          key: string,
          derive: () => Promise<ServerAnalysisPartV1<T>>,
        ): Promise<T> {
          const part = retained(path, name, key);
          return part !== undefined
            ? (valueOf(path, part) as T)
            : retain(path, name, key, await derive());
        },
        shared: <T>(key: string): T | undefined =>
          input.affected === "all" ? undefined : (sharedValues.get(key) as T | undefined),
        share<T>(key: string, value: T | undefined, bytes: number): void {
          const put = (): void => {
            if (value === undefined) {
              sharedValues.delete(key);
              release(`shared\0${key}`);
              return;
            }
            sharedValues.set(key, value);
            hold(`shared\0${key}`, bytes, () => sharedValues.delete(key));
          };
          if (input.guard === undefined) put();
          else input.guard.use(put);
        },
        finish(paths: Iterable<string>, observe?: (path: string) => void): void {
          // A module that left the project drops its parts; one that changed since its parts were
          // derived keeps only those with a read key: the others could not be reused under its
          // current id.
          for (const [path, contribution] of [...modules]) {
            const id = input.modules.get(path);
            if (id === undefined) drop(path);
            else if (id !== contribution.id && rebase(path, contribution, id) === undefined) {
              drop(path);
            }
          }
          // Of a changed module's read-keyed parts, those this frame neither reused nor derived
          // (a root that is gone) go.
          for (const path of rebased) {
            const contribution = modules.get(path);
            if (contribution === undefined) continue;
            for (const [name, part] of [...contribution.parts]) {
              if (part.readKey !== undefined && !touched.has(`${path}\0${name}`)) {
                contribution.parts.delete(name);
              }
            }
            if (contribution.parts.size === 0) drop(path);
            else account(path, contribution);
          }
          for (const path of [...new Set(paths)].sort(canonicalBytewiseCompare)) {
            if (!derived.has(path)) {
              count(`modules.${materialized.has(path) ? "materialized" : "reused"}`);
              continue;
            }
            count(
              `modules.${
                fresh.has(path)
                  ? cold.has(path) || input.affected === "all"
                    ? "cold"
                    : "rederived"
                  : stored.has(path)
                    ? "restored"
                    : "adopted"
              }`,
            );
            observe?.(path);
          }
        },
      });
    },
  });
}

/** Values retained per owner object (a fact snapshot, a client owner), held by a retention. */
export interface HeldValuesV1<K extends object, V> {
  get(owner: K): V | undefined;
  /**
   * Retain `value` for `owner`, charged `bytes`. Beside it stays only `keep`'s value (the basis it
   * was derived from), or without `keep` the latest other value: a basis and its latest candidate.
   */
  set(owner: K, value: V, bytes: number, keep?: K): void;
}

export function heldValuesV1<K extends object, V>(
  retention: ServerAnalysisRetentionV1,
  name: string,
): HeldValuesV1<K, V> {
  const values = new WeakMap<K, V>();
  /** Held values in retention order, by their charge key. */
  let held: Array<Readonly<{ key: string; owner: WeakRef<K> }>> = [];
  let sequence = 0;
  return Object.freeze({
    get: (owner: K) => values.get(owner),
    set(owner: K, value: V, bytes: number, keep?: K): void {
      const others = held.filter((row) => row.owner.deref() !== owner);
      const kept =
        keep === undefined ? others.slice(-1) : others.filter((row) => row.owner.deref() === keep);
      for (const row of held) {
        if (kept.includes(row)) continue;
        retention.release(row.key);
        const prior = row.owner.deref();
        if (prior !== undefined) values.delete(prior);
      }
      held = kept;
      const key = `${name}\0${sequence++}`;
      const ref = new WeakRef(owner);
      values.set(owner, value);
      held.push(Object.freeze({ key, owner: ref }));
      retention.hold(key, bytes, () => {
        held = held.filter((row) => row.key !== key);
        const current = ref.deref();
        if (current !== undefined && values.get(current) === value) values.delete(current);
      });
    },
  });
}

const RETENTIONS = new WeakMap<object, readonly ServerAnalysisRetentionV1[]>();

/** Bind the retentions an owner provider derives through to that provider. */
export function registerServerAnalysisRetentionV1(
  owner: object,
  ...retentions: ServerAnalysisRetentionV1[]
): void {
  RETENTIONS.set(owner, Object.freeze(retentions));
}

/** The retentions of an owner provider, so its composition can account them in the shared cache. */
export function serverAnalysisRetentionsOfV1(owner: object): readonly ServerAnalysisRetentionV1[] {
  return RETENTIONS.get(owner) ?? [];
}
