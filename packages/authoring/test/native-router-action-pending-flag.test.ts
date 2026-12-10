// KST_ACTION_PENDING_SIGNAL_UNSUPPORTED: a `createSignal` pending flag set and reset around a Router action call in one tick.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

import { deriveProject } from "../src/project-derive";

const PINS = Object.freeze({
  programId: "program:action-pending-flag",
  activationId: "activation:action-pending-flag",
});

const derive = (sources: readonly { path: string; source: string }[]) =>
  deriveProject(sources, { routing: undefined, artifactPins: PINS });

/** A one-module routed project around the product-agent run's submit handler. */
function project(input: {
  readonly flag?: "createSignal" | "createOptimistic";
  readonly handler: string;
  readonly declarations?: string;
  readonly controls?: string;
  readonly action?: string;
  readonly invoker?: string;
}): string {
  const flag = input.flag ?? "createSignal";
  return `import { ${flag === "createSignal" ? "createSignal" : "createOptimistic, createSignal"} } from "solid-js";
import { action, defineRoutes, useAction } from "@solidjs/router";

export async function addTask(title: string): Promise<boolean> {
  "use server";
  return title.trim().length > 0;
}
export async function addToList(list: string, title: string): Promise<boolean> {
  "use server";
  return list.length > 0 && title.trim().length > 0;
}
const add = action(addTask);
const addTo = action(addToList);

export function Tasks() {
  const addTaskAction = ${input.invoker ?? "useAction(add)"};
  const [title, setTitle] = createSignal("");
  const [busy, setBusy] = ${flag}(false);
  const [message, setMessage] = createSignal("");${input.declarations ?? ""}
  return (
    <form onSubmit={async event => {
      event.preventDefault();
${input.handler}
    }}>
      <input value={title()} onInput={event => setTitle(event.currentTarget.value)} />
      <button type="submit" disabled={busy()}>{busy() ? "Adding…" : "Add task"}</button>${input.controls ?? ""}
      <p role="status">{message()}</p>
    </form>
  );
}

export const routes = defineRoutes([{ path: "/", component: Tasks }]);
`;
}

/** The run's handler: Set, the call inside an `if` test inside `try`, Reset in `finally`. */
const RUN_HANDLER = `      if (busy()) return;
      setBusy(true);
      try { if (await addTaskAction(title())) { setMessage("Task added."); setTitle(""); } }
      catch (error) { setMessage(String(error)); } finally { setBusy(false); }`;

const RUN = project({ handler: RUN_HANDLER });

function guidanceSources() {
  const guidance = ["server-operations", "data"]
    .map((topic) =>
      readFileSync(
        new URL(`../../../packages/authoring-surface/guidance/${topic}.md`, import.meta.url),
        "utf8",
      ),
    )
    .join("\n");
  const sources = [...guidance.matchAll(/^```tsx\n([\s\S]*?)^```/gm)]
    .flatMap((block) => block[1]!.split(/(?=^\/\/ file: )/m))
    .flatMap((source) => {
      const header = /^\/\/ file: (src\/[^\n]+)\n/.exec(source);
      return header === null ? [] : [{ path: header[1]!, source: source.slice(header[0].length) }];
    });
  return (
    [
      ["src/server/task.ts", 'export const Task = collection("task"'],
      ["src/operations.tsx", "export async function addTask"],
      ["src/routes/index.tsx", "export default function Tasks()"],
      ["src/routes/tasks/[id].tsx", "export default function TaskPage()"],
    ] as const
  ).map(([path, marker]) => {
    const source = sources.find((row) => row.path === path && row.source.includes(marker));
    if (source === undefined) throw new Error(`guidance is missing ${path} marker ${marker}`);
    return source;
  });
}

describe("Router action pending flag (KST_ACTION_PENDING_SIGNAL_UNSUPPORTED)", () => {
  test("the run's createSignal flag refuses with the Set, declaration and call", async () => {
    const error = await derive([{ path: "src/app.tsx", source: RUN }]).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toMatchObject({
      code: "KST_ACTION_PENDING_SIGNAL_UNSUPPORTED",
      fault: "user",
      params: { path: "src/app.tsx", setter: "setBusy", getter: "busy" },
      repair: { id: "use-create-optimistic" },
    });
    const { params, message } = error as {
      params: {
        start: number;
        end: number;
        declaration: { start: number; end: number };
        call: { start: number; end: number };
      };
      message: string;
    };
    expect(RUN.slice(params.start, params.end)).toBe("setBusy(true)");
    expect(RUN.slice(params.declaration.start, params.declaration.end)).toMatch(
      /^const \[busy, setBusy\] = createSignal\(false\)/u,
    );
    expect(RUN.slice(params.call.start, params.call.end)).toBe("addTaskAction(title())");
    const before = RUN.slice(0, params.call.start).split("\n");
    expect(message).toContain(
      `addTaskAction(...) at src/app.tsx:${before.length}:${before.at(-1)!.length + 1}`,
    );
    expect(message).toContain("Declare busy with createOptimistic(false)");
  });

  test("the run's handler with a createOptimistic flag is admitted", async () => {
    await expect(
      derive([
        {
          path: "src/app.tsx",
          source: project({ flag: "createOptimistic", handler: RUN_HANDLER }),
        },
      ]),
    ).resolves.toBeDefined();
  });

  test("the guidance's Tasks entry is admitted", async () => {
    await expect(derive(guidanceSources())).resolves.toBeDefined();
  });

  // Each case differs from the refused `setBusy(true); try { await call } finally { reset }` in the
  // one §2 condition it names.
  test.each([
    // Call: not a census call row.
    [
      "a non-action async function in the call position",
      `      setBusy(true);
      try { await save(title()); } finally { setBusy(false); }`,
      "\n  const save = async (value: string) => value.length > 0;",
    ],
    // Set: none, or not reaching the call in the same tick.
    [
      "a write only after the await",
      `      try { await addTaskAction(title()); } finally { setBusy(false); }`,
      "",
    ],
    [
      "a Set separated from the call by an await",
      `      setBusy(true);
      await tick();
      try { await addTaskAction(title()); } finally { setBusy(false); }`,
      "\n  const tick = () => Promise.resolve();",
    ],
    [
      "a Set inside a branch that returns before the call",
      `      if (busy()) return;
      if (title().trim() === "") { setBusy(true); return; }
      try { await addTaskAction(title()); } finally { setBusy(false); }`,
      "",
    ],
    [
      "a call inside a branch body after the Set",
      `      setBusy(true);
      if (title() !== "") { await addTaskAction(title()); }
      setBusy(false);`,
      "",
    ],
    [
      "a call inside a nested function",
      `      setBusy(true);
      try { await Promise.all([title()].map(value => addTaskAction(value))); } finally { setBusy(false); }`,
      "",
    ],
    [
      "a call in a short-circuit right operand",
      `      setBusy(true);
      try { await (title() !== "" && addTaskAction(title())); } finally { setBusy(false); }`,
      "",
    ],
    [
      "a call in a conditional arm",
      `      setBusy(true);
      try { await (title() === "" ? Promise.resolve(false) : addTaskAction(title())); } finally { setBusy(false); }`,
      "",
    ],
    // The call's own arguments run first: an await there moves the call to a later tick.
    [
      "an awaited argument",
      `      setBusy(true);
      try { await addTaskAction(await prep()); } finally { setBusy(false); }`,
      "\n  const prep = async () => title();",
    ],
    [
      "an await inside a template argument",
      `      setBusy(true);
      try { await addTaskAction(\`\${await prep()}\`); } finally { setBusy(false); }`,
      "\n  const prep = async () => title();",
    ],
    [
      "an awaited argument of an optional call",
      `      setBusy(true);
      try { await addTaskAction?.(String(await prep())); } finally { setBusy(false); }`,
      "\n  const prep = async () => title();",
    ],
    // Reset: none, or not on every normal path after the call.
    [
      "a Set and call with no Reset",
      `      setBusy(true);
      await addTaskAction(title());`,
      "",
    ],
    [
      "a Reset only in catch",
      `      setBusy(true);
      try { await addTaskAction(title()); } catch { setBusy(false); }`,
      "",
    ],
    [
      "a conditional Reset",
      `      setBusy(true);
      const ok = await addTaskAction(title());
      if (!ok) setBusy(false);`,
      "",
    ],
    [
      "a later Reset skipped by a return",
      `      setBusy(true);
      if (!(await addTaskAction(title()))) return;
      setBusy(false);`,
      "",
    ],
  ])("%s is admitted", async (_name, handler, declarations) => {
    await expect(
      derive([{ path: "src/app.tsx", source: project({ handler, declarations }) }]),
    ).resolves.toBeDefined();
  });

  test("a straight-line Reset after the call refuses", async () => {
    const handler = `      setBusy(true);
      await addTaskAction(title());
      setBusy(false);`;
    await expect(
      derive([{ path: "src/app.tsx", source: project({ handler }) }]),
    ).rejects.toMatchObject({ code: "KST_ACTION_PENDING_SIGNAL_UNSUPPORTED" });
  });

  // Exclusivity reads one module, so an exported flag that another module may write is admitted.
  test.each([
    ["an unexported module-level flag refuses", "", false],
    ["an exported flag written in another module is admitted", "export ", true],
  ])("%s", async (_name, exported, admitted) => {
    const source = RUN.replace("  const [busy, setBusy] = createSignal(false);\n", "").replace(
      "export function Tasks()",
      `${exported}const [busy, setBusy] = createSignal(false);\nexport function Tasks()`,
    );
    const sources = [{ path: "src/app.tsx", source }];
    if (exported !== "") {
      sources.push({
        path: "src/other.tsx",
        source: `import { setBusy } from "./app";\nexport function hold() { setBusy(true); }\n`,
      });
    }
    const derived = derive(sources);
    if (admitted) await expect(derived).resolves.toBeDefined();
    else
      await expect(derived).rejects.toMatchObject({
        code: "KST_ACTION_PENDING_SIGNAL_UNSUPPORTED",
      });
  });

  // The accepted miss: one unrelated Reset makes the setter's references not all part of a match.
  test("the run's shape with another Reset elsewhere is admitted", async () => {
    const source = project({
      handler: RUN_HANDLER,
      controls: '\n      <button type="button" onClick={() => setBusy(false)}>Cancel</button>',
    });
    await expect(derive([{ path: "src/app.tsx", source }])).resolves.toBeDefined();
  });

  test.each([
    [
      "a const alias of the invoker",
      { declarations: "\n  const go = addTaskAction;", invoker: "useAction(add)", call: "go" },
    ],
    // `useAction(addTo.with(...))` itself refuses KST_ACTION_TRANSFER_UNSUPPORTED; the census admits a called `.with` result.
    [
      "a called add.with result",
      {
        declarations: '\n  const addToInbox = addTo.with("inbox");',
        invoker: "useAction(add)",
        call: "addToInbox",
      },
    ],
  ])("the run's shape through %s refuses", async (_name, shape) => {
    const source = project({
      handler: RUN_HANDLER.replace("await addTaskAction(", `await ${shape.call}(`),
      declarations: shape.declarations,
      invoker: shape.invoker,
    });
    const error = await derive([{ path: "src/app.tsx", source }]).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toMatchObject({
      code: "KST_ACTION_PENDING_SIGNAL_UNSUPPORTED",
      params: { setter: "setBusy", getter: "busy" },
      repair: { id: "use-create-optimistic" },
    });
    const { call } = (error as { params: { call: { start: number; end: number } } }).params;
    expect(source.slice(call.start, call.end)).toBe(`${shape.call}(title())`);
  });
});

/** The recorded fixtures' helper: Set behind a guard, `work()` inside `try`, Reset in `finally`. */
const helper = (body = 'try { await work(); setMessage("Saved."); }') => `
  async function run(work: () => Promise<unknown>) {
    if (busy()) return;
    setBusy(true);
    ${body}
    catch (error) { setMessage(String(error)); } finally { setBusy(false); }
  }`;

const HELPER_CALL = "      void run(() => addTaskAction(title()));";

describe("Router action pending flag through a helper (KST_ACTION_PENDING_SIGNAL_UNSUPPORTED)", () => {
  test("a helper called with an action callback refuses with the Set in the helper", async () => {
    const source = project({ handler: HELPER_CALL, declarations: helper() });
    const error = await derive([{ path: "src/app.tsx", source }]).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toMatchObject({
      code: "KST_ACTION_PENDING_SIGNAL_UNSUPPORTED",
      params: { path: "src/app.tsx", setter: "setBusy", getter: "busy" },
      repair: { id: "use-create-optimistic" },
    });
    const { params, message } = error as {
      params: { start: number; end: number; call: { start: number; end: number } };
      message: string;
    };
    expect(params.start).toBe(source.indexOf("setBusy(true)"));
    expect(source.slice(params.start, params.end)).toBe("setBusy(true)");
    expect(source.slice(params.call.start, params.call.end)).toBe("addTaskAction(title())");
    const before = source.slice(0, params.call.start).split("\n");
    expect(message).toContain(
      `addTaskAction(...) at src/app.tsx:${before.length}:${before.at(-1)!.length + 1} ` +
        "(through the callback passed to run(...))",
    );
  });

  test.each([
    [
      "a block-bodied async callback",
      { handler: '      void run(async () => { await addTaskAction(title()); setTitle(""); });' },
    ],
    [
      "a const arrow helper",
      {
        declarations: helper().replace(
          "async function run(work: () => Promise<unknown>) {",
          "const run = async (work: () => Promise<unknown>) => {",
        ),
      },
    ],
    [
      // The callback is argument 0 although it is the helper's second parameter.
      "a helper with a `this` parameter",
      {
        declarations: helper().replace(
          "async function run(work: () => Promise<unknown>) {",
          "async function run(this: void, work: () => Promise<unknown>) {",
        ),
      },
    ],
    [
      "a second call site with another action callback",
      {
        controls:
          '\n      <button type="button" onClick={() => void run(async () => addTaskAction("again"))}>Again</button>',
      },
    ],
    [
      "a straight-line helper",
      {
        declarations: `
  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    await work();
    setBusy(false);
  }`,
      },
    ],
  ])("%s refuses", async (_name, shape) => {
    const source = project({ handler: HELPER_CALL, declarations: helper(), ...shape });
    await expect(derive([{ path: "src/app.tsx", source }])).rejects.toMatchObject({
      code: "KST_ACTION_PENDING_SIGNAL_UNSUPPORTED",
      params: { setter: "setBusy", getter: "busy" },
    });
  });

  test.each([
    [
      "a callback that awaits before the action call",
      {
        handler: "      void run(async () => { await tick(); await addTaskAction(title()); });",
        declarations: `${helper()}\n  const tick = () => Promise.resolve();`,
      },
    ],
    [
      "an await in the helper before the parameter call",
      {
        declarations: `${helper("try { await tick(); await work(); }")}\n  const tick = () => Promise.resolve();`,
      },
    ],
    [
      "a helper that resets only in catch",
      // The only Reset sits in catch, so the flag has a Reset that runs on some paths only.
      {
        declarations: helper().replace(
          "catch (error) { setMessage(String(error)); } finally { setBusy(false); }",
          "catch { setBusy(false); }",
        ),
      },
    ],
    [
      "a parameter call inside a branch body",
      { declarations: helper('try { if (title() !== "") { await work(); } }') },
    ],
    [
      "a second call site whose callback calls no action",
      {
        controls:
          '\n      <button type="button" onClick={() => void run(async () => setTitle(""))}>Clear</button>',
      },
    ],
    [
      "a helper passed as a value",
      { declarations: `${helper()}\n  const helpers = { run };\n  void helpers;` },
    ],
    [
      "a parameter that is also passed on",
      { declarations: helper("try { await work(); queueMicrotask(work); }") },
    ],
    ["a createOptimistic flag", { flag: "createOptimistic" as const }],
  ])("%s is admitted", async (_name, shape) => {
    const source = project({ handler: HELPER_CALL, declarations: helper(), ...shape });
    await expect(derive([{ path: "src/app.tsx", source }])).resolves.toBeDefined();
  });

  // Another module may call an exported helper with a callback that calls no action.
  test.each([
    ["an unexported module-level helper refuses", "", false],
    ["an exported helper is admitted", "export ", true],
  ])("%s", async (_name, exported, admitted) => {
    const source = project({ handler: HELPER_CALL })
      .replace("  const [busy, setBusy] = createSignal(false);\n", "")
      .replace('  const [message, setMessage] = createSignal("");', "")
      .replace(
        "export function Tasks()",
        `const [busy, setBusy] = createSignal(false);
const [message, setMessage] = createSignal("");
${exported}${helper().trim().replaceAll("\n  ", "\n")}
export function Tasks()`,
      );
    const derived = derive([{ path: "src/app.tsx", source }]);
    if (admitted) await expect(derived).resolves.toBeDefined();
    else
      await expect(derived).rejects.toMatchObject({
        code: "KST_ACTION_PENDING_SIGNAL_UNSUPPORTED",
      });
  });
});
