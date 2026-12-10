import type { JSX } from "@solidjs/web";
import { Show, action, createSignal, flush, untrack } from "solid-js";
import PencilIcon from "@lucide/solid/icons/pencil";

import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import { ActionFailure } from "./action-failure";
import { actionErrorText } from "./failure-text";
import {
  FieldInput,
  type CreateRecordInputField,
  type CreateRecordValue,
} from "./create-record-form";
import { shownText } from "./record-values";

type InlineFieldDescriptor = Exclude<
  CreateRecordInputField,
  { readonly input: "relationship" | "file" }
>;
type InlineFieldProps = {
  /** Writes the saved value, using the record id captured when editing starts. */
  readonly run: (id: string, value: CreateRecordValue) => Promise<unknown>;
  /** The currently selected record id; changing it discards the draft. */
  readonly id: string | undefined;
  /** The already loaded record from the enclosing detail. */
  readonly record: Readonly<Record<string, unknown>> | null | undefined;
  /** Schema-derived scalar input, requiredness and enum options. */
  readonly field: InlineFieldDescriptor;
  readonly onDone?: () => void;
};

const InlineField = (props: InlineFieldProps): JSX.Element => (
  <Show when={props.id} keyed>
    {(id: string) => <InlineFieldSession {...props} id={id} currentId={() => props.id} />}
  </Show>
);

const InlineFieldSession = (
  props: InlineFieldProps & { readonly id: string; readonly currentId: () => string | undefined },
): JSX.Element => {
  const [editing, setEditing] = createSignal(false);
  const [missing, setMissing] = createSignal(false);
  const [pending, setPending] = createSignal(false);
  const [failure, setFailure] = createSignal<string | undefined>(undefined);
  // Signal writes commit on the next flush; this flag closes the double-submit window now.
  let inFlight = false;
  // The write runs inside a core action, so an exported app's Router refreshes from its answer.
  const write = action(function* (id: string, value: CreateRecordValue) {
    yield props.run(id, value);
  });
  let initial: CreateRecordValue | undefined;
  let draft: CreateRecordValue | undefined;
  let form: HTMLFormElement | undefined;
  // Leaving the edit unmounts the form; focus inside it returns to the row's pencil.
  let refocus = false;
  const leave = (): void => {
    refocus = form?.contains(document.activeElement) === true;
    setEditing(false);
  };
  const edit = (): void => {
    initial = untrack(() => props.record?.[props.field.name]) as CreateRecordValue | undefined;
    draft = initial;
    setMissing(false);
    setFailure(undefined);
    setEditing(true);
  };
  const cancel = (): void => {
    if (!inFlight) leave();
  };
  const save = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault();
    if (inFlight) return;
    const absent = props.field.required && (draft === undefined || draft === null);
    setMissing(absent);
    if (absent) return;
    inFlight = true;
    setPending(true);
    setFailure(undefined);
    // The action adopts this tick's writes until it settles: show them now.
    flush();
    try {
      await write(props.id, draft ?? null);
    } catch (error) {
      inFlight = false;
      setPending(false);
      setFailure(actionErrorText(error));
      return;
    }
    inFlight = false;
    setPending(false);
    leave();
    if (props.currentId() === props.id) props.onDone?.();
  };
  // A DetailList row with a pencil; the edit opens in the row.
  return (
    <div class="grid min-h-11 gap-2 rounded-xl border bg-card px-4 py-1.5 text-sm">
      <Show
        when={editing()}
        fallback={
          <div class="flex min-w-0 items-center gap-3">
            <span class="text-muted-foreground">{props.field.label}</span>
            <span class="ms-auto min-w-0 truncate" data-inline-field-value="">
              {shownText(props.record?.[props.field.name])}
            </span>
            <IconButton
              ref={(element: HTMLButtonElement) => {
                if (!refocus) return;
                refocus = false;
                queueMicrotask(() => element.focus());
              }}
              label={`Edit ${props.field.label}`}
              variant="ghost"
              onClick={edit}
            >
              <PencilIcon class="size-4" />
            </IconButton>
          </div>
        }
      >
        <form
          ref={form}
          class="grid gap-3 py-1.5 animate-in fade-in-0 duration-160 ease-out"
          novalidate
          onSubmit={(event) => void save(event)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              cancel();
            }
          }}
        >
          <FieldInput
            field={props.field}
            initial={initial}
            set={(entered) => {
              draft = entered?.value ?? null;
            }}
          />
          <Show when={missing()}>
            <p role="alert" class="text-xs text-destructive">
              Required: {props.field.label}
            </p>
          </Show>
          <Show when={failure()}>{(message) => <ActionFailure message={message()} />}</Show>
          <div class="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={pending()} onClick={cancel}>
              Cancel
            </Button>
            <Button type="submit" size="sm" loading={pending()}>
              Save
            </Button>
          </div>
        </form>
      </Show>
    </div>
  );
};

export { InlineField };
export type { InlineFieldDescriptor, InlineFieldProps };
