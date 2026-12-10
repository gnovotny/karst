import type { FrameLocator } from "playwright";

/** The harness starter's home page, which serves `/`; its `src/app.tsx` renders the Router. */
export const HOME_PAGE_PATH = "src/routes/index.tsx";

/** Sources from the installed product's `todo` collection journey, reduced to one durable write. */
export const collectionSources: readonly Readonly<{ path: string; source: string }>[] =
  Object.freeze([
    Object.freeze({
      path: "src/schema.ts",
      source: `import { collection } from "karst/db";
export const Todo = collection("todo", { title: { type: "text", required: true } });
`,
    }),
    Object.freeze({
      path: "src/todos.ts",
      // The ESM home page below imports it on the server, so it is an ES module too (an
      // interpreted one refuses KST_EXECUTION_PROFILE_UNSUPPORTED `ownership-overlap`).
      source: `"use esm";
import { create, find } from "karst/db";
import { GET } from "@solidjs/web/server-functions";

export const listTodos = GET(async (): Promise<readonly { id: string; title: string | null }[]> => {
  "use server";
  return find({ collection: "todo", select: { id: true, title: true }, sort: [{ title: "asc" }], limit: null });
});

export async function addTodo(title: string): Promise<{ id: string }> {
  "use server";
  return create({ collection: "todo", data: { title }, select: { id: true } });
}
`,
    }),
    Object.freeze({
      path: HOME_PAGE_PATH,
      // This native optimistic Router action requires an ESM client module. Other edit steps
      // keep the karstbox default interpreted client.
      source: `"use esm";
import { createOptimistic, createSignal, For, Loading } from "solid-js";
import { action, query, useAction } from "@solidjs/router";
import { createOptimisticView, withLiveRefresh, withOptimism } from "karst/reactive-data";
import { addTodo, listTodos } from "../todos";

const todos = withLiveRefresh(query(listTodos, "todos"));
export const add = withOptimism(action(addTodo, "add"), { updates: [
  { query: todos, args: (_args) => [], predict: ([title]) => [
    { op: "insert", row: { title }, resultKey: (result) => result.id },
  ] },
] });

export default function Home() {
  const rows = createOptimisticView(todos, () => [], { key: "id" });
  const runAdd = useAction(add);
  const [title, setTitle] = createSignal("");
  const [status, setStatus] = createSignal("idle");
  const [submitting, setSubmitting] = createOptimistic(false);
  return <main>
    <h1 id="label">Todos</h1>
    <input id="title" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
    <button id="add" onClick={async () => {
      // The flag shows at once and reverts when the action settles. The plain write commits with
      // the action, so the previous answer never shows between that revert and the new answer.
      setSubmitting(true);
      setStatus("submitting");
      try { await runAdd(title()); setStatus("committed"); }
      catch (error) { setStatus(error instanceof Error ? error.message : "failed"); }
    }}>Add</button>
    <p id="status">{submitting() ? "submitting" : status()}</p>
    <Loading fallback={<p id="loading">Loading</p>}>
      <ul id="todos"><For each={rows.rows()} keyed={(row) => row.key}>
        {(row) => <li data-provisional={String((typeof row === "function" ? row() : row).provisional)}>{(typeof row === "function" ? row() : row).data.title}</li>}
      </For></ul>
    </Loading>
  </main>;
}
`,
    }),
  ]);

/**
 * The same project with one more write: `#add-large` stores about 1 MB of incompressible text beside
 * the title, generated server side because a client argument that size is refused. Its status names
 * the row.
 */
export const largeRowSources: readonly Readonly<{ path: string; source: string }>[] = Object.freeze(
  collectionSources.map((file) => {
    if (file.path === "src/schema.ts") {
      return Object.freeze({
        ...file,
        source: file.source.replace(
          `title: { type: "text", required: true }`,
          `title: { type: "text", required: true }, body: { type: "text" }`,
        ),
      });
    }
    if (file.path === "src/todos.ts") {
      return Object.freeze({
        ...file,
        source: `${file.source}
export async function addLargeTodo(title: string): Promise<{ id: string }> {
  "use server";
  const chunk = () => Array.from(crypto.getRandomValues(new Uint8Array(32768)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return create({ collection: "todo", data: { title, body: Array.from({ length: 16 }, chunk).join("") }, select: { id: true } });
}
`,
      });
    }
    return Object.freeze({
      ...file,
      source: file.source
        .replace(
          `import { addTodo, listTodos } from "../todos";`,
          `import { addLargeTodo, addTodo, listTodos } from "../todos";`,
        )
        .replace(
          `const [status, setStatus] = createSignal("idle");`,
          `const [status, setStatus] = createSignal("idle");\n  const [largeStatus, setLargeStatus] = createSignal("idle");`,
        )
        .replace(
          `<p id="status">{submitting() ? "submitting" : status()}</p>`,
          `<p id="status">{submitting() ? "submitting" : status()}</p>
    <button id="add-large" data-title={title()} onClick={async () => {
      const sent = title();
      try { await addLargeTodo(sent); setLargeStatus("committed " + sent); }
      catch (error) { setLargeStatus("failed " + sent + " " + (error instanceof Error ? error.message : "")); }
    }}>Add large</button>
    <p id="large-status">{largeStatus()}</p>`,
        ),
    });
  }),
);

/**
 * Submits `title` through `#add-large` and answers within a round trip of the application's answer: an
 * observer armed before the click, so no polling interval separates the answer from the caller's next
 * step. The caller can end the page on the row's acknowledgement itself.
 */
export const submitLargeRow = (preview: FrameLocator, title: string): Promise<string> =>
  preview.locator("#add-large").evaluate(async (button: HTMLElement, typed) => {
    const input = document.querySelector<HTMLInputElement>("#title")!;
    const status = document.querySelector("#large-status")!;
    const deadline = Date.now() + 90_000;
    while (button.dataset.title !== typed) {
      if (Date.now() > deadline) throw new Error(`the application never held ${typed}`);
      input.value = typed;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`no answer for ${typed}`)),
        deadline - Date.now(),
      );
      new MutationObserver(() => {
        const text = status.textContent ?? "";
        if (!text.includes(typed)) return;
        clearTimeout(timer);
        resolve(text);
      }).observe(status, { characterData: true, childList: true, subtree: true });
      button.click();
    });
  }, title);
