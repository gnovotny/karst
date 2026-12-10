// @vitest-environment jsdom
/**
 * The page's runtime observation over production
 * renderers: program mounts (`mountProgramClient`, the shared adapter and the interpreter)
 * and the interpreted install with a package compiled by the production JSX backend and
 * linked to the production library surface (`web-backend.ts`).
 *
 * A picked node resolves to its exact authored occurrence, the instance whose evaluation created
 * it and the use path that placed it: equal elements of two uses, equal literal siblings, keyed
 * rows, passed children, fragments, portal content, module-level helpers, anonymous component
 * closures, recursion and package output (`Dynamic` included). Records follow successors and
 * refused updates, retained closures keep their own unit's rows, an element whose site id a
 * successor moved resolves at its new site, two mounts stay distinct, and tracking off records
 * nothing.
 */
import { transformSync, types as t, type NodePath } from "@babel/core";
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  ProgramClientImagePort,
  ProgramClientInstalledImage,
} from "@karst/client-runtime/program-client-binding";
import {
  mountProgramClient,
  type ProgramClientMount,
} from "@karst/client-runtime/program-client-mount";
import {
  adoptInterpretedReleaseV1,
  defineInterpretedSlots,
} from "@karst/client-runtime/application-client";
import {
  capturePageContextV1,
  describePageLinksV1,
  resolvePagePickV1,
} from "@karst/client-runtime/page-capture";
import {
  createObservationTracker,
  createPageObservation,
  documentPageObservation,
  installedPageObservation,
  PROVISIONAL_OBSERVATION_SOURCE,
  type ObservationAttempt,
  type ObservationFrame,
  type PageObservationRuntime,
} from "@karst/client-runtime/page-observation";
import {
  installInterpreterInstance,
  type ClientInterpreterFailure,
} from "@karst/client-runtime/shared-client-adapter";
import { producerFault } from "@karst/server-operation/query";
import {
  applyNfUnitDeltaV1,
  decodeNfRecordV1,
  decodeNfUnitV1,
  nfUnitDeltaV1,
  type DecodedNfUnitV1,
} from "@karst/nf-core";
import {
  asReleaseImageId,
  authoredSiteRefKey,
  decodePageContextV1,
  pageContextOccurrenceV1,
  type PageContextSnapshotV1,
  type ObservationEventV1,
  type ObservationReleaseV1,
  type ObservationResolutionV1,
  type SourceOccurrenceV1,
} from "@karst/atlas";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import {
  deriveProject,
  normalizedSourceFileForDerivedV1,
} from "../../authoring/src/project-derive";
import { interpretedClientTransportOfLaneInputV1 } from "../src/compile/interpreted-client-transport";
import { jsxBackendTransform } from "../src/compile/jsx-backend";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import { markManagedQueryFailure } from "../../client-runtime/src/execution-error";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import {
  clientHostDiagnostic,
  resolveClientImageExport,
} from "../../client-runtime/src/image/program-client-image";
import * as backend from "../../client-runtime/src/image/web-backend";
import {
  programClientSuccessorFor,
  PROGRAM_CLIENT_LIBRARY_ID,
} from "../../client-runtime/test/image/fixtures/program-client-successor";

const IMAGE = asReleaseImageId(`b3:${"5".repeat(32)}`);
const MAIN = "karst-programs/demo/Main.tsx";
const R = `mpr1_b3:${"c".repeat(32)}` as const;
const T = `mpr1_b3:${"d".repeat(32)}` as const;
const U = `mpr1_b3:${"e".repeat(32)}` as const;
const LIBRARY = Object.freeze({ ...solidWeb, ...solid }) as unknown as Readonly<
  Record<string, unknown>
>;
const APP: Readonly<Record<string, string>> = Object.freeze({
  "src/state.ts": "export const unused = 1;\n",
});

const stores: ClientExecutionContext[] = [];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const store of stores.splice(0)) store.dispose();
  flush();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function trackingPage(tracking = true): PageObservationRuntime {
  const page = createPageObservation({ tracking });
  cleanups.push(() => page.dispose());
  return page;
}

function imagePort(
  store: ClientExecutionContext,
  page: PageObservationRuntime | undefined,
  runtimeTracking = true,
): ProgramClientImagePort {
  const installed: ProgramClientInstalledImage = {
    releaseImageId: IMAGE,
    installation: store,
    revealGeneration: 0,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library: LIBRARY,
    runtimeTracking,
    ...(page === undefined ? {} : { observation: page }),
  };
  return {
    current: () => installed,
    resolveExport: (installation, modulePath, exportName) =>
      resolveClientImageExport(installation as ClientExecutionContext, modulePath, exportName),
    onSuperseded: () => () => undefined,
    hostDiagnostic: clientHostDiagnostic,
  };
}

const envelope = async (
  program: string,
  programRevisionId: string,
  extra: {
    readonly activationId?: string;
    readonly stream?: { readonly streamId: string; readonly seq: number };
  } = {},
) =>
  (
    await programClientSuccessorFor({
      app: APP,
      programPath: MAIN,
      program,
      image: IMAGE,
      programRevisionId,
      ...extra,
    })
  ).bytes;

async function mount(
  port: ProgramClientImagePort,
  bytes: Uint8Array,
  programId?: string,
): Promise<{ mount: ProgramClientMount; host: HTMLElement; failures: ClientInterpreterFailure[] }> {
  const failures: ClientInterpreterFailure[] = [];
  const host = document.createElement("section");
  document.body.append(host);
  const result = await mountProgramClient(bytes, {
    image: port,
    container: host,
    entryId: `client:${MAIN}#Main`,
    ...(programId === undefined ? {} : { programId }),
    onFailure: (failure) => {
      failures.push(failure);
    },
  });
  if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
  cleanups.push(() => result.mount.dispose());
  return { mount: result.mount, host, failures };
}

function installStore(): ClientExecutionContext {
  const store = installClientExecution();
  stores.push(store);
  return store;
}

const click = (host: Element, id: string): void => {
  (host.querySelector(`[id="${id}"]`) as HTMLElement).click();
  flush();
};

function exact(
  resolution: ObservationResolutionV1,
): Extract<ObservationResolutionV1, { kind: "exact" }> {
  if (resolution.kind !== "exact")
    throw new Error(`expected exact, got ${JSON.stringify(resolution)}`);
  return resolution;
}
const siteOf = (occurrence: SourceOccurrenceV1): string => authoredSiteRefKey(occurrence.site);
const containerName = (occurrence: SourceOccurrenceV1): string => {
  const container = occurrence.site.container;
  return container.kind === "module"
    ? `module:${container.modulePath}`
    : container.declaration.localName;
};
/** Events delivered after the next microtask. */
async function settle(events: ObservationEventV1[][]): Promise<ObservationEventV1[]> {
  await Promise.resolve();
  await Promise.resolve();
  return events.splice(0).flat();
}

const CARDS = `import { createSignal, For, Show } from "solid-js";
const cell = (text: string) => <b id="cell">{text}</b>;
function makeTag() { return (props: { label: string }) => <u class="anon">{props.label}</u>; }
function InfoCard(props: { title: string }) {
  return <div class="card"><h3>{props.title}</h3></div>;
}
export function Main() {
  const Chip = makeTag();
  const [items, setItems] = createSignal(["a", "b", "c"]);
  const [open, setOpen] = createSignal(false);
  return <main>
    {cell("m")}
    <Chip label="t" />
    <InfoCard title="Orders" />
    <InfoCard title="Customers" />
    <ul id="siblings"><li>Item</li><li>Item</li></ul>
    <ul id="rows"><For each={items()}>{(item) => <li>{item}</li>}</For></ul>
    <button id="reverse" onClick={() => setItems([...items()].reverse())}>r</button>
    <button id="drop" onClick={() => setItems(items().slice(1))}>d</button>
    <button id="open" onClick={() => setOpen(!open())}>o</button>
    <Show when={open()}><p id="extra">extra</p></Show>
  </main>;
}
`;

describe("Program mount observation", () => {
  it("resolves equal elements of two uses to one occurrence in distinct instances", async () => {
    const page = trackingPage();
    const { host } = await mount(imagePort(installStore(), page), await envelope(CARDS, R));
    const [orders, customers] = [...host.querySelectorAll("h3")].map((h3) =>
      exact(page.resolve(h3)),
    );
    expect(orders!.occurrence).toEqual(customers!.occurrence);
    expect(orders!.occurrence).toMatchObject({
      kind: "intrinsic",
      basis: { kind: "program-mount", programRevisionId: R },
    });
    expect(containerName(orders!.occurrence)).toBe("InfoCard");
    expect(orders!.instance).not.toBe(customers!.instance);
    // Each heading's path starts at its own `<InfoCard>` use in Main and ends at the entry.
    expect(orders!.uses.end).toBeNull();
    expect(orders!.uses.links.map((link) => [link.kind, containerName(link)])).toEqual([
      ["component-use", "Main"],
    ]);
    expect(siteOf(orders!.uses.links[0]!)).not.toBe(siteOf(customers!.uses.links[0]!));
    // Text inside the heading resolves to it.
    expect(page.resolve(host.querySelector("h3")!.firstChild!)).toEqual(orders);

    const instances = page.instances();
    expect(instances.map((row) => row.component.declaration.localName)).toEqual([
      "Main",
      "InfoCard",
      "InfoCard",
    ]);
    expect(instances[0]!.parent).toBeNull();
    expect(instances[0]!.uses).toEqual({ links: [], end: null });
    expect(instances.slice(1).map((row) => row.parent)).toEqual([
      instances[0]!.instance,
      instances[0]!.instance,
    ]);
    expect(instances.slice(1).map((row) => row.instance)).toEqual([
      orders!.instance,
      customers!.instance,
    ]);
    expect(instances[2]!.uses.links[0]).toEqual(customers!.uses.links[0]);

    const headings = page.matches(orders!.occurrence);
    expect(headings.map((match) => match.instance)).toEqual([
      orders!.instance,
      customers!.instance,
    ]);
    expect(headings.map((match) => match.roots)).toEqual(
      [...host.querySelectorAll("h3")].map((h3) => [h3]),
    );
    const secondUse = page.matches(customers!.uses.links[0]!);
    expect(secondUse).toEqual([
      { instance: instances[0]!.instance, roots: [host.querySelectorAll(".card")[1]] },
    ]);
    expect(page.bases()).toEqual([orders!.occurrence.basis]);
  });

  it("describes each link by its roster head and owner, and names the mount's program", async () => {
    const page = trackingPage();
    const { host } = await mount(imagePort(installStore(), page), await envelope(CARDS, R), "demo");
    const [orders, customers] = [...host.querySelectorAll("h3")].map((h3) =>
      describePageLinksV1(page, page.resolve(h3)),
    );
    const owner = { kind: "program", programId: "demo" };
    expect(orders!.map((link) => [link.role, link.head, link.owner])).toEqual([
      ["element", { kind: "intrinsic", tag: "h3" }, owner],
      [
        "use",
        {
          kind: "component",
          name: "InfoCard",
          members: [],
          definition: { scope: "module", modulePath: MAIN, localName: "InfoCard" },
        },
        owner,
      ],
    ]);
    // Same `<h3>`, different `InfoCard` uses: the evidence tells Orders from Customers.
    expect(orders![0]!.occurrence).toEqual(customers![0]!.occurrence);
    expect(siteOf(orders![1]!.occurrence)).not.toBe(siteOf(customers![1]!.occurrence));
    // An anonymous closure's use names the binding it is read from (`const Chip` in Main), not its maker.
    expect(describePageLinksV1(page, page.resolve(host.querySelector(".anon")!))[1]!.head).toEqual({
      kind: "component",
      name: "Chip",
      members: [],
      definition: {
        scope: "component",
        modulePath: MAIN,
        componentName: "Main",
        localName: "Chip",
      },
    });
    const basis = page.bases()[0]!;
    expect(page.programMount(basis)).toEqual({ programId: "demo", container: host });
    expect(page.programMount({ kind: "project", ...RELEASE })).toBeUndefined();
    expect(describePageLinksV1(page, { kind: "unavailable", reason: "unregistered-node" })).toEqual(
      [],
    );
  });

  it("resolves equal literal siblings, keyed rows, a module-level helper and an anonymous closure exactly", async () => {
    const page = trackingPage();
    const { host } = await mount(imagePort(installStore(), page), await envelope(CARDS, R));
    const main = exact(page.resolve(host.querySelector("main")!));
    // Template children of one clone: two equal `<li>Item</li>` are two occurrences.
    const siblings = [...host.querySelectorAll("#siblings > li")].map((li) =>
      exact(page.resolve(li)),
    );
    expect(siblings).toHaveLength(2);
    expect(siteOf(siblings[0]!.occurrence)).not.toBe(siteOf(siblings[1]!.occurrence));
    expect(siblings.every((row) => row.instance === main.instance)).toBe(true);
    // Rows of one `For` callback share one occurrence.
    const rows = [...host.querySelectorAll("#rows > li")].map((li) => exact(page.resolve(li)));
    expect(new Set(rows.map((row) => siteOf(row.occurrence))).size).toBe(1);
    // A module-level arrow (element-valued module JSX itself is refused, KST_INVALID_JSX_ATTRIBUTE_OR_CHILD): its own
    // module-level container; the instance whose run called it.
    const cell = exact(page.resolve(host.querySelector("#cell")!));
    expect(containerName(cell.occurrence)).toBe(`module:${MAIN}`);
    expect(cell.instance).toBe(main.instance);
    expect(cell.uses).toEqual({ links: [], end: null });
    // An anonymous component closure (`const Chip = makeTag()` in Main): no instance of its own; its
    // element is in `makeTag` (a module-level container), placed by the `<Chip>` use in Main.
    const tag = exact(page.resolve(host.querySelector(".anon")!));
    expect(containerName(tag.occurrence)).toBe(`module:${MAIN}`);
    expect(siteOf(tag.occurrence)).not.toBe(siteOf(cell.occurrence));
    expect(tag.instance).toBe(main.instance);
    expect(tag.uses.links.map((link) => [link.kind, containerName(link)])).toEqual([
      ["component-use", "Main"],
    ]);
    expect(page.instances().map((row) => row.component.declaration.localName)).toEqual([
      "Main",
      "InfoCard",
      "InfoCard",
    ]);
  });

  it("follows keyed reorder and removal and notifies a conditional intrinsic", async () => {
    const page = trackingPage();
    const { host } = await mount(imagePort(installStore(), page), await envelope(CARDS, R));
    const events: ObservationEventV1[][] = [];
    page.subscribe((batch) => {
      events.push([...batch]);
    });
    const rowOccurrence = exact(page.resolve(host.querySelector("#rows > li")!)).occurrence;
    const rootsText = () =>
      page
        .matches(rowOccurrence)
        .map((match) => match.roots.map((node) => node.textContent).join());
    expect(rootsText()).toEqual(["a", "b", "c"]);

    click(host, "reverse");
    expect(rootsText()).toEqual(["c", "b", "a"]);
    click(host, "drop");
    expect(rootsText()).toEqual(["b", "a"]);
    const removed = await settle(events);
    expect(removed).toContainEqual({
      kind: "registration",
      instance: exact(page.resolve(host.querySelector("main")!)).instance,
      occurrence: rowOccurrence,
    });

    click(host, "open");
    const extra = exact(page.resolve(host.querySelector("#extra")!));
    expect(await settle(events)).toEqual([
      { kind: "registration", instance: extra.instance, occurrence: extra.occurrence },
    ]);
    click(host, "open");
    expect(page.matches(extra.occurrence)).toEqual([]);
    expect(await settle(events)).toEqual([
      { kind: "registration", instance: extra.instance, occurrence: extra.occurrence },
    ]);
  });

  it("moves records to a successor and keeps the predecessor's after a refused update", async () => {
    const page = trackingPage();
    const { mount: live, host } = await mount(
      imagePort(installStore(), page),
      await envelope(CARDS, R),
    );
    const events: ObservationEventV1[][] = [];
    page.subscribe((batch) => {
      events.push([...batch]);
    });
    const before = page.instances().map((row) => row.instance);

    // Main re-runs in place: its instance continues, and so do the `InfoCard` instances it renders
    // again, each paired by its unchanged content under the preserved `<main>`.
    const next = await live.update(
      await envelope(CARDS.replace("<main>", `<main title="next">`), T),
    );
    expect(next).toMatchObject({ ok: true, changed: [{ localName: "Main" }], resets: [] });
    flush();
    const committed = await settle(events);
    expect(committed).toHaveLength(4);
    expect(committed).toEqual(
      expect.arrayContaining([
        { kind: "successor", instance: before[0] },
        { kind: "successor", instance: before[1] },
        { kind: "successor", instance: before[2] },
        { kind: "bases" },
      ]),
    );
    const after = page.instances().map((row) => row.instance);
    expect(after).toEqual(before);
    const heading = exact(page.resolve(host.querySelector("h3")!));
    expect(heading.occurrence.basis).toMatchObject({ kind: "program-mount", programRevisionId: T });

    const failed = await live.update(
      await envelope(
        CARDS.replace("<main>", `<main title="next">`).replace(
          `return <div`,
          `throw new Error("card");\n  return <div`,
        ),
        U,
      ),
    );
    expect(failed).toMatchObject({
      ok: false,
      revisionId: T,
      diagnostics: [{ code: "KST_PROGRAM_CLIENT_UPDATE_FAILED" }],
    });
    flush();
    const reverted = await settle(events);
    // The attempt's own records were never visible; the revert re-ran the running instances.
    expect(reverted).toContainEqual({ kind: "rollback", instance: after[0] });
    expect(
      reverted.every((event) => event.kind === "rollback" && after.includes(event.instance)),
    ).toBe(true);
    expect(page.instances().map((row) => row.instance)).toEqual(after);
    // Only the predecessor's records remain: every element resolves exactly in the running basis.
    for (const element of host.querySelectorAll("main, main *")) {
      expect(exact(page.resolve(element)).occurrence.basis).toMatchObject({ programRevisionId: T });
    }
    expect(page.instances().map((row) => row.component.declaration.localName)).toEqual([
      "Main",
      "InfoCard",
      "InfoCard",
    ]);
  });

  it("keeps a pending preview's output provisional and leaves no record after it reverts", async () => {
    const page = trackingPage();
    const { mount: live, host } = await mount(
      imagePort(installStore(), page),
      await envelope(CARDS, R),
    );
    const events: ObservationEventV1[][] = [];
    page.subscribe((batch) => {
      events.push([...batch]);
    });
    const running = page.instances().map((row) => row.instance);
    const saved = exact(page.resolve(host.querySelector("h3")!));
    const heading = saved.occurrence.site;
    // A heading renders for its own row, then for the `InfoCard` use that placed it.
    const sites = [heading, ...saved.uses.links.map((link) => link.site)];
    expect(page.sitesOf(host.querySelector("h3")!)).toEqual(sites);
    const mainSite = exact(page.resolve(host.querySelector("main")!)).occurrence.site;
    expect(page.pendingNodes(heading)).toEqual([]);
    const preview = await live.preview(
      await envelope(CARDS.replace("<main>", `<main title="preview">`), T, {
        activationId: undefined,
      }),
    );
    expect(preview.ok).toBe(true);
    flush();
    expect(host.querySelector("main")!.title).toBe("preview");
    // The pending output of one site, as the local preview port reads its candidate's nodes.
    expect(page.pendingNodes(heading)).toEqual([...host.querySelectorAll("h3")]);
    expect(page.pendingNodes(heading)).toHaveLength(2);
    // The stream indicator reads the sites of the pending output that `resolve` withholds.
    expect(page.sitesOf(host.querySelector("h3")!)).toEqual(sites);
    expect(page.sitesOf(host.querySelector("main")!)).toEqual([mainSite]);
    expect(page.sitesOf(host)).toEqual([]);
    expect(page.resolve(host.querySelector("main")!)).toEqual({
      kind: "unavailable",
      reason: "provisional",
    });
    expect(page.resolve(host.querySelector("h3")!)).toEqual({
      kind: "unavailable",
      reason: "provisional",
    });
    expect(await settle(events)).toEqual([]);
    await live.revertPreview();
    flush();
    expect(host.querySelector("main")!.title).toBe("");
    expect(page.pendingNodes(heading)).toEqual([]);
    const main = exact(page.resolve(host.querySelector("main")!));
    expect(main.occurrence.basis).toMatchObject({ programRevisionId: R });
    expect(page.instances()[0]!.instance).toBe(running[0]);
    expect(
      (await settle(events)).filter(
        (event) => event.kind === "successor" || event.kind === "bases",
      ),
    ).toEqual([]);
  });

  it("resolves a retained closure in its own unit after a declaration above it moved", async () => {
    const page = trackingPage();
    const { mount: live, host } = await mount(
      imagePort(installStore(), page),
      await envelope(CARDS, R),
    );
    const before = exact(page.resolve(host.querySelector("h3")!));
    // A declaration inserted above shifts every later path. Main re-runs from the successor's
    // unit; the unchanged `InfoCard` keeps its closure, which evaluates the predecessor's unit.
    const spacer = CARDS.replace(
      "function InfoCard",
      "function Spacer() { return <hr />; }\nfunction InfoCard",
    ).replace("<main>", `<main title="next">`);
    expect(await live.update(await envelope(spacer, T))).toMatchObject({
      ok: true,
      changed: [{ localName: "Spacer" }, { localName: "Main" }],
    });
    flush();
    expect(exact(page.resolve(host.querySelector("main")!)).occurrence.basis).toMatchObject({
      programRevisionId: T,
    });
    const headings = [...host.querySelectorAll("h3")].map((h3) => exact(page.resolve(h3)));
    expect(headings.map((row) => row.occurrence)).toEqual(
      [0, 1].map(() => ({ ...before.occurrence, basis: headings[0]!.occurrence.basis })),
    );
    expect(headings[0]!.occurrence.basis).toMatchObject({ programRevisionId: T });
    expect(page.matches(headings[0]!.occurrence).map((match) => match.roots[0])).toEqual([
      ...host.querySelectorAll("h3"),
    ]);
  });

  it("resolves every element of an edited declaration whose paths shifted, across successive updates", async () => {
    const page = trackingPage();
    const { mount: live, host } = await mount(
      imagePort(installStore(), page),
      await envelope(CARDS, R),
    );
    const siblingsBefore = [...host.querySelectorAll("#siblings > li")].map((li) =>
      siteOf(exact(page.resolve(li)).occurrence),
    );
    const inserted = CARDS.replace(
      `<ul id="siblings">`,
      `<p id="new">new</p>\n    <ul id="siblings">`,
    );
    expect(await live.update(await envelope(inserted, T))).toMatchObject({
      ok: true,
      changed: [{ localName: "Main" }],
    });
    flush();
    const read = () => {
      const siblings = [...host.querySelectorAll("#siblings > li")].map((li) =>
        exact(page.resolve(li)),
      );
      expect(siblings.map((row) => row.occurrence.basis)).toEqual(
        siblings.map(() =>
          expect.objectContaining({
            programRevisionId:
              page.bases()[0]!.kind === "program-mount"
                ? (page.bases()[0] as { programRevisionId: string }).programRevisionId
                : "",
          }),
        ),
      );
      return siblings.map((row) => siteOf(row.occurrence));
    };
    const shifted = read();
    expect(new Set(shifted).size).toBe(2);
    expect(shifted).not.toEqual(siblingsBefore);
    expect(exact(page.resolve(host.querySelector("#new")!)).occurrence.kind).toBe("intrinsic");
    for (const li of host.querySelectorAll("#rows > li, main *"))
      expect(page.resolve(li).kind).toBe("exact");
    // A second edit moves them back: nothing from the first update lingers.
    expect(await live.update(await envelope(CARDS, U))).toMatchObject({ ok: true });
    flush();
    expect(read()).toEqual(siblingsBefore);
    expect(host.querySelector("#new")).toBeNull();
  });

  it("reports no instance for a child written in an outer recursive instance and rendered by an inner one", async () => {
    const page = trackingPage();
    const TREE = `function Tree(props: { depth: number; children?: unknown }) {
  return <div class="tree">{props.depth < 1 ? <Tree depth={props.depth + 1}><i class="authored">x</i></Tree> : null}{props.children}<s class="own">o</s></div>;
}
export function Main() { return <main><Tree depth={0} /></main>; }
`;
    const { host } = await mount(imagePort(installStore(), page), await envelope(TREE, R));
    const trees = page.instances().filter((row) => row.component.declaration.localName === "Tree");
    expect(trees).toHaveLength(2);
    // Written in depth 0, rendered by depth 1: both are on the chain, so the instance is not claimed.
    const authored = exact(page.resolve(host.querySelector(".authored")!));
    expect(containerName(authored.occurrence)).toBe("Tree");
    expect(authored.instance).toBeNull();
    // Depth 0's own element: only one Tree is on its chain.
    const outer = host.querySelector(".tree")!.lastElementChild!;
    const inner = host.querySelector(".tree .tree > s.own")!;
    expect(outer.matches("s.own")).toBe(true);
    expect(exact(page.resolve(outer!)).instance).toBe(trees[0]!.instance);
    expect(exact(page.resolve(inner!)).instance).toBeNull();
  });

  it("keeps two simultaneous mounts distinct and lists them in mount order", async () => {
    const page = trackingPage();
    const store = installStore();
    const first = await mount(
      imagePort(store, page),
      await envelope(CARDS, R, { activationId: "0f8fad5b-d9cb-469f-a165-70867728950e" }),
    );
    const second = await mount(
      imagePort(store, page),
      await envelope(CARDS, R, { activationId: "7c9e6679-7425-40de-944b-e07fc1f90ae7" }),
    );
    const a = exact(page.resolve(first.host.querySelector("h3")!));
    const b = exact(page.resolve(second.host.querySelector("h3")!));
    expect(page.bases()).toEqual([a.occurrence.basis, b.occurrence.basis]);
    expect(a.occurrence.basis).not.toEqual(b.occurrence.basis);
    expect(a.instance).not.toBe(b.instance);
    expect(page.matches(a.occurrence).map((match) => match.roots[0])).toEqual([
      ...first.host.querySelectorAll("h3"),
    ]);
    expect(page.instances()).toHaveLength(6);
    second.mount.dispose();
    expect(page.bases()).toEqual([a.occurrence.basis]);
    expect(page.instances()).toHaveLength(3);
  });

  it("resolves a streamed candidate's output provisional while listing its basis", async () => {
    const page = trackingPage();
    const { host } = await mount(
      imagePort(installStore(), page),
      await envelope(CARDS, R, { stream: { streamId: "s1", seq: 1 } }),
    );
    expect(page.resolve(host.querySelector("h3")!)).toEqual({
      kind: "unavailable",
      reason: "provisional",
    });
    expect(page.instances()).toEqual([]);
    expect(page.bases()).toMatchObject([{ kind: "program-mount", programRevisionId: R }]);
  });

  it("records nothing with tracking off", async () => {
    const page = trackingPage();
    const { host } = await mount(imagePort(installStore(), page, false), await envelope(CARDS, R));
    expect(page.resolve(host.querySelector("h3")!)).toEqual({
      kind: "unavailable",
      reason: "unregistered-node",
    });
    expect(page.instances()).toEqual([]);
    expect(page.bases()).toEqual([]);
    const off = trackingPage(false);
    expect(off.tracking).toBe(false);
    expect(off.resolve(host.querySelector("h3")!)).toEqual({
      kind: "unavailable",
      reason: "tracking-off",
    });
    expect(off.bases()).toEqual([]);
  });
});

// ── Interpreted install with package output ──────────────────────────

const projectId = `npr2_b3:${"a".repeat(32)}` as const;
const VERSION = `b3:${"9".repeat(32)}` as const;
const RELEASE = Object.freeze({
  versionId: VERSION,
  clientImageId: `b3:${"d".repeat(32)}` as const,
});

/** Package code, compiled by the production JSX backend and linked to the production library surface. */
const PANEL = `import { Errored, Show, For, createSignal } from "solid-js";
import { Dynamic, dynamic } from "@solidjs/web";
export const panelControls = {};
export function Panel(props) {
  const [open, setOpen] = createSignal(false);
  const [rows, setRows] = createSignal([]);
  panelControls[props.title] = { setOpen, setRows };
  return (
    <section class="panel">
      <h4>{props.title}</h4>
      <div class="body">{props.children}</div>
      <Show when={open()}><p class="deferred">later</p></Show>
      <ul class="rows"><For each={rows()}>{(r) => <li class="row">{r}</li>}</For></ul>
      <Dynamic component="em">dyn</Dynamic>
    </section>
  );
}
/** Output with no template root: the element \`Dynamic\` creates is the use's only node. */
export function Tagged(props) {
  return <Dynamic component="mark">{props.children}</Dynamic>;
}
const [stillTag, setStillTag] = createSignal("kbd");
export const stillControls = { setStillTag };
/** A package component whose own error boundary shows a fallback for its children. */
export function SafeBox(props) {
  return <Errored fallback={<p class="safe">Box failed</p>}>{props.children}</Errored>;
}
export function Still() {
  const Fixed = dynamic(() => stillTag(), { static: true });
  return <Fixed class="still">s</Fixed>;
}
`;

const APPLICATION = `import { Portal } from "@solidjs/web";
import { Program } from "karst/programs";
import { Panel, Tagged, Still } from "@acme/ui";
function Label(props: { text: string }) {
  return <><span class="label">{props.text}</span><b class="label">!</b></>;
}
export default function App() {
  return (
    <main>
      <Panel title="P1"><p id="passed">Passed child</p></Panel>
      <Panel title="P2"><p>Other child</p></Panel>
      <Label text="frag" />
      <Tagged>t</Tagged>
      <Still />
      <Portal><div class="portal">Portaled</div></Portal>
      <Program name="first" />
    </main>
  );
}
`;

/** The package module over the production library surface (`web-backend.ts` plus `solid-js`). */
async function packageModule(): Promise<{
  Panel: unknown;
  Tagged: unknown;
  Still: unknown;
  SafeBox: unknown;
  stillControls: { setStillTag(v: string): void };
  panelControls: Record<string, { setOpen(v: boolean): void; setRows(v: string[]): void }>;
}> {
  vi.stubGlobal("__pageObservationPackage", { ...solid, ...backend });
  const compiled = transformSync(await jsxBackendTransform(PANEL, "panel.tsx"), {
    babelrc: false,
    configFile: false,
    plugins: [
      () => ({
        visitor: {
          ImportDeclaration(path: NodePath<t.ImportDeclaration>) {
            path.replaceWith(
              t.variableDeclaration(
                "const",
                path.node.specifiers.map((spec) => {
                  if (!t.isImportSpecifier(spec))
                    throw new Error("expected a named library import");
                  const imported = t.isIdentifier(spec.imported)
                    ? spec.imported.name
                    : spec.imported.value;
                  return t.variableDeclarator(
                    spec.local,
                    t.memberExpression(
                      t.memberExpression(
                        t.identifier("globalThis"),
                        t.identifier("__pageObservationPackage"),
                      ),
                      t.stringLiteral(imported),
                      true,
                    ),
                  );
                }),
              ),
            );
          },
        },
      }),
    ],
  })!.code!;
  const module = await import(
    /* @vite-ignore */ `data:text/javascript,${encodeURIComponent(compiled)}`
  );
  // One module instance per test file: start every test from the initial tag.
  module.stillControls.setStillTag("kbd");
  return module;
}

async function installApplication(
  source: string,
  Mount: (props: Record<string, unknown>) => unknown,
  runtimeTracking = true,
  /** More exports of every package the application imports. */
  exports: Readonly<Record<string, unknown>> = {},
) {
  const panel = await packageModule();
  const store = installClientExecution(undefined, undefined, runtimeTracking);
  stores.push(store);
  const native = { ...solidWeb, ...solid };
  /** The last installed unit at each path. */
  const held = new Map<string, DecodedNfUnitV1>();
  /** Prepare `source` as the issuer would and install it for `release`. */
  const install = async (source: string, release: ObservationReleaseV1, seq: number) => {
    const derived = await deriveProject([{ path: "app/main.tsx", source }], {
      routing: undefined,
      artifactPins: { programId: "observation", activationId: "observation" },
    });
    const project = {
      files: derived.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: 0,
      rewrites: [],
      classDegrades: [],
    };
    const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "observation",
      walEpoch: "epoch",
      seq,
      projectId,
    });
    const { revision } = await admittedNativeClientInput({
      project,
      projectId,
      authoredSiteRoster: roster,
      admittedServerReferences: derived.nativeServerReferences,
      nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
      nativeRouterActions: derived.nativeRouterActions!,
    });
    const prepared = prepareApplicationClient({
      project,
      defaults: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
      },
      ssr: false,
      entry: "app/main.tsx#App",
      installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
      transport: interpretedClientTransportOfLaneInputV1(revision),
    });
    if (prepared === undefined) throw new Error("NF record absent");
    // A successor's unit arrives as a delta over the unit the page holds at its path, as a release
    // delivers it: an unchanged module keeps the held unit's module root.
    const units = new Map(
      [...prepared.units.values()].map((row) => {
        const decoded = decodeNfUnitV1(row.bytes, { verify: "issuer" });
        const basis = held.get(decoded.unit.path);
        const unit =
          basis === undefined
            ? decoded
            : applyNfUnitDeltaV1(basis, nfUnitDeltaV1(basis, decoded), "unit");
        held.set(unit.unit.path, unit);
        return [row.id, unit] as const;
      }),
    );
    return (
      await installInterpreterInstance({
        kind: "application",
        recordId: prepared.id,
        release,
        record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
        units,
        library: native,
        importLibrary: async (binding: { readonly specifier: string }) =>
          binding.specifier === "karst/programs"
            ? { Program: Mount }
            : {
                ...native,
                Panel: panel.Panel,
                Tagged: panel.Tagged,
                Still: panel.Still,
                SafeBox: panel.SafeBox,
                ...exports,
              },
        store: store._$clientStore!,
        ref: store._$ref,
      } as never)
    ).successor;
  };
  const successor = await install(source, RELEASE, 0);
  const unexpected = (): never => {
    throw new Error("unexpected host port use");
  };
  const ports = {
    // A server function's stub: no case calls one.
    bindServerOperation: () => unexpected,
    bindManagedRouterAction: unexpected,
    bindNativeRouterQuery: unexpected,
  } as never;
  defineInterpretedSlots(successor, store, ports);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = solidWeb.render(
    () => (store._$ref("app/main.tsx#App" as never) as (props: object) => unknown)({}) as never,
    host,
  );
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  flush();
  const page = store._$clientStore!.observation;
  return { host, page, panel, install, store, ports };
}

describe("adopted library instance frames", () => {
  it("take the adopting use when its attempt commits, keep the running use when it reverts, and move at once outside an attempt", () => {
    const page = createPageObservation({ tracking: true });
    cleanups.push(() => page.dispose());
    let open: ObservationAttempt | undefined;
    const tracker = createObservationTracker({
      page,
      source: PROVISIONAL_OBSERVATION_SOURCE,
      sites: {} as never,
      web: { getOwner: () => null, onCleanup: () => undefined },
      attempt: () => open,
    });
    cleanups.push(() => tracker.dispose());
    const frame = (use: string, outer: ObservationFrame | null = null): ObservationFrame => ({
      kind: "use",
      use: { row: use, modulePath: "m" } as never,
      instance: null,
      outer,
      tracker,
    });
    const first = frame("first");
    const parent = frame("parent");
    const facts = () => [(first.use as unknown as { row: string }).row, first.outer];

    // `adoption`: the use the open attempt adopted it under, which a preview hold reads.
    const adopted = () =>
      (tracker.adoption(first)?.use as unknown as { row: string } | undefined)?.row;
    expect(adopted()).toBeUndefined();
    open = {} as ObservationAttempt;
    tracker.adopt(first, frame("reverted", parent));
    expect(facts()).toEqual(["first", null]);
    expect(adopted()).toBe("reverted");
    tracker.reverted(open);
    expect(facts()).toEqual(["first", null]);
    expect(adopted()).toBeUndefined();

    open = {} as ObservationAttempt;
    tracker.adopt(first, frame("next", parent));
    expect(facts()).toEqual(["first", null]);
    expect(adopted()).toBe("next");
    tracker.commit(open);
    expect(facts()).toEqual(["next", parent]);
    expect(adopted()).toBeUndefined();

    open = undefined;
    tracker.adopt(first, { kind: "unlocated", use: null, instance: null, outer: null, tracker });
    expect([first.kind, first.use, first.outer]).toEqual(["unlocated", null, null]);
  });

  it("say whether the open attempt's target record has a frame's row, which a preview hold reads", () => {
    const page = createPageObservation({ tracking: true });
    cleanups.push(() => page.dispose());
    let open: ObservationAttempt | undefined;
    const tracker = createObservationTracker({
      page,
      source: PROVISIONAL_OBSERVATION_SOURCE,
      sites: {} as never,
      web: { getOwner: () => null, onCleanup: () => undefined },
      attempt: () => open,
    });
    cleanups.push(() => tracker.dispose());
    const frame = (use: string): ObservationFrame => ({
      kind: "use",
      use: { row: use, modulePath: "m" } as never,
      instance: null,
      outer: null,
      tracker,
    });
    const saved = frame("saved");
    const written = frame("written");
    const facts = () => [tracker.targets(saved), tracker.targets(written)];
    // No attempt open, then one at the running revision: nothing to compare.
    expect(facts()).toEqual([undefined, undefined]);
    open = {} as ObservationAttempt;
    tracker.begin(open, undefined);
    expect(facts()).toEqual([undefined, undefined]);
    tracker.reverted(open);
    // A target that has the written row and gives the saved row's site another element.
    open = {} as ObservationAttempt;
    tracker.begin(open, {
      current: (path: string, row: unknown) =>
        path === "m" && row === "written" ? row : undefined,
      row: () => undefined,
      importOf: () => undefined,
    } as never);
    expect(facts()).toEqual([false, true]);
    expect(
      tracker.targets({ kind: "unlocated", use: null, instance: null, outer: null, tracker }),
    ).toBeUndefined();
    tracker.reverted(open);
    open = undefined;
    expect(facts()).toEqual([undefined, undefined]);
  });

  it("render, for sitesOf, for the use an open attempt adopted them under", () => {
    const page = createPageObservation({ tracking: true });
    cleanups.push(() => page.dispose());
    let open: ObservationAttempt | undefined;
    const owner = {};
    const tracker = createObservationTracker({
      page,
      source: PROVISIONAL_OBSERVATION_SOURCE,
      sites: { current: (_path: string, row: unknown) => row } as never,
      web: { getOwner: () => owner, onCleanup: () => undefined },
      attempt: () => open,
    });
    cleanups.push(() => tracker.dispose());
    const frame = (ref: string, outer: ObservationFrame | null = null): ObservationFrame => ({
      kind: "use",
      use: { row: { ref }, modulePath: "m" } as never,
      instance: null,
      outer,
      tracker,
    });
    // A saved `<Card>` use (s3) whose library instance renders one root.
    const saved = frame("saved-card-s3", frame("saved-main"));
    const root = document.createElement("div");
    tracker.packageNode(root, owner, saved);
    expect(page.sitesOf(root)).toEqual(["saved-card-s3", "saved-main"]);
    // A preview's re-run adopts the instance under the candidate's `<Card>` use (s2); a preview
    // never commits, so the frame keeps the saved use while the candidate's ids are compared.
    open = {} as ObservationAttempt;
    tracker.adopt(saved, frame("candidate-card-s2", frame("candidate-main")));
    expect(page.sitesOf(root)).toEqual(["candidate-card-s2", "candidate-main"]);
    tracker.reverted(open);
    open = undefined;
    expect(page.sitesOf(root)).toEqual(["saved-card-s3", "saved-main"]);
  });
});

describe("a displaced attempt's records", () => {
  const PROVISIONAL = { kind: "unavailable", reason: "provisional" };
  /** A tracker over a bare page under one owner, with its open attempt set by the test. */
  function tracked() {
    const page = createPageObservation({ tracking: true });
    cleanups.push(() => page.dispose());
    const state: { open: ObservationAttempt | undefined } = { open: undefined };
    const ended: (() => void)[] = [];
    let owner = {};
    const tracker = createObservationTracker({
      page,
      source: PROVISIONAL_OBSERVATION_SOURCE,
      sites: {} as never,
      web: { getOwner: () => owner, onCleanup: (cleanup) => void ended.push(cleanup) },
      attempt: () => state.open,
    });
    cleanups.push(() => tracker.dispose());
    /** One element rendered now under an owner of its own; `end` disposes that owner. */
    const rendered = () => {
      const node = document.createElement("i");
      owner = {};
      tracker.element(node, null);
      const cleanup = ended.pop()!;
      return { node, end: cleanup };
    };
    return { page, tracker, state, rendered };
  }

  it("settle with the attempt that takes its re-runs: its re-run continues the instance, and output still there stops being pending", () => {
    const { page, tracker, state, rendered } = tracked();
    // A child instance rendered by the running record.
    const saved = {};
    const instance = tracker.instance(saved, "m#Row", undefined, undefined).instance;
    // The first attempt re-runs its parent: the child continues in a new record. Displaced, its
    // run goes without a re-run of the running record. A run the attempt did not re-run rendered
    // an element meanwhile.
    const one = (state.open = {} as ObservationAttempt);
    tracker.gone(saved);
    const first = {};
    expect(tracker.instance(first, "m#Row", saved, undefined).instance).toBe(instance);
    const own = rendered();
    const kept = rendered();
    expect(page.resolve(kept.node)).toEqual(PROVISIONAL);
    tracker.gone(first);
    own.end();
    // The second attempt takes the re-runs: its child continues the same instance, and so does
    // the running record's once that attempt reverts.
    const two = (state.open = {} as ObservationAttempt);
    tracker.carry(one, two);
    const second = {};
    expect(tracker.instance(second, "m#Row", saved, undefined).instance).toBe(instance);
    tracker.gone(second);
    expect(tracker.instance({}, "m#Row", saved, undefined).instance).toBe(instance);
    expect(page.resolve(kept.node)).toEqual(PROVISIONAL);
    tracker.reverted(two);
    state.open = undefined;
    expect(tracker.instance({}, "m#Row", saved, undefined).instance).toBe(instance);
    // The element outlived both attempts: it settled with the second.
    expect(page.resolve(kept.node)).not.toEqual(PROVISIONAL);
    expect(page.resolve(own.node)).toEqual({ kind: "unavailable", reason: "unregistered-node" });
  });

  it("are gone when the displaced attempt reverts on its own and nothing continued them", () => {
    const { tracker, state } = tracked();
    const saved = {};
    const instance = tracker.instance(saved, "m#Row", undefined, undefined).instance;
    const one = (state.open = {} as ObservationAttempt);
    tracker.gone(saved);
    tracker.reverted(one);
    state.open = undefined;
    expect(tracker.instance({}, "m#Row", saved, undefined).instance).not.toBe(instance);
  });
});

describe("interpreted observation with package output", () => {
  it("resolves package output to its use, keeps passed children's rows and reports portal roots", async () => {
    const mountTemplate = backend.template('<span class="mount"></span>');
    const stamped: unknown[] = [];
    const Mount = (props: Record<string, unknown>) => {
      stamped.push(props["__karstProgramSite"]);
      return mountTemplate();
    };
    const installed = await installApplication(APPLICATION, Mount);
    const { host, panel } = installed;
    const page = installed.page!;
    const app = exact(page.resolve(host.querySelector("main")!));
    expect(app.occurrence.basis).toEqual({ kind: "project", ...RELEASE });
    expect(page.bases()).toEqual([{ kind: "project", ...RELEASE }]);

    // Package output (template clones, nested nodes, `Dynamic`) resolves to its authored use.
    const [p1, p2] = [...host.querySelectorAll("section.panel")].map((section) =>
      exact(page.resolve(section)),
    );
    expect(p1!.occurrence.kind).toBe("component-use");
    expect(containerName(p1!.occurrence)).toBe("App");
    expect(siteOf(p1!.occurrence)).not.toBe(siteOf(p2!.occurrence));
    expect(p1!.instance).toBe(app.instance);
    expect(page.resolve(host.querySelector("section.panel h4")!)).toEqual(p1);
    expect(page.resolve(host.querySelector("section.panel em")!)).toEqual(p1);
    // A `Dynamic` element that is its use's whole output (no template ancestor) resolves to the use.
    const mark = exact(page.resolve(host.querySelector("mark")!));
    expect(mark.occurrence.kind).toBe("component-use");
    expect(containerName(mark.occurrence)).toBe("App");
    expect(siteOf(mark.occurrence)).not.toBe(siteOf(p1!.occurrence));
    // `dynamic(source, { static: true })` keeps Solid's static semantics under observation.
    const still = exact(page.resolve(host.querySelector(".still")!));
    expect(host.querySelector(".still")!.tagName).toBe("KBD");
    expect(siteOf(still.occurrence)).not.toBe(siteOf(mark.occurrence));
    panel.stillControls.setStillTag("var");
    flush();
    expect(host.querySelector(".still")!.tagName).toBe("KBD");
    // Deferred package output: a `Show` branch and `For` rows render later under the same use.
    panel.panelControls.P2!.setOpen(true);
    panel.panelControls.P1!.setRows(["x", "y"]);
    flush();
    expect(page.resolve(host.querySelector(".deferred")!)).toEqual(p2);
    expect([...host.querySelectorAll("li.row")].map((li) => page.resolve(li))).toEqual([p1, p1]);

    // A passed child keeps its own row; the package use extends its path.
    const passed = exact(page.resolve(host.querySelector("#passed")!));
    expect(passed.occurrence.kind).toBe("intrinsic");
    expect(containerName(passed.occurrence)).toBe("App");
    expect(passed.instance).toBe(app.instance);
    expect(passed.uses.links).toEqual([p1!.occurrence]);

    // Fragment children: each its own occurrence in the `Label` instance, placed by its use.
    const [label, bang] = [...host.querySelectorAll(".label")].map((node) =>
      exact(page.resolve(node)),
    );
    expect(containerName(label!.occurrence)).toBe("Label");
    expect(siteOf(label!.occurrence)).not.toBe(siteOf(bang!.occurrence));
    expect(label!.instance).toBe(bang!.instance);
    expect(label!.uses.links.map(containerName)).toEqual(["App"]);

    // Portal content lives outside the app root; the portal use reports it as its root.
    const portaled = document.body.querySelector(":scope > div.portal")!;
    expect(host.contains(portaled)).toBe(false);
    const content = exact(page.resolve(portaled));
    expect(content.uses.links).toHaveLength(1);
    expect(page.matches(content.uses.links[0]!)).toEqual([
      { instance: app.instance, roots: [portaled] },
    ]);
    // The use roots of a package use: its template root.
    expect(page.matches(p1!.occurrence)).toEqual([
      { instance: app.instance, roots: [host.querySelector("section.panel")] },
    ]);
    // Heads for labels: a package use names its import, a project use its declaration.
    expect(page.head(p1!.occurrence)).toEqual({
      kind: "package",
      name: "Panel",
      members: [],
      specifier: "@acme/ui",
    });
    expect(page.head(content.uses.links[0]!)).toEqual({
      kind: "package",
      name: "Portal",
      members: [],
      specifier: "@solidjs/web",
    });
    expect(
      describePageLinksV1(page, label!).map((link) => [link.role, link.head, link.owner]),
    ).toEqual([
      ["element", { kind: "intrinsic", tag: "span" }, { kind: "project" }],
      [
        "use",
        {
          kind: "component",
          name: "Label",
          members: [],
          definition: { scope: "module", modulePath: "app/main.tsx", localName: "Label" },
        },
        { kind: "project" },
      ],
    ]);
    expect(
      page.head({
        ...p1!.occurrence,
        basis: {
          kind: "project",
          versionId: `b3:${"7".repeat(32)}`,
          clientImageId: RELEASE.clientImageId,
        },
      }),
    ).toBeUndefined();

    // The mount stamp and the observed `<Program>` use name one authored site.
    const mounted = exact(page.resolve(host.querySelector("span.mount")!));
    expect(stamped).toHaveLength(1);
    expect(authoredSiteRefKey(mounted.occurrence.site)).toBe(
      authoredSiteRefKey(stamped[0] as never),
    );
    expect(page.instances().map((row) => row.component.declaration.localName)).toEqual([
      "App",
      "Label",
    ]);
  });

  it("tells a subscriber each removed row of package-wrapped project components once, by its use and instance", async () => {
    const source = `import { createSignal, For } from "solid-js";
import { Panel } from "@acme/ui";
import { Program } from "karst/programs";
function Cell(props: { text: string }) {
  return <span class="cell"><i>{props.text}</i></span>;
}
export default function App() {
  const [rows, setRows] = createSignal(["a", "b", "c"]);
  return <main>
    <For each={rows()}>{(row) => <Panel title={row}><Cell text={row} /></Panel>}</For>
    <button id="replace" onClick={() => setRows(["d"])}>next</button>
    <Program name="unused" />
  </main>;
}
`;
    const { host, page } = await installApplication(source, () =>
      backend.template("<span></span>")(),
    );
    const events: ObservationEventV1[][] = [];
    page!.subscribe((batch) => {
      events.push([...batch]);
    });
    const app = exact(page!.resolve(host.querySelector("main")!));
    const panel = exact(page!.resolve(host.querySelector("section.panel")!));
    const cells = [...host.querySelectorAll("span.cell")].map((node) => exact(page!.resolve(node)));
    for (const cell of cells) expect(cell.uses.links).toContainEqual(panel.occurrence);
    // Each row's package output registers several nodes against the one Panel use row.
    expect(
      [...host.querySelectorAll("section.panel, section.panel h4, section.panel em")].map((node) =>
        page!.resolve(node),
      ),
    ).toEqual(Array(9).fill(panel));

    (host.querySelector("#replace") as HTMLElement).click();
    flush();
    const batch = await settle(events);
    const added = exact(page!.resolve(host.querySelector("span.cell")!));
    // Removed Cell instances: dispose events, none of their own registrations. The Panel use's
    // many removed and added nodes: one registration in App's instance. The new Cell: a mount.
    expect(batch).toEqual([
      { kind: "registration", instance: app.instance, occurrence: panel.occurrence },
      { kind: "mount", instance: added.instance },
      ...cells.map((cell) => ({ kind: "dispose", instance: cell.instance })),
    ]);
  });

  it("renders package output with Solid's own Dynamic and records nothing with tracking off", async () => {
    const Mount = () => backend.template('<span class="mount"></span>')();
    const { host, page, panel } = await installApplication(APPLICATION, Mount, false);
    expect(page).toBeUndefined();
    const em = host.querySelector("section.panel em")!;
    expect(em.textContent).toBe("dyn");
    expect(host.querySelector("mark")!.textContent).toBe("t");
    expect(host.querySelector(".still")!.tagName).toBe("KBD");
    panel.stillControls.setStillTag("var");
    flush();
    expect(host.querySelector(".still")!.tagName).toBe("KBD");
    // The document's page (another store's, tracking) holds no record of this output.
    const documentPage = documentPageObservation(true);
    for (const node of [
      em,
      host.querySelector("mark")!,
      host.querySelector(".still")!,
      host.querySelector("main")!,
    ]) {
      expect(documentPage.resolve(node)).toEqual({
        kind: "unavailable",
        reason: "unregistered-node",
      });
    }
  });

  it("moves the project basis with an in-place release update: pending output is provisional, a revert keeps the old release", async () => {
    const Mount = () => backend.template('<span class="mount"></span>')();
    const installed = await installApplication(APPLICATION, Mount);
    const { host, install } = installed;
    const page = installed.page!;
    // A client edit outside the carrier module keeps `versionId`; the client image names the successor.
    const V2 = Object.freeze({
      versionId: VERSION,
      clientImageId: `b3:${"e".repeat(32)}` as const,
    });
    const v1 = exact(page.resolve(host.querySelector("#passed")!));
    const next = APPLICATION.replace("<main>", `<main title="v2">`);

    const aborted = (await install(next, V2, 1)).graph();
    aborted.apply();
    flush();
    expect(host.querySelector("main")!.title).toBe("v2");
    expect(page.resolve(host.querySelector("main")!)).toEqual({
      kind: "unavailable",
      reason: "provisional",
    });
    expect(page.bases()).toEqual([{ kind: "project", ...RELEASE }]);
    aborted.abort();
    flush();
    expect(host.querySelector("main")!.title).toBe("");
    expect(exact(page.resolve(host.querySelector("main")!)).occurrence.basis).toEqual({
      kind: "project",
      ...RELEASE,
    });
    expect(page.resolve(host.querySelector("#passed")!)).toEqual(v1);

    const committed = (await install(next, V2, 2)).graph();
    committed.apply();
    committed.commit();
    flush();
    expect(host.querySelector("main")!.title).toBe("v2");
    expect(page.bases()).toEqual([{ kind: "project", ...V2 }]);
    for (const node of [
      host.querySelector("main")!,
      host.querySelector("#passed")!,
      host.querySelector("section.panel")!,
    ]) {
      expect(exact(page.resolve(node)).occurrence.basis).toEqual({ kind: "project", ...V2 });
    }
  });

  it("moves the project basis to a committed release that names the running record", async () => {
    const Mount = () => backend.template('<span class="mount"></span>')();
    const installed = await installApplication(APPLICATION, Mount);
    const { host, store } = installed;
    const page = installed.page!;
    // An ESM edit beside an unchanged record: the record keeps running under a new client image.
    const V2 = Object.freeze({
      versionId: VERSION,
      clientImageId: `b3:${"e".repeat(32)}` as const,
    });
    const rendered = host.querySelector("#passed")!;
    adoptInterpretedReleaseV1(store._$clientStore!, V2);
    expect(page.bases()).toEqual([{ kind: "project", ...V2 }]);
    expect(host.querySelector("#passed")).toBe(rendered);
    expect(exact(page.resolve(rendered)).occurrence.basis).toEqual({ kind: "project", ...V2 });
  });

  it("names each element's successor site after an edit of a server function body moved its declaration's later sites", async () => {
    const SERVED = `import { createSignal, Show } from "solid-js";
import { create } from "karst/db";
import { Panel } from "@acme/ui";
export default function App() {
  const [more, setMore] = createSignal(false);
  return (
    <main>
      <h1 id="title">Todos</h1>
      <Panel title="Add" run={(title: string) => (async (title: string) => {
  "use server";
  await create({ collection: "todo", data: { title } as never });
})(title)}><b id="add">Add</b></Panel>
      <p id="desc">Keep track</p>
      <Label text="list" />
      <button id="more" onClick={() => setMore(!more())}>more</button>
      <Show when={more()}><i id="later">later</i></Show>
    </main>
  );
}
function Label(props: { text: string }) {
  return <em id="label">{props.text}</em>;
}
`;
    const installed = await installApplication(SERVED, () => null);
    const { host, install } = installed;
    const page = installed.page!;
    const V2 = Object.freeze({
      versionId: VERSION,
      clientImageId: `b3:${"e".repeat(32)}` as const,
    });
    const ids = ["#title", "#add", "#desc", "#label"];
    const read = () => ids.map((id) => exact(page.resolve(host.querySelector(id)!)));
    const before = read();
    // `#later` renders once now and again only after the update, from the running record.
    click(host, "more");
    const later = exact(page.resolve(host.querySelector("#later")!));
    click(host, "more");
    expect(host.querySelector("#later")).toBeNull();
    // A statement added to the server function: the client NF is unchanged, so the successor unit
    // keeps the running module root, and every later site of `App` moves one id on.
    const edited = SERVED.replace(
      "  await create({ collection",
      "  const trimmed = title.trim();\n  await create({ collection",
    ).replace("data: { title }", "data: { title: trimmed }");
    // As the patch loader lands a successor: each slot builds its body and stubs, then the graph moves.
    const next = await install(edited, V2, 1);
    for (const registration of next.slots.values()) registration.register(installed.ports);
    const committed = next.graph();
    committed.apply();
    committed.commit();
    flush();

    for (const element of host.querySelectorAll("*"))
      expect(page.resolve(element).kind, element.outerHTML).toBe("exact");
    const after = read();
    const moved = (id: string): string => `s${Number(id.slice(1)) + 1}`;
    expect(after.map((row) => row.occurrence.basis)).toEqual(
      ids.map(() => ({ kind: "project", ...V2 })),
    );
    // `#title` comes before the server function, `#add` and `#desc` after it; `#label` is
    // `Label`'s, whose use in `App` comes after it.
    expect(after.map((row) => row.occurrence.site)).toEqual([
      before[0]!.occurrence.site,
      { ...before[1]!.occurrence.site, siteId: moved(before[1]!.occurrence.site.siteId) },
      { ...before[2]!.occurrence.site, siteId: moved(before[2]!.occurrence.site.siteId) },
      before[3]!.occurrence.site,
    ]);
    expect(after[3]!.uses.links.map((link) => link.site)).toEqual(
      before[3]!.uses.links.map((link) => ({ ...link.site, siteId: moved(link.site.siteId) })),
    );
    expect(page.matches(after[2]!.occurrence).map((match) => match.roots)).toEqual([
      [host.querySelector("#desc")],
    ]);
    // The successor names those sites for those elements.
    expect(page.head(after[2]!.occurrence)).toEqual({ kind: "intrinsic", tag: "p" });
    // The preview indicator reads the same sites.
    expect(page.sitesOf(host.querySelector("#desc")!)).toEqual([after[2]!.occurrence.site]);
    expect(page.sitesOf(host.querySelector("#label")!)).toEqual([
      after[3]!.occurrence.site,
      ...after[3]!.uses.links.map((link) => link.site),
    ]);
    // An element the retained instance renders after the update resolves at its successor site.
    click(host, "more");
    const shown = exact(page.resolve(host.querySelector("#later")!));
    expect(shown.occurrence).toEqual({
      ...later.occurrence,
      basis: { kind: "project", ...V2 },
      site: { ...later.occurrence.site, siteId: moved(later.occurrence.site.siteId) },
    });
  });
});

// ── Send-time page capture ───────────────────────────────────────────────────

describe("errors the page's error boundaries caught", () => {
  const CAUGHT = `import { Errored } from "solid-js";
import { failing, stuck, SafeBox } from "@acme/ui";
function Broken() {
  if (failing()) throw new Error("The board data is missing");
  return <p>Board</p>;
}
function Lonely() {
  if (failing()) throw new Error("Contained by Karst");
  return <p>Lonely</p>;
}
function explode(): string {
  if (failing()) throw new Error("A read inside the boundary failed");
  return "Read";
}
function Cell() {
  return <b>{failing() ? explodeCell() : "Cell"}</b>;
}
function boom(message: string): string {
  throw new Error(message);
}
function Pair() {
  return (
    <Errored fallback={<p role="alert">The pair failed.</p>}>
      <b>{failing() ? boom("The first half failed") : "First"}</b>
      <b>{stuck() ? boom("The second half failed") : "Second"}</b>
    </Errored>
  );
}
function Boxed() {
  if (failing()) throw new Error("The boxed part failed");
  return <i>Boxed</i>;
}
function explodeCell(): string {
  throw new Error("A cell value is missing");
}
export function App() {
  return (
    <main>
      <h1>Title</h1>
      <Errored fallback={<p role="alert">The board could not be loaded.</p>}><Broken /></Errored>
      <Errored fallback={<p role="alert">The read failed.</p>}><span>{explode()}</span></Errored>
      <Errored fallback={<p role="alert">The cell failed.</p>}><Cell /></Errored>
      <SafeBox><Boxed /></SafeBox>
      <Pair />
      <Lonely />
    </main>
  );
}
`;

  it("lists each error an app boundary shows its fallback for, by the component that threw and the one whose boundary caught it, until the content renders", async () => {
    const [failing, setFailing] = solid.createSignal(true);
    const Mount = () => null;
    const [stuck] = solid.createSignal(true);
    const { host, page } = await installApplication(CAUGHT, Mount, true, { failing, stuck });
    const root = document.createElement("main");
    root.setAttribute("data-project-application", "");
    document.body.prepend(root);
    root.append(host);
    expect(host.textContent).toContain("The board could not be loaded.");
    expect(host.textContent).toContain("The read failed.");
    const named = new Map(
      page!.instances().map((row) => [row.instance, row.component.declaration.localName]),
    );
    const rows = page!
      .caught()
      .map((row) => ({
        component: named.get(row.instance),
        boundary: named.get(row.boundary),
        message: row.message,
      }))
      .sort((a, b) => a.message.localeCompare(b.message));
    // Lonely's error, which no authored boundary encloses, is Karst's component fault: not listed.
    // A package component's boundary is listed under the app component that rendered it.
    expect(host.textContent).toContain("Box failed");
    expect(rows).toEqual([
      { component: "Cell", boundary: "App", message: "A cell value is missing" },
      { component: "App", boundary: "App", message: "A read inside the boundary failed" },
      { component: "Broken", boundary: "App", message: "The board data is missing" },
      { component: "Boxed", boundary: "App", message: "The boxed part failed" },
      { component: "Pair", boundary: "Pair", message: "The first half failed" },
      { component: "Pair", boundary: "Pair", message: "The second half failed" },
    ]);
    // The capture carries them as the components' declaration containers.
    const capture = () =>
      decodePageContextV1(
        JSON.parse(
          JSON.stringify(
            capturePageContextV1({ observation: page!, root, selections: [], automatic: true })
              .snapshot,
          ),
        ),
      );
    const snapshot = capture();
    const declared = (index: number) => {
      const container = snapshot.containers[index]!;
      return container.kind === "declaration" ? container.declaration.localName : undefined;
    };
    expect(
      snapshot.caught
        .map((row) => [declared(row.component), declared(row.boundary), row.message])
        .sort((a, b) => String(a[2]).localeCompare(String(b[2]))),
    ).toEqual([
      ["Cell", "App", "A cell value is missing"],
      ["App", "App", "A read inside the boundary failed"],
      ["Broken", "App", "The board data is missing"],
      ["Boxed", "App", "The boxed part failed"],
      ["Pair", "Pair", "The first half failed"],
      ["Pair", "Pair", "The second half failed"],
    ]);
    // Two boundaries show their content again and are no longer listed, and Pair's lists only the
    // half that still throws. Broken's body is untracked,
    // as every Solid component body is: its boundary keeps its fallback, and its error stays.
    setFailing(false);
    flush();
    expect(host.textContent).toContain("Read");
    expect(host.textContent).toContain("Cell");
    expect(host.textContent).toContain("The board could not be loaded.");
    const still = ["The board data is missing", "The boxed part failed", "The second half failed"];
    expect(
      page!
        .caught()
        .map((row) => row.message)
        .sort(),
    ).toEqual(still);
    expect(
      capture()
        .caught.map((row) => row.message)
        .sort(),
    ).toEqual(still);
    root.remove();
  });

  it("names a failed managed read by its cause, and by the read's fixed text when it names none", async () => {
    const failed = (
      causeMessage?: string,
      system?: { readonly causeQuery?: string; readonly causeCode?: string },
    ) => {
      const failure = producerFault({
        phase: "adapter",
        generation: 1,
        causeCode: system?.causeCode ?? "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        ...(causeMessage === undefined ? {} : { causeMessage }),
        ...(system === undefined
          ? {}
          : {
              causeFault: "system" as const,
              ...(system.causeQuery === undefined ? {} : { causeQuery: system.causeQuery }),
            }),
      });
      markManagedQueryFailure(failure);
      return failure;
    };
    const cause = 'query "stats": the server function this query calls failed, not this component';
    const fail = (thrown: unknown) => () => {
      throw thrown;
    };
    const READS = `import { Errored } from "solid-js";
import { named, wrapped, bare, long, held, lost, store } from "@acme/ui";
function Named() { return <b>{named()}</b>; }
function Wrapped() { return <b>{wrapped()}</b>; }
function Bare() { return <b>{bare()}</b>; }
function Long() { return <b>{long()}</b>; }
function Held() { return <b>{held()}</b>; }
function Lost() { return <b>{lost()}</b>; }
function Store() { return <b>{store()}</b>; }
export function App() {
  return (
    <main>
      <Errored fallback={<p>one</p>}><Named /></Errored>
      <Errored fallback={<p>two</p>}><Wrapped /></Errored>
      <Errored fallback={<p>three</p>}><Bare /></Errored>
      <Errored fallback={<p>four</p>}><Long /></Errored>
      <Errored fallback={<p>five</p>}><Held /></Errored>
      <Errored fallback={<p>six</p>}><Lost /></Errored>
      <Errored fallback={<p>seven</p>}><Store /></Errored>
    </main>
  );
}
`;
    const { host, page } = await installApplication(READS, () => null, true, {
      // A server code fault is the app's own server code: listed by the query that called it.
      named: fail(failed(cause, { causeQuery: "stats" })),
      // Solid's wrapper of a failed computation's read holds the failure as its own `cause`.
      wrapped: fail(Object.assign(new Error("wrapper text"), { cause: failed(`${cause}!`) })),
      bare: fail(failed()),
      long: fail(failed("m".repeat(300))),
      // Karst's own delivery state, as a page that has not installed the served release reads it:
      // no component code threw it, so it is not listed.
      held: fail(
        failed("server operations are closed: the page has not installed the served release", {
          causeCode: "KST_IMAGE_TRANSITION_PENDING",
        }),
      ),
      // An unreachable server is published as its own system fault for the reading component
      // (`managedReadSystemFault`): not listed again.
      lost: fail(failed("no answer", { causeCode: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN" })),
      // Any other system cause is published nowhere else: listed, so the fallback has its cause.
      store: fail(failed("the durable store is unavailable", {})),
    });
    const root = document.createElement("main");
    root.setAttribute("data-project-application", "");
    document.body.prepend(root);
    root.append(host);
    expect(host.textContent).toBe("onetwothreefourfivesixseven");
    expect(
      page!
        .caught()
        .map((row) => row.message)
        .sort(),
    ).toEqual([
      "authoritative query producer invariant",
      "m".repeat(240),
      cause,
      `${cause}!`,
      "the durable store is unavailable",
    ]);
    root.remove();
  });
});

describe("Send-time page capture", () => {
  const TOOL = "export function Main() { return <main><p>Tool text</p></main>; }\n";

  /**
   * The application install inside a project mount, beside a Helm shell holding a program tool and a
   * few elements no renderer registered: form fields, editable and hidden content, compiled text.
   */
  async function capturedPage() {
    const Mount = () => backend.template('<span class="mount"></span>')();
    const installed = await installApplication(APPLICATION, Mount);
    const page = installed.page!;
    const root = document.createElement("main");
    root.setAttribute("data-project-application", "");
    document.body.prepend(root);
    root.append(installed.host);
    const raw = document.createElement("div");
    raw.innerHTML =
      '<p id="compiled">Compiled text</p><input id="field" value="secret-attribute"><textarea>secret-area</textarea>' +
      '<select><option>secret-option</option></select><div contenteditable="true">secret-editable</div><p hidden>secret-hidden</p>';
    root.append(raw);
    raw.querySelector<HTMLInputElement>("#field")!.value = "secret-typed";
    const shell = document.createElement("aside");
    shell.setAttribute("data-helm-shell", "");
    document.body.prepend(shell);
    const tool = await mount(imagePort(installStore(), page), await envelope(TOOL, R));
    shell.append(tool.host);
    return { ...installed, page, root };
  }

  const texts = (snapshot: PageContextSnapshotV1) => snapshot.elements.map((row) => row.text);

  it("captures the project mount and its portals with sources and visible text, never Helm or field values", async () => {
    const { host, page, root } = await capturedPage();
    expect(page.bases()).toHaveLength(2);
    const passed = host.querySelector("#passed")!;
    vi.spyOn(passed, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 100,
      bottom: 20,
      width: 100,
      height: 20,
      toJSON: () => ({}),
    });
    const { snapshot, bytes } = capturePageContextV1({
      observation: page,
      root,
      selections: [],
      automatic: true,
    });
    expect(decodePageContextV1(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
    expect(bytes).toBe(new TextEncoder().encode(JSON.stringify(snapshot)).length);
    expect(snapshot).toMatchObject({
      route: "/",
      tracking: true,
      bases: [{ kind: "project", ...RELEASE }],
    });
    const encoded = JSON.stringify(snapshot);
    for (const absent of ["secret", "Tool text", "<p"]) expect(encoded).not.toContain(absent);
    // The tool's program is neither a basis nor an instance; the project's instances are listed.
    expect(snapshot.instances.map((row) => snapshot.containers[row.component])).toEqual([
      {
        kind: "declaration",
        declaration: { scope: "module", modulePath: "app/main.tsx", localName: "App" },
      },
      {
        kind: "declaration",
        declaration: { scope: "module", modulePath: "app/main.tsx", localName: "Label" },
      },
    ]);
    // Package output is one row per use with its visible text; a passed child keeps its own row.
    const row = (text: string) => {
      const found = snapshot.elements.find((element) => element.text === text);
      if (found === undefined)
        throw new Error(`no row ${text}: ${JSON.stringify(texts(snapshot))}`);
      return found;
    };
    const panel = row("P1 dyn");
    expect(panel.resolution.kind).toBe("exact");
    expect(
      pageContextOccurrenceV1(snapshot, (panel.resolution as { occurrence: number }).occurrence)
        .kind,
    ).toBe("component-use");
    const child = row("Passed child");
    expect(
      pageContextOccurrenceV1(snapshot, (child.resolution as { occurrence: number }).occurrence)
        .kind,
    ).toBe("intrinsic");
    expect(snapshot.paths[(child.resolution as { path: number }).path]!.links).toEqual([
      (panel.resolution as { occurrence: number }).occurrence,
    ]);
    expect(child.inViewport).toBe(true);
    expect(panel.inViewport).toBe(false);
    expect(row("Portaled").resolution.kind).toBe("exact");
    // Output no renderer registered: kept for its text and marked incomplete.
    expect(row("Compiled text").resolution).toEqual({
      kind: "unavailable",
      reason: "unregistered-node",
    });
    // Every unobserved element counts, text-less or not: the wrapper divs, the paragraph, the four
    // fields, the option and the editable div (not the hidden paragraph, not the mount itself).
    expect(snapshot.incomplete).toEqual([{ reason: "unregistered-node", count: 8 }]);
    expect(snapshot.automatic).toBe(true);
  });

  it("adds an observation's targets, each joined to its element row's source, and none to a send's capture", async () => {
    const { host, page, root } = await capturedPage();
    // Authored output a user can act on: an authored element, and a part of a package rendering.
    const passed = host.querySelector("#passed")!;
    passed.setAttribute("role", "button");
    const part = host.querySelector("section.panel > h4")!;
    part.setAttribute("role", "tab");
    // A Helm tool's control at body level, with nothing that leads back to Helm: its instance tree
    // does not render in the mount.
    const overlay = document.createElement("div");
    const toolText = document.querySelector("[data-helm-shell] p")!;
    toolText.setAttribute("role", "button");
    overlay.append(toolText);
    document.body.append(overlay);
    cleanups.push(() => overlay.remove());
    expect(page.resolve(toolText).kind).toBe("exact");

    const observed = capturePageContextV1({
      observation: page,
      root,
      selections: [],
      automatic: true,
      targets: true,
    });
    const { snapshot } = observed;
    expect(decodePageContextV1(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
    const row = (text: string) => {
      const found = snapshot.elements.find((element) => element.text === text)!.resolution;
      if (found.kind !== "exact") throw new Error(`row ${text} is not exact`);
      return [found.occurrence, found.path];
    };
    const target = (name: string) => snapshot.targets.find((found) => found.name === name);
    expect(target("Passed child")).toEqual({
      t: expect.any(Number),
      role: "button",
      name: "Passed child",
      source: row("Passed child"),
    });
    // Package output resolves to its use, as its row does.
    expect(target("P1")).toMatchObject({ role: "tab", source: row("P1 dyn") });
    // Fields no renderer registered: targets with their values and no source.
    expect(
      snapshot.targets
        .filter((found) => found.value !== undefined)
        .map((found) => ({ ...found, t: 0 })),
    ).toEqual([
      { t: 0, role: "textbox", value: "secret-typed" },
      { t: 0, role: "textbox", value: "secret-area" },
      { t: 0, role: "combobox", value: "secret-option" },
      { t: 0, role: "textbox", value: "secret-editable" },
    ]);
    // Handles ascend in document order, and each names its element.
    expect(snapshot.targets.map((found) => found.t)).toEqual(
      snapshot.targets.map((_, at) => at + 1),
    );
    expect(observed.handles!.get(target("Passed child")!.t)).toBe(passed);
    expect(observed.handles!.get(target("P1")!.t)).toBe(part);
    expect(observed.handles!.size).toBe(snapshot.targets.length);
    // Neither Helm's tool nor its body-level control is the page's.
    expect(JSON.stringify(snapshot)).not.toContain("Tool text");
    expect([...observed.handles!.values()]).not.toContain(toolText);
    expect(snapshot.bases).toHaveLength(1);

    // At Send the same page writes no target, returns no handle map and carries no value.
    const sent = capturePageContextV1({ observation: page, root, selections: [], automatic: true });
    expect(sent.snapshot.targets).toEqual([]);
    expect(sent).not.toHaveProperty("handles");
    expect(JSON.stringify(sent.snapshot)).not.toContain("secret");
    // The rows are the same rows: targets add to a capture, they change none of it.
    expect(texts(sent.snapshot)).toEqual(texts(snapshot));
    expect(sent.snapshot.incomplete).toEqual(snapshot.incomplete);
  });

  it("reads only rendered content: closed details, SVG script and style, open shadow roots and unobserved portals", async () => {
    const { page, root } = await capturedPage();
    const extra = document.createElement("div");
    extra.innerHTML =
      "<details><summary>Shown summary</summary><p>secret-closed</p></details>" +
      "<details open><summary>Open summary</summary><p>Open body</p></details>" +
      "<svg><script>secret-svg-script</script><style>secret-svg-style</style><text>Chart label</text></svg>";
    const shadowHost = document.createElement("div");
    shadowHost.attachShadow({ mode: "open" }).innerHTML = "<p>Shadow text</p>";
    extra.append(shadowHost);
    root.append(extra);
    const toast = document.createElement("div");
    toast.textContent = "Saved toast";
    document.body.append(toast);
    cleanups.push(() => toast.remove());
    const { snapshot } = capturePageContextV1({
      observation: page,
      root,
      selections: [],
      automatic: true,
    });
    const encoded = JSON.stringify(snapshot);
    expect(encoded).not.toContain("secret");
    expect(texts(snapshot)).toEqual(
      expect.arrayContaining([
        "Shown summary",
        "Open summary",
        "Open body",
        "Chart label",
        "Shadow text",
        "Saved toast",
      ]),
    );
    expect(snapshot.elements.find((row) => row.text === "Saved toast")!.resolution).toEqual({
      kind: "unavailable",
      reason: "unregistered-node",
    });
  });

  it("does not mark a page incomplete for a text-less unregistered element outside the mount", async () => {
    const { page, root } = await capturedPage();
    const incomplete = () =>
      capturePageContextV1({ observation: page, root, selections: [], automatic: true }).snapshot
        .incomplete;
    const before = incomplete();
    expect(before).toEqual([{ reason: "unregistered-node", count: 8 }]);
    // The catalog Toaster's portal: Helm's copy keeps one empty region on the body of every author document.
    const region = document.createElement("div");
    region.setAttribute("role", "region");
    region.innerHTML = "<ol></ol>";
    document.body.append(region);
    cleanups.push(() => region.remove());
    expect(incomplete()).toEqual(before);
    // A toast's text is unobserved output: its one element counts.
    region.querySelector("ol")!.innerHTML = "<li>Saved</li>";
    expect(incomplete()).toEqual([{ reason: "unregistered-node", count: 9 }]);
  });

  it("never walks Helm's body-level overlays or toast list, and still walks an author's", async () => {
    const { page, root } = await capturedPage();
    const capture = () =>
      capturePageContextV1({ observation: page, root, selections: [], automatic: true }).snapshot;
    const before = capture();
    // What Helm's catalog copy portals: text-less wrappers around its marked surface.
    const tooltip = document.createElement("div");
    tooltip.setAttribute("data-popper-positioner", "");
    tooltip.innerHTML = '<div data-helm-overlay="" role="tooltip"><p>Providers</p></div>';
    const toasts = document.createElement("div");
    toasts.setAttribute("role", "region");
    toasts.innerHTML = '<ol data-helm-toasts=""><li>Project exported</li></ol>';
    document.body.append(tooltip, toasts);
    // The same tooltip without Helm's mark is the author's: its text and its count stay.
    const author = document.createElement("div");
    author.setAttribute("data-popper-positioner", "");
    author.innerHTML = '<div role="tooltip">Author tip</div>';
    cleanups.push(() => {
      tooltip.remove();
      toasts.remove();
      author.remove();
    });
    expect(capture()).toEqual(before);
    document.body.append(author);
    const after = capture();
    expect(texts(after)).toContain("Author tip");
    expect(after.incomplete).toEqual([{ reason: "unregistered-node", count: 9 }]);
  });

  it("never walks a chat root (`[data-chat]`) or a `karst/chat` body root: a chat is not the page it sends", async () => {
    const { page, root } = await capturedPage();
    const inside = document.createElement("section");
    inside.setAttribute("data-chat", "");
    inside.innerHTML = "<p>Chat inside</p>";
    root.append(inside);
    const portal = document.createElement("section");
    portal.setAttribute("data-chat", "");
    portal.innerHTML = "<p>Chat portal</p>";
    // The question host every opened conversation appends, empty while no question is open, and
    // the handoff ghost a chat leaves during an app change.
    const questions = document.createElement("div");
    questions.setAttribute("data-conversation-questions", "");
    const handoff = document.createElement("div");
    handoff.setAttribute("data-chat-handoff", "chat-1");
    handoff.innerHTML = "<p>Chat handoff</p>";
    document.body.append(portal, questions, handoff);
    cleanups.push(() => {
      portal.remove();
      questions.remove();
      handoff.remove();
    });
    const before = capturePageContextV1({
      observation: page,
      root,
      selections: [],
      automatic: true,
    }).snapshot;
    expect(JSON.stringify(before)).not.toContain("Chat ");
    // Nothing of it counts as unobserved content either: the capture equals one without the chats.
    inside.remove();
    portal.remove();
    questions.remove();
    handoff.remove();
    const without = capturePageContextV1({
      observation: page,
      root,
      selections: [],
      automatic: true,
    }).snapshot;
    expect(before.elements).toEqual(without.elements);
    expect(before.incomplete).toEqual(without.incomplete);
  });

  it("keeps one text-less row per source, use path and viewport state", async () => {
    const page = trackingPage();
    const ROWS = `import { For } from "solid-js";
function Row(props: { n: number }) { return <tr><td><input type="checkbox" /></td><td>Task {props.n}</td></tr>; }
export function Main() { return <table><tbody><For each={[1, 2, 3]}>{(n) => <Row n={n} />}</For></tbody></table>; }
`;
    const { host } = await mount(imagePort(installStore(), page), await envelope(ROWS, R));
    const root = document.createElement("main");
    document.body.append(root);
    root.append(host);
    const { snapshot } = capturePageContextV1({
      observation: page,
      root,
      selections: [],
      automatic: true,
    });
    // Text-less: table, tbody, and one each of the three rows' tr, checkbox cell and input (11 without
    // deduplication); every text cell stays.
    const rows = snapshot.elements.map((row) => row.text);
    expect(rows.filter((text) => text.startsWith("Task"))).toEqual(["Task 1", "Task 2", "Task 3"]);
    expect(rows.filter((text) => text === "")).toHaveLength(5);
    expect(snapshot.instances).toHaveLength(4);
  });

  it("walks through host structure (the mount element, Frames boundaries) without a row or an incomplete mark", async () => {
    const page = trackingPage();
    const { host } = await mount(imagePort(installStore(), page), await envelope(CARDS, R));
    const root = document.createElement("main");
    root.setAttribute("data-project-application", "");
    document.body.append(root);
    root.append(host);
    // The test mount's own host element is unregistered: the one marker without host structure.
    const bare = capturePageContextV1({
      observation: page,
      root,
      selections: [],
      automatic: true,
    }).snapshot;
    expect(bare.incomplete).toEqual([{ reason: "unregistered-node", count: 1 }]);
    // The SSR document's nesting: mount element, then one Frames boundary per server level.
    const appHost = document.createElement("div");
    appHost.setAttribute("data-app-host", "");
    appHost.setAttribute("data-app-mount", "");
    const outer = document.createElement("solid-frame");
    outer.setAttribute("data-fid", "trr1_outer");
    const inner = document.createElement("solid-frame");
    inner.setAttribute("data-fid", "trr1_inner");
    root.append(appHost);
    appHost.append(outer);
    outer.append(inner);
    inner.append(host);
    const wrapped = capturePageContextV1({
      observation: page,
      root,
      selections: [],
      automatic: true,
    }).snapshot;
    expect(wrapped.incomplete).toEqual(bare.incomplete);
    expect(wrapped.elements).toEqual(bare.elements);
    // Unregistered content inside a boundary still counts.
    const raw = document.createElement("p");
    raw.textContent = "Raw text";
    inner.append(raw);
    const counted = capturePageContextV1({
      observation: page,
      root,
      selections: [],
      automatic: true,
    }).snapshot;
    expect(counted.incomplete).toEqual([{ reason: "unregistered-node", count: 2 }]);
    expect(texts(counted)).toContain("Raw text");
  });

  it("captures an authored element carrying a host-structure attribute as its own row", async () => {
    const page = trackingPage();
    const { host } = await mount(
      imagePort(installStore(), page),
      await envelope(
        `export function Main() {
  return <main><p data-fid="x">Total</p><p data-app-host="">Sum</p></main>;
}
`,
        R,
      ),
    );
    const root = document.createElement("main");
    root.setAttribute("data-project-application", "");
    document.body.append(root);
    root.append(host);
    const { snapshot } = capturePageContextV1({
      observation: page,
      root,
      selections: [],
      automatic: true,
    });
    for (const text of ["Total", "Sum"]) {
      const row = snapshot.elements.find((element) => element.text === text);
      expect(row?.resolution).toMatchObject({ kind: "exact" });
    }
    // Only the test mount's own unregistered host is incomplete.
    expect(snapshot.incomplete).toEqual([{ reason: "unregistered-node", count: 1 }]);
  });

  it("counts provisional output that leaves no row as incomplete", async () => {
    const page = trackingPage();
    const { host } = await mount(
      imagePort(installStore(), page),
      await envelope(CARDS, R, { stream: { streamId: "s1", seq: 1 } }),
    );
    const root = document.createElement("main");
    document.body.append(root);
    root.append(host);
    const { snapshot } = capturePageContextV1({
      observation: page,
      root,
      selections: [],
      automatic: true,
    });
    const unresolved = snapshot.incomplete.find((marker) => marker.reason === "unresolved-node");
    expect(unresolved?.count).toBeGreaterThan(0);
    expect(
      snapshot.elements.every((row) => row.resolution.kind === "unavailable" && row.text !== ""),
    ).toBe(true);
  });

  it("carries explicit picks as resolved when picked, within the bound and with automatic context off", async () => {
    const { host, page, root } = await capturedPage();
    const pick = resolvePagePickV1(page, host.querySelectorAll("section.panel")[1]!);
    expect(pick.resolution).toMatchObject({
      kind: "exact",
      instance: null,
      occurrence: { kind: "component-use" },
    });
    expect(pick.text).toBe("P2 Other child dyn");
    // The use's rendering root is the use itself; an element inside it is a part of that
    // rendering; a passed child keeps its own occurrence and is no part.
    expect(pick.part).toBeNull();
    const heading = resolvePagePickV1(page, host.querySelectorAll("section.panel h4")[1]!);
    expect(heading.resolution).toEqual(pick.resolution);
    expect(heading).toMatchObject({ text: "P2", part: "h4" });
    expect(resolvePagePickV1(page, host.querySelector("#passed")!).part).toBeNull();
    const field = resolvePagePickV1(page, root.querySelector("textarea")!.parentElement!);
    expect(field.text).toBe("Compiled text");

    const full = capturePageContextV1({
      observation: page,
      root,
      selections: [pick],
      automatic: true,
    });
    expect(full.snapshot.selections).toEqual([
      {
        resolution: expect.objectContaining({ kind: "exact" }),
        text: "P2 Other child dyn",
        part: null,
      },
    ]);
    // Bound: the pick and the instances are kept first; element rows are cut and counted.
    const cut = capturePageContextV1({
      observation: page,
      root,
      selections: [pick],
      automatic: true,
      maxBytes: 2_000,
    });
    expect(cut.bytes).toBeLessThanOrEqual(2_000);
    expect(cut.snapshot.selections).toHaveLength(1);
    expect(cut.snapshot.instances).toHaveLength(2);
    expect(cut.snapshot.elements.length).toBeLessThan(full.snapshot.elements.length);
    expect(cut.snapshot.incomplete).toContainEqual({
      reason: "elements-bound",
      count: full.snapshot.elements.length - cut.snapshot.elements.length,
    });
    expect(decodePageContextV1(JSON.parse(JSON.stringify(cut.snapshot)))).toEqual(cut.snapshot);
    // Automatic context off: route, title and the pick, in the pick's own basis.
    const picksOnly = capturePageContextV1({
      observation: page,
      root,
      selections: [pick],
      automatic: false,
    }).snapshot;
    expect(picksOnly).toMatchObject({
      automatic: false,
      instances: [],
      elements: [],
      incomplete: [],
      bases: [{ kind: "project", ...RELEASE }],
    });
    expect(picksOnly.selections).toEqual(full.snapshot.selections);
  });

  it("captures a page-context-free snapshot with tracking off, and the off image is the document's observation", async () => {
    const off = createPageObservation({ tracking: false });
    cleanups.push(() => off.dispose());
    const root = document.createElement("main");
    root.innerHTML = "<h3>Orders</h3>";
    document.body.append(root);
    const pick = resolvePagePickV1(off, root.firstElementChild!);
    expect(pick).toEqual({
      resolution: { kind: "unavailable", reason: "tracking-off" },
      text: "Orders",
      part: null,
    });
    const { snapshot } = capturePageContextV1({
      observation: off,
      root,
      selections: [pick],
      automatic: true,
    });
    expect(snapshot).toMatchObject({
      tracking: false,
      bases: [],
      instances: [],
      elements: [],
      incomplete: [],
      selections: [{ resolution: { kind: "unavailable", reason: "tracking-off" }, text: "Orders" }],
    });
    expect(decodePageContextV1(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);

    // A store installed with tracking off records the document's choice for capture.
    const slot = globalThis as Record<symbol, unknown>;
    const key = Symbol.for("karst.runtime-observation.page");
    const tracking = slot[key];
    delete slot[key];
    try {
      installStore();
      expect(installedPageObservation()?.tracking).toBe(true);
      delete slot[key];
      stores.push(installClientExecution(undefined, undefined, false));
      expect(installedPageObservation()?.tracking).toBe(false);
    } finally {
      slot[key] = tracking;
    }
  });
});
