import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Progress: {
      description: "Linear progress root with a built-in track and fill.",
      guidance:
        "Place optional ProgressLabel and ProgressValueLabel children in the root; the track and fill render automatically.",
    },
    ProgressLabel: {
      description: "Accessible label for a linear progress indicator.",
      guidance: "Place inside Progress before the automatically rendered track.",
    },
    ProgressValueLabel: {
      description: "Formatted current-value label for a linear progress indicator.",
      guidance: "Place inside Progress; value formatting comes from the generated TypeScript API.",
    },
  },
  family: {
    id: "family/progress",
    title: "Progress",
    root: "Progress",
    members: [
      {
        exportName: "Progress",
      },
      {
        exportName: "ProgressLabel",
        ancestors: ["Progress"],
      },
      {
        exportName: "ProgressValueLabel",
        ancestors: ["Progress"],
      },
    ],
    description:
      "Linear progress indicator with optional accessible and visible labels plus a built-in track and fill.",
    guidance:
      "Progress owns value state and renders a thin track and fill internally; ProgressLabel and ProgressValueLabel are optional direct children. For work with no measurable end, pass indeterminate instead of a value: a short fill travels the track. Without a ProgressLabel, name it with aria-label.",
    section: "Data display",
    directoryOrder: 4,
  },
  example: `import { Progress, ProgressLabel, ProgressValueLabel } from "karst/catalog";

export function ProgressExample() {
  return (
    <Progress value={60}>
      <ProgressLabel>Upload</ProgressLabel><ProgressValueLabel />
    </Progress>
  );
}
`,
  probe: {
    text: "Upload",
  },
});
