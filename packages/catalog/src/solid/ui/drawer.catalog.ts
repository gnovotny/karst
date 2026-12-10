import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Drawer: {
      description: "Root for a modal panel that enters from the bottom edge.",
      guidance:
        "Compose trigger and content under this root; the root owns open state and focus behavior.",
    },
    DrawerClose: {
      description: "Control that closes its drawer.",
      guidance: "Place inside DrawerContent, usually around an action button.",
    },
    DrawerContent: {
      description: "Bottom drawer panel with portal, overlay, drag handle, and layered backdrop.",
      guidance:
        "Place inside Drawer. It renders its own portal and overlay for the normal composition.",
    },
    DrawerDescription: {
      description: "Accessible supporting text for a drawer.",
      guidance: "Place inside DrawerContent, commonly in DrawerHeader.",
    },
    DrawerFooter: {
      description: "Layout region for drawer actions.",
      guidance: "Place near the end of DrawerContent.",
    },
    DrawerHeader: {
      description: "Layout region for drawer title and description.",
      guidance: "Place near the start of DrawerContent.",
    },
    DrawerOverlay: {
      description: "Backdrop part for a manually composed drawer portal.",
      guidance:
        "Use inside DrawerPortal only for custom composition; DrawerContent already renders an overlay.",
    },
    DrawerPortal: {
      description: "Portal primitive for manually composed drawer layers.",
      guidance:
        "Use under Drawer only when composing lower-level overlay or content parts yourself.",
    },
    DrawerTitle: {
      description: "Accessible heading for a drawer.",
      guidance: "Place inside DrawerContent, commonly in DrawerHeader.",
    },
    DrawerTrigger: {
      description: "Control that opens its drawer.",
      guidance: "Place inside Drawer and supply the visible trigger content.",
    },
  },
  family: {
    id: "family/drawer",
    title: "Drawer",
    root: "Drawer",
    members: [
      {
        exportName: "Drawer",
      },
      {
        exportName: "DrawerTrigger",
        ancestors: ["Drawer"],
      },
      {
        exportName: "DrawerPortal",
        ancestors: ["Drawer"],
      },
      {
        exportName: "DrawerOverlay",
        ancestors: ["Drawer", "DrawerPortal"],
      },
      {
        exportName: "DrawerContent",
        ancestors: ["Drawer"],
      },
      {
        exportName: "DrawerClose",
        ancestors: ["Drawer", "DrawerContent"],
      },
      {
        exportName: "DrawerHeader",
        ancestors: ["Drawer", "DrawerContent"],
      },
      {
        exportName: "DrawerTitle",
        ancestors: ["Drawer", "DrawerContent"],
      },
      {
        exportName: "DrawerDescription",
        ancestors: ["Drawer", "DrawerContent"],
      },
      {
        exportName: "DrawerFooter",
        ancestors: ["Drawer", "DrawerContent"],
      },
    ],
    description:
      "Bottom-edge modal panel with trigger, layered content, close control, and structured regions.",
    guidance:
      "Drawer owns open state. DrawerContent already creates portal and overlay; optional header and footer arrange text and actions.",
    section: "Overlays and feedback",
    directoryOrder: 4,
    directoryNote: "draggable overlay panel",
  },
  example: `import { Drawer, DrawerTrigger, DrawerContent, DrawerTitle, DrawerDescription, DrawerClose } from "karst/catalog";

export function DrawerExample() {
  return (
    <Drawer>
      <DrawerTrigger>Open details</DrawerTrigger>
      <DrawerContent>
        <DrawerTitle>Details</DrawerTitle><DrawerDescription>Additional information.</DrawerDescription>
        <DrawerClose>Close</DrawerClose>
      </DrawerContent>
    </Drawer>
  );
}
`,
  probe: {
    text: "Open details",
  },
});
