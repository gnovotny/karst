import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Checkbox } from "./checkbox";
import {
  Combobox,
  ComboboxContent,
  ComboboxControl,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemLabel,
  ComboboxTrigger,
} from "./combobox";
import { DatePicker } from "./date-picker";
import { Field, FieldError } from "./field";
import { Label } from "./label";
import { RadioGroup, RadioGroupItem, RadioGroupItemLabel } from "./radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select";
import { SwitchControl, SwitchLabel, SwitchRoot, SwitchThumb } from "./switch";
import { TextField, TextFieldInput, TextFieldLabel } from "./text-field";

const meta = { title: "Catalog/Field" } satisfies Meta;

export default meta;

/** A Field's `data-invalid` reds the controls inside it, though they carry no invalid state themselves. */
export const InvalidGroup: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-wrap gap-8 p-6">
      {(["true", "false"] as const).map((invalid) => (
        <div class="flex w-64 flex-col gap-5">
          <Field data-invalid={invalid}>
            <TextField>
              <TextFieldLabel>Name (invalid {invalid})</TextFieldLabel>
              <TextFieldInput />
            </TextField>
            {invalid === "true" ? <FieldError>Enter a name.</FieldError> : null}
          </Field>
          <Field data-invalid={invalid}>
            <Select
              options={["Day", "Week"]}
              placeholder="Choose a period"
              itemComponent={(item) => (
                <SelectItem item={item.item}>{item.item.rawValue}</SelectItem>
              )}
            >
              <SelectTrigger aria-label={`Period ${invalid}`}>
                <SelectValue<string>>{(state) => state.selectedOption()}</SelectValue>
              </SelectTrigger>
              <SelectContent />
            </Select>
          </Field>
          <Field data-invalid={invalid}>
            <Combobox
              options={["Apple", "Banana"]}
              placeholder="Search fruit"
              itemComponent={(item) => (
                <ComboboxItem item={item.item}>
                  <ComboboxItemLabel>{item.item.rawValue}</ComboboxItemLabel>
                </ComboboxItem>
              )}
            >
              <ComboboxControl aria-label={`Fruit ${invalid}`}>
                <ComboboxInput />
                <ComboboxTrigger aria-label={`Show fruit ${invalid}`} />
              </ComboboxControl>
              <ComboboxContent />
            </Combobox>
          </Field>
          <Field data-invalid={invalid}>
            <DatePicker label={`Due (invalid ${invalid})`} value={null} onChange={() => {}} />
          </Field>
          <Field data-invalid={invalid} orientation="horizontal">
            <Label class="flex items-center gap-2">
              <Checkbox />
              Accept terms
            </Label>
          </Field>
          <Field data-invalid={invalid}>
            <SwitchRoot class="flex items-center gap-2">
              <SwitchControl>
                <SwitchThumb />
              </SwitchControl>
              <SwitchLabel>Sync</SwitchLabel>
            </SwitchRoot>
          </Field>
          <Field data-invalid={invalid}>
            <RadioGroup aria-label={`Digest ${invalid}`} class="flex gap-3">
              {["daily", "weekly"].map((value) => (
                <RadioGroupItem value={value}>
                  <RadioGroupItemLabel>{value}</RadioGroupItemLabel>
                </RadioGroupItem>
              ))}
            </RadioGroup>
          </Field>
        </div>
      ))}
    </div>
  ),
};

/** An invalid group's input with focus: focus adds a 1 px ring over the red border. */
export const InvalidGroupFocus: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-64 flex-col gap-5 p-6">
      <Field data-invalid="true">
        <TextField>
          <TextFieldLabel>Name</TextFieldLabel>
          <TextFieldInput />
        </TextField>
        <FieldError>Enter a name.</FieldError>
      </Field>
    </div>
  ),
  play: ({ canvasElement }) => {
    canvasElement.querySelector<HTMLElement>("input")?.focus();
  },
};
