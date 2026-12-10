/** Sources shared by the real application journey and its publication admission regression. */
export const SCHEMA =
  'import { collection } from "karst/db"; export const Note = collection("note", { title: { type: "text", required: true } });';
export const SERVER = `import { GET } from "@solidjs/web/server-functions";
import { create, find } from "karst/db";
export const listTitles = GET(async (): Promise<readonly { title: string | null }[]> => {
  "use server";
  return find({ collection: "note", select: { title: true }, sort: [{ title: "asc" }], limit: null });
});
export const listProgramTitles = GET(async (): Promise<readonly { title: string | null }[]> => {
  "use server";
  return find({ collection: "note", select: { title: true }, sort: [{ title: "asc" }], limit: null });
});
export async function echoTitle(title: string): Promise<string> { "use server"; return title; }
export async function addTitle(title: string): Promise<string> {
  "use server";
  await create({ collection: "note", data: { title }, select: { id: true } });
  return title;
}`;
export const APP = `import { createRouter, defineRoutes, query, action, useAction, useNavigate, type RouteSectionProps } from "@solidjs/router";
import { createMemo, createSignal, Loading } from "solid-js";
import { Program } from "karst/programs";
import { listTitles, addTitle, echoTitle } from "./notes";
const notes = query(listTitles, "application-notes");
const add = action(addTitle, "application-add");
export function Shell(props: RouteSectionProps) {
  const navigate = useNavigate();
  return <main><button id="application-nav" onClick={() => navigate("/info")}>info</button><a id="to-tasks" href="/">tasks</a>
    <section id="program"><Program id="notes-tool" /></section>{props.children}</main>;
}
export function Tasks() {
  const titles = createMemo(async () => { const rows = await notes(); return rows.map(row => row.title).join(",") || "none"; });
  const run = useAction(add);
  const [status, setStatus] = createSignal("idle");
  return <article><Loading fallback={<p id="application-loading">loading</p>}><p id="application-titles">{titles()}</p></Loading>
    <button id="application-write" onClick={async () => { await run("application"); setStatus("saved"); }}>write</button>
    <button id="application-call" onClick={async () => { const reply = await echoTitle("application-call"); setStatus(reply); }}>call</button>
    <output id="application-status">{status()}</output></article>;
}
export function Info() { return <p id="info">native Router destination</p>; }
export const routes = defineRoutes([{ component: Shell, children: [{ path: "/", component: Tasks }, { path: "/info", component: Info }] }]);
const AppRouter = createRouter({ routes });
export default function App() { return <div id="application"><AppRouter /></div>; }`;
export const PROGRAM = `import { query, action, useAction, useNavigate } from "@solidjs/router";
import { createSignal } from "solid-js";
import { listProgramTitles, addTitle, echoTitle } from "../../src/notes";
const read = query(listProgramTitles, "program-notes");
const add = action(addTitle, "program-add");
export default function Main() {
  const run = useAction(add);
  const navigate = useNavigate();
  const [reply, setReply] = createSignal("idle");
  return <div><button id="program-read" onClick={async () => { const rows = await read(); setReply(rows.map(row => row.title).join(",") || "none"); }}>read</button>
    <button id="program-write" onClick={async () => { await run("program"); setReply("saved program"); }}>write</button>
    <button id="program-call" onClick={async () => { const result = await echoTitle("program-call"); setReply(result); }}>call</button>
    <button id="program-nav" onClick={() => navigate("/info")}>navigate</button><output id="program-reply">{reply()}</output></div>;
}`;
