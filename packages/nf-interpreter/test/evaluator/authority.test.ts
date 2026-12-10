/**
 * Authority suite: no ambient authority in the executor — nothing exists to be reached beyond injected handles; capability
 * calls are the only external effect and carry the 25-step charge.
 * Sandbox-integrity cases (prototype escape hatches) ride along here.
 */
import { describe, expect, test } from "vitest";

import { callClosure, compileFnClosure, FuelMeter, Interpreter } from "../../src/evaluator/index";
import { expectCode, nf, run, val } from "./helpers";

describe("no ambient authority (nothing else exists to be reached)", () => {
  test.each([
    "globalThis",
    "window",
    "document",
    "console",
    "Promise",
    "Function",
    "eval",
    "Proxy",
    "Reflect",
    "Symbol",
    "RegExp",
    "fetch",
    "process",
    "require",
    "setTimeout",
    "structuredClone",
  ])("%s is unbound (KST_UNBOUND_IDENTIFIER_AT_RUNTIME)", async (name) => {
    await expectCode(`${name};`, "KST_UNBOUND_IDENTIFIER_AT_RUNTIME");
  });

  test("randomness is absent; the clock is an injected reading, never ambient", async () => {
    // A native member the tier lacks refuses at the read, so `catch` cannot hide it.
    for (const source of [
      "typeof Math.random",
      "Math.random()",
      'try { Math.random(); } catch (e) { "caught"; }',
    ]) {
      const refused = (await expectCode(source, "KST_INTERPRETED_FORM_UNSUPPORTED")) as {
        message?: string;
      };
      expect(refused.message).toMatch(/Math\.random is not available on the interpreted tier/);
    }
    // Default helper is budgetKind handler with no reading: host forgot nowMs.
    const missing = (await expectCode("Date.now()", "KST_INTERPRETER_EVALUATION_INVALID")) as {
      message?: string;
    };
    expect(missing.message).toMatch(/finite recorded reading/);
    const shared = (await expectCode("Date.now()", "KST_CLOCK_UNAVAILABLE", {
      budgetKind: "memo",
    })) as {
      message?: string;
    };
    expect(shared.message).toMatch(/no clock/);
  });

  test("compileFnClosure refuses nowMs — a compile clock cannot bake into a memo body", async () => {
    const module = await nf("const t = Date.now(); const f = () => t; f;");
    try {
      compileFnClosure(module, { nowMs: 123 });
      throw new Error("expected compileFnClosure to refuse nowMs");
    } catch (err) {
      const e = err as { code?: string; message?: string };
      expect(e.code).toBe("KST_CLOCK_UNAVAILABLE");
      expect(e.message).toMatch(/no clock/);
    }
    const pure = compileFnClosure(await nf("const f = () => 7; f;"));
    expect(callClosure(pure, [], { budgetKind: "memo" }).value).toBe(7);
  });

  test("stdlib is present but frozen — cannot be repurposed as a channel", async () => {
    await expectCode("Math.floor = (x: number) => x;", "KST_FROZEN_VALUE_MUTATED");
    await expectCode("JSON.stringify = () => '';", "KST_FROZEN_VALUE_MUTATED");
  });
});

describe("prototype escape hatches are closed", () => {
  test.each([
    ["({}).constructor", "member"],
    ['"".constructor', "member"],
    ["[].constructor", "member"],
    ["(() => 1).constructor", "member"],
    ["({}).__proto__", "member"],
    ['({})["constructor"]', "index"],
    ['({})["__proto__"]', "index"],
    ['const k = "__proto" + "__"; ({})[k]', "computed index"],
    ["Math.constructor", "member"],
  ])("%s is refused (KST_PROTOTYPE_MEMBER_AT_RUNTIME)", async (expr) => {
    await expectCode(`${expr};`, "KST_PROTOTYPE_MEMBER_AT_RUNTIME");
  });

  test("prototype pollution via write is refused", async () => {
    await expectCode(
      'const o = {}; o["__proto__"] = { evil: 1 };',
      "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    );
    await expectCode("const o = {}; o.constructor = 1;", "KST_PROTOTYPE_MEMBER_AT_RUNTIME");
  });

  test("closures expose no properties: Function.prototype members refuse at the read", async () => {
    await expectCode("const f = () => 1; typeof f.call", "KST_INTERPRETED_FORM_UNSUPPORTED");
    await expectCode("const f = () => 1; typeof f.apply", "KST_INTERPRETED_FORM_UNSUPPORTED");
    await expectCode("const f = () => 1; typeof f.bind", "KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(await val("const f = () => 1; typeof f.other")).toBe("undefined");
  });

  // Control: readProperty must not drop Object.hasOwn globally. If it
  // walked the prototype, `({}).toString()` would succeed as a host call.
  // A prototype member the tier lacks refuses at the read, even inside `try`.
  test("({}).toString and friends stay unreachable — no prototype walk", async () => {
    await expectCode("typeof ({}).toString", "KST_INTERPRETED_FORM_UNSUPPORTED");
    await expectCode("typeof ({}).valueOf", "KST_INTERPRETED_FORM_UNSUPPORTED");
    await expectCode("typeof ({}).hasOwnProperty", "KST_INTERPRETED_FORM_UNSUPPORTED");
    await expectCode("typeof [].toString", "KST_INTERPRETED_FORM_UNSUPPORTED");
    await expectCode("({}).toString()", "KST_INTERPRETED_FORM_UNSUPPORTED");
    await expectCode("({}).valueOf()", "KST_INTERPRETED_FORM_UNSUPPORTED");
    const refused = (await expectCode(
      'try { ({}).toString(); } catch (e) { "caught"; }',
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as { message?: string };
    expect(refused.message).toMatch(/Object\.prototype\.toString is not available/);
  });

  // Live-[[Get]] is branded-membrane only. A freeze-admitted host Proxy
  // whose target is Object.create(null) has a null prototype and is not a
  // membrane — the 596a13eb4 heuristic fired its get trap (bisected).
  test("named miss on a freeze-admitted null-proto Proxy input does not fire get", async () => {
    const leaked = { secret: 1 };
    const hits = { n: 0 };
    const rec = new Proxy(Object.create(null) as object, {
      get(_t, key) {
        // Freeze's host-exotic probe does Get(@@toStringTag). Count only the
        // authored named miss — that is the hole 596a13eb4 opened.
        if (key === "missing") hits.n += 1;
        return leaked;
      },
    });
    const result = await run("rec.missing", { inputs: { rec } });
    expect(result.value).toBeUndefined();
    expect(hits.n).toBe(0);
    // The boundary no longer seals a host object in place, it rebuilds. So the host
    // Proxy is left extensible and unfrozen — the seal that matters is on the interpreter's own
    // copy, and the KST_INTERPRETED_FORM_UNSUPPORTED below is what proves it. This assertion was `true` before the boundary rebuilt inputs;
    // flipping it is the rebuild, not a weakening.
    expect(Object.isFrozen(rec)).toBe(false);
    expect(Object.isFrozen(leaked)).toBe(false);
    await expectCode("rec.missing.secret = 99", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { rec },
    });
    expect(leaked.secret).toBe(1);
  });

  test("named miss on a null-proto Proxy callClosure arg does not fire get", async () => {
    const leaked = { secret: 1 };
    const hits = { n: 0 };
    const rec = new Proxy(Object.create(null) as object, {
      get(_t, key) {
        if (key === "missing") hits.n += 1;
        return leaked;
      },
    });
    const fn = compileFnClosure(
      await nf("const f = (rec: { missing: { secret: number } }) => rec.missing; f;"),
    );
    const result = callClosure(fn, [rec], { budgetKind: "handler" });
    expect(result.value).toBeUndefined();
    expect(hits.n).toBe(0);
    expect(Object.isFrozen(leaked)).toBe(false);
    const writer = compileFnClosure(
      await nf(
        "const f = (rec: { missing: { secret: number } }) => { rec.missing.secret = 99; return rec.missing.secret; }; f;",
      ),
    );
    let code: string | undefined;
    try {
      callClosure(writer, [rec], { budgetKind: "handler" });
    } catch (e) {
      code = (e as { code?: string }).code;
    }
    expect(code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(leaked.secret).toBe(1);
  });

  test("null-proto Proxy forwarding to {} does not re-open prototype reach", async () => {
    const hidden = {};
    const rec = new Proxy(Object.create(null) as object, {
      get(_t, key) {
        return Reflect.get(hidden, key);
      },
    });
    // The input lands on a plain copy: `toString` is a gap read, refused, never forwarded.
    await expectCode("typeof rec.toString", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { rec },
    });
    await expectCode("rec.toString()", "KST_INTERPRETED_FORM_UNSUPPORTED", { inputs: { rec } });
  });

  test("host function reachable only through a null-proto get trap cannot be obtained or called", async () => {
    const hostfn = (): string => "leaked";
    const rec = new Proxy(Object.create(null) as object, {
      get() {
        return hostfn;
      },
    });
    expect(await val("typeof rec.hostfn", { inputs: { rec } })).toBe("undefined");
    await expectCode("rec.hostfn()", "KST_INTERPRETED_FORM_UNSUPPORTED", { inputs: { rec } });
  });
});

describe("capabilities are injected, never discovered", () => {
  test("invocation frame state already survives direct helpers and stdlib callbacks", async () => {
    const meter = new FuelMeter(100_000);
    const seen: number[] = [];
    const observe = (reading: number): void => {
      seen.push(reading);
    };
    // The capability is read once at module scope: a free read inside a function body is
    // unbound outside injected-only code (#1243).
    const root = await nf(`
      const sink = observe;
      function direct() { sink(Date.now()); }
      function throughValue(callback: () => void) { callback(); }
      direct();
      throughValue(() => sink(Date.now()));
      [1].forEach(() => sink(Date.now()));
    `);

    new Interpreter().run(root, {
      meter,
      nowMs: 1234,
      capabilities: { observe },
    });

    expect(seen).toEqual([1234, 1234, 1234]);
    expect(meter.used).toBeGreaterThan(0);
  });

  test("a capability handle works only when injected", async () => {
    const capabilities = { notify: (msg: string) => `sent:${msg}` };
    expect(await val('notify("hi")', { capabilities })).toBe("sent:hi");
    await expectCode('notify("hi")', "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"); // same code, no injection
  });

  test("member-path capabilities (Cap.service.invoke shape)", async () => {
    const calls: string[] = [];
    const capabilities = {
      Cap: {
        service: {
          invoke: (id: string) => {
            calls.push(id);
            return true;
          },
        },
      },
    };
    expect(await val('Cap.service.invoke("t1")', { capabilities })).toBe(true);
    expect(calls).toEqual(["t1"]);
  });

  test("capability values passed through closures stay capabilities (charge-wise)", async () => {
    const capabilities = { cap: { ping: () => 1 } };
    // Laundering through a closure must not lose the capability charge:
    // direct: Module 1 + ExprStmt 1 + Member 1 + Ident 1 + cap 25 = 29
    const direct = await val("cap.ping()", { capabilities });
    const laundered = await val("const call = (f: () => number) => f(); call(cap.ping)", {
      capabilities,
    });
    expect(direct).toBe(1);
    expect(laundered).toBe(1);
  });

  test("no capability value ⇒ no effect: pure code cannot reach the host", async () => {
    // The only host functions visible without injection are the frozen deterministic stdlib.
    expect(await val("Object.keys({ a: 1 }).length")).toBe(1);
    await expectCode("({}).constructor;", "KST_PROTOTYPE_MEMBER_AT_RUNTIME");
  });

  test("arguments crossing into a capability are the interpreter's values (host sees frozen data)", async () => {
    let received: unknown;
    const capabilities = {
      sink: (v: unknown) => {
        received = v;
        return null;
      },
    };
    await val("sink({ a: [1, 2] })", { capabilities });
    expect(received).toEqual({ a: [1, 2] });
    expect(Object.isFrozen(received)).toBe(true);
  });
});
