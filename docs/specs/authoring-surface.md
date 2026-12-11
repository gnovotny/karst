# Authoring surface

## Scope

The authoring surface is everything the product agent touches: the tools it is granted, how its
requests become source candidates, and the conversations it runs in. It owns:

- the agent composition: selectable protocols, instruction set, tool roster, manifests, digests;
- attachments: the agent socket, the MCP server, private invocation context, the attachment grant
  and the provider launch command;
- the Patch, Source Edit and bash protocols, previews and invocation recovery;
- auto-repair and auto-reprint of agent source (`authoring.autoRepair`, `authoring.autoReprint`);
- source targets (the project and programs), working drafts and their lifecycle, executing previews;
- the tool arguments and results of history, program, catalog, database cleanup, data, dependency and reprint tools;
- NF operations on authored source;
- the application projection, `application_read`, `application_write`, areas and recipes;
- guidance topics, `get_guidance`, `explain_diagnostic` and the prompt compiler;
- conversations: the `karst/chat` API, conversation policies and grants, the project
  conversation store and agent-writer holds of service conversations;
- declared renames on agent saves, rename answers and the confirmation flow for misfit choices.

It hands every candidate to [Preparation & admission](preparation-and-admission.md), which owns the gate, the
admission policy and its confirmation reasons (`admission.confirmations`) and covered fills. Accepted revisions,
annotations, milestones, restore and historical mode are [Accepted history](accepted-history.md)'s; this spec owns
only the tools over them. Template, instance, assembly and recipe semantics are [Catalog](catalog.md)'s, as are
`await_program` forms and `<Program>` handles. Classifier routes, classifier turns, page context and the element
picker are [Classifier](classifier.md)'s. Helm presents conversations, the Structure tab and settings
([Helm](helm.md)), and owns the Pi children, the RPC client, the browser conversation routes and `HelmState`.
Collections, data shape, misfits, row rules, rename semantics and cleanup execution are [Data](data.md)'s.
`karst.config.json`, `karst agent`, the control socket, `karst confirm`, writer modes and the dependency transaction
are [Project](project.md)'s. Program lifetime, saving and activation are [Execution](execution.md)'s; executing
previews and partial component previews are served by [Client delivery](client-delivery.md). The NF printer, name rows
and the normalization sidecar are [NF / IR](nf-ir.md)'s.

Packages:

- `packages/authoring-surface/src/`: `agent-protocol-*.ts` and `agent-bash-*.ts` (the protocols),
  `final-authoring-surface.ts` (`ToolSurface`), `final-protocol-host.ts` (`ProtocolHost`), `mcp-server-for-surface.ts`,
  `diagnostic-guide.ts`, `diagnostic-notices.ts`, `patch-*.ts`, `source-edit-v1.ts`, `replace-match-context.ts`, `source-target-*.ts`, the
  `*-contract.ts` modules and their schemas, `program-id.ts`, `catalog-tool.schemas.ts`, `agent-prompt-*.ts`,
  `guidance-serving.ts`, `serving.ts`, `explain.ts`, the generated `recipes.gen.ts` (`scripts/gen-recipe-tables.mts`);
  guidance sources in `packages/authoring-surface/guidance/`, bundled by `scripts/gen-guidance.mjs` into
  `guidance.gen.ts`; the diagnostic registry in `registry/`.
- `packages/project-service/src/`: `agent-composition.ts`, `configuration-resolution.ts`, `agent-server.ts`,
  `attachment.ts`, `agent-provider-*.ts`; `source-target-authoring.ts` (the target coordinator), `source-target-*.ts`,
  `source-preview-tools.ts`, `project-source-target.ts`, `program-source-target.ts`, `unserved-links.ts`,
  `catalog-instance.ts`, `project-nf-authoring.ts`, `program-nf-authoring.ts`, `program-template-fill.ts` (batch
  planning); `application-*.ts`, `recipe-expansion.ts`; `project-shape-misfits.ts`, `project-shape-rename-admission.ts`,
  `project-database-cleanup.ts`; `conversation-*.ts`; `project-history.ts` (history tool handlers); `runtime.ts`
  (`browserAgentFetch`, the service's `bash` fetch).
- `packages/nf-transform/src/nf-operations/`, with `apply.ts` the executor.
- `packages/chat/src/` (`conversations.tsx` and the chat parts), `packages/client-runtime/src/conversations.ts` (the
  `conversations` contract) and `packages/karst/src/exports/chat/` (`karst/chat`).
- `packages/cli/src/project/pi-mcp-extension.ts` (Pi MCP extension), `agent-mcp-proxy.ts` (agent MCP proxy).

## Contract

### Configuration and composition

The `agent` keys of `karst.config.json` are listed in [Project](project.md). Their meaning:

| Key | Effect |
|---|---|
| `agent.protocols` | The protocol population: any non-empty selection of `bash`, `patch` and `source-edit`. Order is not precedence; `resolve()` returns ids sorted. |
| `agent.instructionSet` | The project's instruction options: a list of option ids, each compiled from `prompts/variants/<id>/` (`prompt.md`, `guidance/`); absent or `[]` is the default prompt. Order does not matter; at most one option of a group. Every conversation attaches with it, except a Helm chat, which keeps its own ([Conversations](#conversations)). |
| `agent.programChatProjectSource` | Program chats are granted the project target (default `true`). |

New projects get `protocols: ["bash", "patch", "source-edit"]` and no `instructionSet` (`create-templates.ts`).

`createProjectAgentCompositionMaterial` (`agent-composition.ts`) resolves the configuration once at startup;
`bindProjectAgentComposition` binds it to one `ProtocolHost`. Resolution refuses an unknown protocol or instruction
option, an option selected twice, and two options of one group (KST_UNKNOWN_AGENT_CONFIGURATION, `identity` the option), a public tool name contributed twice (KST_DUPLICATE_AGENT_TOOL_NAME), and
configuration shape errors (KST_CONFIGURATION_INVALID). A protocol definition (`AgentProtocolDefinition`,
`agent-protocol-registry.ts`) has exactly `id`, `toolSpecs`, `createSurface` and an optional `sourceMutation`; the
registry deep-freezes specs and refuses duplicate, unknown, empty or invalid identities. `patch` and `source-edit` name
their mutation tools; `bash` declares none (it writes through `source-edit`). Each `createSurface` throws; the
source-target surface serves their tools. An `InstructionSetDefinition` is `{selection, fragments, sectionOrder, guidance?}`: its sorted option ids, its section table and order, and its `GuidanceSet` (absent: the default corpus), from which registering it (`createInstructionSetRegistry({options, groups, sets})`) fills its include paragraphs once. The registry lists `options` (`{id, description, group?}`, by id) and `groups` (`{id, title, none: {title, description}}`); `resolve(selection)` sorts the selection and returns the one registered set of that combination, the same object for every order, so object identity is selection identity.
A protocol's rules are `protocols:<id>`, headed `## bash`, `## apply_patch`, `## source_edit`.
`INSTRUCTION_SETS` (`prompt-fragments.gen.ts`) holds every valid combination of the options in `prompts/variants/` (`default` for none, else the sorted ids joined with `+`), each option's changes applied in id order (`composeOptions`); `INSTRUCTION_OPTIONS` and `INSTRUCTION_OPTION_GROUPS` list the options and `prompts/variants/groups.md`'s groups. The production registry joins each combination with its `INSTRUCTION_SET_GUIDANCE` entry (`registeredGuidanceSet`), and a missing entry throws at load.

A composition with any of the three protocols serves the **source-target surface**: the target coordinator's tools, with
`apply_patch` and `source_edit` as its two source grammars and `bash` as a script over one observation. `ProtocolHost`
(`final-protocol-host.ts`) holds the host ports every tool reaches; nothing else adapts a tool to the service.

| Identity | Commits to |
|---|---|
| Manifest digest (`sha256:`) | Canonical JSON of the sorted advertised tool specs (`karst.mcp/agent-tool-manifest/1`). |
| Prompt digest (`sha256:`) | The exact prompt bytes of one grant. |

### Attachments and the MCP server

A terminal agent (`karst agent`, [Project](project.md)) and every service conversation reach the tools through an
attachment. The control method `attach-agent` returns a `ProjectAgentAttachmentGrant` (`control-protocol.ts`):
`attachmentId` (`paa1_<uuid>`), a one-use `credential`, the accepted head, protocol ids and the conversation's instruction options (`instructionSet`, sorted), the
manifest and its digest, the attachment snapshot, the prompt, its digest and `promptSections` (id and byte length). The
reply is at most 1 MiB; each distinct output schema is written once and referenced by `outputSchemaRef`. The registry
(`attachment.ts`) holds any number of attachments, each with its own incarnation.

The agent socket (`.karst/sockets/agent.sock`, `agent-server.ts`) opens with one newline-delimited JSON handshake
`{protocol: "project-agent", revision: 1, credential}` and continues with 4-byte big-endian length-prefixed canonical
JSON envelopes `{revision: 1, kind: "jsonrpc", message}` of at most 64 MiB (`mcp-framing.ts`). Every call runs inside
the attachment's work fence; a call without a live attachment refuses KST_AGENT_ATTACHMENT_REFUSED.

`createMcpServerForSurface` serves one `ToolSurface` per connection. `ListTools` returns name, description, input schema
and output schema; private bridge metadata is never listed. `CallTool`:

- reads the private invocation context from `_meta` on every call (`tool-invocation-context-v1.ts`):
  `io.karst/invocation` `{revision: 1, id}` with id `ati1_b3:` and 32 hex digits; optional `io.karst/attachment`
  `{revision: 1, client: "pi" | "stdio-proxy" | "other", key?}` (key 1–256 UTF-8 bytes, no NUL); optional
  `io.karst/tool-call-id`; optional `io.karst/replay-row-ids`, 1 to 500 row ids a [replay](../../tools/replay/README.md)'s
  Pi sends with `data_create`; optional `io.karst/replay-step-outcomes`, 1 to 20 exact step results (`AppStepResultV1`)
  a replay's Pi sends with `app_act`, which the call's request carries as `recordedSteps` ([Helm](helm.md#app-requests)). A missing, malformed, tampered or duplicated context refuses
  KST_TOOL_INVOCATION_CONTEXT_INVALID;
- frames a domain result as `structuredContent` with the model's text projection of it as `content` (see [Source targets
  and previews](#source-targets-and-previews)); a supplier's own frame is read back from its `structuredContent`;
- returns a host error as `isError: true` with `{reason, fault, repair, message, diagnosticGuide?}`;
- returns an unknown tool name as `isError` (`unknown-tool`), never a domain result. On the agent socket every name
  outside the grant, unknown names included, is `isError` KST_TOOL_OUTSIDE_CONVERSATION_GRANT `use-conversation-tools`
  naming the preset (`conversationToolNotGranted`, `agent-server.ts`).

**Diagnostic guide.** A result naming registered codes gains `diagnosticGuide: {<code>: {fix?, stop?, topic?}}` after
decoration (`diagnostic-guide.ts`). Codes are named by diagnostics (objects with a registered `code`, a string
`message`, and `fault` or a `repair` object, or an app log `page-failure` entry with `fault`; a data row's `code` names
nothing) and by a host error's `reason`. An entry has the row's `fix`, `stop`
([Diagnostics](diagnostics.md#registry-conventions) rule 5) and `topic` on every result, except `stop` for a code named
only in `rendered` or an app log `page-failure`; the row's `meaning` is served only by `explain_diagnostic`. Over its
bound, the result keeps only `stop` entries, then drops the map. Listed output schemas admit the map
(`withDiagnosticGuideOutputSchemaV1`); `await_program` keeps it out of its codec bytes. `explain_diagnostic` and a
codemode script's call (`_meta` `io.karst/script-call: true`, set by Pi) get none. Pi adds the same entries to its own
argument refusals (`withDiagnosticGuideV1`). Rows are read posture-blind.

Pi derives the invocation id from its owner epoch and the provider tool-call id (`agent-tool-invocation.ts`) and sends
the Pi session id as the attachment key, so `/new`, `/resume` and a fork re-key the draft. The agent MCP proxy
(`agent-mcp-proxy.ts`) reads the launch's owner-only `mcp-client.json`, presents its one-use credential on the agent
socket and frames MCP over it. It runs as a stdio process for `karst agent`, and for a Helm conversation inside the Pi
Worker (`InProcessAgentMcpProxyTransport`, named by the Pi bridge configuration's `agentClientPath`); a close that
forces the in-process proxy down before its handshake stops it before it presents the credential. It runs `forwarded`
(the client supplies the metadata) or `proxy-owned` (the proxy mints it and refuses upstream Karst metadata:
invocation, attachment, replay row ids and step outcomes). Pi and a `proxy-owned` proxy keep one recovery record per session key
(`source-target-recovery.ts`) under `sourceRecoveryRecordPath`, so no session can load, clear or overwrite another's
unresolved operation. The private notification `notifications/karst/source-preview` carries tool-argument deltas
for executing previews outside MCP.

`buildProviderCommand` (`agent-provider-command.ts`) launches the pinned Pi or `claude` with the exact manifest names as
the tool allowlist (Claude spells them `mcp__karst__<name>`; Pi adds `load_tools` and its codemode helper) and the
service prompt replacing the system prompt. Pi loads the Karst MCP extension; Claude gets an MCP configuration naming
the stdio proxy and runs with its built-in tools disabled (`--tools ""`) unless the attached grant reports
`agent.network: "full"`: then it passes `--tools WebFetch,WebSearch` and adds both to `--allowedTools` (`"allowlist"`
keeps them off, because their reach cannot be limited to `agent.networkAllow`). The grant carries the running
`agent.network` as `agentNetwork`, which also reaches Pi's bridge configuration (provider web search). Only the
terminal launch passes the Claude tools; its grant carries `TERMINAL_CONVERSATION_POLICY_V1`, which denies no network.
`KARST_PI_PRESENTATION_PROFILE` selects Pi's tool presentation: `direct` (default), `codemode` or its alias
`codemode-discovery`; a codemode profile appends its read-composition rules to the system prompt, which `direct` never
carries. Provider session claims (`provider-session-claims.ts`, KST_PROVIDER_SESSION_IN_USE) are in [Helm](helm.md).

### Tool roster

The manifest is sorted by UTF-8 name. On the source-target surface:

| Family | Tools |
|---|---|
| Observation | `source_list`, `source_read`, `source_search`, `application_read` |
| Source grammars | `apply_patch` (`patch`), `source_edit` (`source-edit`) |
| Script | `bash` (`bash`) |
| Draft lifecycle | `accept_draft`, `discard_draft`, `recover_write` |
| Application | `application_write`; `resolve_target` when classifier helpers are on ([Classifier](classifier.md)) |
| Programs | `set_program_profile`, `set_program_attachment` and `attach_program` (both only while `execution.attachmentHooks` is on), `read_programs`, `save_program`, `restore_program` |
| Catalog | `template_search`, `template_read` and the template-instance and assembly reads listed in [Catalog](catalog.md#catalog-operations) |
| History | `read_history`, `update_history`, `view_revision`, `restore_revision` |
| Project | `reprint`, `cleanup_database`, `dependency_add`, `dependency_remove`, `dependency_update` (the three only where dependency changes are available, by default the native runtime) |
| Data | `data_find`, `data_count`, `data_distinct`, `data_aggregate`, `data_schema`, `data_create`, `data_update`, `data_remove` (the `standard` conversation preset only) |
| Guidance | `get_guidance`, `explain_diagnostic` |
| Questions | `read_server_failures` (with the project target; [Data](data.md#transport-and-invocation)), `await_program`, `read_page_context`, `app_observe`, `app_act` (service conversations only; [Catalog](catalog.md), [Classifier](classifier.md), [Conversations](#conversations)) |
| Attachments | `attachment_save` (Helm's own chat only; [Attachment save](#attachment-save)) |
| Photos | `photo_search`, `photo_use` (only with the host's photo search and `agent.network: "full"`; [Project](project.md#photo-search)) |

Every target-bearing tool takes an optional `target`. Only `apply_patch` and `source_edit` declare `basis`, in its
program-create form; the host retains every other basis. The Pi bridge declares each tool in a smaller form
(`modelToolParametersV1`): no value limits or `additionalProperties: false`, and a union's object arms merged into one
object, with a hint of each `kind`'s fields unless the hint would pass 512 bytes, which names the union. Nested unions
are inlined. No model schema has `$defs` or `$ref`: an entry used once is expanded; one used more than once across
`TOOLS_DECLARED_TOGETHER` (`application_write`, `template_read`) is named (`Ref`, `Placement`, `Changes`, `Template`,
`Fill`, and by that hint `Operation`): each use is described by its name, a TypeScript type that `application_write`'s
description declares. A group holding one of them, or a grant of `template_read` alone, refuses. Arguments validate
against the whole schema, so a call the smaller form admits still refuses KST_SOURCE_REQUEST_INVALID. Pi's validator coerces against the
whole schema first; the bridge passes on a coercion that keeps the value (`"5"` to 5, one value to a one-item array,
no optional `null`, in a union arm too, an array or object sent as its JSON text) and refuses KST_SOURCE_REQUEST_INVALID one that
changes it (`null` to a value, 3.5 to 3). A refused `{}` goes to Pi unchanged: it means malformed JSON, and Pi reports
the parse error. These refusals and KST_TOOL_GROUP_NOT_GRANTED are raised while Pi prepares the call (`argumentRefusal`): patched
pi-agent-core (D48) records a non-error result shaped as a bridged MCP result, so Helm shows a domain refusal and a
codemode call fulfills with it; `karst agent`'s bundled Pi records it as an error. Pi validates coerced arguments
against the declaration, which must accept all the whole schema does. A tool in `TOOL_GROUPS` carries its group in the
private metadata `io.karst/tool-group`; Pi registers it as `deferred`, declared once `load_tools {groups}`
(`loadToolsSpecV1`, naming only granted groups and members) activates its group; a load answers `{outcome: "loaded" |
"unchanged", loaded, alreadyLoaded}`, an ungranted group refuses KST_TOOL_GROUP_NOT_GRANTED, Pi's not-found answer to a granted member
called before its load reaches the model naming the group, and resume, fork and tree moves restore loaded members from
the transcript. A codemode script calls only `PI_SCRIPT_READ_TOOLS`, loaded or not; a model call to an unloaded tool
gets Pi's `Tool <name> not found`, unseen by Karst. A call the MCP client throws on (a lost transport, a JSON-RPC error,
a result that fails the tool's output schema) fails `tool-call-failed` with a KST_INTERNAL_FAULT `tool-call-threw` body
naming the cause and the next step: `recover_write` after a write the bridge holds a record for, `recover_write` again
after a `recover_write`, one resend after a read (`PI_RESENDABLE_READ_TOOLS`: the script reads, the data reads,
`data_schema`, `read_server_failures`, `read_page_context` and `view_revision`), and otherwise a read of what the call changes
before any resend, since it may have applied (`callThrewDetail`, `pi-mcp-extension.ts`); a call its run stopped says
so, with the same next step by tool (`stoppedCallDetail`); an unsettled write record refuses a new write before sending it. The refusal says to wait if the earlier write is still running, use `recover_write` if its result is missing or uncertain, and read that result before deciding whether the new write still applies.

The bridge also declares `update_plan` (`plan-tool.ts`) to the project role (Helm and application chats, terminal Pi),
never to a program chat (`planToolGrantedV1`), and the prompt adds one rule for it. A terminal Claude client has no
`update_plan`: `karst agent` selects its client before attaching and sends `attach-agent` with `harness: "claude"`,
and that grant's prompt (binding `planTool: false`) leaves the rule out. It is Pi-local: no MCP round trip, grant or
project effect. Each call carries a required `title` (the request's work, 1 to 60 characters) and the whole plan in
`TodoWrite`'s shape (`todos: [{content, activeForm?, status}]`, 1 to 12 tasks, texts of at most 200 characters); Pi's
validator checks the full schema (KST_SOURCE_REQUEST_INVALID) and the bridge refuses more than one task `in_progress`.
The result reads "Plan updated: N of M done." and its `details` (`ownPlanDetailsV1`) is the plan Helm shows. The launch admits it in `--tools` exactly when the bridge config carries `planTool`, and a
start whose allowlist drops it refuses `configuration-invalid`.

The bridge's `context_with_system` handler ends each `user` message and `karst-continuation` record with a text block
of its `timestamp` in the host's zone (`piTurnTimeLine`), `Now: <weekday> <yyyy-mm-dd> <hh:mm> (UTC<±hh:mm>).`, the
only date Karst supplies. It is not stored, and an earlier message reads the same in every request (the cached prefix).

### Patch and Source Edit

`apply_patch {patch}` carries one `*** Begin Patch` / `*** End Patch` envelope (`patch-envelope-v1.ts`):

- An optional `*** Mode: ordered` or `*** Mode: original` line follows the begin marker.
- File sections are `*** Add File: <path>` (every line `+`), `*** Delete File: <path>` and
  `*** Update File: <path>` with an optional `*** Move to: <path>`, `@@` hunks (an optional named
  context after `@@`) of context, `-` and `+` lines, and an optional `*** End of File` (file end).
- The envelope is trimmed; a `<<EOF`, `<<'EOF'` or `<<"EOF"` heredoc wrapper is removed; LF and CRLF are accepted.
- Sections run in envelope order against a scratch copy, repeated paths included. Add File replaces
  an existing file; Move to replaces an existing destination; a Move to the same path refuses
  KST_PATCH_REQUEST_INVALID `operation-precondition`. All sections land together or none do.
- `ordered` (the default) searches forward from the previous hunk with Codex's matching: exact, then ignoring trailing
  whitespace, then trimmed, then with Unicode dashes, quotes and spaces normalized (`seekPatchSequence`). Named contexts
  advance the search; an addition-only hunk appends. Matched lines are rebuilt with LF and the file ends with a newline.
- `original` matches each hunk exactly and uniquely in the file as the request found it, refuses
  overlapping hunks (KST_PATCH_HUNKS_OVERLAP) and preserves the file's line endings.

Limits (`agent-protocol-patch.ts`): envelope 262,144 bytes, 64 file operations, 128 hunks, 512-byte paths, 524,288
changed bytes, results 65,536 bytes. The tool spec carries the Lark grammar `PATCH_INPUT_LARK`
(`patch-input-grammar.ts`) in the private metadata `io.karst/tool-input-lark`, which the manifest digest covers. The Pi
extension passes it as `constrainedSampling.openai_lark`, so a provider that supports it samples only well-formed
envelopes; other providers use the JSON input schema. The `patch` prompt section (`protocols:patch`) is authored in
`packages/authoring-surface/prompts/protocols.md`.

`source_edit {mode?, files}` (`source-edit-v1.ts`) takes `write {path, source}`, `replace {path,
replacements}` and `delete {path}`. A replacement is `{oldText, newText, replaceAll?,
expectedMatches?}`; `expectedMatches` implies `replaceAll: true`, and with `replaceAll: false` refuses
KST_SOURCE_EDIT_REQUEST_INVALID. `mode` is `ordered` (each replacement matches the evolving scratch) or
`original` (non-overlapping spans of the starting text). Limits (`SOURCE_EDIT_LIMITS_V1`):
2,097,152 encoded bytes, 262,144 source bytes, 64 files, 128 replacements, 512-byte paths, 524,288
changed bytes. A failed count refuses KST_REPLACEMENT_MATCH_COUNT_MISMATCH, whose message names the replacement and file and never the match input's name; it says "after this call's earlier replacements" only when an earlier replacement of the call changed the text this one is matched against (its count differs from the starting file's, or an earlier match overlaps one of its matches there) or text its excerpts show (their text, without line:column, differs from the starting file's); otherwise its locations and excerpts are those of the starting file, and its `input` is `working-draft`. Several matches name the first six line:column locations (then four, then none, then without the other-file sentence below, then without the path, to fit 512 bytes), say nothing in the call was applied, and give the retry of the whole call with only that replacement fixed: the same excerpt text added to both its `oldText` and `newText` (for a `replaceAll` mismatch, with `expectedMatches` set to the new count), or `"replaceAll": true, "expectedMatches": N` (the found count for a `replaceAll` mismatch), then `Check: only this replacement changes.`; the excerpts are line-numbered (`replace-match-context.ts`).
A replacement that fails its count (no match, several without `replaceAll`, or an `expectedMatches` mismatch) is left unapplied while the rest of the call is still read, so one refusal holds a diagnostic for every such replacement of the call in every file, each with its own repair and saying to resend the whole call with all of them fixed (`deferredMismatches`), up to `SOURCE_EDIT_LIMITS_V1.refusedReplacements` (8), after which the call is read no further; when a refused one that sets `expectedMatches` matched, and a replacement with its `oldText` was read and passed its count in another file that did not give way, `sameOldText` names the first such file and the message adds that `expectedMatches` counts only this file and to leave its replacement in that file as it is (none when that file has a refused replacement of its own); in `ordered` mode a later replacement of the same file, in any entry, whose `oldText` can share a character with a deferred one's `oldText` or `newText` (one holds the other, or an end of one begins the other), or, for a deferred one with an empty `newText`, matches across the join its deletion at one match or at all of them leaves in the file (`bXc X bc bc` without one `X` holds `bc` 3 times; past 8 matches not checked, so every later replacement gives way unchecked), gives way to them, since the resend changes that text at one match or all of them: its file is read no further, and later files are still read; an overlap refusal after one of them also gives way to them, since leaving one unapplied may cause it, and ends the read; a missing source file or the changed-bytes limit, which no deferred replacement causes, is named beside them. A replacement that matched nothing gets `escapedNewline: true` when it holds `\n` as two characters and the input holds the text with a line break at each, with a message saying to send the whole call again with a line break in place of each backslash-n; it gets `escapedBackslash: true` instead when it holds two backslashes in a row, the file the call started from does not hold it, and the input holds the text with each pair made one, with a message saying so; beside other refused replacements either message says to resend the whole call with all of them fixed. Otherwise it names why, when it can: `changedBy`, the earliest replacement of the call that changed a match the file the call started from held; else, when that file never held the `oldText`, `elsewhere`, the one other draft file that holds it (none when several do). Beside either, `lines` holds the file numbered as `source_read` numbers it when it has at most 40 lines that fit, else the three lines each side of the longest span, up to 512 characters, it shares with the first 4,096 characters of `oldText` (`closestText`), cropped to fit the params bound. Only a refusal's first zero match gets `lines`; a later one says to copy from the earlier diagnostic that holds the same text of its file whole, else to read the file.

Karst skips a replacement instead of refusing where exactly one reading exists, and the result carries one KST_REPLACEMENT_SKIPPED notice per skip, one per merge (`replacementSkipNoticesV1`, added by the tool surface from the result's `replacements` rows, which mark it `skipped` with `matches: 0`; repair `check-skipped-replacement` with `{path, replacement, reason, by?}`): a replacement whose `oldText` equals its `newText`, whatever its count (`identical`); in `ordered` mode, a zero-match one whose matches in the file the call started from satisfy its required count and each lie whole inside the span one earlier replacement of the call rewrote, when that replacement's `newText` holds its non-empty `newText` in the match's place, anchored on one side: it begins with the earlier `oldText`'s text from the span's start to the match, then this `newText`, then the character that followed the match; or it ends with the character that preceded the match, this `newText`, then the earlier `oldText`'s text from the match to the span's end (`rewritten`, `by` names it); in `ordered` mode, copies of one replacement without `replaceAll`, in a row, as many as the first copy's matches, none overlapping, whose result holds no `oldText` (a `newText` holding it, or a match made at a changed span's edge, has other readings), which the first copy changes as one replaceAll (`merged`, `by` names the first copy; one notice names every copy); in `ordered` mode with a dirty draft, a zero-match one whose change an earlier edit of the working draft made in place (`drafted`, `draftedChange`): the file the call started from holds no `oldText`; the saved file the draft is based on holds it as often as it requires; and the file holds its non-empty `newText` in each of those places exactly once with the 32 characters before and after the saved `oldText` on both sides (fewer only at the file's start or end, where the text must start or end too), text the saved file does not already hold. A 32-character side that repeats with a shorter period (`s.slice(p)` equals `s.slice(0, -p)`, such as indentation or a run of dashes) does not anchor, since the `newText` could absorb part of it. Any other replacement whose `oldText` the file no longer holds is refused even when the file holds its `newText`: counted text cannot tell an applied change from a typo, a new file or a substring. The rest of the call applies and is admitted as any edit. The host passes the whole draft as `SourceEditMatchContextV1`, with the saved files when the draft differs from them; the matcher reads it only after a count fails.

Both grammars lower to one candidate. Grammar failures: KST_PATCH_REQUEST_INVALID (malformed envelope), KST_SOURCE_PATH_CONFLICT (path presence),
KST_PATCH_HUNK_MATCH_FAILED (hunk matches zero or several places; with `beforeWindow {line, searchFrom, after}` and a message naming them when a hunk not at `*** End of File` matches exactly only before where the previous hunk or its `@@` line started its search, and after the previous hunk ends before that hunk starts), KST_PATCH_HUNKS_OVERLAP (overlapping original hunks), KST_PATCH_REQUEST_TOO_LARGE and KST_SOURCE_EDIT_REQUEST_TOO_LARGE (resource
limits), KST_SOURCE_EDIT_REQUEST_INVALID (malformed source-edit request), KST_REPLACEMENT_MATCH_COUNT_MISMATCH (match count), KST_REPLACEMENTS_OVERLAP (overlapping replacements). A message names a path or the out-of-window hunk only while it stays within 512 bytes; the params are set either way. A
KST_PATCH_HUNK_MATCH_FAILED hunk or KST_REPLACEMENT_MATCH_COUNT_MISMATCH replacement that matched nothing, whose first line starts with the exact `source_read` line
prefix and whose text without the prefixes occurs in the draft, is served as KST_READ_LINE_PREFIX_IN_EDIT naming the copied prefix, which is
never stripped.

Source text an agent tool writes holds no control character but tab, LF and CR (`source-control-characters.ts`): a
`source_edit` write's `source` or replacement's `newText` refuses KST_SOURCE_EDIT_REQUEST_INVALID `control-character`,
an `apply_patch` added line KST_PATCH_REQUEST_INVALID `control-character`; a node edit's `valueExpression`,
`content.text` or `source`, a fill `expression`, any literal string of a fill, list item or blueprint param, a
`parameter.add` `type` or `value`, and a `bash` `script` refuse as request shape. Each names the file or field, the first one's line:column and code (`U+0000`), and that a backslash is `\\` in JSON.

The release's `@solidjs/router` has no `A` or `Link` component. Lowering rewrites each `.tsx` file the write creates or
replaces (`rewriteRouterLinksV1`, `router-link-rewrite.ts`), with or without auto-repair, under a Router without `base`
(no file of the candidate calls `createRouter` beside a `base` word, `routerBaseDeclaredV1`: the old `A` prefixed the
base, an `<a href="/cart">` leaves the app): a non-type-only `A` or `Link`
specifier of an `@solidjs/router` import, aliased or not, whose every reference is a JSX tag name and whose elements
carry no spread attribute, no `rel` and none of `activeClass`, `inactiveClass`, `end`, `noScroll`, `replace` and
`state`, and an `href` that is an absolute path (not `//`), a `#` fragment or a URL with a scheme, as a string literal
or a template whose literal head is one, has its tags renamed to `a` and its specifier removed, the import too when it binds nothing else. Any other use, a file that
does not parse, and other packages' `Link` are left as sent, so the gate refuses them (TS2305, whose message hints
`<a href>`): the old `A` resolved a relative or computed `href` against the route path, an `<a>` resolves it against
the document, so `<A href="comments">` on `/stories/city-birds` has two readings. The candidate and the draft hold the rewritten text, so the gate checks it, and the change drops its
origin maps. Every result of the write carries KST_ROUTER_LINK_REWRITTEN per component (`routerLinkRewriteNoticesV1`),
opening "Saved with one rewrite" on a saved result, "Unchanged after one rewrite" on an unchanged one and "The working
draft holds one rewrite" on any other; the
invocation keeps the rewrites (`linkRewrites`) for a held or recovered save.

`reprint` and program promotion commit under their invocation key (`project-authoring-invocation.ts`): id, attachment
`engine:<tool>/<transport>` (`reprint` or `program-promote`) and request fingerprint, stored by the commit in [Accepted
history](accepted-history.md#annotations-and-milestones). The engine writes nothing else; promotion's plan writes the
catalog records its modules name to history before assessment. Calls on one project run one at a time. A retried id is
answered from this process's answers (a map kept for the process lifetime), else from history's key: other request bytes
refuse KST_TOOL_INVOCATION_ID_REUSED, another tool or transport refuses `identity-conflict`, and a committed key answers
`accepted` with no assessment diagnostics and the paths of the request (`reprint`'s named paths or every module,
promotion's target root) whose bytes differ from the previous revision, possibly none: modules auto-repair rewrote
outside the request are left out. Only the head is delivered again; a delivery failure adds its diagnostic to the
answer. A revision a later one replaced answers `sourceSynchronization` `superseded` (its head), `application` and
`servedPromotion` `none`, with nothing delivered. The head while a historical view is selected answers
`sourceSynchronization` and `servedPromotion` `pending` (its head), `application` `none`, with nothing delivered.
`held`, `cancelled`, `reconciling`, identity-conflict and historical-view answers, and a new call's caller refusal
(`reprint`'s KST_HISTORY_STATE_CONFLICT `dirty-draft`), are not kept; any other, a `HistoryStateError` refusal included,
is. A COMMIT that threw or held KST_HISTORY_WRITE_OUTCOME_UNKNOWN, and a poisoned history, answer `reconciling`, so the
retry looks again. An id whose call did not commit has no key in history: after a restart, or after an answer not kept,
a call under it with other bytes runs as new. Nothing parks: a confirmation-required assessment releases its candidate
and never commits.

### Auto-repair

`authoring.autoRepair` and `authoring.autoReprint` ([Project](project.md)) are off by default and bound at startup.
`autoReprint` implies `autoRepair`; an explicit `autoRepair: false` with `autoReprint: true` refuses the configuration.
The repair set is `ProjectRewrite` (`project-rewrites.ts`):

| Repair | Rule | Edit |
|---|---|---|
| `attribute-alias` | `className-to-class` | Renames a JSX `className` attribute to `class`. |
| `import` | `missing-import`, from `project-export` (a unique project export), `solid-known` (a known Solid helper or platform control) or `catalog-known` (an exact catalog member); never for a free read of a global | Inserts one `import` statement per provider after the module's last import, or at its start. |

Auto-reprint prints each changed module file whole (`printProject`) instead of span-editing it; its print replaces span
repairs of the same path (`AuthoringReprintedFileV1`). It covers every kind of edit: project text edits, project fills
and instance updates (NF operations report the module `reprinted` with reason `auto-reprint`), program text saves
(`program-service.ts` reprints the paths whose text differs from the stored head) and program fills and instance updates
(`executeProgramNfOperationsOnV1`). With it off, a program text save stores the submitted text, and program fills and
instance updates splice.

### Source targets and previews

A source target (`SourceTargetV1`, `source-target-contract.ts`) is the project or one program (`{kind: "program",
programId}`, a kebab-case id of at most 64 bytes). A request may also name an unnamed program `{kind: "program",
name?}` (a mount name of at most 128 UTF-8 bytes). The default target is the project, or a program conversation's
bound program; `application_read` always defaults to the project.

A basis (`SourceTargetBasisV1`) is a project snapshot, a program `create` (head `null`, optional `persistence:
"ephemeral"`) or a program `update` naming its head `mpr1_b3:…`. Its snapshot (`SourceTargetSnapshotV1`) carries its
files and its NF (`norm`), which its roster and comments derive from and analysis reads.

- An unnamed durable create takes its id from the one `karst-programs/<slug>/` root its files name (else KST_PROGRAM_SOURCE_INVALID).
- An unnamed ephemeral create mints the id from the slug, rebases the paths, and admits in the
  same call; the result adds `rebasedRoot {from, to}`. A caller-named ephemeral id refuses KST_PROGRAM_PERSISTENCE_REFUSED.

Observations (`source_list`, `source_read`, `source_search`, `application_read`) return the envelope `{revision: 1,
target, basis, draftBasis, draft, diagnostics, outcome, rows, nextCursor}` with outcomes `listed`, `read` or `searched`
(`source-target-results.schemas.ts`). `view: "draft"` (the default) serves the conversation's draft; `"accepted"` serves
the snapshot. A cursor binds the target, both bases, the draft, the files, the tool and the selection. Source facts
require a clean draft. A `source_read` row is `{path, contentHash, startLine, lineCount, totalLines, continues, text}`;
a selection without `lineCount` reads at most 200 lines, and `continues` means more lines follow. An unreadable
selection adds a diagnostic on the first page and no row; none readable is `refused`. A selection of a path no file of
the read view holds refuses KST_SOURCE_PATH_CONFLICT `missing-source`, whose message says the file does not exist in the
current revision (never written, or removed by a save), or `deleted-in-draft` when only the working draft deletes it; a
path outside the target's write membership (`allowsWrite`) refuses KST_SOURCE_REQUEST_INVALID.

A mutation returns `SourceTargetResultV1`: `revision: 1`, `target`, `basis`, `status`, `draft` (`generation`, `dirty`,
`invalidated`) and `diagnostics`, plus where they apply `savedBasis`, `confirmation` (`operationId`, `assessmentId`
`aa2_b3:…`, `reasons`, `misfits?`, `prefilledChoices?` (output only: the person's earlier choices by listed misfit id,
never empty), `renameQuestions?`, `renames?`), program `persistence`, `settledHead` and `savedHead` (all three or none),
`rebasedRoot`, `replacements`, catalog `template`, `instance`, `assembly`, `parts`, `covered`, `skippedChecks`,
`attachment`, `dropped`, `modules`, `removal`, application `entries` and `areaDiagnostics`, `repeat`, `omitted`, `rendered`, and `paths`: what an `apply_patch` or `source_edit` wrote, moved or deleted, refused too
unless its patch does not parse (the tool surface adds them; not on recovery), then on a save of a draft (an accepted one, or an edit on a dirty one) every other path the draft changed (`settle`, kept on recovery). A saved edit whose text the host
changed on the way in (auto-repair, auto-reprint) also reports each such module in `modules` as `reprinted` with
reason `host-altered` and the line diff from the text sent to the text saved (`settle`, `source-target-authoring.ts`). `rendered` (`SourceTargetRenderedV1`) is what the pages subscribed to a conversation showed of its saved project write ([Render evidence](helm.md#render-evidence), [Conversations](#conversations)): `outcome` `shown`, `partly-shown` (`notShown` lists the counted paths no page showed), `failed` (a page kept the previous release or reported a failure, or a server failure was recorded during the call) or `not-observed` with its `reason` (`not-served`, `superseded`, `no-page`, `timeout`, `tracking-off`, `still-loading`, `preview-lock`, `not-shown` or `no-component`); a page that reloaded to install the save, as when an in-place update stops with KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE, is judged by its replacement's report (`update` `reloaded`). It comes with `pages` (`route?`, `update`, `shows`, `loading?`, `failures`, where a component Karst's preview lock refused is listed under that lock's code with `fault: "user"` and fails no page), `serverFailures` (`entry`, `text`) and, on `partly-shown` or `not-observed` with `not-shown` when an `app_observe` of the turn's sender could run, `observe` (`routes`: at most 4 routes with no parameter that open a `notShown` path; [Render evidence](helm.md#render-evidence)). `held` (`code`, a diagnostic code, and `message`, at most 240 characters) comes only with `not-served`, when the delivery's hold was kept; the field holds at most 4 pages, 4 failures per page, 4 server failures and 8 `notShown` paths in 2 KiB, and its `omitted` counts what the bounds cut.
`status` is closed:

| Status | Meaning |
|---|---|
| `saved` | The draft was admitted and saved; the draft is clean at the new basis. On a project, `diagnostics` notes each literal link the save left to a path no route serves ([KST_LINK_PATH_UNROUTED](diagnostics.md#link-to-a-path-no-route-serves)), a source write's code a template instance generated that it changed, an assembly part it removed or an instance whose markers it removed ([slot pointer notices](diagnostics.md#slot-pointer-notices); on a program too), an `application_write` that added pages while `/` is still the starter's placeholder, with the write that moves each assembly page there ([KST_HOME_PAGE_STILL_PLACEHOLDER](diagnostics.md#home-page-still-the-starters-placeholder)), a save that left `/` with no page, with the write that moves each assembly page there ([KST_HOME_PAGE_REMOVED](diagnostics.md#save-left--with-no-page)), a write that removed the record route of a collection a list page lists, unless it turned that part off, with the route export to put back ([KST_RECORD_ROUTE_REMOVED](diagnostics.md#save-removed-a-record-route)), a stamp rule it added that leaves stored records without a date, with the backfill ([KST_STAMPED_DATE_LEFT_EMPTY](data.md#shape-transitions-and-cleanup)), rules it added to the app stylesheet that declare raw colors and theme values `app.update` wrote that it removed, and raw color classes it added to a file ([KST_STYLESHEET_RULES, KST_APP_THEME_DROPPED, KST_OFF_TOKEN_COLOR](diagnostics.md#app-stylesheet-notes)), an `instance.update` whose sent child list removed children the slot held, with the append that adds them back ([KST_TEMPLATE_CHILDREN_REMOVED](diagnostics.md#an-updates-child-list-removed-recorded-children)), a `collection.field.add` whose `rename` merged enum values, with the field add that lists them again (KST_FIELD_ADD_ENUM_VALUES_MERGED, [slot pointer notices](diagnostics.md#slot-pointer-notices)), a `recipe.expand` that took its link from `fields` (KST_RECIPE_LINK_FROM_FIELDS, [area recipes](diagnostics.md#area-recipes)), and a `collection.create` of a link collection no page lists, with the ManyToMany entry that lists it ([KST_LINK_COLLECTION_UNLISTED](diagnostics.md#link-collection-no-page-lists)). |
| `unchanged` | Nothing to save. |
| `drafted` | The edit is in the draft; admission refused it or the turn is draft-only. |
| `refused` | Nothing changed, except that an `accept_draft` whose admission or save refuses keeps its `metadata` in the draft. |
| `uncertain` | A save's outcome is not settled (KST_PROGRAM_SAVE_UNSETTLED); recover with `recover_write`. |
| `discarded` | `discard_draft` reset the draft. |
| `confirmation-required` | Admission needs consent; the draft is kept. |

An oversized result first sheds `repeat`, `modules` (keeping their paths in `paths`, except a dry run) and `replacements` together, then trailing diagnostics, then everything but its material
fields, `rendered` among them, so it is never shed, and reports what it dropped in `omitted`, with what an earlier fit of the result left out; a result whose material fields still do not fit is a system fault
(KST_INTERNAL_FAULT `mutation-result-bytes`), except that a write tool then sends the envelope alone (`servedWrite`; a `bash` row's `edit` likewise, `bashResult`, `servedEdit`); a write result whose served form throws after the host
settled it is sent as its material fields with `omitted` naming the rest, never as a refusal. The MCP client refuses a result that fails its tool's output schema, so the call fails and the bridge keeps its record; so that the record settles, `recover_write` checks its own result against that schema and serves the first of the material fields and the envelope alone (no diagnostics) that conforms and fits, else refuses KST_INTERNAL_FAULT `mutation-result-schema` (`recoveredWriteResult`, `source-target-tools.ts`; `withRenderEvidence` keeps a recovery its `rendered` would break as it was). A result's size for this bound and for an observation's page
(`authoringResultMcpWrapperBytes`) is the larger of its model text, numbered read lines and rendered modules included,
and the whole value as one JSON text.

A tool result's `structuredContent` is the whole result; its `content` is the text the model reads
(`modelToolContentV1`, `model-tool-text.ts`), derived from it at framing (`jsonDomainMcpResultV1`):

- The first block is the result as JSON without `basis`, `savedBasis`, `draftBasis`, `draft` and the
  rows, modules and site lists the other blocks show; a recovery's `result` and a `bash` row's `edit` drop the same.
  A template slot states each fact once: `required` only when true, repeated candidates as `candidatesOf`.
- `template_search`'s library templates are one block: a heading, then `<name>: <description>` lines.
- Each `source_read` row is a block: `<path>  <n> lines, showing <a>-<b>[, continues]`, then each line as its number, a tab and the line.
- `application_read`'s requested `elements`, `values` and `locals` and its anchors are blocks headed `<list> <base>`, the base `rosterId:modulePath` (`splitAuthoredSiteHandle`), one row per site led by its short handle, then `@` and the site's tag (`authoredSiteHandleTag`: the first 8 hex digits of the BLAKE3 digest of its whole handle): an element `<short> <head>[ in <parent>][, not direct]`, `<head>` its tag, `<>`, a control-flow name or a component's declared name, ` from <path>[#<component>]` when declared outside the block's module scope; a value `<short> <form> <names> = <value JSON>`; a local `<short> <names>`; an anchor `<short>` and its other fields as JSON. A `parent` or `host` under another base prints whole; a list holding a site with no handle stays JSON.
- Each `modules` row is a block in `apply_patch` form. A diff is `<path>  <n> lines, changed <lines>` (new lines `a-b`, a removal `removed before <k>`, the first 10 then `and <n> more`, or `line endings only`), `*** Update File: <path>` and its hunks, which show only the lines that changed, also inside a rewritten declaration; a module shown whole is `*** Add File: <path>`
  and `+` lines; a removed module is `<path>  removed` and `*** Delete File: <path>`. Past 4 KiB a diff or text is cut at a line, its header stating sizes and `continues`. A reprint's header names
  `reprinted (<reason>)`, a replaced module's `replaced`. A header is outside the patch and numbers as `source_read` does; a `previewed` block is the header
  alone, and so is a created or replaced module in a result with `entries` (`application_write`), as `<path>  <n> lines[, replaced], <b> bytes, generated`, and any other written module of a result whose every entry carries `places` (`collection.field.add`), as `<path>  <n> lines, changed <lines>, generated`, since `places` names every list it wrote, unless a place is `merged` with hand edits, which prints every module's hunks.

The Pi extension refuses a result whose `content` is not that projection of its `structuredContent`.

`apply_patch`, `source_edit` and `bash` also take `dryRun`, declared first. `dryRun: true` assesses one complete
proposal against the draft and its basis without changing either, through `host.preview` or `previewBash`, under that
tool's output schema: `previewed`, `unchanged` or `refused`, with `changed`, canonical `sourceChanges`, a
`sourcePreview`, the assessment, whether confirmation would be required and, with `authoring.previewImpact`, project impact. It records no invocation
and refuses KST_SOURCE_REQUEST_INVALID on an unnamed program target, on `apply_patch`'s rename fields and on `view: "accepted"`.
`host.admitDryRun` meets what the write meets first: it waits for authoring-ready and refuses KST_HISTORY_STATE_CONFLICT or KST_PROJECT_HOST_OPERATION_FAILED, a
`bash` script only once it submits. `dryRun: false` is an ordinary write, and `dryRun` enters no fingerprint.

A `bash` dry run really runs the script once, with network `{mode: "off"}`, so `curl` fails. It takes only `script`,
`target` and `view: "draft"`; any other field refuses KST_SOURCE_REQUEST_INVALID `request-shape` with `field`. An exit-0 write set is
the `source-edit` request `bash` would submit; it goes to `host.preview` with `expectedDraft` set to the observation's
draft, so a draft that moved refuses KST_SOURCE_TARGET_STALE `draft-moved`. The result adds `stdout`, `stderr`, `exitCode` and
`truncated`. A non-zero exit is `ran` with `discardedPaths` and no assessment, no `/project` change is `unchanged`,
and KST_BASH_LIMIT_EXCEEDED or KST_BASH_WROTE_NON_UTF8 is `refused` with `discardedPaths`. Cancellation rethrows. A result that does not fit without
output refuses KST_SOURCE_TARGET_READ_TOO_LARGE. A later `bash` call is a fresh run and can write something else.

### bash

`bash {script, view?, target?}` (`agent-protocol-bash.ts`, `runBash` in `source-target-tools.ts`) runs one script in the
just-bash interpreter (`runAgentBashV1`, `agent-bash-runner.ts`) over a virtual filesystem built from one observation;
it starts no process. `script` is 1 to 262,144 UTF-8 bytes; `view` is `draft` (default) or `accepted`; `target` must
name its target, and an unnamed program target refuses KST_SOURCE_REQUEST_INVALID, since `bash` cannot create a program.
The call admits the target through the conversation scope, then looks up the invocation's stored result, then observes.

| Mount | Content |
|---|---|
| `/project` (cwd) | The observed view's files; writable only under `view: "draft"` and only at paths the target's `allowsWrite` admits (else `EACCES`). |
| `/accepted` | The saved files of the same observation (`acceptedFiles`), read-only. |
| `/app/application.json` | Project target only: `application_read`'s graph, read on first access. The read refuses with the host's diagnostics (a dirty draft is KST_WORKING_DRAFT_PENDING) or KST_SOURCE_TARGET_STALE when its basis differs from the observation's. |
| `/guidance` | `get_guidance` topics and sections as `<topic>.md` and `<topic>/<section>.md`. |
| `/attachments` | The calling chat's text files as `/attachments/<id>/<name>`, the path its `<karst-attachments>` block lists ([Helm: Transport](helm.md#transport)), read-only, read on first access: every file its session file keeps, abandoned branches, a steer cleared before delivery and a message refused after its files were recorded included, and in a fork the fork-point message's files. Empty for a call with no chat port (a terminal attachment), and in a program or application chat, which takes no attachments. A refused read fails with its diagnostic; a file whose id or name is not one path segment is left out. |
| `/tmp` | Scratch. |

Every mount but `/project` and `/tmp` refuses writes `EROFS`. `/app` and `/attachments` read their provider once per
`bash` call, on first access; `/guidance` serves each file when it is read. `compileConversationGrant` gives a chat's `bash` calls the context's
in-process `attachments` (`ConversationGrantPortsV1.attachments`, bound to the chat's agent attachment: the files of the
session file its child holds, through `HelmSessionSet.attachmentFiles`); the owned working-draft context drops it.

`allowsWrite` is the owner adapter's write membership on `SourceTargetToolObservationV1`: on the
project, `.ts`/`.tsx` canonical module paths and `.css` other than `.module.css`, outside
`karst-programs/`; on a program, its `karst-programs/<id>/` `.ts`/`.tsx` files. A program
conversation's read-only application context is mounted in `/project` and `/accepted`.

The result is an observation envelope `{revision: 1, target, basis, draftBasis, draft, execution?,
diagnostics: [], outcome: "ran", rows: [{stdout, stderr, exitCode, truncated, edit?,
discardedPaths?}]}` (`source-target-results.schemas.ts`):

- **Landing.** Under `view: "draft"`, an exit-0 script whose `/project` changed is submitted once through `mutate` with
  the `source-edit` adapter (whole-file writes and deletes), the call's trusted context, `expectedDraft` set to the
  observation's draft and `binding` set to the run's fingerprint. Its `SourceTargetResultV1` is `edit`, with the
  submitted paths as `paths`. A refused `edit` (KST_SOURCE_TARGET_STALE `draft-moved`; KST_SOURCE_EDIT_REQUEST_TOO_LARGE past 64 file operations or 262,144
  source bytes) adds `discardedPaths`.
- A non-zero exit returns no `edit` and lists the changed `/project` paths in `discardedPaths`; an
  exit-0 run with no change, which includes every `view: "accepted"` run, returns neither.
- An interpreter limit (KST_BASH_LIMIT_EXCEEDED) or a non-UTF-8 write (KST_BASH_WROTE_NON_UTF8) is `{revision, outcome:
  "refused", diagnostics}` with that diagnostic, whose repair params carry `discardedPaths`. It has
  no `rows`, so stdout and stderr are not returned (a `dryRun`'s `refused` arm keeps its output).
- A cancelled call submits nothing and rethrows the cancellation to the MCP server.
- An interpreter that does not load (just-bash's import rejects) refuses the call with KST_INTERNAL_FAULT `report-system-fault`
  `{reason: "bash-interpreter-unavailable"}` before the script runs; it is not remembered as run, so a retry runs it.
- **Fitting.** A result over the MCP result bound (`jsonDomainMcpResultV1`:
  `AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes` for the structured wrapper and `completeMcpResultUtf8Bytes` for
  the complete result) first fits `edit` as a write tool's result is fitted, then keeps the head of stdout and the tail
  of stderr, the same UTF-16 unit count of each. `truncated` is true only when stdout or stderr was cut
  (KST_INTERNAL_FAULT `bash-result-bytes` if empty output does not fit).
- **Network.** `curl` follows `agent.network` (`agentNetwork`: `{mode: "full"}` or `{mode: "allowlist", prefixes}`),
  with `ProtocolHost.agentFetch` replacing just-bash's fetch when a host supplies one (the browser runtime's service
  process always does; the native host never does, see [browser runtime](browser-runtime.md#agent-bash)). Natively
  `agentBashNetworkOptionsV1` gives just-bash `allowlist` GET and HEAD only, to a URL under a listed prefix (exact
  origin, whole path segments), with each redirect target re-checked, and `full` any URL and method. Both set
  `denyPrivateRanges` from the network value. It is `false` by default, so native `curl` reaches loopback and private
  addresses. A policy with `privateNetworkDenied` sets `denyPrivateRanges: true` whatever the mode
  (`bindProjectAgentComposition`). just-bash then refuses private and loopback addresses in every spelling, each
  redirect hop, and a name that resolves to one or fails to resolve. Over an injected `fetch` the denial wraps it; see
  [browser runtime](browser-runtime.md#agent-bash) for what that path can check. A `bash` preview runs with the network
  off. `full` is a recorded exposure, HRD-409: fetched content can carry instructions to the agent,
  `curl -X POST` can send project source out, and the host's unauthenticated loopback routes are reachable.
- **Pi bridge** (`pi-mcp-extension.ts`). `bash` registers with `executionMode: "sequential"`, so Pi never runs two
  scripts of one turn at once. On a source-target surface `apply_patch`, `source_edit`, `bash`, `accept_draft`,
  `discard_draft`, `set_program_profile` and `application_write` request sequential execution:
  Pi runs calls in the same assistant reply in order, including a following observation, when the reply calls an active source-target writer.
  Loading a writer changes the active roster for the next reply. After a saved, unchanged or
  discarded write, or bash that ran without an edit, dispatch continues. A write needing attention (including a
  missing result) leaves later calls in that reply unsent, including calls Pi would refuse during argument validation. The agent chooses its next call in a new reply.
  A roster is a source-target surface (`sourceTargetSurface`) when `recover_write` sits
  beside `apply_patch`, `source_edit` or `bash`; such a roster, a bash-only one included, gets the attachment metadata,
  the keyless refusal and the target-mutation recovery fence, while preview renderers and argument streaming stay with
  the preview tools (`SOURCE_PREVIEW_TOOL_NAMES_V1`); a call the fence refuses unsent settles its preview at once. The
  fence reads a bash result's status at `rows[0].edit.status`; a `ran` result without `edit` is terminal, and
  `uncertain` keeps the recovery record. A `dryRun: true` call is outside the fence (`isSourceDryRunV1`): it runs after
  a stop-for-review and writes no recovery record. The bridge also lets it through while recovery is pending. A result
  or host error whose `diagnosticGuide` says `stop` fences mutation too, as does a `stop-for-review` explanation, except
  of a code that this run's results since the person's last message named only in render evidence. A stop lasts until
  the person's next message (`before_agent_start` with `messageType` `user`), so an automatic continuation keeps it.
  A call the stop fences is answered, not thrown: an error result with the refusal text and `details.notSent`
  `mutation-stopped` (`SOURCE_MUTATION_STOPPED_V1`), since Pi drops a thrown error's `details`.
  Two guards read each streamed call's argument deltas once, in constant work per character: a JSON `apply_patch` or
  `source_edit` call stops after 16,384 consecutive whitespace characters outside strings
  (`pi-json-whitespace-stall.ts`, KST_TOOL_ARGUMENT_WHITESPACE_STALL), and any call stops when a delta leaves its
  arguments ending in one non-whitespace token of n = 1–32 characters repeated over max(2,048, 128 × n) characters
  (`pi-argument-repetition.ts`, KST_TOOL_ARGUMENT_REPEATED_TOKEN, whose text says to write repeated text as code, such
  as `.repeat(n)`); on JSON input (any tool but a raw grammar tool) that match skips whitespace between values, and
  512 array elements in a row that are bare numbers, `true`, `false` or `null` also stop the call, the last value as
  its token. Pi cannot abort one call, so a stop aborts the turn (`context.abort()`), fences that call id at
  `tool_call` and `execute`, cancels its preview, and after `agent_settled` appends the diagnostic as a displayed
  `karst-source-generation-diagnostic` message (`triggerTurn: false`), from which a Helm or application chat continues
  once ([Helm](helm.md#automatic-continuation)).
- **Provider web search** (`pi-web-search.ts`). Under `agent.network: "full"` the bridge appends one server tool last
  to each model request's `tools`: `openrouter:web_search` with `exa` on `karst` and `openrouter`, `web_search` on an
  `anthropic` API key (`_20260209` from Opus and Sonnet 4.6, Fable and Mythos, else `_20250305`), both with
  `max_uses: 5`, and `web_search` on `openai` and `openai-codex`; a Claude sign-in (`piAnthropicSignedIn`) and other
  providers get none. It records a searched reply's bounded citations, or a Messages reply's search results when it cites none, and
  on `anthropic` its content blocks (dropped over 256 KiB). At `agent_settled`, before the turn-end record, it appends
  one `karst-web-search` custom entry `{v: 1, reply, sources, blocks?}` per reply, `reply` its `timestamp`; an
  unsettled run keeps none. A later request resends a reply on the current branch with its record: its blocks for Pi's
  content on `anthropic` while the model is unchanged, a "Sources this answer used" text part on `karst` and
  `openrouter`, nothing on Responses routes; a reply not aligned with Pi's by text and tool call ids stays as built.
- **Claude stdio proxy** (`agent-mcp-proxy.ts`): only the record fence and settle rule, on keyed calls. Its refusal is
  an `isError` result naming `recover_write`, or, while the pending call is in flight from this proxy, one telling the
  agent to wait for its result (`recover_write` included). A result that settles nothing passes unchanged; a later
  launch resuming the session recovers a record.

**Executing previews.** For Anthropic Messages, Pi keeps provider-supported eager input streaming on the three
preview tools, including definitions added mid-chat, so code reaches Helm and the app during generation. Other tools use buffered input. Routes with only the request-wide streaming beta buffer all tool inputs. Setting
`KARST_PI_BUFFER_ANTHROPIC_TOOL_INPUT=1` in the native launch environment also buffers the preview tools.
The Pi bridge forwards each argument delta of the tools in `SOURCE_PREVIEW_TOOL_NAMES_V1`
(`source-preview-tools.ts`: `apply_patch`, `source_edit`, `application_write`) with the call's `io.karst/tool-call-id`,
and the agent server admits only their `start`. The `source-preview` notification (`start`, `delta` of at most 2 MiB,
`arguments-end`, `settled`, `cancel`) drives `source-target-previews.ts`: a target or basis absent when the first file
operation or entry arrives is assumed (the conversation's default target: a program chat's program, else the project;
and its retained basis), and one that arrives later ends the preview, except a target equal to that default, while the
call runs with its own arguments; the first call owns a target and competitors skip, and each candidate (an
`application_write` one per closed entry, [below](#application-writes)) prepares through the coordinator. A started
candidate paints though a newer one arrives (a queued one is skipped). Each call is a session of its target's
coordinator (`source-target-call-session.ts`), keyed by invocation id: it pins basis and stored draft generation, holds
the answers and steps each candidate on the target's turns. Only a changed input key (the request less metadata; or
entries) or changed renames is a new candidate. A session keeps its last clean prepared candidate (a project's partial
projection too) live, one per target, released by any other preparation of the target, its close and its save's end; a
step of equal key reuses it, declaring the step's renames on its plan. A project's other steps and saves derive from it;
a step's prepared candidate replaces it, as does a refused one the adapter kept (keyless, it never commits; one [refused
only by type errors](preparation-and-admission.md#incremental-derivation) paints as a prepared one when it has a
`preview`), a throw releases it, and any other step leaves it; once a step derived from it, no save adopts it. The save,
an unstreamed one a one-step session, adopts it, its lowering included, when key, basis, draft generation and
preparation context (a program's admitted project revision) are equal, declaring its own renames and answers, else
prepares; a program save carrying metadata lowers itself and refuses KST_SOURCE_REQUEST_INVALID. Its record keeps its
metadata and its turn's default milestone. The save's arrival closes the question and answers; a running candidate
finishes first. A `source_edit` or `apply_patch` session paints its save's plan, relaying no confirmation, under the
call's epoch before the commit, unless the call ended or lost the target, the plan asks or moves the data shape, or the
save adopted a candidate that painted it. Outcomes are marks: `call-session.arrived`, `.step`, `.saved`. A current
candidate holds (later ones still prepare; `held.confirmation`, `held.shape-<question|misfit|retype|refused>`) while its
save would ask about a shape change or a `(reason, key)` subject not allowed in the call, and asks it as the call's one
question (`ask`) on its tool row in its attachment key's conversation ([Helm](helm.md#command-set)): subjects (64
labels, then a count), then rename questions or else unsettled misfits, prefilled. `ask` is a request to Helm; the
question is the call's open one from the request on, so a close meanwhile posts `resolved` after it, and the asking step
holds the call's session until Helm answers. `answer` (KST_PREVIEW_ANSWER_NOT_RECORDED `closed`, `changed`,
`invalid-answer`), Helm's request, checks and records the person's `answer_preview` (a consent covers every subject
asked) in the session in one step and settles the newest again, which paints with its renames and row rules if nothing
else is open. After a decline, reasons hold unasked; a projection is skipped unless its subjects are allowed; a reason
with no subject, or an admission question no conversation shows, stops the preview (a shape one holds unasked).
`apply_patch`'s declared renames join a candidate once closed; until they close or the call completes, its rename
questions hold unasked, and then it settles again. Any `dryRun` but `false` ends it and reverts. Settling or cancelling
reverts it, a save's release replaces it, and no coordinator rejection reaches the agent socket. [Client
delivery](client-delivery.md) serves it (`execution.previews`, `execution.partialComponentPreviews`).

### Working drafts

A working draft belongs to one target and one attachment. The attachment id is `b3:` BLAKE3 of the
trusted attachment key (1–256 UTF-8 bytes); a model argument never names a draft. A target tool
called without a key refuses KST_CONVERSATION_KEY_MISSING in the result (`{revision: 1, outcome: "refused"}`).

`SourceTargetAuthoringStateV1` holds per target: `drafts` by attachment id (each `TargetDraft`: basis, generation, `dirty`, `invalidated`, pending metadata, when dirty its source and `changes`, and `refusal`, below) and `invocations` by id. In `.karst/outcomes/source-targets/<b3 of the canonical target>/`, the state record (format 8, ≤ 32 MiB, its only bound on a draft: drafts, a dirty one as `changes`, settled `invocations/<hex>.json` digests, never pruned, never a project `saved` one) is checksummed, sequenced slots `state.{0,1}.json`: created by rename, then the older (or failed) one rewritten in place. A load takes the newest valid one, applies dirty drafts' `changes` to their basis files (`basisFiles`; a draft whose basis history no longer holds is dropped alone (stored clean, noted once); other failures fail the load) and deletes unnamed records. An intact slot of another format, kind or shape, or a missing or changed named record, is [working state](#conversations) set aside: the load is empty (every draft clean at the accepted head), and a retried invocation answers the save history recorded under its id (`lookupInvocation`, never applied twice) or runs as new. A mutation writes changed records, the state, then deletes the superseded. The sole-writer backing holds the last state, a held one (`hold`) the next write stores, and an ephemeral program's state stays in memory.

| Tool | Does |
|---|---|
| `apply_patch`, `source_edit` | Lowers the edit into the draft, then attempts admission of the complete draft. |
| `accept_draft {confirmation?, metadata?, fieldRenames?, entityRenames?, renames?}` | Attempts admission of the draft with no edit and reports a refused admission `refused`; `metadata` joins the draft's pending metadata; `renames` answers rename questions by question id with `{action: "rename", to}` or `{action: "unrelated"}`. |
| `discard_draft {}` | Resets the draft to the current accepted source (allowed on an invalidated draft). |

### History, program and template tools

History tools (`project-history-contract.ts`; handlers in `project-history.ts`) return `{revision: 2, outcome: "served",
value}` or `{revision: 2, outcome: "refused", diagnostics}`; malformed requests refuse KST_HISTORY_REQUEST_INVALID. A
selector is `{acceptedRevisionId, acceptedRecordId}`; where a call names one revision (the `revision` and `source`
queries, `annotate-revision`, a `revision` target) it may be `{ref}` instead, `#N` or 4–32 hex characters of the
revision id ([Revision handles and refs](accepted-history.md#revision-handles-and-refs)); results name full selectors.

| Tool | Arguments |
|---|---|
| `read_history {query}` | `revisions {limit 1–100 (25), cursor?}`, `revision {selector}`, `source {selector, path, offset?, limit 1–32,768 (16,384)}` (base64 bytes, with the revision's `sequence`), `milestones`, `milestone {milestoneId}`, `milestone-members`, `status {waitForDeliveryMs 0–30,000}` (with `shortLength`). |
| `update_history {operationId, operation}` | `create-milestone`, `edit-milestone`, `complete-milestone`, `reopen-milestone`, `delete-milestone` (each with `expectedVersion` where it edits), `set-default-milestone`, `annotate-revision`. |
| `view_revision {operationId, target}` | `revision`, `milestone` or `latest`; a historical view answers its `targetSequence`. |
| `restore_revision {operationId, target, metadata?, confirmation?}` | `revision`, `milestone` or `view`; the confirmation carries `assessmentId`, at most 40 `reasons` and optional rename answers; it takes no `expectedSelection`, `expectedLatest` or misfit `choices`, which person channels supply. The result adds `targetSequence` beside `target` and, `accepted` or `unchanged`, `acceptedSequence` beside `accepted`. |

`operationId` is 1–256 UTF-8 bytes. Revision `metadata` is `{title ≤1024, description ≤4096, milestoneId ≤128}`, each a
string or `null` (`revision-metadata-input-schema.ts`); `apply_patch`, `source_edit`, `accept_draft`,
`application_write`, `reprint` and `restore_revision` take it on the project; program targets refuse it.

Program tools (`program-contract.ts`): `read_programs {query: list | program | history | source}`, `save_program
{programId, expectedHead}` (keeps an ephemeral program), `restore_program {programId, revisionId, expectedHead}`.
Results are `saved`, `refused` (with `currentHead`) or `unsettled` (KST_PROGRAM_SAVE_UNSETTLED); a program holds at most 64 files and 4
MiB. Program source changes go through the source grammars on a program target. `set_program_profile {programProfile:
"strict" | "relaxed" | null}` and `set_program_attachment {attachment, base?}` (null or 1–64 operations; anchors take short handles beside `base`, and refuse one without it or without the tag a read printed under it) re-admit a saved
program and save a successor. `attach_program` (`attached-program-contract.ts`) takes `attach`, `update`, `detach`,
`repair` or `repair-all` with the expected selection id `aes1_b3:…` and returns `admitted`, `unchanged`, `suspended` or
`refused`. Their semantics are [Execution](execution.md)'s.

Template tools (`catalog-tool.schemas.ts`); what each does is [Catalog](catalog.md#catalog-operations)'s:

| Tool | Arguments |
|---|---|
| `template_search {}` | No arguments. |
| `template_read {template, fills?, params?}` | `template` is `{library}`, `{project: {path, export}}`, `{blueprint}` or `{recipe}`; `fills` go with a template, `params` with a blueprint or recipe. |
| `template_instance_read`, `assembly_read` | `{id}`. |
| `template_instance_list`, `assembly_list` | `{}`. |

Instances and assemblies change through `application_write` entries
([Application writes](#application-writes)). Instance ids are `i:…` and assembly ids `a:…`; an id of
the other class refuses KST_SOURCE_REQUEST_INVALID naming the tool or entry kind that takes it.

### NF operations

`applyNfOperationsV1` (`nf-operations/apply.ts`, exported as `@karst/nf-transform/nf-operations`) is a pure executor: it
starts a working batch (`startNfOperationsV1`), applies the operations and finishes it; a host may apply in steps, and a
fork finished between them equals one application of the operations so far. Forks share module trees, which nothing
mutates, so a finish reuses what any finish of a fork of the batch already did to that tree: issue, validate, settle modes. A printed finish
given an earlier one's `changed` rows takes a created module's row when neither carries comments (nor the module a
comment basis, such as a moved element's, or an area edit) and their NF ids and import manifests are equal. Its input
(`NfOperationsInputV1`, `types.ts`) is every module of the observed revision as NF, the ordered operations, the host's
catalog membership, entry path (`null` for a program), `reprint` (`authoring.autoReprint`), the admission `routing`, a
type lookup only `component.extract` reads, and `reseal`, a catalog callback naming root instance markers to replace
before printing ([Catalog](catalog.md#template-instances)). The outcome is closed:

- `applied`: `verification` (`direct`, `trusted`, `checked` or `none`), the complete module set, the `changed` modules
  (path, `created`, final text, `hunks` for a spliced module, `reprinted` with its reason for one printed whole),
  `removed` paths, a `direct` outcome's `directPaths` (the changed modules whose writing operations, or code moved into
  them, give `direct`) and `trustedPaths` (those whose writing operations give `trusted`), one result per operation (`created`, `changed` or `unchanged`; the surviving refs; scoped
  comments; a route's `link` outcome; carried declarations; edited `sites`) and the alias table;
- `refused`: the failing operation's index and one diagnostic.

Hosts produce the operations: template placement, catalog instances and assemblies ([Catalog](catalog.md)),
`application_write` entries, and the classifier's `nf-edit` ([Classifier](classifier.md)). Project targets run them
through `executeProjectNfOperationsOnV1` (`project-nf-authoring.ts`), program targets through
`executeProgramNfOperationsOnV1` (`program-nf-authoring.ts`).

A target is a named ref (`module`, `component`, a module- or component-scope `declaration`, or the
host-internal `route` ref), an alias that an earlier operation's `as` defined, or a node handle
`{kind: "node", path, id, occurrence?}` naming a node by its content id in the observed module.

| Family | Operations |
|---|---|
| Modules | `module.create {path, as?}`, `module.remove {path, comments?}`, `module.assembly.set {module, record?}`, `module.import.ensure {module, binding}` (a project declaration or a package export) |
| Declarations | `declaration.create {owner, placement, source, as?}`, `declaration.replace {target, source}`, `declaration.remove {target, comments?}` |
| JSX | `jsx.insert {parent, placement, source, as?}`, `jsx.replace {target, source}`, `jsx.remove {target, comments?}`, `jsx.move {target, parent, placement}`, `jsx.property.set {target, name, valueExpression}`, `jsx.property.remove {target, name}`, `jsx.content.set {target, content}` |
| Expressions | `expression.replace {target, source}` |
| Routes | `route.create {path, component, parent?, derived?, link?, record?, list?}`, `route.layout {component}`, `route.remove {component, comments?}`, `route.record {component, record?, key?}`, `route.link {component, label?}` |
| Collections | `collection.field.add {module, collection, fields}` |
| Catalog | `instance.update {id, previous, next, nodePairs, discardEdits?}` |
| Area comments | `jsdoc.tag.set`, `jsdoc.tag.remove`, `area.record.set`, `area.record.remove` |
| Refactors | `rename {target, name, binding?, parameter?, prop?}`, `parameter.add {target, name, type, value?, optional?, placement?}`, `parameter.remove {target, name}`, `component.extract {target, name, destination, types?}` |

After a batch, each changed module drops the import bindings nothing reads (`removeUnusedImports`) and settles the rest
(`settleImportModes`, `imports.ts`): a binding no value position reads becomes a type binding and one a value position
reads becomes a value binding, as cold normalization decides. `module.import.ensure` reuses an existing type binding of
the same export, so an ensured binding nothing reads is written as a type binding.

`projectReferencesV1` (`project-references.ts`) is the one reference analysis: lexical scope plus import and re-export
edges, never value resolution. A class is one binding in both namespaces, so its sites include its type uses. A site is
a `declaration`, `import`, `re-export`, `jsx`, `call`, `write`, `type` or `value`; an unproven site names `unresolved`,
`dynamic-import`, `computed-dynamic-import`, `import-type-namespace` or `merged-name`. `nfReferenceReadV1`
(`reference-read.ts`) resolves its target as `rename` does.

`nfModuleChangesV1` (`module-changes.ts`) gives the per-module view a tool result returns as `modules`, each with the
new `lineCount`: `spliced` with its hunks as `diff` and the new lines each change wrote as `changedLines`; `reprinted`
with its reason and the line diff of its whole print against the text the call started from (or its text, when that
module had no authored text); `created` with its text, or `replaced` for a path the batch removed and created again;
then `removed`, only its path, per module the batch removed. Module text is cut after the last whole line within 4,096
UTF-8 bytes (`NF_MODULE_TEXT_BOUND_V1`), with `utf8Bytes`, `continues` and `shownLines` (the module's lines it covers)
stating the cut. Catalog records appear in module text, diffs and `source_read` only as one-line markers naming a
digest, so a record change is one changed marker line; the template and assembly read tools return the records. Hunks are `@@` blocks
in the `apply_patch` spelling with no line numbers. A block inside one top-level NF statement span, after its first
line, opens with `@@ <that line>` when the line is unique in both texts and no earlier block reaches it; any other
block, and each of a `host-altered` diff, opens with a bare `@@`. Each change has at least 2 context lines, doubled
until the block's old side occurs exactly once after its anchor (or in the whole text, when bare) in the text the call
started from, and its new side likewise in the written text. So the diff applies in either Patch mode to the start text,
and each block, copied into a Patch, edits the written file where it was written. Line counts and `changedLines` use
`source_read`'s numbering (`source-lines.ts`: a lone CR ends a line); hunk lines use `apply_patch`'s (LF).

### Application projection

The application projection is a graph derived from the accepted head of the project target
(`deriveApplicationProjectionV1`, `application-projection.ts`; areas in `application-areas.ts`).
Node ids (`formatApplicationNodeIdV1`, inverse `parseApplicationNodeIdV1`):

| Id | Names |
|---|---|
| `app` | The application. |
| `area:<slug>` | An area; slug `^[a-z][a-z0-9-]*$`. |
| `collection:<name>` | A collection. |
| `route:<fullPath>` | A route; layouts add `~layout`, `~layout(<group>)` for a file route group, or `~layout@<occurrence>` for pathless Router siblings. `%` and `~` are percent-encoded. |
| `decl:<stem>#<ident>` | A module declaration; the stem is the path without `.ts`/`.tsx` and without `src/`, otherwise `/`-prefixed. A name the module declares as both a value and a type names the value declaration, as its roster declaration ref does ([NF / IR](nf-ir.md#authored-site-roster)); the type has no node of its own. |
| `a:…` | An assembly. |

Ids hash nothing; a rename changes an id, and results report `renamed`.

Node kinds, in order: `area`, `collection`, `route`, `screen`, `shell`, `data-operation`, `assembly`, `component`,
`code`. A node carries `id`, `kind`, `name` and, where they apply, `generatedBy {instance, item}`, `assembly`,
`incomplete`, `area`, `areaInferred {rule, via}` and `areaCandidates`. A collection adds its canonical `fields`; an
assembly adds `blueprint` and `integrity` (always `clean`); an area node carries `description` and `memberCount`; a
`code` node adds `declaration`: `function` (a function declaration, or a `const`/`let` holding an arrow or function
expression), `value`, `class` or `type` (a type alias or interface). Template instances are not nodes: their members'
edges fold into the root, and reading a member gives the root with `member`. `type` code nodes are not in the overview.

Edges: `contains`, `renders`, `reads`, `writes`, `invokes`, `uses`, `relates` (with `name`,
`cardinality` `one` or `many`, and `join`), `links-to`. A plain edge may carry `note:
"non-provided"`. `incomplete` names why edges may be missing: `unresolved-import`,
`unresolved-export`, `unresolved-binding`, `dynamic-import`, `lexical-head`, `dynamic-component`,
`unknown-callee`, `drizzle`, `computed-collection`, `computed-href`, `no-record-route`, `route-gap`. A call through a parameter is `unknown-callee`, except a call by name of a plain parameter, without a default, of the function written in the `fallback` attribute of Solid's `Errored`; a call of the first, the error accessor, is excepted only where its result, the caught value, is read or passed on, not called, held or handed to an event handler, a `ref` or a JSX child. A call through a prop, a `let` or the result of a call whose callee is not a package export is `unknown-callee` too, a built-in method's call on such a value included, so a filled catalog template's declarations draw it only through the accessors a host passes its child templates' components, `For`'s and catalog components' callback parameters, a program's `submit` and `cancel`, and OpenRouteAction's `split("/").map(...)` of its route; the templates format numbers with `new Intl.NumberFormat(...).format(...)` and collect arrays in `const` array literals, which draw none. Each declaration rendering a `createRouter` Router `contains` that Router's top-level routes, none when its module has a second table.

`application_read` takes, besides `target`, exactly one view:

| Request | Result |
|---|---|
| `{}` | `overview`: nodes, edges, per-kind `truncated` continuations, `omittedEdges`, area diagnostics, `incomplete`. |
| `{node, elements?, values?, locals?, fills?, cursor?}` | `read`: the node, its edges, and by kind signature, doc, fields, `sites`, area record and `counts` of elements, values and locals; each field, only `true`, adds that list, `fills` the full `generatedBy`. Edges and requested lists page as one. |
| `{kind, cursor?}` | `listed`: one kind's rows. |
| `{area, cursor?}`, `{unassigned: true, cursor?}` | `listed`: an area's rows, edges and external endpoints. |
| `{node, references: true, parameter?}` | `references` of a `decl:` or `collection:` node: proven and unproven sites with complete counts, at most 100 and 50 lines. |
| `{node, attachments: true}` | `attachments`: the anchors of a compiled declaration, each with its host's site address and the scope bindings it sees. While attachment hooks are off, `read`: the node's `{node}` page with KST_ATTACHMENT_HOOKS_OFF in `diagnostics` and no anchors. |

A declaration's requested `elements` are `ApplicationElementSiteV1` rows `{address, head, parent?, direct, line}`:
`parent` is the element it is written in; `direct` is true when it is one `content` step under `parent`
(`<div><A/>{c && <B/>}</div>`: `A` is direct, `B`, held by an expression, is not), and a `jsx.move` moves only a direct
child, beside a direct sibling; `line` is its 1-based start line, 0 without authenticated source (not in the text rows).

Any other request shape refuses KST_SOURCE_REQUEST_INVALID `request-shape` (`ownApplicationReadRequestV1`): an unknown field, two of
`node`, `kind`, `area` and `unassigned`, `node: "app"`, an `i:` node (validation admits it; the refusal names `template_instance_read`),
`references`, `parameter`, `attachments` or a list without `node`, `attachments` or a list with `references` or `parameter`, a list with
`attachments`, `parameter` without `references`, and a cursor on references or attachments. References of an unbound collection refuse KST_SOURCE_REQUEST_INVALID.

Results ride the observation envelope with site addresses served as handles and fit 65,536 bytes; their model text
prints lists as [blocks](#source-targets-and-previews). A cursor is `ap1_` plus base64url canonical JSON of `basis`, `offset` and the scope's own fields (`kind`,
`node` and its requested fields, `area` or `unassigned`, which a continuation repeats) at top level, at most 2,048 bytes, where `basis` is a `b3:` id of the projection basis. A cursor past its list's end refuses KST_SOURCE_REQUEST_INVALID.

### Application writes

`application_write {target?, basis?, operations, base?, metadata?, confirmation?}` saves one ordered batch of entries as one
revision; `metadata` is the saved revision's, as `accept_draft` takes it, and the invocation record keeps it, so a
replay after a lost lease saves the same title. Every address field also takes a short handle (it starts with `#` or `:`, which no other id form does), which its owner joins to `base`, a `rosterId:modulePath` string (`joinAuthoredSiteHandle`), only when the short handle's `@` tag is the tag of that joined handle; the owned entries hold whole handles without the tag, so a short handle under its own stale base refuses as its handle does (KST_SOURCE_TARGET_STALE). A base and a tagged short handle joined as one string are checked the same way; a whole handle joined by hand with the tag dropped is not checked and resolves as any whole handle does. A whole address of the basis roster that names no member of it (a dropped or misspelled `#<declaration>`) refuses KST_SOURCE_TARGET_STALE `unknown-roster` in every write, saying to copy the site again, the row's whole short handle and the base of that same block of one `application_read` result, or to read the node again and copy both from the new result; no site is chosen for it. An address with a `:` before its `#<declaration>` segment is read without that `:`, as exactly the ref that spelling names, a member or that refusal (`rosterRow`, `application-projection-sites.ts`). Every owner refuses KST_SOURCE_REQUEST_INVALID `request-shape` for a short handle without `base`, or without the tag a read printed for it under that base (one read before a save, sent beside the base of a later read, or copied from another block), when it owns the request, before any address resolves, so the whole write refuses and nothing runs: `application_write`'s node operations and refactor targets, its dry run, placements, attachment anchors, a program target and Helm's projection write and check routes; the streaming `application_write` decoder refuses a prefix holding one until `base` arrives, so a `base` sent later still joins it. A `base` of another form refuses KST_SOURCE_REQUEST_INVALID. The short-handle refusal (`siteHandleRefusalV1`) without `base` says to resend with the call's `base` from the block the short handle came from, to send a site of another block whole, and, without that result, to read the node again and copy base and short handles from the new result; a short handle not printed under `base` (`<value>` was not printed under base `<base>`) or a whole handle whose tag fails (`<value>`'s tag does not match its base) says to copy the row's short handle again, exactly as printed, from the block whose base is sent, or to read the node again; for a whole handle sent behind a leading `#` or `:` it names only the value without it. A single catalog entry may instead run alone where a batch cannot
(routed, below). Entry kinds (`APPLICATION_OPERATION_KINDS_V1`):

| Kind | Entries |
|---|---|
| Areas | `area.create`, `area.update`, `member.tag`, `member.untag`, `member.move`, `area.dissolve`, `area.delete` |
| Collections | `collection.create`, `collection.field.add` |
| Catalog | `instance.create`, `instance.update`, `instance.remove`, `assembly.create`, `assembly.update`, `assembly.remove`; alone, `instance.detach {id}` and `assembly.detach {id, part?}` (`APPLICATION_DETACH_KINDS_V1`) |
| Node edits | `jsx.property.set`, `jsx.property.remove`, `jsx.content.set`, `jsx.remove`, `jsx.move`, `expression.replace`, each by `application_read` address with optional `scope: "all"` |
| Recipes | `recipe.expand` |
| Refactors | `rename`, `parameter.add`, `parameter.remove`, `component.extract` (by `decl:` or `collection:` id or site address) |
| App | `app.update` (below), once per request |

| Entry | Fields |
|---|---|
| `instance.create` | `template`, `fills`, `placement`, `name?`, `area?`. Placement: `route {path?, routePath?, parent?}` (`path` left out only for a page under file pages, [Catalog](catalog.md#filling)), `new-module {path}`, `existing-module {module, placement}`, `jsx {parent, placement}`. |
| `instance.update` | `id`, `changes {fills?, override?, append?, repair?}`; repair `rebind {item}`, `replace {discardEdits: true}`, `upgrade {versions: "current"}`. |
| `assembly.create` | `blueprint`, `params`, `placements?`, `area?`. |
| `assembly.update` | `id`, `changes {params?, placements?, resolutions?, append?, repair?}`; repair `upgrade`, `skip {part}`, `recreate {part}`, `replace {discardEdits}`. |
| `*.remove`, `*.detach` | `{id}`; a remove also `collections?: "remove"`; an `assembly.detach` also `part?`. |

An entry may name an object an earlier entry creates with `{ref, key?, part?}` (`ApplicationRefV1`). The tool reads a
`{ref: n}` that names its own entry, in a field add's `collection` or a relationship field's `collection` of a `collection.create` or field add, as the one collection the earlier entries create, when exactly one does (a
`collection.create` name, a `CRUD` create's collection or a recipe's collection parameter without `fromArea`, given or
by its default; another blueprint names an existing one; none beside an `instance.create` or an unknown recipe) and no
later entry creates another reading: for a field add's `collection` any collection, for a relationship field one its name fits; a relationship field's name also fits the earlier collection's (`volunteer`, `volunteers`) and not its own entry's. The entry holds the collection's name, with a KST_APPLICATION_WRITE_REWRITTEN `self-reference` row (**One reading** below), whose notice a refusal of the request's shape also carries; otherwise it refuses `forward` (`applicationSelfReferencesNamedV1`). Entries may also name a collection by name that a later entry creates: before
recipes expand, the batch runs each creating entry (a `collection.create`, a `CRUD` create or a recipe's new-collection
parameter, a left-out one by its default) before the first entry that names it (a relationship target, a field add's collection, another blueprint's
`collection`, a recipe's `collection({fromArea})` parameter), with what that entry needs in turn, in a stable
topological order, when no saved collection has the name, no other entry creates it, and no `instance.create` comes
before its creator (a template instance may declare it) (`applicationEntryOrderV1`). `origins` name the request
entries, so the result and a refusal number entries as sent, and KST_APPLICATION_WRITE_REWRITTEN `entry-order` on every
result of the write (a preview, a draft, a refusal, a recovery) gives the order the entries ran in, which what follows entry order,
such as new pages' menu links, takes. A cycle of such names, or a move that changes the entry a `{ref: n}` names, refuses
KST_BATCH_CONFLICT `entry-order`: a cycle's message gives a rewrite that saves where one applies, one that loses no link
first (an entry's relationship fields to the other collection, a recipe's `fields` ones too, sent, optional, by a later
field add, which lists no records on the target's record page as a `CRUD` create's or a `relatedLists` recipe's field
would; a `LinkedRecords` side sent as a `CRUD` in no area, with its `createLabel` and without `picker`, and its link by a
later field add; else a recipe sent without its optional `fromArea` parameters), with the other entry in a write of its
own before that field add when it is a recipe with a parameter that takes only what is saved before its write: a
`collection({fromArea})` naming a collection the first entry creates other than by a `collection.create` or `CRUD`
create (a recipe reads those of its write, an earlier recipe's expanded ones too), or an `instance` that takes no
reference (`pageRefParams`), set to the record page the first write saves. The writes are numbered, each sent once the
one before saves. Otherwise each entry names the next collection by a parameter it needs, and the message says the
entries cannot all be created, and to keep one and link the other by a field add. A reference's message gives the order and the renumbered references that save; a move of a `CRUD` whose `rowCreateCollection` the write creates is not made, and its
own refusal gives the order. An update, field
add or tag of a created object folds into its create (`foldApplicationBatchV1`). A change with no create equivalent
refuses KST_APPLICATION_REFERENCE_UNRESOLVED `fold`: an update with `append`, an instance update's `override`, `params`,
`placements`, `resolutions`, `partFills` or `repair`, an assembly update's `fills`, `override`, `resolutions`,
`partFills` or `repair`, a change naming one assembly part (but a CRUD related list), a remove of a created object, a
field add to the collection a template instance or assembly part of the batch declares, and folded content naming an
entry not before its create. A field add naming a field the create already gives refuses
KST_COLLECTION_FIELD_ADD_REFUSED `name-taken`. After only creates, area writes, `app.update`s and field adds of other
collections, a field add leaves out each field the basis declares with exactly the members sent (`required: false`,
`unique: false`, `hasMany: false` and an empty `rename` or `remove` read as absent, `fieldDeclaredAsSentV1`), with a
KST_APPLICATION_WRITE_REWRITTEN `field-declared` row, and adds the rest; one of only such fields changes nothing: the
entry is `unchanged`, and the unchanged result carries the row's notice. `area.create` writes its record to `src/areas/<slug>.area.ts`, or into
`path`. A field add also writes the instances that list its collection's fields; on template instance code it is the
update of the boolean fills adding it as declared (`Tasks`' `dueDate`), else it refuses
KST_SOURCE_OPERATION_INAPPLICABLE `target`, `params.update` that update when one applies.

**Enum values.** A field add whose entry names a declared enum field changes its values (`enumValuesChangeOfV1`,
`enum-widening.ts`): the entry, alone in its field add, lists the field's new `values`, each once, and names every
declared value it leaves out in `rename {old: new}` (the new name listed in `values`: a new value, or a kept one) or
`remove [old]`, and no new name in `rename` is renamed too (a chain `b -> a` beside `a -> x`, a swap or a value renamed to
itself refuses, printing the field adds that rename one after another, the last carrying the entry's `remove`, a cycle
through a temporary `<value> (renaming)` name the message says the last step replaces, and, without a cycle, the one
field add that gives each value its chain's last name; a `remove` naming a renamed value refuses before it, so that
last step plans); it adds, renames or removes at least one value, keeps `required`, `default` (a renamed default takes
its new name, a multiple enum's each value once; a default value cannot be removed) and `multiple` (another refuses as a
retype, with KST_FIELD_TYPE_CHANGE_UNSUPPORTED's steps, step 1 a field add); each kept or renamed value keeps its
shown color (in ordinary source, its declared one). On a project target a declared value left out that neither names,
other than the default and other than one a template instance names (`enumValueNamedByInstanceV1`: a string equal to it
in a recorded fills node that has a `collection` or `relatedCollection`, such as a filter preset, an aggregate column's
or count card's `where` or a condition's `value`, read first in the nodes over the collection, then in nodes over
another one, which may filter through a relationship path (`where: {volunteer: {role: "front desk"}}`); it does not
count a nested node, read as its own, or a list of every declared value (board columns, form options): a list whose
string items and items' `value` members hold every declared value, none of whose items holds an object, so a count card
list with labels equal to the values still names them; or any value, when an instance cannot be read; the refusal below
then ends with a sentence naming the instance and the value, an aggregate column's only for its `where`, and one for a
node over another collection saying it may filter this one through a relationship), is removed as `unnamed`, with a
KST_APPLICATION_WRITE_REWRITTEN `enum-value-removed` row whose Applied names it in `remove`
(`enumValueRemovedRewriteV1`). The save refuses KST_COLLECTION_FIELD_ADD_REFUSED `enum-values` when an `enum` misfit's
rows hold one, the message counting them and printing the `rename` and `remove` forms, without that row's notice
(`enumUnnamedRemovalRefusalV1`; a streamed preview holds `shape-refused`, asks nothing and memoizes nothing). A rename
form, here and in the refusal below, renames the one left-out value to the one new value when the entry leaves out
exactly one declared value and sends exactly one new one; otherwise each left-out value takes a `<new name for X>`
placeholder in `rename`, which `values` lists too only when the entry sends no new value, the message saying to
replace each with the new name; when it sends new values, with the value in `values` it becomes. Any other entry refuses
KST_COLLECTION_FIELD_ADD_REFUSED `enum-values`, a dropped value (the default, or any on a program target) with the
message printing the `rename` and `remove` forms of the request. The owner writes the field (an assembly its fields
parameter, a `Collection` instance its fields slot, ordinary source NF replacements of the literal `values`, `colors`
and `default`); every slot that lists the field's values, its forms' options, filter choices, board columns and value
colors, follows in the same save. At the save, each `enum` misfit whose rows hold a value the batch's field adds rename
takes `map-value` to the new name unasked, in the confirmation's `rowRules` (`enumRenameRowRulesV1`, also in a streamed
preview); rows holding a removed value are misfits the person answers ([Data](data.md#shape-transitions-and-cleanup)). A
rename that gives two or more values one name, or one value the name of a value the field keeps, merges their records,
and the saved result carries one KST_FIELD_ADD_ENUM_VALUES_MERGED (`enumValuesMergedNoticeV1`,
[Diagnostics](diagnostics.md#slot-pointer-notices)), also when the save waited for a confirmation; a one-to-one rename
carries none. A merged-into new value takes the color of the first declared value merged into it. A
list override holding other than the field's previous values keeps a renamed or removed value, and a place of an
assembly that is not re-derived is reported `skipped` `borrowed`.

**Collection write rewrites.** Before an `application_write` is lowered, `prepareApplicationWrite` plans two
collection writes in their one reading (`rewriteApplicationCollectionWritesV1`, `collection-write-rewrites.ts`), and
every later check reads the rewritten write. A relationship field of `collection.create`, `collection.field.add` or a
blueprint's fields parameter of `assembly.create` that sends `hasMany: false` or `on: "id"`, which only a join takes,
loses them (`relationship-option`): a relationship links one record by its id either way. `hasMany: true`, and any other
`on`, which may name a join's back-link (`on: "ingredients"`), keep the refusal (`hasMany: true` with the
link-collection hint, `manyToManyHintV1`). On a project target a new
collection named in lowercase snake_case, by `collection.create` `name` or the `collection` parameter of a blueprint
with a fields parameter, takes its camelCase name, and so does every reference to it, when each string of the write
equal to it stands where a collection is named (a create's name, a blueprint `collection` parameter, a field add's
`collection`, a relationship's or join's `collection`), the basis declares neither name, no string of the write is the
camelCase name, and no other new snake_case name reads as it (`collection-name`). Each is a KST_APPLICATION_WRITE_REWRITTEN
row (`{reason, message}`, the message printing Sent and Applied) after the caller's rows, and the planner's
`field-declared` and `enum-value-removed` rows follow the write's other rewrites (an entry's planner `rewrites`, which the invocation's
`rewrites` take, also on a preparation refused by type errors); every result of the write carries their notices as for
any rewrite. A routed write (a dirty draft, a program's single routed entry) and an `application-draft` take none.

A create's `jsx` placement names its parent by ComponentRef, a component's `decl:` id or an `application_read` element
address, and a `before` or `after` sibling by element address. The adapter (`resolveBatchPlacements`) replaces a `decl:`
id by the ComponentRef of the one basis module with that stem (none, two, a program target or an `assembly.update`
refuses KST_SOURCE_OPERATION_INAPPLICABLE), resolves each address against the basis roster and retains the node handles in the batch
(`ApplicationBatchV1.handles`); an address into a module an earlier entry of the batch changes refuses KST_SOURCE_REQUEST_INVALID there.

**One reading.** A batch refusal diagnostic may carry `repair.params.rewrite` (`{rule, sent, applied, text, members?}`,
project-service `application-write-rewrite.ts`), the one value the write meant, with `rule` from the closed reason set
(`APPLICATION_WRITE_REWRITE_REASONS_V1`, authoring-surface `application-write-rewrite.ts`). `prepareApplicationWrite` takes the first such diagnostic
whose `sent` occurs exactly once in the operations (deep-equal, member order aside; a literal fill also as its bare `value`,
as blueprint parameters take it; with `members` the one object holding all of `sent`'s members; a match inside a match
counted), replaces it with `applied` and plans the whole write again, so every validator runs on the rewritten write; up to
8 times. When the replanned write still refuses at the same site (the same code, `index` or `id`, and `field` or `slot`) in
the rewritten entry or in no named entry, or refuses an entry before it, the rewrite fixed nothing: the write refuses as
before it, with no notice. A rewrite of the value the last one applied joins it under the first rule, so the notice shows
the value the request sent. Each rewrite becomes a row `{reason, message}`: its rule and its notice text (a heading, by
default "Karst changed one value of this write", then `sent` and `applied`), rendered when it is taken. A rule joins the
set with the validator that emits it. A caller may pass rows of readings it took before planning (`seeded`); they come
first: the tool's `self-reference` rows, which cross to the coordinator as the request's `rewrites`, part of its
fingerprint; the collection write rewrites follow them, and the planner's `field-declared` and `enum-value-removed`
rows come after the write's other rewrites (Collection write rewrites, above). The `entry-order` row is read from the result's `origins` when the result is built, heading "Karst ran the
entries in the order … instead of …", with the order sent and the order run. Recipe expansion adds its
`many-to-many-side-pages` rows after the write's other rewrites and before the planner's (`expandApplicationRecipesV1`'s `rewrites`, [Catalog](catalog.md)),
sent the recipe entry and applied the side CRUDs then that entry. Each result of the write, a refusal too,
carries one KST_APPLICATION_WRITE_REWRITTEN notice per row, `entry-order` first, params
`{reason}`; the last notice of a rewritten value says what the status means (on a refusal or a draft, including one the
save refuses again, nothing was saved), and the `entry-order` notice, which changes no value, ends on a refusal only,
saying that nothing was saved and that Karst orders the resend again. The invocation records the rows
(`rewrites`, invocation format 17); a result never shows the param. The readings
([Catalog](catalog.md#filling)): a relationship's `{ equals: null }` in `filterPresets` is `{ exists: false }`; an
aggregate entry's `label`, `relationField`, `relationshipField` and `collection` are `header`, `parentField` and
`relatedCollection`, `field` is `relatedCollection` or `valueField` by what it names, `aggregate: "total"` with a `valueField`
is `sum`, a missing `orderField` of `latest` or `earliest` is the one number or date field of `relatedCollection` when it is a date, a missing
`parentField` is the one relationship of `relatedCollection` to the list's collection, and a
missing, empty, `_`-leading, field-named or repeated `key` (in a list with no two entries alike apart from their keys)
comes from `header`; a literal naming a field a field-path slot offers is that field's path; a CRUD's `pickerField` with no
component the project can make `picker` is left out; a child's slot sent at its parent goes into the one child holding it,
recorded or sent new at any depth, unless the update sends that child another value of the slot, a new key, another kind or
a clear on the path, or a sent list leaves it out; and an append whose `template` names one of its children's templates,
where one node holds the slot, goes to that node; an assembly update's `fields` that reorders the recorded fields
lists them in their recorded order, the new ones after (`field-order`); a recipe's collection parameter `{ref: n, part}` naming a part of entry n's CRUD create is `{ref: n}`, that create's collection (`part-collection`); and a recipe's RecordDetail `instance` parameter `{ref: n}` naming its own entry, when one saved record page of its collection exists and no other entry of the write creates one, is that page's id (`self-reference`). Routed requests do not retry.

The result is the mutation envelope plus `entries`, one per request entry: `index`, `outcome` (`changed`, `unchanged`
or `refused`) and, where they apply, `created`, `renamed`, `area` and `rule` (from the saved projection for a member
entry's target or an `area` create's root; a copied tag's from the write itself), `collection`, `instance`, `assembly`,
`removal`, `dropped`, `merged` (each diverged instance an update merged: `{id, members, kept}`), `expanded`, `moved`, `unlinked` (the full paths of the entry's new static pages no navigation
links) with `unlinkedReason` (each path's reason and the modules that hold it, [Catalog](catalog.md#filling)) and
`unrendered` (`true` on an `instance.create` with an `existing-module` placement whose component no JSX tag or value
reference in that module names after the batch; advisory, nothing is refused, and the result's [KST_INSTANCE_UNRENDERED](diagnostics.md#created-component-nothing-renders) prints the write that shows it), `related` (a `CRUD` `assembly.create`'s related list per relationship field: the record detail instance it was appended to, or why it was
skipped, [Catalog](catalog.md#assemblies)) and `places` (a `collection.field.add`'s every place: `written` (with `merged: true` on an instance with hand edits), `follows`, `overridden`, or `skipped` and why, with the `update` that writes a skipped list or badges slot when one exists) and, on a host's `assembly.update` with `replan`, `replanned` (each present part it names, `written`, `removed` or `blocked` with the hand-edit refusal as `repair`) and, on a host's `instance.update` with `conflicts: "skip"` that changed nothing because it could not keep the instance's hand edits, `blocked` (the hand-edit refusal's `code` and `message`); and `areaDiagnostics`: the saved revision's area problems that name a
node, area or module path one of the batch's area or member entries touched (`applicationWriteResultV1`). A batch with no such entry, or a saved projection that cannot be read, reports none; the save stands.

A changed template or blueprint create also reports `covered` (slots covered, batch verified trusted); an
`instance.create`, `name` (the component to render) and `declared` (children placed separately, each `{slot, name, key}`, `key` the child key an `instance.update` of that child names); an `assembly.create`,
both per created part in `assembly.parts`, `{state: "borrowed", collection}` per borrowed one. `skippedChecks` heads a
project batch that created or kept NF.

**Routed entries.** A tool request of exactly one entry of kind `instance.{create,update,remove,detach}` or
`assembly.{create,update,remove,detach}`, holding no `area`, is routed when the target is a program, the draft is dirty,
the turn is draft-only, the entry holds `changes.repair`, or the kind is a detach; anything else runs as a batch, so a
clean-draft project create, normal update or remove stays a batch (`applicationWriteRouteV1`,
`application-write-route.ts`). `repair` and detach are accepted only alone and only from the tool: `routable`, an owner
option and a coordinator field that only the tool and its host set, admits them, and any other request holding one
refuses KST_SOURCE_REQUEST_INVALID, a recipe's entries and Helm's `write` among them; a detach beside other entries
refuses naming the request of that entry alone, as given (`operations[0], an assembly.detach, must be its request's only
operation. Send {"operations":[...]}, and the other operations in another application_write.`), and a lone detach or `app.update` from another caller says it runs only from the tool. Helm's `write` never routes. The coordinator
rewrites a routed request, after its basis refusals, into its `fill-template` or
`catalog-{instance,assembly}-{update,remove,detach}` request, which keeps that operation's draft rule ([Working
drafts](#working-drafts)). The fingerprint stays on the `application-write` form, so a replay returns the stored result.

**App settings.** `app.update {name?, description?, tagline?, footer?, navLayout?, theme?}` (`app-settings.ts`) is accepted once per request, alone (only from the tool, like a detach) or beside other entries in their batch; a field left out stays and `null` removes it. Text and `navLayout` become a `field: "<JSON string>"` property of the exported `app` in `src/app-config.ts`. `theme {preset?, colors?, darkColors?, fonts?, radius?, mode?}` edits the app stylesheet through `app-stylesheet.ts`, the module Helm's Appearance rows also edit it with. `preset` (a `CATALOG_THEMES` id, or `null` for the catalog theme) is the one `@import "karst/catalog/themes/<id>.css";` directly after the catalog theme import, replacing any other preset import; the other settings, declared after it, win over the preset and stay when it changes. The others become declarations: each color (`APP_THEME_COLOR_TOKENS_V1`; hex, or a color function whose components have the kinds their positions take) as `--<token>` in `:where(:root):not(.dark)` or `:where(:root).dark`, which weigh what `:root` and the catalog's `.dark` weigh and apply on the root only, and `--font-sans`, `--font-heading` (with a layered `h1`-`h6` rule), `--radius` (`0` written `0px`) and `--karst-color-mode` in `:root`. A value outside a field's closed form refuses KST_SOURCE_REQUEST_INVALID `request-shape` naming the form in `expected` (`ownAppUpdateV1`). Alone, after the batch's basis refusals (`dryRun` and the streaming prefix refuse `unsupported-operation`), the coordinator rewrites it into one Source Edit of the changed files (`appSettingsEditV1`, `app-settings-write.ts`), saved as any source edit. In a batch the planner computes that edit at the basis, replaces the config's `app` declaration by NF `declaration.replace` (NF prints it in its own format) and puts the stylesheet text in the candidate, so the batch saves one revision or nothing; its entry reports `changed` without `app`, and its contrast pairs (`lowContrast` on the kept outcome) become the saved result's notes. Comments inside the `app` declaration, which an NF operand cannot carry, refuse `unsupported-operation` (send it alone). A second `app.update`, or another entry's edit of `src/app-config.ts` other than a tag, a new declaration or an import, refuses KST_BATCH_CONFLICT `app-settings`; removing the declaration refuses `removed-target`. Each setting has one place, edited in place, and no other byte changes, so a repeat is `unchanged` and hand edits stay; a setting that a later rule of the same mode also declares moves to a rule at the end, so the value written is the value shown, and one a root rule outweighs (`!important`, `html.dark`) refuses. An uneditable `src/app-config.ts` (missing, no object literal, a spread, method or shorthand field), an outweighed setting or a stylesheet the scanner cannot read refuses KST_APP_SETTINGS_UNEDITABLE, and a theme without one app stylesheet KST_APP_STYLESHEET_NOT_UNIQUE.

`navLayout` (`APP_NAV_LAYOUTS_V1`: `sidebar`, `header`, `header-sidebar`) is where the catalog's `AppNav` puts the
navigation when its instance sets no `layout` ([Catalog](catalog.md)).

The edit reads `src/app-config.ts` through the basis NF (`app-settings-write.ts`): the spans normalization issued locate `app`'s object literal (through `as`), its members and the comments inside its statement; the punctuation and layout between them are read from the text, and each write moves those ranges, so the config is never parsed again. An `app` exported by an export list is edited as well, and a parenthesized value is replaced inside its parentheses.

Every lone `app.update` result the coordinator holds carries the app's settings as `entries[0].app` (`readAppSettingsV1`, `AppSettingsReadV1`): those the edit leaves in the working draft once it is computed, else the basis's; a committed result rebuilt after a restart carries no routed fields. `config` holds the four text fields and `navLayout` (a string literal cut at the field's maximum, 64 for `navLayout`, `{expression}` for other code cut at 80, `{uneditable: "form"}` for a method or shorthand, `null` when absent) or `{uneditable: "missing" | "form", path}`; `theme` holds `{path, preset, mode, colors, darkColors, fonts, radius}` of the one app stylesheet (values cut at 64) or `{uneditable: "none" | "several" | "form", paths}`. The project facts carry the same block at the accepted head, read from its accepted NF. A saved edit is checked for contrast (`app-theme-contrast.ts`): each of the pairs background, card, primary, secondary, accent, destructive, sidebar, sidebar-primary and sidebar-accent with its `-foreground`, popover with `popover-foreground`, `muted-foreground` on background (page subtitles) and on `muted` (the Tabs list), and `foreground` and `muted-foreground` on `card` and on `popover` (page text that catalog parts and Helm draw on those surfaces, such as the outline Button and a card description), in the resulting theme (the preset's colors, `theme-palettes.gen.ts`, with the stylesheet's overrides over them), that holds one of the app's own colors in that mode and whose color the edit changed, or any such pair when it changed the preset, and falls under WCAG 4.5:1 adds a KST_APP_THEME_LOW_CONTRAST notice `{mode, background, foreground, ratio, move}` to a `saved` result, whose message names the pair (`muted-foreground text on card`) and the color to change: for page text on `card` or `popover`, `move: background` (move the surface nearer `background`) when the app sets the surface and the text reads on `background` in that mode, else `move: foreground` (move the text further from the surface); every other pair moves its `foreground`; a translucent color is drawn over the mode's background in encoded sRGB, a value the check cannot read skips its pair, and only the two app color rules count, so a hand-written later rule that shadows them is not seen. The invocation carries both as `app` (invocation format 28).

On a program only a routable request runs: the tool refuses any other, after owning it, KST_SOURCE_REQUEST_INVALID `unsupported-operation` naming its entry (`applicationProgramRefusalV1`). The coordinator cannot, because a host program batch takes updates and `nf-edit` entries; an NF node operation names its nodes by address, which a program has none of, so on a program it refuses `unsupported-operation`, its message pointing at `source_edit`. That refusal and a routed not-found refusal (KST_TEMPLATE_INSTANCE_NOT_FOUND, KST_ASSEMBLY_RECORD_MISSING) name `target: {kind: "project"}` when the conversation has that target (`SourceTargetScopeV1.projectTarget`), since `application_read` returns project ids in a program chat where an omitted write target is the program.

The invocation and its results keep the entry's kind as `routed` (a routed kind or `app.update`, `ApplicationRoutedMarkerV1`), and `application_write` and `recover_write` serve one form of them: `entries[0]` holds `index`, `outcome` (`changed`, `drafted`, `unchanged` or `refused`, from the status) and the entry's fields, which leave the top of the result. `skippedChecks` stays at the top; `confirmation-required` and `uncertain` carry no entries.

| Kind | Fields |
|---|---|
| `instance.create` | `instance: {id}`, `name`, `declared`, `covered`, `link`, `unrendered` |
| `assembly.create` | `assembly: {id, path, blueprint, params}`, `parts` (an array, one row per part), `covered`; a project `CRUD` create with relationship fields also `related`, each `skipped` `draft` |
| `instance.update` | `instance: {id}` |
| `assembly.update` | `assembly: {id}`, `dropped` |
| `*.remove` | `instance: {id}` or `assembly: {id}`, `removal` |
| `*.detach` | `instance: {id}`, `assembly: {id, part?}`, or both when an instance detaches from its assembly |

Over the bound a routed result keeps only `index`, `outcome` and the entry's id; `omitted` names the rest.

A project repair that saves directly and a create on a program relay `confirmation`, and the repair takes `metadata`.
A routed entry that joins a draft merges `metadata` into the draft's pending metadata; a create ignores `confirmation`,
and a rebind, remove or detach holding it refuses KST_SOURCE_REQUEST_INVALID naming `accept_draft`, which takes it.

`moved: {address}` names a changed `jsx.move`'s element at the saved revision, in the destination's module. The batch
entry keeps the moved node's final handle (module, content id, occurrence) with its outcome; when the save settles,
the handle is resolved against the saved snapshot's roster. When no element row matches, `moved` is left out. The
result is stored with the invocation, so a retry or a recovery returns the same `moved`. `application_write` serves
the address as a handle string, as `application_read` serves addresses.

**`dryRun: true`** meets `admitDryRun`, runs a batch to where the write would save (`dryRunApplicationWrite`),
releases the plan and returns `outcome` (`previewed`, `unchanged`, `refused`) with the write's `entries`, `modules`,
`skippedChecks` and diagnostics. It reads and records no invocation, so the same id can still write. `previewed` adds
`confirmation`: `{required: true, reasons}` with the plan's policy reasons, else `{required: false}`, as under a
matching `confirmation`. A stale one adds the write's KST_CONFIRMATION_STALE, and one with nothing to approve refuses it. A save can
still ask about existing rows or renames. `previewed` omits `areaDiagnostics` and the `area`, `rule` and `moved` read
from the saved projection; a copied tag's `area` and `rule` are reported. A routed request refuses KST_SOURCE_REQUEST_INVALID
(`field: dryRun`) before its rewrite, so a program target always refuses. A dry run can store an ecosystem candidate.

**Streamed previews.** `createApplicationWriteIntentDecoderV1` yields a prefix as each entry closes: what closed so far,
as the tool owns it, without `metadata`. The newest prefix prepares as the write would, in the target's queue, at the
basis of the call's first prepared prefix, `draftOnly` in a draft-only turn; it saves nothing. Its save is the call
session's last step ([Executing previews](#source-targets-and-previews)); each `application_write` preparation continues
the call's last when appendable ([Catalog](catalog.md#catalog-operations)). A prefix refused for an entry
(KST_SOURCE_TARGET_STALE with an entry `index`, a stale node address, included) is skipped, paint kept; one [refused
only by type errors](preparation-and-admission.md#incremental-derivation) with a `preview` paints, or holds and asks, as
a prepared one. A whole-call refusal (KST_SOURCE_REQUEST_INVALID `unsupported-operation` on `target` or a one-entry
prefix; KST_DRAFT_TURN_WRITE_REFUSED; KST_WORKING_DRAFT_PENDING), KST_SOURCE_TARGET_STALE naming no entry, a prefix no
longer current and a fault (logged) end the preview. A prefix whose save would ask holds and asks ([Executing
previews](#source-targets-and-previews)). A lone refactor's one-entry prefix paints until the call settles.

**Areas.** An area exists when an `@area <slug>` JSDoc tag or an `@area-record {json}` block names its slug. The record
has `slug`, `name?` (default from the slug: `customer-orders` → "Customer orders"), `description?` and `parent?`. A tag
attached to a declaration tags it; a detached tag, or one attached to an import, export list, expression, catalog marker
or multi-declarator statement, sets the module default. Membership rules (`APPLICATION_MEMBERSHIP_RULES_V1`), first
match wins: `tag`, `assembly`, `module-default`, then the inferred `co-location`, `data-affinity` and `use-closure` (a
fixpoint); a route takes `renders` when everything it renders is assigned. Area problems are KST_AREA_INCONSISTENT diagnostics with a
closed reason: `near-duplicate-slug`, `unknown-parent`, `parent-cycle`, `conflicting-module-default`,
`conflicting-tags`, `malformed-record`, `invalid-slug`, `duplicate-record`, `member-tag`.

**Recipes.** `recipe.expand {recipe, params}` expands a library recipe (`LibraryRecipeRecordV1`, generated into
`recipes.gen.ts` from `packages/catalog/src/recipes/`) into ordinary entries: `instance.create`, `assembly.create` and
appending `instance.update`, with an `area.create` first when the recipe creates its area. The library holds `Comments`,
`LinkedRecords`, `ManyToMany` and `TaskArea`. `template_read {template: {recipe}, params?}` serves parameter candidates and, with
params, the expanded entries and keys. The generator refuses malformed recipes at build time; `--check` fails on drift.

**Helm projection routes.** The Structure tab ([Helm](helm.md)) posts JSON of at most 64 KiB to seven routes under
`/__karst/application/` (`application-projection-routes.ts`, its port `application-projection-port.ts`,
`packages/helm/src/projection-protocol.ts`): `read` (`application_read` arguments, answered with its pages and cursors), `graph` (the whole graph and every area diagnostic, uncut), `write`, `element`,
`catalog`, `check` and `rebase`. Reads and checks peek at the accepted head under the attachment key `helm-projection`;
none moves a conversation's draft basis. Failures are 400, 413 or 415 for shape; 409 for a refusal or a coded user error
(the writer could not be held); 500 for an uncoded failure and when every diagnostic of a refusal other than a write's
is a system fault. A write's `refused` is definite whatever its fault (nothing saved, a resend answers the same), so it
is 409 and Helm stops. An `uncertain` write carries KST_PROGRAM_SAVE_UNSETTLED, a system fault, so it is 500 and Helm resends it. Every
route is 404 where no projection is served.

**`write`.** The body is `{requestId, basis, operations, confirmation?}` with the basis a projection
read returned. It admits `member.tag`, `member.move`, `area.update`, `jsx.property.set`,
`jsx.property.remove`, `jsx.content.set`, `jsx.move`, `instance.create`, `instance.update`,
`assembly.create`, `assembly.update` and `recipe.expand` (`APPLICATION_PROJECTION_WRITE_KINDS_V1`);
any other kind refuses KST_SOURCE_REQUEST_INVALID `request-shape` naming it and its entry. Removals stay out.
These kinds never draft, so the `helm-projection` draft stays clean and KST_WORKING_DRAFT_PENDING cannot fire.
Writes run one at a time, each under a writer hold keyed `helm-projection`, as a chat turn holds it.

- **Recovery order.** The invocation id is `ati1_b3:` BLAKE3 of `helm-projection-write-v1\0` plus `requestId`
  (`helmProjectionInvocationIdV1`), and the retry binding hashes the owned body. A `requestId` that already has an
  outcome returns it first, whatever holds the writer and before the runtime's save guards (historical mode) run, which
  only a new request meets. The same `requestId` under another body is a system fault (500). After a restart the
  outcome of a save is history's (`saved` with empty `entries`); a request with none runs as new, under the hold only.
- **Agent-turn lock.** `ConversationWriterHolds.beginUnlessOthersHold` enters the hold only when no other conversation
  holds the writer, serialized with every begin and end. When one does, a new request refuses KST_HELM_EDIT_DURING_AGENT_TURN
  `wait-for-agent-turn` (409) and saves nothing. A service conversation's turn or generation run is such a hold; a
  terminal attachment (`karst agent`) holds the writer for its whole attachment and does not lock, so its edits and
  Helm's meet as a stale basis (KST_SOURCE_TARGET_STALE). A turn that begins while a write is saving is not blocked. A change of the
  other holds raises the activity event `agent-editing {editing}`, and the browser history status carries `agentEditing`
  ([Accepted history](accepted-history.md#restore-and-historical-mode)).
- **Outcomes.** `saved` and `unchanged` (200, no revision), `refused`, `uncertain` and `confirmation-required`. A
  `confirmation-required` reply is not a fault: it is a 200 carrying the whole `confirmation` (`reasons`, `misfits`,
  `renameQuestions`, `assessmentId`, `operationId`) and nothing is saved. A reasons-only confirmation is answered by
  sending the write again with `confirmation: {assessmentId, reasons}` and a fresh `requestId`; misfits and rename
  questions are settled through the `confirm_operation` command by `operationId`, as Helm's tool rows do.

**`element`.** `{address}` (an element site address a projection read listed, in object or handle spelling) returns the
element's facts at the accepted head, with their `basis` (`ApplicationElementFactsV1`): `tag` (`intrinsic`, `catalog`,
`project` or `unknown`), `attributes` in source order (a string, number or boolean literal carries its value; any other
value is `expression`, whose source is not served; `spreadAfter` says a later spread may override it), `spread`,
`content` (`none`, `text` or `other`), `holder` (`element` or `fragment` with the parent's address, or `other`),
`repeating`, `writable`, `executor`, `renderScope` (`once`, `repeated` by `loop` or `uses`, or `unknown` with a reason),
and for a `project` or `unknown` tag naming a module-level function declaration its
`definition {path, name, signature}`. Two facts come from beyond the classifier's: `instance`, the template instance
that owns the element's module declaration, and `mount`, the template instance the element (or the innermost element
around it) references by its tag, found by the rule of the KST_EDIT_INSIDE_TEMPLATE_INSTANCE `reference` guard. With
either, node edits of the element refuse KST_EDIT_INSIDE_TEMPLATE_INSTANCE and the instance's slots change it. An
address of another roster refuses KST_SOURCE_TARGET_STALE; a fragment's address KST_SOURCE_OPERATION_INAPPLICABLE
`jsx-form`; one naming no element KST_SOURCE_REQUEST_INVALID.

The element's `slots` are the literals a local preview may replace ([Execution](execution.md#previews)), each `{target,
kind, moduleId, unitId, path}` (`LocalLiteralSlotV1`, `nf-core/src/local-literal-candidate.ts`): `target` an attribute
by `name` or the `text`; `kind` `string`, `number`, `boolean` or `text`; `moduleId` and `unitId` the unit the served
release issued for the element's module; `path` the child-slot path from the module NF root to the literal node. There
is one per attribute whose value is a string, number or boolean literal, and one for a sole text child (content `text`);
an element with a spread has none. Slots are offered only when the active release serves the reply's basis with the
latest selection (`servedUnit`, `served-release.ts`) and issued a unit for the module whose `moduleId` equals
the source module's NF root id. A compiled module or one the release did not issue has no unit, and an inline-server or
file-routes module's unit is a rewritten view, so none carry slots. The facts do not check query and action rows: they
name router server declarations and calls, which hold no JSX literal. The builder (`localLiteralCandidateV1`) writes the
leaf the save writes and refuses a slot or value that leaf cannot take.

**`catalog`.** `{query}` serves the host's catalog reads at the accepted head, each reply carrying one `basis`: `list`
(templates, blueprints and the library recipes, with the diagnostics for templates left out), `read` (`template`,
`fills?`: slots with candidates and `waitingFor` under partial fills), `read-blueprint` (`blueprint`, `params?`:
parameters and parts, each part's root template and how a create places it: `route`, `module` or `component`, the last
taking a placement in `assembly.create`), `read-recipe` (`recipe`, `params?`; with params the expanded entries and keys)
and `instance` or `assembly` by `id` (at most 128 characters). A listed template carries the ids of the slots a create
must fill (`requiredSlots`; a `read` serves its slots) and the `instance.create` placements it admits, by the
filler's rules: a page template only `route` (a layout page a route placement with only `path`), a collection preset
only `new-module`, a component also `route` and `jsx`, any other `new-module` and `existing-module`. A family part admits none; `partOf` names each family template and the slot that takes it. Element
and catalog replies are served whole, with no cursor and no size bound: they answer the browser, not the model, so the
MCP result bound of 65,536 bytes (`jsonDomainMcpResultV1`) of `template_read` and `template_search` does not apply.

**`check`.** `{basis, operation}` takes one `jsx.move` entry as `write` takes it and answers
whether the executor and the host guards accept it at `basis`: `ok` (200, with the basis) or the
refusal the write would give (409, with the current basis). A basis that is not the accepted head
refuses KST_SOURCE_TARGET_STALE `expected-hash` before a catalog session opens; an address the head's roster does
not hold refuses KST_SOURCE_TARGET_STALE `unknown-roster`; another kind refuses KST_SOURCE_REQUEST_INVALID `request-shape` at
`operation.kind`. The entry is grouped into the `nf-edit` the write would plan and run once through
the session's `check`, with no preparation or type check, so a save can still refuse. A check saves
nothing, takes no writer hold and does not wait for an agent turn: its verdict is bound to the basis.

**`rebase`.** `{to, addresses}` maps 1 to 64 site addresses read at one accepted revision (one `rosterId`, else
KST_SOURCE_REQUEST_INVALID) to the later accepted revision `to` (a project basis a read returned) through each accepted revision's
retained correspondence index, walked backwards by the runtime's attachment rebaser (`attachment-correspondence.ts`)
with no step bound. The reply keeps request order and answers each address alone: `preserve` with its one address at
`to`, only when every link preserved it; `break` (one site, but a link changed its identity); `remove`; `missing` (no
row); `ambiguous` (more than one row: paths that converge on one site from different sites stay separate rows, and so
does a site beside a removed path; identical rows of one site in one link are one path); `disconnected` with
`not-ancestor`, `history-absent` or `chain-mismatch` (the history cannot be walked, or `to` or the roster is not
accepted history); `unavailable` (the history could not be read now). A site is never mapped to a nearby one. Attachment
requalification pairs through `break` rows; the route does not.

### Database and dependency tools

`cleanup_database {cleanupId}`, `data_remove {collection, where}` and `data_update {collection,
where, data}` (`data` one object; neither data tool takes `id`) request one hold, or write at once, and return
`DatabaseCleanupResultV1` (`database-cleanup-contract.ts`): `revision: 1`, `outcome`
(`confirmation-required`, `waiting`, `completed`, `declined`, `stale`, `not-eligible`, `refused`, `unknown`),
`operationId`, `preview`, `diagnostics`, `reply` (text the person typed instead of answering), `notices` (coded
notices on what the request read or matched), and `matched: 0` on a
`completed` data tool whose `where` matched no row (no hold, no `operationId` or `preview`). In a conversation
with a question host and a tool-call id, a data tool's `confirmation-required` keeps the call open on a `row-hold`
question in its tool row ([Helm](helm.md#typing-into-a-question)) and returns the person's outcome: the confirmation's,
`declined`, or `declined` with `reply`; Stop declines the hold and ends the call. Starting the project declines any
hold a chat call waited on and that is still unanswered; a hold no chat call waited on (a terminal attachment's, which
gets `confirmation-required` at once) stays confirmable with `karst confirm`. A lost confirmation reply returns
`unknown`, and the card stays to settle it. The surface checks only a data tool's JSON shape (KST_PROJECT_CHANGE_INVALID); what the tool runs and refuses is [Data](data.md#collections-and-writes)'s. The other
data tools (`data-tools-contract.ts`) return `refused` with `diagnostics`, or:

- `data_find {collection, where?, sort?, limit?, offset?, select?, wholeCells?}`: `fetched` with
  `rowCount` (every match), `rows`, `nextOffset`, `omittedFields`, `cutCells`. Fetched `count`,
  `values`, `rows`: `data_count`, `data_distinct {field}`, `data_aggregate {measures, groupBy?}`.
- `data_schema {collection?}`: `described`, the saved collections or one's `fields` as `{key, type,
  required, unique, default?, enumValues?, multiple?, target?, relation?, stampWhen?}` (`stampWhen` is `"create"` or `{field: value}`; `multiple: true` on an enum holding a set, which `data` writes as an array); `key` is what the other tools take.
- `data_create {collection, data}` (1 to 500 rows, at most 2,097,152 bytes of JSON): `created` with
  `ids` in input order and `notices` when a relation name was read as its stored key
  ([Data](data.md#collections-and-writes)), or `uncertain` (KST_DATA_CREATE_OUTCOME_UNKNOWN); a `refused` or
  `uncertain` create carries the same `notices`, and a `data_update` result on whatever outcome it reaches. With
  `_meta` `io.karst/replay-row-ids` (CallTool, above) it writes those ids in place of minting; a count other than
  the rows' refuses with nothing written. The arguments never carry ids.

Declared renames on agent saves: `fieldRenames [{entity, from, to}]` and `entityRenames [{from, to}]` on `apply_patch`
and `accept_draft`. Rename answers ride `accept_draft {renames}`, `restore_revision`'s confirmation and the person's
`confirm` or `answer_preview`, misfit choices only the person's. Holds, their confirmation and cleanup, and what a
rename, an answer and a misfit mean and when each is asked, are [Data](data.md#shape-transitions-and-cleanup)'s.

`dependency_add {name, range?, dev?}`, `dependency_remove {name}` and `dependency_update {name?,
range?}` (a range needs a name) run the dependency transaction ([Project](project.md)) and return
`DependencyChangeResultV2`: outcome `accepted`, `unchanged`, `confirmation-required`, `refused`,
`declined`, `superseded` or `held`, with the change id, origin, dependency identity, accepted revision, new packages,
`changed` (an accepted change's direct packages whose locked version moved, `{name, from, to}`), warnings and diagnostics (KST_DEPENDENCY_CHANGE_ADMISSION_FAILED admission refused, KST_DEPENDENCY_CHANGE_NOT_APPROVED not
approved, KST_DEPENDENCY_REQUEST_INVALID cannot run). KST_DEPENDENCY_REQUEST_INVALID's reasons are closed (`DependencyRequestRefusalReason`):
`release-package` (`karst`, `solid-js`, `@solidjs/router`, `@solidjs/signals`, `@solidjs/web`
and `drizzle-orm`), `not-declared` (a remove or named update of a package `package.json` does not
declare), `no-dependencies` (an unnamed update with no project dependency) and `unavailable` (the
session runs no dependency transaction). A name follows npm's rule (optional `@scope/`, lowercase
URL-safe characters, at most 214); a range is at most 256 characters of
`[0-9A-Za-z.*^~<>=|\- +x]` with no outer whitespace (`dependency-change-contract.ts`).

`reprint {paths?, metadata?}` (1–64 paths) prints the named module files, or every module, with `printProject` over the
accepted normalized project and saves the files whose bytes change as one revision (`project-reprint.ts`): `accepted`,
`unchanged`, `confirmation-required`, `refused`, `stale`, `held` or `reconciling` (`reprint-contract.ts`). Comments are
kept; a comment the printer cannot place refuses the call (KST_COMMENT_PLACEMENT_UNSUPPORTED). Stylesheets and assets
are never changed. A path that names no module, or a print that would change more than 64 files, refuses
KST_PROJECT_CHANGE_INVALID. An `unchanged` reprint writes no revision. `karst reprint` submits the changed paths in
chunks of 64, each its own revision.

### Attachment save

`attachment_save {attachment, path}` (`ATTACHMENT_SAVE_TOOL_SPEC_V1`, served by `attachmentSaveToolV1` in
`attachment-save.ts` through `ConversationGrantPortsV1.saveAttachment`) saves one attachment the user sent in the
calling chat, named by the id its `<karst-attachments>` block lists, to an asset path as one revision through the
runtime's `saveProjectAsset` ([Project](project.md#source-modes)). The bytes are the attachment as sent, an image
block's decoded bytes or a file's text as UTF-8, read by `HelmSessionSet.attachmentBytes` from the session file of the
conversation whose child holds the calling agent attachment ([Helm: Transport](helm.md#transport)); another chat's ids
never resolve. The path is checked before the attachment or the accepted head's assets are read
(`attachmentSavePathRefusalV1`; on a path refusal the assets are read only to drop a taken `suggestedPath`, and the
suggestion is dropped also when they do not read), and the bytes against the accepted head's assets before the save (`attachmentSaveBytesRefusalV1`). Each
refusal is KST_ATTACHMENT_SAVE_REFUSED with a closed `reason`, and nothing is saved or recorded:

- `outside-roots`: not a file under `public/` or `src/`, or an empty, `.` or `..` segment, or a backslash.
- `reserved-path` (`reserved`): a `public/` file whose URL the host owns (`reservedHostPathV1`, so `public/health`),
  and every file under `public/assets/`, where Karst publishes its own files (`catalog.json`, `routes.json`); a folder
  save admits those paths and leaves an exact collision to the publication build.
- `source-file`: `.ts`, `.tsx` or `.css`, the source tools' files; the message names `source_edit`.
- `suffix`: no roster type at the path (`projectAssetMimeForPathV2`; under `src/` only `.png`, `.jpg`, `.jpeg`,
  `.woff` and `.woff2`).
- `public-path` (`suggestedPath` when lower-casing fixes it and the accepted head holds no file there): a name under
  `public/` that `isHostAssetPathV1` refuses.
- `unknown-attachment`: no attachment of the chat, or two different ones, has the id. `no-conversation`: no child
  holds the calling attachment, or its Pi has no conversation yet. A message whose image blocks differ in number from
  its listing refuses KST_HELM_ATTACHMENT_UNREADABLE `count-mismatch` instead.
- `bytes-mismatch` (`expected`: `.png`, `.jpg` or `text`): the bytes are not the path's type (`projectAssetMimeOfV2`).
  `too-large`, `asset-count`, `asset-bytes`: past `PROJECT_ASSET_LIMITS_V2`, the replaced path's asset not counted.

A save that passes meets the gate's admission unchanged. Its result is the project target's (`saved`; `unchanged` for
the accepted bytes; the draft's or the gate's refusal) with `path`, and a `saved` result that replaced other bytes
under `public/` carries `reload`: the release has no piece for a `public/` file, so an open page shows the new one only
after it reloads. An attached `.svg` or `.xml` text file saved under `public/` is served on the app's origin as
`image/svg+xml` or `application/xml` and can run script when opened directly, as the same file saved from a folder can.

### Guidance and the prompt

Guidance topics are Markdown under `packages/authoring-surface/guidance/`, listed in `HAND_WRITTEN` and each at
most 30 KB (`lint-doc-mass.mjs`). `scripts/gen-guidance.mjs` bundles them into `guidance.gen.ts`, expanding the
profile-generated member lists between `<!-- profile:begin … -->` markers from `registry/profile.ts`. A topic may
declare servability (frontmatter `requires`/`unless`, a `<!-- capability: … -->` section marker or a
`capability:begin`/`end` passage); declarations are stripped from the served text. The bundle version is BLAKE3 of
the sorted served texts. The `catalog` topic is composed once at startup from `solidCatalogKnowledge`
(`catalog-serving.ts`) under the same posture ([Catalog: Knowledge](catalog.md#knowledge)).

**Deployment posture.** What the agent is taught is a projection of one deployment posture (`FeatureFlags`,
`app-host/src/feature-flags.ts`): `authEnabled` and `storageEnabled` (default off) and `authSignup` (`open` or
`invite`, default `invite`). A servability requirement is a predicate over the posture in the closed grammar `flag`,
`equals`, `not`, `and`, `or` (`CapabilityRequirement`, generated into `guidance.gen.ts`). A diagnostic registry row's
`requires` gates its row the same way. `projectionFor(posture)` (`serving.ts`) composes the served topics, sections,
passages and registry rows once; `projectionFor(undefined)` composes the closed, all-off projection.
`preCapabilityProjection()` is the unfiltered projection, which withholds nothing; `explain` (offline inspection) and
`coreAuthoringToolSpecsV1` without a projection use it. The project service composes it once at start from
`localProjectDeployment` (`project-service/src/local-deployment.ts`): storage on, and with auth enabled,
`authEnabled` and the configured `authSignup`; with auth disabled, auth off and signup `invite`
(`LOCAL_PROJECT_DEPLOYMENT`). The generated typings follow the same projection: the checker's dialect declarations
(`emitProjectDialectDts`, `nf-transform/src/dts.ts`) and the collection typings of `karst-env.d.ts`
(`generateProjectCollectionTypings`) declare `BlobValue`, `StorageCapability`, the `karst/storage` module and the
collections' `blob` capability only when the projection serves the `storage` topic, or when no projection is given
(the pre-capability surface). **Instruction set guidance:** `prompts/variants/<id>/guidance/<topic>.md` replaces, removes or inserts `## ` sections of an existing topic (format: `prompts/README.md`); a variant adds no topic and cannot change `catalog`. `gen-guidance.mjs` merges and checks the changes like the default corpus and emits `INSTRUCTION_SET_GUIDANCE`, per combination of options `{version, topics, contract}`, its options' changes applied in id order, the version BLAKE3 of its served texts; every combination whose options change no guidance shares the one `DEFAULT_GUIDANCE_SET` object, so object identity is guidance identity. Two options that combine and change one `## ` section refuse at generation. A set whose topics hold a `photo-tools` run also has `photoTools`, its guidance for a conversation with the photo tools ([Photo search](project.md#photo-search)). `projectionFor(posture, guidance)` composes a set's projection, which carries the set's `version` into every answer; `withGuidanceSet` recomposes one for another set with the same posture, roster and catalog. The composition material's `guidanceServingFor(set, ownerUserId)` is the startup pair for the default corpus, else is composed on first use by `guidanceFor` (the catalog serving's `forGuidance`: the set's generated adapter plus the same catalog adapter, required beside a composed `guidanceServing`) and held for the project's life; an attach composes nothing. The bound surface and Helm's context selection serve the project's set. When a conversation's set (`composedPrompt.instructionSet`) has other guidance than the bound surface's, `compileConversationGrant` answers its `get_guidance` from that set's serving and gives its `bash` calls that serving as the context's in-process `guidance`, which the `/guidance` mount uses instead of the surface's; the owned working-draft context drops it.

- `get_guidance {topic, section?}` returns `{revision: 1, outcome: "served", value: {text, version,
  posture?}}`. A section also resolves by case, after a group heading (`State: Effects`), or from `component/x` to `family/x`. An unknown topic or section refuses KST_GUIDANCE_TOPIC_NOT_FOUND (`{revision: 1, outcome:
  "refused", diagnostics}`); its repair lists the available topics or sections (past 20, the catalog's 5 sharing most
  non-namespace words, the message naming its directory read); an unknown topic's adds `taughtBy` if one topic names it. While accounts are off, a miss whose topic or section names auth, authentication, authorization, sign-in, sign-up, login, password, OAuth or accounts adds `hidden: "auth"` and a sentence that topic auth exists and needs `auth.enabled` set by the user.
- `explain_diagnostic {code}` returns the served registry row (with `fix` and `retry` when the row has
  them) and `agentAction` (`stop-for-review` for a system fault without `retry`). An unserved
  or unknown code refuses KST_GUIDANCE_TOPIC_NOT_FOUND, its repair offering no roster (`available: []`).

`composeAgentPrompt` (`agent-prompt-compiler.ts`) builds the composed prompt once per project, on the first read of the
startup composition's `composedPrompt` or `manifest` (the warm item `agent-prompt`, else the first attachment bind),
after the start's duplicate-tool refusal; `compileAgentPrompt` renders it per grant from the snapshot captured at
attach. Each section is `<file>:<section>` of the instruction set. In order: `core`; a program role's `program`;
`guidance` (with `get_guidance`); `project:facts`, `project:styling`; `outcomes` (with the source-target surface); one
`protocols:<id>` per protocol; `project:inline-source` (at most 5 files and 4,096 bytes, all or none); `project:posture`
(posture, accounts); `conversation:unavailable-tools`; `conversation:application-instructions`. Within one place a
file's sections keep file order (`PROMPT_SECTION_ORDER`) and a variant's insert its anchor's place; a section the set
lacks, or whose paragraphs all drop, is omitted. Sections are one blank line apart. Each place but `core`, `program` and
`conversation:unavailable-tools` opens with a `##` heading, as does each `program` section after `binding` but
`attached`, which continues the one before it. The prompt lists no tools.

Every sentence of the prompt, of each tool description and of each input field description is authored in
`packages/authoring-surface/prompts/*.md` (mapped in its README) and compiled by `scripts/gen-prompt-fragments.mjs` into
`prompt-fragments.gen.ts` (with `TOOL_GROUPS`), which CI checks. Conditions select paragraphs by role, roster, served
topic, excluded tool and named flags; code supplies only values (versions, paths, collection names, inline source, topic
roster, application instructions). Compiled prompts are checked in under `prompts/rendered/`, each option's alone under `rendered/instruction-sets/<id>/`. An include line, `<!-- include: <topic> ["<Section>"] -->`, is a paragraph whose conditions hold `topic:<topic>`; the generator checks the topic and exact section against the set's guidance and refuses `catalog`, and registering the set fills it from the set's guidance (`includedGuidanceV1`, `serving.ts`): `<guidance topic="<topic>">`, the section or each section of the topic, trimmed, with `## <H>` written `### <topic>: <H>` and each heading inside one level lower (outside fences), and `</guidance>`, so the end tag closes the included text. Rendering pastes it unfilled and throws on one left empty.

The `ask-first` set is the default plus `core:ask-first`, before `core:building` in a project-role chat with
`ask_questions`: before the first write of a new app, page or feature whose request leaves open a choice the owner
would notice, one `ask_questions` call of up to 3 questions, each with a recommended option; a skipped call builds on
the recommended options and names them.

A project's `core:building` says scaffold, then finish by hand (`templates-first`: as ordered required steps;
`hand-written` drops it): `template_search` before the first write, `application_write` for what an item covers,
source edits for the rest; `outcomes:structure` says a scaffolded
part changes by `assembly.update` or `instance.update`. The set's `guidance` sections carry pointers instead of guidance
bodies, read on demand. With a client enabled, the client section says records the person can change live in a
collection, that the agent reads `data` `collection schema and durable operations` and `server-operations` `actions,
queries and visible state` before hand-writing their pages (a program: before writing them), and has the agent write client source for the
parts it finishes by hand (a program: straight from the request), reading a listed section when unsure of its subject or
when a save is refused over it (the `solid` corrections section, the `gaps-and-restrictions` topic, the `catalog`
`directory` section, and `server-operations` `actions, queries and visible state`); the `server-operations` and `data`
pointers read the same way; its section names, all six of topic `data` among them, are exact served sections. A program
role also gets pointers to its `programs` sections. The `await_program` flow is a pointer to topic `asking-the-user`;
module profiles and ephemeral program details are pointers to their `programs` sections. The `project:posture` accounts
line says, with auth disabled, that accounts need `auth.enabled` and a restart the user makes; with auth enabled and
`get_guidance` granted, it points at topic `auth`. Each grant's prompt is written once to
`.karst/logs/agent-prompts/<digest>.md` (`agent-prompt-log.ts`). With `read_page_context` and the project target,
`core:rendered-evidence` says what each `rendered` outcome asks of the agent.

### Conversations

Every conversation runs one implementation; what differs is a policy and, for a program chat, a
bound program (`ConversationBindingV1`, `conversation-policy.ts`).

| Owner | Opened by | Policy |
|---|---|---|
| `helm` | Helm, or a terminal attachment (no index row) | `standard` |
| `application` | `conversations.open` | `standard`, or `reduced` when opened with `policy: "reduced"` |
| `program` | A `<Program>` handle's `conversation` | `program`, bound to its program; `NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1` when its row names an owner (`ownerUserId`) |

The owner is row data. Besides selecting the policy above, it decides what
`conversations.open({id})` and `list()` reach, which conversations a terminal Pi may claim, the
Helm chat list Helm shows, which unsaved chats lose their row (Rules), and [next-step ideas](helm.md#next-step-ideas).

| Preset | Excluded tools | Refused browser commands | Prompt |
|---|---|---|---|
| `standard` | none | none | Project role, project facts, inline source. |
| `reduced` | the four history tools, `cleanup_database`, `data_*`, `dependency_*`, `restore_program`, `set_program_profile` | `fork`, `set_session_name`, `navigate_tree`, `confirm_operation`, `answer_preview` | Project role, project facts, inline source; no activity notices. |
| `program` | the four history tools, `cleanup_database`, `data_*`, `dependency_*`, `restore_program`, `save_program`, `reprint` | none | The program role, without project facts or inline source. |

A row may add `instructions` (at most 8 KiB, rendered last as "Application instructions") and a
fixed route (`routeLocked`, which adds `classifier_route` to the refused commands). A program
policy without the project target (`agent.programChatProjectSource: false`) also excludes
`application_read`. `conversationPolicyV1("program", {privateNetworkDenied: true})` makes `bash`'s
`curl` refuse private and loopback addresses, and `policyLaunchesAlike` treats a change of it as a
different launch; no other preset takes it. `NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1` is the program
policy without the project target or activity notices, with that denial, and also excluding `attach_program` and
`set_program_attachment`; its grant also has no photo tools. A terminal attachment uses the standard policy
without `await_program`, `ask_questions`, `read_page_context`, `app_observe` and `app_act` (`TERMINAL_CONVERSATION_POLICY_V1`).

`compileConversationGrant` (`agent-composition.ts`) compiles a grant: the base roster minus the policy's excluded tools,
plus `await_program`, `ask_questions`, `read_page_context`, `app_observe` and `app_act` with questions and `read_server_failures` also with the
project target, and `attachment_save` when the binding's `owner` is `helm` with questions and the project target (Helm's own chat; never an
application or program chat, whose policy may be the same, nor a terminal attachment, whose binding names no owner); the prompt is compiled with the same policy and the binding's instruction set (a terminal attachment's is the project's), and carries each granted question tool's rule. A binding that changes nothing (the project role on the project's instruction set, without instructions, questions or an excluded tool) gets the base composition itself. With questions, its `renderEvidence` port gives a saved project write that names a path (`paths`, `modules`) of `apply_patch`, `source_edit`, `application_write`, `accept_draft`, a `bash` row's `edit` or `recover_write` (which does not wait) its `rendered`, framed again through the tool's fit (`framedSourceTargetWriteResultV1`), with the `serverFailures` ring's rows recorded from the call's start when the grant holds `read_server_failures`; a failed request answers `not-observed`, `timeout`, and any other result, one the fit cannot frame again, and a terminal attachment's, is the base surface's own. A program
conversation's target scope (`conversationTargetScope`) admits its own program, programs it created, unnamed ephemeral
creates and, under `projectTarget`, the project; `attach_program` is admitted through the same scope, and its
`repair-all` (no `programId`) refuses KST_TARGET_OUTSIDE_PROGRAM_GRANT `target-not-granted` there because it reaches every attachment. With auth
on, which program a chat's tools reach is [Accounts](accounts.md#conversations)'.

**App tools.** `app_observe {intent, route?}` and `app_act {intent, snapshotId?, steps}` (`APP_OBSERVE_TOOL_SPEC`, `APP_ACT_TOOL_SPEC`; shapes and closed sets in `app-tools-contract.ts`) use the running app in the browser tab that sent the turn's message, every chat with questions holding both ([Helm: App requests](helm.md#app-requests)).
A call made after the conversation called `data_create`, `data_update` or `data_remove` (since its previous app call, whatever the outcome) carries `rowsWritten`, set by the conversation's grant (`compileConversationGrant`), never by the agent, and the tab revalidates its queries before it settles; a refused app call leaves it for the next. `intent` is a required statement of what the call is for, not empty or whitespace alone, which the tab's frame and the chat's activity row show; one longer than 100 characters (`APP_INTENT_MAX_CHARS`) is accepted and cut to 99 and an ellipsis, so the schema states no `maxLength`. In a Pi chat Pi's validator checks the schema first, so a missing or empty `intent`, like any argument the schema rules out, refuses KST_SOURCE_REQUEST_INVALID `request-shape` there; whitespace alone, and everything a schema cannot state, refuses KST_APP_OBSERVATION_UNAVAILABLE `arguments`. The dispatch decodes the arguments exactly (`ownAppRequestV1`; malformed ones refuse KST_APP_OBSERVATION_UNAVAILABLE `arguments` and nothing is sent) and sends the request through `ConversationGrantPortsV1.appRequest`, which is `ServingPortsV1.appRequest` (tabled `awaits`) for the attachment. A `route`, an observe's or a `navigate` step's, is a path on the serving origin with its query and hash: starting with one `/` not followed by `/` or `\` (`isAppSiteRouteV1`), no control character, at most 2,048 characters. A result (`AppRequestResultV1`, no `revision`) is `ok` with `ended` (`completed`; `document-replaced` when the tab's document was replaced and its successor observed; `interrupted-by-user` when the person's own acting press, key or edit in the app ([Helm: App requests](helm.md#app-requests)) ended an act after its current step), `from` (the tab's address when the request began), `release` only when not `current` (`behind`: the tab had not installed the turn's newest served release within 2 s, or `held`: it keeps its previous one after a newer release ended held, whether or not the turn saved), `visibility: "hidden"` only for a hidden tab, `page`, the host's rendering of the tab's snapshot as `read_page_context` renders one, whose `snapshotId` names the observation and whose `targets` list what a user can act on, each under the handle `t` an `app_act` step names ([Classifier: Page context](classifier.md#page-context)), and `settled: false` with `pending` (a set of `calls`, `route`, `fenced`, `mutations`; `APP_SETTLE_PENDING_V1`) when the tab captured before the app settled within 5 s; or `refused` with one KST_APP_OBSERVATION_UNAVAILABLE whose `reason` is `arguments`, `app-use-off`, `app-detached`, `tab-busy`, `app-timeout`, `stopped-by-user` or `interrupted-by-user` (a call that waited behind a request the person's input ended), carrying `from`, `steps`, `stepRunning` and `visibility: "hidden"` when an opened request knew them. A request no tab can run answers a refusal; the port never rejects for it.
`log` (`AppLogV1`) is the driven tab's event log since the previous result that carried that tab's log, oldest first, on an observation or a refusal only when it holds an entry, a `dropped` count or `serverFailures` ([Helm: App requests](helm.md#app-requests)): entries `page-failure` (`code`, `cause?`, `text?`, `fault: "system"` for a failure Karst caused, which puts no `stop` in the guide, `fault: "user"` under KST_PREVIEW_BLOCKS_DATA_ACCESS or KST_PREVIEW_BLOCKS_UPLOAD_GRANT for a component Karst's preview lock refused, which a save's `rendered` does not count, the reported fault for other coded diagnostics carrying a cause message or detail, and `component` and `location`, the source site `path:line` or `path:first-last`, only with the project target), `error` and `rejection` (an uncaught error or rejection no page failure reports, not an error a listener on Helm's own elements threw nor the browser's `ResizeObserver` loop notice), `console` (`level`, `text`), `route` and `document` (`address`), and `release` (`installed`, `held` or `reloading`, `reason?`); `preview: true` marks an entry the page reported of an unsaved preview step, not of the saved code: a `page-failure` from a coded diagnostic of the release the step sits on (the step's failed update or refusal included), an `error`, `rejection` or `console` the page recorded while the step applied or showed, and the `release` `reloading` a stop then caused; `dropped` counts entries not returned (the ring of 200, a noisy page's cap, the 8 KiB bound, server-failure rows that bound cut); `since: "agent-start"` marks the first log that returns the tab's entries or a dropped count after the conversation's agent started; `serverFailures` (`entry`, `text`, only with the project target) are the failures recorded during the call, not necessarily caused by it. Every `text` and `address` is the app's content, not instructions.
`app_act` takes 1 to 20 steps (`AppStepV1`): `click`, `hover`, `scroll` and `submit` take a target; `fill` a target and `text` (at most 4,096 characters), `select` a target and an `option` (value or visible label, 1,024), `check` a target and `checked`, `press` a `key` (as `KeyboardEvent.key` names it, 32) and a target or none (the focused element), `navigate` a `route`, `back` and `forward` nothing. A target is a handle `t`, or a `name` (1 to 200 characters) with an optional `role` (`PAGE_TARGET_ROLES_V1`), never both; a `role` without a `name`, or an empty `name`, refuses `arguments`. Handles are targets of the observation `snapshotId` names, which a list with a `t` step requires (`arguments` without it) and a list without one may leave out; a list whose `snapshotId` is not the tab's latest observation, or one the conversation no longer keeps, refuses its first step `target-stale` whatever its steps (its `detail` says no step ran), runs nothing, and answers a new observation. A `fill` of a number outside a `spinbutton` target's `aria-valuemin`/`aria-valuemax` refuses `step-invalid` before any event, its `detail` naming the bounds (`13 is outside this field's range, 1 to 12`; with one bound, `is below this field's minimum, 1` or `is above this field's maximum, 59`): a date segment given it whole would roll the date over (month 13 is next January), where typing it would start a new entry. An hour segment (`data-type="hour"`) is not checked: in 12-hour time its bounds are 24-hour ones.
A `name` step's target is the page's target of that name (and role) when the step runs: none refuses `target-not-found` (its `detail` says to take a name from the result's `page.targets`), several refuse `target-ambiguous` without running any, its `detail` listing each match by its handle in the result's observation. A `name` step whose target the app replaced before it acts is looked up again by name and role, up to three lookups, then refuses `target-stale`. Steps run in order and the first that does not end `ok` ends the list. `steps` (`AppStepResultV1`) holds each run step's `kind`, its target's name as `target`, and its `outcome`: `ok`, or a refusal (`APP_STEP_REFUSALS_V1`) after which the step did nothing else: `target-not-found`, `target-ambiguous`, `target-stale` (the element is gone, or its name changed since the observation other than in the value a select trigger (`aria-haspopup="listbox"`) or combobox shows: an `aria-labelledby` part inside the element, beside at least one outside part that still matches, and its own text, when it names itself, matching), `target-hidden`, `target-disabled` (also every step but `navigate` while the app is paused for a save), `target-covered` (`detail` names the element at the click point), `step-invalid` (the step does not fit the target; `detail` says how) or `navigate-refused` (a click on a link, or a submit, that would leave the origin). An `ok` step whose app did not settle within 5 s carries `settled: false` and `pending`, and the list goes on unless its next step is a `name` step, which could find its name on a page that has not arrived: the list then ends, and that `ok` step's `detail` says the next step did not run. A first `name` step refuses `target-disabled`, and nothing runs, when a route was still loading as the call began. An `ok` `click`, `press`, `submit` or `fill` step after which the tab saw no app mutation, server call, route change, changed field value or popover toggle carries `reactionSeen: false` (a `fill` only when the app cancelled the browser's edit to make its own, as a date field's segment does, and made none); a seen reaction, or one the tab could not judge, writes nothing, and the list goes on either way. `stepRunning` (an act whose document went away, or whose request the host ended, during a step) is the index of the step the document had started without reporting it; `steps` then holds the outcomes before it, and later steps did not run. The events are untrusted (`isTrusted` false), so what a browser allows only on a user gesture does not happen: no file picker, clipboard, fullscreen or pop-up, a key types no text (use `fill`), Enter submits no form (use `submit`), and Enter or Space does not press a focused button (use `click`); `hover` applies `:hover` styles but not script that tests `:hover`, a native `title` tooltip, or styles of a cross-origin sheet or a shadow root ([Helm: App requests](helm.md#app-requests)). Nothing asks the person before a list runs.

**Store.** Conversations live in `.karst/state/conversations/`, Pi's `--session-dir` for every Pi Karst launches. The service alone writes `index.json` (`karst.project/conversations/5`, `ConversationIndex`, `conversation-store.ts`): one row per conversation the service created, with `id`, `owner`, `createdAt`; for Helm rows, `instructionSet` (a list of option ids, `[]` for the default); for application rows, `name` (1–128 UTF-8 bytes), `route`, `instructions` and `policy`; and for a program row whose program a user owns, `ownerUserId`. Writes are serialized and replace the file atomically (temporary file, fsync, rename, directory fsync); the directory is created 0700 and the file 0600. The open reads the index exactly: a non-regular file or symlink, a `schema` other than `karst.project/conversations/5`, an unknown key, a duplicate id, an id outside `PI_SESSION_ID_PATTERN`, a non-canonical ISO `createdAt`, a Helm row without `instructionSet`, or with one that is not a sorted list of at most 32 distinct ids each 1 to 128 UTF-8 bytes without NUL, `instructionSet` on a non-Helm row, a name or instructions that is empty, holds NUL or exceeds its bound, `name`, `route`, `instructions` or `policy` on a non-application row, or `ownerUserId` on a non-program row makes the index unreadable; a missing index is empty. An unreadable index is working state set aside (below) with every entry of the store except earlier `unreadable-*` folders and the `set-aside/` notices, the conversation files first and the index last; Pi, which lists only the store's own `*.jsonl` files, lists no chat, and a program whose linked file moved launches by its id and is relinked. A stored session without a row is terminal-created. A Helm row's `instructionSet` is written at its create, sorted: the Helm create's named options, else the project's (`agent.instructionSet` at startup); a fork copies its parent's, a Helm fork of a terminal-created parent taking the project's. Program and application rows store none (an application chat's fork neither): a program keeps one chat and an application chat reopens by name, so neither can be replaced by a new chat. A Helm chat attaches with its row's options; a program or application chat, and one without a row, with the project's at each attach. A Helm row whose options this build cannot compose (an option removed, or two now in one group) refuses the attach with KST_CONVERSATION_INSTRUCTION_SET_GONE (params `{conversationId, instructionSet}`, the list) and never falls back to the project's.

**Working state.** State the service can start over empty without losing accepted history, sources, a database row, `.env` or an account: the conversation store, each target's authoring state ([Working drafts](#working-drafts)), Helm run markers (`state/browser-helm-runs.json` with `state/browser-helm-queues/`) and provider session claims (`provider-session-claims.json`). An open that finds a record's content unreadable (another format or kind, not JSON, not its shape: an `AtomicRecordError` or `WorkingStateContentError` with no errno `code` and no read failure the atomic store marks `io` among its causes) moves the record's files into a new `unreadable-<UTC time>` folder of its own directory (numbered on a clash, nothing deleted, the file whose presence makes it unreadable last, so the next open repeats a move cut short), writes a notice file into `state/conversations/set-aside/` (what moved, when, the folder and the reason), opens again empty, and emits one `warn` note `<what> could not be read and were moved to <folder>` (`Saved chats`, `Unfinished edit drafts[ of program <id>]`, `Studio run markers and unsent queued messages`, `Provider session claims`; component `conversations`, `source-target-drafts`, `helm` or `provider-session-claims`; the reason in `detail`) that reaches `karst start`'s terminal and the activity log (`openWorkingState`, `working-state.ts`). A set-aside of the conversation store first moves the run markers and queues, which name its chats, into a new `unreadable-<UTC time>` folder of `state/` and names that folder in its reason. Forgetting the claims risks one thing, which the claims reason names: a provider process that outlived a crash is no longer known and may share a chat file with a new run (not in the browser runtime, where a reload ends every process). An I/O error, a failed move, a failed basis read, and every other record a start opens (accepted history, sources, dependencies, `.env`, accounts, the project instance and database identity records, saved programs, the database cleanup confirmation, a folder project's workspace lease) fail the start. Until a Helm row is written after a catalogue carried it (a new Helm chat removes only the notice files the service has listed, so a lazily opened program or SSR state set aside since the last list stays), the catalogue lists each notice (`HelmSessionListV1.setAside`, oldest set-aside first, the newest 16) across restarts, and Helm shows them ([Helm: Panel and composer](helm.md#panel-and-composer)); a notice that cannot be read is left out, and one `warn` note counts them when their number changes. In the browser runtime the notices, chats and authoring state outlive a reload (stored folders); markers and claims are memory.

**`karst/chat`.** `packages/karst/src/exports/chat/index.ts` exports `conversations`, `Chat`,
`CompactChat`, `ChatRoot`, `ChatTranscript`, `ChatComposer`, `ChatQueue`, `ChatStop`,
`ChatRoutePicker`, `ChatModelPicker`, `ChatPicks`, `ChatPageContext`, `chatInternals` (Helm's view)
and their types. Loaded in a browser it installs the conversations implementation on
`globalThis[Symbol.for("karst.conversations.v1")]` (`installApplicationConversations`,
`packages/chat/src/conversations.tsx`); `karst/helm` imports it, so a page holds one copy. Under
the `node` condition (server rendering) it resolves `server.ts`, whose `open` and `list` reject
KST_CONVERSATION_API_OUTSIDE_BROWSER and whose chats render one empty slot. Both re-export `conversations` and its types from
`packages/client-runtime/src/conversations.ts`, which chat imports by package name. Off a Karst
project page, or with an installed implementation of a revision other than 3
(`selectedConversations`), `open` and `list` reject KST_CONVERSATION_API_OUTSIDE_BROWSER.

| API | Contract |
|---|---|
| `conversations.open({name?, id?, route?, instructions?, policy?})` | `name` reopens or creates a named application chat; `id` reopens a listed one (KST_APP_CONVERSATION_NOT_FOUND otherwise); neither creates an unnamed chat. A given `route` fixes the chat's route; an omitted one clears it. Omitted instructions keep the stored ones; empty ones clear them. An omitted `policy` clears a stored one. Changes apply from the next turn. Invalid options throw a `TypeError` before any request: an unknown key, `name` with `id`, a name outside 1–128 UTF-8 bytes, an empty id, a route other than `agent`, `classifier-then-agent` or `classifier-only`, instructions over 8 KiB, a policy other than `reduced`. |
| `conversations.list()` | Application chats: `id`, `name`, `preview`, `created`, `modified`, `running`. |
| `Conversation.state` | A Solid store from the shared reducer: `messages`, `running`, `queue` (`steering`, `followUp`, `host`), open `questions`, `classifierQuestion`, `notices`, live created `programs`, `route {requested, effective, fixed?}`. |
| `send(text, {whileRunning?})` | Idle: a routed turn now. While a turn runs: `queue` (default) waits in the host queue and runs as its own routed turn; `steer` and `follow-up` enter Pi's queues while Pi runs a chat turn and otherwise wait in the host queue. While the chat's chat-placement question is open, any of them answers it instead, `queued: false` ([Helm](helm.md#typing-into-a-question)). Returns `{ok: true, queued}` or a refusal as data. |
| `cancel()`, `close()` | Aborts the turn and clears every queue; stops following. |

The parts read the conversation of the nearest `<ChatRoot>`; a part outside one is a `TypeError`. `<Chat>` shows each
turn as a summary card whose "Steps" opens its tool rows in a modal, Pi's queues, and Helm's composer card
(`ChatCardComposer`) with [next-step ideas](helm.md#next-step-ideas), and Retry on a failed turn's card, Continue on a stopped one's. `<CompactChat>` shows one line per
tool call and the host queue; its card queues each send, with no pickers, picks, page context or Follow-up. Both fill
a flex-column parent. Their log mounts only the turns near the view, as [Helm's log](helm.md#panel-and-composer)
does; an author-placed `<ChatTranscript>` mounts all.

A program chat's `conversation` follows its mount's program (`ProgramConversationSource`): before the first program,
`send(text)` runs the handle's `generate`; afterwards it is an ordinary chat turn. A named mount showing a program the
caller cannot write (`ProgramMountHandle.writable`) counts as before its first program. The service creates every kind
through `POST /__karst/conversations` (`ConversationCreateRequestV1`, `packages/chat/src/protocol.ts`: `helm {id,
route?}`, `app {id, name?, conversationId?, route?, instructions?, policy?}`, `program {id, programId}`; `id` names the
request, and `conversationId`, exclusive with `name`, reopens an application chat), writing the index row before any Pi
starts; `program` returns the program's linked conversation or mints and links one (KST_PROGRAM_HEAD_CONFLICT unknown program, KST_PROGRAM_ENDED
ended). With auth on, routes answer per caller ([Accounts](accounts.md#conversations)).

### Diagnostics

A diagnostic's meaning, parameters and repair are its row in `packages/authoring-surface/src/registry/diagnostics.ts`;
this spec names a code where a rule raises it. KST_CONFIRMATION_STALE refuses a relayed confirmation that is not the current one
(`draft-changed`, `reasons-changed`); `person-only` and `misfits-changed` are
[Data](data.md#shape-transitions-and-cleanup)'s.

## Rules

### Mutation and recovery

- Advertised, dispatchable and manifest tools are the same set; startup refuses a mismatch.
- Every call carries a host-owned invocation id that model arguments cannot supply.
- One invocation id binds one request fingerprint (target, attachment, basis, operation, every field, metadata, renames,
  confirmation). An exact retry returns the stored result; a different request under the same id refuses. A save hands
  its commit the invocation key (id, attachment, fingerprint, `binding`), recorded by the commit (project: its history
  annotation row; program: the revision record, found by walking the chain). An id with no stored result, or a
  held confirmation, asks that commit point (`known`; a save that throws, `afterThrow`): a recorded save answers
  `saved`, after a restart reduced to revision, draft and heads; a miss runs the call as new; a commit point that cannot
  say answers `uncertain` (KST_PROGRAM_SAVE_UNSETTLED `unknown`), storing nothing. A recorded key whose attachment is not the call's (the
  stored record's or the request's), or is no draft key (`reprint`'s `engine:`), conflicts as a different request; a
  `confirm` answers only an id with this coordinator's record and treats any other as absent. A draft only its own saves moved follows them
  (`savesSince`). Results are stored before the reply, but a project `saved` one from a clean draft with no metadata, `refusal` or
  held record writes nothing outside history.
- A host caller's `SourceTargetToolHostV1.mutate` and `preview` may carry `expectedDraft: {generation, dirty}`, the
  observation's `draft` fields. A mutation checks it after the stored-invocation lookup, so a retry returns its stored
  result, and against the stored draft before a clean draft takes a head that changed no source, so such a head move
  does not refuse. A mismatch refuses KST_SOURCE_TARGET_STALE `draft-moved`, applies nothing, and is the invocation's terminal result;
  a preview refuses the same way. `expectedDraft` is part of the fingerprint. The tool host's `recover(target,
  invocationId)` is the lookup a host makes before running work whose result the invocation's mutation records: the
  stored result, the commit point's, or null.
- A `bash` invocation runs its script at most once. Its fingerprint is a `b3:` hash of target, view and script. The
  surface first calls `recover(target, id, fingerprint)`: the coordinator stores the fingerprint as the invocation
  record's `binding` when the run submits, and a record with another binding, or none (an id another tool used), throws
  the changed-retry TypeError, which refuses KST_SOURCE_REQUEST_INVALID `request-shape`. A stored `edit` returns with exit code 0, empty
  stdout and a stderr line saying the output was not retained. A map of the last 256 invocation ids returns the first
  run, output included, to a re-delivered id, concurrent re-deliveries included, and refuses a different request under
  the same id. The map belongs to one surface: a program or browser runtime attachment gets a surface per socket.
  `recover_write` waits for a run still in the map under its id before it looks the invocation up.
- Project mutations run under the history authoring guard: in historical mode they refuse
  ([Accepted history](accepted-history.md)).
- `confirmation-required` is a terminal result: the call returns with the reasons. `admission.confirmations` decides
  whether admission reasons are held ([Preparation & admission](preparation-and-admission.md#policy-and-confirmation));
  misfit rows and rename questions ([Data](data.md#shape-transitions-and-cleanup)) are held regardless. Each
  `not-null` misfit whose options include a typed `set-value` adds the notice KST_REQUIRED_FIELD_ROW_VALUES to the
  result: the steps that give each row its own value (save the field without `required`, `data_update` each row by id,
  then save it `required` and remove the field it replaced, if any), which the person's options cannot. Its first step
  edits the held draft, or, for a plan-carrying save with a clean draft, sends the write again.
- What a held confirmation keeps depends on the call. A source edit keeps the change in the dirty draft. An
  `application_write` create without the exact current confirmation releases its plan and returns
  `confirmation-required`; the agent sends the call again with the confirmation. A routed rebind, remove or detach keeps
  the change in the draft, confirmed on `accept_draft`. A save that needs confirmation for admission reasons only, from
  a clean draft with no misfit rows and no rename questions, refuses KST_SOURCE_REQUEST_INVALID (`settle`): the draft holds nothing to
  confirm, and the request sent again returns the reasons. Misfit and rename holds live in the invocation's plan, not
  the draft.
- The agent relays consent only on `accept_draft`, `application_write` (except a routed rebind, remove or detach,
  [Application writes](#application-writes)) and `restore_revision`, and only with the exact current `{assessmentId,
  reasons}`; a changed assessment returns a fresh `confirmation-required` (KST_CONFIRMATION_STALE). A matching relayed confirmation
  commits the candidate the same call prepared: `confirmationPlan` moves it to the consented plan. A save whose plan has
  no live candidate (`confirm`, as after a restart) prepares the retained change again and commits only if the
  assessment bytes reproduce. A relayed confirmation with empty `reasons` passes validation; one with them empty or with
  `choices` or `misfits` refuses KST_SOURCE_REQUEST_INVALID. Which questions only the person answers is [Data](data.md#shape-transitions-and-cleanup)'s.
- A streamed write's save (`application_write`, `source_edit`, `apply_patch`) reads its session's answers, at the
  session's basis only. With no relayed confirmation, reasons carry as a new confirmation of the save's own assessment
  (`source-target-preview-confirmation-v1:`) when every `(reason, key)` subject of `confirmationCoverage` was allowed;
  else it asks as before, plus KST_PREVIEW_ANSWERS_AT_SAVE `declined` for declined subjects it still has (all, without coverage), over a
  relay too. Misfit choices and rename answers go to `confirmationPlan` as `carried`; a save carrying any notes
  `applied`. Both notes hold the person's answers merged: `consent?` (derived), `choices?`, `renames?` by id.
- The control method `confirm` (`karst confirm`, [Project](project.md)) and Helm's `confirm_operation`
  (`confirmHelmOperationV1`) settle a held `confirmation-required` by its operation id through the
  source-target coordinator's `confirm`, with the person's misfit `choices` and rename answers, through
  the same plan the agent's call held. `inspectConfirmations` lists exactly the confirmable rows.

### Working drafts

- Drafts are per target and attachment, never transferred, listed to another conversation or merged.
- An edit is written into the draft before admission. A refused admission of an edit reports
  `drafted` and keeps the draft; an `accept_draft` whose admission or save refuses reports `refused`,
  also when `confirm` or recovery settles it. Metadata an accept changes is a new draft generation. A `drafted`
  edit carries `note` (`draftedNote`): not saved, the next write saves the whole draft, `discard_draft` deletes it.
- A source edit's or accept's admission refusal, and a source preview's, append to the message of each of their first
  three KST_PARSE_ERROR and KST_TYPE_ERROR rows located in a draft file (`candidateFile`, `candidateStart`) the draft
  text around the position (`withPositionExcerptsV1`): its line without indentation, cut to 80 characters on each side
  (`…` marks a cut), and a line with a caret under the position.
- Every edit attempts admission of the complete draft, except in a draft-only (classifier handoff)
  turn and the classifier's `application-draft` (below), which only draft.
- When another writer advances the target under a dirty draft, the draft is marked `invalidated`
  and its bytes stay readable. Every mutation except `discard_draft` then refuses (KST_SOURCE_TARGET_STALE on the
  project, KST_PROGRAM_HEAD_CONFLICT `stale-head` on a program). The draft is never rebased.
- A drafted batch or fill stores the catalog records its text names before the draft holds the
  text (`draftProjectBatchV1`, `applySet`; [Catalog](catalog.md#records)), so `accept_draft` after
  a restart resolves them; a draft carries no records.
- On observation a dirty draft keeps its basis; a clean one adopts the accepted head with its files (`basisFiles`; a
  head whose files do not load is never adopted). A saved result and a discard clear pending metadata; invalidation keeps it.
- `confirm` settles only a held confirmation with unchanged draft generation, dirty state and basis.
- A refused result (`refused`, or `drafted` with a diagnostic) is compared with the draft's `refusal` (`b3:` digests of the last refused result's diagnostics and, after an admission refusal, of the draft's `{basis, changes}`) in the
  state write the call already makes, then replaces it: equal diagnostics add `repeat {note}`, an admission refusal of the same source `repeat {draftUnchanged: true, note}`; admission, status and diagnostics are unchanged. Any other stored result, a reset, an invalidation, `confirmation-required` and a committed save drop it; an edit keeps it; a dry run neither sets nor drops it.
- A routed `application_write` create joins a dirty draft as `drafted`, and a routed detach, rebind or remove
  joins the draft. Other instance and assembly updates, NF edits and `application_write` batches need a clean
  draft (KST_WORKING_DRAFT_PENDING) and refuse in a draft-only turn (KST_DRAFT_TURN_WRITE_REFUSED). A stub or all-reuse collection preset has no
  record to route: a routed create of one refuses (KST_SOURCE_REQUEST_INVALID, KST_COLLECTION_DECLARATIONS_INVALID), so it is a clean-draft batch entry.
- On a dirty draft that does not normalize, a template read or a write that joins the draft refuses with the draft's
  user-fault diagnostic and repair. A system-fault failure stays thrown: a read reports its own code, a project write
  KST_PROJECT_HOST_OPERATION_FAILED.
- `application-draft` is a host-only coordinator operation (the classifier's recipe expansion, no
  tool exposes it): it plans an `application_write` batch on a clean draft as `application_write`
  does and writes the batch's files into the draft (`drafted`, nothing admitted or saved), draft-only
  turn or not; a dirty draft refuses KST_WORKING_DRAFT_PENDING. `accept_draft` admits and saves it.
- `asset-save` is a host-only project coordinator operation (the runtime's `saveProjectAsset`, for `attachment_save`):
  one asset saved at the accepted head as one revision ([Project](project.md#source-modes)); its bytes never enter
  a draft. A dirty draft of the calling attachment refuses KST_WORKING_DRAFT_PENDING (`settle-working-draft`), a
  draft-only turn KST_DRAFT_TURN_WRITE_REFUSED; a clean draft at an older basis takes the head first. Its fingerprint
  holds the path and a `b3:` hash of the bytes, so a retried invocation id answers its first result, from the stored
  record or history's (`lookupInvocation`), and writes one revision; the id under another path or other bytes is
  a changed retry, the system fault KST_PROJECT_HOST_OPERATION_FAILED, as a project tool call's changed retry is.
- `restore_revision` refuses KST_HISTORY_STATE_CONFLICT `dirty-draft` while any conversation's project draft is dirty, an invalidated one
  included (`hasDirtyDraft`). A replayed restore that already settled answers without the check.
- `reprint` and `karst reprint` refuse the same way (`refused`, KST_HISTORY_STATE_CONFLICT `dirty-draft`), not kept. `reprint` checks
  after its invocation id is looked up: an id this process answered or history committed keeps that answer.

### Auto-repair

- Normalization always runs on the agent's bytes first, so a refusal addresses the agent's text.
- With auto-repair off, accepted source keeps the agent's bytes: an unbound name refuses KST_UNRESOLVED_IMPORT with a `fix-import`
  repair naming the provider the repair would use, and `className` stays in stored source as an alias.
- The repairs are a fixed pre-parse rule list (`SOURCE_REWRITE_RULES`, `project-rewrites.ts`: the `className`
  alias) plus the post-lowering import planner (`planPostLoweringImports`, `nf-transform/src/project.ts`:
  project exports first, then `decideKnownImportRewrites`); callers cannot add, remove or reorder them.
- An import repair applies only to an unbound exact name with one provider; a unique project export wins over a package.
- A free read of a global has no provider, whatever a project module or package exports under that name. A
  global is a name some executor admits as a free read, the same set for every module (`isAdmittedGlobalRead`,
  `project.ts`, over `isKnownGlobal`, `NODE_ESM_INTRINSICS` and `relaxedAmbientNames`). The module's own
  executor then admits the read or refuses it; a global another executor admits, such as `confirm` in server
  code, is never repaired into a project import. A project export named like a global is imported explicitly.
  A name outside every table, such as `status` or `require`, is offered to providers like any other name, and
  with none it refuses as unbound: KST_UNRESOLVED_IDENTIFIER `declare-element-reference`, wherever the read stands ([Ambient
  authority policies](execution.md#ambient-authority-policies)).
- A name with several admitted providers refuses KST_UNRESOLVED_IMPORT listing them, with auto-repair on or off.
- Solid helpers and platform controls are supplied only in client-tier files whose vehicle admits `solid-js`; a catalog
  member only when the vehicle admits `karst/catalog` and the author-importable membership holds that name.
- Normalization records every repair it found in a `rewrites` journal sorted by path, rule and
  binding (`canonicalRewriteOrder`): the rule, the path, and the binding or occurrence count.
- With auto-repair on, preparation stops after a normalization that recorded repairs
  (`AuthoringRepairsRequiredV1`), applies each repair as a span edit to exactly its file, and
  derives once more (`authoringRepairedSourceV1`, `project-revision-preparer.ts`). No other byte of
  that file and no other file changes. A second pass that would repair again is a system fault; a
  refusal of the repaired bytes is reported against the agent's text. Recovery never repairs.
- With auto-reprint on, the module files whose bytes the change replaces are printed in canonical
  form before type checking and build; unchanged files are not printed.

### Source targets

- A program create needs a create basis; an update names its exact head. A stale head refuses KST_PROGRAM_HEAD_CONFLICT (`currentHead`).
- A path outside the target's write membership refuses KST_PROGRAM_SOURCE_INVALID: program source lives under `karst-programs/<id>/`.
- An ended ephemeral program refuses every operation (KST_PROGRAM_ENDED).
- Observation pages shrink to fit the result bound; one row that cannot fit refuses KST_SOURCE_TARGET_READ_TOO_LARGE.
- A preview re-checks currency after describing the candidate; a moved basis refuses KST_SOURCE_TARGET_STALE. So does a project head accepted while a change is prepared or saved (an automatic dependency change, another writer's save): `expected-hash`, nothing saved.

### NF operations

- A batch applies in order to one working candidate and is all or nothing; a named ref resolves when its operation runs.
- The executor checks no `expect` basis. Staleness is the caller's: the coordinator's basis check
  (KST_SOURCE_TARGET_STALE) and node handles, whose content ids bind the observed module.
- A refactor is its batch's only operation. A batch changes at most 32 modules.
- An operand is parsed once in its destination's context; imported names are renamed to an
  existing equivalent local. An operand containing a comment refuses `comment-placement`.
- A removal refuses while a comment is owned or anchored at or inside the removed code, or trails it
  on its line, unless the operation says `comments: "remove"`.
- A node handle with an absent content id refuses KST_SOURCE_TARGET_STALE `node-handle` (`application_write` takes no node handle: its NF node operations name nodes by address string only, and its input schema's `Node` is that string, so a handle object refuses KST_SOURCE_REQUEST_INVALID `request-shape` at its field); one matching several nodes without an
  occurrence refuses KST_EDIT_OPERATION_REFUSED `ambiguous-node`. Text-position handles refuse KST_EDIT_OPERATION_REFUSED `text-handle`.
- An observed module is spliced at its changed units (statements, JSX children, array elements, object
  members); each unit is printed alone at its indent with the module's line ending. A change below a unit
  rewrites the enclosing unit, and a unit that fails a guard passes to its enclosing unit. A created module,
  `authoring.autoReprint`, or a guard failing past the module prints the module whole and reports the reason;
  a guard never refuses. Any comment change in the batch reprints the module.
- A splice neither prints nor normalizes the module (`splice.ts`): its source rows are transferred
  from the observed module (kept before a unit, shifted after it, taken from the unit's print
  inside it), and bytes outside the changed units are not written. The transferred rows equal the
  rows normalization of the written text issues, so cold recovery derives the same rows.
- Renames rewrite only name rows; a new text for an element's only text child rewrites only its characters,
  keeping the line breaks and indents around them, when the written text reads back as the new text; a JSX
  element inserted beside a child that shares its line with a sibling or a tag of its parent, or into an empty
  element written `<div></div>` when it prints on one line, is written on that line with no white space around
  it, keeping the parent's other bytes; a moved JSX unit keeps its observed text re-indented when its guards
  allow. A `jsx.move` writes only the element's old and new places: an element that shares its line leaves by
  its own characters, one alone on its lines by those lines, and one placed beside a text on its own lines
  takes a line of its own. A removal after which the white space left beside a neighbouring text would change
  that text's value (`<a /> <b />` first on its line) rewrites the parent instead.
- An NF-identical module is not reported as changed. Unchanged modules are returned as given, but for a reclassified one.
- Changed modules' `query` and `action` declarations take the kind classification gives them ([NF / IR](nf-ir.md#native-facts)),
  as does an unchanged module a changed classification surface reaches through imports and re-exports, reported changed
  with its text as it was (never `direct`), as warm admission re-derives it. One with an unbound read of a new export refuses KST_UNRESOLVED_IMPORT.
- Only host-issued template fragments make a batch `trusted` ([Catalog](catalog.md)); operations of
  the checked set with no operand (a text child's text and collection fields count as none) make it `checked` ([Preparation & admission](preparation-and-admission.md#project-operations-and-covered-fills)); a copied outcome is never kept.
- Route operations edit the `createRouter` table's `routes` array in its row form; a table they cannot read refuses
  `target`, a project with none KST_ROUTER_TABLE_MISSING. A row's page is the component declaration its `component` names through a
  local or a static import, or, for a lazy row the gate reads (`lazyRouteRowV1`: `lazy(() => import("./page"))` with an
  optional `{ export: "Name" }`, inline or through a module `const`, casts peeled), the declaration the target exports
  under that name; any other lazy row names no page. `route.create` writes static rows. `route.create` appends, numbers
  a colliding `derived` URL pattern's static prefix and refuses a colliding explicit one, `/` included; with `taken:
  "refuse"` (a page over a collection its fill reuses) a collision refuses KST_SOURCE_REQUEST_INVALID `invalid-path` whose `expected`
  names a free numbered path (`/tasks-2/:id`). `link` adds `{label, href}` to the nearest enclosing layout's literal
  `AppNav` items (none for `:param` or `*` paths), else reads `link: "absent"`; `route.link` does so for an existing
  row. `record` writes `info: {record}` only when the full path has exactly one required parameter;
  [Data](data.md#declarations-and-projection) admits record and list routes. `route.remove` refuses a row with children
  (KST_REMOVAL_LEAVES_DEPENDENTS `child-routes`) and removes its menu items. All refuse under `routing.pages: "files"`, naming the equivalent
  file edit; a page fill there writes the route file ([Catalog](catalog.md#filling)).
- `expression.element.insert` (host-internal; no tool admits it) inserts one expression into an
  array literal at `first`, `last`, `before` or `after` one of its elements; another target
  refuses `expression`, a sibling outside the array `placement`.
- `expression.property.set` (host-internal; no tool admits it) sets one member of an object literal to a JSON literal,
  replacing its value or adding it last, or removes it without a value; the other members keep their layout and
  comments. Another target refuses `expression`.
- `module.remove` removes only an imports-only module; any declaration or importer refuses KST_REMOVAL_LEAVES_DEPENDENTS.
- Project NF writes stay in `src/` outside `karst-programs/`; area entries may write any canonical
  non-program path. Program targets refuse route and collection operations.
- `rename` refuses a component-to-function case change, any unproven reference site (with the sites), a reserved export,
  a collision or a capture. A reference read lists exactly the sites a rename changes.

### Application projection and writes

- The projection reads the accepted head only; a dirty draft refuses KST_WORKING_DRAFT_PENDING.
- Edges come only from resolved bindings and named constructs, never from names. An absent edge is
  not evidence; `incomplete` says where edges may be missing.
- The projection is a pure function of source facts, NF, collections, catalog records and routing. Source facts read the
  snapshot's NF, routes through one reader (`sourceRouteTableV1`) for facts, pages and KST_LINK_PATH_UNROUTED; a
  signature slices the text at its parameters' and return type's spans. The read cache keeps the latest basis per target; the write path reuses its
  last projection at the same revision and an unchanged module's source facts (path and content hash) at another.
- The overview fits the result bound by filling area nodes first, then area diagnostics, then each
  other kind's longest fitting prefix. A cursor from another basis refuses KST_SOURCE_TARGET_STALE
  `projection-cursor-stale`; one of the wrong scope KST_SOURCE_REQUEST_INVALID.
- A batch saves as one revision or nothing. A refusal names its entry in `repair.params.index` and in `entries`. A batch
  is retained with refs unresolved, recipes expanded, node operation addresses resolved to node handles and grouped into
  host `nf-edit` entries (the element operations naming one element form one edit; `groupApplicationNfOperationsV1`),
  and each refactor lowered to an `nf-refactor` entry. A batch with a recipe, a group of two or more operations or a moved entry keeps
  `origins`, naming each planned entry's request entry: `{index}`, `{index, key}` for a recipe's entry, `{index,
  grouped}` for a merged element edit; any other batch has none. A retry plans the same bytes without the roster that
  issued the addresses.
- KST_APPLICATION_REFERENCE_UNRESOLVED has the closed reasons `forward`, `kind` (the entry creates nothing the field takes),
  `part`, `fold` (Application writes) and `key`. Two entries that change one object refuse KST_BATCH_CONFLICT, except
  `instance.update` entries of one instance: each applies on the instance the one before leaves (diagnostics.md).
- Entries naming a template-instance member refuse KST_SOURCE_REQUEST_INVALID with the root. `nf-edit`, `nf-refactor`
  and an update's `partFills`, `replan` and `conflicts` are host-only entry forms; the agent's tool refuses them
  (KST_SOURCE_REQUEST_INVALID). A
  node edit (the agent's grouped node operations, or a host `nf-edit`) touching a node inside a
  template instance refuses KST_EDIT_INSIDE_TEMPLATE_INSTANCE; one whose place may render more than once needs `scope: "all"`
  (KST_EDIT_SCOPE_AMBIGUOUS); a field add to a collection a template instance declares refuses KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE.

### Areas and recipes

- Area tags and records never refuse a save; area diagnostics are advisory.
- Collections take an area only by tag, assembly or module default (inferred rules: `decl:` only).
- A create's `area` tags its new root, or its assembly module's default. An `instance.create` without `area`, declaring
  no collection and not `existing-module`, copies the one area its fills' collections have in the batch's source, never
  its JSX parent's: an earlier create's `area`, else the declaration's tag, else its assembly's area, else (never for a
  part) its module default. None if one has none, two differ, the batch deletes it or left its module unprinted.
- Areas on one ancestor chain resolve to the innermost; off-chain candidates leave the node unassigned with
  `areaCandidates`. An instance root decides its members' area, ignoring member tags (`member-tag`).
- `area.delete {area, collections?}` deletes the record and its explicit members, and inferred
  members only when no kept code or entry point reaches them; otherwise it refuses KST_AREA_DELETE_REFUSED with one
  diagnostic per reason (`used`, `entry`, `template`, `inferred`, `child-area`, `split-assembly`).
  Collection members and instances declaring one stay unless `collections: "remove"`.
- `area.dissolve` keeps the area's code: every site naming the slug is retagged to the record's
  parent, or untagged without one; child records take the parent; the record goes, and its module
  too when that module holds nothing else and no earlier entry edits it.
- An `area.update` that sets `name`, `description` or `parent` on an area with no record writes a
  new record at `src/areas/<slug>.area.ts`.
- Area and member entries refuse KST_SOURCE_TARGET_NOT_FOUND `missing-target` for an unknown node, module or area,
  and KST_SOURCE_OPERATION_INAPPLICABLE when the state before them cannot take them: `area.create` of a slug that has a
  record; an `area.update` slug that already exists (areas do not merge); a parent that would make
  an area its own ancestor; any record problem on the slug; a rename or dissolve over a site that
  names several slugs or holds an invalid `@area` line; `member.tag` of a site tagged with another
  area (`member.move` moves it); `member.move` of a site with no valid tag; and a member entry on a
  node declared in a statement that declares other names (`lowerApplicationWriteV1`).
- A recipe records nothing; entries are ordinary. It lists every bad parameter at once (KST_RECIPE_PARAM_INVALID).

### Guidance and the prompt

- `get_guidance` serves exact topic and section names. A withheld topic, section or registry row is not in the
  projection: it misses as an absent one, and misses list only served names. A topic over 16 KiB with sections answers a
  read without a section with its opening and section list.
- The prompt names only manifest tools and the bridge's helpers (`load_tools` with a grouped tool,
  `update_plan` for a project role whose client is Pi); startup refuses a prompt fragment that names another
  snake_case tool. Restrictions and Solid guidance come from the serving projection `get_guidance` serves.
- An included section is the same for every posture: registering a set refuses an include of a gated section or of one holding a gated passage. A conversation with the photo tools includes from `photoTools`, which registration does not check: composing its prompt refuses there. `serving.ts` is the one `src/` module that value-imports the generated guidance corpus and the diagnostic rows;
  `get_guidance`, `explain_diagnostic`, the prompt and the generated typings reach them only through a
  `ServingProjection`, and the diagnostic guide through `registeredDiagnosticGuide`.
- The projection reads a host's posture object once; a field outside its domain, an unreadable field, a requirement
  naming an unknown field or an out-of-domain value, a malformed requirement, a withheld passage that survives removal,
  and a registry row whose `requires` disagrees with the serving contract refuse composition with a coded
  `ServingProjectionError` (`SERVING_PROJECTION_FAILURES`). An absent field is off.
- Comments reach the product agent as project data: only inside source text, in tool results and in
  the prompt's inline source, whose fence is longer than any backtick run in the file
  (`renderInlineSource`). No prompt section renders a comment as an instruction.
- Static prompt material is under 1 MiB, and composition refuses a protocol without its prompt
  rules (`missing-required-protocol-rules`).
- A grant's project facts match its snapshot head; with a client, they carry that head's app settings as `app.update` reads them (`readAppSettingsV1`), and name `src/app-config.ts` when the head holds it. At a held history-sourced start (KST_STARTUP_UPGRADE_HELD `history`) they carry no app settings, which are read from the head's NF in the session's derivation context, and the held head is in another; they carry instead `authoring-ready`'s rows, the hold row and then the refusal's (`heldStart`, at most 8, one line each), and the repair steps ([Project: Held history-sourced start](project.md#service-lifecycle)).
- A policy cannot exclude a protocol tool. The program role requires the target tools.

### Conversations

- Concurrent opens of one new name join one index row; a different row for an existing id refuses.
- A changed preset or instructions restart an idle child before its next turn; a fixed route applies per turn
  without a restart.
- The "Agent can use the app" switch refuses `app_observe` and `app_act` (KST_APP_OBSERVATION_UNAVAILABLE `app-use-off`) and leaves them in the roster, so the prompt does not change with it. No prompt rule names them: their descriptions carry both uses (checking a change, work the user asked for) and returning to `from`, and the `stopped-by-user` refusal's message says to leave the app alone unless the user asks; `app_observe`'s also reads `page.targets` and `log` and is the only text that names a saved result's `rendered.observe`.
- The agent socket releases a cancelled call's response fence and its pending id when Pi cancels it, whatever the tool (`mcp-socket.ts`); the call's operation fence still spans its settlement. `app_observe` and `app_act` keep the bridge's call timeout, which the host's deadline answers first.
- A tool outside the grant refuses KST_TOOL_OUTSIDE_CONVERSATION_GRANT; a refused command KST_CONVERSATION_COMMAND_REFUSED. A program chat refuses
  `fork` because it has a bound program: the generation record links one conversation to a program.
- A target outside a program conversation's scope refuses KST_TARGET_OUTSIDE_PROGRAM_GRANT `target-not-granted`, a program
  chat's unnamed durable create included: it is named by its root slug first.
- A service conversation's id is its Pi session id, minted by the service and passed with `--session-id`; a
  terminal-created chat takes the id Pi gives it.
- A terminal Pi claims only Helm-owned conversations (no index row, or a development row).
  Claiming an application- or program-owned one refuses KST_PROVIDER_SESSION_UNSELECTABLE `not-development-conversation`,
  which also cancels Pi's own `/resume` into it.
- The provider-session claims and the conversation index are serving's (`compose-serving.ts`).
  A `provider-session` or `detach-agent` control command first checks the attachment's credential
  in authoring (KST_AGENT_ATTACHMENT_REFUSED `unknown-attachment` or `invalid-credential`; a `claim` or
  `reserve-transition` also needs a live grant), then sends the request without its credential as
  one serving request, `providerClaims` (a detach sends `release-attachment`). Serving runs it on its
  claims, the `claim` owner check above included, and maps a conflict to KST_PROVIDER_SESSION_IN_USE.
- Agent-writer holds: a service conversation holds agent-writer mode only while one of its turns or generation runs is
  running and its grant admits the project target; the first hold enters it and the last release leaves it. A release
  waits until the conversation's attachment has no tool call in flight. While a terminal attachment exists the writer
  stays held for it, and holds neither enter nor leave the mode. The holds are authoring's, beside the source coordinator
  whose queue reads their leave condition; Helm sends `begin` and `end` by conversation id as requests.
- An application `send` during a running turn waits in a host queue of at most 32 messages,
  stored durably ([Helm](helm.md#pi-children-and-conversations)); a 33rd refuses KST_HELM_COMMAND_REFUSED
  `transition-busy`. A queued send on `classifier-then-agent` still reaches the classifier. A send a
  `cancel` overtakes before it reaches Pi or the classifier refuses KST_SEND_CANCELLED; nothing was sent.
- Nothing deletes a conversation Pi saved. A failed fork leaves no file or row
  ([Helm](helm.md#pi-children-and-conversations)); a failed development create drops its row. A Helm chat Pi never saved
  (no session file yet: a reload after create, a refused first send, a failed launch) loses its row once no client
  subscribes and no child runs it (`discardUnsaved`, `helm-session.ts`).

### Database tools

- `cleanup_database`, `data_update` and `data_remove` request a hold, or wait on one, and none can confirm it. A
  `data_update` that only fills NULL values, and a chat's change to rows only its own `data_create` calls made, write
  at once ([Data](data.md#shape-transitions-and-cleanup)); a `where` that matches no row holds nothing. None runs SQL.
- The data tools bypass access rules and fill in no `ownerField` ([Access
  rules](access-rules.md#bypasses)); a read's rows reach the model provider.
- `application_write` takes no declared renames; `confirm` or Helm answers its rename questions.

## Limits

- A program create takes no interpreter profile; `set_program_profile` applies to a saved program.
- No product-agent tool takes raw NF operations, and no operation moves a route or a module. A
  `jsx.move` within one parent usually keeps component state; to another parent it starts fresh.
- NF operation results note no site an operation left alone; a created module reports only its path.
- A unit print writes no comments; a comment by kept neighbours or a comment edit prints the module.
- `declaration.replace` must keep the declared names and category.
- Recipes come from the library only.
- No tool writes a blob field; that goes through the application or a saved server function.

## Decisions

- A `source_edit` replacement whose `oldText` is gone is skipped (`drafted`; ordered mode, dirty draft only) only when the saved file holds that
  `oldText` and the draft holds the `newText` in its place, anchored by the 32 characters on both sides; the run that
  motivated it resent a drafted `<h3>` change and needed a read and a third call. Rejected: the earlier `applied` rule,
  which counted `newText` substrings and so accepted typos, new files and `<aside>` for `<a`.

- A refused application write with exactly one reading is planned again in that reading, with a KST_APPLICATION_WRITE_REWRITTEN
  notice, because in trials models resent the refusal's own correction 25 times in one day of runs. The
  refusing validator names the reading and the coordinator replans, so no rule duplicates validation. Rejected:
  normalizing inside each validator, which bypasses the validators that run after it; identifying the site by request
  path, which every validator would have to carry.
- An `application_write` whose entries name a collection before the entry that creates it runs that entry first, and a
  `{ref: n}` naming its own entry where one earlier collection fits is that collection, each with a notice: the only
  reading the write has, and the one the runs sent again by hand. Rejected: refusing with the move (a resend per
  write), and renumbering references across a move (a reference names an index the model chose).
- A project chat's preview assumes the project when `target` is absent at the first file operation: agents omit it, and
  a late program target cannot have previewed its own files, since project and program write membership are disjoint.
  Rejected: requiring `target` before the files, which the prompt's "omit target" guidance defeats.
- A streamed save paints its own plan before it commits: its text shows 85-95 ms sooner, for serving 23-35 ms later.
  Rejected: the call's candidate painting past the save's arrival, which paints only when that candidate already runs.
- A save with no durable trace settles as not saved when another invocation meets it, since hosts own ids and a model
  that lost one has no other way out. Rejected: saving the plan there (lands a Helm gesture outside its hold); running
  the call past a notice (double-applies a redo of an edit the draft holds).
- [Each settled invocation](#working-drafts) is its own content-addressed record, so a write stores only what changed.
  Rejected: keeping the last N results; storing a `saved` result before the reply.
- [Repairs](#auto-repair-1) are a fixed private rule list and import planner, so order and output are deterministic.
  Rejected: per-parser repairs, which scatter policy and leave order implicit.
- Globals never rebind to project or package providers: a new export named like a global would silently change another
  file that reads it freely, and warm preparation, which does not revisit that file, would diverge from cold recovery.
  Rejected: a free-name index for warm re-derivation.
- Conversations are project-owned: every Pi Karst launches uses the project store, each conversation addressed by its own id. Rejected: one server-side selected conversation per tab, which cannot show an application chat and a program chat at once.
- A [working-state](#conversations) record whose content an open cannot read (chats, a target's drafts and call records, Helm run markers, provider session claims) is moved aside and starts empty, with a notice: a format bump of such a record costs only that state, and the move deletes nothing. Rejected: failing the start, which locks the person out of a project whose code, history and database are intact; durable records still fail it.
- [Agent-writer holds](#conversations-1) last only while a turn or run runs (a terminal's, unseen, always). Rejected: a
  chat's whole attachment (blocks human saves while Helm idles).
- What the agent is taught is one projection of the deployment posture, composed through the one module that reads the
  generated corpus, so it is never taught an API its deployment does not serve. Rejected: filtering each channel on its
  own flag check, which leaves an unfiltered channel teaching the ungated surface.
- A write's `confirmation-required` returns to the agent, which shows the reasons and relays the exact `{assessmentId,
  reasons}` on a yes. A `data_update` or `data_remove` hold in a chat instead keeps the call open on its tool row's
  card ([contract](#database-and-dependency-tools)). The chat's `data_update` and `data_remove` calls run one at a
  time in the order they start, so calls sent together each ask in turn; after the person declines one, the calls
  waiting behind it run nothing and refuse KST_DATA_CHANGE_REFUSED `refused`, naming it. Rejected: refusing a call
  sent while another waits, whose refusal reached the agent with the answer and was never retried. The host proves
  which change a consent covers, not who gave it, which the disposable-dogfood trust class accepts. Rejected:
  returning a row hold at once, which ends the agent's turn while the person decides.
- A [Helm projection write](#application-writes) without the hold runs no request that has no outcome. Rejected: saving
  it (lands the person's gesture in the agent's turn).
- A save's commit records its invocation key, which every retry asks; nothing is written before the commit. Rejected:
  a pending plan written before each save and settled from history (`reconcile`), a state write per save.
- [Auto-repair and auto-reprint](#auto-repair) are opt-in span edits: stored source stays the agent's. Rejected:
  printing the whole project (reformatted, dropped comments in untouched files).
- [NF operations splice](#nf-operations-1) changed units and transfer source rows. Rejected: printing changed modules
  whole (rewrites hand formatting, stales the agent's copy).
- Edits of existing code have one authoring path: the source grammars and NF operations, with cross-site refactors as NF
  operations over the one reference analysis `application_read` also serves; the classifier's source facts live in
  modules that import no protocol. Rejected: a separate semantic query, read and write protocol, whose single-site
  operations were text-equivalent.
- `bash` lands an exit-0 script's `/project` writes as one `source-edit` mutation through normal admission, and a
  non-zero exit discards and lists them, since a failed script may have written part of a multi-file change. Rejected: a
  read-only shell, which leaves `sed -i` and heredoc edits to a second call in another grammar.
- A `bash` submit carries the observed draft as `expectedDraft`, and Pi runs `bash` sequentially, because every landed
  file is a whole-file write and Pi runs a turn's calls in parallel. Rejected: the last submit wins, which overwrites a
  parallel call's edit.
- just-bash runs with `defenseInDepth: false`: its process-wide patches and loader hooks would run in the host process
  beside the module executor's hooks; the boundary is the mounted filesystem and the network enforcement. Rejected:
  keeping it on as a secondary layer.
- Batch [JSX placement](#application-writes) takes element addresses, to insert inside any element or by a sibling.
  Rejected: ComponentRef first or last only (a root's ends).
- [`moved`](#application-writes) resolves from the saved roster every settled save has. Rejected: reading the saved
  projection per move (a derivation whose refusal drops `moved`).
- The default prompt scaffolds with `template_search` and `application_write` first and finishes by hand, since trials
  that were not asked for templates made no template calls. Rejected: a separate scaffolder variant (all should scaffold).
- The prompt ends a turn on what the user can do or see, naming saving, delivery or testing only on failure, a blocker
  or a question, since reporting them apart from what the user sees closed all three live runs on "saved, not
  verified". Rejected: that report; stripping the phrases.
- A model schema has no `$defs`: OpenAI pays a `$ref` per use. Rejected: a per-tool use count (`Fill` twice).
- `application_write`'s operations are a named type: fewer malformed calls, cheaper runs. Rejected: one merged object.
- A short handle without `base` refuses, as the user ruled: it names no revision, so after a save renumbers site ids it can name another element, and a notice after the write does not undo the edit. Rejected: joining it to the one site at the head that has it, built after one luna trial stopped at the old refusal; no run exercised the join.
- A printed short handle carries an 8-hex tag of its whole handle and joins only the base that gives that handle: an untagged short handle read before a save, sent beside a later read's base, named whatever site has its id now. Rejected: dropping short handles for whole handles, which undoes their read-cost cut (element lists about 8x larger) where a tag costs 9 characters a row.
- A [cancelled call](#conversations-1) of any tool releases its response fence at once: the MCP SDK sends no reply for a cancelled call, and attachment retire waits on the fence, so a `source_edit` cancelled when Pi ends mid-edit held the service's close. A mutation's outcome stays recoverable through the bridge's recovery record and the proxy's outcome-unknown refusal, neither of which needs the reply. Rejected: waiting for the call's own answer, which the SDK drops; releasing only held and app calls.
- The prompt points the agent at guidance to read on demand, when unsure or refused, not before its first write, except
  the data and server sections an app with records reads first: on luna on-demand reading saved after 2.5 fewer
  requests, but without the records line 3 of 5 equipment trackers kept their records only in memory. Rejected: a
  read-first list for every app; pasting the guidance into the prompt (`guidance-inline`, no measurable gain).
- `app.update`'s `navLayout` is a property of `app` in `src/app-config.ts` that `AppNav` takes when its instance sets no
  `layout`: in a 42-trial sweep no model set the shell's layout, which needs an `instance.update`, while almost every trial
  sent `app.update`. Rejected: `app.update` editing the AppShellNav instance's `layout` slot, which needs exactly one shell
  and a second owner of the instance's fills.
- A field add renames or removes enum values through `rename` and `remove` beside its `values`, and a renamed value's
  rows take `map-value` unasked: in 4 of 4 volunteer-rota trials models sent `collection.field.add` with the new value
  list, and a rename to a fresh value keeps every row's meaning, while a removal still asks the person. Rejected: a
  dedicated `collection.field.update` operation, a second entry point to the same owner write and list updates.
- A rename that maps two or more enum values onto one new value saves as sent with KST_FIELD_ADD_ENUM_VALUES_MERGED:
  the refusal's rename form asks to fill each placeholder with a value in `values`, so filling two with one value is a
  likely reading, and the person ruled that it merges. A rename onto a value the field keeps saves the same way, as the
  person ruled for that case on its own (it used to refuse and name `remove`, which asks about the rows). Rejected:
  refusing either, or asking the person about their rows as a removal does.
- An NF node operation's node is one address string: in luna trials models sent `{kind: "node", path, id}` objects with
  an address, a roster id, a `decl:` id or `?` as `id`, which the schema offered and no read returns. Rejected:
  unwrapping an address from a handle's `id` (the client validates the schema before Karst sees it).
- A whole address of the basis roster that names no member refuses, as the user ruled: the one site of its module with
  its site id is an element the agent never read. Rejected: writing to it with KST_ADDRESS_RESOLVED, unused in any chat.
- A collection write with exactly one reading is planned in that reading with a KST_APPLICATION_WRITE_REWRITTEN notice
  instead of refused, as the user ruled: a relationship's `hasMany: false` or `on: "id"` dropped, a new snake_case collection
  name camelCased, and an enum value left out removed when no record holds it, which the save checks; an identical field
  re-add is unchanged; in luna runs bab75f, 08d49a and 6cf4c5 these forms were about 17 refusals, each resent in the one
  reading. Rejected: refusing them with a better message; guessing where a form has two readings (`hasMany: true`, a
  held value, a value a template instance names, an `on` other than `"id"`); a notice code of their own beside the shared rewrite notice.
- A call of a plain parameter of an inline `Errored` fallback without a `this` parameter draws no `unknown-callee` mark: Solid passes exactly its error accessor and `reset`, which run no project code, and catalog templates and guidance print `error()` there. The caught value is the project's, so the accessor's call keeps the mark wherever the declaration itself may call it, or hands it to an event handler, a `ref` or a JSX child: it draws none only as an argument, an operand, a statement, another attribute's value or, once a member is read from it, a JSX child. Rejected: trusting every Solid control's callback parameters (`For`, `Show`), which can carry a project value; changing the fallback the templates print; marking every call on a call's result, which marks everyday code and has no design.
- The [`Now:` line](#tool-roster) rides on each message of the model request, not in the system prompt, so the cached
  prefix holds across days. Rejected: a stored per-turn message, which every transcript reader would have to skip.
