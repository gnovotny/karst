import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { FormCheckboxGroup, FormMultiCombobox } from "./form-inputs";
import { createForm, Form, FormischField, v, validate } from "./formisch";

const meta = { title: "Catalog/FormMultiChoice" } satisfies Meta;

export default meta;

const FLATMATES = ["Ana", "Ben", "Chloe", "Dev"] as const;
const TAGS = [
  "Food",
  "Rent",
  "Utilities",
  "Internet",
  "Cleaning",
  "Transport",
  "Furniture",
  "Repairs",
  "Other",
] as const;
const TAG_COLORS = [
  { value: "Food", color: "green" },
  { value: "Rent", color: "blue" },
  { value: "Utilities", color: "amber" },
  { value: "Internet", color: "purple" },
  { value: "Cleaning", color: "teal" },
  { value: "Transport", color: "orange" },
  { value: "Furniture", color: "pink" },
  { value: "Repairs", color: "red" },
  { value: "Other", color: "gray" },
] as const;

/** Both inputs on one form: `invalid` validates on mount, so the required fields show their error. */
const Inputs = (props: {
  readonly invalid?: boolean;
  readonly disabled?: boolean;
  readonly picked?: boolean;
}) => {
  const required = "Pick at least one";
  const form = createForm({
    schema: v.object({
      sharedBy: v.pipe(v.array(v.picklist(FLATMATES), required), v.minLength(1, required)),
      tags: v.pipe(v.array(v.picklist(TAGS), required), v.minLength(1, required)),
    }),
    initialInput: props.picked
      ? { sharedBy: ["Ana", "Chloe"], tags: ["Food", "Utilities", "Internet", "Other"] }
      : {},
  });
  if (props.invalid) queueMicrotask(() => void validate(form));
  return (
    <Form of={form} onSubmit={() => {}} class="grid w-80 gap-6">
      <FormischField of={form} path={["sharedBy"]}>
        {(field) => (
          <FormCheckboxGroup
            field={field}
            label="Shared by"
            description="Who splits this expense"
            options={FLATMATES}
            optionColors={[
              { value: "Ben", color: "green" },
              { value: "Dev", color: "purple" },
            ]}
            disabled={props.disabled}
          />
        )}
      </FormischField>
      <FormischField of={form} path={["tags"]}>
        {(field) => (
          <FormMultiCombobox
            field={field}
            label="Tags"
            description="Search or pick from the list"
            placeholder="Pick tags"
            options={TAGS}
            optionColors={TAG_COLORS}
            disabled={props.disabled}
          />
        )}
      </FormischField>
    </Form>
  );
};

/** 4 options as checkboxes, 9 as a combobox with a chip per pick, each chip in its option's hue. */
export const Picked: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-6">
      <Inputs picked />
    </div>
  ),
};

/** Required and empty, before any submit. */
export const Required: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-6">
      <Inputs />
    </div>
  ),
};

/** Required and empty after validation: each field shows its error once. */
export const Invalid: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-6">
      <Inputs invalid />
    </div>
  ),
};

/** Disabled with picks: no box toggles and no chip's remove button works. */
export const Disabled: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-6">
      <Inputs picked disabled />
    </div>
  ),
};
