// @vitest-environment jsdom
/**
 * Where the stream indicator points for a focus: the innermost rendered site of `focus.site`,
 * else the focus file's outermost rendered element, else nothing. The sites each element renders
 * for are scripted here as `PageObservationRuntime.sitesOf` answers them.
 */
import type { AuthoredSiteRef } from "@karst/atlas";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { previewIndicatorTargetV1 } from "../src/preview-indicator";
import type { PreviewFocusV1 } from "../src/preview-focus";

const PATH = "src/routes/index.tsx";
const site = (localName: string, siteId: string, modulePath = PATH): AuthoredSiteRef => ({
  container: { kind: "declaration", declaration: { scope: "module", modulePath, localName } },
  siteId,
});

let mount: HTMLElement;
const sites = new Map<Node, readonly AuthoredSiteRef[]>();
const sitesOf = (node: Node) => sites.get(node) ?? [];
const originalRects = Element.prototype.getClientRects;

beforeEach(() => {
  mount = document.createElement("div");
  document.body.append(mount);
  // jsdom lays nothing out: an element has a box unless it is `hidden`.
  Element.prototype.getClientRects = function (this: Element) {
    return (this.closest("[hidden]") === null ? [{}] : []) as unknown as DOMRectList;
  };
});
afterEach(() => {
  Element.prototype.getClientRects = originalRects;
  sites.clear();
  document.body.replaceChildren();
});

/** `<main>` (Home s0) holding `<h1>` (s1) and a `<Card>` use (s2) whose `<div>` is Card's s0. */
function home() {
  mount.innerHTML = '<nav></nav><main><h1></h1><div class="card"></div></main>';
  const [nav, main, h1, card] = ["nav", "main", "h1", ".card"].map((selector) =>
    mount.querySelector(selector)!,
  );
  sites.set(nav!, [site("App", "s3", "src/app.tsx")]);
  sites.set(main!, [site("Home", "s0")]);
  sites.set(h1!, [site("Home", "s1")]);
  sites.set(card!, [site("Card", "s0", "src/card.tsx"), site("Home", "s2")]);
  return { main: main!, h1: h1!, card: card! };
}
const focus = (ids?: readonly string[]): PreviewFocusV1 => ({
  kind: "route",
  address: "/",
  path: PATH,
  ...(ids === undefined ? {} : { site: { component: "Home", ids } }),
});

describe("the stream indicator's target", () => {
  it("is the site's element, a component use's first element included, labelled with the component", () => {
    const { h1, card } = home();
    expect(previewIndicatorTargetV1(sitesOf, mount, focus(["s1", "s0"]))).toEqual({
      element: h1,
      label: `Writing Home · ${PATH}`,
      site: true,
    });
    expect(previewIndicatorTargetV1(sitesOf, mount, focus(["s2", "s0"]))?.element).toBe(card);
  });

  it("is the nearest rendered enclosing site when the site renders nothing or is hidden", () => {
    const { main, h1 } = home();
    // s4: inside a closed Show, not in the DOM.
    expect(previewIndicatorTargetV1(sitesOf, mount, focus(["s4", "s0"]))).toMatchObject({
      element: main,
      site: true,
    });
    h1.setAttribute("hidden", "");
    expect(previewIndicatorTargetV1(sitesOf, mount, focus(["s1", "s0"]))?.element).toBe(main);
  });

  it("is the focus file's outermost element without a site or a rendered one, and nothing off the page", () => {
    const { main } = home();
    expect(previewIndicatorTargetV1(sitesOf, mount, focus())).toEqual({
      element: main,
      label: `Writing Home · ${PATH}`,
      site: false,
    });
    expect(previewIndicatorTargetV1(sitesOf, mount, focus(["s9"]))).toMatchObject({
      element: main,
      site: false,
    });
    // The tooltip names the component being written, not the one the mark fell back to.
    expect(
      previewIndicatorTargetV1(sitesOf, mount, {
        ...focus(),
        site: { component: "Übersicht", ids: ["s0"] },
      }),
    ).toEqual({ element: main, label: `Writing Übersicht · ${PATH}`, site: false });
    expect(
      previewIndicatorTargetV1(sitesOf, mount, { ...focus(), path: "src/routes/about.tsx" }),
    ).toBeUndefined();
  });
});
