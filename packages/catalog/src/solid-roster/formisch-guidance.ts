import type { SolidCatalogEntry } from "./types";

/** R-SHADCN composition and R-KOBALTE typed field wiring, translated to Solid 2. */
export const formischGuidance: readonly SolidCatalogEntry[] = [
  {
    id: "example/formisch-schema-first",
    kind: "example",
    title: "Schema-first forms",
    description: "A typed answer form with pre-wired controls and Cancel.",
    apiExports: [
      "v",
      "Button",
      "createForm",
      "Form",
      "FormischField",
      "FieldGroup",
      "FieldError",
      "FormTextField",
      "FormNumberField",
      "FormSelect",
    ],
    relatedEntries: ["family/formisch", "family/field"],
    guidance:
      'For await_program, prefer the Form or Wizard template. Pass the same result type to the application_write instance.create entry and await_program. Use an inline type or a project-root reference such as import("src/refund").Refund. Form and Wizard accept multiline string paths and dateTime Date paths; paths use dot-separated object keys. Nullable string, number, and Date controls submit null when empty; arrays of literal choices use checkbox groups. dateTime requires both a day and time and constructs a Date in the browser local timezone; date-only remains midnight UTC. For custom forms, define the Valibot schema first, then createForm inside the component. Required text needs v.nonEmpty: untouched text is an empty string. Prefer pre-wired Form inputs: numbers and dates must call field.onInput with typed values, never field.props.onInput with a string. FormischField is the field store; Field is layout. Pass host props.submit, display returned rejection issues, and always offer props.cancel. Forms run natively or in relaxed interpretation; strict imports refuse. Use FormDatePicker for Date values, and optional schema members for fields that may be absent.',
    examples: [
      `import { createSignal } from "solid-js";
import { Button, createForm, Form, FormischField, FieldGroup, FieldError, FormTextField, FormNumberField, FormSelect, v } from "karst/catalog";

const Schema = v.object({
  name: v.pipe(v.string(), v.nonEmpty("Name is required")),
  amount: v.number(),
  reason: v.picklist(["damaged", "late"])
});
type SubmitResult = { ok: true } | { ok: false; issues: readonly { path: readonly (string | number)[]; expected: string }[] };

export default function Refund(props: { submit(value: v.InferOutput<typeof Schema>): Promise<SubmitResult>; cancel(): void }) {
  const form = createForm({ schema: Schema });
  const [issues, setIssues] = createSignal<{ message: string }[]>([]);
  return <Form of={form} onSubmit={async value => {
    const result = await props.submit(value);
    setIssues(result.ok ? [] : result.issues.map(issue => ({ message: "Expected " + issue.expected })));
  }}>
    <FieldGroup>
      <FormischField of={form} path={["name"]}>{field => <FormTextField field={field} label="Name" />}</FormischField>
      <FormischField of={form} path={["amount"]}>{field => <FormNumberField field={field} label="Amount" />}</FormischField>
      <FormischField of={form} path={["reason"]}>{field => <FormSelect field={field} label="Reason" options={["damaged", "late"]} />}</FormischField>
    </FieldGroup>
    <FieldError errors={issues()} />
    <Button type="submit">Refund</Button><Button type="button" variant="secondary" onClick={() => props.cancel()}>Cancel</Button>
  </Form>;
}
`,
    ],
  },
  {
    id: "example/formisch-arrays-and-steps",
    kind: "example",
    title: "Field arrays and wizard steps",
    description:
      "One form store retains values across steps and validates the current step on Next.",
    apiExports: [
      "v",
      "Button",
      "createForm",
      "Form",
      "FormischField",
      "FieldArray",
      "FieldError",
      "FormTextField",
      "insert",
      "remove",
      "validateFormStep",
    ],
    relatedEntries: ["family/formisch", "utility/validate-form-step"],
    guidance:
      "Keep one store for the whole wizard. Render FieldArray.items with Solid For; insert and remove update the form store. Next calls validateFormStep with current path prefixes; Back changes only the step. Prevent Enter on earlier steps before Form validates the whole schema. Only the final step's button submits; display returned rejection issues. Keep Cancel visible on every step. For non-object answer types, the Form and Wizard templates wrap the schema root in { value } and unwrap when submitting.",
    examples: [
      `import { createSignal, For, Show } from "solid-js";
import { Button, createForm, Form, FormischField, FieldArray, FieldError, FormTextField, insert, remove, validateFormStep, v } from "karst/catalog";

const Schema = v.object({ name: v.pipe(v.string(), v.nonEmpty("Name is required")), items: v.array(v.pipe(v.string(), v.nonEmpty("Item is required"))) });
type SubmitResult = { ok: true } | { ok: false; issues: readonly { path: readonly (string | number)[]; expected: string }[] };

export default function Wizard(props: { submit(value: v.InferOutput<typeof Schema>): Promise<SubmitResult>; cancel(): void }) {
  const form = createForm({ schema: Schema, initialInput: { items: [""] } });
  const [step, setStep] = createSignal(0);
  const [issues, setIssues] = createSignal<{ message: string }[]>([]);
  const next = async () => { if (await validateFormStep(form, [["name"]])) setStep(1); };
  return <Form of={form} onKeyDown={event => { if (step() === 0 && event.key === "Enter" && event.target.tagName === "INPUT") event.preventDefault(); }} onSubmit={async value => {
    if (step() !== 1) return;
    const result = await props.submit(value);
    setIssues(result.ok ? [] : result.issues.map(issue => ({ message: "Expected " + issue.expected })));
  }}>
    <Show when={step() === 0}>
      <FormischField of={form} path={["name"]}>{field => <FormTextField field={field} label="Name" />}</FormischField>
    </Show>
    <Show when={step() === 1}>
      <FieldArray of={form} path={["items"]}>{array => <For each={array.items}>{(_, index) => <div>
        <FormischField of={form} path={["items", index()]}>{field => <FormTextField field={field} label="Item" />}</FormischField>
        <Button type="button" variant="secondary" onClick={() => remove(form, { path: ["items"], at: index() })}>Remove</Button>
      </div>}</For>}</FieldArray>
      <Button type="button" variant="secondary" onClick={() => insert(form, { path: ["items"], initialInput: "" })}>Add item</Button>
      <Button type="button" variant="secondary" onClick={() => setStep(0)}>Back</Button><Button type="submit">Submit</Button>
    </Show>
    <Show when={step() === 0}><Button type="button" onClick={() => void next()}>Next</Button></Show>
    <FieldError errors={issues()} />
    <Button type="button" variant="secondary" onClick={() => props.cancel()}>Cancel</Button>
  </Form>;
}
`,
    ],
  },
];
