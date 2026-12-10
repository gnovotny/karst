import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Sheet: {
      description: "Root for a modal panel that enters from a selected viewport edge.",
      guidance:
        "Compose SheetTrigger and SheetContent under this root; the root owns dialog state and focus behavior.",
    },
    SheetClose: {
      description: "Control that closes its sheet.",
      guidance: "Place inside SheetContent around a visible action control.",
    },
    SheetContent: {
      description: "Edge-positioned sheet panel with portal, overlay, and close control.",
      guidance:
        "Place inside Sheet. It creates its layering parts internally and defaults to the right edge.",
    },
    SheetDescription: {
      description: "Accessible supporting text for a sheet.",
      guidance: "Place inside SheetContent, commonly in SheetHeader.",
    },
    SheetFooter: {
      description: "Layout region for sheet actions.",
      guidance: "Place near the end of SheetContent.",
    },
    SheetHeader: {
      description: "Layout region for sheet title and description.",
      guidance: "Place near the start of SheetContent.",
    },
    SheetTitle: {
      description: "Accessible heading for a sheet.",
      guidance: "Place inside SheetContent, commonly in SheetHeader.",
    },
    SheetTrigger: {
      description: "Control that opens its sheet.",
      guidance: "Place inside Sheet around the visible trigger content.",
    },
  },
  family: {
    id: "family/sheet",
    title: "Sheet",
    root: "Sheet",
    members: [
      {
        exportName: "Sheet",
      },
      {
        exportName: "SheetTrigger",
        ancestors: ["Sheet"],
      },
      {
        exportName: "SheetContent",
        ancestors: ["Sheet"],
      },
      {
        exportName: "SheetClose",
        ancestors: ["Sheet", "SheetContent"],
      },
      {
        exportName: "SheetHeader",
        ancestors: ["Sheet", "SheetContent"],
      },
      {
        exportName: "SheetTitle",
        ancestors: ["Sheet", "SheetContent"],
      },
      {
        exportName: "SheetDescription",
        ancestors: ["Sheet", "SheetContent"],
      },
      {
        exportName: "SheetFooter",
        ancestors: ["Sheet", "SheetContent"],
      },
    ],
    description:
      "Edge-positioned modal panel with trigger, layered content, close control, and structured regions.",
    guidance:
      "Sheet owns dialog state. SheetContent creates portal, overlay, and close affordance; optional header and footer arrange title, description, and actions.",
    section: "Overlays and feedback",
    directoryOrder: 3,
    directoryNote: "edge-mounted dialog panel",
  },
  example: `import { Sheet, SheetTrigger, SheetContent, SheetTitle, SheetDescription } from "karst/catalog";

export function SheetExample() {
  return (
    <Sheet>
      <SheetTrigger>Open details</SheetTrigger>
      <SheetContent position="right"><SheetTitle>Details</SheetTitle><SheetDescription>Additional information.</SheetDescription></SheetContent>
    </Sheet>
  );
}
`,
  probe: {
    text: "Open details",
  },
});
