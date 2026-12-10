import type { JSX } from "@solidjs/web"
import { For, Show, createSignal } from "solid-js"
import * as v from "valibot"

import {
  Field,
  FieldArray,
  Form,
  createForm,
  insert,
  remove,
  type FormStore,
  type SubmitHandler
} from "../../src/solid/vendor/formisch/solid/index"
import { validateFormStep } from "../../src/solid/form-step"
import { Button } from "../../src/solid/ui/button"
import { DatePicker } from "../../src/solid/ui/date-picker"
import { isoDayToUtcDate, utcDateToIsoDay } from "../../src/solid/lib/dates"
import {
  NumberField,
  NumberFieldErrorMessage,
  NumberFieldGroup,
  NumberFieldInput,
  NumberFieldLabel
} from "../../src/solid/ui/number-field"
import { Select, SelectContent, SelectErrorMessage, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "../../src/solid/ui/select"
import { SwitchRoot, SwitchControl, SwitchLabel, SwitchThumb } from "../../src/solid/ui/switch"
import { TextField, TextFieldErrorMessage, TextFieldInput, TextFieldLabel } from "../../src/solid/ui/text-field"

const PRIORITIES = ["low", "medium", "high"] as const

/** Text, number, literal union, boolean, date, nested object, array; required and optional fields. */
export const ProjectSchema = v.object({
  title: v.pipe(v.string("Title is required"), v.nonEmpty("Title is required")),
  budget: v.optional(v.pipe(v.number("Budget must be a number"), v.minValue(0, "Budget must be 0 or more"))),
  priority: v.picklist(PRIORITIES, "Pick a priority"),
  public: v.boolean(),
  due: v.optional(v.date("Due must be a date")),
  owner: v.object({
    name: v.pipe(v.string("Owner name is required"), v.nonEmpty("Owner name is required")),
    email: v.pipe(v.string("Owner email is required"), v.nonEmpty("Owner email is required"), v.email("Owner email is invalid"))
  }),
  tags: v.array(v.pipe(v.string("Tag is required"), v.nonEmpty("Tag is required")))
})

export type ProjectOutput = v.InferOutput<typeof ProjectSchema>
type ProjectForm = FormStore<typeof ProjectSchema>

const isoDay = (value: Date): string => value.toISOString().slice(0, 10)

function TextInput(props: { of: ProjectForm; path: ["title"] | ["owner", "name"] | ["owner", "email"]; label: string }): JSX.Element {
  return (
    <Field of={props.of} path={props.path}>
      {(field) => (
        <TextField value={field.input ?? ""} validationState={field.errors ? "invalid" : "valid"} data-field={field.props.name}>
          <TextFieldLabel>{props.label}</TextFieldLabel>
          <TextFieldInput {...field.props} />
          <TextFieldErrorMessage>{field.errors?.[0]}</TextFieldErrorMessage>
        </TextField>
      )}
    </Field>
  )
}

function Fields(props: { of: ProjectForm; only?: readonly string[] }): JSX.Element {
  const shown = (name: string): boolean => props.only === undefined || props.only.includes(name)
  return (
    <>
      <Show when={shown("title")}><TextInput of={props.of} path={["title"]} label="Title" /></Show>
      <Show when={shown("budget")}>
        <Field of={props.of} path={["budget"]}>
          {(field) => (
            <NumberField
              rawValue={field.input}
              onRawValueChange={(value: number) => field.onInput(Number.isNaN(value) ? undefined : value)}
              validationState={field.errors ? "invalid" : "valid"}
            >
              <NumberFieldLabel>Budget</NumberFieldLabel>
              <NumberFieldGroup>
                <NumberFieldInput ref={field.props.ref} onFocus={field.props.onFocus} onBlur={field.props.onBlur} />
              </NumberFieldGroup>
              <NumberFieldErrorMessage>{field.errors?.[0]}</NumberFieldErrorMessage>
            </NumberField>
          )}
        </Field>
      </Show>
      <Show when={shown("priority")}>
        <Field of={props.of} path={["priority"]}>
          {(field) => (
            <Select<string>
              options={[...PRIORITIES]}
              value={field.input ?? null}
              onChange={(value: string | null) => field.onInput((value ?? undefined) as (typeof PRIORITIES)[number])}
              placeholder="Select..."
              validationState={field.errors ? "invalid" : "valid"}
              itemComponent={(item) => <SelectItem item={item.item}>{item.item.rawValue}</SelectItem>}
            >
              <SelectLabel>Priority</SelectLabel>
              <SelectTrigger aria-label="Priority" aria-invalid={field.errors ? "true" : undefined}>
                <SelectValue<string>>{(state) => state.selectedOption()}</SelectValue>
              </SelectTrigger>
              <SelectContent />
              <SelectErrorMessage>{field.errors?.[0]}</SelectErrorMessage>
            </Select>
          )}
        </Field>
      </Show>
      <Show when={shown("public")}>
        <Field of={props.of} path={["public"]}>
          {(field) => (
            <SwitchRoot checked={field.input ?? false} onChange={(checked: boolean) => field.onInput(checked)}>
              <SwitchControl><SwitchThumb /></SwitchControl>
              <SwitchLabel>Public</SwitchLabel>
            </SwitchRoot>
          )}
        </Field>
      </Show>
      <Show when={shown("due")}>
        <Field of={props.of} path={["due"]}>
          {(field) => (
            <div>
              <DatePicker
                label="Due"
                value={field.input instanceof Date ? utcDateToIsoDay(field.input) : null}
                onChange={(day) => field.onInput(day === null ? undefined : isoDayToUtcDate(day))}
              />
              <Show when={field.errors}><p role="alert">{field.errors?.[0]}</p></Show>
            </div>
          )}
        </Field>
      </Show>
      <Show when={shown("owner")}>
        <fieldset>
          <legend>Owner</legend>
          <TextInput of={props.of} path={["owner", "name"]} label="Owner name" />
          <TextInput of={props.of} path={["owner", "email"]} label="Owner email" />
        </fieldset>
      </Show>
      <Show when={shown("tags")}>
        <FieldArray of={props.of} path={["tags"]}>
          {(array) => (
            <fieldset>
              <legend>Tags</legend>
              <For each={array.items}>
                {(_item, index) => (
                  <div data-tag-row>
                    <Field of={props.of} path={["tags", index()]}>
                      {(field) => (
                        <TextField value={field.input ?? ""} validationState={field.errors ? "invalid" : "valid"}>
                          <TextFieldLabel>{`Tag ${index() + 1}`}</TextFieldLabel>
                          <TextFieldInput {...field.props} />
                          <TextFieldErrorMessage>{field.errors?.[0]}</TextFieldErrorMessage>
                        </TextField>
                      )}
                    </Field>
                    <Button type="button" variant="secondary" onClick={() => remove(props.of, { path: ["tags"], at: index() })}>
                      Remove tag
                    </Button>
                  </div>
                )}
              </For>
              <Button type="button" variant="secondary" onClick={() => insert(props.of, { path: ["tags"], initialInput: "" })}>
                Add tag
              </Button>
            </fieldset>
          )}
        </FieldArray>
      </Show>
    </>
  )
}

/** The single-step form: submit validates everything and calls `onSubmit` with the parsed output. */
export function CatalogFormFixture(props: {
  readonly onSubmit: (output: ProjectOutput) => void
  /** Renders only these top-level fields (the SSR probe omits the non-hydrating Select). */
  readonly only?: readonly string[]
}): JSX.Element {
  const form = createForm({ schema: ProjectSchema, initialInput: { public: false, tags: [] } })
  const submit: SubmitHandler<typeof ProjectSchema> = (output) => props.onSubmit(output)
  return (
    <Form of={form} onSubmit={submit} class="grid gap-4">
      <Fields of={form} only={props.only} />
      <Button type="submit">Create</Button>
    </Form>
  )
}

/**
 * The same schema on plain native elements only (no Kobalte/Ark), to separate Formisch's own
 * SSR/hydration behavior from the catalog primitives'.
 */
export function NativeFormFixture(props: { readonly onSubmit: (output: ProjectOutput) => void }): JSX.Element {
  const form = createForm({ schema: ProjectSchema, initialInput: { public: false, tags: ["seed"] } })
  const error = (errors: readonly string[] | null): JSX.Element => <Show when={errors}><p role="alert">{errors?.[0]}</p></Show>
  const text = (path: ["title"] | ["owner", "name"] | ["owner", "email"], label: string): JSX.Element => (
    <Field of={form} path={path}>
      {(field) => <label>{label}<input {...field.props} type="text" value={field.input ?? ""} />{error(field.errors)}</label>}
    </Field>
  )
  return (
    <Form of={form} onSubmit={(output) => props.onSubmit(output)}>
      {text(["title"], "Title")}
      <Field of={form} path={["budget"]}>
        {(field) => (
          <label>Budget<input {...field.props} type="number" value={field.input ?? ""}
            onInput={(event) => field.onInput(event.currentTarget.value === "" ? undefined : event.currentTarget.valueAsNumber)} />
            {error(field.errors)}</label>
        )}
      </Field>
      <Field of={form} path={["priority"]}>
        {(field) => (
          <label>Priority<select {...field.props}>
            <option value="" selected={field.input === undefined}>Select...</option>
            <For each={PRIORITIES}>{(p) => <option value={p} selected={field.input === p}>{p}</option>}</For>
          </select>{error(field.errors)}</label>
        )}
      </Field>
      <Field of={form} path={["public"]}>
        {(field) => <label><input {...field.props} type="checkbox" checked={field.input ?? false} />Public</label>}
      </Field>
      <Field of={form} path={["due"]}>
        {(field) => (
          // The element value is a string; Formisch does not coerce to the schema's Date.
          <label>Due<input {...field.props} type="date" value={field.input instanceof Date ? isoDay(field.input) : ""}
            onInput={(event) => field.onInput(event.currentTarget.value === "" ? undefined : new Date(`${event.currentTarget.value}T00:00:00Z`))} />
            {error(field.errors)}</label>
        )}
      </Field>
      {text(["owner", "name"], "Owner name")}
      {text(["owner", "email"], "Owner email")}
      <FieldArray of={form} path={["tags"]}>
        {(array) => (
          <fieldset>
            <For each={array.items}>
              {(_item, index) => (
                <Field of={form} path={["tags", index()]}>
                  {(field) => <label>{`Tag ${index() + 1}`}<input {...field.props} type="text" value={field.input ?? ""} />{error(field.errors)}</label>}
                </Field>
              )}
            </For>
            <button type="button" onClick={() => insert(form, { path: ["tags"], initialInput: "" })}>Add tag</button>
          </fieldset>
        )}
      </FieldArray>
      <button type="submit">Create</button>
    </Form>
  )
}

export const PROBE_STEPS = [
  { label: "Basics", fields: ["title", "budget", "priority", "public", "due"] },
  { label: "Owner", fields: ["owner", "tags"] }
] as const

/**
 * The two-step variant: Next validates the whole form, keeps only the current step's errors, and
 * advances when none remain; Back does not validate; only the last step submits.
 */
export function StepFormFixture(props: { readonly onSubmit: (output: ProjectOutput) => void }): JSX.Element {
  const form = createForm({ schema: ProjectSchema, initialInput: { public: false, tags: [] } })
  const [step, setStep] = createSignal(0)
  const last = (): boolean => step() === PROBE_STEPS.length - 1

  const next = async (): Promise<void> => {
    if (await validateFormStep(form, PROBE_STEPS[step()]!.fields.map((name) => [name]))) {
      setStep(step() + 1)
    }
  }

  const submit: SubmitHandler<typeof ProjectSchema> = (output) => props.onSubmit(output)
  return (
    <Form of={form} onSubmit={submit} class="grid gap-4">
      <h3>Step {step() + 1} of {PROBE_STEPS.length}: {PROBE_STEPS[step()]!.label}</h3>
      <Show when={step()} keyed fallback={<Fields of={form} only={PROBE_STEPS[0].fields} />}>
        {(index: number) => <Fields of={form} only={PROBE_STEPS[index]!.fields} />}
      </Show>
      <div class="flex gap-2">
        <Show when={step() > 0}>
          <Button type="button" variant="secondary" onClick={() => setStep(step() - 1)}>Back</Button>
        </Show>
        <Show when={last()} fallback={<Button type="button" onClick={() => void next()}>Next</Button>}>
          <Button type="submit">Create</Button>
        </Show>
      </div>
    </Form>
  )
}
