import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { ConfirmedAction } from "./confirmed-action";

const meta = { title: "Catalog/Composite/ConfirmedAction" } satisfies Meta;

export default meta;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Without `hold`: the button opens the confirmation dialog. */
export const Default: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-8">
      <ConfirmedAction
        variant="destructive"
        label="Delete project"
        confirmation="Delete Apollo and its 12 tasks? This cannot be undone."
        run={() => wait(600)}
      />
    </div>
  ),
};

/**
 * With `hold`: holding runs the action, the confirmation and the hold hint sit under the button, and
 * a press opens the same dialog.
 */
export const Hold: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid max-w-md gap-8 p-8">
      <ConfirmedAction
        hold
        variant="destructive"
        label="Delete project"
        confirmation="Delete Apollo and its 12 tasks? This cannot be undone."
        run={() => wait(600)}
      />
      <ConfirmedAction
        hold
        label="Publish release"
        confirmation="Publish 2.4.0 to every customer now."
        run={() => wait(600)}
      />
    </div>
  ),
};

/** A held run that fails shows its error under the button. */
export const HoldFailure: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-md p-8">
      <ConfirmedAction
        hold
        variant="destructive"
        label="Delete project"
        confirmation="Delete Apollo and its 12 tasks? This cannot be undone."
        run={async () => {
          await wait(300);
          throw new Error("KST_DATA_CHANGE_REFUSED: the project changed since you opened it.");
        }}
      />
    </div>
  ),
};
