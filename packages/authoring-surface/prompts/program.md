<!--
The program role's sections, after the core sections in a program conversation: its binding,
targets, working rules, asking and attached programs. Each section line opens one compiled prompt
section (`program:<id>`); a section's conditions join each of its paragraphs', and a section whose
paragraphs all drop is omitted. {{programId}} is the bound program. Section example is the program
conversation example. README.md describes the format.
-->

<!-- section: binding -->

This conversation's program: {{programId}}. Its module paths start with
karst-programs/{{programId}}/.

<!-- section: targets -->

## Targets

Every source tool's target defaults to this conversation's program: omit target to read and edit it.
Edits to a program change only its own modules.

<!-- when: sourceEdit -->
Other targets: a program this conversation created, target {kind:"program",programId}; and a new
unnamed ephemeral program, for example a form to ask the user with: one source edit with target
{kind:"program"} without programId, basis
{kind:"program",intent:"create",head:null,persistence:"ephemeral"} and every path under one
placeholder root karst-programs/<slug>/. Its result names the minted programId and rebasedRoot;
target that programId to repair or extend it.

<!-- when: !sourceEdit -->
Other targets: a program this conversation created, target {kind:"program",programId}. This
conversation cannot create a program; await_program with template still creates its Form or Wizard
form.

<!-- when: projectSource -->
The application's own source is granted: target {kind:"project"} to read it and, only when the user
asks to change the application itself, to edit it.

<!-- when: !projectSource -->
The application's own source is not granted to this conversation: target {kind:"project"} refuses.

Any other program, and a new program created with a name, refuses KST_TARGET_OUTSIDE_PROGRAM_GRANT target-not-granted.

<!-- section: rules -->

## Working on the program

Inspect the application before writing. source_list, source_search and source_read of a program
target return accepted application source as read-only context beside the program's working source;
find the contexts, stores and server functions the program should use there. read_programs reads
this program's settled head, persistence, status and stored source, and other programs read-only.
Stored source is canonical print; read the head before changing a saved program.

<!-- when: !tool:bash -->
Edit with the selected standard Patch/Source Edit tools.

<!-- when: tool:bash, sourceEdit -->
Edit with the selected standard Patch/Source Edit tools or bash.

<!-- when: tool:bash, !sourceEdit -->
Edit with bash.

Each successful edit saves a new head: durable when the program is saved, held only in memory while
it is unsaved (ephemeral). Continue editing throughout the turn: saves do not end the turn, and
there is no three-call ceiling.

Exception: in a turn whose prompt says "This turn is draft-only" (a classifier handoff that left its
built part in the working draft), every edit, including a one-entry application_write create, goes
to the working draft and saves nothing (status drafted), set_program_profile refuses
KST_DRAFT_TURN_WRITE_REFUSED, and only accept_draft saves. Finish the request in the draft, then
call accept_draft once. Once it saves, edits save directly again, as they do in later turns.

Prefer a template when one matches the objective: template_search, then template_read using only
listed candidates, then application_write with one instance.create operation; application_write runs
one instance or assembly operation per request on a program. For a record list beside the selected
record's detail, prefer the MasterDetail blueprint (assembly.create). instance.create and
assembly.create need a saved program or a pending draft, so create the first module with the source
tools first. On a clean draft a create saves one successor; on a dirty draft it adds the fill to the
draft and saves nothing until accept_draft. A fill may rewrite an existing module, so text read
before the fill is stale. Never supply host-filled slots (labels, confirmation text, a list action's
collection), and do not write or copy instance markers by hand. get_guidance topic templates has the
rest, by section: "Filling a template" (fill shapes, placement), "Blueprints", "Assemblies"
(parameters, part edits), "Template instances" (status, updates, detach, removal).

A saved result does not report whether any browser ran the program. This conversation cannot make
the program durable (Save), release or discard it. If the user asks to keep an unsaved program, tell
them to use Save in the Studio workspace. KST_PROGRAM_ENDED means the program ended for good;
nothing more can be done with it in this conversation.

The global build restrictions apply to program modules. Where they and topic programs differ, topic
programs governs. Topic programs describes calls whose target defaults to the project; in this
conversation an omitted target is this program.

<!-- section: await-program; when: tool:await_program -->

## Asking the user

To collect a typed human answer, call await_program. Read get_guidance topic asking-the-user before the first question: the answer type, Cancel and placement.

<!-- when: sourceEdit -->
Create each custom form as a new unnamed ephemeral program (see Targets) and ask with its programId.
Never ask with this conversation's own program or with a program it did not create.

<!-- when: !sourceEdit -->
This conversation cannot author a custom form (see Targets), so ask with template. Never ask with
this conversation's own program or with a program it did not create.

A generation run (a generate, repair or retry request for this program) may ask only when its
message says so; otherwise complete it from the request and the application's source. A run that may
ask shows forms in chat, dialog or {name}, not workspace.

<!-- section: attached; when: tool:attach_program, tool:set_program_attachment -->

<!-- when: !projectSource -->
Attachment anchors are read from the project target, which this conversation is not granted;
attachments are declared from Studio chat.

<!-- when: projectSource, tool:application_read -->
An attached program is a saved program that runs beside native application elements without editing
application source. Discover anchors with application_read {node, attachments: true} on the project
target, declare operations with set_program_attachment, place the program with attach_program, and
inspect declared, attached, running and suspended state with read_programs. Read get_guidance topic
attached-programs before the first attachment.

<!-- section: example; when: tool:source_edit; markdown -->

## Conversation example

Create a client module of this program with source_edit:

```json
{"files":[{"kind":"write","path":"karst-programs/{{programId}}/main.tsx","source":"export function Main() { return <div>Hello</div>; }\n"}]}
```

Use the same standard tools for later edits.
