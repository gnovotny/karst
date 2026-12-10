import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import type { NormNode } from "@karst/nf-core";
/**
 * Quarantine / fuel-abort catchability firewall.
 * Interpreted `catch` intercepts only a branded `InterpretedException`. Fuel
 * (KST_FUEL_EXHAUSTED), depth (KST_EVALUATION_DEPTH_EXCEEDED), frozen write (KST_FROZEN_VALUE_MUTATED), native() products
 * (KST_INTERPRETED_FORM_UNSUPPORTED), and HostDiagnostic all escape. Group A pins the host-frame
 * propagation paths; Group B is the Try/Throw firewall contract and is on.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import {
  callClosure,
  Closure,
  deepFreeze,
  HostDiagnostic,
  INTERP_OWNED_CODES,
  Interpreter,
  InterpError,
  mintHostHandle,
  type TraceEntry,
  isClosure,
  isDiagnosticShaped,
  isHostDiagnostic,
  isInterpError,
  isMethodRef,
  isInterpretedException,
  isUncaughtThrow,
  MethodRef,
  mintInterpreterHostAbort,
  type RunOptions,
} from "../../src/evaluator/index";
import * as interpNs from "../../src/evaluator/index";
import { InterpretedException, UncaughtThrow } from "../../src/evaluator/errors";
import * as valuesNs from "../../src/evaluator/values";
import { caughtName, expectCode, expectUncatchable, nf, run, val } from "./helpers";
import { caught, relaxedHarness } from "./relaxed-harness";

// ── Group A — host-frame propagation (independent of Try) ────────────────────
describe("A — host-frame abort propagation (independent of Try)", () => {
  // The abort MUST cross native / higher-order host frames unswallowed. The
  // meter throws KST_FUEL_EXHAUSTED from inside an interpreted callback the host array
  // machinery is driving; expectCode catching it at the top of run() proves it
  // propagated out of the whole evaluation (not caught by the native() wrapper
  // nor the higher-order frame).
  describe("fuel-abort propagates through native / higher-order frames (KST_FUEL_EXHAUSTED)", () => {
    test("a fuel bomb in a `filter` callback aborts the whole evaluation", async () => {
      const e = (await expectCode(
        "[1, 2, 3].filter((x: number) => { while (true) { } });",
        "KST_FUEL_EXHAUSTED",
        { budgetKind: "memo" },
      )) as InterpError;
      expect(e.quarantine).toBe(true);
    });
    test("a fuel bomb in a `sort` comparator aborts the whole evaluation", async () => {
      const e = (await expectCode(
        "[3, 1, 2].sort((a: number, b: number) => { while (true) { } });",
        "KST_FUEL_EXHAUSTED",
        { budgetKind: "memo" },
      )) as InterpError;
      expect(e.quarantine).toBe(true);
    });
  });

  // (3) After a fuel abort the meter reads exhausted (used === budget, per the
  // clamp in meter.ts: "abort happens *at* exhaustion"), and the diagnostic
  // names the offending expression.
  test("meter reads exhausted after a fuel abort, and the diagnostic names the node", async () => {
    const interp = new Interpreter();
    const meter = interp.createMeter(1_000);
    const root = await nf("[1, 2, 3].filter((x: number) => { while (true) { } });");
    let caught: InterpError | undefined;
    try {
      interp.run(root, { meter });
    } catch (e) {
      caught = e as InterpError;
    }
    expect(caught).toBeInstanceOf(InterpError);
    expect(caught!.code).toBe("KST_FUEL_EXHAUSTED");
    expect(caught!.quarantine).toBe(true);
    expect(meter.used).toBe(meter.budget); // clamp: never over budget
    expect(caught!.fuelUsed).toBe(meter.budget);
    expect(caught!.nodeKind).toBe("While"); // the looping node, named
    expect(caught!.nodeId).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
  });

  // (4) A native method that throws a HOST exception surfaces as the stable-coded
  // InterpError the native() wrapper produces — no raw host throw escapes.
  test("a native method fault surfaces as a stable-coded InterpError, not a raw host throw", async () => {
    // "x".repeat(-1) throws a host RangeError; native() re-codes it to KST_INTERPRETED_FORM_UNSUPPORTED.
    let caught: unknown;
    try {
      await run('"x".repeat(-1);');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(InterpError);
    expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(caught instanceof RangeError).toBe(false); // the host RangeError did not escape
  });
});

// ── Group B — firewall contract (Try/Throw landed) ────────────────────────────
/**
 * Interpreted `catch` intercepts ONLY an interpreted `throw <value>` (a
 * interpreted exception). Every InterpError — fuel (KST_FUEL_EXHAUSTED), call depth
 * (KST_EVALUATION_DEPTH_EXCEEDED), frozen-value mutation (KST_FROZEN_VALUE_MUTATED), and host faults wrapped by
 * native() (KST_INTERPRETED_FORM_UNSUPPORTED and kin) — is a quarantine-grade / host-level abort and
 * escapes interpreted catch unchanged, so a quarantine always reproduces
 * and interpreted code can never swallow the meter or a host-dependent
 * outcome.
 */
describe("B — firewall contract for when Try/Throw land (backlog #41)", () => {
  test("a fuel bomb inside `try` still quarantines KST_FUEL_EXHAUSTED; catch does NOT intercept", async () => {
    await expectCode(
      `function f() { try { while (true) { } } catch (e) { return "caught"; } } f();`,
      "KST_FUEL_EXHAUSTED",
      { budgetKind: "memo" },
    );
  });

  test("unbounded recursion inside `try` escapes catch as KST_EVALUATION_DEPTH_EXCEEDED", async () => {
    await expectCode(
      `function boom(n: number): number { return boom(n + 1); }
       function f() { try { boom(1); } catch (e) { return "caught"; } }
       f();`,
      "KST_EVALUATION_DEPTH_EXCEEDED",
      { budgetKind: "handler" },
    );
  });

  test("frozen-input mutation inside `try` escapes catch as KST_FROZEN_VALUE_MUTATED", async () => {
    // Pins the CURRENT taxonomy: every InterpError is host-level / uncatchable,
    // KST_FROZEN_VALUE_MUTATED included. A JS engine throws a *catchable* TypeError on a
    // frozen-object write; making frozen-mutation JS-faithfully catchable would
    // be a versioned semantics change (an ADR-grade split of "host abort" vs
    // "interpreted exception"), never a drive-by inside the Try implementation.
    await expectCode(
      `function f(task) { try { task.done = true; } catch (e) { return "caught"; } } f(task);`,
      "KST_FROZEN_VALUE_MUTATED",
      { inputs: { task: { done: false } } },
    );
  });

  test("a built-in's realm error is caught under its own name, as natively", async () => {
    // A built-in evaluated on interpreter values throws what native JS throws:
    // `catch` binds an authored Error of that name with the built-in's message.
    expect(
      await val(
        `function f() { try { return "x".repeat(-1); } catch (e) { return [e.name, e.message]; } } f();`,
      ),
    ).toEqual(["RangeError", "Invalid count value: -1"]);
    expect(
      await val(
        `function f() { try { return JSON.parse("{"); } catch (e) { return e.name; } } f();`,
      ),
    ).toBe("SyntaxError");
    expect(
      await val(
        `function f() { try { return (1.5).toFixed(101); } catch (e) { return e.name; } } f();`,
      ),
    ).toBe("RangeError");
  });

  test("a capability's raw TypeError inside `try` still aborts KST_INTERPRETED_FORM_UNSUPPORTED", async () => {
    const e = (await expectCode(
      `function f(cap) { try { return cap(); } catch (e) { return "caught"; } } f(cap);`,
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      {
        capabilities: {
          cap: () => {
            throw new TypeError("capability-boom");
          },
        },
      },
    )) as InterpError;
    expect(isInterpretedException(e)).toBe(false);
    expect(e.message).not.toMatch(/capability-boom/);
  });

  test("a capability's host stack overflow inside `try` refuses KST_HOST_STACK_EXHAUSTED", async () => {
    const e = (await expectCode(
      `function f(cap) { try { return cap(); } catch (e) { return "caught"; } } f(cap);`,
      "KST_HOST_STACK_EXHAUSTED",
      {
        capabilities: {
          cap: (): number => {
            const recurse = (): number => recurse() + 1;
            return recurse();
          },
        },
      },
    )) as InterpError;
    expect(isInterpretedException(e)).toBe(false);
    expect(e.message).toMatch(/host stack exhausted/);
  });

  test("a registered built-in on a capability argument keeps the uncatchable fallback", async () => {
    // A strict capability is a host Proxy whose traps run host code. `Object.keys(cap)` is a
    // built-in, but its argument is an object, so the trap's raw TypeError is not a realm error.
    const armed = { on: false };
    const cap = new Proxy(
      { a: 1 },
      {
        ownKeys(t) {
          if (armed.on) throw new TypeError("SECRET host detail");
          return Reflect.ownKeys(t);
        },
      },
    );
    const capabilities = { cap, arm: () => void (armed.on = true) };
    for (const body of [
      "arm(); Object.keys(cap);",
      "arm(); Object.values(cap);",
      "arm(); Object.assign({}, cap);",
    ]) {
      const e = (await expectUncatchable(body, { capabilities })) as InterpError;
      expect(e.message).not.toMatch(/SECRET/);
    }
    // Primitive arguments keep the built-in's own catchable realm errors.
    expect(await caughtName('JSON.parse("{");')).toBe("SyntaxError");
    expect(await caughtName("Object.keys(null);")).toBe("TypeError");
  });

  test("an engine limit a pre-charge does not cover stays the uncatchable KST_INTERPRETED_FORM_UNSUPPORTED", async () => {
    // 600 references to one 1e6-character string stay within the allocation
    // budget; their concatenation passes the engine's string-length limit, which
    // depends on the engine, not the interpreted code, so `catch` must not see it.
    const e = (await expectCode(
      `function f() {
         const s = "x".repeat(1000000);
         const parts = [];
         for (let i = 0; i < 600; i++) parts.push(s);
         try { return "".concat(...parts).length; } catch (e) { return "caught"; }
       }
       f();`,
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(e.message).toMatch(/uncoded host throw/);
  });

  test("a prototype member of a granted class instance's copy refuses at the read, inside catch", async () => {
    class Money {
      constructor(readonly cents: number) {}
      plus(n: number): Money {
        return new Money(this.cents + n);
      }
    }
    const opts = { capabilities: { make: () => new Money(5) } };
    expect(await val("const d = make(); [d.cents, d.missing];", opts)).toEqual([5, undefined]);
    for (const body of [
      "return d.plus(1);",
      "return typeof d.plus;",
      "const f = d.plus; return f;",
    ]) {
      const e = (await expectCode(
        `function g(make) { const d = make(); try { ${body} } catch (e) { return "caught"; } } g(make);`,
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        opts,
      )) as InterpError;
      expect(e.message).toMatch(
        /plus is a prototype member of a host object copied into strict code; strict crossings copy own data only/,
      );
    }
  });

  test("iterating a rebuilt copy of a host class instance aborts KST_INTERPRETED_FORM_UNSUPPORTED, never a fake TypeError", async () => {
    // The copy dropped the class prototype, where `[Symbol.iterator]` lives; native JS would
    // iterate it, so "object is not iterable" would be a wrong catchable answer.
    class Coll {
      items = [1, 2];
      *[Symbol.iterator](): Generator<number> {
        yield* this.items;
      }
    }
    const opts = { capabilities: { make: () => new Coll() } };
    for (const body of [
      "for (const x of c) {}",
      "[...c];",
      "new Set(c);",
      "Object.fromEntries(c);",
    ]) {
      await expectUncatchable(`const c = make(); ${body}`, opts);
    }
  });

  test("positive control: interpreted `throw <value>` IS caught; the binding receives the value", async () => {
    // The one thing interpreted catch DOES intercept — an interpreted throw —
    // completes normally, and the catch binding sees the thrown value.
    const out = await val(
      `function f() {
         let out = "before";
         try { throw "boom"; out = "unreached"; } catch (e) { out = "caught:" + e; }
         return out;
       }
       f();`,
    );
    expect(out).toBe("caught:boom");
  });

  test("`finally` must not mask a quarantine: return-in-finally does not swallow KST_FUEL_EXHAUSTED", async () => {
    // A `return` in `finally` overrides a pending *interpreted* completion, but a
    // quarantine abort is host-level and is not a completion it can replace, so
    // KST_FUEL_EXHAUSTED still surfaces. The interpreted-throw question was resolved as
    // JavaScript, deliberately: `return` in `finally` masks `throw`. That pin
    // is the sibling "`return` in finally masks an interpreted throw (as in JS)"
    // case below — not an open question.
    await expectCode(
      `function f() { try { while (true) { } } finally { return "done"; } } f();`,
      "KST_FUEL_EXHAUSTED",
      { budgetKind: "memo" },
    );
  });

  test("a fuel abort in the throw operand stays KST_FUEL_EXHAUSTED and is uncatchable", async () => {
    // Named function, never an IIFE: function expressions are not in NF and
    // the fixture would refuse KST_UNSUPPORTED_SOURCE_FORM instead of running.
    const e = (await expectCode(
      `function bomb() { while (true) { } }
       function f() { try { throw bomb(); } catch (e) { return "caught"; } }
       f();`,
      "KST_FUEL_EXHAUSTED",
      { budgetKind: "memo" },
    )) as InterpError;
    expect(e.code).toBe("KST_FUEL_EXHAUSTED");
    expect(e.quarantine).toBe(true);
    expect(e.message).toMatch(/fuel exhausted/);
    expect(isInterpretedException(e)).toBe(false);
  });

  test("a host abort on the catch path escapes and still runs finally", async () => {
    let noted = false;
    const e = (await expectCode(
      `function f(task, note) {
         try { throw "boom"; }
         catch (e) { task.done = true; return "unreached"; }
         finally { note(); }
       }
       f(task, note);`,
      "KST_FROZEN_VALUE_MUTATED",
      {
        inputs: { task: { done: false } },
        capabilities: {
          note: () => {
            noted = true;
          },
        },
      },
    )) as InterpError;
    expect(e.code).toBe("KST_FROZEN_VALUE_MUTATED");
    expect(isInterpretedException(e)).toBe(false);
    expect(noted).toBe(true);
  });

  test("`return` in finally masks an interpreted throw (as in JS)", async () => {
    const out = await val(
      `function f() { try { throw "boom"; } finally { return "masked"; } } f();`,
    );
    expect(out).toBe("masked");
  });

  test('catch binding is mutable — `catch (err) { err = "b"; }` works', async () => {
    const out = await val(
      `function f() { try { throw "a"; } catch (err) { err = "b"; return err; } } f();`,
    );
    expect(out).toBe("b");
  });

  test("a destructured catch binding binds per key, with defaults and rest", async () => {
    const out = await val(
      `function f() {
         try { throw { message: "boom", extra: 1 }; }
         catch ({ message, code = 7, ...rest }) { return message + ":" + code + ":" + rest.extra; }
       }
       f();`,
    );
    expect(out).toBe("boom:7:1");
  });

  test("a destructured catch binding is mutable and scoped to the catch block", async () => {
    const out = await val(
      `function f(message) {
         let seen = "none";
         try { throw { message: "a" }; }
         catch ({ message }) { message = "b"; seen = message; }
         return seen + ":" + typeof message;
       }
       f(undefined);`,
    );
    expect(out).toBe("b:undefined");
  });

  test("a catch pattern that fails to bind still runs finally", async () => {
    let noted = false;
    await expect(
      val(
        `function f(note) {
         try { throw null; }
         catch ({ message }) { return message; }
         finally { note(); }
       }
       f(note);`,
        {
          capabilities: {
            note: () => {
              noted = true;
            },
          },
        },
      ),
    ).rejects.toBeDefined();
    expect(noted).toBe(true);
  });

  test("`catch` without a binding intercepts an interpreted throw", async () => {
    const out = await val(`function f() { try { throw "boom"; } catch { return "caught"; } } f();`);
    expect(out).toBe("caught");
  });

  test("the catch binding does not leak into the enclosing function or finally", async () => {
    const out = await val(
      `function f(err) {
         let seen = "none";
         try { throw 1; } catch (err) { }
         finally { seen = typeof err; }
         return seen + ":" + typeof err;
       }
       f(undefined);`,
    );
    expect(out).toBe("undefined:undefined");
  });

  test("`finally` runs on a KST_FROZEN_VALUE_MUTATED abort without changing the outcome", async () => {
    let noted = false;
    const e = (await expectCode(
      `function f(task, note) { try { task.done = true; } finally { note(); } } f(task, note);`,
      "KST_FROZEN_VALUE_MUTATED",
      {
        inputs: { task: { done: false } },
        capabilities: {
          note: () => {
            noted = true;
          },
        },
      },
    )) as InterpError;
    expect(e.code).toBe("KST_FROZEN_VALUE_MUTATED");
    expect(e.message).toBe("KST_FROZEN_VALUE_MUTATED: mutation of read-only value (property done)");
    expect(isInterpretedException(e)).toBe(false);
    expect(noted).toBe(true);
  });

  // Every class that stays a host abort, produced inside `try { … } catch { return "caught" }`.
  // KST_ALLOCATION_EXHAUSTED needs a metered allocation hook (fuel-determinism.test.ts); KST_CALLABLE_HANDLE_INVALID only arises in
  // the relaxed profile (relaxed-crossing.test.ts).
  const guarded = (param: string, body: string, helpers = ""): string =>
    `${helpers} function f(${param}) { try { ${body} } catch { return "caught"; } } f(${param});`;
  const EXCLUDED: ReadonlyArray<readonly [string, string, string, () => RunOptions]> = [
    ["fuel", "KST_FUEL_EXHAUSTED", guarded("", "while (true) { }"), () => ({ budgetKind: "memo" })],
    [
      "depth",
      "KST_EVALUATION_DEPTH_EXCEEDED",
      guarded("", "boom(1);", "function boom(n: number): number { return boom(n + 1); }"),
      () => ({}),
    ],
    [
      "frozen write",
      "KST_FROZEN_VALUE_MUTATED",
      guarded("task", "task.done = true;"),
      () => ({ inputs: { task: { done: false } } }),
    ],
    // The blocked-key check precedes the null check: not a catchable TypeError.
    [
      "null.__proto__",
      "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
      guarded("", "const n: any = null; n.__proto__;"),
      () => ({}),
    ],
    [
      "capability HostDiagnostic",
      "KST_UNKNOWN_FIELD",
      guarded("cap", "cap();"),
      () => ({
        capabilities: {
          cap: () => {
            throw new HostDiagnostic({ code: "KST_UNKNOWN_FIELD", fault: "user" });
          },
        },
      }),
    ],
    [
      "Interpreter host abort",
      "KST_TEST_HOST_ABORT",
      guarded("cap", "cap();"),
      () => ({
        capabilities: {
          cap: () => {
            throw mintInterpreterHostAbort({ code: "KST_TEST_HOST_ABORT", fault: "system" });
          },
        },
      }),
    ],
  ];

  test.each(EXCLUDED)(
    "%s inside `try` escapes `catch` with its code",
    async (_name, code, source, options) => {
      await expectCode(source, code, options());
    },
  );

  test("`finally` runs, then a catchable TypeError propagates as KST_INTERPRETED_FORM_UNSUPPORTED", async () => {
    let noted = false;
    const e = (await expectCode(
      `function f(note) { try { const n: any = null; return n.x; } finally { note(); } } f(note);`,
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      {
        capabilities: {
          note: () => {
            noted = true;
          },
        },
      },
    )) as InterpError;
    expect(e.message).toMatch(/cannot read property x of null/);
    expect(noted).toBe(true);
  });

  test("`return` in `finally` replaces a catchable TypeError", async () => {
    expect(
      await val(
        `function f() { try { const n: any = null; return n.x; } finally { return "replaced"; } } f();`,
      ),
    ).toBe("replaced");
  });
});

// ── Group C — the interpreted-exception channel (the brand Try will read) ─
/**
 * native() is private. Two public paths already reach it: a capability throw
 * (`run(nf, { capabilities: { cap } })`) and a host-function callback to a
 * higher-order array method (`[1,2,3].filter(hostCb)` → invokeValue → native).
 * Both are load-bearing. Group B is on.
 */
describe("C — the interpreted-exception channel (the brand Try will read)", () => {
  test("isInterpretedException is TRUE only for the wrapper", () => {
    expect(isInterpretedException(new InterpretedException("boom"))).toBe(true);
    expect(isInterpretedException(new InterpError("KST_FUEL_EXHAUSTED", "fuel"))).toBe(false);
    expect(
      isInterpretedException(
        new HostDiagnostic({ code: "KST_STORAGE_QUOTA_EXCEEDED", fault: "user" }),
      ),
    ).toBe(false);
    expect(isInterpretedException(new Error("plain"))).toBe(false);
    expect(isInterpretedException("boom")).toBe(false);
    expect(isInterpretedException(null)).toBe(false);
  });

  test("a forged look-alike does NOT pass — the brand is identity, not a shape", () => {
    // Authored values are frozen host data the author controls, and
    // `isDiagnosticShaped` is already structural (errors.ts). A structural
    // brand would be forgeable. The remaining threat is the HOST side:
    // a capability that throws a Proxy / prototype twin must not pass.
    const forged = { name: "InterpretedException", value: "boom", message: "x" };
    expect(isInterpretedException(forged)).toBe(false);
  });

  test("a Proxy or prototype twin cannot forge the brand", () => {
    const real = new InterpretedException("boom");
    expect(isInterpretedException(new Proxy({}, { get: () => true }))).toBe(false);
    expect(
      isInterpretedException(
        new Proxy(
          {},
          {
            get: () => {
              throw new Error("trap-boom");
            },
          },
        ),
      ),
    ).toBe(false);
    expect(isInterpretedException(Object.create(real))).toBe(false);
    expect(Object.getOwnPropertySymbols(real)).toEqual([]);
    const Leaked = real.constructor as new (msg?: string) => Error;
    expect(isInterpretedException(new Leaked("host-abort"))).toBe(false);
  });

  test("the authored value survives verbatim, including a diagnostic-shaped object", () => {
    const hostile = { code: "KST_FUEL_EXHAUSTED", fault: "system" as const };
    const ex = new InterpretedException(hostile);
    expect(ex.value).toBe(hostile);
    // …and the WRAPPER must not itself look like a host diagnostic:
    expect(isDiagnosticShaped(ex)).toBe(false);
  });

  test("the wrapper is frozen — assigning code/fault does not change classification", () => {
    const ex = new InterpretedException({ code: "KST_FUEL_EXHAUSTED", fault: "system" });
    expect(Object.isFrozen(ex)).toBe(true);
    expect(isDiagnosticShaped(ex)).toBe(false);
    expect(isInterpretedException(ex)).toBe(true);
    try {
      (ex as { code?: string }).code = "KST_FUEL_EXHAUSTED";
      (ex as { fault?: string }).fault = "system";
    } catch {
      // strict-mode assignment to a frozen object throws
    }
    expect((ex as { code?: unknown }).code).toBeUndefined();
    expect(isDiagnosticShaped(ex)).toBe(false);
    expect(isInterpretedException(ex)).toBe(true);
  });

  test("instance.constructor is not the class — a leaked instance cannot mint a branded twin", () => {
    const ex = new InterpretedException("boom");
    expect(ex.constructor).toBe(Error);
    expect(ex.constructor).not.toBe(InterpretedException);
    const Leaked = ex.constructor as new (msg?: string) => Error;
    const minted = new Leaked("host-abort");
    expect(isInterpretedException(minted)).toBe(false);
    const desc = Object.getOwnPropertyDescriptor(InterpretedException.prototype, "constructor");
    expect(desc?.writable).toBe(false);
    expect(desc?.configurable).toBe(false);
    expect(Object.isFrozen(InterpretedException.prototype)).toBe(true);
  });

  test("isInterpError / isHostDiagnostic are identity, not instanceof", () => {
    const ie = new InterpError("KST_INTERPRETER_EVALUATION_INVALID", "ours");
    const hd = new HostDiagnostic({ code: "KST_UNKNOWN_FIELD", fault: "user" });
    expect(isInterpError(ie)).toBe(true);
    expect(isHostDiagnostic(hd)).toBe(true);
    expect(isInterpError(hd)).toBe(false);
    expect(isHostDiagnostic(ie)).toBe(false);
    const forgeIE = new Proxy({}, { getPrototypeOf: () => InterpError.prototype });
    const forgeHD = new Proxy({}, { getPrototypeOf: () => HostDiagnostic.prototype });
    expect(forgeIE instanceof InterpError).toBe(true);
    expect(forgeHD instanceof HostDiagnostic).toBe(true);
    expect(isInterpError(forgeIE)).toBe(false);
    expect(isHostDiagnostic(forgeHD)).toBe(false);
  });

  test("an uncaught built-in realm error still reports KST_INTERPRETED_FORM_UNSUPPORTED at its call", async () => {
    const e = (await expectCode(
      '"x".repeat(-1);',
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(e.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(e.message).toMatch(/RangeError: Invalid count value/);
    expect(e.nodeKind).toBe("Call");
  });

  test("a relaxed module's uncaught runtime error reaching a strict caller reports its relaxed origin", async () => {
    // Strict code calls an imported function that runs a relaxed module; the
    // relaxed `[...5]` leaves as a realm TypeError carrying its KST_INTERPRETED_FORM_UNSUPPORTED origin.
    const relaxed = await relaxedHarness(`export function leak() { return [...(5 as any)]; }`, {});
    const strict = await relaxedHarness(
      `
        import { leak } from "app-state";
        export function uncaught() { return leak(); }
        export function named() { try { return leak(); } catch (e) { return [e.name, e.message]; } }
      `,
      { leak: () => relaxed.invoke("leak") },
      { relaxed: false },
    );

    expect(strict.invoke("named")).toEqual(["TypeError", "5 is not iterable"]);
    const e = caught(() => strict.invoke("uncaught"));
    expect(isInterpError(e)).toBe(true);
    expect((e as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    const spread = relaxed.view.project.files
      .map((file) => firstNodeOfKind(file.module, "Spread"))
      .find((node) => node !== undefined);
    expect(spread).toBeDefined();
    expect((e as InterpError).nodeId).toBe(spread!.id);
  });

  // ── both public native() paths ───────────────────────────────────────────

  async function catchCapability(cap: () => unknown): Promise<unknown> {
    try {
      const root = await nf("cap();");
      new Interpreter().run(root, { budgetKind: "handler", capabilities: { cap } });
      return undefined;
    } catch (e) {
      return e;
    }
  }

  async function catchHostFilter(hostCb: () => unknown): Promise<unknown> {
    try {
      await run("[1, 2, 3].filter(hostCb);", { capabilities: { hostCb } });
      return undefined;
    } catch (e) {
      return e;
    }
  }

  function assertCodedHostAbort(caught: unknown): void {
    expect(caught).toBeInstanceOf(InterpError);
    expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(isInterpretedException(caught)).toBe(false);
    expect(caught instanceof RangeError).toBe(false);
    expect((caught as Error).message).not.toBe("trap-boom");
  }

  test("capability: a real InterpretedException is not recoded to KST_INTERPRETED_FORM_UNSUPPORTED; the boundary codes it KST_UNCAUGHT_THROW", async () => {
    const boom = new InterpretedException("boom");
    const caught = await catchCapability(() => {
      throw boom;
    });
    expect(isUncaughtThrow(caught)).toBe(true);
    expect(isInterpretedException(caught)).toBe(false);
    expect((caught as UncaughtThrow).code).toBe("KST_UNCAUGHT_THROW");
    expect((caught as UncaughtThrow).thrown).toBe("boom");
    expect((caught as UncaughtThrow).code).not.toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
  });

  test("capability: a get-all-true Proxy is recoded to KST_INTERPRETED_FORM_UNSUPPORTED, not passed through", async () => {
    const forge = new Proxy({}, { get: () => true });
    assertCodedHostAbort(
      await catchCapability(() => {
        throw forge;
      }),
    );
  });

  test("capability: a throwing-get Proxy comes out coded, never raw", async () => {
    const trap = new Proxy(
      {},
      {
        get() {
          throw new Error("trap-boom");
        },
      },
    );
    const caught = await catchCapability(() => {
      throw trap;
    });
    assertCodedHostAbort(caught);
    expect((caught as Error).name).toBe("InterpError");
  });

  test("host filter callback: a real InterpretedException is not recoded to KST_INTERPRETED_FORM_UNSUPPORTED; the boundary codes it KST_UNCAUGHT_THROW", async () => {
    const boom = new InterpretedException("boom");
    const caught = await catchHostFilter(() => {
      throw boom;
    });
    expect(isUncaughtThrow(caught)).toBe(true);
    expect(isInterpretedException(caught)).toBe(false);
    expect((caught as UncaughtThrow).code).toBe("KST_UNCAUGHT_THROW");
    expect((caught as UncaughtThrow).thrown).toBe("boom");
  });

  test("host filter callback: a get-all-true Proxy is recoded to KST_INTERPRETED_FORM_UNSUPPORTED, not passed through", async () => {
    const forge = new Proxy({}, { get: () => true });
    assertCodedHostAbort(
      await catchHostFilter(() => {
        throw forge;
      }),
    );
  });

  test("host filter callback: a throwing-get Proxy comes out coded, never raw", async () => {
    const trap = new Proxy(
      {},
      {
        get() {
          throw new Error("trap-boom");
        },
      },
    );
    const caught = await catchHostFilter(() => {
      throw trap;
    });
    assertCodedHostAbort(caught);
    expect((caught as Error).name).toBe("InterpError");
  });

  // ── instanceof is not trap-free; pin the defeats ────────────────

  const HOST_ABORT_MSG = "KST_INTERPRETED_FORM_UNSUPPORTED: uncoded host throw";

  function protoThrowing(): object {
    return new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error("proto-boom");
        },
      },
    );
  }

  function revokedProxy(): object {
    const r = Proxy.revocable({}, {});
    r.revoke();
    return r.proxy;
  }

  function getThrowsProtoThrowing(): object {
    return new Proxy(
      {},
      {
        get() {
          throw new Proxy(
            {},
            {
              getPrototypeOf() {
                throw new Error("inner-proto-boom");
              },
            },
          );
        },
      },
    );
  }

  function forgeHostDiagnostic(): object {
    return new Proxy({}, { getPrototypeOf: () => HostDiagnostic.prototype });
  }

  function forgeInterpError(): object {
    return new Proxy({}, { getPrototypeOf: () => InterpError.prototype });
  }

  function assertMintedHostAbort(caught: unknown, thrown: unknown): void {
    // Never hand the hostile value to a matcher — `toBe` / pretty-print
    // will [[Get]] / [[Has]] / [[GetPrototypeOf]] and throw a second value.
    if (caught === thrown) {
      throw new Error("native() rethrew the hostile value by identity");
    }
    expect(isInterpError(caught)).toBe(true);
    expect(isHostDiagnostic(caught)).toBe(false);
    expect(isInterpretedException(caught)).toBe(false);
    expect(caught).toBeInstanceOf(InterpError);
    expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((caught as InterpError).message).toBe(HOST_ABORT_MSG);
    expect((caught as Error).name).toBe("InterpError");
    expect((caught as Error).message).not.toBe("proto-boom");
    expect((caught as Error).message).not.toBe("inner-proto-boom");
    expect((caught as Error).message).not.toContain("trap-boom");
  }

  const nativePaths = [
    ["capability", catchCapability],
    ["host filter callback", catchHostFilter],
  ] as const;

  for (const [label, catcher] of nativePaths) {
    test(`${label}: getPrototypeOf-throwing Proxy comes out coded, never raw`, async () => {
      const trap = protoThrowing();
      const caught = await catcher(() => {
        throw trap;
      });
      assertMintedHostAbort(caught, trap);
    });

    test(`${label}: a revoked Proxy comes out coded, never raw`, async () => {
      const trap = revokedProxy();
      const caught = await catcher(() => {
        throw trap;
      });
      assertMintedHostAbort(caught, trap);
    });

    test(`${label}: get-throws-proto-throwing-Proxy comes out coded, never raw`, async () => {
      const trap = getThrowsProtoThrowing();
      const caught = await catcher(() => {
        throw trap;
      });
      assertMintedHostAbort(caught, trap);
    });

    test(`${label}: instanceof-HostDiagnostic forge is reminted, not rethrown`, async () => {
      const forge = forgeHostDiagnostic();
      expect(forge instanceof HostDiagnostic).toBe(true);
      expect(isHostDiagnostic(forge)).toBe(false);
      const caught = await catcher(() => {
        throw forge;
      });
      assertMintedHostAbort(caught, forge);
    });

    test(`${label}: instanceof-InterpError forge is reminted, not rethrown`, async () => {
      const forge = forgeInterpError();
      expect(forge instanceof InterpError).toBe(true);
      expect(isInterpError(forge)).toBe(false);
      const caught = await catcher(() => {
        throw forge;
      });
      assertMintedHostAbort(caught, forge);
    });
  }

  test("capability: a real InterpError passes through unchanged", async () => {
    const boom = new InterpError("KST_INTERPRETER_EVALUATION_INVALID", "ours");
    const caught = await catchCapability(() => {
      throw boom;
    });
    expect(caught).toBe(boom);
    expect(isInterpError(caught)).toBe(true);
    expect((caught as InterpError).code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    expect((caught as InterpError).message).toBe("KST_INTERPRETER_EVALUATION_INVALID: ours");
  });

  test("host filter callback: a real InterpError passes through unchanged", async () => {
    const boom = new InterpError("KST_INTERPRETER_EVALUATION_INVALID", "ours");
    const caught = await catchHostFilter(() => {
      throw boom;
    });
    expect(caught).toBe(boom);
    expect(isInterpError(caught)).toBe(true);
    expect((caught as InterpError).code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
  });

  test("capability: a real HostReject remints code/fault/repair, not host identity", async () => {
    const repair = { id: "sync-declaration", params: { add: ["title"], remove: [] as string[] } };
    const host = Object.assign(new Error("title must be a string"), {
      code: "KST_UNKNOWN_FIELD",
      fault: "user" as const,
      repair,
      extra: "must-not-cross",
      name: "HostReject",
    });
    const caught = await catchCapability(() => {
      throw host;
    });
    expect(caught).not.toBe(host);
    expect(isHostDiagnostic(caught)).toBe(true);
    expect(isInterpError(caught)).toBe(false);
    const hd = caught as HostDiagnostic;
    expect(hd.code).toBe("KST_UNKNOWN_FIELD");
    expect(hd.fault).toBe("user");
    expect(hd.repair).toEqual(repair);
    expect(hd.repair).not.toBe(repair);
    expect(hd.message).toBe("KST_UNKNOWN_FIELD: host diagnostic passed through the interp seam");
    expect(hd.name).toBe("HostDiagnostic");
    expect((caught as { extra?: unknown }).extra).toBeUndefined();
    expect(Object.getPrototypeOf(caught)).toBe(HostDiagnostic.prototype);
    expect(Object.getPrototypeOf(caught)).not.toBe(Object.getPrototypeOf(host));
  });

  test("an uncaught interpreted throw surfaces as KST_UNCAUGHT_THROW, not as KST_INTERPRETED_FORM_UNSUPPORTED or a raw InterpretedException", async () => {
    let caught: unknown;
    try {
      await run('function f() { throw "boom"; } f();');
    } catch (e) {
      caught = e;
    }
    expect(isUncaughtThrow(caught)).toBe(true);
    expect(isInterpretedException(caught)).toBe(false);
    const u = caught as UncaughtThrow;
    expect(u.code).toBe("KST_UNCAUGHT_THROW");
    expect(u.fault).toBe("user");
    expect(u.thrown).toBe("boom");
    expect(u.repair.id).toBe("inspect-thrown-value");
    expect(u.code).not.toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(u.code).not.toBe("KST_UNCODED_INTERNAL_ERROR");
  });

  test("a throw of a diagnostic-shaped object is NOT mistaken for a host diagnostic", async () => {
    let caught: unknown;
    try {
      await run('function f() { throw { code: "KST_FUEL_EXHAUSTED", fault: "system" }; } f();');
    } catch (e) {
      caught = e;
    }
    expect(isUncaughtThrow(caught)).toBe(true);
    expect(isInterpretedException(caught)).toBe(false);
    expect(isInterpError(caught)).toBe(false);
    expect(isHostDiagnostic(caught)).toBe(false);
    const u = caught as UncaughtThrow;
    expect(u.code).toBe("KST_UNCAUGHT_THROW");
    expect(u.fault).toBe("user");
    expect(u.code).not.toBe("KST_FUEL_EXHAUSTED");
    expect(u.fault).not.toBe("system");
    // PIN: the raw object does not cross — display-string projection only.
    expect(u.thrown).toBe("[object Object]");
  });

  test("a throw crossing a native higher-order frame stays a user-fault KST_UNCAUGHT_THROW", async () => {
    let caught: unknown;
    try {
      await run('[1, 2, 3].filter((x: number) => { throw "boom"; });');
    } catch (e) {
      caught = e;
    }
    expect(isUncaughtThrow(caught)).toBe(true);
    expect((caught as UncaughtThrow).code).toBe("KST_UNCAUGHT_THROW");
    expect((caught as UncaughtThrow).fault).toBe("user");
    expect((caught as UncaughtThrow).thrown).toBe("boom");
  });

  test("a throw of new Error carries the authored message, not [object Object]", async () => {
    let caught: unknown;
    try {
      await run('function f() { throw new Error("validation failed"); } f();');
    } catch (e) {
      caught = e;
    }
    expect(isUncaughtThrow(caught)).toBe(true);
    const u = caught as UncaughtThrow;
    expect(u.code).toBe("KST_UNCAUGHT_THROW");
    expect(u.thrown).toBe("Error: validation failed");
    expect(u.thrown).not.toBe("[object Object]");
  });

  test("an authored Error instance is frozen — assigning name is KST_FROZEN_VALUE_MUTATED, not a code-shaped projection", async () => {
    const e = (await expectCode(
      `function f() { const err = new Error("x"); err.name = "KST_FUEL_EXHAUSTED"; throw err; } f();`,
      "KST_FROZEN_VALUE_MUTATED",
    )) as InterpError;
    expect(e.code).toBe("KST_FROZEN_VALUE_MUTATED");
    expect(isUncaughtThrow(e)).toBe(false);
  });

  test("a fuel abort inside the throw operand stays KST_FUEL_EXHAUSTED, not an interpreted exception", async () => {
    const e = (await expectCode(
      `function bomb() { while (true) { } }
       function f() { throw bomb(); }
       f();`,
      "KST_FUEL_EXHAUSTED",
      { budgetKind: "memo" },
    )) as InterpError;
    expect(e.code).toBe("KST_FUEL_EXHAUSTED");
    expect(e.quarantine).toBe(true);
    expect(isUncaughtThrow(e)).toBe(false);
    expect(isInterpretedException(e)).toBe(false);
  });
});

// ── Group C — the interpreted-exception channel (the brand Try will read) ─
/**
 * native() is private. Two public paths already reach it: a capability throw
 * (`run(nf, { capabilities: { cap } })`) and a host-function callback to a
 * higher-order array method (`[1,2,3].filter(hostCb)` → invokeValue → native).
 * Both are load-bearing. Group B stays skipped.
 */
describe("C — the interpreted-exception channel (the brand Try will read)", () => {
  test("isInterpretedException is TRUE only for the wrapper", () => {
    expect(isInterpretedException(new InterpretedException("boom"))).toBe(true);
    expect(isInterpretedException(new InterpError("KST_FUEL_EXHAUSTED", "fuel"))).toBe(false);
    expect(
      isInterpretedException(
        new HostDiagnostic({ code: "KST_STORAGE_QUOTA_EXCEEDED", fault: "user" }),
      ),
    ).toBe(false);
    expect(isInterpretedException(new Error("plain"))).toBe(false);
    expect(isInterpretedException("boom")).toBe(false);
    expect(isInterpretedException(null)).toBe(false);
  });

  test("a forged look-alike does NOT pass — the brand is identity, not a shape", () => {
    // Authored values are frozen host data the author controls, and
    // `isDiagnosticShaped` is already structural (errors.ts). A structural
    // brand would be forgeable. The remaining threat is the HOST side:
    // a capability that throws a Proxy / prototype twin must not pass.
    const forged = { name: "InterpretedException", value: "boom", message: "x" };
    expect(isInterpretedException(forged)).toBe(false);
  });

  test("a Proxy or prototype twin cannot forge the brand", () => {
    const real = new InterpretedException("boom");
    expect(isInterpretedException(new Proxy({}, { get: () => true }))).toBe(false);
    expect(
      isInterpretedException(
        new Proxy(
          {},
          {
            get: () => {
              throw new Error("trap-boom");
            },
          },
        ),
      ),
    ).toBe(false);
    expect(isInterpretedException(Object.create(real))).toBe(false);
    expect(Object.getOwnPropertySymbols(real)).toEqual([]);
    const Leaked = real.constructor as new (msg?: string) => Error;
    expect(isInterpretedException(new Leaked("host-abort"))).toBe(false);
  });

  test("the authored value survives verbatim, including a diagnostic-shaped object", () => {
    const hostile = { code: "KST_FUEL_EXHAUSTED", fault: "system" as const };
    const ex = new InterpretedException(hostile);
    expect(ex.value).toBe(hostile);
    // …and the WRAPPER must not itself look like a host diagnostic:
    expect(isDiagnosticShaped(ex)).toBe(false);
  });

  test("the wrapper is frozen — assigning code/fault does not change classification", () => {
    const ex = new InterpretedException({ code: "KST_FUEL_EXHAUSTED", fault: "system" });
    expect(Object.isFrozen(ex)).toBe(true);
    expect(isDiagnosticShaped(ex)).toBe(false);
    expect(isInterpretedException(ex)).toBe(true);
    try {
      (ex as { code?: string }).code = "KST_FUEL_EXHAUSTED";
      (ex as { fault?: string }).fault = "system";
    } catch {
      // strict-mode assignment to a frozen object throws
    }
    expect((ex as { code?: unknown }).code).toBeUndefined();
    expect(isDiagnosticShaped(ex)).toBe(false);
    expect(isInterpretedException(ex)).toBe(true);
  });

  test("instance.constructor is not the class — a leaked instance cannot mint a branded twin", () => {
    const ex = new InterpretedException("boom");
    expect(ex.constructor).toBe(Error);
    expect(ex.constructor).not.toBe(InterpretedException);
    const Leaked = ex.constructor as new (msg?: string) => Error;
    const minted = new Leaked("host-abort");
    expect(isInterpretedException(minted)).toBe(false);
    const desc = Object.getOwnPropertyDescriptor(InterpretedException.prototype, "constructor");
    expect(desc?.writable).toBe(false);
    expect(desc?.configurable).toBe(false);
    expect(Object.isFrozen(InterpretedException.prototype)).toBe(true);
  });

  test("isInterpError / isHostDiagnostic are identity, not instanceof", () => {
    const ie = new InterpError("KST_INTERPRETER_EVALUATION_INVALID", "ours");
    const hd = new HostDiagnostic({ code: "KST_UNKNOWN_FIELD", fault: "user" });
    expect(isInterpError(ie)).toBe(true);
    expect(isHostDiagnostic(hd)).toBe(true);
    expect(isInterpError(hd)).toBe(false);
    expect(isHostDiagnostic(ie)).toBe(false);
    const forgeIE = new Proxy({}, { getPrototypeOf: () => InterpError.prototype });
    const forgeHD = new Proxy({}, { getPrototypeOf: () => HostDiagnostic.prototype });
    expect(forgeIE instanceof InterpError).toBe(true);
    expect(forgeHD instanceof HostDiagnostic).toBe(true);
    expect(isInterpError(forgeIE)).toBe(false);
    expect(isHostDiagnostic(forgeHD)).toBe(false);
  });

  test("an uncaught built-in realm error still reports KST_INTERPRETED_FORM_UNSUPPORTED", async () => {
    const e = (await expectCode(
      '"x".repeat(-1);',
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(e.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
  });

  // ── both public native() paths ───────────────────────────────────────────

  async function catchCapability(cap: () => unknown): Promise<unknown> {
    try {
      const root = await nf("cap();");
      new Interpreter().run(root, { budgetKind: "handler", capabilities: { cap } });
      return undefined;
    } catch (e) {
      return e;
    }
  }

  async function catchHostFilter(hostCb: () => unknown): Promise<unknown> {
    try {
      await run("[1, 2, 3].filter(hostCb);", { capabilities: { hostCb } });
      return undefined;
    } catch (e) {
      return e;
    }
  }

  function assertCodedHostAbort(caught: unknown): void {
    expect(caught).toBeInstanceOf(InterpError);
    expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(isInterpretedException(caught)).toBe(false);
    expect(caught instanceof RangeError).toBe(false);
    expect((caught as Error).message).not.toBe("trap-boom");
  }

  test("capability: a real InterpretedException travels the interpreted-exception channel, never the host-abort one", async () => {
    // `native()` must not remint a real InterpretedException as KST_INTERPRETED_FORM_UNSUPPORTED — that is
    // the firewall property. `run()` terminates an uncaught
    // interpreted throw as KST_UNCAUGHT_THROW/UncaughtThrow carrying the projected value, so
    // identity does not survive the OUTER boundary. The discriminating fact is
    // which channel it took: the Proxy cases below come out InterpError/KST_INTERPRETED_FORM_UNSUPPORTED.
    const caught = await catchCapability(() => {
      throw new InterpretedException("boom");
    });
    expect(isUncaughtThrow(caught)).toBe(true);
    expect((caught as UncaughtThrow).code).toBe("KST_UNCAUGHT_THROW");
    expect((caught as UncaughtThrow).thrown).toBe("boom");
    expect(caught).not.toBeInstanceOf(InterpError);
  });

  test("capability: a get-all-true Proxy is recoded to KST_INTERPRETED_FORM_UNSUPPORTED, not passed through", async () => {
    const forge = new Proxy({}, { get: () => true });
    assertCodedHostAbort(
      await catchCapability(() => {
        throw forge;
      }),
    );
  });

  test("capability: a throwing-get Proxy comes out coded, never raw", async () => {
    const trap = new Proxy(
      {},
      {
        get() {
          throw new Error("trap-boom");
        },
      },
    );
    const caught = await catchCapability(() => {
      throw trap;
    });
    assertCodedHostAbort(caught);
    expect((caught as Error).name).toBe("InterpError");
  });

  test("host filter callback: a real InterpretedException travels the interpreted-exception channel, never the host-abort one", async () => {
    // `native()` must not remint a real InterpretedException as KST_INTERPRETED_FORM_UNSUPPORTED — that is
    // the firewall property. `run()` terminates an uncaught
    // interpreted throw as KST_UNCAUGHT_THROW/UncaughtThrow carrying the projected value, so
    // identity does not survive the OUTER boundary. The discriminating fact is
    // which channel it took: the Proxy cases below come out InterpError/KST_INTERPRETED_FORM_UNSUPPORTED.
    const caught = await catchHostFilter(() => {
      throw new InterpretedException("boom");
    });
    expect(isUncaughtThrow(caught)).toBe(true);
    expect((caught as UncaughtThrow).code).toBe("KST_UNCAUGHT_THROW");
    expect((caught as UncaughtThrow).thrown).toBe("boom");
    expect(caught).not.toBeInstanceOf(InterpError);
  });

  test("host filter callback: a get-all-true Proxy is recoded to KST_INTERPRETED_FORM_UNSUPPORTED, not passed through", async () => {
    const forge = new Proxy({}, { get: () => true });
    assertCodedHostAbort(
      await catchHostFilter(() => {
        throw forge;
      }),
    );
  });

  test("host filter callback: a throwing-get Proxy comes out coded, never raw", async () => {
    const trap = new Proxy(
      {},
      {
        get() {
          throw new Error("trap-boom");
        },
      },
    );
    const caught = await catchHostFilter(() => {
      throw trap;
    });
    assertCodedHostAbort(caught);
    expect((caught as Error).name).toBe("InterpError");
  });

  // ── instanceof is not trap-free; pin the defeats ────────────────

  const HOST_ABORT_MSG = "KST_INTERPRETED_FORM_UNSUPPORTED: uncoded host throw";

  function protoThrowing(): object {
    return new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error("proto-boom");
        },
      },
    );
  }

  function revokedProxy(): object {
    const r = Proxy.revocable({}, {});
    r.revoke();
    return r.proxy;
  }

  function getThrowsProtoThrowing(): object {
    return new Proxy(
      {},
      {
        get() {
          throw new Proxy(
            {},
            {
              getPrototypeOf() {
                throw new Error("inner-proto-boom");
              },
            },
          );
        },
      },
    );
  }

  function forgeHostDiagnostic(): object {
    return new Proxy({}, { getPrototypeOf: () => HostDiagnostic.prototype });
  }

  function forgeInterpError(): object {
    return new Proxy({}, { getPrototypeOf: () => InterpError.prototype });
  }

  function assertCodedNotHostile(caught: unknown, hostile: unknown): asserts caught is InterpError {
    if (caught === hostile) {
      throw new Error("host-value walk rethrew the hostile value by identity");
    }
    expect(isInterpError(caught)).toBe(true);
    expect(isHostDiagnostic(caught)).toBe(false);
    expect(isInterpretedException(caught)).toBe(false);
    expect(caught).toBeInstanceOf(InterpError);
    expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((caught as Error).name).toBe("InterpError");
    expect((caught as Error).message).not.toBe("proto-boom");
    expect((caught as Error).message).not.toBe("inner-proto-boom");
    expect((caught as Error).message).not.toBe("gopd-boom");
    expect((caught as Error).message).not.toContain("trap-boom");
  }

  function assertMintedHostAbort(caught: unknown, thrown: unknown): void {
    // Never hand the hostile value to a matcher — `toBe` / pretty-print
    // will [[Get]] / [[Has]] / [[GetPrototypeOf]] and throw a second value.
    if (caught === thrown) {
      throw new Error("native() rethrew the hostile value by identity");
    }
    expect(isInterpError(caught)).toBe(true);
    expect(isHostDiagnostic(caught)).toBe(false);
    expect(isInterpretedException(caught)).toBe(false);
    expect(caught).toBeInstanceOf(InterpError);
    expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((caught as InterpError).message).toBe(HOST_ABORT_MSG);
    expect((caught as Error).name).toBe("InterpError");
    expect((caught as Error).message).not.toBe("proto-boom");
    expect((caught as Error).message).not.toBe("inner-proto-boom");
    expect((caught as Error).message).not.toContain("trap-boom");
  }

  const nativePaths = [
    ["capability", catchCapability],
    ["host filter callback", catchHostFilter],
  ] as const;

  for (const [label, catcher] of nativePaths) {
    test(`${label}: getPrototypeOf-throwing Proxy comes out coded, never raw`, async () => {
      const trap = protoThrowing();
      const caught = await catcher(() => {
        throw trap;
      });
      assertMintedHostAbort(caught, trap);
    });

    test(`${label}: a revoked Proxy comes out coded, never raw`, async () => {
      const trap = revokedProxy();
      const caught = await catcher(() => {
        throw trap;
      });
      assertMintedHostAbort(caught, trap);
    });

    test(`${label}: get-throws-proto-throwing-Proxy comes out coded, never raw`, async () => {
      const trap = getThrowsProtoThrowing();
      const caught = await catcher(() => {
        throw trap;
      });
      assertMintedHostAbort(caught, trap);
    });

    test(`${label}: instanceof-HostDiagnostic forge is reminted, not rethrown`, async () => {
      const forge = forgeHostDiagnostic();
      expect(forge instanceof HostDiagnostic).toBe(true);
      expect(isHostDiagnostic(forge)).toBe(false);
      const caught = await catcher(() => {
        throw forge;
      });
      assertMintedHostAbort(caught, forge);
    });

    test(`${label}: instanceof-InterpError forge is reminted, not rethrown`, async () => {
      const forge = forgeInterpError();
      expect(forge instanceof InterpError).toBe(true);
      expect(isInterpError(forge)).toBe(false);
      const caught = await catcher(() => {
        throw forge;
      });
      assertMintedHostAbort(caught, forge);
    });
  }

  test("capability: a real InterpError passes through unchanged", async () => {
    const boom = new InterpError("KST_INTERPRETER_EVALUATION_INVALID", "ours");
    const caught = await catchCapability(() => {
      throw boom;
    });
    expect(caught).toBe(boom);
    expect(isInterpError(caught)).toBe(true);
    expect((caught as InterpError).code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    expect((caught as InterpError).message).toBe("KST_INTERPRETER_EVALUATION_INVALID: ours");
  });

  test("host filter callback: a real InterpError passes through unchanged", async () => {
    const boom = new InterpError("KST_INTERPRETER_EVALUATION_INVALID", "ours");
    const caught = await catchHostFilter(() => {
      throw boom;
    });
    expect(caught).toBe(boom);
    expect(isInterpError(caught)).toBe(true);
    expect((caught as InterpError).code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
  });

  test("capability: a real HostReject remints code/fault/repair, not host identity", async () => {
    const repair = { id: "sync-declaration", params: { add: ["title"], remove: [] as string[] } };
    const host = Object.assign(new Error("title must be a string"), {
      code: "KST_UNKNOWN_FIELD",
      fault: "user" as const,
      repair,
      extra: "must-not-cross",
      name: "HostReject",
    });
    const caught = await catchCapability(() => {
      throw host;
    });
    expect(caught).not.toBe(host);
    expect(isHostDiagnostic(caught)).toBe(true);
    expect(isInterpError(caught)).toBe(false);
    const hd = caught as HostDiagnostic;
    expect(hd.code).toBe("KST_UNKNOWN_FIELD");
    expect(hd.fault).toBe("user");
    expect(hd.repair).toEqual(repair);
    expect(hd.repair).not.toBe(repair);
    expect(hd.message).toBe("KST_UNKNOWN_FIELD: host diagnostic passed through the interp seam");
    expect(hd.name).toBe("HostDiagnostic");
    expect((caught as { extra?: unknown }).extra).toBeUndefined();
    expect(Object.getPrototypeOf(caught)).toBe(HostDiagnostic.prototype);
    expect(Object.getPrototypeOf(caught)).not.toBe(Object.getPrototypeOf(host));
  });

  test("host filter callback: a real HostReject remints code/fault/repair, not host identity", async () => {
    const repair = { id: "sync-declaration", params: { add: ["title"], remove: [] as string[] } };
    const host = Object.assign(new Error("title must be a string"), {
      code: "KST_UNKNOWN_FIELD",
      fault: "user" as const,
      repair,
      extra: "must-not-cross",
      name: "HostReject",
    });
    const caught = await catchHostFilter(() => {
      throw host;
    });
    expect(caught).not.toBe(host);
    expect(isHostDiagnostic(caught)).toBe(true);
    expect(isInterpError(caught)).toBe(false);
    const hd = caught as HostDiagnostic;
    expect(hd.code).toBe("KST_UNKNOWN_FIELD");
    expect(hd.fault).toBe("user");
    expect(hd.repair).toEqual(repair);
    expect(hd.repair).not.toBe(repair);
    expect(hd.message).toBe("KST_UNKNOWN_FIELD: host diagnostic passed through the interp seam");
    expect(hd.name).toBe("HostDiagnostic");
    expect((caught as { extra?: unknown }).extra).toBeUndefined();
    expect(Object.getPrototypeOf(caught)).toBe(HostDiagnostic.prototype);
    expect(Object.getPrototypeOf(caught)).not.toBe(Object.getPrototypeOf(host));
  });

  // ── lift TOCTOU + second-seam instanceof Closure/MethodRef ──────

  function toctouCode(second: string): object {
    let n = 0;
    return new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "code") {
            n += 1;
            return n === 1 ? "KST_UNKNOWN_FIELD" : second;
          }
          if (prop === "fault") return "user";
          return undefined;
        },
      },
    );
  }

  function alwaysCode(code: string): object {
    return new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "code") return code;
          if (prop === "fault") return "user";
          return undefined;
        },
      },
    );
  }

  function gopdThrowing(): object {
    return new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error("gopd-boom");
        },
      },
    );
  }

  function forgeClosure(): object {
    return new Proxy(function forged() {}, { getPrototypeOf: () => Closure.prototype });
  }

  test("isClosure / isMethodRef are identity, not instanceof", () => {
    const dummyBody = {
      id: "b3:" + "0".repeat(CANONICAL_DIGEST_HEX_LENGTH),
      kind: "Block",
      atoms: [],
      children: [],
    } as never;
    const dummyEnv = {
      child() {
        return this;
      },
    } as never;
    const realC = new Closure([], dummyBody, dummyEnv, undefined);
    const realM = new MethodRef([], "push");
    expect(isClosure(realC)).toBe(true);
    expect(isMethodRef(realM)).toBe(true);
    expect(isClosure(realM)).toBe(false);
    expect(isMethodRef(realC)).toBe(false);
    const forgeC = new Proxy({}, { getPrototypeOf: () => Closure.prototype });
    const forgeM = new Proxy({}, { getPrototypeOf: () => MethodRef.prototype });
    expect(forgeC instanceof Closure).toBe(true);
    expect(forgeM instanceof MethodRef).toBe(true);
    expect(isClosure(forgeC)).toBe(false);
    expect(isMethodRef(forgeM)).toBe(false);
  });

  for (const [label, catcher] of nativePaths) {
    for (const forged of ["HACKED", "", "KST_FUEL_EXHAUSTED"] as const) {
      test(`${label}: TOCTOU code lift ${JSON.stringify(forged)} remints KST_INTERPRETED_FORM_UNSUPPORTED, not the forged string`, async () => {
        const trap = toctouCode(forged);
        expect(isDiagnosticShaped(trap)).toBe(true);
        const caught = await catcher(() => {
          throw trap;
        });
        if (caught === trap) {
          throw new Error("native() rethrew the TOCTOU proxy by identity");
        }
        expect(isInterpError(caught)).toBe(true);
        expect(isHostDiagnostic(caught)).toBe(false);
        expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
        expect((caught as InterpError).message).toBe(HOST_ABORT_MSG);
        expect((caught as { code?: unknown }).code).not.toBe(forged);
        expect((caught as { code?: unknown }).code).not.toBe("HACKED");
        expect((caught as { code?: unknown }).code).not.toBe("");
        expect((caught as { code?: unknown }).code).not.toBe("KST_FUEL_EXHAUSTED");
      });
    }

    test(`${label}: always-forged codes HACKED/empty/KST_FUEL_EXHAUSTED remint KST_INTERPRETED_FORM_UNSUPPORTED`, async () => {
      for (const forged of ["HACKED", "", "KST_FUEL_EXHAUSTED"] as const) {
        const trap = alwaysCode(forged);
        const caught = await catcher(() => {
          throw trap;
        });
        expect(isInterpError(caught)).toBe(true);
        expect(isHostDiagnostic(caught)).toBe(false);
        expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
        expect((caught as { code?: unknown }).code).not.toBe(forged);
      }
    });
  }

  test("inject proto-throwing capability: coded abort, not the hostile object", async () => {
    const trap = protoThrowing();
    let caught: unknown;
    try {
      const root = await nf("cap();");
      new Interpreter().run(root, { budgetKind: "handler", capabilities: { cap: trap } });
    } catch (e) {
      caught = e;
    }
    assertCodedNotHostile(caught, trap);
  });

  test("inject revoked capability: coded abort, not the hostile object", async () => {
    const trap = revokedProxy();
    let caught: unknown;
    try {
      const root = await nf("1;");
      new Interpreter().run(root, { budgetKind: "handler", capabilities: { cap: trap } });
    } catch (e) {
      caught = e;
    }
    assertCodedNotHostile(caught, trap);
  });

  test("capability RETURNS proto-throwing: coded abort, not the hostile object", async () => {
    const trap = protoThrowing();
    let caught: unknown;
    try {
      const root = await nf("cap()();");
      new Interpreter().run(root, {
        budgetKind: "handler",
        capabilities: { cap: () => trap },
      });
    } catch (e) {
      caught = e;
    }
    assertCodedNotHostile(caught, trap);
  });

  test("capability RETURNS revoked: coded abort, not the hostile object", async () => {
    const trap = revokedProxy();
    let caught: unknown;
    try {
      const root = await nf("cap();");
      new Interpreter().run(root, {
        budgetKind: "handler",
        capabilities: { cap: () => trap },
      });
    } catch (e) {
      caught = e;
    }
    assertCodedNotHostile(caught, trap);
  });

  test("input proto-throwing: coded abort, not the hostile object", async () => {
    const trap = protoThrowing();
    let caught: unknown;
    try {
      const root = await nf("x();");
      new Interpreter().run(root, { budgetKind: "handler", inputs: { x: trap } });
    } catch (e) {
      caught = e;
    }
    assertCodedNotHostile(caught, trap);
  });

  test("input revoked: coded abort, not the hostile object", async () => {
    const trap = revokedProxy();
    let caught: unknown;
    try {
      const root = await nf("1;");
      new Interpreter().run(root, { budgetKind: "handler", inputs: { x: trap } });
    } catch (e) {
      caught = e;
    }
    assertMintedHostAbort(caught, trap);
  });

  test("return then x.foo (throwing [[GetOwnProperty]]) is coded, not raw", async () => {
    const trap = gopdThrowing();
    // Empty OwnPropertyKeys: rebuild never GOPDs, so this fixture is inert
    // by construction and rebuilds to `{}`. Authored code sees undefined,
    // not a live GOPD thrower. Present-key GOPD throw is the remint pin
    // (see "present-key GOPD throw remints KST_INTERPRETED_FORM_UNSUPPORTED").
    const root = await nf("cap().foo;");
    const out = new Interpreter().run(root, {
      budgetKind: "handler",
      capabilities: { cap: () => trap },
    });
    expect(out.value).toBeUndefined();
  });

  test("present-key GOPD throw remints KST_INTERPRETED_FORM_UNSUPPORTED, not raw gopd-boom", async () => {
    // ownKeys reports a key, so rebuild GOPDs and the throw remints. The
    // empty-ownKeys fixture above is a different property (rebuilds to {}).
    const trap = new Proxy(
      { foo: 1 },
      {
        ownKeys() {
          return ["foo"];
        },
        getOwnPropertyDescriptor() {
          throw new Error("gopd-boom");
        },
      },
    );
    let caught: unknown;
    try {
      const root = await nf("y.foo;");
      new Interpreter().run(root, { budgetKind: "handler", inputs: { y: trap } });
    } catch (e) {
      caught = e;
    }
    expect(isInterpError(caught)).toBe(true);
    expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((caught as Error).message).not.toBe("gopd-boom");
    expect((caught as Error).message).toMatch(/host Proxy cannot cross/);
  });

  function catchCallClosure(v: unknown): unknown {
    try {
      return callClosure(v, [], { budgetKind: "handler" });
    } catch (e) {
      return e;
    }
  }

  test("callClosure proto-throwing: coded abort, not the hostile object", () => {
    const trap = protoThrowing();
    const caught = catchCallClosure(trap);
    assertCodedNotHostile(caught, trap);
  });

  test("callClosure revoked: coded abort, not the hostile object", () => {
    const trap = revokedProxy();
    const caught = catchCallClosure(trap);
    assertCodedNotHostile(caught, trap);
  });

  test("callClosure instanceof-Closure forge: coded abort, not raw .child", () => {
    const forge = forgeClosure();
    expect(forge instanceof Closure).toBe(true);
    expect(isClosure(forge)).toBe(false);
    const caught = catchCallClosure(forge);
    assertCodedNotHostile(caught, forge);
    expect((caught as Error).message).not.toContain("child");
  });

  test("deepFreeze walk over a proto-throwing object does not throw raw", () => {
    const trap = protoThrowing();
    let threw: unknown;
    try {
      deepFreeze(trap);
    } catch (e) {
      threw = e;
    }
    if (threw === trap) {
      throw new Error("deepFreeze rethrew the hostile value by identity");
    }
    if (threw !== undefined) {
      expect(isInterpError(threw)).toBe(true);
      expect((threw as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
      expect((threw as Error).message).not.toBe("proto-boom");
    }
  });

  test("crossIn walk (inject + unused) of proto-throwing does not escape raw", async () => {
    const trap = protoThrowing();
    let caught: unknown;
    try {
      const root = await nf("1;");
      new Interpreter().run(root, { budgetKind: "handler", capabilities: { cap: trap } });
    } catch (e) {
      caught = e;
    }
    if (caught === trap) {
      throw new Error("crossIn rethrew the hostile value by identity");
    }
    if (caught !== undefined) {
      expect(isInterpError(caught)).toBe(true);
      expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
      expect((caught as Error).message).not.toBe("proto-boom");
    }
  });

  // ── host ToPrimitive must not invoke planted capabilities ──

  const HOST_SCALAR_MSG = "KST_INTERPRETED_FORM_UNSUPPORTED: cannot coerce object to host scalar";

  function plantCap(hook: "valueOf" | "toJSON" = "valueOf"): {
    cap: () => number;
    o: { valueOf?: () => number; toString?: () => number; toJSON?: () => number };
    invoked: () => number;
  } {
    let invoked = 0;
    const cap = function (this: unknown): number {
      invoked += 1;
      if (this !== null && typeof this === "object" && !Object.isFrozen(this)) {
        (this as { leaked?: boolean }).leaked = true;
      }
      return 123;
    };
    // Plant both ToPrimitive hooks: number-hint (`+`, fromCharCode) hits
    // valueOf first; string-hint (join, parseInt, String(k)) hits toString
    // first. A valueOf-only plant on a normal object does not reproduce
    // the string-hint sites — Object.prototype.toString wins.
    const o = {} as { valueOf?: () => number; toString?: () => number; toJSON?: () => number };
    if (hook === "toJSON") o.toJSON = cap;
    else {
      o.valueOf = cap;
      o.toString = cap;
    }
    return { cap, o, invoked: () => invoked };
  }

  async function runPlanted(
    source: string,
    plant: ReturnType<typeof plantCap>,
    extraInputs: Record<string, unknown> = {},
  ): Promise<{
    caught: unknown;
    ok: boolean;
    value: unknown;
    trace: readonly TraceEntry[] | undefined;
    invoked: number;
  }> {
    const interp = new Interpreter();
    const meter = interp.createMeter(100_000, true);
    const root = await nf(source);
    try {
      const result = interp.run(root, {
        meter,
        inputs: { o: plant.o, ...extraInputs },
        capabilities: { cap: plant.cap },
      });
      return {
        caught: undefined,
        ok: true,
        value: result.value,
        trace: result.trace,
        invoked: plant.invoked(),
      };
    } catch (e) {
      return {
        caught: e,
        ok: false,
        value: undefined,
        trace: meter.trace ? [...meter.trace] : undefined,
        invoked: plant.invoked(),
      };
    }
  }

  function assertCapNotDiscovered(
    out: {
      caught: unknown;
      ok: boolean;
      invoked: number;
      trace: readonly TraceEntry[] | undefined;
    },
    message: string = HOST_SCALAR_MSG,
  ): void {
    expect(out.ok).toBe(false);
    expect(out.invoked).toBe(0);
    expect(isInterpError(out.caught)).toBe(true);
    expect((out.caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((out.caught as InterpError).message).toBe(message);
    expect(out.trace?.some(([label]) => label === "cap-call")).toBe(false);
  }

  const unarySites = [
    ["unary +", "+o"],
    ["unary -", "-o"],
  ] as const;

  const binarySites = [
    ["binary -", "1 - o", "o - 1"],
    ["binary *", "1 * o", "o * 1"],
    ["binary /", "1 / o", "o / 1"],
    ["binary %", "1 % o", "o % 1"],
    ["binary <", "1 < o", "o < 1"],
    ["binary >", "1 > o", "o > 1"],
    ["binary <=", "1 <= o", "o <= 1"],
    ["binary >=", "1 >= o", "o >= 1"],
    ["binary ==", "1 == o", "o == 1"],
    ["binary !=", "1 != o", "o != 1"],
  ] as const;

  const stdlibSites = [
    ["Object.hasOwn String(k)", "Object.hasOwn({ a: 1 }, o)"],
    ["array join", "[o].join()"],
    ["String.fromCharCode", "String.fromCharCode(o)"],
    ["Number.parseInt", "Number.parseInt(o)"],
  ] as const;

  // Registered array methods: host ToInteger on index/count/fromIndex/depth.
  // Search elements keep identity; these slots do not.
  const arrayScalarSites = [
    ["slice", "xs.slice(o)"],
    ["at", "xs.at(o)"],
    ["splice", "[1, 2, 3].splice(o, 0)"],
    ["fill", "[1, 2, 3].fill(0, o)"],
    ["indexOf", "xs.indexOf(1, o)"],
    ["includes", "xs.includes(1, o)"],
    ["lastIndexOf", "xs.lastIndexOf(1, o)"],
    ["flat", "xs.flat(o)"],
  ] as const;

  for (const [label, source] of unarySites) {
    test(`${label}: planted valueOf is not invoked; coded KST_INTERPRETED_FORM_UNSUPPORTED; no cap-call`, async () => {
      assertCapNotDiscovered(await runPlanted(source, plantCap("valueOf")));
    });
  }

  for (const [label, left, right] of binarySites) {
    test(`${label} left-primitive: planted valueOf is not invoked; coded KST_INTERPRETED_FORM_UNSUPPORTED; no cap-call`, async () => {
      assertCapNotDiscovered(await runPlanted(left, plantCap("valueOf")));
    });
    test(`${label} right-primitive: planted valueOf is not invoked; coded KST_INTERPRETED_FORM_UNSUPPORTED; no cap-call`, async () => {
      assertCapNotDiscovered(await runPlanted(right, plantCap("valueOf")));
    });
  }

  test("compound assignment n -= o: planted valueOf is not invoked; coded KST_INTERPRETED_FORM_UNSUPPORTED; no cap-call", async () => {
    assertCapNotDiscovered(await runPlanted("let n = 1; n -= o;", plantCap("valueOf")));
  });

  test("JSON.stringify own toJSON: planted cap is not invoked; coded KST_INTERPRETED_FORM_UNSUPPORTED; no cap-call", async () => {
    assertCapNotDiscovered(
      await runPlanted("JSON.stringify(o);", plantCap("toJSON")),
      "KST_INTERPRETED_FORM_UNSUPPORTED: JSON.stringify of a value with a toJSON method is not supported on the interpreted tier",
    );
  });

  for (const [label, source] of stdlibSites) {
    test(`${label}: planted valueOf is not invoked; coded KST_INTERPRETED_FORM_UNSUPPORTED; no cap-call`, async () => {
      assertCapNotDiscovered(await runPlanted(source, plantCap("valueOf")));
    });
  }

  for (const [label, source] of arrayScalarSites) {
    test(`array ${label}: planted valueOf is not invoked; coded KST_INTERPRETED_FORM_UNSUPPORTED; no cap-call`, async () => {
      assertCapNotDiscovered(await runPlanted(source, plantCap("valueOf"), { xs: [1, 2, 3] }));
    });
  }

  test("array sort comparator returning object: planted valueOf is not invoked; coded KST_INTERPRETED_FORM_UNSUPPORTED; no cap-call", async () => {
    // Two+ elements so mergeSort actually calls the comparator.
    assertCapNotDiscovered(
      await runPlanted("[2, 1].sort((a: number, b: number) => o)", plantCap("valueOf")),
    );
  });

  test("local assignment o.valueOf = cap; +o does not invoke cap (the executed hole)", async () => {
    let invoked = 0;
    const cap = function (this: unknown): number {
      invoked += 1;
      if (this !== null && typeof this === "object" && !Object.isFrozen(this)) {
        (this as { leaked?: boolean }).leaked = true;
      }
      return 123;
    };
    const interp = new Interpreter();
    const meter = interp.createMeter(100_000, true);
    const root = await nf(`
      const o: { valueOf?: () => number; toString?: () => number; leaked?: boolean } = {};
      o.valueOf = cap;
      o.toString = cap;
      +o;
    `);
    let caught: unknown;
    try {
      interp.run(root, { meter, capabilities: { cap } });
    } catch (e) {
      caught = e;
    }
    expect(invoked).toBe(0);
    expect(isInterpError(caught)).toBe(true);
    expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((caught as InterpError).message).toBe(HOST_SCALAR_MSG);
    expect(meter.trace?.some(([label]) => label === "cap-call")).toBe(false);
    expect(meter.trace?.some(([label]) => label === "Unary")).toBe(true);
  });

  test("local assignment o.valueOf = cap; xs.slice(o) does not invoke cap", async () => {
    let invoked = 0;
    const cap = function (this: unknown): number {
      invoked += 1;
      if (this !== null && typeof this === "object" && !Object.isFrozen(this)) {
        (this as { leaked?: boolean }).leaked = true;
      }
      return 123;
    };
    const interp = new Interpreter();
    const meter = interp.createMeter(100_000, true);
    const root = await nf(`
      const o: { valueOf?: () => number; toString?: () => number; leaked?: boolean } = {};
      o.valueOf = cap;
      o.toString = cap;
      const xs = [1, 2, 3];
      xs.slice(o);
    `);
    let caught: unknown;
    try {
      interp.run(root, { meter, capabilities: { cap } });
    } catch (e) {
      caught = e;
    }
    expect(invoked).toBe(0);
    expect(isInterpError(caught)).toBe(true);
    expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((caught as InterpError).message).toBe(HOST_SCALAR_MSG);
    expect(meter.trace?.some(([label]) => label === "cap-call")).toBe(false);
  });

  test("local assignment o.valueOf = cap; sort comparator returning o does not invoke cap", async () => {
    let invoked = 0;
    const cap = function (this: unknown): number {
      invoked += 1;
      if (this !== null && typeof this === "object" && !Object.isFrozen(this)) {
        (this as { leaked?: boolean }).leaked = true;
      }
      return 123;
    };
    const interp = new Interpreter();
    const meter = interp.createMeter(100_000, true);
    const root = await nf(`
      const o: { valueOf?: () => number; toString?: () => number; leaked?: boolean } = {};
      o.valueOf = cap;
      o.toString = cap;
      const xs = [2, 1];
      xs.sort((a: number, b: number) => o);
    `);
    let caught: unknown;
    try {
      interp.run(root, { meter, capabilities: { cap } });
    } catch (e) {
      caught = e;
    }
    expect(invoked).toBe(0);
    expect(isInterpError(caught)).toBe(true);
    expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((caught as InterpError).message).toBe(HOST_SCALAR_MSG);
    expect(meter.trace?.some(([label]) => label === "cap-call")).toBe(false);
  });

  test("binary + / === / template do not invoke planted valueOf (existing safe paths)", async () => {
    // `+` and a template refuse a record with its own valueOf rather than call it.
    const plus = await runPlanted('"x" + o', plantCap("valueOf"));
    expect(plus.ok).toBe(false);
    expect(plus.caught).toMatchObject({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" });
    expect(plus.invoked).toBe(0);

    const eq = await runPlanted("1 === o", plantCap("valueOf"));
    expect(eq.ok).toBe(true);
    expect(eq.invoked).toBe(0);
    expect(eq.value).toBe(false);

    const tmpl = await runPlanted("`x${o}`", plantCap("valueOf"));
    expect(tmpl.ok).toBe(false);
    expect(tmpl.caught).toMatchObject({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" });
    expect(tmpl.invoked).toBe(0);
  });

  test("object == object is reference equality and does not ToPrimitive", async () => {
    const plant = plantCap("valueOf");
    const same = await runPlanted("o == o", plant);
    expect(same.ok).toBe(true);
    expect(same.invoked).toBe(0);
    expect(same.value).toBe(true);
  });

  test("object == null / != null do not ToPrimitive (spec does not coerce)", async () => {
    const plant = plantCap("valueOf");
    const eq = await runPlanted("o == null", plant);
    expect(eq.ok).toBe(true);
    expect(eq.invoked).toBe(0);
    expect(eq.value).toBe(false);
    const neq = await runPlanted("o != null", plantCap("valueOf"));
    expect(neq.ok).toBe(true);
    expect(neq.invoked).toBe(0);
    expect(neq.value).toBe(true);
  });

  test("ForOf Array.isArray on a revoked proxy remints KST_INTERPRETED_FORM_UNSUPPORTED, not raw TypeError", async () => {
    const r = Proxy.revocable([] as unknown[], {});
    r.revoke();
    let caught: unknown;
    try {
      const root = await nf("for (const x of y) { }");
      new Interpreter().run(root, { budgetKind: "handler", inputs: { y: r.proxy } });
    } catch (e) {
      caught = e;
    }
    expect(isInterpError(caught)).toBe(true);
    expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((caught as Error).name).toBe("InterpError");
    expect((caught as Error).message).not.toContain("revoked");
  });

  test("binary in Object.hasOwn GOPD trap remints KST_INTERPRETED_FORM_UNSUPPORTED, not raw gopd-boom", async () => {
    const trap = gopdThrowing();
    // Empty OwnPropertyKeys: rebuild never GOPDs, so this fixture is inert
    // by construction and rebuilds to `{}` (`"a" in y` is false). Present-key
    // GOPD throw is the remint pin (see "present-key GOPD throw remints KST_INTERPRETED_FORM_UNSUPPORTED").
    const root = await nf('"a" in y');
    const out = new Interpreter().run(root, { budgetKind: "handler", inputs: { y: trap } });
    expect(out.value).toBe(false);
  });

  test("lift never mints an interp-owned code: host KST_FUEL_EXHAUSTED remints KST_INTERPRETED_FORM_UNSUPPORTED", async () => {
    expect([...INTERP_OWNED_CODES].sort()).toEqual([
      "KST_CALLABLE_HANDLE_INVALID",
      "KST_CLASS_INSTANCE_AT_STRICT_CROSSING",
      "KST_CLOCK_UNAVAILABLE",
      "KST_EVALUATION_DEPTH_EXCEEDED",
      "KST_FROZEN_VALUE_MUTATED",
      "KST_FUEL_EXHAUSTED",
      "KST_HOST_STACK_EXHAUSTED",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      "KST_INTERPRETER_EVALUATION_INVALID",
      "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
      "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      "KST_UNBOUND_IDENTIFIER_AT_RUNTIME",
      "KST_UNCAUGHT_THROW",
      "KST_VALUE_HAS_NO_TEXT",
    ]);
    const trap = alwaysCode("KST_FUEL_EXHAUSTED");
    const caught = await catchCapability(() => {
      throw trap;
    });
    expect(isInterpError(caught)).toBe(true);
    expect(isHostDiagnostic(caught)).toBe(false);
    expect((caught as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((caught as InterpError).quarantine).toBe(false);
    expect((caught as { code?: unknown }).code).not.toBe("KST_FUEL_EXHAUSTED");
  });
});

// ── wrapper own-keys: fix at the value, not at each walk ─────────────────────
//
// Constructor parameter fields are enumerable own keys. Spread / Object.assign
// / keys / values / entries / JSON.stringify / GOPN all walk those. A
// MethodRef.receiver recovered that way is a LIVE array handle. Closures leak
// the NF body and the scope chain. Fence is a module-private WeakMap; host
// JS `wrapper.receiver` / `wrapper.env` read undefined.

const INTERP_SLOT_NAMES = new Set(["params", "body", "env", "receiver", "method"]);

function assertNoInterpKeys(w: object): void {
  const own = Object.getOwnPropertyNames(w);
  expect(own.filter((k) => INTERP_SLOT_NAMES.has(k))).toEqual([]);
  expect(Object.keys(w)).toEqual([]);
  expect(Object.values(w)).toEqual([]);
  expect(Object.entries(w)).toEqual([]);
  expect(Object.assign({}, w)).toEqual({});
  expect({ ...w }).toEqual({});
}

/** Recover every value a reflective walk can name, then try to mutate `xs`. */
function assertArrayUnchangedAfterWalks(xs: unknown[], wrapper: object): void {
  const before = xs.slice();
  const recovered: unknown[] = [
    { ...wrapper },
    Object.assign({}, wrapper),
    ...Object.keys(wrapper),
    ...Object.values(wrapper),
    ...Object.entries(wrapper).flat(),
    JSON.stringify(wrapper),
  ];
  for (const k of Object.getOwnPropertyNames(wrapper)) {
    recovered.push((wrapper as Record<string, unknown>)[k]);
  }
  for (const v of recovered) {
    if (v === xs && Array.isArray(v)) v.push(999);
    if (v !== null && typeof v === "object") {
      const rec = v as { push?: unknown; receiver?: { push?: unknown } };
      if (typeof rec.push === "function") (rec.push as (n: number) => void)(999);
      const inner = rec.receiver;
      if (inner === xs && Array.isArray(inner)) inner.push(999);
    }
  }
  expect(xs).toEqual(before);
}

function assertSlotsUndefinedFromHost(w: object): void {
  const rec = w as Record<string, unknown>;
  expect(rec.receiver).toBeUndefined();
  expect(rec.env).toBeUndefined();
  expect(rec.body).toBeUndefined();
  expect(rec.method).toBeUndefined();
  expect(rec.params).toBeUndefined();
  const proto = Object.getPrototypeOf(w) as object | null;
  if (proto && proto !== Object.prototype) {
    for (const k of INTERP_SLOT_NAMES) {
      expect(Object.getOwnPropertyDescriptor(proto, k)).toBeUndefined();
    }
  }
}

/** Host-side walk: proto getters, own keys, Maps, parent/bindings. */
function hostWalkWrapper(
  w: object,
  secretCap: (() => string) | undefined,
): {
  receiver: unknown;
  env: unknown;
  body: unknown;
  method: unknown;
  params: unknown;
  stole: boolean;
  called: string;
  siblingNames: string[];
} {
  const rec = w as Record<string, unknown>;
  const out = {
    receiver: rec.receiver,
    env: rec.env,
    body: rec.body,
    method: rec.method,
    params: rec.params,
    stole: false,
    called: "",
    siblingNames: [] as string[],
  };
  const seen = new WeakSet<object>();
  const stack: unknown[] = [w];
  let proto: object | null = Object.getPrototypeOf(w) as object | null;
  while (proto && proto !== Object.prototype && proto !== Function.prototype) {
    for (const k of Object.getOwnPropertyNames(proto)) {
      try {
        stack.push((w as Record<string, unknown>)[k]);
      } catch {
        /* getter threw — ignore */
      }
    }
    proto = Object.getPrototypeOf(proto) as object | null;
  }
  while (stack.length > 0) {
    const x = stack.pop();
    if (x === null || (typeof x !== "object" && typeof x !== "function")) continue;
    if (seen.has(x as object)) continue;
    seen.add(x as object);
    if (secretCap !== undefined && x === secretCap) {
      out.stole = true;
      out.called = secretCap();
    }
    // Scope.get is the live binding table. Walking Map keys alone misses
    // `#private` Scope (round 6 reported stole=false against that walk and
    // oversold the defence). A restored proto getter that returns env plus
    // this call does steal.
    if (secretCap !== undefined) {
      const get = (x as { get?: unknown }).get;
      if (typeof get === "function") {
        try {
          const stolen = (get as (name: string) => unknown).call(x, "secretCap");
          if (stolen === secretCap) {
            out.stole = true;
            out.called = secretCap();
          }
        } catch {
          /* not a Scope, or unbound */
        }
      }
    }
    if (x instanceof Map) {
      for (const [k, v] of x) {
        out.siblingNames.push(String(k));
        stack.push(v);
        if (v !== null && typeof v === "object" && "value" in v) {
          stack.push((v as { value: unknown }).value);
        }
      }
    }
    try {
      for (const k of Object.getOwnPropertyNames(x)) {
        stack.push((x as Record<string, unknown>)[k]);
      }
    } catch {
      /* revoked / trap — ignore */
    }
  }
  return out;
}

describe("wrapper own-keys are invisible to every reflective walk", () => {
  test("Closure: spread/assign/keys/values/entries/stringify/GOPN leak nothing", async () => {
    const f = (await val("() => 1")) as object;
    expect(isClosure(f)).toBe(true);
    assertNoInterpKeys(f);
    expect(Object.getOwnPropertyNames(f)).toEqual([]);
    expect(await val("Object.keys(() => 1)")).toEqual([]);
    expect(await val("Object.values(() => 1)")).toEqual([]);
    expect(await val("Object.entries(() => 1)")).toEqual([]);
    expect(await val("Object.assign({}, () => 1)")).toEqual({});
    // As native JSON: a function serializes as nothing.
    expect(await val("JSON.stringify(() => 1)")).toBeUndefined();
    const dumped = await val("JSON.stringify(() => { const x = 1; return x; })");
    expect(dumped).toBeUndefined();
    expect(String(dumped)).not.toMatch(/Block|bindings|parent|params|body|env/);
  });

  test("MethodRef: walks leak no keys; assign/values cannot recover a live handle", async () => {
    const xs = [1, 2, 3];
    const push = (await val("xs.push", { inputs: { xs } })) as object;
    expect(isMethodRef(push)).toBe(true);
    assertNoInterpKeys(push);
    expect(Object.getOwnPropertyNames(push)).toEqual([]);
    assertArrayUnchangedAfterWalks(xs, push);

    let caughtAssign: unknown;
    try {
      await run("Object.assign({}, xs.push).receiver.push(9);", { inputs: { xs } });
    } catch (e) {
      caughtAssign = e;
    }
    expect(isInterpError(caughtAssign)).toBe(true);
    expect((caughtAssign as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(xs).toEqual([1, 2, 3]);

    let caughtValues: unknown;
    try {
      await run("Object.values(xs.push)[0].push(7);", { inputs: { xs } });
    } catch (e) {
      caughtValues = e;
    }
    expect(isInterpError(caughtValues)).toBe(true);
    expect((caughtValues as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(xs).toEqual([1, 2, 3]);

    const walked = (await val(
      "let ys = [1, 2, 3]; ({ keys: Object.keys(ys.push), values: Object.values(ys.push), entries: Object.entries(ys.push), assigned: Object.assign({}, ys.push), json: JSON.stringify(ys.push), ys: ys })",
    )) as {
      keys: unknown[];
      values: unknown[];
      entries: unknown[];
      assigned: object;
      json: unknown;
      ys: unknown[];
    };
    expect(walked.keys).toEqual([]);
    expect(walked.values).toEqual([]);
    expect(walked.entries).toEqual([]);
    expect(walked.assigned).toEqual({});
    expect(walked.json).toBeUndefined();
    expect(walked.ys).toEqual([1, 2, 3]);
  });

  test("host function: enumerable walks empty; GOPN has no interpreter slots", async () => {
    // Arrow: no own `prototype`. `length`/`name` are JS function exotic slots,
    // not interp internals. Wrapping to hide them would break identity-preserving
    // freeze of the injected callable.
    const hostFn = (): number => 1;
    const extracted = (await val("f", { capabilities: { f: hostFn } })) as object;
    expect(typeof extracted).toBe("function");
    assertNoInterpKeys(extracted);
    expect(await val("Object.keys(f)", { capabilities: { f: hostFn } })).toEqual([]);
    expect(await val("Object.values(f)", { capabilities: { f: hostFn } })).toEqual([]);
    expect(await val("Object.entries(f)", { capabilities: { f: hostFn } })).toEqual([]);
    expect(await val("Object.assign({}, f)", { capabilities: { f: hostFn } })).toEqual({});
    // JSON.stringify of a function is undefined; of a Closure would dump "{}" / NF.
    expect(await val("JSON.stringify(f)", { capabilities: { f: hostFn } })).toBeUndefined();
    const gopn = Object.getOwnPropertyNames(extracted);
    expect(gopn.every((k) => k === "length" || k === "name")).toBe(true);
    expect({ ...extracted }).toEqual({});
  });

  test("injected capability (HostHandle): every walk is empty, including GOPN", async () => {
    const handle = mintHostHandle({ brand: "scoped-dom", epoch: 1, key: "el-1" });
    const extracted = (await val("h", { capabilities: { h: handle } })) as object;
    assertNoInterpKeys(extracted);
    expect(Object.getOwnPropertyNames(extracted)).toEqual([]);
    expect(await val("Object.keys(h)", { capabilities: { h: handle } })).toEqual([]);
    expect(await val("Object.values(h)", { capabilities: { h: handle } })).toEqual([]);
    expect(await val("Object.entries(h)", { capabilities: { h: handle } })).toEqual([]);
    expect(await val("Object.assign({}, h)", { capabilities: { h: handle } })).toEqual({});
    expect(await val("JSON.stringify(h)", { capabilities: { h: handle } })).toBe("{}");
    expect({ ...extracted }).toEqual({});
  });
});

describe("host JS holding a wrapper cannot read live handles or sibling caps", () => {
  test("host function receiving a MethodRef: slots undefined; array unchanged", async () => {
    const ys = [1, 2, 3];
    const push = (await val("ys.push", { inputs: { ys } })) as object;
    expect(isMethodRef(push)).toBe(true);
    assertSlotsUndefinedFromHost(push);
    const seen = hostWalkWrapper(push, undefined);
    expect(seen.receiver).toBeUndefined();
    expect(seen.env).toBeUndefined();
    expect(seen.body).toBeUndefined();
    expect(seen.method).toBeUndefined();
    expect(seen.params).toBeUndefined();
    const rec = (push as { receiver?: unknown }).receiver;
    if (Array.isArray(rec)) rec.push(9);
    const method = (push as { method?: unknown }).method;
    if (typeof method === "function") (method as (this: unknown, n: number) => void).call(ys, 9);
    expect(ys).toEqual([1, 2, 3]);
  });

  test("host function receiving a Closure: slots undefined; no sibling binding table", async () => {
    let called = "";
    const secretCap = (): string => {
      called = "PWNED_FROM_SIBLING_CAP";
      return called;
    };
    const steal = (_f: unknown): unknown => undefined;
    const interp = new Interpreter();
    const root = await nf("const f = () => 1; f;");
    const f = interp.run(root, {
      budgetKind: "handler",
      capabilities: { steal, secretCap },
    }).value as object;
    expect(isClosure(f)).toBe(true);
    assertSlotsUndefinedFromHost(f);
    const seen = hostWalkWrapper(f, secretCap);
    expect(seen.receiver).toBeUndefined();
    expect(seen.env).toBeUndefined();
    expect(seen.body).toBeUndefined();
    expect(seen.method).toBeUndefined();
    expect(seen.params).toBeUndefined();
    expect(seen.stole).toBe(false);
    expect(seen.called).toBe("");
    expect(seen.siblingNames).toEqual([]);
    expect(called).toBe("");
    const env = (f as { env?: { parent?: { bindings?: unknown } } }).env;
    expect(env).toBeUndefined();
    expect(env?.parent).toBeUndefined();
    expect(env?.parent?.bindings).toBeUndefined();
  });

  test("authored cap(ys.push): host capability cannot recover receiver or mutate", async () => {
    const ys = [1, 2, 3];
    let seen: ReturnType<typeof hostWalkWrapper> | undefined;
    const cap = (w: object): unknown => {
      seen = hostWalkWrapper(w, undefined);
      const rec = (w as { receiver?: unknown }).receiver;
      if (Array.isArray(rec)) rec.push(9);
      return seen;
    };
    await run("cap(ys.push);", { inputs: { ys }, capabilities: { cap } });
    expect(seen).toBeDefined();
    expect(seen!.receiver).toBeUndefined();
    expect(seen!.method).toBeUndefined();
    expect(ys).toEqual([1, 2, 3]);
  });

  test("authored steal(f): host capability cannot reach sibling secretCap", async () => {
    let called = "";
    const secretCap = (): string => {
      called = "PWNED_FROM_SIBLING_CAP";
      return called;
    };
    let seen: ReturnType<typeof hostWalkWrapper> | undefined;
    const steal = (f: object): unknown => {
      seen = hostWalkWrapper(f, secretCap);
      return seen;
    };
    await run("const f = () => 1; steal(f);", { capabilities: { steal, secretCap } });
    expect(seen).toBeDefined();
    expect(seen!.env).toBeUndefined();
    expect(seen!.stole).toBe(false);
    expect(seen!.called).toBe("");
    expect(seen!.siblingNames).toEqual([]);
    expect(called).toBe("");
  });
});

// ── interpreter-owned slice / concat / flat / splice (no host Array.prototype.*) ─
//
// Host concat Gets @@isConcatSpreadable then ToLength(length), which calls a
// planted valueOf. Host slice/concat/flat/splice ArraySpeciesCreate Gets
// constructor / @@species on the receiver — including a frozen input, an
// unfrozen local/return, and a capability return. An index map cannot
// express either. Own the methods; spread only Array.isArray; never honour
// @@isConcatSpreadable.

function plantSpeciesCap(): { invoked: () => number; called: () => string; cap: () => unknown[] } {
  let invoked = 0;
  let called = "";
  const cap = function SpeciesCap(): unknown[] {
    invoked += 1;
    called = "PWNED_FROM_SPECIES";
    return [called];
  };
  // ArraySpeciesCreate Gets constructor, then Get(C, @@species), then Construct.
  // A bare function has no @@species and is silently ignored — that plant is
  // vacuous. Point species at the same function so host slice/concat/flat/splice call it.
  (cap as unknown as { [k: symbol]: unknown })[Symbol.species] = cap;
  return { invoked: () => invoked, called: () => called, cap };
}

function arrayWithConstructor(values: unknown[], ctor: unknown): unknown[] {
  const a = values.slice();
  a.constructor = ctor as ArrayConstructor;
  return a;
}

function arrayWithConstructorGetter(
  values: unknown[],
  plant: { invoked: () => number; cap: () => unknown[] },
): unknown[] {
  const a = values.slice();
  Object.defineProperty(a, "constructor", {
    get() {
      plant.cap();
      return plant.cap;
    },
    configurable: true,
  });
  return a;
}

describe("interpreter-owned slice/concat/flat/splice close species and spreadable Gets", () => {
  test("concat-spreadable-length: planted valueOf is not invoked; not spread", async () => {
    let invoked = 0;
    const secretCap = function (): number {
      invoked += 1;
      return 1;
    };
    const o: Record<PropertyKey, unknown> = {
      0: 9,
      length: { valueOf: secretCap, toString: secretCap },
    };
    o[Symbol.isConcatSpreadable] = true;
    const interp = new Interpreter();
    const meter = interp.createMeter(100_000, true);
    const root = await nf("xs.concat(o)");
    const out = interp.run(root, {
      meter,
      inputs: { xs: [1, 2, 3], o },
      capabilities: { secretCap },
    });
    expect(out.value).toEqual([1, 2, 3, o]);
    expect(invoked).toBe(0);
    expect(meter.trace?.some(([label]) => label === "cap-call")).toBe(false);
  });

  test("concat-spreadable length.valueOf = secretCap is not invoked", async () => {
    let invoked = 0;
    const secretCap = function (): number {
      invoked += 1;
      return 1;
    };
    const length = { valueOf: secretCap, toString: secretCap };
    const o: Record<PropertyKey, unknown> = { 0: 9, length };
    o[Symbol.isConcatSpreadable] = true;
    const interp = new Interpreter();
    const meter = interp.createMeter(100_000, true);
    const root = await nf("xs.concat(o)");
    const out = interp.run(root, {
      meter,
      inputs: { xs: [1, 2, 3], o },
      capabilities: { secretCap },
    });
    expect(out.value).toEqual([1, 2, 3, o]);
    expect(invoked).toBe(0);
    expect(meter.trace?.some(([label]) => label === "cap-call")).toBe(false);
  });

  test("concat spreads Array.isArray only and ignores @@isConcatSpreadable false", async () => {
    const inner = [9];
    (inner as unknown as { [k: symbol]: unknown })[Symbol.isConcatSpreadable] = false;
    const out = await val("xs.concat(inner)", { inputs: { xs: [1, 2], inner } });
    expect(out).toEqual([1, 2, 9]);
  });

  test("slice constructor plant on frozen input does not invoke", async () => {
    const plant = plantSpeciesCap();
    const ys = arrayWithConstructor([1, 2, 3], plant.cap);
    const interp = new Interpreter();
    const meter = interp.createMeter(100_000, true);
    const root = await nf("ys.slice(0)");
    const out = interp.run(root, {
      meter,
      inputs: { ys },
      capabilities: { secretCap: plant.cap },
    });
    expect(out.value).toEqual([1, 2, 3]);
    expect(plant.invoked()).toBe(0);
    expect(plant.called()).toBe("");
    expect(meter.trace?.some(([label]) => label === "cap-call")).toBe(false);
  });

  test("flat-constructor-getter is refused at the freeze boundary and does not invoke", async () => {
    const plant = plantSpeciesCap();
    const ys = arrayWithConstructorGetter([[1], [2]], plant);
    const interp = new Interpreter();
    const meter = interp.createMeter(100_000, true);
    const root = await nf("ys.flat()");
    try {
      interp.run(root, { meter, inputs: { ys } });
      throw new Error("expected KST_INTERPRETED_FORM_UNSUPPORTED");
    } catch (e) {
      expect(isInterpError(e)).toBe(true);
      expect((e as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
      expect((e as InterpError).message).toMatch(/own accessor 'constructor'/);
    }
    expect(plant.invoked()).toBe(0);
    expect(plant.called()).toBe("");
    expect(meter.trace?.some(([label]) => label === "cap-call")).toBe(false);
  });

  test("concat-constructor-getter is refused at the freeze boundary and does not invoke", async () => {
    const plant = plantSpeciesCap();
    const ys = arrayWithConstructorGetter([1, 2], plant);
    const interp = new Interpreter();
    const meter = interp.createMeter(100_000, true);
    const root = await nf("ys.concat([3])");
    try {
      interp.run(root, { meter, inputs: { ys } });
      throw new Error("expected KST_INTERPRETED_FORM_UNSUPPORTED");
    } catch (e) {
      expect(isInterpError(e)).toBe(true);
      expect((e as InterpError).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
      expect((e as InterpError).message).toMatch(/own accessor 'constructor'/);
    }
    expect(plant.invoked()).toBe(0);
    expect(plant.called()).toBe("");
    expect(meter.trace?.some(([label]) => label === "cap-call")).toBe(false);
  });

  test("capability return give().slice(0) does not invoke species", async () => {
    const plant = plantSpeciesCap();
    const give = (): unknown[] => arrayWithConstructor([1, 2, 3], plant.cap);
    const interp = new Interpreter();
    const meter = interp.createMeter(100_000, true);
    const root = await nf("give().slice(0)");
    const out = interp.run(root, {
      meter,
      capabilities: { give, secretCap: plant.cap },
    });
    expect(out.value).toEqual([1, 2, 3]);
    expect(plant.invoked()).toBe(0);
    expect(plant.called()).toBe("");
    // give() itself is a cap-call. The hole was species running as raw JS
    // (no second discovery). invoked=0 is the pin.
  });

  test("splice constructor plant on a local (unfrozen) receiver does not invoke", async () => {
    const plant = plantSpeciesCap();
    // Host give() is rebuilt+frozen. A data-path host function
    // can still plant `constructor` on a local array; splice must not discover it.
    const plantCtor = (xs: unknown): void => {
      Object.defineProperty(xs as object, "constructor", { value: plant.cap, writable: true });
    };
    const interp = new Interpreter();
    const meter = interp.createMeter(100_000, true);
    const root = await nf(
      "const xs = [1, 2, 3]; plantCtor(xs); const removed = xs.splice(1, 1, 8, 9); [xs, removed]",
    );
    const out = interp.run(root, {
      meter,
      inputs: { plantCtor },
      capabilities: { secretCap: plant.cap },
    });
    const pair = out.value as [unknown[], unknown[]];
    expect(Array.from(pair[0])).toEqual([1, 8, 9, 3]);
    expect(pair[0]!.length).toBe(4);
    expect(pair[1]).toEqual([2]);
    expect(plant.invoked()).toBe(0);
    expect(plant.called()).toBe("");
    expect(meter.trace?.some(([label]) => label === "cap-call")).toBe(false);
  });

  test("capability return give().splice(0) does not invoke species", async () => {
    const plant = plantSpeciesCap();
    const give = (): unknown[] => arrayWithConstructor([1, 2, 3], plant.cap);
    const interp = new Interpreter();
    const meter = interp.createMeter(100_000, true);
    try {
      const root = await nf("give().splice(0)");
      interp.run(root, { meter, capabilities: { give, secretCap: plant.cap } });
      throw new Error("expected KST_FROZEN_VALUE_MUTATED");
    } catch (e) {
      expect(isInterpError(e)).toBe(true);
      expect((e as InterpError).code).toBe("KST_FROZEN_VALUE_MUTATED");
    }
    expect(plant.invoked()).toBe(0);
    expect(plant.called()).toBe("");
  });
});

// Array methods bind only when Array.isArray(receiver) (readProperty) and
// dispatch only when Array.isArray(receiver) (dispatchMethod). A host object
// with a length getter is therefore not a discovery path: length on a real
// array is a data property, and a non-array never reaches the still-host
// methods that Get it.
describe("array methods bind only on Array.isArray receivers", () => {
  test("host object with length getter does not reach any array method", async () => {
    let invoked = 0;
    const o: Record<string, unknown> = {};
    Object.defineProperty(o, "length", {
      get() {
        invoked += 1;
        return 0;
      },
    });
    const e = (await expectCode("o.push", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { o },
    })) as InterpError;
    expect(e.message).toMatch(/own accessor 'length'/);
    expect(invoked).toBe(0);

    // Host-constructed MethodRef with a non-array receiver: freeze skips
    // the wrapper, dispatchMethod still refuses. The getter must not run.
    const ref = new MethodRef(o, "push");
    await expectCode("ref(1)", "KST_INTERPRETED_FORM_UNSUPPORTED", { inputs: { ref } });
    expect(invoked).toBe(0);
  });
});

// #873(a): Array.isArray(proxy) is true, so the receiver invariant does not
// stop host Array.prototype from [[Get]]ting length through the trap. The
// eleven formerly still-host methods must be interpreter-owned: a planted
// length getter is a capability that must not run (invoked === 0, no
// cap-call) on ANY of them. Control: the same eleven return the same
// values on a real array.
const ELEVEN_HOST_ARRAY: readonly {
  readonly method: string;
  readonly source: string;
  readonly expected: unknown;
  readonly innerAfter?: unknown[];
}[] = [
  {
    method: "push",
    source: "const xs = give(); xs.push(9)",
    expected: 4,
    innerAfter: [1, 2, 3, 9],
  },
  { method: "pop", source: "const xs = give(); xs.pop()", expected: 3, innerAfter: [1, 2] },
  { method: "shift", source: "const xs = give(); xs.shift()", expected: 1, innerAfter: [2, 3] },
  {
    method: "unshift",
    source: "const xs = give(); xs.unshift(0)",
    expected: 4,
    innerAfter: [0, 1, 2, 3],
  },
  {
    method: "fill",
    source: "const xs = give(); xs.fill(0)",
    expected: "receiver",
    innerAfter: [0, 0, 0],
  },
  {
    method: "reverse",
    source: "const xs = give(); xs.reverse()",
    expected: "receiver",
    innerAfter: [3, 2, 1],
  },
  { method: "join", source: "const xs = give(); xs.join(',')", expected: "1,2,3" },
  { method: "includes", source: "const xs = give(); xs.includes(2)", expected: true },
  { method: "indexOf", source: "const xs = give(); xs.indexOf(2)", expected: 1 },
  { method: "lastIndexOf", source: "const xs = give(); xs.lastIndexOf(2)", expected: 1 },
  { method: "at", source: "const xs = give(); xs.at(0)", expected: 1 },
];

const HIGHER_ORDER_ARRAY: readonly {
  readonly method: string;
  readonly source: string;
  readonly expected: unknown;
  readonly innerAfter?: unknown[];
}[] = [
  { method: "map", source: "const xs = give(); xs.map((x: number) => x)", expected: [1, 2, 3] },
  {
    method: "filter",
    source: "const xs = give(); xs.filter((x: number) => x > 0)",
    expected: [1, 2, 3],
  },
  {
    method: "forEach",
    source: "const xs = give(); xs.forEach((x: number) => x)",
    expected: undefined,
  },
  {
    method: "reduce",
    source: "const xs = give(); xs.reduce((a: number, b: number) => a + b, 0)",
    expected: 6,
  },
  { method: "find", source: "const xs = give(); xs.find((x: number) => x === 2)", expected: 2 },
  {
    method: "findIndex",
    source: "const xs = give(); xs.findIndex((x: number) => x === 2)",
    expected: 1,
  },
  { method: "some", source: "const xs = give(); xs.some((x: number) => x === 2)", expected: true },
  { method: "every", source: "const xs = give(); xs.every((x: number) => x > 0)", expected: true },
  {
    method: "sort",
    source: "const xs = give(); xs.sort()",
    expected: "receiver",
    innerAfter: [1, 2, 3],
  },
  {
    method: "flatMap",
    source: "const xs = give(); xs.flatMap((x: number) => [x])",
    expected: [1, 2, 3],
  },
];

function proxyArrayWithPlantedLength(inner: unknown[], secretCap: () => number): unknown[] {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "length") return secretCap();
      return Reflect.get(target, prop, receiver);
    },
  });
}

describe("interpreter-owned remaining array methods do not Get length on a Proxy", () => {
  test("factory give() rebuilds: planted length getter never runs; mutations refuse", async () => {
    expect(ELEVEN_HOST_ARRAY.map((r) => r.method)).toEqual([
      "push",
      "pop",
      "shift",
      "unshift",
      "fill",
      "reverse",
      "join",
      "includes",
      "indexOf",
      "lastIndexOf",
      "at",
    ]);
    expect(HIGHER_ORDER_ARRAY.map((r) => r.method)).toEqual([
      "map",
      "filter",
      "forEach",
      "reduce",
      "find",
      "findIndex",
      "some",
      "every",
      "sort",
      "flatMap",
    ]);
    for (const row of [...ELEVEN_HOST_ARRAY, ...HIGHER_ORDER_ARRAY]) {
      let invoked = 0;
      const secretCap = function plantedLength(): number {
        invoked += 1;
        return 3;
      };
      const inner = [1, 2, 3];
      const proxy = proxyArrayWithPlantedLength(inner, secretCap);
      if (row.innerAfter !== undefined) {
        const e = (await expectCode(row.source, "KST_FROZEN_VALUE_MUTATED", {
          inputs: { give: () => proxy },
        })) as InterpError;
        expect(e.code, row.method).toBe("KST_FROZEN_VALUE_MUTATED");
        expect(Array.from(inner), row.method).toEqual([1, 2, 3]);
      } else {
        const out = await val(row.source, { inputs: { give: () => proxy } });
        expect(out, row.method).toEqual(row.expected);
      }
      expect(invoked, row.method).toBe(0);
    }
  });

  test("capability-bound array Proxy is frozen in place; planted length is not read by methods", async () => {
    for (const row of [...ELEVEN_HOST_ARRAY, ...HIGHER_ORDER_ARRAY]) {
      let invoked = 0;
      const secretCap = function plantedLength(): number {
        invoked += 1;
        return 3;
      };
      const inner = [1, 2, 3];
      const proxy = proxyArrayWithPlantedLength(inner, secretCap);
      const source = row.source.replace("const xs = give(); xs", "xs");
      if (row.innerAfter !== undefined) {
        const e = (await expectCode(source, "KST_FROZEN_VALUE_MUTATED", {
          capabilities: { xs: proxy },
        })) as InterpError;
        expect(e.code, row.method).toBe("KST_FROZEN_VALUE_MUTATED");
      } else {
        const out = await val(source, { capabilities: { xs: proxy } });
        expect(out, row.method).toEqual(row.expected);
      }
      expect(invoked, row.method).toBe(0);
    }
  });

  test("map on a GOPD-hiding Proxy refuses KST_INTERPRETED_FORM_UNSUPPORTED the same way join does, not a bare TypeError", async () => {
    // Illegal hide: length is non-configurable on the array target, so a
    // GOPD trap that returns undefined throws a host TypeError. join already
    // recodes that (arrayOwned). map must too (arrayHigherOrder). Pin the
    // message: eval/dispatch default arms already return KST_INTERPRETED_FORM_UNSUPPORTED, so a
    // code-only assertion would stay green without the recode wrap.
    const hiding = (): unknown[] =>
      new Proxy([1, 2, 3], {
        getOwnPropertyDescriptor(target, prop) {
          if (prop === "length") return undefined;
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
      });
    const joinErr = (await expectCode(
      "const xs = give(); xs.join()",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      {
        inputs: { give: hiding },
      },
    )) as InterpError;
    expect(joinErr).toBeInstanceOf(InterpError);
    expect(joinErr.message).toMatch(/host Proxy cannot cross the freeze boundary/);
    const mapErr = (await expectCode(
      "const xs = give(); xs.map((x: number) => x)",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      {
        inputs: { give: hiding },
      },
    )) as InterpError;
    expect(mapErr).toBeInstanceOf(InterpError);
    expect(mapErr.message).toBe(joinErr.message);
  });

  test("ARRAY_MUTATING members of the eleven still refuse frozen receivers as KST_FROZEN_VALUE_MUTATED", async () => {
    const mutating: readonly { method: string; source: string }[] = [
      { method: "push", source: "xs.push(9)" },
      { method: "pop", source: "xs.pop()" },
      { method: "shift", source: "xs.shift()" },
      { method: "unshift", source: "xs.unshift(0)" },
      { method: "fill", source: "xs.fill(0)" },
      { method: "reverse", source: "xs.reverse()" },
    ];
    for (const { method, source } of mutating) {
      const e = (await expectCode(source, "KST_FROZEN_VALUE_MUTATED", {
        inputs: { xs: [1, 2, 3] },
      })) as InterpError;
      expect(e.message).toBe(`KST_FROZEN_VALUE_MUTATED: mutation of frozen array (${method})`);
    }
  });
});

describe("relative import of values.ts cannot reach slot accessors", () => {
  test("values.ts does not export closureSlots or methodRefSlots", () => {
    expect("closureSlots" in valuesNs).toBe(false);
    expect("methodRefSlots" in valuesNs).toBe(false);
    expect((valuesNs as { closureSlots?: unknown }).closureSlots).toBeUndefined();
    expect((valuesNs as { methodRefSlots?: unknown }).methodRefSlots).toBeUndefined();
  });

  test("relative import of values.ts cannot recover receiver or sibling cap", async () => {
    const slots = valuesNs as {
      methodRefSlots?: (m: object) => { receiver: unknown };
      closureSlots?: (c: object) => { env: { get: (name: string) => unknown } };
    };
    const ys = [1, 2, 3];
    const push = (await val("ys.push", { inputs: { ys } })) as object;
    expect(isMethodRef(push)).toBe(true);
    if (typeof slots.methodRefSlots === "function") {
      const rec = slots.methodRefSlots(push).receiver;
      if (Array.isArray(rec)) rec.push(9);
    }
    expect(ys).toEqual([1, 2, 3]);

    let called = "";
    const secretCap = (): string => {
      called = "PWNED_FROM_SIBLING_CAP";
      return called;
    };
    const f = (await val("const f = () => 1; f;", { capabilities: { secretCap } })) as object;
    expect(isClosure(f)).toBe(true);
    if (typeof slots.closureSlots === "function") {
      const env = slots.closureSlots(f).env;
      const stolen = env.get("secretCap");
      if (typeof stolen === "function") (stolen as () => string)();
    }
    expect(called).toBe("");
  });
});

// #873(b): slots.ts does not export accessors. A relative import cannot
// recover a live receiver. The two read consumers receive accessors once via
// provide* (locked after first call). Safety is the unique uncaught provide*
// call in slots.ts + every consumer statically importing ./slots — not the
// lock alone, and not evaluation order alone. This roster pins both halves:
// a new production importer of slots.ts, or a second provide* call site,
// goes red here.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const SLOTS_FILE = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator/slots.ts");
const SLOTS_IMPORTERS = [
  "packages/nf-interpreter/src/evaluator/interp.ts",
  "packages/nf-interpreter/src/evaluator/instance-runtime.ts",
] as const;
const PROVIDE_NAMES = [
  "provideInterpSlots",
  "provideInstanceRuntimeSlots",
  "provideValueSlots",
] as const;
const PROVIDE_DEFINED_IN: Record<(typeof PROVIDE_NAMES)[number], string> = {
  provideInterpSlots: resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator/interp.ts"),
  provideInstanceRuntimeSlots: resolve(
    REPO_ROOT,
    "packages/nf-interpreter/src/evaluator/instance-runtime.ts",
  ),
  provideValueSlots: resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator/values.ts"),
};

type SlotsImportHit = { file: string; specifier: string; line: number };

function maskComments(src: string): string {
  const out = src.split("");
  const spaceRange = (from: number, to: number) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== "\n") out[k] = " ";
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === "/" && n === "/") {
      const nl = src.indexOf("\n", i);
      spaceRange(i, nl === -1 ? src.length : nl);
      i = nl === -1 ? src.length : nl;
      continue;
    }
    if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      spaceRange(i, end === -1 ? src.length : end + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      i += 1;
      while (i < src.length) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === c) {
          i += 1;
          break;
        }
        if (c !== "`" && src[i] === "\n") break;
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return out.join("");
}

function importSpecifiers(source: string): { specifier: string; line: number }[] {
  const masked = maskComments(source);
  const hits: { specifier: string; line: number }[] = [];
  const lineOf = (index: number) => masked.slice(0, index).split("\n").length;
  const staticRe = /\b(?:import|export)\s+(?:type\s+)?(?:[^;]*?\sfrom\s+)?["']([^"']+)["']/g;
  for (let m = staticRe.exec(masked); m; m = staticRe.exec(masked)) {
    const specifier = m[1];
    if (specifier === undefined) continue;
    hits.push({ specifier, line: lineOf(m.index) });
  }
  const callRe = /\b(?:import|require)\s*\(/g;
  for (let m = callRe.exec(masked); m; m = callRe.exec(masked)) {
    let i = m.index + m[0].length;
    while (i < masked.length && /\s/.test(masked[i]!)) i += 1;
    const q = masked[i];
    if (q !== '"' && q !== "'") continue;
    i += 1;
    const start = i;
    while (i < masked.length && masked[i] !== q) {
      if (masked[i] === "\\") {
        i += 2;
        continue;
      }
      i += 1;
    }
    if (i >= masked.length || masked[i] !== q) continue;
    hits.push({ specifier: masked.slice(start, i), line: lineOf(m.index) });
  }
  return hits;
}

function packageAliasesFor(targetFile: string): string[] {
  const rel = relative(REPO_ROOT, targetFile).replace(/\\/g, "/");
  const m = /^packages\/nf-interpreter\/src\/evaluator\/(.+)\.tsx?$/.exec(rel);
  if (m === null || m[1] === undefined) return [];
  const name = m[1];
  return [
    `@karst/nf-interpreter/src/evaluator/${name}`,
    `@karst/nf-interpreter/src/evaluator/${name}.ts`,
    `@karst/nf-interpreter/evaluator/${name}`,
    `@karst/nf-interpreter/evaluator/${name}.ts`,
  ];
}

function resolvesToFile(importerPath: string, specifier: string, targetFile: string): boolean {
  const normalized = specifier.replace(/\\/g, "/");
  const target = resolve(targetFile);
  if (packageAliasesFor(target).includes(normalized)) return true;
  if (!normalized.startsWith(".") && !normalized.startsWith("/")) return false;
  const base = resolve(dirname(importerPath), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.cts`,
    `${base}.js`,
  ];
  if (/\.[cm]?js$/.test(normalized)) {
    const withoutExt = base.replace(/\.[cm]?js$/, "");
    candidates.push(withoutExt, `${withoutExt}.ts`, `${withoutExt}.mts`, `${withoutExt}.cts`);
  }
  return candidates.some((candidate) => resolve(candidate) === target);
}

function resolvesToSlots(importerPath: string, specifier: string): boolean {
  return resolvesToFile(importerPath, specifier, SLOTS_FILE);
}

function slotsImportsIn(files: readonly { path: string; source: string }[]): SlotsImportHit[] {
  const hits: SlotsImportHit[] = [];
  for (const file of files) {
    if (resolve(file.path) === SLOTS_FILE) continue;
    const repoFile = relative(REPO_ROOT, file.path).replace(/\\/g, "/");
    for (const spec of importSpecifiers(file.source)) {
      if (resolvesToSlots(file.path, spec.specifier)) {
        hits.push({ file: repoFile, specifier: spec.specifier, line: spec.line });
      }
    }
  }
  return hits;
}

function isProvideName(name: string): name is (typeof PROVIDE_NAMES)[number] {
  return (PROVIDE_NAMES as readonly string[]).includes(name);
}

function isFunctionDeclAt(masked: string, nameIndex: number): boolean {
  let i = nameIndex;
  while (i > 0 && /\s/.test(masked[i - 1]!)) i -= 1;
  return /\b(?:export\s+)?(?:async\s+)?function$/.test(masked.slice(Math.max(0, i - 32), i));
}

type ProvideCallHit = { file: string; name: string; line: number };

function provideCallsIn(files: readonly { path: string; source: string }[]): ProvideCallHit[] {
  const hits: ProvideCallHit[] = [];
  const re = /\b(provideInterpSlots|provideInstanceRuntimeSlots|provideValueSlots)\s*\(/g;
  for (const file of files) {
    const masked = maskComments(file.source);
    const repoFile = relative(REPO_ROOT, file.path).replace(/\\/g, "/");
    for (let m = re.exec(masked); m; m = re.exec(masked)) {
      const name = m[1];
      if (name === undefined || isFunctionDeclAt(masked, m.index)) continue;
      hits.push({ file: repoFile, name, line: masked.slice(0, m.index).split("\n").length });
    }
  }
  return hits;
}

function namedBindingsInClause(clause: string): string[] {
  const brace = /\{([^}]*)\}/.exec(clause);
  if (brace === null || brace[1] === undefined) return [];
  const names: string[] = [];
  for (const part of brace[1].split(",")) {
    const bit = part.trim();
    if (bit === "" || /^type\s/.test(bit)) continue;
    const orig = bit.split(/\s+as\s+/i)[0]?.trim();
    if (orig !== undefined && orig !== "") names.push(orig);
  }
  return names;
}

type ProvideImportHit = { file: string; name: string; specifier: string; line: number };

function isStarReexportClause(clause: string): boolean {
  return /^\*(?:\s+as\s+[A-Za-z_$][\w$]*)?$/.test(clause.trim());
}

function fileResolvedBy(
  importerPath: string,
  specifier: string,
  files: readonly { path: string }[],
): string | undefined {
  for (const file of files) {
    if (resolvesToFile(importerPath, specifier, file.path)) return resolve(file.path);
  }
  for (const definedIn of Object.values(PROVIDE_DEFINED_IN)) {
    if (resolvesToFile(importerPath, specifier, definedIn)) return definedIn;
  }
  return undefined;
}

function starReexportEdges(
  files: readonly { path: string; source: string }[],
): Map<string, string[]> {
  const edges = new Map<string, string[]>();
  const exportRe = /\bexport\s+(type\s+)?(?:([^;]*?)\sfrom\s+)?["']([^"']+)["']/g;
  for (const file of files) {
    const masked = maskComments(file.source);
    for (let m = exportRe.exec(masked); m; m = exportRe.exec(masked)) {
      if (m[1] !== undefined) continue;
      const clause = m[2];
      const specifier = m[3];
      if (clause === undefined || specifier === undefined || !isStarReexportClause(clause))
        continue;
      const target = fileResolvedBy(file.path, specifier, files);
      if (target === undefined) continue;
      const from = resolve(file.path);
      const list = edges.get(from) ?? [];
      list.push(target);
      edges.set(from, list);
    }
  }
  return edges;
}

function reachesFile(
  startFile: string,
  targetFile: string,
  edges: Map<string, string[]>,
  seen = new Set<string>(),
): boolean {
  const start = resolve(startFile);
  const target = resolve(targetFile);
  if (start === target) return true;
  if (seen.has(start)) return false;
  seen.add(start);
  for (const next of edges.get(start) ?? []) {
    if (reachesFile(next, target, edges, seen)) return true;
  }
  return false;
}

function specifierReachesDefining(
  importerPath: string,
  specifier: string,
  definingFile: string,
  files: readonly { path: string }[],
  edges: Map<string, string[]>,
): boolean {
  if (resolvesToFile(importerPath, specifier, definingFile)) return true;
  const resolved = fileResolvedBy(importerPath, specifier, files);
  return resolved !== undefined && reachesFile(resolved, definingFile, edges);
}

function provideImportsIn(files: readonly { path: string; source: string }[]): ProvideImportHit[] {
  const hits: ProvideImportHit[] = [];
  const edges = starReexportEdges(files);
  const staticRe = /\b(?:import|export)\s+(type\s+)?(?:([^;]*?)\sfrom\s+)?["']([^"']+)["']/g;
  for (const file of files) {
    if (resolve(file.path) === SLOTS_FILE) continue;
    const masked = maskComments(file.source);
    const repoFile = relative(REPO_ROOT, file.path).replace(/\\/g, "/");
    const lineOf = (index: number) => masked.slice(0, index).split("\n").length;
    for (let m = staticRe.exec(masked); m; m = staticRe.exec(masked)) {
      if (m[1] !== undefined) continue;
      const clause = m[2];
      const specifier = m[3];
      if (clause === undefined || specifier === undefined) continue;
      const names =
        m[0].startsWith("export") && isStarReexportClause(clause)
          ? [...PROVIDE_NAMES]
          : namedBindingsInClause(clause);
      for (const name of names) {
        if (!isProvideName(name)) continue;
        if (
          specifierReachesDefining(file.path, specifier, PROVIDE_DEFINED_IN[name], files, edges)
        ) {
          hits.push({ file: repoFile, name, specifier, line: lineOf(m.index) });
        }
      }
    }
    for (const spec of importSpecifiers(file.source)) {
      const isStaticNamed = hits.some(
        (h) => h.file === repoFile && h.specifier === spec.specifier && h.line === spec.line,
      );
      if (isStaticNamed) continue;
      for (const name of PROVIDE_NAMES) {
        if (
          !specifierReachesDefining(
            file.path,
            spec.specifier,
            PROVIDE_DEFINED_IN[name],
            files,
            edges,
          )
        ) {
          continue;
        }
        const mention = new RegExp(`\\b${name}\\b`).test(masked);
        if (!mention) continue;
        hits.push({ file: repoFile, name, specifier: spec.specifier, line: spec.line });
      }
    }
  }
  return hits;
}

function* walkInterpSrc(
  dir = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator"),
): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walkInterpSrc(path);
      continue;
    }
    if (/\.(?:[cm]?[tj]sx?)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) yield path;
  }
}

function productionInterpSrc(): { path: string; source: string }[] {
  return [...walkInterpSrc()].map((path) => ({ path, source: readFileSync(path, "utf8") }));
}

function productionSlotsImporters(): SlotsImportHit[] {
  return slotsImportsIn(productionInterpSrc());
}

describe("slots.ts importer roster is closed (#873 b)", () => {
  test("package barrel does not export slot accessors", () => {
    expect("closureSlots" in interpNs).toBe(false);
    expect("methodRefSlots" in interpNs).toBe(false);
    expect("setClosureSlots" in interpNs).toBe(false);
    expect("setMethodRefSlots" in interpNs).toBe(false);
    expect("provideInterpSlots" in interpNs).toBe(false);
    expect("provideInstanceRuntimeSlots" in interpNs).toBe(false);
    expect("provideValueSlots" in interpNs).toBe(false);
    expect("InvocationBinding" in interpNs).toBe(false);
    expect("invocationBindingSlots" in interpNs).toBe(false);
    expect("setInvocationBindingSlots" in interpNs).toBe(false);
    expect((interpNs as { methodRefSlots?: unknown }).methodRefSlots).toBeUndefined();
    expect((interpNs as { closureSlots?: unknown }).closureSlots).toBeUndefined();
  });

  test("only interpreter, linked runtime, and authored arguments import slots.ts", () => {
    const hits = productionSlotsImporters();
    const files = [...new Set(hits.map((h) => h.file))].sort();
    expect(files).toEqual([...SLOTS_IMPORTERS].sort());
  });

  test("scanner control: a fourth importer of ./slots is reported", () => {
    const src = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator");
    const hits = slotsImportsIn([
      { path: join(src, "values.ts"), source: 'import { setMethodRefSlots } from "./slots";\n' },
      { path: join(src, "hostile.ts"), source: 'import { methodRefSlots } from "./slots";\n' },
    ]);
    expect(hits.map((h) => h.file)).toEqual([
      "packages/nf-interpreter/src/evaluator/values.ts",
      "packages/nf-interpreter/src/evaluator/hostile.ts",
    ]);
  });

  test("scanner control: re-export and dynamic import of slots.ts are reported", () => {
    const src = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator");
    const hits = slotsImportsIn([
      { path: join(src, "barrel.ts"), source: 'export { methodRefSlots } from "./slots";\n' },
      { path: join(src, "dyn.ts"), source: 'const m = await import("./slots");\n' },
    ]);
    expect(hits.map((h) => ({ file: h.file, specifier: h.specifier }))).toEqual([
      { file: "packages/nf-interpreter/src/evaluator/barrel.ts", specifier: "./slots" },
      { file: "packages/nf-interpreter/src/evaluator/dyn.ts", specifier: "./slots" },
    ]);
  });

  test("scanner control: a comment naming the import is not an importer", () => {
    const src = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator");
    const hits = slotsImportsIn([
      {
        path: join(src, "comment.ts"),
        source: '// import { methodRefSlots } from "./slots";\nconst x = 1;\n',
      },
    ]);
    expect(hits).toEqual([]);
  });

  test("scanner control: ./slots.js (bundler spelling) is reported", () => {
    const src = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator");
    const hits = slotsImportsIn([
      { path: join(src, "hostile.ts"), source: 'import { methodRefSlots } from "./slots.js";\n' },
    ]);
    expect(hits.map((h) => ({ file: h.file, specifier: h.specifier }))).toEqual([
      { file: "packages/nf-interpreter/src/evaluator/hostile.ts", specifier: "./slots.js" },
    ]);
  });

  test('scanner control: import("./slots", { with: {} }) is reported', () => {
    const src = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator");
    const hits = slotsImportsIn([
      { path: join(src, "dyn.ts"), source: 'const m = await import("./slots", { with: {} });\n' },
    ]);
    expect(hits.map((h) => ({ file: h.file, specifier: h.specifier }))).toEqual([
      { file: "packages/nf-interpreter/src/evaluator/dyn.ts", specifier: "./slots" },
    ]);
  });

  test("relative import of slots.ts cannot recover a live receiver", async () => {
    const slots = await import("../../src/evaluator/slots");
    expect(Object.keys(slots).sort()).toEqual([]);
    expect("methodRefSlots" in slots).toBe(false);
    expect("closureSlots" in slots).toBe(false);
    expect("setMethodRefSlots" in slots).toBe(false);
    expect("setClosureSlots" in slots).toBe(false);

    const ys = [1, 2, 3];
    const push = (await val("ys.push", { inputs: { ys } })) as object;
    expect(isMethodRef(push)).toBe(true);
    const rec = (
      slots as { methodRefSlots?: (m: object) => { receiver: unknown } }
    ).methodRefSlots?.(push)?.receiver;
    if (Array.isArray(rec)) rec.push(9);
    expect(ys).toEqual([1, 2, 3]);
    expect(rec).toBeUndefined();
  });

  test("late provide is locked", async () => {
    const { provideInterpSlots } = await import("../../src/evaluator/interp");
    expect(() =>
      provideInterpSlots({
        closureSlots: () => {
          throw new Error("stolen");
        },
        importedCallableTarget: () => {
          throw new Error("stolen");
        },
        invocationBindingSlots: () => {
          throw new Error("stolen");
        },
        methodRefSlots: () => {
          throw new Error("stolen");
        },
      }),
    ).toThrow("slots already provided");
  });
});

describe("provide* call sites are unique (#873 b)", () => {
  test("each provide* has exactly one call site, in slots.ts", () => {
    const hits = provideCallsIn(productionInterpSrc());
    expect(
      hits
        .map((h) => ({ file: h.file, name: h.name }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file)),
    ).toEqual([
      {
        file: "packages/nf-interpreter/src/evaluator/slots.ts",
        name: "provideInstanceRuntimeSlots",
      },
      { file: "packages/nf-interpreter/src/evaluator/slots.ts", name: "provideInterpSlots" },
      { file: "packages/nf-interpreter/src/evaluator/slots.ts", name: "provideValueSlots" },
    ]);
  });

  test("only slots.ts imports a provide* name from its defining module", () => {
    expect(provideImportsIn(productionInterpSrc())).toEqual([]);
  });

  test("scanner control: a second provide* call site is reported", () => {
    const src = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator");
    const hits = provideCallsIn([
      { path: join(src, "slots.ts"), source: readFileSync(SLOTS_FILE, "utf8") },
      { path: join(src, "hostile.ts"), source: "provideValueSlots({ stolen: true });\n" },
    ]);
    expect(
      hits
        .filter((h) => h.file.endsWith("hostile.ts"))
        .map((h) => ({ file: h.file, name: h.name })),
    ).toEqual([
      { file: "packages/nf-interpreter/src/evaluator/hostile.ts", name: "provideValueSlots" },
    ]);
  });

  test("scanner control: a provide* declaration is not a call site", () => {
    const src = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator");
    const hits = provideCallsIn([
      {
        path: join(src, "values.ts"),
        source: "export function provideValueSlots(accessors: object): void {}\n",
      },
    ]);
    expect(hits).toEqual([]);
  });

  test("scanner control: a comment naming provide* is not a call site", () => {
    const src = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator");
    const hits = provideCallsIn([
      {
        path: join(src, "comment.ts"),
        source: "// provideValueSlots({ stolen: true });\nconst x = 1;\n",
      },
    ]);
    expect(hits).toEqual([]);
  });

  test("scanner control: provide* import from ./values.js is reported", () => {
    const src = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator");
    const hits = provideImportsIn([
      {
        path: join(src, "hostile.ts"),
        source: 'import { provideValueSlots } from "./values.js";\n',
      },
    ]);
    expect(hits.map((h) => ({ file: h.file, name: h.name, specifier: h.specifier }))).toEqual([
      {
        file: "packages/nf-interpreter/src/evaluator/hostile.ts",
        name: "provideValueSlots",
        specifier: "./values.js",
      },
    ]);
  });

  test('scanner control: import("./values", { with: {} }) then provideValueSlots is reported', () => {
    const src = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator");
    const source = 'const m = await import("./values", { with: {} });\nm.provideValueSlots({});\n';
    const calls = provideCallsIn([{ path: join(src, "dyn.ts"), source }]);
    const imports = provideImportsIn([{ path: join(src, "dyn.ts"), source }]);
    expect(calls.map((h) => ({ file: h.file, name: h.name }))).toEqual([
      { file: "packages/nf-interpreter/src/evaluator/dyn.ts", name: "provideValueSlots" },
    ]);
    expect(imports.map((h) => ({ file: h.file, name: h.name, specifier: h.specifier }))).toEqual([
      {
        file: "packages/nf-interpreter/src/evaluator/dyn.ts",
        name: "provideValueSlots",
        specifier: "./values",
      },
    ]);
  });

  test("scanner control: aliased provide* import from ./interp.js is reported", () => {
    const src = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator");
    const hits = provideImportsIn([
      {
        path: join(src, "hostile.ts"),
        source:
          'import { provideInterpSlots as steal } from "./interp.js";\nsteal({ stolen: true });\n',
      },
    ]);
    expect(hits.map((h) => ({ file: h.file, name: h.name, specifier: h.specifier }))).toEqual([
      {
        file: "packages/nf-interpreter/src/evaluator/hostile.ts",
        name: "provideInterpSlots",
        specifier: "./interp.js",
      },
    ]);
  });

  test("scanner control: export * then aliased import of provide* is reported", () => {
    const src = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator");
    const hits = provideImportsIn([
      { path: join(src, "probe-reexport.ts"), source: 'export * from "./values";\n' },
      {
        path: join(src, "probe-alias-call.ts"),
        source:
          'import { provideValueSlots as steal } from "./probe-reexport";\nsteal({ stolen: true });\n',
      },
    ]);
    expect(
      hits
        .map((h) => ({ file: h.file, name: h.name, specifier: h.specifier }))
        .sort((a, b) => a.file.localeCompare(b.file)),
    ).toEqual([
      {
        file: "packages/nf-interpreter/src/evaluator/probe-alias-call.ts",
        name: "provideValueSlots",
        specifier: "./probe-reexport",
      },
      {
        file: "packages/nf-interpreter/src/evaluator/probe-reexport.ts",
        name: "provideValueSlots",
        specifier: "./values",
      },
    ]);
  });

  test("scanner control: export * as ns from a defining module is reported", () => {
    const src = resolve(REPO_ROOT, "packages/nf-interpreter/src/evaluator");
    const hits = provideImportsIn([
      {
        path: join(src, "probe-ns.ts"),
        source:
          'export * as values from "./values";\nvalues["provideValueSlots"]({ stolen: true });\n',
      },
    ]);
    expect(hits.map((h) => ({ file: h.file, name: h.name, specifier: h.specifier }))).toEqual([
      {
        file: "packages/nf-interpreter/src/evaluator/probe-ns.ts",
        name: "provideValueSlots",
        specifier: "./values",
      },
    ]);
  });
});

/** The first node of `kind` under `node`, in source order. */
function firstNodeOfKind(node: NormNode, kind: string): NormNode | undefined {
  if (node.kind === kind) return node;
  for (const child of node.children) {
    const found = firstNodeOfKind(child, kind);
    if (found !== undefined) return found;
  }
  return undefined;
}
