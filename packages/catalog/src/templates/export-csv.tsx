import { CsvDownloadAction } from "karst/catalog";
import { type CollectionName, type Where, find } from "karst/db";
import { currentUser } from "karst/auth";
import { hole } from "karst/templates";

/** Downloads complete matching rows as CSV, refusing above the measured 10,000-row cap. */
export function ExportCsvAction() {
  const collection = hole<CollectionName>("collection", { doc: "The collection exported to CSV." });
  const load = async () => {
    "use server";
    const owner = hole<string>("ownerField", {
      kind: "field-path",
      of: "collection",
      filter: "text",
      required: false,
      doc: "Shows only the current user's records, matched on this text field (\"my rows\"); signed out or auth off shows every record. A view filter, not a boundary: the collection's access rule decides who may read a record.",
    });
    const user = owner === undefined ? null : currentUser();
    const rows = await find({
      collection: hole<CollectionName>("collection", { doc: "The collection exported to CSV." }),
      where: {
        and: [
          hole<Where<CollectionName>>("where", {
            of: "collection",
            from: "where",
            required: false,
            doc: "Fixed server filter. Defaults to every record.",
          }) ?? {},
          owner === undefined || user === null ? {} : { [owner]: { equals: user.id } },
        ],
      } as unknown as Parameters<typeof find>[0]["where"],
      limit: 10001,
    });
    if (rows.length > 10000)
      return {
        ok: false as const,
        code: "KST_CSV_EXPORT_TOO_LARGE" as const,
        fault: "user" as const,
        message: "Export at most 10000 rows at a time. Narrow the export filter.",
        repair: {
          id: "reduce-csv-export" as const,
          params: { reason: "row-cap" as const, maxRows: 10000, rowsAtLeast: rows.length },
        },
      };
    return rows;
  };
  return (
    <CsvDownloadAction
      label="Export CSV"
      rows={load}
      columns={hole<
        readonly {
          readonly key: string;
          readonly header: string;
          readonly sortable?: false | true;
        }[]
      >("columns", {
        of: "collection",
        from: "row-keys",
        doc: "Stored field keys and CSV headers. Defaults to every stored field.",
      })}
      filename={`${collection}.csv`}
    />
  );
}
