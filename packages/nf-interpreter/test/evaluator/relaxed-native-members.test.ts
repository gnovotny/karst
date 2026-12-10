// The string, array and record members the relaxed interpreter implements on interpreter-owned receivers:
// each case runs under the interpreter and natively and must agree. Strict interpretation refuses
// them all, and a member still in the gap list refuses naming itself.

import { describe, expect, test } from "vitest";

import { FuelMeter, isInterpError, type AllocLabel } from "../../src/evaluator/index";
import {
  caught,
  CLIENT_TABLE,
  frameFixture,
  relaxedHarness,
  SERVER_TABLE,
  stubAmbientValues,
} from "./relaxed-harness";

const CLIENT = { ambient: { table: CLIENT_TABLE, values: stubAmbientValues() } };
const SERVER = { ambient: { table: SERVER_TABLE, values: stubAmbientValues({}, SERVER_TABLE) } };

/** What native JS returns for `body`, or what it throws as `[name]`. */
function native(body: string): unknown {
  // oxlint-disable-next-line no-new-func -- the reference side of a differential test
  return new Function(body)() as unknown;
}

async function interpreted(body: string, options: object = CLIENT): Promise<unknown> {
  const harness = await relaxedHarness(`export function read() { ${body} }`, {}, options);
  return harness.invoke("read");
}

/** Bodies with no RegExp and no locale argument, run on both hosts' tables; RegExp bodies follow. */
const BOTH_HOSTS: readonly string[] = [
  // replace: string pattern
  `return "a b c".replace(" ", "-");`,
  `return "abc".replace("", "_");`,
  `return "".replace("", "_");`,
  `return "abc".replace("z", "_");`,
  `return "abc".replace("b");`,
  `return "undefined".replace(undefined, "x");`,
  `return "null".replace(null, "x");`,
  `return "a1b".replace(1, "x");`,
  `return "abc".replace("b", 7);`,
  `return "abc".replace("b", null);`,
  `return "abc".replace("b", "[$&]");`,
  'return "abc".replace("b", "[$`]");',
  `return "abc".replace("b", "[$']");`,
  `return "abc".replace("b", "[$$]");`,
  `return "abc".replace("b", "[$1$<x>$]");`,
  'return "abc".replace("", "[$`$\'$&]");',
  // replace: callback
  `return "abc".replace("b", (m, at, whole) => [m, at, whole].join("|"));`,
  `return "abc".replace("b", () => 7);`,
  `return "abc".replace("b", () => undefined);`,
  `return "abc".replace("b", () => [1, 2]);`,
  `return "abc".replace("b", () => ({}));`,
  `return "abc".replace("b", () => "$&");`,
  `return "abc".replace("z", () => { throw new Error("never"); });`,
  `function up(m) { return m.toUpperCase(); } return "abc".replace("b", up);`,
  `return "abc".replace("b", Math.max);`,
  `return "abc".replace("", String.fromCharCode);`,
  // replaceAll: string pattern
  `return "a b c".replaceAll(" ", "-");`,
  `return "abc".replaceAll("", "_");`,
  `return "".replaceAll("", "_");`,
  `return "aaa".replaceAll("aa", "b");`,
  `return "aaa".replaceAll("a", "$&$&");`,
  'return "abc".replaceAll("b", "$`$\'");',
  'return "abab".replaceAll("", "$`");',
  `return "abc".replaceAll("z", "_");`,
  // replaceAll: callback
  `const seen = []; const out = "aXa".replaceAll("a", (m, at) => { seen.push(at); return m + at; }); return [out, seen];`,
  `return "ab".replaceAll("", (m, at) => "[" + at + "]");`,
  // match, matchAll, search with a string pattern, which native compiles to a RegExp
  `return "abc".match("b")[0];`,
  `const m = "abc".match("(b)(c)"); return [m.length, m[1], m[2], m.index, m.input];`,
  `return "abc".match("z");`,
  `return "abc".match()[0];`,
  `return "abc".match("a|c").map((x) => x + x);`,
  `const out = []; for (const m of "a1b2".matchAll("[0-9]")) out.push([m[0], m.index]); return out;`,
  `return [..."aXa".matchAll("a")].map((m) => m.index);`,
  `return Array.from("aXa".matchAll("a"), (m) => m.index);`,
  `const it = "ab".matchAll("a"); return [it.next().value[0], it.next().done];`,
  `return ["abc".search("c"), "abc".search("z"), "abc".search()];`,
  // locale and normalization members, default locale
  `return [..."a"].map((x) => [x.localeCompare("b"), x.localeCompare("a"), "b".localeCompare(x)]);`,
  `return ["b", "a", "C"].sort((l, r) => l.localeCompare(r));`,
  `return ["ÄB".toLocaleLowerCase(), "äb".toLocaleUpperCase()];`,
  `return ["é".normalize(), "é".normalize("NFD").length, "é".normalize("NFC").length];`,
  // string toString and valueOf
  `return ["abc".toString(), "abc".valueOf(), String(1).toString()];`,
  // copyWithin
  `return [1, 2, 3, 4, 5].copyWithin(0, 3);`,
  `return [1, 2, 3, 4, 5].copyWithin(1, 0, 3);`,
  `return [1, 2, 3, 4, 5].copyWithin(0, 1, 4);`,
  `return [1, 2, 3, 4, 5].copyWithin(-2, -3, -1);`,
  `return [1, 2, 3].copyWithin(5, 0);`,
  `const a = [1, 2]; return a.copyWithin(0, 1) === a;`,
  `const a = [1]; a.length = 3; a.copyWithin(0, 1); return [a.length, Object.hasOwn(a, 0)];`,
  `const a = [() => 1, () => 2]; a.copyWithin(0, 1); return a[0]();`,
  `const a = Object.freeze([1, 2]); try { a.copyWithin(0, 1); } catch (e) { return e.name; }`,
  // array toString and toLocaleString
  `return [1, [2, 3], null, undefined, "x", true].toString();`,
  `return [{ toString: () => "t" }, {}].toString();`,
  `return [].toString();`,
  `const a = [1]; a.join = () => "own"; return a.toString();`,
  `return [1, null, undefined, "x"].toLocaleString();`,
  `return [{ toLocaleString: () => "l" }].toLocaleString();`,
  `return [1234.5].toLocaleString("en-US");`,
  `return [[1234.5]].toLocaleString("en-US");`,
  // record members
  `return [({ a: 1 }).hasOwnProperty("a"), ({ a: 1 }).hasOwnProperty("b"), ({}).hasOwnProperty("toString"), ({}).hasOwnProperty()];`,
  `return [({ a: 1 }).propertyIsEnumerable("a"), ({}).propertyIsEnumerable("b")];`,
  `return [({}).isPrototypeOf({}), ({}).isPrototypeOf(1)];`,
  `return [({}).toString(), ({ a: 1 }).toLocaleString(), typeof ({}).toString];`,
  `const o = { a: 1 }; return o.valueOf() === o;`,
  `const o = { toString: () => "t" }; return o.toLocaleString();`,
  `return ({ hasOwnProperty: () => "own" }).hasOwnProperty("x");`,
  `return [({ toString: () => "own" }).toString(), ({ valueOf: 1 }).valueOf];`,
  // sort: undefined sorts last and never reaches a comparator
  `return [undefined, 2, 1].sort((l, r) => r - l);`,
  `return [undefined, { k: 1 }, { k: 0 }].sort((l, r) => l.k - r.k).map((x) => x && x.k);`,
  // toSorted
  `return [3, 1, 2].toSorted();`,
  `return [10, 9, 1].toSorted();`,
  `const a = [3, 1, 2]; const b = a.toSorted(); return [a, b, a === b];`,
  `return [3, 1, 2].toSorted((l, r) => r - l);`,
  `return [undefined, 2, 1].toSorted();`,
  `const calls = []; const out = [undefined, 2, 1, undefined].toSorted((l, r) => { calls.push(l === undefined || r === undefined); return l - r; }); return [out, calls.includes(true)];`,
  `return [2, 1, 3].toSorted(() => 0);`,
  `return [2, 1, 3].toSorted(() => "x");`,
  `return [].toSorted();`,
  `return [{ k: 1, v: "a" }, { k: 0, v: "b" }, { k: 1, v: "c" }, { k: 0, v: "d" }].toSorted((l, r) => l.k - r.k).map((x) => x.v);`,
  `const a = [1, 2]; a.length = 4; const b = a.toSorted(); return [b.length, b[3], Object.hasOwn(b, 3)];`,
  `const a = [2, 1]; const b = a.toSorted((l, r) => { a.push(9); return l - r; }); return [b, a.length];`,
  // toReversed
  `return [1, 2, 3].toReversed();`,
  `const a = [1, 2]; return [a.toReversed(), a];`,
  `const a = [1]; a.length = 2; const b = a.toReversed(); return [b[0], b[1], Object.hasOwn(b, 0)];`,
  `return [].toReversed();`,
  // toSpliced
  `return [1, 2, 3].toSpliced(1, 1);`,
  `return [1, 2, 3].toSpliced(1, 0, "x", "y");`,
  `return [1, 2, 3].toSpliced(-1, 1, "x");`,
  `return [1, 2, 3].toSpliced(1);`,
  `return [1, 2, 3].toSpliced();`,
  `return [1, 2, 3].toSpliced(undefined);`,
  `return [1, 2, 3].toSpliced(0, undefined, "x");`,
  `return [1, 2, 3].toSpliced(9, 9, "x");`,
  `return [1, 2, 3].toSpliced(-9, 1);`,
  `return [1, 2, 3].toSpliced(Infinity, 1, "x");`,
  `const a = [1, 2]; return [a.toSpliced(0, 1), a];`,
  // with
  `return [1, 2, 3].with(1, "x");`,
  `return [1, 2, 3].with(-1, "x");`,
  `return [1, 2, 3].with(1.9, "x");`,
  `return [1, 2, 3].with("1", "x");`,
  `const a = [1, 2]; return [a.with(0, 9), a];`,
  `return [1].with(0);`,
  // findLast, findLastIndex
  `return [1, 2, 3, 4].findLast((x) => x % 2 === 1);`,
  `return [1, 2].findLast((x) => x > 9);`,
  `return [].findLast(() => true);`,
  `return [1, 2, 3, 4].findLastIndex((x) => x % 2 === 1);`,
  `return [1, 2].findLastIndex((x) => x > 9);`,
  `const seen = []; [1, 2].findLast((x, i, a) => { seen.push([x, i, a.length]); return false; }); return seen;`,
  `const seen = []; [1, 2].findLastIndex((x, i, a) => { seen.push([x, i, a.length]); return false; }); return seen;`,
  `const a = [1]; a.length = 2; const seen = []; a.findLast((x) => { seen.push(x); return false; }); return seen;`,
  `const a = [1, 2]; return a.findLast((x, i) => { a[0] = 9; return i === 0; });`,
  `return [1, 2, 3].findLast(function (x) { return x === this.n; }, { n: 2 });`,
  `return [1, 2, 3].findLastIndex(function (x) { return x === this.n; }, { n: 2 });`,
  // reduceRight
  `return [1, 2, 3].reduceRight((acc, x) => acc + x);`,
  `return ["a", "b", "c"].reduceRight((acc, x) => acc + x, "z");`,
  `const seen = []; [1, 2, 3].reduceRight((acc, x, i, a) => { seen.push([acc, x, i, a.length]); return acc + x; }); return seen;`,
  `return [1].reduceRight(() => { throw new Error("never"); });`,
  `return [].reduceRight(() => 0, "init");`,
  `const a = [1, 2]; a.length = 4; a[3] = 3; const seen = []; const out = a.reduceRight((acc, x, i) => { seen.push(i); return acc + x; }); return [out, seen];`,
  // keys, values, entries: real iterators
  `return [...["a", "b"].keys()];`,
  `return [...["a", "b"].values()];`,
  `return [...["a", "b"].entries()];`,
  `const out = []; for (const [i, x] of ["a", "b"].entries()) out.push(i + x); return out;`,
  `const out = []; for (const i of ["a", "b"].keys()) out.push(i); return out;`,
  `const out = []; for (const x of ["a", "b"].values()) { out.push(x); break; } return out;`,
  `const it = ["a"].values(); return [typeof it.next, it.next(), it.next()];`,
  `const it = ["a", "b"].entries(); const first = it.next().value; return [first, [...it]];`,
  `const a = [1]; const it = a.values(); a.push(2); return [...it];`,
  `const a = [1]; a.length = 2; return [...a.keys()];`,
  `return Array.from(["a", "b"].entries());`,
  `return new Map(["a", "b"].entries()).get(1);`,
  `return [...new Set(["a", "a"].values())];`,
  `return Object.fromEntries(["a"].entries());`,
  `const inner = [2, 1]; const out = []; for (const a of [inner].values()) out.push(a.toSorted(), a.map((x) => x + 1)); return out;`,
  `const f = () => 7; const out = []; for (const g of [f].values()) out.push(g()); return out;`,
  `const r = { a: 1 }; for (const x of [r].values()) x.a = 2; return r;`,
  `const rows = ["a", "b"]; const out = []; for (const [i, row] of rows.entries()) out.push([i, row]); return out;`,
  `const [first, [k, v]] = ["a", "b"].entries(); return [first, k, v];`,
  `const [x, ...rest] = ["a", "b", "c"].values(); return [x, rest];`,
  `const it = ["a", "b"].keys(); return [it[Symbol.iterator]() === it, it.next(), [...it], it.next()];`,
  `const rows = ["a"]; const read = rows.entries; return [...read.call(rows)];`,
  `const a = [1]; const out = []; for (const x of a.values()) { out.push(x); if (a.length < 3) a.push(x + 1); } return out;`,
  `const a = [1, 2, 3]; const out = []; for (const i of a.keys()) { out.push(i); a.pop(); } return out;`,
  // Symbol.iterator is values
  `const a = ["a", "b"]; return [...a[Symbol.iterator]()];`,
  `const a = ["a"]; const it = a[Symbol.iterator](); return [it.next(), it.next()];`,
  `const a = ["a"]; return [typeof a[Symbol.iterator], a[Symbol.iterator].name];`,
  `const a = ["a", "b"]; return Array.from({ [Symbol.iterator]: () => a[Symbol.iterator]() });`,
  // inherited record members on arrays
  `return [[].hasOwnProperty("x"), [1].hasOwnProperty("0"), [1].hasOwnProperty(0), [].hasOwnProperty("length")];`,
  `return [[1].propertyIsEnumerable("0"), [].propertyIsEnumerable("length"), [].isPrototypeOf([]), typeof [].hasOwnProperty];`,
  `const a = [1]; return a.valueOf() === a;`,
  // a method reference stored in an array is the native function, with its native text
  `const f = [].at; return [[f]].toString();`,
  `const a = [1]; a.hasOwnProperty = () => "own"; return a.hasOwnProperty("0");`,
  // array callbacks receive the array, as natively
  `const xs = [1, 2]; return xs.map((x, i, a) => a === xs);`,
  `const xs = [1, 2]; return [xs.filter((x, i, a) => a.length === 2), xs.some((x, i, a) => a !== xs), xs.every((x, i, a) => a === xs)];`,
  `const xs = [1, 2]; const seen = []; xs.forEach((x, i, a) => seen.push(a === xs)); return seen;`,
  `const xs = [1, 2]; return [xs.find((x, i, a) => a[1] === x), xs.findIndex((x, i, a) => a[1] === x), xs.flatMap((x, i, a) => [a.length])];`,
  `return [1, 2, 3].reduce((acc, x, i, a) => acc + a.length, 0);`,
  `return [1, 2].map(Math.max);`,
  `return ["1", "2", "3"].map(parseInt);`,
  `return [Math.max([3]), Math.min([], 1)];`,
  // own keys win over the implemented names
  `const a = [1]; a.values = "own"; a.with = "own"; return [a.values, a.with];`,
  // reads
  `return ["a".replace.length, [].toSorted.name, typeof "a".match, typeof [].keys];`,
];

/** Native throws that a `try` catches, by constructor name. */
const CATCHABLE: readonly string[] = [
  `"abc".replaceAll(Symbol("s"), "x");`,
  `"abc".replace("b", () => Symbol("s"));`,
  `"abc".match("(");`,
  `"abc".search("(");`,
  `"abc".matchAll("(");`,
  `"abc".normalize("nope");`,
  `[1, 2].toSorted(5);`,
  `[1, 2].toSorted(null);`,
  `[].toSorted("x");`,
  `[1, 2].with(2, 0);`,
  `[1, 2].with(-3, 0);`,
  `[].with(0, 0);`,
  `[1].with(Infinity, 0);`,
  `[1, 2].findLast(5);`,
  `[].findLast(5);`,
  `[1, 2].findLastIndex(5);`,
  `[1, 2].reduceRight(5, 0);`,
  `[].reduceRight((a, b) => a);`,
  `const a = []; a.length = 3; a.reduceRight((l, r) => l);`,
  `"abc".replace("b", () => { throw new TypeError("mine"); });`,
  `[2, 1].toSorted(() => { throw new RangeError("mine"); });`,
  `[1].findLast(() => { throw new RangeError("mine"); });`,
];

const thrownName = (body: string): string =>
  `try { ${body} return "none"; } catch (e) { return e.name; }`;

describe("relaxed members agree with native JS", () => {
  test.each(BOTH_HOSTS)("client: %s", async (body) => {
    expect(await interpreted(body)).toEqual(native(body));
  });

  test.each(BOTH_HOSTS)("server: %s", async (body) => {
    expect(await interpreted(body, SERVER)).toEqual(native(body));
  });

  test.each(CATCHABLE)("the native throw is catchable: %s", async (body) => {
    const expected = native(thrownName(body));
    expect(expected).not.toBe("none");
    expect(await interpreted(thrownName(body))).toBe(expected);
    expect(await interpreted(thrownName(body), SERVER)).toBe(expected);
  });

  test("a native throw is an instance of the realm's constructor", async () => {
    expect(
      await interpreted(
        `try { [1].with(5, 0); } catch (e) { return [e instanceof RangeError, e.message]; }`,
      ),
    ).toEqual([true, "Invalid index : 5"]);
  });
});

describe("relaxed string members with a RegExp from the host's table", () => {
  const REGEXP: readonly string[] = [
    `return "a1b2".replace(new RegExp("[0-9]"), "#");`,
    `return "a1b2".replace(new RegExp("[0-9]", "g"), "#");`,
    `return "a1b2".replaceAll(new RegExp("[0-9]", "g"), "#");`,
    `return "a1".replace(new RegExp("(a)(1)"), "$2$1$&$$");`,
    `return "2026-11".replace(new RegExp("(?<y>[0-9]+)-(?<m>[0-9]+)"), "$<m>/$<y>");`,
    `return "a1".replace(new RegExp("(a)(1)"), (m, p1, p2, at, whole) => [m, p1, p2, at, whole].join("|"));`,
    `return "2026-11".replace(new RegExp("(?<y>[0-9]+)-(?<m>[0-9]+)"), (...args) => args[args.length - 1].m);`,
    `return "a1b2".replaceAll(new RegExp("[0-9]", "g"), (d) => d + d);`,
    `const r = new RegExp("a", "g"); r.lastIndex = 5; const out = "aXa".replace(r, "b"); return [out, r.lastIndex];`,
    `const r = new RegExp("a", "y"); return ["ab".replace(r, "x"), r.lastIndex];`,
    `return "abc".match(new RegExp("b"))[0];`,
    `return "a1b2".match(new RegExp("[0-9]", "g"));`,
    `return "abc".match(new RegExp("z"));`,
    `return "abc".match(new RegExp("z", "g"));`,
    `return "2026".match(new RegExp("(?<y>[0-9]+)")).groups.y;`,
    `const { groups } = "2026".match(new RegExp("(?<y>[0-9]+)")); return Object.keys(groups);`,
    `const out = []; for (const m of "a1b2".matchAll(new RegExp("[0-9]", "g"))) out.push(m[0] + m.index); return out;`,
    `return [..."a1b2".matchAll(new RegExp("([a-z])([0-9])", "g"))].map((m) => m[2] + m[1]);`,
    `return ["abc".search(new RegExp("c")), "abc".search(new RegExp("z"))];`,
    `const r = new RegExp("a", "g"); r.lastIndex = 1; "a".search(r); return r.lastIndex;`,
  ];

  test.each(REGEXP)("%s", async (body) => {
    expect(await interpreted(body)).toEqual(native(body));
    expect(await interpreted(body, SERVER)).toEqual(native(body));
  });

  test.each([
    `"abc".replaceAll(new RegExp("b"), "x");`,
    `"abc".matchAll(new RegExp("b"));`,
    `"abc".replace(new RegExp("b"), () => Symbol("s"));`,
  ])("a TypeError is the native one: %s", async (body) => {
    expect(await interpreted(thrownName(body))).toBe("TypeError");
    expect(await interpreted(thrownName(body), SERVER)).toBe("TypeError");
    expect(native(thrownName(body))).toBe("TypeError");
  });

  test("a locale argument and options cross as host values", async () => {
    const body = `return ["I".toLocaleLowerCase("tr"), "i".toLocaleUpperCase(["tr"]), "a".localeCompare("B", "en", { sensitivity: "base" }), "a".localeCompare("A", undefined, { sensitivity: "base" })];`;
    expect(await interpreted(body)).toEqual(native(body));
  });

  test("a host value that is not a RegExp converts natively", async () => {
    const harness = await relaxedHarness(
      `export function read(url: URL) { return "http://a/ b".replace(url, "c"); }`,
      {},
      CLIENT,
    );
    expect(harness.invoke("read", new URL("http://a/"))).toBe("c b");
  });
});

describe("a value native cannot convert exactly refuses", () => {
  test.each([
    `[[() => 1]].map(Math.max);`,
    `"abc".replace({}, "x");`,
    `"abc".replace(["b"], "x");`,
    `"abc".replace(() => 1, "x");`,
    `"abc".replace("b", {});`,
    `"abc".replaceAll("b", ["c"]);`,
    `"abc".match({});`,
    `"abc".search(() => 1);`,
    `"abc".matchAll({});`,
    `"abc".replace("b", () => () => 1);`,
    `[() => 1].toString();`,
    `[() => 1].toLocaleString();`,
    `[[() => 1]].toString();`,
    `[[[() => 1]]].toLocaleString();`,
    `"x".replace("x", () => [() => 1]);`,
    `"x".replace("x", () => [[() => 1]]);`,
    `"x".localeCompare([() => 1]);`,
    `"x".toLocaleLowerCase([[() => 1]]);`,
    `({}).hasOwnProperty([() => 1]);`,
    `({}).propertyIsEnumerable(() => 1);`,
  ])("%s", async (body) => {
    const harness = await relaxedHarness(
      `export function read() { try { ${body} return "ran"; } catch { return "caught"; } }`,
      {},
      CLIENT,
    );
    const refused = caught(() => harness.invoke("read"));
    expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
  });
});

describe("a record converts natively, not through its fields", () => {
  test.each([
    `return [{ a: () => 1 }].toString();`,
    `return [{ a: [() => 1] }].toLocaleString();`,
    `return [[{ a: () => 1 }]].toString();`,
    `return "x".replace("x", () => ({ a: () => 1 }));`,
    `return ({}).isPrototypeOf(() => 1);`,
    `const b = [() => 1]; b.join = () => "own"; return [b].toString();`,
    `const b = [() => 1]; b.toLocaleString = () => "own"; return [b].toLocaleString();`,
    `const a = [1]; a[1] = a; return [a].toString();`,
    `const a = [1]; a[1] = a; return [a].toLocaleString();`,
  ])("%s", async (body) => {
    expect(await interpreted(body)).toEqual(native(body));
  });
});

describe("relaxed members are metered", () => {
  const recording = (budget = 1_000_000) => {
    const events: [AllocLabel, number][] = [];
    return {
      events,
      frame: () => ({
        ...frameFixture(budget),
        alloc: (label: AllocLabel, units: number) => {
          events.push([label, units]);
        },
      }),
    };
  };

  const units = (events: readonly [AllocLabel, number][], kind: AllocLabel) =>
    events.filter(([label]) => label === kind).reduce((sum, [, n]) => sum + n, 0);

  test.each([
    `"abc".replace("b", "xx")`,
    `"abc".replace("", "xx")`,
    `"abc".replace("z", "xx")`,
    `"abc".replace("b", "$&$&$$$1")`,
    'String("abcd").replace("b", "$`$\'")',
    `"aXaXa".replaceAll("a", "bbb")`,
    `"aXaXa".replaceAll("a", "$&$&")`,
    `"abc".replaceAll("", "--")`,
    `"".replaceAll("", "--")`,
    'String("aaaa").replaceAll("a", "$`")',
    `String("aaaa").replaceAll("a", "$'")`,
    `"aaa".replaceAll("aa", "$$")`,
    `"undefined".replaceAll(undefined, 7)`,
    `"a1a".replaceAll(1, null)`,
  ])("a string pattern and replacement charge the exact result: %s", async (expression) => {
    const harness = await relaxedHarness(
      `export function read() { return ${expression}; }`,
      {},
      CLIENT,
    );
    const { events, frame } = recording();
    const { value } = harness.instance.invoke("read", [], frame());
    const expected = native(`return ${expression};`) as string;
    expect(value).toBe(expected);
    expect(events.filter(([label]) => label === "string").at(-1)).toEqual([
      "string",
      expected.length,
    ]);
  });

  test("the charge lands before an amplifying replacement is built", async () => {
    const harness = await relaxedHarness(
      'export function read(s: string) { return s.replaceAll("a", "$`$`$`$`"); }',
      {},
      CLIENT,
    );
    // 4 * sum(0..99,999) is about 20 billion units, past every engine's string limit.
    const budgetAbort = new Error("budget");
    const seen: number[] = [];
    const frame = {
      ...frameFixture(),
      alloc: (label: AllocLabel, n: number) => {
        if (label === "string") seen.push(n);
        if (n > 1_000_000) throw budgetAbort;
      },
    };
    expect(caught(() => harness.instance.invoke("read", ["a".repeat(100_000)], frame))).toBe(
      budgetAbort,
    );
    expect(seen).toEqual([4 * ((99_999 * 100_000) / 2)]);
  });

  test("an authored growth loop stops at the allocation budget", async () => {
    const harness = await relaxedHarness(
      `export function grow() { let s = "ab"; while (true) s = s.replace("a", s + s); }`,
      {},
      CLIENT,
    );
    const budgetAbort = new Error("budget");
    let used = 0;
    const frame = {
      ...frameFixture(),
      alloc: (_label: AllocLabel, n: number) => {
        used += n;
        if (used > 100_000) throw budgetAbort;
      },
    };
    expect(caught(() => harness.instance.invoke("grow", [], frame))).toBe(budgetAbort);
  });

  test("a callback's results are charged as they return, and the total is the result length", async () => {
    const harness = await relaxedHarness(
      `export function read() { return "aXa".replaceAll("a", () => "bbbb"); }`,
      {},
      CLIENT,
    );
    const { events, frame } = recording();
    expect(harness.instance.invoke("read", [], frame()).value).toBe("bbbbXbbbb");
    expect(events.filter(([label]) => label === "string")).toEqual([
      ["string", 4],
      ["string", 4],
      ["string", 1],
    ]);
  });

  test("a callback's growth aborts before the native call ends", async () => {
    const harness = await relaxedHarness(
      `export function read(s: string, big: string) { let calls = 0; s.replaceAll("a", () => { calls++; return big; }); return calls; }`,
      {},
      CLIENT,
    );
    const budgetAbort = new Error("budget");
    let used = 0;
    const frame = {
      ...frameFixture(),
      alloc: (_label: AllocLabel, n: number) => {
        used += n;
        if (used > 1_000_000) throw budgetAbort;
      },
    };
    expect(
      caught(() =>
        harness.instance.invoke("read", ["a".repeat(1_000), "b".repeat(100_000)], frame),
      ),
    ).toBe(budgetAbort);
  });

  test("a RegExp replacement is charged at its result length after the call", async () => {
    const harness = await relaxedHarness(
      `export function read() { return "aXa".replace(new RegExp("a", "g"), "bb"); }`,
      {},
      CLIENT,
    );
    const { events, frame } = recording();
    expect(harness.instance.invoke("read", [], frame()).value).toBe("bbXbb");
    expect(events.filter(([label]) => label === "string").at(-1)).toEqual(["string", 5]);
  });

  test("match charges its result array and matchAll one iterator", async () => {
    const harness = await relaxedHarness(
      `export function all() { return "aXa".match(new RegExp("a", "g")).length; }
       export function each() { const it = "aXa".matchAll("a"); return typeof it; }`,
      {},
      CLIENT,
    );
    const all = recording();
    harness.instance.invoke("all", [], all.frame());
    expect(all.events).toContainEqual(["array", 2]);
    const each = recording();
    harness.instance.invoke("each", [], each.frame());
    expect(each.events).toEqual(expect.arrayContaining([["object", 1]]));
  });

  test.each([
    ["toSorted", `[3, 1, 2].toSorted()`, 3],
    ["toSorted with a comparator", `[3, 1, 2].toSorted((l, r) => l - r)`, 3],
    ["toReversed", `[3, 1, 2].toReversed()`, 3],
    ["with", `[3, 1, 2].with(0, 9)`, 3],
    ["toSpliced", `[3, 1, 2].toSpliced(0, 1)`, 2],
    ["toSpliced with items", `[3, 1, 2].toSpliced(0, 1, 7, 8)`, 4],
  ])("%s charges its fresh array", async (_name, expression, length) => {
    const harness = await relaxedHarness(
      `export function read() { return ${expression}; }`,
      {},
      CLIENT,
    );
    const { events, frame } = recording();
    harness.instance.invoke("read", [], frame());
    // The receiver literal is 3; the rest is the member's own result.
    expect(units(events, "array")).toBe(3 + length);
  });

  test.each([
    `xs.toSorted()`,
    `xs.toSorted((l, r) => r - l)`,
    `xs.toReversed()`,
    `xs.with(0, 1)`,
    `xs.toSpliced(0, 1, 2)`,
    `xs.findLast(() => false)`,
    `xs.findLastIndex(() => false)`,
    `xs.reduceRight((acc, x) => acc + x)`,
    `xs.sort()`,
    `xs.sort((l, r) => r - l)`,
    `xs.copyWithin(0, 1)`,
    `xs.toString()`,
    `xs.toLocaleString()`,
  ])("fuel grows with the receiver: %s", async (expression) => {
    const fill = `const xs = []; for (let i = 0; i < n; i++) xs.push(i);`;
    const harness = await relaxedHarness(
      `export function read(n: number) { ${fill} return ${expression}; }
       export function base(n: number) { ${fill} return 0; }`,
      {},
      CLIENT,
    );
    const fuel = (entry: string, n: number): number => {
      const meter = new FuelMeter(10_000_000);
      harness.instance.invoke(entry, [n], { ...frameFixture(), meter });
      return meter.used;
    };
    const own = (n: number) => fuel("read", n) - fuel("base", n);
    expect(own(40)).toBeGreaterThanOrEqual(own(4) + 36);
  });

  test.each([
    `a.reduceRight((l) => l)`,
    `a.toSorted()`,
    `a.toReversed()`,
    `a.toSpliced(0, 0)`,
    `a.with(0, 1)`,
    `a.sort()`,
    `a.copyWithin(0, 1)`,
    `a.toString()`,
    `a.toLocaleString()`,
  ])("an exhausted budget stops the walk: %s", async (expression) => {
    const harness = await relaxedHarness(
      `export function read() { const a = [1, 2]; a.length = 1000000; try { return ${expression}; } catch { return "caught"; } }`,
      {},
      CLIENT,
    );
    const aborted = caught(() => harness.instance.invoke("read", [], frameFixture(2_000)));
    expect(isInterpError(aborted) && aborted.code).toBe("KST_FUEL_EXHAUSTED");
  });

  test.each([
    `[a].toString()`,
    `[a].toLocaleString()`,
    `"x".replace("x", () => a)`,
    `"x".localeCompare(a)`,
    `({}).hasOwnProperty(a)`,
  ])("a conversion of a shared array stops at the budget: %s", async (expression) => {
    const harness = await relaxedHarness(
      `export function read() { let a = [1]; for (let i = 0; i < 20; i++) a = [a, a];
         try { return ${expression}; } catch { return "caught"; } }`,
      {},
      CLIENT,
    );
    const started = performance.now();
    const aborted = caught(() => harness.instance.invoke("read", [], frameFixture(100_000)));
    expect(isInterpError(aborted) && aborted.code).toBe("KST_FUEL_EXHAUSTED");
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  test("converting a deep nest refuses KST_EVALUATION_DEPTH_EXCEEDED where native throws RangeError", async () => {
    const body = `let a = [1]; for (let i = 0; i < 50000; i++) a = [a];
      try { return [a].toString(); } catch (e) { return e.name; }`;
    expect(native(body)).toBe("RangeError");
    await expect(interpreted(body)).rejects.toMatchObject({
      code: "KST_EVALUATION_DEPTH_EXCEEDED",
    });
  });

  test("strict sort charges its copy and comparisons", async () => {
    const harness = await relaxedHarness(
      `export function read(n: number) { const xs = []; for (let i = 0; i < n; i++) xs.push(n - i); return xs.sort(); }
       export function base(n: number) { const xs = []; for (let i = 0; i < n; i++) xs.push(n - i); return xs; }`,
      {},
      { relaxed: false },
    );
    const own = (n: number): number => {
      const fuel = (entry: string): number => {
        const meter = new FuelMeter(10_000_000);
        harness.instance.invoke(entry, [n], { ...frameFixture(), meter });
        return meter.used;
      };
      return fuel("read") - fuel("base");
    };
    expect(own(40)).toBeGreaterThanOrEqual(own(4) + 36 * 2);
  });

  test("a fuel abort inside a replace callback stays uncatchable", async () => {
    const harness = await relaxedHarness(
      `export function read() { try { return "abc".replace("b", () => { while (true) {} }); } catch { return "caught"; } }`,
      {},
      CLIENT,
    );
    const aborted = caught(() => harness.instance.invoke("read", [], frameFixture(2_000)));
    expect(isInterpError(aborted) && aborted.code).toBe("KST_FUEL_EXHAUSTED");
  });

  test("a replace callback enters no extra host frame", async () => {
    const harness = await relaxedHarness(
      `export function read() { return "abc".replace("b", () => "x"); }`,
      {},
      CLIENT,
    );
    const before = harness.entries.count;
    expect(harness.invoke("read")).toBe("axc");
    expect(harness.entries.count).toBe(before);
  });
});

describe("strict interpretation keeps refusing, and remaining gaps name themselves", () => {
  const STRING_MEMBERS = [
    "replace",
    "replaceAll",
    "localeCompare",
    "toLocaleLowerCase",
    "toLocaleUpperCase",
    "normalize",
    "match",
    "matchAll",
    "search",
    "toString",
    "valueOf",
  ];
  const ARRAY_MEMBERS = [
    "toSorted",
    "toReversed",
    "toSpliced",
    "with",
    "findLast",
    "findLastIndex",
    "reduceRight",
    "keys",
    "values",
    "entries",
    "copyWithin",
    "toString",
    "toLocaleString",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "valueOf",
  ];
  const RECORD_MEMBERS = [
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
  ];

  const refusal = async (body: string, options: object): Promise<unknown> => {
    const harness = await relaxedHarness(
      `export function read() { try { ${body} } catch { return "caught"; } }`,
      {},
      options,
    );
    return caught(() => harness.invoke("read"));
  };

  test.each(STRING_MEMBERS)("strict String.prototype.%s", async (name) => {
    const refused = await refusal(`return typeof "a".${name};`, { relaxed: false });
    expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((refused as Error).message).toContain(
      `String.prototype.${name} is not available on the interpreted tier`,
    );
  });

  test.each(ARRAY_MEMBERS)("strict Array.prototype.%s", async (name) => {
    const refused = await refusal(`return typeof [].${name};`, { relaxed: false });
    expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((refused as Error).message).toContain(
      `Array.prototype.${name} is not available on the interpreted tier`,
    );
  });

  test.each(RECORD_MEMBERS)("strict Object.prototype.%s", async (name) => {
    const refused = await refusal(`return typeof ({}).${name};`, { relaxed: false });
    expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((refused as Error).message).toContain(
      `Object.prototype.${name} is not available on the interpreted tier`,
    );
  });

  test("strict callbacks receive the array; a scalar stdlib callback refuses it", async () => {
    const harness = await relaxedHarness(
      `export function lengths() { const xs = [1, 2]; return xs.map((x, i, a) => a.length); }
       export function maxed() { return [1, 2].map(Math.max); }`,
      {},
      { relaxed: false },
    );
    expect(harness.invoke("lengths")).toEqual([2, 2]);
    const refused = caught(() => harness.invoke("maxed"));
    expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
  });

  test.each([
    ["String", `"a"`, "substr"],
    ["String", `"a"`, "trimLeft"],
    ["String", `"a"`, "trimRight"],
    ["String", `"a"`, "toWellFormed"],
    ["String", `"a"`, "isWellFormed"],
    ["String", `"a"`, "bold"],
    ["Object", `({})`, "__lookupGetter__"],
    ["Object", `({})`, "__defineSetter__"],
  ])("relaxed %s %s.%s still refuses", async (owner, receiver, name) => {
    for (const options of [CLIENT, SERVER]) {
      const refused = await refusal(`return typeof ${receiver}.${name};`, options);
      expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
      expect((refused as Error).message).toContain(
        `${owner}.prototype.${name} is not available on the interpreted tier`,
      );
    }
  });
});
