import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    CategoryBar: {
      description: "One bar split into colored segments sized by value, with a percentage legend.",
      guidance:
        "Pass segments, each { label, value, color? }. A segment's width is its value's share of the total, and the legend under the bar lists each label with its percentage to one decimal. A segment without color takes the tag palette hue of its position in segments (blue, green, amber, purple, teal, orange, pink, red, gray, then the hues again); color takes one of those hue names. A negative or non-finite value counts as zero; a zero segment leaves the bar but stays in the legend at 0%, a small nonzero share keeps a minimum width so it stays visible, and when every value is zero the bar is empty and every percentage is 0%. The bar is plain CSS: no Chart.js canvas and no axes.",
      relatedExports: ["Badge", "Statistic", "BarList"],
    },
  },
  family: {
    id: "family/category-bar",
    title: "Category Bar",
    root: "CategoryBar",
    members: [{ exportName: "CategoryBar" }],
    description: "A bar showing how a total divides across categories.",
    guidance:
      "CategoryBar renders the segments and a legend with percentages. Grouping rows into categories belongs to its caller.",
    section: "Data display",
    directoryOrder: 5,
  },
  example: `import { CategoryBar } from "karst/catalog";

export function CategoryBarExample() {
  return <CategoryBar segments={[{ label: "Open", value: 12 }, { label: "In review", value: 6 }, { label: "Closed", value: 22 }]} />;
}
`,
  probe: { text: "In review" },
});
