import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    DropdownMenu: {
      description: "Root for a menu opened from an explicit trigger.",
      guidance:
        "Compose DropdownMenuTrigger and content; nested group, radio, checkbox, and submenu parts share its menu context.",
    },
    DropdownMenuCheckboxItem: {
      description: "Checkable item in a dropdown menu.",
      guidance: "Place inside DropdownMenuContent or a group; it renders its checked indicator.",
    },
    DropdownMenuContent: {
      description: "Portalled popup surface for dropdown-menu items.",
      guidance:
        "Place inside DropdownMenu. It creates its own portal for the ordinary composition.",
    },
    DropdownMenuGroup: {
      description: "Semantic group of dropdown-menu items.",
      guidance: "Place inside DropdownMenuContent and optionally add DropdownMenuGroupLabel.",
    },
    DropdownMenuGroupLabel: {
      description: "Label for a dropdown-menu group.",
      guidance: "Place inside DropdownMenuGroup before its items.",
    },
    DropdownMenuItem: {
      description: "Action item in a dropdown menu.",
      guidance: "Place inside DropdownMenuContent or DropdownMenuGroup.",
    },
    DropdownMenuLabel: {
      description: "Unscoped label row in dropdown-menu content.",
      guidance:
        "Place inside DropdownMenuContent to introduce nearby items; it does not create a group context.",
    },
    DropdownMenuPortal: {
      description: "Portal primitive for a custom dropdown-menu layer composition.",
      guidance:
        "DropdownMenuContent already portals itself; use this only when composing lower-level menu parts.",
    },
    DropdownMenuRadioGroup: {
      description: "Single-selection group of dropdown-menu radio items.",
      guidance: "Place inside DropdownMenuContent and nest DropdownMenuRadioItem children.",
    },
    DropdownMenuRadioItem: {
      description: "Radio item in a dropdown-menu radio group.",
      guidance: "Place inside DropdownMenuRadioGroup; it renders its selection indicator.",
    },
    DropdownMenuSeparator: {
      description: "Visual separator between dropdown-menu sections.",
      guidance: "Place between groups or items inside DropdownMenuContent.",
    },
    DropdownMenuShortcut: {
      description: "Right-aligned shortcut hint for a dropdown-menu item.",
      guidance:
        "Place inside DropdownMenuItem alongside its label; it is display text, not keyboard binding behavior.",
    },
    DropdownMenuSub: {
      description: "State root for a nested dropdown submenu.",
      guidance: "Place inside DropdownMenuContent and compose its trigger and subcontent.",
    },
    DropdownMenuSubContent: {
      description: "Popup surface for a dropdown submenu.",
      guidance: "Place under DropdownMenuSub alongside DropdownMenuSubTrigger.",
    },
    DropdownMenuSubTrigger: {
      description: "Item that opens a dropdown submenu.",
      guidance: "Place under DropdownMenuSub; it appends a submenu chevron.",
    },
    DropdownMenuTrigger: {
      description: "Control that opens its dropdown menu.",
      guidance: "Place inside DropdownMenu and supply the visible trigger content.",
    },
  },
  family: {
    id: "family/dropdown-menu",
    title: "Dropdown Menu",
    root: "DropdownMenu",
    members: [
      {
        exportName: "DropdownMenu",
      },
      {
        exportName: "DropdownMenuTrigger",
        ancestors: ["DropdownMenu"],
      },
      {
        exportName: "DropdownMenuPortal",
        ancestors: ["DropdownMenu"],
      },
      {
        exportName: "DropdownMenuContent",
        ancestors: ["DropdownMenu"],
      },
      {
        exportName: "DropdownMenuItem",
        ancestors: ["DropdownMenu", "DropdownMenuContent"],
      },
      {
        exportName: "DropdownMenuLabel",
        ancestors: ["DropdownMenu", "DropdownMenuContent"],
      },
      {
        exportName: "DropdownMenuShortcut",
        ancestors: ["DropdownMenu", "DropdownMenuContent", "DropdownMenuItem"],
      },
      {
        exportName: "DropdownMenuSeparator",
        ancestors: ["DropdownMenu", "DropdownMenuContent"],
      },
      {
        exportName: "DropdownMenuCheckboxItem",
        ancestors: ["DropdownMenu", "DropdownMenuContent"],
      },
      {
        exportName: "DropdownMenuGroup",
        ancestors: ["DropdownMenu", "DropdownMenuContent"],
      },
      {
        exportName: "DropdownMenuGroupLabel",
        ancestors: ["DropdownMenu", "DropdownMenuContent", "DropdownMenuGroup"],
      },
      {
        exportName: "DropdownMenuRadioGroup",
        ancestors: ["DropdownMenu", "DropdownMenuContent"],
      },
      {
        exportName: "DropdownMenuRadioItem",
        ancestors: ["DropdownMenu", "DropdownMenuContent", "DropdownMenuRadioGroup"],
      },
      {
        exportName: "DropdownMenuSub",
        ancestors: ["DropdownMenu", "DropdownMenuContent"],
      },
      {
        exportName: "DropdownMenuSubTrigger",
        ancestors: ["DropdownMenu", "DropdownMenuContent", "DropdownMenuSub"],
      },
      {
        exportName: "DropdownMenuSubContent",
        ancestors: ["DropdownMenu", "DropdownMenuContent", "DropdownMenuSub"],
      },
    ],
    description: "Trigger-opened menu with action, grouping, selection, and submenu parts.",
    guidance:
      "DropdownMenu owns trigger and content. Groups, radio groups, and submenu roots contain their matching labels or items.",
    section: "Overlays and feedback",
    directoryOrder: 5,
  },
  example: `import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "karst/catalog";

export function DropdownMenuExample() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger>Options</DropdownMenuTrigger>
      <DropdownMenuContent><DropdownMenuItem>Details</DropdownMenuItem></DropdownMenuContent>
    </DropdownMenu>
  );
}
`,
  probe: {
    text: "Options",
  },
});
