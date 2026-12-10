import { onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { toaster } from "@kobalte/core/toast";

import { Button } from "./button";
import { Toaster, showToast, showToastPromise } from "./toast";

export default {
  title: "Catalog/Toast",
  component: Toaster,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Toaster>;

type Raised = Parameters<typeof showToast>[0];

/**
 * Events from one pass of a Karst project's edit, gate and deliver loop, each with the variant a
 * screen would raise it as.
 */
const LOOP_EVENTS: Readonly<Record<string, Raised>> = {
  delivered: {
    variant: "success",
    title: "Revision 42 delivered",
    description: "The server restarted and 3 open browsers picked it up.",
  },
  queued: {
    title: "Candidate queued",
    description: "The gate starts on it once revision 41 settles.",
  },
  secrets: {
    variant: "warning",
    title: ".env changed outside the gate",
    description: "New values apply from each route's next request.",
  },
  refused: {
    variant: "error",
    title: "Revision 43 refused",
    description: "orders.tsx: Property 'total' does not exist on type 'Order'.",
  },
  dropped: {
    variant: "destructive",
    title: "Table invoices dropped",
    description: "412 rows went with it.",
  },
};

/** Settles after `ms`: with the revision number when the gate admits it, else with its refusal. */
function gateRun(admits: boolean, ms: number): Promise<number> {
  return new Promise((resolve, reject) => {
    setTimeout(() => (admits ? resolve(44) : reject(new Error("2 lint errors"))), ms);
  });
}

function raiseGateRun(admits: boolean): void {
  void showToastPromise(gateRun(admits, 1_800), {
    loading: "Gate is checking the candidate…",
    success: (revision: number) => `Revision ${revision} admitted`,
    error: (error: Error) => `Gate refused: ${error.message}`,
  });
}

/** A labelled control that raises toasts when pressed. */
interface Trigger {
  readonly label: string;
  readonly raise: () => void;
}

/**
 * A story whose page hosts the Toaster above a row of triggers. Leaving the story empties the
 * shared toast queue; `onMount` runs once the page is up.
 */
function toastStory(
  triggers: readonly Trigger[],
  onMount?: () => void,
): StoryObj<Meta<typeof Toaster>> {
  return {
    render: () => {
      onCleanup(() => toaster.clear());
      onMount?.();
      return (
        <div class="flex min-h-screen flex-col items-start gap-4 bg-background p-8 text-foreground">
          <div class="flex flex-wrap gap-2">
            {triggers.map((trigger) => (
              <Button variant="secondary" size="sm" onClick={trigger.raise}>
                {trigger.label}
              </Button>
            ))}
          </div>
          <Toaster />
        </div>
      );
    },
  };
}

/** One trigger per loop event, and one that raises three in a row to build the stack. */
export const LoopEvents = toastStory([
  ...Object.entries(LOOP_EVENTS).map(([label, event]) => ({
    label,
    raise: () => showToast(event),
  })),
  {
    label: "Queue, refuse, deliver",
    raise: () => {
      for (const name of ["queued", "refused", "delivered"]) showToast(LOOP_EVENTS[name]!);
    },
  },
]);

/** A loading toast that turns into the gate's verdict in place. */
export const GateVerdict = toastStory([
  { label: "Gate admits", raise: () => raiseGateRun(true) },
  { label: "Gate refuses", raise: () => raiseGateRun(false) },
]);

/** All five variants raised on mount, a quarter second apart, and held for an hour. */
export const Pinned = toastStory([], () => {
  const timers = Object.values(LOOP_EVENTS).map((event, index) =>
    setTimeout(() => showToast({ ...event, duration: 3_600_000 }), 250 * (index + 1)),
  );
  onCleanup(() => {
    for (const timer of timers) clearTimeout(timer);
  });
});
