// @vitest-environment jsdom
// The task list's motion: marks turn and labels pulse only on a visible page, and
// the page's visibility needs no document to start.
import { render } from "@solidjs/web";
import { createRoot, flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { TurnPlan } from "../src/plan";
import { createPageVisibility, TaskList } from "../src/task-list";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const PLAN: TurnPlan = {
  key: "plan:call-1",
  title: "Column on the page",
  items: [
    { id: "0", label: "Read the schema", state: "done" },
    { id: "1", label: "Add the column", state: "active" },
    { id: "2", label: "Show it on the page", state: "pending" },
  ],
  done: 1,
  total: 3,
  carried: false,
  active: { id: "1", label: "Add the column", state: "active" },
};

describe("createPageVisibility", () => {
  test("follows the document's visibility", () => {
    let hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const [visible, dispose] = createRoot((dispose) => [createPageVisibility(), dispose] as const);
    flush();
    expect(visible()).toBe(true);
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    flush();
    expect(visible()).toBe(false);
    dispose();
  });

  test("is visible without a document, as on the server", () => {
    vi.stubGlobal("document", undefined);
    const [visible, dispose] = createRoot((dispose) => [createPageVisibility(), dispose] as const);
    flush();
    expect(visible()).toBe(true);
    dispose();
  });
});

describe("TaskList", () => {
  test("moves only on a visible page; each task's mark names its state", () => {
    let hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = render(() => <TaskList plan={PLAN} />, host);
    flush();
    const list = host.querySelector<HTMLElement>("[data-task-list]")!;
    expect(list.hasAttribute("data-moving")).toBe(true);
    expect(
      [...host.querySelectorAll("[role='img']")].map((mark) => mark.getAttribute("aria-label")),
    ).toEqual(["Done", "In progress", "Not started"]);

    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    flush();
    expect(list.hasAttribute("data-moving")).toBe(false);

    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    flush();
    expect(list.hasAttribute("data-moving")).toBe(true);
    dispose();
    host.remove();
  });
});
