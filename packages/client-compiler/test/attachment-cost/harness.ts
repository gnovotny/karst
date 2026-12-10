/**
 * Paired browser cost harness for attachment support (the active and rollback rows reuse its page
 * and heap helpers in `active-harness.ts`).
 * Each arm is one production compile of the same authored source; a page
 * boots it through the real built library and `bootClientRevision.prepareCold` in Chrome, CSR
 * (empty root) or hydration (the production render adapter's server document).
 *
 * One sample is one fresh browser context: GC + heap before the cold module loads, after it loads
 * and evaluates, and after mount; timed mount (`reveal` through hydration settlement and drained
 * promise reactions, so the dormant port's settlement work is inside the interval, while browser
 * style/layout/paint is not); timed all-row updates.
 * GC and heap reads stay outside timed intervals. Validation pages (one per arm and mode, untimed)
 * record DOM bytes, hydration claims and event behavior.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { BrowserContext, CDPSession, Page } from "playwright";
import type { ClientRevisionHydrationV1 } from "@karst/atlas";
import { uiRenderHydrationOfPlanV1 } from "../../src/server/ui-render";
import { bundleUiRenderer, renderBuffered } from "../ui-render-fixture";
import { RENDER_ID, ROWS, hydrationOf, type CompiledArm } from "./fixture";

export type Mode = "csr" | "hydrate";
export interface Arm {
  readonly name: string;
  readonly compiled: CompiledArm;
}
export interface ServerDocument {
  readonly html: string;
  readonly script: string;
}

export async function serverDocument(compiled: CompiledArm): Promise<ServerDocument> {
  const outcome = await renderBuffered((await bundleUiRenderer(compiled)).install(), {
    url: "http://127.0.0.1/",
    hydration: uiRenderHydrationOfPlanV1(compiled.plan, RENDER_ID),
    read: () => Promise.reject(new Error("no reads")),
  });
  if (outcome.kind !== "complete") throw new Error(`adapter render ${outcome.kind}`);
  return { html: outcome.html, script: outcome.hydrationScript };
}

/**
 * The page's boot module. `validate` additionally records `sharedConfig.registry` claims (the
 * hydration identity); timed pages never install that wrapper.
 */
export function bootScript(libraryUrl: string, validate: boolean): string {
  return `
const library = await import(${JSON.stringify(libraryUrl)});
const evidence = globalThis.__ev = { diagnostics: [], claimed: [], misses: [] };
${
  validate
    ? `{
  let registry;
  const wrapped = new WeakSet();
  Object.defineProperty(library.sharedConfig, "registry", { configurable: true, get() { return registry; }, set(value) {
    registry = value;
    if (value && !wrapped.has(value)) {
      wrapped.add(value);
      const get = value.get.bind(value);
      value.get = (key) => { evidence.serverKeys ??= value.size; const node = get(key);
        if (node === undefined) evidence.misses.push(key); else evidence.claimed.push(key); return node; };
    }
  } });
}`
    : ""
}
const refuse = () => Promise.resolve({ ok: false, code: "KST_SERVER_TRANSPORT_UNAVAILABLE", fault: "system", message: "no server operations",
  repair: { id: "retry-after", params: { phase: "pre-accept" } } });
const ports = {
  mount: document.getElementById("root"),
  moduleBroker: { importServed: (ref) => import(ref.url), importAuthored: () => Promise.reject(new Error("unexpected authored import")) },
  invocation: { accept: refuse, acceptServerReference: refuse },
  report: (diagnostic) => evidence.diagnostics.push({ code: diagnostic.code, params: diagnostic.params }),
};
const macrotask = () => new Promise((resolve) => { const channel = new MessageChannel(); channel.port1.onmessage = () => resolve(); channel.port2.postMessage(0); });
let handle;
globalThis.__prepare = async (manifest, hydration) => {
  handle = await library.bootClientRevision.prepareCold(manifest, hydration === null ? ports : { ...ports, hydration });
};
globalThis.__mount = async () => {
  const started = performance.now();
  handle.reveal();
  library.flush();
  const revealed = performance.now();
  const outcome = await handle.settleHydration();
  if (outcome === undefined || outcome.ok) handle.finalize(); else handle.rollback();
  // Drain promise reactions (the dormant port settles hydrated owners in one) without yielding
  // to a task, so browser style/layout/paint stays outside the compute interval.
  for (let turn = 0; turn < 32; turn++) await null;
  const settled = performance.now();
  await macrotask();
  document.getElementById("root").offsetHeight;
  const laidOut = performance.now();
  return { revealMs: revealed - started, mountMs: settled - started, renderMs: laidOut - settled,
    outcome: outcome === undefined ? null : outcome.ok ? "ok" : outcome.diagnostic.code };
};
globalThis.__update = (iterations) => {
  const setters = globalThis.__rowSetters;
  const timings = [];
  for (let iteration = 1; iteration <= iterations; iteration++) {
    const started = performance.now();
    for (const set of setters.values()) set(iteration);
    library.flush();
    timings.push(performance.now() - started);
  }
  return { timings, rows: setters.size };
};
globalThis.__ready = true;
`;
}

export function html(document: ServerDocument | null): string {
  return (
    `<!doctype html><meta charset=utf-8>${document?.script ?? ""}<div id=root>${document?.html ?? ""}</div>` +
    `<script>globalThis.__server = [...document.querySelectorAll("#root [_hk]")];</script>` +
    `<script type=module src=/boot.js></script>`
  );
}

/** One loopback server for every arm: `/?arm=&mode=&kind=` pages plus all modules. */
export async function serveArms(
  arms: readonly Arm[],
  documents: ReadonlyMap<string, ServerDocument>,
): Promise<{
  readonly origin: string;
  close(): Promise<void>;
}> {
  const modules = new Map<string, Uint8Array>();
  for (const arm of arms) for (const [url, bytes] of arm.compiled.modules) modules.set(url, bytes);
  const libraryUrl = arms[0]!.compiled.manifest.library[0]!.url;
  if (arms.some((arm) => arm.compiled.manifest.library[0]!.url !== libraryUrl))
    throw new Error("arms differ in library");
  const boots = { timed: bootScript(libraryUrl, false), validate: bootScript(libraryUrl, true) };
  const server: Server = createServer((request, response) => {
    // Pages live at "/" (the fixture's only route); the query selects arm, mode and boot kind.
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const boot = /^\/boot-(timed|validate)\.js$/.exec(url.pathname);
    if (boot !== null) {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(boots[boot[1] as "timed" | "validate"]);
      return;
    }
    if (url.pathname === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return;
    }
    const bytes = modules.get(url.pathname);
    if (bytes !== undefined) {
      response.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
      response.end(Buffer.from(bytes));
      return;
    }
    const [armName, mode, kind] = [
      url.searchParams.get("arm"),
      url.searchParams.get("mode"),
      url.searchParams.get("kind"),
    ];
    const document = mode === "hydrate" ? documents.get(armName ?? "") : null;
    if (
      url.pathname !== "/" ||
      document === undefined ||
      (kind !== "timed" && kind !== "validate")
    ) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(html(document).replace("src=/boot.js", `src=/boot-${kind}.js`));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export async function heap(
  cdp: CDPSession,
): Promise<{ usedSize: number; totalSize: number; embedderHeapUsedSize: number }> {
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  return (await cdp.send("Runtime.getHeapUsage")) as {
    usedSize: number;
    totalSize: number;
    embedderHeapUsedSize: number;
  };
}

export async function open(
  context: BrowserContext,
  url: string,
): Promise<{ page: Page; errors: string[] }> {
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(url);
  await page.waitForFunction(() => (globalThis as { __ready?: boolean }).__ready === true);
  return { page, errors };
}

function hydrationInput(arm: Arm, mode: Mode): ClientRevisionHydrationV1 | null {
  return mode === "hydrate" ? hydrationOf(arm.compiled.plan) : null;
}

export interface TimedSample {
  readonly arm: string;
  readonly mode: Mode;
  readonly block: number;
  readonly position: number;
  readonly mount: { revealMs: number; mountMs: number; renderMs: number; outcome: string | null };
  readonly heap: {
    readonly start: number;
    readonly loaded: number;
    readonly mounted: number;
    readonly embedderMounted: number;
  };
  readonly dom: { nodes: number; jsEventListeners: number; documents: number };
  readonly updateMs: readonly number[];
  readonly errors: readonly string[];
}

export async function timedSample(
  context: BrowserContext,
  origin: string,
  arm: Arm,
  mode: Mode,
  block: number,
  position: number,
  updates: number,
): Promise<TimedSample> {
  const { page, errors } = await open(
    context,
    `${origin}/?arm=${arm.name}&mode=${mode}&kind=timed`,
  );
  const cdp = await context.newCDPSession(page);
  const start = await heap(cdp);
  await page.evaluate(
    ([manifest, hydration]) =>
      (
        globalThis as unknown as {
          __prepare(m: unknown, h: unknown): Promise<void>;
        }
      ).__prepare(manifest, hydration),
    [arm.compiled.manifest, hydrationInput(arm, mode)] as const,
  );
  const loaded = await heap(cdp);
  const mount = await page.evaluate(() =>
    (
      globalThis as unknown as {
        __mount(): Promise<TimedSample["mount"]>;
      }
    ).__mount(),
  );
  const mounted = await heap(cdp);
  const dom = (await cdp.send("Memory.getDOMCounters")) as TimedSample["dom"];
  const update = await page.evaluate(
    (count) =>
      (
        globalThis as unknown as {
          __update(n: number): { timings: number[]; rows: number };
        }
      ).__update(count),
    updates,
  );
  const check = await page.evaluate(() => {
    const cell = (row: number, column: number) =>
      document.querySelector(`tr[data-row="${row}"] td:nth-child(${column})`)?.textContent;
    return {
      rows: document.querySelectorAll("tr[data-row]").length,
      first: cell(0, 3),
      last: cell(999, 3),
    };
  });
  if (mount.outcome !== null && mount.outcome !== "ok")
    throw new Error(`hydration outcome ${mount.outcome}`);
  if (
    update.rows !== ROWS ||
    check.rows !== ROWS ||
    check.first !== String(updates) ||
    check.last !== String(updates)
  ) {
    throw new Error(
      `invalid sample ${JSON.stringify({ arm: arm.name, mode, update: update.rows, check })}`,
    );
  }
  const diagnostics = await page.evaluate(
    () => (globalThis as unknown as { __ev: { diagnostics: unknown[] } }).__ev.diagnostics,
  );
  if (diagnostics.length > 0) throw new Error(`boot diagnostics ${JSON.stringify(diagnostics)}`);
  await page.close();
  return {
    arm: arm.name,
    mode,
    block,
    position,
    mount,
    heap: {
      start: start.usedSize,
      loaded: loaded.usedSize,
      mounted: mounted.usedSize,
      embedderMounted: mounted.embedderHeapUsedSize,
    },
    dom,
    updateMs: update.timings,
    errors,
  };
}

export interface ValidationRecord {
  readonly arm: string;
  readonly mode: Mode;
  readonly htmlAfterMount: string;
  readonly htmlAfterEvents: string;
  readonly claims: {
    serverKeys: number | null;
    claimed: string[];
    misses: string[];
    serverNodes: number;
    serverNodesKept: number;
  };
  readonly dom: { nodes: number; jsEventListeners: number; documents: number };
  readonly events: {
    readonly edit: string | null;
    readonly rank: string | null;
    readonly draft: string | null;
  };
  readonly handler: { readonly clickName: string | null; readonly dblclickName: string | null };
  readonly errors: readonly string[];
}

/** Untimed: DOM bytes, hydration claims and event behavior of one arm. */
export async function validate(
  context: BrowserContext,
  origin: string,
  arm: Arm,
  mode: Mode,
): Promise<ValidationRecord> {
  const { page, errors } = await open(
    context,
    `${origin}/?arm=${arm.name}&mode=${mode}&kind=validate`,
  );
  const cdp = await context.newCDPSession(page);
  await page.evaluate(
    ([manifest, hydration]) =>
      (
        globalThis as unknown as {
          __prepare(m: unknown, h: unknown): Promise<void>;
        }
      ).__prepare(manifest, hydration),
    [arm.compiled.manifest, hydrationInput(arm, mode)] as const,
  );
  await page.evaluate(() => (globalThis as unknown as { __mount(): Promise<unknown> }).__mount());
  const htmlAfterMount = await page.evaluate(() => document.getElementById("root")!.innerHTML);
  const claims = await page.evaluate(() => {
    const scope = globalThis as unknown as {
      __ev: { serverKeys?: number; claimed: string[]; misses: string[] };
      __server: Element[];
    };
    return {
      serverKeys: scope.__ev.serverKeys ?? null,
      claimed: [...scope.__ev.claimed].sort(),
      misses: scope.__ev.misses,
      serverNodes: scope.__server.length,
      serverNodesKept: scope.__server.filter((node) => node.isConnected).length,
    };
  });
  const dom = (await cdp.send("Memory.getDOMCounters")) as ValidationRecord["dom"];
  const handler = await page.evaluate(() => {
    const row = document.querySelector('tr[data-row="500"]')!;
    const name = (element: Element | null, key: string) => {
      const value = (element as unknown as Record<string, unknown> | null)?.[key];
      return typeof value === "function" ? value.name : null;
    };
    return {
      clickName: name(row.querySelector("td.edit"), "_$$click"),
      dblclickName: name(row.querySelector("td.draft"), "_$$dblclick"),
    };
  });
  await page.locator('tr[data-row="500"] td.edit').click();
  await page.locator('tr[data-row="500"] td.draft').dblclick();
  const events = await page.evaluate(() => {
    const cell = (column: number) =>
      document.querySelector(`tr[data-row="500"] td:nth-child(${column})`)?.textContent ?? null;
    return { edit: cell(4), rank: cell(7), draft: cell(5) };
  });
  const htmlAfterEvents = await page.evaluate(() => document.getElementById("root")!.innerHTML);
  await page.close();
  return {
    arm: arm.name,
    mode,
    htmlAfterMount,
    htmlAfterEvents,
    claims,
    dom,
    events,
    handler,
    errors,
  };
}

/** Blocks alternate arm order (ABBA); the first `warmup` blocks are discarded by the caller. */
export function blockOrder<T>(arms: readonly T[], block: number): readonly T[] {
  return block % 2 === 0 ? arms : [...arms].reverse();
}
