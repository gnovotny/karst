// @vitest-environment jsdom
import type { JSX } from "@solidjs/web";
import { flush } from "solid-js";
import { actionDepth } from "solid-js/internal";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { Comments } from "../src/solid/composite/comments";
import type { CommentsProps } from "../src/solid/composite/comments";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;

beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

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

const ago = (ms: number): Date => new Date(Date.now() - ms);
const comments: CommentsProps["comments"] = [
  { id: "1", body: "first <b>bold</b>", author: "ann", createdAt: ago(3 * 86_400_000) },
  { id: "2", body: "second", author: null, createdAt: null },
];
const noop = async (): Promise<void> => {};

const box = (host: HTMLElement): HTMLTextAreaElement => host.querySelector("textarea")!;
const send = (host: HTMLElement): HTMLButtonElement =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === "Send")!;
async function type(host: HTMLElement, value: string): Promise<void> {
  const area = box(host);
  area.value = value;
  area.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
}

describe("Comments", () => {
  test("renders in the given order with plain-text bodies", async () => {
    const host = await render(() => <Comments comments={comments} onAdd={noop} />);
    const items = [...host.querySelectorAll("li")];
    expect(items.map((li) => li.querySelector("p:last-child")!.textContent)).toEqual([
      "first <b>bold</b>",
      "second",
    ]);
    expect(host.querySelector("b")).toBeNull();
  });

  test("shows the author when present and hides the line when author and time are null", async () => {
    const host = await render(() => <Comments comments={comments} onAdd={noop} />);
    const [first, second] = [...host.querySelectorAll("li")];
    expect(first!.textContent).toContain("ann");
    expect(second!.querySelectorAll("p")).toHaveLength(1);
  });

  test("shows a relative time with a locale title, omitted when createdAt is null", async () => {
    const at = comments[0]!.createdAt!;
    const host = await render(() => <Comments comments={comments} onAdd={noop} />);
    const times = host.querySelectorAll("time");
    expect(times).toHaveLength(1);
    expect(times[0]!.textContent).toBe("3 days ago");
    expect(times[0]!.getAttribute("title")).toBe(
      at.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }),
    );
  });

  test("author without a time shows only the author", async () => {
    const host = await render(() => (
      <Comments comments={[{ id: "1", body: "x", author: "bo", createdAt: null }]} onAdd={noop} />
    ));
    expect(host.querySelector("time")).toBeNull();
    expect(host.querySelector("li")!.textContent).toContain("bo");
  });

  test("empty state uses the default and a custom text", async () => {
    const host = await render(() => <Comments comments={[]} onAdd={noop} />);
    expect(host.textContent).toContain("No comments yet.");
    const custom = await render(() => (
      <Comments comments={[]} onAdd={noop} emptyText="Be first." />
    ));
    expect(custom.textContent).toContain("Be first.");
  });

  test("Send is disabled while the draft is blank", async () => {
    const host = await render(() => <Comments comments={[]} onAdd={noop} placeholder="Say" />);
    expect(box(host).placeholder).toBe("Say");
    expect(send(host).disabled).toBe(true);
    await type(host, "   ");
    expect(send(host).disabled).toBe(true);
    await type(host, "hi");
    expect(send(host).disabled).toBe(false);
  });

  test("Send is loading while pending and success clears the box without a dialog", async () => {
    let resolve!: () => void;
    let depth = 0;
    const onAdd = vi.fn(
      () =>
        new Promise<void>((r) => {
          depth = actionDepth;
          resolve = r;
        }),
    );
    const host = await render(() => <Comments comments={[]} onAdd={onAdd} />);
    await type(host, "hello");
    send(host).click();
    await settle();
    expect(onAdd).toHaveBeenCalledWith("hello");
    // The post runs inside a core action, so an exported app's Router refreshes from its answer.
    expect(depth).toBeGreaterThan(0);
    expect(send(host).getAttribute("aria-busy")).toBe("true");
    expect(document.body.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
    resolve();
    await waitUntil(() => box(host).value === "");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  test("text typed while a post is pending stays after success", async () => {
    let resolve!: () => void;
    const onAdd = vi.fn(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        }),
    );
    const host = await render(() => <Comments comments={[]} onAdd={onAdd} />);
    await type(host, "Ship");
    send(host).click();
    await settle();
    await type(host, "Ship on Monday");
    resolve();
    await waitUntil(() => send(host).getAttribute("aria-busy") === null);
    expect(onAdd).toHaveBeenCalledWith("Ship");
    expect(box(host).value).toBe("Ship on Monday");
  });

  test("an author shows with initials; a null author shows no avatar", async () => {
    const host = await render(() => (
      <Comments
        comments={[
          { id: "1", body: "x", author: "Priya Natarajan", createdAt: null },
          comments[1]!,
        ]}
        onAdd={noop}
      />
    ));
    const [first, second] = [...host.querySelectorAll("li")];
    expect(first!.querySelector('[aria-hidden="true"]')?.textContent).toBe("PN");
    expect(second!.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  test("Ctrl+Enter and Cmd+Enter send; Enter alone adds a line", async () => {
    const onAdd = vi.fn(async () => {});
    const host = await render(() => <Comments comments={[]} onAdd={onAdd} />);
    const key = (init: KeyboardEventInit) =>
      box(host).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
      );
    await type(host, "one");
    expect(key({})).toBe(true);
    await settle();
    expect(onAdd).not.toHaveBeenCalled();
    expect(key({ ctrlKey: true })).toBe(false);
    await waitUntil(() => box(host).value === "");
    expect(onAdd).toHaveBeenLastCalledWith("one");
    await type(host, "two");
    key({ metaKey: true });
    await waitUntil(() => box(host).value === "");
    expect(onAdd).toHaveBeenLastCalledWith("two");
    expect(onAdd).toHaveBeenCalledTimes(2);
    // A blank draft sends nothing.
    key({ ctrlKey: true });
    await settle();
    expect(onAdd).toHaveBeenCalledTimes(2);
  });

  test("rejection keeps the draft and shows an alert", async () => {
    const onAdd = vi.fn(async () => {
      throw new Error("nope");
    });
    const host = await render(() => <Comments comments={[]} onAdd={onAdd} />);
    await type(host, "keep me");
    send(host).click();
    await waitUntil(() => host.querySelector('[role="alert"]') !== null);
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("nope");
    expect(box(host).value).toBe("keep me");
    expect(document.body.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
  });
});
