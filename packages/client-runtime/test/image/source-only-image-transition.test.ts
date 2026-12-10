// @vitest-environment jsdom
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { createInvocationTransportPort } from "@karst/client-runtime";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  type PatchManifest,
  type ReleaseImageId,
} from "@karst/atlas";
import { createEffect, createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { createModuleBroker } from "../../../browser-shell/src/module-broker";
import {
  bootClientRevision,
  installedClientImage,
  resetBootState,
  type ClientBootPorts,
} from "../../src/image/boot";
import { installClientExecution, type ClientModuleExecutionContext } from "../../src/image/install";
import { createPatchLoader, applyReservedPatch } from "../../src/image/patch-loader";
import { clearSiteTables } from "../../src/image/sites";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";

const digest = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const ref = (digit: string) => ({ hash: digest(digit), url: clientModuleUrl(digest(digit)) });
const APP = "src/App.tsx#App";
const STABLE = "src/App.tsx#Stable";
const A = asReleaseImageId(digest("1"));
const B = asReleaseImageId(digest("2"));
const C = asReleaseImageId(digest("3"));
const library = ref("9");

function manifest(
  imageId: ReleaseImageId,
  predecessorImageId: ReleaseImageId | null,
  compilerExecutionId: string,
  seq = imageId === A ? 0 : imageId === B ? 1 : 2,
): PatchManifest {
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: { sessionId: "session", walEpoch: "epoch", seq, projectId: `npr2_${digest("d")}` },
    acceptedRevisionId: `apr2_${digest("e")}`,
    acceptedTransitionId: `apt3_${digest("f")}`,
    ...(seq === 0 ? {} : { correspondenceId: `pci1_${digest("b")}` as const }),
    rosterId: digest("c"),
  });
  return {
    imageId,
    projectId: sourceTarget.head.projectId,
    compilerExecutionId,
    library: [library],
    cold: ref(seq === 0 ? "6" : seq === 1 ? "2" : "3"),
    entry: APP,
    ecosystemTouched: [],
    predecessorImageId,
    removed: [],
    deltas:
      predecessorImageId === null
        ? []
        : [
            { slot: APP, ...ref(seq === 1 ? "4" : "8") },
            { slot: STABLE, ...ref("5") },
          ],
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
  };
}

afterEach(() => {
  resetBootState();
  clearSiteTables();
  resetSingleInstanceForTests();
  document.body.replaceChildren();
});

it("commits the new source target and signal plan when the executable image is unchanged", async () => {
  const initial = manifest(A, null, A);
  const next = manifest(A, A, A, 1);
  const store = installClientExecution(async () => ({}));
  const report = vi.fn();
  const importServed = vi.fn(async () => {
    throw new Error("unchanged execution must not import");
  });
  const loader = createPatchLoader({
    initialImageId: A,
    initialCompilerExecutionId: A,
    initialSignalPlan: initial.signalPlan,
    libraryReloadRequired: () => false,
    report,
    moduleBroker: { importServed },
  });
  try {
    const abandoned = await applyReservedPatch(loader, next);
    abandoned.abort();
    expect(loader.installedSignalPlan).toBe(initial.signalPlan);
    expect(loader.revealGeneration).toBe(0);
    const prepared = await applyReservedPatch(loader, next);
    expect(prepared.refused).toBe(false);
    prepared.commit();
    expect(loader.installedImageId).toBe(A);
    expect(loader.installedSignalPlan).toBe(next.signalPlan);
    expect(loader.installedSignalPlan!.sourceTarget).toEqual(next.sourceTarget);
    expect(loader.installedSignalPlan!.sourceTarget.head.seq).toBe(1);
    expect(loader.revealGeneration).toBe(1);
    expect(importServed).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  } finally {
    loader.dispose();
    store.dispose();
  }
});

it.each([B, A])(
  "retains A code for a map-only successor %s and advances installation bookkeeping",
  async (mapOnlyImage) => {
    let bodyExecutions = 0;
    let effectExecutions = 0;
    function app(label: string) {
      return () => {
        bodyExecutions += 1;
        const [count, setCount] = createSignal(0);
        createEffect(
          () => undefined,
          () => {
            effectExecutions += 1;
          },
        );
        const element = document.createElement("button");
        element.onclick = () => {
          setCount(count() + 1);
          flush();
        };
        createEffect(count, (value) => {
          element.textContent = `${label}:${value}`;
        });
        return element;
      };
    }
    const nativeImport = vi.fn(async (url: string) => {
      if (url === library.url) return { bootClientRevision };
      if (url === ref("6").url)
        return {
          default: (client: ClientModuleExecutionContext) => {
            client._$define(APP, app("A"));
            client._$define(STABLE, () => "stable");
          },
        };
      if (url === ref("8").url)
        return {
          default: (client: ClientModuleExecutionContext) => {
            client._$define(APP, app("C"));
          },
        };
      if (url === clientModuleUrl(C)) return {};
      throw new Error(`map-only artifact must not import: ${url}`);
    });
    const core = createModuleBroker({
      nativeImport,
      budget: { mode: "count-only", moduleRecords: 16 },
      estimate: () => ({ moduleRecords: 1 }),
      resolveProjectNamespace: () => () => ({}),
    });
    const mount = document.createElement("main");
    document.body.append(mount);
    const report = vi.fn();
    const ports: ClientBootPorts = {
      mount,
      report,
      moduleBroker: core.broker,
      patchPolicy: core.control,
      invocation: createInvocationTransportPort(async () => ({
        ok: false,
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        message: "not selected",
        repair: { id: "retry-after", params: { phase: "pre-accept" } },
      })),
      initialSlotHashes: new Map([
        [APP, digest("6")],
        [STABLE, digest("7")],
      ]),
    };
    const exact = core.control.prepareExactImage({
      preparationId: "boot:A",
      imageId: A,
      context: "boot",
      refs: [
        { ...library, kind: "library" },
        { ...ref("6"), kind: "cold-revision" },
      ],
    });
    const initial = await bootClientRevision.prepareCold(manifest(A, null, A), ports);
    initial.reveal();
    initial.finalize();
    exact.commit();
    const button = mount.querySelector("button")!;
    button.click();
    expect(button.textContent).toBe("A:1");
    const importsAfterA = nativeImport.mock.calls.map(([url]) => url);
    const stale = await bootClientRevision.preparePatch(manifest(mapOnlyImage, C, A, 1), ports);
    expect(stale.commit().kind).toBe("refused");
    expect(installedClientImage()?.releaseImageId).toBe(A);
    expect(nativeImport.mock.calls.map(([url]) => url)).toEqual(importsAfterA);
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({ code: "KST_CLIENT_REVISION_DELIVERY_REFUSED" }),
    );
    report.mockClear();
    const format = manifest(mapOnlyImage, A, A, 1);
    expect(format.sourceTarget!.head.seq).toBe(1);
    expect(format.cold.hash).not.toBe(A);
    const aborted = await bootClientRevision.preparePatch(format, ports);
    aborted.abort();
    expect(installedClientImage()?.releaseImageId).toBe(A);
    expect(installedClientImage()?.revealGeneration).toBe(0);
    expect(core.control.installedExactImage()?.imageId).toBe(A);
    const prepared = await bootClientRevision.preparePatch(format, ports);
    expect(prepared.commit().kind).toBe("installed");
    expect(installedClientImage()?.releaseImageId).toBe(mapOnlyImage);
    expect(installedClientImage()?.revealGeneration).toBe(1);
    expect(core.control.installedExactImage()?.imageId).toBe(mapOnlyImage);
    expect(nativeImport.mock.calls.map(([url]) => url)).toEqual(importsAfterA);
    expect(mount.querySelector("button")).toBe(button);
    expect(button.textContent).toBe("A:1");
    expect(bodyExecutions).toBe(1);
    expect(effectExecutions).toBe(1);
    const semantic = await bootClientRevision.preparePatch(manifest(C, mapOnlyImage, C), ports);
    expect(semantic.commit().kind).toBe("installed");
    expect(installedClientImage()?.releaseImageId).toBe(C);
    expect(installedClientImage()?.revealGeneration).toBe(2);
    expect(mount.textContent).toBe("C:0");
    // Stable's B artifact hash moved at B commit, so C must not import it again; a patch never
    // imports its cold module.
    expect(nativeImport.mock.calls.map(([url]) => url)).toEqual([...importsAfterA, ref("8").url]);
    expect(bodyExecutions).toBe(2);
    expect(effectExecutions).toBe(2);
    expect(report).not.toHaveBeenCalled();
  },
);
