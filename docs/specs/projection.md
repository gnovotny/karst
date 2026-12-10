# Projection

## Scope

The Structure tab is Helm's view of the application projection ([Authoring surface: Application
projection](authoring-surface.md#application-projection)). It owns:

- the tab's graph of the projection and its area-diagnostic repairs;
- the Structure view: the JSX elements inside a declaration, their rendered uses and counts, selection and reveal;
- the inspector, move view and palette, which edit, move and insert through `application_write`, and the drag;
- select mode and the page links that join the tab to the running page.

The projection, its routes, writes and their outcomes are [Authoring surface](authoring-surface.md#application-writes)'s.
The tab host, the side panel, History's Undo and Redo and the browser routes table are [Helm](helm.md)'s. The element
picker is [Classifier](classifier.md)'s, local preview installation [Execution](execution.md#previews)'s.

Code:

- `packages/helm/src/panel/`: `projection-panel.tsx`, `projection-store.ts`, `projection-model.ts`,
  `projection-channel.ts`, `files-source-channel.ts`, `projection-graph*.ts(x)`, `projection-page-*.ts`,
  `projection-structure*.ts(x)` and `structure-*.ts(x)`. `application-channel.ts` is the transport those channels share
  with Settings' `app-stylesheet-channel.ts`.
- `packages/helm/src/projection-protocol.ts`: the route codecs.

## Contract

### Structure tab

The Structure tab reads the application projection, repairs its area diagnostics and, through the
Structure view, edits and moves elements and inserts catalog items. A repair whose write answers
`confirmation-required` saved nothing and shows its reasons in the row; a reasons-only one is
confirmed by "Confirm and save", the same basis and operations with `confirmation` and a fresh
`requestId` (`ProjectionStore.confirmRepair`); misfits or rename questions show as a refusal. Its
graph is a frozen shell asset loaded on first open. Its page links (highlight a node, select mode)
join the page only when the graph is at the served revision and the page's basis is the served
release: `versionId` plus the client image for a client registration, or the promotion cursor for
a server row (`currentProjectObservationBasisV1`); otherwise they report `basis-differs`. The Pick
button is the Structure view's select mode (below).

The outline lists each area's members in groups: one per node kind, with `code` split by its
`declaration` into Functions, Values, Classes and Types. In a project with areas, nodes without one
sit in an Unassigned branch after the areas; in a project without areas the groups are the top level.
Areas, the Unassigned branch and groups fold: Types start folded and the rest open, Right and Left on
a row open and close it, and the folds last as long as the tab's mount. A new filter shows every branch open, so
each match is visible; folds made under it last until the filter changes, and clearing it restores
the unfiltered folds (`ProjectionFolds` in `projection-model.ts`). A closed branch is `inert`. The graph draws no types and no values. A chain of edges through values is one edge,
except a `uses` link to a screen whose route its start contains (`edgesThroughValues`). The graph lays out left to right
in layers (`dagre`), areas as combos that start open and nodes without an area at the top,
with `links-to` edges added after the layout so a link back to a route does not reorder the layers,
and edges ending at an open combo with members, which the layout refuses. A graph `dagre` throws on is
laid out by `antv-dagre`. The layout is then stretched to the canvas's shape: a layout taller than
the canvas gets wider gaps between its layers, a wider one taller gaps between its rows, at most 3
times (`projectionStretch`); a resize stretches the last layout again, replacing dragged positions.
An update whose nodes, combos and edges as drawn are the last ones keeps the picture: dragged nodes
stay and no layout runs. Any other draw, and Lay out again, lays out the whole graph again.
A double click on a node opens its page; on a combo it opens or closes it. It is the browser's
`dblclick`, at the system's speed, acting on the element both clicks hit: G's own double click
counts only within 200 ms. Below zoom 1 labels keep their screen size, up to twice their size in
graph units (`projectionLabelScale`); a node's label widens with them only as far as the stretch
widened the gap to the next layer, and the fit runs again after labels change size.
An assembly is an open combo in its area, in the assembly colour, labelled with its blueprint and its
collection when it has exactly one. It holds its parts of the same area; a part of another area stays
there, with a `contains` line from the assembly. A component that reads and writes a collection has one
line, the write's; its page lists both.
The graph's canvas takes focus; `+`, `-` and `0`
zoom in, out and fit, as its zoom buttons do, eased unless the person prefers reduced motion, and `f`
toggles full screen (the Fullscreen API on the board). The graph's toolbar also holds Lay out again,
Full screen and Neighbours, which fades all but the selected node, what a
selected combo holds, and their direct neighbours.

The tab's header (filter, Tree | Graph | Files, Pick) stays fixed while the content below it
scrolls; it shows while the projection loads and after it fails, when Tree and Graph show that
state with Retry and hide the filter. The filter is one text for the outline (by name or id) and
Files (by path); it keeps its text across Tree | Graph | Files, and Escape clears it. Graph opens the graph in the side panel when the viewport
has room, else in the tab (`projection-graph-placement.ts`); in the side panel it reaches the panel's edge, with no
scrollbar gutter (`fill`). A selected node opens its page in the outline's place: kind and
name with its module path, its actions, its area problems, Information (area, signature, doc, value,
fields, record, assembly, provenance) and Relationships, its edges grouped by kind and direction, each
group a fold of rows that open the other node's page; a group of more than 12 rows starts folded,
and folds reset for each node. Back clears the selection and shows the outline
at the scroll position it had. With the graph in the tab, the page sits below the graph and Close
replaces Back.

Files (`file-tree-view.tsx`, `file-viewer.tsx`) shows the accepted source through
`/__karst/application/source/list` and `/source/read`, and the project assets (`public/` files and
the images and fonts `src/` admits) through `/source/assets` and `/source/asset`
(`createFilesSourceChannel`), so it needs
neither the projection nor a conversation. It replaces the outline, as the graph in the tab does. It lists only while it shows in a shown tab (`FileStore.watch`): on
its first show it reads every source page, up to 5,000 paths ("Some files not shown" past them), and
every asset, and builds
the folders in the browser, with `src` open; the filter runs over the listed paths with no request. A change of
the tab's accepted basis (`ProjectionView.key`) lists again, keeping open folders, the selection and
the filter; a selected file no longer listed closes with a note and leaves the side panel. The tree
is one Tab stop with `aria-activedescendant` (Up, Down, Right, Left, Enter; a click moves the cursor
and acts).

An opened file shows in a read-only catalog `CodeBlock` with `fill`, its path as title and language,
line numbers and the shell's highlighter (found on `[data-helm]`). It reads lines 1 to 1,000, and
Load more, shown while lines follow, the next 1,000 from where the last read stopped. A range
refused KST_SOURCE_READ_TOO_LARGE retries with half the lines down to 25; refused there, the viewer
says "This file has lines too long to show here." A read that gets no answer says "The file could
not be read." with Retry, as picking the file again does; another refusal shows its message, and a
file with no lines says so. The file opens in the side panel (title "File") when it has room, else
below the tree; the last one opened holds the side panel: a file opened while the graph holds it
puts the graph behind its switch, and Graph (whose open sets Files off, so the tab shows the outline
and the viewer returns only when Files is chosen again) moves the viewer below the tree. The side
panel closed by the person or taken by another owner closes the file; closed for lack of room, the
viewer moves below the tree. Tree closes the tab's side panel and keeps the file below the
tree; hiding the tab closes it and showing the tab reopens it. A reload reopens
the graph or the file the tab holds there, open or as a strip, the next time the tab shows, without
taking the focus (`encodeProjectionSide`, per tab, not inherited by a tab it opens); a file is read once the files
are listed, and one that is gone closes with the note. Content that throws shows "This panel stopped."
and is not reopened. An asset opens as its path, type
and size; an image also shows itself, fitted to the pane, read from the accepted head through an
object URL that is revoked when the viewer moves on. A listing that brings an open asset changed
reads it again; one that no longer lists it closes it with a note. Pick while Files shows switches the
tab to Tree and picks, and entering Files stops a pick; a node opened from the graph in the side
panel switches the tab to the outline for its page and leaves the graph open. Returning to
the outline restores its scroll position.

A Structure row's Open source switches the tab to Files, clears the filter, opens the folders
above the row's module (its `site.address.ref.container`'s `modulePath`), selects it and reads it
again from line 1 in 1,000-line ranges until the element's start line
(`ApplicationElementSiteV1.line`) is covered; any later read of that file (a listing that lands,
Retry) reads as far. The viewer marks that line and scrolls it into view (`CodeBlock` `markLine`); a
line of 0 (no authenticated source) opens the file at the top, unmarked, as does a file picked in
the tree. Picking the shown file in the tree, or a refresh that brings it changed, clears the mark.
The marked line is the projection's at the time of Open source, so after the file changes a Retry
or a listing that reads it again can mark the old line until Open source is used again.
The file opens where any opened file does: the side panel when it has room (taking it from the
graph), else below the tree.

## Rules

### Projection structure view

The Structure view shows the JSX elements inside a declaration, which use of a shared component a
rendered element came from, and how many renderings each element has. The tree and its selection
write nothing; the inspector and palette below them do ([Projection inspector and
palette](#projection-inspector-and-palette)). Its pure models are the `projection-structure*.ts`
modules (tree, runtime join, selection and reveal, keys); `projection-structure-actions.ts` binds
them to the page and the tab's store, and `projection-structure-view.tsx` draws them.

- **Placement.** On the selected node's page in the Structure tab, below its Relationships, sharing
  the tab's store, selection and Pick button. It shows while a component, screen or shell is selected
  (`projectionHasStructure`) or select mode is on; select mode with no selection shows the page with
  the Structure view alone. While not shown, or while the tab is hidden, nothing is read, joined or drawn, and
  select mode stops.
- **Source tree.** Rows come from the drill-down `elements` of a node (`{address, head, parent?,
  direct}`, [Authoring surface](authoring-surface.md#application-projection)). A node is read to
  completion (`ProjectionStore.readFully`) before its rows show, since a page holds edges first;
  until then it is `loading` or `failed` (the read's message, Retry), and no row is reported absent.
  - Rows group by `address.ref.container`, the node's own declaration first and labelled by the
    node's name, then nest by `parent`; a row whose parent is outside its group sits at the group's
    top. Every authored element is a row, rendered or not; two equal elements are two rows.
  - Labels come from the drill-down `head` (intrinsic tag, component binding name with members,
    control-flow binding, `Fragment`, or a lexical name such as `props.icon`, shown as dynamic),
    never the server roster's heads. Expressions are not rows: an element written inside one appears
    under its enclosing element.
  - A component or lexical head expands on demand into its definition's rows behind a visible
    definition boundary. A project component expands by its node's read; a component-scoped
    declaration or a member of the node's own template instance by the read that lists it; a member
    of another template instance by the read of the instance root that renders it. A row's identity
    is its tree root, the use sites expanded on the way and its own site, so one definition under
    two uses is two sets of rows. Expansion stops with a stated reason: `recursive` (definition
    already on the row's chain), `package` (no project node or instance root holds it),
    `not-component` (a project declaration that is no component) or `dynamic` (lexical head).
  - **Roots.** With tracking on and the graph at the served revision, the roots are the page's
    mounted route and entry instances (`mount` `route` or `entry`) whose basis passes
    `currentProjectObservationBasisV1`, mapped to screen, shell or component nodes, parents first
    and once each, so a routed page's tree sits beside the entry's. A component `<Dynamic>`, `as=`
    or `lazy()` mounts (`other`) is no root: children passed into it select under the root that
    wrote them, and its own output stops `outside-tree`. Roots left out say why beside
    the tree (`basis-differs` or `no-root`). Otherwise the root is the outline's
    selected `decl:` node, with the reason shown: `no-application`, `tracking-off`, `basis-differs`
    or `no-root`.
- **Bases.** The tree reads the accepted head; the page runs the served release. A row joins the
  page only when the graph is at the served revision, tracking is on and an application runs;
  otherwise every row says `source only` with that reason. Each fact is judged on its own basis,
  since one page holds a client basis and server cursor bases side by side: the page's project
  bases, `bases()` (only bases with live output) and every basis `instances()` names (a hydrated
  island's use stays at the server render that placed it), are split into current and stale.
- **Runtime join.** Every shown row is recomputed on each observation batch. An intrinsic row
  queries `matches` with kind `intrinsic`, a component or lexical row with `component-use`, for each
  current project basis.
  - Per use. A row in a root's own group counts every rendering of its site. A row inside an
    expansion counts only the matches whose instance, walking `instances()` ancestry from the
    innermost use outward, descends from the chain's uses: at each use the nearest instance of its
    definition must have that use as its own (`uses.links[0]` with `mount` `use`), so a nested `<Card><Card /></Card>`
    does not count the inner output under the outer use. Instances of other components between are
    wrappers and are passed over. A match with no instance, an instance the page does not list, or a
    use that is component-scoped (the runtime makes instances only for module-level declarations) or
    on a stale basis counts as unplaced.
  - Count wording: `N rendered`, then `, M unplaced` and `, more at another revision` when they
    apply; `none observed` when no current match exists; `rendered at another revision` when only
    stale bases match. `none observed` is not "not rendered": server output without evidence
    resolves `unregistered-node`. Counts are observations, not a proof of how often source renders.
  - Control-flow and fragment rows show no count. Their outline is the union of their descendant
    rows' placed roots (expanded definitions included), less a root inside another kept root.
- **Selection.** Kept apart: the source row (site, root, expansion chain), the rendered roots of the
  match clicked on the canvas (null when selected in the tree), and the bases it was made at: the
  graph basis and the served release (revision, record, `versionId`, client image, promotion
  cursor), never the page's `bases()`, which hydration changes without changing what a site means. A
  change of either basis cancels a reveal in flight (`basis-changed`); expansion state is kept.
  After each batch the rendered roots are dropped when no current match of the row has the same
  roots, leaving the row selected without a distinguished rendering. Selecting a row in the tree
  cancels a reveal.
  - **Across saves.** A move of the graph basis, from the person's save or an agent's, sends the
    selection's whole chain (its site, then each use site of its expansion chain, one `rosterId`) to
    the `rebase` route with `to` the new graph basis. While the reply is out no row is selected and
    the inspector says it is following. The selection moves, keeping its serial, only when every row
    is `preserve` to exactly one site; the row's key, root and heads stay, its sites move, and the
    uses on the chain are expanded so the row shows. Otherwise the whole selection clears and the
    view says why: `break`, `remove`, `missing`, `ambiguous`, `disconnected`, `unavailable`, a
    refused reply, a failed fetch, or a chain over 64 sites. A reply for an older basis, or after
    the person selected something else, is dropped and the current chain is sent for the current
    basis. A canvas pick never carries over: its rendered part is re-found by the per-batch rule.
  - **After a move.** Site ids are owner-local positions, so a move renumbers the uses in the
    containers it leaves and enters. While a move of the selection is out, the automatic rebase
    waits and no row of a newer graph is selected. A saved reply naming `moved` sends the chain of
    the row the move landed in or beside to the `rebase` route at the saved basis, with `moved` as
    the row's site; every use `preserve` selects the moved row, applied once the graph leaves the
    move's basis (a graph already past the saved basis follows it from there), and any other answer
    clears the selection with the reason. This replaces the automatic rebase for the saved revision.
    An unknown move stays held until it settles, and a refused one keeps the selection. A reply
    without `moved`, as a move settled through `confirm_operation` gives, leaves the save to the
    automatic rebase, which clears the selection for a move to another parent. The serial is kept;
    an event for a selection the person left changes nothing. Move events apply while hidden.
  - **Page basis alone.** A move of the page basis alone (the served release changes after every
    save) keeps the row: its bases are updated and the rendered part is rechecked.
- **Reveal (canvas to tree).** A pick resolves the node through the observation, selects its
  declaration's node in the outline when it maps to one, and reveals its row. The roots on the
  element's instance chain (its instance, then `instances()` parents) are tried innermost first,
  moving outward to the entry; the first shown root whose tree holds the element is taken, and any
  stop other than `outside-tree` on a root ends the pick. A routed page's own path is, interpreted,
  the uses around the router's outlet (for example `[layout use, <Router> use]`) and, compiled, `[]`
  ending `use-unavailable`; the element's uses before it are inside the root's tree. The walk takes
  those uses outermost first, expanding a use only when its definition leads to the occurrence's
  container and passing over wrapper and package uses, reads what it needs, expands those use rows
  and selects the row: a click in `Mail`, which the router mounts inside a layout, selects under
  `Mail`'s tree, and a child `Page` passes into a `<Dynamic>`-mounted component selects under
  `Page`'s. An `end` on the root's own path does not stop it; the element's path must then continue
  its instance's path (it may equal it), each instance path passed on the chain must continue the
  next one's with at least one more use, and under a root whose own path is `[]` the outermost use
  left on the path (else the element) must be written in the root's own body; otherwise the end is
  inside the tree. With no shown root on the chain it starts at the shown root holding the
  outermost use. It never selects a nearby row. It stops, with the reason shown, as:
  - `unavailable` (the observation cannot resolve the node; the cause is shown) or `path-incomplete`
    (the use path ends early inside the root's tree; the `end` reason is shown);
  - `program` or `program-use`: the element, or a use on its path, belongs to a program, which the
    projection does not hold; the program is named when `programMount` knows it, else "a program";
  - `basis-differs` (graph not at the served revision, or the element or a use on its path runs
    another release), `module-scope` (JSX outside every component), `outside-tree` (no shown root's
    tree holds it: no shown use leads to the element's container), `not-found` (a use or the
    element names no row of the read that should list it) and `read-failed`;
  - `recursive`: the path enters one definition twice;
  - `ambiguous`: a use or the element is written in a container the walk already left, as with two
    uses of one component on the path (`<Card><Card /></Card>`): which one placed it is unproven.

  A pick on unsaved preview output (`unavailable` `provisional`: a local candidate's or an agent
  preview's) stops with that reason and keeps the selection, so clicking the candidate the person is
  typing into does not drop the edited element.
- **Select mode.** The Pick button runs the element picker continuously: it keeps running after a
  pick, and stops on a second press, Esc or hiding the tab. It admits portal content the observation
  resolves (`pickerSelectable`, which refuses the application's frame). With no application running, or with runtime tracking off, Pick is
  disabled with the reason and a running select mode stops (`projectionSelectModeV1`). It runs the
  picker with the Structure drag's `drag` option.
- **Picker drag.** `startElementPicker` takes an opt-in `drag` (`ElementPickerDrag`). A primary
  press on a pickable element that moves past 4 CSS px starts a drag when `drag.start` returns a
  capture element; `null` leaves the press a pick. The picker takes pointer capture, hides its hover
  box and blocks the drag's `pointermove`, `pointerup`, `pointercancel` and trailing `click` at
  document capture, so the application sees none of them. Esc, `pointercancel`, lost capture and the
  picker's stop cancel the drag; a cancelled press's release and click stay blocked, and its moves
  until the picker stops. With `drag` the picker also blocks `dragstart` and `selectstart` on
  pickable targets, which would end the pointer drag. The page highlight draws the drop indicator: a box in the `target` tone, or with `line` a
  line across the first root's top (`before`) or the last's bottom (`after`).
- **Outline (tree to canvas).** The selected occurrence row's placed renderings are drawn with the
  page highlight, one box per root: the clicked rendering in the `selected` tone, labelled with the
  row's label, the others `secondary`; all `selected` when no rendering was clicked. A clicked
  rendering that is unplaced is drawn `selected` too. A control-flow or fragment row draws its
  region roots; a source-only row draws nothing. While an inspector candidate shows, the outline is
  one `selected` box per element the candidate rendered for the selected site (the port's `nodes`).
- **Keyboard.** The tree is a focusable `tree`. Up and Down move between shown rows (with no shown
  selection every arrow key selects the first row); Home and End select the first and last; Right
  expands a collapsed use, or moves to an open row's first child; Left collapses an open use, else
  selects the tree parent. A Parent button selects the tree parent, and Open source beside it opens
  the selected row's file at its line in Files ([Structure tab](#structure-tab)). Shown order is
  each row, its children, then its expansion's rows. Alt+ArrowUp, Alt+ArrowDown, Alt+ArrowRight and Alt+ArrowLeft,
  with no other modifier, are the inspector's Up, Down, Into previous and Out of parent moves
  (`projectionStructureMoveKeyV1`); the tree consumes them whether or not the move is offered, since
  Alt+Left and Alt+Right are the browser's Back and Forward. While "Move to…" chooses, the arrow
  keys move a cursor instead of the selection, Enter names the cursor's row and Esc cancels.
- **Recompute.** Roots, every built row's join and the selection's refresh run on each observation
  batch, and on a graph read or a change of the served release; there are no server lifetime events.
  Batches are subscribed to only while the view is shown and the tab visible; one recompute covers
  the batches missed. While an inspector candidate shows, the tree keeps the join it had before
  (candidate output is `provisional`) and recomputes when the candidate ends.
- **Stale server rows.** Every promotion has a new cursor, so a server-rendered node that never
  hydrated shows `basis-differs` after any accepted revision until re-delivered or reloaded.

### Projection inspector and palette

The inspector edits and moves the selected Structure row's element, and the palette inserts catalog
items beside or inside it. Both sit below the tree on the selected node's page and send
writes through the Projection routes ([Authoring surface](authoring-surface.md#application-writes));
a gesture is one `application_write` and so one revision. Its pure models are `structure-*.ts`
(edit, move and drag plans, palette, instance slots, gestures, local previews);
`structure-inspector-session.ts` and the drag bindings bind them to the channel, the lock and
session storage, and `structure-*-view.tsx` draw them. Undo and Redo are History's ([Helm](helm.md#history-ai-settings-structure-programs)).

- **Facts.** Read per selected address and graph basis from the `element` route. While the selection
  follows a save, or the read is out, every control is disabled and says so. A KST_SOURCE_TARGET_STALE refusal (an
  address of an older roster) reads the graph again, which rebases the selection and reads the facts
  anew. `writable: false` disables every control with the reason. An element that `instance` or
  `mount` names is changed through the owning instance's slot form, not by node edits (KST_EDIT_INSIDE_TEMPLATE_INSTANCE).
- **Controls.** A string, number or boolean attribute (`class` included) is a field committed on
  blur or Enter; a boolean toggles; Remove removes; a new attribute is a name and a text value. An
  `expression` attribute shows a marker, never its source, and changes only through its own "Replace
  with text" action. Text content is editable when the element has none or one text child
  (`jsx.content.set`); other content is read-only. A component use's literal prop is the same entry
  on the use's row. When the element has a spread, an attribute set, removal or replacement first
  asks "Save anyway", since the spread may supply or override the name; a text change does not. One
  gesture's entries name one element and `scope`, so the write groups them into one element edit.
- **Local previews.** A literal attribute field or the text field shows each input on the page
  before its save through the page's local preview port ([Execution](execution.md#previews)).
  - **Eligibility** is checked when a candidate opens: a port on the page, a slot for the control in
    the facts ([Authoring surface](authoring-surface.md#application-writes)), no agent turn and no
    unsettled gesture, the facts' revision served with the selected row's output current at it
    (rendered, nothing at another revision), and render scope `once` or definition mode taken. Later
    inputs are not checked again. Anything not eligible saves without a preview.
  - **Value** is the one the commit writes; a field holding none (empty text, `-` in a number field)
    ends the candidate. A boolean toggle opens, sends and commits in its one click.
  - **Commit.** Enter, or a blur after a change, commits the candidate, writes, and gives the port
    the reply: `saved` once history status serves the saved revision, any other at once (a refusal
    or `unavailable` as `refused`, an unknown as `uncertain`). A commit while an earlier save waits
    for its release answers that one `uncertain`.
  - **End.** Esc restores the saved value and ends the candidate; a blur without a change, a plan
    that sends nothing, a new selection and an agent turn end it too.
  - **One preview per page.** A page holds the agent stream's preview or a local candidate's
    ([Execution](execution.md#previews)): the next aborts it first, an agent preview aborts a local
    one, a local one refuses under an agent preview, and cancellation aborts only an agent preview.
    The port (`Symbol.for("karst.local-preview.v1")`) installs the latest value once per frame and
    answers each commit in order; once the saved release installs, its module id at the path must
    equal the candidate's, else KST_LOCAL_PREVIEW_MISMATCH turns the port off for the page.
  - **Problems.** A failed install shows its diagnostic and keeps the input. A mismatch (KST_LOCAL_PREVIEW_MISMATCH)
    shows its diagnostic, keeps the input and turns previews off until the page reloads.
- **Instances.** The form lists every slot of the owning instance's template, from the template's
  `catalog` read under the instance's recorded fills, with those fills as current values; while that
  read is out or failed it lists the recorded root fills. A literal slot, filled or left empty at
  insert, is a field, or a choice where the read lists its values (a boolean is true or false); a
  child template slot, a data or expression slot and one waiting on an upstream value are read-only.
  A write is `instance.update {id, changes: {fills}}`: a root slot written alone, a slot inside a
  child restating its whole root slot from the recorded fills with every child keeping its recorded
  key. A slot recorded as anything but a literal is not edited here.
  - A child list slot shows its keyed children in order, each a focusable row that Alt+ArrowUp and
    Alt+ArrowDown move, with Up and Down buttons (`structureChildListV1`); once a reorder's save is
    read back, its new place is announced and the moved row takes the focus again, unless the focus
    has since gone outside the inspector; a key that cannot move the child says why. An append
    control (`structureChildListAppendV1`) is a button for one template the slot takes, a menu for
    several. A press saves one `instance.update {id, changes:
    {append}}`, alone in its update, holding the palette's child for that template with no fills and
    no key, so the update allocates the new key and the existing children keep theirs. A template
    with a required slot the catalog list gives (or its parent would supply) has no valid child
    without a value, so it is left out with its required slots named. A list not filled yet takes a
    first child; no count limits the control. A reorder (`slot.reorder`, alone in its update)
    restates the list's root slot with every child in the new order and its fills unchanged; each
    child keeps its key, use, name and module, so its component and signal sites pair across the
    save and it usually keeps its state.
  - Neither control is offered during an agent's turn or an unsettled gesture, on a selected row
    whose output is `basis-differs`, while a slot waits on an upstream value or lists no template,
    where a slot edit is gated, where the list (in a child or elsewhere in its root slot) holds a
    value the form cannot restate (an expression recorded without its source), on an assembly part's
    list without "Override this part", or where the instance holds several nodes of the list's
    holder template, which `append` refuses (KST_APPEND_TARGET_NOT_UNIQUE `several`).
  - A part of an assembly is changed through the assembly's parameters (`assembly.update {id,
    changes: {params}}`); "Override this part" is a separate, labelled action that edits the part's
    own slots. Where the owned element's render scope is not `once`, slot and parameter edits wait
    for definition mode like node edits; their entries carry no `scope`.
- **Definition mode.** An element whose render scope is `once` needs no mode. For `repeated` or
  `unknown` the controls are disabled until the person takes "Edit definition", whose label comes
  from static facts, never observed counts: the owning definition, its JSX uses from the definition
  node's reference read (`{node, references: true}`) with no count when the read proves none (the
  entry or a route component), "every item" for a loop, "unknown" when unproven, and the use sites
  listed. While the mode is on a banner describes it as taken (its definition and the label of the
  control it was taken from, never a label recomputed from a later selection), and every node entry
  carries `scope: "all"`, which `application_write` requires for such places (KST_EDIT_SCOPE_AMBIGUOUS). It covers
  the definition (the module-level declaration the address's container names) and ends when the
  person selects outside it, leaves it, or clears the selection; it survives a save that rebases the
  selection. Selecting a row is not consent. For a component use that renders once, the palette
  offers the mode an insertion inside it needs, labelled "inside <Tag>, which decides how often what
  it is handed renders".
- **Palette.** Items come from the `catalog` list: an element template (library, project or derived
  from a catalog component) goes into JSX, a page template on a route (a layout page takes only the
  path), a collection preset in a new module, a blueprint (one that targets a project) creates an
  assembly, an area recipe expands. A family part is listed with the slots that take it and is given
  only as a child there. Insert opens them as a searchable list grouped as Elements, Pages, Modules,
  Assemblies, Recipes and Parts (`structurePaletteGroupsV1`: every word of the search in a row's
  name, source, part slots or description); the arrows move the highlight and Enter takes it, and
  Enter before any arrow takes the first match once something is typed. A part is not chosen. A form problem shows under
  its slot, parameter, part or placement row, the template's and the read's above the form's Insert
  (`structurePaletteProblemsByRowV1`). A JSX position is `first` or `last` inside the selected element, or
  `before` or `after` it, which needs its holder to be an element or fragment and is disabled
  otherwise; an unwritable module disables all four. A slot or parameter waiting on an upstream
  value is not fillable until that is filled; a data slot (a collection, field, scope binding or
  child template) takes only a listed candidate, and one that lists none cannot be filled, so the
  form never invents a collection or server function. The form reads the template, blueprint or
  recipe again after each value, and whenever the selected element's facts come back under another
  basis or a write is refused stale, since candidates depend on upstream values and the read's basis
  is what a submit sends; it lowers against the read made under its current values to exactly one
  entry (`instance.create`, `assembly.create {blueprint, params, placements}` with the component
  parts its params keep placed at the selection, a position picked for a part since turned off
  left out, or `recipe.expand`), or names every problem. The form is kept through a
  refusal and closes once its insert saves (a read of the same values would refuse what it just
  made, KST_RECIPE_PARAM_INVALID). A read updates the form's controls in place, so an open chooser or a focused
  field survives a reply; a different item gets a fresh form. A submit needs a selected element
  whose facts are read, even for a page, module or recipe item.
- **Insertions and definition mode.** An inserted element renders wherever its new parent's content
  does, so an insertion needs definition mode when that place is not provably once: beside the
  selected element, when it does not render once; inside it, also when its tag is not intrinsic,
  since a component decides how often it renders what it is handed. A covering mode lifts the need;
  the palette offers taking it when a chosen position needs it.
- **Moves.** The Move section offers Up, Down, Into previous and Out of parent (Alt+Arrow on the
  tree) and "Move to…". Each is disabled with the planner's reason, or says what the move does to
  the element's state: within one parent it "usually keeps its state"; moved to another parent,
  state it holds itself "starts fresh". A move is one gesture with one `jsx.move` entry. The facts
  of the rows a candidate needs are read from the `element` route when it becomes a candidate, once
  per graph basis of the tree; until then the control says "Checking…".
  - **Intents.** `up` goes before the previous direct sibling, `down` after the next, `into` last
    inside the previous direct sibling, `out` after the parent, in the parent's parent. "Move to…"
    goes `first` or `last` inside a destination row, or `before` or `after` it.
  - **Direct children.** Only a `direct` child moves, siblings are the direct ones, a `before` or
    `after` sibling must be direct, and `out` needs the parent direct too.
  - **Landing.** The element the moved one lands in has an intrinsic or catalog head, or is a
    fragment holding the sibling it lands beside; a fragment's children land in the nearest element
    around it. A sibling or `out`'s parent whose `holder` is `other` (a returned root, a branch, a
    callback's result) takes nothing beside it. A `first`/`last` destination needs no holder: a
    `For` callback's `li` and a returned root are destinations.
  - **HTML nesting.** Into another parent the planner applies the HTML content model
    (`@karst/nf-core/html-content-model`) as the classifier does: the tag the moved element becomes
    (a catalog component's from `CATALOG_COMPONENT_ROOTS`; for a component whose tag is not known,
    `intrinsicParentModel`) against the tag the new parent's children land in, then against that
    parent's ancestors in its container, and those against every intrinsic element inside the moved
    one. A pair the table does not decide is offered.
  - **Not offered**, with the reason (`structureMoveRefusalTextV1`): a source whose output is
    `basis-differs`; a row of an earlier tree build whose key now names another address
    (`stale-row`); a fragment as source or as `first`/`last` destination; `out` of a fragment
    (`fragment-parent`); a returned root; a source, sibling or `out` parent that is not direct; no
    sibling before or after; into or beside itself or anything inside it; into another parent
    written in a definition the moved element renders (`recursive`); inside a control-flow row or a
    component that is not a catalog component; an end, or the element it lands in, inside a template
    instance or carrying `mount` (KST_EDIT_INSIDE_TEMPLATE_INSTANCE); an unwritable module; a refused facts read; a nesting
    HTML does not allow. Capture, name collisions, comments and imports are the executor's, shown as
    the save's refusal with nothing saved.
  - **Recursion.** What the moved element renders is the components of its element and of the rows
    inside it, then what the rows of those definitions use, as far as the tree holds them; a
    definition with no rows in the tree (a collapsed use that is no root) shows nothing further, and
    a lexical head names no definition. A move within one parent is offered. `jsx.move` itself does
    not refuse a recursive result: a recursive component is legitimate.
  - **Scope.** Within one parent the element keeps its render scope. Into another parent, where it
    renders is decided by the destination for `first`/`last` and `into`, by the sibling for
    `before`/`after` and by the parent for `out`, as the palette's inside-versus-beside rule. When
    the element or that place is not proven to render once, the move waits for "Edit definitions",
    labelled from both ends' static facts (`Edit definitions: App, once -> Card, 2 uses`; two ends
    of one definition and scope name it once: `Edit definition: Row, 2 uses`); the entry then
    carries `scope: "all"`. A move mode covers that ordered pair of ends only, each a definition and
    the scope its label names (`once`, `inside <Alert>`, uses, every item, unknown; use counts are
    not compared); another pair, the reverse or another scope of the same definitions included, asks
    again. It is apart from the element's definition mode, shows a banner with the label as taken,
    and is kept while the selection stays in either definition.
  - **Move to…** The next tree row clicked, or the row chosen with the arrow keys and Enter, is the
    destination, and its four positions are offered as moves; the click neither selects nor ends a
    mode. Esc or Cancel ends it, as do sending one move, selecting another element and a graph basis
    change of the tree. Any displayed row can be the destination, an empty region's authored element
    or another module's included.
- **Drag.** A drag moves the selected element to the place under the pointer as one move.
  - **Start.** On the canvas while Pick runs, a press inside a root of the selected row's rendering
    (the clicked rendering when there is one, else any rendering placed on the row's chain), past 4
    CSS px; any other press stays a pick. Without Pick, from the handle of "Edit on the page". The
    picker captures the pointer on a connected 0×0 fixed Helm element
    (`data-helm-element-picker="drag"`), which `elementsFromPoint` never returns. In
    the tree, a primary press on the selected row past 4px, with pointer capture on that row. No
    drag starts while the inspector is blocked (a pending, unknown or confirming write, the agent
    lock, the source's facts unread); the notice says why and stays while the write that blocked it
    ends and its graph is read, and from there as a drop's notice does, except that the save
    clearing the selection keeps it.
  - **Hit.** On the canvas, the topmost element under the pointer (`document.elementsFromPoint`)
    that the observation resolves and `pickableElement` admits, none when an element of Helm or chat
    (`PICK_EXCLUDED_ROOTS`) is above it. It maps to the row whose current rendering it roots (its
    own site's row when it roots several), or to none; its ancestors are not tried. In the tree, the
    row under the pointer and its box.
  - **Position.** The pointer's y against the hit's box: the top quarter `before`, the bottom
    quarter `after`, the middle half inside, `first` above the centre and `last` below it.
  - **Checks.** Each candidate is planned as a "Move to…" intent, its rows' facts read on hover. An
    offered candidate's entry is sent to the `check` route at the move's write basis (the selected
    element's facts reply's), one check in flight, the newest candidate sent when the reply arrives.
    A verdict is kept per `jsx.move` entry (source, destination, position, consent); a change of the
    basis, the tree's graph, the selection's serial or the inspector's block clears the verdicts, a
    reply sent before it sets none, and a new graph also drops the hovered candidate. Returning to a
    checked candidate sends nothing. A stale-basis refusal (KST_SOURCE_TARGET_STALE) and an unanswered check show
    only while the candidate stays hovered and are not kept; a stale one reads the graph again.
  - **Indicator.** The hovered candidate is drawn on the hit element through
    `createPageHighlight(document, "drag")` and on the hovered tree row: an insertion line for
    `before` or `after`, a box (a tint and outline on the row) for inside, in the `target` tone when a release
    would save and `candidate` otherwise, labelled with the place (`Before <div>`, `Inside <div>,
    first`) or why not. The label also shows above the tree, as a status line. During a tree drag a
    chip with the dragged row's label follows the pointer.
  - **Drop.** A release plans the candidate afresh and sends it through the keyboard's gesture path
    (`dropMove`) only when that entry has an `ok` verdict, the inspector is unblocked and the fresh
    plan is the checked entry at the checked basis. Any other release saves nothing and says why;
    the notice stays until another selection, a later revision of the tree's graph, a gesture or the
    next drag (`structureDragNoticeShownV1`).
  - **Cancel.** Esc, `pointercancel`, lost capture and the picker's stop cancel a drag, and nothing
    is saved. A tree drag hears Esc at window capture, before the picker's document listener, so
    Pick keeps running; the release's trailing `click` is swallowed, so it neither selects nor names
    a "Move to…" destination.
- **Gesture.** One completed gesture (a committed field or a submitted form) is one write under a
  fresh `requestId`, one at a time: while one is pending, unknown or being confirmed every editing
  control is disabled and nothing is queued. A gesture binds its request, the control and the
  person's input there, and its owner, the selection's serial (kept while the selection follows a
  save). A reply settles only the gesture that sent it; one for an owner the person has since left
  is a notice with the outcome and the input, never applied to the new selection.
  - Shown: a pending gesture as a "Saving …" line; an unknown, refused or confirmation-required one
    as an alert with its answers at the inspector's top, where an edit's spread ask ("Save anyway")
    and why an edit sent nothing show too. An alert to answer (a confirmation, the spread ask, an
    unknown outcome's "Ask now") takes the focus to its first answer, since the field it came from
    commits on blur, unless the focus has since gone outside the inspector. When an alert, a mode's bar or the palette's form goes with the focus, the focus
    returns to what held it before the alert, or to the control that takes the bar's or form's place.
  - `saved`: the graph is read again and the selection follows (above); the draft goes, and no
    message shows: the field holds the saved value. `unchanged`: nothing was saved; the facts are
    read again.
  - `refused`: the diagnostics show in the alert and the input stays for a retry or Cancel; it is
    never resent by itself. A stale basis (KST_SOURCE_TARGET_STALE) reads the graph again first, so the selection
    is rebased and the facts re-read. A refused or confirmation-required gesture of a selection the
    person leaves ends with a notice naming the input.
  - Unknown (a failed fetch, a 5xx, `uncertain`): shown as unknown, never as saved or refused. The
    same body and `requestId` are sent again after 1 s, doubling to 30 s, which returns the stored
    outcome; a resend the route does not answer (`unavailable`) stays unknown. "Ask now" asks at
    once; "Stop asking" ends it with a notice that it may have saved, is no longer tracked, and
    names the input, and the graph is read again.
  - `confirmation-required`: nothing is saved and the reasons show. A reasons-only confirmation is
    answered by "Confirm and save", the same entries and basis with `confirmation` and a fresh
    `requestId`. Misfits and rename questions are answered in the same form through
    `confirm_operation` by `operationId`, which settles the gesture (saved is done; a refusal keeps
    the confirmation with its message); the page needs a conversation to send it on. A failed
    request or `uncertain` there is not asked again (a settled operation answers unavailable): a
    notice that it may have saved, and the graph is read again.
  - Reload: a pending, unknown or confirming gesture's body, `requestId` and input are kept in this
    tab's session storage whenever they change, and a new session sends a pending or unknown one
    again with the same body and `requestId` and no owner, so its outcome shows as a notice. A
    confirming one is not sent again: a notice that it may have saved, and the graph is read again.
    A record that does not parse is dropped. Reload preparation reports whether the record is kept;
    a failed storage write is not counted as kept and is tried again on the next change.
- **Edit on the page.** A chat's Edit on a picked element (`requestPageElementEdit`, `helm-shell.ts`)
  shows this tab, which takes the request once it has loaded (`structure-page-edit.ts`). It stops a
  running Pick, gives the outline its place back and, with the graph read and the tab shown, selects
  the element as a pick does; a stop shows its reason.
  - **Wait.** While a release is on its way, an Edit waits and then starts by itself
    (`structure-page-arrival.ts`): a write of the inspector is out, the graph is still at the last
    saved write's basis or not at the served release, or the element's output is not at it. A node
    the release replaced is taken only when proven: the element was its site's one rendering, the
    rebase route preserves the site and every use on its path, and that site has one rendering now
    under those uses. Otherwise, always for a replaced node of a repeated element, a notice asks to
    pick it again and nothing is selected. Another selection, Pick, an agent's turn, another Edit and
    hiding the tab end the wait; when the person typed somewhere during it, the element is selected
    and its text does not start. After 10 s the element is selected as it is, which says why it
    cannot be, or is asked for again when it is gone. A release that arrives while the element is
    being selected starts the wait again.
  - **Start.** Once the facts are read and nothing blocks the inspector, the element becomes
    `contenteditable="plaintext-only"` with the caret at its end (`structure-page-text.ts`) when the
    content is one text or none, the element is writable, the selected row rendered it and its DOM is
    exactly that text. An element that renders in more than one place waits for "Edit definition".
    Anything else leaves the page alone and a notice says why.
  - **Typing.** The element's key, input, clipboard, press, drag and focus events stop at window
    capture, so listeners of the application do not get them, nor the release of the key or press
    that ends the typing; window-capture listeners it registered earlier do, and a touch outside that
    becomes a scroll brings its later events. A paste is one line of
    plain text, without line breaks around it. Keys of an input method's composition neither save
    nor restore.
  - **End.** Enter, Tab, a press or focus elsewhere, hiding the tab or another Edit saves; Esc
    restores. A press on the application only ends the typing; one on Helm also acts. The element's
    own child nodes, attributes and style are put back first; after a change of the page's, its
    change stays and the typed text goes. Unchanged text sends nothing; empty text restores with a
    notice.
  - **Save** is the text field's `content.set` gesture without a local preview, whose candidate would
    replace the element. The page keeps the typed text while the outcome is out and after `saved`,
    also when the selection has gone by then (`savedWrite`). An outcome no longer asked for ("Stop
    asking") shows the element's text in the source, read through the rebase route, and stays as it
    is when that read fails or the element is typed over again; any other outcome shows the saved
    text again, and the inspector's alert or notice holds the input.
  - **Dropped.** An agent's turn, the element leaving the page (a release, a navigation) or the page
    changing its text ends it unsaved with a notice that says why, and that text was not saved when
    some was typed; another selection meanwhile is found at the save and drops it likewise. Leaving
    the document or disposing the tab drops it without one.
  - **Handle.** A grip (`structure-page-handle.tsx`) stands left of the selected rendering's first
    line, else right of it, else inside its top right corner, when the planner offers the element a
    move within its own parent, or a move's "Edit definitions" names it as the source. Otherwise
    nothing shows. It follows scrolling, resizing and the selection's rendering across a save (the
    row's first rendering when the selection has lost the clicked one), and is hidden while that is
    not on the page, a scroll container's or `contain: paint` box leaves out its first line (a
    transform or `clip-path` does not count), Helm covers its place (checked at each layout change)
    or the outline is back.
    It is only for the selection Edit made. Another selection or Edit, hiding the tab, and an Esc
    that nothing else took end it; the Esc that ends the typing or a drag only does that.
  - **Dragging the handle** is the canvas drag without Pick (`handlePress`): the same start,
    checks, indicator, drop and notices. The press ends the typing first, so a text that then saves
    blocks the drag. The handle holds the pointer until the release, also after Esc, and its events
    stop at window capture; hiding the tab cancels the drag.
- **Agent-turn lock.** While the history status says `agentEditing` (a service conversation's turn
  or generation run holds the writer), every editing control, "Confirm and save" and the misfit
  Confirm are disabled and say an agent is editing; selection and inspection still work, and nothing
  is queued or replayed. A terminal attachment does not lock, and a turn that starts while a gesture
  saves is not blocked; a write that races a turn gets KST_HELM_EDIT_DURING_AGENT_TURN and is shown as refused with its
  input kept, and a gesture that meets an agent's save gets KST_SOURCE_TARGET_STALE.

## Limits

- Select mode blocks pickable targets' `pointerdown` with that press's `pointerup`, `click`,
  `dragstart` and `selectstart` and a drag's events at document capture only: keyboard input,
  `pointermove` and touch handlers outside a drag, and window-level handlers registered before the
  picker still reach the application, as do `contextmenu` and `auxclick`. A press taken before the
  picker stops stays taken until its release and the click that brings. The view says what is not
  blocked while select mode is on.
- The Structure view has no expression rows, no program rows and no package-component expansion. Its
  counts are observations at the served release, and empty and unmounted control-flow regions look
  alike. The selection follows an accepted revision only through `preserve` rows.
- Under a root whose own path is `[]` ending early (a compiled route level), a pick whose outermost
  use (or the element) is written outside the root's own body stops `path-incomplete`, cut or not:
  so does a pick in a component the root calls directly (`Row(props)`), or one behind a cut package
  use inside a component declared in the root. A route the table mounts through an inline function
  (`component: () => <Home />`) is a `use` written in the table's module, so a pick in it selects
  under the root whose tree holds that use, else stops `outside-tree`; a project component a package
  renders in a detached root reads `entry` and is a root of its own.
- A local preview covers a literal attribute or a sole text child of a module the served interpreted
  release issued unchanged; every other edit shows only after its save.
- The inspector edits literals only: an expression attribute is replaced, never edited; content that
  is not one text, a slot recorded as anything but a string, number or boolean literal, an assembly
  parameter that is not one, JSX removal, and data are not edited here.
- A move goes only to a destination row of the displayed trees; a `<For>{(x) => null}</For>` has no
  element to move into. A template instance's child moves only within its own list, one place at a
  time; nothing moves between slots or instances.

## Decisions

- A canvas reveal through two uses of one component stops as `ambiguous`: a guess would select a
  wrong row without saying so. Rejected: selecting the innermost use.
- A row inside an expansion of a component-scoped declaration counts its renderings as unplaced,
  since no instance's ancestry holds the use. Rejected: counting every match of the site.
- A Structure selection's page basis is the served release only, and a move of it keeps the
  selection; only the graph basis, which a site address means, moves it through the rebase route.
  Rejected: clearing on any basis change or on every `bases()` change, which a gesture's own save or
  hydration would trigger.
- An insertion inside a non-intrinsic element needs definition mode even when the element renders
  once, since the element facts do not prove how often a component renders what it is handed.
  Rejected: treating the parent's render scope as the inserted element's.
