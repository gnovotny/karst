// The loading, failure and message states of a Helm list (History's revisions and milestones,
// the Projection tab and its detail): three pulsing 48 px rows while loading; a danger icon, a
// title, the diagnostic and a secondary Retry on failure; a title and a description when empty.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { Button, Skeleton } from "@karst/catalog";
import { For, Show } from "solid-js";
import { HelmIcon } from "./helm-icons";

type Marks = Readonly<Record<string, string>>;

/** Skeleton rows standing in for a list that has not loaded; `size="sm"` for a row's own content. */
export function ListLoading(props: {
  readonly label: string;
  readonly rows?: number;
  readonly size?: "sm" | "default";
}): JSX.Element {
  return (
    <div role="status" aria-busy="true" aria-label={props.label} class="flex flex-col gap-0.5">
      <For each={Array.from({ length: props.rows ?? 3 })}>
        {() => <Skeleton class={props.size === "sm" ? "h-6 rounded-md" : "h-12 rounded-md"} />}
      </For>
    </div>
  );
}

/**
 * A centred notice in place of a list's rows: a title, then a muted description, then an action.
 * An empty list, or one a filter emptied, shows one of these and nothing else.
 */
export function ListMessage(props: {
  readonly role?: "alert" | "status";
  readonly marks?: Marks | undefined;
  readonly icon?: JSX.Element;
  readonly title: JSX.Element;
  readonly description?: JSX.Element;
  readonly children?: JSX.Element;
}): JSX.Element {
  return (
    <div
      role={props.role ?? "status"}
      class="flex flex-col items-center gap-2 px-4 py-8 text-center"
      {...props.marks}
    >
      {props.icon}
      <p class="text-base font-medium text-foreground/80">{props.title}</p>
      <Show when={props.description}>
        <p class="max-w-80 break-words text-sm text-muted-foreground">{props.description}</p>
      </Show>
      {props.children}
    </div>
  );
}

/** A list that could not load: the diagnostic, and Retry when the read can be asked again. */
export function ListFailure(props: {
  readonly title: string;
  readonly message: JSX.Element;
  readonly onRetry?: (() => void) | undefined;
  readonly retrying?: boolean;
  readonly marks?: Marks | undefined;
  readonly retryMarks?: Marks | undefined;
}): JSX.Element {
  return (
    <ListMessage
      role="alert"
      marks={props.marks}
      icon={<HelmIcon name="triangle-alert" class="size-5 text-destructive" />}
      title={props.title}
      description={props.message}
    >
      <Show when={props.onRetry}>
        {(retry) => (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            loading={props.retrying}
            {...props.retryMarks}
            onClick={() => retry()()}
          >
            <HelmIcon name="refresh" />
            Retry
          </Button>
        )}
      </Show>
    </ListMessage>
  );
}
