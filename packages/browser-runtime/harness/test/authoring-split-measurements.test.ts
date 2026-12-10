// The authoring split measured on the browser runtime, `direct` against `worker` (the supervisor's
// harness-only `boundaryMode`). Runs only under `KARST_RECORD_MEASUREMENTS=1` and asserts only
// that each run completed: `ui-demo` on SQLite in karstbox, single origin, headless Chrome,
// one image; every run opens a fresh profile. It writes raw rows to `KARST_C6_OUT` (default
// `.karst/performance-work/authoring-stage3-<date>/`) for a summary script kept beside them.
// Blocks, selected by `KARST_C6_BLOCKS` (comma-separated, default all but `follow`):
// - `abba`: `KARST_C6_ORDER` (default direct, worker, worker, direct), or `KARST_C6_RESOURCES`
//   (below). Each run makes one cold streamed CRUD `application_write`, then `KARST_C6_EDITS` (6)
//   warm ones 4 s apart, while the preview frame sends each serving probe kind every 100 ms (open
//   loop) from 5 s before the first warm edit to 5 s after the last. Per edit: stream start, call, reply, and the frame showing its
//   text, from Mail (the frame goes back there first); an edit not shown records the frame's
//   address and release and the page's refused answers. Event-loop lateness of pid 1 and the
//   authoring thread (the measurement preload's `event-loop`) and of the page; the preload's work
//   lines (prepare and save spans, preview marks and counts); memory after a forced GC in every
//   target at start, edit 0 and the last edit; the 1-minute load.
// - `clone`: one `worker` run with the boundary channel's clone timing and no probes.
// - `profile`: one run per mode with CPU profiles of pid 1 and the page over two warm edits.
// - `boot`: `KARST_C6_PAIRS` (5) alternated pairs; each run is a first visit (a fresh profile), then a returning visit
//   (a reload), without the measurement preload.
// - `follow`: one `worker` run, no probes: a cold edit, a streamed edit whose preview the frame
//   follows to its collection's route, then two whole (unstreamed) edits; each must be shown.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Frame, Page } from "playwright";

import { ensureImage } from "../../src/image.js";
import { ensureStarterBundle } from "../../src/starter-bundles.js";
import { openHarness, type Harness } from "../src/harness.js";
import { bundleAgentDriver } from "../scripts/agent-driver-bundle.mjs";
import { expected113 } from "./expected-headers.js";

type Mode = "direct" | "worker";

const RECORD = process.env.KARST_RECORD_MEASUREMENTS === "1";
const STARTER = "ui-demo";
// Raw CDP on a fixed port: Playwright's CDP session cannot address the flat child sessions of the
// Worker targets. Assumes no other Chrome on this machine uses the port.
const PORT = 9353;
const WARM = Number(process.env.KARST_C6_EDITS ?? 6);
const BLOCKS = new Set((process.env.KARST_C6_BLOCKS ?? "abba,clone,profile,boot").split(","));
const ORDER = (process.env.KARST_C6_ORDER ?? "direct,worker,worker,direct").split(",") as Mode[];
const TAG = process.env.KARST_C6_TAG ?? "1";
const OUT =
  process.env.KARST_C6_OUT ??
  fileURLToPath(
    new URL(
      `../../../../.karst/performance-work/authoring-stage3-${new Date().toISOString().slice(0, 10)}/`,
      import.meta.url,
    ),
  );
const GAP_MS = 4_000;
const IDLE_MS = 5_000;
const BOOT_TEXT = "Inbox";
/**
 * The resource monitor's R2 check: `KARST_C6_RESOURCES` (e.g. off,on,on,off) replaces the abba
 * order with `worker` runs whose page keeps its resource monitor (`on`: the memory loop, pressure,
 * the editor's footer subscription and its posts, and each measurement's figure pushed to every
 * guest) or loses it (`off`). Every other run is `off`. Each such row records `process.memoryUsage()`
 * of pid 1 and the authoring thread at the end, the pushes' proof (`off` reads the fallback).
 * In `off` Helm's footer slot stays mounted, since the chrome mounts it for any page bridge, but
 * with no sample it draws nothing and runs no clock. Each row records Chrome's CPU over the edits.
 * `ForceEagerMeasureMemory`, which the forced-GC memory samples need, would turn the monitor's
 * 60 s measurement into a back-to-back loop, so a run passes it only with the monitor off, and
 * `KARST_C6_RESOURCES` runs take no memory samples.
 */
const RESOURCES = process.env.KARST_C6_RESOURCES?.split(",").map((arm) => arm === "on");

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const load = () => Number(readFileSync("/proc/loadavg", "utf8").split(" ")[0]);
const writeRow = (block: string, label: string, row: unknown) => {
  mkdirSync(join(OUT, block), { recursive: true });
  writeFileSync(join(OUT, block, `${label}.json`), JSON.stringify(row));
};

/**
 * The page's measurement hooks, in every document of the page. A preview frame reports when a
 * wanted text first shows (its parent's `__c6.wants`). The top document wraps the supervisor's
 * `start` to set the mode, the preload's `measure` list and the agent driver, and records the
 * runtime's events and the preload's lines; it notes the newest headers of each preview request
 * kind the probes replay, and its own main thread's lateness of a 10 ms timer.
 */
const pageScript = (mode: Mode, measure: readonly string[] | null, resources: boolean) => `(() => {
  const wall = () => performance.timeOrigin + performance.now();
  if (window.top !== window) {
    const c6 = window.top.__c6;
    if (c6 === undefined) return;
    // The page's resource samples reaching the editor: the R2 check's proof the monitor ran.
    window.addEventListener("message", (event) => {
      if (event.data?.type !== "host-karstbox" || event.data.action !== "resources") return;
      c6.resources.samples += 1;
      c6.resources.last = event.data.sample;
    });
    let queued = false;
    const check = () => {
      queued = false;
      const text = document.body?.innerText ?? "";
      for (const want of c6.wants) if (c6.shown[want] === undefined && text.includes(want)) c6.shown[want] = wall();
    };
    new MutationObserver(() => {
      if (queued || c6.wants.every((want) => c6.shown[want] !== undefined)) return;
      queued = true;
      requestAnimationFrame(check);
    }).observe(document, { subtree: true, childList: true, characterData: true });
    return;
  }
  const c6 = (window.__c6 = { wants: [${JSON.stringify(BOOT_TEXT)}], shown: {}, events: [], work: [], edits: [], tail: [], seen: {}, lag: [], probes: [], resources: { on: ${String(resources)}, samples: 0 } });
  ${
    resources
      ? ""
      : `// Monitor off: no memory or pressure API, and the editor's subscriptions never reach the page.
  // The harness's own memory samples keep the measurement through __c6.
  const measureMemory = Performance.prototype.measureUserAgentSpecificMemory;
  if (measureMemory !== undefined) c6.measureMemory = () => measureMemory.call(performance);
  delete Performance.prototype.measureUserAgentSpecificMemory;
  delete globalThis.PressureObserver;
  window.addEventListener("message", (event) => {
    if (event.data?.type === "host-karstbox" && event.data.action === "resources") event.stopImmediatePropagation();
  });`
  }
  let last = performance.now();
  setInterval(() => {
    const at = performance.now();
    const late = at - last - 10;
    last = at;
    if (late > 5) c6.lag.push([+(performance.timeOrigin + at).toFixed(1), +late.toFixed(1)]);
  }, 10);
  let pending = "";
  const record = (event) => {
    if (event.type === "stderr") return;
    if (event.type !== "stdout") {
      const { at, text, ...rest } = event;
      if (c6.events.length < 2000) c6.events.push({ ...rest, atMs: performance.timeOrigin + (at ?? performance.now()) });
      return;
    }
    pending += event.text;
    for (let end = pending.indexOf("\\n"); end >= 0; end = pending.indexOf("\\n")) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      if (line.startsWith("C6_WORK:")) c6.work.push(JSON.parse(line.slice(8)));
      else if (line.startsWith("D6_EDIT_MEASUREMENT:")) c6.edits.push({ atMs: wall(), ...JSON.parse(line.slice(20)) });
      else c6.tail = [...c6.tail.slice(-60), line.slice(0, 300)];
    }
  };
  // The page imports the supervisor of its own build (\`data-page-base\`, \`/host/b/<build>/\`),
  // named on the root element, which the parser has not made yet.
  new Promise((resolve) => {
    const base = () => document.documentElement?.dataset.pageBase;
    if (base() !== undefined) return resolve(base());
    const observer = new MutationObserver(() => {
      if (base() === undefined) return;
      observer.disconnect();
      resolve(base());
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true });
  }).then((base) => import(base + "supervisor.js")).then(({ RuntimeSupervisor }) => {
    const start = RuntimeSupervisor.prototype.start;
    RuntimeSupervisor.prototype.start = async function (options) {
      c6.supervisor = this;
      const driver = await (await fetch("/host/c6-agent-driver.cjs")).text();
      const result = await start.call(this, {
        ...options,
        boundaryMode: ${JSON.stringify(mode)},
        driver,
        ${measure === null ? "" : `measurement: true, measure: ${JSON.stringify(measure)},`}
        onEvent: (event) => {
          try { record(event); } catch {}
          options.onEvent?.(event);
        },
      });
      c6.timings = result.timings;
      return result;
    };
  });
  const kindOf = (method, path) => {
    const p = path.split("?")[0];
    if (p === "/") return method === "GET" ? "document" : undefined;
    if (p === "/assets/client-revision.json") return "ui-revision";
    if (/^\\/m\\/b3-[0-9a-f]+\\.(js|json|css)$/.test(p)) return "published-file";
    if (p.startsWith("/_server/")) return method === "GET" ? "server-get" : "server-post";
    if (p === "/__karst/conversations") return "helm-get";
    if (p === "/__karst/project/snapshot") return "feed-snapshot";
    return undefined;
  };
  const add = MessagePort.prototype.addEventListener;
  MessagePort.prototype.addEventListener = function (type, listener, options) {
    if (type !== "message" || typeof listener !== "function") return add.call(this, type, listener, options);
    return add.call(this, type, function (event) {
      const d = event.data;
      if (d?.type === "karst-preview:http-request" && typeof d.path === "string") {
        const method = d.method || "GET";
        const kind = kindOf(method, d.path);
        const headers = d.headers ?? [];
        if (kind !== undefined && !headers.some(([name]) => name === "x-c6-probe") && !(kind === "published-file" && c6.seen[kind]))
          c6.seen[kind] = { method, path: d.path, headers, body: d.body ? new TextDecoder().decode(d.body) : undefined };
      }
      return listener.call(this, event);
    }, options);
  };
})()`;

/** Starts the probes in the preview frame: each kind every 100 ms, open loop, staggered. */
const PROBES = `(() => {
  const c6 = window.top.__c6;
  const wall = () => performance.timeOrigin + performance.now();
  const FORBID = /^(host|cookie|connection|content-length|origin|referer|user-agent|accept-encoding|sec-|proxy-)/i;
  // The page's feed snapshot asks for settled attachments; the bare path is probed beside it.
  const feed = c6.seen["feed-snapshot"];
  if (feed?.path.includes("?")) c6.seen["feed-snapshot-bare"] = { ...feed, path: feed.path.split("?")[0] };
  const kinds = Object.keys(c6.seen);
  c6.probing = true;
  kinds.forEach((kind, index) => {
    const send = async () => {
      const seen = c6.seen[kind];
      const headers = { "x-c6-probe": kind };
      for (const [name, value] of seen.headers) if (!FORBID.test(name)) headers[name] = value;
      const at = wall();
      let status = 0;
      try {
        const response = await fetch(seen.path, { method: seen.method, headers, cache: "no-store", credentials: "same-origin", ...(seen.body ? { body: seen.body } : {}) });
        status = response.status;
        await response.arrayBuffer();
      } catch {
        status = -1;
      }
      c6.probes.push([kind, +at.toFixed(1), +(wall() - at).toFixed(1), status]);
    };
    setTimeout(() => {
      const timer = setInterval(() => (c6.probing ? void send() : clearInterval(timer)), 100);
    }, (index * 100) / kinds.length);
  });
  return kinds;
})()`;

/** Chrome DevTools over the browser endpoint, with flat sessions per target. */
class Cdp {
  readonly #pending = new Map<number, (message: { result?: unknown; error?: unknown }) => void>();
  readonly sessions = new Map<string, { sessionId: string; role: string }>();
  #ws!: WebSocket;
  #id = 0;

  async open(): Promise<this> {
    const version = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()) as {
      webSocketDebuggerUrl: string;
    };
    this.#ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      this.#ws.onopen = resolve;
      this.#ws.onerror = reject;
    });
    this.#ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: unknown;
      };
      if (message.id === undefined) return;
      this.#pending.get(message.id)?.(message);
      this.#pending.delete(message.id);
    };
    return this;
  }

  // oxlint-disable-next-line typescript/no-explicit-any -- CDP results are untyped JSON
  send(method: string, params: object = {}, sessionId?: string, ms = 30_000): Promise<any> {
    const id = ++this.#id;
    this.#ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`CDP ${method} timed out`)), ms);
      this.#pending.set(id, (message) => {
        clearTimeout(timer);
        if (message.error !== undefined)
          reject(new Error(`${method}: ${JSON.stringify(message.error)}`));
        else resolve(message.result);
      });
    });
  }

  /** Attaches to every page and Worker target not yet known and names its role. */
  async targets(sandbox: string): Promise<{ sessionId: string; role: string }[]> {
    const { targetInfos } = (await this.send("Target.getTargets")) as {
      targetInfos: { targetId: string; type: string; url: string }[];
    };
    for (const target of targetInfos) {
      if (this.sessions.has(target.targetId)) continue;
      if (target.type !== "worker" && !(target.type === "page" && target.url.startsWith(sandbox)))
        continue;
      // A Worker that ended since `getTargets` (a finished guest thread) is skipped.
      const attached = await this.send(
        "Target.attachToTarget",
        { targetId: target.targetId, flatten: true },
        undefined,
        5_000,
      ).catch((error: unknown) => {
        if (String(error).includes("No target with given id found")) return undefined;
        throw error;
      });
      if (attached === undefined) continue;
      const { sessionId } = attached;
      const identity = await this.send(
        "Runtime.evaluate",
        {
          expression: `(() => { try { return JSON.stringify({ pid: process.pid, argv1: process.argv[1], thread: process.getBuiltinModule("node:worker_threads").threadId }); } catch { return "{}"; } })()`,
          returnByValue: true,
        },
        sessionId,
        3_000,
      ).then(
        (answer) => JSON.parse(answer.result.value as string) as Record<string, unknown>,
        () => ({ deaf: true }) as Record<string, unknown>,
      );
      this.sessions.set(target.targetId, { sessionId, role: roleOf(target, identity) });
    }
    return [...this.sessions.values()];
  }

  close(): void {
    this.#ws?.close();
  }
}

function roleOf(target: { type: string; url: string }, identity: Record<string, unknown>): string {
  if (target.type === "page") return "page";
  // A Worker that does not answer (one blocked in `Atomics.wait`) is left out of GC and heaps.
  if (identity.deaf === true) return `deaf-${target.url.split("/").at(-1)?.slice(0, 40) ?? ""}`;
  const argv1 = typeof identity.argv1 === "string" ? identity.argv1 : "";
  const pid = `${String(identity.pid)}.${String(identity.thread)}`;
  if (argv1.endsWith("/karst/dist/bin.js"))
    return identity.thread === 0 ? "pid1" : `pid1-thread-${pid}`;
  if (argv1.endsWith("/karst/dist/authoring-worker.js")) return "authoring";
  if (argv1.includes("project-service-host-child")) return `host-child-${pid}`;
  if (argv1.includes("strada-lsp-server")) return `strada-${pid}`;
  if (argv1.includes("agent-driver")) return `driver-${pid}`;
  if (identity.pid !== undefined) return `guest-${pid}`;
  return `worker-${target.url.split("/").at(-1)?.slice(0, 40) ?? ""}`;
}

/** Chrome's processes (the browser with this debugging port and its descendants): VmRSS and PSS. */
function chromeMemory(): { processes: number; rssMb: number; pssMb: number } {
  const tree = chromeTree();
  let rssKb = 0;
  let pssKb = 0;
  for (const pid of tree) {
    try {
      rssKb += Number(
        /VmRSS:\s+(\d+)/u.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0,
      );
      pssKb += Number(
        /^Pss:\s+(\d+)/mu.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))?.[1] ?? 0,
      );
    } catch {
      /* the process ended */
    }
  }
  return { processes: tree.size, rssMb: rssKb / 1024, pssMb: pssKb / 1024 };
}

/**
 * CPU seconds (user + system) of Chrome's process tree, where karstbox's service and every guest
 * run: a run whose edits cost more CPU than the arm's quietest shares the machine.
 */
function chromeCpu(): number {
  let ticks = 0;
  for (const pid of chromeTree()) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      ticks += Number(fields[11]) + Number(fields[12]);
    } catch {
      /* the process ended */
    }
  }
  return ticks / 100;
}

/** The browser with this debugging port and its descendants. */
function chromeTree(): Set<number> {
  const all = readdirSync("/proc")
    .filter((name) => /^\d+$/u.test(name))
    .flatMap((pid) => {
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
        return [{ pid: Number(pid), ppid, cmd: readFileSync(`/proc/${pid}/cmdline`, "utf8") }];
      } catch {
        return [];
      }
    });
  const root = all.find(
    (row) => row.cmd.includes(`--remote-debugging-port=${PORT}`) && !row.cmd.includes("--type="),
  );
  const tree = new Set(root === undefined ? [] : [root.pid]);
  for (let size = -1; size !== tree.size;) {
    size = tree.size;
    for (const row of all) if (tree.has(row.ppid)) tree.add(row.pid);
  }
  return tree;
}

let image: Awaited<ReturnType<typeof ensureImage>>;
let bundleDir: string;
let webRoot: string;

interface Run {
  readonly harness: Harness;
  readonly page: Page;
  readonly cdp: Cdp;
  /** Each refused answer to the page's own requests (not the probes'), with its coded body. */
  readonly refused: string[];
}

/** A fresh profile's first visit in `mode`, until the frame shows the starter's page. */
async function openRun(
  mode: Mode,
  measure: readonly string[] | null,
  resources = false,
): Promise<Run> {
  const harness = await openHarness({
    imageOverride: image,
    originMode: "single",
    expected: expected113,
    starterBundles: new Map([[STARTER, bundleDir]]),
    webRoots: [webRoot],
    karstbox: (origins) => ({
      imageVersion: image.boot.version,
      previewOrigin: origins.preview,
      debug: true,
    }),
    args: [
      `--remote-debugging-port=${PORT}`,
      ...(resources ? [] : ["--enable-blink-features=ForceEagerMeasureMemory"]),
    ],
  });
  const refused: string[] = [];
  harness.page.context().on("response", (response) => {
    if (response.status() < 400 || response.request().headers()["x-c6-probe"] !== undefined) return;
    const line = `${new Date().toISOString()} ${response.status()} ${response.request().method()} ${new URL(response.url()).pathname}`;
    void response.text().then(
      (body) => refused.push(`${line} ${body.slice(0, 400)}`),
      () => refused.push(line),
    );
  });
  try {
    await harness.page.addInitScript({ content: pageScript(mode, measure, resources) });
    await harness.page.goto(`${harness.origins.sandbox}/`);
    await shown(harness.page);
    return { harness, page: harness.page, cdp: await new Cdp().open(), refused };
  } catch (error) {
    const state = await harness.page
      .evaluate(
        `JSON.stringify({ screen: document.documentElement.dataset.pageScreen, code: document.documentElement.dataset.pageCode, text: document.body.innerText.slice(0, 300), frames: [...document.querySelectorAll("iframe")].map((f) => f.src), c6: window.__c6 && { shown: window.__c6.shown, events: window.__c6.events.map((e) => e.type + ":" + (e.stage ?? "")).slice(-30), tail: window.__c6.tail } })`,
      )
      .catch(String);
    console.error("C6_OPEN_FAILURE", state, harness.log.slice(-30).join("\n"));
    await harness.close();
    throw error;
  }
}

const shown = (page: Page, text = BOOT_TEXT) =>
  page.waitForFunction(`window.__c6?.shown[${JSON.stringify(text)}] !== undefined`, undefined, {
    timeout: Number(process.env.KARST_C6_SHOWN_MS ?? 240_000),
    polling: 50,
  });

/** The visit's boot: navigation start to the frame showing the page, and the supervisor's stages. */
const bootRow = async (page: Page) => {
  await page.waitForFunction(`window.__c6.timings !== undefined`, undefined, { timeout: 120_000 });
  return page.evaluate(`(() => {
    const c6 = window.__c6;
    return {
      frameShownMs: c6.shown[${JSON.stringify(BOOT_TEXT)}] - performance.timeOrigin,
      timings: c6.timings,
      stages: c6.events.filter((event) => event.type === "stage" || event.type === "ready").map((event) => [event.type === "ready" ? "ready" : event.stage, +(event.atMs - performance.timeOrigin).toFixed(1)]),
    };
  })()`);
};

async function closeRun(run: Run): Promise<void> {
  run.cdp.close();
  await run.harness.close();
}

/** Forced GC in every target, then the page's memory by scope, each target's heap and Chrome's. */
async function memory(run: Run, at: string) {
  const targets = (await run.cdp.targets(run.harness.origins.sandbox)).filter(
    (target) => !target.role.startsWith("deaf-"),
  );
  // A target whose forced GC failed is named here, so its sample is not read as after GC.
  const gcFailed: Record<string, string> = {};
  for (const { sessionId, role } of targets)
    await run.cdp
      .send("HeapProfiler.collectGarbage", {}, sessionId, 20_000)
      .catch((error: unknown) => (gcFailed[role] = String(error)));
  const heaps: Record<string, unknown> = {};
  for (const { sessionId, role } of targets)
    heaps[role] = await run.cdp
      .send("Runtime.getHeapUsage", {}, sessionId, 5_000)
      .catch((error: unknown) => String(error));
  const page = await run.page
    .evaluate(`(window.__c6.measureMemory?.() ?? performance.measureUserAgentSpecificMemory()).then((r) => ({
    bytes: r.bytes,
    breakdown: r.breakdown.filter((b) => b.bytes > 0).map((b) => ({ bytes: b.bytes, types: b.types, scope: b.attribution.map((a) => a.scope + " " + (a.url ?? "").slice(-40)) })),
  }))`);
  return { at, load: load(), heaps, gcFailed, page, chrome: chromeMemory() };
}

/** `process.memoryUsage()` in pid 1 and the authoring thread: measured once a push arrived. */
async function guestMemory(run: Run): Promise<Record<string, unknown>> {
  const read: Record<string, unknown> = {};
  for (const { sessionId, role } of await run.cdp.targets(run.harness.origins.sandbox))
    if (role === "pid1" || role === "authoring")
      read[role] = await run.cdp
        .send(
          "Runtime.evaluate",
          { expression: "process.memoryUsage()", returnByValue: true },
          sessionId,
          5_000,
        )
        .then(
          (answer) => answer.result.value,
          (error: unknown) => String(error),
        );
  return read;
}

/** The CRUD `application_write` of edit `r` (the browser probe's): a collection, a record list, the h1's title. */
function crud(r: number, title: string | undefined) {
  return {
    operations: [
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: `crud${r}`,
          titleField: "title",
          fields: [{ name: "title", type: "text", required: true }],
        },
      },
      {
        kind: "instance.create",
        template: { library: "RecordList" },
        fills: {
          collection: { kind: "literal", value: `crud${r}` },
          titleField: { kind: "field-path", path: ["title"] },
          presentation: { kind: "literal", value: "table" },
          emptyText: { kind: "literal", value: `No crud${r} yet` },
        },
        placement: {
          kind: "jsx",
          parent: { kind: "component", path: "src/mail/index.tsx", name: "Mail" },
          placement: { kind: "last" },
        },
      },
      ...(title === undefined
        ? []
        : [
            {
              kind: "jsx.property.set",
              target: title,
              name: "title",
              valueExpression: JSON.stringify(`crud${r}`),
            },
          ]),
    ],
  };
}

/** Takes the frame back to Mail through its examples nav (a Router link), unless it is there. */
async function home(run: Run): Promise<void> {
  const frame = previewFrame(run.page);
  if (new URL(frame.url()).pathname === "/") return;
  await frame.evaluate(
    `[...document.querySelectorAll('a[href="/"]')].find((link) => link.textContent.trim() === "Mail").click()`,
  );
  await frame.waitForFunction(
    `location.pathname === "/" && document.body.innerText.includes(${JSON.stringify(BOOT_TEXT)})`,
    undefined,
    { timeout: 30_000, polling: 50 },
  );
}

/**
 * One CRUD call, until the frame shows its text: streamed (18 ms per 4-byte delta, as the browser
 * probe streamed), or `streamed: false` one whole call, which paints no preview.
 */
async function edit(run: Run, r: number, streamed = true) {
  const read = (await run.page.evaluate(
    `window.__c6.driver.call("application_read", { node: "decl:mail/index#Mail", elements: true })`,
  )) as { elements?: { head?: { tag?: string }; address?: string }[] };
  const title = read.elements?.find((site) => site.head?.tag === "h1")?.address;
  const text = `No crud${r} yet`;
  const spec = {
    tool: "application_write",
    arguments: crud(r, title),
    intervalMs: 18,
    chunkBytes: 4,
  };
  // A preview that paints follows a CRUD assembly to the new collection's route, where its page's
  // heading shows and the Mail list does not; a release keeps the frame there, and the assembly
  // links no navigation entry. So each edit starts on Mail, where an edit that paints no preview
  // shows its list's empty text.
  await home(run);
  const heading = `Crud${r}s`;
  const refusedBefore = run.refused.length;
  const call = (await run.page.evaluate(
    `(window.__c6.wants.push(${JSON.stringify(text)}, ${JSON.stringify(heading)}), ${
      streamed
        ? `window.__c6.driver.stream(${JSON.stringify(spec)})`
        : `(async () => {
            const wall = () => performance.timeOrigin + performance.now();
            const callAt = wall();
            const result = await window.__c6.driver.call(${JSON.stringify(spec.tool)}, ${JSON.stringify(spec.arguments)});
            return { startAt: callAt, callAt, replyAt: wall(), status: result.status };
          })()`
    })`,
  )) as { startAt: number; callAt: number; replyAt: number; status: unknown; failure?: string };
  expect(call.failure, `edit ${r}`).toBeUndefined();
  // The frame's observer misses a preview document it was not installed in, so each frame's text
  // is also polled every 50 ms; the earlier of the two counts.
  const deadline = Date.now() + Number(process.env.KARST_C6_SHOWN_MS ?? 240_000);
  let polledAt: number | undefined;
  let observedAt: number | undefined;
  while (polledAt === undefined && observedAt === undefined) {
    if (Date.now() > deadline) {
      // An edit saved and served that the frame never shows is a recorded outcome, not a harness
      // failure, so the run's other numbers survive; the run line counts these edits.
      // The frame's address and installed release, and the refused answers since the edit began.
      const frame = await previewFrame(run.page)
        .evaluate(
          `({ path: location.pathname, version: document.querySelector("[data-project-application]")?.getAttribute("data-project-version") ?? null })`,
        )
        .catch(String);
      const refused = run.refused.slice(refusedBefore);
      process.stdout.write(
        `C6 edit ${r} not shown: ${JSON.stringify({ status: call.status, frame, refused })}\n`,
      );
      return { r, ...call, visibleAt: null, frame, refused, load: load() };
    }
    observedAt = (await run.page.evaluate(
      `Math.min(...[window.__c6.shown[${JSON.stringify(text)}], window.__c6.shown[${JSON.stringify(heading)}]].filter((at) => at !== undefined))`,
    )) as number;
    if (!Number.isFinite(observedAt)) observedAt = undefined;
    for (const frame of run.page.frames()) {
      const seen = await frame
        .evaluate(
          `((t) => t.includes(${JSON.stringify(text)}) || t.includes(${JSON.stringify(heading)}))(document.body?.innerText ?? "")`,
        )
        .catch(() => false);
      if (seen) polledAt = performance.timeOrigin + performance.now();
    }
    if (polledAt === undefined && observedAt === undefined) await pause(50);
  }
  const visibleAt = Math.min(
    ...[polledAt, observedAt].filter((at): at is number => at !== undefined),
  );
  return {
    r,
    ...call,
    visibleAt,
    visibleVia: observedAt === undefined ? "poll" : "observer",
    // `/crudN` when the frame followed the edit's preview, `/` when it showed on Mail.
    path: new URL(previewFrame(run.page).url()).pathname,
    load: load(),
  };
}

const previewFrame = (page: Page): Frame => {
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
  if (frame === undefined) throw new Error("no preview frame");
  return frame;
};

/** One measured run; the row it writes is the block's raw data. */
async function measure(
  block: string,
  label: string,
  mode: Mode,
  options: {
    probes: boolean;
    clone: boolean;
    profile: boolean;
    memory: boolean;
    warm: number;
    resources?: boolean;
  },
): Promise<void> {
  const names = ["event-loop", ...(options.clone ? ["boundary-channel.clone"] : [])];
  const loads = [load()];
  const run = await openRun(mode, names, options.resources);
  try {
    const row: Record<string, unknown> = { label, mode, image: image.boot.version, options };
    row.boot = await bootRow(run.page);
    await run.page.evaluate(
      `import("/host/agent-driver.js").then(async (m) => { window.__c6.driver = await m.openAgentDriver(window.__c6.supervisor, { timeoutMs: 300_000 }); })`,
    );
    const samples = options.memory ? [await memory(run, "start")] : [];
    row.cold = await edit(run, 1);
    if (options.memory) samples.push(await memory(run, "edit0"));
    const targets = await run.cdp.targets(run.harness.origins.sandbox);
    row.targets = targets.map((target) => target.role);
    if (options.probes) row.probeKinds = await previewFrame(run.page).evaluate(PROBES);
    const profiled = options.profile
      ? targets.filter((target) => target.role === "pid1" || target.role === "page")
      : [];
    const profileStart: Record<string, [number, number]> = {};
    for (const { sessionId, role } of profiled) {
      await run.cdp.send("Profiler.enable", {}, sessionId);
      await run.cdp.send("Profiler.setSamplingInterval", { interval: 250 }, sessionId);
      const before = performance.timeOrigin + performance.now();
      await run.cdp.send("Profiler.start", {}, sessionId);
      profileStart[role] = [before, performance.timeOrigin + performance.now()];
    }
    row.profileStart = profileStart;
    await pause(IDLE_MS);
    const cpuBefore = chromeCpu();
    const edits = [];
    for (let index = 0; index < options.warm; index++) {
      edits.push(await edit(run, index + 2));
      await pause(index + 1 < options.warm ? GAP_MS : IDLE_MS);
    }
    row.edits = edits;
    row.chromeCpuS = chromeCpu() - cpuBefore;
    for (const { sessionId, role } of profiled) {
      const { profile } = await run.cdp.send("Profiler.stop", {}, sessionId, 120_000);
      writeRow(block, `${label}.${role}.cpuprofile`, profile);
    }
    await previewFrame(run.page)
      .evaluate(`window.top.__c6.probing = false`)
      .catch(() => {});
    await pause(1_000);
    Object.assign(
      row,
      await run.page.evaluate(`(() => {
        const { probes, work, lag, edits, events, tail, seen, resources } = window.__c6;
        return { probes, work, pageLag: lag, editLines: edits, resources, events: events.filter((event) => event.type !== "stage"), tail, seen: Object.fromEntries(Object.entries(seen).map(([kind, value]) => [kind, value.method + " " + value.path.slice(0, 120)])) };
      })()`),
    );
    if (options.memory) samples.push(await memory(run, "last"));
    row.memory = samples;
    if (options.resources !== undefined) row.guestMemory = await guestMemory(run);
    loads.push(load());
    row.loads = loads;
    writeRow(block, label, row);
    process.stdout.write(
      `C6 ${label}: visible ${edits.map((row) => (row.visibleAt === null ? "not shown" : Math.round(row.visibleAt - row.startAt))).join(", ")} ms; load ${loads.join(" -> ")}\n`,
    );
  } catch (error) {
    const tail = await run.page.evaluate(`window.__c6?.tail`).catch(String);
    const frames = await Promise.all(
      run.page
        .frames()
        .map((frame) =>
          frame
            .evaluate(`location.href + " :: " + (document.body?.innerText ?? "").slice(0, 1500)`)
            .catch(String),
        ),
    );
    console.error("C6_FRAMES", JSON.stringify(frames));
    console.error(
      "C6_RUN_FAILURE",
      label,
      JSON.stringify({ tail, log: run.harness.log.slice(-40) }),
    );
    throw error;
  } finally {
    await closeRun(run);
  }
}

describe.skipIf(!RECORD)("authoring split measurements", () => {
  beforeAll(async () => {
    image = await ensureImage();
    bundleDir = (await ensureStarterBundle(image, STARTER)).dir;
    webRoot = await mkdtemp(join(tmpdir(), "karst-c6-web-"));
    await writeFile(join(webRoot, "c6-agent-driver.cjs"), await bundleAgentDriver());
    mkdirSync(OUT, { recursive: true });
    process.stdout.write(`C6 raw output ${OUT}; image ${image.boot.version}\n`);
  }, 900_000);

  afterAll(async () => {
    if (webRoot !== undefined) await rm(webRoot, { recursive: true, force: true });
  });

  it.runIf(BLOCKS.has("abba"))(
    "abba: serving waits, visible latency, event-loop delay and memory",
    async () => {
      if (RESOURCES !== undefined) {
        for (const [index, on] of RESOURCES.entries())
          await measure("abba", `rm${TAG}-${index + 1}-${on ? "on" : "off"}`, "worker", {
            probes: true,
            clone: false,
            profile: false,
            memory: false,
            warm: WARM,
            resources: on,
          });
        return;
      }
      for (const [index, mode] of ORDER.entries())
        await measure("abba", `abba${TAG}-${index + 1}-${mode}`, mode, {
          probes: true,
          clone: false,
          profile: false,
          memory: true,
          warm: WARM,
        });
    },
    3_600_000,
  );

  // BUGS #1590: a streamed edit whose preview painted moves the frame to its collection's route
  // and a release keeps it there, so a later edit that paints no preview shows nothing of itself
  // on that route. Each edit must count as shown all the same.
  it.runIf(BLOCKS.has("follow"))(
    "follow: an unstreamed edit after a followed one is shown",
    async () => {
      const run = await openRun("worker", null);
      try {
        await bootRow(run.page);
        await run.page.evaluate(
          `import("/host/agent-driver.js").then(async (m) => { window.__c6.driver = await m.openAgentDriver(window.__c6.supervisor, { timeoutMs: 300_000 }); })`,
        );
        const edits = [await edit(run, 1)];
        await pause(IDLE_MS);
        edits.push(await edit(run, 2));
        expect(
          new URL(previewFrame(run.page).url()).pathname,
          "edit 2's preview painted and the frame followed it (rerun on a quieter machine if not)",
        ).toBe("/crud2");
        for (const r of [3, 4]) {
          await pause(GAP_MS);
          edits.push(await edit(run, r, false));
        }
        writeRow("follow", `follow${TAG}`, edits);
        expect(edits.map((row) => [row.r, row.visibleAt === null ? "not shown" : "shown"])).toEqual(
          edits.map((row) => [row.r, "shown"]),
        );
      } finally {
        await closeRun(run);
      }
    },
    900_000,
  );

  it.runIf(BLOCKS.has("clone"))(
    "clone: the boundary's clone cost per message kind",
    async () => {
      await measure("clone", `clone${TAG}-worker`, "worker", {
        probes: false,
        clone: true,
        profile: false,
        memory: false,
        warm: WARM,
      });
    },
    1_800_000,
  );

  it.runIf(BLOCKS.has("profile"))(
    "profile: pid 1 and the page main thread over two edits",
    async () => {
      for (const mode of ["direct", "worker"] as const)
        await measure("profile", `profile${TAG}-${mode}`, mode, {
          probes: true,
          clone: false,
          profile: true,
          memory: false,
          warm: 2,
        });
    },
    1_800_000,
  );

  it.runIf(BLOCKS.has("boot"))(
    "boot: first and returning visits to the frame shown",
    async () => {
      const rows = [];
      for (let pair = 0; pair < Number(process.env.KARST_C6_PAIRS ?? 5); pair++) {
        const modes: Mode[] = pair % 2 === 0 ? ["direct", "worker"] : ["worker", "direct"];
        for (const mode of modes) {
          const loadBefore = load();
          const run = await openRun(mode, null);
          try {
            const first = await bootRow(run.page);
            await run.page.reload();
            await shown(run.page);
            const returning = await bootRow(run.page);
            rows.push({ pair, mode, first, returning, load: [loadBefore, load()] });
            process.stdout.write(
              `C6 boot ${pair} ${mode}: first ${String((first as { frameShownMs: number }).frameShownMs)} returning ${String((returning as { frameShownMs: number }).frameShownMs)} ms\n`,
            );
          } finally {
            await closeRun(run);
          }
        }
      }
      writeRow("boot", `boot${TAG}`, rows);
    },
    1_800_000,
  );
});
