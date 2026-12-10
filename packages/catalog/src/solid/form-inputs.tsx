// R-KOBALTE wiring, composed with R-SHADCN Field parts.
import { createEffect, createUniqueId, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import * as CheckboxPrimitive from "@kobalte/core/checkbox";
import * as RadioPrimitive from "@kobalte/core/radio-group";
import * as SwitchPrimitive from "@kobalte/core/switch";
import * as SliderPrimitive from "@kobalte/core/slider";
import * as ComboboxPrimitive from "@kobalte/core/combobox";
import * as OtpPrimitive from "@kobalte/core/otp-field";
import * as RatingPrimitive from "@kobalte/core/rating";
import { lazyExport } from "./lib/lazy-export";
import { valueColor, type ValueColors } from "../tag-palette";
import { cn } from "./lib/utils";
import { Badge, badgeVariants } from "./ui/badge";
import { Button } from "./ui/button";
import type { FieldElementProps } from "./vendor/formisch/solid/types/index";
import {
  Field,
  FieldContent,
  FieldLabel,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLegend,
  FieldSet,
} from "./ui/field";
import {
  TextField,
  TextFieldInput,
  TextFieldTextArea,
  TextFieldLabel,
  TextFieldDescription,
  TextFieldErrorMessage,
} from "./ui/text-field";
import {
  NumberField,
  NumberFieldGroup,
  NumberFieldInput,
  NumberFieldIncrementTrigger,
  NumberFieldDecrementTrigger,
  NumberFieldLabel,
  NumberFieldDescription,
  NumberFieldErrorMessage,
} from "./ui/number-field";
import {
  Select,
  SelectHiddenSelect,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectDescription,
  SelectErrorMessage,
} from "./ui/select";
import {
  Combobox,
  ComboboxInput,
  ComboboxControl,
  ComboboxTrigger,
  ComboboxContent,
  ComboboxItem,
  ComboboxItemLabel,
  ComboboxItemIndicator,
  ComboboxHiddenSelect,
} from "./ui/combobox";
import { Slider, SliderTrack, SliderFill, SliderLabel, SliderValueLabel } from "./ui/slider";
import { SwitchThumb } from "./ui/switch";
import { OTPField, OTPFieldInput, OTPFieldGroup, OTPFieldSlot } from "./ui/otp-field";
import { RatingStars } from "./ui/rating-impl";

/** Structural view of a schema-specific Formisch FieldStore; never copies live state. */
export interface FormFieldState<T> {
  readonly input: T | undefined;
  readonly errors: [string, ...string[]] | null;
  readonly onInput: (value: T | undefined) => void;
  readonly props: FieldElementProps;
}
export interface FormInputProps<T> {
  field: FormFieldState<T>;
  label: string;
  description?: JSX.Element;
  id?: string;
  required?: boolean;
  disabled?: boolean;
  class?: string;
}
export interface FormTextFieldProps extends FormInputProps<string> {
  type?: "text" | "email" | "tel" | "password" | "url" | "search";
  placeholder?: string;
  autocomplete?: string;
}
export interface FormTextAreaProps extends FormInputProps<string> {
  placeholder?: string;
  rows?: number;
}
export interface FormNumberFieldProps extends FormInputProps<number> {
  min?: number;
  max?: number;
  step?: number;
  /** Digits after the decimal point, such as 2 for a price: shows 5.2 as 5.20 and steps by 0.01 unless `step` is given. */
  decimals?: number;
  placeholder?: string;
}
export interface FormChoiceProps<T extends string> extends FormInputProps<T> {
  options: readonly T[];
  optionLabels?: Partial<Record<T, string>>;
  /** Palette hues by option as `{ value, color }`, such as an enum field's value colors: such an option shows as a Badge in its hue. */
  optionColors?: ValueColors<T>;
  /** Shown in the select's trigger while no option is picked, text or an element such as a spinner with text. */
  placeholder?: JSX.Element;
}

/**
 * An array field's state. Formisch types a required array field's input as an array, never
 * undefined, so no pick is `[]`; the input is undefined only before any, with no initial input.
 */
export interface FormArrayFieldState<T> {
  readonly input: readonly T[] | undefined;
  readonly errors: [string, ...string[]] | null;
  readonly onInput: (value: T[]) => void;
  readonly props: FieldElementProps;
}
export interface FormMultiChoiceProps<T extends string> extends Omit<FormInputProps<T[]>, "field"> {
  field: FormArrayFieldState<T>;
  options: readonly T[];
  optionLabels?: Partial<Record<T, string>>;
  /** Palette hues by option as `{ value, color }`, such as an enum field's value colors: such an option shows in its hue. */
  optionColors?: ValueColors<T>;
}
export interface FormMultiComboboxProps<T extends string> extends FormMultiChoiceProps<T> {
  /** Shown in the input while no option is picked. */
  placeholder?: string;
}

/** An option's label, as a Badge in its hue when `optionColors` holds one. */
function ChoiceLabel<T extends string>(props: {
  readonly choice: Pick<FormChoiceProps<T>, "optionLabels" | "optionColors">;
  readonly option: T;
}): JSX.Element {
  const label = () => props.choice.optionLabels?.[props.option] ?? props.option;
  const color = () => valueColor(props.choice.optionColors, props.option);
  return (
    <Show when={color()} fallback={label()}>
      {(hue) => <Badge color={hue()}>{label()}</Badge>}
    </Show>
  );
}
export interface FormSliderProps extends FormInputProps<number> {
  min?: number;
  max?: number;
  step?: number;
}
export interface FormRatingProps extends FormInputProps<number> {
  max?: number;
  allowHalf?: boolean;
}
export interface FormOtpFieldProps extends FormInputProps<string> {
  length?: number;
  pattern?: string;
}

export function inputIds(props: { id?: string }) {
  const generated = createUniqueId();
  return {
    get input() {
      return props.id ?? generated;
    },
    get error() {
      return `${props.id ?? generated}-error`;
    },
    get description() {
      return `${props.id ?? generated}-description`;
    },
  };
}

// The field value is on the root, which writes it back to the input (Kobalte since alpha.3); an
// input with a value of its own would keep that one instead (Karst's Kobalte patch).
export function FormTextField(props: FormTextFieldProps) {
  const ids = inputIds(props);
  return (
    <TextField
      as={Field}
      class={props.class}
      value={props.field.input ?? ""}
      required={props.required}
      disabled={props.disabled}
      data-invalid={props.field.errors ? "true" : "false"}
      validationState={props.field.errors ? "invalid" : "valid"}
    >
      <TextFieldLabel as={FieldLabel} for={ids.input}>
        {props.label}
      </TextFieldLabel>
      <TextFieldInput
        {...props.field.props}
        id={ids.input}
        type={props.type ?? "text"}
        placeholder={props.placeholder}
        autocomplete={props.autocomplete}
        aria-errormessage={ids.error}
      />
      <Show when={props.description}>
        <TextFieldDescription as={FieldDescription} id={ids.description}>
          {props.description}
        </TextFieldDescription>
      </Show>
      <TextFieldErrorMessage as={FieldError} id={ids.error}>
        {props.field.errors?.[0]}
      </TextFieldErrorMessage>
    </TextField>
  );
}

export function FormTextArea(props: FormTextAreaProps) {
  const ids = inputIds(props);
  return (
    <TextField
      as={Field}
      class={props.class}
      value={props.field.input ?? ""}
      required={props.required}
      disabled={props.disabled}
      data-invalid={props.field.errors ? "true" : "false"}
      validationState={props.field.errors ? "invalid" : "valid"}
    >
      <TextFieldLabel as={FieldLabel} for={ids.input}>
        {props.label}
      </TextFieldLabel>
      <TextFieldTextArea
        {...props.field.props}
        id={ids.input}
        rows={props.rows}
        placeholder={props.placeholder}
        aria-errormessage={ids.error}
      />
      <Show when={props.description}>
        <TextFieldDescription as={FieldDescription} id={ids.description}>
          {props.description}
        </TextFieldDescription>
      </Show>
      <TextFieldErrorMessage as={FieldError} id={ids.error}>
        {props.field.errors?.[0]}
      </TextFieldErrorMessage>
    </TextField>
  );
}

// NumberField reports NaN for an empty or partial field (Kobalte alpha.3), which this field stores as
// undefined. An empty field starts from no value, not NaN, and its aria-valuetext is Kobalte's empty text.
export function FormNumberField(props: FormNumberFieldProps) {
  const ids = inputIds(props);
  return (
    <NumberField
      as={Field}
      class={props.class}
      name={props.field.props.name}
      required={props.required}
      disabled={props.disabled}
      minValue={props.min}
      maxValue={props.max}
      step={props.step ?? (props.decimals === undefined ? 1 : 10 ** -props.decimals)}
      formatOptions={
        props.decimals === undefined
          ? undefined
          : {
              minimumFractionDigits: props.decimals,
              maximumFractionDigits: props.decimals,
            }
      }
      rawValue={props.field.input}
      textValue={props.field.input === undefined ? "" : undefined}
      onRawValueChange={(value) => props.field.onInput(Number.isNaN(value) ? undefined : value)}
      data-invalid={props.field.errors ? "true" : "false"}
      validationState={props.field.errors ? "invalid" : "valid"}
    >
      <NumberFieldLabel as={FieldLabel} for={ids.input}>
        {props.label}
      </NumberFieldLabel>
      <NumberFieldGroup>
        <NumberFieldInput
          id={ids.input}
          ref={props.field.props.ref}
          autofocus={props.field.props.autofocus}
          onFocus={props.field.props.onFocus}
          onBlur={props.field.props.onBlur}
          placeholder={props.placeholder}
          aria-errormessage={ids.error}
        />
        <NumberFieldIncrementTrigger aria-label={`Increase ${props.label}`} />
        <NumberFieldDecrementTrigger aria-label={`Decrease ${props.label}`} />
      </NumberFieldGroup>
      <Show when={props.description}>
        <NumberFieldDescription as={FieldDescription} id={ids.description}>
          {props.description}
        </NumberFieldDescription>
      </Show>
      <NumberFieldErrorMessage as={FieldError} id={ids.error}>
        {props.field.errors?.[0]}
      </NumberFieldErrorMessage>
    </NumberField>
  );
}

export function FormSelect<T extends string>(props: FormChoiceProps<T>) {
  const ids = inputIds(props);
  return (
    <Select<T, never, typeof Field>
      as={Field}
      class={props.class}
      name={props.field.props.name}
      required={props.required}
      disabled={props.disabled}
      options={[...props.options]}
      value={props.field.input ?? null}
      onChange={(value) => props.field.onInput(value ?? undefined)}
      placeholder={props.placeholder ?? "Select..."}
      data-invalid={props.field.errors ? "true" : "false"}
      validationState={props.field.errors ? "invalid" : "valid"}
      itemComponent={(item) => (
        <SelectItem item={item.item}>
          <ChoiceLabel choice={props} option={item.item.rawValue} />
        </SelectItem>
      )}
    >
      <SelectLabel as={FieldLabel}>{props.label}</SelectLabel>
      <SelectHiddenSelect
        id={`${ids.input}-select`}
        ref={props.field.props.ref}
        autofocus={props.field.props.autofocus}
        onFocus={props.field.props.onFocus}
        onBlur={props.field.props.onBlur}
      />
      <SelectTrigger
        id={ids.input}
        aria-label={props.label}
        aria-invalid={props.field.errors ? "true" : undefined}
        aria-errormessage={ids.error}
      >
        <SelectValue<T>>
          {(state) => <ChoiceLabel choice={props} option={state.selectedOption()} />}
        </SelectValue>
      </SelectTrigger>
      <Show when={props.description}>
        <SelectDescription as={FieldDescription} id={ids.description}>
          {props.description}
        </SelectDescription>
      </Show>
      <SelectErrorMessage as={FieldError} id={ids.error}>
        {props.field.errors?.[0]}
      </SelectErrorMessage>
      <SelectContent />
    </Select>
  );
}

export function FormCombobox<T extends string>(props: FormChoiceProps<T>) {
  const ids = inputIds(props);
  return (
    <Combobox<T, never, typeof Field>
      as={Field}
      class={props.class}
      name={props.field.props.name}
      required={props.required}
      disabled={props.disabled}
      options={[...props.options]}
      value={props.field.input ?? null}
      onChange={(value) => props.field.onInput(value ?? undefined)}
      optionTextValue={(option) => props.optionLabels?.[option] ?? option}
      optionLabel={(option) => props.optionLabels?.[option] ?? option}
      data-invalid={props.field.errors ? "true" : "false"}
      validationState={props.field.errors ? "invalid" : "valid"}
      itemComponent={(item) => (
        <ComboboxItem item={item.item}>
          <ComboboxItemLabel>
            <ChoiceLabel choice={props} option={item.item.rawValue} />
          </ComboboxItemLabel>
        </ComboboxItem>
      )}
    >
      <ComboboxPrimitive.Label as={FieldLabel} for={ids.input}>
        {props.label}
      </ComboboxPrimitive.Label>
      <ComboboxHiddenSelect />
      <ComboboxControl>
        <ComboboxInput
          id={ids.input}
          ref={props.field.props.ref}
          autofocus={props.field.props.autofocus}
          onFocus={props.field.props.onFocus}
          onBlur={props.field.props.onBlur}
          placeholder={props.placeholder}
          aria-errormessage={ids.error}
        />
        <ComboboxTrigger />
      </ComboboxControl>
      <Show when={props.description}>
        <ComboboxPrimitive.Description as={FieldDescription} id={ids.description}>
          {props.description}
        </ComboboxPrimitive.Description>
      </Show>
      <ComboboxPrimitive.ErrorMessage as={FieldError} id={ids.error}>
        {props.field.errors?.[0]}
      </ComboboxPrimitive.ErrorMessage>
      <ComboboxContent />
    </Combobox>
  );
}

/** The picks in the options' declaration order. */
const picksInOrder = <T extends string>(options: readonly T[], picks: readonly T[]): T[] =>
  options.filter((option) => picks.includes(option));

// Ported from hngngn/shadcn-solid@4c75b892148dc81f81167a43756d4ce0fbfe6eae
// apps/docs/src/registry/examples/combobox-multi-demo.tsx (MIT), with the chips row's classes from
// shadcn-ui/ui@c666d3cf934de461faf5ebfb24717cf06ab3bbd5 apps/v4/registry/new-york-v4/ui/combobox.tsx
// (ComboboxChips, ComboboxChip, ComboboxChipRemove, ComboboxChipsInput). Karst changes: the
// Formisch wiring, label, description and error of FormCombobox; picks emitted in the options'
// order; a chip in its option's hue as a span with `badgeVariants` (Badge wraps its children in a
// truncating span that would clip the remove button), its label truncating in a span of its own
// and its overflow visible so the remove button's ring and hover show; the remove button is
// shadcn/ui's ComboboxChipRemove, a ghost icon-xs Button in the chip's colour (the UI lint refuses
// a native button), named and disabled with the field; options searched by their labels; the
// control as wide as the field (upstream's demo caps its width), and the row inside it
// `min-w-0 flex-1` so it fills the control and wraps; no chip disabled opacity, since the disabled
// control already dims the row.
export function FormMultiCombobox<T extends string>(props: FormMultiComboboxProps<T>) {
  const ids = inputIds(props);
  const label = (option: T) => props.optionLabels?.[option] ?? option;
  return (
    <Combobox<T, never, typeof Field>
      as={Field}
      class={props.class}
      multiple
      name={props.field.props.name}
      required={props.required}
      disabled={props.disabled}
      options={[...props.options]}
      value={[...(props.field.input ?? [])]}
      onChange={(values) => props.field.onInput(picksInOrder(props.options, values))}
      optionTextValue={label}
      data-invalid={props.field.errors ? "true" : "false"}
      validationState={props.field.errors ? "invalid" : "valid"}
      itemComponent={(item) => (
        <ComboboxItem item={item.item}>
          <ComboboxItemLabel>
            <ChoiceLabel choice={props} option={item.item.rawValue} />
          </ComboboxItemLabel>
          <ComboboxItemIndicator />
        </ComboboxItem>
      )}
    >
      <ComboboxPrimitive.Label as={FieldLabel} for={ids.input}>
        {props.label}
      </ComboboxPrimitive.Label>
      <ComboboxHiddenSelect />
      <ComboboxControl<T> class="h-full min-h-9 w-full has-data-[slot=combobox-chip]:pl-1.5">
        {(state) => (
          <>
            <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 py-1.5">
              <For each={state.selectedOptions()}>
                {(option) => (
                  <span
                    data-slot="combobox-chip"
                    class={cn(
                      badgeVariants({ color: valueColor(props.optionColors, option) }),
                      "flex h-[calc(--spacing(5.5))] w-fit items-center justify-center gap-1 overflow-visible rounded-sm px-1.5 text-xs font-medium whitespace-nowrap has-disabled:pointer-events-none has-disabled:cursor-not-allowed has-data-[slot=combobox-chip-remove]:pr-0",
                      valueColor(props.optionColors, option) === undefined &&
                        "bg-muted text-foreground",
                    )}
                  >
                    <span class="min-w-0 truncate">{label(option)}</span>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      class="-ml-1 text-current opacity-50 hover:text-current hover:opacity-100"
                      data-slot="combobox-chip-remove"
                      aria-label={`Remove ${label(option)}`}
                      disabled={props.disabled}
                      onClick={() => {
                        state.remove(option);
                      }}
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="size-3">
                        <path
                          fill="none"
                          stroke="currentColor"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          stroke-width="2"
                          d="M18 6L6 18M6 6l12 12"
                        />
                      </svg>
                    </Button>
                  </span>
                )}
              </For>
              <ComboboxInput
                class="min-w-16 flex-1"
                id={ids.input}
                ref={props.field.props.ref}
                autofocus={props.field.props.autofocus}
                onFocus={props.field.props.onFocus}
                onBlur={props.field.props.onBlur}
                placeholder={state.selectedOptions().length === 0 ? props.placeholder : undefined}
                aria-errormessage={ids.error}
              />
            </div>
            <ComboboxTrigger />
          </>
        )}
      </ComboboxControl>
      <Show when={props.description}>
        <ComboboxPrimitive.Description as={FieldDescription} id={ids.description}>
          {props.description}
        </ComboboxPrimitive.Description>
      </Show>
      <ComboboxPrimitive.ErrorMessage as={FieldError} id={ids.error}>
        {props.field.errors?.[0]}
      </ComboboxPrimitive.ErrorMessage>
      <ComboboxContent />
    </Combobox>
  );
}

export interface FormCheckboxProps extends Omit<FormInputProps<boolean>, "label"> {
  label: JSX.Element;
}

export function FormCheckbox(props: FormCheckboxProps) {
  const ids = inputIds(props);
  return (
    <CheckboxPrimitive.Root
      as={Field}
      class={props.class}
      orientation="horizontal"
      name={props.field.props.name}
      required={props.required}
      disabled={props.disabled}
      checked={props.field.input ?? false}
      onChange={props.field.onInput}
      data-invalid={props.field.errors ? "true" : "false"}
      validationState={props.field.errors ? "invalid" : "valid"}
    >
      <CheckboxPrimitive.Input
        class="peer"
        id={ids.input}
        ref={props.field.props.ref}
        autofocus={props.field.props.autofocus}
        onFocus={props.field.props.onFocus}
        onBlur={props.field.props.onBlur}
        aria-errormessage={ids.error}
      />
      <CheckboxPrimitive.Control class="size-4 shrink-0 rounded-xs border border-input bg-card group-data-[invalid=true]/field:border-destructive data-[disabled]:cursor-not-allowed data-[disabled]:opacity-42 peer-focus-visible:outline-none peer-focus-visible:ring-1 peer-focus-visible:ring-ring data-[checked]:border-none data-[indeterminate]:border-none data-[checked]:bg-primary data-[indeterminate]:bg-primary data-[checked]:text-primary-foreground data-[indeterminate]:text-primary-foreground">
        <CheckboxPrimitive.Indicator>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="size-4"
          >
            <path d="M5 12l5 5l10 -10" />
          </svg>
        </CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Control>
      {/* A description stacks under the label rather than beside it in the row. */}
      <Show
        when={props.description}
        fallback={
          <CheckboxPrimitive.Label as={FieldLabel} for={ids.input}>
            {props.label}
          </CheckboxPrimitive.Label>
        }
      >
        <FieldContent>
          <CheckboxPrimitive.Label as={FieldLabel} for={ids.input}>
            {props.label}
          </CheckboxPrimitive.Label>
          <CheckboxPrimitive.Description as={FieldDescription} id={ids.description}>
            {props.description}
          </CheckboxPrimitive.Description>
        </FieldContent>
      </Show>
      <CheckboxPrimitive.ErrorMessage as={FieldError} id={ids.error}>
        {props.field.errors?.[0]}
      </CheckboxPrimitive.ErrorMessage>
    </CheckboxPrimitive.Root>
  );
}

/**
 * A checkbox per option, as `InputForm`'s multi-choice node renders one; for a short list
 * (`LIST_OVER` options or fewer), FormMultiCombobox past that. The group shows the field's error
 * once, under the boxes.
 */
export type FormCheckboxGroupProps<T extends string> = Omit<FormMultiChoiceProps<T>, "required">;

export function FormCheckboxGroup<T extends string>(props: FormCheckboxGroupProps<T>) {
  const ids = inputIds(props);
  return (
    <FieldSet
      class={props.class}
      data-invalid={props.field.errors ? "true" : "false"}
      aria-describedby={
        [props.description && ids.description, props.field.errors && ids.error]
          .filter(Boolean)
          .join(" ") || undefined
      }
    >
      <FieldLegend variant="label">{props.label}</FieldLegend>
      <Show when={props.description}>
        <FieldDescription id={ids.description}>{props.description}</FieldDescription>
      </Show>
      <FieldGroup data-slot="checkbox-group">
        <For each={props.options}>
          {(option, index) => {
            const box: FormFieldState<boolean> = {
              get input() {
                return props.field.input?.includes(option) ?? false;
              },
              errors: null,
              get props() {
                return index() === 0
                  ? props.field.props
                  : { ...props.field.props, autofocus: false };
              },
              onInput(checked) {
                const picks = props.field.input ?? [];
                props.field.onInput(
                  picksInOrder(
                    props.options,
                    checked ? [...picks, option] : picks.filter((pick) => pick !== option),
                  ),
                );
              },
            };
            return (
              <FormCheckbox
                id={`${ids.input}-${index()}`}
                field={box}
                label={<ChoiceLabel choice={props} option={option} />}
                disabled={props.disabled}
              />
            );
          }}
        </For>
      </FieldGroup>
      <FieldError id={ids.error} errors={props.field.errors?.map((message) => ({ message }))} />
    </FieldSet>
  );
}

export interface FormRadioGroupProps<T extends string> extends FormChoiceProps<T> {
  /** Text under an option's label. */
  optionDescriptions?: Partial<Record<T, string>>;
}

/** An option's own description: a label such as `toString` never reads the prototype. */
const ownDescription = (
  descriptions: Readonly<Partial<Record<string, string>>> | undefined,
  option: string,
): string | undefined =>
  descriptions !== undefined && Object.hasOwn(descriptions, option)
    ? descriptions[option]
    : undefined;

export function FormRadioGroup<T extends string>(props: FormRadioGroupProps<T>) {
  const ids = inputIds(props);
  return (
    <RadioPrimitive.Root
      as={Field}
      class={props.class}
      name={props.field.props.name}
      required={props.required}
      disabled={props.disabled}
      value={props.field.input ?? ""}
      onChange={(value) => props.field.onInput(props.options.find((option) => option === value))}
      data-invalid={props.field.errors ? "true" : "false"}
      validationState={props.field.errors ? "invalid" : "valid"}
      aria-errormessage={ids.error}
    >
      <RadioPrimitive.Label as={FieldLabel}>{props.label}</RadioPrimitive.Label>
      <For each={props.options}>
        {(option, index) => (
          <RadioPrimitive.Item
            value={option}
            class={
              ownDescription(props.optionDescriptions, option) === undefined
                ? "flex items-center space-x-2"
                : "flex items-start space-x-2"
            }
          >
            <RadioPrimitive.ItemInput
              id={`${ids.input}-${index()}`}
              ref={props.field.props.ref}
              autofocus={index() === 0 && props.field.props.autofocus}
              onFocus={props.field.props.onFocus}
              onBlur={props.field.props.onBlur}
              aria-invalid={props.field.errors ? "true" : undefined}
              aria-errormessage={ids.error}
            />
            <RadioPrimitive.ItemControl class="aspect-square size-4 rounded-full border border-input bg-card text-primary group-data-[invalid=true]/field:border-destructive focus:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[disabled]:cursor-not-allowed data-[disabled]:opacity-42 data-[checked]:border-primary">
              <RadioPrimitive.ItemIndicator class="flex h-full items-center justify-center ">
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  class="size-2.5 fill-current text-current"
                >
                  <path d="M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0" />
                </svg>
              </RadioPrimitive.ItemIndicator>
            </RadioPrimitive.ItemControl>
            <Show
              when={ownDescription(props.optionDescriptions, option)}
              fallback={
                <RadioPrimitive.ItemLabel class="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70">
                  <ChoiceLabel choice={props} option={option} />
                </RadioPrimitive.ItemLabel>
              }
            >
              {(description) => (
                <FieldContent>
                  <RadioPrimitive.ItemLabel class="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70">
                    <ChoiceLabel choice={props} option={option} />
                  </RadioPrimitive.ItemLabel>
                  <RadioPrimitive.ItemDescription class="text-sm leading-normal text-muted-foreground">
                    {description()}
                  </RadioPrimitive.ItemDescription>
                </FieldContent>
              )}
            </Show>
          </RadioPrimitive.Item>
        )}
      </For>
      <Show when={props.description}>
        <RadioPrimitive.Description as={FieldDescription} id={ids.description}>
          {props.description}
        </RadioPrimitive.Description>
      </Show>
      <RadioPrimitive.ErrorMessage as={FieldError} id={ids.error}>
        {props.field.errors?.[0]}
      </RadioPrimitive.ErrorMessage>
    </RadioPrimitive.Root>
  );
}

export function FormSwitch(props: FormInputProps<boolean>) {
  const ids = inputIds(props);
  return (
    <SwitchPrimitive.Root
      as={Field}
      class={props.class}
      orientation="horizontal"
      name={props.field.props.name}
      required={props.required}
      disabled={props.disabled}
      checked={props.field.input ?? false}
      onChange={props.field.onInput}
      data-invalid={props.field.errors ? "true" : "false"}
      validationState={props.field.errors ? "invalid" : "valid"}
    >
      <SwitchPrimitive.Input
        id={ids.input}
        ref={props.field.props.ref}
        autofocus={props.field.props.autofocus}
        onFocus={props.field.props.onFocus}
        onBlur={props.field.props.onBlur}
        aria-errormessage={ids.error}
        class="[&:focus-visible+div]:outline-none [&:focus-visible+div]:ring-1 [&:focus-visible+div]:ring-ring"
      />
      <SwitchPrimitive.Control class="inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-input bg-card p-px group-data-[invalid=true]/field:border-destructive data-[disabled]:cursor-not-allowed data-[checked]:bg-primary data-[disabled]:opacity-42">
        <SwitchThumb />
      </SwitchPrimitive.Control>
      <SwitchPrimitive.Label as={FieldLabel} for={ids.input}>
        {props.label}
      </SwitchPrimitive.Label>
      <Show when={props.description}>
        <SwitchPrimitive.Description as={FieldDescription} id={ids.description}>
          {props.description}
        </SwitchPrimitive.Description>
      </Show>
      <SwitchPrimitive.ErrorMessage as={FieldError} id={ids.error}>
        {props.field.errors?.[0]}
      </SwitchPrimitive.ErrorMessage>
    </SwitchPrimitive.Root>
  );
}

// Kobalte alpha marks its thumb editable before the DOM collection has settled.
// Reapply through its exported context after the single thumb is collected.
function SliderEditableThumb() {
  const context = SliderPrimitive.useSliderContext();
  createEffect(
    () => ({ count: context.thumbs().length, disabled: context.state.isDisabled() }),
    ({ count, disabled }) => {
      if (count === 1) context.state.setThumbEditable(0, !disabled);
    },
  );
  return null;
}

export function FormSlider(props: FormSliderProps) {
  const ids = inputIds(props);
  return (
    <Slider
      as={Field}
      class={props.class}
      name={props.field.props.name}
      required={props.required}
      disabled={props.disabled}
      minValue={props.min ?? 0}
      maxValue={props.max ?? 100}
      step={props.step ?? 1}
      value={[props.field.input ?? props.min ?? 50]}
      onChange={(values) => props.field.onInput(values[0])}
      data-invalid={props.field.errors ? "true" : "false"}
      validationState={props.field.errors ? "invalid" : "valid"}
    >
      <SliderEditableThumb />
      <div class="flex w-full items-baseline justify-between gap-3">
        <SliderLabel as={FieldLabel}>{props.label}</SliderLabel>
        <SliderValueLabel />
      </div>
      <SliderTrack>
        <SliderFill />
        {/* SliderThumb's look; this thumb carries the field's own input, ids and handlers. */}
        <SliderPrimitive.Thumb
          class="top-[calc(50%-0.5rem)] block size-4 cursor-grab rounded-full bg-foreground shadow-xs outline-none focus-visible:ring-1 focus-visible:ring-ring data-[disabled]:cursor-not-allowed data-[dragging]:cursor-grabbing"
          onFocus={props.field.props.onFocus}
          onBlur={props.field.props.onBlur}
          aria-invalid={props.field.errors ? "true" : undefined}
          aria-errormessage={ids.error}
        >
          {/* R-KOBALTE: the visible thumb handles focus; do not register the aria-hidden input. */}
          <SliderPrimitive.Input id={ids.input} aria-hidden="true" />
        </SliderPrimitive.Thumb>
      </SliderTrack>
      <Show when={props.description}>
        <SliderPrimitive.Description as={FieldDescription} id={ids.description}>
          {props.description}
        </SliderPrimitive.Description>
      </Show>
      <SliderPrimitive.ErrorMessage as={FieldError} id={ids.error}>
        {props.field.errors?.[0]}
      </SliderPrimitive.ErrorMessage>
    </Slider>
  );
}

export type { FormDatePickerProps } from "./form-date-picker-impl";
// The date-picker stack loads on first render, not with the other form inputs.
export const FormDatePicker = lazyExport(
  { moduleUrl: "karst/catalog/form-date-picker", load: () => import("./form-date-picker-impl") },
  "FormDatePicker",
);

export function FormOtpField(props: FormOtpFieldProps) {
  const ids = inputIds(props);
  return (
    <OTPField
      as={Field}
      class={props.class}
      name={props.field.props.name}
      required={props.required}
      disabled={props.disabled}
      maxLength={props.length ?? 6}
      value={props.field.input ?? ""}
      onChange={props.field.onInput}
      data-invalid={props.field.errors ? "true" : "false"}
      validationState={props.field.errors ? "invalid" : "valid"}
    >
      <OtpPrimitive.Label as={FieldLabel} for={ids.input}>
        {props.label}
      </OtpPrimitive.Label>
      <OTPFieldInput
        id={ids.input}
        ref={props.field.props.ref}
        autofocus={props.field.props.autofocus}
        onFocus={props.field.props.onFocus}
        onBlur={props.field.props.onBlur}
        pattern={props.pattern ?? "^\\d*$"}
        aria-errormessage={ids.error}
      />
      <OTPFieldGroup>
        <For each={Array.from({ length: props.length ?? 6 })}>
          {(_, index) => <OTPFieldSlot index={index()} />}
        </For>
      </OTPFieldGroup>
      <Show when={props.description}>
        <OtpPrimitive.Description as={FieldDescription} id={ids.description}>
          {props.description}
        </OtpPrimitive.Description>
      </Show>
      <OtpPrimitive.ErrorMessage as={FieldError} id={ids.error}>
        {props.field.errors?.[0]}
      </OtpPrimitive.ErrorMessage>
    </OTPField>
  );
}

// Kobalte's rating value 0 means "no stars"; this field stores that as undefined. Formisch registers the
// first star as the focus target, since the radio-group root is not focusable. Formisch types its element as a
// native input; it only focuses a registered element here, and the input-only reads never run for it.
export function FormRating(props: FormRatingProps) {
  const ids = inputIds(props);
  return (
    <RatingPrimitive.Root
      as={Field}
      class={props.class}
      name={props.field.props.name}
      required={props.required}
      disabled={props.disabled}
      allowHalf={props.allowHalf}
      value={props.field.input ?? 0}
      onChange={(value) => props.field.onInput(value > 0 ? value : undefined)}
      data-invalid={props.field.errors ? "true" : "false"}
      validationState={props.field.errors ? "invalid" : "valid"}
      aria-errormessage={ids.error}
    >
      <RatingPrimitive.Label as={FieldLabel}>{props.label}</RatingPrimitive.Label>
      <RatingStars
        max={props.max ?? 5}
        value={props.field.input ?? 0}
        disabled={props.disabled}
        firstRef={props.field.props.ref as (element: HTMLElement) => void}
        autofocus={props.field.props.autofocus}
        onFocus={props.field.props.onFocus}
        onBlur={props.field.props.onBlur}
      />
      <Show when={props.description}>
        <RatingPrimitive.Description as={FieldDescription} id={ids.description}>
          {props.description}
        </RatingPrimitive.Description>
      </Show>
      <RatingPrimitive.ErrorMessage as={FieldError} id={ids.error}>
        {props.field.errors?.[0]}
      </RatingPrimitive.ErrorMessage>
    </RatingPrimitive.Root>
  );
}
