// Undo and Redo in Chat's conversation bar, after the picker: they restore the previous and next
// revision (`history-undo.ts`). They follow history status while the History tab is unmounted. Each step runs the shared restore (`history-restore.ts`) and asks in the dialog
// History's restores use; a refusal, an unknown outcome or a warning shows as a toast.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { IconButton } from "@karst/catalog";
import { showHelmToast } from "./helm-toaster";
import { createEffect, createSignal, onCleanup, onSettled } from "solid-js";

import { HelmIcon } from "./helm-icons";
import { historyStepToast } from "./history-actions";
import { historyPageChannel, type HistoryChannel } from "./history-channel";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { RestoreConfirmDialog } from "./history-restore-confirm";
import {
  createRestoreQuestion,
  restored,
  restoreRequest,
  runRestore,
  type RestoreRequest,
} from "./history-restore";
import {
  REDO_OPERATION_PREFIX,
  UNDO_OPERATION_PREFIX,
} from "@karst/authoring-surface/project-history-browser";
import {
  revisionPages,
  runStep,
  selectorKey,
  undoRedoTargets,
  type HistorySelector,
  type StepRestore,
  type UndoRedoTargets,
} from "./history-undo";

type Direction = "undo" | "redo";

const NONE: UndoRedoTargets = Object.freeze({
  undo: null,
  redo: null,
  position: null,
  latest: null,
});
const LABELS: Record<Direction, string> = { undo: "Undo", redo: "Redo" };

/** `latest`: the newest revision the step was planned against; one saved since refuses it (KST_HISTORY_STATE_CONFLICT). */
function restoreOf(
  direction: Direction,
  selector: HistorySelector,
  latest: HistorySelector,
): RestoreRequest {
  return restoreRequest(
    { kind: "revision", selector },
    latest,
    direction === "undo" ? UNDO_OPERATION_PREFIX : REDO_OPERATION_PREFIX,
  );
}

export function HistorySteps(props: { readonly channel?: HistoryChannel }): JSX.Element {
  const channel = props.channel ?? historyPageChannel();
  if (props.channel === undefined) onCleanup(() => channel.close());
  const [targets, setTargets] = createSignal<UndoRedoTargets>(NONE);
  // Restores apply to latest only: while a historical view is selected, neither step is offered.
  const [latest, setLatest] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  // What started the running restore: that button shows `loading`, the others wait disabled.
  const [sentBy, setSentBy] = createSignal<Direction | "confirm-step" | null>(null);
  const sending = (by: Direction | "confirm-step"): boolean => busy() && sentBy() === by;
  const waits = (by: Direction | "confirm-step"): boolean => busy() && sentBy() !== by;
  // A settled restore names no sender, so a later run that no button started shows no button loading.
  createEffect(busy, (running) => {
    if (!running) setSentBy(null);
  });
  // The open confirmation and the step that asks it; it stays open while its answer runs.
  const question = createRestoreQuestion();
  const [direction, setDirection] = createSignal<Direction>("undo");
  let generation = 0;
  // `position|state` pairs whose restore was `unchanged`; Undo skips those states.
  const unchanged = new Set<string>();
  const pair = (position: HistorySelector, state: HistorySelector): string =>
    `${selectorKey(position)}|${selectorKey(state)}`;
  const same = (position: HistorySelector, state: HistorySelector): boolean =>
    unchanged.has(pair(position, state));

  const page = revisionPages(channel.send);
  const reload = async (following: boolean): Promise<void> => {
    const current = ++generation;
    setLatest(following);
    const next = following ? await undoRedoTargets(page, same) : NONE;
    if (current === generation) setTargets(next);
  };
  // After mount: the page channel replays a cached status at subscribe, and `reload` writes.
  onSettled(() =>
    channel.subscribe((status) => {
      void reload(status.selection.mode === "latest");
    }),
  );

  /** Runs one restore of a step; a settled refusal or warning toasts. */
  const restore = async (by: Direction, request: RestoreRequest): Promise<StepRestore> => {
    let asked = false;
    const outcome = await runRestore(request, {
      send: async (next) => {
        setBusy(true);
        const result = await channel.send(next);
        setBusy(false);
        return result;
      },
      ask: (next) => {
        asked = true;
        return question.ask(next);
      },
    });
    question.close();
    if (outcome !== null && restored(outcome) === "unchanged") return { unchanged: true, asked };
    // A refusal, an unknown outcome, or a warning such as a rename not carried back (KST_RENAME_ANSWERS_INVALID).
    const toast = outcome === null ? null : historyStepToast(LABELS[by], outcome);
    if (toast !== null) showHelmToast(toast);
    return { unchanged: false, asked };
  };
  const start = (by: Direction): void => {
    const { [by]: target, latest: planned, position } = targets();
    if (target === null || planned === null || busy()) return;
    setSentBy(by);
    setDirection(by);
    void runStep(by, target.selector, position, {
      restore: (state) => restore(by, restoreOf(by, state, planned)),
      skip: (at, state) => unchanged.add(pair(at, state)),
      next: async () => (await undoRedoTargets(page, same)).undo?.selector ?? null,
    }).then(() => reload(latest()));
  };
  void channel.send({ kind: "read_history", query: { kind: "status" } }).then((outcome) => {
    if (generation === 0 && outcome.kind === "served" && outcome.value.kind === "status") {
      void reload(outcome.value.status.selection.mode === "latest");
    }
  });
  const control = (by: Direction): JSX.Element => (
    <IconButton
      variant="ghost"
      label={LABELS[by]}
      tooltipPlacement="bottom"
      tooltipMarks={HELM_OVERLAY_MARKS}
      data-helm-action={by}
      disabled={waits(by) || targets()[by] === null}
      loading={sending(by)}
      onClick={() => start(by)}
    >
      <HelmIcon name={by} />
    </IconButton>
  );

  return (
    <>
      <div class="flex shrink-0 items-center" role="group" aria-label="History steps">
        {control("undo")}
        {control("redo")}
      </div>
      <RestoreConfirmDialog
        open={question.question() !== null}
        title={`${LABELS[direction()]} needs confirmation`}
        description="Answer what the restore asks before it goes on."
        assessment={question.assessment()}
        confirmLabel="Continue"
        holdLabel="Continue"
        busy={busy()}
        loading={sending("confirm-step")}
        actionAttribute="data-helm-action"
        confirmAction="confirm-step"
        cancelAction="cancel-step"
        onConfirm={(answer) => {
          if (answer === null) return;
          setSentBy("confirm-step");
          question.answer(answer);
        }}
        onCancel={() => question.answer(null)}
      />
    </>
  );
}
