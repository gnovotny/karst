import type { JSX } from "@solidjs/web";
import {
  createContext,
  createEffect,
  createSignal,
  For,
  onCleanup,
  onSettled,
  Show,
  untrack,
  useContext,
  type Accessor,
} from "solid-js";
import { ChoicesForm, Dialog, DialogContent, DialogTitle } from "@karst/catalog";
import { Check, Minus } from "@karst/catalog/icons";
import { Program } from "@karst/client-runtime/programs";
import {
  createQuestionMount,
  QuestionClosedError,
  questionPageChannel,
  type QuestionChannel,
  type QuestionSubmitResult,
} from "./program-question";
import type { BottomFollower } from "./follow-bottom";
import { PreviewAnswerForm } from "./misfit-form";
import { RowDeleteConfirm } from "./row-delete-confirm";
import { rowHoldView, type RowHoldView } from "./row-hold-view";
import type { PreviewSelections } from "./preview-question";
import type {
  HelmChoicesQuestion,
  HelmPreviewQuestion,
  HelmProgramQuestion,
  HelmQuestion,
} from "./protocol";
import type { HelmToolCall } from "./state";
import { TranscriptScrollContext } from "./transcript-window";
import { mcpResultOf } from "./tool-result";

export interface HelmQuestions {
  readonly open: Accessor<readonly HelmQuestion[]>;
  readonly applicationAccess: boolean;
  readonly channel: QuestionChannel;
  /**
   * Why this view shows a status line instead of the form of one `chat` or `dialog` question (an
   * `await_program` question id, or a classifier question's record `turnId`): another view on the page shows it,
   * or the application placed it (`onAsk`). Null when this view shows it.
   */
  readonly deferred?: (questionId: string) => string | null;
  /** Whether another actor answers the question (a replay, from its recording): its form shows inert. */
  readonly locked?: (question: HelmQuestion) => boolean;
  /**
   * A locked `choices` question waiting for the person (a replay held at it): the answers its form
   * shows fixed, and the Submit that sends them. Its form is live, not inert. Null otherwise.
   */
  readonly recorded?: (question: HelmQuestion) => HelmRecordedAnswer | null;
  /** Attributes on the modals this view portals to the body (Helm's theme mark). */
  readonly overlayMarks?: Readonly<Record<string, string>>;
  /**
   * The host's own dialog shows `dialog` questions, their forms moved there from the call's card
   * (Helm's ask dialog, through a relay): the card renders them as it renders `chat` ones, and
   * keeps them once the dialog is dismissed.
   */
  readonly cardsHoldDialogs?: boolean;
}
export const QuestionsContext = createContext<HelmQuestions | null>(null);

/** A locked question's answers the person can only send (`HelmQuestions.recorded`). */
export interface HelmRecordedAnswer {
  readonly answers: readonly {
    readonly question: string;
    readonly selected: readonly string[];
    readonly custom: string;
  }[];
  /** Sends them: resolves null once sent, else why they stay unsent (the form shows it). */
  readonly submit: () => Promise<string | null>;
}

/** A question's form shows inert: another actor answers it and the person cannot send it now. */
export function inertFor(context: HelmQuestions, question: HelmQuestion): boolean {
  return context.locked?.(question) === true && (context.recorded?.(question) ?? null) === null;
}

// ---------------------------------------------------------------------------------------------
// One form per question per page
// ---------------------------------------------------------------------------------------------
//
// An application chat can be followed by the development panel, by one or more application
// transcripts and by open `Conversation` objects on the same page. Each could mount its own copy of
// a `chat` form and open its own `dialog` modal. Claims decide the one view that shows each
// question, in this order: `application` claims (a `generate` run's `onAsk`, scoped to the
// questions it delivered), then application transcripts (first mounted first), then the
// conversations implementation's page host (one claim per followed conversation, first first),
// then the panel, which shows a status line while any claim is held. The application user is the
// person the app chat asks, so the application's views win over the panel. A classifier question takes
// part under its record's `turnId` (always `chat` placement).

/**
 * `application` places only the questions it covers (an `onAsk` delivery) and renders nothing
 * itself; a transcript renders the forms in place; the page host shows them as modals in the page.
 */
export type QuestionClaimKind = "application" | "transcript" | "host";

interface HeldClaim {
  readonly token: symbol;
  readonly kind: QuestionClaimKind;
  /** The question ids an `application` claim covers; null: every question of the conversation. */
  readonly covered: Set<string> | null;
}

const RANK: Readonly<Record<QuestionClaimKind, number>> = {
  application: 0,
  transcript: 1,
  host: 2,
};
const claims = new Map<string, readonly HeldClaim[]>();
// Claims change while transcripts render and conversations open; the readers follow.
const [claimsVersion, setClaimsVersion] = createSignal(0, { ownedWrite: true });

export interface QuestionClaim {
  /** Whether this claim shows `questionId`'s form (a `chat` or `dialog` question). */
  readonly first: (questionId: string) => boolean;
  /** Idempotent. */
  readonly release: () => void;
}

/** An `application` claim: it covers only the questions passed to `cover`. */
export interface ApplicationQuestionClaim extends QuestionClaim {
  readonly cover: (questionId: string) => void;
}

function holder(conversationId: string, questionId: string): HeldClaim | undefined {
  claimsVersion();
  return claims
    .get(conversationId)
    ?.find((claim) => claim.covered === null || claim.covered.has(questionId));
}

function hold(
  conversationId: string,
  kind: QuestionClaimKind,
  covered: Set<string> | null,
): ApplicationQuestionClaim {
  const token = Symbol(conversationId);
  const held = claims.get(conversationId) ?? [];
  const entry: HeldClaim = { token, kind, covered };
  // Behind the claims of its own rank and every higher one, before every lower one.
  const at = held.findIndex((claim) => RANK[claim.kind] > RANK[kind]);
  claims.set(
    conversationId,
    at < 0 ? [...held, entry] : [...held.slice(0, at), entry, ...held.slice(at)],
  );
  setClaimsVersion((value) => value + 1);
  let released = false;
  return {
    first: (questionId) => holder(conversationId, questionId)?.token === token,
    cover: (questionId) => {
      if (released || covered === null || covered.has(questionId)) return;
      covered.add(questionId);
      setClaimsVersion((value) => value + 1);
    },
    release: () => {
      if (released) return;
      released = true;
      const rest = (claims.get(conversationId) ?? []).filter((claim) => claim.token !== token);
      if (rest.length === 0) claims.delete(conversationId);
      else claims.set(conversationId, rest);
      setClaimsVersion((value) => value + 1);
    },
  };
}

/** Claims `conversationId`'s question forms for one transcript or page-host view. */
export function claimQuestionForms(
  conversationId: string,
  kind: "transcript" | "host",
): QuestionClaim {
  const { first, release } = hold(conversationId, kind, null);
  return { first, release };
}

/** Claims the questions of `conversationId` that `cover` names for the application (`onAsk`). */
export function claimApplicationQuestions(conversationId: string): ApplicationQuestionClaim {
  return hold(conversationId, "application", new Set());
}

/** Whether an application placement (`onAsk`) holds `questionId`'s form. */
export function applicationPlacesQuestion(conversationId: string, questionId: string): boolean {
  return holder(conversationId, questionId)?.kind === "application";
}

/** Reactive: the first conversation an application transcript on this page shows; null when none does. */
export function pageTranscriptConversation(): string | null {
  claimsVersion();
  for (const [conversationId, held] of claims)
    if (held.some((claim) => claim.kind === "transcript")) return conversationId;
  return null;
}

/** Whether an application view on this page shows `conversationId`'s question forms. */
export function applicationShowsQuestions(conversationId: string | null): boolean {
  claimsVersion();
  return conversationId !== null && claims.has(conversationId);
}

// ---------------------------------------------------------------------------------------------
// One form across the places of one view
// ---------------------------------------------------------------------------------------------
//
// Helm's panel log and its dock card are two transcripts of one conversation under one question
// context, and Helm's question dialog is a third place for a chat form. Each would mount its own
// copy of a chat form (a choices, program, preview or row-hold form, or a classifier question's),
// and typed input would live in one copy only. A relay keeps one: the owner transcript (the panel's
// log, always mounted) renders each form once, and while a guest (the dock card, the dialog) shows
// forms, the form's element moves into that guest's place for it, keeping its component state; it
// moves back when no guest shows it.

/** A view's part in a relay: the owner renders the forms, a guest offers places for them. */
export interface QuestionRelay {
  readonly role: "owner" | "guest";
  /** For the owner, reactive: the first showing guest's place for `key`, else null. */
  readonly place: (key: string) => HTMLElement | null;
  /** For a guest: offers `element` as the place for `key`'s form until the returned release. */
  readonly offer: (key: string, element: HTMLElement) => () => void;
}
export const QuestionRelayContext = createContext<QuestionRelay | null>(null);

/**
 * The owner's part and one guest part per `shows`, in order: a form moves to the first guest that
 * shows forms and offers a place for it.
 */
export function createQuestionRelay(shows: readonly Accessor<boolean>[]): {
  readonly owner: QuestionRelay;
  readonly guests: readonly QuestionRelay[];
} {
  const [version, setVersion] = createSignal(0, { ownedWrite: true });
  const placesOf = shows.map(() => new Map<string, HTMLElement>());
  const place = (key: string): HTMLElement | null => {
    version();
    for (const [index, guestShows] of shows.entries()) {
      const element = guestShows() ? placesOf[index]!.get(key) : undefined;
      if (element !== undefined) return element;
    }
    return null;
  };
  const guests = placesOf.map((places): QuestionRelay => ({
    role: "guest",
    place,
    offer: (key, element) => {
      places.set(key, element);
      setVersion((value) => value + 1);
      return () => {
        if (places.get(key) !== element) return;
        places.delete(key);
        setVersion((value) => value + 1);
      };
    },
  }));
  return { owner: { role: "owner", place, offer: () => () => {} }, guests };
}

/**
 * `children`, a chat form keyed `key`, under the view's relay: rendered in place without one; the
 * guest renders only an empty place; the owner renders it once and moves it where `place` says.
 */
export function RelayedForm(props: {
  readonly formKey: string;
  readonly children: JSX.Element;
}): JSX.Element {
  const relay = useContext(QuestionRelayContext);
  if (relay === null) return <>{props.children}</>;
  const key = untrack(() => props.formKey);
  if (relay.role === "guest") {
    let release = (): void => {};
    onCleanup(() => release());
    return (
      <div
        ref={(element: HTMLDivElement) => {
          release();
          release = relay.offer(key, element);
        }}
        data-question-relay={key}
        class="contents"
      />
    );
  }
  const form = (
    <div data-question-relayed={key} class="contents">
      {props.children}
    </div>
  ) as HTMLElement;
  const [home, setHome] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true });
  createEffect(
    () => relay.place(key) ?? home(),
    (target) => {
      if (target !== undefined && form.parentNode !== target) target.append(form);
    },
  );
  onCleanup(() => form.remove());
  return <div ref={(element: HTMLDivElement) => setHome(element)} class="contents" />;
}

/**
 * One question's form (its program mount), or why it waits. A view places it: inline in a
 * tool card (`chat`), in a modal (`dialog`), or in the Helm panel's workspace section (`workspace`).
 * A `choices` question needs no program, so the application-access gate does not apply to it.
 */
export function QuestionForm(props: {
  readonly question: HelmQuestion;
  readonly context: HelmQuestions;
  /** In the chat: a `choices` form sits in a question bubble (`QuestionBubble`). */
  readonly bubble?: boolean;
  /** The bubble draws no card of its own: its host boxes it (`QuestionCard` `bare`). */
  readonly bare?: boolean;
}): JSX.Element {
  const question = untrack(() => props.question);
  if (question.kind === "choices")
    return (
      <ChoicesQuestionForm
        question={question}
        context={props.context}
        bubble={props.bubble}
        bare={props.bare}
      />
    );
  // A preview question or a row hold is answered only on its tool row (`QuestionCard`), never in a
  // modal.
  if (question.kind === "preview" || question.kind === "row-hold") return null;
  return <ProgramQuestionForm question={question} context={props.context} />;
}

/**
 * The question bubble: a card with a 20 px radius, at most 540 px wide, padded 16 px on top and
 * 8 px elsewhere, that rises 8 px and fades in over 250 ms. A `bare` bubble sits in a box that is
 * already there (an expanded activity row) and draws no card.
 */
function QuestionBubble(props: { readonly children: JSX.Element; readonly bare?: boolean }) {
  return (
    <div
      data-question-bubble=""
      class={
        props.bare === true
          ? "text-foreground animate-in fade-in-0 slide-in-from-bottom-[8px] duration-250 ease-[cubic-bezier(0.2,1,0.34,1)]"
          : "w-[min(540px,100%)] max-w-full rounded-[20px] bg-card px-2 pt-4 pb-2 text-foreground animate-in fade-in-0 slide-in-from-bottom-[8px] duration-250 ease-[cubic-bezier(0.2,1,0.34,1)]"
      }
    >
      {props.children}
    </div>
  );
}

/** An `ask_questions` form: its answers and "Use your defaults" go through the question channel. */
function ChoicesQuestionForm(props: {
  readonly question: HelmChoicesQuestion;
  readonly context: HelmQuestions;
  readonly bubble?: boolean;
  readonly bare?: boolean;
}): JSX.Element {
  const [closed, setClosed] = createSignal(false);
  // Sent from this form: in the chat bubble it shows its summary until the question leaves the
  // view (the answered tool row then keeps it); a modal closes with the answer, as before.
  const [ended, setEnded] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const { questionId, questions } = untrack(() => props.question);
  const channel = untrack(() => props.context.channel);
  const mountId = crypto.randomUUID();
  const failure = (cause: unknown): void => {
    if (cause instanceof QuestionClosedError) setClosed(true);
    else setError(cause instanceof Error ? cause.message : String(cause));
  };
  async function submit(answers: unknown): Promise<QuestionSubmitResult> {
    setError(null);
    try {
      const answer = await channel.submit(questionId, mountId, answers);
      if (answer.ok) {
        setEnded(true);
        setClosed(true);
      }
      return answer;
    } catch (cause) {
      // The failure shows below the form, which stays open.
      failure(cause);
      return { ok: false, issues: [] };
    }
  }
  async function skip(): Promise<void> {
    setError(null);
    try {
      await channel.skip(questionId, mountId);
    } catch (cause) {
      // Not left to the defaults: the form says why and stays usable. A question already resolved
      // elsewhere closes here.
      if (cause instanceof QuestionClosedError) setClosed(true);
      throw cause;
    }
    setEnded(true);
    setClosed(true);
  }
  let holder: HTMLDivElement | undefined;
  // The bubble leaves with focus in it once the question closes: the call's summary takes focus,
  // or else the composer (`QuestionResolution`, `handFocus`).
  onCleanup(() => {
    if (props.bubble === true && ended() && holder?.contains(holder.ownerDocument.activeElement))
      handFocus(
        untrack(() => props.question.toolCallId),
        holder,
      );
  });
  // Held for the person (`recorded`), the form shows the recorded answers fixed; its Done sends
  // them through the replay, as Play does.
  const recorded = (): HelmRecordedAnswer | null =>
    props.context.recorded?.(props.question) ?? null;
  const form = (): JSX.Element => (
    <>
      <Show when={!closed() || (ended() && props.bubble === true)}>
        <Show
          when={recorded()}
          keyed
          fallback={<ChoicesForm questions={questions} submit={submit} skip={skip} />}
        >
          {(held) => (
            <ChoicesForm
              questions={questions}
              fixed={held.answers}
              submit={async () => {
                const unsent = await held.submit();
                // The form shows a thrown reason and keeps asking.
                if (unsent !== null) throw new Error(unsent);
                return { ok: true };
              }}
              skip={skip}
            />
          )}
        </Show>
      </Show>
      <Show when={error()}>
        {(message) => (
          <p role="alert" class="px-2 pt-1 text-xs text-destructive">
            {message()}
          </p>
        )}
      </Show>
    </>
  );
  return (
    <div ref={holder} data-question={questionId}>
      {props.bubble === true ? <QuestionBubble bare={props.bare}>{form()}</QuestionBubble> : form()}
    </div>
  );
}

/** Answered bubbles that left with focus in them, by tool call: the composer to fall back on. */
const focusHandOffs = new Map<string, HTMLElement | null>();

/** The chat's composer nearest `element`, if it takes input. */
export function composerNear(element: Element): HTMLElement | null {
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    const input = at.querySelector<HTMLElement>(
      '[data-conversation-input][contenteditable="true"]',
    );
    if (input !== null) return input;
  }
  return null;
}

/**
 * Focus was in an answered bubble that is leaving: the call's summary takes it when it shows in the
 * same update (`QuestionResolution`); otherwise the composer does, so focus never drops to the page.
 */
function handFocus(toolCallId: string, bubble: HTMLElement): void {
  focusHandOffs.set(toolCallId, composerNear(bubble));
  queueMicrotask(() => {
    if (!focusHandOffs.has(toolCallId)) return;
    const composer = focusHandOffs.get(toolCallId) ?? null;
    focusHandOffs.delete(toolCallId);
    const active = bubble.ownerDocument.activeElement;
    if (composer?.isConnected === true && (active === null || active === bubble.ownerDocument.body))
      composer.focus({ preventScroll: true });
  });
}

// The catalog exports components, not their prop types.
type ChoicesFormProps = Parameters<typeof ChoicesForm>[0];
type ChoicesFormQuestion = ChoicesFormProps["questions"][number];
type ChoicesFormResolution = NonNullable<ChoicesFormProps["resolution"]>;
type ChoicesFormAnswer = Extract<ChoicesFormResolution, { status: "answered" }>["answers"][number];

const isText = (value: unknown): value is string => typeof value === "string";

/** An `ask_questions` call's questions, or null when its arguments hold no question list. */
function askedQuestions(args: unknown): readonly ChoicesFormQuestion[] | null {
  const list = (args as { questions?: unknown } | null | undefined)?.questions;
  if (!Array.isArray(list) || list.length === 0) return null;
  const rows: ChoicesFormQuestion[] = [];
  for (const row of list as unknown[]) {
    const asked = row as Partial<Record<keyof ChoicesFormQuestion, unknown>> | null;
    if (asked === null || typeof asked !== "object" || !isText(asked.question)) return null;
    const options = Array.isArray(asked.options)
      ? (asked.options as unknown[]).flatMap((option) => {
          const value = option as {
            label?: unknown;
            description?: unknown;
            recommended?: unknown;
          } | null;
          if (value === null || typeof value !== "object" || !isText(value.label)) return [];
          return [
            {
              label: value.label,
              ...(isText(value.description) ? { description: value.description } : {}),
              ...(value.recommended === true ? { recommended: true } : {}),
            },
          ];
        })
      : undefined;
    rows.push({
      question: asked.question,
      ...(isText(asked.why) ? { why: asked.why } : {}),
      ...(options === undefined ? {} : { options }),
      ...(asked.allow_multiple === true ? { allow_multiple: true } : {}),
      ...(asked.allow_custom === false ? { allow_custom: false } : {}),
    });
  }
  return rows;
}

/**
 * A completed `ask_questions` call answered in a form or left to the defaults: its questions and
 * how they ended. Null for any other call, a typed reply (its row says "You replied") and a
 * result that does not decode.
 */
export function choicesResolutionOf(
  part: Pick<HelmToolCall, "toolName" | "status" | "args" | "result" | "partialResult">,
): {
  readonly questions: readonly ChoicesFormQuestion[];
  readonly resolution: ChoicesFormResolution;
} | null {
  if (part.toolName !== "ask_questions" || part.status !== "completed") return null;
  const questions = askedQuestions(part.args);
  const row = mcpResultOf(part);
  if (questions === null || row === null) return null;
  if (row.status === "skipped") return { questions, resolution: { status: "skipped" } };
  if (row.status !== "answered" || !Array.isArray(row.answers)) return null;
  const answers: ChoicesFormAnswer[] = [];
  for (const answer of row.answers as unknown[]) {
    const value = answer as Partial<Record<keyof ChoicesFormAnswer, unknown>> | null;
    if (
      value === null ||
      typeof value !== "object" ||
      !isText(value.question) ||
      !isText(value.custom) ||
      !Array.isArray(value.selected) ||
      !(value.selected as unknown[]).every(isText)
    )
      return null;
    answers.push({
      question: value.question,
      selected: value.selected as string[],
      custom: value.custom,
    });
  }
  return answers.length === questions.length
    ? { questions, resolution: { status: "answered", answers } }
    : null;
}

/**
 * A completed `ask_questions` call's summary under its tool row's line: the answers sent, or the
 * defaults (`ResolutionSummary`).
 */
export function QuestionResolution(props: { readonly part: HelmToolCall }): JSX.Element {
  const context = useContext(QuestionsContext);
  // While the call's question is still open its own bubble shows the summary: one at a time.
  const open = (): boolean =>
    context?.open().some((question) => question.toolCallId === props.part.toolCallId) ?? false;
  return (
    <Show when={open() ? null : choicesResolutionOf(props.part)}>
      {(view) => (
        <ResolutionSummary
          toolCallId={props.part.toolCallId}
          questions={view().questions}
          resolution={view().resolution}
        />
      )}
    </Show>
  );
}

/** Per question its answers as sent: the typed text, else the chosen labels; none when skipped. */
function sentAnswers(answer: ChoicesFormAnswer | undefined): readonly string[] {
  if (answer === undefined) return [];
  return answer.custom === "" ? answer.selected : [answer.custom];
}

/**
 * The summary as a plain list in the step's 13 px text: each question muted, its answers under it
 * behind a check, or "Skipped"; "Left to the defaults" for the whole form. The form's option
 * letters mattered only while answering, so it shows none.
 */
function ResolutionSummary(props: {
  readonly toolCallId: string;
  readonly questions: readonly ChoicesFormQuestion[];
  readonly resolution: ChoicesFormResolution;
}): JSX.Element {
  let holder: HTMLElement | undefined;
  onSettled(() => {
    const toolCallId = untrack(() => props.toolCallId);
    if (!focusHandOffs.has(toolCallId)) return;
    focusHandOffs.delete(toolCallId);
    holder?.focus({ preventScroll: true });
  });
  const resolution = untrack(() => props.resolution);
  return (
    <section
      ref={holder}
      tabindex="-1"
      aria-label="Answer summary"
      data-question-resolution={props.toolCallId}
      class="mt-1 grid min-w-0 gap-2 text-[13px] leading-5 outline-none"
    >
      {resolution.status === "skipped" ? (
        <p class="m-0 text-muted-foreground">Left to the defaults</p>
      ) : (
        props.questions.map((asked, at) => {
          const answers = sentAnswers(resolution.answers[at]);
          return (
            <div role="group" aria-label={asked.question} class="grid min-w-0 gap-0.5">
              <p class="m-0 text-muted-foreground [overflow-wrap:anywhere]">{asked.question}</p>
              {answers.length === 0 ? (
                <p class="m-0 flex items-center gap-1.5 text-muted-foreground">
                  <Minus aria-hidden="true" class="size-3.5 shrink-0" />
                  Skipped
                </p>
              ) : (
                <ul class="m-0 grid list-none gap-0.5 p-0">
                  {answers.map((text) => (
                    <li class="flex min-w-0 items-start gap-1.5 text-foreground">
                      <Check
                        aria-hidden="true"
                        class="mt-[3px] size-3.5 shrink-0 text-success-foreground"
                      />
                      <span class="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {text}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })
      )}
    </section>
  );
}

function ProgramQuestionForm(props: {
  readonly question: HelmProgramQuestion;
  readonly context: HelmQuestions;
}): JSX.Element {
  const [closed, setClosed] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const mount = untrack(() =>
    createQuestionMount(props.question, props.context.channel, {
      closed: () => setClosed(true),
      failed: setError,
    }),
  );
  return (
    <div data-question={props.question.questionId}>
      <Show when={!closed()}>
        <Show
          when={props.context.applicationAccess}
          fallback={<p role="status">Waiting for the application to run this form.</p>}
        >
          <Program
            id={props.question.programId}
            props={mount.props}
            onStatus={mount.status}
            repair={false}
            fallback={<p role="status">Loading form…</p>}
          />
        </Show>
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

function waitingText(question: HelmQuestion): string {
  return typeof question.placement === "object"
    ? `Waiting in application mount “${question.placement.name}”. Open that mount to answer.`
    : question.placement === "dialog"
      ? "Waiting in the form dialog."
      : "Waiting in the workspace form.";
}

const previewOf = (question: HelmQuestion): HelmPreviewQuestion | null =>
  question.kind === "preview" ? question : null;

const rowHoldOfQuestion = (question: HelmQuestion): RowHoldView | null =>
  question.kind === "row-hold" ? rowHoldView(question.hold) : null;

/** Tool cards stay keyed by tool-call ID even while their message receives new parts. */
export function QuestionCard(props: {
  readonly toolCallId: string;
  /** A row hold's card says its title: the host's row does not (a compact transcript's line). */
  readonly title?: boolean;
  /** Its host is a box already (an expanded activity row): the bubble draws no card. */
  readonly bare?: boolean;
}): JSX.Element {
  const context = useContext(QuestionsContext);
  const follower = useContext(TranscriptScrollContext);
  if (context === null) return null;
  const deferred = (question: HelmQuestion): string | null =>
    question.placement === "chat" || question.placement === "dialog"
      ? (context.deferred?.(question.questionId) ?? null)
      : null;
  // A newer preview question of this call replaces the open one: its forms start from what the
  // person picked on the one it replaced, for the ids it still lists.
  let carried: PreviewSelections | undefined;
  return (
    <For
      each={context.open().filter((question) => question.toolCallId === props.toolCallId)}
      keyed={(question: HelmQuestion) => question.questionId}
    >
      {(question) => {
        let card: HTMLDivElement | undefined;
        // A card the replay answers from its recording scrolls into view as it opens and holds
        // the log there (`hold`: its own scroll up passes near the bottom, and the turn's work
        // goes on); the log follows its end again once the card closes.
        // A card that stops being answered (the replay stopped: the person answers it) releases
        // the hold and stays where it is.
        if (follower !== null) {
          let held = false;
          createEffect(
            () => context.locked?.(question()) === true,
            (locked) => {
              if (!locked) return;
              held = true;
              const unhold = follower.hold();
              const frame = requestAnimationFrame(() => {
                if (card !== undefined) revealAnswered(card, follower);
              });
              return () => {
                cancelAnimationFrame(frame);
                unhold();
              };
            },
          );
          onCleanup(() => {
            if (held) follower.pin();
          });
        }
        return (
          <div
            ref={card}
            class="mt-2"
            data-question-card={question().questionId}
            inert={inertFor(context, question())}
          >
            <RelayedForm formKey={question().questionId}>
              <Show
                when={
                  (question().placement === "chat" ||
                    (question().placement === "dialog" && context.cardsHoldDialogs === true)) &&
                  deferred(question()) === null
                }
                fallback={
                  <p role="status" class="text-xs text-muted-foreground">
                    {deferred(question()) ?? waitingText(question())}
                  </p>
                }
              >
                <Show
                  when={previewOf(question())}
                  fallback={
                    <Show
                      when={rowHoldOfQuestion(question())}
                      fallback={
                        <QuestionForm
                          question={question()}
                          context={context}
                          bubble
                          bare={props.bare}
                        />
                      }
                    >
                      {(view) => (
                        <QuestionBubble bare={props.bare}>
                          <div class="px-2">
                            <RowDeleteConfirm
                              view={view()}
                              title={props.title}
                              decline={() =>
                                context.channel
                                  .cancel(question().questionId, crypto.randomUUID())
                                  .catch((error: unknown) => {
                                    // A hold that closed meanwhile is answered already.
                                    if (!(error instanceof QuestionClosedError)) throw error;
                                  })
                              }
                            />
                          </div>
                        </QuestionBubble>
                      )}
                    </Show>
                  }
                >
                  {(preview) => (
                    <PreviewAnswerForm
                      question={preview()}
                      carried={carried}
                      onSelections={(selections) => {
                        carried = selections;
                      }}
                    />
                  )}
                </Show>
              </Show>
            </RelayedForm>
          </div>
        );
      }}
    </For>
  );
}

/** The log's top fade a revealed card clears (the dock's 48 px), plus a margin. */
export const REVEAL_TOP_PX = 56;

/**
 * The scroll position that puts a card's top `REVEAL_TOP_PX` below the scroller's top: `cardTop`
 * and `scrollerTop` are viewport offsets, `scrollTop` the scroller's.
 */
export function revealScrollTop(cardTop: number, scrollerTop: number, scrollTop: number): number {
  return Math.max(cardTop - scrollerTop + scrollTop - REVEAL_TOP_PX, 0);
}

/**
 * A card the replay answers from its recording (`locked`): the log stops following its end and
 * scrolls the card's top into view, so the question and its options show before the answer
 * instead of under the top fade.
 */
function revealAnswered(card: HTMLElement, follower: BottomFollower): void {
  const scroller = follower.element();
  if (scroller === undefined || !scroller.contains(card)) return;
  follower.release();
  scroller.scrollTo({
    top: revealScrollTop(
      card.getBoundingClientRect().top,
      scroller.getBoundingClientRect().top,
      scroller.scrollTop,
    ),
    behavior: "smooth",
  });
}

/**
 * `dialog` questions as modals in the page; with `chat`, `chat` questions too (the page host, which
 * has no transcript to place them in). A view opens no modal for a question it defers. A modal
 * closes only with its question: it has no close control and ignores Escape and outside clicks,
 * since the form offers Cancel, or "Use your defaults" for a `choices` question.
 */
export function QuestionDialogs(props: {
  readonly context: HelmQuestions;
  readonly chat?: boolean;
}): JSX.Element {
  // A preview question or a row hold belongs to its tool row; it never opens a modal.
  const modal = (question: HelmQuestion): boolean =>
    question.placement === "dialog" ||
    (props.chat === true &&
      question.placement === "chat" &&
      question.kind !== "preview" &&
      question.kind !== "row-hold");
  return (
    <For
      each={props.context
        .open()
        .filter(
          (question) => modal(question) && props.context.deferred?.(question.questionId) == null,
        )}
      keyed={(question: HelmQuestion) => question.questionId}
    >
      {(question) => (
        <Dialog open>
          <DialogContent
            {...props.context.overlayMarks}
            data-question-dialog={question().questionId}
            showCloseButton={false}
            onEscapeKeyDown={keepOpen}
            onInteractOutside={keepOpen}
          >
            <DialogTitle>Agent question</DialogTitle>
            <div inert={inertFor(props.context, question())}>
              <QuestionForm question={question()} context={props.context} />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </For>
  );
}

/** Keeps a question modal open on Escape and outside clicks. */
export function keepOpen(event: Event): void {
  event.preventDefault();
}

export { questionPageChannel };
