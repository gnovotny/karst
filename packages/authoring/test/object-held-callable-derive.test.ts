/**
 * A callable held by an object literal is followed by the retained-callable ledger as call
 * evidence only. Every shape a handler can reach it through must derive: the ledger never turns
 * such a member into a refusal, and it leaves server functions to server-operation admission.
 */
import { describe, expect, test } from "vitest";

import { deriveProject } from "../src/project-derive";

const PATH = "app/main.tsx";
const PINS = { programId: "object-held-program", activationId: "object-held-activation" };
const SERVER_BODY = '(value: string): Promise<string> { "use server"; return "object:" + value; }';

const derive = async (source: string) => {
  const project = await deriveProject([{ path: PATH, source }], {
    routing: undefined,
    artifactPins: PINS,
  });
  return {
    serverReferences: project.nativeServerReferences?.references.length ?? 0,
    // Callable rows as `owner@path`.
    callables: [...project.files[0]!.module.admittedClosures.values()]
      .filter((closure) => closure.occurrence.role === "callable")
      .map(
        (closure) =>
          `${closure.occurrence.owner.localName}@${closure.occurrence.occurrencePath.join(".")}`,
      )
      .sort(),
  };
};

test.each([
  [
    "a module-scope function",
    `const operations = { execute: async function ${SERVER_BODY} };`,
    "",
    "operations.execute",
  ],
  [
    "a module-scope arrow",
    'const operations = { execute: async (value: string): Promise<string> => { "use server"; return "o:" + value; } };',
    "",
    "operations.execute",
  ],
  [
    "a component-body function",
    "",
    `const operations = { execute: async function ${SERVER_BODY} };`,
    "operations.execute",
  ],
  [
    "a nested literal",
    `const operations = { inner: { execute: async function ${SERVER_BODY} } };`,
    "",
    "operations.inner.execute",
  ],
])(
  'a "use server" function held by %s derives with its one server reference',
  async (_name, moduleScope, body, callee) => {
    const derived = await derive(
      [
        moduleScope,
        "export function App() {",
        `  ${body}`,
        `  return <button onClick={() => void ${callee}("client")}>run</button>;`,
        "}",
        "",
      ].join("\n"),
    );
    expect(derived.serverReferences).toBe(1);
    // The ledger records the handler and nothing for the server function.
    expect(derived.callables).toHaveLength(1);
    expect(derived.callables[0]).toMatch(/^App@/u);
  },
);

test("a server function beside an ordinary member leaves only the ordinary member in the ledger", async () => {
  const derived = await derive(
    [
      "function save() {}",
      `const operations = { execute: async function ${SERVER_BODY}, press: () => save() };`,
      'export function App() { return <button onClick={() => { operations.press(); void operations.execute("c"); }}>run</button>; }',
      "",
    ].join("\n"),
  );
  expect(derived.serverReferences).toBe(1);
  expect(derived.callables.filter((row) => !row.startsWith("App@"))).toEqual([
    "operations@2.1.0",
    "save@",
  ]);
});

test.each([
  [
    "an async function",
    "const api = { run: async function () { await Promise.resolve(); } };",
    "",
    "() => void api.run()",
    ["api@2.0.0"],
  ],
  [
    "an async arrow as the handler",
    "const api = { run: async () => { await Promise.resolve(); } };",
    "",
    "api.run",
    ["api@2.0.0"],
  ],
  ["a method", "const api = { run() { return 1; } };", "", "() => api.run()", ["api@2.0.0"]],
  [
    "an async method in the component",
    "",
    "const api = { async run() { await Promise.resolve(); } };",
    "api.run",
    ["App@2.0.2.0.0"],
  ],
  [
    "a nested literal",
    "function save() {}",
    "const api = { a: { b: { run: () => save() } } };",
    "api.a.b.run",
    ["App@2.0.2.0.0.0.0.0.0", "save@"],
  ],
  // Not followed: a closed array and a call-valued member add no row.
  ["a closed array", "", "const api = { list: [() => 1] };", "() => api.list.length", []],
  [
    "a call-valued member",
    "function make() { return () => 1; }",
    "const api = { run: make() };",
    "api.run",
    [],
  ],
])("an object holding %s derives", async (_name, moduleScope, body, handler, rows) => {
  const derived = await derive(
    [
      moduleScope,
      "export function App() {",
      `  ${body}`,
      `  return <button onClick={${handler}}>run</button>;`,
      "}",
      "",
    ].join("\n"),
  );
  expect(derived.serverReferences).toBe(0);
  expect(derived.callables.filter((row) => !/^App@2\.\d+\.0\.0\.0\.0$/u.test(row))).toEqual(rows);
});

test.each([
  ["as a bare handler", "", "setN"],
  ["as a bare handler beside an object that names it", "const o = { setN };", "setN"],
  ["through an object member", "const o = { setN };", "o.setN"],
])("a module-scope destructured signal setter derives %s", async (_name, object, handler) => {
  await expect(
    derive(
      [
        'import { createSignal } from "solid-js";',
        "const [n, setN] = createSignal(0);",
        object,
        `export function App() { return <button onClick={${handler}}>{n()}</button>; }`,
        "",
      ].join("\n"),
    ),
  ).resolves.toMatchObject({ serverReferences: 0 });
});

// A member whose value is not a function or a name is not followed, whatever it contains. These
// opened before members were followed and must keep opening.
describe.each([
  [
    "module scope",
    (declaration: string, app: string) => `${declaration}\nexport function App() { ${app} }\n`,
  ],
  [
    "the component body",
    (declaration: string, app: string) => `export function App() { ${declaration}\n ${app} }\n`,
  ],
])("a member that is not a function, declared at %s", (_scope, program) => {
  const child =
    "function Child(props: { columns?: readonly unknown[]; handlers?: object }) { return <i>{String(props.columns?.length)}</i>; }\n";
  test.each([
    [
      "an array of objects holding functions",
      'const config = { columns: [{ header: "Name", cell: (row: { name: string }) => row.name }] };',
      "return <Child columns={config.columns} />;",
    ],
    [
      "a nested literal passed whole",
      "const api = { handlers: { press: () => {} } };",
      "return <Child handlers={api.handlers} />;",
    ],
    [
      "a conditional of two functions",
      "const api = { press: true ? () => {} : () => {} };",
      "return <button onClick={api.press}>x</button>;",
    ],
  ])("%s derives", async (_name, declaration, app) => {
    await expect(derive(child + program(declaration, app))).resolves.toMatchObject({
      serverReferences: 0,
    });
  });
});

test.each([
  [
    "module scope",
    (declaration: string) =>
      `${declaration}\nexport function App() { return <button onClick={api.press}>x</button>; }\n`,
  ],
  [
    "the component body",
    (declaration: string) =>
      `export function App() { ${declaration}\n return <button onClick={api.press}>x</button>; }\n`,
  ],
])(
  "a name destructured from a literal at %s is not read as that literal",
  async (_scope, program) => {
    // `api.press` is `save`. The outer `press` arrow and `other` are not what the handler calls.
    const derived = await derive(
      "function save() {}\nfunction other() {}\n" +
        program("const { api } = { api: { press: save }, press: () => other() };"),
    );
    expect(derived.callables).toEqual([]);
  },
);
