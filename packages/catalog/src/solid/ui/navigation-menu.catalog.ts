import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    NavigationMenu: {
      description: "Root for a responsive site-navigation menu with a shared viewport.",
      guidance:
        "Place NavigationMenuItem children inside. The root already appends NavigationMenuViewport, so do not add a second viewport in the ordinary composition.",
    },
    NavigationMenuContent: {
      description: "Portalled content panel for one navigation-menu item.",
      guidance:
        "Place inside NavigationMenuItem alongside NavigationMenuTrigger; its portal targets the root viewport. Give it a width class such as w-80.",
    },
    NavigationMenuDescription: {
      description: "Accessible supporting text for a complex navigation-menu link.",
      guidance: "Place inside NavigationMenuLink below or beside NavigationMenuLabel.",
    },
    NavigationMenuIcon: {
      description: "Disclosure icon for a navigation-menu trigger.",
      guidance:
        "Place inside NavigationMenuTrigger; it rotates with expanded state and orientation.",
    },
    NavigationMenuItem: {
      description: "State scope for one top-level navigation menu item.",
      guidance:
        "Place inside NavigationMenu and compose a trigger with content, or navigable item content as required.",
    },
    NavigationMenuLabel: {
      description: "Accessible label for a complex navigation-menu link.",
      guidance: "Place inside NavigationMenuLink.",
    },
    NavigationMenuLink: {
      description: "Navigable item within navigation-menu content.",
      guidance:
        "Place inside NavigationMenuContent. Nest NavigationMenuLabel and NavigationMenuDescription when the link needs a title and a line of supporting text.",
    },
    NavigationMenuTrigger: {
      description: "Top-level control that opens navigation-menu content.",
      guidance:
        "Place inside NavigationMenuItem alongside NavigationMenuContent; add NavigationMenuIcon when a disclosure affordance is needed.",
    },
    NavigationMenuViewport: {
      description: "Shared positioned viewport that receives portalled navigation-menu content.",
      guidance:
        "NavigationMenu renders this part automatically; use the export only for a deliberately replaced root composition.",
    },
  },
  family: {
    id: "family/navigation-menu",
    title: "Navigation Menu",
    root: "NavigationMenu",
    members: [
      {
        exportName: "NavigationMenu",
      },
      {
        exportName: "NavigationMenuItem",
        ancestors: ["NavigationMenu"],
      },
      {
        exportName: "NavigationMenuTrigger",
        ancestors: ["NavigationMenu", "NavigationMenuItem"],
      },
      {
        exportName: "NavigationMenuIcon",
        ancestors: ["NavigationMenu", "NavigationMenuItem", "NavigationMenuTrigger"],
      },
      {
        exportName: "NavigationMenuContent",
        ancestors: ["NavigationMenu", "NavigationMenuItem"],
      },
      {
        exportName: "NavigationMenuLink",
        ancestors: ["NavigationMenu", "NavigationMenuItem", "NavigationMenuContent"],
      },
      {
        exportName: "NavigationMenuLabel",
        ancestors: [
          "NavigationMenu",
          "NavigationMenuItem",
          "NavigationMenuContent",
          "NavigationMenuLink",
        ],
      },
      {
        exportName: "NavigationMenuDescription",
        ancestors: [
          "NavigationMenu",
          "NavigationMenuItem",
          "NavigationMenuContent",
          "NavigationMenuLink",
        ],
      },
      {
        exportName: "NavigationMenuViewport",
        ancestors: ["NavigationMenu"],
      },
    ],
    description:
      "Site-navigation system with item scopes, triggers, portalled content, complex links, and one shared viewport.",
    guidance:
      "NavigationMenu owns the viewport. NavigationMenuItem pairs trigger and content; NavigationMenuLink owns its optional accessible label and description.",
    section: "Layout and navigation",
    directoryOrder: 11,
  },
  example: `import { NavigationMenu, NavigationMenuItem, NavigationMenuTrigger, NavigationMenuContent, NavigationMenuLink } from "karst/catalog";

export function NavigationMenuExample() {
  return (
    <NavigationMenu>
      <NavigationMenuItem><NavigationMenuTrigger>Explore</NavigationMenuTrigger>
        <NavigationMenuContent><NavigationMenuLink href="/">Home</NavigationMenuLink></NavigationMenuContent>
      </NavigationMenuItem>
    </NavigationMenu>
  );
}
`,
  probe: {
    text: "Explore",
  },
});
