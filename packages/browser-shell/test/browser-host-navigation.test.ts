// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  NATIVE_ROUTER_LEAVE_HOOK_KEY,
  type NativeRouterLeaveHook,
  type UiConfirmedRouteV1,
} from "@karst/atlas";
import { guardDocumentNavigation } from "../src/project-bootstrap";
import {
  createProjectUiNavigation,
  type ProjectUiNavigationMount,
} from "../src/project-ui-navigation";
import type { ProjectBrowserTransport } from "../src/project-browser-transport";

function page() {
  const events = new EventTarget();
  let href = "http://localhost/guest";
  const assign = vi.fn();
  const reload = vi.fn();
  const history = { pushState: vi.fn(), replaceState: vi.fn() };
  const view = {
    document,
    location: {
      get href() {
        return href;
      },
      origin: "http://localhost",
      assign,
      replace: assign,
      reload,
    },
    history,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  } as unknown as Window;
  const click = (path: string): MouseEvent => {
    const anchor = document.createElement("a");
    anchor.href = `http://localhost${path}`;
    const event = new MouseEvent("click", { cancelable: true });
    Object.defineProperty(event, "composedPath", { value: () => [anchor] });
    events.dispatchEvent(event);
    return event;
  };
  const router = () => {
    const hook = (view as unknown as Record<symbol, NativeRouterLeaveHook>)[
      Symbol.for(NATIVE_ROUTER_LEAVE_HOOK_KEY)
    ]!;
    const own = {
      subscribe: vi.fn(),
      confirm: vi.fn((_to: string | number, _options?: { replace?: boolean }) => true),
    };
    const slot = { current: own };
    hook(
      {},
      () => ({ utils: { beforeLeave: slot } }),
      () => own,
    );
    return { guard: slot.current, own };
  };
  return {
    view,
    history,
    assign,
    reload,
    click,
    router,
    traverse(path: string) {
      href = `http://localhost${path}`;
      events.dispatchEvent(new PopStateEvent("popstate"));
    },
  };
}

describe("karstbox host namespace navigation", () => {
  it("takes the document path for host links and native Router intents while CSR guest navigation stays native", () => {
    const p = page();
    const push = p.history.pushState;
    const close = vi.fn();
    const release = guardDocumentNavigation(p.view, {
      lifetime: "host-paths",
      onBeforeNavigation: close,
    });
    try {
      expect(p.history.pushState).toBe(push);
      expect(p.click("/guest/two").defaultPrevented).toBe(false);
      const { guard, own } = p.router();
      expect(guard.confirm("/guest/two")).toBe(true);
      expect(own.confirm).toHaveBeenCalledWith("/guest/two", undefined);
      expect(p.click("/host/supervisor.js").defaultPrevented).toBe(true);
      expect(guard.confirm("/host/image/entry.js", { replace: true })).toBe(false);
      expect(p.assign.mock.calls).toEqual([
        ["http://localhost/host/supervisor.js"],
        ["http://localhost/host/image/entry.js"],
      ]);
      expect(close).toHaveBeenCalledTimes(2);
      p.traverse("/guest/two");
      expect(p.reload).not.toHaveBeenCalled();
      p.traverse("/host/entry.js");
      expect(p.reload).toHaveBeenCalledOnce();
    } finally {
      release();
    }
  });

  it("keeps host refusal after SSR falls back to CSR and gives it precedence over streamability", () => {
    const p = page();
    const push = p.history.pushState;
    const release = guardDocumentNavigation(p.view, {
      lifetime: "document",
      hostPaths: true,
      streamed: () => true,
    });
    expect(p.click("/host/image/entry.js").defaultPrevented).toBe(true);
    release();
    expect(p.history.pushState).toBe(push);
    expect(p.click("/guest/two").defaultPrevented).toBe(false);
    expect(p.router().guard.confirm("/host/entry.js")).toBe(false);
    p.traverse("/host/image-v/entry.js");
    expect(p.reload).toHaveBeenCalledOnce();
  });

  it("refuses streamed host paths before a permissive catch-all asks the host to admit them", () => {
    const navigateUi = vi.fn(() => new Promise<never>(() => undefined));
    const documentNavigate = vi.fn();
    const documentReload = vi.fn();
    const mount = {
      navigation: {
        match: () => [
          { routeId: "catch-all", params: {}, render: "client", search: false, streamable: true },
        ],
      },
    } as unknown as ProjectUiNavigationMount;
    const coordinator = createProjectUiNavigation({
      karstbox: true,
      browserClientId: "client",
      transport: {
        navigateUi,
        receiptUi: vi.fn(),
        openUiFrames: vi.fn(),
      } as unknown as ProjectBrowserTransport,
      mounted: () => mount,
      cursor: () => undefined,
      documentNavigate,
      documentReload,
      halt: vi.fn(),
      recover: vi.fn(),
    });
    coordinator.enable({ url: { pathname: "/guest", search: "" } } as UiConfirmedRouteV1);
    expect(coordinator.streamable(new URL("http://localhost/guest/two"))).toBe(true);
    for (const pathname of [
      "/host/image/entry.js",
      "/host/image-v/entry.js",
      "/host/entry.js",
      "/host/preview/host.html",
    ]) {
      expect(coordinator.streamable(new URL(`http://localhost${pathname}`))).toBe(false);
      expect(
        coordinator.port.intent({
          url: { pathname, search: "" },
          replace: false,
          scroll: true,
          traversal: false,
        }),
      ).toBe("document");
    }
    expect(documentNavigate).toHaveBeenCalledTimes(4);
    expect(navigateUi).not.toHaveBeenCalled();
    expect(
      coordinator.port.intent({
        url: { pathname: "/host/entry.js", search: "" },
        replace: false,
        scroll: true,
        traversal: true,
      }),
    ).toBe("document");
    expect(documentReload).toHaveBeenCalledOnce();
    coordinator.dispose();
  });
});
