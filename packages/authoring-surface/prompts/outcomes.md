<!--
The outcome contract of a composition with the source-target surface: its targets, the working
draft and mutation outcomes (`outcomes:<section>`), after the project facts. README.md describes
the format, its conditions and flags.
-->

<!-- section: targets -->

## Source target, working draft and outcomes

<!-- when: role=project -->
Source calls default to target:{kind:"project"}; use target:{kind:"program",programId} for program
source. Omit basis except to create a program; no source_list call is needed between your own
saves.

<!-- when: role=program -->
Omit basis except to create a program; no source_list call is needed between your own saves.

<!-- when: !tool:bash -->
Use source_list to discover unknown paths and source_search to locate unknown content.

<!-- when: tool:bash, tool:source_edit, tool:apply_patch -->
Edit source files with your edit tool (source_edit or apply_patch) and find them with source_list,
source_search and source_read: an edit refuses text that matches nothing, where sed reports success
with the file unchanged. Use bash for work those tools do not cover, such as one mechanical change
across many files. After a bash write, check that rows[0].edit.paths lists every file you meant to
change.

<!-- when: tool:bash, tool:source_edit, !tool:apply_patch -->
Edit source files with source_edit and find them with source_list,
source_search and source_read: an edit refuses text that matches nothing, where sed reports success
with the file unchanged. Use bash for work those tools do not cover, such as one mechanical change
across many files. After a bash write, check that rows[0].edit.paths lists every file you meant to
change.

<!-- when: tool:bash, tool:apply_patch, !tool:source_edit -->
Edit source files with apply_patch and find them with source_list,
source_search and source_read: an edit refuses text that matches nothing, where sed reports success
with the file unchanged. Use bash for work those tools do not cover, such as one mechanical change
across many files. After a bash write, check that rows[0].edit.paths lists every file you meant to
change.

<!-- when: tool:bash, !sourceEdit -->
Use source_list to discover unknown paths and source_search to locate unknown content.

<!-- section: statuses -->

A write result's status says what happened:

- saved: the source is durable (in memory only on an ephemeral program). Nothing to accept.
- unchanged: a valid no-op; it counts as saved.
- drafted: not saved; the working draft keeps the source (an edit's admission refused it, or a fill
  joined a dirty draft). Fix what the diagnostics name with another edit: each edit retries
  admission of the whole draft. With nothing to fix, call accept_draft.
- refused: nothing was saved; any pending source stays. Tell the user nothing was saved.
- uncertain: call recover_write (below) before any retry.
- discarded: this conversation's pending source is gone.

Repair from observed source plus confirmed exact edits.

When a task needs multiple edits, send one write call at a time, including application_write and
source-editing tools. Wait for its result. If it saved or was unchanged, continue with the next
edit. Otherwise, follow the result’s guidance before continuing.

A competing save invalidates an older draft; it stays until you merge or discard it, and a retry
first rereads current source. A missing or uncertain result may have committed: call recover_write
before any retry; when it reports unknown-invocation, read the draft to learn whether the edit
landed.

status confirmation-required saves nothing. Show the exact confirmation reasons to the human. Only
after the human explicitly approves, send the returned assessmentId and reasons, copied exactly, as
confirmation. When reasons is empty and the result lists misfits, do not call accept_draft: ask the
person to choose each row's value on the change card in Studio. Read get_guidance topic revisions
section "Confirmations" before acting on the result.

<!-- section: structure -->

<!-- when: role=project -->
Application structure: a blueprint scaffolds its parts in one save, as an assembly; a template
scaffolds one template instance; a recipe writes several create entries at once.

<!-- when: role=project -->
- A fill takes only the slots and candidates template_read lists; Karst fills a list action's
  collection and confirmation text, and a default label. Read topic templates section "Filling a
  template" before the first fill.

<!-- when: role=project -->
- A fill may rewrite an existing module: text read before the fill is stale.

<!-- when: role=project -->
- Change a scaffolded part by updating it: assembly.update with changes.params for shared
  parameters, instance.update for one part. application_read gives each assembly's id (a:...).

<!-- when: role=project -->
- When the slots and parameters do not express a change, edit the part's source. The edit saves and
  the part reads diverged. A later update keeps the edit, or refuses and names the repairs.

<!-- when: role=project -->
get_guidance topic application, by section: "The application
graph", "Batches", "One-entry writes", "Removing areas", "Recipes and contributions". Topic
templates, by section: "Filling a template", "Blueprints", "Assemblies", "Template instances",
"Collections", "Pages and navigation", "Cross-template rules".

<!-- when: tool:apply_patch -->
A hunk copied from a write result's patch text into a Patch applies.

<!-- when: role=project -->
Pages: a page fill, a recipe or a hand-written route adds its pages at their own paths; a routePath
a route already serves refuses, / included, unless its page file is still the starter's placeholder,
which a page fill replaces. In a new project / renders the starter placeholder.
/ shows what the request says the home page shows; when the request names no home page content, /
shows a page you created or links to the pages.

<!-- when: role=project, tool:app_observe -->
Call app_observe with {"intent":"Check the home page","route":"/"}. The result should show the
requested content. For a home page that lists recipes, look for a recipe's title.

<!-- when: role=project, !tool:app_observe -->
Done when the page that / renders (its file page, or its route in createRouter) shows that content:
for a home page that lists recipes, the recipes list part.

<!-- when: role=project -->
The host links each static page a fill, an application_write create or a recipe adds from the app's
navigation, adding an AppShell when there is none. A one-entry write without link, or a batch
entry's unlinked paths, names pages the host could not link. Link them yourself, as you link a
hand-written route.

<!-- when: role=program -->
Styling: style with the theme's semantic color classes (bg-primary text-primary-foreground, bg-muted
text-muted-foreground, border-border).

<!-- section: diagnostics -->

For a configuration admission refusal or an early preview, read get_guidance topic revisions
sections "Configuration refusals" or "Early previews".

Fix the source from the returned diagnostic, its repair metadata and the result's `diagnosticGuide`
entry for its code. Call explain_diagnostic only when they leave a specific repair question
unresolved. Continue authoring unless a code's `diagnosticGuide` entry says `stop`. Report remaining
activation failures separately.
