import { describe, expect, it } from "vitest";
import { rebuildIn } from "../../src/evaluator/freeze";
import { callStrictDataGrant, copyStrictCrossingData } from "../../src/evaluator/strict-data";
import { mintAuthoredMap, mintAuthoredSet } from "../../src/evaluator/values";
import { relaxedHarness } from "./relaxed-harness";

describe("strict grant data crossings", () => {
  it("refuses executable values anywhere in copied property and collection graphs", () => {
    const callable = () => 1;
    for (const value of [
      { [Symbol("callback")]: callable },
      mintAuthoredSet([callable]),
      mintAuthoredMap([[callable, 1]]),
      mintAuthoredMap([["nested", { [Symbol("callback")]: callable }]]),
    ]) {
      expect(() => copyStrictCrossingData(value)).toThrow(/KST_RELAXED_VALUE_AT_STRICT_CROSSING/);
    }
  });

  it("copies symbol-keyed ordinary data without freezing the host graph", () => {
    const key = Symbol("data");
    const host = { [key]: { count: 1 } };
    const copy = copyStrictCrossingData(host);
    expect(copy[key]).toEqual({ count: 1 });
    expect(copy[key]).not.toBe(host[key]);
    expect(Object.isFrozen(copy[key])).toBe(true);
    expect(Object.isFrozen(host[key])).toBe(false);
  });
});

const RELAXED_CLASSES = `
  export class Point { x = 1; y = 2; }
  export class Box { w = 2; h = 3; get area() { return this.w * this.h; } }
  export class HttpError extends Error {
    status: number;
    constructor(message: string, status: number) { super(message); this.status = status; }
  }
  export class Button { n = 0; onClick = () => this.n++; }
  export function point() { return new Point(); }
  export function box() { return new Box(); }
  export function httpError() { return new HttpError("down", 503); }
  export function button() { return new Button(); }
  export function pointClass() { return Point; }
`;

/** A class as compiled ESM delivers it: a plain host class. */
class CompiledBox {
  w = 2;
  h = 3;
  get area(): number {
    return this.w * this.h;
  }
}
class CompiledHttpError extends Error {
  status = 503;
}
class CompiledCounter {
  n = 1;
  increment(): number {
    return ++this.n;
  }
}

/** The value as a strict call grant's result, then as its argument. */
function throughGrant(value: unknown): void {
  callStrictDataGrant(() => value, []);
  callStrictDataGrant(() => undefined, [value]);
}

describe("class instances at a strict call grant", () => {
  it("refuses relaxed class instances with KST_CLASS_INSTANCE_AT_STRICT_CROSSING, before an own accessor", async () => {
    const harness = await relaxedHarness(RELAXED_CLASSES, {});
    for (const entry of ["point", "box", "httpError", "button"]) {
      const instance = harness.invoke(entry);
      expect(() => callStrictDataGrant(() => instance, []), entry).toThrow(
        /^KST_CLASS_INSTANCE_AT_STRICT_CROSSING: an instance of class '(Point|Box|HttpError|Button)'/,
      );
      expect(() => callStrictDataGrant(() => undefined, [instance]), entry).toThrow(
        /KST_CLASS_INSTANCE_AT_STRICT_CROSSING/,
      );
    }
  });

  it("refuses a minted constructor with KST_RELAXED_VALUE_AT_STRICT_CROSSING", async () => {
    const harness = await relaxedHarness(RELAXED_CLASSES, {});
    const Point = harness.invoke("pointClass");
    expect(() => throughGrant(Point)).toThrow(/KST_RELAXED_VALUE_AT_STRICT_CROSSING/);
  });

  it("refuses a compiled instance whose prototype defines an accessor with KST_CLASS_INSTANCE_AT_STRICT_CROSSING", () => {
    expect(() => throughGrant(new CompiledBox())).toThrow(
      /^KST_CLASS_INSTANCE_AT_STRICT_CROSSING: prototype accessor 'area' of class 'CompiledBox'/,
    );
    expect(() => rebuildIn(new CompiledBox())).toThrow(/KST_CLASS_INSTANCE_AT_STRICT_CROSSING/);
    const nested = { rows: [{ box: new CompiledBox() }] };
    expect(() => throughGrant(nested)).toThrow(/KST_CLASS_INSTANCE_AT_STRICT_CROSSING/);
  });

  it("refuses a getter-free compiled Error subclass on its own stack accessor", () => {
    // The strict data adapter refuses an own accessor (KST_RELAXED_VALUE_AT_STRICT_CROSSING); the rebuild alone, KST_INTERPRETED_FORM_UNSUPPORTED.
    expect(() => throughGrant(new CompiledHttpError("down"))).toThrow(
      /^KST_RELAXED_VALUE_AT_STRICT_CROSSING: live accessor/,
    );
    expect(() => rebuildIn(new CompiledHttpError("down"))).toThrow(
      /^KST_INTERPRETED_FORM_UNSUPPORTED: own accessor 'stack'/,
    );
  });

  it("copies a compiled instance of methods and data as its own data", () => {
    const counter = new CompiledCounter();
    const copy = callStrictDataGrant(() => counter, []) as { n: number };
    expect(copy).toEqual({ n: 1 });
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect(Object.isFrozen(copy)).toBe(true);
  });

  it("refuses a Proxy whose getPrototypeOf trap throws with a coded refusal", () => {
    const hostile = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error("trap");
        },
      },
    );
    expect(() => rebuildIn(hostile)).toThrow(/^KST_INTERPRETED_FORM_UNSUPPORTED: host Proxy/);
    expect(() => throughGrant(hostile)).toThrow(/^KST_RELAXED_VALUE_AT_STRICT_CROSSING/);
  });
});
