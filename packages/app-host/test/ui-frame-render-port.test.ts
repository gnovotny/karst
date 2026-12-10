import { rm } from "node:fs/promises";

import { afterEach, describe, expect, test } from "vitest";

import type { UiRenderReadCallV1 } from "@karst/client-compiler/ui-render";
import {
  UI_NATIVE_FRAME_ROOT_ID_V1,
  uiRouteLevelFrameAddressV1,
  uiRouteLevelFrameIdV1,
} from "@karst/atlas";
import type { PinnedVersion } from "../src/serving-state.js";
import { uiBootstrapHydrationFor } from "../src/ui-bootstrap.js";
import type { UiFrameRefreshRequestV1 } from "../src/ui-render-port.js";
import { createUiRenderWorkerPortV1 } from "../src/ui-render-worker-port.js";
import {
  installedHelmPackageRoot,
  openUiImage,
  uiArtifactCache,
  type OpenedUiImage,
} from "./ui-render-worker-support.js";

/** Markup without its server observation attributes, raw or JSON-escaped. */
const untagged = (markup: string): string => markup.replace(/ data-tro=\\?"[^"\\]*\\?"/gu, "");

const opened: OpenedUiImage[] = [];
afterEach(async () => {
  for (const image of opened.splice(0)) await image.close();
});

/** Equal sources compile once per file; every open still publishes, admits and activates its own image. */
const artifactFor = uiArtifactCache();

async function openImage(
  ...[sources, options = {}]: Parameters<typeof openUiImage>
): Promise<OpenedUiImage> {
  const artifact = await artifactFor(sources, options.s4 === true, options.helmRoot === true);
  return openUiImage(sources, { ...options, artifact });
}

async function frameRequest(
  overrides: Partial<UiFrameRefreshRequestV1> = {},
): Promise<UiFrameRefreshRequestV1> {
  const image = await openImage([
    {
      path: "app/main.tsx",
      source: "export default function App() { return <main>server</main>; }",
    },
  ]);
  opened.push(image);
  return {
    deliveryId: "delivery-1",
    releaseImageId: image.imageId,
    pinned: { releaseImageId: image.imageId } as PinnedVersion,
    uiPlan: image.selected.uiPlan!,
    url: "http://127.0.0.1:4100/",
    session: undefined,
    me: null,
    scope: null,
    acceptedHead: null,
    target: { kind: "entry" },
    frameId: "sc:live",
    version: 1,
    signal: new AbortController().signal,
    deadline: new AbortController().signal,
    emit: { record: async () => undefined },
    retainQueryBinding: () => undefined,
    ...overrides,
  };
}

const READ: UiRenderReadCallV1 = { serverReferenceId: "query-ref", args: [] };
const ANSWER = { status: 200, headers: [] as const, body: new Uint8Array() };

describe("whole-root Frame render parent boundary", () => {
  test("a client island retains Router context when its native slot renders after the server route", async () => {
    const image = await openImage(
      [
        {
          path: "app/main.tsx",
          source: `import { createRouter } from "@solidjs/router";
        import { Home } from "../src/home";
        const Router = createRouter({ routes: [{ path: "/", component: Home }] });
        export default function App() { return <Router>{(props) => props.children}</Router>; }`,
        },
        {
          path: "src/home.tsx",
          source: `import { Controls } from "./nav";
        export function Home() { return <main><h1>HOME</h1><Controls /></main>; }`,
        },
        {
          path: "src/nav.tsx",
          source: `import { createSignal } from "solid-js";
        import { useNavigate } from "@solidjs/router";
        export function Controls() { const navigate = useNavigate(); const [count, setCount] = createSignal(0);
          return <button onClick={() => navigate("/about")}>{count()}</button>; }`,
        },
      ],
      { s4: true },
    );
    opened.push(image);
    const plan = image.selected.uiPlan!;
    let html = "";
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: async () => ANSWER,
    });
    const initial = await port.render({
      attemptId: `pba1_${"a".repeat(32)}`,
      releaseImageId: image.imageId,
      pinned: { releaseImageId: image.imageId } as PinnedVersion,
      uiPlan: plan,
      url: "http://127.0.0.1:4100/",
      session: undefined,
      me: null,
      scope: null,
      hydration: uiBootstrapHydrationFor(plan),
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      emit: {
        shell: (part) => {
          html += part;
        },
        chunk: (part) => {
          html += part;
        },
      },
      retainQueryBinding: () => undefined,
    });
    expect(initial.kind).toBe("complete");
    expect(html).toContain("HOME");
    expect(html).toContain("<!--slot:");
    // A single authored route is a one-level chain, not levelled (`uiLevelledRouteChainV1`): whole-root shape.
    expect(html).toContain(`_hk=sc-${UI_NATIVE_FRAME_ROOT_ID_V1}-`);
  }, 120_000);
  test("the admitted mixed page renders a persistent native root and produces progressive refresh records in its Worker", async () => {
    const image = await openImage(
      [
        {
          path: "app/main.tsx",
          source: `import { Editor } from "./editor";
        export default function App() { return <main><p>SERVER_ONLY_SENTINEL</p><Editor label="draft" /></main>; }`,
        },
        {
          path: "app/editor.tsx",
          source: `import { createSignal } from "solid-js";
        export function Editor(props: { label: string }) { const [value] = createSignal(props.label); return <button>{value()}</button>; }`,
        },
      ],
      { s4: true },
    );
    opened.push(image);
    const plan = image.selected.uiPlan!;
    expect(plan.plan.entry.client).toBeNull();
    expect(plan.plan.slots).toHaveLength(1);
    expect(plan.plan.slots[0]?.inputs).toEqual([{ name: "label", channel: "string" }]);
    let html = "";
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: async () => ANSWER,
    });
    const initial = await port.render({
      attemptId: `pba1_${"a".repeat(32)}`,
      releaseImageId: image.imageId,
      pinned: { releaseImageId: image.imageId } as PinnedVersion,
      uiPlan: plan,
      url: "http://127.0.0.1:4100/",
      session: undefined,
      me: null,
      scope: null,
      hydration: uiBootstrapHydrationFor(plan),
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      emit: {
        shell: (part) => {
          html += part;
        },
        chunk: (part) => {
          html += part;
        },
      },
      retainQueryBinding: () => undefined,
    });
    expect(initial.kind).toBe("complete");
    // The generated entry root of an app without authored routes is a one-level chain: whole-root shape.
    expect(html).toContain(`data-fid="${UI_NATIVE_FRAME_ROOT_ID_V1}"`);
    expect(html).not.toContain(
      `data-fid="${uiRouteLevelFrameIdV1(plan.plan.routes!.find((route) => route.render === "server")!.routeId)}"`,
    );
    expect(html).toContain("<!--slot:");
    expect(html).toContain("SERVER_ONLY_SENTINEL");
    expect(html).toContain("draft");
    const records: unknown[] = [];
    const frame = await port.refreshFrame({
      deliveryId: "delivery-mixed-1",
      releaseImageId: image.imageId,
      pinned: { releaseImageId: image.imageId } as PinnedVersion,
      uiPlan: plan,
      url: "http://127.0.0.1:4100/",
      session: undefined,
      me: null,
      scope: null,
      acceptedHead: null,
      target: { kind: "entry" },
      frameId: UI_NATIVE_FRAME_ROOT_ID_V1,
      version: 1,
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      emit: {
        record: async (record) => {
          records.push(record);
        },
      },
      retainQueryBinding: () => undefined,
    });
    expect(frame).toEqual({ kind: "complete" });
    expect(records).toContainEqual({ type: "start", id: UI_NATIVE_FRAME_ROOT_ID_V1, version: 1 });
    expect(records.some((record) => JSON.stringify(record).includes("SERVER_ONLY_SENTINEL"))).toBe(
      true,
    );
  }, 120_000);

  test("an evidence table over its byte bound is dropped; the document and the region still render", async () => {
    const COUNT = 62_000;
    const image = await openImage(
      [
        {
          path: "app/main.tsx",
          source: `import { For } from "solid-js";
        import { Editor } from "./editor";
        import { Item } from "./item";
        const ITEMS = [${Array.from({ length: COUNT }, (_, n) => n).join(",")}];
        export default function App() {
          return <main><ul><For each={ITEMS} keyed={(n) => n}>{(n) => <Item n={n()} />}</For></ul><Editor label="draft" /></main>;
        }`,
        },
        {
          path: "app/item.tsx",
          source: `export function Item(props: { n: number }) { return <li>{props.n}</li>; }`,
        },
        {
          path: "app/editor.tsx",
          source: `import { createSignal } from "solid-js";
        export function Editor(props: { label: string }) { const [value] = createSignal(props.label); return <button>{value()}</button>; }`,
        },
      ],
      { s4: true },
    );
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: async () => ANSWER,
    });
    let html = "";
    const tables: unknown[] = [];
    const initial = await port.render({
      attemptId: `pba1_${"a".repeat(32)}`,
      releaseImageId: image.imageId,
      pinned: { releaseImageId: image.imageId } as PinnedVersion,
      uiPlan: plan,
      url: "http://127.0.0.1:4100/",
      session: undefined,
      me: null,
      scope: null,
      hydration: uiBootstrapHydrationFor(plan),
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      emit: {
        shell: (part, _facts, observation) => {
          html += part;
          if (observation !== undefined) tables.push(observation);
        },
        chunk: (part, observation) => {
          html += part;
          if (observation !== undefined) tables.push(observation);
        },
      },
      retainQueryBinding: () => undefined,
    });
    expect(initial.kind).toBe("complete");
    // Tracking is on (the rows are written), but their one table exceeds the bound and is not carried.
    expect(html).toContain(`<li data-tro="pba1_${"a".repeat(32)}.`);
    expect(html).toContain(`>${COUNT - 1}</li>`);
    expect(tables).toEqual([]);

    const records: unknown[] = [];
    const frame = await port.refreshFrame({
      deliveryId: "delivery-evidence-1",
      releaseImageId: image.imageId,
      pinned: { releaseImageId: image.imageId } as PinnedVersion,
      uiPlan: plan,
      url: "http://127.0.0.1:4100/",
      session: undefined,
      me: null,
      scope: null,
      acceptedHead: null,
      target: { kind: "entry" },
      frameId: UI_NATIVE_FRAME_ROOT_ID_V1,
      version: 1,
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      emit: {
        record: async (record, observation) => {
          records.push(record);
          if (observation !== undefined) tables.push(observation);
        },
      },
      retainQueryBinding: () => undefined,
    });
    expect(frame).toEqual({ kind: "complete" });
    expect(records.some((record) => JSON.stringify(record).includes(`>${COUNT - 1}</li>`))).toBe(
      true,
    );
    expect(tables).toEqual([]);
  }, 120_000);

  test("requires a bound target and awaits each native record and its query binding", async () => {
    const seen: unknown[] = [];
    const retained: string[] = [];
    let releaseRecord!: () => void;
    let recordStarted!: () => void;
    const recordHeld = new Promise<void>((resolve) => {
      releaseRecord = resolve;
    });
    const started = new Promise<void>((resolve) => {
      recordStarted = resolve;
    });
    let producerFinished = false;
    const port = createUiRenderWorkerPortV1({
      executor: {
        renderUi: async () => ({ kind: "cancelled" }),
        async renderUiFrame(_image, worker) {
          await worker.read(READ);
          await worker.onRecord({
            type: "snapshot",
            id: "sc:live",
            version: 1,
            html: "<main>new</main>",
          });
          producerFinished = true;
          return { kind: "complete" };
        },
      },
      read: async () => ANSWER,
      readFrame: async () => ({ ...ANSWER, bindingHandle: "binding-1" }),
    });
    const request = await frameRequest({
      emit: {
        record: async (record) => {
          seen.push(record);
          recordStarted();
          await recordHeld;
        },
      },
      retainQueryBinding: (handle) => {
        retained.push(handle);
      },
    });
    const pending = port.refreshFrame(request);
    await started;
    expect(retained).toEqual(["binding-1"]);
    expect(seen).toHaveLength(1);
    expect(producerFinished).toBe(false);
    releaseRecord();
    expect(await pending).toEqual({ kind: "complete" });
    expect(producerFinished).toBe(true);

    expect(
      await port.refreshFrame({
        ...request,
        target: {
          kind: "region",
          occurrence: {
            entryKey: "unknown",
            declarationSlot: "unknown",
            siteId: "unknown",
            kind: "site",
          },
        },
      }),
    ).toEqual({ kind: "refused", reason: "invalid-target" });
    expect(
      await port.refreshFrame({
        ...request,
        releaseImageId: "b3:wrong" as typeof request.releaseImageId,
      }),
    ).toEqual({ kind: "refused", reason: "image-binding" });
  }, 120_000);

  test("bounds a native record before emission and cancels an in-flight producer", async () => {
    const abort = new AbortController();
    const seen: unknown[] = [];
    let workerStopped!: (value: boolean) => void;
    const stopped = new Promise<boolean>((resolve) => {
      workerStopped = resolve;
    });
    const port = createUiRenderWorkerPortV1({
      executor: {
        renderUi: async () => ({ kind: "cancelled" }),
        async renderUiFrame(_image, worker) {
          try {
            await worker.onRecord({
              type: "snapshot",
              id: "sc:live",
              version: 1,
              html: "x".repeat(8 * 1024 * 1024),
            });
          } catch {
            workerStopped(worker.signal.aborted);
          }
          return { kind: "complete" };
        },
      },
      read: async () => ANSWER,
      readFrame: async () => ANSWER,
    });
    const request = await frameRequest({
      emit: {
        record: async (record) => {
          seen.push(record);
        },
      },
    });
    expect(await port.refreshFrame(request)).toEqual({ kind: "refused", reason: "record-limit" });
    expect(seen).toEqual([]);
    expect(await stopped).toBe(true);

    const waiting = createUiRenderWorkerPortV1({
      executor: {
        renderUi: async () => ({ kind: "cancelled" }),
        renderUiFrame: async (_image, worker) =>
          new Promise((resolve) => {
            worker.signal.addEventListener("abort", () => resolve({ kind: "cancelled" }), {
              once: true,
            });
          }),
      },
      read: async () => ANSWER,
      readFrame: async () => ANSWER,
    });
    const pending = waiting.refreshFrame({ ...request, signal: abort.signal });
    abort.abort();
    expect(await pending).toEqual({ kind: "cancelled" });
  }, 120_000);
});

/**
 * Nested server route levels under a pathless app shell, a level-owned island, a held
 * section and teardown/throw probes.
 */
const ROUTED = [
  {
    path: "app/main.tsx",
    source: `import { createRouter, useLocation, useParams, useSearchParams } from "@solidjs/router";
  import { Errored, Loading, createMemo, createSignal, onCleanup } from "solid-js";
  import { loadHeld } from "./load";
  export function Editor() { const [draft, setDraft] = createSignal("draft");
    return <button onClick={() => setDraft("changed")}>{draft()}</button>; }
  export function Project(props: { params: { id: string }; children?: unknown }) {
    const probe = globalThis as unknown as { s5Probe?: string };
    probe.s5Probe = (probe.s5Probe ?? "") + " project-ran " + props.params.id;
    const title = createMemo(async () => await loadHeld("project " + props.params.id));
    return <section><h1>project {props.params.id}</h1><Loading fallback={<i>wait</i>}><em>{title()}</em></Loading>
      <Editor /><div>{props.children}</div></section>; }
  export function Filter() {
    const params = useParams();
    const [search] = useSearchParams();
    const location = useLocation();
    return <p>filter {params.id} q {search.q} at {location.pathname}</p>; }
  export function Find() { const [search] = useSearchParams(); return <p>find {search.q}</p>; }

  function Held(props: { id: string }) {
    const probe = globalThis as unknown as { s5Probe?: string };
    const read = { state: "pending" };
    const value = createMemo(async () => {
      try { return await loadHeld(props.id); } catch (error) { read.state = "rejected"; throw error; }
    });
    onCleanup(() => { probe.s5Probe = (probe.s5Probe ?? "") + " held-" + read.state + " " + props.id; });
    return <p>held {value()}</p>; }
  function Boom(props: { id: string }) { if (props.id === "boom") throw new Error("authored boom"); return <i>calm</i>; }
  function Fallen(props: { id: string }) {
    const probe = globalThis as unknown as { s5Probe?: string };
    probe.s5Probe = (probe.s5Probe ?? "") + " fallback " + props.id;
    return <b>fallen</b>; }
  export function Tasks(props: { params: { id: string } }) {
    const probe = globalThis as unknown as { s5Probe?: string };
    onCleanup(() => { probe.s5Probe = (probe.s5Probe ?? "") + " cleanup " + props.params.id; });
    return <article><Errored fallback={<Fallen id={props.params.id} />}>
      <Loading fallback={<i>wait</i>}><Held id={props.params.id} /></Loading></Errored>
      <Boom id={props.params.id} /></article>; }
  export function Settings() {
    const probe = globalThis as unknown as { s5Probe?: string };
    return <p>probe [{probe.s5Probe}]</p>; }
  function Late(props: { id: string }) {
    const value = createMemo(async () => { const loaded = await loadHeld(props.id); throw new Error("late " + loaded); });
    return <p>late {value()}</p>; }
  export function Broken(props: { params: { id: string } }) {
    return <article><h2>broken head</h2><Loading fallback={<i>wait</i>}><Late id={props.params.id} /></Loading></article>; }
  export function Shell(props: { children?: unknown }) { return <div data-shell="">{props.children}</div>; }
  const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/projects/:id", component: Project, children: [
    { path: "/tasks", component: Tasks }, { path: "/settings", component: Settings }, { path: "/broken", component: Broken },
    { path: "/filter", component: Filter }, { path: "/find", component: Find, search: { "~standard": { version: 1, vendor: "karst-test",
      validate: (value: Record<string, unknown>) => typeof value.q === "string"
        ? { value: { q: value.q, exact: value.exact === "yes" } } : { issues: [{ message: "q is required" }] } } } },
  ] }] }] });
  export default function App() { return <Router>{(props) => props.children}</Router>; }`,
  },
  {
    path: "app/load.tsx",
    source: `"use server";
export async function loadHeld(id: string): Promise<string> { return "loaded " + id; }
`,
  },
];
/**
 * The render read of `loadHeld`: held until cancel for `hold` and `boom`, answered after the shell
 * for `later`, answered at once otherwise (a read that settles before the first flush is inline).
 */
const heldRead = async (_request: unknown, call: UiRenderReadCallV1) => {
  if (call.args[0] === "hold" || call.args[0] === "boom")
    return new Promise<never>(() => undefined);
  if (call.args[0] === "later") await new Promise((resolve) => setTimeout(resolve, 50));
  return {
    status: 200,
    headers: [["content-type", "application/json"]] as const,
    body: new TextEncoder().encode(JSON.stringify(`value ${String(call.args[0])}`)),
  };
};

describe("route-level Frame render", () => {
  test("renders one server level under its own address, rechecks its args and tears an aborted render down", async () => {
    const image = await openImage(ROUTED, { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const levelOf = (name: string) => {
      const slot = `app/main.tsx#${name}`;
      const site = plan.plan.sites.find((row) => row.server?.declarationSlot === slot)!.site;
      return plan.plan.routes!.find(
        (route) => JSON.stringify(route.component) === JSON.stringify(site),
      )!;
    };
    const [project, tasks, settings] = [levelOf("Project"), levelOf("Tasks"), levelOf("Settings")];
    expect([project.render, tasks.render, settings.render]).toEqual(["server", "server", "server"]);
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: heldRead,
    });
    const render = (
      routeId: string,
      id: string,
      path: string,
      overrides: Partial<UiFrameRefreshRequestV1> = {},
    ) => {
      const target = { kind: "route-level" as const, routeId, params: { id } };
      const records: unknown[] = [];
      const frameId = uiRouteLevelFrameAddressV1({
        frameId: uiRouteLevelFrameIdV1(routeId),
        params: target.params,
      });
      const outcome = port.refreshFrame({
        deliveryId: `level-${routeId}-${id}`,
        releaseImageId: image.imageId,
        pinned: { releaseImageId: image.imageId } as PinnedVersion,
        uiPlan: plan,
        url: `http://127.0.0.1:4100/projects/${id}/${path}`,
        session: undefined,
        me: null,
        scope: null,
        acceptedHead: null,
        target,
        frameId,
        version: 1,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          record: async (record) => {
            records.push(record);
          },
        },
        retainQueryBinding: () => undefined,
        ...overrides,
      });
      return { outcome, records, frameId };
    };

    const layout = render(project.routeId, "7", "tasks");
    expect(await layout.outcome).toEqual({ kind: "complete" });
    expect(layout.records[0]).toEqual({ type: "start", id: layout.frameId, version: 1 });
    expect(
      layout.records.every((record) => (record as { id?: unknown }).id === layout.frameId),
    ).toBe(true);
    const html = untagged(JSON.stringify(layout.records));
    expect(html).toContain("<section><h1>project");
    expect(html).toContain("-->7<!--");
    // The level's island crosses as a native slot; the child level fills the `children` outlet slot.
    expect(html).toContain("<!--slot:children:start-->");

    // The level args are the host's; the image's own Router rechecks them against the URL.
    expect(
      await render(project.routeId, "8", "tasks", { url: "http://127.0.0.1:4100/projects/7/tasks" })
        .outcome,
    ).toEqual({ kind: "refused", reason: "invalid-target" });
    expect(
      await render(project.routeId, "7", "tasks", { frameId: UI_NATIVE_FRAME_ROOT_ID_V1 }).outcome,
    ).toEqual({ kind: "refused", reason: "invalid-frame" });
    expect(await render(settings.routeId, "7", "tasks").outcome).toEqual({
      kind: "refused",
      reason: "invalid-target",
    });

    // A held section keeps the level open; the host abort reaches the native render in the Worker,
    // which abandons it and disposes its owners: the authored cleanup runs there.
    const abort = new AbortController();
    const held = render(tasks.routeId, "hold", "tasks", { signal: abort.signal });
    await expect.poll(() => held.records.length).toBeGreaterThan(0);
    expect(JSON.stringify(held.records)).not.toContain("cleanup");
    // The held level occupies no render lane: another level renders to completion in the same
    // Worker meanwhile.
    const sibling = render(settings.routeId, "7", "settings");
    expect(await sibling.outcome).toEqual({ kind: "complete" });
    abort.abort();
    expect(await held.outcome).toEqual({ kind: "cancelled" });
    const probed = async () => {
      const probe = render(settings.routeId, "7", "settings");
      expect(await probe.outcome).toEqual({ kind: "complete" });
      return JSON.stringify(probe.records);
    };
    await expect.poll(probed).toContain("cleanup hold");
    // The abort itself disposed the render: its owners were cleaned up while the held read was
    // still pending, not after the read's rejection let the render run to its end.
    expect(await probed()).toContain("held-pending hold");
    expect(await probed()).not.toContain("held-rejected hold");
  }, 120_000);

  test("a level renders inside the image's Router at the destination URL; no other level's component or read runs", async () => {
    const image = await openImage(ROUTED, { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const levelOf = (name: string) => {
      const site = plan.plan.sites.find(
        (row) => row.server?.declarationSlot === `app/main.tsx#${name}`,
      )!.site;
      return plan.plan.routes!.find(
        (route) => JSON.stringify(route.component) === JSON.stringify(site),
      )!;
    };
    const [project, filter, settings] = [
      levelOf("Project"),
      levelOf("Filter"),
      levelOf("Settings"),
    ];
    expect([project.render, filter.render]).toEqual(["server", "server"]);
    const reads: unknown[] = [];
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: async (request, call) => {
        reads.push(call.args[0]);
        return heldRead(request, call);
      },
    });
    const render = async (routeId: string, id: string, url: string) => {
      const params = { id };
      const records: unknown[] = [];
      const outcome = await port.refreshFrame({
        deliveryId: `router-${routeId}-${id}`,
        releaseImageId: image.imageId,
        pinned: { releaseImageId: image.imageId } as PinnedVersion,
        uiPlan: plan,
        url,
        session: undefined,
        me: null,
        scope: null,
        acceptedHead: null,
        target: { kind: "route-level", routeId, params },
        frameId: uiRouteLevelFrameAddressV1({ frameId: uiRouteLevelFrameIdV1(routeId), params }),
        version: 1,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          record: async (record) => {
            records.push(record);
          },
        },
        retainQueryBinding: () => undefined,
      });
      return { outcome, html: untagged(JSON.stringify(records)) };
    };

    // Router hooks read the destination: the level's params, its search string and its location.
    const leaf = await render(
      filter.routeId,
      "42",
      "http://127.0.0.1:4100/projects/42/filter?q=needle",
    );
    expect(leaf.outcome).toEqual({ kind: "complete" });
    expect(leaf.html).toContain("<p>filter <!--$-->42<!--/--> q <!--$-->needle<!--/-->");
    expect(leaf.html).toContain("/projects/42/filter");
    // The ancestor layout is a pass-through: its authored component and its read never ran.
    expect(leaf.html).not.toContain("<section>");
    expect(reads).toEqual([]);
    const probe = await render(settings.routeId, "7", "http://127.0.0.1:4100/projects/7/settings");
    expect(probe.outcome).toEqual({ kind: "complete" });
    expect(probe.html).not.toContain("project-ran 42");

    // The ancestor's own level runs its component and read; the matched child renders nothing.
    const layout = await render(
      project.routeId,
      "42",
      "http://127.0.0.1:4100/projects/42/filter?q=needle",
    );
    expect(layout.outcome).toEqual({ kind: "complete" });
    expect(reads).toEqual(["project 42"]);
    expect(layout.html).toContain("value project 42");
    expect(layout.html).not.toContain("filter");
  }, 120_000);

  test("a search-declaring level takes the image schema's validated output as its args, rechecked at render", async () => {
    const image = await openImage(ROUTED, { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const site = plan.plan.sites.find(
      (row) => row.server?.declarationSlot === "app/main.tsx#Find",
    )!;
    const find = plan.plan.routes!.find(
      (route) => JSON.stringify(route.component) === JSON.stringify(site.site),
    )!;
    expect([find.render, find.search]).toEqual(["server", true]);
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: heldRead,
    });
    const base = {
      releaseImageId: image.imageId,
      pinned: { releaseImageId: image.imageId } as PinnedVersion,
      uiPlan: plan,
    };
    const url = "http://127.0.0.1:4100/projects/7/find?q=needle&exact=yes&other=1";
    expect(await port.levelSearch!({ ...base, url, routeIds: [find.routeId] })).toEqual({
      [find.routeId]: { exact: true, q: "needle" },
    });
    // Schema issues leave the raw query, as Router does; a level without a schema has no search.
    expect(
      await port.levelSearch!({
        ...base,
        url: "http://127.0.0.1:4100/projects/7/find?tag=a&tag=b",
        routeIds: [find.routeId],
      }),
    ).toEqual({ [find.routeId]: { tag: ["a", "b"] } });
    expect(
      await port.levelSearch!({
        ...base,
        url,
        routeIds: [plan.plan.routes!.find((route) => !route.search)!.routeId],
      }),
    ).toBeUndefined();

    const render = (search: unknown, at = url) => {
      const params = { id: "7" };
      const records: unknown[] = [];
      const outcome = port.refreshFrame({
        ...base,
        deliveryId: "find",
        url: at,
        session: undefined,
        me: null,
        scope: null,
        acceptedHead: null,
        target: { kind: "route-level", routeId: find.routeId, params, search: search as never },
        frameId: uiRouteLevelFrameAddressV1({
          frameId: uiRouteLevelFrameIdV1(find.routeId),
          params,
          search,
        }),
        version: 1,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          record: async (record) => {
            records.push(record);
          },
        },
        retainQueryBinding: () => undefined,
      });
      return { outcome, records };
    };
    const found = render({ exact: true, q: "needle" });
    expect(await found.outcome).toEqual({ kind: "complete" });
    expect(JSON.stringify(found.records)).toContain("needle");
    // Args that are not this URL's validated search never render.
    expect(await render({ exact: false, q: "needle" }).outcome).toEqual({
      kind: "refused",
      reason: "invalid-target",
    });
    expect(
      await render({ exact: true, q: "needle" }, "http://127.0.0.1:4100/projects/7/find?q=other")
        .outcome,
    ).toEqual({ kind: "refused", reason: "invalid-target" });
  }, 120_000);

  test("a levelled document renders one native Frame per server level and no root Frame", async () => {
    const image = await openImage(ROUTED, { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const levelOf = (name: string) => {
      const site = plan.plan.sites.find(
        (row) => row.server?.declarationSlot === `app/main.tsx#${name}`,
      )!.site;
      return plan.plan.routes!.find(
        (route) => JSON.stringify(route.component) === JSON.stringify(site),
      )!;
    };
    const [shell, project, tasks] = [levelOf("Shell"), levelOf("Project"), levelOf("Tasks")];
    // The pathless app shell is an ordinary server level: Router's "" path, no segment, no params.
    expect([shell.render, shell.params]).toEqual(["server", []]);
    expect(project.params).toEqual(["id"]);
    const reads: unknown[] = [];
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      readFrame: heldRead,
      read: async (request, call) => {
        reads.push(call.args[0]);
        return heldRead(request, call);
      },
    });
    let html = "";
    const document = await port.render({
      attemptId: `pba1_${"c".repeat(32)}`,
      releaseImageId: image.imageId,
      pinned: { releaseImageId: image.imageId } as PinnedVersion,
      uiPlan: plan,
      url: "http://127.0.0.1:4100/projects/7/tasks",
      session: undefined,
      me: null,
      scope: null,
      hydration: uiBootstrapHydrationFor(plan),
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      emit: {
        shell: (part) => {
          html += part;
        },
        chunk: (part) => {
          html += part;
        },
      },
      retainQueryBinding: () => undefined,
    });
    expect(document.kind).toBe("complete");
    const boundary = (id: string) =>
      html.split(`<solid-frame data-fid="${id}" style="display:contents">`).length - 1;
    expect(boundary(uiRouteLevelFrameIdV1(shell.routeId))).toBe(1);
    expect(boundary(uiRouteLevelFrameIdV1(project.routeId))).toBe(1);
    expect(boundary(uiRouteLevelFrameIdV1(tasks.routeId))).toBe(1);
    expect(html).not.toContain(`data-fid="${UI_NATIVE_FRAME_ROOT_ID_V1}"`);
    // The child level renders inside its parent level's `children` slot; each level's island
    // crosses as that level's own native slot.
    const shellAt = html.indexOf(`data-fid="${uiRouteLevelFrameIdV1(shell.routeId)}"`);
    expect(html.indexOf("<div data-shell", shellAt)).toBeGreaterThan(shellAt);
    const projectAt = html.indexOf(`data-fid="${uiRouteLevelFrameIdV1(project.routeId)}"`);
    expect(projectAt).toBeGreaterThan(html.indexOf("<!--slot:children:start-->", shellAt));
    const childrenAt = html.indexOf("<!--slot:children:start-->", projectAt);
    expect(childrenAt).toBeGreaterThan(projectAt);
    expect(html.indexOf(`data-fid="${uiRouteLevelFrameIdV1(tasks.routeId)}"`)).toBeGreaterThan(
      childrenAt,
    );
    expect(html).toContain(`_hk=sc-${uiRouteLevelFrameIdV1(project.routeId)}-`);
    // Each level read through its own level Router, as a later delivery of it does.
    expect([...reads].sort()).toEqual(["7", "project 7"]);

    // A later delivery of the same level renders under the address whose frame function is that
    // boundary's `data-fid`.
    const params = { id: "7" };
    const address = uiRouteLevelFrameAddressV1({
      frameId: uiRouteLevelFrameIdV1(tasks.routeId),
      params,
    });
    expect(address.startsWith(`${uiRouteLevelFrameIdV1(tasks.routeId)}:`)).toBe(true);
    const records: unknown[] = [];
    expect(
      await port.refreshFrame({
        deliveryId: "after-bootstrap",
        releaseImageId: image.imageId,
        pinned: { releaseImageId: image.imageId } as PinnedVersion,
        uiPlan: plan,
        url: "http://127.0.0.1:4100/projects/7/tasks",
        session: undefined,
        me: null,
        scope: null,
        acceptedHead: null,
        target: { kind: "route-level", routeId: tasks.routeId, params },
        frameId: address,
        version: 1,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          record: async (record) => {
            records.push(record);
          },
        },
        retainQueryBinding: () => undefined,
      }),
    ).toEqual({ kind: "complete" });
    expect(records[0]).toEqual({ type: "start", id: address, version: 1 });

    // The pathless shell's own later delivery: empty args, rechecked by the image's Router.
    const shellAddress = uiRouteLevelFrameAddressV1({
      frameId: uiRouteLevelFrameIdV1(shell.routeId),
      params: {},
    });
    const shellRecords: unknown[] = [];
    expect(
      await port.refreshFrame({
        deliveryId: "shell-level",
        releaseImageId: image.imageId,
        pinned: { releaseImageId: image.imageId } as PinnedVersion,
        uiPlan: plan,
        url: "http://127.0.0.1:4100/projects/7/settings",
        session: undefined,
        me: null,
        scope: null,
        acceptedHead: null,
        target: { kind: "route-level", routeId: shell.routeId, params: {} },
        frameId: shellAddress,
        version: 1,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          record: async (record) => {
            shellRecords.push(record);
          },
        },
        retainQueryBinding: () => undefined,
      }),
    ).toEqual({ kind: "complete" });
    expect(JSON.stringify(shellRecords)).toContain("<div data-shell");
    expect(JSON.stringify(shellRecords)).toContain("<!--slot:children:start-->");
    expect(JSON.stringify(shellRecords)).not.toContain("<section>");
  }, 120_000);

  test("under the generated Helm root a levelled document and its level deliveries route through the wrapped Router", async () => {
    // The root wraps the entry, which renders the authored Router, and the renderer routes
    // with the entry the server root names. Without it the document would complete unrouted.
    const packages = await installedHelmPackageRoot();
    try {
      const image = await openImage(ROUTED, {
        s4: true,
        helmRoot: true,
        releasePackages: packages,
      });
      opened.push(image);
      const plan = image.selected.uiPlan!;
      expect(image.compiled.plan.entry.server.declarationSlot).toMatch(/#host-helm-root$/u);
      const levelOf = (name: string) => {
        const site = plan.plan.sites.find(
          (row) => row.server?.declarationSlot === `app/main.tsx#${name}`,
        )!.site;
        return plan.plan.routes!.find(
          (route) => JSON.stringify(route.component) === JSON.stringify(site),
        )!;
      };
      const [shell, project, tasks] = [levelOf("Shell"), levelOf("Project"), levelOf("Tasks")];
      const port = createUiRenderWorkerPortV1({
        executor: image.executor,
        readFrame: heldRead,
        read: heldRead,
      });
      let html = "";
      const document = await port.render({
        attemptId: `pba1_${"d".repeat(32)}`,
        releaseImageId: image.imageId,
        pinned: { releaseImageId: image.imageId } as PinnedVersion,
        uiPlan: plan,
        url: "http://127.0.0.1:4100/projects/7/tasks",
        session: undefined,
        me: null,
        scope: null,
        hydration: uiBootstrapHydrationFor(plan),
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          shell: (part) => {
            html += part;
          },
          chunk: (part) => {
            html += part;
          },
        },
        retainQueryBinding: () => undefined,
      });
      expect(document.kind).toBe("complete");
      for (const level of [shell, project, tasks])
        expect(html).toContain(`data-fid="${uiRouteLevelFrameIdV1(level.routeId)}"`);
      expect(html).not.toContain(`data-fid="${UI_NATIVE_FRAME_ROOT_ID_V1}"`);
      const params = { id: "7" };
      const address = uiRouteLevelFrameAddressV1({
        frameId: uiRouteLevelFrameIdV1(tasks.routeId),
        params,
      });
      const records: unknown[] = [];
      expect(
        await port.refreshFrame({
          deliveryId: "rooted-level",
          releaseImageId: image.imageId,
          pinned: { releaseImageId: image.imageId } as PinnedVersion,
          uiPlan: plan,
          url: "http://127.0.0.1:4100/projects/7/tasks",
          session: undefined,
          me: null,
          scope: null,
          acceptedHead: null,
          target: { kind: "route-level", routeId: tasks.routeId, params },
          frameId: address,
          version: 1,
          signal: new AbortController().signal,
          deadline: new AbortController().signal,
          emit: {
            record: async (record) => {
              records.push(record);
            },
          },
          retainQueryBinding: () => undefined,
        }),
      ).toEqual({ kind: "complete" });
      expect(records[0]).toEqual({ type: "start", id: address, version: 1 });
    } finally {
      await rm(packages, { recursive: true, force: true });
    }
  }, 240_000);

  test("arrow-const route components render as levelled server levels (#995)", async () => {
    const source = ROUTED[0]!.source
      .replace(
        `export function Shell(props: { children?: unknown }) { return <div data-shell="">{props.children}</div>; }`,
        `export const Shell = (props: { children?: unknown }) => <div data-shell="">{props.children}</div>;`,
      )
      .replace(`export function Settings() {`, `export const Settings = () => {`)
      .replace(
        `return <p>probe [{probe.s5Probe}]</p>; }`,
        `return <p>probe [{probe.s5Probe}]</p>; };`,
      );
    expect(source).toContain("export const Shell = (");
    expect(source).toContain("export const Settings = () => {");
    expect(source).toContain("[{probe.s5Probe}]</p>; };");
    const image = await openImage([{ ...ROUTED[0]!, source }, ROUTED[1]!], { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const levelOf = (name: string) => {
      const site = plan.plan.sites.find(
        (row) => row.server?.declarationSlot === `app/main.tsx#${name}`,
      )!.site;
      return plan.plan.routes!.find(
        (route) => JSON.stringify(route.component) === JSON.stringify(site),
      )!;
    };
    const [shell, project, settings] = [levelOf("Shell"), levelOf("Project"), levelOf("Settings")];
    expect([shell.render, project.render, settings.render]).toEqual(["server", "server", "server"]);
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      readFrame: heldRead,
      read: heldRead,
    });
    let html = "";
    const document = await port.render({
      attemptId: `pba1_${"d".repeat(32)}`,
      releaseImageId: image.imageId,
      pinned: { releaseImageId: image.imageId } as PinnedVersion,
      uiPlan: plan,
      url: "http://127.0.0.1:4100/projects/7/settings",
      session: undefined,
      me: null,
      scope: null,
      hydration: uiBootstrapHydrationFor(plan),
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      emit: {
        shell: (part) => {
          html += part;
        },
        chunk: (part) => {
          html += part;
        },
      },
      retainQueryBinding: () => undefined,
    });
    expect(document.kind).toBe("complete");
    for (const level of [shell, project, settings]) {
      expect(
        html.split(`<solid-frame data-fid="${uiRouteLevelFrameIdV1(level.routeId)}"`),
      ).toHaveLength(2);
    }
    expect(html).not.toContain(`data-fid="${UI_NATIVE_FRAME_ROOT_ID_V1}"`);
    expect(html).toContain("<div data-shell");
    expect(html).toContain("probe [");
  }, 120_000);

  test("a project with authored matchFilters renders whole-root documents, matched by the image's own Router", async () => {
    // `/numbered/:n` is filtered beside the catch-all `/*rest`. For `/projects/7/numbered/abc` the
    // image's Router picks the catch-all; a Router over the sealed tree (the browser's levelled
    // Router) would pick `numbered/:n`. No document of the project is levelled.
    const source = ROUTED[0]!.source
      .replace(
        "const Router = createRouter",
        "export function Numbered() { return <p>numbered</p>; }\n" +
          "  export function Rest() { return <p>rest page</p>; }\n  const Router = createRouter",
      )
      .replace(
        `{ path: "/settings", component: Settings },`,
        `{ path: "/settings", component: Settings },
    { path: "/numbered/:n", component: Numbered, matchFilters: { n: ["12", "13"] } }, { path: "/*rest", component: Rest },`,
      );
    expect(source).not.toBe(ROUTED[0]!.source);
    const image = await openImage([{ ...ROUTED[0]!, source }, ROUTED[1]!], { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    expect(plan.plan.routes!.filter((route) => route.matchFilters === true)).toHaveLength(1);
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      readFrame: heldRead,
      read: heldRead,
    });
    const documentAt = async (path: string, attempt: string) => {
      let html = "";
      const document = await port.render({
        attemptId: `pba1_${attempt.repeat(32)}`,
        releaseImageId: image.imageId,
        pinned: { releaseImageId: image.imageId } as PinnedVersion,
        uiPlan: plan,
        url: `http://127.0.0.1:4100${path}`,
        session: undefined,
        me: null,
        scope: null,
        hydration: uiBootstrapHydrationFor(plan),
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          shell: (part) => {
            html += part;
          },
          chunk: (part) => {
            html += part;
          },
        },
        retainQueryBinding: () => undefined,
      });
      expect(document.kind).toBe("complete");
      return untagged(html);
    };
    const rest = await documentAt("/projects/7/numbered/abc", "e");
    expect(rest).toContain("rest page");
    expect(rest).not.toContain("<p>numbered</p>");
    expect(await documentAt("/projects/7/numbered/12", "f")).toContain("<p>numbered</p>");
    // Also a route whose chain has no filtered level: one root Frame, no level boundary.
    for (const html of [rest, await documentAt("/projects/7/settings", "a")]) {
      expect(html.split(`data-fid="${UI_NATIVE_FRAME_ROOT_ID_V1}"`)).toHaveLength(2);
      expect(html).not.toContain(`data-fid="trr1_`);
    }
    await image.executor.disposeVersion(image.imageId);
    expect(
      await image.executor.levelSearchUi(image.imageId, {
        url: "http://127.0.0.1:4100/projects/7/numbered/abc",
        routeIds: [],
      }),
    ).toBeUndefined();
  }, 120_000);

  test("a levelled document runs a server level's authored preload once", async () => {
    const source = ROUTED[0]!.source.replace(
      `{ path: "/projects/:id", component: Project, children: [`,
      `{ path: "/projects/:id", component: Project, preload: ({ params }: { params: { id: string } }) => {
        const probe = globalThis as unknown as { s5Probe?: string };
        probe.s5Probe = (probe.s5Probe ?? "") + " preload " + params.id; }, children: [`,
    );
    expect(source).not.toBe(ROUTED[0]!.source);
    const image = await openImage([{ ...ROUTED[0]!, source }, ROUTED[1]!], { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      readFrame: heldRead,
      read: heldRead,
    });
    let html = "";
    const document = await port.render({
      attemptId: `pba1_${"d".repeat(32)}`,
      releaseImageId: image.imageId,
      pinned: { releaseImageId: image.imageId } as PinnedVersion,
      uiPlan: plan,
      url: "http://127.0.0.1:4100/projects/7/settings",
      session: undefined,
      me: null,
      scope: null,
      hydration: uiBootstrapHydrationFor(plan),
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      emit: {
        shell: (part) => {
          html += part;
        },
        chunk: (part) => {
          html += part;
        },
      },
      retainQueryBinding: () => undefined,
    });
    expect(document.kind).toBe("complete");
    // The settings level prints the probe after its ancestor level rendered: one preload, one render.
    const probe = /probe(?:&#32;| )\[(?:<!--\$-->)?([^<\]]*)/u.exec(html)?.[1];
    expect(probe?.match(/preload 7/gu)).toHaveLength(1);
    expect(probe).toContain("project-ran 7");
  }, 120_000);

  test("each level error decision follows its own report: a coded error escaping after an authored catch stays worker-failed", async () => {
    // Solid reports an error object once. `coded` is reported where the first authored <Errored>
    // catches it; the uncoded error the second one catches is the latest report when the same
    // `coded` object escapes the level unreported (a hole resolves after both boundaries). The
    // decision must follow the error in hand.
    const source = ROUTED[0]!.source
      .replace(
        "const Router = createRouter",
        `function Throw(props: { error: object }) { throw props.error; }
  export function Coded() {
    const coded = { code: "KST_UI_PLAN_INVALID", message: "coded" };
    return <article><Errored fallback={<i>first</i>}><Throw error={coded} /></Errored>
      <Errored fallback={<i>second</i>}><Throw error={{ message: "uncoded" }} /></Errored>
      {() => <Throw error={coded} />}</article>; }
  export function Handled() {
    return <article><Errored fallback={<i>handled</i>}><Throw error={{ message: "uncoded" }} /></Errored><p>after</p></article>; }
  function Early() {
    const value = createMemo(async () => { throw new Error("early"); });
    return <p>early {value()}</p>; }
  export function EarlyLevel() {
    return <article><h2>early head</h2><Loading fallback={<i>wait</i>}><Early /></Loading></article>; }
  const Router = createRouter`,
      )
      .replace(
        `{ path: "/settings", component: Settings },`,
        `{ path: "/settings", component: Settings },
    { path: "/coded", component: Coded }, { path: "/handled", component: Handled }, { path: "/early", component: EarlyLevel },`,
      );
    expect(source).not.toBe(ROUTED[0]!.source);
    const image = await openImage([{ ...ROUTED[0]!, source }, ROUTED[1]!], { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const levelOf = (name: string) => {
      const site = plan.plan.sites.find(
        (row) => row.server?.declarationSlot === `app/main.tsx#${name}`,
      )!.site;
      return plan.plan.routes!.find(
        (route) => JSON.stringify(route.component) === JSON.stringify(site),
      )!;
    };
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: heldRead,
    });
    const render = async (name: string, path: string) => {
      const level = levelOf(name);
      expect([
        level.render,
        plan.plan.sites.find((row) => JSON.stringify(row.site) === JSON.stringify(level.component))
          ?.reasons,
      ]).toEqual(["server", []]);
      const params = { id: "7" };
      const records: Array<Record<string, unknown>> = [];
      const frameId = uiRouteLevelFrameAddressV1({
        frameId: uiRouteLevelFrameIdV1(level.routeId),
        params,
      });
      const outcome = await port.refreshFrame({
        deliveryId: `coded-${name}`,
        releaseImageId: image.imageId,
        pinned: { releaseImageId: image.imageId } as PinnedVersion,
        uiPlan: plan,
        url: `http://127.0.0.1:4100/projects/7/${path}`,
        session: undefined,
        me: null,
        scope: null,
        acceptedHead: null,
        target: { kind: "route-level", routeId: level.routeId, params },
        frameId,
        version: 1,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          record: async (record) => {
            records.push(record as Record<string, unknown>);
          },
        },
        retainQueryBinding: () => undefined,
      });
      return { outcome, records };
    };
    expect((await render("Coded", "coded")).outcome).toEqual({
      kind: "refused",
      reason: "worker-failed",
    });
    // An error an authored <Errored> handled is its fallback markup, never the level's error.
    const handled = await render("Handled", "handled");
    expect(handled.outcome).toEqual({ kind: "complete" });
    expect(JSON.stringify(handled.records)).not.toContain('":error"');
    expect(JSON.stringify(handled.records)).toContain("handled");
    // A section that fails before the first flush surfaces as a hole sweep's record with no report
    // of its own; the section's report just before it explains it: authored error UI.
    const early = await render("EarlyLevel", "early");
    expect(early.outcome).toEqual({ kind: "complete" });
    expect(early.records.slice(-2).map((record) => Object.keys(record.r as object))).toEqual([
      [":error"],
      [":complete"],
    ]);
  }, 120_000);

  test("distinct leaves using the same component are distinct levels with their own address and render", async () => {
    const source = ROUTED[0]!.source
      .replace(
        "const Router = createRouter",
        `export function Shared(props: { params: { id: string } }) {
    const location = useLocation();
    return <article><h3>shared {props.params.id} at {location.pathname}</h3><Editor /></article>; }
  const Router = createRouter`,
      )
      .replace(
        `{ path: "/settings", component: Settings },`,
        `{ path: "/settings", component: Settings },
    { path: "/alpha", component: Shared }, { path: "/beta", component: Shared },`,
      );
    expect(source).not.toBe(ROUTED[0]!.source);
    const image = await openImage([{ ...ROUTED[0]!, source }, ROUTED[1]!], { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const site = plan.plan.sites.find(
      (row) => row.server?.declarationSlot === "app/main.tsx#Shared",
    )!.site;
    const shared = plan.plan.routes!.filter(
      (route) => JSON.stringify(route.component) === JSON.stringify(site),
    );
    // Two route sites, one component: two levels with the same server closure (its island slot).
    expect(shared).toHaveLength(2);
    expect(shared.map((route) => route.render)).toEqual(["server", "server"]);
    expect(shared[0]!.slots).toHaveLength(1);
    expect(shared[1]!.slots).toEqual(shared[0]!.slots);
    const [first, second] = shared;
    expect(first!.routeId).not.toBe(second!.routeId);
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: heldRead,
    });
    const render = async (routeId: string, url: string) => {
      const params = { id: "7" };
      const records: unknown[] = [];
      const frameId = uiRouteLevelFrameAddressV1({
        frameId: uiRouteLevelFrameIdV1(routeId),
        params,
      });
      const outcome = await port.refreshFrame({
        deliveryId: `shared-${routeId.length}`,
        releaseImageId: image.imageId,
        pinned: { releaseImageId: image.imageId } as PinnedVersion,
        uiPlan: plan,
        url,
        session: undefined,
        me: null,
        scope: null,
        acceptedHead: null,
        target: { kind: "route-level", routeId, params },
        frameId,
        version: 1,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          record: async (record) => {
            records.push(record);
          },
        },
        retainQueryBinding: () => undefined,
      });
      return { outcome, frameId, records, html: JSON.stringify(records) };
    };
    // Each route's own match decides which level renders: which of the two is `/alpha` is Router's.
    const alphaUrl = "http://127.0.0.1:4100/projects/7/alpha";
    const betaUrl = "http://127.0.0.1:4100/projects/7/beta";
    const [a1, a2] = [
      await render(first!.routeId, alphaUrl),
      await render(second!.routeId, alphaUrl),
    ];
    const alpha =
      a1.outcome.kind === "complete"
        ? { level: first!, render: a1 }
        : { level: second!, render: a2 };
    const beta = alpha.level === first ? second! : first!;
    // The other route's level at this URL is not a destination level: refused, never rendered.
    expect([a1.outcome, a2.outcome]).toContainEqual({ kind: "refused", reason: "invalid-target" });
    expect(alpha.render.outcome).toEqual({ kind: "complete" });
    expect(alpha.render.html).toContain("/projects/7/alpha");
    const betaRender = await render(beta.routeId, betaUrl);
    expect(betaRender.outcome).toEqual({ kind: "complete" });
    expect(betaRender.html).toContain("/projects/7/beta");
    // Identity is the route, never the component: distinct Frame addresses and records.
    expect(betaRender.frameId).not.toBe(alpha.render.frameId);
    expect(
      betaRender.records.every((record) => (record as { id?: unknown }).id === betaRender.frameId),
    ).toBe(true);
    expect(await render(alpha.level.routeId, betaUrl)).toMatchObject({
      outcome: { kind: "refused", reason: "invalid-target" },
    });

    // The levelled document of `/beta` carries beta's level boundary only.
    let html = "";
    const document = await port.render({
      attemptId: `pba1_${"b".repeat(32)}`,
      releaseImageId: image.imageId,
      pinned: { releaseImageId: image.imageId } as PinnedVersion,
      uiPlan: plan,
      url: betaUrl,
      session: undefined,
      me: null,
      scope: null,
      hydration: uiBootstrapHydrationFor(plan),
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      emit: {
        shell: (part) => {
          html += part;
        },
        chunk: (part) => {
          html += part;
        },
      },
      retainQueryBinding: () => undefined,
    });
    expect(document.kind).toBe("complete");
    expect(html.split(`data-fid="${uiRouteLevelFrameIdV1(beta.routeId)}"`)).toHaveLength(2);
    expect(html).not.toContain(`data-fid="${uiRouteLevelFrameIdV1(alpha.level.routeId)}"`);
  }, 120_000);

  test("a server level never reads an authored provider across a cut; Router context matches the document", async () => {
    // Authored context providers and consumers are client placements: a module-level
    // `createContext` places every component whose module initialization reaches it, and a server
    // component connected to a consumer through JSX coarsens to client (context scope). The only
    // context a server level reads is Router's, which its level Router provides at the destination.
    // Importing `./theme` places every component of this module on the client. `Shell` moves to its
    // own module and stays a server level, so every leaf chain is levelled; a leaf chain without a
    // server level would hydrate the whole page instead (seal-time route-body rule).
    const shellSource = `export function Shell(props: { children?: unknown }) { return <div data-shell="">{props.children}</div>; }`;
    const source = ROUTED[0]!.source
      .replace(
        `import { loadHeld } from "./load";`,
        `import { loadHeld } from "./load";
  import { Themed, ThemeReader, Badged } from "./theme";
  import { Plain } from "./plain";
  import { Shell } from "./shell";`,
      )
      .replace(`  ${shellSource}\n`, "")
      .replace(
        `{ path: "/settings", component: Settings },`,
        `{ path: "/settings", component: Settings },
    { path: "/themed", component: Themed, children: [{ path: "/reader", component: ThemeReader },
      { path: "/badged", component: Badged }, { path: "/plain", component: Plain }] },`,
      );
    expect(source).not.toBe(ROUTED[0]!.source);
    const theme = {
      path: "app/theme.tsx",
      source: `import { createContext, useContext } from "solid-js";
  const Theme = createContext("light");
  export function Themed(props: { children?: unknown }) { return <Theme value="dark"><div data-themed="">{props.children}</div></Theme>; }
  export function ThemeReader() { const theme = useContext(Theme); return <p>theme {theme}</p>; }
  function ThemeBadge() { const theme = useContext(Theme); return <b>badge {theme}</b>; }
  export function Badged() { return <p>badged <ThemeBadge /></p>; }
`,
    };
    const plainModule = {
      path: "app/plain.tsx",
      source: `import { useLocation, useParams } from "@solidjs/router";
  export function Plain(props: { params: { id: string } }) {
    const params = useParams();
    const location = useLocation();
    return <p>plain {props.params.id} {params.id} at {location.pathname}</p>; }
`,
    };
    expect(source).not.toContain(shellSource);
    const image = await openImage(
      [
        { ...ROUTED[0]!, source },
        ROUTED[1]!,
        theme,
        plainModule,
        { path: "app/shell.tsx", source: `${shellSource}\n` },
      ],
      { s4: true },
    );
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const levelOf = (slot: string) => {
      const site = plan.plan.sites.find(
        (row) => (row.server ?? row.client)?.declarationSlot === slot,
      )!;
      return {
        site,
        route: plan.plan.routes!.find(
          (route) => JSON.stringify(route.component) === JSON.stringify(site.site),
        ),
      };
    };
    const [themed, reader, badged, plain] = [
      levelOf("app/theme.tsx#Themed"),
      levelOf("app/theme.tsx#ThemeReader"),
      levelOf("app/theme.tsx#Badged"),
      levelOf("app/plain.tsx#Plain"),
    ];
    expect([
      themed.route!.render,
      reader.route!.render,
      badged.route!.render,
      plain.route!.render,
    ]).toEqual(["client", "client", "client", "server"]);
    expect(reader.site.reasons).toContain("context");
    expect(badged.site.reasons).toContain("context");
    expect(levelOf("app/theme.tsx#ThemeBadge").site.placement).toBe("client");

    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: heldRead,
    });
    const url = "http://127.0.0.1:4100/projects/7/themed/plain";
    const records: unknown[] = [];
    const params = { id: "7" };
    expect(
      await port.refreshFrame({
        deliveryId: "plain",
        releaseImageId: image.imageId,
        pinned: { releaseImageId: image.imageId } as PinnedVersion,
        uiPlan: plan,
        url,
        session: undefined,
        me: null,
        scope: null,
        acceptedHead: null,
        target: { kind: "route-level", routeId: plain.route!.routeId, params },
        frameId: uiRouteLevelFrameAddressV1({
          frameId: uiRouteLevelFrameIdV1(plain.route!.routeId),
          params,
        }),
        version: 1,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          record: async (record) => {
            records.push(record);
          },
        },
        retainQueryBinding: () => undefined,
      }),
    ).toEqual({ kind: "complete" });
    let html = "";
    const document = await port.render({
      attemptId: `pba1_${"e".repeat(32)}`,
      releaseImageId: image.imageId,
      pinned: { releaseImageId: image.imageId } as PinnedVersion,
      uiPlan: plan,
      url,
      session: undefined,
      me: null,
      scope: null,
      hydration: uiBootstrapHydrationFor(plan),
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      emit: {
        shell: (part) => {
          html += part;
        },
        chunk: (part) => {
          html += part;
        },
      },
      retainQueryBinding: () => undefined,
    });
    expect(document.kind).toBe("complete");
    // The same server level output under the whole document (beneath the client provider level)
    // and cut out as its own level delivery.
    const text = (markup: string) =>
      /<p>plain[^]*?<\/p>/u
        .exec(untagged(markup).replace(/\\"/gu, '"'))?.[0]
        .replace(/<!--[^>]*-->/gu, "")
        .replace(/&#32;/gu, " ");
    expect(text(html)).toBe("<p>plain 7 7 at /projects/7/themed/plain</p>");
    expect(text(JSON.stringify(records))).toBe(text(html));
    expect(html).toContain("data-themed");
  }, 120_000);

  test("a client-only island inside a server level renders only in the browser, in the level and the document", async () => {
    const source = ROUTED[0]!.source
      .replace(
        "const Router = createRouter",
        `export function Gauge() { return <meter value={window.innerWidth}>gauge</meter>; }
  export function Dash(props: { params: { id: string } }) { return <section><h4>dash {props.params.id}</h4><Gauge /></section>; }
  const Router = createRouter`,
      )
      .replace(
        `{ path: "/settings", component: Settings },`,
        `{ path: "/settings", component: Settings },
    { path: "/dash", component: Dash },`,
      );
    expect(source).not.toBe(ROUTED[0]!.source);
    const image = await openImage([{ ...ROUTED[0]!, source }, ROUTED[1]!], { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const gauge = plan.plan.sites.find(
      (row) => row.client?.declarationSlot === "app/main.tsx#Gauge",
    )!;
    expect([gauge.placement, gauge.initial]).toEqual(["client", "client-only"]);
    const dashSite = plan.plan.sites.find(
      (row) => row.server?.declarationSlot === "app/main.tsx#Dash",
    )!.site;
    const dash = plan.plan.routes!.find(
      (route) => JSON.stringify(route.component) === JSON.stringify(dashSite),
    )!;
    expect(dash.render).toBe("server");
    expect(dash.slots).toHaveLength(1);
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: heldRead,
    });
    const url = "http://127.0.0.1:4100/projects/7/dash";
    const params = { id: "7" };
    const records: unknown[] = [];
    expect(
      await port.refreshFrame({
        deliveryId: "dash",
        releaseImageId: image.imageId,
        pinned: { releaseImageId: image.imageId } as PinnedVersion,
        uiPlan: plan,
        url,
        session: undefined,
        me: null,
        scope: null,
        acceptedHead: null,
        target: { kind: "route-level", routeId: dash.routeId, params },
        frameId: uiRouteLevelFrameAddressV1({
          frameId: uiRouteLevelFrameIdV1(dash.routeId),
          params,
        }),
        version: 1,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          record: async (record) => {
            records.push(record);
          },
        },
        retainQueryBinding: () => undefined,
      }),
    ).toEqual({ kind: "complete" });
    const level = untagged(JSON.stringify(records));
    expect(level).toContain("<h4>dash");
    // The island crosses as its native slot; its browser-only body never ran on the server.
    expect(level).toContain("<!--slot:");
    expect(level).not.toContain("<meter");
    let html = "";
    const document = await port.render({
      attemptId: `pba1_${"f".repeat(32)}`,
      releaseImageId: image.imageId,
      pinned: { releaseImageId: image.imageId } as PinnedVersion,
      uiPlan: plan,
      url,
      session: undefined,
      me: null,
      scope: null,
      hydration: uiBootstrapHydrationFor(plan),
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      emit: {
        shell: (part) => {
          html += part;
        },
        chunk: (part) => {
          html += part;
        },
      },
      retainQueryBinding: () => undefined,
    });
    expect(document.kind).toBe("complete");
    expect(html.split(`data-fid="${uiRouteLevelFrameIdV1(dash.routeId)}"`)).toHaveLength(2);
    expect(untagged(html)).toContain("<h4>dash");
    expect(html).not.toContain("<meter");
  }, 120_000);

  test("independent regions stream independently, a together group reveals as one, departed regions dispose once", async () => {
    const source = ROUTED[0]!.source
      .replace(
        `import { Errored, Loading, createMemo, createSignal, onCleanup } from "solid-js";`,
        `import { Errored, Loading, Reveal, createMemo, createSignal, onCleanup } from "solid-js";`,
      )
      .replace(
        "const Router = createRouter",
        `function Part(props: { read: string; label: string }) {
    const probe = globalThis as unknown as { s5Probe?: string };
    const value = createMemo(async () => await loadHeld(props.read));
    onCleanup(() => { probe.s5Probe = (probe.s5Probe ?? "") + " dispose-" + props.label; });
    return <u>{props.label} {value()}</u>; }
  export function Regions() {
    return <article><h5>regions head</h5>
      <Loading fallback={<i>t6c-slow wait</i>}><Part read="hold" label="t6c-slow" /></Loading>
      <Loading fallback={<i>t6c-fast wait</i>}><Part read="fast" label="t6c-fast" /></Loading>
      <Reveal order="together">
        <Loading fallback={<i>t6c-ga wait</i>}><Part read="later" label="t6c-ga" /></Loading>
        <Loading fallback={<i>t6c-gb wait</i>}><Part read="hold" label="t6c-gb" /></Loading>
      </Reveal></article>; }
  const Router = createRouter`,
      )
      .replace(
        `{ path: "/settings", component: Settings },`,
        `{ path: "/settings", component: Settings },
    { path: "/regions", component: Regions },`,
      );
    expect(source).not.toBe(ROUTED[0]!.source);
    const image = await openImage([{ ...ROUTED[0]!, source }, ROUTED[1]!], { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const levelOf = (name: string) => {
      const site = plan.plan.sites.find(
        (row) => row.server?.declarationSlot === `app/main.tsx#${name}`,
      )!.site;
      return plan.plan.routes!.find(
        (route) => JSON.stringify(route.component) === JSON.stringify(site),
      )!;
    };
    const [regions, settings] = [levelOf("Regions"), levelOf("Settings")];
    expect(regions.render).toBe("server");
    // The level owns its authored Loading/Reveal regions.
    expect(regions.regions.length).toBeGreaterThanOrEqual(5);
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: heldRead,
    });
    const abort = new AbortController();
    const params = { id: "7" };
    const records: unknown[] = [];
    const outcome = port.refreshFrame({
      deliveryId: "regions",
      releaseImageId: image.imageId,
      pinned: { releaseImageId: image.imageId } as PinnedVersion,
      uiPlan: plan,
      url: "http://127.0.0.1:4100/projects/7/regions",
      session: undefined,
      me: null,
      scope: null,
      acceptedHead: null,
      target: { kind: "route-level", routeId: regions.routeId, params },
      frameId: uiRouteLevelFrameAddressV1({
        frameId: uiRouteLevelFrameIdV1(regions.routeId),
        params,
      }),
      version: 1,
      signal: abort.signal,
      deadline: new AbortController().signal,
      emit: {
        record: async (record) => {
          records.push(record);
        },
      },
      retainQueryBinding: () => undefined,
    });
    // The ready region streams while the held one stays pending in the same open level.
    await expect.poll(() => JSON.stringify(records)).toContain("value fast");
    const open = JSON.stringify(records);
    expect(open).toContain("regions head");
    expect(open).toContain("t6c-slow wait");
    expect(open).not.toContain("t6c-slow <");
    // The together group holds its ready member with its held one: its fragment may arrive, gated,
    // and no reveal shows it.
    await expect.poll(() => JSON.stringify(records)).toContain("value later");
    expect(JSON.stringify(records)).toContain("t6c-ga wait");
    const batches = records.map((record) => (record as { r?: Record<string, unknown> }).r ?? {});
    const member = batches
      .flatMap((batch) => Object.entries(batch))
      .find(([, value]) => JSON.stringify(value).includes("value later"))![0];
    expect(batches.some((batch) => Object.hasOwn(batch, `${member}:reveal`))).toBe(false);
    expect(
      records.some((record) => Object.hasOwn((record as { r?: object }).r ?? {}, ":complete")),
    ).toBe(false);
    // The level departs: its render is torn down and every region's owner disposes exactly once.
    abort.abort();
    expect(await outcome).toEqual({ kind: "cancelled" });
    const probe = async () => {
      const seen: unknown[] = [];
      expect(
        await port.refreshFrame({
          deliveryId: "probe",
          releaseImageId: image.imageId,
          pinned: { releaseImageId: image.imageId } as PinnedVersion,
          uiPlan: plan,
          url: "http://127.0.0.1:4100/projects/7/settings",
          session: undefined,
          me: null,
          scope: null,
          acceptedHead: null,
          target: { kind: "route-level", routeId: settings.routeId, params },
          frameId: uiRouteLevelFrameAddressV1({
            frameId: uiRouteLevelFrameIdV1(settings.routeId),
            params,
          }),
          version: 1,
          signal: new AbortController().signal,
          deadline: new AbortController().signal,
          emit: {
            record: async (record) => {
              seen.push(record);
            },
          },
          retainQueryBinding: () => undefined,
        }),
      ).toEqual({ kind: "complete" });
      return JSON.stringify(seen);
    };
    await expect.poll(probe).toContain("dispose-t6c-gb");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const disposed = (await probe()).match(/dispose-t6c-[a-z]+/gu) ?? [];
    expect([...disposed].sort()).toEqual([
      "dispose-t6c-fast",
      "dispose-t6c-ga",
      "dispose-t6c-gb",
      "dispose-t6c-slow",
    ]);
  }, 120_000);

  test("a child-only param or search change leaves an ancestor level's args and address unchanged", async () => {
    // Router retains a level exactly while its args are equal; the host derives the same args.
    const source = ROUTED[0]!.source
      .replace(
        "const Router = createRouter",
        `export function Item(props: { params: { id: string; itemId: string } }) {
    return <p>item {props.params.id}/{props.params.itemId}</p>; }
  const Router = createRouter`,
      )
      .replace(
        `{ path: "/settings", component: Settings },`,
        `{ path: "/settings", component: Settings },
    { path: "/items/:itemId", component: Item },`,
      );
    const image = await openImage([{ ...ROUTED[0]!, source }, ROUTED[1]!], { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const levelOf = (name: string) => {
      const site = plan.plan.sites.find(
        (row) => row.server?.declarationSlot === `app/main.tsx#${name}`,
      )!.site;
      return plan.plan.routes!.find(
        (route) => JSON.stringify(route.component) === JSON.stringify(site),
      )!;
    };
    const [project, item] = [levelOf("Project"), levelOf("Item")];
    expect([project.params, item.params]).toEqual([["id"], ["id", "itemId"]]);
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: heldRead,
    });
    const render = async (routeId: string, params: Record<string, string>, url: string) => {
      const records: unknown[] = [];
      const frameId = uiRouteLevelFrameAddressV1({
        frameId: uiRouteLevelFrameIdV1(routeId),
        params,
      });
      const outcome = await port.refreshFrame({
        deliveryId: `item-${url.length}`,
        releaseImageId: image.imageId,
        pinned: { releaseImageId: image.imageId } as PinnedVersion,
        uiPlan: plan,
        url,
        session: undefined,
        me: null,
        scope: null,
        acceptedHead: null,
        target: { kind: "route-level", routeId, params },
        frameId,
        version: 1,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          record: async (record) => {
            records.push(record);
          },
        },
        retainQueryBinding: () => undefined,
      });
      return {
        outcome,
        frameId,
        html: JSON.stringify(records)
          .replace(/<!--[^>]*-->/gu, "")
          .replace(/&#32;/gu, " "),
      };
    };
    const one = await render(
      item.routeId,
      { id: "7", itemId: "1" },
      "http://127.0.0.1:4100/projects/7/items/1",
    );
    const two = await render(
      item.routeId,
      { id: "7", itemId: "2" },
      "http://127.0.0.1:4100/projects/7/items/2",
    );
    expect([one.outcome, two.outcome]).toEqual([{ kind: "complete" }, { kind: "complete" }]);
    expect(one.html).toContain("item 7/1");
    expect(two.html).toContain("item 7/2");
    expect(two.frameId).not.toBe(one.frameId);
    // The layout's own args: one address for both children and for any search.
    const layoutAt = async (url: string) => render(project.routeId, { id: "7" }, url);
    const layouts = [
      await layoutAt("http://127.0.0.1:4100/projects/7/items/1"),
      await layoutAt("http://127.0.0.1:4100/projects/7/items/2?q=x"),
    ];
    expect(layouts.map((layout) => layout.outcome)).toEqual([
      { kind: "complete" },
      { kind: "complete" },
    ]);
    expect(layouts[1]!.frameId).toBe(layouts[0]!.frameId);
    // A layout-relevant param is part of the address: another project is another layout level.
    const other = await render(
      project.routeId,
      { id: "8" },
      "http://127.0.0.1:4100/projects/8/items/1",
    );
    expect(other.frameId).not.toBe(layouts[0]!.frameId);
    expect(other.html).toContain("project 8");
    // Its island crosses under the same native slot key (one static occurrence, no entity key), so
    // the retained level's Frame keeps it by the whole-root same-key rule; an entity key would change it.
    const slotKeys = (html: string) =>
      [...html.matchAll(/"slot:([^"]+)":\{"kind":"slot"/gu)].map((match) => match[1]);
    expect(slotKeys(layouts[0]!.html)).toHaveLength(1);
    expect(slotKeys(other.html)).toEqual(slotKeys(layouts[0]!.html));
  }, 120_000);

  test("a level that reads Router location outside its args is marked: its output changes at one address", async () => {
    const source = ROUTED[0]!.source
      .replace(
        "const Router = createRouter",
        `export function Crumbs(props: { location: { pathname: string } }) {
    return <nav>crumbs {props.location.pathname}</nav>; }
  function Trail() { const location = useLocation(); return <i>trail {location.search}</i>; }
  export function Deep() { return <p>deep <Trail /></p>; }
  export function Breadcrumbs() { const matches = useRouteMatches(); return <nav>{matches().length} levels</nav>; }
  export function Board(props: { params: { id: string; cardId?: string }; children?: unknown }) {
    return <section>board {props.params.id} card {props.params.cardId}<div>{props.children}</div></section>; }
  export function Card(props: { params: { id: string; cardId: string } }) { return <p>card {props.params.id}/{props.params.cardId}</p>; }
  export function Handed(props: { location: { search: string } }) { return <p>handed {trailOf(props)}</p>; }
  const Router = createRouter`,
      )
      .replace(
        `import { loadHeld } from "./load";`,
        `import { loadHeld } from "./load";
  import { trailOf } from "./trail";`,
      )
      .replace(
        `import { createRouter, useLocation, useParams, useSearchParams } from "@solidjs/router";`,
        `import { createRouter, useLocation, useParams, useRouteMatches, useSearchParams } from "@solidjs/router";`,
      )
      .replace(
        `{ path: "/settings", component: Settings },`,
        `{ path: "/settings", component: Settings },
    { path: "/crumbs", component: Crumbs }, { path: "/deep", component: Deep }, { path: "/breadcrumbs", component: Breadcrumbs },
    { path: "/handed", component: Handed },
    { path: "/board", component: Board, children: [{ path: "/cards/:cardId", component: Card }] },`,
      );
    expect(source).not.toBe(ROUTED[0]!.source);
    const trail = {
      path: "app/trail.tsx",
      source:
        "export function trailOf(p: { location: { search: string } }) { return p.location.search; }\n",
    };
    const image = await openImage([{ ...ROUTED[0]!, source }, ROUTED[1]!, trail], { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const levelOf = (name: string) => {
      const site = plan.plan.sites.find(
        (row) => row.server?.declarationSlot === `app/main.tsx#${name}`,
      )!.site;
      return plan.plan.routes!.find(
        (route) => JSON.stringify(route.component) === JSON.stringify(site),
      )!;
    };
    const marks = Object.fromEntries(
      [
        "Shell",
        "Project",
        "Tasks",
        "Settings",
        "Filter",
        "Find",
        "Crumbs",
        "Deep",
        "Breadcrumbs",
        "Board",
        "Card",
        "Handed",
      ].map((name) => {
        const level = levelOf(name);
        return [name, [level.render, level.location === true]];
      }),
    );
    // Router hooks (in the level or a server component it renders), the route's `location` prop,
    // a child param through Router's merged `params`, and route props handed to a helper. Own
    // params (`Project`, `Card`) and `children` never mark.
    expect(marks).toEqual({
      Shell: ["server", false],
      Project: ["server", false],
      Tasks: ["server", false],
      Settings: ["server", false],
      Filter: ["server", true],
      Find: ["server", true],
      Crumbs: ["server", true],
      Deep: ["server", true],
      Breadcrumbs: ["server", true],
      Board: ["server", true],
      Card: ["server", false],
      Handed: ["server", true],
    });
    // Why: its args and address stay for any search, while its output follows the URL.
    const filter = levelOf("Filter");
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: heldRead,
    });
    const render = async (url: string) => {
      const params = { id: "7" };
      const records: unknown[] = [];
      const frameId = uiRouteLevelFrameAddressV1({
        frameId: uiRouteLevelFrameIdV1(filter.routeId),
        params,
      });
      expect(
        await port.refreshFrame({
          deliveryId: `filter-${url.length}`,
          releaseImageId: image.imageId,
          pinned: { releaseImageId: image.imageId } as PinnedVersion,
          uiPlan: plan,
          url,
          session: undefined,
          me: null,
          scope: null,
          acceptedHead: null,
          target: { kind: "route-level", routeId: filter.routeId, params },
          frameId,
          version: 1,
          signal: new AbortController().signal,
          deadline: new AbortController().signal,
          emit: {
            record: async (record) => {
              records.push(record);
            },
          },
          retainQueryBinding: () => undefined,
        }),
      ).toEqual({ kind: "complete" });
      return { frameId, html: JSON.stringify(records) };
    };
    const [a, b] = [
      await render("http://127.0.0.1:4100/projects/7/filter?q=a"),
      await render("http://127.0.0.1:4100/projects/7/filter?q=bb"),
    ];
    expect(b.frameId).toBe(a.frameId);
    expect(a.html).toContain("<!--$-->a<!--/-->");
    expect(b.html).toContain("<!--$-->bb<!--/-->");
  }, 120_000);

  test("an authored level error closes the delivery with the level's error record; a read fault stays a fault", async () => {
    const image = await openImage(ROUTED, { s4: true });
    opened.push(image);
    const plan = image.selected.uiPlan!;
    const levelOf = (name: string) => {
      const site = plan.plan.sites.find(
        (row) => row.server?.declarationSlot === `app/main.tsx#${name}`,
      )!.site;
      return plan.plan.routes!.find(
        (route) => JSON.stringify(route.component) === JSON.stringify(site),
      )!;
    };
    const [tasks, broken] = [levelOf("Tasks"), levelOf("Broken")];
    const malformed = {
      status: 500,
      headers: [["content-type", "application/json"]] as const,
      body: new TextEncoder().encode("{}"),
    };
    const port = createUiRenderWorkerPortV1({
      executor: image.executor,
      read: async () => ANSWER,
      readFrame: async (request, call) =>
        call.args[0] === "fault" ? malformed : heldRead(request, call),
    });
    const render = (routeId: string, id: string, path: string) => {
      const params = { id };
      const records: Array<Record<string, unknown>> = [];
      const frameId = uiRouteLevelFrameAddressV1({
        frameId: uiRouteLevelFrameIdV1(routeId),
        params,
      });
      const outcome = port.refreshFrame({
        deliveryId: `throw-${id}`,
        releaseImageId: image.imageId,
        pinned: { releaseImageId: image.imageId } as PinnedVersion,
        uiPlan: plan,
        url: `http://127.0.0.1:4100/projects/${id}/${path}`,
        session: undefined,
        me: null,
        scope: null,
        acceptedHead: null,
        target: { kind: "route-level", routeId, params },
        frameId,
        version: 1,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          record: async (record) => {
            records.push(record as Record<string, unknown>);
          },
        },
        retainQueryBinding: () => undefined,
      });
      return { outcome, records, frameId };
    };
    // The rc.11 shape: a synchronous authored throw beside a still-loading section. The root
    // containment catches it (no Worker crash); the delivery completes with the level's own error
    // record, so the browser routes it to the nearest authored <Errored>.
    const boom = render(tasks.routeId, "boom", "tasks");
    expect(await boom.outcome).toEqual({ kind: "complete" });
    // Router next.39+ registers a render link handler, so the level first ships its `links` record.
    expect(boom.records).toEqual([
      { type: "start", id: boom.frameId, version: 1 },
      {
        type: "data",
        id: boom.frameId,
        version: 1,
        key: "links",
        initial: true,
        node: expect.anything(),
      },
      { id: boom.frameId, version: 1, r: { ":error": { message: expect.any(String) } } },
      { id: boom.frameId, version: 1, r: { ":complete": true } },
    ]);
    // An authored async failure in a section: the painted head stays; the level's error closes it.
    const late = render(broken.routeId, "later", "broken");
    expect(await late.outcome).toEqual({ kind: "complete" });
    expect(late.records.some((record) => Object.hasOwn(record.r ?? {}, ""))).toBe(true);
    expect(JSON.stringify(late.records)).toContain("broken");
    expect(late.records.slice(-2)).toEqual([
      { id: late.frameId, version: 1, r: { ":error": { message: expect.any(String) } } },
      { id: late.frameId, version: 1, r: { ":complete": true } },
    ]);
    expect(
      late.records.filter(
        (record) =>
          Object.hasOwn(record.r ?? {}, ":error") || Object.hasOwn(record.r ?? {}, ":complete"),
      ),
    ).toHaveLength(2);
    // A host read fault is a protocol/application fault of the delivery, never authored error UI.
    expect(await render(broken.routeId, "fault", "broken").outcome).toEqual({
      kind: "refused",
      reason: "worker-failed",
    });
    // The same Worker still renders: the rc.11 late throw did not take it down.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(await render(tasks.routeId, "ready", "tasks").outcome).toEqual({ kind: "complete" });
  }, 120_000);
});
