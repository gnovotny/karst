// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  createPageBridge,
  createPageRouteSync,
  parseEditorMessage,
  type EditorMessage,
} from "../../web/bridge.js";

const CLIENT = `pbc1_${"a".repeat(32)}`;
const ORIGIN = "http://preview.test";

describe("karstbox tab route synchronization", () => {
  it("passes the tab path/query/hash into the iframe and mirrors guest routes without adding history", () => {
    window.history.replaceState(null, "", "/projects/one?filter=a%20b#detail");
    const post = vi.fn();
    const routes = createPageRouteSync({ window, bridge: { post } as never });
    expect(routes.previewUrl(ORIGIN)).toBe(ORIGIN + "/projects/one?filter=a%20b#detail");
    const length = window.history.length;
    routes.onRoute({ action: "route", path: "/projects/two?filter=c#other" });
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      "/projects/two?filter=c#other",
    );
    expect(window.history.length).toBe(length);
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(post).toHaveBeenLastCalledWith({
      action: "navigate",
      path: "/projects/two?filter=c#other",
    });
    routes.dispose();
  });

  it("moves the address home without adding history, so the next frame opens at `/`", () => {
    window.history.replaceState(null, "", "/prices?sort=up#top");
    const routes = createPageRouteSync({ window, bridge: { post: vi.fn() } as never });
    const length = window.history.length;
    routes.home();
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/");
    expect(window.history.length).toBe(length);
    expect(routes.previewUrl(ORIGIN)).toBe(ORIGIN + "/");
    routes.dispose();
  });

  it("accepts only guest paths and current-document route messages", () => {
    window.history.replaceState(null, "", "/original");
    let listener: (event: { data: unknown; origin: string; source: unknown }) => void = () => {};
    const target = { postMessage: vi.fn() };
    const routes = createPageRouteSync({ window, bridge: { post: vi.fn() } as never });
    const bridge = createPageBridge({
      window: {
        addEventListener: (_type, next) => {
          listener = next;
        },
        removeEventListener() {},
      },
      frame: () => target,
      previewOrigin: ORIGIN,
      mintGeneration: () => "generation",
      mintHelloToken: () => "load",
      onAction: (message: EditorMessage) => {
        routes.onRoute(message);
      },
    });
    const deliver = (data: unknown, origin = ORIGIN, source: unknown = target) =>
      listener({ data, origin, source });
    const route = {
      type: "host-karstbox",
      action: "route",
      path: "/next?q=one#hash",
      generation: "generation",
      browserClientId: CLIENT,
    };
    bridge.documentLoaded();
    deliver(route);
    expect(window.location.pathname).toBe("/original");
    deliver({
      type: "host-karstbox",
      action: "hello",
      helloToken: "load",
      browserClientId: CLIENT,
    });
    deliver({
      type: "host-karstbox",
      action: "ready",
      generation: "generation",
      browserClientId: CLIENT,
    });
    deliver(route, "http://wrong.test");
    deliver(route, ORIGIN, {});
    deliver({ ...route, generation: "old" });
    expect(window.location.pathname).toBe("/original");
    deliver(route);
    expect(window.location.pathname).toBe("/next");
    bridge.documentLoaded();
    deliver({ ...route, path: "/stale" });
    expect(window.location.pathname).toBe("/next");
    for (const path of [
      "/host/image/entry.js",
      "/host/file",
      "//evil.test/",
      "/x/../web/file",
      "/a\\b",
    ]) {
      expect(parseEditorMessage({ ...route, path })).toBeNull();
    }
    routes.dispose();
    bridge.dispose();
  });
});
