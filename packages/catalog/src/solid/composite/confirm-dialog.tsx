import { Dynamic, type JSX } from "@solidjs/web";
import { Show, createSignal, flush, onCleanup } from "solid-js";
import ShieldCheckIcon from "@lucide/solid/icons/shield-check";
import TrashIcon from "@lucide/solid/icons/trash";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogIcon,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { ActionFailure } from "./action-failure";
import { actionErrorText } from "./failure-text";

/**
 * Internal confirmation step shared by the confirming composites. The parent owns `open`.
 * Confirm calls `run` at most once per open dialog; a close request while the call is pending
 * is ignored, so the outcome is always shown to the person who confirmed it.
 */
type ConfirmDialogProps = {
  readonly open: boolean;
  readonly title: string;
  /** Host-generated text, rendered as a text node. */
  readonly description: string;
  readonly variant: "default" | "destructive";
  readonly run: () => Promise<unknown>;
  readonly onClose: () => void;
  readonly onSucceeded: () => void;
  readonly children?: JSX.Element;
  readonly confirmDisabled?: boolean;
  /** The button focused on open; default `"confirm"`, whatever the variant. */
  readonly initialFocus?: "confirm" | "cancel" | undefined;
  /** The confirm button's text; default "Confirm". */
  readonly confirmLabel?: string;
};

/**
 * Runs an action, one run at a time, with its pending state and the failure text to show beside
 * its trigger. `onDone` follows every run that resolves, even after its owner unmounts; only the
 * owner's own state is left alone then. `running()` answers at once, before the pending signal's
 * write commits on the next flush, so a caller can close a double-submit window with it.
 */
function createActionRun(run: () => Promise<unknown>, onDone?: () => void) {
  const [pending, setPending] = createSignal(false);
  const [failure, setFailure] = createSignal<string | undefined>(undefined);
  let owned = true;
  onCleanup(() => {
    owned = false;
  });
  let running = false;
  const settle = (message: string | undefined): void => {
    running = false;
    if (!owned) return;
    setPending(false);
    if (message !== undefined) setFailure(message);
  };
  const start = async (): Promise<void> => {
    if (running) return;
    running = true;
    setPending(true);
    setFailure(undefined);
    // A core action `run` opens adopts this tick's writes until it settles: show the pending state now.
    flush();
    let outcome: string | undefined;
    try {
      await run();
    } catch (error) {
      outcome = actionErrorText(error);
    }
    settle(outcome);
    if (outcome === undefined) onDone?.();
  };
  return {
    pending,
    failure,
    start,
    running: (): boolean => running,
    clearFailure: () => setFailure(undefined),
  };
}

/** The mark above the title for each tone. */
const TONE_MARKS = { default: ShieldCheckIcon, destructive: TrashIcon } as const;

function ConfirmDialog(props: ConfirmDialogProps): JSX.Element {
  // A confirmed run closes the dialog, then reports success to the parent.
  const action = createActionRun(
    () => props.run(),
    () => {
      props.onClose();
      props.onSucceeded();
    },
  );
  // A close request during a run is dropped, so the outcome reaches the person who confirmed.
  const requestClose = (): void => {
    if (action.running()) return;
    action.clearFailure();
    props.onClose();
  };
  const buttons: { cancel?: HTMLButtonElement; confirm?: HTMLButtonElement } = {};
  const keep =
    (slot: keyof typeof buttons) =>
    (element: HTMLButtonElement): void => {
      buttons[slot] = element;
    };
  // Opening focuses Confirm whatever the tone, or Cancel with `initialFocus="cancel"`; a disabled
  // choice leaves the dialog's own focus in place.
  const focusChosenButton = (event: Event): void => {
    const chosen = buttons[props.initialFocus ?? "confirm"];
    if (chosen === undefined || chosen.disabled) return;
    event.preventDefault();
    chosen.focus({ preventScroll: true });
  };
  return (
    <AlertDialog open={props.open} onOpenChange={(open: boolean) => open || requestClose()}>
      <AlertDialogContent showCloseButton={false} onOpenAutoFocus={focusChosenButton}>
        <AlertDialogIcon variant={props.variant}>
          <Dynamic component={TONE_MARKS[props.variant]} class="size-5" strokeWidth={1.75} />
        </AlertDialogIcon>
        <AlertDialogTitle>{props.title}</AlertDialogTitle>
        <AlertDialogDescription>{props.description}</AlertDialogDescription>
        {props.children}
        <Show when={action.failure()}>{(message) => <ActionFailure message={message()} />}</Show>
        <AlertDialogFooter>
          <Button
            ref={keep("cancel")}
            variant="ghost"
            disabled={action.pending()}
            onClick={requestClose}
          >
            Cancel
          </Button>
          <Button
            ref={keep("confirm")}
            variant={props.variant}
            disabled={props.confirmDisabled}
            loading={action.pending()}
            onClick={() => props.confirmDisabled || void action.start()}
          >
            {props.confirmLabel ?? "Confirm"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export { ConfirmDialog, createActionRun };
