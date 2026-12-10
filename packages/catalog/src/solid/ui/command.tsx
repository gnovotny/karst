import type { Component, VoidProps } from "solid-js";
import { omit } from "solid-js";

import type { DialogRootProps } from "@kobalte/core/dialog";
import * as CommandPrimitive from "cmdk-solid";

import { cn } from "../lib/utils";
import type { LayoutProps } from "./layout-props";
import { Dialog, DialogContent, DialogTitle } from "./dialog";

// A 46 px search row with a muted icon and a borderless input, a list padded 5 px, 34 px rows on a
// 6 px radius, small group headings at the foot of a 26 px row. The palette dialog opens 108 px
// from the top and enters in 170 ms (fade, 97.5 % scale, 5 px drop) and has no close button (Escape
// or an outside click closes it); Kobalte unmounts it at once on close, so it has no exit, and the
// theme's reduced-motion rule cuts the entry to 0.01 ms. cmdk keeps focus in the input, so typing
// always edits the search and the arrows move the highlight. The highlighted row takes the menus'
// translucent fill (`bg-accent`): on an opaque fill a muted shortcut falls to 4.3:1 in light.

const Command: Component<CommandPrimitive.CommandRootProps> = (props) => {
  const others = omit(props, "class");

  return (
    <CommandPrimitive.CommandRoot
      class={cn(
        "flex size-full flex-col overflow-hidden rounded-[calc(var(--radius)+5px)] bg-popover text-popover-foreground",
        props.class,
      )}
      {...others}
    />
  );
};

const CommandDialog: Component<DialogRootProps> = (props) => {
  const others = omit(props, "children");

  return (
    <Dialog {...others}>
      <DialogContent
        showCloseButton={false}
        class="mt-[86px] max-w-[632px] gap-0 self-start overflow-hidden p-0 animate-in fade-in-0 zoom-in-[0.975] slide-in-from-top-[5px] duration-170 ease-out"
      >
        {/* The dialog's accessible name. */}
        <DialogTitle class="sr-only">Search</DialogTitle>
        <Command class="rounded-none bg-transparent">{props.children}</Command>
      </DialogContent>
    </Dialog>
  );
};

const CommandInput: Component<VoidProps<CommandPrimitive.CommandInputProps>> = (props) => {
  const others = omit(props, "class");

  return (
    <div
      class="flex h-[46px] shrink-0 items-center gap-[7px] border-b pl-[15px] pr-2 text-muted-foreground"
      cmdk-input-wrapper=""
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="size-4 shrink-0"
      >
        <path d="M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0" />
        <path d="M21 21l-6 -6" />
      </svg>
      <CommandPrimitive.CommandInput
        class={cn(
          "h-full w-full min-w-0 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-42",
          props.class,
        )}
        {...others}
      />
    </div>
  );
};

const CommandList: Component<CommandPrimitive.CommandListProps> = (props) => {
  const others = omit(props, "class");

  return (
    <CommandPrimitive.CommandList
      class={cn(
        "max-h-[min(392px,calc(100dvh-15rem))] scroll-py-4 overflow-y-auto overflow-x-hidden p-[5px]",
        props.class,
      )}
      {...others}
    />
  );
};

const CommandEmpty: Component<CommandPrimitive.CommandEmptyProps> = (props) => {
  const others = omit(props, "class");

  return (
    <CommandPrimitive.CommandEmpty
      class={cn("py-6 text-center text-sm text-muted-foreground", props.class)}
      {...others}
    />
  );
};

const CommandGroup: Component<CommandPrimitive.CommandGroupProps> = (props) => {
  const others = omit(props, "class");

  return (
    <CommandPrimitive.CommandGroup
      class={cn(
        "overflow-hidden text-foreground [&+[cmdk-group]]:pt-[5px] [&_[cmdk-group-heading]]:flex [&_[cmdk-group-heading]]:h-[26px] [&_[cmdk-group-heading]]:items-end [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground",
        props.class,
      )}
      {...others}
    />
  );
};

const CommandSeparator: Component<VoidProps<CommandPrimitive.CommandSeparatorProps>> = (props) => {
  const others = omit(props, "class");

  return (
    <CommandPrimitive.CommandSeparator
      class={cn("-mx-[5px] my-[5px] h-px bg-border", props.class)}
      {...others}
    />
  );
};

const CommandItem: Component<CommandPrimitive.CommandItemProps> = (props) => {
  const others = omit(props, "class");

  return (
    <CommandPrimitive.CommandItem
      cmdk-item=""
      class={cn(
        "relative flex min-h-[34px] cursor-default select-none items-center gap-[7px] rounded-sm px-2 text-sm outline-none aria-selected:bg-accent aria-selected:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-42 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground aria-selected:[&>svg]:text-accent-foreground",
        props.class,
      )}
      {...others}
    />
  );
};

const CommandShortcut: Component<LayoutProps<"span">> = (props) => {
  const others = omit(props, "class");

  return (
    <span class={cn("ml-auto pl-[14px] text-xs text-muted-foreground", props.class)} {...others} />
  );
};

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
};
