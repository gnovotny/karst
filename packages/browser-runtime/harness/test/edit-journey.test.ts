// The history-sourced starter in Chrome on the browser image, on one harness and two service process runs, under
// the karstbox default checker (Strada). The first run, with the agent driver attached:
// - the first visit opens at sequence 0: the image compiled the starter under the service process's own derivation
//   context, so no startup upgrade runs;
// - an invalid edit is refused and stays in the draft, its valid successor is accepted, and
//   a Strada server failure holds the check (KST_TYPE_CHECKER_FAILED) until accepting the retained draft succeeds;
// - collection sources authored through `source_edit`, then a row written through the host child,
//   the service-process-owned relay and the project's database Worker into its OPFS store;
// - a second row from a plain server function, which reaches the open page only by live refresh.
// A page reload ends the first run. A failed install of accepted history's pool keeps the pool.
// The second run, driverless after the reload, reopens the accepted head and the rows under a
// configuration naming the route directory, and serves the first run's route file at the preview
// URL: the request URL names the preview origin and a handler redirect reaches the client
// unconsumed.
//
// The second case runs relaxed-interpreted (`"use interpreter"`) server code on the service process's browser-explicit
// executor through the karstbox project URL: a server function that creates and then finds a row
// across `await`, and an HTTP handler whose streamed body's `pull` awaits after the handler returned.
// Two saves that each add a collection then swap the running guest Worker's schema in place, on
// SQLite and on PGlite. It needs its own harness: a fresh profile without the first case's accepted history, and a starter
// configuration naming the route directory that the supervisor writes before the service process starts. It does not
// depend on the first case.

import { expect, it } from "vitest";
import type { Frame, Page, Worker } from "playwright";

import {
  injectWorkerFault,
  STRADA_PROCESS_SELECTOR,
  stradaCandidateFailureExpression,
} from "../src/worker-fault.js";
import { ensureImage } from "../../src/image.js";
import { harnessStarterConfiguration, openHarness } from "../src/harness.js";
import { bundleAgentDriver } from "../scripts/agent-driver-bundle.mjs";
import { collectionSources, HOME_PAGE_PATH } from "./collection-journey-fixture.js";
import { expected113 } from "./expected-headers.js";
import { packedImageFiles } from "./image-pack-fixture.js";
import {
  observeWork,
  runtimeProcessWorker,
  runtimeWorkers,
  workCounts,
  workMarks,
} from "./journey-runtimes.js";
import { inspectionOutput, type RuntimeInspection } from "./runtime-inspection.js";
import { EMPTY_STARTER_PAGE, shownIn } from "./starter-page.js";

/** A home page; a `write` without files replaces the harness starter's home page with it. */
function source(label: string, invalid = false, heading = "Hello, world!"): string {
  return [
    "export default function Home() {",
    `  const sample: number = ${invalid ? '"x"' : "123"};`,
    `  return <main data-sample={sample} data-revision="${label}">${heading}</main>;`,
    "}",
    "",
  ].join("\n");
}
// The journey's collection application with one more way to write: a plain call of the server
// function, which is no Router action and so revalidates nothing.
const LIVE_REFRESH_SOURCES = collectionSources.map((file) => {
  if (file.path !== HOME_PAGE_PATH) return file;
  const anchor = `<p id="status">`;
  if (!file.source.includes(anchor)) throw new Error(`no ${anchor} in the home page`);
  return {
    ...file,
    source: file.source.replace(
      anchor,
      `<button id="add-aside" onClick={async () => {
      setStatus("submitting");
      try { await addTodo(title()); setStatus("written"); }
      catch (error) { setStatus(error instanceof Error ? error.message : "failed"); }
    }}>Add aside</button>
    ${anchor}`,
    ),
  };
});
const INITIAL = source("initial");
const ACCEPTED = source("final", false, "Hello, browser!");
const DURING_FAILURE = source("checker-failure", false, "Hello, browser!");
const INVALID = source("p00", true);
const VALID = source("p00");
// An HTTP route file under the starter's route directory, written before the reload; the reopened
// run serves its paths from accepted history.
const ROUTE_PATH = "src/routes/api/echo/[id].ts";
const ROUTE = [
  // The handlers run on the ESM executor.
  '"use esm";',
  "type Event = { request: Request; params: Record<string, string> };",
  "export function GET(event: Event) {",
  "  return { id: event.params.id, url: event.request.url };",
  "}",
  "export async function POST(event: Event) {",
  "  const body = (await event.request.json()) as { next: string };",
  "  return new Response(null, { status: 303, headers: { location: body.next } });",
  "}",
  "",
].join("\n");

type Marker = Readonly<{
  kind: "checker-candidate-verdict";
  sourceManifestId: string;
  authorityId: string;
  outcome: "checked" | "held";
  verdictOk: boolean | null;
  diagnosticCount: number | null;
  diagnosticResponses: number;
  durationMs: number | null;
  publisherProcessId: number;
  receivedAtMs: number;
}>;
type WriteResult = Readonly<{ marker: Marker; outcome: string; codes: string[] }>;
type BatchResult = Readonly<{ outcome: string; result: { acceptedSeq: number | null } }>;
type Inspection = Readonly<{ ok: boolean; stdout: string }>;
/** A discovery step in `frame`; the harness's own `run` holds the pre-reload frame. */
async function runOn<T>(frame: Frame, module: string, input: unknown): Promise<T> {
  return await frame.evaluate(
    ([name, args]) =>
      (
        window as unknown as { discovery: { run(name: string, input: unknown): Promise<T> } }
      ).discovery.run(name, args),
    [module, input] as const,
  );
}

/** The sandbox frame, sized so the project's Helm panel leaves room for the application. */
async function currentSandbox(page: Page): Promise<Frame> {
  const handle = await page.waitForSelector("iframe#sandbox");
  await handle.evaluate((element) => {
    element.style.width = "1000px";
    element.style.height = "680px";
  });
  const frame = await handle.contentFrame();
  if (!frame) throw new Error("sandbox iframe is unavailable");
  await frame.waitForSelector("html[data-discovery-ready=true]", { state: "attached" });
  return frame;
}

const SAH_FAULT_MESSAGE = "injected createSyncAccessHandle fault";
/**
 * Rejects one pool-file `createSyncAccessHandle` in a Worker, as OPFS does for a handle another context
 * holds. The library's own `.opfs-sahpool-sync-check-*` probe, which runs first, passes: failing it would
 * end the install before the pool exists.
 */
const REJECT_ONE_SAH_ACQUISITION = `(() => {
  const proto = FileSystemFileHandle.prototype;
  const original = proto.createSyncAccessHandle;
  proto.createSyncAccessHandle = function (...args) {
    if (this.name.startsWith(".opfs-sahpool-sync-check-")) return original.apply(this, args);
    proto.createSyncAccessHandle = original;
    return Promise.reject(new DOMException(${JSON.stringify(SAH_FAULT_MESSAGE)}, "NoModificationAllowedError"));
  };
})()`;

/** The pool files of accepted history in the sandbox origin's OPFS, as paths below the OPFS root. */
async function historyPoolFiles(frame: Frame): Promise<string[]> {
  return await frame.evaluate(async () => {
    type Directory = {
      entries(): AsyncIterable<[string, { kind: "file" | "directory" } & Directory]>;
    };
    const found: string[] = [];
    const walk = async (directory: Directory, path: string): Promise<void> => {
      for await (const [name, handle] of directory.entries()) {
        if (handle.kind === "directory") await walk(handle, `${path}/${name}`);
        else found.push(`${path}/${name}`);
      }
    };
    const root = (await navigator.storage.getDirectory()) as unknown as Directory;
    for await (const [name, handle] of root.entries()) {
      if (name.startsWith(".host-accepted-history-") && handle.kind === "directory")
        await walk(handle, name);
    }
    return found.sort();
  });
}

function acceptedSeq(inspection: Inspection): number {
  expect(inspection.ok, JSON.stringify(inspection)).toBe(true);
  const match = /^session: accepted .*\bseq=(\d+)\b/mu.exec(inspection.stdout);
  if (!match) throw new Error(`project inspection has no accepted head: ${inspection.stdout}`);
  return Number(match[1]);
}

function checkedMarker(marker: Marker, verdictOk: boolean, authorityId?: string): void {
  expect(marker.kind).toBe("checker-candidate-verdict");
  expect(marker.sourceManifestId).toMatch(/^sm1_b3:[0-9a-f]{32}$/u);
  expect(marker.authorityId).toMatch(/^b3:[0-9a-f]{32}$/u);
  expect(marker.publisherProcessId).toBeGreaterThan(0);
  if (authorityId !== undefined) expect(marker.authorityId).toBe(authorityId);
  expect(marker.outcome).toBe("checked");
  expect(marker.verdictOk).toBe(verdictOk);
  expect(marker.diagnosticResponses).toBeGreaterThan(0);
  if (verdictOk) expect(marker.diagnosticCount).toBe(0);
  else expect(marker.diagnosticCount).toBeGreaterThan(0);
  expect(marker.durationMs).toBeGreaterThan(0);
}

function launchedWorkers(page: Page, baseline: ReadonlySet<Worker>): Worker[] {
  return page.workers().filter((worker) => !baseline.has(worker));
}

async function waitForWorkersGone(page: Page, workers: readonly Worker[]): Promise<void> {
  const alive = () => workers.filter((worker) => page.workers().includes(worker));
  try {
    await expect.poll(() => alive().length, { timeout: 10_000 }).toBe(0);
  } catch (error) {
    throw new Error(
      `SDK teardown retained old Worker targets: ${alive()
        .map((worker) => worker.url())
        .join(", ")}`,
      { cause: error },
    );
  }
}

it("adopts the opening, refuses and recovers edits, commits a collection row, and reopens both after a reload", async () => {
  const image = await ensureImage();
  expect(
    image.boot.payloadSource,
    "the journey requires the complete browser payload",
  ).toBeDefined();
  const imageVersion = image.boot.version;
  // History-sourced starter: no source folder and no opening in the image. The harness serves the
  // default starter bundle, whose opening and history the supervisor writes before the service process starts.
  const packed = await packedImageFiles(image.dir, image.boot);
  expect(
    [...packed.keys()].filter(
      (path) =>
        path.startsWith("starter/src/") ||
        path.startsWith("starter/public/") ||
        path === "starter/.karst/opening.json",
    ),
  ).toEqual([]);
  const driver = await bundleAgentDriver();
  const token = `gate-c3-${globalThis.crypto.randomUUID()}`;
  // Sorts after `token`: the list is ordered by title.
  const liveToken = `live-refresh-${globalThis.crypto.randomUUID()}`;
  // The checker-failure step reaches the Strada server's process Worker over this debugging port.
  const debuggingPort = 9339;
  const harness = await openHarness({
    expected: expected113,
    image: true,
    args: [`--remote-debugging-port=${debuggingPort}`],
  });
  const page = harness.page;
  // Host routes: `/_server` responses on the preview origin. The gateway forwards these to the host
  // child only for a known client id with the exact release headers; only the host's own server
  // function envelope carries `x-server-function-format`, and an invocation its id.
  const hostRoutes: Array<{
    method: string;
    origin: string;
    status: number;
    client: string | null;
    release: boolean;
    format: string | null;
    invocation: boolean;
  }> = [];
  page.on("response", async (response) => {
    const url = new URL(response.url());
    if (url.pathname !== "/_server" && !url.pathname.startsWith("/_server/")) return;
    const sent = await response
      .request()
      .allHeaders()
      .catch(() => ({}) as Record<string, string>);
    const received = await response.allHeaders().catch(() => ({}) as Record<string, string>);
    hostRoutes.push({
      method: response.request().method(),
      origin: url.origin,
      status: response.status(),
      client: sent["x-karst-project-client"] ?? null,
      release: ["id", "version", "publication", "revision", "stylesheet"].every(
        (name) => (sent[`x-karst-project-${name}`] ?? "").length > 0,
      ),
      format: received["x-server-function-format"] ?? null,
      invocation: (received["x-karst-invocation-id"] ?? "").length > 0,
    });
  });
  let frame = await currentSandbox(page);
  const baselineWorkers = new Set(page.workers());
  let started = false;
  const samples: { step: string; marker: Marker }[] = [];
  const stages: string[] = [];
  const stage = (name: string) => {
    stages.push(name);
  };
  const preview = () => page.frameLocator("#sandbox").frameLocator("#karst-c4-preview");
  const edit = <T>(input: unknown) => runOn<T>(frame, "phase-c-c4-edit.js", input);
  const stop = async (): Promise<void> => {
    if (!started) return;
    expect(await edit({ action: "stop" })).toEqual({ stopped: true });
    started = false;
  };
  // The first start opens the starter and attaches the agent driver; the reopen attaches nothing.
  const start = async (heading: string | null, withDriver: boolean): Promise<void> => {
    const boot = await edit<{ processId: number; previewUrl: string; imageVersion: string }>({
      action: "start",
      imageVersion,
      previewOrigin: harness.origins.preview,
      ...(withDriver ? { driver } : {}),
    });
    started = true;
    expect(boot.processId).toBeGreaterThan(0);
    expect(boot.imageVersion).toBe(imageVersion);
    expect(new URL(boot.previewUrl).origin).toBe(harness.origins.preview);
    await shownIn(preview(), heading).waitFor({ state: "visible", timeout: 180_000 });
  };
  const inspect = async (): Promise<Inspection> =>
    inspectionOutput(await edit<RuntimeInspection>({ action: "inspect" }));
  const waitForSeq = async (minimum: number): Promise<number> => {
    let seq = -1;
    await expect
      .poll(async () => (seq = acceptedSeq(await inspect())), { timeout: 90_000, interval: 500 })
      .toBeGreaterThanOrEqual(minimum);
    return seq;
  };
  // A type error is refused and stays in the working draft; the valid successor is accepted.
  const write = async (
    input: { source: string },
    step: string,
    outcome: "accepted" | "refused",
    action: "write" | "accept-draft" = "write",
  ): Promise<WriteResult> => {
    const row = await edit<WriteResult>({ action, ...input, timeoutMs: 90_000 });
    samples.push({ step, marker: row.marker });
    expect(row.outcome, step).toBe(outcome);
    return row;
  };
  try {
    await start(null, true);
    stage("started");
    const openingSeq = acceptedSeq(await inspect());
    // The image compiled the starter at sequence 0 with the karstbox default checker. The service process selects
    // the same derivation context, so the first visit accepts no startup-upgrade successor.
    expect(openingSeq).toBe(0);

    // The edit pair. Opening uses the checker's open; keep any startup markers apart from this run's successor candidates.
    const baselineMarkers = (await edit<{ markers: Marker[] }>({ action: "markers" })).markers;
    const established = await write({ source: INITIAL }, "establish-valid-basis", "accepted");
    checkedMarker(established.marker, true);
    await preview()
      .locator('main[data-revision="initial"]')
      .waitFor({ state: "visible", timeout: 90_000 });
    const authorityId = established.marker.authorityId;
    const invalid = await write({ source: INVALID }, "error", "refused");
    checkedMarker(invalid.marker, false, authorityId);
    expect(invalid.marker.sourceManifestId).not.toBe(established.marker.sourceManifestId);
    const reverted = await write({ source: VALID }, "valid", "accepted");
    checkedMarker(reverted.marker, true, authorityId);
    expect(reverted.marker.sourceManifestId).not.toBe(invalid.marker.sourceManifestId);
    await preview()
      .locator('main[data-revision="p00"]')
      .waitFor({ state: "visible", timeout: 90_000 });
    const acceptedEdit = await write({ source: ACCEPTED }, "accepted-render-edit", "accepted");
    checkedMarker(acceptedEdit.marker, true, authorityId);
    expect(acceptedEdit.marker.sourceManifestId).not.toBe(reverted.marker.sourceManifestId);
    await preview()
      .locator('main[data-revision="final"]')
      .waitFor({ state: "visible", timeout: 90_000 });
    const finalSeq = await waitForSeq(openingSeq + 3);
    expect(finalSeq).toBe(openingSeq + 3);
    const { markers } = await edit<{ markers: Marker[] }>({ action: "markers" });
    expect(markers).toHaveLength(baselineMarkers.length + 4);
    expect(markers.slice(0, baselineMarkers.length)).toEqual(baselineMarkers);
    expect(markers.slice(baselineMarkers.length)).toEqual(samples.map((sample) => sample.marker));
    stage("edits");

    // Fail the Strada server's diagnostic request for this candidate once its source is in the
    // checker's workspace; the server exits on the fault. Other requests cannot consume the injection.
    // The actual process-exit path holds the check; accepting the retained draft must relaunch Strada
    // and produce a checked acceptance.
    const fault = await injectWorkerFault({
      port: debuggingPort,
      urlIncludes: "host/browser-node/node.js",
      select: STRADA_PROCESS_SELECTOR,
      binding: "c4StradaFault",
      expression: stradaCandidateFailureExpression(
        HOME_PAGE_PATH,
        "checker-failure",
        "c4StradaFault",
      ),
    });
    const [failed, faultPayload] = await Promise.all([
      write({ source: DURING_FAILURE }, "checker-failure", "refused"),
      fault.receipt(90_000),
    ]);
    expect(failed.marker.outcome, JSON.stringify(failed.marker)).toBe("held");
    expect(failed.marker.verdictOk).toBeNull();
    expect(failed.marker.authorityId).toBe(authorityId);
    expect(failed.codes, JSON.stringify(failed)).toContain("KST_TYPE_CHECKER_FAILED");
    const faultReceipt = JSON.parse(faultPayload) as {
      path: string;
      method: string;
      requestId: number;
    };
    expect(faultReceipt.path).toMatch(/\/src\/routes\/index\.tsx$/u);
    expect(faultReceipt.method).toBe("textDocument/diagnostic");
    expect(faultReceipt.requestId).toBeGreaterThan(0);
    expect(acceptedSeq(await inspect())).toBe(finalSeq);
    await preview()
      .locator('main[data-revision="final"]')
      .waitFor({ state: "visible", timeout: 90_000 });
    const retried = await write(
      { source: DURING_FAILURE },
      "checker-retry",
      "accepted",
      "accept-draft",
    );
    checkedMarker(retried.marker, true, authorityId);
    expect(retried.marker.sourceManifestId).toBe(failed.marker.sourceManifestId);
    expect(retried.marker.publisherProcessId).toBe(failed.marker.publisherProcessId);
    await preview()
      .locator('main[data-revision="checker-failure"]')
      .waitFor({ state: "visible", timeout: 90_000 });
    // Exactly one acceptance, the retry's: the held check accepted nothing.
    const recoveredSeq = await waitForSeq(finalSeq + 1);
    expect(recoveredSeq).toBe(finalSeq + 1);
    stage("checker failure recovered");

    // The collection sources as one accepted batch, then a row through the host child.
    const collection = await edit<BatchResult>({ action: "write", files: LIVE_REFRESH_SOURCES });
    expect(collection.outcome, JSON.stringify(collection)).toBe("accepted");
    expect(collection.result.acceptedSeq).toBe(recoveredSeq + 1);
    await preview()
      .getByText("Todos", { exact: true })
      .waitFor({ state: "visible", timeout: 180_000 });
    const collectionSeq = await waitForSeq(recoveredSeq + 1);
    expect(collectionSeq).toBe(recoveredSeq + 1);
    // Helm starts closed in a fresh tab, leaving the narrow preview to the application.
    await preview()
      .locator('[data-helm-shell][data-state="closed"]')
      .waitFor({ state: "attached", timeout: 60_000 });
    expect(await preview().locator("#todos li").allInnerTexts()).toEqual([]);
    await preview().locator("#title").fill(token);
    await preview().locator("#add").click();
    await preview()
      .locator("#status")
      .filter({ hasText: /^(?!idle$|submitting$).+/u })
      .waitFor({ state: "visible", timeout: 90_000 });
    expect(await preview().locator("#status").textContent()).toBe("committed");
    await preview()
      .locator("#todos li", { hasText: token })
      .waitFor({ state: "visible", timeout: 90_000 });
    expect(await preview().locator("#todos li").allInnerTexts()).toEqual([token]);
    // The write was a host route answered through the gateway by the host child.
    expect(hostRoutes, JSON.stringify(hostRoutes)).toContainEqual(
      expect.objectContaining({
        method: "POST",
        origin: harness.origins.preview,
        status: 200,
        client: expect.stringMatching(/^pbc1_[0-9a-f]{32}$/u),
        release: true,
        format: "8",
        invocation: true,
      }),
    );
    const firstWorkers = launchedWorkers(page, baselineWorkers);
    expect(
      runtimeWorkers(firstWorkers).length,
      "the serving service process and host child must have separate live execution Workers",
    ).toBeGreaterThanOrEqual(2);
    stage("row committed");
    // A row this page's Router did not ask about reaches its open list only through the refresh
    // stream: no action ran, no document loaded, and the bound is below the 30 s poll of a query
    // with no refresh driver. A page that lost its binding (`7464813ca`) fails here.
    const realm = () =>
      preview()
        .locator("#todos")
        .evaluate(() => performance.timeOrigin);
    const openDocument = await realm();
    await preview().locator("#title").fill(liveToken);
    await preview().locator("#add-aside").click();
    await preview()
      .locator("#status")
      .filter({ hasText: /^(?!committed$|submitting$).+/u })
      .waitFor({ state: "visible", timeout: 90_000 });
    expect(await preview().locator("#status").textContent()).toBe("written");
    await preview()
      .locator("#todos li", { hasText: liveToken })
      .waitFor({ state: "visible", timeout: 25_000 });
    expect(await preview().locator("#todos li").allInnerTexts()).toEqual([token, liveToken]);
    expect(await realm()).toBe(openDocument);
    stage("row through live refresh");
    // The SQLite Worker and accepted history use `opfs-sahpool` only: sqlite-wasm's `opfs` and `opfs-wl`
    // VFSes would each start an unused proxy Worker.
    const workerTargets = (await (
      await fetch(`http://127.0.0.1:${debuggingPort}/json/list`)
    ).json()) as { type: string; url: string }[];
    expect(
      workerTargets.some((target) => target.url.includes("/providers/sqlite-worker.mjs")),
    ).toBe(true);
    expect(workerTargets.filter((target) => target.url.includes("opfs-async-proxy"))).toEqual([]);
    // The route file: HTTP entries under the starter's route directory.
    const route = await edit<BatchResult>({
      action: "write",
      files: [{ path: ROUTE_PATH, source: ROUTE }],
    });
    expect(route.outcome, JSON.stringify(route)).toBe("accepted");
    const routeSeq = await waitForSeq(collectionSeq + 1);
    expect(routeSeq).toBe(collectionSeq + 1);
    stage("route file");
    // The supervisor closes the SDK client before reload, releasing the old database writer.
    await stop();
    await waitForWorkersGone(page, firstWorkers);

    await page.reload();
    frame = await currentSandbox(page);
    // A failed install of accepted history's pool leaves the pool. One rejected `createSyncAccessHandle` in the
    // booting service process makes the production install (`preserveOnInitFailure: true`) throw; without
    // the option the library's `removeVfs` would delete the pool directory. The start fails, not an empty start.
    const poolBefore = await historyPoolFiles(frame);
    expect(poolBefore.length, "the first run left its history pool").toBeGreaterThan(0);
    const injected = (worker: Worker) => {
      if (runtimeWorkers([worker]).length === 1) void worker.evaluate(REJECT_ONE_SAH_ACQUISITION);
    };
    page.on("worker", injected);
    const failedStart = await edit({
      action: "start",
      imageVersion,
      previewOrigin: harness.origins.preview,
    }).then(
      () => undefined,
      (error: unknown) => String(error),
    );
    page.off("worker", injected);
    expect(failedStart, "the start must fail when the history install fails").toContain(
      SAH_FAULT_MESSAGE,
    );
    expect(await historyPoolFiles(frame)).toEqual(poolBefore);
    stage("failed history install");
    // History-sourced: the reopened service process recovers the authored sources from accepted history (the
    // image's starter marker is ignored), and the rows from the same OPFS store. The configuration is
    // unchanged, so the reopen admits no successor.
    await start("Todos", false);
    expect(await waitForSeq(routeSeq)).toBe(routeSeq);
    expect((await inspect()).stdout).toContain("application: active");
    await preview()
      .locator("#todos li", { hasText: token })
      .waitFor({ state: "visible", timeout: 90_000 });
    expect(await preview().locator("#todos li").allInnerTexts()).toEqual([token, liveToken]);
    // The karstbox project URL reaches the handler; the request names the preview origin.
    const previewHandle = await page
      .frameLocator("#sandbox")
      .locator("#karst-c4-preview")
      .elementHandle();
    const previewFrame = await previewHandle?.contentFrame();
    if (!previewFrame) throw new Error("preview frame is unavailable");
    const fetched = await previewFrame.evaluate(
      async (paths) =>
        await Promise.all(
          paths.map(async (path) => {
            const response = await fetch(path, { headers: { accept: "application/json" } });
            return { status: response.status, body: (await response.json()) as unknown };
          }),
        ),
      ["/api/echo/7?x=1", "/api/missing"],
    );
    expect(fetched).toEqual([
      { status: 200, body: { id: "7", url: `${harness.origins.preview}/api/echo/7?x=1` } },
      { status: 404, body: expect.objectContaining({ code: "KST_HTTP_ROUTE_NOT_FOUND" }) },
    ]);
    // A handler's redirect reaches the client unconsumed: status and Location.
    expect(
      await edit({
        action: "request",
        previewOrigin: harness.origins.preview,
        path: "/api/echo/7",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ next: "/todos/7" }),
      }),
    ).toEqual({ status: 303, location: "/todos/7", body: "" });
    stage("http entries");
    const secondWorkers = launchedWorkers(page, baselineWorkers);
    expect(
      runtimeWorkers(secondWorkers).length,
      "the restored service process and host child must have separate live execution Workers",
    ).toBeGreaterThanOrEqual(2);
    expect(
      secondWorkers.some((worker) => firstWorkers.includes(worker)),
      "the restored service process must not reuse an old Worker target",
    ).toBe(false);
    await stop();
    await waitForWorkersGone(page, secondWorkers);
  } catch (error) {
    // The service process's own output tail (revision held/serving lines, diagnostics).
    const serviceLines = started
      ? await edit<{ lines: { line: string }[] }>({ action: "lines" }).then(
          (row) => row.lines.map((entry) => entry.line).slice(-60),
          (failure: unknown) => String(failure),
        )
      : null;
    console.error(
      "EDIT_JOURNEY_FAILURE",
      JSON.stringify({
        error: error instanceof Error ? error.stack : String(error),
        stages,
        samples: samples.slice(-5),
        serviceLines,
        hostRoutes,
        status: await preview()
          .locator("#status")
          .textContent({ timeout: 1_000 })
          .catch(() => null),
        errors: harness.log
          .filter((line) =>
            /pageerror|\[error\]|panic|failed|runtime error|unreachable/iu.test(line),
          )
          .slice(-40),
        log: harness.log.slice(-40),
      }),
    );
    throw error;
  } finally {
    try {
      await stop();
    } finally {
      await harness.close();
    }
  }
}, 900_000);

// Relaxed server code: the module directive selects the interpreter for its
// server exports; the home page stays compiled and calls the server functions over the project URL.
/** A collection with one text field; its interpreted module `src/<name>s.ts` exports `add<Name>`. */
function collectionName(name: string): string {
  return name[0]!.toUpperCase() + name.slice(1);
}
/** `src/schema.ts` declaring every collection in `names`. */
function schemaSource(names: readonly string[]): Readonly<{ path: string; source: string }> {
  return {
    path: "src/schema.ts",
    source: `import { collection } from "karst/db";
${names.map((name) => `export const ${collectionName(name)} = collection("${name}", { title: { type: "text", required: true } });`).join("\n")}
`,
  };
}
/**
 * A server function that creates a row of collection `name` and then finds every row. The find runs
 * in the segment after the create's await, so it needs the restored request frame.
 */
function probeModule(name: string): Readonly<{ path: string; source: string }> {
  return {
    path: `src/${name}s.ts`,
    source: `"use server";
"use interpreter";
import { create, find } from "karst/db";
export async function add${collectionName(name)}(title: string): Promise<{ created: string; titles: (string | null)[] }> {
  const created = await create({ collection: "${name}", data: { title }, select: { id: true } });
  const rows = await find({ collection: "${name}", select: { title: true }, sort: [{ title: "asc" }], limit: null });
  return { created: typeof created.id, titles: rows.map((row) => row.title) };
}
`,
  };
}
/** The home page: one Run button and result per collection's server function. */
function applicationSource(names: readonly string[]): Readonly<{ path: string; source: string }> {
  return {
    path: HOME_PAGE_PATH,
    source: `import { createSignal } from "solid-js";
${names.map((name) => `import { add${collectionName(name)} } from "../${name}s";`).join("\n")}

function Probe(props: { name: string; run: (title: string) => Promise<unknown> }) {
  const [result, setResult] = createSignal("idle");
  return <>
    <button id={\`run-\${props.name}\`} onClick={async () => {
      try { setResult(JSON.stringify(await props.run(\`\${props.name}-row\`))); }
      catch (error) { setResult(\`error: \${error instanceof Error ? error.message : String(error)}\`); }
    }}>Run</button>
    <p id={\`result-\${props.name}\`}>{result()}</p>
  </>;
}

export default function Home() {
  return <main>
    <h1 id="label">Interpreted</h1>
${names.map((name) => `    <Probe name="${name}" run={(title) => add${collectionName(name)}(title)} />`).join("\n")}
  </main>;
}
`,
  };
}
const INTERPRETED_SOURCES: readonly Readonly<{ path: string; source: string }>[] = [
  schemaSource(["note"]),
  probeModule("note"),
  // Each pull awaits a host stream read; every pull after the first runs after GET returned.
  {
    path: "src/routes/api/stream.ts",
    source: `"use interpreter";
export function GET() {
  const parts = ["alpha-", "beta-", "gamma"];
  let index = 0;
  return new Response(new ReadableStream({
    pull: async (controller: ReadableStreamDefaultController<Uint8Array>) => {
      if (index === parts.length) {
        controller.close();
        return;
      }
      const reader = new Response(parts[index]).body!.getReader();
      index = index + 1;
      const chunk = await reader.read();
      controller.enqueue(chunk.value!);
    },
  }), { headers: { "content-type": "text/plain" } });
}
`,
  },
  applicationSource(["note"]),
];

// Then two saves that each add a collection and the interpreted module that uses it: a schema-only
// change of the server execution, which the running guest Worker takes in place as schema
// revisions 1 and 2 (`docs/specs/execution.md`, In-place server module re-import). Each writes its
// revision's files on the guest file system with exclusive create; PGlite also imports the copied
// schema module in the guest Worker. Restore, reload and restart of a revision are proved on Node.
it.each(["sqlite", "pglite"] as const)(
  "serves an interpreted server function and a streamed interpreted HTTP handler on karstbox, and swaps the collection schema in place (%s)",
  async (database) => {
    const image = await ensureImage();
    const imageVersion = image.boot.version;
    const packed = await packedImageFiles(image.dir, image.boot);
    // The image ships every module executor runtime group, so this run's generations copy them.
    expect(
      [...packed.keys()]
        .filter((path) => path.startsWith("module-runtime/"))
        .map((path) => path.split("/").slice(1, 3).join("/"))
        .filter((group, index, all) => all.indexOf(group) === index)
        .sort(),
    ).toEqual([
      "explicit-browser/nf",
      "explicit-browser/router",
      "explicit-browser/ui-render",
      "explicit-browser/worker",
    ]);
    // The starter's routing names the route directory, so `src/routes/api/stream.ts` is an HTTP entry.
    const configuration = await harnessStarterConfiguration(image);
    const withDatabase = `${JSON.stringify(
      {
        ...configuration,
        data: { ...(configuration.data as object), database: { kind: database } },
      },
      null,
      2,
    )}\n`;
    const driver = await bundleAgentDriver();
    const harness = await openHarness({ expected: expected113, image: true });
    const frame = await currentSandbox(harness.page);
    const edit = <T>(input: unknown) => runOn<T>(frame, "phase-c-c4-edit.js", input);
    const preview = () => harness.page.frameLocator("#sandbox").frameLocator("#karst-c4-preview");
    // A work sink in each runtime process Worker from its start, so the host child's sink holds
    // the install of the generation the saves below update.
    const observe = (worker: Worker): void => {
      if (runtimeWorkers([worker]).length > 0) void observeWork(worker).catch(() => undefined);
    };
    harness.page.on("worker", observe);
    // A DOM click: the Helm overlay may cover the application. An in-place client update keeps a
    // probe's last result, so its answer is the first text after the click that differs from it.
    const probe = async (name: string): Promise<unknown> => {
      const shown = preview().locator(`#result-${name}`);
      const previous = (await shown.textContent({ timeout: 180_000 })) ?? "";
      await preview()
        .locator(`#run-${name}`)
        .evaluate((button) => (button as HTMLButtonElement).click());
      let text = previous;
      await expect
        .poll(
          async () => {
            text = (await shown.textContent()) ?? "";
            return text !== "idle" && text !== previous;
          },
          { timeout: 90_000 },
        )
        .toBe(true);
      return JSON.parse(text);
    };
    let started = false;
    try {
      const boot = await edit<{ processId: number; imageVersion: string }>({
        action: "start",
        imageVersion,
        previewOrigin: harness.origins.preview,
        driver,
        workspaceFiles: { "karst.config.json": withDatabase },
      });
      started = true;
      expect(boot.imageVersion).toBe(imageVersion);
      await preview().locator(EMPTY_STARTER_PAGE).waitFor({ state: "visible", timeout: 180_000 });
      const written = await edit<BatchResult>({ action: "write", files: INTERPRETED_SOURCES });
      expect(written.outcome, JSON.stringify(written)).toBe("accepted");
      await preview()
        .locator("#label")
        .getByText("Interpreted", { exact: true })
        .waitFor({ state: "visible", timeout: 180_000 });
      expect(await probe("note")).toEqual({ created: "string", titles: ["note-row"] });
      const previewHandle = await harness.page
        .frameLocator("#sandbox")
        .locator("#karst-c4-preview")
        .elementHandle();
      const previewFrame = await previewHandle?.contentFrame();
      if (!previewFrame) throw new Error("preview frame is unavailable");
      const streamed = await previewFrame.evaluate(async () => {
        const response = await fetch("/api/stream", { headers: { accept: "text/plain" } });
        return {
          status: response.status,
          type: response.headers.get("content-type"),
          body: await response.text(),
        };
      });
      expect(streamed).toEqual({ status: 200, type: "text/plain", body: "alpha-beta-gamma" });

      // The host child serving the first collection; its generation's install names its Worker.
      const host = await runtimeProcessWorker(harness.page.workers(), "host");
      const installs = async () => await workMarks(host, "server-host.worker-install");
      const served = (await installs()).at(-1);
      expect(served).toMatchObject({ instanceId: expect.any(String) });
      const instanceId = served!["instanceId"];
      const collections = ["note"];
      for (const [index, added] of ["tag", "label"].entries()) {
        const revision = index + 1;
        const before = await workCounts(host, "server-host.");
        const installed = (await installs()).length;
        collections.push(added);
        const saved = await edit<BatchResult>({
          action: "write",
          files: [schemaSource(collections), probeModule(added), applicationSource(collections)],
        });
        expect(saved.outcome, JSON.stringify(saved)).toBe("accepted");
        expect(await probe(added)).toEqual({ created: "string", titles: [`${added}-row`] });
        // The running guest Worker took the save in place: no spare took it, no fallback ran.
        await expect
          .poll(async () => (await workMarks(host, "server-host.schema-update")).length, {
            timeout: 30_000,
          })
          .toBe(revision);
        expect((await workMarks(host, "server-host.schema-update")).at(-1)).toMatchObject({
          revision,
          instanceId,
        });
        expect((await installs()).slice(installed)).toEqual([
          expect.objectContaining({ disposition: "updated", instanceId }),
        ]);
        const after = await workCounts(host, "server-host.");
        const changed = Object.fromEntries(
          Object.entries(after)
            .map(([name, value]) => [name, value - (before[name] ?? 0)] as const)
            .filter(
              ([name, value]) =>
                value !== 0 &&
                (name.startsWith("server-host.schema-update.") ||
                  name.startsWith("server-host.spare.taken.")),
            ),
        );
        expect(changed).toEqual({
          "server-host.schema-update.prepared": 1,
          "server-host.schema-update.applied": 1,
        });
      }
      // The earlier collections still serve through the swapped schema.
      expect(await probe("note")).toEqual({ created: "string", titles: ["note-row", "note-row"] });
    } catch (error) {
      const serviceLines = started
        ? await edit<{ lines: { line: string }[] }>({ action: "lines" }).then(
            (row) => row.lines.map((entry) => entry.line).slice(-60),
            (failure: unknown) => String(failure),
          )
        : null;
      console.error(
        "EDIT_JOURNEY_INTERPRETED_FAILURE",
        JSON.stringify({
          database,
          error: error instanceof Error ? error.stack : String(error),
          serviceLines,
          errors: harness.log
            .filter((line) =>
              /pageerror|\[error\]|panic|failed|runtime error|unreachable/iu.test(line),
            )
            .slice(-40),
          log: harness.log.slice(-40),
        }),
      );
      throw error;
    } finally {
      harness.page.off("worker", observe);
      try {
        if (started) expect(await edit({ action: "stop" })).toEqual({ stopped: true });
      } finally {
        await harness.close();
      }
    }
  },
  600_000,
);
