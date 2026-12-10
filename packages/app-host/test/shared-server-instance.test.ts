// The shared interpreted server instance with explicit frames: a carrier with a synchronous slot and no async context, as the
// browser-explicit executor has. Native (ALS) behavior is covered through the real Worker in
// `shared-server-execution.test.ts` and `program-server-runtime.test.ts`.
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { InvocationFrame } from "@karst/nf-interpreter/evaluator";
import {
  createNfHostUnitStore,
  createSharedHostBindingRegistry,
  qualifyNfRecordForHost,
  type InvocationFrameCarrier,
} from "@karst/nf-interpreter";

import * as router from "@solidjs/router";
import { routerActionJournal } from "@karst/client-runtime/router-action-registry";

import { prepareIssuerCase } from "../../nf-interpreter/test/record/issuer-qualification-fixture";
import {
  createServerInterpreterInstance,
  invocationDeadlineAbort,
  type ServerInstanceCallbackRefusal,
  type ServerInstanceRefusalContext,
  type ServerInterpreterInstance,
} from "../src/shared-server-instance.js";

const SOURCE = `"use server";
export async function rename(p: Promise<number>, probe: (label: string) => unknown) {
  probe("before");
  const value = await p;
  probe("after:" + value);
  return value;
}
export async function chain(p: Promise<number>, hold: unknown, probe: (label: string) => unknown, sink: (reaction: Promise<unknown>) => unknown) {
  sink(p.then((value: number) => probe("then:" + value)));
  await hold;
  return true;
}
export function hand(keep: (fn: unknown) => unknown) {
  return keep(function () { return this; });
}
`;

class Refused extends Error {
  constructor(
    readonly kind: ServerInstanceCallbackRefusal,
    readonly context: ServerInstanceRefusalContext,
  ) {
    super(`refused ${kind}`);
  }
}

/** The browser-explicit carrier: a synchronous slot only. */
function explicitCarrier(): InvocationFrameCarrier {
  let slot: InvocationFrame | undefined;
  return {
    run<T>(frame: InvocationFrame, operation: () => T): T {
      const previous = slot;
      slot = frame;
      try {
        return operation();
      } finally {
        slot = previous;
      }
    },
    current: () => slot,
  };
}

/**
 * Cold-prepare, qualify and compose `sources` as one interpreted server record. Its host bindings
 * bind the export of `library` they name.
 */
async function executionOf(
  sources: Readonly<Record<string, string>>,
  library: Readonly<Record<string, unknown>> = {},
) {
  const prepared = await prepareIssuerCase(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
  );
  if (!prepared.ok) throw new Error(JSON.stringify(prepared.diagnostics));
  const { record, units, admitted } = prepared.prepared;
  const hostRegistry = createSharedHostBindingRegistry(
    record.hostBindings.map((binding) => ({ binding, value: library[binding.exportName] })),
    record.callGrants,
  );
  const composed = qualifyNfRecordForHost({
    store: createNfHostUnitStore(),
    admitted,
    record,
    units,
    hostRegistry,
  });
  if (!composed.ok) throw new Error(JSON.stringify(composed.diagnostics));
  return { execution: composed.execution, hostRegistry, profile: record.profile.relaxed };
}

async function explicitInstance(
  explicitFrames = true,
  source: string | Readonly<Record<string, string>> = SOURCE,
  invocation: { readonly deadlineMs?: number; readonly fuel?: number } = {},
  library: Readonly<Record<string, unknown>> = {},
  environmentNames: readonly string[] = [],
): Promise<{
  readonly instance: ServerInterpreterInstance;
  readonly carrier: InvocationFrameCarrier;
  readonly refusals: Refused[];
}> {
  const { execution, hostRegistry, profile } = await executionOf(
    typeof source === "string" ? { "app/server.ts": source } : source,
    library,
  );
  const carrier = explicitCarrier();
  const refusals: Refused[] = [];
  const instance = createServerInterpreterInstance({
    execution,
    hostRegistry,
    profile: {
      ...profile,
      invocationResources: { ...profile.invocationResources, ...invocation },
    },
    carrier,
    resolveExternal: () => {
      throw new Error("no external slots");
    },
    cancelled: () => false,
    environmentNames,
    explicitFrames,
    registrations: routerActionJournal(() => [library], false),
    policy: {
      refuse: (kind, context) => {
        const refused = new Refused(kind, context);
        refusals.push(refused);
        // Coded, as both owners raise it: a running segment's checkpoint passes it through.
        return kind === "deadline" ? invocationDeadlineAbort() : refused;
      },
      abandoned: () => new Error("abandoned"),
      jsx: { element: () => null, component: () => null, fragment: () => null },
      initializationRequestId: (instanceId) => `${instanceId}:init`,
      checksCancellation: true,
    },
  });
  return { instance, carrier, refusals };
}

function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function flush(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
}

function request(requestId: string, extra: { readonly abandoned?: Promise<never> } = {}) {
  return {
    requestId,
    nowMs: 0,
    cancelled: () => false,
    ...extra,
  };
}

/** A host function recording the carrier's slot at each call. */
function probeOf(carrier: InvocationFrameCarrier, seen: string[]): (label: string) => void {
  return (label) => {
    const frame = carrier.current();
    seen.push(`${label}@${frame === undefined ? "none" : frame.requestId}`);
  };
}

/** A host sink for the Promise `p.then(cb)` returns: the reaction's outcome. */
function sinkOf(outcomes: Promise<unknown>[]): (reaction: Promise<unknown>) => void {
  return (reaction) => {
    outcomes.push(
      reaction.then(
        () => "ran",
        (error: unknown) => error,
      ),
    );
  };
}

const describeRefusal = (refused: unknown) => {
  if (!(refused instanceof Refused)) throw new Error(`expected a refusal, got ${String(refused)}`);
  return {
    kind: refused.kind,
    frame: refused.context.frame?.requestId,
    origin: refused.context.originRequestId,
  };
};

describe("explicit frames (browser-explicit executor)", () => {
  test("an await continuation runs on its own invocation's frame with the slot set while two invocations interleave", async () => {
    const { instance, carrier } = await explicitInstance();
    const seen: string[] = [];
    const probe = probeOf(carrier, seen);
    const a = deferred<number>();
    const b = deferred<number>();
    const first = instance.invoke("app/server.ts#rename", [a.promise, probe], request("a"));
    const second = instance.invoke("app/server.ts#rename", [b.promise, probe], request("b"));
    // Both first segments ran inside `invoke`; no frame is current between segments.
    expect(carrier.current()).toBeUndefined();
    b.resolve(2);
    await flush();
    a.resolve(1);
    expect((await first).value).toBe(1);
    expect((await second).value).toBe(2);
    expect(seen).toEqual(["before@a", "before@b", "after:2@b", "after:1@a"]);
    instance.dispose();
  });

  test("a callable that native code invokes later with no slot runs on its exposure frame inside carrier.run", async () => {
    const { instance, carrier, refusals } = await explicitInstance();
    const seen: string[] = [];
    const outcomes: Promise<unknown>[] = [];
    const gate = deferred<number>();
    const hold = deferred<number>();
    const result = instance.invoke(
      "app/server.ts#chain",
      [gate.promise, hold.promise, probeOf(carrier, seen), sinkOf(outcomes)],
      request("c"),
    );
    // The promise reaction fires from a microtask, outside every segment, while `c` is active.
    gate.resolve(5);
    expect(await outcomes[0]).toBe("ran");
    expect(seen).toEqual(["then:5@c"]);
    hold.resolve(0);
    expect((await result).value).toBe(true);
    expect(refusals).toEqual([]);
    instance.dispose();
  });

  test("a then callback left running holds its frame after the invocation returned, then drains", async () => {
    const { instance, carrier, refusals } = await explicitInstance();
    const seen: string[] = [];
    const outcomes: Promise<unknown>[] = [];
    const gate = deferred<number>();
    expect(
      (
        await instance.invoke(
          "app/server.ts#chain",
          [gate.promise, 0, probeOf(carrier, seen), sinkOf(outcomes)],
          request("c"),
        )
      ).value,
    ).toBe(true);
    // The tail holds the frame: an update would have to wait for it.
    let ended = false;
    const tails = instance.tailsEnded().then(() => {
      ended = true;
    });
    await flush();
    expect(ended).toBe(false);
    gate.resolve(5);
    expect(await outcomes[0]).toBe("ran");
    expect(seen).toEqual(["then:5@c"]);
    await tails;
    expect(refusals).toEqual([]);
    instance.dispose();
  });

  test("a callable host code keeps and invokes after its invocation returned refuses drained", async () => {
    const { instance, refusals } = await explicitInstance();
    let kept: (() => unknown) | undefined;
    const keep = (fn: () => unknown) => {
      kept = fn;
      return "kept";
    };
    expect((await instance.invoke("app/server.ts#hand", [keep], request("h"))).value).toBe("kept");
    expect(() => kept!()).toThrow(Refused);
    expect(refusals.map(describeRefusal)).toEqual([{ kind: "drained", frame: "h", origin: "h" }]);
    instance.dispose();
  });

  test("a continuation resuming after the host abandoned its invocation refuses deadline without running", async () => {
    const { instance, carrier, refusals } = await explicitInstance();
    const seen: string[] = [];
    const gate = deferred<number>();
    let abandon!: (error: Error) => void;
    const abandoned = new Promise<never>((_resolve, reject) => {
      abandon = reject;
    });
    const result = instance.invoke(
      "app/server.ts#rename",
      [gate.promise, probeOf(carrier, seen)],
      request("e", { abandoned }),
    );
    abandon(new Error("host abandoned e"));
    await expect(result).rejects.toThrow("host abandoned e");
    gate.resolve(1);
    await flush();
    expect(seen).toEqual(["before@e"]);
    expect(refusals.map(describeRefusal)).toEqual([
      { kind: "deadline", frame: "e", origin: undefined },
    ]);
    instance.dispose();
  });

  test("a disposed instance refuses retired for a pending continuation and an exposed callable", async () => {
    const { instance, carrier, refusals } = await explicitInstance();
    const seen: string[] = [];
    const outcomes: Promise<unknown>[] = [];
    const awaiting = deferred<number>();
    const gate = deferred<number>();
    const hold = deferred<number>();
    const continuation = instance.invoke(
      "app/server.ts#rename",
      [awaiting.promise, probeOf(carrier, seen)],
      request("f"),
    );
    const callable = instance.invoke(
      "app/server.ts#chain",
      [gate.promise, hold.promise, probeOf(carrier, seen), sinkOf(outcomes)],
      request("g"),
    );
    instance.dispose();
    await expect(continuation).rejects.toThrow("abandoned");
    await expect(callable).rejects.toThrow("abandoned");
    awaiting.resolve(1);
    gate.resolve(2);
    hold.resolve(0);
    expect(describeRefusal(await outcomes[0])).toEqual({
      kind: "retired",
      frame: "g",
      origin: "g",
    });
    await flush();
    expect(seen).toEqual(["before@f"]);
    // The two continuations (`f`, and `g` after `await hold`) and the reaction.
    expect(refusals.map((refused) => refused.kind)).toEqual(["retired", "retired", "retired"]);
  });
});

const TAIL_SOURCE = `"use server";
export function stream(p: Promise<number>, q: Promise<number>, r: Promise<number>, probe: (label: string) => unknown) {
  void (async () => {
    await p;
    let i = 0;
    while (i < 50) i = i + 1;
    probe("p");
    await q;
    i = 0;
    while (i < 50) i = i + 1;
    probe("q");
    await r;
    probe("r");
  })();
  return 1;
}
export function spin() {
  return { done: (async () => { await 0; let i = 0; while (i >= 0) i = i + 1; })() };
}
`;

describe("invocation tails (explicit frames)", () => {
  test("a retained frame charges work outside a body read, and its release hands held work to the tail", async () => {
    const { instance, carrier, refusals } = await explicitInstance(true, TAIL_SOURCE);
    const seen: string[] = [];
    const [p, q, r] = [deferred<number>(), deferred<number>(), deferred<number>()];
    const { streamFrame } = await instance.invoke(
      "app/server.ts#stream",
      [p.promise, q.promise, r.promise, probeOf(carrier, seen)],
      { ...request("s"), retainFrame: true },
    );
    const meter = streamFrame!.frame.meter;
    const answered = meter.used;
    // Work while a body read runs is not metered.
    await streamFrame!.reading(async () => {
      p.resolve(1);
      await flush();
    });
    expect(seen).toEqual(["p@s"]);
    expect(meter.used).toBe(answered);
    // Work outside a read charges the invocation.
    q.resolve(2);
    await flush();
    expect(seen).toEqual(["p@s", "q@s"]);
    expect(meter.used).toBeGreaterThan(answered);
    // The body settled with work still held: it runs on as the tail.
    streamFrame!.release();
    let ended = false;
    const tails = instance.tailsEnded().then(() => {
      ended = true;
    });
    await flush();
    expect(ended).toBe(false);
    r.resolve(3);
    await tails;
    expect(seen).toEqual(["p@s", "q@s", "r@s"]);
    expect(refusals).toEqual([]);
    instance.dispose();
  });

  test("a tail segment still running at the invocation deadline refuses at its next checkpoint", async () => {
    const { instance, refusals } = await explicitInstance(true, TAIL_SOURCE, {
      deadlineMs: 50,
      fuel: 1e12,
    });
    const { value } = await instance.invoke("app/server.ts#spin", [], request("d"));
    await expect((value as { done: Promise<unknown> }).done).rejects.toMatchObject({
      code: "KST_SERVER_DEADLINE_EXCEEDED",
    });
    expect(refusals.map(describeRefusal)).toEqual([
      { kind: "deadline", frame: "d", origin: undefined },
    ]);
    await instance.tailsEnded();
    instance.dispose();
  });
});

describe.each([true, false])("receiver-form callables (explicitFrames: %s)", (explicitFrames) => {
  test("host code's receiver reaches a this-using function; after disposal the call refuses retired", async () => {
    const { instance, refusals } = await explicitInstance(explicitFrames);
    const receiver = { tag: "r" };
    let held: Function | undefined;
    const keep = (fn: Function): unknown => {
      held = fn;
      return Reflect.apply(fn, receiver, []) === receiver;
    };
    expect((await instance.invoke("app/server.ts#hand", [keep], request("h"))).value).toBe(true);
    // Not constructible, as a native method is not.
    expect(() => Reflect.construct(held!, [])).toThrowError(TypeError);
    instance.dispose();
    expect(describeRefusal(caught(() => Reflect.apply(held!, receiver, [])))).toMatchObject({
      kind: "retired",
    });
    expect(refusals.map((refused) => refused.kind)).toEqual(["retired"]);
  });
});

const CLASS_SOURCE = `"use server";
class Counter {
  n = 0;
  increment() { return ++this.n; }
}
export function make(use: (counter: unknown) => unknown) {
  const counter = new Counter();
  use(counter);
  return counter;
}
`;

describe("minted class members (explicit frames)", () => {
  test("a minted method runs on the current frame, and with none refuses drained", async () => {
    const { instance, refusals } = await explicitInstance(true, CLASS_SOURCE);
    type Counter = { readonly n: number; increment(): number };
    const use = (counter: unknown): unknown => (counter as Counter).increment();
    const counter = (await instance.invoke("app/server.ts#make", [use], request("k")))
      .value as Counter;
    expect(counter.n).toBe(1);
    // A promise reaction: no frame is current, and the method was exposed on the
    // initialization frame, which drained when initialization ended.
    const reaction = await Promise.resolve().then(() => caught(() => counter.increment()));
    expect(describeRefusal(reaction)).toMatchObject({ kind: "drained" });
    expect(counter.n).toBe(1);
    expect(refusals.map((refused) => refused.kind)).toEqual(["drained"]);
    instance.dispose();
  });
});

const CONSTRUCTOR_SOURCE = `"use server";
class Counter {
  n: number;
  constructor(start: number) { this.n = start; }
  increment() { return ++this.n; }
}
class Sub extends Counter {}
export function classes(use: (counter: unknown, sub: unknown) => unknown) {
  return use(Counter, Sub);
}
`;

describe.each([true, false])("minted class constructors (explicitFrames: %s)", (explicitFrames) => {
  type CounterClass = new (start: number) => { readonly n: number; increment(): number };
  test("host new, Reflect.construct with a subclass and a call without new; outside any frame and after disposal they refuse", async () => {
    const { instance, refusals } = await explicitInstance(explicitFrames, CONSTRUCTOR_SOURCE);
    let Counter!: CounterClass;
    let Sub!: Function;
    const use = (counter: unknown, sub: unknown): unknown => {
      Counter = counter as CounterClass;
      Sub = sub as Function;
      const made = new Counter(3);
      const derived = Reflect.construct(Counter, [7], Sub) as { readonly n: number };
      return [
        made.n,
        made.increment(),
        made instanceof Counter,
        derived.n,
        derived instanceof Sub,
        (caught(() => (Counter as unknown as (start: number) => unknown)(1)) as Error).message,
      ];
    };
    expect((await instance.invoke("app/server.ts#classes", [use], request("m"))).value).toEqual([
      3,
      4,
      true,
      7,
      true,
      "Class constructor Counter cannot be invoked without 'new'",
    ]);
    // A promise reaction has no current frame. Explicit frames run it on the exposure frame,
    // initialization's, which drained; the native carrier has no frame to run it on.
    const reaction = await Promise.resolve().then(() => caught(() => new Counter(1)));
    expect(describeRefusal(reaction)).toMatchObject({
      kind: explicitFrames ? "drained" : "no-frame",
    });
    instance.dispose();
    expect(describeRefusal(caught(() => new Counter(1)))).toMatchObject({ kind: "retired" });
    expect(refusals.map((refused) => refused.kind)).toEqual([
      explicitFrames ? "drained" : "no-frame",
      "retired",
    ]);
  });
});

/**
 * `app/server.ts` of one revision: `hits` and `kept` are declarations no candidate changes;
 * `mode`, `config` and `label` the ones each candidate changes (`prefix` marks its `label`);
 * `gone`, `gonePeek` and `goneBumper` declarations the preview removes.
 */
const serverSource = (mode: string, prefix: string, gone: boolean) => `"use server";
let hits = 0;
let mode = "${mode}";
const config = { label: "${mode}" };
let kept: (() => string) | undefined;
${
  gone
    ? `let gone = 1;
export function gonePeek() { return gone; }
export function goneBumper() { return () => { gone = gone + 1; return gone; }; }
`
    : ""
}export function hit() { hits = hits + 1; return hits; }
export function label() { return ${prefix}mode + ":" + config.label; }
export function keep() { kept = () => "kept:" + mode; return kept; }
export function keepLabel() { kept = label; return label; }
export function callKept() { return kept === undefined ? "none" : kept(); }
export function run(fn: () => unknown) { return fn(); }
export function setMode(next: string) { mode = next; return mode; }
export async function wait(p: Promise<number>) { const value = await p; return label() + "/" + value; }
export function state() { return { hits, mode, config, kept, ${gone ? "gone, gonePeek, goneBumper, " : ""}hit, label, keep, keepLabel, callKept, run, setMode, wait, state }; }
`;

/** A module of the saved revision the preview drops. */
const OLD = `"use server";
let legacy = 1;
export function legacyPeek() { return legacy; }
export function bumper() { return () => { legacy = legacy + 1; return legacy; }; }
export function oldState() { return { legacy, legacyPeek, bumper, oldState }; }
`;

/** The saved revision a provisional update applies over. */
const SAVED = { "app/server.ts": serverSource("saved", "", true), "app/old.ts": OLD };

/**
 * A candidate: `mode`, `config` and `label` changed, `gone` and its readers removed, a module with
 * a query and its own load-time state added, `app/old.ts` dropped.
 */
const PREVIEW = {
  "app/server.ts": serverSource("preview", `"P " + `, false),
  "app/tasks.ts": `"use server";
const rows = ["a", "b"];
let count = 0;
count = count + 5;
export function listTasks() { return rows.slice(); }
export function sideCount() { count = count + 1; return count; }
`,
};

/** Another candidate: other changed values, another added query, `app/old.ts` kept. */
const SECOND = {
  ...SAVED,
  "app/server.ts": serverSource("second", `"Q " + `, true),
  "app/tasks.ts": `"use server";
const rows = ["q"];
export function listTasks() { return rows.slice(); }
`,
};

/** Every entry the observation reads; none writes. */
const OBSERVED = [
  "app/server.ts#state",
  "app/server.ts#label",
  "app/server.ts#gonePeek",
  "app/tasks.ts#listTasks",
  "app/old.ts#legacyPeek",
  "app/old.ts#oldState",
] as const;

describe("provisional in-place updates", () => {
  type Outcome = { readonly value: unknown } | { readonly code: unknown; readonly message: string };
  const call = async (
    instance: ServerInterpreterInstance,
    entry: string,
    args: readonly unknown[] = [],
  ): Promise<Outcome> => {
    try {
      return { value: (await instance.invoke(entry, args, request(`call:${entry}`))).value };
    } catch (error) {
      return { code: (error as { code?: unknown }).code, message: (error as Error).message };
    }
  };
  /** What a caller can observe: each entry's answer or refusal, `state()` by key. */
  const observe = async (instance: ServerInterpreterInstance) =>
    Object.fromEntries(
      await Promise.all(OBSERVED.map(async (entry) => [entry, await call(instance, entry)])),
    ) as Record<(typeof OBSERVED)[number], Outcome>;
  const stateOf = (
    observed: Record<(typeof OBSERVED)[number], Outcome>,
    entry: "app/server.ts#state" | "app/old.ts#oldState" = "app/server.ts#state",
  ) => (observed[entry] as { value: Record<string, unknown> }).value;
  const prepareOn = async (
    instance: ServerInterpreterInstance,
    sources: Readonly<Record<string, string>>,
  ) => {
    const { execution, profile } = await executionOf(sources);
    const prepared = instance.prepareUpdate({ execution, profile });
    if (prepared.kind !== "prepared") throw new Error(`refused: ${prepared.reason}`);
    return prepared;
  };
  const UPDATE_RUN = { requestId: "update", cancelled: () => false };
  const superseded = {
    code: "KST_INTERPRETER_EVALUATION_INVALID",
    message: expect.stringContaining("superseded-run"),
  };
  const applyTo = async (
    instance: ServerInterpreterInstance,
    sources: Readonly<Record<string, string>>,
  ) => {
    const prepared = await prepareOn(instance, sources);
    expect(prepared.apply(UPDATE_RUN)).toEqual({ kind: "applied" });
    return prepared;
  };
  /**
   * An instance of SAVED that served calls: `hits` is 1 and `kept` a closure a saved call made.
   * Natively (`explicitFrames: false`) each closure has one host callable, so values compare by
   * identity; a continuation needs explicit frames on this slot-only carrier.
   */
  const servedSaved = async (explicitFrames = false) => {
    const { instance, refusals } = await explicitInstance(explicitFrames, SAVED);
    expect(await call(instance, "app/server.ts#hit")).toEqual({ value: 1 });
    const savedClosure = (await call(instance, "app/server.ts#keep")) as { value: () => string };
    return { instance, refusals, savedClosure: savedClosure.value };
  };

  test("an abort restores every declaration, module and entry; preview writes to unchanged declarations stay, preview closures refuse KST_INTERPRETER_EVALUATION_INVALID", async () => {
    const { instance, refusals, savedClosure } = await servedSaved();
    const before = await observe(instance);
    expect(before).toMatchObject({
      "app/server.ts#label": { value: "saved:saved" },
      "app/server.ts#gonePeek": { value: 1 },
      "app/tasks.ts#listTasks": { code: "KST_INTERPRETER_EVALUATION_INVALID" },
      "app/old.ts#legacyPeek": { value: 1 },
    });

    const prepared = await applyTo(instance, PREVIEW);
    // The preview runs for every call: changed and added declarations; the removed declarations
    // and the dropped module are gone.
    expect(await observe(instance)).toMatchObject({
      "app/server.ts#label": { value: "P preview:preview" },
      "app/server.ts#gonePeek": { code: "KST_INTERPRETER_EVALUATION_INVALID" },
      "app/tasks.ts#listTasks": { value: ["a", "b"] },
      "app/old.ts#legacyPeek": { code: "KST_INTERPRETER_EVALUATION_INVALID" },
      "app/old.ts#oldState": { code: "KST_INTERPRETER_EVALUATION_INVALID" },
    });
    // Preview code writes two declarations the preview did not change.
    expect(await call(instance, "app/server.ts#hit")).toEqual({ value: 2 });
    const previewClosure = (await call(instance, "app/server.ts#keep")) as { value: () => string };
    expect(await call(instance, "app/server.ts#callKept")).toEqual({ value: "kept:preview" });

    expect(prepared.abort()).toEqual({ kind: "aborted" });
    const after = await observe(instance);
    for (const entry of OBSERVED)
      if (entry !== "app/server.ts#state" && entry !== "app/old.ts#oldState")
        expect(after[entry], entry).toEqual(before[entry]);
    // Every module-level value of both saved modules is the saved one, by identity (functions are
    // their exposed callables, one per closure), except the two unchanged declarations preview
    // code wrote.
    for (const entry of ["app/server.ts#state", "app/old.ts#oldState"] as const) {
      const saved = stateOf(before, entry);
      const restored = stateOf(after, entry);
      expect(Object.keys(restored).sort()).toEqual(Object.keys(saved).sort());
      for (const key of Object.keys(saved)) {
        const expected = key === "hits" ? 2 : key === "kept" ? previewClosure.value : saved[key];
        expect(restored[key], `${entry} ${key}`).toBe(expected);
      }
    }
    // The closure preview code created refuses, from interpreted code and through its host handle;
    // the closure a saved call created runs the saved code.
    expect(await call(instance, "app/server.ts#callKept")).toEqual(superseded);
    expect(await call(instance, "app/server.ts#run", [previewClosure.value])).toEqual(superseded);
    expect(await call(instance, "app/server.ts#run", [savedClosure])).toEqual({
      value: "kept:saved",
    });
    expect(refusals).toEqual([]);
    instance.dispose();
  });

  test("an abort waits for calls on the preview; another update prepares only after the commit or abort", async () => {
    const { instance } = await servedSaved(true);
    const prepared = await applyTo(instance, PREVIEW);
    const gate = deferred<number>();
    const pending = instance.invoke("app/server.ts#wait", [gate.promise], request("w"));
    expect(prepared.abort()).toEqual({
      kind: "refused",
      reason: "invocation-in-flight",
      detail: instance.instanceId,
    });
    const { execution, profile } = await executionOf(SECOND);
    expect(caught(() => instance.prepareUpdate({ execution, profile }))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
      message: expect.stringContaining("commit or abort it"),
    });
    gate.resolve(7);
    expect((await pending).value).toBe("P preview:preview/7");
    expect(prepared.abort()).toEqual({ kind: "aborted" });
    expect(await call(instance, "app/server.ts#label")).toEqual({ value: "saved:saved" });
    expect(instance.prepareUpdate({ execution, profile }).kind).toBe("prepared");
    instance.dispose();
  });

  test("apply then commit equals the save path's update; calls before the apply then refuse, calls on the preview keep their closures", async () => {
    const provisional = await servedSaved();
    const saved = await servedSaved();
    const prepared = await applyTo(provisional.instance, PREVIEW);
    const previewClosure = (await call(provisional.instance, "app/server.ts#keep")) as {
      value: () => string;
    };
    prepared.commit();
    const { execution, profile } = await executionOf(PREVIEW);
    expect(
      saved.instance.update({ execution, profile, requestId: "save", cancelled: () => false }),
    ).toEqual({ kind: "committed" });
    // Both instances ran `hit` and `keep` once each on SAVED; the provisional one also ran `keep`
    // on the preview.
    for (const { instance, savedClosure } of [provisional, saved]) {
      const observed = await observe(instance);
      expect(observed).toMatchObject({
        "app/server.ts#label": { value: "P preview:preview" },
        "app/tasks.ts#listTasks": { value: ["a", "b"] },
        "app/old.ts#legacyPeek": { code: "KST_INTERPRETER_EVALUATION_INVALID" },
      });
      expect(stateOf(observed)).toMatchObject({ hits: 1, mode: "preview" });
      expect(stateOf(observed).config).toEqual({ label: "preview" });
      expect(await call(instance, "app/server.ts#run", [savedClosure])).toEqual(superseded);
    }
    expect(await call(provisional.instance, "app/server.ts#run", [previewClosure.value])).toEqual({
      value: "kept:preview",
    });
    expect(caught(() => prepared.abort())).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    provisional.instance.dispose();
    saved.instance.dispose();
  });

  test("apply, abort, apply another candidate, commit ends in the second candidate's state", async () => {
    const { instance } = await servedSaved();
    expect((await applyTo(instance, PREVIEW)).abort()).toEqual({ kind: "aborted" });
    (await applyTo(instance, SECOND)).commit();
    const direct = await servedSaved();
    const { execution, profile } = await executionOf(SECOND);
    direct.instance.update({ execution, profile, requestId: "save", cancelled: () => false });
    for (const each of [instance, direct.instance]) {
      const observed = await observe(each);
      expect(observed).toMatchObject({
        "app/server.ts#label": { value: "Q second:second" },
        "app/tasks.ts#listTasks": { value: ["q"] },
        "app/old.ts#legacyPeek": { value: 1 },
      });
      expect(stateOf(observed)).toMatchObject({ hits: 1, mode: "second" });
      expect(stateOf(observed).config).toEqual({ label: "second" });
      each.dispose();
    }
  });

  test("a dropped module returns from an abort with what saved closures wrote to it during the preview; a removed declaration is unbound meanwhile and returns as saved", async () => {
    const { instance } = await servedSaved();
    const bumpLegacy = (await call(instance, "app/old.ts#bumper")) as { value: () => number };
    const bumpGone = (await call(instance, "app/server.ts#goneBumper")) as { value: () => number };
    const prepared = await applyTo(instance, PREVIEW);
    // The dropped module keeps its scope until a commit: a closure a saved call made writes it.
    expect(await call(instance, "app/server.ts#run", [bumpLegacy.value])).toEqual({ value: 2 });
    // The removed declaration left its module's scope: the same kind of closure cannot reach it.
    expect(await call(instance, "app/server.ts#run", [bumpGone.value])).toMatchObject({
      code: "KST_UNBOUND_IDENTIFIER_AT_RUNTIME",
      message: expect.stringContaining("gone is not bound"),
    });
    expect(prepared.abort()).toEqual({ kind: "aborted" });
    expect(await call(instance, "app/old.ts#legacyPeek")).toEqual({ value: 2 });
    expect(await call(instance, "app/server.ts#gonePeek")).toEqual({ value: 1 });
    expect(await call(instance, "app/server.ts#run", [bumpGone.value])).toEqual({ value: 2 });
    instance.dispose();
  });

  test("a changed let that saved code writes during the preview returns to its saved value", async () => {
    const { instance } = await servedSaved();
    const prepared = await applyTo(instance, PREVIEW);
    expect(await call(instance, "app/server.ts#setMode", ["written"])).toEqual({
      value: "written",
    });
    expect(prepared.abort()).toEqual({ kind: "aborted" });
    expect(await call(instance, "app/server.ts#label")).toEqual({ value: "saved:saved" });
    instance.dispose();
  });

  test("a changed function: after the abort, the candidate's closure kept in an unchanged cell and a reference a saved call took both run the saved body", async () => {
    const { instance } = await servedSaved();
    const savedLabel = (await call(instance, "app/server.ts#keepLabel")) as { value: () => string };
    const prepared = await applyTo(instance, PREVIEW);
    // The saved reference follows its declaration to the candidate's body.
    expect(await call(instance, "app/server.ts#run", [savedLabel.value])).toEqual({
      value: "P preview:preview",
    });
    expect(await call(instance, "app/server.ts#keepLabel")).toHaveProperty("value");
    expect(await call(instance, "app/server.ts#callKept")).toEqual({ value: "P preview:preview" });
    expect(prepared.abort()).toEqual({ kind: "aborted" });
    // The revert redirects the candidate's closure to the restored one (BUGS #1441).
    expect(await call(instance, "app/server.ts#callKept")).toEqual({ value: "saved:saved" });
    expect(await call(instance, "app/server.ts#run", [savedLabel.value])).toEqual({
      value: "saved:saved",
    });
    instance.dispose();
  });

  test("an added module whose load writes saved state is refused by the update guard and applies nothing", async () => {
    const { instance } = await servedSaved();
    const before = await observe(instance);
    const prepared = await prepareOn(instance, {
      ...SAVED,
      "app/side.ts": `"use server";
import { hit } from "./server";
hit();
export function sidePeek() { return 1; }
`,
    });
    expect(prepared.apply(UPDATE_RUN)).toMatchObject({
      kind: "refused",
      reason: "module-state-written",
    });
    const after = await observe(instance);
    for (const entry of OBSERVED) expect(after[entry], entry).toEqual(before[entry]);
    expect(await call(instance, "app/side.ts#sidePeek")).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    expect((await applyTo(instance, PREVIEW)).abort()).toEqual({ kind: "aborted" });
    instance.dispose();
  });

  test("an added module's own state starts fresh at each apply and leaves with each abort", async () => {
    const { instance } = await servedSaved();
    for (let round = 0; round < 3; round++) {
      const prepared = await applyTo(instance, PREVIEW);
      expect(await call(instance, "app/tasks.ts#sideCount")).toEqual({ value: 6 });
      expect(await call(instance, "app/tasks.ts#sideCount")).toEqual({ value: 7 });
      expect(prepared.abort()).toEqual({ kind: "aborted" });
      expect(await call(instance, "app/tasks.ts#sideCount")).toMatchObject({
        code: "KST_INTERPRETER_EVALUATION_INVALID",
      });
    }
    instance.dispose();
  });

  test("an abort followed by the ordinary save equals the save alone", async () => {
    const viaPreview = await servedSaved();
    const direct = await servedSaved();
    const prepared = await applyTo(viaPreview.instance, PREVIEW);
    await call(viaPreview.instance, "app/tasks.ts#sideCount");
    expect(prepared.abort()).toEqual({ kind: "aborted" });
    const { execution, profile } = await executionOf(PREVIEW);
    for (const { instance } of [viaPreview, direct])
      expect(
        instance.update({ execution, profile, requestId: "save", cancelled: () => false }),
      ).toEqual({ kind: "committed" });
    const left = await observe(viaPreview.instance);
    const right = await observe(direct.instance);
    expect({ ...left, "app/server.ts#state": undefined }).toEqual({
      ...right,
      "app/server.ts#state": undefined,
    });
    expect(stateOf(left)).toMatchObject({ hits: 1, mode: "preview" });
    expect(stateOf(right)).toMatchObject({ hits: 1, mode: "preview" });
    expect(await call(viaPreview.instance, "app/tasks.ts#sideCount")).toEqual(
      await call(direct.instance, "app/tasks.ts#sideCount"),
    );
    viaPreview.instance.dispose();
    direct.instance.dispose();
  });

  test("300 apply and abort cycles end in the saved state, and a commit after them applies", async () => {
    const { instance } = await servedSaved();
    const before = await observe(instance);
    const { execution, profile } = await executionOf(PREVIEW);
    for (let cycle = 0; cycle < 300; cycle++) {
      const prepared = instance.prepareUpdate({ execution, profile });
      if (prepared.kind !== "prepared") throw new Error(`refused: ${prepared.reason}`);
      expect(prepared.apply(UPDATE_RUN)).toEqual({ kind: "applied" });
      await call(instance, "app/tasks.ts#sideCount");
      expect(prepared.abort()).toEqual({ kind: "aborted" });
    }
    const after = await observe(instance);
    for (const entry of OBSERVED)
      if (entry === "app/server.ts#state" || entry === "app/old.ts#oldState") {
        const saved = stateOf(before, entry);
        for (const key of Object.keys(saved))
          expect(stateOf(after, entry)[key], `${entry} ${key}`).toBe(saved[key]);
      } else expect(after[entry], entry).toEqual(before[entry]);
    const prepared = instance.prepareUpdate({ execution, profile });
    if (prepared.kind !== "prepared") throw new Error(`refused: ${prepared.reason}`);
    expect(prepared.apply(UPDATE_RUN)).toEqual({ kind: "applied" });
    prepared.commit();
    expect(await call(instance, "app/server.ts#label")).toEqual({ value: "P preview:preview" });
    expect(await call(instance, "app/tasks.ts#sideCount")).toEqual({ value: 6 });
    instance.dispose();
  });

  test("a second prepared update applied while one is applied throws; the first stays applied and aborts", async () => {
    const { instance } = await servedSaved();
    const first = await prepareOn(instance, PREVIEW);
    const second = await prepareOn(instance, SECOND);
    expect(first.apply(UPDATE_RUN)).toEqual({ kind: "applied" });
    expect(caught(() => second.apply(UPDATE_RUN))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
      message: expect.stringContaining("another server update is applied"),
    });
    expect(await call(instance, "app/server.ts#label")).toEqual({ value: "P preview:preview" });
    expect(first.abort()).toEqual({ kind: "aborted" });
    expect(await call(instance, "app/server.ts#label")).toEqual({ value: "saved:saved" });
    instance.dispose();
  });

  test("disposal while an update is applied: the abort refuses retired, the commit only settles, nothing prepares", async () => {
    const aborted = await servedSaved();
    const applied = await applyTo(aborted.instance, PREVIEW);
    aborted.instance.dispose();
    expect(applied.abort()).toMatchObject({ kind: "refused", reason: "retired" });
    expect(caught(() => applied.commit())).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    const committed = await servedSaved();
    const other = await applyTo(committed.instance, PREVIEW);
    committed.instance.dispose();
    other.commit();
    expect(caught(() => other.abort())).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    for (const { instance } of [aborted, committed]) {
      const { execution, profile } = await executionOf(SAVED);
      expect(instance.prepareUpdate({ execution, profile })).toMatchObject({
        kind: "refused",
        reason: "retired",
      });
      expect(await call(instance, "app/server.ts#label")).toMatchObject({
        message: "refused retired",
      });
    }
  });
});

function caught(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

describe("a module-scope Router action across an in-place update", () => {
  // As the Worker binds it: the server build of the Router (`node` condition), whose `action`
  // registers nothing, under the registration journal.
  const registry = (router as unknown as { _$actionRegistry: Map<string, unknown> })
    ._$actionRegistry;
  const sources = (k: number) => ({
    "app/actions.ts": `import { action } from "@solidjs/router";
export const save = action(async (n: number) => n + ${k}, "save");
export const tag = ${k};
`,
    "app/server.ts": `"use server";
import { save, tag } from "./actions";
export function check() { return [tag, save.url]; }
`,
  });

  test("a re-evaluated action updates in place and the server registry stays empty", async () => {
    const { instance } = await explicitInstance(false, sources(1), {}, router);
    const check = async () =>
      (await instance.invoke("app/server.ts#check", [], request("check"))).value;
    expect(await check()).toEqual([1, "https://action/save"]);
    const { execution, profile } = await executionOf(sources(2), router);
    const prepared = instance.prepareUpdate({ execution, profile });
    if (prepared.kind !== "prepared") throw new Error(`refused: ${prepared.reason}`);
    expect(prepared.apply({ requestId: "update", cancelled: () => false })).toEqual({
      kind: "applied",
    });
    prepared.commit();
    expect(await check()).toEqual([2, "https://action/save"]);
    expect(registry.size).toBe(0);
    instance.dispose();
  });
});

describe("an environment update: unchanged code, changed rows", () => {
  const SECRET = "KARST_INSTANCE_ENV_SECRET";
  const OTHER = "KARST_INSTANCE_ENV_OTHER";
  const ORIGIN = "KARST_INSTANCE_ENV_ORIGIN";
  const PUBLIC = "PUBLIC_KARST_INSTANCE_ENV";
  const RUN = { requestId: "environment", cancelled: () => false };
  const server = (extra = "") => `"use server";
let hits = 0;
let plain = process.env.${SECRET} ?? null;
const secretAtLoad = process.env.${SECRET} ?? null;
const publicAtLoad = import.meta.env.${PUBLIC} ?? null;
${extra}
export function hit() { hits += 1; return hits; }
export function read() {
  return {
    secret: process.env.${SECRET} ?? null,
    pub: import.meta.env.${PUBLIC} ?? null,
    names: Object.keys(process.env).sort(),
    secretAtLoad,
    publicAtLoad,
    plain,
    hits,
  };
}
`;
  const instanceOf = async (names: readonly string[], extra?: string) => {
    const { instance } = await explicitInstance(false, server(extra), {}, {}, names);
    const read = async () =>
      (await instance.invoke("app/server.ts#read", [], request("read"))).value as Record<
        string,
        unknown
      >;
    const hit = async () => (await instance.invoke("app/server.ts#hit", [], request("hit"))).value;
    return { instance, read, hit };
  };
  const preparedOf = (instance: ServerInterpreterInstance, names: readonly string[]) => {
    const prepared = instance.prepareEnvironmentUpdate(names);
    if (prepared.kind !== "prepared") throw new Error(`not prepared: ${prepared.kind}`);
    return prepared;
  };

  beforeEach(() => {
    process.env[SECRET] = "sk_test_value_0";
    process.env[OTHER] = "other";
    process.env[ORIGIN] = "https://one.test";
    process.env[PUBLIC] = "public-0";
  });
  afterEach(() => {
    for (const name of [SECRET, OTHER, ORIGIN, PUBLIC]) delete process.env[name];
  });

  test("no changed row prepares nothing; a changed value re-evaluates a const that reads it, a function reads it at its next call, and other cells keep their values", async () => {
    const { instance, read, hit } = await instanceOf([SECRET]);
    expect(await hit()).toBe(1);
    expect(instance.prepareEnvironmentUpdate([SECRET])).toEqual({ kind: "unchanged" });
    // A variable outside the name list is in neither row.
    process.env[OTHER] = "changed";
    expect(instance.prepareEnvironmentUpdate([SECRET])).toEqual({ kind: "unchanged" });
    process.env[SECRET] = "sk_test_value_1";
    const prepared = preparedOf(instance, [SECRET]);
    // Nothing ran yet: the running revision reads the rows it holds.
    expect(await read()).toMatchObject({
      secret: "sk_test_value_0",
      secretAtLoad: "sk_test_value_0",
    });
    expect(prepared.apply(RUN)).toEqual({ kind: "applied" });
    prepared.commit();
    expect(await read()).toEqual({
      secret: "sk_test_value_1",
      pub: "public-0",
      names: [SECRET],
      secretAtLoad: "sk_test_value_1",
      publicAtLoad: "public-0",
      // A plainly read `let` and call-written state keep their values.
      plain: "sk_test_value_0",
      hits: 1,
    });
    // The committed rows are the instance's: the same environment prepares nothing.
    expect(instance.prepareEnvironmentUpdate([SECRET])).toEqual({ kind: "unchanged" });
    instance.dispose();
  });

  test("a change of the name list alone, a removed name and a PUBLIC_ value each change their row", async () => {
    const { instance, read } = await instanceOf([SECRET]);
    let prepared = preparedOf(instance, [SECRET, OTHER]);
    expect(prepared.apply(RUN)).toEqual({ kind: "applied" });
    prepared.commit();
    expect(await read()).toMatchObject({
      names: [OTHER, SECRET].sort(),
      secret: "sk_test_value_0",
    });
    delete process.env[SECRET];
    prepared = preparedOf(instance, [SECRET, OTHER]);
    expect(prepared.apply(RUN)).toEqual({ kind: "applied" });
    prepared.commit();
    expect(await read()).toMatchObject({ names: [OTHER], secret: null, secretAtLoad: null });
    process.env[PUBLIC] = "public-1";
    prepared = preparedOf(instance, [SECRET, OTHER]);
    expect(prepared.apply(RUN)).toEqual({ kind: "applied" });
    prepared.commit();
    expect(await read()).toMatchObject({ pub: "public-1", publicAtLoad: "public-1", secret: null });
    instance.dispose();
  });

  test("only a row whose value differs is named: a declaration over the other row is not re-evaluated", async () => {
    // `made` calls at load time over import.meta.env: re-evaluating it refuses.
    const { instance, read } = await instanceOf(
      [SECRET],
      `function make(value: unknown) { return { value }; }\nlet made = make(import.meta.env.${PUBLIC});\nexport function madeOf() { return made.value; }`,
    );
    process.env[SECRET] = "sk_test_value_1";
    const prepared = preparedOf(instance, [SECRET]);
    expect(prepared.apply(RUN)).toEqual({ kind: "applied" });
    prepared.commit();
    expect(await read()).toMatchObject({ secret: "sk_test_value_1" });
    process.env[PUBLIC] = "public-1";
    const refused = instance.prepareEnvironmentUpdate([SECRET]);
    const outcome = refused.kind === "prepared" ? refused.apply(RUN) : refused;
    expect(outcome).toMatchObject({ kind: "refused" });
    // Refused: the instance keeps the rows it held.
    expect(await read()).toMatchObject({ pub: "public-0", publicAtLoad: "public-0" });
    instance.dispose();
  });

  test("an aborted or discarded update leaves the rows the instance held", async () => {
    const { instance, read, hit } = await instanceOf([SECRET]);
    expect(await hit()).toBe(1);
    process.env[SECRET] = "sk_test_value_1";
    preparedOf(instance, [SECRET]).discard();
    expect(await read()).toMatchObject({
      secret: "sk_test_value_0",
      secretAtLoad: "sk_test_value_0",
    });
    const prepared = preparedOf(instance, [SECRET]);
    expect(prepared.apply(RUN)).toEqual({ kind: "applied" });
    expect(await read()).toMatchObject({
      secret: "sk_test_value_1",
      secretAtLoad: "sk_test_value_1",
    });
    expect(prepared.abort()).toEqual({ kind: "aborted" });
    expect(await read()).toMatchObject({
      secret: "sk_test_value_0",
      secretAtLoad: "sk_test_value_0",
      hits: 1,
    });
    // The row is still a change against the rows the instance holds.
    const again = preparedOf(instance, [SECRET]);
    expect(again.apply(RUN)).toEqual({ kind: "applied" });
    again.commit();
    expect(await read()).toMatchObject({
      secret: "sk_test_value_1",
      secretAtLoad: "sk_test_value_1",
    });
    instance.dispose();
  });

  test("a re-evaluated initializer that throws fails the apply and the instance keeps its rows and values", async () => {
    const { instance, read } = await instanceOf(
      [SECRET, ORIGIN],
      `function required(value: string | undefined): string {
  if (value === undefined || !value.startsWith("https://")) throw new Error("bad origin " + value);
  return value;
}
const origin = required(process.env.${ORIGIN});
export function originOf() { return origin; }`,
    );
    const originOf = async () =>
      (await instance.invoke("app/server.ts#originOf", [], request("origin"))).value;
    process.env[ORIGIN] = "sk_test_value_1";
    process.env[SECRET] = "sk_test_value_2";
    const prepared = preparedOf(instance, [SECRET, ORIGIN]);
    expect(prepared.apply(RUN)).toMatchObject({ kind: "failed", reason: "initialization-threw" });
    expect(await originOf()).toBe("https://one.test");
    expect(await read()).toMatchObject({
      secret: "sk_test_value_0",
      secretAtLoad: "sk_test_value_0",
    });
    process.env[ORIGIN] = "https://two.test";
    const next = preparedOf(instance, [SECRET, ORIGIN]);
    expect(next.apply(RUN)).toEqual({ kind: "applied" });
    next.commit();
    expect(await originOf()).toBe("https://two.test");
    expect(await read()).toMatchObject({ secret: "sk_test_value_2" });
    instance.dispose();
  });
});
