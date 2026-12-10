/**
 * Generated project text for the interpreter work harness and the browser correctness tests,
 * and the deep-tree re-run workload. Pure: importing this module
 * has no side effects.
 *
 * `projectFiles` (plain and mixed projects), `programApplicationFiles` and `programFiles`
 * (program workload) are the one source of the fixture text, so a pass in a Chrome test and a
 * measurement exercise the same project. `settings.crossBinding` (mixed only, units >= 2; used by
 * tests, never by the measurement harness) adds `src/esm-shared.ts` (`"use esm"`) imported by an
 * interpreted client module (`page1.tsx`) and an interpreted server module (`ops1.ts`).
 */

/** Alternating words already present in the opening project (see live-edit.mjs's EDIT_WORDS). */
export const WORDS = ["alpha", "beta"];
export const word = (revision) => WORDS[revision % 2];
export const BANNER_TEMPLATE = `import { hole } from "karst/templates";
/** A one-line banner. */
export function Banner() {
  return <p class="banner">{hole<string>("text", { doc: "The banner text." })}</p>;
}
`;
export const SCHEMA = `import { collection } from "karst/db";
export const Note = collection("note", { title: { type: "text", required: true } });
`;

// ---- Plain project -------------------------------------------------------------------------

export function projectFiles(units, revision, settings) {
  const tag = (kind) => (revision[kind] > 0 ? ` ${word(revision[kind])}` : "");
  const files = {};
  for (let i = 0; i < units; i++) {
    const t = (kind) => (i === 0 ? tag(kind) : "");
    files[`src/format${i}.ts`] =
      `export function heading${i}(label: string): string { return "title " + label + "${t("helper")}"; }\n`;
    files[`src/ops${i}.ts`] = `"use server";
import { heading${i} } from "./format${i}";
export async function echo${i}(value: string): Promise<string> { return heading${i}(value) + " server ${i}${t("server")}"; }
`;
    files[`src/page${i}.tsx`] = `import { createSignal } from "solid-js";
import { heading${i} } from "./format${i}";
import { echo${i} } from "./ops${i}";

export function Page${i}() {
  const [reply, setReply] = createSignal("idle");
${settings.lifetime && i === 0 ? `  const [counter, setCounter] = createSignal(0);\n` : ""}  return (
    <article id="page${i}">
${settings.lifetime && i === 0 ? `      <button id="increment0" onClick={() => setCounter(counter() + 1)}>increment</button><output id="counter0">{counter()}</output>\n` : ""}      <h1 id="title${i}">{heading${i}("${i}")}</h1>
      <p id="text${i}">page ${i}${t("plain")}</p>
      <button id="call${i}" onClick={async () => setReply(await echo${i}("c"))}>call</button>
      <output id="reply${i}">{reply()}</output>
    </article>
  );
}
`;
  }
  files["src/app.tsx"] = `import "./App.css";
${Array.from({ length: units }, (_, i) => `import { Page${i} } from "./page${i}";`).join("\n")}

export default function App() {
  return <main id="shell"><nav>${WORDS.join(" ")}</nav>${Array.from({ length: units }, (_, i) => `<Page${i} />`).join("")}</main>;
}
`;
  files["src/banner-template.tsx"] = BANNER_TEMPLATE;
  files["src/schema.ts"] = SCHEMA;
  if (settings.workload === "mixed") {
    files["src/esm-label.ts"] =
      `"use esm";\nexport function esmLabel(): string { return "esm label${tag("esm-helper")}"; }\n`;
    files["src/app.tsx"] =
      `"use esm";\nimport { esmLabel } from "./esm-label";\n${files["src/app.tsx"]}`.replace(
        "<nav>",
        '<p id="esm-label">{esmLabel()}</p><nav>',
      );
    if (settings.crossBinding === true) {
      if (units < 2) throw new Error("crossBinding needs at least 2 units");
      files["src/esm-shared.ts"] =
        `"use esm";\nexport function esmShared(label: string): string { return "esm shared " + label; }\n`;
      files["src/page1.tsx"] = files["src/page1.tsx"]
        .replace(
          'import { echo1 } from "./ops1";',
          'import { echo1 } from "./ops1";\nimport { esmShared } from "./esm-shared";',
        )
        .replace(
          '<p id="text1">',
          '<p id="esm-shared">{esmShared("page")}</p>\n      <p id="text1">',
        );
      files["src/ops1.ts"] = files["src/ops1.ts"]
        .replace(
          'import { heading1 } from "./format1";',
          'import { heading1 } from "./format1";\nimport { esmShared } from "./esm-shared";',
        )
        .replace('+ " server 1', '+ " " + esmShared("server") + " server 1');
    }
  }
  return files;
}

/** The project's edit kinds: the file each changes and the text that shows its revision. */
export const PROJECT = {
  plain: { path: "src/page0.tsx", selector: "#text0", text: (r) => `page 0 ${word(r)}` },
  "esm-helper": {
    path: "src/esm-label.ts",
    selector: "#esm-label",
    text: (r) => `esm label ${word(r)}`,
  },
  helper: { path: "src/format0.ts", selector: "#title0", text: (r) => `title 0 ${word(r)}` },
  server: {
    path: "src/ops0.ts",
    selector: "#reply0",
    text: (r) => `server 0 ${word(r)}`,
    call: "#call0",
  },
};

// ---- Deep tree --------------------------------------------------------------------------------

/** Two classes the opening project already renders, so a class edit changes no generated CSS. */
const DEEP_CLASSES = ["bg-white", "bg-slate-50"];

/**
 * A deep component tree for re-run cost: `Root` renders ten `Section`s and one `Footer`; each
 * Section renders `rows / 10` `Row`s through `For`; each Row holds a signal and renders a `Label`
 * and a `Badge`. A `root` edit changes Root's class and text, so its whole subtree re-runs; a
 * `leaf` edit changes Footer's, which renders once and has no children.
 */
export function deepProjectFiles(rows, revision) {
  if (!Number.isInteger(rows) || rows < 10 || rows % 10 !== 0)
    throw new Error("deep rows must be a multiple of 10");
  const changed = (kind) => revision[kind] > 0;
  const edited = (kind) => (changed(kind) ? ` ${DEEP_CLASSES[revision[kind] % 2]}` : "");
  const text = (kind) => (changed(kind) ? ` ${word(revision[kind])}` : "");
  return {
    "src/app.tsx": `import "./App.css";
import { Root } from "./root";

export default function App() {
  return <main id="shell"><Root /></main>;
}
`,
    "src/root.tsx": `import { Section } from "./section";
import { Footer } from "./footer";

export function Root() {
  return (
    <section id="root" class="flex flex-col gap-2 p-4${edited("root")}">
      <h1 id="root-text" class="text-lg font-bold">root${text("root")}</h1>
${Array.from({ length: 10 }, (_, i) => `      <Section index={${i}} />`).join("\n")}
      <Footer />
    </section>
  );
}
`,
    "src/footer.tsx": `export function Footer() {
  return <footer id="footer" class="border-t p-2${edited("leaf")}"><span id="footer-text">footer${text("leaf")}</span></footer>;
}
`,
    "src/section.tsx": `import { For } from "solid-js";
import { Row } from "./row";

const ids = Array.from({ length: ${rows / 10} }, (_, i) => i);

export function Section(props: { index: number }) {
  return (
    <div class="rounded border p-2">
      <h2 class="text-sm font-semibold">section {props.index}</h2>
      <ul class="flex flex-col gap-1">
        <For each={ids}>{(id) => <Row section={props.index} id={id} />}</For>
      </ul>
    </div>
  );
}
`,
    "src/row.tsx": `import { createSignal } from "solid-js";
import { Label } from "./label";
import { Badge } from "./badge";

export function Row(props: { section: number; id: number }) {
  const [count, setCount] = createSignal(0);
  return (
    <li class="flex items-center gap-2 ${DEEP_CLASSES[0]} px-2 py-1">
      <Label section={props.section} id={props.id} />
      <Badge value={count()} />
      <button class="rounded border px-1 text-xs" onClick={() => setCount(count() + 1)}>+</button>
    </li>
  );
}
`,
    "src/label.tsx": `export function Label(props: { section: number; id: number }) {
  return <span class="flex-1 text-sm ${DEEP_CLASSES[1]}">row {props.section}-{props.id}</span>;
}
`,
    "src/badge.tsx": `export function Badge(props: { value: number }) {
  return <span class="rounded-full bg-slate-200 px-2 text-xs">{props.value}</span>;
}
`,
  };
}

/** The deep tree's edit kinds: the file each changes and the text that shows its revision. */
export const DEEP = {
  root: { path: "src/root.tsx", selector: "#root-text", text: (r) => `root ${word(r)}` },
  leaf: { path: "src/footer.tsx", selector: "#footer-text", text: (r) => `footer ${word(r)}` },
};

// ---- Wide module ------------------------------------------------------------------------------

/**
 * One interpreted module of `cards` components for per-module edit cost: each `CardN` holds
 * signals, `Show` and `For`, reads the module-level native
 * query `cardLabel` and calls the server function `echo`. An ESM `WideHeader` reads the module's
 * `export const WIDE_TITLE`. The `card` edit changes `Card0`'s heading text only; the `title` edit
 * changes `TITLE_TEXT`, which `WIDE_TITLE` reads and only the ESM header reads through it.
 */
export function wideProjectFiles(cards, revision) {
  if (!Number.isInteger(cards) || cards < 1)
    throw new Error("wide cards must be a positive integer");
  const text = (kind) => (revision[kind] > 0 ? ` ${word(revision[kind])}` : "");
  const card = (i) => `export function Card${i}(props: { items: string[] }) {
  const [open, setOpen] = createSignal(true);
  const [count, setCount] = createSignal(${i});
  const [reply, setReply] = createSignal("idle");
  const label = createMemo(async () => await cardLabel("${i}"));
  return (
    <section id="card${i}" class="rounded-lg border border-gray-200 p-4 shadow-sm">
      <header class="flex items-center justify-between">
        <h2 id="card${i}-title" class="text-lg font-semibold">card ${i}${i === 0 ? text("card") : ""}</h2>
        <button type="button" class="text-blue-600 hover:underline" onClick={() => setOpen(!open())}>{open() ? "Hide" : "Show"}</button>
      </header>
      <Show when={open()}>
        <ul class="mt-2 space-y-1">
          <For each={props.items}>{(item, index) => <li class={toneClass(TONES[index() % 4])}>{item} #{index()}</li>}</For>
        </ul>
      </Show>
      <footer class="mt-3 flex gap-2 text-xs text-gray-500">
        <Loading fallback={<span>loading</span>}><span>{label()}</span></Loading>
        <span>count {count()}</span>
        <button type="button" onClick={() => setCount(count() + 1)}>increment</button>
        <button type="button" onClick={async () => setReply(await echo("${i}"))}>call</button>
        <output>{reply()}</output>
      </footer>
    </section>
  );
}
`;
  return {
    "src/app.tsx": `import "./App.css";
import { WideHeader } from "./wide-header";
import { Cards } from "./cards";

export default function App() {
  return <main id="shell"><WideHeader /><Cards /></main>;
}
`,
    "src/wide-header.tsx": `"use esm";
import { WIDE_TITLE } from "./cards";

export function WideHeader() {
  return <h1 id="wide-title" class="text-xl font-bold">{WIDE_TITLE}</h1>;
}
`,
    "src/wide-ops.ts": `"use server";
export async function load(key: string): Promise<string> { return "label " + key; }
export async function echo(value: string): Promise<string> { return "reply " + value; }
`,
    "src/cards.tsx": `import { createMemo, createSignal, For, Loading, Show } from "solid-js";
import { query } from "@solidjs/router";
import { echo, load } from "./wide-ops";

const TITLE_TEXT = "wide cards${text("title")}";
export const WIDE_TITLE = TITLE_TEXT;
const TONES = ["neutral", "info", "warn", "error"];
const cardLabel = query(load, "card-label");

function toneClass(tone: string): string {
  return "rounded px-2 py-1 text-sm " + (tone === "error" ? "bg-red-100 text-red-800" : "bg-gray-100 text-gray-800");
}

${Array.from({ length: cards }, (_, i) => card(i)).join("\n")}
export function Cards() {
  return <div class="grid gap-4">${Array.from({ length: cards }, (_, i) => `<Card${i} items={["a", "b", "c"]} />`).join("")}</div>;
}
`,
  };
}

/** The wide module's edit kinds. */
export const WIDE = {
  card: { path: "src/cards.tsx", selector: "#card0-title", text: (r) => `card 0 ${word(r)}` },
  title: { path: "src/cards.tsx", selector: "#wide-title", text: (r) => `wide cards ${word(r)}` },
};

// ---- program --------------------------------------------------------------------------

/** A program's files live under its identifier; an ephemeral program's identifier is minted at creation. */
export const PROGRAM_ROOT = (programId) => `karst-programs/${programId}`;

export function programApplicationFiles(revision) {
  return {
    "src/app.tsx": `import "./App.css";
import { Program } from "karst/programs";
const programId = new URLSearchParams(location.search).get("program") ?? "tool";
export default function App() {
  return <main id="shell"><nav>${WORDS.join(" ")}</nav><section id="program"><Program id={programId} /></section></main>;
}
`,
    "src/labels.ts": `export function appLabel(): string { return "app label${revision["app-export"] > 0 ? ` ${word(revision["app-export"])}` : ""}"; }\n`,
    "src/banner-template.tsx": BANNER_TEMPLATE,
    "src/schema.ts": SCHEMA,
  };
}

export function programFiles(programId, units, revision, settings) {
  const root = PROGRAM_ROOT(programId);
  const tag = (kind) => (revision[kind] > 0 ? ` ${word(revision[kind])}` : "");
  const files = {};
  files[`${root}/shared.ts`] =
    `export function shared(label: string): string { return "shared " + label + "${tag("helper")}"; }\n`;
  for (let i = 0; i < units; i++) {
    const t = (kind) => (i === 0 ? tag(kind) : "");
    files[`${root}/h${i}.ts`] =
      `export function fmt${i}(value: number): string { return "h${i}-" + value; }\n`;
    files[`${root}/s${i}.ts`] =
      `${settings.data && i === 0 ? `import { create, find } from "karst/db";\n` : ""}export async function ping${i}(value: string): Promise<string> {
  "use server";
${
  settings.data && i === 0
    ? `  const marker = value + " program-revision ${revision.server}";
  await create({ collection: "note", data: { title: marker }, select: { id: true } });
  const rows = await find({ collection: "note", where: { title: { equals: marker } }, select: { title: true }, limit: null });
  if (!rows.some(row => row.title === marker)) throw new Error("inserted Note was not read back");
`
    : ""
}  return value + " server ${i}${t("server")}";
}
${
  settings.data && i === 0
    ? `export async function read0(): Promise<string> {
  "use server";
  const rows = await find({ collection: "note", select: { title: true }, limit: null });
  return rows.map(row => row.title).join("\\n");
}
`
    : ""
}`;
    files[`${root}/c${i}.tsx`] = `import { createSignal } from "solid-js";
import { shared } from "./shared";
import { fmt${i} } from "./h${i}";
import { ping${i}${settings.data && i === 0 ? ", read0" : ""} } from "./s${i}";
${i === 0 ? `import { appLabel } from "../../src/labels";\n` : ""}
export function C${i}() {
  const [reply, setReply] = createSignal("idle");
${settings.lifetime && i === 0 ? `  const [counter, setCounter] = createSignal(0);\n` : ""}${settings.data && i === 0 ? `  const [records, setRecords] = createSignal("idle");\n` : ""}  return (
    <div id="m${i}">
${settings.lifetime && i === 0 ? `      <button id="mincrement0" onClick={() => setCounter(counter() + 1)}>increment</button><output id="mcounter0">{counter()}</output>\n` : ""}      <h2 id="mtitle${i}">{shared("${i}")}</h2>
      <p id="mtext${i}">component ${i}${t("plain")} {fmt${i}(${i})}</p>
${i === 0 ? `      <p id="mlabel0">{appLabel()}</p>\n` : ""}      <button id="mcall${i}" onClick={async () => setReply(await ping${i}("c"))}>call</button>
      <output id="mreply${i}">{reply()}</output>
${settings.data && i === 0 ? `      <button id="mread0" onClick={async () => setRecords(await read0())}>read records</button><output id="mreadreply0">{records()}</output>\n` : ""}
    </div>
  );
}
`;
  }
  files[`${root}/Main.tsx`] =
    `${Array.from({ length: units }, (_, i) => `import { C${i} } from "./c${i}";`).join("\n")}

export default function Main() {
  return <div id="program">${Array.from({ length: units }, (_, i) => `<C${i} />`).join("")}</div>;
}
`;
  return files;
}

export const PROGRAM = {
  plain: {
    file: (id) => `${PROGRAM_ROOT(id)}/c0.tsx`,
    selector: "#mtext0",
    text: (r) => `component 0 ${word(r)}`,
  },
  helper: {
    file: (id) => `${PROGRAM_ROOT(id)}/shared.ts`,
    selector: "#mtitle0",
    text: (r) => `shared 0 ${word(r)}`,
  },
  server: {
    file: (id) => `${PROGRAM_ROOT(id)}/s0.ts`,
    selector: "#mreply0",
    text: (r) => `server 0 ${word(r)}`,
    call: "#mcall0",
  },
  "app-export": {
    path: "src/labels.ts",
    selector: "#mlabel0",
    text: (r) => `app label ${word(r)}`,
  },
};
