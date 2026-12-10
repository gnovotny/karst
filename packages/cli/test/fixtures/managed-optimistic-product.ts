/** One authored source set for both installed database vehicles and stock Solid. */
export const MANAGED_OPTIMISTIC_SCHEMA = `
import { collection } from "karst/db";
export const Task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean", required: true, default: false },
});
`;

export const MANAGED_OPTIMISTIC_OPERATIONS = `
import { create, find, update, drizzle } from "karst/db";
import { task } from "karst/db/schema";
import { count } from "drizzle-orm";
import { GET } from "@solidjs/web/server-functions";

export const listTasks = GET(async (): Promise<readonly { id: string; title: string | null; done: boolean | null }[]> => {
  "use server";
  return find({ collection: "task", select: { id: true, title: true, done: true }, limit: null });
});

export const countTasks = GET(async (): Promise<number> => {
  "use server";
  const rows = await drizzle.select({ total: count() }).from(task);
  return rows[0].total;
});

export async function createTask(title: string): Promise<{ id: string }> {
  "use server";
  if (title.includes("!")) throw new Error("Title refused.");
  const corrected = title.trim().toUpperCase();
  if (corrected.length === 0) throw new Error("Title required.");
  return create({ collection: "task", data: { title: corrected }, select: { id: true } });
}

export async function correctTask(id: string, title: string): Promise<boolean> {
  "use server";
  if (title.includes("!")) return false;
  const corrected = title.trim().toUpperCase();
  await update({ collection: "task", id, data: { title: corrected } });
  return true;
}
`;

export const MANAGED_OPTIMISTIC_APP = `
import { createSignal, Errored, For, Loading } from "solid-js";
import { action, createRouter, defineRoutes, query, useAction } from "@solidjs/router";
import { createOptimisticView, withLiveRefresh, withOptimism } from "karst/reactive-data";
import { countTasks, createTask, correctTask, listTasks } from "./operations";

const tasks = withLiveRefresh(query(listTasks, "tasks"));
const taskCount = withLiveRefresh(query(countTasks, "task-count"));
export const create = withOptimism(action(createTask, "create"), { updates: [
  { query: tasks, args: (_args) => [], predict: ([title]) => [
    { op: "insert", row: { title, done: false }, resultKey: result => result.id },
  ] },
  { query: taskCount, args: (_args) => [], predict: (_args) => [{ op: "add", by: 1 }] },
] });
export const correct = withOptimism(action(correctTask, "correct"), { updates: [
  { query: tasks, args: (_args) => [], predict: ([id, title]) => [
    { op: "set", key: id, fields: { title } },
  ] },
] });

export function Tasks() {
  const rows = createOptimisticView(tasks, () => [], { key: "id" });
  const count = createOptimisticView(taskCount, () => []);
  const runCreate = useAction(create);
  const runCorrect = useAction(correct);
  const [title, setTitle] = createSignal("");
  const [correction, setCorrection] = createSignal("");
  const [status, setStatus] = createSignal("idle");

  return <main>
    <input id="title" value={title()} onInput={event => setTitle(event.currentTarget.value)} />
    <button id="create" onClick={async () => {
      setStatus("submitting");
      try {
        await runCreate(title());
        setStatus("committed");
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "unknown");
      }
    }}>Create</button>
    <input id="correction" value={correction()} onInput={event => setCorrection(event.currentTarget.value)} />
    <button id="correct-missing" onClick={async () => {
      setStatus("submitting");
      try {
        const accepted = await runCorrect("00000000-0000-0000-0000-000000000000", correction());
        setStatus(accepted ? "committed" : "Title refused.");
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "unknown");
      }
    }}>Correct missing</button>
    <p id="action-status">{status()}</p>
    <p id="mode">{rows.mode}</p>
    <Errored fallback={<p id="read-error">Query failed</p>}>
      <Loading fallback={<p id="loading">Loading</p>}>
        <button id="correct" onClick={async () => {
          const id = rows.rows()[0]?.id;
          if (id === undefined) return;
          setStatus("submitting");
          try {
            const accepted = await runCorrect(id, correction());
            setStatus(accepted ? "committed" : "Title refused.");
          } catch (error) {
            setStatus(error instanceof Error ? error.message : "unknown");
          }
        }}>Correct</button>
        <button id="correct-last" onClick={async () => {
          const id = rows.rows().at(-1)?.id;
          if (id === undefined) return;
          setStatus("submitting");
          try {
            const accepted = await runCorrect(id, correction());
            setStatus(accepted ? "committed" : "Title refused.");
          } catch (error) {
            setStatus(error instanceof Error ? error.message : "unknown");
          }
        }}>Correct last</button>
        <For each={rows.rows()} keyed={row => row.key}>
          {row => <div data-row-key={(typeof row === "function" ? row() : row).key}>
            <input data-row-draft={(typeof row === "function" ? row() : row).key} />
          </div>}
        </For>
        <pre id="projection">{JSON.stringify({
          rows: rows.rows(),
          pending: rows.pending(),
          fault: rows.fault(),
          count: count.value(),
          countPending: count.pending(),
        })}</pre>
      </Loading>
    </Errored>
  </main>;
}

// Stock Solid's entry builds its own Router over \`routes\`.
export const routes = defineRoutes([{ path: "/", component: Tasks }]);
const Router = createRouter({ routes });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

/** Installed two-client relation journey; the same source runs on both managed database vehicles. */
export const TEAM_SCHEMA = `
import { collection } from "karst/db";
export const Users = collection("users", {
  name: { type: "text", required: true },
  tasks: { type: "join", collection: "tasks", on: "owner" },
});
export const Tasks = collection("tasks", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["open", "done"], default: "open" },
  owner: { type: "relationship", collection: "users", required: true },
});
`;

export const TEAM_OPERATIONS = `
import { create, find, update, remove, drizzle } from "karst/db";
import { tasks } from "karst/db/schema";
import { count } from "drizzle-orm";
import { GET } from "@solidjs/web/server-functions";

export const listUsers = GET(async () => {
  "use server";
  return find({ collection: "users", sort: [{ name: "asc" }], select: {
    id: true, name: true,
    tasks: { sort: [{ title: "asc" }], select: { id: true, title: true, status: true } },
  } });
});
export const listTasks = GET(async () => {
  "use server";
  return find({ collection: "tasks", sort: [{ title: "asc" }], select: {
    id: true, title: true, status: true, ownerId: true,
    owner: { select: { id: true, name: true } },
  } });
});
export const taskCountsByOwner = GET(async () => {
  "use server";
  return drizzle.select({ ownerId: tasks.ownerId, total: count() })
    .from(tasks).groupBy(tasks.ownerId);
});
export async function addUser(name: string) {
  "use server";
  return create({ collection: "users", data: { name }, select: { id: true } });
}
export async function addTask(title: string, ownerId: string) {
  "use server";
  return create({ collection: "tasks", data: { title, ownerId }, select: { id: true } });
}
export async function finishTask(id: string) {
  "use server";
  return update({ collection: "tasks", id, data: { status: "done" }, select: { id: true } });
}
export async function moveTask(id: string, ownerId: string) {
  "use server";
  return update({ collection: "tasks", id, data: { ownerId }, select: { id: true } });
}
export async function deleteTask(id: string) {
  "use server";
  return remove({ collection: "tasks", id, select: { id: true } });
}
`;

export const TEAM_APP = `
import { createMemo, createSignal, Errored, Loading } from "solid-js";
import { action, createRouter, query, useAction } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { addUser, addTask, finishTask, moveTask, deleteTask,
  listUsers, listTasks, taskCountsByOwner } from "./team-operations";

const users = withLiveRefresh(query(listUsers, "users"));
const tasks = withLiveRefresh(query(listTasks, "tasks"));
const counts = withLiveRefresh(query(taskCountsByOwner, "task-counts"));
const addUserAction = action(addUser, "add-user");
const addTaskAction = action(addTask, "add-task");
const finishTaskAction = action(finishTask, "finish-task");
const moveTaskAction = action(moveTask, "move-task");
const deleteTaskAction = action(deleteTask, "delete-task");

export function Team() {
  const userRows = createMemo(() => users() ?? []);
  const taskRows = createMemo(() => tasks() ?? []);
  const countRows = createMemo(() => counts() ?? []);
  const runAddUser = useAction(addUserAction);
  const runAddTask = useAction(addTaskAction);
  const runFinishTask = useAction(finishTaskAction);
  const runMoveTask = useAction(moveTaskAction);
  const runDeleteTask = useAction(deleteTaskAction);
  const [name, setName] = createSignal("");
  const [title, setTitle] = createSignal("");
  const [status, setStatus] = createSignal("idle");
  const invoke = async (run: () => Promise<unknown>) => {
    setStatus("submitting");
    try { await run(); setStatus("committed"); }
    catch (error) { setStatus(error instanceof Error ? error.message : "unknown"); }
  };
  return <main>
    <input id="name" value={name()} onInput={event => setName(event.currentTarget.value)} />
    <button id="add-user" onClick={() => invoke(() => runAddUser(name()))}>Add user</button>
    <input id="team-title" value={title()} onInput={event => setTitle(event.currentTarget.value)} />
    <button id="add-task" onClick={() => invoke(() => {
      const ownerId = userRows()[0]?.id;
      if (ownerId === undefined) throw new Error("No user");
      return runAddTask(title(), ownerId);
    })}>Add task</button>
    <button id="finish-task" onClick={() => invoke(() => {
      const id = taskRows()[0]?.id;
      if (id === undefined) throw new Error("No task");
      return runFinishTask(id);
    })}>Finish task</button>
    <button id="move-task" onClick={() => invoke(() => {
      const id = taskRows()[0]?.id;
      const ownerId = userRows().at(-1)?.id;
      if (id === undefined || ownerId === undefined) throw new Error("No task or user");
      return runMoveTask(id, ownerId);
    })}>Move task</button>
    <button id="delete-task" onClick={() => invoke(() => {
      const id = taskRows()[0]?.id;
      if (id === undefined) throw new Error("No task");
      return runDeleteTask(id);
    })}>Delete task</button>
    <p id="team-status">{status()}</p>
    <p id="team-ready">ready</p>
    <Errored fallback={<p id="team-error">Query failed</p>}>
      <Loading fallback={<p id="team-loading">Loading</p>}>
        <pre id="team-projection">{JSON.stringify({ users: userRows(), tasks: taskRows(),
          counts: countRows() })}</pre>
      </Loading>
    </Errored>
  </main>;
}

const Router = createRouter({ routes: [{ path: "/", component: Team }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

/** The users/tasks view on a second route: "/" links to "/team". */
export const TEAM_ROUTES_APP = TEAM_APP.replace(
  'const Router = createRouter({ routes: [{ path: "/", component: Team }] });',
  'export function Home() {\n  return <main><a id="to-team" href="/team">Team</a></main>;\n}\n\n' +
    'const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/team", component: Team }] });',
);
