import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import { createInvocationTransportPort } from "@karst/client-runtime";
import type { ClientRevisionBootDiagnostic } from "@karst/atlas";
import { build } from "esbuild";
import { chromium } from "playwright";
import { describe, expect, it, vi } from "vitest";

import {
  assertProgramRuntimeCensus,
  assertProjectBrowserCensus,
  UI_STYLESHEET,
  buildProjectBrowserBundle,
  PROJECT_BROWSER_REQUIRED_INPUTS,
} from "../build.mjs";
import {
  createProjectBrowserClient,
  followProjectBootstrapFailure,
  projectFeedReconnectDelay,
  startProjectBrowserDocument,
  ownProjectReleaseCommitResult,
  PROJECT_BROWSER_RELOADED_FROM_KEY,
  projectStopReloads,
  ProjectReleaseRollbackFailure,
  type ProjectDocumentFence,
  type TransactionalProjectReleaseInstaller,
} from "../src/project-browser-client";
import {
  INTERPRETED_SUCCESSOR_PATH_V1,
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_DIAGNOSTIC_PATH,
  PROJECT_BROWSER_PATHS_V1,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  PROJECT_SHELL_IDENTITY_HEADER,
  ownProjectBrowserDiagnosticV1,
  ownProjectBrowserReleaseEventV1,
  ownProjectBrowserClientStateRequestV1,
  ownProjectBrowserReleaseV1,
  ownProjectBrowserSnapshotV1,
  ownProjectShellAssetManifestV5,
  type ProjectBrowserAssetV1,
  type ProjectBrowserClientStateRequestV1,
  type ProjectBrowserClientStateResponseV1,
  type ProjectBrowserCursorV1,
  type ProjectBrowserReleaseV1,
} from "../src/project-browser-protocol";
import {
  grantDigest,
  ownBootstrapShellGrantV1,
  ownProjectBrowserBootstrapV1,
  PROJECT_BOOTSTRAP_ATTEMPT_HEADER,
  type ProjectBrowserBootstrapV1,
} from "../src/project-bootstrap-protocol";
import {
  createProjectBrowserTransport,
  type ProjectBrowserTransport,
} from "../src/project-browser-transport";
import { asciiJavaScript } from "../../../scripts/ascii-javascript.mjs";
import { ProjectShellAssets } from "../src/project-shell-assets";
import { installPublicEnvironment } from "../src/project-bootstrap";
import { PUBLIC_ENVIRONMENT_GLOBAL } from "@karst/nf-core/public-environment";
import {
  BASE as ATTACHMENT_BASE,
  composition as attachmentComposition,
  selectionAt,
  successorOf,
} from "../../atlas/test/attachment-selection-fixtures";
import { createAttachmentSelectionHolderV1 } from "../src/attachment-selection-holder";

const PROJECT_ID = `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const VERSION_1 = `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const VERSION_2 = `b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const VERSION_3 = `b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const PUBLICATION_1 = `pp1_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const PUBLICATION_2 = `pp1_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const PUBLICATION_3 = `pp1_b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const encoder = new TextEncoder();

function digest(bytes: Uint8Array): `b3:${string}` {
  return hashCanonicalId("b3:", bytes) as `b3:${string}`;
}

const revisionBytes = encoder.encode('{"revision":1}');
const styleBytes = encoder.encode("body{color:CanvasText}");

function asset(
  path: string,
  bytes: Uint8Array,
  mediaType: ProjectBrowserAssetV1["mediaType"],
): ProjectBrowserAssetV1 {
  return Object.freeze({ path, digest: digest(bytes), bytes: bytes.byteLength, mediaType });
}

function release(versionId = VERSION_1): ProjectBrowserReleaseV1 {
  return Object.freeze({
    projectId: PROJECT_ID,
    versionId,
    publicationRef:
      versionId === VERSION_1
        ? PUBLICATION_1
        : versionId === VERSION_2
          ? PUBLICATION_2
          : PUBLICATION_3,
    revision: asset("/assets/client-revision.json", revisionBytes, "application/json"),
    stylesheet: asset(`/__karst/stylesheet/input/${digest(styleBytes)}`, styleBytes, "text/css"),
  });
}

const bounds = Object.freeze({
  sseMaxEventBytes: 32_768,
  sseMaxFieldBytes: 32_768,
  immutableCacheEntries: 2,
  immutableCacheBytes: 1_024,
  immutableAssetBytes: 512,
});

const bootstrap: ProjectBrowserBootstrapV1 = Object.freeze({
  revision: 2,
  browserOrigin: "http://127.0.0.1:4411",
  browserClientId: `pbc1_${"6".repeat(32)}`,
  paths: PROJECT_BROWSER_PATHS_V1,
  bounds,
});

function cursor(seq: number, epoch = "host1"): ProjectBrowserCursorV1 {
  return Object.freeze({ epoch, seq });
}

function responseHeaders(value: ProjectBrowserReleaseV1): Record<string, string> {
  return {
    [PROJECT_BROWSER_PROJECT_HEADER]: value.projectId,
    [PROJECT_BROWSER_VERSION_HEADER]: value.versionId,
    [PROJECT_BROWSER_PUBLICATION_HEADER]: value.publicationRef,
    [PROJECT_BROWSER_REVISION_HEADER]: value.revision.digest,
    [PROJECT_BROWSER_STYLESHEET_HEADER]: value.stylesheet.digest,
  };
}

function fakeTransport(
  input: {
    readonly snapshot?: (settled: boolean) => ReturnType<typeof ownProjectBrowserSnapshotV1>;
    readonly state?: (
      request: ProjectBrowserClientStateRequestV1,
    ) => ProjectBrowserClientStateResponseV1;
    readonly open?: (lastEventId: string | undefined, signal: AbortSignal) => Promise<Response>;
  } = {},
): ProjectBrowserTransport {
  return {
    cachedAssetCount: 0,
    programGateway: () => {
      throw new Error("no program gateway in this test");
    },
    cachedAssetBytes: 0,
    invocationFor: () =>
      createInvocationTransportPort(async () => ({
        ok: false,
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        message: "test invocation unavailable",
        repair: { id: "retry-after", params: { phase: "pre-accept" } },
      })),
    queryFor: () => ({
      beginRead: () => () => undefined,
      open: () => ({
        dispose() {
          /* test transport */
        },
      }),
    }),
    openEvents:
      input.open ??
      (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        )),
    requestSnapshot: async (_signal, settled = false) =>
      input.snapshot?.(settled) ??
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    postClientState: async (request) =>
      input.state?.(request) ?? {
        revision: 1,
        kind: request.kind === "installed" ? "installed-eligible" : "client-held",
        cursor: request.cursor,
        projectId: request.projectId,
        versionId: request.versionId,
      },
    readImmutableAsset: async () => new Uint8Array(),
  };
}

function fenceHarness(): { fence: ProjectDocumentFence; values: boolean[] } {
  const values: boolean[] = [];
  return {
    fence: {
      setFenced(value) {
        values.push(value);
      },
    },
    values,
  };
}

function installerHarness(
  input: {
    readonly failVersion?: string;
    readonly retainedVersion?: string;
    readonly poisonedVersion?: string;
    readonly reloadRequiredVersion?: string;
  } = {},
): {
  installer: TransactionalProjectReleaseInstaller;
  commits: string[];
  fresh: string[];
  discards: string[];
} {
  const commits: string[] = [];
  const fresh: string[] = [];
  const discards: string[] = [];
  return {
    commits,
    fresh,
    discards,
    installer: {
      async prepare(value) {
        if (value.versionId === input.failVersion) throw new Error("candidate failed");
        if (value.versionId === input.reloadRequiredVersion) {
          throw Object.assign(new Error("cold preparation needs a fresh document"), {
            code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
            params: { kind: "reload-required" },
          });
        }
        return {
          commit() {
            if (value.versionId === input.retainedVersion)
              return { outcome: "retained-last-good" as const };
            if (value.versionId === input.poisonedVersion)
              return { outcome: "rollback-failed" as const };
            commits.push(value.versionId);
            return { outcome: "committed" as const };
          },
          abort() {
            /* candidate-only cleanup */
          },
        };
      },
      discardPoisoned() {
        discards.push("discarded");
      },
      async prepareFresh(value) {
        fresh.push(value.versionId);
        return {
          commit() {
            commits.push(value.versionId);
            return { outcome: "committed" as const };
          },
          abort() {
            /* fresh candidate cleanup */
          },
        };
      },
    },
  };
}

/** These documents have no Helm chrome; open the History tab as the chrome would. */
function showHistoryTab(document: Document): void {
  const host = document.querySelector<HTMLElement>("[data-history]")!;
  host.setAttribute("role", "tabpanel");
  host.hidden = false;
  document.querySelector<HTMLElement>("[data-helm-shell]")!.dataset.tab = "history";
}

describe("project browser protocol and transport", () => {
  it("owns the retained browser release only on a held client-state report", () => {
    const held = {
      revision: 1,
      kind: "held",
      cursor: cursor(2),
      projectId: PROJECT_ID,
      versionId: VERSION_2,
      runningVersionId: VERSION_1,
    };
    expect(ownProjectBrowserClientStateRequestV1(held)).toEqual(held);
    expect(() =>
      ownProjectBrowserClientStateRequestV1({ ...held, runningVersionId: "wrong" }),
    ).toThrow(/runningVersionId/);
    expect(() => ownProjectBrowserClientStateRequestV1({ ...held, kind: "installed" })).toThrow(
      /runningVersionId/,
    );
  });

  it("owns a reloading report's reason and an installed report's reloaded-from id", () => {
    const reloading = {
      revision: 1,
      kind: "reloading",
      cursor: cursor(2),
      projectId: PROJECT_ID,
      versionId: VERSION_2,
      reason: "library-changed",
    };
    expect(ownProjectBrowserClientStateRequestV1(reloading)).toEqual(reloading);
    const { reason: _reason, ...reasonless } = reloading;
    expect(() => ownProjectBrowserClientStateRequestV1(reasonless)).toThrow(/reason is required/);
    expect(() =>
      ownProjectBrowserClientStateRequestV1({ ...reloading, reason: "Library Changed" }),
    ).toThrow(/reason/);
    expect(() =>
      ownProjectBrowserClientStateRequestV1({ ...reloading, runningVersionId: VERSION_1 }),
    ).toThrow(/runningVersionId/);
    // `preview`: `true` or absent, on a reloading report only.
    expect(ownProjectBrowserClientStateRequestV1({ ...reloading, preview: true })).toEqual({
      ...reloading,
      preview: true,
    });
    for (const preview of [false, "yes"])
      expect(() => ownProjectBrowserClientStateRequestV1({ ...reloading, preview })).toThrow(
        /preview/,
      );
    const installed = {
      revision: 1,
      kind: "installed",
      cursor: cursor(2),
      projectId: PROJECT_ID,
      versionId: VERSION_2,
      reloadedFrom: `pbc1_${"a".repeat(32)}`,
    };
    expect(ownProjectBrowserClientStateRequestV1(installed)).toEqual(installed);
    expect(() =>
      ownProjectBrowserClientStateRequestV1({ ...installed, reloadedFrom: "pbc1_x" }),
    ).toThrow(/reloadedFrom/);
    expect(() => ownProjectBrowserClientStateRequestV1({ ...installed, kind: "held" })).toThrow(
      /reloadedFrom/,
    );
  });

  it("keeps an installed report's page timing only when well formed, and never refuses for it", () => {
    const installed = {
      revision: 1,
      kind: "installed",
      cursor: cursor(2),
      projectId: PROJECT_ID,
      versionId: VERSION_2,
    };
    const timed = {
      ...installed,
      receivedToAppliedMs: 110,
      visibility: "visible",
      blockedBeforeReceivedMs: 0,
    };
    expect(ownProjectBrowserClientStateRequestV1(timed)).toEqual(timed);
    for (const malformed of [
      { receivedToAppliedMs: -1, visibility: "prerender", blockedBeforeReceivedMs: -1 },
      { receivedToAppliedMs: 1.5, visibility: 1, blockedBeforeReceivedMs: 0.5 },
      { receivedToAppliedMs: 86_400_001, visibility: null, blockedBeforeReceivedMs: 86_400_001 },
      { receivedToAppliedMs: "110", visibility: "Visible", blockedBeforeReceivedMs: "3490" },
    ])
      expect(ownProjectBrowserClientStateRequestV1({ ...installed, ...malformed })).toEqual(
        installed,
      );
    // Only an installed report carries them.
    expect(() =>
      ownProjectBrowserClientStateRequestV1({
        ...installed,
        kind: "held",
        receivedToAppliedMs: 110,
      }),
    ).toThrow(/receivedToAppliedMs/);
  });

  it("owns the closed project wire and refuses extra keys or non-project paths", () => {
    expect(ownProjectBrowserBootstrapV1(bootstrap)).toEqual(bootstrap);
    expect(() => ownProjectBrowserBootstrapV1({ ...bootstrap, legacy: true })).toThrow(/extra key/);
    expect(() =>
      ownProjectBrowserBootstrapV1({
        ...bootstrap,
        runtimeAdapter: { path: "/runtime-selected-at-request-time.js" },
      }),
    ).toThrow(/extra key/);
    expect(() =>
      ownProjectBrowserBootstrapV1({
        ...bootstrap,
        paths: { ...PROJECT_BROWSER_PATHS_V1, events: "/__karst/other/events" },
      }),
    ).toThrow(/paths.events/);
    expect(() =>
      ownProjectBrowserReleaseEventV1({
        revision: 1,
        kind: "release",
        eventId: "pbe1.host1.2",
        cursor: cursor(1),
        release: release(),
      }),
    ).toThrow(/does not match cursor/);
  });

  it("owns a release event's and a snapshot's optional public environment: PUBLIC_ string values, frozen; empty stays distinct from absent", () => {
    const event = {
      revision: 1,
      kind: "release",
      eventId: "pbe1.host1.1",
      cursor: cursor(1),
      release: release(),
    };
    const snapshot = { revision: 1, kind: "snapshot", cursor: cursor(1), release: release() };
    // Absent: the values are unknown. `{}`: known, none.
    expect(ownProjectBrowserReleaseEventV1(event)).not.toHaveProperty("publicEnvironment");
    expect(ownProjectBrowserSnapshotV1(snapshot)).not.toHaveProperty("publicEnvironment");
    expect(
      ownProjectBrowserReleaseEventV1({ ...event, publicEnvironment: {} }).publicEnvironment,
    ).toEqual({});
    expect(
      ownProjectBrowserSnapshotV1({ ...snapshot, publicEnvironment: {} }).publicEnvironment,
    ).toEqual({});
    const publicEnvironment = { PUBLIC_DOCS_URL: "https://docs.example" };
    for (const owned of [
      ownProjectBrowserReleaseEventV1({ ...event, publicEnvironment }),
      ownProjectBrowserSnapshotV1({ ...snapshot, publicEnvironment }),
    ]) {
      expect(owned.publicEnvironment).toEqual(publicEnvironment);
      expect(Object.isFrozen(owned.publicEnvironment)).toBe(true);
    }
    expect(() =>
      ownProjectBrowserReleaseEventV1({ ...event, publicEnvironment: { SECRET: "s" } }),
    ).toThrow(/release\.publicEnvironment\.SECRET is not a public name/u);
    expect(() =>
      ownProjectBrowserSnapshotV1({ ...snapshot, publicEnvironment: { PUBLIC_N: 1 } }),
    ).toThrow(/snapshot\.publicEnvironment\.PUBLIC_N must be a string/u);
    expect(() => ownProjectBrowserSnapshotV1({ ...snapshot, publicEnvironment: null })).toThrow(
      /must be an object/u,
    );
  });

  it("owns a release event's optional follow: a call id, and a focus with no site or props", () => {
    const event = {
      revision: 1,
      kind: "release",
      eventId: "pbe1.host1.1",
      cursor: cursor(1),
      release: release(),
    };
    const callId = `ati1_b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const focus = { kind: "route", address: "/team", path: "src/routes/team.tsx" };
    expect(ownProjectBrowserReleaseEventV1(event)).not.toHaveProperty("follow");
    const owned = ownProjectBrowserReleaseEventV1({ ...event, follow: { callId, focus } });
    expect(owned.follow).toEqual({ callId, focus });
    expect(Object.isFrozen(owned.follow)).toBe(true);
    const component = {
      kind: "component",
      path: "src/card.tsx",
      routes: [],
      slot: "src/card.tsx#Card",
      name: "Card",
    };
    expect(
      ownProjectBrowserReleaseEventV1({ ...event, follow: { callId, focus: component } }).follow,
    ).toEqual({ callId, focus: component });
    // A save with no focus still names its call.
    expect(ownProjectBrowserReleaseEventV1({ ...event, follow: { callId } }).follow).toEqual({
      callId,
    });
    for (const follow of [
      { callId, focus, extra: true },
      { callId: "call-1", focus },
      { callId: `ati1_b3:${"A".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`, focus },
      { focus },
      { callId, focus: undefined },
      { callId, focus: { ...focus, address: "//elsewhere" } },
      null,
    ])
      expect(() => ownProjectBrowserReleaseEventV1({ ...event, follow })).toThrow(
        /follow is malformed|focus is malformed/u,
      );
    // A preview's focus may name a site and props; a save's never does.
    for (const sited of [
      { ...component, props: {} },
      { ...focus, site: { component: "Team", ids: ["s1"] } },
    ])
      expect(() =>
        ownProjectBrowserReleaseEventV1({ ...event, follow: { callId, focus: sited } }),
      ).toThrow(/release follow is malformed/u);
  });

  it("accepts a final project without CSS and refuses predecessor project identity", () => {
    const empty = {
      ...release(),
      stylesheet: asset("/__karst/stylesheet/empty", new Uint8Array(), "text/css"),
    };
    expect(ownProjectBrowserReleaseV1(empty)).toEqual(empty);
    expect(() =>
      ownProjectBrowserReleaseV1({
        ...empty,
        projectId: `prj_${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
    ).toThrow(/identity/);
  });

  it("accepts the bounded KST_SIGNAL_STATE_REINITIALIZED reset list without a repair and refuses a fabricated repair", () => {
    const diagnostic = {
      code: "KST_SIGNAL_STATE_REINITIALIZED",
      fault: "user" as const,
      message: "runtime signal continuity reset",
      params: {
        transferred: "0",
        totalResets: "64",
        listed: "64",
        truncated: "false",
        contradictions: "0",
        resets: Object.freeze(
          Array.from({ length: 64 }, (_, index) => `app.tsx/s${index}|ambiguous-origin`),
        ),
      },
    };
    expect(ownProjectBrowserDiagnosticV1(diagnostic)).toEqual(diagnostic);
    expect(() =>
      ownProjectBrowserDiagnosticV1({
        ...diagnostic,
        repair: { id: "report-system-fault" },
      }),
    ).toThrow(/repair is invalid/);
    expect(ownProjectBrowserDiagnosticV1({ ...diagnostic, page: "/stories" })).toEqual({
      ...diagnostic,
      page: "/stories",
    });
    expect(() => ownProjectBrowserDiagnosticV1({ ...diagnostic, page: 1 })).toThrow(/is invalid/);
    expect(() => ownProjectBrowserDiagnosticV1({ ...diagnostic, url: "/stories" })).toThrow(
      /extra key/,
    );
    // `preview`: `true` or absent.
    expect(ownProjectBrowserDiagnosticV1({ ...diagnostic, preview: true })).toEqual({
      ...diagnostic,
      preview: true,
    });
    for (const preview of [false, "yes"])
      expect(() => ownProjectBrowserDiagnosticV1({ ...diagnostic, preview })).toThrow(/is invalid/);
  });

  it("uses fetch SSE with Last-Event-ID and exact release headers", async () => {
    const seen: Array<{ url: string; headers: Headers }> = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      seen.push({ url: String(input as string | URL), headers });
      if (String(input as string | URL).endsWith("/events")) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      const body = JSON.parse(init.body as string) as ProjectBrowserClientStateRequestV1;
      return Response.json(
        {
          revision: 1,
          kind: "installed-eligible",
          cursor: body.cursor,
          projectId: body.projectId,
          versionId: body.versionId,
        },
        { headers: responseHeaders(release()) },
      );
    });
    const transport = createProjectBrowserTransport({ bootstrap, fetch, streamFetch: fetch });
    await transport.openEvents("pbe1.host1.1", new AbortController().signal);
    await transport.postClientState(
      {
        revision: 1,
        kind: "installed",
        cursor: cursor(1),
        projectId: PROJECT_ID,
        versionId: VERSION_1,
      },
      release(),
    );
    expect(seen[0]!.headers.get("last-event-id")).toBe("pbe1.host1.1");
    expect(seen[0]!.headers.get(PROJECT_BROWSER_CLIENT_HEADER)).toBe(bootstrap.browserClientId);
    expect(seen[1]!.headers.get(PROJECT_BROWSER_PROJECT_HEADER)).toBe(PROJECT_ID);
    expect(seen[1]!.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBe(VERSION_1);
    expect(seen[1]!.headers.get(PROJECT_BROWSER_PUBLICATION_HEADER)).toBe(PUBLICATION_1);
    expect(seen[1]!.headers.get(PROJECT_BROWSER_REVISION_HEADER)).toBe(release().revision.digest);
    expect(seen[1]!.headers.get(PROJECT_BROWSER_STYLESHEET_HEADER)).toBe(
      release().stylesheet.digest,
    );
    expect("EventSource" in globalThis).toBe(false);
  });

  it("server operations wait for the streamed bootstrap decision and a closed one never reaches the gateway", async () => {
    const selected = release();
    const fetch = vi.fn(async () => Response.json(null, { status: 500 }));
    const call = (transport: ReturnType<typeof createProjectBrowserTransport>) =>
      transport.invocationFor(selected).acceptServerReference!({
        serverReferenceId: "sha256:op",
        transport: "operation",
        args: [],
        signal: new AbortController().signal,
      });

    const closing = createProjectBrowserTransport({ bootstrap, fetch });
    let close!: (diagnostic: ClientRevisionBootDiagnostic | null) => void;
    closing.holdOperations!(
      new Promise((resolve) => {
        close = resolve;
      }),
    );
    const pending = call(closing);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetch).not.toHaveBeenCalled();
    close({
      code: "KST_SSR_REFUSED_AFTER_SHELL",
      fault: "user",
      message: "refused",
      params: { cause: "KST_ACTION_DURING_RENDER" },
      repairId: "fix-ssr-render",
    });
    expect(await pending).toMatchObject({ ok: false });
    expect(await call(closing)).toMatchObject({ ok: false });
    expect(fetch).not.toHaveBeenCalled();

    const opening = createProjectBrowserTransport({ bootstrap, fetch });
    let open!: (diagnostic: ClientRevisionBootDiagnostic | null) => void;
    opening.holdOperations!(
      new Promise((resolve) => {
        open = resolve;
      }),
    );
    const waiting = call(opening);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetch).not.toHaveBeenCalled();
    open(null);
    await waiting;
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("posts diagnostics with empty repair folded out and exact release headers", async () => {
    const seen: Array<{ url: string; init: RequestInit; headers: Headers }> = [];
    const selected = release();
    const diagnostic: ClientRevisionBootDiagnostic = {
      code: "KST_SIGNAL_STATE_REINITIALIZED",
      fault: "user",
      message: "runtime signal continuity reset",
      params: { totalResets: "1", resets: ["app.tsx/s0|ambiguous-origin"] },
      repairId: "",
    };
    const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      seen.push({ url: String(input as string | URL), init, headers: new Headers(init.headers) });
      return Response.json(
        { revision: 1, kind: "recorded" },
        { headers: responseHeaders(selected) },
      );
    });
    // Production passes `location.pathname`: never the query or fragment, cut at 200.
    const at = new URL(`https://app.test/${"p".repeat(300)}?token=secret#frag`);
    const transport = createProjectBrowserTransport({
      bootstrap,
      fetch,
      pagePath: () => at.pathname,
    });

    await transport.postDiagnostic!(selected, diagnostic);

    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe(`${bootstrap.browserOrigin}${PROJECT_BROWSER_DIAGNOSTIC_PATH}`);
    expect(seen[0]!.init.method).toBe("POST");
    expect(seen[0]!.headers.get("content-type")).toBe("application/json");
    expect(seen[0]!.headers.get(PROJECT_BROWSER_CLIENT_HEADER)).toBe(bootstrap.browserClientId);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_PROJECT_HEADER)).toBe(selected.projectId);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBe(selected.versionId);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_PUBLICATION_HEADER)).toBe(selected.publicationRef);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_REVISION_HEADER)).toBe(selected.revision.digest);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_STYLESHEET_HEADER)).toBe(
      selected.stylesheet.digest,
    );
    expect(JSON.parse(seen[0]!.init.body as string)).toEqual({
      code: diagnostic.code,
      fault: diagnostic.fault,
      message: diagnostic.message,
      params: diagnostic.params,
      page: `/${"p".repeat(199)}`,
    });
  });

  it("binds program server-operation requests to the exact selected release", async () => {
    const seen: Array<{ url: string; init: RequestInit; headers: Headers }> = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      seen.push({ url: String(input as string | URL), init, headers: new Headers(init.headers) });
      return Response.json(
        { saved: true },
        {
          headers: {
            "x-server-function-format": "8",
            "x-karst-invocation-id": "invocation-1",
          },
        },
      );
    });
    const transport = createProjectBrowserTransport({ bootstrap, fetch });
    const invocation = transport.invocationFor(release());

    expect(invocation.installSolidServerFunctionClient).toBeTypeOf("function");
    const accepted = await invocation.acceptServerReference!({
      serverReferenceId: "sha256:managed-action",
      args: Object.freeze([{ title: "retained" }]),
      signal: new AbortController().signal,
    });

    expect(accepted.ok).toBe(true);
    if (!accepted.ok) throw new Error("program server operation was refused");
    await expect(accepted.settlement).resolves.toMatchObject({
      status: "succeeded",
      result: { saved: true },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("http://127.0.0.1:4411/_server/data/sha256%3Amanaged-action");
    expect(seen[0]!.init.method).toBe("POST");
    expect(seen[0]!.headers.get(PROJECT_BROWSER_CLIENT_HEADER)).toBe(bootstrap.browserClientId);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_PROJECT_HEADER)).toBe(PROJECT_ID);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBe(VERSION_1);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_PUBLICATION_HEADER)).toBe(PUBLICATION_1);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_REVISION_HEADER)).toBe(release().revision.digest);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_STYLESHEET_HEADER)).toBe(
      release().stylesheet.digest,
    );
  });

  it("keeps invocation and query ports bound to the current release getter", async () => {
    const seen: Array<{ url: string; headers: Headers }> = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input as string | URL);
      const headers = new Headers(init.headers);
      seen.push({ url, headers });
      if (url.endsWith("/_server/query-refresh")) {
        return new Response(
          '{"index":0,"event":{"type":"ready","generation":1}}\n{"index":0,"event":{"type":"close","generation":1}}\n',
        );
      }
      return Response.json(
        { saved: true },
        {
          headers: {
            "x-server-function-format": "8",
            "x-karst-invocation-id": `invocation-${seen.length}`,
          },
        },
      );
    });
    const transport = createProjectBrowserTransport({ bootstrap, fetch, streamFetch: fetch });
    let current = release();
    const invocation = transport.invocationFor(current, () => current);
    const query = transport.queryFor(current, () => current);

    const invoke = async () => {
      const accepted = await invocation.acceptServerReference!({
        serverReferenceId: "sha256:managed-action",
        args: Object.freeze([]),
        signal: new AbortController().signal,
      });
      expect(accepted.ok).toBe(true);
      if (accepted.ok)
        await expect(accepted.settlement).resolves.toMatchObject({ status: "succeeded" });
    };
    const refresh = async () => {
      const events: unknown[] = [];
      let close!: () => void;
      const closed = new Promise<void>((resolve) => {
        close = resolve;
      });
      query.open(
        { binding: "bound-query" },
        {
          publish(event) {
            events.push(event);
            if (event.type === "close") close();
          },
        },
      );
      await closed;
      expect(events).toEqual([
        { type: "ready", generation: 1 },
        { type: "close", generation: 1 },
      ]);
    };

    await invoke();
    await refresh();
    current = release(VERSION_2);
    await invoke();
    await refresh();

    const invocationRequests = seen.filter((entry) => entry.url.includes("/_server/data/"));
    const queryRequests = seen.filter((entry) => entry.url.endsWith("/_server/query-refresh"));
    expect(
      invocationRequests.map((entry) => entry.headers.get(PROJECT_BROWSER_VERSION_HEADER)),
    ).toEqual([VERSION_1, VERSION_2]);
    expect(queryRequests.map((entry) => entry.headers.get(PROJECT_BROWSER_VERSION_HEADER))).toEqual(
      [VERSION_1, VERSION_2],
    );
  });

  it("binds the checked query refresh stream to the exact selected release", async () => {
    const selected = release(VERSION_2);
    const seen: Array<{ url: string; init: RequestInit; headers: Headers }> = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      seen.push({ url: String(input as string | URL), init, headers: new Headers(init.headers) });
      return new Response(
        '{"index":0,"event":{"type":"ready","generation":1}}\n{"index":0,"event":{"type":"close","generation":1}}\n',
      );
    });
    const transport = createProjectBrowserTransport({ bootstrap, fetch, streamFetch: fetch });
    const events: unknown[] = [];
    let close!: () => void;
    const closed = new Promise<void>((resolve) => {
      close = resolve;
    });
    transport.queryFor(selected).open(
      { binding: "bound-query" },
      {
        publish(event) {
          events.push(event);
          if (event.type === "close") close();
        },
      },
    );
    await closed;
    expect(events).toEqual([
      { type: "ready", generation: 1 },
      { type: "close", generation: 1 },
    ]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("http://127.0.0.1:4411/_server/query-refresh");
    expect(seen[0]!.init.method).toBe("POST");
    expect(seen[0]!.init.credentials).toBe("same-origin");
    expect(seen[0]!.init.body).toBe('{"bindings":["bound-query"]}');
    expect(seen[0]!.headers.get("content-type")).toBe("application/json");
    expect(seen[0]!.headers.get(PROJECT_BROWSER_CLIENT_HEADER)).toBe(bootstrap.browserClientId);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_PROJECT_HEADER)).toBe(PROJECT_ID);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBe(VERSION_2);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_PUBLICATION_HEADER)).toBe(PUBLICATION_2);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_REVISION_HEADER)).toBe(selected.revision.digest);
    expect(seen[0]!.headers.get(PROJECT_BROWSER_STYLESHEET_HEADER)).toBe(
      selected.stylesheet.digest,
    );
  });

  it("sends the feed and query refresh through the stream fetch, and other exchanges through fetch", async () => {
    const fetch = vi.fn(async () => Response.json(null, { status: 500 }));
    const streamed: Array<{ url: string; headers: Headers }> = [];
    const streamFetch = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      streamed.push({ url: String(input), headers: new Headers(init.headers) });
      return String(input).endsWith("/_server/query-refresh")
        ? new Response('{"index":0,"event":{"type":"ready","generation":1}}\n')
        : new Response("", { headers: { "content-type": "text/event-stream" } });
    });
    const transport = createProjectBrowserTransport({ bootstrap, fetch, streamFetch });
    expect(transport.streamFetch).toBe(streamFetch);
    await transport.openEvents("pbe1.host1.1", new AbortController().signal);
    const ready = new Promise<void>((resolve) => {
      transport.queryFor(release()).open({ binding: "bound-query" }, { publish: () => resolve() });
    });
    await ready;
    expect(streamed.map((entry) => entry.url)).toEqual([
      "http://127.0.0.1:4411/__karst/project/events",
      "http://127.0.0.1:4411/_server/query-refresh",
    ]);
    expect(streamed[0]!.headers.get("last-event-id")).toBe("pbe1.host1.1");
    for (const { headers } of streamed)
      expect(headers.get(PROJECT_BROWSER_CLIENT_HEADER)).toBe(bootstrap.browserClientId);
    expect(streamed[1]!.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBe(VERSION_1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reads immutable bytes once and serves defensive copies from the bounded cache", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(revisionBytes, {
          headers: { ...responseHeaders(release()), "content-type": "application/json" },
        }),
    );
    const transport = createProjectBrowserTransport({ bootstrap, fetch });
    const first = await transport.readImmutableAsset(release(), release().revision);
    first[0] = 0;
    const second = await transport.readImmutableAsset(release(), release().revision);
    expect(second).toEqual(revisionBytes);
    expect(fetch).toHaveBeenCalledOnce();
    expect(transport.cachedAssetCount).toBe(1);
    expect(transport.cachedAssetBytes).toBe(revisionBytes.byteLength);
  });

  it("reads an unchanged stylesheet once across releases; a reload-target read still fetches it", async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const version = new Headers(init?.headers).get(PROJECT_BROWSER_VERSION_HEADER);
      return new Response(styleBytes, {
        headers: {
          ...responseHeaders(release((version ?? VERSION_1) as `b3:${string}`)),
          "content-type": "text/css",
        },
      });
    });
    const transport = createProjectBrowserTransport({ bootstrap, fetch });
    expect(release(VERSION_2).stylesheet).toEqual(release().stylesheet);
    expect(await transport.readImmutableAsset(release(), release().stylesheet)).toEqual(styleBytes);
    expect(
      await transport.readImmutableAsset(release(VERSION_2), release(VERSION_2).stylesheet),
    ).toEqual(styleBytes);
    expect(fetch).toHaveBeenCalledOnce();
    expect(transport.cachedAssetCount).toBe(1);
    await transport.readImmutableAsset(
      release(VERSION_2),
      release(VERSION_2).stylesheet,
      undefined,
      { attemptId: `pba1_${"a".repeat(32)}` as never },
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("refuses a failed read, and a reload-target read whose headers name another release", async () => {
    const failed = createProjectBrowserTransport({
      bootstrap,
      fetch: async () => new Response(null, { status: 404 }),
    });
    await expect(failed.readImmutableAsset(release(), release().revision)).rejects.toThrow(
      /HTTP 404/,
    );
    // The service is the issuer of these digests: an ordinary read does not re-check the bytes.
    const other = createProjectBrowserTransport({
      bootstrap,
      fetch: async () =>
        new Response(revisionBytes, {
          headers: { ...responseHeaders(release(VERSION_2)), "content-type": "application/json" },
        }),
    });
    expect(await other.readImmutableAsset(release(), release().revision)).toEqual(revisionBytes);
    // A reload target's read is the check that the reserved target serves this release.
    await expect(
      other.readImmutableAsset(release(), release().revision, undefined, {
        attemptId: `pba1_${"a".repeat(32)}` as never,
      }),
    ).rejects.toThrow(/exact release headers/);
  });

  it("opens a new publication despite Chrome caching the same stylesheet with old release headers", async () => {
    const bundle = await build({
      entryPoints: [fileURLToPath(new URL("../src/project-browser-transport.ts", import.meta.url))],
      bundle: true,
      platform: "browser",
      format: "esm",
      write: false,
    });
    let current = release();
    let stylesheetReads = 0;
    const server = createServer((request, response) => {
      if (request.url === current.stylesheet.path) {
        stylesheetReads += 1;
        response.writeHead(200, {
          ...responseHeaders(current),
          "content-type": "text/css",
          "cache-control": "public, max-age=31536000, immutable",
        });
        response.end(styleBytes);
      } else if (request.url === "/transport.js") {
        response.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
        response.end(bundle.outputFiles![0]!.contents);
      } else {
        response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
        response.end("<!doctype html><main></main>");
      }
    });
    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (address === null || typeof address === "string")
        throw new Error("missing browser test address");
      const browserOrigin = `http://127.0.0.1:${address.port}`;
      const page = await browser.newPage();
      await page.goto(browserOrigin);
      // Seed the browser's real HTTP cache exactly as an older shell did.
      await page.evaluate(async (path) => {
        await (await fetch(path)).text();
      }, current.stylesheet.path);
      expect(stylesheetReads).toBe(1);
      current = { ...current, publicationRef: PUBLICATION_2 };
      await page.reload();
      const cachedPublication = await page.evaluate(
        async ({ path, header }) => {
          const response = await fetch(path);
          await response.text();
          return response.headers.get(header);
        },
        { path: current.stylesheet.path, header: PROJECT_BROWSER_PUBLICATION_HEADER },
      );
      expect(cachedPublication).toBe(PUBLICATION_1);
      expect(stylesheetReads).toBe(1);

      // Keep the browser's dynamic import outside Vite's Node-side import transform.
      const result = await page.evaluate(`(async () => {
        const { createProjectBrowserTransport } = await import("/transport.js");
        const release = ${JSON.stringify(current)};
        const transport = createProjectBrowserTransport({
          bootstrap: ${JSON.stringify({ ...bootstrap, browserOrigin })},
          fetch: window.fetch.bind(window),
        });
        const first = await transport.readImmutableAsset(release, release.stylesheet);
        first[0] = 0;
        const second = await transport.readImmutableAsset(release, release.stylesheet);
        return { css: new TextDecoder().decode(second), cachedAssets: transport.cachedAssetCount };
      })()`);
      expect(result).toEqual({ css: new TextDecoder().decode(styleBytes), cachedAssets: 1 });
      expect(stylesheetReads).toBe(2);
    } finally {
      await browser.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});

describe("project browser client-state transport", () => {
  it("sends a reloading report with keepalive so it outlives the replaced document", async () => {
    const sent: Array<{ kind: string; keepalive: boolean | undefined }> = [];
    const fetch = vi.fn(async (_input: RequestInfo | URL, init: RequestInit = {}) => {
      const body = JSON.parse(init.body as string) as ProjectBrowserClientStateRequestV1;
      sent.push({ kind: body.kind, keepalive: init.keepalive });
      return Response.json(
        {
          revision: 1,
          kind: body.kind === "installed" ? "installed-eligible" : "client-held",
          cursor: body.cursor,
          projectId: body.projectId,
          versionId: body.versionId,
        },
        { headers: responseHeaders(release()) },
      );
    });
    const transport = createProjectBrowserTransport({ bootstrap, fetch });
    await transport.postClientState(
      {
        revision: 1,
        kind: "installed",
        cursor: cursor(1),
        projectId: PROJECT_ID,
        versionId: VERSION_1,
      },
      release(),
    );
    await transport.postClientState(
      {
        revision: 1,
        kind: "reloading",
        cursor: cursor(1),
        projectId: PROJECT_ID,
        versionId: VERSION_1,
        reason: "library-changed",
      },
      release(),
    );
    expect(sent).toEqual([
      { kind: "installed", keepalive: undefined },
      { kind: "reloading", keepalive: true },
    ]);
  });
});

describe("project document client", () => {
  it("navigates on an explicit viewing switch before preparing or patching the application", async () => {
    const prepared = installerHarness();
    let reloads = 0;
    const client = createProjectBrowserClient({
      transport: fakeTransport(),
      installer: prepared.installer,
      fence: fenceHarness().fence,
      bounds,
      reloadDocument() {
        reloads += 1;
      },
    });
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(1),
          release: release(),
        }),
      ),
    ).toBe("installed");
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
          reload: "document",
        }),
      ),
    ).toBe("stale");
    expect(reloads).toBe(1);
    expect(prepared.commits).toEqual([VERSION_1]);
    expect(client.activeRelease?.versionId).toBe(VERSION_1);
  });
  it("holds the installed release when preserving local input blocks a viewing reload", async () => {
    const prepared = installerHarness();
    const client = createProjectBrowserClient({
      transport: fakeTransport(),
      installer: prepared.installer,
      fence: fenceHarness().fence,
      bounds,
      reloadDocument: () => false,
    });
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
          reload: "document",
        }),
      ),
    ).toBe("held");
    expect(client.phase).toBe("held");
    expect(client.activeRelease?.versionId).toBe(VERSION_1);
    expect(prepared.commits).toEqual([VERSION_1]);
  });

  it("navigates on a reconnect replay that crossed a viewing switch", async () => {
    const prepared = installerHarness();
    let reloads = 0;
    const next = release(VERSION_3);
    const replay = {
      revision: 1,
      kind: "release",
      eventId: "pbe1.host1.3",
      cursor: cursor(3),
      release: next,
      reload: "document",
    };
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        open: async () =>
          new Response(
            `id: ${replay.eventId}\nevent: release\ndata: ${JSON.stringify(replay)}\n\n`,
            { headers: { "content-type": "text/event-stream" } },
          ),
      }),
      installer: prepared.installer,
      fence: fenceHarness().fence,
      bounds,
      reconnectDelay: () => null,
      reloadDocument() {
        reloads += 1;
      },
    });
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(1),
          release: release(),
        }),
      ),
    ).toBe("installed");
    await client.start();
    expect(reloads).toBe(1);
    expect(prepared.commits).toEqual([VERSION_1]);
    expect(client.activeRelease?.versionId).toBe(VERSION_1);
  });
  // A commit that finishes in its task runs unfenced: no input event can be dispatched inside it.
  // One that awaits finds the mount fenced at its first await.
  it.each(["in its task", "across an await"] as const)(
    "keeps a healthy predecessor interactive during preparation and a commit %s fenced only while it awaits",
    async (commitKind) => {
      const fenced = fenceHarness();
      let finishPreparation!: () => void;
      let reachedPreparation!: () => void;
      const preparing = new Promise<void>((resolve) => {
        reachedPreparation = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        finishPreparation = resolve;
      });
      const installer = installerHarness().installer;
      const originalPrepare = installer.prepare;
      const atCommit: (boolean | undefined)[] = [];
      let fencesBeforeSuccessor = 0;
      installer.prepare = async (value) => {
        if (value.versionId === VERSION_2) {
          reachedPreparation();
          await pending;
        } else {
          expect(fenced.values.at(-1)).toBe(true);
        }
        const prepared = await originalPrepare(value);
        if (value.versionId !== VERSION_2) return prepared;
        return {
          ...prepared,
          ...(commitKind === "in its task"
            ? {
                commit() {
                  atCommit.push(fenced.values.at(-1));
                  return prepared.commit();
                },
              }
            : {
                async commit() {
                  atCommit.push(fenced.values.at(-1));
                  await Promise.resolve();
                  atCommit.push(fenced.values.at(-1));
                  return prepared.commit();
                },
              }),
        };
      };
      const client = createProjectBrowserClient({
        transport: fakeTransport(),
        installer,
        fence: fenced.fence,
        bounds,
      });
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(1),
          release: release(),
        }),
      );
      const successor = client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      );
      await preparing;
      expect(client.activeRelease?.versionId).toBe(VERSION_1);
      expect(fenced.values.at(-1)).toBe(false);
      fencesBeforeSuccessor = fenced.values.filter((value) => value).length;
      finishPreparation();
      expect(await successor).toBe("installed");
      expect(client.activeRelease?.versionId).toBe(VERSION_2);
      expect(fenced.values.at(-1)).toBe(false);
      const fencesInSuccessor =
        fenced.values.filter((value) => value).length - fencesBeforeSuccessor;
      if (commitKind === "in its task") {
        expect(atCommit).toEqual([false]);
        expect(fencesInSuccessor).toBe(0);
      } else {
        expect(atCommit).toEqual([false, true]);
        expect(fencesInSuccessor).toBe(1);
      }
    },
  );

  // Chrome blurs an element whose ancestor turns inert; the fence restores focus and selection.
  it("restores focus and text selection inside the mount when the inert fence lifts", async () => {
    const bundle = await build({
      stdin: {
        contents: `export { elementProjectDocumentFence } from ${JSON.stringify(fileURLToPath(new URL("../src/project-browser-client.ts", import.meta.url)))};`,
        resolveDir: fileURLToPath(new URL(".", import.meta.url)),
        loader: "ts",
      },
      bundle: true,
      platform: "browser",
      format: "iife",
      globalName: "fenceModule",
      write: false,
    });
    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><main><input id="field" value="hello world">
        <div id="editable" contenteditable>abcdef</div></main><button id="outside">x</button>`);
      await page.addScriptTag({ content: bundle.outputFiles![0]!.text });
      const result = await page.evaluate(async () => {
        const frame = () =>
          new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
        const { elementProjectDocumentFence } = (
          globalThis as unknown as {
            fenceModule: {
              elementProjectDocumentFence: typeof import("../src/project-browser-client").elementProjectDocumentFence;
            };
          }
        ).fenceModule;
        const fence = elementProjectDocumentFence(document.querySelector("main")!);
        const field = document.getElementById("field") as HTMLInputElement;
        const editable = document.getElementById("editable")!;
        const active = () => document.activeElement?.id || document.activeElement?.tagName;
        const out: Record<string, unknown> = {};

        field.focus();
        field.setSelectionRange(2, 5);
        fence.setFenced(true);
        fence.setFenced(true);
        await frame();
        out.whileFenced = active();
        fence.setFenced(false);
        out.restored = [active(), field.selectionStart, field.selectionEnd];

        editable.focus();
        const range = document.createRange();
        range.setStart(editable.firstChild!, 1);
        range.setEnd(editable.firstChild!, 3);
        document.getSelection()!.removeAllRanges();
        document.getSelection()!.addRange(range);
        fence.setFenced(true);
        await frame();
        fence.setFenced(false);
        out.editable = [active(), document.getSelection()!.toString()];

        // Focus the user moved outside the mount while fenced is never taken back.
        field.focus();
        fence.setFenced(true);
        document.getElementById("outside")!.focus();
        fence.setFenced(false);
        out.movedAway = active();

        // An element the successor removed is not refocused.
        field.focus();
        fence.setFenced(true);
        field.remove();
        await frame();
        fence.setFenced(false);
        out.removed = active();
        return out;
      });
      expect(result).toEqual({
        whileFenced: "BODY",
        restored: ["field", 2, 5],
        editable: ["editable", "bc"],
        movedAway: "outside",
        removed: "BODY",
      });
    } finally {
      await browser.close();
    }
  });

  // The client decides the fence in Node; the fence itself and the person's click run in Chrome.
  it("blocks a trusted click on the mount while a commit that awaits is in flight", async () => {
    const bundle = await build({
      stdin: {
        contents: `export { elementProjectDocumentFence } from ${JSON.stringify(fileURLToPath(new URL("../src/project-browser-client.ts", import.meta.url)))};`,
        resolveDir: fileURLToPath(new URL(".", import.meta.url)),
        loader: "ts",
      },
      bundle: true,
      platform: "browser",
      format: "iife",
      globalName: "fenceModule",
      write: false,
    });
    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      const page = await browser.newPage();
      await page.setContent(
        `<!doctype html><main><button id="app" style="width:200px;height:60px">app</button></main>`,
      );
      await page.addScriptTag({ content: bundle.outputFiles![0]!.text });
      await page.evaluate(() => {
        const scope = globalThis as unknown as {
          fenceModule: {
            elementProjectDocumentFence: typeof import("../src/project-browser-client").elementProjectDocumentFence;
          };
          mountFence: ProjectDocumentFence;
          clicks: number;
        };
        scope.clicks = 0;
        document.getElementById("app")!.addEventListener("click", () => (scope.clicks += 1));
        scope.mountFence = scope.fenceModule.elementProjectDocumentFence(
          document.querySelector("main")!,
        );
      });
      // Each fence write reaches the page in order; `written` settles once all have.
      let written: Promise<unknown> = Promise.resolve();
      const fence: ProjectDocumentFence = {
        setFenced(value) {
          written = written.then(() =>
            page.evaluate((fenced) => {
              (globalThis as unknown as { mountFence: ProjectDocumentFence }).mountFence.setFenced(
                fenced,
              );
            }, value),
          );
        },
      };
      const box = (await page.locator("#app").boundingBox())!;
      const click = async (): Promise<number> => {
        await written;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        return page.evaluate(() => (globalThis as unknown as { clicks: number }).clicks);
      };
      let committing!: () => void;
      const inCommit = new Promise<void>((resolve) => {
        committing = resolve;
      });
      let finishCommit!: () => void;
      const commitHeld = new Promise<void>((resolve) => {
        finishCommit = resolve;
      });
      const installer = installerHarness().installer;
      const originalPrepare = installer.prepare;
      installer.prepare = async (value) => {
        const prepared = await originalPrepare(value);
        if (value.versionId !== VERSION_2) return prepared;
        return {
          ...prepared,
          async commit() {
            committing();
            await commitHeld;
            return prepared.commit();
          },
        };
      };
      const client = createProjectBrowserClient({
        transport: fakeTransport(),
        installer,
        fence,
        bounds,
      });
      const snapshot = (seq: number, versionId: typeof VERSION_1) =>
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(seq),
          release: release(versionId),
        });
      expect(await client.installSnapshot(snapshot(1, VERSION_1))).toBe("installed");
      expect(await click()).toBe(1);
      const successor = client.installSnapshot(snapshot(2, VERSION_2));
      await inCommit;
      expect(await click()).toBe(1);
      finishCommit();
      expect(await successor).toBe("installed");
      expect(await click()).toBe(2);
    } finally {
      await browser.close();
    }
  });

  // Live mounts follow an in-place successor's reveal; the install never waits for them.
  it("announces an in-place successor to live program mounts before it commits, and a failed announcement never fails the install", async () => {
    const trace: string[] = [];
    const fenced = fenceHarness();
    const installer = installerHarness().installer;
    const originalPrepare = installer.prepare;
    installer.prepare = async (value) => {
      const prepared = await originalPrepare(value);
      return {
        ...prepared,
        successorClientImageId: `client-${value.versionId}`,
        commit() {
          trace.push(`commit ${value.versionId}`);
          return prepared.commit();
        },
      };
    };
    let failing = false;
    const client = createProjectBrowserClient({
      transport: fakeTransport(),
      installer,
      fence: fenced.fence,
      bounds,
      announceReveal(successor, successorClientImageId) {
        trace.push(
          `announce ${successor.versionId} ${successorClientImageId} over ${client.activeRelease?.versionId ?? "none"}` +
            ` fenced=${String(fenced.values.at(-1))}`,
        );
        if (failing) throw new Error("announcement failed");
      },
    });
    const snapshot = (seq: number, versionId: typeof VERSION_1) =>
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(seq),
        release: release(versionId),
      });
    // A cold first installation reveals no successor of a mounted release: nothing is announced.
    expect(await client.installSnapshot(snapshot(1, VERSION_1))).toBe("installed");
    expect(await client.installSnapshot(snapshot(2, VERSION_2))).toBe("installed");
    failing = true;
    expect(await client.installSnapshot(snapshot(3, VERSION_3))).toBe("installed");
    expect(trace).toEqual([
      `commit ${VERSION_1}`,
      `announce ${VERSION_2} client-${VERSION_2} over ${VERSION_1} fenced=false`,
      `commit ${VERSION_2}`,
      `announce ${VERSION_3} client-${VERSION_3} over ${VERSION_2} fenced=false`,
      `commit ${VERSION_3}`,
    ]);
  });

  it("preserves coded host and client rollback diagnostics through the commit-result boundary", () => {
    expect(
      ownProjectReleaseCommitResult({
        outcome: "rollback-failed",
        diagnostic: {
          code: "KST_STYLE_ACTIVATION_FAILED",
          fault: "system",
          reason: "cssom-apply-failure",
          message: "project document host rollback failed",
        },
      }),
    ).toEqual({
      outcome: "rollback-failed",
      diagnostic: {
        code: "KST_STYLE_ACTIVATION_FAILED",
        fault: "system",
        reason: "cssom-apply-failure",
        message: "project document host rollback failed",
      },
    });
    expect(
      ownProjectReleaseCommitResult({
        outcome: "rollback-failed",
        diagnostic: {
          code: "KST_ACTIVATION_TRANSACTION_FAILED",
          fault: "system",
          message: "KST_ACTIVATION_TRANSACTION_FAILED: client rollback owner refused",
          params: { phase: "rollback", owner: "client" },
          repairId: "report-system-fault",
        },
      }),
    ).toEqual({
      outcome: "rollback-failed",
      diagnostic: {
        code: "KST_ACTIVATION_TRANSACTION_FAILED",
        fault: "system",
        message: "KST_ACTIVATION_TRANSACTION_FAILED: client rollback owner refused",
        params: { phase: "rollback", owner: "client" },
        repairId: "report-system-fault",
      },
    });
  });

  it("rebuilds fresh when preparation cannot confirm exact-head rollback", async () => {
    const discards: string[] = [];
    const fresh: string[] = [];
    const installer: TransactionalProjectReleaseInstaller = {
      async prepare(value) {
        if (value.versionId === VERSION_2) {
          throw new ProjectReleaseRollbackFailure({
            code: "KST_ACTIVATION_TRANSACTION_FAILED",
            fault: "system",
            message:
              "KST_ACTIVATION_TRANSACTION_FAILED: exact image preparation abort could not be confirmed",
            params: { phase: "prepare", outcome: "committed" },
            repairId: "report-system-fault",
          });
        }
        return {
          commit: () => ({ outcome: "committed" as const }),
          abort() {},
        };
      },
      discardPoisoned() {
        discards.push("discarded");
      },
      async prepareFresh(value) {
        fresh.push(value.versionId);
        return {
          commit: () => ({ outcome: "committed" as const }),
          abort() {},
        };
      },
    };
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        snapshot: () =>
          ownProjectBrowserSnapshotV1({
            revision: 1,
            kind: "snapshot",
            cursor: cursor(2),
            release: release(VERSION_2),
          }),
      }),
      installer,
      fence: fenceHarness().fence,
      bounds,
    });
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );

    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).toBe("installed");
    expect(discards).toEqual(["discarded"]);
    expect(fresh).toEqual([VERSION_2]);
    expect(client.activeRelease?.versionId).toBe(VERSION_2);
  });

  it("refuses a same-epoch rewind without preparing or replacing the active release", async () => {
    const prepared = installerHarness();
    const fenced = fenceHarness();
    const client = createProjectBrowserClient({
      transport: fakeTransport(),
      installer: prepared.installer,
      fence: fenced.fence,
      bounds,
    });
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(),
        }),
      ),
    ).toBe("installed");
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(1),
          release: release(VERSION_2),
        }),
      ),
    ).toBe("stale");
    expect(prepared.commits).toEqual([VERSION_1]);
    expect(client.activeRelease?.versionId).toBe(VERSION_1);
    expect(client.phase).toBe("active");
  });

  it("reports reloading, not held, when preparation already started an exact document replacement", async () => {
    const states: ProjectBrowserClientStateRequestV1[] = [];
    const commits: string[] = [];
    let carried = 0;
    const installer: TransactionalProjectReleaseInstaller = {
      async prepare(value) {
        return {
          ...(value.versionId === VERSION_2
            ? { replacingDocument: { reason: "library-changed" } }
            : {}),
          commit() {
            commits.push(value.versionId);
            return { outcome: "committed" as const };
          },
          abort() {
            /* the replacement owns the candidate */
          },
        };
      },
      discardPoisoned() {
        /* not selected */
      },
      async prepareFresh() {
        throw new Error("fresh rebuild is not selected");
      },
    };
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        state(request) {
          states.push(request);
          return {
            revision: 1,
            kind: request.kind === "installed" ? "installed-eligible" : "client-held",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer,
      fence: fenceHarness().fence,
      bounds,
      browserClientId: bootstrap.browserClientId,
      reloadCarry: {
        mark() {
          carried += 1;
        },
        clear() {
          carried -= 1;
        },
      },
    });
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(1),
          release: release(),
        }),
      ),
    ).toBe("installed");
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).toBe("stale");
    await vi.waitFor(() => expect(states).toHaveLength(2));
    expect(states.map((state) => state.kind)).toEqual(["installed", "reloading"]);
    expect(states[1]).toEqual({
      revision: 1,
      kind: "reloading",
      cursor: cursor(2),
      projectId: PROJECT_ID,
      versionId: VERSION_2,
      reason: "library-changed",
    });
    expect(carried).toBe(1);
    expect(commits).toEqual([VERSION_1]);
    expect(client.activeRelease?.versionId).toBe(VERSION_1);
    await client.stop();
  });

  describe("a page whose application stopped", () => {
    /**
     * A client whose installer reports the application stopped once `stop` is set; preparing
     * `replacing` starts an exact document replacement; `gate` answers the navigation gate.
     */
    const stoppedPage = (
      input: Readonly<{
        replacing?: string;
        gate?: () => Promise<boolean>;
        storage?: Pick<Storage, "getItem" | "setItem">;
        settleMs?: number;
        /** The commit of this release reports a system stop as it commits, as a cold boot's held one. */
        stopOnCommit?: string;
        /** How a release's commit ends, when not committed: its boot's stop is then no page's. */
        commitAs?: Readonly<Record<string, "patch-stopped" | "retained" | "replacing">>;
      }> = {},
    ) => {
      const { replacing } = input;
      const carriedVersions: string[] = [];
      let self: ReturnType<typeof createProjectBrowserClient> | undefined;
      const states: ProjectBrowserClientStateRequestV1[] = [];
      const steps: string[] = [];
      const stored = new Map<string, string>();
      let carried = 0;
      let stop = false;
      const installer: TransactionalProjectReleaseInstaller = {
        async prepare(value) {
          steps.push(`prepare ${value.versionId}`);
          return {
            ...(value.versionId === replacing
              ? { replacingDocument: { reason: "exact-reload" } }
              : {}),
            commit: () => {
              const ended = input.commitAs?.[value.versionId];
              if (value.versionId === input.stopOnCommit) {
                // A patch runs in the page's own instance; a rolled-back cold boot's is no page's.
                if (ended === undefined || ended === "patch-stopped") stop = true;
                self!.noteApplicationStopped("system", undefined);
              }
              if (ended === "patch-stopped") return { outcome: "patch-stopped" as const };
              if (ended === "replacing")
                return {
                  outcome: "patch-stopped" as const,
                  replacingDocument: { reason: "exact-reload" },
                };
              if (ended === "retained") return { outcome: "retained-last-good" as const };
              return { outcome: "committed" as const };
            },
            abort() {
              /* nothing prepared */
            },
          };
        },
        discardPoisoned() {
          /* not selected */
        },
        async prepareFresh() {
          throw new Error("fresh rebuild is not selected");
        },
        applicationStopped: () => stop,
        beforeDocumentNavigation() {
          steps.push("gate");
          return input.gate?.() ?? Promise.resolve(true);
        },
      };
      const client = createProjectBrowserClient({
        transport: fakeTransport({
          state(request) {
            states.push(request);
            return {
              revision: 1,
              kind: request.kind === "installed" ? "installed-eligible" : "client-held",
              cursor: request.cursor,
              projectId: request.projectId,
              versionId: request.versionId,
            };
          },
        }),
        installer,
        fence: fenceHarness().fence,
        bounds,
        browserClientId: bootstrap.browserClientId,
        ...(input.settleMs === undefined ? {} : { reloadSettleMs: input.settleMs }),
        reloadDocument: () => {
          steps.push("reload");
          return true;
        },
        reloadCarry: {
          mark(carry) {
            carried += 1;
            carriedVersions.push(carry.versionId);
          },
          clear() {
            carried -= 1;
          },
        },
        stopReloads: projectStopReloads(
          input.storage ?? {
            getItem: (key) => stored.get(key) ?? null,
            setItem: (key, value) => void stored.set(key, value),
          },
        ),
      });
      self = client;
      return {
        client,
        states,
        steps,
        stored,
        carriedVersions,
        carried: () => carried,
        stop: () => {
          stop = true;
        },
      };
    };
    const snapshot = (seq: number, versionId = VERSION_1) =>
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(seq),
        release: release(versionId),
      });

    it("reloads through the gate once the stop's report is posted, for a system fault, once per release per tab", async () => {
      const page = stoppedPage();
      expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
      page.stop();
      let posted!: () => void;
      page.client.noteApplicationStopped("system", new Promise<void>((done) => (posted = done)));
      await new Promise((settle) => setTimeout(settle, 0));
      // It waits for the stop's report to reach the server.
      expect(page.steps).toEqual(["prepare " + VERSION_1]);
      posted();
      await vi.waitFor(() => expect(page.steps).toContain("reload"));
      expect(page.steps).toEqual(["prepare " + VERSION_1, "gate", "reload"]);
      await vi.waitFor(() => expect(page.states).toHaveLength(2));
      expect(page.states[1]).toEqual({
        revision: 1,
        kind: "reloading",
        cursor: cursor(1),
        projectId: PROJECT_ID,
        versionId: VERSION_1,
        reason: "application-stopped",
      });
      // The next page names this one as `reloadedFrom`.
      expect(page.carried()).toBe(1);
      await page.client.stop();

      // The reloaded page stops again on the same release: it keeps its notice.
      const again = stoppedPage();
      for (const [key, value] of page.stored) again.stored.set(key, value);
      expect(await again.client.installSnapshot(snapshot(1))).toBe("installed");
      again.stop();
      again.client.noteApplicationStopped("system", undefined);
      await new Promise((settle) => setTimeout(settle, 0));
      expect(again.steps).toEqual(["prepare " + VERSION_1]);
      await again.client.stop();
    });

    it("keeps a user fault's notice, and reloads into the next release the stopped page cannot install in place", async () => {
      const page = stoppedPage();
      expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
      page.stop();
      page.client.noteApplicationStopped("user", undefined);
      await new Promise((settle) => setTimeout(settle, 0));
      expect(page.steps).toEqual(["prepare " + VERSION_1]);
      // The agent's fix arrives: the stopped instance would refuse it in place.
      expect(await page.client.installSnapshot(snapshot(2, VERSION_2))).toBe("stale");
      expect(page.steps).toEqual(["prepare " + VERSION_1, "gate", "reload"]);
      await vi.waitFor(() => expect(page.states).toHaveLength(2));
      expect(page.states[1]).toMatchObject({
        kind: "reloading",
        versionId: VERSION_2,
        reason: "application-stopped",
      });
      await page.client.stop();

      // That reload cannot loop (the next page runs the release), so it spends no reload after a
      // stop: the next page's later system stop on the same release still reloads.
      const next = stoppedPage();
      for (const [key, value] of page.stored) next.stored.set(key, value);
      expect(await next.client.installSnapshot(snapshot(2, VERSION_2))).toBe("installed");
      next.stop();
      next.client.noteApplicationStopped("system", undefined);
      await vi.waitFor(() => expect(next.steps).toContain("reload"));
      await next.client.stop();
    });

    // An unsaved preview step stopped the application: the reload it causes, its own or the next
    // release's, is marked `preview`, so the agent's log does not read it as the saved code's.
    it("marks the reload a stop during a preview step causes, its own and the next release's", async () => {
      const page = stoppedPage();
      expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
      page.stop();
      page.client.noteApplicationStopped("system", undefined, true);
      await vi.waitFor(() => expect(page.states).toHaveLength(2));
      expect(page.states[1]).toMatchObject({
        kind: "reloading",
        reason: "application-stopped",
        preview: true,
      });
      await page.client.stop();

      const user = stoppedPage();
      expect(await user.client.installSnapshot(snapshot(1))).toBe("installed");
      user.stop();
      user.client.noteApplicationStopped("user", undefined, true);
      expect(await user.client.installSnapshot(snapshot(2, VERSION_2))).toBe("stale");
      await vi.waitFor(() => expect(user.states).toHaveLength(2));
      expect(user.states[1]).toMatchObject({
        kind: "reloading",
        versionId: VERSION_2,
        reason: "application-stopped",
        preview: true,
      });
      await user.client.stop();
    });

    it("spends no reload when the gate refuses it", async () => {
      let open = false;
      const page = stoppedPage({ gate: async () => open });
      expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
      page.stop();
      page.client.noteApplicationStopped("system", undefined);
      await vi.waitFor(() => expect(page.steps).toContain("gate"));
      await new Promise((settle) => setTimeout(settle, 0));
      expect(page.steps).toEqual(["prepare " + VERSION_1, "gate"]);
      expect(page.stored.size).toBe(0);
      // A later stop, once the gate passes, still reloads.
      open = true;
      page.client.noteApplicationStopped("system", undefined);
      await vi.waitFor(() => expect(page.steps).toContain("reload"));
      await page.client.stop();
    });

    it("follows a stop reported as the first release commits, once that release is the page's", async () => {
      const page = stoppedPage({ stopOnCommit: VERSION_1 });
      expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
      await vi.waitFor(() => expect(page.steps).toContain("reload"));
      await vi.waitFor(() => expect(page.states).toHaveLength(2));
      expect(page.states.map((state) => [state.kind, state.versionId])).toEqual([
        ["installed", VERSION_1],
        ["reloading", VERSION_1],
      ]);
      expect(page.stored.get("karst:stop-reload")).toBe(VERSION_1);
      await page.client.stop();
    });

    it("follows a stop reported as a successor commits over a running predecessor, for the successor", async () => {
      const page = stoppedPage({ stopOnCommit: VERSION_2 });
      expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
      expect(await page.client.installSnapshot(snapshot(2, VERSION_2))).toBe("installed");
      await vi.waitFor(() => expect(page.steps).toContain("reload"));
      await vi.waitFor(() => expect(page.states).toHaveLength(3));
      expect(page.states.map((state) => [state.kind, state.versionId])).toEqual([
        ["installed", VERSION_1],
        ["installed", VERSION_2],
        ["reloading", VERSION_2],
      ]);
      expect(page.stored.get("karst:stop-reload")).toBe(VERSION_2);
      await page.client.stop();
    });

    // The stopped instance cannot install the release in place, and the next page boots the
    // gateway's current one: the reload is for the arriving release, so that page's `installed`
    // names this one as `reloadedFrom`.
    it("follows a stop reported as an in-place patch stops, for the release that arrived", async () => {
      const page = stoppedPage({
        stopOnCommit: VERSION_2,
        commitAs: { [VERSION_2]: "patch-stopped" },
      });
      expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
      expect(await page.client.installSnapshot(snapshot(2, VERSION_2))).toBe("held");
      await vi.waitFor(() => expect(page.steps).toContain("reload"));
      await vi.waitFor(() => expect(page.states).toHaveLength(3));
      expect(page.states.map((state) => [state.kind, state.versionId])).toEqual([
        ["installed", VERSION_1],
        ["held", VERSION_2],
        ["reloading", VERSION_2],
      ]);
      expect(page.carriedVersions).toEqual([VERSION_2]);
      expect(page.stored.get("karst:stop-reload")).toBe(VERSION_2);
      await page.client.stop();
    });

    it("drops a stop reported by a commit that rolled its boot back", async () => {
      const page = stoppedPage({ stopOnCommit: VERSION_2, commitAs: { [VERSION_2]: "retained" } });
      expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
      expect(await page.client.installSnapshot(snapshot(2, VERSION_2))).toBe("held");
      // The next release commits: the rolled-back boot's stop is not followed for it.
      expect(await page.client.installSnapshot(snapshot(3, VERSION_3))).toBe("installed");
      await new Promise((settle) => setTimeout(settle, 0));
      expect(page.steps).not.toContain("gate");
      expect(page.steps).not.toContain("reload");
      expect(page.stored.size).toBe(0);
      await page.client.stop();
    });

    it("drops a stop reported by a commit whose exact reload replaces the document", async () => {
      const page = stoppedPage({ stopOnCommit: VERSION_2, commitAs: { [VERSION_2]: "replacing" } });
      expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
      expect(await page.client.installSnapshot(snapshot(2, VERSION_2))).toBe("stale");
      await new Promise((settle) => setTimeout(settle, 0));
      // The exact reload is the only replacement: no stop reload is started over it.
      expect(page.steps).not.toContain("gate");
      expect(page.steps).not.toContain("reload");
      expect(page.stored.size).toBe(0);
      expect(page.states.map((state) => [state.kind, state.versionId])).toEqual([
        ["installed", VERSION_1],
        ["reloading", VERSION_2],
      ]);
      await page.client.stop();
    });

    it("retargets a stop reload under way to a release that arrives meanwhile", async () => {
      let pass!: (open: boolean) => void;
      const gate = new Promise<boolean>((done) => (pass = done));
      const page = stoppedPage({ gate: () => gate });
      expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
      page.stop();
      page.client.noteApplicationStopped("system", undefined);
      await vi.waitFor(() => expect(page.steps).toContain("gate"));
      const arriving = page.client.installSnapshot(snapshot(2, VERSION_2));
      await new Promise((settle) => setTimeout(settle, 0));
      pass(true);
      expect(await arriving).toBe("stale");
      // The document reloads once and never prepares the release on the stopped instance.
      expect(page.steps.filter((step) => step === "reload")).toHaveLength(1);
      expect(page.steps).not.toContain("prepare " + VERSION_2);
      // The replacement now loads that release: the next page names this one for it.
      await vi.waitFor(() => expect(page.states).toHaveLength(3));
      expect(page.states.map((state) => [state.kind, state.versionId])).toEqual([
        ["installed", VERSION_1],
        ["reloading", VERSION_1],
        ["reloading", VERSION_2],
      ]);
      expect(page.states[2]).toMatchObject({ cursor: cursor(2), reason: "application-stopped" });
      await page.client.stop();
    });

    it("reports held for the release that arrived during a stop reload the document survived", async () => {
      const page = stoppedPage({ settleMs: 500 });
      expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
      page.stop();
      page.client.noteApplicationStopped("system", undefined);
      await vi.waitFor(() => expect(page.steps).toContain("reload"));
      expect(await page.client.installSnapshot(snapshot(2, VERSION_2))).toBe("stale");
      // The reload was cancelled (a page's "Stay" on leaving): after the settle window the
      // arriving release is reported held, never lost.
      await vi.waitFor(() =>
        expect(page.states.map((state) => [state.kind, state.versionId])).toEqual([
          ["installed", VERSION_1],
          ["reloading", VERSION_1],
          ["reloading", VERSION_2],
          ["held", VERSION_2],
        ]),
      );
      expect(page.steps).not.toContain("prepare " + VERSION_2);
      await page.client.stop();
    });

    it("reloads after at most 2 s when the stop's report post never answers", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const page = stoppedPage();
        expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
        page.stop();
        page.client.noteApplicationStopped("system", new Promise(() => undefined));
        await vi.advanceTimersByTimeAsync(1_999);
        expect(page.steps).toEqual(["prepare " + VERSION_1]);
        await vi.advanceTimersByTimeAsync(1);
        expect(page.steps).toEqual(["prepare " + VERSION_1, "gate", "reload"]);
        await page.client.stop();
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not reload without session storage, which keeps it from looping", async () => {
      const denied = (): never => {
        throw new DOMException("denied", "SecurityError");
      };
      const page = stoppedPage({ storage: { getItem: denied, setItem: denied } });
      expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
      page.stop();
      page.client.noteApplicationStopped("system", undefined);
      await new Promise((settle) => setTimeout(settle, 0));
      expect(page.steps).toEqual(["prepare " + VERSION_1]);
      await page.client.stop();
    });

    it("does not reload a document an exact reload already replaces", async () => {
      const page = stoppedPage({ replacing: VERSION_2 });
      expect(await page.client.installSnapshot(snapshot(1))).toBe("installed");
      expect(await page.client.installSnapshot(snapshot(2, VERSION_2))).toBe("stale");
      page.stop();
      page.client.noteApplicationStopped("system", undefined);
      await new Promise((settle) => setTimeout(settle, 0));
      expect(page.steps).toEqual(["prepare " + VERSION_1, "prepare " + VERSION_2]);
      expect(page.stored.size).toBe(0);
      await page.client.stop();
    });
  });

  it("posts installed with the time from receiving the cursor to applying it and the tab's visibility", async () => {
    const states: ProjectBrowserClientStateRequestV1[] = [];
    let now = 1_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("document", { visibilityState: "hidden" });
    try {
      const installer: TransactionalProjectReleaseInstaller = {
        async prepare() {
          // Receiving happened at 1,000; applying the release takes 110 ms of page time.
          now += 110;
          return {
            commit: () => ({ outcome: "committed" as const }),
            abort() {
              /* nothing prepared */
            },
          };
        },
        discardPoisoned() {
          /* not selected */
        },
        async prepareFresh() {
          throw new Error("fresh rebuild is not selected");
        },
      };
      const client = createProjectBrowserClient({
        transport: fakeTransport({
          state(request) {
            states.push(request);
            return {
              revision: 1,
              kind: "installed-eligible",
              cursor: request.cursor,
              projectId: request.projectId,
              versionId: request.versionId,
            };
          },
        }),
        installer,
        fence: fenceHarness().fence,
        bounds,
      });
      expect(
        await client.installSnapshot(
          ownProjectBrowserSnapshotV1({
            revision: 1,
            kind: "snapshot",
            cursor: cursor(1),
            release: release(),
          }),
        ),
      ).toBe("installed");
      expect(states).toEqual([
        {
          revision: 1,
          kind: "installed",
          cursor: cursor(1),
          projectId: PROJECT_ID,
          versionId: VERSION_1,
          receivedToAppliedMs: 110,
          visibility: "hidden",
        },
      ]);
      // The transport's own check keeps both fields on the wire.
      expect(ownProjectBrowserClientStateRequestV1(states[0])).toEqual(states[0]);
      await client.stop();
    } finally {
      clock.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("posts installed with the longest long frame or long task that ran up to its taking the cursor", async () => {
    const states: ProjectBrowserClientStateRequestV1[] = [];
    // The page takes the cursor at 5,000 on the entries' clock.
    const now = 5_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const frame = (startTime: number, duration: number, entryType = "long-animation-frame") => ({
      entryType,
      startTime,
      duration,
    });
    // Delivered to the callback: a longer frame that ended more than a second before, and a short
    // one inside the second. Still queued when the install reports: the long task that blocked the
    // page until 30 ms before it took the cursor (its animation frame, which the cursor's task
    // joined, has not ended), and a frame that started after.
    let queued = [frame(1_480, 3_490, "longtask"), frame(5_010, 60)];
    const observed: string[] = [];
    let disconnected = 0;
    class Observer {
      static readonly supportedEntryTypes = ["long-animation-frame", "longtask"];
      readonly #callback: (list: { getEntries(): unknown[] }) => void;
      constructor(callback: (list: { getEntries(): unknown[] }) => void) {
        this.#callback = callback;
      }
      observe(options: { type: string; buffered: boolean }) {
        expect(options.buffered).toBe(true);
        observed.push(options.type);
        if (options.type === "long-animation-frame") {
          this.#callback({ getEntries: () => [frame(100, 3_800), frame(4_500, 200)] });
        }
      }
      takeRecords() {
        const records = queued.filter((entry) => observed.includes(entry.entryType));
        queued = [];
        return records;
      }
      disconnect() {
        disconnected += 1;
      }
    }
    vi.stubGlobal("PerformanceObserver", Observer);
    try {
      const client = createProjectBrowserClient({
        transport: fakeTransport({
          state(request) {
            states.push(request);
            return {
              revision: 1,
              kind: "installed-eligible",
              cursor: request.cursor,
              projectId: request.projectId,
              versionId: request.versionId,
            };
          },
        }),
        installer: {
          async prepare() {
            return {
              commit: () => ({ outcome: "committed" as const }),
              abort() {
                /* nothing prepared */
              },
            };
          },
          discardPoisoned() {
            /* not selected */
          },
          async prepareFresh() {
            throw new Error("fresh rebuild is not selected");
          },
        },
        fence: fenceHarness().fence,
        bounds,
      });
      expect(
        await client.installSnapshot(
          ownProjectBrowserSnapshotV1({
            revision: 1,
            kind: "snapshot",
            cursor: cursor(1),
            release: release(),
          }),
        ),
      ).toBe("installed");
      expect(states).toMatchObject([
        { kind: "installed", receivedToAppliedMs: 0, blockedBeforeReceivedMs: 3_490 },
      ]);
      expect(ownProjectBrowserClientStateRequestV1(states[0])).toEqual(states[0]);
      await client.stop();
      expect(disconnected).toBe(1);
    } finally {
      clock.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("reports held once a reported reload never unloaded the document, and later patches install in place", async () => {
    const states: ProjectBrowserClientStateRequestV1[] = [];
    const commits: string[] = [];
    const carry: string[] = [];
    let replaceNext = true;
    const installer: TransactionalProjectReleaseInstaller = {
      async prepare(value) {
        const replacing = value.versionId === VERSION_2 && replaceNext;
        if (replacing) replaceNext = false;
        return {
          ...(replacing ? { replacingDocument: { reason: "exact-reload" } } : {}),
          commit() {
            commits.push(value.versionId);
            return { outcome: "committed" as const };
          },
          abort() {
            /* nothing prepared in place */
          },
        };
      },
      discardPoisoned() {
        /* not selected */
      },
      async prepareFresh() {
        throw new Error("fresh rebuild is not selected");
      },
    };
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        state(request) {
          states.push(request);
          return {
            revision: 1,
            kind: request.kind === "installed" ? "installed-eligible" : "client-held",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer,
      fence: fenceHarness().fence,
      bounds,
      browserClientId: bootstrap.browserClientId,
      reloadSettleMs: 10,
      reloadCarry: {
        mark(value) {
          carry.push(`mark ${value.versionId}`);
        },
        clear() {
          carry.push("clear");
        },
      },
    });
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    // A cancelled navigation (an authored `beforeunload` guard): the document keeps running.
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).toBe("stale");
    await vi.waitFor(() =>
      expect(states.map((state) => state.kind)).toEqual(["installed", "reloading", "held"]),
    );
    expect(states[2]).toEqual({
      revision: 1,
      kind: "held",
      cursor: cursor(2),
      projectId: PROJECT_ID,
      versionId: VERSION_2,
      runningVersionId: VERSION_1,
    });
    expect(carry).toEqual([`mark ${VERSION_2}`, "clear"]);
    // The replacement signal was that preparation's alone: the next release installs in place.
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(3),
          release: release(VERSION_3),
        }),
      ),
    ).toBe("installed");
    expect(commits).toEqual([VERSION_1, VERSION_3]);
    await client.stop();
  });

  it("still reports held for another release while a reload to a different one is in flight", async () => {
    const states: ProjectBrowserClientStateRequestV1[] = [];
    const installer: TransactionalProjectReleaseInstaller = {
      async prepare(value) {
        if (value.versionId === VERSION_3) throw new Error("candidate failed");
        return {
          ...(value.versionId === VERSION_2
            ? { replacingDocument: { reason: "exact-reload" } }
            : {}),
          commit() {
            return { outcome: "committed" as const };
          },
          abort() {
            /* nothing prepared in place */
          },
        };
      },
      discardPoisoned() {
        /* not selected */
      },
      async prepareFresh() {
        throw new Error("fresh rebuild is not selected");
      },
    };
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        state(request) {
          states.push(request);
          return {
            revision: 1,
            kind: request.kind === "installed" ? "installed-eligible" : "client-held",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer,
      fence: fenceHarness().fence,
      bounds,
    });
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).toBe("stale");
    // A later release fails inside the settle window: its own held is final and reported.
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(3),
          release: release(VERSION_3),
        }),
      ),
    ).toBe("held");
    await vi.waitFor(() =>
      expect(states.map((state) => `${state.kind} ${state.versionId}`)).toEqual([
        `installed ${VERSION_1}`,
        `reloading ${VERSION_2}`,
        `held ${VERSION_3}`,
      ]),
    );
    await client.stop();
  });

  it("reports held only after the retry, and reloading when the retry reloads the document", async () => {
    const states: ProjectBrowserClientStateRequestV1[] = [];
    let reloads = 0;
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        snapshot: () =>
          ownProjectBrowserSnapshotV1({
            revision: 1,
            kind: "snapshot",
            cursor: cursor(2),
            release: release(VERSION_2),
            reload: "document",
          }),
        state(request) {
          states.push(request);
          return {
            revision: 1,
            kind: request.kind === "installed" ? "installed-eligible" : "client-held",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer: installerHarness({ failVersion: VERSION_2 }).installer,
      fence: fenceHarness().fence,
      bounds,
      reloadDocument() {
        reloads += 1;
      },
    });
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).toBe("stale");
    await vi.waitFor(() => expect(states).toHaveLength(2));
    expect(reloads).toBe(1);
    expect(states.map((state) => [state.kind, state.reason])).toEqual([
      ["installed", undefined],
      ["reloading", "release-reload"],
    ]);
    await client.stop();
  });

  it("reloads the document when a cold preparation conflicts with an evaluated library", async () => {
    const states: ProjectBrowserClientStateRequestV1[] = [];
    let reloads = 0;
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        state(request) {
          states.push(request);
          return {
            revision: 1,
            kind: request.kind === "installed" ? "installed-eligible" : "client-held",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer: installerHarness({ reloadRequiredVersion: VERSION_1 }).installer,
      fence: fenceHarness().fence,
      bounds,
      reloadDocument() {
        reloads += 1;
      },
    });
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(1),
          release: release(),
        }),
      ),
    ).toBe("stale");
    expect(reloads).toBe(1);
    await vi.waitFor(() =>
      expect(states.map((state) => [state.kind, state.reason])).toEqual([
        ["reloading", "library-changed"],
      ]),
    );
    await client.stop();
  });

  it("names the reloaded predecessor on the first installed report only", async () => {
    const states: ProjectBrowserClientStateRequestV1[] = [];
    const predecessor = `pbc1_${"a".repeat(32)}` as const;
    const carried = (versionId: typeof VERSION_1) => ({
      clientId: predecessor,
      projectId: PROJECT_ID,
      versionId,
    });
    // A carry for another release (a stale key, F5, a duplicated tab) names no predecessor.
    const other = createProjectBrowserClient({
      transport: fakeTransport({
        state(request) {
          states.push(request);
          return {
            revision: 1,
            kind: "installed-eligible",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer: installerHarness().installer,
      fence: fenceHarness().fence,
      bounds,
      reloadedFrom: carried(VERSION_2),
    });
    await other.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    await other.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(2),
        release: release(VERSION_2),
      }),
    );
    expect(states.splice(0).map((state) => state.reloadedFrom)).toEqual([undefined, undefined]);
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        state(request) {
          states.push(request);
          return {
            revision: 1,
            kind: "installed-eligible",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer: installerHarness().installer,
      fence: fenceHarness().fence,
      bounds,
      reloadedFrom: carried(VERSION_1),
    });
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(2),
        release: release(VERSION_2),
      }),
    );
    expect(states.map((state) => state.reloadedFrom)).toEqual([predecessor, undefined]);
  });

  it("retains last-good after successor preparation failure and remains held and fenced", async () => {
    const prepared = installerHarness({ failVersion: VERSION_2 });
    const fenced = fenceHarness();
    const snapshot = vi.fn(() =>
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(2),
        release: release(VERSION_2),
      }),
    );
    const states: ProjectBrowserClientStateRequestV1[] = [];
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        snapshot,
        state(request) {
          states.push(request);
          return {
            revision: 1,
            kind: request.kind === "installed" ? "installed-eligible" : "client-held",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer: prepared.installer,
      fence: fenced.fence,
      bounds,
    });
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).toBe("held");
    expect(client.activeRelease?.versionId).toBe(VERSION_1);
    expect(client.phase).toBe("held");
    expect(fenced.values.at(-1)).toBe(true);
    expect(snapshot).toHaveBeenCalledOnce();
    // Final only: one held report, after the retry also failed.
    expect(states).toEqual([
      expect.objectContaining({ kind: "installed", versionId: VERSION_1 }),
      {
        revision: 1,
        kind: "held",
        cursor: cursor(2),
        projectId: PROJECT_ID,
        versionId: VERSION_2,
        runningVersionId: VERSION_1,
      },
    ]);
  });

  it("keeps the predecessor active after patch-stopped, ignores the same failure, and accepts the next release", async () => {
    const attempts: string[] = [];
    const snapshots = vi.fn(() =>
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(3),
        release: release(VERSION_3),
      }),
    );
    const discards = vi.fn();
    const states: ProjectBrowserClientStateRequestV1[] = [];
    const installer: TransactionalProjectReleaseInstaller = {
      async prepare(value) {
        attempts.push(value.versionId);
        return {
          commit() {
            return value.versionId === VERSION_2
              ? { outcome: "patch-stopped" as const }
              : { outcome: "committed" as const };
          },
          abort() {
            /* patch-stopped and committed candidates are consumed */
          },
        };
      },
      discardPoisoned: discards,
      async prepareFresh() {
        throw new Error("fresh rebuild is not selected");
      },
    };
    const fenced = fenceHarness();
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        snapshot: snapshots,
        state(request) {
          states.push(request);
          return {
            revision: 1,
            kind: request.kind === "installed" ? "installed-eligible" : "client-held",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer,
      fence: fenced.fence,
      bounds,
    });

    await expect(
      client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(1),
          release: release(VERSION_1),
        }),
      ),
    ).resolves.toBe("installed");
    await expect(
      client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).resolves.toBe("held");
    expect(client.phase).toBe("patch-stopped");
    expect(client.activeRelease?.versionId).toBe(VERSION_1);
    expect(states.at(-1)).toEqual({
      revision: 1,
      kind: "held",
      cursor: cursor(2),
      projectId: PROJECT_ID,
      versionId: VERSION_2,
      runningVersionId: VERSION_1,
    });
    expect(fenced.values.at(-1)).toBe(false);

    await expect(
      client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).resolves.toBe("held");
    expect(attempts).toEqual([VERSION_1, VERSION_2]);
    expect(snapshots).not.toHaveBeenCalled();
    expect(discards).not.toHaveBeenCalled();

    await expect(
      client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(3),
          release: release(VERSION_3),
        }),
      ),
    ).resolves.toBe("installed");
    expect(attempts).toEqual([VERSION_1, VERSION_2, VERSION_3]);
    expect(client.activeRelease?.versionId).toBe(VERSION_3);
    expect(client.phase).toBe("active");
    expect(states.at(-1)).toEqual({
      revision: 1,
      kind: "installed",
      cursor: cursor(3),
      projectId: PROJECT_ID,
      versionId: VERSION_3,
      receivedToAppliedMs: expect.any(Number),
    });
    expect(snapshots).not.toHaveBeenCalled();
    expect(discards).not.toHaveBeenCalled();
  });

  it("immediately retries the exact promoted snapshot once while remaining fenced", async () => {
    let successorAttempts = 0;
    const installer: TransactionalProjectReleaseInstaller = {
      async prepare(value) {
        return {
          commit() {
            if (value.versionId === VERSION_2 && successorAttempts++ === 0) {
              return { outcome: "retained-last-good" as const };
            }
            return { outcome: "committed" as const };
          },
          abort() {
            /* candidate-only cleanup */
          },
        };
      },
      discardPoisoned() {
        /* not selected */
      },
      prepareFresh: async () => {
        throw new Error("not selected");
      },
    };
    const snapshot = vi.fn(() =>
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(2),
        release: release(VERSION_2),
      }),
    );
    const fenced = fenceHarness();
    const client = createProjectBrowserClient({
      transport: fakeTransport({ snapshot }),
      installer,
      fence: fenced.fence,
      bounds,
    });
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).toBe("installed");
    expect(successorAttempts).toBe(2);
    expect(snapshot).toHaveBeenCalledOnce();
    expect(client.activeRelease?.versionId).toBe(VERSION_2);
    expect(fenced.values).toContain(true);
    expect(fenced.values.at(-1)).toBe(false);
  });

  it("does not retain a stale retry after a newer promoted snapshot arrives", async () => {
    const attempts: string[] = [];
    const installer: TransactionalProjectReleaseInstaller = {
      async prepare(value) {
        attempts.push(value.versionId);
        return {
          commit: () =>
            value.versionId === VERSION_2
              ? { outcome: "retained-last-good" as const }
              : { outcome: "committed" as const },
          abort() {
            /* candidate-only cleanup */
          },
        };
      },
      discardPoisoned() {
        /* not selected */
      },
      prepareFresh: async () => {
        throw new Error("not selected");
      },
    };
    const snapshot = vi.fn(() =>
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(3),
        release: release(VERSION_3),
      }),
    );
    const client = createProjectBrowserClient({
      transport: fakeTransport({ snapshot }),
      installer,
      fence: fenceHarness().fence,
      bounds,
    });
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).toBe("held");
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(3),
          release: release(VERSION_3),
        }),
      ),
    ).toBe("installed");
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).toBe("stale");
    expect(attempts).toEqual([VERSION_1, VERSION_2, VERSION_3]);
    expect(snapshot).toHaveBeenCalledOnce();
    expect(client.activeRelease?.versionId).toBe(VERSION_3);
  });

  it("compares every release subject before accepting a duplicate cursor", async () => {
    const prepared = installerHarness();
    const fenced = fenceHarness();
    const client = createProjectBrowserClient({
      transport: fakeTransport(),
      installer: prepared.installer,
      fence: fenced.fence,
      bounds,
    });
    const current = release();
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: current,
      }),
    );
    const conflict = {
      ...current,
      stylesheet: { ...current.stylesheet, bytes: current.stylesheet.bytes + 1 },
    };
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(1),
          release: conflict,
        }),
      ),
    ).toBe("held");
    expect(prepared.commits).toEqual([VERSION_1]);
    expect(client.activeRelease?.stylesheet.bytes).toBe(current.stylesheet.bytes);
    expect(client.phase).toBe("held");
  });

  it("distinguishes retained rollback from poisoned rollback and retries the promoted snapshot", async () => {
    const retained = installerHarness({ retainedVersion: VERSION_2 });
    const retainedSnapshot = vi.fn(() =>
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(2),
        release: release(VERSION_2),
      }),
    );
    const retainedClient = createProjectBrowserClient({
      transport: fakeTransport({ snapshot: retainedSnapshot }),
      installer: retained.installer,
      fence: fenceHarness().fence,
      bounds,
    });
    await retainedClient.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    expect(
      await retainedClient.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).toBe("held");
    expect(retainedClient.activeRelease?.versionId).toBe(VERSION_1);
    expect(retainedSnapshot).toHaveBeenCalledOnce();

    const poisoned = installerHarness({ poisonedVersion: VERSION_2 });
    const poisonedClient = createProjectBrowserClient({
      transport: fakeTransport({
        snapshot: () =>
          ownProjectBrowserSnapshotV1({
            revision: 1,
            kind: "snapshot",
            cursor: cursor(2),
            release: release(VERSION_2),
          }),
      }),
      installer: poisoned.installer,
      fence: fenceHarness().fence,
      bounds,
    });
    await poisonedClient.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    expect(
      await poisonedClient.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).toBe("installed");
    expect(poisoned.discards).toEqual(["discarded"]);
    expect(poisoned.fresh).toEqual([VERSION_2]);
    expect(poisonedClient.activeRelease?.versionId).toBe(VERSION_2);
    expect(poisonedClient.phase).toBe("active");
  });

  it("reports whether an application is mounted with every phase", async () => {
    const snapshot = (seq: number, version: typeof VERSION_1) =>
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(seq),
        release: release(version),
      });
    const observe = (
      installer: TransactionalProjectReleaseInstaller,
      transport = fakeTransport(),
    ) => {
      const phases: string[] = [];
      const client = createProjectBrowserClient({
        transport,
        installer,
        fence: fenceHarness().fence,
        bounds,
        onPhase: (phase, mounted) => {
          phases.push(`${phase}:${mounted ? "app" : "none"}`);
        },
      });
      return { client, phases };
    };

    // First boot: no application until the release commits; a held first boot stays without one.
    const cold = observe(installerHarness({ retainedVersion: VERSION_1 }).installer);
    expect(await cold.client.installSnapshot(snapshot(1, VERSION_1))).toBe("held");
    // The held first boot retries the same promoted snapshot once, and stays without an application.
    expect(cold.phases).toEqual([
      "waiting:none",
      "installing:none",
      "installing:none",
      "held:none",
      "installing:none",
      "installing:none",
      "held:none",
    ]);

    // A committed release is mounted; a retained successor keeps it mounted while held.
    const retained = observe(installerHarness({ retainedVersion: VERSION_2 }).installer);
    await retained.client.installSnapshot(snapshot(1, VERSION_1));
    await retained.client.installSnapshot(snapshot(2, VERSION_2));
    expect(retained.phases).toEqual([
      "waiting:none",
      "installing:none",
      "installing:none",
      "active:app",
      "installing:app",
      "held:app",
    ]);

    // Rebuilding and terminal have no application, even before the poisoned mount is discarded.
    const poisonedHarness = installerHarness({ poisonedVersion: VERSION_2 });
    poisonedHarness.installer.prepareFresh = async () => {
      throw new Error("fresh runtime failed");
    };
    const poisoned = observe(
      poisonedHarness.installer,
      fakeTransport({ snapshot: () => snapshot(2, VERSION_2) }),
    );
    await poisoned.client.installSnapshot(snapshot(1, VERSION_1));
    expect(await poisoned.client.installSnapshot(snapshot(2, VERSION_2))).toBe("terminal");
    expect(poisoned.phases.slice(-3)).toEqual([
      "installing:app",
      "rebuilding:none",
      "terminal:none",
    ]);
  });

  it("settles terminal after poisoned-runtime discard when fresh replay cannot prepare", async () => {
    const poisoned = installerHarness({ poisonedVersion: VERSION_2 });
    poisoned.installer.prepareFresh = async () => {
      throw new Error("fresh runtime failed");
    };
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        snapshot: () =>
          ownProjectBrowserSnapshotV1({
            revision: 1,
            kind: "snapshot",
            cursor: cursor(2),
            release: release(VERSION_2),
          }),
      }),
      installer: poisoned.installer,
      fence: fenceHarness().fence,
      bounds,
    });
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
      ),
    ).toBe("terminal");
    expect(poisoned.discards).toEqual(["discarded"]);
    expect(client.activeRelease).toBeUndefined();
    expect(client.phase).toBe("terminal");
  });

  it("owns commit results and refuses unknown, misspelled, or extended shapes", async () => {
    const invalidResults: readonly unknown[] = [
      { outcome: "commited" },
      { outcome: "committed", extra: true },
      { outcome: "unknown" },
    ];
    for (const invalid of invalidResults) {
      const fenced = fenceHarness();
      const installer: TransactionalProjectReleaseInstaller = {
        async prepare() {
          return {
            commit: async () => invalid as never,
            abort() {
              /* invalid candidate cleanup */
            },
          };
        },
        discardPoisoned() {
          /* invalid boundary is discarded */
        },
        prepareFresh: async () => {
          throw new Error("not selected");
        },
      };
      const client = createProjectBrowserClient({
        transport: fakeTransport(),
        installer,
        fence: fenced.fence,
        bounds,
      });
      expect(
        await client.installSnapshot(
          ownProjectBrowserSnapshotV1({
            revision: 1,
            kind: "snapshot",
            cursor: cursor(1),
            release: release(),
          }),
        ),
      ).toBe("terminal");
      expect(client.phase).not.toBe("active");
      expect(client.activeRelease).toBeUndefined();
      expect(fenced.values.at(-1)).toBe(true);
    }
  });

  it("fences an open document before cleaning up after an invalid in-task commit result", async () => {
    const fenced = fenceHarness();
    const installer = installerHarness().installer;
    const originalPrepare = installer.prepare;
    const atCleanup: (boolean | undefined)[] = [];
    installer.prepare = async (value) => {
      const prepared = await originalPrepare(value);
      if (value.versionId !== VERSION_2) return prepared;
      return {
        commit: () => ({ outcome: "commited" }) as never,
        abort() {
          atCleanup.push(fenced.values.at(-1));
        },
      };
    };
    const discard = installer.discardPoisoned;
    installer.discardPoisoned = () => {
      atCleanup.push(fenced.values.at(-1));
      return discard();
    };
    const client = createProjectBrowserClient({
      transport: fakeTransport(),
      installer,
      fence: fenced.fence,
      bounds,
    });
    const snapshot = (n: number, versionId?: typeof VERSION_2) =>
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(n),
        release: release(versionId),
      });
    expect(await client.installSnapshot(snapshot(1))).toBe("installed");
    expect(fenced.values.at(-1)).toBe(false);
    expect(await client.installSnapshot(snapshot(2, VERSION_2))).toBe("terminal");
    expect(atCleanup).toEqual([true, true]);
  });

  it("stops behind an in-flight prepare and never lets it commit or reopen", async () => {
    let releasePrepare!: (
      prepared: Awaited<ReturnType<TransactionalProjectReleaseInstaller["prepare"]>>,
    ) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const preparedPromise = new Promise<
      Awaited<ReturnType<TransactionalProjectReleaseInstaller["prepare"]>>
    >((resolve) => {
      releasePrepare = resolve;
    });
    const commit = vi.fn(() => ({ outcome: "committed" as const }));
    const abort = vi.fn();
    const installer: TransactionalProjectReleaseInstaller = {
      prepare: async () => {
        markStarted();
        return preparedPromise;
      },
      discardPoisoned() {
        /* not selected */
      },
      prepareFresh: async () => {
        throw new Error("not selected");
      },
    };
    const fenced = fenceHarness();
    const client = createProjectBrowserClient({
      transport: fakeTransport(),
      installer,
      fence: fenced.fence,
      bounds,
    });
    const install = client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    await started;
    const stopped = client.stop();
    releasePrepare({ commit, abort });
    await stopped;
    expect(await install).toBe("stale");
    expect(commit).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledOnce();
    expect(client.activeRelease).toBeUndefined();
    expect(client.phase).toBe("stopped");
    expect(fenced.values.at(-1)).toBe(true);
  });

  it("awaits an already-started commit and leaves stopped as the final phase", async () => {
    let finishCommit!: () => void;
    let markCommitStarted!: () => void;
    const commitStarted = new Promise<void>((resolve) => {
      markCommitStarted = resolve;
    });
    const commitFlight = new Promise<void>((resolve) => {
      finishCommit = resolve;
    });
    const phases: string[] = [];
    const installer: TransactionalProjectReleaseInstaller = {
      async prepare() {
        return {
          async commit() {
            markCommitStarted();
            await commitFlight;
            return { outcome: "committed" as const };
          },
          abort() {
            /* commit already started */
          },
        };
      },
      discardPoisoned() {
        /* not selected */
      },
      prepareFresh: async () => {
        throw new Error("not selected");
      },
    };
    const fenced = fenceHarness();
    const client = createProjectBrowserClient({
      transport: fakeTransport(),
      installer,
      fence: fenced.fence,
      bounds,
      onPhase: (phase) => phases.push(phase),
    });
    const installing = client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    await commitStarted;
    const stopFenceIndex = fenced.values.length;
    const stopPhaseIndex = phases.length;
    let stopResolved = false;
    const stopped = client.stop().then(() => {
      stopResolved = true;
    });
    await Promise.resolve();
    expect(stopResolved).toBe(false);
    finishCommit();
    await Promise.all([installing, stopped]);
    expect(client.phase).toBe("stopped");
    expect(phases.at(-1)).toBe("stopped");
    expect(phases.slice(stopPhaseIndex)).not.toContain("active");
    expect(fenced.values.slice(stopFenceIndex).every((value) => value)).toBe(true);
    await Promise.resolve();
    expect(phases.at(-1)).toBe("stopped");
  });

  it("resyncs an installed-but-stale document to the exact snapshot", async () => {
    const prepared = installerHarness();
    const fenced = fenceHarness();
    const transport = fakeTransport({
      state: (request) =>
        request.versionId === VERSION_1
          ? { revision: 1, kind: "client-syncing", latestCursor: cursor(2) }
          : {
              revision: 1,
              kind: "installed-eligible",
              cursor: request.cursor,
              projectId: request.projectId,
              versionId: request.versionId,
            },
      snapshot: () =>
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
    });
    const client = createProjectBrowserClient({
      transport,
      installer: prepared.installer,
      fence: fenced.fence,
      bounds,
    });
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(1),
          release: release(),
        }),
      ),
    ).toBe("installed");
    expect(prepared.commits).toEqual([VERSION_1, VERSION_2]);
    expect(client.activeRelease?.versionId).toBe(VERSION_2);
    expect(client.phase).toBe("active");
  });

  // A restarted browser service broadcasts its recovered release, then settles the same record
  // again under the next cursor before the document reports it installed.
  it("adopts the running release under the newer cursor a resync snapshot names, without preparing it again", async () => {
    const prepared = installerHarness();
    const transport = fakeTransport({
      state: (request) =>
        request.cursor.seq === 1
          ? { revision: 1, kind: "client-syncing", latestCursor: cursor(2) }
          : {
              revision: 1,
              kind: "installed-eligible",
              cursor: request.cursor,
              projectId: request.projectId,
              versionId: request.versionId,
            },
      snapshot: () =>
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(),
        }),
    });
    const client = createProjectBrowserClient({
      transport,
      installer: prepared.installer,
      fence: fenceHarness().fence,
      bounds,
    });
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(1),
          release: release(),
        }),
      ),
    ).toBe("installed");
    expect(prepared.commits).toEqual([VERSION_1]);
    expect(client.activeCursor).toEqual(cursor(2));
    expect(client.phase).toBe("active");
  });

  it("follows same-cursor client-syncing to the advertised latest snapshot", async () => {
    const prepared = installerHarness();
    let installed = 0;
    const transport = fakeTransport({
      state: (request) => {
        if (request.kind === "held") {
          return {
            revision: 1,
            kind: "client-held",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        }
        installed += 1;
        if (installed === 1) throw new Error("lost installed response");
        if (installed === 2)
          return { revision: 1, kind: "client-syncing", latestCursor: cursor(2) };
        return {
          revision: 1,
          kind: "installed-eligible",
          cursor: request.cursor,
          projectId: request.projectId,
          versionId: request.versionId,
        };
      },
      snapshot: () =>
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(2),
          release: release(VERSION_2),
        }),
    });
    const client = createProjectBrowserClient({
      transport,
      installer: prepared.installer,
      fence: fenceHarness().fence,
      bounds,
    });
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(1),
          release: release(),
        }),
      ),
    ).toBe("held");
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(1),
          release: release(),
        }),
      ),
    ).toBe("installed");
    expect(prepared.commits).toEqual([VERSION_1, VERSION_2]);
    expect(client.activeRelease?.versionId).toBe(VERSION_2);
  });

  // `program` events reach the controller, never move the resume
  // cursor, and every (re)connect is reported so open mounts re-read status.
  it("delivers program events and reports every feed (re)connect without adopting their ids", async () => {
    const prepared = installerHarness();
    const opened: Array<string | undefined> = [];
    const changes: string[] = [];
    const generations: unknown[] = [];
    const previews: string[] = [];
    let feeds = 0;
    let installs = 0;
    let releaseThird!: () => void;
    const thirdOpened = new Promise<void>((resolve) => {
      releaseThird = resolve;
    });
    const releaseFrame = encoder.encode(
      `id: pbe1.host1.1\nevent: release\ndata: ${JSON.stringify({
        revision: 1,
        kind: "release",
        cursor: cursor(1),
        release: release(),
      })}\n\n`,
    );
    const programFrame = (id: string, programId: string) =>
      encoder.encode(
        `id: ${id}\nevent: program\ndata: ${JSON.stringify({
          revision: 1,
          kind: "program-changed",
          programId,
        })}\n\n`,
      );
    const previewFrame = (kind: "preview-changed" | "preview-invalidated") =>
      encoder.encode(
        `id: pbe1.host1.1\nevent: preview\ndata: ${JSON.stringify({ revision: 1, kind })}\n\n`,
      );
    const stream = (...frames: Uint8Array[]) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const frame of frames) controller.enqueue(frame);
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    const transport = fakeTransport({
      open: async (lastEventId) => {
        opened.push(lastEventId);
        if (opened.length === 1)
          return stream(
            releaseFrame,
            programFrame("pbe1.host1.1", "notes"),
            previewFrame("preview-changed"),
          );
        // A run change of a program reaches its own callback, not the program change one.
        if (opened.length === 2) {
          return stream(
            previewFrame("preview-invalidated"),
            programFrame("pbe1.host1.9", "tasks"),
            encoder.encode(
              `id: pbe1.host1.9\nevent: program\n` +
                `data: ${JSON.stringify({
                  revision: 1,
                  kind: "program-generation-changed",
                  programId: "tasks",
                  runId: "mgr1_1",
                  status: "settled",
                })}\n\n`,
            ),
          );
        }
        releaseThird();
        return new Response(
          new ReadableStream<Uint8Array>({
            start() {
              /* held open until stop */
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    const client = createProjectBrowserClient({
      transport,
      installer: prepared.installer,
      fence: fenceHarness().fence,
      bounds,
      reconnectDelay: () => 0,
      onProgramChange: (programId) => changes.push(programId),
      onPreviewChange: (reason) => previews.push(reason),
      onProgramGenerationChange: (change) => generations.push(change),
      onFeedOpen: () => {
        feeds += 1;
      },
      onReleaseInstalled: () => {
        installs += 1;
      },
    });
    void client.start();
    await thirdOpened;
    expect(changes).toEqual(["notes", "tasks"]);
    expect(generations).toEqual([{ programId: "tasks", runId: "mgr1_1", status: "settled" }]);
    expect(previews).toEqual(["changed", "invalidated"]);
    await vi.waitFor(() => expect(feeds).toBe(3));
    // One installed release, reported once (the controller reopens image-not-current mounts on it).
    expect(installs).toBe(1);
    // The program event's id is never the resume cursor.
    expect(opened).toEqual([undefined, "pbe1.host1.1", "pbe1.host1.1"]);
    await client.stop();
  });

  it("reopens the feed from the same event id for a new page user, with no snapshot, and stop still ends it", async () => {
    const prepared = installerHarness();
    const fenced = fenceHarness();
    const opened: Array<string | undefined> = [];
    const signals: AbortSignal[] = [];
    let snapshots = 0;
    const waiters: Array<() => void> = [];
    const opens = (count: number) =>
      new Promise<void>((resolve) => {
        const check = () => (opened.length >= count ? resolve() : waiters.push(check));
        check();
      });
    const transport = fakeTransport({
      open: async (lastEventId, signal) => {
        opened.push(lastEventId);
        signals.push(signal);
        for (const wake of waiters.splice(0)) wake();
        return new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              signal.addEventListener("abort", () => stream.error(new Error("aborted")), {
                once: true,
              });
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
      snapshot: () => {
        snapshots += 1;
        return ownProjectBrowserSnapshotV1({
          revision: 1,
          kind: "snapshot",
          cursor: cursor(1),
          release: release(),
        });
      },
    });
    const delays: number[] = [];
    const client = createProjectBrowserClient({
      transport,
      installer: prepared.installer,
      fence: fenced.fence,
      bounds,
      reconnectDelay: (attempt) => {
        delays.push(attempt);
        return 0;
      },
    });

    client.reopenFeed();
    const running = client.start();
    await opens(1);
    client.reopenFeed();
    await opens(2);
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]!.aborted).toBe(false);
    expect(opened[1]).toBe(opened[0]);
    expect(snapshots).toBe(0);
    expect(delays).toEqual([]);

    await client.stop();
    await running;
    expect(signals[1]!.aborted).toBe(true);
    expect(opened).toHaveLength(2);
    client.reopenFeed();
    expect(opened).toHaveLength(2);
  });

  // BUGS #6618: a busy page takes B's event after C was promoted. The gateway refuses B's
  // `installed` report (409, its headers no longer name the served release), and the page still
  // installs B and then C in place, in order, with no snapshot jump and no fresh document.
  it("installs a release it took late, then its successor in place, when the late report is refused", async () => {
    const prepared = installerHarness();
    let snapshots = 0;
    const events = [
      [1, VERSION_1],
      [2, VERSION_2],
      [3, VERSION_3],
    ] as const;
    const body = events
      .map(
        ([seq, version]) =>
          `id: pbe1.host1.${seq}\nevent: release\ndata: ${JSON.stringify({
            revision: 1,
            kind: "release",
            cursor: cursor(seq),
            release: release(version),
          })}\n\n`,
      )
      .join("");
    let drained!: () => void;
    const reachedEnd = new Promise<void>((resolve) => {
      drained = resolve;
    });
    const transport = fakeTransport({
      open: async (lastEventId) => {
        if (lastEventId !== undefined) {
          drained();
          return new Response(
            new ReadableStream<Uint8Array>({
              start() {
                /* held open until stop */
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(body));
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
      snapshot: () => {
        snapshots += 1;
        throw new Error("a late page follows its feed, not the latest snapshot");
      },
      state: (request) => {
        // C is served: B's report names a superseded release.
        if (request.versionId === VERSION_2) throw new Error("409 project-release-refused");
        return {
          revision: 1,
          kind: "installed-eligible",
          cursor: request.cursor,
          projectId: request.projectId,
          versionId: request.versionId,
        };
      },
    });
    const client = createProjectBrowserClient({
      transport,
      installer: prepared.installer,
      fence: fenceHarness().fence,
      bounds,
      reconnectDelay: () => 0,
    });
    void client.start();
    await reachedEnd;
    expect(prepared.commits).toEqual([VERSION_1, VERSION_2, VERSION_3]);
    expect(prepared.fresh).toEqual([]);
    expect(snapshots).toBe(0);
    expect(client.activeRelease?.versionId).toBe(VERSION_3);
    expect(client.phase).toBe("active");
    expect(client.lastEventId).toBe("pbe1.host1.3");
    await client.stop();
  });

  it("reconnects from the last installed event id", async () => {
    const prepared = installerHarness();
    const fenced = fenceHarness();
    const opened: Array<string | undefined> = [];
    let releaseSecond!: () => void;
    const secondOpened = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const event = {
      revision: 1,
      kind: "release",
      cursor: cursor(1),
      release: release(),
    };
    const frame = encoder.encode(
      `id: pbe1.host1.1\nevent: release\ndata: ${JSON.stringify(event)}\n\n`,
    );
    const transport = fakeTransport({
      open: async (lastEventId) => {
        opened.push(lastEventId);
        if (opened.length === 1) {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(frame);
                controller.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        releaseSecond();
        return new Response(
          new ReadableStream<Uint8Array>({
            start() {
              /* held open until stop */
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    const client = createProjectBrowserClient({
      transport,
      installer: prepared.installer,
      fence: fenced.fence,
      bounds,
      reconnectDelay: () => 0,
    });
    void client.start();
    await secondOpened;
    expect(opened).toEqual([undefined, "pbe1.host1.1"]);
    expect(client.activeRelease?.versionId).toBe(VERSION_1);
    await client.stop();
  });

  it("reports a coded boot hold, keeps following without resync and clears it when the feed installs", async () => {
    const prepared = installerHarness();
    const holds: Array<string | undefined> = [];
    let snapshots = 0;
    let opens = 0;
    const held = (fault: "user" | "system") =>
      Response.json(
        {
          revision: 2,
          kind: "boot-held",
          stage: "lifecycle-pending",
          diagnostic: {
            code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
            fault,
            message: "candidate predecessor is missing",
            repair: { id: "report-system-fault", params: { component: "local-process" } },
          },
        },
        { status: 503 },
      );
    const event = { revision: 1, kind: "release", cursor: cursor(1), release: release() };
    const transport = fakeTransport({
      open: async () => {
        opens += 1;
        if (opens === 1) return held("system");
        if (opens === 2) return held("user");
        return new Response(
          `id: pbe1.host1.1\nevent: release\ndata: ${JSON.stringify(event)}\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    const requestSnapshot = transport.requestSnapshot;
    transport.requestSnapshot = async (signal) => {
      snapshots += 1;
      return requestSnapshot(signal);
    };
    const client = createProjectBrowserClient({
      transport,
      installer: prepared.installer,
      fence: fenceHarness().fence,
      bounds,
      // A hold is a 503: followed like any unavailable service.
      reconnectDelay: () => (opens < 3 ? 0 : null),
      onBootHold: (hold) => {
        holds.push(
          hold === undefined ? undefined : `${hold.diagnostic.code}:${hold.diagnostic.fault}`,
        );
      },
    });
    await client.start();
    expect(opens).toBe(3);
    expect(holds).toEqual([
      "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN:system",
      "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN:user",
      undefined,
    ]);
    expect(snapshots).toBe(0);
    expect(client.phase).toBe("active");
    expect(prepared.commits).toEqual([VERSION_1]);
  });

  it("a plain waiting answer is never a boot hold, and a never-installed page reloads for a restarted gateway", async () => {
    const holds: unknown[] = [];
    const waitingTransport = fakeTransport({
      open: async () => new Response("project-waiting", { status: 503 }),
    });
    waitingTransport.requestSnapshot = async () => {
      throw new Error("project browser snapshot failed with HTTP 503");
    };
    const waiting = createProjectBrowserClient({
      transport: waitingTransport,
      installer: installerHarness().installer,
      fence: fenceHarness().fence,
      bounds,
      reconnectDelay: () => null,
      onBootHold: (hold) => {
        holds.push(hold);
      },
    });
    await waiting.start();
    expect(holds).toEqual([]);
    expect(waiting.phase).toBe("disconnected");

    let reloads = 0;
    const restarted = createProjectBrowserClient({
      transport: fakeTransport({
        open: async () => new Response("project-client-refused", { status: 403 }),
      }),
      installer: installerHarness().installer,
      fence: fenceHarness().fence,
      bounds,
      reconnectDelay: () => 0,
      reloadDocument: () => {
        reloads += 1;
      },
    });
    await restarted.start();
    expect(reloads).toBe(1);
  });

  /** The KST_AUTHORING_STOPPED hold serving pushes on an open stream when authoring stopped, for `reason`. */
  const authoringStopped = (reason: string) => ({
    revision: 2,
    kind: "boot-held",
    stage: "lifecycle-pending",
    diagnostic: {
      code: "KST_AUTHORING_STOPPED",
      fault: "system",
      message: "KST_AUTHORING_STOPPED: authoring stopped",
      repair: { id: "retry-after", params: { reason } },
    },
  });
  /** The browser runtime's service worker while no guest server listens: no hold, no shell. */
  const routeUnavailable = () =>
    Response.json(
      {
        code: "KST_GUEST_ROUTE_UNAVAILABLE",
        fault: "system",
        message: "KST_GUEST_ROUTE_UNAVAILABLE: route-unavailable",
      },
      { status: 503 },
    );
  const releaseFrame = `id: pbe1.host1.1\nevent: release\ndata: ${JSON.stringify({ revision: 1, kind: "release", cursor: cursor(1), release: release() })}\n\n`;
  const sse = (body: string) =>
    new Response(body, { headers: { "content-type": "text/event-stream" } });

  it("shows the hold its open stream carries at once, keeps it while nothing answers, and drops it when a restarted gateway refuses the client and the document stays", async () => {
    const prepared = installerHarness();
    const opened: Array<string | undefined> = [];
    const shown: Array<{ hold: string | undefined; opens: number }> = [];
    const unreachable: Array<{ value: boolean; opens: number }> = [];
    const reload = vi.fn((): boolean => false);
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        snapshot: () => {
          throw new Error("no gateway");
        },
        open: async (lastEventId) => {
          opened.push(lastEventId);
          if (opened.length === 1) {
            // The release, then the holds: `stopped`, then `restarting`; the restart then closes
            // the gateway, which ends the stream.
            return sse(
              releaseFrame +
                `id: pbe1.host1.1\nevent: hold\ndata: ${JSON.stringify(authoringStopped("stopped"))}\n\n` +
                `id: pbe1.host1.1\nevent: hold\ndata: ${JSON.stringify(authoringStopped("restarting"))}\n\n`,
            );
          }
          if (opened.length === 2) throw new TypeError("fetch failed");
          if (opened.length === 3) return routeUnavailable();
          return new Response("project-client-refused", { status: 403 });
        },
      }),
      installer: prepared.installer,
      fence: fenceHarness().fence,
      bounds,
      reconnectDelay: () => 0,
      reloadDocument: reload,
      onBootHold: (hold) => {
        shown.push({
          hold: hold === undefined ? undefined : JSON.stringify(hold.diagnostic.repair?.params),
          opens: opened.length,
        });
      },
      onUnreachable: (value) => {
        unreachable.push({ value, opens: opened.length });
      },
    });
    try {
      await client.start();
      // Both holds came on the first stream, before any reconnect, and the hold stays known while
      // nothing answers. The refused reload keeps the document: the old hold ends.
      expect(shown).toEqual([
        { hold: '{"reason":"stopped"}', opens: 1 },
        { hold: '{"reason":"restarting"}', opens: 1 },
        { hold: undefined, opens: 4 },
      ]);
      // The hold's stream ended and nothing answers: that is said too, since the hold's gateway
      // may never return (a failed restart, a stop). A gateway's answer ends it.
      expect(unreachable).toEqual([
        { value: true, opens: 2 },
        { value: false, opens: 4 },
      ]);
      expect(reload).toHaveBeenCalledOnce();
      expect(opened).toEqual([undefined, "pbe1.host1.1", "pbe1.host1.1", "pbe1.host1.1"]);
      // The page kept its release throughout.
      expect(client.activeRelease).toEqual(release());
      expect(prepared.commits).toEqual([VERSION_1]);
    } finally {
      await client.stop();
    }
  });

  it("says nothing answers while a reconnect reaches no gateway; any gateway answer ends it", async () => {
    const identity = `b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    let opens = 0;
    const unreachable: Array<{ value: boolean; opens: number }> = [];
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        snapshot: () => {
          throw new Error("no gateway");
        },
        open: async () => {
          opens += 1;
          switch (opens) {
            case 1:
              // A normal stop or restart ends the stream with no hold.
              return sse(releaseFrame);
            case 2:
              throw new TypeError("fetch failed");
            case 3:
              return routeUnavailable();
            case 4:
              // The gateway's own wait answer names its shell: it answered.
              return new Response("project-activating", {
                status: 503,
                headers: { [PROJECT_SHELL_IDENTITY_HEADER]: identity },
              });
            case 5:
              throw new TypeError("fetch failed");
            default:
              return sse("");
          }
        },
      }),
      installer: installerHarness().installer,
      fence: fenceHarness().fence,
      bounds,
      shellIdentity: identity,
      reconnectDelay: () => (opens < 6 ? 0 : null),
      onUnreachable: (value) => {
        unreachable.push({ value, opens });
      },
    });
    try {
      await client.start();
      expect(unreachable).toEqual([
        { value: true, opens: 2 },
        { value: false, opens: 4 },
        { value: true, opens: 5 },
        { value: false, opens: 6 },
      ]);
    } finally {
      await client.stop();
    }
  });

  it.each([false, true])(
    "reloads an installed client refused after restart; a refused reload stops following (vetoed: %s)",
    async (vetoFirst) => {
      const prepared = installerHarness();
      const opened: Array<string | undefined> = [];
      const reload = vi.fn((): boolean => !(vetoFirst && reload.mock.calls.length === 1));
      const snapshot = vi.fn(() => {
        throw new Error("restarted gateway refuses the old client");
      });
      const event = { revision: 1, kind: "release", cursor: cursor(1), release: release() };
      const client = createProjectBrowserClient({
        transport: fakeTransport({
          snapshot,
          open: async (lastEventId) => {
            opened.push(lastEventId);
            if (opened.length === 1) {
              return new Response(
                `id: pbe1.host1.1\nevent: release\ndata: ${JSON.stringify(event)}\n\n`,
                { headers: { "content-type": "text/event-stream" } },
              );
            }
            expect(client.activeRelease).toEqual(release());
            expect(client.activeCursor).toEqual(cursor(1));
            return new Response("project-client-refused", { status: 403 });
          },
        }),
        installer: prepared.installer,
        fence: fenceHarness().fence,
        bounds,
        reconnectDelay: (attempt) => (attempt <= 2 ? 0 : null),
        reloadDocument: reload,
      });
      try {
        await client.start();
        // A refused reload keeps the document and its notice's retry; the feed stays refused.
        expect(reload).toHaveBeenCalledOnce();
        expect(opened).toEqual([undefined, "pbe1.host1.1"]);
        expect(snapshot).toHaveBeenCalledTimes(vetoFirst ? 1 : 0);
        expect(client.activeRelease).toEqual(release());
        expect(client.lastEventId).toBe("pbe1.host1.1");
        expect(prepared.commits).toEqual([VERSION_1]);
        expect(prepared.discards).toEqual([]);
      } finally {
        await client.stop();
      }
    },
  );

  it.each([
    { status: 403, body: "project-client-refused\n" },
    { status: 503, body: "project-client-refused" },
  ])(
    "does not reload an installed client for another refusal ($status, $body)",
    async ({ status, body }) => {
      const prepared = installerHarness();
      const reload = vi.fn();
      const snapshot = vi.fn(() => {
        throw new Error("gateway unavailable");
      });
      const client = createProjectBrowserClient({
        transport: fakeTransport({ snapshot, open: async () => new Response(body, { status }) }),
        installer: prepared.installer,
        fence: fenceHarness().fence,
        bounds,
        reconnectDelay: () => null,
        reloadDocument: reload,
      });
      try {
        expect(
          await client.installIssued(cursor(1), release(), () =>
            prepared.installer.prepare(release()),
          ),
        ).toBe("installed");
        await client.start();
        expect(reload).not.toHaveBeenCalled();
        expect(snapshot).toHaveBeenCalledOnce();
        expect(client.activeRelease).toEqual(release());
        expect(client.lastEventId).toBe("pbe1.host1.1");
        expect(prepared.commits).toEqual([VERSION_1]);
      } finally {
        await client.stop();
      }
    },
  );

  it("a pre-render failure document follows the feed from its cursor and reloads only on a newer release", async () => {
    const frame = (seq: number, epoch = "host1") =>
      encoder.encode(
        `id: pbe1.${epoch}.${seq}\nevent: release\ndata: ${JSON.stringify({ revision: 1, kind: "release", cursor: cursor(seq, epoch), release: release() })}\n\n`,
      );
    const stream = (...frames: Uint8Array[]) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const bytes of frames) controller.enqueue(bytes);
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    const opened: Array<string | undefined> = [];
    const reloads: number[] = [];
    // First connection replays only the failed cursor itself and drops; the second carries seq 4.
    const follower = followProjectBootstrapFailure({
      transport: {
        openEvents: async (lastEventId) => {
          opened.push(lastEventId);
          return opened.length === 1 ? stream(frame(3)) : stream(frame(4));
        },
      },
      cursor: cursor(3),
      bounds,
      reload: () => {
        reloads.push(opened.length);
      },
      reconnectDelay: () => 0,
    });
    expect(await follower.done).toBe("reloading");
    expect(opened).toEqual(["pbe1.host1.3", "pbe1.host1.3"]);
    expect(reloads).toEqual([2]);

    // A cursor of another epoch reloads; stop() ends a follower that never saw one.
    const epoch = followProjectBootstrapFailure({
      transport: { openEvents: async () => stream(frame(0, "host2")) },
      cursor: cursor(3),
      bounds,
      reload: () => {
        reloads.push(-1);
      },
      reconnectDelay: () => 0,
    });
    expect(await epoch.done).toBe("reloading");
    const idle = followProjectBootstrapFailure({
      transport: { openEvents: async () => stream(frame(2)) },
      cursor: cursor(3),
      bounds,
      reload: () => {
        reloads.push(-2);
      },
      reconnectDelay: () => 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    idle.stop();
    expect(await idle.done).toBe("stopped");
    expect(reloads).toEqual([2, -1]);
  });

  it("a pre-render failure document reloads when the gateway no longer knows its client, and backs off to 4 s", async () => {
    const reloads: string[] = [];
    const follower = followProjectBootstrapFailure({
      transport: {
        openEvents: async () => new Response("project-client-refused", { status: 403 }),
      },
      cursor: cursor(3),
      bounds,
      reload: () => {
        reloads.push("reset");
      },
      reconnectDelay: () => 0,
    });
    expect(await follower.done).toBe("reloading");
    expect(reloads).toEqual(["reset"]);
    // Any other refusal only reconnects.
    let opens = 0;
    const other = followProjectBootstrapFailure({
      transport: {
        openEvents: async () => {
          opens += 1;
          return new Response("project-waiting", { status: 503 });
        },
      },
      cursor: cursor(3),
      bounds,
      reload: () => {
        reloads.push("other");
      },
      reconnectDelay: () => 0,
    });
    await vi.waitFor(() => expect(opens).toBeGreaterThan(2));
    other.stop();
    expect(await other.done).toBe("stopped");
    expect(reloads).toEqual(["reset"]);
    expect([1, 2, 3, 4, 5, 6, 60, 10_000].map(projectFeedReconnectDelay)).toEqual([
      250, 500, 1_000, 2_000, 4_000, 4_000, 4_000, 4_000,
    ]);
  });

  it("keeps following a failed document when local input blocks its first reload", async () => {
    let attempts = 0;
    const follower = followProjectBootstrapFailure({
      transport: {
        openEvents: async () => new Response("project-client-refused", { status: 403 }),
      },
      cursor: cursor(3),
      bounds,
      reload: () => ++attempts > 1,
      reconnectDelay: () => 0,
    });
    expect(await follower.done).toBe("reloading");
    expect(attempts).toBe(2);
  });

  it("keeps reconnecting past six failed attempts until the restarted gateway refuses the client, then reloads", async () => {
    vi.useFakeTimers();
    try {
      let opens = 0;
      const reload = vi.fn(() => true);
      const client = createProjectBrowserClient({
        transport: fakeTransport({
          snapshot: () => {
            throw new Error("project service is restarting");
          },
          open: async () => {
            opens += 1;
            if (opens <= 12) throw new TypeError("fetch failed");
            return new Response("project-client-refused", { status: 403 });
          },
        }),
        installer: installerHarness().installer,
        fence: fenceHarness().fence,
        bounds,
        reloadDocument: reload,
      });
      const started = client.start();
      for (let step = 0; step < 20 && reload.mock.calls.length === 0; step += 1)
        await vi.advanceTimersByTimeAsync(4_000);
      await started;
      expect(opens).toBe(13);
      expect(reload).toHaveBeenCalledOnce();
      expect(client.phase).toBe("waiting");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { status: 406, body: "project-feed-refused" },
    { status: 409, body: "project-feed-cursor-refused" },
    { status: 403, body: "project-origin-refused" },
  ])(
    "a permanent refusal ($status) resynchronizes once and disconnects without retrying",
    async ({ status, body }) => {
      let opens = 0;
      const snapshot = vi.fn(() => {
        throw new Error("refused");
      });
      const client = createProjectBrowserClient({
        transport: fakeTransport({
          snapshot,
          open: async () => {
            opens += 1;
            return new Response(body, { status });
          },
        }),
        installer: installerHarness().installer,
        fence: fenceHarness().fence,
        bounds,
        reloadDocument: vi.fn(),
      });
      await client.start();
      expect(opens).toBe(1);
      expect(snapshot).toHaveBeenCalledOnce();
      expect(client.phase).toBe("disconnected");
    },
  );

  it("reloads when an events answer or a shell event names another shell; a refused reload keeps the document", async () => {
    const shellA = `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const shellB = `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const shellFrame = (identity: string) =>
      `id: pbe1.shell.0\nevent: shell\ndata: ${JSON.stringify({ revision: 1, kind: "shell", identity })}\n\n`;
    const releaseFrame = `id: pbe1.host1.1\nevent: release\ndata: ${JSON.stringify({
      revision: 1,
      kind: "release",
      cursor: cursor(1),
      release: release(),
    })}\n\n`;
    const stream = (identity: string, ...frames: string[]) =>
      new Response(frames.join(""), {
        headers: { "content-type": "text/event-stream", [PROJECT_SHELL_IDENTITY_HEADER]: identity },
      });
    const follow = async (identity: string, frames: string[], reload: () => boolean) => {
      const prepared = installerHarness();
      const client = createProjectBrowserClient({
        transport: fakeTransport({ open: async () => stream(identity, ...frames) }),
        installer: prepared.installer,
        fence: fenceHarness().fence,
        bounds,
        shellIdentity: shellA,
        reloadDocument: reload,
        reconnectDelay: () => null,
      });
      await client.start();
      await client.stop();
      return prepared.commits;
    };
    // The connect answer names another shell: the document reloads before installing anything.
    const onConnect = vi.fn(() => true);
    expect(await follow(shellB, [releaseFrame], onConnect)).toEqual([]);
    expect(onConnect).toHaveBeenCalledOnce();
    // A swap pushed while connected; its own identity is no change.
    const pushed = vi.fn(() => true);
    expect(
      await follow(
        shellA,
        [releaseFrame, shellFrame(shellA), shellFrame(shellB), releaseFrame],
        pushed,
      ),
    ).toEqual([VERSION_1]);
    expect(pushed).toHaveBeenCalledOnce();
    // A buffer that could not be saved refuses the reload: the document stays and keeps following.
    const refused = vi.fn(() => false);
    expect(await follow(shellA, [shellFrame(shellB), releaseFrame], refused)).toEqual([VERSION_1]);
    expect(refused).toHaveBeenCalledOnce();
    // Without its own identity a document never compares.
    const unknown = vi.fn(() => true);
    const prepared = installerHarness();
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        open: async () => stream(shellB, shellFrame(shellB), releaseFrame),
      }),
      installer: prepared.installer,
      fence: fenceHarness().fence,
      bounds,
      reloadDocument: unknown,
      reconnectDelay: () => null,
    });
    await client.start();
    await client.stop();
    expect(unknown).not.toHaveBeenCalled();
    expect(prepared.commits).toEqual([VERSION_1]);
  });

  it("a document's shell identity covers the manifest, the UI stylesheet and the panel modules", () => {
    const input = {
      javascript: encoder.encode("export{}"),
      stylesheet: encoder.encode("main{display:block}"),
      uiStylesheet: encoder.encode("[data-helm]{display:block}"),
      graphJavascript: encoder.encode("export class Graph {}"),
      highlighterJavascript: encoder.encode(
        "export async function highlightCode(){return '<pre>test</pre>'}",
      ),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: encoder.encode(
        "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
      ),
    };
    const module = (fill: string) => `/m/b3-${fill.repeat(32)}.js`;
    const panel = (entry: string, preloads: readonly string[]) => ({
      entry,
      base: module("2"),
      preloads,
      modules: new Map(),
    });
    const identity = (assets: ProjectShellAssets) => assets.identity;
    const current = new ProjectShellAssets(input, panel(module("1"), [module("2")]));
    expect(identity(new ProjectShellAssets(input, panel(module("1"), [module("2")])))).toBe(
      current.identity,
    );
    expect(identity(new ProjectShellAssets(input, panel(module("3"), [module("2")])))).not.toBe(
      current.identity,
    );
    expect(
      identity(new ProjectShellAssets(input, panel(module("1"), [module("2"), module("1")]))),
    ).not.toBe(current.identity);
    expect(
      identity(
        new ProjectShellAssets(
          { ...input, uiStylesheet: encoder.encode("[data-helm]{display:flex}") },
          panel(module("1"), [module("2")]),
        ),
      ),
    ).not.toBe(current.identity);
    expect(identity(new ProjectShellAssets(input))).not.toBe(current.identity);
    expect(
      new TextDecoder().decode(current.html(ownProjectBrowserBootstrapV1(bootstrap))),
    ).toContain(`<meta name="host-project-shell" content="${current.identity}">`);
  });

  it("a failure document reloads when the gateway serves another shell", async () => {
    const assets = new ProjectShellAssets({
      javascript: encoder.encode("export{}"),
      stylesheet: encoder.encode("main{display:block}"),
      uiStylesheet: encoder.encode("[data-helm]{display:block}"),
      graphJavascript: encoder.encode("export class Graph {}"),
      highlighterJavascript: encoder.encode(
        "export async function highlightCode(){return '<pre>test</pre>'}",
      ),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: encoder.encode(
        "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
      ),
    });
    const failure = {
      revision: 1,
      kind: "bootstrap-failure",
      attemptId: `pba1_${"a".repeat(32)}`,
      cursor: cursor(3),
      release: release(),
      diagnostic: {
        code: "KST_SSR_RENDER_TIMEOUT",
        fault: "user",
        repairId: "shorten-ssr-render",
        params: { deadlineMs: 30_000 },
      },
    };
    const html = new TextDecoder().decode(
      assets.document({
        bootstrap: ownProjectBrowserBootstrapV1({
          ...bootstrap,
          selection: { kind: "failure", failure },
        }),
        inert: false,
      }),
    );
    const { JSDOM } = (await import("jsdom" as string)) as {
      JSDOM: new (html: string) => { window: { document: Document } };
    };
    const dom = new JSDOM(html);
    // As a karstbox editor (`bootstrap.karstbox` marks it), the failure page is its first outcome.
    dom.window.document.documentElement.setAttribute("data-karstbox", "https://page.example.test");
    const served: string[] = [assets.identity, `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`];
    const reloads: number[] = [];
    let opens = 0;
    const view = {
      fetch: async () =>
        new Response("", {
          headers: {
            "content-type": "text/event-stream",
            [PROJECT_SHELL_IDENTITY_HEADER]: served[Math.min(opens++, 1)]!,
          },
        }),
      location: {
        href: "http://localhost/",
        reload: () => {
          reloads.push(opens);
        },
      },
      history: { state: null, replaceState() {} },
      addEventListener() {},
    };
    const document = new Proxy(dom.window.document, {
      get(target, key) {
        if (key === "defaultView") return view;
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    }) as Document;
    const started = await startProjectBrowserDocument(document, vi.fn(), {
      streamFetch: view.fetch,
    });
    if (!("kind" in started)) throw new Error("expected the failure follower");
    expect(dom.window.document.documentElement.getAttribute("data-project-delivery")).toBe(
      "refused",
    );
    expect(await started.done).toBe("reloading");
    // The first answer named the document's own shell; the second, another one.
    expect(reloads).toEqual([2]);
  });

  it("a failure document never creates an installer, and authored markup cannot shadow the gateway carrier", async () => {
    const assets = new ProjectShellAssets({
      javascript: encoder.encode("export{}"),
      stylesheet: encoder.encode("main{display:block}"),
      uiStylesheet: encoder.encode("[data-helm]{display:block}"),
      graphJavascript: encoder.encode("export class Graph {}"),
      highlighterJavascript: encoder.encode(
        "export async function highlightCode(){return '<pre>test</pre>'}",
      ),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: encoder.encode(
        "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
      ),
    });
    const failure = {
      revision: 1,
      kind: "bootstrap-failure",
      attemptId: `pba1_${"a".repeat(32)}`,
      cursor: cursor(3),
      release: release(),
      diagnostic: {
        code: "KST_SSR_RENDER_TIMEOUT",
        fault: "user",
        repairId: "shorten-ssr-render",
        params: { deadlineMs: 30_000 },
      },
    };
    const forged = JSON.stringify({ ...bootstrap, browserClientId: `pbc1_${"f".repeat(32)}` });
    const html = new TextDecoder().decode(
      assets.document({
        bootstrap: ownProjectBrowserBootstrapV1({
          ...bootstrap,
          selection: { kind: "failure", failure },
        }),
        inert: false,
        // Authored output trying both a nested carrier and breaking out of the mount.
        mountHtml:
          `<script type="application/json" data-project-bootstrap>${forged}</script>` +
          `</main><script type="application/json" data-project-bootstrap>${forged}</script>`,
      }),
    );
    const { JSDOM } = (await import("jsdom" as string)) as {
      JSDOM: new (html: string) => { window: { document: Document } };
    };
    const dom = new JSDOM(html);
    const opened: Array<string | null> = [];
    const clients: Array<string | null> = [];
    const reloads: number[] = [];
    const next = encoder.encode(
      `id: pbe1.host1.4\nevent: release\ndata: ${JSON.stringify({ revision: 1, kind: "release", cursor: cursor(4), release: release() })}\n\n`,
    );
    const view = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        opened.push(headers.get("last-event-id"));
        clients.push(headers.get(PROJECT_BROWSER_CLIENT_HEADER));
        void input;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(next);
              controller.close();
            },
          }),
          {
            headers: { "content-type": "text/event-stream" },
          },
        );
      },
      location: {
        href: "http://localhost/",
        reload: () => {
          reloads.push(1);
        },
      },
      history: { state: null, replaceState() {} },
      addEventListener() {},
    };
    const document = new Proxy(dom.window.document, {
      get(target, key) {
        if (key === "defaultView") return view;
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    }) as Document;
    showHistoryTab(dom.window.document);
    const installerFactory = vi.fn();
    const installedHistory = vi.fn();
    const disposeHistory = vi.fn();
    const started = await startProjectBrowserDocument(document, installerFactory, {
      streamFetch: view.fetch,
      loadHistoryPanel: async () => ({
        mountHistoryPanel(element: HTMLElement) {
          element.textContent = "Current history on the failure document";
          return {
            dispose: disposeHistory,
            prepareReload: () => true,
            setInstalled: installedHistory,
          };
        },
      }),
    });
    await vi.waitFor(() =>
      expect(installedHistory).toHaveBeenCalledWith({ phase: "failed", versionId: null }),
    );
    expect(document.querySelector("[data-history]")?.textContent).toContain("Current history");
    expect(installerFactory).not.toHaveBeenCalled();
    if (!("kind" in started)) throw new Error("expected the failure follower");
    expect(await started.done).toBe("reloading");
    expect(opened).toEqual(["pbe1.host1.3"]);
    expect(clients).toEqual([bootstrap.browserClientId]);
    expect(reloads).toEqual([1]);
    started.stop();
    expect(disposeHistory).toHaveBeenCalledOnce();
  });

  /**
   * A streamed SSR document (shell grant, root, then a terminal record or none) started
   * through the real document path in jsdom. The installer stands in for the runtime adapter: its
   * hydrated commit runs the root pass (`rootMounted`) with one streamed section still pending.
   */
  async function streamedDocument(
    terminal: "complete" | "refused" | "none",
    serverOwned = false,
    userChanged = false,
  ) {
    const assets = new ProjectShellAssets({
      javascript: encoder.encode("export{}"),
      stylesheet: encoder.encode("main{display:block}"),
      uiStylesheet: encoder.encode("[data-helm]{display:block}"),
      graphJavascript: encoder.encode("export class Graph {}"),
      highlighterJavascript: encoder.encode(
        "export async function highlightCode(){return '<pre>test</pre>'}",
      ),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: encoder.encode(
        "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
      ),
    });
    const hex = (fill: string) => fill.repeat(CANONICAL_DIGEST_HEX_LENGTH);
    const grant = ownBootstrapShellGrantV1({
      revision: 1,
      kind: "bootstrap-shell-grant",
      attemptId: `pba1_${hex("a")}`,
      browserClientId: bootstrap.browserClientId,
      release: release(),
      cursor: cursor(3),
      releaseImageId: `b3:${hex("c")}`,
      uiPlanDigest: `b3:${hex("d")}`,
      clientScopeEpoch: `cse1_b3:${hex("e")}`,
      route: { pathname: "/", search: "", routeId: null },
      hydration: { renderId: "t", clientOnlySlots: [], derivedRegions: [] },
    });
    const bound = { revision: 1, attemptId: grant.attemptId, grantDigest: grantDigest(grant) };
    const carriers =
      terminal === "complete"
        ? [
            {
              attribute: "data-bootstrap-witness",
              value: {
                ...bound,
                kind: "bootstrap-terminal-witness",
                outcome: "complete",
                failedBoundaries: [],
              },
            },
          ]
        : terminal === "refused"
          ? [
              {
                attribute: "data-bootstrap-refusal",
                value: {
                  ...bound,
                  kind: "bootstrap-refusal",
                  boundary: null,
                  diagnostic: {
                    code: "KST_SSR_REFUSED_AFTER_SHELL",
                    fault: "user",
                    repairId: "fix-ssr-render",
                    params: {
                      cause: "KST_ACTION_DURING_RENDER",
                      causeRepairId: "move-managed-operation-out-of-render",
                    },
                  },
                },
              },
            ]
          : [];
    const html = new TextDecoder().decode(
      assets.document({
        bootstrap: ownProjectBrowserBootstrapV1({
          ...bootstrap,
          publicEnvironment: {},
          selection: { kind: "ssr", grant },
        }),
        inert: true,
        headHtml: `<link rel="stylesheet" data-release-stylesheet href="${release().stylesheet.path}">`,
        mountHtml: '<div data-app-host data-app-mount data-ssr-root><p id="shell">shell</p></div>',
        carriers,
      }),
    );
    const { JSDOM } = (await import("jsdom" as string)) as {
      JSDOM: new (html: string, options: { url: string }) => { window: Window & typeof globalThis };
    };
    const dom = new JSDOM(html, { url: `${bootstrap.browserOrigin}/` });
    // The kernel ledger after the root pass: `t1` arrived; `t0` never settled unless the stream completed.
    const held: string[] = [];
    (dom.window as unknown as { _$HY: unknown })._$HY = {
      r: { t0_fr: { s: terminal === "complete" ? 1 : 0 }, t1_fr: { s: 1 } },
      fr: {
        hold(id: string) {
          held.push(id);
          return true;
        },
      },
    };
    const sent: { path: string; attempt: string | null; lastEventId: string | null }[] = [];
    const reloads: number[] = [];
    const newer = encoder.encode(
      `id: pbe1.host1.4\nevent: release\ndata: ${JSON.stringify({
        revision: 1,
        kind: "release",
        cursor: cursor(4),
        release: release(),
        publicEnvironment: {},
      })}\n\n`,
    );
    const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const path = new URL(String(input as string | URL)).pathname;
      const headers = new Headers(init?.headers);
      sent.push({
        path,
        attempt: headers.get(PROJECT_BOOTSTRAP_ATTEMPT_HEADER),
        lastEventId: headers.get("last-event-id"),
      });
      if (path === PROJECT_BROWSER_PATHS_V1.events) {
        const frames = terminal === "complete" ? [] : [newer];
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (const bytes of frames) controller.enqueue(bytes);
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      if (userChanged && path === PROJECT_BROWSER_PATHS_V1.clientState) {
        return new Response(
          JSON.stringify({ revision: 1, code: "KST_PAGE_USER_CHANGED", fault: "user" }),
          {
            status: 409,
            headers: { "content-type": "application/json", ...responseHeaders(release()) },
          },
        );
      }
      if (path === PROJECT_BROWSER_PATHS_V1.clientState) {
        return new Response(
          JSON.stringify({
            revision: 1,
            kind: "installed-eligible",
            cursor: cursor(3),
            projectId: PROJECT_ID,
            versionId: VERSION_1,
          }),
          { headers: { "content-type": "application/json", ...responseHeaders(release()) } },
        );
      }
      if (path === PROJECT_BROWSER_DIAGNOSTIC_PATH)
        return new Response(null, { status: 204, headers: responseHeaders(release()) });
      return new Response("no such fixture route", { status: 404 });
    };
    const location = {
      origin: bootstrap.browserOrigin,
      href: `${bootstrap.browserOrigin}/`,
      pathname: "/",
      search: "",
      reload: () => {
        reloads.push(1);
      },
      assign: () => undefined,
      replace: () => undefined,
    };
    const bind = (target: object, key: PropertyKey): unknown => {
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === "function" && !/^[A-Z]/u.test(String(key))
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    };
    const view = new Proxy(dom.window, {
      get(target, key) {
        if (key === "fetch") return fetch;
        if (key === "location") return location;
        return bind(target, key);
      },
    });
    const document = new Proxy(dom.window.document, {
      get(target, key) {
        return key === "defaultView" ? view : bind(target, key);
      },
    }) as Document;
    const prepared: string[] = [];
    const installer: TransactionalProjectReleaseInstaller = {
      serverOwnedDocument: () => serverOwned,
      async prepare() {
        prepared.push("fresh");
        throw new Error("fixture renders nothing fresh");
      },
      async prepareHydrated(_release, adoption) {
        prepared.push("hydrated");
        return {
          abort() {},
          commit() {
            adoption.rootMounted?.();
            queueMicrotask(() =>
              adoption.onHydrated?.({
                ok: true,
                failedBoundaries: [],
                recovered: () => Promise.resolve(),
              }),
            );
            return { outcome: "committed" as const };
          },
        };
      },
      discardPoisoned() {},
      async prepareFresh() {
        prepared.push("fresh");
        throw new Error("fixture renders nothing fresh");
      },
    };
    const started = await startProjectBrowserDocument(document, () => installer, {
      reloadSettleMs: 1,
      streamFetch: fetch,
    });
    if ("kind" in started) throw new Error("expected the project client");
    return {
      client: started,
      held,
      sent,
      reloads,
      prepared,
      grant,
      mount: dom.window.document.querySelector("[data-project-application]")!,
      notice: () =>
        dom.window.document.querySelector("output[data-project-diagnostic]")?.textContent ?? null,
      navigationGuarded: () => Object.hasOwn(dom.window.history, "pushState"),
    };
  }

  it("a refused streamed document keeps its hydrated root live, holds the pending section and reloads on promotion", async () => {
    const page = await streamedDocument("refused");
    expect(page.client.phase).toBe("blocked");
    expect(page.prepared).toEqual(["hydrated"]);
    expect(page.held).toEqual(["t0"]);
    expect(page.mount.hasAttribute("inert")).toBe(false);
    expect(page.notice()).toContain("KST_SSR_REFUSED_AFTER_SHELL");
    // An unaccepted bootstrap's navigations stay document navigations.
    expect(page.navigationGuarded()).toBe(true);
    await vi.waitFor(() => expect(page.reloads).toEqual([1]));
    // Never confirmed installed, never reported by the browser (the gateway reports a refusal),
    // and the feed was only followed from the grant's cursor.
    expect(page.sent.map((row) => row.path)).toEqual([PROJECT_BROWSER_PATHS_V1.events]);
    expect(page.sent[0]!.lastEventId).toBe("pbe1.host1.3");
  });

  it("a streamed document without a terminal record is incomplete: held, reported once, reloads on promotion", async () => {
    const page = await streamedDocument("none");
    expect(page.client.phase).toBe("blocked");
    expect(page.held).toEqual(["t0"]);
    expect(page.notice()).toContain("KST_SSR_DOCUMENT_NOT_ACCEPTED");
    await vi.waitFor(() => expect(page.reloads).toEqual([1]));
    const diagnostics = page.sent.filter((row) => row.path === PROJECT_BROWSER_DIAGNOSTIC_PATH);
    expect(diagnostics).toEqual([
      { path: PROJECT_BROWSER_DIAGNOSTIC_PATH, attempt: page.grant.attemptId, lastEventId: null },
    ]);
    expect(page.sent.some((row) => row.path === PROJECT_BROWSER_PATHS_V1.clientState)).toBe(false);
    expect(page.navigationGuarded()).toBe(true);
  });

  it("a complete streamed document confirms under its attempt, then joins the feed with client navigation", async () => {
    const page = await streamedDocument("complete");
    try {
      expect(page.client.phase).toBe("active");
      expect(page.held).toEqual([]);
      expect(page.notice()).toBeNull();
      expect(page.navigationGuarded()).toBe(false);
      expect(page.sent[0]).toEqual({
        path: PROJECT_BROWSER_PATHS_V1.clientState,
        attempt: page.grant.attemptId,
        lastEventId: null,
      });
      await vi.waitFor(() =>
        expect(page.sent.some((row) => row.path === PROJECT_BROWSER_PATHS_V1.events)).toBe(true),
      );
      expect(
        page.sent.find((row) => row.path === PROJECT_BROWSER_PATHS_V1.events)?.lastEventId,
      ).toBe("pbe1.host1.3");
    } finally {
      await page.client.stop();
    }
  });

  it("an island document whose user changed before install reloads instead of staying fenced", async () => {
    const page = await streamedDocument("complete", true, true);
    try {
      // The fixture's reload does not replace the document, so its refusal reaches the install.
      expect(page.reloads).toEqual([1]);
      expect(page.client.phase).not.toBe("active");
      expect(page.sent.map((row) => row.path)).toContain(PROJECT_BROWSER_PATHS_V1.clientState);
    } finally {
      await page.client.stop();
    }
  });

  it("a complete server-owned document retains document navigation after bootstrap", async () => {
    const page = await streamedDocument("complete", true);
    try {
      expect(page.client.phase).toBe("active");
      expect(page.prepared).toEqual(["hydrated"]);
      expect(page.navigationGuarded()).toBe(true);
    } finally {
      await page.client.stop();
    }
  });

  it("labels the mounted release through rollback and a later successful install", async () => {
    const assets = new ProjectShellAssets({
      javascript: encoder.encode("export{}"),
      stylesheet: encoder.encode("main{}"),
      uiStylesheet: encoder.encode("[data-helm]{display:block}"),
      graphJavascript: encoder.encode("export class Graph {}"),
      highlighterJavascript: encoder.encode(
        "export async function highlightCode(){return '<pre>test</pre>'}",
      ),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: encoder.encode(
        "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
      ),
    });
    const issued = ownProjectBrowserBootstrapV1({
      ...bootstrap,
      publicEnvironment: {},
      selection: {
        kind: "csr-exact",
        attemptId: `pba1_${"a".repeat(32)}`,
        cursor: cursor(1),
        release: release(VERSION_1),
      },
    });
    const { JSDOM } = (await import("jsdom" as string)) as {
      JSDOM: new (html: string) => { window: { document: Document } };
    };
    const dom = new JSDOM(new TextDecoder().decode(assets.html(issued)));
    const view = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input as string | URL)).pathname;
        if (path === PROJECT_BROWSER_PATHS_V1.clientState) {
          const request = JSON.parse(init?.body as string) as ProjectBrowserClientStateRequestV1;
          return Response.json(
            {
              revision: 1,
              kind: request.kind === "installed" ? "installed-eligible" : "client-held",
              cursor: request.cursor,
              projectId: request.projectId,
              versionId: request.versionId,
            },
            { headers: responseHeaders(release(request.versionId)) },
          );
        }
        if (path === PROJECT_BROWSER_PATHS_V1.snapshot) {
          return Response.json(
            {
              revision: 1,
              kind: "snapshot",
              cursor: cursor(2),
              release: release(VERSION_2),
              publicEnvironment: {},
            },
            { headers: responseHeaders(release(VERSION_2)) },
          );
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
      location: {
        href: "http://localhost/",
        reload() {
          throw new Error("unexpected reload");
        },
      },
      addEventListener() {},
      history: { state: null, replaceState() {} },
    };
    const document = new Proxy(dom.window.document, {
      get(target, key) {
        if (key === "defaultView") return view;
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    }) as Document;
    const client = await startProjectBrowserDocument(
      document,
      () => ({
        async prepare(value) {
          return {
            commit: () => ({
              outcome:
                value.versionId === VERSION_2 ? ("patch-stopped" as const) : ("committed" as const),
            }),
            abort() {},
          };
        },
        discardPoisoned() {},
        async prepareFresh() {
          throw new Error("unexpected fresh install");
        },
      }),
      { loadStandaloneHelm: async () => ({ mountHelmPanel: () => () => undefined }) },
    );
    if ("kind" in client) throw new Error("expected live browser client");
    const mount = document.querySelector("[data-project-application]")!;
    expect(mount.getAttribute("data-project-version")).toBe(VERSION_1);
    await client.installSnapshot({
      revision: 1,
      kind: "snapshot",
      cursor: cursor(2),
      release: release(VERSION_2),
      publicEnvironment: {},
    });
    expect(mount.getAttribute("data-project-version")).toBe(VERSION_1);
    await client.installSnapshot({
      revision: 1,
      kind: "snapshot",
      cursor: cursor(3),
      release: release(VERSION_3),
      publicEnvironment: {},
    });
    expect(mount.getAttribute("data-project-version")).toBe(VERSION_3);
    await client.stop();
  });

  it("carries the reloading document's id across the reload in tab storage and claims it once", async () => {
    const assets = new ProjectShellAssets({
      javascript: encoder.encode("export{}"),
      stylesheet: encoder.encode("main{}"),
      uiStylesheet: encoder.encode("[data-helm]{display:block}"),
      graphJavascript: encoder.encode("export class Graph {}"),
      highlighterJavascript: encoder.encode(
        "export async function highlightCode(){return '<pre>test</pre>'}",
      ),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: encoder.encode(
        "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
      ),
    });
    const issued = ownProjectBrowserBootstrapV1({
      ...bootstrap,
      publicEnvironment: {},
      selection: {
        kind: "csr-exact",
        attemptId: `pba1_${"a".repeat(32)}`,
        cursor: cursor(1),
        release: release(VERSION_1),
      },
    });
    const { JSDOM } = (await import("jsdom" as string)) as {
      JSDOM: new (html: string) => { window: { document: Document } };
    };
    const dom = new JSDOM(new TextDecoder().decode(assets.html(issued)));
    const storage = new Map<string, string>();
    const predecessor = `pbc1_${"a".repeat(32)}`;
    storage.set(
      PROJECT_BROWSER_RELOADED_FROM_KEY,
      JSON.stringify({ clientId: predecessor, projectId: PROJECT_ID, versionId: VERSION_1 }),
    );
    const states: Array<{
      request: ProjectBrowserClientStateRequestV1;
      keepalive: boolean | undefined;
    }> = [];
    const view = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input as string | URL)).pathname;
        if (path === PROJECT_BROWSER_PATHS_V1.clientState) {
          const request = JSON.parse(init?.body as string) as ProjectBrowserClientStateRequestV1;
          states.push({ request, keepalive: init?.keepalive });
          return Response.json(
            {
              revision: 1,
              kind: request.kind === "installed" ? "installed-eligible" : "client-held",
              cursor: request.cursor,
              projectId: request.projectId,
              versionId: request.versionId,
            },
            { headers: responseHeaders(release(request.versionId)) },
          );
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
      location: {
        href: "http://localhost/",
        reload() {
          throw new Error("unexpected reload");
        },
      },
      sessionStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
      addEventListener() {},
      history: { state: null, replaceState() {} },
    };
    const document = new Proxy(dom.window.document, {
      get(target, key) {
        if (key === "defaultView") return view;
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    }) as Document;
    const client = await startProjectBrowserDocument(
      document,
      () => ({
        async prepare(value) {
          return {
            ...(value.versionId === VERSION_2
              ? { replacingDocument: { reason: "library-changed" } }
              : {}),
            commit: () => ({ outcome: "committed" as const }),
            abort() {},
          };
        },
        discardPoisoned() {},
        async prepareFresh() {
          throw new Error("unexpected fresh install");
        },
      }),
      { loadStandaloneHelm: async () => ({ mountHelmPanel: () => () => undefined }) },
    );
    if ("kind" in client) throw new Error("expected live browser client");
    expect(states[0]?.request).toMatchObject({
      kind: "installed",
      versionId: VERSION_1,
      reloadedFrom: predecessor,
    });
    expect(storage.has(PROJECT_BROWSER_RELOADED_FROM_KEY)).toBe(false);
    expect(
      await client.installSnapshot({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(2),
        release: release(VERSION_2),
        publicEnvironment: {},
      }),
    ).toBe("stale");
    await vi.waitFor(() => expect(states).toHaveLength(2));
    expect(states[1]).toEqual({
      keepalive: true,
      request: {
        revision: 1,
        kind: "reloading",
        cursor: cursor(2),
        projectId: PROJECT_ID,
        versionId: VERSION_2,
        reason: "library-changed",
      },
    });
    expect(JSON.parse(storage.get(PROJECT_BROWSER_RELOADED_FROM_KEY)!)).toEqual({
      clientId: bootstrap.browserClientId,
      projectId: PROJECT_ID,
      versionId: VERSION_2,
    });
    await client.stop();
  });

  it("shows a boot hold's code, fault and repair in the page, then installs once the feed opens", async () => {
    const assets = new ProjectShellAssets({
      javascript: encoder.encode("export{}"),
      stylesheet: encoder.encode("main{}"),
      uiStylesheet: encoder.encode("[data-helm]{display:block}"),
      graphJavascript: encoder.encode("export class Graph {}"),
      highlighterJavascript: encoder.encode(
        "export async function highlightCode(){return '<pre>test</pre>'}",
      ),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: encoder.encode(
        "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
      ),
    });
    const { JSDOM } = (await import("jsdom" as string)) as {
      JSDOM: new (html: string) => { window: { document: Document } };
    };
    const dom = new JSDOM(new TextDecoder().decode(assets.html(bootstrap)));
    // Marked as a karstbox editor (as `bootstrap.karstbox` marks it), the document marks its
    // first delivery outcome for the page bridge.
    dom.window.document.documentElement.setAttribute("data-karstbox", "https://page.example.test");
    const delivery = () =>
      dom.window.document.documentElement.getAttribute("data-project-delivery");
    const held = (fault: "user" | "system") =>
      Response.json(
        {
          revision: 2,
          kind: "boot-held",
          stage: "lifecycle-pending",
          diagnostic: {
            code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
            fault,
            message: "candidate predecessor is missing",
            repair: { id: "report-system-fault", params: { component: "local-process" } },
          },
        },
        { status: 503 },
      );
    const event = {
      revision: 1,
      kind: "release",
      cursor: cursor(1),
      release: release(),
      publicEnvironment: {},
    };
    const answers: Array<() => Response> = [
      () => held("system"),
      () => held("user"),
      () => {
        throw new TypeError("fetch failed");
      },
      () =>
        new Response(`id: pbe1.host1.1\nevent: release\ndata: ${JSON.stringify(event)}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        }),
    ];
    const opened: Array<(respond: () => Response) => void> = [];
    const paths: string[] = [];
    const view = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input as string | URL)).pathname;
        paths.push(path);
        if (path === PROJECT_BROWSER_PATHS_V1.clientState) {
          const request = JSON.parse(init?.body as string) as ProjectBrowserClientStateRequestV1;
          return Response.json(
            {
              revision: 1,
              kind: "installed-eligible",
              cursor: request.cursor,
              projectId: request.projectId,
              versionId: request.versionId,
            },
            { headers: responseHeaders(release(request.versionId)) },
          );
        }
        if (path !== PROJECT_BROWSER_PATHS_V1.events) throw new Error(`unexpected ${path}`);
        return await new Promise<Response>((resolve, reject) => {
          opened.push((respond) => {
            try {
              resolve(respond());
            } catch (error) {
              reject(error as Error);
            }
          });
        });
      },
      location: {
        href: "http://localhost/",
        reload() {
          throw new Error("unexpected reload");
        },
      },
      addEventListener() {},
      history: { state: null, replaceState() {} },
    };
    const document = new Proxy(dom.window.document, {
      get(target, key) {
        if (key === "defaultView") return view;
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    }) as Document;
    showHistoryTab(dom.window.document);
    const phases: string[] = [];
    const panel = async () => ({
      mountHelmPanel: () => () => undefined,
      mountHistoryPanel: () => ({
        dispose() {},
        prepareReload: () => true,
        setInstalled(observation: { phase: string }) {
          phases.push(observation.phase);
        },
      }),
      mountSettingsPanel: () => ({ dispose() {}, prepareReload: () => true }),
    });
    const client = await startProjectBrowserDocument(document, () => installerHarness().installer, {
      streamFetch: view.fetch,
      loadStandaloneHelm: panel,
      loadHistoryPanel: panel,
    });
    if ("kind" in client) throw new Error("expected live browser client");
    const notice = () => document.querySelector("output[data-project-diagnostic]");
    const respond = async (): Promise<void> => {
      await vi.waitFor(() => expect(opened.length).toBe(1), { timeout: 3_000 });
      opened.shift()!(answers.shift()!);
    };
    await respond();
    await vi.waitFor(() => expect(notice()?.getAttribute("data-project-boot-hold")).toBe("system"));
    expect(notice()?.textContent).toBe(
      "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN (system fault, held at lifecycle-pending): candidate predecessor is missing" +
        ' Repair: report-system-fault {"component":"local-process"}',
    );
    expect(notice()?.getAttribute("role")).toBe("alert");
    await vi.waitFor(() => expect(phases.at(-1)).toBe("failed"));
    expect(client.phase).toBe("waiting");
    // A system-fault hold is no outcome the frame shows: the karstbox page fails the start.
    expect(delivery()).toBeNull();
    await respond();
    await vi.waitFor(() => expect(notice()?.getAttribute("data-project-boot-hold")).toBe("user"));
    await vi.waitFor(() => expect(phases.at(-1)).toBe("held"));
    expect(delivery()).toBe("held");
    // Only the first outcome is marked; cleared here, the install marks its own.
    dom.window.document.documentElement.removeAttribute("data-project-delivery");
    // Nothing answers now: the hold keeps its text, and the page says the service is not answering,
    // since the gateway that held may not return.
    // A hold never resynchronizes (a feed error, next, takes its one snapshot).
    expect(paths).not.toContain(PROJECT_BROWSER_PATHS_V1.snapshot);
    const holdText = notice()?.textContent;
    await respond();
    await vi.waitFor(() => expect(notice()?.hasAttribute("data-project-unreachable")).toBe(true));
    expect(notice()?.getAttribute("data-project-boot-hold")).toBe("user");
    expect(notice()?.textContent).toBe(
      `${holdText} The project service is not answering. This page keeps showing its last release and reconnects on its own.`,
    );
    await respond();
    await vi.waitFor(() => expect(client.phase).toBe("active"));
    expect(notice()).toBeNull();
    expect(phases.at(-1)).toBe("active");
    expect(delivery()).toBe("installed");

    // The stream ended and nothing answers the reconnect: the page says so, over the notice it
    // showed, and gives that notice back once the service answers.
    const earlier = document.createElement("output");
    earlier.setAttribute("data-project-diagnostic", "");
    earlier.setAttribute("role", "status");
    earlier.textContent = "KST_CLIENT_REVISION_DELIVERY_REFUSED: an earlier notice";
    document.body.append(earlier);
    answers.push(
      () => {
        throw new TypeError("fetch failed");
      },
      // The gateway's own wait answer: it names the shell this document was served with.
      () =>
        new Response("project-activating", {
          status: 503,
          headers: {
            [PROJECT_SHELL_IDENTITY_HEADER]:
              document.querySelector('meta[name="host-project-shell"]')?.getAttribute("content") ??
              `b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          },
        }),
    );
    await respond();
    await vi.waitFor(() => expect(notice()?.hasAttribute("data-project-unreachable")).toBe(true));
    expect(notice()?.textContent).toBe(
      "The project service is not answering. This page keeps showing its last release and reconnects on its own.",
    );
    expect(notice()?.getAttribute("role")).toBe("alert");
    expect(client.phase).toBe("active");
    await respond();
    await vi.waitFor(() => expect(notice()?.hasAttribute("data-project-unreachable")).toBe(false));
    expect(notice()?.textContent).toBe("KST_CLIENT_REVISION_DELIVERY_REFUSED: an earlier notice");
    expect(notice()?.getAttribute("role")).toBe("status");
    await client.stop();
  });
});

describe("project shell assets", () => {
  const shellInput = (
    overrides: Partial<ConstructorParameters<typeof ProjectShellAssets>[0]> = {},
  ) => ({
    javascript: encoder.encode("export{}"),
    stylesheet: encoder.encode("main{display:block}"),
    uiStylesheet: encoder.encode("[data-helm]{display:block}"),
    graphJavascript: encoder.encode("export class Graph {}"),
    highlighterJavascript: encoder.encode(
      "export async function highlightCode(){return '<pre>test</pre>'}",
    ),
    sansFontLatin: new Uint8Array([1]),
    sansFontLatinExt: new Uint8Array([2]),
    programRuntimeJavascript: encoder.encode(
      "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
    ),
    ...overrides,
  });

  it("serves content-addressed defensive bytes and emits only the project namespace", () => {
    const assets = new ProjectShellAssets(shellInput());
    const first = assets.read(assets.manifest.javascript.path)!;
    first.bytes[0] = 0;
    expect(assets.read(assets.manifest.javascript.path)!.bytes[0]).not.toBe(0);
    const rendered = new TextDecoder().decode(assets.html(bootstrap));
    const contract = JSON.stringify({
      manifest: assets.manifest,
      paths: PROJECT_BROWSER_PATHS_V1,
      rendered,
    });
    expect(contract).toContain("/__karst/project/");
    expect(contract.toLowerCase()).not.toContain("/__karst/author/");
    expect(contract).not.toMatch(/Author[A-Z]|authoring/);
  });

  it("qualifies shell paths by media kind even when JavaScript and CSS bytes are identical", () => {
    const identical = encoder.encode("same bytes");
    const assets = new ProjectShellAssets(
      shellInput({ javascript: identical, stylesheet: identical }),
    );
    expect(assets.manifest.javascript.contentId).toBe(assets.manifest.stylesheet.contentId);
    expect(assets.manifest.javascript.path).not.toBe(assets.manifest.stylesheet.path);
    expect(assets.manifest.javascript.path).toContain("/javascript/");
    expect(assets.manifest.stylesheet.path).toContain("/stylesheet/");
    // Two members of one media kind with equal bytes would share a path: refused, not merged.
    expect(
      () =>
        new ProjectShellAssets(
          shellInput({
            graphJavascript: encoder.encode("export class Graph {}"),
            highlighterJavascript: encoder.encode("export{}"),
          }),
        ),
    ).toThrow(/distinct paths/);
  });

  it("owns the revision-5 manifest exactly and refuses revision 2", () => {
    const { manifest } = new ProjectShellAssets(shellInput());
    expect(ownProjectShellAssetManifestV5(JSON.parse(JSON.stringify(manifest)))).toEqual(manifest);
    // Revision 2 carried the frozen standalone panel module; it is not retained.
    expect(() =>
      ownProjectShellAssetManifestV5({
        ...manifest,
        revision: 2,
        panelJavascript: manifest.javascript,
      }),
    ).toThrow(/extra key/);
    expect(() => ownProjectShellAssetManifestV5({ ...manifest, revision: 2 })).toThrow(
      /revision is invalid/,
    );
    // Media kinds are positional: a stylesheet cannot stand in for a module.
    expect(() =>
      ownProjectShellAssetManifestV5({
        ...manifest,
        highlighterJavascript: manifest.uiStylesheet,
      }),
    ).toThrow(/highlighterJavascript identity is invalid/);
    expect(() =>
      ownProjectShellAssetManifestV5({ ...manifest, uiStylesheet: manifest.stylesheet }),
    ).toThrow(/distinct paths/);
    expect(() =>
      ownProjectShellAssetManifestV5({ ...manifest, highlighterJavascript: manifest.javascript }),
    ).toThrow(/distinct paths/);
    expect(() =>
      ownProjectShellAssetManifestV5({
        ...manifest,
        graphJavascript: manifest.highlighterJavascript,
      }),
    ).toThrow(/distinct paths/);
    // A font is served from its own `font` path, never in a stylesheet member's place.
    expect(manifest.sansFontLatin.path).toBe(
      `/__karst/project/shell/font/${manifest.sansFontLatin.contentId}`,
    );
    expect(() =>
      ownProjectShellAssetManifestV5({ ...manifest, stylesheet: manifest.sansFontLatin }),
    ).toThrow(/stylesheet identity is invalid/);
    expect(() =>
      ownProjectShellAssetManifestV5({ ...manifest, sansFontLatinExt: manifest.sansFontLatin }),
    ).toThrow(/distinct paths/);
  });

  it("links the UI stylesheet first and places shell hosts before the project mount", () => {
    const assets = new ProjectShellAssets(shellInput());
    const rendered = new TextDecoder().decode(assets.html(bootstrap));
    const panelLink = rendered.indexOf(
      `<link rel="stylesheet" href="${assets.manifest.uiStylesheet.path}">`,
    );
    const shellLink = rendered.indexOf(
      `<link rel="stylesheet" href="${assets.manifest.stylesheet.path}">`,
    );
    expect(panelLink).toBeGreaterThan(0);
    expect(shellLink).toBeGreaterThan(panelLink);
    // The latin DM Sans face, which every page's text needs, starts with the stylesheet.
    expect(
      rendered.indexOf(
        `<link rel="preload" href="${assets.manifest.sansFontLatin.path}" as="font" type="font/woff2" crossorigin>`,
      ),
    ).toBeGreaterThan(shellLink);
    expect(rendered.indexOf("</head>")).toBeGreaterThan(shellLink);
    // Before the mount: authored server-rendered markup inside `<main>` cannot swallow it.
    // Without a panel library no host names a module; the shell reports Helm unavailable.
    expect(rendered).toContain(
      '<body><aside data-helm-shell data-state="open" data-tab="chat" aria-label="Studio">' +
        "<div data-helm-chrome></div>" +
        `<div data-helm data-helm-highlighter-module="${assets.manifest.highlighterJavascript.path}"></div>` +
        `<div data-projection data-projection-graph-module="${assets.manifest.graphJavascript.path}" hidden></div>` +
        "<div data-history hidden></div><div data-providers hidden></div><div data-settings hidden></div><div data-logs hidden></div>" +
        "<div data-resources hidden></div>" +
        "<div data-programs hidden></div><div data-helm-side hidden></div>" +
        "</aside><div data-helm-dock></div><div data-project-application inert></div>",
    );
    for (const member of [
      "javascript",
      "stylesheet",
      "uiStylesheet",
      "highlighterJavascript",
      "graphJavascript",
    ] as const) {
      expect(assets.read(assets.manifest[member].path)?.mediaType).toBe(
        assets.manifest[member].mediaType,
      );
    }
  });

  it("titles every document Karst until the application sets a title", () => {
    const html = new TextDecoder().decode(new ProjectShellAssets(shellInput()).html(bootstrap));
    expect(html.match(/<title>[^<]*<\/title>/gu)).toEqual(["<title>Karst</title>"]);
  });

  it("marks Helm's aside only for a document whose service sees no credential source", () => {
    const assets = new ProjectShellAssets(shellInput());
    const marked = new TextDecoder().decode(
      assets.document({ bootstrap, inert: true, loginRequired: true }),
    );
    expect(marked).toContain('aria-label="Studio" data-helm-login-required');
    expect(new TextDecoder().decode(assets.html(bootstrap))).not.toContain(
      "data-helm-login-required",
    );
  });

  it("marks the dock's host only for a document over an untouched empty starter", () => {
    const assets = new ProjectShellAssets(shellInput());
    const marked = new TextDecoder().decode(
      assets.document({ bootstrap, inert: true, emptyPage: true }),
    );
    expect(marked).toContain("</aside><div data-helm-dock data-helm-dock-empty-page></div>");
    expect(new TextDecoder().decode(assets.html(bootstrap))).not.toContain(
      "data-helm-dock-empty-page",
    );
  });

  it("names the partition's Helm root on every host, preloads its closure and serves its bytes", () => {
    const url = (digit: string) => `/m/b3-${digit.repeat(32)}.js`;
    const modules = new Map([
      [url("1"), encoder.encode("export function mountHelmChrome(){}")],
      [url("2"), encoder.encode("export {}")],
      [url("3"), encoder.encode("export {}")],
    ]);
    const panel = {
      entry: url("1"),
      base: url("2"),
      preloads: [url("2"), url("1"), url("3")],
      modules,
    };
    const assets = new ProjectShellAssets(shellInput(), panel);
    const rendered = new TextDecoder().decode(assets.html(bootstrap));
    const head = rendered.slice(0, rendered.indexOf("</head>"));
    for (const preload of panel.preloads)
      expect(head).toContain(`<link rel="modulepreload" href="${preload}">`);
    expect(rendered).toContain(
      `<aside data-helm-shell data-state="open" data-tab="chat" aria-label="Studio" data-helm-base-module="${url("2")}">` +
        `<div data-helm-chrome data-helm-chrome-module="${url("1")}"></div>` +
        `<div data-helm data-helm-module="${url("1")}"` +
        ` data-helm-highlighter-module="${assets.manifest.highlighterJavascript.path}"></div>` +
        `<div data-projection data-projection-module="${url("1")}"` +
        ` data-projection-graph-module="${assets.manifest.graphJavascript.path}" hidden></div>` +
        `<div data-history data-history-module="${url("1")}" hidden></div>` +
        `<div data-providers data-providers-module="${url("1")}" hidden></div>` +
        `<div data-settings data-settings-module="${url("1")}" hidden></div>` +
        `<div data-logs data-logs-module="${url("1")}" hidden></div>` +
        `<div data-resources data-resources-module="${url("1")}" hidden></div>` +
        "<div data-programs hidden></div><div data-helm-side hidden></div></aside>" +
        "<div data-helm-dock></div>",
    );
    expect(assets.readPanelModule(url("3"))).toEqual(modules.get(url("3")));
    expect(assets.readPanelModule(url("4"))).toBeUndefined();
    expect(
      () => new ProjectShellAssets(shellInput(), { ...panel, entry: '/m/b3-1.js"><script>' }),
    ).toThrow(/content-addressed client module URLs/);
  });

  it("keeps the linked UI stylesheet before every adopted project stylesheet across swaps", async () => {
    const hostBundle = await build({
      entryPoints: [fileURLToPath(new URL("../src/project-document-host.ts", import.meta.url))],
      bundle: true,
      platform: "browser",
      format: "esm",
      write: false,
    });
    const shell = new ProjectShellAssets({
      javascript: encoder.encode("export {};"),
      stylesheet: encoder.encode("[data-project-application][inert] { cursor: progress; }"),
      uiStylesheet: readFileSync(UI_STYLESHEET),
      graphJavascript: encoder.encode("export class Graph {}"),
      highlighterJavascript: encoder.encode(
        "export async function highlightCode(){return '<pre>test</pre>'}",
      ),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: encoder.encode(
        "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
      ),
    });
    const server = createServer((request, response) => {
      const asset = shell.read(request.url ?? "");
      if (asset !== null) {
        response.writeHead(200, { "content-type": asset.mediaType });
        response.end(asset.bytes);
      } else if (request.url === "/host.js") {
        response.writeHead(200, { "content-type": "text/javascript" });
        response.end(hostBundle.outputFiles![0]!.contents);
      } else {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(shell.html(bootstrap));
      }
    });
    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (address === null || typeof address === "string")
        throw new Error("missing browser test address");
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${address.port}/`);
      const observed = await page.evaluate(`(async () => {
        const host = await import("/host.js");
        const panel = document.createElement("aside");
        panel.className = "bg-sidebar";
        document.querySelector("[data-helm]").append(panel);
        const sidebar = () => getComputedStyle(panel).backgroundColor;
        const sheet = (value) => {
          const created = new CSSStyleSheet();
          created.replaceSync(":root { --sidebar: " + value + "; }");
          return created;
        };
        const container = document.querySelector("[data-project-application]");
        const beforeProject = sidebar();
        const first = sheet("rgb(1, 2, 3)");
        const installed = host.projectDocumentHost({ document, container, style: { styleId: "b3:first", sheet: first } });
        if (!installed.ok) throw new Error(installed.diagnostic.message);
        const afterInstall = sidebar();
        const second = sheet("rgb(4, 5, 6)");
        const swap = host.beginProjectDocumentStyleActivation(installed.host, { styleId: "b3:second", sheet: second });
        if (!swap.ok) throw new Error(swap.diagnostic.message);
        swap.activation.commit();
        return {
          links: [...document.styleSheets].map((entry) => new URL(entry.href).pathname),
          adoptedIsSecond: document.adoptedStyleSheets.length === 1 && document.adoptedStyleSheets[0] === second,
          beforeProject,
          afterInstall,
          afterSwap: sidebar(),
        };
      })()`);
      expect(observed).toEqual({
        links: [shell.manifest.uiStylesheet.path, shell.manifest.stylesheet.path],
        adoptedIsSecond: true,
        beforeProject: "oklch(0.965 0.003 264)",
        afterInstall: "rgb(1, 2, 3)",
        afterSwap: "rgb(4, 5, 6)",
      });
    } finally {
      await browser.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  }, 60_000);

  it("builds and censes the executable project browser coordinator entry", async () => {
    const built = await buildProjectBrowserBundle();
    expect(() => ownProjectShellAssetManifestV5(built.manifest)).not.toThrow();
    const manifest = built.manifest as {
      highlighterJavascript: { file: string; contentId: string; path: string };
    };
    const highlighterBytes = readFileSync(
      new URL(`../dist/project/assets/${manifest.highlighterJavascript.file}`, import.meta.url),
    );
    expect(digest(highlighterBytes)).toBe(manifest.highlighterJavascript.contentId);
    expect(manifest.highlighterJavascript.path).toContain(manifest.highlighterJavascript.contentId);
    expect(Buffer.from(built.highlighter.outputFiles?.[0]?.contents ?? [])).toEqual(
      highlighterBytes,
    );
    const highlighter = (await import(
      `data:text/javascript;base64,${highlighterBytes.toString("base64")}`
    )) as {
      highlightCode(source: string, language: string): Promise<string>;
    };
    expect(await highlighter.highlightCode("const value = 1;", "typescript")).toContain(
      'class="shiki',
    );
    expect(
      Object.keys(built.highlighter.metafile?.inputs ?? {}).some((path) => path.includes("shiki")),
    ).toBe(true);
    // G6 is one self-contained module exporting only Graph, served like the highlighter.
    const graphManifest = (
      built.manifest as { graphJavascript: { file: string; contentId: string; path: string } }
    ).graphJavascript;
    const graphBytes = readFileSync(
      new URL(`../dist/project/assets/${graphManifest.file}`, import.meta.url),
    );
    expect(digest(graphBytes)).toBe(graphManifest.contentId);
    expect(graphManifest.path).toBe(`/__karst/project/shell/javascript/${graphManifest.contentId}`);
    // The served module is the build's output written in ASCII: G6 carries
    // line-break tables as non-ASCII regexes, which would make the browser hold it at two bytes
    // per character.
    expect(graphBytes.toString("utf8")).toBe(
      asciiJavaScript(built.graph.outputFiles?.[0]?.text ?? ""),
    );
    expect(graphBytes.every((byte) => byte < 0x80)).toBe(true);
    const graphOutputs = Object.values(built.graph.metafile?.outputs ?? {});
    expect(graphOutputs.flatMap((output) => output.imports)).toEqual([]);
    expect(graphOutputs.flatMap((output) => output.exports)).toEqual(["Graph"]);
    expect(
      Object.keys(built.graph.metafile?.inputs ?? {}).some((path) => path.includes("@antv/g6/")),
    ).toBe(true);
    const text = new TextDecoder().decode(built.result.outputFiles?.[0]?.contents);
    expect(() => assertProjectBrowserCensus(built.result, text)).not.toThrow();
    const graph = Object.keys(built.result.metafile?.inputs ?? {}).map((path) =>
      path.replace(/\\/g, "/"),
    );
    for (const required of PROJECT_BROWSER_REQUIRED_INPUTS) {
      expect(graph.some((path) => path.endsWith(required))).toBe(true);
    }
    const inputs = Object.fromEntries(
      Object.entries(built.result.metafile!.inputs).filter(
        ([path]) => !path.replace(/\\/g, "/").endsWith("/project-browser-client.ts"),
      ),
    );
    const planted = { ...built.result, metafile: { ...built.result.metafile!, inputs } };
    expect(() => assertProjectBrowserCensus(planted, text, "planted omission")).toThrow(
      /missing required input/,
    );
  });

  // The shell stylesheet names DM Sans at the font assets' content-addressed paths, so every
  // project page (and Helm on it) has the catalog theme's `--font-sans` face at a URL that no
  // accepted revision changes.
  it("builds the DM Sans faces as font assets the shell stylesheet names", async () => {
    const built = await buildProjectBrowserBundle();
    const manifest = ownProjectShellAssetManifestV5(built.manifest);
    const read = (file: string) =>
      readFileSync(new URL(`../dist/project/assets/${file}`, import.meta.url));
    const css = read(manifest.stylesheet.file).toString("utf8");
    for (const font of [manifest.sansFontLatin, manifest.sansFontLatinExt]) {
      const bytes = read(font.file);
      expect(digest(bytes)).toBe(font.contentId);
      expect(bytes.subarray(0, 4).toString("latin1")).toBe("wOF2");
      expect(css).toContain(`src: url("${font.path}") format("woff2");`);
    }
    expect(css.match(/@font-face/g)).toHaveLength(2);
    expect(css).toContain('font-family: "DM Sans Variable"');

    // The export copy (`SANS_FONT_EXPORT`): the same faces by package name, named by relative URL.
    const exported = new URL("../dist/project/assets/sans-font/", import.meta.url);
    expect(readdirSync(exported).sort()).toEqual([
      "OFL.txt",
      "dm-sans-latin-ext-wght-normal.woff2",
      "dm-sans-latin-wght-normal.woff2",
      "dm-sans.css",
    ]);
    const exportCss = readFileSync(new URL("dm-sans.css", exported), "utf8");
    const urls = [...exportCss.matchAll(/src: url\("\.\/([^"]+)"\) format\("woff2"\);/gu)].map(
      ([, file]) => file!,
    );
    expect(urls).toEqual([
      "dm-sans-latin-ext-wght-normal.woff2",
      "dm-sans-latin-wght-normal.woff2",
    ]);
    expect(urls.map((file) => digest(readFileSync(new URL(file, exported))))).toEqual([
      manifest.sansFontLatinExt.contentId,
      manifest.sansFontLatin.contentId,
    ]);
    // Each face keeps the shell's unicode-range.
    expect(exportCss.match(/unicode-range: [^;]+;/gu)).toEqual(
      css.match(/unicode-range: [^;]+;/gu),
    );
    expect(readFileSync(new URL("OFL.txt", exported), "utf8")).toContain(
      "SIL Open Font License, Version 1.1",
    );
  });

  // The program runtime is its own frozen shell asset, loaded on the
  // first program mount. The native client library carries the shared engine for application interpretation.
  it("builds the program runtime as a separate Solid-free manifest asset outside the served library", async () => {
    const built = await buildProjectBrowserBundle();
    const manifest = ownProjectShellAssetManifestV5(built.manifest);
    const bytes = readFileSync(
      new URL(`../dist/project/assets/${manifest.programRuntimeJavascript.file}`, import.meta.url),
    );
    expect(digest(bytes)).toBe(manifest.programRuntimeJavascript.contentId);
    expect(Buffer.from(built.programRuntime.outputFiles?.[0]?.contents ?? [])).toEqual(bytes);
    const text = new TextDecoder().decode(bytes);
    expect(() => assertProgramRuntimeCensus(built.programRuntime, text)).not.toThrow();
    const programGraph = Object.keys(built.programRuntime.metafile!.inputs).map((path) =>
      path.replace(/\\/g, "/"),
    );
    expect(
      programGraph.filter((path) =>
        /solid-js|@solidjs|solid-kernel|client-compiler|client-runtime\/src\/(?:image|image-shared)/.test(
          path,
        ),
      ),
    ).toEqual([]);
    // A planted Solid input fails the census.
    const planted = {
      ...built.programRuntime,
      metafile: {
        ...built.programRuntime.metafile!,
        inputs: {
          ...built.programRuntime.metafile!.inputs,
          "../../node_modules/.pnpm/solid-js@2/node_modules/solid-js/dist/solid.js": {
            bytes: 1,
            imports: [],
          },
        },
      },
    };
    expect(() => assertProgramRuntimeCensus(planted, text)).toThrow(/admitted/);
    // The compiler never reaches the program runtime: the linker's helpers live in nf-core.
    for (const input of [
      "packages/client-compiler/src/compile/client-input.ts",
      "packages/client-runtime/src/image/program-host.ts",
      "packages/client-runtime/src/image-shared/module-execution.ts",
    ]) {
      const planted = {
        ...built.programRuntime,
        metafile: {
          ...built.programRuntime.metafile!,
          inputs: {
            ...built.programRuntime.metafile!.inputs,
            [input]: { bytes: 1, imports: [] },
          },
        },
      };
      expect(() => assertProgramRuntimeCensus(planted, text)).toThrow(/admitted/);
    }
    expect(programGraph.filter((path) => /(?:^|\/)packages\/nf-transform\//.test(path))).toEqual(
      [],
    );
    const plantedCompiler = {
      ...built.programRuntime,
      metafile: {
        ...built.programRuntime.metafile!,
        inputs: {
          ...built.programRuntime.metafile!.inputs,
          "packages/nf-transform/src/normalize.ts": { bytes: 1, imports: [] },
        },
      },
    };
    expect(() => assertProgramRuntimeCensus(plantedCompiler, text)).toThrow(/admitted/);
    // The shell entry never contains the program mount or the interpreter.
    const shellGraph = Object.keys(built.result.metafile!.inputs).map((path) =>
      path.replace(/\\/g, "/"),
    );
    expect(
      shellGraph.filter((path) => /program-client-mount|\/packages\/nf-interpreter\//.test(path)),
    ).toEqual([]);
    // The served native library carries the shared admitted interpreter for application modules,
    // with no program mount, legacy evaluator, or bundled Solid implementation.
    const served = await build({
      absWorkingDir: fileURLToPath(new URL("../../..", import.meta.url)),
      entryPoints: [
        fileURLToPath(new URL("../../client-runtime/src/image/index.ts", import.meta.url)),
      ],
      bundle: true,
      write: false,
      metafile: true,
      platform: "browser",
      format: "esm",
      logLevel: "silent",
      plugins: [
        {
          name: "solid-external",
          setup(api) {
            api.onResolve({ filter: /^(?:solid-js|@solidjs\/)/ }, (args) => ({
              path: args.path,
              external: true,
            }));
          },
        },
      ],
    });
    const servedInputs = Object.keys(served.metafile.inputs);
    expect(
      servedInputs.some((path) => path.endsWith("client-runtime/src/image/program-host.ts")),
    ).toBe(true);
    expect(
      servedInputs.filter((path) => /program-client-(?:mount|binding)\.ts$/.test(path)),
    ).toEqual([]);
    expect(
      servedInputs.some((path) => path.endsWith("client-runtime/src/shared-client-adapter.ts")),
    ).toBe(true);
    expect(
      servedInputs.filter((path) =>
        /solid-kernel\/|node_modules\/(?:solid-js|@solidjs)\//.test(path),
      ),
    ).toEqual([]);
    const servedOutput = Object.values(served.metafile.outputs)[0]!.inputs;
    expect(
      Object.entries(servedOutput).filter(
        ([path, input]) =>
          /client-runtime\/src\/(?:index|evaluator|project-runtime)\.ts$/.test(path) &&
          input.bytesInOutput > 0,
      ),
    ).toEqual([]);
    expect(
      Object.entries(servedOutput).filter(
        ([path, input]) => path.includes("packages/nf-interpreter/") && input.bytesInOutput > 0,
      ),
    ).not.toEqual([]);
  }, 120_000);
});

describe("page public environment", () => {
  const DOCS = Object.freeze({ PUBLIC_DOCS_URL: "https://docs.example" });
  const EDITED = Object.freeze({ PUBLIC_DOCS_URL: "https://edited.example" });
  const snapshotWith = (
    seq: number,
    versionId: typeof VERSION_1,
    publicEnvironment?: Readonly<Record<string, string>>,
  ) =>
    ownProjectBrowserSnapshotV1({
      revision: 1,
      kind: "snapshot",
      cursor: cursor(seq),
      release: release(versionId),
      ...(publicEnvironment === undefined ? {} : { publicEnvironment }),
    });
  /**
   * An installer recording the global each preparation's imports would read, and the global each
   * in-place update of the running code reads; `follows.value` is that update's answer.
   */
  const page = (view: Record<symbol, unknown>) => {
    const base = installerHarness();
    const seen: unknown[] = [];
    const prepared: string[] = [];
    const refreshed: unknown[] = [];
    const follows = { value: true };
    const installer: TransactionalProjectReleaseInstaller = {
      ...base.installer,
      async prepare(value, at) {
        prepared.push(value.versionId);
        seen.push(view[PUBLIC_ENVIRONMENT_GLOBAL]);
        return base.installer.prepare(value, at);
      },
      refreshEnvironment() {
        refreshed.push(view[PUBLIC_ENVIRONMENT_GLOBAL]);
        return follows.value;
      },
    };
    return { installer, seen, prepared, refreshed, follows, commits: base.commits };
  };

  it("a document served while the project was starting installs the first release's values before its first import", async () => {
    const view: Record<symbol, unknown> = {};
    const publicEnvironment = installPublicEnvironment(view, bootstrap);
    expect(Object.hasOwn(view, PUBLIC_ENVIRONMENT_GLOBAL)).toBe(false);
    const first = {
      revision: 1,
      kind: "release",
      eventId: "pbe1.host1.1",
      cursor: cursor(1),
      release: release(),
      publicEnvironment: DOCS,
    };
    const harness = page(view);
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        open: async () =>
          new Response(`id: ${first.eventId}\nevent: release\ndata: ${JSON.stringify(first)}\n\n`, {
            headers: { "content-type": "text/event-stream" },
          }),
      }),
      installer: harness.installer,
      fence: fenceHarness().fence,
      bounds,
      reconnectDelay: () => null,
      reloadDocument: () => {
        throw new Error("no reload expected");
      },
      publicEnvironment,
    });
    await client.start();
    expect(harness.commits).toEqual([VERSION_1]);
    expect(harness.seen).toEqual([DOCS]);
    expect(Object.isFrozen(view[PUBLIC_ENVIRONMENT_GLOBAL])).toBe(true);
  });

  it("installs a release with the running values in place and reloads for another release whose values differ", async () => {
    const view: Record<symbol, unknown> = {};
    const harness = page(view);
    const states: ProjectBrowserClientStateRequestV1[] = [];
    let reloads = 0;
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        state: (request) => {
          states.push(request);
          return {
            revision: 1,
            kind: "installed-eligible",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer: harness.installer,
      fence: fenceHarness().fence,
      bounds,
      reloadDocument() {
        reloads += 1;
      },
      publicEnvironment: installPublicEnvironment(view, bootstrap),
    });
    expect(await client.installSnapshot(snapshotWith(1, VERSION_1, DOCS))).toBe("installed");
    const installed = view[PUBLIC_ENVIRONMENT_GLOBAL];
    expect(await client.installSnapshot(snapshotWith(2, VERSION_2, { ...DOCS }))).toBe("installed");
    expect(reloads).toBe(0);
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(installed);
    // A host launched with an edited `.env` serves the next release: the page reloads before
    // importing it, to run that release with its values, and updates nothing in place.
    expect(await client.installSnapshot(snapshotWith(3, VERSION_3, EDITED))).toBe("stale");
    expect(reloads).toBe(1);
    expect(harness.prepared).toEqual([VERSION_1, VERSION_2]);
    expect(harness.refreshed).toEqual([]);
    expect(client.activeRelease?.versionId).toBe(VERSION_2);
    expect(states.at(-1)).toMatchObject({
      kind: "reloading",
      versionId: VERSION_3,
      reason: "public-environment-changed",
    });
  });

  it("a delivery of the running release with other values installs them and updates the page in place, without a reload", async () => {
    const view: Record<symbol, unknown> = {};
    const harness = page(view);
    const states: ProjectBrowserClientStateRequestV1[] = [];
    const previews: string[] = [];
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        state: (request) => {
          states.push(request);
          return {
            revision: 1,
            kind: "installed-eligible",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer: harness.installer,
      fence: fenceHarness().fence,
      bounds,
      reloadDocument: () => {
        throw new Error("no reload expected");
      },
      // Each preview notice, with the updates run and the states reported before it.
      onPreviewChange: (reason) =>
        previews.push(`${reason}:${harness.refreshed.length}:${states.length}`),
      publicEnvironment: installPublicEnvironment(view, bootstrap),
    });
    expect(await client.installSnapshot(snapshotWith(1, VERSION_1, DOCS))).toBe("installed");
    // An edited `.env` under the release the page runs: the same release at the next cursor.
    expect(await client.installSnapshot(snapshotWith(2, VERSION_1, EDITED))).toBe("installed");
    // The update ran once, with the new values already installed, frozen.
    expect(harness.refreshed).toEqual([EDITED]);
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toEqual(EDITED);
    expect(Object.isFrozen(view[PUBLIC_ENVIRONMENT_GLOBAL])).toBe(true);
    // The page's preview reverts before the running code updates; it asks for the gateway's
    // only after the gateway has its cursor (the second `installed` report).
    expect(previews).toEqual(["reverted:0:1", "invalidated:1:2"]);
    // Nothing was prepared again, and the page confirms the new cursor.
    expect(harness.prepared).toEqual([VERSION_1]);
    expect(client.phase).toBe("active");
    expect(client.activeRelease?.versionId).toBe(VERSION_1);
    expect(states.at(-1)).toMatchObject({
      kind: "installed",
      versionId: VERSION_1,
      cursor: cursor(2),
    });
    // The same values at a later cursor update nothing.
    expect(await client.installSnapshot(snapshotWith(3, VERSION_1, { ...EDITED }))).toBe(
      "installed",
    );
    expect(harness.refreshed).toHaveLength(1);
  });

  it("a page that cannot follow other values in place reloads; a refused reload holds it on the values its code runs with", async () => {
    const view: Record<symbol, unknown> = {};
    const harness = page(view);
    const states: ProjectBrowserClientStateRequestV1[] = [];
    let reloadStarts = false;
    let reloads = 0;
    /** The installed object at each reload request. */
    const atReload: unknown[] = [];
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        state: (request) => {
          states.push(request);
          return {
            revision: 1,
            kind: request.kind === "installed" ? "installed-eligible" : "client-held",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer: harness.installer,
      fence: fenceHarness().fence,
      bounds,
      reloadDocument() {
        atReload.push(view[PUBLIC_ENVIRONMENT_GLOBAL]);
        if (reloadStarts) reloads += 1;
        return reloadStarts;
      },
      publicEnvironment: installPublicEnvironment(view, bootstrap),
    });
    expect(await client.installSnapshot(snapshotWith(1, VERSION_1, DOCS))).toBe("installed");
    const installed = view[PUBLIC_ENVIRONMENT_GLOBAL];
    // The update was refused or failed, or the page runs native client code.
    harness.follows.value = false;
    expect(await client.installSnapshot(snapshotWith(2, VERSION_1, EDITED))).toBe("held");
    expect(harness.refreshed).toEqual([EDITED]);
    expect(client.phase).toBe("held");
    expect(states.at(-1)).toMatchObject({ kind: "held", versionId: VERSION_1 });
    // The document stays: the object its code holds is installed again.
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(installed);
    // The next delivery of the changed values is a change again, and the page reloads for it.
    reloadStarts = true;
    expect(await client.installSnapshot(snapshotWith(3, VERSION_1, EDITED))).toBe("stale");
    expect(reloads).toBe(1);
    // The object the running code holds is installed again before each reload starts: a reload
    // the browser blocks or delays leaves no instance under an object it did not run with.
    expect(atReload).toEqual([installed, installed]);
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(installed);
    expect(harness.prepared).toEqual([VERSION_1]);
    expect(states.at(-1)).toMatchObject({
      kind: "reloading",
      versionId: VERSION_1,
      reason: "public-environment-changed",
    });
  });

  it("an issued release runs with the document's values; a release with unknown values after it holds without a reload", async () => {
    const view: Record<symbol, unknown> = {};
    const harness = page(view);
    const states: ProjectBrowserClientStateRequestV1[] = [];
    let reloads = 0;
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        state: (request) => {
          states.push(request);
          return {
            revision: 1,
            kind: request.kind === "installed" ? "installed-eligible" : "client-held",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer: harness.installer,
      fence: fenceHarness().fence,
      bounds,
      reloadDocument() {
        reloads += 1;
      },
      publicEnvironment: installPublicEnvironment(view, { ...bootstrap, publicEnvironment: DOCS }),
    });
    expect(
      await client.installIssued(cursor(1), release(), () =>
        harness.installer.prepare(release(), cursor(1)),
      ),
    ).toBe("installed");
    expect(harness.seen).toEqual([DOCS]);
    const installed = view[PUBLIC_ENVIRONMENT_GLOBAL];
    // The record's host child is gone: the snapshot carries no values. Reloading could not learn
    // them, and running the release with the old ones would be silently wrong.
    expect(await client.installSnapshot(snapshotWith(2, VERSION_2))).toBe("held");
    expect(client.phase).toBe("held");
    expect(reloads).toBe(0);
    expect(harness.prepared).toEqual([VERSION_1]);
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(installed);
    expect(states.at(-1)).toMatchObject({
      kind: "held",
      versionId: VERSION_2,
      runningVersionId: VERSION_1,
    });
    // The next delivery with the same known values installs in place.
    expect(await client.installSnapshot(snapshotWith(3, VERSION_3, { ...DOCS }))).toBe("installed");
    expect(reloads).toBe(0);
    expect(harness.prepared).toEqual([VERSION_1, VERSION_3]);
    expect(view[PUBLIC_ENVIRONMENT_GLOBAL]).toBe(installed);
  });

  it("a page whose document and first delivery carry unknown values runs nothing until a delivery with known values", async () => {
    const view: Record<symbol, unknown> = {};
    const harness = page(view);
    const states: ProjectBrowserClientStateRequestV1[] = [];
    const client = createProjectBrowserClient({
      transport: fakeTransport({
        state: (request) => {
          states.push(request);
          return {
            revision: 1,
            kind: request.kind === "installed" ? "installed-eligible" : "client-held",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          };
        },
      }),
      installer: harness.installer,
      fence: fenceHarness().fence,
      bounds,
      reloadDocument: () => {
        throw new Error("no reload expected");
      },
      publicEnvironment: installPublicEnvironment(view, bootstrap),
    });
    expect(await client.installSnapshot(snapshotWith(1, VERSION_1))).toBe("held");
    expect(harness.prepared).toEqual([]);
    expect(Object.hasOwn(view, PUBLIC_ENVIRONMENT_GLOBAL)).toBe(false);
    expect(states.at(-1)).toMatchObject({ kind: "held", versionId: VERSION_1 });
    // Known and empty: installed, and the release runs with `import.meta.env` holding no names.
    expect(await client.installSnapshot(snapshotWith(2, VERSION_2, {}))).toBe("installed");
    expect(harness.seen).toEqual([{}]);
    expect(Object.isFrozen(view[PUBLIC_ENVIRONMENT_GLOBAL])).toBe(true);
  });
});

describe("page attachment selection", () => {
  const baseX = { ...ATTACHMENT_BASE };
  const baseY = { ...ATTACHMENT_BASE, acceptedRecordId: `aprr3_b3:${"9".repeat(32)}` as const };
  const at = (base: typeof baseX) => selectionAt(attachmentComposition([], true, base));
  const carried = (selection: ReturnType<typeof at>) => ({
    hostIncarnation: selection.scope.hostIncarnation,
    selection,
  });
  const snapshotOf = (
    seq: number,
    versionId: typeof VERSION_1,
    selection?: ReturnType<typeof at>,
  ) =>
    ownProjectBrowserSnapshotV1({
      revision: 1,
      kind: "snapshot",
      cursor: cursor(seq),
      release: release(versionId),
      ...(selection === undefined ? {} : { attachments: carried(selection) }),
    });

  it("installs the selection a release carried in the same commit and keeps the predecessor when the native install fails", async () => {
    const prepared = installerHarness({ failVersion: VERSION_3 });
    const client = createProjectBrowserClient({
      transport: fakeTransport(),
      installer: prepared.installer,
      fence: fenceHarness().fence,
      bounds,
    });
    const x0 = at(baseX);
    expect(await client.installSnapshot(snapshotOf(1, VERSION_1, x0))).toBe("installed");
    expect(client.attachments.installed?.selection.selectionId).toBe(x0.selectionId);
    expect(client.attachments.basis?.base).toEqual(baseX);

    const y0 = at(baseY);
    expect(await client.installSnapshot(snapshotOf(2, VERSION_2, y0))).toBe("installed");
    expect(client.attachments.installed?.selection.selectionId).toBe(y0.selectionId);
    expect(client.attachments.basis?.base).toEqual(baseY);

    // The native reveal of the next release fails: the page keeps running Y and Y's selection.
    expect(await client.installSnapshot(snapshotOf(3, VERSION_3, at(baseX)))).toBe("held");
    expect(client.activeRelease?.versionId).toBe(VERSION_2);
    expect(client.attachments.installed?.selection.selectionId).toBe(y0.selectionId);
  });

  it("adopts a patch's selection inside its native reveal and restores the predecessor's when the reveal fails", async () => {
    const base = installerHarness();
    const atCommit: (string | undefined)[] = [];
    let client!: ReturnType<typeof createProjectBrowserClient>;
    const installer: typeof base.installer = {
      ...base.installer,
      async prepare(value) {
        return {
          successorClientImageId: `b3:${"6".repeat(32)}`,
          commit(participant) {
            // The loader's reveal: the participant commits before any successor body runs.
            participant?.commit();
            atCommit.push(client.attachments.installed?.selection.selectionId);
            if (value.versionId !== VERSION_3) return { outcome: "committed" as const };
            participant?.abort();
            return { outcome: "patch-stopped" as const };
          },
          abort() {
            /* candidate-only cleanup */
          },
        };
      },
    };
    client = createProjectBrowserClient({
      transport: fakeTransport(),
      installer,
      fence: fenceHarness().fence,
      bounds,
    });
    const x0 = at(baseX);
    const y0 = at(baseY);
    expect(await client.installSnapshot(snapshotOf(1, VERSION_1, x0))).toBe("installed");
    const seen: (string | undefined)[] = [];
    client.attachments.subscribe((installed) => seen.push(installed?.selection.selectionId));
    expect(await client.installSnapshot(snapshotOf(2, VERSION_2, y0))).toBe("installed");
    expect(atCommit).toEqual([x0.selectionId, y0.selectionId]);
    expect(seen).toEqual([y0.selectionId]);

    expect(await client.installSnapshot(snapshotOf(3, VERSION_3, at(baseX)))).toBe("held");
    expect(atCommit.at(-1)).not.toBe(y0.selectionId);
    expect(client.activeRelease?.versionId).toBe(VERSION_2);
    expect(client.attachments.installed?.selection.selectionId).toBe(y0.selectionId);
    expect(client.attachments.basis?.base).toEqual(baseY);
    expect(seen.at(-1)).toBe(y0.selectionId);
  });

  it("names the release a reveal committed as the running one before it is active, and the predecessor when the reveal fails", async () => {
    // A report raised inside the reveal (an attached program's re-run host) posts against
    // `runningRelease`: the host already serves the new release and refuses the predecessor.
    const base = installerHarness();
    const atSettle: Array<[string | undefined, string | undefined]> = [];
    let client!: ReturnType<typeof createProjectBrowserClient>;
    client = createProjectBrowserClient({
      transport: fakeTransport(),
      installer: {
        ...base.installer,
        async prepare(value) {
          return {
            successorClientImageId: `b3:${"6".repeat(32)}`,
            commit(participant) {
              participant?.commit();
              atSettle.push([client.runningRelease?.versionId, client.activeRelease?.versionId]);
              if (value.versionId === VERSION_3) {
                participant?.abort();
                return { outcome: "patch-stopped" as const };
              }
              participant?.settle?.();
              return { outcome: "committed" as const };
            },
            abort() {
              /* candidate-only cleanup */
            },
          };
        },
      },
      fence: fenceHarness().fence,
      bounds,
    });
    expect(await client.installSnapshot(snapshotOf(1, VERSION_1, at(baseX)))).toBe("installed");
    expect(await client.installSnapshot(snapshotOf(2, VERSION_2, at(baseX)))).toBe("installed");
    expect(atSettle.at(-1)).toEqual([VERSION_2, VERSION_1]);
    expect(client.runningRelease?.versionId).toBe(VERSION_2);
    expect(await client.installSnapshot(snapshotOf(3, VERSION_3, at(baseX)))).toBe("held");
    expect(client.runningRelease?.versionId).toBe(VERSION_2);
  });

  const feed =
    (...selections: ReturnType<typeof at>[]) =>
    async () =>
      new Response(
        selections
          .map(
            (selection) =>
              `id: pbe1.host1.1\nevent: attachment-selection\ndata: ${JSON.stringify({ revision: 1, kind: "attachment-selection", attachments: carried(selection) })}\n\n`,
          )
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
  const pageWith = (
    snapshot: (settled: boolean) => ReturnType<typeof snapshotOf>,
    open: ReturnType<typeof feed>,
  ) =>
    createProjectBrowserClient({
      transport: fakeTransport({ snapshot, open }),
      installer: installerHarness().installer,
      fence: fenceHarness().fence,
      bounds,
      reconnectDelay: () => null,
    });

  it("installs a succession for its running base from the feed", async () => {
    const x0 = at(baseX);
    const x1 = successorOf(x0);
    // The reconnect snapshot still names x0: an older epoch never replaces x1.
    const client = pageWith(() => snapshotOf(1, VERSION_1, x0), feed(x1));
    expect(await client.installSnapshot(snapshotOf(1, VERSION_1, x0))).toBe("installed");
    await client.start();
    await vi.waitFor(() =>
      expect(client.attachments.installed?.selection.selectionId).toBe(x1.selectionId),
    );
  });

  it("refuses a selection for a base it no longer runs and refetches the current snapshot", async () => {
    const x0 = at(baseX);
    const x2 = successorOf(successorOf(x0));
    const foreign = successorOf(at(baseY));
    const snapshot = vi.fn(() => snapshotOf(1, VERSION_1, x2));
    const client = pageWith(snapshot, feed(foreign));
    expect(await client.installSnapshot(snapshotOf(1, VERSION_1, x0))).toBe("installed");
    const seen: (string | undefined)[] = [];
    client.attachments.subscribe((installed) => seen.push(installed?.selection.selectionId));
    await client.start();
    await vi.waitFor(() =>
      expect(client.attachments.installed?.selection.selectionId).toBe(x2.selectionId),
    );
    expect(seen).not.toContain(foreign.selectionId);
    // One read on reconnect, one for the refusal.
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(2));
    expect(client.attachments.basis?.base).toEqual(baseX);
  });

  it("adopts the new host incarnation's selection on reconnect after a host restart", async () => {
    const x0 = at(baseX);
    const restarted = selectionAt(attachmentComposition([], true, baseX), {
      hostIncarnation: "host-2",
    });
    const snapshot = vi.fn(() => snapshotOf(1, VERSION_1, restarted));
    const client = pageWith(snapshot, feed());
    expect(await client.installSnapshot(snapshotOf(1, VERSION_1, x0))).toBe("installed");
    await client.start();
    await vi.waitFor(() =>
      expect(client.attachments.installed?.selection.selectionId).toBe(restarted.selectionId),
    );
    expect(client.attachments.basis?.hostIncarnation).toBe("host-2");
  });

  it("keeps its selection when the host's newer succession is for a base it does not run, and refetches", async () => {
    // The host checks a base when a page asks:
    // a page whose reveal of that base failed keeps running its predecessor's selection.
    const x0 = at(baseX);
    const ahead = successorOf(successorOf(selectionAt(attachmentComposition([], true, baseY))));
    const snapshot = vi.fn(() => snapshotOf(1, VERSION_1, x0));
    const client = pageWith(snapshot, feed(ahead));
    expect(await client.installSnapshot(snapshotOf(1, VERSION_1, x0))).toBe("installed");
    await client.start();
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(2));
    expect(client.attachments.installed?.selection.selectionId).toBe(x0.selectionId);
    // An older epoch of another base is refused without dropping anything either.
    const holder = createAttachmentSelectionHolderV1();
    holder.adoptRelease(carried(successorOf(successorOf(x0))));
    expect(holder.offer(carried(at(baseY)))).toMatchObject({ kind: "refetch" });
    expect(holder.installed).not.toBeNull();
  });

  it("asks for its selection once a release commits without one while it ran one, and never while it ran none", async () => {
    // releases go out bare and the
    // host requalifies attached programs when the page asks, so the patch never waits for them.
    const x0 = at(baseX);
    const y0 = at(baseY);
    const bare = {
      revision: 1,
      kind: "release",
      eventId: "pbe1.host1.2",
      cursor: cursor(2),
      release: release(VERSION_2),
    };
    const page = (running: boolean) => {
      const snapshots = [snapshotOf(1, VERSION_1, running ? x0 : undefined)];
      const snapshot = vi.fn(() => snapshots.shift() ?? snapshotOf(2, VERSION_2, y0));
      const client = createProjectBrowserClient({
        transport: fakeTransport({
          snapshot,
          open: async () =>
            new Response(`id: ${bare.eventId}\nevent: release\ndata: ${JSON.stringify(bare)}\n\n`, {
              headers: { "content-type": "text/event-stream" },
            }),
        }),
        installer: installerHarness().installer,
        fence: fenceHarness().fence,
        bounds,
        reconnectDelay: () => null,
      });
      return { client, snapshot };
    };
    const running = page(true);
    expect(await running.client.installSnapshot(snapshotOf(1, VERSION_1, x0))).toBe("installed");
    await running.client.start();
    await vi.waitFor(() => expect(running.client.activeRelease?.versionId).toBe(VERSION_2));
    await vi.waitFor(() =>
      expect(running.client.attachments.installed?.selection.selectionId).toBe(y0.selectionId),
    );

    // A second bare release before the first read answered still asks: the page ran a selection.
    const reads: string[] = [];
    const bareAt = (seq: number, versionId: typeof VERSION_1) => {
      const event = {
        revision: 1,
        kind: "release",
        eventId: `pbe1.host1.${seq}`,
        cursor: cursor(seq),
        release: release(versionId),
      };
      return `id: ${event.eventId}\nevent: release\ndata: ${JSON.stringify(event)}\n\n`;
    };
    const twice = createProjectBrowserClient({
      transport: fakeTransport({
        snapshot: () => {
          reads.push(twice.activeRelease!.versionId);
          return snapshotOf(1, VERSION_1);
        },
        open: async () =>
          new Response(bareAt(2, VERSION_2) + bareAt(3, VERSION_3), {
            headers: { "content-type": "text/event-stream" },
          }),
      }),
      installer: installerHarness().installer,
      fence: fenceHarness().fence,
      bounds,
      reconnectDelay: () => null,
    });
    expect(await twice.installSnapshot(snapshotOf(1, VERSION_1, x0))).toBe("installed");
    await twice.start();
    await vi.waitFor(() => expect(twice.activeRelease?.versionId).toBe(VERSION_3));
    // The feed's opening read, then one per bare release.
    await vi.waitFor(() => expect(reads).toEqual([VERSION_1, VERSION_2, VERSION_3]));

    const none = page(false);
    expect(await none.client.installSnapshot(snapshotOf(1, VERSION_1))).toBe("installed");
    await none.client.start();
    await vi.waitFor(() => expect(none.client.activeRelease?.versionId).toBe(VERSION_2));
    expect(none.snapshot).not.toHaveBeenCalled();
    expect(none.client.attachments.installed).toBeNull();
  });

  it("keeps running its selection across a bare in-place release until the read answers, and drops it, reported, when the host has none", async () => {
    // A host edit goes out bare. In place the page keeps its selection, requalifying (its programs
    // hold), until the read answers; a cold commit re-mounts the application and drops it, reported.
    const x0 = at(baseX);
    const y0 = at(baseY);
    const bare = {
      revision: 1,
      kind: "release",
      eventId: "pbe1.host1.2",
      cursor: cursor(2),
      release: release(VERSION_2),
    };
    const page = (
      answer: ReturnType<typeof at> | undefined,
      inPlace = false,
      /** Reads after the bare release that fail before one answers. */
      failures = 0,
    ) => {
      // The feed's opening read answers the running release; the read after the bare one, `answer`.
      const snapshots = [snapshotOf(1, VERSION_1, x0)];
      const reads = { failed: 0 };
      const base = installerHarness();
      // An in-place patch commits inside the loader's reveal, as a host edit does.
      const installer: typeof base.installer = inPlace
        ? {
            ...base.installer,
            async prepare() {
              return {
                successorClientImageId: `b3:${"6".repeat(32)}`,
                commit(participant) {
                  participant?.commit();
                  participant?.settle?.();
                  return { outcome: "committed" as const };
                },
                abort() {
                  /* candidate-only cleanup */
                },
              };
            },
          }
        : base.installer;
      const client = createProjectBrowserClient({
        transport: fakeTransport({
          snapshot: () => {
            const next = snapshots.shift();
            if (next !== undefined) return next;
            if (reads.failed < failures) {
              reads.failed += 1;
              throw new TypeError("read failed");
            }
            return snapshotOf(2, VERSION_2, answer);
          },
          open: async () =>
            new Response(`id: ${bare.eventId}\nevent: release\ndata: ${JSON.stringify(bare)}\n\n`, {
              headers: { "content-type": "text/event-stream" },
            }),
        }),
        installer,
        fence: fenceHarness().fence,
        bounds,
        reconnectDelay: () => null,
        // Two retries, then the page stops holding.
        requalificationRetry: (attempt) => (attempt < 2 ? 1 : null),
      });
      const seen: (string | null)[] = [];
      client.attachments.subscribe((installed) =>
        seen.push(installed?.selection.selectionId ?? null),
      );
      return { client, seen, reads };
    };
    for (const inPlace of [false, true]) {
      const kept = page(y0, inPlace);
      expect(await kept.client.installSnapshot(snapshotOf(1, VERSION_1, x0))).toBe("installed");
      kept.seen.length = 0;
      await kept.client.start();
      await vi.waitFor(() => expect(kept.client.activeRelease?.versionId).toBe(VERSION_2));
      await vi.waitFor(() => expect(kept.seen.at(-1)).toBe(y0.selectionId));
      expect(kept.seen.includes(null)).toBe(!inPlace);
      expect(kept.client.attachments.requalifying).toBe(false);
      expect(kept.client.attachments.basis?.base).toEqual(baseY);
    }

    for (const inPlace of [false, true]) {
      const none = page(undefined, inPlace);
      expect(await none.client.installSnapshot(snapshotOf(1, VERSION_1, x0))).toBe("installed");
      await none.client.start();
      await vi.waitFor(() => expect(none.client.activeRelease?.versionId).toBe(VERSION_2));
      await vi.waitFor(() => expect(none.client.attachments.installed).toBeNull());
      expect(none.seen.at(-1)).toBeNull();
      expect(none.client.attachments.closedByRelease).toBe(true);
      expect(none.client.attachments.requalifying).toBe(false);
    }

    // In place, a settled read that fails is retried: one failure, then the answer keeps it.
    const retried = page(y0, true, 1);
    expect(await retried.client.installSnapshot(snapshotOf(1, VERSION_1, x0))).toBe("installed");
    retried.seen.length = 0;
    await retried.client.start();
    await vi.waitFor(() => expect(retried.seen.at(-1)).toBe(y0.selectionId));
    expect(retried.reads.failed).toBe(1);
    expect(retried.seen.includes(null)).toBe(false);
    expect(retried.client.attachments.requalifying).toBe(false);

    // Past the bound the page drops its selection, reported, rather than hold its programs.
    const unanswered = page(y0, true, 10);
    expect(await unanswered.client.installSnapshot(snapshotOf(1, VERSION_1, x0))).toBe("installed");
    await unanswered.client.start();
    await vi.waitFor(() => expect(unanswered.client.attachments.installed).toBeNull());
    expect(unanswered.reads.failed).toBe(3);
    expect(unanswered.client.attachments.closedByRelease).toBe(true);
    expect(unanswered.client.attachments.requalifying).toBe(false);
  });

  it("reads again with attachments=settled when the host had not yet checked the release's base", async () => {
    const x0 = at(baseX);
    const asked: boolean[] = [];
    const client = pageWith((settled) => {
      asked.push(settled);
      return settled
        ? snapshotOf(1, VERSION_1, x0)
        : ownProjectBrowserSnapshotV1({ ...snapshotOf(1, VERSION_1), attachmentsPending: true });
    }, feed());
    // The first install's snapshot was pending: the page reads once the release is active.
    expect(
      await client.installSnapshot(
        ownProjectBrowserSnapshotV1({ ...snapshotOf(1, VERSION_1), attachmentsPending: true }),
      ),
    ).toBe("installed");
    await vi.waitFor(() =>
      expect(client.attachments.installed?.selection.selectionId).toBe(x0.selectionId),
    );
    expect(asked).toEqual([true]);
    // A pending read of the running release reads settled once more, and nothing loops.
    await client.start();
    await vi.waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(asked.filter((settled) => !settled).length).toBeLessThanOrEqual(1);
    expect(client.attachments.installed?.selection.selectionId).toBe(x0.selectionId);
  });

  it("adopts the selection of a release that committed without one once the host delivers it", async () => {
    const x0 = at(baseX);
    const client = pageWith(() => snapshotOf(1, VERSION_1, x0), feed(x0));
    expect(await client.installSnapshot(snapshotOf(1, VERSION_1))).toBe("installed");
    expect(client.attachments.installed).toBeNull();
    await client.start();
    await vi.waitFor(() =>
      expect(client.attachments.installed?.selection.selectionId).toBe(x0.selectionId),
    );
    expect(client.attachments.basis?.base).toEqual(baseX);
  });
});

// The push option: a release event may carry the successor message against the previously
// published record; a page that runs that record installs from it, any other page requests.
describe("pushed interpreted successor", () => {
  const record = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
  const [A, B, Z] = [record("a"), record("b"), record("c")];
  const message = Object.freeze({ abi: "nf-successor/6", marker: "pushed" });
  const pushed = Object.freeze({ basis: A, want: B, message });
  const releaseEvent = (extra: Record<string, unknown> = {}) => ({
    revision: 1,
    kind: "release",
    eventId: "pbe1.host1.2",
    cursor: cursor(2),
    release: release(VERSION_2),
    ...extra,
  });

  it("validates the pushed member and keeps it off events that do not carry one", () => {
    expect(ownProjectBrowserReleaseEventV1(releaseEvent()).interpreted).toBeUndefined();
    expect(
      ownProjectBrowserReleaseEventV1(releaseEvent({ interpreted: pushed })).interpreted,
    ).toEqual(pushed);
    expect(
      ownProjectBrowserReleaseEventV1(releaseEvent({ interpreted: { ...pushed, basis: null } }))
        .interpreted?.basis,
    ).toBeNull();
    for (const bad of [
      { ...pushed, want: "b3:short" },
      { ...pushed, message: [] },
      { ...pushed, message: null },
      { basis: A, want: B },
      { ...pushed, extra: 1 },
    ]) {
      expect(() => ownProjectBrowserReleaseEventV1(releaseEvent({ interpreted: bad }))).toThrow(
        /interpreted/,
      );
    }
  });

  /** One page: its transport reads the shared release event, and its installer asks for the successor like the runtime adapter. */
  async function page(running: string | null) {
    const requests: unknown[] = [];
    const serverBytes = encoder.encode(
      JSON.stringify({ abi: "nf-successor/6", marker: "requested" }),
    );
    const event = releaseEvent({ interpreted: pushed });
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input as string | URL), bootstrap.browserOrigin).pathname;
      if (path === PROJECT_BROWSER_PATHS_V1.events) {
        return new Response(
          `id: pbe1.host1.2\nevent: release\ndata: ${JSON.stringify(event)}\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      if (path !== INTERPRETED_SUCCESSOR_PATH_V1) {
        return new Response(
          JSON.stringify({
            revision: 1,
            kind: "installed-eligible",
            cursor: JSON.parse(init?.body as string).cursor,
          }),
          {
            headers: { ...responseHeaders(release(VERSION_2)), "content-type": "application/json" },
          },
        );
      }
      requests.push(JSON.parse(init?.body as string));
      return new Response(serverBytes, {
        headers: { ...responseHeaders(release(VERSION_2)), "content-type": "application/json" },
      });
    });
    const transport = createProjectBrowserTransport({
      bootstrap,
      fetch: fetch as typeof globalThis.fetch,
      streamFetch: fetch as typeof globalThis.fetch,
    });
    const delivered: string[] = [];
    const installer: TransactionalProjectReleaseInstaller = {
      async prepare(value) {
        if (value.versionId === VERSION_2) {
          const bytes = await transport.requestInterpretedSuccessor!(value, {
            have: running,
            want: B,
          });
          delivered.push(
            (JSON.parse(new TextDecoder().decode(bytes)) as { marker: string }).marker,
          );
        }
        return {
          commit: () => ({ outcome: "committed" as const }),
          abort() {
            /* candidate-only cleanup */
          },
        };
      },
      async prepareFresh() {
        return {
          commit: () => ({ outcome: "committed" as const }),
          abort() {
            /* none */
          },
        };
      },
      discardPoisoned() {
        /* none */
      },
    };
    const client = createProjectBrowserClient({
      transport,
      installer,
      fence: fenceHarness().fence,
      bounds,
      reconnectDelay: () => null,
    });
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    await client.start();
    await vi.waitFor(() => expect(client.activeRelease?.versionId).toBe(VERSION_2));
    return {
      delivered,
      requests,
      successorPosts: fetch.mock.calls.filter(([path]) =>
        String(path as string | URL).includes("interpreted"),
      ).length,
    };
  }

  it("installs from the pushed message when the page runs its basis, and requests when it runs another record", async () => {
    const onBasis = await page(A);
    expect(onBasis.delivered).toEqual(["pushed"]);
    expect(onBasis.successorPosts).toBe(0);
    // A page that skipped or failed a revision runs another record: it ignores the payload.
    const behind = await page(Z);
    expect(behind.delivered).toEqual(["requested"]);
    expect(behind.requests).toEqual([{ revision: 1, have: Z, want: B }]);
    const opening = await page(null);
    expect(opening.delivered).toEqual(["requested"]);
    expect(opening.requests).toEqual([{ revision: 1, have: null, want: B }]);
  });

  it("answers from a push only for the release and record it named", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(encoder.encode("{}"), {
          headers: { ...responseHeaders(release(VERSION_2)), "content-type": "application/json" },
        }),
    );
    const transport = createProjectBrowserTransport({
      bootstrap,
      fetch: fetch as typeof globalThis.fetch,
    });
    transport.offerInterpretedSuccessor!(release(VERSION_2), pushed);
    // Another release, or another target record: the request exchange.
    await transport.requestInterpretedSuccessor!(release(VERSION_3), { have: A, want: B }).catch(
      () => undefined,
    );
    await transport.requestInterpretedSuccessor!(release(VERSION_2), { have: A, want: Z });
    expect(fetch).toHaveBeenCalledTimes(2);
    // The named release and record: no request, any number of times, and the bytes are a fresh copy.
    const first = await transport.requestInterpretedSuccessor!(release(VERSION_2), {
      have: A,
      want: B,
    });
    first[0] = 0;
    expect(
      JSON.parse(
        new TextDecoder().decode(
          await transport.requestInterpretedSuccessor!(release(VERSION_2), { have: A, want: B }),
        ),
      ),
    ).toEqual(message);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("carried revision manifest", () => {
  const releaseEvent = (extra: Record<string, unknown> = {}) => ({
    revision: 1,
    kind: "release",
    eventId: "pbe1.host1.2",
    cursor: cursor(2),
    release: release(VERSION_2),
    ...extra,
  });

  it("validates the member and keeps it off events that do not carry one", () => {
    expect(ownProjectBrowserReleaseEventV1(releaseEvent()).revisionManifest).toBeUndefined();
    expect(
      ownProjectBrowserReleaseEventV1(releaseEvent({ revisionManifest: '{"revision":1}' }))
        .revisionManifest,
    ).toBe('{"revision":1}');
    expect(() => ownProjectBrowserReleaseEventV1(releaseEvent({ revisionManifest: 1 }))).toThrow(
      /revisionManifest/,
    );
  });

  /** One page whose installer reads the revision manifest, as the runtime adapter does. */
  async function page(carried: string | undefined) {
    const event = releaseEvent(carried === undefined ? {} : { revisionManifest: carried });
    const manifestReads: string[] = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input as string | URL), bootstrap.browserOrigin).pathname;
      if (path === PROJECT_BROWSER_PATHS_V1.events) {
        return new Response(
          `id: pbe1.host1.2\nevent: release\ndata: ${JSON.stringify(event)}\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      if (path === release(VERSION_2).revision.path) {
        manifestReads.push(path);
        return new Response(revisionBytes, {
          headers: { ...responseHeaders(release(VERSION_2)), "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          revision: 1,
          kind: "installed-eligible",
          cursor: JSON.parse(init?.body as string).cursor,
        }),
        { headers: { ...responseHeaders(release(VERSION_2)), "content-type": "application/json" } },
      );
    });
    const transport = createProjectBrowserTransport({
      bootstrap,
      fetch: fetch as typeof globalThis.fetch,
      streamFetch: fetch as typeof globalThis.fetch,
    });
    const installed: string[] = [];
    const prepared = {
      commit: () => ({ outcome: "committed" as const }),
      abort() {
        /* none */
      },
    };
    const installer: TransactionalProjectReleaseInstaller = {
      async prepare(value) {
        if (value.versionId === VERSION_2)
          installed.push(
            new TextDecoder().decode(await transport.readImmutableAsset(value, value.revision)),
          );
        return prepared;
      },
      async prepareFresh() {
        return prepared;
      },
      discardPoisoned() {
        /* none */
      },
    };
    const client = createProjectBrowserClient({
      transport,
      installer,
      fence: fenceHarness().fence,
      bounds,
      reconnectDelay: () => null,
    });
    await client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: cursor(1),
        release: release(),
      }),
    );
    await client.start();
    await vi.waitFor(() => expect(client.activeRelease?.versionId).toBe(VERSION_2));
    return { installed, manifestReads };
  }

  it("installs from the manifest the event carried, with no read; the same bytes as the read", async () => {
    const read = await page(undefined);
    expect(read.manifestReads).toHaveLength(1);
    const carried = await page(new TextDecoder().decode(revisionBytes));
    expect(carried.manifestReads).toEqual([]);
    expect(carried.installed).toEqual(read.installed);
  });

  it("reads the manifest when the carried text is not the asset's length", async () => {
    const wrong = await page('{"revision":12}');
    expect(wrong.manifestReads).toHaveLength(1);
    expect(wrong.installed).toEqual([new TextDecoder().decode(revisionBytes)]);
  });
});
