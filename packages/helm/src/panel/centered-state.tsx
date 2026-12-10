import type { ComponentProps, JSX } from "@solidjs/web";
import { cn, Spinner } from "@karst/catalog";
import { omit } from "solid-js";

/** A spinner centered in its container, standing in for content that has not loaded yet. */
export function CenteredLoading(props: {
  readonly label: string;
  readonly class?: string;
}): JSX.Element {
  return (
    <div
      class={cn("flex h-full items-center justify-center p-6 text-muted-foreground", props.class)}
    >
      <Spinner class="size-6" aria-label={props.label} />
    </div>
  );
}

/** A failure centered in its container, in place of content that could not load. */
export function CenteredFailure(props: ComponentProps<"div">): JSX.Element {
  const others = omit(props, "class", "children");
  return (
    <div
      role="alert"
      class={cn(
        "flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-destructive break-words",
        props.class,
      )}
      {...others}
    >
      {props.children}
    </div>
  );
}
