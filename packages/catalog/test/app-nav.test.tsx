// @vitest-environment jsdom
import type { JSX } from "@solidjs/web";
import House from "@lucide/solid/icons/house";
import Inbox from "@lucide/solid/icons/inbox";
import { createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { provideApp } from "../src/solid/app-config";
import { AppNav } from "../src/solid/composite/app-nav";
import type { AppNavProps } from "../src/solid/composite/app-nav";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;

beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  provideApp({});
});

const items: AppNavProps["items"] = [
  { label: "Home", href: "/", icon: House },
  { label: "Task", href: "/task" },
  { label: "Tasks", href: "/tasks/" },
];

async function settle(): Promise<void> {
  flush();
  await tick();
  flush();
}

async function render(fn: () => JSX.Element): Promise<HTMLElement> {
  const m = mount(fn);
  mounted.push(m);
  await settle();
  return m.host;
}

/** Tag the shimmed matchMedia as a narrow viewport for one test. */
function narrow(): () => void {
  const prior = window.matchMedia;
  window.matchMedia = (query: string) =>
    // oxlint-disable-next-line typescript/no-misused-spread -- the harness shim returns a plain object literal
    ({ ...prior.call(window, query), matches: true }) as MediaQueryList;
  return () => {
    window.matchMedia = prior;
  };
}

const links = (): HTMLAnchorElement[] => [
  ...document.body.querySelectorAll<HTMLAnchorElement>("a[href]"),
];
const current = (): string[] =>
  links()
    .filter((a) => a.getAttribute("aria-current") === "page")
    .map((a) => a.getAttribute("href")!);

describe("AppNav", () => {
  test("renders the title, plain links and the item's icon component, decorative", async () => {
    const host = await render(() => <AppNav title="Karst" items={items} currentPath={() => "/"} />);
    expect(host.textContent).toContain("Karst");
    expect(links().map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Home", "/"],
      ["Task", "/task"],
      ["Tasks", "/tasks/"],
    ]);
    const icons = host.querySelectorAll("a svg");
    expect(icons).toHaveLength(1);
    // A direct child of the link, whose `[&>svg:not([class*='size-'])]:size-4` keeps the icon at 16px.
    expect(icons[0]!.parentElement).toBe(links()[0]);
    expect(links()[0]!.classList.contains("[&>svg:not([class*='size-'])]:size-4")).toBe(true);
    expect(icons[0]!.classList.contains("lucide-house")).toBe(true);
    expect(icons[0]!.getAttribute("aria-hidden")).toBe("true");
  });

  test("the title is the explicit one, else the recorded app name, else no text in the same layout", async () => {
    // The narrow top bar's title and the sidebar header's.
    const titles = () =>
      [...document.body.querySelectorAll("span.font-semibold")].map((span) => span.textContent);
    provideApp({ name: "Task Tracker" });
    await render(() => <AppNav title="Karst" items={items} currentPath={() => "/"} />);
    expect(titles()).toEqual(["Karst", "Karst"]);
    mounted.pop()!.dispose();
    await render(() => <AppNav items={items} currentPath={() => "/"} />);
    expect(titles()).toEqual(["Task Tracker", "Task Tracker"]);
    mounted.pop()!.dispose();
    provideApp({});
    await render(() => <AppNav items={items} currentPath={() => "/"} />);
    expect(titles()).toEqual(["", ""]);
    expect(document.body.querySelector("[data-sidebar='header']")!.classList.contains("h-12")).toBe(
      true,
    );
  });

  test("the recorded tagline sits under the wide header's title, and the recorded footer at the sidebar's foot after the footer element", async () => {
    provideApp({ name: "Northwind", tagline: "Fresh every morning", footer: "© 2026 Northwind" });
    await render(() => (
      <AppNav items={items} currentPath={() => "/"} footer={<span data-account="">Ada</span>} />
    ));
    const header = document.body.querySelector("[data-sidebar='header']")!;
    expect([...header.querySelectorAll("span")].map((span) => span.textContent)).toEqual([
      "Northwind",
      "Fresh every morning",
    ]);
    expect(header.classList.contains("h-12")).toBe(true);
    const foot = document.body.querySelector('[data-sidebar="footer"]')!;
    expect(foot.textContent).toBe("Ada© 2026 Northwind");
    expect(document.body.querySelector("header")!.textContent).not.toContain("Fresh");
    mounted.pop()!.dispose();
    // Without a footer element the recorded footer still has its foot.
    await render(() => <AppNav items={items} currentPath={() => "/"} />);
    expect(document.body.querySelector('[data-sidebar="footer"]')!.textContent).toBe(
      "© 2026 Northwind",
    );
  });

  test("renders each item's own component and passes aria-hidden to a non-Lucide one", async () => {
    const Dot = (props: { class?: string }) => (
      <svg data-testid="dot" viewBox="0 0 2 2" {...props} />
    );
    const host = await render(() => (
      <AppNav
        title="T"
        items={[
          { label: "Inbox", href: "/inbox", icon: Inbox },
          { label: "Dot", href: "/dot", icon: Dot },
        ]}
        currentPath={() => "/"}
      />
    ));
    const [inbox, dot] = [...host.querySelectorAll("a svg")];
    expect(inbox!.classList.contains("lucide-inbox")).toBe(true);
    expect(dot!.getAttribute("data-testid")).toBe("dot");
    expect(dot!.getAttribute("aria-hidden")).toBe("true");
  });

  test("renders no icon element for items without icon", async () => {
    const host = await render(() => (
      <AppNav title="T" items={[{ label: "Task", href: "/task" }]} currentPath={() => "/"} />
    ));
    expect(host.querySelector("a svg")).toBeNull();
    expect(links()[0]!.children).toHaveLength(1);
  });

  test("marks only the exact path for / and sub-paths at segment boundaries", async () => {
    const [path, setPath] = createSignal("/");
    await render(() => <AppNav title="T" items={items} currentPath={path} />);
    expect(current()).toEqual(["/"]);
    setPath("/task/abc");
    await settle();
    expect(current()).toEqual(["/task"]);
    setPath("/tasks");
    await settle();
    expect(current()).toEqual(["/tasks/"]);
    setPath("/tasks/1/");
    await settle();
    expect(current()).toEqual(["/tasks/"]);
    setPath("/taskforce");
    await settle();
    expect(current()).toEqual([]);
    setPath("/");
    await settle();
    expect(current()).toEqual(["/"]);
  });

  test("on a narrow viewport the menu button opens the sheet and a link closes it", async () => {
    const restore = narrow();
    try {
      await render(() => <AppNav title="Karst" items={items} currentPath={() => "/task"} />);
      expect(links()).toHaveLength(0);
      const trigger = document.body.querySelector<HTMLButtonElement>('[data-sidebar="trigger"]');
      expect(trigger).not.toBeNull();
      trigger!.click();
      await waitUntil(() => links().length === items.length);
      expect(current()).toEqual(["/task"]);
      const link = links().find((a) => a.getAttribute("href") === "/tasks/")!;
      link.addEventListener("click", (event) => event.preventDefault());
      link.click();
      await waitUntil(() => links().length === 0);
    } finally {
      restore();
    }
  });

  test("on a wide viewport the collapse shortcut leaves the sidebar open", async () => {
    const host = await render(() => <AppNav title="Karst" items={items} currentPath={() => "/"} />);
    const state = () => host.querySelector("[data-state]")?.getAttribute("data-state");
    expect(state()).toBe("expanded");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true }));
    await settle();
    expect(state()).toBe("expanded");
    expect(links()).toHaveLength(items.length);
  });

  test("footer sits at the sidebar's foot on wide screens and at the top bar's end on narrow ones, once", async () => {
    let made = 0;
    const Account = () => {
      made += 1;
      return <span data-account="">Ada</span>;
    };
    const host = await render(() => (
      <AppNav title="Karst" items={items} currentPath={() => "/"} footer={<Account />} />
    ));
    const wide = document.body.querySelectorAll("[data-account]");
    expect(wide).toHaveLength(1);
    expect(wide[0]!.closest('[data-sidebar="footer"]')).not.toBeNull();
    expect(host.querySelector("header [data-account]")).toBeNull();
    expect(made).toBe(1);
    mounted.pop()!.dispose();
    const restore = narrow();
    try {
      const narrowHost = await render(() => (
        <AppNav title="Karst" items={items} currentPath={() => "/"} footer={<Account />} />
      ));
      expect(narrowHost.querySelectorAll("header [data-account]")).toHaveLength(1);
      expect(document.body.querySelector('[data-sidebar="footer"]')).toBeNull();
      expect(made).toBe(2);
    } finally {
      restore();
    }
  });

  test("layout header: a bar holds the title, a Main nav of the links and the footer element; no sidebar; the recorded footer text is the page's last row (the cafe-menu trials, 2026-11-26)", async () => {
    provideApp({ name: "Northwind", tagline: "Fresh every morning", footer: "© 2026 Northwind" });
    const host = await render(() => (
      <AppNav
        layout="header"
        items={items}
        currentPath={() => "/task"}
        footer={<span data-account="">Ada</span>}
      />
    ));
    const root = host.querySelector("[data-app-layout]")!;
    expect(root.getAttribute("data-app-layout")).toBe("header");
    expect(root.classList.contains("contents")).toBe(true);
    const bar = host.querySelector("header")!;
    expect([...bar.querySelectorAll("span.font-semibold")].map((span) => span.textContent)).toEqual(
      ["Northwind"],
    );
    expect(bar.textContent).toContain("Fresh every morning");
    const nav = bar.querySelector("nav[aria-label=Main]")!;
    expect([...nav.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
      "/",
      "/task",
      "/tasks/",
    ]);
    expect(current()).toEqual(["/task"]);
    expect(bar.querySelector("[data-account]")).not.toBeNull();
    expect(document.body.querySelector('[data-sidebar="sidebar"]')).toBeNull();
    const note = host.querySelector("footer")!;
    expect(note.textContent).toBe("© 2026 Northwind");
    expect(note.classList.contains("order-last")).toBe(true);
  });

  test("layout header on a narrow viewport: the bar's menu button opens the links in a sheet", async () => {
    const restore = narrow();
    try {
      await render(() => (
        <AppNav layout="header" title="Karst" items={items} currentPath={() => "/"} />
      ));
      expect(links()).toHaveLength(0);
      const trigger = document.body.querySelector<HTMLButtonElement>(
        'header [data-sidebar="trigger"]',
      )!;
      expect(trigger.getAttribute("aria-label")).toBe("Menu");
      trigger.click();
      await waitUntil(() => links().length === items.length);
      expect(document.body.querySelector("[role=dialog] nav[aria-label=Main]")).not.toBeNull();
    } finally {
      restore();
    }
  });

  test("layout header-sidebar: the bar holds the title and the footer element, the links a sidebar under it", async () => {
    const host = await render(() => (
      <AppNav
        layout="header-sidebar"
        title="Karst"
        items={items}
        currentPath={() => "/"}
        footer={<span data-account="">Ada</span>}
      />
    ));
    expect(host.querySelector("[data-app-layout]")!.getAttribute("data-app-layout")).toBe(
      "header-sidebar",
    );
    const bar = host.querySelector("header")!;
    expect(bar.textContent).toContain("Karst");
    expect(bar.querySelector("a")).toBeNull();
    expect(bar.querySelector("[data-account]")).not.toBeNull();
    const side = host.querySelector('[data-sidebar="content"]')!;
    expect(side.closest("header")).toBeNull();
    expect([...side.querySelectorAll("nav[aria-label=Main] a")].map((a) => a.textContent)).toEqual([
      "Home",
      "Task",
      "Tasks",
    ]);
    expect(current()).toEqual(["/"]);
  });

  test("without layout the recorded app's navLayout places the navigation and follows a later provideApp; an explicit layout wins (app.update navLayout, 2026-11-27)", async () => {
    const layoutOf = (host: HTMLElement) =>
      host.querySelector("[data-app-layout]")?.getAttribute("data-app-layout") ?? "sidebar";
    provideApp({ name: "Northwind", navLayout: "header" });
    const host = await render(() => <AppNav items={items} currentPath={() => "/"} />);
    expect(layoutOf(host)).toBe("header");
    expect(host.querySelector("header nav[aria-label=Main]")).not.toBeNull();
    provideApp({ name: "Northwind", navLayout: "header-sidebar" });
    await settle();
    expect(layoutOf(host)).toBe("header-sidebar");
    provideApp({ name: "Northwind" });
    await settle();
    expect(layoutOf(host)).toBe("sidebar");
    expect(document.body.querySelector('[data-sidebar="header"]')!.textContent).toBe("Northwind");
    mounted.pop()!.dispose();
    provideApp({ navLayout: "header" });
    for (const layout of ["sidebar", "header-sidebar"] as const) {
      const explicit = await render(() => (
        <AppNav layout={layout} title="Karst" items={items} currentPath={() => "/"} />
      ));
      expect(layoutOf(explicit)).toBe(layout);
      mounted.pop()!.dispose();
    }
  });

  test("without layout, or with sidebar, the root carries no layout and the sidebar holds the links", async () => {
    for (const layout of [undefined, "sidebar"] as const) {
      const host = await render(() => (
        <AppNav layout={layout} title="Karst" items={items} currentPath={() => "/"} />
      ));
      expect(host.querySelector("[data-app-layout]")).toBeNull();
      expect(document.body.querySelector('[data-sidebar="header"]')!.textContent).toBe("Karst");
      mounted.pop()!.dispose();
    }
  });
});
