import type { ProjectSource } from "@karst/nf-transform";

/** Reconstructed handler-authoring sources; the component-local read sources preserve the reviewed probes. */
export const HANDLER_AUTHORING_PINS = Object.freeze({
  programId: "program:solid-handler-authoring",
  activationId: "activation:solid-handler-authoring",
});

export const D13_OUTER_SOURCE = `import { action, useSubmissions } from "@solidjs/router";
export const save = action(async (id: string) => id, "save");
export function App() { const submissions = useSubmissions(save); return <p>{submissions.length}</p>; }
`;

export const D13_NESTED_SOURCE = `import { action, useSubmissions } from "@solidjs/router";
import { For } from "solid-js";
export const save = action(async (id: string) => id, "save");
export function App() { const submissions = useSubmissions(save); return <For each={submissions}>{(s) => <p>{s.result}</p>}</For>; }
`;

export const RETAINED_CLOSURE_NAMED_CLEANUP_SOURCE = `function subscribe(_read: () => string): () => void {
  return () => undefined;
}
export function App() {
  function read() { return "value"; }
  const unsubscribe = subscribe(read);
  function dispose() { unsubscribe(); }
  return <button onClick={dispose}>Dispose</button>;
}
`;

export const RETAINED_CLOSURE_FACTORY_RESULT_SOURCE = `function makeHandler(): () => void {
  return () => undefined;
}
export function App() {
  const handler = makeHandler();
  return <button onClick={handler}>Run</button>;
}
`;

export const RETAINED_CLOSURE_NESTED_INLINE_SOURCE = `export function App() {
  if (true) {
    const local = { value: "nested" };
    return <button onClick={() => local.value}>Run</button>;
  }
  return <button>Idle</button>;
}
`;

export const RETAINED_CLOSURE_NESTED_NAMED_SOURCE = `export function App() {
  if (true) {
    const local = { value: "nested" };
    function handler() { local.value; }
    return <button onClick={handler}>Run</button>;
  }
  return <button>Idle</button>;
}
`;

export const RETAINED_CLOSURE_MODULE_LOCAL_SOURCE = `function makeHandle(): { readonly value: string } {
  return { value: "module" };
}
const handle = makeHandle();
export function App() {
  return <button onClick={() => handle.value}>Run</button>;
}
`;

export const RETAINED_CLOSURE_READ_WRITE_SOURCE = `export function App() {
  let value = 0;
  return <span>{value = 1}</span>;
}
`;

export const RETAINED_CLOSURE_HANDLER_WRITE_SOURCE = `export function App() {
  let value = 0;
  return <button onClick={() => { value = 2; }}>Write</button>;
}
`;

export const OBJECT_SAVE_FACTORY = `function makeSave(context: {
  saving: () => boolean;
  setSaving: (next: boolean) => void;
  setMessage: (next: string) => void;
  run: (title: string) => Promise<boolean>;
  title: () => string;
  setTitle: (next: string) => void;
}) {
  return async () => {
    if (context.saving()) return;
    context.setSaving(true);
    context.setMessage("");
    try {
      await context.run(context.title());
      context.setTitle("");
      context.setMessage("saved");
    } catch (error) {
      context.setMessage(String(error));
    } finally {
      context.setSaving(false);
    }
  };
}
`;

export const POSITIONAL_SAVE_FACTORY = `function saveHandler(
  saving: () => boolean,
  setSaving: (next: boolean) => void,
  setMessage: (next: string) => void,
  run: (title: string) => Promise<boolean>,
  title: () => string,
  setTitle: (next: string) => void,
) {
  return async () => {
    if (saving()) return;
    setSaving(true);
    setMessage("");
    try {
      await run(title());
      setTitle("");
      setMessage("saved");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setSaving(false);
    }
  };
}
`;

const SIGNALS = `  const [saving, setSaving] = createSignal(false);
  const [message, setMessage] = createSignal("");
  const [title, setTitle] = createSignal("draft");
  const run = useAction(add);
`;
const OBJECT_ARGUMENT = "{ saving, setSaving, setMessage, run, title, setTitle }";
const POSITIONAL_ARGUMENTS = "saving, setSaving, setMessage, run, title, setTitle";

export type HandlerAuthoringCase = "d11" | "d12" | "d13" | "d15" | "object-event";

/** Full managed-action project used at derive, checker and artifact seams. */
export function handlerAuthoringSources(variant: HandlerAuthoringCase): ProjectSource {
  const body = variant === "d11"
    ? `  const finish = useAction(complete);
  const discard = useAction(remove);
  const mutate = async (id: string, removeRow: boolean) => {
    if (removeRow) await discard(id);
    else await finish(id);
  };
  return <button onClick={() => mutate("row", false)}>Finish</button>;`
    : variant === "d13"
    ? `  const submissions = useSubmissions(add);
  return <p>{submissions.length}</p>;`
    : SIGNALS + (variant === "d12"
      ? `  const save = makeSave(${OBJECT_ARGUMENT});
  return <button onClick={save} disabled={saving()}>{message()}</button>;`
      : variant === "object-event"
      ? `  return <button onClick={makeSave(${OBJECT_ARGUMENT})} disabled={saving()}>{message()}</button>;`
      : `  return <button onClick={saveHandler(${POSITIONAL_ARGUMENTS})} disabled={saving()}>{message()}</button>;`);
  const factory = variant === "d12" || variant === "object-event"
    ? OBJECT_SAVE_FACTORY
    : variant === "d15" ? POSITIONAL_SAVE_FACTORY : "";
  return [
    {
      path: "src/operations.tsx",
      source: `"use server";
"use esm";
export async function addTask(title: string): Promise<boolean> { return title.length > 0; }
export async function completeTask(id: string): Promise<boolean> { return id.length > 0; }
export async function removeTask(id: string): Promise<boolean> { return id.length > 0; }
`,
    },
    {
      path: "src/App.tsx",
      source: `import { action, createRouter, useAction, useSubmissions } from "@solidjs/router";
import { createSignal } from "solid-js";
import { addTask, completeTask, removeTask } from "./operations";
export const add = action(addTask, "add");
export const complete = action(completeTask, "complete");
export const remove = action(removeTask, "remove");
${factory}
export function App() {
${body}
}
const Router = createRouter({ routes: [{ path: "/", component: App }] });
export default function Main() { return <Router>{(props) => props.children}</Router>; }
`,
    },
  ];
}

/** Full managed-action source for the retained-closure baseline. */
export function retainedClosureManagedSources(): ProjectSource {
  const base = handlerAuthoringSources("d13");
  return base.map((file) => file.path !== "src/App.tsx"
    ? file
    : {
        ...file,
        source: `import { action, createRouter, useSubmissions } from "@solidjs/router";
import { addTask } from "./operations";
export const add = action(addTask, "add");
export function App() {
  const submissions = useSubmissions(add);
  return <main>
    <button id="clear" onClick={() => submissions.at(-1)?.clear()}>Clear</button>
    <button id="retry" onClick={async () => { await submissions.at(-1)?.retry(); }}>Retry</button>
    <span>{submissions.length}</span>
  </main>;
}
const Router = createRouter({ routes: [{ path: "/", component: App }] });
export default function Main() { return <Router>{(props) => props.children}</Router>; }
`,
      });
}

/**
 * Complete retained-closure witness fixture with two independent action roots.
 * It deliberately combines submission aliases, named/inline lifecycle handlers,
 * and both admitted same-module factory transfer shapes.
 */
export function retainedClosureManagedCorrespondenceSources(): ProjectSource {
  const base = handlerAuthoringSources("d13");
  return base.map((file) => file.path !== "src/App.tsx"
    ? file
    : {
        ...file,
        source: `import {
  action,
  useAction,
  useSubmissions as submissionsFor,
} from "@solidjs/router";
import { addTask, removeTask } from "./operations";
export const add = action(addTask, "add");
export const remove = action(removeTask, "remove");
function positionalFactory(run: (title: string) => Promise<boolean>) {
  return async () => { await run("positional"); };
}
function recordFactory(context: { run: (id: string) => Promise<boolean> }) {
  return async () => { await context.run("record"); };
}
export function App() {
  const addSubmissions = submissionsFor(add);
  const addHistory = addSubmissions;
  const removeSubmissions = submissionsFor(remove);
  const removeHistory = removeSubmissions;
  const addRun = useAction(add);
  const removeRun = useAction(remove);
  const positional = positionalFactory(addRun);
  const recorded = recordFactory({ run: removeRun });
  function clearAdd() { addHistory.at(-1)?.clear(); }
  async function retryAdd() { await addHistory.at(-1)?.retry(); }
  return <main>
    <button id="clear-add" onClick={clearAdd}>Clear add</button>
    <button id="retry-add" onClick={retryAdd}>Retry add</button>
    <button id="clear-remove" onClick={() => removeHistory.at(-1)?.clear()}>Clear remove</button>
    <button id="retry-remove" onClick={async () => { await removeHistory.at(-1)?.retry(); }}>Retry remove</button>
    <button id="positional" onClick={positional}>Positional</button>
    <button id="recorded" onClick={recorded}>Recorded</button>
  </main>;
}
`,
      });
}
