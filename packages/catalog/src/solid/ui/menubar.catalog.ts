import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Menubar: {
      description: "Root for a horizontal set of application menus.",
      guidance:
        "Place MenubarMenu children inside this root; each menu contains its own trigger and content.",
    },
    MenubarCheckboxItem: {
      description: "Checkable item in menubar content.",
      guidance: "Place inside MenubarContent or MenubarGroup; it renders its checked indicator.",
    },
    MenubarContent: {
      description: "Portalled popup surface for one menubar menu.",
      guidance: "Place inside MenubarMenu alongside MenubarTrigger.",
    },
    MenubarGroup: {
      description: "Semantic group of menubar items.",
      guidance: "Place inside MenubarContent and optionally add MenubarGroupLabel.",
    },
    MenubarGroupLabel: {
      description: "Label for a menubar item group.",
      guidance: "Place inside MenubarGroup before its items.",
    },
    MenubarItem: {
      description: "Action item in menubar content.",
      guidance: "Place inside MenubarContent or MenubarGroup.",
    },
    MenubarItemLabel: {
      description: "Accessible label for a menubar item with complex content.",
      guidance:
        "Place inside MenubarItem; it registers the item's announced label through item context.",
    },
    MenubarMenu: {
      description: "State scope for one top-level menu in a menubar.",
      guidance: "Place inside Menubar and compose MenubarTrigger with MenubarContent.",
    },
    MenubarPortal: {
      description: "Portal primitive for a custom menubar popup composition.",
      guidance:
        "MenubarContent and MenubarSubContent already portal themselves; use this only for lower-level composition.",
    },
    MenubarRadioGroup: {
      description: "Single-selection group of menubar radio items.",
      guidance: "Place inside MenubarContent and nest MenubarRadioItem children.",
    },
    MenubarRadioItem: {
      description: "Radio item in a menubar radio group.",
      guidance: "Place inside MenubarRadioGroup; it renders its selection indicator.",
    },
    MenubarSeparator: {
      description: "Visual separator between menubar-content sections.",
      guidance: "Place between groups or items inside MenubarContent.",
    },
    MenubarShortcut: {
      description: "Right-aligned shortcut hint for a menubar item.",
      guidance:
        "Place inside MenubarItem alongside its label; it is display text, not keyboard binding behavior.",
    },
    MenubarSub: {
      description: "State root for a nested menubar submenu.",
      guidance: "Place inside MenubarContent and compose its trigger and subcontent.",
    },
    MenubarSubContent: {
      description: "Portalled popup surface for a menubar submenu.",
      guidance: "Place under MenubarSub alongside MenubarSubTrigger.",
    },
    MenubarSubTrigger: {
      description: "Item that opens a nested menubar submenu.",
      guidance: "Place under MenubarSub; it appends a submenu chevron.",
    },
    MenubarTrigger: {
      description: "Top-level control that opens one menubar menu.",
      guidance: "Place inside MenubarMenu alongside MenubarContent.",
    },
  },
  family: {
    id: "family/menubar",
    title: "Menubar",
    root: "Menubar",
    members: [
      {
        exportName: "Menubar",
      },
      {
        exportName: "MenubarMenu",
        ancestors: ["Menubar"],
      },
      {
        exportName: "MenubarTrigger",
        ancestors: ["Menubar", "MenubarMenu"],
      },
      {
        exportName: "MenubarPortal",
        ancestors: ["Menubar", "MenubarMenu"],
      },
      {
        exportName: "MenubarContent",
        ancestors: ["Menubar", "MenubarMenu"],
      },
      {
        exportName: "MenubarItem",
        ancestors: ["Menubar", "MenubarMenu", "MenubarContent"],
      },
      {
        exportName: "MenubarItemLabel",
        ancestors: ["Menubar", "MenubarMenu", "MenubarContent", "MenubarItem"],
      },
      {
        exportName: "MenubarShortcut",
        ancestors: ["Menubar", "MenubarMenu", "MenubarContent", "MenubarItem"],
      },
      {
        exportName: "MenubarSeparator",
        ancestors: ["Menubar", "MenubarMenu", "MenubarContent"],
      },
      {
        exportName: "MenubarCheckboxItem",
        ancestors: ["Menubar", "MenubarMenu", "MenubarContent"],
      },
      {
        exportName: "MenubarGroup",
        ancestors: ["Menubar", "MenubarMenu", "MenubarContent"],
      },
      {
        exportName: "MenubarGroupLabel",
        ancestors: ["Menubar", "MenubarMenu", "MenubarContent", "MenubarGroup"],
      },
      {
        exportName: "MenubarRadioGroup",
        ancestors: ["Menubar", "MenubarMenu", "MenubarContent"],
      },
      {
        exportName: "MenubarRadioItem",
        ancestors: ["Menubar", "MenubarMenu", "MenubarContent", "MenubarRadioGroup"],
      },
      {
        exportName: "MenubarSub",
        ancestors: ["Menubar", "MenubarMenu", "MenubarContent"],
      },
      {
        exportName: "MenubarSubTrigger",
        ancestors: ["Menubar", "MenubarMenu", "MenubarContent", "MenubarSub"],
      },
      {
        exportName: "MenubarSubContent",
        ancestors: ["Menubar", "MenubarMenu", "MenubarContent", "MenubarSub"],
      },
    ],
    description:
      "Horizontal application menu system with per-menu triggers, content, grouping, selection, and submenus.",
    guidance:
      "Menubar contains MenubarMenu roots. Each menu pairs a trigger with content; items own item labels, while groups, radio groups, and submenu roots contain their corresponding parts.",
    section: "Layout and navigation",
    directoryOrder: 12,
  },
  example: `import { Menubar, MenubarMenu, MenubarTrigger, MenubarContent, MenubarItem } from "karst/catalog";

export function MenubarExample() {
  return (
    <Menubar>
      <MenubarMenu><MenubarTrigger>File</MenubarTrigger>
        <MenubarContent><MenubarItem>Details</MenubarItem></MenubarContent>
      </MenubarMenu>
    </Menubar>
  );
}
`,
  probe: {
    text: "File",
  },
});
