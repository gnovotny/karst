import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  Select,
  SelectContent,
  SelectDescription,
  SelectErrorMessage,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "./select";

const PROVIDERS = ["OpenAI", "Anthropic", "A provider with a long name that does not fit"];

const meta = { title: "Catalog/Select" } satisfies Meta;

export default meta;

const Field = (props: {
  readonly label: string;
  readonly defaultValue?: string;
  readonly description?: string;
  readonly error?: string;
  readonly disabled?: boolean;
}) => (
  <Select
    class="flex flex-col gap-1.5"
    options={PROVIDERS}
    placeholder="Choose a provider"
    defaultValue={props.defaultValue}
    disabled={props.disabled}
    validationState={props.error === undefined ? "valid" : "invalid"}
    itemComponent={(item) => <SelectItem item={item.item}>{item.item.rawValue}</SelectItem>}
  >
    <SelectLabel>{props.label}</SelectLabel>
    <SelectTrigger>
      <SelectValue<string>>{(state) => state.selectedOption()}</SelectValue>
    </SelectTrigger>
    {props.description === undefined ? null : (
      <SelectDescription>{props.description}</SelectDescription>
    )}
    {props.error === undefined ? null : <SelectErrorMessage>{props.error}</SelectErrorMessage>}
    <SelectContent />
  </Select>
);

/** Placeholder, a value with a description, a long value cut with an ellipsis, invalid and disabled. */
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
          <Field label={`Provider (${surface})`} />
          <Field
            label="Default provider"
            defaultValue="Anthropic"
            description="Used for new chats."
          />
          <Field label="Fallback" defaultValue="A provider with a long name that does not fit" />
          <Field label="Billing provider" error="Choose a provider." />
          <Field label="Locked provider" defaultValue="OpenAI" disabled />
        </div>
      ))}
    </div>
  ),
};

const focusTrigger = {
  play: ({ canvasElement }: { readonly canvasElement: HTMLElement }) => {
    canvasElement.querySelector<HTMLElement>("button")?.focus();
  },
};

/** A valid trigger with keyboard focus: its border turns `--ring`. */
export const FocusValid: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-64 flex-col gap-5 p-6">
      <Field label="Provider" defaultValue="Anthropic" />
    </div>
  ),
  ...focusTrigger,
};

/** Two invalid triggers, the first with focus: focus adds a 1 px ring over the red border. */
export const FocusInvalid: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-64 flex-col gap-5 p-6">
      <Field label="Focused provider" error="Choose a provider." />
      <Field label="Unfocused provider" error="Choose a provider." />
    </div>
  ),
  ...focusTrigger,
};

const PERIODS = ["Day", "Week", "Month", "Quarter to date"];

/** 80 px triggers, the one at the right edge open: the list is at least 8rem wide and stays on screen. */
export const NarrowTriggers: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-full items-start justify-between gap-4 p-6">
      {(["Left period", "Right period"] as const).map((label) => (
        <Select
          options={PERIODS}
          defaultValue="Week"
          defaultOpen={label === "Right period"}
          itemComponent={(item) => <SelectItem item={item.item}>{item.item.rawValue}</SelectItem>}
        >
          <SelectTrigger aria-label={label} class="w-20">
            <SelectValue<string>>{(state) => state.selectedOption()}</SelectValue>
          </SelectTrigger>
          <SelectContent />
        </Select>
      ))}
    </div>
  ),
};
