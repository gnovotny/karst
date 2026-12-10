// Loaded on first render through the FormDatePicker facade in form-inputs.tsx.
import { createEffect, createMemo, createSignal, createUniqueId, Show, untrack } from "solid-js";
import * as DateFieldPrimitive from "@kobalte/core/date-field";
import * as DatePickerPrimitive from "@kobalte/core/date-picker";
import { Field, FieldLabel, FieldDescription, FieldError } from "./ui/field";
import { TextField, TextFieldInput, TextFieldLabel } from "./ui/text-field";
import { I18nProvider } from "@kobalte/core/i18n";
import {
  CalendarIcon,
  DatePickerCalendar,
  DateSegment,
  dateControlClass,
  datePopoverClass,
  dateTriggerClass,
} from "./ui/date-picker-impl";
import {
  DATE_LOCALE,
  isoDayToLocalDate,
  isoDayToUtcDate,
  localDateToIsoDay,
  utcDateToIsoDay,
} from "./lib/dates";
import { TOP_LAYER } from "./lib/utils";
import { inputIds, type FormInputProps } from "./form-inputs";

export interface FormDatePickerProps extends FormInputProps<Date> {
  withTime?: boolean;
}

type Entry = "empty" | "partial" | "full";

const isInvalidDate = (value: Date | undefined) =>
  value !== undefined && !Number.isFinite(value.getTime());
const localMidnight = (value: Date) =>
  new Date(value.getFullYear(), value.getMonth(), value.getDate());
const sameDay = (left: Date | undefined, right: Date) =>
  left !== undefined && localDateToIsoDay(left) === localDateToIsoDay(right);
const hourMinute = (value: Date) =>
  `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;

export function FormDatePicker(props: FormDatePickerProps) {
  const ids = inputIds(props);
  const labelId = `${createUniqueId()}-label`;
  // withTime keeps the day and time drafts here; the field holds a Date only when both are entered.
  const [day, setDay] = createSignal<Date>();
  const [time, setTime] = createSignal("");
  createEffect(
    () => ({ value: props.field.input, withTime: props.withTime }),
    ({ value, withTime }) => {
      if (!withTime) return;
      if (value === undefined) {
        setDay(undefined);
        setTime("");
        return;
      }
      // An invalid Date denotes partially entered day/time and stays local to the
      // form. Valibot rejects it even when the admitted answer is optional/nullable.
      if (isInvalidDate(value)) return;
      const nextDay = localMidnight(value);
      if (!sameDay(untrack(day), nextDay)) setDay(nextDay);
      const nextTime = hourMinute(value);
      if (untrack(time) !== nextTime) setTime(nextTime);
    },
  );
  // A date-only field stores UTC midnight of the day; Kobalte shows that day at local midnight.
  const shownDay = createMemo(() => {
    if (props.withTime) return day();
    const value = props.field.input;
    return value === undefined || isInvalidDate(value)
      ? undefined
      : isoDayToLocalDate(utcDateToIsoDay(value));
  });
  function emitDateTime(selected: Date | undefined, selectedTime: string) {
    if (selected === undefined && selectedTime === "") props.field.onInput(undefined);
    else if (selected === undefined || selectedTime === "") props.field.onInput(new Date(NaN));
    else {
      const [hour, minute] = selectedTime.split(":").map(Number);
      props.field.onInput(
        new Date(selected.getFullYear(), selected.getMonth(), selected.getDate(), hour!, minute!),
      );
    }
  }
  function chooseDay(selected: Date | undefined) {
    if (props.withTime) {
      const next = selected === undefined ? undefined : localMidnight(selected);
      setDay(next);
      emitDateTime(next, time());
    } else
      props.field.onInput(
        selected === undefined ? undefined : isoDayToUtcDate(localDateToIsoDay(selected)),
      );
  }
  // Kobalte commits a typed day only when every segment is entered. A partly typed day stores an
  // invalid Date so the schema rejects it instead of submitting the previous or an empty value.
  const [filled, setFilled] = createSignal<Readonly<Record<string, boolean>>>({});
  const entry = createMemo<Entry>(() => {
    const states = Object.values(filled());
    if (states.every((state) => !state)) return "empty";
    return states.every(Boolean) ? "full" : "partial";
  });
  createEffect(entry, (state, previous) =>
    untrack(() => {
      if (previous === undefined) return;
      if (state === "partial" && !isInvalidDate(props.field.input))
        props.field.onInput(new Date(NaN));
      else if (state === "empty" && previous === "partial") chooseDay(undefined);
    }),
  );
  let focusTarget = false;
  const invalid = () => !!props.field.errors;
  return (
    <Field class={props.class} data-invalid={invalid() ? "true" : "false"}>
      <I18nProvider locale={DATE_LOCALE}>
        <DatePickerPrimitive.Root
          selectionMode="single"
          value={shownDay() ?? null}
          onChange={chooseDay}
          required={props.required}
          disabled={props.disabled}
          validationState={invalid() ? "invalid" : "valid"}
          class="grid gap-2"
        >
          <FieldLabel id={labelId}>{props.label}</FieldLabel>
          <DatePickerPrimitive.Anchor
            class={dateControlClass}
            data-disabled={props.disabled ? "" : undefined}
            data-invalid={invalid() ? "" : undefined}
          >
            <DateFieldPrimitive.Root
              value={shownDay()}
              onChange={chooseDay as (value: Date) => void}
              name={props.field.props.name}
              required={props.required}
              disabled={props.disabled}
              validationState={invalid() ? "invalid" : "valid"}
              class="flex"
            >
              <DateFieldPrimitive.Input
                id={ids.input}
                aria-labelledby={labelId}
                aria-describedby={props.description ? ids.description : undefined}
                aria-errormessage={ids.error}
                aria-invalid={invalid() ? "true" : undefined}
                class="flex items-center"
                onFocusIn={() => props.field.props.onFocus()}
                onFocusOut={(event: FocusEvent) => {
                  if (
                    !(event.currentTarget as HTMLElement).contains(
                      event.relatedTarget as Node | null,
                    )
                  )
                    props.field.props.onBlur();
                }}
              >
                {(segment) => {
                  createEffect(
                    () => {
                      const current = segment();
                      return current.isEditable
                        ? { type: current.type, filled: !current.isPlaceholder }
                        : undefined;
                    },
                    (state) => {
                      if (state !== undefined)
                        setFilled((prior) =>
                          prior[state.type] === state.filled
                            ? prior
                            : { ...prior, [state.type]: state.filled },
                        );
                    },
                  );
                  // Formisch focuses its registered element on a submit error: the first editable segment.
                  const target = !focusTarget && untrack(segment).isEditable;
                  if (target) focusTarget = true;
                  return (
                    <DateSegment
                      segment={segment()}
                      register={
                        target
                          ? (props.field.props.ref as unknown as (element: HTMLElement) => void)
                          : undefined
                      }
                      autofocus={target ? props.field.props.autofocus : undefined}
                      errorMessageId={ids.error}
                    />
                  );
                }}
              </DateFieldPrimitive.Input>
              <DateFieldPrimitive.HiddenInput />
            </DateFieldPrimitive.Root>
            <DatePickerPrimitive.Trigger
              class={dateTriggerClass}
              aria-label={`Open ${props.label} calendar`}
            >
              <CalendarIcon />
            </DatePickerPrimitive.Trigger>
          </DatePickerPrimitive.Anchor>
          <DatePickerPrimitive.Portal>
            <DatePickerPrimitive.Content
              class={datePopoverClass}
              aria-label={`${props.label} calendar`}
              {...TOP_LAYER}
            >
              <DatePickerCalendar months={1} range={false} selected={shownDay()} />
            </DatePickerPrimitive.Content>
          </DatePickerPrimitive.Portal>
        </DatePickerPrimitive.Root>
      </I18nProvider>
      <Show when={props.withTime}>
        <TextField
          value={time()}
          required={props.required}
          disabled={props.disabled}
          validationState={invalid() ? "invalid" : "valid"}
        >
          <TextFieldLabel for={`${ids.input}-time`}>{props.label} time</TextFieldLabel>
          <TextFieldInput
            id={`${ids.input}-time`}
            type="time"
            aria-errormessage={ids.error}
            onFocus={props.field.props.onFocus}
            onBlur={props.field.props.onBlur}
            onInput={(event) => {
              const selectedTime = event.currentTarget.value;
              setTime(selectedTime);
              emitDateTime(day(), selectedTime);
            }}
          />
        </TextField>
      </Show>
      <Show when={props.description}>
        <FieldDescription id={ids.description}>{props.description}</FieldDescription>
      </Show>
      <FieldError id={ids.error}>{props.field.errors?.[0]}</FieldError>
    </Field>
  );
}
