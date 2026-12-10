# templates — filling templates, blueprints, assemblies and pages

Topic `application` has the graph, batches and where a write lands.

## Filling a template

Project fills write ordinary source under `src/`. On a clean draft a fill saves one successor revision. A fill rewrites an
existing module only at the statements, JSX children and array rows it adds or changes; a module it cannot edit that way is
reprinted in canonical form. Text read before the fill is stale. The workflow:

1. `template_search` lists each template with the first sentence of its description.
2. `template_read` takes `template` and partial `fills`, and gives the whole description and each slot's `kind`, `required`
   when true, printed `type`, `doc`, `dependsOn` and the `candidates` valid under the fills given so far (`candidatesOf` names an earlier slot with the same list). A slot whose
   upstream is unfilled reports `waitingFor`; read again with that upstream filled when you need its candidates.
   Listed child slots use indexed addresses such as `rowActions[0]/field`; single children use addresses such as
   `detail/id`. A type or member printed `LucideIcon` takes a Lucide icon name such as `"house"`.
3. An `instance.create` entry takes `template`, the complete `fills` and a `placement`. The host derives a readable
   component name, appending a number on collision; an optional `name` selects a free one, a component name starting with
   an uppercase letter.

Use only listed candidates, or for a slot reporting `anyTemplate: true` a template from `template_search` that suits the
slot; a collection slot also takes the literal name of a collection an earlier entry of the same write creates, or
`{ "ref": n }`. A child list preserves item order; an empty list omits an optional slot. Directly in a slot that binds
`rowId` (`rowActions`, `rowButtons`, `RecordDetail`'s `actions` and `menuActions`, `RowsEach`'s `content`), a child's unfilled `rowId` is bound to that
row; a wrapper such as `Conditional` needs it filled.

To add a row action to an existing list, such as the `main` part of a `CRUD` assembly, send an `instance.update` with `id` and
`changes: { append: { template: { library: "RecordList" }, slot: "rowActions", children: [{ template: { library: "SetFieldAction" }, fills }] } }`:
`append.template` is the node holding the slot. A `rowActions` child is an item of the row's "⋯" menu; for a button shown
on every row, append to `rowButtons` instead. For a button that sets a date field to today, such as "Contacted today",
the child is `{ template: { library: "SetCurrentDateAction" }, fills: { field: { kind: "field-path", path: ["lastContacted"] }, label: { kind: "literal", value: "Contacted today" } } }`;
`withTime: true` sets the date and time instead.

Every `fills` is a slot map, for example `{ "fields": { "kind": "literal", "value": [] } }`, never
`{ "kind": "literal", "value": [] }`. An address such as `list/columns` identifies a read result; write a `list` child with
its own `fills.columns`. A `fixed` entry in `fields` supplies a required field that has no input, a JSON value or a link's
record id.

A date literal is strict ISO text: a date such as `"2026-03-01"`, or a date-time such as `"2026-03-01T09:30"` with optional
seconds and milliseconds and an optional `Z` or `±HH:MM` offset. In client code a date alone means the viewer's local
midnight. Inside a `"use server"` function, such as `SetFieldAction`'s `value`, the text needs `Z` or an offset. Locale
formatting runs only in client code of a relaxed module; on the server use `toFixed` or `toISOString`.

Placement: `route` creates a page (section Pages and navigation), `new-module` a module exporting the instance, and
`existing-module` only declares it, unexported, in that module: the entry reads `unrendered: true` when nothing there
names it. To render it, use `jsx`, which declares it in the parent's module and renders it inside `parent`, a
`ComponentRef` or an element address. A derived module path is kebab-case, numbered on collision. Element addresses come
from `resolve_target` with `kind: "jsx-site"` on the clean target and name saved source; on a dirty draft, place by
`ComponentRef` or module path.

A `confirmation-required` fill saved nothing. After explicit human approval, call `application_write` again with the same
request plus `confirmation` holding the exact `assessmentId` and `reasons`.

Example: a projects table that archives a row and creates a project, rendered last in `Main`:

```json
{"target":{"kind":"program","programId":"projects"},"operations":[{"kind":"instance.create","template":{"library":"RecordList"},"fills":{"collection":{"kind":"literal","value":"projects"},"titleField":{"kind":"field-path","path":["title"]},"detailField":{"kind":"field-path","path":["status"]},"sortDescending":{"kind":"literal","value":false},"presentation":{"kind":"literal","value":"table"},"rowActions":{"kind":"child-list","items":[{"template":{"library":"SetFieldAction"},"fills":{"field":{"kind":"field-path","path":["status"]},"value":{"kind":"literal","value":"archived"},"rowId":{"kind":"scope-binding","name":"rowId"}}}]},"toolbarActions":{"kind":"child-list","items":[{"template":{"library":"CreateRecordAction"},"fills":{}}]}},"placement":{"kind":"jsx","parent":{"kind":"component","path":"karst-programs/projects/main.tsx","name":"Main"},"placement":{"kind":"last"}}}]}
```

## Blueprints

A blueprint is a reusable definition: named parameters that fill a set of templates, its parts. Creating from one saves an
assembly. `template_search` and `template_read` give each blueprint's parameters, parts and targets; neither reports the
following.

In `CRUD`, `titleField` is also the new collection's `title`, and the order of `fields` is kept in the collection, the
forms, the list columns, the record page and the list's filters (its enum and relationship fields). Each relationship field's
target record page gets a titled list of the new records in its sections, with New, which links the new record to the
page's record; the entry's `related` names each page, or
why it got none (no record page, several, the collection itself, one this write creates, a page already listing them by
that field, or a create that joined the working draft: append it in a later write).

A many-to-many link, such as each recipe's ingredients with a quantity, is the ManyToMany recipe, after both sides'
creates: `{"kind":"recipe.expand","recipe":"ManyToMany","params":{"collection":"recipeIngredients","left":"recipes","right":"ingredients","fields":[{"name":"quantity","type":"text"}],"titleField":"quantity"}}`.
Check: `expanded.crud.related` has an `instance` for both sides. To count links per record of one side, such as
recipes per ingredient, `append` `items` to that side's `RecordDetail` `aggregateFields` over the link collection.

`template_read({ template: { blueprint: "CRUD" }, params })` describes a new assembly under the parameters given so far: give
`collection`, then read again for the field candidates. For a collection the blueprint creates, give `collection` and
`fields`. Over an existing collection, the candidates are its current fields, whatever `fields` is given.

When a blueprint's `collection` names an existing collection, its collection part borrows it if every field in `fields`
exists there with the same kind, the same target for a relationship and, for an enum, every given value. A borrowed part
creates nothing and takes no placement. Otherwise the create refuses KST_BLUEPRINT_COLLECTION_MISMATCH.

## Assemblies

An assembly is what an `assembly.create` entry saves from a blueprint: one template instance per created part, and a record
that holds the shared `params`. Each read has one use:

- `template_read` describes a blueprint or template before a create;
- `assembly_list` or `assembly_read` gives an existing assembly's `id`, `params` and part states before a
  change to shared configuration;
- `template_instance_read` gives one part's recorded fills before a change to that part.

`assembly.update` with `id` and `changes: { params }` changes shared configuration: it expands the blueprint again and
updates the record and every part the change reaches in one save. A value in `params` is complete, and `params` merge over
the recorded ones. `changes.placements` holds, by part key, the placement of a part the update creates. Template-instance ids,
routes, stored records and client state at corresponding code remain. A toggle on a part, such as `withRecordPage`, removes
or recreates the part's page, route and menu link; giving an optional parameter that turns a part on, such as `boardField`, creates it,
and giving it null removes it.

A created collection keeps every recorded field as it is and gains only fields that are optional or `required` with a
`default`; any other change to its fields, and any `fields` change over a borrowed collection, refuses
KST_COLLECTION_UPDATE_NOT_ADDITIVE.

Example: an Issues assembly created from `CRUD` with only `title` gains five fields. `fields` is one ordered list, sent whole:
the recorded descriptors first, unchanged and in their recorded order, then the new ones. A descriptor without `required` is
optional. With the `id` and the recorded `title` descriptor from `assembly_list`, call `application_write` with:

```json
{"operations":[{"kind":"assembly.update","id":"a:k3f9a2c81d0","changes":{"params":{"fields":[{"name":"title","type":"text"},{"name":"status","type":"enum","values":["open","closed"]},{"name":"priority","type":"enum","values":["low","high"]},{"name":"estimate","type":"number"},{"name":"dueDate","type":"date"},{"name":"description","type":"text","multiline":true}]}}}]}
```

The change is complete when each new name is in the schema, the list columns, the Create form, the list's Edit form, the
record page's Edit form and the record detail. Check each before reporting it done: the result's `modules` rows name every
module written, and `template_instance_read` gives each part's recorded fills.

A change to one part is an `instance.update` with `changes.fills`, recorded as that part's override;
`template_instance_read` lists a part's `overrides`. A slot the blueprint fills from a parameter another part also
reads is shared: a part update that changes it refuses KST_ASSEMBLY_SHARED_PARAM_SLOT, whose repair names the assembly `params` to change, and
`changes.override: true` changes this part only. A later assembly update that sets an overridden address differently refuses
KST_ASSEMBLY_OVERRIDE_CONFLICT until the same request carries its `changes.resolutions`.

Refusals on damaged assemblies carry their repairs: a part whose code was deleted (KST_ASSEMBLY_PART_MISSING, `changes.repair` `recreate` or
`skip`), an `@assembly` line or module that was deleted (KST_ASSEMBLY_RECORD_MISSING, `replace` or `assembly.detach`). `changes.repair`
`{ kind: "upgrade", versions: "current" }` moves the blueprint and every part to the current catalog versions and resets their
client state.

`assembly.detach` with `id` removes the record and every part's membership: the parts stay template instances, and no later
update changes them together. With `part` it releases only that part. `assembly.remove` with `id` deletes every present part's
code and the record; detached parts and borrowed collections stay. A part goes only with its assembly or through a parameter
that toggles it off. A collection the assembly created stays unless the removal carries `collections: "remove"`; its stored
rows then follow the project's `removedData`, and under `delete` the save waits for the person's confirmation.

## Template instances

A template instance is the source a fill created plus a record the host stores. Its root declaration carries a marker naming
the record, `/** @template-instance i:<key> r:<digest> */`, and each other declaration it owns an
`@template-instance-member` comment. `template_instance_list` gives each `id`; `template_instance_read({ id })`
gives the recorded fills with their child keys, the root and member declarations, and three status fields:

- `integrity`: `clean`, or `diverged` after an edit of its code or member markers;
- `item`: `resolved`; `missing`, for example after an application template moved (repair `rebind`); or `version-unavailable`
  (repair `upgrade`);
- `upgrade`: `none` or `available` when the catalog has a newer version.

Markers name records and do not hold them; only catalog operations change a record.

A source-tool edit of code under these markers saves and runs as ordinary code; when its template marks slots for such changes, its result's KST_TEMPLATE_INSTANCE_EDITED
notice lists those slots and the `instance.update` that sets them. The instance then reads
`diverged`. A later `instance.update` or `assembly.update` keeps its hand edits, and refuses KST_TEMPLATE_INSTANCE_DIVERGED only where an edit and the update change the same code (an upgrade, rebind or turning a part off always refuses), or KST_TEMPLATE_INSTANCE_MEMBER_MISSING for a deleted member, with two repairs:
`instance.detach` with `id` removes the catalog markers, keeps the edited code and ends catalog updates of it;
`instance.update` with `changes: { repair: { kind: "replace", discardEdits: true } }` regenerates the instance from its recorded
fills and loses the edits.

`changes.fills` merge over the recorded fills: an omitted slot keeps its value and `null` clears it, at the top level and in a
child that carries its recorded key and template, so `{ columns }` under a kept `list` changes only its columns. An added child
takes a new key and complete fills, and a different template under a key replaces that child. A child list's `items` are the
whole list. An update keeps client state at corresponding code. Two other repairs: `{ kind: "upgrade", versions: "current" }`
moves this instance's pins to the current catalog versions and resets its client state;
`{ kind: "rebind", item: "project:<path>#<export>" }` moves a project template's locator to an item with the same version.

`instance.remove` with `id` deletes the instance's code, diverged or not: its root and member declarations, its one JSX use, or
its route row and that page's menu item, and each module left with only imports. `removal` reports what went, and
`removal.deadLinks` the links found into a removed route, not necessarily all. Refusals save nothing and name what blocks the
removal; an instance that declares a collection needs `collections: "remove"` (KST_COLLECTION_UPDATE_NOT_ADDITIVE), and an assembly part goes through
`assembly.update` or `assembly.remove`.

## Collections

A collection that a fill or an assembly created is a template instance: a source edit of its `collection()` declaration saves,
and later catalog updates keep it unless they change the same code. The fields of an assembly-created collection, such as a `CRUD` collection, are that
assembly's `fields` parameter; those of a `Collection` instance are its `fields` fill.

Project-only presets `Tasks`, `Notes` and `CommentCollection` create a new collection in a new module. Over an existing
collection of that name, the fill reuses it if every field it declares fits, and writes nothing; otherwise it refuses KST_BLUEPRINT_COLLECTION_MISMATCH
with `params.fields`: give `name` a free camelCase name. A separate screen fill reads the accepted schema, not a pending one, so
save the collection before filling screens over it. `CRUD` saves a new collection and its pages together.

`Collection` takes the name and fields from the request. Fill `fields` with a JSON object in `collection()`'s descriptor shape,
for example `{ "title": { "type": "text", "required": true }, "status": { "type": "enum", "values": ["open", "done"] } }`. Types
are `text`, `number`, `boolean`, `date`, `json`, `blob`, `enum` with `values` and optional `colors`, and `relationship` and
`join` with `collection` naming an accepted collection.

<!-- capability:begin requires authEnabled -->
A new comment collection declares `access: { read: "public", create: "authenticated", write: "owner", ownerField: "author",
fields: { authorName: { update: "none" } } }`. Comments on a record that not everyone may read need a narrower `read`, such as
`{ path: "parent.ownerId", contains: "$userId" }`. A reused existing collection keeps its own `access`, or none, because the
fill writes nothing.
<!-- capability:end -->

## Pages and navigation

Page fills and route placements edit the app's one Router (topic solid, "Routing and page navigation"): under file pages
(project facts `Routing: file pages`) its page files, else the `routes` array of its `createRouter` table, in the table's
row form. A table they cannot read refuses KST_SOURCE_OPERATION_INAPPLICABLE `target`. A project with neither refuses KST_ROUTER_TABLE_MISSING: move what the
entry's default export renders into a page at `/` and render a `createRouter` table from the default export, or use file
pages. A `routePath` a route already serves refuses, `/` included; under file pages, for a template that takes a `jsx`
placement, the refusal names the one into that page's default-exported component. A page file still byte-identical to
the starter's placeholder is no refusal: a page fill at its URL replaces it, keeping its path. In a new project `/` shows
the starter placeholder: decide what `/` shows for the request, a page you created or a home page that links to the
pages, and edit what `/` renders.

Every create that adds static pages (a template or blueprint fill, an `application_write` create, a recipe) links each page
except `/` from the app's navigation: a layout's menu (`AppNav`, an `AppShellNav` instance), else the one hand-written
navigation, which gains a copy of its last link; with none the project gains an `AppShell` over every top-level route. A
list page's link reads as its heading (its `title`, else its collection's plural label), any other page's as its path. A
label the menu already has, a `title` included, reads as the path instead, numbered from 2 when that is taken too (Tasks
2): a second list of `tasks` at `/board` links as Board, and existing links keep theirs. To name a link, set the page's
`title` (CRUD's or TaskArea's `title`) to a label the menu does not have, in the create that adds it; a later title change
leaves the link as it is, so rename it in the `AppShellNav`'s `items`. A
batch's entry lists a page nothing links in `unlinked`, and `unlinkedReason` says why for each. On a one-entry write, `entries[0].link` or `parts[i].link` reads `"added"`,
`"listed"` or `"absent"`. Absent and unlinked mean the host could not choose, for example between two navigations: link the page
yourself. A hand-written route also needs a link you write.

In a table a route placement's `path` is the page's new module, such as `src/task-page.tsx`. Under file pages it is the
page's route file, the page its default export: a `books` list at `src/routes/books/index.tsx`, its record page at
`src/routes/books/[id].tsx`. A create there may leave `path` out; another `path` refuses KST_SOURCE_REQUEST_INVALID with
`params.expected`, and a taken `routePath` refuses KST_SOURCE_REQUEST_INVALID naming the file to edit. A root layout is the Router's render-prop child in the module that renders `<Router />`:
`<Router>{(props) => <Shell>{props.children}</Shell>}</Router>`.

`CollectionPage` and `RecordPage` take a `route` placement. Fill the page's `collection` and
its `list` child with `RecordList`, or its `detail` child with `RecordDetail`; bind the detail's `id` to
`{ kind: "scope-binding", name: "id" }`. Default URLs are `/<collection>` and `/<collection>/:id`, numbered on collision. A camelCase
collection splits before uppercase letters (`myNotes` gives `/my-notes`); any other collection keeps its spelling. A route
placement's `routePath` sets the path. An optional `parent` is a route address from `resolve_target` with `kind: "route"`; its
layout and each ancestor layout must render their children. Without `parent`, a page goes under the single top-level pathless
layout whose component renders its children, such as `AppShell`.

`AppShell` is a project-only layout. Place it at `{ kind: "route", path: "src/app-shell.tsx" }` without `routePath` or
`parent`. In a table it wraps the top-level routes in one pathless row `{ component: AppShell, children: [...] }`; full
paths do not change, and a table that already has a top-level pathless layout or route group refuses KST_SOURCE_OPERATION_INAPPLICABLE. Under file
pages it wraps the Router's render-prop body: `(props) => <AppShell>{props.children}</AppShell>`. Its `AppShellNav` defaults
to linking every static page; keep the default so later pages add their own links.

The app's `navLayout` places `AppShell`'s navigation on every page: `"sidebar"` (the default),
`"header"` or `"header-sidebar"`. For a public site such as a menu, a timetable or a cafe, send
`{"kind": "app.update", "navLayout": "header"}`. An `AppShellNav` `layout` fill overrides it for that
shell.

`RouteParam` gives its `content` a URL parameter as `id`. Place it as a new route under the param route's path, such as
`{ kind: "route", path: "src/project-tasks.tsx", routePath: "/projects/:id/tasks" }`, or by `jsx` inside a param route's own
component. Reading two parameters at once needs source.

A record route declares its collection in its `info`: a table row `{ path: "/people/:id", component: PersonPage, info: {
record: "people" } }`, or `export const route = { info: { record: "people" } }` in `people/[id].tsx`, with `:id` the full
path's only parameter, or a `unique: true` text field (`/recipes/:title`, CRUD's `slugField`). Placing a `RecordPage` writes it; a hand-written record route should add it. The first
such route in route order serves its collection, and `RecordList` titles and `OpenRecordPageAction` link to it. A list route declares
its collection the same way: `info: { list: "<collection>" }` on a page route whose path has no parameters, which placing a
`CollectionPage` writes. A `RecordPage` links back to it through `listHref(collection)` from `karst/catalog`.

<!-- capability:begin requires authEnabled -->
`SignIn`, `UserMenu` and `InviteMember` put accounts in the app's own pages. The gateway's `/__karst/sign-in` remains: Studio signs in
there, invite links open there, and it works when the app does not. To show content only to a signed-in user, read the user with a
`query` over `currentUser()`, as the filled `UserMenu` does, and wrap the content in `<Show when={user()} fallback={<SignIn />}>`. A
sign-out refetches that query, so the page shows `SignIn` again.
<!-- capability:end -->

## Cross-template rules

`template_read` gives each template's description and slots. These rules span templates:

- **Live views.** `RecordList`, `RecordKanban`, `RecordCalendar`, `RecordDetail`, `RelatedRecordList`, `RecordComments`, `DataSource`,
  `CountCard`, `AggregateCard` and `CollectionChart` load through live Router queries, one per instance. In a project each reloads after every committed write; in a
  program every 30 seconds, or when the program remounts. They render only inside a Router, which a project without one gets around its
  entry; in a program, from a `<Program>` mount below a page. Outside it a view's first load throws, and a
  program instance stops with KST_PROGRAM_CLIENT_INSTANCE_STOPPED `uncaught-error`.
- **Relationship values.** `RecordList`, `RecordKanban`, `RecordCalendar`, `RecordDetail`, `RelatedRecordList` and `DataSource` read
  with `labels: true`: a relationship
  value shows the related record's collection title (the id when it declares none) and links to its record page.
- **Passed bindings.** A child slot that provides nothing of its own, such as those of `Conditional`, `Boundary`, the State templates
  and element containers like `CardElement`, passes on the collection and rows its parent received. Below such a slot, an explicit
  `collection` that differs from the passed one refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED.
- **List and record pages.** A list's row actions are the items of each row's "⋯" menu, a `RemoveRecordAction` last in danger
  text; give a row action only when the row needs it, since titles already link to the record page (`OpenRecordPageAction`
  only for `titleLinks: false`). On a `CollectionPage`, `CreateRecordAction` goes in the page's `actions`: a New button that
  opens the create dialog. Per-field filters, relationships included, go in `RecordList`'s `filterFields`, at the start
  of its toolbar; a named filter such as "Overdue only" is a `filterPresets` entry, whose date `days` count from the
  viewer's today. To add one to a list you already have, set its `filterPresets` with an `instance.update` instead of
  writing a toggle. The `@template-instance` comment above the page component holds the instance `id`; `template_instance_read` of that `id` gives the list's child `key`. For a `CollectionPage`, with your `id` and `key` in place of the example's, the update reads `{"kind":"instance.update","id":"i:k7d2e91a0b4","changes":{"fills":{"list":{"kind":"child-template","key":"c:list","template":{"library":"RecordList"},"fills":{"filterPresets":{"kind":"literal","value":[{"label":"Overdue only","conditions":[{"dueDate":{"days":{"to":-1}}},{"status":{"in":["todo","doing"]}}]}]}}}}}}`,
  where `{"to":-1}` is any day before today; `{"volunteer":{"exists":false}}` matches rows with no linked volunteer. A label beside a row's title while a boolean field is true, such as
  Plant-based on a menu item, is a `RecordList` `badges` entry `{"field":"vegan","label":"Plant-based"}`, not an edit of
  the title. A field add of a boolean adds only a column, so then set `badges`: with an `instance.update` as above, or on a
  CRUD with an `assembly.update` of its `badges` parameter. A per-row value computed from linked records, such as their
  count or total, the latest one's field, or a class's `capacity` less its bookings, is an `aggregateColumns` entry (on a
  `RecordDetail`, `aggregateFields`), such as
  `{"key":"shifts","header":"Shifts","relatedCollection":"shifts","parentField":"volunteerId","aggregate":"count"}`, not an
  edit of the list's loader. A row button that creates a
  linked record, such as Book on a class creating a booking, is a `CreateLinkedRecordAction` row action, kept beside the row's
  ⋯ menu; with `totalField` (such as `capacity`) it is disabled once the row is full, and the server refuses a create past it.
  A `CRUD` read-only page takes it through `rowCreateCollection` and `rowCreateField`. For a page visitors browse, such as a public menu or a class
  timetable, set the CRUD parameter `readOnlyPresentation: "cards"`. A count over recent days, such as tickets resolved in the last seven days, is a `CountCard` whose `where` holds a
  date `days` window, `{"status":{"equals":"Resolved"},"resolvedAt":{"days":{"from":-6}}}`; a date field with `stampWhen`
  (topic `data`) records when `status` became Resolved, and one with `stampWhen: "create"` when the record was created,
  which a list of the latest records sorts by. `FieldFilter`
  wraps a `DataSource`, which binds its filters; it refuses a `RecordList`. Under a `RecordPage`, `RecordDetail`'s `listPath` is bound to the page's list link; put `EditRecordAction` in
  `actions` and `RemoveRecordAction` in `menuActions` with `after` bound to `toList`, so a delete returns to the list.
  These pages render `RecordListView` and `RecordDetailView` from `karst/catalog` and change through the templates' slots;
  on a project page, only for a change the slots do not offer, read section `component/<Name>/source` of topic `catalog`,
  write it to `src/catalog/<Name>.tsx`, import the component from there in the page and edit the copy: the instance then
  reads `diverged`, as after any hand edit, and the copy no longer follows the catalog.
- **Select in place.** In a `Selection`, use `RecordList` with `OpenRecordAction` in `rowActions` and `titleLinks: false`, so titles
  do not navigate away, and `RecordDetail` with `id` bound to `selectedId`. A `RecordKanban` takes `OpenRecordAction` in `cardActions`;
  a `RecordCalendar` binds `select` and `selectedId` to the Selection's.
- **Boards and calendars.** `RecordKanban` shows a column per value of an enum `statusField`, in the field's order; a drop or the card
  menu's Move to <column> sets that field on that record and nothing else, with no order within a column. For a kanban board page,
  give `CRUD` `boardField` (such as `"status"`) and route part `board` with `placements.board`. Done when the URL the user named,
  such as `/`, shows a column for every value of the field. `RecordCalendar` places records on the day of a date `dateField`,
  read-only, one month at a time. A list, a board and a calendar over one collection can stand together.
- **Derived elements.** Element templates such as `DataTableElement` wrap catalog components. Under `DataSource`, bind `rows` to `rows`;
  `columns` keys must be stored fields of those rows. `tones` and `colors` come through the authored list templates. Family slots list
  only their part templates: `TabbedPanelsElement` takes `TabPanelElement` children.
- **Chart answers.** Use a program, an ephemeral program or a named mount for a chart answer. `DataChart` charts embedded data without
  a collection.

<!-- capability:begin requires storageEnabled -->
`CreateRecordAction` and `EditRecordAction` (CRUD's forms) take a file per blob field. `RelatedRecordList`,
`CreateLinkedRecordAction` and `ImportCsvAction` take none and refuse a required blob: make it optional. `UploadFileAction`
is a `RecordList` row action. Topic storage has both.
<!-- capability:end -->

A dashboard needs no dashboard template. Fill `GridElement` with `cols`; its `children` are `ColElement` parts, and each column's
`children` is one filled template. For a `projects` collection with enum `status`, the template and fills are:

```json
{"template":{"library":"GridElement"},"fills":{"cols":{"kind":"literal","value":2},"children":{"kind":"child-list","items":[{"template":{"library":"ColElement"},"fills":{"children":{"kind":"child-template","template":{"library":"CountCard"},"fills":{"collection":{"kind":"literal","value":"projects"},"label":{"kind":"literal","value":"Project count"}}}}},{"template":{"library":"ColElement"},"fills":{"children":{"kind":"child-template","template":{"library":"CollectionChart"},"fills":{"collection":{"kind":"literal","value":"projects"},"groupField":{"kind":"field-path","path":["status"]},"kind":{"kind":"literal","value":"bar"},"label":{"kind":"literal","value":"Projects by status"}}}}}]}}}
```
