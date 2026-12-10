/**
 * SSR render end to end on a real host: bootstrap open → production render port → module-executor
 * Worker → render-read binder → the host's read-only snapshot path, over real compiled pages.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import {
  UI_BOOTSTRAP_PATHS_V1,
  UI_BOOTSTRAP_RENDER_DEADLINE_MS,
  type UiBootstrapAttemptIdV1,
} from "../src/ui-bootstrap-protocol.js";
import { readUiBootstrapTestAnswer } from "./ui-bootstrap-answer-support.js";
import {
  buildUiArtifact,
  UI_RENDER_PINS,
  UI_RENDER_TENANT,
  uiArtifactCache,
} from "./ui-render-worker-support.js";

const TOKEN = "ui-render-host-bearer-00000";
const hosts: ServerHost[] = [];
const roots: string[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** Equal sources compile once per file; each host publishes and activates its own copy. */
const artifactFor = uiArtifactCache();

const attempt = (fill: string): UiBootstrapAttemptIdV1 =>
  `pba1_${fill.repeat(32)}` as UiBootstrapAttemptIdV1;

const STUB_INVOCATION: NonNullable<HostConfig["operationInvocation"]> = {
  invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
  owns: () => false,
  invoke: async () => ({
    ok: false as const,
    code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
    fault: "system" as const,
    message: "stub invocation service",
    repair: { id: "retry-after", params: { phase: "pre-accept" } },
  }),
};

async function hostFor(
  sources: Parameters<typeof buildUiArtifact>[0],
  extra: Partial<HostConfig> = {},
): Promise<{ host: ServerHost; version: string }> {
  const { published } = await artifactFor(sources);
  const root = await mkdtemp(join(tmpdir(), "karst-ui-render-host-"));
  roots.push(root);
  await new FsArtifactStore(root).publish(published);
  // Operation-bearing images mint their managed-read scope from the anonymous session.
  const origin = "http://127.0.0.1:3000";
  const perimeter = validateAnonymousPerimeterConfig({
    localAppId: `local-app:${UI_RENDER_TENANT}`,
    bindAddress: "127.0.0.1",
    advertisedBaseUrl: origin,
    origin,
    cors: { kind: "none" },
    zeroVehicle: "none",
  });
  if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
  let host!: ServerHost;
  host = new ServerHost({
    tenantId: UI_RENDER_TENANT,
    artifactRoot: root,
    port: 0,
    authToken: TOKEN,
    anonymousPerimeter: perimeter.ok,
    anonymousPerimeterRecordSink: () => undefined,
    pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
    budgets: { allocPerRequest: 0, residueDeadlineMs: 2000 },
    enableUiPlanBinding: true,
    artifactPins: UI_RENDER_PINS,
    runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    uiRenderPort: { render: (request) => host.uiRenderWorkerPort().render(request) },
    ...extra,
  });
  hosts.push(host);
  await host.listen();
  await host.activate(published.v);
  return { host, version: published.v };
}

async function open(host: ServerHost, version: string, id: UiBootstrapAttemptIdV1, path = "/") {
  const response = await fetch(`http://127.0.0.1:${host.port()}${UI_BOOTSTRAP_PATHS_V1.open}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({
      revision: 1,
      kind: "open",
      attemptId: id,
      versionId: version,
      url: `http://127.0.0.1:3000${path}`,
      reserved: false,
      renderBudgetMs: UI_BOOTSTRAP_RENDER_DEADLINE_MS,
    }),
  });
  expect(response.status).toBe(200);
  return readUiBootstrapTestAnswer(response, id);
}

const MIXED_PAGE = [
  {
    path: "app/main.tsx",
    source: `import { action } from "@solidjs/router";
import { createSignal, Loading } from "solid-js";
import { save } from "./save";
const saveAction = action(save, "save");
export function Counter() { const [n, setN] = createSignal(1); return <button id="inc" onClick={() => setN(n() + 1)}>{n()}</button>; }
export default function App() { return <main><h1 id="title">Mixed</h1><Counter />
  <form action={saveAction} method="post"><input name="v" /><button>go</button></form></main>; }`,
  },
  {
    path: "app/save.tsx",
    source: `"use server";
"use esm";
export async function save(form: FormData): Promise<string> { return "SERVER_BODY_SENTINEL " + String(form.get("v")); }
`,
  },
];

const GENERIC_READ_PAGE = [
  {
    path: "app/main.tsx",
    source: `import { createMemo, Errored } from "solid-js";
import { touch } from "./touch";
export function Bad() { const value = createMemo(async () => touch(1)); return <p id="bad">{value()}</p>; }
export default function App() { return <main><h1>NEVER_RENDERED_KST_ACTION_DURING_RENDER</h1><Errored fallback={() => <b>caught</b>}><Bad /></Errored></main>; }`,
  },
  {
    path: "app/touch.tsx",
    source: `"use server";
"use esm";
export async function touch(n: number): Promise<number> { return n + 1; }
`,
  },
];

const QUERY_PAGE = [
  {
    path: "app/main.tsx",
    source: `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
import { load } from "./load";
const summary = query(load, "summary");
export function Summary() {
  const value = createMemo(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    return summary("x");
  });
  return <p id="summary">{value()}</p>;
}
export default function App() { return <main><Loading fallback={<i>wait</i>}><Summary /></Loading></main>; }`,
  },
  {
    path: "app/load.tsx",
    source: `"use esm";
import { GET } from "@solidjs/web/server-functions";
export const load = GET(async (name: string): Promise<string> => { "use server"; return "loaded " + name; });
`,
  },
];

describe("SSR render through the host bootstrap route", () => {
  test("a real mixed page renders through the generated route entry; server bodies never reach browser assets", async () => {
    const built = await artifactFor(MIXED_PAGE);
    const browser = [built.compiled.browser.cold, built.compiled.browser.library]
      .map((module) => new TextDecoder().decode(module.bytes))
      .join("\n");
    expect(browser).not.toContain("SERVER_BODY_SENTINEL");
    // Records every invocation the render reaches, to prove SSR dispatches no action.
    const invoked: unknown[] = [];
    const operationInvocation: NonNullable<HostConfig["operationInvocation"]> = {
      invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
      owns: (...args) => STUB_INVOCATION.owns(...args),
      invoke: (...args) => {
        invoked.push(args[0]);
        return STUB_INVOCATION.invoke(...args);
      },
    };
    const { host, version } = await hostFor(MIXED_PAGE, { operationInvocation });
    const answer = await open(host, version, attempt("a"));
    expect(answer).toMatchObject({ kind: "ssr", failedFragments: [] });
    if (answer.kind !== "ssr") return;
    expect(answer.html).toContain("Mixed");
    expect(answer.html).toContain("<form");
    expect(answer.html).not.toContain("SERVER_BODY_SENTINEL");
    expect(answer.hydrationScript).toContain("_$HY");
    // The page authors an action (`saveAction`) but never invokes it during an ordinary render:
    // SSR creates no optimistic prediction or action dispatch.
    expect(invoked).toEqual([]);
  }, 300_000);

  test("an authored handled error keeps its fallback in the document and reaches the answer separately", async () => {
    const page = [
      {
        path: "app/main.tsx",
        source: `import { Errored } from "solid-js";
export function Broken() { throw new Error("authored"); }
export default function App() { return <main><h1>Title</h1><Errored fallback={() => <b>caught</b>}><Broken /></Errored></main>; }`,
      },
    ];
    const built = await artifactFor(page);
    const errored = built.compiled.plan.regions.find(
      (region) => region.kind === "Errored",
    )!.occurrence;
    const { host, version } = await hostFor(page);
    const answer = await open(host, version, attempt("e"));
    expect(answer).toMatchObject({ kind: "ssr", failedFragments: [] });
    if (answer.kind !== "ssr") return;
    expect(answer.html).toContain("caught");
    expect(answer.handledErrors).toEqual([
      {
        boundary: { declarationSlot: errored.declarationSlot, siteId: errored.siteId },
        diagnostic: {
          code: "KST_SSR_RENDER_FAILED",
          fault: "user",
          repairId: "fix-ssr-render",
          params: { reason: "uncaught" },
        },
      },
    ]);
  }, 300_000);

  test("a generic server operation called in render refuses KST_ACTION_DURING_RENDER at the host even under an authored Errored", async () => {
    const { host, version } = await hostFor(GENERIC_READ_PAGE, {
      operationInvocation: STUB_INVOCATION,
    });
    const answer = await open(host, version, attempt("b"));
    expect(answer).toMatchObject({
      kind: "failure",
      eligible: false,
      diagnostic: {
        code: "KST_ACTION_DURING_RENDER",
        fault: "user",
        repairId: "move-managed-operation-out-of-render",
      },
    });
    // The refusal ends the whole attempt before any bytes: no shell, no authored HTML.
    expect(JSON.stringify(answer)).not.toContain("NEVER_RENDERED_KST_ACTION_DURING_RENDER");
  }, 300_000);

  test("without read authority a render read refuses KST_SERVER_TRANSPORT_UNAVAILABLE; without a snapshot producer the query's section fails KST_QUERY_HOST_AUTHORITY_FAILED after the shell", async () => {
    const noAuthority = await hostFor(GENERIC_READ_PAGE);
    expect(await open(noAuthority.host, noAuthority.version, attempt("c"))).toMatchObject({
      kind: "failure",
      eligible: false,
      diagnostic: { code: "KST_SERVER_TRANSPORT_UNAVAILABLE", fault: "system" },
    });
    // A missing snapshot producer is a system fault, not an authority refusal: after the shell it
    // fails only its Loading section. The page starts the read 50 ms in, after Solid flushes the
    // shell. An immediate read races that flush: refused before it, the whole attempt fails.
    const noProducer = await hostFor(QUERY_PAGE, { operationInvocation: STUB_INVOCATION });
    const failed = await open(noProducer.host, noProducer.version, attempt("d"));
    expect(failed).toMatchObject({
      kind: "ssr",
      terminal: {
        kind: "final",
        failedFragments: [
          {
            diagnostic: {
              code: "KST_QUERY_HOST_AUTHORITY_FAILED",
              fault: "system",
              params: { reason: "query-snapshot-unavailable" },
            },
          },
        ],
        handledErrors: [],
      },
    });
  }, 300_000);
});
