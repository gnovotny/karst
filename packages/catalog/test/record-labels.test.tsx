// @vitest-environment jsdom
/**
 * Relationship labels in record composites: a
 * `labels: true` row's `_labels[storedKey]` entry replaces the id's text, links to the related
 * record page when the running revision has one, and is what DataTable sorts and searches.
 */
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { DataTable } from "../src/solid/composite/data-table";
import { DetailList } from "../src/solid/composite/detail-list";
import { RecordCards } from "../src/solid/composite/record-cards";
import { RecordTimeline } from "../src/solid/composite/record-timeline";
import { RecordValue } from "../src/solid/composite/record-value";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

/** Publishes one record route per collection as a live revision does (`karst.record-routes.v1`). */
function publishRecordRoutes(routes: ReadonlyMap<string, string> | undefined): void {
  const realm = globalThis as Record<PropertyKey, unknown>;
  const key = Symbol.for("karst.record-routes.v1");
  realm[key] ??= { revision: 1, current: undefined, listeners: new Set<() => void>() };
  const registry = realm[key] as {
    current: ReadonlyMap<string, readonly string[]> | undefined;
    listeners: Set<() => void>;
  };
  registry.current =
    routes === undefined
      ? undefined
      : new Map([...routes].map(([collection, path]) => [collection, [path]]));
  for (const listener of [...registry.listeners]) listener();
}

type Task = {
  id: string;
  title: string;
  ownerId: string | null;
  _labels?: Record<string, { label: unknown; collection: string; field?: string }>;
  _label?: unknown;
};
const owner = (label: string) =>
  ({ ownerId: { label, collection: "people" } }) satisfies Task["_labels"];
// Ids order opposite to labels: z1 is Ada, a9 is Grace.
const TASKS: Task[] = [
  { id: "t1", title: "Write", ownerId: "a9", _labels: owner("Grace"), _label: "Write" },
  { id: "t2", title: "Ship", ownerId: "z1", _labels: owner("Ada"), _label: "Ship" },
  { id: "t3", title: "Plan", ownerId: null, _labels: {}, _label: "Plan" },
];
/** Created client-side before refetch: no `_labels`. */
const OPTIMISTIC: Task = { id: "t4", title: "Draft", ownerId: "a9" };

const mounted: Array<{ dispose: () => void }> = [];
let restore: () => void;
beforeAll(() => {
  restore = installCatalogDomShims();
});
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  publishRecordRoutes(undefined);
});
afterAll(() => restore());

const settle = async () => {
  flush();
  await tick();
};
const anchors = (host: ParentNode) =>
  [...host.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);

describe("RecordValue", () => {
  test("a label replaces the value's text and an href wraps it in a link", async () => {
    const m = mount(() => (
      <>
        <p>
          <RecordValue value="z1" />
        </p>
        <p>
          <RecordValue value="z1" label="Ada" />
        </p>
        <p>
          <RecordValue value="z1" label={new Date("2026-10-04T00:00:00.000Z")} href="/people/z1" />
        </p>
      </>
    ));
    mounted.push(m);
    await settle();
    expect([...m.host.querySelectorAll("p")].map((p) => p.textContent)).toEqual([
      "z1",
      "Ada",
      "Oct 4, 2026",
    ]);
    expect(anchors(m.host)).toEqual([["Oct 4, 2026", "/people/z1"]]);
  });

  test("a boolean label, such as a related record's boolean title, reads Yes or No", async () => {
    const m = mount(() => (
      <>
        <p>
          <RecordValue value="z1" label={true} />
        </p>
        <p>
          <RecordValue value="z2" label={false} href="/people/z2" />
        </p>
      </>
    ));
    mounted.push(m);
    await settle();
    expect([...m.host.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["Yes", "No"]);
    expect(anchors(m.host)).toEqual([["No", "/people/z2"]]);
  });
});

describe("DataTable", () => {
  const table = () => (
    <DataTable
      data={[...TASKS, OPTIMISTIC]}
      getRowId={(row) => row.id}
      columns={[
        { key: "title", header: "Title" },
        { key: "ownerId", header: "Owner" },
      ]}
      searchable
    />
  );
  const owners = (host: HTMLElement) =>
    [...host.querySelectorAll("tbody tr")].map((row) => row.children[1]?.textContent ?? "");

  test("relationship cells show labels linked to the record page; an unlabelled row shows its id", async () => {
    publishRecordRoutes(new Map([["people", "/people/:id"]]));
    const m = mount(table);
    mounted.push(m);
    await settle();
    expect(owners(m.host)).toEqual(["Grace", "Ada", "", "a9"]);
    expect(anchors(m.host)).toEqual([
      ["Grace", "/people/a9"],
      ["Ada", "/people/z1"],
    ]);
  });

  test("without a record page labels are plain text, and links follow a later publication", async () => {
    publishRecordRoutes(new Map([["projects", "/projects/:id"]]));
    const m = mount(table);
    mounted.push(m);
    await settle();
    expect(owners(m.host)).toEqual(["Grace", "Ada", "", "a9"]);
    expect(m.host.querySelectorAll("a")).toHaveLength(0);
    publishRecordRoutes(new Map([["people", "/people/:id"]]));
    await waitUntil(() => m.host.querySelectorAll("a").length === 2);
    expect(anchors(m.host)).toEqual([
      ["Grace", "/people/a9"],
      ["Ada", "/people/z1"],
    ]);
  });

  test("a record page addressed by the title links labels that are titles; one labelled by id stays plain", async () => {
    publishRecordRoutes(new Map([["people", "/people/:name"]]));
    const m = mount(() => (
      <DataTable
        data={[
          {
            id: "t1",
            ownerId: "a9",
            _labels: { ownerId: { label: "Grace Hopper", collection: "people", field: "name" } },
          },
          { id: "t2", ownerId: "z1", _labels: { ownerId: { label: "z1", collection: "people" } } },
        ]}
        getRowId={(row) => row.id}
        columns={[{ key: "ownerId", header: "Owner" }]}
      />
    ));
    mounted.push(m);
    await settle();
    expect(anchors(m.host)).toEqual([["Grace Hopper", "/people/grace-hopper"]]);
  });

  test("sorts and searches a relationship column by its label", async () => {
    const m = mount(table);
    mounted.push(m);
    await settle();
    const sortOwner = [...m.host.querySelectorAll<HTMLButtonElement>("thead button")].find((b) =>
      b.textContent?.includes("Owner"),
    )!;
    sortOwner.click();
    // By label: "", Ada, Grace, then the optimistic row's id "a9" (by id it would be "", a9, a9, z1).
    await waitUntil(() => owners(m.host)[1] === "Ada");
    expect(owners(m.host)).toEqual(["", "Ada", "Grace", "a9"]);
    const search = m.host.querySelector<HTMLInputElement>('input[placeholder="Search"]')!;
    search.value = "gra";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await waitUntil(() => owners(m.host).length === 1);
    expect(owners(m.host)).toEqual(["Grace"]);
    search.value = "z1";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await waitUntil(() => m.host.textContent?.includes("No matches.") ?? false);
  });
});

describe("DetailList", () => {
  test("shows the label linked to its record page under readable labels and omits id, _labels and _label", async () => {
    publishRecordRoutes(new Map([["people", "/people/:id"]]));
    const m = mount(() => (
      <>
        <DetailList record={TASKS[0]} />
        <DetailList record={OPTIMISTIC} />
      </>
    ));
    mounted.push(m);
    await settle();
    const [labelled, optimistic] = [...m.host.querySelectorAll("dl")];
    expect([...labelled!.querySelectorAll("dt")].map((node) => node.textContent)).toEqual([
      "Title",
      "Owner",
    ]);
    expect([...labelled!.querySelectorAll("dd")].map((node) => node.textContent)).toEqual([
      "Write",
      "Grace",
    ]);
    expect(anchors(labelled!)).toEqual([["Grace", "/people/a9"]]);
    expect([...optimistic!.querySelectorAll("dd")].map((node) => node.textContent)).toEqual([
      "Draft",
      "a9",
    ]);
    expect(optimistic!.querySelector("a")).toBeNull();
  });
});

describe("RecordCards and RecordTimeline", () => {
  test("cards show labelled descriptions, sort by label, and keep a relationship title's link single", async () => {
    publishRecordRoutes(new Map([["people", "/people/:id"]]));
    const m = mount(() => (
      <>
        <RecordCards
          data={[...TASKS, OPTIMISTIC]}
          getRowId={(row) => row.id}
          titleKey="title"
          descriptionKey="ownerId"
          initialSort={{ key: "ownerId" }}
        />
        <RecordCards
          data={TASKS.slice(0, 1)}
          getRowId={(row) => `owner-${row.id}`}
          titleKey="ownerId"
          titleHref={(row) => `/tasks/${row.id}`}
        />
      </>
    ));
    mounted.push(m);
    await settle();
    const cards = [...m.host.querySelectorAll("[data-row-id^=t]")];
    expect(cards.map((card) => card.querySelector("h3")?.textContent)).toEqual([
      "Plan",
      "Ship",
      "Write",
      "Draft",
    ]);
    expect(cards.map((card) => card.querySelector("p")?.textContent)).toEqual([
      "",
      "Ada",
      "Grace",
      "a9",
    ]);
    const titled = m.host.querySelector('[data-row-id="owner-t1"]')!;
    expect(anchors(titled)).toEqual([["Grace", "/tasks/t1"]]);
  });

  test("timeline titles and descriptions show labels", async () => {
    publishRecordRoutes(new Map([["people", "/people/:id"]]));
    const rows = [{ ...TASKS[0]!, due: new Date("2026-10-04T00:00:00.000Z") }];
    const m = mount(() => (
      <RecordTimeline
        data={rows}
        getRowId={(row) => row.id}
        dateKey="due"
        titleKey="ownerId"
        descriptionKey="title"
      />
    ));
    mounted.push(m);
    await settle();
    expect(anchors(m.host)).toEqual([["Grace", "/people/a9"]]);
    expect(m.host.querySelector("p")?.textContent).toBe("Write");
  });
});
