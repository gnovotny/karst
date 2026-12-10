import { createMemo, Errored, Loading } from "solid-js";
import { query } from "@solidjs/router";
import {
  BarChart,
  DonutChart,
  ErrorState,
  LoadingState,
  PieChart,
  type RecordColors,
} from "karst/catalog";
import { dateBucketKeys } from "karst/catalog/logic";
import { type CollectionName, type Where, find } from "karst/db";
import { currentUser } from "karst/auth";
import { withLiveRefresh } from "karst/reactive-data";
import { hole, instanceKey, optionalMember } from "karst/templates";

/** Counts records or aggregates a numeric field by enum, boolean or date, including a separate null group. */
export function CollectionChart() {
  const load = withLiveRefresh(
    query(async (timeZone: string) => {
      "use server";
      const owner = hole<string>("ownerField", {
        kind: "field-path",
        of: "collection",
        filter: "text",
        required: false,
        doc: "Shows only the current user's records, matched on this text field (\"my rows\"); signed out or auth off shows every record. A view filter, not a boundary: the collection's access rule decides who may read a record.",
      });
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
      // timeZone crosses from the client: an unknown zone refuses before the user or a row is read.
      const keys = dateBucketKeys(timeZone, bucket);
      if (!keys.ok) return keys;
      const user = owner === undefined ? null : currentUser();
      const rows = await find({
        collection: hole<CollectionName>("collection", {
          doc: "The collection whose records are counted.",
        }),
        where: {
          and: [
            hole<Where<CollectionName>>("where", {
              of: "collection",
              from: "where",
              required: false,
              doc: "Fixed server filter. A date field also takes { days: { from?, to? } }, whole UTC days from today, or { months: { from?, to? } }, whole UTC calendar months from this one: both ends inclusive, an omitted end open ({ days: { from: -6 } } is the last seven days including today, { months: { from: 0, to: 0 } } this month, { months: { from: -1, to: -1 } } last month). Defaults to every record.",
            }) ?? {},
            owner === undefined || user === null ? {} : { [owner]: { equals: user.id } },
          ],
        } as unknown as Parameters<typeof find>[0]["where"],
        select: {
          [field]: true,
          ...(valueField === undefined ? {} : { [valueField]: true }),
        } as unknown as Parameters<typeof find>[0]["select"],
        limit: null,
      });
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
      if (!rows.some((row) => (row as Readonly<Record<string, unknown>>)[field] instanceof Date)) {
        const groups: {
          value: unknown;
          label: string;
          count: number;
          size: number;
          sum: number;
          min: number | null;
          max: number | null;
        }[] = [];
        for (const row of rows) {
          const value = (row as Readonly<Record<string, unknown>>)[field] ?? null;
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
        }
        groups.sort((left, right) => {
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
        });
        return groups.map((group) => ({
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
      const buckets: {
        label: string;
        count: number;
        size: number;
        sum: number;
        min: number | null;
        max: number | null;
      }[] = [];
      for (const row of rows) {
        const label = keys.key((row as Readonly<Record<string, unknown>>)[field]);
        let bucket = buckets.find((item) => item.label === label);
        if (bucket === undefined) {
          bucket = { label, count: 0, size: 0, sum: 0, min: null, max: null };
          buckets.push(bucket);
        }
        add(bucket, row as Readonly<Record<string, unknown>>);
      }
      buckets.sort((left, right) =>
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
      return buckets.map((bucket) => ({
        label: bucket.label,
        count: result(bucket),
        color: undefined,
      }));
    }, instanceKey()),
  );
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const result = createMemo(async () => await load(timeZone));
  const refusal = () => {
    const value = result();
    return Array.isArray(value) ? undefined : value;
  };
  // The groups' labels and values; an enum field's groups each carry a value color.
  const chart = () => {
    const value = result();
    const labels: string[] = [];
    const counts: (number | null)[] = [];
    const colors: RecordColors[number]["color"][] = [];
    for (const group of Array.isArray(value) ? value : []) {
      labels.push(group.label);
      counts.push(group.count);
      if (group.color !== undefined) colors.push(group.color);
    }
    return {
      data: {
        labels,
        datasets: [
          { label: hole<string>("label", { doc: "The chart's dataset label." }), data: counts },
        ],
      },
      colors: colors.length === labels.length ? colors : undefined,
    };
  };
  const charts = {
    bar: () => (
      <BarChart
        data={chart().data}
        colors={chart().colors}
        valueLabels={optionalMember(
          hole<boolean>("valueLabels", {
            required: false,
            doc: "True shows each bar's value as text above it, such as each category's total. Bar charts only. Defaults to false.",
          }),
          true,
        )}
      />
    ),
    donut: () => <DonutChart data={chart().data} colors={chart().colors} />,
    pie: () => <PieChart data={chart().data} colors={chart().colors} />,
  };
  return (
    <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
      <Loading fallback={<LoadingState shape="cards" label="Loading chart..." />}>
        {refusal() === undefined ? (
          <div class="h-80">
            {charts[
              hole<"bar" | "donut" | "pie">("kind", {
                doc: "Chart presentation: bar, donut or pie.",
              })
            ]()}
          </div>
        ) : (
          // A refusal no retry changes, such as a time zone the server does not know: no code.
          <ErrorState error={refusal()} />
        )}
      </Loading>
    </Errored>
  );
}
