// Probably derived from tremor-raw (Apache-2.0) through solid-ui; modified by Karst. See ../NOTICE.md.
import type { ComponentProps, JSX } from "@solidjs/web";
import type { Component, ParentComponent } from "solid-js";
import { For, merge, omit, Show } from "solid-js";

import { cn } from "../lib/utils";

// Kept consistent with the Stage 2 type and controls: the line and bullets
// take the strong border (`border-input`) and turn `primary` when active over 160 ms ease-out; a
// 14 px medium title over a 13 px muted description.

export type TimelinePropsItem = Omit<
  TimelineItemProps,
  "isActive" | "isActiveBullet" | "bulletSize" | "lineSize"
> & {
  bulletSize?: number;
};

export type TimelineProps = {
  items: TimelinePropsItem[];
  activeItem: number;
  bulletSize?: number;
  lineSize?: number;
};

/*
  No bullet or line is active when activeItem is -1
  First bullet is active only if activeItem is 0 or more
  First line is active only if activeItem is 1 or more
*/

const Timeline: Component<TimelineProps> = (rawProps) => {
  const props = merge({ bulletSize: 16, lineSize: 2 }, rawProps);

  return (
    <ul
      style={{
        "padding-left": `${props.bulletSize / 2}px`,
      }}
    >
      <For each={props.items}>
        {(item, index) => (
          <TimelineItem
            title={item.title}
            description={item.description}
            bullet={item.bullet}
            isLast={index() === props.items.length - 1}
            isActive={props.activeItem === -1 ? false : props.activeItem >= index() + 1}
            isActiveBullet={props.activeItem === -1 ? false : props.activeItem >= index()}
            bulletSize={props.bulletSize}
            lineSize={props.lineSize}
          />
        )}
      </For>
    </ul>
  );
};

export type TimelineItemProps = {
  title: JSX.Element;
  description?: JSX.Element;
  bullet?: JSX.Element;
  isLast?: boolean;
  isActive: boolean;
  isActiveBullet: boolean;
  class?: string;
  bulletSize: number;
  lineSize: number;
};

const TimelineItem: Component<TimelineItemProps> = (props) => {
  const others = omit(
    props,
    "class",
    "bullet",
    "description",
    "title",
    "isLast",
    "isActive",
    "isActiveBullet",
    "bulletSize",
    "lineSize",
  );
  return (
    <li
      class={cn(
        "relative border-l border-input pb-6 pl-6 transition-colors duration-160 ease-out",
        props.isLast && "border-l-transparent pb-0",
        props.isActive && !props.isLast && "border-l-primary",
        props.class,
      )}
      style={{
        "border-left-width": `${props.lineSize}px`,
      }}
      {...others}
    >
      <TimelineItemBullet
        lineSize={props.lineSize}
        bulletSize={props.bulletSize}
        isActive={props.isActiveBullet}
      >
        {props.bullet}
      </TimelineItemBullet>
      <TimelineItemTitle>{props.title}</TimelineItemTitle>
      <Show when={props.description}>
        <TimelineItemDescription>{props.description}</TimelineItemDescription>
      </Show>
    </li>
  );
};

export type TimelineItemBulletProps = {
  children?: JSX.Element;
  isActive?: boolean;
  bulletSize: number;
  lineSize: number;
};

const TimelineItemBullet: Component<TimelineItemBulletProps> = (props) => {
  return (
    <div
      class={cn(
        "absolute top-0 flex items-center justify-center rounded-full border border-input bg-card transition-colors duration-160 ease-out",
        props.isActive && "border-primary",
      )}
      style={{
        width: `${props.bulletSize}px`,
        height: `${props.bulletSize}px`,
        left: `${-props.bulletSize / 2 - props.lineSize / 2}px`,
        "border-width": `${props.lineSize}px`,
      }}
      aria-hidden="true"
    >
      {props.children}
    </div>
  );
};

const TimelineItemTitle: ParentComponent = (props) => {
  return <div class="mb-0.5 text-sm font-medium leading-4">{props.children}</div>;
};

const TimelineItemDescription: Component<ComponentProps<"p">> = (props) => {
  const others = omit(props, "class", "children");
  return (
    <p class={cn("text-xs text-muted-foreground", props.class)} {...others}>
      {props.children}
    </p>
  );
};

export { Timeline };
