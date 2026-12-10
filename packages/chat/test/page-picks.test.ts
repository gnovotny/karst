// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import {
  documentPageObservation,
  documentPageObservationOff,
} from "@karst/client-runtime/page-observation";
import {
  decodePageContextV1,
  type ObservationResolutionV1,
  type RenderedInstanceV1,
  type SourceOccurrenceV1,
} from "@karst/atlas";

import {
  PICK_TEXT_LIMIT,
  captureElementContext,
  capturePageContext,
  chatWriteBasis,
  pickSummary,
  pickableElement,
  pickerSelectable,
  pickLabel,
  pickOwnerNotice,
  pickState,
  pageAvailability,
  NO_APPLICATION_REASON,
} from "../src/page-picks";
import {
  PROGRAM,
  PROJECT,
  SUCCESSOR,
  exact,
  infoCardPage,
  installStubPage,
  occurrence,
  path,
  type StubPage,
} from "./helpers/stub-page-observation";

const url = new URL("http://localhost:3000/tasks?status=open#today");
const PAGE = Symbol.for("karst.runtime-observation.page");
const slot = globalThis as Record<symbol, unknown>;

beforeAll(() => {
  documentPageObservation(true);
});
afterAll(() => {
  delete slot[PAGE];
});
afterEach(() => {
  document.body.replaceChildren();
  document.title = "";
  history.replaceState(null, "", "/");
});

function project(): HTMLElement {
  const mount = document.createElement("main");
  mount.setAttribute("data-project-application", "");
  mount.setAttribute("data-project-version", "version-old");
  document.body.append(mount);
  return mount;
}

describe("explicit element picks", () => {
  test("resolve when picked, keep the running release, and a standalone panel has no access", () => {
    const mount = project();
    mount.innerHTML = "<p>Orders</p>";
    const element = mount.querySelector("p")!;
    expect(captureElementContext(document, url, false, element)).toBeNull();
    const capture = captureElementContext(document, url, true, element)!;
    mount.setAttribute("data-project-version", "version-new");
    expect(capture).toMatchObject({
      kind: "element",
      route: "/tasks?status=open#today",
      versionId: "version-old",
      selection: {
        resolution: { kind: "unavailable", reason: "unregistered-node" },
        text: "Orders",
      },
    });
    expect(pickSummary(capture)).toEqual({
      tag: "p",
      text: "Orders",
      location: "Source unavailable (unregistered-node)",
      route: "/tasks?status=open#today",
    });
    mount.removeAttribute("data-project-version");
    expect(captureElementContext(document, url, true, element)).toBeNull();
  });

  test("include visible text without form values or hidden descendants", () => {
    const mount = project();
    mount.innerHTML =
      '<section>Task list <button>Save</button><input value="private"><textarea>private too</textarea><span hidden>hidden data</span><span style="display:none">CSS hidden</span><script>secret()</script></section>';
    const element = mount.querySelector("section")!;
    const capture = captureElementContext(document, url, true, element)!;
    expect(capture.description).toBe("section: Task list Save");
    expect(capture.selection.text).toBe("Task list Save");
    expect(captureElementContext(document, url, true, mount.querySelector("[hidden]")!)).toBeNull();
    mount.style.display = "none";
    expect(captureElementContext(document, url, true, element)).toBeNull();
  });

  test("refuse elements outside the application and bound descriptions", () => {
    const mount = project();
    const unrelated = document.createElement("button");
    document.body.append(unrelated);
    expect(captureElementContext(document, url, true, unrelated)).toBeNull();
    const element = document.createElement("p");
    element.textContent = "x".repeat(PICK_TEXT_LIMIT + 10);
    mount.append(element);
    const capture = captureElementContext(document, url, true, element)!;
    expect(capture.description).toHaveLength(PICK_TEXT_LIMIT);
    expect(capture.truncated).toBe(true);
    expect(pickSummary(capture).text).toBe(`${"x".repeat(PICK_TEXT_LIMIT - 3)}…`);
  });

  test("host structure no program rendered is not pickable; its content is", () => {
    const mount = project();
    mount.innerHTML =
      '<div data-app-host data-app-mount><p>Orders</p></div><div data-fid="f1"></div>';
    expect(pickableElement(document, true, mount.querySelector("[data-app-host]")!)).toBe(false);
    expect(pickableElement(document, true, mount.querySelector("[data-fid]")!)).toBe(false);
    expect(pickableElement(document, true, mount.querySelector("p")!)).toBe(true);
  });

  test("the pickers refuse an element that covers the application's visible area; a drop target need not", () => {
    const mount = project();
    mount.innerHTML =
      "<div id=shell><header>Bar</header><nav>Links</nav><main><div id=page><section>Card</section></div></main></div>";
    const box = (element: Element, left: number, top: number, width: number, height: number) => {
      element.getBoundingClientRect = () => new DOMRect(left, top, width, height);
    };
    const at = (selector: string) => mount.querySelector(selector)!;
    // A 1000 x 800 window; the application starts 400 px in (Helm pinned beside it) and scrolls.
    const [innerWidth, innerHeight] = [window.innerWidth, window.innerHeight];
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    box(mount, 400, 0, 600, 800);
    box(at("#shell"), 400, 0, 600, 2000);
    box(at("main"), 400, -500, 600, 1800);
    box(at("#page"), 420, 48, 570, 1500);
    box(at("header"), 400, 0, 600, 48);
    box(at("nav"), 400, 48, 200, 752);
    box(at("section"), 420, 100, 300, 200);
    const picks = (selector: string) => pickerSelectable(document, at(selector));
    expect(["#shell", "main", "#page"].map(picks)).toEqual([false, false, false]);
    expect(["header", "nav", "section"].map(picks)).toEqual([true, true, true]);
    // The covering rule is the pickers' own: the element stays a valid page element.
    expect(pickableElement(document, true, at("main"))).toBe(true);
    // Without a laid-out application nothing covers it.
    box(mount, 0, 0, 0, 0);
    expect(picks("main")).toBe(true);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: innerWidth });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: innerHeight });
  });
});

describe("Send-time page context", () => {
  test("captures this document's route, title and text; Helm and chats are not part of the page", () => {
    history.replaceState(null, "", "/tasks?status=open#today");
    document.title = "Tasks";
    const shell = document.createElement("aside");
    shell.setAttribute("data-helm-shell", "");
    shell.innerHTML = "<div data-helm><p>Helm transcript</p></div>";
    document.body.append(shell);
    const mount = project();
    mount.innerHTML =
      '<h1>Open tasks</h1><input value="private"><section data-chat><p>Chat transcript</p></section>';
    const page = capturePageContext(document, true, [], true);
    if (page.kind !== "page") throw new Error(`no page: ${JSON.stringify(page)}`);
    expect(decodePageContextV1(JSON.parse(JSON.stringify(page.snapshot)))).toEqual(page.snapshot);
    expect(page.snapshot).toMatchObject({
      route: "/tasks?status=open#today",
      title: "Tasks",
      tracking: true,
      selections: [],
      elements: [
        {
          resolution: { kind: "unavailable", reason: "unregistered-node" },
          text: "Open tasks",
          inViewport: false,
        },
      ],
      // The input renders no text yet is unobserved output: it counts as well.
      incomplete: [{ reason: "unregistered-node", count: 2 }],
    });
    expect(JSON.stringify(page.snapshot)).not.toMatch(/Helm transcript|Chat transcript|private/u);
  });

  test("is absent without a page, carries picks alone with automatic context off, and fails without an application", () => {
    expect(capturePageContext(document, false, [], true)).toEqual({ kind: "none" });
    expect(capturePageContext(document, true, [], false)).toEqual({ kind: "none" });
    expect(capturePageContext(document, true, [], true)).toEqual({
      kind: "unavailable",
      reason: "no project application is running",
    });
    // Without a running application (an exported app, a page before its application ran) the chat offers neither.
    expect(pageAvailability(document)).toEqual({
      kind: "unavailable",
      reason: NO_APPLICATION_REASON,
    });
    expect(pageAvailability(undefined)).toEqual({
      kind: "unavailable",
      reason: NO_APPLICATION_REASON,
    });
    const mount = project();
    expect(pageAvailability(document)).toEqual({ kind: "available", tracking: true });
    mount.innerHTML = "<p>Orders</p><p>Other</p>";
    const pick = captureElementContext(document, url, true, mount.querySelector("p")!)!;
    const picked = capturePageContext(document, true, [pick], false);
    expect(picked).toMatchObject({
      kind: "page",
      snapshot: {
        elements: [],
        instances: [],
        bases: [],
        selections: [
          { resolution: { kind: "unavailable", reason: "unregistered-node" }, text: "Orders" },
        ],
      },
    });
  });

  test("a page with runtime tracking off is page-context-free, not a failure", () => {
    const tracking = slot[PAGE];
    delete slot[PAGE];
    try {
      documentPageObservationOff();
      const mount = project();
      mount.innerHTML = "<p>Orders</p>";
      expect(capturePageContext(document, true, [], true)).toMatchObject({
        kind: "page",
        snapshot: { tracking: false, bases: [], instances: [], elements: [], incomplete: [] },
      });
      // The chat offers page context (route and title) but no picks: a pick would carry no source.
      expect(pageAvailability(document)).toEqual({ kind: "available", tracking: false });
      // An observation of that page is the address and the title too: no targets, no handles.
      mount.innerHTML = "<p>Orders</p><button>Save</button>";
      const observed = capturePageContext(document, true, [], true, true);
      expect(observed).toMatchObject({
        kind: "page",
        snapshot: { tracking: false, elements: [], targets: [], incomplete: [] },
      });
      expect((observed as { handles?: ReadonlyMap<number, Element> }).handles?.size).toBe(0);
    } finally {
      slot[PAGE] = tracking;
    }
  });
});

describe("an observation's capture", () => {
  let stub: StubPage;
  beforeEach(() => {
    stub = installStubPage();
  });
  afterEach(() => {
    stub.restore();
  });

  test("lists the page's targets joined to their element rows, with their elements by handle; a send's capture lists none", () => {
    const mount = project();
    const page = infoCardPage(stub, mount);
    const form = document.createElement("form");
    form.innerHTML =
      '<input aria-label="Display name"><input type="password" aria-label="Password">' +
      "<section data-chat><button>Send</button></section>";
    const [name, password] = [...form.querySelectorAll("input")];
    name!.value = "Ada";
    password!.value = "hunter2";
    mount.append(form);

    const observed = capturePageContext(document, true, [], true, true);
    if (observed.kind !== "page") throw new Error(`no page: ${JSON.stringify(observed)}`);
    const { snapshot, handles } = observed;
    expect(decodePageContextV1(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
    // The catalog Button resolves to its use, as its row does: one site for both.
    const row = snapshot.elements.find((element) => element.text === "Save")!.resolution;
    if (row.kind !== "exact") throw new Error("the Save row is not exact");
    expect(snapshot.targets).toEqual([
      { t: 1, role: "button", name: "Save", source: [row.occurrence, row.path] },
      // A field's value reaches an observation; a secret-like field's only as filled.
      { t: 2, role: "textbox", name: "Display name", value: "Ada" },
      { t: 3, role: "textbox", name: "Password", type: "password", filled: true },
    ]);
    expect(JSON.stringify(snapshot)).not.toMatch(/hunter2|Send/u);
    expect([...handles!]).toEqual([
      [1, page.button],
      [2, name],
      [3, password],
    ]);

    // The same page at Send: no targets, no handle map, no value.
    const sent = capturePageContext(document, true, [], true);
    if (sent.kind !== "page") throw new Error(`no page: ${JSON.stringify(sent)}`);
    expect(sent.snapshot.targets).toEqual([]);
    expect(sent).not.toHaveProperty("handles");
    expect(JSON.stringify(sent.snapshot)).not.toMatch(/Ada|hunter2/u);
  });
});

describe("source-aware picks", () => {
  let stub: StubPage;
  beforeEach(() => {
    stub = installStubPage();
  });
  afterEach(() => {
    stub.restore();
  });

  test("labels name each link from the roster; the evidence tells the Orders use from the Customers use", () => {
    const mount = project();
    const page = infoCardPage(stub, mount);
    expect(pickLabel(page.orders)).toBe('heading "Orders"');
    const orders = captureElementContext(document, url, true, page.orders)!;
    const customers = captureElementContext(document, url, true, page.customers)!;
    expect(orders.links).toEqual([
      { role: "element", label: "<h3> in InfoCard", owner: { kind: "project" } },
      { role: "use", label: "InfoCard use in App", owner: { kind: "project" } },
    ]);
    // Not proven InfoCard's root: the chip names the element.
    expect(orders.label).toBe("heading");
    expect(orders.selection).toEqual({
      resolution: exact(page.heading, path(page.ordersUse)),
      text: "Orders",
      part: null,
    });
    expect(customers.selection).toEqual({
      resolution: exact(page.heading, path(page.customersUse)),
      text: "Customers",
      part: null,
    });
    expect(pickSummary(orders)).toMatchObject({
      tag: "h3",
      text: "Orders",
      location: "<h3> in InfoCard",
    });
    // Package output's root is named by its use, an inner part by what it is.
    expect(pickLabel(page.button)).toBe('Button "Save"');
    expect(pickLabel(page.button.firstElementChild!)).toBe('text "Save"');
    expect(captureElementContext(document, url, true, page.button.firstElementChild!)!.label).toBe(
      "text",
    );
    stub.head(page.buttonUse, {
      kind: "package",
      name: "Panel",
      members: ["Body"],
      specifier: "@acme/ui",
    });
    expect(pickLabel(page.button)).toBe('Panel.Body "Save"');
    // A use the running record no longer holds names nothing: the element's word stands.
    stub.head(page.buttonUse, undefined as never);
    expect(pickLabel(page.button)).toBe('button "Save"');
  });

  test("a plain element is named by its role or tag, with the start of its text on hover", () => {
    const mount = project();
    infoCardPage(stub, mount);
    const named = (html: string): string => {
      const host = document.createElement("div");
      host.innerHTML = html;
      mount.append(host);
      return pickLabel(host.firstElementChild!);
    };
    expect(named("<h1>Your recipes</h1>")).toBe('heading "Your recipes"');
    expect(named("<p></p>")).toBe("text");
    expect(named('<div role="heading">Orders</div>')).toBe('heading "Orders"');
    expect(named('<a role="presentation">Home</a>')).toBe('link "Home"');
    expect(named('<input type="checkbox">')).toBe("checkbox");
    expect(named('<input value="secret">')).toBe("field");
    expect(named("<div></div>")).toBe("element");
    expect(named(`<p>${"a".repeat(40)}</p>`)).toBe(`text "${"a".repeat(40)}"`);
    expect(named(`<p>${"a".repeat(41)}</p>`)).toBe(`text "${"a".repeat(40)}…"`);
    expect(named(`<div><p>${"a".repeat(40)}</p><p>more</p></div>`)).toBe(
      `element "${"a".repeat(40)}…"`,
    );
  });

  test("a project component names its single root only, never what it holds or wraps", () => {
    const mount = project();
    const page = infoCardPage(stub, mount);
    type Exact = Extract<ObservationResolutionV1, { readonly kind: "exact" }>;
    const instance = {} as RenderedInstanceV1;
    const own = (siteId: string, ...uses: SourceOccurrenceV1[]): Exact => ({
      kind: "exact",
      occurrence: occurrence("intrinsic", PROJECT, "src/info-card.tsx", "InfoCard", siteId),
      instance,
      uses: path(...uses),
    });
    const name = (element: Element): string =>
      captureElementContext(document, url, true, element)!.label;
    const card = page.orders.parentElement!;
    stub.resolveAs(card, own("s1", page.ordersUse));
    stub.resolveAs(page.orders, own("s3", page.ordersUse));
    expect(name(card)).toBe("InfoCard");
    expect(name(page.orders)).toBe("heading");
    // Its innermost use is a wrapper's (`<Router>`, `<Card>`): the wrapper does not name it.
    const router = occurrence("component-use", PROJECT, "src/app.tsx", "App", "s7");
    stub.head(router, {
      kind: "package",
      name: "Router",
      members: [],
      specifier: "@solidjs/router",
    });
    stub.resolveAs(card, own("s1", router));
    expect(name(card)).toBe("element");
    // A fragment's two roots: neither is the component.
    stub.resolveAs(card, own("s1", page.ordersUse));
    const beside = card.nextElementSibling!;
    stub.resolveAs(beside, own("s2", page.ordersUse));
    expect(name(card)).toBe("element");
    // Roots apart, with another component's output between them.
    const nav = occurrence("component-use", PROJECT, "src/info-card.tsx", "InfoCard", "s8");
    const inNav: Exact = {
      kind: "exact",
      occurrence: occurrence("intrinsic", PROJECT, "src/nav.tsx", "Nav", "s1"),
      instance: {} as RenderedInstanceV1,
      uses: path(nav, page.ordersUse),
    };
    stub.resolveAs(beside, inNav);
    expect(name(card)).toBe("element");
    // A passed child beside it: InfoCard's use placed both.
    stub.resolveAs(beside, {
      ...inNav,
      occurrence: occurrence("intrinsic", PROJECT, "src/app.tsx", "App", "s9"),
      uses: path(page.ordersUse),
    });
    expect(name(card)).toBe("element");
    // Another row's InfoCard (one use in a list) is not this one's output.
    stub.resolveAs(beside, { ...own("s1", page.ordersUse), instance: {} as RenderedInstanceV1 });
    expect(name(card)).toBe("InfoCard");
    // Created in InfoCard's body, shown inside a project wrapper it uses.
    stub.resolveAs(card, inNav);
    expect(name(page.orders)).toBe("heading");
  });

  test("registered portal content is selectable; Helm, its tools' portals and unregistered content are not", () => {
    const mount = project();
    const page = infoCardPage(stub, mount);
    const portal = document.createElement("div");
    portal.textContent = "Dialog";
    document.body.append(portal);
    stub.resolveAs(
      portal,
      exact(occurrence("intrinsic", PROJECT, "src/app.tsx", "App", "s9"), path(page.toolbarUse)),
    );
    expect(pickableElement(document, true, portal)).toBe(true);
    const portalPick = captureElementContext(document, url, true, portal)!;
    expect(portalPick.selection.text).toBe("Dialog");
    // The popover closes: its pick is not rendered, but its source still runs, so it is sent as is.
    portal.remove();
    expect(pickState(stub.page, portalPick)).toEqual({ kind: "not-rendered" });
    // A program's portal: selectable when the program is mounted in the application.
    const shell = document.createElement("aside");
    shell.setAttribute("data-helm-shell", "");
    const tool = document.createElement("section");
    shell.append(tool);
    document.body.append(shell);
    const programPortal = document.createElement("div");
    document.body.append(programPortal);
    stub.resolveAs(
      programPortal,
      exact(occurrence("intrinsic", PROGRAM, "karst-programs/demo/Main.tsx", "Main", "s1"), path()),
    );
    stub.mount(PROGRAM, { programId: "demo", container: tool });
    expect(pickableElement(document, true, programPortal)).toBe(false);
    const host = document.createElement("section");
    mount.append(host);
    stub.mount(PROGRAM, { programId: "demo", container: host });
    expect(pickableElement(document, true, programPortal)).toBe(true);
    const inHelm = document.createElement("p");
    tool.append(inHelm);
    stub.resolveAs(
      inHelm,
      exact(occurrence("intrinsic", PROJECT, "src/app.tsx", "App", "s9"), path()),
    );
    expect(pickableElement(document, true, inHelm)).toBe(false);
    const toast = document.createElement("div");
    document.body.append(toast);
    expect(pickableElement(document, true, toast)).toBe(false);
    expect(pickableElement(document, false, page.orders)).toBe(false);
    // A chat inside the application is never picked, even where the project renders it.
    const chat = document.createElement("section");
    chat.setAttribute("data-chat", "");
    const message = document.createElement("p");
    chat.append(message);
    mount.append(chat);
    stub.resolveAs(
      message,
      exact(occurrence("intrinsic", PROJECT, "src/app.tsx", "App", "s9"), path()),
    );
    expect(pickableElement(document, true, message)).toBe(false);
    expect(captureElementContext(document, url, true, message)).toBeNull();
  });

  test("a part inside package output resolves to its use and goes with its whole chain", () => {
    const page = infoCardPage(stub, project());
    // The catalog Button's root is the use itself; its inner span is a part of that rendering.
    expect(captureElementContext(document, url, true, page.button)!.selection.part).toBeNull();
    const pick = captureElementContext(document, url, true, page.button.firstElementChild!)!;
    expect(pick.selection).toMatchObject({ text: "Save", part: "span" });
    expect(pick.selection.resolution).toEqual(exact(page.buttonUse, path(page.toolbarUse)));
    expect(pick.links.map((link) => link.label)).toEqual([
      "Button (catalog) use in Toolbar",
      "Toolbar use in App",
    ]);
  });

  test("a pick with no link in the chat's basis says so as KST_PAGE_SELECTION_OUTSIDE_CHAT does; a mixed chain says nothing to either chat", () => {
    const mount = project();
    infoCardPage(stub, mount);
    const host = document.createElement("section");
    mount.append(host);
    stub.mount(PROGRAM, { programId: "demo", container: host });
    const programHeading = document.createElement("h3");
    programHeading.textContent = "Tool";
    host.append(programHeading);
    stub.resolveAs(
      programHeading,
      exact(occurrence("intrinsic", PROGRAM, "karst-programs/demo/Main.tsx", "Main", "s1"), path()),
    );
    const program = captureElementContext(document, url, true, programHeading)!;
    expect(program.links.map((link) => link.label)).toEqual(["element s1 in Main [program demo]"]);
    expect(program.label).toBe("heading");
    expect(pickOwnerNotice(program, { kind: "project" })).toBe(
      "KST_PAGE_SELECTION_OUTSIDE_CHAT: The selected element belongs to program demo; edit it from that program's chat.",
    );
    expect(pickOwnerNotice(program, { kind: "program", programId: "demo" })).toBeNull();
    expect(pickOwnerNotice(program, undefined)).toBeNull();

    // A project `<h3>` rendered by a program `<InfoCard>` use: each chat writes one of its links.
    const mixed = document.createElement("h3");
    host.append(mixed);
    const infoCardUse = occurrence(
      "component-use",
      PROGRAM,
      "karst-programs/demo/Main.tsx",
      "Main",
      "s2",
    );
    stub.resolveAs(
      mixed,
      exact(
        occurrence("intrinsic", PROJECT, "src/info-card.tsx", "InfoCard", "s3"),
        path(infoCardUse),
      ),
    );
    stub.head(occurrence("intrinsic", PROJECT, "src/info-card.tsx", "InfoCard", "s3"), {
      kind: "intrinsic",
      tag: "h3",
    });
    const pick = captureElementContext(document, url, true, mixed)!;
    expect(pick.links.map((link) => link.label)).toEqual([
      "<h3> in InfoCard [project]",
      "use s2 in Main [program demo]",
    ]);
    expect(pickOwnerNotice(pick, { kind: "program", programId: "demo" })).toBeNull();
    expect(pickOwnerNotice(pick, { kind: "project" })).toBeNull();
    expect(pickOwnerNotice(pick, { kind: "program", programId: "other" })).toBe(
      "KST_PAGE_SELECTION_OUTSIDE_CHAT: The selected element belongs to the project, not this program; edit it from the project chat.",
    );
    expect(
      chatWriteBasis(
        {
          sessions: [
            {
              id: "c1",
              preview: "",
              created: null,
              modified: null,
              active: true,
              persisted: true,
              policy: { refusedCommands: [] },
              owner: { kind: "program", programId: "demo" },
            },
          ],
        },
        "c1",
      ),
    ).toEqual({ kind: "program", programId: "demo" });
    expect(chatWriteBasis({ sessions: [] }, "c1")).toEqual({ kind: "project" });
  });

  test("a pick goes stale when its node renders other source or its basis stops running, and is never re-pointed", () => {
    const mount = project();
    const page = infoCardPage(stub, mount);
    const pick = captureElementContext(document, url, true, page.orders)!;
    const sent = pick.selection;
    expect(pickState(stub.page, pick)).toEqual({ kind: "live", node: page.orders });
    // The retained node now renders a successor's source: stale, not re-resolved.
    stub.resolveAs(
      page.orders,
      exact({ ...page.heading, basis: SUCCESSOR }, path({ ...page.ordersUse, basis: SUCCESSOR })),
    );
    expect(pickState(stub.page, pick)).toEqual({ kind: "stale" });
    expect(pick.selection).toBe(sent);
    stub.resolveAs(page.orders, exact(page.heading, path(page.ordersUse)));
    expect(pickState(stub.page, pick).kind).toBe("live");
    // Removed while its release still runs (a closed branch): not rendered, still current.
    page.orders.remove();
    expect(pickState(stub.page, pick)).toEqual({ kind: "not-rendered" });
    // The release it was picked in stops running: stale; the Customers card is not taken for it.
    stub.setBases([SUCCESSOR]);
    expect(pickState(stub.page, pick)).toEqual({ kind: "stale" });
    stub.setBases([PROJECT]);
    // A pick without source only follows whether it is rendered; a stored one is the host's to judge.
    const plain = document.createElement("p");
    plain.textContent = "Note";
    mount.append(plain);
    const unsourced = captureElementContext(document, url, true, plain)!;
    plain.remove();
    expect(pickState(stub.page, unsourced)).toEqual({ kind: "not-rendered" });
    expect(pickState(stub.page, JSON.parse(JSON.stringify(pick)) as typeof pick)).toEqual({
      kind: "detached",
    });
  });
});
