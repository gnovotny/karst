import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { InlineField } from "./inline-field";

const meta = { title: "Catalog/Composite/InlineField" } satisfies Meta;

export default meta;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Clicks the first button whose text starts with `prefix` once the story has rendered. */
const clickOnMount = (prefix: string, then?: string) => {
  setTimeout(() => {
    const find = (text: string) =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
        button.textContent?.trim().startsWith(text),
      );
    find(prefix)?.click();
    if (then !== undefined) setTimeout(() => find(then)?.click(), 50);
  }, 50);
};

const RECORD = { name: "Monstera", status: "active" };

/** At rest: the field's label and value as a ghost button that starts editing. */
export const Display: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-8">
      <InlineField
        id="p1"
        record={RECORD}
        field={{ name: "name", label: "Name", input: "text", required: true }}
        run={() => wait(1_200)}
      />
    </div>
  ),
};

/** Editing: the input with Cancel and Save. */
export const Editing: StoryObj<typeof meta> = {
  render: () => {
    clickOnMount("Status:");
    return (
      <div class="max-w-[420px] p-8">
        <InlineField
          id="p1"
          record={RECORD}
          field={{
            name: "status",
            label: "Status",
            input: "enum",
            required: true,
            options: ["draft", "active", "archived"],
          }}
          run={() => wait(1_200)}
        />
      </div>
    );
  },
};

/** A failed save shows its error under the input. */
export const Failure: StoryObj<typeof meta> = {
  render: () => {
    clickOnMount("Name:", "Save");
    return (
      <div class="max-w-[420px] p-8">
        <InlineField
          id="p1"
          record={RECORD}
          field={{ name: "name", label: "Name", input: "text", required: true }}
          run={async () => {
            await wait(200);
            throw new Error("The record changed since it was loaded.");
          }}
        />
      </div>
    );
  },
};
