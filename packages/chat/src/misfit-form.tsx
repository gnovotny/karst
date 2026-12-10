// The misfit questions of a restore confirmation: one single-choice group per misfit, with a typed
// value input where an option asks for one. Logic lives in `misfit-choices.ts`. The form reports the
// resolved `choices` (null while any misfit lacks a valid choice) to its owner on every change.
// `RenameForm` does the same for rename questions: one choice per question. Both start from the
// selections a caller passes (earlier answers). `MisfitConfirm` asks both for a held change and
// confirms it through `OperationConfirmContext`; `PreviewAnswerForm` asks a streamed call's preview
// question and answers it through `PreviewAnswerContext`.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { Button, Checkbox, TextField, TextFieldInput } from "@karst/catalog";
import type { BrowserRestoreConfirmationV1 } from "@karst/authoring-surface/project-history-browser";
import type {
  HistoryShapeMisfitChoiceV1,
  HistoryShapeRenameAnswerV1,
  HistoryShapeRenameQuestionV1,
} from "@karst/authoring-surface/project-history-contract";
import { createSignal, For, Show, untrack, useContext } from "solid-js";

import {
  blockedNote,
  chosenValues,
  choicesOf,
  duplicatingNote,
  emptyingNote,
  inputKind,
  misfitSentence,
  optionLabel,
  parseTypedValue,
  renameAnswersOf,
  renameConflict,
  renameOptionLabel,
  renameQuestionSentence,
  selectionsOfChoices,
  selectOption,
  selectRename,
  toggleSetValue,
  typeValue,
  type MisfitSelections,
  type RenameSelections,
} from "./misfit-choices";
import {
  OperationConfirmContext,
  type OperationConfirmOutcome,
  type PendingMisfitConfirmation,
} from "./operation-confirmation";
import {
  answerPreviewCommand,
  carryPreviewSelections,
  previewAdmissionView,
  previewShapeAnswers,
  previewShapeReady,
  PreviewAnswerContext,
  seedPreviewSelections,
  type PreviewAnswerOutcome,
  type PreviewLabelGroup,
  type PreviewSelections,
} from "./preview-question";
import type { HelmPreviewQuestion } from "./protocol";

type Misfit = NonNullable<BrowserRestoreConfirmationV1["misfits"]>[number];

/** `initial`: the selections it starts from, read once; the owner's choices start as their `choicesOf`. */
export function MisfitForm(props: {
  readonly misfits: readonly Misfit[];
  readonly initial?: MisfitSelections;
  readonly disabled?: boolean;
  readonly onChoices: (
    choices: Readonly<Record<string, HistoryShapeMisfitChoiceV1>> | null,
  ) => void;
  readonly onSelections?: (selections: MisfitSelections) => void;
}): JSX.Element {
  const [selections, setSelections] = createSignal<MisfitSelections>(
    untrack(() => props.initial) ?? {},
  );
  const update = (next: MisfitSelections): void => {
    setSelections(next);
    props.onSelections?.(next);
    props.onChoices(choicesOf(props.misfits, next));
  };
  return (
    <div class="space-y-3" data-helm-misfits="">
      <For each={props.misfits}>
        {(misfit) => {
          const selection = () => selections()[misfit.id];
          const kind = () => inputKind(misfit, selection());
          /** The values a picked `values` option offers to tick. */
          const tickable = (): readonly string[] => {
            const option = misfit.options[selection()?.option ?? -1];
            return option?.action === "set-value" && "input" in option && option.input === "values"
              ? option.values
              : [];
          };
          const invalid = (): string | null => {
            const k = kind();
            const text = selection()?.text ?? "";
            if (k === null || text === "") return null;
            const parsed = parseTypedValue(k, text);
            return parsed.ok ? null : parsed.reason;
          };
          return (
            <fieldset
              class="space-y-1 text-sm"
              data-helm-misfit={misfit.id}
              disabled={props.disabled}
            >
              <legend class="font-medium break-words">{misfitSentence(misfit)}</legend>
              <For each={misfit.options}>
                {(option, index) => (
                  <label class="flex items-start gap-2">
                    <input
                      type="radio"
                      class="mt-1"
                      name={`misfit-${misfit.id}`}
                      checked={selection()?.option === index()}
                      onChange={() => update(selectOption(selections(), misfit, index()))}
                    />
                    <span class="break-words">{optionLabel(misfit, option)}</span>
                  </label>
                )}
              </For>
              <Show when={kind()}>
                {(k) => (
                  <div class="pl-6">
                    <Show when={k() === "values"}>
                      <div
                        role="group"
                        aria-label={`Values for ${misfit.field}`}
                        class="flex flex-wrap gap-x-3 gap-y-1"
                      >
                        <For each={tickable()}>
                          {(value) => (
                            <Checkbox
                              class="text-xs"
                              checked={chosenValues(selection()).includes(value)}
                              onChange={() => update(toggleSetValue(selections(), misfit, value))}
                            >
                              <span class="break-words">{value}</span>
                            </Checkbox>
                          )}
                        </For>
                      </div>
                    </Show>
                    <Show
                      when={k() === "boolean"}
                      fallback={
                        <Show when={k() !== "values"}>
                          <TextField
                            value={selection()?.text ?? ""}
                            onChange={(text: string) =>
                              update(typeValue(selections(), misfit, text))
                            }
                          >
                            <TextFieldInput
                              aria-label={`Value for ${misfit.field}`}
                              type={k() === "date" ? "date" : "text"}
                              spellcheck={false}
                              placeholder={
                                k() === "json"
                                  ? "JSON value"
                                  : k() === "number"
                                    ? "Number"
                                    : k() === "string"
                                      ? "Text"
                                      : undefined
                              }
                              class="h-8 bg-background text-xs"
                            />
                          </TextField>
                        </Show>
                      }
                    >
                      <select
                        aria-label={`Value for ${misfit.field}`}
                        value={selection()?.text ?? ""}
                        class="rounded-md border border-border bg-background px-1 py-0.5 text-xs"
                        onChange={(event) =>
                          update(typeValue(selections(), misfit, event.currentTarget.value))
                        }
                      >
                        <option value="">Choose</option>
                        <option value="true">true</option>
                        <option value="false">false</option>
                      </select>
                    </Show>
                    <Show when={invalid()}>
                      {(reason) => (
                        <p role="alert" class="text-xs text-destructive">
                          {reason()}
                        </p>
                      )}
                    </Show>
                  </div>
                )}
              </Show>
              <Show when={blockedNote(misfit)}>
                {(note) => <p class="text-xs text-muted-foreground">{note()}</p>}
              </Show>
              <Show when={duplicatingNote(misfit)}>
                {(note) => <p class="text-xs text-muted-foreground">{note()}</p>}
              </Show>
              <Show when={emptyingNote(misfit)}>
                {(note) => <p class="text-xs text-muted-foreground">{note()}</p>}
              </Show>
              <Show when={misfit.options.length === 0}>
                <p class="text-xs text-muted-foreground">
                  No option applies. Cancel to keep the current revision.
                </p>
              </Show>
            </fieldset>
          );
        }}
      </For>
    </div>
  );
}

/** `initial`: the selections it starts from, read once; the owner's answers start as their `renameAnswersOf`. */
export function RenameForm(props: {
  readonly questions: readonly HistoryShapeRenameQuestionV1[];
  readonly initial?: RenameSelections;
  readonly disabled?: boolean;
  readonly onRenames: (
    renames: Readonly<Record<string, HistoryShapeRenameAnswerV1>> | null,
  ) => void;
  readonly onSelections?: (selections: RenameSelections) => void;
}): JSX.Element {
  const [selections, setSelections] = createSignal<RenameSelections>(
    untrack(() => props.initial) ?? {},
  );
  const update = (next: RenameSelections): void => {
    setSelections(next);
    props.onSelections?.(next);
    props.onRenames(renameAnswersOf(props.questions, next));
  };
  return (
    <div class="space-y-3" data-helm-renames="">
      <For each={props.questions}>
        {(question) => (
          <fieldset
            class="space-y-1 text-sm"
            data-helm-rename={question.id}
            disabled={props.disabled}
          >
            <legend class="font-medium break-words">{renameQuestionSentence(question)}</legend>
            <For each={question.options}>
              {(option, index) => (
                <label class="flex items-start gap-2">
                  <input
                    type="radio"
                    class="mt-1"
                    name={`rename-${question.id}`}
                    checked={selections()[question.id] === index()}
                    onChange={() => update(selectRename(selections(), question, index()))}
                  />
                  <span class="break-words">{renameOptionLabel(question, option)}</span>
                </label>
              )}
            </For>
          </fieldset>
        )}
      </For>
      <Show when={renameConflict(props.questions, selections())}>
        {(note) => (
          <p role="alert" class="text-xs text-destructive">
            {note()}
          </p>
        )}
      </Show>
    </div>
  );
}

/**
 * The person answers an agent's change that lists misfit rows: one choice per misfit,
 * then Confirm, through the panel's session as `karst confirm` does. A changed set is shown again.
 * Rename questions are asked first, alone: one answer each, then Confirm; misfits may follow.
 */
/** `disabled`: the host holds the confirmation back (Helm's inspector while an agent edits). */
export function MisfitConfirm(props: {
  readonly pending: PendingMisfitConfirmation;
  readonly disabled?: boolean;
}): JSX.Element {
  const confirm = useContext(OperationConfirmContext);
  const pending = untrack(() => props.pending);
  // The misfit form starts from the person's earlier choices the result lists (5.2's prefill).
  const seedOf = (
    listed: readonly Misfit[],
    prefilled: Readonly<Record<string, HistoryShapeMisfitChoiceV1>> | undefined,
  ): MisfitSelections => selectionsOfChoices(listed, prefilled ?? {});
  const [misfits, setMisfits] = createSignal(pending.misfits);
  const [questions, setQuestions] = createSignal(pending.renameQuestions);
  const [taken, setTaken] = createSignal(pending.renames);
  const [seed, setSeed] = createSignal(seedOf(pending.misfits, pending.prefilledChoices));
  const [choices, setChoices] = createSignal<Readonly<
    Record<string, HistoryShapeMisfitChoiceV1>
  > | null>(choicesOf(pending.misfits, seed()));
  const [renames, setRenames] = createSignal<Readonly<
    Record<string, HistoryShapeRenameAnswerV1>
  > | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [outcome, setOutcome] = createSignal<OperationConfirmOutcome | null>(null);
  const asking = (): boolean => questions().length > 0;
  const ready = (): boolean => (asking() ? renames() !== null : choices() !== null);
  const submit = async (): Promise<void> => {
    const send = confirm();
    if (send === null || !ready() || props.disabled === true) return;
    setBusy(true);
    try {
      // Rename answers alone first; then the choices, with the answers taken carried again.
      const next = asking()
        ? await send(props.pending.operationId, {}, { ...taken(), ...renames()! })
        : await send(props.pending.operationId, choices()!, taken());
      setOutcome(next);
      if (
        next.kind === "asks-again" &&
        (next.misfits.length > 0 || next.renameQuestions.length > 0)
      ) {
        const nextSeed = seedOf(next.misfits, next.prefilledChoices);
        setQuestions(next.renameQuestions);
        setMisfits(next.misfits);
        setTaken(next.renames);
        setSeed(nextSeed);
        setChoices(choicesOf(next.misfits, nextSeed));
        setRenames(null);
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      data-helm-misfit-confirmation={props.pending.operationId}
      class="mt-2 space-y-2 rounded-md border border-border p-2"
    >
      <Show
        when={asking()}
        fallback={
          <p>
            Some saved rows do not fit this change. Choose what happens to them, then confirm. The
            agent cannot answer this.
          </p>
        }
      >
        <p>
          This change removes and adds fields or collections. Say which are renames, then confirm.
        </p>
      </Show>
      <Show when={asking() ? questions() : null} keyed>
        {(listed) => (
          <RenameForm
            questions={listed}
            disabled={busy() || outcome()?.kind === "saved"}
            onRenames={setRenames}
          />
        )}
      </Show>
      <Show when={asking() ? null : misfits()} keyed>
        {(listed) => (
          <MisfitForm
            misfits={listed}
            initial={seed()}
            disabled={busy() || outcome()?.kind === "saved"}
            onChoices={setChoices}
          />
        )}
      </Show>
      <Show
        when={confirm() !== null}
        fallback={
          <p>
            Run karst confirm {props.pending.operationId} {asking() ? "--renames" : "--choices"} to
            answer.
          </p>
        }
      >
        <Button
          size="sm"
          variant="default"
          data-helm-action="confirm-misfits"
          disabled={!ready() || outcome()?.kind === "saved" || props.disabled === true}
          loading={busy()}
          onClick={() => {
            void submit();
          }}
        >
          Confirm
        </Button>
      </Show>
      <Show when={outcome()}>
        {(settled) => (
          <p data-helm-misfit-outcome={settled().kind}>
            {settled().kind === "saved"
              ? "Confirmed and saved."
              : settled().kind === "asks-again"
                ? (settled() as Extract<OperationConfirmOutcome, { kind: "asks-again" }>).message
                : (settled() as Extract<OperationConfirmOutcome, { kind: "refused" }>).message}
          </p>
        )}
      </Show>
    </div>
  );
}

function LabelGroups(props: { readonly groups: readonly PreviewLabelGroup[] }): JSX.Element {
  return (
    <ul class="space-y-1">
      <For each={props.groups}>
        {(group) => (
          <li>
            <span class="font-mono break-all">{group.path}</span>
            <ul class="pl-4">
              <For each={group.items}>{(item) => <li class="break-words">{item}</li>}</For>
            </ul>
          </li>
        )}
      </For>
    </ul>
  );
}

/**
 * A streamed call's preview question on its tool row: the admission subjects with Allow and Don't
 * allow, or else the rename questions or misfits with Answer. Rename and misfit forms start from the
 * question's prefill and from `carried`, the person's picks on the question it replaced; every pick
 * is reported to `onSelections` so the next question starts from it. With no
 * {@link PreviewAnswerContext} it shows nothing: there is no `karst confirm` form for it.
 */
export function PreviewAnswerForm(props: {
  readonly question: HelmPreviewQuestion;
  readonly carried?: PreviewSelections;
  readonly onSelections: (selections: PreviewSelections) => void;
}): JSX.Element {
  const answer = useContext(PreviewAnswerContext);
  const question = untrack(() => props.question);
  const carried = untrack(() => props.carried);
  const seed = seedPreviewSelections(question, carried);
  // Until the person picks here, only the picks still carried pass on to a newer question: a
  // newer question's own prefill is newer than this one's.
  let selections = carryPreviewSelections(question, carried);
  props.onSelections(selections);
  const seeded = previewShapeAnswers(seed);
  const [choices, setChoices] = createSignal(seeded.choices);
  const [renames, setRenames] = createSignal(seeded.renames);
  // The answer being sent: its button shows `loading`, the others wait disabled.
  const [busy, setBusy] = createSignal<"answer" | "allow" | "decline" | null>(null);
  const [outcome, setOutcome] = createSignal<PreviewAnswerOutcome | null>(null);
  const report = (next: Partial<PreviewSelections>): void => {
    selections = { ...selections, ...next };
    props.onSelections(selections);
  };
  const draft = (consent?: boolean) => ({
    ...(consent === undefined ? {} : { consent }),
    choices: choices(),
    renames: renames(),
  });
  const settled = (): boolean => busy() !== null || outcome()?.kind === "taken";
  const waits = (key: "answer" | "allow" | "decline"): boolean =>
    (busy() !== null && busy() !== key) || outcome()?.kind === "taken";
  const send = async (consent?: boolean): Promise<void> => {
    const sender = answer();
    const command = answerPreviewCommand(question, draft(consent));
    if (sender === null || command === null || settled()) return;
    setBusy(consent === undefined ? "answer" : consent ? "allow" : "decline");
    try {
      setOutcome(await sender(command));
    } finally {
      setBusy(null);
    }
  };
  const admission =
    question.admission === undefined ? null : previewAdmissionView(question.admission);
  const ready = (): boolean => previewShapeReady(question, draft());
  return (
    <Show when={answer() !== null}>
      <div
        data-helm-preview-question={question.questionId}
        class="mt-2 space-y-2 rounded-md border border-border p-2 text-xs"
      >
        <Show when={admission}>
          {(view) => (
            <div class="space-y-1" data-helm-preview-admission="">
              <p>{view().sentence}</p>
              <Show when={view().allowed.length > 0}>
                <p class="font-medium">Already allowed</p>
                <LabelGroups groups={view().allowed} />
              </Show>
              <p class="font-medium">{view().askedHeading}</p>
              <LabelGroups groups={view().asked} />
              <Show when={view().more}>{(more) => <p>{more()}</p>}</Show>
              <p>{view().cover}</p>
            </div>
          )}
        </Show>
        <Show when={seed.renameQuestions.length > 0}>
          <p>
            This change removes and adds fields or collections. Say which are renames. The agent
            cannot answer this.
          </p>
          <RenameForm
            questions={seed.renameQuestions}
            initial={seed.renameSelections}
            disabled={settled()}
            onRenames={setRenames}
            onSelections={(renameSelections) => report({ renameSelections })}
          />
        </Show>
        <Show when={seed.misfits.length > 0}>
          <p>
            Some saved rows do not fit this change. Choose what happens to them. The agent cannot
            answer this.
          </p>
          <MisfitForm
            misfits={seed.misfits}
            initial={seed.misfitSelections}
            disabled={settled()}
            onChoices={setChoices}
            onSelections={(misfitSelections) => report({ misfitSelections })}
          />
        </Show>
        <div class="flex gap-2">
          <Show
            when={admission !== null}
            fallback={
              <Button
                size="sm"
                variant="default"
                data-helm-action="answer-preview"
                disabled={waits("answer") || !ready()}
                loading={busy() === "answer"}
                onClick={() => {
                  void send();
                }}
              >
                Answer
              </Button>
            }
          >
            <Button
              size="sm"
              variant="default"
              data-helm-action="allow-preview"
              disabled={waits("allow") || !ready()}
              loading={busy() === "allow"}
              onClick={() => {
                void send(true);
              }}
            >
              Allow
            </Button>
            <Button
              size="sm"
              variant="secondary"
              data-helm-action="decline-preview"
              disabled={waits("decline") || !ready()}
              loading={busy() === "decline"}
              onClick={() => {
                void send(false);
              }}
            >
              Don't allow
            </Button>
          </Show>
        </div>
        <Show when={admission !== null && question.shape !== undefined && !ready() && !settled()}>
          <p class="text-muted-foreground">Answer the questions above to allow or decline.</p>
        </Show>
        <Show when={outcome()}>
          {(result) => (
            <p
              data-helm-preview-outcome={result().kind}
              role={result().kind === "refused" ? "alert" : undefined}
              class={result().kind === "refused" ? "text-destructive" : undefined}
            >
              {result().kind === "taken"
                ? "Answer recorded."
                : (result() as Extract<PreviewAnswerOutcome, { kind: "refused" }>).message}
            </p>
          )}
        </Show>
      </div>
    </Show>
  );
}
