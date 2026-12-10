/**
 * A Promise read where JSX needs a value (a Router query called in JSX), or a call on a local
 * holding a query's Promise, gets a hint naming the memo that reads it, and a relationship's field
 * selected directly gets the nested-select hint, from the release's installed checker over real
 * `@solidjs/router` and `karst/db` types.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { emitProjectDialectDts, normalizeSource } from "@karst/nf-transform";
import {
  createInstalledCheckerVerdictBackendV1,
  installedCheckerProjectDialectV1,
} from "@karst/ts-checker";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { generateProjectCollectionTypings } from "../../authoring/src/project-collection-typings.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { installedTypeCheckerAuthority } from "../src/installed-checker-authority.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  testProjectDependencies,
} from "./project-dependencies-fixture.js";

const sha256 = (source: string): `sha256:${string}` =>
  `sha256:${createHash("sha256").update(source).digest("hex")}`;

const document = (path: string, source: string) => ({
  path,
  source,
  sourceSha256: sha256(source),
  componentTargets: [] as const,
});

const fixture = (name: string) =>
  readFile(new URL(`./fixtures/jsx-promise-read/${name}`, import.meta.url), "utf8");

const projection = createProjectCatalogServing().servingProjection;
let root: string;
let installedChecker: ReturnType<typeof installedTypeCheckerAuthority>;

// One installed release serves every case; each case starts its own backend.
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-checker-promise-read-"));
  await installTestReleasePackages(root);
  await installTestDependencies(root);
  installedChecker = installedTypeCheckerAuthority(
    await testProjectDependencies(root),
    false,
    installedCheckerProjectDialectV1(emitProjectDialectDts(projection)),
    "tsrs",
  );
}, 60_000);

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The diagnostics of `page` beside the measured run's schema and `listEquipment` read. */
async function pageDiagnostics(page: string) {
  return projectDiagnostics(
    { "src/server/schema.ts": await fixture("schema.ts.txt") },
    { "src/operations.ts": await fixture("operations.ts.txt"), "src/routes/index.tsx": page },
  );
}

/** The diagnostics of one project: `schemas` declare its collections, `sources` are its other files. */
async function projectDiagnostics(
  schemas: Readonly<Record<string, string>>,
  sources: Readonly<Record<string, string>>,
) {
  const schemaDocuments = Object.entries(schemas).map(([path, source]) => document(path, source));
  const collectionSource = generateProjectCollectionTypings(
    {
      files: await Promise.all(
        schemaDocuments.map(async (schema) => ({
          path: schema.path,
          nf: await normalizeSource(schema.source, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
          imports: [],
        })),
      ),
    },
    projection,
  ).declarations;
  const created = await createInstalledCheckerVerdictBackendV1(installedChecker.authority);
  if (created.kind !== "ready") throw new Error(JSON.stringify(created.diagnostics));
  try {
    const checked = await created.backend.open({
      sourceManifestId: `sm1_b3:${"3".repeat(32)}`,
      documents: [
        ...Object.entries(sources).map(([path, source]) => document(path, source)),
        ...schemaDocuments,
      ].sort((left, right) => (left.path < right.path ? -1 : 1)),
      collectionDeclaration: { source: collectionSource, sourceSha256: sha256(collectionSource) },
    });
    if (checked.kind !== "checked") throw new Error(JSON.stringify(checked.diagnostics));
    await created.backend.settle(checked.candidate, "abandoned");
    return checked.verdict.diagnostics;
  } finally {
    await created.backend.close();
  }
}

/** Rows of `rows` on one-based `line`. */
const on = (rows: readonly VerdictRow[], line: number) => rows.filter((row) => row.line === line);
type VerdictRow = Awaited<ReturnType<typeof projectDiagnostics>>[number];

/** `message` starts with `hint` and then the checker's own message, which starts with `checker`. */
function expectHint(message: string | undefined, hint: string, checker: string): void {
  expect(message).toMatch(new RegExp(`^${escape(hint)}\\n${escape(checker)}`, "u"));
}

test("a Router query called in <For each> gets the memo hint, without the item rows it causes", async () => {
  // The measured miss (live-brief 2026-11-26, hand-written tracker, call 2), cut to the table.
  const rows = await pageDiagnostics(await fixture("index.tsx.txt"));
  expect(rows, JSON.stringify(rows, null, 1)).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    code: "KST_TYPE_ERROR",
    fault: "user",
    file: "src/routes/index.tsx",
    tsCode: 2769,
  });
  expectHint(
    rows[0]!.message,
    'Hint: `rows()` is a Promise; JSX needs its settled value. In `Home`, before its `return`, add `const rowsValue = createMemo(() => rows());` and write `each={rowsValue()}` in place of `each={rows()}`. Put the JSX that reads `rowsValue()` inside `<Errored fallback={…}><Loading fallback={…}>…</Loading></Errored>`. Import `createMemo`, `Errored` and `Loading` from "solid-js".',
    "No overload matches this call.",
  );
}, 60_000);

test("a <Show when> callback and a direct read get the hint; handlers, props and other errors keep the checker's message", async () => {
  const page = [
    'import { createMemo, Errored, Loading, Show, type Accessor } from "solid-js";',
    'import { query } from "@solidjs/router";',
    'import { listEquipment } from "../operations";',
    'const equipment = query(listEquipment, "equipment");',
    "async function save(): Promise<boolean> { return true; }",
    'async function label(): Promise<string> { return "red"; }',
    "function Card(props: { items: Accessor<unknown[]> }) { return <p>{props.items().length}</p>; }",
    "export default function Detail() {",
    '  const title = createMemo(() => "x");',
    "  const look = { color: label() };",
    "  return <main>",
    "    <Show when={equipment()}>{(list) => <p>{list().length}{list().at(0)?.id}</p>}</Show>",
    "    <Show when={equipment()} keyed>{(list) => <p>{list.length}</p>}</Show>",
    "    <button onClick={save()}>Save</button>",
    "    <button onClick={() => alert(equipment().length)}>Count</button>",
    "    <p title={title}>x</p>",
    "    <Card items={equipment()} />",
    "    <p style={look}>x</p>",
    "  </main>;",
    "}",
    "export function Inline() {",
    "  return <Loading fallback={<p>…</p>}><p>{equipment().length}</p></Loading>;",
    "}",
    "",
  ].join("\n");
  const rows = await pageDiagnostics(page);
  const dump = JSON.stringify(rows, null, 1);
  // One row per line: the second member read of one `when` value is dropped.
  expect(
    rows.map((row) => row.line),
    dump,
  ).toEqual([12, 13, 14, 15, 16, 17, 18, 22]);
  expectHint(
    on(rows, 12)[0]!.message,
    "Hint: `equipment()` is a Promise; JSX needs its settled value. In `Detail`, before its `return`, add `const equipmentValue = createMemo(() => equipment());` and write `when={equipmentValue()}` in place of `when={equipment()}`. Put the JSX that reads `equipmentValue()` inside `<Errored fallback={…}><Loading fallback={…}>…</Loading></Errored>`.",
    "Property 'length' does not exist on type 'Promise<",
  );
  // The same read again in the same component names the memo the first hint adds; a keyed
  // callback's value is the `when` value itself.
  expectHint(
    on(rows, 13)[0]!.message,
    "Hint: `equipment()` is a Promise; JSX needs its settled value. With the `equipmentValue` memo from the first hint, write `when={equipmentValue()}` in place of `when={equipment()}`.",
    "Property 'length' does not exist on type 'Promise<",
  );
  // A Promise where a handler belongs is a call to drop; a handler awaits; a component prop may
  // take an accessor; a Promise inside an object value is the object's mismatch.
  for (const line of [14, 15, 16, 17, 18])
    expect(on(rows, line)[0]!.message, dump).not.toContain("Hint:");
  // Under a <Loading> boundary the hint leaves the boundary out.
  expectHint(
    on(rows, 22)[0]!.message,
    "Hint: `equipment()` is a Promise; JSX needs its settled value. In `Inline`, before its `return`, add `const equipmentValue2 = createMemo(() => equipment());` and write `equipmentValue2().length` in place of `equipment().length`.",
    "Property 'length' does not exist on type 'Promise<",
  );
}, 60_000);

test("a read the component body cannot hold keeps the checker's message; an arrow component is told to take a block body", async () => {
  const page = [
    'import { createEffect, For } from "solid-js";',
    "declare function load(id: string): Promise<string[]>;",
    "declare function keyOf(): Promise<boolean>;",
    'export const top = <For each={load("a")}>{(x) => <p>{x}</p>}</For>;',
    "export function List(props: { ids: string[] }) {",
    "  return <For each={props.ids}>{(id) => <For each={load(id)}>{(x) => <p>{x}</p>}</For>}</For>;",
    "}",
    'export const Arrow = () => <For each={load("b")}>{(x) => <p>{x}</p>}</For>;',
    "export function Effect() {",
    '  createEffect(() => <For each={load("c")}>{(x) => <p>{x}</p>}</For>, () => {});',
    '  return <For each={["a"]} keyed={keyOf()}>{(x) => <p>{x}</p>}</For>;',
    "}",
    "export function Two() {",
    '  return <main><For each={load("d")}>{(x) => <p>{x}</p>}</For><For each={load("e")}>{(x) => <p>{x}</p>}</For></main>;',
    "}",
    "",
  ].join("\n");
  const rows = await pageDiagnostics(page);
  const dump = JSON.stringify(rows, null, 1);
  // Module scope and an effect compute have no component; `load(id)` names the outer `<For>`
  // callback's `id`. Each keeps its `<For>` item row too.
  for (const line of [4, 6, 10]) {
    expect(
      on(rows, line).map((row) => row.tsCode),
      dump,
    ).toEqual([2769, 2322]);
    expect(on(rows, line)[0]!.message).toMatch(/^No overload matches/u);
  }
  // `keyed` takes a function or a boolean: no value read to suggest.
  expect(on(rows, 11).length, dump).toBeGreaterThan(0);
  for (const row of on(rows, 11)) expect(row.message).not.toContain("Hint:");
  // Two reads in one file never share a memo name.
  expect(
    on(rows, 14).map((row) => /const (\w+) = /u.exec(row.message)?.[1]),
    dump,
  ).toEqual(["loadValue2", "loadValue3"]);
  // The hinted `<For>` drops its item's `Type 'Accessor<any>' is not assignable` row.
  expect(on(rows, 8), dump).toHaveLength(1);
  expectHint(
    on(rows, 8)[0]!.message,
    'Hint: `load("b")` is a Promise; JSX needs its settled value. Give `Arrow` a block body and, before its `return`, add `const loadValue = createMemo(() => load("b"));` and write `each={loadValue()}` in place of `each={load("b")}`. Put the JSX that reads `loadValue()` inside `<Errored fallback={…}><Loading fallback={…}>…</Loading></Errored>`. Import `createMemo`, `Errored` and `Loading` from "solid-js".',
    "No overload matches this call.",
  );
}, 60_000);

const BOUNDARY = [
  "<Errored fallback={<p>Error</p>}><Loading fallback={<p>…</p>}>",
  "</Loading></Errored>",
];

test("a relationship's field selected directly and a called query result get hints whose rewrites type-check", async () => {
  // The measured misses (live-brief 2026-11-27, hand-written volunteer-rota, frame 1406): no hint
  // on either row, and the next save dropped the relationship and rendered `volunteerId`.
  const schema = { "src/server/schema.ts": await fixture("volunteer-rota/schema.ts.txt") };
  const operations = await fixture("volunteer-rota/operations.ts.txt");
  const page = await fixture("volunteer-rota/index.tsx.txt");
  const rows = await projectDiagnostics(schema, {
    "src/operations.ts": operations,
    "src/routes/index.tsx": page,
  });
  const dump = JSON.stringify(rows, null, 1);
  // The second `rows()` read follows from the same declaration: one row per fix.
  expect(
    rows.map((row) => [row.file, row.tsCode]),
    dump,
  ).toEqual([
    ["src/operations.ts", 2353],
    ["src/routes/index.tsx", 2349],
  ]);
  expectHint(
    rows[0]!.message,
    'In select, "volunteer" is a relationship: its fields go in a nested select. Write volunteer: { select: {name:true} } in place of volunteer:{name:true}.',
    "Object literal may only specify known properties, and 'name' does not exist in type '{ select?: Select<\"volunteer\">",
  );
  expectHint(
    rows[1]!.message,
    'Hint: `rows` holds the Promise that `shifts()` returned. Write `const rows = createMemo(() => shifts());` in place of `const rows=shifts();`; the existing `rows()` reads then return the settled value. Put the JSX that reads `rows()` inside `<Errored fallback={…}><Loading fallback={…}>…</Loading></Errored>`. Import `createMemo`, `Errored` and `Loading` from "solid-js".',
    "This expression is not callable.",
  );
  const fixed = await projectDiagnostics(schema, {
    "src/operations.ts": operations.replace(
      "volunteer:{name:true}",
      "volunteer: { select: {name:true} }",
    ),
    "src/routes/index.tsx": page
      .replace(
        '{For,Show} from "solid-js"',
        '{createMemo,Errored,For,Loading,Show} from "solid-js"',
      )
      .replace("const rows=shifts();", "const rows = createMemo(() => shifts());")
      .replace('<div class="mt-6 grid gap-3">', `${BOUNDARY[0]}<div class="mt-6 grid gap-3">`)
      .replace("</Show></div>", `</Show></div>${BOUNDARY[1]}`),
  });
  expect(fixed, JSON.stringify(fixed, null, 1)).toEqual([]);
}, 60_000);

test("each called query result in a component gets its own hint, under a .map callback too", async () => {
  // The measured miss (live-brief 2026-11-27, default tool-library, frame 1816).
  const schemas = {
    "src/server/tools.ts": await fixture("tool-library/tools.ts.txt"),
    "src/server/loans.ts": await fixture("tool-library/loans.ts.txt"),
  };
  const page = await fixture("tool-library/index.tsx.txt");
  const rows = await projectDiagnostics(schemas, { "src/routes/index.tsx": page });
  const dump = JSON.stringify(rows, null, 1);
  expect(
    rows.map((row) => [row.line, row.tsCode]),
    dump,
  ).toEqual([
    [22, 2349],
    [23, 2349],
  ]);
  expectHint(
    rows[0]!.message,
    'Hint: `toolRows` holds the Promise that `tools()` returned. Write `const toolRows = createMemo(() => tools());` in place of `const toolRows = tools();`; the existing `toolRows()` reads then return the settled value. Put the JSX that reads `toolRows()` inside `<Errored fallback={…}><Loading fallback={…}>…</Loading></Errored>`. Import `createMemo`, `Errored` and `Loading` from "solid-js".',
    "This expression is not callable.",
  );
  expectHint(
    rows[1]!.message,
    'Hint: `loanRows` holds the Promise that `loans()` returned. Write `const loanRows = createMemo(() => loans());` in place of `const loanRows = loans();`; the existing `loanRows()` reads then return the settled value. Put the JSX that reads `loanRows()` inside `<Errored fallback={…}><Loading fallback={…}>…</Loading></Errored>`. Import `createMemo`, `Errored` and `Loading` from "solid-js".',
    "This expression is not callable.",
  );
  const fixed = await projectDiagnostics(schemas, {
    "src/routes/index.tsx": page
      .replace(
        'import { Title } from "@solidjs/meta";',
        'import { Title } from "@solidjs/meta";\nimport { createMemo, Errored, Loading } from "solid-js";',
      )
      .replace("const toolRows = tools();", "const toolRows = createMemo(() => tools());")
      .replace("const loanRows = loans();", "const loanRows = createMemo(() => loans());")
      .replace("<section ", `${BOUNDARY[0]}<section `)
      .replace("</section>", `</section>${BOUNDARY[1]}`),
  });
  // The rows are typed now, which exposes the trial's own `new Date(activeLoan.dueDate)` over a
  // `Date | null` field (line 26 before the added import).
  expect(
    fixed.map((row) => [row.line, row.tsCode, row.message.split("\n").at(-1)]),
    JSON.stringify(fixed, null, 1),
  ).toEqual([[27, 2769, "      Type 'null' is not assignable to type 'string | number'."]]);
}, 60_000);

test("other uncallable values and other unknown select keys keep the checker's message", async () => {
  const schema = { "src/server/schema.ts": await fixture("volunteer-rota/schema.ts.txt") };
  const operations = [
    'import {GET} from "@solidjs/web/server-functions";',
    'import {find} from "karst/db";',
    'export const a=GET(async()=>{"use server"; return find({collection:"shift",select:{bogus:true}});});',
    'export const b=GET(async()=>{"use server"; return find({collection:"shift",select:{volunteer:{select:{nope:true}}}});});',
    'export const c=GET(async()=>{"use server"; return find({collection:"shift",select:{volunteer:{select:{name:true},phone:true}}});});',
    // Server code holds no component: no memo.
    'export async function d(){"use server"; const r=find({collection:"shift"}); return r();}',
    "",
  ].join("\n");
  const page = [
    'import { For } from "solid-js";',
    'import { query } from "@solidjs/router";',
    'import { a } from "../operations";',
    'const shifts = query(a, "shifts");',
    "const early = shifts();",
    "declare const ready: Promise<number[]>;",
    "export function Page(props: { load: Promise<number[]> }) {",
    '  const text = "x";',
    "  const held = ready;",
    "  const rows = shifts();",
    "  const clicked = shifts();",
    "  return <main>",
    "    <p>{text()}</p>",
    "    <p>{early().length}</p>",
    "    <p>{props.load().length}</p>",
    "    <p>{held().length}</p>",
    "    <For each={[ready]}>{(rows) => <p>{rows().length}</p>}</For>",
    "    <button onClick={() => clicked().length}>Count</button>",
    "  </main>;",
    "}",
    "",
  ].join("\n");
  const rows = await projectDiagnostics(schema, {
    "src/operations.ts": operations,
    "src/routes/index.tsx": page,
  });
  const dump = JSON.stringify(rows, null, 1);
  expect(
    rows.map((row) => [row.file, row.line, row.tsCode]),
    dump,
  ).toEqual([
    ["src/operations.ts", 3, 2353],
    ["src/operations.ts", 4, 2322],
    ["src/operations.ts", 5, 2322],
    ["src/operations.ts", 6, 2349],
    ["src/routes/index.tsx", 13, 2349],
    ["src/routes/index.tsx", 14, 2349],
    ["src/routes/index.tsx", 15, 2349],
    ["src/routes/index.tsx", 16, 2349],
    ["src/routes/index.tsx", 17, 2349],
    ["src/routes/index.tsx", 18, 2349],
  ]);
  for (const row of rows) {
    expect(row.message, dump).not.toContain("Hint:");
    expect(row.message, dump).not.toContain("In select");
  }
}, 60_000);

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
