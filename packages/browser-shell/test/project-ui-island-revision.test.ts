import { describe, expect, it, vi } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  admitUiPlanV1,
  uiPlanPartsV1,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  admitNativeSolidDataOperationsArtifact,
  nativeSolidDataOperationsEntryBytesOf,
  nativeSolidDataOperationsPiecesV1,
  nativeSolidDataOperationsEntryDigestV1,
  clientDataUrl,
  uiPlanImageDigestV1,
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
} from "@karst/atlas";
import { createUiRevisionDataFixture } from "./fixtures/ui-revision-data";
import { ProjectClientDataHttpError } from "../src/project-browser-transport";
import {
  createProjectRevisionDataLoader,
  projectRevisionDataDiagnostic,
  type ResolvedRevisionData,
} from "../src/project-revision-data";
import { decodeProjectRevision } from "../src/project-browser-runtime-adapter.js";
import type { ProjectBrowserReleaseV1 } from "../src/project-browser-protocol.js";

function uiPlanOf(data: ResolvedRevisionData | undefined): unknown {
  return data !== undefined && "uiPlan" in data ? data.uiPlan : undefined;
}

const enc = new TextEncoder();
const hash = (source: string) => hashCanonicalId("b3:", enc.encode(source)) as `b3:${string}`;
const projectId = `npr2_b3:${"1".repeat(32)}` as const;
const versionId = hash("server artifact");
const release: ProjectBrowserReleaseV1 = {
  projectId,
  versionId,
  publicationRef: `pp1_b3:${"2".repeat(32)}`,
  revision: {
    path: "/assets/client-revision.json",
    digest: hash("revision"),
    bytes: 1,
    mediaType: "application/json",
  },
  stylesheet: { path: "/style.css", digest: hash("stylesheet"), bytes: 1, mediaType: "text/css" },
};

function uiRevision(preloadSiteId = "preload-a") {
  const nativeBytes = nativeSolidDataOperationsEntryBytesOf(
    admitNativeSolidDataOperationsArtifact(
      {
        revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
        serverReferences: [],
        queries: [],
        actions: [],
        reads: [],
        activeView: [],
        exports: [],
        router: {
          rootRouteId: "root",
          routes: [
            { routeId: "root", pathContract: "/", children: [], preloadQueryUseSiteIds: [] },
          ],
        },
        routes: [{ routeId: "root", pathContract: "/", preloadSiteId }],
      },
      (family) => (family === "routerRoutes" ? "src/router.tsx" : "src/routes.tsx"),
    ),
  );
  const library = hash("library");
  const island = hash("island initializer");
  const entryKey = `assets/${clientModuleUrl(island).slice(1)}`;
  const plan = admitUiPlanV1({
    revision: 1,
    sourceRosterId: hash("source roster"),
    compilerInputId: hash("compiler"),
    nativeDataDigest: nativeSolidDataOperationsEntryDigestV1(nativeBytes),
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
      { entryKey: "uiModules/root.js", digest: hash("server root"), side: "server" },
      { entryKey, digest: island, side: "client" },
      { entryKey: `assets/${clientModuleUrl(library).slice(1)}`, digest: library, side: "client" },
    ],
    sites: [],
    slots: [],
    regions: [],
    routeIds: [],
    queryUseSiteIds: [],
    renderAuthority: "permissive-node-managed-reads",
    retention: "ineligible",
  });
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: { sessionId: "s", walEpoch: "e", seq: 0, projectId },
    acceptedRevisionId: `apr2_b3:${"3".repeat(32)}`,
    acceptedTransitionId: `apt3_b3:${"4".repeat(32)}`,
    rosterId: `b3:${"5".repeat(32)}`,
  });
  const imageId = asReleaseImageId(hash("full private gate cold"));
  const applicationPlan = currentClientApplicationPlanV1({
    revision: 1,
    sourceTarget,
    imageId,
    predecessorImageId: null,
    bindings: [],
    renames: [],
    disposals: [],
  });
  return {
    revision: 6,
    versionId,
    projectId,
    entry: "src/App.tsx#default",
    cold: null,
    predecessorImageId: null,
    deltas: [],
    removed: [],
    library: [{ url: clientModuleUrl(library), hash: library }],
    ecosystemTouched: [],
    sortedRequestedSpecifiers: [],
    ecosystemCandidateDigest: null,
    authoredImportTables: [],
    projectNamespaces: [],
    style: { path: "/style.css", styleId: hash("style") },
    sourceOnly: { database: false, docker: false, schema: false, server: true, zero: false },
    sourceTarget,
    applicationPlan,
    signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, null),
    uiPlan: plan,
    uiPlanDigest: uiPlanImageDigestV1(plan),
    nativeBytes,
  };
}

async function decode(revision: ReturnType<typeof uiRevision> | Record<string, unknown>) {
  const files = createUiRevisionDataFixture();
  const { nativeBytes, ...manifest } = revision;
  const bytes = files.encode(manifest, nativeBytes as Uint8Array);
  return decodeProjectRevision(
    bytes,
    release,
    await createProjectRevisionDataLoader(files.read)(bytes),
  );
}

describe("server-owned UI browser admission", () => {
  it("selects only plan client modules and exact native operation metadata", async () => {
    const decoded = await decode(uiRevision());
    expect(decoded.kind).toBe("ui-islands");
    if (decoded.kind !== "ui-islands") throw new Error("expected island revision");
    expect(decoded.modules).toHaveLength(2);
    expect(decoded.nativeData.actions).toEqual([]);
    expect(decoded.applicationPlan.imageId).not.toBe(release.versionId);
  });

  it("carries execution.runtimeTracking off from the revision document and refuses any other value", async () => {
    const revision = uiRevision();
    const absent = await decode(revision);
    const off = await decode({ ...revision, runtimeTracking: false });
    if (absent.kind !== "ui-islands" || off.kind !== "ui-islands")
      throw new Error("expected island revision");
    expect(absent.runtimeTracking).toBeUndefined();
    expect(off.runtimeTracking).toBe(false);
    await expect(decode({ ...revision, runtimeTracking: true })).rejects.toThrow(/runtimeTracking/);
  });

  it("carries execution.reactiveJournal on from the revision document and refuses any other value", async () => {
    const revision = uiRevision();
    const absent = await decode(revision);
    const on = await decode({ ...revision, reactiveJournal: true });
    if (absent.kind !== "ui-islands" || on.kind !== "ui-islands")
      throw new Error("expected island revision");
    expect(absent.reactiveJournal).toBeUndefined();
    expect(on.reactiveJournal).toBe(true);
    await expect(decode({ ...revision, reactiveJournal: false })).rejects.toThrow(
      /reactiveJournal/,
    );
  });

  it("refuses a missing projected entry or a full cold carrier", async () => {
    const revision = uiRevision();
    const missingEntry = admitUiPlanV1({ ...revision.uiPlan, browserEntryKey: undefined });
    await expect(
      decode({
        ...revision,
        uiPlan: missingEntry,
        uiPlanDigest: uiPlanImageDigestV1(missingEntry),
      }),
    ).rejects.toThrow(/projected browser entry/);
    await expect(
      decode({ ...revision, cold: { url: "/private.js", hash: hash("private") } }),
    ).rejects.toThrow(/authority differs/);
  });

  it("takes the issuer's plan digest without re-encoding the plan", async () => {
    const revision = uiRevision();
    const spans = new Map<string, number>();
    const host = globalThis as { __karstWorkSinkV1?: unknown };
    host.__karstWorkSinkV1 = {
      count() {},
      mark() {},
      span(name: string) {
        spans.set(name, (spans.get(name) ?? 0) + 1);
      },
    };
    let decoded: Awaited<ReturnType<typeof decode>>;
    try {
      decoded = await decode(revision);
    } finally {
      delete host.__karstWorkSinkV1;
    }
    if (decoded.kind !== "ui-islands") throw new Error("expected island revision");
    expect(decoded.planDigest).toBe(revision.uiPlanDigest);
    expect(decoded.nativeDataDigest).toBe(revision.uiPlan.nativeDataDigest);
    expect(spans.get("program.encode-ui-plan")).toBeUndefined();
    const { uiPlanDigest: _digest, ...missing } = revision;
    await expect(decode(missing)).rejects.toThrow(/plan digest/);
    await expect(decode({ ...revision, uiPlanDigest: "b3:not-canonical" })).rejects.toThrow(
      /plan digest is invalid/,
    );
  });

  it("cold-loads the native closure and fetches only a changed owner's part on a successor", async () => {
    const files = createUiRevisionDataFixture();
    const a = uiRevision();
    const b = uiRevision("preload-b");
    const first = files.encode(a, a.nativeBytes);
    const second = files.encode(b, b.nativeBytes);
    const read = vi.fn(files.read);
    const load = createProjectRevisionDataLoader(read);
    const cold = decodeProjectRevision(first, release, await load(first));
    expect(cold.kind).toBe("ui-islands");
    const previousParts = nativeSolidDataOperationsPiecesV1(a.nativeBytes).map((part) => part.id);
    const nextParts = nativeSolidDataOperationsPiecesV1(b.nativeBytes).map((part) => part.id);
    expect(previousParts.filter((id) => nextParts.includes(id))).toHaveLength(1);
    read.mockClear();
    const successor = decodeProjectRevision(second, release, await load(second));
    expect(successor.kind === "ui-islands" && successor.nativeData.routes[0]!.preloadSiteId).toBe(
      "preload-b",
    );
    const fetched = read.mock.calls.map(([ref]) => ref.hash);
    expect(fetched.filter((id) => nextParts.includes(id as `b3:${string}`))).toEqual(
      nextParts.filter((id) => !previousParts.includes(id)),
    );
    read.mockClear();
    await load(second);
    expect(read).not.toHaveBeenCalled();
  });

  it("fetches only changed UI owners and retains only the last complete verified closure", async () => {
    const files = createUiRevisionDataFixture();
    const base = uiRevision();
    const plan = (reason: string, other = true) =>
      admitUiPlanV1({
        ...base.uiPlan,
        sites: ["App", ...(other ? ["Other"] : [])].map((owner) => ({
          site: { container: { kind: "module", modulePath: `src/${owner}.tsx` }, siteId: "s0" },
          placement: "server",
          initial: "ssr",
          server: { ...base.uiPlan.entry.server, declarationSlot: `src/${owner}.tsx#default` },
          client: null,
          errorOwner: null,
          recovery: "authored-error",
          queryUseSiteIds: [],
          reasons: owner === "App" ? [reason] : [],
        })),
      });
    const a = plan("before");
    const b = plan("after");
    const c = plan("after", false);
    const encode = (uiPlan: typeof a) =>
      files.encode(
        { ...base, uiPlan, uiPlanDigest: uiPlanImageDigestV1(uiPlan) },
        base.nativeBytes,
      );
    const first = encode(a),
      second = encode(b),
      third = encode(c);
    const previous = uiPlanPartsV1(a),
      next = uiPlanPartsV1(b),
      reduced = uiPlanPartsV1(c);
    expect(
      previous.rows.filter((part) => next.rows.some((row) => row.id === part.id)),
    ).toHaveLength(1);
    const read = vi.fn(files.read);
    const load = createProjectRevisionDataLoader(read);
    expect(uiPlanOf(await load(first))).toEqual(a);
    read.mockClear();
    const changed = next.rows.find((part) => !previous.rows.some((row) => row.id === part.id))!;
    const path = clientDataUrl(changed.id);
    const body = files.files.get(path)!;
    files.files.delete(path);
    let refusal: unknown;
    try {
      await load(second);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      reason: "image-entry-missing",
      cause: expect.any(ProjectClientDataHttpError),
    });
    read.mockClear();
    expect(uiPlanOf(await load(first))).toEqual(a);
    expect(read).not.toHaveBeenCalled();
    files.files.set(path, body);
    read.mockClear();
    expect(uiPlanOf(await load(second))).toEqual(b);
    expect(read.mock.calls.map(([ref]) => ref.hash).sort()).toEqual(
      [next.index.id, changed.id].sort(),
    );
    read.mockClear();
    expect(uiPlanOf(await load(third))).toEqual(c);
    expect(read.mock.calls.map(([ref]) => ref.hash)).toEqual([reduced.index.id]);
    read.mockClear();
    await load(second);
    const removed = next.rows.find((part) => !reduced.rows.some((row) => row.id === part.id))!;
    expect(read.mock.calls.map(([ref]) => ref.hash).sort()).toEqual(
      [next.index.id, removed.id].sort(),
    );
  });

  it("refuses altered UI owner bytes and a canonical index with the wrong semantic digest", async () => {
    const files = createUiRevisionDataFixture();
    const revision = uiRevision();
    const uiPlan = admitUiPlanV1({
      ...revision.uiPlan,
      sites: [
        {
          site: { container: { kind: "module", modulePath: "src/App.tsx" }, siteId: "s0" },
          placement: "server",
          initial: "ssr",
          server: revision.uiPlan.entry.server,
          client: null,
          errorOwner: null,
          recovery: "authored-error",
          queryUseSiteIds: [],
          reasons: [],
        },
      ],
    });
    const bytes = files.encode(
      { ...revision, uiPlan, uiPlanDigest: uiPlanImageDigestV1(uiPlan) },
      revision.nativeBytes,
    );
    const part = uiPlanPartsV1(uiPlan).rows[0]!;
    files.files.set(clientDataUrl(part.id), enc.encode("{}"));
    let refusal: unknown;
    try {
      await createProjectRevisionDataLoader(files.read)(bytes);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({ code: "KST_UI_PLAN_INVALID", reason: "reference" });
    expect(projectRevisionDataDiagnostic(refusal)).toMatchObject({
      code: "KST_UI_PLAN_INVALID",
      repairId: "report-system-fault",
      params: { reason: "reference", field: `artifact.piece:${part.id}` },
    });
    const manifest = JSON.parse(new TextDecoder().decode(bytes));
    manifest.uiPlanDigest = hash("wrong semantic plan");
    await expect(
      createProjectRevisionDataLoader(files.read)(enc.encode(JSON.stringify(manifest))),
    ).rejects.toMatchObject({
      code: "KST_UI_PLAN_INVALID",
      reason: "image-binding",
      field: "uiPlanDigest",
    });
  });

  it("refuses missing or corrupt indexed parts and altered plan bytes before admission", async () => {
    for (const mode of ["missing", "corrupt", "plan"] as const) {
      const files = createUiRevisionDataFixture();
      const revision = uiRevision();
      const bytes = files.encode(revision, revision.nativeBytes);
      const manifest = JSON.parse(new TextDecoder().decode(bytes));
      const part = nativeSolidDataOperationsPiecesV1(revision.nativeBytes)[0]!;
      const path = clientDataUrl(mode === "plan" ? manifest.uiPlanDataDigest : part.id);
      if (mode === "missing") files.files.delete(path);
      else files.files.set(path, enc.encode("{}"));
      await expect(createProjectRevisionDataLoader(files.read)(bytes)).rejects.toMatchObject({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason:
          mode === "missing"
            ? "image-entry-missing"
            : mode === "plan"
              ? "image-entry-digest-mismatch"
              : "malformed-artifact",
      });
    }
  });
  it("preserves cancelled and unavailable transports without misreporting a missing artifact", async () => {
    const files = createUiRevisionDataFixture();
    const revision = uiRevision();
    const bytes = files.encode(revision, revision.nativeBytes);
    for (const failure of [
      new DOMException("cancelled", "AbortError"),
      new TypeError("network unavailable"),
    ]) {
      const load = createProjectRevisionDataLoader(async () => {
        throw failure;
      });
      await expect(load(bytes)).rejects.toBe(failure);
    }
  });
});
