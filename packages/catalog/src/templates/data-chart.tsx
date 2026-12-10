import { Show } from "solid-js";
import { BarChart, LineChart, PieChart, DonutChart } from "karst/catalog";
import { hole } from "karst/templates";

/**
 * Charts embedded labels and numeric datasets without a collection. Fill through Pi or MCP;
 * the classifier cannot author its JSON data. Bar and line support multiple datasets; pie and donut take one.
 */
export function DataChart() {
  const source = hole<{
    readonly labels: readonly string[];
    readonly datasets: readonly {
      readonly label: string;
      readonly data: readonly (number | null)[];
    }[];
  }>("data", {
    from: "chart-data",
    doc: "Chart data: { labels: string[], datasets: [{ label: string, data: (number | null)[] }] }. Each dataset matches the labels' length. At most 100 labels and 10 datasets; pie and donut require exactly one dataset.",
  });
  const data = () => ({
    labels: [...source.labels],
    datasets: source.datasets.map((dataset) => ({ label: dataset.label, data: [...dataset.data] })),
  });
  const title = hole<string>("title", {
    required: false,
    doc: "Optional heading above the chart.",
  });
  const charts = {
    bar: () => <BarChart data={data()} />,
    line: () => <LineChart data={data()} />,
    pie: () => <PieChart data={data()} />,
    donut: () => <DonutChart data={data()} />,
  };
  return (
    <section class="grid gap-2">
      <Show when={title}>
        <h2 class="text-sm font-medium">{title}</h2>
      </Show>
      <div class="h-80">
        {charts[
          hole<"bar" | "line" | "pie" | "donut">("kind", {
            doc: "Chart presentation: bar, line, pie or donut.",
          })
        ]()}
      </div>
    </section>
  );
}
