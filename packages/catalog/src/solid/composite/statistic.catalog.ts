import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Statistic: {
      description: "A labeled statistic with an optional description and change.",
      guidance:
        "Pass label and value, and optionally description, delta, deltaFormat, invert and card. Format numeric values before passing them when a locale, currency or unit matters. delta is a number, the change since the previous period: it shows an arrow in its direction (positive up, negative down, zero flat) with its absolute value, and announces the change to screen readers. deltaFormat percent (the default) reads delta as a fraction, so 0.124 shows 12.4%; number shows the plain number rounded to at most two decimals. An increase is green and a decrease red; invert swaps them for values where down is good, such as cost, churn or error rate, and the arrow still points the real way. A delta that rounds to 0 at the shown precision reads as no change, and one that is not a finite number shows no trend. Without card the statistic has no frame; card draws a bordered card around it. Use several Statistics in a grid for a dashboard summary.",
      relatedExports: ["Card", "BadgeDelta", "CategoryBar"],
    },
  },
  family: {
    id: "family/statistic",
    title: "Statistic",
    root: "Statistic",
    members: [{ exportName: "Statistic" }],
    description: "One labeled statistic with an optional change.",
    guidance:
      "Statistic renders a label, a value, an optional description and an optional change. Data loading and formatting belong to its caller.",
    section: "Data display",
    directoryOrder: 4,
  },
  example: `import { Statistic } from "karst/catalog";

export function StatisticExample() {
  return <Statistic card label="Active projects" value="24" description="Across all teams" delta={0.124} />;
}
`,
  probe: { text: "Active projects" },
});
