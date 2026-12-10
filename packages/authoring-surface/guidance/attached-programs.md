# attached-programs — programs beside native application elements

An attached program is a saved program that runs beside native application elements
without editing application source. It can insert one of its components before or after a native
JSX element, or replace a native event handler. It is placed for every viewer of the running
application. Use it when the user wants behavior added to an existing screen and the application
source should stay as it is. The order is: discover, declare, attach, inspect, repair, detach.

Attachments need `execution.attachmentHooks: true` in `karst.config.json`. Only the user can
change that file: ask them to set it, restart Karst and reload open pages. While it is off,
`set_program_attachment` and `attach_program` are not offered, discovery answers the node's plain
read with KST_ATTACHMENT_HOOKS_OFF in `diagnostics` and no anchors, nothing attaches, and a save of a program that
declares or keeps operations refuses KST_ATTACHMENT_REFUSED_HOOKS_OFF `hooks-off`; save with `attachment: null` to edit it as
an unattached program meanwhile.

**Discover.** Call `application_read` on the project target with `{ node: "decl:<module stem>#<name>",
attachments: true }` for the component whose elements you want to attach to (the node id is the one
`application_read` gives it). The anchors print as `anchors` blocks: each row is an anchor's short
handle, then the scope `bindings` it sees (`{ name, kind, assignable, position, targetable }`), its
`host` (the component, or the control-flow element whose row callback holds the anchor) and its
`operations` (`{ kind, event?, supported, placement?, refusal? }`). Use only anchors whose operation
is `supported: true`. `unavailable` counts the elements that are not anchors, by KST_ATTACHMENT_ANCHOR_SUPPORT_MISSING reason;
components and control flow are among them. Elements of compiled and interpreted client
declarations are both anchors.

**Declare.** Write the program first. Each operation's entry is an exported function of the
program. Its first parameter is the anchor host's scope, and it must carry a type annotation
(an unannotated component parameter refuses KST_COMPONENT_DECLARATION_FORM_INVALID). An insert entry is a component:
`export function DeleteRow(scope: { row: { id: string } }) { … }`. A handler entry receives the
scope, then the native handler's arguments:
`export function confirmEdit(scope: { setEditing: (value: boolean) => void }, event: MouseEvent) { … }`.
Use the scope only as named members: `scope.row`, `scope.setEditing(true)`, `scope.count = 2`, or
`const { row } = scope`. Passing, storing or spreading `scope` refuses KST_ATTACHMENT_SCOPE_ESCAPES. A member the host
does not declare, or an assignment to a binding without `assignable: true`, refuses KST_ATTACHMENT_SCOPE_BINDING_INVALID. A
strict program cannot attach; keep the relaxed default.

Then call `set_program_attachment` on the program target with `attachment: { operations: [...] }`.
Every anchor must come from one discovery read of the current project source; all anchors of one
program must share one `host` (KST_ATTACHED_PROGRAM_SPANS_HOSTS). `attachment: null` clears the declaration.

```json
{
  "target": { "kind": "program", "programId": "row-tools" },
  "base": "<rosterId:modulePath from the anchors block's head line>",
  "attachment": { "operations": [
    { "operationId": "delete-row", "kind": "insert-after",
      "anchor": "<supported anchor's short handle>",
      "entry": { "modulePath": "karst-programs/row-tools/row-tools.tsx", "exportName": "DeleteRow" } },
    { "operationId": "confirm-edit", "kind": "replace-handler", "event": "onClick",
      "anchor": "<supported anchor's short handle>",
      "entry": { "modulePath": "karst-programs/row-tools/row-tools.tsx", "exportName": "confirmEdit" } }
  ] }
}
```

The values are illustrative; copy the base and short handles your discovery read printed. A saved
result carries `attachment`: the derived contract with its base, its host and per operation the
scope members it uses. Contract refusals are KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED–KST_ATTACHED_PROGRAM_SPANS_HOSTS. A declaration against an older
roster refuses KST_ATTACHMENT_OPERATIONS_INVALID `stale-roster`: read the attachments again and redeclare. Saving the
program's source keeps the declared operations and derives their scope members again from the new
entries at the current base, so the contract always matches the saved source; an entry that
breaks a contract rule refuses the save with that code. Then `action: "update"` runs the new head.
`restore_program` keeps the current declaration and refuses when the restored modules lack
one of its entries.

**Attach.** Read `read_programs` with `kind: "list"`. Its `attachments` field gives the
current `selectionId`, whether hooks are running and configured, and whether a restart is
required. Call `attach_program` with `action: "attach"`, `programId` and that
`expectedSelectionId`. A stale selection refuses KST_ATTACHMENT_REQUEST_STALE with `refresh-attachment-selection`:
read the list again and retry. After saving a new head, `action: "update"` moves the attached
program to it. Each `attach_program` result carries the new `selectionId`.

**Inspect.** `read_programs` with `kind: "program"` returns `attachment`: `declared` (the
saved head's contract), `attached` (`state` running, pending or suspended, its revision and
`isHead`, `expiresAt`, diagnostics) and `pages`. Running on the host is not proof that a page ran
it: `pages` gives `clients` (open pages running the current selection), `running` (pages where the
program runs), `failing` (per `code`, `phase` and `cause`: the owners whose environment failed, or for
KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE `no-dispatcher` or `skeleton-mismatch` on an interpreted component the live elements
refusing) and `draining` (calls still finishing on a replaced revision). It is `status: "unknown"`
while no open page reports. A release or a reverted preview that re-runs an interpreted
component or keyed `For` row keeps its environment's state. While a preview is open, or a page
waits for a release's requalification, a program on a re-run host pauses: its output is hidden and
its handler replacements do not run. The page notices KST_ATTACHED_PROGRAM_CONTINUITY_LOST `host-rerun` (the program's host
re-ran with no paired successor, or the page's release no longer selects the program or its
requalification never answered, so its environment closed with its state), `host-dropped` (a host that waited for data never rendered
again) and `repeated-element` (an anchor element now repeats, so its placements restarted) are
not failures, need no change and are not counted in `failing`.

**Repair.** An application source change suspends an attached program when one of its anchors or
scope bindings no longer corresponds, changes kind or position, or loses support (KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST), when
its program revision is not qualified at the new base (KST_ATTACHMENT_SUSPENDED), or when the setting was off at
startup (KST_ATTACHMENT_SUSPENDED_HOOKS_OFF). Source acceptance proceeds; the program stops and keeps its source. A suspension is
durable: restoring the source does not resume it. The suspended `attached` entry carries `offer`:

- `remedy: "requalify"`: nothing in the program is at fault. Call `attach_program` with
  `action: "repair"`, `programId`, the offer's `expectedSelectionId` and `expectedRevisionId`.
- `remedy: "revise"`: `changes` names each failing anchor or binding. For a failing binding (for
  example a renamed one), edit the entry to use the current name and save its source. For a
  failing anchor, read the attachments again and save a new declaration with
  `set_program_attachment`. When both fail, clear the declaration (`attachment: null`), edit the
  entry, then declare again. Read the program again (its offer's `headRevisionId` now names the
  new head) and repair with `revisionId` set to it.

When the setting is turned back on, the list's `bulkRepair` offer resumes every program the
setting suspended with one `action: "repair-all"`.

**Detach.** `action: "detach"` removes the program; native behavior returns on later events.

A program has one host. Export is base-only: a checkpoint export contains the application without
its attached programs.
