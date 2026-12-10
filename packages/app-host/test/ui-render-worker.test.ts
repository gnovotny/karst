/**
 * The admitted UI render in the image's permissive module-executor Worker, over real
 * compiled pages published and admitted exactly as the host does.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createQueryResponseMetadataV3 } from "@karst/server-operation/query";
import { encodeTransportTuple } from "@karst/server-operation";
import {
  UI_RENDER_QUERY_METADATA_PREFIX,
  uiRenderHydrationOfPlanV1,
  type UiRenderReadCallV1,
  type UiRenderReadResultV1,
} from "@karst/client-compiler/ui-render";
import { afterEach, describe, expect, test, vi } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import { ModuleExecutor, modulePackageSourcesFromEnvironment } from "../src/module-executor.js";
import {
  admitSelectedArtifactForServing,
  selectedArtifactExecutionSlotOf,
} from "../src/selected-artifact-admission.js";
import { uiBootstrapHydrationFor } from "../src/ui-bootstrap.js";
import { interpretedRecordOf } from "./fixtures/nf.js";
import type { UiRenderRequestV1 } from "../src/ui-render-port.js";
import {
  createUiRenderWorkerPortV1,
  type UiRenderHostReadV1,
  type UiRenderWorkerPortInputV1,
} from "../src/ui-render-worker-port.js";
import {
  bufferedUiRenderPort,
  buildUiArtifact,
  installedHelmPackageRoot,
  openUiImage,
  UI_RENDER_PINS,
  UI_RENDER_TENANT,
  uiArtifactCache,
  uiRenderRequest,
  type OpenedUiImage,
} from "./ui-render-worker-support.js";

const ORIGIN = "http://127.0.0.1:4100";
const opened: OpenedUiImage[] = [];
const scratch: string[] = [];

afterEach(async () => {
  for (const image of opened.splice(0)) await image.close();
  for (const dir of scratch.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** Equal sources compile once per file; every open still publishes, admits and activates its own image. */
const artifactFor = uiArtifactCache();

async function open(
  ...[sources, options = {}]: Parameters<typeof openUiImage>
): Promise<OpenedUiImage> {
  const artifact = await artifactFor(sources, options.s4 === true, options.helmRoot === true);
  const image = await openUiImage(sources, { ...options, artifact });
  opened.push(image);
  return image;
}

function envelope(
  payload: unknown,
  headers: readonly (readonly [string, string])[] = [],
  status = 200,
): UiRenderReadResultV1 {
  return {
    status,
    headers: [
      ["content-type", "application/json"],
      ["x-server-function-format", "8"],
      ["cache-control", "no-store"],
      ...headers,
    ],
    body: new TextEncoder().encode(JSON.stringify(payload)),
  };
}

function querySnapshot(
  call: UiRenderReadCallV1,
  value: unknown,
  binding: string,
): UiRenderHostReadV1 {
  const encoded = encodeTransportTuple(call.args);
  if (!encoded.ok) throw new Error("fixture args are not transport values");
  const metadata = createQueryResponseMetadataV3({
    queryKey: call.queryKey!,
    sourceServerReferenceId: call.serverReferenceId,
    encodedArguments: encoded.encoded,
    binding,
    head: { streamId: "stream:s3", position: "7" },
    value,
    coverage: null,
  });
  return {
    ...envelope({ value, karstQuery: metadata }, [
      ["x-karst-query-binding", binding],
      ["x-karst-query-envelope", "3"],
    ]),
    bindingHandle: binding,
  };
}

/** The production Worker port, read back as one whole document. */
function workerPort(input: UiRenderWorkerPortInputV1) {
  return bufferedUiRenderPort(createUiRenderWorkerPortV1(input));
}

const QUERY_PAGE = [
  {
    path: "app/main.tsx",
    source: `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
import { load } from "./load";
const summary = query(load, "summary");
export function Summary() { const value = createMemo(() => summary("x")); return <p id="summary">{value()}</p>; }
export default function App() { return <main><Loading fallback={<i>wait</i>}><Summary /></Loading></main>; }`,
  },
  {
    path: "app/load.tsx",
    source: `"use esm";
import { GET } from "@solidjs/web/server-functions";
export const load = GET(async (name: string): Promise<string> => { "use server"; return "SERVER_ONLY_SENTINEL " + name; });
`,
  },
];

describe("SSR render in the admitted module-executor Worker", () => {
  test("a query read crosses to the host once; its binding is retained synchronously and its metadata rides beside the value", async () => {
    const image = await open(QUERY_PAGE);
    const reads: UiRenderReadCallV1[] = [];
    const retained: string[] = [];
    const port = workerPort({
      executor: image.executor,
      read: async (_request, call) => {
        reads.push(call);
        expect(retained).toEqual([]);
        return querySnapshot(call, "loaded x", "binding-1");
      },
    });
    const outcome = await port.render(
      uiRenderRequest(image, `${ORIGIN}/`, {
        retainQueryBinding: (handle) => {
          retained.push(handle);
        },
      }),
    );
    expect(outcome.kind).toBe("complete");
    if (outcome.kind !== "complete") return;
    expect(reads).toHaveLength(1);
    expect(reads[0]!.queryKey).toMatch(/^summary/u);
    expect(retained).toEqual(["binding-1"]);
    expect(outcome.html).toContain("loaded x");
    expect(outcome.html).toContain(
      JSON.stringify(`${UI_RENDER_QUERY_METADATA_PREFIX}${reads[0]!.queryKey}`).slice(1, -1),
    );
    expect(outcome.html).not.toContain("SERVER_ONLY_SENTINEL");
  }, 240_000);

  test("abort rejects the Worker's in-flight read, ends cancelled, never retains a late binding, and frees the Worker", async () => {
    const image = await open(QUERY_PAGE);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const readStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let lateSettled!: () => void;
    const late = new Promise<void>((resolve) => {
      lateSettled = resolve;
    });
    const retained: string[] = [];
    const port = workerPort({
      executor: image.executor,
      read: async (_request, call) => {
        started();
        await blocked;
        const answer = querySnapshot(call, "late", "binding-late");
        setTimeout(lateSettled, 0);
        return answer;
      },
    });
    const controller = new AbortController();
    const rendering = port.render(
      uiRenderRequest(image, `${ORIGIN}/`, {
        signal: controller.signal,
        retainQueryBinding: (handle) => {
          retained.push(handle);
        },
      }),
    );
    await readStarted;
    controller.abort();
    // The render ends without waiting for the host read: the Worker rejected its pending read.
    expect(await rendering).toEqual({ kind: "cancelled" });
    release();
    await late;
    expect(retained).toEqual([]);

    const fresh = workerPort({
      executor: image.executor,
      read: async (_request, call) => querySnapshot(call, "again", "binding-2"),
    });
    const again = await fresh.render(uiRenderRequest(image, `${ORIGIN}/`));
    expect(again.kind === "complete" && again.html).toContain("again");
  }, 240_000);

  test("a UI-only routed image starts the Worker and renders its route entry; UI bare imports resolve installed packages with native server conditions; an unmatched URL is unmatched; a missing package refuses KST_SERVER_MODULE_UNAVAILABLE", async () => {
    const packages = await mkdtemp(join(tmpdir(), "karst-ui-packages-"));
    scratch.push(packages);
    await mkdir(join(packages, "ui-helper"), { recursive: true });
    await writeFile(
      join(packages, "ui-helper", "package.json"),
      JSON.stringify({
        name: "ui-helper",
        version: "1.0.0",
        type: "module",
        exports: { ".": { node: "./server.js", default: "./browser.js" } },
      }),
    );
    await writeFile(
      join(packages, "ui-helper", "server.js"),
      'export const label = () => "server condition";\n',
    );
    await writeFile(
      join(packages, "ui-helper", "browser.js"),
      'export const label = () => "browser condition";\n',
    );
    // A UI-only routed page: the Worker starts for the entry's Router alone.
    const source = `import { createRouter } from "@solidjs/router";
import { label } from "ui-helper";
export function Home() { return <main><p id="label">{label()}</p></main>; }
const Router = createRouter({ routes: [{ path: "/", component: Home }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`;
    const image = await open([{ path: "app/main.tsx", source }], {
      projectPackages: packages,
    });
    expect(image.selected.artifact.routes).toEqual([]);
    expect(image.disposition.kind).toBe("created");
    const uiPlan = image.selected.uiPlan!;
    expect(uiBootstrapHydrationFor(uiPlan)).toEqual(uiRenderHydrationOfPlanV1(uiPlan.plan));
    const port = workerPort({
      executor: image.executor,
      read: async () => {
        throw new Error("no reads");
      },
    });
    const outcome = await port.render(uiRenderRequest(image, `${ORIGIN}/`));
    expect(outcome).toMatchObject({ kind: "complete", failedFragments: [] });
    if (outcome.kind !== "complete") return;
    expect(outcome.html).toContain("server condition");
    expect(outcome.hydrationScript).toContain("_$HY");
    expect(uiPlan.plan.routeIds).toContain(outcome.routeId);
    expect(await port.render(uiRenderRequest(image, `${ORIGIN}/missing`))).toEqual({
      kind: "unmatched",
    });

    const empty = await mkdtemp(join(tmpdir(), "karst-ui-packages-empty-"));
    scratch.push(empty);
    const missing = await open([{ path: "app/main.tsx", source }], {
      projectPackages: empty,
    });
    const refused = await workerPort({
      executor: missing.executor,
      read: async () => {
        throw new Error("no reads");
      },
    }).render(uiRenderRequest(missing, `${ORIGIN}/`));
    expect(refused).toMatchObject({
      kind: "failed",
      eligible: false,
      diagnostic: {
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        fault: "system",
        repairId: "republish-version",
        params: { reason: "package-unavailable", specifier: "ui-helper" },
      },
    });
  }, 240_000);

  test("the generated Helm root's bare karst/helm resolves the installed release's node-condition server variant", async () => {
    const packages = await installedHelmPackageRoot();
    scratch.push(packages);
    const source = `import { createSignal } from "solid-js";
export default function App() { const [n] = createSignal(1); return <main><button id="count">{n()}</button></main>; }`;
    const image = await open([{ path: "app/main.tsx", source }], {
      helmRoot: true,
      releasePackages: packages,
    });
    expect(image.compiled.plan.entry.server.declarationSlot).toMatch(/#host-helm-root$/u);
    const port = workerPort({
      executor: image.executor,
      read: async () => {
        throw new Error("no reads");
      },
    });
    const outcome = await port.render(uiRenderRequest(image, `${ORIGIN}/`));
    if (outcome.kind !== "complete")
      throw new Error(`render ${outcome.kind}: ${JSON.stringify(outcome)}`);
    expect(outcome.html).toMatch(/<button[^>]*id="count"[^>]*>1<\/button>/u);
    expect(outcome.html).not.toContain("data-helm");
  }, 240_000);

  test("an invalid UI module graph never blocks activation and fails its render with a coded outcome", async () => {
    const packages = await mkdtemp(join(tmpdir(), "karst-ui-packages-invalid-"));
    scratch.push(packages);
    const pkg = async (name: string, body: string) => {
      await mkdir(join(packages, name), { recursive: true });
      await writeFile(
        join(packages, name, "package.json"),
        JSON.stringify({
          name,
          version: "1.0.0",
          type: "module",
          exports: { ".": "./index.js" },
        }),
      );
      await writeFile(join(packages, name, "index.js"), body);
    };
    // The export the page imports is absent: a broken install, not authored code.
    await pkg("ui-missing-export", "export const other = 1;\n");
    // Module evaluation throws: an uncoded authored-side failure the client may recover.
    await pkg(
      "ui-throws",
      'throw new Error("init failed");\nexport const label = () => "never";\n',
    );
    const render = async (specifier: string) => {
      const source = `import { label } from "${specifier}";
export default function App() { return <main><p>{label()}</p></main>; }`;
      const image = await open([{ path: "app/main.tsx", source }], {
        projectPackages: packages,
      });
      expect(image.disposition.kind).toBe("created");
      return workerPort({
        executor: image.executor,
        read: async () => {
          throw new Error("no reads");
        },
      }).render(uiRenderRequest(image, `${ORIGIN}/`));
    };
    expect(await render("ui-missing-export")).toMatchObject({
      kind: "failed",
      eligible: false,
      diagnostic: {
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        fault: "system",
        params: { reason: "package-unavailable" },
      },
    });
    expect(await render("ui-throws")).toMatchObject({
      kind: "failed",
      eligible: true,
      diagnostic: { code: "KST_SSR_RENDER_FAILED", params: { reason: "uncaught" } },
    });
  }, 240_000);

  test("a render stuck on non-host async is cancelled at once; the Worker keeps serving without a restart", async () => {
    const image = await open([
      {
        path: "app/main.tsx",
        source: `import { Loading, createMemo } from "solid-js";
export function Stuck() { const value = createMemo(async () => { await new Promise(() => undefined); return "never"; });
  return <p id="stuck">{value()}</p>; }
export default function App() { return <main><h1>Title</h1><Loading fallback={<i>wait</i>}><Stuck /></Loading></main>; }`,
      },
    ]);
    const port = workerPort({
      executor: image.executor,
      read: async () => {
        throw new Error("no reads");
      },
    });
    const controller = new AbortController();
    const rendering = port.render(
      uiRenderRequest(image, `${ORIGIN}/`, { signal: controller.signal }),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    const started = performance.now();
    controller.abort();
    expect(await rendering).toEqual({ kind: "cancelled" });
    expect(performance.now() - started).toBeLessThan(1_000);
    // The Worker answered the cancel (its heartbeat): the generation is not retired and the next
    // render takes the freed turn while the detached render's async work stays pending.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const live = image.executor.dispositionFor(image.imageId);
    expect(live?.kind === "none" ? undefined : live?.instanceId).toBe(
      image.disposition.kind === "none" ? undefined : image.disposition.instanceId,
    );
    const second = new AbortController();
    const next = port.render(uiRenderRequest(image, `${ORIGIN}/`, { signal: second.signal }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    second.abort();
    expect(await next).toEqual({ kind: "cancelled" });
  }, 240_000);

  test("renders in one Worker run concurrently and each document keeps only its own query value and binding", async () => {
    const image = await open(QUERY_PAGE);
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const order: string[] = [];
    let readA!: () => void;
    const startedA = new Promise<void>((resolve) => {
      readA = resolve;
    });
    const renderFor = (session: string, gate?: Promise<void>) =>
      workerPort({
        executor: image.executor,
        read: async (_request, call) => {
          order.push(`read ${session}`);
          if (session === "a") readA();
          if (gate !== undefined) await gate;
          return querySnapshot(call, `value ${session}`, `binding-${session}`);
        },
      }).render(uiRenderRequest(image, `${ORIGIN}/`));
    const first = renderFor("a", gateA);
    await startedA;
    // B starts, reads and completes while A still waits on its read: no head-of-line blocking.
    const b = await renderFor("b");
    expect(order).toEqual(["read a", "read b"]);
    releaseA();
    const a = await first;
    for (const [session, outcome] of [
      ["a", a],
      ["b", b],
    ] as const) {
      const other = session === "a" ? "b" : "a";
      expect(outcome.kind === "complete" && outcome.html).toContain(`value ${session}`);
      expect(outcome.kind === "complete" && outcome.html).toContain(`binding-${session}`);
      expect(outcome.kind === "complete" && outcome.html).not.toContain(`binding-${other}`);
    }
  }, 240_000);

  test("successors install only changed UI modules while concurrent revisions keep separate query state", async () => {
    const sources = (label: string) => [
      {
        path: "app/main.tsx",
        source: `import { Loading } from "solid-js";
import { Summary } from "./summary";
export default function App() { return <main><h1>${label}</h1><Loading fallback={<i>wait</i>}><Summary /></Loading></main>; }`,
      },
      {
        path: "app/summary.tsx",
        source: `import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { load } from "./load";
const summary = query(load, "summary");
export function Summary() { const value = createMemo(() => summary("x")); return <p id="summary">{value()}</p>; }`,
      },
      QUERY_PAGE[1]!,
    ];
    const first = await open(sources("revision A"));
    const { published } = await artifactFor(sources("revision B"));
    const store = new FsArtifactStore(first.root);
    const imageId = await store.publish(published);
    const restored = await store.getImage(UI_RENDER_TENANT, published.v);
    const selected = await admitSelectedArtifactForServing({
      artifact: restored.artifact,
      authority: {
        releaseImageId: imageId,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        artifactPins: UI_RENDER_PINS,
      },
      enableUiPlanBinding: true,
    });
    const successor = await first.executor.activateVersion(
      imageId,
      restored.artifact.serverModules,
      restored.artifact.routes,
      restored.artifact.serverPackages,
      restored.artifact.v,
      undefined,
      selected,
      first.imageId,
    );
    expect(successor).toMatchObject({
      kind: "reused",
      instanceId: first.disposition.kind === "none" ? undefined : first.disposition.instanceId,
    });
    const second: OpenedUiImage = { ...first, imageId, selected };
    const uiRows = (image: OpenedUiImage) =>
      selectedArtifactExecutionSlotOf(image.selected)!.manifest.entries.filter((row) =>
        row.key.startsWith("uiModules/"),
      );
    const previous = new Map(uiRows(first).map((row) => [row.key, row.digest]));
    const changed = uiRows(second).filter((row) => previous.get(row.key) !== row.digest).length;
    expect(changed).toBeGreaterThan(0);
    expect(changed).toBeLessThan(uiRows(second).length);
    let started!: () => void;
    const readStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const renderingA = workerPort({
      executor: first.executor,
      read: async (_request, call) => {
        started();
        await blocked;
        return querySnapshot(call, "value A", "binding-A");
      },
    }).render(uiRenderRequest(first, `${ORIGIN}/`));
    await readStarted;
    let written = 0;
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name === "server-host.ui-install.written-modules") written += amount;
      },
      span: () => undefined,
      mark: () => undefined,
    };
    let renderingB;
    try {
      renderingB = await workerPort({
        executor: first.executor,
        read: async (_request, call) => querySnapshot(call, "value B", "binding-B"),
      }).render(uiRenderRequest(second, `${ORIGIN}/`));
    } finally {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
      release();
    }
    const resultA = await renderingA;
    expect(written).toBe(changed);
    for (const [label, result, other] of [
      ["A", resultA, "B"],
      ["B", renderingB, "A"],
    ] as const) {
      expect(result.kind === "complete" && result.html).toContain(`revision ${label}`);
      expect(result.kind === "complete" && result.html).toContain(`value ${label}`);
      expect(result.kind === "complete" && result.html).toContain(`binding-${label}`);
      expect(result.kind === "complete" && result.html).not.toContain(`binding-${other}`);
    }
  }, 240_000);

  test("a synchronous stretch when the caller aborts only delays the cancel answer; the Worker is not retired", async () => {
    const image = await open([
      {
        path: "app/main.tsx",
        source: `import { Loading, createMemo } from "solid-js";
export function Busy() { const value = createMemo(async () => { await new Promise((r) => setTimeout(r, 50));
  const started = Date.now(); while (Date.now() - started < 400) {} return "busy done"; });
  return <p id="busy">{value()}</p>; }
export default function App() { return <main><h1>Title</h1><Loading fallback={<i>wait</i>}><Busy /></Loading></main>; }`,
      },
    ]);
    const port = workerPort({
      executor: image.executor,
      read: async () => {
        throw new Error("no reads");
      },
    });
    expect(await port.render(uiRenderRequest(image, `${ORIGIN}/`))).toMatchObject({
      kind: "complete",
    });
    const instance = image.disposition.kind === "none" ? undefined : image.disposition.instanceId;
    const controller = new AbortController();
    const rendering = port.render(
      uiRenderRequest(image, `${ORIGIN}/`, { signal: controller.signal }),
    );
    // Abort lands inside the 400 ms synchronous section (well past the 100 ms watchdog grace).
    await new Promise((resolve) => setTimeout(resolve, 150));
    controller.abort();
    expect(await rendering).toEqual({ kind: "cancelled" });
    await new Promise((resolve) => setTimeout(resolve, 800));
    const live = image.executor.dispositionFor(image.imageId);
    expect(live?.kind === "none" ? undefined : live?.instanceId).toBe(instance);
    const next = await port.render(uiRenderRequest(image, `${ORIGIN}/`));
    expect(next.kind === "complete" && next.html).toContain("busy done");
  }, 240_000);

  test("a render past the render deadline fails KST_SSR_RENDER_TIMEOUT, never retains its late binding, and the Worker keeps serving", async () => {
    const image = await open(QUERY_PAGE, { uiRenderWatchdogMs: 300 });
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const readStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let lateSettled!: () => void;
    const late = new Promise<void>((resolve) => {
      lateSettled = resolve;
    });
    const retained: string[] = [];
    const reads: string[] = [];
    // The render deadline is a host timer. The Worker's first render also imports the adapter and
    // the plan's UI modules, which can outlast a short real deadline and cancel the render before
    // it reaches its read. A fake host clock fires the deadline exactly while the read is blocked.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const rendering = workerPort({
        executor: image.executor,
        read: async (_request, call) => {
          reads.push(call.queryKey!);
          started();
          await blocked;
          const answer = querySnapshot(call, "late", "binding-late");
          // Runs after the port's retention decision on this answer.
          setImmediate(lateSettled);
          return answer;
        },
      }).render(
        uiRenderRequest(image, `${ORIGIN}/`, {
          retainQueryBinding: (handle) => {
            retained.push(handle);
          },
        }),
      );
      await readStarted;
      vi.advanceTimersByTime(300);
      expect(await rendering).toEqual({
        kind: "failed",
        eligible: false,
        diagnostic: {
          code: "KST_SSR_RENDER_TIMEOUT",
          fault: "user",
          repairId: "shorten-ssr-render",
          params: { deadlineMs: 300 },
        },
      });
      // The read completes after the deadline cancel; the caller's signal never aborted.
      release();
      await late;
      expect(reads).toHaveLength(1);
      expect(retained).toEqual([]);
      const again = await workerPort({
        executor: image.executor,
        read: async (_request, call) => querySnapshot(call, "again", "binding-again"),
      }).render(uiRenderRequest(image, `${ORIGIN}/`));
      expect(again.kind === "complete" && again.html).toContain("again");
      // The Worker answered the cancel before it rendered `again` (one ordered control port), so
      // the retirement timer is cleared: past the render deadline plus an operation deadline and
      // its grace (5 000 + 100 ms), the generation is still live.
      vi.advanceTimersByTime(5_100);
      const live = image.executor.dispositionFor(image.imageId);
      expect(live?.kind === "none" ? undefined : live?.instanceId).toBe(
        image.disposition.kind === "none" ? undefined : image.disposition.instanceId,
      );
    } finally {
      vi.useRealTimers();
    }
  }, 240_000);

  test("a Worker that stays blocked past the render deadline plus an operation deadline is retired", async () => {
    const image = await open(
      [
        {
          path: "app/main.tsx",
          source: `export function Spin() {
  const started = Date.now(); while (Date.now() - started < 3_000) {} return <p>spun</p>; }
export default function App() { return <main><Spin /></main>; }`,
        },
      ],
      { uiRenderWatchdogMs: 200, deadlineMs: 300, watchdogGraceMs: 100 },
    );
    const port = workerPort({
      executor: image.executor,
      read: async () => {
        throw new Error("no reads");
      },
    });
    const started = performance.now();
    expect(await port.render(uiRenderRequest(image, `${ORIGIN}/`))).toMatchObject({
      kind: "failed",
      eligible: false,
      diagnostic: { code: "KST_SSR_RENDER_TIMEOUT", params: { deadlineMs: 200 } },
    });
    expect(performance.now() - started).toBeLessThan(2_000);
    // Retirement at 200 + 300 + 100 ms, while the Worker is still inside its 3 s loop.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(image.executor.dispositionFor(image.imageId)).toBeUndefined();
  }, 240_000);

  test("a binding the lease cannot retain fails the attempt; the value never reaches the document", async () => {
    const image = await open(QUERY_PAGE);
    const writes: string[] = [];
    const outcome = await workerPort({
      executor: image.executor,
      read: async (_request, call) => querySnapshot(call, "value", "binding-lost"),
    }).render(
      uiRenderRequest(image, `${ORIGIN}/`, {
        retainQueryBinding: () => {
          throw new Error("no snapshot producer");
        },
      }),
      writes,
    );
    // A read invariant is a system fault, not an authority refusal. The read answers before the
    // first flush, so no bytes left and the attempt fails with the fault's code.
    expect(outcome).toMatchObject({
      kind: "failed",
      diagnostic: {
        code: "KST_SSR_SERVER_READ_FAILED",
        fault: "system",
        params: { reason: "binding-retention-failed" },
      },
    });
    expect(writes.join("")).not.toContain("value");
  }, 240_000);

  test("a UI-bearing activation never reuses a predecessor Worker built without the Router runtime", async () => {
    const { published } = await artifactFor(QUERY_PAGE);
    const root = await mkdtemp(join(tmpdir(), "karst-ui-render-reuse-"));
    scratch.push(root);
    const store = new FsArtifactStore(root);
    const imageId = await store.publish(published);
    const restored = await store.getImage(UI_RENDER_TENANT, published.v);
    const plainArtifact = published;
    const plainStore = new FsArtifactStore(join(root, "plain"));
    const plainImageId = await plainStore.publish(plainArtifact);
    const plainRestored = await plainStore.getImage(UI_RENDER_TENANT, plainArtifact.v);
    const admit = (enableUiPlanBinding: boolean) =>
      admitSelectedArtifactForServing({
        artifact: enableUiPlanBinding ? restored.artifact : plainRestored.artifact,
        authority: {
          releaseImageId: enableUiPlanBinding ? imageId : plainImageId,
          runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
          artifactPins: UI_RENDER_PINS,
        },
        enableUiPlanBinding,
      });
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: UI_RENDER_TENANT,
      deadlineMs: 5_000,
    });
    try {
      const activate = async (key: string, enableUiPlanBinding: boolean, predecessor?: string) =>
        executor.activateVersion(
          key,
          restored.artifact.serverModules,
          restored.artifact.routes,
          restored.artifact.serverPackages,
          restored.artifact.v,
          undefined,
          await admit(enableUiPlanBinding),
          predecessor,
        );
      // The predecessor has no bound UI plan, so nothing installs Router runtime.
      const plainSelected = await admit(false);
      expect(plainSelected.uiPlan).toBeUndefined();
      const plain = await activate("image-plain", false);
      expect(plain.kind).toBe("created");
      const withUi = await activate("image-ui", true, "image-plain");
      expect(withUi.kind).toBe("created");
      expect(withUi.kind !== "none" && plain.kind !== "none" && withUi.instanceId).not.toBe(
        plain.kind !== "none" && plain.instanceId,
      );
      const selected = await admit(true);
      const outcome = await workerPort({
        executor,
        read: async (_request, call) => querySnapshot(call, "loaded x", "binding-reuse"),
      }).render({
        ...uiRenderRequest(
          { imageId: "image-ui", selected } as unknown as OpenedUiImage,
          `${ORIGIN}/`,
        ),
        releaseImageId: "image-ui" as UiRenderRequestV1["releaseImageId"],
      });
      expect(outcome.kind === "complete" && outcome.html).toContain("loaded x");
      // A UI-bearing successor of a UI-bearing generation reuses it.
      const reused = await activate("image-ui-2", true, "image-ui");
      expect(reused.kind).toBe("reused");
    } finally {
      await executor.disposeAll().catch(() => undefined);
    }
  }, 240_000);

  test("a dropped install reinstalls under the same key in a live generation; a full generation is recycled", async () => {
    const { published } = await artifactFor(QUERY_PAGE);
    const root = await mkdtemp(join(tmpdir(), "karst-ui-render-recycle-"));
    scratch.push(root);
    const store = new FsArtifactStore(root);
    const imageId = await store.publish(published);
    const restored = await store.getImage(UI_RENDER_TENANT, published.v);
    const selected = await admitSelectedArtifactForServing({
      artifact: restored.artifact,
      authority: {
        releaseImageId: imageId,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        artifactPins: UI_RENDER_PINS,
      },
      enableUiPlanBinding: true,
    });
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: UI_RENDER_TENANT,
      deadlineMs: 5_000,
      uiInstallsPerGeneration: 2,
    });
    const activate = (key: string, predecessor?: string) =>
      executor.activateVersion(
        key,
        restored.artifact.serverModules,
        restored.artifact.routes,
        restored.artifact.serverPackages,
        restored.artifact.v,
        undefined,
        selected,
        predecessor,
      );
    // The read answers only after the shell left, so every render streams its value after the
    // fallback and two renders of one page compare byte for byte. An immediate answer races Solid's
    // shell flush and lands inline in some renders.
    const render = (key: string, value: string) => {
      const request = uiRenderRequest(
        { imageId: key, selected } as unknown as OpenedUiImage,
        `${ORIGIN}/`,
      );
      let shellSent!: () => void;
      const shell = new Promise<void>((resolve) => {
        shellSent = resolve;
      });
      return workerPort({
        executor,
        read: async (_request, call) => {
          await shell;
          return querySnapshot(call, value, `binding-${value}`);
        },
      }).render({
        ...request,
        releaseImageId: key as UiRenderRequestV1["releaseImageId"],
        emit: {
          shell: (...args: Parameters<UiRenderRequestV1["emit"]["shell"]>) => {
            request.emit.shell(...args);
            shellSent();
          },
          chunk: (...args: Parameters<UiRenderRequestV1["emit"]["chunk"]>) =>
            request.emit.chunk(...args),
        },
      });
    };
    try {
      const first = await activate("image-a");
      expect((await activate("image-b", "image-a")).kind).toBe("reused");
      // Only image-a renders, so its release drops the install (and disposes its module scope).
      expect(await render("image-a", "first")).toMatchObject({ kind: "complete" });
      await executor.disposeVersion("image-a");
      // The same plan key initializes again from immutable files in the same Worker.
      const again = await render("image-b", "reinstalled");
      expect(again.kind === "complete" && again.html).toContain("reinstalled");
      const live = executor.dispositionFor("image-b");
      expect(live?.kind !== "none" && live?.instanceId).toBe(
        first.kind !== "none" && first.instanceId,
      );
      // Two installs reached the bound: the next UI-bearing successor gets a fresh Worker.
      const recycled = await activate("image-c", "image-b");
      expect(recycled.kind).toBe("created");
      // It links every UI module file from image-b's generation and scans none of them again.
      const counts = new Map<string, number>();
      (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
        count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span: () => undefined,
        mark: () => undefined,
      };
      let fresh;
      try {
        fresh = await render("image-c", "reinstalled");
      } finally {
        delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
      }
      const modules = selectedArtifactExecutionSlotOf(selected)!.manifest.entries.filter((row) =>
        row.key.startsWith("uiModules/"),
      ).length;
      expect(
        ["written", "reused", "scanned", "scan-cached"].map(
          (name) => counts.get(`server-host.ui-install.${name}-modules`) ?? 0,
        ),
      ).toEqual([0, modules, 0, modules]);
      expect(fresh.kind === "complete" && fresh.html).toBe(again.kind === "complete" && again.html);
      expect(fresh.kind === "complete" && fresh.html).toContain("reinstalled");
    } finally {
      await executor.disposeAll().catch(() => undefined);
    }
  }, 240_000);

  const PUBLIC = "PUBLIC_KARST_UI_ENV_APPLY";
  const SECRET = "KARST_UI_ENV_APPLY_SECRET";
  /** The variable a host child's launch sets to the `.env` names. */
  const NAMES = "KARST_PROJECT_ENVIRONMENT_NAMES";
  /** A page of `<p id>` readings and one interpreted server function: no authored ESM module. */
  const environmentPage = (scope: string, readings: Readonly<Record<string, string>>) => [
    {
      path: "app/main.tsx",
      source: `"use interpreter";
${scope}
export default function App() {
  return <main>${Object.entries(readings)
    .map(([id, expression]) => `<p id="${id}">{${expression}}</p>`)
    .join("")}</main>;
}`,
    },
    {
      path: "app/ping.tsx",
      source: `"use server";
"use interpreter";
const atLoad = import.meta.env.${PUBLIC} ?? "none";
export async function ping(): Promise<string> { return atLoad; }
`,
    },
  ];
  /**
   * The image of `pages` (a relaxed interpreted record beside the UI plan, which an admission
   * configuration admits) and what the environment tests do with it. `projectPackages`: the
   * project's `node_modules`.
   */
  const environmentUi = async (
    pages: ReturnType<typeof environmentPage>,
    options: { readonly projectPackages?: string; readonly uiInstallsPerGeneration?: number } = {},
  ) => {
    const names = [PUBLIC, SECRET];
    const executors: ModuleExecutor[] = [];
    const { published } = await buildUiArtifact(pages, false, false, undefined, false);
    const root = await mkdtemp(join(tmpdir(), "karst-ui-render-env-"));
    scratch.push(root);
    const store = new FsArtifactStore(root);
    const imageId = await store.publish(published);
    const restored = await store.getImage(UI_RENDER_TENANT, published.v);
    const interpreted = interpretedRecordOf(restored.artifact);
    if (interpreted === undefined) throw new Error("the image has no interpreted record");
    const selected = await admitSelectedArtifactForServing({
      artifact: restored.artifact,
      authority: {
        releaseImageId: imageId,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        artifactPins: UI_RENDER_PINS,
      },
      enableUiPlanBinding: true,
    });
    const active = {
      imageKey: imageId,
      serverModules: restored.artifact.serverModules,
      routes: restored.artifact.routes,
      serverPackages: restored.artifact.serverPackages ?? [],
      logicalVersion: restored.artifact.v,
      interpreted,
      selectedArtifact: selected,
    };
    return {
      /** An executor that boots the image under this process's environment as it is now. */
      boot: async () => {
        const executor = new ModuleExecutor({
          artifactRoot: root,
          tenantId: UI_RENDER_TENANT,
          deadlineMs: 5_000,
          projectEnvironmentNames: names,
          ...(options.uiInstallsPerGeneration === undefined
            ? {}
            : { uiInstallsPerGeneration: options.uiInstallsPerGeneration }),
          ...(options.projectPackages === undefined
            ? {}
            : {
                packageSources: {
                  ...modulePackageSourcesFromEnvironment(),
                  project: options.projectPackages,
                },
              }),
        });
        executors.push(executor);
        const disposition = await executor.activateVersion(
          imageId,
          active.serverModules,
          active.routes,
          active.serverPackages,
          active.logicalVersion,
          interpreted,
          selected,
        );
        if (disposition.kind === "none") throw new Error("no generation");
        return { executor, instanceId: disposition.instanceId };
      },
      /** The page's readings by id and how many UI installs the render created. */
      render: async (executor: ModuleExecutor) => {
        const counts = new Map<string, number>();
        (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
          count: (name: string, amount: number) =>
            counts.set(name, (counts.get(name) ?? 0) + amount),
          span: () => undefined,
          mark: () => undefined,
        };
        try {
          const outcome = await workerPort({
            executor,
            read: async () => {
              throw new Error("the page reads nothing");
            },
          }).render(
            uiRenderRequest({ imageId, selected } as unknown as OpenedUiImage, `${ORIGIN}/`),
          );
          if (outcome.kind !== "complete") throw new Error(`render ended ${outcome.kind}`);
          return {
            ...Object.fromEntries(
              [...outcome.html.matchAll(/<p id="([a-z]+)"[^>]*>([^<]*)<\/p>/gu)].map((match) => [
                match[1]!,
                match[2]!,
              ]),
            ),
            installs: counts.get("server-host.ui-install") ?? 0,
          };
        } finally {
          delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
        }
      },
      apply: (executor: ModuleExecutor, changes: readonly (readonly [string, string])[]) =>
        executor.applyEnvironment({ changes, names, active }),
      instanceOf: (executor: ModuleExecutor) => {
        const live = executor.dispositionFor(imageId);
        return live === undefined || live.kind === "none" ? undefined : live.instanceId;
      },
      close: async () => {
        for (const name of [...names, NAMES]) delete process.env[name];
        for (const executor of executors) await executor.disposeAll().catch(() => undefined);
      },
    };
  };
  const REPLACED = {
    outcome: "generation",
    disposition: { kind: "created", stateReset: { reason: "environment-changed" } },
  };

  test("an environment change applied in place drops the UI installs: the next render re-runs the modules' scopes against the new PUBLIC_ value and the new process.env, as a generation booted under them renders, and a full generation is replaced", async () => {
    // A UI module is native code on the server: its scope reads the Worker's whole environment.
    const ui = await environmentUi(
      environmentPage(
        `const publicAtLoad = import.meta.env.${PUBLIC} ?? "none";
const secretAtLoad = process.env.${SECRET} ?? "none";`,
        {
          load: "publicAtLoad",
          live: `import.meta.env.${PUBLIC} ?? "none"`,
          secretload: "secretAtLoad",
          secretlive: `process.env.${SECRET} ?? "none"`,
          // The Worker's own copy of the launch's name list.
          names: `JSON.parse(process.env.${NAMES} ?? '["none"]').join(",")`,
        },
      ),
      { uiInstallsPerGeneration: 3 },
    );
    process.env[PUBLIC] = "public-0";
    process.env[SECRET] = "secret-0";
    // A launch that listed one name: each apply lists the file's names, as a fresh launch would.
    process.env[NAMES] = JSON.stringify([PUBLIC]);
    const listed = [PUBLIC, SECRET].join(",");
    try {
      const warm = await ui.boot();
      expect(await ui.render(warm.executor)).toEqual({
        load: "public-0",
        live: "public-0",
        secretload: "secret-0",
        secretlive: "secret-0",
        names: PUBLIC,
        installs: 1,
      });
      expect(await ui.render(warm.executor)).toMatchObject({ installs: 0 });
      await expect(ui.apply(warm.executor, [[PUBLIC, "public-1"]])).resolves.toEqual({
        outcome: "in-place",
      });
      expect(ui.instanceOf(warm.executor)).toBe(warm.instanceId);
      // The executor forgot the install with the Worker: the render sends the plan again and the
      // module scope runs again; the next render finds the install on both sides.
      const applied = await ui.render(warm.executor);
      expect(applied).toEqual({
        load: "public-1",
        live: "public-1",
        secretload: "secret-0",
        secretlive: "secret-0",
        names: listed,
        installs: 1,
      });
      expect(await ui.render(warm.executor)).toEqual({ ...applied, installs: 0 });
      // A change of no `PUBLIC_` value drops the installs too: the scope read `process.env`.
      await expect(ui.apply(warm.executor, [[SECRET, "secret-1"]])).resolves.toEqual({
        outcome: "in-place",
      });
      expect(ui.instanceOf(warm.executor)).toBe(warm.instanceId);
      const secret = await ui.render(warm.executor);
      expect(secret).toEqual({
        load: "public-1",
        live: "public-1",
        secretload: "secret-1",
        secretlive: "secret-1",
        names: listed,
        installs: 1,
      });
      // Cold: a generation booted under the new environment renders the same.
      const cold = await ui.boot();
      expect(await ui.render(cold.executor)).toEqual(secret);
      // Three installs reached the bound: a fourth does not fit, so the generation is replaced,
      // for a change of no `PUBLIC_` value as for one.
      await expect(ui.apply(warm.executor, [[SECRET, "secret-2"]])).resolves.toMatchObject(
        REPLACED,
      );
      expect(ui.instanceOf(warm.executor)).not.toBe(warm.instanceId);
      expect(await ui.render(warm.executor)).toEqual({
        load: "public-1",
        live: "public-1",
        secretload: "secret-2",
        secretlive: "secret-2",
        names: listed,
        installs: 1,
      });
    } finally {
      await ui.close();
    }
  }, 240_000);

  test("a UI module that imports a project package takes a generation: the package read the environment at its import, which no update runs again", async () => {
    const packages = await mkdtemp(join(tmpdir(), "karst-ui-env-packages-"));
    scratch.push(packages);
    await mkdir(join(packages, "ui-helper"), { recursive: true });
    await writeFile(
      join(packages, "ui-helper", "package.json"),
      JSON.stringify({ name: "ui-helper", version: "1.0.0", type: "module", main: "./index.js" }),
    );
    await writeFile(
      join(packages, "ui-helper", "index.js"),
      `const atImport = [process.env.${PUBLIC} ?? "none", process.env.${SECRET} ?? "none"].join("/");
export const label = () => atImport;
`,
    );
    const ui = await environmentUi(
      environmentPage('import { label } from "ui-helper";', { label: "label()" }),
      { projectPackages: packages },
    );
    process.env[PUBLIC] = "public-0";
    process.env[SECRET] = "secret-0";
    try {
      // Before any render nothing imported the package: the generation takes the change in place.
      const early = await ui.boot();
      await expect(ui.apply(early.executor, [[SECRET, "secret-1"]])).resolves.toEqual({
        outcome: "in-place",
      });
      expect(await ui.render(early.executor)).toMatchObject({ label: "public-0/secret-1" });
      // Its Worker has now evaluated the package: each later change replaces the generation.
      await expect(ui.apply(early.executor, [[PUBLIC, "public-1"]])).resolves.toMatchObject(
        REPLACED,
      );
      expect(ui.instanceOf(early.executor)).not.toBe(early.instanceId);
      expect(await ui.render(early.executor)).toMatchObject({ label: "public-1/secret-1" });
      await expect(ui.apply(early.executor, [[SECRET, "secret-2"]])).resolves.toMatchObject(
        REPLACED,
      );
      const applied = await ui.render(early.executor);
      expect(applied).toMatchObject({ label: "public-1/secret-2" });
      // Cold: a generation booted under the new environment renders the same.
      const cold = await ui.boot();
      expect(await ui.render(cold.executor)).toEqual(applied);
    } finally {
      await ui.close();
    }
  }, 240_000);

  test("a UI module that replaced process.env refuses the update in its Worker: the generation is replaced and the next render reads the new value", async () => {
    const ui = await environmentUi(
      environmentPage(
        `process.env = { ...process.env };
const secretAtLoad = process.env.${SECRET} ?? "none";`,
        { secretload: "secretAtLoad", secretlive: `process.env.${SECRET} ?? "none"` },
      ),
    );
    process.env[PUBLIC] = "public-0";
    process.env[SECRET] = "secret-0";
    try {
      const warm = await ui.boot();
      expect(await ui.render(warm.executor)).toMatchObject({
        secretload: "secret-0",
        secretlive: "secret-0",
      });
      await expect(ui.apply(warm.executor, [[SECRET, "secret-1"]])).resolves.toMatchObject(
        REPLACED,
      );
      expect(ui.instanceOf(warm.executor)).not.toBe(warm.instanceId);
      expect(await ui.render(warm.executor)).toMatchObject({
        secretload: "secret-1",
        secretlive: "secret-1",
      });
    } finally {
      await ui.close();
    }
  }, 240_000);
});
