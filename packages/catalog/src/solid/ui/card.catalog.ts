import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Card: {
      description: "Bordered surface for grouped content.",
      guidance: "Compose header, content, and footer parts as needed.",
    },
    CardContent: {
      description: "Main body region of a card.",
      guidance: "Place inside Card, normally after CardHeader.",
    },
    CardDescription: {
      description: "Supporting text for a card heading.",
      guidance: "Place inside CardHeader below CardTitle.",
    },
    CardFooter: {
      description: "Footer region for card actions or summary content.",
      guidance: "Place as the final region inside Card.",
    },
    CardHeader: {
      description: "Header region for a card title and description.",
      guidance: "Place at the start of Card and compose CardTitle and CardDescription within it.",
    },
    CardTitle: {
      description: "Heading for a card.",
      guidance: "Place inside CardHeader.",
    },
  },
  family: {
    id: "family/card",
    title: "Card",
    root: "Card",
    members: [
      {
        exportName: "Card",
      },
      {
        exportName: "CardHeader",
        ancestors: ["Card"],
      },
      {
        exportName: "CardTitle",
        ancestors: ["Card", "CardHeader"],
      },
      {
        exportName: "CardDescription",
        ancestors: ["Card", "CardHeader"],
      },
      {
        exportName: "CardContent",
        ancestors: ["Card"],
      },
      {
        exportName: "CardFooter",
        ancestors: ["Card"],
      },
    ],
    description: "Grouped surface with header, title, description, body, and footer regions.",
    guidance:
      "Card contains optional CardHeader, CardContent, and CardFooter regions; title and description normally live in the header.",
    section: "Layout and navigation",
    directoryOrder: 0,
  },
  example: `import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "karst/catalog";

export function CardExample() {
  return (
    <Card>
      <CardHeader><CardTitle>Overview</CardTitle><CardDescription>Current activity</CardDescription></CardHeader>
      <CardContent>No activity yet.</CardContent>
    </Card>
  );
}
`,
  probe: {
    text: "Overview",
  },
});
