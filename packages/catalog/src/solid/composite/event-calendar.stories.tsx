import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { EventCalendar } from "./event-calendar";

const meta = { title: "Catalog/Composite/EventCalendar" } satisfies Meta;

export default meta;

type Meeting = { id: string; title: string; at: Date };

const at = (instant: string) => new Date(instant);
const MEETINGS: Meeting[] = [
  { id: "m1", title: "Kickoff", at: at("2026-11-02T09:30:00") },
  { id: "m2", title: "Design review", at: at("2026-11-04T14:00:00") },
  { id: "m4", title: "Standup", at: at("2026-11-16T09:00:00") },
  {
    id: "m5",
    title: "Customer call with a long name that truncates",
    at: at("2026-11-16T11:00:00"),
  },
  { id: "m6", title: "Retro", at: at("2026-11-16T16:00:00") },
  { id: "m7", title: "Drinks", at: at("2026-11-16T18:30:00") },
  { id: "m8", title: "Planning", at: at("2026-11-23T10:00:00") },
  { id: "m10", title: "December offsite", at: at("2026-12-03T09:00:00") },
];

type Deadline = { id: string; title: string; due: Date };

/** Days stored as UTC midnight, as a date field keeps them. */
const DEADLINES: Deadline[] = [
  { id: "d1", title: "Invoice run", due: new Date(Date.UTC(2026, 10, 2)) },
  { id: "d2", title: "Tax filing", due: new Date(Date.UTC(2026, 10, 16)) },
  { id: "d3", title: "Month end", due: new Date(Date.UTC(2026, 10, 30)) },
];

/** November 2026 with a busy day behind "+3 more"; clicking an event selects it. */
export const Month: StoryObj<typeof meta> = {
  render: () => {
    const [selected, setSelected] = createSignal<string>();
    return (
      <div class="p-6">
        <EventCalendar
          data={MEETINGS}
          getRowId={(row) => row.id}
          dateKey="at"
          titleKey="title"
          initialDate="2026-11"
          selectedId={selected()}
          onOpen={setSelected}
        />
      </div>
    );
  },
};

/** Date-only events: no times, and each on its own day in every time zone. Events link. */
export const Days: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-6">
      <EventCalendar
        data={DEADLINES}
        getRowId={(row) => row.id}
        dateKey="due"
        titleKey="title"
        dateOnly
        initialDate="2026-11"
        eventHref={(row) => `#deadline-${row.id}`}
      />
    </div>
  ),
};

/** The week of November 16 with every event of its busy day; Month switches to the grid. */
export const Week: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-6">
      <EventCalendar
        data={MEETINGS}
        getRowId={(row) => row.id}
        dateKey="at"
        titleKey="title"
        initialView="week"
        initialDate="2026-11-16"
      />
    </div>
  ),
};
