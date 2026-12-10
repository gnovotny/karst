// @vitest-environment jsdom
/**
 * The catalog `Toaster` renders once per document. Every Toaster shows
 * Kobalte's one toast store, so only the first mounted one renders its region; when it unmounts,
 * the next mounted one takes over.
 */
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import * as ToastPrimitive from "@kobalte/core/toast";

import { showToast, showToastPromise, Toaster } from "../src/solid/ui/toast";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => {
  restoreDom?.();
});

const mounted: Array<{ dispose: () => void }> = [];
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  flush();
});

function mountToaster(props: { class?: string; regionId?: string } = {}): {
  dispose: () => void;
} {
  const toaster = mount(() => <Toaster {...props} />);
  mounted.push(toaster);
  flush();
  return {
    dispose: () => {
      mounted.splice(mounted.indexOf(toaster), 1);
      toaster.dispose();
      flush();
    },
  };
}

/** Text of each visible toast, per toaster region. */
const regions = (): string[][] =>
  [...document.querySelectorAll("[role=region]")].map((region) =>
    [...region.querySelectorAll("li")].map((item) => item.textContent ?? ""),
  );

async function closeAll(): Promise<void> {
  for (const close of document.querySelectorAll<HTMLButtonElement>("[role=region] li button"))
    close.click();
  flush();
  await waitUntil(() => regions().every((items) => items.length === 0));
}

describe("catalog Toaster renders once per document", () => {
  test("two mounted Toasters show each toast once", async () => {
    mountToaster();
    mountToaster();
    expect(regions()).toEqual([[]]);

    showToast({ title: "Once" });
    flush();
    await waitUntil(() => regions().flat().length > 0);
    expect(regions()).toEqual([["Once"]]);
    await closeAll();
  });

  test("unmounting the rendering Toaster hands rendering to the remaining one", async () => {
    const first = mountToaster({ class: "first" });
    const second = mountToaster({ class: "second" });
    const third = mountToaster({ class: "third" });
    expect(document.querySelectorAll("[role=region] ol.first")).toHaveLength(1);

    showToast({ title: "Kept" });
    flush();
    await waitUntil(() => regions().flat().length > 0);
    first.dispose();
    // The next Toaster in mount order renders the region and the stored toast.
    await waitUntil(() => document.querySelector("[role=region] ol.second") !== null);
    expect(document.querySelector("[role=region] ol.first")).toBeNull();
    expect(regions()).toEqual([["Kept"]]);

    // A Toaster that is not rendering unmounts without changing the region.
    third.dispose();
    expect(document.querySelectorAll("[role=region] ol.second")).toHaveLength(1);
    expect(regions()).toEqual([["Kept"]]);
    await closeAll();

    second.dispose();
    expect(regions()).toEqual([]);
  });

  test("each region renders once and shows only its own toasts", async () => {
    mountToaster({ class: "app" });
    mountToaster({ class: "app-again" });
    mountToaster({ class: "helm", regionId: "helm" });
    mountToaster({ class: "helm-again", regionId: "helm" });
    expect(document.querySelectorAll("[role=region] ol.app, [role=region] ol.helm")).toHaveLength(
      2,
    );
    expect(document.querySelectorAll("[role=region] ol")).toHaveLength(2);

    showToast({ title: "Saved" });
    showToast({ title: "Undone", region: "helm" });
    flush();
    await waitUntil(() => regions().flat().length === 2);
    const shown = (name: string) =>
      [...document.querySelectorAll(`[role=region] ol.${name} li`)].map((item) => item.textContent);
    expect(shown("app")).toEqual(["Saved"]);
    expect(shown("helm")).toEqual(["Undone"]);
    await closeAll();
  });

  test("a ref array on the Toaster reaches every entry", () => {
    const seen: string[] = [];
    const toaster = mount(() => (
      <Toaster<"ol">
        ref={[
          (element: HTMLOListElement) => void seen.push(`a:${element.tagName}`),
          (element: HTMLOListElement) => void seen.push(`b:${element.tagName}`),
        ]}
      />
    ));
    mounted.push(toaster);
    flush();
    expect(seen).toEqual(["a:OL", "b:OL"]);
  });
});

describe("catalog Toaster stack and exit", () => {
  // jsdom lays nothing out: every toast body measures 40px.
  let restoreHeight: (() => void) | undefined;
  beforeAll(() => {
    const prior = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => 40,
    });
    restoreHeight = () => {
      if (prior) Object.defineProperty(HTMLElement.prototype, "offsetHeight", prior);
    };
  });
  afterAll(() => restoreHeight?.());
  afterEach(async () => {
    ToastPrimitive.toaster.clear();
    flush();
    await tick();
  });

  const items = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>("[role=region] li"),
  ];
  /** Each toast newest first: its title, offset, scale, layer and whether it is stacked. */
  const placed = () =>
    items()
      .filter((item) => !item.hasAttribute("data-closed"))
      .reverse()
      .map((item) => ({
        title: item.textContent,
        y: /(-?\d+)px$/u.exec(item.style.getPropertyValue("translate"))?.[1],
        scale: item.style.getPropertyValue("scale"),
        z: item.style.zIndex,
        stacked: item.hasAttribute("data-stacked"),
      }));
  const list = (): HTMLElement => document.querySelector<HTMLElement>("[role=region] ol")!;
  const show = async (...titles: string[]): Promise<void> => {
    for (const title of titles) showToast({ title });
    flush();
    await waitUntil(() => items().length === titles.length);
    await tick();
  };

  test("stacks the newest in front and spreads the stack while the pointer or focus is on it", async () => {
    mountToaster();
    await show("First", "Second", "Third");
    expect(placed()).toEqual([
      { title: "Third", y: "0", scale: "1", z: "3", stacked: false },
      { title: "Second", y: "7", scale: "0.95", z: "2", stacked: true },
      { title: "First", y: "14", scale: "0.9", z: "1", stacked: true },
    ]);
    expect(list().style.height).toBe("54px");

    const spread = [
      { title: "Third", y: "0", scale: "1", z: "3", stacked: false },
      { title: "Second", y: "47", scale: "1", z: "2", stacked: false },
      { title: "First", y: "94", scale: "1", z: "1", stacked: false },
    ];
    list().dispatchEvent(new Event("pointerenter"));
    expect(placed()).toEqual(spread);
    expect(list().style.height).toBe("134px");
    list().dispatchEvent(new Event("pointerleave"));
    expect(placed().map((item) => item.stacked)).toEqual([false, true, true]);

    items()[0]!.focus();
    expect(placed()).toEqual(spread);
    items()[0]!.blur();
    expect(placed().map((item) => item.stacked)).toEqual([false, true, true]);
  });

  test("the default region's stack sets its offset on <html> for a list above it; another region's does not", async () => {
    const offset = () => document.documentElement.style.getPropertyValue("--app-toasts-offset");
    const helm = mountToaster({ regionId: "helm" });
    showToast({ title: "Undone", region: "helm" });
    flush();
    await waitUntil(() => items().length === 1);
    await tick();
    expect(offset()).toBe("");
    const app = mountToaster();
    expect(offset()).toBe("0px");
    showToast({ title: "Saved" });
    showToast({ title: "Sent" });
    flush();
    await waitUntil(() => items().length === 3);
    await tick();
    // Two stacked toasts (40px and 7px under it), and the gap to the list above.
    expect(offset()).toBe("54px");
    app.dispose();
    expect(offset()).toBe("");
    helm.dispose();
  });

  test("a closing toast keeps its place for the exit, then unmounts; one behind the front stays stacked", async () => {
    mountToaster();
    await show("Older", "Newer");
    const [older, newer] = items();
    older!.querySelector("button")!.click();
    flush();
    // The stacked toast exits from behind the front one (it sinks; the front one rises).
    expect(older!.hasAttribute("data-closed")).toBe(true);
    expect(older!.hasAttribute("data-stacked")).toBe(true);
    expect(older!.isConnected).toBe(true);
    await waitUntil(() => !older!.isConnected);
    expect(placed()).toEqual([{ title: "Newer", y: "0", scale: "1", z: "1", stacked: false }]);

    const closedAt = Date.now();
    newer!.querySelector("button")!.click();
    flush();
    expect(newer!.hasAttribute("data-stacked")).toBe(false);
    await waitUntil(() => !newer!.isConnected);
    expect(Date.now() - closedAt).toBeGreaterThanOrEqual(200);
  });

  test("under reduced motion a closed toast unmounts at once", async () => {
    const prior = window.matchMedia;
    window.matchMedia = (query: string) =>
      Object.assign(prior(query), { matches: query.includes("reduce") });
    try {
      mountToaster();
      await show("Still");
      const [item] = items();
      const closedAt = Date.now();
      item!.querySelector("button")!.click();
      flush();
      await waitUntil(() => !item!.isConnected);
      expect(Date.now() - closedAt).toBeLessThan(150);
    } finally {
      window.matchMedia = prior;
    }
  });

  test("a promise toast closed before it settles stays closed", async () => {
    mountToaster();
    let resolve!: (value: string) => void;
    showToastPromise(new Promise<string>((done) => (resolve = done)), {
      loading: "Saving",
      success: (value) => `Saved ${value}`,
    });
    flush();
    await waitUntil(() => items().length === 1);
    const [item] = items();
    item!.querySelector("button")!.click();
    flush();
    resolve("notes");
    await tick();
    flush();
    // It settles during its exit: the closing toast takes the outcome and still leaves.
    expect(item!.hasAttribute("data-closed")).toBe(true);
    await waitUntil(() => items().length === 0);
    await new Promise((done) => setTimeout(done, 50));
    flush();
    expect(items()).toEqual([]);
  });

  test("a Toaster that unmounts during an exit drops the closing toast", async () => {
    const first = mountToaster();
    await show("Leaving", "Staying");
    items()[0]!.querySelector("button")!.click();
    flush();
    first.dispose();
    mountToaster();
    await waitUntil(() => items().length > 0);
    await tick();
    expect(regions()).toEqual([["Staying"]]);
  });
});
