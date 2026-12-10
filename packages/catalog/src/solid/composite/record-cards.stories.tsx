import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { LoadingState } from "./loading-state";
import { RecordCards } from "./record-cards";

const meta = { title: "Catalog/Composite/RecordCards" } satisfies Meta;

export default meta;

const PROJECTS = [
  { id: "p1", name: "Checkout redesign", owner: "Sam Rivera", status: "active" },
  { id: "p2", name: "Warehouse sync", owner: "Jonas Becker", status: "blocked" },
  { id: "p3", name: "Loyalty emails", owner: "Aiko Tanaka", status: "active" },
  { id: "p4", name: "Tax report 2026", owner: "Grace Okafor", status: "done" },
];

const COLORS = [
  { key: "status", value: "active", color: "green" },
  { key: "status", value: "blocked", color: "red" },
  { key: "status", value: "done", color: "gray" },
] as const;

/** Linked titles, a description and per-row content. */
export const Projects: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-3xl p-6">
      <RecordCards
        class="sm:grid-cols-2"
        data={PROJECTS}
        getRowId={(row) => row.id}
        titleKey="name"
        titleHref={(row) => `/projects/${row.id}`}
        descriptionKey="owner"
        content={(row) => <p class="text-sm text-muted-foreground">Status: {row.status}</p>}
      />
    </div>
  ),
};

/** Grouped by a colored status, then an empty list. */
export const GroupedAndEmpty: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex max-w-3xl flex-col gap-8 p-6">
      <RecordCards
        data={PROJECTS}
        getRowId={(row) => row.id}
        titleKey="name"
        descriptionKey="status"
        colors={COLORS}
        groupBy={{ key: "status" }}
      />
      <RecordCards
        data={[] as typeof PROJECTS}
        getRowId={(row) => row.id}
        titleKey="name"
        emptyText="No projects yet."
      />
    </div>
  ),
};

/** While the cards load, a template shows six LoadingState cards after its 360 ms grace. */
export const Loading: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-4xl p-6">
      <LoadingState shape="cards" />
    </div>
  ),
};
