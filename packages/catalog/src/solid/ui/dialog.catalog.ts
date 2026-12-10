import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Dialog: {
      description: "Root for a modal dialog and its open state.",
      guidance: "Compose DialogTrigger and DialogContent under this root.",
    },
    DialogContent: {
      description: "Scrollable modal dialog panel with portal, overlay, and close control.",
      guidance:
        "Place inside Dialog; the component creates its layering parts internally. showCloseButton={false} omits the close control when the content supplies its own way out. When it closes, focus returns to the element that opened it, also when the dialog has no DialogTrigger.",
    },
    DialogDescription: {
      description: "Accessible supporting text for a dialog.",
      guidance: "Place inside DialogContent, commonly in DialogHeader.",
    },
    DialogFooter: {
      description: "Layout region for dialog actions.",
      guidance: "Place near the end of DialogContent.",
    },
    DialogHeader: {
      description: "Layout region for dialog title and description.",
      guidance: "Place near the start of DialogContent and nest DialogTitle and DialogDescription.",
    },
    DialogTitle: {
      description: "Accessible heading for a dialog.",
      guidance: "Place inside DialogContent, commonly in DialogHeader.",
    },
    DialogTrigger: {
      description: "Control that opens its dialog.",
      guidance: "Place inside Dialog and supply the visible trigger content.",
    },
  },
  family: {
    id: "family/dialog",
    title: "Dialog",
    root: "Dialog",
    members: [
      {
        exportName: "Dialog",
      },
      {
        exportName: "DialogTrigger",
        ancestors: ["Dialog"],
      },
      {
        exportName: "DialogContent",
        ancestors: ["Dialog"],
      },
      {
        exportName: "DialogHeader",
        ancestors: ["Dialog", "DialogContent"],
      },
      {
        exportName: "DialogTitle",
        ancestors: ["Dialog", "DialogContent"],
      },
      {
        exportName: "DialogDescription",
        ancestors: ["Dialog", "DialogContent"],
      },
      {
        exportName: "DialogFooter",
        ancestors: ["Dialog", "DialogContent"],
      },
    ],
    description: "Modal dialog composed from a root, trigger, content, and structured regions.",
    guidance:
      "Dialog owns open state. DialogContent supplies portal, overlay, and close control; optional header and footer arrange the title, description, and actions.",
    section: "Overlays and feedback",
    directoryOrder: 0,
  },
  example: `import { Button, Dialog, DialogTrigger, DialogContent, DialogTitle, DialogDescription } from "karst/catalog";

export function DialogExample() {
  return (
    <Dialog>
      <DialogTrigger as={Button}>Open details</DialogTrigger>
      <DialogContent>
        <DialogTitle>Details</DialogTitle>
        <DialogDescription>Additional information.</DialogDescription>
      </DialogContent>
    </Dialog>
  );
}
`,
  probe: {
    text: "Open details",
  },
});
