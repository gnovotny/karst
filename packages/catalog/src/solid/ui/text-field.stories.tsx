import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  TextField,
  TextFieldDescription,
  TextFieldErrorMessage,
  TextFieldInput,
  TextFieldLabel,
  TextFieldTextArea,
} from "./text-field";

const meta = { title: "Catalog/TextField", component: TextField } satisfies Meta<typeof TextField>;

export default meta;

/** Default, with a description, invalid with its error, and disabled; on the page and on a card. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-wrap gap-8 p-6">
      {(["page", "card"] as const).map((surface) => (
        <div
          class={
            surface === "card"
              ? "flex w-72 flex-col gap-5 rounded-xl border bg-card p-4"
              : "flex w-72 flex-col gap-5"
          }
        >
          <TextField>
            <TextFieldLabel>Name ({surface})</TextFieldLabel>
            <TextFieldInput placeholder="Research agent" />
          </TextField>
          <TextField>
            <TextFieldLabel>Email</TextFieldLabel>
            <TextFieldInput type="email" placeholder="you@example.com" />
            <TextFieldDescription>Receipts go to this address.</TextFieldDescription>
          </TextField>
          <TextField validationState="invalid" defaultValue="not-an-email">
            <TextFieldLabel>Billing email</TextFieldLabel>
            <TextFieldInput type="email" />
            <TextFieldErrorMessage>Enter an email address.</TextFieldErrorMessage>
          </TextField>
          <TextField disabled defaultValue="Northwind Traders">
            <TextFieldLabel>Company</TextFieldLabel>
            <TextFieldInput />
          </TextField>
        </div>
      ))}
    </div>
  ),
};

const focusFirst = (selector: string) => ({
  play: ({ canvasElement }: { readonly canvasElement: HTMLElement }) => {
    canvasElement.querySelector<HTMLElement>(selector)?.focus();
  },
});

/** A valid input with keyboard focus: its border turns `--ring`. */
export const FocusValid: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-72 flex-col gap-5 p-6">
      <TextField>
        <TextFieldLabel>Name</TextFieldLabel>
        <TextFieldInput placeholder="Research agent" />
      </TextField>
    </div>
  ),
  ...focusFirst("input"),
};

/** An invalid input and textarea, the first with focus: focus adds a 1 px ring over the red border. */
export const FocusInvalid: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-72 flex-col gap-5 p-6">
      {(["Focused", "Unfocused"] as const).map((state) => (
        <TextField validationState="invalid" defaultValue="not-an-email">
          <TextFieldLabel>{state} billing email</TextFieldLabel>
          <TextFieldInput type="email" />
          <TextFieldErrorMessage>Enter an email address.</TextFieldErrorMessage>
        </TextField>
      ))}
    </div>
  ),
  ...focusFirst("input"),
};

/** An invalid textarea with focus. */
export const TextAreaFocusInvalid: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-80 flex-col gap-5 p-6">
      <TextField validationState="invalid">
        <TextFieldLabel>Notes</TextFieldLabel>
        <TextFieldTextArea />
        <TextFieldErrorMessage>Notes are required.</TextFieldErrorMessage>
      </TextField>
    </div>
  ),
  ...focusFirst("textarea"),
};

/** The multiline field: default, invalid and disabled. */
export const TextArea: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-80 flex-col gap-5 p-6">
      <TextField>
        <TextFieldLabel>Instructions</TextFieldLabel>
        <TextFieldTextArea placeholder="Describe the agent's role" />
        <TextFieldDescription>Shown to the agent before every task.</TextFieldDescription>
      </TextField>
      <TextField validationState="invalid">
        <TextFieldLabel>Notes</TextFieldLabel>
        <TextFieldTextArea />
        <TextFieldErrorMessage>Notes are required.</TextFieldErrorMessage>
      </TextField>
      <TextField disabled defaultValue="Ships on Mondays.">
        <TextFieldLabel>Delivery notes</TextFieldLabel>
        <TextFieldTextArea />
      </TextField>
    </div>
  ),
};
