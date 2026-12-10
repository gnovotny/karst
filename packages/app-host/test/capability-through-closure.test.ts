/**
 * A capability call that reaches a server function through a closure keeps its edge in the route's
 * envelope: a real project publish and real client calls of `/_server/data/<reference>`. A `function`
 * declaration is the reference form each closure form must answer like.
 */
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { encodeTransportTuple } from "@karst/server-operation";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { PROJECT_BROWSER_CLIENT_HEADER } from "../../browser-shell/src/project-browser-protocol.js";
import { retainedProjectPublicationFromAcceptedRevision } from "../../project-service/src/publication-store.js";
import { acceptedServerArtifactOfPublishedFile } from "../../project-service/src/publication-reader.js";
import {
  browserClient,
  cleanupLifecycle,
  lifecycleFixture,
  releaseHeaders,
  startRuntime,
  waitForServed,
} from "../../project-service/test/helpers/program-lifecycle.js";
import type { RouteEntry } from "../src/artifact.js";
import { interpretedRoutesOf } from "./fixtures/nf.js";

const CALLS = ["Returned", "Awaited", "Floating"] as const;
type Call = (typeof CALLS)[number];
/**
 * Forms that run under every call. A form decides how the route reaches a closure, the call what
 * the route does with its result, so the others run returned only. One form per place the call sits:
 * in the closure's body, at a wrapper's call site, and in a closure made at module load.
 */
const EVERY_CALL: ReadonlySet<string> = new Set([
  "ConstArrow",
  "ConstWrapGrant",
  "LoadedWrapResult",
]);
const GRANT = 'Storage.grantUpload({ accept: "image/png" })';
const CREATE = 'create({ collection: "note", data: { title: "x" }, select: { id: true } })';

/** A statement list that calls `expression` as `call` says. */
const calling = (expression: string, call: Call): string =>
  call === "Returned"
    ? `return ${expression};`
    : call === "Awaited"
      ? `await ${expression}; return "ok";`
      : `${expression}; return "ok";`;

/** One server function to publish: `n` names its helpers, so rows share a module. */
interface Form {
  readonly declare: (n: string, call: Call) => string;
  readonly run: (n: string, call: Call) => string;
  readonly reference: string;
  /** A closure made at module load: the interpreter refuses these with KST_EXECUTION_PROFILE_UNSUPPORTED (`REFUSED`). */
  readonly moduleLoad?: true;
}

const viaHelper = (n: string): string => `return ${n}H();`;
/** A native callback on a helper's parameter, reading each element. */
const PARAM_MAP =
  'await Promise.all(rows.map((r) => (r.name === "a" ? act() : null))); return "ok";';
const viaRows = (n: string): string => `return ${n}H([{ name: "a" }, { name: "b" }]);`;
const viaHeld = (n: string, call: Call): string => calling(`${n}H()`, call);
const DECLARED = (n: string, call: Call): string =>
  `async function ${n}H() { ${calling("act()", call)} }`;
const DECLARED_DIRECT = (n: string, call: Call): string =>
  `async function ${n}H() { "use server"; ${calling(GRANT, call)} }`;
const FUNCTION_WRAP = (n: string): string => `async function ${n}Wrap(f) { return f(); }`;
const ARROW_WRAP = (n: string): string => `const ${n}Wrap = async (f) => f();`;
const wrapping = (callback: string) => (n: string, call: Call) =>
  calling(`${n}Wrap(() => ${callback})`, call);

const loadedClosure = (n: string): string =>
  `function ${n}Wrap(f) { return f; }\nconst ${n}I = ${n}Wrap(() => act());`;

/** Each closure form names the row it must answer like. References run through a `function`. */
const REFERENCES: Readonly<Record<string, Omit<Form, "reference">>> = {
  Map: {
    declare: (n) =>
      `async function ${n}H() { await Promise.all(["a"].map(() => act())); return "ok"; }`,
    run: viaHelper,
  },
  Replace: {
    declare: (n) => `function ${n}H() { return "a".replace("a", () => { act(); return "b"; }); }`,
    run: viaHelper,
  },
  ParamMap: { declare: (n) => `async function ${n}H(rows) { ${PARAM_MAP} }`, run: viaRows },
  Declared: { declare: DECLARED, run: viaHelper },
  DeclaredDirect: { declare: DECLARED_DIRECT, run: viaHelper },
  WrapAct: { declare: FUNCTION_WRAP, run: wrapping("act()") },
  WrapGrant: { declare: FUNCTION_WRAP, run: wrapping(GRANT) },
  WrapCreate: { declare: FUNCTION_WRAP, run: wrapping(CREATE) },
  WrapGrantInTry: {
    declare: FUNCTION_WRAP,
    run: (n, call) => `try { ${wrapping(GRANT)(n, call)} } catch { return "fallback"; }`,
  },
  Cell: {
    declare: (n) => `let ${n}Cell = 0;\nfunction ${n}H() { ${n}Cell += 1; return ${n}Cell; }`,
    run: viaHelper,
  },
};
const FORMS: Readonly<Record<string, Form>> = {
  ConstArrowMap: {
    declare: (n) =>
      `const ${n}H = async () => { await Promise.all(["a"].map(() => act())); return "ok"; };`,
    run: viaHelper,
    reference: "Map",
  },
  ConstArrowParamMap: {
    declare: (n) => `const ${n}H = async (rows) => { ${PARAM_MAP} };`,
    run: viaRows,
    reference: "ParamMap",
  },
  ConstArrowReplace: {
    declare: (n) => `const ${n}H = () => "a".replace("a", () => { act(); return "b"; });`,
    run: viaHelper,
    reference: "Replace",
  },
  ConstArrow: {
    declare: (n, call) => `const ${n}H = async () => { ${calling("act()", call)} };`,
    run: viaHelper,
    reference: "Declared",
  },
  ConstFunctionExpression: {
    declare: (n, call) => `const ${n}H = async function () { ${calling("act()", call)} };`,
    run: viaHelper,
    reference: "Declared",
  },
  ArrowInConstArrow: {
    declare: (n, call) =>
      `const ${n}H = async () => { const inner = async () => { ${calling("act()", call)} }; return inner(); };`,
    run: viaHelper,
    reference: "Declared",
  },
  ConstArrowToConstArrow: {
    declare: (n, call) =>
      `const ${n}Inner = async () => { ${calling("act()", call)} };\nconst ${n}H = async () => ${n}Inner();`,
    run: viaHelper,
    reference: "Declared",
  },
  ArrowDeclaredAfterItsCaller: {
    declare: (n, call) =>
      `const ${n}H = async () => ${n}Later();\nconst ${n}Later = async () => { ${calling("act()", call)} };`,
    run: viaHelper,
    reference: "Declared",
  },
  DeclarationToConstArrow: {
    declare: (n, call) =>
      `const ${n}Inner = async () => { ${calling("act()", call)} };\nasync function ${n}H() { return ${n}Inner(); }`,
    run: viaHelper,
    reference: "Declared",
  },
  ConstArrowHeldByAlias: {
    declare: (n, call) =>
      `const ${n}Inner = async () => { ${calling("act()", call)} };\nconst ${n}H = ${n}Inner;`,
    run: viaHelper,
    reference: "Declared",
  },
  UseServerConstArrow: {
    declare: (n, call) => `const ${n}H = async () => { "use server"; ${calling("act()", call)} };`,
    run: viaHelper,
    reference: "Declared",
  },
  UseServerConstArrowDirect: {
    declare: (n, call) => `const ${n}H = async () => { "use server"; ${calling(GRANT, call)} };`,
    run: viaHelper,
    reference: "DeclaredDirect",
  },
  UseServerLocalArrow: {
    declare: () => "",
    run: (_n, call) =>
      `const inner = async () => { "use server"; ${calling(GRANT, call)} }; return inner();`,
    reference: "DeclaredDirect",
  },
  ConstWrapAct: { declare: ARROW_WRAP, run: wrapping("act()"), reference: "WrapAct" },
  ConstWrapGrant: { declare: ARROW_WRAP, run: wrapping(GRANT), reference: "WrapGrant" },
  ConstWrapCreate: { declare: ARROW_WRAP, run: wrapping(CREATE), reference: "WrapCreate" },
  ConstWrapGrantInTry: {
    declare: ARROW_WRAP,
    run: REFERENCES.WrapGrantInTry!.run,
    reference: "WrapGrantInTry",
  },
  AliasOfArrow: {
    declare: (n, call) =>
      `const ${n}A = async () => { ${calling("act()", call)} };\nconst ${n}H = ${n}A;`,
    run: viaHelper,
    reference: "Declared",
  },
  ObjectOfArrow: {
    declare: (n, call) =>
      `const ${n}A = async () => { ${calling("act()", call)} };\nconst ${n}O = { h: ${n}A };`,
    run: (n) => `return ${n}O.h();`,
    reference: "Declared",
  },
  ObjectOfInlineArrow: {
    declare: (n, call) => `const ${n}O = { h: async () => { ${calling("act()", call)} } };`,
    run: (n) => `return ${n}O.h();`,
    reference: "Declared",
  },
  ObjectOfMethodThroughThis: {
    declare: (n, call) =>
      `const ${n}O = { h() { return this.g(); }, async g() { ${calling("act()", call)} } };`,
    run: (n) => `return ${n}O.h();`,
    reference: "Declared",
  },
  MemberAliasOfArrow: {
    declare: (n, call) =>
      `const ${n}A = async () => { ${calling("act()", call)} };\nconst ${n}O = { h: ${n}A };\nconst ${n}H = ${n}O.h;`,
    run: viaHelper,
    reference: "Declared",
  },
  ArrayOfArrow: {
    declare: (n, call) =>
      `const ${n}A = async () => { ${calling("act()", call)} };\nconst ${n}L = [${n}A];`,
    run: (n) => `return ${n}L[0]();`,
    reference: "Declared",
  },
  ConditionalOfArrow: {
    declare: (n, call) =>
      `const ${n}A = async () => { ${calling("act()", call)} };\nconst ${n}H = Math.random() < 2 ? ${n}A : null;`,
    run: (n) => `return ${n}H!();`,
    reference: "Declared",
  },
  WrapOfAlias: {
    declare: (n) =>
      `function ${n}Wrap(f) { return f; }\nconst ${n}Cb = () => act();\nconst ${n}H = ${n}Wrap(${n}Cb);`,
    run: viaHeld,
    reference: "HeldDeclared",
  },
  WrapOfAliasOfAlias: {
    declare: (n) =>
      `function ${n}Wrap(f) { return f; }\nconst ${n}Cb = () => act();\nconst ${n}D = ${n}Cb;\nconst ${n}H = ${n}Wrap(${n}D);`,
    run: viaHeld,
    reference: "HeldDeclared",
  },
  ConstArrowCell: {
    declare: (n) => `let ${n}Cell = 0;\nconst ${n}H = () => { ${n}Cell += 1; return ${n}Cell; };`,
    run: viaHelper,
    reference: "Cell",
  },
  LoadedWrapResult: {
    declare: (n) => `function ${n}Wrap(f) { return f; }\nconst ${n}H = ${n}Wrap(() => act());`,
    run: viaHeld,
    reference: "HeldDeclared",
    moduleLoad: true,
  },
  LoadedWrapClosure: {
    declare: (n) =>
      `function ${n}Wrap(f) { return () => f(); }\nconst ${n}H = ${n}Wrap(() => act());`,
    run: viaHeld,
    reference: "HeldDeclared",
    moduleLoad: true,
  },
  LoadedFactory: {
    declare: (n) => `function ${n}Make() { return () => act(); }\nconst ${n}H = ${n}Make();`,
    run: viaHeld,
    reference: "HeldDeclared",
    moduleLoad: true,
  },
  LoadedBind: {
    declare: (n) => `const ${n}H = act.bind(null);`,
    run: viaHeld,
    reference: "HeldDeclared",
    moduleLoad: true,
  },
  LoadedAlias: {
    declare: (n) => `${loadedClosure(n)}\nconst ${n}H = ${n}I;`,
    run: viaHeld,
    reference: "HeldDeclared",
    moduleLoad: true,
  },
  LoadedObject: {
    declare: (n) => `${loadedClosure(n)}\nconst ${n}O = { h: ${n}I };`,
    run: (n, call) => calling(`${n}O.h()`, call),
    reference: "HeldDeclared",
    moduleLoad: true,
  },
  LoadedMemberAlias: {
    declare: (n) => `${loadedClosure(n)}\nconst ${n}O = { h: ${n}I };\nconst ${n}H = ${n}O.h;`,
    run: viaHeld,
    reference: "HeldDeclared",
    moduleLoad: true,
  },
  LoadedArray: {
    declare: (n) => `${loadedClosure(n)}\nconst ${n}L = [${n}I];`,
    run: (n, call) => calling(`${n}L[0]()`, call),
    reference: "HeldDeclared",
    moduleLoad: true,
  },
  LoadedConditional: {
    declare: (n) => `${loadedClosure(n)}\nconst ${n}H = Math.random() < 2 ? ${n}I : null;`,
    run: (n, call) => calling(`${n}H!()`, call),
    reference: "HeldDeclared",
    moduleLoad: true,
  },
  LoadedThenAnotherCallAtLoad: {
    declare: (n) => `${loadedClosure(n)}\nconst ${n}F = Math.random();\nconst ${n}H = ${n}I;`,
    run: viaHeld,
    reference: "HeldDeclared",
    moduleLoad: true,
  },
};
/**
 * Closures another module exports, each answering like the `export function` form there. Their
 * group has three modules, with no import cycle (the interpreter refuses one): the group module
 * (`act`), the exports module importing `act`, and the routes module importing the exports.
 */
const IMPORTED: Readonly<
  Record<string, { readonly declare: (n: string) => string; readonly run: (n: string) => string }>
> = {
  ImportedDeclared: {
    declare: (n) => `export async function ${n}H() { return act(); }`,
    run: viaHelper,
  },
  ImportedConstArrow: {
    declare: (n) => `export const ${n}H = async () => { return act(); };`,
    run: viaHelper,
  },
  ImportedRecordMethod: {
    declare: (n) =>
      `export const ${n}O = { h() { return this.g(); }, async g() { return act(); } };`,
    run: (n) => `return ${n}O.h();`,
  },
  ImportedComputedRecord: {
    declare: (n) => `export const ${n}O = Object.freeze({ h: async () => act() });`,
    run: (n) => `return ${n}O.h();`,
  },
};
/** Data another module exports, which a route reads as on ESM (effects admission plan T4). */
const IMPORTED_DATA: readonly (readonly [
  form: string,
  declare: (n: string) => string,
  run: (n: string) => string,
  expected: unknown,
])[] = [
  ["Primitive", (n) => `export const ${n}K = 41;`, (n) => `return ${n}K + 1;`, 42],
  [
    "Object",
    (n) => `export const ${n}K = { a: 1, b: [2, 3] };`,
    (n) => `return ${n}K.a + ${n}K.b[1];`,
    4,
  ],
  [
    "Computed",
    (n) => `export const ${n}K = Object.freeze({ total: Math.max(2, 3) });`,
    (n) => `return ${n}K.total;`,
    3,
  ],
];
const ALL_REFERENCES: Readonly<Record<string, Omit<Form, "reference">>> = {
  ...REFERENCES,
  HeldDeclared: { declare: (n) => `async function ${n}H() { return act(); }`, run: viaHeld },
};
/** A definition the route does not run: the closure row, then its `function` reference. */
const UNREACHED: Readonly<
  Record<string, readonly [(n: string) => string, (n: string) => string, string, true?]>
> = {
  Uncalled: [
    (n) => `const ${n}H = () => act();`,
    (n) => `function ${n}H() { return act(); }`,
    'return "ok";',
  ],
  HeldNotCalled: [
    (n) => `const ${n}H = () => act();`,
    (n) => `function ${n}H() { return act(); }`,
    "const held = HELPER; return typeof held;",
  ],
  CalledByAnotherExport: [
    (n) =>
      `const ${n}H = () => act();\nexport async function ${n}Other() { "use server"; return ${n}H(); }`,
    (n) =>
      `function ${n}H() { return act(); }\nexport async function ${n}Other() { "use server"; return ${n}H(); }`,
    'return "ok";',
  ],
  CallbackInAnotherExport: [
    (n) =>
      `const ${n}Wrap = async (f) => f();\nexport async function ${n}Other() { "use server"; return ${n}Wrap(() => ${GRANT}); }`,
    (n) =>
      `async function ${n}Wrap(f) { return f(); }\nexport async function ${n}Other() { "use server"; return ${n}Wrap(() => ${GRANT}); }`,
    'return "ok";',
  ],
  LocalUncalled: [() => "", () => "", 'const unused = () => act(); return "ok";'],
  StoredButUnread: [
    (n) => `const ${n}M = new Map();\n${n}M.set("h", () => act());`,
    (n) => `const ${n}M = new Map();\n${n}M.set("h", () => 1);`,
    'return "ok";',
  ],
  LoadedUnread: [
    (n) => `function ${n}Wrap(f) { return f; }\nconst ${n}H = ${n}Wrap(() => act());`,
    (n) => `function ${n}H() { return act(); }`,
    'return "ok";',
    true,
  ],
  LoadedReadByAnotherExport: [
    (n) =>
      `function ${n}Wrap(f) { return f; }\nconst ${n}H = ${n}Wrap(() => act());\nexport async function ${n}Other() { "use server"; return ${n}H(); }`,
    (n) =>
      `function ${n}H() { return act(); }\nexport async function ${n}Other() { "use server"; return ${n}H(); }`,
    'return "ok";',
    true,
  ],
};

/**
 * Module values that hold no function reaching a call: the follow-or-refuse rule leaves them. A
 * top-level statement that declares nothing runs at load on every tier, so a route reads its write.
 */
const ADMITTED: readonly (readonly [string, string, string, unknown])[] = [
  ["MapOfData", 'const dataM = new Map();\ndataM.set("a", 1);', 'return dataM.get("a");', 1],
  ["LetCounter", "let dataC = 0;\ndataC += 1;", "return dataC;", 1],
  ["LetReassignedData", "let dataR = 0;\ndataR = 5;", "return dataR;", 5],
  ["LetPureFunction", "let dataF = (x) => x + 1;", "return dataF(1);", 2],
  [
    "CallbacksOnAModuleValue",
    `let todos: { title: string; t: string }[] = [];
const seen = new Map<string, number>();`,
    `const kept = todos.filter((t) => t.title.toLowerCase().includes("a"));
const sorted = todos.sort((a, b) => a.t.localeCompare(b.t));
seen.forEach((v) => String(v));
return [kept, todos.map((t) => String(t)), sorted, todos.find((t) => String(t)) ?? null, todos.some((t) => String(t))];`,
    [[], [], [], null, false],
  ],
  ["ReadsAValueAnotherRouteFilters", "", "return todos;", []],
  [
    "ReassignedMap",
    "let rows: unknown[] = [1];",
    "rows = rows.map((r) => String(r)); return rows;",
    ["1"],
  ],
  [
    "CallbacksResult",
    "let cbResult: unknown = null;\nfunction runCb(cb: () => unknown) { return cb(); }",
    "cbResult = runCb(() => String(1)); return cbResult;",
    "1",
  ],
  [
    "HelperWritingAnotherCell",
    "let hits = 0;\nfunction track(fn: () => unknown) { hits += 1; return fn(); }",
    "return track(() => String(hits));",
    "1",
  ],
  [
    "DataFromAHelperWithACallingArrow",
    "const cache = new Map<string, string[]>();\nfunction compute(k: string) { const label = () => String(k); return [label()]; }",
    'cache.set("a", compute("a")); return cache.get("a");',
    ["a"],
  ],
  [
    "ParameterShadowingAFunction",
    "function user() { return String(1); }\nconst log: unknown[] = [];\nfunction logValue(user: unknown) { log.push(user); }",
    "logValue(1); return log.length + user().length;",
    2,
  ],
];
/**
 * Top-level statements that declare nothing, which every tier runs at load: their own module, since
 * one more statement each puts `Admitted` over the interpreter's analysis key budget.
 */
const ADMITTED_AT_LOAD: readonly (readonly [string, string, string, unknown])[] = [
  ["LetIncremented", "let dataI = 0;\ndataI++;", "return dataI;", 1],
  [
    "LetWrittenByALoadTimeCall",
    "let dataB = 0;\nfunction bump() { dataB += 1; }\nbump();",
    "return dataB;",
    1,
  ],
  [
    "ObjectAssignedData",
    "const dataA: any = {};\nObject.assign(dataA, { v: 5 });",
    'return dataA.v ?? "MISSING";',
    5,
  ],
  [
    "DefinedPropertyData",
    'const dataD: any = {};\nObject.defineProperty(dataD, "v", { value: 5 });',
    'return dataD.v ?? "MISSING";',
    5,
  ],
  // Calls on authored arrays at load run as host calls on the interpreter too.
  [
    "LoadTimeReassignedMap",
    "let loadRows: unknown[] = [1];\nloadRows = loadRows.map((r) => String(r));",
    "return loadRows;",
    ["1"],
  ],
  [
    "LoadTimeFilter",
    'const loadTodos: { title: string }[] = [{ title: "a" }];\nconst kept = loadTodos.filter((t) => t.title.toLowerCase().includes("a"));',
    "return kept.length;",
    1,
  ],
];
/** Rows an interpreted owner refuses KST_AMBIENT_AUTHORITY_FORBIDDEN: a timer. */
const COMPILED_ONLY_ROWS: readonly (readonly [string, string, string, unknown])[] = [
  [
    "TimerHandle",
    "let timer: ReturnType<typeof setTimeout> | null = null;",
    "timer = setTimeout(() => String(1), 10); clearTimeout(timer); return 1;",
    1,
  ],
  [
    "LoadTimeTimerHandle",
    "let loadTimer: ReturnType<typeof setTimeout> | null = null;\nloadTimer = setTimeout(() => String(1), 10);\nclearTimeout(loadTimer);",
    "return 1;",
    1,
  ],
];

const ACT = `import { Storage } from "karst/storage";
export async function act() { "use server"; return ${GRANT}; }`;
const CLIENT_CALLS_RUN = `import { run } from "./actions";
export default function App() { return <button id="x" onClick={() => { void run(); }}>x</button>; }`;
// Every project runs effects analysis: the edges these cases check are the analysis' own.
const ANALYSIS_ON = { admission: { effectsAnalysis: true } };
const INTERPRETER_CONFIGURATION = {
  execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
  delivery: { ssr: false },
  agent: { protocols: ["source-edit"] },
  ...ANALYSIS_ON,
};
const CONFIGURATIONS = {
  "use esm": INTERPRETER_CONFIGURATION,
  "use interpreter": INTERPRETER_CONFIGURATION,
  default: ANALYSIS_ON,
} as const;
type Tier = keyof typeof CONFIGURATIONS;
const MODULE_STATE = [
  "KST_VALUE_HELD_IN_MODULE_STATE",
  "a route's effects cannot follow a function",
] as const;
const WRAPPED = "function wrap(f) { return f; }\nconst i = wrap(() => act());";
const LONG_NAME = "x".repeat(250);
const OVER_BUDGET = Array.from(
  { length: 300 },
  (_, i) => `const a${i}_${LONG_NAME} = () => act();`,
).join("\n");
/** A route that names every arrow: its summary key encodes each one's capture cell. */
const OVER_BUDGET_RUN = `return [${Array.from({ length: 300 }, (_, i) => `a${i}_${LONG_NAME}`).join(", ")}].length;`;

/**
 * What a project's opening must refuse, and with which code: never a hold, never a silent route. The
 * opening reports only its first refusal, so each row needs a project of its own; the other clear
 * function stores are `moduleValueStores` cases in nf-effects' module-cell test.
 */
const REFUSED: readonly (readonly [
  form: string,
  tiers: readonly Tier[],
  declarations: string,
  run: string,
  code: string,
  detail: string,
  repair?: string,
])[] = [
  [
    "a let arrow",
    ["use esm", "use interpreter"],
    "let h = () => act();",
    "return h();",
    "KST_VALUE_HELD_IN_MODULE_STATE",
    "'h'",
  ],
  [
    "a function a route writes into a let",
    ["default", "use esm"],
    "let h: () => unknown = () => 1;",
    "h = () => act(); return h();",
    "KST_VALUE_HELD_IN_MODULE_STATE",
    "'h'",
  ],
  // A destructuring assignment writes each leaf as a plain `=` does.
  [
    "a function a route writes into a let through a pattern",
    ["default", "use esm"],
    "let h: () => unknown = () => 1;\nlet n = 0;",
    "[n, h] = [1, () => act()]; return h();",
    "KST_VALUE_HELD_IN_MODULE_STATE",
    "'h'",
  ],
  [
    "a function a route writes into a let through an object pattern default",
    ["default", "use esm"],
    "let h: () => unknown = () => 1;",
    "({ h = () => act() } = {}); return h();",
    "KST_VALUE_HELD_IN_MODULE_STATE",
    "'h'",
  ],
  [
    "map.set at load",
    ["use esm", "use interpreter"],
    'const m = new Map();\nm.set("h", () => act());',
    'return m.get("h")();',
    ...MODULE_STATE,
    "keep-value-out-of-module-state",
  ],
  [
    "a factory's closure that keeps its argument",
    ["use esm", "use interpreter"],
    "function createStore() { let items: unknown[] = []; return { add: (x: unknown) => { items = [...items, x]; }, all: () => items }; }\nconst store = createStore();",
    "store.add(1); return store.all();",
    "KST_VALUE_HELD_IN_MODULE_STATE",
    "unknown future callback argument escaped",
    "keep-value-out-of-module-state",
  ],
  [
    "an alias of a stored-into value",
    ["use esm", "use interpreter"],
    'const m = new Map();\nm.set("h", () => act());\nconst g = m;',
    'return g.get("h")();',
    ...MODULE_STATE,
  ],
  [
    "a closure made at load",
    ["use interpreter"],
    WRAPPED,
    "return i();",
    "KST_EXECUTION_PROFILE_UNSUPPORTED",
    "unsupported-construct: i in src/actions.ts (KST_UNSUPPORTED_SOURCE_FORM: top-level: unsupported fork-local callable in binding 'i')",
  ],
  [
    "an alias of one",
    ["use interpreter"],
    `${WRAPPED}\nconst h = i;`,
    "return h();",
    "KST_EXECUTION_PROFILE_UNSUPPORTED",
    "unsupported-construct",
  ],
  [
    "a conditional of one",
    ["use interpreter"],
    `${WRAPPED}\nconst c = Math.random() < 2 ? i : null;`,
    "return c!();",
    "KST_EXECUTION_PROFILE_UNSUPPORTED",
    "unsupported-construct",
  ],
  [
    "the summary budget",
    ["use esm", "use interpreter"],
    OVER_BUDGET,
    OVER_BUDGET_RUN,
    "KST_ANALYZED_VALUE_TOO_LARGE",
    "exceeded",
  ],
  // No client call binds `act`, so a value use of it has no server reference.
  [
    "a bound declaration no client calls",
    ["default", "use esm", "use interpreter"],
    "const h = act.bind(null);",
    "return h();",
    "KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE",
    "used as a value",
  ],
  // Module code of a module that is not "use server" runs on the client too.
  [
    "an imported server function a module value holds",
    ["default", "use esm", "use interpreter"],
    'import { shared } from "./shared";\nconst ops = { shared };',
    "return ops.shared();",
    "KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE",
    "used as a value",
  ],
  // A call given a module value first may store its other arguments there.
  [
    "a function Object.assign stores in a module value",
    ["default", "use esm", "use interpreter"],
    "const box: { h?: () => unknown } = {};",
    "Object.assign(box, { h: () => act() }); return box.h!();",
    "KST_VALUE_HELD_IN_MODULE_STATE",
    "box",
  ],
  [
    "a function a route passes with a module value to a helper",
    ["default", "use esm", "use interpreter"],
    "const box: (() => unknown)[] = [];\nfunction addTo(list: (() => unknown)[], f: () => unknown) { list.push(f); }",
    "addTo(box, () => act()); return box[0]!();",
    "KST_VALUE_HELD_IN_MODULE_STATE",
    "box",
  ],
  // Another module's helper stores the callback: a later call of it would run `act` unseen.
  [
    "a callback another module's helper stores",
    ["default", "use esm", "use interpreter"],
    'import { register, fire } from "./registry";',
    "register(() => act()); return fire();",
    "KST_VALUE_HELD_IN_MODULE_STATE",
    "which stores it in module value 'stored'",
    "keep-value-out-of-module-state",
  ],
  // A helper that may store at all is taken to store every argument, however it does.
  [
    "a callback another module's helper stores through a local alias",
    ["default", "use esm", "use interpreter"],
    'import { registerAlias, fire } from "./registry";',
    "registerAlias(() => act()); return fire();",
    "KST_VALUE_HELD_IN_MODULE_STATE",
    "which stores it in module value 'stored'",
  ],
  [
    "a callback another module's helper stores through a bound push",
    ["default", "use esm", "use interpreter"],
    'import { registerBound, fire } from "./registry";',
    "registerBound(() => act()); return fire();",
    "KST_VALUE_HELD_IN_MODULE_STATE",
    "which stores it in module value",
  ],
  // Another module's function or value is charged to whoever reads it; module state hides the read.
  // Given first to a callee not proven to only call it, an imported function refuses there.
  [
    "another module's function a frozen record keeps in module state",
    ["default", "use esm", "use interpreter"],
    'import { h } from "./helpers";\nconst cache: { h: () => unknown }[] = [];',
    "cache.push(Object.freeze({ h })); return cache[0]!.h();",
    "KST_HELPER_CALL_TARGET_UNRESOLVED",
    "passes imported 'h' to 'Object.freeze'",
  ],
  [
    "a member of another module's value kept in module state",
    ["default", "use esm", "use interpreter"],
    'import { REC } from "./helpers";\nconst cache: (() => unknown)[] = [];',
    "cache.push(REC.k); return cache[0]!();",
    "KST_VALUE_HELD_IN_MODULE_STATE",
    "cache",
  ],
  [
    "a function pushed through a route-local alias of a module value",
    ["default", "use esm", "use interpreter"],
    "const box: (() => unknown)[] = [];",
    "const local = box; local.push(() => act()); return box[0]!();",
    "KST_VALUE_HELD_IN_MODULE_STATE",
    "box",
  ],
];

interface Row {
  readonly name: string;
  readonly group: string;
  readonly reference?: string;
  /** The module that exports the route, when not the group's. */
  readonly module?: string;
}

/**
 * One module per group: analysis cost and the summary key grow with a module's bindings, and a whole
 * test matrix in one module refuses on the interpreter as `abstract summary key length exceeded`.
 */
function moduleOf(
  tier: Tier,
  group: string,
): { readonly files: Readonly<Record<string, string>>; readonly rows: Row[] } {
  const rows: Row[] = [];
  const statements = [
    ...(tier === "default" ? [] : [`"${tier}";`]),
    'import { create, find } from "karst/db";',
    'import { Storage } from "karst/storage";',
    "let minted = 0;",
    `export async function act${group}() { "use server"; const grant = await ${GRANT}; minted += 1; return grant; }`,
    `export async function minted${group}() { "use server"; return minted; }`,
    `export async function notes${group}() { "use server"; return (await find({ collection: "note", select: { id: true }, limit: null })).length; }`,
  ];
  const add = (name: string, declarations: string, run: string, reference?: string): void => {
    if (declarations !== "") statements.push(declarations);
    statements.push(`export async function ${name}() { "use server"; ${run} }`);
    rows.push({ name, group, ...(reference === undefined ? {} : { reference }) });
  };
  for (const call of CALLS.filter((candidate) => candidate === group)) {
    const forms = Object.entries(FORMS).filter(
      ([form, { moduleLoad }]) =>
        !(moduleLoad === true && tier === "use interpreter") &&
        (call === "Returned" || EVERY_CALL.has(form)),
    );
    const references = new Set(forms.map(([, { reference }]) => reference));
    for (const [form, { declare, run }] of Object.entries(ALL_REFERENCES)) {
      if (!references.has(form)) continue;
      const name = `ref${form}${call}`;
      add(name, declare(name, call), run(name, call));
    }
    for (const [form, { declare, run, reference }] of forms) {
      const name = `is${form}${call}`;
      add(name, declare(name, call), run(name, call), `ref${reference}${call}`);
    }
  }
  if (group === "Admitted" || group === "AdmittedAtLoad") {
    for (const [form, declarations, run] of [
      ...(group === "Admitted"
        ? [...ADMITTED, ...(tier === "use esm" ? COMPILED_ONLY_ROWS : [])]
        : ADMITTED_AT_LOAD),
    ]) {
      statements.push(declarations);
      add(`admitted${form}`, "", run);
    }
  }
  if (group === "Unreached") {
    for (const [form, [closure, declared, run, moduleLoad]] of Object.entries(UNREACHED)) {
      if (moduleLoad === true && tier === "use interpreter") continue;
      const reference = `unreachedRef${form}`;
      add(reference, declared(reference), run.replace("HELPER", `${reference}H`));
      const name = `unreached${form}`;
      add(name, closure(name), run.replace("HELPER", `${name}H`), reference);
    }
    if (tier !== "use interpreter") {
      statements.push(
        "function loadedWrap(f) { return f; }",
        "const loadedAct = loadedWrap(() => act());",
        `export async function otherAct() { "use server"; return Storage.metadata({ ref: "none" }); }`,
        "const loadedOther = loadedWrap(() => otherAct());",
        'export async function loadedRunsOne() { "use server"; return loadedAct(); }',
        'export async function loadedRunsOther() { "use server"; return loadedOther(); }',
      );
      rows.push({ name: "loadedRunsOne", group }, { name: "loadedRunsOther", group });
    }
  }
  const directive = tier === "default" ? "" : `"${tier}";\n`;
  const files: Record<string, string> = { [`src/${group}.ts`]: `${statements.join("\n")}\n` };
  if (group === "Imported") {
    const exported: string[] = [];
    const routes: string[] = [];
    for (const [form, { declare, run }] of Object.entries(IMPORTED)) {
      const name = form === "ImportedDeclared" ? `ref${form}` : `is${form}`;
      exported.push(declare(name));
      routes.push(`export async function ${name}() { "use server"; ${run(name)} }`);
      rows.push({
        name,
        group,
        module: `${group}Routes`,
        ...(name === `ref${form}` ? {} : { reference: "refImportedDeclared" }),
      });
    }
    for (const [form, declare, run] of IMPORTED_DATA) {
      const name = `importedData${form}`;
      exported.push(declare(name));
      routes.push(`export async function ${name}() { "use server"; ${run(name)} }`);
      rows.push({ name, group, module: `${group}Routes` });
    }
    const names = exported.map((text) => /export (?:const|async function) (\w+)/.exec(text)![1]);
    // A server function passed as a value to another module's helper, in a server body.
    exported.push("export function consume(f) { return f(); }");
    routes.push(`export async function passesAct() { "use server"; return consume(act${group}); }`);
    rows.push({ name: "passesAct", group, module: `${group}Routes` });
    files[`src/${group}Exports.ts`] =
      `${directive}import { act } from "./${group}";\n${exported.join("\n")}\n`;
    files[`src/${group}Routes.ts`] =
      `${directive}import { act } from "./${group}";\nimport { ${names.join(", ")}, consume } from "./${group}Exports";\n${routes.join("\n")}\n`;
  }
  return {
    files: Object.fromEntries(
      Object.entries(files).map(([path, text]) => [
        path,
        text
          .replace(/\bact\(\)/g, `act${group}()`)
          .replace(/\bact\.bind\b/g, `act${group}.bind`)
          .replace(/\bimport \{ act \}/g, `import { act${group} }`),
      ]),
    ),
    rows,
  };
}

/** The routes of a served project, and real client calls of them. */
async function servedRoutes(fixture: Awaited<ReturnType<typeof lifecycleFixture>>) {
  const lane = await startRuntime(fixture);
  const selected = await waitForServed(lane, 0);
  const loaded = await lane.history.loadAcceptedRevision(selected);
  if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined) {
    throw new Error(JSON.stringify(loaded));
  }
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded,
    intent: loaded.material.deliveryIntent,
  });
  const serverFile = publication.material.files.find((file) => file.role === "server-artifact")!;
  const artifact = acceptedServerArtifactOfPublishedFile(serverFile, publication.material.files);
  const references = decodeNativeSolidDataOperations(
    artifact.nativeSolidDataOperations!,
  ).serverReferences;
  const routes = [...artifact.routes, ...interpretedRoutesOf(artifact)];
  const client = await browserClient(lane.runtime.browserUrl);
  const headers = {
    origin: new URL(lane.runtime.browserUrl).origin,
    [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
    ...releaseHeaders(client.current),
  };
  const encoded = encodeTransportTuple([]);
  if (!encoded.ok) throw new Error(encoded.failure.reason);
  let instance = 0;
  const call = async (name: string) => {
    const reference = references.find((row) => row.exportName === name)!;
    instance += 1;
    const response = await fetch(
      new URL(
        `/_server/data/${encodeURIComponent(reference.serverReferenceId)}`,
        lane.runtime.browserUrl,
      ),
      {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          "x-server-function-format": "8",
          "x-server-function-instance": `server-function:${instance}`,
        },
        body: encoded.encoded.slice(encoded.encoded.indexOf("\n") + 1),
      },
    );
    const text = await response.text();
    return { status: response.status, value: JSON.parse(text) };
  };
  return {
    routeOf: (name: string) => routes.find((route) => route.path.endsWith(`/${name}`))!,
    call,
  };
}

/** A route's effects with its own helpers' names removed, so a form compares with its reference. */
const effectsOf = (route: RouteEntry, own: string): readonly string[] =>
  route.envelope.effects
    .flatMap((effect) =>
      effect.subject.includes(`#${own}`)
        ? []
        : [`${effect.kind} ${effect.subject.replaceAll(own, "OWN")}`],
    )
    .sort();

// Server modules of the default configuration run on the ESM executor, as "use esm" ones do.
describe.each([["use interpreter"], ["use esm"]] as const)(
  "%s: a capability call through a closure",
  (tier) => {
    const modules = [...CALLS, "Unreached", "Admitted", "AdmittedAtLoad", "Imported"].map(
      (group) => ({
        group,
        ...moduleOf(tier, group),
      }),
    );
    const rows = modules.flatMap((module) => module.rows);
    let routeOf: (name: string) => RouteEntry;
    let call: (name: string) => Promise<{ readonly status: number; readonly value: unknown }>;

    // `waitForServed` polls with `expect.poll`, which runs only inside a test.
    it("publishes the project", async () => {
      const fixture = await lifecycleFixture(
        {
          "src/app.tsx": `${modules
            .flatMap(({ group, rows: moduleRows }) =>
              [group, `${group}Routes`].flatMap((module) => {
                const names = [
                  ...(module === group ? [`minted${group}`, `notes${group}`] : []),
                  ...moduleRows
                    .filter((row) => (row.module ?? group) === module)
                    .map((row) => row.name),
                ];
                return names.length === 0
                  ? []
                  : [`import { ${names.join(", ")} } from "./${module}";`];
              }),
            )
            .join("\n")}
export default function App() { return <button id="x" onClick={() => { ${modules
            .flatMap(({ group, rows: moduleRows }) => [
              `minted${group}`,
              `notes${group}`,
              ...moduleRows.map((row) => row.name),
            ])
            .map((name) => `void ${name}();`)
            .join(" ")} }}>x</button>; }`,
          ...Object.assign({}, ...modules.map(({ files }) => files)),
          "src/schema.ts":
            'import { collection } from "karst/db"; export const Note = collection("note", { title: { type: "text", required: true } });',
        },
        CONFIGURATIONS[tier],
      );
      ({ routeOf, call } = await servedRoutes(fixture));
    }, 180_000);
    afterAll(cleanupLifecycle, 120_000);

    const counted = async (name: string): Promise<number> => {
      const answer = await call(name);
      expect(answer.status, JSON.stringify(answer.value)).toBe(200);
      return answer.value as number;
    };
    /** The answer's status and shape, and what the call left behind. */
    const observe = async (name: string, group: string) => {
      const before = {
        grants: await counted(`minted${group}`),
        rows: await counted(`notes${group}`),
      };
      const answer = await call(name);
      return {
        status: answer.status,
        value:
          typeof answer.value === "string" && answer.value.includes(".")
            ? "<grant>"
            : typeof answer.value === "object" && answer.value !== null && "id" in answer.value
              ? "<row>"
              : typeof answer.value === "object" && answer.value !== null && "code" in answer.value
                ? answer.value.code
                : answer.value,
        finishedGrants: (await counted(`minted${group}`)) - before.grants,
        rows: (await counted(`notes${group}`)) - before.rows,
      };
    };

    it("runs the reference forms when their result is returned or awaited", async () => {
      expect(await observe("refDeclaredReturned", "Returned")).toEqual({
        status: 200,
        value: "<grant>",
        finishedGrants: 1,
        rows: 0,
      });
      expect(await observe("refDeclaredAwaited", "Awaited")).toEqual({
        status: 200,
        value: "ok",
        finishedGrants: 1,
        rows: 0,
      });
      expect(await observe("refParamMapReturned", "Returned")).toEqual({
        status: 200,
        value: "ok",
        finishedGrants: 1,
        rows: 0,
      });
      expect(effectsOf(routeOf("refParamMapReturned"), "refParamMapReturned")).toContain(
        "calls storage.grantUpload",
      );
      // The `export function` form the imported closures answer like.
      expect(await observe("refImportedDeclared", "Imported")).toEqual({
        status: 200,
        value: "<grant>",
        finishedGrants: 1,
        rows: 0,
      });
      expect(effectsOf(routeOf("refImportedDeclared"), "refImportedDeclared")).toContain(
        "calls storage.grantUpload",
      );
      expect(await observe("refWrapCreateReturned", "Returned")).toEqual({
        status: 200,
        value: "<row>",
        finishedGrants: 0,
        rows: 1,
      });
    });

    it("charges a server function passed as a value to another module's helper", async () => {
      expect(effectsOf(routeOf("passesAct"), "passesAct")).toContain("calls storage.grantUpload");
      expect(await observe("passesAct", "Imported")).toEqual({
        status: 200,
        value: "<grant>",
        finishedGrants: 1,
        rows: 0,
      });
    });

    it.each(IMPORTED_DATA)(
      "reads another module's %s const with no capability",
      async (form, _declare, _run, expected) => {
        const name = `importedData${form}`;
        expect(effectsOf(routeOf(name), name)).toEqual([]);
        expect(routeOf(name).capabilityImports ?? []).toEqual([]);
        expect(await call(name)).toEqual({ status: 200, value: expected });
      },
    );

    it.each(rows.filter((row) => row.name.startsWith("is")))(
      "$name keeps its edges and answers as $reference does",
      async ({ name, group, reference }) => {
        expect(effectsOf(routeOf(name), name)).toEqual(effectsOf(routeOf(reference!), reference!));
        expect(routeOf(name).capabilityImports ?? []).toEqual(
          routeOf(reference!).capabilityImports ?? [],
        );
        expect(await observe(name, group)).toEqual(await observe(reference!, group));
      },
    );

    it.each(rows.filter((row) => row.name.startsWith("unreached") && row.reference))(
      "$name adds nothing beyond $reference",
      ({ name, reference }) => {
        expect(effectsOf(routeOf(name), name)).toEqual(effectsOf(routeOf(reference!), reference!));
        expect(routeOf(name).capabilityImports ?? []).toEqual([]);
      },
    );

    it.each([...ADMITTED, ...ADMITTED_AT_LOAD, ...(tier === "use esm" ? COMPILED_ONLY_ROWS : [])])(
      "admits and runs %s",
      async (form, _declarations, _run, expected) => {
        const answer = await call(`admitted${form}`);
        expect(answer).toEqual({ status: 200, value: expected });
      },
    );

    it.runIf(tier !== "use interpreter")(
      "charges a closure made at module load only to the route that reads it",
      () => {
        const subjectsOf = (name: string) =>
          routeOf(name).envelope.effects.map((row) => row.subject);
        expect(subjectsOf("loadedRunsOne")).toContain("storage.grantUpload");
        expect(subjectsOf("loadedRunsOne")).not.toContain("storage");
        expect(subjectsOf("loadedRunsOther")).toContain("storage");
        expect(subjectsOf("loadedRunsOther")).not.toContain("storage.grantUpload");
      },
    );
  },
);

describe("a module value the walk cannot follow", () => {
  afterEach(cleanupLifecycle, 120_000);

  it.each(
    REFUSED.flatMap(([form, tiers, declarations, run, code, detail, repair]) =>
      tiers.map((tier) => ({ form, tier, declarations, run, code, detail, repair })),
    ),
  )(
    "$tier refuses $form with $code at publish",
    async ({ tier, declarations, run, code, detail, repair }) => {
      const directive = tier === "default" ? "" : `"${tier}";\n`;
      const fixture = await lifecycleFixture(
        {
          "src/actions.ts": `${directive}${ACT}\n${declarations}\nexport async function run() { "use server"; ${run} }\n`,
          "src/shared.ts": `${directive}${ACT.replace("function act(", "function shared(")}\n`,
          "src/helpers.ts": `${directive}${ACT.replace("function act(", "function helped(")}
export function h() { return helped(); }
export const REC = { k: () => helped() };
`,
          "src/registry.ts": `${directive}const stored: (() => unknown)[] = [];
export function register(f: () => unknown) { stored.push(f); }
export function registerAlias(f: () => unknown) { const g = f; stored.push(g); }
const add = stored.push.bind(stored);
export function registerBound(f: () => unknown) { add(f); }
export function fire() { return stored[0]!(); }
`,
          "src/app.tsx": CLIENT_CALLS_RUN,
        },
        CONFIGURATIONS[tier],
      );
      const refusal = await startRuntime(fixture).then(
        () => undefined,
        (error: Error & { cause?: { diagnostics?: readonly { repair?: { id: string } }[] } }) =>
          error,
      );
      expect(refusal?.message).toContain(`final project opening was refused (${code}`);
      expect(refusal?.message).toContain(detail);
      if (repair !== undefined) expect(refusal?.cause?.diagnostics?.[0]?.repair?.id).toBe(repair);
    },
    120_000,
  );
});

/** One form of #1355: `put` stores a function, `run` calls it. `leaf` is the call it makes. */
const LOST: readonly (readonly [
  form: string,
  declarations: string,
  put: (leaf: string) => string,
  run: string,
])[] = [
  [
    "a local alias pushed",
    "const box: (() => unknown)[] = [];",
    (leaf) => `const f = () => ${leaf}; box.push(f);`,
    "box[0]()",
  ],
  [
    "a promise resolving to a function through then",
    "let held: Promise<() => unknown> = Promise.resolve(() => 1);",
    (leaf) => `held = Promise.resolve(0).then(() => () => ${leaf});`,
    "(await held)()",
  ],
  [
    "a promise resolving to a function through new Promise",
    "let held: Promise<() => unknown> = Promise.resolve(() => 1);",
    (leaf) => `held = new Promise((resolve) => { resolve(() => ${leaf}); });`,
    "(await held)()",
  ],
  [
    "a for-of push",
    "const box: (() => unknown)[] = [];",
    (leaf) => `for (const f of [() => ${leaf}]) box.push(f);`,
    "box[0]()",
  ],
  [
    "a store reached through a getter",
    "const box = new Map<string, () => unknown>();\nfunction getBox() { return box; }",
    (leaf) => `getBox().set("h", () => ${leaf});`,
    'box.get("h")!()',
  ],
  [
    "a member set from an imported factory",
    'import { makeIt } from "./registry";\nconst box: { h?: () => unknown } = {};',
    (leaf) => `box.h = makeIt(() => ${leaf});`,
    "box.h!()",
  ],
];

const lostForm = (name: string) => LOST.find(([form]) => form === name)!;
/** Forms the interpreter's own module-cell and global rules refuse before this check. */
const INTERPRETER_REFUSES: ReadonlyMap<string, string> = new Map([
  ["a local alias pushed", "KST_VALUE_HELD_IN_MODULE_STATE"],
  ["a for-of push", "KST_VALUE_HELD_IN_MODULE_STATE"],
]);

const LOST_TIERS = [
  ["use esm", "E"],
  ["use interpreter", "I"],
] as const;
/** One #1355 case: `key` suffixes its module's exports, so every case shares one project. */
interface LostCase {
  readonly tier: (typeof LOST_TIERS)[number][0];
  readonly form: string;
  readonly key: string;
  /** What the stored function calls. */
  readonly leaf: "act" | "write";
}
const LOST_CASES: readonly LostCase[] = LOST_TIERS.flatMap(([tier, prefix]) => [
  ...LOST.flatMap(([form], index) =>
    tier === "use interpreter" && INTERPRETER_REFUSES.has(form)
      ? []
      : [{ tier, form, key: `${prefix}${index}`, leaf: "act" as const }],
  ),
  { tier, form: "a store reached through a getter", key: `${prefix}W`, leaf: "write" as const },
]);

/** A project of #1355 cases, each in its own module with its own registry and counter. */
function lostSources(cases: readonly LostCase[], floating: boolean): Record<string, string> {
  const sources: Record<string, string> = {};
  const exports: [file: string, names: string[]][] = [];
  for (const { tier, form, key, leaf } of cases) {
    const [, declarations, put, run] = lostForm(form);
    if (declarations.includes('"./registry"')) {
      sources[`src/registry${key}.ts`] = `"${tier}";
export function makeIt(f: () => unknown) { return () => f(); }
`;
    }
    sources[`src/lost${key}.ts`] = `"${tier}";
import { create, find } from "karst/db";
import { Storage } from "karst/storage";
${declarations.replace('"./registry"', `"./registry${key}"`)}
let minted = 0;
export async function act${key}() { "use server"; const grant = await ${GRANT}; minted += 1; return grant; }
export async function write${key}() { "use server"; return create({ collection: "other", data: { title: "x" }, select: { id: true } }); }
export async function put${key}() { "use server"; ${put(`${leaf}${key}()`)} return true; }
export async function runAwaited${key}() { "use server"; return await ${run}; }
export async function runFloating${key}() { "use server"; void ${run}; return "ok"; }
export async function counts${key}() { "use server"; return [minted, (await find({ collection: "other", select: { id: true }, limit: null })).length]; }
`;
    exports.push([
      `lost${key}`,
      ["act", "write", "put", "runAwaited", "runFloating", "counts"].map((name) => name + key),
    ]);
  }
  // A promise the route does not await rejects: it is logged, and later requests are served.
  for (const [tier, prefix] of floating ? LOST_TIERS : []) {
    sources[`src/floating${prefix}.ts`] = `"${tier}";
import { Storage } from "karst/storage";
export async function floatingGrant${prefix}() { "use server"; void Storage.grantUpload({ accept: "" }); return "ok"; }
export async function floatingThrow${prefix}() { "use server"; const fail = async () => { throw new Error("x"); }; void fail(); return "ok"; }
export async function ok${prefix}() { "use server"; return 1; }
`;
    exports.push([
      `floating${prefix}`,
      ["floatingGrant", "floatingThrow", "ok"].map((name) => name + prefix),
    ]);
  }
  sources["src/schema.ts"] =
    'import { collection } from "karst/db"; export const Other = collection("other", { title: { type: "text" } });';
  sources["src/app.tsx"] = `${exports
    .map(([file, names]) => `import { ${names.join(", ")} } from "./${file}";`)
    .join("\n")}
export default function App() { return <button id="x" onClick={() => { ${exports
    .flatMap(([, names]) => names)
    .map((name) => `void ${name}();`)
    .join(" ")} }}>x</button>; }`;
  return sources;
}

// #1355: the check is syntactic. These pin today's behaviour, so a later fix knows what it changes.
// Both tiers share one configuration, so every served case and both floating rejections share one
// project; a case's module, registry and counter are its own.
describe("a stored function the check misses", () => {
  let routeOf: (name: string) => RouteEntry;
  let call: (name: string) => Promise<{ readonly status: number; readonly value: unknown }>;

  it("publishes the project", async () => {
    ({ routeOf, call } = await servedRoutes(
      await lifecycleFixture(lostSources(LOST_CASES, true), INTERPRETER_CONFIGURATION),
    ));
  }, 180_000);
  afterAll(cleanupLifecycle, 120_000);

  it.each(LOST_CASES.filter((lost) => lost.leaf === "act"))(
    "$tier: $form loses the edge: awaited 403 KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS, floating 200 with nothing run",
    async ({ key }) => {
      expect(
        routeOf(`runAwaited${key}`).envelope.effects.filter((row) => row.kind === "writes"),
      ).toEqual([]);
      expect(await call(`put${key}`)).toMatchObject({ status: 200, value: true });
      expect(await call(`runAwaited${key}`)).toMatchObject({
        status: 403,
        value: { code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS" },
      });
      expect(await call(`runFloating${key}`)).toEqual({ status: 200, value: "ok" });
      // The floating KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS rejection is logged; the version keeps serving.
      expect(await call(`counts${key}`)).toEqual({ status: 200, value: [0, 0] });
    },
  );

  it.each(LOST_CASES.filter((lost) => lost.leaf === "write"))(
    "$tier: a stored data write without the route's edge refuses KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS and writes nothing",
    async ({ key }) => {
      expect(
        routeOf(`runAwaited${key}`).envelope.effects.filter((row) => row.kind === "writes"),
      ).toEqual([]);
      await call(`put${key}`);
      // The route's envelope declares no write, so the write is refused as the host refuses one.
      expect(await call(`runAwaited${key}`)).toMatchObject({
        status: 403,
        value: { code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS" },
      });
      expect(await call(`counts${key}`)).toEqual({ status: 200, value: [0, 0] });
      // Floating, the refused write cannot fail its answered request: it is logged, and the
      // version keeps serving.
      expect(await call(`runFloating${key}`)).toEqual({ status: 200, value: "ok" });
      expect(await call(`counts${key}`)).toEqual({ status: 200, value: [0, 0] });
    },
  );

  it.each(LOST_TIERS)("%s: a floating rejection keeps the version serving", async (_, prefix) => {
    for (const name of [`floatingGrant${prefix}`, `floatingThrow${prefix}`]) {
      expect(await call(name)).toEqual({ status: 200, value: "ok" });
      expect(await call(`ok${prefix}`)).toEqual({ status: 200, value: 1 });
    }
  });
});

// The opening refuses a project at its first refusal, so each form needs a project of its own.
describe("use interpreter: a stored function its own rules refuse first", () => {
  afterEach(cleanupLifecycle, 120_000);

  it.each([...INTERPRETER_REFUSES])("%s refuses %s at publish", async (form, code) => {
    const fixture = await lifecycleFixture(
      lostSources([{ tier: "use interpreter", form, key: "R", leaf: "act" }], false),
      INTERPRETER_CONFIGURATION,
    );
    await expect(startRuntime(fixture).then((lane) => waitForServed(lane, 0))).rejects.toThrow(
      `final project opening was refused (${code}`,
    );
  });
});
