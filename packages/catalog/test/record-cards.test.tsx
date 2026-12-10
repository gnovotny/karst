// @vitest-environment jsdom
import { createSignal, flush } from "solid-js";
import { afterEach, expect, test } from "vitest";

import { RecordCards } from "../src/solid/composite/record-cards";
import { mount, tick, waitUntil } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

test("RecordCards renders native value text and actions with row identity", async () => {
  const [data, setData] = createSignal([
    { id: "a", title: new Date("2026-10-04T12:00:00Z"), detail: null as unknown },
  ]);
  const actions: string[] = [];
  const m = mount(() => (
    <RecordCards
      data={data()}
      getRowId={(row) => row.id}
      titleKey="title"
      descriptionKey="detail"
      content={(row) => <button onClick={() => actions.push(row.id)}>Open</button>}
      emptyText="No records found."
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  expect(m.host.querySelector('[data-row-id="a"] h3')?.textContent).toBe(
    new Date("2026-10-04T12:00:00Z").toLocaleString("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    }),
  );
  expect(m.host.querySelector('[data-row-id="a"] p')?.textContent).toBe("");
  m.host.querySelector<HTMLButtonElement>("button")!.click();
  expect(actions).toEqual(["a"]);
  setData([{ id: "b", title: new Date("2026-10-05T12:00:00Z"), detail: { owner: "Next" } }]);
  flush();
  await waitUntil(() => m.host.textContent?.includes("Next") ?? false);
  expect(m.host.querySelector('[data-row-id="b"] p')?.textContent).toBe('{"owner":"Next"}');
  m.host.querySelector<HTMLButtonElement>("button")!.click();
  expect(actions).toEqual(["a", "b"]);
  setData([]);
  flush();
  await waitUntil(() => m.host.textContent === "No records found.");
  expect(m.host.querySelector("button")).toBeNull();
});

test("RecordCards without descriptionKey renders the title and no description", async () => {
  const m = mount(() => (
    <RecordCards
      data={[{ id: "a", title: "Ada", detail: "hidden" }]}
      getRowId={(row) => row.id}
      titleKey="title"
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  expect(m.host.querySelector('[data-row-id="a"] h3')?.textContent).toBe("Ada");
  expect(m.host.querySelector('[data-row-id="a"] p')).toBeNull();
  expect(m.host.textContent).not.toContain("hidden");
});

test("RecordCards sorts numerically without mutating data and follows replacement rows", async () => {
  const rows = [
    { id: "a", title: "Ada", score: 2 },
    { id: "b", title: "Bea", score: 10 },
  ];
  const [data, setData] = createSignal(rows);
  const m = mount(() => (
    <RecordCards
      data={data()}
      getRowId={(row) => row.id}
      titleKey="title"
      descriptionKey="score"
      initialSort={{ key: "score", descending: true }}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  const titles = () => [...m.host.querySelectorAll("h3")].map((heading) => heading.textContent);
  expect(titles()).toEqual(["Bea", "Ada"]);
  expect(rows.map((row) => row.id)).toEqual(["a", "b"]);
  setData([...rows, { id: "c", title: "Cleo", score: 20 }]);
  flush();
  await waitUntil(() => titles().length === 3);
  expect(titles()).toEqual(["Cleo", "Bea", "Ada"]);
});

test("RecordCards sections follow schema order with null last and retain sorting inside each group", async () => {
  const m = mount(() => (
    <RecordCards
      data={[
        { id: "d", title: "Done", detail: "done" },
        { id: "b", title: "Bea", detail: "open" },
        { id: "n", title: "Missing", detail: null },
        { id: "a", title: "Ada", detail: "open" },
      ]}
      getRowId={(row) => row.id}
      titleKey="title"
      descriptionKey="detail"
      initialSort={{ key: "title" }}
      groupBy={{ key: "detail", order: ["open", "done"] }}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  expect([...m.host.querySelectorAll("section h2")].map((heading) => heading.textContent)).toEqual([
    "open (2)",
    "done (1)",
    "(null) (1)",
  ]);
  expect([...m.host.querySelectorAll("h3")].map((heading) => heading.textContent)).toEqual([
    "Ada",
    "Bea",
    "Done",
    "Missing",
  ]);
});

test("RecordCards boolean groups put true before false and null last, headed Yes and No", async () => {
  const m = mount(() => (
    <RecordCards
      data={[
        { id: "f", title: "False", detail: false },
        { id: "n", title: "Null", detail: null },
        { id: "t", title: "True", detail: true },
      ]}
      getRowId={(row) => row.id}
      titleKey="title"
      descriptionKey="detail"
      groupBy={{ key: "detail" }}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  expect([...m.host.querySelectorAll("section h2")].map((heading) => heading.textContent)).toEqual([
    "Yes (1)",
    "No (1)",
    "(null) (1)",
  ]);
});

test("RecordCards date buckets ascend and follow a changed grouping configuration", async () => {
  const [bucket, setBucket] = createSignal<"day" | "month">("month");
  const m = mount(() => (
    <RecordCards
      data={[
        { id: "b", title: "October", detail: new Date(2026, 9, 8, 12) },
        { id: "n", title: "Null", detail: null },
        { id: "a", title: "September", detail: new Date(2026, 8, 30, 12) },
      ]}
      getRowId={(row) => row.id}
      titleKey="title"
      descriptionKey="detail"
      groupBy={{ key: "detail", bucket: bucket() }}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  const headers = () =>
    [...m.host.querySelectorAll("section h2")].map((heading) => heading.textContent);
  expect(headers()).toEqual(["September 2026 (1)", "October 2026 (1)", "(null) (1)"]);
  setBucket("day");
  flush();
  await waitUntil(() => headers()[0] === "Sep 30, 2026 (1)");
  expect(headers()).toEqual(["Sep 30, 2026 (1)", "Oct 8, 2026 (1)", "(null) (1)"]);
});

test.each([false, true])(
  "RecordCards preserves an existing row's input draft and mount when appending rows (grouped %s)",
  async (grouped) => {
    const a = { id: "a", title: "Ada", detail: "open" };
    const [data, setData] = createSignal([a]);
    const renders: string[] = [];
    const m = mount(() => (
      <RecordCards
        data={data()}
        getRowId={(row) => row.id}
        titleKey="title"
        descriptionKey="detail"
        groupBy={grouped ? { key: "detail" } : undefined}
        content={(row) => {
          renders.push(row.id);
          return <input aria-label={`Draft ${row.id}`} />;
        }}
      />
    ));
    mounted.push(m);
    flush();
    await tick();
    const input = m.host.querySelector<HTMLInputElement>('input[aria-label="Draft a"]')!;
    input.value = "Unsubmitted draft";
    input.focus();
    setData([
      a,
      { id: "b", title: "Bea", detail: "open" },
      { id: "c", title: "Cleo", detail: "done" },
    ]);
    flush();
    await waitUntil(() => m.host.querySelectorAll("input").length === 3);
    expect(m.host.querySelector('input[aria-label="Draft a"]')).toBe(input);
    expect(input.value).toBe("Unsubmitted draft");
    expect(document.activeElement).toBe(input);
    expect(renders.filter((id) => id === "a")).toHaveLength(1);
    if (grouped)
      expect(m.host.querySelector('[data-group="string:open"] h2')?.textContent).toBe("open (2)");
  },
);

test("RecordCards tones wrap matching enum titles and boolean descriptions; unmatched values remain plain", async () => {
  const m = mount(() => (
    <RecordCards
      data={[
        { id: "a", title: "done", detail: true },
        { id: "b", title: "open", detail: false },
      ]}
      getRowId={(row) => row.id}
      titleKey="title"
      descriptionKey="detail"
      tones={[
        { key: "title", value: "done", tone: "success" },
        { key: "detail", value: "true", tone: "warning" },
      ]}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  expect(m.host.querySelector('[data-row-id="a"] h3 .bg-success')?.textContent).toBe("done");
  // The boolean rule matches "true"; the description shows Yes and No.
  expect(m.host.querySelector('[data-row-id="a"] p .bg-warning')?.textContent).toBe("Yes");
  expect(m.host.querySelector('[data-row-id="b"] h3')?.textContent).toBe("open");
  expect(m.host.querySelector('[data-row-id="b"] p')?.textContent).toBe("No");
  expect(m.host.querySelector('[data-row-id="b"] .inline-flex')).toBeNull();
});

test("RecordCards titleHref links titles that return an href, keeps undefined ones plain, and wraps a toned title", async () => {
  const m = mount(() => (
    <RecordCards
      data={[
        { id: "a", title: "done", detail: "first" },
        { id: "b", title: "open", detail: "second" },
        { id: "c", title: "later", detail: "third" },
      ]}
      getRowId={(row) => row.id}
      titleKey="title"
      descriptionKey="detail"
      titleHref={(row) => (row.id === "c" ? undefined : `/tasks/${row.id}`)}
      tones={[{ key: "title", value: "done", tone: "success" }]}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  expect(m.host.querySelector('[data-row-id="a"] h3 a')?.getAttribute("href")).toBe("/tasks/a");
  expect(m.host.querySelector('[data-row-id="a"] h3 a .bg-success')?.textContent).toBe("done");
  expect(m.host.querySelector('[data-row-id="b"] h3 a')?.getAttribute("href")).toBe("/tasks/b");
  expect(m.host.querySelector('[data-row-id="b"] h3 a')?.textContent).toBe("open");
  expect(m.host.querySelector('[data-row-id="c"] h3 a')).toBeNull();
  expect(m.host.querySelector('[data-row-id="c"] h3')?.textContent).toBe("later");
  // The link's overlay covers the card; the description is stacked above it, so links in it work.
  const link = m.host.querySelector('[data-row-id="a"] h3 a')!;
  const description = m.host.querySelector('[data-row-id="a"] p.text-muted-foreground')!;
  expect(link.className).toContain("after:absolute");
  expect(description.textContent).toBe("first");
  expect(description.classList).toContain("relative");
  expect(description.classList).toContain("z-10");
});

test("RecordCards keeps a card's content and its local state when refetched rows keep their ids", async () => {
  const [data, setData] = createSignal([
    { id: "a", title: "Ada", detail: "one" },
    { id: "b", title: "Bea", detail: "two" },
  ]);
  let mounts = 0;
  // Row-local state, like an open Edit dialog: it lives only while the card's content stays mounted.
  const RowState = (props: { readonly id: string }) => {
    mounts++;
    const [open, setOpen] = createSignal(false);
    return (
      <button data-action={props.id} onClick={() => setOpen(true)}>
        {open() ? "Editing" : "Edit"}
      </button>
    );
  };
  const m = mount(() => (
    <RecordCards
      data={data()}
      getRowId={(row) => row.id}
      titleKey="title"
      descriptionKey="detail"
      content={(row) => (
        <>
          <RowState id={row.id} />
          <i>{row.detail}</i>
        </>
      )}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  const card = m.host.querySelector('[data-row-id="a"]')!;
  const action = () => m.host.querySelector<HTMLButtonElement>('[data-action="a"]')!;
  action().click();
  flush();
  await waitUntil(() => action().textContent === "Editing");
  expect(mounts).toBe(2);

  // A refetch: new objects with the same ids, changed values.
  setData([
    { id: "a", title: "Ada Lovelace", detail: "updated" },
    { id: "b", title: "Bea", detail: "two" },
  ]);
  flush();
  await waitUntil(() => card.querySelector("h3")?.textContent === "Ada Lovelace");
  expect(card.isConnected).toBe(true);
  expect(m.host.querySelector('[data-row-id="a"]')).toBe(card);
  expect(card.querySelector("i")?.textContent).toBe("updated");
  expect(action().textContent).toBe("Editing");
  expect(mounts).toBe(2);
});
