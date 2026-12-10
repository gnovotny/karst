// @vitest-environment jsdom
/**
 * An island document never boots the generated Helm root, so the island
 * runtime mounts the application's panel (`karst/helm`'s `mountEmbeddedHelmPanel`,
 * re-exported by the projected module) as its own root once the island hydrated. The panel
 * lives as long as the island: a binding-only successor (an unrelated source edit) keeps the same
 * panel, and disposing the island removes it. The shell's standalone controller hands over to it
 * and takes over again once the shell reports no application.
 *
 * ORDER MATTERS: a document hydrates once, so the steps share one island document.
 */
import { flush, resetErrorHalt } from "solid-js";
import { afterAll, describe, expect, it, vi } from "vitest";

import type { RuntimeSignalPlanV1 } from "@karst/atlas";

import { createConversationsChannel, setHelmPageChannel } from "../../../chat/src/binding";
import { mountEmbeddedHelmPanel } from "../../../helm/src/panel";
import { createStandaloneHelm } from "../../../browser-shell/src/project-browser-helm";
import { resetBootState } from "../../src/image/boot";
import { currentClient } from "../../src/image/install";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";
import { clearSiteTables } from "../../src/image/sites";
import type { UiIslandRevisionHandleV1 } from "../../src/image/ui-island-revision";
import {
  HOST_A,
  HOST_B,
  NATIVE_DATA,
  hex,
  islandMount,
  prepareIsland,
} from "./island-helm-harness";

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const panels = () =>
  document.querySelectorAll("[data-helm] > [data-helm-root] > [data-helm-panel]");
/** The embedded panel renders in the task after the application's first paint. */
const painted = async (): Promise<void> => {
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
  await import("../../../helm/src/panel/helm-panel");
  await new Promise((resolve) => setTimeout(resolve));
  flush();
};

let handle: UiIslandRevisionHandleV1 | undefined;

afterAll(() => {
  handle?.dispose();
  setHelmPageChannel(undefined);
  resetBootState();
  resetSingleInstanceForTests();
  resetErrorHalt();
  try {
    currentClient().dispose();
  } catch {
    /* none */
  }
  clearSiteTables();
  vi.unstubAllGlobals();
  flush();
  document.body.replaceChildren();
});

describe("island document Helm", () => {
  it("mounts after the island hydrated, survives a binding-only successor and leaves with the island", async () => {
    setHelmPageChannel(
      createConversationsChannel({
        fetch: () => new Promise<Response>(() => undefined),
        clientId: () => "pbc1_0123456789abcdef0123456789abcdef",
      }),
    );
    // The shell's document: the panel element before `<main>`, and its standalone controller with a
    // marker standalone panel.
    const element = document.createElement("div");
    element.setAttribute("data-helm", "");
    element.setAttribute("data-helm-module", `/__karst/project/shell/javascript/b3:${hex("9")}`);
    const mount = islandMount();
    document.body.append(element, mount);
    let standaloneDisposals = 0;
    const shell = createStandaloneHelm(document, async () => ({
      mountHelmPanel(wrapper: HTMLElement) {
        wrapper.append(document.createElement("aside"));
        return () => {
          standaloneDisposals += 1;
        };
      },
    }));
    const standalone = () => element.querySelector("[data-helm-standalone]");
    shell.setApplicationMounted(false);
    await settle();
    expect(standalone()).not.toBeNull();

    const mountPanel = vi.fn(mountEmbeddedHelmPanel);
    handle = prepareIsland({ mount, mountPanel });
    // Preparing evaluates nothing, and the reveal itself does not mount the panel.
    const revealed = handle.reveal();
    flush();
    expect(mountPanel).not.toHaveBeenCalled();
    expect(panels()).toHaveLength(0);
    // The release goes active while the island still hydrates: the standalone panel stays until
    // the application's panel appears.
    shell.setApplicationMounted(true);
    expect(standalone()).not.toBeNull();

    await revealed.outcome;
    await Promise.resolve();
    flush();
    expect(mountPanel).toHaveBeenCalledOnce();
    await painted();
    expect(panels()).toHaveLength(1);
    const panel = panels()[0]!;
    // Its own root, outside the island mount; the standalone panel hands over to it.
    expect(mount.contains(panel)).toBe(false);
    expect(panel.parentElement!.parentElement).toBe(element);
    await settle();
    expect(standalone()).toBeNull();
    expect(standaloneDisposals).toBe(1);

    // An unrelated source edit commits in place: the same panel stays.
    handle
      .prepareBindingSuccessor({
        predecessorImageId: HOST_A,
        successorImageId: HOST_B,
        signalPlan: { imageId: HOST_B, predecessorImageId: HOST_A } as RuntimeSignalPlanV1,
        nativeData: NATIVE_DATA,
      })
      .commit();
    await Promise.resolve();
    flush();
    expect(mountPanel).toHaveBeenCalledOnce();
    expect(panels()).toHaveLength(1);
    expect(panels()[0]).toBe(panel);

    // Disposing the island (`rollback-failed`, a replacement) removes the panel; once the shell
    // reports no application the standalone panel returns.
    handle.dispose();
    handle = undefined;
    flush();
    expect(panels()).toHaveLength(0);
    expect(element.isConnected).toBe(true);
    shell.setApplicationMounted(false);
    await settle();
    expect(standalone()).not.toBeNull();
  });
});
