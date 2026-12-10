import type { ComponentProps, JSX } from "@solidjs/web";

/** Native attributes with an authored content contract for plain layout containers. */
export type LayoutProps<Tag extends keyof JSX.IntrinsicElements> = ComponentProps<Tag> & {
  /** Content arranged inside this container. */
  readonly children?: JSX.Element;
};
