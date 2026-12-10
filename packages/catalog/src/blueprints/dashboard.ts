import { blueprint, param, scope, template, when, whileSet } from "./define";

export default blueprint({
  name: "Dashboard",
  description:
    "A dashboard page, a summary of an existing collection's metrics and stats: count cards, such as open tickets or one per status; a chart of record counts by an enum, boolean or date field, such as open tickets by priority; and a table of records, such as the latest by a date field; each optional, with New in its head and Edit in each row's menu. One entry builds the whole page, in place of separate CountCard and CollectionChart templates. Create the collection first, such as with CRUD earlier in the same write. For a home dashboard place this page's main part at /; CRUD's list page keeps its own route.",
  params: {
    collection: param.collection({
      doc: "The existing collection the dashboard summarizes, such as tickets. A collection an earlier entry of the same write creates, such as CRUD's, also exists.",
    }),
    titleField: param.field({
      of: "collection",
      doc: "The field shown as each listed record's title in the first column, linked to its record page when the collection has one, such as title. Give it even with withList off.",
    }),
    title: param.text({
      optional: true,
      doc: "The page's heading and document title, such as Support dashboard. Defaults to Dashboard.",
    }),
    description: param.text({
      optional: true,
      doc: "A line of text under the heading, such as what the dashboard tracks.",
    }),
    counts: param.json({
      optional: true,
      doc: 'Count cards in order, each { label, where?, description?, href? } with where a server filter on stored fields; a date field takes { days: { from, to } } in days from today (0 is today, -6 six days ago), such as [{ label: "Open", where: { status: { equals: "open" } } }, { label: "Resolved this week", where: { resolvedAt: { days: { from: -6, to: 0 } } } }]. label shows above the number of records where matches, or every record without where; description is a line under it; href, a path of this app, makes the card a link, such as to the CRUD list filtered the same way through its URL query: "/tickets?status=open" when that list has a status filter. Spell enum values as the field declares them; for a count per status give one card per value, such as [{ label: "Open", where: { status: { equals: "open" } } }, { label: "In progress", where: { status: { equals: "in progress" } } }, { label: "Resolved", where: { status: { equals: "resolved" } } }]; { label: "All tickets" } counts every record. A date field\'s { days: { from?, to? } } counts whole UTC days from today and { months: { from?, to? } } whole UTC calendar months from this one, both ends inclusive, an omitted end open: { days: { from: -6, to: 0 } } is the last seven days including today, { months: { from: 0, to: 0 } } this month. Omit for no cards.',
    }),
    chartField: param.field({
      of: "collection",
      kinds: ["enum", "boolean", "date"],
      optional: true,
      doc: "The enum, boolean or date field the chart counts records by, one bar or slice per value, such as priority; a date field groups by chartBucket, for counts over time. Omit for no chart. Give chartKind, chartBucket, chartWhere, chartTitle and chartValueLabels only with it.",
    }),
    chartKind: param.enum({
      values: ["bar", "donut", "pie"],
      default: "bar",
      doc: "The chart's presentation: bar, donut or pie.",
    }),
    chartBucket: param.enum({
      values: ["day", "week", "month"],
      optional: true,
      doc: "A date chartField's group: day (the default), week (starting Monday) or month, in the viewer's time zone. Omit for an enum or boolean chartField.",
    }),
    chartWhere: param.json({
      optional: true,
      doc: 'A server filter on stored fields for the records the chart counts, such as { status: { equals: "open" } } for open tickets by priority; give chartTitle to match. Defaults to every record.',
    }),
    chartTitle: param.text({
      optional: true,
      doc: "The chart's heading, such as Open tickets by priority. Defaults to the collection's plural label by chartField, such as Tickets by priority, whatever chartWhere filters: give a title when chartWhere is set.",
    }),
    chartValueLabels: param.toggle({
      default: false,
      doc: "Show each bar's value as text above it, such as the count of tickets of each priority. Bar charts only.",
    }),
    withList: param.toggle({
      default: true,
      doc: "Include the table of records under the chart; listTitle, listSortField, listDescending, listLimit, listColumns and withEdit shape it. Give them only with it on.",
    }),
    listTitle: param.text({
      optional: true,
      doc: "The table's heading, such as Latest tickets. Omit for no heading.",
    }),
    listSortField: param.field({
      of: "collection",
      optional: true,
      doc: 'A field the collection holds that the list sorts by. For the latest records first, give the collection a date with stampWhen: "create", such as createdAt: { type: "date", stampWhen: "create" }, which every create sets, and sort by it, since ids are not time-ordered; records created before the field was added have no date and list first. Defaults to titleField, A to Z.',
    }),
    listDescending: param.toggle({
      default: true,
      doc: "On, the default, sorts from the newest or largest listSortField value down; off sorts up. Without listSortField the list sorts titles A to Z.",
    }),
    listLimit: param.number({
      min: 1,
      max: 100,
      default: 10,
      doc: "The most records the list shows.",
    }),
    listColumns: param.json({
      optional: true,
      doc: 'The table\'s columns in order, each { key, header } with a stored field key. They replace the title column, so list titleField first to keep it, such as [{ key: "title", header: "Title" }, { key: "status", header: "Status" }, { key: "priority", header: "Priority" }]. Defaults to the title column alone.',
    }),
    withCreate: param.toggle({
      default: true,
      doc: "Include New in the page's head, a dialog that creates a record.",
    }),
    createLabel: param.text({
      optional: true,
      doc: "The create button's text and its dialog's title, such as Add ticket. Defaults to New.",
    }),
    withEdit: param.toggle({
      default: true,
      doc: "Include Edit in the menu of each listed record.",
    }),
  },
  parts: {
    main: template("DashboardPage", {
      collection: param("collection"),
      title: param("title"),
      description: param("description"),
      counts: param("counts"),
      chartField: param("chartField"),
      chartTitle: param("chartTitle"),
      listTitle: param("listTitle"),
      actions: [
        when(
          "withCreate",
          template("CreateRecordAction", { dialog: true, label: param("createLabel") }),
        ),
      ],
      chart: when(
        "chartField",
        template("CollectionChart", {
          groupField: param("chartField"),
          kind: param("chartKind"),
          bucket: param("chartBucket"),
          where: param("chartWhere"),
          valueLabels: param("chartValueLabels"),
          label: "Count",
        }),
      ),
      list: when(
        "withList",
        template("RecordList", {
          pathname: scope("pathname"),
          titleField: param("titleField"),
          sortField: param("listSortField"),
          sortDescending: whileSet("listDescending", "listSortField"),
          limit: param("listLimit"),
          columns: param("listColumns"),
          presentation: "table",
          rowActions: [when("withEdit", template("EditRecordAction", { rowId: scope("rowId") }))],
        }),
      ),
    }),
  },
});
