// @vitest-environment jsdom
// The generated root's panel loads after the application's first render: a slow or failed panel
// never holds the application, and an application's render failure reaches the boundary without it.
import { render } from "@solidjs/web";
import { ClientOnlyAfterHydration } from "../../client-runtime/src/image/client-only";
import { flush } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { HELM_EMBEDDED_ATTRIBUTE } from "@karst/client-runtime/helm-document";
import { createHelmRoot, HELM_WITHHELD_ATTRIBUTE, panelLoadFailure } from "../src/panel/helm-root";

const panel = { imports: 0, fail: false, gate: Promise.resolve() };
/** Registers a fresh module: a factory's answer is otherwise kept for the file. */
function mockPanel(): void {
  vi.doMock("../src/panel/helm-panel", async () => {
    panel.imports += 1;
    await panel.gate;
    if (panel.fail) throw new Error("panel chunk offline");
    return { HelmPanel: () => "the panel" };
  });
}

const paint = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
const root = document.documentElement;
let dispose: (() => void) | undefined;

function mount(
  entry: () => unknown,
  fault?: (error: unknown) => boolean,
  running = true,
): HTMLElement {
  const main = document.body.appendChild(document.createElement("main"));
  main.setAttribute("data-project-application", "");
  // The shell marks the release that runs in its container.
  if (running) main.setAttribute("data-project-version", "v1");
  const target = main.appendChild(document.createElement("div"));
  const Root = createHelmRoot(entry as never, fault, ClientOnlyAfterHydration);
  dispose = render(() => <Root />, target);
  flush();
  return target;
}

beforeEach(() => {
  mockPanel();
  panel.imports = 0;
  panel.fail = false;
  panel.gate = Promise.resolve();
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  root.removeAttribute("data-karstbox");
  root.removeAttribute("data-project-delivery");
  root.removeAttribute(HELM_WITHHELD_ATTRIBUTE);
});

test("the first render loads no panel code; the panel loads after a paint", async () => {
  const target = mount(() => <p>the app</p>);
  expect(target.textContent).toBe("the app");
  expect(panel.imports).toBe(0);
  expect(document.querySelector("[data-helm]")).toBeNull();
  await paint();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-helm]")?.textContent).toBe("the panel"),
  );
  expect(panel.imports).toBe(1);
});

test("the panel renders once the shell marks the application running, not at its commit", async () => {
  const target = mount(() => <p>the app</p>, undefined, false);
  await paint();
  await paint();
  expect(panel.imports).toBe(1);
  expect(document.querySelector("[data-helm]")?.textContent ?? "").toBe("");
  target.closest("main")!.setAttribute("data-project-version", "v1");
  await vi.waitFor(() =>
    expect(document.querySelector("[data-helm]")?.textContent).toBe("the panel"),
  );
});

test("in a karstbox editor it also waits for the first delivery", async () => {
  root.setAttribute("data-karstbox", "https://page.example.test");
  mount(() => <p>the app</p>);
  await paint();
  await paint();
  expect(panel.imports).toBe(0);
  root.setAttribute("data-project-delivery", "installed");
  await paint();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-helm]")?.textContent).toBe("the panel"),
  );
});

test("an application's render failure reaches the boundary while the panel has not loaded", async () => {
  let release = (): void => {};
  panel.gate = new Promise((resolve) => {
    release = resolve;
  });
  const failure = new Error("render failed");
  const fault = vi.fn(() => true);
  const target = mount(() => {
    throw failure;
  }, fault);
  flush();
  expect(fault.mock.calls).toEqual([[failure]]);
  expect(target.querySelector("[data-project-failure]")?.textContent).toContain("render failed");
  release();
});

test("a failed panel load leaves the application running and does not import again", async () => {
  panel.fail = true;
  const target = mount(() => <p>the app</p>);
  await paint();
  await vi.waitFor(() => expect(document.querySelector("[data-helm]")).not.toBeNull());
  expect(panel.imports).toBe(1);
  expect(target.textContent).toBe("the app");
});

test("recovering from a failed panel load reloads the document and says so", () => {
  const reload = vi.fn();
  const failure = panelLoadFailure(new Error("panel chunk offline"), {
    location: { reload },
  } as never);
  expect(failure.message).toMatch(/panel chunk offline.*reload/iu);
  failure.reload();
  expect(reload).toHaveBeenCalledOnce();
});

test("the root marks the document at its first render and clears it when disposed", () => {
  mount(() => <p>the app</p>);
  expect(panel.imports).toBe(0);
  expect(root.hasAttribute(HELM_EMBEDDED_ATTRIBUTE)).toBe(true);
  dispose?.();
  dispose = undefined;
  expect(root.hasAttribute(HELM_EMBEDDED_ATTRIBUTE)).toBe(false);
});

test("a withheld page imports no panel code and marks nothing", async () => {
  root.setAttribute(HELM_WITHHELD_ATTRIBUTE, "");
  const target = mount(() => <p>the app</p>);
  await paint();
  await paint();
  expect(target.textContent).toBe("the app");
  expect(panel.imports).toBe(0);
  expect(root.hasAttribute(HELM_EMBEDDED_ATTRIBUTE)).toBe(false);
  expect(document.querySelector("[data-helm]")).toBeNull();
});
