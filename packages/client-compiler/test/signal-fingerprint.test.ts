import { parseSync, traverse, types as t } from "@babel/core";
import { describe, expect, it } from "vitest";

import {
  SIGNAL_STATE_FINGERPRINT_DOMAIN,
  signalStateFingerprint,
  signalStateShapeText,
} from "../src/compile/signal-fingerprint";

/** The first `createSignal(...)` call in a source snippet. */
function firstSignalCall(source: string): t.CallExpression {
  const ast = parseSync(source, {
    babelrc: false,
    configFile: false,
    filename: "signal-fingerprint-probe.ts",
    parserOpts: { sourceType: "module", plugins: ["typescript"] },
  });
  if (ast === null) throw new Error("signal-fingerprint test snippet did not parse");
  let found: t.CallExpression | undefined;
  traverse(ast, {
    CallExpression(path) {
      if (found !== undefined) return;
      const callee = path.node.callee;
      if (t.isIdentifier(callee) && callee.name === "createSignal") found = path.node;
    },
  });
  if (found === undefined)
    throw new Error("signal-fingerprint test snippet has no createSignal call");
  return found;
}

function shapeOf(source: string): string | null {
  return signalStateShapeText(firstSignalCall(source));
}

function fingerprintOf(source: string): `b3:${string}` | null {
  return signalStateFingerprint(firstSignalCall(source));
}

describe("signalStateShapeText Rule A: explicit type argument", () => {
  it("reads primitive keyword types", () => {
    expect(shapeOf("createSignal<string>()")).toBe("string");
    expect(shapeOf("createSignal<number>(0)")).toBe("number");
    expect(shapeOf("createSignal<boolean>(false)")).toBe("boolean");
    expect(shapeOf("createSignal<bigint>(1n)")).toBe("bigint");
    expect(shapeOf("createSignal<null>(null)")).toBe("null");
    expect(shapeOf("createSignal<undefined>()")).toBe("undefined");
  });

  it("keeps literal types exact, including negative numbers and no-substitution templates", () => {
    expect(shapeOf('createSignal<"foo">("foo")')).toBe('"foo"');
    expect(shapeOf("createSignal<5>(5)")).toBe("5");
    expect(shapeOf("createSignal<-5>(-5)")).toBe("-5");
    expect(shapeOf("createSignal<true>(true)")).toBe("true");
    expect(shapeOf("createSignal<5n>(5n)")).toBe("5n");
    expect(shapeOf("createSignal<-5n>(-5n)")).toBe("-5n");
    expect(shapeOf("createSignal<`foo`>(`foo`)")).toBe('"foo"');
  });

  it("reads arrays and readonly arrays as the same shape", () => {
    expect(shapeOf("createSignal<number[]>([])")).toBe("number[]");
    expect(shapeOf("createSignal<readonly number[]>([])")).toBe("number[]");
  });

  it("reads tuples of qualifying members", () => {
    expect(shapeOf("createSignal<[string, number]>(['', 0])")).toBe("[string, number]");
    expect(shapeOf("createSignal<readonly [string, number]>(['', 0])")).toBe("[string, number]");
    expect(shapeOf("createSignal<[]>([])")).toBe("[]");
  });

  it("sorts and dedupes union members, dropping redundant parentheses", () => {
    expect(shapeOf("createSignal<string | null>(null)")).toBe(
      shapeOf("createSignal<null | string>('x')"),
    );
    expect(shapeOf("createSignal<(string | number)>(1)")).toBe(
      shapeOf("createSignal<number | string>(1)"),
    );
    expect(shapeOf("createSignal<string | string>('')")).toBe("string");
  });

  it("sorts object type literal members by key and keeps optional/readonly markers", () => {
    expect(
      shapeOf("createSignal<{ b: number; a?: string; readonly c: boolean }>({} as never)"),
    ).toBe("{ a?: string; b: number; readonly c: boolean }");
    expect(shapeOf('createSignal<{ "a-b": string }>({} as never)')).toBe('{ "a-b": string }');
  });

  it("fails closed for any construct outside the allow-list, even with a literal initializer", () => {
    expect(shapeOf("createSignal<Foo>(0)")).toBeNull();
    expect(shapeOf("createSignal<Array<number>>([])")).toBeNull();
    expect(shapeOf("createSignal<Date>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<any>(0)")).toBeNull();
    expect(shapeOf("createSignal<unknown>(0)")).toBeNull();
    expect(shapeOf("createSignal<never>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<object>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<symbol>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<void>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<() => void>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<new () => Foo>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<Foo['bar']>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<{ [K in Keys]: number }>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<Foo extends Bar ? 1 : 2>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<typeof x>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<keyof Foo>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<string & { tag: 'x' }>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<[string, ...number[]]>(['', 0])")).toBeNull();
    expect(shapeOf("createSignal<[string, number?]>([''])")).toBeNull();
    expect(shapeOf("createSignal<[a: string, b: number]>(['', 0])")).toBeNull();
    expect(shapeOf("createSignal<{ tag(): void }>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<{ [k: string]: number }>(0 as never)")).toBeNull();
    expect(shapeOf("createSignal<{ get x(): number }>(0 as never)")).toBeNull();
  });
});

describe("signalStateShapeText Rule B: widened literal initializer", () => {
  it("widens scalar literals as TypeScript widens a mutable binding", () => {
    expect(shapeOf("createSignal(0)")).toBe("number");
    expect(shapeOf("createSignal(1)")).toBe("number");
    expect(shapeOf("createSignal(-1)")).toBe("number");
    expect(shapeOf("createSignal(+1)")).toBe("number");
    expect(shapeOf('createSignal("")')).toBe("string");
    expect(shapeOf("createSignal(`foo`)")).toBe("string");
    expect(shapeOf("createSignal(true)")).toBe("boolean");
    expect(shapeOf("createSignal(false)")).toBe("boolean");
    expect(shapeOf("createSignal(1n)")).toBe("bigint");
    expect(shapeOf("createSignal(null)")).toBe("null");
    expect(shapeOf("createSignal(undefined)")).toBe("undefined");
    expect(shapeOf("createSignal()")).toBe("undefined");
  });

  it("Rule A number and Rule B 0 produce the same shape text", () => {
    expect(shapeOf("createSignal<number>(0)")).toBe(shapeOf("createSignal(0)"));
  });

  it("0 and 1 transfer (same widened shape); 0 and empty string do not", () => {
    expect(shapeOf("createSignal(0)")).toBe(shapeOf("createSignal(1)"));
    expect(shapeOf("createSignal(0)")).not.toBe(shapeOf('createSignal("")'));
  });

  it("widens array literals to a sorted, deduped union of element shapes plus []", () => {
    expect(shapeOf("createSignal([1, 2, 3])")).toBe("number[]");
    expect(shapeOf("createSignal([1, 'a'])")).toBe(shapeOf("createSignal(['a', 1])"));
    expect(shapeOf("createSignal([])")).toBe("never[]");
  });

  it("widens object literals with plain keys to their members' widened shapes", () => {
    expect(shapeOf('createSignal({ b: 1, a: "x" })')).toBe("{ a: string; b: number }");
  });

  it("fails closed for holes, spreads, computed/numeric/shorthand keys and methods", () => {
    expect(shapeOf("createSignal([1, , 3])")).toBeNull();
    expect(shapeOf("createSignal([1, ...rest])")).toBeNull();
    expect(shapeOf("createSignal({ ...rest })")).toBeNull();
    expect(shapeOf("createSignal({ [k]: 1 })")).toBeNull();
    expect(shapeOf("createSignal({ 1: 'x' })")).toBeNull();
    expect(shapeOf("createSignal({ a })")).toBeNull();
    expect(shapeOf("createSignal({ f() {} })")).toBeNull();
    expect(shapeOf("createSignal({ get x() { return 1; } })")).toBeNull();
  });

  it("fails closed for identifiers, calls, member access, functions and other non-literal expressions", () => {
    expect(shapeOf("createSignal(props.initial)")).toBeNull();
    expect(shapeOf("createSignal(x)")).toBeNull();
    expect(shapeOf("createSignal(f())")).toBeNull();
    expect(shapeOf("createSignal(() => 1)")).toBeNull();
    expect(shapeOf("createSignal(1 as number)")).toBeNull();
    expect(shapeOf("createSignal(1 satisfies number)")).toBeNull();
    expect(shapeOf("createSignal(x!)")).toBeNull();
    expect(shapeOf("createSignal(`foo${bar}`)")).toBeNull();
    expect(shapeOf("createSignal(cond ? 1 : 2)")).toBeNull();
    expect(shapeOf("createSignal(1 + 2)")).toBeNull();
    expect(shapeOf("createSignal(new Foo())")).toBeNull();
    expect(shapeOf("createSignal(/x/)")).toBeNull();
  });

  it("a present, disqualifying type argument beats a literal initializer", () => {
    expect(shapeOf("createSignal<Foo>()")).toBeNull();
    expect(shapeOf("createSignal(props.initial)")).toBeNull();
  });
});

describe("signalStateFingerprint", () => {
  it("is null exactly when the shape text is null", () => {
    expect(fingerprintOf("createSignal(props.initial)")).toBeNull();
    expect(fingerprintOf("createSignal<Foo>()")).toBeNull();
    expect(fingerprintOf("createSignal(0)")).not.toBeNull();
  });

  it("matches for calls with equal shape text and differs otherwise", () => {
    expect(fingerprintOf("createSignal(0)")).toBe(fingerprintOf("createSignal(1)"));
    expect(fingerprintOf("createSignal<number>(0)")).toBe(fingerprintOf("createSignal(0)"));
    expect(fingerprintOf("createSignal<string | null>(null)")).toBe(
      fingerprintOf("createSignal<null | string>('x')"),
    );
    expect(fingerprintOf("createSignal(0)")).not.toBe(fingerprintOf('createSignal("")'));
  });

  it("is a b3: canonical id over the fingerprint domain, primitive, and shape", async () => {
    const { hashCanonicalId } = await import("@karst/crypto");
    const encoder = new TextEncoder();
    const domainBytes = encoder.encode(SIGNAL_STATE_FINGERPRINT_DOMAIN);
    const textBytes = encoder.encode("signal:number");
    const payload = new Uint8Array(domainBytes.byteLength + 1 + textBytes.byteLength);
    payload.set(domainBytes, 0);
    payload[domainBytes.byteLength] = 0;
    payload.set(textBytes, domainBytes.byteLength + 1);
    expect(fingerprintOf("createSignal(0)")).toBe(hashCanonicalId("b3:", payload));
  });
});
