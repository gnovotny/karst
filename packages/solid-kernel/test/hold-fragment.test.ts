// @vitest-environment jsdom
// Karst fork: `_$HY.fr.hold(id)` (README "Recorded change set", hydration.ts hold row; S3 plan
// R10). A held streamed boundary keeps its fallback, never renders its content (not on a late
// settle, not on a re-run), and releases its pending count so global hydration can end. Solid's
// truncation sweep skips it while still failing every other unsettled boundary (R1).
import { afterEach, describe, expect, it } from "vitest";
import { createRoot, createSignal, flush } from "@solidjs/signals";
import { enableHydration, sharedConfig } from "../solid/src/client/hydration.js";
import { Loading } from "../solid/src/client/flow.js";

type Pending = Promise<boolean> & { s?: number; v?: unknown };
type Ledger = { hold(id: string): boolean; reject(id: string): boolean; pending(): boolean };

function pending(): { ref: Pending; resolve(value: boolean): void } {
  let resolve!: (value: boolean) => void;
  const ref = new Promise<boolean>((done) => { resolve = done; }) as Pending;
  ref.s = 0;
  return { ref, resolve };
}

/** A document whose header script declared `records`, then the runtime's `hydrate()` setup. */
function startHydration(records: Record<string, unknown>): Ledger {
  (globalThis as any)._$HY = { modules: {}, loading: {}, r: records, events: [], completed: new WeakSet() };
  enableHydration();
  sharedConfig.hydrating = true;
  (sharedConfig as any).has = (id: string) => id in records;
  (sharedConfig as any).load = (id: string) => records[id];
  (sharedConfig as any).gather = () => {};
  return (globalThis as any)._$HY.fr as Ledger;
}

function stopHydration(): void {
  sharedConfig.hydrating = false;
}

/** The document's registry outlives the root pass: a boundary resuming later still reads it. */
function clearRegistry(): void {
  (sharedConfig as any).has = undefined;
  (sharedConfig as any).load = undefined;
  (sharedConfig as any).gather = undefined;
}

const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A `<Loading>`; outside JSX it is the boundary's accessor. */
function boundary(label: () => string, rendered: string[], name: string): () => unknown {
  return Loading({
    get fallback() { return label(); },
    get children() { rendered.push(name); return `content ${name}`; },
  }) as unknown as () => unknown;
}

/** A seroval-shaped resolver `{p, s, f}` published in the cross-reference scope, as the stream writes it. */
function serovalPending(): Pending {
  let reject!: (err: unknown) => void;
  const p = new Promise<boolean>((_, fail) => { reject = fail; }) as Pending;
  p.s = 0;
  const resolver = { p, s: () => {}, f: (err: unknown) => reject(err) };
  (globalThis as any).$R = { t: [...(((globalThis as any).$R?.t as unknown[]) ?? []), resolver] };
  return p;
}

afterEach(() => {
  stopHydration();
  clearRegistry();
  delete (globalThis as any)._$HY;
  delete (globalThis as any).$R;
  delete (document as any).readyState;
});

describe("_$HY.fr.hold (Karst fork, S3B R10)", () => {
  it("releases a pending boundary without resuming it: hydration ends and a late settle renders nothing", async () => {
    const fr = pending();
    const ledger = startHydration({ t0_fr: fr.ref });
    const rendered: string[] = [];
    let result!: () => unknown;
    createRoot(() => { result = boundary(() => "wait", rendered, "a"); }, { id: "t" });
    flush();
    expect(result()).toBe("wait");
    let ended = false;
    sharedConfig.onHydrationEnd!(() => { ended = true; });
    stopHydration();
    await tick();
    expect(ended).toBe(false);

    expect(ledger.hold("t0")).toBe(true);
    await tick();
    expect(ended).toBe(true);
    expect(fr.ref.s).toBe(3);
    expect(ledger.pending()).toBe(false);

    fr.resolve(true);
    await tick(20);
    flush();
    expect(rendered).toEqual([]);
    expect(result()).toBe("wait");
    // Held, then settled: a second hold is refused.
    expect(ledger.hold("t0")).toBe(false);
  });

  it("refuses an absent or settled declaration", () => {
    const ledger = startHydration({ t0_fr: Object.assign(Promise.resolve(true), { s: 1 }) });
    expect(ledger.hold("t0")).toBe(false);
    expect(ledger.hold("t9")).toBe(false);
  });

  it("a held boundary re-run after hydration shows its fallback, never its content", async () => {
    const fr = pending();
    const ledger = startHydration({ t0_fr: fr.ref });
    const rendered: string[] = [];
    const [label, setLabel] = createSignal("wait");
    let result!: () => unknown;
    createRoot(() => { result = boundary(label, rendered, "a"); }, { id: "t" });
    flush();
    stopHydration();
    expect(ledger.hold("t0")).toBe(true);
    await tick();
    setLabel("still waiting");
    flush();
    expect(result()).toBe("still waiting");
    expect(rendered).toEqual([]);
  });

  it("Solid's truncation sweep skips a held boundary and fails the others at their boundaries", async () => {
    Object.defineProperty(document, "readyState", { configurable: true, get: () => "loading" });
    const held = pending();
    const truncated = pending();
    const ledger = startHydration({ t0_fr: held.ref, t1_fr: truncated.ref });
    const rendered: string[] = [];
    let first!: () => unknown;
    let second!: () => unknown;
    createRoot(() => {
      first = boundary(() => "wait a", rendered, "a");
      second = boundary(() => "wait b", rendered, "b");
    }, { id: "t" });
    flush();
    stopHydration();
    expect(ledger.hold("t0")).toBe(true);

    document.dispatchEvent(new Event("DOMContentLoaded"));
    await tick(20);
    flush();
    expect(held.ref.s).toBe(3);
    expect(truncated.ref.s).toBe(2);
    expect(rendered).toEqual(["b"]);
    expect(first()).toBe("wait a");
    expect(second()).not.toBe("wait b");
  });
});

describe("_$HY.fr.reject (Karst fork, S3B R12)", () => {
  // Module state (held ids) outlives a test, so these boundaries use their own render id `u`.
  it("rejects a pending declaration as a server-failed fragment: its boundary renders fresh and hydration ends", async () => {
    const fr = serovalPending();
    const ledger = startHydration({ u0_fr: fr });
    const rendered: string[] = [];
    let result!: () => unknown;
    createRoot(() => { result = boundary(() => "wait", rendered, "a"); }, { id: "u" });
    flush();
    expect(result()).toBe("wait");
    let ended = false;
    sharedConfig.onHydrationEnd!(() => { ended = true; });
    stopHydration();

    expect(ledger.reject("u0")).toBe(true);
    expect(fr.s).toBe(2);
    expect((fr.v as Error).message).toBe("Internal Server Error");
    await tick(20);
    flush();
    expect(ended).toBe(true);
    // The boundary's accessor renders its fresh content once read (as `insert` reads it).
    expect(result()).not.toBe("wait");
    expect(rendered).toEqual(["a"]);
    expect(ledger.pending()).toBe(false);
  });

  it("releases a waiting boundary without a seroval resolver through the truncation race", async () => {
    const fr = pending();
    const ledger = startHydration({ u0_fr: fr.ref });
    const rendered: string[] = [];
    let result!: () => unknown;
    createRoot(() => { result = boundary(() => "wait", rendered, "a"); }, { id: "u" });
    flush();
    stopHydration();
    expect(ledger.reject("u0")).toBe(true);
    await tick(20);
    flush();
    expect(result()).not.toBe("wait");
    expect(rendered).toEqual(["a"]);
  });

  it("the first decision wins: hold and reject refuse each other, and a settled declaration refuses both", () => {
    const ledger = startHydration({ u0_fr: pending().ref, u1_fr: pending().ref,
      u2_fr: Object.assign(Promise.resolve(true), { s: 1 }) });
    expect(ledger.hold("u0")).toBe(true);
    expect(ledger.reject("u0")).toBe(false);
    expect(ledger.reject("u1")).toBe(true);
    expect(ledger.hold("u1")).toBe(false);
    expect(ledger.reject("u2")).toBe(false);
    expect(ledger.reject("u9")).toBe(false);
  });

  it("Solid's truncation sweep leaves a rejected declaration alone", async () => {
    Object.defineProperty(document, "readyState", { configurable: true, get: () => "loading" });
    const rejected = serovalPending();
    const ledger = startHydration({ w0_fr: rejected });
    const rendered: string[] = [];
    let result!: () => unknown;
    createRoot(() => { result = boundary(() => "wait", rendered, "a"); }, { id: "w" });
    flush();
    stopHydration();
    expect(ledger.reject("w0")).toBe(true);
    const value = rejected.v;
    document.dispatchEvent(new Event("DOMContentLoaded"));
    await tick(20);
    flush();
    // Still the server-shaped rejection, not the sweep's truncation error, and rendered once.
    expect(rejected.v).toBe(value);
    expect(result()).not.toBe("wait");
    expect(rendered).toEqual(["a"]);
  });
});
