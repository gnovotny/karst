// @vitest-environment jsdom
import { query } from "@solidjs/router";
import { createHttpInvocationTransport } from "@karst/client-runtime";
import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
} from "@karst/atlas";
import { afterEach, expect, it } from "vitest";

import { NATIVE_ROUTER_QUERY_BINDER } from "../../src/image-shared/module-execution";
import { createAdmittedServerOperationRuntime } from "../../src/image/admitted-server-operation";
import { installClientExecution, type ClientModuleExecutionContext } from "../../src/image/install";
import { nativeRouterQueryBinderFor } from "../../src/image/managed-query-read";
import { applyReservedPatch, createPatchLoader } from "../../src/image/patch-loader";
import { callableIdentities } from "./server-identities-fixture";

const hash = (digit: string): `b3:${string}` => `b3:${digit.repeat(32)}`;
const a = asReleaseImageId(hash("a"));
const b = asReleaseImageId(hash("b"));
const slot = "app.tsx#queries";
const library = hash("c");
const target = certifiedSourceTargetV1({
  revision: 1,
  head: { sessionId: "session", walEpoch: "epoch", seq: 1, projectId: `npr2_${hash("d")}` },
  acceptedRevisionId: `apr2_${hash("e")}`,
  acceptedTransitionId: `apt3_${hash("f")}`,
  correspondenceId: `pci1_${hash("1")}`,
  rosterId: hash("2"),
});
const manifest = admitPatchManifest({
  imageId: b,
  projectId: target.head.projectId,
  compilerExecutionId: b,
  predecessorImageId: a,
  library: [{ url: clientModuleUrl(library), hash: library }],
  cold: { url: clientModuleUrl(hash("3")), hash: hash("3") },
  entry: slot,
  ecosystemTouched: [],
  removed: [],
  sourceTarget: target,
  deltas: [{ slot, url: clientModuleUrl(hash("4")), hash: hash("4") }],
  signalPlan: emptyRuntimeSignalPlanV1(target, b, a),
  applicationPlan: currentClientApplicationPlanV1({
    revision: 1,
    sourceTarget: target,
    imageId: b,
    predecessorImageId: a,
    bindings: [],
    renames: [],
    disposals: [],
  }),
});
const plan = () => ({
  ownerSlot: slot,
  querySiteId: "query-site",
  queryId: "items",
  sourceCallableKey: "key:items",
  routerKey: "items",
  arguments: { elements: [{ kind: "string" as const }] },
  result: { kind: "string" as const },
});
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  query.clear();
});

function fixture(withQueryBinder = true) {
  const requests: { method: string; args: unknown }[] = [];
  const port = createHttpInvocationTransport({
    fetch: async (url, init) => {
      const address = new URL(String(url), "http://karst.test");
      expect(decodeURIComponent(address.pathname.split("/").at(-1)!)).toBe("query-only-reference");
      const args = JSON.parse(
        init.method === "GET" ? address.searchParams.get("args")! : (init.body as string),
      );
      requests.push({ method: init.method!, args });
      // The host's admitted reference roster has a query row, never an action row.
      const body = JSON.stringify(
        init.method === "GET"
          ? `read:${args[0]}`
          : {
              ok: false,
              code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
              fault: "user",
              message: "unknown-server-reference",
              repair: {
                id: "use-opaque-operation-ref",
                params: { reason: "unknown-server-reference", path: ["serverReferenceId"] },
              },
            },
      );
      return {
        ok: init.method === "GET",
        status: init.method === "GET" ? 200 : 400,
        headers: new Headers({
          "x-server-function-format": "8",
          ...(init.method === "GET"
            ? { "x-karst-invocation-id": `inv:${requests.length}` }
            : { "x-server-function-error": "true" }),
        }),
        text: async () => body,
      } as Response;
    },
  });
  const runtime = createAdmittedServerOperationRuntime(port, {
    identities: callableIdentities({ "key:items": "query-only-reference" }),
  });
  const client = installClientExecution(undefined, { releaseImageId: a });
  cleanups.push(
    () => client.dispose(),
    () => runtime.retire(),
  );
  client._$define(slot, () => "predecessor");
  const oldPublicQuery = query(async () => "unused", "items");
  const predecessor = nativeRouterQueryBinderFor(client, runtime.bindQuery)(plan())(oldPublicQuery);
  let successor: (...args: readonly unknown[]) => Promise<unknown> = async () => {
    throw new Error("not prepared");
  };
  const loader = createPatchLoader({
    initialImageId: a,
    libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== library,
    moduleBroker: {
      async importServed() {
        return {
          default(view: ClientModuleExecutionContext) {
            const correlate = view[NATIVE_ROUTER_QUERY_BINDER](plan());
            successor = correlate(query(async () => "unused", "items"));
            view._$define(slot, () => "successor");
          },
        };
      },
    },
    report() {},
    admittedServerOperationBinder: runtime.bind,
    ...(withQueryBinder ? { admittedServerQueryBinder: runtime.bindQuery } : {}),
  });
  cleanups.push(() => loader.dispose());
  return {
    loader,
    requests,
    predecessor,
    successor: (...args: readonly unknown[]) => successor(...args),
  };
}

it("keeps staged query ownership transactional and sends GET after a warm commit", async () => {
  const f = fixture();
  const aborted = await applyReservedPatch(f.loader, manifest);
  expect(aborted.refused).toBe(false);
  await expect(f.successor("before")).rejects.toMatchObject({
    code: "KST_QUERY_CAPABILITY_INVALID",
  });
  aborted.abort();
  expect(f.loader.installedImageId).toBe(a);
  await expect(f.predecessor("retained")).resolves.toBe("read:retained");
  await expect(f.successor("aborted")).rejects.toMatchObject({
    code: "KST_QUERY_CAPABILITY_INVALID",
  });
  const prepared = await applyReservedPatch(f.loader, manifest);
  expect(prepared.refused).toBe(false);
  prepared.commit();
  await expect(f.successor("new")).resolves.toBe("read:new");
  await expect(f.predecessor("revoked")).rejects.toMatchObject({
    code: "KST_QUERY_CAPABILITY_INVALID",
  });
  expect(f.loader.installedImageId).toBe(b);
  expect(f.requests).toEqual([
    { method: "GET", args: ["retained"] },
    { method: "GET", args: ["new"] },
  ]);
});

it("refuses a missing query binder before revealing instead of borrowing action authority", async () => {
  const f = fixture(false);
  const prepared = await applyReservedPatch(f.loader, manifest);
  expect(prepared.refused).toBe(true);
  expect(prepared.failed).toContainEqual(
    expect.objectContaining({ code: "KST_SERVER_TRANSPORT_UNAVAILABLE" }),
  );
  prepared.abort();
  expect(f.loader.installedImageId).toBe(a);
  expect(f.requests).toEqual([]);
  await expect(f.predecessor("retained")).resolves.toBe("read:retained");
});
