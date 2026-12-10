import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    AlertDialog: {
      description: "Root for a modal confirmation dialog that requires a response.",
      guidance:
        "Place its trigger and content under this root; the root owns open state and focus behavior.",
    },
    AlertDialogContent: {
      description:
        "Modal alert-dialog panel with its overlay, portal, and close control; lays out an icon beside the title, description and body, and a footer below them.",
      guidance:
        "Place inside AlertDialog. It creates its own portal and overlay, so do not wrap it in another pair for the normal case. Put the actions in an AlertDialogFooter and any AlertDialogIcon as direct children of AlertDialogContent (inside Show or a component that returns them also counts); the icon goes beside the text and the footer below it. showCloseButton={false} omits the close control when the footer supplies the way out. When it closes, focus returns to the element that opened it.",
    },
    AlertDialogDescription: {
      description: "Accessible supporting text for an alert dialog.",
      guidance: "Place inside AlertDialogContent to describe the decision or consequence.",
    },
    AlertDialogFooter: {
      description: "Action row below a divider at the bottom of an alert dialog.",
      guidance:
        "Place as a direct child of AlertDialogContent with the decision's buttons, the cancel action first and the confirming action last.",
    },
    AlertDialogIcon: {
      description: "Round decorative icon shown beside the alert dialog's title.",
      guidance:
        'Place as a direct child of AlertDialogContent around one icon of about 20 px. variant="destructive" tints it for an irreversible action.',
    },
    AlertDialogOverlay: {
      description: "Backdrop part for a manually composed alert-dialog portal.",
      guidance:
        "Use inside AlertDialogPortal only for a custom composition; AlertDialogContent already renders an overlay.",
    },
    AlertDialogPortal: {
      description: "Portal target for manually composed alert-dialog layers.",
      guidance:
        "Use under AlertDialog only when composing lower-level overlay or content parts yourself.",
    },
    AlertDialogTitle: {
      description: "Accessible heading for an alert dialog.",
      guidance: "Place inside AlertDialogContent.",
    },
    AlertDialogTrigger: {
      description: "Control that opens its alert dialog.",
      guidance: "Place inside AlertDialog and supply the visible trigger content.",
    },
  },
  family: {
    id: "family/alert-dialog",
    title: "Alert Dialog",
    root: "AlertDialog",
    members: [
      {
        exportName: "AlertDialog",
      },
      {
        exportName: "AlertDialogTrigger",
        ancestors: ["AlertDialog"],
      },
      {
        exportName: "AlertDialogPortal",
        ancestors: ["AlertDialog"],
      },
      {
        exportName: "AlertDialogOverlay",
        ancestors: ["AlertDialog", "AlertDialogPortal"],
      },
      {
        exportName: "AlertDialogContent",
        ancestors: ["AlertDialog"],
      },
      {
        exportName: "AlertDialogTitle",
        ancestors: ["AlertDialog", "AlertDialogContent"],
      },
      {
        exportName: "AlertDialogDescription",
        ancestors: ["AlertDialog", "AlertDialogContent"],
      },
      {
        exportName: "AlertDialogIcon",
        ancestors: ["AlertDialog", "AlertDialogContent"],
      },
      {
        exportName: "AlertDialogFooter",
        ancestors: ["AlertDialog", "AlertDialogContent"],
      },
    ],
    description:
      "Modal decision prompt with trigger, layered content, icon, title, description, and footer parts.",
    guidance:
      "AlertDialog owns state. AlertDialogContent already creates its portal and overlay; the title, description, optional icon and the AlertDialogFooter with the actions belong inside content.",
    section: "Overlays and feedback",
    directoryOrder: 1,
    directoryNote: "modal notice or confirmation",
  },
  example: `import { createSignal } from "solid-js";
import { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, Button } from "karst/catalog";

export function AlertDialogExample() {
  const [open, setOpen] = createSignal(false);
  return (
    <AlertDialog open={open()} onOpenChange={setOpen}>
      <AlertDialogTrigger>Read notice</AlertDialogTrigger>
      <AlertDialogContent showCloseButton={false}>
        <AlertDialogTitle>Notice</AlertDialogTitle>
        <AlertDialogDescription>Review this information before continuing.</AlertDialogDescription>
        <AlertDialogFooter>
          <Button onClick={() => setOpen(false)}>Continue</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
`,
  probe: {
    text: "Read notice",
  },
});
