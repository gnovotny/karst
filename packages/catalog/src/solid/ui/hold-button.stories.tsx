import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "./button";
import { HoldButton } from "./hold-button";

const meta = { title: "Catalog/HoldButton" } satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

const HINT = "Hold the button to confirm, or press it to confirm in a second step.";

/**
 * A held danger action with its hint: hold to delete; a press asks again in place, with Back and
 * Confirm. The log under it says what ran.
 */
export const Default: Story = {
  render: () => {
    const [asking, setAsking] = createSignal(false);
    const [log, setLog] = createSignal("Nothing ran yet.");
    return (
      <div class="grid max-w-md gap-3 p-8">
        {asking() ? (
          <fieldset class="grid gap-2">
            <legend class="text-sm font-medium">Confirm: Delete the staging database?</legend>
            <div class="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => setAsking(false)}>
                Back
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => {
                  setAsking(false);
                  setLog("Deleted in the second step.");
                }}
              >
                Confirm
              </Button>
            </div>
          </fieldset>
        ) : (
          <div class="grid justify-items-start gap-1">
            <HoldButton
              size="sm"
              variant="destructive"
              aria-describedby="hold-hint"
              onHold={() => setLog("Deleted by holding.")}
              onPress={() => setAsking(true)}
            >
              Delete
            </HoldButton>
            <span id="hold-hint" class="text-xs text-muted-foreground">
              {HINT}
            </span>
          </div>
        )}
        <p class="text-sm text-muted-foreground" data-hold-log="">
          {log()}
        </p>
      </div>
    );
  },
};

/** Every Button variant held the same way; a tint of the label's colour rises from the bottom. */
export const Variants: Story = {
  render: () => (
    <div class="flex flex-wrap items-center gap-3 p-8">
      {(["default", "destructive", "secondary", "outline", "ghost"] as const).map((variant) => (
        <HoldButton variant={variant} onHold={() => {}} onPress={() => {}}>
          Hold {variant}
        </HoldButton>
      ))}
      <HoldButton size="sm" variant="destructive" onHold={() => {}} onPress={() => {}}>
        Small
      </HoldButton>
    </div>
  ),
};

/** Disabled, and loading after a hold ran: neither starts a hold. */
export const DisabledAndLoading: Story = {
  render: () => (
    <div class="flex flex-wrap items-center gap-3 p-8">
      <HoldButton variant="destructive" disabled onHold={() => {}} onPress={() => {}}>
        Delete
      </HoldButton>
      <HoldButton variant="destructive" loading onHold={() => {}} onPress={() => {}}>
        Delete
      </HoldButton>
    </div>
  ),
};
