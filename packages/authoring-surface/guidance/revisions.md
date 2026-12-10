# revisions — project history, human confirmations, program profiles and previews

## History

Give each complete project source change a concise title and, when useful, a description; program changes take no
revision metadata. Put title, description and milestoneId in the outer metadata object of the source mutation, acceptance
retry or preview that takes one. title:null requests a deterministic title; description:null clears a description;
milestoneId:null leaves a revision ungrouped; an omitted milestone takes the project default when a new attempt is bound. A
refused working draft keeps its metadata; repair it before starting unrelated work. An unchanged source change creates no
revision.

Use update_history to create, edit, complete or reopen milestones, assign existing revisions and set the project default,
without accepting source. Completing a milestone pins an exact durable return target, not activation or serving. Read
current annotations and versions with read_history before editing them. Milestone summaries report memberCount; read
members with query kind milestone-members. Pages can stop early: continue nextCursor until null. Historical source reads
take a selector or ref and a project-relative path.

Use view_revision to select an exact revision, milestone return target or latest, without accepting source or changing
current data and drafts. Historical mode guards project authoring; return to latest to resume. Use restore_revision to admit
the selected complete source and assets as a new latest successor: it keeps later history and current data, refuses dirty
work or incompatible admission, and can return unchanged. Keep a stable operationId for each history write and reuse it to
recover a lost response, never for a different request. On restore confirmation-required, no source was accepted: show the
reasons to the human, then only after explicit approval repeat the same operationId, target and metadata with confirmation
{assessmentId, reasons} copied exactly. A confirmation with misfits lists current rows the restored shape rejects, with
their options; only the human answers it, in Studio or with karst restore. A changed assessment needs a fresh decision. Report
accepted, application and served delivery phases separately.

## Confirmations

status confirmation-required saves nothing and does not block other writers. Show the exact confirmation reasons to the
human. Only after explicit human approval, relay confirmation with the exact assessmentId and reasons returned: on the
same request when the tool saves directly (an application_write batch or direct save; get_guidance topic application
section One-entry writes), otherwise on accept_draft, because pending source remains in the draft. karst confirm
approves the named operation through the human control path. Editing, discarding or a competing save invalidates that
consent request. Without confirmation accept_draft only retries admission, and with one on a clean draft it refuses
KST_CONFIRMATION_STALE: nothing is pending there. A confirmation with misfits lists rows of current application data that the change's
collection declarations reject, each with its options, and may have no reasons; only the human answers it, choosing one
option per misfit in Studio or with karst confirm --choices. accept_draft refuses a confirmation that carries choices or
misfits or has no reasons (KST_SOURCE_REQUEST_INVALID), and relaying the assessmentId and reasons of one that lists misfits asks again
(KST_CONFIRMATION_STALE person-only). A change that removes a field and adds one of the same type, or removes a collection and adds
one with equal fields, asks whether it is a rename when the project database already holds that collection: the
confirmation lists renameQuestions before any misfits. Declaring fieldRenames [{entity, from, to}] or
entityRenames [{from, to}] on the patch that makes the change or on accept_draft answers it, and the values move to the
new name; entity is the collection name, the string collection ("todo", ...) declares, after any entityRenames of the
same save. accept_draft also takes renames, one {action: rename, to} or {action: unrelated} per question id; unrelated
keeps the old values retained and starts the new name empty. The human may answer instead, in Studio or with karst confirm
--renames.

## Program profiles

set_program_profile sets a saved program's profile override to strict or relaxed, or null to inherit current project
defaults, through normal admission. Source edits preserve it; module overrides remain effective. Profile changes require
fresh execution. Configuration-only changes admit a durable successor even when source is identical; exact historical
exports retain earlier execution facts, restore uses current configuration and leaves the configuration file untouched.

## Configuration refusals

A configuration admission refusal stops affected execution before serving and retains inspection, source repair and
checkpoints. Report saved and actually running revisions separately. A failed live update retains its actual
predecessor; a failed reversion stops that execution with a diagnostic. State reuse requires verified source sites and
runtime instances, never names or creation order.

## Early previews

Enabled early previews show qualified unsaved client source in compatible current browsers. Unsaved server code and
schema changes run on a provisional server that reads saved rows through the candidate's shape and never writes; an
action or server function that writes during a preview refuses KST_PREVIEW_BLOCKS_DATA_ACCESS. Executor and profile
changes wait for save. A browser running an older failed activation cannot preview a newer saved
basis. Cancellation returns to the latest applicable saved execution and cannot undo real server/database effects.
