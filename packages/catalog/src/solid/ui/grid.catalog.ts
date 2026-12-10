import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Col: {
      description: "Responsive column-span part for the catalog grid.",
      guidance: "Place inside Grid and select spans for the required breakpoints.",
    },
    Grid: {
      description: "Responsive column-grid layout root.",
      guidance: "Place Col children inside; the grid defaults to one column.",
    },
  },
  family: {
    id: "family/grid",
    title: "Grid",
    root: "Grid",
    members: [
      {
        exportName: "Grid",
      },
      {
        exportName: "Col",
        ancestors: ["Grid"],
      },
    ],
    description: "Responsive grid composed from a column container and span-aware column parts.",
    guidance:
      "Grid establishes the column count; place Col children inside and select their spans independently at each breakpoint.",
    section: "Layout and navigation",
    directoryOrder: 2,
  },
  example: `import { Grid, Col } from "karst/catalog";

export function GridExample() {
  return (
    <Grid cols={1} colsMd={2} class="gap-4">
      <Col span={1}>First column</Col><Col span={1}>Second column</Col>
    </Grid>
  );
}
`,
  probe: {
    text: "First column",
  },
});
