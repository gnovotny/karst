import { createMemo } from "solid-js";
import { BarChart, DonutChart, PieChart, type RecordColors } from "karst/catalog";
import { dateBucketKeys } from "karst/catalog/logic";
import type { CollectionName } from "karst/db";
import { hole } from "karst/templates";

/** Counts DataSource rows or aggregates numeric values by enum, boolean or date. */
export function RowsChart() {
  const field = hole<string>("groupField", {
    kind: "field-path",
    of: "collection",
    filter: "groupable",
    doc: "The enum, boolean or date field whose values become chart groups.",
  });
  // Each cast below keeps its declared type: a fill prints a literal or `undefined`, which would narrow it.
  const groupOrder = hole<readonly string[]>("groupOrder", {
    of: "groupField",
    from: "group-order",
    required: false,
    doc: "Enum chart groups follow this schema order; booleans are true then false and null is last.",
  }) as readonly string[] | undefined;
  const valueField = hole<string>("valueField", {
    kind: "field-path",
    of: "collection",
    filter: "number",
    required: false,
    doc: "Numeric values to aggregate. Omit to count records.",
  });
  const aggregate = (hole<"sum" | "average" | "min" | "max">("aggregate", {
    of: "valueField",
    from: "number-aggregate",
    required: false,
    doc: "Numeric aggregate. Defaults to sum when valueField is filled. Pie and donut require sum.",
  }) ?? "sum") as "sum" | "average" | "min" | "max";
  const bucket = (hole<"day" | "week" | "month">("bucket", {
    of: "groupField",
    from: "date-bucket",
    doc: "A date field's bucket in the viewer's time zone: day, week (starting Monday) or month. Defaults to day.",
  }) ?? "day") as "day" | "week" | "month";
  // The viewer's zone; UTC when the engine refuses the zone it reports (`Etc/Unknown`, or none).
  const local = dateBucketKeys(Intl.DateTimeFormat().resolvedOptions().timeZone, bucket);
  const keys = local.ok ? local : dateBucketKeys("UTC", bucket);
  // An enum field's groups take its value colors; the null group is gray.
  const fieldColors: RecordColors | undefined = hole<
    readonly {
      readonly key: string;
      readonly value: string;
      readonly color:
        | "blue"
        | "green"
        | "amber"
        | "purple"
        | "teal"
        | "orange"
        | "pink"
        | "red"
        | "gray";
    }[]
  >("colors", {
    of: "collection",
    from: "field-colors",
    required: false,
    doc: "Each enum value's palette color as { key, value, color }, filled from the schema.",
  });
  const hues = fieldColors?.filter((entry) => entry.key === field) ?? [];
  const groups = createMemo(() => {
    const list =
      hole<() => readonly Readonly<Record<string, unknown>>[] | undefined>("rows", {
        kind: "scope-binding",
        doc: "The enclosing DataSource's rows accessor. If DataSource's limit is filled, only those rows are counted.",
      })() ?? [];
    const add = (
      group: { count: number; size: number; sum: number; min: number | null; max: number | null },
      row: Readonly<Record<string, unknown>>,
    ) => {
      group.count += 1;
      const value = valueField === undefined ? null : row[valueField];
      if (typeof value !== "number") return;
      group.size += 1;
      group.sum += value;
      group.min = group.min === null ? value : Math.min(group.min, value);
      group.max = group.max === null ? value : Math.max(group.max, value);
    };
    const result = (group: {
      count: number;
      size: number;
      sum: number;
      min: number | null;
      max: number | null;
    }) =>
      valueField === undefined
        ? group.count
        : aggregate === "sum"
          ? group.sum
          : aggregate === "average"
            ? group.size === 0
              ? null
              : group.sum / group.size
            : aggregate === "min"
              ? group.min
              : group.max;
    if (!list.some((row) => row[field] instanceof Date)) {
      return list
        .reduce<
          {
            value: unknown;
            label: string;
            count: number;
            size: number;
            sum: number;
            min: number | null;
            max: number | null;
          }[]
        >((groups, row) => {
          const value = row[field] ?? null;
          const label =
            value === null || value === undefined
              ? "(null)"
              : typeof value === "boolean"
                ? value
                  ? "Yes"
                  : "No"
                : String(value);
          let group = groups.find((item) => item.value === value);
          if (group === undefined) {
            group = { value, label, count: 0, size: 0, sum: 0, min: null, max: null };
            groups.push(group);
          }
          add(group, row as Readonly<Record<string, unknown>>);
          return groups;
        }, [])
        .sort((left, right) => {
          if (left.value === null || right.value === null)
            return left.value === right.value ? 0 : left.value === null ? 1 : -1;
          if (typeof left.value === "boolean" && typeof right.value === "boolean")
            return Number(right.value) - Number(left.value);
          const position = (label: string) =>
            groupOrder === undefined ? 0 : groupOrder.indexOf(label);
          return (
            position(left.label) - position(right.label) ||
            (left.label < right.label ? -1 : left.label > right.label ? 1 : 0)
          );
        })
        .map((group) => ({
          label: group.label,
          count: result(group),
          color:
            hues.length === 0
              ? undefined
              : group.value === null
                ? "gray"
                : (hues.find((entry) => entry.value === group.value)?.color ?? "gray"),
        }));
    }
    return list
      .reduce<
        {
          label: string;
          count: number;
          size: number;
          sum: number;
          min: number | null;
          max: number | null;
        }[]
      >((groups, row) => {
        // "UTC" is always accepted: the second branch narrows the type only.
        const label = keys.ok ? keys.key(row[field]) : "(null)";
        let group = groups.find((item) => item.label === label);
        if (group === undefined) {
          group = { label, count: 0, size: 0, sum: 0, min: null, max: null };
          groups.push(group);
        }
        add(group, row as Readonly<Record<string, unknown>>);
        return groups;
      }, [])
      .map((group) => ({ label: group.label, count: result(group), color: undefined }))
      .sort((left, right) =>
        left.label === right.label
          ? 0
          : left.label === "(null)"
            ? 1
            : right.label === "(null)"
              ? -1
              : left.label < right.label
                ? -1
                : 1,
      );
  });
  const data = () => ({
    labels: groups().map((group) => group.label),
    datasets: [
      {
        label: hole<string>("label", { doc: "The chart's dataset label." }),
        data: groups().map((group) => group.count),
      },
    ],
  });
  // An enum field's groups carry its value colors.
  const colors = () =>
    groups().every((group) => group.color !== undefined)
      ? groups().map((group) => group.color!)
      : undefined;
  const charts = {
    bar: () => <BarChart data={data()} colors={colors()} />,
    donut: () => <DonutChart data={data()} colors={colors()} />,
    pie: () => <PieChart data={data()} colors={colors()} />,
  };
  return (
    <div
      class="h-80"
      data-collection={hole<CollectionName>("collection", {
        doc: "The collection provided by DataSource for field specialization.",
      })}
    >
      {charts[
        hole<"bar" | "donut" | "pie">("kind", { doc: "Chart presentation: bar, donut or pie." })
      ]()}
    </div>
  );
}
