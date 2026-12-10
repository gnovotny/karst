// The classifier trace view: what a recorded classifier turn decided and
// why, and the classifier helper entries inside Pi turns. Everything shown comes from an exact decode
// (`ownHelmClassifierTraceV1`, `readClassifierContextBlock`, `resolveTargetOf`); nothing is rendered raw.
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@karst/catalog";

import type { ClassifierContextEntryView } from "./classifier-context-block";
import {
  ownHelmClassifierTraceV1,
  type HelmClassifierTraceChoiceAnswerV1,
  type HelmClassifierTraceNoulAnswerV1,
  type HelmClassifierTraceProblemV1,
  type HelmClassifierTraceQuestionV1,
  type HelmClassifierTraceV1,
  type JsonValue,
} from "./protocol";

/** 0.95 → "95%", 0.035 → "3.5%". */
export function classifierPercent(probability: number): string {
  return `${String(Math.round(probability * 1000) / 10)}%`;
}

function Section(props: {
  readonly label: string;
  readonly marker: string;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <section data-classifier-trace-section={props.marker} class="flex flex-col gap-1">
      <p class="font-semibold">{props.label}</p>
      {props.children}
    </section>
  );
}

const GROUPS: Readonly<Record<string, string>> = {
  kind: "request kind",
  leftover: "uncovered part",
  member: "membership",
  placement: "placement",
  review: "review",
  answer: "answer to the pending question",
};

function answerText(question: HelmClassifierTraceQuestionV1): string {
  const answer = question.answer;
  if (answer === undefined) return "not asked";
  if (question.type === "noul")
    return `yes ${classifierPercent((answer as HelmClassifierTraceNoulAnswerV1).yes)}`;
  const choice = answer as HelmClassifierTraceChoiceAnswerV1;
  const top = choice.top
    .map((option) => `${option.label} ${classifierPercent(option.probability)}`)
    .join(" · ");
  return `${top} (of ${String(choice.options)} options)`;
}

function status(question: HelmClassifierTraceQuestionV1): "used" | "ignored" | "not-asked" {
  if (question.answer === undefined) return "not-asked";
  return question.used ? "used" : "ignored";
}

const STATUS_TEXT = {
  used: "used",
  ignored: "ignored (speculative)",
  "not-asked": "not asked",
} as const;

function QuestionRow(props: {
  readonly question: HelmClassifierTraceQuestionV1;
  readonly groupLabel: (group: string) => string;
}): JSX.Element {
  return (
    <li
      data-classifier-trace-question={props.question.id}
      data-status={status(props.question)}
      class={props.question.used ? "break-words" : "break-words text-muted-foreground"}
    >
      <span class="font-semibold">{props.question.label}</span>
      <span>
        {" "}
        [{props.groupLabel(props.question.group)}, {STATUS_TEXT[status(props.question)]}]:{" "}
      </span>
      <span data-classifier-trace-answer="">{answerText(props.question)}</span>
    </li>
  );
}

function problemText(problem: HelmClassifierTraceProblemV1): string {
  switch (problem.kind) {
    case "tie":
      return `Tie on ${problem.label}: ${problem.options.map((option) => option.label).join(" or ")}`;
    case "missing":
      return `Missing ${problem.label}${problem.required ? " (required)" : ""}${problem.options.length === 0 ? "" : `: one of ${problem.options.map((option) => option.label).join(", ")}`}`;
    case "uncovered":
      return `Uncovered ${problem.label}: ${problem.reason} (${problem.code})`;
  }
}

function TraceBody(props: { readonly trace: HelmClassifierTraceV1 }): JSX.Element {
  const trace = () => props.trace;
  const constructions = createMemo(
    () => new Map((trace().constructions ?? []).map((row) => [row.id, row.label])),
  );
  const groupLabel = (group: string): string =>
    GROUPS[group] ?? constructions().get(group) ?? group;
  /** Distinct questions the trace kept, in `questions` or a review round; `questionCount` counts every one asked. */
  const shown = createMemo(
    () =>
      new Set(
        [
          ...(trace().questions ?? []),
          ...(trace().reviews ?? []).flatMap((review) => review.questions),
        ].map((question) => question.id),
      ).size,
  );
  const questionsLabel = (count: number): string =>
    shown() >= trace().questionCount
      ? `Questions (${String(count)})`
      : `Questions (${String(count)}; ${String(trace().questionCount)} asked in all)`;
  return (
    <div class="mt-1 flex flex-col gap-2 rounded-md bg-muted p-2 text-xs">
      <Show when={trace().truncated}>
        <p data-classifier-trace-truncated="" class="text-warning-foreground">
          Trace truncated: {String(shown())} of {String(trace().questionCount)} questions kept.
        </p>
      </Show>
      <Show when={trace().spelling}>
        {(spelling) => (
          <Section label="Spell check" marker="spelling">
            <Show when={spelling().enabled} fallback={<p>Off.</p>}>
              <Show when={spelling().skipped}>{(reason) => <p>Skipped: {reason()}</p>}</Show>
              <Show when={spelling().changes.length === 0 && spelling().skipped === undefined}>
                <p>No changes.</p>
              </Show>
              <ul class="flex flex-col gap-1">
                <For each={spelling().changes}>
                  {(change) => (
                    <li data-classifier-spell-fix={change.word}>
                      {change.word} → {change.replacement} ({change.reason})
                    </li>
                  )}
                </For>
              </ul>
              <Show when={spelling().asked > 0}>
                <p>{String(spelling().asked)} ambiguous words asked of the classifier.</p>
              </Show>
              <Show when={spelling().ties.length > 0}>
                <p data-classifier-spell-ties="">
                  Kept as typed (tie): {spelling().ties.join(", ")}
                </p>
              </Show>
              <Show when={spelling().failed}>
                <p>A spelling answer could not be applied; those words were kept as typed.</p>
              </Show>
            </Show>
          </Section>
        )}
      </Show>
      <Show when={trace().requests}>
        {(requests) => (
          <Section label={`Classifier requests (${String(requests().length)})`} marker="requests">
            <ul class="flex flex-col gap-1">
              <For each={requests()}>
                {(request) => (
                  <li data-classifier-trace-request={request.purpose}>
                    {request.purpose}: {String(request.questions)} questions, about{" "}
                    {String(request.estimatedTokens)} tokens
                    {request.usage === null
                      ? ""
                      : `; used ${String(request.usage.inputTokens)} in, ${String(request.usage.outputTokens)} out`}
                  </li>
                )}
              </For>
            </ul>
          </Section>
        )}
      </Show>
      <Section label="Building blocks" marker="constructions">
        <Show when={trace().constructions}>
          {(rows) => <p>{String(rows().length)} offered.</p>}
        </Show>
        <p data-classifier-trace-selected="">
          Chosen:{" "}
          {trace().selected.length === 0
            ? "none"
            : trace()
                .selected.map((id) => constructions().get(id) ?? id)
                .join(", ")}
        </p>
      </Section>
      <Show when={trace().questions}>
        {(questions) => (
          <Section label={questionsLabel(questions().length)} marker="questions">
            <ul class="flex flex-col gap-1">
              <For each={questions()}>
                {(question) => <QuestionRow question={question} groupLabel={groupLabel} />}
              </For>
            </ul>
          </Section>
        )}
      </Show>
      <Show when={trace().interpretations?.length}>
        <Section label="Interpretations" marker="interpretations">
          <pre class="whitespace-pre-wrap break-words font-mono">
            {(trace().interpretations ?? []).join("\n")}
          </pre>
        </Section>
      </Show>
      <Show when={trace().problems?.length}>
        <Section label="Ties, missing and uncovered" marker="problems">
          <ul class="flex flex-col gap-1">
            <For each={trace().problems ?? []}>
              {(problem) => (
                <li data-classifier-trace-problem={problem.kind} class="break-words">
                  {problemText(problem)}
                </li>
              )}
            </For>
          </ul>
        </Section>
      </Show>
      <Show when={trace().reviews?.length}>
        <Section label="Review rounds" marker="reviews">
          <For each={trace().reviews ?? []}>
            {(review) => (
              <div data-classifier-trace-review={String(review.round)} class="flex flex-col gap-1">
                <p>
                  Round {String(review.round)}: {review.verdict}
                  {review.unsatisfied === undefined
                    ? ""
                    : review.unsatisfied === null
                      ? "; unsatisfied: a part not listed"
                      : `; unsatisfied: ${review.unsatisfied}`}
                  {review.added === undefined || review.added.length === 0
                    ? ""
                    : `; added ${review.added.map((id) => constructions().get(id) ?? id).join(", ")}`}
                </p>
                <ul class="flex flex-col gap-1">
                  <For each={review.questions}>
                    {(question) => <QuestionRow question={question} groupLabel={groupLabel} />}
                  </For>
                </ul>
              </div>
            )}
          </For>
        </Section>
      </Show>
      <Show when={trace().placement}>
        {(placement) => {
          const at = placement();
          return (
            <p data-classifier-trace-placement={at.kind}>
              Placement:{" "}
              {at.kind === "entry" ? "the new program's entry" : `${at.name} in ${at.path}`}
            </p>
          );
        }}
      </Show>
      <Show when={trace().result}>
        {(result) => (
          <Section label={`Result: ${result().status}`} marker="result">
            <ul class="flex flex-col gap-1">
              <For each={result().templates}>
                {(template) => (
                  <li
                    data-classifier-trace-template={template.name}
                    data-covered={String(template.covered)}
                  >
                    {template.name}: {template.covered ? "covered" : "not covered"}
                  </li>
                )}
              </For>
            </ul>
            <Show when={result().diagnostics.length > 0}>
              <p>Diagnostics: {result().diagnostics.join(", ")}</p>
            </Show>
            <p>
              Working draft: {result().draft.dirty ? "pending changes" : "clean"}
              {result().draft.invalidated ? ", invalidated" : ""}
            </p>
          </Section>
        )}
      </Show>
      <Show when={trace().outcome}>
        {(outcome) => (
          <p data-classifier-trace-outcome={outcome()}>
            Outcome: {outcome() === "handoff" ? "handed off to Pi" : outcome()}
          </p>
        )}
      </Show>
    </div>
  );
}

/** The expandable trace of one recorded classifier turn; an undecodable trace says so instead. */
export function ClassifierTraceView(props: { readonly trace: JsonValue }): JSX.Element {
  const decoded = createMemo(
    (): { readonly trace: HelmClassifierTraceV1 } | { readonly error: string } => {
      try {
        return { trace: ownHelmClassifierTraceV1(props.trace) };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    },
  );
  return (
    <Show
      when={
        "trace" in decoded()
          ? (decoded() as { readonly trace: HelmClassifierTraceV1 }).trace
          : undefined
      }
      fallback={
        <p data-classifier-trace-unavailable="" class="text-xs text-muted-foreground">
          Trace unavailable: {(decoded() as { readonly error?: string }).error}
        </p>
      }
    >
      {(trace) => (
        <Collapsible data-classifier-trace="">
          <CollapsibleTrigger class="text-xs text-muted-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm">
            Trace
          </CollapsibleTrigger>
          <CollapsibleContent>
            <TraceBody trace={trace()} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </Show>
  );
}

/** What a `<karst-context>` block's entries say about who attached them: the classifier, the person's node picks, or both. */
export function contextEntriesOrigin(entries: readonly ClassifierContextEntryView[]): {
  readonly title: string;
  readonly caption: string;
} {
  const nodes = entries.filter((entry) => entry.kind === "application-node").length;
  if (nodes === 0)
    return {
      title: "Attached context",
      caption:
        "Attached for Pi by classifier context selection. Selection probabilities are not recorded.",
    };
  if (nodes === entries.length)
    return {
      title: "Selected nodes",
      caption: "Application nodes selected in Studio, attached for Pi.",
    };
  return {
    title: "Attached context",
    caption:
      "Attached for Pi: application nodes selected in Studio, and classifier-selected context (selection probabilities are not recorded).",
  };
}

/** The `<karst-context>` block attached to a user prompt, folded in its turn's activity view. */
export function ClassifierContextView(props: {
  readonly entries: readonly ClassifierContextEntryView[];
}): JSX.Element {
  const origin = (): ReturnType<typeof contextEntriesOrigin> => contextEntriesOrigin(props.entries);
  return (
    <Collapsible class="mt-1" data-classifier-context="">
      <CollapsibleTrigger class="text-xs text-muted-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm">
        {origin().title} ({String(props.entries.length)})
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div class="mt-1 flex flex-col gap-2 rounded-md bg-muted p-2 text-xs">
          <p class="text-muted-foreground">{origin().caption}</p>
          <For each={props.entries}>
            {(entry) => (
              <div data-classifier-context-entry={entry.kind}>
                <p class="break-words">
                  <span class="font-semibold">{entry.kind}</span> {entry.heading}
                </p>
                <Show when={entry.excerpt.length > 0}>
                  <pre class="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-background p-2 font-mono">
                    {entry.excerpt}
                  </pre>
                </Show>
              </div>
            )}
          </For>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
