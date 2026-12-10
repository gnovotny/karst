import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    DetailList: {
      description: "One record's fields as label/value pairs.",
      guidance:
        "Pass record to display its keys except id and reserved _ keys (_labels, _label), each with its readableLabel, or fields as an ordered array of { key, label } entries to choose fields and labels. A record read with labels: true shows relationship fields as the related record's title, linked to its record page when one exists. Null and undefined values render as empty text; booleans as Yes or No; dates render as short dates, a date-only value as its day and other instants with the local time. Blob values render through FileView; other objects render as JSON. Set colors to [{ key, value, color }] with a palette hue (blue, green, amber, purple, teal, orange, pink, red or gray), such as an enum's value colors, to show matching values as Badges in their hues. Set emptyText for a missing record or an empty field list.",
      relatedExports: ["DataTable"],
    },
  },
  family: {
    id: "family/detail-list",
    title: "Detail List",
    root: "DetailList",
    members: [{ exportName: "DetailList" }],
    description: "A description list of one record's fields.",
    guidance:
      "DetailList displays a record as label/value pairs. Use fields to choose the order and labels; omit it to show every key except id and reserved _ keys.",
    section: "Data display",
    directoryOrder: 3,
  },
  example: `import { DetailList } from "karst/catalog";

export function DetailListExample() {
  return (
    <DetailList
      record={{ name: "Ada", status: "Active" }}
      fields={[
        { key: "name", label: "Name" },
        { key: "status", label: "Status" },
      ]}
    />
  );
}
`,
  probe: { text: "Ada" },
});
