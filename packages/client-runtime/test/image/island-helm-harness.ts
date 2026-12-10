/**
 * Island panel harness: one handwritten island plan (an `Editor` island under a
 * server-rendered `App`) prepared over a jsdom document with live hydration records. A document
 * hydrates once, so each test file reveals at most one island document.
 */
import { createFrameHost } from "@solidjs/web/frames";
import { vi } from "vitest";

import { createInvocationTransportPort } from "@karst/client-runtime";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  asReleaseImageId,
  type ClientRevisionBootDiagnostic,
  type NativeSolidDataOperations,
  type RuntimeSignalPlanV1,
  type UiPlanV1,
} from "@karst/atlas";

import { ISLAND_HELM_PANEL_EXPORT } from "../../src/image-shared/module-execution";
import type { ClientExecutionContext } from "../../src/image/install";
import {
  prepareUiIslandRevision,
  type UiIslandRevisionHandleV1,
} from "../../src/image/ui-island-revision";

export const hex = (digit: string): string => digit.repeat(CANONICAL_DIGEST_HEX_LENGTH);
export const HOST_A = asReleaseImageId(`b3:${hex("a")}`);
export const HOST_B = asReleaseImageId(`b3:${hex("b")}`);
const MODULE_KEY = `assets/m/b3-${hex("c")}.js`;
const EDITOR = "app/editor.tsx#Editor";
const site = { container: { kind: "module", modulePath: "app/editor.tsx" }, siteId: "s1" };
const PLAN = {
  entry: { server: { declarationSlot: "app/main.tsx#App" }, client: null },
  routeIds: [],
  browserEntryKey: MODULE_KEY,
  modules: [{ side: "client", entryKey: MODULE_KEY }],
  sites: [{ site, placement: "client", client: { entryKey: MODULE_KEY, declarationSlot: EDITOR } }],
  slots: [
    { component: site, occurrence: { declarationSlot: "app/main.tsx#App", siteId: "site-1" } },
  ],
} as unknown as UiPlanV1;
export const NATIVE_DATA = {
  serverReferences: [],
  actions: [],
  queries: [],
  reads: [],
  activeView: [],
  routes: [],
  router: {
    rootRouteId: "route:root",
    routes: [
      { routeId: "route:root", pathContract: "/", children: [], preloadQueryUseSiteIds: [] },
    ],
  },
} as unknown as NativeSolidDataOperations;

function islandModule(client: ClientExecutionContext): void {
  client._$define(EDITOR, () => document.createElement("p"));
}

/** The island's `<main>` mount with its server Frame; stubs the document's hydration records. */
export function islandMount(): HTMLElement {
  vi.stubGlobal("_$HY", { r: {} });
  const mount = document.createElement("main");
  mount.innerHTML = '<solid-frame data-fid="tr-ui-root"></solid-frame>';
  return mount;
}

/** Prepare the island over `mount`, its projected module re-exporting `mountPanel`. */
export function prepareIsland(input: {
  readonly mount: HTMLElement;
  readonly mountPanel: unknown;
  readonly report?: (diagnostic: ClientRevisionBootDiagnostic) => void;
}): UiIslandRevisionHandleV1 {
  return prepareUiIslandRevision({
    plan: PLAN,
    releaseImageId: HOST_A,
    signalPlan: { imageId: HOST_A } as RuntimeSignalPlanV1,
    nativeData: NATIVE_DATA,
    routeId: null,
    projectedModule: { default: islandModule, [ISLAND_HELM_PANEL_EXPORT]: input.mountPanel },
    projectedModuleUrl: `/${MODULE_KEY.slice("assets/".length)}`,
    invocation: createInvocationTransportPort(async () => {
      throw new Error("no invocation in this harness");
    }),
    moduleBroker: {
      importAuthored: async () => {
        throw new Error("no authored import in this harness");
      },
      importServed: async () => {
        throw new Error("no served import in this harness");
      },
    } as never,
    report: input.report ?? (() => undefined),
    mount: input.mount,
    hydration: { renderId: "t", clientOnlySlots: [], derivedRegions: [] },
    frameHost: createFrameHost(),
  });
}
