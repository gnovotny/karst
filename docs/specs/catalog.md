# Catalog

## Scope

The catalog is the Solid component library projects build with and the template machinery that
writes catalog code into a project or a program. It owns:

- `karst/catalog`: the public component and utility roster, its membership and its exports;
- the catalog knowledge served to the product agent (the `catalog` guidance topic);
- `karst/templates` and template authoring: holes, slot tables, slot kinds and fill-time
  sources; library templates, derived element templates, stubs, project templates and starters;
- filling: specialization, type checks of fills, capture-free naming, placement and covered fills;
- the library templates' contract: record composites, links, labels and live refresh;
- template instances: the instance and member records, seals, versions, status and updates;
- blueprints, assemblies, parts, overrides, borrowed collections and recipes;
- the catalog operations offered to the product agent and the classifier;
- generative application UI: `<Program>` mounts and handles, mount site context,
  `await_program` forms, questions from generation runs and the input templates.

Catalog CSS, the catalog theme (`karst/catalog/theme.css`), the two catalog CSS modes and the
class-string styling carrier are [Styling](styling.md)'s. Tool arguments and results,
`application_write`, areas, NF operations and the application conversation API are
[Authoring surface](authoring-surface.md)'s. The NF kinds that hold instance and assembly records,
their printer and parser are [NF / IR](nf-ir.md)'s. Covered fills enter the project gate owned by
[Preparation & admission](preparation-and-admission.md). Program lifetime, saving,
activation and state transfer are [Execution](execution.md)'s. The classifier's controller, its
questions and its use of templates are [Classifier](classifier.md)'s. Collections,
`relationshipOptions`, record-route admission and live refresh are [Data](data.md)'s. Native
intrinsics are [Authored dialect](dialect.md)'s.

Code:

- `packages/catalog/src/`: `index.ts` (the public barrel, generated), `solid/` (components,
  composites, Formisch, `record-routes.ts`, `app-config.ts`, `question-forms.tsx`, `input-form.tsx`),
  `solid-roster/` (`public-surface.ts`, `catalog-entry.ts`, `knowledge.ts`, `types.ts` and the
  generated knowledge), `templates/` (library templates, `hole.ts`, `elements/*.gen.tsx`,
  `tables.gen.ts`), `stubs/`, `blueprints/` (`define.ts`, one module per blueprint),
  `recipes/` (`define.ts`, one module per recipe), `shown-text-props.ts`.
- `packages/nf-core/src/`: `template-holes.ts`, `template-grammar.ts`, `template-type-facts.ts`,
  `instance-record.ts`, `assembly-record.ts`, `catalog-record.ts` (digest and marker grammar),
  `catalog-records-file.ts` (`karst.records.json`).
- `packages/nf-transform/src/template/`: `prepare.ts`, `fill.ts`, `place.ts`, `module-stem.ts`, `type-facts.ts`,
  `expression-enumeration.ts`, `node-map.ts`, `input-form.ts`, `specialization.ts`; `packages/nf-transform/src/`:
  `inline-result-type.ts`, `instance-markers.ts`, `instance-marker-verification.ts`, `instance-projection.ts`,
  `catalog-record-nodes.ts`.
- `packages/project-service/src/`: `library-templates.ts`, `template-expression-check.ts`, `program-template-fill.ts`
  (the one fill adapter), `catalog-instance.ts`, `catalog-blueprint.ts`, `recipe-expansion.ts`, `catalog-serving.ts`,
  `program-questions.ts`, `template-form-create.ts`, `program-mount-context.ts`, `program-ids.ts`,
  `program-generation.ts`, `catalog-record-writes.ts`.
- `packages/authoring/src/`: `solid-catalog-surface.ts`, `project-template-fill.ts`,
  `catalog-instance-marker-inventory.ts`, `catalog-source-evidence.ts`, `catalog-record-resolver.ts`.
- `packages/client-runtime/src/programs/`, `packages/client-runtime/src/image/program.ts`,
  `packages/browser-shell/src/program-controller.ts`, `packages/client-compiler/src/compile/program-sites.ts`.
- Generators: `pnpm catalog:regen` runs them (`scripts/catalog.mjs`; `--check` reports drift);
  `pnpm catalog:verify` adds typecheck, tests and an optional browser proof.

## Contract

### Public package surface

| Specifier | Contents |
|---|---|
| `karst/catalog` | Every component-valued export of the production UI closure plus the utilities `PUBLIC_UTILITY_EXPORTS` names (Formisch form state and `v`, `validateFormStep`, `cn`, the motion values, `readableLabel`, `pluralLabel`, `provideApp`, `pageTitle`, `listHref`, `recordHref`, `filterBarQueryWhere`, `showToast`, `showToastPromise`, `useScroll`, `useSidebar`, `colorMode`, `setColorMode`), and the types `AppConfig` (`name?`, `title?`, `description?`, `tagline?`, `footer?`, `navLayout?`) and `RecordColors` (enum value colors as `{ key, value, color }` entries, which templates annotate their `colors` constants with). `provideApp(app)`, called in the entry's body, records it in the realm record `Symbol.for("karst.app-config.v1")` `{ revision: 1, current, listeners }` (`app-config.ts`); `pageTitle(page)` is `"<page> - <name>"`, or `page` without a recorded name, and follows a later `provideApp` in a tracked scope. A render realm answers `current` per render (`server/ui-render.ts`). |
| `karst/catalog/logic` | Pure template helpers (`src/logic/`, no JSX, standard globals only): `filterBarWhere(filters)` returns `filters` when it is `{}` or a filter bar's `{ and: [...] }` (each entry one field's `in`, `equals`, `exists`, or Date or number bounds), else throws KST_COLLECTION_OPERATION_INVALID `invalid-filter`. `calendarRangeWhere(dateField, range)` returns `{ [dateField]: { greater_than_equal, less_than } }`, UTC midnight of the day before `range.from` and of two days after `range.to`, when `range` is exactly `{ from, to }` of real `YYYY-MM-DD` days, `from` not after `to` and at most 42 days, else throws the same `invalid-filter` error at path `range`. `dateBucketKeys(timeZone, bucket)` builds one zoned formatter and returns `{ ok: true, key(value) }`, whose labels `CollectionChart`'s loader and `RowsChart` group by (day `YYYY-MM-DD`, week the zoned Monday, month `YYYY-MM`, a non-date `(null)`), or the KST_INVALID_TIME_ZONE `invalid-time-zone` refusal value. `recordSlug(value)` is a text value's URL form: accents dropped (NFKD, marks removed), lowercase, each run of characters other than letters and digits one `-`, none at either end ("Crème brûlée!" is `creme-brulee`; a value with no letter or digit is ""). One build; server code imports it too. |
| `karst/catalog/theme.css`, `karst/catalog/themes/<id>.css` | The catalog theme, and one theme per id of `themes.gen.ts` ([Styling](styling.md)). |
| `karst/templates` | `hole`, `optionalMember`, `instanceKey`: authoring markers that throw when executed; `type LucideIcon`, the icon fill marker. |
| `karst/programs` | `<Program>` and its types. |

`public-surface.ts` classifies the non-component runtime exports: public utilities, private
runtime values (`buttonVariants`, OTP presets, `useIsMobile`) and excluded source scopes (internal
helpers, vendored detail, other type-only exports); `PUBLIC_TYPE_EXPORTS` names the public types, which
`nf-transform`'s type roster repeats. Components are detected by the checker; each declares its facts in a
`<module>.catalog.ts` sidecar (`catalogEntry`). There is no `@karst/catalog/solid` alias and no project-facing
internal subpath. Installed declarations keep the selected module graph, including private type scopes, namespace
imports and export aliases; relocated internal files are declaration dependencies, not package subpaths.

CSV import (`CsvImportAction`, `solid/composite/csv-import.ts`) parses with the package-internal
`src/csv.ts`, which has no subpath export, runtime membership or guidance. `parseCsv(text, limits)`
reads commas, LF or CRLF records, quoted cells with doubled quotes and line breaks, and an optional
BOM. It skips empty lines anywhere; a line holding `""` or `,` is a record. The header cells must be
non-empty and unique, and every data record must match the header width. It returns the header and
data records, each with its one-based record number in the file, or `{ok: false, reason, row?,
column?, limit?}`. `reason` is one of `empty-source`, `bounds-bytes`, `bounds-rows`,
`bounds-columns`, `bounds-cell-bytes`, `nul`, `bare-cr`, `lone-surrogate`, `unquoted-quote`,
`unterminated-quote`, `inconsistent-record-width`, `empty-header` or `duplicate-header`. The caller
sets the data-row limit (the import passes its 500-row cap); `limits` may also override the
defaults of 1 MiB, 64 columns and 4 KiB per cell. `parseCsvImport` maps each refusal to KST_CSV_IMPORT_REFUSED
(`row-cap`, `header-mismatch` or `invalid-csv`). A `text` cell is returned untrimmed; every other
cell converts after trimming Unicode white space: a number in decimal or exponent form (`+1`, `.5`
admitted; finite only), a boolean `true` or `false` in any letter case, and a date as
`YYYY-MM-DD`, returned as a `Date` at UTC midnight.

### Starters

A starter (`starters/<name>/`, `readStarter`) holds `src/` (`.ts`, `.tsx`, `.css`, with `src/app.tsx`), optional
`public/**` files (no starter declares an icon; the shell's default favicon shows) and an optional
`starter.json`: exact-version or `https:` `dependencies` and an `execution` `configuration`, nothing else. Create, Reset
and karstbox bundle apply both ([Project](project.md#create-upgrade-and-eject)); `starterContentHash` adds them. A
page in the `empty` and `ui-demo` entries sits in a native `Errored` whose `ErrorState` fallback keeps the nav.

### Knowledge

`@karst/catalog/solid-knowledge` (`knowledge.ts`, schema `solid-catalog-knowledge-v1`)
is private teaching and membership data: entries of kind `component`, `family`, `utility`,
`composite`, `crud` and `example`, checker-derived declarations and focused props, descriptions,
directory sections, family guides with one verified example each, and `runtimeMembership`
(disjoint component and utility name lists; an export in both refuses `invalid-knowledge`).
TypeScript remains the API authority. Its id is
`b3:` over the canonical value (domain `solid-catalog-knowledge-id-v1`).

A component fact (`CatalogComponentFact`) may declare `requires: "authEnabled"`, a
`CatalogCapability` named as the deployment flag; its entry carries it. `SignInForm`,
`UserMenuView` and `InviteForm` declare it.

`project(policy)` returns a projection for a serving policy `{ prompt: { mode }, retrieval,
capabilities }`. `capabilities` lists the capabilities the deployment holds (`CATALOG_CAPABILITIES`
is all of them); an entry requiring another is withheld from the prompt, the index, every section
and every `available` list, with its runtime component row and every relation to it. A policy
without `capabilities`, or naming an unknown one, refuses `invalid-policy`. `runtimeMembership` and
the knowledge id are not filtered; `served` is the knowledge the projection serves.

| Mode | Prompt text |
|---|---|
| `abridged` | The grouped directory: every family, standalone component and utility by section. |
| `omitted` | Nothing. |
| `full` | Every entry and the complete declarations, up to the 64 MiB MCP frame limit; internal only. |

A prompt over its mode's ceiling (the 64 MiB frame limit, 0 for `omitted`) refuses
`SolidCatalogKnowledgeError` `prompt-overflow`; a guidance section over the frame limit refuses
`guidance-overflow`. The projection id is `b3:` over the knowledge id, the policy and the prompt
text (domain `solid-catalog-projection-id-v1`).

The agent prompt embeds no catalog. `createProjectCatalogServing` (`catalog-serving.ts`) composes the projection
with generated guidance once per startup; prompt construction and live `get_guidance` use the same
composition, and the catalog topic is advertised exactly once. The projection holds the capabilities
of the generated guidance's posture (`catalogCapabilitiesOf`; the pre-capability surface holds all),
so with auth disabled the topic omits the three auth components. The projection's knowledge id must
equal the membership surface's: both name the whole canonical knowledge, and the posture enters
only the projection id. The `directory` section serves the
grouped directory and the usage fragments (`solidCatalogUsageFragments`), and a first client edit
must read it. The whole index is about 47 KB; it only finds the topic that teaches a missed name.

`get_guidance({ topic: "catalog" })` returns `directory`. With `section` it returns an entry, a family card, a `/full`
closure (`component/<name>/full`, `utility/<name>/full`, `family/<name>/full`), or the copy text of `RecordListView` or
`RecordDetailView` (`component/<Name>/source`, or `/source` after its entry id), which no listing names: the source with
relative imports rewritten to `karst/catalog` and checked by `gen-composite-copies.mts`. An export name resolves to its
entry. A miss returns `unknown` with the available ids or `ambiguous` with the candidates.

`SolidCatalogSurface` (`solid-catalog-surface.ts`) copies the membership into two sets pinned to
the specifier `karst/catalog`, with a membership id over both. Authoring recognises a catalog
component only by an exact named import from that specifier whose imported name is a member.

### Templates

A template is an exported declaration in a module that imports `hole` from `karst/templates`.
Holes are recognised by resolved binding to that export; a shadowing local refuses. The markers:

- `hole<T>(name, spec?)`: a slot of type `T`. `spec` (`HoleSpec`, an object literal of literal
  members) may set `kind`, `of` (the upstream slot), `provides` (a parent fill passed to matching
  child slots), `rows`, `templates` and `from` (library only), `filter` (which schema fields are
  offered), `required`, `doc`, `pointer` and `when`. `when: "<slot>=<value>"` on an optional slot
  names a literal-union or boolean slot and a member of its type; preparation refuses another slot
  or value. A fill of the slot while the named slot is filled with another member refuses KST_TEMPLATE_FILL_TYPE_MISMATCH
  naming both; an unfilled named slot does not refuse. An `instance.update`, its upgrade and
  replace repairs included, drops such a fill it carries over from the record (under a top-level
  slot the update does not send) instead: it rendered nothing. One the update sends refuses.
- `optionalMember(enabled, value)`: an object member, array element or whole attribute value, kept
  as `value` for `true`, else removed with the imports only it read. `enabled` is a literal boolean
  hole; preparation refuses one with `of` or `from` unless it has both (library-derived).
- `instanceKey()`: replaced by a string literal unique per instance and member address, used as
  a Router `query` key so two instances never share a cache entry. Not a slot.
- `type LucideIcon`: a hole type, or a member type within one, that takes a Lucide icon name.
  Recognised by binding (`templateIconLocalsV1`); the slot fact stays opaque text, and its type
  node says where the icons are.

The declaration's leading JSDoc becomes the template's description; `@page collection`,
`@page record` or `@page layout` in it marks a page template. A template whose body declares a
`collection(...)` is a collection preset.

`prepareTemplate` (`prepare.ts`) turns a template into a `TemplateSlotTable`: the template NF with
placeholders, its imports, slots, state sites, optional members, instance-key sites, the preset
and page facts and the description. Each slot row has an id, occurrences (path, placeholder,
placement `prop`, `child`, `property-key` or `expression`), the scope visible there, `required`,
`dependsOn`, the spec fields, and its kind and type fact. Types are spelled facts in a closed
language (`template-type-facts.ts`: string, number, boolean, date, literal unions, nullable,
optional, objects) or opaque text that only the installed checker reads.

| Slot kind | Filled with |
|---|---|
| `external-reference` | An exact module or package export. |
| `literal` | A JSON value, a template default or a source-supplied value. |
| `field-path` | A field of the collection or row type it depends on. A slot whose `filter` is `relationship` or `relationship-to` lists a relationship by its stored key (`classId`) and takes its name (`class`) as that key: completion and `template_read` read the stored key (`libraryRelationshipKeyedFillsV1`). A multiple enum is no candidate of a slot of one value (filter `enum`, `enum-or-boolean`, `groupable`, `comparable`, or `sortable`: a sort or title field, any field but a multiple enum); naming it refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED saying it holds several values. |
| `child-template` | One filled child template. |
| `child-list` | An ordered list of filled child templates. |
| `scope-binding` | A binding the enclosing template introduces. |
| `expression` | A typed expression over the bindings in scope. |

Fill-time sources (`from`, `libraryTemplateSourceV1`) supply candidates, defaults or checks that
depend on the schema or the route table: `related-collections`, `row-keys`, `text-fields`,
`field-tones`, `where`, `filter-fields`, `edit-fields`, `create-fields`, `form-steps`,
`number-aggregate`, `group-order`, `field-colors`, `field-decimals`, `date-bucket`, `comparison-operators`,
`collection-title`, `collection-fields`, `chart-data`, `route-links`, `route-params`,
`param-routes`, `input-form`, `input-form-steps`, `filter-date-time`, `filter-presets`, `count-cards`, `aggregate-columns`, `field-labels`, `field-label`, `asked-fields`, `badge-fields`. The host
fills a sourced slot the caller leaves out, except under `collection-fields`,
`comparison-operators`, `route-params`, `param-routes`, `chart-data`, `text-fields`, `badge-fields`,
`filter-date-time`, `filter-presets`, `count-cards`, `aggregate-columns`, `field-labels` and `asked-fields`, under `collection-title` when the collection declares no
title, and under an optional `filter-fields` slot. A `collection-fields` link field whose `collection` is no name (`{ref: n}`, which only a `collection.create` or field add takes) refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED with the first 10 of the schema's collections as `candidates`. `field-label` has no default of its own: a page's labels fill it when they name its field. `template_read` shows a required `filter-fields`
slot left out with `default: "every field"`. A `filter-fields` slot whose `kind` union names `relationship` also takes
relationship fields by stored key; an enum entry's left-out `options` and `colors`, and a multiple enum's `multiple`,
are filled from the schema. A `filter-date-time` value names date entries of the template's `filter-fields` list (a
left-out list as its completed default) or date fields of its `filter-presets` conditions, each once; another name
refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED at that entry. A `where` gives a multiple enum only `includes`,
`includes_any` or `exists`. A `filter-presets` value takes `FilterBar`'s preset form over the schema, a relationship
condition by the relationship's name or stored key, rewritten to its stored key, a multiple enum's `{ includes }` to
`{ includes_any: [it] }`; another refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED at
`filterPresets.<i>.conditions.<j>.<field>` or the preset part that fails, its reason naming what fits (an unknown
field's candidates name each relationship by name, marked `({ exists } only)`). A `where` value is a JSON `Where` over the collection's stored fields: operator objects, a bare value as `equals` (`{ status: "open" }`, except on a json, blob or date field), and nested `and`/`or`; another refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED at the part that fails, a bare value at its field. An operator its field lacks (`notEquals`) is refused with the field's operators, closest to it first (`not_equals` first), and a `where` slot given an expression with the literal it takes. A `count-cards` value (`DashboardPage`'s `counts`) is a non-empty list of `{ label, where?, description?, href? }`, each `where` checked as a `where` source's and each `href` a path of the app (a leading `/` not followed by `/` or `\`), which makes the card a link; another refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED at `counts.<i>` or the part that fails. A `badge-fields` value (`RecordList`'s `badges`, CRUD's `badges` parameter) is a list of `{ field, label }`, each a boolean field once with a non-blank label; another refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED at `badges.<i>` or the part that fails. `RecordListView` shows each label as a secondary `Badge` after the title, in the table and on cards, while the row's field is `true`; a field add adds none. A page's `labels` (`field-labels`, labels by field name or a link's stored key; `CollectionPage`, `RecordPage`) and `askFields` (`asked-fields`, field names with a form input, each once; `CollectionPage`) print no code: completion writes each label into the field lists over the page's collection under it (create, edit and filter entries' `label`, columns' and details' `header`, filling a left-out RecordDetail `fields` with every stored field, and a left-out `field-label` slot, one field's label `of` its field path such as `ChangeFieldAction`'s `label` and `RecordKanban`'s `statusLabel`, with that field's) where the entry still reads a default (the field's readable label, or its stored key, as a left-out CSV export's columns are headed), so a header or label the author gave ("Written by") stays, and completion narrows each `CreateRecordAction` form under it to the asked fields in order before its `steps` are checked (an asked field a given form lacks takes its default entry; other fixed entries stay); an unknown, duplicate (by stored key) or input-less entry refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED at `askFields.<i>`, a blank label or unknown field at `labels.<field>`, a required field without a default left out at `askFields`. A record holds the completed lists and labels, so an `instance.update` that changes either, or the field a `field-label` slot is `of`, drops each carried list or label equal to its default under the old settings, to be computed again, and turns the labels the old settings gave in any other list back to their readable labels first (`libraryPageListsReleasedV1`).
`related-collections` has no default and is required in effect; its refusal's reason says whether the given collection has no relationship field to the upstream collection or does not exist yet, and a read reports that slot once; `row-keys` is required only
when the slot is required or an expression. A `row-keys` entry whose `key` is no stored field refuses at `<slot>.<i>.key`, its reason naming the collection's keys, on a template with an `aggregate-columns` slot that a value computed from linked records (a count, total, extreme, or a field of the latest or earliest one) goes there in the same update, with a `latest` entry under the refused key and header over the first collection by name that links to the list's and has a number or date field (its first date field, else number field, as `orderField`; its first other text, number, boolean, date or enum field, else that one, as `valueField`), and that any other value is a `source_edit` of the instance's module computing it in the list's query and adding the column in code. On such a template, an entry refused at an unknown member or at its `key` that has an `aggregate` member (which the row-keys shape lacks) refuses instead saying it is an aggregate column, which goes in that slot, and printing the entry to add there: the entry without `kind`, read as an `aggregate-columns` entry is read once more (below) where one reading exists, its members in an aggregate column's order; when that entry still has members no aggregate column has, or lacks a required one, the reason gives the column's form and names them to remove or add (`aggregateEntryMove`, `library-templates.ts`). Other members alone (`relatedCollection` with `valueField` may be a lookup) and a template without that slot keep the reasons above; nothing is applied; `create-fields` entries sent as field names refuse at the slot, printing the entries for those names (else one example entry).

Template kinds:

- **Library templates**: `packages/catalog/src/templates/*.tsx`. `gen-template-tables.mts` prepares each at build into
  `tables.gen.ts`: module, export, version and basis (table format version, normalization version, table hash), and
  `requires` when a `karst/catalog` component the template imports declares one. `SignIn`, `UserMenu`, `InviteMember`
  and the element templates `SignInFormElement`, `UserMenuViewElement` and `InviteFormElement` carry `authEnabled`. The
  project service's template ports hold only the records its posture serves (`servedLibraryTemplateRecords`), so with
  auth disabled `template_search`, `template_read`, fills and blueprints never see them: `template_read` or
  `instance.create` of one refuses KST_TEMPLATE_NOT_FOUND `template-not-found`, and an instance placed while auth was
  enabled reads `item: "missing"`, so its updates refuse KST_TEMPLATE_VERSION_UNAVAILABLE. A hand-written import of the
  component still admits; `SignInForm` then says auth is disabled and the other two render nothing. No library blueprint
  or recipe names such a template, so neither is filtered.
- **Derived element templates**: `templates/elements/*.gen.tsx`, generated from catalog
  components by `gen-derived-element-templates.mts`, then prepared as library templates. A
  `@binding` prop becomes a `scope-binding` slot; the one row-array prop becomes the `rows`
  binding; keyed literals take `of: "rows", from: "row-keys"`. A component or prop that cannot be
  derived is excluded with a recorded reason (`ElementExclusionReason`).
- **Stubs**: the catalog's stub modules (the library ships none), prepared under `stubs/`. A stub is
  starter code: it fills like a template and writes no instance record.
- **Project templates**: exported declarations in project source that use `hole`, addressed as
  `<path>#<export>` and prepared on first fill.

### Library templates

Record composites name their row keys. `RecordCards` takes a required `titleKey`, an optional
`descriptionKey`, optional `fields` (`{ key, header }` lines under the description, each its header
then its value) and an optional `titleHref(row)`; a string wraps the card title in an anchor. A field
the card already shows gets no line: the title, the description, a badge's field, and the `groupBy`
field unless the row's value is a date, whose heading names only its day, week or month. An empty
value gets none either. Plain text in the lines passes clicks to the title's link.
`RecordList`'s `detailField` is optional; without it the default columns are the title alone and
cards have no description.

`RecordList`, `RecordKanban`, `RecordCalendar`, `RecordDetail`, `RelatedRecordList`,
`RecordComments`, `DataSource`, `CountCard`, `AggregateCard` and `CollectionChart` load through a component-scoped
`withLiveRefresh(query(async (...) => { "use server"; ... }, instanceKey()))` read in an async
`createMemo`. No template carries a `refresh` binding or slot. Live refresh semantics are
[Data](data.md)'s.

`recordHref(collection, record, from?)` returns the href of a record's page in the running revision,
or `undefined` when no route declares that collection's record page. A record page's one parameter is `:id` or a
unique text field (`/recipes/:title`); `record` is the record's id, which fills only an `:id` page, or the record,
which fills `:id` with its id and any other parameter with the `recordSlug` of its member of that name (`Banana
bread` fills `/recipes/banana-bread`; a record whose value has no slug has no link there); the value is URL-encoded.
`listHref(collection, from?)` returns the list page: a leaf route whose component declares the
literal `info.list` on a full path without parameters. Both read the realm registry
`Symbol.for("karst.record-routes.v1")`, `{ revision: 1, current, lists?, listeners }`, which maps
a collection to full path patterns in route order. With several patterns, `from` (a pathname)
picks the one sharing the most leading segments (`:param` and `*` match any segment); ties and an
absent `from` pick the first. Read in a tracked scope, both follow the registry: a successor
revision that adds, moves or removes the route recomputes them without remounting. With several
pages, `from` picks among those the value fills. Who publishes the registry is
[Client delivery](client-delivery.md)'s.

- `CollectionPage` and `DashboardPage` provide a `pathname` scope binding (`useLocation().pathname`); `RecordList` and
  `OpenRecordPageAction` take an optional `pathname` binding and link the first route when it is unbound. They import no
  `@solidjs/router`. `RecordPage` provides `listPath`, the list page `listHref` picks from its pathname, and `toList`,
  which navigates there; `RecordDetail`'s optional `listPath` binding (bound by default under `RecordPage`,
  [Filling](#filling)) and `RemoveRecordAction`'s optional `after` binding take them. The `CRUD` and `RecordPages`
  blueprints bind `pathname` and `listPath`; `CRUD` binds `after` to `toList`.
- `RecordList` links the column whose key equals `titleField` and passes `titleHref` to its cards; its boolean `titleLinks`
  slot (default true) turns both off, and its derived `titleLinked` (`title-links`, false only then) leaves `titleHref` out
  of the code. MasterDetail sets `titleLinks` false; `CRUD`, `RecordPages` and `TaskArea` set it false while `withRecordPage` is off, as `CRUD`'s `readOnly` part does while `readOnlyTitleLinks` is off. A blueprint page part whose `list` has it false under the parameter defaults (`readOnly`) writes no `info.list` (`unlisted`), so its collection's record page returns to another list page. A relationship `titleField` shows its label without the related record's link.
- `OpenRecordPageAction` renders `<ActionButton href>Open</ActionButton>` to the record page, and
  nothing without one; the `CRUD` and `RecordPages` blueprints leave it out of lists, since titles link. Its optional
  `row` binding passes the record to `recordHref` in place of `rowId`; `RecordList`'s `rowActions` and `rowButtons`
  and `RecordKanban`'s `cardActions` provide `row`, which the host binds. `RecordList`'s title links pass each row,
  `RecordCalendar` each event's record. `OpenRecordAction` selects into a Selection.
  `OpenRouteAction` links to any leaf component route with exactly one `:param` and no `*`
  (source `param-routes`), filling the parameter with the URI-encoded row id.
- `RecordPage` reads `params.id`, or with its optional `slugField` (a `field-path` slot, filter `text`) the URL
  parameter of that field's name: a live server read of every record's id and that field (`find`, `select`,
  `limit: null`) keeps those whose field's `recordSlug` is the value. One gives the id its `id` binding holds; none
  gives none (the detail's empty state, "No record selected."); two or more give none and an alert, "Several records
  share this address. Rename one to show it here.", so a URL never shows another record. The fold leaves that read out of an `:id` page. It keeps
  the id it last resolved for the same value, so a page whose own record's value is edited keeps showing that record. A page fill's
  derived URL ends with `/:<slugField>`, and an explicit `routePath` without that parameter refuses
  KST_RECORD_PAGE_PATH_WITHOUT_ID with `param`, as does an update giving a placed page a parameter its route lacks.
- `DetailList` without `fields` lists the record's keys except `id` and `_`-prefixed keys, labelled by `readableLabel`
  (`prepMinutes` reads "Prep minutes"); form, filter and import labels and blueprint column headers use the same rule.
  `RecordDetail` prints one `RecordDetailView` element, its optional `fields`, `aggregateFields`, `actions` and
  `menuActions` as attributes; the head is the title (`_label`, else the id), `actions`, then an `ActionMenu` of
  `menuActions`. With `listPath` bound the head is a path (the plural collection label linking to the list, a chevron,
  the title as `h1`) and a loaded record renders `<Title>{pageTitle(title)}</Title>`; unbound, an `h2`.
- `CollectionPage` (`max-w-screen-2xl`) and `RecordPage` (`max-w-5xl`) render a centred container; the list
  page is headed by its optional `title` slot, else `pluralLabel(collection)` (the readable label plus `s`, `es` after `x`, `z`, `ch`, `sh`, consonant `y` to `ies`; a label ending in `s` stays; a short list gives the last word's irregular plural, `person` "People", and keeps an uncountable one, `equipment`) with its optional `actions` child list (which
  provides the collection) at the heading's end, its optional `description` a line below, and titled `<Title>{pageTitle(pluralLabel(collection))}</Title>` ("Tasks - Task Tracker") or by `title`. Its optional closed-set `width` (narrow `max-w-3xl`, wide `max-w-[120rem]`, full `max-w-none`, else `max-w-screen-2xl`) and `headingSize` (large `text-4xl`, display `text-5xl`, else `text-2xl`) pick the container's and heading's class; `eyebrow` adds a small uppercase line above the heading and `footer` a centred line under the list. CRUD's and TaskArea's optional `title`, `description`, `createLabel` (CreateRecordAction's `label`), `width`, `headingSize`, `eyebrow` and `footer` fill them. An inline form among the actions takes its own full-width row after the description. TaskArea's `withPriority` and `withEdit` (default on) keep the priority field and column and the Edit actions; `createTitleOnly` and `inlineCreate` (default off) reduce the create form to a title input (`askFields: ["title"]`) and show it inline (`dialog: false`). CRUD's and TaskArea's optional `labels` fill both pages' `labels`; CRUD's `createFields` fills `askFields` and its `inlineCreate` fills `dialog` and `newHint` with its opposite (`not`). Placing a `CollectionPage` at a full path without parameters writes
  `info: { list: "<collection>" }` on its route; a `collection` update rewrites it.
- `RecordValue` takes an optional `label` and `href`. `DataTable`, `DetailList`, `RecordCards` and `RecordTimeline`
  read a row's `_labels[key]` from a `labels: true` read: the cell shows the label and links to the related record
  page, by id or, when the entry's `field` is that page's parameter, by the label, computed in the rendering scope; a row without the entry shows the raw value. `DataTable` sorts and searches
  by the label. `RecordList`, `RecordKanban`, `RecordCalendar`, `RecordDetail`, `RelatedRecordList` and `DataSource`
  read with `labels: true`.
- `RecordKanban` shows a `KanbanBoard` with a column per value of its enum `statusField` (filter
  `enum`), in schema order (`columnOrder`, source `group-order`), plus a "No <field>" column (its optional `statusLabel`, lowercased) while some record has
  no value. A drop or move runs one `update` of that field on that record in a `"use server"` function (null for the no-value
  column), then revalidates its loader. Cards follow `sortField` (default `titleField`); there is no order within a
  column. Its `cardActions` child list provides the collection, binds `rowId` to the card and is the board's `actions`,
  so `OpenRecordAction` there is a menu item that selects into a Selection. Its optional `cardFields` (`row-keys`) less
  the `statusField` entry are the board's `fields` (left out: titles only, a field add's default list of no columns).
  A `field-colors` slot `of` a collection holds every enum field's value colors, one `of` a field path only that
  field's (empty for a non-enum field, unfilled until filled); the board's `colors` is `of` its collection.
  A `field-decimals` slot `of` a collection holds each number field's declared `decimals` by stored key
  (`{ price: 2 }`), and under its own key each aggregate column or field (`aggregate-columns`) that sums,
  averages, takes the min or max of, or shows the latest or earliest linked record's number field with `decimals`
  (a count or `remaining` none; an average at least 2, so one of whole numbers shows 2.5), unfilled while none declares
  them; the fill computes it as it does `field-colors`. A sent value other than that refuses
  KST_TEMPLATE_FILL_COMBINATION_UNLISTED: a map of number fields to 0 to 10 names one `collection.field.add` listing
  each declared number field it changes, with its declared members and the digits sent (none for a field it leaves
  out); any other value is only to be left out. A recorded one is computed again on update. `RecordList`, `RecordKanban`, `RecordDetail`, `RowsTable` and `RelatedRecordList` pass it as their
  view's `decimals`, `CreateRecordAction`, `EditRecordAction` and `CreateLinkedRecordAction` (over its
  `relatedCollection`) as `CreateRecordForm`'s, whose number input then steps by `10^-decimals` and shows that many
  digits (Kobalte `formatOptions`), and `AggregateCard` formats its value with its `valueField`'s (an average with up
  to `max(decimals, 2)` digits).
- `RecordCalendar` shows an `EventCalendar` of its records on their date `dateField` (filter
  `date`). A date field stores instants, so the calendar decides over the records loaded for the
  shown days: days when every value is UTC midnight, else instants on their local day with a time,
  so one window can read as days and the next as instants. Its loader takes the calendar's
  shown days from the client and reads `{ and: [where, calendarRangeWhere(dateField, range)] }`
  (`limit`, earliest first), so each month or week reads only its own days and one past each end;
  the calendar calls it again after each move. Its optional closed-set `defaultView` (`month` or
  `week`, else month) is the calendar's `initialView`. Optional `select` and `selectedId` scope
  bindings take a Selection's: a click selects the record and the selected one is marked. Without
  `select` an event links to `recordHref`.
- `DataTable` (by `getRowId`, else row index) and `RecordCards` key rows by id: a refetch that
  replaces the row objects keeps each row's content mounted, with its local state such as an open
  Edit dialog. A column `cell` or card `content` runs once per row id and receives a read-only
  view of the current row, so tracked reads show the refetched values. `DataTable` keys columns by
  field (a repeated key by its use), so a picked sort stays on its field when the columns change
  and drops when that field's column goes.
- `RecordList` `columns` and `aggregateColumns` apply to both presentations. On cards,
  `RecordListView` passes its columns to `RecordCards` as its `fields`, aggregate columns last. A card leaves out
  the line, header included, of a column whose field it shows another way (title, detail, a badge, a non-date
  group); a write that sends such a column, other than the title's, saves with
  [KST_RECORD_LIST_CARD_HEADER_HIDDEN](diagnostics.md#a-cards-list-hides-a-column-header-the-write-sent).
- `RecordList` `aggregateColumns` (source `aggregate-columns`) adds a column per `{ key, header,
  relatedCollection, parentField, aggregate, valueField?, orderField?, totalField?, where?, emptyText? }` after `columns`: a collection linking
  to the list's, that link's stored key, `count` or a `sum`, `average`, `min` or `max` of a field of a kind it takes,
  `latest` or `earliest` (the text, number, boolean, date or enum `valueField` of the linked record with the greatest
  or least number or date `orderField`, the greater or lesser id among equal ones, a record whose `orderField` is
  empty skipped; the rollup `{ latest | earliest: valueField, by: orderField }`), each over the records the viewer may
  read, or `remaining`, a number `totalField` of the list's collection less a
  `count: "all"` of every linked record `where` matches (empty while the total is), and a `where` over its stored fields; `key` is no
  field or relation of the list's collection, has no leading `_` and is unique; `emptyText`, non-empty text, shows in place of an empty value (null, absent or "", never a 0); the row keeps the empty value, which a table sorts and searches by (`DataTable` and `RecordCards` take `emptyText` per column or field). Else KST_TEMPLATE_FILL_COMBINATION_UNLISTED at
  `<slot>.<i>.<member>` names what fits, a date field in `where` saying it takes `{ days: { from?, to? } }` counted from
  today or `{ months: { from?, to? } }` counted from this month; an entry with an unknown member refuses at `<slot>.<i>`, naming its unknown members and the required ones it
  lacks. Each entry is then read once more ([Application writes](authoring-surface.md#application-writes),
  KST_APPLICATION_WRITE_REWRITTEN), and the reading counts only when it changes the refused entry: `label`, `relationField`,
  `relationshipField` and `collection` read as `header`, `parentField` and `relatedCollection` when the member they name is
  absent (`collection` not when it names the list's own collection); `field` reads as `relatedCollection` when that is absent
  and `field` names a collection linked to the list's, else as `valueField` when that is absent and `field` names a field of
  `relatedCollection`; `aggregate: "total"` with a `valueField` reads as `sum`; with only entry members, a missing
  `orderField` of `latest` or `earliest` reads as the one number or date field of `relatedCollection` when that field is a date (a number may order by size or by time), a missing `parentField` reads
  as the one relationship of `relatedCollection` to the list's collection (none or two keep the refusal), and a missing,
  empty, `_`-leading, field-named or repeated `key` as `header` in camelCase, numbered from 2 when taken; two entries
  alike apart from their keys repeat one column, and keep the refusal. While a table shows them, the derived slots `rollups` (source `rollups`) and
  `aggregated` (source `has-rollups`, its `optionalMember` condition) print them as one bare literal `rollups` of the
  loader's `find` (`findById` for `RecordDetail` `aggregateFields`, the same entries after its `fields`), which types
  each rollup against the schema; each `relatedCollection` is a reads edge.
- `CreateRecordAction` and `EditRecordAction` `fields` take link entries
  `{ name, label, input: "relationship", required, collection }`; an omitted `fields` includes every
  relationship. Each renders a picker whose options the form's `loadOptions` attribute reads through
  `relationshipOptions` for the form's collection and the entry's name. `FieldFilter` names its
  relationship filter's field literally. A `fixed` entry holds a name, label and value. A `multiline` list
  shows text fields as text areas. `ImportCsvAction` and `InlineEditField` take no link entries. No create or edit form offers a date with `stampWhen`; a field add of only such dates reads `follows` at a form. An entry's wrong `input`, `options`, `colors`, link `collection`, `multiple` or `required` refuses at that member, naming the expected value. A multiple enum's entry carries `multiple: true`, completed when left out; `ImportCsvAction`, whose CSV cell holds one value, leaves an optional one out, takes a required one only as a `fixed` entry (else KST_CREATE_ACTION_FIELD_UNFILLED, whose fix names that entry), and refuses an input entry naming one.
- `CreateRecordAction` and `EditRecordAction` each print one `CreateRecordForm` element whose `fields` and `run` are attributes, and `loadOptions` while `fields` holds a link entry. With `loadInitialValues` the composite is an edit form: a secondary small button opening a dialog with a Save submit. Else `dialog` renders a create form behind a default-variant button with a plus icon, in a dialog with `RecordFormBack` and a submit reading `submitLabel` (default `Create`) in a `RecordFormActions` row; without it the form is inline and `label` is its submit text (default `Create`); `CreateRecordAction`'s optional `dialog` slot (default true) sets the prop. `label` is one optional slot and prop: the button text and dialog title, default `New` and `New record`, or `Edit`. `RecordFormButton` opens the dialog: an edit form loads the record on each opening, a create form keeps its draft across a Cancel; a save closes it and resets the form. While `unavailable` is set, a dialog or edit form's button is disabled under that text in place of `label`; `confirmation` heads a dialog with Done shown after each save; `menuItem={false}` keeps the button a button inside an `ActionMenu`. `EditRecordAction` reads the record with `labels: true`, and an edit dialog appends the record's `_label` to its title ("Edit Alex Rivera") unless the label is the id (a titleless collection). The dialog's description defaults to "Change the fields and save." for an edit form and "Fill in the fields." for a create form. The `RecordForm` parts stay public for a hand-written layout. A relationship entry without its own `loadOptions` loads through the form's, by its name; with neither its load fails. A part outside `RecordForm` throws.
- A file entry `{ name, label, input: "file", required }` takes a blob field, one per blob field in an omitted
  `fields`; other forms take none. `fileAccept` (source `file-accept`) maps its field to `"images"` (default),
  `"documents"` or either's MIME list, else refuses at `fileAccept.<field>`. With a file entry (`fileInputs`) the form
  gets `fileAccept` and `grantUpload`, a `"use server"` function that refuses a name with no file entry, else returns
  `Storage.grantUpload({ accept })` under the host's per-file limit; the input refuses another type, and a larger file
  only under `maxFileBytes`. Submit uploads each chosen file in field order, outside the write's action, then runs
  with `{ ref, name }`; a failure shows on its field; nothing runs. Edit shows the stored file; Remove saves null.
- A relationship input's options load as the field mounts, so a dialog's load starts when it opens.
- `RecordList`'s `titleField` has the `collection-title` source: omitted over a titled collection,
  the fill writes the title field and `template_read` reports that `default`; over an untitled one
  the slot is required. A later title change does not move a filled `titleField`.
- The `Collection` preset's optional `title` slot writes `collection(name, fields, { title })`;
  unfilled, the options argument is erased. `Tasks`, `Notes` and `CommentCollection` take an
  optional `name` slot (default `task`, `note`, `comment`); `Tasks` and `Notes` are titled by their
  `title` field. `template_search` and `template_read` show a preset as `collection: { name }`
  or `collection: { nameSlot, default?, titleSlot? }`. CRUD fills `title` from `titleField`.
  `columnsOf(fields, titleField)` includes relationship fields under their stored key. A borrowed
  collection part keeps its own title: the title is outside the KST_BLUEPRINT_COLLECTION_MISMATCH fit check and the KST_COLLECTION_UPDATE_NOT_ADDITIVE
  comparison; a create whose `titleField` differs from it saves with KST_BORROWED_COLLECTION_TITLE_KEPT.
  A `collection.create` takes its write's first later borrowing CRUD's `titleField`, not a multiple enum.
- `UserMenu` reads the caller through a component-scoped `query(async () => { "use server"; ... },
  instanceKey())` over `currentUser()`, without live refresh: the page revalidates every query when its
  user changes ([Accounts: Main path](accounts.md#main-path)), and passes `{ id, name, email }` or `null`.
  Its `UserMenuView` shows the name, or the email when the name is empty, and Sign out, which posts
  `/__karst/auth/sign-out`; only a 200 counts, and any other answer keeps the user shown with the
  answer's `message (CODE)`, until the user's id changes. Signed out, it reads `GET
  /__karst/auth/sign-in-view` each time it becomes signed out: a 404 means auth is disabled and it
  renders nothing; any other answer, or none, shows a Sign in link to the optional `signInPath` slot,
  by default `/__karst/sign-in?return=<pathname and search>`, marked `rel="external"` so the Router
  leaves it to the browser. The link renders only after that read, so server rendering shows none.
- `InviteMember` renders `InviteForm`, fills its optional `heading`, and passes the caller's id from a
  component-scoped query over `currentUser()`, as `UserMenu` does. Each time that id changes the form
  hides itself and any link it showed; signed out it asks nothing, and signed in it sends `status` to
  `POST /__karst/accounts/commands`, showing the form only on a 200: any other answer, or none, renders
  nothing. An admin's submit sends `create-invite` with `role` (`null` for none) and the email when one
  is typed, and shows the reply's `createdInvite.link` resolved against `location.origin`, with Copy,
  until Done, the next invite or a change of user; a refusal shows its `message (CODE)`. It sets no app
  roles ([Accounts: Account operations](accounts.md#account-operations)).
- `SignIn` renders `SignInForm` and fills its optional `heading` (default Sign in) and `returnPath`.
  The form reads `GET /__karst/auth/sign-in-view` once mounted and renders the gateway page's states
  from it ([Accounts: Sign-in page](accounts.md#sign-in-page)): no admin yet, password sign-in and
  Create account, email code with resend and Back, the set-password offer after a code sign-in, and
  one button per OIDC provider. Where an account can be created it offers the optional Name input with
  the page's hint, sending the trimmed value or `""`. It posts the page's bodies to the same routes,
  shows a known code's fixed words with the code, and disables its buttons while a call runs. A sign-in
  finishes with `get-session` and loads `returnPath` as a new document: `location.assign`, or, when
  `returnPath` differs from the current address only by its fragment, which `assign` would only scroll
  to, `history.replaceState` to it and `location.reload()`. `returnPath` defaults to the current path
  and search, and one the page's `return` rule refuses becomes `/`. A view answering 404 says accounts
  need `auth.enabled`; a coded failure, such as KST_ACCOUNT_STORE_UNAVAILABLE, shows its words and code, and any other
  failure says sign-in is unavailable right now with the status; each links to
  `/__karst/sign-in?return=<returnPath>`. It keeps no session copy.

### Template instances

Every create of a library or project template writes an instance record; stubs write none. The
records are NF nodes. Source text names each by id and digest in a one-line JSDoc marker; the body
lives in the source owner's record store, and the parser lifts the marker into the node through a
record resolver. Every other comment stays an ordinary source comment outside NF:

```tsx
/** @template-instance i:k3f9a07c21e r:5f0c1e9a2b7d4c3e8f6a1b2c3d4e5f60 */
export function TasksRecordList() { … }

/** @template-instance-member i:k3f9a07c21e c:7a1qmz 0 */
function TasksRecordListRowActions(props: { rowId: string }) { … }
```

The digest (`catalog-record.ts`) is `r:` plus 32 hex digits of BLAKE3 over `catalog-record-v2\0`
and the record's canonical JSON (`canonicalInstanceJsonV1` of the whole record, `id` included). A
root marker is exactly `@template-instance i:<key> r:<digest>` on one line, its tokens parted by
spaces or tabs (`INSTANCE_MARKER_BODY_V1`), printed as the declaration's last leading comment. A
JSDoc whose first token is a marker tag lifts only as a leading comment of a top-level declaration,
one per declaration and one declarator per variable statement. KST_TEMPLATE_INSTANCE_MARKER_INVALID refuses (`reason`,
`instance-markers.ts`): `malformed` for a marker anywhere else, a second marker, a body outside the
grammar (an inline JSON record or a marker split across lines included), a JSDoc whose marker tag
starts a later line than its first token, or a stored value that is not a valid instance record;
`unknown-record` when no stored record has the digest; `record-mismatch` when the digest's record
carries another id.

Each source owner has one append-only record store keyed by digest: a project's is the
`catalog_records` table of its history database
([Accepted history](accepted-history.md#recovery-and-reads)), a program's its `catalog-records/`
directory ([Execution](execution.md#program-store)). A project store can lose its latest rows to
an OS crash ([Accepted history](accepted-history.md#physical-store)) while text outside history
still names them; a parse of that text refuses KST_TEMPLATE_INSTANCE_MARKER_INVALID `unknown-record` (KST_ASSEMBLY_RECORD_INVALID for an assembly
record), whose repair removes the markers and keeps the code. Outside Karst a tree carries the records its
source names in `karst.records.json` ([Project](project.md#source-modes)). The file's
`joinCatalogRecordsFileV1` and `splitCatalogRecordsFileV1` (`catalog-records-file.ts`) are pure;
`split` recomputes every digest and refuses invalid JSON, another shape or schema, an invalid
record, a key that is not its record's digest, and any text `join` would not print byte for byte.

`InstanceRecordV1` (`instance-record.ts`) has exactly:

| Field | Meaning |
|---|---|
| `id` | `i:<key>`, unique per source owner (the project's source, or one program). A create derives the key, `k` plus 10 hex digits of a BLAKE3 over the fill request, past keys in use. Moves and renames keep it. |
| `item` | `library:<Name>` or `project:<path>#<Name>`. |
| `version` | The root template's version. |
| `fills` | The fill tree; each child row carries its own child key (`c:<key>`), `item` and `version`. |
| `overrides` | Assembly parts: `root/<slot>` or `<childKey>/<slot>` to `{ base?, value }`. |
| `assembly` | Assembly parts: `{ id, part }`, the backlink to the assembly record. |
| `privateNames` | Member address `<key>/<use>` to the template binders whose final name differs, keyed `name`, `name@<n>` (the nth binder of that name in the template's pre-order, n ≥ 2) or `(props)` (the props parameter a declared member gains). Absent when none differ; `template_instance_read` leaves them out. |
| `prints` | The writing fill's prints ([Filling](#filling)): `places` by member address, each `{slot, path, kind}` with `path` relative to the member's declaration, so moving or renaming a member keeps it; `decides`, sorted. Every filling write (create, update, assembly expansion and update) stores them; they hold only while the instance reads `clean`, and `template_instance_read` leaves them out. Absent after a merge that kept hand edits: no path of the fill names the merged code's nodes, and the record keeps its old seal, so the instance reads `diverged` anyway. |
| `seal` | See below. |

A member marker carries the instance id, the child key of the declared child it holds and the use
index (which occurrence of the template's child placeholder the declaration fills). Membership is
exactly the root plus the declarations whose member markers name the id; it is never inferred from
names, references, reachability or list positions.

| Id | Form | Commits to | Excludes |
|---|---|---|---|
| Template version | `v:` BLAKE3, domain `catalog-template-v1` | The prepared table with the root named `$root`. | Template locator, description, slot `doc` and `pointer`, placeholder ids. |
| Blueprint version | `v:` BLAKE3, domain `catalog-blueprint-v1` | The blueprint record. | Description, parameter docs. |
| Instance seal | `b3:` BLAKE3, domain `catalog-instance-seal-v1` | Each member's projected code (marker removed, own binding and member references replaced by address placeholders), the resolved identities of every import the members read, every record field. | `id`, `seal`, formatting, ordinary comments, member names and modules. |
| Assembly seal | `b3:` BLAKE3, domain `catalog-assembly-seal-v1` | `id`, `blueprint`, `params`, `parts`, `borrowed`. | `seal`. |
| Child key | `c:` + 6 base32 of BLAKE3(blueprint, part, node path) in an expansion; otherwise the caller's key, or for a child given without one BLAKE3(instance key, slot path, attempt), never a key the instance held | The node's place. | Its list position. |

The catalog-instance module computes seals per revision and caches them by record facts and the
member declarations' ids. A plan seals the records it writes on its final candidate in one run:
it applies its operations with the old records, and before anything prints, the run's `reseal`
callback (`NfOperationsInputV1`) reads each seal off its trees and replaces that record's root
marker in the changed modules. Its operations differ from the sealed list's in seal atoms alone,
and a seal is not part of the code a seal reads, so that run is the sealed list's run; the plan
asserts each seal reads the same on its outcome. A sealed record whose marker the run did
not hold (its module otherwise unchanged) runs the sealed list again. Runs that only read trees
(`applyNfOperationTreesV1`, or a working batch finished as `"tree"`: the same operations and checks
up to each changed module's issued NF, without printing) skip printing. A batch plan (`batchRun`)
is one working batch on the basis (`startNfOperationsV1`): area entries apply first, then each other
entry's operations after the entries before it. An entry plans on the candidate the entries before
it leave, read off a fork with the records their steps write sealed on it; that candidate prints
when the batch holds a removal or area entry (the module rule reads comments), else it is trees. An
entry that leaves that candidate's NF as it was is unchanged and adds no operations. A final pass on
a fork adds the page links as their own operations (a created page's `route.create` applies
without its link), the module rule's removals and the seals, and finishes: printed for a project
batch on its accepted revision, with the executor's options and record resolver; trees for a
program batch. A refusal of that final run (a page link, a module the rule removes) names the entry
that owns its operation (`owners`). A batch of one entry that is not an area entry, a create or a
removal has no candidate after it to read: its operations apply on the working batch itself as the
final run, and it is unchanged when that run leaves every module's NF as on the basis. When the
final pass rewrote a step the working batch applied (a
create planned again with navigation items, a removal's navigation update joined with the links),
or the seals ran again, the final list applies from the basis. After its basis check, a project
batch's authority run takes the printed run's outcome when it applied the same basis files array,
the same operation objects (the plan returns the run's own) and options (`sameNfOperationsRunV1`),
else applies again: an operand's trust is its object's, so equal content is not enough. A program's
applies again. A refusal only printing raises comes from that full run, a batch's from its authority
run, naming the entry that owns its operation (the plan's `owners`). A core applies a list it
applied before (each operation the same object: a step builds them once per record) once; a printed
run also serves trees. Status has three fields. An instance's `integrity` is `clean` or `diverged`
by seal; an assembly's is always `clean` (`SourceTargetCatalogAssemblyV1`), since text cannot change
a record.
The other two read the pins, the root item plus every child row of the fill tree: `item` is
`missing` when a pin does not resolve, else `version-unavailable` when one resolves at another
version, else `resolved`; `upgrade` is `available` exactly when some pin resolves at another
version, else `none`.

### Blueprints and assemblies

A library blueprint is one module in `packages/catalog/src/blueprints/` with a default `blueprint({ name, description,
params, parts })` export (`define.ts`). Parts are trees of `template(name, fills)` nodes; values may be `param(name)`,
`scope(name)`, `expr`, `columnsOf`, `multilineOf`, `not(toggle)` (a boolean slot's literal, the toggle's opposite), `falseUnless(toggle)` (`false` while the toggle is off, else unfilled), `whileSet(toggle, param)` (the toggle's value while the optional parameter is set, else unfilled) or a `{ module, export }` reference; `when(toggle, node)`
leaves a node out while the toggle is off (a part root's or a child's may name an optional parameter, kept while given, whose slots then read it as given). Parameter kinds: `param.collection`, `fields`, `field({ of, kinds?, unique?, defaultFrom? })` (`unique: true` takes only a field its collection's `fields` value or declaration declares `required: true` and `unique: true`, else KST_BLUEPRINT_PARAM_INVALID `kind`, or `id`, which fills no slot; `defaultFrom`, on an optional unique one, names a field parameter of the same `of`: left out, the parameter takes that one's field when it would take it, else `id`, and the assembly records that value, so a later declaration change re-plans no slot from it; with `kinds`, a value naming a field of another kind in its collection's `fields` value or declaration, or `id` (on a parameter without `unique`), refuses KST_BLUEPRINT_PARAM_INVALID `kind`, listing the fields of those kinds (a multiple enum, kind `multiple enum`, is of none, and the message says it holds several values); a name neither holds is the slot's KST_TEMPLATE_FILL_COMBINATION_UNLISTED against the candidate schema, its candidates only fields of those kinds; with `kinds: ["relationship"]`, a value naming a relationship of the `of` collection, in its `fields` value or its declaration, is expanded and recorded as its stored key),
`text`, `number({ min, max })`, `enum({ values })`, `toggle({ default })`, `json` (an object or list, only into `where`, `row-keys`, `count-cards`, `badge-fields` and `file-accept` slots, which check it at fill time), `component`, `labels({ of })` and `fieldNames({ of })` (`of` a fields parameter whose value they name fields of; `fieldNames` lists every required field without a default); any may be `optional: true`, and a value of null is not given (an optional parameter unset, a defaulted one at its default).
`gen-blueprint-tables.mts` evaluates each into `blueprints.gen.ts`, typed against `template-slots.gen.ts`. Part keys
are lowerCamel names; no key is privileged. The library holds `CRUD` (parts `main` (kept by `withListPage`, default on), `collection`, `record`, with `withReadOnlyPage` `readOnly`: a second `CollectionPage` of the records whose list has no actions, plain titles (linked while `readOnlyTitleLinks`), `pageSize` 100 and `readOnlyPresentation` (`table` by default, or `cards`) as its `presentation`; `groupField` groups both lists, `badges` badges both, `where` and `sortField` (a text, number, date, enum or boolean field) fill the `where` and `sortField` of both lists and the board, `sortDescending` (default off) both lists' (the board sorts up), `searchField` (a text field) the `main` list's, and `width`, `headingSize`, `eyebrow` and `footer` fill its page slots as they fill main's; and with `boardField` `board`: a `CollectionPage` under `boardTitle` with main's New and a `RecordKanban` over that enum field, the list's columns as `cardFields` and Open, Edit and Delete as `cardActions`, while main's rows lead their menu with a `ChangeFieldAction` of that field (without `boardField`, none); `slugField` (the `titleField`, so the URL follows the title, or a dedicated text field; either one the `fields` value or the declared collection declares `required: true` and `unique: true`, else KST_BLUEPRINT_PARAM_INVALID `kind`, whose message gives the `fields` entry with both, or, for a declared field, says to add them by `source_edit`; `id` for `/:id`; left out, `defaultFrom` `titleField`) fills the `record` part's `slugField` and the board's Open binds `row`; with `rowCreateField` the `readOnly` list's one row action is a `CreateLinkedRecordAction` over `rowCreateCollection`, its `label` `rowCreateLabel`, its `confirmation` `rowCreateConfirmation` and its `totalField` `capacityField`; a `rowCreateCollection` without a relationship to the collection when the create plans or reads refuses with the entry order that saves (`crudRowCreateOrder`): a `collection.create` of the collection with the CRUD's fields less `multiline` when nothing holds it yet, then the entry that gives `rowCreateCollection` the link (that entry of the write, a `collection.field.add`, or a `collection.create`), then the CRUD, which reuses the collection, with `rowCreateField` added when it has none; the link is named by `rowCreateField`, else by the creating entry's link, else after the collection),
`MasterDetail` (`main`), `RecordPages` (`main`, `record`) and `Dashboard` (`main`: a `DashboardPage` over an existing collection, `max-w-7xl`, its `counts` as `Statistic` cards two a row below `lg` and up to four a row from `lg` (a single card spans the row), one live server query counting each card's `where`, then a `CollectionChart` section headed `chartTitle`, else `<Plural> by <field>`, its bars' values as text while `chartValueLabels`, while `chartField` is set, and a `RecordList` table of the first `listLimit` records by `listSortField`, descending while `listDescending` (else by `titleField`, ascending), while `withList` is on; an empty section is hidden). Targets are derived: a blueprint whose parts include a
page or collection is project-only. When no component in the project can fill an optional `component` parameter (an
exported component other than the client entry's or a route's, as for a recipe), a refusal naming it, or the optional
parameter of the slot it pairs with (`pickerField` for `picker`), says both may be left out, not to give both or neither;
an application write then plans the create again without `pickerField` (KST_APPLICATION_WRITE_REWRITTEN).

A blueprint create writes an assembly: one module `<dir>/<kebab label>.assembly.ts` holding the
one-line marker `/** @assembly a:<key> r:<digest> */` (`ASSEMBLY_MARKER_BODY_V1`) that names its
record in the record store, plus an instance per owned part with an `assembly` backlink. The module
holds the assembly's area (its `@area` default, `application-areas.ts`). `<dir>` is `src`
on a project and `karst-programs/<programId>` on a program; the label is the first
collection a part names (a collection part's `name`, a screen's `collection`), else the blueprint
name, numbered as generated module paths are ([Filling](#filling)). The assembly id is `a:` plus a
key derived as instance keys are. `AssemblyRecordV1`
(`assembly-record.ts`) has exactly `id` (`a:<key>`), `blueprint` (`{ name, version }`), `params`,
`parts`, `borrowed` and `seal`. Each part is `{ state, instance?, placement? }` with state
`present` (requires `instance`), `off`, `skipped`, `detached` or `borrowed` (neither instance nor
placement). `borrowed` maps each borrowed part key to the collection it reuses. A read reports a
`present` part that no instance carries as `missing`, and the assembly's `upgrade` as `available`
when the blueprint's current version differs or any part's `upgrade` is. The record is the last
statement of its module's NF; the module may hold other code. The `@assembly` tag, as the
JSDoc's first token, makes a comment the module's record marker wherever it stands: between
top-level statements or inside one. A print writes it at the module's top. Its lift
(`liftAssemblyRecordV1`) refuses KST_ASSEMBLY_RECORD_INVALID with the reasons KST_TEMPLATE_INSTANCE_MARKER_INVALID has for a root marker, plus
`duplicate` and `operand`.

A recipe is one module in `packages/catalog/src/recipes/` (`TaskArea`, `Comments`, `LinkedRecords`, `ManyToMany`): an ordered set of
keyed `instance`, `assembly` and `append` entries in one area (an `{of}` area marked `optional` is that collection's
when it has one, else none), each optionally in `when(condition, ...)`, kept while its
toggle is on (off, under `not(toggle)`) or its optional parameter present, with blueprint parameter kinds but `json` (`labels({ fields })` naming its fields by a list) plus `param.area`, `param.instance` and
`param.collection({ fromArea })`; `param.text({ singularOf })` left out takes the singular of a collection parameter's
value (`singularKey`: recipes as recipe), and a left-out one equal to another's value refuses `missing`; `withField(fields, ...added)`
appends one or more fields to a `fields` value, each under the adopt rule below; `firstSet(...)` gives a placement or a name its first value that is set. A literal slot's arrays and objects may hold `param`, `firstSet` and `when` values, and a child list's item may be in `when(toggle, ...)`; expansion leaves out an unset array item or child, and the generator refuses an object member that may be unset.
`recipe.expand` in `application_write` checks parameter values (null or "" is not given for one that is optional or
defaulted), reporting every bad one at once (KST_RECIPE_PARAM_INVALID; a `component` parameter takes an exported
component other than the selected client entry's and a route's (a table row's, by identifier or `lazy` row, or a page
file's default export), and refuses either as `routed`; a parameter a route placement takes whole as its `routePath`
must be a static path, else `kind`; a `fields` entry naming the field a `withField` appends is its spec if it matches,
else `kind` ([rules](diagnostics.md#area-recipes))), and expands the recipe into ordinary entries: its `area.create`
first when it creates its area, then each kept entry, a recipe key reference rewritten to `{ref: n}` of its entry. In a
write, `collection({ fromArea })` also takes what an earlier `collection.create` or `CRUD` create makes, by name or
`{ref: n}` (a later one's refuses: move it first), and an `instance` parameter only a reference-free `append` uses
(`pageRefParams`) takes `{ref: n}` of an earlier `CRUD` create's record page, folded into that create like its related
lists. A left-out `instance` parameter takes its one candidate, saved or such a page (several: `missing`). A refusal of
a value its parameters compute names them as `slot` (or its member), `param` or `field` (only the area it creates).
Under file pages a page entry takes its URL's route file even when a page file serves it (below). Nothing records the
recipe. Its `roles` are construction-pool words: `collection`, `create form`, `edit form`, `list`, `record page`
(`gen-recipe-tables.mts` refuses others and repeats).

### Catalog operations

Reads are tools, and every change is an `application_write` entry. Arguments, results and refusals
are [Authoring surface](authoring-surface.md#application-writes)'s. Each runs on a project or
program source target and produces one source candidate.

| Tool or entry | Does |
|---|---|
| `template_search` | Lists recipes and blueprints with their parameters (`name`, `kind`, a `default`, or `optional: true` on one without a default that may be left out; one with neither is required), and templates (stubs omitted) without their slots and with only their description's first sentence. It takes no filter, so a listing always shows the recipes and blueprints. |
| `template_read` | A template's slots: type, doc, source, dependencies, default, candidates, scope; a blueprint's or recipe's parameters, marked as `template_search` marks them, with their candidates, and its parts. A child slot with more than 8 candidates reports `anyTemplate: true` instead of them. |
| `instance.create` | Fills one template with complete fills and a placement. |
| `template_instance_list`, `_read` | Instances with status and backlink; one record with its members. |
| `instance.update` | Changes fills, or repairs the instance (rebind, replace, upgrade). |
| `instance.detach` | Removes the markers and keeps the code. |
| `instance.remove` | Deletes the code, its JSX use, route row or page file (a layout page file refuses KST_REMOVAL_LEAVES_DEPENDENTS `file-page`) and menu item, and each module of its code left holding only imports (one with other code or comments stays, reported in `removal.kept`); a collection only when asked. |
| `assembly.create` | Expands a blueprint into its record and parts in one save; a request's `CRUD` create also lists its records on each relationship target's record detail (`related`). |
| `assembly_list`, `_read` | Records, parameters and part states. A parameter leaves out entries naming a field its collection's declaration no longer holds, as an update does (`blueprintDeclaredParamsV1`, nothing given); the stored record keeps them. |
| `assembly.update` | Changes parameters, placements (a page part's moves its page) or resolutions, or repairs the assembly (upgrade; skip or recreate a part; `replace` a missing record's marker). |
| `assembly.detach` | Releases every part, or one part. |
| `assembly.remove` | Deletes every present part's code and the record, with the module rule of `instance.remove`; keeps a created collection unless asked. |

The catalog-instance module (`createCatalogInstancesV1`) takes the exact basis files and the
adapter's item resolution, placement and history, and returns a plan: the complete operations and
files (records, members, call site), verification, and the source-site relation
(`catalogPairs`, `catalogResets`). `catalog-source-evidence.ts` binds that relation to the exact
predecessor and candidate sources.

A batch (`batchOn`, `program-template-fill.ts`) plans in one round while the installed checker confirms its guesses. A
checker query with no answer yet reads `ok`. The plan yields after each entry is planned, before it applies, and after
the page links (`batchRun`); at a yield with such queries the checker answers them, each stage prelude in one check.
When every answer is `ok` the plan resumes; otherwise that entry (or the page links) plans again on the same candidate
with the answers, guessing only for queries still unanswered: the entries before it read only answered queries. A
checker that answers none ends guessing, and that entry plans again with no verdict for every query not yet answered. So
the plan executed read only real answers. The outcome is that plan (V) when it plans. When it does not and the checker
answered at least one query, the batch plans once with no verdict at all (B): B's refusal or no change is the outcome
when it has one, else V's. The internal `guessVerdicts: false` plans without guesses, asking at each yield and planning
that entry again.

Only a project batch prepared in a call session (an `application_write` prefix or save) chains: it continues the
session's operations chain (`ApplicationBatchChainV1`), whose tip is the fold a batch of the call left after its
entries, before its final pass (the working batch, the entries' steps, checks and creates, the filler's create records,
the templates its entries resolved and its checker answers), with the created modules its printed final run wrote. A
batch extends the tip when it has the same basis (snapshot, profile, package types), its first entries, as folded and
lowered, are the tip's, and none after them is an area entry, a removal or an area-tagged create; it then plans and
applies only those later entries on a fork of the tip's working batch, checks each against the tip's entries, and runs
its own final pass, whose printed finish takes a created module's text and file from the tip's row when its issued NF
and import manifest equal the row's ([NF operations](authoring-surface.md#nf-operations)). Otherwise it plans from the
basis. A batch that plans becomes the tip, refused downstream or not, an area-only one included; one that refuses,
changes nothing, or is one entry applied as the final run itself (an element edit, an update) leaves the tip as it was.
Another writer's preparation on the target (another call's step or save, a dry run, a confirmation, a recovery, an
outside preemption) clears every other session's tip. Each decision is the mark `catalog.batch.chain` (`extended`,
`moved`, `not-appendable`, with the tip's and the batch's entry counts).

### Generative application UI

`<Program>` (`karst/programs`) takes exactly one of:

- `name`: a 1–128-byte string naming a place fixed in application source;
- `id`: a Program ID the application keeps as data;
- `question`: a `RunQuestion` issued to `onAsk`, excluding `name`, `id`, `entry`, `props`, `repair` and `ref`.

Other combinations, a malformed name or a blank id are a `TypeError`. A `name` or `id` mount also
takes `entry` (the client entry; the program's default entry when absent), `props` (forwarded live
to the entry), `fallback`, `onStatus` (every status change), `repair` (whether a stopped mount
offers Repair; default true) and `ref`. It renders its program when one exists and its `fallback`
otherwise. A `question` mount renders the form of a question `onAsk` issued (any other object is a
`TypeError`), nothing once the question closes, and nothing while an older live `question` mount of
the same question exists; a classifier question uses neither `fallback` nor `onStatus`.

The runtime installs one provider per page at
`Symbol.for("karst.programs.provider.v7")` (`ProgramsProviderV7`); a value whose
`revision` is not 6 counts as none. `<Program>` reads it once when it renders, so the shell
installs it before the application boots. An ejected app or a server render has none.

`ref` receives a `ProgramHandle`:

| Member | Effect |
|---|---|
| `generate(prompt, { persistence?, onAsk?, interactive? })` | Creates a program under the mount's name, or continues the existing one with the prompt as an edit request. `persistence` defaults to `ephemeral` and is fixed at create. `joined: true`: another caller was already creating the name's program; this call joined it and its prompt did not run. |
| `status()` | Run state, including `asking`. |
| `cancel()`, `repair(problem?)` | Cancels the run; starts a repair run. |
| `save()` | Keeps the settled revision the mount shows. Refuses KST_PROGRAM_HEAD_CONFLICT with the current head when another writer moved it, KST_PROGRAM_ENDED when the program ended, KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE or KST_PROGRAM_SUBMISSION_BASIS_FAILED when it has no durable basis, KST_PROGRAM_SAVE_REFUSED (`already-durable`, `incompatible`; the unsaved program is intact) and KST_PROGRAM_SAVE_UNSETTLED when the write failed (`not-committed`) or its outcome is unknown (call again). |
| `release()` | Ends an unsaved program; does nothing to a saved one. Refuses KST_PROGRAM_ENDED for an ended program and KST_PROGRAM_HEAD_CONFLICT `missing` for an unknown one. |
| `reset()` | Ends an unsaved program, or detaches the name from a saved one. Named mounts only (KST_RESET_ON_ID_MOUNT). |
| `conversation` | The program's conversation ([Authoring surface](authoring-surface.md)). A named mount showing a program the caller cannot write has none yet, so a no-role account's first send generates their own program and leaves the project's untouched. An ID mount has no name to generate under: a member on a project program gets KST_ROLE_REQUIRED when the chat first asks for its conversation, on opening or on a send, and nothing is written. |

A service refusal, a transport failure and a request with no answer within the provider's bound
resolve as data, `{ ok: false, code, reason, … }`. Arguments of the wrong shape (a blank prompt,
an invalid Program ID, a request over the gateway's 32 KiB body bound) reject with a `TypeError`.

The compiler stamps each `Program` element imported from `karst/programs` with
its authored-site address. `generate` sends it; the gateway forwards the releases issued to this page (its UI mount
selection, its installed release, its committed UI release, the recent releases and the active
release, in that order), and the host resolves the site in the first whose client image id equals
the stamped `releaseImageId`. It appends to the run's prompt the mount's module source, its path
and the props expression (`program-mount-context.ts`), within 32 KiB: over the bound the source is
dropped, then the props expression. Mount sites and sources are cached for the most recently
requested occurrence only. `read_programs` `{ kind: "list" }` lists the literal-name mounts
of the durable accepted head (none before the first durable revision), skipping names that are
empty or over 128 bytes, as `mounts` (name, module path, props expression, the project's program
under the name).

`await_program({ programId, result, props?, placement? })` mounts a program whose default entry
takes `{ submit, cancel }` and holds the tool call open until the question resolves.
`await_program({ template, result, fills?, placement? })` with `template` `Form` or `Wizard` first
creates that program from the template (template forms, below):

- `placement`: `chat` (default, an inline card keyed by the tool call), `dialog`, `workspace` or
  `{ name }` (shown in that named mount for the question's lifetime without changing its binding).
- `result`: inline TypeScript limited to the server-call codec's data, `Date`, and project import
  types `import("src/x").T` resolved from the exported aliases and interfaces of the accepted
  head's NF. The host lowers it once to a value contract and checks each submitted value against it.
- `props`: codec data without `submit` or `cancel`.
- Result: `{ status: "answered", value }` or `{ status: "cancelled", reason }` with reason `user`,
  `aborted`, `program-ended` or `form-failed`; for a template form that was not created,
  `{ status: "refused", diagnostics }`; for a chat-placement question the person answered by
  typing, `{ status: "replied", text }` (typed replies, below).
- `submit(value)` answers `{ ok: true }` or `{ ok: false, issues }`; issues never reach the agent.

A template form (`template-form-create.ts`) fills the template unsaved (`applyTemplateFillSet` at a
null head and empty source) on a minted, unused Program ID, placed as its module's default export,
so the filled component is the entry. One unnamed ephemeral `source_edit` create then writes that
module through the outer source target host, which records the asking conversation as its creator.
The tool fills `result`; `fills` takes the other slots. Before the create, the policy check,
argument refusals (both or neither of `programId` and `template`: `arguments`; any `props`:
`props`; malformed or null `fills`, or `fills` supplying `result` or `definition`: `fills`),
`result` lowering, a busy name and `question-open` refuse, so a refusal leaves no program; the ask
reuses that lowering. A fill refusal and a create that does not save, `uncertain` included (an
unnamed create has no recovery identity), return `refused` with every diagnostic, show nothing and
leave no program: the program the create minted is discarded, and so is one the invocation minted
before the host threw (its coded refusal returns `refused`; any other error is rethrown). When the
ask throws after the create, the form is discarded. The create saves even in a classifier handoff's draft-only turn
(`saveDirectly`, honoured by `withClassifierDraftOnly`) and leaves the mode held.

`ask_questions({ questions })` asks simple choices with no program and holds the tool call open
the same way. Each question is `{ question, why?, options?: [{ label, description?, recommended? }],
allow_multiple?, allow_custom? }` (`ask-questions-contract.ts`, types and limits from emdash-build's
questionnaire, MIT). Its tool description asks the agent to mark the option that best fits the request
`recommended`; nothing refuses a question without one. Every conversation grant with questions lists it beside
`await_program`; a terminal attachment has neither. Its question renders the catalog's `ChoicesForm` (`question-forms.tsx`) inline in the
tool card, or in a page-host modal when no transcript on the page shows the conversation
(`questions.tsx`).

- Limits: 1 to 5 questions, 1 to 5 options when `options` is given, 240 characters a question,
  160 an option label, 300 a `why` or `description`, 1,000 of custom answer. The tool's
  `inputSchema` carries them, so Pi refuses an oversize call KST_SOURCE_REQUEST_INVALID before MCP; the registry
  checks them again.
- The registry refuses KST_QUESTION_REQUEST_INVALID `arguments` what the schema cannot express: a blank text, a
  duplicate question or option label (case-insensitive), a second `recommended` option, and a
  question with no options and `allow_custom: false`. Nothing is dropped or repaired.
- The question is `HelmQuestion` kind `choices` (`protocol.ts`), holding the questions in place of
  `programId` and `propsEncoded`, with placement always `chat`.
- Answers: `submit` takes one `{ question, selected, custom }` per question, in order. The server
  refuses as issues a selection outside the options, a second selection without `allow_multiple`,
  custom text when `allow_custom` is false, beside a selection or over 1,000 characters; custom text
  is trimmed. `skip` is "Use your defaults".
- `ChoicesForm` shows one question per page: its `why`
  (or "Choose all that apply." with `allow_multiple`), its options lettered A, B, C with their
  descriptions and a "(recommended)" mark, as radios, or checkboxes with `allow_multiple`, and a
  "Something else" text row on the next letter unless `allow_custom` is false: a field that grows
  with its lines, where Shift+Enter breaks the line. A letter key picks its option; a single pick by
  a completed pointer press or a letter moves on after 240 ms, one by arrow keys (or a press the
  pointer cancelled) does not; Enter, Next, Skip (an empty answer) and Back move between pages, and
  Done on the last page sends. Choosing an option clears the custom text and typing clears the
  selection, so it never sends both. Done sends the answers through the question channel's
  `submit` and shows the server's issues on their question's page; the corner close button, "Use
  your defaults", sends `skip`. A rejected `submit` or `skip` shows its message in the form, which
  stays open to answer or try again. Either way the form then shows a summary: each question with
  its answers' letters, or Skipped, or "Left to the defaults". `resolution` shows only that summary. Question titles are plain text, not inline Markdown.
- Result: `{ status: "answered", answers: [{ question, selected, custom }] }`, where `selected` is
  always an array of option labels, empty when only custom text was given,
  `{ status: "skipped" }`, or `{ status: "replied", text }`. A Stop aborts the call and a restart
  ends it, neither with a result; it has no Cancel and no Discard.

**Typed replies.** A message typed while the conversation's chat-placement question is open, of
either tool, answers it (`ProgramQuestions.reply`): the call returns `{ status: "replied", text }`,
where `text` is the message as Pi would have received it, with its page-context block and
application nodes, and the message is not also delivered. Half-picked choices are dropped; a replied
ephemeral form ends like any other after its last question. Dialog, workspace and named questions
keep waiting. Which messages reply is [Helm](helm.md#typing-into-a-question)'s.

`RunQuestion` (`provider.ts`) is a union on `kind`: `program` (an agent's form, `programId`,
placement `chat` or `dialog`) and `classifier` (placement `chat`, `questionId` the classifier
record's turn id); both carry `questionId`, `runId` and a reactive `closed()`. A run's `choices`
question is never delivered to `onAsk`; the transcript or page host shows it.

The input templates take `{ submit, cancel }`:

| Template | Collects |
|---|---|
| `Form` | Fields from the `result` type, with `multiline`, `dateTime` and `labels` slots. |
| `Wizard` | The same in ordered `steps`. |

`Form` and `Wizard` render `InputForm` over vendored Formisch. Fields: strings, numbers, booleans,
Dates, nested objects and arrays; nullable string, number and Date fields (empty is null); checkbox
groups for arrays of literal choices; text areas for `multiline` string paths; date and time for
`dateTime` Date paths.

### Diagnostics

| Code | Meaning |
|---|---|
| KST_UNFILLED_TEMPLATE_HOLE, KST_REQUIRED_TEMPLATE_SLOT_UNFILLED | Unfilled hole: `hole` reachable in submitted program source; a required slot without a fill. |
| KST_TEMPLATE_BASIS_MISMATCH | Library template basis mismatch, table not the generated one, or duplicate export; the template is excluded. |
| KST_TEMPLATE_FILL_TYPE_MISMATCH, KST_TEMPLATE_FILL_SCOPE_MISMATCH | Fill type mismatch (checker `grammar`, `strada` or `tsrs`); fill scope mismatch. |
| KST_TEMPLATE_FILL_COMBINATION_UNLISTED | Dependent fill not in the specialized table, refused by its source, or an unknown icon name. |
| KST_CREATE_ACTION_FIELD_UNFILLED | Create action unavailable: a required field has no input and no literal. |
| KST_EDIT_OPERATION_REFUSED | NF operation refused, including `name-collision` for a fixed declaration name. |
| KST_TEMPLATE_PREPARATION_FAILED, KST_TEMPLATE_NOT_FOUND, KST_TEMPLATE_INSTANCE_NOT_FOUND, KST_BLUEPRINT_NOT_FOUND, KST_RECIPE_NOT_FOUND | Template preparation failed; template, template instance, blueprint or recipe not found. A library name sent as the wrong kind (`{recipe: "CRUD"}`) names its kind and prints the read or entry that names it so, with the params sent (`libraryKindHintV1`); a program is offered no recipe. |
| KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED | Locale helper in an expression fill outside a relaxed client module. |
| KST_RECORD_PAGE_PATH_WITHOUT_ID | A record page route without its parameter: `:id`, or its `slugField`'s. |
| KST_RESET_ON_ID_MOUNT–KST_PROGRAM_MOUNT_IMAGE_UNAVAILABLE | Reset of an ID mount; mount site unresolved; mount image not retained. |
| KST_RESULT_TYPE_UNSUPPORTED, KST_FORM_FIELD_UNSUPPORTED, KST_WIZARD_STEPS_INVALID | Result type outside the transport grammar; answer contract without a form mapping; Wizard `steps` that do not list each top-level field once. |
| KST_QUESTION_REQUEST_INVALID, KST_QUESTION_HOST_UNAVAILABLE | Question request refused (`arguments`, `props`, `fills`, `placement`, `non-interactive`, `question-open`, `action`, …); question service ended or no live conversation (`service-ended`, `conversation-scope`). |
| KST_RELATIONSHIP_OPTIONS_TOO_MANY | More than 500 relationship options. |
| KST_QUESTION_FORM_FAILED | Form failed: authoring ended without a settled revision, or its mount failed. |
| KST_FORM_FIELD_PATH_INCOMPATIBLE | `multiline` or `dateTime` path names no compatible field. |
| KST_QUESTION_PLACEMENT_OCCUPIED, KST_QUESTION_CLOSED | Named placement busy; question already resolved or not the caller's to answer. |
| KST_TEMPLATE_INSTANCE_MARKER_INVALID–KST_TEMPLATE_INSTANCE_MEMBER_INVALID | Instance marker refused (`malformed`, `unknown-record`, `record-mismatch`); duplicate root id; stray or duplicate member. |
| KST_REBIND_TARGET_MISSING | Rebind target missing or at another version. |
| KST_TEMPLATE_INSTANCE_DIVERGED, KST_TEMPLATE_INSTANCE_MEMBER_MISSING | Instance diverged (repairs `detach` or `replace` with `discardEdits`); expected member missing. |
| KST_TEMPLATE_VERSION_UNAVAILABLE | Pinned template or blueprint version unavailable. |
| KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE | Not exactly one JSX call site where an edit needs one. |
| KST_REMOVED_MEMBER_STILL_REFERENCED | Removed member or declaration still referenced. |
| KST_TEMPLATE_INSTANCE_COMMENT_UNPLACEABLE | A comment cannot keep an exact owner and anchor. |
| KST_CLIENT_STATE_RESET | Client state site reset without successor correspondence. |
| KST_COLLECTION_UPDATE_NOT_ADDITIVE, KST_ASSEMBLY_MEMBERSHIP_CONFLICT | Collection change is not additions-only; assembly membership conflict. |
| KST_BLUEPRINT_PARAM_INVALID, KST_BLUEPRINT_PLACEMENT_INVALID | Blueprint parameter refused; blueprint placement or target refused. |
| KST_ASSEMBLY_OVERRIDE_CONFLICT | Override conflict; resolve with `keep` or `take`. |
| KST_ASSEMBLY_PART_MISSING, KST_ASSEMBLY_PART_NOT_RECREATABLE | Assembly part missing; `recreate` cannot restore it. |
| KST_BLUEPRINT_COLLECTION_MISMATCH, KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE | Existing collection does not fit a part; stored placement unusable. |
| KST_REMOVAL_LEAVES_DEPENDENTS | Removal would leave dependents, or names an assembly part as an instance. |
| KST_ASSEMBLY_RECORD_INVALID–KST_ASSEMBLY_RECORD_MISSING | Assembly marker refused (`malformed`, `unknown-record`, `record-mismatch`, `duplicate`, `operand`); duplicate id; missing. |
| KST_ASSEMBLY_SHARED_PARAM_SLOT | Part edit of a slot a shared parameter feeds, without `override`. |
| KST_EDIT_INSIDE_TEMPLATE_INSTANCE, KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE | Raw `nf-edit` inside an instance, or of a collection an instance declares. |
| KST_APPLICATION_REFERENCE_UNRESOLVED–KST_APPEND_TARGET_NOT_UNIQUE | Unresolved entry reference; recipe parameters refused; `append` without one target node or child-list slot, or combined with another change. |

## Rules

### Surface and admission

- Projects import catalog components and utilities only by exact named imports from
  `karst/catalog`. Project resolution uses the lockfile and installed graph; package-local
  imports are relative. The installed checker resolves the names through the project's installed
  declarations, and the ecosystem builder resolves the same package identity and requested roster;
  a missing name or a private subpath refuses before acceptance.
- The generators own the barrels, sidecar registry, runtime dependency rows, knowledge, element
  templates, template tables, blueprint and recipe records, guidance and release census. Their
  `--check` modes fail on drift.
- A component's knowledge summary uses the declaration type names. Missing summary metadata refuses projection
  rather than reporting no props; retrieval never truncates, and a test keeps the abridged directory under 4.5 KiB.

### Preparation

- Preparation reads holes, specs and JSDoc statically; it runs no type checker. Slot types are the
  spelled type arguments.
- Library tables load with their basis checked against the host (`loadLibraryTemplatesV1`): one
  KST_TEMPLATE_BASIS_MISMATCH per excluded template, stage `basis`, reason `format-mismatch`,
  `normalization-mismatch`, `table-hash-mismatch` (the table is not the generated one) or
  `duplicate-export`. Only tables admitted at load produce covered fills. A process admits each
  shipped record once (the warm list, at idle); a filler's served subset assembles those tables.
- A project template is prepared on its first fill and cached by module identity (NF id, import
  manifest, unresolved imports) and comment fingerprint.
- Templates never execute. A fill copies the prepared NF, so later template edits do not change
  existing code. `hole`, `optionalMember` and `instanceKey` throw if reached at run time.

### Filling

- Dependent slots read a table specialized per collection and dependency basis, computed lazily and cached per schema
  generation. A fill outside it refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED (up to 10 candidates, and the blueprint
  or recipe parameters feeding the slot). A create set that also creates collections places their fills first and
  specializes the rest against that candidate schema; the set is one batch, and any refusal saves nothing.
- A fill naming a slot its template lacks is a request defect (KST_SOURCE_REQUEST_INVALID `request-shape` on a write): `no slot filters in RecordList; its slots are filterFields, filterPresets, …`, every slot listed closest to the given name first (`templateUnknownSlotErrorV1`).
- `template_read` prints a collection slot's `type` as `string`, with the accepted collections as its
  `candidates`, because an earlier entry of the same write can create another name; refusing an unsaved
  name, or an unsaved link target in a blueprint's fields, its message says so. A fill that
  cannot name a collection (any kind but `literal` or `expression`, or a literal that is not a
  string) refuses KST_TEMPLATE_FILL_TYPE_MISMATCH at that slot before the slots that depend on it are read, and
  `template_read` reports the same diagnostic. A dependent slot's value is not checked while its
  collection is missing or unknown: the refusal names the collection. A literal in a field-path slot refuses
  KST_TEMPLATE_FILL_TYPE_MISMATCH naming the field-path form; when it names a field the slot offers (its kind fits the
  slot's filter), an application write plans it as that field's path (KST_APPLICATION_WRITE_REWRITTEN).
- A library child's unfilled `rowId`, `row`, `listPath` or `filters` scope-binding slot is bound to the same name when the
  library slot directly holding it binds that name (`libraryHostBoundFillsV1`): `rowId` in `RecordList`'s `rowActions` and `rowButtons`,
  `RecordDetail`'s `actions` and `menuActions` and `RowsEach`'s `content`; `row` and `rowId` in `RecordList`'s
  `rowActions` and `rowButtons` and `RecordKanban`'s `cardActions`; `listPath` in `RecordPage`'s `detail`, so
  every record page's `RecordDetail` heads with its list link; `filters` in `FieldFilter`'s `content`. A given value
  stands. `template_read` shows such a slot as not required, with `default: "rowId"`, `"row"`, `"listPath"` or `"filters"`.
- A library slot that binds `filters` (`FieldFilter`'s `content`) admits only a library child with
  a `filters` scope-binding slot (`libraryTemplateChildAllowedV1`); another child refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED
  at the child's address, and the classifier does not offer it. `RecordList`, which owns its bar,
  would show one that filters nothing.
- Expression text (`{ kind: "expression", source }`) is lowered in isolation, each free name a parameter of a wrapper
  (`lowerTemplateExpressionSourceV1`), so a `"use server"` function in it that reads a name from outside itself, such as
  an import it calls, refuses naming the `source_edit` of the instance's module that adds such code.
- Non-expression fills are typed by construction. An expression inside the grammar
  (`template-grammar.ts`: literals, `new Date(literal)`, member chains, comparisons, `&&`, `||`,
  `!` and the helpers `includes`, `startsWith`, `endsWith`, `toLowerCase`, `toUpperCase`,
  `toFixed`, `toISOString` and the locale helpers) is checked by the grammar checker over the
  slot's facts; any other expression, or a slot with an opaque type, goes to the installed checker
  selected per profile ([Preparation & admission](preparation-and-admission.md#type-checking)). CI
  differential cases hold the two checkers equal over the grammar.
- The installed checker reads a slot's opaque type through the template module's imports from
  installed packages (`CollectionField` from `karst/db` in `Collection`'s `fields`). A slot or scope
  type that names a project module's type gets no verdict, so its fill is uncovered.
- `enumerateExpressionSlot` lists type-correct fills for selector-only authoring; a list over its
  bound is factored into one choice per field joined by `&&`.
- A verified literal fill keeps its slot's type where TypeScript would print it narrower. An object or array literal
  outside a contextual type (a JSX attribute value, collection fields, an annotated initializer, an author's `as`) is
  asserted to its checked type (`[{ input: "x" }] as readonly { readonly input: "x" | "y" }[]`). A scalar that
  initializes an unannotated `const`, alone or before `??`, is asserted to its `string`, `number` or `boolean` slot
  type, without `null` or `undefined` before `??` (`const title = "Orders" as string;`), so
  `switch (title) { case "": }` still checks. The literal stays bare when a condition, logical or equality operand,
  `!` or alias reads the name: the fold decides that test, and a read it narrowed would keep only the asserted
  type. A literal union slot stays bare for the same reason, and so does a schema-specialized slot, whose type changes
  with the project's collections and fields.
- After filling, the output folds what its literals decide. `x ?? fallback` keeps a literal `x`, an unfilled slot's
  `undefined` the fallback (`foldNullishDefaults`). Then (`foldTemplateDecisions`) a `const` template binder set to a
  literal is that value in later code (one asserted to a `string`, `number` or `boolean` only in a template literal,
  `String(x)` or `JSON.stringify(x)`): a conditional, `&&`, `||` or `??` it decides keeps its branch (a number never
  stays as a value) and an `undefined` JSX child goes; an `if` it decides with an `else` becomes the block it runs, and
  one it decides false without an `else` goes (true without one stays); a comparison, template literal, `String(x)` or
  `JSON.stringify(x)` of known values is its value; `...{}`, `...[]`, the `{}` entries of a `karst/db` call's `where`
  `and` list (also via a `const` array only so read) and `and: []` go; then an effect-free binder no code reads, an
  alias (not of props) no binder of its target's template name could capture, and an import only removed code read go. A
  computed key (in a merge a key change would span it), a tagged template's literal (its tag reads parts apart), a value
  a component receives (`<></>`, `dialog={false}`) and, but for known comparisons in it, a rewrite reaching a `switch`
  or a comparison that stays (not with `null`/`undefined`) stay. `instance.update` refills, so seal and merge compare
  folded code. A non-empty string child then becomes JSX text unless beside JSX text (`textStringChildren`).
- A fill records `prints` per member: each node a literal string fill prints at whole, as an HTML element's JSX text
  (`text`), its text attribute (`title`, `alt`, `placeholder`, `label`, `aria-label`, `aria-description`,
  `aria-roledescription`, `aria-valuetext`) or a package component's `verbatim` prop (`prop`), a JSX branch or
  `pageTitle` argument (`expression`; `PRINTING_CALLS`), or in a string or a `formatted` prop (`formatted`); a binder
  where all its reads print. Any other read but a truthiness test marks the slot `decides`: another attribute, `style`
  or `script` content, and a package component's children. `SHOWN_TEXT_PROPS` (`@karst/catalog`) declares each prop a
  component shows as a whole text node (`verbatim`) or inside a longer text (`formatted`), each with a render test;
  project-service passes it to every fill (`LIBRARY_SHOWN_TEXT_PROPS_V1`): nf-transform does not depend on the catalog.
- A template-private binding keeps its spelling unless a fill or child placed in its scope reads another binding of that
  name (a global, an import, a module declaration or a parent's final name; a `PropRead` through a component parameter
  reads that parameter). Each binder is decided apart: a binder of the same name in a sibling scope keeps it, and a
  shadowed outer binder whose scope holds the read moves too. A binder named like a fill import, an import of the module
  holding the JSX mount or, at create, a reserved name of the root declaration (below) always moves. A renamed binder
  takes the first of `x2`, `x3`, … that the fill tree does not spell, no binder of another name in the template takes, no
  read in its scope uses and none of those module-level names is.
- Names are decided after the fold, each template after its parent; a binder around a renamed alias read avoids its
  target's final name, and sibling inline children may share names. A declared child's added props parameter is `props`,
  numbered past every value name its declaration binds or reads. No name carries the instance key, child key or use.
- A refill reuses each recorded `privateNames` entry unless it would now capture a read; recreating
  an assembly part passes the names accepted history recorded. In a fill, KST_EDIT_OPERATION_REFUSED `name-collision` covers only
  declaration names a caller fixed (an explicit instance name or a retained member name), or two
  declarations of one fill sharing a name; its repair is another name.
- The root declaration takes the caller's `name`, which must be an identifier, uppercase-initial for a component (else
  KST_TEMPLATE_FILL_TYPE_MISMATCH slot `name`), and refuses KST_EDIT_OPERATION_REFUSED when reserved or spelled in the
  fill. Without one it takes a derived name (`derivedTemplateDeclarationNameV1`): the PascalCase `collection` fill joined
  to the template's name (`tasks` + `CollectionPage` → `TasksCollectionPage`; `task` + `TaskList` stays `TaskList`), or
  the template's name alone, numbered `2`, `3`, … past reserved names and names the fill spells. Reserved are the
  destination module's bindings and imports, every exported value name of the source when the declaration is exported by
  name (a `named` export, or a non-component default), and for a route placement the router module's bindings.
- A collection preset's collection name is its name-slot fill, else the caller's `name` (camelCase,
  else KST_TEMPLATE_FILL_TYPE_MISMATCH slot `name`), else the preset's literal name or its name slot's default; names are
  never numbered. A `name` beside the fill names only the declaration. A taken name refuses KST_DATABASE_IDENTIFIER_INVALID when it differs only in
  case. An exact one refuses KST_COLLECTION_DECLARATIONS_INVALID for a preset that takes its fields (`Collection`); a preset
  with fixed fields (`Tasks`, `Notes`, `CommentCollection`) reuses it when the filled fields fit it
  by the borrow rule ([Blueprints and assemblies](#blueprints-and-assemblies)), else refuses
  KST_BLUEPRINT_COLLECTION_MISMATCH `{template, collection, fields, reasons}`. A reusing fill writes nothing: its batch entry reads
  unchanged with that `collection`, a reference to it names that collection, and a set's outcome
  names the collection's node. A page over a reused collection whose route is taken refuses
  KST_SOURCE_REQUEST_INVALID `invalid-path` whose `expected` names a free path, instead of numbering it. A set whose
  every fill reuses refuses KST_COLLECTION_DECLARATIONS_INVALID, as does a name two fills of one set create. Its declaration
  takes the PascalCase collection name unless the caller gave `name`. `access` is outside the fit
  check, so a reused collection keeps its own rule, or none: `CommentCollection` declares
  `access: { read: "public", create: "authenticated", write: "owner", ownerField: "author",
  fields: { authorName: { update: "none" } } }` only on a collection it creates.
- A declared child is named after its parent and slot (`PanelDetail`, list items `PanelItems`,
  `PanelItems2`), numbered as the root is and past the fill's other declarations and retained
  member names. A refill passes the existing member names.
- A generated module path is `<dir>/<kebab label>` (`my notes`, `myNotes`, `MyNotes` →
  `my-notes`), numbered `-2`, `-3`, … past existing modules, their `.ts`/`.tsx` twins and
  case-only variants (`generatedModulePathV1`): a blueprint page part without a placement goes to
  `src/<collection> <template>.tsx` kebab-cased at its derived route (under file pages, its route
  file), a generated collection module to `src/server/<name>.ts`. A route or new-module placement path that exists, or whose twin exists, refuses
  KST_SOURCE_REQUEST_INVALID naming a free path, or KST_BLUEPRINT_PLACEMENT_INVALID `collision` for a blueprint part.
- Placement (`place.ts`): `module` (a new module; `export` is `default`, the default, `named` or `none`, and a
  non-component declaration is exported by name instead of as default), `declaration` into an existing module, `jsx`
  (`<Name />` inserted; the declaration must be a capitalized component whose required props the fill's props all
  bind; see the instance module below) or `route` (a new module exporting the declaration by name, plus a route row;
  with `existing`, the declaration goes to the start of a module that already exists, as for a page part turned back
  on whose module survived). A component template that is no page (no `@page`), created with a route placement outside a blueprint, renders inside a page shell (`pageShellV1`): the module exports, in the root's place, `<Name>Page` (numbered past the module's names) returning `<main class="mx-auto grid w-full max-w-7xl …"><Name /></main>`, the route's component, and the root stays unexported before it, the shell tagged into the create's `area` with it. The shell is ordinary code that updates leave; removing the instance (or its area) removes an unedited shell (`isPageShellV1`) as the routed component it is, with its route row and menu item or its page file. A collection preset needs a new-module placement on a project; a page template needs a project route. A record page writes `info.record`, a collection page `info.list` unless `unlisted`, a layout `layout: true`. Under
  `routing.pages: "files"` a page fill (a blueprint or recipe part included) is a `module` placement at its route file
  instead, a default export with `export const route = { info }`: a static URL takes its folder's `index`
  (`src/routes/books/index.tsx`), a URL ending in a parameter a file (`src/routes/books/[id].tsx`). A taken URL
  refuses KST_SOURCE_REQUEST_INVALID naming the page file (`/` and an explicit path always; a derived one is
  numbered), as do a supplied path that is not the route file and a file that would make a leaf page its folder's
  layout. A create's route placement, or an assembly update's with `routePath`, may leave `path` out only for such a
  page fill, which takes its route file; any other route placement without `path` (a route table's page)
  refuses KST_SOURCE_REQUEST_INVALID `invalid-path` naming `path`, or `routePath` for a page with neither it nor a
  literal `collection`; a refusal of the template or placement kind comes first. For a template that takes a `jsx`
  placement the refusal also names the `jsx` placement into the page file's default-exported component; for a page
  template, which takes only a route, it names editing that component instead. When a create's page without `parent`
  is refused so and that component's instance record names a part of an assembly whose record a module held before
  the batch, the refusal also gives `move`, the `assembly.update` that moves the part to its collection's URL
  (`info.list`'s or `info.record`'s, keeping the trailing parameters of its URL, numbered past taken URLs), to send
  before the create in one write; a page under a parameter, one whose `route` names no collection, and any page on an
  unsaved draft (where such a write refuses KST_WORKING_DRAFT_PENDING) get none. When an earlier `assembly.create` of
  the batch makes that assembly, nothing is saved for an update to move: the refusal gives no `move`, `jsx` placement
  or edit, and its message names that entry with its `placements` moving the part to that URL, to resend in its
  place, or asks for another routePath. A create a recipe wrote, or one whose placements a folded `assembly.update`
  changes, cannot be changed so: its part's refusal asks only for another routePath. When an earlier part of the same
  `assembly.create` takes the URL (by default or by its placement), the refusal names no file, since that part's file
  is not written yet: its message names that part and the entry's placements as the request gave them with that part
  moved to `/admin` before its route path (`/admin` for `/`; `/admin-2` and on past taken URLs and a page file at the
  prefix), and otherwise another routePath for the refused part; a create a recipe wrote, or whose placements a folded
  `assembly.update` changes, is asked only for another routePath. Not taken are a page file still
  byte-identical to a placeholder of the recorded starter (the empty starter's `src/routes/index.tsx`; its text is this
  release's starter for a `.karst/starter.json` record, the opening's file for a project recorded only by its
  `.karst/opening.json`, as karstbox's are) that no earlier
  entry of the batch changed, a page file an earlier entry removed, and any module earlier entries changed and left
  holding only imports and at most `@area` tags (`emptiedModules`), unless another fill of the set places into
  it: its declarations go and the page or assembly record is written into it, its area tag now the entry's or none. A
  layout there wraps the body of the one expression-bodied `<Router>` render prop, an element or fragment such as a starter's
  `<Errored>` included (`<Router>{(props) => <AppShell>{body}</AppShell>}</Router>`); without one it refuses as `route.layout` does, naming the edit.
- A `jsx` placement writes the filled declarations to their own instance module
  (`filledTemplateInstanceModuleV1`): `<dir>/<kebab name>.tsx`, `dir` being `src/components` in a
  project and the mount module's directory in a program, numbered as
  a generated module path and past the set's other paths. The root is exported by name, members
  stay unexported after it, the fill's imports go to that module, and the mount module gains an
  import of the root. The declarations stay at the start of the mount module when moving them
  would break it: they read a top-level binding of the mount module that no fill import provides,
  the mount module has a directive, already binds the root's name, or is not in a directory.
  Names avoid only the mount module's bindings, so two instances in different modules may share
  one (`ProjectsRecordList` in `projects-record-list.tsx` and `projects-record-list-2.tsx`). This
  holds for stubs, assembly parts and a restored part; an update writes where the members are.
- Every construction that adds static pages (template creates, `application_write` creates,
  recipe expansions, blueprint fills) links them from the app's navigation in one place, the core's
  page links (`catalog-instance.ts`). A link's label (`pageLinkLabelsV1`) is a library CollectionPage's heading, its literal `title`, else its literal collection's `pluralLabel`, and any other page's path (`routeLinkLabelV1`: `/` reads Home, `/my-notes` My Notes). A menu of two equal links does not tell them apart, so a new link's label, an author's `title` included, is free of the menu's labels: one another new link of the save to that menu has too reads as the path for each (`distinctLinkLabelsV1`: lists of `tasks` at `/tasks` and `/board` read Tasks and Board), then one an item has, or an earlier new link took, reads as the path, numbered from 2 when that is taken too (`routeLinkFreeLabelV1`: `/board` already Tasks, a new `/tasks` reads Tasks 2); a listed item keeps its label, and AppShellNav's default items are made distinct the same way. A CollectionPage route fill passes its heading as its `route.create` link label, which a layout's `AppNav` takes, made free of its items (one an earlier operation added included) in operation order. A page whose enclosing layout holds a menu joins that menu.
  Every other page except `/`, read on NF: with exactly one AppShellNav instance, a clean one takes
  the links as an `append` of its `items`; otherwise one hand-written navigation
  (`nfRouteNavV1`: a `<nav>` or two or more sibling `<a>`/`<A>` links of known routes, or an
  array literal of objects whose `href`s are known routes) takes a copy of its last link per page,
  with the new `href` and the page's label and, for a JSX link, without its `id`; with neither, the project gains an `AppShell` layout in
  a new module at the next free `src/app-shell` path (`app-shell-2`, … past taken modules) over
  every top-level route, its AppShellNav listing all static pages under no `title` (it shows the
  recorded app name, if any). Under file pages a page file has no layout menu, and the shell goes to the next free
  `src/components/app-shell` path around the `<Router>` render prop's body, or nowhere without one
  expression-bodied render prop. A single link outside a `<nav>`, such as a logo or an inline link,
  is no navigation; links whose `href`s all name one URL count only when no other navigation does. A
  page no navigation links reads `link: "absent"`; an `application_write` entry (a recipe's expanded
  entry) lists its full path in `unlinked` and why in `unlinkedReason`, with the modules holding it:
  `several`, `conditional`, `computed` or `text` (two candidates, a conditional link, computed `href`s,
  text beside the links), `menu` (a menu the host cannot read or extend), `none` (no navigation).
- A batch's page links read its candidate after the last entry, whose creates applied without
  their pages' links; a page no navigation takes gets its own `route.link` (`batchRun`).
- An icon fill (`icons.ts`) is a Lucide icon name where the slot type has `LucideIcon`, reached
  through object members, array elements, `readonly` and a union whose only other members are
  `null` and `undefined`. The name must be one of `LUCIDE_ICON_NAMES` (`lucide-icons.gen.ts`,
  generated by `catalog:regen` from the installed `@lucide/solid`: each `icons/<name>` every export
  condition resolves), else KST_TEMPLATE_FILL_COMBINATION_UNLISTED at the member path (`navigation/items.0.icon`); an older name
  only the package's Solid source keeps refuses too, naming the current one. The fill writes the
  default import `import HouseIcon from "@lucide/solid/icons/house"`, one per icon, and the local in
  the name's place. With the name list (`TemplateFillOptions.icons`, which every project-service
  fill and instance update passes), the rest of the literal is checked as data with each icon
  typed `string`, so the fill stays covered; a `fillTemplate` call without it checks only the
  name's spelling and is uncovered. The local is the name in PascalCase plus `Icon`, numbered `2`,
  `3`, … past a name the template uses and a name the destination module binds other than by that
  icon's own import (`destination`), so a refill writes the same code.
- AppShellNav's `title` is optional, the app's name by default; its `route-links` slot is
  `{ label, href, icon?: LucideIcon }[]`, by default every static page in route order with a page's
  sub-pages right after it (`/tasks`, `/tasks/done`, `nfRouteLinkPathsV1`); page links are added in
  that order, each under its link label, `/` included. A page link added to a clean instance's items has no icon; removing a page drops its
  item, and the icon import goes with its last use.
- Content ids are recomputed by `assignContentIds` over the filled fragment.
- Every action template writes through a confirming composite (`ConfirmedAction`,
  `ConfirmedUpload`), except `SetFieldAction` and `SetCurrentDateAction` without `confirm`, `ChangeFieldAction` (a `ChoiceAction` over one enum field, `filter: "enum"`, named by its `field-label` `label`, its `values` the `group-order` source and its checked value read from its `row` binding, whose pick runs a server `update` of that field at once), typed-content posts and the record create, edit and inline-edit
  forms, which write on submit. A typed-content post writes only the content the user typed, values
  the server stamps (the author's id and name from the request identity, never the email, and the
  current time) and the link to the record on screen; `RecordComments` (which the `Comments` recipe
  places) is the one such template. It shows the `authorNameField` value as the author, or without
  that slot the `ownerField` value, and no author when that value is null or the name is empty. Its
  `ownerField` and `authorNameField` must differ from `bodyField` and from each other (KST_TEMPLATE_FILL_COMBINATION_UNLISTED).
  Removals, bulk actions, assign-to-me, uploads, CSV import and `SetFieldAction` or `SetCurrentDateAction` with `confirm: true`
  confirm; without it either runs on a press or select (`ConfirmedAction` `confirm: false`:
  `loading`, a failure under the button or beside the menu's trigger). A template spells its own
  confirmation text through its holes; `SetFieldAction`'s optional `label` replaces "Set <field> to
  <value>", and `TaskArea`'s list leads its row actions with "Mark done" (`status` to `done`).
  `SetCurrentDateAction` sets a date field (`filter: "date"`) to the moment of the press, read from the viewer's clock
  on the client and sent to its server function as milliseconds, which stores `new Date(at)`: by default the viewer's
  calendar day at UTC midnight, as a date input stores a date-only value; with `withTime: true` the instant.
  `ExportCsvAction` writes nothing and downloads at once: `CsvDownloadAction`'s `confirmation` is
  optional; without it the button shows `loading` as rows load and a refusal (KST_CSV_EXPORT_TOO_LARGE) below it.

### Composite states and display

- `EmptyState { title, description?, action? }`, `LoadingState { shape: "rows" | "cards" | "stat" | "detail" |
  "board" | "month", label? }` and `ErrorState { error, onRetry? }` are catalog members. A `LoadingState` is a busy
  `role="status"` region named by its label (default "Loading..."). The loading fallbacks of `RecordList` (rows or
  cards by `presentation`), `RecordKanban` (board), `RecordCalendar` (month), `RecordDetail` (detail),
  `RelatedRecordList`, `RecordComments`, `DataSource`, `CountCard`, `AggregateCard`, `CollectionChart` and `Boundary`
  are `LoadingState`s. `RecordListView`, `RecordDetailView` and `EventCalendar` own theirs in an `Errored` showing
  `ErrorState` under the calendar's header or the list's toolbar; the detail's head reads the record and is replaced too.
  Others but `RecordList`, `RecordCalendar` and `RecordDetail`, whose views hold the read, wrap that `Loading`, as do
  `DashboardPage`'s counts, in an `Errored` with `<ErrorState error={error()} onRetry={reset} />`; `CollectionChart`'s
  refusal shows `<ErrorState>` without Try again. `UserMenuView` and `InviteForm` read the user in a compact one.
  `RouteParam`'s and `RecordPage`'s KST_ROUTE_PARAM_MISSING lines are `role="alert"` error `Callout`s.
- `ErrorState`, an `Errored` fallback, shows "Something went wrong.", Try again given `onRetry`, and one line: a server
  function's thrown answer, or "Could not reach the server." when none came (`role="alert"`). A failed write
  (`actionErrorText`) shows that answer, a plain `Error`'s message or a plain sentence for an actionable refusal; "The
  server did not answer. Check before trying again." with no answer; "Could not reach the server. Nothing was saved."
  when refused before acceptance; plain text for Solid's status and version-skew failures; else "The action failed.".
  Neither shows a `KST_` code, a code fault's text or Solid's messages, "Internal Server Error" too (`failure-text.ts`).
- Display text comes from one module, `lib/dates.ts` (en-US, Monday weeks); its ISO-day helpers serve a calendar. A
  date reads as a short date ("Oct 8, 2026") with the viewer's local time unless it is date-only. A list decides that
  per column: date-only when every date in it is UTC midnight, so one instant at UTC midnight among others keeps its
  time and its zone; a lone value decides by itself. Date groups are ordered by day. `RecordValue` groups a number's
  digits from five up ("12,000", but "2026"), and with `decimals` shows exactly that many digits after the decimal
  point (`numberText`, en-US, no sign on a value that rounds to zero); `RecordFieldValue` takes a `decimals` map.
  A boolean reads "Yes" or "No" wherever a value shows (`shownText`), and a table search matches that text; an
  unset one is empty. Sorting and tone rules (`recordText`) and CSV download read it as "true" or "false", and an
  array of text joined with ", "; a search matches a number's plain digits. `RecordValue` shows an array of text (a
  multiple enum, a json list) as `Badge`s hued and ordered by `colors`, wrapping but not in a table cell; `[]` as none.
- `DataTable` has one toolbar row, shown whenever it has a search, `filters` (inputs after the
  search), `bulkActions` with `selectable`, or `actions` (controls at the row's end). While rows are selected, a bar with "n selected",
  `bulkActions` and Clear replaces the search, and a live region announces the count; when the bar
  goes with focus in it, focus moves to the search, else to Select all. `emptyText` titles the empty
  state of a table with no rows, and `empty` (also on `RecordCards`) replaces it. During a search, or
  while `unfilteredCount` is set, the toolbar reads "3 of 12" (of `data` or `unfilteredCount`), the pager "1–10 of 42".
  Rows read one line each: a value without a `cell` function truncates at 20 rem with its full
  `shownText` as its `title`, and columns wider than the frame first narrow such values longer than
  12 characters toward 6 rem, then scroll sideways. A cell holding an `ActionMenu` shrinks to it and
  stays at the frame's end while the columns scroll under it.
  `RecordList` keeps its read and returns one `RecordListView`, whose `page(filters, search)` calls it with the bar's `where` and the search text and whose render props `rowActions(rowId)`, `rowButtons(rowId)` and
  `bulkActions(selectedIds)` print the `rowActions`, `rowButtons` and `bulkAction` slots and whose `toolbarActions` go to `actions`
  (above the cards, a row of their own). Its optional `filterFields` slot (source `filter-fields`, which completes it
  only when required, so a left-out `filterFields` shows no filters) and `filterPresets` slot (source `filter-presets`)
  render a `FilterBar` in `filters` when either has entries; `RecordListView` owns the bar and loads `page` with its
  `where`; the loader, like `DataSource`'s, checks it with `filterBarWhere` before `find`. The list passes the Router's
  `useSearchParams()` pair as `searchParams` and `onSearchParamsChange`, so its filters and its table search live in
  the URL's query: `RecordListView` loads with `filterBarQueryWhere(fields, searchParams, dateTime)`, the `where` a
  bar started from that query emits, so the first load reads the URL on the server render as in the browser; it
  passes the bar the query and writes the keys the bar's `onChange` gives, as a new history entry or, as `onChange`
  says, replacing the entry a date or number field's previous change added. A table search writes `q`: a new search
  adds a history entry, further typing replaces it; `DataTable` takes the URL's `q` as its `search` only while the
  list shows its search box (`searchPlaceholder`), so another list's `q`, such as a `Filter`'s, filters no rows
  here. The search text is the bound `query`'s; without one, a table's `searchField` shows the box, matched on the
  server only, by `searchField` `contains`; cards show no box. `urlFilters: false` keeps both out of the URL, the view
  holding the picks. `FieldFilter`'s bar, `Filter`'s box (`q`, its `query` binding) and a `searchable` `RowsTable`'s
  box (`q`; an unsearchable one reads no URL and needs no Router) do the same, with `urlFilters` too.
  `FieldFilter`'s `filters` is one memo, the same object while the picks stay. A relationship entry (`kind:
  "relationship"`, by its stored key) loads its options through `loadFilterOptions`, one `"use server"`
  function that takes the field's name; `relationshipOptions` reads only the target of one of the collection's links.
  The list emits that function only when `filterFields` holds a relationship entry: its `relationshipFilters` slot
  (source `relationship-filters`, derived from `filterFields`, never asked, a supplied value replaced) is the
  `optionalMember` condition that keeps it; the forms' `relationshipInputs`, from the same source over a `fields` entry
  with `input: "relationship"`, keeps their `loadOptions` attribute. While the bar filters, the loader also counts the
  records without the bar's filters and passes it as `unfilteredCount` (above the cards, the list shows the same count).
  Under active filters an empty list shows "No matches." with Clear filters, which clears the query, so the bar is
  made again with nothing picked and its first control focused; with neither filters nor search text it shows `emptyText` (default "No records
  yet.") over "Records you add show here.", or "Use <createLabel> to add one." (default New) with `newHint: true`
  (`CRUD` and TaskArea set both unless `inlineCreate` puts the form on the page, `MasterDetail` the hint), or, when its `where`
  is filled, "No matches." over "No record matches this list's filter." with nothing to clear. `FieldFilter` wraps a
  `DataSource`; its `content` names no `templates`, since a template a slot names becomes a family part that cannot
  stand alone, and a `DataSource` also stands alone. Each row's `rowActions` render in an `ActionMenu`, after its `rowButtons`, which sit outside the menu, so each renders its own button (a slot rather than an option on each action template, as `RecordDetail` splits `actions` from `menuActions`).
- A writing composite (`ConfirmedAction`, `ChoiceAction`, `CreateRecordForm`, `RecordFormButton`, `InlineField`,
  `Comments`, `CsvImportAction`, `ConfirmedUpload`'s attach, `KanbanBoard`'s `onMove`) flushes its pending state, then
  calls its callback in a core `action` ([single flight](data.md#transport-and-invocation)).
- `ActionMenu` is a ghost "⋯" `icon-sm` button opening a `DropdownMenu` below it at its end. A
  `ConfirmedAction`, `ConfirmedUpload`, `RecordFormButton` or `ActionButton` inside it registers one
  item through context and renders no button of its own; its dialog stays mounted in the
  `ActionMenu`, so closing the menu does not close it (with `confirm: false`, its failure). A `ChoiceAction` registers a
  submenu entry (`choices`): a `DropdownMenuSubTrigger` with its `label` opening a `DropdownMenuRadioGroup` of its
  `options`, `value` checked; a pick of another value closes the menu and calls `run(value)` once, the entry disabled
  while it runs and a failure beside the trigger. The pick stays checked until `value` changes or the run fails, so a
  pick of the old value before the row reloads runs again; a pick of the checked value does nothing. Outside a menu it is a
  secondary button opening the same items. A destructive `ConfirmedAction` is a danger-text item placed last after a
  separator, and `hold` does not apply there; the confirm dialog's button is the one filled destructive control.
  With no registered item it renders no button. `ConfirmedAction`'s dialog is titled with its
  `label`, and its confirm button repeats it ("Delete", not "Confirm"); `RemoveRecordAction`'s
  `label` (default "Delete") names its item and its confirm button. `RecordList` and `RecordKanban` name each row's or card's trigger "Actions for
  <title>" (the title field's label or value, else "record").
- `RelatedRecordList`'s optional `title` slot is a heading followed by the row count, by default `pluralLabel(relatedCollection)`; `""` shows none. Its optional `createLabel` is New's `label`. `withCreate: true` (default false) ends the heading row, or the space above the table, with New: a `CreateRecordForm` dialog whose server function takes the parent id and writes `{ ...data, [parentField]: parent }`, so form data cannot replace the link. `createFields` (`when: "withCreate=true"`, completed only while that holds) leaves `parentField` out, counts it as given and refuses an entry naming it; a link entry loads its options through `loadOptions`.
- `CreateLinkedRecordAction`, a row action, prints a `CreateRecordForm` dialog with `menuItem={false}`, so it stays a button beside the row's menu. Its `relatedCollection`, `parentField` and `fields` are `RelatedRecordList`'s, with the row id as the parent: its server function writes `{ ...data, [parentField]: rowId }`. With a number `totalField` of the row's collection, it is disabled under `fullLabel` (default Full) once the row's total less a `count: "all"` of its linked records reaches 0, read by one live query per instance over every row of the collection. The server function then reads the row's total and that count, answering false for a row the caller cannot read or a full one, takes the row's lock with `asSystem(() => update(... where: { [totalField]: { equals: total } }, data: { [totalField]: { $inc: 0 } }))`, so a second create for the row waits for this one's commit (on PostgreSQL; SQLite and PGlite run one write at a time), counts again and answers false at or past the total, which the client shows as "It's full, so nothing was saved."; an empty total has no limit. Without `totalField` the fill writes none of that code: the query answers `[]` and the button is never full. In a save-at-end export (D1, Durable Object) nothing waits: the recount is held to its value until the save, so of two overlapping creates for a row the later save refuses KST_WRITE_TARGET_STALE and saves nothing; the client tries a call so refused up to 3 times, every try in one core `action`, so an exported app's retry is a single flight too. `confirmation` is the form's, and `label` is its `submitLabel` as well as its button text and dialog title, so a Book button's dialog submits with Book.
- `KanbanBoard` runs on the catalog's Solid 2 port of `@dnd-kit/solid` (`vendor/dnd-kit-solid`). Each column is a list named
  by its heading (label, as a Badge when colored, and count), stacked at full width below `sm` and from `sm` side by side
  sharing the board's width at 14 rem or more each (the row scrolls sideways only below that), all as tall as the longest column,
  with a muted "No cards." when empty. Each card is a list item holding a `Button` drag handle with the title;
  `content(row)` and then an `ActionMenu` sit at the card's top end, and `descriptionKey` and each `fields` entry but `titleKey`
  with a value (a header and a `RecordFieldValue`, colored by `colors`) below, all outside the handle. The menu, shown with
  `onMove` or `actions`, leads with Move to <column> per other column (`ActionMenu` `leading` items), then `actions(row)`'s
  items; a move runs as a drop. `RecordCards` also puts `content(row)` at the card's top end. Space picks a card up, arrows
  move it, Space drops and Escape cancels; announcements name the card and the column. A drop calls `onMove(rowId,
  columnId)`; without `onMove` the cards do not drag. The card holds its new column while a returned promise is pending, then
  until `data` shows it there or has changed twice (a refetch sent before the update landed keeps it); a synchronous `onMove`
  settles at once. A rejection puts it back under an `ActionFailure` alert. Within a column the board keeps `data`'s order.
- `EventCalendar` is a read-only month or week view, with
  DatePicker's header look and `lib/dates.ts`. A Month and Week `ToggleGroup` ends the header and
  switches the view; previous and next step a month or a week. The month is the Monday weeks
  covering it; the week is seven days from Monday, none dimmed. Each day is a list item headed by
  its long day name; a month's lists three events in time order and a "+N more" popover, a week's
  every event; a week steps from its Monday. `dateOnly` (default: decided over the loaded events)
  places a date on its own day without a time. Events come from `data`, or from `load(range)`, called with the shown days `{ from, to }`
  and again when they change, its first answer pending under `<LoadingState shape="month" />`;
  while a later answer is pending the days shown before stay, `aria-busy`, and only the latest
  move's answer shows. An event is a link (`eventHref`), a button (`onOpen`) or text; `selectedId` marks one.
  `initialView` (default month) and `initialDate` (a day, or a month for its first day, else today)
  seed the first period; switching to week from the month holding today shows today's week. Today
  moves focus to the period's heading as it disables itself. By container width, below 40 rem the
  period is a list of its own days; from 40 to 80 rem events keep the title and drop the time. A
  month or week without events keeps its days under an `EmptyState`.
- `AppNav`'s optional `title` falls back to the recorded app name, else no text in the same layout. It takes a `footer`, rendered at the sidebar's foot and at the end of the narrow top bar. The recorded app's `tagline` shows under the title in the wide header, and its `footer` text at the sidebar's foot after the `footer` element.
  `AppShellNav`'s optional `account` slot fills it with a child template such as `UserMenu`; the
  slot lists no templates, so `UserMenu` also stands alone. `UserMenuView` signed in is a menu
  holding the name, the email and Sign out; a failed sign-out keeps the menu open with the failure.
- `AppNav`'s `layout` (AppShellNav's optional `layout` slot) is `sidebar` (the layout above),
  `header` or `header-sidebar`; without it the recorded app's `navLayout` (`app.update`) decides,
  else `sidebar`, and follows a later `provideApp`. `header` is a 48 px sticky bar across the top holding the
  title and tagline, a `nav` labelled Main with the links in a row, and the `footer` element at its
  end. `header-sidebar` is that bar without the links, above a sticky sidebar holding them. Below
  `md` both are the bar, its Menu button opening the links in a sheet. Both render the provider root
  as `display: contents` with `data-app-layout`, so their bar, sidebar and recorded footer text
  (ordered last) are items of `AppShell`'s container, which becomes a grid through
  `has-[[data-app-layout]]` variants. On `md`, `header-sidebar`'s sidebar, one screen less the bar
  tall, spans the page's row and the footer text's row; the footer text sits in the page's column
  beside it, so a short page fills the screen without scrolling.
  The bar gives each of its ancestors `scroll-padding-top` of its height, so the scroll container
  (the document, or Karst's application mount) lands skip-link, anchor and focus targets below it.
- `BarChart`'s `valueLabels` puts each bar's value as page text past its end, inside the legend and axes, once drawn.
- On a list's first render, `DataTable` rows, `RecordCards` cards and `RecordTimeline` items enter staggered (cards and
  timeline items fade and rise, table rows only fade, `--animate-list-fade`, so the frame never overflows); later rows,
  pages, sorts and reduced motion skip it.
- `FilterBar` is one row: enum and boolean fields as pills, an enum option with a hue as a badge (released an outline
  with a dot in the hue, hovered its outline in the hue, pressed that hue's `Badge`); date, number and relationship
  fields, and an enum of more than six values, as chips naming the field and its value ("Due: Nov 3 – Nov 20") that
  open a `DatePicker` pair, Min and Max, or the options; then presets as toggle pills. A relationship chip reads
  "Label: Loading options..." until its options load; a failed load shows the label and a compact `ErrorState`
  instead. An options list checks its picks and leads a hued value with its dot; past six options a search narrows it
  by text, keeping hidden picks. A `multiple: true` enum entry emits `{ includes_any }`, not `{ in }`, with the same
  URL form; `filterBarWhere` admits it. A date's From and To bound a day's stored form: `greater_than_equal` UTC
  midnight of From, `less_than` UTC midnight of the day after To, so a date-only value keeps its day in every zone. A
  field in `dateTime` (`RecordList`'s and `FieldFilter`'s slot, source `filter-date-time`) holds instants and is
  bounded at the viewer's local midnights, each the start of its ISO day. A preset is `{ label, conditions }`: a
  non-empty label and one or more conditions, each one stored field as enum `{ in }` over schema values, boolean
  `{ equals }`, number `{ greater_than_equal?, less_than_equal? }` or date `{ days: { from?, to? } }` (integers within
  ±36500), each with a bound, the lower not above the upper; or a stored relationship by its stored key as
  `{ exists: false }` (no linked record) or `{ exists: true }`, no other operator (its operands would be record ids);
  a refused `{ equals: null }` on one reads, with every other such condition, as `{ exists: false }`
  (KST_APPLICATION_WRITE_REWRITTEN). Pressed, it adds its conditions to the `and` list, `days` bounded as From and To
  at the viewer's local today plus `from` and plus `to`; released or cleared, it removes them. Clear shows while a
  filter is set; focus on it moves to the first control when it goes. Its picks have one URL query form, which `query`
  holds and `onChange`'s second argument gives, every key null when it has no pick: one key per field by name, an enum
  or relationship value per repeated key (`status=open&status=done`, an enum value outside `options` dropped), a
  boolean `true` or `false`, a date `from..to` of ISO days and a number `min..max`, either end empty, a value without
  `..` both ends (one day, one number), and `preset` repeated with each pressed preset's label; a repeated boolean
  takes its first value, and a reversed range stays as sent, matching no rows. A malformed value or unknown key is
  ignored; a field named `q` or `preset` is not kept in the URL. The bar shows `query`'s picks; a later `query` whose
  `where` is not the one the bar last emitted (Back, Forward, a link, a cleared query) makes the bar's controls again
  from it, inside the same root; they take a lost focus only if it was on the bar's controls or on an element the
  change removed (a list's Clear filters), not from the page. `onChange`'s third argument says whether a URL write
  replaces the current history entry: true for a date or number field's change right after a change to that same field
  that left it set, with the query's other keys (a search's `q`) as they were then, since NumberField and the date
  segments report every keystroke (typing 120 is one entry; a search between two edits keeps its own). With
  `autofocus` the bar focuses its first control once settled unless focus has moved on since it was made.
- `InputForm`, `RecordForm` (headed by `Steps`) and `SignInForm` change steps with one transition; focus moves to the
  step's first field. `SignInForm` picks sign-in or create-account in `Tabs`; its six-slot `OTPField` sends once full;
  Resend counts down 30 s. `InviteForm` takes the role from a `Select` and shows the link read-only with Copy.
- A `RecordForm` or `InlineField` enum entry with `multiple: true` is a `FormCheckboxGroup` up to six `options`
  (`LIST_OVER`), else a `FormMultiCombobox`, over `options` then the held values they lack, picks in that order; none
  is null on an edit, absent on a create; required needs one. `CsvImportAction` refuses the entry by type.

### Covered fills

- A fill is covered when every slot is filled by a prepared candidate or by a type-correct grammar expression, and its
  table came from `prepareTemplate` or was admitted at load. Coverage follows the grammar, not which checker typed the
  expression. A scope-binding fill that reads bare `props` is uncovered. The filler issues an uncovered fill's operand
  as plain NF, so its batch is `direct` and takes the ordinary gate.
- On a program target, a covered fill, fill set, instance update or batch against a saved head, durable or ephemeral,
  takes the fast path when every program module of the submission resolves to the relaxed profile
  (`program-assembly.ts`). It stores the text the batch wrote and uses the batch's NF instead of normalizing and
  reprinting, and qualifies each module the batch changed without the relaxed syntax, `await`-position, JSX-confidence
  and ambient-reference checks (`qualifyNfUnitAtIssuer`). Component-tag, profile, ownership, cross-module,
  initialization and host checks still run. A create, a fill into a working draft or other unsaved source, a strict
  module and the first fill of a project template per profile take the normal path. The save records the head's
  qualification, and activation of that head reuses the record (`occurrenceVerdict`), so the skipped checks do not run
  again at activation.
- On a project target, the gate keeps the executor's NF for every recorded `trusted` outcome, also when the fill service
  reports the fill uncovered or unqualified (the first fill of a project template). Such a fill's changed modules are
  not normalized again; it passes the kept-NF checks (source envelope, `validateNormalizedProjectV1`,
  KST_SERVER_FUNCTION_INVALID placement), and its new modules keep their own type checks, which only a covered fill
  skips. The rest of what the gate skips and how `skippedChecks` reports it are [Preparation &
  admission](preparation-and-admission.md#project-operations-and-covered-fills)'s. Activation and host qualification
  always run.

### Records

- A record enters its owner's store before any text names its digest. Every async path that returns printed text stores,
  in one batch, the records the printed modules' NF holds that the store lacks (`catalog-record-writes.ts`), dry runs
  included: project operations (`createProjectOperationsServiceV1.execute`), project drafts (`draftProjectBatchV1`) and
  the draft fill set (`project-source-target.ts`); the program filler's `prepareSet`, `applySet`,
  `prepareInstanceUpdate` and `prepareBatch` (`program-template-fill.ts`); and the marker path of either target adapter
  (`instances`: rebind, detach, removals). Promotion stores the records its printed NF holds in the project store before
  it submits (`program-promotion.ts`). The synchronous record builders store nothing, so an in-process seal check writes
  no row.
- Agent text never creates a record: drafts, `accept_draft`, NF operations, resumed invocations
  and program submissions carry none. A marker names a stored record or refuses. Only catalog
  operations change a record, and a changed record has a new digest, so its marker line changes.
- No store deletes a row, so a marker naming any stored record of its id resolves, an older one
  included: re-adding a deleted root marker restores the instance, and a marker pasted from a dry
  run's diff resolves. The seal then says whether the code matches the record.
- Owner text parses with its owner's resolver. Project text resolves each marker on demand
  through the history's synchronous cached read (`catalogRecordResolverOfHistoryV1`), so a parse
  without markers, and a restart that parses nothing, reads nothing. Program text prefetches one
  batched read of the digests the parsed texts name (`programCatalogRecordResolverV1`); a digest
  that application text parsed with it names, and only such a digest, falls back to the project
  history. Text Karst builds without markers parses with `NO_CATALOG_RECORDS_V1`.
- The lift checks and converts each resolved record object once per process (`instance-markers.ts`), and the printer
  memoizes each digest by the node's content id (`catalog-record-nodes.ts`): a reparse or reprint of an unchanged record
  neither revalidates nor rehashes it, and prints the digest its marker named.
- The `recreate` and `replace` history search (`CatalogHistorySearchV1`, `program-template-fill.ts`)
  prefilters each revision's text on the marker id, reads the named records by digest, and
  normalizes only a revision whose record passes.

### Instances

- Markers are verified at every save: KST_TEMPLATE_INSTANCE_MARKER_INVALID (`malformed`, `unknown-record`,
  `record-mismatch`), duplicate root (KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID), stray or duplicate member (KST_TEMPLATE_INSTANCE_MEMBER_INVALID), assembly
  marker refused (KST_ASSEMBLY_RECORD_INVALID `malformed`, `unknown-record`, `record-mismatch`, `duplicate` in one
  module, or `operand` when an NF operation's source carries one), one assembly id in two modules
  (KST_DUPLICATE_ASSEMBLY_ID), a backlink the record disagrees with (KST_ASSEMBLY_MEMBERSHIP_CONFLICT). An NF operation's operand may carry
  a root marker, which resolves through `NfOperationsInputV1.catalogRecords`. The repair for
  `unknown-record` is to remove every marker naming the id and keep the code. A seal mismatch never refuses a
  save; the instance reads `diverged`.
- A hand edit to member code or to an import's target diverges the instance; reformatting, ordinary comments and
  renaming or moving a member do not. A saved source write changing owned code of a template with `pointer` slots carries
  KST_TEMPLATE_INSTANCE_EDITED (the slots that apply, their `instance.update`); removing a part's root, KST_ASSEMBLY_PART_REMOVED; removing another instance's, KST_TEMPLATE_INSTANCE_MARKERS_REMOVED.
- An update addresses children by child key: it changes, removes, inserts (a new key) or reorders them, never by
  position. Edits merge per slot (`updatedFillsV1`): a given slot replaces the recorded one, an omitted slot keeps its
  value and `null` clears it, at the top level and in a child that keeps its recorded key and template in that slot. Any
  other child stands as given. When a sent update leaves a required slot unfilled under a child sent in a single child
  slot with the recorded child's template but another key, KST_REQUIRED_TEMPLATE_SLOT_UNFILLED names both keys and
  prints the update with the recorded key (`newChildKeyNoteV1`), once per such child. A given child list is the whole list, so an item left out is removed, and the saved result names it with the append that adds it back ([KST_TEMPLATE_CHILDREN_REMOVED](diagnostics.md#an-updates-child-list-removed-recorded-children)). A carried fill a
  `when` now excludes is dropped, at any depth; a requested one refuses.
- An `application_write` `instance.update`'s fills are checked against the record first (`updateFillsDefectV1`), each defect KST_SOURCE_REQUEST_INVALID `request-shape` at its field. A slot the node's template lacks names the nearest recorded child below whose template has it (`CollectionPage has no slot columns; columns is a slot of its child RecordList (in slot "list", key c:…)`) and prints the update with the value inside that child, every child on the way keyed and merged into what the update sends there; when no other child has the slot (recorded, or sent new at any depth), the update sends on the path no other value of the slot, new key, other kind or clear, and no sent list leaves the child out, an application write then plans that update (KST_APPLICATION_WRITE_REWRITTEN). A child without a key names the slot's recorded children and prints the update with every keyless child of the slot keyed, each paired in order with an unclaimed recorded child of its template or else given a new key `c:new<n>` free in the instance, and for a child list also the `append` that adds them instead; a slot with no child yet asks for new keys. Only fills a caller sent are checked this way (`sentCatalogInstanceUpdateV1`, carried onto a field add's merged update, whose refusal then names that entry alone); a core caller's child without a key is a new child whose key is minted.
- `append {template, slot, children}` adds children to the child-list `slot` of the one node of `template` in the
  instance's fill tree (on an assembly, in its present parts): the recorded children followed by the new ones become
  that slot, on an instance restated in its top-level slot, on an assembly recorded as the part's override at the node's
  address. `append {template, slot, items}` adds literal items likewise to a literal list slot: one recorded as an array,
  or an unfilled aggregate list (RecordDetail's `aggregateFields`, RecordList's `aggregateColumns`); another unfilled
  slot shows its default and refuses `slot` (give the whole list in fills). The tool schema takes either form. `children`
  sent to such a literal list refuses `slot` saying the list takes items, and prints the `items` append when every
  child's fills are literals, each child's fills as one item, and that append plans. Both or neither of `children` and
  `items` refuses in the request owner; after an earlier update of the instance in the same batch the `items` append
  is not planned, so only the form is named. No node, several nodes, a slot that is not
  such a list, or `append` with any other change refuses
  KST_APPEND_TARGET_NOT_UNIQUE (`none`, `several`, `slot`, `combined`). A `none` whose tree holds exactly one node with a
  child-list slot of that name (the template named the child, not the holder) prints the corrected `instance.update`
  or `assembly.update`: `append.template` that node's, which an application write then plans when `append.template` named one of its children's templates (KST_APPLICATION_WRITE_REWRITTEN). The host's page links also append `items`
  (literal rows) to a literal slot recorded as an array; any other slot refuses KST_APPEND_TARGET_NOT_UNIQUE `slot`.
- A normal update needs every pinned version available: library items at their current version, a project template at
  the version its current source prepares to; otherwise KST_TEMPLATE_VERSION_UNAVAILABLE with `upgrade` (`rebind` for a
  missing root item, `detach` for a missing child item). An upgrade needs only the current versions and re-specializes
  the record.
- An update of a diverged instance without a repair merges each member three ways in the seal's projection
  (`mergeNfTreesV1`, `catalog-instance-merge.ts`): base is the fill at the recorded fills, theirs the code, ours the
  fill at the next fills. Lists align by content up to key order; a changed item pairs with its one most alike item
  (half its parts equal or alike), or in an equal run by position when most like no other (an element or object only
  if alike), never across a swap or with a differing `key`, `name` or `id`. Overlapping edits, two insertions at one
  place, one item (or name) added on both sides, an edit of a removed node and two key orders conflict. The record takes the next fills, without `prints`, under its old
  seal, so the instance stays `diverged` (merged code equal to the fill is sealed, with prints, and reads `clean`), and the result reports `merged`
  `{id, members, kept}`; the additive collection check reads the merged declarations. A conflict (`conflicts`) or an
  upgrade refuses KST_TEMPLATE_INSTANCE_DIVERGED, printing the update back with `replace` added; `replace` with
  `discardEdits: true` discards the edits (as an upgrade when versions are unavailable). Recorded fills that no longer
  fill refuse with the fill's own diagnostic, clean or diverged. A missing member refuses KST_TEMPLATE_INSTANCE_MEMBER_MISSING with `replace`.
- The update replaces exactly the instance's members in one NF operation. Corresponding members (same child key and use)
  keep their names and modules; new members go to the start of the root's module. Removing a member still referenced
  refuses KST_REMOVED_MEMBER_STILL_REFERENCED. When root props change, the one external JSX reference to the root is
  rewritten; zero or several refuse KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE.
- Comments on corresponding code move with it. Nodes correspond by member address, the child's item and version, and
  template-relative path; an upgrade keeps only comments on member roots and on subtrees whose content id is unchanged.
  `replace` with `discardEdits` drops every comment on the members except `@area` lines: those of the root's JSDoc go to
  a new block on the new root, and an `@area` module note stays. A comment without an exact surviving owner and anchor,
  or a module whose comments lack their authenticated source, refuses KST_TEMPLATE_INSTANCE_COMMENT_UNPLACEABLE.
- `rebind` points a clean instance (else KST_TEMPLATE_INSTANCE_DIVERGED) at a project template `path#export` whose
  version equals the recorded one; otherwise KST_REBIND_TARGET_MISSING. It rewrites only the record's `item` and takes
  no fills. `detach` removes the markers, keeps the code and marks any assembly membership detached.
- State sites correspond when instance id, child key, use, item and version, template-relative path and role all match.
  The root's mount pairs unique to unique; otherwise each mount pairs with the one of the same module and node id when
  that is unique. Unpaired sites reset with KST_CLIENT_STATE_RESET. An upgrade, a merge or `replace` pairs nothing and
  resets every site the instance owns, unchanged code included. The runtime's own owner, key and primitive checks still
  decide each live instance. The evidence reaches interpreted code (interpreter project modules and programs) only; a
  native ES module takes none.
- A raw `nf-edit` refuses KST_EDIT_INSIDE_TEMPLATE_INSTANCE when a node it names lies in an instance's declarations
  (`inside`) or is or lies in the JSX reference to one, whose attributes and children an update rewrites (`reference`);
  when code it takes away holds such a reference (`holds`); when a cross-module move or an extract would carry or export
  an owned declaration (`carried`); or when a refactor changes a binding an instance reads through an alias (`reads`). A
  raw field add to a collection an instance declares refuses KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE; `application_write`
  `collection.field.add` writes it and the instances that list its fields, naming the update for a list it skipped
  ([Diagnostics](diagnostics.md#classifier-collection-field-edits)).

### Assemblies

- `gen-blueprint-tables.mts` refuses, naming the file and path, among others: a blueprint without parts, a `when` around
  a collection part or a required slot, a stub anywhere, unknown or unused parameters, parameter kinds that do not fit
  their slots, field parameters outside their slot's collection or filter, optional parameters feeding a slot required
  where it stands, children the fill would not admit, slots a parent provides or the fill completes, and child-key
  collisions.
- Removing or replacing code that holds a nested record keeps the record: an NF operation prints
  the module with the record at its top.
- Expansion is raw and deterministic: collection parts first, then screens; children keyed by blueprint, part and node
  path, so a re-expansion pairs children by key; no pins, provided or fill-completed slots
  (`libraryTemplateSlotFillCompletedV1`). Pins come from the library at create and upgrade and from the record on a
  normal update, where a child the record does not hold takes the library's current version. Overrides apply to the raw
  expansion before the fill completes it. Children a part edit adds keep the keys the instance update assigns and live
  in overrides.
- An existing collection named by a collection part is borrowed when each field the part declares
  exists there with the same kind (a multiple enum is its own), a link or join with the same target,
  a join with the same `on`, and an enum with at least the declared values, unique where declared unique (else reason `unique`, whose message first says to add `unique: true` to the declaration by source_edit), and a number with the declared `decimals` where it declares them (else reason `decimals`, whose message names the
  `collection.field.add` that sets them, one listing each such field whole with the declared `decimals`); required-ness, an undeclared unique, extra values and extra fields are
  ignored. Otherwise KST_BLUEPRINT_COLLECTION_MISMATCH, naming each field's parameter (a recipe's in a `recipe.expand`),
  a missing link's existing links, and numbered parameter fixes before a free name. A borrowed part takes no placement
  (KST_BLUEPRINT_PLACEMENT_INVALID). Nor does a part the create's parameters leave out, or a part an upgrade adds
  that its parameters leave out: its placement refuses KST_BLUEPRINT_PLACEMENT_INVALID `part-off` after the
  unknown-part check, naming as `param` the toggle to set or the optional parameter to give; on a create, when
  exactly one kept part of the same template has no placement, the message leads with moving the placement to that
  part (`withListPage: false` with `boardField` is the board-only CRUD). So `withListPage: false` with
  `placements.main` at `/` refuses instead of saving an assembly without a page. A create names the first such part
  in the blueprint's part order. An off part records no placement. A borrowed collection is never changed: an assembly update that changes a borrowed part's declared fields refuses KST_COLLECTION_UPDATE_NOT_ADDITIVE `borrowed-fields`, and an upgrade whose part no longer fits refuses KST_BLUEPRINT_COLLECTION_MISMATCH.
- A created collection part, and a standalone `Collection` instance, change only by additions: a new field optional, or
  required with a default; a new link optional; a new join of any kind; new enum values. Renaming the collection,
  removing, renaming, narrowing or changing a field refuses KST_COLLECTION_UPDATE_NOT_ADDITIVE, except the renamed or
  removed enum values of a `collection.field.add`, whose owner update alone carries `enumChanges`
  ([Application writes](authoring-surface.md#application-writes)). The `additions-only` message lists each change
  with its way forward within 512 bytes; a field removed, made required or optional, or given another default points
  to a source edit of the declaration, an enum moved between one value and several to the field add that prints the
  steps, and a long list of removed enum values is cut inside its line. An assembly update whose `fields` parameter
  reorders the recorded fields refuses KST_BLUEPRINT_PARAM_INVALID `order`; when every sent entry names a field once,
  an application write plans the list in its one saving order, the recorded fields it keeps in their recorded order
  and then the new ones as sent (KST_APPLICATION_WRITE_REWRITTEN `field-order`).
- A part edit records an override `{ base, value }` per slot whose completed value it changes: `base` is the raw
  expansion value at the pinned blueprint version and current parameters (absent when the blueprint does not set the
  slot), `value` the requested value without pins, host facts, provided or fill-completed slots, or a defaulting slot
  equal to its computed default. Provided and fill-completed slots get no override of their own; a value equal to its
  base drops the override. Overrides never overlap: one covers its subtree. A part edit that leaves out a slot the
  blueprint fills refuses KST_SOURCE_REQUEST_INVALID. A part edit whose pinned blueprint version is no longer in the
  library refuses KST_TEMPLATE_VERSION_UNAVAILABLE with `upgrade-assembly`, or `detach-assembly` when the blueprint is
  gone.
- An assembly update re-expands at the pinned blueprint version and current parameters, then applies overrides; an
  override whose new base differs, or whose address is gone, refuses KST_ASSEMBLY_OVERRIDE_CONFLICT until resolved
  `keep` or `take` (only `take` for a gone address); a resolution that names no conflict refuses KST_SOURCE_REQUEST_INVALID.
  A part whose expansion and overrides are unchanged is left as it is unless the update changes enum values or names the
  part in `replan` (set by the batch, or by a host such as the classifier, when a field add's new fields reach the
  part's derived lists); a diverged part the update would change merges as an instance update does, refusing
  KST_TEMPLATE_INSTANCE_DIVERGED on a conflict and KST_TEMPLATE_INSTANCE_MEMBER_MISSING on a missing member; in a
  batch, a part only `replan` changes whose hand edits that plan cannot keep is left as it is instead and reported
  `blocked` in the entry's `replanned`. The divergence refusal says to send one of its repairs alone, then the refused
  `application_write` again.
- A recorded entry that names a field its collection's declaration no longer holds, as after a `source_edit` removed
  the field, names nothing, so an update leaves it out, the one reading: an assembly update re-expands from the
  recorded parameters it does not give without such entries in each `fields` parameter and its `labels` and
  `fieldNames` parameters (`blueprintDeclaredParamsV1`), and records them so; a field add's owner update (a new
  field's, a decimals or enum values change's) and the classifier's field add leave them out of the `fields` they
  send; and an instance update drops them from each field list it keeps from the record
  (`libraryRecordedSchemaFillsRefreshedV1`). A value the update gives stands as given. A field add that gives such a
  field again sends it in the recorded entry's place and names it in the update's `restores`, and the field is put
  back in the declaration: the collection part plans again though its fills may be unchanged, and the member merge
  takes the next fill's entry for its key in the collection's fields object (`blueprintDeclaredParamsV1`'s `restored`,
  `NfMergeRestoreV1`), changed or not, where a key removed by the hand edit and changed or kept by the fill would
  conflict `removed-changed` or keep the removal, and keeps the other hand edits; the field add names the field, so
  putting it back is the one reading. A put-back key lands where the fill's member order puts it, which may be last.
  The result carries KST_TEMPLATE_REMOVED_FIELDS_RESTORED. An `assembly.update` whose given `fields` list such a field
  refuses KST_BLUEPRINT_PARAM_INVALID `removed-field` (`blueprintRemovedFieldRefusalV1`), since its list may repeat
  the recorded entries: the message prints the update without the field, which keeps it removed, and the field add
  that puts it back, to send alone before the update; a required field without a default needs a `default` (or
  `required: false`) in that field add before it saves, which the message says. A create-stamped date given `required`
  or a `default` is put back without them, the one declaration the field rules admit; the message gives the rule and
  says to leave them out of the update too. The saved result names each such list with its dropped entries
  as recorded (KST_TEMPLATE_STALE_FIELDS_DROPPED). A kept
  form entry (`create-fields`, `edit-fields`) of a field the schema now requires takes `required: true`, the one
  value its form admits. The merge base, the fill at the recorded fills, is not judged by the installed checker: a
  column typed when it was written is not what the update writes.
- A part's form slot refusal for leaving out fields (its `missing` repair param), when a `fieldNames` parameter the
  part reads (CRUD's `createFields`) leaves out one of them, which the declaration requires with no default and its
  `fields` parameter lists, as after a `source_edit` made it required, refuses as that parameter instead
  (KST_BLUEPRINT_PARAM_INVALID `required`, `blueprintRequiredUnaskedRefusalV1`), for an assembly update, a field
  add's owner update and a part's instance update alike. When the refused `assembly.update` gives the parameter, the
  message names the value to set at `changes.params.<param>` in that entry, which keeps its other changes; else it
  prints the `assembly.update` that appends the fields, to send first before resending the refused write. It also
  offers the other reading, a default in the declaration, whose value the user chooses.
- A part edit of a slot fed by a parameter another part also reads refuses KST_ASSEMBLY_SHARED_PARAM_SLOT unless it
  carries `override: true`. Resending the recorded value changes nothing.
- Under file pages a route in `changes.placements` moves a present page part (refused on upgrade, with `partFills` or
  beside another change to the part) into its route file, replacing an untouched starter placeholder; it keeps its
  instance id, names, overrides and pins, filled again when clean at the library's versions, else verbatim (a diverged
  part stays diverged). A taken URL refuses as a create's, changed URL parameters KST_SOURCE_REQUEST_INVALID. When
  another saved assembly's page part holds the URL, the refusal's `move` moves that part, offered ("If / should show
  this page instead of that page") as a write sent first, since two updates in one write are planned against its
  starting text (KST_SOURCE_OPERATION_INAPPLICABLE); its URL is numbered past the URLs that text serves, since the
  updated part still holds its old URL when the move runs (an unlisted page takes its `collection` fill's URL). An
  update removes every moved part's page file, then every part it turns off, before it places any, so two parts swap
  URLs, and a part turned on takes the URL of a page it turns off (a CRUD board at main's `/`, `withListPage: false`).
  When a page part the update keeps in place holds the URL a part of the same assembly moves or is turned on at, the
  `move` is this update, its `changes` as sent, with that part also placed at the URL the moved part leaves (when the
  URL parameters agree) or at its collection's URL; when the update changes that part too, `move` is this update with
  the other part left where it is (turned on at that URL), and `swap` the placements-only update swapping the two
  pages, so the URL keeps a page between the writes. Two route placements of one update at one URL refuse
  KST_SOURCE_REQUEST_INVALID `request-shape` on the second, before planning; an old page file holding other code, or
  code that cannot come back verbatim, refuses KST_BLUEPRINT_PLACEMENT_INVALID `unmovable`.
- Turning a toggle off refuses KST_TEMPLATE_INSTANCE_DIVERGED when the part's instance diverged. Otherwise it removes
  the part's route or its one JSX call site (KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE when not exactly one), then its
  members, then the module the part created (a page, a stored new-module placement, or the instance module of a `jsx`
  placement) once only imports remain; a module holding the assembly record stays. The part's state sites and mount
  reset. On recreates it at its stored placement or a `changes.placements` one, replacing an untouched starter placeholder. A `skipped` part stays out until `recreate`; a `detached` part is
  outside later updates. A missing present part refuses an assembly update (KST_ASSEMBLY_PART_MISSING) with `skip` or
  `recreate` (only `skip` under an upgrade to another blueprint version: `recreate` restores at the pinned one).
  `recreate` restores the part from the newest accepted revision that held it: a part clean there is filled again from
  the current expansion with its instance id, names and overrides; a diverged one comes back as it was and still reads
  diverged. No such revision, an unreadable one, a taken instance id or name, or code that no longer places refuses
  KST_ASSEMBLY_PART_NOT_RECREATABLE. A page part whose menu item in that revision holds more than a string label and its
  href, such as an icon, refuses KST_ASSEMBLY_PART_NOT_RECREATABLE: the restored link carries only a label. Its message
  says to skip the part and fill the page again, or detach it.
- A missing record (no module holds its marker) refuses KST_ASSEMBLY_RECORD_MISSING and leaves backlinks reading
  `record: "missing"`. Its `replace` repair (`{kind: "replace"}`, `catalog-instance.ts` `restore`)
  prints the marker naming the record the newest accepted revision holds, at that revision's path,
  creating the module again when it is gone; it re-expands nothing and touches no part. `replace`
  while a module holds the record refuses KST_SOURCE_REQUEST_INVALID.
- An upgrade moves the blueprint and every part to current versions, drops recorded parameters the new version no longer
  declares (new ones take their defaults), adds new parts, removes dropped parts but detaches dropped collection parts,
  removes and recreates a part whose root template changed (keeping its instance id and its overrides under the conflict
  rule), and resets every updated part's state.
- Removing an assembly keeps a created collection part unless `collections: "remove"`; an update
  never removes a collection.
- A `CRUD` `assembly.create` of the request (or one a recipe writes with `relatedLists`) is followed, in the same candidate, by one
  ordinary `instance.update` per relationship field of its `fields`, in field order: an `append` to the `sections` of
  the target's one record detail (`crudRelatedListsV1`) of a RelatedRecordList with LinkedRecords' fills (`id`,
  `relatedCollection`, `parentField` the stored key, `columns` the collection's but that field, `withCreate: true`) and
  the create's `createLabel`, when given. Its record details: the basis's RecordDetail holders and the record pages
  of the write's `CRUD` creates of it; a field whose target's page a later request entry makes plans its update after
  the write's last entry. On an assembly part the append is that part's edit; on a created page it
  names the create's `record` part and folds into the create, which plans again after the last entry with the later
  collections in its schema; the part records the children as that append's override (`lateCreates`). The result's
  `related` lists every relationship field: the instance appended to, or `skipped` `no-record-detail` (none),
  `ambiguous` (several), `self`, or `listed` (it lists the collection by that link already); a skip never refuses. A
  link target that no basis collection or earlier entry holds refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED, on a
  `collection.create` as on a CRUD create; an `application_write` runs a later entry that creates the target first
  ([Authoring surface](authoring-surface.md#application-writes)), so the message names a later creator only where that
  entry does not run first (a host's batch, or the case below), saying to move it first, or, when that entry is a `CRUD` create whose `rowCreateCollection` is this entry's
  collection (it cannot move first), gives the order that saves: a `collection.create` of the target with that CRUD's fields, this entry,
  then that CRUD, which reuses the target; with no such entry it says to create the target before this entry. A
  `CRUD` create routed to the working draft ([Authoring surface](authoring-surface.md)) reports each field `skipped`
  `draft`. The lists are no part of the CRUD assembly: removing or upgrading it leaves them, and removing its collection
  refuses KST_REMOVED_MEMBER_STILL_REFERENCED on them as on any reader. A recipe's `relatedLists` leaves out the field
  its `except` parameter names (LinkedRecords' `relation`, which the recipe lists itself), and with `headings: "other"`
  (ManyToMany) a CRUD with exactly two relationship fields heads each list with the other field's plural label (a
  recipe's page Ingredients, an ingredient's Recipes); the report is the recipe entry's `related`.
- ManyToMany expands to one such `CRUD` of the link collection: `fields` its own fields then a required relationship
  to `left` (`leftField`, default the singular of `left`) and one to `right` (`rightField`), `titleField` an own field,
  in `left`'s area if it has one. A side with no record page that is a plain collection (no template instance but its
  declaration, saved or an earlier `collection.create` of the write) gets a `CRUD` `assembly.create` over it before
  the link (`sideCrudV1`): its declared fields, titled by its one `title` or `name` field of a title kind (the CRUD
  blueprint's `titleField` kinds), else its one such field, a `stampWhen` date never; in its area. It reuses the
  collection, its result is the recipe entry's `expanded.left` or `expanded.right`, the write notes
  KST_APPLICATION_WRITE_REWRITTEN `many-to-many-side-pages` naming only the sides it added, and `template_read` of the
  recipe shows the same CRUDs first (`readRecipeV1`). A side with other pages but no record page (a template instance,
  an earlier entry of the write, or a hand-written page at the CRUD's derived list route; another collection's template
  page there is not the side's, and the side's CRUD takes the next numbered route) refuses KST_RECIPE_PARAM_INVALID
  `no-record-page`: the write's own CRUD of it without its record page is printed with `withRecordPage: true` to send
  in its place, a saved one prints the `assembly.update` setting `withRecordPage: true`, to send in its own write
  first, and any other side prints that CRUD with `withListPage: false`, so no second list page is made. Several title candidates print the CRUD titled by the first; no title field says to add one. A link of a collection to itself refuses a left-out `rightField` `missing`. A
  relationship to a side in `fields` under another name than that side's link refuses `fields` `kind`, and a
  `titleField` naming a link `kind` ("takes an own field"). The count of links per record is an `append` of an
  `aggregateFields` item to that side's RecordDetail. Removing the link collection
  takes, first, each side's `instance.update` dropping its list (and any count over the link), then the
  `assembly.remove` with `collections: "remove"`.
- A relationship field with a member it does not take whose name says many (one containing `many`, or `multi` or
  `multiple`), on a `collection.create`, CRUD create or `collection.field.add`, refuses with the field rule's message
  followed by the many-to-many repair (`manyToManyHintV1`): remove the field and add, after every entry that creates
  either side, the ManyToMany `recipe.expand` of a link collection `<collection><Target>` (a link to the collection
  itself names its second side `rightField`, the field's singular, or the field when that is the first side's) with an
  optional text field as `titleField`, the first of `note`, `detail` and `text` that names neither relationship: it
  saves as written, and a link's own value, such as a quantity, replaces that name. The repair's check is its `expanded.crud.related` naming an instance for both
  fields. A `CRUD` create whose `titleField` names one of exactly two relationships of its `fields` refuses
  KST_BLUEPRINT_PARAM_INVALID `kind` with the ManyToMany entry of those sides, its other fields its own, titled by
  the first of a title kind (else an added `note`). A saved `collection.create` of a collection with two or more
  relationships and no CRUD over it in the write notes KST_LINK_COLLECTION_UNLISTED with the ManyToMany entry over its
  first two, which a later write sends to reuse the collection if each record pairs one of each side; otherwise a CRUD
  `assembly.create` of it lists them.
- A record never regenerates source on read or restart. Every assembly operation produces one
  candidate through the ordinary gate.

### Generative application UI

- Rendering a mount never starts a run; only `handle.generate` does.
- The name index, name lifetimes, run deadlines and run caps are program lifetime
  ([Execution](execution.md)). Two mounts with one name share its program for one caller; a generate
  uses its own handle's site. A named mount whose program has no mount entry, or ended, shows its
  fallback; an `id` mount stops with the code.
- Names are per owner. A no-role account's mount shows their own program under the name, else the project's.
  Their `generate` and `reset` act on their own only: on a mount showing the project's program,
  `generate` creates theirs, which that mount then shows, and `reset` brings the project's back.
  `generate` sends no expected head. A name change re-resolves each mount of the name, so a page
  never takes its program from the event.
- A stale stamped site refuses `generate` (repair: reload): KST_PROGRAM_MOUNT_IMAGE_UNAVAILABLE when no release issued to the
  page carries the stamped image, KST_PROGRAM_MOUNT_SITE_UNRESOLVED when that release's accepted source holds no such site.
  Mounts inside programs are not stamped and generate without context. Nothing checks a program's prop reads.
- `generate` takes only `persistence`, `onAsk` and `interactive`.
- A run asks the user only when `onAsk` (which implies interactive) or `interactive: true` is
  given; otherwise `await_program` and `ask_questions` refuse KST_QUESTION_REQUEST_INVALID `non-interactive` and a classifier question ends the
  run with KST_PROGRAM_GENERATION_UNSAVED. `onAsk` or `interactive` without the page's conversations implementation
  refuses KST_CONVERSATION_API_OUTSIDE_BROWSER. Repair runs are never interactive. The run deadline pauses while a question
  is open.
- `await_program` refuses KST_TARGET_OUTSIDE_PROGRAM_GRANT `target-not-granted` for the conversation's own bound program and
  for a form program the conversation's target policy does not admit, and KST_PROGRAM_HEAD_CONFLICT `missing` for a
  `user` program from a chat with no bound program. It refuses the system fault KST_QUESTION_HOST_UNAVAILABLE
  `service-ended` after the service ended, KST_QUESTION_REQUEST_INVALID `form-ending` while an ephemeral form ends because
  its last open question resolved (answered, replied, cancelled, failed or aborted; a `program-ended`
  cancel starts no ending), so a new ask creates a fresh form; KST_PROGRAM_HEAD_CONFLICT `missing` for an unknown
  program and KST_PROGRAM_ENDED for an ended one.
- One policy check (`conversationQuestionAsk`, `program-questions.ts`) admits both question tools:
  a terminal conversation's grant has neither, a non-interactive run refuses, and an attachment
  without a live conversation or tool-call identity refuses the system fault KST_QUESTION_HOST_UNAVAILABLE `conversation-scope`.
- A conversation holds at most one open `chat`-placement question across both tools; a second
  refuses KST_QUESTION_REQUEST_INVALID `question-open`, checked as the question registers, so parallel calls of one
  turn cannot both open. `dialog`, `workspace` and `{ name }` questions are not counted.
- Both tools hold their call (`HELD_QUESTION_TOOL_NAMES_V1`): the Pi bridge sends their
  `io.karst/tool-call-id` and calls them with no timeout, and the agent MCP proxy retires a
  cancelled one's response, since it keeps no recovery identity. The bridge refuses a
  template form after a stop for review or a provider claim failure, as it refuses source
  mutations, and keeps no recovery record for it.
- A Stop before a question registers opens and announces nothing; an ephemeral form its creator
  asked with ends, as after its last question, so a Stop during a template form's create leaves no form.
- A question has no timeout and holds no mutation lock. Every tab viewing the conversation shows
  it; the first valid answer wins and later ones get KST_QUESTION_CLOSED. The answer route takes `submit`,
  `cancel` and `fail` for a program question and `submit` and `skip` for a `choices` question;
  any other action refuses KST_QUESTION_REQUEST_INVALID `action` and leaves the question open.
  A question's `{ name }` placement belongs to the owner of its form program, and `resolve-name`
  answers a caller only the question in their own set, with auth enabled a project question only to the author tier. A second question on a name already showing
  one in that set refuses KST_QUESTION_PLACEMENT_OCCUPIED.
- `workspace` is refused inside a run and in application-origin turns (KST_QUESTION_REQUEST_INVALID `placement`).
- An ephemeral form program ends after its last open question resolves, when the conversation that
  created it asked the question. A durable form stays and may serve again.
- A reload re-renders an open question. A service restart ends the held call without a result;
  ephemeral forms end with it.
- Form field paths that name no compatible field refuse KST_FORM_FIELD_PATH_INCOMPATIBLE; an answer contract with no
  field mapping refuses KST_FORM_FIELD_UNSUPPORTED. Neither emits approximate controls.

## Limits

- The prompt directory names families, not every member; members are in the retrieved index.
- Preparation does not type-check a template; a mistyped template is found at fill or admission.
- The library basis versions are constants bumped by hand, and `tableHash` ties a table only to
  its generated bytes: a table left stale by a template, normalizer or preparation change still
  loads and covers its fills. `gen-template-tables --check` in CI is the only gate for that drift.
- Project source may hold project templates; executing one throws at the first `hole`.
- No runtime-specific catalog exclusion: fills unsupported by a runtime refuse at fill time
  (KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED, KST_SOURCE_REQUEST_INVALID).
- No generative expression fill inside a classifier request; Pi may pass expression source, which
  is lowered and checked.
- No library template exposes a boolean predicate slot to enumeration.
- Blueprints are library-only. Projects cannot author blueprints or recipes.
- Collection changes beyond additions are migrations, outside the catalog. A new `unique` field
  with a default cannot activate over two or more rows, and a field restored over a retained column is not filled again.
- The instance seal cache (`catalogInstanceSealV1`) is a module-level map with no bound; it grows
  for the life of the service.
- `recreate` and `replace` need an accepted revision that held the part or record; without one only detach remains.
- An upgrade carries no client state. A child moved inside a blueprint changes its key.
- A pressed filter preset resolves today when the bar emits; an open page keeps those bounds past
  midnight until a filter changes.
- A closed tab leaves its open questions open until cancel, Discard, `release`, `reset` or restart.
- `CreateLinkedRecordAction` with `totalField` needs `asSystem` (its row lock), which a strict module refuses; the lock writes a change fact on the row's collection. Under `data.database.commit: "autocommit"` the lock commits at once, so two racing creates can both pass the recount. In a save-at-end export, a create that loses 3 overlapping races in a row shows KST_WRITE_TARGET_STALE although places may be left.
- `RecordValue` relationship links take no location and link the related collection's first record page. With `delivery.ssr`, a `CollectionPage` renders on the client: placement cannot resolve its `<Title>`, a package component, or follow its `pageTitle` call.

## Decisions

- `CollectionPage` defaults to a fixed `max-w-screen-2xl`, so a many-column list or six-lane board fits a 1920px
  screen beside a sidebar. Rejected: a column sized to its content's max-content, which starts narrow under the
  loading placeholder and shifts the heading sideways on every page change.
- Composites paint one fill per interactive surface and keep the default theme's translucent `accent`: a control
  inside another (a filter badge in its toggle, a row's menu trigger) draws hover on one of them, and a surface that
  must hide what passes under it (a pinned table cell) draws `accent` over an opaque background. Rejected: an opaque
  `accent`, which would hide a nested hover fill rather than stack it.
- `SidebarMenuButton` marks the current item with `data-current`, not shadcn's `data-active`: Solid Router owns
  `data-active` on every link it manages and wrote over the sidebar's on a full page load, hiding the highlight.
  Rejected: styling the router's attribute, which would follow the router's match rule instead of `isActive`.
- A record page's URL is the `recordSlug` of a field's value, computed on each read and never stored: the title by
  the owner's ruling, so the URL follows the title, or a dedicated text field. The field must be `required` and
  `unique`, which refuses equal titles at save; two values with one slug (`Pie`, `pie!`) alert at that URL rather
  than pick one, and a changed value moves the page with no redirect. Rejected: a slug the person types as the only
  form (overruled), a stored derived slug (needs a write hook per collection), and a disambiguating suffix, which a
  link cannot compute without reading every other record.
- Two `collection.field.add` entries whose writes meet on one assembly compose in entry order: the owner write's
  update plans the other's part again, after every entry when needed, so one write saves what two writes do, as the
  tool text promises. Rejected: refusing KST_BATCH_CONFLICT and asking for two writes.
- Cards show a list's `columns` and `aggregateColumns` as lines, so those fills save on cards. CRUD's
  `readOnlyPresentation` feeds one list whose columns a blueprint computes, and a public menu as cards without its
  prices would be hand-written again. Rejected: a separate `cardFields` slot, which a blueprint cannot choose by a
  parameter's value.
- `unlisted` means a `titleLinks` false under the parameter defaults, not under the given ones: an update rewrites no `info.list`, so a CRUD made with `withRecordPage` off would lose Back, and one made with `readOnlyTitleLinks` on would keep the visitors' page among Back's candidates after the toggle is turned off.
- An update's child keeps the slots it omits, and `null` clears one: a restate that omits a list's `emptyText` must
  not lose it. Rejected: replacing the child whole, and merging only when a required slot is missing, under which
  `{ presentation, columns }` would drop a list's row actions while `{ columns }` kept them. Accepted cost: omitting a
  slot to remove it keeps it.
- A row action's `rowId` defaults only from the slot directly holding it. Rejected: the nearest
  `rowId` in scope, which would bind an action in the toolbar of a list inside another list's row to
  the outer row while its collection is the inner list's.
- A library template's capability is derived at generation from the `karst/catalog` components it
  imports, so a component declares `requires` once and the templates and element templates built on
  it follow. Rejected: a hand-kept name list in serving code, which a new auth template would miss.
  The posture filters the projection and the template records, not the knowledge or membership, so
  the knowledge id check holds in every posture and a hand-written import still admits.
- Text names each record by id and digest, and record bodies live in a per-owner, append-only,
  content-addressed store, because inline records cost every `source_read` and diff 2 to 3 KB per
  instance while NF must stay derivable from durable inputs (text plus records). Rejected: id-only
  markers with records kept in NF, which loses record-only changes and every re-derivation from
  text; and a collapsed agent view over unchanged storage, which must hold at every text boundary.
- Assembly modules stay, holding a one-line `@assembly` marker, because the module holds the assembly's area.
  Rejected: removing them, which needs a new leaf namespace, relaxed history invariants and an area field.
- Every async path that returns text naming new records stores them first, dry runs included, and
  the project store is a history-database table outside acceptance. Rejected: writing in the
  synchronous record builders, which also serve in-process seal checks; a mode that keeps dry runs
  write-free; and an accepted-history object kind, which needs a records field on drafts, source
  changes, invocations and program submissions.
- A program's store is a create-only directory of the program store, in memory for an ephemeral
  program. Rejected: a field of `ProgramMaterialV1`, which makes programs differ from the project;
  and holding records with the draft until save, which loses them when a draft outlives the process.
- `karst.records.json` holds exactly the records its source names, keyed by digest, and every eject Karst reopens
  writes it (portable and `--karst-compatible`). Rejected: the whole store, which grows forever.
- The hand-edited-record paths are removed, and `replace` stays only for KST_ASSEMBLY_RECORD_MISSING, because text can no longer change a
  record. Rejected: keeping them for the records file, whose `split` already refuses any edit; and detach as
  KST_ASSEMBLY_RECORD_MISSING's only repair, which drops an assembly the store can restore.
- Refill pairs state sites by instance id, member address (child key and use), item, version and template-relative
  site, and the runtime still proves each live instance, because names, node hashes and list positions do not prove
  correspondence; always remounting on update was rejected as losing state on every parameter change.
- Blueprint expansions derive child keys from blueprint, part and node path, and overrides record their base, so
  updates pair children and detect conflicts without old blueprint versions; keeping old blueprint versions or each
  part's full raw expansion was rejected as growing the library or the markers.
- Template-private names keep their template spelling and change only to avoid a capture, with the
  changes recorded in `privateNames` so a refill keeps them; suffixing every private name with the
  instance key was rejected as unreadable.
- A typed-content post writes on submit without a confirming composite, because the user's own
  typed text needs no second authorization; confirming every action was rejected for those posts,
  and model- or template-chosen values still confirm, except `SetFieldAction`'s and
  `SetCurrentDateAction`'s unless `confirm: true`, so Mark done is one select (confirming by default was rejected; a select overwrites, with no undo).
- A covered program fill reuses the batch's NF and skips the module-local relaxed checks at
  submission, because the prepared template and the fixed fill grammar already establish what
  those checks prove, and repeating them per fill is the cost NF authoring removes. Rejected: re-normalizing and fully qualifying every fill, and a
  runtime shadow check.
- The project gate keeps the NF of an uncovered or unqualified fill whose outcome is a recorded
  `trusted`, because every operand of that batch was issued by the filler, so it is trusted by
  construction, and assert-mode parity (`KARST_NF_PARITY=assert`, set in every Vitest lane) compares
  each kept batch with cold normalization. Coverage still decides the new-module type-check skip.
  Rejected: re-normalizing those fills' changed modules.
- AppShellNav links take an icon through an icon fill (`icon?: LucideIcon`), so `items` stays a
  literal array that page links add to and remove from. Rejected: a name-to-component map in the
  template, which makes `items` an expression link add/remove cannot edit.
- An icon fill takes the icon's name and writes a per-icon default import, so a page loads only the
  icons it shows and renders them synchronously. Rejected: a runtime lookup by name, which loads the
  whole icon set or loads each icon asynchronously.
- A plan writes its seals inside its one run, through the executor's `reseal` callback before
  printing, so a catalog write prints once and the authority takes that run. Rejected: patching
  the printed outcome's markers, digests, spans and node ids after the run.
- A seal's import mode follows the instance's own reads, so code outside it never moves the seal.
  Rejected: the module's settled mode, under which an outside value read diverged a clean instance.
- A batch guesses `ok` for each unanswered checker query and keeps the plan when the answers confirm
  it, so a plan whose fills the checker accepts runs once. Rejected: patching the verdict-less plan
  with the answers, which would reimplement fill finishing and every product downstream of it.
- Under file pages a list page fill writes `src/routes/<collection>/index.tsx`, because a `<collection>.tsx` beside
  the folder would become the layout of `[id].tsx`, and a page fill at a taken path, `/` included, refuses naming the
  file to edit. Rejected: a leaf list file, and replacing the existing page, which leaves it unrendered in source.
- A batch plan folds its entries on one working batch and judges an entry unchanged against the
  candidate before it, so a batch with two errors may refuse at another entry than a from-basis
  plan would. Rejected: running each entry's steps alone and the batch so far from the basis, with a
  shared run store and a guessed final run to reuse those runs.
- A batch's created pages are linked after its last entry: a page's menu item follows an item a
  later entry inserts into the same navigation array, and a navigation a later entry creates takes
  the page (`added`). Linking reads the final candidate, so the links are the batch's whole page
  set. Rejected: linking each page inside its create, before the entries after it.
- A continued batch reuses a tip's per-module result only for a module equal in the tip and the final candidate (a
  created module's print, by issued NF and import manifest), because equal modules have equal endpoints. Rejected:
  carrying head-relative results for modules the later entries changed.
- Template server helpers are a `karst` entry of their own, `karst/catalog/logic`: one pure build that server code
  loads from the package and analysis reads as foreign code given plain data. Every server image publishes its bridge
  whole, because a program binds the application image's bridge. Rejected: exporting them from `karst/db`, a
  capability module the publisher mints per version; a bridge only when an application module imports the helper.
- A merged instance keeps its old seal and stays `diverged`, so each later merge starts again from the recorded fills.
  Rejected: resealing the merged code, which reads clean and lets the next update regenerate the edits away.
- `CreateLinkedRecordAction` refuses past `totalField` in its own server function: a guarded `$inc: 0` on the row under `asSystem` takes the row lock, then a `count: "all"` rollup decides. Rejected: a stored remaining counter decremented with a `where` guard, which the agent would have to keep in step with every other write of the linked collection; a database constraint, which a collection cannot declare.
- AppNav's header layouts are named `header` and `header-sidebar` and set through AppShellNav, beside its links, or as the app's `navLayout`. Rejected:
  `top-sidebar` (with `top`), which the catalog style generator reads as a Tailwind `top-*` utility candidate; and a slot on
  AppShell, whose container adapts by `has-[[data-app-layout]]` CSS without one.
- A many-to-many link is the ManyToMany recipe over one CRUD whose related lists come from `crudRelatedListsV1`
  through the entry's `relatedLists`, headed by the other side only under `headings: "other"`. Rejected: a recipe that
  appends its own lists (a second list path), and heading every two-relationship CRUD's lists by the other side, which
  would title a project's task list Assignees.
- A ManyToMany side that is a plain collection gets its CRUD in the same expansion, since the recipe's one effect is a
  list on each side's record page and that CRUD is the only write giving the side one. Rejected: skipping the side
  (it saved silently without the list in the recipe-box trials), and refusing (one reading exists).
- Every list keeps its filters and search in the URL by default (`RecordList`, `FieldFilter`,
  `Filter`, a searchable `RowsTable`), under one key per filter field name and `q` for search, with
  `urlFilters: false` to opt one list out: page templates hold one list, but a hand-written page may hold two whose
  `status` filters would share a key. Rejected: keys prefixed per instance, which no hand-written link or count card
  `href` could spell, and finding the page's other lists at run time, which needs state shared across renders.
