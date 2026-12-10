<!--
Tool input field descriptions: the description each input schema gives a field, beside its type.
One section per text, named for what it describes; a schema reads it with fieldText(name)
(src/prompt-fragment.ts), and a text several fields share is one section. Each section is one
prose paragraph. prompts/rendered/tools.md shows every tool's input schema with these texts.
README.md describes the format.
-->

<!-- section: attachment-save-id -->

The id the attachments block lists for the image or file, e.g. 8e1d44a0c2f9.

<!-- section: attachment-save-path -->

The project path to create or replace, e.g. public/logo.png (served at /logo.png) or src/hero.jpg
(read from a stylesheet url()).

<!-- section: attach-program-id -->

The attached program; omitted for repair-all.

<!-- section: attach-expected-selection -->

The current selectionId from read_programs (or the repair offer's expectedSelectionId).

<!-- section: attach-expected-revision -->

attach/update: the head you read (optional). repair: the suspended revision the offer names
(required).

<!-- section: attach-repair-revision -->

repair only: resume with the program's saved head instead.

<!-- section: attach-expires-at -->

attach/update only: absolute ISO-8601 expiry; null clears it.

<!-- section: data-collection -->

A saved collection's name, as data_schema lists it.

<!-- section: data-measures -->

Named measures: {n: {count: true}}, {total: {sum: field}}, {average: field}, {min: field} or {max:
field}.

<!-- section: data-group-by -->

Stored fields that are not json or blob; omitted gives one row.

<!-- section: data-where-as-find -->

As data_find's where. Omitted: every row.

<!-- section: data-aggregate-sort -->

Entries like {groupField: "asc"} or {measure: "desc"}.

<!-- section: data-limit -->

Default 100, at most 200.

<!-- section: data-create-rows -->

1 to {{dataCreateRows}} rows keyed by data_schema's stored keys; a relationship is the referenced
row's id under its stored key (customerId for relationship customer). Omit id.

<!-- section: data-distinct-field -->

A stored field that is not json or blob.

<!-- section: data-find-where -->

As find's where: {field: {equals: v}} with equals, not_equals, in, not_in, exists,
greater_than(_equal), less_than(_equal), contains, like, not_like; and/or lists; a relation name
filters its target; some/none/every on to-many relations. A date is an ISO-8601 string. Omitted:
every row.

<!-- section: data-find-sort -->

Entries like {field: "asc"} or {field: "desc"}.

<!-- section: data-find-select -->

As find's select: {field: true}, or a relation name with true or {select, where}, plus sort, limit
and offset on a to-many relation. Default: every stored field.

<!-- section: data-whole-cells -->

Return cells whole; needs a where; limit defaults to 50, at most 50.

<!-- section: data-remove-where -->

As removeMany's where, with find's operators; {id: {in: [...]}} names rows, and {} selects every
row. At most 50 rows match.

<!-- section: data-schema-collection -->

A saved collection; omitted lists them.

<!-- section: data-update-where -->

As updateMany's where, with find's operators; {id: {in: [...]}} names rows, and {} selects every
row. At most 50 rows match.

<!-- section: data-update-record -->

One record applied to every selected row, under data_schema's stored keys; null clears an optional
field. A date is YYYY-MM-DD, or a date-time with Z or an offset.

<!-- section: dependency-name -->

npm package name.

<!-- section: dependency-range -->

Version range, dist-tag or `https:` tarball URL; omitted: ^<latest>.

<!-- section: dependency-dev -->

Add to devDependencies.

<!-- section: dependency-declared-name -->

Declared npm package name.

<!-- section: dependency-update-name -->

One declared package; every project dependency when omitted.

<!-- section: dependency-update-range -->

New declared range; requires name.

<!-- section: history-version -->

Current version from read_history.

<!-- section: history-path -->

Exact retained project-relative module or asset path.

<!-- section: history-byte-limit -->

Maximum bytes (default 16384).

<!-- section: history-ref -->

From read_history.

<!-- section: history-revision-ref -->

Names a revision instead of acceptedRevisionId and acceptedRecordId; send ref alone or both IDs,
never both forms. Use "#" plus the revision's sequence from read_history ({"ref":"#3"}), or the
first 4 or more hex characters after the colon of its acceptedRevisionId ({"ref":"a49aeaf"}). If
the ref matches several revisions, the call refuses KST_HISTORY_REF_AMBIGUOUS and lists them; send
it again as "#N".

<!-- section: history-delivery-wait -->

Wait at most this many milliseconds for the current accepted delivery to settle; omitted/0 reads
immediately.

<!-- section: programs-revision -->

A revision from history; the current head when omitted.

<!-- section: restore-program-head -->

The program's current head from read_programs.

<!-- section: operation-id -->

Stable ID for exact retry of the same request.

<!-- section: save-program-id -->

The unsaved program's Program ID.

<!-- section: save-program-head -->

The program's settled head from read_programs or the last edit result.

<!-- section: history-open-milestone -->

Open milestone ID or null to clear.

<!-- section: view-default-draft -->

Omitted is the working draft.

<!-- section: application-dry-run -->

Set true to report outcomes, each module's size and changed lines, and whether a save needs
confirmation; nothing changes. A save can still ask about existing rows or renames. Some one-entry
writes refuse KST_SOURCE_REQUEST_INVALID.

<!-- section: application-remove-collections -->

Also remove the collection declarations the removed code declares. Stored rows follow the project's
removedData policy: kept under retain; under delete the save asks the person first.

<!-- section: area-slug -->

Lowercase letters, digits and hyphens, starting with a letter, such as billing.

<!-- section: application-node -->

An element address, copied from application_read({ node, elements: true }): the base its block
heading prints after "elements", then the handle that leads the element's row. Under the heading
"elements b3:<id>:src/app.tsx", the row "#App:s4@9f3c21ab section" is
"b3:<id>:src/app.tsx#App:s4@9f3c21ab". expression.replace takes a value address, listed with
values: true. node is a decl: or route: id, such as "decl:app#App".

<!-- section: application-field -->

A field name beside its collection() descriptor's members, e.g. {"name": "title", "type": "text",
"required": true}; a relationship's or join's collection may be {ref: n}.

<!-- section: application-field-decimals -->

Number only: digits shown after the decimal point in catalog lists, details and forms, 0 to 10. A bakery
price, {"name": "price", "type": "number", "decimals": 2}, shows 5.2 as 5.20.

<!-- section: application-field-on -->

Join only: the relationship field of the join's collection that links back to this collection, such as "owner".

<!-- section: application-field-has-many -->

Join only.

<!-- section: application-field-rename -->

Existing enum field only: {old: new} for each declared value to rename; list each new name in values.

<!-- section: application-field-remove -->

Existing enum field only: the declared values to remove.

<!-- section: application-assembly-template -->

A Template, as template_search returns it. A blueprint is not a template: assembly.create takes it as
blueprint.

<!-- section: catalog-fills -->

By slot id, as template_read lists the slots.

<!-- section: catalog-tsx-expression -->

One TSX expression, e.g. (row) => row.done

<!-- section: catalog-key -->

c: then lowercase letters and digits, such as c:list. Assigned by the host when omitted on create.

<!-- section: catalog-template-ref -->

As template_search returns it.

<!-- section: catalog-nested-fills -->

In these same fill shapes.

<!-- section: catalog-blueprint -->

A library blueprint's name, as template_search returns it.

<!-- section: catalog-params -->

By name, as template_read lists the parameters.

<!-- section: placement-route-path -->

The page's new module, such as src/books-page.tsx. Under file pages it is the route file routePath
implies, such as src/routes/books/index.tsx for /books, and a create may leave it out. routePath is
its URL.

<!-- section: placement-jsx-parent -->

The component or element to render into: a ComponentRef {kind: "component", path, name}; a
component's id as application_read gives it, decl:<module stem>#<Name>; an element address from
application_read; or a Ref to a component an earlier entry creates.

<!-- section: catalog-placements -->

Placements by part key. A component part needs one; a page part defaults to its derived route and a
collection part to its own module.

<!-- section: assembly-release-part -->

A part key of the assembly; releases only that part.

<!-- section: application-prop-types -->

A prop's TypeScript type text by prop name, for a prop the type lookup cannot type.

<!-- section: application-metadata -->

Project target only; a program write refuses it. It titles the revision this write saves; a write
that stays in the draft merges it into the draft's pending metadata, which the next save (such as
accept_draft) records.

<!-- section: program-mount-name -->

Mount name from read_programs.

<!-- section: application-field-add-fields -->

To change an existing enum field's values, give only that field, with its new values in display
order, such as {"name":"status","type":"enum","values":["todo","blocked","done"]}. Name each declared
value you leave out: in rename, such as "rename":{"todo":"to do"} with "to do" in values, to move its
records to the new name; or in remove, such as "remove":["done"], which asks the person first if
records hold it. The field's boards, forms and filters follow in the same save. To change the decimals
of existing number fields, give only those fields, each with its other members as declared, such as
{"name":"price","type":"number","required":true,"decimals":2}; leave decimals out to remove them.

<!-- section: application-instance-name -->

A free identifier for what this creates; a component's starts with an uppercase letter, such as
BooksList. A Collection's is its collection name.

<!-- section: shape-use -->

{{article}} {{shape}}.

<!-- section: ref-index -->

An earlier entry's index.

<!-- section: ref-recipe-key -->

For a recipe.expand entry: the recipe key of the entry whose creation is meant.

<!-- section: ref-part -->

A part key of the assembly that entry creates.

<!-- section: changes-fills -->

Slot changes, merged over the recorded fills. An omitted slot keeps its value and null clears it, at
the top level and in a child with its recorded key and template. An added child, with a new key,
takes complete fills; a child-list's items are the whole list, so an item left out is removed.

<!-- section: changes-child-key -->

Required child identity: a kept child's recorded key, whose omitted slots stay, or a new key for an
added child, c: then lowercase letters and digits, such as c:markread. A create's declared gives
each separately placed child's key. application_read({"node": <the create's instance.root, decl:...>,
"fills": true}) lists every recorded key, under generatedBy.fills.

<!-- section: changes-nested-keys -->

With a key on every nested child.

<!-- section: changes-override -->

With fills on an assembly part: true changes, in this part only, a slot fed by an assembly parameter
that other parts also read; the change is recorded as an override. Without it such a change refuses
KST_ASSEMBLY_SHARED_PARAM_SLOT.

<!-- section: changes-params -->

Changed parameters by name, merged over the recorded ones; each value is complete (a fields list is
the whole ordered list). null unsets an optional parameter, such as {"chartField": null} to remove a
Dashboard's chart.

<!-- section: changes-placements -->

Placements by part key, for a part the update creates or whose stored placement no longer resolves. In a
file-pages project, a route for a page part that is already placed moves its page to that URL:
{"main":{"kind":"route","routePath":"/"}} moves part main's page to /.

<!-- section: changes-resolutions -->

By "<part>:<address>" from a KST_ASSEMBLY_OVERRIDE_CONFLICT conflict: keep the part's override or take the assembly's
value.

<!-- section: changes-append-slot -->

A child-list slot of that template, or with items a literal list slot.

<!-- section: changes-append-fills -->

As a create takes them.

<!-- section: changes-append-items -->

In place of children: entries to add after a literal list slot's recorded ones, each as the slot takes it.

<!-- section: changes-append -->

{template, slot, children} adds children to a child list; {template, slot, items} adds entries to a literal list. Alone in its update.

<!-- section: changes-repair -->

Alone in its request. An instance takes rebind, replace or upgrade; an assembly takes upgrade, skip,
recreate or replace. rebind's item is project:<path>#<export>; upgrade resets the client state of
what it moves (KST_CLIENT_STATE_RESET).

<!-- section: repair-rebind-item -->

Replacement project item, project:<path>#<export>; it must have the same version.

<!-- section: repair-discard-edits -->

Required on an instance, whose edits replace discards; an assembly's replace takes nothing else.

<!-- section: repair-upgrade-versions -->

Moves to the current catalog versions and resets the client state of what it moves (KST_CLIENT_STATE_RESET).

<!-- section: photo-search-query -->

What the photo shows, in a few English words, e.g. bicycle repair hands.

<!-- section: photo-search-count -->

How many photos to return, 1 to 10.

<!-- section: photo-use-ids -->

Ids from photo_search results, 1 to 10.

<!-- section: changes -->

instance.update takes fills, override, append or repair; assembly.update takes params, placements,
resolutions, append or repair. One part's fills and override go on that part's instance.update.

<!-- section: resolve-words -->

The user's words for the site, e.g. "the archive button".

<!-- section: resolve-module -->

Exact module path to search.

<!-- section: patch-dry-run -->

Set true to report what this call would do; nothing changes. Send it before the source.

<!-- section: patch-field-renames -->

Fields the save renames: values of field from move to field to of the same type. entity is the name
collection("todo", ...) declares, after any entityRenames.

<!-- section: patch-entity-renames -->

Collections the save renames: rows and references of from move to to.

<!-- section: replace-all -->

true replaces every occurrence of oldText in this file, such as every "</A>". Default false;
expectedMatches implies true.

<!-- section: expected-matches -->

Implies replaceAll:true; refuses unless exactly this many occurrences match.

<!-- section: bash-dry-run -->

Set true to run the script once with the network off, assess its /project changes and discard them.

<!-- section: bash-view -->

draft (default): /project is this conversation's working draft and writable. accepted: /project is
the saved source, read-only.

<!-- section: accept-metadata -->

Project target only; a program write refuses it.

<!-- section: accept-renames -->

Answers to the renameQuestions the last result listed: one {action: rename, to} or {action:
unrelated} per question id.

<!-- section: attachment-priority -->

Lower runs first at one anchor; default 0.

<!-- section: attachment-operation-id -->

Your name for this operation: lowercase letters and digits in hyphen-joined words, such as
mark-done.

<!-- section: attachment-anchor -->

An anchor address from application_read {node, attachments: true}.

<!-- section: attachment-event -->

The JSX event attribute, e.g. onClick.

<!-- section: catalog-read-template -->

A Template, as application_write defines it and template_search returns it, or a library blueprint
or recipe by name: {blueprint: "MasterDetail"}, {recipe: "TaskArea"}. fills and params go beside
template, not inside it.

<!-- section: catalog-read-fills -->

By slot id, as template_read lists the slots; each a Fill, as application_write defines it.

<!-- section: catalog-instance-id -->

Template-instance id (i:…). An assembly id (a:…) is assembly_read's.

<!-- section: catalog-assembly-id -->

Assembly id (a:…). A template-instance id (i:…) is template_instance_read's.

<!-- section: load-tools-groups -->

The ids of the groups to load.

<!-- section: update-plan-title -->

The current request's work in 2 to 6 words ("Order page with status filter").

<!-- section: update-plan-todos -->

The whole plan, in order; it replaces the previous one.

<!-- section: update-plan-content -->

The task, in the imperative ("Add the order page").

<!-- section: update-plan-active-form -->

The task as it runs ("Adding the order page").

<!-- section: update-plan-status -->

pending, in_progress (at most one task) or completed.

<!-- section: app-intent -->

What this call is for, in a few words the person watching the tab can read (at most 100
characters), e.g. `Check that a new display name survives reload`.

<!-- section: app-route -->

A path on this site with its query and hash, such as /tasks?status=open.

<!-- section: app-act-snapshot -->

page.snapshotId of the tab's latest app_observe or app_act result. Required when a step has t.

<!-- section: app-step-target -->

The number that starts a target row of the observation snapshotId names.

<!-- section: app-step-name -->

The target's name: exactly the quoted text a target row writes for it.

<!-- section: app-step-role -->

Used with name: the role a target row writes for the target. Add it when name alone matches several
targets.

<!-- section: app-step-key -->

A key as the browser names it: Enter, Escape, Tab, ArrowDown, a.

<!-- section: app-update -->

Sets the app's own settings, alone or as one entry of a larger request: the text and the
navigation layout in src/app-config.ts and the theme in the app stylesheet. A field left out stays as it is; null removes it.

<!-- section: app-update-name -->

The app's name: the navigation title and the default page title.

<!-- section: app-update-description -->

One sentence about the app, served as the page's meta description.

<!-- section: app-update-tagline -->

A short line under the name in the app's navigation.

<!-- section: app-update-footer -->

A line at the bottom of the app's navigation, such as © 2026 Northwind Bakery.

<!-- section: app-update-nav-layout -->

Where the navigation sits on every page. sidebar, the default: a column of links beside the page,
for an app people work in. header: a bar across the top with the title, the links and the account,
for a public site such as a menu or a timetable. header-sidebar: that bar above a sidebar of the
links, for an app with many pages that also wants a site header. null restores sidebar.

<!-- section: app-update-preset -->

An id from get_guidance topic themes, section "Theme presets", such as starry-night; a made-up
id such as "warm" is refused. It sets every color, the fonts and the radius; null returns to the
default. Your colors, darkColors, fonts and radius stay over it.

<!-- section: app-update-colors -->

Light-mode theme variables by name without the leading --, such as {"primary": "oklch(0.55 0.15
250)", "primary-foreground": "#ffffff"}: background, foreground, border, input, ring, sidebar-border,
sidebar-ring, and card, popover, primary, secondary, muted, accent, destructive, sidebar,
sidebar-primary and sidebar-accent, each also with -foreground. null removes your value, so the
preset's shows.

<!-- section: app-update-dark-colors -->

The same variables in dark mode. A variable set only in colors keeps the preset's dark value. Give
each color you change in colors here too: the app follows the device's mode.

<!-- section: app-update-fonts -->

body is the text font and heading the h1 to h6 font, each sans (DM Sans), system, serif or mono (the
device's own fonts), replacing the preset's font; null restores the preset's.

<!-- section: app-update-radius -->

The corner radius of cards, buttons and fields, such as 0.75rem; 0 gives square corners.

<!-- section: app-update-mode -->

The color mode the app opens in: light, dark, or system, the default, to follow the device.
