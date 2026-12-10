// @vitest-environment jsdom
/**
 * An island's panel mount that throws is reported (KST_EMBEDDED_HELM_MOUNT_FAILED) instead of escaping as
 * an unhandled rejection. No embedded panel appears, so the shell's standalone panel stays.
 * Its own file: a document hydrates once.
 */
import { flush, resetErrorHalt } from "solid-js";
import { afterAll, describe, expect, it, vi } from "vitest";

import type { ClientRevisionBootDiagnostic } from "@karst/atlas";

import { createStandaloneHelm } from "../../../browser-shell/src/project-browser-helm";
import { resetBootState } from "../../src/image/boot";
import { currentClient } from "../../src/image/install";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";
import { clearSiteTables } from "../../src/image/sites";
import type { UiIslandRevisionHandleV1 } from "../../src/image/ui-island-revision";
import { hex, islandMount, prepareIsland } from "./island-helm-harness";

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

let handle: UiIslandRevisionHandleV1 | undefined;

afterAll(() => {
  handle?.dispose();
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

describe("island document Helm mount failure", () => {
  it("reports KST_EMBEDDED_HELM_MOUNT_FAILED and keeps the standalone panel", async () => {
    const element = document.createElement("div");
    element.setAttribute("data-helm", "");
    element.setAttribute("data-helm-module", `/__karst/project/shell/javascript/b3:${hex("9")}`);
    const mount = islandMount();
    document.body.append(element, mount);
    const shell = createStandaloneHelm(document, async () => ({
      mountHelmPanel(wrapper: HTMLElement) {
        wrapper.append(document.createElement("aside"));
        return () => undefined;
      },
    }));
    const standalone = () => element.querySelector("[data-helm-standalone]");
    shell.setApplicationMounted(false);
    await settle();
    expect(standalone()).not.toBeNull();

    const reports: ClientRevisionBootDiagnostic[] = [];
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      handle = prepareIsland({
        mount,
        mountPanel: () => {
          throw new Error("panel exploded");
        },
        report: (diagnostic) => reports.push(diagnostic),
      });
      const revealed = handle.reveal();
      shell.setApplicationMounted(true);
      await revealed.outcome;
      await settle();
      flush();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
    expect(unhandled).not.toHaveBeenCalled();
    expect(reports).toEqual([
      expect.objectContaining({
        code: "KST_EMBEDDED_HELM_MOUNT_FAILED",
        fault: "system",
        params: { reason: "mount-failed" },
        repairId: "report-system-fault",
      }),
    ]);
    expect(reports[0]!.message).toContain("panel exploded");
    expect(standalone()).not.toBeNull();
  });
});
