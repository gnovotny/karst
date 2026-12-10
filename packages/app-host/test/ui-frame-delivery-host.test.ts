import { afterEach, describe, expect, test, vi } from "vitest";

import {
  UI_DELIVERY_BOUNDS_V1,
  UI_NATIVE_FRAME_ROOT_ID_V1,
  UI_NAVIGATION_LEVEL_ISSUES_PER_EPOCH_V1,
  UiDeliveryTranscriptV1,
  checkUiNavigationOpenV1,
  uiRouteLevelFrameAddressV1,
  type UiDeliveryFrameV1,
  type UiDeliveryOpenV1,
  type UiNavigationAdmissionV1,
  type UiRouteLevelTargetV1,
} from "@karst/atlas";

import { assertedSessionOf, verifiedAssertionUser, type CtxMe } from "../src/me-stage.js";
import { selectedArtifactExecutionSlotOf } from "../src/selected-artifact-admission.js";
import type { PinnedVersion } from "../src/serving-state.js";
import { UiBootstrapLease } from "../src/ui-bootstrap-lease.js";
import type { UiBootstrapHost } from "../src/ui-bootstrap.js";
import { uiBootstrapReloadTargetUnavailable } from "../src/ui-bootstrap-protocol.js";
import {
  UI_DELIVERY_HOST_PATHS_V1,
  UI_DELIVERY_HOST_PROOF_REQUEST_BYTES_V1,
} from "../src/ui-delivery-host-protocol.js";
import { UiFrameDeliveryHost } from "../src/ui-frame-delivery.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import { createUiRenderWorkerPortV1 } from "../src/ui-render-worker-port.js";
import type {
  UiFrameRefreshRequestV1,
  UiFrameRefreshResultV1,
  UiFrameRenderPortV1,
} from "../src/ui-render-port.js";
import {
  openUiImage,
  type OpenedUiImage,
  UI_RENDER_TENANT,
  uiArtifactCache,
} from "./ui-render-worker-support.js";
import { hostRequestOf } from "../src/http-exchange.js";
import { HostResponseDouble } from "./fixtures/host-response-double.js";

const opened: OpenedUiImage[] = [];

/** Equal sources compile once per file; every open still publishes, admits and activates its own image. */
const artifactFor = uiArtifactCache();

async function openImage(
  ...[sources, options = {}]: Parameters<typeof openUiImage>
): Promise<OpenedUiImage> {
  const artifact = await artifactFor(sources, options.s4 === true, options.helmRoot === true);
  return openUiImage(sources, { ...options, artifact });
}

function retainOutcome(
  host: UiFrameDeliveryHost,
  mountId: string,
  imageId: string,
  invocationId: string,
  owner: { sessionId: string; incarnation: number },
  token?: string,
): void {
  const begun = host.beginMountedOperation(mountId, imageId, token);
  expect(begun.kind).toBe("begun");
  if (begun.kind !== "begun") return;
  if (token !== undefined) expect(begun.accepted(token, owner)).toBe(true);
  expect(begun.terminal(invocationId, true)).toBe(true);
  begun.release();
}
afterEach(async () => {
  vi.useRealTimers();
  for (const image of opened.splice(0)) await image.close();
});

describe("host-issued whole-root Frame delivery", () => {
  test("bounds proof-carrying issue and navigate bodies by the proof's pair limit, every other route by 16 KiB", async () => {
    // No mount is attached: an admitted request is parsed and answered 200 with a coded refusal.
    const host = new UiFrameDeliveryHost({} as never);
    const post = async (kind: keyof typeof UI_DELIVERY_HOST_PATHS_V1, body: string) => {
      const req = hostRequestOf(
        new Request(`http://127.0.0.1${UI_DELIVERY_HOST_PATHS_V1[kind]}`, { method: "POST", body }),
      );
      const res = new HostResponseDouble();
      await host.handle(req, res, true);
      return {
        status: res.statusCode,
        answer: JSON.parse(res.chunks.join("")) as Record<string, unknown>,
      };
    };
    const mountId = `udm1_${"7".repeat(32)}`;
    const ref = (n: number) => ({
      container: { kind: "module", modulePath: `src/pages/s${String(n % 9)}/p${String(n)}.tsx` },
      siteId: `s${String(n)}`,
    });
    const proof = {
      previousRosterId: `b3:${"1".repeat(32)}`,
      nextRosterId: `b3:${"2".repeat(32)}`,
      correspondingServerSites: Array.from({ length: 200 }, (_, n) => ({
        previous: ref(n),
        next: ref(n),
      })),
      stylesheetEqual: true,
    };
    const cursor = { epoch: "epoch-1", seq: 2 };
    const issue = JSON.stringify({
      revision: 1,
      kind: "issue",
      mountId,
      trigger: {
        kind: "promotion",
        versionId: `b3:${"3".repeat(32)}`,
        cursor,
        promotionProof: proof,
      },
    });
    const navigate = JSON.stringify({
      revision: 1,
      kind: "navigate",
      mountId,
      intent: {
        revision: 1,
        kind: "navigation-intent",
        epoch: 1,
        url: { pathname: "/", search: "" },
        adopt: [],
        promotion: cursor,
      },
      promotion: { versionId: `b3:${"3".repeat(32)}`, cursor, promotionProof: proof },
    });
    expect(Buffer.byteLength(issue)).toBeGreaterThan(UI_DELIVERY_BOUNDS_V1.requestBytes);
    expect(await post("issue", issue)).toEqual({
      status: 200,
      answer: { revision: 1, kind: "refused", reason: "mount-retired" },
    });
    expect(await post("navigate", navigate)).toEqual({
      status: 200,
      answer: { revision: 1, kind: "navigation-refused", epoch: 1, reason: "image-unavailable" },
    });
    // Past its own bound a proof-carrying request is refused like any malformed one.
    expect(
      await post("issue", issue.padEnd(UI_DELIVERY_HOST_PROOF_REQUEST_BYTES_V1 + 1, " ")),
    ).toEqual({ status: 400, answer: { ok: false, code: "ui-delivery-request-invalid" } });
    // Requests that carry only browser-originated fields keep the browser bound.
    const settle = JSON.stringify({
      revision: 1,
      kind: "settle",
      deliveryId: `udd1_${"8".repeat(32)}`,
      outcome: "released",
    });
    expect((await post("settle", settle)).status).toBe(200);
    expect(
      await post("settle", settle.padEnd(UI_DELIVERY_BOUNDS_V1.requestBytes + 1, " ")),
    ).toEqual({ status: 400, answer: { ok: false, code: "ui-delivery-request-invalid" } });
  });

  test("a mount's user stays captured while its session follows each request of that user", async () => {
    const signer = createUserAssertionSigner("frame-delivery-session");
    const verifier = createUserAssertionVerifier(signer.verification);
    const asUser = (sub: string, sid: string): CtxMe =>
      verifiedAssertionUser(
        signer.mint(
          { sub, sid, name: sub, email: `${sub}@example.test`, platformRole: null, roles: [] },
          Date.now(),
        ),
        verifier,
        Date.now(),
      )!;
    const image = await openImage(
      [
        {
          path: "app/main.tsx",
          source: "export default function App() { return <main>server-owned</main>; }",
        },
      ],
      { s4: true },
    );
    opened.push(image);
    const artifact = selectedArtifactExecutionSlotOf(image.selected)!.artifact;
    const pin = (): PinnedVersion => ({
      v: artifact.v,
      releaseImageId: image.imageId,
      artifact,
      selected: image.selected,
      release: () => undefined,
    });
    const attemptId = `pba1_${"a".repeat(32)}` as const;
    const created = UiBootstrapLease.create({
      attemptId,
      versionId: artifact.v,
      ordinal: 1,
      pinned: pin(),
      tenantId: UI_RENDER_TENANT,
      session: undefined,
      me: asUser("user:ada", "reserved-under"),
      scopeSource: { kind: "none" },
      state: "open",
      ports: { pinImage: pin, retainPending: () => () => undefined },
    });
    if (!created.ok) throw new Error("lease fixture refused");
    const reservedAs: (CtxMe | null)[] = [];
    const framesAs: (CtxMe | null)[] = [];
    const host = new UiFrameDeliveryHost({
      tenantId: UI_RENDER_TENANT,
      bootstrap: {
        mountedDocument: () => ({
          lease: created.lease,
          url: "http://127.0.0.1:4100/",
          route: { pathname: "/", search: "", routeId: null },
        }),
        reserveExactImage: (request: { attemptId: string }, _image: string, me: CtxMe | null) => {
          reservedAs.push(me);
          return { revision: 1, kind: "unavailable", attemptId: request.attemptId };
        },
      } as unknown as UiBootstrapHost,
      serving: { pinImage: pin, releaseImageIdFor: () => image.imageId },
      scopeSource: () => ({ kind: "none" }),
      retainPending: () => () => undefined,
      renderPort: {
        render: async () => {
          throw new Error("bootstrap render is not used");
        },
        refreshFrame: async (request) => {
          framesAs.push(request.me);
          return { kind: "complete" };
        },
      } satisfies UiFrameRenderPortV1,
      acceptHead: async () => null,
    });
    const post = async (
      kind: keyof typeof UI_DELIVERY_HOST_PATHS_V1,
      body: object,
      me: CtxMe | null,
    ) => {
      const res = new HostResponseDouble();
      await host.handle(
        hostRequestOf(
          new Request(`http://127.0.0.1${UI_DELIVERY_HOST_PATHS_V1[kind]}`, {
            method: "POST",
            body: JSON.stringify({ revision: 1, kind, ...body }),
          }),
        ),
        res,
        true,
        me,
      );
      return res.chunks.join("");
    };
    const { mountId } = JSON.parse(
      await post(
        "attach",
        {
          browserClientId: `pbc1_${"b".repeat(32)}`,
          attemptId,
          versionId: artifact.v,
          releaseImageId: image.imageId,
          url: "http://127.0.0.1:4100/",
          cursor: { epoch: "epoch-1", seq: 1 },
        },
        asUser("user:ada", "attached-under"),
      ),
    ) as { mountId: string };
    let invocation = 0;
    /** One frame, issued and opened as `me`, and who it rendered as. */
    const frame = async (me: CtxMe | null) => {
      const invocationId = `invocation-${String((invocation += 1))}`;
      retainOutcome(host, mountId, image.imageId, invocationId, {
        sessionId: "session",
        incarnation: 1,
      });
      const { deliveryId } = JSON.parse(
        await post("issue", { mountId, trigger: { kind: "durable-action", invocationId } }, me),
      ) as { deliveryId: string };
      await post("open", { deliveryId }, me);
      await post("settle", { deliveryId, outcome: "released" }, null);
      const rendered = framesAs.at(-1)!;
      return [rendered.id, assertedSessionOf(rendered)];
    };

    expect(await frame(null)).toEqual(["user:ada", "attached-under"]);
    expect(await frame(asUser("user:ada", "after-sign-in"))).toEqual(["user:ada", "after-sign-in"]);
    expect(await frame(null)).toEqual(["user:ada", "after-sign-in"]);
    // Only the gateway's user check keeps another user away, and even past it the user is the mount's.
    expect(await frame(asUser("user:bob", "bob's"))).toEqual(["user:ada", "after-sign-in"]);

    const reloadTarget = { url: { pathname: "/", search: "" } };
    await post(
      "handoff",
      { mountId, attemptId: `pba1_${"c".repeat(32)}`, ...reloadTarget },
      asUser("user:ada", "at-handoff"),
    );
    expect(reservedAs.map((me) => [me?.id, assertedSessionOf(me ?? null)])).toEqual([
      ["user:ada", "at-handoff"],
    ]);
  });

  test("attaches only the admitted mounted document and emits a proved native refresh", async () => {
    const image = await openImage(
      [
        {
          path: "app/main.tsx",
          source: "export default function App() { return <main>server-owned</main>; }",
        },
      ],
      { s4: true },
    );
    opened.push(image);
    const artifact = selectedArtifactExecutionSlotOf(image.selected)!.artifact;
    let released = 0;
    const pin = (): PinnedVersion => ({
      v: artifact.v,
      releaseImageId: image.imageId,
      artifact,
      selected: image.selected,
      release: () => {
        released++;
      },
    });
    const attemptId = `pba1_${"a".repeat(32)}` as const;
    const created = UiBootstrapLease.create({
      attemptId,
      versionId: artifact.v,
      ordinal: 1,
      pinned: pin(),
      tenantId: UI_RENDER_TENANT,
      session: undefined,
      me: null,
      scopeSource: { kind: "none" },
      state: "open",
      ports: { pinImage: pin, retainPending: () => () => undefined },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const bootstrap = {
      mountedDocument: (candidate: string) =>
        candidate === attemptId
          ? {
              lease: created.lease,
              url: "http://127.0.0.1:4100/",
              route: { pathname: "/", search: "", routeId: null },
            }
          : undefined,
    } as unknown as UiBootstrapHost;
    let accepted = 0;
    const host = new UiFrameDeliveryHost({
      tenantId: UI_RENDER_TENANT,
      bootstrap,
      serving: { pinImage: pin, releaseImageIdFor: () => image.imageId },
      scopeSource: () => ({ kind: "none" }),
      retainPending: () => () => undefined,
      renderPort: {
        render: async () => {
          throw new Error("bootstrap render is not used");
        },
        refreshFrame: async (request) => {
          expect(request.releaseImageId).toBe(image.imageId);
          expect(request.target).toEqual({ kind: "entry" });
          expect(request.acceptedHead).toBeNull();
          await request.emit.record({
            type: "start",
            id: request.frameId,
            version: request.version,
          });
          await request.emit.record({
            id: request.frameId,
            version: request.version,
            r: { "": { kind: "html", value: "<main>refreshed</main>" } },
          });
          await request.emit.record({
            id: request.frameId,
            version: request.version,
            r: { ":complete": true },
          });
          return { kind: "complete" };
        },
      } satisfies UiFrameRenderPortV1,
      acceptHead: async () => {
        accepted++;
        return null;
      },
    });
    const refused = host.attach({
      revision: 1,
      kind: "attach",
      browserClientId: `pbc1_${"b".repeat(32)}`,
      attemptId: `pba1_${"c".repeat(32)}`,
      versionId: artifact.v,
      releaseImageId: image.imageId,
      url: "http://127.0.0.1:4100/",
      cursor: { epoch: "epoch-1", seq: 1 },
    });
    expect(refused.kind).toBe("refused");
    const attached = host.attach({
      revision: 1,
      kind: "attach",
      browserClientId: `pbc1_${"b".repeat(32)}`,
      attemptId,
      versionId: artifact.v,
      releaseImageId: image.imageId,
      url: "http://127.0.0.1:4100/",
      cursor: { epoch: "epoch-1", seq: 1 },
    });
    expect(attached.kind).toBe("attached");
    if (attached.kind !== "attached") return;
    retainOutcome(host, attached.mountId, image.imageId, "invocation-1", {
      sessionId: "session",
      incarnation: 1,
    });
    expect(
      await host.issue({
        revision: 1,
        kind: "issue",
        mountId: attached.mountId,
        trigger: { kind: "durable-action", invocationId: "unknown" },
      }),
    ).toMatchObject({ kind: "refused" });
    const issued = await host.issue({
      revision: 1,
      kind: "issue",
      mountId: attached.mountId,
      trigger: { kind: "durable-action", invocationId: "invocation-1" },
    });
    expect(issued.kind).toBe("issued");
    if (issued.kind !== "issued") return;
    const frames: UiDeliveryFrameV1[] = [];
    expect(
      await host.open(
        { revision: 1, kind: "open", deliveryId: issued.deliveryId },
        new AbortController().signal,
        async (frame) => {
          frames.push(frame);
        },
      ),
    ).toBe(true);
    expect(accepted).toBe(1);
    expect(frames.map((frame) => frame.kind)).toEqual([
      "delivery-open",
      "record-envelope",
      "native-record",
      "record-envelope",
      "native-record",
      "record-envelope",
      "native-record",
      "delivery-complete",
    ]);
    const transcript = new UiDeliveryTranscriptV1();
    for (const frame of frames) transcript.accept(frame);
    expect(frames[0]).toMatchObject({
      kind: "delivery-open",
      targetFrameId: UI_NATIVE_FRAME_ROOT_ID_V1,
      predecessorImageId: image.imageId,
      releaseImageId: image.imageId,
    });
    host.settle({
      revision: 1,
      kind: "settle",
      deliveryId: issued.deliveryId,
      outcome: "complete",
    });
    expect(released).toBe(1);
    host.retire({ revision: 1, kind: "retire", mountId: attached.mountId });
    expect(released).toBe(2);
    vi.useFakeTimers();
    const idle = host.attach({
      revision: 1,
      kind: "attach",
      browserClientId: `pbc1_${"f".repeat(32)}`,
      attemptId,
      versionId: artifact.v,
      releaseImageId: image.imageId,
      url: "http://127.0.0.1:4100/",
      cursor: { epoch: "epoch-1", seq: 1 },
    });
    expect(idle.kind).toBe("attached");
    if (idle.kind === "attached") {
      await vi.advanceTimersByTimeAsync(60 * 60 * 1_000 - 1);
      expect(released).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(released).toBe(3);
      expect(
        await host.issue({
          revision: 1,
          kind: "issue",
          mountId: idle.mountId,
          trigger: { kind: "durable-action", invocationId: "invocation-1" },
        }),
      ).toMatchObject({ kind: "refused", reason: "mount-retired" });
    }
    const renewed = host.attach({
      revision: 1,
      kind: "attach",
      browserClientId: `pbc1_${"1".repeat(32)}`,
      attemptId,
      versionId: artifact.v,
      releaseImageId: image.imageId,
      url: "http://127.0.0.1:4100/",
      cursor: { epoch: "epoch-1", seq: 1 },
    });
    expect(renewed.kind).toBe("attached");
    if (renewed.kind === "attached") {
      await vi.advanceTimersByTimeAsync(30 * 60 * 1_000);
      retainOutcome(host, renewed.mountId, image.imageId, "invocation-1", {
        sessionId: "session",
        incarnation: 1,
      });
      expect(
        await host.issue({
          revision: 1,
          kind: "issue",
          mountId: renewed.mountId,
          trigger: { kind: "durable-action", invocationId: "invocation-1" },
        }),
      ).toMatchObject({ kind: "issued" });
      await vi.advanceTimersByTimeAsync(30 * 60 * 1_000 + 1);
      retainOutcome(host, renewed.mountId, image.imageId, "invocation-1", {
        sessionId: "session",
        incarnation: 1,
      });
      expect(
        await host.issue({
          revision: 1,
          kind: "issue",
          mountId: renewed.mountId,
          trigger: { kind: "durable-action", invocationId: "invocation-1" },
        }),
      ).toMatchObject({ kind: "issued" });
      for (let index = 0; index < 256; index++) {
        const token = index.toString(16).padStart(32, "0");
        const operation = host.beginMountedOperation(renewed.mountId, image.imageId, token);
        expect(operation.kind).toBe("begun");
        if (operation.kind !== "begun") break;
        expect(operation.accepted(token, { sessionId: "session", incarnation: 1 })).toBe(true);
        operation.release();
      }
      expect(host.beginMountedOperation(renewed.mountId, image.imageId, "f".repeat(32))).toEqual({
        kind: "refused",
        reason: "capacity",
      });
      host.retire({ revision: 1, kind: "retire", mountId: renewed.mountId });
    }
    created.lease.release("released");
    expect(released).toBe(7);
  }, 120_000);

  test("admits a certified server-only B, holds A through delivery, then rotates the mounted pin", async () => {
    const a = await openImage(
      [
        {
          path: "app/main.tsx",
          source: "export default function App() { return <main>server A</main>; }",
        },
      ],
      { s4: true },
    );
    const b = await openImage(
      [
        {
          path: "app/main.tsx",
          source: "export default function App() { return <main>server B</main>; }",
        },
      ],
      { s4: true },
    );
    opened.push(a, b);
    const artifacts = new Map(
      [a, b].map(
        (image) =>
          [image.imageId, selectedArtifactExecutionSlotOf(image.selected)!.artifact] as const,
      ),
    );
    // A server-only edit can retain the client version while changing the server image.
    const clientVersion = artifacts.get(a.imageId)!.v;
    const versions = new Map([a, b].map((image) => [image.imageId, clientVersion] as const));
    const byVersion = new Map(
      [...versions].map(([imageId, version]) => [version, imageId] as const),
    );
    const releases: string[] = [];
    const pin = (imageId: typeof a.imageId): PinnedVersion => {
      const image = imageId === a.imageId ? a : b;
      return {
        v: versions.get(imageId)!,
        releaseImageId: imageId,
        artifact: artifacts.get(imageId)!,
        selected: image.selected,
        release: () => {
          releases.push(imageId);
        },
      };
    };
    const attemptId = `pba1_${"d".repeat(32)}` as const;
    const sessionA = { sessionId: "mounted-session", incarnation: 1 };
    const sessionB = { sessionId: "mounted-session", incarnation: 2 };
    const created = UiBootstrapLease.create({
      attemptId,
      versionId: versions.get(a.imageId)!,
      ordinal: 1,
      pinned: pin(a.imageId),
      tenantId: UI_RENDER_TENANT,
      session: sessionA,
      me: null,
      scopeSource: { kind: "none" },
      state: "open",
      ports: { pinImage: pin, retainPending: () => () => undefined },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const reservedImages: string[] = [];
    const bootstrap = {
      mountedDocument: () => ({
        lease: created.lease,
        url: "http://127.0.0.1:4100/",
        route: { pathname: "/", search: "", routeId: null },
      }),
      reserveExactImage: (request: { attemptId: string }, imageId: string) => {
        reservedImages.push(imageId);
        return {
          revision: 1,
          kind: "reserved",
          attemptId: request.attemptId,
          releaseImageId: imageId,
        };
      },
    } as unknown as UiBootstrapHost;
    const rendered: string[] = [];
    const host = new UiFrameDeliveryHost({
      tenantId: UI_RENDER_TENANT,
      bootstrap,
      serving: { pinImage: pin, releaseImageIdFor: (version) => byVersion.get(version) },
      scopeSource: () => ({ kind: "none" }),
      retainPending: () => () => undefined,
      renderPort: {
        render: async () => {
          throw new Error("bootstrap render is not used");
        },
        refreshFrame: async (request) => {
          rendered.push(request.releaseImageId);
          await request.emit.record({
            type: "start",
            id: request.frameId,
            version: request.version,
          });
          await request.emit.record({
            id: request.frameId,
            version: request.version,
            r: { ":complete": true },
          });
          return { kind: "complete" };
        },
      } satisfies UiFrameRenderPortV1,
      acceptHead: async () => null,
    });
    const attached = host.attach({
      revision: 1,
      kind: "attach",
      browserClientId: `pbc1_${"e".repeat(32)}`,
      attemptId,
      versionId: versions.get(a.imageId)!,
      releaseImageId: a.imageId,
      url: "http://127.0.0.1:4100/",
      cursor: { epoch: "epoch-1", seq: 1 },
    });
    expect(attached.kind).toBe("attached");
    if (attached.kind !== "attached") return;
    const token = "a".repeat(32);
    const inFlightA = host.beginMountedOperation(attached.mountId, a.imageId, token);
    expect(inFlightA.kind).toBe("begun");
    if (inFlightA.kind !== "begun") return;
    expect(inFlightA.accepted(token, sessionA)).toBe(true);
    expect(host.beginMountedOperation(attached.mountId, b.imageId, "b".repeat(32))).toEqual({
      kind: "refused",
      reason: "mount",
    });
    expect(host.coverageOwnersFor(attached.mountId, b.imageId, [token])).toBeUndefined();
    const proof = {
      previousRosterId: a.selected.uiPlan!.plan.sourceRosterId,
      nextRosterId: b.selected.uiPlan!.plan.sourceRosterId,
      correspondingServerSites: [
        {
          previous: a.selected.uiPlan!.plan.sites.find((site) => site.placement === "server")!.site,
          next: b.selected.uiPlan!.plan.sites.find((site) => site.placement === "server")!.site,
        },
      ],
      stylesheetEqual: true as const,
    };
    expect(a.selected.uiPlan!.plan.modules.filter((module) => module.side === "client")).toEqual(
      b.selected.uiPlan!.plan.modules.filter((module) => module.side === "client"),
    );
    expect(versions.get(a.imageId)).toBe(versions.get(b.imageId));
    expect(
      await host.issue({
        revision: 1,
        kind: "issue",
        mountId: attached.mountId,
        trigger: {
          kind: "promotion",
          versionId: versions.get(b.imageId)!,
          cursor: { epoch: "epoch-1", seq: 2 },
        },
      }),
    ).toMatchObject({ kind: "reload-required" });
    expect(
      await host.issue({
        revision: 1,
        kind: "issue",
        mountId: attached.mountId,
        trigger: {
          kind: "promotion",
          versionId: versions.get(b.imageId)!,
          cursor: { epoch: "epoch-1", seq: 2 },
          promotionProof: { ...proof, stylesheetEqual: false as never },
        },
      }),
    ).toMatchObject({ kind: "reload-required" });
    vi.useFakeTimers();
    const issued = await host.issue({
      revision: 1,
      kind: "issue",
      mountId: attached.mountId,
      trigger: {
        kind: "promotion",
        versionId: versions.get(b.imageId)!,
        cursor: { epoch: "epoch-1", seq: 2 },
        promotionProof: proof,
      },
    });
    expect(issued).toMatchObject({ kind: "issued", releaseImageId: b.imageId });
    if (issued.kind !== "issued") return;
    expect(
      await host.issue({
        revision: 1,
        kind: "issue",
        mountId: attached.mountId,
        trigger: { kind: "durable-action", invocationId: "late-A-action" },
      }),
    ).toMatchObject({ kind: "refused", reason: "promotion-pending" });
    const frames: UiDeliveryFrameV1[] = [];
    expect(
      await host.open(
        { revision: 1, kind: "open", deliveryId: issued.deliveryId },
        new AbortController().signal,
        async (frame) => {
          frames.push(frame);
        },
      ),
    ).toBe(true);
    expect(rendered).toEqual([b.imageId]);
    expect(frames[0]).toMatchObject({
      kind: "delivery-open",
      predecessorImageId: a.imageId,
      releaseImageId: b.imageId,
      cursor: { seq: 2 },
    });
    expect(releases).not.toContain(a.imageId);
    const complete = {
      revision: 1 as const,
      kind: "settle" as const,
      deliveryId: issued.deliveryId,
      outcome: "complete" as const,
    };
    expect(host.settle(complete)).toEqual({ revision: 1, kind: "settled", outcome: "complete" });
    expect(host.coverageOwnersFor(attached.mountId, b.imageId, [token])?.get(token)).toEqual(
      sessionA,
    );
    expect(inFlightA.terminal("A-action", true)).toBe(true);
    inFlightA.release();
    expect(host.coverageOwnersFor(attached.mountId, a.imageId, [token])).toBeUndefined();
    expect(host.coverageOwnersFor(`udm1_${"0".repeat(32)}`, b.imageId, [token])).toBeUndefined();
    expect(host.coverageOwnersFor(attached.mountId, b.imageId, ["b".repeat(32)])?.size).toBe(0);
    retainOutcome(host, attached.mountId, b.imageId, "B-action", sessionB, "b".repeat(32));
    expect(host.coverageOwnersFor(attached.mountId, b.imageId, [token, "b".repeat(32)])).toEqual(
      new Map([
        [token, sessionA],
        ["b".repeat(32), sessionB],
      ]),
    );
    expect(
      await host.issue({
        revision: 1,
        kind: "issue",
        mountId: attached.mountId,
        trigger: { kind: "durable-action", invocationId: "A-action" },
      }),
    ).toMatchObject({ kind: "refused", reason: "durable-outcome-unavailable" });
    expect(host.settle(complete)).toEqual({ revision: 1, kind: "settled", outcome: "complete" });
    expect(releases).not.toContain(a.imageId);
    const recovery = {
      revision: 1 as const,
      kind: "recover" as const,
      mountId: attached.mountId,
      deliveryId: issued.deliveryId,
      attemptId: `pba1_${"5".repeat(32)}` as const,
    };
    // The reservation names the document URL it is bound to (a whole-root document's own route).
    expect(host.recover(recovery)).toMatchObject({
      kind: "reserved",
      releaseImageId: a.imageId,
      url: { pathname: "/", search: "" },
    });
    expect(reservedImages).toEqual([a.imageId]);
    expect(host.recover({ ...recovery, deliveryId: `udd1_${"6".repeat(32)}` })).toMatchObject({
      kind: "unavailable",
    });
    expect(host.recover({ ...recovery, mountId: `udm1_${"7".repeat(32)}` })).toMatchObject({
      kind: "unavailable",
    });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(releases).not.toContain(a.imageId);
    await vi.advanceTimersByTimeAsync(1);
    expect(releases).toContain(a.imageId);
    expect(host.recover(recovery)).toMatchObject({ kind: "unavailable" });
    const refresh = await host.issue({
      revision: 1,
      kind: "issue",
      mountId: attached.mountId,
      trigger: { kind: "durable-action", invocationId: "B-action" },
    });
    expect(refresh.kind).toBe("issued");
    if (refresh.kind === "issued") {
      const next: UiDeliveryFrameV1[] = [];
      await host.open(
        { revision: 1, kind: "open", deliveryId: refresh.deliveryId },
        new AbortController().signal,
        async (frame) => {
          next.push(frame);
        },
      );
      expect(next[0]).toMatchObject({
        kind: "delivery-open",
        predecessorImageId: b.imageId,
        releaseImageId: b.imageId,
        cursor: { seq: 2 },
      });
      host.settle({
        revision: 1,
        kind: "settle",
        deliveryId: refresh.deliveryId,
        outcome: "complete",
      });
    }
    host.retire({ revision: 1, kind: "retire", mountId: attached.mountId });
    expect(host.coverageOwnersFor(attached.mountId, b.imageId, [token])).toBeUndefined();
    created.lease.release("released");
  }, 120_000);

  test("a server-only successor with a changed entity slot selector requires reload", async () => {
    const source = (selector: string) => [
      {
        path: "app/main.tsx",
        source: `import { For } from "solid-js";
        import { Editor } from "./editor";
        export default function App() {
          const rows = (globalThis as { __frameRows: { id: string; name: string }[] }).__frameRows;
          return <For each={rows} keyed={(row) => row.${selector} }>
            {(row) => <Editor item={row()} />}
          </For>;
        }`,
      },
      {
        path: "app/editor.tsx",
        source: `import { createSignal } from "solid-js";
        export function Editor(props: { item: { id: string; name: string } }) {
          const [draft] = createSignal(props.item.name);
          return <button>{draft()}</button>;
        }`,
      },
    ];
    const a = await openImage(source("id"), { s4: true });
    const b = await openImage(source("name"), { s4: true });
    opened.push(a, b);
    const aPlan = a.selected.uiPlan!.plan;
    const bPlan = b.selected.uiPlan!.plan;
    expect(aPlan.slots).toMatchObject([
      { key: "entity", entityKey: { input: "item", path: ["id"] } },
    ]);
    expect(bPlan.slots).toMatchObject([
      { key: "entity", entityKey: { input: "item", path: ["name"] } },
    ]);
    expect(aPlan.modules.filter((module) => module.side === "client")).toEqual(
      bPlan.modules.filter((module) => module.side === "client"),
    );
    const slotWithoutSelector = (plan: typeof aPlan) =>
      plan.slots.map((slot) => ({
        site: slot.site,
        parent: slot.parent,
        component: slot.component,
        occurrence: slot.occurrence,
        inputs: slot.inputs,
        key: slot.key,
      }));
    expect(slotWithoutSelector(aPlan)).toEqual(slotWithoutSelector(bPlan));
    const aArtifact = selectedArtifactExecutionSlotOf(a.selected)!.artifact;
    const bArtifact = selectedArtifactExecutionSlotOf(b.selected)!.artifact;
    const pin = (imageId: typeof a.imageId): PinnedVersion => {
      const image = imageId === a.imageId ? a : b;
      return {
        v: imageId === a.imageId ? aArtifact.v : bArtifact.v,
        releaseImageId: imageId,
        artifact: imageId === a.imageId ? aArtifact : bArtifact,
        selected: image.selected,
        release: () => undefined,
      };
    };
    const attemptId = `pba1_${"2".repeat(32)}` as const;
    const created = UiBootstrapLease.create({
      attemptId,
      versionId: aArtifact.v,
      ordinal: 1,
      pinned: pin(a.imageId),
      tenantId: UI_RENDER_TENANT,
      session: undefined,
      me: null,
      scopeSource: { kind: "none" },
      state: "open",
      ports: { pinImage: pin, retainPending: () => () => undefined },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const bootstrap = {
      mountedDocument: () => ({
        lease: created.lease,
        url: "http://127.0.0.1:4100/",
        route: { pathname: "/", search: "", routeId: null },
      }),
    } as unknown as UiBootstrapHost;
    const host = new UiFrameDeliveryHost({
      tenantId: UI_RENDER_TENANT,
      bootstrap,
      serving: {
        pinImage: pin,
        releaseImageIdFor: (versionId) => (versionId === bArtifact.v ? b.imageId : a.imageId),
      },
      scopeSource: () => ({ kind: "none" }),
      retainPending: () => () => undefined,
      renderPort: {
        render: async () => {
          throw new Error("bootstrap render is not used");
        },
        refreshFrame: async () => ({ kind: "complete" as const }),
      } satisfies UiFrameRenderPortV1,
      acceptHead: async () => null,
    });
    const attached = host.attach({
      revision: 1,
      kind: "attach",
      browserClientId: `pbc1_${"3".repeat(32)}`,
      attemptId,
      versionId: aArtifact.v,
      releaseImageId: a.imageId,
      url: "http://127.0.0.1:4100/",
      cursor: { epoch: "epoch-1", seq: 1 },
    });
    expect(attached.kind).toBe("attached");
    if (attached.kind === "attached") {
      const previousSites = aPlan.sites.filter((site) => site.placement === "server");
      const nextSites = bPlan.sites.filter((site) => site.placement === "server");
      expect(previousSites).toHaveLength(nextSites.length);
      const issued = await host.issue({
        revision: 1,
        kind: "issue",
        mountId: attached.mountId,
        trigger: {
          kind: "promotion",
          versionId: bArtifact.v,
          cursor: { epoch: "epoch-1", seq: 2 },
          promotionProof: {
            previousRosterId: aPlan.sourceRosterId,
            nextRosterId: bPlan.sourceRosterId,
            correspondingServerSites: previousSites.map((site, index) => ({
              previous: site.site,
              next: nextSites[index]!.site,
            })),
            stylesheetEqual: true,
          },
        },
      });
      expect(issued).toMatchObject({ kind: "reload-required", reason: "successor-not-certified" });
      host.retire({ revision: 1, kind: "retire", mountId: attached.mountId });
    }
    created.lease.release("released");
  }, 120_000);
});

/**
 * Nested server route levels: `/projects/:id` with `/tasks` and `/settings` children and a leaf
 * whose render throws.
 */
const ROUTED = [
  {
    path: "app/main.tsx",
    source: `import { createRouter } from "@solidjs/router";
  export function Project(props: { params: { id: string }; children?: unknown }) {
    return <section>{props.params.id}<div>{props.children}</div></section>; }
  export function Tasks() { return <p>tasks</p>; }
  export function Settings() { return <p>settings</p>; }
  export function Find() { return <p>find</p>; }
  export function Broken(props: { params: { id: string } }) {
    if (props.params.id !== "never") throw new Error("authored broken"); return <p>broken</p>; }
  const Router = createRouter({ routes: [{ path: "/projects/:id", component: Project, children: [
    { path: "/tasks", component: Tasks }, { path: "/settings", component: Settings },
    { path: "/broken", component: Broken },
    { path: "/find", component: Find, search: { "~standard": { version: 1, vendor: "karst-test",
      validate: (value: Record<string, unknown>) => ({ value }) } } },
  ] }] });
  export default function App() { return <Router>{(props) => props.children}</Router>; }`,
  },
];

type Render = (request: UiFrameRefreshRequestV1) => Promise<UiFrameRefreshResultV1>;
/** One render: `start`, the root's markup, `:complete`. */
const completeRender: Render = async (request) => {
  const frame = { id: request.frameId, version: request.version };
  await request.emit.record({ type: "start", ...frame });
  await request.emit.record({ ...frame, r: { "": { kind: "html", value: "<p>level</p>" } } });
  await request.emit.record({ ...frame, r: { ":complete": true } });
  return { kind: "complete" };
};

/** A mounted bootstrap document at `/projects/7/tasks` whose render port the test scripts per call. */
type LevelSearch = NonNullable<UiFrameRenderPortV1["levelSearch"]>;
async function routedMount(
  renders: Render[],
  options: {
    readonly withoutRoutes?: boolean;
    readonly levelSearch?: LevelSearch;
    /** The accepted journal head, read when a delivery opens. */
    readonly acceptHead?: () => Promise<{
      readonly streamId: string;
      readonly position: string;
    } | null>;
    /** Also serve a server-only successor image the mount may be promoted to. */
    readonly successor?: boolean;
    /** The successor's source edit; by default only the Tasks text changes. */
    readonly successorEdit?: (source: string) => string;
    /** Render levels in the image's real Worker instead of the scripted renders. */
    readonly worker?: boolean;
    /** Project sources other than `ROUTED`; they keep its Project, Tasks, Settings and Find levels. */
    readonly sources?: typeof ROUTED;
    /** Exercise reservation lifetime independently of the mounted document's pins. */
    readonly retainReservations?: boolean;
  } = {},
) {
  const image = await openImage(options.sources ?? ROUTED, { s4: true });
  opened.push(image);
  const artifact = selectedArtifactExecutionSlotOf(image.selected)!.artifact;
  const plan = image.selected.uiPlan!.plan;
  const successor =
    options.successor === true
      ? await openImage(
          [
            {
              ...ROUTED[0]!,
              source: (
                options.successorEdit ??
                ((source: string) => source.replace("<p>tasks</p>", "<p>tasks B</p>"))
              )(ROUTED[0]!.source),
            },
          ],
          { s4: true },
        )
      : undefined;
  if (successor !== undefined) opened.push(successor);
  const successorArtifact =
    successor === undefined
      ? undefined
      : selectedArtifactExecutionSlotOf(successor.selected)!.artifact;
  let live = 0;
  const liveByImage = new Map<string, number>();
  const pins: PinnedVersion[] = [];
  const pin = (imageId?: string): PinnedVersion => {
    live++;
    let held = true;
    const next = successor !== undefined && imageId === successor.imageId;
    const selectedId = next ? successor.imageId : image.imageId;
    liveByImage.set(selectedId, (liveByImage.get(selectedId) ?? 0) + 1);
    const pinned = {
      v: next ? successorArtifact!.v : artifact.v,
      releaseImageId: selectedId,
      artifact: next ? successorArtifact! : artifact,
      selected: next ? successor.selected : image.selected,
      release: () => {
        if (held) {
          held = false;
          live--;
          liveByImage.set(selectedId, liveByImage.get(selectedId)! - 1);
        }
      },
    };
    pins.push(pinned);
    return pinned;
  };
  const routeOf = (name: string) => {
    const site = plan.sites.find(
      (row) => row.server?.declarationSlot === `app/main.tsx#${name}`,
    )!.site;
    return plan.routes!.find((route) => JSON.stringify(route.component) === JSON.stringify(site))!
      .routeId;
  };
  const ids = {
    project: routeOf("Project"),
    tasks: routeOf("Tasks"),
    settings: routeOf("Settings"),
    find: routeOf("Find"),
  };
  const attemptId = `pba1_${"9".repeat(32)}` as const;
  const created = UiBootstrapLease.create({
    attemptId,
    versionId: artifact.v,
    ordinal: 1,
    pinned: pin(),
    tenantId: UI_RENDER_TENANT,
    session: undefined,
    me: null,
    scopeSource: { kind: "none" },
    state: "open",
    ports: { pinImage: pin, retainPending: () => () => undefined },
  });
  if (!created.ok) throw new Error("lease fixture refused");
  const url = "http://127.0.0.1:4100/projects/7/tasks";
  const requests: UiFrameRefreshRequestV1[] = [];
  const reserved: string[] = [];
  const reservationPins: PinnedVersion[] = [];
  const reservationRefusals: boolean[] = [];
  const host = new UiFrameDeliveryHost({
    tenantId: UI_RENDER_TENANT,
    bootstrap: {
      mountedDocument: (candidate: string) =>
        candidate === attemptId
          ? {
              lease: created.lease,
              url,
              route: { pathname: "/projects/7/tasks", search: "", routeId: ids.tasks },
            }
          : undefined,
      reserveExactImage: (request: { attemptId: string; versionId: string }, imageId: string) => {
        if (reservationRefusals.shift() === true)
          return {
            revision: 1,
            kind: "unavailable",
            attemptId: request.attemptId,
            diagnostic: uiBootstrapReloadTargetUnavailable("not-issued"),
          };
        reserved.push(imageId);
        if (options.retainReservations === true) reservationPins.push(pin(imageId));
        return {
          revision: 1,
          kind: "reserved",
          attemptId: request.attemptId,
          releaseImageId: imageId,
        };
      },
    } as unknown as UiBootstrapHost,
    serving: {
      pinImage: pin,
      releaseImageIdFor: (version) =>
        successor !== undefined && version === successorArtifact!.v
          ? successor.imageId
          : image.imageId,
    },
    scopeSource: () => ({ kind: "none" }),
    retainPending: () => () => undefined,
    renderPort:
      options.worker === true
        ? createUiRenderWorkerPortV1({
            executor: image.executor,
            read: async () => {
              throw new Error("unused");
            },
            readFrame: async () => {
              throw new Error("unused");
            },
          })
        : ({
            render: async () => {
              throw new Error("unused");
            },
            refreshFrame: async (request) => {
              requests.push(request);
              const next = renders.shift();
              if (next === undefined) throw new Error("unexpected render");
              return next(request);
            },
            ...(options.levelSearch === undefined ? {} : { levelSearch: options.levelSearch }),
          } satisfies UiFrameRenderPortV1),
    acceptHead: (options.acceptHead ?? (async () => null)) as never,
  });
  const attached = host.attach({
    revision: 1,
    kind: "attach",
    browserClientId: `pbc1_${"8".repeat(32)}`,
    attemptId,
    versionId: artifact.v,
    releaseImageId: image.imageId,
    url,
    cursor: { epoch: "epoch-1", seq: 1 },
  });
  if (attached.kind !== "attached") throw new Error("mount fixture refused");
  created.lease.release("released");
  if (options.withoutRoutes === true) {
    // A whole-root carrier: the mounted image's plan has no route facts (its native Router is unchanged).
    const mounted = pins[1] as { selected: PinnedVersion["selected"] };
    mounted.selected = {
      ...image.selected,
      uiPlan: { ...image.selected.uiPlan!, plan: { ...plan, routes: undefined } },
    } as typeof image.selected;
  }
  const mountId = attached.mountId;
  const navigate = (epoch: number, pathname: string, adopt: readonly string[] = []) =>
    host.navigate({
      revision: 1,
      kind: "navigate",
      mountId,
      intent: {
        revision: 1,
        kind: "navigation-intent",
        epoch,
        url: { pathname, search: "" },
        adopt,
      },
    });
  const issue = async (epoch: number, routeId: string) =>
    host.issue({
      revision: 1,
      kind: "issue",
      mountId,
      trigger: { kind: "navigation", epoch, routeId },
    });
  const open = (
    deliveryId: string,
    frames: UiDeliveryFrameV1[],
    signal = new AbortController().signal,
  ) =>
    host.open({ revision: 1, kind: "open", deliveryId }, signal, async (frame) => {
      frames.push(frame);
    });
  const settle = (
    deliveryId: string,
    outcome: "complete" | "released" | "terminal" | "superseded",
  ) => host.settle({ revision: 1, kind: "settle", deliveryId, outcome });
  const receipt = (epoch: number, pathname: string, deliveries: readonly string[]) =>
    host.routeReceipt({
      revision: 1,
      kind: "route-receipt",
      mountId,
      receipt: {
        revision: 1,
        kind: "route-receipt",
        epoch,
        url: { pathname, search: "" },
        releaseImageId: image.imageId,
        deliveries: [...deliveries].sort(),
      },
    });
  return {
    host,
    image,
    successor,
    ids,
    mountId,
    requests,
    reserved,
    reservationPins,
    reservationRefusals,
    live: () => live,
    liveOf: (imageId: string) => liveByImage.get(imageId) ?? 0,
    navigate,
    issue,
    open,
    settle,
    receipt,
  };
}
const accepted = (admission: UiNavigationAdmissionV1) => {
  if (admission.kind !== "navigation-accepted")
    throw new Error(`navigation refused: ${JSON.stringify(admission)}`);
  return admission;
};
const issuedId = (result: Awaited<ReturnType<UiFrameDeliveryHost["issue"]>>): string => {
  if (result.kind !== "issued") throw new Error(`level refused: ${JSON.stringify(result)}`);
  return result.deliveryId;
};

describe("host navigation admission and level delivery", () => {
  test("validates the destination with the image's Router and route facts and derives every level target itself", async () => {
    const mount = await routedMount([completeRender, completeRender]);
    const { ids } = mount;
    const b = accepted(await mount.navigate(1, "/projects/8/settings"));
    expect(b.route).toEqual({
      pathname: "/projects/8/settings",
      search: "",
      routeId: ids.settings,
    });
    expect(b.levels.map((level) => [level.routeId, level.params])).toEqual([
      [ids.project, { id: "8" }],
      [ids.settings, { id: "8" }],
    ]);
    expect(b.releaseImageId).toBe(mount.image.imageId);
    // Intents are ordered by epoch; a late or repeated older one is superseded, never revived.
    expect(await mount.navigate(1, "/projects/9/tasks")).toEqual({
      revision: 1,
      kind: "navigation-refused",
      epoch: 1,
      reason: "superseded",
    });
    expect(await mount.navigate(2, "/nowhere")).toMatchObject({
      kind: "navigation-refused",
      reason: "unmatched",
    });
    expect(await mount.navigate(2, "/projects/8/tasks", [`udd1_${"0".repeat(32)}`])).toMatchObject({
      reason: "adoption",
    });
    // A level is issued only for the current epoch and only for a destination level, once.
    expect(await mount.issue(1, ids.tasks)).toMatchObject({
      kind: "refused",
      reason: "navigation-target",
    });
    expect(await mount.issue(0 + 3, ids.project)).toMatchObject({
      kind: "refused",
      reason: "navigation-superseded",
    });
    const project = issuedId(await mount.issue(1, ids.project));
    expect(await mount.issue(1, ids.project)).toMatchObject({
      kind: "refused",
      reason: "navigation-target",
    });
    const settings = issuedId(await mount.issue(1, ids.settings));

    const frames: UiDeliveryFrameV1[] = [];
    expect(await mount.open(settings, frames)).toBe(true);
    // Prelude before native preparation: the open record left before the render was asked for.
    const open = frames[0] as UiDeliveryOpenV1;
    const target = b.levels[1]!;
    expect(open).toMatchObject({
      kind: "delivery-open",
      targetOccurrenceId: ids.settings,
      targetFrameId: uiRouteLevelFrameAddressV1(target),
      navigation: { epoch: 1, target },
      route: b.route,
      clientScopeEpoch: b.clientScopeEpoch,
    });
    expect(open.clientModules.length).toBeGreaterThan(0);
    expect(() => checkUiNavigationOpenV1(open, { admission: b, target })).not.toThrow();
    expect(mount.requests.at(-1)).toMatchObject({
      target: { kind: "route-level", routeId: ids.settings, params: { id: "8" } },
      frameId: uiRouteLevelFrameAddressV1(target),
      url: "http://127.0.0.1:4100/projects/8/settings",
    });
    const transcript = new UiDeliveryTranscriptV1();
    for (const frame of frames) transcript.accept(frame);
    expect(frames.at(-1)?.kind).toBe("delivery-complete");

    // Completion is provisional; only the receipt naming every unretired level moves the target.
    expect(mount.settle(settings, "complete")).toEqual({
      revision: 1,
      kind: "settled",
      outcome: "complete",
    });
    expect(mount.receipt(1, "/projects/8/settings", [settings])).toMatchObject({
      kind: "route-receipt-refused",
      reason: "incomplete",
    });
    expect(mount.host.confirmedRoute(mount.mountId)?.url).toEqual({
      pathname: "/projects/7/tasks",
      search: "",
    });
    await mount.open(project, []);
    expect(mount.settle(project, "complete")).toMatchObject({
      kind: "settled",
      outcome: "complete",
    });
    expect(mount.receipt(1, "/projects/8/settings", [project, settings])).toMatchObject({
      kind: "route-confirmed",
      route: {
        url: { pathname: "/projects/8/settings", search: "" },
        releaseImageId: mount.image.imageId,
      },
    });
    expect(mount.host.confirmedRoute(mount.mountId)?.url).toEqual({
      pathname: "/projects/8/settings",
      search: "",
    });
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
    expect(mount.live()).toBe(0);
  }, 120_000);

  test("refuses a level past its per-epoch issue budget with a coded reason and holds no pin for it", async () => {
    const mount = await routedMount([]);
    const { ids } = mount;
    accepted(await mount.navigate(1, "/projects/7/settings"));
    const baseline = mount.live();
    for (let n = 0; n < UI_NAVIGATION_LEVEL_ISSUES_PER_EPOCH_V1; n++) {
      const id = issuedId(await mount.issue(1, ids.settings));
      expect(mount.settle(id, n % 2 === 0 ? "superseded" : "released")).toMatchObject({
        kind: "settled",
      });
    }
    expect(mount.live()).toBe(baseline);
    expect(await mount.issue(1, ids.settings)).toEqual({
      revision: 1,
      kind: "refused",
      reason: "navigation-issue-budget",
    });
    expect(mount.live()).toBe(baseline);
    // Sibling levels and the next epoch are unaffected.
    issuedId(await mount.issue(1, ids.project));
    accepted(await mount.navigate(2, "/projects/7/settings"));
    issuedId(await mount.issue(2, ids.settings));
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
    expect(mount.live()).toBe(0);
  }, 120_000);

  test("a level whose later reads a commit refused is superseded, not failed, and is re-issued in its epoch", async () => {
    // The render painted, then a read answered past its accepted head and the render failed.
    let commit!: () => void;
    const committed = new Promise<void>((resolve) => {
      commit = resolve;
    });
    const failingRender =
      (after: Promise<void>, pastHead: boolean): Render =>
      async (request) => {
        await request.emit.record({ type: "start", id: request.frameId, version: request.version });
        await request.emit.record({
          id: request.frameId,
          version: request.version,
          r: { "": { kind: "html", value: "<p>head</p>" } },
        });
        await after;
        if (pastHead) request.readPastHead?.(); // the host's coded KST_WRITE_IN_QUERY frame-snapshot-head-mismatch refusal
        return { kind: "refused", reason: "worker-failed" };
      };
    let position = 1;
    const mount = await routedMount(
      [
        failingRender(committed, true),
        completeRender,
        failingRender(Promise.resolve(), false),
        async (request) => {
          position = 3; // a commit lands while this render fails for its own reason
          return failingRender(Promise.resolve(), false)(request);
        },
      ],
      {
        acceptHead: async () => ({ streamId: "journal", position: String(position) }),
      },
    );
    const { ids } = mount;
    accepted(await mount.navigate(1, "/projects/7/settings"));
    const baseline = mount.live();
    const first = issuedId(await mount.issue(1, ids.settings));
    const frames: UiDeliveryFrameV1[] = [];
    const opened = mount.open(first, frames);
    await expect.poll(() => frames.length).toBeGreaterThan(2);
    position = 2; // an action committed while the level rendered
    commit();
    expect(await opened).toBe(true);
    expect(frames.at(-1)).toEqual({
      revision: 1,
      kind: "delivery-abort",
      deliveryId: first,
      reason: "superseded",
    });
    // The host released the superseded level's lease and pin with its abort, before any settle.
    expect(mount.live()).toBe(baseline);
    // The browser retires it and issues the same level again for the same attempt at the new head,
    // without awaiting its settlement: the re-issue may reach the host first.
    const again = issuedId(await mount.issue(1, ids.settings));
    expect(mount.settle(first, "superseded")).toEqual({
      revision: 1,
      kind: "settled",
      outcome: "superseded",
    });
    const againFrames: UiDeliveryFrameV1[] = [];
    expect(await mount.open(again, againFrames)).toBe(true);
    expect(againFrames.at(-1)?.kind).toBe("delivery-complete");
    expect(mount.settle(again, "complete")).toMatchObject({ kind: "settled", outcome: "complete" });
    expect(mount.receipt(1, "/projects/7/settings", [again])).toMatchObject({
      kind: "route-confirmed",
    });
    // An ordinary render failure with an unchanged head stays a failure.
    accepted(await mount.navigate(2, "/projects/7/tasks"));
    const failed = issuedId(await mount.issue(2, ids.tasks));
    const failedFrames: UiDeliveryFrameV1[] = [];
    expect(await mount.open(failed, failedFrames)).toBe(true);
    expect(failedFrames.at(-1)).toMatchObject({ kind: "delivery-abort", reason: "render-failed" });
    // An authored render failure that coincides with a commit (the head moved, no read was
    // refused past it) is still a render failure, never re-issued as superseded.
    accepted(await mount.navigate(3, "/projects/7/settings"));
    const coincident = issuedId(await mount.issue(3, ids.settings));
    const coincidentFrames: UiDeliveryFrameV1[] = [];
    expect(await mount.open(coincident, coincidentFrames)).toBe(true);
    expect(coincidentFrames.at(-1)).toMatchObject({
      kind: "delivery-abort",
      reason: "render-failed",
    });
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
  }, 120_000);

  test("C proceeds while retired B's producer never returns; late B output and settlement are inert", async () => {
    let bAborted = false;
    let bEmit: ((record: unknown) => Promise<void>) | undefined;
    let bVersion = 0;
    let bFrame = "";
    const heldB: Render = async (request) => {
      bEmit = request.emit.record;
      bVersion = request.version;
      bFrame = request.frameId;
      await request.emit.record({ type: "start", id: request.frameId, version: request.version });
      request.signal.addEventListener(
        "abort",
        () => {
          bAborted = true;
        },
        { once: true },
      );
      // An obsolete authored await or withheld acknowledgement: it never returns.
      return new Promise<never>(() => undefined);
    };
    const mount = await routedMount([heldB, completeRender]);
    const { ids } = mount;
    accepted(await mount.navigate(1, "/projects/7/settings"));
    // The mount's own pin and its navigation scope lease; every level adds its own pin and lease.
    const baseline = mount.live();
    const b = issuedId(await mount.issue(1, ids.settings));
    const bFrames: UiDeliveryFrameV1[] = [];
    const bOpen = mount.open(b, bFrames);
    await expect.poll(() => bFrames.length).toBe(3);
    expect(mount.live()).toBeGreaterThan(baseline);

    const c = accepted(await mount.navigate(2, "/projects/7/tasks"));
    expect(c.adopted).toEqual([]);
    // Retirement revoked B's output and settlement and released its leases before C was issued.
    expect(bAborted).toBe(true);
    expect(mount.live()).toBe(baseline);
    await expect(
      bEmit!({
        id: bFrame,
        version: bVersion,
        r: { "": { kind: "html", value: "<p>late B</p>" } },
      }),
    ).rejects.toThrow();
    const cId = issuedId(await mount.issue(2, ids.tasks));
    const cFrames: UiDeliveryFrameV1[] = [];
    expect(await mount.open(cId, cFrames)).toBe(true);
    expect(cFrames.at(-1)?.kind).toBe("delivery-complete");
    expect(bFrames).toHaveLength(3);
    // Every later B report stays `superseded`; none commits, halts or moves the recovery target.
    for (const outcome of ["complete", "terminal", "superseded"] as const) {
      expect(mount.settle(b, outcome)).toEqual({
        revision: 1,
        kind: "settled",
        outcome: "superseded",
      });
    }
    expect(mount.receipt(1, "/projects/7/settings", [b])).toMatchObject({
      kind: "route-receipt-refused",
      reason: "superseded",
    });
    expect(mount.settle(cId, "complete")).toMatchObject({ kind: "settled", outcome: "complete" });
    expect(mount.receipt(2, "/projects/7/tasks", [cId])).toMatchObject({ kind: "route-confirmed" });
    let settled = false;
    void bOpen.finally(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
  }, 120_000);

  test("B terminal proof and provisional settle, then C, then B's late receipt keeps the confirmed route", async () => {
    const mount = await routedMount([completeRender, completeRender, completeRender]);
    const { ids } = mount;
    accepted(await mount.navigate(1, "/projects/7/settings"));
    const b = issuedId(await mount.issue(1, ids.settings));
    await mount.open(b, []);
    expect(mount.settle(b, "complete")).toEqual({
      revision: 1,
      kind: "settled",
      outcome: "complete",
    });
    const bootstrap = mount.host.confirmedRoute(mount.mountId);
    expect(bootstrap?.url).toEqual({ pathname: "/projects/7/tasks", search: "" });
    // C does not adopt B: B's completed level is dropped, not retired, and its receipt is late.
    accepted(await mount.navigate(2, "/projects/8/tasks"));
    expect(mount.receipt(1, "/projects/7/settings", [b])).toMatchObject({
      kind: "route-receipt-refused",
      reason: "superseded",
    });
    expect(mount.host.confirmedRoute(mount.mountId)).toEqual(bootstrap);
    expect(mount.settle(b, "complete")).toEqual({
      revision: 1,
      kind: "settled",
      outcome: "complete",
    });
    const levels = [
      issuedId(await mount.issue(2, ids.project)),
      issuedId(await mount.issue(2, ids.tasks)),
    ];
    for (const id of levels) {
      await mount.open(id, []);
      mount.settle(id, "complete");
    }
    const confirmed = mount.receipt(2, "/projects/8/tasks", levels);
    expect(confirmed).toMatchObject({
      kind: "route-confirmed",
      route: { url: { pathname: "/projects/8/tasks" } },
    });
    expect(mount.receipt(2, "/projects/8/tasks", levels)).toEqual(confirmed);
    expect(mount.receipt(1, "/projects/7/settings", [b])).toMatchObject({ reason: "superseded" });
    expect(mount.host.confirmedRoute(mount.mountId)?.url).toEqual({
      pathname: "/projects/8/tasks",
      search: "",
    });
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
  }, 120_000);

  // Backlog #992 (PROVING TEST, before confirmed-route output is reused): a location-marked level
  // renders the URL it was issued for, so the host must not let another URL adopt it.
  test.skip("#992: a location-marked level's in-flight delivery is not adopted for another URL", async () => {
    const mount = await routedMount(
      [
        async (request) => {
          await request.emit.record({
            type: "start",
            id: request.frameId,
            version: request.version,
          });
          return new Promise<never>(() => undefined);
        },
      ],
      {
        sources: [
          {
            ...ROUTED[0]!,
            source: ROUTED[0]!.source
              .replace(
                `import { createRouter } from "@solidjs/router";`,
                `import { createRouter, useLocation } from "@solidjs/router";`,
              )
              .replace(
                `return <section>{props.params.id}`,
                `return <section>{props.params.id}{useLocation().pathname}`,
              ),
          },
        ],
      },
    );
    const { ids } = mount;
    accepted(await mount.navigate(1, "/projects/8/settings"));
    const project = issuedId(await mount.issue(1, ids.project));
    void mount.open(project, []);
    expect(await mount.navigate(2, "/projects/8/tasks", [project])).toMatchObject({
      reason: "adoption",
    });
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
  });

  test("C adopts B's in-flight level it also needs and retires the rest", async () => {
    let releaseProject!: () => void;
    const projectHeld = new Promise<void>((resolve) => {
      releaseProject = resolve;
    });
    let settingsAborted = false;
    let projectAborted = false;
    const mount = await routedMount([
      async (request) => {
        await request.emit.record({ type: "start", id: request.frameId, version: request.version });
        request.signal.addEventListener(
          "abort",
          () => {
            projectAborted = true;
          },
          { once: true },
        );
        await projectHeld;
        await request.emit.record({
          id: request.frameId,
          version: request.version,
          r: { ":complete": true },
        });
        return { kind: "complete" };
      },
      async (request) => {
        request.signal.addEventListener(
          "abort",
          () => {
            settingsAborted = true;
          },
          { once: true },
        );
        return new Promise<never>(() => undefined);
      },
      completeRender,
    ]);
    const { ids } = mount;
    const b = accepted(await mount.navigate(1, "/projects/8/settings"));
    const project = issuedId(await mount.issue(1, ids.project));
    const settings = issuedId(await mount.issue(1, ids.settings));
    const projectFrames: UiDeliveryFrameV1[] = [];
    const projectOpen = mount.open(project, projectFrames);
    void mount.open(settings, []);
    await expect.poll(() => projectFrames.length).toBe(3);
    const c = accepted(await mount.navigate(2, "/projects/8/tasks", [project]));
    expect(c.adopted).toEqual([project]);
    expect([projectAborted, settingsAborted]).toEqual([false, true]);
    // The adopted delivery keeps its issuing epoch and route in its open; C's level set holds it.
    expect((projectFrames[0] as UiDeliveryOpenV1).navigation?.epoch).toBe(1);
    expect(() =>
      checkUiNavigationOpenV1(projectFrames[0] as UiDeliveryOpenV1, {
        admission: b,
        target: b.levels[0] as UiRouteLevelTargetV1,
      }),
    ).not.toThrow();
    expect(await mount.issue(2, ids.project)).toMatchObject({
      kind: "refused",
      reason: "navigation-target",
    });
    const tasks = issuedId(await mount.issue(2, ids.tasks));
    await mount.open(tasks, []);
    releaseProject();
    expect(await projectOpen).toBe(true);
    expect(projectFrames.at(-1)?.kind).toBe("delivery-complete");
    for (const id of [project, tasks])
      expect(mount.settle(id, "complete")).toMatchObject({ outcome: "complete" });
    expect(mount.settle(settings, "complete")).toMatchObject({ outcome: "superseded" });
    expect(mount.receipt(2, "/projects/8/tasks", [project, tasks])).toMatchObject({
      kind: "route-confirmed",
    });
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
  }, 120_000);

  test("navigation retires an in-flight same-image refresh without draining it; the mount turn is free at once", async () => {
    let refreshAborted = false;
    const mount = await routedMount([
      async (request) => {
        await request.emit.record({ type: "start", id: request.frameId, version: request.version });
        request.signal.addEventListener(
          "abort",
          () => {
            refreshAborted = true;
          },
          { once: true },
        );
        return new Promise<never>(() => undefined);
      },
      completeRender,
    ]);
    retainOutcome(mount.host, mount.mountId, mount.image.imageId, "invocation-1", {
      sessionId: "session",
      incarnation: 1,
    });
    const refresh = issuedId(
      await mount.host.issue({
        revision: 1,
        kind: "issue",
        mountId: mount.mountId,
        trigger: { kind: "durable-action", invocationId: "invocation-1" },
      }),
    );
    const refreshFrames: UiDeliveryFrameV1[] = [];
    void mount.open(refresh, refreshFrames).catch(() => undefined);
    await expect.poll(() => refreshFrames.length).toBe(3);
    accepted(await mount.navigate(1, "/projects/7/settings"));
    expect(refreshAborted).toBe(true);
    expect(mount.settle(refresh, "complete")).toEqual({
      revision: 1,
      kind: "settled",
      outcome: "superseded",
    });
    expect(mount.settle(refresh, "superseded")).toEqual({
      revision: 1,
      kind: "settled",
      outcome: "superseded",
    });
    // A later refresh renders the current destination, not the captured departed route, and does
    // not wait for the obsolete producer, which never returns.
    retainOutcome(mount.host, mount.mountId, mount.image.imageId, "invocation-2", {
      sessionId: "session",
      incarnation: 1,
    });
    const next = issuedId(
      await mount.host.issue({
        revision: 1,
        kind: "issue",
        mountId: mount.mountId,
        trigger: { kind: "durable-action", invocationId: "invocation-2" },
      }),
    );
    const nextFrames: UiDeliveryFrameV1[] = [];
    expect(await mount.open(next, nextFrames)).toBe(true);
    expect(nextFrames[0]).toMatchObject({
      kind: "delivery-open",
      navigation: null,
      route: { pathname: "/projects/7/settings", routeId: mount.ids.settings },
    });
    expect(mount.requests.at(-1)).toMatchObject({
      target: { kind: "entry" },
      url: "http://127.0.0.1:4100/projects/7/settings",
    });
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
  }, 120_000);

  test("a search-declaring level's args carry the image schema's validated output; the await is fenced", async () => {
    const asked: Parameters<LevelSearch>[0][] = [];
    let hold: (() => void) | undefined;
    const levelSearch: LevelSearch = async (request) => {
      asked.push(request);
      if (request.url.includes("slow"))
        await new Promise<void>((resolve) => {
          hold = resolve;
        });
      return Object.fromEntries(
        request.routeIds.map((routeId) => [
          routeId,
          { z: 1, q: new URL(request.url).searchParams.get("q") },
        ]),
      );
    };
    const mount = await routedMount([completeRender], { levelSearch });
    const { ids } = mount;
    const find = (epoch: number, search: string) =>
      mount.host.navigate({
        revision: 1,
        kind: "navigate",
        mountId: mount.mountId,
        intent: {
          revision: 1,
          kind: "navigation-intent",
          epoch,
          url: { pathname: "/projects/7/find", search },
          adopt: [],
        },
      });
    const admission = accepted(await find(1, "?q=needle"));
    // Only the search-declaring level asks; its output is canonical JSON in its target and address.
    expect(asked.map((request) => [request.url, request.routeIds])).toEqual([
      ["http://127.0.0.1:4100/projects/7/find?q=needle", [ids.find]],
    ]);
    const target = admission.levels.find((level) => level.routeId === ids.find)!;
    expect(JSON.stringify(target.search)).toBe('{"q":"needle","z":1}');
    expect(admission.levels.find((level) => level.routeId === ids.project)).not.toHaveProperty(
      "search",
    );
    const level = issuedId(await mount.issue(1, ids.find));
    const frames: UiDeliveryFrameV1[] = [];
    await mount.open(level, frames);
    expect(mount.requests.at(-1)).toMatchObject({
      target: { kind: "route-level", routeId: ids.find, search: { q: "needle", z: 1 } },
      frameId: uiRouteLevelFrameAddressV1(target),
    });

    // An intent whose schema answer arrives after a newer intent was accepted is superseded.
    const slow = find(2, "?q=slow");
    await expect.poll(() => hold).toBeDefined();
    accepted(await mount.navigate(3, "/projects/7/tasks"));
    hold!();
    expect(await slow).toMatchObject({
      kind: "navigation-refused",
      epoch: 2,
      reason: "superseded",
    });
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });

    // Without a schema answer the level cannot be addressed: unsupported, never a guess.
    const bare = await routedMount([]);
    expect(
      await bare.host.navigate({
        revision: 1,
        kind: "navigate",
        mountId: bare.mountId,
        intent: {
          revision: 1,
          kind: "navigation-intent",
          epoch: 1,
          url: { pathname: "/projects/7/find", search: "?q=x" },
          adopt: [],
        },
      }),
    ).toMatchObject({ kind: "navigation-refused", reason: "unsupported" });
    bare.host.retire({ revision: 1, kind: "retire", mountId: bare.mountId });
  }, 120_000);

  test("a promotion issued while navigate awaits its search schema is never retired as a same-image refresh", async () => {
    let hold: (() => void) | undefined;
    const levelSearch: LevelSearch = async (request) => {
      await new Promise<void>((resolve) => {
        hold = resolve;
      });
      return Object.fromEntries(request.routeIds.map((routeId) => [routeId, { q: "x" }]));
    };
    const mount = await routedMount([completeRender], { levelSearch, successor: true });
    const b = mount.successor!;
    const intent = mount.host.navigate({
      revision: 1,
      kind: "navigate",
      mountId: mount.mountId,
      intent: {
        revision: 1,
        kind: "navigation-intent",
        epoch: 1,
        url: { pathname: "/projects/7/find", search: "?q=x" },
        adopt: [],
      },
    });
    await expect.poll(() => hold).toBeDefined();
    const [aPlan, bPlan] = [mount.image.selected.uiPlan!.plan, b.selected.uiPlan!.plan];
    const nextSites = bPlan.sites.filter((site) => site.placement === "server");
    const promotion = issuedId(
      await mount.host.issue({
        revision: 1,
        kind: "issue",
        mountId: mount.mountId,
        trigger: {
          kind: "promotion",
          versionId: selectedArtifactExecutionSlotOf(b.selected)!.artifact.v,
          cursor: { epoch: "epoch-1", seq: 2 },
          promotionProof: {
            previousRosterId: aPlan.sourceRosterId,
            nextRosterId: bPlan.sourceRosterId,
            correspondingServerSites: aPlan.sites
              .filter((site) => site.placement === "server")
              .map((site, index) => ({ previous: site.site, next: nextSites[index]!.site })),
            stylesheetEqual: true,
          },
        },
      }),
    );
    hold!();
    // The intent would mix two images: refused, and the promotion keeps its delivery rights.
    expect(await intent).toMatchObject({
      kind: "navigation-refused",
      epoch: 1,
      reason: "image-unavailable",
    });
    const frames: UiDeliveryFrameV1[] = [];
    expect(await mount.open(promotion, frames)).toBe(true);
    expect(frames[0]).toMatchObject({ kind: "delivery-open", releaseImageId: b.imageId });
    expect(frames.at(-1)?.kind).toBe("delivery-complete");
    expect(mount.settle(promotion, "complete")).toMatchObject({
      kind: "settled",
      outcome: "complete",
    });
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
  }, 120_000);

  test("a levelled promotion streams every level under B and commits B at its receipt; a newer intent first ends B's hold", async () => {
    const failing: Render = async (request) => {
      await request.emit.record({ type: "start", id: request.frameId, version: request.version });
      await request.emit.record({
        id: request.frameId,
        version: request.version,
        r: { "": { kind: "html", value: "<p>torn</p>" } },
      });
      return { kind: "refused", reason: "worker-failed" };
    };
    const mount = await routedMount([completeRender, completeRender, failing], { successor: true });
    const { ids } = mount;
    const b = mount.successor!;
    const [aPlan, bPlan] = [mount.image.selected.uiPlan!.plan, b.selected.uiPlan!.plan];
    const nextSites = bPlan.sites.filter((site) => site.placement === "server");
    const proof = {
      previousRosterId: aPlan.sourceRosterId,
      nextRosterId: bPlan.sourceRosterId,
      stylesheetEqual: true as const,
      correspondingServerSites: aPlan.sites
        .filter((site) => site.placement === "server")
        .map((site, index) => ({ previous: site.site, next: nextSites[index]!.site })),
    };
    const cursor = { epoch: "epoch-1", seq: 2 };
    const promote = (epoch: number, pathname: string, promotionProof = proof) =>
      mount.host.navigate({
        revision: 1,
        kind: "navigate",
        mountId: mount.mountId,
        intent: {
          revision: 1,
          kind: "navigation-intent",
          epoch,
          url: { pathname, search: "" },
          adopt: [],
          promotion: cursor,
        },
        promotion: {
          versionId: selectedArtifactExecutionSlotOf(b.selected)!.artifact.v,
          cursor,
          promotionProof,
        },
      });
    // Without a certified correspondence B is not a streamed successor of this document.
    expect(
      await promote(1, "/projects/7/tasks", { ...proof, nextRosterId: aPlan.sourceRosterId }),
    ).toMatchObject({ kind: "navigation-refused", reason: "unsupported" });
    expect(mount.liveOf(b.imageId)).toBe(0);
    const first = accepted(await promote(1, "/projects/7/tasks"));
    expect(first).toMatchObject({
      releaseImageId: b.imageId,
      route: { pathname: "/projects/7/tasks" },
    });
    expect(first.levels.map((level) => level.routeId)).toEqual([ids.project, ids.tasks]);
    expect(mount.liveOf(b.imageId)).toBeGreaterThan(0);
    const discard = (epoch: number) =>
      mount.host.discardPromotion({
        revision: 1,
        kind: "discard-promotion",
        mountId: mount.mountId,
        epoch,
      });
    const confirmedA = mount.host.confirmedRoute(mount.mountId);
    const pinsA = mount.liveOf(mount.image.imageId);
    expect(discard(2)).toMatchObject({ kind: "promotion-discard-refused" });
    expect(discard(1)).toEqual({ revision: 1, kind: "promotion-discarded", epoch: 1 });
    expect(mount.liveOf(b.imageId)).toBe(0);
    expect(mount.liveOf(mount.image.imageId)).toBe(pinsA);
    expect(mount.host.confirmedRoute(mount.mountId)).toEqual(confirmedA);
    expect(
      mount.host.routeReceipt({
        revision: 1,
        kind: "route-receipt",
        mountId: mount.mountId,
        receipt: {
          revision: 1,
          kind: "route-receipt",
          epoch: 1,
          url: { pathname: "/projects/7/tasks", search: "" },
          releaseImageId: b.imageId,
          deliveries: [],
        },
      }),
    ).toMatchObject({ kind: "route-receipt-refused", reason: "superseded" });
    expect(discard(1)).toMatchObject({ kind: "promotion-discard-refused" });
    // A fresh route intent stays on A after the browser discarded B's admission: it admits on A and B's hold ends.
    const route = accepted(await mount.navigate(2, "/projects/7/settings"));
    expect(route.releaseImageId).toBe(mount.image.imageId);
    expect(await mount.issue(1, ids.tasks)).toMatchObject({
      kind: "refused",
      reason: "navigation-superseded",
    });
    expect(mount.liveOf(b.imageId)).toBe(0);

    // The promotion runs again at the newest destination; its levels stream B, predecessor A.
    accepted(await promote(3, "/projects/7/settings"));
    expect(discard(1)).toMatchObject({ kind: "promotion-discard-refused" });
    expect(mount.liveOf(b.imageId)).toBeGreaterThan(0);
    const abandoned = issuedId(await mount.issue(3, ids.settings));
    expect(discard(3)).toMatchObject({ kind: "promotion-discarded" });
    expect(mount.liveOf(b.imageId)).toBe(0);
    expect(await mount.open(abandoned, [])).toBe(false);
    expect(mount.settle(abandoned, "complete")).toMatchObject({ outcome: "superseded" });
    const again = accepted(await promote(4, "/projects/7/settings"));
    const levels = [
      issuedId(await mount.issue(4, ids.project)),
      issuedId(await mount.issue(4, ids.settings)),
    ];
    for (const id of levels) {
      const frames: UiDeliveryFrameV1[] = [];
      expect(await mount.open(id, frames)).toBe(true);
      expect(frames[0]).toMatchObject({
        kind: "delivery-open",
        releaseImageId: b.imageId,
        predecessorImageId: mount.image.imageId,
        cursor,
        clientScopeEpoch: again.clientScopeEpoch,
      });
      expect(mount.settle(id, "complete")).toMatchObject({ kind: "settled", outcome: "complete" });
    }
    expect(mount.requests.slice(-2).map((request) => request.releaseImageId)).toEqual([
      b.imageId,
      b.imageId,
    ]);
    // Only the receipt naming B's image commits B as the mount's image, release cursor and scope.
    expect(
      mount.host.routeReceipt({
        revision: 1,
        kind: "route-receipt",
        mountId: mount.mountId,
        receipt: {
          revision: 1,
          kind: "route-receipt",
          epoch: 4,
          url: { pathname: "/projects/7/settings", search: "" },
          releaseImageId: b.imageId,
          deliveries: [...levels].sort(),
        },
      }),
    ).toMatchObject({ kind: "route-confirmed", route: { releaseImageId: b.imageId } });
    expect(mount.host.confirmedRoute(mount.mountId)).toMatchObject({
      releaseImageId: b.imageId,
      url: { pathname: "/projects/7/settings", search: "" },
    });
    const next = accepted(await mount.navigate(5, "/projects/7/tasks"));
    expect(next.releaseImageId).toBe(b.imageId);
    // A route level failing after application recovers the host's confirmed route: URL and image.
    const torn = issuedId(await mount.issue(5, ids.tasks));
    const tornFrames: UiDeliveryFrameV1[] = [];
    expect(await mount.open(torn, tornFrames)).toBe(true);
    expect(tornFrames.at(-1)).toMatchObject({ kind: "delivery-abort", reason: "render-failed" });
    expect(mount.settle(torn, "terminal")).toMatchObject({ kind: "settled", outcome: "terminal" });
    expect(
      mount.host.recover({
        revision: 1,
        kind: "recover",
        mountId: mount.mountId,
        deliveryId: torn,
        attemptId: `pba1_${"4".repeat(32)}`,
      }),
    ).toMatchObject({
      kind: "reserved",
      releaseImageId: b.imageId,
      url: { pathname: "/projects/7/settings", search: "" },
    });
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
    expect(mount.live()).toBe(0);
  }, 120_000);

  test("discarding a pending promotion releases B before route validation returns and fences its late admission", async () => {
    let finish!: () => void;
    let searching = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const mount = await routedMount([], {
      successor: true,
      levelSearch: async () => {
        await searching;
        return {};
      },
    });
    const b = mount.successor!;
    const [aPlan, bPlan] = [mount.image.selected.uiPlan!.plan, b.selected.uiPlan!.plan];
    const nextSites = bPlan.sites.filter((site) => site.placement === "server");
    const cursor = { epoch: "epoch-1", seq: 2 };
    const promotion = {
      versionId: selectedArtifactExecutionSlotOf(b.selected)!.artifact.v,
      cursor,
      promotionProof: {
        previousRosterId: aPlan.sourceRosterId,
        nextRosterId: bPlan.sourceRosterId,
        stylesheetEqual: true as const,
        correspondingServerSites: aPlan.sites
          .filter((site) => site.placement === "server")
          .map((site, index) => ({ previous: site.site, next: nextSites[index]!.site })),
      },
    };
    const request = {
      revision: 1 as const,
      kind: "navigate" as const,
      mountId: mount.mountId,
      promotion,
      intent: {
        revision: 1 as const,
        kind: "navigation-intent" as const,
        epoch: 1,
        url: { pathname: "/projects/7/find", search: "" },
        adopt: [],
        promotion: cursor,
      },
    };
    const confirmedA = mount.host.confirmedRoute(mount.mountId);
    const pinsA = mount.liveOf(mount.image.imageId);
    const late = mount.host.navigate(request);
    expect(mount.liveOf(b.imageId)).toBeGreaterThan(0);
    expect(
      mount.host.discardPromotion({
        revision: 1,
        kind: "discard-promotion",
        mountId: mount.mountId,
        epoch: 1,
      }),
    ).toEqual({ revision: 1, kind: "promotion-discarded", epoch: 1 });
    expect(mount.liveOf(b.imageId)).toBe(0);
    expect(mount.liveOf(mount.image.imageId)).toBe(pinsA);
    expect(mount.host.confirmedRoute(mount.mountId)).toEqual(confirmedA);
    finish();
    expect(await late).toMatchObject({ kind: "navigation-refused", reason: "superseded" });
    expect(await mount.host.navigate(request)).toMatchObject({
      kind: "navigation-refused",
      reason: "superseded",
    });
    expect(mount.liveOf(b.imageId)).toBe(0);
    expect(accepted(await mount.navigate(2, "/projects/7/settings")).releaseImageId).toBe(
      mount.image.imageId,
    );

    // A newer pending admission owns a separate hold, even when it targets the same successor.
    // Discard the admitted attempt now; the pending attempt then refuses on its own validation.
    accepted(
      await mount.host.navigate({
        ...request,
        intent: { ...request.intent, epoch: 3, url: { pathname: "/projects/7/tasks", search: "" } },
      }),
    );
    const admittedPins = mount.liveOf(b.imageId);
    searching = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const pending = mount.host.navigate({ ...request, intent: { ...request.intent, epoch: 4 } });
    expect(mount.liveOf(b.imageId)).toBe(admittedPins + 1);
    const remainingA = mount.liveOf(mount.image.imageId);
    expect(
      mount.host.discardPromotion({
        revision: 1,
        kind: "discard-promotion",
        mountId: mount.mountId,
        epoch: 3,
      }),
    ).toEqual({ revision: 1, kind: "promotion-discarded", epoch: 3 });
    expect(mount.liveOf(b.imageId)).toBe(1); // only the pending admission's own pin
    expect(mount.liveOf(mount.image.imageId)).toBe(remainingA);
    expect(mount.host.confirmedRoute(mount.mountId)).toEqual(confirmedA);
    expect(await mount.issue(3, mount.ids.tasks)).toMatchObject({
      kind: "refused",
      reason: "navigation-superseded",
    });
    finish();
    expect(await pending).toMatchObject({ kind: "navigation-refused", reason: "unsupported" });
    expect(mount.liveOf(b.imageId)).toBe(0);
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
    expect(mount.live()).toBe(0);
  }, 120_000);

  test("a handoff after a promotion applied reserves B at the newest URL and retires every delivery", async () => {
    let held!: () => void;
    const holding: Render = async (request) => {
      await request.emit.record({ type: "start", id: request.frameId, version: request.version });
      await request.emit.record({
        id: request.frameId,
        version: request.version,
        r: { "": { kind: "html", value: "<p>B</p>" } },
      });
      await new Promise<void>((resolve) => {
        held = resolve;
      });
      return { kind: "complete" };
    };
    const mount = await routedMount([holding], { successor: true });
    const { ids } = mount;
    const b = mount.successor!;
    const [aPlan, bPlan] = [mount.image.selected.uiPlan!.plan, b.selected.uiPlan!.plan];
    const nextSites = bPlan.sites.filter((site) => site.placement === "server");
    const cursor = { epoch: "epoch-1", seq: 2 };
    accepted(
      await mount.host.navigate({
        revision: 1,
        kind: "navigate",
        mountId: mount.mountId,
        intent: {
          revision: 1,
          kind: "navigation-intent",
          epoch: 1,
          url: { pathname: "/projects/7/tasks", search: "" },
          adopt: [],
          promotion: cursor,
        },
        promotion: {
          versionId: selectedArtifactExecutionSlotOf(b.selected)!.artifact.v,
          cursor,
          promotionProof: {
            previousRosterId: aPlan.sourceRosterId,
            nextRosterId: bPlan.sourceRosterId,
            stylesheetEqual: true,
            correspondingServerSites: aPlan.sites
              .filter((site) => site.placement === "server")
              .map((site, index) => ({ previous: site.site, next: nextSites[index]!.site })),
          },
        },
      }),
    );
    const level = issuedId(await mount.issue(1, ids.tasks));
    const frames: UiDeliveryFrameV1[] = [];
    const opening = mount.open(level, frames);
    await expect.poll(() => frames.length).toBeGreaterThan(2);
    const handoff = mount.host.handoff({
      revision: 1,
      kind: "handoff",
      mountId: mount.mountId,
      attemptId: `pba1_${"3".repeat(32)}`,
      url: { pathname: "/projects/8/settings", search: "?tab=1" },
    });
    // The one coherent image the host holds for the mount is B; the URL is the newest destination.
    expect(handoff).toMatchObject({
      kind: "reserved",
      releaseImageId: b.imageId,
      url: { pathname: "/projects/8/settings", search: "?tab=1" },
    });
    expect(mount.reserved).toEqual([b.imageId]);
    // B's level was retired without waiting for its producer; it is not a failed transition.
    expect(mount.settle(level, "complete")).toEqual({
      revision: 1,
      kind: "settled",
      outcome: "superseded",
    });
    expect(mount.liveOf(b.imageId)).toBe(0);
    held();
    await opening.catch(() => undefined);
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
  }, 120_000);

  test("B's hold ends when a promotion level is released or fails, and at exact recovery", async () => {
    let finishSearch!: () => void;
    const searching = new Promise<void>((resolve) => {
      finishSearch = resolve;
    });
    const mount = await routedMount(
      [completeRender, completeRender, completeRender, completeRender],
      {
        successor: true,
        retainReservations: true,
        levelSearch: async () => {
          await searching;
          return {};
        },
      },
    );
    const { ids } = mount;
    const b = mount.successor!;
    const [aPlan, bPlan] = [mount.image.selected.uiPlan!.plan, b.selected.uiPlan!.plan];
    const nextSites = bPlan.sites.filter((site) => site.placement === "server");
    const cursor = { epoch: "epoch-1", seq: 2 };
    const promote = (epoch: number) =>
      mount.host.navigate({
        revision: 1,
        kind: "navigate",
        mountId: mount.mountId,
        intent: {
          revision: 1,
          kind: "navigation-intent",
          epoch,
          url: { pathname: "/projects/7/tasks", search: "" },
          adopt: [],
          promotion: cursor,
        },
        promotion: {
          versionId: selectedArtifactExecutionSlotOf(b.selected)!.artifact.v,
          cursor,
          promotionProof: {
            previousRosterId: aPlan.sourceRosterId,
            nextRosterId: bPlan.sourceRosterId,
            stylesheetEqual: true,
            correspondingServerSites: aPlan.sites
              .filter((site) => site.placement === "server")
              .map((site, index) => ({ previous: site.site, next: nextSites[index]!.site })),
          },
        },
      });
    // A level refused before application ends the attempt: B is no longer held, nothing issues under it.
    accepted(await promote(1));
    expect(mount.liveOf(b.imageId)).toBeGreaterThan(0);
    const refused = issuedId(await mount.issue(1, ids.tasks));
    expect(mount.settle(refused, "released")).toMatchObject({
      kind: "settled",
      outcome: "released",
    });
    expect(mount.liveOf(b.imageId)).toBe(0);
    expect(await mount.issue(1, ids.project)).toMatchObject({
      kind: "refused",
      reason: "navigation-superseded",
    });

    // Every level completed under B but its receipt was refused: the browser fails the transition on
    // a completed level. The recovery target is the confirmed route on A, and B's hold ends.
    accepted(await promote(2));
    const levels = [
      issuedId(await mount.issue(2, ids.project)),
      issuedId(await mount.issue(2, ids.tasks)),
    ];
    for (const id of levels) {
      expect(await mount.open(id, [])).toBe(true);
      expect(mount.settle(id, "complete")).toMatchObject({ kind: "settled", outcome: "complete" });
    }
    expect(
      mount.host.routeReceipt({
        revision: 1,
        kind: "route-receipt",
        mountId: mount.mountId,
        receipt: {
          revision: 1,
          kind: "route-receipt",
          epoch: 2,
          url: { pathname: "/projects/7/tasks", search: "" },
          releaseImageId: b.imageId,
          deliveries: [levels[0]!],
        },
      }),
    ).toMatchObject({ kind: "route-receipt-refused" });
    expect(mount.settle(levels[1]!, "terminal")).toMatchObject({ kind: "terminal" });
    expect(mount.liveOf(b.imageId)).toBeGreaterThan(0);
    expect(
      mount.host.recover({
        revision: 1,
        kind: "recover",
        mountId: mount.mountId,
        deliveryId: levels[1]!,
        attemptId: `pba1_${"6".repeat(32)}`,
      }),
    ).toMatchObject({
      kind: "reserved",
      releaseImageId: mount.image.imageId,
      url: { pathname: "/projects/7/tasks", search: "" },
    });
    expect(mount.liveOf(b.imageId)).toBe(0);
    mount.reservationPins.splice(0).forEach((pin) => pin.release());

    // Move the confirmed route away from bootstrap before another promotion loses all issued
    // levels. The epoch recovers this route without inventing a replacement delivery or URL.
    accepted(await mount.navigate(3, "/projects/7/settings"));
    const confirmed = [
      issuedId(await mount.issue(3, ids.project)),
      issuedId(await mount.issue(3, ids.settings)),
    ];
    for (const id of confirmed) {
      expect(await mount.open(id, [])).toBe(true);
      mount.settle(id, "complete");
    }
    expect(mount.receipt(3, "/projects/7/settings", confirmed)).toMatchObject({
      kind: "route-confirmed",
    });
    accepted(await promote(4));
    for (const route of [ids.project, ids.tasks]) {
      const id = issuedId(await mount.issue(4, route));
      expect(mount.settle(id, "superseded")).toMatchObject({ outcome: "superseded" });
    }
    const recover = {
      revision: 1 as const,
      kind: "recover" as const,
      mountId: mount.mountId,
      epoch: 4,
      attemptId: `pba1_${"7".repeat(32)}` as const,
    };
    const before = mount.live();
    for (const request of [
      { ...recover, epoch: 3 },
      { ...recover, epoch: 5 },
      { ...recover, mountId: `udm1_${"0".repeat(32)}` },
    ]) {
      expect(mount.host.recover(request)).toMatchObject({ kind: "unavailable" });
      expect(mount.live()).toBe(before);
    }
    mount.reservationRefusals.push(true);
    expect(mount.host.recover(recover)).toMatchObject({ kind: "unavailable" });
    expect(mount.live()).toBe(before);
    expect(mount.liveOf(b.imageId)).toBeGreaterThan(0);
    expect(mount.host.confirmedRoute(mount.mountId)?.url.pathname).toBe("/projects/7/settings");
    // This admission is waiting for the image's search schema when recovery retires its mount.
    const lateAdmission = mount.navigate(5, "/projects/7/find");
    expect(mount.host.recover(recover)).toMatchObject({
      kind: "reserved",
      releaseImageId: mount.image.imageId,
      url: { pathname: "/projects/7/settings", search: "" },
    });
    expect(mount.liveOf(b.imageId)).toBe(0);
    expect(mount.liveOf(mount.image.imageId)).toBe(1); // only the exact reload reservation survives
    expect(
      mount.host.routeReceipt({
        revision: 1,
        kind: "route-receipt",
        mountId: mount.mountId,
        receipt: {
          revision: 1,
          kind: "route-receipt",
          epoch: 4,
          releaseImageId: b.imageId,
          url: { pathname: "/projects/7/tasks", search: "" },
          deliveries: [],
        },
      }),
    ).toMatchObject({ kind: "route-receipt-refused", reason: "superseded" });
    expect(await mount.issue(4, ids.tasks)).toMatchObject({ kind: "refused" });
    finishSearch();
    expect(await lateAdmission).toMatchObject({
      kind: "navigation-refused",
      reason: "image-unavailable",
    });
    expect(await promote(5)).toMatchObject({ kind: "navigation-refused" });
    expect(mount.host.recover(recover)).toMatchObject({ kind: "unavailable" });
    mount.reservationPins.splice(0).forEach((pin) => pin.release());
    expect(mount.live()).toBe(0);
  }, 120_000);

  test("a successor that introduces authored matchFilters is no streamed successor: the promotion reloads", async () => {
    const mount = await routedMount([], {
      successor: true,
      successorEdit: (source) =>
        source.replace(
          `path: "/projects/:id", component: Project,`,
          `path: "/projects/:id", component: Project, matchFilters: { id: ["7"] },`,
        ),
    });
    const b = mount.successor!;
    const [aPlan, bPlan] = [mount.image.selected.uiPlan!.plan, b.selected.uiPlan!.plan];
    expect(bPlan.routes!.filter((route) => route.matchFilters === true)).toHaveLength(1);
    const nextSites = bPlan.sites.filter((site) => site.placement === "server");
    const cursor = { epoch: "epoch-1", seq: 2 };
    expect(
      await mount.host.navigate({
        revision: 1,
        kind: "navigate",
        mountId: mount.mountId,
        intent: {
          revision: 1,
          kind: "navigation-intent",
          epoch: 1,
          url: { pathname: "/projects/7/tasks", search: "" },
          adopt: [],
          promotion: cursor,
        },
        promotion: {
          versionId: selectedArtifactExecutionSlotOf(b.selected)!.artifact.v,
          cursor,
          promotionProof: {
            previousRosterId: aPlan.sourceRosterId,
            nextRosterId: bPlan.sourceRosterId,
            stylesheetEqual: true,
            correspondingServerSites: aPlan.sites
              .filter((site) => site.placement === "server")
              .map((site, index) => ({ previous: site.site, next: nextSites[index]!.site })),
          },
        },
      }),
    ).toEqual({ revision: 1, kind: "navigation-refused", epoch: 1, reason: "unsupported" });
    expect(mount.liveOf(b.imageId)).toBe(0);
    // A stays navigable in place.
    expect(accepted(await mount.navigate(2, "/projects/7/settings")).releaseImageId).toBe(
      mount.image.imageId,
    );
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
  }, 120_000);

  test("an authored level render error reaches the browser as the level's error record with the terminal witness", async () => {
    const mount = await routedMount([], { worker: true });
    const { ids } = mount;
    const b = accepted(await mount.navigate(1, "/projects/7/broken"));
    const broken = b.levels.at(-1)!;
    expect(broken.routeId).not.toBe(ids.project);
    const delivery = issuedId(await mount.issue(1, broken.routeId));
    const frames: UiDeliveryFrameV1[] = [];
    expect(await mount.open(delivery, frames)).toBe(true);
    const transcript = new UiDeliveryTranscriptV1();
    for (const frame of frames) transcript.accept(frame);
    // Not `delivery-abort render-failed`: valid authored error UI is a completed delivery whose
    // native records end with the whole Frame's `:error` record, then native `:complete`.
    expect(frames.at(-1)?.kind).toBe("delivery-complete");
    const envelopes = frames.filter((frame) => frame.kind === "record-envelope");
    // Router next.39+ registers a render link handler, so the level first ships its `links` record.
    expect(envelopes.map((frame) => [frame.nativeKind, frame.address])).toEqual([
      ["start", null],
      ["data", "links"],
      ["records", null],
      ["records", null],
    ]);
    const error = frames.filter((frame) => frame.kind === "native-record")[2]!;
    expect(JSON.parse(error.payload)).toEqual({
      id: uiRouteLevelFrameAddressV1(broken),
      version: expect.any(Number),
      r: { ":error": { message: expect.any(String) } },
    });
    expect(mount.settle(delivery, "complete")).toMatchObject({
      kind: "settled",
      outcome: "complete",
    });
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
  }, 120_000);

  test("a project with authored matchFilters streams no navigation, not even through an unfiltered branch", async () => {
    // `/numbered/:n` is filtered beside the catch-all `/*rest`: for `/projects/7/numbered/abc` the
    // image's Router picks the catch-all while a Router over the sealed tree picks `numbered/:n`.
    const mount = await routedMount([], {
      sources: [
        {
          ...ROUTED[0]!,
          source: ROUTED[0]!.source
            .replace(
              "const Router = createRouter",
              "export function Numbered() { return <p>numbered</p>; }\n" +
                "  export function Rest() { return <p>rest</p>; }\n  const Router = createRouter",
            )
            .replace(
              `{ path: "/broken", component: Broken },`,
              `{ path: "/broken", component: Broken },
    { path: "/numbered/:n", component: Numbered, matchFilters: { n: ["12", "13"] } }, { path: "/*rest", component: Rest },`,
            ),
        },
      ],
    });
    const plan = mount.image.selected.uiPlan!.plan;
    expect(plan.routes!.filter((route) => route.matchFilters === true)).toHaveLength(1);
    for (const [epoch, pathname] of [
      [1, "/projects/7/numbered/12"],
      [2, "/projects/7/numbered/abc"],
      [3, "/projects/7/settings"],
    ] as const) {
      expect(await mount.navigate(epoch, pathname)).toEqual({
        revision: 1,
        kind: "navigation-refused",
        epoch,
        reason: "unsupported",
      });
    }
    // Nothing was accepted, so no level can be issued.
    expect(await mount.issue(3, mount.ids.settings)).toMatchObject({
      kind: "refused",
      reason: "navigation-superseded",
    });
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
  }, 120_000);

  test("refuses navigation for an image without route facts and answers intents and receipts over the host route", async () => {
    const bare = await routedMount([], { withoutRoutes: true });
    expect(await bare.navigate(1, "/projects/7/settings")).toEqual({
      revision: 1,
      kind: "navigation-refused",
      epoch: 1,
      reason: "unsupported",
    });
    bare.host.retire({ revision: 1, kind: "retire", mountId: bare.mountId });

    const mount = await routedMount([]);
    const post = async (
      kind: "navigate" | "route-receipt" | "recover" | "discard-promotion",
      body: unknown,
    ) => {
      const req = hostRequestOf(
        new Request(`http://127.0.0.1${UI_DELIVERY_HOST_PATHS_V1[kind]}`, {
          method: "POST",
          body: JSON.stringify(body),
        }),
      );
      const res = new HostResponseDouble();
      await mount.host.handle(req, res, true);
      return {
        status: res.statusCode,
        answer: JSON.parse(res.chunks.join("")) as Record<string, unknown>,
      };
    };
    const intent = {
      revision: 1,
      kind: "navigation-intent",
      epoch: 3,
      url: { pathname: "/projects/7/settings", search: "" },
      adopt: [],
    };
    expect(
      await post("navigate", { revision: 1, kind: "navigate", mountId: mount.mountId, intent }),
    ).toMatchObject({ status: 200, answer: { kind: "navigation-accepted", epoch: 3 } });
    expect(
      await post("route-receipt", {
        revision: 1,
        kind: "route-receipt",
        mountId: mount.mountId,
        receipt: {
          revision: 1,
          kind: "route-receipt",
          epoch: 2,
          url: { pathname: "/projects/7/settings", search: "" },
          releaseImageId: mount.image.imageId,
          deliveries: [],
        },
      }),
    ).toEqual({
      status: 200,
      answer: { revision: 1, kind: "route-receipt-refused", epoch: 2, reason: "superseded" },
    });
    expect(
      (
        await post("navigate", {
          revision: 1,
          kind: "navigate",
          mountId: mount.mountId,
          intent: { ...intent, url: { pathname: "/tasks#top", search: "" } },
        })
      ).status,
    ).toBe(400);
    const discard = { revision: 1, kind: "discard-promotion", mountId: mount.mountId, epoch: 3 };
    expect(await post("discard-promotion", discard)).toMatchObject({
      status: 200,
      answer: { kind: "promotion-discard-refused", epoch: 3, reason: "superseded" },
    });
    for (const invalid of [
      { ...discard, epoch: 0 },
      { ...discard, releaseImageId: mount.image.imageId },
      { ...discard, url: intent.url },
    ])
      expect((await post("discard-promotion", invalid)).status).toBe(400);
    const recovery = {
      revision: 1,
      kind: "recover",
      mountId: mount.mountId,
      epoch: 3,
      attemptId: `pba1_${"7".repeat(32)}`,
    };
    for (const invalid of [
      { ...recovery, epoch: 0 },
      { ...recovery, epoch: 1.5 },
      { ...recovery, epoch: "3" },
      { ...recovery, deliveryId: `udd1_${"8".repeat(32)}` },
      { ...recovery, url: { pathname: "/projects/7/settings", search: "" } },
      { ...recovery, releaseImageId: mount.image.imageId },
    ]) {
      expect((await post("recover", invalid)).status).toBe(400);
    }
    expect(await post("recover", { ...recovery, epoch: 2 })).toMatchObject({
      status: 200,
      answer: { kind: "unavailable" },
    });
    expect(await post("recover", recovery)).toMatchObject({
      status: 200,
      answer: {
        kind: "reserved",
        releaseImageId: mount.image.imageId,
        url: { pathname: "/projects/7/tasks", search: "" },
      },
    });
    mount.host.retire({ revision: 1, kind: "retire", mountId: mount.mountId });
  }, 120_000);
});
