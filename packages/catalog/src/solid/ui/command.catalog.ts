import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Command: {
      description: "Inline command menu that filters and ranks its items from a search input.",
      guidance:
        "Compose CommandInput and CommandList under this root. Filtering is automatic; set shouldFilter={false} only when rendering the matching items yourself.",
      relatedExports: ["CommandDialog"],
    },
    CommandDialog: {
      description: "Command palette: the command menu inside a modal dialog.",
      guidance:
        "Control it with open and onOpenChange like Dialog, and compose CommandInput and CommandList as its children. It has no close button: Escape and an outside click close it, so also close it in each CommandItem's onSelect.",
      relatedExports: ["Command"],
      section: "Controls and forms",
      directoryOrder: 8,
    },
    CommandEmpty: {
      description: "Content shown when no command item matches the search.",
      guidance: "Place inside CommandList.",
    },
    CommandGroup: {
      description: "Labelled group of command items that hides when none of its items match.",
      guidance:
        "Place inside CommandList and supply heading; without a heading, supply a unique value.",
    },
    CommandInput: {
      description: "Search input with a search icon that filters the command menu.",
      guidance:
        "Place as the first child of Command or CommandDialog. value with onValueChange controls the search text.",
    },
    CommandItem: {
      description: "Selectable command item that is matched against the search.",
      guidance:
        "Place inside CommandList or CommandGroup and handle selection with onSelect. Supply a stable value when the text content changes, and keywords for extra search terms.",
    },
    CommandList: {
      description: "Scrollable list region for command items, groups, and the empty state.",
      guidance: "Place inside Command or CommandDialog after CommandInput.",
    },
    CommandSeparator: {
      description: "Horizontal rule between command groups, hidden while a search is active.",
      guidance: "Place between CommandGroup siblings inside CommandList.",
    },
    CommandShortcut: {
      description: "Right-aligned keyboard shortcut hint for a command item.",
      guidance:
        "Place inside CommandItem after its label; it is display text only and does not bind the shortcut.",
    },
  },
  family: {
    id: "family/command",
    title: "Command",
    root: "Command",
    members: [
      {
        exportName: "Command",
      },
      {
        exportName: "CommandInput",
        ancestors: ["Command"],
      },
      {
        exportName: "CommandList",
        ancestors: ["Command"],
      },
      {
        exportName: "CommandEmpty",
        ancestors: ["Command", "CommandList"],
      },
      {
        exportName: "CommandGroup",
        ancestors: ["Command", "CommandList"],
      },
      {
        exportName: "CommandItem",
        ancestors: ["Command", "CommandList"],
      },
      {
        exportName: "CommandShortcut",
        ancestors: ["Command", "CommandList", "CommandItem"],
      },
      {
        exportName: "CommandSeparator",
        ancestors: ["Command", "CommandList"],
      },
    ],
    description:
      "Searchable command menu composed from a search input, a list, groups, items, and an empty state.",
    guidance:
      "Command filters and ranks items as the user types; CommandDialog is the same menu in a modal. CommandInput comes first, then CommandList holding CommandEmpty, CommandGroup, CommandSeparator, and CommandItem parts.",
    section: "Controls and forms",
    directoryOrder: 7,
  },
  example: `import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem, Toaster, showToast } from "karst/catalog";

export function CommandExample() {
  return (
    <div>
      <Command class="border">
        <CommandInput placeholder="Search commands" />
        <CommandList>
          <CommandEmpty>No results found.</CommandEmpty>
          <CommandGroup heading="Suggestions">
            <CommandItem onSelect={() => showToast({ title: "Calendar opened" })}>Calendar</CommandItem>
            <CommandItem onSelect={() => showToast({ title: "Launched" })}>Launch</CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
      <Toaster />
    </div>
  );
}
`,
  probe: {
    text: "Calendar",
  },
});
