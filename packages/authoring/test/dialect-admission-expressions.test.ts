import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";

import { FsArtifactStore } from "../../app-host/src/artifact-store";
import { ModuleExecutor } from "../../app-host/src/module-executor";
import { admitSelectedArtifactForServing } from "../../app-host/src/selected-artifact-admission";
import { interpretedRecordOf, interpretedRoutesOf } from "../../app-host/test/fixtures/nf";
import { deriveProject } from "../src/project-derive";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish";

/**
 * Expression forms the dialect admits (plan dialect-syntax-and-class-forms, expression track).
 * Each row is a `"use server"` module whose exported functions return what a construct computes.
 * The module goes through derivation and the server artifact build on ESM and on the interpreted
 * default under both profiles, then runs in the host's Worker. ESM returns what the same source
 * returns under `ts.transpileModule` in `node:vm`; the interpreter returns that value, or the
 * construct refuses KST_EXECUTION_PROFILE_UNSUPPORTED at qualification as D1 assigns.
 */

type Executor = "esm" | "relaxed" | "strict";
const EXECUTORS: readonly Executor[] = ["esm", "relaxed", "strict"];

const resources: Array<{ executor: ModuleExecutor; root: string }> = [];
afterAll(async () => {
  for (const { executor, root } of resources.splice(0)) {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }
});

function admission(executor: Executor) {
  return executor === "esm"
    ? {
        defaultExecutor: { client: "esm", server: "esm" },
        interpreterProfile: "relaxed",
        ssr: false,
        candidateDiscoveryMode: "nf",
      }
    : {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: executor,
        ssr: false,
        candidateDiscoveryMode: "nf",
      };
}

/** The server artifact of `app/main.ts` holding `body` under a module `"use server"`. */
async function build(body: string, executor: Executor) {
  const source = `"use server";\n${body}`;
  const project = await deriveProject([{ path: "app/main.ts", source }], { routing: undefined });
  const carrier = project.files[0]!;
  return buildPartitionedVersionArtifact({
    project,
    tenantId: `dialect-${executor}`,
    profile: BOUNDED_SERVER_NF_PROFILE,
    admissionConfiguration: admission(executor) as never,
    base: { modulePath: carrier.path, imports: carrier.imports },
  });
}

/** Serves `body` on `executor`; the result calls one exported function with no arguments. */
async function serve(body: string, executor: Executor) {
  const artifact = await build(body, executor);
  const root = await mkdtemp(join(tmpdir(), "karst-dialect-"));
  const store = new FsArtifactStore(root);
  const imageId = await store.publish(artifact);
  const stored = await store.getImage(artifact.tenantId, artifact.v);
  const host = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 4000,
  });
  resources.push({ executor: host, root });
  const selected = await admitSelectedArtifactForServing({
    artifact: stored.artifact,
    authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}` },
  });
  await host.loadVersion(
    imageId,
    stored.artifact.serverModules,
    stored.artifact.routes,
    stored.artifact.serverPackages,
    stored.artifact.v,
    interpretedRecordOf(stored.artifact),
    selected,
  );
  const interpreted = interpretedRoutesOf(stored.artifact);
  expect(interpreted.length > 0, executor).toBe(executor !== "esm");
  const routes = [...stored.artifact.routes, ...interpreted];
  return (name: string): Promise<unknown> => {
    const route = routes.find((row) => row.path.endsWith(`/${name}`));
    if (route === undefined) throw new Error(`no route ${name}`);
    return host.invoke(imageId, route.handler.id, [], {
      event: { url: "http://karst.test/_server", method: "POST", headers: [] },
      nowMs: 0,
      requestId: `${executor}:${name}`,
    });
  };
}

/** What `name()` returns when `body` runs as TypeScript's own emit in a fresh realm. */
function native(body: string, name: string): unknown {
  const { outputText } = ts.transpileModule(body, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext },
  });
  const exports: Record<string, () => unknown> = {};
  runInNewContext(outputText, { exports });
  return structuredClone(exports[name]!());
}

/**
 * Rows run `body` on every executor: each named export returns the native value. A row's results
 * are strings (`show`), so `-0`, `NaN` and `Infinity` survive the transport.
 */
async function expectNative(
  body: string,
  names: readonly string[],
  executors: readonly Executor[] = EXECUTORS,
): Promise<void> {
  const expected = Object.fromEntries(names.map((name) => [name, native(body, name)]));
  for (const executor of executors) {
    const call = await serve(body, executor);
    for (const name of names) {
      const actual = await call(name).catch((error: unknown) => ({ threw: String(error) }));
      expect(actual, `${executor} ${name}`).toEqual(expected[name]);
    }
  }
}

/** `body` refuses KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-construct` naming `kind` when built for `executor`. */
/** `body` refuses KST_EXECUTION_PROFILE_UNSUPPORTED on `executor`, each diagnostic for a node of one of `kinds`. */
async function expectRefused(
  body: string,
  executor: Executor,
  kinds: string | readonly string[],
): Promise<void> {
  const refusal = await build(body, executor).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(refusal, executor).toMatchObject({ code: "KST_EXECUTION_PROFILE_UNSUPPORTED" });
  const diagnostics = (refusal as { diagnostics: readonly unknown[] }).diagnostics;
  expect(diagnostics.length).toBeGreaterThan(0);
  for (const diagnostic of diagnostics) {
    expect(diagnostic).toMatchObject({ reason: "unsupported-construct" });
    const kind = (diagnostic as { repair: { params: { kind: string } } }).repair.params.kind;
    expect(typeof kinds === "string" ? [kinds] : kinds).toContain(kind);
  }
}

const SHOW = `const show = (value: unknown): string => (Object.is(value, -0) ? "-0" : String(value));\n`;

/** Negative, fractional, >= 2^31 and >= 2^32 operands, a numeric string, `null` and a boolean. */
const OPERANDS = `const operands: any[] = [0, 5, -5, 3.7, -3.7, 2147483653, 4294967299, -2147483649, 31, 33, "6", null, true];\n`;

describe("Stage 2: bitwise and shift operators", () => {
  it("each binary operator, `~` and each compound form match native evaluation", async () => {
    const body = `${SHOW}${OPERANDS}
export function and() { const out: string[] = []; for (const a of operands) for (const b of operands) out.push(show(a & b)); return out; }
export function or() { const out: string[] = []; for (const a of operands) for (const b of operands) out.push(show(a | b)); return out; }
export function xor() { const out: string[] = []; for (const a of operands) for (const b of operands) out.push(show(a ^ b)); return out; }
export function shl() { const out: string[] = []; for (const a of operands) for (const b of operands) out.push(show(a << b)); return out; }
export function sar() { const out: string[] = []; for (const a of operands) for (const b of operands) out.push(show(a >> b)); return out; }
export function shr() { const out: string[] = []; for (const a of operands) for (const b of operands) out.push(show(a >>> b)); return out; }
export function not() { return operands.map((a) => show(~a)); }
export function compound() {
  const out: string[] = [];
  for (const a of operands) for (const b of operands) {
    let x = a; x &= b; out.push(show(x));
    x = a; x |= b; out.push(show(x));
    x = a; x ^= b; out.push(show(x));
    x = a; x <<= b; out.push(show(x));
    x = a; x >>= b; out.push(show(x));
    x = a; x >>>= b; out.push(show(x));
    x = a; x %= b; out.push(show(x));
  }
  return out;
}
export function members() {
  const o = { n: 6 }; const xs = [6];
  o.n |= 9; xs[0] <<= 2; o.n >>>= 1; xs[0] %= 5;
  return [show(o.n), show(xs[0])];
}
export function precedence() {
  const a = 6, b = 3, c = 5;
  return [(a & b) === 2, a & (b === 3 ? 1 : 0), a | b ^ c, (a | b) ^ c, a << b + 1, (a << b) + 1, a & b | c, a & (b | c),
    a >> 1 < b, -a >>> 28, ~a & b, ~(a & b), a ^ b & c, (a ^ b) & c, a + b << c, a + (b << c)].map(show);
}
`;
    await expectNative(body, [
      "and",
      "or",
      "xor",
      "shl",
      "sar",
      "shr",
      "not",
      "compound",
      "members",
      "precedence",
    ]);
  });
});

describe("Stage 4: regex literals", () => {
  const body = `
export function grey() { const m = /Grey_-_(\\d+)/.exec("Grey_-_42"); return m === null ? null : [m[0], m[1], m.index]; }
export function globalFlag() { const re = /o/g; const out: number[] = []; while (re.exec("foo boo") !== null) out.push(re.lastIndex); return out; }
export function fresh() { const make = () => /a/g; const a = make(); a.exec("aa"); const b = make(); return [a === b, a.lastIndex, b.lastIndex, a.source, a.flags]; }
export function spelled() { return [/\\x61/.source, /a/.source, /[/]\\//.source, /a/.test("A"), /a/i.test("A")]; }
export function strings() { return ["a-b_c d".replace(/[-_]/g, "+"), ("x1y22".match(/\\d+/g) ?? []).join(","), "ab".search(/b/)]; }
export function split() { return "a b".split(/\\s/); }
`;

  it("runs on ESM and relaxed interpretation as natively, a fresh object per evaluation", async () => {
    await expectNative(
      body,
      ["grey", "globalFlag", "fresh", "spelled", "strings", "split"],
      ["esm", "relaxed"],
    );
  });

  it("refuses KST_EXECUTION_PROFILE_UNSUPPORTED on strict interpretation", async () => {
    await expectRefused(body, "strict", "RegexLit");
  });
});

describe("Stage 5: destructuring assignment", () => {
  const body = `
export function swap() { let a = 1, b = 2; [a, b] = [b, a]; return [a, b]; }
export function members() { const o = { k: 0, n: [0, 0] }; let i = 1; [o.k, o.n[i]] = [3, 4]; return o; }
export function defaults() { let a = 0, b = 0, c = 0; [a = 5, b = 6, c = a + 1] = [undefined, 2]; return [a, b, c]; }
export function rest() { let head = 0, tail: number[] = []; [head, , ...tail] = [1, 2, 3, 4]; return [head, tail]; }
export function nested() { let a = 0, b = 0, c = 0; [a, [b, { c }]] = [1, [2, { c: 3 }]]; return [a, b, c]; }
export function object() { let a = 0, b = "", r: object = {}; ({ a, k: b = "d", ...r } = { a: 1, x: 2, y: 3 }); return [a, b, r]; }
export function value() { let a = 0, b = 0; const v = [a, b] = [7, 8]; return [a, b, v]; }
export function signal() {
  const createSignal = (initial: number): [() => number, (next: number) => void] => {
    let current = initial;
    return [() => current, (next) => { current = next; }];
  };
  let get: () => number = () => 0;
  let set: (next: number) => void = () => {};
  [get, set] = createSignal(1);
  set(5);
  return get();
}
`;
  const names = ["swap", "members", "defaults", "rest", "nested", "object", "value", "signal"];
  const PATTERN_KINDS = [
    "AssignArrayPattern",
    "AssignObjectPattern",
    "AssignPatternProp",
    "AssignDefault",
    "AssignRest",
  ];

  it("runs on ESM and relaxed interpretation as natively", async () => {
    await expectNative(body, names, ["esm", "relaxed"]);
  });

  it("refuses KST_EXECUTION_PROFILE_UNSUPPORTED on strict interpretation", async () => {
    await expectRefused(body, "strict", PATTERN_KINDS);
  });
});

describe("Stage 8: exponentiation and the Math power functions", () => {
  it("`**`, `**=` and Math.pow, exp, log, log2, log10, cbrt and hypot match native evaluation", async () => {
    const body = `${SHOW}${OPERANDS}
export function power() { return operands.flatMap((a) => operands.map((b) => show(a ** b))); }
export function grouping() { const a = 2, b = 3, c = 2; return [a ** b ** c, (a ** b) ** c, (-a) ** b, a ** -b, -(a ** c), 2 * a ** b].map(show); }
export function compound() { let x = 3; x **= 2; const o = { n: 2 }; o.n **= 0.5; return [x, show(o.n)]; }
export function math() {
  return [Math.pow(2, 10), Math.pow(-8, 1 / 3), Math.exp(1), Math.log(10), Math.log2(1024), Math.log10(0.001), Math.cbrt(-27), Math.hypot(3, 4), Math.hypot(), Math.hypot(3, 4, 12), Math.hypot(1, 2, 2, 4, 10)].map(show);
}
export function callbacks() {
  return [[2, 3].map(Math.pow), [1, 10].map(Math.exp), [1, 10].map(Math.log), [1, 8].map(Math.log2), [1, 100].map(Math.log10), [8, 27].map(Math.cbrt)].map((row) => row.map(show));
}
export function hypotCallbacks() { return [[3, 4].map(Math.hypot).map(show), show([3, 4, 12].reduce(Math.hypot))]; }
`;
    await expectNative(body, ["power", "grouping", "compound"]);
    await expectNative(body, ["math", "callbacks"]);
    // `hypot` reads every argument: a callback's array argument converts to NaN, which strict
    // interpretation refuses to convert.
    await expectNative(body, ["hypotCallbacks"], ["esm", "relaxed"]);
    await expect((await serve(body, "strict"))("hypotCallbacks")).rejects.toThrow(
      /KST_INTERPRETED_FORM_UNSUPPORTED/,
    );
    // Strict interpretation refuses the `as` and the object method; relaxed converts the object.
    const convert = `export function convert() { const o = { valueOf() { return 3; } }; return [(o as any) ** 2, 2 ** (o as any)]; }\n`;
    await expectNative(convert, ["convert"], ["esm", "relaxed"]);
  });
});
