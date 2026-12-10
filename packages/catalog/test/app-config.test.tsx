// @vitest-environment jsdom
import { Show, createSignal, flush, untrack } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { type AppConfig, pageTitle, provideApp } from "../src/solid/app-config";
import { AppNav } from "../src/solid/composite/app-nav";
import { installCatalogDomShims, mount, tick } from "./solid-harness";

let restoreDom: (() => void) | undefined;
const mounted: Array<{ dispose: () => void }> = [];

beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  provideApp({});
});

async function settle(): Promise<void> {
  flush();
  await tick();
  flush();
}

describe("app metadata", () => {
  test("pageTitle appends the recorded name, and is the page alone without one", () => {
    provideApp({});
    expect(pageTitle("Tasks")).toBe("Tasks");
    provideApp({ name: "" });
    expect(pageTitle("Tasks")).toBe("Tasks");
    provideApp({ name: "Task Tracker", title: "Tracker", description: "Tasks by status." });
    expect(pageTitle("Tasks")).toBe("Tasks - Task Tracker");
  });

  test("an entry re-run with a new app updates a mounted nav and title in place", async () => {
    const [app, setApp] = createSignal<AppConfig>({ name: "Task Tracker" });
    // As the entry does: provideApp in a component body. The keyed Show re-runs that body under a
    // fresh owner when the app changes, while the nav and the title stay mounted.
    const Entry = () => {
      provideApp(untrack(app));
      return <p id="inner">{pageTitle("Inner")}</p>;
    };
    const m = mount(() => (
      <>
        <AppNav items={[{ label: "Home", href: "/" }]} currentPath={() => "/"} />
        <p id="title">{pageTitle("Tasks")}</p>
        <Show when={app()} keyed>
          <Entry />
        </Show>
      </>
    ));
    mounted.push(m);
    await settle();
    const nav = m.host.querySelector("[data-sidebar='header'] span")!;
    const title = m.host.querySelector("#title")!;
    const texts = () => [
      nav.textContent,
      title.textContent,
      m.host.querySelector("#inner")!.textContent,
    ];
    expect(texts()).toEqual(["Task Tracker", "Tasks - Task Tracker", "Inner - Task Tracker"]);
    setApp({ name: "Issue Desk" });
    await settle();
    // The same nodes, not a remount.
    expect(m.host.querySelector("[data-sidebar='header'] span")).toBe(nav);
    expect(texts()).toEqual(["Issue Desk", "Tasks - Issue Desk", "Inner - Issue Desk"]);
  });
});
