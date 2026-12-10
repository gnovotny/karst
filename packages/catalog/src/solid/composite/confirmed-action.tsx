import type { JSX } from "@solidjs/web";
import { Show, action, createSignal, createUniqueId } from "solid-js";
import TrashIcon from "@lucide/solid/icons/trash";

import { Button } from "../ui/button";
import { HoldButton } from "../ui/hold-button";
import { ActionFailure } from "./action-failure";
import { useActionMenuEntry } from "./action-menu";
import { ConfirmDialog, createActionRun } from "./confirm-dialog";

type ConfirmedActionProps = {
  /** Button text; also the dialog title and its confirm button's text. */
  readonly label: string;
  /** Host-generated confirmation, rendered verbatim as text. */
  readonly confirmation: string;
  /** Calls the admitted server entry. Called once per confirmation, never on cancel. */
  readonly run: () => Promise<unknown>;
  /** Called after `run` resolves, for example to refresh rows. */
  readonly onDone?: () => void;
  readonly variant?: "default" | "destructive";
  /** The dialog button focused on open; default `"confirm"`, for either variant. */
  readonly initialFocus?: "confirm" | "cancel";
  /**
   * Hold to confirm: holding the button runs the action, and the confirmation shows under it. A
   * press that is not a full hold opens the dialog as without `hold`.
   */
  readonly hold?: boolean;
  /**
   * False runs the action at once on a press or a menu item's select, with no dialog: the button
   * shows `loading`, and a failure shows under it, or beside the menu's trigger. Default true.
   * Read once, when the action mounts.
   */
  readonly confirm?: boolean;
};

/**
 * Button that runs an action only after the person confirms the host-generated text, or at once
 * with `confirm: false`. Inside an ActionMenu it is one of the menu's items instead, a destructive
 * one last in danger text; `hold` does not apply there.
 */
const ConfirmedAction = (props: ConfirmedActionProps): JSX.Element => {
  const [open, setOpen] = createSignal(false);
  // The write runs inside a core action, so an exported app's Router refreshes from its answer.
  const write = action(function* () {
    yield props.run();
  });
  // A held or unconfirmed run has no dialog: its pending state and failure show at the button.
  const held = createActionRun(
    () => write(),
    () => props.onDone?.(),
  );
  const inMenu = useActionMenuEntry({
    // A destructive item leads with a trash icon.
    content: () =>
      props.variant === "destructive" ? (
        <>
          <TrashIcon aria-hidden="true" />
          {props.label}
        </>
      ) : (
        props.label
      ),
    destructive: props.variant === "destructive",
    disabled: () => held.pending(),
    onSelect: () => (props.confirm === false ? void held.start() : setOpen(true)),
  });
  const hintId = createUniqueId();
  // `confirm` is read once: a template fills it with a literal.
  if (props.confirm === false) {
    const failure = (
      <Show when={held.failure()}>{(message) => <ActionFailure message={message()} />}</Show>
    );
    if (inMenu) return failure;
    return (
      <span class="inline-grid max-w-full justify-items-start gap-1.5">
        <Button
          variant={props.variant ?? "default"}
          loading={held.pending()}
          onClick={() => void held.start()}
        >
          {props.label}
        </Button>
        {failure}
      </span>
    );
  }
  return (
    <>
      <Show
        when={!inMenu && props.hold === true}
        fallback={
          <Show when={!inMenu}>
            <Button variant={props.variant ?? "default"} onClick={() => setOpen(true)}>
              {props.label}
            </Button>
          </Show>
        }
      >
        <span class="inline-grid max-w-full justify-items-start gap-1.5">
          <HoldButton
            variant={props.variant ?? "default"}
            loading={held.pending()}
            aria-describedby={hintId}
            onHold={() => void held.start()}
            onPress={() => {
              held.clearFailure();
              setOpen(true);
            }}
          >
            {props.label}
          </HoldButton>
          <span id={hintId} class="grid gap-0.5 text-xs text-muted-foreground">
            <span class="text-sm text-foreground">{props.confirmation}</span>
            <span>Hold the button to confirm, or press it to confirm in a second step.</span>
          </span>
          <Show when={held.failure()}>{(message) => <ActionFailure message={message()} />}</Show>
        </span>
      </Show>
      <ConfirmDialog
        open={open()}
        title={props.label}
        confirmLabel={props.label}
        description={props.confirmation}
        variant={props.variant ?? "default"}
        initialFocus={props.initialFocus}
        run={() => write()}
        onClose={() => setOpen(false)}
        onSucceeded={() => props.onDone?.()}
      />
    </>
  );
};

export { ConfirmedAction };
export type { ConfirmedActionProps };
