import type { JSX } from "@solidjs/web";
import {
  Errored,
  For,
  Loading,
  Match,
  Show,
  Switch,
  action,
  createContext,
  createMemo,
  createSignal,
  flush,
  onCleanup,
  untrack,
  useContext,
} from "solid-js";
import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import * as v from "valibot";
import PencilIcon from "@lucide/solid/icons/pencil";
import XIcon from "@lucide/solid/icons/x";

import { createForm, useField, getInput, getDeepErrorEntries, reset, validate } from "../formisch";
import type { FieldStore, FormStore } from "../formisch";
import { validateFormStep } from "../form-step";
import {
  FormTextField,
  FormTextArea,
  FormNumberField,
  FormSelect,
  FormSwitch,
  FormDatePicker,
  FormCheckboxGroup,
  FormMultiCombobox,
} from "../form-inputs";
import type { FormArrayFieldState, FormFieldState } from "../form-inputs";
import type { ValueColors } from "../../tag-palette";
import { LIST_OVER } from "../lib/choice-list";
import { dateText } from "../lib/dates";
import { createStepTransition } from "../lib/step-transition";
import { cn } from "../lib/utils";
import { Button } from "../ui/button";
import { Field, FieldError, FieldLabel } from "../ui/field";
import { IconButton } from "../ui/icon-button";
import { Progress } from "../ui/progress";
import { createHttpStorageRuntime } from "../storage-runtime.js";
import { ActionFailure } from "./action-failure";
import { useActionMenuEntry } from "./action-menu";
import type { ButtonProps } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../ui/dialog";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { Steps } from "../ui/steps";
import { ErrorState } from "./error-state";
import { actionErrorText } from "./failure-text";
import { acceptText, ChosenFile, FileDropZone } from "./file-drop-zone";
import { FileView } from "./file-view";
import { isTextList } from "./record-values";

type CreateRecordJson =
  | null
  | boolean
  | number
  | string
  | readonly CreateRecordJson[]
  | { readonly [key: string]: CreateRecordJson };

/** A submitted field value: core scalars, a date, a relationship row id, or a JSON literal. */
type CreateRecordValue = CreateRecordJson | Date;

type CreateRecordOption = { readonly value: string; readonly label: string };

type CreateRecordInputField =
  | {
      readonly name: string;
      readonly label: string;
      readonly input: "text" | "number" | "boolean" | "date";
      readonly required: boolean;
    }
  | ({
      readonly name: string;
      readonly label: string;
      readonly input: "enum";
      readonly required: boolean;
      readonly options: readonly string[];
      /** Option hues as `{ value, color }`, from field metadata: an option shows as a Badge in its hue. */
      readonly colors?: ValueColors;
    } & (
      | { readonly multiple?: false }
      | {
          /**
           * A multiple enum, which holds several of its options: checkboxes for up to six
           * options, else a combobox of chips. It submits the picks in `options` order, and none
           * as null on an edit form and left out on a create form; required means one pick or
           * more.
           */
          readonly multiple: true;
        }
    ))
  | {
      readonly name: string;
      readonly label: string;
      readonly input: "relationship";
      readonly required: boolean;
      /** The link's target collection, as a template fill names it; the form does not read it. */
      readonly collection?: string;
      /**
       * Loads the target collection's rows; `value` is the submitted row id. Without it the form's
       * `loadOptions` loads them.
       */
      readonly loadOptions?: () => Promise<readonly CreateRecordOption[]>;
    }
  | {
      readonly name: string;
      readonly label: string;
      /**
       * A blob field: the chosen file stays in the form until submit, which uploads it through the
       * form's `grantUpload` and submits its `{ ref, name }`.
       */
      readonly input: "file";
      readonly required: boolean;
    };

/** A literal chosen when the template is filled: never rendered as an input, always submitted. */
type CreateRecordFixedField = {
  readonly name: string;
  readonly label: string;
  readonly fixed: CreateRecordValue;
};

type CreateRecordField = CreateRecordInputField | CreateRecordFixedField;

/** What a relationship picker receives: the props the default option select is built from. */
type RelationshipPickerProps = {
  readonly label: string;
  readonly required: boolean;
  /** The picked row id; undefined while none is picked. */
  readonly value: string | undefined;
  /** Picks a row id, or clears the field with undefined. */
  readonly onChange: (value: string | undefined) => void;
  /** Loads the target collection's rows; `value` is the row id. */
  readonly loadOptions: () => Promise<readonly CreateRecordOption[]>;
};

type RecordFormProps<V extends object = Readonly<Record<string, CreateRecordValue>>> = {
  readonly fields: readonly CreateRecordField[];
  /** Names of text input fields shown as a multi-line text area. */
  readonly multiline?: readonly string[];
  /**
   * Number input digits after the decimal point by field name, such as { price: 2 }, from field
   * metadata: the input steps by 0.01 and shows 5.2 as 5.20.
   */
  readonly decimals?: Readonly<Record<string, number>>;
  /** Splits the form into ordered steps; together they name every input field exactly once. */
  readonly steps?: readonly { readonly label: string; readonly fields: readonly string[] }[];
  /** Makes the form an edit form: its dialog loads the current record each time it opens. */
  readonly loadInitialValues?: () => Promise<V>;
  /** Loads a relationship field's rows, by field name, for an entry without its own loader. */
  readonly loadOptions?: (field: string) => Promise<readonly CreateRecordOption[]>;
  /**
   * A file field's accepted types by field name, an `accept` list such as "image/png,image/jpeg";
   * a file of another type is refused when picked. A field without one takes any type.
   */
  readonly fileAccept?: Readonly<Record<string, string>>;
  /**
   * Calls server code returning `Storage.grantUpload(...)` for a file field, by name; submit calls
   * it once per chosen file, then uploads the file, before `run`.
   */
  readonly grantUpload?: (field: string) => Promise<string>;
  /**
   * The largest file a file field takes, in bytes, refused when picked and named in the hint. Leave
   * it out to let the host's per-file limit refuse at upload, on the field.
   */
  readonly maxFileBytes?: number;
  /** Calls the admitted server entry with entered and fixed values, keyed by field name. */
  readonly run: (values: V) => Promise<unknown>;
  /** Called after `run` resolves, for example to refresh rows. */
  readonly onDone?: () => void;
  /** The relationship field `picker` renders; given together with `picker`. */
  readonly pickerField?: string;
  /** A component rendered for `pickerField` in place of its default option select. */
  readonly picker?: (props: RelationshipPickerProps) => JSX.Element;
  /** The form's parts: RecordFormBody, inline or inside RecordFormDialog opened by RecordFormButton. */
  readonly children: JSX.Element;
};

type CreateRecordFormProps<V extends object = Readonly<Record<string, CreateRecordValue>>> = Omit<
  RecordFormProps<V>,
  "children"
> & {
  /**
   * The button text and dialog title of a dialog or edit form (defaults New and New record, or
   * Edit), else the submit text (default Create).
   */
  readonly label?: string;
  /** Shows a create form behind a New button with a plus icon, in a dialog. */
  readonly dialog?: boolean;
  /** The submit text of a create form in a dialog, such as "Book" (default Create). */
  readonly submitLabel?: string;
  /**
   * While set, the button of a dialog or edit form is disabled and reads this text in place of
   * `label`, such as "Full"; the form does not open.
   */
  readonly unavailable?: string;
  /** After each save, a dialog headed by this text with a Done button, such as "You're booked." */
  readonly confirmation?: string;
  /** False keeps the button of a dialog or edit form a button inside an ActionMenu. Default true. */
  readonly menuItem?: boolean;
};

/** Style props a form button passes to its Button. */
type RecordFormButtonProps = Pick<ButtonProps, "variant" | "size" | "class">;

function isFixed(field: CreateRecordField): field is CreateRecordFixedField {
  return "fixed" in field;
}

/** Names the entries that keep `steps` from naming every input field exactly once. */
function stepsProblem(
  fields: readonly CreateRecordField[],
  steps: readonly { readonly fields: readonly string[] }[],
): string | undefined {
  const fixed = new Set(fields.filter(isFixed).map((field) => field.name));
  const inputs = new Set(fields.filter((field) => !isFixed(field)).map((field) => field.name));
  const seen = new Set<string>();
  const unknown = new Set<string>();
  const duplicate = new Set<string>();
  const fixedNames = new Set<string>();
  for (const name of steps.flatMap((step) => step.fields)) {
    if (fixed.has(name)) fixedNames.add(name);
    else if (!inputs.has(name)) unknown.add(name);
    else if (seen.has(name)) duplicate.add(name);
    seen.add(name);
  }
  const problems: Array<readonly [string, readonly string[]]> = [
    ["unknown", [...unknown]],
    ["duplicate", [...duplicate]],
    ["fixed", [...fixedNames]],
    ["in no step", [...inputs].filter((name) => !seen.has(name))],
    ["no steps", steps.length === 0 ? ["listed"] : []],
  ];
  const named = problems.filter(([, names]) => names.length > 0);
  if (named.length === 0) return undefined;
  return `Invalid steps: ${named.map(([kind, names]) => `${kind} ${names.join(", ")}`).join("; ")}`;
}

function valueText(value: CreateRecordValue): string {
  if (value === null) return "none";
  if (value instanceof Date) return dateText(value);
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (isTextList(value)) return value.join(", ");
  return JSON.stringify(value);
}

/** The entry's own loader, else the form's for its name; with neither, a load fails. */
function optionsLoader(
  field: Extract<CreateRecordInputField, { input: "relationship" }>,
  formLoad: ((field: string) => Promise<readonly CreateRecordOption[]>) | undefined,
): () => Promise<readonly CreateRecordOption[]> {
  if (field.loadOptions !== undefined) return field.loadOptions;
  if (formLoad !== undefined) return () => formLoad(field.name);
  return () => Promise.reject(new Error("No loadOptions for this field."));
}

/** Equal data: functions by identity, dates by time, arrays and plain objects by their entries. */
function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b) || a instanceof Date || b instanceof Date) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  );
}

type RecordSchema = v.ObjectSchema<Record<string, v.GenericSchema<unknown>>, undefined>;

type InputProps<F extends CreateRecordInputField> = {
  readonly field: F;
  readonly form: FormStore<RecordSchema>;
  readonly edit: boolean;
  /** A text input shows as a multi-line text area. */
  readonly multiline?: boolean;
  /** A number input's digits after the decimal point. */
  readonly decimals?: number;
  readonly optionsLoaded: (name: string, options: readonly CreateRecordOption[]) => void;
  readonly changed?: (value: unknown) => void;
  /** The form's loader for a relationship entry without its own. */
  readonly loadOptions?: (field: string) => Promise<readonly CreateRecordOption[]>;
};

/** A typed control view of the record's dynamic field table; values stay in Formisch. */
function inputState<T>(
  props: InputProps<CreateRecordInputField>,
  store: FieldStore<RecordSchema, [string]>,
  read: (value: unknown) => T | undefined,
): FormFieldState<T> {
  const onInput = (value: T | undefined) => {
    const empty = value === undefined || (props.field.input === "text" && value === "");
    const input = empty ? (props.edit ? null : undefined) : value;
    store.onInput(input);
    props.changed?.(input);
  };
  return {
    get input() {
      return read(store.input);
    },
    get errors() {
      return store.errors;
    },
    onInput,
    props: {
      ...store.props,
      // Only native text controls consume this handler. Other roots call typed onInput.
      onInput: (event) => onInput(read(event.currentTarget.value)),
    },
  };
}

/**
 * A multiple enum's control view: the picks, or undefined for a stored null; no pick enters null
 * on an edit form and undefined on a create form, as other inputs' empty values do.
 */
function picksState(
  props: InputProps<CreateRecordInputField>,
  store: FieldStore<RecordSchema, [string]>,
): FormArrayFieldState<string> {
  return {
    get input() {
      return isTextList(store.input) ? store.input : undefined;
    },
    get errors() {
      return store.errors;
    },
    onInput: (picks) => {
      const input = picks.length === 0 ? (props.edit ? null : undefined) : picks;
      store.onInput(input);
      props.changed?.(input);
    },
    get props() {
      return store.props;
    },
  };
}

const textValue = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const numberValue = (value: unknown): number | undefined =>
  typeof value === "number" ? value : undefined;
const booleanValue = (value: unknown): boolean | undefined =>
  typeof value === "boolean" ? value : undefined;
const dateValue = (value: unknown): Date | undefined => (value instanceof Date ? value : undefined);

const OptionSelect = (props: {
  readonly label: string;
  readonly required: boolean;
  readonly options: readonly CreateRecordOption[];
  readonly colors?: ValueColors;
  readonly disabled?: boolean;
  readonly placeholder?: JSX.Element;
  readonly state: FormFieldState<string>;
}): JSX.Element => (
  <FormSelect
    field={props.state}
    label={props.label}
    required={props.required}
    disabled={props.disabled}
    placeholder={props.placeholder}
    options={props.options.map((option) => option.value)}
    optionLabels={Object.fromEntries(props.options.map((option) => [option.value, option.label]))}
    optionColors={props.colors}
  />
);

const RelationshipInput = (
  props: InputProps<Extract<CreateRecordInputField, { input: "relationship" }>>,
): JSX.Element => {
  let live = true;
  onCleanup(() => {
    live = false;
  });
  // Loaded once as the field mounts, untracked; Try again loads them again. A loaded or earlier
  // picked id is confirmed by its option's label; an id with no option names a target that no
  // longer exists.
  const options = createMemo(() =>
    untrack(() => optionsLoader(props.field, props.loadOptions)()).then((loaded) => {
      if (live) props.optionsLoaded(props.field.name, loaded);
      return loaded;
    }),
  );
  const state = inputState(props, useField(props.form, { path: [props.field.name] }), textValue);
  // The label and a select keep their place while options load: a disabled stand-in whose trigger
  // reads Loading… beside a spinner, bound to nothing, so the field's value waits for the options.
  // A failed load keeps it, reading Unavailable, over ErrorState with Try again.
  const waiting: FormFieldState<string> = {
    input: undefined,
    errors: null,
    onInput: () => {},
    props: {
      name: `${props.field.name}-loading`,
      autofocus: false,
      ref: () => {},
      onFocus: () => {},
      onInput: () => {},
      onChange: () => {},
      onBlur: () => {},
    },
  };
  const standIn = (placeholder: JSX.Element): JSX.Element => (
    <OptionSelect
      label={props.field.label}
      required={props.field.required}
      options={[]}
      disabled
      placeholder={placeholder}
      state={waiting}
    />
  );
  return (
    <Errored
      fallback={(error, retry) => (
        <div class="grid gap-1.5">
          {standIn("Unavailable")}
          <ErrorState
            error={error()}
            onRetry={retry}
            class="flex-row flex-wrap gap-2 p-0 text-start [&_p]:text-xs [&_svg]:size-3.5"
          />
        </div>
      )}
    >
      <Loading
        fallback={
          <div class="grid gap-1.5" aria-busy="true">
            {standIn(
              <span class="flex items-center gap-1.5">
                <Spinner aria-hidden="true" class="size-3.5" />
                Loading…
              </span>,
            )}
          </div>
        }
      >
        {/* Made with the loaded options: a select made before them drops a value they lack. */}
        <Show when={options()} keyed>
          {(loaded) => (
            <div class="grid gap-1.5">
              <OptionSelect
                label={props.field.label}
                required={props.field.required}
                options={loaded}
                state={state}
              />
            </div>
          )}
        </Show>
      </Loading>
    </Errored>
  );
};

/** A relationship field rendered by an authored picker; the value stays in Formisch. */
const PickerInput = (
  props: InputProps<Extract<CreateRecordInputField, { input: "relationship" }>> & {
    readonly picker: (props: RelationshipPickerProps) => JSX.Element;
  },
): JSX.Element => {
  const state = inputState(props, useField(props.form, { path: [props.field.name] }), textValue);
  const Picker = props.picker;
  // One function for the picker's lifetime; each call reads the current loaders.
  const loadOptions = (): Promise<readonly CreateRecordOption[]> =>
    optionsLoader(props.field, props.loadOptions)();
  return (
    <Picker
      label={props.field.label}
      required={props.field.required}
      value={state.input}
      onChange={state.onInput}
      loadOptions={loadOptions}
    />
  );
};

type FileInputField = Extract<CreateRecordInputField, { input: "file" }>;

/** Every input field but a file field, which only RecordForm renders, since only it uploads. */
type ValueInputField = Exclude<CreateRecordInputField, { input: "file" }>;

/** A byte cap in decimal units, as storage states its limits: "1 MB", "500 KB". */
const capText = (bytes: number): string =>
  bytes >= 1_000_000
    ? `${Number((bytes / 1_000_000).toFixed(1))} MB`
    : `${Math.max(1, Math.round(bytes / 1_000))} KB`;

/** What a file field takes: "PNG, JPEG or GIF", and "up to 1 MB" when the form states a cap. */
const fileHint = (accept: string | undefined, maxBytes: number | undefined): string =>
  `${acceptText(accept ?? "") || "Any file"}${maxBytes === undefined ? "" : `, up to ${capText(maxBytes)}`}`;

/** A stored blob value `{ ref, name? }`, as an edit form loads a blob field. */
const storedBlob = (value: unknown): { readonly ref: string } | undefined =>
  value !== null &&
  typeof value === "object" &&
  !(value instanceof File) &&
  typeof (value as { ref?: unknown }).ref === "string"
    ? (value as { readonly ref: string })
    : undefined;

/**
 * A blob field's input: a drop zone until a file is chosen, then the file with Remove; an edit
 * form's stored file shows until removed. A chosen file waits in the form as a File; a file over
 * `maxBytes` or outside `accept` is refused here and never kept.
 */
const FileInput = (props: {
  readonly field: FileInputField;
  readonly form: FormStore<RecordSchema>;
  readonly edit: boolean;
  readonly accept?: string;
  /** Without it the host's per-file limit applies at upload. */
  readonly maxBytes?: number;
  /** This field's file is uploading: Remove is disabled and a progress bar shows. */
  readonly uploading: boolean;
  /** Why the last submit's upload of this field failed. */
  readonly refusal?: string;
  readonly changed: () => void;
}): JSX.Element => {
  const store = useField(props.form, { path: [props.field.name] });
  const [refused, setRefused] = createSignal<string | undefined>(undefined);
  const set = (value: File | null | undefined): void => {
    setRefused(undefined);
    store.onInput(value);
    props.changed();
  };
  // Removing a file clears the field: null on an edit form, so the save clears the stored file.
  const remove = (): void => set(props.edit ? null : undefined);
  const chosen = (): File | undefined => (store.input instanceof File ? store.input : undefined);
  const error = (): string | undefined => refused() ?? props.refusal ?? store.errors?.[0];
  return (
    <Field data-invalid={error() === undefined ? "false" : "true"}>
      <FieldLabel>{props.field.label}</FieldLabel>
      <Switch
        fallback={
          <FileDropZone
            label={props.field.label}
            accept={props.accept ?? ""}
            hint={fileHint(props.accept, props.maxBytes)}
            disabled={props.uploading}
            onFile={(file) => {
              if (props.maxBytes !== undefined && file.size > props.maxBytes)
                setRefused(`${file.name} is larger than ${capText(props.maxBytes)}.`);
              else set(file);
            }}
            onRefuse={setRefused}
          />
        }
      >
        <Match when={chosen()}>
          {(file) => <ChosenFile file={file()} onRemove={props.uploading ? undefined : remove} />}
        </Match>
        <Match when={storedBlob(store.input)}>
          {(blob) => (
            <div
              data-slot="stored-file"
              class="flex min-w-0 items-center gap-2 rounded-md border bg-card p-1 text-sm"
            >
              <FileView value={blob()} class="max-h-16 min-w-0 rounded-sm" />
              <IconButton
                label={`Remove ${props.field.label}`}
                variant="ghost"
                size="icon-sm"
                class="ml-auto"
                disabled={props.uploading}
                onClick={remove}
              >
                <XIcon class="size-4" />
              </IconButton>
            </div>
          )}
        </Match>
      </Switch>
      <Show when={props.uploading}>
        <Progress indeterminate aria-label={`Uploading ${props.field.label}`} />
      </Show>
      <FieldError>{error()}</FieldError>
    </Field>
  );
};

const RecordFieldInput = (props: InputProps<ValueInputField>): JSX.Element => {
  const field = props.field;
  const store = useField(props.form, { path: [field.name] });
  switch (field.input) {
    case "text":
      return props.multiline ? (
        <FormTextArea
          field={inputState(props, store, textValue)}
          label={field.label}
          required={field.required}
          rows={4}
        />
      ) : (
        <FormTextField
          field={inputState(props, store, textValue)}
          label={field.label}
          required={field.required}
        />
      );
    case "number":
      return (
        <FormNumberField
          field={inputState(props, store, numberValue)}
          label={field.label}
          required={field.required}
          decimals={props.decimals}
        />
      );
    case "boolean":
      return (
        <FormSwitch
          field={inputState(props, store, booleanValue)}
          label={field.label}
          required={field.required}
        />
      );
    case "date":
      return (
        <FormDatePicker
          field={inputState(props, store, dateValue)}
          label={field.label}
          required={field.required}
        />
      );
    case "enum":
      if (field.multiple === true) {
        // A held value `options` no longer lists stays an option, after the listed ones, so it
        // keeps its pick until the person takes it out: the inputs emit only listed options.
        const loaded = untrack(() => store.input);
        const options = [
          ...field.options,
          ...(isTextList(loaded) ? loaded.filter((value) => !field.options.includes(value)) : []),
        ];
        return field.options.length > LIST_OVER ? (
          <FormMultiCombobox
            field={picksState(props, store)}
            label={field.label}
            required={field.required}
            options={options}
            optionColors={field.colors}
          />
        ) : (
          <FormCheckboxGroup
            field={picksState(props, store)}
            label={field.label}
            options={options}
            optionColors={field.colors}
          />
        );
      }
      return (
        <OptionSelect
          label={field.label}
          required={field.required}
          options={field.options.map((value) => ({ value, label: value }))}
          colors={field.colors}
          state={inputState(props, store, textValue)}
        />
      );
    case "relationship":
      return <RelationshipInput {...props} field={field} />;
  }
};

// InlineField shares this renderer and retains its existing initial/set interface.
const FieldInput = (props: {
  readonly field: ValueInputField;
  readonly initial?: CreateRecordValue;
  readonly set: (
    entered: { readonly value: CreateRecordValue; readonly text: string } | undefined,
  ) => void;
}): JSX.Element => {
  const initial =
    props.initial === undefined && props.field.input === "boolean" ? false : props.initial;
  const form = createForm({
    schema: v.object({ [props.field.name]: v.unknown() }),
    initialInput: { [props.field.name]: initial },
  });
  if (props.initial === undefined && props.field.input === "boolean")
    props.set({ value: false, text: "No" });
  return (
    <RecordFieldInput
      field={props.field}
      form={form}
      edit={false}
      changed={(value) =>
        props.set(
          value === undefined
            ? undefined
            : { value: value as CreateRecordValue, text: valueText(value as CreateRecordValue) },
        )
      }
      optionsLoaded={(_name, options) => {
        if (typeof initial === "string")
          props.set({
            value: initial,
            text:
              options.find((option) => option.value === initial)?.label ?? `${initial} (missing)`,
          });
      }}
    />
  );
};

/** What a RecordForm gives its parts. */
type RecordFormState = {
  readonly step: () => number;
  readonly lastStep: () => boolean;
  /** Loading the record or a failed load. */
  readonly blocked: () => boolean;
  readonly pending: () => boolean;
  /** The dialog is open. */
  readonly open: () => boolean;
  /** An edit form, which loads the record when its dialog opens. */
  readonly edit: () => boolean;
  /** The loaded record's own title (`_label` of a read with labels), when it has one. */
  readonly recordTitle: () => string | undefined;
  readonly openDialog: () => void;
  readonly closeDialog: () => void;
  readonly back: () => void;
  readonly submit: (event: SubmitEvent) => void;
  /** The step heading, alerts, status lines and inputs that RecordFormBody shows. */
  readonly content: () => JSX.Element;
};

const RecordFormContext = createContext<RecordFormState>();

function useRecordForm(part: string): RecordFormState {
  try {
    return useContext(RecordFormContext);
  } catch {
    throw new Error(`${part} must be placed inside RecordForm`);
  }
}

/**
 * Schema-typed create/edit form state. Each input field gets a catalog input chosen by `input`;
 * fixed fields are submitted without an input. Submitting validates required fields, then calls
 * `run` once with the entered and fixed values; while it runs the submit button is disabled, and a
 * failure is shown with the entered values kept.
 * With `steps`, Next validates the current step's required fields, Back does not validate, and only
 * the last step submits; every entered value survives step changes.
 * The parts render it: RecordFormBody, RecordFormBack and RecordFormSubmit, inline or inside
 * RecordFormDialog opened by RecordFormButton. An invalid `steps` renders an alert instead of them.
 */
const RecordForm = <V extends object = Readonly<Record<string, CreateRecordValue>>>(
  props: RecordFormProps<V>,
): JSX.Element => {
  // An update of the page hands an equal list anew: only a list that differs rebuilds the form.
  const fieldList = createMemo(() => props.fields, { equals: sameData });
  // Fields can change on a live source update while this component remains mounted. Rebuild
  // the schema and its controls together; keep entered values for surviving input fields.
  const fieldState = createMemo<{
    fields: readonly CreateRecordInputField[];
    form: FormStore<RecordSchema>;
  }>((previous) => {
    const fields = fieldList().filter((field): field is CreateRecordInputField => !isFixed(field));
    const priorKinds = new Map(previous?.fields.map((field) => [field.name, field.input]));
    const priorInput = untrack(() => (previous === undefined ? {} : getInput(previous.form)));
    return {
      fields,
      form: untrack(() =>
        createForm({
          // The accepted field table defines required checks. Keep loaded nulls and dates exact.
          schema: v.object(
            Object.fromEntries(
              fields.map((field) => [
                field.name,
                v.pipe(
                  v.unknown(),
                  v.check(
                    (value) =>
                      !field.required ||
                      (value !== undefined &&
                        value !== null &&
                        (field.input !== "text" || value !== "") &&
                        (!Array.isArray(value) || value.length > 0)),
                    field.label,
                  ),
                ),
              ]),
            ),
          ),
          initialInput: Object.fromEntries(
            fields.map((field) => [
              field.name,
              priorKinds.get(field.name) === field.input
                ? priorInput[field.name]
                : field.input === "boolean"
                  ? false
                  : undefined,
            ]),
          ),
        }),
      ),
    };
  });
  const inputFields = (): readonly CreateRecordInputField[] => fieldState().fields;
  const formState = (): FormStore<RecordSchema> => fieldState().form;
  const defaults = (): Record<string, unknown> =>
    Object.fromEntries(
      inputFields()
        .filter((field) => field.input === "boolean")
        .map((field) => [field.name, false]),
    );
  let submitAttempt = 0;
  const [generation, setGeneration] = createSignal(1);
  let stepRoot: HTMLDivElement | undefined;
  const transition = createStepTransition(() => stepRoot);
  const step = transition.step;
  const setStep = transition.go;
  const [open, setOpen] = createSignal(false);
  const [loaded, setLoaded] = createSignal<"loading" | "ready" | "failed">("ready");
  const [loadFailure, setLoadFailure] = createSignal("");
  let loadAttempt = 0;
  onCleanup(() => {
    loadAttempt += 1;
    submitAttempt += 1;
  });

  const openDialog = async (load: () => Promise<V>): Promise<void> => {
    const attempt = ++loadAttempt;
    submitAttempt += 1;
    setMissing([]);
    setFailure(undefined);
    setUploadRefusals({});
    transition.reset();
    setLoaded("loading");
    setRecordTitle(undefined);
    setOpen(true);
    try {
      const values = await load();
      if (attempt !== loadAttempt) return;
      const initial = values as Readonly<Record<string, CreateRecordValue>>;
      // A titleless record's _label is its id, which names nothing to the person.
      const label = (values as { readonly _label?: unknown; readonly id?: unknown })._label;
      setRecordTitle(
        typeof label === "string" && label !== "" && label !== (values as { id?: unknown }).id
          ? label
          : undefined,
      );
      reset(formState(), {
        initialInput: {
          ...defaults(),
          ...Object.fromEntries(
            inputFields()
              .filter((field) => initial[field.name] !== undefined)
              .map((field) => [field.name, initial[field.name]]),
          ),
        },
      });
      setGeneration(generation() + 1);
      setLoaded("ready");
    } catch (error) {
      if (attempt !== loadAttempt) return;
      setLoadFailure(error instanceof Error ? error.message : "The record could not be loaded.");
      setLoaded("failed");
    }
  };

  const [recordTitle, setRecordTitle] = createSignal<string | undefined>(undefined);
  const [missing, setMissing] = createSignal<readonly string[]>([]);
  const [pending, setPending] = createSignal(false);
  const [failure, setFailure] = createSignal<string | undefined>(undefined);
  // The file field whose file is uploading, and why a submit's upload failed, by field name.
  const [uploading, setUploading] = createSignal<string | undefined>(undefined);
  const [uploadRefusals, setUploadRefusals] = createSignal<Readonly<Record<string, string>>>({});
  const storage = createHttpStorageRuntime({ fetch: (url, init) => fetch(url, init) });
  let uploads: AbortController | undefined;
  onCleanup(() => uploads?.abort());
  /** Grants, then uploads, one chosen file of field `name`: its blob value. */
  const upload = (name: string, file: File) => {
    const grant = props.grantUpload;
    if (grant === undefined)
      return Promise.reject(new Error("This form has no grantUpload for its file fields."));
    uploads = new AbortController();
    return storage.upload({ grant: () => grant(name), file, signal: uploads.signal });
  };
  // Signal writes commit on the next flush; this flag closes the double-submit window now.
  let inFlight = false;
  // The write runs inside a core action, so an exported app's Router refreshes from its answer.
  const write = action(function* (values: V) {
    yield props.run(values);
  });

  const lastStep = (): boolean => props.steps === undefined || step() === props.steps.length - 1;

  /** The current step's input fields in the step's order, or every input field without steps. */
  const shownFields = (fields = inputFields()): readonly CreateRecordInputField[] => {
    const names = props.steps?.[step()]?.fields;
    if (names === undefined) return fields;
    const byName = new Map(fields.map((field) => [field.name, field]));
    return names.flatMap((name) => byName.get(name) ?? []);
  };

  const submit = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault();
    if (loaded() !== "ready" || inFlight) return;
    const attempt = ++submitAttempt;
    const currentStep = step();
    const currentForm = formState();
    const valid = lastStep()
      ? (await validate(currentForm, { shouldFocus: true })).success
      : await validateFormStep(
          currentForm,
          shownFields().map((field) => [field.name]),
        );
    if (
      attempt !== submitAttempt ||
      currentStep !== step() ||
      loaded() !== "ready" ||
      currentForm !== formState()
    )
      return;
    const errorNames = new Set(getDeepErrorEntries(currentForm).map((entry) => entry.path[0]));
    const absentFields = inputFields().filter((field) => errorNames.has(field.name));
    setMissing(absentFields.map((field) => field.label));
    if (!valid) {
      const first = props.steps?.findIndex((candidate) =>
        absentFields.some((field) => candidate.fields.includes(field.name)),
      );
      if (first !== undefined && first >= 0) setStep(first);
      return;
    }
    if (!lastStep()) {
      setStep(step() + 1);
      return;
    }
    const input = getInput(currentForm);
    const values: Record<string, CreateRecordValue> = {};
    const files: Array<readonly [string, File]> = [];
    for (const field of props.fields) {
      if (isFixed(field)) {
        values[field.name] = field.fixed;
        continue;
      }
      const value = input[field.name];
      if (value instanceof File) files.push([field.name, value]);
      else if (value !== undefined) values[field.name] = value as CreateRecordValue;
    }
    inFlight = true;
    setPending(true);
    setFailure(undefined);
    setUploadRefusals({});
    // The action adopts this tick's writes until it settles: show them now.
    flush();
    // Each chosen file uploads before the write, outside its action, as ConfirmedUpload's do: a
    // refused upload shows on its field and writes nothing. An upload a refused write leaves
    // behind stays pending until storage reclaims it; a retry uploads the file again.
    for (const [name, file] of files) {
      setUploading(name);
      try {
        const blob = await upload(name, file);
        values[name] =
          blob.name === undefined ? { ref: blob.ref } : { ref: blob.ref, name: blob.name };
      } catch (error) {
        inFlight = false;
        setUploading(undefined);
        setPending(false);
        setUploadRefusals({ [name]: actionErrorText(error) });
        return;
      }
    }
    setUploading(undefined);
    try {
      // The field table, prepared from the accepted schema, is what makes these values a V.
      await write(values as V);
    } catch (error) {
      inFlight = false;
      setPending(false);
      setFailure(actionErrorText(error));
      return;
    }
    inFlight = false;
    setPending(false);
    if (currentForm === formState()) succeeded();
    else props.onDone?.();
  };

  const back = (): void => {
    submitAttempt += 1;
    setMissing([]);
    setStep(step() - 1);
  };

  const succeeded = (): void => {
    submitAttempt += 1;
    reset(formState(), { initialInput: defaults() });
    transition.reset();
    setOpen(false);
    setGeneration(generation() + 1);
    props.onDone?.();
  };

  const edit = (): boolean => props.loadInitialValues !== undefined;

  const content = (): JSX.Element => (
    <>
      <Show when={props.steps}>
        {(steps) => (
          <Steps steps={steps().map((entry) => ({ title: entry.label }))} current={step()} />
        )}
      </Show>
      {/* The step's heading and fields render anew on each step change, so both enter. */}
      <Show when={props.steps?.[step()]} keyed>
        {(entry) => <h3 class={["text-sm font-medium", transition.heading()]}>{entry.label}</h3>}
      </Show>
      <Show when={missing().length > 0}>
        <p role="alert" class="text-xs text-destructive">
          Required: {missing().join(", ")}
        </p>
      </Show>
      {/* Formisch keeps values across input disposal; remount after loading or successful create. */}
      <Show when={loaded() === "ready"}>
        <Show when={generation()} keyed>
          {(_generation: number) => (
            <Show when={fieldState()} keyed>
              {(current) => (
                <Show when={step() + 1} keyed>
                  {(_step: number) => (
                    <div ref={stepRoot} class={["grid gap-4", transition.body()]}>
                      <For each={shownFields(current.fields)}>
                        {(field) =>
                          field.input === "file" ? (
                            <FileInput
                              field={field}
                              form={current.form}
                              edit={edit()}
                              accept={props.fileAccept?.[field.name]}
                              maxBytes={props.maxFileBytes}
                              uploading={uploading() === field.name}
                              refusal={uploadRefusals()[field.name]}
                              changed={() => {
                                submitAttempt += 1;
                                // Another file answers the last upload's refusal.
                                setUploadRefusals({});
                              }}
                            />
                          ) : field.input === "relationship" &&
                            field.name === props.pickerField &&
                            props.picker !== undefined ? (
                            <PickerInput
                              field={field}
                              form={current.form}
                              edit={edit()}
                              picker={props.picker}
                              loadOptions={props.loadOptions}
                              optionsLoaded={() => {}}
                              changed={() => {
                                submitAttempt += 1;
                              }}
                            />
                          ) : (
                            <RecordFieldInput
                              field={field}
                              form={current.form}
                              edit={edit()}
                              multiline={
                                field.input === "text" &&
                                (props.multiline ?? []).includes(field.name)
                              }
                              decimals={props.decimals?.[field.name]}
                              loadOptions={props.loadOptions}
                              optionsLoaded={() => {}}
                              changed={() => {
                                submitAttempt += 1;
                              }}
                            />
                          )
                        }
                      </For>
                    </div>
                  )}
                </Show>
              )}
            </Show>
          )}
        </Show>
      </Show>
      {/* The step's fields as skeletons: a label line over a control. */}
      <Show when={loaded() === "loading"}>
        <div role="status" class="grid gap-4">
          <span class="sr-only">Loading record...</span>
          <For each={shownFields()}>
            {() => (
              <div class="grid gap-2">
                <Skeleton class="h-3.5 w-24" />
                <Skeleton class="h-8 rounded-md" />
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={loaded() === "failed"}>
        <ActionFailure message={loadFailure()} />
      </Show>
      <Show when={failure()}>{(message) => <ActionFailure message={message()} />}</Show>
    </>
  );

  const state: RecordFormState = {
    step,
    lastStep,
    blocked: () => loaded() !== "ready",
    pending,
    open,
    edit,
    recordTitle,
    openDialog: () => {
      const load = props.loadInitialValues;
      if (load !== undefined) {
        void openDialog(load);
        return;
      }
      // A create dialog keeps the draft of an earlier opening; only its alerts start over.
      submitAttempt += 1;
      setMissing([]);
      setFailure(undefined);
      setUploadRefusals({});
      setOpen(true);
    },
    closeDialog: () => {
      // A pending save keeps the dialog open, so its outcome is shown.
      if (inFlight) return;
      loadAttempt += 1;
      setOpen(false);
    },
    back,
    submit: (event) => void submit(event),
    content,
  };

  const invalidSteps = (): string | undefined =>
    props.steps === undefined ? undefined : stepsProblem(props.fields, props.steps);

  return (
    <RecordFormContext value={state}>
      <Show
        when={invalidSteps() === undefined}
        fallback={
          <p role="alert" class="text-xs text-destructive">
            {invalidSteps()}
          </p>
        }
      >
        {props.children}
      </Show>
    </RecordFormContext>
  );
};

/** Set inside RecordFormDialog: the body's buttons become the dialog's footer. */
const InDialog = createContext(false);

/** The form element: steps, alerts, one input per shown field, then its children (the buttons). */
const RecordFormBody = (props: { readonly children?: JSX.Element }): JSX.Element => {
  const form = useRecordForm("RecordFormBody");
  const inDialog = useContext(InDialog);
  // In the dialog the buttons are its footer: a full-width row under a rule, with Cancel.
  return (
    <form class="grid gap-4" novalidate onSubmit={(event) => form.submit(event)}>
      {form.content()}
      <Show when={inDialog} fallback={props.children}>
        <div class="-mx-6 -mb-6 mt-2 flex items-center gap-2 border-t px-6 py-4">
          <Button
            type="button"
            variant="ghost"
            disabled={form.pending()}
            onClick={form.closeDialog}
          >
            Cancel
          </Button>
          <div class="ms-auto flex gap-2">{props.children}</div>
        </div>
      </Show>
    </form>
  );
};

const recordFormActionsVariants = cva("flex gap-2", {
  variants: {
    align: { start: "justify-start", center: "justify-center", end: "justify-end" },
  },
  defaultVariants: { align: "start" },
});

/** The row that holds a form's buttons, aligned at its start, center or end. */
const RecordFormActions = (
  props: VariantProps<typeof recordFormActionsVariants> & {
    readonly class?: string;
    readonly children: JSX.Element;
  },
): JSX.Element => (
  <div class={cn(recordFormActionsVariants({ align: props.align }), props.class)}>
    {props.children}
  </div>
);

/** The form's one submit button: its children on the last step, Next on earlier steps. */
const RecordFormSubmit = (
  props: RecordFormButtonProps & { readonly children: JSX.Element },
): JSX.Element => {
  const form = useRecordForm("RecordFormSubmit");
  return (
    <Button
      type="submit"
      variant={props.variant}
      size={props.size}
      class={props.class}
      disabled={form.blocked()}
      loading={form.pending()}
    >
      {form.lastStep() ? props.children : "Next"}
    </Button>
  );
};

/** Returns to the previous step without validating; shown only after the first step. */
const RecordFormBack = (
  props: RecordFormButtonProps & { readonly children?: JSX.Element },
): JSX.Element => {
  const form = useRecordForm("RecordFormBack");
  return (
    <Show when={form.step() > 0}>
      <Button
        type="button"
        variant={props.variant ?? "secondary"}
        size={props.size}
        class={props.class}
        disabled={form.pending()}
        onClick={form.back}
      >
        {props.children ?? "Back"}
      </Button>
    </Show>
  );
};

/**
 * Opens the form's RecordFormDialog: an edit form loads the current record each time, a create
 * form keeps its draft. Inside an ActionMenu it is one of the menu's items, unless `menuItem` is
 * false; `disabled` keeps it from opening.
 */
const RecordFormButton = (
  props: RecordFormButtonProps & {
    readonly children: JSX.Element;
    readonly disabled?: boolean;
    /** False keeps it a button inside an ActionMenu. Read once, when it mounts. */
    readonly menuItem?: boolean;
  },
): JSX.Element => {
  const form = useRecordForm("RecordFormButton");
  // A menu item leads with an icon.
  const inMenu =
    props.menuItem !== false &&
    useActionMenuEntry({
      content: () => (
        <>
          <PencilIcon aria-hidden="true" />
          {props.children}
        </>
      ),
      disabled: () => props.disabled === true,
      onSelect: form.openDialog,
    });
  return (
    <Show when={!inMenu}>
      <Button
        variant={props.variant ?? "secondary"}
        size={props.size ?? "sm"}
        class={props.class}
        disabled={props.disabled}
        onClick={form.openDialog}
      >
        {props.children}
      </Button>
    </Show>
  );
};

/**
 * The form's dialog, shown after RecordFormButton opens it; closing it stops a load, but a running
 * save keeps it open. A save closes it.
 */
const RecordFormDialog = (props: {
  readonly title: string;
  /** Defaults to "Change the fields and save." for an edit form, "Fill in the fields." otherwise. */
  readonly description?: string;
  readonly children: JSX.Element;
}): JSX.Element => {
  const form = useRecordForm("RecordFormDialog");
  return (
    <Show when={form.open()}>
      <Dialog
        open
        onOpenChange={(open: boolean) => {
          if (!open) form.closeDialog();
        }}
      >
        <DialogContent>
          {/* An edit form's title names the loaded record: "Edit Alex Rivera". */}
          <DialogTitle>
            {form.recordTitle() === undefined
              ? props.title
              : `${props.title} ${form.recordTitle()}`}
          </DialogTitle>
          <DialogDescription>
            {props.description ??
              (form.edit() ? "Change the fields and save." : "Fill in the fields.")}
          </DialogDescription>
          <InDialog value={true}>{props.children}</InDialog>
        </DialogContent>
      </Dialog>
    </Show>
  );
};

/** The body of a create form: Back and the submit in a row. */
const createBody = (submit: () => string): JSX.Element => (
  <RecordFormBody>
    <RecordFormActions>
      <RecordFormBack />
      <RecordFormSubmit>{submit()}</RecordFormSubmit>
    </RecordFormActions>
  </RecordFormBody>
);

/**
 * Schema-typed create/edit form in one element: RecordForm with its parts composed in the default
 * layout. With `loadInitialValues` it is an edit form: a secondary small button (default Edit) that
 * opens a dialog titled `label`, whose submit reads Save. Else with `dialog` it is a create form
 * behind a default-variant button with a plus icon (default New), in a dialog titled `label`
 * (default New record) whose footer holds Cancel, Back and `submitLabel` (default Create). Else
 * the form is inline and `label` is its submit text (default Create). `unavailable` disables a
 * dialog or edit form's button under its own text; `confirmation` heads a dialog shown after each
 * save.
 */
const CreateRecordForm = <V extends object = Readonly<Record<string, CreateRecordValue>>>(
  props: CreateRecordFormProps<V>,
): JSX.Element => {
  const [confirmed, setConfirmed] = createSignal(false);
  const view = (
    <RecordForm
      fields={props.fields}
      multiline={props.multiline}
      decimals={props.decimals}
      steps={props.steps}
      loadInitialValues={props.loadInitialValues}
      loadOptions={props.loadOptions}
      fileAccept={props.fileAccept}
      grantUpload={props.grantUpload}
      maxFileBytes={props.maxFileBytes}
      run={props.run}
      onDone={() => {
        if (props.confirmation !== undefined) setConfirmed(true);
        props.onDone?.();
      }}
      pickerField={props.pickerField}
      picker={props.picker}
    >
      <Show
        when={props.loadInitialValues !== undefined}
        fallback={
          <Show when={props.dialog} fallback={createBody(() => props.label ?? "Create")}>
            <RecordFormButton
              variant="default"
              disabled={props.unavailable !== undefined}
              menuItem={props.menuItem}
            >
              {/* Lucide plus. */}
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M5 12h14" />
                <path d="M12 5v14" />
              </svg>
              {props.unavailable ?? props.label ?? "New"}
            </RecordFormButton>
            <RecordFormDialog title={props.label ?? "New record"}>
              {createBody(() => props.submitLabel ?? "Create")}
            </RecordFormDialog>
          </Show>
        }
      >
        <RecordFormButton disabled={props.unavailable !== undefined} menuItem={props.menuItem}>
          {props.unavailable ?? props.label ?? "Edit"}
        </RecordFormButton>
        <RecordFormDialog title={props.label ?? "Edit"}>
          {/* The dialog's footer: Cancel, then Back on a later step, then Save. */}
          <RecordFormBody>
            <RecordFormBack />
            <RecordFormSubmit>Save</RecordFormSubmit>
          </RecordFormBody>
        </RecordFormDialog>
      </Show>
      <Show when={confirmed() && props.confirmation}>
        {(text) => (
          <Dialog
            open
            onOpenChange={(open: boolean) => {
              if (!open) setConfirmed(false);
            }}
          >
            <DialogContent>
              <DialogTitle>{text()}</DialogTitle>
              <DialogFooter>
                <Button onClick={() => setConfirmed(false)}>Done</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </Show>
    </RecordForm>
  ) as unknown as () => JSX.Element;
  // RecordForm's output is its context provider's, a lazy memo torn down with everything below it
  // once nothing reads it. An update of the page replaces the computation that inserted this form;
  // without a reader of its own the open dialog and its draft would go with that computation.
  return createMemo(() => view()) as unknown as JSX.Element;
};

export {
  CreateRecordForm,
  FieldInput,
  RecordForm,
  RecordFormActions,
  RecordFormBack,
  RecordFormBody,
  RecordFormDialog,
  RecordFormButton,
  RecordFormSubmit,
};
export type {
  CreateRecordField,
  CreateRecordFixedField,
  CreateRecordFormProps,
  CreateRecordInputField,
  CreateRecordOption,
  CreateRecordValue,
  RecordFormButtonProps,
  RecordFormProps,
  RelationshipPickerProps,
};
