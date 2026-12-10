import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import TriangleAlertIcon from "@lucide/solid/icons/triangle-exclamation-point";

import { cn } from "../lib/utils";
import { Button } from "../ui/button";
import { errorStateMessage } from "./failure-text";

type ErrorStateProps = {
  /** The error the `Errored` caught: its fallback's `error()`. */
  readonly error: unknown;
  /** Try again's action, such as the `Errored`'s `reset`. Without it there is no button. */
  readonly onRetry?: () => void;
  readonly class?: string;
};

// Centred, padded and announced (`role="alert"`): a danger icon, "Something went wrong.", the
// message line `errorStateMessage` allows, then a secondary small Try again.
/** The fallback of a native `Errored`: what failed, in words the person can read, and Try again. */
const ErrorState = (props: ErrorStateProps): JSX.Element => (
  <div
    role="alert"
    data-slot="error-state"
    class={cn("flex flex-col items-center gap-2 px-4 py-8 text-center", props.class)}
  >
    <TriangleAlertIcon class="size-5 text-destructive" />
    <p class="text-sm font-medium">Something went wrong.</p>
    <Show when={errorStateMessage(props.error)}>
      {(message) => <p class="max-w-80 text-sm text-muted-foreground">{message()}</p>}
    </Show>
    <Show when={props.onRetry !== undefined}>
      <Button variant="secondary" size="sm" class="mt-1" onClick={() => props.onRetry?.()}>
        Try again
      </Button>
    </Show>
  </div>
);

export { ErrorState };
export type { ErrorStateProps };
