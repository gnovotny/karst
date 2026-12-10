/** The same authored client source, with stock Solid server functions and no managed provider. */
import { realpathSync } from "node:fs";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import { transformAsync } from "@babel/core";
import { build, type Plugin } from "esbuild";
import {
  configureServerFunctionsServer,
  createServerReference,
  GET,
  handleServerFunctionRequest,
  registerServerReference,
} from "@solidjs/web/server-functions/server";
import { provideRequestEvent } from "@solidjs/web/storage";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";

import { MANAGED_OPTIMISTIC_APP } from "../../cli/test/fixtures/managed-optimistic-product.js";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("../../..", import.meta.url));
/**
 * The workspace's pinned stock Solid: the release builder's `solid-js@2.0.0-rc.5` input
 * (pnpm-workspace.yaml) and the `@solidjs/router` bound to it, whose pnpm virtual-store
 * directory also links the stock-bound `@solidjs/web`. Test aliases point `solid-js` at the
 * workspace fork; this bundle resolves only through this directory, never through them.
 */
const STOCK_SOLID_MODULES = dirname(
  dirname(realpathSync(join(REPO, "packages/karst/node_modules/@solidjs/router"))),
);
const STOCK_SOLID_JS = realpathSync(join(STOCK_SOLID_MODULES, "solid-js"));
/** `karst/reactive-data` is released from this source (packages/karst/release-input-census.json). */
const REACTIVE_DATA = join(REPO, "packages/karst/src/exports/reactive-data/index.ts");

type Projection = {
  rows: Array<{
    key: string;
    id?: string;
    data: { title: string; done: boolean };
    provisional: boolean;
    submissions?: Array<{ status: string; target?: string }>;
  }>;
  count: number;
  pending?: Array<{ status: string; target?: string }>;
  countPending?: Array<{ status: string }>;
  fault?: unknown;
};

async function projection(page: Page): Promise<Projection> {
  return JSON.parse(await page.locator("#projection").innerText()) as Projection;
}

function valueTrace(value: Projection) {
  const target = (item: { target?: string }) =>
    item.target?.startsWith("temporary:") ? "temporary" : item.target;
  return {
    rows: value.rows.map((row) => ({
      title: row.data.title,
      done: row.data.done,
      key: row.key.startsWith("temporary:") ? "temporary" : row.key,
      id: row.id,
      provisional: row.provisional,
      submissions:
        row.submissions?.map((item) => ({ status: item.status, target: target(item) })) ?? [],
    })),
    count: value.count,
    pending: value.pending?.map((item) => ({ status: item.status, target: target(item) })) ?? [],
    countPending: value.countPending?.map((item) => ({ status: item.status })) ?? [],
    fault: value.fault ?? null,
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

const STOCK_OPERATIONS = `
import { createServerReference, GET } from "@solidjs/web/server-functions";
export const listTasks = GET(createServerReference("stock-list")) as () => Promise<readonly {
  id: string; title: string; done: boolean;
}[]>;
export const countTasks = GET(createServerReference("stock-count")) as () => Promise<number>;
export const createTask = createServerReference("stock-create") as (
  title: string,
) => Promise<{ id: string }>;
export const correctTask = createServerReference("stock-correct") as (
  id: string, title: string,
) => Promise<boolean>;
`;
const STOCK_ENTRY = `
import { render } from "@solidjs/web";
import { createRouter, memoryHistory, revalidate } from "@solidjs/router";
import { routes } from "./App";
window.__refresh = () => { revalidate("tasks"); revalidate("task-count"); };
const Router = createRouter({ history: memoryHistory(), routes });
render(() => Router({}), document.getElementById("root"));
`;

const DIRECT_ENTRY = `
import { createMemo, createOptimistic, createOptimisticStore, createSignal, Loading } from "solid-js";
import { render } from "@solidjs/web";
import { action, createRouter, defineRoutes, memoryHistory, query, revalidate, useAction } from "@solidjs/router";
import { countTasks, createTask, correctTask, listTasks } from "./operations";
import { withLiveRefresh } from "karst/reactive-data";

const tasks = withLiveRefresh(query(listTasks, "tasks"));
const taskCount = withLiveRefresh(query(countTasks, "task-count"));
let nextTemporary = 0;
function Tasks() {
  const source = createMemo(() => tasks());
  const countSource = createMemo(() => taskCount());
  const [rows, writeRows] = createOptimisticStore(() => source().map(row => ({ ...row })), [], { key: "id" });
  const [count, writeCount] = createOptimistic(() => countSource());
  const [revision, announce] = createSignal(0);
  const listMarkers = [];
  const countMarkers = [];
  function hold(target, markers) {
    const [held, setHeld] = createOptimistic(false);
    setHeld(true);
    markers.push({ target, held });
    queueMicrotask(() => announce(value => value + 1));
  }
  const pending = markers => {
    revision();
    return markers.filter(item => item.held()).map(item => ({ status: "native-held", target: item.target }));
  };
  const create = action(createTask, "direct-create");
  const correct = action(correctTask, "direct-correct");
  create.onSubmit(title => {
    const preview = "temporary:direct:" + (++nextTemporary);
    hold(preview, listMarkers);
    hold(undefined, countMarkers);
    writeRows(draft => { draft.push({ title, done: false, __karstPreview: preview }); });
    writeCount(value => value + 1);
  });
  correct.onSubmit((id, title) => {
    hold(id, listMarkers);
    writeRows(draft => {
      const row = draft.find(item => item.id === id);
      if (row) row.title = title;
    });
  });
  const runCreate = useAction(create);
  const runCorrect = useAction(correct);
  const [title, setTitle] = createSignal("");
  const [correction, setCorrection] = createSignal("");
  const [status, setStatus] = createSignal("idle");
  async function submitCorrect(id) {
    setStatus("submitting");
    try {
      const accepted = await runCorrect(id, correction());
      setStatus(accepted ? "committed" : "Title refused.");
    }
    catch (error) { setStatus(error instanceof Error ? error.message : "unknown"); }
  }
  return <main>
    <input id="title" value={title()} onInput={event => setTitle(event.currentTarget.value)} />
    <button id="create" onClick={async () => {
      setStatus("submitting");
      try { await runCreate(title()); setStatus("committed"); }
      catch (error) { setStatus(error instanceof Error ? error.message : "unknown"); }
    }}>Create</button>
    <input id="correction" value={correction()} onInput={event => setCorrection(event.currentTarget.value)} />
    <button id="correct" onClick={() => rows[0]?.id && submitCorrect(rows[0].id)}>Correct</button>
    <button id="correct-last" onClick={() => rows.at(-1)?.id && submitCorrect(rows.at(-1).id)}>Correct last</button>
    <button id="correct-missing" onClick={() => submitCorrect("00000000-0000-0000-0000-000000000000")}>Correct missing</button>
    <p id="action-status">{status()}</p>
    <p id="mode">direct</p>
    <Loading fallback={<p id="loading">Loading</p>}>
        <pre id="projection">{JSON.stringify({
          rows: rows.map(row => ({
            key: row.__karstPreview ?? "entity:string:" + row.id,
            id: row.id,
            data: { title: row.title, done: row.done },
            provisional: Boolean(row.__karstPreview) || pending(listMarkers).some(item => item.target === row.id),
            submissions: pending(listMarkers).filter(item => item.target === (row.__karstPreview ?? row.id)),
          })),
          count: count(),
          pending: pending(listMarkers),
          countPending: pending(countMarkers),
          fault: null,
        })}</pre>
    </Loading>
  </main>;
}
window.__refresh = () => { revalidate("tasks"); revalidate("task-count"); };
const Router = createRouter({ history: memoryHistory(), routes: defineRoutes([{ path: "/", component: Tasks }]) });
render(() => Router({}), document.getElementById("root"));
`;

function stockJsx(): Plugin {
  return {
    name: "stock-solid-jsx",
    setup(builder) {
      builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
        const source = await readFile(path, "utf8");
        const transformed = await transformAsync(source, {
          filename: path,
          babelrc: false,
          configFile: false,
          presets: [[require("@babel/preset-typescript"), { isTSX: true, allExtensions: true }]],
          plugins: [
            [
              require("@solidjs/babel-plugin"),
              {
                moduleName: "@solidjs/web",
                generate: "dom",
                hydratable: true,
                builtIns: [],
                wrapConditionals: true,
                contextToCustomElements: false,
                delegateEvents: true,
              },
            ],
          ],
        });
        if (typeof transformed?.code !== "string")
          throw new Error("stock JSX transform returned no code");
        return { contents: transformed.code, loader: "js" };
      });
    },
  };
}

function reactiveData(): Plugin {
  return {
    name: "karst-reactive-data-source",
    setup(builder) {
      builder.onResolve({ filter: /^karst\/reactive-data$/ }, () => ({ path: REACTIVE_DATA }));
    },
  };
}

/** `sourceRoot` lies outside the repository, so bare imports resolve only via `nodePaths`. */
async function stockBundle(sourceRoot: string): Promise<{ app: string; direct: string }> {
  await Promise.all([
    writeFile(join(sourceRoot, "App.tsx"), MANAGED_OPTIMISTIC_APP),
    writeFile(join(sourceRoot, "operations.tsx"), STOCK_OPERATIONS),
    writeFile(join(sourceRoot, "entry.ts"), STOCK_ENTRY),
    writeFile(join(sourceRoot, "direct.tsx"), DIRECT_ENTRY),
  ]);
  const result = await build({
    entryPoints: { app: join(sourceRoot, "entry.ts"), direct: join(sourceRoot, "direct.tsx") },
    outdir: sourceRoot,
    bundle: true,
    platform: "browser",
    format: "iife",
    conditions: ["browser", "development"],
    define: { __DEV__: "true", __OBSERVE__: "true", __TEST__: "true" },
    nodePaths: [STOCK_SOLID_MODULES],
    plugins: [reactiveData(), stockJsx()],
    metafile: true,
  });
  // esbuild follows symlinks, so inputs are real paths relative to its working directory.
  const inputs = Object.keys(result.metafile!.inputs).map((path) => resolve(path));
  expect(
    inputs.some((path) =>
      /packages\/(client-compiler|client-runtime|app-host|authoring|solid-kernel)\//u.test(path),
    ),
  ).toBe(false);
  expect(inputs.some((path) => path.startsWith(`${STOCK_SOLID_JS}/`))).toBe(true);
  const [app, direct] = await Promise.all([
    readFile(join(sourceRoot, "app.js"), "utf8"),
    readFile(join(sourceRoot, "direct.js"), "utf8"),
  ]);
  return { app, direct };
}

it(
  "runs the authored view through stock Solid native optimism and ordinary HTTP server functions",
  {
    timeout: 900_000,
  },
  async () => {
    const parent = await mkdtemp(join(tmpdir(), "karst-t9-stock-"));
    const tasks = new Map<string, { id: string; title: string; done: boolean }>();
    const requestTrace: string[] = [];
    let createGate: ReturnType<typeof deferred> | undefined;
    let correctionGate: ReturnType<typeof deferred> | undefined;
    let createResponseGate: ReturnType<typeof deferred> | undefined;
    const correctionGates = new Map<string, ReturnType<typeof deferred>>();
    let nextId = 0;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let server: ReturnType<typeof createServer> | undefined;
    try {
      const bundle = await stockBundle(parent);
      configureServerFunctionsServer({
        endpoint: "/_server",
        csrf: false,
        provideEvent: (event, run) =>
          provideRequestEvent(event as Parameters<typeof provideRequestEvent>[0], run),
      });
      GET(
        createServerReference(
          registerServerReference("stock-list", async () => {
            return [...tasks.values()].sort((a, b) => a.id.localeCompare(b.id));
          }),
        ),
      );
      GET(createServerReference(registerServerReference("stock-count", async () => tasks.size)));
      registerServerReference("stock-create", async (title: string) => {
        const gate = createGate;
        if (gate !== undefined) await gate.promise;
        if (title.includes("!")) throw new Error("Title refused.");
        const id = `00000000-0000-4000-8000-${String(++nextId).padStart(12, "0")}`;
        tasks.set(id, { id, title: title.trim().toUpperCase(), done: false });
        const responseGate = createResponseGate;
        if (responseGate !== undefined) await responseGate.promise;
        return { id };
      });
      registerServerReference("stock-correct", async (id: string, title: string) => {
        const gate = correctionGates.get(title) ?? correctionGate;
        if (gate !== undefined) await gate.promise;
        if (title.includes("!")) return false;
        const prior = tasks.get(id);
        if (prior !== undefined) tasks.set(id, { ...prior, title: title.trim().toUpperCase() });
        return true;
      });
      server = createServer((req, res) => {
        void (async () => {
          if (req.url === "/" || req.url === "/direct" || req.url === undefined) {
            res.writeHead(200, { "content-type": "text/html" });
            const script = req.url === "/direct" ? "/direct.js" : "/app.js";
            res.end(
              `<!doctype html><html><body><div id="root"></div><script src="${script}"></script></body></html>`,
            );
            return;
          }
          if (req.url === "/app.js" || req.url === "/direct.js") {
            res.writeHead(200, { "content-type": "text/javascript" });
            res.end(req.url === "/direct.js" ? bundle.direct : bundle.app);
            return;
          }
          if (req.url === "/favicon.ico") {
            res.writeHead(204);
            res.end();
            return;
          }
          const bytes: Buffer[] = [];
          for await (const chunk of req) bytes.push(Buffer.from(chunk as Uint8Array));
          const url = `http://127.0.0.1:${String((server!.address() as { port: number }).port)}${req.url}`;
          const response = await handleServerFunctionRequest(
            new Request(url, {
              method: req.method,
              headers: req.headers as HeadersInit,
              ...(bytes.length === 0 ? {} : { body: Buffer.concat(bytes) }),
            }),
          );
          requestTrace.push(
            `${req.method} ${req.url} -> ${response.status}: ${await response.clone().text()}`,
          );
          res.writeHead(response.status, Object.fromEntries(response.headers));
          res.end(Buffer.from(await response.arrayBuffer()));
        })().catch((error) => {
          res.writeHead(500);
          res.end(error instanceof Error ? error.message : String(error));
        });
      });
      await new Promise<void>((resolve, reject) => {
        server!.once("error", reject);
        server!.listen(0, "127.0.0.1", resolve);
      });
      const origin = `http://127.0.0.1:${String((server.address() as { port: number }).port)}`;
      browser = await chromium.launch({
        channel: "chrome",
        headless: true,
        args: ["--no-sandbox"],
      });
      const drive = async (path: "/" | "/direct") => {
        const page = await browser!.newPage();
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const trace: Array<[string, ReturnType<typeof valueTrace>]> = [];
        let delayedKey: string | undefined;
        const expectedPending: Record<string, [number, number]> = {
          initial: [0, 0],
          "create pending": [1, 1],
          "create settled": [0, 0],
          "create rejection pending": [1, 1],
          "create rejection settled": [0, 0],
          "refusal pending": [1, 0],
          "refusal settled": [0, 0],
          "second create pending": [1, 1],
          "second create settled": [0, 0],
          "overlap first pending": [1, 0],
          "overlap second pending": [2, 0],
          "overlap B committed A pending": [2, 0],
          "overlap settled": [0, 0],
          "overlap remount": [0, 0],
          "disjoint pending": [2, 0],
          "disjoint refusal": [2, 0],
          "disjoint settled": [0, 0],
          "missing target pending": [1, 0],
          "missing target settled": [0, 0],
          "delayed result pending": [1, 1],
          "refresh before response": [1, 1],
          "delayed result settled": [0, 0],
        };
        const capture = async (label: string) => {
          const current = await projection(page);
          const [listCount, scalarCount] = expectedPending[label]!;
          expect(
            current.pending?.map((item) => item.status),
            label,
          ).toEqual(Array(listCount).fill("native-held"));
          expect(
            current.countPending?.map((item) => item.status),
            label,
          ).toEqual(Array(scalarCount).fill("native-held"));
          expect(current.fault, label).toBeNull();
          for (const row of current.rows) {
            if (row.id === undefined) expect(row.key, label).toMatch(/^temporary:/u);
            else expect(row.key, label).toBe(`entity:string:${row.id}`);
            expect(row.provisional, label).toBe(
              row.id === undefined || (row.submissions?.length ?? 0) > 0,
            );
            expect(
              row.submissions?.every((item) => item.status === "native-held"),
              label,
            ).toBe(true);
          }
          if (label === "delayed result pending") delayedKey = current.rows.at(-1)?.key;
          if (label === "refresh before response") {
            expect(current.rows.at(-1)?.key).toBe(delayedKey);
            expect(current.rows.at(-1)?.id).toBeUndefined();
          }
          trace.push([label, valueTrace(current)]);
        };
        const waitValues = async (titles: string[], count: number) => {
          try {
            await page.waitForFunction(
              ({ titles, count }) => {
                const value = document.querySelector("#projection")?.textContent;
                if (!value) return false;
                const current = JSON.parse(value);
                return (
                  current.count === count &&
                  JSON.stringify(
                    current.rows.map((row: { data: { title: string } }) => row.data.title),
                  ) === JSON.stringify(titles)
                );
              },
              { titles, count },
              { timeout: 15_000 },
            );
          } catch {
            throw new Error(
              JSON.stringify({
                path,
                expected: { titles, count },
                actual: await projection(page),
                status: await page.locator("#action-status").innerText(),
                tasks: [...tasks.values()],
                requests: requestTrace.slice(-8),
              }),
            );
          }
          return projection(page);
        };
        const submitCreate = async (title: string) => {
          await page.locator("#title").fill(title);
          await page.locator("#create").click();
        };
        const submitCorrection = async (title: string, button = "#correct") => {
          await page.locator("#correction").fill(title);
          await page.locator(button).click();
        };
        try {
          await page.goto(`${origin}${path}`);
          try {
            await page.locator("#mode").waitFor({ timeout: 5_000 });
          } catch {
            throw new Error(
              JSON.stringify({ path, errors, body: await page.locator("body").innerText() }),
            );
          }
          expect(await page.locator("#mode").innerText()).toBe(path === "/" ? "native" : "direct");
          try {
            await page.locator("#projection").waitFor({ timeout: 10_000 });
          } catch {
            throw new Error(
              JSON.stringify({
                errors,
                requestTrace,
                loading: await page.locator("#loading").count(),
                readError: await page.locator("#read-error").allTextContents(),
              }),
            );
          }
          expect(await waitValues([], 0)).toMatchObject({ rows: [], count: 0 });
          await capture("initial");

          createGate = deferred();
          await submitCreate("alpha");
          const provisional = await waitValues(["alpha"], 1);
          expect(provisional.rows[0]?.key).toMatch(/^temporary:/u);
          expect(provisional.rows[0]?.id).toBeUndefined();
          if (path === "/") {
            expect(provisional.rows[0]?.provisional).toBe(true);
            expect(provisional.pending?.[0]?.status).toBe("native-held");
            expect(provisional.countPending?.[0]?.status).toBe("native-held");
          }
          expect(tasks.size).toBe(0);
          await capture("create pending");
          createGate.resolve();
          createGate = undefined;
          const created = await waitValues(["ALPHA"], 1);
          expect(created.rows[0]?.id).toMatch(/^[0-9a-f-]{36}$/u);
          expect(created.rows[0]?.key).toBe(`entity:string:${created.rows[0]?.id}`);
          await capture("create settled");

          createGate = deferred();
          await submitCreate("reject!");
          const rejectedCreate = await waitValues(["ALPHA", "reject!"], 2);
          expect(rejectedCreate.rows[1]?.id).toBeUndefined();
          expect(tasks.size).toBe(1);
          await capture("create rejection pending");
          createGate.resolve();
          createGate = undefined;
          await page.waitForFunction(
            () => document.querySelector("#action-status")?.textContent === "Title refused.",
          );
          await waitValues(["ALPHA"], 1);
          await capture("create rejection settled");

          correctionGate = deferred();
          await submitCorrection("bad!");
          const refusedPrediction = await waitValues(["bad!"], 1);
          if (path === "/") expect(refusedPrediction.pending?.[0]?.status).toBe("native-held");
          expect([...tasks.values()][0]?.title).toBe("ALPHA");
          await capture("refusal pending");
          correctionGate.resolve();
          correctionGate = undefined;
          await page.waitForFunction(
            () => document.querySelector("#action-status")?.textContent === "Title refused.",
          );
          await waitValues(["ALPHA"], 1);
          await capture("refusal settled");

          createGate = deferred();
          await submitCreate("bravo");
          await waitValues(["ALPHA", "bravo"], 2);
          await capture("second create pending");
          createGate.resolve();
          createGate = undefined;
          await waitValues(["ALPHA", "BRAVO"], 2);
          await capture("second create settled");

          const first = deferred();
          const second = deferred();
          correctionGates.set("overlap!", first);
          correctionGates.set("beta", second);
          await submitCorrection("overlap!");
          await waitValues(["overlap!", "BRAVO"], 2);
          await capture("overlap first pending");
          await submitCorrection("beta");
          await waitValues(["beta", "BRAVO"], 2);
          await capture("overlap second pending");
          const overlapRequests = requestTrace.filter((line) =>
            line.startsWith("POST /_server/data/stock-correct"),
          ).length;
          const secondReply = page.waitForResponse(
            (response) => response.url().includes("/stock-correct") && response.status() === 200,
          );
          second.resolve();
          correctionGates.delete("beta");
          await secondReply;
          await expect.poll(() => [...tasks.values()][0]?.title).toBe("BETA");
          await page.waitForFunction(
            () => document.querySelector("#action-status")?.textContent === "committed",
          );
          await page.waitForFunction(() => {
            const current = JSON.parse(document.querySelector("#projection")?.textContent ?? "{}");
            return (
              current.rows?.[0]?.data?.title === "beta" &&
              current.pending?.length === 2 &&
              current.rows[0].provisional
            );
          });
          await capture("overlap B committed A pending");
          first.resolve();
          correctionGates.delete("overlap!");
          await expect
            .poll(
              () =>
                requestTrace.filter((line) => line.startsWith("POST /_server/data/stock-correct"))
                  .length,
            )
            .toBe(overlapRequests + 2);
          await page.waitForFunction(
            () => document.querySelector("#action-status")?.textContent === "Title refused.",
          );
          await waitValues(["BETA", "BRAVO"], 2);
          await capture("overlap settled");
          await page.reload();
          await waitValues(["BETA", "BRAVO"], 2);
          await capture("overlap remount");

          const left = deferred();
          const right = deferred();
          correctionGates.set("one", left);
          correctionGates.set("two!", right);
          await submitCorrection("one");
          await waitValues(["one", "BRAVO"], 2);
          await submitCorrection("two!", "#correct-last");
          await waitValues(["one", "two!"], 2);
          await capture("disjoint pending");
          const disjointRequests = requestTrace.filter((line) =>
            line.startsWith("POST /_server/data/stock-correct"),
          ).length;
          const rightReply = page.waitForResponse(
            (response) => response.url().includes("/stock-correct") && response.status() === 200,
          );
          right.resolve();
          correctionGates.delete("two!");
          expect(await (await rightReply).text()).toBe("false");
          await expect
            .poll(
              () =>
                requestTrace.filter((line) => line.startsWith("POST /_server/data/stock-correct"))
                  .length,
            )
            .toBe(disjointRequests + 1);
          await page.waitForFunction(() => {
            const current = JSON.parse(document.querySelector("#projection")?.textContent ?? "{}");
            return (
              current.rows?.[0]?.data?.title === "one" &&
              current.rows?.[1]?.data?.title === "two!" &&
              current.pending?.length === 2
            );
          });
          expect([...tasks.values()][1]?.title).toBe("BRAVO");
          await capture("disjoint refusal");
          left.resolve();
          correctionGates.delete("one");
          await expect.poll(() => [...tasks.values()][0]?.title).toBe("ONE");
          await expect
            .poll(
              () =>
                requestTrace.filter((line) => line.startsWith("POST /_server/data/stock-correct"))
                  .length,
            )
            .toBe(disjointRequests + 2);
          await page.waitForFunction(() => {
            const current = JSON.parse(document.querySelector("#projection")?.textContent ?? "{}");
            return (
              current.rows?.[0]?.data?.title === "ONE" &&
              current.rows?.[1]?.data?.title === "BRAVO" &&
              current.pending?.length === 0
            );
          });
          await capture("disjoint settled");
          await page.reload();
          await waitValues(["ONE", "BRAVO"], 2);

          correctionGate = deferred();
          await submitCorrection("ghost", "#correct-missing");
          const missing = await waitValues(["ONE", "BRAVO"], 2);
          if (path === "/") expect(missing.pending?.[0]?.status).toBe("native-held");
          await capture("missing target pending");
          correctionGate.resolve();
          correctionGate = undefined;
          await page.waitForFunction(
            () => document.querySelector("#action-status")?.textContent === "committed",
          );
          await waitValues(["ONE", "BRAVO"], 2);
          await capture("missing target settled");

          createResponseGate = deferred();
          await submitCreate("charlie");
          await waitValues(["ONE", "BRAVO", "charlie"], 3);
          await capture("delayed result pending");
          await expect.poll(() => tasks.size).toBe(3);
          const refreshReply = page.waitForResponse(
            (response) => response.url().includes("/stock-list") && response.status() === 200,
          );
          await page.evaluate(() => Reflect.get(window, "__refresh")());
          const refreshRows = (await (await refreshReply).json()) as Array<{
            id: string;
            title: string;
          }>;
          expect(refreshRows.at(-1)).toMatchObject({
            id: "00000000-0000-4000-8000-000000000003",
            title: "CHARLIE",
          });
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
              ),
          );
          // Stock Solid retains its temporary optimistic row until the action result arrives.
          await page.waitForFunction(() => {
            const current = JSON.parse(document.querySelector("#projection")?.textContent ?? "{}");
            return (
              current.rows?.at(-1)?.id === undefined &&
              current.rows?.at(-1)?.data?.title === "charlie" &&
              current.pending?.length === 1 &&
              current.countPending?.length === 1
            );
          });
          await capture("refresh before response");
          createResponseGate.resolve();
          createResponseGate = undefined;
          await waitValues(["ONE", "BRAVO", "CHARLIE"], 3);
          await capture("delayed result settled");
          expect(errors).toEqual([]);
          return trace;
        } finally {
          await page.close();
        }
      };
      const directTrace = await drive("/direct");
      tasks.clear();
      nextId = 0;
      const fallbackTrace = await drive("/");
      expect(fallbackTrace).toEqual(directTrace);
      expect(
        requestTrace.some(
          (line) => line.includes("stock-create -> 500:") && line.includes("Title refused."),
        ),
      ).toBe(true);
      expect(requestTrace.some((line) => line.includes("stock-correct -> 200: false"))).toBe(true);
    } finally {
      createGate?.resolve();
      correctionGate?.resolve();
      createResponseGate?.resolve();
      for (const gate of correctionGates.values()) gate.resolve();
      await browser?.close().catch(() => undefined);
      if (server !== undefined)
        await new Promise<void>((resolve) => server!.close(() => resolve()));
      await rm(parent, { recursive: true, force: true });
    }
  },
);
