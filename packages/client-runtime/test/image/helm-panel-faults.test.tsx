// @vitest-environment jsdom
// The generated Helm root's own panel failing after mount (BUGS #1609): Helm's boundary stops the
// panel, not the project's root slot boundary. The panel module is a stand-in whose effect throws on
// demand and which portals a dock, as the real panel does.
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetErrorHalt } from "@solidjs/signals";
import { flush } from "solid-js";
import { createInvocationTransportPort } from "@karst/client-runtime";
import { asReleaseImageId, clientModuleUrl, type RevisionManifest } from "@karst/atlas";

import { createHelmRoot } from "../../../helm/src/panel/helm-root";
import { HELM_DOCK_SHOWN_ATTRIBUTE } from "../../src/helm-document";
import {
  GENERATED_ROOT_CLIENT_ONLY,
  GENERATED_ROOT_FAULT_PORT,
} from "../../src/image-shared/module-execution";
import { bootClientRevision, resetBootState, type ClientBootPorts } from "../../src/image/boot";
import { currentClient, type ClientModuleExecutionContext } from "../../src/image/install";
import { clearSiteTables } from "../../src/image/sites";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";
/** The stand-in panel's control, set when the mock below builds the module. */
const panelControl = vi.hoisted(() => ({ setBroken: (_broken: boolean): void => undefined }));

vi.mock("../../../helm/src/panel/helm-panel", async () => {
  const { createEffect, createSignal } = await import("solid-js");
  const { Portal } = await import("@solidjs/web");
  const { holdHelmDockShown } = await import("../../src/helm-document");
  const [broken, setBroken] = createSignal(false);
  panelControl.setBroken = setBroken;
  return {
    HelmPanel: () => {
      // The dock holds the document's mark while it shows, as `dock-host.tsx` does.
      createEffect(
        () => true,
        () => holdHelmDockShown(document),
      );
      createEffect(broken, (value) => {
        if (value) throw new Error("panel exploded");
      });
      const panel = document.createElement("section");
      panel.setAttribute("data-helm-panel", "");
      return [
        panel,
        Portal({
          mount: document.querySelector("[data-helm-dock]")!,
          get children() {
            const dock = document.createElement("p");
            dock.id = "dock";
            return dock;
          },
        }),
      ];
    },
  };
});

const hash = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const PROJECT_ID = `npr2_b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const ROOT = "helm-faults#host-helm-root";
const APP = "app/main.tsx#App";

beforeEach(() => {
  panelControl.setBroken(false);
});

afterEach(() => {
  vi.restoreAllMocks();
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
});

/** The embedded panel renders in the task after the application's first paint. */
async function painted(): Promise<void> {
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
  flush();
}

it("stops Studio on a panel component's throw: the app keeps rendering and the report names no slot", async () => {
  const imageId = asReleaseImageId(hash("1"));
  const m: RevisionManifest = {
    imageId,
    compilerExecutionId: imageId,
    projectId: PROJECT_ID,
    library: [{ url: clientModuleUrl(hash("a")), hash: hash("a") }],
    cold: { url: clientModuleUrl(hash("b")), hash: hash("b") },
    entry: ROOT,
    ecosystemTouched: [],
  };
  const entry = (client: ClientModuleExecutionContext) => {
    client._$define(APP, () => "app");
    client._$define(
      ROOT,
      createHelmRoot(
        client._$ref(APP) as never,
        client[GENERATED_ROOT_FAULT_PORT],
        client[GENERATED_ROOT_CLIENT_ONLY],
      ),
    );
  };
  const reports: Parameters<ClientBootPorts["report"]>[0][] = [];
  const mount = document.createElement("div");
  const main = document.createElement("main");
  main.setAttribute("data-project-application", "");
  // The shell marks the release that runs in its container.
  main.setAttribute("data-project-version", "v1");
  main.append(mount);
  const dockHost = document.createElement("div");
  dockHost.setAttribute("data-helm-dock", "");
  document.body.append(main, dockHost);
  const modules: Record<string, unknown> = {
    [m.library[0]!.url]: {},
    [m.cold.url]: { default: entry },
  };
  const ports: ClientBootPorts = {
    moduleBroker: Object.freeze({
      importServed: async (ref: { readonly url: string }) => modules[ref.url],
      importAuthored: async () => {
        throw new Error("no authored import table");
      },
    }) as unknown as ClientBootPorts["moduleBroker"],
    mount,
    report: (report) => void reports.push(report),
    invocation: createInvocationTransportPort(async () => {
      throw new Error("no invocation");
    }),
  };
  await bootClientRevision(m, ports);
  await painted();
  expect(mount.textContent).toBe("app");
  expect(document.querySelector("[data-helm] [data-helm-panel]")).not.toBeNull();
  expect(dockHost.querySelector("#dock")).not.toBeNull();
  expect(document.documentElement.hasAttribute(HELM_DOCK_SHOWN_ATTRIBUTE)).toBe(true);
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

  panelControl.setBroken(true);
  flush();
  for (let turn = 0; turn < 3; turn += 1) await Promise.resolve();
  flush();

  expect(mount.textContent).toBe("app");
  expect(mount.querySelector("[data-component-error]")).toBeNull();
  const helm = document.querySelector("[data-helm]")!;
  expect(helm.querySelector("[data-helm-panel]")).toBeNull();
  expect(helm.querySelector('[role="alert"]')?.textContent).toBe(
    "Studio stopped: panel exploded. Reloading the page tries again.",
  );
  expect(helm.querySelector("button")?.textContent).toBe("Reload page");
  expect(dockHost.querySelector("#dock")).toBeNull();
  expect(document.documentElement.hasAttribute(HELM_DOCK_SHOWN_ATTRIBUTE)).toBe(false);
  expect(consoleError).toHaveBeenCalledTimes(1);
  expect(reports).toEqual([
    expect.objectContaining({
      code: "KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER",
      fault: "system",
      contained: true,
      params: expect.objectContaining({ causeMessage: "panel exploded" }),
    }),
  ]);
  expect(reports[0]!.params).not.toHaveProperty("slot");
});
