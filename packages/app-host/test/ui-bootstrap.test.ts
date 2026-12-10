// Host half of the SSR bootstrap (docs/specs/client-delivery.md#server-rendering): bootstrap
// selection of the exact named release, the lease (pin, captured session, scope hold, retained
// bindings, render abort), host attempt resolution, and pin-width shedding.
import { AsyncLocalStorage } from "node:async_hooks";
import { request as httpRequest } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hashCanonicalId } from "@karst/crypto";
import {
  admitUiPlanV1,
  asReleaseImageId,
  authoredSiteRoster,
  admitNativeSolidDataOperationsArtifact,
  nativeSolidDataOperationsEntryBytesOf,
  encodeUiArtifactV1,
  uiPlanImageDigestV1,
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  type AuthoredSiteRosterRow,
  type BoundUiPlanV1,
  type ReleaseImageId,
  type UiPlanV1,
} from "@karst/atlas";
import type { QueryVersionId } from "@karst/server-operation/query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { VersionArtifact } from "../src/artifact.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import type { RequestCtx } from "../src/pipeline.js";
import {
  authorizeQueryScopeAttachment,
  holdQueryScope,
  mintQueryScope,
  retireQueryScope,
} from "../src/query-scope.js";
import { PinImageNotLiveError, type PinnedVersion } from "../src/serving-state.js";
import { UI_BOOTSTRAP_SETTLE_DEADLINE_MS, UiBootstrapHost } from "../src/ui-bootstrap.js";
import { UiBootstrapLease } from "../src/ui-bootstrap-lease.js";
import {
  UI_BOOTSTRAP_ATTEMPT_HEADER,
  UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
  UI_BOOTSTRAP_PATHS_V1,
  UI_BOOTSTRAP_RENDER_DEADLINE_MS,
  UiBootstrapFrameErrorV1,
  UiBootstrapFrameReaderV1,
  encodeUiBootstrapFrameV1,
  ownUiBootstrapFrameV1,
  type UiBootstrapAttemptIdV1,
  type UiBootstrapFrameV1,
  type UiBootstrapOpenRequestV1,
} from "../src/ui-bootstrap-protocol.js";
import type { UiRenderPortV1, UiRenderRequestV1, UiRenderResultV1 } from "../src/ui-render-port.js";
import { applicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import { nativeModuleFields, nativeModuleProjection } from "./fixtures/native-module.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

const hash = (value: string) => hashCanonicalId("b3:", new TextEncoder().encode(value));
const attempt = (fill: string): UiBootstrapAttemptIdV1 =>
  `pba1_${fill.repeat(32)}` as UiBootstrapAttemptIdV1;
const ROSTER_ID = hash("roster");
const address = (siteId: string) => ({
  container: { kind: "module" as const, modulePath: "app.tsx" },
  siteId,
});
const SERVER = "uiModules/server.js";
const CLIENT = "assets/ui-client.js";
const occurrence = (siteId: string) => ({
  entryKey: SERVER,
  declarationSlot: "app.tsx#Page",
  siteId,
  kind: "site" as const,
});

/** A plan with one SSR page, one client-only widget and derived/Loading/Errored regions. */
const PLAN: UiPlanV1 = admitUiPlanV1({
  revision: 1,
  sourceRosterId: ROSTER_ID,
  compilerInputId: hash("inputs"),
  nativeDataDigest: hash("native"),
  entry: {
    server: { entryKey: SERVER, exportName: "default", declarationSlot: "app.tsx#Page" },
    client: { entryKey: CLIENT, exportName: "default", declarationSlot: "app.tsx#Page" },
  },
  modules: [
    { entryKey: SERVER, digest: hash("server"), side: "server" },
    { entryKey: CLIENT, digest: hash("client"), side: "client" },
  ],
  sites: [
    {
      site: address("s0"),
      placement: "server",
      initial: "ssr",
      server: { entryKey: SERVER, exportName: "default", declarationSlot: "app.tsx#Page" },
      client: { entryKey: CLIENT, exportName: "default", declarationSlot: "app.tsx#Page" },
      errorOwner: null,
      recovery: "native-client",
      queryUseSiteIds: [],
      reasons: [],
    },
    {
      site: address("s1"),
      placement: "client",
      initial: "client-only",
      server: null,
      client: { entryKey: CLIENT, exportName: "default", declarationSlot: "app.tsx#Widget" },
      errorOwner: null,
      recovery: "authored-error",
      queryUseSiteIds: [],
      reasons: [],
    },
  ],
  slots: [],
  regions: [
    {
      site: address("s2"),
      parent: null,
      kind: "derived",
      occurrence: occurrence("s2"),
      errorOwner: null,
    },
    {
      site: address("s3"),
      parent: null,
      kind: "Loading",
      occurrence: occurrence("s3"),
      errorOwner: null,
    },
    {
      site: address("s4"),
      parent: null,
      kind: "Errored",
      occurrence: occurrence("s4"),
      errorOwner: null,
    },
  ],
  routeIds: ["about", "root"],
  queryUseSiteIds: [],
  renderAuthority: "permissive-node-managed-reads",
  retention: "ineligible",
});

const PINS = Object.freeze({ programId: "program-1", activationId: "activation-1" });

/** Exact-image serving double: counts holds per image, refuses retired images like ServingState. */
function fakeServing(versions: Record<string, string>, current: string) {
  const images = new Map(
    Object.entries(versions).map(([v, image]) => [v, asReleaseImageId(hash(image))]),
  );
  const live = new Set(images.values());
  const holds = new Map<ReleaseImageId, number>();
  let currentImage: ReleaseImageId | null = images.get(current)!;
  const plan = (imageId: ReleaseImageId): BoundUiPlanV1 =>
    ({ imageId, plan: PLAN }) as BoundUiPlanV1;
  return {
    images,
    holds,
    retire(v: string) {
      live.delete(images.get(v)!);
    },
    setCurrent(v: string) {
      currentImage = images.get(v)!;
    },
    serving: {
      releaseImageIdFor: (v: string) => images.get(v),
      pinImage(releaseImageId: ReleaseImageId): PinnedVersion {
        if (!live.has(releaseImageId)) throw new PinImageNotLiveError(releaseImageId, "not-live");
        holds.set(releaseImageId, (holds.get(releaseImageId) ?? 0) + 1);
        let released = false;
        const v = [...images].find(([, image]) => image === releaseImageId)![0];
        return {
          v,
          releaseImageId,
          artifact: {} as PinnedVersion["artifact"],
          selected: { uiPlan: plan(releaseImageId) } as PinnedVersion["selected"],
          release() {
            if (released) return;
            released = true;
            holds.set(releaseImageId, holds.get(releaseImageId)! - 1);
          },
        };
      },
      currentReleaseImageId: () => currentImage,
    },
  };
}

/** A complete render: the fake port emits it as one shell write, then answers. */
interface WholeDocument {
  readonly kind: "complete";
  readonly routeId: string | null;
  readonly html: string;
  readonly hydrationScript: string;
  readonly failedFragments: Extract<UiRenderResultV1, { kind: "complete" }>["failedFragments"];
  readonly handledErrors: Extract<UiRenderResultV1, { kind: "complete" }>["handledErrors"];
}
type FakeRender = (request: UiRenderRequestV1) => Promise<UiRenderResultV1 | WholeDocument>;

/** A render port whose fake renders may answer a whole document; it is emitted as the shell. */
function fakePort(render: FakeRender): UiRenderPortV1 {
  return {
    async render(request) {
      const result = await render(request);
      if (result.kind !== "complete" || !("html" in result)) return result;
      request.emit.shell(result.html, {
        routeId: result.routeId,
        hydrationScript: result.hydrationScript,
        headHtml: "",
      });
      return {
        kind: "complete",
        failedFragments: result.failedFragments,
        handledErrors: result.handledErrors,
      };
    },
  };
}

/** Every frame one open emits, in order. */
async function openFrames(
  host: UiBootstrapHost,
  request: UiBootstrapOpenRequestV1,
  signal: AbortSignal,
): Promise<readonly UiBootstrapFrameV1[]> {
  const frames: UiBootstrapFrameV1[] = [];
  await host.open(request, signal, (frame) => {
    frames.push(frame);
  });
  return frames;
}

/** A complete NDJSON answer read through the gateway's incremental reader. */
function readAnswer(
  bytes: Uint8Array,
  attemptId: UiBootstrapAttemptIdV1,
): readonly UiBootstrapFrameV1[] {
  const reader = new UiBootstrapFrameReaderV1(attemptId);
  const frames = reader.push(bytes);
  reader.end();
  return frames;
}

/** The view of a complete SSR answer: shell facts, the whole html and the final record. */
function ssrAnswer(frames: readonly UiBootstrapFrameV1[]) {
  const [first] = frames;
  const last = frames.at(-1);
  if (first?.kind !== "shell" || last?.kind !== "final")
    throw new Error(`not a complete SSR answer: ${JSON.stringify(frames)}`);
  const {
    kind: _kind,
    attemptId: _attempt,
    hydrationScript,
    headHtml: _head,
    html,
    ...shell
  } = first;
  const chunks = frames.slice(1, -1).map((frame) => (frame.kind === "chunk" ? frame.html : ""));
  return {
    kind: "ssr" as const,
    shell,
    hydrationScript,
    html: html + chunks.join(""),
    failedFragments: last.failedFragments,
    handledErrors: last.handledErrors,
  };
}

function bootstrapHost(input: {
  readonly serving: ReturnType<typeof fakeServing>["serving"];
  readonly render?: FakeRender;
  readonly pins?: typeof PINS;
  readonly session?: () => { sessionId: string; incarnation: number } | undefined;
  readonly retainPending?: (image: ReleaseImageId, handle: string) => () => void;
  readonly schedule?: (ms: number, run: () => void) => () => void;
}) {
  return new UiBootstrapHost({
    tenantId: "tenant-ui-bootstrap",
    serving: input.serving,
    currentSession: input.session ?? (() => ({ sessionId: "session-a", incarnation: 1 })),
    scopeSource: () =>
      input.pins === undefined ? { kind: "none" } : { kind: "operations", pins: input.pins },
    retainPending: input.retainPending ?? (() => () => undefined),
    ...(input.render === undefined ? {} : { renderPort: fakePort(input.render) }),
    ...(input.schedule === undefined ? {} : { schedule: input.schedule }),
  });
}

/** Controlled idle-deadline timers: `fire()` runs every timer still armed. */
function controlledSchedule() {
  const armed = new Map<number, { readonly ms: number; readonly run: () => void }>();
  let next = 0;
  return {
    armed,
    schedule(ms: number, run: () => void) {
      const id = next++;
      armed.set(id, { ms, run });
      return () => {
        armed.delete(id);
      };
    },
    fire() {
      for (const [id, timer] of [...armed]) {
        armed.delete(id);
        timer.run();
      }
    },
  };
}

const complete = (overrides: Partial<WholeDocument> = {}): WholeDocument => ({
  kind: "complete",
  routeId: "root",
  html: "<p>hello</p>",
  hydrationScript: UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
  failedFragments: [],
  handledErrors: [],
  ...overrides,
});

const HANDLED_ERROR = {
  boundary: { declarationSlot: "app.tsx#Page", siteId: "s4" },
  diagnostic: {
    code: "KST_SSR_RENDER_FAILED",
    fault: "user" as const,
    repairId: "fix-ssr-render",
    params: { reason: "uncaught" },
  },
};

/** One failed fragment: the Solid hydration id the browser reports under, its plan region and the failure. */
const FAILED_FRAGMENT = {
  hydrationId: "t0-1",
  boundary: { declarationSlot: "app.tsx#Page", siteId: "s3" },
  diagnostic: {
    code: "KST_SSR_RENDER_FAILED",
    fault: "user" as const,
    repairId: "fix-ssr-render",
    params: { reason: "uncaught" },
  },
};

const openRequest = (
  attemptId: UiBootstrapAttemptIdV1,
  versionId: string,
  reserved = false,
  renderBudgetMs = UI_BOOTSTRAP_RENDER_DEADLINE_MS,
): UiBootstrapOpenRequestV1 => ({
  revision: 1 as const,
  kind: "open" as const,
  attemptId,
  versionId,
  url: "http://127.0.0.1:3000/about?tab=1",
  reserved,
  renderBudgetMs,
});

describe("host bootstrap selection and lease (UiBootstrapHost)", () => {
  it("selects exactly the named live release, never the current image, and refuses a release that is not live", async () => {
    const fixture = fakeServing({ A: "image-a", B: "image-b" }, "B");
    const seen: UiRenderRequestV1[] = [];
    const host = bootstrapHost({
      serving: fixture.serving,
      render: async (request) => {
        seen.push(request);
        return complete();
      },
    });

    const frames = await openFrames(
      host,
      openRequest(attempt("a"), "A"),
      new AbortController().signal,
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]!.releaseImageId).toBe(fixture.images.get("A"));
    expect(seen[0]!.pinned.releaseImageId).toBe(fixture.images.get("A"));
    expect(frames[0]).toMatchObject({ kind: "shell", releaseImageId: fixture.images.get("A") });
    expect(fixture.holds.get(fixture.images.get("A")!)).toBe(1);
    expect(fixture.holds.get(fixture.images.get("B")!) ?? 0).toBe(0);

    fixture.retire("A");
    const moved = await openFrames(
      host,
      openRequest(attempt("b"), "A"),
      new AbortController().signal,
    );
    expect(moved).toEqual([
      {
        kind: "unavailable",
        attemptId: attempt("b"),
        diagnostic: {
          code: "KST_SSR_BOOTSTRAP_UNAVAILABLE",
          fault: "system",
          repairId: "report-system-fault",
          params: { reason: "selection-moved" },
        },
      },
    ]);
    const unknown = await openFrames(
      host,
      openRequest(attempt("c"), "Z"),
      new AbortController().signal,
    );
    expect(unknown[0]).toMatchObject({
      kind: "unavailable",
      diagnostic: { params: { reason: "selection-moved" } },
    });
    expect(seen).toHaveLength(1);
  });

  it("derives hydration from the bound plan and binds the plan digest; the scope epoch is opaque", async () => {
    const fixture = fakeServing({ A: "image-a" }, "A");
    let session = { sessionId: "session-secret-a", incarnation: 1 };
    const seen: UiRenderRequestV1[] = [];
    const host = bootstrapHost({
      serving: fixture.serving,
      pins: PINS,
      session: () => session,
      render: async (request) => {
        seen.push(request);
        return complete({
          failedFragments: [FAILED_FRAGMENT],
          handledErrors: [HANDLED_ERROR, { ...HANDLED_ERROR, boundary: null }],
        });
      },
    });
    const frames = await openFrames(
      host,
      openRequest(attempt("a"), "A"),
      new AbortController().signal,
    );
    const answer = ssrAnswer(frames);
    expect(answer.shell.hydration).toEqual({
      renderId: "t",
      clientOnlySlots: ["app.tsx#Widget"],
      derivedRegions: [{ declarationSlot: "app.tsx#Page", siteId: "s2" }],
    });
    expect(seen[0]!.hydration).toEqual(answer.shell.hydration);
    expect(answer.shell.uiPlanDigest).toBe(uiPlanImageDigestV1(PLAN));
    expect(answer.shell.route).toEqual({ pathname: "/about", search: "?tab=1", routeId: "root" });
    // Each failed fragment keeps its Solid hydration id and original failure for the browser recovery report.
    expect(answer.failedFragments).toEqual([FAILED_FRAGMENT]);
    // Authored handled errors ride beside the failed fragments, reported and never recovered.
    expect(answer.handledErrors).toEqual([HANDLED_ERROR, { ...HANDLED_ERROR, boundary: null }]);
    expect(answer.shell.clientScopeEpoch).toMatch(/^cse1_b3:[0-9a-f]+$/u);
    expect(seen[0]!.scope).not.toBeNull();
    // No session, scope label or pins cross the host→gateway boundary.
    const wire = JSON.stringify(frames);
    for (const secret of ["session-secret-a", "query-scope-", "program-1", "activation-1"]) {
      expect(wire).not.toContain(secret);
    }

    // The same narrowing shares one scope, hence one epoch; a later session is a new scope.
    const again = ssrAnswer(
      await openFrames(host, openRequest(attempt("b"), "A"), new AbortController().signal),
    );
    expect(again.shell.clientScopeEpoch).toBe(answer.shell.clientScopeEpoch);
    session = { sessionId: "session-secret-b", incarnation: 2 };
    const later = ssrAnswer(
      await openFrames(host, openRequest(attempt("c"), "A"), new AbortController().signal),
    );
    expect(later.shell.clientScopeEpoch).not.toBe(answer.shell.clientScopeEpoch);

    // The lease captured its session once: activation-driven session advances do not reach it.
    const resolved = host.resolveAttempt(attempt("a"));
    expect(resolved.ok && resolved.lease.session).toEqual({
      sessionId: "session-secret-a",
      incarnation: 1,
    });
  });

  it("pins the render deadline to 30 s", () => {
    expect(UI_BOOTSTRAP_RENDER_DEADLINE_MS).toBe(30_000);
  });

  it("pins the admitted hydration script to the renderer the worker bundles", async () => {
    // The worker's shared Solid runtime is this package's `@solidjs/web` server build.
    const solid = (await import(
      new URL("../node_modules/@solidjs/web/dist/server.js", import.meta.url).href
    )) as {
      generateHydrationScript(): string;
    };
    expect(solid.generateHydrationScript()).toBe(UI_BOOTSTRAP_HYDRATION_SCRIPT_V1);
  });

  it("refuses a render result that names a foreign route or boundary", async () => {
    const fixture = fakeServing({ A: "image-a" }, "A");
    const invalid = {
      code: "KST_SSR_BOOTSTRAP_UNAVAILABLE",
      fault: "system",
      repairId: "report-system-fault",
      params: { reason: "invalid-render-result" },
    };
    // Refused at the shell: no document byte is sent and the answer is the pre-render failure.
    const beforeShell: (UiRenderResultV1 | WholeDocument)[] = [
      complete({ routeId: "elsewhere" }),
      complete({ routeId: null }),
      // Only the admitted renderer's exact hydration script is an admissible inline script.
      complete({
        hydrationScript: `${UI_BOOTSTRAP_HYDRATION_SCRIPT_V1}<script>globalThis.pwned=1</script>`,
      }),
      complete({ hydrationScript: "<script>_$HY={}</script>" }),
      {
        kind: "refused",
        diagnostic: { code: "KST_ACTION_DURING_RENDER", fault: "user", repairId: "x", params: {} },
        boundary: { declarationSlot: "app.tsx#Page", siteId: "nope" },
      },
    ];
    for (const [index, result] of beforeShell.entries()) {
      const host = bootstrapHost({ serving: fixture.serving, render: async () => result });
      const frames = await openFrames(
        host,
        openRequest(attempt(String(index)), "A"),
        new AbortController().signal,
      );
      expect(frames).toEqual([
        {
          kind: "failure",
          attemptId: attempt(String(index)),
          eligible: false,
          boundary: null,
          diagnostic: invalid,
        },
      ]);
    }
    // Refused after the shell: the answer ends incomplete, never with a completion record.
    const afterShell: (UiRenderResultV1 | WholeDocument)[] = [
      complete({
        failedFragments: [
          { ...FAILED_FRAGMENT, boundary: { declarationSlot: "app.tsx#Page", siteId: "s4" } },
        ],
      }),
      complete({
        failedFragments: [
          { ...FAILED_FRAGMENT, boundary: { declarationSlot: "app.tsx#Other", siteId: "s2" } },
        ],
      }),
      // A fragment id must belong to this render and name one fragment only.
      complete({ failedFragments: [{ ...FAILED_FRAGMENT, hydrationId: "x0-1" }] }),
      complete({
        failedFragments: [
          FAILED_FRAGMENT,
          { ...FAILED_FRAGMENT, boundary: { declarationSlot: "app.tsx#Page", siteId: "s2" } },
        ],
      }),
      // A handled error names only an authored `Errored` region of the plan (s2 is derived).
      complete({
        handledErrors: [
          { ...HANDLED_ERROR, boundary: { declarationSlot: "app.tsx#Page", siteId: "s2" } },
        ],
      }),
    ];
    for (const [index, result] of afterShell.entries()) {
      const id = attempt(String(index + beforeShell.length));
      const host = bootstrapHost({ serving: fixture.serving, render: async () => result });
      const frames = await openFrames(host, openRequest(id, "A"), new AbortController().signal);
      expect(frames.map((frame) => frame.kind)).toEqual(["shell", "incomplete"]);
      expect(frames[1]).toEqual({ kind: "incomplete", attemptId: id, diagnostic: invalid });
    }
  });

  it("maps unmatched routes to CSR and keeps refusals ineligible with their plan boundary", async () => {
    const fixture = fakeServing({ A: "image-a" }, "A");
    const unmatched = bootstrapHost({
      serving: fixture.serving,
      render: async () => ({ kind: "unmatched" }),
    });
    expect(
      await openFrames(unmatched, openRequest(attempt("a"), "A"), new AbortController().signal),
    ).toEqual([{ kind: "csr", attemptId: attempt("a"), reason: "route-unmatched" }]);
    const refusal = {
      code: "KST_ACTION_DURING_RENDER",
      fault: "user" as const,
      repairId: "move-managed-operation-out-of-render",
      params: { referenceId: "r" },
    };
    const refused = bootstrapHost({
      serving: fixture.serving,
      render: async () => ({
        kind: "refused",
        diagnostic: refusal,
        boundary: { declarationSlot: "app.tsx#Page", siteId: "s3" },
      }),
    });
    expect(
      await openFrames(refused, openRequest(attempt("b"), "A"), new AbortController().signal),
    ).toEqual([
      {
        kind: "failure",
        attemptId: attempt("b"),
        eligible: false,
        diagnostic: refusal,
        boundary: { declarationSlot: "app.tsx#Page", siteId: "s3" },
      },
    ]);
    const noRenderer = bootstrapHost({ serving: fixture.serving });
    expect(
      (
        await openFrames(noRenderer, openRequest(attempt("c"), "A"), new AbortController().signal)
      )[0],
    ).toMatchObject({
      kind: "unavailable",
      diagnostic: {
        code: "KST_SSR_BOOTSTRAP_UNAVAILABLE",
        params: { reason: "renderer-unavailable" },
      },
    });
    expect(noRenderer.resolveAttempt(attempt("c")).ok).toBe(false);
  });

  it("cancellation of a blocked render releases the pin, scope and retained bindings", async () => {
    const fixture = fakeServing({ A: "image-a" }, "A");
    const bindingReleases: string[] = [];
    const retainPending = vi.fn((_image: ReleaseImageId, handle: string) => () => {
      bindingReleases.push(handle);
    });
    let started!: () => void;
    const rendering = new Promise<void>((resolve) => {
      started = resolve;
    });
    let observedAbort = false;
    const host = bootstrapHost({
      serving: fixture.serving,
      pins: PINS,
      retainPending,
      render: (request) =>
        new Promise((resolve) => {
          request.retainQueryBinding("binding-1");
          started();
          request.signal.addEventListener("abort", () => {
            observedAbort = true;
            resolve({ kind: "cancelled" });
          });
        }),
    });
    const controller = new AbortController();
    const open = openFrames(host, openRequest(attempt("a"), "A"), controller.signal);
    await rendering;
    expect(retainPending).toHaveBeenCalledWith(fixture.images.get("A"), "binding-1");
    expect(fixture.holds.get(fixture.images.get("A")!)).toBe(1);
    controller.abort();
    expect(await open).toEqual([]);
    expect(observedAbort).toBe(true);
    expect(bindingReleases).toEqual(["binding-1"]);
    expect(fixture.holds.get(fixture.images.get("A")!)).toBe(0);
    expect(host.resolveAttempt(attempt("a"))).toEqual({
      ok: false,
      diagnostic: {
        code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
        fault: "system",
        repairId: "reload-current-release",
        params: { reason: "host-released", cause: "cancelled" },
      },
    });
  });

  it("settle ends the lease; late, unknown and malformed attempts refuse with their reasons", async () => {
    const fixture = fakeServing({ A: "image-a" }, "A");
    const host = bootstrapHost({
      serving: fixture.serving,
      pins: PINS,
      render: async () => complete(),
    });
    await openFrames(host, openRequest(attempt("a"), "A"), new AbortController().signal);
    const live = host.resolveAttempt(attempt("a"));
    expect(live.ok).toBe(true);
    if (!live.ok) return;
    const pin = live.lease.pinExact();
    expect(pin.releaseImageId).toBe(fixture.images.get("A"));
    pin.release();
    expect(
      host.settle({ revision: 1, kind: "settle", attemptId: attempt("a"), outcome: "transferred" }),
    ).toEqual({ revision: 1, kind: "settled", attemptId: attempt("a"), known: true });
    expect(fixture.holds.get(fixture.images.get("A")!)).toBe(0);
    expect(() => live.lease.pinExact()).toThrow(/released/u);
    expect(host.resolveAttempt(attempt("a"))).toMatchObject({
      ok: false,
      diagnostic: { code: "KST_BOOTSTRAP_EXCHANGE_REFUSED", params: { reason: "terminal" } },
    });
    expect(host.resolveAttempt(attempt("f"))).toMatchObject({
      ok: false,
      diagnostic: { params: { reason: "not-issued" } },
    });
    expect(host.resolveAttempt("pba1_forged")).toMatchObject({
      ok: false,
      diagnostic: { params: { reason: "not-issued" } },
    });
    // A settled attempt id cannot be reopened.
    expect(
      (await openFrames(host, openRequest(attempt("a"), "A"), new AbortController().signal))[0],
    ).toMatchObject({
      kind: "unavailable",
      diagnostic: { code: "KST_BOOTSTRAP_EXCHANGE_REFUSED", params: { reason: "terminal" } },
    });
  });

  it("a reserved reload target renders its own release although another is current", async () => {
    const fixture = fakeServing({ B: "image-b", C: "image-c" }, "B");
    const seen: ReleaseImageId[] = [];
    const host = bootstrapHost({
      serving: fixture.serving,
      render: async (request) => {
        seen.push(request.releaseImageId);
        return complete();
      },
    });
    expect(
      host.reserve({ revision: 1, kind: "reserve", attemptId: attempt("b"), versionId: "B" }),
    ).toEqual({
      revision: 1,
      kind: "reserved",
      attemptId: attempt("b"),
      releaseImageId: fixture.images.get("B"),
    });
    fixture.setCurrent("C");
    const frames = await openFrames(
      host,
      openRequest(attempt("b"), "B", true),
      new AbortController().signal,
    );
    expect(frames[0]).toMatchObject({ kind: "shell", releaseImageId: fixture.images.get("B") });
    expect(seen).toEqual([fixture.images.get("B")]);
    expect(
      (
        await openFrames(host, openRequest(attempt("d"), "B", true), new AbortController().signal)
      )[0],
    ).toMatchObject({
      kind: "unavailable",
      diagnostic: { code: "KST_RELOAD_TARGET_UNAVAILABLE", params: { reason: "missing" } },
    });
    expect(
      (
        await openFrames(host, openRequest(attempt("b"), "B", true), new AbortController().signal)
      )[0],
    ).toMatchObject({
      kind: "unavailable",
      diagnostic: { code: "KST_RELOAD_TARGET_UNAVAILABLE", params: { reason: "terminal" } },
    });
  });

  it("sheds the oldest non-current leases for pin width and records why", () => {
    const fixture = fakeServing({ A: "image-a", B: "image-b", C: "image-c" }, "C");
    const host = bootstrapHost({ serving: fixture.serving });
    host.reserve({ revision: 1, kind: "reserve", attemptId: attempt("a"), versionId: "A" });
    host.reserve({ revision: 1, kind: "reserve", attemptId: attempt("b"), versionId: "B" });
    host.reserve({ revision: 1, kind: "reserve", attemptId: attempt("c"), versionId: "C" });
    host.reserve({ revision: 1, kind: "reserve", attemptId: attempt("d"), versionId: "A" });
    expect(host.shedOldest()).toBe(true);
    expect(fixture.holds.get(fixture.images.get("A")!)).toBe(0);
    for (const id of [attempt("a"), attempt("d")]) {
      expect(host.resolveAttempt(id)).toMatchObject({
        ok: false,
        diagnostic: {
          code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
          params: { reason: "host-released", cause: "pin-width-shed" },
        },
      });
    }
    expect(host.resolveAttempt(attempt("b")).ok).toBe(true);
    expect(host.shedOldest()).toBe(true);
    // Only the current image's lease remains; it is never shed.
    expect(host.shedOldest()).toBe(false);
    expect(host.resolveAttempt(attempt("c")).ok).toBe(true);
  });
});

describe("host bootstrap lease bounds (UiBootstrapHost)", () => {
  it("answers a lease shed during its render with the coded host cause, not an empty answer", async () => {
    const fixture = fakeServing({ A: "image-a", B: "image-b" }, "B");
    let started!: () => void;
    const rendering = new Promise<void>((resolve) => {
      started = resolve;
    });
    const host = bootstrapHost({
      serving: fixture.serving,
      render: (request) =>
        new Promise((resolve) => {
          started();
          request.signal.addEventListener("abort", () => resolve({ kind: "cancelled" }));
        }),
    });
    const open = openFrames(host, openRequest(attempt("a"), "A"), new AbortController().signal);
    await rendering;
    expect(host.shedOldest()).toBe(true);
    expect(await open).toEqual([
      {
        kind: "unavailable",
        attemptId: attempt("a"),
        diagnostic: {
          code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
          fault: "system",
          repairId: "reload-current-release",
          params: { reason: "host-released", cause: "pin-width-shed" },
        },
      },
    ]);
    expect(fixture.holds.get(fixture.images.get("A")!)).toBe(0);
  });

  it("refuses coded when an image has operations but no consistent scope source; no operations means no scope", async () => {
    const fixture = fakeServing({ A: "image-a" }, "A");
    const inconsistent = new UiBootstrapHost({
      tenantId: "tenant-ui-bootstrap",
      serving: fixture.serving,
      currentSession: () => ({ sessionId: "session-a", incarnation: 1 }),
      scopeSource: () => ({ kind: "operations", pins: undefined }),
      retainPending: () => () => undefined,
      renderPort: fakePort(async () => complete()),
    });
    const refused = await openFrames(
      inconsistent,
      openRequest(attempt("a"), "A"),
      new AbortController().signal,
    );
    expect(refused[0]).toMatchObject({
      kind: "unavailable",
      diagnostic: {
        code: "KST_QUERY_HOST_AUTHORITY_FAILED",
        params: { reason: "program-source-unavailable" },
      },
    });
    expect(fixture.holds.get(fixture.images.get("A")!)).toBe(0);
    const seen: UiRenderRequestV1[] = [];
    const none = bootstrapHost({
      serving: fixture.serving,
      render: async (request) => {
        seen.push(request);
        return complete();
      },
    });
    await openFrames(none, openRequest(attempt("b"), "A"), new AbortController().signal);
    expect(seen[0]!.scope).toBeNull();
  });

  it("releases an idle lease the gateway never settles after the retention bound plus grace", async () => {
    const fixture = fakeServing({ A: "image-a", B: "image-b" }, "A");
    const timers = controlledSchedule();
    let unblock!: () => void;
    const host = bootstrapHost({
      serving: fixture.serving,
      schedule: (ms, run) => timers.schedule(ms, run),
      render: () =>
        new Promise((resolve) => {
          unblock = () => resolve(complete());
        }),
    });
    // A reserved target idles until its open; an answered document idles until settle.
    host.reserve({ revision: 1, kind: "reserve", attemptId: attempt("e"), versionId: "B" });
    expect([...timers.armed.values()].map((timer) => timer.ms)).toEqual([
      UI_BOOTSTRAP_SETTLE_DEADLINE_MS,
    ]);
    expect(UI_BOOTSTRAP_SETTLE_DEADLINE_MS).toBeGreaterThan(60_000);
    const open = openFrames(host, openRequest(attempt("a"), "A"), new AbortController().signal);
    await vi.waitFor(() => expect(unblock).toBeTypeOf("function"));
    // A running render is bounded by the render deadline and its gateway connection, not by the idle deadline.
    expect([...timers.armed.values()].map((timer) => timer.ms)).toEqual([
      UI_BOOTSTRAP_SETTLE_DEADLINE_MS,
      UI_BOOTSTRAP_RENDER_DEADLINE_MS,
    ]);
    unblock();
    await open;
    expect([...timers.armed.values()].map((timer) => timer.ms)).toEqual([
      UI_BOOTSTRAP_SETTLE_DEADLINE_MS,
      UI_BOOTSTRAP_SETTLE_DEADLINE_MS,
    ]);
    timers.fire();
    for (const id of [attempt("a"), attempt("e")]) {
      expect(host.resolveAttempt(id)).toMatchObject({
        ok: false,
        diagnostic: {
          code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
          params: { reason: "host-released", cause: "settle-deadline" },
        },
      });
    }
    expect(fixture.holds.get(fixture.images.get("A")!)).toBe(0);
    expect(fixture.holds.get(fixture.images.get("B")!)).toBe(0);
    // Settling clears the deadline.
    host.reserve({ revision: 1, kind: "reserve", attemptId: attempt("d"), versionId: "B" });
    host.settle({ revision: 1, kind: "settle", attemptId: attempt("d"), outcome: "released" });
    expect(timers.armed.size).toBe(0);
  });

  // A lease retires with its scope: `UiBootstrapLease.retireScope` (ui-bootstrap-lease.ts
  // ~:228) is a no-op while the lease's own scope hold is live, because `holdQueryScope`/`retireQueryScope`
  // (query-scope.ts) only call a runtime's `retireScope` once the LAST hold on a shared scope releases — and
  // the lease never releases its own hold except from inside `UiBootstrapLease.release()`. So an external
  // scope/session retirement (e.g. an ordinary query attachment that shares the lease's narrowing, later
  // disconnecting) cannot itself end a still-open lease: the code's actual semantics are "retirement waits
  // for the lease", not "the attempt retires with its scope" as the plan prose might suggest read alone.
  it("an external scope retirement waits for a live lease's own release: the attempt stays live and its retained binding survives", async () => {
    const fixture = fakeServing({ A: "image-a" }, "A");
    const bindingReleases: string[] = [];
    const retainPending = vi.fn((_image: ReleaseImageId, handle: string) => () => {
      bindingReleases.push(handle);
    });
    let started!: () => void;
    const rendering = new Promise<void>((resolve) => {
      started = resolve;
    });
    let finishRender!: (result: UiRenderResultV1) => void;
    const session = { sessionId: "session-lease-bounds-retire", incarnation: 1 };
    const host = bootstrapHost({
      serving: fixture.serving,
      pins: PINS,
      session: () => session,
      retainPending,
      render: (request) =>
        new Promise((resolve) => {
          request.retainQueryBinding("binding-1");
          finishRender = resolve;
          started();
        }),
    });
    const opening = openFrames(host, openRequest(attempt("a"), "A"), new AbortController().signal);
    await rendering;
    expect(retainPending).toHaveBeenCalledWith(fixture.images.get("A"), "binding-1");

    // An ordinary query attachment shares the lease's exact scope (same tenant/pins/session
    // narrowing — the sole `mintQueryScope` chokepoint dedupes on it) and later retires ITS OWN
    // hold, e.g. because the browser disconnected.
    const request: RequestCtx = Object.freeze({
      tenantId: "tenant-ui-bootstrap",
      me: null,
      requestId: "external-hold",
    });
    const minted = mintQueryScope(request, PINS, session);
    expect(minted.ok).toBe(true);
    if (!minted.ok) return;
    const version = "lease-bounds-retire-test" as QueryVersionId;
    const authorized = authorizeQueryScopeAttachment(
      minted.scope,
      request,
      PINS,
      session,
      version,
      version,
    );
    expect(authorized.ok).toBe(true);
    if (!authorized.ok) return;
    let externalPinReleased = false;
    const held = holdQueryScope(authorized.authorization, { retireScope() {} }, () => {
      externalPinReleased = true;
    });
    expect(held.ok).toBe(true);
    if (!held.ok) return;
    expect(retireQueryScope(held.hold)).toEqual({ ok: true });
    expect(externalPinReleased).toBe(true);

    // The lease's own hold on that same scope is still live, so retirement waited for it: the
    // attempt is not released, its retained binding is not dropped, and the scope the lease holds
    // is still the current one for this narrowing (not quarantined/replaced).
    expect(host.resolveAttempt(attempt("a")).ok).toBe(true);
    expect(bindingReleases).toEqual([]);
    expect(mintQueryScope(request, PINS, session)).toEqual({ ok: true, scope: minted.scope });

    // Only the attempt's own ordinary completion (settle) releases the retained binding.
    finishRender(complete());
    await opening;
    expect(bindingReleases).toEqual([]);
    host.settle({ revision: 1, kind: "settle", attemptId: attempt("a"), outcome: "transferred" });
    expect(bindingReleases).toEqual(["binding-1"]);
  });
});

// Frames leave as the render writes; the render deadline before and after the shell; the host half of refusal after the shell.
describe("host bootstrap progressive answer (UiBootstrapHost)", () => {
  const PENDING = {
    hydrationId: "t0-2",
    boundary: { declarationSlot: "app.tsx#Page", siteId: "s2" },
  };
  const REFUSAL = {
    code: "KST_ACTION_DURING_RENDER",
    fault: "user" as const,
    repairId: "move-managed-operation-out-of-render",
    params: { referenceId: "r1" },
  };

  /** A render that writes its shell and one chunk, then waits for `finish` (or its signals). */
  function heldRender() {
    let finish!: (result: UiRenderResultV1) => void;
    let request!: UiRenderRequestV1;
    let begin!: () => void;
    const started = new Promise<void>((resolve) => {
      begin = resolve;
    });
    const render: FakeRender = (seen) =>
      new Promise<UiRenderResultV1>((resolveResult) => {
        request = seen;
        finish = resolveResult;
        begin();
      });
    return {
      render,
      started,
      finish: (result: UiRenderResultV1) => finish(result),
      request: () => request,
    };
  }

  it("emits the shell and each chunk as the render writes them, before the render settles", async () => {
    const fixture = fakeServing({ A: "image-a" }, "A");
    const held = heldRender();
    const host = bootstrapHost({ serving: fixture.serving, render: held.render });
    const frames: UiBootstrapFrameV1[] = [];
    const open = host.open(
      openRequest(attempt("a"), "A"),
      new AbortController().signal,
      (frame) => {
        frames.push(frame);
      },
    );
    await held.started;
    held
      .request()
      .emit.shell('<main><!--$--><template id="pl-t0-2"></template><!--pl-t0-2--><!--/--></main>', {
        routeId: "root",
        hydrationScript: UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
        headHtml: "",
      });
    expect(frames.map((frame) => frame.kind)).toEqual(["shell"]);
    held.request().emit.chunk('<template id="t0-2"><p>second</p></template>');
    expect(frames.map((frame) => frame.kind)).toEqual(["shell", "chunk"]);
    held.finish({ kind: "complete", failedFragments: [], handledErrors: [] });
    await open;
    expect(frames.map((frame) => frame.kind)).toEqual(["shell", "chunk", "final"]);
    expect(frames[0]).toMatchObject({
      kind: "shell",
      hydrationScript: UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
      route: { routeId: "root" },
    });
    expect(frames[2]).toEqual({
      kind: "final",
      attemptId: attempt("a"),
      failedFragments: [],
      handledErrors: [],
    });
    // The whole answer reads back through the gateway's reader in sequence.
    const bytes = new TextEncoder().encode(frames.map(encodeUiBootstrapFrameV1).join(""));
    expect(readAnswer(bytes, attempt("a"))).toEqual(frames);
  });

  it("the render deadline before the shell cancels the render and answers KST_SSR_RENDER_TIMEOUT; after the shell the render ends at its deadline", async () => {
    const fixture = fakeServing({ A: "image-a" }, "A");
    const timers = controlledSchedule();
    const before = heldRender();
    const early = bootstrapHost({
      serving: fixture.serving,
      schedule: (ms, run) => timers.schedule(ms, run),
      render: before.render,
    });
    const opening = openFrames(
      early,
      openRequest(attempt("a"), "A", false, 12_000),
      new AbortController().signal,
    );
    await before.started;
    // The host's render deadline is the gateway's remaining budget.
    expect([...timers.armed.values()].map((timer) => timer.ms)).toEqual([12_000]);
    before.request().signal.addEventListener("abort", () => before.finish({ kind: "cancelled" }));
    timers.fire();
    expect(before.request().signal.aborted).toBe(true);
    expect(before.request().deadline.aborted).toBe(false);
    expect(await opening).toEqual([
      {
        kind: "failure",
        attemptId: attempt("a"),
        eligible: false,
        boundary: null,
        diagnostic: {
          code: "KST_SSR_RENDER_TIMEOUT",
          fault: "user",
          repairId: "shorten-ssr-render",
          params: { deadlineMs: 30_000 },
        },
      },
    ]);

    const after = heldRender();
    const late = bootstrapHost({
      serving: fixture.serving,
      schedule: (ms, run) => timers.schedule(ms, run),
      render: after.render,
    });
    const streaming = openFrames(
      late,
      openRequest(attempt("b"), "A"),
      new AbortController().signal,
    );
    await after.started;
    after.request().emit.shell("<main>shell</main>", {
      routeId: "root",
      hydrationScript: UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
      headHtml: "",
    });
    after.request().deadline.addEventListener("abort", () =>
      after.finish({
        kind: "deadline",
        failedFragments: [FAILED_FRAGMENT],
        handledErrors: [],
        pendingFragments: [PENDING],
      }),
    );
    timers.fire();
    // After the shell the render is abandoned by its deadline, not cancelled; the lease stays for the gateway.
    expect(after.request().signal.aborted).toBe(false);
    const frames = await streaming;
    expect(frames.map((frame) => frame.kind)).toEqual(["shell", "deadline"]);
    expect(frames[1]).toEqual({
      kind: "deadline",
      attemptId: attempt("b"),
      failedFragments: [FAILED_FRAGMENT],
      handledErrors: [],
      pendingFragments: [PENDING],
    });
    expect(late.resolveAttempt(attempt("b")).ok).toBe(true);
  });

  it("a refusal after the shell ends the answer with the refused frame; a foreign boundary is incomplete", async () => {
    const fixture = fakeServing({ A: "image-a" }, "A");
    const refusedAt =
      (siteId: string): FakeRender =>
      async (request) => {
        request.emit.shell("<main>shell</main>", {
          routeId: "root",
          hydrationScript: UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
          headHtml: "",
        });
        return {
          kind: "refused-after-shell",
          diagnostic: REFUSAL,
          boundary: { declarationSlot: "app.tsx#Page", siteId },
          failedFragments: [FAILED_FRAGMENT],
          handledErrors: [HANDLED_ERROR],
        };
      };
    const host = bootstrapHost({ serving: fixture.serving, render: refusedAt("s3") });
    const frames = await openFrames(
      host,
      openRequest(attempt("a"), "A"),
      new AbortController().signal,
    );
    expect(frames.slice(1)).toEqual([
      {
        kind: "refused",
        attemptId: attempt("a"),
        diagnostic: REFUSAL,
        boundary: { declarationSlot: "app.tsx#Page", siteId: "s3" },
        failedFragments: [FAILED_FRAGMENT],
        handledErrors: [HANDLED_ERROR],
      },
    ]);
    expect(
      readAnswer(
        new TextEncoder().encode(frames.map(encodeUiBootstrapFrameV1).join("")),
        attempt("a"),
      ),
    ).toEqual(frames);
    const foreign = bootstrapHost({ serving: fixture.serving, render: refusedAt("nope") });
    expect(
      (
        await openFrames(foreign, openRequest(attempt("b"), "A"), new AbortController().signal)
      ).slice(1),
    ).toEqual([
      {
        kind: "incomplete",
        attemptId: attempt("b"),
        diagnostic: {
          code: "KST_SSR_BOOTSTRAP_UNAVAILABLE",
          fault: "system",
          repairId: "report-system-fault",
          params: { reason: "invalid-render-result" },
        },
      },
    ]);
    // A write after the answer's terminal outcome or a second shell is refused output.
    const twice = bootstrapHost({
      serving: fixture.serving,
      render: async (request) => {
        request.emit.shell("<main>a</main>", {
          routeId: "root",
          hydrationScript: UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
          headHtml: "",
        });
        request.emit.shell("<main>b</main>", {
          routeId: "root",
          hydrationScript: UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
          headHtml: "",
        });
        return { kind: "complete", failedFragments: [], handledErrors: [] };
      },
    });
    expect(
      (await openFrames(twice, openRequest(attempt("c"), "A"), new AbortController().signal)).map(
        (frame) => frame.kind,
      ),
    ).toEqual(["shell", "incomplete"]);
  });

  it("a lease the host releases after the shell ends the answer incomplete with the host cause", async () => {
    const fixture = fakeServing({ A: "image-a", B: "image-b" }, "B");
    const held = heldRender();
    const host = bootstrapHost({ serving: fixture.serving, render: held.render });
    const opening = openFrames(host, openRequest(attempt("a"), "A"), new AbortController().signal);
    await held.started;
    held.request().emit.shell("<main>shell</main>", {
      routeId: "root",
      hydrationScript: UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
      headHtml: "",
    });
    held.request().signal.addEventListener("abort", () => held.finish({ kind: "cancelled" }));
    expect(host.shedOldest()).toBe(true);
    expect((await opening).slice(1)).toEqual([
      {
        kind: "incomplete",
        attemptId: attempt("a"),
        diagnostic: {
          code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
          fault: "system",
          repairId: "reload-current-release",
          params: { reason: "host-released", cause: "pin-width-shed" },
        },
      },
    ]);
    expect(fixture.holds.get(fixture.images.get("A")!)).toBe(0);
  });

  it("the frame reader admits only one attempt's in-sequence frames and treats EOF before the terminal as incomplete", () => {
    const encode = (...frames: unknown[]) =>
      new TextEncoder().encode(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(""));
    const shell = {
      kind: "shell",
      attemptId: attempt("a"),
      releaseImageId: "image",
      uiPlanDigest: "digest",
      clientScopeEpoch: "epoch",
      route: { pathname: "/", search: "", routeId: "root" },
      hydration: { renderId: "t", clientOnlySlots: [], derivedRegions: [] },
      hydrationScript: UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
      headHtml: "",
      html: "<main></main>",
    };
    const chunk = { kind: "chunk", attemptId: attempt("a"), html: '<template id="t1"></template>' };
    const final = {
      kind: "final",
      attemptId: attempt("a"),
      failedFragments: [],
      handledErrors: [],
    };
    const csr = { kind: "csr", attemptId: attempt("a"), reason: "route-unmatched" };
    // Frames split across reads, even inside a multi-byte character, complete in order.
    const reader = new UiBootstrapFrameReaderV1(attempt("a"));
    const bytes = encode(shell, { ...chunk, html: "<p>é</p>" }, final);
    const split = bytes.indexOf(0xc3) + 1;
    expect(reader.push(bytes.subarray(0, split)).map((frame) => frame.kind)).toEqual(["shell"]);
    expect(reader.push(bytes.subarray(split)).map((frame) => frame.kind)).toEqual([
      "chunk",
      "final",
    ]);
    expect(() => reader.end()).not.toThrow();
    const refuses = (...frames: unknown[]) => {
      const refusing = new UiBootstrapFrameReaderV1(attempt("a"));
      expect(() => {
        refusing.push(encode(...frames));
        refusing.end();
      }).toThrow();
    };
    refuses(chunk, final); // chunk before the shell
    refuses(shell, csr); // a pre-shell terminal after the shell
    refuses(shell, chunk); // EOF before the terminal frame
    refuses(csr, csr); // anything after the terminal frame
    refuses({ ...shell, attemptId: attempt("b") }, final); // another attempt
    const refused = {
      kind: "refused",
      attemptId: attempt("a"),
      diagnostic: REFUSAL,
      boundary: null,
      failedFragments: [FAILED_FRAGMENT],
      handledErrors: [HANDLED_ERROR],
    };
    refuses(shell, { ...refused, failedFragments: [FAILED_FRAGMENT, FAILED_FRAGMENT] });
    refuses(shell, { ...refused, handledErrors: undefined });
    refuses(shell, { ...final, hydrationScript: "x" }); // a frame outside its closed shape
    // Server observation evidence rides on shell and chunk frames only, as plain JSON objects.
    const table = {
      attempt: attempt("a"),
      offset: { rows: 0, instances: 0, sites: 0, containers: 0 },
      containers: [],
      sites: [],
      instances: [],
      rows: [],
    };
    const observed = new UiBootstrapFrameReaderV1(attempt("a"));
    const owned = observed.push(
      encode(
        { ...shell, observation: table },
        { ...chunk, observation: { attempt: "malformed" } },
        final,
      ),
    );
    expect(owned.map((frame) => ("observation" in frame ? frame.observation : undefined))).toEqual([
      table,
      { attempt: "malformed" },
      undefined,
    ]);
    refuses(shell, { ...final, observation: table });
    refuses({ ...shell, observation: [table] }, final);
    refuses(shell, { ...chunk, observation: null }, final);
    refuses(shell, { ...chunk, observations: table }, final);
    // A non-object, over-deep or over-bound value is a coded refusal (KST_SSR_BOOTSTRAP_UNAVAILABLE at its path).
    const coded = (observation: unknown) => {
      try {
        ownUiBootstrapFrameV1({ ...chunk, observation });
      } catch (error) {
        expect(error).toBeInstanceOf(UiBootstrapFrameErrorV1);
        expect((error as UiBootstrapFrameErrorV1).diagnostic).toMatchObject({
          code: "KST_SSR_BOOTSTRAP_UNAVAILABLE",
          params: { reason: "invalid-host-answer" },
        });
        return (error as UiBootstrapFrameErrorV1).field;
      }
      throw new Error("expected a coded refusal");
    };
    expect(coded([table])).toBe("ui bootstrap chunk frame.observation");
    expect(coded({ a: [[[[[[[[1]]]]]]]] })).toBe(
      "ui bootstrap chunk frame.observation.a[0][0][0][0][0][0][0] (depth)",
    );
    expect(coded({ ...table, rows: Array.from({ length: 200_000 }, () => [0, null]) })).toBe(
      "ui bootstrap chunk frame.observation (size)",
    );
    refuses({
      kind: "deadline",
      attemptId: attempt("a"),
      failedFragments: [],
      handledErrors: [],
      pendingFragments: [],
    });
    const partial = new UiBootstrapFrameReaderV1(attempt("a"));
    partial.push(encode(csr).subarray(0, 10));
    expect(() => partial.end()).toThrow(/inside a frame/u);
  });
});

// Real ServerHost: bearer-authenticated routes, attempt-header resolution and width shedding.
describe("host bootstrap routes (ServerHost)", () => {
  const TENANT = "tenant-ui-bootstrap-host";
  const TOKEN = "ui-bootstrap-test-bearer-000";
  // A loadable ES module for the plan's server entry. These tests inject the render port, so the
  // executor never installs it (UI modules install lazily on the first real render).
  const UI_SERVER_SOURCE = "export default function Page() { return null; }\n";
  const nativeDataBytes = nativeSolidDataOperationsEntryBytesOf(
    admitNativeSolidDataOperationsArtifact({
      revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
      serverReferences: [],
      queries: [],
      actions: [],
      reads: [],
      activeView: [],
      exports: [],
      router: {
        rootRouteId: "root",
        routes: [{ routeId: "root", pathContract: "/", children: [], preloadQueryUseSiteIds: [] }],
      },
      routes: [{ routeId: "root", pathContract: "/" }],
    }),
  );
  const rows: AuthoredSiteRosterRow[] = [
    {
      kind: "declaration",
      nfKind: "ComponentDecl",
      ref: { container: { kind: "module", modulePath: "app.tsx" }, siteId: "s0" },
      sourceParent: null,
      occurrencePath: [{ parentKind: "Module", role: "statement", index: 0 }],
      contentId: hash("Page"),
      span: { start: 0, end: 90 },
      declarations: [{ scope: "module", modulePath: "app.tsx", localName: "Page" }],
    },
  ];
  const roster = authoredSiteRoster({
    revision: 1,
    head: {
      sessionId: "s",
      walEpoch: "e",
      seq: 0,
      projectId: `npr2_b3:${hash("project").slice(3)}`,
    },
    rows,
  });
  const plan = admitUiPlanV1({
    revision: 1,
    sourceRosterId: roster.rosterId,
    compilerInputId: hash("inputs"),
    nativeDataDigest: hashCanonicalId("b3:", nativeDataBytes),
    entry: {
      server: { entryKey: SERVER, exportName: "default", declarationSlot: "app.tsx#Page" },
      client: { entryKey: CLIENT, exportName: "default", declarationSlot: "app.tsx#Page" },
    },
    modules: [
      {
        entryKey: SERVER,
        digest: hashCanonicalId("b3:", new TextEncoder().encode(UI_SERVER_SOURCE)),
        side: "server",
      },
      { entryKey: CLIENT, digest: hash("client"), side: "client" },
    ],
    sites: [
      {
        site: rows[0]!.ref,
        placement: "server",
        initial: "ssr",
        server: { entryKey: SERVER, exportName: "default", declarationSlot: "app.tsx#Page" },
        client: null,
        errorOwner: null,
        recovery: "authored-error",
        queryUseSiteIds: [],
        reasons: [],
      },
    ],
    slots: [],
    regions: [],
    routeIds: ["root"],
    queryUseSiteIds: [],
    renderAuthority: "permissive-node-managed-reads",
    retention: "ineligible",
  });
  const artifact = (v: string): VersionArtifact => ({
    v,
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes: [],
    residue: [],
    nfProto: new Uint8Array([0]),
    nativeSolidDataOperations: nativeDataBytes,
    uiArtifact: encodeUiArtifactV1({
      plan,
      sourceRoster: roster,
      serverModules: { [SERVER]: UI_SERVER_SOURCE },
    }),
    assets: [
      {
        path: "ui-client.js",
        contentType: "text/javascript",
        bytesBase64: Buffer.from("client").toString("base64"),
        contentId: hashCanonicalId("b3:", Buffer.from("client")),
      },
    ],
  });

  let root: string;
  let store: FsArtifactStore;
  const hosts: ServerHost[] = [];
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-ui-bootstrap-"));
    store = new FsArtifactStore(root);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const host of hosts.splice(0)) await host.close();
    await rm(root, { recursive: true, force: true });
  });

  async function makeHost(extra: Partial<HostConfig> = {}): Promise<ServerHost> {
    const host = new ServerHost({
      tenantId: TENANT,
      artifactRoot: root,
      port: 0,
      authToken: TOKEN,
      pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
      budgets: { allocPerRequest: 0, residueDeadlineMs: 2000 },
      enableUiPlanBinding: true,
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      ...extra,
    });
    hosts.push(host);
    await host.listen();
    return host;
  }
  const post = (host: ServerHost, path: string, body: unknown, bearer = true) =>
    fetch(`http://127.0.0.1:${host.port()}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(bearer ? { authorization: `Bearer ${TOKEN}` } : {}),
      },
      body: JSON.stringify(body),
    });

  it("serves the bootstrap routes only to the bearer and renders the named release over NDJSON", async () => {
    await store.publish(artifact("v-a"));
    const seen: UiRenderRequestV1[] = [];
    const host = await makeHost({
      uiRenderPort: fakePort(async (request) => {
        seen.push(request);
        return complete({ routeId: "root" });
      }),
    });
    await host.activate("v-a");
    const body = {
      revision: 1,
      kind: "open",
      attemptId: attempt("a"),
      versionId: "v-a",
      url: "http://127.0.0.1:3000/",
      reserved: false,
      renderBudgetMs: UI_BOOTSTRAP_RENDER_DEADLINE_MS,
    };
    expect((await post(host, UI_BOOTSTRAP_PATHS_V1.open, body, false)).status).toBe(401);
    expect((await post(host, UI_BOOTSTRAP_PATHS_V1.reserve, body)).status).toBe(400);
    const response = await post(host, UI_BOOTSTRAP_PATHS_V1.open, body);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    const frames = readAnswer(new Uint8Array(await response.arrayBuffer()), attempt("a"));
    expect(ssrAnswer(frames)).toMatchObject({
      kind: "ssr",
      html: "<p>hello</p>",
      shell: { route: { routeId: "root" } },
    });
    // No operation/query declarations: no scope source and therefore no scope.
    expect(seen[0]!.scope).toBeNull();
    expect(seen[0]!.uiPlan.plan).toEqual(plan);
  });

  it("refuses attempt-scoped requests that do not name a live lease instead of serving the current image", async () => {
    await store.publish(artifact("v-a"));
    const host = await makeHost();
    await host.activate("v-a");
    const response = await fetch(`http://127.0.0.1:${host.port()}/_server/query-refresh`, {
      method: "POST",
      headers: { "content-type": "application/json", [UI_BOOTSTRAP_ATTEMPT_HEADER]: attempt("9") },
      body: "{}",
    });
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({
      revision: 1,
      kind: "bootstrap-refused",
      diagnostic: {
        code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
        fault: "system",
        repairId: "reload-current-release",
        params: { reason: "not-issued" },
      },
    });
  });

  it("sheds the oldest bootstrap lease when pin width would block activation", async () => {
    for (const v of ["v-a", "v-b", "v-c"]) await store.publish(artifact(v));
    const host = await makeHost({ livePinWidth: 2 });
    await host.activate("v-a");
    expect(
      await (
        await post(host, UI_BOOTSTRAP_PATHS_V1.reserve, {
          revision: 1,
          kind: "reserve",
          attemptId: attempt("a"),
          versionId: "v-a",
        })
      ).json(),
    ).toMatchObject({ kind: "reserved" });
    await host.activate("v-b");
    expect(
      await (
        await post(host, UI_BOOTSTRAP_PATHS_V1.reserve, {
          revision: 1,
          kind: "reserve",
          attemptId: attempt("b"),
          versionId: "v-b",
        })
      ).json(),
    ).toMatchObject({ kind: "reserved" });
    // A (leased) + B (leased, current) fill width 2; C would exceed it without shedding.
    await expect(host.activate("v-c")).resolves.toMatchObject({ versionId: "v-c" });
    const exchange = (id: UiBootstrapAttemptIdV1) =>
      fetch(`http://127.0.0.1:${host.port()}/_server/query-refresh`, {
        method: "POST",
        headers: { "content-type": "application/json", [UI_BOOTSTRAP_ATTEMPT_HEADER]: id },
        body: "{}",
      });
    const refused = await exchange(attempt("a"));
    expect(refused.status).toBe(410);
    expect(((await refused.json()) as { diagnostic: unknown }).diagnostic).toMatchObject({
      code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
      params: { reason: "host-released", cause: "pin-width-shed" },
    });
    // B's lease survives: its exchange passes attempt resolution (this host has no anonymous
    // perimeter, so query ingress then refuses 403 on its own).
    expect((await exchange(attempt("b"))).status).toBe(403);
  });

  it.each(["node", "without-async-context"] as const)(
    "an attempt-scoped application request keeps its image and captured session after B activates (%s)",
    async (context) => {
      // Edge's host-JS provider loses the store even synchronously inside run().
      // Exercise the real HTTP handler, including concurrent requests and awaited dispatch.
      if (context === "without-async-context") {
        vi.spyOn(AsyncLocalStorage.prototype, "getStore").mockReturnValue(undefined);
      }
      const reservation = createServer();
      await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
      const port = (reservation.address() as AddressInfo).port;
      await new Promise<void>((resolve) => reservation.close(() => resolve()));
      const origin = `http://127.0.0.1:${port}`;
      const profile = validateAnonymousPerimeterConfig({
        localAppId: `local-app:${TENANT}`,
        bindAddress: "127.0.0.1",
        advertisedBaseUrl: origin,
        origin,
        cors: { kind: "none" },
        zeroVehicle: "none",
      });
      if ("refusal" in profile) throw new Error(profile.refusal.message);
      // One operator module route (reached with the perimeter bearer) whose answer names its image.
      const served = (v: string): VersionArtifact => ({
        ...artifact(v),
        routes: [
          {
            path: "who",
            handler: { kind: "module", module: "module.js", export: "who", id: "who" },
            envelope: { name: "who", effects: [] },
            ...nativeModuleProjection(),
          },
        ],
        ...nativeModuleFields(
          `export function who() { return { served: ${JSON.stringify(v)} }; }\n`,
          ["who"],
        ),
      });
      await store.publish(served("v-a"));
      await store.publish(served("v-b"));
      const host = await makeHost({
        port,
        anonymousPerimeter: profile.ok,
        anonymousPerimeterRecordSink: () => undefined,
        rpcShellEnabled: true,
        applicationDatabasePort: applicationDatabasePortForClient({
          async query() {
            return { rows: [] };
          },
        }),
        uiRenderPort: { render: async () => ({ kind: "unmatched" }) },
      });
      await host.activate("v-a");
      const sessionA = host.anonymousSessionIncarnation();
      // Unmatched route: the CSR answer keeps the lease on A for the exact-release document.
      const opened = await post(host, UI_BOOTSTRAP_PATHS_V1.open, {
        revision: 1,
        kind: "open",
        attemptId: attempt("a"),
        versionId: "v-a",
        url: `${origin}/`,
        reserved: false,
        renderBudgetMs: UI_BOOTSTRAP_RENDER_DEADLINE_MS,
      });
      expect(readAnswer(new Uint8Array(await opened.arrayBuffer()), attempt("a"))).toEqual([
        { kind: "csr", attemptId: attempt("a"), reason: "route-unmatched" },
      ]);
      await host.activate("v-b");
      const sessionB = host.anonymousSessionIncarnation();
      expect(sessionB).not.toEqual(sessionA);
      await (
        await post(host, UI_BOOTSTRAP_PATHS_V1.reserve, {
          revision: 1,
          kind: "reserve",
          attemptId: attempt("b"),
          versionId: "v-b",
        })
      ).arrayBuffer();

      const post2 = (path: string, body: unknown, headers: Record<string, string>) =>
        fetch(`${origin}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, ...headers },
          body: JSON.stringify(body),
        });
      const scoped = { [UI_BOOTSTRAP_ATTEMPT_HEADER]: attempt("a") };
      // Image: concurrent application requests, with and without the attempt header.
      const bearer = { authorization: `Bearer ${TOKEN}` };
      const [attemptWho, ordinaryWho] = await Promise.all([
        post2("/who", {}, { ...scoped, ...bearer }),
        post2("/who", {}, bearer),
      ]);
      expect(attemptWho.status).toBe(200);
      expect(await attemptWho.json()).toMatchObject({ value: { served: "v-a" } });
      expect(await ordinaryWho.json()).toMatchObject({ value: { served: "v-b" } });

      // Session: query ingress mints its anonymous context from the host session source.
      const sessions = vi.spyOn(host, "anonymousSessionIncarnation");
      const refresh = (headers: Record<string, string>) =>
        post2("/_server/query-refresh", { bindings: ["b1"] }, headers);
      await (await refresh(scoped)).arrayBuffer();
      const scopedSessions = sessions.mock.results.map((result) => JSON.stringify(result.value));
      expect(scopedSessions.length).toBeGreaterThan(0);
      expect(new Set(scopedSessions)).toEqual(new Set([JSON.stringify(sessionA)]));
      sessions.mockClear();
      const concurrent = await Promise.all([
        refresh(scoped),
        refresh({ [UI_BOOTSTRAP_ATTEMPT_HEADER]: attempt("b") }),
        refresh({}),
      ]);
      for (const response of concurrent) await response.arrayBuffer();
      expect(new Set(sessions.mock.results.map((result) => JSON.stringify(result.value)))).toEqual(
        new Set([JSON.stringify(sessionA), JSON.stringify(sessionB)]),
      );

      // Hold A's request at awaited body I/O, release its lease, then complete the body.
      // Its later session lookup must remain absent even while B is still live.
      let resolvePinned!: () => void;
      const pinned = new Promise<void>((resolve) => {
        resolvePinned = resolve;
      });
      const pinExact = UiBootstrapLease.prototype.pinExact;
      vi.spyOn(UiBootstrapLease.prototype, "pinExact").mockImplementation(function (
        this: UiBootstrapLease,
      ) {
        const result = pinExact.call(this);
        resolvePinned();
        return result;
      });
      let resolveAnswer!: (status: number) => void;
      let rejectAnswer!: (error: Error) => void;
      const answer = new Promise<number>((resolve, reject) => {
        resolveAnswer = resolve;
        rejectAnswer = reject;
      });
      const held = httpRequest(
        `${origin}/_server/query-refresh`,
        {
          method: "POST",
          headers: { "content-type": "application/json", origin, ...scoped },
        },
        (response) => {
          response.resume();
          response.once("end", () => resolveAnswer(response.statusCode!));
        },
      );
      held.on("error", rejectAnswer);
      try {
        held.flushHeaders();
        await pinned;
        await (
          await post(host, UI_BOOTSTRAP_PATHS_V1.settle, {
            revision: 1,
            kind: "settle",
            attemptId: attempt("a"),
            outcome: "released",
          })
        ).arrayBuffer();
        sessions.mockClear();
        held.end(JSON.stringify({ bindings: ["b1"] }));
        expect(await answer).toBe(403);
        expect(sessions.mock.results.map((result) => result.value)).toEqual([undefined]);
      } finally {
        held.destroy();
      }
    },
  );
});
