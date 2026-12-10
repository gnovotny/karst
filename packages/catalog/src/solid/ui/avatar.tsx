import type { ValidComponent } from "@solidjs/web";
import { omit } from "solid-js";

import * as ImagePrimitive from "@kobalte/core/image";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";

import { cn } from "../lib/utils";

// A round frame with a 1 px border on the raised surface, initials in 13 px semibold muted text, a
// photo cropped to cover. The catalog defaults to 46 px; callers resize it with `size-*`.

type AvatarRootProps<T extends ValidComponent = "span"> = ImagePrimitive.ImageRootProps<T> & {
  class?: string | undefined;
};

const Avatar = <T extends ValidComponent = "span">(
  props: PolymorphicProps<T, AvatarRootProps<T>>,
) => {
  const others = omit(props as AvatarRootProps, "class");
  return (
    <ImagePrimitive.Root
      class={cn(
        "relative flex size-[46px] shrink-0 overflow-hidden rounded-full border bg-popover",
        props.class,
      )}
      {...others}
    />
  );
};

type AvatarImageProps<T extends ValidComponent = "img"> = ImagePrimitive.ImageImgProps<T> & {
  class?: string | undefined;
};

const AvatarImage = <T extends ValidComponent = "img">(
  props: PolymorphicProps<T, AvatarImageProps<T>>,
) => {
  const others = omit(props as AvatarImageProps, "class");
  return (
    <ImagePrimitive.Img
      class={cn("aspect-square size-full object-cover", props.class)}
      {...others}
    />
  );
};

type AvatarFallbackProps<T extends ValidComponent = "span"> =
  ImagePrimitive.ImageFallbackProps<T> & { class?: string | undefined };

const AvatarFallback = <T extends ValidComponent = "span">(
  props: PolymorphicProps<T, AvatarFallbackProps<T>>,
) => {
  const others = omit(props as AvatarFallbackProps, "class");
  return (
    <ImagePrimitive.Fallback
      class={cn(
        "flex size-full items-center justify-center text-xs font-semibold text-muted-foreground",
        props.class,
      )}
      {...others}
    />
  );
};

export { Avatar, AvatarImage, AvatarFallback };
