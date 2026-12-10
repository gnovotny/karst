import { useSearchParams } from "@solidjs/router";
import { DataTable } from "karst/catalog";
import type { CollectionName } from "karst/db";
import { hole } from "karst/templates";

/** A table over DataSource's rows, with schema-checked title and detail fields. */
export function RowsTable() {
  const groupField = hole<string>("groupField", {
    kind: "field-path",
    of: "collection",
    filter: "groupable",
    required: false,
    doc: "Group records by this enum, boolean or date field. Omit for an ungrouped list.",
  });
  // The annotation keeps the union: a fill prints one literal, which `grouping` would widen to string.
  const bucket: "day" | "week" | "month" | undefined = hole<"day" | "week" | "month">("bucket", {
    of: "groupField",
    from: "date-bucket",
    required: false,
    doc: "Date groups in the viewer's time zone: day, Monday week or month. Defaults to day.",
  });
  const groupOrder = hole<readonly string[]>("groupOrder", {
    of: "groupField",
    from: "group-order",
    required: false,
    doc: "Enum group order, filled from the schema. Omit for boolean or date groups.",
  });
  const grouping =
    groupField === undefined ? undefined : { key: groupField, bucket, order: groupOrder };
  // The search box's text lives in the URL's q, unless urlFilters is false.
  const inUrl =
    hole<boolean>("searchable", {
      required: false,
      doc: "Show the table's local search box. Defaults to false.",
    }) === true &&
    (hole<boolean>("urlFilters", {
      required: false,
      doc: "False keeps the searchable box's text out of the URL. Defaults to true: the URL's q holds it (/tickets?q=printer), so a link or a reload shows the same search. Set false on all but one when a page shows two lists with search: they would read and write q.",
    }) ??
      true);
  // Without its box the table reads no URL, so it needs no Router; per instance the choice is fixed.
  const [searchParams, setSearchParams] = inUrl
    ? useSearchParams()
    : ([{}, () => undefined] as ReturnType<typeof useSearchParams>);
  const search = (): string => {
    const value = searchParams.q;
    return (typeof value === "string" ? value : value?.[0]) ?? "";
  };
  return (
    <DataTable
      data={
        hole<() => readonly Readonly<Record<string, unknown>>[] | undefined>("rows", {
          kind: "scope-binding",
          doc: "The enclosing DataSource's rows accessor.",
        })() ?? []
      }
      getRowId={(row) => row.id as string}
      groupBy={grouping}
      decimals={hole<Readonly<Record<string, number>>>("decimals", {
        of: "collection",
        from: "field-decimals",
        required: false,
        doc: "Filled from the field's decimals; set them on the field.",
      })}
      colors={hole<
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
      })}
      tones={hole<
        readonly {
          readonly key: string;
          readonly value: string;
          readonly tone: "default" | "secondary" | "outline" | "success" | "warning" | "error";
        }[]
      >("tones", {
        of: "collection",
        from: "field-tones",
        required: false,
        doc: "Badge tones for enum or boolean values: key, value and tone. Boolean values are true or false as strings. Omit for plain values.",
      })}
      columns={[
        {
          key: hole<string>("titleField", {
            kind: "field-path",
            of: "collection",
            doc: "The first column's field.",
          }),
          header: hole<string>("titleField", {
            kind: "field-path",
            of: "collection",
            doc: "The first column's field.",
          }),
        },
        {
          key: hole<string>("detailField", {
            kind: "field-path",
            of: "collection",
            doc: "The second column's field.",
          }),
          header: hole<string>("detailField", {
            kind: "field-path",
            of: "collection",
            doc: "The second column's field.",
          }),
        },
      ]}
      searchable={hole<boolean>("searchable", {
        required: false,
        doc: "Show the table's local search box. Defaults to false.",
      })}
      search={inUrl ? search() : undefined}
      onSearchChange={
        inUrl
          ? (text: string) =>
              setSearchParams({ q: text === "" ? null : text }, { replace: search() !== "" })
          : undefined
      }
      pageSize={hole<number>("pageSize", {
        required: false,
        doc: "Rows per page. Defaults to 10.",
      })}
      emptyText={hole<string>("emptyText", {
        required: false,
        doc: "Text shown when there are no rows. Defaults to No results.",
      })}
      data-collection={hole<CollectionName>("collection", {
        doc: "The collection provided by DataSource for field specialization.",
      })}
    />
  );
}
