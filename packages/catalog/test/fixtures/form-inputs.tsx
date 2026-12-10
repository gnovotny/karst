import * as v from "valibot"
import { createForm, Form, FormischField, isDirty, reset, setInput } from "../../src/solid/formisch"
import { FormTextField, FormTextArea, FormNumberField, FormSelect, FormCombobox, FormMultiCombobox, FormCheckbox, FormCheckboxGroup, FormRadioGroup, FormRating, FormSwitch, FormSlider, FormDatePicker, FormOtpField } from "../../src/solid/form-inputs"

export function TextInputFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.pipe(v.string(), v.nonEmpty("Required text")) }), initialInput: { value: "" } })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormTextField field={field} label="Text" description="Help Text" />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export function TextAreaInputFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.pipe(v.string(), v.nonEmpty("Required textarea")) }), initialInput: { value: "" } })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormTextArea field={field} label="TextArea" description="Help TextArea" />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export function NumberInputFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.pipe(v.number("Required number"), v.minValue(1, "Required number")) }) })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormNumberField field={field} label="Number" description="Help Number" />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export function SelectInputFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.picklist(["hobby", "pro"], "Required select") }) })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormSelect field={field} label="Select" description="Help Select" options={["hobby", "pro"] as const} />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export function ComboboxInputFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.picklist(["hobby", "pro"], "Required combobox") }) })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormCombobox field={field} label="Combobox" description="Help Combobox" options={["hobby", "pro"] as const} />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export function MultiComboboxInputFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.pipe(v.array(v.picklist(["hobby", "pro"]), "Required multi-combobox"), v.minLength(1, "Required multi-combobox")) }) })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormMultiCombobox field={field} label="MultiCombobox" description="Help MultiCombobox" options={["hobby", "pro"] as const} />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export const FLATMATES = ["Ana", "Ben", "Chloe", "Dev", "Eve", "Finn", "Gus"] as const
export const FLATMATE_COLORS = [{ value: "Ben", color: "green" }, { value: "Dev", color: "purple" }] as const

export function SharedByFixture(props: { onSubmit(value: unknown): void; initial?: ("Ana" | "Ben" | "Chloe" | "Dev" | "Eve" | "Finn" | "Gus")[]; list?: boolean; disabled?: boolean }) {
  const form = createForm({ schema: v.object({ sharedBy: v.pipe(v.array(v.picklist(FLATMATES), "Pick who shares it"), v.minLength(1, "Pick who shares it")) }), initialInput: { sharedBy: props.initial } })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.sharedBy)} data-dirty={isDirty(form) ? "true" : "false"}>
    <FormischField of={form} path={["sharedBy"]}>{(field) => props.list
      ? <FormCheckboxGroup field={field} label="Shared by" description="Who splits it" options={FLATMATES.slice(0, 4)} optionColors={FLATMATE_COLORS} disabled={props.disabled} />
      : <FormMultiCombobox field={field} label="Shared by" description="Who splits it" options={FLATMATES} optionLabels={{ Gus: "Gustav" }} optionColors={FLATMATE_COLORS} disabled={props.disabled} placeholder="Pick flatmates" />}</FormischField>
    <button type="button" onClick={() => reset(form)}>Reset</button>
    <button type="submit">Submit</button>
  </Form>
}

export function LabelledComboboxFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.picklist(["hobby", "pro"], "Required combobox") }) })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormCombobox field={field} label="Plan" options={["hobby", "pro"] as const} optionLabels={{ pro: "Professional" }} />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export function CheckboxInputFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.pipe(v.boolean(), v.check((value) => value, "Required checkbox")) }), initialInput: { value: false } })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormCheckbox field={field} label="Checkbox" description="Help Checkbox" />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export function RadioInputFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.picklist(["hobby", "pro"], "Required radio") }) })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormRadioGroup field={field} label="Radio" description="Help Radio" options={["hobby", "pro"] as const} />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export function RatingInputFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.pipe(v.number("Required rating"), v.minValue(1, "Required rating")) }) })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormRating field={field} label="Rating" description="Help Rating" />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export function OptionalRatingFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.optional(v.number()) }) })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormRating field={field} label="Rating" allowHalf />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export function SwitchInputFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.pipe(v.boolean(), v.check((value) => value, "Required switch")) }), initialInput: { value: false } })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormSwitch field={field} label="Switch" description="Help Switch" />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export function SliderInputFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.pipe(v.number(), v.minValue(1, "Required slider")) }), initialInput: { value: 0 } })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormSlider field={field} label="Slider" description="Help Slider" min={0} />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export function DateInputFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.date("Required date") }) })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormDatePicker field={field} label="Date" description="Help Date" />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}

export function OtpInputFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({ schema: v.object({ value: v.pipe(v.string(), v.length(6, "Required otp")) }), initialInput: { value: "" } })
  return <Form of={form} onSubmit={(output) => props.onSubmit(output.value)}>
    <FormischField of={form} path={["value"]}>{(field) => <FormOtpField field={field} label="Otp" description="Help Otp" />}</FormischField>
    <button type="submit">Submit</button>
  </Form>
}


export function ClearingInputsFixture(props: { onSubmit(value: unknown): void }) {
  const form = createForm({
    schema: v.object({ number: v.optional(v.number()), select: v.optional(v.picklist(["hobby", "pro"])), combobox: v.optional(v.picklist(["hobby", "pro"])), date: v.optional(v.date()) }),
    initialInput: { number: 22, select: "pro", combobox: "pro", date: new Date("2026-10-07T00:00:00.000Z") },
  })
  return <Form of={form} onSubmit={props.onSubmit}>
    <FormischField of={form} path={["number"]}>{(field) => <FormNumberField field={field} label="Number" />}</FormischField>
    <FormischField of={form} path={["select"]}>{(field) => <FormSelect field={field} label="Select" options={["hobby", "pro"] as const} />}</FormischField>
    <FormischField of={form} path={["combobox"]}>{(field) => <FormCombobox field={field} label="Combobox" options={["hobby", "pro"] as const} />}</FormischField>
    <FormischField of={form} path={["date"]}>{(field) => <FormDatePicker field={field} label="Date" />}</FormischField>
    <button type="button" onClick={() => setInput(form, { input: { number: undefined, select: undefined, combobox: undefined, date: undefined } })}>Clear</button>
    <button type="button" onClick={() => reset(form)}>Reset</button>
    <button type="submit">Submit</button>
  </Form>
}
