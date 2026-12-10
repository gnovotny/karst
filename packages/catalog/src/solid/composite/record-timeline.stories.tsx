import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { RecordTimeline } from "./record-timeline";

const meta = { title: "Catalog/Composite/RecordTimeline" } satisfies Meta;

export default meta;

const EVENTS = [
  {
    id: "e1",
    title: "Order placed",
    note: "Two items, paid by card",
    at: new Date("2026-11-12T09:41:00Z"),
  },
  { id: "e2", title: "Shipped", note: "Tracking 1Z 999 AA1", at: new Date("2026-11-13T16:05:00Z") },
  { id: "e3", title: "Delivery booked", note: "Friday", at: new Date("2026-11-15T00:00:00Z") },
  { id: "e4", title: "Gift note added", note: "No date recorded", at: null },
];

/** Newest first with descriptions, a picked day, an undated row last; then empty. */
export const Events: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex max-w-md flex-col gap-8 p-6">
      <RecordTimeline
        data={EVENTS}
        getRowId={(row) => row.id}
        dateKey="at"
        titleKey="title"
        descriptionKey="note"
      />
      <RecordTimeline
        data={[] as typeof EVENTS}
        getRowId={(row) => row.id}
        dateKey="at"
        titleKey="title"
      />
    </div>
  ),
};

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);
const daysAgo = (days: number) => {
  const local = new Date();
  local.setDate(local.getDate() - days);
  // A picked day is stored at UTC midnight.
  return new Date(Date.UTC(local.getFullYear(), local.getMonth(), local.getDate()));
};
const DAYS = [
  { id: "d1", title: "Refund approved", note: "By Priya", at: hoursAgo(1) },
  { id: "d2", title: "Refund requested", note: "Damaged on arrival", at: hoursAgo(3) },
  { id: "d3", title: "Delivered", note: "Left at the front door", at: hoursAgo(26) },
  { id: "d4", title: "Delivery booked", note: "A picked day: no time", at: daysAgo(4) },
  { id: "d5", title: "Account created", note: "Last year", at: new Date("2025-03-08T10:20:00Z") },
  { id: "d6", title: "Imported", note: "No date recorded", at: null },
];

/** Day headings: Today and Yesterday with times, a picked day, last year, and No date. */
export const DayHeadings: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-md p-6">
      <RecordTimeline
        data={DAYS}
        getRowId={(row) => row.id}
        dateKey="at"
        titleKey="title"
        descriptionKey="note"
      />
    </div>
  ),
};
