// @vitest-environment jsdom
/**
 * A successor patch's server identity table in the real client boot: current while the
 * successor's bodies run, and the predecessor's again before a failed reveal re-runs the
 * predecessor's bodies, so a restored body that reads a query or callable the successor dropped
 * still finds it.
 */
import { flush, resetErrorHalt } from "solid-js";
import { afterEach, expect, it } from "vitest";

import { createInvocationTransportPort } from "@karst/client-runtime";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  type NativeServerIdentitiesV1,
  type PatchManifest,
  type ReleaseImageId,
} from "@karst/atlas";

import {
  bootClientRevision,
  liveServerIdentities,
  resetBootState,
  type ClientBootPorts,
} from "../../src/image/boot";
import { currentClient, type ClientExecutionContext } from "../../src/image/install";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";
import { clearSiteTables } from "../../src/image/sites";
import { callableIdentities } from "./server-identities-fixture";

const digest = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const PROJECT_ID = `npr2_b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const DEF = "app/main.tsx#App";
const LIBRARY = { url: clientModuleUrl(digest("a")), hash: digest("a") };
const COLD = { url: clientModuleUrl(digest("b")), hash: digest("b") };
const FAILING = { slot: DEF, url: clientModuleUrl(digest("c")), hash: digest("c") };
const [V1, V2] = ["1", "2"].map((digit) => asReleaseImageId(digest(digit)));

const PREDECESSOR_TABLE = callableIdentities({ "app/data.ts#listTrades": "ref-trades" });
const SUCCESSOR_TABLE = callableIdentities({ "app/data.ts#listDesk": "ref-desk" });

function manifest(
  imageId: ReleaseImageId,
  predecessorImageId: ReleaseImageId | null,
  serverIdentities: NativeServerIdentitiesV1,
  deltas: PatchManifest["deltas"] = [],
): PatchManifest {
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: {
      sessionId: "session",
      walEpoch: "epoch",
      seq: predecessorImageId === null ? 0 : 1,
      projectId: PROJECT_ID,
    },
    acceptedRevisionId: `apr2_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    acceptedTransitionId: `apt3_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    ...(predecessorImageId === null
      ? {}
      : { correspondenceId: `pci1_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` }),
    rosterId: `b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  });
  return admitPatchManifest({
    imageId,
    projectId: PROJECT_ID,
    compilerExecutionId: imageId,
    library: [LIBRARY],
    cold: COLD,
    entry: DEF,
    ecosystemTouched: [],
    predecessorImageId,
    deltas,
    removed: [],
    sourceTarget,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId,
      predecessorImageId,
      bindings: [],
      renames: [],
      disposals: [],
    }),
    signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, predecessorImageId),
    serverIdentities,
  });
}

/** The table each run of the root's body saw, by the callable key it names. */
const seen: string[] = [];
const tableKey = () => liveServerIdentities()?.callables[0]?.callableKey ?? "none";

function ports(): ClientBootPorts & { readonly mount: HTMLElement } {
  const mount = document.body.appendChild(document.createElement("div"));
  const modules: Record<string, unknown> = {
    [LIBRARY.url]: {},
    [COLD.url]: {
      default(client: ClientExecutionContext) {
        client._$define(DEF, () => {
          seen.push(`predecessor:${tableKey()}`);
          return document.createElement("p");
        });
      },
    },
    [FAILING.url]: {
      default(client: ClientExecutionContext) {
        client._$define(DEF, () => {
          seen.push(`successor:${tableKey()}`);
          throw new Error("successor-boom");
        });
      },
    },
  };
  return {
    mount,
    moduleBroker: Object.freeze({
      importServed: async (ref: { readonly url: string }) => modules[ref.url],
      importAuthored: async () => {
        throw new Error("no authored import in this harness");
      },
    }) as unknown as ClientBootPorts["moduleBroker"],
    report: () => undefined,
    invocation: createInvocationTransportPort(async () => {
      throw new Error("no invocation in this harness");
    }),
  } as unknown as ClientBootPorts & { readonly mount: HTMLElement };
}

afterEach(() => {
  resetBootState();
  resetSingleInstanceForTests();
  resetErrorHalt();
  try {
    currentClient().dispose();
  } catch {
    /* none */
  }
  clearSiteTables();
  flush();
  document.body.replaceChildren();
  seen.length = 0;
});

it("a failed reveal re-runs the predecessor's bodies under the predecessor's server identities", async () => {
  const boot = ports();
  await bootClientRevision(manifest(V1, null, PREDECESSOR_TABLE), boot);
  flush();
  expect(liveServerIdentities()).toEqual(PREDECESSOR_TABLE);
  // The boot's first render runs before its runtime is live.
  seen.length = 0;

  const failing = await bootClientRevision.applyPatch(
    manifest(V2, V1, SUCCESSOR_TABLE, [FAILING]),
    boot,
  );
  expect(failing.failed).toEqual([]);
  expect(() => failing.commit()).toThrow();
  flush();

  // The successor ran under its own table; every restored run (the failed node's last-good
  // fallback and the rollback drain) under the predecessor's.
  expect(seen[0]).toBe("successor:app/data.ts#listDesk");
  expect(new Set(seen.slice(1))).toEqual(new Set(["predecessor:app/data.ts#listTrades"]));
  expect(liveServerIdentities()).toEqual(PREDECESSOR_TABLE);
});
