import { createComponent, flush, type Component } from "solid-js";
import { render } from "@solidjs/web";
import type { PatchManifest, RuntimeSignalPlanV1, ReleaseImageId } from "@karst/atlas";
import { installClientExecution } from "../../../client-runtime/src/image/install";
import { createPatchLoader } from "../../../client-runtime/src/image/patch-loader";
import { prepareClientPatchInstallation } from "../../../client-runtime/src/image/client-installation";
import { setSiteModuleUrl } from "../../../client-runtime/src/image/sites";
import { liveSignalOrigins } from "../../../client-runtime/src/image/signal-origin";

export interface NativeListFixture {
  readonly before: {
    readonly url: string;
    readonly imageId: ReleaseImageId;
    readonly projectId: string;
    readonly plan: RuntimeSignalPlanV1;
    readonly libraryKey: string;
  };
  readonly manifest: PatchManifest;
  readonly abort: boolean;
  readonly settledText?: string;
}

/** Exact browser ESM, production wrappers, and the real prepared installer. */
export async function runNativeListInstall(fixture: NativeListFixture) {
  const { before } = fixture;
  const client = installClientExecution();
  setSiteModuleUrl(before.url);
  (await import(/* @vite-ignore */ before.url)).default(client);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => createComponent(client._$ref("app/main.tsx#App") as Component, {}) as never, host);
  flush();
  const inputs = () => [...host.querySelectorAll("input")];
  const snapshot = () => ({
    rows: inputs().map(node => ({ label: node.dataset.label, value: node.value, first: node.dataset.first })),
    text: host.textContent,
    placeholders: inputs().map(node => node.placeholder),
    chains: [...liveSignalOrigins(client).values()].flatMap(rows => [...rows]).map(row => row.chain.map(link => link.text)),
  });
  inputs().forEach((node, index) => {
    node.value = ["A", "B", "C"][index]!;
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
  flush();
  const initial = snapshot();
  const initialNodes = inputs();
  const loader = createPatchLoader({
    initialImageId: before.imageId,
    libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== before.libraryKey, initialSignalPlan: before.plan,
    moduleBroker: { importServed: ref => import(/* @vite-ignore */ ref.url) },
    report: () => undefined, installErrorHandler: () => ({ uninstall() {} }),
  });
  try {
    const prepared = await prepareClientPatchInstallation(loader, { revision: 1, manifest: fixture.manifest });
    const beforeCommit = snapshot();
    if (fixture.abort) prepared.abort();
    const outcome = prepared.commit();
    flush();
    if (fixture.settledText !== undefined) {
      const deadline = performance.now() + 5_000;
      while (host.textContent !== fixture.settledText) {
        if (performance.now() > deadline) throw Error(`successor did not settle: ${host.textContent}`);
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        flush();
      }
    }
    const final = snapshot();
    if (outcome.kind === "installed" && inputs()[0] !== undefined) {
      inputs()[0]!.value = "edited-after-install";
      inputs()[0]!.dispatchEvent(new Event("input", { bubbles: true }));
      flush();
    }
    return { initial, beforeCommit, final, interaction: snapshot(), outcome,
      retainedNodes: inputs().map(node => initialNodes.indexOf(node)) };
  } finally {
    dispose(); loader.dispose(); client.dispose(); host.remove(); setSiteModuleUrl(undefined);
  }
}
