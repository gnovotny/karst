import { testApplicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import { createServer, type AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ChangeRead } from "@karst/server-operation/query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import {
  ANONYMOUS_REFUSAL_ENVELOPE,
  validateAnonymousPerimeterConfig,
} from "../src/local-anonymous-perimeter.js";
import {
  failQueryWireAfterHeaders,
  isQueryWireJsonContentType,
  QUERY_WIRE_CONTENT_TYPE,
  QUERY_WIRE_MAX_BINDINGS,
  QUERY_WIRE_PATH,
  openQueryWire,
  parseQueryWireRequest,
  type QueryRefreshFrame,
  type QueryRefreshWirePort,
} from "../src/query-wire.js";
import {
  createQueryRefreshBindingRegistry,
  type QueryRefreshBindingRecord,
} from "../src/query-refresh-binding.js";
import { createQueryRefreshRecovery } from "../src/query-refresh-recovery.js";
import {
  emptyAfterHeadRead,
  factAfterHeadRead,
  mintQueryWireIdentity,
  queryRefreshBody,
  queryWireArtifact,
  queryWireBody,
  QUERY_WIRE_HEAD,
  QUERY_WIRE_PINS,
  scriptedRefreshPort,
  scriptedScan,
  UNKNOWN_READS,
} from "./query-wire-support.js";
import { anonymousPerimeterArtifact } from "./anonymous-perimeter-artifact.js";
import { HostResponseDouble } from "./fixtures/host-response-double.js";

const TENANT = "query-wire-test";
const SECRET = "karst-canary-bearer-DO-NOT-USE";
const HOST_PG_PASSWORD = "query-wire-db/password";
const HOST_AUTH_TOKEN = "query-wire-auth/token";
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
const QUERY_REFRESH_PATH = `/${QUERY_WIRE_PATH}`;
const BUDGETS: HostConfig["budgets"] = {
  allocPerRequest: 20_000,
  residueDeadlineMs: 2_000,
};

async function unusedLoopbackPort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const address = reservation.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => {
    reservation.close((error) => (error === undefined ? resolve() : reject(error)));
  });
  return address.port;
}

function profile(port: number) {
  const origin = `http://127.0.0.1:${port}`;
  const checked = validateAnonymousPerimeterConfig(
    {
      localAppId: `local-app:${TENANT}`,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    },
    { tenantId: TENANT },
  );
  if ("refusal" in checked) throw new Error(checked.refusal.message);
  return checked.ok;
}

function deferredRefresh(): {
  readonly port: QueryRefreshWirePort;
  bind(next: QueryRefreshWirePort): void;
} {
  let target: QueryRefreshWirePort | undefined;
  return {
    port: Object.freeze({
      lookup: (handle: string) => target?.lookup(handle),
      scanBinding: (handle: string) => target?.scanBinding(handle) ?? Promise.resolve(undefined),
      subscribeLive: (handle: string, publish: (event: QueryRefreshFrame) => boolean) =>
        target?.subscribeLive?.(handle, publish),
      unsubscribeLive: (handle: string, publish: (event: QueryRefreshFrame) => boolean) =>
        target?.unsubscribeLive?.(handle, publish),
    }),
    bind(next) {
      target = next;
    },
  };
}

/**
 * The fixture artifact derives from constant source, tenant and pins, and no case
 * mutates it (each host publishes it into its own root). Derive it once per file.
 */
let wireArtifactOnce: Promise<VersionArtifact> | undefined;
function wireArtifact(): Promise<VersionArtifact> {
  wireArtifactOnce ??= queryWireArtifact(TENANT);
  return wireArtifactOnce;
}

async function admittedPin(artifact: VersionArtifact, release: () => void = () => undefined) {
  const releaseImageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId,
      artifactPins: QUERY_WIRE_PINS,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    },
  });
  return { v: artifact.v, releaseImageId, artifact, selected, release };
}

describe("browser query NDJSON wire", () => {
  let root: string;
  const hosts: ServerHost[] = [];
  const aborts: AbortController[] = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "query-wire-"));
  });

  afterEach(async () => {
    for (const abort of aborts.splice(0)) abort.abort();
    await new Promise((resolve) => setTimeout(resolve, 50));
    for (const host of hosts.splice(0)) await host.close();
    await rm(root, { recursive: true, force: true });
  });

  async function hostWith(
    queryRefresh: QueryRefreshWirePort,
    diagnosticSink?: HostConfig["anonymousPerimeterDiagnosticSink"],
    options: Readonly<{
      anonymousProfile?: false;
      activate?: false;
      artifact?: VersionArtifact;
    }> = {},
  ): Promise<{
    readonly host: ServerHost;
    readonly port: number;
    readonly artifact: VersionArtifact | undefined;
  }> {
    const port = await unusedLoopbackPort();
    const artifact = options.artifact;
    const host = new ServerHost({
      tenantId: TENANT,
      artifactRoot: root,
      port,
      pg: {
        host: "127.0.0.1",
        port: 5432,
        user: "test",
        password: HOST_PG_PASSWORD,
        database: "test",
      },
      authToken: HOST_AUTH_TOKEN,
      budgets: BUDGETS,
      artifactPins: QUERY_WIRE_PINS,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      applicationDatabasePort: testApplicationDatabasePortForClient({
        query: async () => ({ rows: [] }),
      }),
      ...(options.anonymousProfile === false
        ? {}
        : {
            anonymousPerimeter: profile(port),
            anonymousPerimeterRecordSink: () => undefined,
          }),
      ...(diagnosticSink === undefined ? {} : { anonymousPerimeterDiagnosticSink: diagnosticSink }),
      queryRefresh,
    });
    hosts.push(host);
    await host.listen();
    let published: VersionArtifact | undefined;
    if (options.activate !== false) {
      published = artifact ?? (await wireArtifact());
      await new FsArtifactStore(root).publish(published);
      await host.activate(published.v);
    }
    return { host, port, artifact: published };
  }

  async function postRaw(
    port: number,
    path: string,
    body: string,
    headers: Readonly<Record<string, string>> = {
      "content-type": "application/json",
    },
    signal?: AbortSignal,
  ): Promise<Response> {
    const abort = signal === undefined ? new AbortController() : undefined;
    if (abort !== undefined) aborts.push(abort);
    return fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers,
      body,
      signal: signal ?? abort!.signal,
    });
  }

  async function readFirstFrame(response: Response): Promise<unknown> {
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("query refresh response had no body");
    const decoder = new TextDecoder();
    let pending = "";
    try {
      for (;;) {
        const chunk = await reader.read();
        pending += decoder.decode(chunk.value ?? new Uint8Array(), { stream: !chunk.done });
        const newline = pending.indexOf("\n");
        if (newline !== -1) {
          return JSON.parse(pending.slice(0, newline));
        }
        if (chunk.done) throw new Error("query refresh ended before a frame");
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }

  async function open(
    port: number,
    body: unknown = queryRefreshBody("query-wire-binding-handle"),
    signal?: AbortSignal,
    contentType = "application/json",
  ): Promise<Response> {
    return postRaw(
      port,
      QUERY_REFRESH_PATH,
      JSON.stringify(body),
      { "content-type": contentType },
      signal,
    );
  }

  async function bindLive(
    deferred: ReturnType<typeof deferredRefresh>,
    host: ServerHost,
    artifact: VersionArtifact,
    read?: ChangeRead,
  ) {
    const session = host.anonymousSessionIncarnation();
    if (session === undefined) throw new Error("anonymous session missing");
    const scripted = scriptedRefreshPort({
      identity: mintQueryWireIdentity({
        sessionId: session.sessionId,
        sessionIncarnation: session.incarnation,
        releaseImageId: await releaseImageIdOfArtifact(artifact),
      }),
      ...(read === undefined ? {} : { read }),
    });
    deferred.bind(scripted.port);
    return scripted;
  }

  it("presents only opaque binding B and refuses value, cursor, scope, and executable authority", () => {
    expect(parseQueryWireRequest(queryRefreshBody("opaque-binding-handle"))).toEqual({
      bindings: ["opaque-binding-handle"],
    });
    expect(parseQueryWireRequest(queryRefreshBody("first-handle", "second-handle"))).toEqual({
      bindings: ["first-handle", "second-handle"],
    });
    expect(QUERY_WIRE_PATH).toBe("_server/query-refresh");
    expect(parseQueryWireRequest(queryWireBody({ scope: "client-scope" }))).toBeUndefined();
    expect(parseQueryWireRequest(queryWireBody({ cursor: "1" }))).toBeUndefined();
    expect(parseQueryWireRequest(queryWireBody({ versionId: "q.v1" }))).toBeUndefined();
    expect(parseQueryWireRequest(queryWireBody({ arguments: [] }))).toBeUndefined();
    expect(parseQueryWireRequest(queryWireBody({ encodedArguments: "[]" }))).toBeUndefined();
    expect(parseQueryWireRequest(queryWireBody({ generation: 1 }))).toBeUndefined();
    expect(parseQueryWireRequest(queryWireBody({ value: [] }))).toBeUndefined();
    expect(
      parseQueryWireRequest({
        bindings: ["opaque-binding-handle"],
        final: true,
      }),
    ).toBeUndefined();
    expect(
      parseQueryWireRequest({
        bindings: ["opaque-binding-handle"],
        final: false,
      }),
    ).toBeUndefined();
    expect(
      parseQueryWireRequest({
        bindings: ["opaque-binding-handle"],
        serverReferenceId: "fn:query",
      }),
    ).toBeUndefined();
  });

  it("scans after H before ready and does not refetch when no fact exists", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const scripted = scriptedRefreshPort({
      identity: mintQueryWireIdentity({
        releaseImageId: pin.releaseImageId,
      }),
    });
    const response = new HostResponseDouble();
    const opened = await openQueryWire({
      attachment: scripted.port,
      pinned: pin,
      session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [scripted.record.handle] },
      response: response,
    });
    expect(opened.ok).toBe(true);
    expect(response.statusCode).toBe(200);
    expect(response.chunks.map((line) => JSON.parse(line))).toEqual([
      { index: 0, event: { type: "ready", generation: 1 } },
    ]);
    expect(response.writableEnded).toBe(false);
  });

  it("attaches a binding only for the user it read as", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const scripted = scriptedRefreshPort({
      identity: mintQueryWireIdentity({ releaseImageId: pin.releaseImageId, userId: "user:ada" }),
    });
    const attach = (userId: string | null, response = new HostResponseDouble()) =>
      openQueryWire({
        attachment: scripted.port,
        pinned: { ...pin, release() {} },
        session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
        userId,
        callerRoles: null,
        activationId: QUERY_WIRE_PINS.activationId,
        wireRequest: { bindings: [scripted.record.handle] },
        response,
        diagnosticSink: () => undefined,
      });
    for (const other of ["user:bob", null]) {
      const response = new HostResponseDouble();
      expect(await attach(other, response)).toEqual({ ok: false, reason: "query-binding-refused" });
      expect(response.chunks).toEqual([]);
    }
    expect((await attach("user:ada")).ok).toBe(true);
  });

  it("attaches a binding only under the roles it read with", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const staff = JSON.stringify([null, "staff"]);
    const scripted = scriptedRefreshPort({
      identity: mintQueryWireIdentity({
        releaseImageId: pin.releaseImageId,
        userId: "user:ada",
        callerRoles: staff,
      }),
    });
    const attach = (callerRoles: string | null, response = new HostResponseDouble()) =>
      openQueryWire({
        attachment: scripted.port,
        pinned: { ...pin, release() {} },
        session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
        userId: "user:ada",
        callerRoles,
        activationId: QUERY_WIRE_PINS.activationId,
        wireRequest: { bindings: [scripted.record.handle] },
        response,
        diagnosticSink: () => undefined,
      });
    const refused = new HostResponseDouble();
    expect(await attach(JSON.stringify([null]), refused)).toEqual({
      ok: false,
      reason: "query-binding-refused",
    });
    expect(refused.chunks).toEqual([]);
    expect((await attach(staff)).ok).toBe(true);
  });

  it("attaches several bindings on one response and ends each at its own terminal frame", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const registry = createQueryRefreshBindingRegistry();
    const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
    const first = registry.mint(identity, QUERY_WIRE_HEAD, UNKNOWN_READS);
    const second = registry.mint({ ...identity, generation: 2 }, QUERY_WIRE_HEAD, UNKNOWN_READS);
    const live = new Map<string, (event: QueryRefreshFrame) => boolean>();
    const response = new HostResponseDouble();
    const opened = await openQueryWire({
      attachment: Object.freeze({
        lookup: registry.lookup,
        scanBinding: scriptedScan(registry, (handle) =>
          handle === second.handle ? factAfterHeadRead() : emptyAfterHeadRead(),
        ),
        subscribeLive: (handle: string, publish: (event: QueryRefreshFrame) => boolean) => {
          live.set(handle, publish);
        },
        unsubscribeLive: (handle: string, publish: (event: QueryRefreshFrame) => boolean) => {
          if (live.get(handle) === publish) live.delete(handle);
        },
      }),
      pinned: pin,
      session: Object.freeze({ sessionId: identity.sessionId, incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [first.handle, second.handle] },
      response: response,
    });
    expect(opened.ok).toBe(true);
    expect([...live.keys()]).toEqual([first.handle, second.handle]);

    expect(live.get(first.handle)!({ type: "refresh", generation: 1 })).toBe(true);
    expect(live.get(second.handle)!({ type: "close", generation: 2 })).toBe(false);
    expect([...live.keys()]).toEqual([first.handle]);
    expect(response.writableEnded).toBe(false);
    expect(live.get(first.handle)!({ type: "close", generation: 1 })).toBe(false);
    expect(live.size).toBe(0);
    expect(response.writableEnded).toBe(true);
    expect(response.chunks.map((line) => JSON.parse(line))).toEqual([
      { index: 0, event: { type: "ready", generation: 1 } },
      { index: 1, event: { type: "refresh", generation: 2 } },
      { index: 0, event: { type: "refresh", generation: 1 } },
      { index: 1, event: { type: "close", generation: 2 } },
      { index: 0, event: { type: "close", generation: 1 } },
    ]);
  });

  /** Two streams of one page on one binding, over a real recovery; the older one's scan is held. */
  async function invertedAttaches() {
    const pin = await admittedPin(await wireArtifact());
    const registry = createQueryRefreshBindingRegistry();
    const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
    const binding = registry.mint(identity, QUERY_WIRE_HEAD, UNKNOWN_READS);
    let read = emptyAfterHeadRead();
    let release!: () => void;
    let held: Promise<void> | undefined = new Promise((resolve) => {
      release = resolve;
    });
    const scanBinding = scriptedScan(registry, async () => {
      const waiting = held;
      held = undefined;
      await waiting;
      return read;
    });
    const recovery = createQueryRefreshRecovery(
      { lookup: registry.lookup, scanBinding, markAllDirty: () => undefined },
      0,
      0,
      60_000,
    );
    const open = (response: HostResponseDouble) =>
      openQueryWire({
        attachment: Object.freeze({
          lookup: registry.lookup,
          scanBinding,
          subscribeLive: recovery.subscribe,
          unsubscribeLive: recovery.unsubscribe,
        }),
        pinned: pin,
        session: Object.freeze({ sessionId: identity.sessionId, incarnation: 1 }),
        userId: null,
        callerRoles: null,
        activationId: QUERY_WIRE_PINS.activationId,
        wireRequest: { bindings: [binding.handle] },
        response,
      });
    const olderResponse = new HostResponseDouble();
    const newerResponse = new HostResponseDouble();
    const olderOpening = open(olderResponse);
    expect((await open(newerResponse)).ok).toBe(true);
    return {
      recovery,
      olderResponse,
      newerFrames: () => newerResponse.chunks.map((line) => JSON.parse(line) as unknown),
      setRead(next: ReturnType<typeof emptyAfterHeadRead>) {
        read = next;
      },
      async attachOlder() {
        release();
        expect((await olderOpening).ok).toBe(true);
      },
    };
  }

  it("keeps a stream live when an older stream of the page attaches after it and then closes", async () => {
    const page = await invertedAttaches();
    await page.attachOlder();
    page.olderResponse.disconnect();
    page.setRead(factAfterHeadRead());
    await page.recovery.recoverAttached();
    expect(page.newerFrames()).toEqual([
      { index: 0, event: { type: "ready", generation: 1 } },
      { index: 0, event: { type: "refresh", generation: 1 } },
    ]);
    page.recovery.dispose();
  });

  it("tells a live stream of a change only a late older stream's admission scan found", async () => {
    const page = await invertedAttaches();
    page.setRead(factAfterHeadRead());
    await page.attachOlder();
    page.olderResponse.disconnect();
    const announced = [
      { index: 0, event: { type: "ready", generation: 1 } },
      { index: 0, event: { type: "refresh", generation: 1 } },
    ];
    expect(page.newerFrames()).toEqual(announced);
    await page.recovery.recoverAttached();
    expect(page.newerFrames()).toEqual(announced);
    page.recovery.dispose();
  });

  it("fails, and never subscribes, a binding closed while another of the request is admitted", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const registry = createQueryRefreshBindingRegistry();
    const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
    const closing = registry.mint(identity, QUERY_WIRE_HEAD, UNKNOWN_READS);
    const staying = registry.mint({ ...identity, generation: 2 }, QUERY_WIRE_HEAD, UNKNOWN_READS);
    let finishScan!: (read: ReturnType<typeof emptyAfterHeadRead>) => void;
    let scanning!: () => void;
    const scanStarted = new Promise<void>((resolve) => {
      scanning = resolve;
    });
    const live: string[] = [];
    const response = new HostResponseDouble();
    const opening = openQueryWire({
      attachment: Object.freeze({
        lookup: registry.lookup,
        scanBinding: scriptedScan(registry, (handle) => {
          if (handle === closing.handle) return emptyAfterHeadRead();
          scanning();
          return new Promise((resolve) => {
            finishScan = resolve;
          });
        }),
        subscribeLive: (handle: string) => {
          live.push(handle);
        },
      }),
      pinned: pin,
      session: Object.freeze({ sessionId: identity.sessionId, incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [closing.handle, staying.handle] },
      response,
    });
    await scanStarted;
    // Past its own scan: only `staying` still holds up the admissions.
    await new Promise((resolve) => setTimeout(resolve, 0));
    registry.dispose(closing.handle);
    finishScan(emptyAfterHeadRead());
    expect((await opening).ok).toBe(true);
    expect(response.chunks.map((line) => JSON.parse(line))).toEqual([
      {
        index: 0,
        event: expect.objectContaining({
          type: "failure",
          generation: 1,
          failure: expect.objectContaining({
            code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
            retryable: true,
          }),
        }),
      },
      { index: 1, event: { type: "ready", generation: 2 } },
    ]);
    expect(live).toEqual([staying.handle]);
    expect(response.writableEnded).toBe(false);
  });

  // A switch can move a binding to another image while its attach scans or waits on another
  // binding's: the page then reads after the update settles (`close`), as for a fenced one.
  it("closes, and never subscribes, a binding a switch carried to another image during its admission", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const registry = createQueryRefreshBindingRegistry();
    const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
    const scanned = registry.mint(identity, QUERY_WIRE_HEAD, UNKNOWN_READS);
    const waited = registry.mint({ ...identity, generation: 2 }, QUERY_WIRE_HEAD, UNKNOWN_READS);
    const staying = registry.mint({ ...identity, generation: 3 }, QUERY_WIRE_HEAD, UNKNOWN_READS);
    let finishScan!: (read: ReturnType<typeof emptyAfterHeadRead>) => void;
    let scanning!: () => void;
    const scanStarted = new Promise<void>((resolve) => {
      scanning = resolve;
    });
    /** Each carried binding's record, as the image it moved to holds it. */
    const carried = new Map<string, QueryRefreshBindingRecord>();
    const carry = (handle: string) => {
      carried.set(handle, registry.lookup(handle)!);
      registry.dispose(handle);
    };
    const live: string[] = [];
    const response = new HostResponseDouble();
    const opening = openQueryWire({
      attachment: Object.freeze({
        lookup: registry.lookup,
        scanBinding: scriptedScan(registry, (handle) => {
          if (handle !== staying.handle) {
            // Carried away during its own scan.
            if (handle === scanned.handle) carry(handle);
            return emptyAfterHeadRead();
          }
          scanning();
          return new Promise((resolve) => {
            finishScan = resolve;
          });
        }),
        carried: (handle: string) => carried.get(handle),
        subscribeLive: (handle: string) => {
          live.push(handle);
        },
      }),
      pinned: pin,
      session: Object.freeze({ sessionId: identity.sessionId, incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [scanned.handle, waited.handle, staying.handle] },
      response,
    });
    await scanStarted;
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Carried away while `staying` still holds up the admissions.
    carry(waited.handle);
    finishScan(emptyAfterHeadRead());
    expect((await opening).ok).toBe(true);
    expect(response.chunks.map((line) => JSON.parse(line))).toEqual([
      { index: 0, event: { type: "close", generation: 1 } },
      { index: 1, event: { type: "close", generation: 2 } },
      { index: 2, event: { type: "ready", generation: 3 } },
    ]);
    expect(live).toEqual([staying.handle]);
  });

  it("answers a request whose every binding a switch carried away during its scan with `close`, not a refusal", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const registry = createQueryRefreshBindingRegistry();
    const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
    const moved = registry.mint(identity, QUERY_WIRE_HEAD, UNKNOWN_READS);
    const record = registry.lookup(moved.handle)!;
    const response = new HostResponseDouble();
    const opened = await openQueryWire({
      attachment: Object.freeze({
        lookup: registry.lookup,
        scanBinding: scriptedScan(registry, (handle) => {
          registry.dispose(handle);
          return emptyAfterHeadRead();
        }),
        carried: () => record,
      }),
      pinned: pin,
      session: Object.freeze({ sessionId: identity.sessionId, incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [moved.handle] },
      response,
    });
    expect(opened.ok).toBe(true);
    expect(response.chunks.map((line) => JSON.parse(line))).toEqual([
      { index: 0, event: { type: "close", generation: 1 } },
    ]);
  });

  // A release's flip between a request's pin of the image it leaves and its session context: the
  // binding is already on the next image, under the incarnation the flip advanced to. Only a
  // request that could attach it there learns that it moved.
  it.each([
    ["its own user", "close", null],
    ["another user", "failure", "bob"],
  ] as const)(
    "answers a binding carried away before its admission, for %s, with `%s`",
    async (_case, expected, userId) => {
      const artifact = await wireArtifact();
      const pin = await admittedPin(artifact);
      const registry = createQueryRefreshBindingRegistry();
      const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
      const minted = registry.mint(identity, QUERY_WIRE_HEAD, UNKNOWN_READS);
      const record = registry.lookup(minted.handle)!;
      const next = Object.freeze({
        ...record,
        identity: Object.freeze({
          ...record.identity,
          releaseImageId: "image-next" as never,
          sessionIncarnation: record.identity.sessionIncarnation + 1,
        }),
      });
      registry.dispose(minted.handle);
      const response = new HostResponseDouble();
      const opened = await openQueryWire({
        attachment: Object.freeze({
          lookup: registry.lookup,
          scanBinding: scriptedScan(registry, () => emptyAfterHeadRead()),
          carried: (handle: string) => (handle === minted.handle ? next : undefined),
        }),
        pinned: pin,
        session: Object.freeze({ sessionId: identity.sessionId, incarnation: 2 }),
        userId,
        callerRoles: null,
        activationId: QUERY_WIRE_PINS.activationId,
        wireRequest: { bindings: [minted.handle] },
        response,
      });
      if (expected === "failure") {
        // Refused before headers, as any binding it cannot attach.
        expect(opened.ok).toBe(false);
        expect(response.chunks).toEqual([]);
        return;
      }
      expect(opened.ok).toBe(true);
      expect(response.chunks.map((line) => JSON.parse(line))).toEqual([
        { index: 0, event: { type: "close", generation: 1 } },
      ]);
    },
  );

  it("fails only the refused binding when another binding of the request attaches", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const scripted = scriptedRefreshPort({
      identity: mintQueryWireIdentity({ releaseImageId: pin.releaseImageId }),
    });
    const diagnostics: unknown[] = [];
    const response = new HostResponseDouble();
    const opened = await openQueryWire({
      attachment: scripted.port,
      pinned: pin,
      session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: ["missing-binding-handle", scripted.record.handle] },
      response: response,
      diagnosticSink: (report) => {
        diagnostics.push(report);
      },
    });
    expect(opened.ok).toBe(true);
    expect(response.chunks.map((line) => JSON.parse(line))).toEqual([
      {
        index: 0,
        event: expect.objectContaining({
          type: "failure",
          generation: 1,
          failure: expect.objectContaining({ code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN" }),
        }),
      },
      { index: 1, event: { type: "ready", generation: 1 } },
    ]);
    expect(response.writableEnded).toBe(false);
    expect(diagnostics).toEqual([
      expect.objectContaining({
        reason: "query-binding-refused",
        discriminator: "binding-inactive",
      }),
    ]);
  });

  it("emits refresh when any fact exists after H and never carries the fact as a value", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const scripted = scriptedRefreshPort({
      identity: mintQueryWireIdentity({
        releaseImageId: pin.releaseImageId,
        generation: 4,
      }),
      read: factAfterHeadRead(SECRET),
    });
    const response = new HostResponseDouble();
    const opened = await openQueryWire({
      attachment: scripted.port,
      pinned: pin,
      session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [scripted.record.handle] },
      response: response,
    });
    expect(opened.ok).toBe(true);
    const frames = response.chunks.map((line) => JSON.parse(line));
    expect(frames).toEqual([{ index: 0, event: { type: "refresh", generation: 4 } }]);
    expect(response.chunks.join("")).not.toContain(SECRET);
    expect(JSON.stringify(frames)).not.toContain("value");
    expect(JSON.stringify(frames)).not.toContain("cursor");
  });

  it("treats a full-snapshot after-head read as refresh, never ready", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const scripted = scriptedRefreshPort({
      identity: mintQueryWireIdentity({ releaseImageId: pin.releaseImageId }),
      read: Object.freeze({
        type: "full-snapshot",
        reason: "gap",
        head: QUERY_WIRE_HEAD,
        floor: Object.freeze({ streamId: QUERY_WIRE_HEAD.streamId, position: "0" }),
      }),
    });
    const response = new HostResponseDouble();
    const opened = await openQueryWire({
      attachment: scripted.port,
      pinned: pin,
      session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [scripted.record.handle] },
      response: response,
    });
    expect(opened.ok).toBe(true);
    expect(response.chunks.map((line) => JSON.parse(line))).toEqual([
      { index: 0, event: { type: "refresh", generation: 1 } },
    ]);
  });

  it("refuses attachment when a committed shape fact fences the old producer", async () => {
    const artifact = await wireArtifact();
    let released = 0;
    const pin = await admittedPin(artifact, () => {
      released += 1;
    });
    const scripted = scriptedRefreshPort({
      identity: mintQueryWireIdentity({ releaseImageId: pin.releaseImageId }),
      read: Object.freeze({
        type: "incremental" as const,
        head: Object.freeze({
          streamId: QUERY_WIRE_HEAD.streamId,
          position: "1",
        }),
        floor: Object.freeze({
          streamId: QUERY_WIRE_HEAD.streamId,
          position: "0",
        }),
        groups: Object.freeze([
          Object.freeze({
            cursor: Object.freeze({
              streamId: QUERY_WIRE_HEAD.streamId,
              position: "1",
            }),
            facts: Object.freeze([Object.freeze({ kind: "shape" as const, scope: "project" })]),
          }),
        ]),
      }),
    });
    const response = new HostResponseDouble();

    const opened = await openQueryWire({
      attachment: scripted.port,
      pinned: pin,
      session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [scripted.record.handle] },
      response: response,
      diagnosticSink: () => undefined,
    });

    expect(opened).toEqual({ ok: false, reason: "query-binding-refused" });
    expect(response.statusCode).toBe(0);
    expect(response.chunks).toEqual([]);
    expect(released).toBe(1);
  });

  it("keeps refusing a fenced binding on every later attachment", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const registry = createQueryRefreshBindingRegistry();
    const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
    const binding = registry.mint(identity, QUERY_WIRE_HEAD, UNKNOWN_READS);
    const fenceAt = Object.freeze({ streamId: QUERY_WIRE_HEAD.streamId, position: "1" });
    let read: ChangeRead = Object.freeze({
      type: "incremental" as const,
      head: fenceAt,
      floor: Object.freeze({ streamId: QUERY_WIRE_HEAD.streamId, position: "0" }),
      groups: Object.freeze([
        Object.freeze({
          cursor: fenceAt,
          facts: Object.freeze([Object.freeze({ kind: "shape" as const, scope: "project" })]),
        }),
      ]),
    });
    const port: QueryRefreshWirePort = Object.freeze({
      lookup: (handle: string) => registry.lookup(handle),
      scanBinding: scriptedScan(registry, () => read),
    });
    const attach = async () => {
      const diagnostics: unknown[] = [];
      const opened = await openQueryWire({
        attachment: port,
        pinned: { ...pin, release() {} },
        session: Object.freeze({ sessionId: identity.sessionId, incarnation: 1 }),
        userId: null,
        callerRoles: null,
        activationId: QUERY_WIRE_PINS.activationId,
        wireRequest: { bindings: [binding.handle] },
        response: new HostResponseDouble(),
        diagnosticSink: (report) => {
          diagnostics.push(report);
        },
      });
      return { opened, diagnostics };
    };
    const first = await attach();
    expect(first.opened).toEqual({ ok: false, reason: "query-binding-refused" });
    expect(first.diagnostics).toEqual([expect.objectContaining({ discriminator: "shape-fenced" })]);
    // The scan advanced past the shape fact; the retained fence still refuses an empty tail.
    read = emptyAfterHeadRead(fenceAt);
    const repeated = await attach();
    expect(repeated.opened).toEqual({ ok: false, reason: "query-binding-refused" });
    expect(repeated.diagnostics).toEqual([
      expect.objectContaining({ discriminator: "shape-fenced" }),
    ]);
    expect(registry.lookup(binding.handle)).toMatchObject({ fenced: true, scanned: fenceAt });
  });

  it("publishes refresh from earlier relevant dirtiness and ready past unrelated facts", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const registry = createQueryRefreshBindingRegistry();
    const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
    const notes = Object.freeze({ kind: "tables" as const, tables: new Set(["note"]) });
    const clean = registry.mint(identity, QUERY_WIRE_HEAD, notes);
    const dirty = registry.mint({ ...identity, generation: 2 }, QUERY_WIRE_HEAD, notes);
    // An earlier scan (a held render binding's recovery) saw a relevant note write.
    registry.applyScan(dirty.handle, factAfterHeadRead("note"));
    const unrelatedTail = factAfterHeadRead("task", {
      streamId: QUERY_WIRE_HEAD.streamId,
      position: "2",
    });
    const response = new HostResponseDouble();
    const opened = await openQueryWire({
      attachment: Object.freeze({
        lookup: registry.lookup,
        scanBinding: scriptedScan(registry, () => unrelatedTail),
      }),
      pinned: pin,
      session: Object.freeze({ sessionId: identity.sessionId, incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [clean.handle, dirty.handle] },
      response,
    });
    expect(opened.ok).toBe(true);
    expect(response.chunks.map((line) => JSON.parse(line))).toEqual([
      { index: 0, event: { type: "ready", generation: 1 } },
      { index: 1, event: { type: "refresh", generation: 2 } },
    ]);
    expect(registry.lookup(clean.handle)).toMatchObject({ scanned: { position: "2" } });
    expect(registry.lookup(clean.handle)?.dirtyHead).toBeUndefined();
    expect(registry.lookup(dirty.handle)?.dirtyHead).toEqual({
      streamId: QUERY_WIRE_HEAD.streamId,
      position: "1",
    });
    if (opened.ok) opened.controller.dispose();
  });

  it("after markAllDirty an attached binding gets refresh and one awaiting attachment answers refresh when it attaches", async () => {
    const pin = await admittedPin(await wireArtifact());
    const registry = createQueryRefreshBindingRegistry();
    const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
    const mint = (generation: number) =>
      registry.mint({ ...identity, generation }, QUERY_WIRE_HEAD, UNKNOWN_READS);
    const attached = mint(1);
    const pending = mint(2);
    // Nothing follows the head in the journal: every `refresh` below is the mark's.
    const scanBinding = scriptedScan(registry, () => emptyAfterHeadRead());
    const recovery = createQueryRefreshRecovery(
      // Generations 1 to 3 were issued before the mark; a read holding 3 has minted nothing yet.
      { lookup: registry.lookup, scanBinding, markAllDirty: () => registry.markAllDirty(3) },
      0,
      0,
      60_000,
    );
    const controllers: { readonly dispose: () => void }[] = [];
    /** One attached stream; the returned function reads the frames it has had. */
    const attach = async (handle: string): Promise<() => unknown[]> => {
      const response = new HostResponseDouble();
      const opened = await openQueryWire({
        attachment: Object.freeze({
          lookup: registry.lookup,
          scanBinding,
          subscribeLive: recovery.subscribe,
          unsubscribeLive: recovery.unsubscribe,
        }),
        pinned: pin,
        session: Object.freeze({ sessionId: identity.sessionId, incarnation: 1 }),
        userId: null,
        callerRoles: null,
        activationId: QUERY_WIRE_PINS.activationId,
        wireRequest: { bindings: [handle] },
        response,
      });
      if (!opened.ok) throw new Error(`query wire refused: ${opened.reason}`);
      controllers.push(opened.controller);
      return () => response.chunks.map((line) => JSON.parse(line) as unknown);
    };
    const frame = (type: string, generation: number) => ({ index: 0, event: { type, generation } });
    const attachedFrames = await attach(attached.handle);
    expect(attachedFrames()).toEqual([frame("ready", 1)]);

    recovery.markAllDirty();
    expect(attachedFrames()).toEqual([frame("ready", 1), frame("refresh", 1)]);
    expect((await attach(pending.handle))()).toEqual([frame("refresh", 2)]);
    // A read that began before the mark mints after it; one that began after reads the new values.
    expect((await attach(mint(3).handle))()).toEqual([frame("refresh", 3)]);
    expect((await attach(mint(4).handle))()).toEqual([frame("ready", 4)]);
    for (const controller of controllers) controller.dispose();
    recovery.dispose();
  });

  it("keeps an identical binding live while another is minted", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const registry = createQueryRefreshBindingRegistry();
    const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
    const first = registry.mint(identity, QUERY_WIRE_HEAD, UNKNOWN_READS);
    const successor = registry.mint(
      identity,
      {
        streamId: QUERY_WIRE_HEAD.streamId,
        position: "1",
      },
      UNKNOWN_READS,
    );
    registry.applyScan(
      first.handle,
      factAfterHeadRead("task", {
        streamId: QUERY_WIRE_HEAD.streamId,
        position: "2",
      }),
    );
    const port: QueryRefreshWirePort = Object.freeze({
      lookup: (handle: string) => registry.lookup(handle),
      scanBinding: scriptedScan(registry, () => emptyAfterHeadRead()),
    });
    const missing = await openQueryWire({
      attachment: port,
      pinned: { ...pin, release() {} },
      session: Object.freeze({ sessionId: identity.sessionId, incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: ["missing-binding-handle"] },
      response: new HostResponseDouble(),
    });
    const predecessorResponse = new HostResponseDouble();
    const predecessor = await openQueryWire({
      attachment: port,
      pinned: { ...pin, release() {} },
      session: Object.freeze({ sessionId: identity.sessionId, incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [first.handle] },
      response: predecessorResponse,
    });
    const foreignSession = await openQueryWire({
      attachment: port,
      pinned: { ...pin, release() {} },
      session: Object.freeze({ sessionId: "session:other", incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [successor.handle] },
      response: new HostResponseDouble(),
    });
    expect(missing).toEqual({ ok: false, reason: "query-binding-refused" });
    expect(predecessor.ok).toBe(true);
    // An empty scan tail does not hide the dirtiness an earlier scan recorded.
    expect(predecessorResponse.chunks.map((line) => JSON.parse(line))).toEqual([
      { index: 0, event: { type: "refresh", generation: 1 } },
    ]);
    expect(registry.lookup(first.handle)?.dirtyHead?.position).toBe("2");
    expect(foreignSession).toEqual({ ok: false, reason: "query-binding-refused" });
    if (predecessor.ok) predecessor.controller.dispose();
  });

  it("refuses a B minted in incarnation 1 when the live session is incarnation 2", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const registry = createQueryRefreshBindingRegistry();
    const first = registry.mint(
      mintQueryWireIdentity({
        releaseImageId: pin.releaseImageId,
        sessionIncarnation: 1,
      }),
      QUERY_WIRE_HEAD,
      UNKNOWN_READS,
    );
    const later = registry.mint(
      mintQueryWireIdentity({
        releaseImageId: pin.releaseImageId,
        sessionIncarnation: 2,
      }),
      QUERY_WIRE_HEAD,
      UNKNOWN_READS,
    );
    const port: QueryRefreshWirePort = Object.freeze({
      lookup: (handle: string) => registry.lookup(handle),
      scanBinding: scriptedScan(registry, () => emptyAfterHeadRead()),
    });
    const stale = await openQueryWire({
      attachment: port,
      pinned: { ...pin, release() {} },
      session: Object.freeze({ sessionId: "session:query-wire", incarnation: 2 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [first.handle] },
      response: new HostResponseDouble(),
    });
    const current = new HostResponseDouble();
    const opened = await openQueryWire({
      attachment: port,
      pinned: pin,
      session: Object.freeze({ sessionId: "session:query-wire", incarnation: 2 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [later.handle] },
      response: current,
    });
    expect(registry.lookup(first.handle)?.handle).toBe(first.handle);
    expect(stale).toEqual({ ok: false, reason: "query-binding-refused" });
    expect(opened.ok).toBe(true);
    expect(current.chunks.map((line) => JSON.parse(line))).toEqual([
      { index: 0, event: { type: "ready", generation: 1 } },
    ]);
  });

  it("keeps both identical bindings usable across an in-flight attach", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const registry = createQueryRefreshBindingRegistry();
    const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
    const first = registry.mint(identity, QUERY_WIRE_HEAD, UNKNOWN_READS);
    let releaseScan!: () => void;
    const scanGate = new Promise<void>((resolve) => {
      releaseScan = resolve;
    });
    let sawScan!: () => void;
    const scanStarted = new Promise<void>((resolve) => {
      sawScan = resolve;
    });
    const port: QueryRefreshWirePort = Object.freeze({
      lookup: (handle: string) => registry.lookup(handle),
      scanBinding: scriptedScan(registry, async () => {
        sawScan();
        await scanGate;
        return emptyAfterHeadRead();
      }),
    });
    const response = new HostResponseDouble();
    const opening = openQueryWire({
      attachment: port,
      pinned: pin,
      session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [first.handle] },
      response: response,
    });
    await scanStarted;
    const successor = registry.mint(
      identity,
      {
        streamId: QUERY_WIRE_HEAD.streamId,
        position: "1",
      },
      UNKNOWN_READS,
    );
    expect(registry.lookup(first.handle)?.handle).toBe(first.handle);
    expect(successor.handle).not.toBe(first.handle);
    releaseScan();
    const opened = await opening;
    expect(opened.ok).toBe(true);
    expect(response.chunks.map((line) => JSON.parse(line))).toEqual([
      { index: 0, event: { type: "ready", generation: 1 } },
    ]);
    expect(registry.lookup(first.handle)?.handle).toBe(first.handle);
    if (opened.ok) opened.controller.dispose();

    let predecessorCoveredDuringReady = false;
    const successorResponse = new HostResponseDouble(() => {
      predecessorCoveredDuringReady = registry.lookup(first.handle)?.handle === first.handle;
    });
    const successorOpened = await openQueryWire({
      attachment: Object.freeze({
        lookup: registry.lookup,
        scanBinding: scriptedScan(registry, () => emptyAfterHeadRead()),
      }),
      pinned: await admittedPin(artifact),
      session: Object.freeze({ sessionId: identity.sessionId, incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [successor.handle] },
      response: successorResponse,
    });
    expect(successorOpened.ok).toBe(true);
    expect(predecessorCoveredDuringReady).toBe(true);
    expect(registry.lookup(successor.handle)?.handle).toBe(successor.handle);
    expect(registry.lookup(first.handle)?.handle).toBe(first.handle);
    if (successorOpened.ok) successorOpened.controller.dispose();
  });

  it("does not dispose another binding when a ready frame fails", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const registry = createQueryRefreshBindingRegistry();
    const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
    const predecessor = registry.mint(identity, QUERY_WIRE_HEAD, UNKNOWN_READS);
    const successor = registry.mint(
      identity,
      {
        streamId: QUERY_WIRE_HEAD.streamId,
        position: "1",
      },
      UNKNOWN_READS,
    );
    const response = new HostResponseDouble(() => {
      throw new Error("ready frame refused");
    });
    const opened = await openQueryWire({
      attachment: Object.freeze({
        lookup: registry.lookup,
        scanBinding: scriptedScan(registry, () => emptyAfterHeadRead()),
      }),
      pinned: pin,
      session: Object.freeze({ sessionId: identity.sessionId, incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [successor.handle] },
      response: response,
    });
    expect(opened).toEqual({ ok: false, reason: "query-open-failed" });
    expect(registry.lookup(predecessor.handle)?.handle).toBe(predecessor.handle);
    expect(registry.lookup(successor.handle)?.handle).toBe(successor.handle);
  });

  it("fences generation from the host binding, not from the client", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const scripted = scriptedRefreshPort({
      identity: mintQueryWireIdentity({
        releaseImageId: pin.releaseImageId,
        generation: 9,
      }),
    });
    const response = new HostResponseDouble();
    await openQueryWire({
      attachment: scripted.port,
      pinned: pin,
      session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [scripted.record.handle] },
      response: response,
    });
    expect(response.chunks.map((line) => JSON.parse(line))).toEqual([
      { index: 0, event: { type: "ready", generation: 9 } },
    ]);
    expect(
      parseQueryWireRequest({
        bindings: [scripted.record.handle],
        generation: 1,
      }),
    ).toBeUndefined();
  });

  it("reports every host ingress refusal arm while keeping status, headers, and bytes identical to the no-oracle control", async () => {
    const diagnostics: unknown[] = [];
    const report = (diagnostic: unknown): void => {
      diagnostics.push(diagnostic);
    };
    const expectedBytes = Buffer.from(JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE));
    const snapshot = async (
      response: Response,
    ): Promise<{
      readonly status: number;
      readonly headers: readonly (readonly [string, string])[];
      readonly bytes: Buffer;
    }> => ({
      status: response.status,
      headers: [...response.headers.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, value]) => [name, name === "date" ? "<date>" : value] as const),
      bytes: Buffer.from(await response.arrayBuffer()),
    });

    const standard = await hostWith(deferredRefresh().port, report);
    const control = await snapshot(
      await postRaw(
        standard.port,
        "/not-a-query-route",
        JSON.stringify(queryRefreshBody("query-wire-binding-handle")),
      ),
    );
    expect(control).toMatchObject({
      status: 403,
      bytes: expectedBytes,
    });
    expect(diagnostics).toEqual([]);

    const absent = await hostWith(deferredRefresh().port, report, {
      anonymousProfile: false,
      activate: false,
    });
    const preReady = await hostWith(deferredRefresh().port, report, {
      activate: false,
    });
    const contextMint = await hostWith(deferredRefresh().port, report, {
      artifact: await anonymousPerimeterArtifact(TENANT),
    });
    const responses = [
      await open(absent.port),
      await open(preReady.port),
      await postRaw(
        standard.port,
        QUERY_REFRESH_PATH,
        JSON.stringify(queryRefreshBody("query-wire-binding-handle")),
        {
          "content-type": "application/json",
          origin: "http://not-the-local-app.invalid",
        },
      ),
      await open(
        standard.port,
        queryRefreshBody("query-wire-binding-handle"),
        undefined,
        "text/plain",
      ),
      await postRaw(standard.port, QUERY_REFRESH_PATH, "{"),
      await postRaw(
        standard.port,
        QUERY_REFRESH_PATH,
        JSON.stringify(queryRefreshBody("query-wire-binding-handle")),
        {
          "content-type": "application/json",
          "x-karst-user": "someone",
        },
      ),
      await open(standard.port, {}),
      await open(contextMint.port),
      await open(standard.port, queryRefreshBody("missing-binding-handle")),
    ];

    for (const response of responses) {
      expect(await snapshot(response)).toEqual(control);
    }
    expect(diagnostics).toEqual([
      ...[
        "profile-absent",
        "pre-ready",
        "classifier-refused",
        "content-type",
        "body-unparseable",
        "attachment-claim",
        "dto-shape",
        "context-mint-failed",
      ].map((discriminator) => ({
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        message: "query wire refused",
        reason: "query-ingress-refused",
        phase: "host-ingress",
        discriminator,
      })),
      {
        code: "query-binding-refused",
        message: "query wire refused",
        reason: "query-binding-refused",
        phase: "binding-lookup",
        discriminator: "binding-inactive",
      },
    ]);
  });

  it("uses the frozen refusal before headers for forged cursor, scope, and executable authority", async () => {
    const { port } = await hostWith(deferredRefresh().port);
    for (const body of [
      queryWireBody({ scope: "client-scope" }),
      queryWireBody({ queryScope: "client-query-scope" }),
      queryWireBody({ cursor: "42" }),
      {
        bindings: ["opaque-binding-handle"],
        versionId: "query:forged",
        encodedArguments: "[]",
        arguments: [],
        generation: 1,
      },
    ]) {
      const response = await open(port, body);
      expect(response.status).toBe(403);
      expect(await response.text()).toBe(JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE));
    }
  });

  it("leaves the old /platform/query mount absent with no alias or dual dispatch", async () => {
    const deferred = deferredRefresh();
    const { host, port, artifact } = await hostWith(deferred.port);
    if (artifact === undefined) throw new Error("artifact missing");
    const scripted = await bindLive(deferred, host, artifact);
    const oldPath = await postRaw(
      port,
      "/platform/query",
      JSON.stringify(queryRefreshBody(scripted.record.handle)),
    );
    const refresh = await open(port, queryRefreshBody(scripted.record.handle));
    expect(oldPath.status).toBe(403);
    expect(oldPath.headers.get("content-type")).not.toBe(QUERY_WIRE_CONTENT_TYPE);
    expect(await oldPath.text()).toBe(JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE));
    expect(refresh.status).toBe(200);
    expect(refresh.headers.get("content-type")).toBe(QUERY_WIRE_CONTENT_TYPE);
    expect(await readFirstFrame(refresh)).toEqual({
      index: 0,
      event: { type: "ready", generation: 1 },
    });
  });

  it("parses JSON media types and rejects a non-handle binding at the pre-admit DTO gate", () => {
    expect(isQueryWireJsonContentType("application/json")).toBe(true);
    expect(isQueryWireJsonContentType("Application/JSON; charset=utf-8")).toBe(true);
    expect(isQueryWireJsonContentType("application/x-ndjson")).toBe(false);
    expect(parseQueryWireRequest({ bindings: ["has space"] })).toBeUndefined();
    expect(parseQueryWireRequest({ bindings: [""] })).toBeUndefined();
    expect(parseQueryWireRequest({ bindings: ["x".repeat(129)] })).toBeUndefined();
    expect(parseQueryWireRequest({ bindings: [] })).toBeUndefined();
    expect(parseQueryWireRequest({ bindings: ["same", "same"] })).toBeUndefined();
    expect(
      parseQueryWireRequest({
        bindings: Array.from(
          { length: QUERY_WIRE_MAX_BINDINGS + 1 },
          (_, index) => `handle-${index}`,
        ),
      }),
    ).toBeUndefined();
    expect(parseQueryWireRequest({ binding: "opaque-binding-handle" })).toBeUndefined();
  });

  it("reports a failed writer commit server-side without changing the uniform client bytes", async () => {
    const diagnostics: unknown[] = [];
    const cause = Object.assign(new Error("injected response commit failure"), { code: "ECOMMIT" });
    const deferred = deferredRefresh();
    const { host, port, artifact } = await hostWith(deferred.port, (diagnostic) => {
      diagnostics.push(diagnostic);
    });
    if (artifact === undefined) throw new Error("artifact missing");
    const scripted = await bindLive(deferred, host, artifact);
    // The commit is the streamed answer's construction: refuse the first 200 stream once.
    const NativeResponse = globalThis.Response;
    let injected = false;
    globalThis.Response = new Proxy(NativeResponse, {
      construct(target, args: [BodyInit | null | undefined, ResponseInit | undefined]) {
        if (!injected && args[0] instanceof ReadableStream && args[1]?.status === 200) {
          injected = true;
          throw cause;
        }
        return Reflect.construct(target, args);
      },
    });

    let response: Response;
    try {
      response = await open(port, queryRefreshBody(scripted.record.handle));
    } finally {
      globalThis.Response = NativeResponse;
    }
    const clientBytes = Buffer.from(await response.arrayBuffer());
    const expectedBytes = Buffer.from(JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE));

    expect(injected).toBe(true);
    expect(response.status).toBe(403);
    expect(clientBytes).toEqual(expectedBytes);
    expect(diagnostics).toEqual([
      {
        code: "ECOMMIT",
        message: "query wire refused",
        reason: "query-open-failed",
        phase: "response-commit",
        discriminator: "exception",
      },
    ]);
  });

  it("reports nothing server-side for a successful open with a parameterized JSON media type", async () => {
    const diagnostics: unknown[] = [];
    const deferred = deferredRefresh();
    const { host, port, artifact } = await hostWith(deferred.port, (diagnostic) => {
      diagnostics.push(diagnostic);
    });
    if (artifact === undefined) throw new Error("artifact missing");
    const scripted = await bindLive(deferred, host, artifact);
    // A JSON media type with parameters is accepted.
    const response = await open(
      port,
      queryRefreshBody(scripted.record.handle),
      undefined,
      "application/json; charset=utf-8",
    );
    expect(response.status).toBe(200);
    expect(await readFirstFrame(response)).toEqual({
      index: 0,
      event: { type: "ready", generation: 1 },
    });
    expect(diagnostics).toEqual([]);
  });

  it("fences a live response stream without publishing a post-epoch frame", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const scripted = scriptedRefreshPort({
      identity: mintQueryWireIdentity({ releaseImageId: pin.releaseImageId }),
    });
    const response = new HostResponseDouble();
    const opened = await openQueryWire({
      attachment: scripted.port,
      pinned: pin,
      session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [scripted.record.handle] },
      response: response,
    });
    if (!opened.ok) throw new Error("query wire did not open");
    const atReady = [...response.chunks];
    await opened.controller.closeForTransition();
    const atFence = [...response.chunks];
    expect(response.writableEnded).toBe(true);
    expect(atReady).toEqual([
      `${JSON.stringify({ index: 0, event: { type: "ready", generation: 1 } })}\n`,
    ]);
    expect(response.chunks).toEqual(atFence);
  });

  it("routes the host post-header failure branch through the frame writer before ending", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const scripted = scriptedRefreshPort({
      identity: mintQueryWireIdentity({ releaseImageId: pin.releaseImageId }),
    });
    const response = new HostResponseDouble();
    const opened = await openQueryWire({
      attachment: scripted.port,
      pinned: pin,
      session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [scripted.record.handle] },
      response: response,
    });
    if (!opened.ok) throw new Error("query wire did not open");

    expect(failQueryWireAfterHeaders(opened.controller)).toBe(true);
    expect(response.chunks.map((line) => JSON.parse(line))).toEqual([
      { index: 0, event: { type: "ready", generation: 1 } },
      {
        index: 0,
        event: expect.objectContaining({
          type: "failure",
          generation: 1,
          failure: expect.objectContaining({ code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN" }),
        }),
      },
    ]);
    expect(response.writableEnded).toBe(true);
    expect(failQueryWireAfterHeaders(undefined)).toBe(false);
  });

  it("replaces a secret-bearing frame at the one frame chokepoint", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const scripted = scriptedRefreshPort({
      identity: mintQueryWireIdentity({ releaseImageId: pin.releaseImageId }),
    });
    const stringify = JSON.stringify;
    const spy = vi.spyOn(JSON, "stringify").mockImplementation((value, ...rest) => {
      if (
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        (value as { readonly event?: { readonly type?: unknown } }).event?.type === "ready"
      ) {
        const line = value as { readonly index: number; readonly event: Record<string, unknown> };
        return stringify(
          { index: line.index, event: { ...line.event, extension: SECRET } },
          ...rest,
        );
      }
      return stringify(value, ...rest);
    });
    const response = new HostResponseDouble();
    try {
      await openQueryWire({
        attachment: scripted.port,
        pinned: pin,
        session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
        userId: null,
        callerRoles: null,
        activationId: QUERY_WIRE_PINS.activationId,
        wireRequest: { bindings: [scripted.record.handle] },
        response: response,
      });
    } finally {
      spy.mockRestore();
    }
    const wire = response.chunks.join("");
    expect(wire).not.toContain(SECRET);
    expect(response.chunks.map((line) => JSON.parse(line))).toEqual([
      {
        index: 0,
        event: expect.objectContaining({
          type: "failure",
          generation: 1,
          failure: expect.objectContaining({ code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN" }),
        }),
      },
    ]);
    expect(response.writableEnded).toBe(true);
  });

  it("reattaches the same B after stream loss and refreshes from a later after-head scan", async () => {
    const artifact = await wireArtifact();
    const pin = await admittedPin(artifact);
    const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
    const registry = createQueryRefreshBindingRegistry();
    const binding = registry.mint(identity, QUERY_WIRE_HEAD, UNKNOWN_READS);
    let factsAfterHead = false;
    const attachment: QueryRefreshWirePort = Object.freeze({
      lookup: (handle: string) => registry.lookup(handle),

      scanBinding: scriptedScan(registry, () =>
        factsAfterHead ? factAfterHeadRead() : emptyAfterHeadRead(),
      ),
    });
    const first = new HostResponseDouble();
    const opened = await openQueryWire({
      attachment,
      pinned: pin,
      session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [binding.handle] },
      response: first,
    });
    expect(opened.ok).toBe(true);
    expect(first.chunks.map((line) => JSON.parse(line))).toEqual([
      { index: 0, event: { type: "ready", generation: 1 } },
    ]);
    if (opened.ok) opened.controller.dispose();
    first.close();

    factsAfterHead = true;
    const secondPin = await admittedPin(artifact);
    const second = new HostResponseDouble();
    const reopened = await openQueryWire({
      attachment,
      pinned: secondPin,
      session: Object.freeze({ sessionId: "session:query-wire", incarnation: 1 }),
      userId: null,
      callerRoles: null,
      activationId: QUERY_WIRE_PINS.activationId,
      wireRequest: { bindings: [binding.handle] },
      response: second,
    });
    expect(reopened.ok).toBe(true);
    const frames = second.chunks.map((line) => JSON.parse(line));
    expect(frames).toEqual([{ index: 0, event: { type: "refresh", generation: 1 } }]);
    expect(JSON.stringify(frames)).not.toContain("value");
    expect(JSON.stringify(frames)).not.toContain("cursor");
    if (reopened.ok) reopened.controller.dispose();
    second.close();
  });

  it("refuses a final=true POST as a DTO without removing B or the subscriber", async () => {
    const deferred = deferredRefresh();
    const { host, port, artifact } = await hostWith(deferred.port);
    if (artifact === undefined) throw new Error("artifact missing");
    const scripted = await bindLive(deferred, host, artifact);
    const streamAbort = new AbortController();
    const stream = await open(port, queryRefreshBody(scripted.record.handle), streamAbort.signal);
    expect(stream.status).toBe(200);
    expect(await readFirstFrame(stream)).toEqual({
      index: 0,
      event: { type: "ready", generation: 1 },
    });
    const attacked = await fetch(`http://127.0.0.1:${port}${QUERY_REFRESH_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        bindings: [scripted.record.handle],
        final: true,
      }),
    });
    expect(attacked.status).toBe(403);
    expect(scripted.registry.lookup(scripted.record.handle)?.handle).toBe(scripted.record.handle);
    expect(stream.ok).toBe(true);
    streamAbort.abort();
  });

  it("a dropped connection releases only its own stream", async () => {
    const deferred = deferredRefresh();
    const { host, port, artifact } = await hostWith(deferred.port);
    if (artifact === undefined) throw new Error("artifact missing");
    const firstScripted = await bindLive(deferred, host, artifact);
    const firstAbort = new AbortController();
    const first = await open(
      port,
      queryRefreshBody(firstScripted.record.handle),
      firstAbort.signal,
    );
    const secondScripted = await bindLive(deferred, host, artifact);
    const second = await open(port, queryRefreshBody(secondScripted.record.handle));
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    firstAbort.abort();
    expect(await readFirstFrame(second)).toEqual({
      index: 0,
      event: { type: "ready", generation: 1 },
    });
  });
});
