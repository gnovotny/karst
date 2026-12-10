// @vitest-environment jsdom
/**
 * An island document hydrates its server-rendered island in place: the real island revision
 * (`prepareUiIslandRevision`), the vendored Frames client and the kernel's claim windows over a jsdom
 * document whose Frame holds the island's server node, as the SSR document carries it.
 *
 * Frames (rc.15 `claimRender`) claims an adopted slot in two windows: it evaluates the fill, then
 * inserts the value. A `_$ref` body runs on first read under the owner it was called in. Read first
 * by the insert, it ran outside the insert window's claim owner, so the island's node was cloned
 * fresh and the server node stayed unclaimed (KST_HYDRATION_FAILED `unclaimed-server-nodes`). The second island
 * nests that laziness: its body returns another `_$ref` component's accessor, as a nested route
 * level's `children` (Router's outlet, a keyed `Show` over a client level's accessor) does.
 * A document hydrates once, so this file reveals one island document.
 */
import {
  createComponent,
  createContext,
  createSignal,
  flush,
  resetErrorHalt,
  Show,
  type Component,
} from "solid-js";
import { createFrameHost } from "@solidjs/web/frames";
import { afterAll, expect, it, vi } from "vitest";

import { createInvocationTransportPort } from "@karst/client-runtime";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  asReleaseImageId,
  uiNativeSlotAddressV1,
  type ClientRevisionBootDiagnostic,
  type NativeSolidDataOperations,
  type RuntimeSignalPlanV1,
  type UiPlanV1,
} from "@karst/atlas";

import { resetBootState } from "../../src/image/boot";
import { currentClient, type ClientExecutionContext } from "../../src/image/install";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";
import {
  prepareUiIslandRevision,
  type UiIslandRevisionHandleV1,
} from "../../src/image/ui-island-revision";

const hex = (digit: string): string => digit.repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HOST = asReleaseImageId(`b3:${hex("a")}`);
const MODULE_KEY = `assets/m/b3-${hex("c")}.js`;
const EDITOR = "app/editor.tsx#Editor";
const OUTER = "app/editor.tsx#Outer";
const INNER = "app/editor.tsx#Inner";
const site = { container: { kind: "module", modulePath: "app/editor.tsx" }, siteId: "s1" };
const outerSite = { ...site, siteId: "s2" };
const slot = {
  component: site,
  occurrence: { declarationSlot: "app/main.tsx#App", siteId: "site-1" },
};
const outerSlot = {
  component: outerSite,
  occurrence: { declarationSlot: "app/main.tsx#App", siteId: "site-2" },
};
const PLAN = {
  entry: { server: { declarationSlot: "app/main.tsx#App" }, client: null },
  routeIds: [],
  browserEntryKey: MODULE_KEY,
  modules: [{ side: "client", entryKey: MODULE_KEY }],
  sites: [
    { site, placement: "client", client: { entryKey: MODULE_KEY, declarationSlot: EDITOR } },
    {
      site: outerSite,
      placement: "client",
      client: { entryKey: MODULE_KEY, declarationSlot: OUTER },
    },
  ],
  slots: [slot, outerSlot],
} as unknown as UiPlanV1;
/** An island's one occurrence: its address, then the percent-encoded address as Frames' `$key`. */
const keyOf = (planned: unknown): string => {
  const address = uiNativeSlotAddressV1(planned as never);
  return `${address}#${encodeURIComponent(address).replace(/%[0-9A-F]{2}/gu, (part) => part.toLowerCase())}`;
};
const KEY = keyOf(slot);
const OUTER_KEY = keyOf(outerSlot);

const Route = createContext<string>();

function islandModule(client: ClientExecutionContext): void {
  client._$define(EDITOR, () => {
    const [count, setCount] = createSignal(0);
    return (
      <button id="count" onClick={() => setCount(count() + 1)}>
        {count()}
      </button>
    );
  });
  client._$define(INNER, () => {
    const [count, setCount] = createSignal(0);
    return (
      <button id="inner" onClick={() => setCount(count() + 1)}>
        {count()}
      </button>
    );
  });
  // Router's outlet shape: a keyed `Show` over a context provider whose child is a client
  // component's lazy accessor.
  client._$define(OUTER, () =>
    createComponent(Show, {
      when: true,
      keyed: true,
      children: () =>
        createComponent(
          Route as never,
          {
            value: "route",
            get children() {
              return createComponent(client._$ref(INNER) as Component, {});
            },
          } as never,
        ),
    } as never),
  );
}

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
  vi.unstubAllGlobals();
  flush();
  document.body.replaceChildren();
});

it("claims each island's server node under its Frame slot, a nested lazy body included; each stays live", async () => {
  // The SSR document: the server page's Frame, the island's slot range, and the slot's settled
  // (empty) input record.
  const record = Object.assign(Promise.resolve({}), { s: 1, v: {} });
  vi.stubGlobal("_$HY", {
    r: { [`sc:slot:tr-ui-root:${KEY}`]: record, [`sc:slot:tr-ui-root:${OUTER_KEY}`]: record },
  });
  const mount = document.createElement("main");
  mount.innerHTML =
    `<solid-frame data-fid="tr-ui-root" style="display:contents"><article id="page">` +
    `<p id="server">server</p><!--$--><!--slot:${KEY}:start--><button _hk="sc-tr-ui-root-${KEY}-0" id="count">0</button>` +
    `<!--slot:${KEY}:end--><!--/--><!--$--><!--slot:${OUTER_KEY}:start-->` +
    // Under the keyed `Show` and the provider, the inner body's element takes id `20` of the slot
    // (`200` before Solid 2.0.0, whose keyed `Show` adds one owner level fewer, #4848).
    `<button _hk="sc-tr-ui-root-${OUTER_KEY}-20" id="inner">0</button><!--slot:${OUTER_KEY}:end--><!--/--></article></solid-frame>`;
  document.body.append(mount);
  const serverNode = mount.querySelector("#count");
  const innerNode = mount.querySelector("#inner");
  const diagnostics: ClientRevisionBootDiagnostic[] = [];
  handle = prepareUiIslandRevision({
    plan: PLAN,
    releaseImageId: HOST,
    signalPlan: { imageId: HOST } as RuntimeSignalPlanV1,
    nativeData: {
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
    } as unknown as NativeSolidDataOperations,
    routeId: null,
    projectedModule: { default: islandModule },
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
    report: (diagnostic) => diagnostics.push(diagnostic),
    mount,
    hydration: { renderId: "t", clientOnlySlots: [], derivedRegions: [] },
    frameHost: createFrameHost(),
  });
  const hydration = handle.reveal();
  const root = await hydration.rootOutcome;
  expect(root.ok ? "ok" : root.diagnostic.params).toBe("ok");
  const outcome = await hydration.outcome;
  expect(outcome.ok ? "ok" : outcome.diagnostic.params).toBe("ok");
  expect(diagnostics).toEqual([]);
  expect(mount.querySelectorAll("#count")).toHaveLength(1);
  expect(mount.querySelector("#count")).toBe(serverNode);

  (serverNode as HTMLButtonElement).click();
  flush();
  expect(mount.querySelector("#count")).toBe(serverNode);
  expect(serverNode!.textContent).toBe("1");
  expect(mount.querySelectorAll("#inner")).toHaveLength(1);
  expect(mount.querySelector("#inner")).toBe(innerNode);
  (innerNode as HTMLButtonElement).click();
  flush();
  expect(innerNode!.textContent).toBe("1");
});
