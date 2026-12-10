// The one confirmation for a restore, whoever starts it: History's Restore as latest, Restore this
// view and Restore return point, and Undo/Redo when the server asks. The catalog AlertDialog
// carries its layout (tone icon, title, description and body, a ghost Cancel and the confirm action
// on a footer), with `HoldConfirm` for an assessment. Focus goes to the confirm action on open (to
// the first field while an answer is missing) and back to the opener on close (the catalog's focus
// return). The hold's second step says Back, as `@karst/chat/hold-confirm` explains.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogIcon,
  AlertDialogTitle,
  Button,
} from "@karst/catalog";
import type { BrowserRestoreConfirmationV1 } from "@karst/authoring-surface/project-history-browser";
import type {
  HistoryShapeMisfitChoiceV1,
  HistoryShapeRenameAnswerV1,
  RestoreConfirmationAnswerV1,
} from "@karst/authoring-surface/project-history-contract";
import { createSignal, For, Show } from "solid-js";

import { HoldConfirm } from "@karst/chat/hold-confirm";
import { restoreAnswer } from "@karst/chat/misfit-choices";
import { MisfitForm, RenameForm } from "@karst/chat/misfit-form";
import { HelmIcon } from "./helm-icons";

/** The server's assessment of a restore, to answer before it goes on. */
export interface RestoreAssessment {
  readonly confirmation: BrowserRestoreConfirmationV1;
  /** The answer sent last no longer fits: the data changed since the check. */
  readonly rejected: boolean;
}

export interface RestoreConfirmProps {
  readonly open: boolean;
  readonly title: string;
  readonly description?: JSX.Element;
  /** Present once the server asks; until then the dialog reviews the restore before checking it. */
  readonly assessment: RestoreAssessment | null;
  /** The review's confirm label; an assessment's hold says `holdLabel`. */
  readonly confirmLabel: string;
  readonly holdLabel: string;
  /** A request runs: the forms and Cancel wait, and the confirm action that sent it shows `loading`. */
  readonly busy: boolean;
  readonly loading: boolean;
  /** The attribute naming the actions, and the names of confirm and cancel. */
  readonly actionAttribute: "data-history-action" | "data-helm-action";
  readonly confirmAction: string;
  readonly cancelAction: string;
  /** `answer` is null for the review, else the assessment's answer. */
  readonly onConfirm: (answer: RestoreConfirmationAnswerV1 | null) => void;
  readonly onCancel: () => void;
}

/** The reasons and questions of one assessment, and its answer; remounted for each assessment. */
function AssessmentBody(
  props: RestoreConfirmProps & { readonly assessment: RestoreAssessment },
): JSX.Element {
  // Null until every misfit has a valid choice; renames likewise, asked before misfits.
  const [choices, setChoices] = createSignal<Readonly<
    Record<string, HistoryShapeMisfitChoiceV1>
  > | null>(null);
  const [renames, setRenames] = createSignal<Readonly<
    Record<string, HistoryShapeRenameAnswerV1>
  > | null>(null);
  const answer = () => restoreAnswer(props.assessment.confirmation, choices(), renames());
  return (
    <>
      <Show when={props.assessment.rejected}>
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            The data changed since the last check. Review the new options and choose again.
          </AlertDescription>
        </Alert>
      </Show>
      <Show when={props.assessment.confirmation.reasons.length > 0}>
        <ul class="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <For each={props.assessment.confirmation.reasons}>{(reason) => <li>{reason}</li>}</For>
        </ul>
      </Show>
      <Show when={props.assessment.confirmation.renameQuestions}>
        {(questions) => (
          <RenameForm questions={questions()} disabled={props.busy} onRenames={setRenames} />
        )}
      </Show>
      <Show when={props.assessment.confirmation.misfits}>
        {(misfits) => (
          <MisfitForm misfits={misfits()} disabled={props.busy} onChoices={setChoices} />
        )}
      </Show>
      <AlertDialogFooter class="items-start">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          {...{ [props.actionAttribute]: props.cancelAction }}
          disabled={props.busy}
          onClick={() => props.onCancel()}
        >
          Cancel
        </Button>
        <HoldConfirm
          label={props.holdLabel}
          actionAttribute={props.actionAttribute}
          action={props.confirmAction}
          disabled={(props.busy && !props.loading) || answer() === null}
          loading={props.loading}
          onConfirm={() => {
            const value = answer();
            if (value !== null) props.onConfirm(value);
          }}
        />
      </AlertDialogFooter>
    </>
  );
}

export function RestoreConfirmDialog(props: RestoreConfirmProps): JSX.Element {
  const focusFirst = (event: Event): void => {
    const content = event.target as HTMLElement;
    const named = (action: string) => `[${props.actionAttribute}="${action}"]`;
    const target =
      content.querySelector<HTMLElement>(`${named(props.confirmAction)}:not(:disabled)`) ??
      content.querySelector<HTMLElement>(
        "input, textarea, select, [role=combobox], [role=radio]",
      ) ??
      content.querySelector<HTMLElement>(named(props.cancelAction));
    if (target === null) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
  };
  return (
    <AlertDialog
      open={props.open}
      onOpenChange={(open: boolean) => {
        if (!open && !props.busy) props.onCancel();
      }}
    >
      <AlertDialogContent
        showCloseButton={false}
        data-helm-overlay=""
        data-history-restore-dialog={props.assessment === null ? "review" : "confirm"}
        onOpenAutoFocus={focusFirst}
      >
        <AlertDialogIcon>
          {/* The tone icon; a restore goes back in time. */}
          <HelmIcon name="history" class="size-5" />
        </AlertDialogIcon>
        <AlertDialogTitle>{props.title}</AlertDialogTitle>
        <Show when={props.description}>
          <AlertDialogDescription class="text-sm break-words">
            {props.description}
          </AlertDialogDescription>
        </Show>
        <Show
          when={props.assessment}
          keyed
          fallback={
            <AlertDialogFooter>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                {...{ [props.actionAttribute]: props.cancelAction }}
                disabled={props.busy}
                onClick={() => props.onCancel()}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                {...{ [props.actionAttribute]: props.confirmAction }}
                disabled={props.busy && !props.loading}
                loading={props.loading}
                onClick={() => props.onConfirm(null)}
              >
                {props.confirmLabel}
              </Button>
            </AlertDialogFooter>
          }
        >
          {(assessment: RestoreAssessment) => <AssessmentBody {...props} assessment={assessment} />}
        </Show>
      </AlertDialogContent>
    </AlertDialog>
  );
}
