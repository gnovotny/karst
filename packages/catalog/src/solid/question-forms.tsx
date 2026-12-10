// Standalone choice and confirmation forms; composition follows R-SHADCN.
import type { JSX } from "@solidjs/web";
import { For, Show, createSignal, createUniqueId } from "solid-js";
import * as v from "valibot";
import { createForm, Form, Field as FormischField, setErrors } from "./vendor/formisch/solid/index";
import { FieldError, FieldGroup, FieldLegend, FieldSet, FieldDescription } from "./ui/field";
import { Button } from "./ui/button";
import { FormCheckbox, FormRadioGroup, FormSelect, type FormFieldState } from "./form-inputs";
import type { InputFormSubmitResult } from "./input-form";
import { createChoiceSession, keyCapFor, type ChoiceSession, type RecapLine } from "./choices-flow";

export interface OptionPickerFormProps {
  options: readonly string[];
  /** Display text per option; options stay the answered keys. */
  optionLabels?: Partial<Record<string, string>>;
  multiple?: boolean;
  label?: string;
  submit(value: unknown): InputFormSubmitResult | Promise<InputFormSubmitResult>;
  cancel(): void;
}

export function OptionPickerForm(props: OptionPickerFormProps) {
  const schema = v.object({
    value: props.multiple ? v.array(v.picklist(props.options)) : v.picklist(props.options),
  });
  const form = createForm({ schema, initialInput: { value: props.multiple ? [] : undefined } });
  async function onSubmit(output: v.InferOutput<typeof schema>) {
    const result = await props.submit(output.value);
    if (!result.ok && result.issues.length > 0) {
      // Choice answers have no object root; issue paths are answer-relative.
      setErrors<typeof schema, ["value"]>(form, {
        path: ["value"],
        errors: result.issues.map((issue) => `Expected ${issue.expected}`) as [string, ...string[]],
      });
    }
  }
  return (
    <Form of={form} onSubmit={onSubmit} class="grid gap-6">
      <FieldSet>
        <FieldLegend>{props.label ?? "Choose"}</FieldLegend>
        <FieldGroup>
          <FormischField of={form} path={["value"]}>
            {(field) => {
              if (props.multiple)
                return (
                  <>
                    <For each={props.options}>
                      {(option) => {
                        const mapped: FormFieldState<boolean> = {
                          get input() {
                            return Array.isArray(field.input) && field.input.includes(option);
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
                              checked
                                ? [...selected.filter((value) => value !== option), option]
                                : selected.filter((value) => value !== option),
                            );
                          },
                        };
                        return (
                          <FormCheckbox
                            field={mapped}
                            label={props.optionLabels?.[option] ?? option}
                          />
                        );
                      }}
                    </For>
                    <FieldError errors={field.errors?.map((message) => ({ message }))} />
                  </>
                );
              return props.options.length <= 4 ? (
                <FormRadioGroup
                  field={field as FormFieldState<string>}
                  options={props.options}
                  optionLabels={props.optionLabels}
                  label={props.label ?? "Choose"}
                  required
                />
              ) : (
                <FormSelect
                  field={field as FormFieldState<string>}
                  options={props.options}
                  optionLabels={props.optionLabels}
                  label={props.label ?? "Choose"}
                  required
                />
              );
            }}
          </FormischField>
        </FieldGroup>
      </FieldSet>
      <div class="flex gap-2">
        <Button type="submit" loading={form.isSubmitting}>
          Submit
        </Button>
        <Button type="button" variant="secondary" onClick={() => props.cancel()}>
          Cancel
        </Button>
      </div>
    </Form>
  );
}

export interface ConfirmFormProps {
  message: string;
  label?: string;
  /** Label of a Reject button that answers `false`; absent renders no Reject button. */
  reject?: string;
  submit(value: unknown): InputFormSubmitResult | Promise<InputFormSubmitResult>;
  cancel(): void;
}

export function ConfirmForm(props: ConfirmFormProps) {
  const [errors, setErrors] = createSignal<{ message: string }[]>([]);
  // The answer being sent: its button shows `loading`, the other waits disabled.
  const [answering, setAnswering] = createSignal<boolean | null>(null);
  async function answer(value: boolean) {
    setAnswering(value);
    try {
      const result = await props.submit(value);
      setErrors(
        result.ok ? [] : result.issues.map((issue) => ({ message: `Expected ${issue.expected}` })),
      );
    } finally {
      setAnswering(null);
    }
  }
  return (
    <form
      class="grid gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        void answer(true);
      }}
    >
      <FieldGroup>
        <FieldDescription>{props.message}</FieldDescription>
        <FieldError errors={errors()} />
      </FieldGroup>
      <div class="flex gap-2">
        <Button type="submit" disabled={answering() === false} loading={answering() === true}>
          {props.label ?? "Confirm"}
        </Button>
        <Show when={props.reject}>
          {(reject) => (
            <Button
              type="button"
              variant="secondary"
              disabled={answering() === true}
              loading={answering() === false}
              onClick={() => void answer(false)}
            >
              {reject()}
            </Button>
          )}
        </Show>
        <Button type="button" variant="secondary" onClick={() => props.cancel()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export interface ChoicesFormOption {
  readonly label: string;
  readonly description?: string;
  readonly recommended?: boolean;
}

export interface ChoicesFormQuestion {
  readonly question: string;
  /** Why the question is asked, shown under it. */
  readonly why?: string;
  readonly options?: readonly ChoicesFormOption[];
  readonly allow_multiple?: boolean;
  /** Absent allows custom text. */
  readonly allow_custom?: boolean;
}

/** One question's answer: option labels in option order, or custom text, never both. */
export interface ChoicesFormAnswer {
  readonly question: string;
  readonly selected: readonly string[];
  readonly custom: string;
}

/** How a form ended: the answers sent, or "Use your defaults". */
export type ChoicesFormResolution =
  | { readonly status: "answered"; readonly answers: readonly ChoicesFormAnswer[] }
  | { readonly status: "skipped" };

export interface ChoicesFormProps {
  questions: readonly ChoicesFormQuestion[];
  /** One answer per question, in order. Issue paths start at the question's index. */
  submit(
    answers: readonly ChoicesFormAnswer[],
  ): InputFormSubmitResult | Promise<InputFormSubmitResult>;
  /** "Use your defaults": the asker picks for the person. */
  skip(): void | Promise<void>;
  /** A form that ended earlier: only its summary shows. */
  resolution?: ChoicesFormResolution;
  /**
   * Answers the person can only send (a recorded run's): they show chosen, nothing changes them,
   * and Skip and "Use your defaults" are off; Back, Next and Done work as usual.
   */
  fixed?: readonly ChoicesFormAnswer[];
}

/** Lucide `x`: the mark of the "Use your defaults" button and of a form left to the defaults. */
const CrossMark = () => (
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
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </svg>
);

// Motion: ChoicesForm pages move with the catalog's step change (260 ms on the step curve), like
// InputForm steps. A fold is a one-row grid whose row opens from 0fr to 1fr, so CSS gives it its
// content's height and nothing measures.
const FOLD_CLASS =
  "grid grid-rows-[0fr] opacity-0 transition-[grid-template-rows,opacity] duration-260 ease-[cubic-bezier(0.25,1,0.3,1)] data-[fold=open]:grid-rows-[1fr] data-[fold=open]:opacity-100 motion-reduce:transition-none";

/**
 * A question page. All pages share one grid cell, so the form is as tall as its tallest page and
 * the footer holds still while pages change. The page coming in is visible at once, so focus can
 * enter it; a page going out stays visible until its slide ends.
 */
const PAGE_CLASS =
  "col-start-1 row-start-1 min-w-0 self-start transition-[opacity,translate,visibility] duration-260 ease-[cubic-bezier(0.25,1,0.3,1)] data-[pos=current]:transition-[opacity,translate] motion-reduce:transition-none data-[pos=next]:invisible data-[pos=next]:translate-x-3 data-[pos=next]:opacity-0 data-[pos=prev]:invisible data-[pos=prev]:-translate-x-3 data-[pos=prev]:opacity-0 rtl:data-[pos=next]:-translate-x-3 rtl:data-[pos=prev]:translate-x-3";

/** The recap page: it fades in where the question pages folded away. */
const RECAP_CLASS =
  "grid min-w-0 gap-4 px-2 outline-none transition-[opacity,visibility] duration-260 ease-[cubic-bezier(0.25,1,0.3,1)] data-[pos=current]:transition-opacity data-[pos=next]:invisible data-[pos=next]:opacity-0 motion-reduce:transition-none";

/** Shared by every answer row: a key cap column, then the row's content. */
const ANSWER_ROW =
  "group relative grid min-h-10 min-w-0 grid-cols-[1.5rem_minmax(0,1fr)] gap-3 rounded-lg p-2 text-sm text-foreground transition-colors duration-150 ease-out hover:bg-tag-teal-foreground/11 data-[checked]:bg-tag-teal-foreground/17 motion-reduce:transition-none";

const OPTION_ROW = `${ANSWER_ROW} cursor-pointer data-[locked]:cursor-default items-center active:bg-tag-teal-foreground/22 has-[input:disabled]:cursor-not-allowed has-[input:disabled]:opacity-50 has-[input:focus-visible]:bg-tag-teal-foreground/11 has-[input:focus-visible]:shadow-[inset_0_0_0_1px_var(--color-tag-teal-foreground)]`;

const TYPED_ROW = `${ANSWER_ROW} cursor-text items-start focus-within:bg-tag-teal-foreground/11`;

/** The square every key cap and recap mark is drawn in. */
const TILE = "grid size-6 place-items-center rounded-md text-xs font-semibold";

/** An answer row's key cap; it fills when its row is chosen. */
const KEY_CAP = `${TILE} border border-tag-teal-foreground/30 text-tag-teal-foreground transition-[background-color,border-color,color] duration-200 ease-out group-data-[checked]:animate-in group-data-[checked]:zoom-in-90 group-data-[checked]:duration-200 group-data-[checked]:border-tag-teal-foreground group-data-[checked]:bg-tag-teal-foreground group-data-[checked]:text-card motion-reduce:transition-none`;

/** The recap's mark for a sent answer; it pops in only when the form ends in view. */
const SENT_MARK = `${TILE} bg-success-foreground text-card`;
const SENT_MARK_ENTRY = "animate-in zoom-in-90 duration-200 ease-out";

/** The recap's mark for a question sent without an answer. */
const EMPTY_MARK = `${TILE} border border-border`;

/** A recap line: the mark, then the answer's text. */
const RECAP_LINE =
  "m-0 grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-3 text-sm leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]";

const KeyCap = (props: { slot: number }) => (
  <span aria-hidden="true" class={KEY_CAP}>
    {keyCapFor(props.slot)}
  </span>
);

/**
 * Folds its content open or shut. A shut fold is also inert and hidden from assistive tech, so
 * nothing in it takes focus.
 */
function Fold(props: { open: boolean; inner: string; children: JSX.Element }) {
  return (
    <div
      class={FOLD_CLASS}
      data-fold={props.open ? "open" : "closed"}
      inert={!props.open}
      aria-hidden={props.open ? undefined : "true"}
    >
      <div class={props.inner}>{props.children}</div>
    </div>
  );
}

interface RowProps {
  session: ChoiceSession;
  at: number;
  slot: number;
  option: ChoicesFormOption;
  /** The radio group's name, shared by the page's rows. */
  group: string;
  multiple: boolean;
}

/** A fixed answer's group: every row's mark back to its recorded state. */
function restoreGroup(box: HTMLInputElement, group: string, session: ChoiceSession, at: number) {
  box.form?.querySelectorAll<HTMLInputElement>(`input[name="${group}"]`).forEach((row, index) => {
    row.checked = session.isChosen(at, index);
  });
}

function OptionRow(props: RowProps) {
  const { session, at, slot, option, multiple } = props;
  const labelId = createUniqueId();
  const detailId = option.description === undefined ? undefined : `${labelId}-detail`;
  const chosen = () => session.isChosen(at, slot);
  return (
    <label
      class={OPTION_ROW}
      data-checked={chosen() ? "" : undefined}
      data-locked={session.locked ? "" : undefined}
      onPointerDown={() => session.pressRow(at, slot)}
      onPointerCancel={() => session.dropPress()}
    >
      <input
        class="absolute inset-0 z-1 m-0 size-full cursor-[inherit] opacity-0"
        type={multiple ? "checkbox" : "radio"}
        name={props.group}
        value={option.label}
        checked={chosen()}
        disabled={session.busy()}
        // The label text alone names the option; its description is read after the name.
        aria-labelledby={labelId}
        aria-describedby={detailId}
        // A click on the radio already chosen changes nothing, so moving on hangs off the click.
        // A fixed answer keeps its marks: the click is cancelled, and every row of the group goes
        // back to its recorded state (a cancelled click need not restore the other radio).
        onClick={(event: MouseEvent) => {
          if (session.locked) {
            event.preventDefault();
            const box = event.currentTarget as HTMLInputElement;
            queueMicrotask(() => restoreGroup(box, props.group, session, at));
            return;
          }
          if (!multiple) session.radioClicked(at, slot);
        }}
        onChange={(event: Event) => {
          const box = event.currentTarget as HTMLInputElement;
          // A fixed answer: whatever changed a mark (an arrow key in the group), every row of the
          // group goes back to its recorded state.
          if (session.locked) {
            restoreGroup(box, props.group, session, at);
            return;
          }
          if (multiple) session.boxChanged(at, slot, box.checked);
          else session.radioChanged(at, slot);
        }}
      />
      <KeyCap slot={slot} />
      <span class="grid min-w-0 gap-0.5">
        <span id={labelId} class="[overflow-wrap:anywhere]">
          {option.label}
          {option.recommended === true ? (
            <span class="text-muted-foreground"> (recommended)</span>
          ) : null}
        </span>
        {detailId === undefined ? null : (
          <span id={detailId} class="text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {option.description}
          </span>
        )}
      </span>
    </label>
  );
}

/** The free-text row, on the letter after the last option; it grows with its lines. */
function TypedRow(props: { session: ChoiceSession; at: number; asked: ChoicesFormQuestion }) {
  const { session, at, asked } = props;
  const optionCount = asked.options?.length ?? 0;
  const hint = optionCount > 0 ? "Something else" : "Type your answer";
  return (
    <label class={TYPED_ROW} data-checked={session.typedText(at).trim() === "" ? undefined : ""}>
      <KeyCap slot={optionCount} />
      <textarea
        ref={session.bindText(at)}
        data-choices-custom=""
        class="m-0 block max-h-40 w-full min-w-0 resize-none overflow-y-auto border-0 bg-transparent p-0 text-sm leading-6 text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
        rows={1}
        maxlength={1000}
        placeholder={hint}
        aria-label={`Your own answer to: ${asked.question}`}
        aria-keyshortcuts="Enter Shift+Enter"
        value={session.typedText(at)}
        readonly={session.locked}
        disabled={session.busy()}
        onInput={(event: InputEvent) =>
          session.textInput(at, event.currentTarget as HTMLTextAreaElement)
        }
        onKeyDown={(event: KeyboardEvent) => session.textKey(event, at)}
      />
    </label>
  );
}

function QuestionPage(props: { session: ChoiceSession; at: number }) {
  const { session, at } = props;
  const asked = session.questions[at]!;
  const multiple = asked.allow_multiple === true;
  const note = asked.why ?? (multiple ? "Choose all that apply." : undefined);
  const group = `choices-${createUniqueId()}`;
  const away = () => session.position(at) !== "current";
  return (
    <section
      ref={session.bindPage(at)}
      class={PAGE_CLASS}
      tabindex="-1"
      aria-label={asked.question}
      data-choices-question={at}
      data-pos={session.position(at)}
      inert={away()}
      aria-hidden={away() ? "true" : undefined}
      onKeyDown={(event: KeyboardEvent) => session.keyOnPage(event, at)}
    >
      <header class="grid gap-1 ps-2 pe-9 pb-3">
        <h2 class="m-0 text-base leading-6 font-semibold text-foreground [overflow-wrap:anywhere]">
          {asked.question}
        </h2>
        {note === undefined ? null : <p class="m-0 text-sm text-muted-foreground">{note}</p>}
      </header>
      <div
        class="grid min-w-0 gap-1"
        role={multiple ? "group" : "radiogroup"}
        aria-label={asked.question}
      >
        {(asked.options ?? []).map((option, slot) => (
          <OptionRow
            session={session}
            at={at}
            slot={slot}
            option={option}
            group={group}
            multiple={multiple}
          />
        ))}
        {asked.allow_custom === false ? null : <TypedRow session={session} at={at} asked={asked} />}
      </div>
      <FieldError class="px-2 pt-1" errors={session.issuesOn(at)} />
    </section>
  );
}

/** One question in the recap: its title over its answers' marks, or over Skipped. */
function RecapEntry(props: {
  question: string;
  lines: readonly RecapLine[];
  arrivedEnded: boolean;
}) {
  const sentMark = props.arrivedEnded ? SENT_MARK : `${SENT_MARK} ${SENT_MARK_ENTRY}`;
  return (
    <section class="grid gap-1.5" aria-label={props.question}>
      <h2 class="m-0 text-sm font-medium text-muted-foreground [overflow-wrap:anywhere]">
        {props.question}
      </h2>
      {props.lines.length === 0 ? (
        <p class={`${RECAP_LINE} text-muted-foreground`}>
          <span aria-hidden="true" class={EMPTY_MARK}>
            –
          </span>
          Skipped
        </p>
      ) : (
        <ul class="m-0 grid list-none gap-1 p-0">
          {props.lines.map((line) => (
            <li class={`${RECAP_LINE} text-foreground`}>
              <span aria-hidden="true" data-answered="" class={sentMark}>
                {line.cap}
              </span>
              {line.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The page after the last question: the sent answers, or a note that the defaults were used. */
function Recap(props: { session: ChoiceSession }) {
  const { session } = props;
  return (
    <section
      ref={session.bindRecap}
      class={RECAP_CLASS}
      tabindex="-1"
      data-choices-summary=""
      data-pos={session.position(session.total)}
      inert={!session.ended()}
      aria-label={session.ended() ? "Answer summary" : undefined}
    >
      <Show when={session.resolution()?.status === "skipped"}>
        <p
          role="status"
          class="m-0 flex items-center gap-2 text-sm text-muted-foreground [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0"
        >
          <CrossMark />
          Left to the defaults
        </p>
      </Show>
      <Show when={session.recap()}>
        {(lines) => [
          <p role="status" class="sr-only">
            Answers sent
          </p>,
          ...session.questions.map((asked, at) => (
            <RecapEntry
              question={asked.question}
              lines={lines()[at] ?? []}
              arrivedEnded={session.arrivedEnded}
            />
          )),
        ]}
      </Show>
    </section>
  );
}

/** "2 of 3": shown only when there is more than one question. */
function Progress(props: { session: ChoiceSession }) {
  const { session } = props;
  const count = () => `${String(session.footerAt() + 1)} of ${String(session.total)}`;
  return (
    <span
      class="ps-1 text-xs text-muted-foreground tabular-nums"
      role="progressbar"
      aria-label="Question progress"
      aria-valuemin={1}
      aria-valuemax={session.total}
      aria-valuenow={session.footerAt() + 1}
      aria-valuetext={`Question ${count()}`}
    >
      {count()}
    </span>
  );
}

/** Back (past the first page), Skip, and Next, which reads Done on the last page and sends. */
function StepButtons(props: { session: ChoiceSession }) {
  const { session } = props;
  const sending = () => session.call() === "send";
  const onLast = () => session.footerAt() === session.total - 1;
  return (
    <span class="ms-auto flex items-center gap-2">
      <Show when={session.footerAt() > 0}>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={session.busy()}
          onClick={() => session.back()}
        >
          Back
        </Button>
      </Show>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={session.busy() || session.locked || session.footerAt() < 0}
        onClick={() => session.skipQuestion()}
      >
        Skip
      </Button>
      <Button
        type="button"
        size="sm"
        loading={sending()}
        loadingLabel="Sending…"
        disabled={(session.busy() && !sending()) || !session.hasAnswer(session.footerAt())}
        onClick={() => session.next()}
      >
        {onLast() ? "Done" : "Next"}
      </Button>
    </span>
  );
}

/**
 * Asks a few questions one page at a time. Options carry letter keys from A; the letter after the
 * last option focuses a typed answer. A single answer moves on `SINGLE_PICK_DWELL_MS` after a
 * completed pointer press or its letter key; arrow keys only change the choice, so a screen reader
 * can hear each option, and Enter moves on. The footer counts the questions and holds Back, Skip
 * and Next (Done on the last page); the corner button hands the choice back to the asker ("Use your
 * defaults"). A question's typed text and its chosen options exclude each other. Pages slide 12 px
 * and fade over 260 ms, and focus that was in the form follows to the new page. Once the answers go
 * out or the defaults are used, the pages fold away and a recap unfolds in their place; the host's
 * issues show on the page of the question they name.
 */
export function ChoicesForm(props: ChoicesFormProps) {
  const session = createChoiceSession(props);
  return (
    <form
      ref={session.bindRoot}
      class="relative grid w-full min-w-0"
      aria-label="Questions"
      novalidate
      data-state={session.state()}
      onSubmit={(event: SubmitEvent) => event.preventDefault()}
    >
      <p aria-live="polite" class="sr-only">
        {session.announcement()}
      </p>
      <Fold open={!session.ended()} inner="grid min-h-0 min-w-0 overflow-hidden">
        {session.questions.map((_, at) => (
          <QuestionPage session={session} at={at} />
        ))}
      </Fold>
      <Fold open={session.ended()} inner="min-h-0 min-w-0 overflow-hidden">
        <Recap session={session} />
      </Fold>
      <FieldError class="px-2 pt-2" errors={session.formIssues()} />
      <Fold open={!session.ended()} inner="min-h-0 overflow-hidden">
        {/* Its padding keeps the buttons' focus rings inside the fold's clip. */}
        <footer class="flex flex-wrap items-center gap-2 px-1 pt-3 pb-1">
          <Show when={session.total > 1}>
            <Progress session={session} />
          </Show>
          <StepButtons session={session} />
        </footer>
      </Fold>
      {/* Last in tab order, so a dialog's first focus lands on an option rather than here. */}
      <Show when={!session.ended()}>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          class="absolute top-0 end-0 z-2"
          aria-label="Use your defaults"
          title="Use your defaults"
          loading={session.call() === "skip"}
          disabled={session.call() === "send" || session.locked}
          onClick={() => void session.useDefaults()}
        >
          <CrossMark />
        </Button>
      </Show>
    </form>
  );
}
