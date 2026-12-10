import {
  firstSet,
  instance,
  not,
  param,
  path,
  present,
  recipe,
  ref,
  scope,
  template,
  when,
} from "./define";

export default recipe({
  name: "TaskArea",
  description:
    "A new area with a task collection: a list page that creates, edits, marks done and removes tasks, and by default a page per task.",
  roles: ["collection", "create form", "edit form", "list", "record page"],
  params: {
    area: param.area({
      default: "tasks",
      doc: "The new area's slug; the list page is at /<area> unless listPath moves it, and each task's page, while withRecordPage is on, at /<area>/:id.",
    }),
    listPath: param.text({
      optional: true,
      doc: "The list page's URL, a static path such as /tasks; defaults to /<area>. / makes the list the app's home page; it refuses while another page serves /, unless that page is the starter's untouched placeholder, which the list replaces.",
    }),
    collection: param.collection({
      default: "task",
      doc: "The task collection's key, a camelCase identifier. An existing collection of that name is reused when its fields fit; otherwise the expansion refuses naming the fields that differ.",
    }),
    assignees: param.collection({
      fromArea: true,
      optional: true,
      doc: "An existing collection whose records tasks are assigned to, such as people. Omit for no assignee.",
    }),
    withDueDate: param.toggle({
      default: true,
      doc: "Include a due date field.",
    }),
    withNotes: param.toggle({ default: false, doc: "Include free-form notes." }),
    withPriority: param.toggle({
      default: true,
      doc: "Include a priority field (low, normal or high, default normal); turn it off, together with withDueDate, for a plain todo list whose tasks have only a title and a status.",
    }),
    withEdit: param.toggle({
      default: true,
      doc: "Include the Edit row action, and the record page's Edit while withRecordPage is on; turn off when tasks are only added, marked done and removed, as in a simple todo list.",
    }),
    withRecordPage: param.toggle({
      default: true,
      doc: "Include a page per task at /<area>/:id. Turn off when the request keeps everything on one page.",
    }),
    title: param.text({
      optional: true,
      doc: "The list page's heading, document title and menu link, such as My todos. Defaults to the collection's plural label.",
    }),
    description: param.text({
      optional: true,
      doc: "A line of text under the list page's heading.",
    }),
    createLabel: param.text({
      optional: true,
      doc: "The create button's text, also its dialog's title and the name the empty list's hint gives it, such as Add todo; defaults to New, with the dialog titled New record. With inlineCreate, it is the form's submit button text instead (default Create).",
    }),
    createTitleOnly: param.toggle({
      default: false,
      doc: "Ask only for the title when creating a task, status starting at todo and priority at normal, other fields empty; set inlineCreate too for a todo list's add box on the page.",
    }),
    inlineCreate: param.toggle({
      default: false,
      doc: "Show the create form on the list page, in its own row under the heading and description, in place of a New button and its dialog; it asks for every field unless createTitleOnly is on, so set both for a todo list's one-field add box.",
    }),
    labels: param.labels({
      fields: ["title", "status", "priority", "dueDate", "notes", "assignee"],
      optional: true,
      doc: "Labels by field name, such as { title: \"Todo\" }: each replaces that field's label everywhere it appears, in the list's column header, the create and edit forms and the task's page, except a header or label a list or form sets itself, which stays. Defaults to Title, Status, Priority, Due date, Notes and Assignee.",
    }),
    width: param.enum({
      values: ["narrow", "normal", "wide", "full"],
      optional: true,
      doc: "The list page's maximum width: narrow (max-w-3xl, one column such as a todo list), normal (max-w-screen-2xl, 96rem, the default), wide (max-w-[120rem]) or full (no maximum).",
    }),
    headingSize: param.enum({
      values: ["normal", "large", "display"],
      optional: true,
      doc: "The list page's heading size: normal (text-2xl, the default), large (text-4xl) or display (text-5xl, a hero heading).",
    }),
    eyebrow: param.text({
      optional: true,
      doc: "A short line of small uppercase text above the list page's heading, such as One thing at a time; write it in normal case.",
    }),
    footer: param.text({
      optional: true,
      doc: "A line of small text centred under the list, such as Your list is saved automatically.",
    }),
  },
  area: { create: param("area") },
  entries: {
    tasks: instance(
      "Tasks",
      {
        name: param("collection"),
        priority: when("withPriority", true),
        dueDate: when("withDueDate", true),
        notes: when("withNotes", true),
        assignee: present("assignees"),
        assigneeCollection: when(present("assignees"), param("assignees")),
      },
      { placement: { kind: "new-module", path: path("src/server/", param("area"), "/tasks.ts") } },
    ),
    list: instance(
      "CollectionPage",
      {
        collection: ref("tasks"),
        title: param("title"),
        description: param("description"),
        width: param("width"),
        headingSize: param("headingSize"),
        eyebrow: param("eyebrow"),
        footer: param("footer"),
        labels: param("labels"),
        askFields: when("createTitleOnly", ["title"]),
        actions: [
          template("CreateRecordAction", {
            label: param("createLabel"),
            dialog: when("inlineCreate", false),
          }),
        ],
        list: template("RecordList", {
          pathname: scope("pathname"),
          titleField: "title",
          columns: [
            { key: "title", header: "Title" },
            { key: "status", header: "Status" },
            when("withPriority", { key: "priority", header: "Priority" }),
          ],
          newHint: when(not("inlineCreate"), true),
          createLabel: param("createLabel"),
          // Without a record page the titles are plain text.
          titleLinks: when(not("withRecordPage"), false),
          sortDescending: false,
          presentation: "table",
          rowActions: [
            template("SetFieldAction", {
              rowId: scope("rowId"),
              field: "status",
              value: "done",
              label: "Mark done",
            }),
            when("withEdit", template("EditRecordAction", { rowId: scope("rowId") })),
            template("RemoveRecordAction", { rowId: scope("rowId") }),
          ],
        }),
      },
      {
        placement: {
          kind: "route",
          path: path("src/", param("area"), "/list.tsx"),
          routePath: firstSet(param("listPath"), path("/", param("area"))),
        },
      },
    ),
    record: when(
      "withRecordPage",
      instance(
        "RecordPage",
        {
          collection: ref("tasks"),
          labels: param("labels"),
          detail: template("RecordDetail", {
            id: scope("id"),
            listPath: scope("listPath"),
            actions: when("withEdit", [template("EditRecordAction", { rowId: scope("rowId") })]),
            menuActions: [
              template("RemoveRecordAction", { rowId: scope("rowId"), after: scope("toList") }),
            ],
          }),
        },
        {
          placement: {
            kind: "route",
            path: path("src/", param("area"), "/record.tsx"),
            routePath: path("/", param("area"), "/:id"),
          },
        },
      ),
    ),
  },
});
