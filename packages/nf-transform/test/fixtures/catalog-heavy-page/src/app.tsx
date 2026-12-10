import { For } from "solid-js";
import { Row } from "./row";
import { createRouter } from "@solidjs/router";
import { ClientsCollectionPage } from "./clients-collection-page";
import { ClientsRecordPage } from "./clients-record-page";
import { AppShell } from "./app-shell";
import { TasksCollectionPage } from "./tasks-collection-page";
import { TasksRecordPage } from "./tasks-record-page";
import { ClientsSelection } from "./clients-selection";
import { ClientsRecordList } from "./clients-record-list";
import { TasksRecordList } from "./tasks-record-list";

const rows = () => Array.from({ length: 100 }, (_, index) => ({ id: index, name: "Row " + String(index) }));

export default function App() {
  return <main>
    <h1 class="heading">
      Orders source 4
    </h1>
    <ul class="rows"><For each={rows()}>{row => <Row name={row.name} />}</For></ul>
    <ClientsSelection />
    <ClientsRecordList />
    <TasksRecordList />
  </main>;
}
export const Router = createRouter({ routes: [{ component: AppShell, children: [{ path: "/", component: App }, { path: "/clients", component: ClientsCollectionPage, info: { list: "clients" } }, { path: "/clients/:id", component: ClientsRecordPage, info: { record: "clients" } }, { path: "/tasks", component: TasksCollectionPage, info: { list: "tasks" } }, { path: "/tasks/:id", component: TasksRecordPage, info: { record: "tasks" } }] }] });
