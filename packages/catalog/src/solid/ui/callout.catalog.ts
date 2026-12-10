import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Callout: {
      description: "Static notice surface with a neutral or status tone.",
      guidance:
        "Use for a notice that is part of the page; a message that must be announced when it appears is an Alert, which has the same look. Compose optional CalloutTitle and CalloutContent children; a leading svg icon sits at the start, centred. variant default is a neutral card; success, warning and error wash it in their colour.",
    },
    CalloutContent: {
      description: "Body region for a callout.",
      guidance: "Place inside Callout after an optional title.",
    },
    CalloutTitle: {
      description: "Heading for a callout.",
      guidance: "Place near the start of Callout.",
    },
  },
  family: {
    id: "family/callout",
    title: "Callout",
    root: "Callout",
    members: [
      {
        exportName: "Callout",
      },
      {
        exportName: "CalloutTitle",
        ancestors: ["Callout"],
      },
      {
        exportName: "CalloutContent",
        ancestors: ["Callout"],
      },
    ],
    description: "Emphasized message surface with title and content regions.",
    guidance: "Callout is the container; CalloutTitle and CalloutContent provide its structure.",
    section: "Overlays and feedback",
    directoryOrder: 11,
  },
  example: `import { Callout, CalloutTitle, CalloutContent } from "karst/catalog";

export function CalloutExample() {
  return (
    <Callout>
      <CalloutTitle>Tip</CalloutTitle>
      <CalloutContent>Choose a row to see its details.</CalloutContent>
    </Callout>
  );
}
`,
  probe: {
    text: "Tip",
  },
});
