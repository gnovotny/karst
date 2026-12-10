// @vitest-environment jsdom
/**
 * Record routes in a client-owned root (compiled CSR). Its cold
 * module carries no native data; the revision manifest delivers the image's record routes and the
 * real client boot publishes them before the root renders, at each successor patch commit, and
 * restores the predecessor's on a rolled-back cold activation.
 */
import { flush, resetErrorHalt } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";

import { createInvocationTransportPort } from "@karst/client-runtime";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  type PatchManifest,
  type ReleaseImageId,
  type RecordRouteV1,
} from "@karst/atlas";

import { recordHref } from "../../../catalog/src/solid/record-routes";
import { bootClientRevision, resetBootState } from "../../src/image/boot";
import { currentClient, type ClientExecutionContext } from "../../src/image/install";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";
import { clearSiteTables } from "../../src/image/sites";
import type { ClientBootPorts } from "../../src/image/boot";

const digest = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const PROJECT_ID = `npr2_b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const DEF = "app/main.tsx#App";
const LIBRARY = { url: clientModuleUrl(digest("a")), hash: digest("a") };
const COLD = { url: clientModuleUrl(digest("b")), hash: digest("b") };
const NEXT_COLD = { url: clientModuleUrl(digest("d")), hash: digest("d") };
const [V1, V2, V3, V4] = ["1", "2", "3", "4"].map((digit) => asReleaseImageId(digest(digit)));

const PEOPLE: readonly RecordRouteV1[] = [{ collection: "people", path: "/people/:id" }];
const STAFF: readonly RecordRouteV1[] = [{ collection: "people", path: "/staff/:id" }];

function manifest(
  imageId: ReleaseImageId,
  predecessorImageId: ReleaseImageId | null,
  recordRoutes: readonly RecordRouteV1[] | undefined,
  cold = COLD,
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
    cold,
    entry: DEF,
    ecosystemTouched: [],
    predecessorImageId,
    deltas: [],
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
    ...(recordRoutes === undefined ? {} : { recordRoutes }),
  });
}

const IDS = ["p1", "a b/c"];
let appMounts = 0;
let linkMounts = 0;
let hrefAtInitialize: string | undefined;

function RecordLink(props: { readonly id: string }) {
  linkMounts += 1;
  return <a href={recordHref("people", props.id)}>{props.id}</a>;
}

function entry(client: ClientExecutionContext): void {
  // The cold module initializer runs before the root renders or hydrates.
  hrefAtInitialize = recordHref("people", "p1");
  client._$define(DEF, () => {
    appMounts += 1;
    return (
      <ul>
        {IDS.map((id) => (
          <li>
            <RecordLink id={id} />
          </li>
        ))}
      </ul>
    );
  });
}

function ports(): ClientBootPorts & { readonly mount: HTMLElement } {
  const mount = document.body.appendChild(document.createElement("div"));
  const modules: Record<string, unknown> = {
    [LIBRARY.url]: {},
    [COLD.url]: { default: entry },
    [NEXT_COLD.url]: { default: entry },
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
  appMounts = 0;
  linkMounts = 0;
});

describe("record routes in a client-owned root", () => {
  it("boot publishes before authored code; successor patches move and remove the route in place", async () => {
    const boot = ports();
    const owner = await bootClientRevision(manifest(V1, null, PEOPLE), boot);
    flush();
    const hrefs = () =>
      [...boot.mount.querySelectorAll("a")].map((anchor) => anchor.getAttribute("href"));
    expect(hrefAtInitialize).toBe("/people/p1");
    expect(hrefs()).toEqual(["/people/p1", "/people/a%20b%2Fc"]);
    const anchors = [...boot.mount.querySelectorAll("a")];

    const moved = await bootClientRevision.applyPatch(manifest(V2, V1, STAFF), boot);
    expect(moved.failed).toEqual([]);
    // Prepared, not committed: last-good links are unchanged.
    flush();
    expect(hrefs()).toEqual(["/people/p1", "/people/a%20b%2Fc"]);
    moved.commit();
    flush();
    expect(hrefs()).toEqual(["/staff/p1", "/staff/a%20b%2Fc"]);

    (await bootClientRevision.applyPatch(manifest(V3, V2, undefined), boot)).commit();
    flush();
    expect(hrefs()).toEqual([null, null]);
    expect([...boot.mount.querySelectorAll("a")]).toEqual(anchors);
    expect([appMounts, linkMounts]).toEqual([1, 2]);

    (await bootClientRevision.applyPatch(manifest(V4, V3, PEOPLE), boot)).commit();
    flush();
    expect(recordHref("people", "p1")).toBe("/people/p1");
    // Disposal withdraws the live root's record routes: none outlives its revision.
    owner.dispose?.();
    expect(recordHref("people", "p1")).toBeUndefined();
  });

  it("a rolled-back cold activation restores the predecessor's record routes", async () => {
    const boot = ports();
    await bootClientRevision(manifest(V1, null, PEOPLE), boot);
    flush();
    const successor = ports();
    const prepared = await bootClientRevision.prepareCold(
      manifest(V4, V1, STAFF, NEXT_COLD),
      successor,
    );
    prepared.reveal();
    flush();
    expect(hrefAtInitialize).toBe("/staff/p1");
    expect(successor.mount.querySelector("a")?.getAttribute("href")).toBe("/staff/p1");
    prepared.rollback();
    flush();
    expect(recordHref("people", "p1")).toBe("/people/p1");
    expect(boot.mount.querySelector("a")?.getAttribute("href")).toBe("/people/p1");
  });
});
