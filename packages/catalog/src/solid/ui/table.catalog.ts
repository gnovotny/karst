import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Table: {
      description: "Scrollable native table surface.",
      guidance:
        'Compose caption, header, body, and optional footer using the table family parts. The root draws the frame: rounded corners and a hairline ring, and it scrolls sideways when the columns are wider than it. Header and footer rows sit on the raised surface; cells are divided by lines and top-aligned; body rows tint on hover and when a row sets data-state="selected".',
    },
    TableBody: {
      description: "Body row group for a table.",
      guidance: "Place directly inside Table and populate it with TableRow children.",
    },
    TableCaption: {
      description: "Caption for a table.",
      guidance: "Place directly inside Table.",
    },
    TableCell: {
      description: "Data cell in a table row.",
      guidance: "Place inside TableRow in TableBody or TableFooter.",
    },
    TableFooter: {
      description: "Footer row group for table totals or summaries.",
      guidance: "Place directly inside Table and populate it with TableRow children.",
    },
    TableHead: {
      description: "Column header cell in a table row.",
      guidance: "Place inside TableRow in TableHeader.",
    },
    TableHeader: {
      description: "Header row group for a table.",
      guidance: "Place directly inside Table and populate it with TableRow children.",
    },
    TableRow: {
      description: "Row shared by table header, body, and footer groups.",
      guidance:
        "Place inside TableHeader, TableBody, or TableFooter and populate it with matching head or data cells.",
    },
  },
  family: {
    id: "family/table",
    title: "Table",
    root: "Table",
    members: [
      {
        exportName: "Table",
      },
      {
        exportName: "TableCaption",
        ancestors: ["Table"],
      },
      {
        exportName: "TableHeader",
        ancestors: ["Table"],
      },
      {
        exportName: "TableBody",
        ancestors: ["Table"],
      },
      {
        exportName: "TableFooter",
        ancestors: ["Table"],
      },
      {
        exportName: "TableRow",
        ancestors: ["Table"],
      },
      {
        exportName: "TableHead",
        ancestors: ["Table", "TableRow"],
      },
      {
        exportName: "TableCell",
        ancestors: ["Table", "TableRow"],
      },
    ],
    description:
      "Native table composition with caption, row groups, rows, and matching header or data cells.",
    guidance:
      "Table contains optional caption and header, body, or footer groups. Each group contains TableRow; rows contain TableHead or TableCell as semantically appropriate.",
    section: "Data display",
    directoryOrder: 0,
  },
  example: `import { Table, TableCaption, TableHeader, TableHead, TableBody, TableRow, TableCell } from "karst/catalog";

export function TableExample() {
  return (
    <Table>
      <TableCaption>Tasks</TableCaption>
      <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
      <TableBody><TableRow><TableCell>First task</TableCell><TableCell>Open</TableCell></TableRow></TableBody>
    </Table>
  );
}
`,
  probe: {
    text: "Tasks",
  },
});
