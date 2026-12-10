# Project

## Scope

A Karst project is an ordinary npm or pnpm package with a root `karst.config.json`. Project
owns:

- the project root, its configuration file, its `.env` file and how a saved change to it reaches
  the running app, and the `.karst/` state directory;
- the project service: one foreground process per project that opens, serves, restarts, resets
  and stops everything the project runs;
- the project mutation lease and the control, agent and browser endpoints;
- the `karst` command line;
- the activity bus, the `karst start` terminal output and `.karst/logs/activity.log`;
- the source mode: folder-sourced or history-sourced;
- packages: dependency files as accepted source, the release check, the import rule, the
  dependency transaction and its approval, the Karst installer and URL-import vendoring.

It hands accepted dependency files and the opening revision to
[Accepted history](accepted-history.md); prospective revisions to
[Preparation & admission](preparation-and-admission.md); delivery, publication, promotion and the
browser gateway's serving behaviour to [Client delivery](client-delivery.md); the application host
and module executor to [Execution](execution.md); the project database and database cleanup to
[Data](data.md), storage to [Storage](storage.md); product-agent tools, attachments and
conversations to [Authoring surface](authoring-surface.md); the browser runtime image, its sandbox and its durable
`node_modules` mount to [Browser runtime](browser-runtime.md); and Helm's settings, restart and
reset controls to [Helm](helm.md). How installed packages are built belongs elsewhere: the client
resolver and the CommonJS wrapper (`cjs-module-lexer`) to [Client delivery](client-delivery.md);
server package selection and KST_SERVER_MODULE_UNAVAILABLE `package-unavailable` to [Execution](execution.md).

Packages:

- `packages/project-service/src/`: `project-root.ts` (root and configuration acceptance),
  `definition.ts` (configuration schema), `configuration-resolution.ts`, `configuration-drift.ts`,
  `configuration-settings.ts`, `configuration-commands.ts`; `project-service.ts` (lease-owning
  service shell), `node-project-service.ts` (the composition root), `runtime.ts` (the runtime
  opening and authoring's composition), `compose-serving.ts` (serving's composition),
  `runtime-boundary.ts` (the ports between them), `service-idle.ts` (the idle trim); `mutation-lease.ts`, `locked-mutation-lease.ts`, `project-ipc-paths.ts`;
  `control-protocol.ts`, `control-server.ts`, `inspect-stopped.ts`; `activity.ts`,
  `agent-prompt-log.ts`; `source-mode.ts`, `session-composition.ts`, `paused-binding.ts`,
  `history-workspace-coordinator.ts`; `project-dependencies.ts`, `dependency-derivation.ts`,
  `dependency-files.ts`, `dependency-transaction.ts`, `dependency-browser-runtime.ts`, `url-vendoring.ts`;
  `project-upgrade.ts`, `project-instance-identity.ts`, `project-endpoints.ts`; `project-env.ts`,
  `project-secrets.ts`; `photo-tools.ts`;
  `catalog-records-write-back.ts`, `tree-catalog-records.ts`.
- `packages/cli/src/`: `bin.ts` (dispatch), `create.ts` and `create-templates.ts`, `upgrade.ts`,
  `eject-command.ts`, and `project/` (`commands.ts` for `start`, `dev-output.ts`,
  `agent-command.ts`, `inspect-command.ts`, `history-command.ts`, `confirm-command.ts`,
  `project-reset.ts`).
- `packages/dependencies/src/`: `lockfile.ts`, `release.ts`, `identity.ts`, `resolver.ts`,
  `installer*.ts`, `vendor.ts`, `files.ts`, `diagnostics.ts`.
- `packages/os/src/`: the operating-system ports (`index.ts`) with one Node implementation
  (`node/`) and in-process test implementations (`testing/`); `photo-search.ts` (the photo search
  contract and the Unsplash client).

## Contract

### Project root

The project root is the canonical real path of the current directory. `locateProjectRoot`
canonicalizes it; `acceptKarstConfiguration` reads `<root>/karst.config.json`;
`validateProjectRoot` does both and returns a `ValidatedProjectRoot` (root, configuration path,
`.karst` path, sockets directory, control socket path, parsed configuration).

### Configuration

`karst.config.json` is a closed JSON object (`KarstConfiguration`, parsed by
`parseKarstConfiguration` in `definition.ts`). Unknown keys refuse. `data`, `data.database.kind`,
`agent` and `agent.protocols` are required. Project owns the file, its
acceptance and the key table; the behaviour each key selects belongs to the spec named. `auth` is
closed to `enabled`, `signup`, `oidc`, `mail` and `roles`.

| Key | Values (default) | Behaviour |
|---|---|---|
| `admission.confirmations` | `true` · `false` · `{ enabled: true, removals?, blastRadius? }` (`false`) | Hold risky changes for confirmation; [Preparation & admission](preparation-and-admission.md). |
| `admission.typeChecker` | `"tsrs"` · `"strada"` (tsrs; Strada and only Strada in the browser runtime) | The checker whose verdict gates admission; [Preparation & admission](preparation-and-admission.md#type-checking). |
| `admission.effectsAnalysis` | boolean (`true`) | Run effects analysis at admission; `false` is recorded in the admission configuration (and so in the revision encoding) and `true` is not; startup-bound. Off, every server function gets the open authority and a version from its reference reach ([Effects](preparation-and-admission.md#effects)). With `admission.confirmations` on, the start logs one `verification` warning that `external-auth-effect-widening` cannot fire. [Preparation & admission](preparation-and-admission.md#configuration). |
| `agent.protocols` | non-empty list of registered protocol ids (required) | Authoring protocols; [Authoring surface](authoring-surface.md). |
| `agent.instructionSet` | list of registered instruction option ids (`[]`), at most one per group | Agent instructions: every conversation's at each attach, except a Helm chat's, which keeps the options it was created with; [Authoring surface](authoring-surface.md#configuration-and-composition). |
| `agent.programChatProjectSource` | boolean (`true`) | Program chats may edit project source; [Authoring surface](authoring-surface.md). |
| `agent.network` | `"full"` · `"allowlist"` (`"full"`) | Network reach of the agent's own tools (`curl` in `bash`, Claude's web tools); `"full"` also gives a Pi conversation its provider's web search, and the agent the photo tools where the host has photo search ([Photo search](#photo-search)); [Authoring surface](authoring-surface.md). |
| `agent.networkAllow` | list of URL prefixes (`[]`) | Prefixes `"allowlist"` permits; kept under `"full"`. Each entry is an absolute `http:` or `https:` URL with a host and no credentials, query or fragment, in canonical form (`new URL(entry).href` equals the entry, or the entry is a bare origin without a trailing slash); no `;`, `\`, or percent-encoded `/`, `.` or `\` (KST_CONFIGURATION_INVALID `malformed-network-prefix`). `"allowlist"` with `[]` permits nothing. |
| `agent.networkRelay` | boolean (`false`) | Browser runtime only: route the agent's `curl` over the configured guest network relay; [Browser runtime](browser-runtime.md). |
| `auth.enabled` | boolean (`false`) | Mount end-user sign-in; [Data](data.md#end-user-identity). On the browser-runtime profile sign-in is by password only (resolution refuses SMTP mail and OIDC; the parser accepts both). Startup-bound; changes no artifact, so it stays out of the admission configuration. |
| `auth.mail` | `"console"` · `{ host, port, from }` with `port` an integer 1-65535 (absent: no email codes) | Where email codes go; [Data](data.md#end-user-identity). `"console"` prints to the terminal. SMTP credentials are `KARST_AUTH_SMTP_USER` and `KARST_AUTH_SMTP_PASSWORD` in `.env`, never keys here. SMTP refuses KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED on the browser-runtime profile. Startup-bound; read only with `auth.enabled: true`. |
| `auth.oidc` | list of `{ id, discoveryUrl, clientId }` (`[]`) | OIDC providers; [Data](data.md#end-user-identity). `id` is lowercase letters, digits and `-`, starting with a letter, unique in the list (`duplicate-oidc-provider`); `discoveryUrl` is an absolute `http:` or `https:` URL without credentials. The client secret is `KARST_AUTH_OIDC_<ID>_CLIENT_SECRET` in `.env` (`<ID>` uppercased, `-` as `_`), never a key here. A provider refuses KST_BROWSER_RUNTIME_OIDC_UNSUPPORTED on the browser-runtime profile. Startup-bound; read only with `auth.enabled: true`. |
| `auth.roles` | list of names (`[]`) | App roles an admin grants; [Accounts](accounts.md#store). At most 64 names, each lowercase letters, digits and `-`, starting with a letter, at most 64 characters (`malformed-identity`) and unique in the list (`duplicate-role`); `author` and `admin` refuse `reserved-role-name`. Startup-bound; read with auth enabled or disabled, since a save adding an access rule that names a role outside the list and outside those two refuses KST_COLLECTION_ACCESS_INVALID `unknown-role`. Removing a role leaves its accepted rules accepted, admitting no one, and a start names them ([Accounts](accounts.md#mount-and-start)). |
| `auth.signup` | `"invite"` · `"open"` (`"invite"`) | Who may create an account; [Data](data.md#end-user-identity). Startup-bound; read only with `auth.enabled: true`. |
| `authoring.autoRepair` | boolean (`false`) | Apply safe repairs; [Authoring surface](authoring-surface.md#auto-repair). |
| `authoring.autoReprint` | boolean (`false`; implies `autoRepair`; with an explicit `autoRepair: false` refuses `conflicting-authoring-settings`) | Reprint in canonical form: project saves, and program saves, operation batches and template fills, each for the modules it changes; [Authoring surface](authoring-surface.md). |
| `authoring.nativeFilesystem` | boolean (absent: history-sourced) | `true` selects a folder-sourced project; this spec, Source modes. |
| `authoring.previewImpact` | boolean (`false`) | A dry run computes its project impact; [Preparation & admission](preparation-and-admission.md#authored-index-and-impact-model). Startup-bound; changes no artifact, so it stays out of the admission configuration. |
| `authoring.warmUp` | `"background"` · `"first-use"` (`"background"`) | When one-time warm work runs; this spec, [Service lifecycle](#service-lifecycle). Startup-bound; changes no artifact, so it stays out of the admission configuration. |
| `data.database.kind` | `"pglite"` · `"postgres-managed"` · `"sqlite"` (required) | Database lifecycle; [Data](data.md). `"sqlite"` enters the admission configuration as `databaseEngine`, so PGlite and managed Postgres keep equal digests. |
| `data.database.removedData` | `"retain"` · `"delete"` (`"retain"`) | Storage of removed fields and collections; [Data](data.md#shape-transitions-and-cleanup). |
| `data.database.commit` | `"transaction"` · `"autocommit"` (`"transaction"`) | How an HTTP handler or a server function saves when its body has no commit directive; `"autocommit"` is recorded in the admission configuration; [Data](data.md). |
| `delivery.ssr` | boolean (`false`) | Server rendering; [Client delivery](client-delivery.md). |
| `delivery.authoredSourceMaps` | boolean (`false`) | Authored source maps; [Client delivery](client-delivery.md). |
| `entry` | canonical module path under `src/`, not inside `routing.directory` when `routing.pages` is `"files"` (`src/app.tsx`) | The client entry resolver's preferred module; [Client delivery](client-delivery.md). |
| `execution.defaultExecutor` | `"esm"` · `"interpreter"` · `{ client, server }` (`{ client: "interpreter", server: "interpreter" }`; `{ client: "esm", server: "interpreter" }` refuses `unsupported-executor-pair`) | Module executors; [Execution](execution.md). |
| `execution.interpreterProfile` | `"relaxed"` · `"strict"` (`"relaxed"`) | Interpretation profile; [Execution](execution.md). |
| `execution.nodeBuiltinImports` | boolean (`false`) | Authored `node:` imports on a native project; [Authored dialect](dialect.md#modules-and-imports). |
| `execution.attachmentHooks` | boolean (`false`) | Compile dormant attachment hooks; [Execution](execution.md). |
| `execution.reactiveJournal` | boolean (`false`) | In-browser reactive journal; [Execution](execution.md). |
| `execution.previews` | boolean (`true`) | Admitted previews of changes; [Client delivery](client-delivery.md). |
| `execution.partialComponentPreviews` | boolean (`true`) | Previews of unfinished components and stylesheets; [Client delivery](client-delivery.md). |
| `execution.partialPreviewFence` | boolean (`false`) | The app takes no input while a partial component preview shows; [Client delivery](client-delivery.md). |
| `execution.runtimeTracking` | boolean (`true`) | Observe rendered authored elements; [Classifier](classifier.md). |
| `packages.approval` | `"none"` · `"explicit"` (`"none"`) | Hold dependency changes that add a package name; this spec, Packages. |
| `routing.directory`, `routing.pages` | canonical directory · `"files"` \| `"explicit"` (absent: no routing) | Route directory and page-tree owner; [Client delivery](client-delivery.md). |
| `style.nfCandidateDiscovery` | boolean (`false`) | Karst class discovery; [Styling](styling.md). |
| `style.catalogCss` | `"prebuilt"` · `"compiled"` (`"prebuilt"`) | Catalog stylesheet source; [Styling](styling.md). |

`resolveProjectAgentConfiguration` (`agent-composition.ts`) resolves the protocols and instruction
set against static registries and yields a configuration digest (`b3:`). The configuration bound at
startup is the running configuration for the whole service lifetime.

`karstConfigurationSettings` projects one row per key (default, written, running, editable, and `common: true` on
the rows Settings shows open) for Helm, `agent.instructionSet`'s options and groups from the instruction-set registry; `createProjectConfigurationCommands`
writes the file. Locked rows (`data.database.kind`, `authoring.nativeFilesystem`, `agent.protocols`, `entry`,
`routing`) are not writable through it.

### `.karst` layout

| Path | Holds |
|---|---|
| `state/accepted-history/` | Accepted history ([Accepted history](accepted-history.md)). |
| `state/source/` | Source blobs and acknowledgement (folder-sourced). |
| `state/lifecycle/` | Database and local-process lifecycle records, including `postgres-managed.password`, the managed database's credential. |
| `state/conversations/` | Conversation records ([Authoring surface](authoring-surface.md)). |
| `state/library-extensions/` | Recent library extension builds, reused by a later start. |
| `state/dependency-edits/<ms>/` | Dependency files edited while the service was stopped, during the start install (see Packages). |
| `state/records-file.json`, `state/records-edits/<ms>/` | The `karst.records.json` last written and each module's named digests; out-of-band edits of that file (see Source modes). |
| `state/project-instance.json` | The Project Instance Identity. |
| `state/agent-provider.json` | Last non-secret agent harness, thinking and model selection; no model when the launch took the default. |
| `state/classifier.json` | Classifier settings (kept by Reset). |
| `state/auth/` | The end-user account store (kept by Reset). |
| `storage/signing.json` | Storage grant signing material, kept across host replacement ([Storage](storage.md)). |
| `outcomes/` | Agent request outcomes and working drafts. |
| `runtime/pglite/`, `runtime/processes/`, `runtime/application/` | The PGlite data directory, process state, application host candidates. |
| `claims/mutation.sock` | Mutation-lease publication. |
| `sockets/control.sock`, `sockets/agent.sock`, `sockets/pglite.sock` | Control, agent and database endpoints. |
| `logs/activity.log`, `logs/agent-prompts/` | Activity log and agent prompt copies. |
| `tmp/` | Private scratch (mode `0700`), including ephemeral agent files. |
| `claude-session-profiles/<attachment-id>/` | One Claude attachment's profile (mode `0700`): its transcripts, and symlinks to the user's Claude `.credentials.json` and `settings.json`. |
| `opening.json` | History-sourced opening, removed once the opening is durable. |
| `opening-history.sqlite` | The browser runtime image's seeded accepted history ([Browser runtime](browser-runtime.md)). |
| `starter.json` | The starter `karst create` recorded (`karst.starter.v1`). |
| `vendor/` | Vendored URL imports and `vendor/lock.json` (dependency files). |
| `upgrades/before-*/` | `karst upgrade` backups. |
| `reset-pending` | Present while a reset is incomplete. |

When the `claims/` or `sockets/` addresses would exceed the socket path limit (107 bytes on Linux, 103 on macOS),
only they move to `/tmp/t<uid>-<sha256(root)>/`, private to the current user. Durable state stays under `.karst/`.

### Commands

`karst` is the project-local executable (`node_modules/.bin/karst`). Generated package scripts
call it: `start`, `agent`, `karst:inspect`, and for folder-sourced projects `dev:native`
(`vite`), `types` and `build`.

| Command | Effect |
|---|---|
| `create [dir] [--example <name>] [--use-pnpm \| --use-npm] [--no-native-filesystem]`, `create [dir] --from-backup <backup.zip>` | Generate and install a project, or make one from a karstbox backup. |
| `upgrade [dir]` | Install the running release into the project and re-admit its source. |
| `start [--port <n>] [--host <ipv4>] [--reset]` | Run the project service in the foreground. |
| `inspect` | Print the running service's status, or the stopped project's status. |
| `agent [--harness pi\|claude] [--model <id>] [--thinking <level>] [--continue \| --resume] [<prompt>...]` | Attach a terminal agent to the running service. |
| `confirm <operation-id> [--choices <json>] [--renames <json>]` | Consent to a held operation: an id `dep1_b3:<32 hex>` names a dependency change, `dbc1_b3:<32 hex>` a cleanup (matched against the retained preview); any other id is matched against the status confirmation (a workspace `patchId` in phase `awaiting-confirmation`, or a working-draft operation). `--choices` answers misfits, `--renames` rename questions. |
| `history`, `view`, `restore` | Revision metadata, viewing selection and restore ([Accepted history](accepted-history.md)). A revision is `--revision <id> --record <id>` or `--at <ref>` (`#N` or a hex prefix; [Revision handles and refs](accepted-history.md#revision-handles-and-refs)), never both; a `milestone`, `latest` or `view` target of `view` or `restore` refuses either. |
| `reprint [<module-path>...]` | Reprint modules in canonical form, in chunks of at most 64 paths, each its own accepted change; it stops at the first chunk neither accepted nor unchanged. |
| `db cleanup [<plan-id>]` | Inspect or request database cleanup ([Data](data.md)). |
| `types` | Regenerate `karst-env.d.ts` from `src/` (folder-sourced only). |
| `eject <outDir> [--name] [--revision <id> --record <id>] [--native [--karst-compatible] [--database sqlite\|postgres]] [--composition base\|attachments]` | Write an accepted revision to a folder. |
| `replay accepted <projectId> (--request <requestId> \| <exact selector>)` | Read-only accepted-history replay ([Accepted history](accepted-history.md)). |

Outside the browser runtime, and unless `NODE_COMPILE_CACHE` or `NODE_DISABLE_COMPILE_CACHE` is set, every command
enables Node's compile cache in one directory per release version under the temporary directory, which a reboot
clears: `<tmpdir>/karst-node-compile-cache/<version>` (`enableReleaseCompileCache`,
`release-compile-cache-dir.ts`). It passes the directory to the processes and Workers it starts. The directory's
`release.json`, replaced whole, lists the release roots that ran that version; each command deletes every other version's directory none of whose roots still holds
that version. A directory it cannot delete, or a malformed `release.json`, never fails the command.

Usage errors exit 2. Project command failures print
`KST_NAME: <message> [fault=… repair=… params=…]` and exit 1 (`reportProjectError`,
`command-common.ts`). An uncoded error prints with reason `uncoded-failure`, whatever its cause:
as KST_PROJECT_HOST_OPERATION_FAILED for `start`, and as KST_CONTROL_CONNECTION_FAILED for `inspect`, `history`, `restore`, `reprint`, `confirm`,
`agent` and `db`. An error that escapes a project command to the bin boundary
(`renderBinFailure`, `bin.ts`) also prints as KST_PROJECT_HOST_OPERATION_FAILED `uncoded-failure`, except the browser
runtime's `process.exit` unwind (`ProcessExit`), which a failed `start` throws after printing its own line: the boundary
prints nothing for it, so that line stays the service process's last. Eject refusals print
one `KST_NAME <message>` line per diagnostic. An uncaught error of another command prints
`karst <command>: <message>`.

### Service interface

`startNodeProjectService(project, input, dependencies)` (`node-project-service.ts`) is the sole
production composition root. `input` carries the invocation-only browser port and host, the caller's
activity bus and the lifecycle supervisor. It returns `RunningNodeProjectService`: the validated
project, the mutation, control and agent socket paths, the browser URL, `status()`,
`swapInstalledLibraries()` and `close()`.

`createProjectService` (`project-service.ts`) revalidates the supplied root, acquires the mutation
lease or takes over the one its caller acquired, verifies it, then runs a
`MutableProjectStateOpening` (`open` / `rollback`). `close()` quiesces mutable state, then
releases the lease; a rejected state close keeps the lease and may be retried.

The runtime opening's `open()` joins two compositions: `composeAuthoring` (`runtime.ts`: history,
the lifecycle, programs, the agent server and the control handler) and `composeServing`
(`compose-serving.ts`: the browser listener and gateway, auth, the control channel and Helm). They
reach each other only through the ports `runtime-boundary.ts` types: requests, events and posts;
a request's `AbortSignal` stays a signal on one thread. Serving sends `resources`, one at a time, only while a page reads
`/__karst/project/resources` ([Helm: Browser routes](helm.md#browser-routes)); authoring answers each process it started,
keyed by its launch: a host child its own `resources` line, a checker process its `/proc/<pid>` figures on Linux and
`not-reported` elsewhere, each within 1 s or `not-reported` (`process-resources.ts`). The lifecycle supervisor is serving's:
authoring's restart and reset routes reach it as `ServingPortsV1.lifecycle` (`requireReset` a request, `request` a post).
A failed open and `close()` run one close routine in one order; a retried close skips the steps that completed. An error
crossing a port is rebuilt as a project diagnostic only if its code and repair are recognized, or else arrives uncoded.

The boundary mode (`KARST_BOUNDARY_MODE` or `dependencies.boundaryMode`, `boundary-mode.ts`) says
where the two compositions run; unset is `worker`, natively and under the browser runtime profile,
and another value than `direct`, `loopback` or `worker` refuses the start with
KST_RUNTIME_OPERATION_FAILED `boundary-mode`. `direct` joins them on one thread. `loopback` crosses
every port over a `MessageChannel` on the same thread, every value cloned. `worker` composes serving
on the main thread and runs the service's start in a Worker (`serving-thread.ts`,
`authoring-worker.ts`; a release starts `dist/authoring-worker.js`): a Node Worker named
`karst-authoring` natively, a guest thread under the browser runtime profile
([Browser runtime](browser-runtime.md#processes)). The main thread loads serving's modules only, not
`runtime.ts`, and the Worker loads no serving composition. Serving takes the inputs `direct` gives
it under the same profile: the profile's origins (`KARST_BROWSER_*`), its environment file and the
same tool flags. The Worker holds the lease, history, the dependency state, the authorities, the
agent server and the host children, so tool calls reach it over `agent.sock`. Its input is
`workerData`: a dependency that is not data (a function or a non-plain object) refuses the start
with KST_RUNTIME_OPERATION_FAILED `authoring-worker`. Module-valued dependencies cross as module
URLs in every mode: the export port (`exporterModule`, the release's `dist/karst-export.js`) and
source mode's package linker (`sourceRuntime.linkModule`). Its two ports, the boundary channel's and
the service channel's, are its first message, transferred by `postMessage` right after the Worker is
constructed; the Worker opens no channel before it arrives. Natively the Worker's heap ceiling is
the main thread's `heap_size_limit` with a 4 MB stack: the young generation, 192 MB unless
`KARST_AUTHORING_YOUNG_GENERATION_MB` names 24, 48, 96, 384 or 768 (three semi-spaces of a power of
two, the sizes V8 applies unrounded), and the rest old generation; another value refuses the start
with KST_RUNTIME_OPERATION_FAILED `authoring-worker`. A guest thread takes no limits. `close()` settles once the Worker exited. It waits 30 s for
the Worker's close, then terminates the Worker, closes serving on the main thread and rejects with
KST_RUNTIME_OPERATION_FAILED `authoring-worker`. A Worker that dies during the close rejects it with
that KST_RUNTIME_OPERATION_FAILED. A close that answers a failure leaves the Worker running with
what it kept, the lease included, as `direct` mode keeps it, until the process exits.

A Worker that fails (an uncaught error, `ERR_WORKER_OUT_OF_MEMORY`) or exits unasked is reported as
KST_RUNTIME_OPERATION_FAILED `authoring-worker` on the activity bus and, with the main thread's other notes, on Helm's
feed. Serving keeps its active release and holds delivery with KST_AUTHORING_STOPPED (KST_AUTHORING_STOPPED_NOT_RESTARTED when nothing
restarts it, below) carrying the reason:
snapshots and release assets keep serving, every open event stream carries each hold as a `hold`
event and stays open, so its page shows the hold at once, before the restart closes the gateway
([Browser feed](client-delivery.md#browser-feed-and-installation)); a stream opened later answers
the hold. A server render or a server call, whose host child ended with the Worker, fails
coded (the document's bootstrap KST_SSR_BOOTSTRAP_UNAVAILABLE `host-unavailable`; a call the hold's code at once when nothing
was sent, KST_AUTHORING_OUTCOME_UNKNOWN when it may have reached the host). Every request that needs authoring answers
the hold's code: author routes and the service's own requests (HTTP 503), control commands, and Helm's,
which Helm turns into a coded refusal with a notice. A request in flight at the death answers
KST_AUTHORING_OUTCOME_UNKNOWN (outcome unknown), except a read, which answers the hold's code: an author route without a
body, or a control `status()` or `inspectDatabaseCleanup()`. The
service then asks its supervisor to restart (KST_AUTHORING_STOPPED `restarting`; `karst start` closes and starts
it again, which recovers the lease, the socket directories, history and host children as after a
process death). A death after the Worker's start answered but before `karst start` printed its startup block fails
the block's `status()` read; when a restart or reset was asked for before the read failed, `karst start` prints no
block and takes that request, otherwise it ends with the read's error (the hold's code after a crash loop). When serving's end of the boundary channel fails outside the close order, serving
waits up to 1 s for the Worker's own `error` or `exit` (a dying Worker's port closes first), which
names the death when it arrives. Otherwise serving's end failed on its own (a message it cannot
read): serving terminates the Worker, and that death takes the same path, named by the channel's
failure, since Chrome fires no port `close` to tell the other end. A second death of the same
project's Worker within 60 s in the process (KST_AUTHORING_STOPPED_NOT_RESTARTED
`crash-loop`), or a service without a supervisor (KST_AUTHORING_STOPPED_NOT_RESTARTED `no-supervisor`), is not restarted: serving
stays held, and the repair (`restart-service`) is to restart the service by hand, since Helm's
Restart needs the authoring side. Under the browser runtime profile Helm's Restart is the page's
restart of the whole runtime, so it is the repair there, and `no-supervisor` does not arise
([Browser runtime](browser-runtime.md#page-lifecycle)).

### Mutation lease

`acquireProjectMutationLease` returns a `ProjectMutationLease` bound to the canonical root, its
socket path and the root directory's `(dev, ino)`. On Linux it binds an abstract Unix socket named
from `sha256(root \0 dev:ino)` and publishes `claims/mutation.sock`; both listeners refuse every
connection. The browser runtime profile and macOS take the process lock `karst/mutation-lease/<root>` instead, at
a nominal socket path (`locked-mutation-lease.ts`); macOS refuses a held lock at once, the browser waits up to 6 s.
`underExactMutationLease(namespace, lease, …)` serializes one durable store's writes per namespace; it is not reentrant.

### In-place replay load

Karstbox's replay control route takes `{load: {file, confirmed}}` ([Helm: Browser
routes](helm.md#browser-routes)); `createProjectReplayLoad` (`replay-load.ts`) runs it in serving's
one exclusive section (`serving-exclusion.ts`). Gateway mutations run shared: conversation creates
and commands other than stops, history commands but reads, Secrets `set`, configuration and
dependency commands, Structure and stylesheet writes, program generations other than `cancel`,
saves, releases and name resets, the workspace's restore and discard, and question answers
(`gateway/author.ts`). The load waits up to 10 s for those in flight, else refuses `busy` (`edited`
when that test below holds), and shared ones arriving meanwhile wait for its answer. Steps:

1. Checks, changing nothing (`KST_REPLAY_IN_PLACE_REFUSED`, user fault, with `reason`), in order:
   unless `confirmed`, `edited` (`.env` holds a key or the status's `conversations` is `other`),
   first so the page asks before any other refusal reboots and deletes them; `program` (a program
   or application conversation); `busy` (a conversation other than the served replay's bound one
   at work, a terminal claim, queued sends, or latest's delivery not `complete`, whose retry could
   serve old latest on the emptied database); `draft`; `confirmation-held` (source or data);
   `configuration` (`karst.config.json` drifted, or latest's admission configuration is not the
   opening's); `accounts`; `env-restart`; `database-kind` (a retained app database that is not
   SQLite).
2. Stops the served replay and aborts its conversation's turn as Helm's Stop does (never
   `endRuns`); a turn still running after 10 s refuses `busy`, the replay left stopped. The
   delivery, `draft`, `confirmation-held` and `configuration` checks then run again, since the
   turn's end can save or hold a confirmation; one failing refuses with its reason.
3. Deletes every conversation (`delete_conversation`), empties `.env` in one Secrets `set`,
   empties a retained SQLite database in place ([Data: Emptying in
   place](data.md#emptying-in-place)), restores `#0` with origin `karst`, titled `Reset for a
   replay`, whose delivery starts the app server again, then loads the slot. A restore that finds
   latest already at the opening's content answers `unchanged` and delivers nothing, so after an
   emptying latest is delivered again. A failure answers `KST_REPLAY_IN_PLACE_FAILED` (system
   fault) with `step` `conversations`, `env`, `database`, `restore` or `replay`; earlier steps
   stay, and the page's replace and reboot clears them.

### Control protocol

The control socket speaks `project-control` revision 12 (`control-protocol.ts`): one
length-bounded JSON frame per request (64 KiB; attachment replies up to 1 MiB). Methods:
`inspect`, `history`, `export`, `reprint`, `database-cleanup`,
`inspect-database-cleanup`, `attach-agent`, `detach-agent`, `provider-session`, and `confirm`. A
`confirm` names exactly one of: a workspace `patchId` with its complete candidate key, a
working-draft `operationId` (with misfit `choices` and rename answers), a
`cleanupOperationId`, or a `dependencyChangeId`. Each method has its own result arm. A request with
another revision refuses. The agent socket speaks `project-agent` revision 1.

A connection carries one request. The frame is fatal-UTF-8 JSON ending in exactly one `\n`; the
server decodes it on the client's half-close, replies once and ends the connection. Malformed
input refuses KST_CONTROL_PROTOCOL_INVALID with a closed reason: `empty-frame`, `oversized-frame`, `invalid-utf8`,
`invalid-json`, `invalid-shape`, `unknown-method`, `incompatible-revision`, `incomplete-stream`.
The socket is published before the service is ready: `inspect` then answers `starting`, `export`
answers once accepted history is recovered, and every other method waits for readiness and gets
a failed start as its coded reply. Each method crosses to the authoring side through the author
request port (`author-routes.ts`), status included; the channel offers the methods the full
handler defines and answers any other `unknown-method`. Once authoring stopped (a `worker` mode
Worker death) a method answers the error `{code, reason}` (`code` KST_AUTHORING_STOPPED or KST_AUTHORING_STOPPED_NOT_RESTARTED by
`reason`), or `{code: "KST_AUTHORING_OUTCOME_UNKNOWN",
request}` when it was in flight and is not a read. Export's files reach the control server as
stream items `{path, bytes}`, one read per file. An `exported` reply is followed, per file, by a line naming
its path and length and then its bytes, then an `end` line (file count, byte count and SHA-256
of everything streamed after the reply) or an `error` line; a cut connection leaves the stream
cut. An attach grant whose reply exceeds 1 MiB or cannot be delivered is rolled back.

### Status

`ProjectControlStatus` (status revision 8) reports, as separate facts: database kind and state (`configured-not-started` · `preparing`, PGlite with lifecycle work underway, which claims nothing about its worker · `running` · `stopped`);
cleanup plans and operation; configuration drift (`current` · `restart-required` · `invalid`, with
the startup configuration digest); session and accepted head; saved revision; acknowledgement; source
synchronization (`none` · `not-applicable` · `held` · `synchronized`); correspondence; binding mode
and phase; the pending confirmation; delivery (`none` · `pending` · `held` · `served`, with stage
`source-synchronizing` · `publication-pending` · `lifecycle-pending` · `promotion-pending`);
baseline capture and derivation cost; application; promotion; agent attachments (count, presets,
up to 32 ids); diagnostics; and the viewing selection. `karst inspect` with no running service
reads only retained files (`inspectStoppedProject`), reports promotion `unavailable` (`not-composed`: promotion
records live in the running service), and never reports interrupted work as complete.

### Activity events

`createProjectActivityBus()` (`activity.ts`) returns `{ emit, subscribe }`. `ProjectActivityEventV1`
is a closed union. Project-owned kinds:

| Kind | Terminal | Meaning |
|---|---|---|
| `delivery-started` | yes | An accepted revision entered delivery: `revision N accepted (<short id>)`, the id cut at history's `shortLength`; the log detail carries the full record and revision ids. |
| `delivery-step` | log only | `source-synchronized`, `published` or `application-active` settled, with elapsed time. |
| `serving` | yes | The revision is promoted and served. |
| `delivery-held` | yes | Delivery stopped at a stage with a coded diagnostic. |
| `workspace-status` | yes | A saved-workspace phase or its diagnostics changed. KST_SOURCE_INSTALL_HELD over a save newer than an acknowledged head stays in status and emits no event: authoring assesses that save next, and its result is the event. |
| `authoring-refused` | yes | An agent mutation was refused, stale or reconciling. |
| `history-metadata-settled` | yes | An annotation or milestone operation settled. |
| `confirmation-required` / `-resolved` | yes | A hold from `workspace`, `agent-working-draft`, `database-cleanup` or `dependency-change` waits or ended (`confirmed` · `cleared`). |
| `agent-attached` / `-detached` | yes | Any attachment, with conversation and preset; an attach also with its instruction options (a list) and prompt digest; detach reason `detached` · `disconnected`. |
| `host-process` | log only | The application host was `created` or `reused`. |
| `browser-release-broadcast` | log only | A release was broadcast, with the browser count. |
| `browser-client-state` | yes | One browser reported `installed` (`attached` on its first install), `held` or `reloading`. The terminal says `client attached` · `updated` · `reloaded` · `reloading` · `held the new version`; browser and version ids, and an install's `issuedToInstalledMs`, `receivedToAppliedMs`, `visibility` and `blockedBeforeReceivedMs` ([Browser protocol](client-delivery.md#browser-protocol)), go to the log only. |
| `browser-diagnostic` | yes | A coded diagnostic one browser posted, with its fault and page. Any caller can write it, so the gateway strips control, format and separator characters and lone surrogates from every field Karst quotes and cuts it without splitting a surrogate pair: the page to its path without query or fragment, at most 200 characters; `slot` and `declaration` 200; the repair id 128; the message, `causeMessage` and `detail` 240. It drops a quoted param that is not a string or is left empty, a `causeCode` other than a `KST_` name, and a page that does not start with `/`. The terminal escapes the remaining control characters as `\xNN`. |
| `dependency-change` | yes | A dependency transaction `started`, `accepted`, `unchanged`, `refused`, `declined`, `superseded` or `held`. |
| `note` | `warn`/`error` only | Anything not a named event: component, level, message, detail. |

The SSR kinds (`ssr-pending-activation`, `ui-bootstrap-*`) belong to
[Client delivery](client-delivery.md); the renderer prints them like the rest.

### Source modes

A **folder-sourced** project keeps `src/` and `public/` on disk; saves are authoring input and
accepted revisions are written back. A **history-sourced** project keeps its authored sources only in
accepted history; its root holds the configuration, `package.json`, `tsconfig.json`, a read-only
`node_modules` and `.karst/`. Accepted history records the mode (`nativeFilesystem`) when it is
created. The browser runtime opens history-sourced projects only
([Browser runtime](browser-runtime.md#profile-selection)).

A **project asset** is a file whose suffix, in any letter case, is on the asset roster (`PROJECT_ASSET_MIME_ROSTER_V2`,
`nf-transform/src/project-asset-roster.ts`). `public/` admits every roster type; `src/` admits only
`.png`, `.jpg`/`.jpeg`, `.woff` and `.woff2`, the types a stylesheet `url()` can reach
([Styling](styling.md#limits)). Other files are not captured, so `src/data.json` is ignored. Images:
`.png`, `.jpg`/`.jpeg`, `.gif`, `.webp`, `.avif`, `.ico` (`image/vnd.microsoft.icon`), `.svg`. Fonts:
`.woff`, `.woff2`. Audio: `.ogg` and `.opus` (`audio/ogg`), `.mp3` (`audio/mpeg`), `.wav`
(`audio/wav`), `.m4a` (`audio/mp4`), `.aac` (`audio/aac`), `.flac`, `.weba` (`audio/webm`). Data and
models: `.json`, `.txt`, `.csv`, `.xml`, `.obj` (`model/obj`), `.mtl` (`model/mtl`), `.gltf`
(`model/gltf+json`), `.glb` (`model/gltf-binary`). `.webm` and other video suffixes are not assets.

The suffix names one media type and the bytes must hold it. A binary type is read from its magic
number at byte 0 (`binaryAssetMimeFromBytes`): PNG with IHDR, JPEG, the WOFF/WOFF2 headers,
`GIF87a`/`GIF89a`, RIFF `WEBP`/`WAVE`, an `ftyp` box with brand `avif`/`avis` or `M4A `, ico
`00 00 01 00`, `OggS`, `fLaC`, `ID3` or an MPEG audio frame sync, an ADTS sync, EBML with DocType
`webm` (track types are not checked), `glTF`. An `.aac` may carry an ID3 tag before its ADTS sync,
and an `.m4a` may name a generic MP4 brand (`isom`, `iso2`, `mp41`, `mp42`). A text type (`.svg`,
`.json`, `.txt`, `.csv`, `.xml`, `.obj`, `.mtl`, `.gltf`) is valid UTF-8 with no NUL byte; an empty
file holds no type. Capture skips a file with an unknown suffix or a wider type outside `public/`;
it holds (KST_RUNTIME_OPERATION_FAILED) on an asset whose bytes disagree with its suffix, `<path>: bytes do not hold
<type>` (for example `public/a.ogg: bytes do not hold audio/ogg`), and on one over the per-file
limit, `<path>: <n> bytes exceed the <limit>-byte limit for one asset`. The complete-set codecs
(eject admission, opening, acknowledgements) also refuse `<label>: unsupported project asset path`
for an unknown suffix and `<label>: <path> holds <type>, which only public/ admits` for a wider type
outside `public/`.

A `public/` file's path under `public/` follows the host image's asset path grammar
(`isHostAssetPathV1`, `app-host/src/asset-path.ts`): each segment is lower-case ASCII letters, digits, `.`, `_` and
`-`, starting with a letter or digit. The gate refuses any other with KST_PUBLIC_ASSET_PATH_INVALID, whose repair
names the lower-case path when lower-casing alone fixes it and that path is neither host-reserved nor already a
project file (`public/Kart.glb` to `public/kart.glb`). An upper-case suffix (`public/IMG_1.JPG`) is captured
and refused the same way.
A `public/` file is served as-is under its media type, a text type with `; charset=utf-8`
(`projectAssetContentTypeV2`: the gateway's `mediaTypeFor` and the host image's
`publishedContentType`). Assets are bounded at 4,096 files and 32,000,000 bytes together and
16,777,172 bytes each (`PROJECT_ASSET_LIMITS_V2`); one save, an opening included, may reach the
total. History stores each object in at most 16 MiB (`ACCEPTED_HISTORY_OBJECT_LIMITS_V1`) and each
asset's bytes once, in its own `asset` object, whose largest payload is the per-file limit. The
occurrence request, the prepared revision and the style artifact name an asset by content id, byte
length and MIME, and a serving publication carries no piece for a `public/` file or a compiled
style asset ([Accepted history](accepted-history.md#records)). Before commit, and only for a
candidate headed to commit (eject admission never commits), authoring measures the save's other
objects (`saveHistoryObjectRefusalV1`) and refuses KST_PROJECT_TOO_LARGE with an axis per cause:
`save-source-bytes` when the save's source overflows its prepared revision, and
`style-object-bytes` when a style object (the compiled CSS or the candidate accumulator, each
bounded at more than 16 MiB) does. The style graph (`STYLE_GRAPH_LIMITS`) takes the
same count and total. The host image (`artifact.ts`) counts its `project-assets/` files against the
32,000,000-byte limit and every other file against its own 16 MiB, so the host loads every
`public/` the gate admits.

An agent saves one asset without a folder through the runtime's `saveProjectAsset` (`attachment_save`'s
entry): an Asset Change (`AssetChangeV1`, `authoring/src/project-asset-change.ts`) in a `project-source`
request creates or replaces one asset at the accepted head, checked by `savedProjectAssetV1` as a captured asset
is. Capture reads assets only under `src/` and `public/`, and the asset change admits no other path
(KST_PROJECT_CHANGE_INVALID). Bytes equal to the accepted asset's answer `unchanged` and write no revision; a save
that takes the set over the count or total limit refuses KST_PROJECT_CHANGE_INVALID. A folder-sourced project writes the saved asset to
its folder like any accepted revision. A replaced `public/` file is served at its fixed path with
`cache-control: no-store`, and the release carries no piece for it, so an open page shows the new bytes only once
it requests the path again, as on a reload. A `src/` asset's route names its content
([Styling](styling.md#artifact-and-routes)), so the stylesheet of the revision that replaces it reaches an open
page with the new bytes.

A folder-sourced root also holds `karst.records.json`: the catalog records its source names
([Catalog](catalog.md#template-instances)), written by Karst and never input while history exists
(`catalog-records-write-back.ts`). After the installer delivers a revision, the native delivery
(`final-native-workspace-delivery.ts`) rewrites the file atomically from the project's record store
only when the set of digests the revision's modules name changed; it rescans only modules whose
content hash changed and keeps that state in `.karst/state/records-file.json`, so a code edit, a
restart and a restart's re-settle of the served head write nothing. A file on disk that differs
from both the new file and the one last written is an out-of-band edit: it is copied to `.karst/state/records-edits/<ms>/`,
overwritten and reported as a `warn` note; a failed copy leaves the file and reports an `error`
note. A folder opened without history (a copied folder, a reopened eject) splits the file into the
fresh store before the first parse (`openFresh`, `session-composition.ts`;
`tree-catalog-records.ts`); `karst types` and portable-eject admission resolve against the file
directly. A file `split` refuses throws KST_TEMPLATE_INSTANCE_MARKER_INVALID; a tree without the file resolves no record, so
every marker refuses `unknown-record`.

`ProjectOpening` (`source-mode.ts`) is the `.karst/opening.json` file, schema
`karst.opening.v4`: exactly `schema`, `starter` (a starter name), `contentHash`, `routing` (`null`
or `{ "directory": "src/routes", "pages": "files" }`), `dependencies` and `configuration` (the
starter manifest, `{}` without one; [Catalog: Starters](catalog.md#starters)), `files`
(`{ path, content }` under `src/`, `.ts`/`.tsx`/`.css`, well-formed text with no lone surrogate,
strict bytewise path order, including the configured entry module) and `assets` (`{ path, bytes }`
under `public/`, each a path the saved-workspace asset roster selects, `bytes` strict base64, strict
bytewise path order). `contentHash` must equal `starterContentHash` of everything but `schema` and
`starter`. The opening request (`projectOpeningContent`) takes the files and assets as they are.

### Dependency files and identities

The accepted dependency files are root `package.json`, each lockfile present (`package-lock.json`
v3, `pnpm-lock.yaml` v9) and every file under `.karst/vendor/`, as exact UTF-8 bytes
(`ProjectDependencyFileV1`, kind `dependency`; limits `ACCEPTED_DEPENDENCY_FILE_LIMITS_V1`: 1024
files, 32 MiB each, 64 MiB in all). They are a separate population of the accepted revision.
Manager policy files (`pnpm-workspace.yaml`, `.npmrc`, `patches/`) are not dependency files:
accepted history does not record them, the service does not watch them, and no identity commits
to them. An edit to one is seen only through the lockfile bytes a later install writes.

| Identity | Commits to | Excludes |
|---|---|---|
| Dependency identity (`dependencyIdentity`, `identity.ts`) | `b3:` over the length-prefixed domain `dependency-identity-v3`; the canonical JSON of `dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies`, `overrides` and `packageManager`; the lockfile file name (empty without one); the presence-tagged content ids (`projectSourceContentId`) of the lockfile and vendor lock bytes; each file the vendor lock names, by path, with its presence-tagged content id; the release digest. | Other `package.json` fields; every file under `node_modules`. |
| Binding identity (`bindingIdentity`) | `b3:` over the domain `dependency-binding-v1` and the canonical JSON of the `specifier`, its `root` instance, the sorted lock instances its build reached (key, name, version, integrity), the sorted edges between them, the held-root `exports` term, base library and build mode. | Unreached instances; file bytes. |

`ProjectDependencies` (`project-dependencies.ts`) is the dependency state read once from the files:
manifest, the lock instances' package names, the style native rows, vendor lock, dependency
identity and the running release's packages. Its lockfile model is parsed on first use and kept;
only the library extension compile and dependency transactions use it.

### Diagnostics

| Code | Meaning |
|---|---|
| KST_PROJECT_ROOT_MISSING | Project root or `karst.config.json` missing. |
| KST_PROJECT_PATH_UNSUPPORTED | On macOS, `start` refuses a canonical project root containing whitespace. |
| KST_CONFIGURATION_INVALID | `karst.config.json` invalid (malformed, unknown or missing key, bad value, symlink). |
| KST_UNKNOWN_AGENT_CONFIGURATION | Configuration names an unregistered protocol or instruction option, or two options of one group. |
| KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED | `auth.enabled: true` with an SMTP `auth.mail` on the browser-runtime profile. |
| KST_BROWSER_RUNTIME_OIDC_UNSUPPORTED | `auth.enabled: true` with an `auth.oidc` provider on the browser-runtime profile. |
| KST_ACCOUNT_STORE_UNAVAILABLE | `auth.enabled: true` and the account store or auth module did not open; the port never listened. |
| KST_AUTH_CREDENTIAL_MISSING | A credential the `auth` block needs is missing from `.env`; names the variable, never a value. |
| KST_CONTROL_SOCKET_UNAVAILABLE | Control endpoint cannot be published (occupied path, wrong directory). |
| KST_PROJECT_HOST_OPERATION_FAILED | Project host failure (canonicalization, session state, close); also an uncoded `start` error, or one that reaches the bin boundary (`uncoded-failure`). |
| KST_MUTATION_LEASE_UNAVAILABLE / KST_MUTATION_LEASE_HOST_FAILED | Mutation lease held by another service or socket path too long / lease host failure. |
| KST_BROWSER_PORT_UNAVAILABLE | Browser port in use. |
| KST_PROJECT_SERVICE_NOT_RUNNING | The command needs a running project service. |
| KST_PROJECT_UPGRADE_FAILED / KST_BROWSER_BACKUP_REFUSED | `karst upgrade` failed, naming the phase and retained backup / `karst create --from-backup` refused a backup. |
| KST_SOURCE_MODE_MISMATCH | Configured source mode differs from the mode accepted history records. |
| KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT | A history-sourced root holds `src/` or `public/` before any history exists. |
| KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT | A history-sourced root holds `src/` or `public/` and its history records history sourcing. |
| KST_SOURCE_FOLDER_REQUIRED | Command needs a folder-sourced project. |
| KST_SOURCE_SYNC_NOT_APPLICABLE | `not-applicable` source synchronization seen in a folder-sourced project. |
| KST_PROJECT_OPENING_UNUSABLE | History-sourced opening missing or invalid. |
| KST_MULTIPLE_LOCKFILES / KST_DEPENDENCY_FILE_MALFORMED / KST_RELEASE_PACKAGE_ENTRY_INVALID / KST_DEPENDENCY_SOURCE_UNSUPPORTED / KST_PROJECT_PATCH_UNSUPPORTED / KST_IMPORT_NOT_DIRECT_DEPENDENCY | Lockfile and manifest refusals: both lockfiles, unreadable file, release check, unsupported source, project patch, import rule. |
| KST_DEPENDENCY_NOT_INSTALLED / KST_RELEASE_ARCHIVE_MISMATCH | Dependency install failed (`no-lockfile`, `install-failed`, `files-changed`), or a source start refused the project's own packages (`not-installed`, `release-package`) / an install refused a lock entry for another `karst` build. |
| KST_DEPENDENCY_FILE_UNUSABLE | Dependency files cannot be recorded. |
| KST_PACKAGE_NOT_FOUND / KST_REGISTRY_UNAVAILABLE / KST_NO_VERSION_SATISFIES_RANGE / KST_ARCHIVE_INTEGRITY_MISMATCH / KST_ARCHIVE_ENTRY_UNSUPPORTED / KST_PEER_EXCLUDES_RELEASE_VERSION / KST_RELEASE_PATCH_NOT_APPLICABLE / KST_PEER_CONFLICT | Karst installer: name, registry, version, integrity, archive entry, peer-range warning (KST_PEER_EXCLUDES_RELEASE_VERSION), patch, peer conflict. |
| KST_OVERRIDE_CONFLICTS_DIRECT_DEPENDENCY / KST_RELEASE_PIN_OUTSIDE_RANGE / KST_RELEASE_PIN_CONFLICT | Karst installer and closure pins: an override on a direct dependency, a pin outside an edge's range (warning), a release pinning one dependency at two versions. |
| KST_INSTALL_SCRIPT_SKIPPED | Install script skipped (warning). |
| KST_DEPENDENCY_CHANGE_ADMISSION_FAILED / KST_DEPENDENCY_CHANGE_NOT_APPROVED / KST_DEPENDENCY_REQUEST_INVALID | Dependency change refused / not approved / malformed request. |
| KST_CDN_URL_IMPORT, KST_URL_IMPORT_NOT_VENDORED, KST_URL_IMPORT_UNSUPPORTED, KST_URL_VENDORING_FAILED, KST_URL_IMPORT_UNTYPED, KST_URL_IMPORTS_NOW_VENDORED, KST_VENDORED_FILE_MISMATCH | URL imports: CDN import, not vendored, unavailable, fetch failed, untyped (warning), the submitted change settles `stale` because another change vendored its URLs, vendored file changed. |
| KST_BROWSER_RUNTIME_PNPM_UNSUPPORTED | Browser project with `pnpm-lock.yaml`. |
| KST_CONFIGURATION_CHANGED_ON_DISK | Configuration write on a stale basis. |
| KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY | Configuration write in the browser runtime. |
| KST_ROLE_REQUIRED | With auth enabled, a `replace` below admin that changes `auth` ([Accounts: Gate](accounts.md#gate)). |
| KST_STARTER_RECORD_UNUSABLE / KST_RESET_INCOMPLETE / KST_NO_RESET_PENDING / KST_RESET_MANAGED_DATABASE | Reset: starter record missing / incomplete reset / no reset pending / database kind not resettable. |
| KST_RESET_AUTH_CONFIGURATION_UNREADABLE | Reset: accounts exist in `state/auth` and Reset cannot read the `auth` block. |

## Rules

### Project root and configuration

- The CLI uses the current directory as the root. It does not walk upward and reads no ambient
  `KARST_*` selection of the project.
- `karst.config.json` must be a regular file, not a symlink. Configuration is accepted before
  `.karst/` or any runtime child is created; a refused `start` creates no `.karst/`.
- Configuration is not watched. `inspect` and each new agent attachment re-read the file only to
  report drift against the startup configuration: equal digest is `current`; a valid difference is
  `restart-required` and still attaches, with a warning, to the startup composition; an invalid file
  is `invalid` and refuses a new attachment. Restart is the only way a changed file takes effect.
  In the browser runtime the file does not change ([Browser runtime](browser-runtime.md#rules)).
- A configuration write replaces the file through a temporary file and a rename, refuses a stale
  basis (KST_CONFIGURATION_CHANGED_ON_DISK) and an invalid result before writing, and runs one write at a time. In the
  browser runtime it refuses KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY.
- Committed configuration carries no machine path, credential, process or container identity.
  `--port` and `--host` are invocation-only and never written to it.
- With `delivery.ssr` off, a start whose selected accepted image requires an SSR bootstrap refuses
  (KST_CONFIGURATION_INVALID `ssr-image-requires-bootstrap`); restart never rewrites accepted history.

### Service lifecycle

- One service owns a project at a time, enforced by the mutation lease. A second `start` on the
  same canonical root refuses with KST_MUTATION_LEASE_UNAVAILABLE. A clone is a different root and owns separate state.
- Lease acquisition precedes every mutable authority: history, lifecycle and data open only under
  it. The lease is re-verified against its public socket before mutable state opens.
- Open order: `.karst/tmp` and `runtime/` directories; the Project Instance Identity; the
  database lifecycle for the configured kind; accepted-history recovery or the fresh opening;
  control publication; authorities, agent server, browser service and serving recovery. Under
  `startNodeProjectService` the accepted-history open and recovery run first, before the
  dependency install, and the session opening takes that history instead of opening its own.
- **Startup admission.** A start admits a `project-upgrade` successor of the accepted head when
  the current admission configuration differs from the head's, or when the installed authority
  drifted: the selected derivation context (checker choice, installed dependency state) or the
  accepted library link differs from the head's. On drift, a folder-sourced project admits the
  folder capture, saves made while stopped included, with the accepted dependency files, and the
  capture must still be current at commit. When preparation or the gate refuses a capture whose
  authored files or assets differ from the accepted source, the start re-checks the accepted source
  alone (`startup-admission.ts`); when that passes, it admits and serves it, and the folder binding
  then gates the save like any other save, so its refusal is the author's and repairing the folder
  clears it without a restart. A
  configuration change alone keeps the accepted source:
  a save made while stopped stays on disk and lands as the next revision through native authoring,
  so a refusal of that save leaves the configuration applied. On drift, a selected historical view
  first returns to latest with a `warn` note, and the successor is admitted before accepted-facts
  recovery; a configuration change alone is admitted after it, and the preparer keeps the facts the
  successor was admitted with, so the first save starts from them without recovering the head
  ([Cold recovery](preparation-and-admission.md#cold-recovery-and-the-analysis-snapshot)). A drift
  with an unchanged context and configuration is recorded as a library change of `helm` and
  `catalog`.
- **Startup recovery.** Readiness has three milestones: `accepted-ready` (the head is loaded),
  `serving-ready` and `authoring-ready` (accepted facts recovered with reason
  `accepted-facts-missing`). The open waits for serving, not for authoring, so `service: running`
  and `control:` can print before recovery ends. Every authoring entry (agent tools, reprint,
  source ports) waits for `authoring-ready`. A history-sourced project with unchanged admission
  configuration serves before it recovers; otherwise recovery and any startup admission precede
  serving or interleave with it. A project that serves first starts recovery once the open has
  bound its late ports (`portsWired`, which a failed open also settles), so recovery does not
  compete with the first delivery for the service thread. A folder-sourced restart whose head was
  already delivered without startup admission starts recovery once the relaunched host child
  passes its launch gate, or once the retained serving attempt settles; recovery started at spawn
  delays the poll that opens the gate. The child waits for checkpoint acknowledgements only when a
  test's launch sets `childCheckpoints`, so it boots to readiness without a turn of that thread. A
  folder-sourced project's `serving-ready`, and so the open, waits for that recovery before it
  settles source synchronization, so its recovery cannot wait for the ports. Closing the session
  cancels a recovery still held at its next phase boundary; a checker request in flight finishes
  first ([Preparation](preparation-and-admission.md#incremental-derivation)). A refused or held
  recovery leaves the service running with `authoring-ready` held: every authoring request fails
  and the cause shows in status diagnostics. Status lists each distinct row of the held
  milestones once, however many milestones or holds repeat it (`project-readiness.ts`), and
  nothing lists the held value again: a held readiness value's coded rows reach status as they
  are, with no KST_PROJECT_HOST_OPERATION_FAILED wrapper of the value. Other owners still report their own rows, such
  as the folder binding's uncoded error as KST_PROJECT_HOST_OPERATION_FAILED `session-state-failed`. A milestone settles once,
  except that a held start's milestones lift: `lift` moves a held milestone to `ready` once and never back,
  and each milestone promise is read at await time, so a reader after the lift sees the resolved one. A refused
  startup admission holds the start (Held history-sourced start, Held folder start); anything else the start's
  admission throws holds both milestones as itself, a system fault with no hold row.
- **Held history-sourced start.** When a history-sourced start's admission under a changed context
  (another `admission.typeChecker`, changed installed dependencies, or a changed admission
  configuration alone) refuses the accepted source, the start parks as a held folder start does
  (`heldHistoryStart`, `runtime.ts`): only an assessment refusal on an unmoved head whose rows are
  all user faults, or a start candidate that asks for a confirmation (`StartupConfirmationRequiredError`),
  parks; any other failure stays a system fault. `serving-ready` and
  `authoring-ready` hold with KST_STARTUP_UPGRADE_HELD `repair-held-source` `{reason, sourceMode:
  "history"}` (`reason`: `admission-configuration` for a configuration change alone, `type-checker`
  when the other checker's context under the installed dependencies is the head's, else
  `installed-dependencies`) followed by the refusal's rows; nothing
  serves. A start candidate that asks holds with no rows beneath the hold, whose message says the
  accepted source passes but asks for a confirmation and names the reasons. A configuration change alone holds after accepted-facts recovery, so the head keeps the
  configuration and facts that accepted it; any other hold holds before recovery. The re-check
  refuses an imported package whose entry imports a file its installation no
  longer holds with KST_DEPENDENCY_IMPORT_UNRESOLVED `replace-dependency`, and a version that no longer
  exports an imported name with KST_TYPE_ERROR (TS2305). The agent repairs it: its attach is admitted,
  and its prompt facts carry the hold's rows and the repair steps in place of the app settings, which
  need the head's NF. While held, only the project target's draft edits, `accept_draft` and
  `discard_draft` run (`afterAuthoring`'s `repairing` predicate, `session-composition.ts`), besides
  the dependency tools (below); every other
  authoring request (`application_write`, program-target writes and creates, program promotion, reprint, engine submits) refuses with the
  hold; the authoring derivation-context port, which no repair reads, answers a head in another
  admission configuration with the hold too. The project source target rebuilds the head's
  snapshot from source when its facts were not recovered, and each draft admission
  assesses the complete draft source (the head's files with the draft's changes, the head's assets) as
  a `project-upgrade` successor of the head under the session context, through an authoring that
  refuses open rename questions with `ways: ["separate-saves"]` (`heldRepair`,
  `project-source-target.ts`). A refused candidate answers `drafted` (`accept_draft`: `refused`) with
  its rows, keeps the draft dirty, and leaves the hold's rows unchanged; later edits build on the
  draft. The first candidate that passes commits with the save's metadata (else the generated title)
  and resumes the parked start, which recovers and serves the new head and lifts both milestones; the
  save answers once `authoring-ready` lifted. After a configuration change alone the upgrade keeps the
  facts it was admitted with (`startupConfiguration`), as a passing start's configuration upgrade
  does, so nothing recovers it and the next save starts from them. Its preview paints nothing. A restart while held keeps the
  dirty draft and holds again. With `admission.confirmations` on, a candidate asks as described under
  Held folder start: it answers `confirmation-required`, an unanswered request keeps the hold, and
  `accept_draft {confirmation}` commits it. While the hold stands, `accept_draft` on a clean draft
  submits the head's source unchanged as the candidate (`repairsCleanDraft`, `source-target-authoring.ts`);
  outside a held repair a clean `accept_draft` saves nothing. So a start whose own candidate asks (after
  `admission.effectsAnalysis` turns on, the head's off-mode facts hold no effects, and every edge of the
  unchanged source is new) is answered `confirmation-required` and then committed with
  `accept_draft {confirmation}`. After a dependency or type-checker change the start's own
  candidate is the head's source unchanged with no head facts, so it asks nothing.
  The classifier's catalog read on a held head (either kind) refuses with the hold row
  (`acceptedNormProject`, `runtime.ts`), which its turn passes through as the user's
  ([Classifier](classifier.md#leaving-the-bounded-path)).
- **Dependency change while held.** While either kind of start hold stands, a dependency change (an
  agent's dependency tool, an observed or vendored change) runs as a transaction does unheld and
  answers the hold (`admitDependencyChange`, `runtime.ts`): it assesses the head's accepted source
  with the candidate files under the candidate's context. The change and each repair attempt (a
  held folder capture's admission, a history draft repair's assessment and its commit) hold one
  repair section (`repairSection`, `runtime.ts`), taken outside the authoring gate, so no change
  installs a dependency state between a repair's assessment and its commit; a history draft
  candidate assessed under an earlier state does not commit: it answers the hold's rows, or `stale`
  once a dependency change lifted the hold. The change first interrupts the
  repair, which withdraws a held folder candidate's confirmation wait
  (`heldStartDependencyExclusiveV1`, `startup-admission.ts`). A commit is handed to the parked
  start, which recovers, serves and lifts it; the change delivers nothing itself and answers once
  the hold ended, its delivery failing with what holds `serving-ready` when the start did not lift
  (the answer stays `accepted`, as for any delivery failure). A candidate under which the session's context is the head's own again, with the head's
  dependency files, lifts on the head with no revision. When the source still fails and every row is
  a user fault, nothing serves and nothing is written back: the session keeps the candidate
  installed and selects its context, the hold's rows become KST_STARTUP_UPGRADE_HELD (`reason`
  `installed-dependencies`) followed by the refusal's rows, and the change answers `held` with those
  rows and the candidate's `dependencyIdentity`. The kept files are the next change's basis (the
  session port's `acceptedFiles`), each later repair candidate is assessed under them and records
  them, and a held folder loop assesses its last refused capture again. No revision records a kept
  change: a restart installs the head's files again and holds with the start's rows, while a folder
  project's edited files stay on disk and are observed again. A refusal with a system fault reverts
  as unheld: the previous dependency files are written back and installed, the folder's included.
  An operation, an observed change or a confirmation that arrives after a repair committed or was
  handed over waits for the start to end before its transaction turn (the session port's `settled`),
  then runs unheld, so nothing moves the head under the start's recovery. One already in its turn
  when the repair commits leaves the turn before its gate section, undoing what the turn wrote
  unless a newer save replaced it (a confirmation waits again), and runs again, as the same change,
  once the start ended. Vendoring and restore do
  not wait, since the start's end waits for the resumed binding, whose save may vendor. So the
  browser runtime's launch, whose rebased files differ from the head's, keeps them at its open
  check and a repair records them.
- **Held start on the page.** While either kind of start hold stands, the gateway's boot hold
  (`observeServingHeld`, `served-release.ts`) carries the hold row as its diagnostic and the rows
  beneath it as `causes`, following `serving-ready`'s rows (`onHeld`, `project-readiness.ts`): each
  `replaceHold` replaces the body, which ends the open feeds so their pages reconnect and read the new
  rows, and the lift serves the feed again. Only readiness's held `serving-ready` replaces the body
  it set (`replaceable`); no startup hold replaces another, such as promotion recovery's. Helm lists
  the rows and, for a history-sourced hold, offers the repair turn ([Helm](helm.md#panel-and-composer)).
- **Held folder start.** When a folder-sourced start's admission refuses (drift whose capture and
  accepted source both refuse, or a configuration change whose accepted source refuses), the start
  parks instead of failing (`session-composition.ts`). Only an assessment refusal, a capture a newer
  save superseded, or a candidate that asks for a confirmation parks (`isRepairableStartupRefusal`);
  any other failure holds both milestones as
  itself, a system fault with no hold row. `serving-ready` and `authoring-ready` hold with
  KST_STARTUP_UPGRADE_HELD `repair-held-source` `{reason, sourceMode: "folder"}` (`reason`:
  `installed-dependencies`, `type-checker` or `admission-configuration`) followed by the refusal's own
  rows; nothing serves and the old build is not reopened, and every authoring request refuses with
  the hold. The paused binding keeps observing the folder; each save with new content is captured
  and assessed under the session's context as a `project-upgrade` successor of the head
  (`repairHeldFolderStartV1`, `startup-admission.ts`), one attempt at a time. A capture with the same
  authored content as the last refused one is not assessed again. A refusal replaces the hold's rows
  and reports one `workspace-status` `refused` activity line. An attempt that fails without a refusal
  (a fault) reports its rows the same way and is retried at the next observation, even with the same
  content. A save cannot answer rename questions: a candidate that leaves one open is refused with
  KST_RENAME_ANSWERS_INVALID `unanswered-rename-questions` and `ways: ["separate-saves"]`, and commits
  nothing; the start's own admission refuses the same way. The held head's policy facts were never
  recovered under the session context after an installed dependency or type-checker change, so a
  candidate that changes a path other than the dependency files has an unknown impact: the policy
  adds `impact-gaps-relevant`, which asks with confirmations on and is reported with them off
  (`unknownImpact`, `project-admission-policy.ts`). A candidate that changes only dependency files,
  such as an unchanged start, asks nothing for it. After a configuration change alone the head's
  facts were recovered under the configuration that accepted it, so the policy compares the
  candidate's facts with them and asks only for an impact they show. A candidate that
  passes and asks for a confirmation (`admission.confirmations`) waits for it as a running folder save does: status lists it
  as a workspace confirmation (`patchId`, `candidateKey`), the hold's message says the save waits for
  a confirmation, activity reports `confirmation-required` and `confirmation-resolved`, and
  `karst confirm` commits it as the upgrade (`confirmHeldStart`, `runtime.ts`); while it waits, status
  reports `bindingPhase` `awaiting-confirmation` although the binding is paused. A newer save withdraws
  the request and is assessed instead; once the request is withdrawn or answered, the hold says what it
  said before it until the next attempt ends. A start candidate that asks parks with no rows beneath
  the hold, and the loop asks at once. A history-sourced start has no loop: the agent repairs it
  (Held history-sourced start). A save that lands during an assessment, before the commit verifies the folder, makes
  that capture stale, and so does a verification that finds the folder mid-save (`transient-failure`
  `unstable-snapshot`; any other verification failure is a fault): nothing commits and the folder is captured again. A save that
  lands after that check does not stop the commit; the resumed binding gates it as the next save. A
  dependency change admitted while held is read wherever the loop reads the head, inside the
  attempt's repair section too, so a revision it hands over ends the loop as the repair when it is
  the head. A head that moves under the loop otherwise (an attempt that committed and then failed to
  settle, a hand-over the head is not, or a revision no change handed over) ends it; both milestones
  then hold with that failure. The first passing
  capture commits; the binding adopts that capture as its installation fence, recovery
  resumes, serving runs once more for the new head (delivery acknowledges the folder without writing
  it), `serving-ready` lifts, the binding resumes, and `authoring-ready` lifts. Karst writes nothing to
  the folder while held. The upgrade preparer derives the accepted head under the new context to
  verify its authored-site roster (`project-release-upgrade.ts`) as a re-read of admitted source
  (`rereadAdmitted`): the new configuration's policy checks (`node:` imports, SQLite SQL, URL imports)
  and server-only import placement (KST_SERVER_FUNCTION_INVALID, which a `routing` change can move)
  do not run on it; routing still shapes its route inventory. The candidate is checked in full. So a
  hold such as KST_SQL_ON_SQLITE_PROJECT after a switch to SQLite clears on the first save that
  rewrites the import, and one after a `routing.directory` change on the first save that moves the
  handler under the new directory.
- **Warm work.** Once a start reaches `authoring-ready`, `warm-work.ts` runs the one-time work it
  still owes, in order, under the session's abort signal, each item after the first on a later
  event-loop turn and once no gate mutation is in flight (`serviceIdle.quiet(0)`, which an abort
  ends), so an edit that starts during an item runs before the next one. A restart starts the list
  after its authoring recovery. A fresh opening starts it once its owner reports the start
  (`startWarmWork`): `karst start` passes `startReported`, settled after its startup block, and the
  runtime starts the list once no gate mutation has run for `WARM_WORK_QUIET_MS` (100 ms) after it
  (`serviceIdle.quiet`), so the list's main-thread work holds neither `serving-ready`, the block, a
  harness's first status poll and page fetch, nor an edit made at once. The items are
  `accepted-checker`, the installed checker's
  [open](preparation-and-admission.md#cold-recovery-and-the-analysis-snapshot), which adopts the
  accepted revision's recorded verdict and checks nothing; `server-analysis-parts`, the
  server-analysis parts a restored frame
  [left to their first read](preparation-and-admission.md#cold-recovery-and-the-analysis-snapshot),
  yielding between modules and `none` when a fresh project or rejected restore adopted none;
  `babel`, the load of Babel's parser, traverser and generator, which a restart does not use before
  the first edit; `mcp-server-module`, the dynamic import of the MCP SDK server
  (`loadMcpServerModule`), which the agent handshake also awaits; `template-records`, the parse of
  the shipped library template tables (`libraryTemplateRecords`) and then each table's basis check
  and admission (`preadmitLibraryTemplatesV1`), one record per paced step as the style pre-build
  paces, which the first template fill otherwise runs; `agent-prompt`, the startup composition's one
  composed prompt (its duplicate-tool refusal runs at start, not here); and
  `program-style-compiler`, the style-epoch compiler of the served release's archived corpus
  (`warmProgramStyleCompilerV1`), which the next delivery in that epoch and the release's page
  styles share (`none` with no served release), followed, when the project's catalog is inactive, by
  the [catalog style pre-build](styling.md#catalog-css) its first catalog activation takes.
  TypeScript is not an item: the release defers it to its first property access
  (`deferredTypeScriptPlugin`), which on a restart is the installed checker's adopt rendering its
  witness documents. The template filler's library is not an item: each filler assembles its own
  from the admitted records, created inside the authoring runtime. The list keeps no join state:
  each item's owner holds its one result, so an edit or attachment that needs it first joins it or
  finds it done, and the module, template, prompt and style owners count their first load
  (`workCount`). A host child with a database loads its engine's shape planner once it has been
  ready for 100 ms with no activation line (`warmShapePlanner`, counted by
  `db.shape.planner-loads`), so a successor's first shape transition after a restart finds it
  loaded; a line before that loads it itself if it needs it. Postgres's planner brings drizzle-kit;
  SQLite's loads Kit at its first shape change (`db.shape.sqlite-kit-loads`), so a SQLite host that
  never changes shape never holds it. A host launched without a database loads the planner and Kit
  after a successful [database attach](data.md#database-lifecycle), once the early line chained
  after it (a preview's apply or an early preparation) has replied, so that line does not wait
  behind the import and a new data app's first save finds both loaded; a successor line first
  cancels it. A failed load changes nothing: the transition loads them again.
  `authoring.warmUp: "first-use"` runs
  nothing and loads none of them until their first use, so the folder-sourced editor file
  `karst-env.d.ts`, which the checker writes when it settles, is not rewritten until the first edit.
  When the list settles, readiness publishes `warm-ready`: `observe().warmReady` with one outcome
  per item (`opened` · `completed` · `none` · `held` · `cancelled` · `failed` · `deferred`), once
  per start, and a `milestone.warm-ready` work mark whose fields name each item's outcome. It sits
  outside the milestones record: a held milestone is a status diagnostic and an outcome is not. A
  failed or held item stops neither the later items nor the session. A start whose `authoring-ready`
  holds starts no warm work and `warmReady` stays null for the session, so a reader that waits for
  it also watches that milestone. Session close aborts the signal and then awaits the list, so
  warm-ready still publishes, with the unfinished items `cancelled`. An open queued behind a
  dependency change sees the abort when that exclusive section ends; the service closes its
  dependency transactions before the session, and no exclusive section waits for session close, so
  close cannot deadlock against one.
- A failed open rolls back every partial resource, then releases the lease. When rollback itself
  fails the lease is kept and the diagnostic names both failures; process exit is the final release.
  `karst start` exits with code 1 after any failed start or close, whatever holds the event loop.
- `karst start` installs the latest accepted revision's dependency files before the service
  opens (see Packages). It acquires the lease first, opens and recovers the service's history once
  (`openProjectServiceHistory`), loads the head in full and installs its dependency files, and
  holds the lease through the install and the open, so a second `start` refuses before it writes
  anything and no other writer moves the head between the load and the open. Every history refusal
  precedes the install: a source-mode mismatch or stray source folder, an unselected history
  format (KST_HISTORY_LOCATION_NOT_EMPTY), held recovery (KST_PROJECT_HOST_OPERATION_FAILED), a full storage quota (KST_BROWSER_STORAGE_QUOTA_EXCEEDED) and a held head load
  (KST_HISTORY_INTEGRITY_FAILED, naming a missing artifact). Every release of the lease, by the start or the service,
  first closes the history and releases the browser pool; when that close fails the lease is kept.
  It then prints
  the startup block. `control: <path>` is the last startup line and the readiness marker;
  `service: running` and `browser: <url>` keep their exact bytes.
- On Linux, `start` and `agent` replace their process once with `MALLOC_ARENA_MAX=2` and, where
  Node has it, `--experimental-ffi`, unless the limit is already set or the process has an IPC
  channel (`capServiceMallocArenas`, `bin.ts`; the source launcher does the same). Every authoring
  gate mutation (assessment, commit, recovery, accepted delivery, dependency change) holds the
  service busy; 30 s after the open completes or the last one ends, the service calls glibc
  `malloc_trim(0)` once (`service-idle.ts`). The client-transform Worker stops 5 min after its
  last job settles (or after the pool starts, before any job), never with a job in flight; the
  pool then trims the same way (`client-transform-pool.ts`). The next client compile starts a new
  Worker and waits for it to load Babel. Without FFI, on another libc and in the browser runtime
  nothing is trimmed.
- Shutdown (SIGINT, SIGTERM) closes in order: new dependency changes refused, attachments and
  gateway admissions stopped, generation runs closed, source previews stopped; then
  programs, templates, Helm, browser Helm, control server, agent server, attachments drained, the
  running dependency change awaited, program reconciliation and session, promotion worker,
  lifecycle stop, browser service, authorities. Each step from programs on runs even when
  an earlier one fails, and failures are reported together; a completed step is skipped when
  close is retried. Stopping source previews runs outside that wrapper: its failure ends the close
  before the later steps run.
- `start` installs `/__karst/project/restart` and `/__karst/project/reset`. A restart closes
  the service and opens it again in the same process with the same port and host; the activity bus,
  terminal and log continue. A reset additionally takes the lease after close and deletes
  `.karst/runtime` (the project's database included), every `state/` entry but the classifier and
  agent-provider settings and `state/auth` (the account store), every other `.karst` entry but `logs`, `starter.json`, `reset-pending`, `vendor`,
  `upgrades`, `claims` and `sockets`, then `src`, `public` and `karst.config.json`. It then
  writes the recorded starter: the common files (`.env.example`, `.gitignore`, `tsconfig.json`;
  folder-sourced also `TYPES.md`, `public/.gitkeep`, `vite.config.ts`), the configuration (the
  starter's plus the `auth` block of the old `karst.config.json`, so auth stays enabled while the
  accounts survive, which returns any kind to `sqlite`), the sources and `public/` assets or
  `opening.json`, and `starter.json`. `package.json`, the lockfiles, `node_modules`,
  `.env` and `pnpm-workspace.yaml` are untouched, so the starter's packages and those added since
  create survive.
  `reset-pending`, removed once the starter is written, marks an incomplete reset: every `start` refuses (KST_RESET_INCOMPLETE) until
  `start --reset` finishes it; `start --reset` with no reset pending refuses (KST_NO_RESET_PENDING). The
  marker holds the `auth` block, written before the first deletion, and a resume takes the block
  from it, not from the configuration, which may already be deleted. Before anything is deleted,
  with `state/auth` present and no readable block (`karst.config.json` is unreadable, is not a JSON
  object, or its `auth` value is invalid; or a pending marker is unreadable), Reset refuses
  KST_RESET_AUTH_CONFIGURATION_UNREADABLE, while a configuration invalid elsewhere resets and carries its block; a readable configuration
  with no `auth` block resets with auth disabled. With no `state/auth` an unreadable configuration is
  rewritten as before. `state/auth` is tested without following a symbolic link, and a link named
  `auth` is kept as a link. Reset refuses a database kind other than `pglite` or `sqlite` (KST_RESET_MANAGED_DATABASE);
  it removes `.karst/runtime`, which holds PGlite's directory and SQLite's file with its `-wal` and `-shm`.
- Exiting `start` stops every owned process and keeps durable project state and application data.
  There is no background or detached service mode.
- The Project Instance Identity is minted once into `state/project-instance.json`, adopting the id the configured
  database names: its PGlite or managed Postgres record, or the SQLite file's `project-instance` row, read without changing the file ([Data](data.md#application-database)); a SQLite file that cannot be read refuses `database-record-unreadable` and mints nothing. With the record present, such a record naming another id refuses `project-instance-mismatch`, while a SQLite file naming another id is left to its open, which refuses `other-project`. It is ignored state: a clone mints its own.

### Project environment

- The application host's environment is the service's own environment, without the photo search
  key ([Photo search](#photo-search)), with the project `.env` on top; a `.env` name wins
  (`hostChildEnvironment`, `project-env.ts`), except
  `KARST_PROJECT_PACKAGE_ROOT`, `KARST_RUNTIME_ONLY_PACKAGES` and
  `KARST_PROJECT_ENVIRONMENT_NAMES`, which the launch sets last (`launchProjectServiceHostChild`,
  `local-process-lifecycle.ts`). The file is `<root>/.env` (`projectEnvironmentFile`; the browser
  runtime keeps it in its storage-backed secrets folder). It is read at each fresh host launch
  and at each Helm Secrets save, which applies it to the live host
  ([Environment changes](#environment-changes)); a file edited on disk is read at the next of
  either. Interpreted project modules read only the `.env` names from `process.env`; the launch
  lists them in `KARST_PROJECT_ENVIRONMENT_NAMES`, and an apply replaces the list. A program's
  `process.env` is empty ([Execution](execution.md#profiles-and-crossings)). ESM server code reads
  the whole host environment.
- The grammar is `NAME=value` lines, blank lines and `#` comment lines, with optional matching
  quotes and no escapes or expansion (`parseProjectEnv`). A name matches `[A-Za-z_][A-Za-z0-9_]*`
  and has at most 256 characters; a value is one line; each line decodes as UTF-8 on its own. A
  missing file is an empty environment. A malformed line refuses the launch with KST_ENV_FILE_LINE_INVALID naming
  the file, the line number and a closed reason, never the line's text: `no-equals`,
  `invalid-name`, `reserved-name`, `unterminated-quote`, `nul-character`, `duplicate-name` or
  `invalid-utf8`. The reserved names, which the database connection owns, are [Data](data.md)'s
  rule.
- A Helm Secrets save names the file digest it read as its basis; another digest refuses
  (KST_ENV_FILE_CHANGED_ON_DISK), as does a malformed file (KST_ENV_FILE_LINE_INVALID). Saves run one at a time. The new text must read
  back as exactly the intended entries; it replaces the file through a temporary file and a
  rename. A native project keeps the file's mode (`0600` for a new file); the browser runtime's
  storage-backed folder keeps no modes. A set entry is replaced in place, a new
  name is appended and a removal drops its line; every other line stays byte for byte. The save
  then applies the file to the running app ([Environment changes](#environment-changes)).
- Secrets status lists as missing each name the active release reads that `.env` does not set.
  Publication collects the names and stores them in the checkpoint: the server artifact's
  `environmentNames` (literal `process.env` and `import.meta.env` keys in the emitted native graph,
  plus the server NF record's kept statements), the client compile's rewritten `import.meta.env`
  keys and the client NF record's kept statements. An NF unit's names are kept by unit id (the
  content id of its projection, module NF and body; `unitEnvironmentReadNamesV1`), so an edit walks
  only changed units and a restart seeds them from the analysis snapshot. A member, string index, optional-chain, template or
  destructured key names a variable; a computed key names nothing; names `.env` cannot set are
  dropped. A server
  artifact with server code but no names, or a client owner without them, refuses publication.
  Status reads the stored list and parses no code.
- Karst writes no `.env` value into revisions, exports, logs or prompts. Only `PUBLIC_` values
  reach the browser: the served bootstrap ([Client delivery](client-delivery.md)) carries the
  `PUBLIC_` names of the service environment and `.env` together (a `.env` value wins), and Helm
  Secrets shows the values of `.env`'s own `PUBLIC_` names. Authored server code can still emit a
  value, and a boot failure quotes the first 2,000 and the last 2,000 characters of the host's
  stderr.

### Environment changes

A `.env` change saved through Helm Secrets reaches the running app as an edit that changes a
`const` does: in place where that edit updates in place, on a new Worker generation where it
needs one. It records no revision and restarts neither the service nor the host child.

- **Save** (`createProjectSecretsCommands`, `project-secrets.ts`; `applySavedEnvironment`,
  `runtime.ts`). After the file is replaced, the save applies its entries on the delivery queue,
  so no apply runs beside a delivery's activation or a recovered host's reactivation. The `set`
  reply carries the outcome as `applied` (`SecretsAppliedV1`, `secrets-protocol.ts`): `in-place`,
  `generation`, `no-server-code`, `not-running`, `restart-required`, or `failed` with a
  diagnostic code and a reason token. A failure outside the host's own apply is KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN:
  `host-lost`, `apply-failed` (the apply threw in the service), or the child's
  `environment-apply-malformed`, `environment-apply-failed` or `environment-answer-invalid`.
  `pages-not-updated` carries the refused promotion's code, KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN without one. The file is
  saved whatever the outcome. No answer, count or
  log holds a value or a thrown message: a re-evaluated initializer's message may quote one.
- **Diff** (`ProjectLocalProcessLifecycle.applyEnvironment`, `local-process-lifecycle.ts`;
  `planEnvironmentApply`, `project-env.ts`). Per live host child the service keeps the environment
  the child last applied: its launch's, then each successful apply's. The target is what a fresh
  launch would give that child (`hostChildEnvironment`). A name is changed when its effective
  value differs; a different `.env` name list alone is also a change. A child that already holds
  the target answers `in-place` with nothing sent. A failed apply leaves the names it sent
  unsettled, and the next save sends them again.
- **Restart-required names** (`projectEnvNameNeedsRestart`). A save that changes one applies
  nothing and answers `restart-required`: a name with the prefix `KARST_`, `NODE_` (except
  `NODE_ENV`), `LC_` or `ESBUILD_`, and `TZ`, `LANG`, `UV_THREADPOOL_SIZE`, `OPENSSL_CONF`,
  `SSL_CERT_FILE`, `SSL_CERT_DIR`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and
  `STORAGE_SWEEP_INTERVAL_MS` in either letter case. The service reads the `KARST_` auth
  credentials when it opens auth; Node, the host child or one of its packages reads the others
  once when the process starts. More than one live host process, a host child with no command channel and one already reported
  lost answer `restart-required` too.
  With no live host child the answer is `restart-required` when the save changed such a name,
  else `not-running`: the next launch reads the file.
- **Command.** Otherwise the service writes one `environment-apply` line to the host child on the
  activation channel ([Client delivery](client-delivery.md#host-activation)): each changed or
  unsettled name with its value, or null where the target lacks it, and the `.env` names. A value
  leaves the service only in this line. The child answers `environment-applied` with `in-place`,
  `generation`, `no-server-code` (each with the host's renewed `serverSide`, a UUID, when it has one) or `failed`. The wait is bounded: a line not delivered, a timeout
  or a child that exits first answers `failed` KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN `host-lost` and reports host loss. The
  writers of the child's lines escape U+2028 and U+2029, which a line reader splits on, so a
  value holding one stays in its line.
- **Host** (`ServerHost.applyEnvironment`, `host.ts`; `ModuleExecutor.applyEnvironment`,
  `module-executor.ts`). The apply runs in the activation order (`ServingState.serialized`): after
  every activation called before it, before every one called after, never beside another apply. A
  preview apply refuses `activation-pending` meanwhile.
  1. **Prefix.** Each changed name is set or deleted in the host's `process.env`, the `.env` name
     list is replaced (in `KARST_PROJECT_ENVIRONMENT_NAMES` too, when the launch set it) and the
     executor's environment epoch moves. The spare Worker is dropped, every boot no image key
     names yet is ended (its owner boots again) and early preparations are discarded, so every
     Worker created afterwards reads the new environment.
  2. **Preview.** An applied preview ends with reason `environment`
     ([Execution](execution.md#in-place-interpreted-server-update)).
  3. **Decision**, for the generation serving the active image (`environmentApplyPath`). In place
     when its record is relaxed interpreted; it runs no authored module route, authored ESM
     server module or ESM-emitted query; the image links no project server package and no UI
     module installed in the generation imports a project package (one the project's
     `node_modules` supplies, [Execution](execution.md#server-execution)); the record binds no
     Node builtin; the generation missed no earlier apply; no other update is prepared, applied
     or applying on it; and its UI installs fit its install bound again. Otherwise a new
     generation.
  4. **In place.** The executor holds new calls and drains running ones as an in-place update
     does, UI renders included. For a changed `PUBLIC_` value it also drains program work, and
     program calls, activations and updates refuse KST_PREVIEW_BLOCKS_DATA_ACCESS meanwhile
     ([Execution](execution.md#program-admission-and-server-execution)). It posts one
     `environment-apply` message. The Worker writes its `process.env`, name list and `PUBLIC_`
     object, then prepares an update with unchanged code on the application instance and, for a
     changed `PUBLIC_` value, on each live program instance, naming only the rows whose value
     differs ([Execution](execution.md#state-preserving-client-update)). All commit, or all revert
     with the Worker's environment. The Worker refuses when native code replaced its
     `process.env`. An applied update drops the generation's UI installs, so the next render runs
     its modules' scopes again.
  5. **Generation.** A refused or failed in-place update takes this path too. The active image
     boots a successor with no predecessor, which takes its key. An interpreted record's reset
     reports KST_SERVER_STATE_RESET: the updater's own refusal, `drain-timeout` or `alias-rebind-failed` when
     one caused it, else `environment-changed`. An image with no server code boots nothing and
     answers `no-server-code`.
  6. **Other generations.** On either path every other live generation of an older epoch is
     retired whole: its program activations retire, and its aliases stay mapped and refuse
     KST_SERVER_MODULE_UNAVAILABLE `disposing` until their image is activated, warmed or named by a pin policy again. No
     alias moves to another generation. After an apply that did not fail the host applies its pin
     policy again and marks every open live query dirty ([Data](data.md#live-refresh-1)); unless the image has no server code, its activation receipt takes a new `serverSide`, which the answer carries and the next activation of an equal execution identity keeps.

  It never rejects: a failure answers `failed` with the error's code (KST_SERVER_MODULE_UNAVAILABLE without one) and a
  reason of the host's closed sets (else `activation-failed`). A failure after step 2 leaves the
  preview ended and writes the host's previous environment and name list back, so the generations
  keep serving on the previous values and whatever boots next reads the same; the generations
  then count as having missed an apply, and the next apply replaces them. Nothing is written back
  once a successor serves the new values.
- **Pages.** After each apply, when the child's `PUBLIC_` values or its server-side value for the served publication differ from the served record's,
  the served record is promoted again under the next cursor with the child's values, and each
  open page follows in place or reloads; a renewed server-side value is a switch for the running code, whose queries with no live binding read once with nothing re-run
  ([Client delivery](client-delivery.md#browser-feed-and-installation)). Only an apply that did
  not fail replaces the child's values, so a difference after a failed one is an earlier
  promotion's, tried again. A promotion that fails answers `failed` with reason
  `pages-not-updated`, unless the apply itself failed: the server runs the new values and the
  pages were not told.
- **State kept in place.** An in-place apply keeps what the equal source edit keeps
  ([In-place update](interpreter-limits.md#in-place-update)). A function reads the new value at
  its next call. A module-level `const` whose initializer reads a changed row re-evaluates, or
  the update refuses as that edit does (`class-changed`, `module-state-written`) and a new
  generation serves. A module-level `let` initialized by a plain read, and state a call wrote
  (`cached ??= new Client(process.env.KEY)`, a value stored from a dynamic `import()` of a project
  module), keep their values; Helm's Restart resets them.

### Photo search

- The agent finds photos with `photo_search {query, count}` and gets their URLs with `photo_use {ids}`
  (specs in `packages/authoring-surface/src/photo-tools.ts`, handlers in `photo-tools.ts`). A search returns each
  photo's id, description, size and photographer, never an image URL. `photo_use` reports each photo
  to Unsplash (its `download_location`) before it returns that photo's URL, `ixid` included, the
  photographer's name and the two credit links with `utm_source=karst&utm_medium=referral`.
- The tools are in a composition only when `agent.network` is `"full"` and the host has photo search
  (`hostPhotoService`): natively a non-empty `UNSPLASH_ACCESS_KEY` in the service process's own
  environment, in the browser runtime the site's [photo route](browser-runtime.md#photo-route).
- They are for authors: a user's program chat (a row with `ownerUserId`) is granted neither, and its
  prompt names neither (`conversationComposedPrompt`). Every other conversation has both.
- Guidance follows the conversation's tools (`holdsPhotoTools`). `guidance/design.md`, Images, holds
  two texts between `photo-tools` markers; the generator emits the one that names the tools as
  `GuidanceSet.photoTools` ([Authoring surface](authoring-surface.md#guidance-and-the-prompt)). A conversation with
  the tools reads it from `get_guidance`, bash's `/guidance`, an included section in its prompt and
  classifier context selection; every other conversation reads the other text from all four. A
  project without photo search composes no guidance for this.
- The key comes from the host's environment, never from the project `.env`. The application host does
  not inherit it, nor does a package manager that a dependency transaction, `karst create`, `upgrade` or
  `eject` runs (`dependencyInstallEnvironment`, `sanitizeInstallEnvironment`): a package script could
  read it. A project's own `.env` entry of that name still reaches the application.
- The service holds the last 500 found photos in memory. `photo_use` with an id it does not hold
  refuses KST_PHOTO_NOT_FOUND before any call.
- In a replay neither tool runs: the Pi Worker, whenever the launch carries the replay route, answers a photo
  call that a `karst-replay` reply made with the scenario call's recorded `result` (`replay-tools.ts`). It
  posts `{conversation, callId, tool}` to the route's `/result` (`ProjectReplay.result`), which answers only the
  served replay's own conversation and a call it issued, also after a stop; a closed replay, another
  conversation, a call it has not served or one without a recorded result refuses KST_MODEL_ROUTE_NOT_FOUND
  `no-replay-result`, and the call fails as a tool error. No search, report or quota is spent. A call of any
  other model's reply runs the conversation's tool. A conversation without the photo tools is offered both,
  Pi-side only, while its model is `karst-replay`, which reads no prompt; selecting another model withdraws
  them. Its roster, prompt and guidance are unchanged.
- A limit, a rejected key, an outage or a search whose every result lacks an expected field refuses
  KST_PHOTO_SEARCH_UNAVAILABLE with a closed `reason` (`PHOTO_REFUSAL_REASONS`,
  `packages/os/src/photo-search.ts`), and its repair tells the agent to go on without photos. `photo_use`
  stops at the first refusal and returns the photos already reported. A search that finds nothing is a
  success with no photos. No refusal carries upstream text.

### Endpoints

- The browser endpoint defaults to port 3000 and binds `127.0.0.1`. A port collision refuses
  (KST_BROWSER_PORT_UNAVAILABLE); no other port is chosen. The printed URL keeps the `127.0.0.1` identity. On macOS a loopback bind first connects to `127.0.0.1:<port>` and refuses the same way when a listener answers or nothing replies within 500 ms: there a `127.0.0.1` bind succeeds beside a same-user wildcard listener; Karst never listens beyond loopback to check.
- On a loopback bind only the `Host` values `127.0.0.1:<port>` and `localhost:<port>` are admitted.
  `--host <ipv4>` binds that address and admits any `Host` on the port, without authentication
  ([trust class](product-invariants.md#trust-class)); `auth.enabled` adds sign-in and holds Helm and
  control routes for a platform role ([Accounts: Gate](accounts.md#gate)). Under the browser runtime profile the
  preview origin's host is also admitted, and the closed loopback set holds whatever the bind
  address. The request URL's origin must be the served origin, and a present `Origin` must equal
  it; otherwise 403.
- A Karst `POST` route also refuses 403 when `Origin` is absent: restart, reset, export, secrets,
  configuration, dependency, settings and the login answer, history, conversations, client state,
  browser diagnostics, attachment status, reload target, bootstrap recovery, interpreted successor,
  UI delivery, application projection, app stylesheet, stream mux control, the program, generation, workspace and question routes, and
  the sign-in and auth paths with auth enabled. So does every storage request other than `GET` and `HEAD`. Reset, restart, secrets,
  export, configuration, dependency, history, settings, application projection and app stylesheet routes also
  require a registered browser client (`PROJECT_BROWSER_CLIENT_HEADER`), else 403
  `project-client-refused`. A network client obtains one with a `GET` of the page, so with auth disabled
  on a `--host` bind any client that sends that header and the matching `Origin` reaches reset (which
  deletes source, history and the database), secrets and export. This exposure is accepted under the
  trust class. With auth enabled, each of those routes first needs its role ([Accounts: Gate](accounts.md#gate)).
- Control, agent, mutation-lease and database endpoints are Unix sockets; the application host
  binds loopback. Its port is deterministic: an offset from
  `sha256("karst.project-application-endpoint.v1\0<root>")` into 49152–65535, advanced by the
  generation, skipping the browser port. Before launch the service binds and releases it on `127.0.0.1`; on macOS it then connects to it, and an answer (another listener) or no reply within 500 ms counts as `EADDRINUSE`. It is retried up to eight times on `EADDRINUSE`, each
  failed candidate cleaned up first. A browser port outside 1–65535, including 0, refuses
  (`invalid-port`).

### Writer modes

These apply to a folder-sourced project.

- Without a writer-holding attachment the binding is `filesystem-writer`: a stable save becomes a
  candidate through the same gate as agent edits. The saved revision, acknowledgement, accepted
  head, active application and served promotion are separate facts; equal bytes are never taken as
  proof of order.
- Entering agent-writer mode first publishes `idle-hold`, stops new filesystem candidates, waits for
  the in-flight derive, gate and acknowledgement, recaptures, and requires the saved and accepted
  pair to equal the attachment's snapshot. A failed entry resumes the filesystem writer, or stays
  agent-writer when it already was. Leaving runs the same serialized transition back, or stays
  visibly held.
- Selecting a historical view pauses the folder binding: saves are not captured and
  accepted-delivery retries stop until the view returns to latest, when a filesystem writer
  resumes. Confirming a held save refuses while the view is historical.
- A terminal attachment holds agent-writer mode for its whole attachment. A service conversation
  holds it only while one of its turns or runs is running. A save during agent-writer
  mode holds visibly; it is never merged or overwritten.
- In either source mode, closing the agent socket retires a grant but keeps its hold until its
  caller sends `detach-agent` with the credential: a provider can outlive its socket, and
  `karst agent` detaches after its provider exits. When a terminal grant gets no detach within
  10 s of its socket closing (`UNDETACHED_GRANT_GRACE_MS`, `attachment.ts`; an authorized detach
  stops the wait when it arrives), status lists KST_AGENT_ATTACHMENT_NOT_DETACHED
  `restart-service` with its `attachmentId` and the dev terminal prints it once as a `warn` note,
  not while the service closes. The caller may have ended, or may still run with its MCP
  connection lost: exiting a running `karst agent` detaches it; otherwise a restart releases the
  grant. The service does not track the caller's process, and a grant whose socket never
  connected starts no wait.
- An agent result reports source synchronization `pending` until stable re-observation advances
  the acknowledgement.
- `karst agent` never creates `.karst/`, never runs `start`, and refuses with KST_PROJECT_SERVICE_NOT_RUNNING when no
  service is running. It remembers the harness, model and thinking selection in
  `state/agent-provider.json`, without a Pi model it took from the default, so the next launch
  takes the newest again (the file then holds only harness and reasoning). Pi's default is Helm's
  (`defaultPiSelection`, [Helm](helm.md)) for the credentials Pi finds, and
  `openai-codex/gpt-6.1-terra` with `medium` for an empty catalogue or an unreadable Pi
  configuration; Claude's is `sonnet` with `medium`. Pi is the pinned Pi Karst installs, run under Karst's Node and
  never probed; a missing one is KST_AGENT_CLIENT_UNAVAILABLE `client-missing`. Claude is `claude` on `PATH`, and its
  `--help` must advertise every Claude capability spelling (KST_AGENT_CLIENT_UNAVAILABLE `client-missing` or
  `client-unusable`). No provider credential bytes enter Karst state: a Claude
  attachment's profile (`claude-session-profiles/<attachment-id>/`) holds symlinks to the user's
  credential and settings files, never copies. The command's exit leaves accepted and application
  state unchanged.

### History-sourced projects

- Every open compares the configured mode with the mode accepted history records; a mismatch
  refuses (KST_SOURCE_MODE_MISMATCH) before recovery. An absent key never means folder sourcing.
- After recovery a history-sourced root holding `src/` or `public/` refuses: KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT before any
  history exists, KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT once the history records history sourcing.
- With empty history the opening reads `.karst/opening.json`; a missing or inexact file refuses
  (KST_PROJECT_OPENING_UNUSABLE), because empty history can mean `.karst/` was lost. The opening request is built from
  the file's bytes and goes through the same preparation, gate and commit as a folder capture, so the same starter
  yields the same content ids in either mode.
- The opening file is removed once the opening commits. A refused COMMIT keeps it for the next open.
- The history-only binding constructs no snapshotter, watcher, lease or installer. It answers the workspace
  precondition with `absent` and reports `not-applicable` source synchronization for every delivery. Recovery, agent
  attach, readiness and replay accept `not-applicable` only when history records history sourcing; a folder-sourced
  project seeing it fails with KST_SOURCE_SYNC_NOT_APPLICABLE. Replay treats it as terminal.
- `karst types` refuses (KST_SOURCE_FOLDER_REQUIRED). `karst-env.d.ts` is not written. Restore re-accepts without a folder check. Upgrade prepares the accepted head's sources under the new release.
- Under the browser runtime profile the opening may import a seeded history instead ([Browser runtime: Starter opening](browser-runtime.md#starter-opening)).

### Activity output

- Owners emit after the transition is durable or settled. `emit` freezes the event and calls each
  listener in its own `try/catch`; a listener cannot affect the owner or another listener. Events
  carry no timestamps and never an agent credential.
- The delivery port is the only emitter of `delivery-started`, `delivery-step`, `serving` and
  `delivery-held`; every accepted revision, from any ingress, passes it.
- `project-service` never formats text. `createActivityOutput` (`dev-output.ts`) is the single
  subscriber in `karst start`; one formatter produces both the terminal line and the log line.
- Terminal lines are append-only: local `HH:MM:SS`, a symbol (`○` wait, `✓` event, `⚠` warn,
  `⨯` error), the text. An identical repeated line is printed again with an `(xN)` suffix. The
  `serving` line carries the elapsed time since `delivery-started` for the same record; a repeated
  `serving` for a record already reported goes to the log only. A revision neither served nor held
  3 s after `delivery-started` prints one `still preparing` line. Colour follows `picocolors`
  detection. The screen is never cleared.
- Events arriving while the startup block prints are held and released after it.
- `.karst/logs/activity.log` receives every event: a local date-time, the terminal's symbol
  uncoloured (Helm Logs filters by it), the text with newlines escaped, and a compact JSON detail
  when present. Each `start` appends
  `==== karst start started pid=… version=… ====`. The file is never truncated or rotated. A
  failed append stops the log and emits one `error` note.
- Each issued agent grant writes its exact prompt once to `logs/agent-prompts/<hex>.md`, named by
  the prompt digest; an existing file is kept, nothing reads the files back, and a failed write
  emits one note without failing the attach.
- Each Pi turn adds one `agent-turn:` line with its counts and timings to the log
  ([Helm: Pi children and conversations](helm.md#pi-children-and-conversations)).
- The application's own output is not part of the activity output. An uncoded failure of a server
  function or HTTP entry, or an interpreted one's KST_INTERPRETED_FORM_UNSUPPORTED, is: the host child sends its text on the `handler-failures` channel, and the service emits
  one `error` note and keeps the latest 20 for `read_server_failures`
  (`server-function-failures.ts`).
- Nothing redacts a line. A failure message can carry up to 4 KB of the host child's stderr, and a
  browser report any caller's text (HRD-417, HRD-428).
- Helm reads the log's tail through `GET /__karst/project/logs` (an author's route with auth
  enabled; [Helm: Browser routes](helm.md#browser-routes)), which seeks to the end of the file and
  answers at most 256 KiB. It adds no capture and no storage; `karst start` remains the only writer.

### Packages

- **Trust.** Dependency files are checked: their bytes are accepted source and a difference from
  the accepted revision is a dependency change. Files under `node_modules` are trusted, never
  hashed or re-verified; hand-editing them changes running code without a revision. Downloaded
  archives, `https:` tarballs included, are checked once against the lockfile's `integrity`: pnpm
  and npm refuse a mismatch (`ERR_PNPM_TARBALL_INTEGRITY`, `EINTEGRITY`), so the install fails
  with KST_DEPENDENCY_NOT_INSTALLED, and the Karst installer refuses KST_ARCHIVE_INTEGRITY_MISMATCH.
- **Release packages** are `karst`, the Solid core, `@solidjs/router`, `@solidjs/meta`, `@lucide/solid`, `drizzle-orm`
  and the release's library-partition closure pins (`release-metadata.json` `libraryPartition.pins`): each ranged edge
  between packages whose manifest the partition compile read (`LibraryPartition.read`, `releaseClosurePins`), packages
  the build reads and drops included, since each moves the partition identity. Besides `karst`, the direct release
  packages are `RELEASE_DIRECT_PACKAGES` (`release-direct-packages.ts`) at the release's exact versions, the Solid
  family and Lucide from the `solid` pnpm catalog; `karst create` declares each of them, so the installed checker
  resolves their declarations from the project root. The **release check** (`checkReleasePackages`) reads only the
  lockfile: each direct release package has exactly one lock instance anywhere in the lockfile, at the release's
  version (`karst` may be `file:.karst-release/karst.tgz`), so a transitive second copy refuses `duplicate`; each
  closure pin holds as an edge; no project-added pnpm patch. A failure refuses (KST_RELEASE_PACKAGE_ENTRY_INVALID,
  KST_PROJECT_PATCH_UNSUPPORTED). Release packages change only through `karst upgrade`.
- **Release drizzle.** Release assembly (`packages/karst/scripts/assemble-release.mjs`) builds the drizzle-orm entries
  Karst uses once into `dist/drizzle/`. Karst executables import them through the package's `#drizzle-orm` subpath
  imports, so every isolate that loads Karst code holds one drizzle instance; a build that reaches an entry outside
  that roster fails.
- **Release patches.** npm applies no `patchedDependencies`, so the release carries its patched code itself. Its one
  TypeScript is the patched compiler in `dist/typescript/` (D50), which Karst executables load through
  `#karst-typescript` and Strada as its compiler; a created project installs none, and the browser payload build
  refuses any other `typescript.js`. Where Pi's installed `agent-loop.js` lacks its patch (D48), `importPiLibrary`
  loads `dist/pi-agent-core/`'s copy at the installed URL, and refuses another unpatched version with
  KST_RELEASE_PATCH_NOT_APPLICABLE. Assembly fails on a copy without its patch.
- **Release ASCII.** One non-ASCII character makes V8 hold a whole module source at two bytes per character. Assembly
  rewrites each JavaScript file of the executables, the project exports, the Solid kernel and the Node module runtime
  groups in ASCII (`asciiJavaScript`): literals and identifiers with escapes, comments as escape text. It refuses a
  file still holding non-ASCII: a tagged template's raw text, JSX or a parse error. The project shell's JavaScript
  members get the same pass; the browser image's module runtime groups do not.
- **Release catalog.** A `karst/<subpath>` export other than `karst/catalog` imports catalog modules through
  `karst/catalog`, so a page runs one catalog instance; assembly fails when one bundles catalog source
  (`assertProjectExportSelfReferences`), naming the files. `karst/templates` may bundle its own marker source, and any
  export may bundle the generated component tables (`component-classes.gen.ts`) and the icons Helm and chat draw
  (`@karst/catalog/icons`: plain SVG components generated from Lucide's data, `icons.gen.tsx`, and the Karst hills and
  favicon), which have no runtime identity, so a page loads no Lucide icon module for Helm or chat. `karst/helm/panel`
  may also bundle the theme list (`themes.gen.ts`) and the app mode module (`color-mode.ts`).
- **Release Lucide.** The Node release's Lucide assets (`frozen/lucide/`, `buildLucideAssets`) are what server Workers
  generate Lucide's modules from ([Execution](execution.md#server-execution)): `core.mjs` (`Icon` and the context,
  compiled from `@lucide/solid`'s `solid` source for hydratable SSR with Solid and Web external), `icons.bin`
  (`lucideIconsFile`: an index line, then the icon literals), `generate.mjs` (the bundled `lucide-generator.ts`, which
  imports nothing) and `read.mjs` (the bundled `lucide-read.ts`, which imports only Node builtins and resolves
  `icons.bin` from its own URL). A Worker's loader hooks and the generated server factory share one `read.mjs`
  instance, so the index is read once; a barrel import reads no icon data, and an icon's own import or first render
  reads its literal. Assembly fails on a source shape extraction does not know (`lucide-extract.ts`). The browser
  release has no assets.
- **Lockfile.** The lockfile present selects the manager. Both present refuses (KST_MULTIPLE_LOCKFILES). A local
  project with no lockfile refuses dependency changes (KST_DEPENDENCY_NOT_INSTALLED `no-lockfile`); a local pnpm
  project where pnpm cannot run fails with KST_DEPENDENCY_NOT_INSTALLED `install-failed`. A dependency is a registry
  range or an `https:` tarball URL on any host (`"solid-three": "https://pkg.pr.new/solid-three@dcd9e3d"`),
  locked at the version in its archive's `package.json`: npm records `resolved` and `integrity`,
  pnpm `resolution: {integrity, tarball}` and `version`. npm aliases, local specifiers (`file:`,
  `link:`, `portal:`, `workspace:`, relative paths) other than the release archive, git and
  `http:` specifiers refuse (KST_DEPENDENCY_SOURCE_UNSUPPORTED), as does a recorded archive URL outside the registry that
  is not `https:` (`http`) or records no `integrity` (`no-integrity`). A lockfile version other
  than npm `3` or pnpm `9.0` refuses KST_DEPENDENCY_FILE_MALFORMED
  `lockfile-version`, and a pnpm lockfile with an importer other than `.` refuses KST_DEPENDENCY_FILE_MALFORMED
  `lockfile-workspace`. A multi-document pnpm lockfile is read from its last document.
- **Import rule.** An authored bare import must name a direct dependency (any dependency group of
  the root `package.json`) or a release package (`checkBareImport`, KST_IMPORT_NOT_DIRECT_DEPENDENCY). The refusal's reason
  (`transitive-only`, `not-installed`) reads the lock instances' package names. Strict interpreted
  modules keep their own binding rule.
- **Start.** `installAcceptedDependencyFiles` installs the latest accepted revision's dependency
  files, or the files on disk when no accepted revision records any. When the files on disk match
  the accepted revision (if any) and the install record, no manager runs. The install is not
  frozen: pnpm runs `install --no-frozen-lockfile --prefer-frozen-lockfile`, npm runs `ci` without
  a `node_modules` and `install` otherwise, so a lockfile that does not satisfy `package.json` is
  completed in place. Files edited while the service was stopped are first copied to
  `.karst/state/dependency-edits/<ms>/`; the accepted files are installed, the edited files are
  written back and the copy is removed, and the running service handles them as an observed
  change. A failed write-back keeps the copy and refuses KST_DEPENDENCY_FILE_UNUSABLE `write-back-failed` naming it.
  A failed install refuses the start (KST_DEPENDENCY_NOT_INSTALLED). A manager install first refuses
  KST_RELEASE_ARCHIVE_MISMATCH when the lock's `karst` entry names another build than the project's
  `.karst-release/karst.tgz`, or the project has none: a git clone refuses `missing`, and `karst
  upgrade` there fails without `node_modules/karst` (BUGS #6550). The start reads the running release's metadata
  once, and identifies each dependency file once: a file on disk equal to an accepted one takes the
  head's content id (`loadHeadDependencyFiles`), any other is hashed (`identifyDependencyFiles`). The
  install record, the dependency identity and the service's dependency transactions
  (`dependencyContentIds`) reuse those ids, so a transaction hashes only a file an observed change, an
  install or a vendoring operation wrote. The install's check and the read after an unchanged install
  are one read (`startDependencyReader`), so a first start parses the lockfile once.
- **Dependency derivation.** A read under a release with a history store
  (`dependency-derivation.ts`) keeps what a start and an ordinary edit take from the lockfile in
  accepted history under the dependency identity
  ([Accepted history](accepted-history.md#recovery-and-reads)): the lock instances' package names,
  the style native rows (`installedStyleNatives`: the pinned oxide and lightningcss wrappers and the
  instances their edges name), and the id of the release's checked packages
  (`releaseCheckedId`). A stored derivation for the identity whose checked-packages id equals the
  running release's replaces the lockfile parse, the release check and the vendored-file check
  (KST_VENDORED_FILE_MISMATCH): the identity names every vendored file's content, and a row exists only after these
  checks passed. Otherwise the lockfile is parsed and checked, and passing checks write the
  derivation; a refusal writes none. A source checkout always parses and checks. The start reads
  and writes it on the service's history. Without a history yet, the start's read keeps the encoded derivation
  (`keepDerivation`, `ProjectDependencies.unstoredDerivation`) and the fresh opening writes it once
  into the history it creates; no other read encodes one.
- **Source mode.** `tools/karst-source.mjs` runs a project on the source runtime, whose authority
  (`prepare-source-runtime.mjs`) holds `karst` and the release's packages. Every build refuses an
  input under `packages` that Git does not track, except `start --watch`'s runtime, which takes one
  Git does not ignore, names it on stderr and records it in the runtime's marker; any other source
  start refuses to reuse that runtime until the file is tracked. A project without a
  `package.json` takes the authority as its dependency root. A project with one (`pnpm spawn
  --source` writes one for a starter with its own packages, naming only those) is its own
  dependency root: its `package.json` and `package-lock.json` hold only its own packages, resolved
  by the Karst installer with a peer on a release package at the release's version (KST_PEER_EXCLUDES_RELEASE_VERSION) and
  the release packages, and what only they reach, left out (`source-project-packages.mjs`). A start
  first refuses the project's own packages with KST_DEPENDENCY_NOT_INSTALLED (`manager` null, `command` the install of
  the project's lock): `not-installed` when a lock row that is not optional is absent from
  `node_modules` or installed at another version than the lock records; `release-package` when the
  lock records `karst` or a release package, or `node_modules` holds its own entry at such a name,
  since one copy of each is the runtime's. It then links the authority's top-level packages into
  the project's `node_modules`, except a name the project installs itself, and removes its links
  (those into a source runtime's `authority/node_modules`) to names the authority no longer holds;
  any other symlink, such as an `npm link`, stays. Linking runs under the project mutation lease, so a
  second start refuses on the lease before it re-points a running service's packages. The
  read (`readProjectDependencies` `sourceRuntimeLock`, refused with a release) joins the
  authority's lock rows, as bytes the source launcher reads (the shipped reader opens no runtime
  path), to the project's, the project's winning at a shared location, so the
  identity follows both; the manifest is the project's, so an authority package it does not
  declare refuses KST_IMPORT_NOT_DIRECT_DEPENDENCY as in a release project, while `karst` and the release packages import
  undeclared. The start installs nothing and keeps the runtime's prepared library partition; the
  project's packages link as the extension.
  Under `start --watch` a rebuilt `karst/helm` or `karst/catalog` becomes a `library` revision (`library-swap.ts`) that waits, as a human save does, while a historical view is selected or a service conversation's turn holds the agent writer; the newest waiting swap then runs (inside a turn it would end streaming previews and reload the page).
- **Install record.** `node_modules/.karst-installed.json` (schema `karst.local-install.v2`)
  holds `files`, the `b3:` digest of the canonical JSON list of each dependency file's path and
  content id. Without a `node_modules` nothing is read or recorded.
  Every manager run that changes `node_modules` removes it first and writes it after success.
- **Manager environment.** A manager runs with the service's environment minus the npm and pnpm
  `config`, `package` and `lifecycle` variables, `npm_execpath`, `npm_node_execpath`,
  `npm_command`, `INIT_CWD`, `PNPM_SCRIPT_SRC_DIR` and `NODE_OPTIONS`, and with strict script policy
  off (`npm_config_strict_allow_scripts=false`, `pnpm_config_strict_dep_builds=false`).
- **Installation identity.** The service takes the installed authorities, and the installation
  identity the host is keyed by (`installationEpochIdentity`), once when it opens. A dependency
  transaction rebuilds them only when the dependency identity changes (`dependencyOwnerFor`,
  `runtime.ts`) and switches to them only when the change is kept; restart takes them again.
  A library partition the service compiled (none shipped, no swap active) stays when its compile's
  file store gives every answer again (each file's digest, stat, realpath, listing and refusal); one
  whose compile wrote or got two answers to one question is never reused. The compile reads the
  root `package.json` without its dependency lists (`projectLibraryPartitionV1`). A test runtime's
  start may take a partition compiled under another root from the store module its runtime
  authority names (`libraryPartitionStore`, `libraryPartitionStoreV1`): its answers, recorded with
  that root written as a placeholder, are rewritten to the starting root and must all hold. The
  store keeps no compile that read or resolved a path outside its root (a failed bare import asks
  every ancestor `node_modules`) or whose partition bytes name the root.
  Ordinary source edits do no dependency revalidation.
- **Operations.** `dependency_add { name, range?, dev? }` (range defaults to `^<latest>`; an
  `https:` tarball URL is passed as `name@<url>`: `pnpm add name@<url>`, `npm install … name@<url>`),
  `dependency_remove { name }` and `dependency_update { name?, range? }` (no name: every project
  dependency). `add` and `remove` keep unrelated locked versions. The tools are served only when
  the service runs dependency changes: a folder-sourced local project, or the browser runtime.
- **Observed changes.** A local project's service watches root `package.json` and lockfiles,
  `.karst/vendor/` and `node_modules` install markers; it checks 1 s after the last event and every
  30 s. The browser runtime's service neither watches nor audits: only Karst writes its project files,
  so its one observation is the check at start.
- **Transaction.** One transaction runs at a time; steps 3–6 run with no other gate mutation in
  flight. (1) Keep the current file bytes. (2) Under `"explicit"`, resolve the candidate lockfile
  alone and hold for confirmation when it adds any package name, direct or transitive, listing each
  new package with version and maintainers; removals and version moves do not ask; a superseded held
  candidate is refused. A registry maintainer lookup that fails, answers non-200 or exceeds 15 s
  lists `maintainers: unknown`; it never refuses. (3) Install in place with the project's manager
  and strict script policy off, then run the release check. (4) Admit: serve the candidate
  dependency state and assess the accepted source under it. (5) Accept: commit a revision
  recording the files and keep serving the new dependency identity. (6) On refusal or decline,
  write the kept bytes back and run a frozen incremental install; while a start is held, a refusal
  is kept instead (Dependency change while held). While a historical view is
  selected, an observed change or an operation settles `held` with no install; a held observed
  change is checked again at the next audit.
- **Restore and browser runtime launch.** A restore whose dependency files differ runs through the
  transaction (origin `restore`). Before installing, it replaces the release-package entries of the
  restored `package.json` and lockfile with the running release's (`rebaseReleaseEntries`): each
  declared release package takes the running specifier, each npm override of one that the running
  `package.json` also overrides takes the running value, and each lock entry of one or of its platform
  builds (the running entry's optional dependencies) at a location the running lock records takes the
  running entry. The install completes the lockfile, the release check verifies it, and the restored
  revision records the files. A browser runtime launch rebases onto the image's starter files, with the
  image's lowered packages and the starter's Solid compilers (the tab build runs them from the image)
  as release packages (`rebaseBrowserRuntimeReleaseEntries`).
- **Scripts.** Managers run only the release's lifecycle allowlist; an unreviewed script is skipped
  with KST_INSTALL_SCRIPT_SKIPPED. The Karst installer runs no scripts and links no `bin` entries.
- **Peers.** A peer range that excludes a release package's version installs against the
  release's copy with KST_PEER_EXCLUDES_RELEASE_VERSION. The Karst installer never nests a private
  peer copy: a peer range that excludes the shared copy replaces it, with what only that copy
  reached, when every dependent of the copy accepts the version the range resolves to (npm's
  replacement); otherwise it refuses KST_PEER_CONFLICT.
- **Karst installer** (`packages/dependencies`): a frozen install makes `node_modules` match
  `package-lock.json` v3, except that bundled entries and optional entries whose `os`, `cpu` or
  `libc` exclude the host are not written, `held` entries (the browser runtime image's) are neither
  written nor removed, and dot entries (`.bin`, records) are kept. It fetches, verifies against the
  lock's `integrity` (an entry without one refuses KST_ARCHIVE_INTEGRITY_MISMATCH) and unpacks only entries added or
  changed since the previous lockfile, applies release patches after unpacking, and removes
  dropped ones and, on any change, `node_modules/.package-lock.json`; nothing is written until
  every needed archive is verified. Resolution keeps every entry that still satisfies its range
  (an archive specifier, `file:` or `https:`, is satisfied by the entry whose `resolved` is that
  specifier), fetches registry metadata breadth-first, picks the highest satisfying version,
  applies `overrides` and release policy, and writes `package-lock.json` v3. A new archive
  specifier is read once for its `package.json` and sha512, and the frozen install fetches it
  again. It keeps no archive or metadata cache. The browser runtime uses it for every install and
  refuses a pnpm project (KST_BROWSER_RUNTIME_PNPM_UNSUPPORTED); there it fetches through the page's `fetch`, whose sandbox
  CSP admits every `https:` host ([Browser runtime](browser-runtime.md#origins-and-headers)),
  so an `https:` tarball host must also answer CORS.

### URL imports

- An import of a known npm CDN URL (esm.sh, unpkg.com, cdn.jsdelivr.net/npm, ga.jspm.io, jspm.dev)
  refuses with KST_CDN_URL_IMPORT and a repair naming `dependency_add` and the bare specifier. Source is
  never rewritten by the gate.
- Any other `http:`/`https:` import the vendor lock lacks refuses the source change with KST_URL_IMPORT_NOT_VENDORED.
  Where the service runs dependency transactions (a folder-sourced local project), the gate then
  vendors the URLs as a separate `vendor` dependency change and the author submits the change
  again (KST_URL_IMPORTS_NOW_VENDORED). A history-sourced local project refuses with KST_URL_IMPORT_UNSUPPORTED `unavailable`, the
  browser runtime with KST_URL_IMPORT_UNSUPPORTED `browser-runtime`.
- Vendoring fetches the module and every module it imports (30 s per fetch, redirects followed),
  stores them under `.karst/vendor/` with imports rewritten to vendored paths (a CDN import of a
  release package becomes the package name), and `vendor/lock.json` records each URL with the
  sha384 of the answered bytes and of the stored file. Types come from `X-TypeScript-Types`;
  otherwise the import is typed `any` with KST_URL_IMPORT_UNTYPED. A locked URL is never fetched again. The
  graph stays within the dependency file limits, existing vendored files and `lock.json`
  included; a failure refuses KST_URL_VENDORING_FAILED with reason `network`, `status`, `too-large`,
  `graph-too-large`, `too-many-files` or `not-utf8`, before anything is written. Files are then
  written one at a time, each by temporary file and rename, and `lock.json` last.
- Vendoring is a dependency change: a refusal writes the kept files back without an install.

### Create, upgrade and eject

- `karst create` requires Linux x64 or arm64 glibc or macOS x64 or arm64, Node `>=24.15.0 <25` or `26.x`, and npm or
  pnpm 11.x or 12.x. It refuses a non-empty target (it ignores a `.DS_Store` file), an invalid package name and a
  macOS path with whitespace. pnpm is the default. Without a directory it prompts for one in a terminal and refuses
  otherwise. The default starter is `empty`; `--example` selects another bundled starter. Every starter holds
  `src/app-config.ts` (`export const app: AppConfig`). `empty` is a file-pages project: `src/router.ts` exports
  `Router = createRouter({ routes: fileRoutes(pageRoutes), preloadLinks: intentPreload() })`, `src/app.tsx` calls
  `provideApp(app)` and renders the Router, and each page is a file under `src/routes/`.
- It writes `package.json` (exact `karst` and release package versions, the starter manifest's `dependencies`,
  `engines`), manager policy (`.npmrc` with `strict-allow-scripts=true` for npm, `pnpm-workspace.yaml` for pnpm,
  release patches), `karst.config.json` with `data.database.kind: "sqlite"` and `authoring.nativeFilesystem` written
  explicitly (and the manifest's `execution`, and `routing: { directory: "src/routes", pages: "files" }` for a
  file-pages starter), `tsconfig.json`, `.gitignore`, `.env.example` and `.karst/starter.json`; the install writes the
  starter packages' lock entries. A starter that declares a package create writes in either source mode, in any group,
  or holds a `public/` file the saved-workspace asset roster does not select refuses before anything is written.
  Folder-sourced adds the starter's `src/` and `public/` files, `public/.gitkeep`, `TYPES.md` and `vite.config.ts`,
  and the dev dependency `filesystem-routing` `0.4.0`; for a file-pages starter `vite.config.ts` adds
  `fileRoutes({ codeSplitting: false })` and `tsconfig.json` `types` adds `filesystem-routing/types`.
  `--no-native-filesystem` writes `.karst/opening.json` instead.
- npm `overrides` also hold `@solidjs/signals` at the catalog pin: `solid-js` depends on it by
  range. The project declares `solid-js` and `@solidjs/web` exactly, and every edge to them is a
  peer or a range that admits the pin, so npm resolves them to the declared copy.
- The overrides hold the release's closure pins. pnpm holds the one edge (`parent@parentVersion>dependency`) and
  refuses only two pins on the same `parent>dependency` key. npm holds `dependency@^version` at `version` at the top
  level (`npmClosurePinOverrides`, `@karst/dependencies/release`), so every edge to `dependency` whose range
  intersects `^version` resolves the pin along any path, `*` included, and also an edge that excludes the pin, such as
  `^7.1.0` against `7.0.0`; the Karst installer warns for each such edge (KST_RELEASE_PIN_OUTSIDE_RANGE). npm takes
  the first rule a key matches, in `package.json` order, so create and upgrade write the pin rules first, eject
  refuses npm overrides that do not begin with them (KST_EJECT_PROJECT_NOT_EXPORTABLE `release-policy`), and the Karst
  installer applies them ahead of the project's. npm refuses a direct dependency on a pinned package (`EOVERRIDE`)
  unless it is declared at exactly the pin; the Karst installer refuses it with
  KST_OVERRIDE_CONFLICTS_DIRECT_DEPENDENCY, and `dependency.add` without a range saves the pin. Release assembly
  refuses a closure that pins one dependency at two versions (KST_RELEASE_PIN_CONFLICT), since no top-level rule holds
  both, and a closure package that is neither `karst` nor the target of an exact edge or a pin from a closure package
  (one only an undeclared import or a package outside the closure reaches), since a created project would install
  whatever version that day's install places.
- The release requires no os-, cpu- or libc-restricted package: assembly refuses one a required dependency reaches
  through required edges (dependencies, non-optional peers); an optional one is allowed. Bindings are their wrappers' exact optional pins;
  `bufferutil` and `utf-8-validate` are exact optional dependencies, so an install where they cannot build succeeds.
- `karst` resolves to the exact running release: its registry version, or a verified copy of the local release archive
  at `.karst-release/karst.tgz`. Create installs once, then checks that a frozen install accepts the lockfile, and
  records the installed dependency files. The check installs nothing (`FROZEN_LOCKFILE_CHECK`). Under npm, both, like
  upgrade's, resolve only versions published by the release's `resolutionCutoff` (`release-resolution.ts`), set on the
  manager child alone, which gets no terminal: `before`, widened to a registry `karst`'s publish time (failing without
  one), capped by a configured `before` or `min-release-age`. pnpm gets nothing: its default one-day
  `minimumReleaseAge`, non-strict, may take a fresh version where no day-old one fits. With Node's compile cache on,
  create warms it (`warmProjectReleaseCompileCache`): it evaluates `START_DEPENDENCIES` and links each `karst/dist`
  module behind one that throws, so none runs.
- `karst upgrade` takes the mutation lease, refuses historical mode, requires exactly one lockfile, backs up
  `package.json`, the lockfile, `pnpm-workspace.yaml` (pnpm), replaced patches and an existing
  `.karst-release/karst.tgz` into `.karst/upgrades/before-*/`, replaces closure pins and the release patches (pnpm
  `patchedDependencies`, npm `postinstall` applier) with this release's, refusing a pnpm block it cannot rewrite
  exactly, holds each direct release package and each override of one at the release version, as the release check
  requires. It installs the release (a local archive by `update karst`, after removing an npm lock's `karst` entry),
  checks that a frozen install accepts the lockfile unchanged, checks the installed version and, for a local archive,
  that the lock names its `karst` integrity, warms the compile cache as create does, then re-admits the current source
  (a folder-sourced project's folder capture) under the new release, with a start's publication settings (the generated
  Helm root, `autoReprint`). It commits a successor only when the derivation context, the dependency files or the
  library link changed; a library link change alone is recorded as a library change of `helm` and `catalog`, as at a
  start. After recovering the head it requests the head's [analysis
  snapshot](preparation-and-admission.md#cold-recovery-and-the-analysis-snapshot), so the next start restores the head
  instead of deriving it cold, best effort: a part not stored or a failed write leaves that work to the next start.
  Prior revisions and application data are kept; installation and admission are not one atomic rollback.
- `karst create [dir] --from-backup <backup.zip>` makes a karstbox backup a native history-sourced project; the backup
  decides the starter, source mode and package manager, so the flags that set them are usage errors. Before any write it
  checks the whole archive and refuses KST_BROWSER_BACKUP_REFUSED: the manifest schema and no pending Reset; each
  entry's declared and unpacked size and SHA-256 as listed, 2 GiB in all; no unlisted entry; one history, at most one
  SQLite and no PGlite store, none under `unreadable/`; each `-wal` beside its store's main file; no two files on one
  path; the history format and the starter. It writes the shell `karst create` writes with `--example <starter>
  --no-native-filesystem --use-npm`, without `.karst/opening.json`; places the history, the SQLite database,
  conversations (a Pi session header's `/workspace` paths become the root), outcomes, `.env` and `deploys.json`
  (owner-only), and the agent-provider, classifier and route settings; writes the head's dependency files
  (`package.json` with the shell's `karst` and npm overrides plus only those the project changed since the starter
  revision); and runs upgrade's install and re-admission (one revision). A failure removes the directory it made if
  nothing else wrote there. Accounts, Pi's other files and library extensions are named, not restored.
- `karst eject` writes an accepted revision, by default the current one, in either source mode. It writes the accepted
  dependency files and the release policy files regenerated from the running release. A portable or
  `--karst-compatible` eject whose source names catalog records also writes `karst.records.json` from the project
  store and a `records` row in `eject.json` (`eject-v5.ts`, manifest revision 3); a named record the store lacks
  refuses KST_EJECT_INTEGRITY_FAILED `accepted-material`. A default native eject writes no records file, and its
  markers are inert comments. A portable eject also writes `.karst-release/karst.tgz` and refuses a lockfile that
  fails the release check. A native eject takes one of two forms and records its server packages in the accepted
  lockfile. `--native`, which Helm's Download app also takes (native and karstbox), depends on the release's
  runtime-only `karst` archive (`runtime/karst.tgz` in the release, `runtimePackage` in `release-metadata.json`),
  which the tree holds at `.karst-release/karst-runtime.tgz`, and holds no Karst configuration. Its policy files carry
  only Kobalte's catalog patch: the `solid-js`, `@solidjs/web` and `@solidjs/router` patches expose hooks only Karst's
  host calls, so the export runs those packages stock. When the karstbox's page config sets `runtimeUrl`, the control
  `export` request carries it, and the export depends on that archive at the `https:` URL instead (npm's `.npmrc`
  gains `allow-remote=root`); the tree does not hold it, and the lockfile writer fetches it once. The archive copies
  the release's app-facing entries byte for byte, except the catalog theme, which lists the catalog's classes for the
  export's Tailwind build ([Styling](styling.md)), and keeps the release's `sideEffects` entries that name its files,
  so the export's bundler drops the catalog modules a page does not use, in the client bundle and in a server bundle
  that compiles `karst` in: both catalog variants ship as one barrel of re-exports over per-module files and shared
  chunks, the server variant's (the `node` and `workerd` target `dist/catalog/server.js`) under
  `dist/catalog/server/`; of their JavaScript, only the chunks holding nothing but dependency code keep side effects,
  as do the theme stylesheets. The archive name differs from the accepted `karst.tgz`, so the lockfile writer resolves
  the `karst` row again. `--native --karst-compatible` keeps the accepted `karst` specifier (a
  `file:.karst-release/karst.tgz` one also puts the full archive in the tree), records a lockfile that passes the
  release check, and writes the project root's `karst.config.json` byte for byte, so `karst start` in the installed
  tree reopens it as a new project from `src/` and `public/`; accepted history and application data are not exported.
  Either form runs through a running service, whose control `export` request carries `karstConfig` for the second, or
  offline. Natively the lockfile is recorded by the project's manager in a staged tree (`recordNativeServerPackages`,
  `eject-command.ts`). In the browser runtime, which has no manager, the service resolves `package-lock.json` with the
  Karst resolver (`browserRuntimeExportLockfile`, `dependency-browser-runtime.ts`) and the archive is read from the
  image's late `export` pack; a `pnpm-lock.yaml` project refuses KST_EJECT_PROJECT_NOT_EXPORTABLE
  `browser-runtime-export`. Either path fetches only packages the accepted lockfile does not hold, and an unreachable
  registry refuses coded. The note installs frozen (`npm ci`, `pnpm install --frozen-lockfile`). Either form writes a
  `.gitignore` (`nativeGitignore`) listing the root's `node_modules`, `dist` and `.karst/` and any `.env`, and for a
  SQLite export the root's `data/` and `.wrangler/`: Tailwind's source scan skips those paths, so the build of a
  reopened export does not read Karst's state, whose SQLite WAL splits class text with frame headers.
- A native eject binds one database, `NativeEjectOptionsV1.database` (`--database`, the control `export`
  request's `database`), by default the project's engine's (`nativeExportDatabasesV1`, `eject-v5.ts`): SQLite for
  SQLite, Postgres for PGlite or managed Postgres. A SQLite export of a module importing `drizzle-orm`,
  `karst/db/schema`, or `drizzle` from `karst/db` refuses KST_EJECT_PROJECT_NOT_EXPORTABLE
  `native-export-raw-sql-on-sqlite`: that SQL targets the Postgres schema. The eject declares its toolchain at exact
  versions, keeping a version the project declares: `typescript` at `EXPORTED_TYPESCRIPT_VERSION`, `drizzle-kit`,
  and for Postgres `@types/pg` and `pg` (npm also gets a `valibot` override admitting that TypeScript, after the
  project's overrides, so they still begin with the closure pins an eject of the reopened export checks). A
  reopened export keeps them: Strada still runs the release's 6.0.3 copy beside the export's `typescript`. It writes
  the database's standalone schema ([Data](data.md#physical-schema)) as `db/schema.ts`, its initial Drizzle
  migration and `drizzle.config.ts`, `db:schema`, `db:generate` and `db:migrate` scripts, the collection type
  declarations, and `karst/db.server.ts`. Required columns are `NOT NULL`, except in a `--karst-compatible` tree. Postgres connects `karst/db/postgres` to `DATABASE_URL`; migrations run
  only through the script, and without `DATABASE_URL` every data call refuses KST_STANDALONE_DATABASE_UNAVAILABLE.
  The note starts it with `docker run --name exported-app-db`. SQLite connects `karst/db/sqlite` to the `node:sqlite` file `DATABASE_FILE` names
  (`data/app.sqlite`); the first data operation creates it and applies the unapplied migrations in `drizzle/`, in
  the table `db:migrate` also keeps. The generated request-scope modules import from the bound entry. `vite.config.ts`
  bundles `karst` into the server (`ssr.noExternal`), so the catalog's Lucide imports resolve to their Solid source;
  loaded by Node instead, Lucide's browser build throws when it loads, so a built server-rendered server whose pages
  use the catalog would not start, and a client-mode one would fail each single-flight write's Router import. A SQLite export also builds as one Cloudflare Worker. Under `--mode cloudflare`, `vite.config.ts` turns `nodeServer` off, drops `databaseBeforeFunctions()`, sets `serverSetup` to `karst/db.cloudflare.ts`, resolves `karst/db/sqlite` to that module, builds each environment once (`builder.buildApp`) and adds `@cloudflare/vite-plugin` over the `ssr` environment. The module connects `karst/db/d1` to the binding named `DB` with `karst/migrations.ts` and `karst/db.server.ts`'s commit default, and re-exports that entry's request scope. It names the binding instead of importing `cloudflare:workers`, because a client-mode build renders its page shell by importing the built Worker in Node, through the `handleRequest` that `karst/worker.ts` re-exports. The export does not depend on the plugin, which brings `wrangler` and `workerd`: the config loads it with `import()`, and without it throws KST_CLOUDFLARE_VITE_PLUGIN_MISSING naming the install command for the export's manager at exactly `@cloudflare/vite-plugin@1.68.0` and `wrangler@4.157.0`, the plugin's own wrangler dependency and within its peer range, so the newest wrangler does not pick the `workerd` it installs; the export's script policy (npm `allowScripts`, pnpm `allowBuilds`) denies `workerd`'s install script, which it runs without, so either command is a plain add. `karst/worker.ts` re-exports `virtual:solid-ssr-handler`'s default and `handleRequest` and the Durable Object class `KarstData` from `karst/db/durable-object`; `wrangler.jsonc` binds the D1 database `DB`, with no id (the first deploy creates it), and the object `DATA` (`new_sqlite_classes`); `karst/migrations.ts` reads `drizzle/*/migration.sql` with `import.meta.glob`, keyed by folder. The scripts `build:cloudflare`, `dev:cloudflare` and `deploy:cloudflare` (`wrangler deploy`) run it; the deploy script runs the `wrangler` that install command added, so the export builds and deploys with one wrangler and one `workerd`. `tsconfig.json` excludes `karst/worker.ts`, whose `virtual:solid-ssr-handler` a Node install has no types for; the database module types against the binding entries. In that mode `commitModes()` refuses a `"use transaction"` server function or HTTP handler with KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE, naming it and its file. A Postgres export carries none of this.
- `src/` and `public/` of a native export hold exactly the authored files. Every generated module is
  under `karst/`, which is not Karst's `.karst/` state directory: `db.server.ts`, `server-config.ts`,
  `collections.ts`, `db-schema.ts`, and, where the project needs them, `middleware.ts`,
  `http-routes.ts` and `record-routes.ts`. `karst/fonts/` holds the catalog font, which a Karst page
  gets from the project shell (D46): the release's export copy of DM Sans, its `dm-sans.css`
  `@font-face` stylesheet naming each face by relative URL, and `OFL.txt` (`sansFont` of
  `ReleaseEjectPolicyV1`, `eject-v5.ts`). Only a native eject reads it, before history opens; a
  release without it refuses KST_INSTALLED_PACKAGE_MISSING there. With a plugin-default app module and no authored
  `src/entry-server.*`/`src/entry-client.*`, `app.tsx` is the app root (`start.app`): it imports
  `fonts/dm-sans.css`, then `record-routes.ts` when the project has record routes, and re-exports
  the authored app; the authored app renders the project's Router. Without that module the export
  writes no root and its note asks the app to import the stylesheet.
- The `collection()` declarations are the export's schema; `db/schema.ts` and `karst-env.d.ts` are
  generated from them. `karst/collections.ts` imports each module of the exported revision that
  declares a collection, in path order. `db:schema` (`node karst/db-schema.ts`) evaluates it in the
  SSR environment of a Vite dev server that opens no port, with the export's `vite.config.ts` and
  without a database, under `collectCollectionDeclarations`, and writes both files with
  `emitStandaloneSchemaFiles` ([Data](data.md#physical-schema)). `db:generate` runs `db:schema`
  first. A declaration Karst would refuse exits non-zero and writes nothing; a collection the
  previous `db/schema.ts` held that no longer runs is reported on stderr.
- A native eject builds every module as an ES module, interpreted ones included: it writes their
  source bytes unchanged, Karst directives (`"use interpreter"`, `"use strict-profile"`,
  `"use relaxed"`, `"use esm"`) included, which have no effect outside Karst. `eject.json` still
  records each module's accepted execution selection, read from the revision's retained NF;
  admitting an exported tree does not check it, since fresh preparation selects again. The refusals only a native eject makes are
  KST_EJECT_PATH_UNSAFE for a path under `.pi/`, KST_EJECT_PROJECT_NOT_EXPORTABLE with `identity`: `dependency-files` (no accepted
  `package.json`, or a local export whose accepted `karst` dependency is neither `file:.karst-release/karst.tgz`
  nor an exact release version), `native-export-cannot-preserve-url-imports` (vendored URL imports),
  `native-export-raw-sql-on-sqlite`, `native-export-cannot-preserve-record-routes` (record routes without a plugin-default app module,
  `src/App.*` or `src/app.*`, or with an authored `src/entry-server.*`/`src/entry-client.*`), and the system-fault
  KST_EJECT_INTEGRITY_FAILED `dependency-manager` (the manager run that records the server packages fails, writes no lockfile, or leaves the staged
  tree different from `eject.json`; nothing is written).
- `--karst-compatible` also refuses, writing nothing: KST_PROJECT_ROOT_MISSING or KST_CONFIGURATION_INVALID when the project root's
  `karst.config.json` is absent or invalid; KST_EJECT_CONFIGURATION_MISMATCH when its admission settings differ from the
  selected revision's (the head, or `--revision`), naming each differing setting's path in the file
  and the revision's recorded value (repair `align-eject-configuration`); and KST_EJECT_PROJECT_NOT_EXPORTABLE
  `release-policy` when the lockfile the manager recorded fails the release check that `karst start`
  runs.
- Every native eject writes `karst/server-config.ts`, which registers `wrapServerFunctionInvocation` through
  `configureServerFunctionsServer` (`serverFunctions.serverSetup`), so each server function runs in one request scope
  ([Data](data.md#application-transaction-and-request-record)), and, when the revision's Router (a file-pages root or a
  `createRouter` table) is exported under its declared name and at least one of its route objects or page `route`
  configurations has a `preload:` property, a `createFlightDataCollector` hook over it, so a write sent inside a core
  action (`X-Single-Flight`) answers with the preloaded queries of the page it returns to. A preload written as a
  method (`preload() {}`), carried by a spread or given to `createRouter` itself is not read, so that Router gets no
  hook and reads again after a write. The hook imports the Router, and so every page, at the first such write, not at
  startup, since a client-mode page may read browser globals when it loads. A failed import fails every later write
  the same way, since Node keeps the module's evaluation error and the Worker runs its lazy initializer once; each such
  write answers without flight data, as without the hook, so Router reads again. It also registers
  `serverErrorAnswer` through `configureServerErrors`, and writes `karst/commit-modes.ts`, the Vite transform that
  reads commit directives, `karst/read-grants.ts`, a server transform that grants GET at import to each `"use server"`
  function passed, inline or by a name bound once, to an imported `query` or `GET` (Solid grants it when that call
  runs, so a read in a component answers 405 until the server renders it, which client mode never does),
  `karst/authored-throws.ts`, a server transform that passes each `throw`'s value of an app module (not a generated
  `karst/` one) through `markAuthoredThrow` and registers each top-level class (`registerAuthoredClass`), both from the
  database binding, on the same line, and
  `karst/lucide-imports.ts`, a
  transform that imports each icon a named import of `@lucide/solid` names from its own module
  (`@lucide/solid/icons/<name>`, read from the package's ES module barrel), as Karst serves only the named icons; the
  barrel would load every icon, which Vite dev serves as about 2,400 modules. An import naming anything else stays on
  the barrel. `data.database.commit` becomes `commit` in `connect`'s options in `karst/db.server.ts`. The plugin
  builds SSR mode when `delivery.ssr` is true and client mode otherwise; `preview` runs the built Node server
  (`dist/server/node.js`). Dev pre-bundles `karst`, so a page that imports `karst/catalog` loads a few chunks rather
  than each catalog module. A pre-bundled chunk in `node_modules/.vite` imports the packages Vite leaves out of the
  bundle, such as Kobalte, by bare name, and pnpm does not hoist them to the project root:
  `karst/karst-dependencies.ts` resolves such an import from `karst`'s install location when it does not resolve from
  the chunk. `optimizeDeps.include` lists the `karst/` entries the accepted modules import, except the aliased
  `karst/db/schema`, because Vite's startup scan does not follow routes: an entry first met on a page load would be
  pre-bundled then, and Vite would reload the page. The exported `tsconfig.json` `types` add
  `@solidjs/vite-plugin/boundary-modules`, and under file pages `filesystem-routing/types`; `import "server-only"`
  stays verbatim, with no `server-only` dependency, since the Solid plugin resolves the id.
- A server function that throws the app's own answer, by Karst's rule (`authoredThrowAnswer`,
  `@karst/nf-core/authored-throw`: an `Error`, or an instance of an app's top-level class extending one, with no own
  `code`, `fault`, `repair` or `thrown`), answers a request and a server render's `Errored`, serialized for hydration,
  as in Karst: Solid's server-error hook `serverErrorAnswer` returns a new `Error` with its message and name, `code`
  KST_UNCAUGHT_THROW, `fault` `user`, which Solid sends in place of `Error("Internal Server Error")`. Any other throw (a
  native `TypeError`, a string, a package's `Error`) gets that replacement unless marked `Symbol.for("solid.SafeError")`,
  as a `karst/db` refusal is; a direct call from another server function catches the thrown value itself. The hook
  logs each failed request's thrown value and each failed hydration serialization, as Solid does without a
  hook.
- A `createRouter` table exports unchanged, in `src/app.tsx` or its own module. A project with a route
  directory exports its route files, router module and entry unchanged; under file pages or with HTTP route
  modules it declares `filesystem-routing` in `dependencies` (a dev-dependency declaration moves there, else
  `0.4.0`). Under `pages: "files"`, `vite.config.ts` adds
  `fileRoutes({ codeSplitting: false })`, so every page loads eagerly, with a one-instance router:
  `OneInstancePageRouter` gives a file's page component and `route` export one pick list and drops
  handler refs, and a server plugin resolves each `?pick=` import of a route file to the whole
  module. A route file is one module instance per environment; on the server its page and handlers
  share it, where the Karst host renders pages and runs handlers in separate instances.
- When route modules export HTTP methods, in either page mode, the eject writes
  `karst/http-routes.ts`, a manifest importing each such module whole
  (`acceptedHttpRouteModulesV1`, never `virtual:file-routes`), and `karst/middleware.ts`
  (`start.middleware`). The middleware matches with `createAPIMatcher` and runs a matched request
  through `createAPIHandler` inside `runInRequestScope`; a GET that returns `undefined` renders its
  page after the scope settled. A method the path's module does not export answers 404 KST_HTTP_ROUTE_NOT_FOUND
  (`method`); a coded failure keeps its code (500 for a system fault, KST_CAPABILITY_USED_AFTER_RETURN or KST_REQUEST_TRANSACTION_ABORTED; 409 for
  KST_UNIQUE_FIELD_CONFLICT, KST_REFERENCE_CONSTRAINT_VIOLATED or KST_WRITE_TARGET_STALE; otherwise 400); any other throw is 400 KST_UNCAUGHT_THROW with `String(error)`
  as its message, as the Karst host answers.
- The middleware passes on (`next()`) a path no route module serves and an HTML-accepting GET or
  HEAD without a match, so the export renders the application where the Karst host answers a
  non-document request at an unknown path 404 KST_HTTP_ROUTE_NOT_FOUND (`no-route`). This is the accepted
  difference: a blanket 404 would also catch `/_server` and Vite dev requests. In client mode the
  built server answers an HTML GET at a handler path with the app document before the middleware
  runs.

### Operating-system ports

Karst reaches the operating system through `@karst/os` ports: `DuplexChannel`, `HttpEndpoints`, `WorkerFactory`,
process identity and host network facts, `ProcessLocks`, `OwnedDirectory`, `ProcessLauncher`,
`AcceptedHistoryDatabase` and `RuntimePaths`. Each has a Node implementation; the browser runtime supplies its own
except `RuntimePaths`, which it shares. macOS: `O_EXLOCK` locks, `ps` identity, path-retaining directories.

## Limits

- Supported hosts: Linux x64 and arm64 with glibc, and macOS x64 and arm64; only Linux x64 has run on real hardware.
- `dev:native` runs the folder's sources through upstream Solid and Vite with no Karst
  authority. Nothing prevents it running beside `start` against the same database.
- Configuration changes apply only at restart; drift is pull-only.
- The source mode is fixed at creation; crossing modes is eject (history → folder) or a new
  project.
- A history-sourced project has one copy of its sources: losing `.karst/` loses the project.
  Editors, IDE type checking and git do not see its sources.
- Under npm and the Karst installer, an updated or removed package is replaced in place: a lazy
  import by the serving revision during a transaction may see the candidate's files or fail.
- While a dependency change is admitted, reads outside the authoring gate (semantic facts,
  `project-source-target.ts`) can see the candidate's packages: the install is in place.
- The browser runtime's native export and Helm's Download app write no `karst.config.json`, so neither
  tree reopens with `karst start` as it stands. The browser runtime exports npm projects only.
  `karst eject --native` records the lockfile, and `--karst-compatible` the configuration.
- `vite dev` of an exported app's file routes and HTTP handlers is untested: the export proof
  compares only the built `preview` server with the Karst host, so the generated README's `dev`
  claim about a handler at an HTML GET is unverified.
- Nothing regenerates `karst/http-routes.ts`: an exported app that adds a route module with
  HTTP methods must add its row by hand, as the generated README says.
- `db:schema` reads only the `collection()` calls that run when `karst/collections.ts` loads. A
  new collection in a module the manifest does not reach is silently absent from `db/schema.ts`. One
  the previous `db/schema.ts` held that stops running, through a lost import or a declaration moved
  into a function, leaves it; `db:schema` reports that on stderr, and the next `db:generate` writes
  a migration that drops its table.
- `db:schema` evaluates those modules, so one that cannot load fails it with nothing written: a
  browser global at module scope, or an exported collection in a file-level `"use server"` module,
  which Solid rejects.
- With a route `preload`, a client-mode export's server imports every page at the first single-flight write. A page
  whose import schedules browser-only work (`setTimeout(() => (document.title = "x"))`, an unhandled top-level
  `fetch`) throws after the import, outside Solid's flight-data catch, and can end `node dist/server/node.js` after
  that write committed.
- In a reopened project `db/schema.ts` and the `karst/` manifests do not follow saves until
  regenerated by hand or by `db:schema`; Karst does not read them. `karst-env.d.ts` has two
  writers with different headers: Karst's checker and `db:schema`.
- A compatible export from a history-sourced project keeps `authoring.nativeFilesystem: false`, so
  `karst start` refuses KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT until it is set to `true`. The reopened capture then reads only
  `src/` and `public/`, so a module the revision held elsewhere (`lib/labels.ts`) is not in it,
  though the export's `db:schema` still reads a collection declared there.
- `.env` is not exported, so a compatible export of a project whose `auth` block needs a credential
  (OIDC, SMTP mail) refuses KST_AUTH_CREDENTIAL_MISSING at `karst start` until the variable is set again.
- Nothing watches `.env`: an edit made outside Helm reaches the app at the next launch or Secrets
  save. Native code does not follow an [environment change](#environment-changes) in place: an
  image with authored ESM server code or a project package takes a new generation, and a page
  whose compiled chunks may hold a `PUBLIC_` value reloads. A `PUBLIC_` change saved while a page
  views a historical revision reloads that document. A page still pinned to a non-current image
  whose generation the apply retired gets KST_SERVER_MODULE_UNAVAILABLE `disposing` until it moves to the current
  release.
- `karst types` reads `karst.records.json`, not history: after a checkout made while the service
  was stopped, a marker naming a record the file lacks refuses `unknown-record` until the next
  delivery rewrites the file.
- A URL whose content changes under the same name is detected only when the lock lacks it.
  Vendoring can fetch any origin, loopback and private addresses included.

## Decisions

- npm installs Karst runs are bounded by the release's build time, so a later upstream release cannot change them, and
  pnpm's by its default one-day age alone, which already keeps an in-flight publish out, since a younger cutoff age
  would let create lock what later plain installs refuse. Rejected: an archive `npm-shrinkwrap.json`, which npm reads
  only for a version its registry marks `_hasShrinkwrap` (never `file:` or Verdaccio) and pnpm never; whole-closure
  overrides (about 463 lines in every project); bundling, which grows the 26 MB archive toward 445 MB.
- `karst create` writes `sqlite`: a project with a collection holds far less tree memory than on
  PGlite, and steady writes keep the host loop responsive. PGlite stays selectable; requiring equal
  write speed was rejected.
- A dependency change keeps a compiled library partition by replaying the answers its compile's
  file store gave; the compile digests each file as it reads it, which it does anyway when no
  partition is shipped. Rejected: keying on lock instances or package versions, which misses files
  changed in place and lookups or refusals outside lock rows, and hashing the whole root
  `package.json`, which every add changes.
- An installed package is identified by its lockfile entry, and no start hashes files under
  `node_modules`. The only profiles are disposable dogfood and the browser runtime, where detecting
  hand edits to installed packages buys nothing, and hashing every reachable installed file slowed
  each start and restart. Rejected: hashing installed files on every start, and prepared content
  hashes recorded at install.
- What restart and edits read from the lockfile is a dependency derivation in accepted history,
  keyed by the dependency identity: the values are the parser's output on the bytes and under the
  release that identity names, so a parse would give the same values, and the history hashes the
  row on every read. Rejected: parsing the lockfile on every start, a separate record under
  `.karst/state/`, and adding the natives to the derivation context to restore them from the
  analysis snapshot.
- A native eject builds interpreted modules as ordinary ES modules and keeps their Karst
  directives: the created default interprets the client, so refusing would
  block exporting a fresh project, and the directives are inert outside Karst. Interpreter-only
  behavior (metering, strict copying, the narrowed ambient table) does not survive the export.
  Rejected: refusing interpreted modules, and stripping the directives at eject.
- `agent.network` defaults to `"full"`, which also enables Claude's `WebFetch` and `WebSearch` and Pi's provider search:
  on disposable dogfood, authored server modules on the permissive tier already have ambient
  network authority, so a `"full"` agent reaches nothing the project's code cannot (HRD-409).
  The mode and its prefixes are two keys because Helm's settings rows are `choice` and `list`
  kinds. Rejected: an allowlist default, and one `{allow: [...]}` value.
- The idle service calls `malloc_trim` through Node's experimental `node:ffi`: Node exposes no
  trim, a native addon or FFI package would add native code to the install, and glibc's trim
  tunables act continuously and return only the top of each heap. Rejected: an addon, an FFI
  dependency, and tunables alone.
- Release exports may bundle the catalog's generated component tables, which Helm's move planner
  reads for the tags catalog components render: they are frozen data with no runtime identity, so a
  second copy cannot split the catalog instance. Rejected: exporting the tables from the
  `karst/catalog` barrel, which is the apps' authored component surface.
- npm holds closure pins with top-level `dependency@^version` rules. npm scopes a rule to a
  package's whole subtree and gives a node reached along differently scoped paths their common
  ancestor's rules, so a parent-scoped rule held a descendant's edge in `npm install`'s tree and
  not in `npm ci`'s, and create's frozen-install check failed; it accepts a node outside a rule's
  key range, so a `dependency@version` key does not hold the pin. Rejected: parent-scoped rules,
  and exact-version keys.
- An [environment change](#environment-changes) is delivered as the equal source edit is, because
  a service restart closes authoring, refuses while an agent conversation runs and resets all server
  state, which no edit of the same value does. Rejected: restarting the service on every save, and a
  new generation for every change.
- A name read once when a process starts answers `restart-required` and is not reserved in `.env`,
  so no line a project wrote is refused; `NODE_ENV`, which Node never reads, applies like any
  name. Rejected: reserving the names, and relaunching only the host child.
- An environment apply retires whole every generation but the active image's: each holds the
  previous values, and an alias cannot move, since it carries the revision it was admitted under
  and the Worker holds per-revision producers. Rejected: applying in place to each, moving aliases
  to the successor, and leaving them to serve the previous values while the save reports applied.
- `empty` is a file-pages project in upstream's file-routes shape, so a page is one file
  and a native export renders what Karst serves. Rejected: upstream's routerless `bare` shape, whose
  first page would need the entry rewritten into a Router table.
- A native export embeds the release's runtime-only `karst` archive and records its lockfile, so
  the tree installs frozen anywhere without Karst. Rejected: a URL dependency on a hosted archive,
  which installs only while that host serves it (karstbox offers one only as an opt-in), and the
  full release archive, many times the bytes with authoring code the app never runs.
- An in-place replay load excludes other mutations with a serving-level section
  (`serving-exclusion.ts`), not the mutation lease: the lease is a per-root process lock plus
  per-store write serialization, and nothing under it orders Helm commands, Secrets saves and
  restores against one another.
- The catalog's server variant ships split like its browser variant, so an export's server bundle
  of a page using Button keeps about 36 KB of catalog code (minified) instead of 3.3 MB with Shiki,
  chart.js and hash-wasm. A Node process importing it unbundled loads about 630 files, about 100 ms
  more when cold; one server file was rejected, since its lazy-module wrappers defeat esbuild's and
  Vite's tree shaking.
- Native bindings come only through their wrappers' exact optional pins: naming the build host's
  x64 bindings failed on arm64. Rejected: every platform's binding in `karst`, repeating those pins.
