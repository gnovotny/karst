// @vitest-environment jsdom
/**
 * `execution.reactiveJournal` reaches the page as the revision manifest's
 * `reactiveJournal: true`. At evaluation the served library claims the settling cap and registers
 * its journal installer; the document's first boot releases the cap and runs the installer, before
 * the cold module installs, when its manifest says so.
 * The setting is startup-bound: a later patch or cold boot in the same document never installs it.
 */
import { flush, resetErrorHalt } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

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
} from "@karst/atlas";

import { bootClientRevision, resetBootState, type ClientBootPorts } from "../../src/image/boot";
import { currentClient, type ClientExecutionContext } from "../../src/image/install";
import { registerClientReactiveJournal } from "../../src/image/reactive-journal";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";
import { clearSiteTables } from "../../src/image/sites";

const digest = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const PROJECT_ID = `npr2_b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const DEF = "app/main.tsx#App";
const LIBRARY = { url: clientModuleUrl(digest("a")), hash: digest("a") };
const COLD = { url: clientModuleUrl(digest("b")), hash: digest("b") };
const [V1, V2, V3] = ["1", "2", "3"].map((digit) => asReleaseImageId(digest(digit)));

function manifest(
  imageId: ReleaseImageId,
  predecessorImageId: ReleaseImageId | null,
  reactiveJournal: boolean,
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
    ...(reactiveJournal ? { reactiveJournal: true } : {}),
  });
}

/** Order of the registered installer against the cold module's initializer. */
const events: string[] = [];
// The served library registers once per document, at its evaluation.
const install = vi.fn(() => {
  events.push("install");
});
const releaseCap = vi.fn(() => {
  events.push("release-cap");
});
const claimCap = vi.fn(() => ({ dispose: releaseCap }));
const drain = vi.fn();
let delegatedEnter: (() => () => void) | null = null;
registerClientReactiveJournal(
  claimCap,
  (enter) => {
    delegatedEnter = enter;
  },
  drain,
  install,
);

function entry(client: ClientExecutionContext): void {
  events.push("initialize");
  client._$define(DEF, () => <p>app</p>);
}

function ports(): ClientBootPorts & { readonly mount: HTMLElement } {
  const mount = document.body.appendChild(document.createElement("div"));
  const modules: Record<string, unknown> = { [LIBRARY.url]: {}, [COLD.url]: { default: entry } };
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
  // A fresh document as far as boot is concerned: the next boot decides again.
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
  install.mockClear();
  releaseCap.mockClear();
  claimCap.mockClear();
  events.length = 0;
});

describe("reactive journal at boot", () => {
  it("claims the settling cap and the delegated-event drain at registration, whatever the setting", () => {
    // Registration ran at module evaluation, before afterEach cleared the mocks.
    expect(delegatedEnter).not.toBeNull();
    drain.mockClear();
    delegatedEnter!()();
    expect(drain).toHaveBeenCalledOnce();
  });

  it("is not installed when the first boot's manifest omits it, and a later manifest never installs it", async () => {
    const boot = ports();
    await bootClientRevision(manifest(V1, null, false), boot);
    expect(install).not.toHaveBeenCalled();
    (await bootClientRevision.applyPatch(manifest(V2, V1, true), boot)).commit();
    await bootClientRevision(manifest(V3, null, true), boot);
    expect(install).not.toHaveBeenCalled();
    expect(releaseCap).not.toHaveBeenCalled();
  });

  it("is installed once by the first boot, before the cold module installs; later manifests keep it", async () => {
    const boot = ports();
    await bootClientRevision(manifest(V1, null, true), boot);
    // The mock installer claims nothing, so a case that already released the cap releases nothing.
    expect(events.filter((event) => event !== "release-cap")).toEqual(["install", "initialize"]);
    expect(events.indexOf("release-cap")).toBeLessThan(1);
    (await bootClientRevision.applyPatch(manifest(V2, V1, false), boot)).commit();
    await bootClientRevision(manifest(V3, null, true), boot);
    expect(install).toHaveBeenCalledOnce();
  });

  it("is installed by a first cold preparation before its module installs", async () => {
    const prepared = await bootClientRevision.prepareCold(manifest(V1, null, true), ports());
    prepared.reveal();
    prepared.finalize();
    expect(events.filter((event) => event !== "release-cap")).toEqual(["install", "initialize"]);
  });

  it("claims the settling cap again when the journal installer fails", async () => {
    install.mockImplementationOnce(() => {
      throw new Error("journal install failed");
    });
    const claims = claimCap.mock.calls.length;
    await expect(bootClientRevision(manifest(V1, null, true), ports())).rejects.toThrow();
    expect(install).toHaveBeenCalledOnce();
    expect(claimCap.mock.calls.length).toBe(claims + 1);
  });
});
