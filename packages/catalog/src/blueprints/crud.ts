import {
  blueprint,
  columnsOf,
  falseUnless,
  filtersOf,
  multilineOf,
  not,
  param,
  scope,
  template,
  when,
} from "./define";

export default blueprint({
  name: "CRUD",
  description:
    'A new collection with a list page that creates records from New in its head and edits and removes them from each row\'s menu, and a page per record with Edit and a Delete menu. For a requested record URL of /workshops/<id>, set collection to workshops: the list page, part main, is at /workshops and each record\'s page under it. To list the records on the home page, add placements: {"main":{"kind":"route","routePath":"/"}}, or, with withReadOnlyPage, placements.readOnly for the read-only page. withReadOnlyPage adds a read-only list page of the same records, such as a public menu or timetable beside the staff page; readOnlyPresentation: "cards" shows that page as a card per record, for visitors to browse; readOnlyTitleLinks links its titles to the record page. groupField groups the records under a heading per value, such as by category or day. where and sortField filter and sort the records every list page shows, such as upcoming shifts by date. rowCreateCollection and rowCreateField add a button on each read-only row, such as Book on a class, whose form creates a record linked to that row, such as a booking; capacityField disables it once the row is full. boardField adds part board, a kanban board page: cards in a column per value of an enum field such as status, moved between columns by drag or the card\'s menu; route it with placements.board, such as at /; with boardField given, withListPage: false makes the board the only list page.',
  params: {
    collection: param.collection({
      doc: "The new collection's name. An existing collection with the same name is used when it has every given field.",
    }),
    fields: param.fields({
      doc: 'The collection\'s fields in display order: [{ name, type, ... }], each with the members collection() takes for it; multiline: true shows a text field as a multi-line text area in the forms. decimals: a number\'s digits after the decimal point, 0 to 10; price with decimals: 2 shows 5.2 as 5.20. A date with stampWhen: "create", such as { name: "createdAt", type: "date", stampWhen: "create" }, holds when each record was created; no form asks for it.',
    }),
    titleField: param.field({
      of: "collection",
      kinds: ["text", "number", "date", "enum", "boolean"],
      doc: "The field shown as each record's title, in the first column. Declare a text title required and unique when no two records share one, as for recipes or products: the record page's URL is then the title (/recipes/banana-bread).",
    }),
    withRemove: param.toggle({ default: true, doc: "Include the Remove row action." }),
    withRecordPage: param.toggle({ default: true, doc: "Include the record page." }),
    slugField: param.field({
      of: "collection",
      kinds: ["text"],
      unique: true,
      optional: true,
      defaultFrom: "titleField",
      doc: 'The record page\'s URL: a required, unique text field, whose slug is the URL ("Banana bread" is /recipes/banana-bread), or "id" (/recipes/:id). Defaults to titleField when that qualifies, else "id". A rename moves the page.',
    }),
    pickerField: param.field({
      of: "collection",
      kinds: ["relationship"],
      optional: true,
      doc: "A relationship field the create and edit forms render with picker. Give both, or leave both out for an option select.",
    }),
    picker: param.component({
      optional: true,
      doc: "An exported component that renders pickerField in the create and edit forms in place of the option select. Give it with pickerField.",
    }),
    title: param.text({
      optional: true,
      doc: "The list page's heading, document title and menu link, such as Customers. Defaults to the collection's plural label.",
    }),
    description: param.text({
      optional: true,
      doc: "A line of text under the list page's heading.",
    }),
    createLabel: param.text({
      optional: true,
      doc: "The create button's text, also its dialog's title and the name the empty list's hint gives it, such as Add customer; defaults to New, with the dialog titled New record. With inlineCreate, it is the form's submit button text instead (default Create).",
    }),
    labels: param.labels({
      of: "fields",
      optional: true,
      doc: "Labels by field name, such as { name: \"Customer name\" }: each replaces that field's label everywhere it appears, in the list's column header and filter, the create and edit forms and the record page, except a header or label a list or form sets itself, which stays. Defaults to a label from the field name (dueDate reads Due date).",
    }),
    createFields: param.fieldNames({
      of: "fields",
      optional: true,
      doc: 'The fields the create form asks for, by name and in order, such as ["name", "email"]; the others start at their defaults or empty, and the edit form still shows every field. List every required field without a default. Defaults to every field.',
    }),
    fileAccept: param.json({
      optional: true,
      doc: 'The file types each blob field takes in the create and edit forms, by field name: "images" (PNG, JPEG, GIF, WebP, SVG) or "documents" (PDF, plain text, CSV, docx, xlsx, pptx), such as { "receipt": "images" }. A blob field is a file input in both forms: Create uploads the chosen file, then creates the record holding it. Defaults to images.',
    }),
    inlineCreate: param.toggle({
      default: false,
      doc: 'Show the create form on the list page, in its own row under the heading and description, in place of a New button and its dialog. For a one-field add box like a todo list\'s, also set createFields, such as ["title"].',
    }),
    width: param.enum({
      values: ["narrow", "normal", "wide", "full"],
      optional: true,
      doc: "The maximum width of the list, board and read-only pages alike: narrow (max-w-3xl, one column such as a todo list), normal (max-w-screen-2xl, 96rem, the default), wide (max-w-[120rem]) or full (no maximum).",
    }),
    headingSize: param.enum({
      values: ["normal", "large", "display"],
      optional: true,
      doc: "The heading size of the list, board and read-only pages alike: normal (text-2xl, the default), large (text-4xl) or display (text-5xl, a hero heading).",
    }),
    eyebrow: param.text({
      optional: true,
      doc: "A short line of small uppercase text above the heading of the list, board and read-only pages alike, such as One thing at a time; write it in normal case.",
    }),
    footer: param.text({
      optional: true,
      doc: "A line of small text centred under the records of the list, board and read-only pages alike, such as Your list is saved automatically.",
    }),
    groupField: param.field({
      of: "collection",
      kinds: ["enum", "boolean", "date"],
      optional: true,
      doc: "An enum, boolean or date field that groups the records under a heading per value on the list page, and on the readOnly page when withReadOnlyPage is on, such as category; enum groups follow the field's values in order and a date groups by day.",
    }),
    badges: param.json({
      optional: true,
      doc: 'Small labels beside each title on the list page, and on the readOnly page when withReadOnlyPage is on, each { field, label } with a boolean field: the label shows while the field is true, such as [{ field: "vegan", label: "Plant-based" }]. The field keeps its column on a table; a card shows it only as the label. A field add of a boolean adds its column only; set badges to show it as a label. Omit for none.',
    }),
    where: param.json({
      optional: true,
      doc: 'A server filter for the records every list page shows (main, readOnly and board), on stored fields as RecordList\'s where takes it, such as { status: { equals: "open" } } or { status: { not_equals: "closed" } }. A date field takes exists, days and months, and a blob field exists; any other field takes equals, not_equals, in, not_in and exists, a number also greater_than, greater_than_equal, less_than and less_than_equal, and a text also contains, like and not_like. A date field takes { days: { from, to } }, whole days from today, or { months: { from, to } }, whole calendar months from this one ({ from: 0, to: 0 } is this month): both ends inclusive, an omitted end open. Upcoming shifts: where: { "date": { "days": { "from": 0 } } }, sortField: "date". A record the filter leaves out shows on no list page. Defaults to every record.',
    }),
    sortField: param.field({
      of: "collection",
      kinds: ["text", "number", "date", "enum", "boolean"],
      optional: true,
      doc: "The field every list page sorts its records by, such as date. Defaults to titleField.",
    }),
    sortDescending: param.toggle({
      default: false,
      doc: "On sorts the main and readOnly lists from the largest or latest value down; off, the default, sorts up. The board's cards always sort up.",
    }),
    searchField: param.field({
      of: "collection",
      kinds: ["text"],
      optional: true,
      doc: "A text field the list page searches, such as name: a search box above the table keeps the records whose field contains its text, ignoring case (ASCII letters only on SQLite). Omit for no search box.",
    }),
    withReadOnlyPage: param.toggle({
      default: false,
      doc: 'Turn on part readOnly: a second list page of the same records with no New, Edit or Remove and titles as plain text unless readOnlyTitleLinks, such as a public menu beside the staff page. Give it a route in placements.readOnly (changes.placements.readOnly in an assembly.update), such as { kind: "route", routePath: "/" }.',
    }),
    readOnlyTitleLinks: param.toggle({
      default: false,
      doc: "Link each title on the readOnly page to the record page, as on the list page, such as a workshop card that opens the workshop's page; a row button rowCreateCollection adds, such as Book, stays beside it. The record page keeps its Edit and Delete, and its Back goes to the list page. Off, the default, shows titles as plain text. Needs withRecordPage.",
    }),
    readOnlyTitle: param.text({
      optional: true,
      doc: "The read-only page's heading, document title and menu link, such as Our menu. Defaults to the collection's plural label.",
    }),
    readOnlyDescription: param.text({
      optional: true,
      doc: "A line of text under the read-only page's heading.",
    }),
    readOnlyPresentation: param.enum({
      values: ["table", "cards"],
      default: "table",
      doc: "How the read-only page shows the records. table (the default): a row per record under column headers. cards: a card per record under groupField's headings; a card shows its title and badges, a line per remaining field (its label, then its value), and the row button rowCreateCollection adds, such as Book. Choose cards for a page visitors browse, such as a public menu or a class timetable.",
    }),
    rowCreateCollection: param.collection({
      optional: true,
      doc: "An existing collection with a relationship to this one, such as bookings: with withReadOnlyPage, each readOnly row gets a button, such as Book, whose form asks that collection's other fields and creates a record there linked to the row. Give it with rowCreateField. In one application_write, in this order: collection.create for this collection (such as yogaClass); then rowCreateCollection, by collection.create or CRUD, with its relationship to it; then this CRUD with the same fields, which reuses the collection.",
    }),
    rowCreateField: param.field({
      of: "rowCreateCollection",
      kinds: ["relationship"],
      optional: true,
      doc: "rowCreateCollection's relationship to this collection, such as class (its stored key classId also works).",
    }),
    rowCreateLabel: param.text({
      optional: true,
      doc: "The row button's text, also its form dialog's title and its submit button's text, such as Book. Defaults to New, the dialog's title to New record and its submit to Create.",
    }),
    rowCreateConfirmation: param.text({
      optional: true,
      doc: "Text a dialog shows after each create from the row button, such as You're booked. See you in class.",
    }),
    capacityField: param.field({
      of: "collection",
      kinds: ["number"],
      optional: true,
      doc: "A number field of this collection, such as capacity: once that many rowCreateCollection records link to a row, its button is disabled and reads Full, and the server refuses another create. A row with no value has no limit.",
    }),
    boardField: param.field({
      of: "collection",
      kinds: ["enum"],
      optional: true,
      doc: 'Turn on part board, a kanban board page: a column per value of this enum field, in the order of its values, so a value added later adds its column. Each card shows its title and its other filled fields; moving a card to another column, by drag or the card\'s menu, sets this field, as does a pick in the submenu named after the field in each list row\'s menu. A record New creates goes in the column of the value its form gives this field, or its default when createFields leaves it out. Give the page a route in placements.board (changes.placements.board in an assembly.update), such as { kind: "route", routePath: "/" }.',
    }),
    boardTitle: param.text({
      optional: true,
      doc: "The board page's heading, document title and menu link, such as Marketing board; title names the table page only. Defaults to the collection's plural label.",
    }),
    withListPage: param.toggle({
      default: true,
      doc: "Include part main, the table list page, which placements.main can put on /. Off with boardField given, the board is the only list page.",
    }),
  },
  parts: {
    main: when(
      "withListPage",
      template("CollectionPage", {
        collection: param("collection"),
        title: param("title"),
        description: param("description"),
        width: param("width"),
        headingSize: param("headingSize"),
        eyebrow: param("eyebrow"),
        footer: param("footer"),
        labels: param("labels"),
        askFields: param("createFields"),
        actions: [
          template("CreateRecordAction", {
            fileAccept: param("fileAccept"),
            dialog: not("inlineCreate"),
            multiline: multilineOf("fields"),
            pickerField: param("pickerField"),
            picker: param("picker"),
            label: param("createLabel"),
          }),
        ],
        list: template("RecordList", {
          pathname: scope("pathname"),
          titleField: param("titleField"),
          columns: columnsOf("fields", "titleField"),
          filterFields: filtersOf("fields"),
          newHint: not("inlineCreate"),
          createLabel: param("createLabel"),
          // Without a record page the titles are plain text.
          titleLinks: falseUnless("withRecordPage"),
          where: param("where"),
          sortField: param("sortField"),
          sortDescending: param("sortDescending"),
          searchField: param("searchField"),
          presentation: "table",
          groupField: param("groupField"),
          badges: param("badges"),
          rowActions: [
            // The board card's move, as a submenu of the row's menu.
            when(
              "boardField",
              template("ChangeFieldAction", {
                rowId: scope("rowId"),
                row: scope("row"),
                field: param("boardField"),
              }),
            ),
            template("EditRecordAction", {
              fileAccept: param("fileAccept"),
              rowId: scope("rowId"),
              multiline: multilineOf("fields"),
              pickerField: param("pickerField"),
              picker: param("picker"),
            }),
            when("withRemove", template("RemoveRecordAction", { rowId: scope("rowId") })),
          ],
        }),
      }),
    ),
    // The records as cards in a column per value of boardField, under the same head as main's.
    board: when(
      "boardField",
      template("CollectionPage", {
        collection: param("collection"),
        title: param("boardTitle"),
        description: param("description"),
        width: param("width"),
        headingSize: param("headingSize"),
        eyebrow: param("eyebrow"),
        footer: param("footer"),
        labels: param("labels"),
        askFields: param("createFields"),
        actions: [
          template("CreateRecordAction", {
            fileAccept: param("fileAccept"),
            dialog: not("inlineCreate"),
            multiline: multilineOf("fields"),
            pickerField: param("pickerField"),
            picker: param("picker"),
            label: param("createLabel"),
          }),
        ],
        list: template("RecordKanban", {
          titleField: param("titleField"),
          statusField: param("boardField"),
          where: param("where"),
          sortField: param("sortField"),
          cardFields: columnsOf("fields", "titleField"),
          cardActions: [
            when(
              "withRecordPage",
              template("OpenRecordPageAction", { rowId: scope("rowId"), row: scope("row") }),
            ),
            template("EditRecordAction", {
              fileAccept: param("fileAccept"),
              rowId: scope("rowId"),
              multiline: multilineOf("fields"),
              pickerField: param("pickerField"),
              picker: param("picker"),
            }),
            when("withRemove", template("RemoveRecordAction", { rowId: scope("rowId") })),
          ],
        }),
      }),
    ),
    // The same records with nothing that writes them, such as a public menu beside the staff page.
    readOnly: when(
      "withReadOnlyPage",
      template("CollectionPage", {
        collection: param("collection"),
        title: param("readOnlyTitle"),
        description: param("readOnlyDescription"),
        // The staff page's look, so a public menu matches the page it was styled on.
        width: param("width"),
        headingSize: param("headingSize"),
        eyebrow: param("eyebrow"),
        footer: param("footer"),
        labels: param("labels"),
        list: template("RecordList", {
          pathname: scope("pathname"),
          titleField: param("titleField"),
          columns: columnsOf("fields", "titleField"),
          // Plain titles unless the record page is for visitors too.
          titleLinks: falseUnless("readOnlyTitleLinks"),
          where: param("where"),
          sortField: param("sortField"),
          sortDescending: param("sortDescending"),
          presentation: param("readOnlyPresentation"),
          groupField: param("groupField"),
          badges: param("badges"),
          // A menu or timetable reads as one page.
          pageSize: 100,
          // A button per row that creates a linked record, such as Book on a class.
          rowActions: [
            when(
              "rowCreateField",
              template("CreateLinkedRecordAction", {
                rowId: scope("rowId"),
                relatedCollection: param("rowCreateCollection"),
                parentField: param("rowCreateField"),
                label: param("rowCreateLabel"),
                confirmation: param("rowCreateConfirmation"),
                totalField: param("capacityField"),
              }),
            ),
          ],
        }),
      }),
    ),
    collection: template("Collection", {
      name: param("collection"),
      fields: param("fields"),
      title: param("titleField"),
    }),
    record: when(
      "withRecordPage",
      template("RecordPage", {
        collection: param("collection"),
        labels: param("labels"),
        slugField: param("slugField"),
        detail: template("RecordDetail", {
          id: scope("id"),
          listPath: scope("listPath"),
          fields: columnsOf("fields", "titleField"),
          actions: [
            template("EditRecordAction", {
              fileAccept: param("fileAccept"),
              rowId: scope("rowId"),
              multiline: multilineOf("fields"),
              pickerField: param("pickerField"),
              picker: param("picker"),
            }),
          ],
          menuActions: [
            when(
              "withRemove",
              template("RemoveRecordAction", { rowId: scope("rowId"), after: scope("toList") }),
            ),
          ],
        }),
      }),
    ),
  },
});
