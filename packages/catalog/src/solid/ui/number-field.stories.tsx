import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  NumberField,
  NumberFieldDecrementTrigger,
  NumberFieldDescription,
  NumberFieldGroup,
  NumberFieldIncrementTrigger,
  NumberFieldInput,
  NumberFieldLabel,
} from "./number-field";

const meta = {
  title: "Catalog/NumberField",
  component: NumberField,
} satisfies Meta<typeof NumberField>;

export default meta;

/** A number field with its step triggers, then the same field disabled. */
export const WithTriggers: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-64 flex-col gap-6 p-6">
      <NumberField class="flex flex-col gap-2" defaultValue={5} minValue={0} maxValue={10}>
        <NumberFieldLabel>Quantity</NumberFieldLabel>
        <NumberFieldGroup>
          <NumberFieldInput />
          <NumberFieldIncrementTrigger aria-label="Increase quantity" />
          <NumberFieldDecrementTrigger aria-label="Decrease quantity" />
        </NumberFieldGroup>
        <NumberFieldDescription>Between 0 and 10.</NumberFieldDescription>
      </NumberField>
      <NumberField class="flex flex-col gap-2" defaultValue={3} disabled>
        <NumberFieldLabel>Seats</NumberFieldLabel>
        <NumberFieldGroup>
          <NumberFieldInput />
          <NumberFieldIncrementTrigger aria-label="Increase seats" />
          <NumberFieldDecrementTrigger aria-label="Decrease seats" />
        </NumberFieldGroup>
      </NumberField>
    </div>
  ),
};

/** Two invalid fields, the first with focus: focus adds a 1 px ring over the red border. */
export const FocusInvalid: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-64 flex-col gap-6 p-6">
      {(["Focused", "Unfocused"] as const).map((state) => (
        <NumberField
          class="flex flex-col gap-1.5"
          defaultValue={12}
          maxValue={10}
          validationState="invalid"
        >
          <NumberFieldLabel>{state} quantity</NumberFieldLabel>
          <NumberFieldGroup>
            <NumberFieldInput />
            <NumberFieldIncrementTrigger aria-label={`Increase ${state.toLowerCase()} quantity`} />
            <NumberFieldDecrementTrigger aria-label={`Decrease ${state.toLowerCase()} quantity`} />
          </NumberFieldGroup>
        </NumberField>
      ))}
    </div>
  ),
  play: ({ canvasElement }) => {
    canvasElement.querySelector<HTMLElement>("input:not([type=hidden])")?.focus();
  },
};
