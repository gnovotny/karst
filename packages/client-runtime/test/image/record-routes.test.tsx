// @vitest-environment jsdom
/**
 * Record routes in the browser: the realm registry the island
 * revision publishes from its native route rows, read by `karst/catalog` `recordHref`.
 *
 * The island document is the real revision (`prepareUiIslandRevision`) over a jsdom document with
 * live hydration records; its one client site renders a list of record links. Native rows are
 * hand-constructed with `record` (`native-record-route-output.test.ts` covers the daemon producer).
 * One document hydrates once, so the cases share it and run in order.
 */
import { createComponent, flush, resetErrorHalt, type Component } from "solid-js";
import { render } from "@solidjs/web";
import { createFrameHost } from "@solidjs/web/frames";
import { afterAll, describe, expect, it, vi } from "vitest";

import { createInvocationTransportPort } from "@karst/client-runtime";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  asReleaseImageId,
  type NativeSolidDataOperations,
  type RuntimeSignalPlanV1,
  type UiPlanV1,
} from "@karst/atlas";

import { recordHref } from "../../../catalog/src/solid/record-routes";
import { resetBootState } from "../../src/image/boot";
import { resetChildOwners } from "../../src/image/child-owner";
import { currentClient, type ClientExecutionContext } from "../../src/image/install";
import { resetSingleInstanceForTests } from "../../src/image/single-instance";
import { clearSiteTables } from "../../src/image/sites";
import { clearStableHosts } from "../../src/image/stable-host";
import {
  prepareUiIslandRevision,
  type UiIslandRevisionHandleV1,
} from "../../src/image/ui-island-revision";

const hex = (digit: string): string => digit.repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HOST_A = asReleaseImageId(`b3:${hex("a")}`);
const HOST_B = asReleaseImageId(`b3:${hex("b")}`);
const HOST_C = asReleaseImageId(`b3:${hex("e")}`);
const HOST_D = asReleaseImageId(`b3:${hex("f")}`);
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

/** Root "/" with two `:id` pages; `records` names which carries `record` (and for which collection). */
function nativeData(records: Readonly<Record<string, string>>): NativeSolidDataOperations {
  const row = (routeId: string, pathContract: string, children: readonly string[] = []) => ({
    routeId,
    pathContract,
    children,
    preloadQueryUseSiteIds: [],
    ...(records[routeId] === undefined ? {} : { record: records[routeId] }),
  });
  return {
    serverReferences: [],
    actions: [],
    queries: [],
    reads: [],
    activeView: [],
    routes: [],
    router: {
      rootRouteId: "root",
      routes: [
        row("root", "/", ["people", "staff"]),
        row("people", "/people/:id"),
        row("staff", "/staff/:id"),
      ],
    },
  } as unknown as NativeSolidDataOperations;
}

const IDS = ["p1", "a b/c"];
let editorMounts = 0;
let linkMounts = 0;
let hrefAtInitialize: string | undefined;

function RecordLink(props: { readonly id: string }) {
  linkMounts += 1;
  return <a href={recordHref("people", props.id)}>{props.id}</a>;
}

function islandModule(client: ClientExecutionContext): void {
  // The projected initializer runs inside the reveal, before any hydration.
  hrefAtInitialize = recordHref("people", "p1");
  client._$define(EDITOR, () => {
    editorMounts += 1;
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

let handle: UiIslandRevisionHandleV1 | undefined;
const owners: (() => void)[] = [];

afterAll(() => {
  handle?.dispose();
  for (const dispose of owners) dispose();
  resetBootState();
  resetSingleInstanceForTests();
  resetErrorHalt();
  try {
    currentClient().dispose();
  } catch {
    /* none */
  }
  clearSiteTables();
  clearStableHosts();
  resetChildOwners();
  vi.unstubAllGlobals();
  flush();
  document.body.replaceChildren();
});

describe("record routes in an island document", () => {
  let list: HTMLElement;
  const hrefs = () => [...list.querySelectorAll("a")].map((anchor) => anchor.getAttribute("href"));

  it("reveal publishes the revision's record routes before authored code runs; island links read them", () => {
    vi.stubGlobal("_$HY", { r: {} });
    const mount = document.createElement("main");
    mount.innerHTML = '<solid-frame data-fid="tr-ui-root"></solid-frame>';
    document.body.append(mount);
    handle = prepareUiIslandRevision({
      plan: PLAN,
      releaseImageId: HOST_A,
      signalPlan: { imageId: HOST_A } as RuntimeSignalPlanV1,
      nativeData: nativeData({ people: "people" }),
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
      report: () => undefined,
      mount,
      hydration: { renderId: "t", clientOnlySlots: [], derivedRegions: [] },
      frameHost: createFrameHost(),
    });
    handle.reveal();
    flush();
    expect(hrefAtInitialize).toBe("/people/p1");
    // The client site, against the island store (as its Frame slot mounts it).
    list = document.body.appendChild(document.createElement("div"));
    owners.push(
      render(() => createComponent(currentClient()._$ref(EDITOR) as Component, {}), list),
    );
    flush();
    expect(hrefs()).toEqual(["/people/p1", "/people/a%20b%2Fc"]);
    expect([editorMounts, linkMounts]).toEqual([1, 2]);
  });

  it("a binding-only successor that moves or removes the record route updates the links without remounting", () => {
    const anchors = [...list.querySelectorAll("a")];
    const successor = (from: typeof HOST_A, to: typeof HOST_A, data: NativeSolidDataOperations) => {
      handle!
        .prepareBindingSuccessor({
          predecessorImageId: from,
          successorImageId: to,
          signalPlan: { imageId: to, predecessorImageId: from } as RuntimeSignalPlanV1,
          nativeData: data,
        })
        .commit();
      flush();
    };
    successor(HOST_A, HOST_B, nativeData({ staff: "people" }));
    expect(hrefs()).toEqual(["/staff/p1", "/staff/a%20b%2Fc"]);
    successor(HOST_B, HOST_C, nativeData({}));
    expect(hrefs()).toEqual([null, null]);
    expect([...list.querySelectorAll("a")]).toEqual(anchors);
    expect([editorMounts, linkMounts]).toEqual([1, 2]);
  });

  it("dispose withdraws the document's record routes", () => {
    handle!
      .prepareBindingSuccessor({
        predecessorImageId: HOST_C,
        successorImageId: HOST_D,
        signalPlan: { imageId: HOST_D, predecessorImageId: HOST_C } as RuntimeSignalPlanV1,
        nativeData: nativeData({ people: "people" }),
      })
      .commit();
    flush();
    expect(recordHref("people", "p1")).toBe("/people/p1");
    handle!.dispose();
    handle = undefined;
    flush();
    expect(recordHref("people", "p1")).toBeUndefined();
    expect(
      (globalThis as unknown as Record<PropertyKey, { current?: unknown }>)[
        Symbol.for("karst.record-routes.v1")
      ]?.current,
    ).toBeUndefined();
  });
});

describe("recordHref", () => {
  it("is undefined for a collection without a record page", () => {
    expect(recordHref("tasks", "t1")).toBeUndefined();
    expect(recordHref("people", 7)).toBeUndefined();
  });
});
