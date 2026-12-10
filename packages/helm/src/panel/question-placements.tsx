// The panel's question placements: the `workspace` section above the transcript, the page's
// `dialog` modals, and the dialog a `chat` question opens while no chat view shows it. Only the Helm
// panel has a workspace section; chat views place `chat` and `dialog` questions themselves
// (`@karst/chat/questions`).
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { createSignal, For, type Accessor } from "solid-js";

import { Button, Dialog, DialogContent, DialogTitle } from "@karst/catalog";
import type { HelmQuestion } from "@karst/chat/protocol";
import {
  inertFor,
  QuestionDialogs,
  QuestionForm,
  QuestionRelayContext,
  RelayedForm,
  type HelmQuestions,
  type QuestionRelay,
} from "@karst/chat/questions";

/**
 * Open-question snapshots own these mounts; transcript changes never recreate them. With `relay`
 * (the panel log's, under Studio's shell) a workspace form moves into the ask dialog while
 * Studio's Chat tab hides, and `QuestionAskDialogs` shows `dialog` questions in place of the
 * undismissable modals.
 */
export function QuestionPlacements(props: {
  readonly context: HelmQuestions;
  readonly hidden: boolean;
  readonly relay: QuestionRelay | null;
}): JSX.Element {
  return (
    <>
      <section
        data-question-workspace=""
        class={props.hidden ? "hidden" : "border-b border-sidebar-border px-3 empty:hidden"}
      >
        <For
          each={props.context.open().filter((question) => question.placement === "workspace")}
          keyed={(question: HelmQuestion) => question.questionId}
        >
          {(question) => (
            <div
              class="my-2 rounded-md border border-border bg-background p-3"
              inert={props.context.locked?.(question()) === true}
            >
              <QuestionRelayContext value={props.relay}>
                <RelayedForm formKey={relayKey(question())}>
                  <QuestionForm question={question()} context={props.context} />
                </RelayedForm>
              </QuestionRelayContext>
            </div>
          )}
        </For>
      </section>
      {props.relay === null ? <QuestionDialogs context={props.context} /> : null}
    </>
  );
}

/**
 * The relay key of `question`'s form: a workspace tile's is its own, since the call's card relays
 * its waiting line under the question id, and the dock's card offers a place for that.
 */
function relayKey(question: HelmQuestion): string {
  return question.placement === "workspace"
    ? `workspace:${question.questionId}`
    : question.questionId;
}

/**
 * Whether `question`'s ask dialog shows, by its placement: a `dialog` one always; a `chat` one while
 * no chat view shows it (Studio's Chat tab hidden, the dock not expanded), never a tool row's
 * preview or row hold; a `workspace` one while Studio's Chat tab, which holds its tile, hides.
 */
export function asksInDialog(
  question: HelmQuestion,
  views: { readonly chat: boolean; readonly dock: boolean },
): boolean {
  if (question.placement === "dialog") return true;
  if (question.placement === "workspace") return !views.chat;
  return (
    question.placement === "chat" &&
    question.kind !== "preview" &&
    question.kind !== "row-hold" &&
    !views.chat &&
    !views.dock
  );
}

/**
 * The ask dialog of each question `asksInDialog` places there. The form the panel moves into it
 * (`relay`, the first guest: it offers a place only while it shows) keeps its input: a chat or
 * dialog question's from its call's card in the panel log, a workspace question's from its tile.
 * "Answer later", Escape or an outside click closes that question's dialog for the page's
 * lifetime; the question stays open, its form in the chat (a workspace one on its tile). A chat
 * view opening closes a chat question's dialog and takes the form.
 */
export function QuestionAskDialogs(props: {
  readonly context: HelmQuestions;
  readonly relay: QuestionRelay;
  readonly chatShown: Accessor<boolean>;
  readonly dockShown: Accessor<boolean>;
}): JSX.Element {
  const [dismissed, setDismissed] = createSignal<ReadonlySet<string>>(new Set(), {
    ownedWrite: true,
  });
  const asked = (): readonly HelmQuestion[] => {
    const views = { chat: props.chatShown(), dock: props.dockShown() };
    return props.context.open().filter(
      (question) =>
        asksInDialog(question, views) &&
        // The application's chat on this page shows it (a workspace question is Studio's alone).
        (question.placement === "workspace" ||
          props.context.deferred?.(question.questionId) == null) &&
        // Another actor answers it (a replay): nothing for the person to do.
        !inertFor(props.context, question) &&
        !dismissed().has(question.questionId),
    );
  };
  return (
    <For each={asked()} keyed={(question: HelmQuestion) => question.questionId}>
      {(question) => {
        const dismiss = (): void => {
          setDismissed((ids) => new Set(ids).add(question().questionId));
        };
        return (
          <Dialog
            open
            onOpenChange={(open: boolean) => {
              if (!open) dismiss();
            }}
          >
            <DialogContent
              {...props.context.overlayMarks}
              data-question-ask-dialog={question().questionId}
              showCloseButton={false}
            >
              <div class="flex items-center gap-2">
                <DialogTitle class="min-w-0 flex-1">Agent question</DialogTitle>
                <Button
                  variant="ghost"
                  size="sm"
                  data-question-ask-dialog-later=""
                  onClick={dismiss}
                >
                  Answer later
                </Button>
              </div>
              <QuestionRelayContext value={props.relay}>
                <RelayedForm formKey={relayKey(question())}>{null}</RelayedForm>
              </QuestionRelayContext>
            </DialogContent>
          </Dialog>
        );
      }}
    </For>
  );
}
