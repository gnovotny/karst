/** Project fixtures shared by `visual-editor-measure.mjs` and `write-ops-measure.mjs`: the small page, the catalog-heavy page and its catalog writes. */

export const SMALL_APP = `import { createSignal, For, Show } from "solid-js";
import { Card } from "./card";

export default function App() {
  const [open] = createSignal(true);
  const items = ["Inbox", "Drafts", "Sent"];
  return <main class="app">
    <header><h1>Projects</h1><nav><a href="/">Home</a><a href="/about">About</a></nav></header>
    <Show when={open()} fallback={<p>closed</p>}><section><Card title="Welcome" /></section></Show>
    <ul><For each={items}>{item => <li><Card title={item} /></li>}</For></ul>
    <footer><small>done</small></footer>
  </main>;
}
`;
export const SMALL_CARD = `export function Card(props: { title: string }) {
  return <article><h2>{props.title}</h2><p>body</p></article>;
}
`;
export const LIST_ITEMS = 100;
/**
 * The heavy page: \`App\` is the page routed at \`/\` and the edit target; the default export renders
 * the \`createRouter\` table, which route operations (an assembly's pages) need since \`cf27fbd26\`.
 */
export const HEAVY_APP = `import { For } from "solid-js";
import { createRouter } from "@solidjs/router";
import { Row } from "./row";

const rows = () => Array.from({ length: ${String(LIST_ITEMS)} }, (_, index) => ({ id: index, name: "Row " + String(index) }));

function App() {
  return <main>
    <h1>Orders</h1>
    <ul class="rows"><For each={rows()}>{row => <Row name={row.name} />}</For></ul>
  </main>;
}

const Router = createRouter({ routes: [{ path: "/", component: App }] });

export default function Root() {
  return <Router>{(props) => props.children}</Router>;
}
`;
export const HEAVY_ROW = `export function Row(props: { name: string }) {
  return <li class="row"><span>{props.name}</span><button type="button">Open</button></li>;
}
`;

export const APP_PARENT = { kind: "component", path: "src/app.tsx", name: "App" };
export const lastInApp = { kind: "jsx", parent: APP_PARENT, placement: { kind: "last" } };
/** The catalog writes that make the heavy page catalog-heavy: assemblies and a placed instance, one revision each. */
export const CATALOG_WRITES = [
  [
    {
      kind: "assembly.create",
      blueprint: "CRUD",
      area: "crm",
      params: {
        collection: "clients",
        titleField: "name",
        withRecordPage: true,
        fields: [
          { name: "name", type: "text", required: true },
          { name: "email", type: "text" },
        ],
      },
    },
  ],
  [
    {
      kind: "assembly.create",
      blueprint: "CRUD",
      area: "tasks",
      params: {
        collection: "tasks",
        titleField: "title",
        withRecordPage: true,
        fields: [
          { name: "title", type: "text", required: true },
          { name: "notes", type: "text" },
        ],
      },
    },
  ],
  [
    {
      kind: "assembly.create",
      blueprint: "MasterDetail",
      params: { collection: "clients", titleField: "name", detailField: "email" },
      placements: { main: lastInApp },
    },
  ],
  ...["clients:name", "tasks:title"].map((pair) => [
    {
      kind: "instance.create",
      template: { library: "RecordList" },
      placement: lastInApp,
      fills: {
        collection: { kind: "literal", value: pair.split(":")[0] },
        titleField: { kind: "field-path", path: [pair.split(":")[1]] },
        sortDescending: { kind: "literal", value: false },
        presentation: { kind: "literal", value: "table" },
      },
    },
  ]),
];

export const CONFIGURATION = {
  data: { database: { kind: "pglite" } },
  agent: { protocols: ["patch"] },
  authoring: { nativeFilesystem: true },
};
export const TSCONFIG = {
  compilerOptions: {
    strict: true,
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    jsx: "preserve",
  },
  include: ["src"],
};
