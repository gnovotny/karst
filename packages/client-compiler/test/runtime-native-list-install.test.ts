import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { normalizeProjectModules } from "@karst/nf-transform";
import { admitPatchManifest } from "@karst/atlas";
import { emitRevision, type EcosystemBundleBuilder } from "@karst/client-compiler/session-compile";
import type { EmittedModule } from "@karst/client-compiler";
import { linkedDeltas } from "./linked-deltas";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import { revision, join, coldPlan } from "../../authoring/test/runtime-signal-plan-harness";
import { solidForkEsbuild } from "./solid-fork-esbuild";
import type { NativeListFixture, runNativeListInstall } from "./fixtures/native-list-browser";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const source = (rows: string[], selector = "(row: string) => row", extra = "") => `
import { createSignal, For } from "solid-js";
export function Row(props: {label: string}) {
  const [draft, setDraft] = createSignal("");
  const first = draft();
  return <input data-label={props.label} data-first={first} value={draft()}
    onInput={event => setDraft(event.currentTarget.value)} />;
}
export function App() {
  const suffix = "x";
  return <div>${extra}<For each={${JSON.stringify(rows)}} keyed={${selector}}>
    {row => <Row label={row()} />}
  </For></div>;
}`;
const base = source(["a", "b", "c"]);
const reordered = source(["c", "a", "d"]);
function spreadSource(rows: string[], opaque = false, selector = "(row: string) => row") {
  const options = `{ each: ${JSON.stringify(rows)}, keyed: ${selector} }`;
  return source(rows, selector)
    .replace(
      'const suffix = "x";',
      `const suffix = "x";${opaque ? ` const options = ${options};` : ""}`,
    )
    .replace(
      `<For each={${JSON.stringify(rows)}} keyed={${selector}}>`,
      `<For {...${opaque ? "options" : options}}>`,
    );
}
const nested = (groups: { id: string; rows: string[] }[]) =>
  base.slice(0, base.indexOf("export function App")) +
  `
export function Group(props: {rows: string[]}) {
  return <For each={props.rows} keyed={(row: string) => row}>{row => <Row label={row()} />}</For>;
}
export function App() {
  return <div><For each={${JSON.stringify(groups)}} keyed={(group: {id: string; rows: string[]}) => group.id}>
    {group => <Group rows={group().rows} />}
  </For></div>;
}`;
const asynchronous = (rows: string[], next: boolean, reveal = true) =>
  source(rows)
    .replace("createSignal, For", "createSignal, createMemo, For, Loading, Reveal")
    .replace(
      "const first = draft();",
      `const first = draft(); const ready = createMemo(${next ? "async " : ""}() => "${next ? "ready" : "before"}");`,
    )
    .replace("return <input", "return <div><input")
    .replace(
      "onInput={event => setDraft(event.currentTarget.value)} />;",
      "onInput={event => setDraft(event.currentTarget.value)} /><span>{ready()}</span></div>;",
    )
    .replace(
      "return <div><For",
      `return <div>${reveal ? "<Reveal>" : ""}<Loading fallback={<b>loading</b>}><For`,
    )
    .replace("</For></div>", `</For></Loading>${reveal ? "</Reveal>" : ""}</div>`);
const withAncestor = (text: string, next: boolean) =>
  text.replace("function App()", "function View(props: {version: number})") +
  `\nexport function App() { return <View version={${next ? 1 : 0}} />; }`;
// Sort Row before ZGroup in the delta manifest: ownership must order the drains.
const nestedBase = nested([
  { id: "one", rows: ["a", "b"] },
  { id: "two", rows: ["c"] },
]).replaceAll("Group", "ZGroup");
const scenarios = [
  {
    name: "closed spread parent reorder",
    before: spreadSource(["a", "b", "c"]),
    after: spreadSource(["c", "a", "d"]),
    values: ["C", "A", ""],
    retainedNodes: [2, 0, -1],
  },
  {
    name: "opaque spread resets unproved row correspondence",
    before: spreadSource(["a", "b", "c"], true),
    after: spreadSource(["c", "a", "d"], true),
    values: ["", "", ""],
  },
  {
    name: "changed spread selector capture resets rows",
    before: spreadSource(["a", "b", "c"], false, "(row: string) => row + suffix"),
    after: spreadSource(["c", "a", "d"], false, "(row: string) => row + suffix").replace(
      'suffix = "x"',
      'suffix = "y"',
    ),
    values: ["", "", ""],
  },
  {
    name: "ancestor, list and async row edits",
    before: withAncestor(asynchronous(["a", "b", "c"], false, false), false),
    after: withAncestor(asynchronous(["c", "a", "d"], true, false), true),
    sorted: true,
    settledText: "readyreadyready",
    values: ["C", "A", ""],
    retainedNodes: [2, 0, -1],
  },
  {
    name: "ancestor, list and synchronous row edits",
    before: withAncestor(base, false),
    after: withAncestor(reordered.replace("<input", '<input placeholder="new"'), true),
    sorted: true,
    values: ["C", "A", ""],
    retainedNodes: [2, 0, -1],
  },
  {
    name: "row-only edit under unchanged list",
    before: base,
    after: base.replace("<input", '<input placeholder="new"'),
    values: ["A", "B", "C"],
    retainedNodes: [0, 1, 2],
  },
  {
    name: "nested group and row edits under unchanged outer list",
    before: nestedBase,
    after: nestedBase
      .replace("each={props.rows}", "each={props.rows.slice()}")
      .replace("<input", '<input placeholder="new"'),
    sorted: true,
    values: ["A", "B", "C"],
    retainedNodes: [0, 1, 2],
  },
  // Reveal is intentionally not certified as single-render by identity-transform.
  // Settlement must work, but its unproved ancestor cannot authorize draft transfer.
  {
    name: "async successor reveal",
    before: asynchronous(["a", "b", "c"], false),
    after: asynchronous(["c", "a", "d"], true),
    settledText: "readyreadyready",
    labels: ["c", "a", "d"],
    values: ["", "", ""],
    ambiguous: true,
  },
  {
    name: "async successor retains certified rows",
    before: asynchronous(["a", "b", "c"], false, false),
    after: asynchronous(["c", "a", "d"], true, false),
    settledText: "readyreadyready",
    labels: ["c", "a", "d"],
    values: ["C", "A", ""],
  },
  {
    name: "nested lists",
    before: nested([
      { id: "one", rows: ["a", "b"] },
      { id: "two", rows: ["c"] },
    ]),
    after: nested([
      { id: "two", rows: ["c"] },
      { id: "one", rows: ["b", "a", "d"] },
    ]),
    values: ["C", "B", "A", ""],
  },
  {
    name: "missing predecessor placement evidence",
    before: base,
    after: reordered,
    missing: "previous",
    values: ["", "", ""],
  },
  {
    name: "missing successor placement evidence",
    before: base,
    after: reordered,
    missing: "current",
    values: ["", "", ""],
  },
  {
    name: "parent reorder",
    before: base,
    after: reordered,
    values: ["C", "A", ""],
    retainedNodes: [2, 0, -1],
  },
  {
    name: "duplicate occurrences",
    before: source(["a", "a", "b"]),
    after: source(["b", "a", "a"]),
    values: ["C", "A", "B"],
  },
  {
    name: "renumbered sites",
    before: base,
    after: source(["c", "a", "d"], "(row: string) => row", "<span>new</span>"),
    values: ["C", "A", ""],
  },
  {
    name: "parent and row edits",
    before: base,
    after: reordered.replace("<input", '<input placeholder="new"'),
    values: ["C", "A", ""],
  },
  {
    name: "changed selector",
    before: base,
    after: source(["c", "a", "d"], "(row: string) => row.toUpperCase()"),
    values: ["", "", ""],
  },
  {
    name: "changed capture",
    before: source(["a", "b", "c"], "(row: string) => row + suffix"),
    after: source(["c", "a", "d"], "(row: string) => row + suffix").replace(
      'suffix = "x"',
      'suffix = "y"',
    ),
    values: ["", "", ""],
  },
  {
    name: "ambiguous list placement",
    before: base,
    after: base.replace(
      "</For></div>",
      '</For><For each={["a","b","c"]} keyed={(row: string) => row}>{row => <Row label={row()} />}</For></div>',
    ),
    values: ["", "", "", "", "", ""],
  },
  {
    name: "aborted preparation",
    before: base,
    after: reordered,
    abort: true,
    values: ["A", "B", "C"],
  },
  {
    name: "failed row reveal",
    before: base,
    after: base.replace(
      "const first = draft();",
      'const first = draft(); if (first === "C") { throw new Error("row failure"); }',
    ),
    failed: true,
    values: ["A", "B", "C"],
  }, // rollback seeds the restored rows' drafts
  {
    name: "new callback index argument",
    before: base,
    after: reordered.replace(
      "{row => <Row label={row()} />}",
      "{(row, index) => <Row label={row() + index()} />}",
    ),
    values: ["", "", ""],
  },
  {
    name: "empty fallback replacement",
    before: source([]).replace("<For each=", "<For fallback={<span>old</span>} each="),
    after: source([]).replace("<For each=", "<For fallback={<span>new</span>} each="),
    values: [],
  },
];

let browser: Browser;
let builder: EcosystemBundleBuilder & { readonly library: EmittedModule };
let origin: string;
const files = new Map<string, Uint8Array>();
const server = createServer((request, response) => {
  const path = new URL(request.url!, "http://localhost").pathname;
  const bytes = files.get(path);
  response.writeHead(bytes === undefined ? 404 : 200, {
    "content-type": path.endsWith(".html") ? "text/html" : "text/javascript",
  });
  response.end(bytes);
});
function serve(module: EmittedModule) {
  expect(hashCanonicalId("b3:", module.bytes)).toBe(module.hash);
  files.set(module.url, module.bytes);
}

beforeAll(async () => {
  const runtime = fileURLToPath(
    new URL("../../client-runtime/src/image/web-backend.ts", import.meta.url),
  );
  const driver = fileURLToPath(new URL("./fixtures/native-list-browser.ts", import.meta.url));
  const fork = solidForkEsbuild("client");
  const bundled = await build({
    stdin: {
      // `heldRead` is exported by both stars (web re-exports solid-js/internal's binding): name it.
      contents: `export * from 'solid-js'; export * from '@solidjs/web'; export {heldRead} from 'solid-js';
      export {addEvent,className,getNextElement,insert,spread,setAttribute,setAttributeNS,setProperty,style,template} from ${JSON.stringify(runtime)};
      export {runNativeListInstall} from ${JSON.stringify(driver)};`,
      resolveDir: import.meta.dirname,
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    conditions: ["browser", "import"],
    target: "es2022",
    logLevel: "silent",
    ...fork,
    plugins: [
      ...fork.plugins,
      {
        name: "native-web",
        setup(api) {
          api.onResolve({ filter: /^@solidjs\/web$/ }, () => ({
            path: fileURLToPath(new URL("../../solid-kernel/web/web.js", import.meta.url)),
          }));
        },
      },
    ],
  });
  const bytes = bundled.outputFiles[0]!.contents;
  const hash = hashCanonicalId("b3:", bytes);
  const library = { bytes, hash, url: `/m/${hash.replace(":", "-")}.js`, map: new Uint8Array() };
  builder = Object.assign(
    async () => {
      throw Error("unexpected ecosystem import in fixture");
    },
    { library },
  );
  serve(library);
  files.set(
    "/index.html",
    new TextEncoder().encode(
      `<script type="module">import {runNativeListInstall} from ${JSON.stringify(library.url)};window.runNativeListInstall=runNativeListInstall;</script>`,
    ),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw Error("missing server address");
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ channel: "chrome", headless: true });
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function compile(text: string, seq: 0 | 1) {
  const rev = await revision(text, seq, String(seq + 1), builder);
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source: text }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const { revision: input } = await admittedNativeClientInput({
    project,
    authoredSiteRoster: rev.roster,
    projectId: "signal-join",
  });
  const emitted = await emitRevision(input, builder);
  expect(emitted.cold.bytes).toEqual(rev.publication.cold.bytes);
  serve(emitted.cold);
  return { rev, input, emitted };
}

describe("native list ownership through real emission and prepared installation", () => {
  it.each(scenarios)(
    "$name",
    async (scenario) => {
      const previous = await compile(scenario.before, 0);
      const current = await compile(scenario.after, 1);
      // Mutation controls: real derivation must not turn an absent placement
      // observation into unchanged correspondence at a coincidentally equal id.
      const withoutBindings = (rev: typeof previous.rev) => ({
        ...rev,
        publication: { ...rev.publication, authoredSiteBindings: [] },
      });
      const joined = await join(
        "missing" in scenario && scenario.missing === "previous"
          ? withoutBindings(previous.rev)
          : previous.rev,
        "missing" in scenario && scenario.missing === "current"
          ? withoutBindings(current.rev)
          : current.rev,
      );
      const beforeSources = new Map(previous.input.declarations.map((d) => [d.def, d.source]));
      const changed = current.input.declarations
        .filter((d) => beforeSources.get(d.def) !== d.source)
        .map((d) => d.def);
      const linked = await linkedDeltas(current.input, current.emitted);
      const deltas = changed.map((slot) => {
        const module = linked.get(slot)!;
        serve(module);
        return { slot, url: module.url, hash: module.hash };
      });
      if ("sorted" in scenario) deltas.sort((a, b) => a.slot.localeCompare(b.slot));
      const fixture: NativeListFixture = {
        before: {
          url: previous.emitted.cold.url,
          imageId: previous.rev.imageId,
          projectId: previous.rev.head.projectId,
          plan: coldPlan(previous.rev),
          libraryKey: builder.library.hash,
        },
        abort: "abort" in scenario && scenario.abort === true,
        ...("settledText" in scenario ? { settledText: scenario.settledText } : {}),
        manifest: admitPatchManifest({
          imageId: current.rev.imageId,
          compilerExecutionId: current.rev.imageId,
          projectId: current.rev.head.projectId,
          library: [{ url: builder.library.url, hash: builder.library.hash }],
          cold: { url: current.emitted.cold.url, hash: current.emitted.cold.hash },
          entry: "app/main.tsx#App",
          ecosystemTouched: [],
          predecessorImageId: previous.rev.imageId,
          deltas,
          removed: [],
          sourceTarget: joined.sourceTarget,
          applicationPlan: joined.applicationPlan,
          signalPlan: joined.plan,
        }),
      };
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.goto(`${origin}/index.html`);
        await page.waitForFunction(() => "runNativeListInstall" in window);
        const result: Awaited<ReturnType<typeof runNativeListInstall>> = JSON.parse(
          await page.evaluate(async (json) => {
            const driver = (
              window as unknown as { runNativeListInstall: typeof runNativeListInstall }
            ).runNativeListInstall;
            return JSON.stringify(await driver(JSON.parse(json)));
          }, JSON.stringify(fixture)),
        );
        expect(result.beforeCommit).toEqual(result.initial);
        expect(result.outcome.kind).toBe(
          "abort" in scenario ? "refused" : "failed" in scenario ? "failed" : "installed",
        );
        if (result.outcome.kind === "installed") {
          expect(result.outcome.continuity.contradictions).toBe(0);
          if ("ambiguous" in scenario) {
            expect(result.outcome.continuity.transferred).toBe(0);
            expect(result.outcome.continuity.resets.length).toBeGreaterThan(0);
            expect(
              result.outcome.continuity.resets.every(
                (reset) => reset.reason === "ambiguous-origin",
              ),
            ).toBe(true);
          }
          expect(result.final.rows.map((row) => row.first)).toEqual(scenario.values);
          expect(result.interaction.rows.map((row) => row.value)).toEqual(
            scenario.values.map((value, i) => (i === 0 ? "edited-after-install" : value)),
          );
        }
        if (result.outcome.kind === "failed")
          expect(result.outcome.recovery.outcome).toMatchObject({
            kind: "halted",
            reason: "restoration-not-built",
          });
        expect(result.final.rows.map((row) => row.value)).toEqual(scenario.values);
        if ("retainedNodes" in scenario)
          expect(result.retainedNodes).toEqual(scenario.retainedNodes);
        if ("labels" in scenario)
          expect(result.final.rows.map((row) => row.label)).toEqual(scenario.labels);
        if (scenario.name === "empty fallback replacement" || scenario.name === "renumbered sites")
          expect(result.final.text).toBe("new");
        if (scenario.name === "parent and row edits")
          expect(result.final.placeholders).toEqual(["new", "new", "new"]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    },
    60_000,
  );
});
