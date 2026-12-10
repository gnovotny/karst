// Hold to confirm for Helm's own confirmations (a row hold, a restore that needs confirmation):
// the action is a `HoldButton` with a hint under it; a press that is not a full hold asks again in
// place, "Confirm: <action>?", with Back and Confirm. The second step says Back, not Cancel, because
// the cards and dialogs it sits in have a Cancel of their own. Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { Button, HoldButton } from "@karst/catalog";
import { createSignal, createUniqueId, flush, Show } from "solid-js";

const HOLD_HINT = "Hold the button to confirm, or press it to confirm in a second step.";

export function HoldConfirm(props: {
  /** The action's name: the button text and the second step's question. */
  readonly label: string;
  readonly onConfirm: () => void;
  readonly variant?: "default" | "destructive";
  readonly disabled?: boolean;
  /** The action this control started is running. */
  readonly loading?: boolean;
  /** The hold button's action name; the second step's Confirm takes `<action>-confirm`. */
  readonly action?: string;
  /** The attribute that carries `action`, as the surrounding buttons name theirs. */
  readonly actionAttribute?: "data-helm-action" | "data-history-action";
  /** The hint is only the button's accessible description, not a visible line. */
  readonly quietHint?: boolean;
}): JSX.Element {
  const hintId = createUniqueId();
  const named = (action: string | undefined): Record<string, string> =>
    action === undefined ? {} : { [props.actionAttribute ?? "data-helm-action"]: action };
  const [asking, setAsking] = createSignal(false);
  let holdButton: HTMLButtonElement | undefined;
  let confirmButton: HTMLButtonElement | undefined;
  const ask = (): void => {
    setAsking(true);
    flush();
    confirmButton?.focus();
  };
  const back = (): void => {
    setAsking(false);
    flush();
    holdButton?.focus();
  };
  return (
    <Show
      when={asking()}
      fallback={
        <span class="inline-grid max-w-full justify-items-start gap-1">
          <HoldButton
            ref={(element: HTMLButtonElement) => {
              holdButton = element;
            }}
            size="sm"
            variant={props.variant ?? "default"}
            disabled={props.disabled}
            loading={props.loading}
            aria-describedby={hintId}
            {...named(props.action)}
            onHold={() => props.onConfirm()}
            onPress={ask}
          >
            {props.label}
          </HoldButton>
          <span
            id={hintId}
            class={props.quietHint === true ? "sr-only" : "text-xs text-muted-foreground"}
          >
            {HOLD_HINT}
          </span>
        </span>
      }
    >
      <fieldset class="m-0 grid min-w-0 gap-2 border-0 p-0" data-helm-hold-step="">
        <legend class="p-0 text-sm font-medium">Confirm: {props.label}?</legend>
        <span class="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={back}>
            Back
          </Button>
          <Button
            ref={(element: HTMLButtonElement) => {
              confirmButton = element;
            }}
            type="button"
            size="sm"
            variant={props.variant ?? "default"}
            disabled={props.disabled}
            loading={props.loading}
            {...named(props.action === undefined ? undefined : `${props.action}-confirm`)}
            onClick={() => {
              // Focus returns to the action, which shows the run's loading state.
              back();
              props.onConfirm();
            }}
          >
            Confirm
          </Button>
        </span>
      </fieldset>
    </Show>
  );
}
