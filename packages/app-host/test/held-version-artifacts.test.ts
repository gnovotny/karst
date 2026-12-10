import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hashCanonicalId } from "@karst/crypto";
import {
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  admitNativeSolidDataOperationsArtifact,
  admitUiPlanV1,
  authoredSiteRoster,
  encodeUiArtifactV1,
  nativeSolidDataOperationsEntryBytesOf,
} from "@karst/atlas";
import { afterEach, describe, expect, it } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import type { VersionArtifact } from "../src/artifact.js";
import { ServingState } from "../src/serving-state.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

const roots: string[] = [];

/** A minimal complete UI carrier: one server-rendered page and its source roster. */
function uiArtifactBytes(): Uint8Array {
  const encoder = new TextEncoder();
  const hash = (value: string) => hashCanonicalId("b3:", encoder.encode(value));
  const source = "export default function Page() { return null; }\n";
  const ref = { container: { kind: "module" as const, modulePath: "app.tsx" }, siteId: "s0" };
  const sourceRoster = authoredSiteRoster({
    revision: 1,
    head: {
      sessionId: "s",
      walEpoch: "e",
      seq: 0,
      projectId: `npr2_b3:${hash("project").slice(3)}`,
    },
    rows: [
      {
        kind: "declaration",
        nfKind: "ComponentDecl",
        ref,
        sourceParent: null,
        occurrencePath: [{ parentKind: "Module", role: "statement", index: 0 }],
        contentId: hash("Page"),
        span: { start: 0, end: 90 },
        declarations: [{ scope: "module", modulePath: "app.tsx", localName: "Page" }],
      },
    ],
  });
  const server = {
    entryKey: "uiModules/server.js",
    exportName: "default",
    declarationSlot: "app.tsx#Page",
  };
  return encodeUiArtifactV1({
    plan: admitUiPlanV1({
      revision: 1,
      sourceRosterId: sourceRoster.rosterId,
      compilerInputId: hash("inputs"),
      nativeDataDigest: hash("native"),
      entry: { server, client: null },
      modules: [{ entryKey: server.entryKey, digest: hash(source), side: "server" }],
      sites: [
        {
          site: ref,
          placement: "server",
          initial: "ssr",
          server,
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
    }),
    sourceRoster,
    serverModules: { [server.entryKey]: source },
  });
}

/** A minimal admitted native data index; the publisher stores it with its module parts. */
function nativeDataIndexBytes(): Uint8Array {
  return nativeSolidDataOperationsEntryBytesOf(
    admitNativeSolidDataOperationsArtifact({
      revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
      serverReferences: [],
      queries: [],
      actions: [],
      router: {
        rootRouteId: "root",
        routes: [{ routeId: "root", pathContract: "/", children: [], preloadQueryUseSiteIds: [] }],
      },
      routes: [{ routeId: "root", pathContract: "/" }],
      reads: [],
      activeView: [],
      exports: [],
    }),
  );
}

function artifact(version: string, extra: Partial<VersionArtifact> = {}): VersionArtifact {
  return Object.freeze({
    v: version,
    tenantId: "held-version-artifacts",
    emitterAbi: TEST_EMITTER_ABI,
    routes: Object.freeze([]),
    residue: Object.freeze([]),
    nfProto: new TextEncoder().encode(version),
    ...extra,
  });
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("ServingState held version artifacts", () => {
  it("exposes the current and draining artifacts without taking a fresh pin", async () => {
    const root = await mkdtemp(join(tmpdir(), "held-version-artifacts-"));
    roots.push(root);
    const store = new FsArtifactStore(root);
    const older = artifact("artifact:held:older");
    const current = artifact("artifact:held:current");
    const olderImage = await store.publish(older);
    await store.publish(current);

    const serving = new ServingState(store, "held-version-artifacts");
    await serving.activate(older.v);
    const hold = serving.pin();
    await serving.activate(current.v);

    const held = serving.heldVersionArtifacts();
    expect(held.map(({ v }) => v)).toEqual([older.v, current.v]);
    expect(Object.isFrozen(held)).toBe(true);
    const exposedBytes = held[0]!.nfProto;
    exposedBytes.fill(0xff);
    const reread = serving.heldVersionArtifacts()[0]!;
    expect(reread.nfProto).not.toBe(exposedBytes);
    expect(new TextDecoder().decode(reread.nfProto)).toBe(older.v);
    expect(await releaseImageIdOfArtifact(reread)).toBe(olderImage);

    hold.release();
    expect(serving.heldVersionArtifacts().map(({ v }) => v)).toEqual([current.v]);
  });

  it("returns fresh copies of the native data and UI carrier bytes on every read", async () => {
    const root = await mkdtemp(join(tmpdir(), "held-version-artifacts-"));
    roots.push(root);
    const store = new FsArtifactStore(root);
    const ui = uiArtifactBytes();
    const native = nativeDataIndexBytes();
    const bytes = artifact("artifact:held:bytes", {
      nativeSolidDataOperations: native,
      uiArtifact: ui.slice(),
    });
    const image = await store.publish(bytes);
    const serving = new ServingState(store, "held-version-artifacts");
    await serving.activate(bytes.v);

    const held = serving.heldVersionArtifacts()[0]!;
    const exposedNative = held.nativeSolidDataOperations!;
    const exposedUi = held.uiArtifact!;
    exposedNative.fill(0xff);
    exposedUi.fill(0xff);
    const reread = serving.heldVersionArtifacts()[0]!;
    expect(reread.nativeSolidDataOperations).not.toBe(exposedNative);
    expect(reread.uiArtifact).not.toBe(exposedUi);
    expect(reread.nativeSolidDataOperations).toEqual(native);
    expect(reread.uiArtifact).toEqual(ui);
    expect(await releaseImageIdOfArtifact(reread)).toBe(image);
  });
});
