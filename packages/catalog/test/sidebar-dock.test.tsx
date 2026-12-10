// @vitest-environment jsdom
// The classes sidebar layouts carry for Helm's resting dock (`--host-helm-dock-rest`): a sidebar's
// surface takes no dock-shortened height and pads its content by the rest height; the page's main
// content keeps the theme's full-height utilities. jsdom has no layout, so these read classes only;
// style-engine's compile test reads the rules they compile to.
import type { JSX } from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { AppNav } from "../src/solid/composite/app-nav";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarInset,
  SidebarProvider,
} from "../src/solid/ui/sidebar";
import { installCatalogDomShims, mount, tick } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;

beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

async function render(fn: () => JSX.Element): Promise<HTMLElement> {
  const m = mount(fn);
  mounted.push(m);
  flush();
  await tick();
  flush();
  return m.host;
}

/** Bottom padding by the dock's rest height; 0 without a shown dock. */
const DOCK_PADDING = "pb-[var(--host-helm-dock-rest,0px)]";

const classes = (element: Element | null): string[] => [...element!.classList];

function layout(variant: "sidebar" | "inset"): () => JSX.Element {
  return () => (
    <SidebarProvider>
      <Sidebar variant={variant}>
        <SidebarContent />
        <SidebarFooter>Light / dark mode</SidebarFooter>
      </Sidebar>
      <SidebarInset>Page</SidebarInset>
    </SidebarProvider>
  );
}

describe("sidebar surfaces and the resting dock", () => {
  test.each(["sidebar", "inset"] as const)(
    "%s: the fixed panel has inset-y-0 and no height class; its surface has the rest-height padding",
    async (variant) => {
      const host = await render(layout(variant));
      const surface = host.querySelector('[data-sidebar="sidebar"]')!;
      const panel = surface.parentElement!;
      expect(classes(panel)).toEqual(expect.arrayContaining(["fixed", "inset-y-0"]));
      // A height class would override `inset-y-0`; the theme's `h-svh` is dock-shortened.
      expect(classes(panel).filter((name) => name.startsWith("h-"))).toEqual([]);
      expect(classes(surface)).toContain("bg-sidebar");
      expect(classes(surface)).toContain(DOCK_PADDING);
      // The footer is the surface's last row, the one the padding is under.
      expect(surface.lastElementChild!.getAttribute("data-sidebar")).toBe("footer");
      // The gap beside the panel keeps the theme's dock-shortened height.
      const gap = panel.previousElementSibling!;
      expect(classes(gap)).toContain("h-svh");
    },
  );

  test("the wrapper and the main content keep the theme's min-h-svh", async () => {
    const host = await render(layout("sidebar"));
    const wrapper = host.querySelector(".group\\/sidebar-wrapper")!;
    expect(classes(wrapper)).toContain("min-h-svh");
    expect(classes(host.querySelector("main"))).toContain("min-h-svh");
  });

  test("inset: the wrapper has the sidebar colour and the rest-height padding; the inset main's min height subtracts the rest height", async () => {
    const host = await render(layout("inset"));
    const wrapper = host.querySelector(".group\\/sidebar-wrapper")!;
    expect(classes(wrapper)).toEqual(
      expect.arrayContaining([
        "has-[[data-variant=inset]]:bg-sidebar",
        `has-[[data-variant=inset]]:${DOCK_PADDING}`,
      ]),
    );
    const main = classes(host.querySelector("main"));
    expect(main).toContain(
      "peer-data-[variant=inset]:min-h-[calc(100svh-theme(spacing.4)-var(--host-helm-dock-rest,0px))]",
    );
  });

  test("AppNav header-sidebar: the sidebar under the bar has its screen-tall height and the rest-height padding", async () => {
    const host = await render(() => (
      <AppNav layout="header-sidebar" title="Karst" items={[]} currentPath={() => "/"} />
    ));
    const side = host.querySelector('[data-sidebar="content"]')!.parentElement!;
    expect(classes(side)).toEqual(
      expect.arrayContaining([
        "sticky",
        "top-12",
        "h-[calc(100svh-3rem)]",
        "bg-sidebar",
        DOCK_PADDING,
      ]),
    );
  });
});
