import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    DataTable: {
      description:
        "Sortable, searchable, paginated table over an array of rows, with optional row selection.",
      guidance:
        "Pass data and columns; each column names a row key and a header, with an optional sortable flag and an optional cell function that returns JSX (for example `row => <span>{row.total}</span>`); without one, cells show scalar values as text, booleans as Yes or No, dates as short dates (a date-only value as its day, other instants with the local time), blob values through FileView and other objects as JSON; search matches a boolean's or date's shown text. Rows read with labels: true show a relationship column as the related record's title, linked to its record page when one exists, and sort and search by that title. Blob sorting and search use the file name. Set initialSort to { key, descending? } for initial ordering, including a row key outside the visible columns. A column's headerCell function replaces its header text and sort button with returned JSX, such as a menu; it receives { sorted, sort }, where sorted is \"ascending\", \"descending\" or undefined and sort takes a direction or null to clear. Set searchPlaceholder for a search box (a search that matches no row offers Clear search; onSearchChange receives each change of its text), pageSize for page length (default 10; the pager reads 1-10 of 42 with previous and next buttons), pageSizeOptions (for example [10, 20, 50]) for a rows-per-page select, getRowId for stable selection, and selectable with onSelectionChange to receive selected rows. While rows are selected, a bar with the count and Clear replaces the search box, and a live region announces the count; set bulkActions to elements shown in that bar, such as a Button acting on the selected rows. emptyText titles the empty table, and empty replaces that message with an element, such as an EmptyState with a Clear filters Button. Set filters to inputs at the toolbar's start after the search box, such as a FilterBar, and actions to controls at its end; when those filters run outside the table (on the server), set unfilteredCount to the row count without them, and the toolbar reads 3 of 12 as it does during a search. Rows read one line each: cells do not wrap, a long value without a cell function truncates at 20 rem with its full text on hover, and a wide table scrolls sideways; a cell holding an ActionMenu shrinks to it. Set groupBy to { key, bucket?, order? } for headers with filtered counts, repeated on each page. Groups precede column sorting; enum labels use order or alphabetical order, booleans true (headed Yes) then false (No), local date buckets ascend and null is last. Set tones to [{ key, value, tone }] to badge matching cell text, with booleans matched as true or false; unmatched cells keep their renderer. Set colors to [{ key, value, color }] with a palette hue (blue, green, amber, purple, teal, orange, pink, red or gray), such as an enum's value colors, to show matching values as Badges in their hues in cells without a cell function; a matching tone wins. Use Table directly for static markup.",
      relatedExports: ["Table"],
      publicOrderAfter: "DatePicker",
    },
  },
  family: {
    id: "family/data-table",
    title: "Data Table",
    root: "DataTable",
    members: [
      {
        exportName: "DataTable",
      },
    ],
    description:
      "Interactive table over row data: header sorting, a search box, pagination and row selection.",
    guidance:
      "DataTable owns pagination state, and search state unless authored templates set search, such as a URL's text, with onSearchChange. Sorting and selection use internal state by default; authored templates can control them with sort, onSortChange and selectedIds. Columns are data: a row key and a header per column, plus an optional cell function for custom content such as formatted amounts or row actions.",
    section: "Data display",
    directoryOrder: 1,
  },
  example: `import { DataTable } from "karst/catalog";

export function DataTableExample() {
  return (
    <DataTable
      data={[
        { id: "a1", customer: "Ada", status: "paid", amount: 316 },
        { id: "b2", customer: "Bea", status: "pending", amount: 242 },
      ]}
      getRowId={row => row.id}
      columns={[
        { key: "customer", header: "Customer" },
        { key: "status", header: "Status" },
        { key: "amount", header: "Amount", cell: row => <span>{"$" + row.amount.toFixed(2)}</span> },
      ]}
      searchPlaceholder="Search invoices"
      selectable
    />
  );
}
`,
  probe: {
    text: "Customer",
  },
});
