import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { DatePicker } from "./date-picker";

const meta = { title: "Catalog/Date Picker" } satisfies Meta;

export default meta;

/** The calendar enters as Popover does. */
const Example = () => {
  const [due, setDue] = createSignal<string | null>("2026-10-23");
  return (
    <div class="w-72 p-6">
      <DatePicker label="Due" value={due()} onChange={setDue} />
    </div>
  );
};

const until = async (ready: () => boolean, what: string): Promise<void> => {
  const deadline = Date.now() + 5000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

/** Opens the calendar on load with its trigger. */
export const Open: StoryObj<typeof meta> = {
  render: () => <Example />,
  play: async ({ canvasElement }) => {
    const selector = 'button[aria-label="Open Due calendar"]';
    await until(() => canvasElement.querySelector(selector) !== null, "the date picker");
    canvasElement.querySelector<HTMLButtonElement>(selector)!.click();
  },
};

export const Closed: StoryObj<typeof meta> = { render: () => <Example /> };
