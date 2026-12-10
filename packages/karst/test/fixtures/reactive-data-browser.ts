import { action, createRouter, memoryHistory, query, useAction } from "@solidjs/router";
// Stock browser bundle resolves this exact package; karst package typecheck does not own its declaration.
// @ts-expect-error @solidjs/web is supplied by the browser bundle input.
import { render } from "@solidjs/web";
import { createEffect } from "solid-js";
import { createOptimisticView, withOptimism, type OptimisticListView } from "../../src/exports/reactive-data/index.js";

type Row = { id: number; title: string };
const committed: Row[] = [{ id: 1, title: "One" }, { id: 2, title: "Two" }];
const tasks = query(async () => committed.map(row => ({ ...row })), "browser-native-tasks");
const requests: Array<{ resolve: () => void; reject: () => void }> = [];
const save = withOptimism(action(async (_id: number, _title: string) => new Promise<void>((resolve, reject) => {
  requests.push({ resolve, reject: () => reject(new Error("rejected")) });
}), "browser-native-save"), {
  updates: [{ query: tasks, args: () => [], predict: ([id, title]) => [{ op: "set", key: id, fields: { title } }] }],
});

let first!: OptimisticListView<Record<string, unknown>, string | number>;
let second!: OptimisticListView<Record<string, unknown>, string | number>;
let run!: (id: number, title: string) => Promise<void>;
const Router = createRouter({
  history: memoryHistory(),
  routes: [{ path: "/", component: () => {
    const typed = createOptimisticView(tasks, () => [], { key: "id" });
    const readTypedTitle = (): string => typed.rows()[0]!.data.title;
    void readTypedTitle;
    first = typed;
    second = createOptimisticView(tasks, () => [], { key: "id" });
    createEffect(() => first.rows().map(row => row.data.title), () => undefined);
    run = useAction(save);
    return null;
  } }],
});
render(() => Router({}), document.body);

const snapshot = () => ({
  rows: first.rows().map(row => ({ title: row.data.title, provisional: row.provisional })),
  second: second.rows().map(row => ({ title: row.data.title, provisional: row.provisional })),
  pending: first.pending().map(row => row.status),
  requests: requests.length,
});

Object.assign(window, {
  reactiveDataProbe: {
    snapshot,
    submit: (id: number, title: string) => { void run(id, title).catch(() => undefined); },
    reject: (index: number) => requests[index]!.reject(),
    resolve: (index: number) => requests[index]!.resolve(),
  },
});
