// @vitest-environment jsdom
/**
 * Server-rendered nodes in the page observation: gateway blocks and attributed
 * HTML as the browser parses them, region deliveries, refused tables and the hydration claim.
 * The server half (the tables and attributes a real render writes) is covered in
 * `client-compiler/test/ui-render.test.ts`; the compiled claim over real hydration in
 * `client-compiler/test/compiled-observation.test.tsx`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encodeSsrEvidenceBlockV1,
  type AuthoredSiteContainer,
  type ObservationBasisV1,
  type ObservationEventV1,
  type ObservationResolutionV1,
  type SsrEvidenceTableV1,
} from "@karst/atlas";
import {
  createObservationTracker,
  createPageObservation,
  projectObservationSource,
  type ObservationRow,
  type ObservationSites,
  type PageObservationRuntime,
  type ServerRowBasisV1,
} from "../src/page-observation";

const A = `b3:${"a".repeat(32)}` as const;
const B = `b3:${"b".repeat(32)}` as const;
/** Client registrations' bases: the release and the client image it installed. */
const IMAGE = `b3:${"d".repeat(32)}` as const;
const BASIS_A: ObservationBasisV1 = Object.freeze({
  kind: "project",
  versionId: A,
  clientImageId: IMAGE,
});
/** Server rows' bases: the release and the promotion cursor the render ran at. */
const SERVER_A: ServerRowBasisV1 = Object.freeze({
  kind: "project",
  versionId: A,
  serverCursor: Object.freeze({ epoch: "e", seq: 1 }),
});
const SERVER_B: ServerRowBasisV1 = Object.freeze({
  kind: "project",
  versionId: B,
  serverCursor: Object.freeze({ epoch: "e", seq: 2 }),
});
const ATTEMPT = `pba1_${"1".repeat(32)}`;
const DELIVERY = `udd1_${"2".repeat(32)}`;

const decl = (modulePath: string, localName: string): AuthoredSiteContainer => ({
  kind: "declaration",
  declaration: { scope: "module", modulePath, localName },
});
const APP = decl("app/main.tsx", "App");
const CARD = decl("app/card.tsx", "InfoCard");
const ROWS = decl("app/card.tsx", "Rows");
const STRAY = decl("app/card.tsx", "Stray");

/**
 * The shell table of `<App>`: `<main>` (s3) with two `<InfoCard>` uses (s4, s5) whose `<h3>` is
 * InfoCard `s2`, and `<table>` (s7) with `<Stray/>` (s8: `<p>`) and `<Rows/>` (s9: `<tr><td>`).
 */
const SHELL: SsrEvidenceTableV1 = {
  attempt: ATTEMPT,
  offset: { rows: 0, instances: 0, sites: 0, containers: 0 },
  containers: [APP, CARD, ROWS, STRAY],
  sites: [
    ["intrinsic", 0, "s3"],
    ["component-use", 0, "s4"],
    ["component-use", 0, "s5"],
    ["intrinsic", 1, "s2"],
    ["intrinsic", 0, "s7"],
    ["component-use", 0, "s8"],
    ["component-use", 0, "s9"],
    ["intrinsic", 2, "s2"],
    ["intrinsic", 2, "s3"],
    ["intrinsic", 3, "s2"],
  ],
  instances: [
    [0, "entry", null],
    [1, 1, 0],
    [1, 2, 0],
    [3, 5, 0],
    [2, 6, 0],
  ],
  rows: [
    [0, 0],
    [3, 1],
    [3, 2],
    [4, 0],
    [9, 3],
    [7, 4],
    [8, 4],
  ],
};
const key = (attempt: string, row: number) => `${attempt}.${row}`;
const block = (table: unknown) =>
  `<script type="application/json" data-tro-table>${encodeSsrEvidenceBlockV1(table as SsrEvidenceTableV1)}</script>`;
const SHELL_HTML =
  `<main data-tro="${key(ATTEMPT, 0)}"><h3 data-tro="${key(ATTEMPT, 1)}">Orders</h3>` +
  `<h3 data-tro="${key(ATTEMPT, 2)}">Customers</h3><table data-tro="${key(ATTEMPT, 3)}"><p data-tro="${key(ATTEMPT, 4)}">stray</p>` +
  `<tr data-tro="${key(ATTEMPT, 5)}"><td data-tro="${key(ATTEMPT, 6)}">cell</td></tr></table></main>`;

const pages: PageObservationRuntime[] = [];
afterEach(() => {
  for (const page of pages.splice(0)) page.dispose();
  document.body.innerHTML = "";
  delete (document as { readyState?: unknown }).readyState;
});

/** The document is still being parsed until `loaded()`: the bootstrap attempt stays open. */
function streaming(): { loaded(): void } {
  let state: DocumentReadyState = "loading";
  Object.defineProperty(document, "readyState", { configurable: true, get: () => state });
  return {
    loaded() {
      state = "complete";
      window.dispatchEvent(new Event("load"));
    },
  };
}

function shellPage(extra = "", basis: ServerRowBasisV1 = SERVER_A): PageObservationRuntime {
  document.body.innerHTML = block(SHELL) + SHELL_HTML + extra;
  const page = createPageObservation({ tracking: true });
  pages.push(page);
  page.serverDocument(document.body, ATTEMPT, basis);
  return page;
}

function exact(resolution: ObservationResolutionV1) {
  if (resolution.kind !== "exact")
    throw new Error(`expected exact, got ${JSON.stringify(resolution)}`);
  return resolution;
}
const siteOf = (resolution: ObservationResolutionV1) => {
  const { occurrence } = exact(resolution);
  const container = occurrence.site.container;
  return `${occurrence.kind}:${container.kind === "declaration" ? container.declaration.localName : "module"}#${occurrence.site.siteId}`;
};
const usesOf = (resolution: ObservationResolutionV1) =>
  exact(resolution)
    .uses.links.map((link) => `${link.site.siteId}`)
    .join(">") + `|${String(exact(resolution).uses.end)}`;

describe("server-rendered nodes", () => {
  it("binds parser-normalized shell nodes to their rows, removes the attribute and lists server instances", () => {
    const page = shellPage();
    // The parser moved the stray <p> before the <table> and wrapped <tr> in a <tbody>.
    const table = document.querySelector("table")!;
    expect(table.previousElementSibling?.localName).toBe("p");
    expect(document.querySelector("tr")!.parentElement!.localName).toBe("tbody");
    expect(document.querySelectorAll("[data-tro]")).toHaveLength(0);

    const [orders, customers] = [...document.querySelectorAll("h3")].map((node) =>
      page.resolve(node),
    );
    expect(siteOf(orders!)).toBe("intrinsic:InfoCard#s2");
    expect(exact(orders!).occurrence).toEqual(exact(customers!).occurrence);
    expect(exact(orders!).occurrence.basis).toEqual(SERVER_A);
    expect(exact(orders!).instance).not.toBe(exact(customers!).instance);
    expect(usesOf(orders!)).toBe("s4|null");
    expect(usesOf(customers!)).toBe("s5|null");
    expect(siteOf(page.resolve(document.querySelector("p")!))).toBe("intrinsic:Stray#s2");
    expect(usesOf(page.resolve(document.querySelector("p")!))).toBe("s8|null");
    expect(siteOf(page.resolve(document.querySelector("tr")!))).toBe("intrinsic:Rows#s2");
    expect(siteOf(page.resolve(document.querySelector("td")!))).toBe("intrinsic:Rows#s3");
    // Text resolves as its element; a parser-inserted element has no row.
    expect(siteOf(page.resolve(document.querySelector("h3")!.firstChild!))).toBe(
      "intrinsic:InfoCard#s2",
    );
    expect(page.resolve(document.querySelector("tbody")!)).toEqual({
      kind: "unavailable",
      reason: "unregistered-node",
    });

    const h3 = exact(orders!).occurrence;
    expect(page.matches(h3).map((match) => match.roots)).toEqual(
      [...document.querySelectorAll("h3")].map((node) => [node]),
    );
    const use = exact(orders!).uses.links[0]!;
    expect(page.matches(use)).toEqual([
      {
        instance: exact(page.resolve(document.querySelector("main")!)).instance,
        roots: [document.querySelectorAll("h3")[0]],
      },
    ]);
    const instances = page.instances();
    expect(instances.map((row) => row.component.declaration.localName)).toEqual([
      "App",
      "InfoCard",
      "InfoCard",
      "Stray",
      "Rows",
    ]);
    // The entry, then each other instance by its own use.
    expect(instances.map((row) => row.mount)).toEqual(["entry", "use", "use", "use", "use"]);
    expect(instances.slice(1).every((row) => row.parent === instances[0]!.instance)).toBe(true);
    expect(page.bases()).toEqual([SERVER_A]);
  });

  it("adopts a streamed chunk's nodes through the chunk's own table, with a deferred use under its lexical parent", () => {
    const document_ = streaming();
    const page = shellPage();
    const chunk = {
      attempt: ATTEMPT,
      offset: { rows: 7, instances: 5, sites: 10, containers: 4 },
      containers: [decl("app/card.tsx", "Badge")],
      sites: [
        ["component-use", 1, "s7"],
        ["intrinsic", 4, "s2"],
      ],
      instances: [[4, 10, 1]],
      rows: [[11, 5]],
    };
    document.body.insertAdjacentHTML(
      "beforeend",
      `${block(chunk)}<template id="t"><b data-tro="${key(ATTEMPT, 7)}">new</b></template>`,
    );
    // Solid's `$df` moves the template content into place.
    document
      .querySelector("h3")!
      .append((document.getElementById("t") as HTMLTemplateElement).content);
    const badge = page.resolve(document.querySelector("b")!);
    expect(siteOf(badge)).toBe("intrinsic:Badge#s2");
    expect(usesOf(badge)).toBe("s7>s4|null");
    expect(document.querySelectorAll("[data-tro]")).toHaveLength(0);

    // Loaded: no more HTML of the document arrives, and an attribute written now (by client code)
    // is never adopted, whatever it names.
    document_.loaded();
    const late = document.body.appendChild(document.createElement("u"));
    late.setAttribute("data-tro", key(ATTEMPT, 0));
    document.querySelector("h3")!.setAttribute("data-tro", key(ATTEMPT, 0));
    expect(page.resolve(late)).toEqual({ kind: "unavailable", reason: "unregistered-node" });
    expect(late.getAttribute("data-tro")).toBe(key(ATTEMPT, 0));
    expect(siteOf(page.resolve(document.querySelector("h3")!))).toBe("intrinsic:InfoCard#s2");
  });

  it("downgrades a refused table (KST_SSR_EVIDENCE_MALFORMED): earlier rows stay, later nodes are evidence-unavailable", () => {
    const report = vi.fn();
    streaming();
    document.body.innerHTML = block(SHELL) + SHELL_HTML;
    const page = createPageObservation({ tracking: true });
    pages.push(page);
    page.serverDocument(document.body, ATTEMPT, SERVER_A, report);
    // A lost table: the offset skips rows.
    const late = {
      ...SHELL,
      offset: { rows: 9, instances: 5, sites: 10, containers: 4 },
      containers: [],
      sites: [],
      instances: [],
      rows: [[0, 0]],
    };
    document.body.insertAdjacentHTML(
      "beforeend",
      `${block(late)}<i data-tro="${key(ATTEMPT, 9)}">late</i>`,
    );
    expect(page.resolve(document.querySelector("i")!)).toEqual({
      kind: "unavailable",
      reason: "evidence-unavailable",
    });
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]![0]).toMatchObject({ code: "KST_SSR_EVIDENCE_MALFORMED" });
    expect(siteOf(page.resolve(document.querySelector("h3")!))).toBe("intrinsic:InfoCard#s2");
  });

  it("never reads a lookalike block inside the mount", () => {
    const lookalike = {
      ...SHELL,
      offset: { rows: 7, instances: 5, sites: 10, containers: 4 },
      containers: [],
      sites: [],
      instances: [],
      rows: [[0, 0]],
    };
    const page = shellPage(
      `<div>${block(lookalike)}<em data-tro="${key(ATTEMPT, 7)}">x</em></div>`,
    );
    expect(page.resolve(document.querySelector("em")!)).toEqual({
      kind: "unavailable",
      reason: "evidence-unavailable",
    });
  });

  it("a region delivery re-adopts morphed nodes, retires what it did not name, and a failed one leaves nothing", () => {
    const page = shellPage();
    const main = document.querySelector("main")!;
    const kept = document.querySelectorAll("h3")[0]!;
    const delivery = page.serverAttempt(document.body, DELIVERY, SERVER_B);
    expect(
      delivery.accept({
        attempt: DELIVERY,
        offset: { rows: 0, instances: 0, sites: 0, containers: 0 },
        containers: [APP, CARD],
        sites: [
          ["component-use", 0, "s4"],
          ["intrinsic", 1, "s2"],
          ["component-use", 0, "s6"],
        ],
        instances: [
          [0, "entry", null],
          [1, 0, 0],
          [1, 2, 0],
        ],
        rows: [
          [1, 1],
          [1, 2],
        ],
      }),
    ).toBeUndefined();
    // Frames morph: the kept <h3> takes its new key, the second is replaced, a third is inserted;
    // <main>, <table> and its rows are retained without a new key.
    kept.setAttribute("data-tro", key(DELIVERY, 0));
    const replaced = document.querySelectorAll("h3")[1]!;
    replaced.outerHTML = `<h3 data-tro="${key(DELIVERY, 1)}">Invoices</h3>`;
    delivery.applied(main);
    expect(exact(page.resolve(kept)).occurrence.basis).toEqual(SERVER_B);
    expect(usesOf(page.resolve(document.querySelectorAll("h3")[1]!))).toBe("s6|null");
    expect(page.resolve(main)).toEqual({ kind: "unavailable", reason: "evidence-unavailable" });
    expect(page.resolve(document.querySelector("td")!)).toEqual({
      kind: "unavailable",
      reason: "evidence-unavailable",
    });
    expect(page.bases()).toEqual([SERVER_B]);
    expect(
      page.matches(exact(page.resolve(kept)).occurrence).flatMap((match) => match.roots),
    ).toEqual([...document.querySelectorAll("h3")]);
    expect(page.instances().map((row) => row.component.basis)).toEqual([
      SERVER_B,
      SERVER_B,
      SERVER_B,
    ]);

    // Applied and closed: an attribute naming the delivery written afterwards is not adopted.
    const after = document.body.appendChild(document.createElement("u"));
    after.setAttribute("data-tro", key(DELIVERY, 0));
    expect(page.resolve(after)).toEqual({ kind: "unavailable", reason: "unregistered-node" });
    expect(after.getAttribute("data-tro")).toBe(key(DELIVERY, 0));
    // Before its first table, a delivery's attribute names nothing open either.
    const idle = page.serverAttempt(document.body, `udd1_${"4".repeat(32)}`, SERVER_B);
    after.setAttribute("data-tro", `udd1_${"4".repeat(32)}.0`);
    expect(after.hasAttribute("data-tro")).toBe(true);
    idle.applied(after);

    // A delivery that applied under <main> without sending a table, then failed: nothing stays.
    const failing = page.serverAttempt(document.body, `udd1_${"3".repeat(32)}`, SERVER_B);
    failing.failed(main);
    expect(page.resolve(kept)).toEqual({ kind: "unavailable", reason: "evidence-unavailable" });
    expect(page.bases()).toEqual([]);
    expect(page.instances()).toEqual([]);
  });
});

describe("server-rendered nodes, subscribed", () => {
  it("tells a subscriber each adopted and retired row's occurrence and instance once per batch", async () => {
    const page = shellPage();
    const main = document.querySelector("main")!;
    const retired = [main, ...main.querySelectorAll("*")]
      .filter((node) => node.localName !== "tbody")
      .map((node) => exact(page.resolve(node)));
    const events: ObservationEventV1[][] = [];
    page.subscribe((batch) => {
      events.push([...batch]);
    });
    const delivery = page.serverAttempt(document.body, DELIVERY, SERVER_A);
    expect(
      delivery.accept({
        attempt: DELIVERY,
        offset: { rows: 0, instances: 0, sites: 0, containers: 0 },
        containers: [APP, CARD],
        sites: [
          ["component-use", 0, "s4"],
          ["intrinsic", 1, "s2"],
          ["component-use", 0, "s5"],
        ],
        instances: [
          [0, "entry", null],
          [1, 0, 0],
          [1, 2, 0],
        ],
        rows: [
          [1, 1],
          [1, 2],
        ],
      }),
    ).toBeUndefined();
    main.innerHTML = `<h3 data-tro="${key(DELIVERY, 0)}">Orders</h3><h3 data-tro="${key(DELIVERY, 1)}">Customers</h3>`;
    delivery.applied(main);
    const adopted = [...main.querySelectorAll("h3")].map((node) => exact(page.resolve(node)));
    await Promise.resolve();
    expect(events).toHaveLength(1);
    const registrations = events[0]!.filter((event) => event.kind === "registration");
    // The two adopted <h3>s and the seven retired shell rows (two <h3>s of distinct instances).
    expect(registrations).toHaveLength(9);
    for (const resolution of [...adopted, ...retired]) {
      expect(registrations).toContainEqual({
        kind: "registration",
        instance: resolution.instance,
        occurrence: resolution.occurrence,
      });
    }
    expect(events[0]!.filter((event) => event.kind === "bases")).toHaveLength(1);
  });
});

describe("a delivery's own content", () => {
  it("retires nothing under a nested Frame another delivery owns", () => {
    const page = shellPage();
    const main = document.querySelector("main")!;
    const table = document.querySelector("table")!;
    const delivery = page.serverAttempt(document.body, DELIVERY, SERVER_B);
    delivery.applied(main, [table]);
    expect(page.resolve(main)).toEqual({ kind: "unavailable", reason: "evidence-unavailable" });
    expect(siteOf(page.resolve(document.querySelector("td")!))).toBe("intrinsic:Rows#s3");
    delivery.failed(main, [table]);
    expect(siteOf(page.resolve(document.querySelector("tr")!))).toBe("intrinsic:Rows#s2");
    expect(page.resolve(document.querySelector("p")!)).toEqual({
      kind: "unavailable",
      reason: "evidence-unavailable",
    });
  });
});

describe("hydration claim", () => {
  const owner = { _context: undefined as Record<symbol, unknown> | undefined };
  const row = (container: AuthoredSiteContainer, siteId: string, tag: string): ObservationRow => ({
    modulePath:
      container.kind === "declaration" ? container.declaration.modulePath : container.modulePath,
    row: {
      ref: { container, siteId },
      contentId: `b3:${"c".repeat(32)}`,
      head: { kind: "intrinsic", tag },
    } as ObservationRow["row"],
  });
  const sites: ObservationSites = {
    current: (_modulePath, row) => row,
    row: () => undefined,
    importOf: () => undefined,
  };
  const trackerOf = (page: PageObservationRuntime, versionId = A) =>
    createObservationTracker({
      page,
      source: projectObservationSource({ versionId, clientImageId: IMAGE }),
      sites,
      web: { getOwner: () => owner, onCleanup: () => undefined },
      attempt: () => undefined,
    });

  it("hands a claimed node to the client and continues a hydrated slot's path through its server instance", () => {
    const page = shellPage();
    const tracker = trackerOf(page);
    const [first, second] = [...document.querySelectorAll("h3")];
    // The first InfoCard hydrates as a slot with no placing frame: its server instance is #1.
    // The client placed it by its `_$at` site: a use of its own.
    const record = {};
    const frame = tracker.instance(
      record,
      "app/card.tsx#InfoCard",
      undefined,
      undefined,
      null,
      "use",
    );
    tracker.serverSlot(record);
    tracker.enterRun(frame);
    // Its server link is pending until its root is claimed: it reads the client's own mount, its
    // path ending where the server instance would continue it.
    const pending = page
      .instances()
      .find(
        (entry) => entry.component.declaration.localName === "InfoCard" && entry.parent === null,
      );
    expect([pending?.component.declaration.localName, pending?.mount, pending?.uses]).toEqual([
      "InfoCard",
      "use",
      { links: [], end: "use-unavailable" },
    ]);
    tracker.rowElement(first!, row(CARD, "s2", "h3"));
    const claimed = exact(page.resolve(first!));
    expect(claimed.occurrence.basis).toEqual(BASIS_A);
    expect(usesOf(claimed)).toBe("s4|null");
    const instances = page.instances();
    const client = instances.find((entry) => entry.instance === claimed.instance)!;
    const app = instances.find((entry) => entry.component.declaration.localName === "App")!;
    expect(client.parent).toBe(app.instance);
    // Placed by no client frame, the hydrated slot was mounted as its server instance was.
    expect([client.mount, app.mount]).toEqual(["use", "entry"]);
    expect(instances.indexOf(app)).toBeLessThan(instances.indexOf(client));
    // One record per node: the server InfoCard #1 is listed as the client instance only.
    expect(
      instances.filter((entry) => entry.component.declaration.localName === "InfoCard"),
    ).toHaveLength(2);
    expect(page.matches(claimed.uses.links[0]!).flatMap((match) => match.roots)).toEqual([first]);

    // A claim naming another site: neither record stands.
    owner._context = undefined;
    tracker.rowElement(second!, row(CARD, "s3", "h3"));
    expect(page.resolve(second!)).toEqual({ kind: "unavailable", reason: "claim-mismatch" });
  });

  it("reads a hydrated entry that owns no element as the entry, though its server link stays pending", () => {
    // `App() { return <Router>{(p) => p.children}</Router>; }`: every element is a route level's.
    const HOME = decl("app/main.tsx", "Home");
    const table = {
      attempt: ATTEMPT,
      offset: { rows: 0, instances: 0, sites: 0, containers: 0 },
      containers: [APP, HOME],
      sites: [["intrinsic", 1, "s1"]],
      instances: [
        [0, "entry", null],
        [1, "route", "unavailable"],
      ],
      rows: [[0, 1]],
    };
    document.body.innerHTML = block(table) + `<p data-tro="${key(ATTEMPT, 0)}">home</p>`;
    const page = createPageObservation({ tracking: true });
    pages.push(page);
    page.serverDocument(document.body, ATTEMPT, SERVER_A);
    owner._context = undefined;
    const tracker = trackerOf(page);
    const app = {};
    const appFrame = tracker.instance(app, "app/main.tsx#App", undefined, undefined, null);
    tracker.serverSlot(app);
    tracker.enterRun(appFrame);
    // The Router mounts Home inside App's run, with no use of App's.
    const home = {};
    const homeFrame = tracker.instance(
      home,
      "app/main.tsx#Home",
      undefined,
      undefined,
      tracker.rowUseFrame(null, appFrame)!,
      "route",
    );
    tracker.enterRun(homeFrame);
    tracker.rowElement(document.querySelector("p")!, row(HOME, "s1", "p"));
    expect(exact(page.resolve(document.querySelector("p")!)).occurrence.basis).toEqual(BASIS_A);
    expect(
      page.instances().map((entry) => [entry.component.declaration.localName, entry.mount]),
    ).toEqual([
      ["App", "entry"],
      ["Home", "route"],
    ]);
  });

  it("lists server-only instances with the mount their evidence names, and a hydrated route level as a route", () => {
    const HOME = decl("app/main.tsx", "Home");
    const ICON = decl("app/main.tsx", "Icon");
    const BADGE = decl("app/main.tsx", "Badge");
    const table = {
      attempt: ATTEMPT,
      offset: { rows: 0, instances: 0, sites: 0, containers: 0 },
      containers: [APP, HOME, ICON, BADGE],
      sites: [
        ["intrinsic", 0, "s1"],
        ["intrinsic", 1, "s1"],
        ["intrinsic", 2, "s1"],
        ["intrinsic", 3, "s1"],
      ],
      // App the entry; Home a route level the Router placed; Icon a `<Dynamic>` component; Badge
      // a module-scope helper's `<Badge/>`, a use of its own whose row is not proven.
      instances: [
        [0, "entry", null],
        [1, "route", "unavailable"],
        [2, "other", "unavailable"],
        [3, "use", 0],
      ],
      rows: [
        [0, 0],
        [1, 1],
        [2, 2],
        [3, 3],
      ],
    };
    document.body.innerHTML =
      block(table) +
      `<main data-tro="${key(ATTEMPT, 0)}"><p data-tro="${key(ATTEMPT, 1)}">home</p>` +
      `<u data-tro="${key(ATTEMPT, 2)}">i</u><b data-tro="${key(ATTEMPT, 3)}">b</b></main>`;
    const page = createPageObservation({ tracking: true });
    pages.push(page);
    page.serverDocument(document.body, ATTEMPT, SERVER_A);
    const listed = () =>
      page.instances().map((entry) => [entry.component.declaration.localName, entry.mount]);
    expect(listed()).toEqual([
      ["App", "entry"],
      ["Home", "route"],
      ["Icon", "other"],
      ["Badge", "use"],
    ]);
    const badge = page
      .instances()
      .find((entry) => entry.component.declaration.localName === "Badge")!;
    expect(badge.uses).toEqual({ links: [], end: "use-unavailable" });
    expect(badge.parent).toBe(page.instances()[0]!.instance);

    // Home hydrates as a slot with no placing frame: it is mounted as its server instance was.
    owner._context = undefined;
    const tracker = trackerOf(page);
    const record = {};
    const frame = tracker.instance(record, "app/main.tsx#Home", undefined, undefined, null);
    tracker.serverSlot(record);
    tracker.enterRun(frame);
    tracker.rowElement(document.querySelector("p")!, row(HOME, "s1", "p"));
    const home = exact(page.resolve(document.querySelector("p")!));
    expect(home.occurrence.basis).toEqual(BASIS_A);
    expect(page.instances().find((entry) => entry.instance === home.instance)!.mount).toBe("route");
  });

  it("server rows name the promotion cursor they were rendered at; the release's client registration claims them", () => {
    const rendered = SERVER_A;
    const page = shellPage("", rendered);
    const td = document.querySelector("td")!;
    expect(exact(page.resolve(td)).occurrence.basis).toEqual(rendered);
    expect(page.bases()).toEqual([rendered]);
    // The claim compares the release: the client registration names no cursor.
    owner._context = undefined;
    trackerOf(page).rowElement(td, row(ROWS, "s3", "td"));
    expect(exact(page.resolve(td)).occurrence.basis).toEqual(BASIS_A);
    expect(page.bases()).toEqual([BASIS_A, rendered]);
  });

  it("a claim in another basis is a mismatch, and a slot whose root has no row ends its path use-unavailable", () => {
    const page = shellPage();
    const other = trackerOf(page, B);
    owner._context = undefined;
    other.rowElement(document.querySelector("td")!, row(ROWS, "s3", "td"));
    expect(page.resolve(document.querySelector("td")!)).toEqual({
      kind: "unavailable",
      reason: "claim-mismatch",
    });

    const tracker = trackerOf(page);
    const record = {};
    const frame = tracker.instance(record, "app/card.tsx#Badge", undefined, undefined, null);
    tracker.serverSlot(record);
    tracker.enterRun(frame);
    const fresh = document.body.appendChild(document.createElement("b"));
    tracker.rowElement(fresh, row(decl("app/card.tsx", "Badge"), "s2", "b"));
    expect(exact(page.resolve(fresh)).uses).toEqual({ links: [], end: "use-unavailable" });
  });
});
