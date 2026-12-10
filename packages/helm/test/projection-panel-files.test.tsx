// @vitest-environment jsdom
// The Projection tab's Files wiring: the switch, the viewer's side panel and its owner, listing
// only while Files shows, a new accepted basis listing again, Pick and a graph node from Files
// (R24), Files without the projection (R25), and a Structure row's Open source (R8). The tab mounts as the shell mounts it, beside a
// registered side panel; the graph's G6 is a stand-in that records its handlers.
import type { ApplicationElementSiteV1 } from "@karst/authoring-surface/application-projection-contract";
import type { BrowserHistoryStatusV1 } from "@karst/authoring-surface/project-history-browser";
import { render } from "@solidjs/web";
import { createSignal } from "solid-js";
import { afterEach, beforeAll, expect, test, vi } from "vitest";

import { HELM_SHELL_CHANGED_EVENT, requestPageElementEdit } from "../src/panel/helm-shell";
import type { ApplicationReply } from "../src/panel/application-channel";
import type { ProjectionChannel } from "../src/panel/projection-channel";
import {
  PROJECTION_FILES_OWNER,
  PROJECTION_GRAPH_OWNER,
} from "../src/panel/projection-graph-placement";
import { mountProjectionPanel } from "../src/panel/projection-panel";
import { helmSidePanel, HelmSidePanelHost } from "../src/panel/side-panel";
import type { ApplicationProjectionGraphReplyV1 } from "../src/projection-protocol";
import { FakeSource, settle } from "./files-fixture";
import { basisOf, detailOf, graphReply, selectorOf } from "./projection-fixture";
import { declaration, el, fakePage, tag, use } from "./projection-structure-fixture";

/** While set, the file viewer throws as it renders. */
const viewer = vi.hoisted(() => ({ broken: false }));
vi.mock("../src/panel/file-viewer", async (original) => {
  const module = await original<typeof import("../src/panel/file-viewer")>();
  return {
    ...module,
    FileViewer: (props: Parameters<typeof module.FileViewer>[0]) => {
      if (viewer.broken) throw new Error("broken viewer");
      return module.FileViewer(props);
    },
  };
});

const PAGE_OBSERVATION = Symbol.for("karst.runtime-observation.page");
const slot = globalThis as Record<PropertyKey, unknown>;

/** The G6 stand-in: draws nothing and keeps each event's handler. */
class FakeGraph {
  public static last: FakeGraph | undefined;
  public readonly handlers = new Map<string, (event: unknown) => void>();
  public constructor() {
    FakeGraph.last = this;
  }
  public on(name: string, handler: (event: unknown) => void): void {
    this.handlers.set(name, handler);
  }
  public setData(): void {}
  public addEdgeData(): void {}
  public setOptions(): void {}
  public setElementState(): Promise<void> {
    return Promise.resolve();
  }
  public render(): Promise<void> {
    return Promise.resolve();
  }
  public draw(): Promise<void> {
    return Promise.resolve();
  }
  public fitView(): Promise<void> {
    return Promise.resolve();
  }
  public zoomTo(): Promise<void> {
    return Promise.resolve();
  }
  public zoomBy(): Promise<void> {
    return Promise.resolve();
  }
  public resize(): void {}
  public getZoom(): number {
    return 1;
  }
  public getCanvasCenter(): [number, number] {
    return [0, 0];
  }
  public destroy(): void {}
}

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.scrollTo = () => {};
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  window.matchMedia = (() => ({ matches: false })) as never;
  globalThis.ResizeObserver = class {
    public observe(): void {}
    public disconnect(): void {}
  } as never;
});

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  document.body.replaceChildren();
  sessionStorage.clear();
  delete slot[PAGE_OBSERVATION];
  FakeGraph.last = undefined;
});

const FILES = { "src/a.ts": "a\n", "src/b.ts": "b\n" };

/**
 * Helm's shell on the Projection tab, its side panel registered at `width`, and the tab mounted
 * over `graph` (the projection's read) and a fake source.
 */
async function mounted(
  options: {
    graph?: () => Promise<ApplicationReply<ApplicationProjectionGraphReplyV1>>;
    pick?: boolean;
    /** Each node's elements, which its Structure shows. */
    elements?: Readonly<Record<string, readonly ApplicationElementSiteV1[]>>;
    files?: Record<string, string>;
  } = {},
) {
  // A page that tracks, so Pick is offered; it reports no batches.
  if (options.pick === true) slot[PAGE_OBSERVATION] = { ...fakePage(), subscribe: () => () => {} };
  const shell = document.body.appendChild(document.createElement("div"));
  shell.setAttribute("data-helm-shell", "");
  shell.dataset.state = "open";
  shell.dataset.tab = "projection";
  const showShell = (shown: boolean): void => {
    shell.dataset.state = shown ? "open" : "closed";
    document.dispatchEvent(new CustomEvent(HELM_SHELL_CHANGED_EVENT));
  };
  const [viewport, setViewport] = createSignal(1600);
  const sideHost = shell.appendChild(document.createElement("div"));
  cleanup.push(
    render(
      () => (
        <HelmSidePanelHost
          host={sideHost}
          closeHelm={() => undefined}
          helmOpen={() => true}
          helmShown={() => true}
          helmWidth={() => 520}
          viewport={viewport}
        />
      ),
      sideHost,
    ),
  );
  let seq = 1;
  const channel: ProjectionChannel = {
    graph: options.graph ?? (async () => ({ kind: "served", value: graphReply(seq) })),
    read: async (request) => ({
      kind: "served",
      value: {
        revision: 1,
        outcome: "read",
        basis: basisOf(seq),
        result: {
          ...detailOf(request.node as never, []),
          elements: options.elements?.[request.node as string] ?? [],
        },
      },
    }),
    element: async () => ({ kind: "unavailable" }),
    catalog: async () => ({ kind: "unavailable" }),
    write: async () => ({ kind: "unavailable" }),
    rebase: async () => ({ kind: "unavailable" }),
    check: async () => ({ kind: "unavailable" }),
  };
  // The store and the tab each subscribe.
  const listeners = new Set<(status: BrowserHistoryStatusV1) => void>();
  const status = (at: number) =>
    ({
      latest: selectorOf(at),
      served: null,
      agentEditing: false,
    }) as unknown as BrowserHistoryStatusV1;
  const source = new FakeSource(options.files ?? FILES);
  const element = Object.assign(shell.appendChild(document.createElement("div")), {
    karstLoadProjectionGraph: () => Promise.resolve({ Graph: FakeGraph }),
  });
  const mount = mountProjectionPanel(element, {
    channel,
    files: source,
    history: {
      subscribe: (next) => {
        listeners.add(next);
        next(status(seq));
        return () => listeners.delete(next);
      },
    },
  });
  cleanup.push(() => mount.dispose());
  await settle();
  const side = helmSidePanel(document)!;
  const button = (text: string): HTMLButtonElement =>
    [...element.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.trim() === text,
    )!;
  const press = async (text: string): Promise<void> => {
    button(text).click();
    await settle();
  };
  return {
    element,
    sideHost,
    side,
    source,
    showShell,
    setViewport,
    button,
    press,
    /** A new accepted basis, with the source as it is after it. */
    accept: async (files: Record<string, string>) => {
      seq += 1;
      source.set(files);
      for (const listener of listeners) listener(status(seq));
      await settle();
    },
    pickFile: async (path: string) => {
      element.querySelector<HTMLElement>(`[data-path='${path}']`)!.click();
      await settle();
    },
  };
}

test("Files lists only while it shows in a shown tab; a new accepted basis lists it again", async () => {
  const tab = await mounted();
  expect(tab.source.asked.list).toEqual([]);

  tab.showShell(false);
  await tab.press("Files");
  expect(tab.source.asked.list).toEqual([]);
  tab.showShell(true);
  await settle();
  expect(tab.source.asked.list).toEqual([""]);
  expect(tab.element.querySelector("[data-path='src']")).not.toBeNull();

  // Tree stops watching: a new basis lists nothing until Files shows again.
  await tab.press("Tree");
  await tab.accept(FILES);
  expect(tab.source.asked.list).toEqual([""]);

  await tab.press("Files");
  await tab.accept({ ...FILES, "src/c.ts": "c\n" });
  expect(tab.source.asked.list.length).toBeGreaterThan(1);
});

test("a file opens in the side panel under its own owner; Graph takes the panel and the viewer moves below the tree", async () => {
  const tab = await mounted();
  await tab.press("Files");
  await tab.pickFile("src/a.ts");
  expect(tab.side.owner()).toBe(PROJECTION_FILES_OWNER);
  expect(tab.sideHost.querySelector("[data-files-viewer='src/a.ts']")).not.toBeNull();
  expect(tab.element.querySelector("[data-files-viewer]")).toBeNull();

  // R11: Graph replaces the viewer beside Helm; the file stays open below the tree.
  await tab.press("Graph");
  expect(tab.side.owner()).toBe(PROJECTION_GRAPH_OWNER);
  await tab.press("Files");
  expect(tab.element.querySelector("[data-files-viewer='src/a.ts']")).not.toBeNull();
});

test("R23: the viewer's side panel closed or taken closes the file; losing room moves it below the tree", async () => {
  const tab = await mounted();
  await tab.press("Files");
  await tab.pickFile("src/a.ts");

  tab.setViewport(900);
  await settle();
  expect(tab.side.owner()).toBeNull();
  expect(tab.element.querySelector("[data-files-viewer='src/a.ts']")).not.toBeNull();

  tab.setViewport(1600);
  await settle();
  await tab.pickFile("src/b.ts");
  expect(tab.side.owner()).toBe(PROJECTION_FILES_OWNER);
  tab.side.close(PROJECTION_FILES_OWNER);
  await settle();
  expect(tab.element.querySelector("[aria-selected='true'][data-path]")).toBeNull();
  expect(tab.element.querySelector("[data-files-viewer]")).toBeNull();

  await tab.pickFile("src/b.ts");
  tab.side.open("other", "Other", () => null);
  await settle();
  expect(tab.side.owner()).toBe("other");
  expect(tab.element.querySelector("[aria-selected='true'][data-path]")).toBeNull();
});

test("a file a new basis no longer has leaves the side panel", async () => {
  const tab = await mounted();
  await tab.press("Files");
  await tab.pickFile("src/a.ts");
  expect(tab.side.owner()).toBe(PROJECTION_FILES_OWNER);

  await tab.accept({ "src/b.ts": "b\n" });
  expect(tab.side.owner()).toBeNull();
  expect(tab.sideHost.querySelector("[data-files-viewer]")).toBeNull();
});

test("R24: Pick from Files switches the tab to the outline and picks; entering Files stops it", async () => {
  const tab = await mounted({ pick: true });
  await tab.press("Files");
  expect(tab.button("Pick").disabled).toBe(false);

  await tab.press("Pick");
  expect(tab.element.querySelector("[data-projection-files]")).toBeNull();
  expect(tab.element.querySelector("[data-projection-node-page]")).not.toBeNull();
  expect(tab.button("Picking…").getAttribute("aria-pressed")).toBe("true");

  await tab.press("Files");
  expect(tab.element.querySelector("[data-projection-files]")).not.toBeNull();
  expect(tab.button("Pick").getAttribute("aria-pressed")).toBe("false");
});

test("R24: a node opened in the side panel's graph while Files shows returns the tab to its page and keeps the graph", async () => {
  const tab = await mounted();
  await tab.press("Graph");
  expect(tab.side.owner()).toBe(PROJECTION_GRAPH_OWNER);
  await tab.press("Files");
  expect(tab.side.owner()).toBe(PROJECTION_GRAPH_OWNER);

  // A double click is two clicks on the node, then the browser's dblclick on the graph host.
  const click = FakeGraph.last!.handlers.get("click")!;
  click({ targetType: "node", target: { id: "route:/" } });
  click({ targetType: "node", target: { id: "route:/" } });
  document
    .querySelector("[data-projection-graph]")!
    .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await settle();
  expect(tab.element.querySelector("[data-projection-files]")).toBeNull();
  expect(tab.element.querySelector("[data-projection-node-page]")).not.toBeNull();
  expect(tab.side.owner()).toBe(PROJECTION_GRAPH_OWNER);
});

test("R25: Files works while the projection loads and after it fails; Tree shows its own state", async () => {
  let fail: ((reply: ApplicationReply<ApplicationProjectionGraphReplyV1>) => void) | undefined;
  const tab = await mounted({
    graph: () =>
      new Promise((resolve) => {
        fail = resolve;
      }),
  });
  expect(tab.element.querySelector("[aria-label='Loading the projection']")).not.toBeNull();
  expect(tab.element.querySelector("input[type='search']")).toBeNull();

  await tab.press("Files");
  expect(tab.element.querySelector("[data-path='src/a.ts']")).not.toBeNull();

  fail!({ kind: "unknown", message: "the service stopped" });
  await settle();
  await tab.press("Tree");
  expect(tab.element.querySelector("[data-projection-read-error]")).not.toBeNull();
  await tab.press("Files");
  await tab.pickFile("src/a.ts");
  expect(tab.side.owner()).toBe(PROJECTION_FILES_OWNER);
  expect(tab.sideHost.querySelector("[data-files-viewer='src/a.ts']")).not.toBeNull();
});

test("the outline is back at its scroll position after Files", async () => {
  const tab = await mounted();
  const outline = (): HTMLElement =>
    tab.element.querySelector<HTMLElement>("[data-projection-panel] .chat-messages-scroll")!;
  outline().scrollTop = 120;
  outline().dispatchEvent(new Event("scroll"));
  await tab.press("Files");
  expect(tab.element.querySelector("[data-projection-files]")).not.toBeNull();
  await tab.press("Tree");
  expect(outline().scrollTop).toBe(120);
});

const INVOICE = declaration("src/billing/invoice.tsx", "Invoice");
const FORTY_LINES = Array.from({ length: 40 }, (_, at) => `// line ${String(at + 1)}\n`).join("");
/** The inspector reads a selected row's facts by handle, which needs a canonical roster id. */
const canonical = (site: ApplicationElementSiteV1): ApplicationElementSiteV1 => {
  const rosterId = `b3:${"e".repeat(32)}` as const;
  return {
    ...site,
    address: { ...site.address, rosterId },
    ...(site.parent === undefined ? {} : { parent: { ...site.parent, rosterId } }),
  };
};

test("R8: Open source on a nested Structure row opens its file in Files at its line, marked; a line of 0 opens at the top", async () => {
  const lines = FORTY_LINES;
  // `el` starts each site on the line its id numbers: `s0` has no authenticated source.
  const tab = await mounted({
    elements: {
      "decl:billing/invoice#Invoice": [
        el(INVOICE, "s3", tag("article")),
        el(INVOICE, "s12", tag("h2"), "s3"),
        el(INVOICE, "s0", tag("footer"), "s3"),
      ].map(canonical),
    },
    files: { ...FILES, "src/billing/invoice.tsx": lines },
  });
  const row = async (label: string): Promise<void> => {
    [...tab.element.querySelectorAll<HTMLElement>("[data-projection-structure-row]")]
      .find((candidate) => candidate.textContent?.includes(label))!
      .click();
    await settle();
  };
  [...tab.element.querySelectorAll<HTMLElement>("[data-projection-node] button[title]")]
    .find((button) => button.textContent === "Invoice")!
    .click();
  await settle();
  // Offered only on a selected row.
  expect(tab.element.querySelector("[data-projection-structure-open-source]")).toBeNull();
  await row("h2");
  await tab.press("Open source");

  expect(tab.element.querySelector("[data-projection-files]")).not.toBeNull();
  expect(
    tab.element.querySelector("[data-path='src/billing/invoice.tsx'][aria-selected='true']"),
  ).not.toBeNull();
  expect(tab.side.owner()).toBe(PROJECTION_FILES_OWNER);
  const viewer = tab.sideHost.querySelector("[data-files-viewer='src/billing/invoice.tsx']")!;
  expect(viewer.querySelector("[data-line-marked]")?.textContent?.trim()).toBe("12// line 12");

  // Back on the node's page, the row without a line opens the same file at the top, unmarked.
  await tab.press("Tree");
  await row("footer");
  await tab.press("Open source");
  expect(tab.element.querySelector("[data-projection-files]")).not.toBeNull();
  const top = tab.sideHost.querySelector("[data-files-viewer='src/billing/invoice.tsx']")!;
  expect(top.querySelector("code")?.textContent).toContain("// line 1");
  expect(top.querySelector("[data-line-marked]")).toBeNull();
});

test("R8: Open source on a row of an expanded use opens the definition's module, not the holder's", async () => {
  const APP = declaration("src/app.tsx", "App");
  const tab = await mounted({
    elements: {
      "decl:app#App": [el(APP, "s2", tag("main")), el(APP, "s5", use(INVOICE), "s2")].map(
        canonical,
      ),
      "decl:billing/invoice#Invoice": [
        el(INVOICE, "s3", tag("article")),
        el(INVOICE, "s12", tag("h2"), "s3"),
      ].map(canonical),
    },
    files: { ...FILES, "src/app.tsx": FORTY_LINES, "src/billing/invoice.tsx": FORTY_LINES },
  });
  const rowOf = (label: string): HTMLElement =>
    [...tab.element.querySelectorAll<HTMLElement>("[data-projection-structure-row]")].find(
      (candidate) => candidate.textContent?.includes(label),
    )!;
  [...tab.element.querySelectorAll<HTMLElement>("[data-projection-node] button[title]")]
    .find((button) => button.textContent === "App")!
    .click();
  await settle();
  rowOf("Invoice").querySelector<HTMLButtonElement>("button[aria-label='Expand Invoice']")!.click();
  await settle();
  rowOf("h2").click();
  await settle();
  await tab.press("Open source");

  expect(
    tab.element.querySelector("[data-path='src/billing/invoice.tsx'][aria-selected='true']"),
  ).not.toBeNull();
  const viewer = tab.sideHost.querySelector("[data-files-viewer='src/billing/invoice.tsx']")!;
  expect(viewer.querySelector("[data-line-marked]")?.textContent?.trim()).toBe("12// line 12");
});

test("an element edited from a chat while the tab is hidden replaces the selection the tab had", async () => {
  const tab = await mounted({
    pick: true,
    elements: { "decl:billing/invoice#Invoice": [canonical(el(INVOICE, "s3", tag("article")))] },
  });
  [...tab.element.querySelectorAll<HTMLElement>("[data-projection-node] button[title]")]
    .find((button) => button.textContent === "Invoice")!
    .click();
  await settle();
  tab.element.querySelector<HTMLElement>("[data-projection-structure-row]")!.click();
  await settle();
  expect(tab.button("Open source")).toBeDefined();
  tab.showShell(false);
  await settle();
  // The page cannot resolve it, so the reveal stops; the old row must not stay selected.
  requestPageElementEdit(document.body.appendChild(document.createElement("h1")));
  tab.showShell(true);
  await settle();
  expect(tab.element.querySelector("[data-projection-structure-stop-reason]")).not.toBeNull();
  expect(tab.button("Open source")).toBeUndefined();
  expect(tab.element.querySelector("[data-projection-page-edit-notice]")).toBeNull();
});

/** Disposes the mounted tab and its side panel, as a page reload does, and keeps the tab's storage. */
const unload = (): void => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  document.body.replaceChildren();
};

test("a reload reopens the graph, and a file once the listing lands; a closed panel stays closed", async () => {
  const before = await mounted();
  await before.press("Graph");
  unload();
  const graph = await mounted();
  expect(graph.side.owner()).toBe(PROJECTION_GRAPH_OWNER);
  await graph.press("Files");
  await graph.pickFile("src/a.ts");
  unload();
  const file = await mounted();
  expect(file.side.owner()).toBe(PROJECTION_FILES_OWNER);
  expect(file.sideHost.querySelector("[data-files-viewer='src/a.ts']")).not.toBeNull();
  file.side.close(PROJECTION_FILES_OWNER);
  await settle();
  unload();
  expect((await mounted()).side.owner()).toBeNull();
});

test("a reload closes a file that is gone", async () => {
  const before = await mounted();
  await before.press("Files");
  await before.pickFile("src/a.ts");
  unload();
  const after = await mounted({ files: { "src/b.ts": "b\n" } });
  expect(after.side.owner()).toBeNull();
});

test("content that throws says so, leaves the tab running and is not reopened by a reload", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  viewer.broken = true;
  try {
    const before = await mounted();
    await before.press("Files");
    await before.pickFile("src/a.ts");
    expect(before.sideHost.querySelector("[role=alert]")?.textContent).toContain("stopped");
    expect(before.element.querySelector("[data-path='src/a.ts']")).not.toBeNull();
    before.side.collapse();
    await settle();
    unload();
    expect((await mounted()).side.owner()).toBeNull();
  } finally {
    viewer.broken = false;
    logged.mockRestore();
  }
});
