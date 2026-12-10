import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

import * as ImagePrimitive from "@kobalte/core/image";

import { cn } from "../lib/utils";
import type { BlobValue } from "../storage-runtime.js";
import { createImageSource } from "../stored-blob";

/** A whole blob value from a blob field, or an image URL. */
type ImageSource = BlobValue | string;

type ImageProps = {
  readonly src: ImageSource;
  readonly alt: string;
  readonly caption?: JSX.Element;
  /** Width divided by height. Without it the image keeps its natural proportions. */
  readonly aspectRatio?: number;
  /** How the image fills an aspectRatio frame; default cover. */
  readonly fit?: "cover" | "contain";
  readonly class?: string;
};

/** One image with a loading and failure fallback, optionally captioned as a figure. */
const Image = (props: ImageProps): JSX.Element => {
  const source = createImageSource(() => props.src);
  const framed = () => props.aspectRatio !== undefined;
  const Frame = (frameProps: { readonly class?: string }) => (
    <ImagePrimitive.Root
      as="div"
      onLoadingStatusChange={(status) => {
        if (status === "loaded" || status === "error") source.settle(status === "loaded");
      }}
      class={cn(
        "relative block overflow-hidden rounded-md",
        framed() && "w-full",
        frameProps.class,
      )}
      style={framed() ? { "aspect-ratio": String(props.aspectRatio) } : undefined}
    >
      <ImagePrimitive.Img
        src={source.url() ?? ""}
        alt={props.alt}
        class={cn(
          framed() ? "absolute inset-0 size-full" : "block h-auto max-w-full",
          props.fit === "contain" ? "object-contain" : "object-cover",
        )}
      />
      <ImagePrimitive.Fallback
        as="div"
        class={cn(
          "flex items-center justify-center bg-muted p-2 text-center text-sm text-muted-foreground",
          framed() ? "absolute inset-0" : "min-h-24 w-full",
          !source.failed() && "animate-pulse",
        )}
      >
        <Show when={source.failed()}>
          {props.alt}
          {source.code() === undefined ? "" : ` (${source.code()})`}
        </Show>
      </ImagePrimitive.Fallback>
    </ImagePrimitive.Root>
  );
  return (
    <Show when={props.caption !== undefined} fallback={<Frame class={props.class} />}>
      <figure class={cn("flex flex-col gap-2", props.class)}>
        <Frame />
        <figcaption class="text-xs text-muted-foreground">{props.caption}</figcaption>
      </figure>
    </Show>
  );
};

export { Image };
export type { ImageProps, ImageSource };
