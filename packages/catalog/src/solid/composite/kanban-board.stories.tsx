import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "../ui/button";
import { KanbanBoard } from "./kanban-board";

const meta = { title: "Catalog/Composite/KanbanBoard" } satisfies Meta;

export default meta;

type Task = { id: string; title: string; status: string | null; owner: string };

const NONE = "";
const COLUMNS = [
  { id: "todo", label: "To do", color: "blue" },
  { id: "doing", label: "Doing", color: "amber" },
  { id: "done", label: "Done", color: "green" },
  { id: NONE, label: "No status" },
] as const;

const TASKS: Task[] = [
  ...Array.from({ length: 12 }, (_, index) => ({
    id: `t${index + 1}`,
    title: ["Draft brief", "Call supplier", "Review invoice", "Plan sprint"][index % 4]!,
    status: "todo",
    owner: ["Ana", "Ben", "Cy"][index % 3]!,
  })),
  { id: "t13", title: "Write release notes", status: "doing", owner: "Ben" },
  { id: "t14", title: "Ship release", status: "done", owner: "Ana" },
  { id: "t15", title: "Pick a venue", status: null, owner: "Cy" },
];

/** Three colored columns and one for no status; To do is the longest, and the other columns stretch to its height. */
export const Board: StoryObj<typeof meta> = {
  render: () => {
    const [rows, setRows] = createSignal(TASKS);
    return (
      <div class="p-6">
        <KanbanBoard
          columns={COLUMNS}
          data={rows()}
          getRowId={(row) => row.id}
          getColumnId={(row) => row.status ?? NONE}
          titleKey="title"
          descriptionKey="owner"
          onMove={(id, column) => {
            setRows((list) =>
              list.map((row) => (row.id === id ? { ...row, status: column || null } : row)),
            );
          }}
        />
      </div>
    );
  },
};

/**
 * A slow update: the card stays where it was dropped while it saves. Moving a card to Done fails,
 * and the card goes back with the error above the board.
 */
export const SavingAndFailed: StoryObj<typeof meta> = {
  render: () => {
    const [rows, setRows] = createSignal(TASKS.slice(10));
    return (
      <div class="p-6">
        <KanbanBoard
          columns={COLUMNS.slice(0, 3)}
          data={rows()}
          getRowId={(row) => row.id}
          getColumnId={(row) => row.status ?? NONE}
          titleKey="title"
          content={(row) => (
            <Button variant="secondary" size="xs">
              Open {row.owner}'s task
            </Button>
          )}
          onMove={async (id, column) => {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            if (column === "done") throw new Error("Only the owner can close a task.");
            setRows((list) =>
              list.map((row) => (row.id === id ? { ...row, status: column } : row)),
            );
          }}
        />
      </div>
    );
  },
};
