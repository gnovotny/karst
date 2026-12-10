# application — structural operations

The application's structure is its collections, pages, layouts, components and data operations, and how they connect.
Each surface changes it differently:

- A blueprint (an `assembly.create` entry of `application_write`) creates a set of template instances in one save, as an
  assembly whose shared parameters update together.
- A template (an `instance.create` entry) creates one template instance: ordinary source with a catalog record.
- A source edit writes what no blueprint or template expresses.
- `application_write` saves an ordered batch as one revision.

`template_search` lists the library's recipes (on a project), blueprints and templates and the application's own
templates; `template_read` gives each one's description and slots or parameters. Code a blueprint or template created stays
updatable through `assembly.update` and `instance.update`; equivalent hand-written source does not.

Topic `templates` has filling a template, blueprints, assemblies, template instances, collections, pages and navigation.

## The application graph

`application_read` reads the project's accepted source as a graph and writes nothing. Its ids name what the other
surfaces take:

- An assembly node's id (`a:…`) is the id `assembly.update` takes; its `contains` edges lead to its parts.
- A node's `generatedBy` names the template instance that generated it, and `assembly` that instance's assembly;
  `instance.update` takes the instance id.
- A declaration's id is `decl:<module stem>#<name>`. A stem drops the extension and a leading `src/`
  (`src/routes/users/index.tsx` → `routes/users/index`); a module outside `src/` keeps a leading slash (`lib/badge.tsx` →
  `/lib/badge`).
- A collection's `reads`, `writes` and `relates` edges are the code that a change to its fields reaches.
- `application_read({ node, references: true })` of a declaration (with `parameter` for one of its parameters) lists
  every use of that binding across modules, and the unproven sites that refuse a rename of it.
- `application_read({ node, elements: true })` lists a declaration's element addresses, which the `jsx` operations take;
  `values: true` the value addresses `expression.replace` takes, `locals: true` the locals addresses `rename` takes.
  `jsx.move` moves only a direct child, and only beside a direct sibling; a row marked `not direct` is neither. A
  create's `jsx` placement takes a component's id or one of its element addresses as `parent`.

The graph reflects the last save: after a save, read it again before relying on earlier ids or edges. Program source has
no graph. An edge is listed only where the projection resolved it; a node whose edges may be partial names the reasons in
`incomplete`. A `uses`, `invokes` or `renders` edge into another area's member that is not exported or is tagged
`@internal` has note `non-provided`.

### Areas

Areas group the nodes.

- A tag is an ordinary `@area` comment. Catalog updates keep it, a `replace` that discards edits included, and a tagged
  template instance or assembly stays `clean`.
- An assembly's area is the module default in its assembly module. Its parts take that area unless they carry a tag of
  their own.
- A node's area is the innermost area it belongs to, by its own tag, its assembly's area or its module's default tag, or
  else inferred: `areaInferred {rule, via}` marks an inference, and an unassigned node lists the areas the rules saw in
  `areaCandidates`. `member.tag` corrects a wrong or missing area, and with the inferred slug accepts an inference.
- `areaDiagnostics` are area problems (KST_AREA_INCONSISTENT); they never refuse a save.

`area.create` writes an area's record (`name`, `description`, `parent`) at `src/areas/<slug>.area.ts` or `path`; an area
exists without one. `area.update` changes those fields, `null` clearing one, and a new `slug` renames the area in every tag
and record. `member.tag`, `member.untag` and `member.move` take `node`, a declaration, collection or assembly id as
`application_read` gives it, or `module`, a module stem, for the module's default tag. A template instance's members are
not nodes: the instance root's area is theirs. `member.tag` tags an untagged target, a new slug implying a new area, and
`member.move` moves an existing tag.

## Batches

`application_write` saves its entries in order as one revision, or none of them; a refusal of one entry names it in
`repair.params.index`. A batch takes a project target and a clean draft (KST_WORKING_DRAFT_PENDING). One template-instance or assembly
entry also runs where a batch cannot (section One-entry writes). `area` on a create tags what it makes.

Several `instance.update` entries of one instance apply in order, each on top of the one before, as separate writes
would: one entry can set `fills` and the next can `append` to a list. Any other two entries that change one object, such
as two `assembly.update` entries of one assembly, refuse KST_BATCH_CONFLICT.

A reference `{ "ref": n }` names what earlier entry `n` created:

- `collection.create`: the collection;
- `instance.create`: the instance and its root, and the collection its template declares under its final name;
- `assembly.create`: the assembly, and with `part` that part's instance, root and collection;
- `area.create`: the slug.

In fills, a reference fills only a collection slot. A `jsx` placement with `parent: { "ref": n }` renders the new instance
inside the component entry `n` created; an `existing-module` placement with `module: { "ref": n }` declares it in that
component's module.

An update, field add or tag of an object the same batch creates merges into its create, and the merged entry reports its
create's outcome. Whatever has no create form, such as `append` or removing a created object, refuses KST_APPLICATION_REFERENCE_UNRESOLVED `fold`; a
later write makes it against the ids the result names.

Every entry gives its operation's `index` and `outcome`. A created instance's entry reports `name`, the component to
render, and `declared`, the children placed as separate declarations, each `{slot, name, key}`. An `instance.update` of
that child names this `key` in its slot, such as
`"list":{"kind":"child-template","key":"c:2hnrpb","template":{"library":"RecordList"},"fills":{...}}`. A slot `a/b` is
slot `b` inside child `a`'s fills, sent with `a`'s key; `x[i]` is an item of list `x`, whose items are the whole list, so
send every kept item with its key, or use `append`. `covered` is true when every slot was covered and
the source verified trusted. A static page nothing links is in `unlinked`, and `unlinkedReason` says why for each. `areaDiagnostics` lists the area problems naming
what the write touched.

Example: a `deals` collection and its list, rendered last in `App`, both tagged into the new area `deals`, the list then
sorted descending:

```json
{"operations":[{"kind":"collection.create","name":"deals","area":"deals","fields":[{"name":"title","type":"text","required":true}]},{"kind":"instance.create","area":"deals","template":{"library":"RecordList"},"fills":{"collection":{"ref":0},"titleField":{"kind":"field-path","path":["title"]},"detailField":{"kind":"field-path","path":["title"]},"sortDescending":{"kind":"literal","value":false},"presentation":{"kind":"literal","value":"table"}},"placement":{"kind":"jsx","parent":{"kind":"component","path":"src/app.tsx","name":"App"},"placement":{"kind":"last"}}},{"kind":"instance.update","id":{"ref":1},"changes":{"fills":{"sortDescending":{"kind":"literal","value":true}}}}]}
```

Element and value edits are operations by address, one change each: `jsx.property.set` (`name`, `valueExpression` as TSX),
`jsx.property.remove` (`name`), `jsx.content.set` (`content: { "kind": "text", text }`), `jsx.remove`, `jsx.move` (`parent`
and `placement` `first`, `last`, or `before`/`after` a `sibling`, all element addresses), each on an element `target`, and
`expression.replace` (a value address as `target`, `source` as TSX). The property and text operations on one element save
as one edit. An element of a template instance refuses KST_EDIT_INSIDE_TEMPLATE_INSTANCE; change its slots with `instance.update` and anything else with a source edit, which later updates keep unless they change the same code. An element or
value that may render in more than one place refuses KST_EDIT_SCOPE_AMBIGUOUS until its operations carry `scope: "all"`, which changes
every place.

Refactors (`rename`, `parameter.add`, `parameter.remove`, `component.extract`) each stand alone in their request. A
module-level declaration is named by its `decl:` id. A target that declares several names, such as
`const [count, setCount]`, takes `binding`. A `collection:` rename renames its `const` and keeps the collection's name. A
use a refactor cannot edit refuses KST_SOURCE_OPERATION_INAPPLICABLE `unproven-reference`, listing each in `sites`: edit or remove those uses, then
resend. A write changes at most 32 modules.

Example: `{ "kind": "rename", "target": "decl:ui/card#Card", "name": "Tile" }` renames the component, its import in every
module and each `<Card>` tag.

A component's parameter is a prop. `rename` with `prop` renames the props-type member, each `props.<prop>` read, and the
attribute at every JSX use. On a component, `parameter.add` adds a props-type member, with `value` passed as the attribute
at every JSX use. On a function it needs `placement`, and `value` is the argument each call gains. Without `value` the
parameter must be `optional`, and only the declaration changes. `value` reads only globals and names it declares itself.

Example: `{ "kind": "parameter.add", "target": "decl:ui/card#Card", "name": "tone", "type": "\"plain\" | \"loud\"",
"value": "\"plain\"" }` makes every `<Card title="A" />` into `<Card title="A" tone="plain" />`.

`parameter.remove` removes the parameter, or the props-type member and its destructured binding, and the argument or
attribute at every use; the body must no longer read it.

`component.extract` turns one element into a new component and renders it in the element's place. Each binding of its
owner the element reads becomes a prop: the use passes it, and the new component reads `props.<name>`. A binding the owner
reassigns, or `props` read whole, refuses KST_EDIT_OPERATION_REFUSED `capture`. A prop whose type the lookup cannot write takes
`types: { "<prop>": "<type>" }`. A `new-module` destination creates the `.tsx` module and exports the component. An
`existing-module` destination takes `placement` `{ "kind": "start" }`, or `before` or `after` a `target`
`{ "kind": "component", path, name }` or `{ "kind": "declaration", "scope": "module", path, name }`.

A refactor that edits a template instance's code refuses KST_EDIT_INSIDE_TEMPLATE_INSTANCE. A rename of a binding a template-instance or assembly
record names refuses KST_SOURCE_OPERATION_INAPPLICABLE `record-reference`: keep the name, or detach the record (`instance.detach`,
`assembly.detach`).

## One-entry writes

A request of one `instance.create`, `instance.update`, `instance.remove`, `instance.detach`, `assembly.create`,
`assembly.update`, `assembly.remove` or `assembly.detach` entry, without `area`, runs where a batch cannot: on a dirty
draft, in a draft-only turn, on a program, and for a `changes.repair` or a detach. On a clean project draft any other such
request is a batch. Everything else on a dirty draft refuses KST_WORKING_DRAFT_PENDING, in a draft-only turn KST_DRAFT_TURN_WRITE_REFUSED, and on a program
KST_SOURCE_REQUEST_INVALID `unsupported-operation`.

Where it lands:

- A create on a dirty draft or in a draft-only turn joins the draft and saves nothing (`drafted`); `accept_draft` admits
  the whole draft. On a clean program it saves one successor.
- A `repair: { kind: "rebind", item }`, a remove and a detach add their source to the draft and attempt admission: the one
  successor saved includes the draft's other edits, and a refused admission stays in the draft (`drafted`). In a draft-only
  turn they stay in the draft unattempted.
- Any other update carries state identity a draft cannot hold. On a clean draft or program it saves directly; on a dirty
  draft it refuses KST_WORKING_DRAFT_PENDING, and in a draft-only turn KST_DRAFT_TURN_WRITE_REFUSED.

Approval and `metadata` follow where the write lands. A direct save takes `confirmation`, relayed on the same request. A
create that joins the draft ignores `confirmation` and merges `metadata` into the draft. A rebind, a detach and a remove
that runs this way take their approval on `accept_draft`. `metadata` on any program write refuses KST_SOURCE_REQUEST_INVALID.

An omitted `target` is the conversation's default: in a program chat, the program. An `application_read` id there is the
project's, so its write names `target: { kind: "project" }`.

A write that ran this way reports `entries[0]` with `index` and `outcome` (`changed` for saved, or `drafted`, `unchanged`,
`refused`). Here `parts` is a list, created parts first; a batch's `assembly.parts` is a record by part key. Example: on a
dirty draft, `{ "operations": [{ "kind": "instance.remove", "id": "i:k3f9a2c81d0" }] }` reports `status: "saved"` when the
whole draft admits.

## Removing areas

`area.dissolve` removes the area and keeps its code: tags naming it move to its record's `parent`, or go when there is
none.

`area.delete` deletes the area's code and record. Its tagged declarations, instances and assemblies, and those whose
module or assembly carries its tag, go. An inferred member goes only when nothing kept reaches it. Collections stay,
untagged, with their rows, unless `collections: "remove"`. A nav item linking a deleted route goes. The entry's `removal`
reports what went and what stayed.

Refusals list what blocks the delete. KST_AREA_DELETE_REFUSED names the kept code that uses a member, and for an inferred member its repair
names `member.tag` into the area or `member.move` out of it. KST_REMOVED_MEMBER_STILL_REFERENCED, with `collections: "remove"`, names the
`instance.update` or `assembly.update` that drops generated code's use of a removed collection; that update may come earlier
in the same batch. KST_REMOVAL_LEAVES_DEPENDENTS `file-page`: a source edit deletes a hand-written page file or HTTP route handler.

## Recipes and contributions

A recipe writes a part of an application as one `application_write` entry, `{ "kind": "recipe.expand", "recipe": "<name>",
"params": { … } }`, saved as one revision. `template_search` lists the library's recipes on a project.

`template_read({ template: { recipe: "<name>" }, params })` lists each parameter's candidates at the accepted head. With
valid `params` it also returns `entries`, the `application_write` entries the recipe writes, and `keys`, each entry's recipe
key by index; with invalid ones, KST_RECIPE_PARAM_INVALID listing every bad parameter. They are ordinary entries: they may be edited and sent
instead, and nothing records the recipe afterwards.

The result reports a `recipe.expand` entry's entries in `expanded`, by recipe key. A later entry names one with
`{ "ref": n, "key": "<key>" }`, adding `part` for an assembly part. A recipe that creates its area writes it under the key
`area`.

A contribution is code one area adds to another area's code:

- In a generated host, such as another area's record page, it is an update of that host's instance or assembly without a
  tag. `changes.append: { template, slot, children }` on `instance.update` or `assembly.update` adds `children` after the
  current children of the one `template` node in the object, without restating the list; on an assembly part it is that
  part's override and later assembly updates keep it. `{ template, slot, items }` adds literal items to a list slot such as
  RecordDetail's `aggregateFields` likewise; another slot left unfilled shows its default, so give its whole list in fills. An update with `append` takes no other change.
- In a hand-written host it is an `instance.create` with `area` and a `jsx` placement in the host: the new root is its own
  declaration in the host's module, tagged with the contributing area. `instance.remove` deletes it and its use.

A contribution in a generated host is not deleted with its area. It stays with the collection it reads; with
`collections: "remove"`, `area.delete` of the contributing area refuses KST_REMOVED_MEMBER_STILL_REFERENCED, naming the host's `instance.update` that
drops it.
