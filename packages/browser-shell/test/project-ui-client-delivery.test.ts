import { describe, expect, it, vi } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  admitUiPlanV1,
  encodeUiPlanV1,
  encodeUiDeliveryLineV1,
  UiDeliveryTranscriptV1,
  uiDeliveryPayloadHashV1,
  uiRouteLevelFrameAddressV1,
  uiRouteLevelFrameIdV1,
  UI_NATIVE_FRAME_ROOT_ID_V1,
  type UiDeliveryFrameV1,
} from "@karst/atlas";
import {
  createProjectBrowserClient,
  type TransactionalProjectReleaseInstaller,
} from "../src/project-browser-client";
import {
  createProjectBrowserTransport,
  ProjectUiRecoveryUnavailableErrorV1,
  uiRecoveryUnavailableDiagnosticV1,
  type ProjectBrowserTransport,
} from "../src/project-browser-transport";
import {
  PROJECT_BROWSER_PATHS_V1,
  type ProjectBrowserReleaseV1,
} from "../src/project-browser-protocol";
import { ownProjectUiRecoverRequestV1 } from "../src/project-ui-delivery-protocol";
import { uiClientModulesEncodingV1 } from "../src/project-ui-native-guard";

const encoder = new TextEncoder();
const digest = (value: string) => hashCanonicalId("b3:", encoder.encode(value));
const imageId = digest("image-A");
/** B's client application image; the host image B (`imageB`) is another id. */
const clientImageB = digest("client-image-B");
const versionId = digest("version-A");
const clientId = `pbc1_${"1".repeat(32)}` as const;
const deliveryId = `udd1_${"2".repeat(32)}`;
const cursor = { epoch: "host", seq: 1 };
const nativeBytes = encoder.encode("native data");
const moduleDigest = digest("module");
const entryKey = `assets/${moduleDigest}.js`;
const plan = admitUiPlanV1({
  revision: 1,
  sourceRosterId: digest("roster"),
  compilerInputId: digest("input"),
  nativeDataDigest: hashCanonicalId("b3:", nativeBytes),
  browserEntryKey: entryKey,
  entry: {
    server: {
      entryKey: "uiModules/root.js",
      exportName: "default",
      declarationSlot: "src/App.tsx#default",
    },
    client: null,
  },
  modules: [
    { entryKey: "uiModules/root.js", digest: digest("server"), side: "server" },
    { entryKey, digest: moduleDigest, side: "client" },
  ],
  // "entry" lets a route-level open differ from a refresh/promotion open only by its navigation correlation.
  sites: [],
  slots: [],
  regions: [],
  routeIds: ["entry"],
  queryUseSiteIds: [],
  renderAuthority: "permissive-node-managed-reads",
  retention: "ineligible",
});
/** What the mounted revision document carries; the browser never re-encodes the plan or re-hashes native data. */
const planDigest = hashCanonicalId("b3:", encodeUiPlanV1(plan));
const nativeDataDigest = hashCanonicalId("b3:", nativeBytes);
const clientModuleSet = uiClientModulesEncodingV1(plan);
const release: ProjectBrowserReleaseV1 = {
  projectId: `npr2_b3:${"3".repeat(32)}`,
  versionId,
  publicationRef: `pp1_b3:${"4".repeat(32)}`,
  revision: {
    path: "/assets/client-revision.json",
    digest: digest("revision"),
    bytes: 8,
    mediaType: "application/json",
  },
  stylesheet: {
    path: "/__karst/stylesheet/input/style.css",
    digest: digest("style"),
    bytes: 5,
    mediaType: "text/css",
  },
};

function frames(
  corruptPayload = false,
  selected: Readonly<{
    imageId?: string;
    versionId?: string;
    cursor?: typeof cursor;
    routeLevel?: boolean;
    planDigest?: string;
    nativeDataDigest?: string;
  }> = {},
  corruptFinal = false,
  omitTerminal = false,
  openFrame = false,
): Uint8Array {
  const open: UiDeliveryFrameV1 = {
    revision: 1,
    kind: "delivery-open",
    deliveryId,
    browserClientId: clientId,
    releaseImageId: selected.imageId ?? imageId,
    versionId: selected.versionId ?? versionId,
    cursor: selected.cursor ?? cursor,
    servingPinId: "pin-A",
    predecessorImageId: imageId,
    predecessorVersionId: versionId,
    predecessorPinId: "pin-A",
    clientScopeEpoch: `cse1_${digest("scope")}`,
    route: { pathname: "/", search: "", routeId: null },
    targetFrameId: UI_NATIVE_FRAME_ROOT_ID_V1,
    targetOccurrenceId: "entry",
    navigation: null,
    ...(selected.routeLevel === true
      ? {
          route: { pathname: "/", search: "", routeId: "entry" },
          targetFrameId: uiRouteLevelFrameAddressV1({
            frameId: uiRouteLevelFrameIdV1("entry"),
            params: {},
          }),
          navigation: {
            epoch: 1,
            target: { routeId: "entry", frameId: uiRouteLevelFrameIdV1("entry"), params: {} },
          },
        }
      : {}),
    uiPlanDigest: selected.planDigest ?? planDigest,
    nativeDataDigest: selected.nativeDataDigest ?? nativeDataDigest,
    clientModules: [
      { entryKey, digest: moduleDigest, exportName: "*" },
      { entryKey, digest: moduleDigest, exportName: "default" },
    ],
  };
  const payload = JSON.stringify({
    id: open.targetFrameId,
    version: 1,
    r: { "": { kind: "html", value: "<p>ready</p>" } },
  });
  const envelope: UiDeliveryFrameV1 = {
    revision: 1,
    kind: "record-envelope",
    deliveryId,
    index: 0,
    nativeKind: "records",
    frameId: open.targetFrameId,
    address: null,
    payloadHash: uiDeliveryPayloadHashV1(payload),
    dependencyAcceptanceDigest: digest("accepted head"),
  };
  const record: UiDeliveryFrameV1 = {
    revision: 1,
    kind: "native-record",
    deliveryId,
    payload: corruptPayload ? payload.replace("ready", "wrong") : payload,
  };
  const transcript = new UiDeliveryTranscriptV1();
  transcript.accept(open);
  // A started native Frame whose `complete` never arrives before the terminal proof.
  const started: UiDeliveryFrameV1[] = [];
  if (openFrame) {
    const startPayload = JSON.stringify({
      type: "start",
      id: UI_NATIVE_FRAME_ROOT_ID_V1,
      version: 1,
    });
    started.push(
      {
        revision: 1,
        kind: "record-envelope",
        deliveryId,
        index: 0,
        nativeKind: "start",
        frameId: UI_NATIVE_FRAME_ROOT_ID_V1,
        address: null,
        payloadHash: uiDeliveryPayloadHashV1(startPayload),
        dependencyAcceptanceDigest: digest("accepted head"),
      },
      { revision: 1, kind: "native-record", deliveryId, payload: startPayload },
    );
    for (const frame of started) transcript.accept(frame);
  }
  const indexed = { ...envelope, index: started.length / 2 } as UiDeliveryFrameV1;
  transcript.accept(indexed);
  transcript.accept({ ...record, payload });
  const complete: UiDeliveryFrameV1 = {
    revision: 1,
    kind: "delivery-complete",
    deliveryId,
    recordCount: transcript.recordCount,
    finalHash: corruptFinal ? digest("wrong final") : transcript.finalHash,
    addressedSetDigest: transcript.addressedSetDigest,
  };
  const lines = (
    omitTerminal
      ? [open, ...started, indexed, record]
      : [open, ...started, indexed, record, complete]
  ).map(encodeUiDeliveryLineV1);
  const bytes = new Uint8Array(lines.reduce((sum, line) => sum + line.length, 0));
  let offset = 0;
  for (const line of lines) {
    bytes.set(line, offset);
    offset += line.length;
  }
  return bytes;
}

function harness(
  corruptPayload: boolean,
  corruptFinal = false,
  mountRetired = false,
  omitTerminal = false,
  routeLevel = false,
  openFrame = false,
  recoveryUnavailable?: string,
  forged: Readonly<{ planDigest?: string; nativeDataDigest?: string }> = {},
) {
  let installed = false;
  const seen: string[] = [];
  const settled: string[] = [];
  const recovered: string[] = [];
  const diagnostics: Array<{ code: string; params: unknown }> = [];
  let reloaded = false;
  const installer: TransactionalProjectReleaseInstaller = {
    async prepare() {
      return {
        commit() {
          installed = true;
          return { outcome: "committed" as const };
        },
        abort() {},
      };
    },
    async prepareFresh() {
      throw new Error("not used");
    },
    discardPoisoned() {},
    mountedUi: () =>
      installed
        ? {
            plan,
            planDigest,
            nativeDataDigest,
            clientModuleSet,
            frameHost: {},
            release,
            root: {} as HTMLElement,
            imageId,
            async applyFrameRecords(records) {
              for await (const record of records) seen.push(record);
            },
          }
        : undefined,
  };
  const transport: ProjectBrowserTransport = {
    cachedAssetCount: 0,
    cachedAssetBytes: 0,
    programGateway: () => {
      throw new Error("no program gateway in this test");
    },
    invocationFor: () => {
      throw new Error("not used");
    },
    queryFor: () => {
      throw new Error("not used");
    },
    async readImmutableAsset() {
      return new Uint8Array();
    },
    async openEvents() {
      throw new Error("not used");
    },
    async requestSnapshot() {
      throw new Error("not used");
    },
    async postClientState(request) {
      return {
        revision: 1,
        kind: "installed-eligible",
        cursor: request.cursor,
        projectId: request.projectId,
        versionId: request.versionId,
      };
    },
    async openUiFrames() {
      return mountRetired
        ? new Response(JSON.stringify({ revision: 1, kind: "refused", reason: "mount-retired" }), {
            status: 409,
            headers: { "content-type": "application/json" },
          })
        : new Response(
            new Blob([
              frames(
                corruptPayload,
                { routeLevel, ...forged },
                corruptFinal,
                omitTerminal,
                openFrame,
              ) as BlobPart,
            ]),
            {
              headers: {
                "content-type": "application/x-ndjson",
                "x-karst-ui-delivery-id": deliveryId,
              },
            },
          );
    },
    async settleUiDelivery(request) {
      settled.push(request.outcome);
    },
    async recoverUiDelivery(request) {
      if (!("deliveryId" in request)) throw new Error("S4 recovery must name its delivery");
      recovered.push(request.deliveryId);
      if (recoveryUnavailable !== undefined)
        throw new ProjectUiRecoveryUnavailableErrorV1(recoveryUnavailable);
      return { url: { pathname: "/", search: "" } };
    },
    async postDiagnostic(_release, diagnostic) {
      diagnostics.push({ code: diagnostic.code, params: diagnostic.params });
    },
  };
  const client = createProjectBrowserClient({
    transport,
    installer,
    fence: { setFenced() {} },
    bounds: {
      sseMaxEventBytes: 10_000,
      sseMaxFieldBytes: 10_000,
      immutableCacheEntries: 1,
      immutableCacheBytes: 10_000,
      immutableAssetBytes: 10_000,
    },
    browserClientId: clientId,
    route: { pathname: "/", search: "" },
    reloadDocument: () => {
      reloaded = true;
    },
  });
  return {
    client,
    seen,
    settled,
    recovered,
    diagnostics,
    get reloaded() {
      return reloaded;
    },
  };
}

/**
 * A real transport gate with a scripted promotion of B. `probe` runs at each step of B's
 * transition window, from the staged successor to the binding commit.
 */
function successorHarness(
  failure: "bad-record" | "binding-commit" | "stage-refused" | "reload-required" | null,
  probe?: (step: string) => void,
) {
  const imageB = digest("image-B");
  const releaseB: ProjectBrowserReleaseV1 = {
    ...release,
    versionId: digest("version-B"),
    publicationRef: `pp1_b3:${"5".repeat(32)}`,
  };
  const cursorB = { epoch: "host", seq: 2 };
  const fetch = vi.fn(
    async () =>
      new Response("null", {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-server-function-format": "8",
          "x-karst-invocation-id": "invocation-1",
        },
      }),
  ) as unknown as typeof globalThis.fetch;
  const live = createProjectBrowserTransport({
    bootstrap: {
      revision: 2,
      browserOrigin: "http://127.0.0.1:4987",
      browserClientId: clientId,
      paths: PROJECT_BROWSER_PATHS_V1,
      bounds: {
        sseMaxEventBytes: 10_000,
        sseMaxFieldBytes: 10_000,
        immutableCacheEntries: 1,
        immutableCacheBytes: 10_000,
        immutableAssetBytes: 10_000,
      },
    },
    fetch,
    streamFetch: fetch,
  });
  let installed = false;
  let mountedImage = imageId;
  let mountedRelease = release;
  let reloads = 0;
  const seen: string[] = [];
  const settled: string[] = [];
  const recovered: Array<{ deliveryId: string; release: ProjectBrowserReleaseV1 }> = [];
  const fences: boolean[] = [];
  const diagnostics: string[] = [];
  const installer: TransactionalProjectReleaseInstaller = {
    async prepare() {
      return {
        commit() {
          installed = true;
          return { outcome: "committed" as const };
        },
        abort() {},
      };
    },
    async prepareFresh() {
      throw new Error("not used");
    },
    discardPoisoned() {},
    mountedUi: () =>
      installed
        ? {
            plan,
            planDigest,
            nativeDataDigest,
            clientModuleSet,
            frameHost: {},
            release: mountedRelease,
            root: {} as HTMLElement,
            imageId: mountedImage,
            async applyFrameRecords(records) {
              for await (const record of records) {
                probe?.("B record");
                seen.push(record);
              }
            },
          }
        : undefined,
    async prepareUiSuccessor(target) {
      if (failure === "stage-refused")
        throw new TypeError("UI successor changes the retained island or stylesheet contract");
      probe?.("B prepared");
      return {
        plan,
        planDigest,
        nativeDataDigest,
        clientModuleSet,
        modules: [],
        release: target,
        predecessorImageId: imageId,
        clientImageId: clientImageB,
        bindServerImage(issued: string) {
          expect(issued).toBe(imageB);
          probe?.("B image bound");
        },
        commit() {
          if (failure === "binding-commit") throw new Error("B binding commit failed");
          probe?.("B bindings");
          mountedImage = imageB;
          mountedRelease = target;
        },
        abort() {},
      };
    },
  };
  const transport: ProjectBrowserTransport = {
    ...live,
    async postClientState(request) {
      return {
        revision: 1,
        kind: "installed-eligible",
        cursor: request.cursor,
        projectId: request.projectId,
        versionId: request.versionId,
      };
    },
    async openUiFrames() {
      if (failure === "reload-required") {
        return new Response(
          JSON.stringify({ revision: 1, kind: "reload-required", reason: "host-refused-issue" }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        new Blob([
          frames(failure === "bad-record", {
            imageId: imageB,
            versionId: releaseB.versionId,
            cursor: cursorB,
          }) as BlobPart,
        ]),
        { headers: { "x-karst-ui-delivery-id": deliveryId } },
      );
    },
    async settleUiDelivery(request) {
      probe?.("settle");
      settled.push(request.outcome);
    },
    async recoverUiDelivery(issued, predecessor) {
      if (!("deliveryId" in issued)) throw new Error("S4 recovery must name its delivery");
      recovered.push({ deliveryId: issued.deliveryId, release: predecessor });
      return { url: { pathname: "/", search: "" } };
    },
    async postDiagnostic(_release, diagnostic) {
      diagnostics.push(diagnostic.code);
    },
  };
  const client = createProjectBrowserClient({
    transport,
    installer,
    fence: {
      setFenced(value) {
        fences.push(value);
      },
    },
    bounds: {
      sseMaxEventBytes: 10_000,
      sseMaxFieldBytes: 10_000,
      immutableCacheEntries: 1,
      immutableCacheBytes: 10_000,
      immutableAssetBytes: 10_000,
    },
    browserClientId: clientId,
    route: { pathname: "/", search: "" },
    reloadDocument: () => {
      reloads++;
    },
  });
  return {
    client,
    transport,
    releaseB,
    cursorB,
    fetch,
    seen,
    settled,
    recovered,
    fences,
    diagnostics,
    get reloads() {
      return reloads;
    },
    get mountedRelease() {
      return mountedRelease;
    },
  };
}

describe("browser delivery admission", () => {
  it("sends no island action or query from the transition's start until B's commit reopens the gate", async () => {
    const refused = {
      ok: false,
      code: "KST_IMAGE_TRANSITION_PENDING",
      repair: { id: "retry-after", params: { reason: "transition-pending" } },
    };
    const attempts: Array<Promise<readonly [string, string, unknown]>> = [];
    const queryEvents: Array<readonly [string, unknown]> = [];
    // Each probe starts an action, a query request and a managed query read synchronously, at
    // that step; the gate decides before any of them reaches the network.
    const run: ReturnType<typeof successorHarness> = successorHarness(null, (step) => {
      const invocation = run.transport.invocationFor(release);
      for (const transport of ["operation", "query"] as const) {
        attempts.push(
          invocation.acceptServerReference!({
            serverReferenceId: transport,
            transport,
            args: [],
            signal: new AbortController().signal,
          }).then((answer) => [step, transport, answer] as const),
        );
      }
      run.transport
        .queryFor(release)
        .open(
          { binding: "host-binding" },
          { publish: (event) => void queryEvents.push([step, event]) },
        );
      expect(run.fetch).not.toHaveBeenCalled();
    });
    expect(
      await run.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    expect(
      await run.client.installSnapshot({
        revision: 1,
        kind: "snapshot",
        cursor: run.cursorB,
        release: run.releaseB,
      }),
    ).toBe("installed");
    const steps = ["B prepared", "B image bound", "B record", "settle", "B bindings"];
    expect(await Promise.all(attempts)).toEqual(
      steps.flatMap((step) => [
        [step, "operation", expect.objectContaining(refused)],
        [step, "query", expect.objectContaining(refused)],
      ]),
    );
    expect(queryEvents).toEqual(
      steps.map((step) => [
        step,
        expect.objectContaining({
          type: "failure",
          failure: expect.objectContaining({
            code: "KST_IMAGE_TRANSITION_PENDING",
            retryable: true,
          }),
        }),
      ]),
    );
    expect(run.fetch).not.toHaveBeenCalled();
    expect(run.client.activeRelease).toEqual(run.releaseB);
    // B committed and the gate reopened: the next call leaves.
    const action = await run.transport.invocationFor(run.releaseB).acceptServerReference!({
      serverReferenceId: "action",
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
    });
    expect(action.ok).toBe(true);
    expect(run.fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps A interactive and reopens its real operation gate after a bad B record", async () => {
    const run = successorHarness("bad-record");
    expect(
      await run.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    expect(
      await run.client.installSnapshot({
        revision: 1,
        kind: "snapshot",
        cursor: run.cursorB,
        release: run.releaseB,
      }),
    ).toBe("held");
    expect(run.seen).toEqual([]);
    expect(run.settled).toEqual(["released"]);
    expect(run.recovered).toEqual([]);
    expect(run.reloads).toBe(0);
    expect(run.client.phase).toBe("active");
    expect(run.fences.at(-1)).toBe(false);
    expect(run.client.activeRelease).toEqual(release);
    expect(run.client.activeCursor).toEqual(cursor);
    const action = await run.transport.invocationFor(release).acceptServerReference!({
      serverReferenceId: "action",
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
    });
    const query = await run.transport.invocationFor(release).acceptServerReference!({
      serverReferenceId: "query",
      transport: "query",
      args: [],
      signal: new AbortController().signal,
    });
    expect(action.ok).toBe(true);
    expect(query.ok).toBe(true);
    expect(run.fetch).toHaveBeenCalledTimes(2);
  });

  it("reloads into a first mount, opening no delivery, when B's retained island contract is refused", async () => {
    const run = successorHarness("stage-refused");
    expect(
      await run.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    expect(
      await run.client.installSnapshot({
        revision: 1,
        kind: "snapshot",
        cursor: run.cursorB,
        release: run.releaseB,
      }),
    ).toBe("stale");
    expect(run.reloads).toBe(1);
    expect(run.seen).toEqual([]);
    expect(run.settled).toEqual([]);
    expect(run.mountedRelease).toEqual(release);
    expect(run.diagnostics).toEqual([]);
  });

  it("a host reload-required answer reloads B's document and reports no held or retryable refusal", async () => {
    const run = successorHarness("reload-required");
    expect(
      await run.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    expect(
      await run.client.installSnapshot({
        revision: 1,
        kind: "snapshot",
        cursor: run.cursorB,
        release: run.releaseB,
      }),
    ).toBe("stale");
    expect(run.reloads).toBe(1);
    expect(run.client.phase).toBe("active");
    expect(run.seen).toEqual([]);
    expect(run.settled).toEqual([]);
    expect(run.mountedRelease).toEqual(release);
    // KST_UI_DELIVERY_REFUSED_BEFORE_APPLY's `retry-after` names a retryable refusal; a chosen exact reload is not one.
    expect(run.diagnostics).toEqual([]);
  });

  it("recovers exact A and terminally closes operations when B binding commit fails after paint", async () => {
    const run = successorHarness("binding-commit");
    expect(
      await run.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    expect(
      await run.client.installSnapshot({
        revision: 1,
        kind: "snapshot",
        cursor: run.cursorB,
        release: run.releaseB,
      }),
    ).toBe("terminal");
    expect(run.seen).toHaveLength(1);
    expect(run.settled).toEqual(["complete"]);
    expect(run.recovered).toEqual([{ deliveryId, release }]);
    expect(run.mountedRelease).toEqual(release);
    expect(run.reloads).toBe(1);
    expect(run.client.phase).toBe("terminal");
    expect(run.fences.at(-1)).toBe(true);
    const action = await run.transport.invocationFor(release).acceptServerReference!({
      serverReferenceId: "action",
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
    });
    expect(action.ok).toBe(false);
    if (!action.ok) expect(action.code).toBe("KST_UI_DELIVERY_FAILED_AFTER_APPLY");
    expect(run.fetch).not.toHaveBeenCalled();
  });

  it("forwards a valid record and settles only after the terminal proof", async () => {
    const { client, seen, settled } = harness(false);
    expect(await client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release })).toBe(
      "installed",
    );
    await client.refreshUi?.();
    expect(seen).toHaveLength(1);
    expect(settled).toEqual(["complete"]);
  });

  it("refuses a mismatched payload before it reaches the native host", async () => {
    const { client, seen, settled } = harness(true);
    expect(await client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release })).toBe(
      "installed",
    );
    await client.refreshUi?.();
    expect(seen).toEqual([]);
    expect(settled).toEqual(["released"]);
  });

  it("refuses a forged plan digest or native data string at delivery open before any record reaches the host", async () => {
    for (const forged of [
      { planDigest: digest("forged plan") },
      { nativeDataDigest: digest("forged native data") },
    ]) {
      const { client, seen, settled } = harness(
        false,
        false,
        false,
        false,
        false,
        false,
        undefined,
        forged,
      );
      expect(await client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release })).toBe(
        "installed",
      );
      await client.refreshUi?.();
      expect(seen).toEqual([]);
      expect(settled).toEqual(["released"]);
    }
  });

  it("refuses a route-level open on the refresh path before any record reaches the host", async () => {
    const { client, seen, settled } = harness(false, false, false, false, true);
    expect(await client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release })).toBe(
      "installed",
    );
    await client.refreshUi?.();
    expect(seen).toEqual([]);
    expect(settled).toEqual(["released"]);
  });

  it("halts and reserves exact predecessor recovery after a painted record lacks final proof", async () => {
    const run = harness(false, true);
    expect(
      await run.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    await run.client.refreshUi?.();
    expect(run.seen).toHaveLength(1);
    expect(run.settled).toEqual(["terminal"]);
    expect(run.recovered).toEqual([deliveryId]);
    expect(run.reloaded).toBe(true);
    expect(run.client.phase).toBe("terminal");
  });

  it("reports unavailable exact predecessor recovery with its KST_RELOAD_TARGET_UNAVAILABLE reason and stays fenced", async () => {
    const run = harness(false, true, false, false, false, false, "expired");
    expect(
      await run.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    await run.client.refreshUi?.();
    expect(run.recovered).toEqual([deliveryId]);
    expect(run.reloaded).toBe(false);
    expect(run.client.phase).toBe("terminal");
    await vi.waitFor(() =>
      expect(run.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
        "KST_RELOAD_TARGET_UNAVAILABLE",
      ),
    );
    expect(
      run.diagnostics.find((diagnostic) => diagnostic.code === "KST_RELOAD_TARGET_UNAVAILABLE")
        ?.params,
    ).toEqual({
      reason: "expired",
    });
  });

  it("reloads exact A when transport ends after paint but before the terminal witness", async () => {
    const run = harness(false, false, false, true);
    expect(
      await run.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    await run.client.refreshUi?.();
    expect(run.seen).toHaveLength(1);
    expect(run.settled).toEqual(["terminal"]);
    expect(run.recovered).toEqual([deliveryId]);
    expect(run.reloaded).toBe(true);
    expect(run.client.phase).toBe("terminal");
  });

  it("halts after paint when the terminal proof arrives while the native Frame is still open", async () => {
    const run = harness(false, false, false, false, false, true);
    expect(
      await run.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    await run.client.refreshUi?.();
    expect(run.seen).toHaveLength(2);
    expect(run.settled).toEqual(["terminal"]);
    expect(run.recovered).toEqual([deliveryId]);
    expect(run.client.phase).toBe("terminal");
  });

  it("reloads the document when an idle mount expired before an action refresh", async () => {
    const run = harness(false, false, true);
    expect(
      await run.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    await run.client.refreshUi?.();
    expect(run.seen).toEqual([]);
    expect(run.reloaded).toBe(true);
  });

  it("keeps the island operation gate closed through B's record and advances binding, release, and cursor together", async () => {
    const imageB = digest("image-B");
    const releaseB = {
      ...release,
      versionId: digest("version-B"),
      publicationRef: `pp1_b3:${"5".repeat(32)}` as const,
    };
    const cursorB = { epoch: "host", seq: 2 };
    let installed = false;
    let mountedImage = imageId;
    let mountedRelease: ProjectBrowserReleaseV1 = release;
    let closed = false;
    let finishSettlement!: () => void;
    const settlement = new Promise<void>((resolve) => {
      finishSettlement = resolve;
    });
    const trace: string[] = [];
    const installer: TransactionalProjectReleaseInstaller = {
      async prepare() {
        return {
          commit() {
            installed = true;
            return { outcome: "committed" as const };
          },
          abort() {},
        };
      },
      async prepareFresh() {
        throw new Error("not used");
      },
      discardPoisoned() {},
      mountedUi: () =>
        installed
          ? {
              plan,
              planDigest,
              nativeDataDigest,
              clientModuleSet,
              frameHost: {},
              release: mountedRelease,
              root: {} as HTMLElement,
              imageId: mountedImage,
              async applyFrameRecords(records) {
                for await (const record of records) {
                  expect(closed).toBe(true);
                  expect(record).toContain("ready");
                  trace.push("B record");
                }
              },
            }
          : undefined,
      async prepareUiSuccessor(target) {
        trace.push("B prepared");
        return {
          plan,
          planDigest,
          nativeDataDigest,
          clientModuleSet,
          modules: [],
          release: target,
          predecessorImageId: imageId,
          clientImageId: clientImageB,
          bindServerImage(issued) {
            expect(issued).toBe(imageB);
            trace.push("B image bound");
          },
          commit() {
            trace.push("B bindings");
            mountedImage = imageB;
            mountedRelease = target;
          },
          abort() {
            trace.push("B aborted");
          },
        };
      },
    };
    const transport: ProjectBrowserTransport = {
      cachedAssetCount: 0,
      cachedAssetBytes: 0,
      programGateway: () => {
        throw new Error("no program gateway in this test");
      },
      invocationFor: () => {
        throw new Error("not used");
      },
      queryFor: () => {
        throw new Error("not used");
      },
      async readImmutableAsset() {
        return new Uint8Array();
      },
      async openEvents() {
        throw new Error("not used");
      },
      async requestSnapshot() {
        throw new Error("not used");
      },
      async postClientState(request) {
        trace.push(`installed ${request.versionId}`);
        return {
          revision: 1,
          kind: "installed-eligible",
          cursor: request.cursor,
          projectId: request.projectId,
          versionId: request.versionId,
        };
      },
      beginUiTransition() {
        closed = true;
        trace.push("gate closed");
        return {
          async drainHostOutcomes() {
            trace.push("host drained");
            return true;
          },
          commitInstalledRelease(advance) {
            advance();
            closed = false;
            trace.push("gate opened");
          },
          abort() {
            closed = false;
            trace.push("gate aborted");
          },
        };
      },
      async openUiFrames() {
        return new Response(
          new Blob([
            frames(false, {
              imageId: imageB,
              versionId: releaseB.versionId,
              cursor: cursorB,
            }) as BlobPart,
          ]),
          { headers: { "x-karst-ui-delivery-id": deliveryId } },
        );
      },
      async settleUiDelivery(request) {
        trace.push(`settled ${request.outcome}`);
        await settlement;
      },
    };
    const client = createProjectBrowserClient({
      transport,
      installer,
      fence: { setFenced() {} },
      bounds: {
        sseMaxEventBytes: 10_000,
        sseMaxFieldBytes: 10_000,
        immutableCacheEntries: 1,
        immutableCacheBytes: 10_000,
        immutableAssetBytes: 10_000,
      },
      browserClientId: clientId,
      route: { pathname: "/", search: "" },
    });
    expect(await client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release })).toBe(
      "installed",
    );
    const installing = client.installSnapshot({
      revision: 1,
      kind: "snapshot",
      cursor: cursorB,
      release: releaseB,
    });
    await vi.waitFor(() => expect(trace).toContain("settled complete"));
    expect(closed).toBe(true);
    expect(mountedRelease.versionId).toBe(versionId);
    finishSettlement();
    expect(await installing).toBe("installed");
    expect(closed).toBe(false);
    expect(trace).toEqual([
      `installed ${versionId}`,
      "gate closed",
      "host drained",
      "B prepared",
      "B image bound",
      "B record",
      "settled complete",
      "B bindings",
      "gate opened",
      `installed ${releaseB.versionId}`,
    ]);
    expect(client.activeRelease?.versionId).toBe(releaseB.versionId);
    expect(client.activeCursor).toEqual(cursorB);
    expect(client.lastEventId).toBe("pbe1.host.2");
  });
});

// B's reveal is announced to live program mounts with B's client
// image (what the island's reveal passes to program bindings, never the delivery's host image) once
// B's host image is bound. Nothing waits for them.
describe("promotion announces B to live program mounts", () => {
  it("announces B's bound image between binding B and settling it, without waiting", async () => {
    const imageB = digest("image-B");
    const releaseB = {
      ...release,
      versionId: digest("version-B"),
      publicationRef: `pp1_b3:${"5".repeat(32)}` as const,
    };
    const cursorB = { epoch: "host", seq: 2 };
    let installed = false;
    let mountedImage = imageId;
    let mountedRelease: ProjectBrowserReleaseV1 = release;
    const trace: string[] = [];
    const installer: TransactionalProjectReleaseInstaller = {
      async prepare() {
        return {
          commit() {
            installed = true;
            return { outcome: "committed" as const };
          },
          abort() {},
        };
      },
      async prepareFresh() {
        throw new Error("not used");
      },
      discardPoisoned() {},
      mountedUi: () =>
        installed
          ? {
              plan,
              planDigest,
              nativeDataDigest,
              clientModuleSet,
              frameHost: {},
              release: mountedRelease,
              root: {} as HTMLElement,
              imageId: mountedImage,
              async applyFrameRecords(records) {
                for await (const _record of records) trace.push("B record");
              },
            }
          : undefined,
      async prepareUiSuccessor(target) {
        trace.push("B prepared");
        return {
          plan,
          planDigest,
          nativeDataDigest,
          clientModuleSet,
          modules: [],
          release: target,
          predecessorImageId: imageId,
          clientImageId: clientImageB,
          bindServerImage() {
            trace.push("B image bound");
          },
          commit() {
            trace.push("B bindings");
            mountedImage = imageB;
            mountedRelease = target;
          },
          abort() {
            trace.push("B aborted");
          },
        };
      },
    };
    const transport: ProjectBrowserTransport = {
      cachedAssetCount: 0,
      cachedAssetBytes: 0,
      programGateway: () => {
        throw new Error("no program gateway in this test");
      },
      invocationFor: () => {
        throw new Error("not used");
      },
      queryFor: () => {
        throw new Error("not used");
      },
      async readImmutableAsset() {
        return new Uint8Array();
      },
      async openEvents() {
        throw new Error("not used");
      },
      async requestSnapshot() {
        throw new Error("not used");
      },
      async postClientState(request) {
        return {
          revision: 1,
          kind: "installed-eligible",
          cursor: request.cursor,
          projectId: request.projectId,
          versionId: request.versionId,
        };
      },
      beginUiTransition() {
        return {
          async drainHostOutcomes() {
            return true;
          },
          commitInstalledRelease(advance) {
            advance();
            trace.push("gate opened");
          },
          abort() {
            trace.push("gate aborted");
          },
        };
      },
      async openUiFrames() {
        return new Response(
          new Blob([
            frames(false, {
              imageId: imageB,
              versionId: releaseB.versionId,
              cursor: cursorB,
            }) as BlobPart,
          ]),
          { headers: { "x-karst-ui-delivery-id": deliveryId } },
        );
      },
      async settleUiDelivery(request) {
        trace.push(`settled ${request.outcome}`);
      },
    };
    const client = createProjectBrowserClient({
      transport,
      installer,
      fence: { setFenced() {} },
      bounds: {
        sseMaxEventBytes: 10_000,
        sseMaxFieldBytes: 10_000,
        immutableCacheEntries: 1,
        immutableCacheBytes: 10_000,
        immutableAssetBytes: 10_000,
      },
      browserClientId: clientId,
      route: { pathname: "/", search: "" },
      announceReveal(successor, successorClientImageId) {
        trace.push(`announced ${successor.versionId} ${successorClientImageId}`);
      },
    });
    expect(await client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release })).toBe(
      "installed",
    );
    expect(
      await client.installSnapshot({
        revision: 1,
        kind: "snapshot",
        cursor: cursorB,
        release: releaseB,
      }),
    ).toBe("installed");
    expect(trace).toEqual([
      "B prepared",
      "B image bound",
      `announced ${releaseB.versionId} ${clientImageB}`,
      "B record",
      "settled complete",
      "B bindings",
      "gate opened",
    ]);
  });
});

describe("navigation and route-receipt transport", () => {
  const url = { pathname: "/projects/8", search: "" };
  const accepted = {
    revision: 1,
    kind: "navigation-accepted",
    epoch: 3,
    releaseImageId: imageId,
    versionId,
    clientScopeEpoch: `cse1_${digest("scope")}`,
    route: { ...url, routeId: "entry" },
    levels: [{ routeId: "entry", frameId: uiRouteLevelFrameIdV1("entry"), params: {} }],
    adopted: [],
  };
  const transportAnswering = (status: number, body: unknown) => {
    const requests: Array<{ path: string; body: unknown }> = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        path: new URL(String(input as string | URL), "http://127.0.0.1:4987").pathname,
        body: JSON.parse(init?.body as string),
      });
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof globalThis.fetch;
    const transport = createProjectBrowserTransport({
      bootstrap: {
        revision: 2,
        browserOrigin: "http://127.0.0.1:4987",
        browserClientId: clientId,
        paths: PROJECT_BROWSER_PATHS_V1,
        bounds: {
          sseMaxEventBytes: 10_000,
          sseMaxFieldBytes: 10_000,
          immutableCacheEntries: 1,
          immutableCacheBytes: 10_000,
          immutableAssetBytes: 10_000,
        },
      },
      fetch,
    });
    return { transport, requests };
  };
  const intent = {
    revision: 1 as const,
    kind: "navigation-intent" as const,
    epoch: 3,
    url,
    adopt: [],
  };
  const receipt = {
    revision: 1 as const,
    kind: "route-receipt" as const,
    epoch: 3,
    url,
    releaseImageId: imageId,
    deliveries: [deliveryId],
  };

  it("reloads the document on KST_PAGE_USER_CHANGED and leaves every other refusal to its caller", async () => {
    const send = (status: number, body: unknown, onUiUserChanged: () => boolean) =>
      createProjectBrowserTransport({
        bootstrap: {
          revision: 2,
          browserOrigin: "http://127.0.0.1:4987",
          browserClientId: clientId,
          paths: PROJECT_BROWSER_PATHS_V1,
          bounds: {
            sseMaxEventBytes: 10_000,
            sseMaxFieldBytes: 10_000,
            immutableCacheEntries: 1,
            immutableCacheBytes: 10_000,
            immutableAssetBytes: 10_000,
          },
        },
        fetch: (async () =>
          new Response(JSON.stringify(body), {
            status,
            headers: { "content-type": "application/json" },
          })) as unknown as typeof globalThis.fetch,
        onUiUserChanged,
        reloadSettleMs: 1_000,
      }).navigateUi!(intent, release);
    const changed = { revision: 1, kind: "reload-required", code: "KST_PAGE_USER_CHANGED" };

    vi.useFakeTimers();
    try {
      const reload = vi.fn(() => true);
      const settled = vi.fn();
      void send(409, changed, reload).then(settled, settled);
      await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      // The document is going away: the caller does not report the refusal as a fault.
      expect(settled).not.toHaveBeenCalled();
      // A cancelled reload (an authored `beforeunload` guard) must not wedge the caller's queue.
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
    } finally {
      vi.useRealTimers();
    }

    // Abandoning the request ends its wait at once.
    const abort = new AbortController();
    const abandoned = createProjectBrowserTransport({
      bootstrap: {
        revision: 2,
        browserOrigin: "http://127.0.0.1:4987",
        browserClientId: clientId,
        paths: PROJECT_BROWSER_PATHS_V1,
        bounds: {
          sseMaxEventBytes: 10_000,
          sseMaxFieldBytes: 10_000,
          immutableCacheEntries: 1,
          immutableCacheBytes: 10_000,
          immutableAssetBytes: 10_000,
        },
      },
      fetch: (async () =>
        new Response(JSON.stringify(changed), {
          status: 409,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof globalThis.fetch,
      onUiUserChanged: () => true,
      reloadSettleMs: 600_000,
    }).openUiFrames!({ revision: 1, kind: "refresh" }, release, abort.signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    abort.abort();
    expect((await abandoned).status).toBe(409);

    // A reload that could not start (unsaved input) leaves the refusal visible to its caller.
    const blocked = vi.fn(() => false);
    await expect(send(409, changed, blocked)).rejects.toThrow();
    expect(blocked).toHaveBeenCalledTimes(1);

    const untouched = vi.fn(() => true);
    await expect(
      send(
        409,
        { revision: 1, kind: "navigation-refused", epoch: 3, reason: "unmatched" },
        untouched,
      ),
    ).resolves.toMatchObject({ kind: "navigation-refused" });
    expect(untouched).not.toHaveBeenCalled();
  });

  it("reads a KST_PAGE_USER_CHANGED only while the exchange states an attempt; later it is the page's own 409", async () => {
    const onUiUserChanged = vi.fn(() => false);
    const authored = vi.fn(
      async () =>
        new Response(JSON.stringify({ code: "KST_PAGE_USER_CHANGED" }), {
          status: 409,
          headers: { "content-type": "application/json" },
        }),
    );
    const transport = createProjectBrowserTransport({
      bootstrap: {
        revision: 2,
        browserOrigin: "http://127.0.0.1:4987",
        browserClientId: clientId,
        paths: PROJECT_BROWSER_PATHS_V1,
        bounds: {
          sseMaxEventBytes: 10_000,
          sseMaxFieldBytes: 10_000,
          immutableCacheEntries: 1,
          immutableCacheBytes: 10_000,
          immutableAssetBytes: 10_000,
        },
      },
      fetch: authored as unknown as typeof globalThis.fetch,
      attempt: { attemptId: `pba1_${"a".repeat(32)}`, onRefused: () => undefined },
      onUiUserChanged,
    });
    const exchange = (): Promise<unknown> =>
      transport.postDiagnostic!(release, {
        code: "KST_PIN_SET_FULL",
        fault: "system",
        message: "m",
        params: {},
        repairId: "",
      }).catch(() => undefined);
    await exchange();
    expect(onUiUserChanged).toHaveBeenCalledTimes(1);
    transport.endAttempt!();
    await exchange();
    expect(authored).toHaveBeenCalledTimes(2);
    expect(onUiUserChanged).toHaveBeenCalledTimes(1);
  });

  it("posts the intent and reads an admission (200) or a refusal (409) for the same epoch", async () => {
    const admitted = transportAnswering(200, accepted);
    await expect(admitted.transport.navigateUi!(intent, release)).resolves.toMatchObject({
      kind: "navigation-accepted",
      epoch: 3,
    });
    expect(admitted.requests).toEqual([{ path: "/__karst/ui/navigate", body: intent }]);
    const refused = transportAnswering(409, {
      revision: 1,
      kind: "navigation-refused",
      epoch: 3,
      reason: "unmatched",
    });
    await expect(refused.transport.navigateUi!(intent, release)).resolves.toMatchObject({
      kind: "navigation-refused",
    });
    for (const [status, body] of [
      [409, accepted],
      [200, { revision: 1, kind: "navigation-refused", epoch: 3, reason: "unmatched" }],
      [200, { ...accepted, epoch: 4 }],
    ] as const) {
      await expect(
        transportAnswering(status, body).transport.navigateUi!(intent, release),
      ).rejects.toThrow(/invalid/);
    }
    await expect(
      transportAnswering(500, {}).transport.navigateUi!(intent, release),
    ).rejects.toThrow(/HTTP 500/);
  });

  it("posts only the promotion epoch and validates the exact discard result", async () => {
    const discarded = { revision: 1, kind: "promotion-discarded", epoch: 3 };
    const ok = transportAnswering(200, discarded);
    await expect(ok.transport.discardUiPromotion!(3, release)).resolves.toEqual(discarded);
    expect(ok.requests).toEqual([
      {
        path: "/__karst/ui/discard-promotion",
        body: { revision: 1, kind: "discard-promotion", epoch: 3 },
      },
    ]);
    const refused = {
      revision: 1,
      kind: "promotion-discard-refused",
      epoch: 3,
      reason: "superseded",
    };
    await expect(
      transportAnswering(409, refused).transport.discardUiPromotion!(3, release),
    ).resolves.toEqual(refused);
    for (const [status, body] of [
      [200, refused],
      [409, discarded],
      [200, { ...discarded, epoch: 4 }],
      [200, { ...discarded, releaseImageId: imageId }],
      [409, { ...refused, reason: "unsupported" }],
    ] as const) {
      await expect(
        transportAnswering(status, body).transport.discardUiPromotion!(3, release),
      ).rejects.toThrow();
    }
    await expect(
      transportAnswering(500, {}).transport.discardUiPromotion!(3, release),
    ).rejects.toThrow(/HTTP 500/);
  });

  it("posts the route receipt and reads a confirmation (200) or a refusal (409)", async () => {
    const confirmed = {
      revision: 1,
      kind: "route-confirmed",
      epoch: 3,
      route: { url, releaseImageId: imageId, versionId },
    };
    const ok = transportAnswering(200, confirmed);
    await expect(ok.transport.receiptUi!(receipt, release)).resolves.toEqual(confirmed);
    expect(ok.requests).toEqual([{ path: "/__karst/ui/route-receipt", body: receipt }]);
    const refused = { revision: 1, kind: "route-receipt-refused", epoch: 3, reason: "incomplete" };
    await expect(
      transportAnswering(409, refused).transport.receiptUi!(receipt, release),
    ).resolves.toEqual(refused);
    await expect(
      transportAnswering(200, refused).transport.receiptUi!(receipt, release),
    ).rejects.toThrow(/invalid/);
  });
});

describe("levelled promotion through the browser client", () => {
  const imageB = digest("image-B");
  const releaseB: ProjectBrowserReleaseV1 = {
    ...release,
    versionId: digest("version-B"),
    publicationRef: `pp1_b3:${"5".repeat(32)}`,
  };
  const cursorB = { epoch: "host", seq: 2 };
  type Promote = NonNullable<
    Parameters<typeof createProjectBrowserClient>[0]["navigation"]
  >["promote"];

  function levelled(
    promote: (request: Parameters<Promote>[0], trace: string[]) => ReturnType<Promote>,
    drain: Promise<boolean> = Promise.resolve(true),
    prepared: Promise<void> = Promise.resolve(),
    announceReveal?: Parameters<typeof createProjectBrowserClient>[0]["announceReveal"],
  ) {
    let installed = false;
    let mountedImage = imageId;
    const trace: string[] = [];
    const diagnostics: string[] = [];
    const installer: TransactionalProjectReleaseInstaller = {
      async prepare() {
        return {
          commit() {
            installed = true;
            return { outcome: "committed" as const };
          },
          abort() {},
        };
      },
      async prepareFresh() {
        throw new Error("not used");
      },
      discardPoisoned() {},
      mountedUi: () =>
        installed
          ? {
              plan,
              planDigest,
              nativeDataDigest,
              clientModuleSet,
              frameHost: {},
              release,
              root: {} as HTMLElement,
              imageId: mountedImage,
              async applyFrameRecords() {
                throw new Error("a levelled document has no root Frame");
              },
            }
          : undefined,
      async prepareUiSuccessor(target) {
        await prepared;
        trace.push("B prepared");
        return {
          plan,
          planDigest,
          nativeDataDigest,
          clientModuleSet,
          modules: [],
          release: target,
          predecessorImageId: imageId,
          clientImageId: clientImageB,
          bindServerImage(issued) {
            trace.push(`B bound ${issued === imageB ? "B" : issued}`);
          },
          commit() {
            trace.push("B bindings");
            mountedImage = imageB;
          },
          abort() {
            trace.push("B aborted");
          },
        };
      },
    };
    const transport: ProjectBrowserTransport = {
      cachedAssetCount: 0,
      cachedAssetBytes: 0,
      programGateway: () => {
        throw new Error("no program gateway in this test");
      },
      invocationFor: () => {
        throw new Error("not used");
      },
      queryFor: () => {
        throw new Error("not used");
      },
      async readImmutableAsset() {
        return new Uint8Array();
      },
      async openEvents() {
        throw new Error("not used");
      },
      async requestSnapshot() {
        throw new Error("not used");
      },
      async postClientState(request) {
        trace.push(`${request.kind} ${request.versionId === versionId ? "A" : "B"}`);
        return {
          revision: 1,
          kind: "installed-eligible",
          cursor: request.cursor,
          projectId: request.projectId,
          versionId: request.versionId,
        };
      },
      beginUiTransition() {
        trace.push("gate closed");
        return {
          async drainHostOutcomes() {
            const drained = await drain;
            trace.push(`host drained ${drained}`);
            return drained;
          },
          commitInstalledRelease(advance) {
            advance();
            trace.push("gate opened");
          },
          abort() {
            trace.push("gate aborted");
          },
        };
      },
      async openUiFrames() {
        throw new Error("levels stream through the coordinator");
      },
      async settleUiDelivery() {},
      async postDiagnostic(_release, diagnostic) {
        diagnostics.push(diagnostic.code);
      },
    };
    const navigation = {
      active: true,
      promote: (request: Parameters<Promote>[0]) => promote(request, trace),
    };
    let reloads = 0;
    const client = createProjectBrowserClient({
      transport,
      installer,
      fence: { setFenced() {} },
      bounds: {
        sseMaxEventBytes: 10_000,
        sseMaxFieldBytes: 10_000,
        immutableCacheEntries: 1,
        immutableCacheBytes: 10_000,
        immutableAssetBytes: 10_000,
      },
      browserClientId: clientId,
      route: { pathname: "/", search: "" },
      navigation: navigation as never,
      reloadDocument: () => {
        reloads++;
      },
      ...(announceReveal === undefined ? {} : { announceReveal }),
    });
    return {
      client,
      trace,
      diagnostics,
      get reloads() {
        return reloads;
      },
    };
  }

  it("keeps the island gate, drain and staged bindings, and commits B's release and cursor only at the coordinator's commit", async () => {
    const run = levelled(async (request, trace) => {
      expect(request.release).toEqual(releaseB);
      expect(request.cursor).toEqual(cursorB);
      const stage = await request.stage(new AbortController().signal);
      if (typeof stage !== "object") throw new Error(`unexpected ${stage}`);
      stage.bindServerImage(imageB);
      trace.push("B levels confirmed");
      stage.commit();
      return "committed";
    });
    expect(
      await run.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    expect(
      await run.client.installSnapshot({
        revision: 1,
        kind: "snapshot",
        cursor: cursorB,
        release: releaseB,
      }),
    ).toBe("installed");
    expect(run.trace).toEqual([
      "installed A",
      "gate closed",
      "host drained true",
      "B prepared",
      "B bound B",
      "B levels confirmed",
      "B bindings",
      "gate opened",
      "installed B",
    ]);
    expect(run.client.activeRelease?.versionId).toBe(releaseB.versionId);
    expect(run.client.activeCursor).toEqual(cursorB);
    expect(run.client.lastEventId).toBe("pbe1.host.2");
  });

  // B's reveal is announced once B's host image is bound; the receipt never waits.
  it("announces B's client image to live program mounts once B's host image is bound", async () => {
    let trace!: string[];
    const run = levelled(
      async (request, runTrace) => {
        trace = runTrace;
        const stage = await request.stage(new AbortController().signal);
        if (typeof stage !== "object") throw new Error(`unexpected ${stage}`);
        stage.bindServerImage(imageB);
        runTrace.push("receipt");
        stage.commit();
        return "committed";
      },
      undefined,
      undefined,
      (successor, image) => {
        trace.push(
          `announced ${successor.versionId === releaseB.versionId ? "B" : "A"} ${image === clientImageB ? "clientImageB" : image}`,
        );
      },
    );
    expect(
      await run.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    expect(
      await run.client.installSnapshot({
        revision: 1,
        kind: "snapshot",
        cursor: cursorB,
        release: releaseB,
      }),
    ).toBe("installed");
    expect(run.trace).toEqual([
      "installed A",
      "gate closed",
      "host drained true",
      "B prepared",
      "B bound B",
      "announced B clientImageB",
      "receipt",
      "B bindings",
      "gate opened",
      "installed B",
    ]);
  });

  it("a route intent preempting the drain reopens A at once; a refusal before application holds B on A", async () => {
    let release_!: (value: boolean) => void;
    const drain = new Promise<boolean>((resolve) => {
      release_ = resolve;
    });
    const preempted = levelled(async (request) => {
      const controller = new AbortController();
      const staging = request.stage(controller.signal);
      controller.abort();
      await expect(staging).rejects.toThrow(/preempted/);
      release_(true);
      return "superseded";
    }, drain);
    expect(
      await preempted.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    expect(
      await preempted.client.installSnapshot({
        revision: 1,
        kind: "snapshot",
        cursor: cursorB,
        release: releaseB,
      }),
    ).toBe("stale");
    // The stage returned before the drain answered; the late drain stages nothing.
    expect(preempted.trace).toEqual([
      "installed A",
      "gate closed",
      "gate aborted",
      "host drained true",
    ]);
    expect(preempted.client.activeRelease?.versionId).toBe(versionId);

    // Preempted while B is being staged: A's gate reopens at once, the late B is aborted.
    let staged_!: () => void;
    const staging = new Promise<void>((resolve) => {
      staged_ = resolve;
    });
    const midStage = levelled(
      async (request, trace) => {
        const controller = new AbortController();
        const stage = request.stage(controller.signal);
        await vi.waitFor(() => expect(trace).toContain("host drained true"));
        controller.abort();
        await expect(stage).rejects.toThrow(/preempted/);
        trace.push("stage rejected");
        staged_();
        await vi.waitFor(() => expect(trace).toContain("B aborted"));
        return "superseded";
      },
      Promise.resolve(true),
      staging,
    );
    expect(
      await midStage.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    expect(
      await midStage.client.installSnapshot({
        revision: 1,
        kind: "snapshot",
        cursor: cursorB,
        release: releaseB,
      }),
    ).toBe("stale");
    expect(midStage.trace).toEqual([
      "installed A",
      "gate closed",
      "host drained true",
      "gate aborted",
      "stage rejected",
      "B prepared",
      "B aborted",
    ]);
    expect(midStage.client.activeRelease?.versionId).toBe(versionId);

    const retained = levelled(async (request) => {
      const stage = await request.stage(new AbortController().signal);
      if (typeof stage === "object") stage.abort();
      return "retained";
    });
    expect(
      await retained.client.installSnapshot({ revision: 1, kind: "snapshot", cursor, release }),
    ).toBe("installed");
    expect(
      await retained.client.installSnapshot({
        revision: 1,
        kind: "snapshot",
        cursor: cursorB,
        release: releaseB,
      }),
    ).toBe("held");
    expect(retained.trace).toEqual([
      "installed A",
      "gate closed",
      "host drained true",
      "B prepared",
      "B aborted",
      "gate aborted",
      "held B",
    ]);
    expect(retained.diagnostics).toEqual(["KST_UI_DELIVERY_REFUSED_BEFORE_APPLY"]);
    expect(retained.client.activeRelease?.versionId).toBe(versionId);
    expect(retained.reloads).toBe(0);
  });
});

describe("levelled exact recovery and handoff transport", () => {
  const answering = (body: unknown, status = 200) => {
    const requests: unknown[] = [];
    const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      requests.push(JSON.parse(init?.body as string));
      return new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
        headers: {
          "content-type": "application/json",
          "x-karst-project-id": release.projectId,
          "x-karst-version-id": release.versionId,
          "x-karst-publication-ref": release.publicationRef,
        },
      });
    }) as unknown as typeof globalThis.fetch;
    const transport = createProjectBrowserTransport({
      bootstrap: {
        revision: 2,
        browserOrigin: "http://127.0.0.1:4987",
        browserClientId: clientId,
        paths: PROJECT_BROWSER_PATHS_V1,
        bounds: {
          sseMaxEventBytes: 10_000,
          sseMaxFieldBytes: 10_000,
          immutableCacheEntries: 1,
          immutableCacheBytes: 10_000,
          immutableAssetBytes: 10_000,
        },
      },
      fetch,
    });
    return { transport, requests };
  };
  const reserved = {
    revision: 1,
    kind: "reload-target-reserved",
    reloadTargetId: `pba1_${"6".repeat(32)}`,
    cursor,
    release,
    url: { pathname: "/projects/7", search: "?tab=1" },
  };

  it("reads the host-selected URL from the recovery and handoff reservations and refuses one without it", async () => {
    const recovery = answering({ ...reserved, deliveryId });
    await expect(
      recovery.transport.recoverUiDelivery!({ revision: 1, kind: "recover", deliveryId }, release),
    ).resolves.toEqual({ url: reserved.url });
    expect(recovery.requests).toEqual([{ revision: 1, kind: "recover", deliveryId }]);
    const handoff = answering(reserved);
    await expect(
      handoff.transport.handoffUi!({ pathname: "/projects/8", search: "" }, release),
    ).resolves.toEqual({ url: reserved.url });
    expect(handoff.requests).toEqual([
      { revision: 1, kind: "handoff", url: { pathname: "/projects/8", search: "" } },
    ]);
    const { url: _url, ...urlless } = reserved;
    await expect(
      answering({ ...urlless, deliveryId }).transport.recoverUiDelivery!(
        { revision: 1, kind: "recover", deliveryId },
        release,
      ),
    ).rejects.toThrow(/invalid/);
    await expect(
      answering(urlless).transport.handoffUi!({ pathname: "/", search: "" }, release),
    ).rejects.toThrow(/invalid/);
    await expect(
      answering({ ...reserved, url: { pathname: "relative", search: "" } }).transport.handoffUi!(
        { pathname: "/", search: "" },
        release,
      ),
    ).rejects.toThrow();
  });

  it("recovers an accepted epoch without an issued delivery and checks the echoed selector exactly", async () => {
    const request = { revision: 1, kind: "recover", epoch: 3 } as const;
    const recovery = answering({ ...reserved, epoch: 3 });
    await expect(recovery.transport.recoverUiDelivery!(request, release)).resolves.toEqual({
      url: reserved.url,
    });
    expect(recovery.requests).toEqual([request]);
    for (const selector of [{ epoch: 4 }, { deliveryId }, { epoch: 3, deliveryId }]) {
      await expect(
        answering({ ...reserved, ...selector }).transport.recoverUiDelivery!(request, release),
      ).rejects.toThrow(/invalid/);
    }
    const delivered = { revision: 1, kind: "recover", deliveryId } as const;
    for (const selector of [
      { epoch: 3 },
      { deliveryId: `udd1_${"8".repeat(32)}` },
      { deliveryId, epoch: 3 },
    ]) {
      await expect(
        answering({ ...reserved, ...selector }).transport.recoverUiDelivery!(delivered, release),
      ).rejects.toThrow(/invalid/);
    }
  });

  it("accepts only one canonical recovery selector and never a browser-selected recovery target", () => {
    const epoch = { revision: 1, kind: "recover", epoch: 3 };
    const delivered = { revision: 1, kind: "recover", deliveryId };
    expect(ownProjectUiRecoverRequestV1(epoch)).toEqual(epoch);
    expect(ownProjectUiRecoverRequestV1(delivered)).toEqual(delivered);
    for (const invalid of [
      null,
      [],
      { revision: 1, kind: "recover" },
      { ...epoch, deliveryId },
      { ...epoch, epoch: 0 },
      { ...epoch, epoch: -1 },
      { ...epoch, epoch: 1.5 },
      { ...epoch, epoch: Number.MAX_SAFE_INTEGER + 1 },
      { ...epoch, epoch: "3" },
      { ...epoch, url: reserved.url },
      { ...epoch, revision: 2 },
      { ...epoch, kind: "handoff" },
      { ...delivered, deliveryId: "unissued" },
      { ...delivered, releaseImageId: imageId },
    ]) {
      expect(() => ownProjectUiRecoverRequestV1(invalid)).toThrow(TypeError);
    }
  });

  it("a refused reservation carries the gateway's KST_RELOAD_TARGET_UNAVAILABLE reason; an uncoded failure is host-unavailable", async () => {
    const refusal = {
      revision: 1,
      kind: "bootstrap-refused",
      diagnostic: {
        code: "KST_RELOAD_TARGET_UNAVAILABLE",
        fault: "system",
        repairId: "reload-current-release",
        params: { reason: "selection-moved" },
      },
    };
    const reasonOf = async (attempt: Promise<unknown>) => {
      const error = await attempt.then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ProjectUiRecoveryUnavailableErrorV1);
      return uiRecoveryUnavailableDiagnosticV1(error);
    };
    expect(
      await reasonOf(
        answering(refusal, 409).transport.recoverUiDelivery!(
          { revision: 1, kind: "recover", deliveryId },
          release,
        ),
      ),
    ).toEqual({
      code: "KST_RELOAD_TARGET_UNAVAILABLE",
      fault: "system",
      repairId: "reload-current-release",
      message: "Exact UI recovery is unavailable",
      params: { reason: "selection-moved" },
    });
    expect(
      (
        await reasonOf(
          answering(refusal, 409).transport.handoffUi!({ pathname: "/", search: "" }, release),
        )
      ).params,
    ).toEqual({ reason: "selection-moved" });
    expect(
      (
        await reasonOf(
          answering("project-ui-recovery-invalid", 400).transport.recoverUiDelivery!(
            { revision: 1, kind: "recover", deliveryId },
            release,
          ),
        )
      ).params,
    ).toEqual({ reason: "host-unavailable" });
    expect(uiRecoveryUnavailableDiagnosticV1(new TypeError("missing")).params).toEqual({
      reason: "host-unavailable",
    });
  });
});
