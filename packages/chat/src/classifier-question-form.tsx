// A pending classifier question as a host-rendered form. The transcript and the page host
// render it with the catalog question components and answer through `classifier_answer`.
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";
import { ConfirmForm, InputForm, OptionPickerForm } from "@karst/catalog";
import { installedPageObservation } from "@karst/client-runtime/page-observation";

import {
  ownClassifierAnswerDataV1,
  type HelmClassifierFormValuesV1,
  type HelmClassifierPendingV2,
  type ClassifierAnswerIssueV1,
  type ClassifierAnswerV1,
  type ClassifierFormV1,
  type JsonValue,
} from "./protocol";
import type { OpenClassifierRecord } from "./classifier-record";
import type { HelmCommandFailure, HelmCommandResult } from "./binding";
import { createPageHighlight } from "./page-highlight";

export {
  classifierRecord,
  openClassifierQuestion,
  type ClassifierWaiting,
  type OpenClassifierRecord,
} from "./classifier-record";

/**
 * The open `input` form's current values for a composer. The form reports them at creation
 * and after each change; `attach` returns them for the message being sent, only while the open
 * record is the `input` form they belong to. Values of any other record are dropped, so a closed
 * or replaced question never sends stale values. Pick and confirm forms attach nothing.
 */
export interface ClassifierFormInput {
  readonly report: (turnId: string, values: unknown) => void;
  readonly attach: (
    open: OpenClassifierRecord | undefined,
  ) => HelmClassifierFormValuesV1 | undefined;
}

export function createClassifierFormInput(): ClassifierFormInput {
  let latest: { readonly turnId: string; readonly values: unknown } | undefined;
  return {
    report: (turnId, values) => {
      latest = { turnId, values };
    },
    attach: (open) => {
      if (
        open === undefined ||
        open.pending.form.kind !== "input" ||
        latest?.turnId !== open.turnId
      ) {
        latest = undefined;
        return undefined;
      }
      // JSON as the wire carries it: an unset field is absent, not `undefined`.
      const encoded = JSON.stringify(latest.values);
      return encoded === undefined
        ? undefined
        : { turnId: open.turnId, values: JSON.parse(encoded) as JsonValue };
    },
  };
}

/** What `classifier_answer` did with an answer. */
export type ClassifierAnswerOutcome =
  | { readonly kind: "accepted" }
  /** A `{ value }` answer failed the host's check; no turn started. */
  | { readonly kind: "issues"; readonly issues: readonly ClassifierAnswerIssueV1[] }
  | { readonly kind: "refused"; readonly message: string };

/** Answers a recorded classifier question with `classifier_answer`. */
export type ClassifierAnswerHandler = (
  turnId: string,
  answer: ClassifierAnswerV1,
) => Promise<ClassifierAnswerOutcome>;

/** A `classifier_answer` command result as an outcome; `failureText` renders a refusal. */
export function classifierAnswerOutcome(
  result: HelmCommandResult,
  failureText: (failure: HelmCommandFailure) => string,
): ClassifierAnswerOutcome {
  if (!result.ok) return { kind: "refused", message: failureText(result.failure) };
  try {
    const data = ownClassifierAnswerDataV1(result.response.data);
    return data === undefined ? { kind: "accepted" } : { kind: "issues", issues: data.issues };
  } catch (error) {
    // Never shown as accepted: nothing says whether the answer took effect.
    return {
      kind: "refused",
      message: `The answer reply is malformed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** The question and the note of a pending record. */
export function ClassifierQuestionText(props: {
  readonly pending: HelmClassifierPendingV2;
}): JSX.Element {
  return (
    <>
      <p data-classifier-question-text="" class="whitespace-pre-wrap break-words">
        {props.pending.question}
      </p>
      <Show when={props.pending.note}>
        {(note) => (
          <p
            data-classifier-note=""
            class="text-xs text-muted-foreground whitespace-pre-wrap break-words"
          >
            {note()}
          </p>
        )}
      </Show>
    </>
  );
}

/**
 * An option's label by key: a pick's option label, or an `input` form's label of that option at
 * the first node offering it (labels are keyed by node path and option, e.g. `targets` and `e2`).
 */
function optionLabels(form: ClassifierFormV1): ReadonlyMap<string, string> {
  switch (form.kind) {
    case "pick":
      return new Map(form.options.map((option) => [option.key, option.label]));
    case "confirm":
      return new Map();
    case "input": {
      const nodes = form.definition.nodes;
      // Index-free paths: a field by name, an array item as `*`, the root as nothing.
      const paths: string[] = [];
      nodes.forEach((node, at) => {
        const parent = nodes[node.parent];
        const segment = node.parent < 0 ? undefined : parent?.kind === "array" ? "*" : node.name;
        paths[at] =
          segment === undefined
            ? ""
            : paths[node.parent] === ""
              ? segment
              : `${paths[node.parent]!}.${segment}`;
      });
      const byPath = new Map(
        form.optionLabels.map((row) => [`${row.path}\0${row.option}`, row.label]),
      );
      const labels = new Map<string, string>();
      nodes.forEach((node, at) => {
        for (const option of node.options) {
          const label = byPath.get(`${paths[at]!}\0${option}`);
          if (label !== undefined && !labels.has(option)) labels.set(option, label);
        }
      });
      return labels;
    }
  }
}

/**
 * Highlight the current renderings of a target question's options in the page: every
 * root of every match of each option's page occurrences, redrawn on each committed observation
 * change. An option with nothing rendered (a closed dialog, another page) stays usable in the form
 * without a highlight. Returns the stop function; undefined when there is nothing to follow.
 */
export function followPageTargets(
  document: Document,
  pending: HelmClassifierPendingV2,
): (() => void) | undefined {
  const observation = installedPageObservation();
  const targets = pending.pageTargets;
  if (observation === undefined || targets === undefined || targets.length === 0) return undefined;
  const labels = optionLabels(pending.form);
  const highlight = createPageHighlight(document, "candidates");
  const draw = (): void =>
    highlight.show(
      targets.flatMap((target) =>
        target.occurrences.flatMap((occurrence) =>
          observation.matches(occurrence).map((match) => ({
            nodes: match.roots,
            label: labels.get(target.key) ?? target.key,
            tone: "candidate" as const,
          })),
        ),
      ),
    );
  draw();
  const unsubscribe = observation.subscribe(draw);
  return () => {
    unsubscribe();
    highlight.dispose();
  };
}

/** {@link followPageTargets} while mounted. */
function PageTargets(props: { readonly pending: HelmClassifierPendingV2 }): JSX.Element {
  if (typeof document !== "undefined") {
    const stop = followPageTargets(
      document,
      untrack(() => props.pending),
    );
    if (stop !== undefined) onCleanup(stop);
  }
  return null;
}

/** What the catalog question forms' `submit` resolves to. */
type InputFormSubmitResult = Awaited<ReturnType<Parameters<typeof InputForm>[0]["submit"]>>;

const ACCEPTED: InputFormSubmitResult = { ok: true };
// A refusal shows below the form; the form keeps its input.
const REFUSED: InputFormSubmitResult = { ok: false, issues: [] };

/**
 * The open question's form: `pick` as `OptionPickerForm` (option keys, labels shown), `confirm` as
 * `ConfirmForm` (Approve answers true, Reject false), `input` as `InputForm` started from the
 * record's values. Every form's Cancel answers `{ cancel: true }`. The record is read once:
 * a new question is a new record and so a new form; nothing else re-creates it, so the form keeps
 * its input. One request at a time: a Cancel while an answer is in flight is ignored. After an
 * accepted answer the form shows "Answer sent." until the classifier turn the answer started has run and
 * ended; other views close their copy when the newest record changes. A turn that ended
 * without a newer record (stopped, refused or failed) leaves the question open, so the form shows
 * again, fresh.
 */
export function ClassifierQuestionForm(props: {
  readonly record: OpenClassifierRecord;
  readonly answer: ClassifierAnswerHandler;
  /** An `input` form's answer-shaped current values (possibly incomplete), at creation and after each change. */
  readonly onInput?: ((values: unknown) => void) | undefined;
  /** The conversation runs a classifier turn (`HelmState.classifierTurn` is set). */
  readonly turnRunning?: boolean | undefined;
}): JSX.Element {
  const { turnId, pending } = untrack(() => props.record);
  const form = pending.form;
  const [attempt, setAttempt] = createSignal(0);
  const [accepted, setAccepted] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  // Whether a classifier turn ran since this attempt's request was sent.
  const turnSeen = createMemo(
    (previous: { readonly attempt: number; readonly seen: boolean } | undefined) => {
      const current = attempt();
      return {
        attempt: current,
        seen: props.turnRunning === true || (previous?.attempt === current && previous.seen),
      };
    },
  );
  const sent = (): boolean => accepted() && !(turnSeen().seen && props.turnRunning !== true);
  let inFlight = false;
  const send = async (answer: ClassifierAnswerV1): Promise<InputFormSubmitResult> => {
    if (inFlight) return REFUSED;
    inFlight = true;
    setAttempt((value) => value + 1);
    setAccepted(false);
    setError(null);
    try {
      const outcome = await props.answer(turnId, answer);
      switch (outcome.kind) {
        case "accepted":
          setAccepted(true);
          return ACCEPTED;
        case "issues":
          return { ok: false, issues: outcome.issues };
        case "refused":
          setError(outcome.message);
          return REFUSED;
      }
    } finally {
      inFlight = false;
    }
  };
  const cancel = (): void => void send({ cancel: true });
  const controls = (): JSX.Element => {
    switch (form.kind) {
      case "pick": {
        const labels = Object.fromEntries(form.options.map((option) => [option.key, option.label]));
        return (
          <OptionPickerForm
            options={form.options.map((option) => option.key)}
            optionLabels={labels}
            submit={(value) => send({ option: String(value) })}
            cancel={cancel}
          />
        );
      }
      case "confirm":
        return (
          <ConfirmForm
            message={form.summary}
            label={form.approve}
            reject={form.reject}
            submit={(value) => send({ confirm: value === true })}
            cancel={cancel}
          />
        );
      case "input":
        return (
          <InputForm
            definition={form.definition}
            initial={form.values}
            labels={form.labels}
            optionLabels={form.optionLabels}
            onInput={(values) => props.onInput?.(values)}
            submit={(value) => send({ value: value as JsonValue })}
            cancel={cancel}
          />
        );
    }
  };
  return (
    <div
      data-classifier-form-turn={turnId}
      data-classifier-form={form.kind}
      class="flex flex-col gap-2"
    >
      <Show
        when={!sent()}
        fallback={
          <p role="status" class="text-xs text-muted-foreground">
            Answer sent.
          </p>
        }
      >
        {controls()}
        <PageTargets pending={pending} />
      </Show>
      <Show when={error()}>
        {(message) => (
          <p role="alert" class="text-xs text-destructive">
            {message()}
          </p>
        )}
      </Show>
    </div>
  );
}
