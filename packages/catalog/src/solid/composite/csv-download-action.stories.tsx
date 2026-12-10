import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { CsvDownloadAction } from "./csv-download-action";

const meta = { title: "Catalog/Composite/CsvDownloadAction" } satisfies Meta;

export default meta;

/** With a confirmation: a click opens it, and its Export CSV button loads the rows and downloads. */
export const Orders: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-6">
      <CsvDownloadAction
        label="Export orders"
        confirmation="Download all 1,204 orders as a CSV file?"
        filename="orders.csv"
        columns={[
          { key: "id", header: "Order" },
          { key: "customer", header: "Customer" },
          { key: "total", header: "Total" },
        ]}
        rows={async () => [
          { id: "1042", customer: "Sam Rivera", total: 250 },
          { id: "1043", customer: "Priya Natarajan", total: 1180.5 },
        ]}
      />
    </div>
  ),
};

/** Without a confirmation, as ExportCsvAction: a click loads the rows and downloads at once. */
export const Immediate: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-6">
      <CsvDownloadAction
        label="Export CSV"
        filename="orders.csv"
        columns={[
          { key: "id", header: "Order" },
          { key: "total", header: "Total" },
        ]}
        rows={() =>
          new Promise((resolve) => setTimeout(() => resolve([{ id: "1042", total: 250 }]), 1200))
        }
      />
    </div>
  ),
};
