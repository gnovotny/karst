/**
 * The installed checker types Solid primitives from the installed `solid-js` declaration closure.
 *
 * Authority files:
 * - `packages/karst/node_modules/solid-js/types/index.d.ts` (catalog version, patched declarations)
 * - `.../solid-js/types/client/hydration.d.ts` (`createSignal`, `createMemo`,
 *   `createStore`, `createEffect`, `createOptimistic`, `createOptimisticStore`,
 *   `createProjection`, `createRenderEffect`)
 * - `.../solid-js/node_modules/@solidjs/signals/dist/types/signals.d.ts`
 *   (`SignalOptions.unobserved`, computed `MemoOptions.id`/`transparent`/`sync`)
 * - `.../solid-js/node_modules/@solidjs/signals/dist/types/store/index.d.ts`
 *   (`reconcile`, `snapshot`, `deep`)
 */
import { afterAll, describe, expect, it } from "vitest";
import type { VerdictDiagnostic } from "../src/index";
import { installedCheckerVerdicts } from "./installed-checker-fixture";

const runner = installedCheckerVerdicts();
afterAll(() => runner.close());

function source(...lines: string[]): string {
  return `${lines.join("\n")}\n`;
}

const VALID_FILES: Readonly<Record<string, string>> = {
  "signal-valid.ts": source(
    'import { createSignal } from "solid-js";',
    "const noArg = createSignal();",
    "const [maybe, setMaybe] = createSignal<string>();",
    "const cleared: undefined = setMaybe();",
    "const plain = createSignal(0);",
    'const options = createSignal(0, { equals: false, name: "n", ownedWrite: true });',
    "const unobserved = createSignal(0, { unobserved: () => {} });",
    "const computed = createSignal(() => 1);",
    'const computedOptions = createSignal(() => 1, { id: "s", transparent: true, sync: true, unobserved: () => {} });',
    'const loading = createSignal(() => 1, { lazy: true, loadingValue: 0, ssrSource: "client" });',
    "const generic = createSignal<number>(0);",
    "void noArg; void maybe; void cleared; void plain; void options; void unobserved; void computed; void computedOptions; void loading; void generic;",
  ),
  "memo-valid.ts": source(
    'import { createMemo } from "solid-js";',
    "const previous = createMemo((prev: number | undefined) => (prev ?? 0) + 1);",
    'const options = createMemo(() => 1, { lazy: true, name: "m", deferStream: true });',
    'const computedOptions = createMemo(() => 1, { id: "m", transparent: true, sync: true, unobserved: () => {} });',
    "const loading = createMemo(() => 1, { loadingValue: 0 });",
    "const generic = createMemo<number>(() => 1);",
    "void previous; void options; void computedOptions; void loading; void generic;",
  ),
  "effect-valid.ts": source(
    'import { createEffect } from "solid-js";',
    "createEffect(() => 1, (value) => { void value; });",
    "createEffect(() => 1, {",
    "  effect: (value) => { void value; },",
    "  error: (err, cleanup) => { void err; void cleanup; },",
    "});",
    'createEffect(() => 1, (value) => { void value; }, { defer: true, schedule: true, sync: true, transparent: true, ssrSource: "client" });',
    "createEffect<number>(() => 1, (value) => { const n: number = value; void n; });",
    'createEffect<string>(() => "x", {',
    "  effect: (value) => { const s: string = value; void s; },",
    "  error: (err, cleanup) => { void err; void cleanup; },",
    '}, { name: "e" });',
  ),
  "render-effect-valid.ts": source(
    'import { createRenderEffect } from "solid-js";',
    "createRenderEffect(() => 1, (value) => { void value; });",
    "createRenderEffect<number>(() => 1, (value) => { const n: number = value; void n; }, { defer: true, schedule: true });",
  ),
  "tracked-effect-valid.ts": source(
    'import { createTrackedEffect } from "solid-js";',
    "createTrackedEffect(() => {});",
    'createTrackedEffect(() => () => {}, { name: "t" });',
  ),
  "reaction-valid.ts": source(
    'import { createReaction } from "solid-js";',
    "const track = createReaction((value) => { void value; });",
    "track(() => {});",
    "const bundled = createReaction({",
    "  effect: () => {},",
    "  error: (err, cleanup) => { void err; void cleanup; },",
    '}, { defer: true, name: "r" });',
    "bundled(() => {});",
  ),
  "optimistic-valid.ts": source(
    'import { action, createOptimistic } from "solid-js";',
    "const noArg = createOptimistic();",
    'const plain = createOptimistic("Ada");',
    "const generic = createOptimistic<number>(0);",
    'const options = createOptimistic(0, { equals: false, name: "n", ownedWrite: true });',
    "const computed = createOptimistic(() => 1);",
    'const loading = createOptimistic<number>(() => 1, { lazy: true, loadingValue: 0, ssrSource: "hybrid" });',
    'const [, setName] = createOptimistic("Ada");',
    "const rename = action(function* (next: string) {",
    "  setName(next);",
    "  yield Promise.resolve(next);",
    "});",
    "void noArg; void plain; void generic; void options; void computed; void loading; void rename;",
  ),
  "optimistic-store-valid.ts": source(
    'import { createOptimisticStore } from "solid-js";',
    "const plain = createOptimisticStore({ a: 1 });",
    'const options = createOptimisticStore({ a: 1 }, { name: "o" });',
    "const generic = createOptimisticStore<{ id: string }[]>([]);",
    'const derived = createOptimisticStore((draft) => { draft.a = 1; }, { a: 0 }, { key: "id", seedLoadingValue: true, ssrSource: "client" });',
    "void plain; void options; void generic; void derived;",
  ),
  "store-valid.ts": source(
    'import { createStore } from "solid-js";',
    "const plain = createStore({ a: 1 });",
    'const options = createStore({ a: 1 }, { shallow: true, name: "s" });',
    'const derived = createStore((draft) => { draft.a = 1; }, { a: 0 }, { key: "id", seedLoadingValue: true });',
    "const generic = createStore<{ a: number }>({ a: 1 });",
    "void plain; void options; void derived; void generic;",
  ),
  "store-helpers-valid.ts": source(
    'import { createStore, deep, reconcile, snapshot } from "solid-js";',
    'const [state, setState] = createStore({ user: { name: "Ada" }, todos: [{ id: "1", done: false }] });',
    'setState(reconcile({ user: { name: "Grace" }, todos: [{ id: "1", done: true }] }));',
    'setState(reconcile({ user: { name: "Ada" }, todos: [{ id: "1", done: false }] }, "id"));',
    "const copy = snapshot(state);",
    "const tracked = deep(state);",
    'setState((draft) => { draft.user.name = "Grace"; });',
    "setState((draft) => { draft.todos[0]!.done = true; });",
    "void copy; void tracked; void state;",
  ),
  "projection-valid.ts": source(
    'import { createProjection } from "solid-js";',
    "const summary = createProjection<{ total: number }>((draft) => { draft.total = 1; }, { total: 0 });",
    'const keyed = createProjection<{ id: string }[]>(() => [], [], { key: "id", shallow: true, ssrSource: "server" });',
    "const total: number = summary.total;",
    "void keyed; void total;",
  ),
  "lifecycle-valid.ts": source(
    'import { onCleanup, onSettled } from "solid-js";',
    "const dispose = onCleanup(() => {});",
    "onSettled(() => {});",
    "onSettled(() => () => {});",
    "void dispose;",
  ),
  "owner-context-valid.ts": source(
    'import { createContext, createRoot, getOwner, runWithOwner, useContext } from "solid-js";',
    'const rooted = createRoot((dispose) => { dispose(); return 1; }, { id: "root", transparent: true });',
    "const current = getOwner();",
    "const ran = runWithOwner(null, () => 1);",
    'const Theme = createContext<"light" | "dark">("light", { name: "theme" });',
    "const theme = useContext(Theme);",
    "void rooted; void current; void ran; void theme;",
  ),
  "tracking-valid.ts": source(
    'import { createMemo, flush, isPending, latest, refresh, resolve, untrack, until } from "solid-js";',
    "const memo = createMemo(() => 1);",
    "const isolated = untrack(() => memo());",
    "const flushed = flush(() => 1);",
    "flush();",
    "const pending = isPending(() => memo());",
    "const last = latest(() => memo());",
    "const ready = resolve(() => memo());",
    "const confirmed = until(() => true, { timeout: 1 });",
    "const refreshed = refresh(memo);",
    "void isolated; void flushed; void pending; void last; void ready; void confirmed; void refreshed;",
  ),
  "boundary-valid.ts": source(
    'import { createErrorBoundary, createLoadingBoundary, createRevealOrder } from "solid-js";',
    "const errored = createErrorBoundary(() => 1, (error, reset) => { void error; reset(); return 0; });",
    "const loading = createLoadingBoundary(() => 1, () => 0, { on: () => true });",
    'const revealed = createRevealOrder(() => 1, { order: () => "together", collapsed: () => false });',
    "void errored; void loading; void revealed;",
  ),
  "aliased.ts": source(
    'import { createEffect as makeEffect, createMemo as makeMemo, createOptimistic as makeOptimistic, createSignal as makeSignal, createStore as makeStore } from "solid-js";',
    "const signal = makeSignal(0);",
    "const memo = makeMemo(() => 1);",
    "makeEffect<number>(() => 1, (value) => { void value; });",
    "const optimistic = makeOptimistic<number>(0);",
    "const store = makeStore({ a: 1 });",
    "void signal; void memo; void optimistic; void store;",
  ),
  "namespace.ts": source(
    'import * as Solid from "solid-js";',
    "const signal = Solid.createSignal(1);",
    "const memo = Solid.createMemo(() => 1);",
    "Solid.createEffect<number>(() => 1, (value) => { void value; });",
    "const optimistic = Solid.createOptimistic<number>(0);",
    "Solid.createRenderEffect(() => 1, () => {});",
    "Solid.createTrackedEffect(() => {});",
    "const track = Solid.createReaction(() => {});",
    "track(() => {});",
    "const store = Solid.createStore({ a: 1 });",
    "const projected = Solid.createProjection<{ a: number }>((draft) => { draft.a = 1; }, { a: 0 });",
    "const optimisticStore = Solid.createOptimisticStore({ a: 1 });",
    "void signal; void memo; void optimistic; void store; void projected; void optimisticStore;",
  ),
};

const INVALID_CASES = [
  {
    file: "signal-equals.ts",
    source: source(
      'import { createSignal, type SignalOptions } from "solid-js";',
      "const options: SignalOptions<number> = { equals: 1 };",
      "createSignal(0, options);",
    ),
    tsCode: 2322,
    message:
      /Type 'number' is not assignable to type 'false \| \(\(prev: number, next: number\) => boolean\)/,
  },
  {
    file: "signal-lazy.ts",
    source: source(
      'import { createSignal, type SignalOptions } from "solid-js";',
      "const options: SignalOptions<number> = { lazy: true };",
      "createSignal(0, options);",
    ),
    tsCode: 2353,
    message: /['"]lazy['"] does not exist in type 'SignalOptions/,
  },
  {
    file: "signal-setter.ts",
    source: source(
      'import { createSignal } from "solid-js";',
      "type Todo = { id: number; title: string; done: boolean };",
      "const [todos, setTodos] = createSignal<Todo[]>([]);",
      "setTodos(0);",
      "void todos;",
    ),
    tsCode: 2769,
    message: /Argument of type 'number' is not assignable to parameter of type 'Todo\[]/,
  },
  {
    file: "signal-setter-missing-value.ts",
    source: source(
      'import { createSignal } from "solid-js";',
      "const [, setCount] = createSignal(0);",
      "setCount();",
    ),
    tsCode: 2554,
    message: /Expected 1 arguments, but got 0/,
  },
  {
    file: "signal-setter-extra-value.ts",
    source: source(
      'import { createSignal } from "solid-js";',
      "const [, setCount] = createSignal(0);",
      "setCount(1, 2);",
    ),
    tsCode: 2554,
    message: /Expected 1 arguments, but got 2/,
  },
  {
    file: "signal-accessor-set.ts",
    source: source(
      'import { createSignal } from "solid-js";',
      "const [count] = createSignal(0);",
      "count.set(1);",
    ),
    tsCode: 2339,
    message: /Property 'set' does not exist on type 'SourceAccessor<number>'/,
  },
  {
    file: "memo-missing.ts",
    source: source('import { createMemo } from "solid-js";', "createMemo();"),
    tsCode: 2554,
    message: /Expected 1-2 arguments, but got 0/,
  },
  {
    file: "memo-non-function.ts",
    source: source('import { createMemo } from "solid-js";', "createMemo(1);"),
    tsCode: 2345,
    message: /Argument of type 'number' is not assignable to parameter of type 'ComputeFunction/,
  },
  {
    file: "memo-owned-write.ts",
    source: source(
      'import { createMemo } from "solid-js";',
      "createMemo(() => 1, { ownedWrite: true });",
    ),
    tsCode: 2769,
    message: /['"]ownedWrite['"] does not exist in type/,
  },
  {
    file: "effect-arity.ts",
    source: source('import { createEffect } from "solid-js";', "createEffect(() => 1);"),
    tsCode: 2554,
    message: /Expected 2-3 arguments, but got 1/,
  },
  {
    file: "effect-callback.ts",
    source: source('import { createEffect } from "solid-js";', 'createEffect(() => 1, "x");'),
    tsCode: 2345,
    message: /Argument of type 'string' is not assignable to parameter of type 'EffectBundle/,
  },
  {
    file: "effect-options.ts",
    source: source(
      'import { createEffect } from "solid-js";',
      'createEffect(() => 1, (value) => { void value; }, { defer: "yes" });',
    ),
    tsCode: 2322,
    message: /Type 'string' is not assignable to type 'boolean | undefined'/,
  },
  {
    file: "effect-generic.ts",
    source: source(
      'import { createEffect } from "solid-js";',
      'createEffect<number>(() => "x", (value) => { void value; });',
    ),
    tsCode: 2322,
    message:
      /Type 'string' is not assignable to type 'number \| AsyncIterable<number> \| PromiseLike<number>'/,
  },
  {
    file: "effect-bundle.ts",
    source: source(
      'import { createEffect } from "solid-js";',
      "createEffect(() => 1, { effect: () => {} });",
    ),
    tsCode: 2345,
    message: /['"]error['"] is missing/,
  },
  {
    file: "render-missing.ts",
    source: source(
      'import { createRenderEffect } from "solid-js";',
      "createRenderEffect(() => 1);",
    ),
    tsCode: 2554,
    message: /Expected 2-3 arguments, but got 1/,
  },
  {
    file: "tracked-defer.ts",
    source: source(
      'import { createTrackedEffect } from "solid-js";',
      "createTrackedEffect(() => {}, { defer: true });",
    ),
    tsCode: 2353,
    message: /['"]defer['"] does not exist in type/,
  },
  {
    file: "reaction-options.ts",
    source: source(
      'import { createReaction } from "solid-js";',
      "createReaction(() => {}, { lazy: true });",
    ),
    tsCode: 2353,
    message: /['"]lazy['"] does not exist in type 'EffectOptions/,
  },
  {
    file: "optimistic-lazy.ts",
    source: source(
      'import { createOptimistic, type SignalOptions } from "solid-js";',
      "const options: SignalOptions<number> = { lazy: true };",
      "createOptimistic(0, options);",
    ),
    tsCode: 2353,
    message: /['"]lazy['"] does not exist in type 'SignalOptions/,
  },
  {
    file: "optimistic-generic.ts",
    source: source(
      'import { createOptimistic } from "solid-js";',
      'createOptimistic<number>(() => "x");',
    ),
    tsCode: 2769,
    message:
      /Type 'string' is not assignable to type 'number \| AsyncIterable<number> \| PromiseLike<number>'/,
  },
  {
    file: "optimistic-store-primitive.ts",
    source: source(
      'import { createOptimisticStore } from "solid-js";',
      "createOptimisticStore(1);",
    ),
    tsCode: 2769,
    message: /Argument of type 'number' is not assignable to parameter of type 'object'/,
  },
  {
    file: "projection-missing.ts",
    source: source(
      'import { createProjection } from "solid-js";',
      "createProjection((draft) => { void draft; });",
    ),
    tsCode: 2345,
    message: /Target signature provides too few arguments/,
  },
  {
    file: "store-primitive.ts",
    source: source('import { createStore } from "solid-js";', "createStore(1);"),
    tsCode: 2769,
    message: /Argument of type 'number' is not assignable to parameter of type 'object'/,
  },
  {
    file: "store-options.ts",
    source: source(
      'import { createStore } from "solid-js";',
      'createStore((draft: { a: number }) => { draft.a = 1; }, { a: 0 }, { seedLoadingValue: "yes" });',
    ),
    tsCode: 2769,
    message: /Type 'string' is not assignable to type 'boolean \| undefined'/,
  },
  {
    // The direct call must reject the plain overload. TypeScript reports the
    // last (derived) overload, where the value object is not a compute function.
    file: "store-plain-seed.ts",
    source: source(
      'import { createStore } from "solid-js";',
      "createStore({ a: 1 }, { seedLoadingValue: true });",
    ),
    tsCode: 2769,
    message: /['"]a['"] does not exist in type '\(draft:/,
  },
  {
    file: "cleanup-arity.ts",
    source: source('import { onCleanup } from "solid-js";', "onCleanup();"),
    tsCode: 2554,
    message: /Expected 1 arguments, but got 0/,
  },
  {
    file: "unimported.ts",
    source: source("const [n, setN] = createSignal(0);", "void n; void setN;"),
    tsCode: 2304,
    message: /Cannot find name 'createSignal'/,
  },
  {
    file: "unimported-effect.ts",
    source: source("createEffect(() => 1, () => {});"),
    tsCode: 2304,
    message: /Cannot find name 'createEffect'/,
  },
  {
    file: "unimported-memo.ts",
    source: source("const memo = createMemo(() => 1);", "void memo;"),
    tsCode: 2304,
    message: /Cannot find name 'createMemo'/,
  },
] as const;

function diagnosticsFor(
  diagnostics: readonly VerdictDiagnostic[],
  file: string,
): readonly VerdictDiagnostic[] {
  return diagnostics.filter((diagnostic) => diagnostic.file === file);
}

describe("installed Solid primitive type authority", () => {
  it("accepts valid imported overloads, aliases, and namespaces against installed declarations", async () => {
    const verdict = await runner.verdict({
      files: VALID_FILES,
      componentTargets: [],
    });
    expect(verdict.ok, JSON.stringify(verdict.diagnostics)).toBe(true);
    expect(verdict.diagnostics).toEqual([]);
  }, 60_000);

  it("refuses invalid options, callbacks, setter values, and unimported use as KST_TYPE_ERROR with tsCode", async () => {
    const files = Object.fromEntries(INVALID_CASES.map((row) => [row.file, row.source]));
    const verdict = await runner.verdict({
      files,
      componentTargets: [],
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.diagnostics.every((diagnostic) => diagnostic.code === "KST_TYPE_ERROR")).toBe(
      true,
    );
    expect(verdict.diagnostics.every((diagnostic) => diagnostic.fault === "user")).toBe(true);
    expect(
      verdict.diagnostics.every((diagnostic) => diagnostic.repair.id === "resolve-type-error"),
    ).toBe(true);
    for (const row of INVALID_CASES) {
      const found = diagnosticsFor(verdict.diagnostics, row.file);
      expect(
        found.map((diagnostic) => diagnostic.tsCode),
        `${row.file}: ${JSON.stringify(found)}`,
      ).toContain(row.tsCode);
      expect(found.map((diagnostic) => diagnostic.message).join("\n"), row.file).toMatch(
        row.message,
      );
      const hit = found.find((diagnostic) => diagnostic.tsCode === row.tsCode);
      expect(hit?.code, row.file).toBe("KST_TYPE_ERROR");
      expect(hit?.fault, row.file).toBe("user");
      expect(hit?.repair.id, row.file).toBe("resolve-type-error");
      expect(
        hit?.code === "KST_OPTIMISTIC_MAPPING_UNSUPPORTED" ? undefined : hit?.repair.params.tsCode,
        row.file,
      ).toBe(row.tsCode);
    }
  }, 60_000);
});
