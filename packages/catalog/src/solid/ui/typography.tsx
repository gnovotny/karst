import { Dynamic, type ComponentProps, type JSX } from "@solidjs/web";
import type { Component } from "solid-js";
import { omit, Show } from "solid-js";

import {
  blockquoteVariants,
  headingVariants,
  inlineCodeVariants,
  linkVariants,
  opensNewTab,
  safeHref,
  textVariants,
} from "../lib/prose";
import { cn } from "../lib/utils";

type HeadingProps = ComponentProps<"h2"> & {
  /** Heading rank, 1–4; renders `h1`–`h4`. Default 2. */
  readonly level?: 1 | 2 | 3 | 4;
  /** Keep the heading on one line, cut with an ellipsis. */
  readonly truncate?: boolean;
  readonly children?: JSX.Element;
};

const Heading: Component<HeadingProps> = (props) => {
  const others = omit(props, "class", "level", "truncate");
  return (
    <Dynamic
      component={`h${props.level ?? 2}`}
      class={cn(
        headingVariants({ level: props.level }),
        props.truncate && "min-w-0 truncate",
        props.class,
      )}
      {...others}
    />
  );
};

type TextProps = JSX.HTMLAttributes<HTMLElement> & {
  /** Element: `p` (default) for a paragraph; `span`, `strong` or `small` inside a line; `div` for a block holding other blocks; `label` for a form label. */
  readonly as?: "p" | "span" | "div" | "label" | "small" | "strong";
  /** With `as="label"`, the id of the control the label names. */
  readonly for?: string;
  /** Size: `body` (default) reads as paragraph text, `lead` introduces a page, `small` and `caption` are secondary. */
  readonly variant?: "body" | "lead" | "small" | "caption";
  /** Color: `default`, `muted` for secondary text, or `error`, `success`, `warning` for status text. */
  readonly tone?: "default" | "muted" | "error" | "success" | "warning";
  /** Keep the text on one line, cut with an ellipsis. */
  readonly truncate?: boolean;
  readonly children?: JSX.Element;
};

const Text: Component<TextProps> = (props) => {
  const others = omit(props, "as", "class", "variant", "tone", "truncate");
  return (
    <Dynamic
      component={props.as ?? "p"}
      class={cn(
        textVariants({ variant: props.variant, tone: props.tone }),
        props.truncate && "min-w-0 truncate",
        props.class,
      )}
      {...others}
    />
  );
};

type BlockquoteProps = ComponentProps<"blockquote"> & {
  /** Attribution shown below the quote. */
  readonly cite?: string;
  readonly children?: JSX.Element;
};

const Blockquote: Component<BlockquoteProps> = (props) => {
  const others = omit(props, "class", "cite", "children");
  return (
    <blockquote class={cn(blockquoteVariants(), props.class)} {...others}>
      {props.children}
      <Show when={props.cite}>
        {(cite) => (
          <footer class="mt-2 text-sm not-italic text-muted-foreground">— {cite()}</footer>
        )}
      </Show>
    </blockquote>
  );
};

type InlineCodeProps = ComponentProps<"code"> & { readonly children?: JSX.Element };

const InlineCode: Component<InlineCodeProps> = (props) => {
  const others = omit(props, "class");
  return <code class={cn(inlineCodeVariants(), props.class)} {...others} />;
};

type LinkProps = ComponentProps<"a"> & {
  /** A path navigates inside the app; a URL on another origin opens in a new tab. Schemes other than http, https, mailto and tel render no href. */
  readonly href: string;
  readonly children?: JSX.Element;
};

const Link: Component<LinkProps> = (props) => {
  const others = omit(props, "class", "href");
  return (
    <a
      class={cn(linkVariants(), props.class)}
      href={safeHref(props.href)}
      target={opensNewTab(props.href) ? "_blank" : undefined}
      rel={opensNewTab(props.href) ? "noopener noreferrer" : undefined}
      {...others}
    />
  );
};

export { Blockquote, Heading, InlineCode, Link, Text };
export type { BlockquoteProps, HeadingProps, InlineCodeProps, LinkProps, TextProps };
