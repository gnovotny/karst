import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "./command";

const meta = { title: "Catalog/Command", component: Command } satisfies Meta<typeof Command>;

export default meta;

const icon = (path: string) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d={path} />
  </svg>
);

const Items = () => (
  <CommandList>
    <CommandEmpty>No results found.</CommandEmpty>
    <CommandGroup heading="Pages">
      <CommandItem>
        {icon("M3 12l9 -9l9 9M5 10v10h14v-10")}
        Dashboard
        <CommandShortcut>⌘1</CommandShortcut>
      </CommandItem>
      <CommandItem>
        {icon("M4 4h16v16h-16z")}
        Orders
        <CommandShortcut>⌘2</CommandShortcut>
      </CommandItem>
      <CommandItem disabled>
        {icon("M12 3v18M3 12h18")}
        Reports
      </CommandItem>
    </CommandGroup>
    <CommandSeparator />
    <CommandGroup heading="Actions">
      <CommandItem>{icon("M12 5v14M5 12h14")}New order</CommandItem>
      <CommandItem>{icon("M4 7h16M10 11v6M14 11v6M5 7l1 12h12l1 -12")}Delete draft</CommandItem>
    </CommandGroup>
  </CommandList>
);

/** Inline: the search row, two groups, a highlighted row (the first), shortcuts and a disabled row. */
export const Inline: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-md p-8">
      <Command class="border">
        <CommandInput placeholder="Search pages and actions" />
        <Items />
      </Command>
    </div>
  ),
};

/** A search with no match shows the empty state. */
export const NoResults: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-md p-8">
      <Command class="border">
        <CommandInput placeholder="Search pages and actions" value="zzz" />
        <Items />
      </Command>
    </div>
  ),
};

/** The palette: 640 px wide, 112 px from the top, entering in 160 ms. */
export const Dialog: StoryObj<typeof meta> = {
  render: () => (
    <CommandDialog defaultOpen>
      <CommandInput placeholder="Search pages and actions" />
      <Items />
    </CommandDialog>
  ),
};
