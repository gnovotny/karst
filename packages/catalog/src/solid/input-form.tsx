// Standalone input-template renderer. Layout follows the saved R-SHADCN examples;
// all scalar controls use the R-KOBALTE adapters in form-inputs.tsx.
import { For, Show, createEffect } from "solid-js";
import * as v from "valibot";
import {
  createForm,
  Form,
  Field as FormischField,
  FieldArray,
  getInput,
  insert,
  remove,
  setErrors,
  type FormSchema,
} from "./vendor/formisch/solid/index";
import { INTERNAL, type InternalFieldStore } from "./vendor/formisch/core/index";
import { Field, FieldError, FieldGroup, FieldLegend, FieldSet, FieldDescription } from "./ui/field";
import { Button } from "./ui/button";
import { Steps } from "./ui/steps";
import {
  FormTextField,
  FormTextArea,
  FormCheckbox,
  FormNumberField,
  FormSwitch,
  FormDatePicker,
  FormRadioGroup,
  FormSelect,
  type FormFieldState,
} from "./form-inputs";
import { validateFormStep } from "./form-step";
import { createStepTransition } from "./lib/step-transition";

export interface InputFormNode {
  readonly kind:
    | "object"
    | "array"
    | "text"
    | "number"
    | "boolean"
    | "date"
    | "choice"
    | "multi-choice"
    | "constant";
  readonly parent: number;
  readonly name: string;
  readonly required: boolean;
  readonly nullable?: boolean;
  readonly multiline?: boolean;
  readonly withTime?: boolean;
  readonly options: readonly string[];
  readonly optionKinds: readonly string[];
}
export interface InputFormDefinition {
  readonly wrapped: boolean;
  readonly nodes: readonly InputFormNode[];
}
export interface InputFormStep {
  readonly label: string;
  readonly fields: readonly string[];
}
export type InputFormSubmitResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly issues: readonly {
        readonly path: readonly (string | number)[];
        readonly expected: string;
      }[];
    };
export interface InputFormProps {
  definition: InputFormDefinition;
  submit(value: unknown): InputFormSubmitResult | Promise<InputFormSubmitResult>;
  cancel(): void;
  /**
   * Label paths join answer path parts with "."; a "*" part matches every array
   * index ("fields.*.kind"), and an exact-index path wins over it.
   */
  labels?: readonly { readonly path: string; readonly label: string }[];
  /** Display text for one option of the choice control at `path` (same path rules as `labels`). */
  optionLabels?: readonly {
    readonly path: string;
    readonly option: string;
    readonly label: string;
  }[];
  /** Answer-shaped values the form starts with, read once at creation; array rows included. */
  initial?: unknown;
  /** Receives the answer-shaped current input, possibly incomplete, at creation and after each change. */
  onInput?(value: unknown): void;
  steps?: readonly InputFormStep[];
  wizard?: boolean;
  submitLabel?: string;
}

function optionValue(node: InputFormNode, index: number): null | boolean | number | string {
  switch (node.optionKinds[index]) {
    case "null":
      return null;
    case "number":
      return Number(node.options[index]);
    case "boolean":
      return node.options[index] === "true";
    default:
      return node.options[index]!;
  }
}

function literalSchema(value: null | boolean | number | string): v.GenericSchema {
  return value === null ? v.null() : v.literal(value);
}

/** Consumes a descriptor admitted by the NF fill owner; it never parses authored types. */
export function InputForm(props: InputFormProps) {
  const nodes = props.definition.nodes;
  const children: number[][] = nodes.map(() => []);
  nodes.forEach((node, index) => {
    if (node.parent >= 0) children[node.parent]!.push(index);
  });
  function schemaAt(index: number): v.GenericSchema {
    const node = nodes[index]!;
    let schema: v.GenericSchema;
    switch (node.kind) {
      case "object": {
        const entries: Record<string, v.GenericSchema> = Object.create(null);
        for (const child of children[index]!) entries[nodes[child]!.name] = schemaAt(child);
        schema = v.object(entries);
        break;
      }
      case "array":
        schema = v.array(schemaAt(children[index]![0]!));
        break;
      case "text":
        schema = node.required ? v.pipe(v.string(), v.nonEmpty("Required")) : v.string();
        break;
      case "number":
        schema = v.number();
        break;
      case "boolean":
        schema = v.boolean();
        break;
      case "date":
        schema = v.date();
        break;
      case "multi-choice":
        schema = v.array(
          v.union(node.options.map((_option, option) => literalSchema(optionValue(node, option)))),
        );
        break;
      case "choice":
        schema = v.union(
          node.options.map((_option, option) => literalSchema(optionValue(node, option))),
        );
        break;
      case "constant":
        schema = literalSchema(optionValue(node, 0));
        break;
    }
    if (node.nullable) schema = v.nullable(schema);
    return node.required ? schema : v.optional(schema);
  }
  function initialAt(index: number, given?: unknown): unknown {
    const node = nodes[index]!;
    if (given !== undefined) {
      // Containers merge the given value over their defaults so rows and
      // members the caller omitted still get controls.
      if (
        node.kind === "object" &&
        typeof given === "object" &&
        given !== null &&
        !Array.isArray(given)
      ) {
        const initial: Record<string, unknown> = Object.create(null);
        for (const child of children[index]!)
          initial[nodes[child]!.name] = initialAt(
            child,
            (given as Record<string, unknown>)[nodes[child]!.name],
          );
        return initial;
      }
      if (node.kind === "array" && Array.isArray(given))
        return given.map((element) => initialAt(children[index]![0]!, element));
      return given;
    }
    if (node.nullable) return null;
    if (!node.required) return undefined;
    if (node.kind === "object") {
      const initial: Record<string, unknown> = Object.create(null);
      for (const child of children[index]!) initial[nodes[child]!.name] = initialAt(child);
      return initial;
    }
    if (node.kind === "array" || node.kind === "multi-choice") return [];
    if (node.kind === "text") return "";
    if (node.kind === "boolean") return false;
    if (node.kind === "constant") return optionValue(node, 0);
    return undefined;
  }
  // Formisch's public erased FormSchema has only [string] paths. The descriptor
  // supplies their complete admitted string/number paths to the store at runtime.
  const schema = schemaAt(0) as FormSchema;
  const form = createForm({
    schema,
    initialInput: initialAt(
      0,
      props.definition.wrapped && props.initial !== undefined
        ? { value: props.initial }
        : props.initial,
    ) as Record<string, unknown>,
  });
  if (props.onInput)
    createEffect(
      () => getInput(form) as Record<string, unknown> | undefined,
      (input) => {
        props.onInput?.(props.definition.wrapped ? input?.value : input);
      },
    );
  let body: HTMLDivElement | undefined;
  const transition = createStepTransition(() => body);
  const step = transition.step;
  const setStep = transition.go;
  const groups =
    props.steps ??
    children[0]!.map((index) => ({ label: nodes[index]!.name, fields: [nodes[index]!.name] }));
  const answerPath = (path: readonly (string | number)[]) =>
    props.definition.wrapped ? path.slice(1) : path;
  function labelled<T extends { readonly path: string }>(
    entries: readonly T[] | undefined,
    path: readonly (string | number)[],
    matches: (entry: T) => boolean = () => true,
  ) {
    const exact = answerPath(path).join(".");
    const indexFree = answerPath(path)
      .map((part) => (typeof part === "number" ? "*" : part))
      .join(".");
    return (
      entries?.find((entry) => entry.path === exact && matches(entry)) ??
      entries?.find((entry) => entry.path === indexFree && matches(entry))
    );
  }
  const label = (path: readonly (string | number)[]) =>
    labelled(props.labels, path)?.label ??
    (answerPath(path).length === 0 ? "Value" : answerPath(path).join(" "));
  const optionLabel = (path: readonly (string | number)[], node: InputFormNode, option: number) =>
    labelled(props.optionLabels, path, (entry) => entry.option === node.options[option])?.label ??
    node.options[option]!;
  async function onSubmit(output: Record<string, unknown>) {
    if (props.wizard && step() < groups.length - 1) {
      if (
        await validateFormStep(
          form,
          groups[step()]!.fields.map((field) => [field]),
        )
      )
        setStep(step() + 1);
      return;
    }
    const answer = props.definition.wrapped ? output.value : output;
    const result = await props.submit(answer);
    if (result.ok) return;
    const presented = new Map<
      string,
      { path: (string | number)[]; errors: [string, ...string[]] }
    >();
    for (const issue of result.issues) {
      // The host receives unwrapped answers and returns their paths. Translate
      // them to Formisch's wrapper only when presenting the rejected answer.
      const requested = props.definition.wrapped ? ["value", ...issue.path] : issue.path;
      const path: (string | number)[] = [];
      let store: InternalFieldStore = form[INTERNAL];
      let nodeIndex = 0;
      for (const part of requested) {
        // A checkbox group renders the array as one field, so an element issue
        // belongs on that group rather than an unrendered literal child store.
        if (nodes[nodeIndex]!.kind === "multi-choice") break;
        const child: InternalFieldStore | undefined =
          store.kind === "object" && typeof part === "string" && Object.hasOwn(store.children, part)
            ? store.children[part]
            : store.kind === "array" &&
                typeof part === "number" &&
                Object.hasOwn(store.children, part)
              ? store.children[part]
              : undefined;
        if (child === undefined) break;
        nodeIndex =
          store.kind === "array"
            ? children[nodeIndex]![0]!
            : children[nodeIndex]!.find((index) => nodes[index]!.name === part)!;
        store = child;
        path.push(part);
      }
      const key = JSON.stringify(path);
      const message = `Expected ${issue.expected}`;
      const existing = presented.get(key);
      if (existing === undefined) presented.set(key, { path, errors: [message] });
      else existing.errors.push(message);
    }
    for (const { path, errors } of presented.values()) {
      if (path.length === 0) setErrors(form, { errors });
      else setErrors<FormSchema, [string]>(form, { path: path as [string], errors });
    }
    if (props.wizard) {
      const field = presented.values().next().value?.path[0];
      const group = groups.findIndex((entry) => entry.fields.includes(String(field)));
      if (group >= 0) setStep(group);
    }
  }
  function renderNode(index: number, path: (string | number)[]) {
    const node = nodes[index]!;
    if (node.kind === "object")
      return (
        <FieldSet>
          <Show when={path.length > 0}>
            <FieldLegend>{label(path)}</FieldLegend>
          </Show>
          <FieldGroup>
            <For each={children[index]}>
              {(child) => renderNode(child, [...path, nodes[child]!.name])}
            </For>
          </FieldGroup>
          <FormischField of={form} path={path as [string]}>
            {(field) => <FieldError errors={field.errors?.map((message) => ({ message }))} />}
          </FormischField>
        </FieldSet>
      );
    if (node.kind === "array")
      return (
        <FieldArray of={form} path={path as never}>
          {(array) => (
            <FieldSet>
              <FieldLegend>{label(path)}</FieldLegend>
              <FieldGroup>
                <For each={array.items}>
                  {(_id, item) => (
                    <div class="grid gap-3" data-input-form-array-row>
                      {renderNode(children[index]![0]!, [...path, item()])}
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => remove(form, { path: path as never, at: item() })}
                      >
                        Remove
                      </Button>
                    </div>
                  )}
                </For>
              </FieldGroup>
              <FieldError errors={array.errors?.map((message) => ({ message }))} />
              <Button
                type="button"
                variant="secondary"
                onClick={() =>
                  insert(form, {
                    path: path as never,
                    initialInput: initialAt(children[index]![0]!) as never,
                  })
                }
              >
                Add {label(path)}
              </Button>
            </FieldSet>
          )}
        </FieldArray>
      );
    return (
      <FormischField of={form} path={path as [string]}>
        {(field) => {
          const common = { label: label(path), required: node.required && !node.nullable };
          const scalar: FormFieldState<unknown> = {
            get input() {
              return field.input === null ? undefined : field.input;
            },
            get errors() {
              return field.errors;
            },
            get props() {
              return field.props;
            },
            onInput(value) {
              field.onInput(node.nullable && (value === undefined || value === "") ? null : value);
            },
          };
          // Text controls use Formisch's native event handler; adapt only nullable
          // emptiness, preserving focus, blur and registration from the original store.
          const text: FormFieldState<string> = {
            onInput(value) {
              scalar.onInput(value);
            },
            get input() {
              return scalar.input as string | undefined;
            },
            get errors() {
              return scalar.errors;
            },
            get props() {
              return node.nullable
                ? {
                    ...field.props,
                    onInput(event: Event) {
                      scalar.onInput(
                        (event.currentTarget as HTMLInputElement | HTMLTextAreaElement).value,
                      );
                    },
                  }
                : field.props;
            },
          };
          switch (node.kind) {
            case "text":
              return node.multiline ? (
                <FormTextArea {...common} field={text} />
              ) : (
                <FormTextField {...common} field={text} />
              );
            case "number":
              return <FormNumberField {...common} field={scalar as FormFieldState<number>} />;
            case "boolean":
              return <FormSwitch {...common} field={field as FormFieldState<boolean>} />;
            case "date":
              return (
                <FormDatePicker
                  {...common}
                  withTime={node.withTime}
                  field={scalar as FormFieldState<Date>}
                />
              );
            case "multi-choice":
              return (
                <FieldSet>
                  <FieldLegend>{label(path)}</FieldLegend>
                  <FieldGroup>
                    <For each={node.options}>
                      {(_option, option) => {
                        const value = optionValue(node, option());
                        const mapped: FormFieldState<boolean> = {
                          get input() {
                            return Array.isArray(field.input) && field.input.includes(value);
                          },
                          get errors() {
                            return field.errors;
                          },
                          get props() {
                            return field.props;
                          },
                          onInput(checked) {
                            const selected = Array.isArray(field.input) ? field.input : [];
                            field.onInput(
                              node.options
                                .map((_option, index) => optionValue(node, index))
                                .filter((candidate) =>
                                  candidate === value ? checked : selected.includes(candidate),
                                ),
                            );
                          },
                        };
                        return (
                          <FormCheckbox label={optionLabel(path, node, option())} field={mapped} />
                        );
                      }}
                    </For>
                    <FieldError errors={field.errors?.map((message) => ({ message }))} />
                  </FieldGroup>
                </FieldSet>
              );
            case "choice": {
              const tokens = node.options.map((_option, option) => String(option));
              const mapped: FormFieldState<string> = {
                get input() {
                  const option = node.options.findIndex(
                    (_value, option) => optionValue(node, option) === field.input,
                  );
                  return option < 0 ? undefined : String(option);
                },
                get errors() {
                  return field.errors;
                },
                get props() {
                  return field.props;
                },
                onInput(token) {
                  field.onInput(token === undefined ? undefined : optionValue(node, Number(token)));
                },
              };
              const optionLabels = Object.fromEntries(
                tokens.map((token, option) => [token, optionLabel(path, node, option)]),
              );
              return node.options.length <= 4 ? (
                <FormRadioGroup
                  {...common}
                  field={mapped}
                  options={tokens}
                  optionLabels={optionLabels}
                />
              ) : (
                <FormSelect
                  {...common}
                  field={mapped}
                  options={tokens}
                  optionLabels={optionLabels}
                />
              );
            }
            default:
              return (
                <Field data-invalid={String(!!field.errors)}>
                  <FieldDescription>
                    {label(path)}: {node.options[0]}
                  </FieldDescription>
                  <FieldError errors={field.errors?.map((message) => ({ message }))} />
                </Field>
              );
          }
        }}
      </FormischField>
    );
  }
  return (
    <Form
      of={form}
      onSubmit={onSubmit}
      onKeyDown={(event) => {
        // Early Enter must not enter Formisch's whole-schema submit validation.
        if (
          props.wizard &&
          step() < groups.length - 1 &&
          event.key === "Enter" &&
          event.target.tagName === "INPUT"
        )
          event.preventDefault();
      }}
      class="grid gap-6"
    >
      <Show when={props.wizard}>
        <Steps steps={groups.map((group) => ({ title: group.label }))} current={step()} />
      </Show>
      {/* A step's heading renders anew on each change and its fields leave `hidden`: both enter. */}
      <Show when={props.wizard && props.steps && groups[step()]} keyed>
        {(group) => <h3 class={["text-sm font-medium", transition.heading()]}>{group.label}</h3>}
      </Show>
      <FieldGroup ref={body}>
        <For each={children[0]}>
          {(index) => (
            <div
              hidden={props.wizard && !groups[step()]?.fields.includes(nodes[index]!.name)}
              class={transition.body()}
            >
              {renderNode(index, [nodes[index]!.name])}
            </div>
          )}
        </For>
      </FieldGroup>
      <FieldError errors={form.errors?.map((message) => ({ message }))} />
      {/* A dialog-style footer, with Cancel at the start. */}
      <div class="flex flex-wrap items-center gap-2">
        <Button type="button" variant="ghost" onClick={() => props.cancel()}>
          Cancel
        </Button>
        <div class="ms-auto flex gap-2">
          <Show when={props.wizard && step() > 0}>
            <Button type="button" variant="secondary" onClick={() => setStep(step() - 1)}>
              Back
            </Button>
          </Show>
          <Show
            when={props.wizard && step() < groups.length - 1}
            fallback={
              <Button type="submit" loading={form.isSubmitting}>
                {props.submitLabel ?? "Submit"}
              </Button>
            }
          >
            <Button
              type="button"
              onClick={() =>
                void validateFormStep(
                  form,
                  groups[step()]!.fields.map((field) => [field]),
                ).then((valid) => {
                  if (valid) setStep(step() + 1);
                })
              }
            >
              Next
            </Button>
          </Show>
        </div>
      </div>
    </Form>
  );
}
