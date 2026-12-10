// @vitest-environment jsdom
//
// The Router's action registry (url to action), which form-submit delegation reads. Stock
// `@solidjs/router` keeps it module-private; `patches/@solidjs__router@<version>.patch` exports it
// as `_$actionRegistry` from both package entries so an in-place update can restore it.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import * as resolved from "@solidjs/router";
import { describe, expect, test } from "vitest";

import { routerActionJournal } from "../../src/router-action-registry";

type RouterEntry = {
  readonly _$actionRegistry: Map<string, unknown>;
  readonly _$actionPrior: WeakMap<object, unknown>;
  readonly action: (fn: () => Promise<unknown>, name: string) => { readonly url: string };
};

const dist = dirname(createRequire(import.meta.url).resolve("@solidjs/router"));

describe("the Router action registry export", () => {
  // The `solid` entry (`dist/index.jsx`) holds JSX only a Solid build compiles; it re-exports the
  // data names from `dist/data/index.js`, loaded here directly.
  test("the solid entry re-exports the data module", () => {
    expect(readFileSync(join(dist, "index.jsx"), "utf8")).toContain(
      'export * from "./data/index.js";',
    );
  });

  test.each([
    { entry: "default entry (dist/index.js)", file: "index.js" },
    { entry: "solid entry's data module (dist/data/index.js)", file: "data/index.js" },
  ])(
    "the $entry exports the Map its action() registers into, and each one's prior",
    async ({ file }) => {
      const router = (await import(
        /* @vite-ignore */ pathToFileURL(join(dist, file)).href
      )) as RouterEntry;
      const registry = router._$actionRegistry;
      expect(registry).toBeInstanceOf(Map);
      const created = router.action(async () => 1, `registry-probe-${file}`);
      const again = router.action(async () => 2, `registry-probe-${file}`);
      try {
        expect(registry.get(created.url)).toBe(again);
        // What the url held when each registered: nothing, then the first.
        expect(router._$actionPrior.has(created)).toBe(true);
        expect(router._$actionPrior.get(created)).toBeUndefined();
        expect(router._$actionPrior.get(again)).toBe(created);
      } finally {
        registry.delete(created.url);
      }
    },
  );

  test("the resolved specifier's registry is the one its action() registers into", () => {
    const created = resolved.action(async () => 1, "registry-probe-specifier");
    try {
      expect(resolved._$actionRegistry.get(created.url)).toBe(created);
    } finally {
      resolved._$actionRegistry.delete(created.url);
    }
  });
});

describe("the registration journal over the action registry", () => {
  /** A stand-in action: a function carrying the url `toAction` registers it under. */
  const act = (name: string) => Object.assign(async () => name, { url: `https://action/${name}` });
  /** Each stand-in registry's `_$actionPrior`: what an action's url held when it registered. */
  const priors = new WeakMap<Map<unknown, unknown>, WeakMap<object, unknown>>();
  const priorOf = (registry: Map<unknown, unknown>) => {
    let prior = priors.get(registry);
    if (prior === undefined) priors.set(registry, (prior = new WeakMap()));
    return prior;
  };
  const journalOver = (registry: Map<unknown, unknown>) => {
    const namespace = { _$actionRegistry: registry, _$actionPrior: priorOf(registry) };
    return routerActionJournal(() => [namespace, namespace]);
  };

  test("begins no attempt without a registry, unless the Router registers nothing", () => {
    expect(routerActionJournal(() => [{ action: act }]).begin()).toBeUndefined();
    const attempt = routerActionJournal(() => [{ action: act }], false).begin();
    expect(
      attempt?.verify({ superseded: new Set(), kept: [], made: [act("srv")] }),
    ).toBeUndefined();
  });

  test("a restore puts back exactly the keys the attempt changed; later registrations stay", () => {
    const [saved, kept, next, added, later] = ["s", "k", "s", "a", "l"].map(act);
    const registry = new Map<unknown, unknown>([
      [saved!.url, saved],
      [kept!.url, kept],
    ]);
    const attempt = journalOver(registry).begin()!;
    registry.set(next!.url, next);
    registry.set(added!.url, added);
    // `kept` lists what kept code registered at load; the re-run's actions are not among them.
    expect(
      attempt.verify({ superseded: new Set([saved]), kept: [kept], made: [next, added] }),
    ).toBeUndefined();
    // A registration the preview made after the re-run is not the attempt's.
    registry.set(later!.url, later);
    attempt.restore();
    expect([...registry]).toEqual([
      [saved!.url, saved],
      [kept!.url, kept],
      [later!.url, later],
    ]);
  });

  test("a restore leaves a changed key that code registered again after the re-run", () => {
    // A kept component registers the url while the preview shows: it holds the key under the
    // saved code too, since it registered after load.
    const [saved, next, rendered] = ["s", "s", "s"].map(act);
    const registry = new Map<unknown, unknown>([[saved!.url, saved]]);
    const attempt = journalOver(registry).begin()!;
    registry.set(next!.url, next);
    expect(
      attempt.verify({ superseded: new Set([saved]), kept: [], made: [next] }),
    ).toBeUndefined();
    registry.set(rendered!.url, rendered);
    attempt.restore();
    expect([...registry]).toEqual([[saved!.url, rendered]]);
  });

  test("a restore puts back a changed key whose later registration its owner's cleanup deleted", () => {
    // A preview-only view registered the url at render; disposing the view deleted it.
    const [saved, next, rendered] = ["s", "s", "s"].map(act);
    const registry = new Map<unknown, unknown>([[saved!.url, saved]]);
    const attempt = journalOver(registry).begin()!;
    registry.set(next!.url, next);
    expect(
      attempt.verify({ superseded: new Set([saved]), kept: [], made: [next] }),
    ).toBeUndefined();
    registry.set(rendered!.url, rendered);
    registry.delete(rendered!.url);
    attempt.restore();
    expect([...registry]).toEqual([[saved!.url, saved]]);
  });

  test("refuses when an action kept code registered no longer holds its url", () => {
    // A library new in the release registered over it at install; a fresh start loads libraries
    // first, so there the project's action holds the url.
    const [kept, library, gone] = ["k", "k", "g"].map(act);
    const registry = new Map<unknown, unknown>([
      [library!.url, library],
      [gone!.url, gone],
    ]);
    const attempt = journalOver(registry).begin()!;
    expect(attempt.verify({ superseded: new Set([gone]), kept: [kept], made: [] })).toBe(
      `action ${kept!.url} of code the update keeps no longer holds its url; a fresh start decides which registration holds it`,
    );
  });

  /** A load-time `action` call: the Router notes the prior and sets the registry; the journal hears it. */
  const load =
    (journal: ReturnType<typeof journalOver>, registry: Map<unknown, unknown>) =>
    (made: { url: string }) => {
      priorOf(registry).set(made, registry.get(made.url));
      registry.set(made.url, made);
      journal.registered(made);
    };

  test("a commit that drops an action puts back what its url held before the instance's first registration", () => {
    // A library registered `x` when it loaded; the project's actions registered over it.
    const [library, project, twin, edited, fresh] = ["x", "x", "x", "x", "y"].map(act);
    const registry = new Map<unknown, unknown>([[library!.url, library]]);
    const journal = journalOver(registry);
    load(journal, registry)(project!);
    // A second project action on `x` took over the project's own, not the library's.
    load(journal, registry)(twin!);
    load(journal, registry)(fresh!);
    // A re-run that registers the url again replaces the action: a fresh start's holds it too.
    const rerun = journal.begin()!;
    registry.set(edited!.url, edited);
    expect(
      rerun.verify({ superseded: new Set([project, twin, fresh]), kept: [], made: [edited] }),
    ).toBeUndefined();
    rerun.commit(new Set([project, twin, fresh]));
    expect([...registry]).toEqual([[edited!.url, edited]]);
    // Removing the re-run's action brings back the library's, as a fresh start holds it.
    const removed = journal.begin()!;
    expect(removed.verify({ superseded: new Set([edited]), kept: [], made: [] })).toBeUndefined();
    removed.commit(new Set([edited]));
    expect([...registry]).toEqual([[library!.url, library]]);
  });

  test("a retired instance's urls go back to their earlier holders until it is reinstated", () => {
    const [library, project, own, next, later] = ["x", "x", "y", "x", "z"].map(act);
    const registry = new Map<unknown, unknown>([[library!.url, library]]);
    const retiring = journalOver(registry);
    load(retiring, registry)(project!);
    load(retiring, registry)(own!);
    const reinstate = retiring.retire();
    expect([...registry]).toEqual([[library!.url, library]]);
    // The fresh instance's load takes over the library's url again, and so knows its holder.
    const fresh = journalOver(registry);
    load(fresh, registry)(next!);
    // Abandoned: its urls go back to the library's, then the retired instance's return.
    fresh.retire();
    expect([...registry]).toEqual([[library!.url, library]]);
    // A key someone else took since stays theirs.
    registry.set(own!.url, later);
    reinstate();
    expect(new Map(registry)).toEqual(
      new Map([
        [library!.url, project],
        [own!.url, later],
      ]),
    );
  });

  test("refuses a key whose order between kept and re-run code decides its holder", () => {
    const conflict = (url: string) =>
      `action ${url} is also registered by code the update keeps; a fresh start's module order decides which one holds it`;
    const old = act("x");
    const twin = act("x");
    const fresh = act("x");
    // The re-run overwrites a registration no discarded action made.
    const overwritten = new Map<unknown, unknown>([[old.url, old]]);
    const a = journalOver(overwritten).begin()!;
    overwritten.set(fresh.url, fresh);
    expect(a.verify({ superseded: new Set(), kept: [], made: [fresh] })).toBe(conflict(old.url));
    // The re-run adds a key a kept action also names.
    const added = new Map<unknown, unknown>();
    const b = journalOver(added).begin()!;
    added.set(fresh.url, fresh);
    expect(b.verify({ superseded: new Set(), kept: [twin], made: [fresh] })).toBe(
      conflict(fresh.url),
    );
    // A discarded action still holds a key a kept action names.
    const stale = new Map<unknown, unknown>([[old.url, old]]);
    const c = journalOver(stale).begin()!;
    expect(c.verify({ superseded: new Set([old]), kept: [twin], made: [] })).toBe(
      conflict(old.url),
    );
  });

  test("refuses an action the re-run made that no journaled registry holds under its url", () => {
    // Its `action` registered into another Map (a second Router instance), or under another key.
    const registry = new Map<unknown, unknown>();
    const attempt = journalOver(registry).begin()!;
    const elsewhere = act("w");
    expect(attempt.verify({ superseded: new Set(), kept: [], made: [elsewhere] })).toBe(
      `action ${elsewhere.url} is not in an action registry the update journals`,
    );
    const misfiled = act("m");
    registry.set("https://action/other", misfiled);
    const again = journalOver(registry).begin()!;
    expect(again.verify({ superseded: new Set(), kept: [], made: [misfiled] })).toBe(
      `action ${misfiled.url} is not in an action registry the update journals`,
    );
  });

  test("a commit drops the registrations of the superseded actions", () => {
    const [gone, stays] = ["g", "s"].map(act);
    const registry = new Map<unknown, unknown>([
      [gone!.url, gone],
      [stays!.url, stays],
    ]);
    const attempt = journalOver(registry).begin()!;
    expect(
      attempt.verify({ superseded: new Set([gone]), kept: [stays], made: [] }),
    ).toBeUndefined();
    attempt.commit(new Set([gone]));
    expect([...registry]).toEqual([[stays!.url, stays]]);
  });
});
