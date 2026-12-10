import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    ContextMenu: {
      description: "Root for a menu opened from a context interaction.",
      guidance:
        "Place ContextMenuTrigger and menu content under this root; nested group, radio, checkbox, and submenu parts share its menu context.",
    },
    ContextMenuCheckboxItem: {
      description: "Checkable item in a context menu.",
      guidance: "Place inside ContextMenuContent or a group; it renders its checked indicator.",
    },
    ContextMenuContent: {
      description: "Portalled popup surface for context-menu items.",
      guidance:
        "Place inside ContextMenu. It creates its own portal for the ordinary composition. When it closes, focus returns to the element that was focused before the menu opened, also after a click on blank space, and when a dialog that one of its items opened closes.",
    },
    ContextMenuGroup: {
      description: "Semantic group of context-menu items.",
      guidance: "Place inside ContextMenuContent and optionally add ContextMenuGroupLabel.",
    },
    ContextMenuGroupLabel: {
      description: "Label for a context-menu group.",
      guidance: "Place inside ContextMenuGroup before its items.",
    },
    ContextMenuItem: {
      description: "Action item in a context menu.",
      guidance: "Place inside ContextMenuContent or ContextMenuGroup.",
    },
    ContextMenuPortal: {
      description: "Portal primitive for a custom context-menu layer composition.",
      guidance:
        "ContextMenuContent already portals itself; use this only when composing lower-level menu parts.",
    },
    ContextMenuRadioGroup: {
      description: "Single-selection group of context-menu radio items.",
      guidance: "Place inside ContextMenuContent and nest ContextMenuRadioItem children.",
    },
    ContextMenuRadioItem: {
      description: "Radio item in a context-menu radio group.",
      guidance: "Place inside ContextMenuRadioGroup; it renders its selection indicator.",
    },
    ContextMenuSeparator: {
      description: "Visual separator between context-menu sections.",
      guidance: "Place between groups or items inside ContextMenuContent.",
    },
    ContextMenuShortcut: {
      description: "Right-aligned shortcut hint for a context-menu item.",
      guidance:
        "Place inside ContextMenuItem alongside its visible label; it is display text, not keyboard binding behavior.",
    },
    ContextMenuSub: {
      description: "State root for a nested context submenu.",
      guidance: "Place inside ContextMenuContent and compose its trigger and subcontent.",
    },
    ContextMenuSubContent: {
      description: "Popup surface for a context submenu.",
      guidance: "Place under ContextMenuSub alongside ContextMenuSubTrigger.",
    },
    ContextMenuSubTrigger: {
      description: "Item that opens a context submenu.",
      guidance: "Place under ContextMenuSub; it appends a submenu chevron.",
    },
    ContextMenuTrigger: {
      description: "Region whose context interaction opens the menu.",
      guidance: "Place inside ContextMenu around the interactive target region.",
    },
  },
  family: {
    id: "family/context-menu",
    title: "Context Menu",
    root: "ContextMenu",
    members: [
      {
        exportName: "ContextMenu",
      },
      {
        exportName: "ContextMenuTrigger",
        ancestors: ["ContextMenu"],
      },
      {
        exportName: "ContextMenuPortal",
        ancestors: ["ContextMenu"],
      },
      {
        exportName: "ContextMenuContent",
        ancestors: ["ContextMenu"],
      },
      {
        exportName: "ContextMenuItem",
        ancestors: ["ContextMenu", "ContextMenuContent"],
      },
      {
        exportName: "ContextMenuShortcut",
        ancestors: ["ContextMenu", "ContextMenuContent", "ContextMenuItem"],
      },
      {
        exportName: "ContextMenuSeparator",
        ancestors: ["ContextMenu", "ContextMenuContent"],
      },
      {
        exportName: "ContextMenuCheckboxItem",
        ancestors: ["ContextMenu", "ContextMenuContent"],
      },
      {
        exportName: "ContextMenuGroup",
        ancestors: ["ContextMenu", "ContextMenuContent"],
      },
      {
        exportName: "ContextMenuGroupLabel",
        ancestors: ["ContextMenu", "ContextMenuContent", "ContextMenuGroup"],
      },
      {
        exportName: "ContextMenuRadioGroup",
        ancestors: ["ContextMenu", "ContextMenuContent"],
      },
      {
        exportName: "ContextMenuRadioItem",
        ancestors: ["ContextMenu", "ContextMenuContent", "ContextMenuRadioGroup"],
      },
      {
        exportName: "ContextMenuSub",
        ancestors: ["ContextMenu", "ContextMenuContent"],
      },
      {
        exportName: "ContextMenuSubTrigger",
        ancestors: ["ContextMenu", "ContextMenuContent", "ContextMenuSub"],
      },
      {
        exportName: "ContextMenuSubContent",
        ancestors: ["ContextMenu", "ContextMenuContent", "ContextMenuSub"],
      },
    ],
    description: "Context-triggered menu with action, grouping, selection, and submenu parts.",
    guidance:
      "ContextMenu owns the trigger and content. Groups, radio groups, and submenu roots contain their corresponding labels or items.",
    section: "Overlays and feedback",
    directoryOrder: 6,
  },
  example: `import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem } from "karst/catalog";

export function ContextMenuExample() {
  return (
    <ContextMenu>
      <ContextMenuTrigger>Right-click here</ContextMenuTrigger>
      <ContextMenuContent><ContextMenuItem>Details</ContextMenuItem></ContextMenuContent>
    </ContextMenu>
  );
}
`,
  probe: {
    text: "Right-click here",
  },
});
