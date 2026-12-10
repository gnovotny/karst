/**
 * Active and rollback browser rows.
 * Pages boot exactly as the dormant harness's timed pages (`harness.ts` `bootScript`), then drive the production
 * attachment path in Chrome:
 *
 * - The program runtime module is the frozen project-shell asset (`browser-shell` `build.mjs`
 *   `buildProgramRuntimeBundle`), loaded by URL as the page's activation controller loads it.
 * - Attach: `prepareProgramAttachment(successor, { image: library.installedClientImagePort, entry,
 *   supportTables })`, then `commit()`: the controller's open path without its gateway.
 * - Source updates and failures: the served library's `bootClientRevision.preparePatch` (real patch
 *   loader, signal continuity and native rollback capture), committed with a reveal participant that
 *   settles the attachment against the installed image's entry, as the controller's
 *   `revealParticipant` does.
 *
 * Rollback pages run in a browser launched with `--js-flags=--expose-gc --enable-precise-memory-info`
 * (`rollbackBrowser`): each heap point, including those inside a reveal's participant, is a
 * synchronous `gc(); gc()` followed by `performance.memory.usedJSHeapSize`, so the value is the live
 * set at that point of the transaction (values the running stack holds stay live: an upper bound).
 * CDP cannot collect garbage while the page is paused, so a debugger pause cannot read these points.
 */
import { appendFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type BrowserContext } from "playwright";
import { ROWS, hydrationOf } from "./fixture";
import type { ActiveWorkload } from "./active-fixture";
import { bootScript, heap, html, open, type Mode, type ServerDocument } from "./harness";

const RUNTIME_URL = "/program-runtime.js";

/** Progress lines for long runs (Vitest holds console output until the test ends). */
export function progress(line: string): void {
  const dir = process.env.KARST_ATTACHMENT_COST_OUTPUT;
  if (dir === undefined) return;
  try {
    appendFileSync(join(dir, "progress.log"), `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* best effort */
  }
}

/** The production program runtime asset's bytes. */
export async function programRuntimeBytes(): Promise<Uint8Array> {
  const build = (await import(
    pathToFileURL(join(import.meta.dirname, "../../../browser-shell/build.mjs")).href
  )) as {
    buildProgramRuntimeBundle(): Promise<{ bytes: Uint8Array }>;
  };
  return (await build.buildProgramRuntimeBundle()).bytes;
}

const ACTIVE_SCRIPT = `
const decode = (base64) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
const work = { entries: new Map(), successors: new Map(), tables: new Map(), patches: new Map(), updateFrom: new Map(), failFrom: new Map() };
const attachEvents = [];
let attachment;
let runtime;
let prepared;
const imageNow = () => library.installedClientImagePort.current()?.releaseImageId;
const turns = async () => { for (let turn = 0; turn < 32; turn++) await null; };
const measureHeap = () => { gc(); gc(); return performance.memory.usedJSHeapSize; };
globalThis.__heap = measureHeap;
globalThis.__pauseReadings = [];
globalThis.__pausing = false;
const pause = (label) => { if (globalThis.__pausing) globalThis.__pauseReadings.push([label, measureHeap(), performance.now()]); };
globalThis.__activeInit = (input) => {
  for (const [imageId, entry] of input.entries) work.entries.set(imageId, entry);
  for (const [imageId, bytes] of input.successors) work.successors.set(imageId, decode(bytes));
  for (const [imageId, rows] of input.tables) work.tables.set(imageId, new Map(rows));
  for (const [name, manifest] of input.patches) work.patches.set(name, manifest);
  for (const [imageId, name] of input.updateFrom) work.updateFrom.set(imageId, name);
  for (const [imageId, name] of input.failFrom) work.failFrom.set(imageId, name);
};
globalThis.__loadRuntime = async () => {
  const started = performance.now();
  runtime = await import(${JSON.stringify(RUNTIME_URL)});
  return performance.now() - started;
};
globalThis.__attach = async () => {
  const image = imageNow();
  const started = performance.now();
  const result = await runtime.prepareProgramAttachment(work.successors.get(image), {
    image: library.installedClientImagePort, entry: work.entries.get(image),
    supportTables: (releaseImageId) => work.tables.get(releaseImageId),
    onEvent: (event) => attachEvents.push({ kind: event.kind, code: event.diagnostic?.code, params: event.diagnostic?.params }),
  });
  if (!result.ok) throw new Error("attach refused " + JSON.stringify(result.diagnostics));
  const preparedAt = performance.now();
  attachment = result.prepared.commit();
  library.flush();
  await turns();
  library.flush();
  const settled = performance.now();
  return { prepareMs: preparedAt - started, activateMs: settled - preparedAt, attachMs: settled - started,
    environments: attachment.environments() };
};
globalThis.__detach = () => { attachment.detach(); attachment = undefined; library.flush(); };
globalThis.__environments = () => attachment?.environments() ?? 0;
globalThis.__attachEvents = () => attachEvents;
/** Synchronous dispatch of the Edit click plus the reactive flush it schedules, per event. */
globalThis.__clicks = (count, stride) => {
  const timings = [];
  for (let index = 0; index < count; index++) {
    const cell = document.querySelector('tr[data-row="' + ((index * stride) % ${ROWS}) + '"] td.edit');
    const started = performance.now();
    cell.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    library.flush();
    timings.push(performance.now() - started);
  }
  return timings;
};
globalThis.__preparePatch = async (name) => {
  const started = performance.now();
  prepared = { handle: await library.bootClientRevision.preparePatch(work.patches.get(name), ports), name };
  return performance.now() - started;
};
globalThis.__commitPatch = async () => {
  const { handle, name } = prepared;
  prepared = undefined;
  const manifest = work.patches.get(name);
  const participant = attachment === undefined ? undefined : {
    commit() { pause("commit"); },
    settle() { pause("settle-before"); attachment.settle(work.entries.get(manifest.imageId)); pause("settle-after"); },
    abort() { pause("abort-before"); attachment.settle(work.entries.get(manifest.predecessorImageId)); pause("abort-after"); },
  };
  const started = performance.now();
  let result;
  let thrown;
  try { result = handle.commit(participant); } catch (error) { thrown = String(error?.message ?? error); }
  library.flush();
  await turns();
  library.flush();
  return { commitMs: performance.now() - started, startedAt: started, result: result?.kind ?? null, thrown: thrown ?? null, image: imageNow() };
};
globalThis.__updateName = () => work.updateFrom.get(imageNow());
globalThis.__failName = () => work.failFrom.get(imageNow());
globalThis.__cycle = async () => {
  const attach = await globalThis.__attach();
  await globalThis.__preparePatch(globalThis.__updateName());
  const update = await globalThis.__commitPatch();
  await globalThis.__preparePatch(globalThis.__failName());
  const fail = await globalThis.__commitPatch();
  const environments = attachment.environments();
  const detachStarted = performance.now();
  globalThis.__detach();
  return { attach, update, fail, environments, detachMs: performance.now() - detachStarted };
};
`;

export interface ActiveServer {
  readonly origin: string;
  close(): Promise<void>;
}

/** One loopback server: `/?mode=&kind=active` pages, every variant's modules, deltas and the runtime. */
export async function serveActive(
  work: ActiveWorkload,
  runtime: Uint8Array,
  document: ServerDocument,
): Promise<ActiveServer> {
  const modules = new Map<string, Uint8Array>();
  for (const arm of [work.v1, work.v2, work.broken])
    for (const [url, bytes] of arm.modules) modules.set(url, bytes);
  for (const patch of work.patches.values())
    for (const [url, bytes] of patch.modules) modules.set(url, bytes);
  modules.set(RUNTIME_URL, runtime);
  const boot = bootScript(work.v1.manifest.library[0]!.url, false) + ACTIVE_SCRIPT;
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/boot-active.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(boot);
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
    const mode = url.searchParams.get("mode");
    if (url.pathname !== "/" || (mode !== "csr" && mode !== "hydrate")) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(
      html(mode === "hydrate" ? document : null).replace("src=/boot.js", "src=/boot-active.js"),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function pageInput(work: ActiveWorkload) {
  const name = (from: string, suffix: string) =>
    [...work.patches.values()].find(
      (patch) => patch.manifest.predecessorImageId === from && patch.name.endsWith(suffix),
    )!.name;
  const images = [work.v1, work.v2].map((arm) => arm.manifest.imageId as string);
  return {
    entries: [...work.entries],
    successors: [...work.successors].map(([imageId, bytes]) => [
      imageId,
      Buffer.from(bytes).toString("base64"),
    ]),
    tables: [work.v1, work.v2].map((arm) => [
      arm.manifest.imageId,
      [...arm.emitted.attachmentSupport!],
    ]),
    patches: [...work.patches.values()].map((patch) => [patch.name, patch.manifest]),
    updateFrom: images.map((imageId) => [
      imageId,
      name(imageId, imageId === images[0] ? "v1-v2" : "v2-v1"),
    ]),
    failFrom: images.map((imageId) => [imageId, name(imageId, "-x")]),
  };
}

type Page = Awaited<ReturnType<typeof open>>["page"];
const call = <T>(page: Page, name: string, ...args: unknown[]): Promise<T> =>
  page.evaluate(
    ([fn, rest]) =>
      (globalThis as unknown as Record<string, (...values: unknown[]) => unknown>)[fn as string]!(
        ...(rest as unknown[]),
      ),
    [name, args] as const,
  ) as Promise<T>;

interface MountTiming {
  revealMs: number;
  mountMs: number;
  renderMs: number;
  outcome: string | null;
}

/** Open a page of `mode`, boot V1 (hooks on) exactly as a dormant-harness timed page, and initialize the workload. */
async function bootPage(context: BrowserContext, origin: string, work: ActiveWorkload, mode: Mode) {
  const { page, errors } = await open(context, `${origin}/?mode=${mode}&kind=active`);
  const cdp = await context.newCDPSession(page);
  await page.evaluate(
    (input) =>
      (globalThis as unknown as { __activeInit(value: unknown): void }).__activeInit(input),
    pageInput(work),
  );
  await page.evaluate(
    ([manifest, hydration]) =>
      (
        globalThis as unknown as {
          __prepare(m: unknown, h: unknown): Promise<void>;
        }
      ).__prepare(manifest, hydration),
    [work.v1.manifest, mode === "hydrate" ? hydrationOf(work.v1.plan) : null] as const,
  );
  const mount = await call<MountTiming>(page, "__mount");
  if (mount.outcome !== null && mount.outcome !== "ok")
    throw new Error(`hydration outcome ${mount.outcome}`);
  return { page, cdp, errors, mount };
}

const rowText = (page: Page, row: number) =>
  page.evaluate((id) => {
    const tr = document.querySelector(`tr[data-row="${id}"]`)!;
    return {
      editing: tr.children[3]?.textContent ?? null,
      attached: tr.querySelector("td.attached")?.textContent ?? null,
    };
  }, row);
const count = (page: Page, selector: string) =>
  page.evaluate((value) => document.querySelectorAll(value).length, selector);

/**
 * The page's reported diagnostics by code. Two are expected: KST_SIGNAL_STATE_REINITIALIZED (native continuity reset
 * report: each row's `meta` store has no transferable fingerprint, so a body swap resets it,
 * `unmatched-target`, while its three signals transfer) and, once per failing reveal, KST_ACTIVATION_TRANSACTION_FAILED (the
 * patch transaction's apply failed: `BROKEN` throws in the last row). Anything else, or any
 * attachment event, invalidates the sample.
 */
async function checkedDiagnostics(page: Page): Promise<Record<string, number>> {
  const diagnostics = await page.evaluate(
    () =>
      (
        globalThis as unknown as {
          __ev: {
            diagnostics: {
              code: string;
              params?: { resets?: string[]; component?: string; phase?: string };
            }[];
          };
        }
      ).__ev.diagnostics,
  );
  const events = await call<unknown[]>(page, "__attachEvents");
  const unexpected = diagnostics.filter((row) =>
    row.code === "KST_ACTIVATION_TRANSACTION_FAILED"
      ? row.params?.component !== "patch-transaction" || row.params.phase !== "apply"
      : row.code !== "KST_SIGNAL_STATE_REINITIALIZED" ||
        !(row.params?.resets ?? []).every(
          (reset) => reset === "app/main.tsx#Row/s4|unmatched-target",
        ),
  );
  if (unexpected.length > 0 || events.length > 0) {
    throw new Error(`page diagnostics ${JSON.stringify({ unexpected, events }).slice(0, 4_000)}`);
  }
  const codes: Record<string, number> = {};
  for (const row of diagnostics) codes[row.code] = (codes[row.code] ?? 0) + 1;
  return codes;
}

export interface ActiveSample {
  readonly arm: "on" | "active";
  readonly mode: Mode;
  readonly block: number;
  readonly position: number;
  readonly mount: MountTiming;
  readonly runtimeLoadMs: number | null;
  readonly attach: {
    prepareMs: number;
    activateMs: number;
    attachMs: number;
    environments: number;
  } | null;
  readonly heap: { readonly mounted: number; readonly attached: number };
  readonly eventMs: readonly number[];
  readonly update: { readonly prepareMs: number; readonly commitMs: number };
  readonly diagnostics: Readonly<Record<string, number>>;
  readonly errors: readonly string[];
}

/**
 * One active-row page: `on` is the dormant hooked image with nothing attached; `active` attaches the
 * program after mount. Both then time `events` Edit clicks (one row each, stride 37) and one source
 * update (V1 → V2) with each arm's own participant.
 */
export async function activeSample(
  context: BrowserContext,
  origin: string,
  work: ActiveWorkload,
  arm: "on" | "active",
  mode: Mode,
  block: number,
  position: number,
  events: number,
): Promise<ActiveSample> {
  const { page, cdp, errors, mount } = await bootPage(context, origin, work, mode);
  const mounted = (await heap(cdp)).usedSize;
  let runtimeLoadMs: number | null = null;
  let attach: ActiveSample["attach"] = null;
  if (arm === "active") {
    runtimeLoadMs = await call<number>(page, "__loadRuntime");
    attach = await call<NonNullable<ActiveSample["attach"]>>(page, "__attach");
    if (attach.environments !== ROWS || (await count(page, "td.attached")) !== ROWS) {
      throw new Error(
        `attach placed ${attach.environments} environments, ${await count(page, "td.attached")} cells`,
      );
    }
  }
  const attached = (await heap(cdp)).usedSize;
  const eventMs = await call<number[]>(page, "__clicks", events, 37);
  // Row 0 was clicked first (and again every 1,000/gcd(37,1,000) events): odd clicks leave it editing.
  const clicked = Math.ceil(events / ROWS);
  const row0 = await rowText(page, 0);
  const expectedEditing = clicked % 2 === 1 ? "editing" : "idle";
  if (
    row0.editing !== expectedEditing ||
    (arm === "active" && row0.attached !== `clicks ${clicked} of 0`)
  ) {
    throw new Error(`invalid event result ${JSON.stringify({ arm, row0 })}`);
  }
  const prepareMs = await call<number>(page, "__preparePatch", "v1-v2");
  const committed = await call<{
    commitMs: number;
    result: string | null;
    thrown: string | null;
    image: string;
  }>(page, "__commitPatch");
  if (
    committed.thrown !== null ||
    committed.result !== "installed" ||
    committed.image !== work.v2.manifest.imageId ||
    (await count(page, "td.v2")) !== ROWS
  ) {
    throw new Error(`update did not install ${JSON.stringify(committed)}`);
  }
  const after = await rowText(page, 0);
  if (
    after.editing !== expectedEditing ||
    (arm === "active" &&
      (after.attached !== row0.attached || (await call<number>(page, "__environments")) !== ROWS))
  ) {
    throw new Error(`update lost row state ${JSON.stringify({ arm, row0, after })}`);
  }
  const diagnostics = await checkedDiagnostics(page);
  await page.close();
  return {
    arm,
    mode,
    block,
    position,
    mount,
    runtimeLoadMs,
    attach,
    heap: { mounted, attached },
    eventMs,
    update: { prepareMs, commitMs: committed.commitMs },
    diagnostics,
    errors,
  };
}

interface RollbackReveal {
  readonly prepared: number;
  /** GC'd heap at each participant callback, and when each was read. */
  readonly points: Readonly<Record<string, number>>;
  readonly pointsAtMs: Readonly<Record<string, number>>;
  readonly settled: number;
  /** Commit interval, including the in-transaction heap readings. */
  readonly commitMs: number;
}

export interface RollbackSample {
  readonly block: number;
  /** GC'd heap with the program attached and ten rows clicked, settled. */
  readonly settledActive: number;
  readonly update: RollbackReveal;
  readonly fail: RollbackReveal;
  /** Extra peak over the settled heap before each reveal. */
  readonly peakUpdate: number;
  readonly peakFail: number;
  /** GC'd heap after the warmup cycles and every `probeEvery` cycles after them. */
  readonly cycleHeap: readonly { readonly cycle: number; readonly used: number }[];
  readonly growth: number;
  readonly cycleMs: number;
  /** Wall time of the page up to the cycles (boot, attach, both reference reveals), and of all cycles. */
  readonly referenceMs: number;
  readonly cyclesTotalMs: number;
  readonly diagnostics: Readonly<Record<string, number>>;
  readonly errors: readonly string[];
}

/** A browser whose pages can collect garbage synchronously and read the exact used heap. */
export function rollbackBrowser() {
  return chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--no-sandbox", "--js-flags=--expose-gc", "--enable-precise-memory-info"],
  });
}

/**
 * One rollback page (CSR): attach, click ten rows, then the reference update (V1 → V2) and a failing
 * reveal (V2 → BROKEN, restored), reading the GC'd heap at each point of both transactions; then
 * detach and run `cycles` attach/update/fail/detach cycles after `warmup` cycles, reading GC'd heap.
 */
export async function rollbackSample(
  context: BrowserContext,
  origin: string,
  work: ActiveWorkload,
  block: number,
  cycles: number,
  warmup: number,
  probeEvery: number,
): Promise<RollbackSample> {
  const pageStarted = Date.now();
  const { page, errors } = await bootPage(context, origin, work, "csr");
  await call(page, "__loadRuntime");
  await call(page, "__attach");
  await call(page, "__clicks", 10, 1);
  const used = () => call<number>(page, "__heap");
  const settledActive = await used();
  const reveal = async (name: string, image: string, expectFailure: boolean) => {
    await call(page, "__preparePatch", name);
    const prepared = await used();
    await page.evaluate(() => {
      const scope = globalThis as unknown as { __pausing: boolean; __pauseReadings: unknown[] };
      scope.__pauseReadings = [];
      scope.__pausing = true;
    });
    const committed = await call<{
      commitMs: number;
      result: string | null;
      thrown: string | null;
      image: string;
    }>(page, "__commitPatch");
    const readings = await page.evaluate(() => {
      const scope = globalThis as unknown as {
        __pausing: boolean;
        __pauseReadings: [string, number, number][];
      };
      scope.__pausing = false;
      return scope.__pauseReadings;
    });
    if (
      committed.image !== image ||
      committed.thrown !== null ||
      committed.result !== (expectFailure ? "failed" : "installed")
    ) {
      throw new Error(`${name}: unexpected outcome ${JSON.stringify(committed)}`);
    }
    if ((await call<number>(page, "__environments")) !== ROWS)
      throw new Error(`${name}: environments lost`);
    const settled = await used();
    return {
      prepared,
      points: Object.fromEntries(readings.map(([label, value]) => [label, value])),
      settled,
      pointsAtMs: Object.fromEntries(readings.map(([label, , at]) => [label, at])),
      commitMs: committed.commitMs,
    };
  };
  const update = await reveal("v1-v2", work.v2.manifest.imageId, false);
  progress(`rollback ${block} update ${Math.round(update.commitMs)} ms`);
  const profiling =
    process.env.ATTACHMENT_COST_PROFILE_FAIL === "1"
      ? await context.newCDPSession(page)
      : undefined;
  if (profiling !== undefined) {
    await profiling.send("Profiler.enable");
    await profiling.send("Profiler.start");
  }
  const fail = await reveal("v2-x", work.v2.manifest.imageId, true);
  if (profiling !== undefined) {
    const { profile } = (await profiling.send("Profiler.stop")) as {
      profile: {
        nodes: {
          id: number;
          callFrame: {
            functionName: string;
            url: string;
            lineNumber: number;
            columnNumber: number;
          };
        }[];
        samples: number[];
        timeDeltas: number[];
      };
    };
    const self = new Map<number, number>();
    profile.samples.forEach((id, index) =>
      self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[index] ?? 0)),
    );
    const rows = new Map<string, number>();
    for (const node of profile.nodes) {
      const key = `${node.callFrame.functionName}@${node.callFrame.url.split("/").pop()}:${node.callFrame.lineNumber}:${node.callFrame.columnNumber}`;
      rows.set(key, (rows.get(key) ?? 0) + (self.get(node.id) ?? 0));
    }
    progress(
      "fail profile " +
        JSON.stringify(
          [...rows]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 25)
            .map(([key, us]) => [key, Math.round(us / 1000)]),
        ),
    );
  }
  progress(`rollback ${block} fail ${Math.round(fail.commitMs)} ms`);
  // The failing reveal restored V2 with each clicked row's attachment and native state.
  const row = await rowText(page, 3);
  if (row.editing !== "editing" || row.attached !== "clicks 1 of 0")
    throw new Error(`rollback lost row state ${JSON.stringify(row)}`);
  const peak = (sample: { prepared: number; points: Record<string, number> }) =>
    Math.max(sample.prepared, ...Object.values(sample.points));
  await call(page, "__detach");
  const cycleHeap: { cycle: number; used: number }[] = [];
  const started = Date.now();
  if (cycles > 0 && warmup === 0) cycleHeap.push({ cycle: 0, used: await used() });
  for (let cycle = 1; cycle <= warmup + cycles; cycle++) {
    const result = await call<{
      attach: { attachMs: number };
      update: { commitMs: number; result: string | null; thrown: string | null };
      fail: { commitMs: number; result: string | null; thrown: string | null };
      environments: number;
      detachMs: number;
    }>(page, "__cycle");
    if (
      result.update.result !== "installed" ||
      result.fail.result !== "failed" ||
      result.update.thrown !== null ||
      result.fail.thrown !== null ||
      result.environments !== ROWS
    ) {
      throw new Error(`cycle ${cycle}: ${JSON.stringify(result)}`);
    }
    progress(
      `rollback ${block} cycle ${cycle}: attach ${Math.round(result.attach.attachMs)} ms, update ${Math.round(result.update.commitMs)} ms, ` +
        `fail ${Math.round(result.fail.commitMs)} ms, detach ${Math.round(result.detachMs)} ms`,
    );
    if (cycles === 0) continue;
    if (
      cycle === warmup ||
      (cycle > warmup && (cycle - warmup) % probeEvery === 0) ||
      cycle === warmup + cycles
    ) {
      cycleHeap.push({ cycle: cycle - warmup, used: await used() });
    }
  }
  const cyclesTotalMs = Date.now() - started;
  const cycleMs = cyclesTotalMs / Math.max(1, warmup + cycles);
  const diagnostics = await checkedDiagnostics(page);
  await page.close();
  return {
    block,
    settledActive,
    update,
    fail,
    peakUpdate: peak(update) - settledActive,
    peakFail: peak(fail) - update.settled,
    cycleHeap,
    growth: cycleHeap.length < 2 ? 0 : cycleHeap.at(-1)!.used - cycleHeap[0]!.used,
    cycleMs,
    referenceMs: started - pageStarted,
    cyclesTotalMs,
    diagnostics,
    errors,
  };
}
