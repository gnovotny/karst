import { Button } from "@karst/catalog";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { HoldConfirm } from "./hold-confirm";
import { OperationConfirmContext, type ConfirmOperation } from "./operation-confirmation";
import { RowDeleteConfirm } from "./row-delete-confirm";
import type { RowHoldView } from "./row-hold-view";

const meta = { title: "Helm/Hold to confirm" } satisfies Meta;

export default meta;

const REMOVE: RowHoldView = {
  scope: "row-remove",
  operationId: "dbc1_rows",
  outcome: "confirmation-required",
  collection: "orders",
  title: "Delete 2 rows in orders",
  note: "Undo will not bring these rows back.",
  action: "Delete 2 rows",
  columns: [
    { field: "customerId", label: "Customer" },
    { field: "total", label: "Total" },
  ],
  rows: [
    {
      id: "o-104",
      cells: [
        { text: "Ada Lovelace", cutBytes: null },
        { text: "48.20", cutBytes: null },
      ],
    },
    {
      id: "o-105",
      cells: [
        { text: "Grace Hopper", cutBytes: null },
        { text: "\u2014", cutBytes: null },
      ],
    },
  ],
};

const UPDATE: RowHoldView = {
  scope: "row-update",
  operationId: "dbc1_change",
  outcome: "confirmation-required",
  collection: "contacts",
  title: "Change 1 row in contacts",
  note: "Undo will not restore the old values.",
  action: "Change 1 row",
  rows: [
    {
      id: "c-7",
      label: "Maya Chen",
      changes: [
        {
          field: "employeeId",
          label: "Employee",
          before: { text: "Alex Rivera", cutBytes: null },
          after: "Taylor Brooks",
        },
        {
          field: "phone",
          label: "Phone",
          before: { text: "\u2014", cutBytes: null },
          after: "555-0142",
        },
      ],
    },
  ],
};

const declined = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 600));

const saved: ConfirmOperation = () =>
  new Promise((resolve) => setTimeout(() => resolve({ kind: "saved" }), 600));

// Helm stories get only the classes the UI stylesheet scanned; the frames are inline.
const frame = { width: "380px", padding: "12px" } as const;

/** Clicks the hold button once mounted (a press, not a hold), so the second step shows. */
const pressOnMount = (action: string) => {
  setTimeout(() => {
    document.querySelector<HTMLButtonElement>(`[data-helm-action='${action}']`)?.click();
  }, 50);
};

/** A waiting `data_remove` call's row hold: Decline, or hold Delete (press it for a second step). */
export const RowRemoval: StoryObj<typeof meta> = {
  render: () => (
    <div style={frame}>
      <OperationConfirmContext value={() => saved}>
        <RowDeleteConfirm view={REMOVE} decline={declined} />
      </OperationConfirmContext>
    </div>
  ),
};

/** A waiting `data_update` call's row hold: labels, an empty value as a dash, a reference by name. */
export const RowUpdate: StoryObj<typeof meta> = {
  render: () => (
    <div style={frame}>
      <OperationConfirmContext value={() => saved}>
        <RowDeleteConfirm view={UPDATE} decline={declined} />
      </OperationConfirmContext>
    </div>
  ),
};

/** A terminal agent's hold, no call waiting and no confirmation here: the karst confirm command. */
export const RowUpdateNoConfirm: StoryObj<typeof meta> = {
  render: () => (
    <div style={frame}>
      <RowDeleteConfirm view={UPDATE} title />
    </div>
  ),
};

/** The row hold's second step after a press: "Confirm: Delete 2 rows?" with Back and Confirm. */
export const RowRemovalSecondStep: StoryObj<typeof meta> = {
  render: () => {
    pressOnMount("confirm-row-hold");
    return (
      <div style={frame}>
        <OperationConfirmContext value={() => saved}>
          <RowDeleteConfirm view={REMOVE} />
        </OperationConfirmContext>
      </div>
    );
  },
};

/**
 * History's restore that needs confirmation (`history-panel.tsx`): Continue this restore is held;
 * the card's own Cancel stays beside it.
 */
export const RestoreConfirmation: StoryObj<typeof meta> = {
  render: () => (
    <div style={frame}>
      <section class="mt-2 space-y-2 rounded-md border border-border p-2">
        <h3 class="font-medium">Restore confirmation required</h3>
        <p>Exact target: 3f9a2c1</p>
        <ul class="list-disc pl-5">
          <li>The orders collection loses its notes field.</li>
        </ul>
        <HoldConfirm label="Continue this restore" action="continue-restore" onConfirm={() => {}} />
        <Button type="button" size="sm" variant="ghost">
          Cancel
        </Button>
      </section>
    </div>
  ),
};

/** The restore's second step, and the action while its request runs. */
export const RestoreSecondStepAndLoading: StoryObj<typeof meta> = {
  render: () => {
    pressOnMount("continue-restore");
    return (
      <div style={{ ...frame, display: "grid", gap: "16px" }}>
        <HoldConfirm label="Continue this restore" action="continue-restore" onConfirm={() => {}} />
        <HoldConfirm label="Continue this restore" loading onConfirm={() => {}} />
      </div>
    );
  },
};
