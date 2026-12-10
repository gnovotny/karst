/**
 * The document client's install decision for a release event under a newer cursor: the running
 * release again (a relaunched host's rebind) is adopted without preparation, any other installs.
 */
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import { createInvocationTransportPort } from "@karst/client-runtime";
import { expect, it } from "vitest";

import {
  createProjectBrowserClient,
  type TransactionalProjectReleaseInstaller,
} from "../src/project-browser-client";
import {
  ownProjectBrowserSnapshotV1,
  type ProjectBrowserClientStateRequestV1,
  type ProjectBrowserReleaseV1,
} from "../src/project-browser-protocol";
import type { ProjectBrowserTransport } from "../src/project-browser-transport";

const hex = (fill: string) => fill.repeat(CANONICAL_DIGEST_HEX_LENGTH);
const encoder = new TextEncoder();
const asset = (path: string, text: string, mediaType: "application/json" | "text/css") => {
  const bytes = encoder.encode(text);
  return Object.freeze({
    path,
    digest: hashCanonicalId("b3:", bytes) as `b3:${string}`,
    bytes: bytes.byteLength,
    mediaType,
  });
};
const stylesheet = asset(`/__karst/stylesheet/input/b3:${hex("0")}`, "body{}", "text/css");
const release = (n: string): ProjectBrowserReleaseV1 =>
  Object.freeze({
    projectId: `npr2_b3:${hex("1")}`,
    versionId: `b3:${hex(n)}`,
    publicationRef: `pp1_b3:${hex(n)}`,
    revision: asset("/assets/client-revision.json", '{"revision":1}', "application/json"),
    stylesheet,
  });

/** A document client over an installer that prepares anything, with the page's public environment. */
function page() {
  const prepared: string[] = [];
  /** The preview notices, the in-place updates, the reports and the reloads, in order. */
  const events: string[] = [];
  const state = { follows: true, reloadStarts: true, reloads: 0 };
  /** The installed public values and those the last replacement replaced. */
  let installed: string | undefined;
  let replaced: string | undefined;
  const installer = {
    async prepare(value: ProjectBrowserReleaseV1) {
      prepared.push(value.versionId);
      return {
        commit: () => ({ outcome: "committed" as const }),
        abort() {
          /* candidate-only cleanup */
        },
      };
    },
    discardPoisoned() {
      /* nothing poisoned */
    },
    refreshEnvironment() {
      events.push(`refresh:${installed}`);
      return state.follows;
    },
    rebuildFresh() {
      throw new Error("no fresh rebuild in this test");
    },
  } as unknown as TransactionalProjectReleaseInstaller;
  const reports: ProjectBrowserClientStateRequestV1[] = [];
  const transport = {
    cachedAssetCount: 0,
    cachedAssetBytes: 0,
    programGateway: () => {
      throw new Error("no program gateway in this test");
    },
    invocationFor: () =>
      createInvocationTransportPort(async () => {
        throw new Error("no invocation in this test");
      }),
    queryFor: () => ({ beginRead: () => () => undefined, open: () => ({ dispose() {} }) }),
    openEvents: async () => new Response(new ReadableStream({ start: (c) => c.close() })),
    requestSnapshot: async () => {
      throw new Error("no snapshot request in this test");
    },
    postClientState: async (request: ProjectBrowserClientStateRequestV1) => {
      reports.push(request);
      events.push(`report:${request.kind}`);
      return {
        revision: 1,
        kind: "installed-eligible",
        cursor: request.cursor,
        projectId: request.projectId,
        versionId: request.versionId,
      };
    },
    readImmutableAsset: async () => new Uint8Array(),
  } as unknown as ProjectBrowserTransport;
  const client = createProjectBrowserClient({
    transport,
    installer,
    fence: { setFenced() {} },
    bounds: {
      sseMaxEventBytes: 32_768,
      sseMaxFieldBytes: 32_768,
      immutableCacheEntries: 2,
      immutableCacheBytes: 1_024,
      immutableAssetBytes: 512,
    },
    onPreviewChange: (reason) => events.push(`preview:${reason}`),
    // The page's public environment, as `installPublicEnvironment` admits: other values after a
    // release ran are installed and `replaced`.
    publicEnvironment: {
      admit(values) {
        if (values === null) return "unknown";
        if (values === undefined) return "admitted";
        const next = values.PUBLIC_NAME;
        replaced = undefined;
        if (installed === undefined || next === installed) {
          installed = next;
          return "admitted";
        }
        replaced = installed;
        installed = next;
        return "replaced";
      },
      restore() {
        if (replaced === undefined) return;
        installed = replaced;
        replaced = undefined;
      },
    },
    reloadDocument: () => {
      events.push(`reload:${installed}`);
      if (state.reloadStarts) state.reloads += 1;
      return state.reloadStarts;
    },
  });
  const install = (seq: number, n: string, value = "a") =>
    client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: { epoch: "host1", seq },
        release: release(n),
        publicEnvironment: { PUBLIC_NAME: value },
      }),
    );
  return { client, install, prepared, events, reports, state, installed: () => installed };
}

it("adopts the running release under a newer cursor without preparing it, and still installs a changed one", async () => {
  const { client, install, prepared, events, reports, state } = page();
  expect(await install(1, "2")).toBe("installed");
  // A relaunched host's rebind: the same release under the next cursor.
  expect(await install(2, "2")).toBe("installed");
  expect(prepared).toEqual([release("2").versionId]);
  expect(client.phase).toBe("active");
  expect(reports.map((report) => [report.kind, report.cursor.seq])).toEqual([
    ["installed", 1],
    ["installed", 2],
  ]);
  // The rebind ended the gateway's preview without a notice: the page reverts its own, once
  // the gateway has its cursor.
  expect(events).toEqual(["report:installed", "report:installed", "preview:invalidated"]);
  // A changed release under the next cursor still prepares and installs.
  expect(await install(3, "3")).toBe("installed");
  expect(prepared).toEqual([release("2").versionId, release("3").versionId]);
  expect(client.activeRelease?.versionId).toBe(release("3").versionId);
  expect(state.reloads).toBe(0);
});

it("follows the running release's changed public values in place: the preview reverts, the page updates, the cursor is adopted, nothing reloads", async () => {
  const { client, install, prepared, events, reports, state } = page();
  expect(await install(1, "2")).toBe("installed");
  events.length = 0;
  // An edited `.env`: the same release under the next cursor, other public values. The page's
  // preview reverts before its code re-runs; it asks for the gateway's only once the gateway
  // has its cursor.
  expect(await install(2, "2", "b")).toBe("installed");
  expect(events).toEqual([
    "preview:reverted",
    "refresh:b",
    "report:installed",
    "preview:invalidated",
  ]);
  expect(state.reloads).toBe(0);
  expect(prepared).toEqual([release("2").versionId]);
  expect(client.phase).toBe("active");
  expect(reports.at(-1)).toMatchObject({ kind: "installed", cursor: { seq: 2 } });
  // The same values under a later cursor change nothing the page runs.
  events.length = 0;
  expect(await install(3, "2", "b")).toBe("installed");
  expect(events).toEqual(["report:installed", "preview:invalidated"]);
});

it("reloads when the page cannot follow changed public values in place, and holds on the replaced values when the reload is refused", async () => {
  const { client, install, prepared, events, reports, state, installed } = page();
  expect(await install(1, "2")).toBe("installed");
  // The update is refused or failed, or the page runs native client code.
  state.follows = false;
  state.reloadStarts = false;
  events.length = 0;
  expect(await install(2, "2", "b")).toBe("held");
  // The replaced values are installed again before the reload is asked for: a reload the
  // browser blocks leaves the running code on the object it holds. A held page asks for no
  // preview: it stays on its saved code, as after a release that did not commit.
  expect(events).toEqual(["preview:reverted", "refresh:b", "reload:a", "report:held"]);
  expect(client.phase).toBe("held");
  expect(reports.at(-1)).toMatchObject({ kind: "held", cursor: { seq: 2 } });
  // The document stays on the code that holds the first values: they are installed again, so
  // the next delivery of the changed values is a replacement again, not an admission.
  expect(installed()).toBe("a");
  state.reloadStarts = true;
  events.length = 0;
  expect(await install(3, "2", "b")).toBe("stale");
  // A held page does not try again in place: it reloads, again on the values its code holds.
  expect(events).toEqual(["reload:a", "report:reloading"]);
  expect(installed()).toBe("a");
  expect(state.reloads).toBe(1);
  expect(prepared).toEqual([release("2").versionId]);
  expect(reports.at(-1)).toMatchObject({ kind: "reloading", cursor: { seq: 3 } });
});

it("wakes a cursor wait installed once the installed cursor reaches it, held once a release at or past it held, and never across epochs", async () => {
  const { client, install, state } = page();
  const woke: string[] = [];
  const wait = (seq: number, epoch = "host1") =>
    client.whenCursor({ epoch, seq }, (settled) => woke.push(`${epoch}.${seq}:${settled}`));
  wait(1);
  wait(2);
  wait(3);
  wait(1, "host0");
  const cancel = wait(1);
  cancel();
  await Promise.resolve();
  expect(woke).toEqual([]);
  expect(await install(1, "2")).toBe("installed");
  expect(client.activeCursor).toEqual({ epoch: "host1", seq: 1 });
  expect(woke).toEqual(["host1.1:installed"]);
  // A cursor already installed wakes after the call that asks, not during it.
  wait(1);
  expect(woke).toHaveLength(1);
  await Promise.resolve();
  expect(woke).toEqual(["host1.1:installed", "host1.1:installed"]);
  // The next release ends held: the document keeps release 1.
  state.follows = false;
  state.reloadStarts = false;
  expect(await install(2, "2", "b")).toBe("held");
  expect(client.activeCursor).toEqual({ epoch: "host1", seq: 1 });
  expect(woke.slice(2)).toEqual(["host1.2:held"]);
  wait(2);
  await Promise.resolve();
  expect(woke.slice(3)).toEqual(["host1.2:held"]);
  // The wait past the held cursor, the cancelled one and those of another epoch never woke.
  wait(2, "host2");
  await Promise.resolve();
  expect(woke).toHaveLength(4);
});

it("reloads for another release with other public values, without updating in place", async () => {
  const { install, prepared, events, reports, state } = page();
  expect(await install(1, "2")).toBe("installed");
  expect(await install(2, "3", "b")).toBe("stale");
  expect(state.reloads).toBe(1);
  expect(events.filter((event) => !event.startsWith("re"))).toEqual([]);
  expect(prepared).toEqual([release("2").versionId]);
  expect(reports.at(-1)).toMatchObject({ kind: "reloading", cursor: { seq: 2 } });
});
