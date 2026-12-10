import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { createSignal } from "solid-js";

import { Button } from "../ui/button";
import { DataTable } from "./data-table";
import { LoadingState } from "./loading-state";

const meta = { title: "Catalog/Composite/DataTable" } satisfies Meta;

export default meta;

type Order = {
  readonly id: string;
  readonly customer: string;
  readonly status: "paid" | "pending" | "refunded";
  readonly total: number;
  readonly placedAt: Date;
};

const ORDERS: readonly Order[] = [
  {
    id: "1042",
    customer: "Sam Rivera",
    status: "paid",
    total: 250,
    placedAt: new Date("2026-11-02T09:41:00Z"),
  },
  {
    id: "1043",
    customer: "Priya Natarajan",
    status: "pending",
    total: 1180.5,
    placedAt: new Date("2026-11-03T14:05:00Z"),
  },
  {
    id: "1044",
    customer: "Jonas Becker",
    status: "refunded",
    total: 75,
    placedAt: new Date("2026-11-04T11:20:00Z"),
  },
  {
    id: "1045",
    customer: "Aiko Tanaka",
    status: "paid",
    total: 420,
    placedAt: new Date("2026-11-05T16:48:00Z"),
  },
  {
    id: "1046",
    customer: "Lucía Fernández",
    status: "paid",
    total: 96.4,
    placedAt: new Date("2026-11-06T08:12:00Z"),
  },
  {
    id: "1047",
    customer: "Tomás Novák",
    status: "pending",
    total: 310,
    placedAt: new Date("2026-11-07T19:30:00Z"),
  },
  {
    id: "1048",
    customer: "Grace Okafor",
    status: "paid",
    total: 1520,
    placedAt: new Date("2026-11-08T10:02:00Z"),
  },
];

const COLUMNS = [
  { key: "id", header: "Order" },
  { key: "customer", header: "Customer" },
  { key: "status", header: "Status" },
  { key: "total", header: "Total" },
] as const;

const COLORS = [
  { key: "status", value: "paid", color: "green" },
  { key: "status", value: "pending", color: "amber" },
  { key: "status", value: "refunded", color: "gray" },
] as const;

/** Search, sortable headers sorted by total, colored status, selection and pagination. */
export const Orders: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-3xl p-6">
      <DataTable
        data={ORDERS}
        columns={COLUMNS}
        colors={COLORS}
        getRowId={(row) => row.id}
        initialSort={{ key: "total", descending: true }}
        searchPlaceholder="Search orders"
        selectable
        pageSize={5}
      />
    </div>
  ),
};

/** Grouped by status, with rows-per-page options. */
export const Grouped: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-3xl p-6">
      <DataTable
        data={ORDERS}
        columns={COLUMNS}
        colors={COLORS}
        groupBy={{ key: "status" }}
        pageSizeOptions={[10, 25]}
      />
    </div>
  ),
};

/** No rows at all: the empty state titled by emptyText. */
export const Empty: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-3xl p-6">
      <DataTable data={[]} columns={COLUMNS} emptyText="No orders yet." searchable />
    </div>
  ),
};

/** A search that matches nothing: No matches, with Clear search. */
export const NoMatches: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-3xl p-6">
      <DataTable data={ORDERS} columns={COLUMNS} searchPlaceholder="Search orders" />
    </div>
  ),
  play: ({ canvasElement }) => {
    const input = canvasElement.querySelector<HTMLInputElement>("input[type=search]")!;
    input.value = "zzz";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  },
};

/** Two rows selected: the bar with the count, a bulk action and Clear replaces the search. */
export const Selected: StoryObj<typeof meta> = {
  render: () => {
    const [selected, setSelected] = createSignal<readonly string[]>(["1042", "1044"]);
    return (
      <div class="max-w-3xl p-6">
        <DataTable
          data={ORDERS}
          columns={COLUMNS}
          colors={COLORS}
          getRowId={(row) => row.id}
          searchPlaceholder="Search orders"
          selectable
          selectedIds={selected()}
          onSelectionChange={(rows) => setSelected(rows.map((row) => row.id))}
          bulkActions={
            <Button variant="secondary" size="sm">
              Mark paid
            </Button>
          }
          pageSize={5}
        />
      </div>
    );
  },
};

/** The second page: the pager reads 6-8 of 8. */
export const Paged: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-3xl p-6">
      <DataTable data={ORDERS} columns={COLUMNS} colors={COLORS} pageSize={5} />
    </div>
  ),
  play: ({ canvasElement }) => {
    canvasElement.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')?.click();
  },
};

/** While the rows load, a template shows LoadingState rows after its 360 ms grace. */
export const Loading: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-3xl p-6">
      <LoadingState shape="rows" label="Loading orders..." />
    </div>
  ),
};
