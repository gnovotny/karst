import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Toast: {
      description: "One transient notification item within the toaster host.",
      guidance:
        "Usually create items through showToast or showToastPromise; direct composition places a div holding ToastTitle and ToastDescription, then ToastClose, inside Toast. Every variant is the same neutral card; success, warning, error and destructive add a status icon before the text.",
    },
    ToastClose: {
      description: "Control that dismisses its toast item.",
      guidance: "Place inside Toast.",
    },
    ToastDescription: {
      description: "Supporting text for a toast item.",
      guidance: "Place inside Toast below or beside ToastTitle.",
    },
    ToastTitle: {
      description: "Heading for a toast item.",
      guidance: "Place inside Toast.",
    },
    Toaster: {
      description: "Portalled live-region and list host for catalog toast items.",
      guidance:
        "Render once near the application root before using showToast or showToastPromise. A program does not render one: its host mounts a Toaster. While one Toaster is mounted, others render nothing. Toasts appear at the bottom end, newest in front with the others stacked behind it; the stack spreads into a list while the pointer or focus is on it. Up to six show at once, each for 6 seconds unless its duration says otherwise.",
    },
  },
  family: {
    id: "family/toast",
    title: "Toast",
    root: "Toaster",
    members: [
      {
        exportName: "Toaster",
      },
      {
        exportName: "Toast",
        ancestors: ["Toaster"],
      },
      {
        exportName: "ToastTitle",
        ancestors: ["Toaster", "Toast"],
      },
      {
        exportName: "ToastDescription",
        ancestors: ["Toaster", "Toast"],
      },
      {
        exportName: "ToastClose",
        ancestors: ["Toaster", "Toast"],
      },
    ],
    description:
      "Application notification system with one live-region host, transient toast items, item text, close controls, and imperative entrances.",
    guidance:
      "Render Toaster once; a program's host already renders it. Toast is an individual hosted item containing title, description, and close parts; showToast and showToastPromise are the ordinary creation entrances.",
    section: "Overlays and feedback",
    directoryOrder: 12,
  },
  example: `import { Button, Toaster, showToast } from "karst/catalog";

export function ToastExample() {
  return (
    <div>
      <Button onClick={() => showToast({ title: "Reminder", description: "Review your draft." })}>Show reminder</Button>
      <Toaster />
    </div>
  );
}
`,
  probe: {
    text: "Show reminder",
  },
});
