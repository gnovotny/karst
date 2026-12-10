/**
 * The registration journal over the Router's action registry (`InstanceEnvironment.registrations`,
 * `@karst/nf-interpreter`). Router's `action(...)` puts its result in a module-private Map, url to
 * action, which form-submit delegation reads; `patches/@solidjs__router@<version>.patch` exports it
 * as `_$actionRegistry`, and as `_$actionPrior` what each action's url held when it registered. An
 * in-place update that re-runs, adds or removes a module-scope action journals it here: a revert
 * restores what the re-run set, a commit gives each url an action the update discarded held back
 * to its earlier holder. The server Router never registers, so there the attempt is empty.
 */
import type {
  RegistrationAttempt,
  RegistrationJournal,
  RegistrationLedger,
} from "@karst/nf-interpreter/evaluator";

type Registry = Map<unknown, unknown>;

/** The action registries the Router namespaces among `namespaces` export, each once, with priors. */
function registriesOf(
  namespaces: Iterable<Readonly<Record<string, unknown>>>,
): Map<Registry, WeakMap<object, unknown> | undefined> {
  const found = new Map<Registry, WeakMap<object, unknown> | undefined>();
  for (const namespace of namespaces) {
    const registry = Object.hasOwn(namespace, "_$actionRegistry")
      ? namespace["_$actionRegistry"]
      : undefined;
    const prior = Object.hasOwn(namespace, "_$actionPrior")
      ? namespace["_$actionPrior"]
      : undefined;
    if (registry instanceof Map)
      found.set(
        registry as Registry,
        prior instanceof WeakMap ? (prior as WeakMap<object, unknown>) : undefined,
      );
  }
  return found;
}

/** The url an action registers under (`toAction`), if `value` is one. */
function urlOf(value: unknown): unknown {
  return typeof value === "function" ? (value as { url?: unknown }).url : undefined;
}

/** One instance's journal; the client also hands its registrations over to a fresh instance. */
export interface RouterActionJournal extends RegistrationJournal {
  /**
   * The instance is replaced or failed: each url its actions hold goes back to what it held
   * before the instance first registered it. The returned function puts the instance's actions
   * back where nothing registered since (the replacement was abandoned and retired).
   */
  retire(): () => void;
}

/**
 * A journal over the action registries of the host library namespaces `namespaces()` answers when
 * an attempt begins: the namespaces whose `action` the instance calls. None found: no attempt, so
 * the update falls back, unless `registers` is false: the server's Router build registers
 * nothing (`toAction` registers only off the server), so there an attempt over no registry is
 * exact and empty.
 */
export function routerActionJournal(
  namespaces: () => Iterable<Readonly<Record<string, unknown>>>,
  registers = true,
): RouterActionJournal {
  /**
   * Per registry, what each url the instance registered held before its first registration (a
   * library's action, made when it loaded; undefined: nothing): what a fresh start without the
   * instance's action holds there.
   */
  const earlier = new Map<Registry, Map<unknown, unknown>>();
  /** The actions the instance registered, at load or in a committed re-run, and not dropped. */
  const mine = new Set<unknown>();
  /** The registries load-time actions register in, read at the first. */
  let loaded: ReturnType<typeof registriesOf> | undefined;
  const earlierOf = (registry: Registry) => {
    let held = earlier.get(registry);
    if (held === undefined) earlier.set(registry, (held = new Map()));
    return held;
  };
  /** The url leaves the instance: back to its earlier holder. */
  const giveBack = (registry: Registry, key: unknown): unknown => {
    const before = earlier.get(registry)?.get(key);
    earlier.get(registry)?.delete(key);
    if (before === undefined) registry.delete(key);
    else registry.set(key, before);
    return before;
  };
  return {
    retire(): () => void {
      const given: [Registry, unknown, unknown, unknown][] = [];
      for (const registry of earlier.keys())
        for (const [key, value] of [...registry])
          if (mine.has(value)) given.push([registry, key, value, giveBack(registry, key)]);
      mine.clear();
      return () => {
        for (const [registry, key, value, before] of given)
          if (before === undefined ? !registry.has(key) : registry.get(key) === before) {
            earlierOf(registry).set(key, before);
            registry.set(key, value);
            mine.add(value);
          }
      };
    },
    registered(made: unknown): void {
      if (!registers || typeof made !== "function") return;
      loaded ??= registriesOf(namespaces());
      const url = urlOf(made);
      for (const [registry, prior] of loaded) {
        if (registry.get(url) !== made) continue;
        mine.add(made);
        // A second registration of the url (two modules name it) keeps the first's holder.
        const held = earlierOf(registry);
        if (!held.has(url)) held.set(url, prior?.get(made));
      }
    },
    begin(): RegistrationAttempt | undefined {
      const registries = [...registriesOf(namespaces()).keys()];
      if (registries.length === 0 && registers) return undefined;
      const snapshots = registries.map((registry) => ({ registry, saved: new Map(registry) }));
      /**
       * The entries each registry's attempt set, by value or anew: key and the value the re-run
       * left. Fixed when the re-run ends.
       */
      const changes = () =>
        snapshots.map(({ registry, saved }) => ({
          registry,
          saved,
          entries: [...registry].filter(
            ([key, value]) => !saved.has(key) || saved.get(key) !== value,
          ),
        }));
      let changed: ReturnType<typeof changes> | undefined;
      return {
        restore(): void {
          for (const { registry, saved, entries } of changed ?? changes())
            for (const [key, left] of entries) {
              // Code that registered the key after the re-run is taken as kept code, which holds
              // it under the saved code too; a key its owner's cleanup deleted since is restored.
              if (registry.has(key) && registry.get(key) !== left) continue;
              if (saved.has(key)) registry.set(key, saved.get(key));
              else registry.delete(key);
            }
        },
        verify({ superseded, kept, made }: RegistrationLedger): string | undefined {
          changed = changes();
          const holds = (action: unknown) =>
            snapshots.some(({ registry }) => registry.get(urlOf(action)) === action);
          // An action the re-run made registers in a registry this attempt restores; else its
          // `action` registered elsewhere (another Router instance), which a revert would not undo.
          if (registers)
            for (const action of made)
              if (!holds(action))
                return `action ${String(urlOf(action))} is not in an action registry the update journals`;
          const keptKeys = new Set(kept.map(urlOf));
          // A key kept code also registered: which one holds it depends on the order a fresh
          // start runs them in, which the update does not replay.
          const shared = (key: unknown) =>
            `action ${String(key)} is also registered by code the update keeps; a fresh start's module order decides which one holds it`;
          for (const { registry, saved, entries } of changed) {
            for (const [key] of entries)
              if ((saved.has(key) && !superseded.has(saved.get(key))) || keptKeys.has(key))
                return shared(key);
            // A key the commit gives back.
            for (const [key, value] of registry)
              if (superseded.has(value) && keptKeys.has(key)) return shared(key);
          }
          // A kept action another registration replaced since load (a library new in the
          // release, which a fresh start loads before the project).
          if (registers)
            for (const action of kept)
              if (!holds(action))
                return `action ${String(urlOf(action))} of code the update keeps no longer holds its url; a fresh start decides which registration holds it`;
          return undefined;
        },
        commit(superseded: ReadonlySet<unknown>): void {
          for (const { registry } of snapshots)
            for (const [key, value] of [...registry])
              if (superseded.has(value)) giveBack(registry, key);
          for (const action of superseded) mine.delete(action);
          for (const { registry, saved, entries } of changed ?? []) {
            const held = earlierOf(registry);
            for (const [key, value] of entries) {
              mine.add(value);
              if (!held.has(key)) held.set(key, saved.get(key));
            }
          }
        },
      };
    },
  };
}
