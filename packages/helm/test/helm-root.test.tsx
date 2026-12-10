// @vitest-environment jsdom
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ClientOnlyAfterHydration } from "../../client-runtime/src/image/client-only";
import {
  beginDocumentHydration,
  endDocumentHydration,
} from "../../client-runtime/src/image/document-hydration";
import {
  createConversationsChannel,
  helmPageChannel,
  setHelmPageChannel,
} from "@karst/chat/binding";
import {
  HelmRoot,
  createHelmRoot,
  createConversationSelection,
  mountEmbeddedHelmPanel,
  setHelmPageSelection,
} from "../src/panel";
import { fakeHelmServer, type FakeHelmServer } from "../../chat/test/helpers/fake-helm-server";

let dispose: (() => void) | undefined;
let server: FakeHelmServer;

beforeEach(() => {
  sessionStorage.clear();
  server = fakeHelmServer();
  setHelmPageChannel(
    createConversationsChannel({
      fetch: server.fetch,
      clientId: () => "pbc1_0123456789abcdef0123456789abcdef",
    }),
  );
  setHelmPageSelection(createConversationSelection("c1"));
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  setHelmPageChannel(undefined);
  setHelmPageSelection(undefined);
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-helm-withheld");
  vi.unstubAllGlobals();
});

/** The project shell's page: `<main>` holds the ordinary project mount. */
function projectPage(): { main: HTMLElement; mount: HTMLElement } {
  const main = document.createElement("main");
  main.setAttribute("data-project-application", "");
  // The shell marks the release that runs in its container.
  main.setAttribute("data-project-version", "v1");
  const mount = document.createElement("div");
  main.append(mount);
  document.body.append(main);
  return { main, mount };
}

/** The embedded panel loads in the task after the application's first paint, then renders. */
async function painted(): Promise<void> {
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
  await import("../src/panel/helm-panel");
  await new Promise((resolve) => setTimeout(resolve));
  flush();
}

function panel(): HTMLElement {
  const element = document.querySelector<HTMLElement>("[data-helm-panel]");
  if (element === null) throw new Error("helm panel is not mounted");
  return element;
}

describe("a document that withholds Helm", () => {
  /** Requests by either route to the network: the page channel's fake, and the global fetch. */
  function recordedRequests(): () => number {
    const pageFetch = vi.fn(server.fetch);
    const globalFetch = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal("fetch", globalFetch);
    setHelmPageChannel(
      createConversationsChannel({
        fetch: pageFetch,
        clientId: () => "pbc1_0123456789abcdef0123456789abcdef",
      }),
    );
    return () => pageFetch.mock.calls.length + globalFetch.mock.calls.length;
  }

  test("the generated root renders the application with no panel, element or request", async () => {
    const requests = recordedRequests();
    document.documentElement.setAttribute("data-helm-withheld", "");
    const { mount } = projectPage();
    const Root = createHelmRoot(() => <p>the app</p>, undefined, ClientOnlyAfterHydration);
    dispose = render(() => <Root />, mount);
    flush();
    await painted();
    await painted();
    expect(mount.textContent).toBe("the app");
    expect(document.querySelector("[data-helm]")).toBeNull();
    expect(document.querySelector("[data-helm-panel]")).toBeNull();
    expect(requests()).toBe(0);
  });

  test("an island's mount adds no panel, element or request, and disposes", async () => {
    const requests = recordedRequests();
    document.documentElement.setAttribute("data-helm-withheld", "");
    projectPage();
    const disposeIsland = mountEmbeddedHelmPanel(document);
    flush();
    await painted();
    await painted();
    expect(document.querySelector("[data-helm]")).toBeNull();
    expect(document.querySelector("[data-helm-panel]")).toBeNull();
    expect(requests()).toBe(0);
    disposeIsland();
  });

  test("is what stops them: without the mark both mount the panel and open its channel", async () => {
    const requests = recordedRequests();
    const { mount } = projectPage();
    const Root = createHelmRoot(() => <p>the app</p>, undefined, ClientOnlyAfterHydration);
    dispose = render(() => <Root />, mount);
    flush();
    await painted();
    expect(panel().isConnected).toBe(true);
    await vi.waitFor(() => expect(requests()).toBeGreaterThan(0));
    dispose();
    dispose = undefined;
    document.body.replaceChildren();
    projectPage();
    const disposeIsland = mountEmbeddedHelmPanel(document);
    flush();
    await painted();
    expect(panel().isConnected).toBe(true);
    disposeIsland();
  });
});

describe("HelmRoot", () => {
  test("contains a throwing project component and keeps the panel mounted", async () => {
    const { mount } = projectPage();
    const [broken, setBroken] = createSignal(false);
    function Project() {
      return (
        <p>
          {(() => {
            if (broken()) throw new Error("project exploded");
            return "healthy";
          })()}
        </p>
      );
    }
    dispose = render(
      () => <HelmRoot clientOnly={ClientOnlyAfterHydration} entry={Project} />,
      mount,
    );
    flush();
    await painted();
    expect(mount.textContent).toBe("healthy");
    setBroken(true);
    flush();
    const failure = mount.querySelector("[data-project-failure]");
    expect(failure?.getAttribute("role")).toBe("alert");
    expect(failure?.textContent).toContain("project exploded");
    expect(panel().isConnected).toBe(true);
  });

  test("contains a project component that throws during its first render", async () => {
    const { mount } = projectPage();
    dispose = render(
      () => (
        <HelmRoot
          clientOnly={ClientOnlyAfterHydration}
          entry={() => {
            throw new Error("first render");
          }}
        />
      ),
      mount,
    );
    flush();
    await painted();
    expect(mount.querySelector("[data-project-failure]")?.textContent).toContain("first render");
    expect(panel().isConnected).toBe(true);
  });

  test("rethrows a render error while the fault port refuses it", () => {
    const { mount } = projectPage();
    const seen: unknown[] = [];
    const fault = (error: unknown) => (seen.push(error), false);
    expect(() => {
      dispose = render(
        () => (
          <HelmRoot
            clientOnly={ClientOnlyAfterHydration}
            entry={() => {
              throw new Error("mounting");
            }}
            fault={fault}
          />
        ),
        mount,
      );
      flush();
    }).toThrow("mounting");
    expect(seen).toHaveLength(1);
    expect(mount.querySelector("[data-project-failure]")).toBeNull();
  });

  test("hands each contained error to the fault port once", async () => {
    const { mount } = projectPage();
    const [broken, setBroken] = createSignal(false);
    const thrown = new Error("after mount");
    const seen: unknown[] = [];
    const Root = createHelmRoot(
      () => (
        <p>
          {(() => {
            if (broken()) throw thrown;
            return "healthy";
          })()}
        </p>
      ),
      (error) => (seen.push(error), true),
      ClientOnlyAfterHydration,
    );
    dispose = render(() => <Root />, mount);
    flush();
    await painted();
    setBroken(true);
    flush();
    expect(mount.querySelector("[data-project-failure]")?.textContent).toContain("after mount");
    expect(panel().isConnected).toBe(true);
    expect(seen).toEqual([thrown]);
  });

  test.each([
    ["KST_DATABASE_EXECUTION_FAILED", "KST_DATABASE_EXECUTION_FAILED"],
    ["database unavailable", "KST_DATABASE_EXECUTION_FAILED: database unavailable"],
    [
      "KST_DATABASE_EXECUTION_FAILED: database unavailable",
      "KST_DATABASE_EXECUTION_FAILED: database unavailable",
    ],
  ])(
    "shows the code and message of a contained structured query fault: %s",
    async (message, expected) => {
      const { mount } = projectPage();
      const [broken, setBroken] = createSignal(false);
      const thrown = {
        ok: false,
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system",
        message,
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "translate",
            reason: "vehicle-failure",
          },
        },
      };
      const seen: unknown[] = [];
      const Root = createHelmRoot(
        () => (
          <p>
            {(() => {
              if (broken()) throw thrown;
              return "healthy";
            })()}
          </p>
        ),
        (error) => (seen.push(error), true),
        ClientOnlyAfterHydration,
      );
      dispose = render(() => <Root />, mount);
      flush();
      await painted();
      setBroken(true);
      flush();
      expect(mount.querySelector("[data-project-failure] pre")?.textContent).toBe(expected);
      expect(panel().isConnected).toBe(true);
      expect(seen).toEqual([thrown]);
    },
  );

  test("does not dump unknown objects or invoke diagnostic field getters", () => {
    const { mount } = projectPage();
    const code = vi.fn(() => "KST_DATABASE_EXECUTION_FAILED");
    const thrown = {
      get code() {
        return code();
      },
      fault: "system",
      message: "private detail",
      secret: "hidden",
    };
    dispose = render(
      () => (
        <HelmRoot
          clientOnly={ClientOnlyAfterHydration}
          entry={() => {
            throw thrown;
          }}
        />
      ),
      mount,
    );
    flush();
    expect(mount.querySelector("[data-project-failure] pre")?.textContent).toBe("[object Object]");
    expect(code).not.toHaveBeenCalled();
  });

  test("delegated click handlers run inside the portalled panel", async () => {
    const { mount } = projectPage();
    const Root = createHelmRoot(() => <h1>Project</h1>, undefined, ClientOnlyAfterHydration);
    dispose = render(() => <Root />, mount);
    flush();
    await painted();
    const hide = panel().querySelector<HTMLButtonElement>("[data-helm-action='hide']");
    expect(hide?.getAttribute("aria-expanded")).toBe("true");
    hide!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flush();
    expect(panel().getAttribute("data-state")).toBe("closed");
    expect(panel().querySelector("textarea")).toBeNull();
    const show = panel().querySelector<HTMLButtonElement>("button");
    expect(show?.getAttribute("aria-expanded")).toBe("false");
    show!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flush();
    expect(panel().getAttribute("data-state")).toBe("open");
  });

  test("a remounted root reuses the page channel and its single event stream", async () => {
    const { mount } = projectPage();
    const Root = createHelmRoot(() => <h1>Project</h1>, undefined, ClientOnlyAfterHydration);
    const channel = helmPageChannel();
    dispose = render(() => <Root />, mount);
    flush();
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    dispose();
    dispose = render(() => <Root />, mount);
    flush();
    await painted();
    expect(helmPageChannel()).toBe(channel);
    expect(server.streams).toHaveLength(1);
    expect(server.stream().aborted).toBe(false);
    expect(document.querySelectorAll("[data-helm-panel]")).toHaveLength(1);
  });

  test("while the document hydrates the panel's place is empty; the panel mounts once hydration ended", async () => {
    const { mount } = projectPage();
    beginDocumentHydration();
    const Root = createHelmRoot(() => <h1>Project</h1>, undefined, ClientOnlyAfterHydration);
    dispose = render(() => <Root />, mount);
    flush();
    expect(mount.querySelector("h1")?.textContent).toBe("Project");
    // No placeholder markup and no portal target before hydration ended.
    expect(mount.innerHTML).toBe("<h1>Project</h1>");
    expect(document.querySelector("[data-helm]")).toBeNull();
    endDocumentHydration(true);
    await vi.waitFor(() => {
      flush();
      expect(document.querySelector("[data-helm]")?.contains(panel())).toBe(true);
    });
    expect(mount.contains(panel())).toBe(false);
  });

  test("a failed hydration keeps the empty placeholder", async () => {
    const { mount } = projectPage();
    beginDocumentHydration();
    const Root = createHelmRoot(() => <h1>Project</h1>, undefined, ClientOnlyAfterHydration);
    dispose = render(() => <Root />, mount);
    flush();
    endDocumentHydration(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
    expect(document.querySelector("[data-helm-panel]")).toBeNull();
    expect(mount.querySelector("h1")?.textContent).toBe("Project");
  });

  test("a client-rendered document mounts the panel after the application's first paint", async () => {
    const { mount } = projectPage();
    const Root = createHelmRoot(() => <h1>Project</h1>, undefined, ClientOnlyAfterHydration);
    dispose = render(() => <Root />, mount);
    flush();
    expect(mount.querySelector("h1")?.textContent).toBe("Project");
    expect(document.querySelector("[data-helm-panel]")).toBeNull();
    await painted();
    expect(panel().isConnected).toBe(true);
  });
});
