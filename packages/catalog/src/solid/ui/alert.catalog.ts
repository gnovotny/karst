import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Alert: {
      description:
        "Announced message surface (role alert) for feedback that must be read out when it appears, such as a failed action.",
      guidance:
        "For a static notice use Callout, which has the same look and is not announced. Use AlertTitle and AlertDescription as optional structured children; a leading svg icon sits at the start, centred. variant destructive is a red wash for a failure; default is a neutral card.",
    },
    AlertDescription: {
      description: "Supporting content region for an alert.",
      guidance: "Place inside Alert for the alert's detailed message.",
    },
    AlertTitle: {
      description: "Compact heading for an alert.",
      guidance: "Place near the start of Alert.",
    },
  },
  family: {
    id: "family/alert",
    title: "Alert",
    root: "Alert",
    members: [
      {
        exportName: "Alert",
      },
      {
        exportName: "AlertTitle",
        ancestors: ["Alert"],
      },
      {
        exportName: "AlertDescription",
        ancestors: ["Alert"],
      },
    ],
    description: "Inline alert surface with optional title and description regions.",
    guidance:
      "Alert is the container; AlertTitle and AlertDescription provide its structured message.",
    section: "Overlays and feedback",
    directoryOrder: 10,
  },
  example: `import { Alert, AlertTitle, AlertDescription } from "karst/catalog";

export function AlertExample() {
  return (
    <Alert>
      <AlertTitle>Connection restored</AlertTitle>
      <AlertDescription>You can continue editing.</AlertDescription>
    </Alert>
  );
}
`,
  probe: {
    text: "Connection restored",
  },
});
