import type { JSX } from "@solidjs/web";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { RecordValue } from "./record-value";

const meta = { title: "Catalog/Composite/RecordValue" } satisfies Meta;

export default meta;

const ROWS: readonly (readonly [string, () => JSX.Element])[] = [
  ["Text", () => <RecordValue value="Quarterly report" />],
  ["Number", () => <RecordValue value={1180.5} />],
  ["Boolean", () => <RecordValue value={true} />],
  ["Date", () => <RecordValue value={new Date("2026-11-12T09:41:00Z")} />],
  ["Colored", () => <RecordValue value="pending" color="amber" />],
  [
    "Multiple enum",
    () => (
      <RecordValue
        value={["Dev", "Ana"]}
        colors={[
          { value: "Ana", color: "blue" },
          { value: "Ben", color: "green" },
          { value: "Dev", color: "purple" },
        ]}
      />
    ),
  ],
  ["Linked", () => <RecordValue value="c_81" label="Priya Natarajan" href="/customers/c_81" />],
  ["Null", () => <RecordValue value={null} />],
];

/**
 * Text, number, boolean, date, a colored value, a multiple enum's values in declared order, a
 * related record's link and null.
 */
export const Kinds: StoryObj<typeof meta> = {
  render: () => (
    <dl class="grid max-w-md grid-cols-[auto_1fr] gap-x-6 gap-y-2 p-6 text-sm">
      {ROWS.map(([label, value]) => (
        <>
          <dt class="text-muted-foreground">{label}</dt>
          <dd>{value()}</dd>
        </>
      ))}
    </dl>
  ),
};
