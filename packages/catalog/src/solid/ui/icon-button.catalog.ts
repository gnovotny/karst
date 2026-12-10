import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    IconButton: {
      description: "Square button that shows only an icon, named by a required label.",
      guidance:
        'Use for an action shown as an icon alone; a button with visible text is Button. Always pass `label`: it is the accessible name and the tooltip text. The tooltip is on by default; a `tooltip` string replaces its text, so repeat the label when adding a shortcut (`tooltip="Search (Ctrl+K)"`), and `tooltip={false}` drops it; `tooltipPlacement` picks the side (default `top`). A disabled IconButton shows no tooltip, so say why it is disabled in visible text when that matters. `size` is `icon-xs` 24 px, `icon-sm` 32 px (default), `icon` 36 px or `icon-lg` 40 px; `variant` takes Button\'s variants (`ghost` for toolbar and row actions). While its own async work runs pass `loading`: the spinner replaces the icon and the label stays. For an icon-only menu or popover trigger, render the trigger as it: `<DropdownMenuTrigger as={IconButton} label="More actions" variant="ghost"><Icon /></DropdownMenuTrigger>`.',
      relatedExports: ["Button", "Tooltip"],
      section: "Controls and forms",
      directoryOrder: 0,
    },
  },
});
