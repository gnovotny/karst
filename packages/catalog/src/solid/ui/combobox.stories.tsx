import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  Combobox,
  ComboboxContent,
  ComboboxControl,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemLabel,
  ComboboxTrigger,
} from "./combobox";

const FRUITS = ["Apple", "Banana", "Cherry", "Grape"];

const meta = { title: "Catalog/Combobox" } satisfies Meta;

export default meta;

const Field = (props: {
  readonly label: string;
  readonly invalid?: boolean;
  readonly disabled?: boolean;
}) => (
  <Combobox
    options={FRUITS}
    placeholder="Search fruit"
    disabled={props.disabled}
    validationState={props.invalid === true ? "invalid" : "valid"}
    itemComponent={(item) => (
      <ComboboxItem item={item.item}>
        <ComboboxItemLabel>{item.item.rawValue}</ComboboxItemLabel>
      </ComboboxItem>
    )}
  >
    <ComboboxControl aria-label={props.label}>
      <ComboboxInput />
      <ComboboxTrigger aria-label={`Show ${props.label.toLowerCase()} options`} />
    </ComboboxControl>
    <ComboboxContent />
  </Combobox>
);

/** Default, invalid and disabled, on the page and on a card. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-wrap gap-8 p-6">
      {(["page", "card"] as const).map((surface) => (
        <div
          class={
            surface === "card"
              ? "flex w-64 flex-col gap-5 rounded-xl border bg-card p-4"
              : "flex w-64 flex-col gap-5"
          }
        >
          <Field label={`Fruit on the ${surface}`} />
          <Field label="Required fruit" invalid />
          <Field label="Locked fruit" disabled />
        </div>
      ))}
    </div>
  ),
};

const focusInput = {
  play: ({ canvasElement }: { readonly canvasElement: HTMLElement }) => {
    canvasElement.querySelector<HTMLElement>("input")?.focus();
  },
};

/** A valid combobox with focus in its input: the control's border turns `--ring`. */
export const FocusValid: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-64 flex-col gap-5 p-6">
      <Field label="Fruit" />
    </div>
  ),
  ...focusInput,
};

/** Two invalid comboboxes, the first with focus: focus adds a 1 px ring over the red border. */
export const FocusInvalid: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-64 flex-col gap-5 p-6">
      <Field label="Focused fruit" invalid />
      <Field label="Unfocused fruit" invalid />
    </div>
  ),
  ...focusInput,
};

/** The list open on load, as a press on the trigger opens it: it enters as Select's list does. */
export const Open: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-64 flex-col gap-5 p-6">
      <Field label="Fruit" />
    </div>
  ),
  play: ({ canvasElement }) => {
    const trigger = canvasElement.querySelector<HTMLElement>(
      'button[aria-label="Show fruit options"]',
    );
    if (trigger === null) throw new Error("combobox trigger not rendered");
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    trigger.click();
  },
};
